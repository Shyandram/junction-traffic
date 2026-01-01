# v0.4 T7: merge probe on the acceleration lane, and X2 (the 6.0 s end-merge headway) (2026-12-08)

Plan: `docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md`, Task 7, Step 1. Branch `v04-t7-merge`, from `v04` at `3772f3c`. Rules register rows V-03, V-05 (built or not, below) and V-06 (F-17, not built). No C++ behaviour change in this document's commit, no change to any frozen file. The probe tool is `research/v04/merge-probe.mjs`; it reuses the T3 fixture (`research/v04/probe-set.mjs` `f0Poisson`). Binary: the installed `junction_core_cli` (`.junction-env/native-core`, no freeway block needed), Node v24.22.3, every run under `thermal-run 12 82`, one run at a time, peak Tctl 65 C.

## 1. X2: where the 6.0 s end-merge headway comes from

Question (controller extra item): the T3 probe found that the C++ end-merge discharges one car every 6.0 s (603 veh/h), at 1,100 veh/h demand. Where does the 6.0 s come from, and is it (a) a faithful port, (b) a port bug, or (c) a parameter the template should set?

### 1.1 Finding: it is not a constant, it is the exclusive merge guard, and the frozen JS engine does the same

There is no 6.0 anywhere in `native/core`. The headway is the sum of two quantities the exclusive merge guard fixes:

1. **The hold.** The F0 template writes one `merge_zones` row per end-merge seam, in the default mode (`exclusive`, no `mode` key), with `hold_distance_m` 35 and no `outlet_clearance_m` (`research/freeway-template.mjs:105` `MERGE_HOLD_M = 35`, `:1051`, the row). The loader reads it at `native/core/world/scenario.cpp:2058-2121` and builds `MergeGuard` (`native/core/world/merge_guard.cpp:20`). The guard gives each approach lane a region `[lane end - 35 m, lane end]` and the target lane a region `[0, 4 m]` (`merge_guard.cpp:111-146` `regions_for`; the 4 m is `kDefaultMergeOutletClearanceM`, `merge_guard.h:15`, JS `MERGE_OUTLET_CLEARANCE_M`, `research/corridor-merge-guard.mjs:5`).
2. **One owner at a time.** `MergeGuard::room_ahead` (`merge_guard.cpp:149-170`) returns the distance to the start of the region while another vehicle owns the target; a vehicle stops with its front at that line (`world.cpp:2652-2680`, wait reason `merge_queue`). `reserve` (`merge_guard.cpp:185-220`) makes a vehicle the owner while its body overlaps either region (`overlaps_region`, `:16`); ownership is rebuilt from the footprints every step (`world.cpp:4898`, `:5191`). So the next car may start only after the previous owner's rear is 4 m past the seam, and it then starts from rest 35 m before the seam.

The cars have `acceleration_mps2` 2.4 and length 4.63 m (`native/core/world/profile.h:44`). From rest over 35 m: sqrt(2 x 35 / 2.4) = 5.40 s. The previous owner needs its length plus the 4 m outlet (8.63 m) at 13 to 15 m/s to clear: about 0.6 s. The sum is 6.0 s, quantised to the 0.1 s tick. In the trace (seed 1, ticks 1,475 to 1,675) every entry into `through-0.1` is a car that stood at `merge_queue`, accelerated 1.9 m/s per 0.8 s, and crossed the seam at 13.4 m/s, 60 ticks after the previous one, alternating between `through-0` and `accel-e1`.

### 1.2 Same package on the frozen JS engine

`CorridorWorld` (`research/corridor-world.mjs`, read only; the same call the template test makes) on the identical scenario (3 lanes, car only, end-merge, mainline 1,800 plus ramp 600 veh/h, seed 1, 600 s). Entries into `through-0.1` between 100 and 500 s:

| Engine | Completed | Entries | Headway min / median / p90 / max | From `through-0` / `accel-e1` |
| --- | --- | --- | --- | --- |
| C++ core | 134 | 67 | 6.0 / 6.0 / 6.0 / 6.0 s | 32 / 35 |
| JS engine | 134 | 67 | 6.0 / 6.0 / 6.0 / 6.0 s | 30 / 37 |

Same completions, same entries, same headway. The two differ only in which approach wins a tie (the JS `roomAhead`, `research/corridor-merge-guard.mjs:957`, regions at `:147-176`).

