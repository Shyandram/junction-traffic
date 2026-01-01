# Census, Task 5 (D58 moving leader by default)

Source: Actions run 46628939931 at 0d64d00 (js-off 37 not-ok, native 38, js-legacy 7), plus run 46652356946 at 603f83e
(the six files in three modes: one failure, the start-response re-pin). No local runs. Values are copied from the TAP files.

D58 changes one thing: a manifest without `closed_loop.following` now runs `leader-braking-v1` (headway `max(1, dt)`) in "off" and
no following model (a stationary wall) under "pre-g27". Every test below builds a scene with no `following` key (checked by grep in
the test and its scene module), so the cause is D58 for all D58 rows.

## Applied (superseded: this is the state after phase 2; the final classification below is the record)

| Test | File:line | Class | Old | New | Action / commit |
| --- | --- | --- | --- | --- | --- |
| "D58 ..." (4 new tests) | corridor-g27-following.test.mjs | new | | | test read `frame.observation` of the reset result; d015481 |
| six physics-return tests, result-coverage "carry units" | corridor-physics-return.test.mjs, studio/lab/result-coverage.test.mjs | Task 4 defect (1b-K), not D58 | | | f5763b0 |
| mixed-junction CLI replay, sensor-continuity fault package (legacy gate only) | corridor-mixed-junction.test.mjs, corridor-sensor-continuity.test.mjs | T1 | in-process pre-g27 vs record-writer off | both pinned pre-g27 in the scene generators | 603f83e |
| demand-speed admission requires leader-braking-v1 | corridor-g15-admission.test.mjs:127 | T2 | throws without key | throws under pre-g27; twin "(g27-1b)" accepts it in off | this commit |
| leader braking sustains a closer moving headway ... | corridor-world.test.mjs:103 | T2 | baseline (no key) = wall, trial moves further | original pinned pre-g27; twin "(g27-1b)": implicit run equals the explicit run bit for bit, headway without key accepted | this commit |
| repeated slow-car waves drain a twenty-minute run ... | corridor-filtering-world.test.mjs:114 | T2 | 72 filter passes | 68 in off (twin "(g27-1b)"); original pinned pre-g27 at 72. `remaining === 0` after it is unverified until the next run | this commit |
| existing start-response modes keep their frames (g27-1b) | corridor-g15-start-response.test.mjs:184 | T2 | G27_1B_OFF signal_head 2806f624... | signal_head 0a1dcfb2a35e4310456ef14e3528dcba9afdd240a3281bc04e09641438ba6929; signal_queue and none NOT KNOWN: the assertion stopped at the first mismatch | now one deepEqual over all three, so the next run prints every actual value; fill signal_queue and none from it |
| default trials keep their pre-M1 trace hashes | exploration-baseline.test.mjs:34 | T1 | hybrid 9dfa78c6... (default) | unchanged: trial pinned pre-g27 through a new `behaviourLegacy` option of `createExplorationTrial` (written to the manifest and `options` only when given) | this commit |

## Held: semantic assertions (T3; superseded: all were ruled and resolved, see the final classification)

All fail in js-off; the legacy mode passes them. The common mechanism is D58: with a moving leader, followers close up behind slow or
stopped cars instead of stopping short of a wall, so queues and holds that the scene was built to show shrink or vanish.

| # | Test | File:line | Failing assertion | Numbers |
| --- | --- | --- | --- | --- |
| 739, 740 | selects a policy using March 17 ... / evaluates both merge policies ... | ankeng-field.test.mjs:38, :53 | `selected_min_cruise_mps === 8` | 16 !== 8 (a model-selection outcome flips; data tests, classified from output only; later assertions unverified) |
| 823 | the same network slows, holds and detours by measured severity ... | corridor-bridge-settlement.test.mjs:40 | `first_approach_hold_tick` inside [onset, reopen) | falsy, value not printed |
| 841 | queue response also holds a previously blocked follower on the open approach | corridor-controls.test.mjs:344 | deepEqual of the held ids | actual `['a']`, expected `['a','follower']` |
| 848 | the tunnel closure comparison preserves demand ... | corridor-controls.test.mjs:450 | `blocked.peak_stopped_on_bridge > 0` | falsy |
| 964 | failure causes a queue without a refuge ... | corridor-emergency-pullovers.test.mjs:90 | `blocked.follower_wait_ticks > 0` | falsy |
| 1131 | fixed car and motorcycle demand separates marked intent ... | corridor-lane-change.test.mjs:433 | `willing.crossings.length < willing.decisions.length` | falsy |
| 1155 | keeps intent without reserving both lanes until the source queue leaves room | corridor-lane-change.test.mjs:870 | `first && blocked && later` | first start tick 3, blocked tick 3 (`source_progress`, gap 0.93 m, required 4.63 m, speed 2.32 m/s); no later start in the run |
| 1194 | shared bottleneck closures spill back ... | corridor-load-benchmark.test.mjs:50 | `closed.peak_district_vehicles_stopped > open...` | falsy |
| 1286 | the parking-surge comparison ... | corridor-parking.test.mjs:161 | `two.peak_public_queue > three.peak_public_queue` | falsy |
| 1339 | 7 crash vehicles, rear braking and responder access ... | corridor-pileup-response.test.mjs:10 | `follower.first_brake_tick < second-follower.first_brake_tick` | falsy |
| 1383 | matched approaches reproduce the California and Quebec ... | corridor-right-turn-on-red-demo.test.mjs:25 | `timed.turns[2].wait_ticks.queue > 0` | falsy |
| 1397 | the graded landslide replay ... | corridor-road-incidents.test.mjs:201 | `detour.detoured === 6` | 1 !== 6 |
| 1407 | paired roundabout cases ... | corridor-roundabout-crossing.test.mjs:17 | `cycle.queue.ring_and_receiving_wait_frames > 0` | falsy |
| 1517 | parallel capacity changes preserve demand ... | corridor-waiting-area.test.mjs:308 | `parallel-four.stopped_peak > parallel-two.stopped_peak` | falsy |
| 1521 | both signals and the independently numbered positions ... | corridor-waiting-area.test.mjs:377 | first-cycle `box_enter` list | actual `[m0,0]`, expected `[m0,0],[m1,1]` |
| 1523 | matched capacity, blocked exit and mirrored cases ... | corridor-waiting-area.test.mjs:401 | `cases.double.stopped_peak === 2` | 1 !== 2 |
| 1642 | compares reproducible closed and open runs ... | exploration-corridor.test.mjs:36 | `first.hybrid.closure_queue_peak > 1` | falsy |
| 1656 | window moves in ltm mode mark holes_reset ... | exploration-ltm-window.test.mjs:67 | deepEqual of a list | actual `[-3,-2]`, expected `[-1,-3,-2]` |
| 1991 | the generated mountain parking burst builds an entrance queue ... | scenario-generator.test.mjs:136 | `surge.peakEntryQueue > control... && > 1` | surge `{peakEntryQueue 1, entryQueueTicks 1918}`, control `{0, 0}` |
| native 1263 (native only) | native queue response retains the stopped sweep ... | corridor-native-core.test.mjs:397 (fails at :431) | `native.waits.some(id === "follower")` | falsy |

Known failures that stay as they are (todo, in `.notok` only as TODO): directors.test.mjs 2500, 2553, 2557; junction-keep-clear.test.mjs 2615;
junction-lanes.test.mjs 2635.

## Options for the ruling (superseded by Rulings 1b-L to 1b-Q)

1. Pin each held scene to pre-g27 as an explicit fixture. The brief forbids this for T3 ("never move it to legacy"), so it needs a ruling.
2. Keep each assertion and add a scene change that restores the intended situation under a moving leader (for example a faster
   leader-stop or a longer closure), as a test fixture change per test.
3. Split each into a pre-g27 original and an off twin that asserts what the moving leader produces (the numbers above are the first
   failing value only; later assertions in each test are unverified).

## Next Actions run (superseded)

