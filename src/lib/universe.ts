// Universe selection — deterministic, pre-registered (config/universe.json).
export interface MegafilterPool {
  id: string;
  attributes: { address: string; name: string; reserve_in_usd: string | null; base_token_price_usd: string; pool_created_at: string };
  relationships: { base_token?: { data?: { id?: string } }; quote_token?: { data?: { id?: string } }; dex?: { data?: { id?: string } } };
}
export interface MegafilterIncluded {
  id?: string;
  type?: string;
  attributes?: { address?: string; symbol?: string; name?: string };
}
export interface MegafilterPage {
  data: MegafilterPool[];
  included?: MegafilterIncluded[];
}
export interface UniversePool {
  pool: string;
  base_mint: string;
  quote_mint: string;
  symbol: string;
  name: string;
  dex: string;
  reserve_in_usd: number;
  megafilter_rank: number;
  call_id: string;
}
export interface UniverseCfg {
  size: number;
  skip_base_mints: Record<string, string>;
  skip_symbols_regex: string;
}

/** "solana_<addr>" → "<addr>" */
export const stripNet = (id: string | undefined) => (id ?? '').replace(/^solana_/, '');

export function pickUniverse(pages: { callId: string; page: number; body: MegafilterPage }[], cfg: UniverseCfg) {
  const symbolRe = new RegExp(cfg.skip_symbols_regex);
  const tokens = new Map<string, { symbol: string; name: string }>();
  for (const p of pages)
    for (const inc of p.body.included ?? [])
      if (inc.type === 'token' && inc.attributes?.address)
        tokens.set(inc.attributes.address, { symbol: inc.attributes.symbol ?? '', name: inc.attributes.name ?? '' });

  // Pass 1: candidate pools in megafilter order, grouped by base mint.
  const order: string[] = [];
  const best = new Map<string, UniversePool>();
  const skipped: { pool: string; base_mint: string; symbol: string; reason: string }[] = [];
  let rank = 0;
  for (const p of pages)
    for (const d of p.body.data) {
      rank++;
      const base = stripNet(d.relationships.base_token?.data?.id);
      const quote = stripNet(d.relationships.quote_token?.data?.id);
      const t = tokens.get(base) ?? { symbol: '', name: '' };
      const reason = cfg.skip_base_mints[base]
        ? `base is ${cfg.skip_base_mints[base]}`
        : symbolRe.test(t.symbol)
          ? `symbol ${t.symbol} matches skip regex`
          : null;
      if (reason) {
        skipped.push({ pool: d.attributes.address, base_mint: base, symbol: t.symbol, reason });
        continue;
      }
      const cand: UniversePool = {
        pool: d.attributes.address,
        base_mint: base,
        quote_mint: quote,
        symbol: t.symbol,
        name: t.name,
        dex: d.relationships.dex?.data?.id ?? '',
        reserve_in_usd: Number(d.attributes.reserve_in_usd ?? 0),
        megafilter_rank: rank,
        call_id: p.callId,
      };
      const prev = best.get(base);
      if (!prev) {
        order.push(base);
        best.set(base, cand);
      } else if (cand.reserve_in_usd > prev.reserve_in_usd) {
        best.set(base, { ...cand, megafilter_rank: prev.megafilter_rank });
      }
    }
  const pools = order.slice(0, cfg.size).map((m) => best.get(m)!);
  return { pools, skipped };
}
