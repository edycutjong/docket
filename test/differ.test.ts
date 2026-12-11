import { describe, expect, it } from 'vitest';
import { num, priceAdjustedMove, triggers, type PoolSnap } from '../src/lib/differ.js';

const snap = (pool: string, r: number, p: number): PoolSnap => ({ pool, reserve_in_usd: r, base_token_price_usd: p, at: '2026-12-12T00:00:00Z' });

describe('priceAdjustedMove', () => {
  it('is ~0 when the reserve moves only because price moved (half the pool is the base token)', () => {
    // +10% price on a 100k pool → reserve ≈ +5k from price alone
    expect(priceAdjustedMove(snap('a', 100_000, 1), snap('a', 105_000, 1.1))).toBeCloseTo(0, 6);
  });
  it('flags a liquidity removal with flat price', () => {
    expect(priceAdjustedMove(snap('a', 100_000, 1), snap('a', 88_000, 1))).toBe(12_000);
  });
  it('separates a removal hidden inside a price pump', () => {
    // price +10% (≈ +5k), but 7k removed → net −2k; adjusted move = |−2k − 5k| = 7k
    expect(priceAdjustedMove(snap('a', 100_000, 1), snap('a', 98_000, 1.1))).toBeCloseTo(7_000, 6);
  });
  it('returns 0 for a missing/zero previous reserve or price instead of NaN/Infinity', () => {
    expect(priceAdjustedMove(snap('a', 0, 1), snap('a', 5_000, 1))).toBe(0);
    expect(priceAdjustedMove(snap('a', 1000, 0), snap('a', 5_000, 1))).toBe(0);
  });
});

describe('triggers', () => {
  const prev = new Map([
    ['a', snap('a', 100_000, 1)],
    ['b', snap('b', 50_000, 1)],
    ['c', snap('c', 50_000, 1)],
  ]);
  const next = [snap('a', 90_000, 1), snap('b', 47_000, 1), snap('c', 49_500, 1), snap('new', 1, 1)];
  const o = { liqEventUsd: 1000, cooldownS: 180, budgetLeft: 10 };
  it('returns pools over the floor, largest move first, ignoring unseen pools', () => {
    expect(triggers(prev, next, new Map(), 0, o).map((t) => t.pool)).toEqual(['a', 'b']);
  });
  it('respects the per-pool cooldown', () => {
    expect(triggers(prev, next, new Map([['a', 0]]), 179_000, o).map((t) => t.pool)).toEqual(['b']);
    expect(triggers(prev, next, new Map([['a', 0]]), 180_000, o).map((t) => t.pool)).toEqual(['a', 'b']);
  });
  it('checks the largest moves first when the budget is short', () => {
    expect(triggers(prev, next, new Map(), 0, { ...o, budgetLeft: 1 }).map((t) => t.pool)).toEqual(['a']);
  });
});

describe('num', () => {
  it('parses CoinGecko long decimal strings for comparison', () => {
    expect(num('13553.9001631514953560388953250253313936934126945557160557781547125704007691721')).toBeCloseTo(13553.9, 1);
    expect(num(null)).toBeNaN();
  });
});

import { TokenBucket } from '../src/lib/differ.js';
describe('TokenBucket', () => {
  it('starts full at the burst size and refuses when empty', () => {
    const b = new TokenBucket(4000, 3, 0);
    expect([b.take(0), b.take(0), b.take(0), b.take(0)]).toEqual([true, true, true, false]);
  });
  it('refills at perDay / 86400 s and never exceeds the burst', () => {
    const b = new TokenBucket(86_400, 5, 0); // 1 token per second
    for (let i = 0; i < 5; i++) b.take(0);
    expect(b.available(2_000)).toBe(2);
    expect(b.available(1_000_000)).toBe(5);
  });
  it('spends at most perDay + burst over a day of constant demand', () => {
    const b = new TokenBucket(4000, 120, 0);
    let n = 0;
    for (let t = 0; t <= 86_400_000; t += 1000) while (b.take(t)) n++;
    expect(n).toBeLessThanOrEqual(4000 + 120);
    expect(n).toBeGreaterThanOrEqual(4000);
  });
});
