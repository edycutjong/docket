// The Differ's event walk and the diagnostic probe classification — pure / injectable so evals can drive
// them with recorded bodies and failing calls (E5c, E7).
import type { DB } from '../lib/db.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface EventsSource {
  liquidityEvents(pool: string, params: { per_page?: number; volume_in_usd_greater_than?: number; cursor?: string }): Promise<{ id: string; ok: boolean; status: number; body: unknown; fetchedAt: string }>;
}

export interface NewRow {
  event_id: string;
  call_id: string;
  index: number;
  attributes: Json;
  detected_at: string;
  filable: boolean;
}

export interface WalkResult {
  ok: boolean;
  status: number;
  rows: NewRow[];
  call_ids: string[];
}

/**
 * Walk `cursor` until a page contains an already-seen row (or 5 pages); record unseen rows in events_seen.
 * A row is filable as LIQ-1 iff kind ∈ {remove, add}, volume ≥ floor and block time ≥ the ledger epoch.
 * A failed primary call returns ok=false and files nothing (E7) — the caller marks the ledger DEGRADED.
 */
export async function walkEvents(src: EventsSource, db: DB, pool: string, o: { floor: number; epochMs: number; via: string }): Promise<WalkResult> {
  let cursor: string | undefined;
  const out: WalkResult = { ok: true, status: 200, rows: [], call_ids: [] };
  for (let page = 0; page < 5; page++) {
    const r = await src.liquidityEvents(pool, { per_page: 50, volume_in_usd_greater_than: o.floor, ...(cursor ? { cursor } : {}) });
    out.call_ids.push(r.id);
    if (!r.ok) return { ...out, ok: false, status: r.status };
    const data = (((r.body as Json)?.data ?? []) as Json[]);
    let anySeen = false;
    data.forEach((row, i) => {
      if (db.prepare(`SELECT 1 FROM events_seen WHERE event_id=?`).get(row.id)) {
        anySeen = true;
        return;
      }
      const a = row.attributes;
      db.prepare(`INSERT INTO events_seen (event_id, pool, kind, volume_in_usd, block_timestamp, tx_hash, tx_from_address, call_id, row_index, detected_at, via) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
        row.id, pool, a.kind, a.volume_in_usd, a.block_timestamp, a.tx_hash ?? null, a.tx_from_address ?? null, r.id, i, r.fetchedAt, o.via,
      );
      const filable = ['remove', 'add'].includes(a.kind) && Number(a.volume_in_usd) >= o.floor && Date.parse(a.block_timestamp) >= o.epochMs;
      out.rows.push({ event_id: row.id, call_id: r.id, index: i, attributes: a, detected_at: r.fetchedAt, filable });
    });
    cursor = (r.body as Json)?.meta?.next_cursor ?? undefined;
    if (!cursor || anySeen) break;
  }
  return out;
}

/** Diagnostic probe (page 1, NO floor) → an unfiled check row. Never files, never counts (E5c). */
export function classifyProbe(rows: Json[], sinceMs: number, floor: number): { result: 'sub_floor_rows' | 'no_event_row' | 'floor_rows_unindexed'; n: number; note: string } {
  const recent = rows.filter((x) => Date.parse(x.attributes?.block_timestamp) > sinceMs);
  const sub = recent.filter((x) => Number(x.attributes?.volume_in_usd) < floor);
  if (recent.length && sub.length === recent.length) return { result: 'sub_floor_rows', n: sub.length, note: `${sub.length} event rows under $${floor.toLocaleString('en-US')} — nothing filed` };
  if (recent.length) return { result: 'floor_rows_unindexed', n: recent.length - sub.length, note: 'unfiltered page shows a row at or above the floor that the filtered call did not — re-checked on the next sweep' };
  return { result: 'no_event_row', n: 0, note: 'reserve moved, no event row — nothing filed' };
}
