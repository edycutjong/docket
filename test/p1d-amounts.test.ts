// P1d: amount-level chain check against the REAL recorded Solana transaction (test/fixtures/recorded/rpc-getTransaction-TOWN.json).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { openDb, type DB } from '../src/lib/db.js';
import { chainFromStored, type AmountClaim } from '../src/worker/forms.js';
import { verifyFact } from '../src/worker/facts.js';
import { chainLevel } from '../src/web/data.js';

const POOL = 'Gz3BB2mXZnLnQMxKRWj6eUYi9EyY8NyYEf8Fx5dGSe4B';
const BASE = 'Hua2idSeCeFDRjergyvcpYB5ryx3P545gT4DWXbZQ6tH';
const QUOTE = 'So11111111111111111111111111111111111111112';
const rpc = JSON.parse(readFileSync('test/fixtures/recorded/rpc-getTransaction-TOWN.json', 'utf8')).body;
const ev = JSON.parse(readFileSync('test/fixtures/recorded/liquidity_events-TOWN.json', 'utf8')).body.data[0].attributes;
const BT = ev.block_timestamp as string;

function store(db: DB, id: string, body: unknown) {
  const text = JSON.stringify(body);
  db.prepare(`INSERT INTO calls (id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_gz,body_sha256) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, '/rpc', '{}', 'solana_rpc', 'getTransaction', 0, 200, '2026-12-12T00:00:00.000Z', 1, gzipSync(text), createHash('sha256').update(text).digest('hex'),
  );
}
const claim = (o: Partial<AmountClaim> = {}): AmountClaim => ({
  pool: POOL, kind: 'remove', base: { mint: BASE, amount: ev.base_token_amount }, quote: { mint: QUOTE, amount: ev.quote_token_amount }, ...o,
});

describe('amounts ✓ (P1d)', () => {
  it('the recorded remove: the pool accounts moved by exactly the row amounts → amounts_match, facts re-verify', () => {
    const db = openDb(':memory:');
    store(db, 'r', rpc);
    const r = chainFromStored(db, { id: 'r', ok: true, body: rpc }, BT, claim());
    expect(JSON.parse(r.check).status).toBe('amounts_match');
    expect(r.facts.map((f) => f.id)).toEqual(['chain_slot', 'chain_time', 'pool_base_pre', 'pool_base_post', 'pool_quote_pre', 'pool_quote_post', 'moved_base', 'moved_quote']);
    const all = new Map(r.facts.map((f) => [f.id, f]));
    for (const f of r.facts) expect(verifyFact(db, f, all), f.id).toBeNull();
    expect(r.line).toMatch(/equal to the amounts CoinGecko lists/);
    expect(chainLevel(r.check).rank).toBe(3);
  });
  it('a row whose amounts differ from the balance change → amounts_mismatch (never ✓), rank stays 2', () => {
    const db = openDb(':memory:');
    store(db, 'r', rpc);
    const r = chainFromStored(db, { id: 'r', ok: true, body: rpc }, BT, claim({ quote: { mint: QUOTE, amount: '999' } }));
    expect(JSON.parse(r.check).status).toBe('amounts_mismatch');
    expect(r.line).toMatch(/does not equal/);
    expect(chainLevel(r.check).rank).toBe(2);
  });
  it('a pool that owns no balance entry in the transaction (router case) → amounts_unchecked, said so', () => {
    const db = openDb(':memory:');
    store(db, 'r', rpc);
    const r = chainFromStored(db, { id: 'r', ok: true, body: rpc }, BT, claim({ pool: 'NotThePool1111111111111111111111111111111111' }));
    expect(JSON.parse(r.check).status).toBe('amounts_unchecked');
    expect(r.facts.map((f) => f.id)).toEqual(['chain_slot', 'chain_time']);
    expect(r.line).toMatch(/Amount check: not performed/);
    expect(chainLevel(r.check).rank).toBe(2);
  });
  it('a remove claimed as an add is a mismatch (direction matters)', () => {
    const db = openDb(':memory:');
    store(db, 'r', rpc);
    const r = chainFromStored(db, { id: 'r', ok: true, body: rpc }, BT, claim({ kind: 'add' }));
    expect(JSON.parse(r.check).amounts).toBe('amounts_mismatch');
  });
  it('without a claim the check is the old two-rung result', () => {
    const db = openDb(':memory:');
    store(db, 'r', rpc);
    expect(JSON.parse(chainFromStored(db, { id: 'r', ok: true, body: rpc }, BT).check).status).toBe('match');
  });
});

import { decEqualExact } from '../src/worker/forms.js';
describe('decEqualExact — no relative tolerance', () => {
  it('equal to the listed digits → true; off in the last listed digit → false; wrong direction → false', () => {
    expect(decEqualExact('9700510524.134724', '7458283987.112065', 'remove', '2242226537.022659')).toBe(true);
    expect(decEqualExact('9700510524.134724', '7458283987.112065', 'remove', '2242226537.022660')).toBe(false);
    expect(decEqualExact('9700510524.134724', '7458283987.112065', 'add', '2242226537.022659')).toBe(false);
    expect(decEqualExact('1000000000', '0.5', 'remove', '999999999.5')).toBe(true);
    expect(decEqualExact('1000000000', '0.5', 'remove', '999999999')).toBe(false); // 1e9-scale slack is gone
  });
  it('a row listed to fewer decimals than the chain is compared at the row’s precision', () => {
    expect(decEqualExact('520.662125794', '400.313510527', 'remove', '120.3486')).toBe(true); // 120.348615267 rounds to 120.3486 at 4 dp
    expect(decEqualExact('520.662125794', '400.313510527', 'remove', '120.3487')).toBe(false);
  });
});
