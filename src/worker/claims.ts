// Claim contract (agents.md §4). Numbers are not the only claims: the Clerk builds a claim object per
// filing and renders the HEADLINE from it in code. The Drafter writes only the context paragraph, which
// must agree with the claim object (direction, actor, modality) or it is withheld CLAIM_MISMATCH.
import { tokens } from './numwords.js';

export type Form = 'LIQ-1' | 'OPEN-0';
export const LABELS = ['sender_in_top_holders', 'readd_within_window', 'sender_sold_within_window', 'unknown'] as const;
export type Label = (typeof LABELS)[number];

export interface Claim {
  form: Form;
  /** from the event row's `kind` — never from the model */
  direction: 'removed' | 'added' | null;
  /** an event filing observes a CHANGE; an opening statement observes a STATE */
  observation: 'change' | 'state';
  /** the Clerk-VERIFIED label (after classify.ts), never the model's raw proposal */
  label: Label;
  modality: 'observed';
}

export function claimFor(form: Form, kind: string | null, label: Label = 'unknown'): Claim {
  if (form === 'LIQ-1') {
    if (kind !== 'remove' && kind !== 'add') throw new Error(`LIQ-1 needs an event row kind=remove|add, got ${kind}`);
    return { form, direction: kind === 'remove' ? 'removed' : 'added', observation: 'change', label, modality: 'observed' };
  }
  return { form, direction: null, observation: 'state', label: 'unknown', modality: 'observed' };
}

/** Headline template — Clerk-authored, rendered from the claim object (its literal text passes the same gate). */
export function headlineFor(c: Claim): string {
  if (c.form === 'LIQ-1') {
    return c.direction === 'removed'
      ? 'Liquidity removed: {{fact:volume}} from the {{fact:token}} pool on {{fact:dex}}'
      : 'Liquidity added: {{fact:volume}} to the {{fact:token}} pool on {{fact:dex}}';
  }
  return 'Opening statement: {{fact:token}} enters the record, pool reserve {{fact:reserve}}';
}

const REMOVE_WORDS = ['removed', 'remove', 'removes', 'removing', 'removal', 'withdrew', 'withdraw', 'withdrawn', 'withdrawal', 'withdrawing', 'pulled', 'pull', 'pulls', 'pulling', 'drained', 'drain', 'drains', 'draining', 'exited', 'took', 'taken', 'yanked', 'emptied', 'decreased', 'reduced', 'shrank', 'dropped', 'fell', 'lost', 'outflow'];
const ADD_WORDS = ['added', 'add', 'adds', 'adding', 'addition', 'deposited', 'deposit', 'deposits', 'depositing', 'provided', 'provides', 'supplied', 'injected', 'increased', 'grew', 'rose', 'inflow', 'topped', 'boosted', 'readded', 're-added'];
const STATE_CHANGE_WORDS = ['revoked', 'revoke', 'renounced', 'renounce', 'changed', 'change', 'changes', 'updated', 'modified', 'transferred', 'burned', 'burnt', 'migrated', 'minted', 'froze', 'unfroze'];
const ACTOR_WORDS = ['deployer', 'deployers', 'team', 'teams', 'dev', 'devs', 'developer', 'developers', 'insider', 'insiders', 'whale', 'whales', 'creator', 'creators', 'owner', 'owners', 'founder', 'founders', 'issuer', 'project', 'admin', 'operator'];
const BANNED = [
  // safety / verdict
  'safe', 'safer', 'safety', 'unsafe', 'secure', 'risk', 'risky', 'risks', 'danger', 'dangerous', 'legit', 'legitimate', 'trustworthy', 'trusted', 'healthy', 'warning', 'beware', 'suspicious', 'malicious',
  'rug', 'rugs', 'rugged', 'rugpull', 'rugpulled', 'scam', 'scams', 'scammer', 'scammers', 'fraud', 'fraudulent', 'honeypot', 'exploit', 'hack', 'hacked', 'dump', 'dumped', 'dumping', 'abandoned', 'exit-scam',
  // causal
  'because', 'caused', 'cause', 'causes', 'causing', 'due', 'therefore', 'thus', 'hence', 'reason', 'led', 'resulted', 'triggered', 'motive', 'intent', 'intended', 'intentionally', 'deliberately', 'likely', 'probably', 'suggests', 'indicates', 'signals', 'implies',
  // advice / prediction
  'buy', 'buying', 'sell', 'selling', 'hold', 'avoid', 'should', 'shouldn', 'must', 'recommend', 'recommended', 'advise', 'advice', 'consider', 'will', 'would', 'could', 'may', 'might', 'expect', 'expected', 'predict', 'soon', 'moon', 'bullish', 'bearish', 'opportunity',
];
const SOLD_WORDS = ['sold', 'sells', 'sale'];

export interface ClaimHit {
  reason: 'CLAIM_MISMATCH';
  word: string;
}

/** Lint the Drafter's literal context text against the claim object. Returns the first mismatch. */
export function claimLint(literal: string, c: Claim): ClaimHit | null {
  for (const t of tokens(literal)) {
    const w = t.replace(/['’.]/g, '');
    if (BANNED.includes(w)) return { reason: 'CLAIM_MISMATCH', word: t };
    if (ACTOR_WORDS.includes(w) && c.label === 'unknown') return { reason: 'CLAIM_MISMATCH', word: t };
    if (SOLD_WORDS.includes(w) && c.label !== 'sender_sold_within_window') return { reason: 'CLAIM_MISMATCH', word: t };
    if (c.observation === 'state') {
      if (STATE_CHANGE_WORDS.includes(w) || REMOVE_WORDS.includes(w) || ADD_WORDS.includes(w)) return { reason: 'CLAIM_MISMATCH', word: t };
      continue;
    }
    if (c.direction === 'removed' && ADD_WORDS.includes(w) && !(c.label === 'readd_within_window' && /^re-?add/.test(w))) return { reason: 'CLAIM_MISMATCH', word: t };
    if (c.direction === 'added' && REMOVE_WORDS.includes(w)) return { reason: 'CLAIM_MISMATCH', word: t };
    if (STATE_CHANGE_WORDS.includes(w)) return { reason: 'CLAIM_MISMATCH', word: t };
  }
  return null;
}

/** Clerk-authored, observational wording for each VERIFIED label, with the limit stated beside it. */
export function labelSentence(label: Label, downgradedFrom: Label | null): string {
  switch (label) {
    case 'sender_in_top_holders':
      return "Observed: the transaction's sender appears in the stored top-holder list fetched before the event. A sender is not necessarily the liquidity owner, and a top-holder list is not an event-time liquidity record.";
    case 'readd_within_window':
      return 'Observed: an add on the same pool of at least {{fact:readd_min}} of the removed value followed within {{fact:readd_window}}.';
    case 'sender_sold_within_window':
      return "Observed: the sender's stored wallet trades show a swap of the withdrawn token worth {{fact:sold_usd}} at {{fact:sold_time}}, within {{fact:sold_window}} of the block time. Only trades CoinGecko had indexed when the call was made are covered.";
    case 'unknown':
      return downgradedFrom
        ? 'Classification: unknown. The Investigator proposed {{fact:proposed_label}}; the Clerk could not verify it against the stored calls, so it is not stated.'
        : 'Classification: unknown. No label could be verified against the stored calls.';
  }
}
