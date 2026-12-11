// Pre-registered false-positive check for the fuzzy number-word net (agents.md §4, H14): run the net over ≥ 50 REAL
// Drafter + Clerk sentences from the ledger; fuzzy mode ships only if it withholds ≤ 5 % of them that exact mode passes.
// Usage: tsx scripts/numwords_fp.ts [db] → evidence/audit/numwords-fp.json
import { mkdirSync, writeFileSync } from 'node:fs';
import { openDb } from '../src/lib/db.js';
import { literalOf } from '../src/worker/clerk.js';
import { numberWordNet } from '../src/worker/numwords.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const db = openDb(process.argv[2] ?? 'data/docket.db');
const sentences = new Set<string>();
const split = (t: string) => literalOf(t).split(/(?<=[.;:])\s+/).map((x) => x.trim()).filter((x) => x.length > 3);
for (const r of db.prepare(`SELECT template_json FROM drafts`).all() as Json[]) {
  const c = JSON.parse(r.template_json).context;
  if (typeof c === 'string') split(c.replace(/█/g, '')).forEach((s) => sentences.add(s));
}
for (const r of db.prepare(`SELECT template_json FROM filings`).all() as Json[]) {
  const t = JSON.parse(r.template_json).template;
  for (const part of [t.headline, t.context, t.label, t.chain]) if (part) split(part).forEach((s) => sentences.add(s));
}
const list = [...sentences];
const fuzzyOnly: { sentence: string; word: string }[] = [];
let exactHits = 0;
for (const s of list) {
  const ex = numberWordNet(s, { fuzzy: false });
  const fz = numberWordNet(s, { fuzzy: true });
  if (ex) exactHits++;
  else if (fz) fuzzyOnly.push({ sentence: s, word: fz.word ?? '' });
}
const rate = list.length ? fuzzyOnly.length / list.length : 0;
const out = { measured_at: new Date().toISOString(), sentences: list.length, exact_hits: exactHits, fuzzy_only_withholds: fuzzyOnly.length, fuzzy_only_rate: rate, bar: 0.05, enough_sentences: list.length >= 50, decision: list.length < 50 ? 'not enough sentences yet' : rate <= 0.05 ? 'fuzzy ships' : 'exact-only', fuzzyOnly };
mkdirSync('evidence/audit', { recursive: true });
writeFileSync('evidence/audit/numwords-fp.json', JSON.stringify(out, null, 2));
console.log(`sentences ${list.length} · exact hits ${exactHits} · fuzzy-only withholds ${fuzzyOnly.length} (${(rate * 100).toFixed(1)}%) → ${out.decision}`);
for (const f of fuzzyOnly.slice(0, 10)) console.log(`  "${f.word}" in: ${f.sentence.slice(0, 120)}`);
