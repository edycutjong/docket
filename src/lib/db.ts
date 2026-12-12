// Docket ledger store. One SQLite file, WAL, append-only by constraint:
// BEFORE UPDATE / BEFORE DELETE triggers on calls, filings and drafts RAISE(ABORT).
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = Database.Database;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  params_json TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('coingecko','solana_rpc','recorded')),
  family TEXT,
  credits INTEGER NOT NULL DEFAULT 0,
  status INTEGER NOT NULL,
  fetched_at TEXT NOT NULL,
  latency_ms INTEGER,
  body_gz BLOB NOT NULL,
  body_sha256 TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS calls_fetched ON calls(fetched_at);
CREATE TABLE IF NOT EXISTS tokens (mint TEXT PRIMARY KEY, symbol TEXT, name TEXT, pool TEXT, first_seen_at TEXT, tracked INTEGER);
CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY, kind TEXT, subject TEXT, call_id TEXT REFERENCES calls(id), taken_at TEXT, state_json TEXT);
CREATE TABLE IF NOT EXISTS triggers (id INTEGER PRIMARY KEY, form TEXT, mint TEXT, pool TEXT, event_time TEXT, detected_at TEXT, evidence_call_ids TEXT);
CREATE TABLE IF NOT EXISTS agent_runs (id INTEGER PRIMARY KEY, trigger_id INTEGER, role TEXT, model TEXT, tool_calls_json TEXT, tokens_in INT, tokens_out INT, cost_usd REAL, started_at TEXT, ended_at TEXT);
CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY, trigger_id INTEGER,
  mode TEXT NOT NULL CHECK (mode IN ('organic','drill')),
  model TEXT, template_json TEXT,
  verdict TEXT CHECK (verdict IN ('filed','withheld')),
  reason TEXT CHECK (reason IN ('DIGIT_IN_PROSE','NUMBER_WORD','OOV_WORD','SCHEMA','UNKNOWN_SLOT','UNBOUND_FACT','CLAIM_MISMATCH','UNANCHORED_SENTENCE')),
  offending_word TEXT, created_at TEXT
);
CREATE TABLE IF NOT EXISTS filings (
  no TEXT PRIMARY KEY,
  seq INTEGER UNIQUE NOT NULL, form TEXT NOT NULL, mint TEXT NOT NULL, pool TEXT,
  event_time TEXT, filed_at TEXT NOT NULL, late_by_s INTEGER,
  facts_json TEXT NOT NULL,
  text_rendered TEXT NOT NULL, template_json TEXT NOT NULL, drafter TEXT NOT NULL,
  filing_hash TEXT NOT NULL, chain_check TEXT
);
CREATE TABLE IF NOT EXISTS anchors (id INTEGER PRIMARY KEY, hour_utc TEXT UNIQUE, first_seq INT, last_seq INT, n_filings INT, root_hex TEXT, memo_sig TEXT, slot INT, block_time TEXT, status TEXT);
CREATE TABLE IF NOT EXISTS filing_keys (key TEXT PRIMARY KEY, no TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events_seen (event_id TEXT PRIMARY KEY, pool TEXT NOT NULL, kind TEXT, volume_in_usd TEXT, block_timestamp TEXT, tx_hash TEXT, tx_from_address TEXT, call_id TEXT NOT NULL, row_index INTEGER NOT NULL, detected_at TEXT NOT NULL, via TEXT);
CREATE TABLE IF NOT EXISTS checks (id INTEGER PRIMARY KEY, pool TEXT, at TEXT, via TEXT, result TEXT, n_rows INTEGER, call_ids TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS sanitised (id INTEGER PRIMARY KEY, mint TEXT, field TEXT, why TEXT, call_id TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, at TEXT);
-- review r03: every LIQ-1 filing attempt that did not file (error / deferred at the credit cap / skipped / given up), so an
-- observed event is retried from the DB after a crash or restart and never vanishes without a trace
CREATE TABLE IF NOT EXISTS liq1_attempts (id INTEGER PRIMARY KEY, key TEXT NOT NULL, at TEXT NOT NULL, outcome TEXT NOT NULL, note TEXT);
CREATE INDEX IF NOT EXISTS liq1_attempts_key ON liq1_attempts (key);
CREATE INDEX IF NOT EXISTS calls_family_path ON calls (family, path, fetched_at);
CREATE INDEX IF NOT EXISTS snapshots_kind_taken ON snapshots (kind, taken_at);
-- web admission log (the worker is the only writer): ip is stored only as a salted-hash prefix, for the per-IP limit
CREATE TABLE IF NOT EXISTS admissions (id INTEGER PRIMARY KEY, mint TEXT NOT NULL, ip_h TEXT NOT NULL, at TEXT NOT NULL, outcome TEXT NOT NULL, pool TEXT, note TEXT);
CREATE INDEX IF NOT EXISTS admissions_at ON admissions (at);
CREATE TABLE IF NOT EXISTS seen_wallets (wallet TEXT PRIMARY KEY, first_seen_at TEXT, signed_at TEXT, nonce TEXT, signature TEXT, sig_verified INTEGER CHECK (sig_verified IN (0,1)));
-- P1d: "my docket". The worker is the only writer. A wallet view = one stored wallet-balances call + what the Clerk did with it;
-- a receipt = the view-time line (wallet value ÷ pool reserve) with the two stored calls behind it, recomputable from /r/<id>.
CREATE TABLE IF NOT EXISTS wallet_views (id INTEGER PRIMARY KEY, wallet TEXT NOT NULL, call_id TEXT NOT NULL, at TEXT NOT NULL, ip_h TEXT, indexed_at TEXT, result_json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS wallet_views_wallet ON wallet_views (wallet, id);
CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, wallet TEXT NOT NULL, mint TEXT NOT NULL, pool TEXT NOT NULL, wallet_call_id TEXT NOT NULL, wallet_pointer TEXT NOT NULL, held_raw TEXT NOT NULL, pool_call_id TEXT NOT NULL, pool_pointer TEXT NOT NULL, reserve_raw TEXT NOT NULL, ratio_raw TEXT NOT NULL, formula TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS receipts_wallet ON receipts (wallet, created_at);
`;

const APPEND_ONLY = ['calls', 'filings', 'drafts', 'filing_keys', 'events_seen', 'liq1_attempts', 'admissions'] as const;

export function appendOnlyTriggers(): string {
  return APPEND_ONLY.map(
    (t) => `
CREATE TRIGGER IF NOT EXISTS ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;`,
  ).join('\n');
}

/**
 * P7: the Clerk can return UNANCHORED_SENTENCE but ledgers created before that value joined the CHECK reject the row, so the
 * struck draft was never recorded. SQLite cannot ALTER a CHECK; the in-place text patch below keeps the table, its rows and its
 * append-only triggers untouched (every existing row already satisfies the wider CHECK).
 */
export function widenDraftReasonCheck(db: DB): void {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='drafts'").get() as { sql: string } | undefined;
  if (!row || row.sql.includes('UNANCHORED_SENTENCE')) return;
  const next = row.sql.replace("'CLAIM_MISMATCH'))", "'CLAIM_MISMATCH','UNANCHORED_SENTENCE'))");
  if (next === row.sql) return;
  // better-sqlite3 refuses writable_schema (defensive mode), so rebuild the table: same columns, same ids, same rows.
  db.transaction(() => {
    db.exec('DROP TRIGGER IF EXISTS drafts_no_update; DROP TRIGGER IF EXISTS drafts_no_delete;');
    db.exec('ALTER TABLE drafts RENAME TO drafts_old');
    db.exec(next);
    db.exec('INSERT INTO drafts SELECT * FROM drafts_old');
    db.exec('DROP TABLE drafts_old');
    db.exec(appendOnlyTriggers());
  })();
}

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // review r03: a second process (status/proof scripts now, the web UI next) must wait for the lock, not fail with SQLITE_BUSY
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);
  db.exec(appendOnlyTriggers());
  widenDraftReasonCheck(db);
  return db;
}
