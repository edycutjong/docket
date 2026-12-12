// anchor_status — is the ledger anchored, and how stale is the unanchored tail? From the DB; `--chain` re-reads the newest confirmed
// anchors from a public Solana RPC and compares each memo with the one the ledger recomputes.
// Usage: tsx scripts/anchor_status.ts [db] [--chain] → evidence/bench/anchors.json + one summary line
import { mkdirSync, writeFileSync } from 'node:fs';
import { memoText } from '../src/lib/anchor.js';
import { openDb } from '../src/lib/db.js';
import { getTransaction } from '../src/lib/rpc.js';
import { memoFromTx } from '../web/public/verify-lib.js';
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const db = openDb(process.argv.find((a) => a.endsWith('.db')) ?? 'data/docket.db');
const all = (sql: string, ...p: unknown[]) => db.prepare(sql).all(...p) as Json[];
const maxSealed = (db.prepare(`SELECT MAX(last_seq) m FROM anchors WHERE status='confirmed'`).get() as Json).m ?? 0;
const unanchored = all(`SELECT no, seq, filed_at FROM filings WHERE seq > ? ORDER BY seq`, maxSealed);
const rows = all(`SELECT * FROM anchors ORDER BY id DESC`);
const chain: Json[] = [];
if (process.argv.includes('--chain')) {
  for (const a of rows.filter((r) => r.status === 'confirmed' && r.memo_sig).slice(0, 6)) {
    const r = await getTransaction(undefined, a.memo_sig, 8000);
    const want = memoText({ kind: 'anchor', hourUtc: a.hour_utc, firstSeq: a.first_seq, lastSeq: a.last_seq, n: a.n_filings, rootHex: a.root_hex });
    const got = memoFromTx(r.body);
    chain.push({ hour_utc: a.hour_utc, memo_sig: a.memo_sig, slot: r.body?.result?.slot ?? null, onchain_memo_equals_ledger: got === want });
  }
}
const oldest = unanchored[0];
const out = {
  measured_at: new Date().toISOString(),
  anchors_by_status: Object.fromEntries([...new Set(rows.map((r) => r.status))].map((s) => [s, rows.filter((r) => r.status === s).length])),
  confirmed: rows.filter((r) => r.status === 'confirmed').length,
  newest_confirmed: rows.find((r) => r.status === 'confirmed') ? { hour_utc: rows.find((r) => r.status === 'confirmed')!.hour_utc, memo_sig: rows.find((r) => r.status === 'confirmed')!.memo_sig, slot: rows.find((r) => r.status === 'confirmed')!.slot } : null,
  filings_total: (db.prepare(`SELECT COUNT(*) n FROM filings`).get() as Json).n,
  unanchored_filings: unanchored.length,
  oldest_unanchored: oldest ? { no: oldest.no, filed_at: oldest.filed_at, age_min: Math.round((Date.now() - Date.parse(oldest.filed_at)) / 60000) } : null,
  note: 'filings of the hour still open are unanchored by design (anchors only at the next hour boundary); a growing age beyond ~1 h would mean the Anchorer is failing',
  chain,
};
mkdirSync('evidence/bench', { recursive: true });
writeFileSync('evidence/bench/anchors.json', JSON.stringify(out, null, 2));
console.log(`anchor_status: confirmed ${out.confirmed}, unanchored filings ${out.unanchored_filings}${out.oldest_unanchored ? ` (oldest ${out.oldest_unanchored.age_min} min)` : ''}${chain.length ? `, chain memos equal ${chain.filter((c) => c.onchain_memo_equals_ledger).length}/${chain.length}` : ''}`);
