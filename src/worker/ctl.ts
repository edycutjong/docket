// Worker control socket — the ONE interactive write path. The web server (read-only) proxies `POST /admit` here over a
// unix socket (data/worker.sock, mode 0600), so the worker stays the only SQLite writer and every CoinGecko call still
// passes cg.fetch() and its credit fence. Admission is an explicit POST: GETs, feeds and link unfurlers never reach it.
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { Cg, CallResult } from '../lib/cg.js';
import type { DB } from '../lib/db.js';
import { format } from './format.js';
import { countMe, issueNonce, myDocket, type WalletDeps } from './mydocket.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface AdmissionCfg {
  paste_reserve_max_usd: number;
  user_slots: number;
  per_ip_per_hour: number;
  global_per_day: number;
  /** DEX ids whose pools publish liquidity_events on CoinGecko (the universe's pre-registered `dexes`); a pool elsewhere can never be filed on */
  dexes?: string[];
}
export interface CtlDeps {
  db: DB;
  /** interactive-scoped CoinGecko client (cap = daily cap incl. the ring-fenced share) */
  cg: Pick<Cg, 'tokenPools'>;
  cfg: AdmissionCfg;
  isWatched: (mint: string) => boolean;
  addPool: (pool: string, mint: string, symbol: string) => void;
  log: (m: string) => void;
  now?: () => Date;
  /** "my docket" dependencies (P1d); absent in older tests */
  wallet?: WalletDeps;
}

export interface Figure {
  label: string;
  formatted: string;
  call_id: string;
  pointer: string;
}
export interface AdmitReply {
  code: number;
  body: Json;
}

const ipHash = (ip: string) => createHash('sha256').update(`docket-ip:${ip}`).digest('hex').slice(0, 16);
const previewCache = new Map<string, { at: number; reply: AdmitReply }>();

function pick(data: Json[], mint: string, dexes?: string[]): { row: Json; idx: number } | null {
  let best: { row: Json; idx: number; res: number } | null = null;
  data.forEach((row, idx) => {
    if (dexes?.length && !dexes.includes(String(row.relationships?.dex?.data?.id ?? ''))) return;
    const base = String(row.relationships?.base_token?.data?.id ?? '').replace(/^solana_/, '');
    if (base !== mint) return; // the token must be the BASE side of the pool, like every pool in the universe
    const res = Number(row.attributes?.reserve_in_usd ?? 0);
    if (!best || res > best.res) best = { row, idx, res };
  });
  return best ? { row: (best as { row: Json }).row, idx: (best as { idx: number }).idx } : null;
}

function figures(r: CallResult, idx: number, row: Json): Figure[] {
  const out: Figure[] = [];
  const add = (label: string, ptr: string, fmt: Parameters<typeof format>[0], raw: unknown) => {
    if (raw === null || raw === undefined) return;
    out.push({ label, formatted: format(fmt, String(raw)), call_id: r.id, pointer: `/data/${idx}/${ptr}` });
  };
  add('pool reserve', 'attributes/reserve_in_usd', 'usd', row.attributes?.reserve_in_usd);
  add('24 h volume', 'attributes/volume_usd/h24', 'usd', row.attributes?.volume_usd?.h24);
  add('fully diluted value', 'attributes/fdv_usd', 'usd', row.attributes?.fdv_usd);
  return out;
}

