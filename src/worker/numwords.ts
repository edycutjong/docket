// No-Numerals gate, layer 1 (\p{N}) + layer 2 (the number-word net).
// Every MODEL-AUTHORED string (and every Clerk-authored static string, by CI test) passes
// noNumerals() before any value is injected. A hit withholds the draft — it is never "fixed".
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const CARDINALS = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
  'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety',
  'hundred', 'thousand', 'million', 'billion', 'trillion',
];
const ORDINALS = [
  'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
  'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth',
  'twentieth', 'thirtieth', 'fortieth', 'fiftieth', 'sixtieth', 'seventieth', 'eightieth', 'ninetieth',
  'hundredth', 'thousandth', 'millionth', 'billionth',
];
const OTHER = ['dozen', 'half', 'quarter', 'double', 'triple', 'twice', 'once', 'thrice', 'percent', 'percentage', 'k', 'm', 'bn', 'mm', 'pct', 'halves', 'quarters', 'dozens', 'hundreds', 'thousands', 'millions', 'billions', 'trillions', 'tens', 'zillion', 'gazillion', 'tenfold', 'twofold', 'threefold', 'fourfold', 'fivefold', 'hundredfold', 'thousandfold', 'single', 'pair', 'couple', 'bajillion'];

/** The listed number words (exact match on word boundaries, after lower-casing and stripping a trailing 's). */
export const NUMBER_WORDS: ReadonlySet<string> = new Set([...CARDINALS, ...ORDINALS, ...OTHER]);

// Bundled English dictionary (an-array-of-english-words, MIT) minus the number words: a token IN it is a real word
// and is exempt from the fuzzy check, because a misspelling is by definition not a dictionary word.
let DICT: Set<string> | null = null;
function dict(): Set<string> {
  if (!DICT) {
    const words = require('an-array-of-english-words') as string[];
    DICT = new Set(words.filter((w) => !NUMBER_WORDS.has(w)));
  }
  return DICT;
}
// Fuzzy targets: the long cardinals/ordinals only (≥4 letters) — 'k','m','bn' are exact-only.
const FUZZY_TARGETS = [...NUMBER_WORDS].filter((w) => w.length >= 4);

/** Optimal-string-alignment Damerau-Levenshtein distance, early exit above `max`. */
export function dl(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length]![b.length]!;
}

export type GateReason = 'DIGIT_IN_PROSE' | 'NUMBER_WORD' | 'OOV_WORD';
export interface GateHit {
  reason: GateReason;
  /** the offending model-authored word — only for NUMBER_WORD / OOV_WORD; NEVER set for a digit */
  word?: string;
}

export interface NetOptions {
  /** fuzzy mode (DL ≤1 for ≥4 letters, ≤2 for ≥7) on non-dictionary tokens; pre-registered FP check decides if it ships */
  fuzzy?: boolean;
}

/** Tokenise like the spec: lower-case, split on whitespace / hyphens / dashes, strip surrounding punctuation and a trailing 's. */
export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[\s\-‐‑‒–—―/]+/u)
    .map((t) => t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .map((t) => t.replace(/['’]s$/u, ''))
    .filter(Boolean);
}

const LATIN_WORD = /^[a-z'’.]+$/;

/** Layer 2: the number-word net over literal (slot-free) text. */
export function numberWordNet(literal: string, o: NetOptions = {}): GateHit | null {
  const fuzzy = o.fuzzy ?? true;
  for (const t of tokens(literal)) {
    if (/\p{L}/u.test(t) && !LATIN_WORD.test(t)) {
      // a word containing any non-Latin (or accented / mixed) letter: the net cannot read it, so it withholds
      return { reason: 'OOV_WORD', word: t };
    }
    const bare = t.replace(/['’.]/g, '');
    if (NUMBER_WORDS.has(bare) || (bare.endsWith('s') && NUMBER_WORDS.has(bare.slice(0, -1)))) return { reason: 'NUMBER_WORD', word: t };
    if (!fuzzy || bare.length < 4 || dict().has(bare)) continue;
    for (const w of FUZZY_TARGETS) {
      const max = bare.length >= 7 ? 2 : 1;
      if (dl(bare, w, max) <= max) return { reason: 'NUMBER_WORD', word: t };
    }
  }
  return null;
}

/** The full pre-injection gate on a model-authored literal (text outside {{fact:ID}} slots). */
export function noNumerals(literal: string, o: NetOptions = {}): GateHit | null {
  if (/\p{N}/u.test(literal)) return { reason: 'DIGIT_IN_PROSE' }; // the digit itself is never stored, shown or fed back
  return numberWordNet(literal, o);
}

/** Mask every \p{N} as █ — drafts are stored masked, so a struck draft is inspectable without publishing an unbound numeral. */
export const maskDigits = (s: string): string => s.replace(/\p{N}/gu, '█');
