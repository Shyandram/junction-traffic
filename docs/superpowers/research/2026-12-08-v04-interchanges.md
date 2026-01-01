# v0.4 T10a: diamond, trumpet and partial cloverleaf A2 on the C++ core (2026-12-08)

Plan: `docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md`, Task 10a. Branch `v04-t10a-interchanges`, from `v04` at `405c699`. Binary: `.verification/v04/nbuild/junction_core_cli` of this worktree (Release, `-j1`, Node v24.22.3). Every run was under `thermal-run 12 82`, one at a time (peak Tctl 76 C during the second set, below the 82 C kill; another agent was building). Tools: `research/v04/interchange-run.mjs` (`runInterchange`), `research/v04/interchange-gates.mjs` (`evaluateGates`), driver `research/v04/interchange-set.mjs`. Tests: `research/v04/interchange-run.test.mjs` (18, no binary), `research/corridor-native-freeway-interchange.test.mjs` (10: 8 pass, 2 `todo`), `research/v04/successor-continuation.test.mjs` (3), `research/v04/lane-change-tolerance.test.mjs` (3).

## 1. Setup and decisions

- **Entrance type.** All three fixtures (`research/g12-interchanges/<type>.json`) carry `rules.acceleration_lane: "dead-end"`, and every F1 builder passes `rules` to each carriageway (`freeway-interchange-templates.mjs`). So the controller decision (dead-end, a parallel acceleration lane with a required lane change, not the exclusive end-merge) needed no builder option and no fixture edit. `interchange-run.test.mjs` pins it: every type has a required zone (`<carriageway>-req-e<n>`) per entrance. The one `merge_zones` row in the three maps is the trumpet's connector merge (`a_to_c`, `b_to_c` into `SP-out`, hold 35 m, exclusive). That is the F1 builder's structure for two connectors joining, it has no option, and it is the source of the trumpet's `merge_queue` waits (section 3).
- **Closed loop.** `following: leader-braking-v1`, `leader_headway_s: 1` (as `freeway-interchange-cli.mjs:11`), plus the T6 key `required_successor_transfer_routes: true`, which makes the JS arrival builder skip the frozen planner and emit `{ cuts }`. No `closed_loop.freeway` block (the fixtures' ramp traffic is car only, so no T4 switch is needed). Packages are written by `writeFreewayPackage` (the C++ loader validates). Run: 6,000 ticks of 0.1 s, demand 180 s (the fixture's `duration_s`), seeds 1 to 3. Each run is made twice; A2 compares the sha256 of the whole stdout stream.
- **Drain by 600 s** is report-only (user decision 2026-12-08, relayed by the controller) and sits with the A6 soft items. A1 to A5 and the A6 hard items stay hard.
- **Assumptions added** (no model value changes): flow bin 300 s; "light demand" scale 0.25 (the plan gives no figure); the "queue behind a stopped leader" test (below). The plan's 60 s stall time and 0.8 x limit are used as written.

| Gate | Implementation |
| --- | --- |
| A1 | exit code 0 and `end_reason` `duration_reached` or `all_complete` |
| A2 | stdout sha256 of two runs equal |
| A3 | zero `contact` events; `tolerated_touch` counted and allowed; `red_overrun` counted apart (section 4) |
| A4 | no car below 0.1 m/s for more than 60 s, except an episode whose majority wait reason is `signal`, `merge_queue`, `queue` or `queue_behind_stopped_leader`. The last is assigned by the gate, not the engine: a stationary car with no wait reason whose nearest car ahead on its lane (by `s_m`, no distance threshold) is also stationary. Exempt episodes are kept in the JSON. |
| A5 | admitted = spawned + pending, and spawned = completed at destination + completed after a `missed_exit` + other despawns + active; no step over 5 m; no non-finite value |
| A6 hard | along-lane speed (ds/dt of `s_m` on the same lane) not above lane cap + 0.01 m/s; no car in a lane whose `allowed_types` forbids its type |
| Soft | drain, mean through-lane speed against 0.8 x limit, per-lane entry rate against 2,400 veh/h |

**A6 measurement note.** My first A6 used the norm of `velocity_mps` and failed on every run (up to 0.086 m/s over on through lanes, 0.19 m/s on ramps). All 23 episodes in trumpet seed 1 were inside a lane change: the engine reports `velocity_mps` `[27.78, -2.1]` (x equals the cap exactly), and the norm adds the lateral component. The gate was changed to the along-lane speed before the reported runs, and the test `v04 A6 measures the along-lane speed ...` pins it. The norm-only count stays in the JSON (`norm_only_exceedances`).

## 2. Results (seeds 1 to 3, 600 s, fixture demand)

