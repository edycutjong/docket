// cg.fetch — the ONLY door to CoinGecko. Every call goes through the official SDK
// (@coingecko/coingecko-typescript), its raw body is stored gzip'd with its sha256 in
// `calls`, and its credits are counted locally per family. Docket's own count is what the
// kill rule and the daily cap use — the account-wide /key reading is context only,
// because the key is shared with three other entries.
import Coingecko, { APIError } from '@coingecko/coingecko-typescript';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import type { DB } from './db.js';
import { ulid } from './ids.js';

export type Family =
  | 'key'
  | 'dexes'
  | 'megafilter'
  | 'pools_multi'
  | 'pool'
  | 'liquidity_events'
  | 'token_info'
  | 'top_holders'
  | 'token_pools'
  | 'wallet_balances'
  | 'wallet_trades'
  | 'wallet_transfers'
  | 'pool_trades';

/** Credits per call by family. Calibrated in the P1a spike (docs/SPIKE.md, item b/k). */
export const CREDITS: Record<Family, number> = {
  key: 1, // measured ≈1.08/call (evidence/spike/credits.json) — /key is billed
  dexes: 1,
  megafilter: 1,
  pools_multi: 1,
  pool: 1,
  liquidity_events: 1,
  token_info: 1,
  top_holders: 1,
  token_pools: 1,
  wallet_balances: 1,
  wallet_trades: 1,
  wallet_transfers: 1,
  pool_trades: 1,
};

export interface CallResult<T = unknown> {
  id: string;
  family: Family;
  path: string;
  params: Record<string, string>;
  status: number;
  ok: boolean;
  body: T;
  rawText: string;
  /** selected response headers (cache-control, age, date, x-ratelimit-*) — not persisted */
  headers: Record<string, string>;
  sha256: string;
  latencyMs: number;
  fetchedAt: string;
  credits: number;
}

export class CreditCapError extends Error {}

export interface CgOptions {
  apiKey: string;
  db?: DB;
  /** Hard cap on Docket's own credits per UTC day (worker: 23_000). */
  dailyCap?: number;
  /** Docket's own monthly sub-cap of the shared key (complexity.md: 160_000). */
  monthlyCap?: number;
  /** Minimum spacing between calls in ms (shared 500 rpm key → Docket keeps ≤ 120 rpm). */
  minGapMs?: number;
  /** Called after each call (for evidence dumps). */
  onCall?: (r: CallResult) => void;
}

// The SDK's APIPromise exposes .asResponse(); we only need that surface.
type RawPromise = { asResponse(): Promise<Response> };

export class Cg {
  readonly client: Coingecko;
  private db?: DB;
  private dailyCap: number;
  private monthlyCap: number;
  private minGapMs: number;
  private last = 0;
  /** no call starts before this instant (set by 429 / 5xx backoff) */
  private blockedUntil = 0;
  /** when the next call may start (spacing + backoff) — for tests and the heartbeat */
  get nextSlotAt(): number {
    return Math.max(this.last + this.minGapMs, this.blockedUntil);
  }
  private consecutiveFails = 0;
  private onCall?: (r: CallResult) => void;
  /** in-process counters (also persisted per call in `calls.credits`) */
  readonly counts: Record<string, { calls: number; credits: number }> = {};

  constructor(o: CgOptions) {
    // maxRetries 0: a silent SDK retry would burn credits our counter never saw.
    this.client = new Coingecko({ proAPIKey: o.apiKey, environment: 'pro', maxRetries: 0, timeout: 20_000 });
    this.db = o.db;
    this.dailyCap = o.dailyCap ?? 23_000;
    this.monthlyCap = o.monthlyCap ?? 160_000;
    this.minGapMs = o.minGapMs ?? 500;
    this.onCall = o.onCall;
  }

  /**
   * A view of this client for interactive callers (web admissions): same spacing, backoff and ledger, but the daily cap is
   * the FULL cap — i.e. it may use the ring-fenced share the worker's own cap leaves free (a2a r03 P1-1).
   */
  interactive(fullCap: number): Cg {
    return new Proxy(this, { get: (t, p, r) => (p === 'dailyCap' ? fullCap : Reflect.get(t, p, r)) });
  }

