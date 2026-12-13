import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb, type DB } from '../src/lib/db.js';
import { merkleRoot } from '../src/lib/merkle.js';
import { sealHour } from '../src/worker/anchorer.js';
import { claimFor } from '../src/worker/claims.js';
import { file, recomputeHash, type FilingInput } from '../src/worker/clerk.js';
import { admit, type CtlDeps } from '../src/worker/ctl.js';
import { idFact, sourcedFact } from '../src/worker/facts.js';
import { tokenLabel } from '../src/worker/sanitize.js';
import { chainLevel } from '../src/web/data.js';
import { renderJson } from '../src/web/jsonview.js';
import { createApp } from '../src/web/server.js';
// the browser's own verification library, run here in Node against the server's bundle
import { filingHash, getPointer, jcs, memoText, merkleRoot as browserRoot, sameValue } from '../web/public/verify-lib.js';

const CALL = 'c_01TESTTESTTESTTESTTESTTEST';
const MINT = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const FORMS = JSON.parse(readFileSync('config/forms.json', 'utf8'));

function store(db: DB, id: string, body: unknown, source: 'coingecko' | 'solana_rpc' = 'coingecko') {
  const text = JSON.stringify(body);
  db.prepare(`INSERT INTO calls (id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_gz,body_sha256) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, '/onchain/networks/solana/pools/p/liquidity_events', '{"page":"1"}', source, 'liquidity_events', 1, 200, '2026-12-12T00:00:00.000Z', 12, gzipSync(text), createHash('sha256').update(text).digest('hex'),
  );
  return text;
}

async function seed(db: DB, n: number, hour: string) {
  const text = store(db, CALL, { data: [{ attributes: { volume_in_usd: '13553.9', block_timestamp: '2026-12-11T20:04:23Z' } }] });
  let k = 0;
  for (let i = 0; i < n; i++) {
    const volume = sourcedFact(db, { id: 'volume', type: 'cg', call_id: CALL, pointer: '/data/0/attributes/volume_in_usd', fmt: 'usd', label: 'event value' });
    const input: FilingInput = {
      form: 'LIQ-1', mint: MINT, pool: 'p', event_time: '2026-12-11T20:04:23.000Z', detected_at: '2026-12-11T20:05:00.000Z', idem_key: `LIQ-1|p|e${i}`,
      claim: claimFor('LIQ-1', 'remove'), facts: [volume, tokenLabel('token', MINT, null).fact, idFact('dex', 'pumpswap', 'text')],
      templateContext: 'The pool lost {{fact:volume}}. Filed {{fact:latency}} after the block time.', chainLine: '', chain_check: JSON.stringify({ status: 'match', call_id: CALL }),
    };
    await file(db, input, null);
    k++;
  }
  // put every filing in the same UTC hour so one Merkle root covers them (filed_at is stamped by the clock; rewrite is not allowed — so seal by the real hour)
  void hour;
  return { text, k };
}

let db: DB;
let base = '';
let stop: () => void;
let close: () => void;

beforeAll(async () => {
  db = openDb(':memory:');
  await seed(db, 3, '');
  const app = createApp({ db, forms: FORMS, universe: { pools: [{}, {}] }, noAudit: true, publicDir: 'web/public' });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  stop = app.stop;
  close = () => app.server.close();
});
afterAll(() => {
  stop?.();
  close?.();
});

const get = (p: string) => fetch(base + p);

describe('pages', () => {
  it('serve 200 with attribution, a skip link, one h1, and strict security headers', async () => {
    for (const p of ['/', '/f/DKT-2026-000001', '/verify/DKT-2026-000001', '/withheld', '/integrations/verify', `/t/${MINT}`, `/c/${CALL}`]) {
      const r = await get(p);
      expect(r.status, p).toBe(200);
      const html = await r.text();
      expect(html, p).toContain('Data by CoinGecko API');
      expect(html, p).toContain('class="skip"');
      expect((html.match(/<h1[ >]/g) ?? []).length, p).toBe(1);
      expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    }
  });
  it('a filing page turns every CoinGecko figure into a chip that opens the cited value', async () => {
    const html = await (await get('/f/DKT-2026-000001')).text();
    expect(html).toContain(`href="/c/${CALL}?p=%2Fdata%2F0%2Fattributes%2Fvolume_in_usd#hit"`);
    expect(html).toContain('$13,554');
    expect(html).toContain('class="stamp stamp--press"');
    // clock / count chrome carries its label instead of a call link
    expect(html).toMatch(/ledger|clock/);
  });
  it('a filing unfurls as a large card with an og:image, and chips read as "value, source call" to a screen reader', async () => {
    const html = await (await get('/f/DKT-2026-000001')).text();
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toMatch(/property="og:image" content="[^"]*\/static\/og\.png"/);
    expect(html).toContain('property="og:type" content="article"');
    expect(html).toMatch(/class="chip"[^>]*><span class="chip__v">\$13,554<\/span><span class="sr-only">, source call c_/);
    expect(html).toContain('class="chip__id" aria-hidden="true"');
    const og = await get('/static/og.png');
    expect(og.status).toBe(200);
    expect(og.headers.get('content-type')).toContain('image/png');
  });
  it('a multi-pool endpoint is shortened in tooltips (the full URL lives on the /c/ page)', async () => {
    const { shortPath } = await import('../src/web/html.js');
    const many = Array.from({ length: 50 }, (_, i) => `Addr${i}x`.padEnd(44, 'A')).join(',');
    const out = shortPath(`/onchain/networks/solana/pools/multi/${many}?include=dex`);
    expect(out).toBe('…/pools/multi/(50 pools)?include=dex');
    expect(shortPath('/onchain/networks/solana/pools/X')).toBe('…/pools/X');
  });
  it('unknown / malformed ids are honest 404s that never touch the database with user text', async () => {
    for (const p of ['/f/DKT-2026-999999', '/f/x', '/t/not-base58!', '/c/c_nope', '/verify/..%2f..', '/zzz']) expect((await get(p)).status, p).toBe(404);
  });
  it('the home page never shows a WIREFRAME or placeholder string', async () => {
    const html = await (await get('/')).text();
    expect(html).not.toMatch(/WIREFRAME|lorem|TODO/i);
  });
  it('static files cannot escape the public dir', async () => {
    expect((await get('/static/../../package.json')).status).toBe(404);
    expect((await get('/static/%2e%2e/package.json')).status).toBe(404);
    expect((await get('/static/style.css')).status).toBe(200);
  });
});

describe('API', () => {
  it('every JSON response carries the attribution', async () => {
    for (const p of ['/api/v1/ledger', '/api/v1/filings', '/api/v1/filings/DKT-2026-000001', `/api/v1/calls/${CALL}`, '/api/v1/verify/DKT-2026-000001', `/api/v1/token/${MINT}`, '/api/v1/withheld', '/api/v1/head']) {
      const j = await (await get(p)).json();
      expect(j.attribution?.text, p).toBe('Data by CoinGecko API');
    }
  });
  it('raw call bytes hash to the sha256 the filing committed to', async () => {
    const r = await get(`/api/v1/calls/${CALL}/raw`);
    const bytes = Buffer.from(await r.arrayBuffer());
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(r.headers.get('x-body-sha256'));
  });
  it('the ledger header counts event filings and opening statements apart', async () => {
    const j = await (await get('/api/v1/ledger')).json();
    expect(j.event_filings).toBe(3);
    expect(j.opening_statements).toBe(0);
    // the fixtures describe an event from yesterday, so they were filed LATE: counted apart, never in the live p50
    expect(j.live_latency.n).toBe(0);
    expect(j.late_event_filings).toBe(3);
  });
  it('admit: bad mint → 400, no worker → 503, and GET never admits', async () => {
    const bad = await fetch(`${base}/api/v1/admit`, { method: 'POST', body: JSON.stringify({ mint: 'nope' }) });
    expect(bad.status).toBe(400);
    const ok = await fetch(`${base}/api/v1/admit`, { method: 'POST', body: JSON.stringify({ mint: MINT }) });
    expect(ok.status).toBe(503);
    expect((await get('/api/v1/admit')).status).toBe(405);
  });
  it('feeds are valid and carry the attribution', async () => {
    const atom = await (await get('/feed.atom')).text();
    expect(atom).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
    expect(atom).toContain('Data by CoinGecko API');
    const jf = await (await get('/feed.json')).json();
    expect(jf.items).toHaveLength(3);
  });
});

describe('verification (the browser library, run in Node against the server bundle)', () => {
  it('recomputes the filing hash the Clerk stored — one canonical JSON, two implementations', async () => {
    const b = await (await get('/api/v1/verify/DKT-2026-000002')).json();
    expect(await filingHash(b.filing)).toBe(b.filing_hash);
    const row = db.prepare(`SELECT * FROM filings WHERE no='DKT-2026-000002'`).get() as Parameters<typeof recomputeHash>[0];
    expect(recomputeHash(row)).toBe(b.filing_hash);
  });
  it('pointer reads equal the figures as filed', async () => {
    const b = await (await get('/api/v1/verify/DKT-2026-000001')).json();
    const body = JSON.parse(await (await get(b.calls[0].raw_url)).text());
    const f = b.filing.facts.find((x: { id: string }) => x.id === 'volume');
    expect(sameValue(getPointer(body, f.pointer), f.raw)).toBe(true);
    expect(sameValue(getPointer(body, f.pointer), '13553.91')).toBe(false);
  });
  it('JCS orders keys by UTF-16 units and matches canonicalize on awkward input', async () => {
    const { default: canonicalize } = await import('canonicalize');
    const v = { b: 1, a: [true, null, 'é "\\'], '€': 0.1, 'a\u{1F600}': -0, n: 1e21, z: { y: [], x: {} } };
    expect(jcs(v)).toBe(canonicalize(v));
  });
  it('browser Merkle root equals the server’s and the memo text round-trips', async () => {
    const hash = (db.prepare(`SELECT filing_hash FROM filings ORDER BY seq`).all() as { filing_hash: string }[]).map((r) => r.filing_hash);
    expect(await browserRoot(hash)).toBe(merkleRoot(hash));
    expect(await browserRoot([])).toBe(merkleRoot([]));
    // seal the hour the fixtures were filed in, then compare with the memo the worker would post
    const hour = (db.prepare(`SELECT substr(filed_at,1,13) h FROM filings LIMIT 1`).get() as { h: string }).h;
    const s = sealHour(db, hour)!;
    expect(s.n).toBe(3);
    const b = await (await get('/api/v1/verify/DKT-2026-000001')).json();
    expect(b.anchor.memo_expected).toBe(memoText({ ...b.anchor }));
    expect(await browserRoot(b.anchor.leaves.map((l: { filing_hash: string }) => l.filing_hash))).toBe(b.anchor.root_hex);
  });
  it('a tampered stored hash is caught by the browser recomputation', async () => {
    const b = await (await get('/api/v1/verify/DKT-2026-000003')).json();
    const tampered = { ...b.filing, filed_at: '2026-12-12T00:00:01.000Z' };
    expect(await filingHash(tampered)).not.toBe(b.filing_hash);
  });
});

describe('DEGRADED state (never a fake "live" light)', () => {
  it('no worker heartbeat → red banner naming the last good filing; a fresh heartbeat clears it', async () => {
    const before = await (await get('/')).text();
    expect(before).toContain('banner--degraded');
    expect(before).toContain('No worker heartbeat on record');
    expect(before).toContain('last good filing');
    db.prepare(`INSERT INTO kv (k,v,at) VALUES ('heartbeat',?,?),('status',?,?)`).run(JSON.stringify({ at: new Date().toISOString() }), 'now', JSON.stringify({ state: 'ok', reason: '' }), 'now');
    const after = await (await get('/')).text();
    expect(after).not.toContain('banner--degraded');
    db.prepare(`UPDATE kv SET v=? WHERE k='status'`).run(JSON.stringify({ state: 'degraded', reason: 'pools/multi 400' }));
    const failing = await (await get('/')).text();
    expect(failing).toContain("CoinGecko's pool-snapshot call is failing (HTTP 400)".replaceAll("'", '&#39;'));
    expect(failing).not.toContain('DEGRADED</strong> · degraded:');
  });
});

describe('raw-call page for a Solana RPC call (params is an array, path is host#method)', () => {
  it('renders instead of 500', async () => {
    const id = 'c_01RPCRPCRPCRPCRPCRPCRPCRPC';
    const text = JSON.stringify({ jsonrpc: '2.0', result: { slot: 5, blockTime: 1797000000 } });
    db.prepare(`INSERT INTO calls (id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_gz,body_sha256) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, 'solana-rpc.publicnode.com#getTransaction', '["sig",{"encoding":"jsonParsed"}]', 'solana_rpc', 'rpc', 0, 200, '2026-12-12T00:00:00.000Z', 40, gzipSync(text), createHash('sha256').update(text).digest('hex'),
    );
    const r = await get(`/c/${id}?p=%2Fresult%2Fslot`);
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('POST https://solana-rpc.publicnode.com getTransaction');
    expect(html).toContain('<mark id="hit">');
    expect((await get('/integrations/verify')).status).toBe(200);
  });
});

