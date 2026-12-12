// Anchorer — for every UTC hour that contains filings, the Merkle root of their filing hashes (seq order)
// goes into one Solana Memo. Without the human's keypair (ANCHOR=off) the root is still computed and stored
// with status `no_key`; the product says "not anchored". When a key arrives, pending hours are posted in order
// (the memo's block time then shows it was posted late — never back-dated).
import { writeFileSync } from 'node:fs';
import { Connection, type Keypair } from '@solana/web3.js';
import type { DB } from '../lib/db.js';
import { loadKeypair, memoText, sendMemo } from '../lib/anchor.js';
import { EMPTY_ROOT, merkleRoot } from '../lib/merkle.js';
import { RPC_URL } from '../lib/rpc.js';

export const ANCHOR_KEY_PATH = process.env.ANCHOR_KEYPAIR ?? `${process.env.HOME}/.config/docket/anchor.json`;

export const hourOf = (iso: string) => iso.slice(0, 13); // 2026-12-12T03

export function sealHour(db: DB, hour: string): { hour: string; n: number; root: string; first: number; last: number } | null {
  if (db.prepare(`SELECT 1 FROM anchors WHERE hour_utc = ?`).get(hour)) return null;
  const rows = db.prepare(`SELECT seq, filing_hash FROM filings WHERE substr(filed_at,1,13) = ? ORDER BY seq`).all(hour) as { seq: number; filing_hash: string }[];
  if (!rows.length) return null;
  const root = merkleRoot(rows.map((r) => r.filing_hash));
  const first = rows[0]!.seq;
  const last = rows[rows.length - 1]!.seq;
  db.prepare(`INSERT INTO anchors (hour_utc, first_seq, last_seq, n_filings, root_hex, status) VALUES (?,?,?,?,?,?)`).run(hour, first, last, rows.length, root, 'pending');
  return { hour, n: rows.length, root, first, last };
}

/** Seal every finished hour that has filings, then post every pending anchor if a key exists. */
export async function anchorTick(db: DB, now = new Date(), log: (m: string) => void = () => {}): Promise<void> {
  const current = hourOf(now.toISOString());
  const hours = db.prepare(`SELECT DISTINCT substr(filed_at,1,13) AS h FROM filings WHERE substr(filed_at,1,13) < ? ORDER BY h`).all(current) as { h: string }[];
  for (const { h } of hours) {
    const s = sealHour(db, h);
    if (s) log(`ANCHOR sealed ${h} n=${s.n} root=${s.root.slice(0, 12)}`);
  }
  const kp = await loadKeypair(ANCHOR_KEY_PATH).catch(() => null);
  if (!kp) {
    db.prepare(`UPDATE anchors SET status='no_key' WHERE status='pending'`).run();
    return;
  }
  const conn = new Connection(process.env.ANCHOR_RPC_URL ?? RPC_URL, 'confirmed');
  const todo = db.prepare(`SELECT * FROM anchors WHERE status IN ('pending','no_key','failed') ORDER BY hour_utc`).all() as { id: number; hour_utc: string; first_seq: number; last_seq: number; n_filings: number; root_hex: string; status: string }[];
  for (const a of todo) {
    // re-verify the root from the ledger before signing anything — with EXACTLY the set sealHour sealed: filings filed in
    // that UTC hour AND inside its seq range (review r03 P1-5: a seq range alone could pull in another hour's filing after a
    // backward clock step; an hour alone could pull in a filing written into the hour after it was sealed)
    const rows = db.prepare(`SELECT filing_hash FROM filings WHERE substr(filed_at,1,13) = ? AND seq BETWEEN ? AND ? ORDER BY seq`).all(a.hour_utc, a.first_seq, a.last_seq) as { filing_hash: string }[];
    if (merkleRoot(rows.map((r) => r.filing_hash)) !== a.root_hex) {
      log(`ANCHOR root mismatch for ${a.hour_utc} — not posted`);
      db.prepare(`UPDATE anchors SET status='root_mismatch' WHERE id=?`).run(a.id);
      continue;
    }
    const memo = memoText({ kind: 'anchor', hourUtc: a.hour_utc, firstSeq: a.first_seq, lastSeq: a.last_seq, n: a.n_filings, rootHex: a.root_hex });
    try {
      // review r03 (P1-5): a send that threw may still have landed — adopt it from the fee wallet's history, never post twice
      if (a.status === 'failed') {
        const found = await findPosted(conn, kp, memo);
        if (found) {
          db.prepare(`UPDATE anchors SET memo_sig=?, slot=?, block_time=?, status='confirmed' WHERE id=?`).run(found.sig, found.slot, found.blockTime, a.id);
          log(`ANCHOR adopted ${a.hour_utc} sig=${found.sig} (it had landed; not re-sent)`);
          continue;
        }
      }
      const r = await sendMemo(conn, kp, memo);
      db.prepare(`UPDATE anchors SET memo_sig=?, slot=?, block_time=?, status='confirmed' WHERE id=?`).run(r.sig, r.slot, r.blockTime, a.id);
      log(`ANCHOR posted ${a.hour_utc} sig=${r.sig}`);
    } catch (e) {
      db.prepare(`UPDATE anchors SET status='failed' WHERE id=?`).run(a.id);
      log(`ANCHOR failed ${a.hour_utc}: ${String((e as Error).message).slice(0, 160)}`);
      return; // back off until the next tick
    }
  }
  await heartbeatIfQuiet(db, conn, kp, now, log);
}

