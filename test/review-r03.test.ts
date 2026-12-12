// review r03 (arch lens) regression tests: rounding floor, chain-check degradation, shared-key backoff.
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { Cg } from '../src/lib/cg.js';
import { openDb, type DB } from '../src/lib/db.js';
import { format } from '../src/worker/format.js';
import { chainFromStored } from '../src/worker/forms.js';

function store(db: DB, id: string, body: unknown) {
  const text = JSON.stringify(body);
  db.prepare(`INSERT INTO calls (id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_gz,body_sha256) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, '/rpc', '{}', 'solana_rpc', 'getTransaction', 0, 200, '2026-12-12T00:00:00.000Z', 1, gzipSync(text), createHash('sha256').update(text).digest('hex'),
  );
}

describe('pct_nz (P1-8): a nonzero share never renders as 0.0%', () => {
  it('floors tiny nonzero values, keeps zero and normal values', () => {
    expect(format('pct_nz', '0.0499')).toBe('under 0.1%');
    expect(format('pct_nz', '0.000000000207662211658379')).toBe('under 0.1%');
    expect(format('pct_nz', '0.05')).toBe('0.1%');
    expect(format('pct_nz', '0')).toBe('0.0%');
    expect(format('pct_nz', '12.34')).toBe('12.3%');
  });
  it("leaves the old 'pct' format untouched, so filings already on the ledger re-verify", () => {
    expect(format('pct', '0.0499')).toBe('0.0%');
  });
});

describe('chainFromStored (P0-3)', () => {
  const sig = { result: { slot: 480000000, blockTime: 1797000000, meta: { err: null } } };
  it('a null RPC blockTime states the slot only instead of throwing', () => {
    const db = openDb(':memory:');
    store(db, 'r1', { result: { slot: 480000000, blockTime: null, meta: { err: null } } });
    const r = chainFromStored(db, { id: 'r1', ok: true, body: { result: { slot: 480000000, blockTime: null, meta: { err: null } } } }, '2026-12-12T00:00:00Z');
    expect(JSON.parse(r.check).status).toBe('no_block_time');
    expect(r.facts.map((f) => f.id)).toEqual(['chain_slot']);
  });
  it('a transaction that failed onchain is tx_error even when the times match', () => {
    const db = openDb(':memory:');
    const body = { result: { ...sig.result, meta: { err: { InstructionError: [0, 'Custom'] } } } };
    store(db, 'r2', body);
    const r = chainFromStored(db, { id: 'r2', ok: true, body }, new Date(1797000000 * 1000).toISOString());
    expect(JSON.parse(r.check).status).toBe('tx_error');
  });
});

describe('Cg limiter (P1-1): spacing is reserved before awaiting, 429 backs off', () => {
  const fake = (status: number, headers: Record<string, string> = {}) => () => ({
    asResponse: async () => {
      const res = new Response(JSON.stringify({ data: [] }), { status, headers });
      Object.defineProperty(res, 'url', { value: 'https://pro-api.coingecko.com/api/v3/key' });
      return res;
    },
  });
  it('two concurrent calls are spaced by minGapMs', async () => {
    const cg = new Cg({ apiKey: 'x', minGapMs: 200 });
    const t0 = Date.now();
    await Promise.all([cg.call('key', fake(200)), cg.call('key', fake(200))]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(190);
  });
  it('a 429 with Retry-After blocks the next slot for that long', async () => {
    const cg = new Cg({ apiKey: 'x', minGapMs: 10 });
    const before = Date.now();
    const r = await cg.call('key', fake(429, { 'retry-after': '7' }));
    expect(r.status).toBe(429);
    expect(cg.nextSlotAt - before).toBeGreaterThanOrEqual(6900);
  });
  it('a 5xx without Retry-After backs off 2 s, doubling', async () => {
    const cg = new Cg({ apiKey: 'x', minGapMs: 10 });
    const t = Date.now();
    await cg.call('key', fake(503));
    expect(cg.nextSlotAt - t).toBeGreaterThanOrEqual(1900);
  });
});

import { gateTemplate } from '../src/worker/clerk.js';
import { claimFor as claimFor2 } from '../src/worker/claims.js';

describe('anchored model text (Kimi P0.1)', () => {
  const declared = new Set(['reserve', 'dex']);
  it('withholds a model sentence that cites no fact', () => {
    expect(gateTemplate('The pool on {{fact:dex}} holds {{fact:reserve}}. The pool is empty.', { declared, claim: claimFor2('OPEN-0', null), anchored: true })?.reason).toBe('UNANCHORED_SENTENCE');
  });
  it('passes when every sentence cites a fact; Clerk template text (not anchored) is unaffected', () => {
    expect(gateTemplate('The pool on {{fact:dex}} holds {{fact:reserve}}.', { declared, claim: claimFor2('OPEN-0', null), anchored: true })).toBeNull();
    expect(gateTemplate('State of record at entry, as CoinGecko returned it: the pool on {{fact:dex}} holds {{fact:reserve}}.', { declared, claim: claimFor2('OPEN-0', null) })).toBeNull();
  });
});

// P2: CoinGecko rejected wallet follow-ups whose `to` lay in the future (9 of 9 live wallet_trades calls were HTTP 400).
import { followUpWindow } from '../src/worker/agents.js';
describe('followUpWindow never reaches into the future', () => {
  it('an old event keeps the full pre-registered window', () => {
    const w = followUpWindow('2026-12-12T04:01:46Z', Date.parse('2026-12-12T09:00:00Z'));
    expect(w.from).toBe('2026-12-12T04:01');
    expect(Date.parse(w.to + ':00Z')).toBeGreaterThan(Date.parse(w.from + ':00Z'));
    expect(Date.parse(w.to + ':00Z')).toBeLessThanOrEqual(Date.parse('2026-12-12T09:00:00Z'));
  });
  it('a fresh event clamps `to` to the current minute', () => {
    const now = Date.parse('2026-12-12T04:01:50Z');
    const w = followUpWindow('2026-12-12T04:01:46Z', now);
    expect(w).toEqual({ from: '2026-12-12T04:01', to: '2026-12-12T04:01' });
  });
});

// P2: the filing page/API hid an Investigator run because triggers store '…:46Z' and filings '…:46.000Z' for one instant.
import { investigatorNote } from '../src/web/data.js';
describe('investigatorNote joins on the instant, not the string', () => {
  it('finds the run when the two timestamp spellings differ', () => {
    const db = openDb(':memory:');
    db.prepare(`INSERT INTO triggers (id, form, mint, pool, event_time, detected_at) VALUES (15,'LIQ-1','MINT1','POOL1','2026-12-12T04:01:46Z','2026-12-12T04:02:10Z')`).run();
    db.prepare(`INSERT INTO agent_runs (id, trigger_id, role, model, tool_calls_json, tokens_in, tokens_out) VALUES (127,15,'investigator','m','{"tool_calls":[]}',1,2)`).run();
    const n = investigatorNote(db, { form: 'LIQ-1', mint: 'MINT1', event_time: '2026-12-12T04:01:46.000Z' });
    expect(n?.model).toBe('m');
    expect(investigatorNote(db, { form: 'LIQ-1', mint: 'MINT1', event_time: '2026-12-12T04:01:47.000Z' })).toBeNull();
  });
});
