// Form builders: turn STORED calls into typed facts + a claim + the Clerk's template-mode text.
// No value is typed here — every quantity is a pointer into a stored body (cg / chain) or a
// derived expression over them. Template-mode text is Clerk-authored and passes the same gate.
import type { DB } from '../lib/db.js';
import { getTransaction } from '../lib/rpc.js';
import { claimFor, type Label } from './claims.js';
import { SOLD_WINDOW_S } from './classify.js';
import type { FilingInput } from './clerk.js';
import { clockFact, countFact, derivedFact, idFact, loadBody, sourcedFact, type Fact } from './facts.js';
import { format } from './format.js';
import { tokenLabel } from './sanitize.js';

export interface PoolRef {
  /** a stored pools/multi call and the index of this pool's row in its `data` */
  call_id: string;
  index: number;
}
export interface EventRowRef {
  call_id: string;
  index: number;
}

/** Find a pool's row index inside a stored pools/multi body. */
export function poolIndex(db: DB, callId: string, pool: string): number {
  const b = loadBody(db, callId).body as { data?: { attributes?: { address?: string } }[] };
  return (b.data ?? []).findIndex((d) => d.attributes?.address === pool);
}

/** CoinGecko's documented edge cache for pools/multi on paid plans — changelog, August 18, 2025: "Edge cache durations for the
 *  following onchain endpoints have been reduced from 30s to 10s", incl. "Multiple Pools Data by Pool Addresses" (Sept 3, 2025). */
export const ONCHAIN_CACHE_S = 10;

/**
 * The stored universe snapshots that bracket a block time FOR THIS POOL: the last one before it and the first one
 * after it that actually contain the pool, each at most `maxGapS` from the block time. A snapshot further away is
 * stale for "reserve before/after" (the worker was down, or the pool was not in the universe yet) and is not cited —
 * the filing then carries no reserve or share fact rather than a misleading one. (review r03 FOUND: the old query took
 * the single nearest universe snapshot; when it did not contain the pool, six live LIQ-1 filings rendered the DEX as
 * "unknown" and lost their reserve facts; after a worker gap the "before" reserve could be an hour old.)
 * `nearest` = the newest stored snapshot that contains the pool at all — cited only for immutable attributes (DEX id).
 */
export function snapshotsAround(db: DB, pool: string, eventTime: string, maxGapS: number, cacheS = ONCHAIN_CACHE_S): { before: PoolRef | null; after: PoolRef | null; nearest: PoolRef | null } {
  const t = new Date(eventTime).getTime();
  const iso = (ms: number) => new Date(ms).toISOString();
  const first = (rows: { call_id: string }[]): PoolRef | null => {
    for (const r of rows) {
      const index = poolIndex(db, r.call_id, pool);
      if (index >= 0) return { call_id: r.call_id, index };
    }
    return null;
  };
  const q = (sql: string, ...args: string[]) => db.prepare(sql).all(...args) as { call_id: string }[];
  const before = first(q(`SELECT call_id FROM snapshots WHERE kind='pools_multi' AND taken_at < ? AND taken_at >= ? ORDER BY taken_at DESC LIMIT 30`, iso(t), iso(t - maxGapS * 1000)));
  // "after" must be fetched at least one edge-cache TTL after the block time, or it can be a cached PRE-event body (review r03 P1-7)
  const after = first(q(`SELECT call_id FROM snapshots WHERE kind='pools_multi' AND taken_at > ? AND taken_at <= ? ORDER BY taken_at ASC LIMIT 30`, iso(t + cacheS * 1000), iso(t + maxGapS * 1000)));
  const nearest = before ?? after ?? first(q(`SELECT call_id FROM snapshots WHERE kind='pools_multi' ORDER BY taken_at DESC LIMIT 5`));
  return { before, after, nearest };
}

/** Latest stored token-info call for a mint (for the sanitised token label), if any. */
export function latestCall(db: DB, family: string, pathLike: string, before?: string): string | null {
  const r = (before
    ? db.prepare(`SELECT id FROM calls WHERE family=? AND status=200 AND path LIKE ? AND fetched_at <= ? ORDER BY fetched_at DESC LIMIT 1`).get(family, pathLike, before)
    : db.prepare(`SELECT id FROM calls WHERE family=? AND status=200 AND path LIKE ? ORDER BY fetched_at DESC LIMIT 1`).get(family, pathLike)) as { id: string } | undefined;
  return r?.id ?? null;
}

