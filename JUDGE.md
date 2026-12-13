# Judge tour — Docket

**Live, with current numbers: [docket.edycu.dev/judge](https://docket.edycu.dev/judge).** This file mirrors it; its numbers
are the committed snapshot in the [README](README.md#-engineering-rigor) (ledger of 2026-12-12 15:40 UTC; the mainnet-transaction row is 2026-12-13 03:06 UTC; test counts from a hand run), the page's are read live.

> Docket files a numbered report when a long-tail Solana pool's liquidity is pulled. Every figure links to the CoinGecko
> response it was read from; each hour's Merkle root is anchored on Solana mainnet.

## The 3-minute path (no key, no wallet)

1. **Open a real event filing** — [`/f/DKT-2026-000088`](https://docket.edycu.dev/f/DKT-2026-000088). Click a blue figure
   (`$196,193`): you land on the stored CoinGecko response with the value marked at its JSON pointer.
2. **Re-check it in your browser** — [`/verify/DKT-2026-000088`](https://docket.edycu.dev/verify/DKT-2026-000088): every
   stored body re-hashed, every cited value re-read, the hour's Merkle root rebuilt and the memo read from a public Solana RPC.
3. **See what the Clerk refused to file** — [`/withheld`](https://docket.edycu.dev/withheld): real model drafts struck with
   a reason code.
4. **Break it on purpose** — [`/about#verify`](https://docket.edycu.dev/about#verify), press "Tamper": one digit changes
   and the same check goes red.
5. **Watch the CoinGecko calls** — [`/integrations/verify`](https://docket.edycu.dev/integrations/verify).
6. *(optional)* **Any wallet** — [`/my`](https://docket.edycu.dev/my): paste a public address; one lookup spends one credit
   of a shared key, nothing to sign.

## Receipts (committed snapshot; live values on `/judge`)

| | | Source |
|---|---|---|
| Filings | 104 (78 opening statements, 26 liquidity-event filings) | `scripts/docket_status.ts` |
| Unbound numerals | 0 of 104 filings; 2,302 facts re-verified | `evidence/audit/numerals-docket.json` |
| Drafts struck by the Clerk | 33 | `/withheld` |
| Mainnet transactions | 13 hourly roots + 3 heartbeats = 16 (2026-12-13 03:06 UTC) | [`docs/PROOF.md`](docs/PROOF.md) |
| Block time → filing, within 5 min | p50 63 s, max 240 s (n = 12); 14 of 26 later, counted apart | `evidence/bench/latency.json` |
| Agent evals | 11 / 11 | `evidence/evals/eval-agents.json` |
| Tests | 144 vitest + 20 Playwright | `npm test`, `npx playwright test` |

## Reproduce without our server

```bash
git clone https://github.com/edycutjong/docket && cd docket && npm ci
npx tsx scripts/verify_filing.ts check evidence/verify/DKT-2026-000092.bundle.json --chain
# last line: VERIFIED DKT-2026-000092: every step passed
```

The same command runs in CI on every push to `main` (Stage 3). The browser tests run against an in-memory **fixture** ledger
(`scripts/fixture_server.ts`), clearly separate from the product: the live ledger is only at docket.edycu.dev.

## Gaps in the record

The worker snapshots its pools every 60 s; gaps are never back-filled. Hosted on a VPS since 2026-12-13 02:52 UTC; before
that it ran on the team's Mac. Pool-snapshot gaps: 12 Dec 02:24–03:30, 04:20–04:23 and 09:31–11:58 UTC; 13 Dec 02:15–02:43
UTC (Mac reboot) and 02:50:56–02:52:39 UTC (the move to the VPS; worker down 62 s). `/judge` lists every interval over 90 s live from the ledger.

## Not done, said first

- The pre-registered 6-hour kill test missed its bar on both runs (run 2: 6 events within 5 minutes, 10 needed) — [`docs/KILLTEST.md`](docs/KILLTEST.md).
- No outside users yet; the wallet flow was tested with a scripted stand-in.
- `liquidity_events` answers for 3 of the 35 Solana DEXes we could test, so Raydium and Orca pools cannot be filed.
- The Investigator's follow-up tools are barely exercised; pool trades were never called.
- Not built: holder-concentration filings, push notifications, releasing idle admission slots.

Full list: README [Honest limits](README.md#honest-limits-10). Links: [live app](https://docket.edycu.dev) ·
[landing](https://docket.edycu.dev/about) · [architecture](https://docket.edycu.dev/architecture.html) · [repo](https://github.com/edycutjong/docket).