| type | seed | A1 | A2 | A3 | A4 | A5 | A6 | admitted | completed | rate | active at 600 s | stalls (>60 s) | exempt stalls | mean speed all / through (m/s) | through / limit | max lane entry rate (veh/h) | red_overrun | hash |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| diamond | 1 | pass | pass | pass | FAIL | pass | pass | 457 | 175 | 38% | 282 | 7 | 309 | 3.9 / 5.4 | 0.19 | 1224 (WB-through-0) | 2 | d17e754f83ee |
| diamond | 2 | pass | pass | pass | FAIL | pass | pass | 451 | 189 | 42% | 262 | 6 | 207 | 4.2 / 6.1 | 0.22 | 1056 (EB-through-0) | 2 | ca9ba23d3a45 |
| diamond | 3 | pass | pass | pass | FAIL | pass | pass | 457 | 151 | 33% | 306 | 5 | 319 | 3.5 / 5.0 | 0.18 | 1152 (WB-through-0) | 4 | ffdfec57c26c |
| trumpet | 1 | pass | pass | pass | pass | pass | pass | 225 | 205 | 91% | 20 | 0 | 38 | 11.6 / 16.9 | 0.61 | 960 (EB-through-0) | 0 | 5eac2b216dd0 |
| trumpet | 2 | pass | pass | pass | pass | pass | pass | 196 | 196 | 100% | 0 | 0 | 18 | 17.3 / 22.2 | 0.80 | 876 (EB-through-0) | 0 | e2463128a376 |
| trumpet | 3 | pass | pass | pass | pass | pass | pass | 210 | 210 | 100% | 0 | 0 | 25 | 14.0 / 19.3 | 0.69 | 948 (EB-through-0) | 0 | 5926e68621aa |
| parclo_a2 | 1 | pass | pass | pass | FAIL | pass | pass | 457 | 236 | 52% | 221 | 5 | 241 | 5.2 / 5.6 | 0.20 | 1356 (WB-through-0) | 4 | 5a791ad7f19e |
| parclo_a2 | 2 | pass | pass | pass | FAIL | pass | pass | 451 | 257 | 57% | 194 | 5 | 127 | 5.7 / 6.4 | 0.23 | 1260 (EB-through-0) | 1 | eda86b67090f |
| parclo_a2 | 3 | pass | pass | pass | FAIL | pass | pass | 457 | 247 | 54% | 210 | 5 | 199 | 5.1 / 5.4 | 0.19 | 1392 (WB-through-0) | 3 | 314e1e7c7d3c |

- **Drain (report-only)** fails in 7 of 9 runs; only trumpet seeds 2 and 3 drain. "active at 600 s" is the count still on the network at tick 6,000; no vehicle is pending in any run.
- **Max lane entry rate** counts distinct vehicles entering a lane per 300 s bin, so it includes lane changes in and spawns, an upper bound on the passing rate. The highest value is 1,392 veh/h, so the 2,400 veh/h envelope is never exceeded.
- `missed_exit` events: 0 in every run (the F1 arrival builder gives no `missed_exit_end_lane_id`). `contact` and `tolerated_touch`: 0 in all 9 runs. A6: no speed or class violation. A5: conservation exact in every run, no step over 5 m, nothing non-finite.

Light demand (0.25 x the fixture flows, seed 1, one run each, report only; the scale is an **[assumption]**):

| type | admitted | completed | active | mean through speed (m/s) | through / limit | within 0.8 | A4 | A6 | red_overrun |
|---|---|---|---|---|---|---|---|---|---|
| diamond | 118 | 95 | 23 | 23.8 | 0.86 | true | pass | pass | 2 |
| trumpet | 57 | 57 | 0 | 26.9 | 0.97 | true | pass | pass | 0 |
| parclo_a2 | 118 | 110 | 8 | 23.9 | 0.86 | true | pass | pass | 1 |

## 3. Failed gate: A4 on the diamond and the parclo A2 (all 6 runs), with the mechanism

The 33 stalls (diamond 7, 6, 5; parclo A2 5, 5, 5) are all `required_lane_change` waits at the hold point of an exit transfer, on `EB-through-2`, `EB-through-1`, `WB-through-2` or `WB-through-1` (twice on `through-0`), stationary 61 s to 311 s. No stall has another wait reason. The diamond and the parclo A2 share the same arrival stream upstream of the exit, so the same cars stall in both (for example f11-0 on `EB-through-2`, 301 s, seed 1).

The chain, from the events of diamond seed 1:

1. The exit transfers at the `x1` ramp (zones `EB-req-x1-1`, `EB-req-x1-2`, `WB-req-x1-1`, `WB-req-x1-2`) are blocked: of 7,818 `lane_change_blocked` events 3,536 are `target_leader`, 2,894 `target_follower`, 1,063 `source_clearance` and 325 `target_clearance`; the four `x1` zones carry 6,970. For f11-0 the first block (tick 187) reads gap 80.7 m against a required 124.2 m (the fixed 1.0 s rule, `lane_change.cpp:23`).
2. The target lane is busy: the highest 300 s entry rate on a `through-0` lane is 1,056 to 1,224 veh/h. At 25 m/s that is a spacing of about 70 to 85 m (an inference, not measured), shorter than the 124 m the rule asked for at that block, so a car on lane 1 or 2 finds few windows before its hold point.
3. A car with no gap waits at the hold point (`required_lane_change`). Its arrival has no `missed_exit_end_lane_id` (the F1 arrival builder does not set one; T3 finding X3), so it cannot abandon the exit. Cars behind it on the same lane queue (the exempt episodes: 127 to 319 per run, almost all `queue`). By tick 2,000 `EB-through-1` is 57 of 61 stationary and `EB-through-2` 53 of 56.
4. The signalised off-ramp then fills (`eb-off`, 283 m, fed through 20 s of green in a 75 s protected cycle per movement; 44 of 44 stationary at tick 5,000), and late in the run the spill-back also stops `EB-through-0` (22 of 23 stationary at tick 5,500).

The trumpet has no signal, a lighter demand (16 flows, 196 to 225 vehicles) and no A4 failure. Its drain loss in seed 1 (20 active: `b_to_c` 15, `SP-out` 5) is the connector merge: the exclusive merge discharges about one car per 6.0 s (merge probe section 1, 603 veh/h), the same cap measured on the F0 end-merge.

Nothing was tuned: demand, signals, geometry and the gap rule are unchanged. Candidate fixes for the controller, none applied: (a) give interchange arrivals a missed-exit continuation in the F1 arrival builder (changes demand behaviour); (b) a gap policy on the `x1` zones; (c) a lower fixture demand (a fixture decision). The A4 tests for the diamond and the parclo A2 are `todo` in `research/corridor-native-freeway-interchange.test.mjs`.