  /** Docket's own credits spent since 00:00 UTC (from the ledger, so restarts don't reset it). */
  creditsToday(now = new Date()): number {
    return this.creditsSince(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
  }

  /** Docket's own credits spent since the 1st of this UTC month. */
  creditsThisMonth(now = new Date()): number {
    return this.creditsSince(`${now.toISOString().slice(0, 7)}-01T00:00:00.000Z`);
  }

  private creditsSince(iso: string): number {
    if (!this.db) return Object.values(this.counts).reduce((a, c) => a + c.credits, 0);
    const row = this.db
      .prepare(`SELECT COALESCE(SUM(credits),0) AS n FROM calls WHERE source='coingecko' AND fetched_at >= ?`)
      .get(iso) as { n: number };
    return row.n;
  }

  async call<T = unknown>(family: Family, run: (c: Coingecko) => RawPromise, intendedPath?: string): Promise<CallResult<T>> {
    const credits = CREDITS[family];
    if (credits > 0 && this.creditsToday() + credits > this.dailyCap) {
      throw new CreditCapError(`daily credit cap ${this.dailyCap} reached (family ${family})`);
    }
    if (credits > 0 && this.creditsThisMonth() + credits > this.monthlyCap) {
      throw new CreditCapError(`monthly sub-cap ${this.monthlyCap} reached (family ${family})`);
    }
    // a2a r03: reserve the next slot BEFORE awaiting, so two concurrent callers (the loop and the filer) cannot both read
    // the same `last` and fire together; after a 429/5xx every caller also waits out the backoff (shared key, 4 entries)
    const slot = Math.max(Date.now(), this.last + this.minGapMs, this.blockedUntil);
    this.last = slot;
    const wait = slot - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));