Re-run js, native and js-legacy for: corridor-g15-start-response, corridor-g15-admission, corridor-world, corridor-filtering-world,
exploration-baseline, corridor-g27-following. The start-response failure message will list all three actual digests.

## T3 diagnosis (Ruling 1b-L)

Evidence. `research/diag-1b-t5.test.mjs` (scratch, not committed) ran on Actions 46655239039 in js-legacy, js and native (JS and native
lines identical). It prints each case under pre-g27 and off in one process. Batch 2 (cases C2, F, G, and a fixed A) is written but has not
run. STATIC marks claims from reading code or TAPs only.

### Finding 1: leader-braking-v1 never brings a follower to exact rest (CONFIRMED by diag S)

`leaderBrakingSpeed` (corridor-leader-braking.mjs:13) returns `gap / headway` for a stopped leader, so a follower's gap shrinks by the
factor `1 - dt/headway` per tick and the speed decays geometrically but is never exactly 0. The world sets `wait_reason` only when
`nextSpeed === 0` (corridor-world.mjs:1771), the queue-start planner needs `speed === 0` and `wait === "queue"`
(corridor-queue-start.mjs:51), and several demos and metrics key on exact rest or on `wait_reason`:
bridge-settlement-demo.mjs:109 (`Math.hypot(velocity) === 0`), waiting-areas.mjs:399 and waiting-transfer.mjs:161 (`speed === 0`),
closure-experiment.mjs:29, load-benchmark.mjs:164, parking-experiment.mjs:131, pullover-demo.mjs:53, exploration-corridor.mjs:463,
roundabout-crossing.mjs:163, road-incident-demo.mjs `peakWaiting`.

Diag S, start-response scene, tick 296 (red): off, v2 7.18e-9, v3 2e-7, v4 2.7e-6, v5 2.4e-5, v6 1.6e-4 m/s, all with `wait_reason` null;
pre-g27 all 0 with `"queue"`. The head stops exactly in both flags (`signal`, 0). Under off `signal_queue` produces one queue_start_wait
(v1, 8 ticks) and `signal_head` the same; pre-g27 `signal_queue` produces ten (v1..v6 and repeats), `signal_head` one. So the mode's follower
wave is the part that vanishes.
The crawl is physically valid (speed times dt is below the gap; the footprint audits report 0 overlaps in every diag case). The defect is
that rest is never reached.

### Table (diag evidence where available)

| Case | Mechanism | Valid? | Class | Recommended treatment |
| --- | --- | --- | --- | --- |
| native-core:431 (native 1263) | not a JS/native divergence: line 430 `deepEqual(native, reference)` passes and 431 fails after it; same family as 841 | yes | D58-defect (Finding 1) | no native fix; follows the rest rule |
| start-response signal_queue == signal_head (off) | Q1: no, the follower wave is not applied under off (diag S: 1 wait vs 10 under pre-g27) | yes | D58-defect | do not re-pin; decide the rest rule, then re-pin all three digests |
| lane-change:870 (1155) | diag B: under off `merge-car` never starts a lane change (only the tick-3 intent and one `source_progress` block). It stays on aux (s 179.8 at tick 20, 6.56 m/s against 5.70 m/s under pre-g27, so it closes up faster behind the leader), waits at the merge gate (s 212.84, speed 0, `merge_queue`, ticks 80-100), then goes aux, out and despawns at tick 275, exactly the pre-g27 tick. It completes its route on the right lane: the transfer is an optional intent here | yes (min same-lane clearance 2.79 m in both flags) | D58-consequence | twin assertion: under off, keep intent and assert it completes without the transfer, or use a scene where the leader opens the 4.63 m gap inside the zone |
| road-incidents:201 (1397) | the failing line is 207, `held.peak_waiting === 6` (1 !== 6), not `detoured` (diag C: all six upper vehicles reroute to the bypass at the same ticks, 36, 36, 42, 62, 82, 102, in both flags). `peakWaiting` counts upper vehicles with `wait_reason !== null`, so only the exactly stopped head counts | yes | D58-defect (Finding 1) | follows the rest rule; C2 prints the counts to confirm |
| pileup-response:10 (1339, 7 vehicles; 2 and 5 pass) | diag D-7 off: second-follower `first_brake_tick` 33 (pre-g27 104), hard brake none (pre-g27 126), peak deceleration 2.815 m/s2 (pre-g27 3.82), stopped_ticks 0 (pre-g27 39). It brakes early and gently behind the convoy it follows, long before the follower (102). Both assertions `follower.first < second.first` and `second.peak >= 3` fail. D-2 and D-5 pass the ordering (94 < 98; 88 < 92) but second-follower peaks 3.001 and 3.0005 m/s2 and stopped_ticks 0. Contacts: same pairs (first contact tick moves by one in D-5 and D-7). 0 non-pileup overlaps, 0 swept overlaps, in every run | yes | D58-consequence (the wall made the second follower brake hard and late; the moving leader makes it anticipate) | twin assertion for off: the ordering of the first hard brake or none, a peak below capability, no overlap; keep the pre-g27 original. Needs a ruling because `peak >= 3` is a physical claim |
| ankeng-field:38, :53 (739, 740) | diag E: candidates under pre-g27 8 and 16 tie on volume MAE (8.5, 8.5), broken by speed MAE (14.04 against 14.76) toward 8; under off only 16 moves (MAE 8.0), so 16 wins by 0.5 vehicles per minute over two paired minutes. Holdout (46 min) volume bias -18.54 to -18.02 (the test requires below -18), speed bias -17.40 to +10.91 (the test requires below -17, so the speed assertion fails after the selection one). Roles: calibration `ankeng-vd-calibration` 2025-03-17 development; validation `ankeng-vd-holdout` 2025-03-24 development; :53 uses 2025-03-31 development; no G15 holdout day | yes | Study outcome (a fit on two minutes, tied under pre-g27) | structural off twin (selected is a candidate; holdout uses it; accounting balances); do not pin a fitted value; the speed-bias sign flip is a finding to report |
| 823 bridge-settlement:40 | `first_approach_hold_tick` is set when an actor is `Math.hypot(velocity) === 0` before the panel (bridge-settlement-demo.mjs:109): exact rest, Finding 1 | STATIC yes | D58-defect (Finding 1) | follows the rest rule |
| 841 controls:344 | signal_queue follower wave (above) | yes | D58-defect | follows the rest rule |
| 848, 964, 1194, 1286, 1383, 1407, 1642, 1991 | queue metrics count `wait_reason` (Finding 1, STATIC) | STATIC | D58-defect, or D58-consequence if the batch-2 diag shows the queue is really shorter | follows the rest rule |
| 1517, 1521, 1523 waiting-area | the motorcycle waiting-area stage change `entering` needs `speed === 0` (waiting-areas.mjs:399); 1521 shows m1 (second rider, follows m0) missing from the first-cycle `box_enter` list. STATIC; diag G prints it | STATIC | D58-defect (Finding 1) | follows the rest rule |
| 1131 lane-change:433 | decisions all cross (no `target_follower` block by `fast-follower`) under off. A follower in the target lane yields to a lane-changer under the moving leader, so the block disappears. Not verified: diag F prints decisions, crossings, block reasons | open | D58-consequence (candidate) | batch 2 |
| 1656 exploration-ltm-window:67 | only 2 of 3 `window_shift` events: the first window move (to index -1) does not complete (`#moveWindow` returns null while `repartitionWindow` refuses, exploration-window.mjs:129 `row.s_m + half > leadRear`, or while a handoff is in flight). Not diagnosed | open | open | batch 2 would need the ltm trial instrumented |

### Decisions needed

1. Rest rule (not applied): (a) snap a follower's speed to 0 when the planned step is below `TOLERANCE`, under off only; (b) treat speed at or below an epsilon as rest in `planStart` and in `wait`; (c) leave leader-braking-v1 and move the observation and queue-start logic to a speed threshold. G15 v1 stays pinned pre-g27 in code, so it is unaffected by (a) or (b) under off.
2. Ankeng: accept the structural twin; report the speed-bias sign flip.
3. Pileup and lane-change 870: twin assertions as above, once the user approves.

