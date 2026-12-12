// The Clerk — NOT an LLM. The deterministic authority: it holds the facts, runs the No-Numerals gate,
// the slot check and the claim lint on every model-authored string, renders the text, hashes it, and
// numbers + files it inside one SQLite transaction. A model can propose wording; it cannot reach a value.
import { createHash } from 'node:crypto';
import canonicalize from 'canonicalize';
import type { DB } from '../lib/db.js';
import { claimLint, headlineFor, labelSentence, type Claim, type Label } from './claims.js';
import { clockFact, countFact, type Fact } from './facts.js';
import { maskDigits, noNumerals, type NetOptions } from './numwords.js';

export const CLERK_VERSION = 'clerk/1';
export const SLOT = /\{\{fact:([A-Za-z][A-Za-z0-9_]*)\}\}/g;

export type Reason = 'DIGIT_IN_PROSE' | 'NUMBER_WORD' | 'OOV_WORD' | 'SCHEMA' | 'UNKNOWN_SLOT' | 'UNBOUND_FACT' | 'CLAIM_MISMATCH' | 'UNANCHORED_SENTENCE';
export interface GateFail {
  reason: Reason;
  word?: string;
}

export const canonical = (v: unknown): string => {
  const s = (canonicalize as unknown as (x: unknown) => string | undefined)(v);
  if (s === undefined) throw new Error('canonicalize: undefined');
  return s;
};
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** The literal (model- or clerk-authored) text of a template: everything outside {{fact:ID}} slots. */
export const literalOf = (tpl: string) => tpl.replace(SLOT, ' ');
/** Mask every \p{N} in the LITERAL text only (slot ids stay readable): `…lost ██ of its reserve…`. */
export const maskLiteral = (tpl: string) => {
  let out = '';
  let last = 0;
  for (const m of tpl.matchAll(SLOT)) {
    out += maskDigits(tpl.slice(last, m.index)) + m[0];
    last = m.index! + m[0].length;
  }
  return out + maskDigits(tpl.slice(last));
};
export const slotsOf = (tpl: string) => [...tpl.matchAll(SLOT)].map((m) => m[1]!);

/**
 * Gate a template before any value is injected: schema (no stray braces), \p{N}, number-word net,
 * slot validity against the declared fact ids, then (for model text) the claim lint.
 */
export function gateTemplate(tpl: unknown, o: { declared: Set<string>; absent?: Set<string>; claim?: Claim; net?: NetOptions; anchored?: boolean }): GateFail | null {
  if (typeof tpl !== 'string' || !tpl.trim() || tpl.length > 1200) return { reason: 'SCHEMA' };
  const lit = literalOf(tpl);
  if (/[{}]/.test(lit)) return { reason: 'SCHEMA' }; // a malformed slot is a schema error, never "text"
  const hit = noNumerals(lit, o.net);
  if (hit) return hit.reason === 'DIGIT_IN_PROSE' ? { reason: hit.reason } : { reason: hit.reason, ...(hit.word ? { word: hit.word } : {}) };
  for (const id of slotsOf(tpl)) {
    if (!o.declared.has(id)) return { reason: 'UNKNOWN_SLOT', word: id };
    if (o.absent?.has(id)) return { reason: 'UNBOUND_FACT', word: id };
  }
  if (o.claim) {
    const c = claimLint(lit, o.claim);
    if (c) return c;
  }
  // review r03 (Kimi P0.1): model text may not carry a free-floating sentence — every sentence must cite at least one fact
  // slot, so a qualitative claim ("The pool is empty.") cannot stand on its own. (Measured on the ledger: 7 of 238 filed
  // model sentences had no slot, all disclaimers the prompt already forbids.) Clerk-authored template text is exempt.
  if (o.anchored) {
    for (const s of tpl.split(/(?<=[.!?])\s+/)) if (s.trim() && !/\{\{fact:[a-z0-9_]+\}\}/i.test(s)) return { reason: 'UNANCHORED_SENTENCE' };
  }
  return null;
}

export interface Span {
  start: number;
  end: number;
  fact: string;
  kind: 'quantity' | 'chrome' | 'token';
}

export function render(tpl: string, facts: Map<string, Fact>): { text: string; spans: Span[] } {
  let text = '';
  const spans: Span[] = [];
  let last = 0;
  for (const m of tpl.matchAll(SLOT)) {
    text += tpl.slice(last, m.index);
    const f = facts.get(m[1]!);
    if (!f) throw new Error(`render: unbound slot ${m[1]}`);
    const start = text.length;
    text += f.formatted;
    spans.push({ start, end: text.length, fact: f.id, kind: f.type === 'token' ? 'token' : ['cg', 'derived', 'chain'].includes(f.type) ? 'quantity' : 'chrome' });
    last = m.index! + m[0].length;
  }
  text += tpl.slice(last);
  return { text, spans };
}

