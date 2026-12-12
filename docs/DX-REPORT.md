# DX report — building on the CoinGecko On-Chain API (SDK 9.1.0) in one day

Written for the CoinGecko team and for anyone reading the repo. Source: the spike on 2026-12-11 20:09–20:30 UTC
([`SPIKE.md`](SPIKE.md), raw files in `evidence/spike/`) plus what the live ledger stored afterwards
(`calls` table, 2026-12-12). Every number here comes from those files. Where we do not know the cause we say so.

## What worked

- **The official SDK covers every endpoint we used** (`client.onchain.pools.megafilter.get`, `…networks.pools.multi.getAddresses`,
  `…liquidityEvents.get`, `…tokens.info.get`, `…tokens.topHolders.get`, `…tokens.pools.get`, `…wallets.balances.get`,
  `…dexes.get`, `client.key.get`). All returned HTTP 200 with real Solana data in the spike (the one exception is the wallet-trades window, below, which was our request).
  We set `maxRetries: 0` so our own credit counter sees every call.
- **`pools/multi` is one call for many pools**: 50 of 50 pools came back in a single call, and the burst measurement put
  it at about 1 credit per call whether 1 or 38 addresses were requested.
- **`liquidity_events` rows are complete**: all 44 rows in the spike had all 12 fields set, newest first, with a stable
  cursor (page 2 had 0 overlap with page 1; a re-fetch returned the same ids in the same order). `block_timestamp` equalled
  the RPC `blockTime` to the second and `block_number` equalled the RPC slot on 5 of 5 events re-read from Solana.
- **Amounts reconcile to the chain**: for 5 of 5 PumpSwap removals, both `base_token_amount` and `quote_token_amount`
  matched a pool token-account balance delta to 1e-6 relative. That is what lets a filing say "amounts ✓ on chain".
- **`top_holders` and `token info` were fresh**: `last_updated_at` was within seconds of the fetch.

## What cost us time

| Finding | Evidence | What we did |
|---|---|---|
| **`liquidity_events` is tracked on 3 of the 35 Solana DEXes we could test** (`pumpswap`, `meteora-damm-v2`, `meteora-dlmm-pro`); the other 32 answer HTTP 400 "Liquidity events are not tracked for this network or DEX." | `evidence/spike/coverage.json` | Restricted the watch list to the three covered DEXes before the first data call. A coverage flag on the `pools` / `dexes` response would have saved a probe per DEX. |
| `volume_in_usd` arrives as a decimal **string of 70+ digits** (`13553.9001631514953560388953…`) | spike (a) | Format from the string, never through a float; exact-decimal comparison against chain amounts. |
| `megafilter` pages 1–3 returned 60 rows but only **38 distinct non-SOL base mints** | spike, universe amendment | Kept paging (max 10) until 50 distinct mints. |
| `tokens/{mint}/pools` page 1 did not always put the highest-reserve pool first (8 of 10 did) | spike (l) | Re-rank by `reserve_in_usd` client-side. |
| `pools/multi` is cached at the edge (`max-age=30, s-maxage=10`); an identical call 2 s later was a Cloudflare HIT | spike (e) | Our 60 s snapshots always miss that cache; we note the cache window next to each snapshot. |
| `/key` is billed (≈1.08 credits) and the key was shared, so single-call credit deltas were noise (≈1.0–1.4 credits/s of background) | spike (b) | Measured by a 20-call burst between two `/key` reads, background subtracted. If the response does not already carry the credits spent, a header would remove the guessing. |
| An untracked-DEX 400 is **not billed** (−0.11 credits, i.e. within noise) | spike (b) | Counted as 0. |
| **`wallets/{addr}/trades` answered HTTP 400 on 9 of 9 live calls**: `Invalid range: to/from cannot be in the future.` | stored bodies in the `calls` table | **Our bug**, not the API's: the request window ended past now. Found by reading the stored 400 bodies after the run; `followUpWindow()` now clamps `to` to the current minute (`test/a2a-r03.test.ts`). It cost us the wallet-trade evidence for every Investigator run so far. |
| Public Solana RPC `api.mainnet-beta.solana.com` returned 403 for `getTransaction` from our host | spike (i) | Not CoinGecko. Used `solana-rpc.publicnode.com` (HTTP 200, open CORS), also for the browser `/verify` page. |
| `claude-sonnet-5-5` rejects `tool_choice: any|tool` (HTTP 400) | spike (f) | Not CoinGecko. The Investigator uses `tool_choice: auto` and treats "no tool call" as a run outcome. |

## Requests, in priority order

1. A per-DEX coverage field (or a documented list) for which endpoints are tracked — the 400 is correct but late.
2. Credits spent and remaining in response headers (if they are not already there — we did not find them), so shared keys can be metered without a `/key` burst.
3. `volume_in_usd` and other money fields as bounded-precision strings (or document the scale).
4. A `pools/multi` `Cache-Control` that says plainly whether sub-10 s polling can ever return fresher data.
5. For `megafilter`: a distinct-token mode, since the same base token repeats across pages.

## Cost of the spike

202 calls through our choke point (local count 127 credits before we knew `/key` was billed; about 172 with the 45 `/key`
calls), plus about 2 credits for each of the 40 DEXes and 90 burst calls in `spike_coverage.ts`, and 50 in `spike_rate.ts`.
The account-wide `/key` moved 267 during `spike.ts`, but sibling entries shared the key and were active.