### Side finding (fixed)

`corridor-g27-following.test.mjs` read `agent.speed_mps`, which observations do not carry (`velocity_mps`), so its speed `Object.is`
compared `undefined` with `undefined`. It now uses `Math.hypot(...velocity_mps)`.

## Rule 1b-M (rest snap) and the twins that follow it (user decisions 2026-12-01, Rulings 1b-M and 1b-N)

### The rule (inventory C-93, assumed, pending listing)

Under `leader-braking-v1`, a follower's planned speed is set to exactly 0 when all hold: the governing leader's speed is exactly 0, the
follower is not accelerating (planned speed at most the current speed), and the planned displacement this step (planned speed times dt)
is below `REST_SNAP_M` = 0.01 m (0.1 m/s at dt 0.1 s, the halting speed SUMO documents; a cross-check only, SUMO source not read). Never
with no leader, a moving leader or a safety brake. `REST_SNAP_M` is defined once (`corridor-leader-braking.mjs`) and passed to the kernel
(a sixteenth argument of `advanceLongitudinalVehicle`, a `RestSnap` column in the centered road batch job; 0 disables it under pre-g27),
so the JavaScript reference and C++ use the same number. One reading beyond the wording: "not accelerating" also holds for a follower
already at exact rest. Without it a follower at rest with a sub-centimetre gap would creep one step and snap back every other tick and
never keep a `"queue"` wait (the user's test: every follower at exact 0 with wait `"queue"`). A start from rest is unaffected because
the displacement criterion keeps any start with room (0.03 m or more per step) and a moving leader never snaps.

Tests: `corridor-g27-rest-snap.test.mjs` (kernel cases, JS equals native bit for bit over a grid of 360 inputs and both snap values,
queue world at tick 299, signal_queue against signal_head, pre-g27 start waves, whole-world digest JS against native).

### Start-response re-pin (superseded: final values in the final classification, digests of Actions 46659950239)

The digests recorded from CI (Actions 46653147820) were measured before the rest rule (signal_head and signal_queue both
0a1dcfb2..., none 0e8b0fb6...). They are no longer the expected off values: with the rule, `signal_queue` must differ from `signal_head`
again, so the three digests cannot be derived. The test is one `deepEqual` over all three; the next all-modes run prints them. They go into
`G27_1B_OFF` as the T2 re-pin.

### Ankeng (decision 2: structure only; the twin kept the structural assertions too after Ruling 1b-Q)

The pre-g27 originals keep 8 (switch pinned around the synchronous study calls). The off twins assert: the selected floor is one of
[8, 12, 16]; the holdout uses it; the holdout has 46 paired minutes and the accounting balances; for the merge-policy test, the two policies
share the floor, 40 paired minutes and the demand hashes. Nothing on the selected value or on the bias thresholds.
Values recorded (diag E, before the rest rule): pre-g27 selected 8 (volume MAE 8.5 against 8.5 for 16, tie broken by speed MAE 14.04
against 14.76); off selected 16 (volume MAE 8.0 for 16, 8.5 for 8, 9.0 for 12). Holdout (46 minutes) pre-g27: volume MAE 18.76, bias -18.54;
speed MAE 17.47, bias -17.40. Holdout off (before the rule): volume MAE 18.28, bias -18.02; speed MAE 10.97, bias +10.91.
**Finding: the speed bias changes sign, from -17.40 to +10.91 kph**, so the model's underprediction of speed under the wall becomes an overprediction
under the moving leader at the selected floor of 16. This is a result about the fitted floor, not a pass or fail.

### Ruling 1b-N twins

- lane-change 870: the original is pinned pre-g27 (explicit flag in the scene). The off twin asserts that merge-car despawns (completes its
  route), only visits lanes aux, main and out, reaches out, that a transfer that does start also ends, and no footprint or swept lane-change overlap.
  It does not require the optional transfer.
- pileup (7 vehicles): the original is pinned pre-g27 through the test-only switch. The off twin keeps every assertion of the original
  except two braking ones, which it replaces. Replaced: `follower.first_brake_tick < second-follower.first_brake_tick` and
  `second-follower.peak_deceleration >= 3`. By: both peaks at most the car's maximum deceleration (4.0 m/s2, D14), and
  `follower.first_hard_brake_tick < second-follower.first_hard_brake_tick` wherever both cars brake hard. This replaces the wall-rule shape
  of the braking sequence with the physical properties it was a proxy for (no overlap, braking within capability, hard braking runs from
  the crash toward the rear); it is not a loosening. The non-overlap assertions (`non_pileup_overlapping_frames`, swept overlaps) stay.
  The 2- and 5-vehicle cases are unchanged and still pass in the earlier run; they are rechecked after the rule.
- 1131 and 1656 stay held until the post-rule re-census.

## Post-rule run (Actions 46658767586 at 15ba26f, js-legacy, js, native)

**Correction (see "Full gate" below).** This run and the later targeted runs were not full-suite runs (TAP ids stay under 150), so "not among the failures"
was not evidence for a case whose file was not in the run. Which cases the rest rule really cleared is established by the full gate 46661510795 / 46666286204. Diag S off: at tick 299 every follower is at exact 0 with `"queue"` (v2-v6 s 91.26, 87.26, 82.25, 75.82, 69.39), and
`signal_queue` applies six start waits (v1..v6 at ticks 301, 310, 326, 333, 350, 370) against one for `signal_head`.

| Failure (mode) | Cause | Class and fix |
| --- | --- | --- |
| ankeng-field (g27-1b) x2, pileup 7 (g27-1b), all three modes | the twins called the test-only switch with `"off"`, which `resolveBehaviourLegacy` rejects (the switch knows `pre-g27` and unset) | test defect; `off` now unsets the switch (b612407) |
| start-response (g27-1b), all three modes | the expected values were stale | T2 re-pin: recorded at 15ba26f, js-legacy = js = native: signal_head 954ae5b1..., signal_queue 0d88d528..., none fcde4744...; **they move again** with the start-response fix below, so the digests in the test are intermediate and the next run prints the final ones |
| "a leader that never moves holds its follower until green ends" (js, native); new | Defect of rule 1b-M. The start response was asked only when the post-snap speed was above tolerance. A follower held by the lognormal start response, now at exact rest behind a stopped leader, was never asked, so its wait was `"queue"` instead of `"queue_start_response"` (tick 301). The follower does start when its leader moves (no snap with a moving leader); this is the hold label only | fixed: a snapped follower still asks the response on its pre-snap planned speed, in JS and in the batch kernel (1fe4a8c) |
| controls:344 "queue response also holds a previously blocked follower" (js, native) | the 841 case of the first census. The signal_queue wave existed after the rule (diag S) but this scene's follower never waits: the same pre-snap response gap as above (a follower at rest is not asked) | expected fixed by 1fe4a8c; confirm on the next run |
| lane-change:433 "fixed car and motorcycle demand separates marked intent..." (js, native) | the 1131 case, not new. Diag F off: `willing` has 7 decisions and 7 crossings (pre-g27: 6 crossings). The `target_follower:fast-follower` and `target_leader:fast-follower` blocks still occur, but every blocked decision now crosses later, while under the wall one willing driver never did (`source_progress:` with no blocker id). The failing assertion `crossings < decisions` counts that one permanent block | D58-consequence (T3). Proposal, not applied: original pinned pre-g27; off twin asserts the blocks occur and every decision either crosses or has a recorded block, with `crossings <= decisions`. Needs a ruling because it changes what the assertion says |
| native only: "road batches publish a leading sweep..." and "path occupancy blocks the second mover..." | not the kernel: the two tests hand-build 28-column job rows; the stride is now 29, so the native binding rejected the packet ("Invalid centered road batch packet"). All other consumers pack through `corridor-native-occupancy.mjs` (stride 29) | test defect; a `RestSnap` 0 column added to the four hand-built rows (1856287). No other hand-built job rows exist (grep) |

Held, not applied: the 1131 twin.

### Ruling 1b-O: lane-change:433 (1131), a re-expression, not a loosening

The original keeps every assertion and is pinned to pre-g27 through the test-only switch around the demo run. The off twin keeps every
assertion of the original except `willing.crossings.length < willing.decisions.length`, which counted the one willing driver the wall
rule never let cross (6 crossings for 7 decisions under pre-g27; 7 for 7 under off, where every blocked decision crosses later). In its
place the twin asserts, from the events of the `willing` case: the `target_follower` block by `fast-follower` occurs (kept from the original);
`crossings <= decisions`; every decision either crosses or has a recorded block; and at least one blocked decision crosses strictly later
than its decision tick. The last one is what keeps the test's purpose: marked intent, constrained transfer and actual crossing stay separate
(a driver who wants to cross is blocked, and the crossing happens after the block). The work-zone and compliant cases are unchanged.

### Ruling 1b-P: controls:344 (841), a D58-consequence

Diag H (off): the follower is still creeping at green. At ticks 96, 98 and 100 it is at s 19.097, 19.15 and 19.185 with speeds 0.287,
0.233 and 0.188 m/s; pre-g27 it is at rest at s 19.355 from about tick 85. The start response needs `speed === 0` and a `"queue"` wait,
so a moving follower is never asked and, when `a` pulls away at tick 103, never stops. Rule 1b-M is working (it snaps once the planned
displacement is under 1 cm); the follower simply arrives later. The original is pinned pre-g27; the off twin keeps the assertion
unchanged and moves the follower's arrival from tick 30 to tick 2, so it is at rest before the green (the diag timeline puts the snap
about 22 ticks earlier, around tick 84). No lognormal sibling scene exists in `corridor-controls.test.mjs` (grep), so nothing else changes.

