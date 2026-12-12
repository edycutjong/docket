// Docket worker — the always-on loop: 60 s pools/multi snapshot → Differ → liquidity_events checks
// (+60/+120/+240 s rechecks, diagnostic probe, 15-min round-robin sweep) → Investigator → Drafter →
// Clerk files → hourly anchor. One SQLite writer. Run: `npx tsx src/worker/main.ts`.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Cg, CreditCapError, loadApiKey } from '../lib/cg.js';
import { openDb } from '../lib/db.js';
import { num, TokenBucket, triggers, type PoolSnap } from '../lib/differ.js';
import { anchorTick } from './anchorer.js';
import { classifyProbe, walkEvents } from './events.js';
import { baselineFollowUps, investigate, makeClient, makeDrafter } from './agents.js';
import { verifyLabel } from './classify.js';
import { file } from './clerk.js';
import { loadBody } from './facts.js';
import { startCtl, type CtlDeps } from './ctl.js';
import { buildLiq1, buildOpen0, latestCall, snapshotsAround, type EventRowRef } from './forms.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const forms = JSON.parse(readFileSync('config/forms.json', 'utf8'));
const uni = JSON.parse(readFileSync('config/universe.json', 'utf8'));
const FLOOR: number = forms['LIQ-1'].liq_event_usd;
const COOLDOWN_S: number = forms['LIQ-1'].cooldown_s;
const SNAP_S: number = forms.cadence.snapshot_s;
/** a universe snapshot further than this from a block time is not cited as the reserve before/after it */
const SNAP_STALE_S = 5 * SNAP_S;
const SWEEP_MIN: number = forms.cadence.sweep_min;
const RECHECK_S: number[] = forms.cadence.recheck_lag_s;
const READD = forms.readd as { readd_window_s: number; readd_min_frac: number };
const OPEN0_PER_15MIN = 10;
const pools: { pool: string; base_mint: string; symbol: string }[] = uni.pools;
const mintOf = new Map(pools.map((p) => [p.pool, p.base_mint]));
/** pools admitted through the web UI jump the OPEN-0 queue (spec feature 8: filed within one loop) */
const priorityOpen0: string[] = [];

const DATA = process.env.DOCKET_DATA ?? 'data';
mkdirSync(DATA, { recursive: true });
const db = openDb(process.env.DOCKET_DB ?? `${DATA}/docket.db`);
// review r03 (P1-1): 500 ms spacing = ≤ 120 rpm, the share this entry keeps of the 500 rpm key the builder's 4 entries share;
// the worker cap leaves the interactive ringfence (forms.json) free for the web UI's admissions.
const WORKER_CAP: number = forms.credits.worker_daily_cap - forms.credits.interactive_ringfence_daily;
const cg = new Cg({ apiKey: loadApiKey(), db, dailyCap: WORKER_CAP, minGapMs: 500 });
const ai = process.env.DOCKET_LLM === 'off' ? null : makeClient();
const drafter = ai ? makeDrafter(ai, db) : null;
const LOG = `${DATA}/worker.log`;
const log = (m: string) => {
  const line = `${new Date().toISOString()} ${m}`;
  appendFileSync(LOG, line + '\n');
  if (process.env.DOCKET_VERBOSE) console.log(line);
};

function addPool(pool: string, mint: string, symbol: string, prio = true) {
  if (mintOf.has(pool)) return;
  pools.push({ pool, base_mint: mint, symbol });
  mintOf.set(pool, mint);
  if (prio) priorityOpen0.push(pool);
}
// admitted tokens survive a restart: the `tokens` table is the registry, the next snapshot includes them
for (const t of db.prepare(`SELECT mint, symbol, pool FROM tokens WHERE tracked=1 AND pool IS NOT NULL`).all() as { mint: string; symbol: string | null; pool: string }[]) addPool(t.pool, t.mint, t.symbol ?? t.mint.slice(0, 4), false);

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
const counters = { snapshots: 0, trigger_checks: 0, rechecks: 0, recheck_deferred: 0, recheck_failed: 0, sweeps: 0, diag: 0, diag_skipped: 0, events: 0, filed: 0, open0: 0, withheld: 0, template: 0, errors: 0 };

