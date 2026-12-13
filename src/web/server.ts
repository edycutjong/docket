// Docket web — read-only server over the ledger. Run: `PORT=3103 npx tsx src/web/server.ts`.
// The worker is the ONLY SQLite writer; the one interactive write (admit) is proxied to the worker over a unix socket,
// so every CoinGecko call still passes cg.fetch() and its credit fence.
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { DB } from '../lib/db.js';
import { LiveAudit } from '../lib/audit.js';
import {
  ATTRIBUTION, anchorState, paragraphs, filingView, integrationsView, investigatorNote, ledgerStats, listFilings, openRo, rawCall, readAuditFile, tokenSheet, verifyBundle,
  withheldCounts, withheldList, chainLevel, latestWalletView, walletMints, type FilingRow,
} from './data.js';
import { callPage, filingPage, integrationsPage, ledgerPage, tokenPage, verifyPage, withheldPage, type Ctx } from './pages.js';
import { currentOrigin, esc, notFound, setOrigin, shortMint } from './html.js';
import { myPage, receiptPage } from './mypages.js';
import { judgePage } from './judge.js';
import { loadTryBundle, tryClerk, type TryBundle } from './clerk-try.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface AppOpts {
  db: DB;
  forms: Json;
  universe: Json;
  publicDir?: string;
  workerSocket?: string;
  anchorWallet?: string | null;
  trustProxy?: boolean;
  now?: () => Date;
  /** disable the background auditor (tests) */
  noAudit?: boolean;
  origin?: string;
}

const MIME: Record<string, string> = { '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8', '.ico': 'image/x-icon', '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4' };
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const FILING_NO = /^DKT-\d{4}-\d{6}$/;
const CALL_ID = /^c_[0-9A-Z]{26}$/;

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  // the in-browser verifier reads the anchor transaction straight from a public Solana RPC (never via our server)
  "connect-src 'self' https://solana-rpc.publicnode.com https://api.mainnet-beta.solana.com",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