/** Post-render audit (invariant I1b): every digit run lies inside a slot span. Returns the offending runs. */
export function auditRendered(text: string, spans: Span[]): string[] {
  const bad: string[] = [];
  for (const m of text.matchAll(/\p{N}+/gu)) {
    const s = m.index!;
    const e = s + m[0].length;
    if (!spans.some((sp) => sp.start <= s && e <= sp.end)) bad.push(`@${s}`);
  }
  return bad;
}

export interface FilingTemplate {
  headline: string;
  context: string;
  label: string;
  chain: string;
}

export function joinTemplate(t: FilingTemplate): string {
  return [t.headline, t.context, t.label, t.chain].filter(Boolean).join('\n\n');
}

export interface FilingInput {
  form: Claim['form'];
  mint: string;
  pool: string | null;
  event_time: string | null;
  detected_at: string;
  idem_key: string;
  claim: Claim;
  facts: Fact[];
  /** template-mode context (static, Clerk-authored) — used when no model draft passes */
  templateContext: string;
  /** the chain-check line (Clerk-authored) and its status */
  chainLine: string;
  /** a Clerk-authored caveat appended after the context (no slots, no digits), e.g. the reserve did not fall after a removal */
  contextNote?: string;
  chain_check: string | null;
  proposedLabel?: Label | null;
  trigger_id?: number | null;
}

export interface DraftAttempt {
  model: string;
  context: unknown;
}
export type Drafter = (args: { claim: Claim; facts: Fact[]; declared: string[]; feedback: GateFail | null; attempt: number }) => Promise<DraftAttempt>;

export interface FiledResult {
  no: string;
  seq: number;
  text: string;
  drafter: string;
  filing_hash: string;
  withheld: GateFail[];
}

/** Fact ids the Clerk adds at filing time (values known only inside the transaction). */
export const LATE_FACTS = ['filed_at', 'latency'] as const;

function declaredIds(input: FilingInput): Set<string> {
  const s = new Set(input.facts.map((f) => f.id));
  s.add('filed_at');
  if (input.event_time) s.add('latency');
  return s;
}

/** Ask the Drafter (≤ 1 + retries attempts); every attempt is gated; withheld attempts are logged masked. */
export async function draftContext(db: DB, input: FilingInput, drafter: Drafter | null, o: { retries?: number; net?: NetOptions; mode?: 'organic' | 'drill' } = {}): Promise<{ context: string; drafter: string; withheld: GateFail[] }> {
  const withheld: GateFail[] = [];
  if (!drafter) return { context: input.templateContext, drafter: 'template', withheld };
  const declared = declaredIds(input);
  let feedback: GateFail | null = null;
  const tries = 1 + (o.retries ?? 2);
  for (let attempt = 0; attempt < tries; attempt++) {
    let a: DraftAttempt;
    try {
      a = await drafter({ claim: input.claim, facts: input.facts, declared: [...declared], feedback, attempt });
    } catch {
      // timeout / 5xx after the client's own retry: template mode, visibly (agents.md §6)
      return { context: input.templateContext, drafter: 'template', withheld };
    }
    const fail = gateTemplate(a.context, { declared, claim: input.claim, anchored: true, ...(o.net ? { net: o.net } : {}) });
    if (!fail) {
      db.prepare(`INSERT INTO drafts (trigger_id, mode, model, template_json, verdict, reason, offending_word, created_at) VALUES (?,?,?,?,?,?,?,?)`).run(
        input.trigger_id ?? null, o.mode ?? 'organic', a.model, JSON.stringify({ key: input.idem_key, context: a.context }), 'filed', null, null, new Date().toISOString(),
      );
      return { context: a.context as string, drafter: a.model, withheld };
    }
    withheld.push(fail);
    const masked = typeof a.context === 'string' ? maskLiteral(a.context) : maskDigits(JSON.stringify(a.context ?? null)).slice(0, 1200);
    db.prepare(`INSERT INTO drafts (trigger_id, mode, model, template_json, verdict, reason, offending_word, created_at) VALUES (?,?,?,?,?,?,?,?)`).run(
      input.trigger_id ?? null, o.mode ?? 'organic', a.model, JSON.stringify({ key: input.idem_key, context: masked }), 'withheld', fail.reason,
      fail.reason === 'NUMBER_WORD' || fail.reason === 'OOV_WORD' || fail.reason === 'CLAIM_MISMATCH' || fail.reason === 'UNKNOWN_SLOT' ? (fail.word ?? null) : null,
      new Date().toISOString(),
    );
    // feedback names the reason code and (only for word-level reasons) the model's own offending word — never a digit, never CoinGecko data
    feedback = fail.reason === 'DIGIT_IN_PROSE' || fail.reason === 'SCHEMA' ? { reason: fail.reason } : fail;
  }
  return { context: input.templateContext, drafter: 'template', withheld };
}

export function filingHash(rec: Record<string, unknown>): string {
  return sha256(canonical(rec));
}

/**
 * File synchronously inside ONE transaction: idempotency key, dense seq, number, filed_at, late facts,
 * render, post-render audit, hash, insert. Returns null if the key was already filed (idempotent).
 */