function tokenFact(db: DB, mint: string, tokenInfoCall: string | null): { fact: Fact; sanitised: { field: string; why: string }[] } {
  if (!tokenInfoCall) return tokenLabel('token', mint, null);
  const b = loadBody(db, tokenInfoCall);
  const a = (b.body as { data?: { attributes?: { name?: string; symbol?: string } } }).data?.attributes ?? {};
  return tokenLabel('token', mint, { call_id: tokenInfoCall, body_sha256: b.sha256, name: a.name ?? null, symbol: a.symbol ?? null, namePointer: '/data/attributes/name', symbolPointer: '/data/attributes/symbol' });
}

export interface ChainResult {
  facts: Fact[];
  line: string;
  check: string;
}

/** Signature check on Solana mainnet (5 s hard timeout → `unavailable`), computed BEFORE insert, never updated. */
export async function chainCheck(db: DB, txHash: string, cgBlockTime: string, amt?: AmountClaim | null): Promise<ChainResult> {
  const r = await getTransaction(db, txHash, 5000);
  return chainFromStored(db, { id: r.id, ok: r.ok, body: r.body }, cgBlockTime, amt);
}

/** Build the chain facts + line from a STORED getTransaction response (live, or a recorded one in evals). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
/** OPEN-0 event-history sentences, one per observed coverage (review r03 P0-2) — exported so CI gates them. */
export const COVERAGE_SENTENCE = {
  failed: `The liquidity events call for this pool failed, so no event history is stated; the call is stored.`,
  list_end: `CoinGecko returned {{fact:bf_rows}} liquidity events at or above {{fact:floor}} for this pool, all from the last day, with no further page; it does not state how far back its event list reaches, so this is not stated as a full-day count.`,
  window: `Liquidity events at or above {{fact:floor}} over the prior {{fact:bf_hours}} hours: {{fact:bf_rows}}.`,
} as const;

const places = (x: string) => (x.split('.')[1] ?? '').length;
/** exact decimal → BigInt scaled by 10^scale (half-up) */
function scaled(x: string, scale: number): bigint {
  const neg = x.startsWith('-');
  const [i, f = ''] = x.replace('-', '').split('.');
  const frac = (f + '0'.repeat(scale + 1)).slice(0, scale + 1);
  let n = BigInt(i + frac.slice(0, scale)) * 1n;
  if (Number(frac[scale]) >= 5) n += 1n;
  return neg ? -n : n;
}
/** |pre − post| (remove) or |post − pre| (add) equals `amount`, digit for digit at the coarser precision */
export function decEqualExact(pre: string, post: string, kind: 'add' | 'remove', amount: string): boolean {
  const sc = Math.max(places(pre), places(post), places(amount));
  const move = kind === 'remove' ? scaled(pre, sc) - scaled(post, sc) : scaled(post, sc) - scaled(pre, sc);
  const coarse = Math.min(places(amount), Math.max(places(pre), places(post)));
  const q = 10n ** BigInt(sc - coarse);
  const round = (v: bigint) => (v + q / 2n) / q;
  return move > 0n && round(move) === round(scaled(amount, sc));
}

/** What the event row claims, for the amount-level check (P1d): the pool's own token accounts must move by exactly these amounts. */
export interface AmountClaim {
  pool: string;
  kind: 'add' | 'remove';
  base: { mint: string; amount: string };
  quote: { mint: string; amount: string };
}

/**
 * Amount-level check (P1d, spike item n): in the transaction's jsonParsed token balances, the accounts OWNED BY THE POOL
 * must change by the event row's base and quote amounts (remove: down, add: up). Chain facts are bound to the stored RPC body
 * by pointer; the two moves are `derived` diffs of the pre/post balances, re-verified from the stored body like every fact.
 * Router/aggregator transactions where the pool owns no balance entry are `amounts_unchecked` — the filing says so, never ✓.
 */