export async function admit(d: CtlDeps, mint: string, ip: string, opts: { via?: 'paste' | 'wallet'; band?: { min: number; max: number } } = {}): Promise<AdmitReply> {
  const now = (d.now ?? (() => new Date()))();
  const iso = now.toISOString();
  const via = opts.via === 'wallet' ? ' via wallet' : '';
  const rec = (outcome: string, pool: string | null, note: string | null) =>
    d.db.prepare(`INSERT INTO admissions (mint, ip_h, at, outcome, pool, note) VALUES (?,?,?,?,?,?)`).run(mint, ipHash(ip), iso, outcome, pool, `${note ?? ''}${via}`.trim() || null);

  if (d.isWatched(mint) || d.db.prepare(`SELECT 1 FROM filing_keys WHERE key=?`).get(`OPEN-0|${mint}`)) return { code: 200, body: { status: 'already_on_record', mint } };

  // limits (spec feature 8): per IP per hour, global per day — counted from the admissions log, so a restart cannot reset them
  const h = ipHash(ip);
  const perIp = (d.db.prepare(`SELECT COUNT(*) n FROM admissions WHERE ip_h=? AND at >= ? AND outcome NOT IN ('rate_limited')`).get(h, new Date(now.getTime() - 3600_000).toISOString()) as { n: number }).n;
  if (opts.via !== 'wallet' && perIp >= d.cfg.per_ip_per_hour) {
    rec('rate_limited', null, 'per-ip');
    return { code: 429, body: { error: 'rate_limited', message: `Admission is limited to ${d.cfg.per_ip_per_hour} per hour per visitor. Nothing was spent; try again later.` } };
  }
  const perDay = (d.db.prepare(`SELECT COUNT(*) n FROM admissions WHERE at >= ? AND outcome IN ('admitted','preview','no_pool') AND COALESCE(note,'') NOT LIKE '%via wallet%'`).get(new Date(now.getTime() - 86400_000).toISOString()) as { n: number }).n;
  if (opts.via !== 'wallet' && perDay >= d.cfg.global_per_day) {
    rec('rate_limited', null, 'global');
    return { code: 429, body: { error: 'rate_limited', message: `The daily admission budget (${d.cfg.global_per_day}) is spent. Nothing was spent; it resets at 00:00 UTC.` } };
  }

  const cached = previewCache.get(mint);
  if (cached && Date.now() - cached.at < 60_000) return cached.reply;

  let r: CallResult;
  try {
    r = await d.cg.tokenPools(mint);
  } catch (e) {
    d.log(`ADMIT ${mint.slice(0, 6)} cg error ${(e as Error).message}`);
    return { code: 503, body: { error: 'credit_fence', message: 'The interactive credit budget for today is spent, so nothing can be looked up right now. Nothing was admitted.' } };
  }
  if (!r.ok) {
    rec('cg_error', null, `HTTP ${r.status}`);
    return { code: 502, body: { error: 'coingecko', message: `CoinGecko answered HTTP ${r.status} for this mint (the call is stored: ${r.id}). Nothing was admitted.` } };
  }
  const data = ((r.body as Json).data ?? []) as Json[];
  const top = pick(data, mint, d.cfg.dexes);
  if (!top && d.cfg.dexes?.length && pick(data, mint)) {
    // the token has pools, but none on a DEX whose liquidity events CoinGecko publishes (found live 2026-12-12: an Orca pool admitted by a
    // wallet lookup answered HTTP 400 every cycle and put the whole ledger in DEGRADED) — never admitted, said plainly
    const other = pick(data, mint)!;
    const od = String(other.row.relationships?.dex?.data?.id ?? 'another DEX');
    rec('no_supported_dex', String(other.row.attributes?.address ?? ''), `top pool on ${od}`);
    const reply: AdmitReply = { code: 200, body: { status: 'preview', reason: 'dex_unsupported', title: String(other.row.attributes?.name ?? mint), pool: String(other.row.attributes?.address ?? ''), dex: od, figures: figures(r, other.idx, other.row), source_call: r.id,
      reason_text: `Not on the record. Its pool is on ${od}, and CoinGecko publishes no liquidity events for that DEX, so there is nothing the clerk could file. The clerk watches pools on ${d.cfg.dexes.join(', ')}.` } };
    previewCache.set(mint, { at: Date.now(), reply });
    return reply;
  }
  if (!top) {
    rec('no_pool', null, `${data.length} pools, none with this token as base`);
    return { code: 404, body: { error: 'no_pool', message: 'CoinGecko lists no Solana pool with this token on the base side, so there is nothing to put on the record.', call_id: r.id } };
  }
  const a = top.row.attributes ?? {};
  const pool = String(a.address);
  const reserve = Number(a.reserve_in_usd ?? 0);
  const figs = figures(r, top.idx, top.row);
  const title = String(a.name ?? mint);
  const dex = String(top.row.relationships?.dex?.data?.id ?? '') || null;
  const slotsUsed = (d.db.prepare(`SELECT COUNT(*) n FROM tokens WHERE tracked=1`).get() as { n: number }).n;

  const preview = (reason: 'major_pool' | 'slots_full' | 'out_of_band'): AdmitReply => {
    rec('preview', pool, reason);
    const reply: AdmitReply = {
      code: 200,
      body: {
        status: 'preview', reason, title, pool, dex, figures: figs, source_call: r.id,
        reason_text: reason === 'major_pool'
          ? `Major pool — not on the record. Its reserve is above the $${d.cfg.paste_reserve_max_usd.toLocaleString('en-US')} admission cap for pasted tokens, so it is not admitted.`
          : reason === 'out_of_band'
            ? `Not on the record. The pool the clerk would watch for this token has a reserve of ${format('usd', String(reserve))}, outside the band wallet admissions use (${format('usd', String(opts.band?.min ?? 0))}–${format('usd', String(opts.band?.max ?? 0))}); paste the mint to admit it by choice.`
            : `Watch list full — not on the record. All ${d.cfg.user_slots} slots for admitted tokens are in use.`,
      },
    };
    previewCache.set(mint, { at: Date.now(), reply });
    return reply;
  };
  if (opts.via === 'wallet' && opts.band && (reserve < opts.band.min || reserve > opts.band.max)) return preview('out_of_band');
  if (reserve > d.cfg.paste_reserve_max_usd) return preview('major_pool');
  if (slotsUsed >= d.cfg.user_slots) return preview('slots_full');

  d.db.prepare(`INSERT INTO tokens (mint, symbol, name, pool, first_seen_at, tracked) VALUES (?,?,?,?,?,1) ON CONFLICT(mint) DO UPDATE SET pool=excluded.pool, tracked=1`).run(mint, title.split(' / ')[0] ?? null, title, pool, iso);
  rec('admitted', pool, `reserve ${reserve}`);
  d.addPool(pool, mint, title.split(' / ')[0] ?? mint.slice(0, 4));
  d.log(`ADMIT ${mint.slice(0, 6)} pool ${pool.slice(0, 6)} reserve $${Math.round(reserve)} (call ${r.id})`);
  return { code: 200, body: { status: 'admitted', mint, pool, dex, title, figures: figs, source_call: r.id } };
}