// ---- snapshot state ----
let prev = new Map<string, PoolSnap>();
/** newest stored pools/multi row for each pool: which call + index holds it (pools/multi takes at most 50 addresses per call,
 *  so a watch list of 50 core + admitted pools is read in chunks, each stored as its own snapshot) */
type PoolSnapRef = { call_id: string; index: number; at: string };
const snapRef = new Map<string, PoolSnapRef>();
const MULTI_MAX = 50;
const open0Cooldown = new Map<string, number>();
const lastChecked = new Map<string, number>();
const budget = new TokenBucket(forms['LIQ-1'].trigger_budget_per_day, 120, Date.now());
const rechecks: { pool: string; due: number; lagIdx: number; since: number; fails?: number }[] = [];
let sweepIdx = 0;
let nextSweepAt = Date.now() + 5_000;
const open0Bucket = new TokenBucket(OPEN0_PER_15MIN * 96, OPEN0_PER_15MIN, Date.now());
const filingQueue: (() => Promise<void>)[] = [];
let filingBusy = false;

function snapOf(data: Json[], at: string): { idx: Map<string, number>; next: PoolSnap[] } {
  const idx = new Map<string, number>();
  const next: PoolSnap[] = [];
  data.forEach((d, i) => {
    const a = d.attributes;
    idx.set(a.address, i);
    next.push({ pool: a.address, reserve_in_usd: num(a.reserve_in_usd), base_token_price_usd: num(a.base_token_price_usd), at });
  });
  return { idx, next };
}

/** review r03 (P1-2): after a restart the reserve-move trigger is not blind — `prev` and the per-pool snapshot refs come back
 *  from the newest stored snapshots if they are fresh (≤ SNAP_STALE_S); an older one would compare against stale reserves. */
function rehydrate() {
  const rows = db.prepare(`SELECT call_id, taken_at FROM snapshots WHERE kind='pools_multi' AND taken_at >= ? ORDER BY taken_at DESC LIMIT 12`).all(new Date(Date.now() - SNAP_STALE_S * 1000).toISOString()) as { call_id: string; taken_at: string }[];
  const seen = new Set<string>();
  const next: PoolSnap[] = [];
  for (const s of rows) {
    const { idx, next: n } = snapOf(((loadBody(db, s.call_id).body as Json).data ?? []) as Json[], s.taken_at);
    for (const x of n) {
      if (seen.has(x.pool)) continue;
      seen.add(x.pool);
      next.push(x);
      snapRef.set(x.pool, { call_id: s.call_id, index: idx.get(x.pool)!, at: s.taken_at });
    }
  }
  if (!next.length) return;
  prev = new Map(next.map((n) => [n.pool, n]));
  log(`REHYDRATE prev from stored snapshots (${next.length} pools)`);
}

async function snapshot() {
  const watch = pools.map((p) => p.pool);
  const next: PoolSnap[] = [];
  let failed = '';
  for (let i = 0; i < watch.length; i += MULTI_MAX) {
    const r = await cg.poolsMulti(watch.slice(i, i + MULTI_MAX));
    if (!r.ok) {
      failed = `pools/multi ${r.status}`;
      continue;
    }
    counters.snapshots++;
    const data = ((r.body as Json).data ?? []) as Json[];
    const { idx, next: n } = snapOf(data, r.fetchedAt);
    db.prepare(`INSERT INTO snapshots (kind, subject, call_id, taken_at, state_json) VALUES (?,?,?,?,?)`).run('pools_multi', i === 0 ? 'universe' : `chunk-${i / MULTI_MAX}`, r.id, r.fetchedAt, JSON.stringify({ n: data.length }));
    for (const x of n) snapRef.set(x.pool, { call_id: r.id, index: idx.get(x.pool)!, at: r.fetchedAt });
    next.push(...n);
  }
  if (failed) {
    setStatus('degraded', failed);
    if (!next.length) return;
  } else if (status.state === 'degraded' && status.reason.startsWith('pools/multi')) setStatus('ok');
  const now = Date.now();
  const tr = triggers(prev, next, lastChecked, now, { liqEventUsd: FLOOR, cooldownS: COOLDOWN_S, budgetLeft: budget.available(now) });
  // a failed chunk keeps its pools' previous snapshot, so the next successful read still compares against it
  const merged = new Map(prev);
  for (const n of next) merged.set(n.pool, n);
  prev = merged;
  for (const t of tr) {
    if (!budget.take(Date.now())) break;
    lastChecked.set(t.pool, Date.now());
    counters.trigger_checks++;
    const found = await checkPool(t.pool, 'trigger');
    if (!found) rechecks.push({ pool: t.pool, due: Date.now() + RECHECK_S[0]! * 1000, lagIdx: 0, since: Date.now() });
    else db.prepare(`INSERT INTO checks (pool, at, via, result, n_rows, call_ids, note) VALUES (?,?,?,?,?,?,?)`).run(t.pool, new Date().toISOString(), 'trigger', 'events_found', found, null, `price-adjusted move $${Math.round(t.move)}`);
  }
}

