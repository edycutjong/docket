// Docket worker — the always-on loop: 60 s pools/multi snapshot → Differ → liquidity_events checks
// (+60/+120/+240 s rechecks, diagnostic probe, 15-min round-robin sweep) → Investigator → Drafter →
// Clerk files → hourly anchor. One SQLite writer. Run: `npx tsx src/worker/main.ts`.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Cg, CreditCapError, loadApiKey } from '../lib/cg.js';
import { openDb } from '../lib/db.js';
import { num, TokenBucket, triggers, type PoolSnap } from '../lib/differ.js';
import { anchorTick } from './anchorer.js';
import { baselineFollowUps, investigate, makeClient, makeDrafter } from './agents.js';
import { verifyLabel } from './classify.js';
import { file } from './clerk.js';
import { buildLiq1, buildOpen0, latestCall, snapshotsAround, type EventRowRef } from './forms.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const forms = JSON.parse(readFileSync('config/forms.json', 'utf8'));
const uni = JSON.parse(readFileSync('config/universe.json', 'utf8'));
const FLOOR: number = forms['LIQ-1'].liq_event_usd;
const COOLDOWN_S: number = forms['LIQ-1'].cooldown_s;
const SNAP_S: number = forms.cadence.snapshot_s;
const SWEEP_MIN: number = forms.cadence.sweep_min;
const RECHECK_S: number[] = forms.cadence.recheck_lag_s;
const READD = forms.readd as { readd_window_s: number; readd_min_frac: number };
const OPEN0_PER_15MIN = 10;
const pools: { pool: string; base_mint: string; symbol: string }[] = uni.pools;
const mintOf = new Map(pools.map((p) => [p.pool, p.base_mint]));

const DATA = process.env.DOCKET_DATA ?? 'data';
mkdirSync(DATA, { recursive: true });
const db = openDb(process.env.DOCKET_DB ?? `${DATA}/docket.db`);
const cg = new Cg({ apiKey: loadApiKey(), db, dailyCap: forms.credits.worker_daily_cap, minGapMs: 300 });
const ai = process.env.DOCKET_LLM === 'off' ? null : makeClient();
const drafter = ai ? makeDrafter(ai, db) : null;
const LOG = `${DATA}/worker.log`;
const log = (m: string) => {
  const line = `${new Date().toISOString()} ${m}`;
  appendFileSync(LOG, line + '\n');
  if (process.env.DOCKET_VERBOSE) console.log(line);
};

