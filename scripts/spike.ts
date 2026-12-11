// P1a SDK spike — proves every CoinGecko family Docket depends on with REAL calls and answers the
// spec's UNVERIFIED items (a)–(n). Raw responses → evidence/spike/, a machine summary →
// evidence/spike/results.json; docs/SPIKE.md is written from that file (never from memory).
//
//   set -a; . ~/.config/coingecko/coingecko.env; . ~/.config/docket/llm.env; set +a
//   npx tsx scripts/spike.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { Cg, loadApiKey, type CallResult, type Family } from '../src/lib/cg.js';
import { openDb } from '../src/lib/db.js';
import { fetchUniverse } from './pick_universe.js';

const OUT = 'evidence/spike';
mkdirSync(OUT, { recursive: true });
const db = openDb(process.env.DOCKET_DB ?? 'data/spike.db');
let n = 0;
const save = (label: string, r: CallResult) => {
  n++;
  writeFileSync(
    `${OUT}/${String(n).padStart(3, '0')}-${r.family}-${label}.json`,
    JSON.stringify({ call_id: r.id, path: r.path, params: r.params, status: r.status, fetched_at: r.fetchedAt, latency_ms: r.latencyMs, headers: r.headers, body_sha256: r.sha256, body: r.body }, null, 2),
  );
};
const cg = new Cg({ apiKey: loadApiKey(), db, minGapMs: 250 });
const R: Record<string, unknown> = { started_at: new Date().toISOString() };
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

async function keyUsed(): Promise<number> {
  const k = await cg.key();
  return (k.body as Json).current_total_monthly_calls as number;
}

/** /key delta around one call, repeated; the key is SHARED with sibling entries so we keep the MIN. */
async function creditDelta(label: string, family: Family, fn: () => Promise<CallResult>, reps = 3) {
  const deltas: number[] = [];
  let last: CallResult | undefined;
  for (let i = 0; i < reps; i++) {
    const a = await keyUsed();
    last = await fn();
    // the /key counter may lag; wait briefly before reading it back
    await new Promise((r) => setTimeout(r, 1500));
    const b = await keyUsed();
    deltas.push(b - a);
  }
  return { label, family, deltas, min: Math.min(...deltas), status: last?.status };
}

// ---------------------------------------------------------------- (b) /key itself
const k0 = await cg.key();
save('before', k0);
const k1 = await cg.key();
R.key_call_cost = (k1.body as Json).current_total_monthly_calls - (k0.body as Json).current_total_monthly_calls;
R.key_plan = { plan: (k0.body as Json).plan, rpm: (k0.body as Json).rate_limit_request_per_minute, monthly: (k0.body as Json).monthly_call_credit, used_before: (k0.body as Json).current_total_monthly_calls };

// ---------------------------------------------------------------- universe (megafilter, pre-registered)
const uni = await fetchUniverse(cg);
uni.responses.forEach((r) => writeFileSync(`${OUT}/megafilter-page-${r.page}.json`, JSON.stringify(r.body, null, 2)));
const pools = uni.picked.pools;
R.universe = {
  megafilter_rows: uni.responses.reduce((a, r) => a + r.body.data.length, 0),
  picked: pools.length,
  skipped: uni.picked.skipped,
  dexes: Object.entries(pools.reduce<Record<string, number>>((m, p) => ((m[p.dex] = (m[p.dex] ?? 0) + 1), m), {})),
  reserve_range: [Math.min(...pools.map((p) => p.reserve_in_usd)), Math.max(...pools.map((p) => p.reserve_in_usd))],
};
writeFileSync(`${OUT}/universe-picked.json`, JSON.stringify(uni.picked, null, 2));
if (pools.length < 5) throw new Error(`universe too small: ${pools.length}`);

