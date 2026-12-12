// bench_latency — appearance-to-filing latency of every LIQ-1, from the stored rows alone (filed_at − event block time).
// Live = filed by the loop as it happened (late_by_s = 0); late = filed after a gap or for a pool that joined later — counted APART, never in p50.
// Usage: tsx scripts/bench_latency.ts [db] → evidence/bench/latency.json + one summary line
import { mkdirSync, writeFileSync } from 'node:fs';
import { openDb } from '../src/lib/db.js';
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const db = openDb(process.argv[2] ?? 'data/docket.db');
const rows = db.prepare(`SELECT no, event_time, filed_at, late_by_s, drafter, chain_check, (julianday(filed_at) - julianday(event_time)) * 86400 AS s FROM filings WHERE form='LIQ-1' ORDER BY seq`).all() as Json[];
const q = (xs: number[], p: number) => (xs.length ? Math.round(xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]!) : null);
const live = rows.filter((r) => !r.late_by_s).map((r) => r.s as number).sort((a, b) => a - b);
const late = rows.filter((r) => r.late_by_s);
const level = (c: string | null) => { try { return JSON.parse(c ?? '{}').status ?? 'none'; } catch { return 'none'; } };
const out = {
  measured_at: new Date().toISOString(),
  definition: 'seconds from the transaction block time (CoinGecko block_timestamp) to filed_at, per LIQ-1 filing; live = late_by_s is 0',
  live: { n: live.length, p50_s: q(live, 50), p95_s: q(live, 95), min_s: live.length ? Math.round(live[0]!) : null, max_s: live.length ? Math.round(live[live.length - 1]!) : null, within_300s: live.filter((s) => s <= 300).length },
  late: { n: late.length, note: 'filed after a worker gap or for a pool that joined the universe after the event; each carries late_by_s on its filing' },
  chain_levels: Object.fromEntries([...new Set(rows.map((r) => level(r.chain_check)))].map((k) => [k, rows.filter((r) => level(r.chain_check) === k).length])),
  by_drafter: { model: rows.filter((r) => r.drafter !== 'template').length, template: rows.filter((r) => r.drafter === 'template').length },
  filings: rows.map((r) => ({ no: r.no, event_time: r.event_time, filed_at: r.filed_at, latency_s: Math.round(r.s), late_by_s: r.late_by_s ?? 0, drafter: r.drafter, chain: level(r.chain_check) })),
};
mkdirSync('evidence/bench', { recursive: true });
writeFileSync('evidence/bench/latency.json', JSON.stringify(out, null, 2));
console.log(`bench_latency: live n=${out.live.n} p50=${out.live.p50_s}s p95=${out.live.p95_s}s max=${out.live.max_s}s (${out.live.within_300s} ≤ 300 s) · late n=${out.late.n} · chain levels ${JSON.stringify(out.chain_levels)}`);