**Finding (not a fix).** Under `leader-braking-v1` a car closing on a stopped queue creeps the last 1.3 m or so for more than 4 s: an
exponential approach with time constant about the headway (speed = gap / headway), which the rest snap ends at 0.1 m/s. It delays queue
formation and the moment a follower counts as stopped, and it changes start-up lost time. It is to be examined when the following
parameters (headway, low-speed headway) are fitted.

## Final classification (every failure of the first census at 0d64d00 and its later runs)

| Failure | Final class | Treatment | Commit |
| --- | --- | --- | --- |
| D58 tests, 4 (my test read the reset frame) | test defect | fixed | d015481 |
| six physics-return tests, result-coverage | Task 4 defect (1b-K) | trait carried in the takeover trip | f5763b0 |
| mixed-junction, sensor-continuity (legacy gate) | T1 | scenes pinned pre-g27 | 603f83e |
| demand-speed admission requires leader-braking-v1 | T2 | twin | c0ecf57 |
| corridor-world leader braking headway | T2 | twin | c0ecf57 |
| filtering-world slow-car waves (72 to 68) | T2 | twin | c0ecf57 |
| start-response (g27-1b) | T2 | re-pinned (js-legacy = js = native) | 3d5375b |
| exploration-baseline hashes | T1 | pinned through the test switch | 2d469fd |
| ankeng-field x2 | study outcome | original pinned pre-g27; off twin asserts structure (user decision) | 2d55eed, b612407 |
| lane-change 870 | D58-consequence | original pinned; twin: completes route, valid lanes, no overlap (1b-N) | 15ba26f |
| pileup 7 | D58-consequence | original pinned; twin: no overlap, capability, hard-brake order (1b-N) | 15ba26f, b612407 |
| lane-change 433 (1131) | D58-consequence | original pinned; twin: blocks occur, every decision crosses or is blocked, a blocked decision crosses later (1b-O) | c73d576 |
| controls 344 (841) | D58-consequence | original pinned; twin with an earlier follower arrival (1b-P) | this commit |
| 823, 848, 964, 1194, 1286, 1383, 1397, 1407, 1517, 1521, 1523, 1642, 1656, 1991, native 1263 | D58-defect (no exact rest) | rule 1b-M (rest snap, C-93); tests unchanged, pass | 9f3a00d, 1fe4a8c |
| "a leader that never moves holds its follower" | defect of 1b-M | a snapped follower still asks the start response | 1fe4a8c |
| native-core 117, 119 | test defect (stride 29) | RestSnap column in the hand-built rows | 1856287 |
| T1 sandbox rows 2500, 2553, 2557, 2615, 2635 | known failures (todo), unchanged | none | |

Status at this point in the file: no T3 was open after the first fix round. The T3 items opened later (the waiting-area, parking and road-incident
delays, the ltm window) are ruled and recorded in the sections 1b-R to 1b-X below; the final gate (Actions 46696782852 at 4f40dce) is green in all three modes.

## R17 delta for Task 5 (tests added, twinned or deliberately changed)

State at the end of Task 5 (4f40dce; refreshed 2026-12-02 after the scoped re-review, which counted 12dcec9..4f40dce).

Added, 22 tests that are not twins: `corridor-g27-following.test.mjs` 6 (D58 default, explicit key, headway, demand-speed admission, unsupported value,
loadCorridorScenario); `corridor-g27-rest-snap.test.mjs` 15 (the constant, snap, no snap and restart from rest, the capability bound, native kernel against
JS, queue world, signal_queue chain (1b-U), the departure of all six cars (1200 ticks), the queue discharge measurement, pre-g27 waves, JS == native world;
two native ones skip without the addon); `corridor-physics-return.test.mjs` 1 (the comfort trait of a returned car, 1b-K). Task 6 Part B adds one more to
`corridor-g27-rest-snap.test.mjs` (the 1b-U edge with a low-speed headway under 1 s), so the file has 16.

Twinned: 18 "(g27-1b)" twin tests across 17 originals. The original keeps its name and is pinned pre-g27; the twin runs under off with the same assertions.
Rulings 1b-Q: demand-speed admission requires leader-braking-v1; leader braking sustains a closer moving headway; repeated slow-car waves; keeps intent
without reserving both lanes (lane-change 870, which has two twins); fixed car and motorcycle demand separates marked intent (marking, 1131); 7 crash
vehicles timeline; the two Ankeng tests (2); queue response also holds a previously blocked follower (controls). Later rulings: the stop-setback comfortable
stop (`corridor-stop-setback.test.mjs:154`); the chained signal_queue start response (`corridor-g15-start-response.test.mjs:378`, 1b-U); the three
waiting-area tests (1b-V); the road-incident approach (`corridor-road-incidents.test.mjs:221`, 1b-V); the parking queue (`corridor-parking.test.mjs:193`, 1b-W);
the ltm window (`exploration-ltm-window.test.mjs:149`, a TODO known limitation, 1b-X). The pileup 2- and 5-vehicle cases are unchanged. The stop-setback
own twin (`:198`) was updated, not twinned. The 4 registered known failures K3-S1, K3-S2, K3-R1, K3-R2 and the ltm twin and flagger twin TODOs are the only
tests that moved from ok to TODO (the final gate's R17 delta: 0 ok to not ok, 0 not ok to ok in every mode).

Deliberately changed, same name: "existing start-response modes keep their frames (g27-1b)" (new values); "default trials keep their
pre-M1 trace hashes" (pinned pre-g27, old hashes kept); the two hand-built native batch tests in `corridor-native-core.test.mjs` (a 29th
column, same assertions). Non-test files: `corridor-mixed-junction.mjs` and `corridor-sensor-continuity.mjs` carried a hardcoded manifest
`behaviour_legacy: "pre-g27"` in the first fix round; Ruling 1b-Q item 5 (fb648af) removed it. Both generators and their CLIs now take an optional
`behaviourLegacy` / `--behaviour-legacy`, written to the manifest only when given, and their tests pass the pin explicitly (`pre-g27` or `off`).