### 1.3 Classification

**(a) A faithful port of a documented rule.** Source: the exclusive merge guard of `research/corridor-merge-guard.mjs` (the header of `native/core/world/merge_guard.h:34` says "matching research/corridor-merge-guard.mjs (mode: exclusive)"; `native/core/world/README.md:26-27` lists it as Slice 3). It is not (b): the JS engine gives the same 603 veh/h. It has a (c) side: the cap is a function of the template's two choices (mode `exclusive` and hold 35 m), so it is the template that decides it.

### 1.4 Proposed fix (not applied; changes behaviour of the end-merge template, so it needs the controller)

- The rate is `3600 / (t_clear + sqrt(2 H / a))` with `H` the hold, `a` the car acceleration and `t_clear` the outlet-clear time. Only `H` and the mode are template-level; `a` is the calibrated profile and the 4 m is the guard's own default.
- **Option 1, mode.** The template (T5 owns `research/freeway-template.mjs`) writes `mode` on its `merge_zones` row. Side observation, not a recommendation: the C++ loader maps `approach_following` and `predictive_zipper` to the C-MZ1 arbiter (`scenario.cpp:2066-2074`), a different rule from the JS legacy modes of the same name (the README says the legacy guards are not ported, `native/core/world/README.md:70`). On the same package: C++ `approach_following` completes 214 of 214 (99 entries, headway 1.2 s to 35.9 s, median 3.5 s), identical for `predictive_zipper`; JS `approach_following` completes 156 and still shows 6.0 s entries. So choosing a mode in C++ needs its own register row and a decision about which engine's meaning the name carries.
- **Option 2, hold.** `MERGE_HOLD_M` 35 is the Ankeng `CONFLUENCE_HOLD_M` (`research/ankeng-ramp-model.mjs:17`) and the user's pending `END_MERGE_CONVERGENCE_M` value (F0 final gate, section 7). Changing it is the user's decision; no value is proposed here.
- **Option 3, use dead-end.** `acceleration_lane: dead-end` (a required transfer into the lane, the path T7 probes below) completes the same demand with no stall (section 2).

The end-merge behaviour is unchanged in this task; both neutrality pins stay identical.

## 2. Step 1 probe: the dead-end acceleration lane with the fixed 1.0 s gap rule

Fixture (**[assumption]**, plan T7 Step 1, the same T3 fixture, written before the first run; none changed after a run): Vd 100 rural, 3 lanes, 2,000 m; entrance at 300 m, ramp 60 km/h and 150 m, `acceleration_lane: dead-end`; mainline 1,800 veh/h, ramp 600 veh/h (the ramp 450 to `through-0` plus 150 to the exit, as `f0Poisson` builds it for dead-end); 300 s admission, 600 s run; seeds 1, 2, 3. The merge zone is the template's `req-e1`: source `ramp-e1` s 150 to 280, target `through-0` s 300 to 430, no `gap_policy` (so the fixed rule, `lane_change.cpp:23` `kGapSeconds` 1.0 s, applies in `target_gap`, `lane_change.cpp:761-805`). A stall is below 0.1 m/s for more than 60 s (the plan's A4 **[assumption]**). Command: `node research/v04/merge-probe.mjs`.

| Seed | Spawned / completed | Ramp cars (merged = completed) | Stalls (> 60 s) | Contacts / touches | Largest step |
| --- | --- | --- | --- | --- | --- |
| 1 | 212 / 212 | 62 / 62 | 0 | 0 / 0 | 2.79 m |
| 2 | 210 / 210 | 56 / 56 | 0 | 0 / 0 | 2.79 m |
| 3 | 185 / 185 | 43 / 43 | 0 | 0 / 0 | 2.79 m |

Every ramp car (including those bound for the exit, which merge into lane 0 first) ran `lane_change_intent`, `lane_change_start` and `lane_change_end` once in `req-e1`. All lane changes start inside the zone.

`lane_change_blocked` reasons in `req-e1` (events, then distinct cars that met the reason at least once):

| Seed | `target_leader` | `target_follower` | `source_clearance` | `target_clearance` |
| --- | --- | --- | --- | --- |
| 1 | 343 (62) | 230 (29) | 227 (60) | 65 (62) |
| 2 | 327 (54) | 227 (26) | 193 (53) | 56 (54) |
| 3 | 320 (41) | 242 (28) | 184 (39) | 47 (41) |