## 4. Red signals (item 5)

19 `red_overrun` events (diamond 2, 2, 4; parclo A2 4, 1, 3; light-demand runs 2 and 1; trumpet 0, it has no terminal). All have `physical: false`, `source: closedGate`, `reason: signal`, `onset: model`, and all 19 are decided in the yellow phase: the `decision_tick` falls 1 to 20 ticks into the 30-tick yellow of the movement's signal group (from `signalIntervals`). None is in the red phase. In each, the room to the gate (0.02 to 0.84 m) is smaller than the stopping distance at the capability the event records (4 m/s2): 1.1 m to 33 m. The car's `wait_reason` at the decision tick is null (it is not yet waiting). So these are amber dilemma cases at the protected terminals: the car is committed when the group turns yellow and cannot stop. They do not count in A3 (controller decision). The per-event rows (lane, constraint, speed, room, stopping distance) are in `red_overrun_rows` of the driver's JSON output.

## 5. Item 3: successor planner and own-lane continuations

`native/core/world/scenario.cpp`, `resolve_arrival_route` (the `ordinary` test, now line 2696): `ordinary = missed_exit_destination.empty() && ...` skipped the successor search for any arrival with a continuation, and T5b gives freeway arrivals a continuation equal to their start lane. Red test before the change: `v04 an arrival that needs a successor transfer and carries an own-lane continuation is planned through the successor search` failed (a `missed_exit` at entry, no lane change). The fix is `(missed_exit_destination.empty() || missed_exit_destination == start_lane_id)`, 3 lines. After it the car plans A, B, transfer B to C, D and completes. A continuation on another lane still skips the search (pinned). One limit, recorded and not changed: with a planned successor route the route ends at the first transfer's source lane, so an abandoned exit completes at the end of that lane, not at the end of the start lane. Both pins stay identical.

## 6. Item 4: load failure at 2500 m

Cause: `native/core/world/lane_change.cpp:293` (`straight_axis`). At 2,500 m the template's vertex at the end of the transfer window is `429.99999999999994` m (430 m at 2,600 m), so the next span starts 6e-14 m inside the window, is taken as part of it, and its direction (the taper, 0.0206 off axis) differs from the straight axis by more than `kEps` (1e-7, `:21`), giving "Expected straight aligned lane-change geometry". It is a numeric-tolerance defect: the window ends were compared without the tolerance the rest of the function uses. Lengths 2,400, 2,600, 3,000, 3,200 and 3,500 loaded because their vertex is exact; only dead-end failed (end-merge has no required zone there). Fix: `if (span.end <= part.start + kEps || span.offset >= part.end - kEps) continue;` (1 line plus a comment). Tests: `research/v04/lane-change-tolerance.test.mjs` (2 and 3 lanes dead-end, and end-merge, at 2,500 m; red before, green after). Both pins stay identical, so no existing package changed.

## 7. Checks

| Check | Result |
| --- | --- |
| `node research/v04/neutrality-pin.mjs --check` | 14 identical |
| `node research/g32/v1-neutrality-pin.mjs --check` | 7 identical |
| `node --test research/corridor-native-freeway-*.test.mjs research/v04/*.test.mjs` and the boundary test | 81 tests, 79 pass, 0 fail, 2 todo (the two A4 tests) |

## 8. Not run

Cloverleaf (T10b, needs T9), the other eight F1 types, the full JS and native suites (the controller runs them), any SUMO comparison. The light-demand runs are one seed per type.

## 8. T10c: missed-exit continuation on interchange arrivals (2026-12-08)

Branch `v04-t10c-missed-exit`, from `v04`. Binary: the v04 build with T10a's fixes (`.worktrees/v04/.verification/v04/nbuild/junction_core_cli`), unchanged; `native/` is untouched. Every run was under `thermal-run 12 82`, one at a time (peak Tctl 70 C). Driver: `node research/v04/interchange-set.mjs --missed-exit exit-only|all` (each run is made twice for A2).

**Rule implemented.** Register V-08, spec F-22, G12-D8 (b) "a missed exit continues to the next exit", signed for cars as C-173 (`corridor-lane-change.mjs:195-199`: past the hold point the car abandons the transfer and runs on; a car with no window at entry takes the continuation at once). The form is T5b's: `missed_exit_end_lane_id` = the arrival's own start lane, accepted by the C++ loader only inside a `closed_loop.freeway` block (`scenario.cpp` `own_lane`), and planned as ordinary by T10a's `resolve_arrival_route` change. In the F1 interchange maps a through lane has no successor lane, so "the next exit" is the end of the carriageway: after a missed exit the car runs on along its lane and its route ends there (`despawn`, `route_completed`; counted as `missed_exit` completed in A5). No second exit exists in the three fixtures, so the continuation cannot be a different lane.

**Where.** `research/freeway-interchange.mjs`: `interchangeArrivals` takes `missed_exit_continuation` (default off); `interchangeScenario` turns it on exactly when `closed_loop.freeway` is present. `research/v04/interchange-run.mjs`: `missed_exit: true` sends the block `{ version: "g12-v1" }` (no class switch); without the option nothing changes, so T10a's runs, `interchange-run.test.mjs`, the F1 structure tests and the neutrality pin are as before (14 identical). Tests: `research/v04/interchange-missed-exit.test.mjs` (7; the native one skips without `JUNCTION_CORE_CLI`).