Test-only field (re-review Minor 4): `restHeld` in the kernel result is reported for tests only. When a follower has `freeSpeed` or `pacedSpeed` of 0 and
room above the tolerance, the roll target is 0 and `restHeld` is true although room remains; the vehicle stays stopped, so `CorridorWorld` is unaffected
(the world no longer reads `restHeld` except to suppress the start response of a car that cannot move). No code change.

## Ruling 1b-Q (review round, Task 5)

1. **Rule refinement.** The threshold is a speed, `REST_SNAP_MPS` = 0.1 m/s (0.01 m planned displacement at dt 0.1 s; independent of the step),
   and the snap needs the current speed at most `braking * dt`, so it never decelerates harder than the capability (review Minor 4; U5). JS and C++
   identical; inventory row C-93 updated. After the refinement the follower with speed 0.45 m/s and a 0.05 m/s plan does not snap that tick
   (it snaps the next one, at 0.05 m/s); tests added for both sides of the boundary and for a restart from rest behind a leader that moves.
2. **870.** Two off twins. (a) The route completes on valid lanes with no overlap (the earlier conditional `if (started)` is removed). (b) A scene with a
   fast leader (desired 20 m/s) and a longer zone (source to 230 m, target to 250 m) asserts the original semantics: the `source_progress` block at the
   tick the unrestricted run starts, a start strictly later, no `lane_change` frame in between (no double reservation) and an end. Part (b) is unverified
   until it runs; if the gap does not open inside the zone, the scene needs another leader speed.
3. **Pileup-7.** No assertion is conditional. The twin requires both convoy cars to brake, the follower to brake hard (peak >= 3, as in the original), the
   rear car to begin braking no later than the lead car's first hard brake (`second.first_brake_tick <= follower.first_hard_brake_tick`; 33 <= 103 in the
   recorded off run), and both peaks within the car capability. It replaces `follower.first_brake_tick < second.first_brake_tick` and
   `second.peak >= 3`.
4. **Ankeng twin 2.** Restored `crossings_by_approach["ankeng-before-2"] > 0`, `["ankeng-before-3"] > 0` and `notDeepEqual(exclusive.modeled_merge,
   approach_following.modeled_merge)`. Post-rule selected values (diag E, Actions 46660746560; the rest rule does not change them because the Ankeng
   scenes hold no stopped queue behind a stopped leader): pre-g27 selected 8, off selected 16; candidates under off: 16 (volume MAE 8.0), 8 (8.5),
   12 (9.0); holdout bias -18.02 (volume), +10.91 kph (speed), against -18.54 and -17.40 under pre-g27.
5. **T1 pins moved out of the generators.** `createMixedJunctionScenario`, `runMixedJunctionExperiment`, `compareSensorContinuity` and both CLIs take
   an optional `behaviourLegacy` (`--behaviour-legacy pre-g27|off`), written into the manifest only when given. The two tests pass the flag their
   switch resolves to to the CLI export, so the in-process run and the replay agree in every mode and nothing is frozen. Studio "package-mixed-junction",
   "package-sensor-continuity" and the port scenario `arterial-filtering/mixed-queued` now run the new behaviour in off. Tests that may move as a result:
   `studio/lab/result-coverage.test.mjs` (runs every catalog entry through the CLI, which is a record writer: off), `studio/catalog` tests if any assert on
   those two entries, `port/suite/suite.test.mjs`, `port/suite/conversion-probe.test.mjs`, `port/bench.test.mjs` and anything pinning
   `arterial-filtering/mixed-queued` numbers (`port/suite/index.mjs`, `port/suite/scenarios/arterial-filtering-mixed-queued.mjs`). In the first
   census (46628939931) the generators were unpinned and none of these failed, so no move is expected; they are listed for the re-census.
6. **Restart tests.** World: in off, with no response, signal_head and signal_queue, the six cars pass the signal in order v1..v6, all despawn, and
   each leaves rest after the green. Kernel: speed 0 behind a leader at 0.5 m/s does not snap and starts, equal to the snap-off run.
7. **Minors.** The failure counts reconcile: the 37 js-off failures of the first census are 8 Task 4 (1b-K: six physics-return tests and
   `result-coverage`, plus the seventh return test), 4 following-test defects, 5 D58 own or foreign pins (1005, 1025, 1041, 1574, 1633) and 20 held
   (18 queue and behaviour cases plus the two Ankeng tests); native adds 1263 (38); js-legacy had 7 (the 4 following tests plus start-response,
   mixed-junction and sensor-continuity). The twin comment labels follow the census: T2 for admission, world headway and filtering; T3
   re-expression for 870, pileup 7, 1131 and controls; study outcome for Ankeng.

### Ruling 1b-Q follow-up (Actions 46663610290)

- **Departure test (rest-snap:114).** `undefined despawns 4 !== 6`. The assertion before it, all six `signal_pass` events in order v1..v6, passed, so every
  car left rest after the green: none is stuck at rest behind a leader that left (no defect of rule 1b-M or of the capability bound). The two
  missing cars were still on the road when the 600-tick run ended: they have 151 m to the end of the out lane and the discharge wave of a
  leader-braking-v1 queue is slow (the speed of each follower is bounded by gap / headway, and a gap that opens from a few centimetres grows with
  a time constant of about the headway; the same finding as Ruling 1b-P). The test now runs 1200 ticks, says why, labels the no-response case, and
  prints the cars still on the road if a despawn is missing. The wave itself (start-up lost time of a queue under leader-braking-v1) is a finding for
  the following-parameter fit, not a defect of this task.
- **870 fast-leader twin.** The zone to 230/250 left the straight aligned part of aux (it runs straight to s = 220), so the lane-change geometry
  refused it. The zone is back to 212/232; the variant changes only the leader (desired 20 m/s). The assertions are unchanged.

### Discharge headway under leader-braking-v1: mechanism check (code reading; the measurement lines are in the departure file)

`records the queue discharge (measurement only)` in `corridor-g27-rest-snap.test.mjs` prints one `# discharge` line per flag (off, pre-g27) and mode (none,
signal_head, signal_queue): the `signal_pass` ticks of v1..v6, the headways in seconds (green to the first pass, then pass to pass), their mean and the despawn
ticks. Field saturation headways are about 2 s per vehicle (HCM order). Nothing is asserted.

Does the bound use the gap net of the standstill distance? Yes. `roomAhead` returns `interval.from - front - profile.gap` (corridor-world.mjs:675), so the
`spacing` given to `leaderBrakingSpeed` is the gap beyond the 1.7 m standstill gap, about 0.05 to 0.1 m after the rest snap. With the leader stopped,
`leaderBrakingSpeed` is `budget / headway` for a budget under about 0.4 m (steps = 0), and with the leader moving
`budget = gap + brakingDistance(u)` (about gap + u^2 / 8 for braking 4 m/s2). So the follower's speed bound is
`v <= (g + u^2 / (2 b)) / h` with `h` = 1 s (the default headway `max(1, dt)`) and `g' = u - v`.

What that gives for a restart (car: acceleration 2.4 m/s2, length 4.5 m, standstill gap 1.7 m, so a 6.2 m spacing). The surplus gap only sets the
first-step bound (0.1 m / 1 s = 0.1 m/s). After that the bound is driven by the leader's speed: `g` tracks `h * u` with a first-order lag of time constant
`h`, and the `u^2/8` term adds 0.7 m/s at u = 2.4 m/s. For a leader starting at 2.4 m/s2 the bound exceeds the follower's own acceleration limit after
about 1.5 s, so a follower is bound-limited for roughly 1.5 s and acceleration-limited afterwards. Expected cost per vehicle: about `h` = 1 s of lag
plus the time to cover the 6.2 m spacing from rest at 2.4 m/s2 (about 2.3 s), partly overlapping because the cars start in a chain (a car starts
as soon as its leader moves, each stage adding a lag of about `h`). That is a crossing headway of roughly 2.5 to 3.5 s per car, and the sixth car
crossing about 10 to 15 s after green: 1.3 to 1.7 times the field value, not the exponential growth from a 0.1 m surplus with time constant `h`
(the surplus matters for the first few tenths of a second only). This is a hand estimate. The measured headways decide; if they are 4 to 5 s,
something other than the bound near standstill is slowing the discharge (the departure run needed more than 600 ticks for the last two cars to leave a
151 m path), and that would be the first thing to check.

