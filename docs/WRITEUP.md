# My AI agent is not allowed to type a number

A token you hold has its liquidity pulled at 3 a.m. You find out from the chart. If you ask a chatbot what happened, it
will write you a fluent report with a dollar figure in it, and you have no way to tell whether that figure came from
anywhere.

I built [Docket](https://docket.edycu.dev) to file that report the other way round: a long-running worker that watches
long-tail Solana pools and, when liquidity is pulled, files a numbered report in which **every dollar figure and date
taken from CoinGecko links to the stored API response it was read from**, and the Merkle root of each hour's filings is written to
Solana mainnet. The rule that makes it work is simple to state: the language model writes the words, and it is never
allowed to type a number.

Live: [docket.edycu.dev](https://docket.edycu.dev) · three-minute tour: [/judge](https://docket.edycu.dev/judge) ·
code: [github.com/edycutjong/docket](https://github.com/edycutjong/docket) (MIT). Data by CoinGecko API.

## The Drafter gets slots, not values

The pipeline is Differ → Investigator → Drafter → Clerk → ledger → anchor. The Differ compares 60-second pool snapshots
from CoinGecko's on-chain API; a reserve move triggers a read of `liquidity_events` for that pool. Then a model (the
Drafter) is asked to describe the event, but it never sees the values. It gets fact *ids* and labels, and it writes a
template:

```text
On {{fact:event_time}}, the liquidity pool on {{fact:dex}} for {{fact:token}} had its reserves reduced in
transaction {{fact:tx}}, sent by {{fact:sender}} ...
```

Every CoinGecko figure is built by plain code from a stored response (the few values Docket derives itself, such as clock
times, counts and the share, are sealed by the hash but point to no stored response). The worker passes every CoinGecko call through one choke point
(`src/lib/cg.ts`) that keeps the gzip'd body and its SHA-256, and a fact is a JSON pointer into one of those bodies:

```ts
// src/worker/facts.ts (excerpt)
export function sourcedFact(db: DB, o: { id: string; type: 'cg' | 'chain'; call_id: string; pointer: string; fmt: Fmt; label?: string }): Fact {
  const b = loadBody(db, o.call_id);
  // ...
  const v = getPointer(b.body, o.pointer);
  // ...
  const formatted = format(o.fmt, raw);
  return { id: o.id, type: o.type, fmt: o.fmt, raw, formatted, call_id: o.call_id, pointer: o.pointer, body_sha256: b.sha256 /* , label */ };
}
```

So when a page shows `$196,193`, that string is `format('usd', raw)` of the value at
`/data/0/attributes/volume_in_usd` inside a specific stored response, and clicking it opens that response with the value
marked.

## The Clerk is the part that says no

The Clerk is deterministic code, no model. Before anything is filed it runs the template through a gate:

```ts
// src/worker/clerk.ts (excerpt)
export function gateTemplate(tpl: unknown, o: { declared: Set<string>; absent?: Set<string>; claim?: Claim; net?: NetOptions; anchored?: boolean }): GateFail | null {
  if (typeof tpl !== 'string' || !tpl.trim() || tpl.length > 1200) return { reason: 'SCHEMA' };
  const lit = literalOf(tpl);
  if (/[{}]/.test(lit)) return { reason: 'SCHEMA' };
  const hit = noNumerals(lit, o.net);
  if (hit) return hit.reason === 'DIGIT_IN_PROSE' ? { reason: hit.reason } : { reason: hit.reason, ...(hit.word ? { word: hit.word } : {}) };
  for (const id of slotsOf(tpl)) {
    if (!o.declared.has(id)) return { reason: 'UNKNOWN_SLOT', word: id };
    if (o.absent?.has(id)) return { reason: 'UNBOUND_FACT', word: id };
  }
  if (o.claim) {
    const c = claimLint(lit, o.claim);
    if (c) return c;
  }
  // ... plus: every sentence must cite at least one slot
}
```

Three things are checked on the prose outside the slots:

1. **No digits**, in any Unicode script. "$196k" or a superscript two is an untraceable number.
2. **No number words.** "Two hundred", misspellings of it, and ordinals. This one surprised me.
3. **No claim the facts don't support.** Prose can be digit-free and still false: "liquidity was added" for a removal,
   or "a change" when the event was a removal.

Here is what that looked like on a real event. For filing `DKT-2026-000088` the Drafter's first attempt said the pool
"recorded a liquidity **change**". The event was a removal, so the Clerk struck it as `CLAIM_MISMATCH`. The second
attempt said the reserve was read "at the **first** snapshot after it". "First" is an ordinal, a number word, so it was
struck as `NUMBER_WORD`. The third attempt passed and was filed 35 s after the block. Both struck drafts are public on
[`/withheld`](https://docket.edycu.dev/withheld), with digits masked, because a refusal you cannot see is not much of a
guarantee.

On the ledger snapshot in the README, the gate had struck 33 organic drafts against 104 filings, and an audit script that
re-reads every stored body and recomputes every filed figure found **0 unbound numerals in 104 filings** (2,302 facts
re-verified). The gate is also tested by property: random digit-free templates never leave an unbound numeral
(`fast-check`, `test/clerk.test.ts`).

## Anyone can check a filing without trusting the server

A filing's facts, its text and its template are canonicalised (RFC 8785) and hashed. Each hour that has filings gets a
Merkle root, and the worker writes that root to Solana mainnet in a Memo transaction from a fee wallet that only ever
signs memos:

```text
docket:v1|root|2026-12-12T04|seq=88-93|n=6|9e6bcc557562d8acb168bd80df2c7b8efb956d803de9fa2720d9cc0792ebb244
```

The `/verify/<filing>` page recomputes all of it in your browser, with the same `verify-lib.js` the CLI uses, and then
reads the memo straight from a public Solana RPC. From a terminal, with no key and no Docket server:

```bash
git clone https://github.com/edycutjong/docket && cd docket && npm ci
npx tsx scripts/verify_filing.ts check evidence/verify/DKT-2026-000092.bundle.json --chain
# ...
# VERIFIED DKT-2026-000092: every step passed
```

That command also runs in CI on every push to main, against mainnet. On the landing page there is a "Tamper" button that changes
one digit in the page's copy of a real filing and re-runs the check, so you can watch it fail.

What the memo proves is narrow, and I try to say so everywhere: that this exact set of filings existed by the anchor's
block time. It does not prove CoinGecko's response was true. Docket attests what CoinGecko returned, and when.

## What I got wrong

I pre-registered a kill test: in a 6-hour run, detect at least 10 liquidity events within 5
minutes of their block, or drop the idea. **It missed its bar twice.** Run 1 saw 2 within 5 minutes. After one widening
of the watched universe, run 2 recorded 10 events and detected 6 within 5 minutes. Both runs are published as failures
in [`docs/KILLTEST.md`](https://github.com/edycutjong/docket/blob/main/docs/KILLTEST.md); I kept building with the bar
unchanged rather than re-scoring them.

Part of the reason is outside my code: CoinGecko's `liquidity_events` answered for 3 of the 35 Solana DEXes I could
test, so Docket cannot file events for Raydium or Orca pools at all. Part of it is mine: of 26 liquidity filings, 14 were
filed more than 5 minutes after the block (restarts, gaps, pools that joined the watch list after the event). The 12
filed within 5 minutes have a p50 of 63 s. Both numbers are printed; the late ones are labelled late, not dropped.

The ledger is also not continuous. The worker moved from my Mac to a VPS on 2026-12-13, and every interval longer than 90 s without a pool
snapshot is listed live on [/judge](https://docket.edycu.dev/judge). Nothing in a gap is back-filled.

Other limits, briefly: no outside users yet; the Investigator's follow-up tools are barely exercised; the wallet flow was
tested against a scripted stand-in rather than a real extension.

## What I would keep

The split is the transferable idea, and it isn't specific to crypto. If a model's output has to be trusted for numbers,
don't ask it to be careful with numbers: take the numbers away from it, make every figure a pointer into a stored
source, and put a deterministic gate in front of the record that refuses and shows its refusals.

Try it: [docket.edycu.dev/judge](https://docket.edycu.dev/judge) · source:
[github.com/edycutjong/docket](https://github.com/edycutjong/docket). If something on a filing looks wrong, open an issue
with the filing number.

*Data by [CoinGecko API](https://www.coingecko.com/en/api).*
