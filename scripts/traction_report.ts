// traction_report — the outside-wallet tally Docket itself can observe, and nothing else. "counted" = a wallet whose ed25519 "count me"
// signature the server verified; "seen" = a wallet address someone looked up (anyone can look up any public address, so it is NOT a user count).
// The human's own test wallets are included unless the traction log (submission/traction.md) says otherwise — the README quotes THAT log.
// Usage: tsx scripts/traction_report.ts [db] → evidence/bench/traction.json + one summary line
import { mkdirSync, writeFileSync } from 'node:fs';
import { openDb } from '../src/lib/db.js';
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const db = openDb(process.argv[2] ?? 'data/docket.db');
const n = (sql: string) => (db.prepare(sql).get() as Json).n as number;
const out = {
  measured_at: new Date().toISOString(),
  wallets_counted_signed: n(`SELECT COUNT(*) n FROM seen_wallets WHERE sig_verified=1`),
  wallets_looked_up: n(`SELECT COUNT(DISTINCT wallet) n FROM wallet_views`),
  wallet_lookups: n(`SELECT COUNT(*) n FROM wallet_views`),
  distinct_lookup_visitors: n(`SELECT COUNT(DISTINCT ip_h) n FROM wallet_views`),
  tokens_admitted_by_wallets: n(`SELECT COUNT(*) n FROM admissions WHERE outcome='admitted' AND note LIKE '%via wallet%'`),
  tokens_admitted_by_paste: n(`SELECT COUNT(*) n FROM admissions WHERE outcome='admitted' AND COALESCE(note,'') NOT LIKE '%via wallet%'`),
  receipts_issued: n(`SELECT COUNT(*) n FROM receipts`),
  caveat: 'lookups of a public address are not users; only signed count-me wallets are counted, and the team’s own tests are among them unless submission/traction.md separates them',
};
mkdirSync('evidence/bench', { recursive: true });
writeFileSync('evidence/bench/traction.json', JSON.stringify(out, null, 2));
console.log(`traction_report: counted(signed) ${out.wallets_counted_signed}, wallets looked up ${out.wallets_looked_up} (${out.wallet_lookups} lookups), admitted by wallets ${out.tokens_admitted_by_wallets}, by paste ${out.tokens_admitted_by_paste}, receipts ${out.receipts_issued}`);
