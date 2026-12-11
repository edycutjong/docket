// Token-supplied text (name / symbol) is untrusted. It never appears in prose: it is rendered as a quoted,
// labelled `token` span. The sanitiser rejects any label with a digit, a number word, `%`, or > 3 words
// (a "50 Cent"-style name would otherwise put an exempt numeral into a filing), then tries the symbol, then
// falls back to the short mint (an `id` fact). Token descriptions and socials never reach the Drafter.
import { NUMBER_WORDS, tokens } from './numwords.js';
import type { Fact } from './facts.js';
import { format } from './format.js';

export interface SanitiseResult {
  fact: Fact;
  /** set when the name was rejected (logged as a SANITISED event) */
  sanitised: { field: 'name' | 'symbol'; why: string }[];
}

function reject(s: string | null | undefined): string | null {
  if (s == null || !s.trim()) return 'empty';
  if (/\p{N}/u.test(s)) return 'digit';
  if (/[%$€£¥]/u.test(s)) return 'symbol';
  if (/[{}<>`\\]/u.test(s)) return 'markup';
  if (/[\p{Cc}\p{Cf}]/u.test(s)) return 'control';
  const words = s.trim().split(/\s+/);
  if (words.length > 3) return 'more than three words';
  if (s.length > 40) return 'too long';
  if (tokens(s).some((t) => NUMBER_WORDS.has(t))) return 'number word';
  return null;
}

/**
 * @param src the stored token-info (or pools) call the name/symbol came from, with the pointers used
 */
export function tokenLabel(
  id: string,
  mint: string,
  src: { call_id: string; body_sha256: string; name?: string | null; symbol?: string | null; namePointer: string; symbolPointer: string } | null,
): SanitiseResult {
  const sanitised: SanitiseResult['sanitised'] = [];
  if (src) {
    const whyName = reject(src.name);
    if (!whyName)
      return { fact: { id, type: 'token', fmt: 'text', raw: src.name!.trim(), formatted: `“${src.name!.trim()}”`, call_id: src.call_id, pointer: src.namePointer, body_sha256: src.body_sha256, label: 'token-supplied text' }, sanitised };
    if (whyName !== 'empty') sanitised.push({ field: 'name', why: whyName });
    const whySym = reject(src.symbol);
    if (!whySym)
      return { fact: { id, type: 'token', fmt: 'text', raw: src.symbol!.trim(), formatted: `“${src.symbol!.trim()}”`, call_id: src.call_id, pointer: src.symbolPointer, body_sha256: src.body_sha256, label: 'token-supplied text' }, sanitised };
    if (whySym !== 'empty') sanitised.push({ field: 'symbol', why: whySym });
  }
  return { fact: { id, type: 'id', fmt: 'mint_short', raw: mint, formatted: format('mint_short', mint), label: 'mint (token text rejected or absent)' }, sanitised };
}
