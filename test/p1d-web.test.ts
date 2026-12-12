// P1d web surface: /my (stored view, server-rendered), /r/<id> (receipt), per-wallet and per-token feeds, POST /api/v1/my guards.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb, type DB } from '../src/lib/db.js';
import { claimFor } from '../src/worker/claims.js';
import { file, type FilingInput } from '../src/worker/clerk.js';
import { idFact, sourcedFact } from '../src/worker/facts.js';
import { tokenLabel } from '../src/worker/sanitize.js';
import { myDocket, type WalletDeps } from '../src/worker/mydocket.js';
import { createApp } from '../src/web/server.js';

const fx = (n: string) => JSON.parse(readFileSync(`test/fixtures/recorded/${n}`, 'utf8')) as { body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const FORMS = JSON.parse(readFileSync('config/forms.json', 'utf8'));
const WALLET = '4BihHHPZJsvs2L9MqdAXbJfY4GUfsLg3gGhyVcjK1ZaL';
const POOL = 'Gz3BB2mXZnLnQMxKRWj6eUYi9EyY8NyYEf8Fx5dGSe4B';
const TOWN = 'Hua2idSeCeFDRjergyvcpYB5ryx3P545gT4DWXbZQ6tH';
const EV = 'c_0000000000000000000000EVEN';
const put = (db: DB, id: string, body: unknown, family: string, path: string) => {
  const text = JSON.stringify(body);
  db.prepare(`INSERT INTO calls (id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_gz,body_sha256) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, path, '{}', 'coingecko', family, 1, 200, new Date().toISOString(), 1, gzipSync(text), createHash('sha256').update(text).digest('hex'));
};

let db: DB;
let base = '';
let close: () => void;
let stop: () => void;
let receipt = '';
beforeAll(async () => {
  db = openDb(':memory:');
  put(db, EV, { data: [{ attributes: { volume_in_usd: '13553.9', block_timestamp: '2026-12-11T20:04:23Z' } }] }, 'liquidity_events', `/onchain/networks/solana/pools/${POOL}/liquidity_events`);
  const volume = sourcedFact(db, { id: 'volume', type: 'cg', call_id: EV, pointer: '/data/0/attributes/volume_in_usd', fmt: 'usd', label: 'event value' });
  const input: FilingInput = {
    form: 'LIQ-1', mint: TOWN, pool: POOL, event_time: '2026-12-11T20:04:23.000Z', detected_at: '2026-12-11T20:05:00.000Z', idem_key: 'LIQ-1|p|e1',
    claim: claimFor('LIQ-1', 'remove'), facts: [volume, tokenLabel('token', TOWN, null).fact, idFact('dex', 'pumpswap', 'text')],
    templateContext: 'The pool lost {{fact:volume}}. Filed {{fact:latency}} after the block time.', chainLine: '', chain_check: JSON.stringify({ status: 'match', call_id: EV }),
  };
  await file(db, input, null);
  put(db, 'c_pm', fx('pools_multi.json').body, 'pools_multi', '/onchain/networks/solana/pools/multi/x');
  db.prepare(`INSERT INTO snapshots (kind, subject, call_id, taken_at, state_json) VALUES ('pools_multi','universe','c_pm',?,'{}')`).run(new Date().toISOString());
  db.prepare(`INSERT INTO tokens (mint, symbol, name, pool, first_seen_at, tracked) VALUES (?,?,?,?,?,1)`).run(TOWN, 'TOWN', 'TOWN', POOL, '2026-12-11T20:00:00.000Z');
  const walletBody = fx('wallet_balances-spike.json').body;
  const d: WalletDeps = {
    db, cfg: FORMS.admission, log: () => {}, isWatched: (m) => m === TOWN, addPool: () => {}, poolForMint: (m) => (m === TOWN ? POOL : null), band: { min: 10_000, max: 5_000_000 },
    cg: {
      tokenPools: async () => ({ id: 'x', ok: false, status: 404, body: {} }) as never,
      walletBalances: async () => {
        put(db, 'c_0000000000000000000WALLET1', walletBody, 'wallet_balances', `/onchain/wallets/${WALLET}/balances`);
        return { id: 'c_0000000000000000000WALLET1', ok: true, status: 200, body: walletBody } as never;
      },
    },
  };
  const r = await myDocket(d, WALLET, 'ip');
  receipt = (r.body as any).view.holdings.find((h: any) => h.symbol === 'TOWN').receipt; // eslint-disable-line @typescript-eslint/no-explicit-any
  const app = createApp({ db, forms: FORMS, universe: { pools: [{}], megafilter: { reserve_in_usd_min: 10000, reserve_in_usd_max: 5000000 } }, noAudit: true, publicDir: 'web/public' });
  await new Promise<void>((res) => app.server.listen(0, '127.0.0.1', res));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  stop = app.stop;
  close = () => app.server.close();
});
afterAll(() => {
  stop?.();
  close?.();
});
const get = (p: string) => fetch(base + p);

describe('/my', () => {
  it('the connect state renders with JS off, says no signature is requested, and carries the attribution', async () => {
    const r = await get('/my');
    expect(r.status).toBe(200);
    const h = await r.text();
    expect(h).toMatch(/No signature is requested/);
    expect(h).toContain('Data by CoinGecko API');
    expect(h).toContain('/static/my.js');
  });
  it('a stored view is re-derived at render time: an untracked token reads "filed once", the headline is recomputed', async () => {
    db.prepare(`UPDATE tokens SET tracked=0 WHERE mint=?`).run(TOWN);
    const h = await (await get(`/my?wallet=${WALLET}`)).text();
    db.prepare(`UPDATE tokens SET tracked=1 WHERE mint=?`).run(TOWN);
    expect(h).toMatch(/0 of your 3 tokens are on the record; 1 filed once and no longer watched/);
    expect(h).toContain('filed once, not watched');
  });
  it('a stored view renders: summary, the held token as a link, the view-time line with its receipt, the filing, the feed links', async () => {
    const h = await (await get(`/my?wallet=${WALLET}`)).text();
    expect(h).toMatch(/1 of your 3 tokens is on the record/);
    expect(h).toContain(`href="/t/${TOWN}"`);
    expect(h).toContain('computed now, not filed');
    expect(h).toContain(`/r/${receipt}`);
    expect(h).toContain('DKT-2026-000001');
    expect(h).toContain(`/feed/w/${WALLET}.atom`);
    expect(h).not.toMatch(/WIREFRAME|lorem/i);
  });
  it('an address with no stored view says so and never calls anything (GET never spends a credit)', async () => {
    const h = await (await get('/my?wallet=7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU')).text();
    expect(h).toMatch(/No stored view for/);
  });
  it('a malformed address is a 400', async () => {
    expect((await get('/my?wallet=not-a-wallet!')).status).toBe(400);
  });
});

describe('/r/<id>', () => {
  it('the receipt names its two stored calls and the server recomputation agrees', async () => {
    const h = await (await get(`/r/${receipt}`)).text();
    expect(h).toMatch(/same two figures and the same ratio/);
    expect(h).toContain('c_000000…LET1');
    expect(h).toMatch(/not exit capacity/);
    expect((await get('/r/r_0000000000000000')).status).toBe(404);
    expect((await get('/r/zz')).status).toBe(404);
  });
});

describe('feeds', () => {
  it('per-wallet feed lists filings about the wallet’s on-record tokens (Atom + JSON), attribution included', async () => {
    const a = await (await get(`/feed/w/${WALLET}.atom`)).text();
    expect(a).toContain('<entry>');
    expect(a).toContain('DKT-2026-000001');
    expect(a).toContain('Data by CoinGecko API');
    const j = await (await get(`/feed/w/${WALLET}.json`)).json();
    expect(j.items[0].id).toBe('DKT-2026-000001');
    expect(j.version).toContain('jsonfeed.org');
  });
  it('an unknown wallet has no feed (404, says why) — a feed read never looks anything up', async () => {
    const r = await get('/feed/w/7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU.atom');
    expect(r.status).toBe(404);
  });
  it('the per-token feed exists for a token on the record and not for one that is not', async () => {
    expect((await get(`/feed/t/${TOWN}.atom`)).status).toBe(200);
    expect((await get('/feed/t/7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU.json')).status).toBe(404);
    expect((await get('/feed.atom')).status).toBe(200); // the old whole-ledger feed still works
  });
});

describe('POST /api/v1/my', () => {
  it('bad address → 400; no worker → 503; GET returns the stored view without any lookup', async () => {
    expect((await fetch(`${base}/api/v1/my`, { method: 'POST', body: JSON.stringify({ wallet: 'nope' }) })).status).toBe(400);
    expect((await fetch(`${base}/api/v1/my`, { method: 'POST', body: JSON.stringify({ wallet: WALLET }) })).status).toBe(503);
    const j = await (await get(`/api/v1/my?wallet=${WALLET}`)).json();
    expect(j.status).toBe('ok');
    expect(j.view.n_tokens).toBe(3);
    expect(j.attribution.text).toBe('Data by CoinGecko API');
  });
});
