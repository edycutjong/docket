// Day-0 kill test — the data-path half (build-plan row "Kill test", architecture.md Differ).
// Independent of the Clerk/Drafter: a minimal Differ + events recorder watching the 50
// pre-registered pools for 6 h at the SHIPPED cadence (60 s pools/multi snapshot → trigger
// checks with +60/+120/+240 s rechecks, + a 15-min sweep of every pool), recording for each
// real event (a liquidity_events row returned with volume_in_usd_greater_than = liq_event_usd)
// detected_at − block_timestamp, with the stored call. Credits = Docket's OWN local count.
//
// PASS (pre-registered, config/forms.json kill_test): ≥ 10 events detected ≤ 300 s after their
// onchain block_timestamp, AND projected credits/day ≤ 25,000. Otherwise docket is dropped.
//
// Detached launch (survives the session):  see docs/KILLTEST.md "How it runs".
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Cg, CreditCapError, loadApiKey, type CallResult } from '../src/lib/cg.js';
import { openDb } from '../src/lib/db.js';
import { num, TokenBucket, triggers, type PoolSnap } from '../src/lib/differ.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const DIR = process.env.KILLTEST_DIR ?? 'evidence/killtest';
mkdirSync(`${DIR}/calls`, { recursive: true });
const forms = JSON.parse(readFileSync('config/forms.json', 'utf8'));
const uni = JSON.parse(readFileSync('config/universe.json', 'utf8'));
const FLOOR: number = forms['LIQ-1'].liq_event_usd;
const COOLDOWN_S: number = forms['LIQ-1'].cooldown_s;
const TRIGGER_BUDGET: number = forms['LIQ-1'].trigger_budget_per_day;
const SNAP_S: number = forms.cadence.snapshot_s;
const SWEEP_MIN: number = forms.cadence.sweep_min;
const RECHECK_S: number[] = forms.cadence.recheck_lag_s;
// trigger/recheck budget is paced by a token bucket (see TokenBucket); burst is an implementation constant
const DURATION_H: number = Number(process.env.KILLTEST_HOURS ?? forms.kill_test.duration_h);
const PASS_EVENTS: number = forms.kill_test.pass_events;
const PASS_LAT_S: number = forms.kill_test.pass_latency_s;
const MAX_CREDITS_DAY: number = forms.credits.kill_rule_daily_max;
const pools: string[] = uni.pools.map((p: Json) => p.pool);
const symbolOf = new Map<string, string>(uni.pools.map((p: Json) => [p.pool, p.symbol]));

const db = openDb(process.env.DOCKET_DB ?? 'data/killtest.db');
const cg = new Cg({ apiKey: loadApiKey(), db, dailyCap: forms.credits.worker_daily_cap, minGapMs: 250 });

// ---- state (resumable: a restart continues the same 6 h window, seen ids reloaded) ----
const STATE = `${DIR}/state.json`;
const EVENTS = `${DIR}/events.jsonl`;
const LOG = `${DIR}/run.log`;
const state: { started_at: string; ends_at: string; pid_history: number[]; universe_picked_at: string } = existsSync(STATE)
  ? JSON.parse(readFileSync(STATE, 'utf8'))
  : (() => {
      const s = new Date();
      return { started_at: s.toISOString(), ends_at: new Date(s.getTime() + DURATION_H * 3600_000).toISOString(), pid_history: [], universe_picked_at: uni.picked_at };
    })();
state.pid_history.push(process.pid);
writeFileSync(STATE, JSON.stringify(state, null, 2));
const START_MS = Date.parse(state.started_at);
const END_MS = Date.parse(state.ends_at);

interface Recorded {
  id: string;
  pool: string;
  symbol: string;
  kind: string;
  volume_in_usd: string;
  block_timestamp: string;
  tx_hash: string;
  detected_at: string;
  latency_s: number;
  via: 'trigger' | 'recheck' | 'sweep';
  call_id: string;
  body_sha256: string;
}
const seen = new Set<string>();
const events: Recorded[] = [];
if (existsSync(EVENTS))
  for (const l of readFileSync(EVENTS, 'utf8').split('\n').filter(Boolean)) {
    const e = JSON.parse(l) as Recorded;
    seen.add(e.id);
    events.push(e);
  }
const watermark = new Map<string, number>(); // newest block_timestamp seen per pool (ms)
const log = (m: string) => appendFileSync(LOG, `${new Date().toISOString()} ${m}\n`);
const counters = { snapshots: 0, trigger_checks: 0, rechecks: 0, sweep_checks: 0, diag_probes: 0, diag_sub_floor_rows: 0, errors: 0, http_non_2xx: 0, budget_skips: 0, trigger_candidates: 0 };
// one paced budget for trigger checks + rechecks + diag probes (forms.json LIQ-1.trigger_budget_per_day)
const budget = new TokenBucket(TRIGGER_BUDGET, Number(process.env.TRIGGER_BURST ?? 120), Date.now());
const keyContext: { at: string; account_used: number }[] = [];

