# KILLTEST — can Docket see real liquidity events within 5 minutes, on budget?

> **Update 2026-12-12 03:30 UTC (10:30 WIB) — run 2.** After this FAIL the human chose the widen-once retry that was
> pre-registered before any data: this file's first version (commit 357db0b, 20:27 UTC — before run 1's first event at
> 21:25 UTC) already reads "A widen-once retry (wider band, $500 floor) happens only if the human […]". The exact band (reserve
> 10K–5M USD) is first committed in 9fa471e, after run 1 failed, so what was pre-registered in public is the retry and the $500
> floor; the band numbers are the retry's own. Applied as chosen: reserve 10K–5M USD, LIQ-1
> floor $500, the same 3 covered DEXes; universe re-picked by the same rule = 50 PumpSwap pools (`config/universe.json`,
> commit 9fa471e; the `amendment` timestamp there is when it was applied, not when it was chosen). Run 2 records 03:30:40 → 09:30:40 UTC (10:30:40 → 16:30:40 WIB) into
> `evidence/killtest-run2/` against the **same bar** (≥ 10 events detected ≤ 300 s, ≤ 25,000 credits/day). Its verdict
> will be added below as "Run 2"; a FAIL there ends the project, with no third run. Run 1 below stands exactly as published
> and is never re-scored. The worker was restarted on the widened universe, on the same ledger.

**Result: FAIL — 2 of the required 10 events were detected within 5 minutes of their onchain time.** Credits were within
budget. Under the pre-registered rule, Docket is dropped (see "Consequence" below).

Window: 2026-12-11 20:23:55 → 2026-12-12 02:23:55 UTC (03:23:55 → 09:23:55 WIB), 6.0 h, 50 PumpSwap pools.
Source: `evidence/killtest/report.json` (written by the recorder at 02:23:56 UTC) and `evidence/killtest/events.jsonl`.

| Measure | Pre-registered bar | Measured |
|---|---|---|
| Events (liquidity_events rows ≥ $1,000) recorded | — | **3** (all `remove`) |
| …of which detected ≤ 300 s after `block_timestamp` | **≥ 10** | **2** ✗ |
| Detection latency p50 / max | — | 163 s / 804 s (the 804 s one came via the 15-min sweep) |
| Credits/day, Docket's own local count (projected) | ≤ 25,000 | **10,792** ✓ |
| HTTP non-2xx / errors | — | 0 / 0 |

The three events: CARDCUDDLE remove $50,637 (block 21:25:41 UTC), TENEO remove $15,623 (00:36:17 UTC), TOWN remove
$53,276 (01:21:53 UTC). The recorder made 308 trigger checks, 647 rechecks, 1,200 sweep checks and 159 diagnostic probes;
333 trigger/recheck slots were skipped by the paced 4,000/day budget (documented above, a pacing of the registered cap).

**What failed:** the event rate, not the latency or the budget. The 50-pool universe (amended once, before H2, to the 3 DEXes
where CoinGecko indexes `liquidity_events`) produced about one $1,000+ event every two hours. The look-back recorded
before the window (6 events in the prior 6 h) had already flagged this. No threshold was tuned. (Run 1 verdict, as written at the time: the retry then needed a human yes and none had been given yet; the human gave it afterwards, see the update at the top.)

**Filed half (context only, not part of the verdict):** the product worker running beside the recorder (its own ledger since
2026-12-11 20:46:01 UTC) filed all three as LIQ-1: CARDCUDDLE 45 s, TENEO 72 s and TOWN 61 s after the block time. Its own trigger path saw CARDCUDDLE
in time, while the recorder only caught it on the sweep at 804 s. Counting the worker's detections instead would still give 3 events, not 10,
so the verdict stands either way. Its numbers:
`evidence/ledger/status-at-kill.json`, first filing `evidence/ledger/DKT-2026-000051.json`.

**Consequence (run 1, at the time):** under the pre-registered kill rule, Docket is dropped — superseded at 03:30 UTC by the human's widen-once decision (see the update at the top). The worker is stopped and the repo is kept.
The drop itself was left to the human.

## Pre-registered before any data (config/forms.json `kill_test`, config/universe.json)

- **Pass** = **≥ 10 events detected ≤ 300 s after their onchain `block_timestamp`** within the 6 h window, **and**
  projected credits/day ≤ 25,000 by Docket's **own** local count. An *event* is a `liquidity_events` row returned with
  `volume_in_usd_greater_than=1000` (the filing floor), so every counted event could be filed. Rows with onchain time
  before the window starts are excluded.