const kv = (k: string, v?: unknown) => {
  if (v === undefined) return (db.prepare(`SELECT v FROM kv WHERE k=?`).get(k) as { v: string } | undefined)?.v ?? null;
  db.prepare(`INSERT INTO kv (k,v,at) VALUES (?,?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(k, JSON.stringify(v), new Date().toISOString());
  return null;
};
// LIQ-1 files events from the worker's FIRST start on; older history is cited by each pool's OPEN-0 backfill.
const EPOCH = (() => {
  const e = kv('worker_epoch');
  if (e) return JSON.parse(e) as string;
  const now = new Date().toISOString();
  kv('worker_epoch', now);
  return now;
})();
const EPOCH_MS = Date.parse(EPOCH);

const status = { state: 'ok' as 'ok' | 'degraded' | 'paused', reason: '', since: new Date().toISOString() };
function setStatus(state: typeof status.state, reason = '') {
  if (status.state !== state || status.reason !== reason) {
    Object.assign(status, { state, reason, since: new Date().toISOString() });
    kv('status', status);
    log(`STATUS ${state} ${reason}`);
  }
}
const counters = { snapshots: 0, trigger_checks: 0, rechecks: 0, sweeps: 0, diag: 0, events: 0, filed: 0, open0: 0, withheld: 0, template: 0, errors: 0 };

// ---- snapshot state ----
let prev = new Map<string, PoolSnap>();
let lastSnap: { call_id: string; index: Map<string, number> } | null = null;
const lastChecked = new Map<string, number>();
const budget = new TokenBucket(forms['LIQ-1'].trigger_budget_per_day, 120, Date.now());
const rechecks: { pool: string; due: number; lagIdx: number; since: number }[] = [];
let sweepIdx = 0;
let nextSweepAt = Date.now() + 5_000;
const open0Bucket = new TokenBucket(OPEN0_PER_15MIN * 96, OPEN0_PER_15MIN, Date.now());
const filingQueue: (() => Promise<void>)[] = [];
let filingBusy = false;

async function snapshot() {
  const r = await cg.poolsMulti(pools.map((p) => p.pool));
  if (!r.ok) {
    setStatus('degraded', `pools/multi ${r.status}`);
    return;
  }
  counters.snapshots++;
  const data = ((r.body as Json).data ?? []) as Json[];
  const idx = new Map<string, number>();
  const next: PoolSnap[] = [];
  data.forEach((d, i) => {
    const a = d.attributes;
    idx.set(a.address, i);
    next.push({ pool: a.address, reserve_in_usd: num(a.reserve_in_usd), base_token_price_usd: num(a.base_token_price_usd), at: r.fetchedAt });
  });
  db.prepare(`INSERT INTO snapshots (kind, subject, call_id, taken_at, state_json) VALUES (?,?,?,?,?)`).run('pools_multi', 'universe', r.id, r.fetchedAt, JSON.stringify({ n: data.length }));
  lastSnap = { call_id: r.id, index: idx };
  if (status.state === 'degraded' && status.reason.startsWith('pools/multi')) setStatus('ok');
  const now = Date.now();
  const tr = triggers(prev, next, lastChecked, now, { liqEventUsd: FLOOR, cooldownS: COOLDOWN_S, budgetLeft: budget.available(now) });
  prev = new Map(next.map((n) => [n.pool, n]));
  for (const t of tr) {
    if (!budget.take(Date.now())) break;
    lastChecked.set(t.pool, Date.now());
    counters.trigger_checks++;
    const found = await checkPool(t.pool, 'trigger');
    if (found === 0) rechecks.push({ pool: t.pool, due: Date.now() + RECHECK_S[0]! * 1000, lagIdx: 0, since: Date.now() });
    else db.prepare(`INSERT INTO checks (pool, at, via, result, n_rows, call_ids, note) VALUES (?,?,?,?,?,?,?)`).run(t.pool, new Date().toISOString(), 'trigger', 'events_found', found, null, `price-adjusted move $${Math.round(t.move)}`);
  }
}

/** liquidity_events walk with the floor; new rows are recorded and queued for filing. */
async function checkPool(pool: string, via: string): Promise<number> {
  let cursor: string | undefined;
  let found = 0;
  for (let page = 0; page < 5; page++) {
    const r = await cg.liquidityEvents(pool, { per_page: 50, volume_in_usd_greater_than: FLOOR, ...(cursor ? { cursor } : {}) });
    if (!r.ok) {
      setStatus('degraded', `liquidity_events ${r.status}`);
      return found;
    }
    if (status.state === 'degraded' && status.reason.startsWith('liquidity_events')) setStatus('ok');
    const rows = ((r.body as Json).data ?? []) as Json[];
    let anySeen = false;
    rows.forEach((row, i) => {
      const a = row.attributes;
      if (db.prepare(`SELECT 1 FROM events_seen WHERE event_id=?`).get(row.id)) {
        anySeen = true;
        return;
      }
      db.prepare(`INSERT INTO events_seen (event_id, pool, kind, volume_in_usd, block_timestamp, tx_hash, tx_from_address, call_id, row_index, detected_at, via) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
        row.id, pool, a.kind, a.volume_in_usd, a.block_timestamp, a.tx_hash, a.tx_from_address ?? null, r.id, i, r.fetchedAt, via,
      );
      if (Date.parse(a.block_timestamp) < EPOCH_MS) return; // before the ledger existed: cited by OPEN-0 backfill, not filed as LIQ-1
      if (!['remove', 'add'].includes(a.kind) || !(num(a.volume_in_usd) >= FLOOR)) return;
      found++;
      counters.events++;
      log(`EVENT ${pool.slice(0, 6)} ${a.kind} $${Math.round(num(a.volume_in_usd))} onchain ${a.block_timestamp} via ${via}`);
      enqueueLiq1(pool, { call_id: r.id, index: i }, a, r.fetchedAt);
    });
    cursor = (r.body as Json).meta?.next_cursor ?? undefined;
    if (!cursor || anySeen) break;
  }
  return found;
}

