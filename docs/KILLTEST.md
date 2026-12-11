# KILLTEST — can Docket see real liquidity events within 5 minutes, on budget?

**Result: PENDING.** The 6-hour window runs 2026-12-11 20:23:55 → 2026-12-12 02:23:55 UTC (03:23:55 → 09:23:55 WIB).
The verdict is written here from `evidence/killtest/report.json` once the window closes. It is never written ahead of the
data.

## Pre-registered before any data (config/forms.json `kill_test`, config/universe.json)

- **Pass** = **≥ 10 events detected ≤ 300 s after their onchain `block_timestamp`** within the 6 h window, **and**
  projected credits/day ≤ 25,000 by Docket's **own** local count. An *event* is a `liquidity_events` row returned with
  `volume_in_usd_greater_than=1000` (the filing floor), so every counted event could be filed. Rows with onchain time
  before the window starts are excluded.
- **Fail** = docket is dropped (rule 12 path). A widen-once retry (wider band, $500 floor) happens only if the human
  says yes (HUMAN-TODO 15). The default without a yes is no retry.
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