// ---------------------------------------------------------------- (a)(e)(k) pools/multi
const addrs = pools.map((p) => p.pool);
const multiAll = await cg.poolsMulti(addrs.slice(0, 50));
save('all', multiAll);
const mrows = ((multiAll.body as Json).data ?? []) as Json[];
R.pools_multi = {
  status: multiAll.status,
  requested: Math.min(50, addrs.length),
  returned: mrows.length,
  has_base_token_price_usd: mrows.filter((d) => d.attributes?.base_token_price_usd != null).length,
  has_reserve_in_usd: mrows.filter((d) => d.attributes?.reserve_in_usd != null).length,
  attribute_keys: Object.keys(mrows[0]?.attributes ?? {}),
  headers: multiAll.headers,
};
// (e) cache behaviour: same call twice, 2 s apart
await new Promise((r) => setTimeout(r, 2000));
const multiAgain = await cg.poolsMulti(addrs.slice(0, 50));
R.cache = {
  first: { sha: multiAll.sha256, headers: multiAll.headers, latency_ms: multiAll.latencyMs },
  second_2s_later: { sha: multiAgain.sha256, headers: multiAgain.headers, latency_ms: multiAgain.latencyMs },
  identical_body: multiAll.sha256 === multiAgain.sha256,
};

// ---------------------------------------------------------------- (b)(k) credits per family via /key deltas
const sample = pools[0]!;
const deltas = [];
deltas.push(await creditDelta('pools_multi x1', 'pools_multi', () => cg.poolsMulti([sample.pool])));
deltas.push(await creditDelta(`pools_multi x${Math.min(50, addrs.length)}`, 'pools_multi', () => cg.poolsMulti(addrs.slice(0, 50))));
deltas.push(await creditDelta('liquidity_events', 'liquidity_events', () => cg.liquidityEvents(sample.pool, { volume_in_usd_greater_than: 1000 })));
deltas.push(await creditDelta('token_info', 'token_info', () => cg.tokenInfo(sample.base_mint)));
deltas.push(await creditDelta('top_holders', 'top_holders', () => cg.topHolders(sample.base_mint)));
deltas.push(await creditDelta('token_pools', 'token_pools', () => cg.tokenPools(sample.base_mint)));
deltas.push(await creditDelta('megafilter', 'megafilter', () => cg.megafilter({ networks: 'solana', page: 1 })));
R.credit_deltas = deltas;

// ---------------------------------------------------------------- (c)(g)(m) liquidity_events across the universe
type Ev = { id: string; attributes: Json };
const evFiltered: Record<string, Ev[]> = {};
const evUnfiltered: Record<string, Ev[]> = {};
const evStatus: Record<string, number> = {};
for (const p of pools) {
  const f = await cg.liquidityEvents(p.pool, { volume_in_usd_greater_than: 1000, per_page: 50 });
  evStatus[p.pool] = f.status;
  evFiltered[p.pool] = f.ok ? ((f.body as Json).data ?? []) : [];
  if (p === pools[0] || evFiltered[p.pool]!.length > 0) save(`filtered-${p.symbol.replace(/[^\w]/g, '') || 'x'}`, f);
  const u = await cg.liquidityEvents(p.pool, { per_page: 50 });
  evUnfiltered[p.pool] = u.ok ? ((u.body as Json).data ?? []) : [];
  if (p === pools[0]) save('unfiltered-first', u);
}
const now = Date.now();
const allF = Object.values(evFiltered).flat();
const allU = Object.values(evUnfiltered).flat();
const hasField = (evs: Ev[], f: string) => evs.filter((e) => e.attributes?.[f] != null && e.attributes[f] !== '').length;
const within = (evs: Ev[], h: number) => evs.filter((e) => e.attributes?.block_timestamp && now - Date.parse(e.attributes.block_timestamp) <= h * 3600_000).length;
R.liquidity_events = {
  statuses: Object.entries(evStatus.valueOf()).reduce<Record<string, number>>((m, [, s]) => ((m[String(s)] = (m[String(s)] ?? 0) + 1), m), {}),
  filtered_rows: allF.length,
  unfiltered_rows: allU.length,
  pools_with_filtered_rows: Object.values(evFiltered).filter((v) => v.length).length,
  pools_with_any_rows: Object.values(evUnfiltered).filter((v) => v.length).length,
  fields_present_unfiltered: Object.fromEntries(['block_timestamp', 'tx_hash', 'tx_from_address', 'kind', 'volume_in_usd', 'block_number', 'base_token_amount', 'quote_token_amount'].map((f) => [f, `${hasField(allU, f)}/${allU.length}`])),
  attribute_keys: Object.keys(allU[0]?.attributes ?? {}),
  kinds_filtered: allF.reduce<Record<string, number>>((m, e) => ((m[e.attributes.kind] = (m[e.attributes.kind] ?? 0) + 1), m), {}),
  filtered_ge1000_last_6h: within(allF, 6),
  filtered_ge1000_last_24h: within(allF, 24),
  oldest_filtered_seen: allF.map((e) => e.attributes.block_timestamp).sort()[0] ?? null,
  newest_filtered_seen: allF.map((e) => e.attributes.block_timestamp).sort().at(-1) ?? null,
  per_dex: Object.fromEntries(
    [...new Set(pools.map((p) => p.dex))].map((dex) => {
      const ps = pools.filter((p) => p.dex === dex);
      return [dex, { pools: ps.length, pools_with_any_rows: ps.filter((p) => evUnfiltered[p.pool]!.length).length, pools_with_ge1000_rows: ps.filter((p) => evFiltered[p.pool]!.length).length }];
    }),
  ),
};
// event_time lag at fetch time for the freshest events (how stale is the newest indexed row?)
R.index_freshness_newest_unfiltered_s = Math.round((now - Math.max(...allU.map((e) => Date.parse(e.attributes.block_timestamp)).filter(Number.isFinite))) / 1000);

