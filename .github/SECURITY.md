# Security Policy

## Supported versions
| Version | Supported |
|---|---|
| latest (`main`, deployed at https://docket.edycu.dev) | ✅ |

## Reporting a vulnerability
Please **do not** open a public issue. Report privately:
- email **edy.cu@live.com**, or
- GitHub [private vulnerability reporting](https://github.com/edycutjong/docket/security/advisories/new).

You will get an acknowledgement within 48 hours and a fix timeline after triage.

## What the design already limits (each backed by code)
- The web server holds **no keys** and opens the ledger read-only (`src/web/data.ts`, `openRo`); its only writes go to
  the worker over a local socket (`/api/v1/admit`, `/api/v1/my*`), rate-limited per IP.
- The anchor keypair signs **Memo-program transactions only** (`src/lib/anchor.ts`); it holds a small fee balance.
- Filings are append-only: the `filings` table has triggers that refuse UPDATE/DELETE (`src/lib/db.ts`, `test/db.test.ts`).
- Secrets never enter the repository: gitleaks runs over the full history in CI with a CoinGecko-key rule (`.gitleaks.toml`).