## Full gate (Actions 46661510795 at 455e15e and 46666286204 at 224b4eb: the same 13 not-ok in js and native; js-legacy 1)

Cleared by the rest rule, confirmed by the full run (none of them fails): 823, 848, 964, 1194, 1383, 1407, 1642, 1991 and native 1263.
Still failing, from the first census (my earlier claim that the rule cleared them was wrong; it rested on targeted runs): parking 1286 (now :161),
road-incidents 1397 (:201, now 4 !== 6 on the line that was `peak_waiting`), waiting-area 1517/1521/1523 (:308, :377, :401), ltm-window 1656 (:67).
New since the first census (they passed at 0d64d00 and fail after the rule): waiting-contention :8, :58, :76, :122 (4), stop-setback :142 and :188 (2),
traffic-following-benchmark :48. 6 + 7 = 13.

| Test (gate id) | Class | Evidence | Action |
| --- | --- | --- | --- |
| stop-setback :142 "a numeric setback ... keeps its pre-change frames" (1475) | T2 own frame pin | digest b1d17638... (pre-change) against 7c3fc3f7... under off; the scene queues a motorcycle and a car behind the lead car, so the rest snap moves the frames; explicit `following` in the scene, so not D58 | original pinned pre-g27, twin "(g27-1b)" with 7c3fc3f7... (6d8d5c5) |
| stop-setback :188 "a setback a vehicle cannot reach comfortably ..." twin (1477, js-legacy 1473) | T2 | my Task 2 twin pinned the setback1 frames to the pre-change digest; they move under off; it fails in js-legacy too because the twin sets "off" explicitly | the twin compares one object of three digests (dilemma0 unchanged, setback1 7c3fc3f7..., empirical the Task 2 value, which may also move: the next run prints it) (6d8d5c5) |
| traffic-following-benchmark :48 (2128) | **T3, behaviour change of the rest snap** | explicit `following: leader-braking-v1`, so not D58. The `tight` case: a car entering at rest 0.35 m beyond the standstill gap behind a stopped leader. Its opening-acceleration limit is about 2.4 m/s2 x 0.37 x 0.1 s = 0.09 m/s, under REST_SNAP_MPS, and "already at rest" counts as not accelerating, so it snaps to 0 and `0 < tight` fails. `wide` (0.14 m/s) is not snapped | held: rule question R1 |
| waiting-area :308, :377, :401 (1538, 1542, 1544); waiting-contention :8, :58, :76, :122 (1552-1554, 1557) | T3 (behaviour, a stage and an order) | `finishWaitingAreaStep` enters the `waiting` stage only when `position >= center - 1e-8` and `speed === 0` (corridor-waiting-areas.mjs:399). In the failures the second and later riders never enter (`box_enter` lists only the first rider; stopped peak 1 where 2 is expected; 1554 reports a `closure` wait instead of the aisle block; 1553 loses the scheduled-over-fixed exit order). A follower held by the leader gap bound and snapped stops up to the snap threshold (below 0.1 m) short of its slot centre, so the position test never passes. Hypothesis from the code, to be confirmed by a diag | held: rule question R2 |
| parking :161 (1305), road-incidents :201 (1418) | T3 (arrival timing, as 1b-P) | diag C2 (off, at 15ba26f; the rule changed nothing): the held queue peaks at 4 of 6 at tick 137 and the closure ends at tick 140, so the last cars are still approaching (the creeping approach of the finding in 1b-P). The tests assert the full queue (6, or `two.peak_public_queue > three...`) | held: scene timing or the approach |
| ltm-window :67 (1678) | T3 (open) | the window move to index -1 does not complete (2 of 3 shifts); not diagnosed | held |

Rule questions for a ruling (not applied). (R1) The "already at rest" clause makes a car at rest behind a stopped leader stay at rest whenever its planned
speed is under 0.1 m/s, including starts limited by the car's own acceleration. Option: snap only when the leader bound itself is under REST_SNAP_MPS (the car
is held by the gap, the creeping regime), so a start limited by acceleration is unaffected; this restores `tight` (leader bound 0.35 m/s). (R2) A snapped
follower stops with up to 0.1 m of unused gap. Option: when it snaps, advance it by the remaining room (at most 0.1 m) so it stops at the standstill position,
as the wall rule did; this would restore the exact slot centre of the waiting areas. Both change C-93.

## Rulings 1b-R and 1b-S (user, 2026-12-02): the rest rule amended (C-93)

- **1b-R.** The rule applies only when the leader-braking bound itself is under REST_SNAP_MPS: the gap is holding the follower. A car whose planned speed is small
  only because of its own acceleration limit, with room available, starts normally (the `tight` case of traffic-following-benchmark:48: leader bound 0.35 m/s).
  The "already at rest counts as not accelerating" clause is gone.
- **1b-S.** When the condition holds but room to the standstill position remains, the follower rolls the rest at a constant speed `min(REST_SNAP_MPS, room / dt)`
  and stops exactly at the standstill gap (room 0, speed 0); no position jump (displacement = speed x dt). The braking-capability bound
  (`speed - braking x dt <= roll speed`) and the acceleration limit (`roll speed <= free speed`) still hold; otherwise the planned speed stands.
  REST_SNAP_MPS is now the threshold and the roll speed, assumed. The start response is still asked on the pre-roll planned speed; at the standstill
  position (room 0) the plan is 0, as under the wall rule, so a held follower is asked as soon as its leader opens room.
- JS (`advanceReference`) and C++ (`advance_longitudinal_vehicle`) are identical; the batch job column is unchanged.
- **Expected results (unverified until the run).** traffic-following-benchmark:48 (tight starts again); waiting-area :308, :377, :401 and waiting-contention :8, :58, :76, :122
  (riders reach the slot centre `position >= center - 1e-8` with speed 0; the earlier snap stopped them up to 0.1 m short).
- **Held and not touched:** parking :161, road-incidents :201 and ltm-window :67. From the code, 1b-S is unlikely to change parking and road-incidents: it only replaces
  the last at most 0.1 m of an approach (a roll of at most ten steps instead of a snap), while the late arrival of the last cars comes from the earlier part of the
  approach (the gap shrinking from metres to centimetres at a time constant of about the headway, more than 4 s), which the rule does not touch. ltm-window :67 does not
  depend on exact rest (a window move refused by a geometry or hand-off condition), so it is unlikely to change either. A change of a few ticks in the settling time of the
  queue is possible and would only matter at the boundary.

## Targeted run after Rulings 1b-R and 1b-S (Actions 46688635123 at 22424f9; js-legacy 4, js 11, native 11)

Now passing: traffic-following-benchmark:48 and the four waiting-contention tests. JS and native fail on the same 11; js-legacy fails 4 of them.

**Why the (g27-1b) twins fail under js-legacy.** They do not depend on the switch: each sets "off" in the manifest and so runs the same code in every mode. They failed in
all three modes because their expected digests were recorded under rule 1b-M (snap) and rules 1b-R and 1b-S changed the frames (the snap that left a follower stopped up to 0.1 m
short became a roll to the standstill gap). They are T2 own pins and are re-pinned from the TAP (js-legacy = js = native):

| Test | Old (1b-M) | New (1b-R, 1b-S) |
| --- | --- | --- |
| start-response (g27-1b), signal_head | 954ae5b1... | eaa344c8ea94a844982819a25e9f4aa2ba711519a29ac93cbc2b7f4042d03cd0 |
| signal_queue | ba62125b... | 0a51640e38e151f8817fbef3b1654801b152286da8929751017609c94972edb2 |
| none | fcde4744... | 249de941dc0d792b559baa235159c1ab89a9406492367ea931e9fd5d0b7aa310 |
| stop-setback setback1 (both twins) | 7c3fc3f7... | 6ac712ffeb8c46a0841072e4346a6b44b990552555fc408e3fd7b67b0e0f07bb |
| stop-setback empirical | 108f61d5... | 67d3309d1e560523955188ec8de8ffdf1693528ce3c75a7c3c35a60971b014df |