// ---------------------------------------------------------------- (h) order, cursor, id stability
const busiest = pools.slice().sort((a, b) => evUnfiltered[b.pool]!.length - evUnfiltered[a.pool]!.length)[0]!;
const p1 = await cg.liquidityEvents(busiest.pool, { per_page: 5 });
save('cursor-p1', p1);
const cursor = (p1.body as Json).meta?.next_cursor as string | undefined;
const p2 = cursor ? await cg.liquidityEvents(busiest.pool, { per_page: 5, cursor }) : undefined;
if (p2) save('cursor-p2', p2);
const p1b = await cg.liquidityEvents(busiest.pool, { per_page: 5 });
save('cursor-p1-again', p1b);
const ids = (r?: CallResult) => (((r?.body as Json)?.data ?? []) as Ev[]).map((e) => e.id);
const ts = (r?: CallResult) => (((r?.body as Json)?.data ?? []) as Ev[]).map((e) => e.attributes.block_timestamp);
R.cursor = {
  pool: busiest.pool,
  p1_ids: ids(p1),
  p1_ts: ts(p1),
  next_cursor_present: Boolean(cursor),
  next_cursor_sample: cursor ? `${cursor.slice(0, 24)}…(${cursor.length} chars)` : null,
  p2_ids: ids(p2),
  p2_ts: ts(p2),
  overlap_p1_p2: ids(p1).filter((i) => ids(p2).includes(i)).length,
  p1_again_ids: ids(p1b),
  ids_stable_on_refetch: ids(p1b).filter((i) => ids(p1).includes(i)).length,
  order_desc_by_time: ts(p1).every((t, i, a) => i === 0 || Date.parse(a[i - 1]!) >= Date.parse(t)),
};

// ---------------------------------------------------------------- (l2) token info: authorities across all mints
const auth = { mint_authority: {} as Record<string, number>, freeze_authority: {} as Record<string, number> };
const infoKeys = new Set<string>();
const repr = (v: unknown) => (v === null ? 'null' : v === undefined ? 'absent' : typeof v === 'string' ? (v === 'no' || v === 'yes' ? `"${v}"` : 'address-string') : typeof v);
let infoOk = 0;
for (const [i, p] of pools.entries()) {
  const r = await cg.tokenInfo(p.base_mint);
  if (i < 2) save(`info-${p.symbol.replace(/[^\w]/g, '') || 'x'}`, r);
  if (!r.ok) continue;
  infoOk++;
  const a = (r.body as Json).data?.attributes ?? {};
  Object.keys(a).forEach((k) => infoKeys.add(k));
  for (const f of ['mint_authority', 'freeze_authority'] as const) auth[f][repr(a[f])] = (auth[f][repr(a[f])] ?? 0) + 1;
}
R.token_info = { ok: infoOk, of: pools.length, authorities: auth, attribute_keys: [...infoKeys] };

