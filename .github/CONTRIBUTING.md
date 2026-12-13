# Contributing to Docket

Thanks for your interest. Docket's one rule is also the contribution rule: **no figure without its source.**

## Getting started
1. Fork, then branch from `main`: `git checkout -b feat/your-change`
2. `npm ci` (Node ≥ 22)
3. No key needed for the checks: `npx tsx scripts/verify_filing.ts check evidence/verify/DKT-2026-000092.bundle.json --chain`
4. A browsable fixture ledger (in memory, no keys): `PORT=3199 npx tsx scripts/fixture_server.ts`
5. For a real ledger you need a CoinGecko Pro key; see the README's Getting Started.

## Before you open a PR
- `npm run typecheck` and `npm test` pass; `npx tsx scripts/eval_agents.ts` passes.
- Browser tests: `npm i --no-save @playwright/test && npx playwright test` (they start the fixture server themselves).
- A behaviour change comes with a test; a bug fix comes with a regression test named after the defect.
- A new number in README/docs must be produced by a script in `scripts/` and land in `evidence/`.
- Conventional commits (`feat:`, `fix:`, `docs:`, `chore:`): releases are versioned from them.

## Bugs and requests
Use the issue templates. For anything security-related, see [SECURITY.md](SECURITY.md) instead.