export function createApp(o: AppOpts): { server: Server; ctx: Ctx; audit: LiveAudit; stop: () => void } {
  const live = new LiveAudit(o.db);
  const now = o.now ?? (() => new Date());
  const ctx: Ctx = {
    db: o.db,
    forms: o.forms,
    coreUniverse: (o.universe.pools ?? []).length,
    audit: null,
    anchorWallet: o.anchorWallet ?? null,
    now,
    band: o.universe?.megafilter ? { min: Number(o.universe.megafilter.reserve_in_usd_min), max: Number(o.universe.megafilter.reserve_in_usd_max) } : undefined,
  };
  const refreshAudit = () => {
    try {
      const t = live.step();
      ctx.audit = { unbound: t.unbound, filings: t.filings, problems: t.problems.length };
    } catch (e) {
      console.error('audit step failed', e);
    }
  };
  ctx.audit = readAuditFile();
  let timer: NodeJS.Timeout | undefined;
  if (!o.noAudit) {
    setTimeout(refreshAudit, 50).unref();
    timer = setInterval(refreshAudit, 60_000);
    timer.unref();
  }
  const publicDir = resolve(o.publicDir ?? 'web/public');
  const buckets = new Map<string, { n: number; reset: number }>();
  const limited = (ip: string, limit = 240) => {
    const t = Date.now();
    const b = buckets.get(ip);
    if (!b || b.reset < t) {
      buckets.set(ip, { n: 1, reset: t + 60_000 });
      return false;
    }
    return ++b.n > limit;
  };
  setInterval(() => {
    const t = Date.now();
    for (const [k, v] of buckets) if (v.reset < t) buckets.delete(k);
  }, 120_000).unref();

  const clientIp = (req: IncomingMessage) => {
    if (o.trustProxy) {
      const x = String(req.headers['x-forwarded-for'] ?? '').split(',')[0]?.trim();
      if (x) return x;
    }
    return req.socket.remoteAddress ?? 'unknown';
  };

  function send(res: ServerResponse, status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}) {
    const head: Record<string, string | number> = {
      'content-type': type,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'content-security-policy': CSP,
      'x-frame-options': 'DENY',
      ...extra,
    };
    // pages and JSON are compressed when the client accepts it (the /about page is ~65 KB of inline CSS + markup)
    if (typeof body === 'string' && body.length > 1024 && /^(text\/|application\/json)/.test(type) && /\bgzip\b/.test(String(res.req?.headers['accept-encoding'] ?? ''))) {
      const z = gzipSync(body);
      res.writeHead(status, { ...head, 'content-encoding': 'gzip', vary: 'accept-encoding', 'content-length': z.length });
      return res.end(z);
    }
    res.writeHead(status, head);
    res.end(body);
  }
  const html = (res: ServerResponse, body: string, status = 200) => send(res, status, 'text/html; charset=utf-8', body, { 'cache-control': 'no-cache' });
  const json = (res: ServerResponse, data: unknown, status = 200, extra: Record<string, string> = {}) =>
    send(res, status, 'application/json; charset=utf-8', JSON.stringify({ ...(data as object), attribution: ATTRIBUTION }, null, 2), { 'cache-control': 'no-cache', 'access-control-allow-origin': '*', ...extra });

  function serveStatic(res: ServerResponse, rel: string) {
    return serveUnder(res, publicDir, rel);
  }
  // /about: the judge-facing landing page, served by this same app (not a second service). Its figures come from the
  // committed docs/ and evidence/ files, so only those two trees are exposed, read-only, by extension allowlist.
  const buildRoot = resolve(publicDir, '..', '..');
  const docsDir = join(buildRoot, 'docs');
  const evidenceDir = join(buildRoot, 'evidence');
  const ABOUT_MEDIA = new Set(['.png', '.gif', '.svg', '.webp', '.mp4']);
  const ABOUT_EVIDENCE = /^(verify|ledger)\/[A-Za-z0-9._-]+\.(json|txt)$/;
  function serveUnder(res: ServerResponse, base: string, rel: string, exts?: Set<string>, req?: IncomingMessage) {
    const p = normalize(join(base, rel));
    if (!(p + sep).startsWith(base + sep) || (exts && !exts.has(extname(p))) || !existsSync(p) || !statSync(p).isFile()) return send(res, 404, 'text/plain', 'not found');
    const ext = extname(p);
    const cache = ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'public, max-age=60';
    const head = { 'content-type': MIME[ext] ?? 'application/octet-stream', 'cache-control': cache, 'x-content-type-options': 'nosniff', 'content-security-policy': CSP, 'accept-ranges': 'bytes' };
    const size = statSync(p).size;
    // byte ranges: Safari will not play a <video> from a server that ignores them
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(req?.headers.range ?? ''));
    if (m && (m[1] || m[2])) {
      const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
      const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
      if (start > end || start >= size) {
        res.writeHead(416, { ...head, 'content-range': `bytes */${size}` });
        return res.end();
      }
      res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) });
      return createReadStream(p, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...head, 'content-length': String(size) });
    createReadStream(p).pipe(res);
  }

  const filingJson = (db: DB, no: string) => {
    const v = filingView(db, no);
    if (!v) return null;
    const r = v.row;
    const anchor = anchorState(db, r);
    return {
      no: r.no, seq: r.seq, form: r.form, mint: r.mint, pool: r.pool, event_time: r.event_time, filed_at: r.filed_at, late_by_s: r.late_by_s,
      latency_s: v.latency_s, drafter: r.drafter, filing_hash: r.filing_hash, clerk_version: v.clerk_version,
      text: r.text_rendered, claim: v.claim, chain_check: { level: v.chain.tag, rank: v.chain.rank, raw: r.chain_check ? JSON.parse(r.chain_check) : null },
      facts: v.facts, call_ids: [...new Set(v.facts.map((f) => f.call_id).filter(Boolean))],
      anchor: anchor.anchor ? { state: anchor.state, hour_utc: anchor.anchor.hour_utc, root_hex: anchor.anchor.root_hex, memo_sig: anchor.anchor.memo_sig, slot: anchor.anchor.slot, block_time: anchor.anchor.block_time, status: anchor.anchor.status } : { state: 'pending' },
      investigator: investigatorNote(db, r),
      urls: { page: `/f/${r.no}`, verify: `/verify/${r.no}` },
    };
  };

  /** POST → the worker's control socket (the only write path). `fields` picks what the route accepts; the client IP is added here. */
  async function proxyCtl(req: IncomingMessage, res: ServerResponse, route: '/admit' | '/my' | '/nonce' | '/count') {
    const ip = clientIp(req);
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 4096) return json(res, { error: 'too_large' }, 413);
    }
    let inp: Json;
    try {
      inp = raw.trim().startsWith('{') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    } catch {
      return json(res, { error: 'bad_json' }, 400);
    }
    const mint = String(inp.mint ?? '').trim();
    const wallet = String(inp.wallet ?? '').trim();
    if (route === '/admit' && !BASE58.test(mint)) return json(res, { error: 'invalid_mint', message: 'That is not a Solana mint address (base58, 32–44 characters).' }, 400);
    if (route !== '/admit' && !BASE58.test(wallet)) return json(res, { error: 'invalid_wallet', message: 'That is not a Solana address (base58, 32–44 characters).' }, 400);
    const sock = o.workerSocket;
    if (!sock || !existsSync(sock)) return json(res, { error: 'worker_unavailable', message: 'The worker is not reachable, so nothing can be looked up or admitted right now. Nothing was spent.' }, 503);
    const payload = JSON.stringify(route === '/admit' ? { mint, ip } : { wallet, ip, signature: String(inp.signature ?? '').slice(0, 200) });
    await new Promise<void>((done) => {
      const r = httpRequest({ socketPath: sock, path: route, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }, timeout: 45_000 }, (wr) => {
        let b = '';
        wr.on('data', (d) => (b += d));
        wr.on('end', () => {
          let data: Json;
          try {
            data = JSON.parse(b);
          } catch {
            data = { error: 'bad_worker_reply' };
          }
          json(res, data, wr.statusCode ?? 502);
          done();
        });
      });
      r.on('timeout', () => r.destroy(new Error('timeout')));
      r.on('error', () => {
        json(res, { error: 'worker_unavailable', message: 'The worker did not answer in time. Nothing was changed.' }, 503);
        done();
      });
      r.end(payload);
    });
  }

  /** Atom / JSON Feed of filings. `mints` restricts to those tokens (a wallet's holdings, one token); no mints = the whole ledger's event filings. */
  function feed(res: ServerResponse, kind: 'atom' | 'json', f: { mints?: string[]; forms?: string[]; title: string; self: string; id: string; note?: string }, host: string) {
    const rows = listFilings(o.db, { forms: f.forms, mints: f.mints, limit: 50 });
    const base = o.origin ?? `http://${host}`;
    const head = (r: FilingRow) => paragraphs(r.text_rendered)[0] ?? r.no;
    const body = (r: FilingRow) => paragraphs(r.text_rendered).slice(1).join('\n\n');
    if (kind === 'json') {
      const feedJson = {
        version: 'https://jsonfeed.org/version/1.1', title: f.title, home_page_url: `${base}/`, feed_url: `${base}${f.self}.json`,
        description: `${f.note ? f.note + ' ' : ''}${ATTRIBUTION.text} (${ATTRIBUTION.url}). Each item is a numbered filing; every figure is bound to a stored call.`,
        items: rows.map((r) => ({ id: r.no, url: `${base}/f/${r.no}`, title: head(r), content_text: body(r), date_published: r.filed_at, tags: [r.form], _docket: { filing_hash: r.filing_hash, mint: r.mint, verify: `${base}/verify/${r.no}` } })),
      };
      return send(res, 200, 'application/feed+json; charset=utf-8', JSON.stringify(feedJson, null, 2), { 'cache-control': 'public, max-age=30', 'access-control-allow-origin': '*' });
    }
    const updated = rows[0]?.filed_at ?? new Date().toISOString();
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
<title>${esc(f.title)}</title>
<subtitle>${esc(f.note ? f.note + ' ' : '')}Numbered, cited reports about long-tail Solana liquidity. ${esc(ATTRIBUTION.text)}.</subtitle>
<id>urn:docket:feed:${esc(f.id)}</id>
<link rel="self" href="${esc(base)}${esc(f.self)}.atom"/>
<link rel="alternate" href="${esc(base)}/"/>
<updated>${esc(updated.replace(/\.\d+Z$/, 'Z'))}</updated>
<rights>${esc(ATTRIBUTION.text)} — ${esc(ATTRIBUTION.url)}</rights>
${rows.map((r) => `<entry><id>urn:docket:${esc(r.no)}</id><title>${esc(head(r))}</title><link rel="alternate" href="${esc(base)}/f/${esc(r.no)}"/><updated>${esc(r.filed_at.replace(/\.\d+Z$/, 'Z'))}</updated><category term="${esc(r.form)}"/><summary>${esc(body(r))}</summary></entry>`).join('\n')}
</feed>`;
    send(res, 200, 'application/atom+xml; charset=utf-8', xml, { 'cache-control': 'public, max-age=30', 'access-control-allow-origin': '*' });
  }

  /** "Try the Clerk": the worker's own gate (gateTemplate, clerk/1) on a visitor's draft, against one committed filing's facts. */
  let tryBundle: TryBundle | null = null;
  async function clerkTry(req: IncomingMessage, res: ServerResponse) {
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 4096) return json(res, { error: 'too_large' }, 413);
    }
    let inp: Json;
    try {
      inp = JSON.parse(raw);
    } catch {
      return json(res, { error: 'bad_json' }, 400);
    }
    const f = join(evidenceDir, 'verify', 'DKT-2026-000088.bundle.json');
    if (!tryBundle) {
      if (!existsSync(f)) return json(res, { error: 'bundle_missing' }, 503);
      tryBundle = loadTryBundle(f);
    }
    return json(res, tryClerk(tryBundle, inp?.context));
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const q = url.searchParams;
    const method = req.method ?? 'GET';
    const ip = clientIp(req);
    setOrigin(o.origin ?? `${o.trustProxy && req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host ?? 'localhost'}`);
    if (path.startsWith('/api/') && limited(ip)) return json(res, { error: 'rate_limited' }, 429, { 'retry-after': '30' });
    if (method === 'OPTIONS') return send(res, 204, 'text/plain', '', { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type' });

    if (path === '/healthz') return json(res, { ok: true, head_seq: (o.db.prepare(`SELECT COALESCE(MAX(seq),0) m FROM filings`).get() as { m: number }).m });
    if (path.startsWith('/static/')) return serveStatic(res, path.slice('/static/'.length));
    if (path === '/favicon.ico') return serveStatic(res, 'favicon.svg');
    if (path === '/about') {
      const f = join(publicDir, 'about.html');
      // og:image / og:url must be absolute for crawlers: the same per-request origin the app's own layout uses
      return existsSync(f) ? html(res, readFileSync(f, 'utf8').replaceAll('@ORIGIN@', esc(currentOrigin()))) : html(res, notFound(path), 404);
    }
    if (path === '/judge') return html(res, judgePage(ctx));
    if (path === '/deck' || path === '/pitch') {
      const f = join(publicDir, 'deck.html');
      return existsSync(f) ? html(res, readFileSync(f, 'utf8')) : html(res, notFound(path), 404);
    }
    if (path === '/architecture.html' || path === '/architecture') {
      const f = join(publicDir, 'architecture.html');
      return existsSync(f) ? html(res, readFileSync(f, 'utf8')) : html(res, notFound(path), 404);
    }
    if (path.startsWith('/about/media/')) return serveUnder(res, docsDir, decodeURIComponent(path.slice('/about/media/'.length)), ABOUT_MEDIA, req);
    if (path.startsWith('/about/evidence/')) {
      const rel = decodeURIComponent(path.slice('/about/evidence/'.length));
      return ABOUT_EVIDENCE.test(rel) ? serveUnder(res, evidenceDir, rel) : send(res, 404, 'text/plain', 'not found');
    }

    if (path === '/api/v1/clerk') {
      if (method !== 'POST') return json(res, { error: 'method_not_allowed', message: 'POST {"context": "<draft with {{fact:id}} slots>"}. Runs the Clerk gate on filing DKT-2026-000088; nothing is stored.' }, 405, { allow: 'POST' });
      return clerkTry(req, res);
    }
    if (method === 'POST' && path === '/api/v1/admit') return proxyCtl(req, res, '/admit');
    if (method === 'POST' && path === '/api/v1/my') return proxyCtl(req, res, '/my');
    if (method === 'POST' && path === '/api/v1/my/nonce') return proxyCtl(req, res, '/nonce');
    if (method === 'POST' && path === '/api/v1/my/count') return proxyCtl(req, res, '/count');
    if (path === '/api/v1/my' && method === 'GET') {
      const w = q.get('wallet') ?? '';
      if (!BASE58.test(w)) return json(res, { error: 'invalid_wallet' }, 400);
      const v = latestWalletView(o.db, w);
      return v ? json(res, { status: 'ok', view: v, feeds: { atom: `/feed/w/${w}.atom`, json: `/feed/w/${w}.json` } }) : json(res, { status: 'no_stored_view', message: 'No stored view for this address. A lookup is a POST to /api/v1/my — an explicit click, never a GET.' });
    }
    if (path === '/api/v1/admit') return json(res, { error: 'method_not_allowed', message: 'Admission is a POST on an explicit click; a GET never admits.' }, 405, { allow: 'POST' });
    if (method !== 'GET' && method !== 'HEAD') return json(res, { error: 'method_not_allowed' }, 405, { allow: 'GET, HEAD, POST (admit only)' });

    // ---------- pages ----------
    if (path === '/') return html(res, ledgerPage(ctx, q));
    let m: RegExpMatchArray | null;
    if ((m = path.match(/^\/f\/([^/]+)$/))) {
      const page = FILING_NO.test(m[1]!) ? filingPage(ctx, m[1]!) : null;
      return page ? html(res, page) : html(res, notFound(path, 'filing'), 404);
    }
    if ((m = path.match(/^\/t\/([^/]+)$/))) {
      const page = BASE58.test(m[1]!) ? tokenPage(ctx, m[1]!) : null;
      return page ? html(res, page) : html(res, notFound(path, 'docket sheet'), 404);
    }
    if ((m = path.match(/^\/verify\/([^/]+)$/))) {
      const page = FILING_NO.test(m[1]!) ? verifyPage(ctx, m[1]!) : null;
      return page ? html(res, page) : html(res, notFound(path, 'filing'), 404);
    }
    if (path === '/withheld') return html(res, withheldPage(ctx));
    if (path === '/integrations/verify') return html(res, integrationsPage(ctx));
    if ((m = path.match(/^\/c\/([^/]+)$/))) {
      const p = q.get('p');
      const page = CALL_ID.test(m[1]!) ? callPage(ctx, m[1]!, p && p.startsWith('/') && p.length < 300 ? p : null, q.get('full') === '1') : null;
      return page ? html(res, page) : html(res, notFound(path, 'stored call'), 404);
    }
    // feeds are pull-only and read the stored ledger: a GET never spends a CoinGecko call and never admits anything
    if ((m = path.match(/^\/feed(?:\.(atom|json))$/))) {
      const token = q.get('token');
      if (token && !BASE58.test(token)) return json(res, { error: 'invalid_mint' }, 400);
      return feed(res, m[1] as 'atom' | 'json', { forms: ['LIQ-1', 'HOLD-1'], mints: token ? [token] : undefined, title: 'Docket — event filings', self: '/feed', id: token ?? 'all' }, req.headers.host ?? 'localhost');
    }
    if ((m = path.match(/^\/feed\/t\/([^/.]+)\.(atom|json)$/))) {
      if (!BASE58.test(m[1]!)) return json(res, { error: 'invalid_mint' }, 400);
      const sh = tokenSheet(o.db, m[1]!, o.forms['LIQ-1'].liq_event_usd);
      if (!sh) return json(res, { error: 'not_on_record', message: 'This token is not on the record, so it has no feed. Admission is a POST on an explicit click.' }, 404);
      return feed(res, m[2] as 'atom' | 'json', { mints: [m[1]!], title: `Docket — ${sh.name ?? shortMint(m[1]!)}`, self: `/feed/t/${m[1]}`, id: `t:${m[1]}`, note: `Every filing on record for ${sh.name ?? m[1]}.` }, req.headers.host ?? 'localhost');
    }
    if ((m = path.match(/^\/feed\/w\/([^/.]+)\.(atom|json)$/))) {
      if (!BASE58.test(m[1]!)) return json(res, { error: 'invalid_wallet' }, 400);
      const v = latestWalletView(o.db, m[1]!);
      if (!v) return json(res, { error: 'no_stored_view', message: 'No stored view for this wallet. Open /my and look the address up first (a click, because it spends a CoinGecko call); a feed read never does.' }, 404);
      return feed(res, m[2] as 'atom' | 'json', { mints: walletMints(v), title: `Docket — wallet ${shortMint(m[1]!)}`, self: `/feed/w/${m[1]}`, id: `w:${m[1]}`, note: `Filings about the tokens this wallet held when it was last looked up (${v.at}).` }, req.headers.host ?? 'localhost');
    }
    if (path === '/my') {
      const w = q.get('wallet');
      if (w && !BASE58.test(w)) return html(res, notFound(path, 'wallet address'), 400);
      return html(res, myPage(ctx, w));
    }
    if ((m = path.match(/^\/r\/([^/]+)$/))) {
      const page = /^r_[0-9a-f]{16}$/.test(m[1]!) ? receiptPage(ctx, m[1]!) : null;
      return page ? html(res, page) : html(res, notFound(path, 'view receipt'), 404);
    }

    // ---------- API ----------
    if (path === '/api/v1/ledger') {
      const s = ledgerStats(o.db, { audit: ctx.audit, coreUniverse: ctx.coreUniverse, now: now() });
      return json(res, { ...s, withheld_by_reason: withheldCounts(o.db), audit: { ...ctx.audit, at: live.at, scope: 'every filing re-rendered, every fact re-read from its stored body (sha256 checked), every hash recomputed' } });
    }
    if (path === '/api/v1/head') {
      const s = ledgerStats(o.db, { audit: ctx.audit, coreUniverse: ctx.coreUniverse, now: now() });
      return json(res, { head_seq: s.head_seq, last_filing: s.last_filing, degraded: s.degraded });
    }
    if (path === '/api/v1/filings') {
      const form = q.get('form');
      const token = q.get('token');
      if (token && !BASE58.test(token)) return json(res, { error: 'invalid_mint' }, 400);
      const since = q.get('since');
      let rows = listFilings(o.db, { forms: form ? [form] : undefined, mint: token ?? undefined, limit: Math.min(Number(q.get('limit') ?? 50) || 50, 200) });
      if (since) rows = rows.filter((r) => r.filed_at > since);
      return json(res, { filings: rows.map((r) => ({ no: r.no, seq: r.seq, form: r.form, mint: r.mint, filed_at: r.filed_at, late_by_s: r.late_by_s, drafter: r.drafter, filing_hash: r.filing_hash, headline: paragraphs(r.text_rendered)[0], chain: chainLevel(r.chain_check, r.form).tag, anchor: anchorState(o.db, r).state })) });
    }
    if ((m = path.match(/^\/api\/v1\/filings\/([^/]+)$/))) {
      const f = FILING_NO.test(m[1]!) ? filingJson(o.db, m[1]!) : null;
      return f ? json(res, f) : json(res, { error: 'not_found' }, 404);
    }
    if ((m = path.match(/^\/api\/v1\/calls\/([^/]+)\/raw$/))) {
      const k = CALL_ID.test(m[1]!) ? rawCall(o.db, m[1]!) : null;
      if (!k) return json(res, { error: 'not_found' }, 404);
      return send(res, 200, 'application/json; charset=utf-8', k.text, { 'x-body-sha256': k.meta.body_sha256, 'cache-control': 'public, max-age=31536000, immutable', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-body-sha256' });
    }
    if ((m = path.match(/^\/api\/v1\/calls\/([^/]+)$/))) {
      const k = CALL_ID.test(m[1]!) ? rawCall(o.db, m[1]!) : null;
      if (!k) return json(res, { error: 'not_found' }, 404);
      let body: unknown = k.text;
      try {
        body = JSON.parse(k.text);
      } catch {
        /* keep text */
      }
      return json(res, { call: k.meta, body });
    }
    if ((m = path.match(/^\/api\/v1\/verify\/([^/]+)$/))) {
      const b = FILING_NO.test(m[1]!) ? verifyBundle(o.db, m[1]!) : null;
      return b ? json(res, b) : json(res, { error: 'not_found' }, 404);
    }
    if ((m = path.match(/^\/api\/v1\/token\/([^/]+)$/))) {
      if (!BASE58.test(m[1]!)) return json(res, { error: 'invalid_mint' }, 400);
      const sh = tokenSheet(o.db, m[1]!, o.forms['LIQ-1'].liq_event_usd);
      if (!sh) return json(res, { status: 'not_on_record', mint: m[1], message: 'This token is not on the record. Admission is a POST to /api/v1/admit — an explicit click, never a GET.' }, 200);
      return json(res, { status: 'on_record', mint: sh.mint, name: sh.name, pool: sh.pool, dex: sh.dex, admitted: sh.admitted, last_snapshot_at: sh.last_snapshot_at, floor_usd: sh.floor_usd, filings: sh.entries.map((e) => ({ no: e.no, form: e.form, filed_at: e.filed_at, headline: paragraphs(e.text_rendered)[0] })) });
    }
    if (path === '/api/v1/withheld') {
      return json(res, { counts: withheldCounts(o.db), organic: withheldList(o.db, { mode: 'organic', limit: 200 }), drill: withheldList(o.db, { mode: 'drill', limit: 200 }), note: 'Draft text has every digit masked; the offending value is never stored.' });
    }
    if (path === '/api/v1/integrations') return json(res, integrationsView(o.db, now()));
    return html(res, notFound(path), 404);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      // request line logged as JSON so a crafted URL cannot forge log lines or act as a format string (CodeQL js/log-injection)
      console.error('request failed:', JSON.stringify({ method: req.method, url: String(req.url ?? '').slice(0, 300) }), e);
      if (!res.headersSent) send(res, 500, 'text/html; charset=utf-8', '<!doctype html><title>Error</title><p>Something broke on our side. The record is unaffected — it is append-only.</p>');
      else res.end();
    });
  });
  return { server, ctx, audit: live, stop: () => timer && clearInterval(timer) };
}

// ---------- entry ----------
const isMain = process.argv[1] && /web[\\/]server\.(ts|js)$/.test(process.argv[1]);
if (isMain) {
  const DATA = process.env.DOCKET_DATA ?? 'data';
  const db = openRo(process.env.DOCKET_DB ?? `${DATA}/docket.db`);
  const forms = JSON.parse(readFileSync('config/forms.json', 'utf8'));
  const universe = JSON.parse(readFileSync('config/universe.json', 'utf8'));
  let wallet: string | null = process.env.ANCHOR_WALLET ?? null;
  try {
    wallet = wallet ?? (JSON.parse(readFileSync('config/public.json', 'utf8')).anchor_wallet as string);
  } catch {
    /* no wallet link on the ledger header */
  }
  const port = Number(process.env.PORT ?? 3103);
  const host = process.env.HOST ?? '127.0.0.1';
  const { server } = createApp({ db, forms, universe, workerSocket: `${DATA}/worker.sock`, anchorWallet: wallet, trustProxy: process.env.TRUST_PROXY === '1', origin: process.env.PUBLIC_ORIGIN });
  server.listen(port, host, () => console.log(`docket web on http://${host}:${port} (db ${process.env.DOCKET_DB ?? `${DATA}/docket.db`})`));
}