    const t0 = performance.now();
    let status: number;
    let rawText: string;
    let url: URL | undefined;
    const headers: Record<string, string> = {};
    try {
      const res = await run(this.client).asResponse();
      status = res.status;
      url = new URL(res.url);
      rawText = await res.text();
      res.headers.forEach((v, k) => {
        if (/^(cache-control|age|date|etag|expires|last-modified|retry-after|x-ratelimit|cf-cache-status|x-cache)/i.test(k)) headers[k] = v;
      });
    } catch (e) {
      if (e instanceof APIError && typeof e.status === 'number') {
        status = e.status;
        rawText = JSON.stringify(e.error ?? { message: e.message });
        const ra = (e as unknown as { headers?: { get?(k: string): string | null } }).headers?.get?.('retry-after');
        if (ra) headers['retry-after'] = ra;
      } else {
        throw e;
      }
    }
    const latencyMs = Math.round(performance.now() - t0);
    // a2a r03 (P1-1): back off on 429 / 5xx — Retry-After if given, else 2 s doubling to 60 s; reset on success. Never retried
    // here (maxRetries 0): the caller's next scheduled call simply waits, so a shared-key 429 cannot become a retry storm.
    if (status === 429 || status >= 500) {
      this.consecutiveFails++;
      const raS = Number(headers['retry-after']);
      const ms = Number.isFinite(raS) && raS > 0 ? Math.min(raS * 1000, 120_000) : Math.min(60_000, 2000 * 2 ** (this.consecutiveFails - 1));
      this.blockedUntil = Math.max(this.blockedUntil, Date.now() + ms);
    } else if (status >= 200 && status < 300) this.consecutiveFails = 0;
    const fetchedAt = new Date().toISOString();
    const path = url ? url.pathname.replace(/^\/api\/v3/, '') : (intendedPath ?? `(no response url: ${family})`);
    const params: Record<string, string> = {};
    if (url) for (const [k, v] of url.searchParams) if (!/key/i.test(k)) params[k] = v;
    const sha256 = createHash('sha256').update(rawText).digest('hex');
    let body: unknown;
    try {
      body = JSON.parse(rawText);
    } catch {
      body = rawText;
    }
    // A failed call is still stored (evidence of what the API said) but counts credits only on 2xx.
    const spent = status >= 200 && status < 300 ? credits : 0;
    const id = `c_${ulid()}`;
    this.db
      ?.prepare(
        `INSERT INTO calls (id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_gz,body_sha256)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(id, path, JSON.stringify(params), 'coingecko', family, spent, status, fetchedAt, latencyMs, gzipSync(rawText), sha256);
    const c = (this.counts[family] ??= { calls: 0, credits: 0 });
    c.calls++;
    c.credits += spent;
    const r: CallResult<T> = { id, family, path, params, status, ok: status >= 200 && status < 300, body: body as T, rawText, headers, sha256, latencyMs, fetchedAt, credits: spent };
    this.onCall?.(r);
    return r;
  }

  // ---- the families Docket uses (typed thin wrappers; every one is an SDK method) ----
  key() {
    return this.call('key', (c) => c.key.get());
  }
  megafilter(params: Parameters<Coingecko['onchain']['pools']['megafilter']['get']>[0]) {
    return this.call('megafilter', (c) => c.onchain.pools.megafilter.get(params));
  }
  poolsMulti(addresses: string[], params: Record<string, unknown> = {}) {
    return this.call('pools_multi', (c) =>
      c.onchain.networks.pools.multi.getAddresses(addresses.join(','), { network: 'solana', ...params } as never),
    );
  }
  liquidityEvents(pool: string, params: { cursor?: string; kind?: 'add' | 'remove'; per_page?: number; volume_in_usd_greater_than?: number } = {}) {
    return this.call('liquidity_events', (c) => c.onchain.networks.pools.liquidityEvents.get(pool, { network: 'solana', ...params }), `/onchain/networks/solana/pools/${pool}/liquidity_events`);
  }
  tokenInfo(mint: string) {
    return this.call('token_info', (c) => c.onchain.networks.tokens.info.get(mint, { network: 'solana' }), `/onchain/networks/solana/tokens/${mint}/info`);
  }
  topHolders(mint: string, params: Record<string, unknown> = {}) {
    return this.call('top_holders', (c) => c.onchain.networks.tokens.topHolders.get(mint, { network: 'solana', ...params } as never));
  }
  tokenPools(mint: string, params: Record<string, unknown> = {}) {
    return this.call('token_pools', (c) => c.onchain.networks.tokens.pools.get(mint, { network: 'solana', ...params } as never));
  }
  poolTrades(pool: string, params: { per_page?: number; trade_volume_in_usd_greater_than?: number; token?: string } = {}) {
    return this.call('pool_trades', (c) => c.onchain.networks.pools.trades.get(pool, { network: 'solana', ...params } as never), `/onchain/networks/solana/pools/${pool}/trades`);
  }
  dexes(page = 1) {
    return this.call('dexes', (c) => c.onchain.networks.dexes.get('solana', { page }), '/onchain/networks/solana/dexes');
  }
  /** Trades of one wallet (Investigator follow-up). `from`/`to` are set by the caller from the trigger, never by the model. */
  walletTrades(address: string, params: { token?: string; from?: string; to?: string; per_page?: number } = {}) {
    return this.call('wallet_trades', (c) => c.onchain.networks.wallets.trades.get(address, { network: 'solana', ...params } as never), `/onchain/networks/solana/wallets/${address}/trades`);
  }
  walletTransfers(address: string, params: { token?: string; direction?: 'in' | 'out'; from?: string; to?: string; per_page?: number } = {}) {
    return this.call('wallet_transfers', (c) => c.onchain.networks.wallets.transfers.get(address, { network: 'solana', ...params } as never), `/onchain/networks/solana/wallets/${address}/transfers`);
  }
  walletBalances(wallet: string, params: Record<string, unknown> = {}) {
    return this.call('wallet_balances', (c) => c.onchain.wallets.balances.get(wallet, params as never));
  }
}

export function loadApiKey(): string {
  const k = process.env.COINGECKO_API_KEY ?? process.env.COINGECKO_PRO_API_KEY;
  if (!k) throw new Error('COINGECKO_API_KEY not set (load ~/.config/coingecko/coingecko.env)');
  return k;
}