export function amountCheck(db: DB, r: { id: string; body: any }, c: AmountClaim): { facts: Fact[]; line: string; status: 'amounts_match' | 'amounts_mismatch' | 'amounts_unchecked' } {
  const meta = r.body?.result?.meta ?? {};
  const find = (arr: any[] | undefined, mint: string) => (arr ?? []).map((x, i) => ({ x, i })).filter(({ x }) => x.owner === c.pool && x.mint === mint);
  const side = (key: 'base' | 'quote') => {
    const mint = c[key].mint;
    const pre = find(meta.preTokenBalances, mint);
    const post = find(meta.postTokenBalances, mint);
    if (pre.length !== 1 || post.length !== 1 || pre[0]!.x.accountIndex !== post[0]!.x.accountIndex) return null; // ambiguous or absent → not checked
    return { pre: pre[0]!.i, post: post[0]!.i };
  };
  const unchecked = (why: string) => ({ facts: [] as Fact[], line: `Amount check: not performed, ${why}.`, status: 'amounts_unchecked' as const });
  const b = side('base');
  const q = side('quote');
  if (!b || !q) return unchecked("the pool's own token accounts are not both listed in this transaction's balance changes (routed or unusual transaction)");
  const mk = (id: string, set: 'pre' | 'post', i: number, label: string) =>
    sourcedFact(db, { id, type: 'chain', call_id: r.id, pointer: `/result/meta/${set}TokenBalances/${i}/uiTokenAmount/uiAmountString`, fmt: 'amount', label });
  try {
    const bp = mk('pool_base_pre', 'pre', b.pre, 'pool base-token balance before (Solana RPC)');
    const bq = mk('pool_base_post', 'post', b.post, 'pool base-token balance after (Solana RPC)');
    const qp = mk('pool_quote_pre', 'pre', q.pre, 'pool quote-token balance before (Solana RPC)');
    const qq = mk('pool_quote_post', 'post', q.post, 'pool quote-token balance after (Solana RPC)');
    const ord = (pre: Fact, post: Fact) => (c.kind === 'remove' ? [post, pre] : [pre, post]); // diff = second − first, so the move is positive for the expected direction
    const mb = derivedFact({ id: 'moved_base', expr: 'diff', inputs: ord(bp, bq), fmt: 'amount', label: 'base token moved in the pool (Solana RPC)' });
    const mq = derivedFact({ id: 'moved_quote', expr: 'diff', inputs: ord(qp, qq), fmt: 'amount', label: 'quote token moved in the pool (Solana RPC)' });
    if (!mb || !mq) return unchecked('the balance changes could not be computed');
    // exact decimal comparison of the pool's balance change with the row's amount, at the precision of the less precise of the two
    // (no relative tolerance: a "✓" means the digits CoinGecko lists are the digits the chain moved)
    const ok = decEqualExact(bp.raw as string, bq.raw as string, c.kind, c.base.amount) && decEqualExact(qp.raw as string, qq.raw as string, c.kind, c.quote.amount);
    const verb = c.kind === 'remove' ? 'left' : 'entered';
    return {
      facts: [bp, bq, qp, qq, mb, mq],
      line: ok
        ? `Amount check: the pool's own token accounts in this transaction ${verb} by {{fact:moved_base}} of the base token and {{fact:moved_quote}} of the quote token, equal to the amounts CoinGecko lists.`
        : `Amount check: the pool's own token accounts in this transaction moved by {{fact:moved_base}} of the base token and {{fact:moved_quote}} of the quote token, which does not equal the amounts CoinGecko lists.`,
      status: ok ? 'amounts_match' : 'amounts_mismatch',
    };
  } catch {
    return unchecked('the balance fields could not be read from the stored response');
  }
}