/** liquidity_events walk with the floor (events.ts); new filable rows are queued for filing. */
/** Returns the number of filable events found, or null when the call FAILED (review r03: a failed call is not "no event"). */
async function checkPool(pool: string, via: string): Promise<number | null> {
  const w = await walkEvents(cg, db, pool, { floor: FLOOR, epochMs: EPOCH_MS, via });
  if (w.ok && status.state === 'degraded' && status.reason.startsWith('liquidity_events')) setStatus('ok');
  // rows read on pages BEFORE a failed page are already in events_seen — they are queued now, not dropped (review r03, Kimi P0.2)
  let found = 0;
  for (const r of w.rows) {
    if (!r.filable) continue;
    found++;
    counters.events++;
    log(`EVENT ${pool.slice(0, 6)} ${r.attributes.kind} $${Math.round(num(r.attributes.volume_in_usd))} onchain ${r.attributes.block_timestamp} via ${via}`);
    enqueueLiq1(pool, { call_id: r.call_id, index: r.index }, r.attributes, r.detected_at);
  }
  if (!w.ok) {
    setStatus('degraded', `liquidity_events ${w.status}`);
    return found || null;
  }
  return found;
}

/** Diagnostic (never files, never counts): page 1 WITHOUT the floor — "N rows under the floor" vs "no event row". */
async function diagProbe(pool: string, sinceMs: number) {
  if (!budget.take(Date.now())) {
    counters.diag_skipped++; // review r03 (P1-4): counted, and the skip leaves a check row
    db.prepare(`INSERT INTO checks (pool, at, via, result, n_rows, call_ids, note) VALUES (?,?,?,?,?,?,?)`).run(pool, new Date().toISOString(), 'diag', 'skipped_budget', 0, null, 'diagnostic probe skipped: paced trigger budget exhausted');
    return;
  }
  counters.diag++;
  const r = await cg.liquidityEvents(pool, { per_page: 20 });
  const c = classifyProbe(r.ok ? (((r.body as Json).data ?? []) as Json[]) : [], sinceMs, FLOOR);
  db.prepare(`INSERT INTO checks (pool, at, via, result, n_rows, call_ids, note) VALUES (?,?,?,?,?,?,?)`).run(pool, new Date().toISOString(), 'diag', r.ok ? c.result : `http_${r.status}`, c.n, JSON.stringify([r.id]), c.note);
}

// review r03 (P0-1): the filing queue is RAM, so every observed event is also reconciled from the DB — at boot and every
// RECONCILE_S — until it is filed, skipped for a stated reason, or given up after LIQ1_MAX_ERRORS with a visible check row.
const LIQ1_MAX_ERRORS = 3;
const RECONCILE_S = 300;
const queuedLiq1 = new Set<string>();
// review r03 (P1-11): model spend is bounded per UTC day by the tokens agent_runs already records; past the cap the Clerk files
// on the deterministic path (no Investigator) with template text — visible in the heartbeat, never silent
const LLM_DAILY_TOKENS = 2_000_000;
const llmTokensToday = () => (db.prepare(`SELECT COALESCE(SUM(COALESCE(tokens_in,0) + COALESCE(tokens_out,0)),0) n FROM agent_runs WHERE started_at >= ?`).get(new Date().toISOString().slice(0, 10) + 'T00:00:00.000Z') as { n: number }).n;
const llmOn = () => !!ai && llmTokensToday() < LLM_DAILY_TOKENS;
const liq1Key = (pool: string, ref: EventRowRef) => `LIQ-1|${pool}|${(loadBody(db, ref.call_id).body as Json).data[ref.index].id}`;
const attempt = (key: string, outcome: 'error' | 'deferred' | 'skipped_tx_error' | 'abandoned', note: string) =>
  db.prepare(`INSERT INTO liq1_attempts (key, at, outcome, note) VALUES (?,?,?,?)`).run(key, new Date().toISOString(), outcome, note.slice(0, 300));

