# PROOF — real Solana mainnet transactions

**Status 2026-12-12 03:26 WIB: no mainnet anchor yet. Blocked on the anchor keypair**, which only the human
creates and funds (`~/.config/docket/anchor.json`, Memo-only, ~0.05 SOL). Docket never creates, funds or airdrops a
mainnet key. Until the key exists, the product runs with `ANCHOR=off` and says "not anchored". No transaction link
below is a placeholder: a row appears only when `scripts/anchor_heartbeat.ts` (or the worker's anchorer) confirms a
mainnet transaction and reads it back.

What is proven so far, and labelled as such:
- **Code path, local validator (NOT mainnet):** `ANCHOR_CLUSTER=localnet npx tsx scripts/anchor_heartbeat.ts` against a
  local `solana-test-validator` signed, sent and confirmed a Memo with
  `docket:v1|hb|2026-12-11T20|n=0|e3b0c442…b855`. The memo text was read back from the confirmed transaction's
  logs: `evidence/anchor/localnet-heartbeat-2026-12-11T20.json`.
- **Devnet:** not possible unattended. The devnet RPC faucet answers HTTP 410 "The RPC faucet is closed on this
  cluster", and the web faucet needs a human.

Memo format (parsed back by `/verify`, `src/lib/anchor.ts` `parseMemo`):
`docket:v1|root|<hour UTC>|seq=<first>-<last>|n=<count>|<merkle root hex>` for an hour with filings;
`docket:v1|hb|<hour UTC>|n=0|sha256("")` for a liveness heartbeat (at most every 6 h, labelled "heartbeat").
Merkle: binary SHA-256, leaf `sha256(0x00‖filing_hash)`, node `sha256(0x01‖left‖right)`, odd node carried up
(`src/lib/merkle.ts`).

## Mainnet transactions

| When (UTC) | What | Memo | Solscan |
|---|---|---|---|
| 2026-12-12T03:30:18.000Z | heartbeat anchor (n=0, slot 480454520) | `docket:v1|hb|2026-12-12T03|n=0|e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` | [5cHJiFnNauM51WEK…](https://solscan.io/tx/5cHJiFnNauM51WEK98sQMgnBW3KYadK4cnpHM8itz3mcqQdHZ3rNdZggBXUUg9UV8t7CZdQhP84QYUaQmextbYj9) |