export function chainFromStored(db: DB, r: { id: string; ok: boolean; body: any }, cgBlockTime: string, amt?: AmountClaim | null): ChainResult {
  if (!r.ok) return { facts: [], line: 'Solana check: unavailable. The public RPC did not return the transaction in time; the call is stored.', check: JSON.stringify({ status: 'unavailable', call_id: r.id }) };
  if (!r.body?.result) return { facts: [], line: 'Solana check: the signature was not found on the public RPC.', check: JSON.stringify({ status: 'not_found', call_id: r.id }) };
  const slot = sourcedFact(db, { id: 'chain_slot', type: 'chain', call_id: r.id, pointer: '/result/slot', fmt: 'int', label: 'slot (Solana RPC)' });
  const errd0 = r.body.result.meta?.err != null;
  // review r03 (P0-3): the RPC may return a null blockTime — the filing then states the slot only instead of throwing
  if (r.body.result.blockTime == null) return { facts: [slot], line: `Solana check: the signature is confirmed at slot {{fact:chain_slot}}; the RPC returned no block time to compare with CoinGecko's${errd0 ? '; the transaction itself reports an error' : ''}.`, check: JSON.stringify({ status: errd0 ? 'tx_error' : 'no_block_time', call_id: r.id }) };
  const bt = sourcedFact(db, { id: 'chain_time', type: 'chain', call_id: r.id, pointer: '/result/blockTime', fmt: 'utc', label: 'block time (Solana RPC)' });
  const match = Number(r.body.result.blockTime) * 1000 === Date.parse(cgBlockTime);
  const errd = r.body.result.meta?.err != null;
  const line = `Solana check: the signature is confirmed at slot {{fact:chain_slot}} with block time {{fact:chain_time}}${match ? ", equal to CoinGecko's block time" : ", which differs from CoinGecko's block time"}${errd ? '; the transaction itself reports an error' : ''}.`;
  const base: ChainResult = { facts: [slot, bt], line, check: JSON.stringify({ status: errd ? 'tx_error' : match ? 'match' : 'time_mismatch', call_id: r.id }) };
  if (!amt || errd) return base;
  const a = amountCheck(db, r, amt);
  // the amount level is reported on its own, whatever the time comparison said (a time mismatch stays visible in the line)
  return { facts: [...base.facts, ...a.facts], line: `${line} ${a.line}`, check: JSON.stringify({ status: match ? a.status : 'time_mismatch', amounts: a.status, call_id: r.id }) };
}

export interface Liq1Args {
  pool: string;
  mint: string;
  event: EventRowRef;
  before: PoolRef | null;
  after: PoolRef | null;
  /** newest stored snapshot containing the pool — cited only for the DEX id when no bracketing snapshot exists */
  nearest?: PoolRef | null;
  tokenInfoCall: string | null;
  verified: { label: Label; proposed: Label | null; evidence_call_id: string | null; evidence_pointer?: string | null };
  readd: { readd_window_s: number; readd_min_frac: number };
  investigatorCalls?: string[];
  detected_at: string;
  trigger_id?: number | null;
  /** evals: a stored getTransaction call to use instead of a live RPC fetch */
  chainCallId?: string;
}