Holding at the end of the zone. Almost every merge starts 32 to 38 m before the zone end (median 33.4 m, the distance the required-transfer hold keeps before the zone end); one car each in seeds 2 and 3 merged earlier, at 126 m remaining. 60, 51 and 41 cars stood still (below 0.1 m/s, wait reason `required_lane_change`) at the hold point for some time before the merge; the longest stand was 23.3 s, 35.6 s and 20.0 s, the total stand time was 242 s, 223 s and 221 s over 62, 56 and 43 ramp cars (mean 4 to 5 s per ramp car). Merge speed at the start of the lane change in the first seed's first car was 6.4 m/s into a mainline of 25 m/s (a `target_follower` gap of 35.8 m against the 124.2 m the fixed rule asked for at the first block).

### 2.1 Reading

- No stall by the plan's definition (60 s), no unexplained wait (every stand has the wait reason `required_lane_change`), every ramp car merges inside the zone, no contact, no teleport. The plan's criterion for building behaviour ("if the fixed rule gives no stalls and merges within zone, record that and implement only the scenario-parameter plumbing with both switches off; do not add behaviour that no probe justifies") is met.
- What the probe does show, as an observation and not a stall: a ramp car stops at the hold point (about 33 m before the zone end) in 41 to 60 of 43 to 62 cases and merges from low speed, and 20 to 36 s is the longest stand. Whether that is acceptable is a realism judgement, not a defect against any registered check.
- It also shows that, at this fixture, the merge happens at the hold point, 33 m before the zone end. A threshold `urgent_from_remaining_m` below that value would never apply to these cars, and one above it applies from the first block. That is a fact about the fixture, not a recommended value; the value remains the template's, written before a run (register row V-03).

## 3. What T7 builds, and what it does not

Built: the loader accepts `closed_loop.freeway.merge_urgency` and `.cooperative_yield` as booleans (default off, key absent). `true` is refused with a named error until a probe justifies the behaviour, so a template cannot turn on a switch that does nothing. No zone-row parameter (`urgent_from_remaining_m`, `yield_decel_mps2`) is read: with no behaviour behind them they would be unused numbers, and the register rows V-03 and V-05 already say where they will live and that they are **[assumption]** with no code default.

Not built, with the reason:

| Item | Status | Reason |
| --- | --- | --- |
| `merge_urgency` behaviour (V-03) | not built | Section 2: no stall, all merges inside the zone. No `target_gap` hook, so `lane_change.cpp` is untouched by this task. |
| `cooperative_yield` behaviour (V-05) | not built | Same. The yield cap is the T9 weave rule's dependency (plan T9 "T7 yield cap"); T9 will need it only if its own probe shows the through-lane followers hold a priority vehicle. The controller decides whether T9 builds it. |
| F-17, the follower moving to the inner lane (V-06) | not built | Register row V-06, v0.5. |
| `freeway_merge.{h,cpp}` pure functions | not created | They would be unused code. |

Design held ready if the controller wants the behaviour anyway (not implemented, no number chosen): `LaneChangeCheckCallbacks` gets one `std::function<bool(const CompiledLaneChangeZone&, double remaining_m)> urgent` that `target_gap` (`lane_change.cpp:788`) ORs into `use_relative`; the yield cap hooks `world.cpp` where the follower's speed cap is composed. Parameters on the `lane_change_zones` row, validated finite and positive, rejected when the switch is off (the `speed_limit_by_type_mps` pattern, `freeway.cpp:50`).

## 4. Checks

Against `.verification/v04/nbuild` (Release, `-j1`), Node v24.22.3:

| Check | Result |
| --- | --- |
| `node --test research/corridor-native-freeway-merge.test.mjs research/corridor-native-freeway-switch.test.mjs research/v04/*.test.mjs library/behaviour/boundary.test.mjs` | 31 tests, 31 pass, 0 fail |
| `node research/v04/neutrality-pin.mjs --check` | 14 of 14 identical |
| `node research/g32/v1-neutrality-pin.mjs --check` | 7 of 7 identical |

The new tests were run red first against the T4 scaffold build (6 of 8 failed: the keys were unknown), then green after the 7-line loader change in `native/core/world/freeway.cpp` (the `merge_urgency` and `cooperative_yield` branch of `parse_freeway`).