/** Re-queue every filable event the ledger has seen but not filed (crash, restart, credit cap, a model or RPC error). */
function reconcileLiq1(): number {
  const rows = db.prepare(`SELECT e.event_id, e.pool, e.call_id, e.row_index, e.detected_at FROM events_seen e
    LEFT JOIN filing_keys k ON k.key = 'LIQ-1|' || e.pool || '|' || e.event_id
    WHERE k.key IS NULL AND e.kind IN ('remove','add') AND CAST(e.volume_in_usd AS REAL) >= ? AND e.block_timestamp >= ?
    ORDER BY e.block_timestamp`).all(FLOOR, EPOCH) as { event_id: string; pool: string; call_id: string; row_index: number; detected_at: string }[];
  let n = 0;
  for (const r of rows) {
    const key = `LIQ-1|${r.pool}|${r.event_id}`;
    if (queuedLiq1.has(key) || !mintOf.has(r.pool)) continue;
    const st = db.prepare(`SELECT SUM(outcome='error') errors, SUM(outcome IN ('abandoned','skipped_tx_error')) final FROM liq1_attempts WHERE key=?`).get(key) as { errors: number | null; final: number | null };
    if ((st.final ?? 0) > 0) continue;
    const a = (loadBody(db, r.call_id).body as Json).data[r.row_index].attributes;
    if ((st.errors ?? 0) >= LIQ1_MAX_ERRORS) {
      attempt(key, 'abandoned', `gave up after ${LIQ1_MAX_ERRORS} errors`);
      db.prepare(`INSERT INTO checks (pool, at, via, result, n_rows, call_ids, note) VALUES (?,?,?,?,?,?,?)`).run(r.pool, new Date().toISOString(), 'filer', 'not_filed', 1, JSON.stringify([r.call_id]),
        `event ${r.event_id} (${a.kind}, block time ${a.block_timestamp}) was seen but could not be filed after ${LIQ1_MAX_ERRORS} attempts; the reasons are in liq1_attempts`);
      log(`LIQ-1 ABANDONED ${key}`);
      continue;
    }
    enqueueLiq1(r.pool, { call_id: r.call_id, index: r.row_index }, a, r.detected_at, (st.errors ?? 0) > 0);
    n++;
  }
  if (n) log(`RECONCILE re-queued ${n} seen-but-unfiled LIQ-1 event(s)`);
  return n;
}