**Which arrivals.** A car arrival that starts on a through lane and has no direct route (an exit transfer is needed) and whose route has no acceleration lane. Exit-then-merge routes (through lane to the other carriageway's through lane, 81 to 103 arrivals per diamond or parclo run) get none, because the one continuation is applied by the C++ core at every required transfer of the route: with it, the entering car also abandons its merge. Seen in diamond seed 2: `f15-0` abandoned at `EB-req-e1`, ran through the dead-end taper and brushed `f0-3` (`tolerated_touch` then `contact`, 12.9 against 27.2 m/s), both were disabled, and 4 cars sat behind them for 446 s. F-22 asks for the exit only (F1: an entering car that cannot merge waits at its hold). `missed_exit: "all"` keeps the continuation on those routes and is reported below as a comparison.

### Before and after (seeds 1 to 3, 600 s, fixture demand)

Before is section 2 (T10a, no continuation). After is `exit-only` (the committed default of the option). Drain by 600 s is report-only: "active" is the count on the network at tick 6,000. Stalls are cars stationary over 60 s outside signal, merge_queue and queue waits. All 9 runs: A1, A2 (hash equal on two runs), A5 and A6 pass; no `contact` outside the `all` rows marked.

| type | seed | A4 before | stalls before | completed before | A4 after | A3 after | completed after (active) | missed_exit | stalls after (lane, seconds, wait reason) | mean speed all / through (m/s) before -> after |
|---|---|---|---|---|---|---|---|---|---|---|
| diamond | 1 | FAIL | 7 | 175/457 (282) | FAIL | pass | 338/457 74% (119) | 175 | 5: EB-T2 209 s, WB-T2 80 s, WB-T2 119 s, EB-T1 74 s, WB-T1 67 s, all `required_lane_change` | 3.9 / 5.4 -> 8.2 / 13.4 |
| diamond | 2 | FAIL | 6 | 189/451 (262) | FAIL | pass | 333/451 74% (118) | 156 | 3: EB-T2 66 s, WB-T2 180 s, EB-T1 76 s, `required_lane_change` | 4.2 / 6.1 -> 8.4 / 14.4 |
| diamond | 3 | FAIL | 5 | 151/457 (306) | FAIL | pass | 301/457 66% (156) | 156 | 3: WB-T1 66 s, EB-T1 117 s, WB-T2 144 s, `required_lane_change` | 3.5 / 5.0 -> 7.2 / 13.9 |
| trumpet | 1 | pass | 0 | 205/225 (20) | pass | pass | 225/225 100% (0) | 81 | 0 | 11.6 / 16.9 -> 22.8 / 27.3 |
| trumpet | 2 | pass | 0 | 196/196 (0) | pass | pass | 196/196 100% (0) | 53 | 0 | 17.3 / 22.2 -> 25.0 / 27.2 |
| trumpet | 3 | pass | 0 | 210/210 (0) | pass | pass | 210/210 100% (0) | 66 | 0 | 14.0 / 19.3 -> 23.3 / 27.4 |
| parclo_a2 | 1 | FAIL | 5 | 236/457 (221) | FAIL | pass | 404/457 88% (53) | 175 | 5: same cars as diamond 1 | 5.2 / 5.6 -> 11.0 / 13.8 |
| parclo_a2 | 2 | FAIL | 5 | 257/451 (194) | FAIL | pass | 406/451 90% (45) | 156 | 3: same cars as diamond 2 | 5.7 / 6.4 -> 11.7 / 14.8 |
| parclo_a2 | 3 | FAIL | 5 | 247/457 (210) | FAIL | pass | 395/457 86% (62) | 156 | 4: the 3 of diamond 3 and WB-ramp-e2 106 s `required_lane_change` (entrance) | 5.1 / 5.4 -> 10.6 / 14.5 |

Hashes (12 hex): diamond b4fe93eef3f1, 7e3169afbfe5, 5dc0698909db; trumpet fe0fe2e0a182, 4c9b9c3fdbfc, bb6711ace7db; parclo_a2 2093216b1d56, 615afab2fa4c, 9ddd03ec3af8. Through speed over limit: diamond 0.48, 0.52, 0.50; trumpet 0.98, 0.98, 0.99; parclo 0.50, 0.53, 0.52. `red_overrun`: diamond 0, 2, 2; parclo 1, 3, 0 (amber dilemmas as in section 4); trumpet 0.

Comparison, `missed_exit: "all"` (the continuation also on exit-then-merge routes; same runs, one at a time):

| type | seed | A3 | A4 | completed (active) | missed_exit | stalls (lane, seconds, wait reason) | mean speed all / through |
|---|---|---|---|---|---|---|---|
| diamond | 1 | pass | FAIL | 430/457 94% (27) | 261 | 1: WB-ramp-e1 67 s `required_lane_change` (entrance wait) | 17.3 / 26.8 |
| diamond | 2 | FAIL (2 contact) | FAIL | 352/451 78% (99) | 226 | 5: 4 on EB-T0 446 s `vehicle_disabled`, EB-ramp-e1 409 s | 12.0 / 19.0 |
| diamond | 3 | pass | pass | 421/457 92% (36) | 252 | 0 | 15.6 / 26.8 |
| parclo_a2 | 1 | FAIL (2 contact) | FAIL | 448/457 98% (9) | 263 | 5: WB-ramp-e1 68 s, WB-ramp-e2 67 s, 3 on EB-T0 about 350 s `vehicle_disabled` | 21.4 / 25.2 |
| parclo_a2 | 2 | pass | pass | 451/451 100% (0) | 229 | 0 | 21.7 / 26.8 |
| parclo_a2 | 3 | pass | pass | 457/457 100% (0) | 252 | 0 | 21.0 / 26.7 |

The trumpet has no exit-then-merge route, so its `all` rows equal the `exit-only` rows (same hashes).

### Result and remaining mechanisms

- **A4 does not pass on all 3 seeds for the diamond or the parclo A2 in either variant**, so both `todo` entries in `research/corridor-native-freeway-interchange.test.mjs` stay (that file is unchanged; it runs the T10a default, without the continuation). The trumpet passed A4 before and after.
- **Stalls fall from 33 to 23** (diamond 5, 3, 3; parclo 5, 3, 4, of which one is an entrance wait) and the exempt queue stalls fall (diamond 309, 207, 319 to 198, 191, 195). The stalls left in `exit-only` are all `required_lane_change` waits at the exit hold point of the **exit-then-merge arrivals** that were given no continuation (ids f7, f11, f19, f23: through lane to the other carriageway's lane 0), on lanes 1 and 2, 66 s to 209 s. The other is an entrance wait in the parclo (WB-ramp-e2, 106 s, the plain merge wait of the F1 spec). So the mechanism is unchanged and the cause is the exclusion above.
- **With `all`, the exit stalls vanish**, and what is left is the entrance side: a plain entrance merge wait just over 60 s (diamond 1, parclo 1) and, in two runs, the abandon-at-the-entrance cascade (brush, contact, `vehicle_disabled`, a lane blocked for 350 to 446 s). That cascade is the C++ core applying an exit rule at an entrance transfer. Fixing it needs a native change (apply `missed_exit_end_lane_id` only at exit-type zones, or let an arrival name the transfer it covers). Not made here: T9 is editing `native/`. Whether `all` would then pass A4 on all seeds is not known; the 67 s entrance waits would still exceed 60 s.
- **Demand behaviour changes a lot, as the plan flagged.** The continuation turns "wait at the hold point until a gap opens" into "abandon at the hold point". Of the cars that start on a through lane and need only an exit (181, 165, 160 in diamond and parclo; 103, 69, 82 in the trumpet), 175, 156, 156 (97%, 95%, 98%) miss the exit in the diamond and parclo and 81, 53, 66 (79%, 77%, 80%) in the trumpet. Before, the trumpet's exiting cars all completed their exit, after a wait. The cause is the unchanged fixed 1.0 s gap rule (T10a section 3: 124 m required at 27.8 m/s against a lane spacing near 70 to 85 m on the busy lanes): few windows open at the hold point. Lane changes completed over the whole run are 68 (diamond 1, `all`), against 261 missed exits. Whether 97% missed exits is acceptable realism is a rule or demand decision for the controller (the plan says not to tune the gap rule here). The trumpet's drain and speed improve because the cars that miss leave the queue; the diamond and parclo mean speeds rise for the same reason, and they stay below 0.8 x limit for the through lanes (0.48 to 0.53).
- Drain (report-only) now passes in trumpet 3 of 3 and parclo `all` seeds 2 and 3, and fails elsewhere.

### Checks

| Check | Result |
| --- | --- |
| `freeway-interchange.test.mjs`, `-v04`, `-templates`, `-checker`, `-sumo`, `v04/interchange-run.test.mjs`, `v04/interchange-missed-exit.test.mjs`, `corridor-native-freeway-interchange.test.mjs` (one command, `thermal-run 12 82`) | 165 tests, 163 pass, 0 fail, 2 todo (the two A4 entries) |
| `node research/v04/neutrality-pin.mjs --check` | 14 identical |

## 9. T10b: cloverleaf on C++ (2026-12-08)

Plan Task 10b. Branch `v04-t10b-cloverleaf`, from `v04` at `03e86bd` (T9, T10a, T10c, T12 merged). Binary: `.worktrees/v04/.verification/v04/nbuild/junction_core_cli` (Release, built from `03e86bd`), unchanged; `native/` is untouched. Every run was under `thermal-run 12 82`, one at a time (peak Tctl 69 C). Fixture: `research/g12-interchanges/cloverleaf.json` (no collector-distributor road, `acceleration_lane: "dead-end"`; 572, 561 and 558 arrivals for seeds 1 to 3, 180 s of demand), 600 s. Gates and the 60 s stall time are T10a's (section 1); each run is made twice for A2. Nothing was tuned: demand, geometry, the fixed 1.0 s gap rule and `yield_decel_mps2` 2.0 (probe doc section 4.1, written before any run) are as committed.

**Tools.** `research/v04/cloverleaf-variants.mjs` (`CLOVERLEAF_VARIANTS`, `buildVariant`), driver `node research/v04/interchange-set.mjs --types cloverleaf --variant <name> --seeds 1,2,3 --out rows.json`. `buildInterchangeScenario` gained two options (`continuations: false`, `yield_decel_mps2`); nothing else in the runner changed. Tests: `research/v04/cloverleaf-variants.test.mjs` (8, no binary) and the T10b block of `research/corridor-native-freeway-interchange.test.mjs`.

**The variants.** A `closed_loop.freeway` block makes the F1 arrival builder emit the T10c continuation by default (section 8), so a block with `weave_priority` alone would have mixed two switches. The variants keep the arrivals free of a continuation unless the run is the T10c one:

| name | block | arrivals | zones |
| --- | --- | --- | --- |
| `off` (run 1) | none | no continuation | no yield |
| `weave` (run 2) | `{ version: "g12-v1", weave_priority: true }` | no continuation | no yield |
| `weave_missed_exit` (run 3) | same block | T10c `missed_exit: true` (exit-only) | no yield |
| `weave_yield` (run 4) | block plus `cooperative_yield: true` | no continuation | `yield_decel_mps2: 2.0` on every required zone |
| `weave_missed_exit_all` (extra, report only) | same block as run 2 | T10c `"all"` | no yield |

### Results (seeds 1 to 3)

| variant | seed | A1 | A2 | A3 (contact / touch) | A4 (stalls) | A5 | A6 | admitted | completed | drain (active) | missed exits | through speed / limit | exempt queue stalls | hash (12 hex) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| off | 1 | pass | pass | pass (0 / 0) | FAIL (12) | pass | pass | 572 | 318 56% | fail (254) | 0 | 0.32 | 247 | 392d9ad9b01f |
| off | 2 | pass | pass | pass (0 / 0) | FAIL (10) | pass | pass | 561 | 308 55% | fail (253) | 0 | 0.33 | 259 | d968ad1d9037 |
| off | 3 | pass | pass | pass (0 / 0) | FAIL (9) | pass | pass | 558 | 322 58% | fail (236) | 0 | 0.35 | 232 | ca62767368c4 |
| weave | 1 | pass | pass | pass (0 / 0) | FAIL (4) | pass | pass | 572 | 499 87% | fail (73) | 72 | 0.49 | 46 | f0e86e2ec58e |
| weave | 2 | pass | pass | pass (0 / 0) | FAIL (2) | pass | pass | 561 | 474 84% | fail (87) | 69 | 0.49 | 69 | 58fccc1a804d |
| weave | 3 | pass | pass | pass (0 / 0) | FAIL (1) | pass | pass | 558 | 502 90% | fail (56) | 72 | 0.53 | 32 | 06be1acb1bcd |
| weave_missed_exit | 1 to 3 | pass | pass | pass (0 / 0) | FAIL (4, 2, 1) | pass | pass | 572, 561, 558 | 499, 474, 502 | fail (73, 87, 56) | 72, 69, 72 | 0.49, 0.49, 0.53 | 46, 69, 32 | equal to `weave` |
| weave_yield | 1 | pass | pass | pass (0 / 0) | FAIL (2) | pass | pass | 572 | 518 91% | fail (54) | 69 | 0.54 | 14 | c06514494c34 |
| weave_yield | 2 | pass | pass | pass (0 / 0) | FAIL (1) | pass | pass | 561 | 491 88% | fail (70) | 79 | 0.51 | 5 | 5ef4505f8f11 |
| weave_yield | 3 | pass | pass | pass (0 / 0) | pass (0) | pass | pass | 558 | 532 95% | fail (26) | 86 | 0.58 | 0 | e1a24ffa72f6 |
| extra: weave_missed_exit_all | 1 | pass | pass | FAIL (11 / 7) | FAIL (17) | pass | pass | 572 | 508 89% | fail (64) | 340 | 0.80 | 47 | dde66735612c |
| extra: weave_missed_exit_all | 2 | pass | pass | FAIL (6 / 3) | FAIL (14) | pass | pass | 561 | 503 90% | fail (58) | 357 | 0.82 | 44 | 1c18c6248d3d |
| extra: weave_missed_exit_all | 3 | pass | pass | pass (0 / 0) | pass (0) | pass | pass | 558 | 558 100% | pass (0) | 334 | 0.98 | 0 | d3ec0fc9d7fd |

A5 (conservation, no step over 5 m, no non-finite value), the A6 hard items (along-lane speed, class), A1 and A2 pass in all 15 runs. Drain by 600 s is report-only and fails in every run except `weave_missed_exit_all` seed 3. `red_overrun` is 0 everywhere (no signal). Max lane entry rate (soft, 2,400 veh/h envelope): 1,104 to 1,164 (`off`, `weave`), 1,332 to 1,512 (`weave_yield`), 696 to 720 (`all`).

**Acceptance (plan: A1 to A5 and A6 hard with the switch on).** A1, A2, A3, A5 and the A6 hard items pass in the three required "on" variants on all three seeds. **A4 does not pass on all three seeds in any variant**: `weave` and `weave_missed_exit` fail on all three, `weave_yield` fails on seeds 1 and 2 and passes seed 3. The A4 tests are therefore `todo` and the other gate tests are real (`research/corridor-native-freeway-interchange.test.mjs`).

### Mechanisms

1. **`off`: the F1 stall, reproduced on the cloverleaf.** On every carriageway (EB, SB, WB, NB) two vehicles wait for each other to the end of the run: the weave-lane vehicle on `<cw>-ramp-e1` (zone `<cw>-req-e1`, last block `target_follower`) and the through-lane exit vehicle on `<cw>-through-0` (zone `<cw>-req-x2-0`, last block `target_leader`; each is the other's `target_leader`). They are stationary from 182 to 202 s and stay so for 373 to 419 s, one pair per carriageway in every seed (8 of the 9 to 12 stalls; the others are the lane 2 to lane 1 waits below). Behind each pair the lanes queue (`queue`, exempt, 232 to 259 vehicles). Completed 55 to 58%. This is the probe doc's section 3 cycle on the real geometry.
2. **`weave`: the deadlock is gone, a different wait remains.** No stall is open at the end of the run in any seed (a test asserts it), 84 to 90% complete, 69 to 72 counted `missed_exit` events, 68 or more per run at the `x2-0` zone (through lane to weave lane), the zone `weave_priority` covers. The remaining A4 stalls (4, 2, 1) are each the head of a lane 2 queue at the first exit (`<cw>-req-x1-2`, through-2 to through-1): `f8-1` 72.4 s, `f25-2` 80 s, `f17-2` 105.6 s, `f35-1` 64.9 s in seed 1. Block counts alternate `target_leader` 33 to 60 and `target_follower` 27 to 53, with last gaps of 83 m or 124 m against 124.2 m, or a target clearance of 0.3 to 21.7 m against 30.8 m. That is the T10a gap-rule wait (section 3 and probe doc section 2): the car reaches its hold, stops, and needs the stopped-waiter 124.2 m follower hole. The cars behind it are `queue` (exempt). Waits of 60 to 268 s at `x1-1` and `x1-2` zones that did end in a lane change are not stalls under the gate (the car moved in between) but look like the same wait. This task did not explain why exit transfers at speed fail (separate investigation); the heads inspected here all sat stopped at their holds.
3. **`weave_missed_exit` equals `weave`.** Every cloverleaf arrival that leaves its start lane is exit-then-merge (loop ramp, then the other carriageway's through lane: 363 of 572 in seed 1; the other 209 stay on their lane). T10c's exit-only option puts a continuation on no arrival here, so the streams are byte-identical to `weave` (same hashes; a test asserts it). The T10c option only does something with `"all"`.
4. **`weave_yield`: the yield shortens the lane 2 waits and clears one seed.** Stalls fall from 4, 2, 1 to 2, 1, 0, completed rises to 88 to 95%, exempt queue stalls fall from 32 to 69 to 0 to 14, and `gap_intrusion` events rise (356, 403, 371 against 204, 219, 231). The three stalls left: `f34-11` on `NB-through-2` 75.3 s (seed 1) and `f35-10` on `NB-through-2` 90.9 s (seed 2), both x1-2 head waits, and `f1-5` on `SB-ramp-e2` 67.6 s (seed 1), an entrance wait (the plain merge wait of the F1 spec). Their last blocks were `source_clearance` (31.0 m against 42.0 m), `target_leader` (92.2 m against 116.5 m) and `target_clearance` (0.8 m against 30.8 m), none of them `target_follower`, the only block V-05 acts on. Not traced further.
5. **Entrance abandonments with `weave_priority`.** The own-lane continuation that `weave_priority` gives a through-lane exit waiter stays with the car, and the core applies it at every required transfer of the route, as T10c found. So one or two cars per run that took the loop and reached their entrance merge zone abandoned it (`weave` seed 2: `f20-14` at `SB-req-e1`; `weave_yield` seeds 1 to 3: `f11-4`, `f23-5`, `f32-5`, `f8-8`), each a counted `missed_exit`, no contact. Not fixed here (native).
6. **`weave_missed_exit_all` (extra).** The continuation is on all exit-then-merge routes, so 334 to 357 cars give up at their first required zone. Lane changes started fall to 54 to 68 in the whole run (857 to 951 with `weave`), through speed rises to 0.80 to 0.98 of the limit, and seed 3 passes everything, drain included. Seeds 1 and 2 fail A3 (11 and 6 contact events) and A4 (17 and 14 stalls, `vehicle_disabled`, 266 to 408 s). Each of the 17 contact events has a party that abandoned an entrance merge (missed exit at an `*-req-e2` zone): the T10c cascade, which needs a native change to apply the continuation at exit zones only. This is the only variant where T10c's option has an effect on the cloverleaf; it is reported, not a gate (a `todo` test).

### `cloverleaf_cd` (v0.5, not a gate), `weave` variant, seed 1, once

A1 pass, A2 pass, A3 pass (0 contact, 0 touch), **A4 pass (0 stalls)**, A5 pass, A6 pass; 321 of 321 completed, drain pass (0 active), 14 `missed_exit` events, through speed 0.93 of the limit, max lane entry rate 780 veh/h, hash `395f13350f20`. A test checks only that it runs (A1).

### Checks

| Check | Result |
| --- | --- |
| `node --test research/corridor-native-freeway-interchange.test.mjs` (under `thermal-run`, native core of the v04 build) | 23 tests, 17 pass, 0 fail, 6 todo (2 T10a A4, 3 cloverleaf A4, 1 `all`) |
| `node --test research/v04/cloverleaf-variants.test.mjs research/v04/interchange-run.test.mjs research/v04/interchange-missed-exit.test.mjs research/v04/successor-continuation.test.mjs research/v04/lane-change-tolerance.test.mjs` | 39 tests, 39 pass |
| `node research/v04/neutrality-pin.mjs --check` | 14 identical |

### What T11b can use

The cloverleaf weave is `<cw>-ramp-e1` (the weave lane, 16.7 m/s limit) against `<cw>-through-0` (27.8 m/s), with the opposed zones `<cw>-req-e1` and `<cw>-req-x2-0`. Without `weave_priority` an exit-then-merge car and a weave-lane car lock each other (mechanism 1); with it the through-lane car takes a counted `missed_exit` (about 70 per 600 s run, 12% of arrivals).

### Not run

The full JS and native suites, the SUMO comparison, other seeds, `cloverleaf_cd` with the switch off or with more than one seed, a native fix for the entrance abandonment (mechanism 5).

## 10. T16: missed-exit continuation at exit zones only (2026-12-08)

Branch `v04-t16-exit-only`, from `v04` at `7d4b153`. Native change, opt-in behind the freeway block; register row V-17 (source G12-D8 (b) and C-173, a scope clarification, no new number). Binary: Release, built in the worktree (`.verification/v04/nbuild`, `-j1`). Every run was under `thermal-run 12 82`, one at a time (peak Tctl 75 C on the second diamond and parclo set, 63 to 66 C elsewhere). Nothing was tuned.

**Rule.** `closed_loop.freeway.missed_exit_scope: "exit-zones"` (the only value). The core applies an arrival's missed-exit continuation only at a required zone whose row carries `required_role: "exit"`. At any other required zone (entrance merge, lane drop) the car keeps the ordinary hold point and waits, as F1 says. The template rule `rules.missed_exit_scope: "exit-zones"` writes the mark on the required zones of an exit element (weave exits included); no other zone row changes. Off, nothing changes: every zone has `missed_exit_here` true, the template writes no field, and the pins are identical (14 and 7).

**Runner.** `missed_exit: "exit-zones"` (`interchange-run.mjs`, `interchange-set.mjs --missed-exit exit-zones`) gives every arrival the own-lane continuation, as `"all"` does, and sends the key and the template rule. It combines with `exit_lc` (T15) and with a `switches` block such as `weave_priority`.

### Measured

Seeds 1 to 3, 600 s, fixture demand, each run made twice (A2 hash equal in all 36 runs). (a) is `missed_exit: "exit-zones"` alone. (b) adds T15 `exit_lc: "room+gap"`. The cloverleaf runs carry `weave_priority` (the T10b `weave` variant). A1, A2, A3 (0 contact, 0 tolerated touch), A5 and A6 pass in all 36 runs. "Exit requests" is the number of arrivals that carry a continuation; "taken" is requests minus `missed_exit` events (cars still on the way at 600 s count as taken).

| type | seed | (a) A4 | (a) completed (active), drain | (a) exit requests / missed / taken | (b) A4 | (b) completed (active), drain | (b) exit requests / missed / taken |
|---|---|---|---|---|---|---|---|
| diamond | 1 | FAIL (1) | 430/457 (27), fail | 273 / 260 / 13 | pass | 382/457 (75), fail | 273 / 207 / 66 |
| diamond | 2 | pass | 409/451 (42), fail | 246 / 225 / 21 | pass | 382/451 (69), fail | 246 / 184 / 62 |
| diamond | 3 | pass | 421/457 (36), fail | 263 / 251 / 12 | pass | 366/457 (91), fail | 263 / 195 / 68 |
| parclo_a2 | 1 | FAIL (2) | 457/457 (0), pass | 273 / 260 / 13 | pass | 450/457 (7), fail | 273 / 207 / 66 |
| parclo_a2 | 2 | pass | 451/451 (0), pass | 246 / 225 / 21 | pass | 446/451 (5), fail | 246 / 184 / 62 |
| parclo_a2 | 3 | pass | 457/457 (0), pass | 263 / 251 / 12 | pass | 455/457 (2), fail | 263 / 195 / 68 |
| cloverleaf | 1 | pass | 572/572 (0), pass | 363 / 322 / 41 | pass | 572/572 (0), pass | 363 / 245 / 118 |
| cloverleaf | 2 | pass | 561/561 (0), pass | 370 / 337 / 33 | pass | 561/561 (0), pass | 370 / 255 / 115 |
| cloverleaf | 3 | pass | 558/558 (0), pass | 351 / 317 / 34 | pass | 558/558 (0), pass | 351 / 237 / 114 |

Drain by 600 s is report-only. Through-lane mean speed over the limit: (a) diamond 0.964 to 0.965, parclo 0.962 to 0.964, cloverleaf 0.983; (b) diamond 0.957 to 0.960, parclo 0.955 to 0.959, cloverleaf 0.975 to 0.977. Exempt queue stalls in (b) diamond: 67, 59, 108 (queue behind exit waits; none is an A4 stall); in (a) diamond 14, 13, 24; parclo and cloverleaf 0 to 3.

### What the stalls are

- **(a), the 3 A4 failures, are plain entrance merge waits.** Diamond seed 1: `f29-5` on `WB-ramp-e1`, 67.4 s `required_lane_change`, at the hold point of `WB-req-e1` (blocked by `target_follower` 35 times, `target_leader` 36, `target_clearance` 1); it merged at tick 2682 and finished. Parclo seed 1: `f26-3` on `WB-ramp-e1` 67.5 s and `f29-5` on `WB-ramp-e2` 67.4 s, the same wait. This is the F1 rule the plan wants ("an entering car that cannot merge waits at its hold"), 7 s over the 60 s stall time, and it is the entrance behaviour T10c's `all` run could not reach without the cascade. The 67 s matches the entrance wait T10c's `all` diamond seed 1 row already showed (67 s).
- **(b) has no A4 stall in 9 of 9 runs.** No entrance wait over 60 s remains (the cause was not traced). Many more exit transfers are taken (diamond 62 to 68 against 12 to 21), and the queues behind them are longer: 59 to 108 exempt queue stalls and a lower mean speed (diamond all-lanes mean speed 11.3 to 12.9 m/s against 15.6 to 17.3). The diamond drain fails in both variants; the parclo passes drain in (a) and misses it in (b) by 2 to 7 cars.
- **No entrance abandonment is left.** In all 18 runs every `missed_exit` event is at a zone marked `exit` (a test asserts it). The T10c `all` runs (diamond 2, parclo 1) abandon entrance merges and have contacts; the same seeds with the scope have 0 contact events.
- **Exits are still mostly missed in (a)** (91% to 95% of requests on the diamond and parclo, 89% to 91% on the cloverleaf), because the fixed 1.0 s gap rule opens few windows at the hold point (section 8). T15's rules (b) bring that to 74% to 76% (diamond, parclo) and 67% to 69% (cloverleaf). Whether that is acceptable realism is the controller's decision.

### Tests and checks

`research/corridor-native-freeway-missed-exit-scope.test.mjs`: 20 tests, 18 pass, 2 todo (the (a) diamond and parclo A4, with the reason above). It covers the template rule, key and zone-mark validation at load, the byte-identical off state (key on with no continuation gives the same frames), a directed scene (an arrival from the entrance ramp to the exit ramp: without the key it abandons at `req-e1`; with the key it waits at the entrance until the marking ends, merges, and abandons at `req-x1-0`), and the measured A1, A3, A4 (b), A5, A6 and exit-zone checks. In `research/corridor-native-freeway-interchange.test.mjs` the diamond and parclo A2 A4 tests lose their `todo` and run with `missed_exit: "exit-zones"` and `exit_lc: "room+gap"`; the other gate tests there are unchanged. Pins: `neutrality-pin.mjs --check` 14 identical, `g32/v1-neutrality-pin.mjs --check` 7 identical.
