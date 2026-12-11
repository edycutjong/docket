// Differ — pure functions. (prevSnapshot, nextSnapshot) → which pools to *check* with one
// liquidity_events call. A reserve move only decides WHEN to look, never WHAT to file:
// a filing says "liquidity removed/added" only for an event row with kind=remove|add.

export interface PoolSnap {
  pool: string;
  reserve_in_usd: number;
  base_token_price_usd: number;
  at: string; // ISO
}

/**
 * Price-adjusted reserve move (architecture.md, pre-registered):
 *   |Δreserve_in_usd − 0.5 · reserve_in_usd · Δbase_token_price_usd%|
 * A two-sided pool's USD reserve moves with price alone (≈ half of it is the base token);
 * subtracting that crude price effect leaves the part a liquidity add/remove would explain.
 */
export function priceAdjustedMove(prev: PoolSnap, next: PoolSnap): number {
  if (!(prev.reserve_in_usd > 0) || !(prev.base_token_price_usd > 0)) return 0;
  const dReserve = next.reserve_in_usd - prev.reserve_in_usd;
  const dPricePct = (next.base_token_price_usd - prev.base_token_price_usd) / prev.base_token_price_usd;
  return Math.abs(dReserve - 0.5 * prev.reserve_in_usd * dPricePct);
}

export interface TriggerOpts {
  liqEventUsd: number;
  cooldownS: number;
  budgetLeft: number;
}

/** Pools whose move crossed liq_event_usd, outside cooldown, largest moves first, capped by budget. */
export function triggers(
  prev: Map<string, PoolSnap>,
  next: PoolSnap[],
  lastChecked: Map<string, number>,
  nowMs: number,
  o: TriggerOpts,
): { pool: string; move: number }[] {
  const out: { pool: string; move: number }[] = [];
  for (const n of next) {
    const p = prev.get(n.pool);
    if (!p) continue;
    const move = priceAdjustedMove(p, n);
    if (move < o.liqEventUsd) continue;
    const last = lastChecked.get(n.pool);
    if (last !== undefined && nowMs - last < o.cooldownS * 1000) continue;
    out.push({ pool: n.pool, move });
  }
  out.sort((a, b) => b.move - a.move);
  return out.slice(0, Math.max(0, o.budgetLeft));
}

/** Parse a CoinGecko decimal string (may carry 70+ digits) to a JS number for COMPARISON only. */
export const num = (s: string | number | null | undefined): number => (s == null || s === '' ? NaN : Number(s));

/**
 * Paces a per-day call budget (LIQ-1 trigger_budget_per_day covers trigger checks, their
 * +60/+120/+240 s rechecks and the diagnostic probe) so an always-on worker never goes blind
 * for the rest of the day: refill = budget / 86,400 s, burst = `burst` tokens.
 */
export class TokenBucket {
  private tokens: number;
  private last: number;
  constructor(
    private perDay: number,
    private burst: number,
    now: number,
  ) {
    this.tokens = burst;
    this.last = now;
  }
  private refill(now: number) {
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 86_400_000) * this.perDay);
    this.last = now;
  }
  available(now: number): number {
    this.refill(now);
    return Math.floor(this.tokens);
  }
  take(now: number): boolean {
    this.refill(now);
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}