// ---------------------------------------------------------------- (d) top_holders freshness
const th = [];
for (const p of pools.slice(0, 3)) {
  const r = await cg.topHolders(p.base_mint);
  save(`holders-${p.symbol.replace(/[^\w]/g, '') || 'x'}`, r);
  const a = (r.body as Json).data?.attributes ?? {};
  th.push({ mint: p.base_mint, status: r.status, keys: Object.keys(a), last_updated_at: a.last_updated_at ?? null, holders: (a.holders ?? []).length, first_holder_keys: Object.keys(a.holders?.[0] ?? {}) });
}
R.top_holders = th;

// ---------------------------------------------------------------- (l) tokens/{a}/pools page 1 vs universe pool
const tp = [];
for (const p of pools.slice(0, 10)) {
  const r = await cg.tokenPools(p.base_mint);
  if (tp.length === 0) save('token-pools-first', r);
  const rows = ((r.body as Json).data ?? []) as Json[];
  const withRes = rows.filter((d) => d.attributes?.reserve_in_usd != null);
  const top = withRes.slice().sort((a, b) => Number(b.attributes.reserve_in_usd) - Number(a.attributes.reserve_in_usd))[0];
  tp.push({ mint: p.base_mint, status: r.status, rows: rows.length, rows_with_reserve: withRes.length, contains_universe_pool: rows.some((d) => d.attributes?.address === p.pool), highest_reserve_pool: top?.attributes?.address ?? null, highest_is_first_row: top ? rows[0]?.attributes?.address === top.attributes.address : null });
}
R.token_pools = tp;

// ---------------------------------------------------------------- (j) wallet balances (an arbitrary active wallet)
const someWallet = allU.find((e) => e.attributes?.tx_from_address)?.attributes.tx_from_address as string | undefined;
if (someWallet) {
  const r = await cg.walletBalances(someWallet, { networks: 'solana' });
  save('wallet-balances', r);
  const rows = ((r.body as Json).data ?? []) as Json[];
  R.wallet_balances = { wallet: someWallet, status: r.status, rows: Array.isArray(rows) ? rows.length : typeof rows, first_row: Array.isArray(rows) ? rows[0] : rows, error: r.ok ? null : r.rawText.slice(0, 300) };
}

// ---------------------------------------------------------------- (i)(n) Solana RPC: getTransaction + CORS + account keys
const RPCS = ['https://api.mainnet-beta.solana.com', 'https://solana-rpc.publicnode.com'];
const removes = allU.filter((e) => e.attributes.kind === 'remove').slice(0, 5);
const rpcRes: Json[] = [];
for (const url of RPCS) {
  const sig = (removes[0] ?? allU[0])?.attributes.tx_hash;
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }] });
  const t0 = performance.now();
  let status = 0, ok = false, err: string | null = null, acao: string | null = null, preflight: Json = null;
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://docket.example' }, body });
    status = res.status;
    acao = res.headers.get('access-control-allow-origin');
    const j = (await res.json()) as Json;
    ok = Boolean(j.result);
    err = j.error ? JSON.stringify(j.error).slice(0, 200) : null;
    const pf = await fetch(url, { method: 'OPTIONS', headers: { origin: 'https://docket.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } });
    preflight = { status: pf.status, allow_origin: pf.headers.get('access-control-allow-origin'), allow_headers: pf.headers.get('access-control-allow-headers') };
  } catch (e) {
    err = String(e);
  }
  rpcRes.push({ url, status, ok, err, latency_ms: Math.round(performance.now() - t0), cors_allow_origin: acao, preflight });
}
R.rpc = rpcRes;
const rpcUrl = rpcRes.find((r) => r.ok)?.url ?? RPCS[0];
const nRes: Json[] = [];
const poolByAddr = new Map(pools.map((p) => [p.pool, p]));
for (const [pool, evs] of Object.entries(evUnfiltered)) {
  for (const e of evs.filter((x) => x.attributes.kind === 'remove')) {
    if (nRes.length >= 5) break;
    const p = poolByAddr.get(pool)!;
    const res = await fetch(rpcUrl!, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [e.attributes.tx_hash, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }] }) });
    const j = (await res.json()) as Json;
    const tx = j.result;
    if (!tx) { nRes.push({ sig: e.attributes.tx_hash, found: false, err: j.error ?? null }); continue; }
    const keys: string[] = [
      ...tx.transaction.message.accountKeys.map((k: Json) => (typeof k === 'string' ? k : k.pubkey)),
      ...((tx.meta?.loadedAddresses?.writable ?? []) as string[]),
      ...((tx.meta?.loadedAddresses?.readonly ?? []) as string[]),
    ];
    const pre = (tx.meta?.preTokenBalances ?? []) as Json[];
    const post = (tx.meta?.postTokenBalances ?? []) as Json[];
    const deltas = post.map((q) => {
      const p0 = pre.find((x) => x.accountIndex === q.accountIndex);
      return { mint: q.mint, owner: q.owner, delta: Number(q.uiTokenAmount.uiAmountString) - Number(p0?.uiTokenAmount.uiAmountString ?? 0) };
    });
    const near = (a: number, b: number) => Math.abs(Math.abs(a) - Math.abs(b)) <= Math.max(1e-6, Math.abs(b) * 1e-6);
    const baseAmt = Number(e.attributes.base_token_amount);
    const quoteAmt = Number(e.attributes.quote_token_amount);
    nRes.push({
      sig: e.attributes.tx_hash,
      found: true,
      block_time_rpc: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null,
      block_timestamp_cg: e.attributes.block_timestamp,
      slot_rpc: tx.slot,
      block_number_cg: e.attributes.block_number,
      pool_in_keys: keys.includes(pool),
      base_mint_in_keys_or_balances: keys.includes(p.base_mint) || deltas.some((d) => d.mint === p.base_mint),
      quote_mint_in_keys_or_balances: keys.includes(p.quote_mint) || deltas.some((d) => d.mint === p.quote_mint),
      pool_owned_vault_deltas: deltas.filter((d) => d.owner === pool).length,
      base_amount_matches_a_delta: deltas.some((d) => d.mint === p.base_mint && near(d.delta, baseAmt)),
      quote_amount_matches_a_delta: deltas.some((d) => d.mint === p.quote_mint && near(d.delta, quoteAmt)),
      dex: p.dex,
    });
  }
  if (nRes.length >= 5) break;
}
R.chain_check = nRes;