/** Diagnostic (never files, never counts): page 1 WITHOUT the floor — "N rows under the floor" vs "no event row". */
async function diagProbe(pool: string) {
  if (!budget.take(Date.now())) return;
  counters.diag++;
  const r = await cg.liquidityEvents(pool, { per_page: 20 });
  const rows = r.ok ? (((r.body as Json).data ?? []) as Json[]) : [];
  const recent = rows.filter((x) => Date.parse(x.attributes.block_timestamp) > Date.now() - 15 * 60_000);
  db.prepare(`INSERT INTO checks (pool, at, via, result, n_rows, call_ids, note) VALUES (?,?,?,?,?,?,?)`).run(
    pool, new Date().toISOString(), 'diag', recent.length ? 'sub_floor_rows' : 'no_event_row', recent.length, JSON.stringify([r.id]),
    recent.length ? `${recent.length} event rows under the floor — nothing filed` : 'reserve moved, no event row — nothing filed',
  );
}

function enqueueLiq1(pool: string, ref: EventRowRef, a: Json, detectedAt: string, deterministic = false) {
  const mint = mintOf.get(pool)!;
  filingQueue.push(async () => {
   try {
    // an event for a token with no opening statement yet: open it first (OPEN-0 jumps the queue)
    if (!db.prepare(`SELECT 1 FROM filing_keys WHERE key=?`).get(`OPEN-0|${mint}`)) await open0(pool).catch((e) => log(`OPEN-0 pre-open failed ${String(e).slice(0, 120)}`));
    const trig = db.prepare(`INSERT INTO triggers (form, mint, pool, event_time, detected_at, evidence_call_ids) VALUES (?,?,?,?,?,?)`).run('LIQ-1', mint, pool, a.block_timestamp, detectedAt, JSON.stringify([ref.call_id]));
    const triggerId = Number(trig.lastInsertRowid);
    const ctx = { pool, mint, kind: a.kind, event_time: a.block_timestamp, tx_hash: a.tx_hash ?? null, tx_from_address: a.tx_from_address ?? null, volume_in_usd: a.volume_in_usd };
    let proposed: string = 'unknown';
    let invCalls: string[] = [];
    if (ai && !deterministic) {
      const inv = await investigate(ai, cg, db, ctx, triggerId);
      proposed = inv.label;
      invCalls = inv.call_ids;
    } else {
      invCalls = await baselineFollowUps(cg, db, ctx).catch(() => []);
    }
    const verified = verifyLabel(db, proposed, { pool, mint, kind: a.kind, volume_in_usd: a.volume_in_usd, block_timestamp: a.block_timestamp, tx_from_address: a.tx_from_address ?? null }, READD);
    const around = snapshotsAround(db, pool, a.block_timestamp);
    const input = await buildLiq1(db, {
      pool, mint, event: ref, before: around.before, after: around.after,
      tokenInfoCall: latestCall(db, 'token_info', `%/tokens/${mint}/info%`),
      verified: { label: verified.label, proposed: proposed as never, evidence_call_id: verified.evidence_call_id },
      readd: READD, investigatorCalls: invCalls, detected_at: detectedAt, trigger_id: triggerId,
    });
    for (const s of input.sanitised) db.prepare(`INSERT INTO sanitised (mint, field, why, call_id, at) VALUES (?,?,?,?,?)`).run(mint, s.field, s.why, null, new Date().toISOString());
    const res = await file(db, input, deterministic ? null : drafter);
    if (res) {
      counters.filed++;
      counters.withheld += res.withheld.length;
      if (res.drafter === 'template') counters.template++;
      log(`FILED ${res.no} LIQ-1 ${pool.slice(0, 6)} drafter=${res.drafter} withheld=${res.withheld.map((w) => w.reason).join(',') || 0} label=${verified.label}${verified.label !== proposed ? ` (proposed ${proposed})` : ''}`);
    }
   } catch (e) {
    counters.errors++;
    log(`LIQ-1 job error ${deterministic ? '(deterministic retry — giving up)' : '(retrying deterministic path)'} ${String((e as Error).stack ?? e).slice(0, 300)}`);
    if (!deterministic) enqueueLiq1(pool, ref, a, detectedAt, true);
   }
  });
}

