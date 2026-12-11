// Anchorer — for every UTC hour that contains filings, the Merkle root of their filing hashes (seq order)
// goes into one Solana Memo. Without the human's keypair (ANCHOR=off) the root is still computed and stored
// with status `no_key`; the product says "not anchored". When a key arrives, pending hours are posted in order
// (the memo's block time then shows it was posted late — never back-dated).
import { Connection } from '@solana/web3.js';
import type { DB } from '../lib/db.js';
import { loadKeypair, memoText, sendMemo } from '../lib/anchor.js';
import { EMPTY_ROOT, merkleRoot } from '../lib/merkle.js';
import { RPC_URL } from '../lib/rpc.js';

export const ANCHOR_KEY_PATH = process.env.ANCHOR_KEYPAIR ?? `${process.env.HOME}/.config/docket/anchor.json`;

export const hourOf = (iso: string) => iso.slice(0, 13); // 2026-12-12T03

export function sealHour(db: DB, hour: string): { hour: string; n: number; root: string; first: number; last: number } | null {
  if (db.prepare(`SELECT 1 FROM anchors WHERE hour_utc = ?`).get(hour)) return null;
  const rows = db.prepare(`SELECT seq, filing_hash FROM filings WHERE substr(filed_at,1,13) = ? ORDER BY seq`).all(hour) as { seq: number; filing_hash: string }[];
  if (!rows.length) return null;
  const root = merkleRoot(rows.map((r) => r.filing_hash));
  const first = rows[0]!.seq;
  const last = rows[rows.length - 1]!.seq;
  db.prepare(`INSERT INTO anchors (hour_utc, first_seq, last_seq, n_filings, root_hex, status) VALUES (?,?,?,?,?,?)`).run(hour, first, last, rows.length, root, 'pending');
  return { hour, n: rows.length, root, first, last };
}

/** Seal every finished hour that has filings, then post every pending anchor if a key exists. */
export async function anchorTick(db: DB, now = new Date(), log: (m: string) => void = () => {}): Promise<void> {
  const current = hourOf(now.toISOString());
  const hours = db.prepare(`SELECT DISTINCT substr(filed_at,1,13) AS h FROM filings WHERE substr(filed_at,1,13) < ? ORDER BY h`).all(current) as { h: string }[];
  for (const { h } of hours) {
    const s = sealHour(db, h);
    if (s) log(`ANCHOR sealed ${h} n=${s.n} root=${s.root.slice(0, 12)}`);
  }
  const kp = await loadKeypair(ANCHOR_KEY_PATH).catch(() => null);
  if (!kp) {
    db.prepare(`UPDATE anchors SET status='no_key' WHERE status='pending'`).run();
    return;
  }
  const conn = new Connection(process.env.ANCHOR_RPC_URL ?? RPC_URL, 'confirmed');
  const todo = db.prepare(`SELECT * FROM anchors WHERE status IN ('pending','no_key','failed') ORDER BY hour_utc`).all() as { id: number; hour_utc: string; first_seq: number; last_seq: number; n_filings: number; root_hex: string }[];
  for (const a of todo) {
    // re-verify the root from the ledger before signing anything
    const rows = db.prepare(`SELECT filing_hash FROM filings WHERE seq BETWEEN ? AND ? ORDER BY seq`).all(a.first_seq, a.last_seq) as { filing_hash: string }[];
    if (merkleRoot(rows.map((r) => r.filing_hash)) !== a.root_hex) {
      log(`ANCHOR root mismatch for ${a.hour_utc} — not posted`);
      db.prepare(`UPDATE anchors SET status='root_mismatch' WHERE id=?`).run(a.id);
      continue;
    }
    try {
      const r = await sendMemo(conn, kp, memoText({ kind: 'anchor', hourUtc: a.hour_utc, firstSeq: a.first_seq, lastSeq: a.last_seq, n: a.n_filings, rootHex: a.root_hex }));
      db.prepare(`UPDATE anchors SET memo_sig=?, slot=?, block_time=?, status='confirmed' WHERE id=?`).run(r.sig, r.slot, r.blockTime, a.id);
      log(`ANCHOR posted ${a.hour_utc} sig=${r.sig}`);
    } catch (e) {
      db.prepare(`UPDATE anchors SET status='failed' WHERE id=?`).run(a.id);
      log(`ANCHOR failed ${a.hour_utc}: ${String((e as Error).message).slice(0, 160)}`);
      return; // back off until the next tick
    }
  }
}

export { EMPTY_ROOT };
