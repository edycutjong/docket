# SPIKE — CoinGecko SDK + Solana + model ids, measured 2026-12-11 20:09–20:30 UTC

Every number below comes from a file in `evidence/spike/` that a script in `scripts/` wrote. Nothing is
estimated unless it says so.

| Script | Output |
|---|---|
| `scripts/spike.ts` | `evidence/spike/results.json` + raw responses `evidence/spike/0NN-*.json` |
| `scripts/spike_coverage.ts` | `evidence/spike/coverage.json` (DEX coverage), `evidence/spike/credits.json` (credits per call) |
| `scripts/spike_rate.ts` | `evidence/spike/rate.json` (look-back event count on the final universe; context only) |
| `scripts/spike_models.ts` | `evidence/spike/models.json` (tool use with `tool_choice: auto`) |

All CoinGecko calls go through `src/lib/cg.ts`, which calls the official SDK `@coingecko/coingecko-typescript`
9.1.0 (`maxRetries: 0`, so the SDK never retries a call our credit counter didn't see). It stores each raw body
gzip'd with its sha256 in the `calls` table.

## SDK methods proven with real calls (HTTP 200, real Solana data)

| Family | SDK method | Result |
|---|---|---|
| megafilter | `client.onchain.pools.megafilter.get` | 20 rows/page; filters `networks`, `dexes`, `reserve_in_usd_min/max`, `h24_volume_usd_min`, `holder_count_min`, `sort=h24_tx_count_desc` all accepted |
| pools/multi | `client.onchain.networks.pools.multi.getAddresses` | 38 of 38 pools returned in one call in the spike (the live worker later fetched its 50-pool universe the same way) |
| liquidity_events | `client.onchain.networks.pools.liquidityEvents.get` | open on this key; rows on covered DEXes, HTTP 400 elsewhere (see (m)) |
| token info | `client.onchain.networks.tokens.info.get` | 38/38 HTTP 200 |
| top_holders | `client.onchain.networks.tokens.topHolders.get` | 3/3 HTTP 200, 10 holders each |
| token pools | `client.onchain.networks.tokens.pools.get` | 10/10 HTTP 200 |
| wallet balances | `client.onchain.wallets.balances.get` | HTTP 200 |
| dexes | `client.onchain.networks.dexes.get` | 40 Solana DEXes listed |
| key | `client.key.get` | plan "Other", 500 rpm, 500,000 monthly credits |

## Answers to the spec's UNVERIFIED items

**(a) Liquidity-event fields; `base_token_price_usd` in `pools/multi`.** Event attributes, exactly: `block_number,
tx_hash, tx_from_address, block_timestamp, kind, base_token_address, base_token_amount, quote_token_address,
quote_token_amount, base_token_price_in_usd, quote_token_price_in_usd, volume_in_usd`. All 44 rows had every
field set. `pools/multi` carries `base_token_price_usd` and `reserve_in_usd` on 38/38 rows, plus
`locked_liquidity_percentage`, so the price-adjusted trigger formula is computable. Note: `volume_in_usd` arrives as a
decimal string with 70+ digits (e.g. `13553.9001631514953560388953…`). The Clerk must format it from the string and
never print a float.

**(b) Credits per call.** The key is shared with three other entries, and their traffic showed up as
**≈1.0–1.4 credits/s of background** in idle windows. So single-call `/key` deltas (3–5 in `results.json`) are noise.
The burst method (`credits.json`: 20 calls between two `/key` reads, background subtracted) measured:

| Call | est. credits/call |
|---|---|
| `/key` itself | **1.08**, so `/key` is billed; Docket counts it as 1 |
| `liquidity_events` | 0.82 |
| `pools/multi`, 1 address | 0.90 |
| `pools/multi`, 38 addresses | 1.01 |
| `liquidity_events` answered HTTP 400 (untracked DEX) | −0.11, i.e. **not billed** |

Read: **≈1 credit per call for every family**, and `pools/multi` is billed **per call, not per address** (the
complexity.md §6 per-address risk does not occur). `src/lib/cg.ts` counts 1 per successful call and 1 per `/key`.

**(c) Is `liquidity_events` allowed on this key?** Yes (HTTP 200 with rows).

**(d) `top_holders` freshness.** Each response has `last_updated_at`, which lay 14–29 s before the fetch time in the 3 spike calls
(e.g. `2026-12-11T20:10:58.774Z`); `token info` carries no such field. Holder rows carry `rank, address, label, amount, percentage, value`.

**(e) Cache behaviour.** `pools/multi` answers `cache-control: max-age=30, public, must-revalidate, s-maxage=10`.
An identical call 2 s later was a Cloudflare `HIT` (`age: 2`, identical body sha256, 11 ms vs 401 ms). The worker's
60 s snapshots always miss that 10 s edge cache.

**(f) Model ids accept tool use.** `claude-haiku-5-5` returned `stop_reason: tool_use` with `tool_choice: any`.
`claude-sonnet-5-5` **rejects** `tool_choice: any|tool` (HTTP 400: "not supported for this model"). With
`tool_choice: auto`, both ids return `stop_reason: tool_use` with the correct tool input (`models.json`). Consequence
for the Investigator: use `tool_choice: auto` and treat "no tool call" as a run outcome, never force the choice.

**(g) Event time → branch (a).** `block_timestamp`, `tx_hash` and `tx_from_address` were present on 44/44 live
Solana rows. For 5/5 remove events re-read from Solana RPC (`getTransaction`), RPC `blockTime` equals CoinGecko
`block_timestamp` to the second, and RPC `slot` equals CoinGecko `block_number`. **`event_time` = CoinGecko
`block_timestamp` (branch a).** The kill rule is the strict onchain-time reading; the branch (c) amendment is not
needed.

**(h) Order, cursor, id stability.** Rows come newest first (`order_desc_by_time: true`). `meta.next_cursor` is an
opaque 279-char token. Page 2 had 0 overlap with page 1 and continued strictly older. A re-fetch of page 1 returned
the same 5 ids in the same order. Ids are stable and look like `solana_<slot>_<signature>_<n>_<n>`. The Differ walks
the cursor until it reaches rows it has already seen.

**(i) Public Solana RPC.** `api.mainnet-beta.solana.com`: HTTP 403 "Access forbidden" for `getTransaction` from
this host, although CORS headers were present. `solana-rpc.publicnode.com`: HTTP 200, served `getTransaction`
server-side, CORS `access-control-allow-origin: *` with the preflight allowing `content-type`. **Docket uses
publicnode for the server chain check and the browser `/verify` page.** A keyed fallback is only needed if publicnode
throttles (HUMAN-TODO 14 stays open as a contingency).

**(j) Wallet balances.** For an arbitrary active wallet taken from an event's `tx_from_address`, the response returns
`total_value_usd` and a `balances[]` list. Each entry has `address` (the mint), `symbol, decimals, balance_raw,
balance, price_usd, value_usd, total_reserve_in_usd`, so mint, amount and USD are all there.

**(k) `pools/multi` 1 vs N addresses.** See (b): ≈1 credit either way.

**(l) `tokens/{a}/pools` page 1.** For 10/10 sample mints, page 1 contained the universe pool, and every row carried
`reserve_in_usd`. In 8/10 the highest-reserve pool was the first row; in 2/10 it was not. **Docket re-ranks by
`reserve_in_usd` client-side**, as `spec.md` feature 8 already says.

**(l2) Authorities.** Measured over the 38 pools of the *first* (pre-amendment, mixed-DEX) pick. The API returns the
strings `"no"` / `"yes"` or `null`, never an address:

| Field | `"no"` (revoked) | `"yes"` (live) | `null` |
|---|---|---|---|
| `mint_authority` | 27 | 6 | 5 |
| `freeze_authority` | 28 | 5 | 5 |

6/38 (16%) still had a live mint authority. P1b re-reads this on the final all-PumpSwap universe when OPEN-0 cites it,
and decides AUTH-1 then. The share on that universe is not measured here.

**(m) Per-DEX coverage — the big finding.** `liquidity_events` answers **HTTP 400 "Liquidity events are not tracked
for this network or DEX."** on **32** Solana DEXes. Of the 40 listed, 35 had a pool to test; 5 (wavebreak, heaven, zora,
easya-kickstart, memefun) returned no megafilter pool, so they were untested. The 32 include raydium, raydium-clmm, orca, meteora (DLMM),
pancakeswap-v3-solana, byreal, zerofi, humidifi, metadao and pump-fun (bonding curve). It answers HTTP 200 on
exactly **3 of the 35 tested: `pumpswap`, `meteora-damm-v2`, `meteora-dlmm-pro`** (`coverage.json`). Burned/locked LP:
`pools/multi` carries `locked_liquidity_percentage`, so it is available per pool.