dilemma0 is unchanged (208dc294...).

**controls:362 twin (T3 re-expression, Ruling 1b-P).** Moving the follower's arrival to tick 2 was not enough: the follower cannot be admitted until `a`, which leaves the lane start
at tick 1 from rest, has moved about 6 m (about tick 26), so it settles at about the same time as before. The twin now also moves the green to tick 160; the assertion is unchanged.

**corridor-g15-start-response:364 "a leader that never moves holds its follower until green ends" (new, a consequence of 1b-S; T3).** The follower F1 queues directly behind L in the
two-stop scene. Before 1b-S it stopped with a tiny positive room, so the world asked the start response every tick (nextSpeed > tolerance before the snap) and recorded the hold
(`queue_start_response`). With 1b-S it rolls the last part and stops exactly at the standstill gap (room 0). At room 0 the planned speed is 0, `wouldMove` is false and the start response
is not asked, so the wait label is `queue` (the physical reason), as it would be for any follower at exact standstill under the wall rule. F1 does not move and does not pass L: it stays
held, so this is not a rule defect in motion, only in the label. The signed text says the start response is "still requested once the car is at rest"; the implementation asks only when
the car wants to move. Proposal inside the signed rules: when the rest rule holds a follower at rest (leader at exact rest, the gap bound under REST_SNAP_MPS), count it as asking
(`wouldMove` true), exposing the condition from the kernel (a flag in the advance result and in the batch result). The hold label returns, and `signal_queue` asks its followers at the
green as the wall rule did through their residual room.

**waiting-area :308, :377, :401 (not fixed by the roll; T3, pure D58 timing).** They failed already in the first census (before any rest rule), and the rest rule cannot engage there:
the second rider's gap bound to the parked first rider at its slot centre is about 0.4 m/s (net gap 0.4 m), above REST_SNAP_MPS, so 1b-R leaves it alone; the contention tests were
new failures caused by the snap and are repaired by the roll. In the waiting-area scene the second rider (tick 12) must pass the first line during the ns green (ticks 0 to 80) and reach
its slot centre by tick 115. Under leader-braking-v1 it follows the first rider with a speed bound of about gap / headway, which brakes it earlier and lengthens the approach; the
box events show it `reserved` (reserved peak 2 in diag G) but not `waiting` within the window. This is a hypothesis from the code and the diag G numbers; the scratch diag I prints both
riders every two ticks from 40 to 140 (position along the holding lane, speed, stage, wait reason) under pre-g27 and off to confirm it.

## Rulings 1b-T and 1b-U (2026-12-02): a rest-held follower and the start response

1b-T (a follower the rest rule holds at exact rest asks for its start response) was implemented and then revised by 1b-U before it ran. The reason, from the doc: `docs/amit-green-start-response.md:11`
draws the start delay when a car stopped at red first CAN move forward safely at green, and `signal_queue` makes followers wait "when the space ahead opens". A follower the gap holds behind a leader at rest cannot move
safely, so it does not ask; `signal_queue`'s delays chain, each starting when the leader leaves room. My warning that 1b-T made the delays concurrent was right.

1b-U: `wouldMove` and the batch `start_held` are back to "the car would move" (`nextSpeed` above tolerance, or the pre-snap plan above tolerance). The kernel still reports `restHeld` (JS result, node binding,
C++ result), for tests only. The world test that expected every follower to ask at the first green frame is replaced by one that asserts the chain under off (each follower asks after its leader's first move; the head asks at the
green and no follower does). `corridor-g15-start-response:364` is split: the original is pinned pre-g27 (hold label `queue_start_response` while F1 has a tiny room); the "(g27-1b)" twin asserts that under off F1 is never released,
stays at exact rest from its stop until tick 450 and never passes L, and is labelled `queue` over GREEN_TICK+1..449 (it sits exactly at the standstill gap, so no start response is due). The start-response digests will move again and are
re-pinned from the next run.

Waiting-area (diag I): under pre-g27 m1 brakes late (5 m/s at tick 86, stopped by 106, slot entry 107); under off it starts braking at tick 80 and decays at about 1.4 m/s2 on average to a stop at 116, slot entry 118
against the test's 115. It is the leader-braking-v1 approach to a stopped vehicle, not the rest rule; waiting-area, parking and road-incidents stay held as T3.

## Ruling 1b-V (user, 2026-12-02): the leader-braking-v1 approach to a stopped vehicle is accepted as realistic

A vehicle approaching a stopped one under leader-braking-v1 starts braking earlier and brakes more smoothly (about 1.4 m/s2 on average in the waiting-area scene) than under the
wall rule, which brakes late and hard. The tests that assume the wall's late arrival are re-expressed by moving only their scene time windows; every assertion is kept.

**Measured (diag I, waiting-area scene, second rider m1, tick 12 arrival).** pre-g27: 5 m/s at tick 86, stopped by 106, slot entry at 107. off: braking starts at tick 80, decays to a stop at 116, slot entry at 118.
So the rider reaches its slot centre 11 ticks (1.1 s) later, which misses the scene's 115-tick exit window (118 > 115).

| Test | Original | Twin windows (all later, assertions kept) | Margin |
| --- | --- | --- | --- |
| waiting-area :308, :377, :401 | pinned pre-g27 | exit green and cycle 40 ticks later (`delayTicks` 40: release 115 to 155, cycle 200 to 240), the blocked-exit closure 100..152 to 140..192, the pedestrian 105 to 145, the deadlines 115 and 152 to 155 and 192 | 3.6 times the 11-tick lag; m1 enters at 118 against 155 |
| road-incidents :201 | pinned pre-g27 | held variant: reopening 140 to 200, clearance 185 to 245, run 450 to 900 ticks (the queue discharges at 5.1 s per vehicle), event ticks in the assertion moved | the queue was complete at 132 under pre-g27 and 4 of 6 at 137 under off (diag C2): 60 ticks is about 3 times the two late vehicles' lag at 11 ticks each |
| parking :161, ltm-window :67 | held | not yet: they need measured numbers; the scratch diag has cases K (queue and slow-car counts every 500 ticks, two and three gates, both flags) and M (the null reason of the window move) | |

Calibration of the road-incident window (diag L, `peak_waiting` against the reopening tick 140, 170, 200, 260 under both flags) and of the waiting-area delay (diag J, entry ticks of every rider
under delay 0 and 40) is in the scratch diag; the numbers are added here once run.

### Ruling 1b-V: measured delays (diag J, K, L, M on Actions 46692736158; twin run 46692718089)

- **Waiting-area twins, first run.** Two twins failed in all modes with "All waiting area trips must finish": with a 240-tick exit cycle the last rider of the single-slot case finishes in a fourth cycle,
  after tick 900 (single case under pre-g27: slot entries at 64, 258, 458, 658; releases 123, 323, 523, 723). The twins now run 1200 ticks (run length is a time window); asserted counts and orders are unchanged.
- **Road-incidents window (diag L, held variant, `peak_waiting` against the reopening tick).** pre-g27: 6 at 140, 170, 200 and 260. off: 3 at 140, 5 at 170, 6 at 200, 6 at 260. So under off the last upper vehicle settles in the queue
  between tick 171 and 200, 39 to 68 ticks later than under pre-g27 (tick 132). The twin's reopening at 200 is at the top of that range; 260 gives the same 6.