function enqueueLiq1(pool: string, ref: EventRowRef, a: Json, detectedAt: string, deterministic = false) {
  const mint = mintOf.get(pool);
  if (!mint) return;
  const key = liq1Key(pool, ref);
  if (!deterministic && queuedLiq1.has(key)) return;
  queuedLiq1.add(key);
  filingQueue.push(async () => {
   let retrying = false;
   try {
    // idempotency BEFORE any paid work (Investigator, RPC): a filed event is never investigated twice (review r03 P1-11)
    if (db.prepare(`SELECT 1 FROM filing_keys WHERE key=?`).get(key)) return;
    // an event for a token with no opening statement yet: open it first (OPEN-0 jumps the queue)
    if (!db.prepare(`SELECT 1 FROM filing_keys WHERE key=?`).get(`OPEN-0|${mint}`)) await open0(pool).catch((e) => log(`OPEN-0 pre-open failed ${String(e).slice(0, 120)}`));
    const trig = db.prepare(`INSERT INTO triggers (form, mint, pool, event_time, detected_at, evidence_call_ids) VALUES (?,?,?,?,?,?)`).run('LIQ-1', mint, pool, a.block_timestamp, detectedAt, JSON.stringify([ref.call_id]));
    const triggerId = Number(trig.lastInsertRowid);
    const ctx = { pool, mint, kind: a.kind, event_time: a.block_timestamp, tx_hash: a.tx_hash ?? null, tx_from_address: a.tx_from_address ?? null, volume_in_usd: a.volume_in_usd };
    let proposed: string = 'unknown';
    let invCalls: string[] = [];
    if (ai && !deterministic && llmOn()) {
      const inv = await investigate(ai, cg, db, ctx, triggerId);
      proposed = inv.label;
      invCalls = inv.call_ids;
    } else {
      invCalls = await baselineFollowUps(cg, db, ctx).catch(() => []);
    }
    const verified = verifyLabel(db, proposed, { pool, mint, kind: a.kind, volume_in_usd: a.volume_in_usd, block_timestamp: a.block_timestamp, tx_from_address: a.tx_from_address ?? null, tx_hash: a.tx_hash ?? null }, READD);
    const around = snapshotsAround(db, pool, a.block_timestamp, SNAP_STALE_S);
    const input = await buildLiq1(db, {
      pool, mint, event: ref, before: around.before, after: around.after, nearest: around.nearest,
      tokenInfoCall: latestCall(db, 'token_info', `%/tokens/${mint}/info%`),
      verified: { label: verified.label, proposed: proposed as never, evidence_call_id: verified.evidence_call_id, evidence_pointer: verified.evidence_pointer ?? null },
      readd: READD, investigatorCalls: invCalls, detected_at: detectedAt, trigger_id: triggerId,
    });
    // review r03 (P0-3): a transaction that FAILED onchain moved no liquidity — no "Liquidity removed/added" claim is filed;
    // the event leaves an unfiled check row with the stored RPC call instead
    const chk = JSON.parse(input.chain_check ?? '{}') as { status?: string; call_id?: string };
    if (chk.status === 'tx_error') {
      attempt(key, 'skipped_tx_error', 'Solana RPC reports meta.err for this signature');
      db.prepare(`INSERT INTO checks (pool, at, via, result, n_rows, call_ids, note) VALUES (?,?,?,?,?,?,?)`).run(pool, new Date().toISOString(), 'filer', 'tx_error', 1, JSON.stringify([ref.call_id, chk.call_id ?? null]),
        'CoinGecko lists a liquidity event whose Solana transaction reports an error — nothing filed');
      log(`LIQ-1 SKIPPED ${key} — transaction reports an error onchain`);
      return;
    }
    for (const s of input.sanitised) db.prepare(`INSERT INTO sanitised (mint, field, why, call_id, at) VALUES (?,?,?,?,?)`).run(mint, s.field, s.why, null, new Date().toISOString());
    const res = await file(db, input, deterministic || !llmOn() ? null : drafter);
    if (res) {
      counters.filed++;
      counters.withheld += res.withheld.length;
      if (res.drafter === 'template') counters.template++;
      log(`FILED ${res.no} LIQ-1 ${pool.slice(0, 6)} drafter=${res.drafter} withheld=${res.withheld.map((w) => w.reason).join(',') || 0} label=${verified.label}${verified.label !== proposed ? ` (proposed ${proposed})` : ''}`);
    }
   } catch (e) {
    if (e instanceof CreditCapError) {
      // at the cap an event is DEFERRED, never destroyed: reconcile re-queues it once credits are available
      attempt(key, 'deferred', e.message);
      setStatus('paused', e.message);
      log(`LIQ-1 deferred ${key} — ${e.message}`);
      return;
    }
    counters.errors++;
    attempt(key, 'error', String((e as Error).message ?? e));
    log(`LIQ-1 job error ${deterministic ? '(deterministic path — reconcile retries, then gives up with a check row)' : '(retrying deterministic path)'} ${String((e as Error).stack ?? e).slice(0, 300)}`);
    if (!deterministic) {
      retrying = true;
      enqueueLiq1(pool, ref, a, detectedAt, true);
    }
   } finally {
    if (!retrying) queuedLiq1.delete(key);
   }
  });
}