export async function buildLiq1(db: DB, a: Liq1Args): Promise<FilingInput & { sanitised: { field: string; why: string }[] }> {
  const evBody = loadBody(db, a.event.call_id).body as { data: { id: string; attributes: Record<string, string> }[] };
  const row = evBody.data[a.event.index];
  if (!row) throw new Error('event row missing');
  const at = row.attributes;
  const p = `/data/${a.event.index}/attributes`;
  const cg = (id: string, field: string, fmt: Parameters<typeof sourcedFact>[1]['fmt'], label: string) =>
    sourcedFact(db, { id, type: 'cg', call_id: a.event.call_id, pointer: `${p}/${field}`, fmt, label });
  const facts: Fact[] = [
    cg('volume', 'volume_in_usd', 'usd', 'event value in USD (CoinGecko)'),
    cg('event_time', 'block_timestamp', 'utc', 'block time (CoinGecko)'),
    cg('tx', 'tx_hash', 'sig_short', 'transaction signature'),
  ];
  // review r03 (P0-3): a null token amount drops that clause; it no longer aborts the filing (and loses the event)
  for (const [id, field, label] of [['base_amount', 'base_token_amount', 'base token amount'], ['quote_amount', 'quote_token_amount', 'quote token amount']] as const) {
    if (at[field] != null) facts.push(cg(id, field, 'amount', label));
  }
  const hasAmounts = facts.some((f) => f.id === 'base_amount') && facts.some((f) => f.id === 'quote_amount');
  if (at.tx_from_address) facts.push(cg('sender', 'tx_from_address', 'sig_short', 'transaction sender'));
  const tok = tokenFact(db, a.mint, a.tokenInfoCall);
  facts.push(tok.fact);
  let dex: Fact | null = null;
  let reserveBefore: Fact | null = null;
  if (a.before && a.before.index >= 0) {
    reserveBefore = sourcedFact(db, { id: 'reserve_before', type: 'cg', call_id: a.before.call_id, pointer: `/data/${a.before.index}/attributes/reserve_in_usd`, fmt: 'usd', label: 'pool reserve, last snapshot before the block time' });
    dex = sourcedFact(db, { id: 'dex', type: 'cg', call_id: a.before.call_id, pointer: `/data/${a.before.index}/relationships/dex/data/id`, fmt: 'text', label: 'DEX (CoinGecko id)' });
    facts.push(reserveBefore);
  }
  if (a.after && a.after.index >= 0) {
    facts.push(sourcedFact(db, { id: 'reserve_after', type: 'cg', call_id: a.after.call_id, pointer: `/data/${a.after.index}/attributes/reserve_in_usd`, fmt: 'usd', label: 'pool reserve, first snapshot after the block time' }));
    dex ??= sourcedFact(db, { id: 'dex', type: 'cg', call_id: a.after.call_id, pointer: `/data/${a.after.index}/relationships/dex/data/id`, fmt: 'text', label: 'DEX (CoinGecko id)' });
  }
  if (!dex && a.nearest && a.nearest.index >= 0) dex = sourcedFact(db, { id: 'dex', type: 'cg', call_id: a.nearest.call_id, pointer: `/data/${a.nearest.index}/relationships/dex/data/id`, fmt: 'text', label: 'DEX (CoinGecko id, newest stored snapshot of this pool)' });
  facts.push(dex ?? idFact('dex', 'unknown', 'text', 'DEX'));
  const share = reserveBefore ? derivedFact({ id: 'share', expr: 'pct_of', inputs: [facts.find((f) => f.id === 'volume')!, reserveBefore], fmt: 'pct_nz', label: 'event value ÷ reserve before the block time' }) : null;
  if (share) facts.push(share);
  facts.push(idFact('form', 'LIQ-1', 'id', 'form'), idFact('event_call', a.event.call_id, 'id', 'the liquidity_events call'));
  facts.push(clockFact('detected_at', a.detected_at, 'detected at'));
  if (a.investigatorCalls?.length) facts.push(countFact('inv_calls', a.investigatorCalls.length, 'int', 'Investigator follow-up calls'));
  if (a.verified.label === 'readd_within_window') {
    facts.push({ id: 'readd_min', type: 'count', fmt: 'pct', raw: String(a.readd.readd_min_frac * 100), formatted: format('pct', String(a.readd.readd_min_frac * 100)), label: 'pre-registered readd_min_frac' });
    facts.push(countFact('readd_window', a.readd.readd_window_s, 'seconds', 'pre-registered readd_window_s'));
  }
  if (a.verified.proposed && a.verified.proposed !== a.verified.label) facts.push(idFact('proposed_label', a.verified.proposed, 'id', 'label proposed by the Investigator'));
  if (a.verified.evidence_call_id) facts.push(idFact('label_call', a.verified.evidence_call_id, 'id', 'call that verified the label'));
  // review r03 (Kimi P1.1): the row that verifies the label is itself cited by pointer, so the generic verifier re-checks it
  const ep = a.verified.evidence_pointer;
  if (a.verified.evidence_call_id && ep) {
    const ev = (id: string, ptr: string, fmt: Parameters<typeof sourcedFact>[1]['fmt'], label: string) => {
      try {
        facts.push(sourcedFact(db, { id, type: 'cg', call_id: a.verified.evidence_call_id!, pointer: ptr, fmt, label }));
      } catch { /* absent field: the label_call id still points at the body */ }
    };
    if (a.verified.label === 'readd_within_window') {
      ev('readd_vol', `${ep}/volume_in_usd`, 'usd', 'the re-add row: value in USD');
      ev('readd_time', `${ep}/block_timestamp`, 'utc', 'the re-add row: block time');
    } else if (a.verified.label === 'sender_sold_within_window') {
      ev('sold_usd', `${ep}/volume_in_usd`, 'usd', "the sender's swap of the withdrawn token: value in USD");
      ev('sold_time', `${ep}/block_timestamp`, 'utc', "the sender's swap of the withdrawn token: block time");
      facts.push(countFact('sold_window', SOLD_WINDOW_S, 'seconds', 'pre-registered follow-up window'));
    } else if (a.verified.label === 'sender_in_top_holders') {
      ev('holder_pct', `${ep}/percentage`, 'pct_nz', 'the sender in the pre-event top-holder list: share of supply');
    }
  }

  const claim = claimFor('LIQ-1', at.kind ?? null, a.verified.label);
  const rawOf = (id: string) => Number(facts.find((f) => f.id === id)?.raw);
  // P1c (judgment review of DKT-2026-000087): after a removal the next snapshot's reserve was not lower. CoinGecko's pool snapshots are
  // periodic and not tied to one event, so say so instead of letting the two reserve figures read as a contradiction.
  const reserveNotLower = claim.direction === 'removed' && !!reserveBefore && facts.some((f) => f.id === 'reserve_after') && rawOf('reserve_after') >= rawOf('reserve_before');
  const contextNote = reserveNotLower ? "The reserve after the block time is not lower than before it: CoinGecko's pool snapshots are periodic and are not tied to this one event, so the two reserve figures describe the pool, not the effect of this removal." : undefined;
  const kindWord = claim.direction === 'removed' ? 'remove' : 'add';
  const t: string[] = [
    hasAmounts
      ? `CoinGecko's liquidity events list for this pool returned a row of kind ${kindWord} with block time {{fact:event_time}}: {{fact:base_amount}} of the base token and {{fact:quote_amount}} of the quote token, valued at {{fact:volume}} at CoinGecko's prices.`
      : `CoinGecko's liquidity events list for this pool returned a row of kind ${kindWord} with block time {{fact:event_time}}, valued at {{fact:volume}} at CoinGecko's prices; the row does not carry both token amounts.`,
  ];
  if (share) t.push(`That equals {{fact:share}} of the pool reserve at the last snapshot before the block time ({{fact:reserve_before}}).`);
  if (facts.some((f) => f.id === 'reserve_after')) t.push(`The snapshot after the block time shows a reserve of {{fact:reserve_after}}.`);
  t.push(at.tx_from_address ? 'Transaction {{fact:tx}}, sent by {{fact:sender}}.' : 'Transaction {{fact:tx}}.');
  t.push('Filed {{fact:latency}} after the block time.');

  const amt: AmountClaim | null =
    hasAmounts && at.base_token_address && at.quote_token_address && (at.kind === 'remove' || at.kind === 'add')
      ? { pool: a.pool, kind: at.kind, base: { mint: at.base_token_address, amount: at.base_token_amount! }, quote: { mint: at.quote_token_address, amount: at.quote_token_amount! } }
      : null;
  const chain = a.chainCallId
    ? chainFromStored(db, { id: a.chainCallId, ok: true, body: loadBody(db, a.chainCallId).body }, at.block_timestamp!, amt)
    : at.tx_hash ? await chainCheck(db, at.tx_hash, at.block_timestamp!, amt) : { facts: [], line: 'Solana check: skipped, the event row carries no signature.', check: JSON.stringify({ status: 'no_signature' }) };
  facts.push(...chain.facts);
  return {
    form: 'LIQ-1',
    mint: a.mint,
    pool: a.pool,
    event_time: new Date(at.block_timestamp!).toISOString(),
    detected_at: a.detected_at,
    idem_key: `LIQ-1|${a.pool}|${row.id}`,
    claim,
    facts,
    templateContext: t.join(' '),
    contextNote,
    chainLine: chain.line,
    chain_check: chain.check,
    proposedLabel: a.verified.proposed,
    trigger_id: a.trigger_id ?? null,
    sanitised: tok.sanitised,
  };
}

