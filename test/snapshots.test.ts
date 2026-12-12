// review r03 FOUND: reserve before/after must come from a snapshot that CONTAINS the pool and is not stale.
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { openDb, type DB } from '../src/lib/db.js';
import { snapshotsAround } from '../src/worker/forms.js';

function snap(db: DB, id: string, at: string, pools: string[]) {
  const text = JSON.stringify({ data: pools.map((p) => ({ attributes: { address: p, reserve_in_usd: '1000' }, relationships: { dex: { data: { id: 'pumpswap' } } } })) });
  db.prepare(`INSERT INTO calls (id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_gz,body_sha256) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, '/networks/solana/pools/multi/x', '{}', 'coingecko', 'pools_multi', 1, 200, at, 1, gzipSync(text), createHash('sha256').update(text).digest('hex'),
  );
  db.prepare(`INSERT INTO snapshots (kind, subject, call_id, taken_at, state_json) VALUES (?,?,?,?,?)`).run('pools_multi', 'universe', id, at, '{}');
}

describe('snapshotsAround (per pool, staleness-bounded)', () => {
  it('skips a nearer snapshot that does not contain the pool and takes the nearest one that does', () => {
    const db = openDb(':memory:');
    snap(db, 's1', '2026-12-12T00:00:00.000Z', ['A', 'B']);
    snap(db, 's2', '2026-12-12T00:01:00.000Z', ['A']); // B missing (universe changed)
    snap(db, 's3', '2026-12-12T00:03:00.000Z', ['A', 'B']);
    const r = snapshotsAround(db, 'B', '2026-12-12T00:02:00.000Z', 300);
    expect(r.before).toEqual({ call_id: 's1', index: 1 });
    expect(r.after).toEqual({ call_id: 's3', index: 1 });
  });
  it('does not cite a snapshot older/newer than the bound as before/after (worker gap) but keeps the nearest for the DEX id', () => {
    const db = openDb(':memory:');
    snap(db, 'old', '2026-12-12T00:00:00.000Z', ['A']);
    snap(db, 'late', '2026-12-12T02:00:00.000Z', ['A']);
    const r = snapshotsAround(db, 'A', '2026-12-12T01:00:00.000Z', 300);
    expect(r.before).toBeNull();
    expect(r.after).toBeNull();
    expect(r.nearest).toEqual({ call_id: 'late', index: 0 });
  });
  it('a pool never snapshotted has no nearest either (DEX renders unknown, honestly)', () => {
    const db = openDb(':memory:');
    snap(db, 's1', '2026-12-12T00:00:00.000Z', ['A']);
    expect(snapshotsAround(db, 'Z', '2026-12-12T00:00:30.000Z', 300)).toEqual({ before: null, after: null, nearest: null });
  });
});

import { literalOf } from '../src/worker/clerk.js';
import { claimFor, claimLint } from '../src/worker/claims.js';
import { noNumerals } from '../src/worker/numwords.js';
import { COVERAGE_SENTENCE } from '../src/worker/forms.js';

describe('review r03 static Clerk sentences pass their own gates', () => {
  it('OPEN-0 coverage sentences: no numerals, no claim-lint hit', () => {
    for (const s of Object.values(COVERAGE_SENTENCE)) {
      expect(noNumerals(literalOf(s)), s).toBeNull();
      expect(claimLint(literalOf(s), claimFor('OPEN-0', null)), s).toBeNull();
    }
  });
});

describe('snapshotsAround: the edge cache (review r03 P1-7)', () => {
  it('does not take an "after" snapshot fetched inside the cache TTL of the block time', () => {
    const db = openDb(':memory:');
    snap(db, 'b', '2026-12-12T00:00:00.000Z', ['A']);
    snap(db, 'cached', '2026-12-12T00:00:35.000Z', ['A']); // 5 s after the block: may be a pre-event cached body
    snap(db, 'fresh', '2026-12-12T00:01:30.000Z', ['A']);
    const r = snapshotsAround(db, 'A', '2026-12-12T00:00:30.000Z', 300, 10);
    expect(r.after).toEqual({ call_id: 'fresh', index: 0 });
  });
});
