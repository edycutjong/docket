// Classification verification (agents.md §4). The Investigator's closed-set label is checked by the
// Clerk against STORED bodies before it is rendered; anything it cannot verify becomes `unknown`.
import type { DB } from '../lib/db.js';
import { LABELS, type Label } from './claims.js';
import { loadBody } from './facts.js';

/** Pre-registered follow-up window for sender_sold_within_window (agents.md §7 E8: 15 minutes after the block time). */
export const SOLD_WINDOW_S = 900;

export interface EventRef {
  pool: string;
  mint: string;
  kind: string;
  volume_in_usd: string;
  block_timestamp: string;
  tx_from_address: string | null;
  /** the event's own signature: a sale in the same transaction is not a follow-up */
  tx_hash?: string | null;
}

export interface Verified {
  label: Label;
  proposed: Label;
  evidence_call_id: string | null;
  /** review r03 (Kimi P1.1): JSON pointer to the exact row in the evidence body that verifies the label */
  evidence_pointer?: string | null;
  why: string;
}

/** Only labels from the closed set are accepted; free text is dropped. */
export const asLabel = (x: unknown): Label => (typeof x === 'string' && (LABELS as readonly string[]).includes(x) ? (x as Label) : 'unknown');

export function verifyLabel(db: DB, proposedRaw: unknown, ev: EventRef, cfg: { readd_window_s: number; readd_min_frac: number }): Verified {
  const proposed = asLabel(proposedRaw);
  const down = (why: string): Verified => ({ label: 'unknown', proposed, evidence_call_id: null, why });
  if (proposed === 'unknown') return { label: 'unknown', proposed, evidence_call_id: null, why: 'proposed unknown' };

  if (proposed === 'sender_in_top_holders') {
    if (!ev.tx_from_address) return down('event row has no tx_from_address');
    // the LAST top_holders body fetched BEFORE event_time — a list fetched after a removal can list the remover because of it
    const row = db
      .prepare(`SELECT id FROM calls WHERE source IN ('coingecko','recorded') AND family='top_holders' AND status=200 AND path LIKE ? AND fetched_at < ? ORDER BY fetched_at DESC LIMIT 1`)
      .get(`%/tokens/${ev.mint}/top_holders%`, new Date(ev.block_timestamp).toISOString()) as { id: string } | undefined;
    if (!row) return down('no top-holder list stored before the event');
    const b = loadBody(db, row.id).body as { data?: { attributes?: { holders?: { address?: string }[] } } };
    const k = (b.data?.attributes?.holders ?? []).findIndex((h) => h.address === ev.tx_from_address);
    const hit = k >= 0;
    return hit ? { label: proposed, proposed, evidence_call_id: row.id, evidence_pointer: `/data/attributes/holders/${k}`, why: 'sender found in pre-event top-holder list' } : down('sender absent from the pre-event top-holder list');
  }

  if (proposed === 'readd_within_window') {
    if (ev.kind !== 'remove') return down('re-add only applies to a remove');
    const t0 = Date.parse(ev.block_timestamp);
    const need = Number(ev.volume_in_usd) * cfg.readd_min_frac;
    const rows = db
      .prepare(`SELECT id FROM calls WHERE source IN ('coingecko','recorded') AND family='liquidity_events' AND status=200 AND path LIKE ? AND fetched_at >= ? ORDER BY fetched_at`)
      .all(`%/pools/${ev.pool}/liquidity_events%`, new Date(ev.block_timestamp).toISOString()) as { id: string }[];
    for (const r of rows) {
      const b = loadBody(db, r.id).body as { data?: { attributes?: { kind?: string; block_timestamp?: string; volume_in_usd?: string } }[] };
      for (const [i, d] of (b.data ?? []).entries()) {
        const a = d.attributes ?? {};
        const t = Date.parse(a.block_timestamp ?? '');
        if (a.kind === 'add' && t > t0 && t - t0 <= cfg.readd_window_s * 1000 && Number(a.volume_in_usd) >= need) {
          return { label: proposed, proposed, evidence_call_id: r.id, evidence_pointer: `/data/${i}/attributes`, why: 'stored add row inside the window' };
        }
      }
    }
    return down('no stored add row of the required size inside the window');
  }

  // sender_sold_within_window (E8): a STORED wallet_trades body of the event's sender, fetched at/after the block time, with a row that
  // swaps the withdrawn token AWAY (from_token_address = mint) after the block time and ≤ SOLD_WINDOW_S later, in another transaction.
  // A sale later than the window, or not yet indexed when the call was made, is never claimed.
  if (!ev.tx_from_address) return down('event row has no tx_from_address');
  const t0 = Date.parse(ev.block_timestamp);
  const calls = db
    .prepare(`SELECT id FROM calls WHERE source IN ('coingecko','recorded') AND family='wallet_trades' AND status=200 AND path LIKE ? AND fetched_at >= ? ORDER BY fetched_at`)
    .all(`%/wallets/${ev.tx_from_address}/trades%`, new Date(ev.block_timestamp).toISOString()) as { id: string }[];
  if (!calls.length) return down('no stored wallet_trades call for the sender after the event');
  for (const c of calls) {
    const b = loadBody(db, c.id).body as { data?: { attributes?: { from_token_address?: string; block_timestamp?: string; tx_hash?: string; is_anomalous?: boolean } }[] };
    for (const [i, d] of (b.data ?? []).entries()) {
      const a = d.attributes ?? {};
      const t = Date.parse(a.block_timestamp ?? '');
      if (a.from_token_address === ev.mint && !a.is_anomalous && a.tx_hash !== ev.tx_hash && t >= t0 && t - t0 <= SOLD_WINDOW_S * 1000) {
        return { label: proposed, proposed, evidence_call_id: c.id, evidence_pointer: `/data/${i}/attributes`, why: 'stored sender trade swapping the withdrawn token away inside the window' };
      }
    }
  }
  return down('no stored sender trade of the withdrawn token inside the window');
}