- **Fail** = docket is dropped (rule 12 path). A widen-once retry (wider band, $500 floor) happens only if the human
  says yes. The default without a yes is no retry.
- **Event time:** branch (a). CoinGecko `block_timestamp` was RPC-verified in the spike (`docs/SPIKE.md` (g)), so
  the strict onchain-time reading applies. No amendment.
- **Credits:** Docket's own count through `src/lib/cg.ts`, about 1 credit per call (`docs/SPIKE.md` (b)). The
  account-wide `/key` reading is logged as context only. The key is shared by four entries, so a sibling's usage can
  never kill Docket.

## How it runs

`scripts/killtest.ts` is a minimal Differ plus an events recorder. It is independent of the Clerk and the Drafter and
runs at the cadence the worker ships:

| Step | Cadence | Call |
|---|---|---|
| snapshot | every 60 s | `pools/multi` for all 50 pools (1 call) |
| trigger | per snapshot | price-adjusted reserve move ≥ $1,000 (`src/lib/differ.ts`), 3-min per-pool cooldown, largest moves first → `liquidity_events` with the $1,000 floor |
| recheck | +60 / +120 / +240 s after an empty trigger check | same call (CoinGecko indexing lag) |
| diagnostic | after the last empty recheck | ONE call without the floor, page 1. It only counts rows under $1,000 (`diag_sub_floor_rows`) and never counts toward the bar |
| sweep | every 15 min | `liquidity_events` with the floor on all 50 pools, cursor-walked while every row on the page is new |

Triggers, rechecks and diagnostic probes share the pre-registered **4,000/day** trigger budget. It is paced by a
token bucket (refill 4,000/86,400 s, burst 120; `TokenBucket` in `src/lib/differ.ts`, unit-tested) so the recorder
never spends the day's budget in the first hours and then goes blind. The pacing is an implementation of the
registered cap, not a changed value.

Launch (detached, survives the session): `scripts/killtest-launch.sh`, which runs `nohup caffeinate -is tsx
scripts/killtest.ts`. A re-launch resumes the same window from `evidence/killtest/state.json`, and seen event ids
reload from `events.jsonl`.

| File | Content |
|---|---|
| `evidence/killtest/heartbeat.json` | pid, last loop time, events so far (rewritten every loop) |
| `evidence/killtest/events.jsonl` | one line per counted event: pool, kind, USD, `block_timestamp`, `detected_at`, `latency_s`, via, `call_id`, `body_sha256` |
| `evidence/killtest/calls/<call_id>.json` | the stored raw response of every call that produced a counted event |
| `evidence/killtest/report-interim.json` | every 15 min |
| `evidence/killtest/report.json` | at the end; `pass` is true or false |
| `evidence/killtest/run.log` | every event, error and non-2xx |

## Context recorded before the window (not part of the verdict)

A look-back on the same 50 pools (`evidence/spike/rate.json`) counted 6 floor-crossing events in the 6 h before the
window and 9 in the 24 h before it. That is below the bar of 10. No value was changed because of this number.

## Run 2 — verdict: FAIL (the pre-registered bar was not met)

Written 2026-12-12T09:31Z from `evidence/killtest-run2/report.json` (`final: true`, written 09:30:42Z) and `events.jsonl`.
Same bar as run 1, applied unchanged: ≥ 10 events detected ≤ 300 s after onchain time, ≤ 25,000 credits/day.

| | Run 2 | Bar |
|---|---|---|
| Window | 2026-12-12 03:30:40Z → 09:30:40Z (6 h), 50 PumpSwap pools | 6 h |
| Events recorded (remove, ≥ $500) | **10** | — |
| Detected ≤ 300 s after block time | **6** (49, 30, 216, 198, 14, 193 s) | ≥ 10 |
| Detected later | 4 (844, 864 and 568 s via the sweep, 515 s via a trigger check) | — |
| Latency, all 10 | median 207 s (the recorder's nearest-rank p50 is 216 s), max 864 s, min 14 s | — |
| Credits per day, projected | 10,792 (2,698 local credits in the window) | ≤ 25,000 ✓ |
| Errors / non-2xx | 0 / 0 | — |

**Verdict: FAIL on event count.** Widening the universe raised the event rate from 3 recorded in 6 h (run 1) to 10, and
the detected-within-5-minutes count from 2 to 6; it did not reach 10. The credit bar passed with wide margin. The
pre-registered consequence is stated above: a FAIL here ends the project, with no third run. Run 1 and run 2 both stand
as published; neither is re-scored and the bar was not changed after seeing the data.

