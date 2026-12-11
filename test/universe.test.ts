import { describe, expect, it } from 'vitest';
import { pickUniverse, type MegafilterPage } from '../src/lib/universe.js';

const pool = (addr: string, base: string, reserve: number, dex = 'pumpswap') => ({
  id: `solana_${addr}`,
  attributes: { address: addr, name: addr, reserve_in_usd: String(reserve), base_token_price_usd: '1', pool_created_at: '2026-01-01T00:00:00Z' },
  relationships: { base_token: { data: { id: `solana_${base}` } }, quote_token: { data: { id: 'solana_So11111111111111111111111111111111111111112' } }, dex: { data: { id: dex } } },
});
const tok = (addr: string, symbol: string) => ({ id: `solana_${addr}`, type: 'token', attributes: { address: addr, symbol, name: symbol } });
const cfg = { size: 3, skip_base_mints: { So11111111111111111111111111111111111111112: 'wSOL' }, skip_symbols_regex: '^(W?SOL|USDC|USDT|[a-zA-Z]*SOL)$' };

describe('pickUniverse', () => {
  const page: MegafilterPage = {
    data: [pool('p1', 'A', 100), pool('p2', 'So11111111111111111111111111111111111111112', 999), pool('p3', 'B', 50), pool('p4', 'A', 300), pool('p5', 'J', 70), pool('p6', 'C', 10), pool('p7', 'D', 10)],
    included: [tok('A', 'AAA'), tok('B', 'BBB'), tok('C', 'CCC'), tok('D', 'DDD'), tok('J', 'JITOSOL')],
  };
  const r = pickUniverse([{ callId: 'c_1', page: 1, body: page }], cfg);
  it('takes the first N distinct base mints in megafilter order', () => {
    expect(r.pools.map((p) => p.base_mint)).toEqual(['A', 'B', 'C']);
  });
  it('keeps the highest-reserve pool per mint but the first-seen rank', () => {
    expect(r.pools[0]).toMatchObject({ pool: 'p4', reserve_in_usd: 300, megafilter_rank: 1 });
  });
  it('skips SOL / LST bases with a recorded reason', () => {
    expect(r.skipped.map((s) => s.reason)).toEqual(['base is wSOL', 'symbol JITOSOL matches skip regex']);
  });
});
