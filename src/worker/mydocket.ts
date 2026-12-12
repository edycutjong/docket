// "My docket" (P1d, spec feature 7): a read-only wallet view of the same ledger. The worker is the only writer, so every CoinGecko
// call here passes cg.fetch() and its credit fence. Nothing signs, nothing moves funds: the wallet address is public and the
// balances are CoinGecko's, stored as one call. The only signature in the product is the optional "count me" message
// (no transaction, no fee), verified here with ed25519.
import { createHash, randomBytes } from 'node:crypto';
import { verifyWalletSignature } from '../lib/base58.js';
import type { CallResult } from '../lib/cg.js';
import { derivedFact, sourcedFact } from './facts.js';
import { admit, type AdmitReply, type CtlDeps } from './ctl.js';
import { poolIndex } from './forms.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface WalletDeps extends CtlDeps {
  cg: Pick<CtlDeps['cg'], 'tokenPools'> & { walletBalances: (wallet: string, params?: Record<string, unknown>) => Promise<CallResult> };
  /** the watched pool for a mint (core universe or admitted), or null */
  poolForMint: (mint: string) => string | null;
  /** reserve band (USD) a held token's top pool must sit in to be auto-admitted; the pre-registered universe band */
  band: { min: number; max: number };
  /** at most this many tokens admitted per wallet connect (spec: top 3) */
  perWallet?: number;
  /** slots shared with wallet admissions (spec: 15 of 25; 10 stay reserved for pasted mints) */
  walletSlots?: number;
  walletViewsPerIpHour?: number;
  walletViewsPerDay?: number;
}

export type HoldingStatus = 'on_record' | 'admitted_now' | 'preview' | 'not_indexed' | 'out_of_band' | 'native' | 'no_value' | 'slots_full' | 'limit' | 'error';
export interface Holding {
  mint: string;
  symbol: string | null;
  name: string | null;
  token_type: string;
  balance: string;
  value_usd: string | null;
  reserve_usd: string | null;
  index: number; // position in the stored balances body — the pointer base of every figure below
  status: HoldingStatus;
  pool: string | null;
  note: string | null;
  receipt: string | null;
}
export interface WalletView {
  wallet: string;
  call_id: string;
  at: string;
  indexed_at: string | null;
  total_value_usd: string | null;
  n_tokens: number;
  counts: Record<string, number>;
  summary: string;
  holdings: Holding[];
}

const ipHash = (ip: string) => createHash('sha256').update(`docket-ip:${ip}`).digest('hex').slice(0, 16);
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Newest stored pools/multi snapshot that contains `pool` (the loop refreshes it every ~60 s) — the "fresh pool read" of a receipt. */
function latestPoolRead(d: WalletDeps, pool: string): { call_id: string; index: number; taken_at: string } | null {
  const rows = d.db.prepare(`SELECT call_id, taken_at FROM snapshots WHERE kind='pools_multi' ORDER BY taken_at DESC LIMIT 8`).all() as { call_id: string; taken_at: string }[];
  for (const r of rows) {
    const index = poolIndex(d.db, r.call_id, pool);
    if (index >= 0) return { call_id: r.call_id, index, taken_at: r.taken_at };
  }
  return null;
}

