// P1a spike part 2 — (m) which Solana DEXes does `liquidity_events` cover, and (b)(k) credits per
// family measured as bursts against the account-wide /key counter with the background rate
// (sibling entries share the key) measured in idle windows on both sides and subtracted.
//   npx tsx scripts/spike_coverage.ts  → evidence/spike/coverage.json, evidence/spike/credits.json
import { readFileSync, writeFileSync } from 'node:fs';
import { Cg, loadApiKey } from '../src/lib/cg.js';
import { openDb } from '../src/lib/db.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const OUT = 'evidence/spike';
const db = openDb(process.env.DOCKET_DB ?? 'data/spike.db');
const cg = new Cg({ apiKey: loadApiKey(), db, minGapMs: 150 });
const cfg = JSON.parse(readFileSync('config/universe.json', 'utf8'));
const { pages: _pages, ...band } = cfg.megafilter;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------- (m) DEX coverage
const dexIds: { id: string; name: string }[] = [];
for (let page = 1; page <= 5; page++) {
  const r = await cg.dexes(page);
  const rows = ((r.body as Json).data ?? []) as Json[];
  rows.forEach((d) => dexIds.push({ id: d.id, name: d.attributes?.name }));
  if (rows.length < 100) break;
}
const coverage: Json[] = [];
for (const d of dexIds) {
  // a pool from this DEX inside the pre-registered band if one exists, else any pool from it
  let mf = await cg.megafilter({ ...band, dexes: d.id, page: 1 });
  let rows = ((mf.body as Json).data ?? []) as Json[];
  let inBand = true;
  if (!rows.length) {
    mf = await cg.megafilter({ networks: 'solana', dexes: d.id, page: 1, sort: 'h24_tx_count_desc' });
    rows = ((mf.body as Json).data ?? []) as Json[];
    inBand = false;
  }
  if (!rows.length) {
    coverage.push({ dex: d.id, name: d.name, pools_in_band_page1: 0, tested: false });
    continue;
  }
  const pool = rows[0].attributes.address as string;
  const ev = await cg.liquidityEvents(pool, { per_page: 50 });
  const evRows = ev.ok ? (((ev.body as Json).data ?? []) as Json[]) : [];
  coverage.push({
    dex: d.id,
    name: d.name,
    pools_in_band_page1: inBand ? rows.length : 0,
    tested_pool: pool,
    tested_in_band: inBand,
    status: ev.status,
    error: ev.ok ? null : ((ev.body as Json)?.status?.error_message ?? ev.rawText.slice(0, 120)),
    rows: evRows.length,
    newest: evRows[0]?.attributes?.block_timestamp ?? null,
    call_id: ev.id,
  });
}
const covered = coverage.filter((c) => c.status === 200).map((c) => c.dex);
writeFileSync(`${OUT}/coverage.json`, JSON.stringify({ measured_at: new Date().toISOString(), dex_count: dexIds.length, covered, coverage }, null, 2));
console.log(`dexes ${dexIds.length}; covered (HTTP 200): ${covered.join(', ')}`);

// ------------------------------------------------------------- (b)(k) credits per family, burst method
async function used() {
  return ((await cg.key()).body as Json).current_total_monthly_calls as number;
}
async function idle(ms: number) {
  const a = await used();
  const t = Date.now();
  await sleep(ms);
  const b = await used();
  return { delta: b - a, secs: (Date.now() - t) / 1000 };
}
async function burst(label: string, n: number, fn: (i: number) => Promise<unknown>) {
  const before = await idle(15_000);
  const a = await used();
  const t = Date.now();
  for (let i = 0; i < n; i++) await fn(i);
  await sleep(3000); // let the counter settle
  const b = await used();
  const secs = (Date.now() - t) / 1000;
  const after = await idle(15_000);
  const bgRate = (before.delta + after.delta) / (before.secs + after.secs);
  const net = b - a - bgRate * secs;
  return { label, n, raw_delta: b - a, secs: Math.round(secs), background_per_s: +bgRate.toFixed(3), est_credits_per_call: +(net / n).toFixed(2) };
}
const uni = JSON.parse(readFileSync(`${OUT}/universe-picked.json`, 'utf8')).pools as Json[];
const pump = uni.filter((p) => p.dex === 'pumpswap');
const addrs = uni.map((p) => p.pool as string);
const credits = [];
credits.push(await burst('key (the /key endpoint itself)', 20, () => cg.key()));
credits.push(await burst('liquidity_events (distinct pools)', 20, (i) => cg.liquidityEvents(pump[i % pump.length].pool, { per_page: 50, volume_in_usd_greater_than: 1 + i })));
credits.push(await burst('pools_multi x1 (distinct pools)', 20, (i) => cg.poolsMulti([addrs[i % addrs.length]!])));
credits.push(await burst(`pools_multi x${addrs.length} (rotated order, distinct URLs)`, 20, (i) => cg.poolsMulti([...addrs.slice(i), ...addrs.slice(0, i)])));
credits.push(await burst('liquidity_events on an UNTRACKED dex (HTTP 400)', 10, (i) => cg.liquidityEvents(uni.filter((p) => p.dex !== 'pumpswap')[i % 5].pool, { per_page: 1 + i })));
writeFileSync(`${OUT}/credits.json`, JSON.stringify({ measured_at: new Date().toISOString(), method: 'burst of N calls between two /key reads; background rate from 15 s idle windows before and after, subtracted', credits }, null, 2));
console.log(JSON.stringify(credits));
