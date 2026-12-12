// Typed facts. A filing's numbers exist ONLY as facts; each fact says where its value came from:
//   cg      — call_id + RFC 6901 JSON pointer into a stored CoinGecko body whose sha256 matches
//   chain   — same, into a stored Solana JSON-RPC body (calls.source = solana_rpc)
//   derived — closed expression set over ≥2 cg/chain facts, computed by the Clerk
//   clock   — a timestamp the Clerk observed (filed-at, detected-at)
//   count   — a count the Clerk made (calls, seconds, window length)
//   id      — an identifier (filing no, form code, call id, mint, signature, label)
//   token   — token-supplied text (name/symbol), sanitised, rendered as a quoted, labelled span
// Only cg, derived and chain facts express a quantity read from the world.
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import type { DB } from '../lib/db.js';
import { format, plainDecimal, type Fmt } from './format.js';

export type FactType = 'cg' | 'chain' | 'derived' | 'clock' | 'count' | 'id' | 'token';
export type Expr = 'ratio' | 'pct_of' | 'pct_change' | 'diff' | 'sum';

export interface Fact {
  id: string;
  type: FactType;
  fmt: Fmt;
  /** the value as read / computed, before formatting (string, or null when the source said null) */
  raw: string | null;
  formatted: string;
  /** cg / chain / token */
  call_id?: string;
  pointer?: string;
  body_sha256?: string;
  /** derived */
  expr?: Expr;
  inputs?: string[];
  /** human label for chips (code-authored, gate-tested) */
  label?: string;
}

export class FactError extends Error {}

/** RFC 6901 JSON pointer. */
export function getPointer(body: unknown, pointer: string): unknown {
  if (pointer === '') return body;
  if (!pointer.startsWith('/')) throw new FactError(`bad pointer ${pointer}`);
  let cur: unknown = body;
  for (const raw of pointer.slice(1).split('/')) {
    const k = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (cur == null || typeof cur !== 'object') throw new FactError(`pointer ${pointer} does not resolve`);
    if (Array.isArray(cur)) {
      if (!/^\d+$/.test(k)) throw new FactError(`pointer ${pointer}: array index ${k}`);
      cur = cur[Number(k)];
    } else cur = (cur as Record<string, unknown>)[k];
    if (cur === undefined) throw new FactError(`pointer ${pointer} does not resolve`);
  }
  return cur;
}