export function fileNow(db: DB, input: FilingInput, context: string, drafterName: string, now: () => Date = () => new Date()): FiledResult | null {
  const tx = db.transaction((): FiledResult | null => {
    if (db.prepare(`SELECT 1 FROM filing_keys WHERE key = ?`).get(input.idem_key)) return null;
    const seq = ((db.prepare(`SELECT COALESCE(MAX(seq),0) AS m FROM filings`).get() as { m: number }).m ?? 0) + 1;
    const filedAt = now().toISOString();
    const no = `DKT-${filedAt.slice(0, 4)}-${String(seq).padStart(6, '0')}`; // year of filing (review r03 P2: was a literal 2026)
    const facts = new Map(input.facts.map((f) => [f.id, f]));
    facts.set('filed_at', clockFact('filed_at', filedAt, 'filed at'));
    let lateBy: number | null = null;
    if (input.event_time) {
      const lat = Math.max(0, Math.round((Date.parse(filedAt) - Date.parse(input.event_time)) / 1000));
      facts.set('latency', countFact('latency', lat, 'seconds', 'block time to filing'));
      lateBy = Math.max(0, lat - 300);
    }
    const template: FilingTemplate = {
      headline: headlineFor(input.claim),
      context: input.contextNote ? `${context} ${input.contextNote}` : context,
      label: input.form === 'LIQ-1' ? labelSentence(input.claim.label, input.proposedLabel && input.proposedLabel !== input.claim.label ? input.proposedLabel : null) : '',
      chain: input.chainLine,
    };
    const full = joinTemplate(template);
    for (const id of slotsOf(full)) if (!facts.has(id)) throw new Error(`clerk: slot ${id} unbound at filing time`);
    const { text, spans } = render(full, facts);
    const bad = auditRendered(text, spans);
    if (bad.length) throw new Error(`clerk: unbound numeral in rendered text ${bad.join(',')}`); // invariant I1 — a bug, never filed
    const factsArr = [...facts.values()].sort((a, b) => a.id.localeCompare(b.id));
    const rec = {
      clerk_version: CLERK_VERSION,
      no,
      seq,
      form: input.form,
      mint: input.mint,
      pool: input.pool,
      event_time: input.event_time,
      filed_at: filedAt,
      late_by_s: lateBy,
      facts: factsArr,
      template,
      claim: input.claim,
      drafter: drafterName,
      chain_check: input.chain_check,
    };
    const hash = filingHash(rec);
    db.prepare(
      `INSERT INTO filings (no, seq, form, mint, pool, event_time, filed_at, late_by_s, facts_json, text_rendered, template_json, drafter, filing_hash, chain_check)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(no, seq, input.form, input.mint, input.pool, input.event_time, filedAt, lateBy, JSON.stringify(factsArr), text, JSON.stringify({ clerk_version: CLERK_VERSION, template, claim: input.claim }), drafterName, hash, input.chain_check);
    db.prepare(`INSERT INTO filing_keys (key, no, at) VALUES (?,?,?)`).run(input.idem_key, no, filedAt);
    return { no, seq, text, drafter: drafterName, filing_hash: hash, withheld: [] };
  });
  return tx.immediate();
}

/** Full path: draft (async, gated) → file (sync, one transaction). */
export async function file(db: DB, input: FilingInput, drafter: Drafter | null, o: { retries?: number; net?: NetOptions } = {}): Promise<FiledResult | null> {
  if (db.prepare(`SELECT 1 FROM filing_keys WHERE key = ?`).get(input.idem_key)) return null;
  // the template-mode text is Clerk-authored: it must pass the same gate (minus the claim lint's model-only role)
  const tfail = gateTemplate(input.templateContext, { declared: declaredIds(input), claim: input.claim });
  if (tfail) throw new Error(`clerk: template-mode text fails its own gate: ${tfail.reason} ${tfail.word ?? ''}`);
  const d = await draftContext(db, input, drafter, o);
  const r = fileNow(db, input, d.context, d.drafter);
  return r ? { ...r, withheld: d.withheld } : null;
}

/** Re-derive a stored filing's hash from its stored JSON (invariant I3). */
export function recomputeHash(row: { no: string; seq: number; form: string; mint: string; pool: string | null; event_time: string | null; filed_at: string; late_by_s: number | null; facts_json: string; template_json: string; drafter: string; chain_check: string | null }): string {
  const t = JSON.parse(row.template_json) as { clerk_version: string; template: FilingTemplate; claim: Claim };
  return filingHash({
    clerk_version: t.clerk_version,
    no: row.no,
    seq: row.seq,
    form: row.form,
    mint: row.mint,
    pool: row.pool,
    event_time: row.event_time,
    filed_at: row.filed_at,
    late_by_s: row.late_by_s,
    facts: JSON.parse(row.facts_json),
    template: t.template,
    claim: t.claim,
    drafter: row.drafter,
    chain_check: row.chain_check,
  });
}