/**
 * Listed websites / socials from a stored token-info body (spec feature 2: cited facts inside OPEN-0, no META-1 detector).
 * They are token-supplied text: shown only as quoted, labelled spans, and only if they carry no digit (a "50x" domain
 * would otherwise put an exempt numeral in a filing) — the count of listed links is a Clerk count either way.
 */
export function socialFacts(db: DB, tokenInfoCall: string): Fact[] {
  const b = loadBody(db, tokenInfoCall);
  const a = ((b.body as { data?: { attributes?: Record<string, unknown> } }).data?.attributes ?? {}) as Record<string, unknown>;
  const websites = Array.isArray(a.websites) ? (a.websites as unknown[]).filter((w) => typeof w === 'string' && w) : [];
  const handles = ['twitter_handle', 'telegram_handle', 'discord_url', 'farcaster_url', 'zora_url'].filter((k) => typeof a[k] === 'string' && a[k]);
  const out: Fact[] = [countFact('links_n', websites.length + handles.length, 'int', 'project links CoinGecko lists (websites + socials)')];
  const span = (id: string, raw: string, shown: string, pointer: string, label: string): Fact => ({ id, type: 'token', fmt: 'text', raw, formatted: `“${shown}”`, call_id: tokenInfoCall, pointer, body_sha256: b.sha256, label });
  if (websites.length) {
    try {
      const host = new URL(String(websites[0])).hostname.replace(/^www\./, '');
      if (/^[a-z][a-z.-]{1,40}$/i.test(host) && !/\p{N}/u.test(host)) out.push(span('website', String(websites[0]), host, '/data/attributes/websites/0', 'token-supplied text (website)'));
    } catch {
      /* not a URL: counted, not shown */
    }
  }
  const x = a.twitter_handle;
  if (typeof x === 'string' && /^[A-Za-z_]{1,30}$/.test(x)) out.push(span('x_handle', x, `@${x}`, '/data/attributes/twitter_handle', 'token-supplied text (X handle)'));
  return out;
}

