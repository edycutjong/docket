// verify_filing — the OFFLINE proof bundle for one filing. Two modes, and the second needs no database and no Docket server:
//   tsx scripts/verify_filing.ts export <DKT-no> [db]            → evidence/verify/<no>.bundle.json  (filing + every cited stored body + the hour's leaves + the memo)
//   tsx scripts/verify_filing.ts check  <bundle.json> [--chain]  → re-runs, with node:crypto and the SAME library the browser page uses
//       (web/public/verify-lib.js): body SHA-256 · every cited pointer · RFC 8785 filing hash · Merkle root · memo text;
//       --chain additionally reads the anchor transaction from a public Solana RPC and compares the memo byte for byte.
// Exit 0 = every step passed. A stranger can run `check` on a bundle we hand them and trust only the code they read.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { openDb } from '../src/lib/db.js';
import { filingHash, getPointer, memoFromTx, memoText, merkleRoot, sameValue, sha256Hex } from '../web/public/verify-lib.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const [mode, arg, third] = process.argv.slice(2);

if (mode === 'export') {
  const db = openDb(third ?? 'data/docket.db');
  const row = db.prepare(`SELECT * FROM filings WHERE no=?`).get(arg) as Json;
  if (!row) throw new Error(`no filing ${arg}`);
  const t = JSON.parse(row.template_json);
  const facts = JSON.parse(row.facts_json) as Json[];
  const ids = [...new Set(facts.map((f) => f.call_id).filter(Boolean))] as string[];
  const bodies: Record<string, { sha256: string; text: string }> = {};
  for (const id of ids) {
    const c = db.prepare(`SELECT body_gz, body_sha256 FROM calls WHERE id=?`).get(id) as Json;
    bodies[id] = { sha256: c.body_sha256, text: gunzipSync(c.body_gz).toString('utf8') };
  }
  const anchor = db.prepare(`SELECT * FROM anchors WHERE ? BETWEEN first_seq AND last_seq`).get(row.seq) as Json | undefined;
  const leaves = anchor ? (db.prepare(`SELECT seq, no, filing_hash FROM filings WHERE substr(filed_at,1,13)=? AND seq BETWEEN ? AND ? ORDER BY seq`).all(anchor.hour_utc, anchor.first_seq, anchor.last_seq) as Json[]) : [];
  const bundle = {
    format: 'docket-proof-bundle/1',
    exported_at: new Date().toISOString(),
    filing: { clerk_version: t.clerk_version, no: row.no, seq: row.seq, form: row.form, mint: row.mint, pool: row.pool, event_time: row.event_time, filed_at: row.filed_at, late_by_s: row.late_by_s, facts, template: t.template, claim: t.claim, drafter: row.drafter, chain_check: row.chain_check },
    filing_hash: row.filing_hash,
    bodies,
    anchor: anchor ? { hour_utc: anchor.hour_utc, first_seq: anchor.first_seq, last_seq: anchor.last_seq, n_filings: anchor.n_filings, root_hex: anchor.root_hex, memo_sig: anchor.memo_sig, slot: anchor.slot, block_time: anchor.block_time, status: anchor.status, leaves } : null,
    attribution: 'Data by CoinGecko API (https://www.coingecko.com/en/api)',
  };
  mkdirSync('evidence/verify', { recursive: true });
  const out = `evidence/verify/${row.no}.bundle.json`;
  writeFileSync(out, JSON.stringify(bundle, null, 1));
  console.log(`wrote ${out} (${Object.keys(bodies).length} stored bodies, ${leaves.length} leaves in the hour)`);
} else if (mode === 'check') {
  const b = JSON.parse(readFileSync(arg!, 'utf8')) as Json;
  const results: { step: string; ok: boolean; detail: string }[] = [];
  const rec = (step: string, ok: boolean, detail: string) => {
    results.push({ step, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${step} — ${detail}`);
  };
  const f = b.filing as Json;
  let bad = 0;
  for (const [id, v] of Object.entries(b.bodies as Record<string, { sha256: string; text: string }>)) {
    const got = await sha256Hex(new TextEncoder().encode(v.text));
    const committed = (f.facts as Json[]).filter((x) => x.call_id === id).map((x) => x.body_sha256);
    if (got !== v.sha256 || committed.some((h) => h !== got)) bad++;
  }
  rec('bodies', bad === 0, `${Object.keys(b.bodies).length} stored bodies: SHA-256 recomputed, equal to the hash each cited fact committed to${bad ? ` (${bad} differ)` : ''}`);
  const parsed = new Map<string, Json>();
  let n = 0;
  let wrong = 0;
  for (const x of f.facts as Json[]) {
    if (!x.call_id || !x.pointer) continue;
    if (!parsed.has(x.call_id)) parsed.set(x.call_id, JSON.parse(b.bodies[x.call_id].text));
    n++;
    if (!sameValue(getPointer(parsed.get(x.call_id), x.pointer), x.raw)) wrong++;
  }
  rec('pointers', wrong === 0, `${n} cited values read out of their stored bodies and equal to the filing${wrong ? ` (${wrong} differ)` : ''}`);
  const mine = await filingHash(f);
  rec('filing_hash', mine === b.filing_hash, mine);
  if (!b.anchor) rec('anchor', true, 'not anchored yet (the hour was still open when exported) — nothing to compare');
  else {
    const a = b.anchor as Json;
    const root = await merkleRoot((a.leaves as Json[]).map((l) => l.filing_hash));
    rec('merkle_root', root === a.root_hex && (a.leaves as Json[]).some((l) => l.no === f.no && l.filing_hash === b.filing_hash), `${a.leaves.length} leaves → ${root}`);
    const memo = memoText(a);
    rec('memo_text', memo.endsWith(a.root_hex), memo);
    if (process.argv.includes('--chain') && a.memo_sig) {
      // Some public RPCs keep only recent history and answer `result: null` for an older transaction
      // (publicnode stopped returning this anchor ~2 days after it landed), so try archival endpoints in turn.
      const rpcs = process.env.SOLANA_RPC_URL
        ? [process.env.SOLANA_RPC_URL]
        : ['https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com'];
      let tx: Json = { result: null };
      for (const rpc of rpcs) {
        try {
          const r = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [a.memo_sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }] }) });
          tx = await r.json();
        } catch {
          continue;
        }
        if (tx?.result) break;
      }
      const onchain = memoFromTx(tx);
      rec('chain_memo', onchain === memo, onchain === memo ? `the memo in ${a.memo_sig.slice(0, 12)}… equals the memo recomputed here, byte for byte (slot ${tx.result?.slot})` : `on-chain ${String(onchain)} ≠ ${memo}`);
    }
  }
  const ok = results.every((x) => x.ok);
  console.log(ok ? `VERIFIED ${f.no}: every step passed` : `NOT VERIFIED ${f.no}`);
  process.exit(ok ? 0 : 1);
} else {
  console.log('usage: verify_filing.ts export <DKT-no> [db] | check <bundle.json> [--chain]');
  process.exit(2);
}