- **Parking (diag K, not restorable by windows).** The queue exists under both flags: inbound cars on the approach lane (2 gates) 13, 15, 16, 17, 21, 25, 30, 33, 38, 42, 46, 50 at ticks 500 to 6000 under off, 15, 15, 20, 24, 29, 32, 37, 40, 45, 49 under pre-g27, the same growth.
  But `peak_public_queue` (approach cars with `wait_reason === "queue"`) is 9 at tick 3118 under pre-g27 (2 gates) and 0 under off, and 0 for 3 gates under both. Under off no approach car is below 0.5 m/s at any sampled tick: the queue
  advances every 6 s (two gates, 120 service ticks each) and a follower closing on its leader under leader-braking-v1 does not come to rest in the time before the leader moves again. The test counts cars at rest, so a creeping queue of 50 cars gives 0.
  Run length does not change this (the queue builds from tick 1000 to 6000 and drains by 9000 in both). The scene knobs that could change it are the arrival headway (demand) and the gate service time, which are not time windows; not forced. A finding for the user.
- **ltm-window (diag M).** pre-g27: the move to window -1 succeeds at tick 2750 (25 micro vehicles, no vehicle straddling the new window edges). off: 40 consecutive probes from tick 2745 to 2940 all return null with 24 micro vehicles
  and, except one probe, no straddling vehicle (tick 2775: trip-2-0 on chunk -2 at s 398.22 across the section end); the later moves at 4000 and 5200 succeed. A persistent null with no straddler points at the other refusals of `repartitionWindow`: a micro
  vehicle overlapping the reconstructed upstream section (`row.s_m + half > leadRear`) or `reconstructSection` returning null for the meso queue (`front < length`). Diag M2 (added) replicates the section loop and prints the first refusal and its numbers at ticks 2750 to 3000.
  Not yet classified: if the refusal is a queue geometry at the section boundary it is structural (not an arrival lag) and a time shift of the move may or may not help.

### Ruling 1b-W (user, 2026-12-02): parking :161

Finding: under leader-braking-v1 a slow queue creeps continuously instead of stop-and-go. With two gates (a car admitted every 6 s) the approach queue grows from 13 to 50 cars (tick 500 to 6000),
as under pre-g27 (13 to 49), but no approach car is below 0.5 m/s at any sampled tick and `peak_public_queue` (cars at rest with wait "queue") is 0 for two and three gates (pre-g27: 9 at tick 3118 for two gates, 0 for three).
The mean advance speed of the queue is about 1 m/s (6.3 m per 6 s), and a follower closing on its leader does not come to rest before the leader moves again.
The original is pinned to pre-g27. The twin asserts the same relation (two gates above three gates) on a new metric, `peak_waiting_inbound`: the peak number of inbound approach cars slower than 2 m/s (at rest or creeping),
added to the parking comparison next to the unchanged `peak_public_queue` (and listed with it in `result-json-null-units.json`, a count without a unit). Every other assertion is unchanged. The 2 m/s is a metric definition,
assumed: a fifth of the venue cars' desired speed, above the queue's advance speed and below any free-flow speed.

### ltm-window :67 (diag M2): not queue geometry at the section boundary

Diag M2 replicates the section loop of `repartitionWindow` for the move to window -1 at ticks 2750 to 2940 under both flags. Under off every probe is "ok": no micro vehicle overlaps the reconstructed sections and `reconstructSection` fits the meso
section (chunk 2: 3 trips queued with 8 holes at tick 2750, 0 trips with 11 holes at 2800). The micro vehicle with the rear furthest back in chunk 1 sits at -2.17 m (across the chunk 0 to 1 boundary) at tick 2750, which `repartitionWindow` accepts (both chunks stay micro).
Diag M had found no straddling vehicle at the window edges except one probe, and the pending list of the micro world is empty (0 at every probe). So the refusals that depend on vehicle positions are absent, yet `repartitionWindow` returns null at every probe from tick 2745 to 2940.
By elimination the remaining refusal is the backlog check: `backlog.some(row => row.entry_section_id !== feeder && inside.has(row.entry_section_id))` (the meso `pending` lists of the upstream and downstream sections hold a trip whose entry section is inside the new window; with no merge, `feeder` is undefined).
That is a meso queue backlog, not a section-boundary geometry and not an arrival lag of one vehicle: it is not moved by a later move tick unless the backlog has cleared. Diag M3 (added) prints those pending lists every 20 ticks from 2700 to 3300 under both flags. The case stays held until it is read.

### Ruling 1b-X (user, 2026-12-02): ltm-window :67 is a known failure

Cause (diag M3 and M4): under off trip-0-11 is about 10 m ahead of where it is under pre-g27 (12.3 m/s against 11.9 at tick 1400), reaches 394.8 m at tick 2480 and is handed off at about tick 2489 to the downstream pending list of
`chunk:47:2:main`. It cannot enter: the 19-tick entry headway since 2489 has not elapsed, and the closure then starts at 2500 to 2510, so it stays pending until it enters at tick 5240. `repartitionWindow` refuses any move
while a pending trip's entry section is inside the new window (its backlog check; chunk 2 is inside window -1), so the first move at tick 2750 never happens. Under pre-g27 the trip arrives later, stops in the micro world with wait `closure`
at 397.8 m and enters the meso section at tick 4020, so the move is not blocked. The pending trip waits at a closed road, which is correct; the limitation is the window-move refusal.

Known limitation, recorded here and in the inventory notes of C-93: **a hand-off to the downstream meso section just before a closure leaves a pending trip that blocks window moves (the `repartitionWindow` backlog check) until it enters.**
Design is deferred. The original test is pinned to pre-g27 (it passes). A "(g27-1b)" test runs the same assertions under off and is registered as a known failure (`todo`, same form as the flagger and police entries), so the gate counts it as known and it is not an unexplained not-ok.

## Summary of Rulings 1b-R to 1b-X and the measured findings (final)

| Ruling | Decision | Where |
| --- | --- | --- |
| 1b-R | the rest rule applies only when the leader-braking bound itself is under REST_SNAP_MPS (the gap holds the follower) | rule C-93; kernel tests |
| 1b-S | the follower rolls the last part at min(REST_SNAP_MPS, room / dt) and stops exactly at the standstill gap; no position jump; capability bound kept | rule C-93; kernel tests |
| 1b-T | (a rest-held follower asks the start response): revised before it ran | superseded by 1b-U |
| 1b-U | a follower held at exact rest by the gap does not ask the start response (docs/amit-green-start-response.md:11); signal_queue's delays chain; `restHeld` kept for tests | world, C++ batch, chain test, :364 split |
| 1b-V | the leader-braking-v1 approach to a stopped vehicle is accepted; five tests re-expressed by moving only scene time windows | waiting-area x3, road-incidents :201 twins |
| 1b-W | parking :161: twin on a new metric `peak_waiting_inbound` (inbound approach cars slower than 2 m/s), `peak_public_queue` unchanged | parking test and experiment |
| 1b-X | ltm-window :67: original pinned pre-g27; the off test is a registered known failure | this section |

Measured findings:
- **Queue discharge, `# discharge` lines.** 5.11 s per vehicle after the first (51 ticks), the same under off and pre-g27 and in all three start-response modes; the head leaves 0.1 s (none), 0.9 s (signal_head or signal_queue under off) and 1.5 s (pre-g27) after the green.
  An earlier statement in this census that leader-braking-v1 slows the discharge is therefore not supported: the discharge headway of this scene is a property of the scene, not of D58. What D58 changes is the approach to a stopped queue (below).
- **Approach delay.** Waiting-area rider m1 reaches its slot centre at tick 118 under off against 107 under pre-g27 (11 ticks). Road-incidents: the last upper vehicle settles between tick 171 and 200 under off against 132 under pre-g27 (39 to 68 ticks).
- **Creeping queue.** Two-gate parking queue: 13 to 50 inbound cars on the approach lane under off against 13 to 49 under pre-g27, no approach car below 0.5 m/s at any sampled tick under off (mean advance about 1 m/s), `peak_public_queue` 0 against 9.
- **Selection flip (Ankeng).** The speed-floor selection moves from 8 to 16 and the holdout speed bias from -17.40 to +10.91 kph (a fit on two minutes, tied under pre-g27).
- **ltm limitation.** As above.