export const escapePointerToken = (k: string) => k.replace(/~/g, '~0').replace(/\//g, '~1');

export interface StoredBody {
  call_id: string;
  source: string;
  sha256: string;
  body: unknown;
  fetched_at: string;
}

/** Load a stored call body, verifying its sha256 (a tampered body never yields a fact). */
export function loadBody(db: DB, callId: string): StoredBody {
  const row = db.prepare(`SELECT id, source, body_gz, body_sha256, fetched_at FROM calls WHERE id = ?`).get(callId) as
    | { id: string; source: string; body_gz: Buffer; body_sha256: string; fetched_at: string }
    | undefined;
  if (!row) throw new FactError(`call ${callId} not stored`);
  const text = gunzipSync(row.body_gz).toString('utf8');
  const sha = createHash('sha256').update(text).digest('hex');
  if (sha !== row.body_sha256) throw new FactError(`call ${callId}: body sha256 mismatch`);
  return { call_id: row.id, source: row.source, sha256: sha, body: JSON.parse(text), fetched_at: row.fetched_at };
}

const QUANTITY: Fmt[] = ['usd', 'usd_price', 'pct', 'pct_nz', 'pct_points', 'int', 'amount'];

/** A fact read from a stored body by pointer. Quantities must resolve to a finite decimal. */
export function sourcedFact(db: DB, o: { id: string; type: 'cg' | 'chain'; call_id: string; pointer: string; fmt: Fmt; label?: string }): Fact {
  const b = loadBody(db, o.call_id);
  // 'recorded' = a captured body replayed in CI/evals (never on the judged path — audit_numerals fails a filing that cites one)
  const want = o.type === 'cg' ? ['coingecko', 'recorded'] : ['solana_rpc', 'recorded'];
  if (!want.includes(b.source)) throw new FactError(`fact ${o.id}: call ${o.call_id} is ${b.source}, not ${want.join('/')}`);
  const v = getPointer(b.body, o.pointer);
  let raw: string | null;
  if (v === null) raw = null;
  else if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') raw = String(v);
  else throw new FactError(`fact ${o.id}: pointer resolves to a non-scalar`);
  if (QUANTITY.includes(o.fmt)) {
    if (raw === null) throw new FactError(`fact ${o.id}: quantity is null`);
    plainDecimal(raw); // throws if not a finite decimal
  }
  if (o.fmt === 'utc' && raw === null) throw new FactError(`fact ${o.id}: time is null`);
  // chain blockTime is epoch seconds — store raw as given, format as utc via ms
  const formatted = format(o.fmt, raw);
  return { id: o.id, type: o.type, fmt: o.fmt, raw, formatted, call_id: o.call_id, pointer: o.pointer, body_sha256: b.sha256, ...(o.label ? { label: o.label } : {}) };
}

function compute(expr: Expr, xs: number[]): number | null {
  const [a, b] = xs as [number, number];
  switch (expr) {
    case 'ratio':
      return b === 0 ? null : a / b;
    case 'pct_of':
      return b === 0 ? null : (a / b) * 100;
    case 'pct_change':
      return a === 0 ? null : ((b - a) / a) * 100;
    case 'diff':
      return b - a;
    case 'sum':
      return xs.reduce((s, x) => s + x, 0);
  }
}

/** Derived fact over ≥2 sourced facts; division by zero ⇒ null (the fact is absent and its sentence is withheld). */
export function derivedFact(o: { id: string; expr: Expr; inputs: Fact[]; fmt: Fmt; label?: string }): Fact | null {
  if (o.inputs.length < 2) throw new FactError(`derived ${o.id}: needs ≥2 inputs`);
  for (const f of o.inputs) if (!['cg', 'chain'].includes(f.type) || f.raw === null) throw new FactError(`derived ${o.id}: input ${f.id} is not a sourced quantity`);
  const v = compute(o.expr, o.inputs.map((f) => Number(f.raw)));
  if (v === null || !Number.isFinite(v)) return null;
  const raw = plainDecimal(v);
  return { id: o.id, type: 'derived', fmt: o.fmt, raw, formatted: format(o.fmt, raw), expr: o.expr, inputs: o.inputs.map((f) => f.id), ...(o.label ? { label: o.label } : {}) };
}

export const clockFact = (id: string, iso: string, label?: string): Fact => ({ id, type: 'clock', fmt: 'utc', raw: iso, formatted: format('utc', iso), ...(label ? { label } : {}) });
export const countFact = (id: string, n: number, fmt: 'int' | 'seconds' = 'int', label?: string): Fact => ({ id, type: 'count', fmt, raw: String(n), formatted: format(fmt, String(n)), ...(label ? { label } : {}) });
export const idFact = (id: string, value: string, fmt: 'id' | 'mint_short' | 'sig_short' | 'text' = 'id', label?: string): Fact => ({ id, type: 'id', fmt, raw: value, formatted: format(fmt, value), ...(label ? { label } : {}) });

/**
 * Re-verify a fact against the store (used by /verify and audit_numerals): sourced facts re-read the body
 * (sha256 checked) and re-format; derived facts recompute from their inputs. Returns null if it holds.
 */
export function verifyFact(db: DB, f: Fact, all: Map<string, Fact>): string | null {
  try {
    if (f.type === 'cg' || f.type === 'chain') {
      const again = sourcedFact(db, { id: f.id, type: f.type, call_id: f.call_id!, pointer: f.pointer!, fmt: f.fmt });
      if (again.body_sha256 !== f.body_sha256) return `${f.id}: body sha256 differs`;
      if (again.raw !== f.raw) return `${f.id}: raw value differs from its stored body`; // review r03 (Kimi P1.1): not just the rounding
      if (again.formatted !== f.formatted) return `${f.id}: value differs (${again.formatted} ≠ ${f.formatted})`;
      return null;
    }
    if (f.type === 'derived') {
      const ins = (f.inputs ?? []).map((i) => all.get(i));
      if (ins.some((x) => !x)) return `${f.id}: missing input`;
      const again = derivedFact({ id: f.id, expr: f.expr!, inputs: ins as Fact[], fmt: f.fmt });
      if (!again || again.formatted !== f.formatted) return `${f.id}: recompute differs`;
      return null;
    }
    if (f.type === 'token') {
      if (!f.call_id) return null; // fallback label (short mint) carries no call
      const b = loadBody(db, f.call_id);
      if (b.sha256 !== f.body_sha256) return `${f.id}: body sha256 differs`;
      // review r03 (P1-6): token spans are exempt from the numeral audit, so they are re-derived here — the pointer must still
      // resolve to the raw text, and the shown text may carry no numeral (no exempt digit can ride inside a quoted name)
      const at = getPointer(b.body, f.pointer!);
      if (typeof at !== 'string' || at.trim() !== f.raw) return `${f.id}: token text differs from its stored body`;
      if (/\p{N}/u.test(f.formatted)) return `${f.id}: token span carries a numeral`;
      return null;
    }
    // clock / count / id: typed chrome; re-format must match
    if (format(f.fmt, f.raw) !== f.formatted) return `${f.id}: chrome re-format differs`;
    return null;
  } catch (e) {
    return `${f.id}: ${(e as Error).message}`;
  }
}
