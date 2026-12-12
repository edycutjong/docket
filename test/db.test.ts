import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/lib/db.js';

const insertCall = (db: ReturnType<typeof openDb>, id: string) =>
  db.prepare(`INSERT INTO calls (id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_gz,body_sha256) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, '/onchain/x', '{}', 'coingecko', 'pool', 1, 200, '2026-12-12T00:00:00Z', 10, gzipSync('{}'), 'ab');

describe('append-only ledger', () => {
  it('rejects UPDATE and DELETE on calls', () => {
    const db = openDb(':memory:');
    insertCall(db, 'c_1');
    expect(() => db.prepare(`UPDATE calls SET status=500 WHERE id='c_1'`).run()).toThrow(/append-only/);
    expect(() => db.prepare(`DELETE FROM calls WHERE id='c_1'`).run()).toThrow(/append-only/);
  });
  it('rejects UPDATE and DELETE on filings and drafts', () => {
    const db = openDb(':memory:');
    db.prepare(`INSERT INTO filings (no,seq,form,mint,filed_at,facts_json,text_rendered,template_json,drafter,filing_hash) VALUES ('DKT-2026-000001',1,'LIQ-1','m','t','[]','x','{}','template','h')`).run();
    db.prepare(`INSERT INTO drafts (trigger_id,mode,verdict,created_at) VALUES (1,'organic','withheld','t')`).run();
    for (const t of ['filings', 'drafts']) {
      expect(() => db.prepare(`DELETE FROM ${t}`).run()).toThrow(/append-only/);
    }
    expect(() => db.prepare(`UPDATE filings SET text_rendered='y'`).run()).toThrow(/append-only/);
  });
  it('enforces the source and reason vocabularies', () => {
    const db = openDb(':memory:');
    expect(() =>
      db.prepare(`INSERT INTO calls (id,path,params_json,source,status,fetched_at,body_gz,body_sha256) VALUES ('c_2','/x','{}','made_up',200,'t',x'00','s')`).run(),
    ).toThrow(/CHECK/);
    expect(() => db.prepare(`INSERT INTO drafts (trigger_id,mode,reason) VALUES (1,'organic','VIBES')`).run()).toThrow(/CHECK/);
  });
});

import { widenDraftReasonCheck } from '../src/lib/db.js';
import Database from 'better-sqlite3';
import { SCHEMA, appendOnlyTriggers } from '../src/lib/db.js';
describe('drafts.reason CHECK covers every Clerk reason (P7)', () => {
  it('accepts UNANCHORED_SENTENCE on a fresh DB and on a legacy DB after the in-place widening', () => {
    const fresh = openDb(':memory:');
    fresh.prepare("INSERT INTO drafts (mode,verdict,reason) VALUES ('organic','withheld','UNANCHORED_SENTENCE')").run();
    const legacy = new Database(':memory:');
    legacy.exec(SCHEMA.replace(",'UNANCHORED_SENTENCE'", ''));
    legacy.exec(appendOnlyTriggers());
    expect(() => legacy.prepare("INSERT INTO drafts (mode,verdict,reason) VALUES ('organic','withheld','UNANCHORED_SENTENCE')").run()).toThrow();
    widenDraftReasonCheck(legacy as never);
    legacy.prepare("INSERT INTO drafts (mode,verdict,reason) VALUES ('organic','withheld','UNANCHORED_SENTENCE')").run();
    expect(() => legacy.prepare("UPDATE drafts SET reason='SCHEMA'").run()).toThrow(/append-only/);
  });
});