**(n) Chain check: are the event's accounts in the transaction?** For 5/5 PumpSwap remove events, `getTransaction`
(jsonParsed, v0) contains the CoinGecko pool address in its account keys. Both mints appear. Exactly 2 token
accounts owned by the pool changed balance. **Both `base_token_amount` and `quote_token_amount` match a token-balance
delta of the right mint, to 1e-6 relative.** So the published grade can be `signature ✓ · time ✓ · amounts ✓` for
PumpSwap events, and the amount-level chain check (build-plan rows 40–50) stays in scope. It is not dropped.

## Universe amendment (the ONE pre-H2 change allowed by architecture.md)

The registered filter (`config/universe.json`, committed before the first data call) asked for the first 50 distinct
base mints from megafilter pages 1–3. The spike found two problems:
1. Pages 1–3 return 60 rows, which yield only 38 distinct non-SOL base mints, short of 50.
2. 15 of those 38 pools sit on DEXes where `liquidity_events` is untracked (HTTP 400). Those pools could never
   produce a LIQ-1 filing.

Amendment, dated in `config/universe.json` → `amendments`: `dexes=pumpswap,meteora-damm-v2,meteora-dlmm-pro`
(build-plan P1a-0 (m) pre-specifies that only covered DEXes enter the filter), and pages continue (max 10) until 50
distinct base mints. Every other value is unchanged: the band, volume, holders and sort. Result: **50 pools, all
PumpSwap** (sorted by 24 h tx count, so PumpSwap fills the top), reserves $21,214–$1,636,972.

## Look-back on the final universe (context only — it does not decide anything)

`rate.json`: across the 50 pools, liquidity events above the $1,000 floor numbered **6 in the trailing 6 h and 9 in
the trailing 24 h**, all `remove`, spread over 6 pools. The pre-registered kill bar is ≥10 events *detected ≤5 min
after onchain time* within 6 h. If the next 6 h look like the last 24, **the kill test is likely to fail**. It runs as
registered anyway; no value was tuned to this number. The widen-once option (HUMAN-TODO 15) is the human's call.

## Spike cost

`results.json`: 202 calls through `cg.fetch`. The local count was 127 credits, before `/key` was known to be billed;
add 45 `/key` calls ≈ 172. `spike_coverage.ts` used about 2 credits for each of 40 DEXes plus 90 calls of bursts, and
`spike_rate.ts` used 50. The account-wide `/key` moved 267 during `spike.ts`, but sibling entries were active at the
same time.