describe('raw-call JSON view', () => {
  it('marks the cited value and windows large bodies around it', () => {
    const big = JSON.stringify({ data: Array.from({ length: 400 }, (_, i) => ({ id: i, v: `x${i}` })) });
    const r = renderJson(big, '/data/300/v', { maxLines: 200, context: 4 });
    expect(r.hitFound).toBe(true);
    expect(r.html).toContain('<mark id="hit">');
    expect(r.html).toContain('x300');
    expect(r.omitted).toBeGreaterThan(1000);
    expect(renderJson(big, '/data/300/v', { full: true }).omitted).toBe(0);
    expect(renderJson('{"a":1}', '/nope').hitFound).toBe(false);
  });
  it('escapes markup inside stored bodies', () => {
    expect(renderJson('{"name":"<img src=x onerror=alert(1)>"}', null).html).not.toContain('<img');
  });
});

describe('chain-check levels', () => {
  it('rank from the stored check', () => {
    expect(chainLevel('{"status":"match","call_id":"c"}').rank).toBe(2);
    expect(chainLevel('{"status":"no_block_time"}').rank).toBe(1);
    expect(chainLevel('{"status":"unavailable"}').rank).toBe(0);
    expect(chainLevel(null).tag).toBe('CoinGecko only');
    expect(chainLevel(null, 'OPEN-0').tag).toBe('state');
  });
});

