# v0.7 T2: the 2026-11-24 lockup, classified and measured on the C++ core

Date: 2026-12-08. Plan: `docs/superpowers/plans/2026-12-10-v07-pedestrian-rider-crash.md`, Task 2. Branch `v07-t2` (from `v07` at `d3350aa`). Measurement only: no `native/` change, no `studio/` change. Core binary: `junction_core_cli` sha256 `01772e29019a8aca8c52f3822d8ad76517d06d75cdc72aa496a5847252fef99d` (built here, equal to the T0 build). Machine-readable record: `docs/superpowers/research/2026-12-10-v07-lockup-baseline.json` (this is the file T4's lockup test reads). Register rows: K-230 to K-243 (section 2.12 of `2026-12-10-v07-rules-register.md`).

## 1. Conclusion (exactly one of the three)

**Recorded conclusion: 1, not reproduced** (`conclusion.id = 1`, `conclusion.label = "not_reproduced"` in the JSON).

In 36 runs (3 settings x 12 seeds x 1800 s, new switches absent) the core produced **no keep-clear stall (nothing classified `exit_blocked` and not caused by a wreck) and no car-pedestrian mutual wait** (`mutual_wait_pairs` = 0 in all 36 runs; the longest a crosswalk walker stood still while crossing was 0 s; the longest a vehicle waited for a walker without a break was 20 to 23 s). The mechanism of the 2026-11-24 event (vehicles standing on the far crosswalk or inside the junction, pedestrians blocked, cars waiting for pedestrians, a cycle) did not appear.

**But the core does lock up, by a different mechanism, and the controller must know that.** 13 of the 36 runs contain a permanent or very long stall (12 runs have a global stretch of 389 to 1728 s without a single vehicle completing). All 13 are the same chain: a `conflict_overrun` or `red_overrun`, then `contact`, then two `vehicle_disabled` events in the middle of the junction (within 3 m of the junction centre); the disabled vehicles stay where they are for the rest of the run (nothing removes a wreck), and every approach queues up behind them. This is a **wreck-blocked junction** (`root = wreck_blocked`, K-241). It is not one of the three mechanisms the plan names, so it does not count toward 2 or 3 (K-242). It is the largest lockup finding of this task and v0.7 has no item for it (wreck clearance, or avoiding the collision).

**The literal K-239 rule would have given 3.** One run (default seed 12) has a 313 s stall of the north approach whose last frame has a vehicle waiting for `pedestrian_crossing`. The rule written before the runs (K-239: any `pedestrian_band_wait` stall means conclusion 3) therefore says 3 (`conclusion.literal_k203 = 3` in the JSON). On inspection this stall is not a mutual wait (section 3.3), so I recorded 1 using the supplement K-242, which I wrote after seeing the first sweep (the register says so). **If the controller prefers the literal rule, the recorded conclusion becomes 3 and T4's lockup test would then have to show that one starvation stall disappears; I do not recommend that.** The stall is a left-turning car that never finds a gap because the pedestrian queue is saturated.

What T4 should assert for conclusion 1 (plan T4 test 6): the positive control (PC-B below) is still flagged as a stall when `pedestrian_yield` is on, because V7-02 does not remove externally held vehicles; there is no 2026-11-24 stall to disappear; the on-versus-off comparison (K-151, K-152) runs over the same 36 runs. The wreck stalls are in the baseline; T4 must not read their disappearance or persistence as a V7-02 effect (they are the same with the switch on unless the yield rule avoids the first collision, which is a separate question; report the number of wreck runs on both sides).

## 2. What was run

- Scene (K-230): `sandboxPackage({ scenarioId: "junction", settings: { seed, ... }, durationS: 1800, crashPhysics: true })`, Studio defaults D-A (world-v1 crash physics on, no `behaviourSource`), one lane per approach. Settings: `default` = `{}`, `heavy30` = `{ heavyShare: 0.3 }`, `ped2` = `{ pedestrianScale: 2 }`. Seeds 1 to 12. Each (setting, seed) is one job under `flock /tmp/junction-heavy.lock thermal-run 12 82`, started one at a time with Tctl below 70 C (the jobs reported 61 to 66 C; a run takes about 6 s). The lockup runs were done twice (the second pass added the `root` field); the 36 `stream_sha256` values are identical between the two passes.
- Measurement code: `research/v07/lockup-metrics.mjs` (pure; 8 unit tests in `lockup-metrics.test.mjs`, hand-computed expectations), `lockup-scene.mjs` (package, route links, controls), `lockup-run.mjs` (one run per call, streaming the core output), `lockup-conclusion.mjs` (+ tests), `lockup-report.mjs` (writes the JSON). Core tests: `research/corridor-native-v07-lockup.test.mjs` (6 tests).
- Pending age is taken from events: `pedestrian_requested` to `spawn` (or `pedestrian_crosswalk_enter`) of the same walker; a walker still waiting at the end counts at its age then (K-232 and the register). The frame `observation.pending` is not used.
- Stalls (K-231, K-196 rows): a stretch of 300 s or more in which something is waiting in the scope and nothing completes in it. Scopes: global (K-153), each approach (a vehicle of that approach is in the network), each crosswalk (the pedestrian queue is not empty).

## 3. Classification of the stalls by cause

### 3.1 Counts

Over the 36 runs, 64 stalls (all scopes) were found. By `root` (K-241): **63 `wreck_blocked`**, **1 `ped_starvation`** (the default seed 12 north approach), 0 `exit_blocked`, 0 mutual wait. By the registered `cause` (K-236, snapshot of the stall's last frame) the 63 wreck stalls read `queue` (61) or `pedestrian_band_wait` (2 crosswalk stalls), which is why `cause` alone is misleading and `root` was added.

Runs with a wreck stall: default seeds 4, 5, 7, 11; heavy30 seeds 1, 6, 7, 10, 12; ped2 seeds 2, 6, 7, 12 (13 of 36). Twelve of them have a global stall: default-s4 1118.9 s, s5 669.3, s7 1373.1, s11 1728.0; heavy30-s1 1074.0, s6 577.2, s10 524.8, s12 389.5; ped2-s2 447.1, s6 1719.6, s7 1722.4, s12 574.2. heavy30-s7 has one approach stall (west, 1438 to 1800 s) and a gap of only 171.5 s. The other 23 runs: longest gap without a completion 25.8 to 148.6 s.

Evidence for the chain (default seed 11 and seed 4, forensic frame by frame): default-s11: `conflict_overrun south-0006` at 71.9 s, `contact north-0003+south-0006` at 73.5 s, both `vehicle_disabled` by 74.6 s at about (-1.8, 1.5) m, global stall from 72.0 s to the end of the run (11 vehicles completed in 1800 s). default-s4: `conflict_overrun west-0028` 545.0 s, `contact east-0023+west-0028` 547.8 s, `vehicle_disabled` at 548.5 and 549.0 s; stall from 681 s on (the approaches had other completions until their queues reached the junction). The first event is a vehicle that could not stop for a conflict (`conflict_overrun`) or ran a red (`red_overrun`), then met another vehicle in the box: a vehicle-vehicle event, not a pedestrian event. Pedestrian contacts in the 36 runs: 1 in total (`pedestrian_overrun` or `pedestrian_crossing_overrun`, K-232).

### 3.2 Why this is not keep-clear (G20) and not a mutual wait

- `exit_blocked` (a vehicle in scope with `wait_reason downstream_queue` in the stall's last frame) occurs in no stall. `downstream_queue` waits appear in the stall histograms only before the last frame (a few percent of vehicle-ticks), as vehicles pile up behind the wreck; they are an effect, not the start.
- Mutual wait (K-234): 0 pairs in 36 runs. `max_stationary_walker_s` = 0 in all 36 runs (no crossing walker was ever stationary while crossing). `max_vehicle_pedestrian_wait_s` 20.3 to 22.7 s per run (a vehicle waiting through one pedestrian crossing cycle).

### 3.3 The one non-wreck stall: default seed 12, north approach, 1066.8 to 1379.9 s (313.1 s)

The head vehicle `north-0060` stood at the stop line (s 104 m, speed 0) for the whole stretch; its `wait_reason` cycled `signal`, `conflict`, `pedestrian_crossing`. Frame by frame (forensic run of the same package): during each north-south green the crosswalks `cross-east` and `cross-west` carry a continuous stream of walkers (a new walker is admitted in the same second the previous one leaves, from a queue of 20 or more), so the left-turning car never finds a pedestrian-free moment; the pedestrian queue on those crosswalks waits for the signal and the previous walker (`vehicle_blocked` waiting on those crosswalks was 15.5 to 43.7 s in total for the whole run). Nobody waits for `north-0060`. It ended at 1379.9 s without any external change (a vehicle behind overran the red, `red_overrun north-0061` at 1372.2 s). This is **starvation of a permissive turn by a saturated pedestrian stream**: a car waits for pedestrians, pedestrians do not wait for the car, no cycle. It is a legitimate model behaviour at a pedestrian demand that exceeds the crosswalk's capacity (section 4), not a lockup of the 2026-11-24 type.

## 4. Why pedestrians wait: pending age

`pending` (the queue of walkers) grows through the run in every setting; this is the number the v0.6 probe saw. Cause split (K-235), summed over crosswalks, as a share of walker-seconds spent waiting:

| Setting | walker_active (one at a time) | signal_not_green | vehicle_blocked |
| --- | ---: | ---: | ---: |
| default | 26.4 % | 73.2 % | 0.4 % |
| heavy30 | 26.3 % | 73.1 % | 0.6 % |
| ped2 | 27.4 % | 70.8 % | 1.9 % |

The pedestrian crossing is limited by the signal plan and by the one-walker-at-a-time admission in `advance_crosswalks`: the walk green is 13 s (`walk-ns`) or 9 s (`walk-ew`) of a 50 s cycle and a crossing takes about 10 s, so a crosswalk serves 1 to 2 walkers per cycle against a demand of about one per 27 s per crosswalk (default: 3157 requests over 12 runs x 4 crosswalks x 1800 s). **No walker over the bound (300 s) was vehicle-limited in any of the 36 runs** (`over_bound_vehicle_limited` = 0). So the answer to the v0.6 probe's question is: serialisation and signal capacity, as the plan guessed, not a lock.

| Setting | pedestrians requested / completed (12 seeds) | at end pending | walkers at or over 300 s | max pending age (s) |
| --- | ---: | ---: | ---: | ---: |
| default | 3157 / 2672 | 485 | 501 | 883.4 |
| heavy30 | 3157 / 2659 | 498 | 533 | 883.4 |
| ped2 | 6088 / 2841 | 3247 | 4107 | 1771.3 |

(`ped2` counts include its two wreck runs; the 1771 s age is ped2 seed 7, whose run has one completed vehicle.) The north and south crosswalks (shorter walk-green) have most of the long waits: in `default`, `cross-south` max age 883.4 s with 290 walkers over the bound, `cross-north` 637.7 s with 208; `cross-east` 314.5 s (3), `cross-west` 290.6 s (0).

Per-approach and per-crosswalk metrics for every run are in the JSON (`runs[].per_approach`, `runs[].per_crosswalk`: longest stretch without a completion, max pending age, requested, completed, walkers over the bound, wait seconds by cause). Runs without a wreck stall (23): vehicles completed per setting default 2799 in 8 runs, heavy30 2203 in 7 runs, ped2 2567 in 8 runs; the longest approach stretch without a completion in those runs is 313.1 s (the section 3.3 case), otherwise at most 299.1 s (default west) in `default`, 268.3 s (heavy30 west), 260.1 s (ped2 east); longest crosswalk stretch with a non-empty queue and no walker finishing: 56.3 s.

## 5. Positive controls

All were constructed on the core before the conclusion was drawn, in the packages and by the rules of K-237 and K-243. They are in the JSON under `controls`.

| Control | What it does | Result |
| --- | --- | --- |
| **PC-B** (constructed stall) | seed 1, `default`, 900 s: one vehicle on each of the four exit lanes held at speed 0 from tick 600 (`north-0004` `north-out`, `north-0003` `west-out`, `south-0002` `south-out` at 607, `north-0005` `east-out` at 746) | **flagged**: global `longest_no_completion_s` 595.7 s (>= 300); stalls on all four approaches (595.7 to 674.0 s); 34 vehicles completed. Cause reads `queue` (not `exit_blocked`: the last frame has no `downstream_queue` wait). The unblocked package has longest 26.5 s (test asserts both). **The test can fail.** |
| **PC-A** (one exit only) | same package, only `north-out` blocked | **did not produce a stall**: longest gap 26.5 s, approach stretches at most 101.5 s, no stall at any scope. The measurement is not at fault (the same code flags PC-B); one blocked exit lane is not enough to stop the junction in 900 s (the queue behind the held vehicle did not stop the other movements). The K-237 expectation for PC-A is **not met by the construction**, recorded as such. |
| **PC-C** (car-pedestrian mutual wait, K-243) | a moving vehicle that is inside the `cross-west` polygon at the first tick >= 600 (`north-0005` at tick 725) held at speed 0 | **no mutual wait**: `max_stationary_walker_s` 0, `mutual_wait_pairs` 0, 0 pedestrian contacts, `cross-west` kept serving walkers (32 completed, longest queue stretch 45.4 s). The held vehicle blocked the box (three approach stalls, 633 to 795 s, cause `queue`) but no walker stopped on a body and no car waited for a stopped walker. **The cycle "car waits for a walker that is held by the car" could not be constructed this way.** I did not try other constructions. |
| **Age control** (K-238) | T0's supplementary package `multilane-heavy30-s1-bare`, 600 s | **flagged**: max pending age 570 s (T0 recorded 570 s), 19 of 22 `cross-west` walkers still pending at the end; stream hash equals the T0 table (`f8801393...`). The same package also has three approach stalls and two crosswalk stalls of 465 to 496 s, all `wreck_blocked` (the stalls start at 104 to 135 s after a collision; the bare package has no crash physics but still leaves disabled vehicles). |

The mutual-wait detector is also tested on synthetic frames (`lockup-metrics.test.mjs`: one pair counted once, an interruption splits the pair, a normally crossing walker is ignored). Whether the core can produce a real mutual wait remains **unproven**: 36 runs plus PC-C found none; the code reading in the register notes that the walker waiting for a band (`start - half_body`) does not block the band, which makes the cycle structurally unlikely on the legacy path, but that was not shown by a construction.

## 6. Deviations and honest limits

1. **K-158 text vs implementation (K-237).** K-158 says one downstream vehicle capped at 0 must give `longest_no_completion_s >= 300`. One vehicle does not (PC-A). The global control uses four vehicles (one per exit lane). The register row says so.
2. **Post-hoc additions.** K-241 (`root` field) and K-242 (supplement to the conclusion rule) were written after the first sweep showed that the four registered causes cannot separate a wreck-blocked junction and that the literal rule gives 3 on a starvation stall. They add a field and a rule, change no run input, and the literal outcome is stored next to the conclusion. K-243 (PC-C) was registered before PC-C ran, after the sweep and PC-A/PC-B. The register carries the order.
3. **Exploratory runs before the registry rows.** Before K-230 to K-240 were committed I ran two probes (a 600 s `junction-s1` package to read the event types, and a first attempt to inject an extra vehicle through `--actions`, which the core refuses: `External arrivals require external_flow or synchronous boundary`). No measurement of the 36 runs came from them.
4. **One package family.** All 36 runs are the single-lane junction under the Studio defaults. Multi-lane (`lanesPerApproach` >= 2), the `-bare` variant (no crash physics) and `behaviourSource` on were not swept. The bare multi-lane package is in the controls only. Which of these produce the keep-clear stall is not known.
5. **`cause` is a last-frame snapshot (K-236).** A stall can have several causes over its length; the wait-reason histogram (`runs[].stalls[].wait_reasons`) is stored for reading, not classification.
6. **Crash physics is on in the sweep.** The wreck chain exists with D-A on. With `crash_physics` absent the same conflict produces a `contact` and, in the bare `multilane-heavy30-s1-bare` package, also disabled vehicles; I did not measure how often.
7. **No fitting, no thresholds tuned.** Every number above comes from definitions fixed in K-230 to K-243.

## 7. For the controller

- Recommended `docs/realism-goals.md` wording for G16 (not edited by me): the 2026-11-24 mutual wait was not reproduced on the C++ core in 36 x 1800 s runs; a different lockup (wreck blocks the junction) was found in 13 of 36 runs.
- Decision that is yours: accept conclusion 1 (recorded) or take the literal K-239 outcome 3 (section 1).
- The wreck lockup is not in v0.7's scope. If a G20 follow-up exists, its first question is why two vehicles meet in the junction centre after a `conflict_overrun` (vehicles that cannot stop for a conflict), and whether wrecks should be cleared.
- Reproduce: `node research/v07/lockup-run.mjs sweep --setting default --seed 12` (needs `JUNCTION_CORE_CLI`), then `node research/v07/lockup-report.mjs --write`; tests: `node --test research/v07/*.test.mjs research/corridor-native-v07-lockup.test.mjs`.