/** The view-time line: wallet value ÷ the pool's reported reserve, two stored calls, recomputable from the receipt. */
function makeReceipt(d: WalletDeps, wallet: string, h: Holding, walletCall: string, iso: string): string | null {
  if (!h.pool || h.value_usd == null) return null;
  const pr = latestPoolRead(d, h.pool);
  if (!pr) return null;
  try {
    const held = sourcedFact(d.db, { id: 'held', type: 'cg', call_id: walletCall, pointer: `/data/attributes/balances/${h.index}/value_usd`, fmt: 'usd' });
    const reserve = sourcedFact(d.db, { id: 'reserve', type: 'cg', call_id: pr.call_id, pointer: `/data/${pr.index}/attributes/reserve_in_usd`, fmt: 'usd' });
    const ratio = derivedFact({ id: 'ratio', expr: 'pct_of', inputs: [held, reserve], fmt: 'pct_nz' });
    if (!ratio) return null;
    const id = 'r_' + createHash('sha256').update(`${wallet}|${h.mint}|${walletCall}|${pr.call_id}`).digest('hex').slice(0, 16);
    d.db.prepare(`INSERT OR IGNORE INTO receipts (id, wallet, mint, pool, wallet_call_id, wallet_pointer, held_raw, pool_call_id, pool_pointer, reserve_raw, ratio_raw, formula, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, wallet, h.mint, h.pool, walletCall, held.pointer, String(held.raw), pr.call_id, reserve.pointer, String(reserve.raw), String(ratio.raw), 'ratio = held ÷ reserve × 100 (pct_of)', iso,
    );
    return id;
  } catch {
    return null; // a missing field means no receipt, never a guessed one
  }
}

export async function myDocket(d: WalletDeps, wallet: string, ip: string): Promise<AdmitReply> {
  const now = (d.now ?? (() => new Date()))();
  const iso = now.toISOString();
  if (!BASE58.test(wallet)) return { code: 400, body: { error: 'invalid_wallet', message: 'That is not a Solana address (base58, 32–44 characters).' } };
  const h = ipHash(ip);
  const failedSince = (t: number) => (d.db.prepare(`SELECT COUNT(*) n FROM admissions WHERE ip_h=? AND outcome='wallet_lookup_failed' AND at >= ?`).get(h, new Date(now.getTime() - t).toISOString()) as { n: number }).n;
  const perIp = (d.db.prepare(`SELECT COUNT(*) n FROM wallet_views WHERE ip_h=? AND at >= ?`).get(h, new Date(now.getTime() - 3600_000).toISOString()) as { n: number }).n + failedSince(3600_000);
  if (perIp >= (d.walletViewsPerIpHour ?? 8)) return { code: 429, body: { error: 'rate_limited', message: 'Wallet lookups are limited per visitor per hour. Nothing was spent; the stored view is still readable.' } };
  const perDay = (d.db.prepare(`SELECT COUNT(*) n FROM wallet_views WHERE at >= ?`).get(new Date(now.getTime() - 86400_000).toISOString()) as { n: number }).n
    + (d.db.prepare(`SELECT COUNT(*) n FROM admissions WHERE outcome='wallet_lookup_failed' AND at >= ?`).get(new Date(now.getTime() - 86400_000).toISOString()) as { n: number }).n;
  if (perDay >= (d.walletViewsPerDay ?? 80)) return { code: 429, body: { error: 'rate_limited', message: 'The daily wallet-lookup budget is spent; it resets at 00:00 UTC. Stored views are still readable.' } };
  // a stored view under a minute old is returned as is (a double click spends nothing)
  const last = d.db.prepare(`SELECT result_json, at FROM wallet_views WHERE wallet=? ORDER BY id DESC LIMIT 1`).get(wallet) as { result_json: string; at: string } | undefined;
  if (last && now.getTime() - Date.parse(last.at) < 60_000) return { code: 200, body: { status: 'ok', cached: true, view: JSON.parse(last.result_json) } };

  let r: CallResult;
  try {
    r = await d.cg.walletBalances(wallet, { networks: 'solana', per_page: 100 });
  } catch (e) {
    d.log(`MY ${wallet.slice(0, 6)} cg error ${(e as Error).message}`);
    d.db.prepare(`INSERT INTO admissions (mint, ip_h, at, outcome, pool, note) VALUES (?,?,?,?,?,?)`).run('wallet', h, iso, 'wallet_lookup_failed', null, 'credit fence');
    return { code: 503, body: { error: 'credit_fence', message: 'The interactive credit budget for today is spent, so the balances cannot be read right now. Nothing was admitted.' } };
  }
  d.db.prepare(`INSERT OR IGNORE INTO seen_wallets (wallet, first_seen_at) VALUES (?,?)`).run(wallet, iso);
  if (!r.ok) d.db.prepare(`INSERT INTO admissions (mint, ip_h, at, outcome, pool, note) VALUES (?,?,?,?,?,?)`).run('wallet', h, iso, 'wallet_lookup_failed', null, `HTTP ${r.status}`);
  if (!r.ok) return { code: 502, body: { error: 'coingecko', message: `CoinGecko answered HTTP ${r.status} for this wallet (the call is stored: ${r.id}). Nothing was admitted.`, call_id: r.id } };

  const attrs = ((r.body as Json)?.data?.attributes ?? {}) as Json;
  const rows = (attrs.balances ?? []) as Json[];
  const watched = new Set<string>();
  const holdings: Holding[] = rows.map((b, index) => {
    const mint = String(b.address ?? '');
    const onRecord = !!mint && (d.isWatched(mint) || !!d.db.prepare(`SELECT 1 FROM filing_keys WHERE key=?`).get(`OPEN-0|${mint}`));
    if (onRecord) watched.add(mint);
    const value = b.value_usd == null ? null : String(b.value_usd);
    const base: Holding = { mint, symbol: b.symbol ?? null, name: b.name ?? null, token_type: String(b.token_type ?? ''), balance: String(b.balance ?? ''), value_usd: value, reserve_usd: b.total_reserve_in_usd == null ? null : String(b.total_reserve_in_usd), index, status: 'no_value', pool: null, note: null, receipt: null };
    if (base.token_type === 'native') return { ...base, status: 'native', note: 'Native SOL is never admitted.' };
    if (onRecord) return { ...base, status: 'on_record', pool: d.poolForMint(mint) };
    if (value == null || Number(value) <= 0) return { ...base, status: 'no_value', note: 'CoinGecko returns no price for this token, so there is no pool to put on the record.' };
    return { ...base, status: 'not_indexed' };
  });

  // admission: the wallet's top-N unwatched holdings whose top pool sits in the pre-registered reserve band (majors never)
  const slotsUsed = (d.db.prepare(`SELECT COUNT(*) n FROM tokens WHERE tracked=1`).get() as { n: number }).n;
  const walletAdmitted = (d.db.prepare(`SELECT COUNT(*) n FROM admissions WHERE outcome='admitted' AND note LIKE '%via wallet%'`).get() as { n: number }).n;
  let budget = Math.min(d.perWallet ?? 3, Math.max(0, (d.walletSlots ?? 15) - walletAdmitted), Math.max(0, d.cfg.user_slots - slotsUsed));
  const cands = holdings
    .filter((x) => x.status === 'not_indexed')
    .sort((a, b) => Number(b.value_usd) - Number(a.value_usd));
  for (const c of cands) {
    const res = c.reserve_usd == null ? null : Number(c.reserve_usd);
    if (res == null || res < d.band.min || res > d.band.max) {
      c.status = 'out_of_band';
      c.note = res == null ? 'CoinGecko lists no pool reserve for this token.' : `Its pool reserve is outside the band the clerk watches (${fmt(d.band.min)}–${fmt(d.band.max)}); majors and stablecoins are never admitted.`;
      continue;
    }
    if (budget <= 0) {
      c.status = walletAdmitted >= (d.walletSlots ?? 15) || slotsUsed >= d.cfg.user_slots ? 'slots_full' : 'limit';
      c.note = c.status === 'slots_full' ? 'The watch list has no free slot for wallet admissions right now.' : 'Only the three largest in-band holdings are admitted per connect.';
      continue;
    }
    budget--; // every attempt spends a credit, so the cap counts attempts, not successes (a wallet of 50 pool-less tokens must not cost 50 credits)
    const out = await admit(d, c.mint, `wallet:${ip}`, { via: 'wallet', band: d.band });
    const body = out.body as Json;
    if (body.status === 'admitted' || body.status === 'already_on_record') {
      c.status = body.status === 'admitted' ? 'admitted_now' : 'on_record';
      c.pool = body.pool ?? d.poolForMint(c.mint);
      c.note = body.status === 'admitted' ? 'Admitted by this connect; the clerk files its numbered opening statement within a minute.' : null;
    } else if (body.status === 'preview') {
      c.status = 'preview';
      c.note = body.reason_text ?? 'Not on the record.';
    } else {
      c.status = 'error';
      c.note = body.message ?? 'Not admitted.';
    }
  }
  for (const x of holdings) if (x.status === 'not_indexed') {
    x.status = 'out_of_band';
    x.note = 'CoinGecko lists no usable pool for this token.';
  }
  for (const x of holdings) if (x.status === 'on_record' || x.status === 'admitted_now') x.receipt = makeReceipt(d, wallet, x, r.id, iso);

  const counts: Record<string, number> = {};
  for (const x of holdings) counts[x.status] = (counts[x.status] ?? 0) + 1;
  const n = holdings.length - (counts.native ?? 0); // native SOL is never a candidate and is not listed, so it is not counted either
  const rec = (counts.on_record ?? 0) + (counts.admitted_now ?? 0);
  const bits = [`${rec} of your ${n} token${n === 1 ? '' : 's'} ${rec === 1 ? 'is' : 'are'} on the record`];
  if (counts.admitted_now) bits.push(`${counts.admitted_now} admitted now`);
  const nopool = (counts.no_value ?? 0) + (counts.out_of_band ?? 0);
  if (nopool) bits.push(`${nopool} ${nopool === 1 ? 'has' : 'have'} no price or ${nopool === 1 ? 'sits' : 'sit'} outside the band the clerk watches`);
  const other = (counts.slots_full ?? 0) + (counts.limit ?? 0) + (counts.preview ?? 0) + (counts.error ?? 0);
  if (other) bits.push(`${other} could not be admitted`);
  const view: WalletView = {
    wallet, call_id: r.id, at: iso, indexed_at: attrs.networks?.[0]?.last_updated_at ?? null, total_value_usd: attrs.total_value_usd == null ? null : String(attrs.total_value_usd),
    n_tokens: n, counts, summary: bits.join('; '), holdings,
  };
  d.db.prepare(`INSERT INTO wallet_views (wallet, call_id, at, ip_h, indexed_at, result_json) VALUES (?,?,?,?,?,?)`).run(wallet, r.id, iso, h, view.indexed_at, JSON.stringify(view));
  d.log(`MY ${wallet.slice(0, 6)} ${view.summary} (call ${r.id})`);
  return { code: 200, body: { status: 'ok', cached: false, view } };
}

const fmt = (n: number) => '$' + n.toLocaleString('en-US');

// ---------- optional "count me" (signMessage; no transaction, no fee) ----------
export const countMessage = (wallet: string, nonce: string) => `Docket: count wallet ${wallet} as an outside user. nonce ${nonce}. This is a message, not a transaction: no fee, no funds move.`;

const NONCE_TTL_S = 600;
export function issueNonce(d: Pick<CtlDeps, 'db' | 'now'>, wallet: string): AdmitReply {
  if (!BASE58.test(wallet)) return { code: 400, body: { error: 'invalid_wallet' } };
  const nowMs = (d.now ?? (() => new Date()))().getTime();
  // only a wallet that was looked up (a rate-limited, credit-costing click) can be counted: /nonce cannot be used to fill the table with arbitrary strings
  if (!d.db.prepare(`SELECT 1 FROM wallet_views WHERE wallet=? LIMIT 1`).get(wallet)) return { code: 400, body: { error: 'look_up_first', message: 'Look this address up first, then ask to be counted.' } };
  const cur = d.db.prepare(`SELECT nonce FROM seen_wallets WHERE wallet=?`).get(wallet) as { nonce: string | null } | undefined;
  let nonce = cur?.nonce ?? null;
  const fresh = nonce && nowMs - parseInt(nonce.split('-')[0]!, 36) * 1000 < NONCE_TTL_S * 1000;
  if (!fresh) {
    nonce = `${Math.floor(nowMs / 1000).toString(36)}-${randomBytes(12).toString('hex')}`; // a pending, unexpired nonce is kept, so a third party cannot overwrite it
    d.db.prepare(`INSERT INTO seen_wallets (wallet, first_seen_at, nonce, sig_verified) VALUES (?,?,?,0) ON CONFLICT(wallet) DO UPDATE SET nonce=excluded.nonce`).run(wallet, new Date(nowMs).toISOString(), nonce);
  }
  return { code: 200, body: { wallet, nonce, expires_in_s: NONCE_TTL_S, message: countMessage(wallet, nonce!) } };
}

export function countMe(d: Pick<CtlDeps, 'db' | 'now' | 'log'>, wallet: string, signatureB64: string): AdmitReply {
  const row = d.db.prepare(`SELECT nonce, sig_verified FROM seen_wallets WHERE wallet=?`).get(wallet) as { nonce: string | null; sig_verified: number | null } | undefined;
  if (!row?.nonce) return { code: 400, body: { error: 'no_nonce', message: 'Ask for a message to sign first.' } };
  if ((d.now ?? (() => new Date()))().getTime() - parseInt(row.nonce.split('-')[0]!, 36) * 1000 > NONCE_TTL_S * 1000) return { code: 400, body: { error: 'nonce_expired', message: 'That message expired. Ask for a new one.' } };
  const sig = Buffer.from(signatureB64, 'base64');
  const ok = verifyWalletSignature(wallet, Buffer.from(countMessage(wallet, row.nonce), 'utf8'), sig);
  if (!ok) return { code: 400, body: { error: 'bad_signature', message: 'The signature does not verify for this address and message. Nothing was recorded.' } };
  const iso = (d.now ?? (() => new Date()))().toISOString();
  d.db.prepare(`UPDATE seen_wallets SET signed_at=?, signature=?, sig_verified=1, nonce=NULL WHERE wallet=?`).run(iso, signatureB64, wallet);
  d.log(`COUNT-ME ${wallet.slice(0, 6)} signature verified`);
  return { code: 200, body: { status: 'counted', wallet, signed_at: iso } };
}

export function countStats(db: CtlDeps['db']): { counted: number; seen: number } {
  const c = db.prepare(`SELECT COUNT(*) n FROM seen_wallets WHERE sig_verified=1`).get() as { n: number };
  const s = db.prepare(`SELECT COUNT(*) n FROM seen_wallets`).get() as { n: number };
  return { counted: c.n, seen: s.n };
}
