# Docket

> Every figure filed with its call. Anchored on Solana.

<p align="center"><img src="docs/assets/readme-hero-animated.svg" alt="Docket — $196,193 removed from the Optimus pool — stamped 35 seconds after it happened, every cited figure tied to its call." width="100%"></p>

Docket is an autonomous clerk for long-tail Solana tokens. It watches pools on PumpSwap and Meteora, and when
liquidity moves it files a numbered report (`DKT-2026-000092`). **Every figure in a filing is bound to the stored
CoinGecko API response it was read from; a draft containing a number the Clerk cannot trace to a stored call is
struck and never filed.** Each hour the ledger's Merkle root is written to Solana mainnet in a Memo transaction, and
any visitor can recompute the whole chain in their browser.

Data by [CoinGecko API](https://www.coingecko.com/en/api).

**Track:** Long Tail — AI Agents with CoinGecko Data. Built for this hackathon from an empty repository (first commit
2026-12-12 03:05 +07:00); nothing pre-existing is reused.

## Check it without any key (about 2 minutes)

Node ≥ 22. No CoinGecko key, no LLM key, no wallet.

```bash
npm ci
npm test                    # 127 tests (vitest)
npx tsc --noEmit            # typecheck
# Recompute one real filing offline: stored CoinGecko/RPC bodies -> SHA-256 -> every cited value -> RFC 8785
# filing hash -> hour's Merkle root -> memo text, then read the anchor tx from a public Solana RPC (--chain).
npx tsx scripts/verify_filing.ts check evidence/verify/DKT-2026-000092.bundle.json --chain
```

The last command prints `PASS` for `bodies · pointers · filing_hash · merkle_root · memo_text · chain_memo` and
`VERIFIED DKT-2026-000092` (a $154,869 liquidity removal on a PumpSwap pool, filed 466 s after block time — one of
the late filings counted below — with amounts matched against the pool's own token accounts on chain). The `--chain`
step reads a public Solana RPC, so it needs network access; drop `--chain` for a fully offline check.

The same checks run in the browser on `/verify/<filing no>` of the running app.

## One filing, four pages (running app, 2026-12-12)

<p align="center"><img src="docs/broll.gif" alt="Screen capture of filing DKT-2026-000088 in the running app, 11 seconds, looped: two AI drafts withheld by the Clerk at 04:02:18 and 04:02:19 UTC, one for a claim mismatch and one for a number in words; the filing page loads and its FILED stamp presses, 04:02:20 UTC; a click on $196,193 opens the stored CoinGecko response with that value marked; the Verify button is pressed and the in-browser check ticks its seven steps, ending at the Solana memo: 107 bytes, identical." width="100%"></p>

**In motion (11 s, looped):** one recorded browser session on the running app (this machine, no public URL yet; the pages were loaded once beforehand to warm the cache), in the order things happened: the two withheld drafts, the FILED stamp, a click on a cited figure, the in-browser check. Cropped, zoomed and cut between shots (one 0.3 s dissolve at the loop seam), never sped up. The inputs are scripted (Playwright), and the pointer is drawn where the script moved it, because a headless browser paints none. Clicks, verify timings and each shot's source time are in [`evidence/ledger/broll-2026-12-12.json`](evidence/ledger/broll-2026-12-12.json).

The four screenshots below are of the same real filing, `DKT-2026-000088`, captured from a local instance of the running app (no public URL yet) at 1280 CSS px wide (2× PNGs).
The API state at capture time is pinned in [`evidence/ledger/screens-2026-12-12.json`](evidence/ledger/screens-2026-12-12.json),
and the filing's portable proof bundle is [`evidence/verify/DKT-2026-000088.bundle.json`](evidence/verify/DKT-2026-000088.bundle.json).

<p align="center"><a href="docs/screenshots/verify-DKT-2026-000088.png"><img src="docs/screenshots/verify-DKT-2026-000088.png" alt="In-browser verification of DKT-2026-000088: five stored responses re-hashed, twelve cited values re-read, the filing hash and the hour's Merkle root recomputed, then matched byte for byte against the Solana memo; result: record integrity verified in this browser" width="100%"></a></p>

**`/verify/DKT-2026-000088`**: every check is re-run in your browser, ending at the mainnet memo. It proves the record is byte-identical to what was anchored; the two clock times and the derived share are sealed by the hash, not re-derived.

<table>
<tr>
<td width="33%"><a href="docs/screenshots/filing-DKT-2026-000088.png"><img src="docs/screenshots/filing-DKT-2026-000088.png" alt="Filing page DKT-2026-000088: Liquidity removed: $196,193 from the Optimus pool on pumpswap; blue figures open the stored call they were read from, the one derived share is marked derived; chain check and the hour's anchor below; stamped FILED 04:02:20 UTC" width="100%"></a></td>
<td width="33%"><a href="docs/screenshots/call-c_01M9M6MJE143TYHYASDNDK695C.png"><img src="docs/screenshots/call-c_01M9M6MJE143TYHYASDNDK695C.png" alt="Stored CoinGecko liquidity_events response c_01M9M6MJE143TYHYASDNDK695C cited by DKT-2026-000088, with the volume_in_usd value marked" width="100%"></a></td>
<td width="33%"><a href="docs/screenshots/withheld-DKT-2026-000088.png"><img src="docs/screenshots/withheld-DKT-2026-000088.png" alt="The two drafts the Clerk struck before DKT-2026-000088 was filed: 04:02:19 NUMBER_WORD (first) and 04:02:18 CLAIM_MISMATCH (change), with the reason for each and the digits masked" width="100%"></a></td>
</tr>
<tr>
<td valign="top"><b><code>/f/DKT-2026-000088</code></b>: the filed text. Blue figures open the stored call they were read from; the two clock times and the one derived share (100.6 %, the event's value over the reserve before it; the pool was left at $0.005800) are labelled as such. Its chain check reached signature + block time; no amount-level check is recorded for this filing.</td>
<td valign="top"><b><code>/c/c_01M9…695C</code></b>: the stored CoinGecko response behind the <code>$196,193</code>, with the value marked.</td>
<td valign="top"><b><code>/withheld</code></b>: the 04:02:18 and 04:02:19 drafts (#113, #114) were the first two attempts at <code>DKT-2026-000088</code>; the third passed and was filed at 04:02:20 (<a href="evidence/ledger/DKT-2026-000088-withheld.json"><code>evidence/ledger/DKT-2026-000088-withheld.json</code></a>).</td>
</tr>
</table>

`35 s` is this one filing's time from block (04:01:46) to stamp (04:02:20.843), rounded; the stamp time is Docket's own clock,
sealed into the filing hash, and the Solana memo proves the record existed by 05:00:41 UTC. "Live median 61 s" on the images is
over filings made within 300 s of block time: n = 7, max 73 s in [`evidence/bench/latency.json`](evidence/bench/latency.json)
(05:02 UTC); n = 10, max 130 s at 07:17 UTC in [`evidence/ledger/screens-2026-12-12.json`](evidence/ledger/screens-2026-12-12.json).
The other 9 of the first 16 event filings were late (filed after a worker gap, or for a pool that joined the watch list after the event) and are counted separately below.

## Run it for real

```bash
# the code reads process.env only (there is no .env loader): export the optional settings in .env.example
# (PORT, DOCKET_DB, SOLANA_RPC_URL, ANCHOR_KEYPAIR) and the keys below. Keys are never stored in the repo:
export COINGECKO_API_KEY=...        # a CoinGecko Pro API key (the onchain endpoints are used through the pro host); the worker caps itself at 21,000 credits/day
export ANTHROPIC_API_KEY=...        # the Drafter/Investigator; (with none, or `DOCKET_LLM=off`, filings are template-only)
npx tsx src/worker/main.ts          # the always-on loop (one SQLite writer, data/docket.db)
# start the worker first: it creates data/docket.db, and the web UI exits with "ledger not found" until that file exists
PORT=3103 npx tsx src/web/server.ts # the read-only web UI; it holds no keys. Open http://localhost:3103
```

- Without a keypair at `ANCHOR_KEYPAIR` (default `~/.config/docket/anchor.json`) each hour's root is still computed
  and stored but not posted, and filings show as not yet anchored. To post Memo anchors, fund a keypair you own; the worker only ever signs Memo-program
  transactions with it (`src/lib/anchor.ts`).
- `scripts/worker-launch.sh` / `scripts/web-launch.sh` run the two processes under a restart loop;
  `deploy/` holds the systemd units and a Caddyfile for a VPS.
- Instrument panel for a running ledger: `npx tsx scripts/docket_status.ts`.

## How it works

<p align="center"><a href="docs/architecture.png"><img src="docs/architecture.png" alt="Docket architecture as built. The worker snapshots every watched pool from the CoinGecko On-Chain API every 60 s. The Investigator (claude-sonnet-5-5) proposes a label; the deterministic Clerk verifies it, gives the Drafter (claude-haiku-5-5) fact ids and labels but never values, strikes drafts that fail its gate, and appends filings to the ledger. The Anchorer writes the Merkle root of every finished hour that has filings to Solana mainnet as a memo. Below, filing DKT-2026-000088 is recomputed from stored bytes to that memo." width="100%"></a></p>

Each box cites the code in `build/` that does the work, drawn from the code as built ([`docs/architecture.html`](docs/architecture.html)
is the source of the PNG). Models only propose: the Investigator's label is re-checked by `verifyLabel()`, and the Drafter never
sees a value: it writes `{{fact:id}}` slots and the Clerk fills them. The bottom strip is the check the `/verify` page runs in the browser
(seven steps; 6 and 7 drawn as one), shown for one real filing. [`evidence/verify/DKT-2026-000088.check.txt`](evidence/verify/DKT-2026-000088.check.txt)
is the same check run from a terminal with no Docket server: `--chain` reads the memo from a public Solana RPC.

## How CoinGecko API is used

CoinGecko is the engine, not decoration: the Differ, the facts, the claims and the verification all hang on stored
CoinGecko responses (`src/lib/cg.ts` — every call passes one choke point that stores the gzip'd body, its SHA-256
and the credits spent).

| Endpoint (GeckoTerminal onchain, `networks/solana`) | What Docket uses it for |
|---|---|
| `pools/multi/{addresses}` | a 60 s snapshot of every watched pool; the Differ's reserve moves trigger event checks |
| `pools/{pool}/liquidity_events` | the event rows a LIQ-1 filing is made from (amounts, sender, tx, block time) |
| `tokens/{mint}/info` | token labels in opening statements |
| `tokens/{mint}/top_holders` | holder facts for opening statements |
| `pools/{pool}/trades`, `wallets/{addr}/trades`, `wallets/{addr}/transfers` | Investigator follow-up tools, fenced by code to the event's pool/sender and window. Wired and tested; **not yet exercised on this ledger** (0 pool-trade calls; 1 wallet call, which returned HTTP 400) |
| `tokens/{mint}/pools` | admission check when a visitor pastes a mint |
| `onchain/wallets/{addr}/balances` (no `networks/solana` segment) | `/my`: a pasted or connected wallet's long-tail holdings |
| `megafilter`, `dexes` | one-off universe selection and DEX coverage discovery, run as scripts (`scripts/pick_universe.ts`, `scripts/spike_coverage.ts`), not by the worker |

Measured on this ledger (`/integrations/verify`, `evidence/bench/credits.json`): see the live counts of calls and
credits per endpoint; the worker stops itself at 21,000 credits/day and keeps 2,000 in reserve for visitors.

**The No-Numerals gate** (`src/worker/clerk.ts`, `claims.ts`, `numwords.ts`): the model drafts only sentence
templates with `{{fact:ID}}` slots; digits and number words in model prose are rejected, and each slot is filled by
the Clerk from a fact that carries `call_id` + JSON pointer. `scripts/audit_numerals.ts` re-reads every stored body
and recomputes every filed figure: **0 unbound numerals in 93 filings (2,029 facts re-verified)**
(`evidence/audit/numerals-docket.json`). `scripts/eval_agents.ts`: 11/11 agent evals pass
(`evidence/evals/eval-agents.json`). The struck drafts are public at `/withheld`.

## How Solana is used

- **Onchain anchoring (mainnet).** Hourly Merkle root of the filings → one Solana Memo transaction
  (`docket:v1|root|<hour>|seq=<a>-<b>|n=<count>|<root>`). Every transaction is listed with its Solscan link in
  [`docs/PROOF.md`](docs/PROOF.md) (generated from the ledger by `scripts/proof_table.ts`; 7 confirmed mainnet
  transactions at the time of writing). The `/verify` page and `verify_filing.ts --chain` read the Memo back from
  the chain and compare it byte for byte with the root they recompute.
- **Onchain verification of each event.** The Clerk reads the event's transaction from a public Solana RPC
  (`getTransaction`) and checks signature, block time and — when the swap hit the pool's own token accounts —
  the exact base and quote amounts against CoinGecko's event row (`chain_check`: `amounts_match`, `match`, or a named downgrade such as `unavailable` or `amounts_unchecked`; the
  filing says plainly when the RPC was unavailable and the filing rests on CoinGecko alone).
- **Wallets.** `/my` accepts a Wallet Standard wallet (Phantom/Solflare/Backpack) or a pasted public address and
  shows that wallet's long-tail holdings against the ledger. "Count me" is a free `signMessage`, never a
  transaction.

## What is measured, and what is not

All numbers below come from scripts in `scripts/` writing to `evidence/`; none is typed by hand.

- Ledger at the time of writing: 93 filings (77 opening statements, 16 liquidity-event filings), 6 hourly mainnet
  anchors (plus 1 heartbeat memo: 7 mainnet transactions) covering 93 of 93
  (`scripts/anchor_status.ts --chain`: confirmed 6, chain memos equal 6/6).
- Time from block time to filing: 7 event filings were filed live (within 300 s of block time), **p50 61 s, max 73 s**
  (`evidence/bench/latency.json`). **9 of the 16 event filings were filed more than 300 s after block time** (a worker
  gap, a pool that joined the watch list after the event, or an event that reached the trigger path late), and
  they are counted apart: over all 16, p50 is 584 s and p95 22,551 s (`scripts/docket_status.ts`). The product
  does not claim a latency it did not measure.
- The 6-hour kill test of the original 50-pool universe **failed its pre-registered bar** (3 events in 6 h against
  10 needed): see [`docs/KILLTEST.md`](docs/KILLTEST.md). The universe was then widened once, as pre-registered; the
  second run (same bar) is in progress and its verdict will be added to the same document, pass or fail. Run 1 is
  never re-scored.
- Not built, and not claimed: holder-concentration filings (HOLD-1), push notifications (feeds are pull: Atom + JSON
  per token and per wallet), releasing idle admission slots. The amount check covers only swaps that move the pool's
  own token accounts; routed transactions stay at signature + block time.
- Real wallet UX (Phantom/Solflare/Backpack) has been exercised by the team only with a stand-in wallet; outside
  users so far: see `/my` ("Outside wallets that signed: N").

## Layout

```
src/worker/   the always-on loop: Differ → events → Investigator → Drafter → Clerk (gate) → anchorer
src/web/      read-only server-rendered UI + JSON/Atom API (no build step, no keys)
src/lib/      cg.ts (the one CoinGecko choke point) · rpc.ts · merkle.ts · anchor.ts · audit.ts
web/public/   verify-lib.js (the same code the browser and verify_filing.ts run) · fonts · og.png
config/       forms.json (pre-registered thresholds) · universe.json · public.json
scripts/      status, audit, evals, benches, offline verifier, launchers
evidence/     machine-written results: audit · evals · bench · verify bundles · kill tests
docs/         architecture.{html,png} · PROOF.md (mainnet txs) · KILLTEST.md · SPIKE.md
```

MIT licensed (`LICENSE`).