describe('design contract', () => {
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  };
  const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  const css = readFileSync('web/public/style.css', 'utf8');
  const token = (n: string) => new RegExp(`--${n}:(#[0-9A-Fa-f]{6})`).exec(css)![1]!;
  it('ink, muted, before, after and withheld all clear 4.5:1 on the stock', () => {
    for (const t of ['ink', 'muted', 'before', 'after', 'withheld']) expect(ratio(token(t), token('bg')), t).toBeGreaterThanOrEqual(4.5);
  });
  it('the tokens are the ones design.md pasted', () => {
    expect(token('bg')).toBe('#F3EEDF');
    expect(token('after')).toBe('#1D3E91');
    expect(token('withheld')).toBe('#A4251B');
  });
  it('no source file in the public tree carries the wireframe marker', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
    for (const f of [...walk('web'), ...walk('src')].filter((x) => /\.(ts|js|css|html|svg)$/.test(x))) expect(readFileSync(f, 'utf8'), f).not.toContain('WIREFRAME');
  });
});

describe('admission (worker side)', () => {
  const pools = (rows: { addr: string; base: string; reserve: number }[]) => ({
    ok: true, id: 'c_01TESTTESTTESTTESTTESTTEST', status: 200,
    body: { data: rows.map((r) => ({ attributes: { address: r.addr, name: 'TOK / SOL', reserve_in_usd: String(r.reserve), volume_usd: { h24: '1234.5' }, fdv_usd: '99999' }, relationships: { base_token: { data: { id: `solana_${r.base}` } }, dex: { data: { id: 'pumpswap' } } } })) },
  });
  const mk = (rows: Parameters<typeof pools>[0], over: Partial<CtlDeps> = {}) => {
    const d = openDb(':memory:');
    const added: string[] = [];
    const deps: CtlDeps = {
      db: d, cfg: FORMS.admission, log: () => {}, isWatched: () => false, addPool: (p) => added.push(p),
      cg: { tokenPools: async () => pools(rows) } as unknown as CtlDeps['cg'], ...over,
    };
    return { d, deps, added };
  };
  const M = (n: number) => `${MINT.slice(0, 40)}${String(n).padStart(4, 'a')}`;
  it('admits an in-band pool: registry row, pool added, cited figures', async () => {
    const { d, deps, added } = mk([{ addr: 'P1', base: M(1), reserve: 80000 }]);
    const r = await admit(deps, M(1), '1.2.3.4');
    expect(r.body.status).toBe('admitted');
    expect(added).toEqual(['P1']);
    expect(r.body.figures[0]).toMatchObject({ label: 'pool reserve', formatted: '$80,000', pointer: '/data/0/attributes/reserve_in_usd' });
    expect((d.prepare(`SELECT tracked FROM tokens WHERE mint=?`).get(M(1)) as { tracked: number }).tracked).toBe(1);
  });
  it('picks the base-side pool with the highest reserve, never a quote-side one', async () => {
    const { deps, added } = mk([{ addr: 'Q', base: 'OTHER', reserve: 9e6 }, { addr: 'LOW', base: M(2), reserve: 1000 }, { addr: 'HIGH', base: M(2), reserve: 5000 }]);
    await admit(deps, M(2), '1.2.3.4');
    expect(added).toEqual(['HIGH']);
  });
  it('a major pool or a full watch list yields a labelled PREVIEW and admits nothing', async () => {
    const a = mk([{ addr: 'BIG', base: M(3), reserve: 5e7 }]);
    const r = await admit(a.deps, M(3), '1.2.3.4');
    expect(r.body).toMatchObject({ status: 'preview', reason: 'major_pool' });
    expect(a.added).toEqual([]);
    const b = mk([{ addr: 'SM', base: M(4), reserve: 5000 }]);
    for (let i = 0; i < FORMS.admission.user_slots; i++) b.d.prepare(`INSERT INTO tokens (mint,tracked) VALUES (?,1)`).run(`m${i}`);
    const r2 = await admit(b.deps, M(4), '1.2.3.4');
    expect(r2.body).toMatchObject({ status: 'preview', reason: 'slots_full' });
    expect(r2.body.reason_text).toContain('not on the record');
  });
  it('no base-side pool → 404 and nothing admitted', async () => {
    const { deps, added } = mk([{ addr: 'Q', base: 'OTHER', reserve: 5000 }]);
    expect((await admit(deps, M(5), '1.2.3.4')).code).toBe(404);
    expect(added).toEqual([]);
  });
  it('per-IP limit holds across a restart because it is counted from the log', async () => {
    const { deps } = mk([{ addr: 'P', base: M(6), reserve: 5000 }]);
    const codes: number[] = [];
    for (let i = 0; i < FORMS.admission.per_ip_per_hour + 1; i++) codes.push((await admit({ ...deps, cg: { tokenPools: async () => pools([{ addr: `P${i}`, base: M(10 + i), reserve: 5000 }]) } as unknown as CtlDeps['cg'] }, M(10 + i), '9.9.9.9')).code);
    expect(codes.slice(0, -1).every((c) => c === 200)).toBe(true);
    expect(codes.at(-1)).toBe(429);
    expect((await admit(deps, M(6), '8.8.8.8')).code).toBe(200); // another visitor is unaffected
  });
  it('an already-watched mint is reported, never re-admitted or charged', async () => {
    let called = 0;
    const { deps } = mk([], { isWatched: () => true, cg: { tokenPools: async () => (called++, pools([])) } as unknown as CtlDeps['cg'] });
    expect((await admit(deps, M(7), '1.1.1.1')).body.status).toBe('already_on_record');
    expect(called).toBe(0);
  });
  it('a CoinGecko error is stored-call-cited and admits nothing', async () => {
    const { deps, added } = mk([], { cg: { tokenPools: async () => ({ ok: false, id: 'c_X', status: 500, body: {} }) } as unknown as CtlDeps['cg'] });
    const r = await admit(deps, M(8), '1.1.1.1');
    expect(r.code).toBe(502);
    expect(added).toEqual([]);
  });
});
