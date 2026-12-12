# Architecture

Drawn from the code as built (read from `src/` on 2026-12-12). Every node names the file that does the work. The
polished figure is [`docs/architecture.png`](docs/architecture.png) ([source](docs/architecture.html)); this file is the
same system as diagrams you can diff.

**One rule shapes everything:** the worker is the only process that writes to SQLite or calls CoinGecko / Anthropic /
Solana-with-a-key. The web server opens the ledger read-only and holds no keys; its few write routes (`/api/v1/admit`,
`/api/v1/my*`) are proxied to the worker over a unix socket (`src/web/server.ts` `proxyCtl` → `src/worker/ctl.ts`,
`data/worker.sock`, mode 0600).

## 1. Write side — from a CoinGecko response to a filing

```mermaid
flowchart LR
  CG[("CoinGecko On-Chain API<br/>GeckoTerminal, networks/solana")]
  RPC[("public Solana RPC<br/>getTransaction")]

  subgraph W["worker  ·  src/worker/main.ts (single SQLite writer)"]
    direction LR
    CGC["cg.ts<br/>the one CoinGecko choke point<br/>gzip body + SHA-256 + credits"]
    DIF["differ.ts<br/>price-adjusted reserve moves<br/>every snapshot_s (forms.json)"]
    EV["events.ts<br/>walks liquidity_events cursor<br/>to rows already seen"]
    INV["agents.ts · Investigator<br/>claude-sonnet-5-5, tool_choice auto<br/>fenced follow-up tools"]
    CLS["classify.ts<br/>verifyLabel() re-checks the label"]
    FRM["forms.ts + facts.ts<br/>facts = call_id + JSON pointer<br/>chainCheck / amountCheck"]
    DRF["agents.ts · Drafter<br/>claude-haiku-5-5<br/>fact ids + labels, never values"]
    CLK["clerk.ts<br/>gateTemplate(): No-Numerals gate<br/>render() fills slots, filingHash()"]
    ANC["anchorer.ts<br/>sealHour() Merkle root<br/>anchorTick() posts Memo"]
  end

  DB[("data/docket.db<br/>calls · filings · drafts<br/>anchors · snapshots")]
  SOL[("Solana mainnet<br/>Memo program")]

  CG --> CGC --> DIF --> EV
  EV --> FRM
  EV -. "label needed" .-> INV --> CLS --> FRM
  CGC --> DB
  RPC --> FRM
  FRM -- "facts" --> DRF --> CLK
  CLK -- "pass: FILED" --> DB
  CLK -- "fail: STRUCK (drafts table, public at /withheld)" --> DRF
  DB --> ANC --> SOL
  ANC -- "root + memo sig" --> DB
```

What the gate does (`src/worker/clerk.ts` `draftContext`): the Drafter returns a sentence template with `{{fact:ID}}`
slots. `gateTemplate` rejects digits in prose (`DIGIT_IN_PROSE`), number words (`NUMBER_WORD`, `OOV_WORD`), slots that
were not declared (`UNKNOWN_SLOT`), slots for a fact that is absent (`UNBOUND_FACT`), sentences with no fact slot (`UNANCHORED_SENTENCE`), claims the facts do not support (`CLAIM_MISMATCH`) and malformed output
(`SCHEMA`). A rejected draft is stored in `drafts` with its reason and the Drafter is asked again, up to
`1 + retries` times (default 3 attempts); if none passes — or the Drafter errors — the deterministic template is filed
and says so. The Clerk, not a model, fills every slot from a fact that carries a `call_id` and a JSON pointer into a
stored response.

## 2. Read side — what a visitor can recompute

```mermaid
flowchart LR
  V(["visitor's browser"])
  subgraph S["web  ·  src/web/server.ts (read-only SQLite, no keys)"]
    PG["pages.ts / mypages.ts / jsonview.ts<br/>/ · /f/:no · /c/:call · /withheld<br/>/verify/:no · /my · /t/:mint · feeds"]
    API["/api/v1/ledger · head · filings<br/>withheld · integrations"]
  end
  LIB["web/public/verify-lib.js<br/>the same file the browser and<br/>scripts/verify_filing.ts import"]
  DBR[("data/docket.db<br/>(opened readonly)")]
  CTL["worker.sock<br/>/admit /my /nonce /count"]
  RPC[("public Solana RPC<br/>CORS open")]

  V --> PG
  V --> API
  PG --> DBR
  API --> DBR
  PG -- "POST routes only" --> CTL
  V -- "loads" --> LIB
  LIB -- "1 re-hash stored bodies · 2 re-read cited values<br/>3 filing hash (RFC 8785) · 4 Merkle root<br/>5 memo text" --> V
  LIB -- "6 read the Memo tx back" --> RPC
```

`/verify/<no>` runs seven checks in the browser; `npx tsx scripts/verify_filing.ts check <bundle> --chain` runs the
same library from a terminal with no Docket server. Check names printed by the CLI: `bodies · pointers · filing_hash ·
merkle_root · memo_text · chain_memo`.

## 3. Ledger tables that carry the guarantees

| Table (`src/lib/db.ts`) | Holds | Why it matters |
|---|---|---|
| `calls` | every CoinGecko / Solana RPC response as a gzip'd body + its SHA-256 + credits spent | the evidence a cited value points into |
| `snapshots` | which stored `pools/multi` call is the snapshot at a given time | lets a filing show the reserve before and after |
| `triggers`, `agent_runs` | why a filing was attempted; each Investigator / Drafter run | the audit trail behind a label |
| `drafts` | every Drafter attempt with `verdict` filed or withheld and the gate `reason` | the public `/withheld` page |
| `filings` | append-only, `seq`, facts JSON (each fact = `call_id` + JSON pointer), `filing_hash` (RFC 8785 + SHA-256) | the record a visitor recomputes |
| `anchors` | one row per sealed UTC hour: seq range, Merkle root, memo signature, slot, status | ties filings to the Solana Memo |

Facts live inside each filing's JSON record, not in a table of their own: that is what lets a filing be recomputed from
stored bytes alone.

## Honest notes on this diagram

- The Investigator's pool-trade and wallet tools are wired, fenced by `fence()` and tested. On the live ledger there are
  0 pool-trade calls and 9 wallet-trade calls, all HTTP 400 (`Invalid range: to/from cannot be in the future`): the
  request window reached past now. `followUpWindow()` now clamps it; the running worker picks that up at its next restart.
- The drafts `CHECK` constraint in `src/lib/db.ts` does not list `UNANCHORED_SENTENCE`, which `clerk.ts` can return;
  that case errors the filing job instead of recording a struck draft. Known, documented in the README's honest
  limits, not yet migrated.