// ---------------------------------------------------------------- (f) model ids accept a tool-use call
const anthropicKey = process.env.ANTHROPIC_API_KEY;
const models: Json[] = [];
if (anthropicKey) {
  const ai = new Anthropic({ apiKey: anthropicKey, maxRetries: 0 });
  for (const model of ['claude-sonnet-5-5', 'claude-haiku-5-5']) {
    try {
      const m = await ai.messages.create({
        model,
        max_tokens: 200,
        tools: [{ name: 'get_liquidity_events', description: 'Fetch liquidity events for a Solana pool', input_schema: { type: 'object', properties: { pool: { type: 'string' } }, required: ['pool'] } }],
        tool_choice: { type: 'any' },
        messages: [{ role: 'user', content: `Check liquidity events for pool ${sample.pool}.` }],
      });
      const tu = m.content.find((c) => c.type === 'tool_use') as Json;
      models.push({ model, ok: true, stop_reason: m.stop_reason, tool_use: tu ? { name: tu.name, input: tu.input } : null, usage: m.usage, resolved_model: m.model });
    } catch (e) {
      models.push({ model, ok: false, error: String(e).slice(0, 300) });
    }
  }
} else models.push({ ok: false, error: 'ANTHROPIC_API_KEY not loaded' });
R.models = models;

// ---------------------------------------------------------------- (b) totals
const kEnd = await cg.key();
save('after', kEnd);
R.key_used_after = (kEnd.body as Json).current_total_monthly_calls;
R.key_delta_whole_spike = (kEnd.body as Json).current_total_monthly_calls - (k0.body as Json).current_total_monthly_calls;
R.docket_local_count = cg.counts;
R.docket_local_credits = Object.values(cg.counts).reduce((a, c) => a + c.credits, 0);
R.docket_local_calls = Object.values(cg.counts).reduce((a, c) => a + c.calls, 0);
R.finished_at = new Date().toISOString();
writeFileSync(`${OUT}/results.json`, JSON.stringify(R, null, 2));
console.log(JSON.stringify({ calls: R.docket_local_calls, credits: R.docket_local_credits, key_delta: R.key_delta_whole_spike }, null, 0));