/** The fee wallet's recent history, searched for an exact memo (the RPC returns it as "[len] text"). */
export async function findPosted(conn: Connection, kp: Keypair, memo: string): Promise<{ sig: string; slot: number; blockTime: string | null } | null> {
  const sigs = await conn.getSignaturesForAddress(kp.publicKey, { limit: 100 }, 'confirmed');
  const hit = sigs.find((s) => s.err == null && typeof (s as { memo?: string | null }).memo === 'string' && (s as { memo: string }).memo.endsWith(` ${memo}`));
  return hit ? { sig: hit.signature, slot: Number(hit.slot), blockTime: hit.blockTime ? new Date(Number(hit.blockTime) * 1000).toISOString() : null } : null;
}

/** Liveness heartbeat (PROOF.md: "at most every 6 h"): when no root anchor or heartbeat has been confirmed for 6 h — a quiet
 *  ledger — post `docket:v1|hb|<hour>|n=0|sha256("")`. Memo-only, from the human-funded fee wallet (review r03 P1-5). */
export const HEARTBEAT_S = 6 * 3600;
async function heartbeatIfQuiet(db: DB, conn: Connection, kp: Keypair, now: Date, log: (m: string) => void) {
  const lastRoot = (db.prepare(`SELECT MAX(block_time) t FROM anchors WHERE status='confirmed'`).get() as { t: string | null }).t;
  const lastHb = (db.prepare(`SELECT v FROM kv WHERE k='last_heartbeat'`).get() as { v: string } | undefined)?.v;
  const last = Math.max(lastRoot ? Date.parse(lastRoot) : 0, lastHb ? Date.parse(JSON.parse(lastHb).blockTime ?? JSON.parse(lastHb).sent_at) : 0);
  if (!last || now.getTime() - last < HEARTBEAT_S * 1000) return; // never before the first post (the human's first heartbeat)
  const hourUtc = hourOf(now.toISOString());
  const memo = memoText({ kind: 'heartbeat', hourUtc, n: 0, rootHex: EMPTY_ROOT });
  const prior = await findPosted(conn, kp, memo).catch(() => null);
  const r = prior ?? (await sendMemo(conn, kp, memo));
  const rec = { cluster: 'mainnet', label: 'mainnet', signer: kp.publicKey.toBase58(), memo, sig: r.sig, slot: String(r.slot), blockTime: r.blockTime, sent_at: now.toISOString(), by: 'worker anchorer (quiet-ledger heartbeat)' };
  db.prepare(`INSERT INTO kv (k, v, at) VALUES ('last_heartbeat', ?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v, at=excluded.at`).run(JSON.stringify(rec), now.toISOString());
  // proof file only for the default mainnet RPC — a test validator (ANCHOR_RPC_URL) never writes mainnet evidence
  if (!process.env.ANCHOR_RPC_URL) writeFileSync(`evidence/anchor/mainnet-heartbeat-${hourUtc}.json`, JSON.stringify(rec, null, 2));
  log(`ANCHOR heartbeat ${hourUtc} sig=${r.sig}`);
}

export { EMPTY_ROOT };