export interface Open0Args {
  pool: string;
  mint: string;
  snapshot: PoolRef;
  tokenInfoCall: string | null;
  topHoldersCall: string | null;
  backfill: { call_ids: string[]; rows: EventRowRef[]; window_h: number; floor_usd: number; coverage?: 'bracketed' | 'observed' | 'list_end' | 'failed' };
  detected_at: string;
}

export function buildOpen0(db: DB, a: Open0Args): FilingInput & { sanitised: { field: string; why: string }[] } {
  const sp = `/data/${a.snapshot.index}`;
  const pc = (id: string, ptr: string, fmt: Parameters<typeof sourcedFact>[1]['fmt'], label: string) => sourcedFact(db, { id, type: 'cg', call_id: a.snapshot.call_id, pointer: `${sp}${ptr}`, fmt, label });
  const facts: Fact[] = [pc('reserve', '/attributes/reserve_in_usd', 'usd', 'pool reserve (CoinGecko)'), pc('price', '/attributes/base_token_price_usd', 'usd_price', 'token price in USD'), pc('dex', '/relationships/dex/data/id', 'text', 'DEX (CoinGecko id)')];
  const tryAdd = (f: () => Fact) => {
    try {
      facts.push(f());
      return true;
    } catch {
      return false;
    }
  };
  const snapAt = (db.prepare(`SELECT fetched_at FROM calls WHERE id=?`).get(a.snapshot.call_id) as { fetched_at: string } | undefined)?.fetched_at;
  if (snapAt) facts.push(clockFact('as_of', snapAt, 'pools/multi snapshot fetched at'));
  const has = (id: string) => facts.some((f) => f.id === id);
  tryAdd(() => pc('vol_day', '/attributes/volume_usd/h24', 'usd', 'volume, last day (CoinGecko)'));
  tryAdd(() => pc('fdv', '/attributes/fdv_usd', 'usd', 'fully diluted value'));
  tryAdd(() => pc('created', '/attributes/pool_created_at', 'utc', 'pool created at'));
  tryAdd(() => pc('locked', '/attributes/locked_liquidity_percentage', 'pct_nz', 'locked liquidity (CoinGecko)'));
  const tok = tokenFact(db, a.mint, a.tokenInfoCall);
  facts.push(tok.fact);
  if (a.tokenInfoCall) {
    const ti = (id: string, ptr: string, fmt: Parameters<typeof sourcedFact>[1]['fmt'], label: string) => () => sourcedFact(db, { id, type: 'cg', call_id: a.tokenInfoCall!, pointer: `/data/attributes${ptr}`, fmt, label });
    tryAdd(ti('holders', '/holders/count', 'int', 'holder count (CoinGecko)'));
    if (tryAdd(ti('top_bucket', '/holders/distribution_percentage/top_10', 'pct_nz', 'share held by the largest holders bucket'))) facts.push(countFact('top_n', 10, 'int', 'holder bucket size CoinGecko reports (top_10)'));
    tryAdd(ti('mint_auth', '/mint_authority', 'authority', 'mint authority'));
    tryAdd(ti('freeze_auth', '/freeze_authority', 'authority', 'freeze authority'));
    const links = socialFacts(db, a.tokenInfoCall);
    facts.push(...links);
  }
  if (a.topHoldersCall) {
    const b = loadBody(db, a.topHoldersCall).body as { data?: { attributes?: { holders?: { label?: string | null; percentage?: string | number | null }[] } } };
    // review r03 (P1-7): "largest" is computed (max percentage among unlabelled rows), not assumed from the list order
    let i = -1;
    (b.data?.attributes?.holders ?? []).forEach((h, k, all) => {
      if (h.label == null && h.percentage != null && Number.isFinite(Number(h.percentage)) && (i < 0 || Number(h.percentage) > Number(all[i]!.percentage))) i = k;
    });
    if (i >= 0) tryAdd(() => sourcedFact(db, { id: 'top_holder', type: 'cg', call_id: a.topHoldersCall!, pointer: `/data/attributes/holders/${i}/percentage`, fmt: 'pct_nz', label: 'largest unlabelled holder share' }));
  }
  // 24 h liquidity-event backfill: count of rows at or above the floor, newest three cited row by row
  const cov = a.backfill.coverage ?? 'bracketed';
  facts.push(countFact('bf_rows', a.backfill.rows.length, 'int', cov === 'list_end' ? 'event rows at or above the floor CoinGecko returned before its list ended (its history depth is not documented; not a full-day count)' : 'event rows at or above the floor in the backfill window'));
  if (cov === 'bracketed' || cov === 'observed') facts.push(countFact('bf_hours', a.backfill.window_h, 'int', cov === 'bracketed' ? 'hours of event history covered (a row older than the window was read)' : 'hours spanned by the rows read'));
  facts.push({ id: 'floor', type: 'count', fmt: 'usd', raw: String(a.backfill.floor_usd), formatted: format('usd', String(a.backfill.floor_usd)), label: 'pre-registered liq_event_usd' });
  const evs = a.backfill.rows.slice(0, 3);
  evs.forEach((r, k) => {
    const ptr = `/data/${r.index}/attributes`;
    facts.push(sourcedFact(db, { id: `ev${k}_kind`, type: 'cg', call_id: r.call_id, pointer: `${ptr}/kind`, fmt: 'text', label: 'event kind' }));
    facts.push(sourcedFact(db, { id: `ev${k}_vol`, type: 'cg', call_id: r.call_id, pointer: `${ptr}/volume_in_usd`, fmt: 'usd', label: 'event value' }));
    facts.push(sourcedFact(db, { id: `ev${k}_time`, type: 'cg', call_id: r.call_id, pointer: `${ptr}/block_timestamp`, fmt: 'utc', label: 'event block time' }));
  });
  facts.push(idFact('form', 'OPEN-0', 'id', 'form'), idFact('pool', a.pool, 'mint_short', 'pool address'), idFact('mint', a.mint, 'mint_short', 'token mint'));

  // review r03 (P1-7): the state of record carries its as-of time (the pools/multi snapshot's fetch time), not just its values
  const t: string[] = [has('as_of') ? 'State of record at entry, as CoinGecko returned it at {{fact:as_of}}:' : 'State of record at entry, as CoinGecko returned it:'];
  t.push(`the pool on {{fact:dex}} holds a reserve of {{fact:reserve}}, the token price is {{fact:price}}${has('vol_day') ? ' and volume over the last day is {{fact:vol_day}}' : ''}.`);
  if (has('created')) t.push('The pool was created at {{fact:created}}.');
  if (has('locked')) t.push('Locked liquidity: {{fact:locked}}.');
  if (has('mint_auth') && has('freeze_auth')) t.push('Mint authority: {{fact:mint_auth}}; freeze authority: {{fact:freeze_auth}}.');
  if (has('links_n')) {
    const parts = [has('website') ? 'the website {{fact:website}}' : '', has('x_handle') ? 'the X handle {{fact:x_handle}}' : ''].filter(Boolean);
    t.push(`Links CoinGecko lists for this token: {{fact:links_n}}${parts.length ? `, among them ${parts.join(' and ')}` : ''}.`);
  }
  if (has('holders')) t.push(`Holders: {{fact:holders}}${has('top_bucket') ? ', with {{fact:top_bucket}} held by the largest {{fact:top_n}}' : ''}.`);
  if (has('top_holder')) t.push('The largest unlabelled holder has {{fact:top_holder}} of supply.');
  if (cov === 'failed') t.push(COVERAGE_SENTENCE.failed);
  else if (cov === 'list_end') t.push(COVERAGE_SENTENCE.list_end);
  else t.push(COVERAGE_SENTENCE.window);
  if (evs.length) t.push('Most recent: ' + evs.map((_, k) => `{{fact:ev${k}_kind}} of {{fact:ev${k}_vol}} at {{fact:ev${k}_time}}`).join('; ') + '.');
  return {
    form: 'OPEN-0',
    mint: a.mint,
    pool: a.pool,
    event_time: null,
    detected_at: a.detected_at,
    idem_key: `OPEN-0|${a.mint}`,
    claim: claimFor('OPEN-0', null),
    facts,
    templateContext: t.join(' '),
    chainLine: '',
    chain_check: null,
    sanitised: tok.sanitised,
  };
}
