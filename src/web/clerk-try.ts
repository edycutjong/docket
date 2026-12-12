/**
 * "Try the Clerk" — runs a visitor's draft through the SAME gate the worker uses on every model draft
 * (gateTemplate, clerk/1), against the stored facts and claim object of one committed filing bundle.
 * Pure: nothing is stored, no model is called, no CoinGecko or Solana call is made.
 */
import { readFileSync } from 'node:fs';
import { CLERK_VERSION, auditRendered, gateTemplate, render, slotsOf } from '../worker/clerk.js';
import type { Claim } from '../worker/claims.js';
import type { Fact } from '../worker/facts.js';
import { REASON_TEXT } from './data.js';

export interface TryBundle {
  no: string;
  claim: Claim;
  facts: Fact[];
}

export interface TryResult {
  clerk: string;
  filing: string;
  verdict: 'filed' | 'withheld';
  reason?: string;
  /** the offending word — the visitor's own word, never a digit (same rule as the worker's feedback) */
  word?: string;
  reason_text?: string;
  rendered?: { text: string; spans: { start: number; end: number; fact: string }[] };
}

export function loadTryBundle(path: string): TryBundle {
  const b = JSON.parse(readFileSync(path, 'utf8')) as { filing: { no: string; claim: Claim; facts: Fact[] } };
  return { no: b.filing.no, claim: b.filing.claim, facts: b.filing.facts };
}

export function tryClerk(b: TryBundle, context: unknown): TryResult {
  const declared = new Set(b.facts.map((f) => f.id));
  const base = { clerk: CLERK_VERSION, filing: b.no };
  // the worker's call, verbatim in its options: declared fact ids, the claim object, every sentence anchored
  const fail = gateTemplate(context, { declared, claim: b.claim, anchored: true });
  if (fail) return { ...base, verdict: 'withheld', reason: fail.reason, ...(fail.word ? { word: fail.word } : {}), reason_text: REASON_TEXT[fail.reason] ?? fail.reason };
  const tpl = context as string;
  const facts = new Map(b.facts.map((f) => [f.id, f] as const));
  const out = render(tpl, facts);
  const loose = auditRendered(out.text, out.spans);
  if (loose.length) return { ...base, verdict: 'withheld', reason: 'DIGIT_IN_PROSE', reason_text: REASON_TEXT.DIGIT_IN_PROSE };
  return { ...base, verdict: 'filed', rendered: { text: out.text, spans: out.spans.map(({ start, end, fact }) => ({ start, end, fact })) } };
}

export const trySlots = (b: TryBundle, tpl: string) => slotsOf(tpl).filter((id) => b.facts.some((f) => f.id === id));
