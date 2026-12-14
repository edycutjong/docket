<div align="center">
  <img src="docs/assets/icon-animated.svg" alt="Docket icon" width="144">
  <h1>Docket ⚖️</h1>
  <p><em>Every cited figure filed with its call. Anchored on Solana.</em></p>
  <img src="docs/assets/readme-hero-animated.svg" alt="One real filing: $196,193 removed from the Optimus pool, stamped 35 s after the block; every cited figure tied to its call (filing DKT-2026-000088)" width="100%">

  <p>Docket watches long-tail Solana pools. When liquidity is pulled it files a numbered report; every dollar figure and date taken from CoinGecko links to the stored API response behind it, and the Merkle root of each hour that has filings is written to Solana mainnet. A model draft with a number we cannot trace is rejected and shown publicly. Verify a real filing, no keys or wallet:<br/>
  <code>npm ci &amp;&amp; npx tsx scripts/verify_filing.ts check evidence/verify/DKT-2026-000092.bundle.json --chain</code></p>

  <br/>

  [![Judge tour](https://img.shields.io/badge/⚖️_Judge-3--minute_tour-1D3E91?style=for-the-badge)](https://docket.edycu.dev/judge)
  [![Demo Video](https://img.shields.io/badge/▶_Demo-Video_(3_min)-FF0000?style=for-the-badge&logo=youtube&logoColor=white)](https://youtu.be/NiJ8Jz3abK4)
  [![Live Demo](https://img.shields.io/badge/🚀_Live-Demo-06b6d4?style=for-the-badge)](https://docket.edycu.dev)
  [![Landing](https://img.shields.io/badge/📜_Landing-Page-726A59?style=for-the-badge)](https://docket.edycu.dev/about)
  [![Pitch Deck](https://img.shields.io/badge/📊_Pitch-Deck-f59e0b?style=for-the-badge)](https://docket.edycu.dev/deck)
  [![Architecture](https://img.shields.io/badge/🏗️_Architecture-Diagram-1f4fd8?style=for-the-badge)](https://docket.edycu.dev/architecture.html)
  [![On-chain proof](https://img.shields.io/badge/⛓️_Mainnet-Proof-14f195?style=for-the-badge)](docs/PROOF.md)
  [![Kill test](https://img.shields.io/badge/🧪_Pre--registered_test-missed_its_bar_twice-b3261e?style=for-the-badge)](docs/KILLTEST.md)
  [![X Post](https://img.shields.io/badge/𝕏_Launch-Post-000000?style=for-the-badge&logo=x&logoColor=white)](https://x.com/edycutjong/status/2131967674850984034)
  [![dev.to](https://img.shields.io/badge/DEV-Write--up-0A0A0A?style=for-the-badge&logo=devdotto&logoColor=white)](https://dev.to/edycutjong/my-ai-agent-is-not-allowed-to-type-a-number-1o86)
  [![Built for Long Tail](https://img.shields.io/badge/Superteam_Earn-Long_Tail-8b5cf6?style=for-the-badge)](https://superteam.fun/earn/hackathon/long-tail/)
  [![Track](https://img.shields.io/badge/🏁_Track-AI_Agents-b45309?style=for-the-badge)](https://superteam.fun/earn/hackathon/long-tail/)

  <br/>

  [![CodeQL](https://github.com/edycutjong/docket/actions/workflows/codeql.yml/badge.svg)](https://github.com/edycutjong/docket/actions/workflows/codeql.yml)
  ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white)
  ![Node](https://img.shields.io/badge/Node_22-339933?style=flat&logo=nodedotjs&logoColor=white)
  ![SQLite](https://img.shields.io/badge/SQLite-003B57?style=flat&logo=sqlite&logoColor=white)
  ![Solana](https://img.shields.io/badge/Solana-9945FF?style=flat&logo=solana&logoColor=white)
  ![CoinGecko API](https://img.shields.io/badge/CoinGecko_API-8DC63F?style=flat&logo=coingecko&logoColor=white)
  ![Claude](https://img.shields.io/badge/Claude-D97757?style=flat&logo=anthropic&logoColor=white)
  [![License](https://img.shields.io/badge/License-MIT-yellow)](LICENSE)
  [![CI](https://github.com/edycutjong/docket/actions/workflows/ci.yml/badge.svg)](https://github.com/edycutjong/docket/actions/workflows/ci.yml)
  [![Release](https://img.shields.io/github/v/release/edycutjong/docket?sort=semver)](https://github.com/edycutjong/docket/releases/latest)

</div>

---

Data by [CoinGecko API](https://www.coingecko.com/en/api).

**Track:** Long Tail — AI Agents with CoinGecko Data. Built for this hackathon from an empty repository (first commit
2026-12-12 03:05 +07:00).

**Status, stated plainly:** the pre-registered 6-hour kill test missed its bar on both runs (run 2 ended 16:30 WIB:
10 events recorded, 6 detected within 5 minutes, 10 needed — [`docs/KILLTEST.md`](docs/KILLTEST.md)). The worker was
stopped at 16:32 WIB on 2026-12-12 on that verdict and restarted at 18:58 WIB the same day, with the bar unchanged;
the four screenshots are pinned to the 96-filing ledger of 07:17 UTC (`evidence/ledger/screens-2026-12-12.json`) and the hero image's figures to filing DKT-2026-000088 (`evidence/ledger/DKT-2026-000088.json`); the Engineering Rigor table is from the 104-filing ledger of 15:40 UTC. **Live at [docket.edycu.dev](https://docket.edycu.dev)** — hosted on a VPS (systemd + Caddy, `deploy/`) since 2026-12-13 02:52 UTC;
before that the worker and web ran on the team's Mac, which is where the screenshots and the clip were recorded. The ledger
is not continuous and gaps are never back-filled. Pool-snapshot gaps over 90 s: 12 Dec 02:24–03:30 UTC (run-1 stop and
widened restart), 04:20–04:23 UTC (cause not recorded) and 09:31–11:58 UTC (run-2 stop); 13 Dec 02:15–02:43 UTC (Mac
reboot) and 02:50:56–02:52:39 UTC (the move to the VPS; the worker itself was down 62 s). Every interval longer than 90 s
without a pool snapshot (cadence 60 s) is listed live on [`/judge`](https://docket.edycu.dev/judge). The quickest way to check the system
without trusting our server is the no-key check under [Getting Started](#-getting-started).

## 📸 See it in Action

<p align="center"><img src="docs/broll.gif" alt="Screen capture of filing DKT-2026-000088 in the running app, 11 seconds, looped: two AI drafts withheld by the Clerk at 04:02:18 and 04:02:19 UTC, one for a claim mismatch and one for a number in words; the filing page loads and its FILED stamp presses, 04:02:20 UTC; a click on $196,193 opens the stored CoinGecko response with that value marked; the Verify button is pressed and the in-browser check ticks its seven steps, ending at the Solana memo: 107 bytes, identical." width="100%"></p>

**In motion (11 s, looped):** one recorded browser session on the running app (on the team's Mac, before the move to the VPS; the pages were loaded once beforehand to warm the cache), in the order things happened: the two withheld drafts, the FILED stamp, a click on a cited figure, the in-browser check. Cropped, zoomed and cut between shots (one 0.3 s dissolve at the loop seam), never sped up. The inputs are scripted (Playwright), and the pointer is drawn where the script moved it, because a headless browser paints none. Clicks, verify timings and each shot's source time are in [`evidence/ledger/broll-2026-12-12.json`](evidence/ledger/broll-2026-12-12.json).

The four screenshots below are of the same real filing, `DKT-2026-000088`, captured from a local instance of the running app at 1280 CSS px wide (2× PNGs).
The API state at capture time is pinned in [`evidence/ledger/screens-2026-12-12.json`](evidence/ledger/screens-2026-12-12.json),
and the filing's portable proof bundle is [`evidence/verify/DKT-2026-000088.bundle.json`](evidence/verify/DKT-2026-000088.bundle.json).

<p align="center"><a href="docs/screenshots/verify-DKT-2026-000088.png"><img src="docs/screenshots/verify-DKT-2026-000088.png" alt="In-browser verification of DKT-2026-000088: five stored responses re-hashed, twelve cited values re-read, the filing hash and the hour's Merkle root recomputed, then matched byte for byte against the Solana memo; result: record integrity verified in this browser" width="100%"></a></p>

**`/verify/DKT-2026-000088`**: every check is re-run in your browser, ending at the mainnet memo. It proves the record is byte-identical to what was anchored; the two clock times, the one derived share, and the few counts and identifiers (form, latency, Investigator call count, event call id) carry no pointer into a stored response; they are sealed by the hash, not re-derived.

<table>
<tr>
<td width="33%"><a href="docs/screenshots/filing-DKT-2026-000088.png"><img src="docs/screenshots/filing-DKT-2026-000088.png" alt="Filing page DKT-2026-000088: Liquidity removed: $196,193 from the Optimus pool on pumpswap; blue figures open the stored call they were read from, the one derived share is marked derived; chain check and the hour's anchor below; stamped FILED 04:02:20 UTC" width="100%"></a></td>
<td width="33%"><a href="docs/screenshots/call-c_01M9M6MJE143TYHYASDNDK695C.png"><img src="docs/screenshots/call-c_01M9M6MJE143TYHYASDNDK695C.png" alt="Stored CoinGecko liquidity_events response c_01M9M6MJE143TYHYASDNDK695C cited by DKT-2026-000088, with the volume_in_usd value marked" width="100%"></a></td>
<td width="33%"><a href="docs/screenshots/withheld-DKT-2026-000088.png"><img src="docs/screenshots/withheld-DKT-2026-000088.png" alt="The two drafts the Clerk struck before DKT-2026-000088 was filed: 04:02:19 NUMBER_WORD (first) and 04:02:18 CLAIM_MISMATCH (change), with the reason for each and the digits masked" width="100%"></a></td>
</tr>
<tr>
<td valign="top"><b><code>/f/DKT-2026-000088</code></b>: the filed text. Blue figures open the stored call they were read from; the two clock times and the one derived share (100.6 %, the event's value over the reserve before it; the pool was left at $0.005800) are labelled as such. Its chain check reached signature + block time; no amount-level check is recorded for this filing.</td>
<td valign="top"><b><code>/c/c_01M9…695C</code></b>: the stored CoinGecko response behind the <code>$196,193</code>, with the value marked.</td>
<td valign="top"><b><code>/withheld</code></b>: the 04:02:18 and 04:02:19 drafts (#113, #114) were the first two attempts at <code>DKT-2026-000088</code>; the third attempt passed and was filed at 04:02:20 (that third attempt's draft row is in the local database, not in the committed evidence; the two struck drafts are in <a href="evidence/ledger/DKT-2026-000088-withheld.json"><code>evidence/ledger/DKT-2026-000088-withheld.json</code></a>).</td>
</tr>
</table>

`35 s` is this one filing's time from block (04:01:46) to stamp (04:02:20.843), rounded; the stamp time is Docket's own clock,
sealed into the filing hash, and the Solana memo proves the record existed by 05:00:41 UTC. "Live median 61 s" on the images is the
median over filings made within 300 s of block time as captured (n = 10 at 07:17 UTC,
[`evidence/ledger/screens-2026-12-12.json`](evidence/ledger/screens-2026-12-12.json)); the final bench has n = 12, p50 63 s, max 240 s
([`evidence/bench/latency.json`](evidence/bench/latency.json)). The other 14 of the 26 event filings were late and are counted
separately under [Engineering Rigor](#-engineering-rigor).

## 💡 The Problem & Solution

### The Problem

Long-tail tokens move on thin liquidity, and the questions a holder asks first (*did someone just pull the pool? how
much? is this report real?*) are answered, if at all, by a feed or a chatbot that cannot show where its numbers came
from. An LLM asked to write that report will happily write a plausible number.

### The Solution

Docket is an autonomous clerk for long-tail Solana tokens. It watches 50 PumpSwap pools, plus any pool a visitor admits (so far 5 tokens admitted, 4 still watched, all by the team's own tests; no outside user has signed in);
CoinGecko tracks liquidity events on PumpSwap and two Meteora pool types. When liquidity moves it files a numbered report (`DKT-2026-000092`). **Every
dollar figure and date that comes from CoinGecko or from the chain, and every transaction, sender and slot, carries a pointer into
the stored API response it was read from. Pool and token addresses shown as short identifiers in opening statements, and the
pre-registered floor ($500 since the widen-once amendment; $1,000 before), are typed as identifiers or config. The values Docket computes itself (clock times, shares and
differences derived from cited figures, and counts, including counts of CoinGecko rows) are typed as such. All of these are sealed
by the filing hash. A draft containing a number the Clerk
cannot trace to a stored call is struck and never filed.**

The parts, in the order a liquidity event passes through them: the **Differ** spots reserve moves in 60-second pool
snapshots; the **Investigator** (a model) proposes one label for the event from fenced tool calls; the **Drafter** (a
model) writes sentence templates with `{{fact:ID}}` slots and never sees a value; the **Clerk** (plain code, no model)
verifies the label, gates the template, fills every slot from a stored fact and appends the filing to the ledger.
Each hour the ledger's Merkle root is written to Solana mainnet in a Memo transaction, and any visitor can recompute
the whole chain in their browser. The struck drafts are public at `/withheld`.

## 🏗️ Architecture & Tech Stack

<p align="center"><a href="https://docket.edycu.dev/architecture.html"><img src="docs/architecture.png" alt="Docket architecture as built. The worker snapshots every watched pool from the CoinGecko On-Chain API every 60 s. The Investigator (claude-sonnet-5-5) proposes a label; the deterministic Clerk verifies it, gives the Drafter (claude-haiku-5-5) fact ids and labels but never values, strikes drafts that fail its gate, and appends filings to the ledger. The Anchorer writes the Merkle root of every finished hour that has filings to Solana mainnet as a memo. Below, filing DKT-2026-000088 is recomputed from stored bytes to that memo." width="100%"></a></p>

**[Open the architecture full size →](https://docket.edycu.dev/architecture.html)** (one page, with the VPS deployment as built).
Each box cites the code that does the work, drawn from the code as built ([`docs/architecture.html`](docs/architecture.html)
is the source of the PNG). Models only propose: the Investigator's label is re-checked by `verifyLabel()`, and the Drafter never
sees a value: it writes `{{fact:id}}` slots and the Clerk fills them. The bottom strip is the check the `/verify` page runs in the browser
(seven steps; 6 and 7 drawn as one), shown for one real filing. [`evidence/verify/DKT-2026-000088.check.txt`](evidence/verify/DKT-2026-000088.check.txt)
is the same check run from a terminal with no Docket server: `--chain` reads the memo from a public Solana RPC.

| Layer | Choice | Where |
|---|---|---|
| Runtime | Node ≥ 22, TypeScript, `tsx` (no build step) | `package.json` |
| Ledger | SQLite (`better-sqlite3`), one writer (the worker), the web server opens it read-only | `src/lib/db.ts`, `src/web/data.ts` |
| Data | CoinGecko On-Chain API through the official SDK `@coingecko/coingecko-typescript` 9.1.0, one choke point | `src/lib/cg.ts` |
| Models | Investigator `claude-sonnet-5-5`, Drafter `claude-haiku-5-5` (optional: with no key filings are template-only) | `src/worker/agents.ts` |
| Chain | `@solana/web3.js`, Memo program; public RPC for event checks and the `/verify` page | `src/lib/anchor.ts`, `src/lib/rpc.ts` |
| Web | server-rendered HTML + JSON/Atom, no framework, no build step; verification code shared with the CLI | `src/web/`, `web/public/verify-lib.js` |

Diagrams as code (write side, read side, ledger tables): [`ARCHITECTURE.md`](ARCHITECTURE.md).

## 🏆 CoinGecko API Integration

### How CoinGecko API is used

1. **Watch.** Every 60 s the worker reads all watched pools with `pools/multi`, in chunks of at most 50 addresses (54 pools = 2 calls); the Differ compares reserves with
   the previous snapshot and a move triggers a check.
2. **Read the event.** `pools/{pool}/liquidity_events` returns the removal row (amounts, sender, tx, block time); a
   removal at or above the pre-registered floor (`config/forms.json`: $500 since the dated widen-once amendment, $1,000 before)
   becomes a filing. `tokens/{mint}/info` and `top_holders` label the
   token; the Investigator may make up to 6 fenced read-only follow-up calls.
3. **Cite, never retype.** Every response passes one choke point (`src/lib/cg.ts`) that stores the gzip'd body and its
   SHA-256; each figure in a filing is a pointer into one of those bodies, so a click opens the exact response.
4. **Audit.** `scripts/audit_numerals.ts` re-reads every stored body and recomputes every filed figure: 0 unbound
   numerals in 104 filings. The worker caps itself at 21,000 credits a day and keeps 2,000 for visitors.

Live call log with credits per endpoint: [`/integrations/verify`](https://docket.edycu.dev/integrations/verify).

CoinGecko is the engine, not decoration: the Differ, the facts, the claims and the verification all hang on stored
CoinGecko responses (`src/lib/cg.ts` — every call passes one choke point that stores the gzip'd body, its SHA-256
and the credits spent). Developer-experience notes from the spike: [`docs/DX-REPORT.md`](docs/DX-REPORT.md).

| Endpoint (GeckoTerminal onchain, `networks/solana`) | What Docket uses it for |
|---|---|
| `pools/multi/{addresses}` | a 60 s snapshot of every watched pool; the Differ's reserve moves trigger event checks |
| `pools/{pool}/liquidity_events` | the event rows a liquidity-event filing is made from (amounts, sender, tx, block time) |
| `tokens/{mint}/info` | token labels in opening statements |
| `tokens/{mint}/top_holders` | holder facts for opening statements |
| `pools/{pool}/trades`, `wallets/{addr}/trades`, `wallets/{addr}/transfers` | Investigator follow-up tools, fenced by code to the event's pool/sender and window. Wired; wallet tools are covered by eval E8, pool trades have no test. **Barely exercised on this ledger**: 0 pool-trade calls, and 9 of the 14 wallet-trade calls got HTTP 400 because our request window reached into the future (fixed in code with a regression test, `followUpWindow` in `test/review-r03.test.ts`; the 5 made after the fix returned HTTP 200: 2 empty, 3 with trades, and DKT-2026-000104's label rests on one of them) |
| `tokens/{mint}/pools` | admission check when a visitor pastes a mint |
| `onchain/wallets/{addr}/balances` (no `networks/solana` segment) | `/my`: a pasted or connected wallet's long-tail holdings |
| `megafilter`, `dexes` | one-off universe selection and DEX coverage discovery, run as scripts (`scripts/pick_universe.ts`, `scripts/spike_coverage.ts`), not by the worker |

Measured on this ledger (`/integrations/verify`, `evidence/bench/credits.json`): live counts of calls and credits per
endpoint. The worker stops itself at 21,000 credits/day and keeps 2,000 in reserve for visitors; the key is shared
with other work on the account, so 21,000 is a ceiling, not a target.

**Coverage is bounded by CoinGecko:** `liquidity_events` answers only for `pumpswap`, `meteora-damm-v2` and `meteora-dlmm-pro` (3 of the 35 Solana DEXes we could test; HTTP 400 on the other 32, see [`docs/DX-REPORT.md`](docs/DX-REPORT.md)), so Docket cannot file liquidity events for pools on Raydium, Orca or the others.

**The No-Numerals gate** (`src/worker/clerk.ts`, `claims.ts`, `numwords.ts`): the model drafts only sentence
templates with `{{fact:ID}}` slots; digits and number words in model prose are rejected, and each slot is filled by
the Clerk from a fact that carries `call_id` + JSON pointer. `scripts/audit_numerals.ts` re-reads every stored body
and recomputes every filed figure: **0 unbound numerals in 104 filings (2,302 facts re-verified)**
(`evidence/audit/numerals-docket.json`). `scripts/eval_agents.ts`: 11/11 agent evals pass
(`evidence/evals/eval-agents.json`).

## ⛓️ Live Deployment

**No wallet needed anywhere to read or verify: every page is a read-only call, and `/my` also accepts a pasted public address.**
Live at **https://docket.edycu.dev** (VPS, since 2026-12-13) — start at the [judge tour](https://docket.edycu.dev/judge).

### How Solana is used

- **Anchoring:** at the end of every hour that has filings, the worker builds a Merkle tree of their RFC 8785 hashes and
  writes the root to Solana mainnet as a Memo-program transaction (`docket:v1|root|<hour>|seq=<a>-<b>|n=<count>|<root>`);
  a quiet ledger gets an `n=0` heartbeat at most every 6 h. 16 confirmed transactions so far, each linked on Solscan in
  [`docs/PROOF.md`](docs/PROOF.md).
- **The signer:** a dedicated, human-funded fee wallet,
  [`Fwz43mQ78o8EzzAtFZjQQN1Sq9EFuwQwniFhSjeKLkjo`](https://solscan.io/account/Fwz43mQ78o8EzzAtFZjQQN1Sq9EFuwQwniFhSjeKLkjo),
  that only ever signs Memo transactions (`src/lib/anchor.ts`).
- **Read-back:** `/verify/<filing>` in the browser and `scripts/verify_filing.ts --chain` in a terminal fetch the anchor
  transaction with `getTransaction` from a public RPC and compare its memo byte for byte with the root they recompute.
- **Chain check of each event:** the Clerk re-reads the event's own transaction (`getTransaction`) and matches signature,
  block time and, where the swap moved the pool's token accounts, the exact amounts.

- **Onchain anchoring (Solana mainnet).** Hourly Merkle root of the filings → one Solana Memo transaction
  (`docket:v1|root|<hour>|seq=<a>-<b>|n=<count>|<root>`). Every transaction is listed with its Solscan link in
  [`docs/PROOF.md`](docs/PROOF.md) (generated from the ledger by `scripts/proof_table.ts`: 16 confirmed mainnet
  transactions on 2026-12-13 03:06 UTC — 3 heartbeats and 13 hourly roots, covering 104 of the 104 filings). The `/verify`
  page and `verify_filing.ts --chain` read the Memo back from the chain and compare it byte for byte with the root they
  recompute.
- **Onchain verification of each event.** The Clerk reads the event's transaction from a public Solana RPC
  (`getTransaction`) and checks signature, block time and — when the swap hit the pool's own token accounts —
  the exact base and quote amounts against CoinGecko's event row (`chain_check`: `amounts_match`, `match`, or a named downgrade such as `unavailable`, `amounts_unchecked`, `amounts_mismatch`, `time_mismatch` or `not_found`; the
  filing says plainly when the RPC was unavailable and the filing rests on CoinGecko alone).
- **Wallets.** `/my` accepts a Wallet Standard wallet (Phantom/Solflare/Backpack) or a pasted public address and
  shows that wallet's long-tail holdings against the ledger. "Count me" is a free `signMessage`, never a
  transaction.
- **Landing page.** The same server serves `/about`: filing `DKT-2026-000088` told end to end (the two struck drafts,
  the filed text, each blue figure opening its stored response at the JSON pointer) and an in-page check that loads
  `evidence/verify/DKT-2026-000088.bundle.json`, recomputes it with `web/public/verify-lib.js` and reads the memo from a
  public Solana RPC. A "Tamper" button changes one digit of the event value in the page's copy and re-runs, so the
  failure is visible too. A fourth draft is the visitor's: `POST /api/v1/clerk` runs the worker's own gate
  (`gateTemplate`, `clerk/1`) on their text against this filing's stored facts and claim, and answers withheld with the
  reason code, or renders the sentence from the stored values. Nothing is stored and no model is called
  (`src/web/clerk-try.ts`). Source: `web/public/about.{html,js}`, routes in `src/web/server.ts`, tests in
  `test/about.test.ts`.
- **Keys.** The worker only ever signs Memo-program transactions with the keypair at `ANCHOR_KEYPAIR`
  (`src/lib/anchor.ts`). Without one, roots are computed and stored but not posted, and filings show as not yet anchored.

## 📊 Engineering Rigor

Numbers below come from scripts in `scripts/`; most write to `evidence/`. The Filings, Withheld and all-filings latency rows are read from `scripts/docket_status.ts` console output (its `p50` prints the upper of the two middle values, 584 s; the 525 s median in the latency row is the mean of the two middle values, 466 s and 584 s). The test count is `npm test` run by hand. Measured 2026-12-12
15:40 UTC (evals, audit and benches re-run on HEAD 215a0f3); the ledger keeps growing, so re-run the scripts for current values.

| Metric | Value | Source |
|---|---|---|
| Tests | 144 passing (vitest, 14 files) + 20 Playwright browser tests on a fixture ledger; `tsc --noEmit` clean | `npm test`, `npm run typecheck` |
| Filings | 104 (78 opening statements, 26 liquidity-event filings) | `scripts/docket_status.ts` |
| Unbound numerals | 0 of 104 filings; 2,302 facts re-verified | `evidence/audit/numerals-docket.json` |
| Agent evals | 11 / 11 | `evidence/evals/eval-agents.json` |
| Anchors | 13 hourly roots + 3 quiet-ledger heartbeats = 16 mainnet transactions (2026-12-13 03:06 UTC); 104 of 104 filings sealed; newest 6 memos re-read and equal | `scripts/anchor_status.ts --chain`, `docs/PROOF.md` |
| Block time → filing, live | 12 event filings within 300 s: **p50 63 s, max 240 s** | `evidence/bench/latency.json` |
| Block time → filing, all | 26 event filings: median 525 s (the two middle values are 466 s and 584 s), p95 22,551 s. **14 of 26 were filed more than 300 s after block time** (worker restarts and gaps, and pools that joined the watch list after the event) and are counted apart. The product does not claim a latency it did not measure | `scripts/docket_status.ts` |
| Withheld drafts (organic) | 33 (15 `CLAIM_MISMATCH`, 9 `DIGIT_IN_PROSE`, 8 `NUMBER_WORD`, 1 `OOV_WORD`), all public at `/withheld` | `scripts/docket_status.ts` |
| Chain check levels on event filings | `match` 14 · `amounts_match` 10 · `unavailable` 2 | `evidence/bench/latency.json` |

### Attacks defeated

| Control | Why it is load-bearing | Test |
|---|---|---|
| Any Unicode digit in model prose is withheld | a model that writes "$196k" or "²" would put an untraceable number in a filing | [`test/clerk.test.ts:21`](test/clerk.test.ts) |
| Misspelled and non-Latin number words are withheld, ordinary words are not | "two hundred" must not slip past a digit filter | [`test/clerk.test.ts:30`](test/clerk.test.ts), [`:34`](test/clerk.test.ts), [`:38`](test/clerk.test.ts) |
| Direction, actor, safety, causal and state-change claims are checked against the facts | prose can be digit-free and still false ("liquidity was added" for a removal) | [`test/clerk.test.ts:113`](test/clerk.test.ts) |
| A model sentence with no fact slot is withheld | a digit-free sentence can still assert something no call supports | [`test/review-r03.test.ts:82`](test/review-r03.test.ts) |
| Property: random digit-free templates never leave an unbound numeral | the gate is argued by property, not only by examples | [`test/clerk.test.ts:158`](test/clerk.test.ts) |
| A fact bound to a tampered stored body is refused | the pointer is only worth something if the body hash is checked | [`test/clerk.test.ts:71`](test/clerk.test.ts) |
| A changed body, figure or leaf fails the offline verifier | the verifier must fail when the record is wrong | [`test/p1d-verify-offline.test.ts:17`](test/p1d-verify-offline.test.ts) |
| A tampered leaf or wrong position fails the Merkle proof; a single leaf is not its own root | an anchored root must not prove a different set | [`test/merkle.test.ts:18`](test/merkle.test.ts), [`:26`](test/merkle.test.ts) |
| A filing record altered after hashing no longer matches its stored hash when recomputed with the same `verify-lib.js` the browser runs | `/verify` must not trust the server | [`test/web.test.ts:192`](test/web.test.ts) |
| Chain amounts that differ from the event row are `amounts_mismatch`, never a tick; a remove claimed as an add is a mismatch | the on-chain check must be able to say no | [`test/p1d-amounts.test.ts:40`](test/p1d-amounts.test.ts), [`:57`](test/p1d-amounts.test.ts) |

### Honest limits (10)

1. **The pre-registered 6-hour kill test missed its bar on both runs.** Run 1: 3 events recorded in 6 h, 2 of them
   detected within 5 minutes, 10 needed. The universe was then widened once (the retry and its $500 floor were committed before run 1's first event, the window had opened 3 minutes earlier; the exact band numbers were first committed after it, see the note at the top of that file). Run 2 (same bar): 10
   events recorded, **6 detected within 5 minutes, 10 needed**; credits fine. Both are published in
   [`docs/KILLTEST.md`](docs/KILLTEST.md) and neither is re-scored. The worker was stopped on the verdict and restarted at 18:58 WIB the same day; the bar was not changed and neither run is re-scored.
2. **No outside users yet, and the public URL is new.** The app has been public at https://docket.edycu.dev only since
   2026-12-13 02:52 UTC (before that it ran on the team's Mac); no outside wallet has signed “count me” (`/my` prints "Outside wallets that signed “count me”: N"). Latency is claimed only where measured:
   12 live filings, p50 63 s; 14 of 26 were late and are shown as late.
3. **The amount check covers only swaps that move the pool's own token accounts**; routed transactions stay at
   signature + block time.
4. **The Investigator's follow-up tools are barely exercised.** 9 of the 14 wallet-trade calls got HTTP
   400 (our request window reached past now; fixed in code); the 5 made after the fix returned HTTP 200 (2 empty, 3 with trades), and one filing's label (DKT-2026-000104) rests on one of them. Pool trades were never called and have no
   test. `DKT-2026-000088` did have an Investigator run (3 stored calls, label `unknown`) that its page and API did not
   show: the lookup compared `…:46Z` with `…:46.000Z` as strings. Fixed after the filings were captured, so the pinned
   `evidence/ledger/DKT-2026-000088.json` still says `"investigator": null`. The string compare hid the run on the page and API of the 21 liquidity-event filings made before the fix. A run with its tool calls is exported in `evidence/ledger/DKT-2026-000051.json` (`investigator_runs`).
5. **Not every figure carries a pointer.** In `DKT-2026-000088`, 7 of 19 facts (detected and filed times, the derived
   share, latency, Investigator call count, form, event call id) point into no stored response; the hash seals them, nothing re-derives them.
6. **Clock times are Docket's own clock**; the Solana memo proves only that the record existed by the anchor's block time.
7. **Fixed late (build 9c56489): a bug we found while drawing the architecture figure.** The `drafts` table's `CHECK`
   omitted `UNANCHORED_SENTENCE`, which `clerk.ts` can return, so that draft was never filed and the job errored instead of
   recording the strike on `/withheld`. One hit, in the local worker log (not in the repo) at 2026-12-12T04:59:07Z. `openDb`
   now rebuilds the table in place, keeping rows and append-only triggers (`src/lib/db.ts`, `test/db.test.ts`); the worker ran
   the old schema until its restart at 22:43 WIB.
8. **Outside model review found real defects, kept as regressions** ([`test/review-r03.test.ts`](test/review-r03.test.ts)).
   Held, not fixed, among others: credit accounting scoped to the interactive caller, negative latency clamping to 0 s on a clock
   behind chain time, schema migrations (`user_version`), and a null `trigger_id` on Drafter run records.
9. **Wallet flow**: no run with a real Phantom/Solflare/Backpack extension is recorded; it is tested against a scripted stand-in.
10. **Not built, and not claimed:** holder-concentration filings, push notifications (feeds are pull: Atom + JSON
    per token and per wallet), releasing idle admission slots.

## 🚀 Getting Started

### Prerequisites

Node ≥ 22. For the no-key check: no CoinGecko key, no LLM key, no wallet. For the live path: a CoinGecko Pro API key
(the on-chain endpoints are used through the pro host) and, optionally, an Anthropic key.

### Installation

**1. Check it without any key (about 2 minutes).**

```bash
npm ci
# Recompute one real filing: stored CoinGecko/RPC bodies -> SHA-256 -> every cited value -> RFC 8785 filing hash
# -> hour's Merkle root -> memo text. Fully offline (about 5 s):
npx tsx scripts/verify_filing.ts check evidence/verify/DKT-2026-000092.bundle.json
# Same, plus read the anchor transaction back from a public Solana RPC (tries api.mainnet-beta.solana.com, then
# solana-rpc.publicnode.com, which keeps only recent history; override with SOLANA_RPC_URL). Needs network. Last line printed: VERIFIED DKT-2026-000092: every step passed
npx tsx scripts/verify_filing.ts check evidence/verify/DKT-2026-000092.bundle.json --chain
# optional: the test suite and typecheck
npm test && npx tsc --noEmit    # 144 tests (vitest)
```

The check prints `PASS` for `bodies · pointers · filing_hash · merkle_root · memo_text` (and `chain_memo` with `--chain`) and
`VERIFIED DKT-2026-000092` (a $154,869 liquidity removal on a PumpSwap pool, filed 466 s after block time — one of
the late filings counted above — with amounts matched against the pool's own token accounts on chain). The same checks
run in the browser on `/verify/<filing no>` of the running app. The example used in the screenshots and the clip above
is `DKT-2026-000088` ([`evidence/verify/DKT-2026-000088.check.txt`](evidence/verify/DKT-2026-000088.check.txt)).

**2. Run it for real.** Needs a CoinGecko Pro key and builds its own ledger: the web UI shows nothing until the worker has created `data/docket.db`. The Anthropic key is last because the product works without it (template-only filings).

```bash
# the code reads process.env only (there is no .env loader): export the optional settings in .env.example
# (PORT, DOCKET_DB, SOLANA_RPC_URL, ANCHOR_KEYPAIR) and the keys below. Keys are never stored in the repo:
export COINGECKO_API_KEY=...        # a CoinGecko Pro API key; the worker caps itself at 21,000 credits/day
export ANTHROPIC_API_KEY=...        # the Drafter/Investigator; (with none, or `DOCKET_LLM=off`, filings are template-only)
npx tsx src/worker/main.ts          # the long-running loop, restart-looped by `scripts/worker-launch.sh` and not continuous: stopped 02:25–03:30 and 09:32–11:58 UTC on 12 Dec (one SQLite writer, data/docket.db)
# start the worker first: it creates data/docket.db, and the web UI exits with "ledger not found" until that file exists
PORT=3103 npx tsx src/web/server.ts # the read-only web UI; it holds no keys. Open http://localhost:3103
```

- To post Memo anchors, fund a keypair you own at `ANCHOR_KEYPAIR` (default `~/.config/docket/anchor.json`).
- Production runs the two processes as systemd units behind Caddy (`deploy/`, live at https://docket.edycu.dev);
  `scripts/worker-launch.sh` / `scripts/web-launch.sh` are restart loops for a dev machine.
- Instrument panel for a running ledger: `npx tsx scripts/docket_status.ts`.

## 🧪 Testing & CI

```bash
npm test                                            # 144 tests, vitest
npm run typecheck                                   # tsc --noEmit
npx tsx scripts/eval_agents.ts                      # 11 agent evals on recorded fixtures: no key, no network, no ledger
# the next two need a ledger (data/docket.db, created by the worker); on a fresh clone they report 0 filings
npx tsx scripts/audit_numerals.ts                   # re-read every stored body, recompute every filed figure
npx tsx scripts/anchor_status.ts data/docket.db --chain
```

```bash
npm i --no-save @playwright/test && npx playwright install chromium
npx playwright test                                 # 20 browser tests against an in-memory FIXTURE ledger (scripts/fixture_server.ts)
```

[`ci.yml`](.github/workflows/ci.yml) is a 6-stage pipeline on every push and pull request to `main`:

| Stage | What runs |
|---|---|
| 1 · Quality | `tsc --noEmit` (strict), vitest with coverage on Node 22 and 24, the 11 agent evals |
| 2 · Security | gitleaks over the full history (CoinGecko-key rule in `.gitleaks.toml`), `npm audit` on production deps, licence check |
| 3 · Proof | `verify_filing.ts check` on a real filing, offline and then `--chain` against the Solana mainnet memo (no key) |
| 4 · E2E | Playwright: 7 main public pages with no credentials and no console errors, the cited-figure → stored-call journey, `/judge`, no overflow at 375/768/1440 px on `/`, `/about`, `/judge` |
| 5 · Performance | Lighthouse CI on `/about`, `/judge` and `/` (accessibility ≥ 0.9 is a hard gate) |
| 6 · Deploy gate | all of the above on `main` |

Also: [CodeQL](.github/workflows/codeql.yml) (security-extended), [gitleaks](.github/workflows/gitleaks.yml) weekly,
Dependabot (grouped, monthly), secret scanning with push protection, and [releases](.github/workflows/release.yml):
v1.0.0 is cut by hand at the submission state, later versions bump from conventional commits. Browser and performance tools are installed with `--no-save`: the lockfile is the
live worker's, and changing it is a deliberate deploy.

**Deploys** run from the maintainer's machine with [`scripts/deploy-vps.sh`](scripts/deploy-vps.sh) (no host key is
stored in GitHub): it ships the committed tree, refuses a worker restart unless asked (`--worker`; a restart is a dated
gap in the ledger), checks `/healthz` and the worker heartbeat, and records a
[GitHub Deployment](https://github.com/edycutjong/docket/deployments) to `production`.

## 📁 Project Structure

```
src/worker/   the long-running loop: Differ → events → Investigator → Drafter → Clerk (gate) → anchorer
src/web/      read-only server-rendered UI + JSON/Atom API (no build step, no keys)
src/lib/      cg.ts (the one CoinGecko choke point) · rpc.ts · merkle.ts · anchor.ts · audit.ts
web/public/   verify-lib.js (the same code the browser and verify_filing.ts run) · fonts · og.png
config/       forms.json (pre-registered thresholds) · universe.json · public.json
scripts/      status, audit, evals, benches, offline verifier, launchers, deploy-vps.sh, fixture_server.ts
e2e/          Playwright browser tests (in-memory fixture ledger)
deploy/       systemd units + Caddyfile as running on the VPS
evidence/     machine-written results: audit · evals · bench · verify bundles · kill tests
docs/         architecture.{html,png} · PROOF.md (mainnet txs) · KILLTEST.md · SPIKE.md · DX-REPORT.md
ARCHITECTURE.md   the system as Mermaid diagrams, from the code as built
```

## 🗺️ Roadmap

- [x] Differ → Investigator → Drafter → Clerk (No-Numerals gate) → hourly Memo anchor
- [x] Offline and in-browser verification of a filing, down to the Solana memo
- [x] Amount-level chain check for swaps that move the pool's own token accounts
- [x] Wallet view (`/my`) with a free `signMessage` "count me"
- [x] Public URL: https://docket.edycu.dev (VPS, since 2026-12-13)
- [x] `drafts` schema migration (build 9c56489; was honest limit 7)
- [ ] Outside users
- [ ] Holder-concentration filings, push notifications

## 📽️ Demo Materials

- **Live app:** https://docket.edycu.dev · **judge tour:** https://docket.edycu.dev/judge · **landing:** https://docket.edycu.dev/about
- **Pitch deck:** https://docket.edycu.dev/deck (arrow keys; P for speaker notes; prints to PDF)
- **Architecture:** https://docket.edycu.dev/architecture.html
- **Clip:** [`docs/broll.gif`](docs/broll.gif) (11 s, above). The narrated demo video (2:59, captions on): [youtu.be/NiJ8Jz3abK4](https://youtu.be/NiJ8Jz3abK4).

## 📄 License

MIT — see [`LICENSE`](LICENSE).
