// Ledger audit (invariants I1 + I2 + I3) — shared by scripts/audit_numerals.ts and the web server's live header figure
// ("numerals unbound"). Everything is recomputed from stored rows; nothing is read from a cache of results.
import type { DB } from './db.js';
import { auditRendered, joinTemplate, recomputeHash, render } from '../worker/clerk.js';
import { verifyFact, type Fact } from '../worker/facts.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface AuditProblem {
  no: string;
  check: string;
  detail: string;
}
export interface AuditResult {
  filings: number;
  digitRuns: number;
  factsChecked: number;
  problems: AuditProblem[];
  /** filings with ≥ 1 unbound numeral (invariant I1) */
  unbound: number;
  lastSeq: number;
}

/** Audit the given filing rows. `expectedSeq` = the seq the first row must carry (dense-seq check, I2). */
export function auditRows(db: DB, rows: Json[], expectedSeq = 1): AuditResult {
  const problems: AuditProblem[] = [];
  let digitRuns = 0;
  let factsChecked = 0;
  let expected = expectedSeq;
  for (const r of rows) {
    if (r.seq !== expected) problems.push({ no: r.no, check: 'dense_seq', detail: `seq ${r.seq}, expected ${expected}` });
    expected = r.seq + 1;
    const t = JSON.parse(r.template_json);
    const facts: Fact[] = JSON.parse(r.facts_json);
    const map = new Map(facts.map((f) => [f.id, f]));
    let text = '';
    let spans: ReturnType<typeof render>['spans'] = [];
    try {
      ({ text, spans } = render(joinTemplate(t.template), map));
    } catch (e) {
      problems.push({ no: r.no, check: 'render', detail: (e as Error).message });
      continue;
    }
    if (text !== r.text_rendered) problems.push({ no: r.no, check: 're_render', detail: 'stored text differs from re-render' });
    digitRuns += [...text.matchAll(/\p{N}+/gu)].length;
    const bad = auditRendered(text, spans);
    if (bad.length) problems.push({ no: r.no, check: 'unbound_numeral', detail: bad.join(',') });
    for (const f of facts) {
      factsChecked++;
      const v = verifyFact(db, f, map);
      if (v) problems.push({ no: r.no, check: 'fact', detail: v });
      if (f.call_id) {
        const src = db.prepare(`SELECT source FROM calls WHERE id=?`).get(f.call_id) as { source: string } | undefined;
        if (src?.source === 'recorded') problems.push({ no: r.no, check: 'recorded_on_judged_path', detail: f.id });
      }
    }
    if (recomputeHash(r) !== r.filing_hash) problems.push({ no: r.no, check: 'hash', detail: 'filing_hash does not recompute' });
  }
  const unbound = new Set(problems.filter((p) => p.check === 'unbound_numeral').map((p) => p.no)).size;
  return { filings: rows.length, digitRuns, factsChecked, problems, unbound, lastSeq: rows.length ? rows[rows.length - 1].seq : expectedSeq - 1 };
}

/** Incremental auditor: keeps a running total; each `step` audits only filings after the last audited seq. */
export class LiveAudit {
  total: AuditResult = { filings: 0, digitRuns: 0, factsChecked: 0, problems: [], unbound: 0, lastSeq: 0 };
  at: string | null = null;
  constructor(private db: DB) {}
  step(): AuditResult {
    const rows = this.db.prepare(`SELECT * FROM filings WHERE seq > ? ORDER BY seq`).all(this.total.lastSeq) as Json[];
    if (rows.length) {
      const r = auditRows(this.db, rows, this.total.lastSeq + 1);
      this.total = {
        filings: this.total.filings + r.filings,
        digitRuns: this.total.digitRuns + r.digitRuns,
        factsChecked: this.total.factsChecked + r.factsChecked,
        problems: [...this.total.problems, ...r.problems],
        unbound: this.total.unbound + r.unbound,
        lastSeq: r.lastSeq,
      };
    }
    this.at = new Date().toISOString();
    return this.total;
  }
}