async function open0(pool: string) {
  const mint = mintOf.get(pool)!;
  if (db.prepare(`SELECT 1 FROM filing_keys WHERE key=?`).get(`OPEN-0|${mint}`)) return;
  if (!lastSnap?.index.has(pool)) return;
  const snap = { call_id: lastSnap.call_id, index: lastSnap.index.get(pool)! };
  const ti = await cg.tokenInfo(mint);
  const th = await cg.topHolders(mint, { holders: '40' });
  // 24 h backfill: walk the cursor until a row predates now − 24 h or 5 pages are read; state the window covered
  const since = Date.now() - 24 * 3600_000;
  const rows: EventRowRef[] = [];
  const ids: string[] = [];
  let cursor: string | undefined;
  let oldest = Date.now();
  for (let page = 0; page < 5; page++) {
    const r = await cg.liquidityEvents(pool, { per_page: 50, volume_in_usd_greater_than: FLOOR, ...(cursor ? { cursor } : {}) });
    if (!r.ok) break;
    ids.push(r.id);
    const data = ((r.body as Json).data ?? []) as Json[];
    let past = false;
    data.forEach((row, i) => {
      const t = Date.parse(row.attributes.block_timestamp);
      oldest = Math.min(oldest, t);
      if (t < since) past = true;
      else rows.push({ call_id: r.id, index: i });
      if (!db.prepare(`SELECT 1 FROM events_seen WHERE event_id=?`).get(row.id)) {
        const a = row.attributes;
        db.prepare(`INSERT INTO events_seen (event_id, pool, kind, volume_in_usd, block_timestamp, tx_hash, tx_from_address, call_id, row_index, detected_at, via) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
          row.id, pool, a.kind, a.volume_in_usd, a.block_timestamp, a.tx_hash, a.tx_from_address ?? null, r.id, i, r.fetchedAt, 'backfill',
        );
        // a backfill row newer than the epoch is a live event the trigger path has not filed yet
        if (t >= EPOCH_MS && ['remove', 'add'].includes(a.kind) && num(a.volume_in_usd) >= FLOOR) enqueueLiq1(pool, { call_id: r.id, index: i }, a, r.fetchedAt);
      }
    });
    cursor = (r.body as Json).meta?.next_cursor ?? undefined;
    if (past || !cursor) {
      oldest = since;
      break;
    }
  }
  const windowH = Math.max(0, Math.round((Date.now() - Math.max(oldest, since)) / 3600_000));
  const input = buildOpen0(db, {
    pool, mint, snapshot: snap, tokenInfoCall: ti.ok ? ti.id : null, topHoldersCall: th.ok ? th.id : null,
    backfill: { call_ids: ids, rows, window_h: windowH, floor_usd: FLOOR }, detected_at: new Date().toISOString(),
  });
  for (const s of input.sanitised) db.prepare(`INSERT INTO sanitised (mint, field, why, call_id, at) VALUES (?,?,?,?,?)`).run(mint, s.field, s.why, ti.id, new Date().toISOString());
  const res = await file(db, input, drafter);
  if (res) {
    counters.open0++;
    counters.withheld += res.withheld.length;
    if (res.drafter === 'template') counters.template++;
    log(`FILED ${res.no} OPEN-0 ${pool.slice(0, 6)} drafter=${res.drafter} withheld=${res.withheld.map((w) => w.reason).join(',') || 0}`);
  }
}

function heartbeat() {
  const hb = {
    pid: process.pid,
    at: new Date().toISOString(),
    epoch: EPOCH,
    status,
    counters,
    credits_today: cg.creditsToday(),
    llm: ai ? 'on' : 'off (template mode)',
    queue: filingQueue.length,
    rechecks: rechecks.length,
    budget_tokens: budget.available(Date.now()),
  };
  writeFileSync(`${DATA}/worker-heartbeat.json`, JSON.stringify(hb, null, 2));
  kv('heartbeat', hb);
}

async function pumpFilings() {
  if (filingBusy) return;
  filingBusy = true;
  try {
    while (filingQueue.length) {
      const job = filingQueue.shift()!;
      await job().catch((e) => {
        counters.errors++;
        log(`FILING error ${String((e as Error).stack ?? e).slice(0, 300)}`);
      });
    }
  } finally {
    filingBusy = false;
  }
}

let stopping = false;
process.on('SIGTERM', () => (stopping = true));
process.on('SIGINT', () => (stopping = true));

async function main() {
  log(`START pid ${process.pid} epoch ${EPOCH} pools ${pools.length} llm ${ai ? 'on' : 'off'} credits_today ${cg.creditsToday()}`);
  let nextSnapAt = Date.now();
  let nextHb = 0;
  let nextAnchor = Date.now() + 10_000;
  const sweepGap = (SWEEP_MIN * 60_000) / pools.length;
  while (!stopping) {
    const now = Date.now();
    try {
      if (now >= nextSnapAt) {
        nextSnapAt = now + SNAP_S * 1000;
        await snapshot();
      }
      for (const rc of rechecks.splice(0).filter((x) => {
        if (x.due > Date.now()) {
          rechecks.push(x);
          return false;
        }
        return true;
      })) {
        if (!budget.take(Date.now())) continue;
        counters.rechecks++;
        const n = await checkPool(rc.pool, 'recheck');
        if (n > 0) continue;
        if (rc.lagIdx + 1 < RECHECK_S.length) rechecks.push({ ...rc, lagIdx: rc.lagIdx + 1, due: rc.since + RECHECK_S[rc.lagIdx + 1]! * 1000 });
        else await diagProbe(rc.pool);
      }
      if (Date.now() >= nextSweepAt) {
        nextSweepAt = Date.now() + sweepGap;
        const p = pools[sweepIdx++ % pools.length]!.pool;
        counters.sweeps++;
        await checkPool(p, 'sweep');
      }
      // opening statements: ≤ 10 per 15 min, core pools in megafilter order
      const unopened = pools.find((p) => !db.prepare(`SELECT 1 FROM filing_keys WHERE key=?`).get(`OPEN-0|${p.base_mint}`));
      if (unopened && lastSnap && !filingBusy && open0Bucket.take(Date.now())) filingQueue.push(() => open0(unopened.pool));
      void pumpFilings();
      if (Date.now() >= nextAnchor) {
        nextAnchor = Date.now() + 60_000;
        await anchorTick(db, new Date(), log);
      }
      if (status.state === 'paused' && cg.creditsToday() < forms.credits.worker_daily_cap) setStatus('ok');
    } catch (e) {
      if (e instanceof CreditCapError) setStatus('paused', e.message);
      else {
        counters.errors++;
        log(`LOOP error ${String((e as Error).stack ?? e).slice(0, 300)}`);
      }
    }
    if (Date.now() >= nextHb) {
      nextHb = Date.now() + 30_000;
      heartbeat();
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  heartbeat();
  log('STOP');
}

void main();
