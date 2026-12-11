// P1a spike part 3 — retrospective look at the pre-registered universe: how many filable events
// (liquidity_events rows with volume_in_usd > liq_event_usd) happened in the trailing 6 h / 24 h.
// CONTEXT ONLY: it never changes a threshold and never stands in for the live kill test, which
// measures detection latency (≤ 5 min after onchain time) and is the only thing that decides.
import { readFileSync, writeFileSync } from 'node:fs';
import { Cg, loadApiKey } from '../src/lib/cg.js';
import { openDb } from '../src/lib/db.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const db = openDb(process.env.DOCKET_DB ?? 'data/spike.db');
const cg = new Cg({ apiKey: loadApiKey(), db, minGapMs: 200 });
const uni = JSON.parse(readFileSync('config/universe.json', 'utf8'));
const forms = JSON.parse(readFileSync('config/forms.json', 'utf8'));
const floor = forms['LIQ-1'].liq_event_usd as number;
const now = Date.now();
const rows: Json[] = [];
let ok = 0;
for (const p of uni.pools as Json[]) {
  const r = await cg.liquidityEvents(p.pool, { per_page: 50, volume_in_usd_greater_than: floor });
  if (r.ok) ok++;
  for (const e of ((r.body as Json).data ?? []) as Json[]) rows.push({ pool: p.pool, symbol: p.symbol, ...e.attributes, call_id: r.id });
}
const age = (e: Json) => (now - Date.parse(e.block_timestamp)) / 3600_000;
const bucket = (h: number) => rows.filter((e) => age(e) <= h);
const out = {
  measured_at: new Date(now).toISOString(),
  pools: uni.pools.length,
  calls_ok: ok,
  floor_usd: floor,
  events_last_6h: bucket(6).length,
  events_last_24h: bucket(24).length,
  kinds_last_24h: bucket(24).reduce((m: Json, e: Json) => ((m[e.kind] = (m[e.kind] ?? 0) + 1), m), {}),
  pools_with_event_24h: new Set(bucket(24).map((e) => e.pool)).size,
  by_hour_last_24h: Array.from({ length: 24 }, (_, h) => rows.filter((e) => age(e) > h && age(e) <= h + 1).length),
  rows_total_seen: rows.length,
  sample: bucket(6).slice(0, 5).map((e) => ({ symbol: e.symbol, kind: e.kind, usd: e.volume_in_usd, at: e.block_timestamp, tx: e.tx_hash })),
};
writeFileSync('evidence/spike/rate.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify(out));
