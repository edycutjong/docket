// P1d: "my docket" worker logic against the REAL recorded wallet-balances body (a public wallet that holds TOWN, a core-universe token).
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { b58encode } from '../src/lib/base58.js';
import { openDb, type DB } from '../src/lib/db.js';
import { countMe, countMessage, issueNonce, myDocket, type WalletDeps } from '../src/worker/mydocket.js';

const fx = (n: string) => JSON.parse(readFileSync(`test/fixtures/recorded/${n}`, 'utf8')) as { body: any; fetched_at: string; path: string }; // eslint-disable-line @typescript-eslint/no-explicit-any
const WALLET = '4BihHHPZJsvs2L9MqdAXbJfY4GUfsLg3gGhyVcjK1ZaL';
const POOL = 'Gz3BB2mXZnLnQMxKRWj6eUYi9EyY8NyYEf8Fx5dGSe4B';
const TOWN = 'Hua2idSeCeFDRjergyvcpYB5ryx3P545gT4DWXbZQ6tH';
const FORMS = JSON.parse(readFileSync('config/forms.json', 'utf8'));
let n = 0;
const cid = () => 'c_' + String(++n).padStart(26, '0').replace(/0/g, 'A');

function put(db: DB, id: string, body: unknown, o: { family: string; path: string; at?: string }) {
  const text = JSON.stringify(body);
  db.prepare(`INSERT INTO calls (id,path,params_json,source,family,credits,status,fetched_at,latency_ms,body_gz,body_sha256) VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(
    id, o.path, '{}', 'coingecko', o.family, 1, 200, o.at ?? '2026-12-12T05:00:00.000Z', 1, gzipSync(text), createHash('sha256').update(text).digest('hex'),
  );
}
function deps(opts: { balances?: unknown; admitted?: string[] } = {}): { d: WalletDeps; db: DB; tokenPoolCalls: string[] } {
  const db = openDb(':memory:');
  put(db, 'c_pm', fx('pools_multi.json').body, { family: 'pools_multi', path: '/onchain/networks/solana/pools/multi/x' });
  db.prepare(`INSERT INTO snapshots (kind, subject, call_id, taken_at, state_json) VALUES ('pools_multi','universe','c_pm','2026-12-12T05:00:00.000Z','{}')`).run();
  const tokenPoolCalls: string[] = [];
  const body = opts.balances ?? fx('wallet_balances-spike.json').body;
  const d: WalletDeps = {
    db, cfg: FORMS.admission, log: () => {}, now: () => new Date('2026-12-12T05:01:00.000Z'),
    isWatched: (m) => m === TOWN,
    addPool: () => {},
    poolForMint: (m) => (m === TOWN ? POOL : null),
    band: { min: 10_000, max: 5_000_000 },
    cg: {
      tokenPools: async (mint: string) => {
        tokenPoolCalls.push(mint);
        const id = cid();
        put(db, id, { data: [] }, { family: 'token_pools', path: `/onchain/networks/solana/tokens/${mint}/pools` });
        return { id, ok: true, status: 200, body: { data: [] } } as never;
      },
      walletBalances: async () => {
        const id = cid();
        put(db, id, body, { family: 'wallet_balances', path: `/onchain/wallets/${WALLET}/balances` });
        return { id, ok: true, status: 200, body } as never;
      },
    },
  };
  return { d, db, tokenPoolCalls };
}

describe('myDocket (P1d)', () => {
  it('the recorded wallet: TOWN is on the record with a receipt, SOL is native, unpriced tokens are said to be unpriced', async () => {
    const { d, db } = deps();
    const r = await myDocket(d, WALLET, '1.2.3.4');
    expect(r.code).toBe(200);
    const v = (r.body as any).view; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(v.n_tokens).toBe(3); // native SOL is not counted
    const by = Object.fromEntries(v.holdings.map((h: any) => [h.symbol ?? h.mint.slice(0, 4), h])); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(by.TOWN.status).toBe('on_record');
    expect(by.SOL.status).toBe('native');
    expect(v.holdings.filter((h: any) => h.status === 'no_value').length).toBe(2); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(v.summary).toMatch(/^1 of your 3 tokens is on the record; 2 have no price or sit outside the band the clerk watches/);
    // receipt: held ÷ reserve, recomputable from the two stored calls
    const rc = db.prepare(`SELECT * FROM receipts WHERE id=?`).get(by.TOWN.receipt) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(rc.pool).toBe(POOL);
    expect(Number(rc.held_raw)).toBeCloseTo(360.372486762652, 6);
    expect(Number(rc.ratio_raw)).toBeCloseTo((Number(rc.held_raw) / Number(rc.reserve_raw)) * 100, 9);
    expect(rc.wallet_pointer).toBe(`/data/attributes/balances/${by.TOWN.index}/value_usd`);
    // a seen wallet row exists, not counted
    expect(db.prepare(`SELECT sig_verified FROM seen_wallets WHERE wallet=?`).get(WALLET)).toEqual({ sig_verified: null });
  });
  it('a second view within a minute is served from the stored view (no credit spent)', async () => {
    const { d, db } = deps();
    await myDocket(d, WALLET, 'ip');
    const calls = () => (db.prepare(`SELECT COUNT(*) n FROM calls WHERE family='wallet_balances'`).get() as { n: number }).n;
    const before = calls();
    const again = await myDocket(d, WALLET, 'ip2');
    expect((again.body as any).cached).toBe(true); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(calls()).toBe(before);
  });
  it('admits only in-band unwatched holdings, top 3, majors and out-of-band never', async () => {
    const mk = (sym: string, addr: string, usd: string, reserve: string | null, type = 'spl') => ({ network: 'solana', address: addr, token_type: type, name: sym, symbol: sym, decimals: 6, balance: '1', balance_raw: '1', price_usd: '1', value_usd: usd, total_reserve_in_usd: reserve });
    const A = (c: string) => c.repeat(32);
    const body = { data: { type: 'x', id: 'y', attributes: { wallet_address: WALLET, total_holdings: 6, total_value_usd: '999', networks: [{ network: 'solana', last_updated_at: '2026-12-12T04:59:00Z' }], balances: [
      mk('USDC', A('U'), '900', '9000000000'), mk('IN1', A('a'), '50', '50000'), mk('IN2', A('b'), '40', '60000'), mk('IN3', A('c'), '30', '70000'), mk('IN4', A('d'), '20', '80000'), mk('DUST', A('e'), '5', '2000'),
    ] } } };
    const { d, tokenPoolCalls } = deps({ balances: body });
    const r = await myDocket(d, WALLET, 'ip');
    const v = (r.body as any).view; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(tokenPoolCalls).toEqual([A('a'), A('b'), A('c')]); // the 3 largest in-band holdings only (no pool in the stub → each is a 404 'error')
    const st = Object.fromEntries(v.holdings.map((h: any) => [h.symbol, h.status])); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(st.USDC).toBe('out_of_band');
    expect(st.DUST).toBe('out_of_band');
    expect(st.IN4).toBe('limit');
  });
  it('rejects a malformed address and never calls CoinGecko', async () => {
    const { d, db } = deps();
    expect((await myDocket(d, 'not-a-wallet', 'ip')).code).toBe(400);
    expect((db.prepare(`SELECT COUNT(*) n FROM calls WHERE family='wallet_balances'`).get() as { n: number }).n).toBe(0);
  });
  it('rate limit: per visitor per hour', async () => {
    const { d } = deps();
    d.walletViewsPerIpHour = 1;
    expect((await myDocket(d, WALLET, 'same')).code).toBe(200);
    d.now = () => new Date('2026-12-12T05:30:00.000Z');
    expect((await myDocket(d, WALLET, 'same')).code).toBe(429);
  });
});

describe('count me (signMessage, no transaction)', () => {
  const kp = generateKeyPairSync('ed25519');
  const raw = kp.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const wallet = b58encode(raw);
  it('a real ed25519 signature over the issued message counts; a wrong one does not', () => {
    const { d, db } = deps();
    expect(issueNonce(d, wallet).code).toBe(400); // not looked up yet: no nonce is minted for arbitrary strings
    db.prepare(`INSERT INTO wallet_views (wallet, call_id, at, ip_h, result_json) VALUES (?,?,?,?,?)`).run(wallet, 'c', '2026-12-12T05:00:00.000Z', 'h', '{}');
    const nonce = (issueNonce(d, wallet).body as any).nonce as string; // eslint-disable-line @typescript-eslint/no-explicit-any
    const msg = Buffer.from(countMessage(wallet, nonce), 'utf8');
    const bad = sign(null, Buffer.from('something else'), kp.privateKey).toString('base64');
    expect(countMe(d, wallet, bad).code).toBe(400);
    expect((db.prepare(`SELECT sig_verified v FROM seen_wallets WHERE wallet=?`).get(wallet) as { v: number }).v).toBe(0);
    const good = sign(null, msg, kp.privateKey).toString('base64');
    expect(countMe(d, wallet, good).code).toBe(200);
    expect((db.prepare(`SELECT sig_verified v FROM seen_wallets WHERE wallet=?`).get(wallet) as { v: number }).v).toBe(1);
    // the nonce is single use
    expect(countMe(d, wallet, good).code).toBe(400);
  });
  it('a signature by another key never counts for this address', () => {
    const { d } = deps();
    const nonce = (issueNonce(d, wallet).body as any).nonce as string; // eslint-disable-line @typescript-eslint/no-explicit-any
    const other = generateKeyPairSync('ed25519');
    expect(countMe(d, wallet, sign(null, Buffer.from(countMessage(wallet, nonce)), other.privateKey).toString('base64')).code).toBe(400);
  });
});

describe('admission only takes pools on DEXes that publish liquidity events (found live: an Orca pool degraded the ledger)', () => {
  const pool = (addr: string, dex: string, reserve: number, base: string) => ({ attributes: { address: addr, name: 'X / SOL', reserve_in_usd: String(reserve), volume_usd: { h24: '1' }, fdv_usd: '1' }, relationships: { base_token: { data: { id: `solana_${base}` } }, dex: { data: { id: dex } } } });
  const mkDeps = (data: unknown[]) => {
    const { d, db } = deps();
    const id = cid();
    put(db, id, { data }, { family: 'token_pools', path: '/x' });
    d.cfg = { ...FORMS.admission, dexes: ['pumpswap', 'meteora-damm-v2', 'meteora-dlmm-pro'] };
    d.cg = { ...d.cg, tokenPools: async () => ({ id, ok: true, status: 200, body: { data } }) as never };
    return { d, db };
  };
  const MINT = 'M'.repeat(40);
  it('a token whose only pool is on Orca gets a labelled PREVIEW and is never added to the watch list', async () => {
    const { admit } = await import('../src/worker/ctl.js');
    const { d, db } = mkDeps([pool('OrcaPool' + '1'.repeat(30), 'orca', 500_000, MINT)]);
    const r = await admit(d, MINT, 'ip');
    expect((r.body as any).status).toBe('preview'); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect((r.body as any).reason).toBe('dex_unsupported'); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect((r.body as any).reason_text).toMatch(/orca.*no liquidity events/); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(db.prepare(`SELECT COUNT(*) n FROM tokens`).get()).toEqual({ n: 0 });
  });
  it('with a supported pool as well, the supported one is chosen even if the Orca pool is bigger', async () => {
    const { admit } = await import('../src/worker/ctl.js');
    const M2 = 'N'.repeat(40); // a fresh mint: previews are cached for 60 s per mint
    const { d, db } = mkDeps([pool('OrcaPool' + '1'.repeat(30), 'orca', 900_000, M2), pool('PumpPool' + '2'.repeat(30), 'pumpswap', 40_000, M2)]);
    const r = await admit(d, M2, 'ip');
    expect((r.body as any).status).toBe('admitted'); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect((r.body as any).dex).toBe('pumpswap'); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect((db.prepare(`SELECT pool FROM tokens WHERE mint=?`).get(M2) as { pool: string }).pool).toMatch(/^PumpPool/);
  });
});

describe('a wallet admission also applies the reserve band to the POOL it would watch, not only to the token total', () => {
  it('a $1,120 pool of a token whose total reserve is in band is previewed, not admitted', async () => {
    const { admit } = await import('../src/worker/ctl.js');
    const { d, db } = deps();
    const M3 = 'P'.repeat(40);
    const data = [{ attributes: { address: 'TinyPool' + '3'.repeat(30), name: 'W / SOL', reserve_in_usd: '1120', volume_usd: { h24: '1' }, fdv_usd: '1' }, relationships: { base_token: { data: { id: `solana_${M3}` } }, dex: { data: { id: 'pumpswap' } } } }];
    d.cfg = { ...FORMS.admission, dexes: ['pumpswap'] };
    d.cg = { ...d.cg, tokenPools: async () => ({ id: 'c_x', ok: true, status: 200, body: { data } }) as never };
    const r = await admit(d, M3, 'ip', { via: 'wallet', band: d.band });
    expect((r.body as any).reason).toBe('out_of_band'); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(db.prepare(`SELECT COUNT(*) n FROM tokens`).get()).toEqual({ n: 0 });
  });
});