function saveCall(r: CallResult) {
  writeFileSync(`${DIR}/calls/${r.id}.json`, JSON.stringify({ call_id: r.id, path: r.path, params: r.params, status: r.status, fetched_at: r.fetchedAt, body_sha256: r.sha256, body: r.body }));
}

/** One liquidity_events check with the Differ's cursor walk (never rests on page-1 counts). */
async function checkPool(pool: string, via: Recorded['via']): Promise<number> {
  let cursor: string | undefined;
  let found = 0;
  for (let page = 0; page < 5; page++) {
    const r = await cg.liquidityEvents(pool, { per_page: 50, volume_in_usd_greater_than: FLOOR, ...(cursor ? { cursor } : {}) });
    if (!r.ok) {
      counters.http_non_2xx++;
      log(`HTTP ${r.status} liquidity_events ${pool} ${r.rawText.slice(0, 120)}`);
      return found;
    }
    const rows = ((r.body as Json).data ?? []) as Json[];
    const wm = watermark.get(pool) ?? 0;
    let newOnPage = 0;
    let allNewer = rows.length > 0;
    for (const row of rows) {
      const a = row.attributes;
      const t = Date.parse(a.block_timestamp);
      if (!(t > wm)) allNewer = false;
      if (t > (watermark.get(pool) ?? 0)) watermark.set(pool, t);
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      if (t < START_MS) continue; // happened before the test window — not counted
      const e: Recorded = {
        id: row.id,
        pool,
        symbol: symbolOf.get(pool) ?? '',
        kind: a.kind,
        volume_in_usd: a.volume_in_usd,
        block_timestamp: a.block_timestamp,
        tx_hash: a.tx_hash,
        detected_at: r.fetchedAt,
        latency_s: Math.round((Date.parse(r.fetchedAt) - t) / 1000),
        via,
        call_id: r.id,
        body_sha256: r.sha256,
      };
      events.push(e);
      appendFileSync(EVENTS, JSON.stringify(e) + '\n');
      newOnPage++;
      log(`EVENT ${e.symbol} ${e.kind} $${num(e.volume_in_usd).toFixed(0)} onchain ${e.block_timestamp} latency ${e.latency_s}s via ${via}`);
    }
    if (newOnPage) saveCall(r);
    found += newOnPage;
    cursor = (r.body as Json).meta?.next_cursor;
    // walk on only while the whole page is newer than what we had (there may be more unseen rows)
    if (!cursor || !allNewer || wm === 0) break;
  }
  return found;
}

/** Diagnostic only (never counts): one call WITHOUT the floor, page 1 — "N rows under $1,000" vs "no row". */
async function diagProbe(pool: string, sinceMs: number) {
  if (!budget.take(Date.now())) return void counters.budget_skips++;
  counters.diag_probes++;
  const r = await cg.liquidityEvents(pool, { per_page: 50 });
  const rows = ((r.body as Json).data ?? []) as Json[];
  const sub = rows.filter((x) => Date.parse(x.attributes.block_timestamp) >= sinceMs && num(x.attributes.volume_in_usd) <= FLOOR).length;
  counters.diag_sub_floor_rows += sub;
}

function report(final: boolean) {
  const now = Date.now();
  const elapsedH = Math.max(1e-9, (Math.min(now, END_MS) - START_MS) / 3600_000);
  const lats = events.map((e) => e.latency_s).sort((a, b) => a - b);
  const q = (p: number) => (lats.length ? lats[Math.min(lats.length - 1, Math.floor(p * lats.length))] : null);
  const credits = Object.values(cg.counts).reduce((a, c) => a + c.credits, 0) + priorCredits;
  const within = events.filter((e) => e.latency_s <= PASS_LAT_S).length;
  const perDay = Math.round((credits / elapsedH) * 24);
  const r = {
    final,
    written_at: new Date(now).toISOString(),
    started_at: state.started_at,
    ends_at: state.ends_at,
    elapsed_h: +elapsedH.toFixed(3),
    universe: { pools: pools.length, picked_at: uni.picked_at, dexes: uni.megafilter.dexes },
    pre_registered: { floor_usd: FLOOR, pass_events: PASS_EVENTS, pass_latency_s: PASS_LAT_S, max_credits_day: MAX_CREDITS_DAY, snapshot_s: SNAP_S, sweep_min: SWEEP_MIN, recheck_s: RECHECK_S, cooldown_s: COOLDOWN_S },
    event_time_branch: 'a (CoinGecko block_timestamp; cross-checked against RPC blockTime in the spike)',
    events_recorded: events.length,
    events_within_latency: within,
    latency_s: { p50: q(0.5), p90: q(0.9), max: lats.at(-1) ?? null, min: lats[0] ?? null },
    by_via: events.reduce<Record<string, number>>((m, e) => ((m[e.via] = (m[e.via] ?? 0) + 1), m), {}),
    by_kind: events.reduce<Record<string, number>>((m, e) => ((m[e.kind] = (m[e.kind] ?? 0) + 1), m), {}),
    credits_docket_local: credits,
    credits_per_day_projected: perDay,
    credits_by_family: cg.counts,
    account_key_context: keyContext.slice(-3),
    counters,
    pass: final ? within >= PASS_EVENTS && perDay <= MAX_CREDITS_DAY : null,
    pass_so_far: { events_within_latency: `${within}/${PASS_EVENTS}`, credits_ok: perDay <= MAX_CREDITS_DAY },
  };
  writeFileSync(`${DIR}/${final ? 'report.json' : 'report-interim.json'}`, JSON.stringify(r, null, 2));
  return r;
}

