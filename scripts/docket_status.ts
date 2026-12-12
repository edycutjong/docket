// docket_status — the ledger's own numbers, read from the DB (the README / video / form quote THIS, never a guess).
// Usage: tsx scripts/docket_status.ts [db] [--json]
import { readFileSync } from 'node:fs';
import { openDb } from '../src/lib/db.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const path = process.argv.find((a) => a.endsWith('.db')) ?? 'data/docket.db';
const db = openDb(path);
const one = <T = Json>(sql: string, ...p: unknown[]) => db.prepare(sql).get(...p) as T;
const all = <T = Json>(sql: string, ...p: unknown[]) => db.prepare(sql).all(...p) as T[];
const epoch = JSON.parse((one<{ v: string } | undefined>(`SELECT v FROM kv WHERE k='worker_epoch'`)?.v) ?? 'null') as string | null;
const hb = JSON.parse((one<{ v: string } | undefined>(`SELECT v FROM kv WHERE k='heartbeat'`)?.v) ?? 'null');
const now = Date.now();
const liqLat = all<{ s: number }>(`SELECT (julianday(filed_at) - julianday(event_time)) * 86400 AS s FROM filings WHERE form='LIQ-1' ORDER BY s`).map((r) => r.s);
// review r03 FOUND: one p50 over every LIQ-1 mixed live detections with events filed hours late (worker gap, or a pool that
// joined the universe after the event — each such filing carries late_by_s > 0). Report the live ones and the late ones apart.
const liqLive = all<{ s: number }>(`SELECT (julianday(filed_at) - julianday(event_time)) * 86400 AS s FROM filings WHERE form='LIQ-1' AND COALESCE(late_by_s,0)=0 ORDER BY s`).map((r) => r.s);
const liqLate = one<{ n: number }>(`SELECT COUNT(*) n FROM filings WHERE form='LIQ-1' AND late_by_s > 0`).n;
const pct = (xs: number[], p: number) => (xs.length ? Math.round(xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]!) : null);
const s = {
  db: path,
  measured_at: new Date(now).toISOString(),
  ledger_epoch: epoch,
  running_hours: epoch ? Math.floor((now - Date.parse(epoch)) / 3600_000) : 0,
  heartbeat_age_s: hb ? Math.round((now - Date.parse(hb.at)) / 1000) : null,
  worker_status: hb?.status ?? null,
  n_pools_watched: (JSON.parse(readFileSync('config/universe.json', 'utf8')).pools as unknown[]).length + one(`SELECT COUNT(*) n FROM tokens WHERE tracked=1`).n, // seed universe + user-admitted
  filings: one(`SELECT COUNT(*) n FROM filings`).n,
  by_form: Object.fromEntries(all(`SELECT form, COUNT(*) n FROM filings GROUP BY form`).map((r) => [r.form, r.n])),
  drafter: Object.fromEntries(all(`SELECT CASE WHEN drafter='template' THEN 'template' ELSE 'model' END d, COUNT(*) n FROM filings GROUP BY d`).map((r) => [r.d, r.n])),
  withheld_organic: Object.fromEntries(all(`SELECT reason, COUNT(*) n FROM drafts WHERE verdict='withheld' AND mode='organic' GROUP BY reason`).map((r) => [r.reason, r.n])),
  withheld_drill: one(`SELECT COUNT(*) n FROM drafts WHERE verdict='withheld' AND mode='drill'`).n,
  liq1_latency_s: { n: liqLat.length, p50: pct(liqLat, 50), p95: pct(liqLat, 95) },
  liq1_within_5min: { n: liqLive.length, p50: pct(liqLive, 50), max: liqLive.length ? Math.round(liqLive[liqLive.length - 1]!) : null },
  liq1_filed_late: liqLate,
  // review r03: a filing whose filed_at falls in an hour that was already sealed (only after a backward clock step) is in no root
  filings_outside_sealed_roots: one<{ n: number }>(`SELECT COUNT(*) n FROM filings f JOIN anchors a ON substr(f.filed_at,1,13) = a.hour_utc WHERE f.seq NOT BETWEEN a.first_seq AND a.last_seq`).n,
  liq1_not_filed: Object.fromEntries(all(`SELECT outcome, COUNT(DISTINCT key) n FROM liq1_attempts GROUP BY outcome`).map((r) => [r.outcome, r.n])),
  events_seen: Object.fromEntries(all(`SELECT via, COUNT(*) n FROM events_seen GROUP BY via`).map((r) => [r.via, r.n])),
  checks: Object.fromEntries(all(`SELECT result, COUNT(*) n FROM checks GROUP BY result`).map((r) => [r.result, r.n])),
  anchors: Object.fromEntries(all(`SELECT status, COUNT(*) n FROM anchors GROUP BY status`).map((r) => [r.status, r.n])),
  calls: Object.fromEntries(all(`SELECT source, COUNT(*) n FROM calls GROUP BY source`).map((r) => [r.source, r.n])),
  credits_today: one(`SELECT COALESCE(SUM(credits),0) n FROM calls WHERE source='coingecko' AND fetched_at >= ?`, new Date(now).toISOString().slice(0, 10) + 'T00:00:00.000Z').n,
  sanitised: one(`SELECT COUNT(*) n FROM sanitised`).n,
  agent_runs: Object.fromEntries(all(`SELECT role, COUNT(*) n FROM agent_runs GROUP BY role`).map((r) => [r.role, r.n])),
  first_filing: one(`SELECT no, form, filed_at FROM filings ORDER BY seq LIMIT 1`) ?? null,
  last_filing: one(`SELECT no, form, filed_at FROM filings ORDER BY seq DESC LIMIT 1`) ?? null,
};
if (process.argv.includes('--json')) console.log(JSON.stringify(s, null, 2));
else for (const [k, v] of Object.entries(s)) console.log(`${k.padEnd(18)} ${typeof v === 'object' ? JSON.stringify(v) : v}`);