async function open0(pool: string) {
  const mint = mintOf.get(pool)!;
  if (db.prepare(`SELECT 1 FROM filing_keys WHERE key=?`).get(`OPEN-0|${mint}`)) return;
  const ref = snapRef.get(pool);
  if (!ref) return;
  // review r03 (Kimi P1.3): OPEN-0 is filed once per mint, so it is never spent on a stale snapshot or on failed inputs —
  // it waits (per-mint cooldown) and is retried instead
  if (Date.now() - Date.parse(ref.at) > SNAP_STALE_S * 1000) return;
  if (Date.now() < (open0Cooldown.get(mint) ?? 0)) return;
  const snap = { call_id: ref.call_id, index: ref.index };
  const ti = await cg.tokenInfo(mint);
  const th = await cg.topHolders(mint, { holders: '40' });
  if (!ti.ok || !th.ok) {
    open0Cooldown.set(mint, Date.now() + 15 * 60_000);
    log(`OPEN-0 deferred ${pool.slice(0, 6)} — token info ${ti.status} / top holders ${th.status}; retry in 15 min`);
    return;
  }
  // 24 h backfill: walk the cursor until a row predates now − 24 h or 5 pages are read; state the window covered
  const since = Date.now() - 24 * 3600_000;
  const rows: EventRowRef[] = [];
  const ids: string[] = [];
  let cursor: string | undefined;
  let oldest = Date.now();
  // review r03 (P0-2): what the walk OBSERVED decides the coverage sentence — `bracketed` = a row older than 24 h was seen;
  // `listEnd` = CoinGecko had no next page (its history depth is not documented, so that is NOT 24 h of coverage)
  let coverage: 'bracketed' | 'observed' | 'list_end' | 'failed' = 'observed';
  for (let page = 0; page < 5; page++) {
    const r = await cg.liquidityEvents(pool, { per_page: 50, volume_in_usd_greater_than: FLOOR, ...(cursor ? { cursor } : {}) });
    if (!r.ok) {
      ids.push(r.id);
      coverage = 'failed';
      break;
    }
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
    if (past) {
      coverage = 'bracketed';
      oldest = since;
      break;
    }
    if (!cursor) {
      coverage = 'list_end';
      break;
    }
  }
  if (coverage === 'failed') {
    open0Cooldown.set(mint, Date.now() + 15 * 60_000);
    log(`OPEN-0 deferred ${pool.slice(0, 6)} — liquidity_events backfill failed; retry in 15 min`);
    return;
  }
  const windowH = Math.max(0, Math.round((Date.now() - Math.max(oldest, since)) / 3600_000));
  const input = buildOpen0(db, {
    pool, mint, snapshot: snap, tokenInfoCall: ti.ok ? ti.id : null, topHoldersCall: th.ok ? th.id : null,
    backfill: { call_ids: ids, rows, window_h: windowH, floor_usd: FLOOR, coverage }, detected_at: new Date().toISOString(),
  });
  for (const s of input.sanitised) db.prepare(`INSERT INTO sanitised (mint, field, why, call_id, at) VALUES (?,?,?,?,?)`).run(mint, s.field, s.why, ti.id, new Date().toISOString());
  const res = await file(db, input, llmOn() ? drafter : null);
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
    llm: !ai ? 'off (template mode)' : llmOn() ? 'on' : `daily model budget reached (${LLM_DAILY_TOKENS} tokens) — template mode until 00:00 UTC`,
    llm_tokens_today: llmTokensToday(),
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
  kv('status', status); // a restart starts 'ok': never leave the previous process's degraded row behind
  log(`START pid ${process.pid} epoch ${EPOCH} pools ${pools.length} llm ${ai ? 'on' : 'off'} credits_today ${cg.creditsToday()}`);
  let nextSnapAt = Date.now();
  let nextHb = 0;
  let nextAnchor = Date.now() + 10_000;
  const sweepGap = (SWEEP_MIN * 60_000) / pools.length;
  // review r03 (P1-9): each stage fails on its own — a credit-cap or sweep error no longer skips filing and anchoring
  const stage = async (name: string, fn: () => Promise<unknown> | unknown) => {
    try {
      await fn();
    } catch (e) {
      if (e instanceof CreditCapError) setStatus('paused', e.message);
      else {
        counters.errors++;
        log(`LOOP error in ${name} ${String((e as Error).stack ?? e).slice(0, 300)}`);
      }
    }
  };
  let nextReconcile = Date.now();
  rehydrate();
  const interactive = cg.interactive(forms.credits.worker_daily_cap);
  const ctlDeps: CtlDeps = {
    db,
    cg: interactive,
    cfg: { ...forms.admission, dexes: String(uni.megafilter.dexes ?? '').split(',').filter(Boolean) },
    isWatched: (mint) => [...mintOf.values()].includes(mint),
    addPool: (pool, mint, symbol) => addPool(pool, mint, symbol),
    log,
  };
  ctlDeps.wallet = {
    ...ctlDeps,
    cg: interactive,
    poolForMint: (mint) => [...mintOf.entries()].find(([, m]) => m === mint)?.[0] ?? null,
    band: { min: uni.megafilter.reserve_in_usd_min, max: uni.megafilter.reserve_in_usd_max },
    perWallet: forms.admission.wallet_per_connect ?? 3,
    walletSlots: forms.admission.wallet_slots ?? 15,
  };
  const ctl = startCtl(`${DATA}/worker.sock`, ctlDeps);

  while (!stopping) {
    const now = Date.now();
    if (now >= nextSnapAt) {
      nextSnapAt = now + SNAP_S * 1000;
      await stage('snapshot', snapshot);
    }
    await stage('rechecks', async () => {
      for (const rc of rechecks.splice(0).filter((x) => {
        if (x.due > Date.now()) {
          rechecks.push(x);
          return false;
        }
        return true;
      })) {
        // review r03 (P1-4): a due recheck the paced budget cannot afford now is DEFERRED 30 s, never dropped
        if (!budget.take(Date.now())) {
          counters.recheck_deferred++;
          rechecks.push({ ...rc, due: Date.now() + 30_000 });
          continue;
        }
        counters.rechecks++;
        const n = await checkPool(rc.pool, 'recheck');
        if (n === null) {
          // the call failed: retry the SAME lag rung in 30 s instead of advancing the ladder as if nothing was there
          counters.recheck_failed++;
          if ((rc.fails ?? 0) < 3) rechecks.push({ ...rc, fails: (rc.fails ?? 0) + 1, due: Date.now() + 30_000 });
          continue;
        }
        if (n > 0) continue;
        if (rc.lagIdx + 1 < RECHECK_S.length) rechecks.push({ ...rc, lagIdx: rc.lagIdx + 1, due: rc.since + RECHECK_S[rc.lagIdx + 1]! * 1000 });
        else await diagProbe(rc.pool, rc.since - 15 * 60_000);
      }
    });
    if (Date.now() >= nextSweepAt) {
      nextSweepAt = Date.now() + sweepGap;
      const p = pools[sweepIdx++ % pools.length]!.pool;
      counters.sweeps++;
      await stage('sweep', () => checkPool(p, 'sweep'));
    }
    if (Date.now() >= nextReconcile) {
      nextReconcile = Date.now() + RECONCILE_S * 1000;
      await stage('reconcile', reconcileLiq1);
    }
    // opening statements: ≤ 10 per 15 min, core pools in megafilter order
    await stage('open0-queue', () => {
      // admitted-by-request tokens first, bypassing the 10/15 min bucket — but only once a snapshot contains their pool
      const pri = priorityOpen0.find((pl) => snapRef.has(pl));
      if (pri && !filingBusy) {
        priorityOpen0.splice(priorityOpen0.indexOf(pri), 1);
        filingQueue.push(() => open0(pri));
        return;
      }
      const unopened = pools.find((p) => Date.now() >= (open0Cooldown.get(p.base_mint) ?? 0) && !db.prepare(`SELECT 1 FROM filing_keys WHERE key=?`).get(`OPEN-0|${p.base_mint}`));
      if (unopened && snapRef.has(unopened.pool) && !filingBusy && open0Bucket.take(Date.now())) filingQueue.push(() => open0(unopened.pool));
    });
    void pumpFilings();
    if (Date.now() >= nextAnchor) {
      nextAnchor = Date.now() + 60_000;
      await stage('anchor', () => anchorTick(db, new Date(), log));
    }
    if (status.state === 'paused' && cg.creditsToday() < WORKER_CAP) setStatus('ok');
    if (Date.now() >= nextHb) {
      nextHb = Date.now() + 30_000;
      heartbeat();
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  ctl.close();
  heartbeat();
  log('STOP');
}

void main();
