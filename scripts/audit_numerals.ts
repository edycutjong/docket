// audit_numerals — invariant I1 + I3 over EVERY filing in a ledger, from the stored rows alone:
//   1. re-render text_rendered from template_json + facts_json (must be byte-identical);
//   2. every digit run in the rendered text lies inside a fact span (quantity / chrome / token);
//   3. every cg / chain fact re-reads its stored body (sha256 checked) and re-formats to the same string;
//      every derived fact recomputes from its inputs;
//   4. no judged-path fact cites a `recorded` call;
//   5. filing_hash recomputes; seq is dense (I2).
// Usage: tsx scripts/audit_numerals.ts [db]   →  evidence/audit/numerals-<db>.json + "unbound numerals: 0 of N filings"
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { openDb } from '../src/lib/db.js';
import { auditRows } from '../src/lib/audit.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const path = process.argv[2] ?? 'data/docket.db';
const db = openDb(path);
const rows = db.prepare(`SELECT * FROM filings ORDER BY seq`).all() as Json[];
const { problems, digitRuns, factsChecked, unbound: unboundFilings } = auditRows(db, rows);
const out = {
  db: basename(path),
  audited_at: new Date().toISOString(),
  filings: rows.length,
  by_form: Object.fromEntries((db.prepare(`SELECT form, COUNT(*) n FROM filings GROUP BY form`).all() as Json[]).map((x) => [x.form, x.n])),
  digit_runs_checked: digitRuns,
  facts_checked: factsChecked,
  unbound_numeral_filings: unboundFilings,
  problems,
};
mkdirSync('evidence/audit', { recursive: true });
writeFileSync(`evidence/audit/numerals-${basename(path, '.db')}.json`, JSON.stringify(out, null, 2));
console.log(`unbound numerals: ${unboundFilings} of ${rows.length} filings · ${digitRuns} digit runs · ${factsChecked} facts re-verified · problems ${problems.length}`);
for (const p of problems.slice(0, 10)) console.log(`  ${p.no} ${p.check}: ${p.detail}`);
process.exit(problems.length ? 1 : 0);