function heartbeat(phase: string) {
  writeFileSync(`${DIR}/heartbeat.json`, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), phase, events: events.length, ends_at: state.ends_at, credits_local: Object.values(cg.counts).reduce((a, c) => a + c.credits, 0) + priorCredits }));
}

// credits spent by earlier PIDs of this same run (resume) — from the killtest db
const priorCredits = (db.prepare(`SELECT COALESCE(SUM(credits),0) n FROM calls WHERE fetched_at >= ?`).get(state.started_at) as { n: number }).n;

// ---------------------------------------------------------------- main loop
let stop = false;
process.on('SIGTERM', () => (stop = true));
process.on('SIGINT', () => (stop = true));
log(`START pid=${process.pid} window ${state.started_at} → ${state.ends_at}; ${pools.length} pools; floor $${FLOOR}; resumed=${state.pid_history.length > 1}`);

let prev = new Map<string, PoolSnap>();
const lastChecked = new Map<string, number>();
const rechecks: { pool: string; at: number; step: number; since: number }[] = [];
let nextSweep = Date.now(); // first sweep at t=0 sets the per-pool watermarks
let nextKey = Date.now();

while (!stop && Date.now() < END_MS) {
  const loopStart = Date.now();
  try {
    // 1) snapshot (60 s)
    const s = await cg.poolsMulti(pools);
    counters.snapshots++;
    if (s.ok) {
      const next: PoolSnap[] = (((s.body as Json).data ?? []) as Json[]).map((d) => ({
        pool: d.attributes.address,
        reserve_in_usd: num(d.attributes.reserve_in_usd),
        base_token_price_usd: num(d.attributes.base_token_price_usd),
        at: s.fetchedAt,
      }));
      // 2) due rechecks first (pools that already moved past the floor), then new triggers by move size
      for (const rc of rechecks.filter((x) => x.at <= Date.now())) {
        rechecks.splice(rechecks.indexOf(rc), 1);
        if (!budget.take(Date.now())) {
          counters.budget_skips++;
          continue;
        }
        counters.rechecks++;
        const found = await checkPool(rc.pool, 'recheck');
        if (found) {
          for (let i = rechecks.length - 1; i >= 0; i--) if (rechecks[i]!.pool === rc.pool) rechecks.splice(i, 1);
        } else if (rc.step === RECHECK_S.length - 1) {
          await diagProbe(rc.pool, rc.since);
        }
      }
      const trig = triggers(prev, next, lastChecked, Date.now(), { liqEventUsd: FLOOR, cooldownS: COOLDOWN_S, budgetLeft: budget.available(Date.now()) });
      counters.trigger_candidates += trig.length;
      for (const t of trig) {
        if (!budget.take(Date.now())) {
          counters.budget_skips++;
          break;
        }
        counters.trigger_checks++;
        lastChecked.set(t.pool, Date.now());
        const found = await checkPool(t.pool, 'trigger');
        if (!found) RECHECK_S.forEach((lag, i) => rechecks.push({ pool: t.pool, at: Date.now() + lag * 1000, step: i, since: Date.parse(s.fetchedAt) - SNAP_S * 1000 }));
      }
      prev = new Map(next.map((n) => [n.pool, n]));
    } else {
      counters.http_non_2xx++;
      log(`HTTP ${s.status} pools/multi ${s.rawText.slice(0, 160)}`);
    }
    // 3) 15-min round-robin sweep of every watched pool
    if (Date.now() >= nextSweep) {
      for (const p of pools) {
        counters.sweep_checks++;
        await checkPool(p, 'sweep');
      }
      nextSweep += SWEEP_MIN * 60_000;
      report(false);
    }
    // 4) account-wide /key reading — CONTEXT only (shared key), every 15 min
    if (Date.now() >= nextKey) {
      const k = await cg.key();
      keyContext.push({ at: k.fetchedAt, account_used: (k.body as Json).current_total_monthly_calls });
      nextKey += 15 * 60_000;
    }
  } catch (e) {
    counters.errors++;
    log(`ERROR ${e instanceof Error ? e.message : String(e)}`);
    if (e instanceof CreditCapError) break;
  }
  heartbeat('running');
  const wait = loopStart + SNAP_S * 1000 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

const final = Date.now() >= END_MS;
const r = report(final);
heartbeat(final ? 'finished' : 'stopped');
log(`${final ? 'FINISHED' : 'STOPPED'} events=${r.events_recorded} within=${r.events_within_latency} credits/day=${r.credits_per_day_projected} pass=${r.pass}`);