export function startCtl(socketPath: string, d: CtlDeps): Server {
  if (existsSync(socketPath)) unlinkSync(socketPath);
  const srv = createServer((req, res) => {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST' || !['/admit', '/my', '/nonce', '/count'].includes(req.url ?? '')) return send(404, { error: 'not_found' });
    const route = req.url as string;
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 4096) req.destroy();
    });
    req.on('end', async () => {
      try {
        const j = JSON.parse(raw) as { mint?: string; wallet?: string; ip?: string; signature?: string };
        let out: AdmitReply;
        if (route === '/admit') {
          if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(j.mint ?? '')) return send(400, { error: 'invalid_mint' });
          out = await admit(d, j.mint!, String(j.ip ?? 'unknown'));
        } else {
          if (!d.wallet) return send(503, { error: 'unavailable' });
          if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(j.wallet ?? '')) return send(400, { error: 'invalid_wallet', message: 'That is not a Solana address (base58, 32–44 characters).' });
          out = route === '/my' ? await myDocket(d.wallet, j.wallet!, String(j.ip ?? 'unknown')) : route === '/nonce' ? issueNonce(d, j.wallet!) : countMe(d, j.wallet!, String(j.signature ?? ''));
        }
        send(out.code, out.body);
      } catch (e) {
        d.log(`CTL error ${(e as Error).message}`);
        send(500, { error: 'internal', message: 'The worker could not process that request. Nothing was admitted.' });
      }
    });
  });
  srv.listen(socketPath, () => {
    try {
      chmodSync(socketPath, 0o600);
    } catch {
      /* best effort */
    }
  });
  return srv;
}
