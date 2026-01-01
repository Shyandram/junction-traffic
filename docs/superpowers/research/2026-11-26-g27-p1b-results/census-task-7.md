# Census, Task 7 (7A the solver, 7B typed overruns and contact rooms)

Status: 7A and 7B. Later sub-phases append their own sections. HEAD before 7A: 5b4b1aa; before 7B: 0b67e08.

## Step 0. Inventory gate (7A needles)

Each needle was checked with `grep -cF` at 5b4b1aa. Line numbers have moved; locations are by text.

| Needle | File | Count | Note |
|---|---|---|---|
| `const nextSpeed = safetyBrake ? room / dt : plannedSpeed;` | `research/corridor-longitudinal.mjs` | 0 | Task 5 (rest snap, 1b-M) rewrote the line. Current text: `const nextSpeed = safetyBrake ? room / dt : rollSpeed !== null ? rollSpeed : plannedSpeed;`, count 1. That is the line 7A branches. |
| `const atSpeed = velocity => Math.min(limit, position + Math.min(velocity * dt, room));` | `research/corridor-longitudinal.mjs` | 1 | unchanged |
| `const double speed = plan.safety_brake ? input.room / input.step : plan.next_speed;` | `native/core/longitudinal.cpp` | 0 | Same Task 5 rewrite. Current: `const double speed = plan.safety_brake ? input.room / input.step : has_roll ? roll_speed : plan.next_speed;`, count 1. |
| `state[4] = result.safety_brake ? 1 : 0;` | `native/core/longitudinal.cpp` | 1 | unchanged |
| `road_failure_hold` push (`applied.push([agent.id, { speed_mps: 0, ... "road_failure_hold", ...capReport }]);`) | `research/corridor-world.mjs` | 1 (`:3153`) | 7D (not touched in 7A; 1b-AA) |
| `if (safetyBrake) recordSafetyBrake(events, agent, reason, braking, plannedSpeed, room, dt);` (native consumer) | `research/corridor-world.mjs` | 1 (`:1578`) | 7B |
| `recordSafetyBrake(events, agent, reason, braking, plannedSpeed, room, dt);` (JS path, inside `if (safetyBrake) {`) | `research/corridor-world.mjs` | 2 (`:1578`, `:1777`) | 7B |
| `recordSafetyBrake(` occurrences | `research/corridor-world.mjs` | 3 (definition `:1296`, `:1578`, `:1777`) | as the plan says |
| `requireValid(!conflicts(region, owner, agent),` | `research/corridor-merge-guard.mjs` | 1 (`:468`) | 7C |
| `throw std::logic_error("Overlapping native merge reservations")` | `native/core/longitudinal.cpp` | 1 | 7C |
| `throw std::logic_error("Opposing native path reservations")` | `native/core/longitudinal.cpp` | 1 | 7C |
| `const clockRate = blocked ? 0 : Math.min(1, cap / MAX_SPEED_MPS);` | `research/corridor-waiting-transfer.mjs` | 1 (`:222`) | 7D |
| `const transferCap = agent.roadIncidentIds?.length \|\| agent.vehicleFailure ? 0 : Math.min(speedLimit, agent.cruise);` | `research/corridor-world.mjs` | 1 (`:3160`) | 7D |

The two count-0 needles are the known Task 5 edits, not drift. The functions read whole before editing: `solveLongitudinalReference`, `advanceReference` (JS), `solve_longitudinal`, `advance_longitudinal_vehicle`, the `advance_centered_batch` job and result sections (C++), `advance_longitudinal` (binding), and the packer in `corridor-native-occupancy.mjs`. No rule was found there that is not in the inventory.

## 7A choices

- **World mode.** The world still calls mode 0 everywhere (the single-vehicle call passes no mode, so it defaults to 0; the batch packer defaults `mode = 0`, `contactRoom = Infinity`, `aheadReserve = 0`). Mode 1 with `contactRoom = Infinity` would not leave "off" results unchanged: mode 1 drops the clamp to `room` and the `room / dt` teleport, so every legacy `safety_brake` step in `"off"` would change. Mode 0 keeps every result at HEAD bit for bit.
- **Argument order.** The plan writes `(..., position, limit, mode = 0, contactRoom = Infinity)`. The existing 16th argument is the rest snap (Task 5), so `mode` and `contactRoom` are the 17th and 18th. The single-vehicle binding accepts 15 to 18 arguments; absent ones default to `restSnap = 0`, `mode = 0`, `contactRoom = +Infinity`.
- **Mode 1 semantics** (`advanceNoTeleport`, JS and C++): `floor = max(0, speed - braking * dt)`; `overrun = floor * dt > contactRoom + tolerance`; on overrun `nextSpeed = floor`; otherwise `nextSpeed = rollSpeed ?? plannedSpeed` (the 1b-M roll applies when the planned step fits `room`, as in mode 0); `gapIntrusion = !overrun && plannedSpeed * dt > room + tolerance`; `nextPosition = min(limit, position + nextSpeed * dt)`. `safetyBrake` is reported false in mode 1. Mode 0 returns `overrun = gapIntrusion = false`. Any mode other than 0 or 1 throws in JS and in the binding.
- **Result flags.** The batch result row keeps stride 12; flag bits `Overrun = 2048` and `GapIntrusion = 4096` are added to the flag word, and the JS packer decodes them into `overrun` and `gapIntrusion` on the per-agent result. Nothing consumes them until 7B.

## Stride and ABI changes

- `centered_job_stride` 29 to 32 (`native/core/longitudinal.h`), JS `centeredJobStride` 32 (`research/corridor-native-occupancy.mjs`). New job columns, in order after `RestSnap`: `Mode`, `ContactRoom`, `AheadReserve`. `AheadReserve` is read from 7D; C++ ignores it now and the packer writes 0.
- `centered_result_stride` stays 12. The stride checks (`centeredRoadJobStride`, `centeredRoadResultStride`, owner stride, in `advanceNativeCenteredBatch`; the packet-size checks in the binding) stay loud.
- New constant `longitudinal_advance_abi = 2`, exported as `longitudinalAdvanceAbi`. `research/corridor-longitudinal.mjs` exports `LONGITUDINAL_ABI = 2` and throws `Rebuild JUNCTION_NATIVE_CORE: longitudinal ABI <n>, expected 2` at import when a loaded core lacks the constant or differs.
- `research/corridor-native-core.test.mjs`: the two hand-packed job fixtures gain the three columns (`0, Infinity, 0`) and the layout comment. No assertion changed.

## Native build

`NB=.verification/g27-p1b/nbuild`. The directory held a CMake cache copied from the old `g27-p1b` worktree (cache source `.worktrees/g27-p1b`, binary dated 2026-11-27, sha256 `73b6318d...`), so cmake refused it. The cache files in `$NB` were removed and `cmake -S native/core -B $NB -DCMAKE_BUILD_TYPE=Release` plus `make -C $NB -j1` (under thermal-run) ran clean, 16 files, no warnings.

- `$NB/junction_core.node` sha256: `6bb255f7778fe2ffca7ba070861d28a884a5d4dc79cfee953bb62da0ca8e109a`.
- `.junction-env/native-core/junction_core.node` (port 4400, untouched) sha256: `73b6318db5879772626b22833e24abcf8baeb307e64a1a27ed8bcb911f7efc11`. It is the old ABI and now fails loudly in any process that loads it through `research/corridor-longitudinal.mjs`. Expected; it is part of the hand-off.

## Step 4 results (targeted, thermal-run 12 82)

| Files | JS mode (`JUNCTION_NATIVE_CORE` unset) | Native mode (`$NB`) |
|---|---|---|
| `corridor-g27-overrun`, `corridor-native-core`, `corridor-g27-rest-snap`, `corridor-g27-invariants` | 60 tests, 35 pass, 0 fail, 23 skipped (native-only), 2 todo (the registered Task 7 todos) | 64 tests, 62 pass, 0 fail, 0 skipped, 2 todo |
| `corridor-merge-guard`, `corridor-path-conflicts`, `corridor-single-lane`, `corridor-queue-discharge` (batch regression) | 77 tests, 73 pass, 0 fail, 4 skipped | 77 tests, 77 pass, 0 fail |

## Open for 7B and later

- The mode 1 batch path is covered by one direct batch test (`Mode`, `ContactRoom`, flags against the reference kernel); the world does not pass mode 1 until 7B.
- A world-level 0.5 m follower gap cannot be set up through admission; the C3 case is run at kernel level in mode 1 (0.5 m gap, 600 ticks, JS equals C++), plus a world scene (headway = dt = 0.1 s, a faster follower catching a slower leader) with equal JS and C++ frames.

## 7A review minors (folded into 7B)

1. `canStopBefore` tolerance now defaults to 0 and throws on a non-finite value; tests added.
2. A non-0/1 Mode is rejected before any cast: in the single-vehicle binding (`values[16]` checked, then cast) and in the batch (the packet validator rejects a Mode outside {0, 1}, a NaN ContactRoom or a negative or non-finite AheadReserve; `advance_centered_batch` also throws on a bad Mode). JS `advanceLongitudinalVehicle` throws on a mode other than 0 or 1.
3. The mode-1 rest roll (rules 1b-M, 1b-R, 1b-S) is kept: a **stated extension of the plan's mode 1 text**. It applies when the planned step fits `room`, it is within capability by construction, and an overrun takes the floor speed instead. Parity tests (reference equals C++) cover the roll, `restHeld` and a NaN contact room (never an overrun, reported as a gap intrusion).
4. The world-level "0 overruns" test now runs through mode 1 ("off" runs the kernel in mode 1 in 7B; the scene asserts no `safety_brake`).

## 7B. Typed overruns, episodes, contact rooms

### Event names and census aliases

The plan's names win; census names are aliases. `stalled_vehicle_overrun` (census `disabled_vehicle_overrun`), `boundary_overrun` (census `boundary_queue_overrun`). Every other type is H1's `<reason>_overrun` or the plan's rule names: `queue_overrun`, `road_incident_overrun`, `pedestrian_overrun`, `object_overrun`, `roadside_stop_overrun`, `closure_overrun`, `rail_overrun` (row 1.10), `red_overrun` (1.13, 1.14), `stop_sign_overrun` (1.20) and the rest as in `OVERRUN_CLASSES`. Two table 1 reasons that the world cannot tell apart by string get an extra key: `incidentGate:closure` (1.7b, physical) beside `closedGate:closure` (1.7a, rule), and `canReceiveBody:downstream_queue` (1.33, physical) beside `canReceive:downstream_queue` (1.30 to 1.32, rule).

### OVERRUN_CLASSES (`research/corridor-overrun.mjs`): 45 keys, 38 event types, 15 physical and 30 rule

| Rows | Keys |
| --- | --- |
| 1.1 to 1.6 (body ahead, `leaderWaitReason`) | `queue`, `road_incident`, `pedestrian_crossing`, `road_object`, `disabled_vehicle`, `roadside_stop` (6, all physical) |
| 1.7 to 1.33 (gates) | `closedGate:` closure, pedestrian_crossing, turn_restriction, rail_crossing (physical), rail_pre_signal, emergency_yield, signal, waiting_area_stop; `incidentGate:closure` (physical); `signalSetbackGate:signal`; `gateAhead:` waiting_area_full, single_lane_control, conflict, waiting_area_blocked (physical); `singleLaneSetbackGate:` single_lane_yield, single_lane_control; `requiredStopReason:` stop_sign, junction_stop, right_turn_on_red_stop, all_way_stop; `unsignalizedGate:` junction_alternation, yield; `priorityYieldGate:yield`; `canReceive:downstream_queue`; `canReceiveBody:downstream_queue` (physical) (25) |
| 1.34 to 1.47 (room variables, waiting plan) | `room:` parking_gate (physical), filter_merge, boundary_queue (physical), merge_yield, merge_queue, lane_change_target (physical), path_conflict, required_lane_change, vehicle_failure, transit_stop, motorcycle_seam_clearance (physical), emergency_passage_clearance (physical); `waitingPlan:` waiting_area_stop, waiting_area_next_green (14) |

Rows 1.48 (exit-line gates inherit the gate keys) and 1.49 to 1.59 (native flags, same rows) need no key of their own. `counts_as_collision` is `physical || onset === "exogenous"` (U8).

### Contact room per operand (R22)

The kernel (mode 1) takes one `contactRoom`: the minimum over the operands below, each measured to the thing itself with the standstill gap not subtracted. The first operand to reach the minimum names the overrun, in this order (JS and C++ the same).

| Operand | Contact room | JS | C++ batch |
| --- | --- | --- | --- |
| body ahead (leader) | `max(0, raw rear distance + max(0, vL - bL*dt)*dt)`; the leader's `braking_mps2` is the catalogue value without grip (1b-Z); a leader without published braking has 0 travel | `nearest.raw` set by `roomAhead` (JS and native road clearance) | `unclamped + gap + travel` (`RoadRouteNearest.unclamped`) |
| gate (static or dynamic) | the gate's gap to its line or entry (rule rows) | `gate.gap`, source by reason (`GATE_SOURCE`) | `gate_gap` (static from JS, dynamic from `can_receive` and conflicts), winner index = the open gate |
| parking, filter | `parkingGap`, `filterGap` | JS only | n/a (not batched) |
| boundary | `boundaryGap` | yes | `boundary_room` |
| merge yield, merge queue, path | `mergeEntryGap`, `mergeGap`, `pathGap` | yes | `merge_entry_room`, `merge_room`, `path_room` (winner index = region key, mapped to its id in JS) |
| lane-change target, required transfer, failure, transit, seam or passage clearance, waiting plan | the term itself | JS only | `failure_room` for failure; the others are not batched |

Native result row: stride 12 to 15, adding `contactRoom`, the winning ContactTerm code (0 caller, 1 body, 2 gate, 3 boundary, 4 path, 5 merge queue, 6 merge yield, 7 failure) and its index. The JS consumer never infers the operand from the hold flags.

Not modelled as a contact in 7B (no line of their own; the body is the route's leader, so its rear is the contact): `waiting_area_blocked` and the body case of `downstream_queue` (1.33). They are 7C rows (1b-Y).

### Decisions on consumers of the mode-1 results (7A review item 5)

`safetyBrake` is false in mode 1. Where a consumer read it to mean "the plan exceeds the room", it reads the disjunction `overrun || gapIntrusion` (the mechanical translation; no new rule):

| Consumer | Reads | Why |
| --- | --- | --- |
| `zipper_pace` event (JS `advance`, C++ `ZipperPace`) | `overrun \|\| gapIntrusion` (suppressed) | legacy reports pacing only for a step whose planned travel fits the room |
| `start_held` (C++) and `asksStartResponse` (JS) | `nextSpeed > tol` (the speed it will have) and, for the planned-speed clause, `!(overrun \|\| gapIntrusion)` | the second clause was `!safety_brake`; the first clause already uses mode 1's own next speed |
| `recordCannotStop` (both paths) | `safetyBrake` (mode 0), else `overrun` then `gapIntrusion` | legacy `recordSafetyBrake` is untouched |
| position update, `wait`, hooks | neither flag | the kernel's `nextSpeed` and `nextPosition` |

One behaviour difference is visible and is not covered by the plan or census: a stationary vehicle whose planned step passes a room of about 0 behind a *moving* leader now asks the start response on its planned speed (legacy clamped it to `room/dt`, about 0). It is reported for the controller.

### Onset (7B)

`overrunEpisodes().beginTick` marks an agent with no previous tick as fresh. At its first tick, if it cannot stop before its nearest contact (`canStopBefore(contactRoom, speed, capability, dt, 0, tolerance)` false), that operand is marked infeasible, and an overrun of it is `"exogenous"` however many ticks later (restore, flow import and admission at speed: census table 4, trivial case). Every other overrun is `"model"` in 7B. A constraint that appears under an existing agent (a closure or a signal turning red, an injected object) is `"model"` here and is 7C's (registered todo).

### INTERIM clamp (removed in 7C)

A vehicle held by a merge or path-conflict constraint (`mergeGap`, `mergeEntryGap`, `pathGap` finite; C++ `merge_room`, `merge_entry_room`, `path_room` finite) keeps the legacy mode 0 and its `safety_brake` in "off". Without the clamp the vehicle crosses the line into a conflicting reservation, and the merge guard (`corridor-merge-guard.mjs:468`) and the C++ reservations still throw; 12 tests in `corridor-merge-guard` and `corridor-path-conflicts` threw before this guard. 7C (U9) removes the guard together with the throws.

### Hook (R27)

`observeInvariant` passes `plannedSpeed`, `contactRoom` and `overrun` (check c), the position `limit` the step held, and `openEpisode` from the episode tracker; the two registered Task 7 todos are real tests (the 1000-draw kernel test in both backends, and a boundary freeze in a real scene).

### T2 movers seen (targeted files only)

| File | Test | Treatment |
| --- | --- | --- |
| `corridor-native-core.test.mjs` | wet-grip and fog limits with a newly obstructed lane | original under `"pre-g27"`; `(g27-1b)` twin: no `safety_brake`, a `gap_intrusion` (`road_object`), no overrun |
| same | conserve receiving slots across shared, independent and unassigned outlets | twin: two `boundary_overrun` (exogenous, physical, collisions), model count 0, exogenous count 2 |
| same | retain closure braking when signal-controlled vehicles share the same step | twin: `closure_overrun` (`closedGate:closure`) and `red_overrun` (`closedGate:signal`), then the `signal_pass` at the overrun tick instead of the green |
| `corridor-merge-guard.test.mjs` | ordinary rear spacing applies when two vehicles share a merge approach | infeasible restore (10 m/s, 10.1 m behind a stopped leader needing 12.5 m); twin: one `queue_overrun` (exogenous, collision) |
| same | a closure detour cannot invalidate approach ownership under a committed follower | twin: one `closure_overrun` (closedGate, rule, exogenous) |
| `corridor-queue-discharge.test.mjs` | a moving outlet leader keeps its storage credit as its rear clears the junction | not on the plan's list (census-added): twin: the baseline's `downstream_queue` event is a `downstream_queue_overrun` (rule, model, no collision) |
| `corridor-merge-guard.test.mjs:87` (committed arrival) | not a mover while the INTERIM clamp holds; its twin is a 7C todo with U9 |

No model-onset physical overrun appeared in any targeted scene (T3 count 0).

### Todos registered (44)

`OVERRUN_CLASSES` has a world case for 4 keys (`leaderWaitReason:queue`, `closedGate:closure`, `closedGate:signal`, `room:boundary_queue`); every key has the kernel and tracker test. World todos for the other 41:

- 7C (11): `room:merge_yield`, `room:merge_queue`, `room:path_conflict` (U9); `leaderWaitReason:pedestrian_crossing`, `:road_object`, `:disabled_vehicle`, `:roadside_stop`, `incidentGate:closure`, `gateAhead:waiting_area_blocked`, `canReceiveBody:downstream_queue`, `room:lane_change_target` (bodies, 1b-Y, 1b-AC).
- 7D (3): `leaderWaitReason:road_incident` (C-58 exposure, 1b-AA), `waitingPlan:waiting_area_stop`, `waitingPlan:waiting_area_next_green` (waiting transfer).
- 27: "set-up not built in 7B": classes whose operand goes through the same JS and C++ code as the built cases and whose gate reason is checked to map to a key, but whose world fixture (a rail crossing, a stop control, a single-lane section, a yield rule, a parking facility, and so on) was not built.
- 3 named todos: a signal turning red inside the capability distance has an exogenous onset (7C); the merge and path overrun tests (7C).

### 7B native build

`make -C $NB -j1` under thermal-run (no cmake change). `$NB/junction_core.node` sha256 `6e6b0be4cbc870d140abb93f2796332969d817f6b38cdb5370078b9c9633cbe9`. The `.junction-env` binary (port 4400) is untouched.

## 7B2. Per-class infeasible world cases

World cases now exist for 17 of the 45 classes (4 from 7B, 13 new); the other 28 are todos (7C 11, 7D 3, unreached in a real scene 14). The todo count of 7B (44) falls to 31 (28 classes plus the 3 named todos). Every case runs in "off" and in "pre-g27", JS equals C++ (the JavaScript core in a child process against the loaded core), and it asserts: the typed event (source, reason, physical flag, onset, collision flag); one event per agent and episode; no `safety_brake` in "off"; speed falling by exactly `min(v, capability*dt)` per tick and position advancing by `speed*dt` from the event tick (the end of the world holds the position, 1.36); zero model-onset physical overruns; and, under "pre-g27", `safety_brake` with the legacy teleport (more than `capability*dt` removed in one tick).

Mechanisms (R35): `oracleEntry` admission at speed (admission `field-replay-oracle-v1`, `diagnostic_only`) unless stated; an infeasible first tick is exogenous.

| Class | Scene | Mechanism | Onset |
| --- | --- | --- | --- |
| `leaderWaitReason:queue` | restored road behind a closed lane | restore at 10 m/s, 9 m behind a stopped leader | exogenous |
| `closedGate:closure` | same | restore 0.3 m before a scheduled closure | exogenous |
| `closedGate:signal` | disabled-vehicle demo plus a signal | admission, the green turns red the next tick | model (7C: exogenous) |
| `signalSetbackGate:signal` | same with `signal_stop_setback_m` 3 | same, 1.5 m before the setback line | model (7C: exogenous) |
| `room:boundary_queue` | disabled-vehicle demo | admission within 0.05 m of the world end, no receiving slot | exogenous |
| `requiredStopReason:stop_sign` | stop-compliance demo | oracle admission 8 m/s, 2 m before the line | exogenous |
| `requiredStopReason:junction_stop` | junction-congestion demo | oracle 6 m/s, 4.8 m before the line | exogenous |
| `requiredStopReason:right_turn_on_red_stop` | right-turn-on-red demo | oracle 6 m/s, 4 m before the line | exogenous |
| `closedGate:rail_crossing` | level crossing, warning at tick 3 | oracle at tick 10, 1 m before | exogenous |
| `closedGate:rail_pre_signal` | rail entry-hold demo | oracle 4 m/s, 0.5 m before | exogenous |
| `singleLaneSetbackGate:single_lane_yield` | narrow-road demo (uncontrolled) | oracle 6 m/s, 4 m before the yield line | exogenous |
| `singleLaneSetbackGate:single_lane_control` | same, `portable_signal`, setback 9 | oracle | exogenous |
| `gateAhead:single_lane_control` | same, setback 0 | oracle 9 m/s | exogenous |
| `priorityYieldGate:yield` | permissive-green demo | oracle 6 m/s, minor road | exogenous |
| `gateAhead:conflict` | same | oracle 6 m/s, priority road | exogenous |
| `room:transit_stop` | arterial transit demo | oracle bus 6 m/s, 4 m before the station stop | exogenous |
| `canReceive:downstream_queue` | queue-discharge scene | no set-up: the storage closes ahead of queued cars | model (table 4: other cars fill the lane); rule class, no collision |

Source tags: the setback and yield gates now name their function in the gate object (`singleLaneSetbackGate`, `signalSetbackGate`, `unsignalizedGate`, `priorityYieldGate`), so the keys that share a reason string with another function are told apart. The tag is a plain property on the gate and changes no result.

### Finding

An overrun of a right-turn-on-red line crossed it without a full stop, and `reserveCrossings` read `agent.stopState.fullStopTick` of an undefined state (a TypeError in "off"; the clamp made it unreachable before). The `signal_pass` event now omits `full_stop_tick` when there is no stop state (`corridor-world.mjs`, `reserveCrossings`). This is a handover of row 1.22 that the census listed as `signal_pass`; no new behaviour. Reported for the controller.

### Unreached classes (14)

Each was tried in a real scene or has no fixture; none is faked. Reasons are in the todo text: `closedGate:pedestrian_crossing` (red-pedestrian scene, no walker in the band while a car is inside its distance), `closedGate:turn_restriction` (needs a turn calendar), `closedGate:emergency_yield` (needs an emergency responder), `closedGate:waiting_area_stop` and `gateAhead:waiting_area_full` (the queued motorcycle is the nearer contact), `requiredStopReason:all_way_stop` (binds only after a completed stop), `unsignalizedGate:junction_alternation` and `unsignalizedGate:yield` (junction scenes tried), `room:parking_gate`, `room:motorcycle_seam_clearance`, `room:emergency_passage_clearance` (scenes not set up), `room:filter_merge`, `room:required_lane_change`, `room:vehicle_failure` (sweeps of the filtering, freeway-exit and shoulder-refuge scenes). The plan may need a ruling on whether these 14 must have a case or may stay documented.

## 7C. U9, U8 onset, contact to incident (Rulings 1b-Y, 1b-AB to 1b-AE), C7-1 to C7-5

HEAD before 7C: eb4f47f. Questions Q1 and Q3 were ruled by the controller after Codex review (no sign-off needed); Q2 (two vehicles overrunning one region in the same tick) is waiting for the user.

### C7-2: the `cause` of `queue_overrun`

The plan's `queue_overrun` field `cause` (plan :897) is undefined anywhere. It is expressed by the fields the event already has: `source` and `reason` (the binding term, for example `leaderWaitReason` and `queue`, or `canReceiveBody` and `downstream_queue`) and `other_id` (the body ahead). There is no separate `cause` field. Merging rows 1.1, 1.29 and 1.33 into one count, or changing the locked acceptance output, would need sign-off and was not done.

### U9 (Step 3e): merge and path reservations, JS and C++

- The 7B INTERIM (merge and path holds keep the mode 0 clamp and `safety_brake` in "off") is removed in JS and in C++; both run mode 1.
- `reserve` (merge guard and path conflicts, `off` argument) and the C++ reservation loops: legacy still throws on a conflict. In "off": a vehicle that was already inside the region at the start of the tick (`oldFront` past the start; the path centre past the start) and the tick-start rebuild tolerate a co-occupant; a vehicle whose step overran (kernel `overrun`) takes the reservation (`merge_overrun` or `path_overrun`, one event per episode, instance = the region id in JS and C++); any other conflict still throws.
- A front already past a region's start has no line ahead: `roomAhead`, `entryGap` and the path `room`, and the C++ `merge_room` and `path_room`, skip it. A vehicle inside a region is its owner in every state the legacy model reaches, so this changes nothing there.
- C++ returns the handovers in the result row (stride 15 to 17: a merge mask and a path mask over the job's region rows); JS decodes them and throws if its own handover list differs.
- Contact operand ties name the same operand in JS and C++ (path, merge queue, merge yield).
- Tick-start rebuild and the restore of two vehicles in one merge region are unchanged: restore still throws (`corridor-merge-guard.test.mjs` "a checkpoint cannot restore simultaneous physical owners"), because only a footprint overlap of two identifiable vehicles becomes a contact.

### Q1: the step-start merge yield (T3 saturated merge)

Without the clamp the saturated merge (`corridor-merge-guard.test.mjs` :565) had model-onset `merge_overrun`s from tick 29 and a model-onset physical `queue_overrun` at tick 48 (feeder-0 against main-0, 9.2 m/s). The existing yield was decided too late: an owner on the other approach appeared in the same step in which the rival arrived at the line. `mergeGuard.yieldCaps` (JS, "off" only) decides it at the start of the step: among the vehicles that can reach the same unowned region, the nominated entry, else the nearer, else the earlier agent keeps the line; every rival that the existing rules (`roomAhead`, `entryGap`) would hold is limited to `stationarySafeSpeed` to that line while `canStopBefore` (capability braking, tau 0) still holds. JS and C++ read the same cap as an upper bound on the free speed (`Math.max(speed - braking * dt, cap)`). No cross-approach reservation was added. Result: :565 passes unchanged for approach-following and predictive zipper, zero model-onset merge_overrun and zero physical collisions.

### U8 onset (census table 4, N3)

7B's rule (an agent that cannot stop at its first tick is exogenous) is replaced. An overrun is exogenous only when table 4 names the input and either the agent has no previous tick (restore, flow import, admission, boundary arrival: any operand it cannot stop for on its first tick, and any reservation it takes on that tick) or the constraint instance did not exist on the previous tick: a scheduled or incident closure that begins (4.1, 4.2), a body injected through physics or the roadside stops (4.3, 4.6), a receiving slot that drops to 0 (4.4), a corridor body that has just been admitted or imported (4.7, 4.9). Another movement filling the receiving lane, a lane changer cutting in (a body that was already driving) and a signal turning red under an existing car are model: no row of table 4. A red that appears under a car that existed on the previous tick: exactly one `red_overrun`, `onset: "model"`, `physical: false`, `counts_as_collision: false`. A takeover of a reservation by the same infeasible state inherits an exogenous onset (R36). `collisionCounts(events, footprintPairs)` splits the count by onset.

### Contact to incident (1b-Y, 1b-AB, 1b-AC, 1b-AD, 1b-AE)

- `research/corridor-contact-incidents.mjs`. A predicted overrun only records the event. A contact is the follower's front passing the leader's rear at the end of the tick, measured in the follower's route coordinate (the leader's rear point mapped onto the lane it lies on); the poses are the same in both backends. Candidates are the pairs whose physical overrun operand is a corridor vehicle.
- On contact the follower stops at the leader's rear with no overlap (speed 0, `applied_actions` patched). One road incident per new pair: kind `obstruction`, effect `closed`, `lane_ranges` the union of the two bodies on each occupied lane (positive length, one per lane, lane id order), through `prepareRoadIncidents`. The event `vehicle_contact` keeps the exact contact point (the follower's front centre). Adjacent lanes stay open; a partial range closes no lane.
- `incident_id` = `contact:<scenario_id>:<unordered pair>@<first contact tick>`, no random draw. Several contacts in one tick are resolved in the stable pair-key order.
- 1b-AE adapter: `CorridorWorld.contactIncidents()` keeps `incident_id`, both vehicle ids, the first tick, the contact point and the ranges (the dedup keys); it sets no service time. The rescue and tow controller of the towing demo takes both vehicles over (`physics.disabled`), attaches a tow truck, moves them off the road and clears them with `physics.cleared` plus `cleared_road_incidents`; the vehicle ids and the incident id are different id spaces and the record goes when the incident is cleared. Undispatched: the incident stays and both cars are held (C-58).
- Restore or import in "off": two overlapping footprints become an exogenous contact and an incident (event `vehicle_contact` with `source: "restore"` published with the first step); format, id and range validation stay; legacy still throws.
- Exact checkpoints (1b-AD) carry `road_incidents`, `contact_incidents`, `overrun_episodes` (the agents with a previous tick, open episodes, infeasible marks), `onset_facts`, `pending_contact_events` and each agent's `road_incident_ids`. A checkpoint without them restores as empty. Limitation: `supportsMigration` excludes boundary scenes and only boundary scenes accept physics inputs (`cleared_road_incidents`), so an exact checkpoint cannot be taken in a scene where the incident can be cleared; "after clear" is the dispatched flow of the adapter test.

### 7C T2 movers (twins: the original under "pre-g27", the "(g27-1b)" twin under "off")

| File | Test | Treatment |
| --- | --- | --- |
| `corridor-merge-guard.test.mjs` | a free merge keeps an already committed arrival (named :87) | twin: one exogenous `merge_overrun` (queue) of the committed car, no safety_brake |
| same | an approach-following braking envelope slows an uncommitted approach | twin: the baseline challenger no longer speeds up toward a line it may have to stop at (Q1 cap) |
| same | ordinary rear spacing (7B twin) | twin updated: the follower stops at the leader's rear (contact), wait reason `road_failure` |
| same | predictive zipper imminent claim; ready rival next turn | off twins are todos: two same-tick overrunners (Q2) |
| `corridor-path-conflicts.test.mjs` | conflicting routes with distinct exits; movement interval and approach lane; already occupied path | twins: one exogenous `path_overrun` of the yielder, one footprint pair, collisions 2 (pseudo-pair and body pair, R36) or the single overrun |
| same | an approach without room; a follower without clearance | off twins are todos (Q2: both overrun, order dependent) |
| `corridor-road-incidents.test.mjs` | failure holds a vehicle already on its lane | not on any list (a 7B leftover, failing at eb4f47f): twin, the approach car overruns the incident closure (exogenous) and is exposed (C-58) one tick later |

The 7B world todos `room:merge_queue` and `room:path_conflict` are now world cases; `room:merge_yield` stays a todo (every fixture that makes the entry denial the binding term has two overrunners).

## 7C continuation A (branch g27-1b-7cA): order independence (A, E) and the bare junction (1b-AM)

### A: the loser's hold is against the step-start winner (1b-AF, 1b-AG)

- `compileMergeGuard.planRanks` now also keeps, per region, the rank-0 contender of the step-start ranking (`startWinners`: id and approach source). `roomAhead` takes `owners.get(target)` if there is an in-step owner, else the step-start winner for a vehicle whose rank is finite and above 0 (`heldBy`). Occupancy is still registered only on actual entry (`reserve` is unchanged). A vehicle outside the step-start ranking (it cannot reach the line this tick) and the winner itself are not held.
- C++ (`longitudinal.cpp`, `merge_conflicts`): the merge state gains `MergeStartWinner` and `StartWinnerSource` (`centered_merge_state_stride` 5 to 7, packed by `corridor-native-occupancy.mjs` from `mergeGuard.startWinnerOf`); with no owner a vehicle ranked behind the winner is held as by an owner of rank 0, the same conditions as the JS `heldBy`. The `merge_room` and `merge_key` it yields are the operand of the overrun record.
- The reason is named by the existing tie order, `merge_queue` (owner) before `merge_yield` (entry denial): a vehicle that the planner also denied is now `merge_queue` in both input orders (before, `merge_yield` when it was processed first, `merge_queue` when after).
- Not changed: the path guard. Its hold already reads the step-start `entries.preferred` and the same ranking; `pathForward/Reversed` and `ownerForward/Reversed` are equal in every field of every tick (now compared in full).

### T2 movers (A)

| File | Test | Treatment |
| --- | --- | --- |
| `corridor-merge-guard.test.mjs` | only one approach crosses its hold line in a tick (g27-1b) | the loser's wait reason is exactly `merge_queue` in both input orders and both backends (it asserted null for one order, a diagnostic placeholder) |
| same | predictive zipper gives the imminent claim to the same vehicle in either update order (g27-1b) | the overrun of a-main is `room`/`merge_queue` in both orders (the twin pinned `merge_yield` for the order in which a-main was processed first) |
| same | predictive zipper can give a ready rival the next turn (g27-1b) | overrun tuple carries source and reason (`room`, `merge_queue`) |
| same | the two todo tests | the 1b-AG no-nomination tie is now a real test: 25 ticks, every field of every frame (observation, applied actions, events), both orders; pre-g27 keeps its original comparison (its reason still follows the processing order) |
| `corridor-g27-overrun.test.mjs` | 1b-AF one reservation owner; 1b-AG no-nomination tie | `orderFreeTrace` compares every traced field of every tick (lane, s, v, wait, contact, the whole filtered event list); the merge pair is no longer cut to tick 0; the tie runs 12 ticks (the todo is a real test) and JS equals C++ |

### 1b-AM: the bare junction

`research/corridor-bare-junction.mjs`, "off" only, JS-side (so JS equals C++ by construction: C++ takes the cap as an upper bound on the free speed). A seam into a lane that no merge zone covers and that carries no movement, fed by two or more approach lanes, is a bare junction. Contenders are the vehicles whose next seam is within their braking reach (the reach of the Q1 yield caps). The winner is the earliest request tick, then the lower id (`compareRequestOrder`, the 1b-AG comparator). Every contender of another approach brakes early: while `canStopBefore` (capability, tau 0) its free speed is capped at `stationarySafeSpeed` to the seam, merged by the minimum into `motion.mergeYieldCaps`. A vehicle that can no longer stop gets no cap. The later vehicle is processed right after its winner (`winnersFirst`, stable): the winner then writes its sweep into the shared exit first and the later vehicle follows it as an established leader whichever order the vehicles were listed in. Once the winner is across the seam the contest ends and the ordinary following continues.

- `research/corridor-world.test.mjs:274` ("serializes two approaches to a merge") passes with its ORIGINAL assertions in off, in JS and C++ (before: a model `queue_overrun` at tick 37 and a `vehicle_contact` at tick 42). pre-g27 is unchanged.
- New twin `ruling 1b-AM: a bare junction ...`: both arrival orders give the same frames (events and agents order normalised), south (the lower id) enters first, west brakes within its capability for at least 5 ticks, no safety_brake, contact, queue_overrun or incident, exit spacing at least 4.5 m, a SHA-256 of the frames pins JS equal to C++.
- Residual: `gap_intrusion` (a diagnostic, no clamp) is recorded for west for the ticks it follows south in the exit (the standstill gap to a leader that is pulling away at 9 to 10 m/s). No overlap and no contact. West slows to 3.6 m/s at its slowest (tick 37) and never stops: the cap lifts when south is across the seam.

## 7C continuation B (implementer B, branch g27-1b-7cB): 1b-AL, waiting-area connectors, and what stopped

### 1b-AL walker gap acceptance ("off" only)
- `research/corridor-crossings.mjs` `gapLimit`, called from `advanceColumn` after `bandLimit`; `research/corridor-world.mjs` `walkerGapAccepted`, passed to `walkers.step` as `gapAccepts`.
- A walker that is not a runner (a runner is a walker that started on a red signal, `walker.runner`, the same walkers `redRunnerIds` names before their conflict entry) and that FIRST tries to enter a conflict band, whose movement no vehicle has reserved, waits at the band edge (position band.start less half a body) if any approaching vehicle of that movement cannot stop before the band. The band is a standing walker body at the band's middle projected on the vehicle's route (the 1b-AI projection, `projectObject`, so JS and C++ share it); the vehicle's distance is the step-start front to that footprint (`roomAhead` raw); the test is `canStopBefore(distance, speed, capabilityOf(agent, grip), dt, 0, TOLERANCE)`. A walker that starts inside a band is judged at its start. A walker already in the band is not judged again.
- A walker already in the band keeps walking when a vehicle that overran its line holds the movement (P-Q4 co-occupancy): the previous "hold" made the walker wait for a car that waited for it (driver-visibility: 400 frames, completed 1 of 4). The vehicle yields through the 1b-AI body.
- Fixtures: the 1b-AI/1b-AK tests of `corridor-g27-pedestrian.test.mjs` now use a runner (`runner: true` in the case fixture: a walk signal on red and `red_entry_until_tick`), because a non-runner walker no longer reaches an infeasible stop; the same events and numbers as before. New test 1b-AL (waits at y -1.25 under start 20, enters under start 5, JS equals C++).

### 7C continuation B T2 movers (originals pinned "pre-g27", "(g27-1b)" twins under "off")
| File | Test | Treatment |
| --- | --- | --- |
| `traffic-crossing-approach.test.mjs` | walking preview (:62) | twin: the unslowed car passes before the waiting walker enters (first slowdown -1), the preview still slows it at tick 13; no overlap |
| same | late preview (:71) | twin: mode 1 emits no safety_brake, so `normal.brakes` is empty; no overlap, 3 completions in both runs |
| same | matrix (:81) | passes unchanged: zero swept overlap in all 360 combinations (the walker waits) |
| `driver-visibility.test.mjs` | closed-loop cases (:41), radar echo (:62) | twin: the car brakes at capability, crosses the line and rolls on; in the fog it sees the runner at tick 222 (forward radar case 226), radar scans {unsampled 14, empty 2, echo 12} and blind {14, 13, 1}; zero overlap, 4 completions |
| `corridor-driver-response.test.mjs` | attention gap (:42) | twin: the car brakes from the runner's conflict entry (tick 209) before the cue response, the 1.8 line overrun is recorded, the runner has crossed before the car arrives so `wait_reason pedestrian_crossing` never appears |
| `result-json-exports.test.mjs` :49, `port/suite/suite.test.mjs` :255 | | pass unchanged (seeds 13 and 18 of pedestrian/early-red no longer throw) |

The demos take an optional `behaviourLegacy` (`compareDriverVisibility`, `compareRadarWarning`, `runPedestrianZebra`) so a test can pin a mode; with no argument they follow the switch as before.

### Waiting-area connector exclusion from step start ("off", `research/corridor-waiting-areas.mjs` `waitingExitHolds`)
The close connectors already conflict (`permitted.get(exit).conflicts`, compiled by `protect`); the conflict was read only when a rider's front reached the exit line (zero search distance), where the second rider could no longer stop (`conflict_overrun` at tick 128 of corridor-waiting-area.test.mjs :332, both `box_release` the same tick). A waiting rider now stays in its slot (gate reason `conflict`, gap 0) while a rider whose exit connector conflicts with its own is in `exit_approach` or `leaving`, or is also leaving this step and ranks ahead by the 1b-AG comparator (earliest request tick, then lower id; no processing order). Distant connectors have no conflict and still release together. :332 passes with its original assertions.

### Resolved after the rulings 1b-AN, 1b-AO (continuation B, second round)
- 1b-AN shoulder re-entry (`corridor-world.mjs` `predictedYieldBlocker`, called from `priorityYieldGate`; `clearEta` added to each priority approach at step start): in "off" the yielder decides from the whole encounter. With its own earliest arrival at the entry line it yields when the priority vehicle enters less than the rule's gap after that and has not cleared the conflict zone by then (entry ETA plus movement length and vehicle length at its pace); it also keeps yielding (label `yield`) while a priority vehicle is inside the conflict zone and the compiled movement clearance is not yet passed. The 120 m search range is the rule's own lookahead. It acts from the gate horizon on, which covers the capability stopping distance, so the car brakes before the next step could cost it the ability to stop. Both gate paths pass `front` (the single-vehicle `gateAhead` and the C++ batch's `centeredGates`), so JS and C++ agree. Results: shoulder-reentry :6/:30 and physics-return :106/:134 pass with their ORIGINAL assertions (JS, C++, pre-g27 unchanged); no overrun in any of the seven variants; open and repaired-open and physical-open never stop.
- 1b-AO: `waitingExitHolds` candidates are only riders eligible under the shared plan conditions (`waitsForNextGreen`, the exit gate); new test: close connectors release in the same order and with identical events, wait reasons and poses when the arrival input order is swapped.
- Roundabout :17: the onset stays model. The fixture (`corridor-roundabout-crossing.mjs`) now starts the cycle approach 20 m upstream and admits bike-1 at tick 50 moving at 4 m/s (bike-2's entry front moves with the lane end); `crossing-priority` `circulating-1` yields to `bike-1` at tick 109 with no overrun, before bike-1 enters the zone at tick 118. All original assertions pass unchanged in JS, C++ and pre-g27.


## 7C continuation C1 (branch g27-1b-7cC1): the bare seam under 1b-AP, 1b-AQ, 1b-AR, the admission line, and what stopped

### Bare seam (`research/corridor-bare-junction.mjs`, "off" only; JS plan, so JS equals C++: both read the caps as an upper bound on the free speed)
- 1b-AP: from the step-start snapshot every contender of the seam is asked `canStopBefore` (capability, tau 0). Exactly one that cannot stop goes first and every stoppable contender, the comparator winner included, is capped at `stationarySafeSpeed`; several that cannot stop: the 1b-AG comparator (earliest request tick, then lower id) picks one priority. Contenders of the priority vehicle's approach follow their leader. An unstoppable contender gets no cap (it overruns or touches and is recorded).
- 1b-AP amended 2026-12-03 (user decision, option B, "judge by clearance"; the original text above is kept for the record). It applies at bare seams outside U1's shared-strip scope (U1, 2026-12-03, "order decides": on a shared travel strip the longitudinal order decides). The user's text:
  1. Whether a body can stop, and so whether it must yield, is judged against the OTHER body's swept-clearance line, not the 1-D seam line.
  2. Release only the side that is verified to pass safely: its path stays clear of the other body's swept body, including corner poses, until both have cleared.
  3. A body that would hit brakes at capability.
  4. If neither order is safe, both brake at capability.
  5. If both orders are feasible, use 1b-AG (first come first served, then id).
  6. Keep 1b-AQ's occupancy protection as it is.

  Implementation (`bareJunctionPlan`, branch g27-1b-fork-f2-ccd1): an approach is verified when every free contender of the other approaches, against each free contender of that approach, either can stop (capability, tau 0) before its clearance line (the larger of the swept clearance from the other body's current position and the clearance from that approach's whole corridor), or passes clear in time: braking at capability while the other body runs free, the two bodies never overlap at the same instant (each step end and every 0.25 m of travel between) until the other body's rear is a standstill gap past the seam, and the yielder ends in the exit (an occupant, which 1b-AQ protects), cleared, or stopped clear of that corridor. Stopped short of the corridor counts only when no other body of that approach is still to come, since that body would run uncapped while the yielder is held by 1b-AQ. The comparator picks among the verified approaches; every yielder is capped (capability braking when its hold line is out of reach); if none is verified, every free contender is capped at 0 (capability braking). Evidence: the F2 round-4 angle sweep (23 to 90 degrees, car ahead stoppable, car behind unstoppable: one contact at every angle under the original rule, none under the amendment) and the #11 proof (no same-priority avoidance exists).
- 1b-AP amended, C1 supplement: 2026-12-03, user decision (a), "release one, others stationary". It covers rule 4's case, when neither order is verified:
  1. Slow bodies inside each other's clearance zones first brake at capability (rule 4, unchanged).
  2. Once every other free contender of the seam stands, exactly one body is released, and only one whose continuous swept path (corner poses included) from where it is
     to clearance (its rear a standstill gap past the seam, 1b-AQ's release point) never touches the current bodies of the others, which stand. Several such bodies: 1b-AG.
  3. 1b-AQ is kept. After the released body clears, the next decision re-verifies; its followers do not inherit the release (they stay held like any other contender).
  4. If no side has a safe path, the group is a stand-off: one `merge_standoff` event (`lane_id`: the exit lane, `agent_ids`: the free contenders, sorted) is recorded for
     the episode, and nothing moves.

  Implementation (`bareJunctionPlan`, branch g27-1b-fork-f2-ccd1, F2 round 7): in the "neither verified" branch every free contender is capped at 0 as before, except one
  released body: a free contender whose swept path to clearance clears every other contender (free or held) and occupant of the group where they are now, while every other
  free contender stands (speed within the tolerance). The rule is stateless: while the released body moves the others stand, so it alone stays eligible until it is an
  occupant. When every free contender stands and none is eligible, the plan returns the stand-off and the world emits `merge_standoff` when the episode begins (the world
  keeps the stand-offs in force at the last step, `#bareStandoffs`; exact checkpoint `bare_standoffs: [[exit lane, ids]]`, fork and FORK_FIELDS: merge state).
  Finding: at a two-approach bare seam with one contender per approach, two stationary bodies inside each other's zones are each inside the other's swept path to
  clearance (a zone is where the other's path from its current position reaches the stopped body), so neither has a safe path and the supplement yields a stand-off; a
  release needs a configuration where verification fails for another reason (a short stop rejected for a later body, or the static corridor). A search over 100 two-body
  and 392 three-body creeping restores found no release; the C1 two-creeper scene (b-w 1 m, a-s 0.5 m short) is a stand-off (test "1b-AP amended (C1): when both creep").
- 1b-AQ: a vehicle of another approach that is inside the exit is an occupant; it holds every contender of the other approaches until its rear is a standstill gap (`profile.gap` of the contender, the gap car-following keeps) past the seam. No new number. A held contender stops on the line car-following would give it: the gap before the occupant's rear, or before the seam while the priority vehicle has not entered (it falls back to the seam when the gap line is no longer reachable).
- Contender reach: two steps of travel, the capability stopping distance and the standstill gap (the gap is the new term: the hold line is a gap before the seam, so a contender joins while it can still stop there). Derived from the same terms as `canStopBefore`, no threshold added.
- R-3: `winnersFirst` and the persistent reorder of the agents are gone. The held vehicles follow the priority vehicle's step-start predicted sweep: `bareJunctionPlan` returns the priority vehicles, and the world writes each one's swept interval (the step-start rear to its front plus one step of free travel, limited by its own leader room) into the step occupancy before anything moves. Both backends read the same `occupied` rows (native or JS), so a held vehicle sees the same leader whichever vehicle is processed first.
- R-4: contenders (bare seam, and the merge guard's `planRanks` and `yieldCaps`) exclude a vehicle that cannot enter (road incident, closed exit, a failure with speed limit 0 or a stop point short of the seam) and does not occupy the exit; zero-speed vehicles that can start and approaching vehicles stay contenders.
- 1b-AR: a seam counts as bare when the movement carries no control: no signal group, stop, yield or priority rule, junction, rail crossing, single-lane group, all-way group, no path-conflict section, not a pedestrian-crossing movement (`Object.keys(permit)` is only `conflicts`, which only declares a geometric conflict). The freeway exit-queued scene (inner, middle, outer into `next` through movements with a path each and no rule) and the roundabout replay with its ring rule removed are such seams.
- R-2 naming: no code change. `merge_queue` for a vehicle held by the step-start winner or an occupant and `merge_yield` for a vehicle that only the entry planner denies are what the merge-guard twins (:155 to :176, :592) already assert.

### Results (JS, C++, pre-g27)
- `research/corridor-world.test.mjs`: all pass in the four modes (JS, native, legacy, legacy+native). The 1b-AM twin now has ZERO `gap_intrusion` (the ~10 ticks of 7A are gone: the hold line keeps the gap); its braking assertion is stated for the hold line (every drop within capability, at least 5 ticks at capability, the rest taper onto the line) and its frame SHA-256 is re-pinned (`25d37c46...`, the same in JS and C++).
- New in that file: the reviewer's four-car case C-1 (a-s, c-s2 south; b-w1, b-w2 west; restored at 10 m/s): all 24 input orders give identical frames, zero contact, zero model overrun, no body overlap in the exit, `0c6fa065...` in JS and C++; an unstoppable contender goes first over a stoppable comparator winner (both orders); R-4 failed vehicle short of a bare seam holds nobody (synchronous boundary, `vehicle_failures` with speed limit 0).
- `research/corridor-merge-guard.test.mjs`: R-4 control for the merge zone (the failed car stops at front 14.95 against the line at 15; the feeder car passes at speed; it passes without the exclusion too, because the planner nominates nobody for it: the exclusion is defensive) and an admission past the hold line of an owned zone (waits, does not throw; both modes). :565 unchanged.
- freeway 512 (`port/bench.test.mjs`), 556 and 557 (`port/metrics/l0.test.mjs`), parking 1464 (`corridor-parking.test.mjs`) and 2192 (`scenario-generator.test.mjs`): pass with the ORIGINAL assertions in JS, C++ and pre-g27. Freeway: the three lanes feed `next` through movements `inner-next`, `middle-next`, `outer-next` that no rule names, so they are bare seams under 1b-AR; no scene was changed.
- `site-scenario.test.mjs` place-oxford-the-plain, uncontrolled ring replay (1b-AR): the original assertion (both pass the join in the same tick) is pinned to pre-g27; the "(g27-1b)" twin (cars at 3 m/s from where each can still stop: at 6 m/s and 2.5 m neither can, so a model collision is unavoidable) asserts both complete, circulating enters first, no contact, incident or model overrun. The narrowing-node three-car part of that test is C2's and untouched; it passes in JS with this branch.

### Admission line (BUG 641/642)
`pathConflicts.room` no longer skips an admission request whose centre is past the region start (`info.admission`); the three admission callers pass `{ admission: true }` (and the merge guard's `roomAhead` keeps its line for an admission). amit-crosswalk-traffic 8/8 in JS, C++ and pre-g27; legacy unchanged (the skip only applies when the ranking is on).

### Stopped on: 2300 (queue routing window matrix), path-region overrun
The Q1 pattern for path regions (`pathConflicts.yieldCaps`: the step-start `room` decides the hold, capped at `stationarySafeSpeed` while `canStopBefore`) was built and measured, then reverted:
- it does not change 2300: the car that overruns (`early`, 12 m/s toward the convergence region at the capability brake) has no yield at step start for four ticks (t283 to t286 on the 0.05 step, red 6, departure 3): the planner's `blocked` flag for its approach clears when queue-1 leaves the exit and the preferred side is not yet set, so `room` is infinite and the existing rule accelerates it (9.76 to 10.12 m/s), after which the hold returns at a distance it can no longer stop in (needs 12.8 m, has 10.5 m). The cap is computed from the same decision and cannot see the lapse.
- it changes an unrelated original: corridor-path-conflicts.test.mjs "a receiving-space guard brakes for a blocked exit before an opposing vehicle arrives" ends with `queue` instead of `path_conflict` (the receiving-approach guard depends on the vehicle's distance and ETA).
- The lapse is the planner's own decision (blocked flag, preferred side by ETA) flipping while the vehicle is already on its last stopping distance; keeping the hold until it stops needs a hysteresis rule that no ruling signs. Reported to the controller, not applied.

### Continuation C2 (1b-AN scope, T2 twins, triage of the remaining 7cde3f2 gate failures)
- 1b-AN scope (user decision): `predictedYieldBlocker` runs only for a yield rule that carries the explicit `shoulder_reentry: true` flag (`corridor-yield.mjs` compiles it to `rule.shoulderReentry`; `corridor-shoulder-reentry.mjs` sets it). Both gate paths still share `priorityYieldGate`. Roundabout, right-turn-on-red and junction yields are back to the step-start behaviour. In the shoulder branch the yield is taken only while `canStopBefore(distance to the entry, speed, capability, dt, 0)` holds, checked at every step, so the last stoppable step is the latest one that can still choose to yield. A priority vehicle inside the conflict zone keeps the yield as before. New off test (shoulder-reentry, "merges ahead when the mainline car clears before it arrives..."): the mainline car admitted at tick 100 (clears first) gives no yield and the open merge tick 265; at 170 and 186 the car yields and merges behind; at 188 it merges ahead (the mainline car arrives 5 s later); no overlap in any. The "unable to stop at the decision" branch cannot be reached by this fixture (the recovering car leaves rest 90 m before the merge), so the direct `canStopBefore` check has no scene test.
- Roundabout :17 re-timed for the pre-AN gate: bike-1 is admitted at tick 50 from rest 17 m before the crossing (lane still starts 20 m upstream), so crossing-priority binds while circulating-1 can still stop; every assertion unchanged (JS, native, pre-g27).
- T2 twins (pre-g27 originals kept): corridor-migration restore overlap (off: one exogenous `vehicle_contact`, source `restore`, tick 13; duplicate and invalid footprint still throw); exploration-baseline default checkpoint (off hash f447fd71bc375b8b38133134dd7a5459df47a05f7d9dd2cfae6048533eb79295, only difference `onset_facts`, same in JS and native); corridor-stop-compliance all-way rolling (1b-AI: the walker body slows the rolling car before the line, the car rolls through at tick 279 at 1.196 m/s, no `stop_sign_roll_blocked`, no full stop); exploration checkpoint, ltm checkpoint and extension tests (off: the window move at 6000 is not deferred, and the move at 6920 imports a fast meso follower behind a leader at rest, one exogenous contact at tick 6935 closes chunk 7 and 8, 26 (fifo) or 30 (ltm) of 132 trips complete; the checkpoints still resume identical frames).
- BUG fix: `corridor-native-occupancy.mjs` passed a null owner label (a road-incident interval has `id: null`) to the native filtering call, which accepts strings only (native-only failures l0 "capping ego at 3 m/s" and suite "every v0 template varies").
- Fixture: site-scenario narrowing-node three-car case admits its cars further upstream (ring-left 10 m, ring-right 5 m, entry 6 m before the seam); assertions unchanged. The test still fails in the roundabout branch on the uncontrolled replay (rule question, below).
- merge-guard test: the native-batch scene pins `behaviour_legacy "off"` (I-5a) and the exact batch count is restored (`orders.length`: one batch per stepped world, review I-5b).
- Open (stop and report): 891 curved lane change blocked case (merge zone, the comparator winner is the farther car and the nearer loser is unstoppable, 1b-AP scope is bare seams only); 1506/1507/1513 and 2589 (the pedestrian impact scenarios cannot produce an impact in off: the car brakes for the walker body and an unstoppable admission is capped); 2279 uncontrolled ring replay.

### Fixer R (branch g27-1b-7cFR): rule C-EX1, speed cap on window-move rebuilds ("off" only)
- `repartitionWindow` (`research/exploration-window.mjs`) now passes `restoreFlow` an `importClearance` map: for each trip the move newly brings into micro, the clear distance from its front to the rear of its same-path leader body (the next rebuilt or retained vehicle downstream; travelling LTM holes are not bodies; Infinity when there is none). `capWindowImports` (`research/corridor-world.mjs`) takes room = clearance − the vehicle's own `profile.gap` (the planner's stopping room, corridor-world `gateAhead`), the leader at rest, capability braking at this tick's local grip (U5), caps the speed at `stationarySafeSpeed(room)` and verifies `canStopBefore(room, speed, capability, dt, 0)`. Under pre-g27, without the option (ordinary restores and flow imports, R35) and for retained micro vehicles nothing changes. The cap runs in JS before any step, so the native core needs no change (the twins pass with a fresh native build too).
- Exploration checkpoint, ltm checkpoint and extension off twins: the incident pins (one exogenous contact at 6935, 26 or 30 of 132 trips) are replaced. Off now asserts no vehicle contact, the shifts at 6001 (window 3–6, 55 imports) and 6921 (window 6–9, 11 FIFO or 12 LTM imports), and all 132 trips complete; save and resume still match frame for frame. The cap bound on 30 imports at the 6000 move and 9 at the 6920 move (FIFO; LTM 30 and 9); for example trip-1-4 at 6920 went from 12.5 to 8.22 m/s with 10.97 m clear. Pre-g27 originals unchanged.
- The deferral guard is unchanged. New off case (exploration-checkpoint): a body straddles window −1's seam at 1230, the move is refused at 1231 (`repartitionWindow`) and applied at 1233; a trip in transfer at 2349 makes the move back to −2 wait at 2350 (hand-off guard) and it applies at 2351; a save taken during each deferral resumes identical frames.
- New unit test `research/exploration-window.test.mjs`: 5 m room behind a leader at rest caps 12 m/s to `stationarySafeSpeed`, `canStopBefore` true, 200 stepped ticks with no contact or overrun; 150 m (or no leader) keeps 12 m/s; without the option and under pre-g27 the speed is kept.
- Seen, not in C-EX1 scope: the LTM off run has one `boundary_overrun` (trip-3-2, tick 5366, exogenous, reason `boundary_queue`, route end of chunk:47:1:main, contact room 0.10 m) before any window move; it was already there at 4d1ecf0 and the twins count only `vehicle_contact`.
## 7C fixer P (branch g27-1b-7cFP): review 7cP findings under C-AL1, C-AL2, C-AK1, C-ON1

All "off" only; pre-g27 frames and studies are bit-identical (the review's hash set, JS, base b0759d3 vs this branch), and the same set in "off" is identical too.

### Engine (JS only; the C++ batch sees none of it)
- **C-AL1 (C-1).** `research/corridor-crossings.mjs`: in "off" each declared band is joined with its movement's vehicle-path region on the walker's route (`pathRegions`: the walker body's road projection, the 1b-AI geometry, sampled every half body and bisected at both edges). The walker's gap wait and its reservation wait hold at the joined band's edge, so its body is wholly outside the car path. The judged body is the walker's next-step body when it is in the path. Bands that already cover the path (every fixture except the review's narrow band) behave as before. `walkerGapAccepted` also judges a vehicle past the movement entry that no longer holds the movement (a crosswalk on the outgoing lane).
- **C-AL2 (C-2).** A crosswalk with no bands gets a path-region band for each declared conflicting movement: 1b-AL at first path entry, an admission check when the start pose is in a path, the reservation wait before the path (a walker already in it keeps walking, as before). Once admitted, a walker locks the whole movement wherever it is on the crosswalk, unless the gap judgement holds it outside that movement's path because entry is unsafe (from review round 2: or the C-1 vehicle-body hold). A request that is only pending does not lock it (ruling C-AL3, option A; at e58037c a pending request that was not refused at its start pose still locked, which round 2 removed and tests).
- **C-AK1 (I-7).** A walker does not step into a vehicle's step-start footprint; it stops at the last clear pose of its step. On a confirmed contact, a walker whose step ends on the stopped car is pulled back to its last clear fraction (`stopWalker`).
- **C-ON1.** I-3: box blocks are onset facts by movement id (new only on the first tick). I-4: `#recordRunnerOnsets` judges each car|runner pair once, on the first tick the runner's swept body is on the car's way, from step-start state (canStopBefore, τ=0, capability). M-7: `redRunnerIds` reads the persistent `runner` flag.
- **M-1.** The 1b-AH block projects the bodies at contact (the walker at its meeting pose) with the object projection (elevation respected); no 0.9 m probe.
- **M-3.** `cleared_road_incidents` clears a box-only incident by id (event `road_incident_cleared` with `lane_ids: []`, `movement_ids`).
- **M-4.** The exact state exports and restores `box_blocks`, `crossing_overruns`, `runner_onsets` and `onset_facts.box_blocked`. A row-less contact record restores with its box block. A road change keeps a box record's dedup key. A lifted box block drops it.
- **M-5.** Person incident: contact point = the car-body point nearest the walker at contact; lane ranges = the walker's body at contact (not the swept tick).
- **M-6.** The waiting-transfer exemption in `walkerGapAccepted` is removed; nothing changed in the targeted files.

### T2 movers (C-ON1)
- corridor-g27-pedestrian :29 and :46 (runner start 20, perpendicular crosswalk). The onset moves from `model` to `exogenous`: on the first tick the runner's body is on the car's way (tick 41), the car is 5.85 m short at 9.6 m/s and cannot stop. The tests now assert the exact new values. The model twin is the diagonal crosswalk (`DIAGONAL`, the runner walks toward the car): the car could stop at first constraint, and the runner onset is `model`.

### Tests (each fails at b0759d3)
corridor-g27-pedestrian: C-AL1 (narrow band: fast car, no contact; slow reserved car, no deadlock, both complete), C-AL2 (48-run curb grid, 0 contacts; in-path admission does not lock), C-AK1 (car stationary throughout, no overlap in any frame; side runner x 50), C-ON1 (exogenous and model runner onsets, recomputed from the trace; I-3 unit test), M-1 (bridge), M-3, M-7. I-6: the capability assertion is live (exact 0.4 m/s per tick from the binding tick). corridor-g27-contact: M-4. corridor-waiting-area: I-2 (equal request ticks, both input orders, ids swapped between channels, lower id first; fails with the comparator inverted and with plain processing order). traffic-crossing-approach: M-8 (the late preview's exact effect in the twin).

### C-PI1 (1506, 1507, 1513, 2589): pedestrian-impact "off" twins
- **Shared runner scenario** (`research/corridor-pedestrian-runner.mjs`). In "off" `scheduleRedRunner` gives the crosswalk its own pedestrian signal (red, then green from the tick after the runner's start) and makes the struck person a red-light runner (`red_entry_until_tick`) that appears at a scheduled tick, after the car has entered normally. Under pre-g27 the scene is unchanged. `createRunnerWitness` records the world's first runner-onset judgement for the pair (`runnerOnsets()`, C-ON1 I-4), the judged state, contacts, takeovers and `collisionCounts`. `runnerImpactFacts` recomputes the judgement from the trace (step-start v²/2a against the room to the walker's body) and checks the rest. Every twin asserts the same `RUNNER_IMPACT` facts: the world and the trace both say the car could not stop; the walker was on the car's lane; the car entered at its desired speed without slowing before; one physics contact; no contact found by the world itself; one takeover; zero model collisions.
- **1507/1513, planar impact** (`corridor-planar-pedestrian-impact.mjs`). The runner appears at tick 8. The driver, at 8 m/s, is 3.7 m short of the runner and needs 8 m. The impact is taken over at tick 13 at 6.1 m/s, with one contact. The delayed case is unchanged (tick 20), with no judgement and no contact.
- **1506, scripted landing impact** (`corridor-pedestrian-impact-demo.mjs`). The runner appears at tick 4; tick 4 is the latest runner start for which the world's own sweep (run without the script) finds the contact in step 9. That run is the known-collision state the script takes over from: one `vehicle_contact` at tick 9 and an exogenous `pedestrian_overrun`. From there the script drives the car on from its observed 8 m/s, not 10 m/s. The wreck stops clear of the crosswalk, as in the original.
- **2589, package-pedestrian-kinematics** (`physics/impact-effects-package.mjs`). The vehicle enters at tick 1 at --speed-kmh. The runner steps off the kerb at tick 6, placed so that, with capability braking from the next tick, the front meets the walker when the walker overlaps the vehicle's side by 0.5 m. It is struck below its approach speed (40 km/h car: 7.1 m/s, i.e. 25.6 km/h). The contact's `relative_speed_mps` is the observed speed.
  - Twin: all fronts and facings in the coverage sweep, at 40 km/h.
  - A car below about 24 km/h stops for a runner from the kerb, so no exogenous impact exists. The run throws: with a clear message below the speed × capability bound, and "did not reach" between that bound and about 24 km/h; for the truck, 15 and 20 km/h also fail while 18 works.
  - `physics/ragdoll-check.mjs` (a check script, not in the suite) therefore fails "contact lies inside its target step at 5–90 km/h" in "off" for car 5/17 and truck 10/15. At b0759d3 in "off" the script crashed at its first package run; under pre-g27 all checks pass.
- **T2 note.** `corridor-g27-pedestrian` :29 is now `exogenous` under C-ON1, not `model`. The model counterexample is the diagonal crosswalk.
- **Results.** The pre-g27 originals are pinned (`behaviourLegacy: "pre-g27"`), and the pre-g27 outputs of all three modules are bit-identical to b0759d3 (hashes of results, scenarios, actions, sidecars).
  - corridor-pedestrian-physics: 10/10 in JS, native and legacy.
  - corridor-physics-body: 10/10 in all three.
  - result-coverage (`RESULT_SWEEP` = the three pedestrian entries): 2/2 in all three. At b0759d3 every package-pedestrian-kinematics variant exited 1.
  - result-json-exports: 5/5 in all three.
## 7C fixer Q (branch g27-1b-7cFQ, from b0759d3): C-AF1, C-AH1, C-PC1, C-AP2

### C-AF1 (review 7cP I-8): the 84ab8c4 widening reverted
- A ranked owner gives up a merge or path region only when an overrun of that region explains the conflict: the owner took it by overrunning (1b-AF: a better-ranked vehicle is not held by it and displaces it) or the newcomer overran into it (it takes the region unless the owner outranks it). A co-entry that no overrun explains throws again (plan Step 3e). The gate is reverted with the reservation (JS `conflicts`/`room`, C++ `merge_conflicts` and the path `ignored`), so a better-ranked vehicle is held at the region start by an ordinary owner instead of driving in. Legacy is unaffected (no ranking).
- Tests (`corridor-g27-overrun.test.mjs`, "C-AF1"): JS unit tests of `compilePathConflicts` and `compileMergeGuard` (held at the line, a non-overrun co-entry throws, the 1b-AF overrun controls unchanged) and a direct native batch test (held at rest with no handover; a handover on overrun). All 1b-AF/AG/AP tests and merge-guard :565 (now the saturated test) pass unchanged.

### C-AH1 (review 7cP M-2): movement blocks only with both bodies wholly in the box
- `#applyContacts`: a box block needs both bodies (vehicle-vehicle, or car and walker) wholly on lane-less parts. A mixed contact (a body on a lane, even if partly in the box) closes only the lane ranges occupied at contact (the 1b-AC row) and blocks no movement.
- Test (`corridor-g27-contact.test.mjs`, "C-AH1", fixture `boxContact` in the cases file): wholly in the box blocks `through` with no lane range; a follower or a leader straddling the box entry closes only `in` up to 60 m and blocks nothing. JS equals C++. The pedestrian 1b-AH test (both bodies wholly in the box) is unchanged.

### C-PC1 (test 2300): restricted hysteresis of a lapsed path hold
- `pathConflicts.hysteresis` ("off", after `plan()` and `planRanks`, step-start snapshot): a vehicle that a region constrained at the previous step start keeps a separate stopping constraint for it, once the existing hold lapses, while a free step would cost it its ability to stop before the region (canStopBefore, tau 0, this tick's capability) and its passage window overlaps that of a vehicle on the other side not yet past the region (plan()'s windows and overlap test; a vehicle the existing rules hold behind this side, by ownership or preference, is no opposing traffic). Released when the windows separate. Held regions go in `pathEntries.held` (read by `room`, packed as a blocked row for C++); `blocked`, `preferred`, the ranking and U9 are untouched. The memory is exact-checkpoint state (`path_holds`, "off" only, present only when non-empty).
- 2300 passes with its original assertions (JS, C++, pre-g27); `early` keeps its stoppability at t283 to t286 (9.56 to 8.97 m/s, braking). New tests: the C-PC1 cell (no overrun, contact or safety_brake, 7 completed, JS equals C++) and the checkpoint round trip.
- Over the 144 runs of the matrix (both routing settings) model `path_overrun` falls from 23 overruns and 8 contacts to 3 overruns and 0 contacts. The 3 left (queue-4 at step 0.05 red 0 departure 3; queue-2 at step 0.2 red 6 departure 3 and red 26 departure 23) are pre-existing and are not lapses: a short-side follower that is never constrained by the region is held by `plan()`'s `blocked` (receiving space) when `early` comes into the lookahead, already inside its stopping distance (queue-2: 0.07 m at 1.76 m/s, step 0.2). Line overruns only (`physical: false`, no contact). Not covered by C-PC1; reported.
- corridor-path-conflicts.test.mjs "a receiving-space guard brakes for a blocked exit before an opposing vehicle arrives" still reports `path_conflict`.

### C-AP2 (test 891): 1b-AP at a merge region with no occupant
- `yieldCaps`: the winner is the one contender that can no longer stop before its own hold line (distance from its own front, canStopBefore, tau 0, capability); several: the comparator (nomination, request tick, id) among them; none: the comparator. Every stoppable contender that the winner holds, the comparator winner included, is capped at `stationarySafeSpeed`. `planRanks` ranks the contenders that cannot stop first, then the comparator, at a region with no owner (the world passes the capability and the step-start owners), so `startWinners`, the reservation contest and C++ read the same winner.
- 891 (`corridor-curved-lane-change-demo.test.mjs`) passes with its ORIGINAL assertions in JS, C++ and pre-g27 (`outlet_entry` is merging-car's own outlet entry). New "(g27-1b)" test: every case completes both cars with no overrun, contact or safety_brake, the same with the arrivals swapped; blocked: target-car enters the region at tick 242, merging-car at 304; JS equals C++. New merge-guard test "C-AP2": one that cannot stop goes first and the stoppable comparator winner is capped from the first step; two that cannot stop (a third approach): the comparator picks b-feeder, c-ramp records its `merge_overrun` (merge_queue), a-main is capped; identical frames for the 12-step arbitration in either input order and the same entries, overruns and completions over the run.
- T2 mover (a55683f, superseded by C-AP3 below): corridor-merge-guard "a free merge keeps an already committed arrival ahead of a stopped rival (g27-1b)". The rival stands exactly on its line (front 15), so the zone has no occupant and C-AP2 made the committed arrival (8 m/s, 1.5 m before the line, the only contender that cannot stop) the step-start winner. The approach-following entry denial still held it, so its exogenous `merge_overrun` was named `merge_yield`. The pre-g27 original (safety_brake) is unchanged.
- The `room:merge_queue` world fixture (corridor-g27-overrun-cases.mjs) had the same rival on its line and moved the same way. To keep world coverage of the merge_queue class, the rival is restaged 0.1 m past its line (front 15.1, at rest). It is then an existing occupant, which C-AP2 leaves unchanged. Every assertion of the class test and of the U9 test ("a merge overrun records merge_overrun …") passes unchanged in JS, C++ and pre-g27: pre-g27 still teleports with a merge_queue safety_brake.
- Two-unstoppable case (a55683f wording corrected): frames were identical in both input orders only for the first 12 steps. At step 15, b-feeder's body enters out while c-ramp, still on ramp, is the next vehicle bound for out. Processed after b-feeder, c-ramp saw b-feeder's swept body in out (`queue`, room 1.999 m); processed before, it did not (`merge_queue`, 3.699 m). The poses then differed by about 1e-3 m. Fixed by C-OR1 below.

### 7C fixer Q part 2 (on a55683f): C-AG3, C-AP3, C-OR1, review 7cQ M-1 to M-4

#### C-AG3 (review I-1): the equal-tick nomination goes to the lower id
- In `planEntries`' `nominate`, with committed, yielded and request tick all equal, the first-processed vehicle used to keep the nomination. In "off" the lower id now wins (`requested === prior.requested && agent.id < prior.id`), after the existing comparisons. pre-g27 keeps the first-processed rule.
- Test (corridor-merge-guard, "C-AG3"): two cars at rest on their own lines, both requested at tick 1, under every approach-following envelope and both id assignments. The lower id enters first, and the frames are identical in both input orders over 80 steps. It fails before the change.

#### C-AP3 (review I-2): the lone unstoppable contender is the formal nomination
- New `planUnstoppable` ("off", step start, before the planners) records, for each region with no owner and at least two contenders (yieldCaps' contender set, shared through `contenderGroups`), the lone contender that can no longer stop before its own line.
- `planEntries` nominates it when it passes the planner's existing eligibility (`canAdvance`: room, gates, receiving slots). It is marked committed, so a queued admission does not displace it.
- `planZipper` nominates it when it passes `canTravel` to the line and, where the zone asks for it, the whole-body receiving space.
- A closed target (null) and an existing owner (no row then) keep their effect. yieldCaps, planRanks, entryGap/deniedEntry and C++ (the EntryDenied and MergeRank rows) all read this one decision. There is no C++ change.
- T2 re-pin: "a free merge keeps an already committed arrival ahead of a stopped rival (g27-1b)". The unstoppable car enters first with no merge_overrun, safety_brake or contact. This holds in both input orders, under both ids (`committed`, which ranks before `rival` by id, and `z-committed`, which ranks after it), every approach-following envelope (same_approach, stop_safe, none) and every predictive-zipper approach policy (none, stop_safe, receiving_space). The frames are identical in both orders over 80 steps, and the rival stays at rest on its line. It fails before the change.
- Probe: predictive_zipper (all three approach policies) gives the same clean entry in both orders and with both ids. pre-g27 still clamps with safety_brake (merge_queue).
- The U9 merge_overrun coverage stays with the 15.1 world fixture (merge_queue), unchanged.

#### C-OR1 (review item 4): order independence at the merge convergence
- The convergence step was still order-affected after C-AG3 and C-AP3 (first divergence at step 15, as above).
- New `convergenceSweeps`: the step-start owner of a merge region whose body has not wholly entered the target, while a vehicle of another approach bound for the same target has not entered it yet. The world writes the owner's step-start predicted sweep into the step's occupancy through the R-3 path, before anything moves. The C++ batch reads the same occupancy. World occupancy is not otherwise changed.
- The C-AP2 two-unstoppable test now asserts identical frames over the whole run (160 steps) in both input orders, in JS and in C++ (JS equals C++ by the child dump). It fails before the change.
- Found by probe, pre-existing and not fixed (for the 7E inventory). It needs a rule on how an overrunner inside the region follows the owner across the seam.
  - Scene: the same three-approach scene in approach_following mode with no envelope.
  - c-ramp (exogenous merge_overrun at step 0) and b-feeder reach the seam within 0.04 s of each other. That gives a model-onset `queue_overrun` (c-ramp, physical) at step 15/16 and a model-onset `vehicle_contact` at step 20.
  - The convergence step stays order-dependent there, because the non-priority overrunner itself sweeps into out in the same step.
  - It is present at g27-1b 20f7559 (without C-AP2) and on this branch alike. No test uses this scene: the C-AP2 test uses an exclusive zone, and predictive_zipper is clean.

#### Review minor items
- M-1 (fixed): `hysteresis` decides only the nearest section ahead of each path region id, the section `room()` and the packer hold at. Test (corridor-g27-overrun, "C-PC1 (review M-1)"): a route with two separate sections of one id. Without the fix, a hold decided on the far section lands on the near line, which the vehicle cannot meet. It fails before the change.
- M-2 (documented in the `hysteresis` comment): the opposing set is wider than plan()'s candidates (no LOOKAHEAD, a vehicle `blocked` already holds counts, windows use free acceleration), so the holds are conservative. The memory has no horizon of its own. No deadlock was found in the 144 runs of the 2300 matrix. Aligning it with plan() would be a new rule.
- M-3 (documented in `planRanks`): planRanks ranks only the contenders that can reach the region this step, while yieldCaps and planUnstoppable rank those within their stopping reach. An unstoppable car more than a step out can be the yieldCaps winner (and the C-AP3 nomination) while the planRanks start winner is a nearer stoppable car. That car is still capped and denied entry, so behaviour is unchanged; only its hold reason differs (merge_yield instead of merge_queue).
- M-4 (7E inventory): the T2 scene's onset class was order-dependent at b0759d3 (exogenous or model). After C-AG3 and C-AP3 the scene has no overrun in either order.
## 7D (branch g27-1b-7D, base 069c3d2): yellow (R25), the ahead reserve (R12), the waiting transfer and C-58 (Step 3f), consumers (R28)

### Needles (`grep -cF` before the edits)
| Needle | File | Count | Now |
| --- | --- | --- | --- |
| `const clockRate = blocked ? 0 : Math.min(1, cap / MAX_SPEED_MPS);` | `research/corridor-waiting-transfer.mjs` | 1 | 0: the expression is now `const target = ...` and the clock rate is the target under "pre-g27" (same value) |
| `const transferCap = agent.roadIncidentIds?.length \|\| agent.vehicleFailure ? 0 : Math.min(speedLimit, agent.cruise);` | `research/corridor-world.mjs` | 1 | 1, unchanged: in "off" the 0 is a target the transfer clock brakes to (below) |
| `road_failure_hold` push | `research/corridor-world.mjs` | 1 | 1, unchanged (1b-AA: the stop stays) |

### Step 3c: yellow on the three approach paths (R25, N4)
- `closedGate(motion, nextLane, movementId, agent, transition, approach)`. `approach = { capability, front }` is passed only by `signalSetbackGate`, `centeredGates` (built in JS, so the C++ batch sees the same open gate) and `gateAhead` when the advance calls it with the vehicle's real front. `hasSpaceAtGate`, the waiting-area exit line, the route admissibility checks and the agent-less calls pass nothing (N4, unit test "non-approach closedGate callers are unchanged at yellow in off").
- Yellow and `!canStopBefore(entry - front, v, capability, dt, 0, TOLERANCE)`: the signal does not close the gate (`yellowGoes`, also on the waiting-area `state !== "green"` branch). `yellow_go { agent_id, agent_type, movement_id, signal_group_id, speed_mps, distance_m, capability_mps2 }` is recorded once per agent, movement and yellow (`#yellowGo`: group -> set of "agent|movement", dropped when the group leaves yellow; carried by exact checkpoints as `yellow_go`). The world queues it while gates are built and flushes it after the vehicle's advance (JS path and native consumer), so the event order is the same in both backends.
- Test (I3): three cases (go, stop, split) with and without a 4 m setback. In native mode the car is batched (`centeredGates`) and the motorcycle, on a filtering lane, is not (`gateAhead`); JS runs both through `gateAhead`. A vehicle that cannot stop goes at its speed with one `yellow_go`; one that can stops before the line within capability; "pre-g27" has no `yellow_go` and the go cases still clamp with `safety_brake`; JS equals C++ frame by frame.
- T2 mover: `corridor-stop-setback.test.mjs` :198 "(g27-1b)" twin (the late vehicles). It cannot pass with the original assertion under R25: both late vehicles cannot stop at capability, so they go. The twin now asserts the exact new values (`lateGoesOnYellow`): one `yellow_go` each `[52, "n-through"/"s-through", 12, capability]`, distance = -front within 1e-9, never stopped, `signal_pass` at tick 64, speed 12 through tick 70, `cannotStopEvents` empty. The pre-g27 original is unchanged.

### Step 3d: the ahead reserve (R12, U3)
- `aheadReserves(agents, motion)` runs once per tick in `step()` from start-of-tick positions (right after the reservation pass), in "off" only (`motion.aheadReserve` is undefined, so the reserve is 0, under "pre-g27"). For each agent: the next untraversed transition (`entry + TOLERANCE >= front`); agents are grouped by that transition's movement id (a plain lane continuation, which has no movement id, has no reserve); each agent's reserve is Σ(length + standstill gap) of the agents strictly nearer the same entry, summed nearest first, ties by id, excluding the movement's follower-exit owners (`motion.reservations` of `followerExitMovement`, the `signal_owners reserved_length` of the C++ batch, M7).
- `canReceive` adds it to the required room (follower-exit branch: `length + reserve`; general branch: `receivingEnd - start + reserve`). The batch job carries it as `AheadReserve` for the first open gate (`aheadReserveFor(motion, agent, gate.openGates[0].movementId)`); C++ adds it to `RequiredRoom` of gate 0 only (`can_receive(gate, gate_index == 0 ? job[AheadReserve] : 0.0)`). The number is computed in JS only.
- Tests: unit "the ahead reserve sums length and gap ..." (nearest first, owner excluded, other movement and plain continuation ignored, a vehicle past the entry counts toward its next transition); scene test "early deceleration ... G21 ... JS equals C++" over `RESERVE_CASES` (oracle admission): platoon of 3 at 12 m/s into room for two (the third stops at the line), platoon of 3 at 15 m/s into room for one (the second stops at the line; with the reserve forced to 0 by a temporary edit, since reverted, the second car has a model-onset `downstream_queue_overrun`, so this case discriminates), G21 (a motorcycle at 7.6 m/s 30 m upstream behind a car taking the last slot: stops at the line within comfort, no overrun; pre-g27 the same), and G21 late (started 1.5 m out: pre-g27 `safety_brake downstream_queue` above capability; "off" one exogenous `downstream_queue_overrun`, the oracle's infeasible start). Every vehicle's per-tick deceleration ≤ min(capability, comfort trait). JS equals C++ in all four.
- Finding (no change made, open question Q-7D-1): the reserve as signed does not remove every model-onset `canReceive:downstream_queue` overrun. In a sweep of 192 platoon scenes (concurrent or exclusive movement, movement 10 or 30 m, four receiving-lane fills, 8 to 15 m/s, spacing 6.5 to 25 m), 110 scenes have no overrun with the reserve and 106 without it. The remaining 82 are (a) concurrent-follower movements: a vehicle inside the movement (past the entry, short of the exit) is neither in the reserve nor in the room measured from the exit, so the follower's gate closes when the leader's front crosses the exit; (b) exclusive movements at 15 m/s: the follower's gate closes when its leader enters the movement (the room from the entry is the movement itself), which no capacity reserve can anticipate. All of them are rule class (`physical: false`, `counts_as_collision: false`; collisions model 0, exogenous 0), the class 7B already lists as a model onset (`MODEL_ONSET_IN_7B`). D13 (b) (no model-onset physical overrun) holds in every scene.

### Step 3f: the waiting transfer and C-58
- `advanceWaitingTransfer(agent, motion, obstacles, events, cap, capability)`: in "off" the world passes the vehicle's capability (`capabilityOf(agent, grip, false)`, grip from `drivingEnvironment` at its offset) and the clock rate is `max(target, previous - capability*dt / MAX_SPEED_MPS)` with `target = blocked ? 0 : min(1, cap / MAX_SPEED_MPS)`; a zero `transferCap` (incident or failure) is the same kind of target. Under "pre-g27" `capability` is undefined and the clock rate is the target, as before. The `waitingTransfer` exemption stays state-wide; nothing widened (resolution 6). Table 3 rows 3.2 and 3.3: converted in "off".
- T2 movers (originals pinned "pre-g27" verbatim, "(g27-1b)" twins under "off"): `corridor-waiting-transfer.test.mjs` "physical outlet obstruction ... pauses it" (blocked from 141, rolling 141 to 143 with each speed drop ≤ 3.5*0.1 m/s, held from 144 to 160, `box_transfer_end` at 215 instead of 216; this twin is the plan's "waiting transfer blocked mid-move brakes at capability in off"), and `corridor-waiting-contention.test.mjs` "a paused multi-row mover ..." (rolling 233 to 235, held 236 to 252, slots [0, 3] kept, resumed 253, finished 317 instead of 318, footprint audit: no overlapping frame or swept interval).
- C-58 (Ruling 1b-AA): the stop and the incident handling stay (`road_failure_hold`, exempt `roadIncidentContact`). New in "off": `#recordExposure`, called where `road_incident_exposure` is pushed, records one `road_incident_overrun` per new exposure through the episode tracker, key `leaderWaitReason:road_incident#<incident_id>`, `onset: "exogenous"`, `other_id` and `constraint_id` the incident id, the agent's lane and centre `s_m`, `speed_before_mps`. Not recorded for the vehicles of the 1b-Y contact that made the incident (their contact event counts it), and not twice for a vehicle whose overrun episode of the same incident body is still open (the tracker's rising edge). The plan's I8 wording (brake at capability, `incident_overlap`) is superseded by 1b-AA.
- Test: "C-58 exposure keeps its stop and records one exogenous road_incident_overrun per new exposure (1b-AA)" (both flags; the event fields; collisions exogenous 1, model 0). T2 mover: `corridor-road-incidents.test.mjs` "failure holds a vehicle ... (g27-1b)" (7C twin) now also has the stranded car's exposure collision (`[["stranded", "exogenous", true], ["approach", "exogenous", true]]`, both `road_incident_overrun` against `span-loss`) and asserts no second event on the next tick. `corridor-g27-contact.test.mjs` (1b-AB collision count total 1) passes unchanged.
- World todos: `leaderWaitReason:road_incident` keeps a todo with the reason that C-58 keeps its stop (the generic capability-braking world case does not apply; covered by the C-58 test and the road-incidents twin); `waitingPlan:waiting_area_stop` and `:waiting_area_next_green` move to 7E (7D changed only the transfer clock).

### Step 3g: consumers (R28)
- `research/corridor-overrun.mjs` exports `isCannotStopEvent(event)` (the per-event test of `cannotStopEvents`). The 30 research modules of the census table count or list it where they counted `safety_brake`; output field names are unchanged: amit-calibration, amit-sumo-ablation, amit-turn-conflict-stress, ankeng-handoff-attribution, ankeng-sumo-handoff, corridor-closure-experiment, corridor-load-benchmark, corridor-roadside-demo, corridor-surface-patch-demo, corridor-lane-change-demo (2 sites), corridor-filtering-sweep, corridor-ego-braking-demo (2), corridor-obstacle-braking-demo, corridor-recovery-worker, corridor-response-exposure, corridor-late-obstacle-impact, corridor-lane-change-target-brake-scene (3), engine-field-merge-stages, the eight traffic-* `CorridorWorld` benchmarks, traffic-lane-choice-benchmark (event count only; its R26 `advanceLongitudinalVehicle` call sites unchanged), vd-conditional-trial (the `path_conflict` audit counts `path_overrun` too), vd-lane-transfer-audit (stream reader), vd-safety-brake-audit. An overrun removes no travel, so the removed-travel fields read 0 for it and the audit's braking limit is its `capability_mps2`.
- `parity/amit-run.mjs` and `parity/e2-tables.mjs`: unchanged code, a comment documents the zero in "off" (both pinned "pre-g27", R20).
- Studio `studio/js/sources/common.js` `describeEvent`: an event whose type ends in `_overrun` is labelled 「停不下（含越線）」 plus the wait-reason label (category control, important); `safety_brake` keeps 安全煞停 for "pre-g27" streams. Test in `studio/js/sources/event-navigation.test.mjs`.
- In "pre-g27" no overrun event is emitted, so every count keeps its value there.

### Native build
C++: `native/core/longitudinal.cpp` only (the `AheadReserve` read). `$NB/junction_core.node` sha256 `8d91f9244b830ce5c6362fb370c03dfa79bb12c9ead05deaf57f4532efc97010`. The `.junction-env` binary is untouched.

### Targeted results (thermal-run 12 82, one file at a time)
| Mode | Files | Result |
| --- | --- | --- |
| JS | corridor-g27-overrun (130: 100 pass, 3 skipped native-only, 27 todo), g27-invariants, g27-following, g27-pedestrian, g27-rest-snap, g27-streams, g27-contact, stop-setback, queue-discharge, road-incidents, waiting-transfer, waiting-contention, waiting-area, world, single-lane, controls, emergency-pullovers, landslide-deposit, incident-recovery, merge-guard, path-conflicts, amit-calibration, ego-braking-demo, response-exposure, obstacle-braking-demo, late-obstacle-impact, vd-lane-transfer-audit, traffic-lane-choice-benchmark, traffic-sublane-benchmark, studio event-navigation | 0 fail |
| native (`$NB`) | g27-overrun (135: 108 pass, 27 todo), native-core 21, stop-setback 15, road-incidents, waiting-transfer, waiting-contention, g27-contact, queue-discharge, merge-guard, path-conflicts, g27-invariants | 0 fail |
| `JUNCTION_BEHAVIOUR_LEGACY=pre-g27` (JS; native for native-core, stop-setback, queue-discharge) | native-core, stop-setback, road-incidents, waiting-transfer, waiting-contention, queue-discharge, world, waiting-area, controls, merge-guard | 0 fail |
| `JUNCTION_G27_INVARIANTS=throw` (JS) | waiting-transfer, waiting-contention, road-incidents, g27-overrun, stop-setback | 0 fail |

No model-onset physical overrun appeared (T3 count 0).

## 7D review fixes (branch g27-1b-7D, after 9bf02a6)

An independent review of 069c3d2..9bf02a6 asked for I-1 and M-1 to M-8 (M-5 later ruled C-R25a). All new behaviour is "off" only; "pre-g27" is unchanged.

### I-1: the ahead reserve across a plain lane continuation
- Was: each vehicle's reserve was keyed by its next transition; when that was a plain lane continuation (a seam, no movement id) the reserve was 0, so a follower behind a seam counted nobody ahead.
- Now: `aheadReserves(agents)` returns, per movement, the rows `{ id, distance, lengthWithGap }` of the vehicles whose next *movement* transition is that movement (seams skipped; `movementId == null` never grouped), sorted by distance then id, from start-of-tick fronts. `aheadReserveFor(motion, agent, movementId, front)` takes the evaluating vehicle's front on its own route (the start-of-tick front in the advance and the batch job; a lane changer's target route passes its mapped front), finds that movement's entry on its route, and sums the rows strictly nearer, leaving out itself and the movement's current follower-exit owners. The batch job uses the same value.
- Tests: the unit test (seam rows with `movementId: null`, a vehicle before the seam counts everyone nearer, a lane changer's target route with its mapped front, past the entry is 0); `RESERVE_CASES.platoonRoomForOneSeam10` / `Seam20` (the platoon case with a seam 10 or 20 m before the line): no overrun, the second car stops at the line, JS equals C++. The review script (`seam.mjs split -20`) shows no overrun for no split and splits at 10, 20, 30, 40 m.

### M-1: an owner added during the tick counted twice (M7)
- JS: the reserve leaves out the movement's owners at evaluation time, so an owner added earlier in the same tick (`reserveCrossings`) is charged once, as an owner. C++ (`native/core/longitudinal.cpp`): `SignalOwner.start_distance` is NaN for packet owners and, for an owner inserted during the batch, its distance to the movement entry at insertion; `can_receive` skips (still crediting its occupancy) an inserted owner nearer the entry than the evaluating job (`start_distance < reserve_distance`), because that owner is already in the job's packed reserve. Same required room in both backends.
- Test: `FOLLOWER_EXIT_CASES.platoon` (two cars at 14 m/s, 16.63 m apart, into a concurrent-follower movement with a red conflicting movement, room for two). The second car's required room on tick 38 is 10.96 m, not 17.29 m: its speed does not drop on tick 38 (it did, 13.754 to 13.354 m/s, before the fix). No collision; JS equals C++.

### M-2: yellow_go in the waiting-area branch
`closedGate`: a yellow the vehicle cannot stop for is checked without recording first; a vehicle the exit area holds anyway (`waiting_area_stop`) is held and records nothing; only a vehicle that goes records `yellow_go`. Unit test "a vehicle the waiting area holds stays held at a yellow it cannot stop for, with no yellow_go".

### M-3 and M-4: C-58 exposure
- The dedup is world-level: `#exposureCollisions` ("agent|incident" pairs recorded) and `#incidentGateLanes` (agent -> lanes whose incident closure, `incidentGate:closure`, it overran). An exposure is not counted when the pair is recorded (even after its episode closed), when the agent overran the closure of one of the incident's lanes, or for the vehicles of the contact that made the incident. Both are carried in exact checkpoints (`exposure_collisions`, `incident_gate_overruns`; absent restores as empty; "pre-g27" ignores them) and the pairs of a cleared incident are dropped.
- The event now carries `capability_mps2` and `s_m` from `restoredLocalS` when present, like `recordCannotStop`.
- Tests: `exposureCoveredForTest` unit test; "an exposure after the episode has closed is not a second collision" (the incident moves off the car on tick 3 and back on tick 4: two exposures, one collision; with the pair check removed by a temporary edit, since reverted, a second `road_incident_overrun` appears on tick 4); the checkpoint round trip (in the 1b-AD contact scene: a migrating world, the only kind with exact checkpoints, takes no road-incident input, so the fields are carried through a restore and re-checkpoint rather than through a re-exposure).

### M-6: the waiting transfer
The off twin of "physical outlet obstruction ... pauses it" now runs a footprint audit (vehicles, roadside stops, swept transfer): no overlapping frame or interval. New test "a blocked transfer that still rolls in off keeps clear of an obstacle next to its path": a parked motorcycle in the target lane at s = 1 m (the nearest station that still lets the transfer start; at 1.5 m the envelope check refuses it). The rider's poses for ticks 140 to 160 equal the run without it, and the audit is clean. A static obstacle nearer the path blocks the transfer at its start (`hitsEnvelope` covers the whole path), and the roll after a block stays on the same path.

### M-7: discriminating checks
- Comfort: `RESERVE_CASES.*Comfort` set every driver's comfort to 2.5 m/s² (`closed_loop.driver_profiles`), below capability, and the braking bound becomes min(2.5, capability). The platoon is spaced 45 m: at 16.63 m the followers' admission transient brakes at capability before any gate binds. With comfort 2.5 the reserve does not change these runs (the earlier comfortable deceleration already stops them at the line); they check the bound, not the reserve.
- N4: "non-approach callers are unchanged at yellow in off" now goes through `signalEntryPlan`'s `hasSpaceAtGate` (via the yellow commitment callback) and the waiting-area exit line `gateAhead(agent, exitLine, 0, motion)`: both closed at a yellow the same vehicle's own approach goes through, in both flags, with no `yellow_go`.

### M-8
The R28 doc comment in `research/corridor-overrun.mjs` is back above `cannotStopEvents`. The per-agent `safety_brake_ticks` fields of corridor-obstacle-braking-demo, corridor-response-exposure and corridor-recovery-worker count `isCannotStopEvent` events: in "off" an overrun is one event per episode, so these fields count episodes there, not ticks (the name is kept, R28).

### Q-7D-1 (ruled C-D1, option 1: no change to the reserve scope)
The two same-movement `canReceive:downstream_queue` rule-line classes stay onset model, `physical: false`, `counts_as_collision: false`; they are 7E inventory items. Sweep (192 platoon scenes, 3 cars, concurrent or exclusive movement, movement 10 or 30 m, four receiving-lane fills, 8/12/15 m/s, spacing 6.5/10/16.63/25 m; every event `downstream_queue_overrun`, onset model):

| Run | Scenes with no overrun | (a) concurrent-follower: scenes / events | (b) exclusive at 15 m/s: scenes / events |
| --- | --- | --- | --- |
| reserve forced to 0 | 106 | 67 / 97 | 19 / 19 |
| reserve before I-1 | 110 | 67 / 97 | 15 / 15 |
| reserve after I-1 and M-1 | 110 | 67 / 97 | 15 / 15 |
| with a seam 10 m before the line, before I-1 (emulated by a temporary edit, since reverted) | 106 | 67 / 97 | 19 / 19 |
| with a seam 10 m before the line, after I-1 | 110 | 67 / 97 | 15 / 15 |
| with a seam 20 m before the line, before I-1 (emulated) | 106 | 67 / 97 | 19 / 19 |
| with a seam 20 m before the line, after I-1 | 110 | 67 / 97 | 15 / 15 |

The sweep has no seam and no conflicting movement, so I-1 and M-1 leave its counts unchanged; with a seam, the counts before I-1 equal the no-reserve run and after I-1 equal the no-seam run. Collisions model 0, exogenous 0 in every scene. `FOLLOWER_EXIT_CASES.platoon` also has one class (a) event (p2, tick 56).

### C-R25a (M-5): R25 at the lane-change target gate
`targetControlRoom(agent, front, horizon, motion, entering, approach)`: the advance's lane-change target gate passes `approach = { capability: braking * ratio, front: targetFront, speed: speed * ratio }`, the target path's own frame (the zone ratio scales speed and capability as for the incident limit). `yellowGoes` uses `approach.speed` when given, and `yellow_go` records that speed. The start-lane-change, path-conflict and all-way queries pass no approach (N4). Lane changers are never batched, so this gate is JS in both backends. Test "a car mid lane change that cannot stop at yellow goes; one that can, stops; a closure still holds it" over `LANE_CHANGE_YELLOW_CASES` (aux -> main change ticks 48 to 77, stop line x = 100): go (yellow 68, the decision on tick 69 at 14.4 m on the target path: one `yellow_go`, no braking, passes; before C-R25a it braked at capability while changing lanes and went only after the change ended; "pre-g27" brakes and stops with `safety_brake`), stop (yellow 58: stops before the line within capability along the lane, no `yellow_go`), closure (out closed from tick 60, yellow 68: held by the closure, no `yellow_go`); no overrun in "off"; JS equals C++ frame by frame.

### Other
- The stop-setback "(g27-1b)" twin is renamed to say the late vehicles go on yellow (R25); its assertions are unchanged.
- Finding, not changed (outside 7D): in a probe scene (a car 2 m before a stop line at 14 m/s when a bridge-failure incident closes the receiving lane), `incidentGate:closure` is recorded with onset model on the crossing tick, and the incident body later gives a second, separate `leaderWaitReason:road_incident` overrun, also onset model. The same happens on the 7C head (20f7559). The onset rule uses the previous tick's closed lanes, so a crossing one or more ticks after an incident appears inside the capability distance reads as model. 7D only makes the later exposure add nothing.

### Native build
C++ change: `native/core/longitudinal.cpp` (`SignalOwner.start_distance`, M-1). `$NB/junction_core.node` sha256 `b29e7f42adb1e01e0551a79ea693d2d0c6c4a65415c085e31a94c664e79bab31`. `.junction-env` untouched.

### Targeted results after the review fixes (thermal-run 12 82, one file at a time)
| Mode | Files | Result |
| --- | --- | --- |
| JS | g27-overrun (137: 107 pass, 3 skipped native-only, 27 todo), waiting-transfer 8, stop-setback 15, road-incidents 12, waiting-contention 7, g27-contact 9, queue-discharge 15, merge-guard 38, path-conflicts 17, waiting-area 35, lane-change 62, lane-change-demo 1, lane-change-target-brake 4, world 13, controls 24, yellow-commitment 3, g27-invariants 14, native-core (skipped without the core) | 0 fail |
| native (`$NB`) | g27-overrun (142: 115 pass, 27 todo), native-core 21, stop-setback 15, road-incidents 12, waiting-transfer 8, waiting-contention 7, g27-contact 9, queue-discharge 15, merge-guard 38, path-conflicts 17, g27-invariants 14, lane-change 62, waiting-area 35 | 0 fail |
| `JUNCTION_BEHAVIOUR_LEGACY=pre-g27` JS | road-incidents, waiting-transfer, waiting-contention, world, waiting-area, controls, merge-guard, lane-change, stop-setback, yellow-commitment | 0 fail |
| `JUNCTION_BEHAVIOUR_LEGACY=pre-g27` native | native-core, stop-setback, queue-discharge | 0 fail |
| `JUNCTION_G27_INVARIANTS=throw` (JS) | waiting-transfer, waiting-contention, road-incidents, g27-overrun, stop-setback, lane-change | 0 fail |

No model-onset physical overrun in any test (the probe finding above is outside the tests and not pinned).

### 7C fixer Q part 3 (on fa6aeea): C-AQ2, C-AF2, C-OR2

#### C-AQ2 (T3-A): a non-owner inside an approach-following region yields at its own seam
- Root cause: in approach_following the approach region runs across the seam and the target-lane region is omitted for directed routes. roomAhead gives no line to a front already past the region start (U9), so a non-owner that overran into the region (c-ramp in the three-approach scene) had no merge constraint until bodies met at the seam (a model-onset queue_overrun and vehicle_contact).
- Rule (off, approach_following, directed approach): a vehicle that has crossed its own entry line but not its own seam (region end less the outlet clearance), and that is not the step-start owner, yields at its seam from the step start. It brakes at capability through the existing merge room. The hold lasts while the step-start owner of the region (another approach) has its rear less than the yielding vehicle's `profile.gap` past its own seam. The owner gets no new line.
- Step-start snapshot: `planRanks` records the owner and how far its rear is past its seam (`seamPriority`). `roomAhead` (JS) and the C++ merge room read the same decision, packed as a new merge row column SeamLine (seam position, or -1). The reason is merge_queue (MergeQueue flag).
- Test (corridor-merge-guard, "C-AQ2: a non-owner ..."): the three-approach two-unstoppable scene under the envelopes none, same_approach, stop_safe, continue_if_committed and alternate_when_waiting. In every case:
  - frames are identical in both input orders over 200 steps;
  - the only overrun is the exogenous merge_overrun of c-ramp at step 0 (merge_queue);
  - no model-onset overrun, no contact, no safety_brake;
  - all three cars complete;
  - c-ramp's front stays behind its seam until b-feeder's rear is a standstill gap past it;
  - JS equals C++.

  It fails before the change.
- Release-boundary test ("C-AQ2: the seam hold releases ...", outlet clearance 6 m and 0.5 m against the car gap of 1.7 m):
  - With 6 m, c-ramp brakes until the first step start at which b-feeder's rear is 1.97 m past the seam, then accelerates. b-feeder still owns the region at that point, so the release is at the gap, not the clearance.
  - With 0.5 m, b-feeder leaves the region at a step start with its rear 0.97 m past the seam, and c-ramp becomes the owner. The ruling exempts owners, so the seam line ends there; car following on b-feeder's body in out then keeps c-ramp's front behind its seam until the rear is 1.7 m past (asserted).
  - Interpretation for the controller: holding a new owner until the old priority vehicle is a gap past the seam would also hold legitimate owners in zones with a clearance smaller than the gap (the Ankeng zones use 0.25 m). That would be a new rule, so it is not built.

#### C-AF2 (T3-B): the line is judged against the step-start owner snapshot
- `planRanks` keeps an immutable copy of the step-start owners (`startOwners`). In "off", a driving vehicle is held when the in-step owner holds it (C-AF1, unchanged) or when the step-start owner holds it (`startHeld`). An in-step handover to an overrunner can therefore no longer lift a line that held a vehicle at the step start. The existing order (`reserve`) then assigns the reservation. Admissions keep the in-step test.
- C++: a new merge row column StartHeld (0/1, decided in JS from the snapshot) is ORed into the merge conflict.
- I kept the in-step test alongside the snapshot rather than replacing it. Replacing it would also drop C-AF1's ordinary in-step owner (the signed C-AF1 tests depend on it). In the world every vehicle that can reach the region this step is a ranked contender, held by the step-start winner.
- Test ("C-AF2: ..."): an exclusive zone with lead on out as the step-start owner, and b-feeder and c-ramp unable to stop.
  - Frames are identical in both orders.
  - Both cars record one exogenous merge_overrun (merge_queue), and b-feeder alone enters.
  - JS equals C++.
  - It fails before the change: with c-ramp first, b-feeder recorded none.

#### C-OR2: the C-OR1 sweep is bounded
- Before the merge owner's predicted sweep is written onto out, it is bounded by this step's caps (external speed caps, driver caps, the failure cap, merge yield caps; never below the capability-braking speed), its gate lines (gateAhead) and its entry denial (entryGap). A line it can stop at bounds the sweep. One it cannot stop at even at capability leaves the reachable sweep (speed after capability braking × dt). The bare-seam R-3 sweep is unchanged. Full alignment of the prediction with the solver goes to the 7E inventory.
- Paired test ("C-OR2: ...", C-AQ2 scene), both orders identical, JS equals C++:
  - stop: b-feeder is crept to 0.015 m before its seam under speed caps and held there. c-ramp, at rest on its seam, stays held by the seam line (merge_queue). The unbounded sweep put a phantom body onto out, and c-ramp reported `queue`. This case fails before the change.
  - overrun: capped to 0 within 0.5 m of its seam at about 3 m/s, b-feeder still crosses its seam braking at capability, so the reachable sweep is written and U9 stands.

#### Schema
- The merge row stride goes from 6 to 8 (StartHeld, SeamLine) in longitudinal.h, the packer and the node_binding validation. The corridor-merge-guard MERGE_ROW constant and the raw merge rows of the C-AF1 native batch test in corridor-g27-overrun gain the two columns (0, -1). No assertion changed.
- Legacy is untouched: no snapshot, so the columns are 0 and -1.

#### Probe finding (not caused by these changes; for the controller)
- Scene: two approaches. b-feeder, the owner, is inside its region and capped at rest 0.01 m before its seam. c-ramp is restored 0.1 m before its entry line at 10 m/s.
- c-ramp overruns (exogenous) and takes the reservation from b-feeder (U9: b-feeder has no step-start rank). As the new owner it gets no line (C-AQ2 exempts owners), drives at 10 m/s to its seam, and records a `vehicle_contact` with b-feeder at step 15.
- The contact is classified with onset `exogenous`.
- The same happens in an exclusive zone and on g27-1b fa6aeea.

### 7C fixer Q part 4 (on 7b9c13f): C-AF3, C-ON2 (C-AQ3 in the next commit)

#### C-AF3 (review I1): the entry hold reads only the step-start owner
- Cause: the merge guard's entry hold (`roomAhead`) ORed the live owner with the C-AF2 snapshot. The reviewer's probe: a-main (front 14.6 m, 10 m/s) ranks 0 and enters at step 0; b-feeder (front 12 m, 10 m/s) cannot reach its line this step, so it is unranked, and it cannot stop. With a-main processed first, b-feeder was held by the live owner at step 0 and recorded an exogenous merge_overrun at 3 and an exogenous contact at 19. Reversed, it was not held, and both were model. The same happened in exclusive, approach_following and predictive_zipper.
- Rule (off, driving vehicle, front at or before its entry line): the hold reads only the step-start owner. If the region has none, it reads the step-start winner for a vehicle that ranks behind it (finite rank above 0). The live owner is no longer read. Admission requests and legacy keep the live test. `reserve` and the C-AF1 throw for a co-entry no overrun explains are unchanged.
- C++: in mode 1 the merge hold is `MergeStartHeld` only (decided in JS, now including the start-winner fallback); mode 0 keeps `merge_conflicts`.
- Result: both orders now give the former reversed result in all three modes: merge_overrun of b-feeder at 3 (model), enter at 3, vehicle_contact at 19 (model; the contact is the C-AQ3/C-ON2 family, see below). JS equals C++.
- Test "C-AF3: the entry hold reads only the step-start owner ..." (corridor-merge-guard): three modes, both orders, 130 steps; full frames, sorted events (with onset) and the overrun owners after each step are compared; JS equals C++. It fails before the change (the frames differ between the orders).
- Re-pins (g27-1b tests only; no pre-g27 original exists):
  - "C-AF1: an ordinary merge owner holds a better-ranked rival ..." (corridor-g27-overrun, JS): after b-feeder (rank 1) enters as an ordinary owner, a-main (rank 0) was held at 0.4 m. Now `roomAhead` is Infinity (no step-start owner, rank 0). The co-entry still throws. Added: b-feeder is held by the step-start winner before any entry (0.4 m), an admission keeps the live line (0.4 m), and legacy (no ranking) keeps the live line (0.4 m).
  - "C-AF1: the native batch keeps an ordinary owner's region ..." (C++): the fixture with no step-start winner now throws (the co-entry no overrun explains) at 0 and 8 m/s instead of MERGE_QUEUE / handover. Mode 0 keeps MERGE_QUEUE with owner 1. Added the start-winner fixture (first job rank 0 and winner, second rank 1 with StartHeld 1, as the packer writes it): held at rest (MERGE_QUEUE, owner 1); at 8 m/s it overruns without taking the region (rank 1 does not outrank the owner's 0).
  - This replaces my round 3 note under C-AF2 (I kept the in-step test so C-AF1's ordinary owner could hold): C-AF3 rules it out, and in the world a vehicle that can reach a region this step is a ranked contender held by the step-start winner.

#### C-ON2 (T3-E (b)): per-pair attribution of a contact after a takeover
- Rule: a contact found by the I-5 taker check inherits the taker's exogenous onset only if the taker could not stop before the actual contact boundary at every step start from the takeover to the contact: discrete `canStopBefore(boundary - position, speed, capability, dt, 0, tol)` false each time, with that tick's capability. The boundary is the taker's position at the touch (the bisected last non-overlapping position). Otherwise the contact is model. Takers with a model onset are unchanged.
- State: `reserveRegions` records each vehicle's step-start [position, speed, capability]. For each exogenous taker the world keeps the list since its takeover (a takeover in the step starts a new list; a step with no recorded state ends it). It is exact-checkpoint state (`taker_history`, validated on restore).
- collisionCounts: a footprint pair that has a vehicle_contact event with an onset is counted by that onset, so events and counts read the same per-pair attribution. Pairs without such an event keep the previous rule.
- The takeover's merge_overrun keeps its exogenous onset (U8).
- Test "C-ON2: a takeover's exogenous onset ..." (corridor-merge-guard), exclusive zone, both orders, JS equals C++:
  - probe 5 (b-feeder at rest at 29.99 m; c-ramp at 14.9 m, 10 m/s): merge_overrun of c-ramp at 0 (exogenous), vehicle_contact at 15 (model; it was exogenous). collisionCounts with the footprint pair: model 1, exogenous 1.
  - unavoidable (hold line 5 m, c-ramp 0.1 m before it at 10 m/s, about 4.8 m to the contact, 12.5 m needed): merge_overrun at 0 (exogenous), vehicle_contact at 5 (exogenous); counts exogenous 2.
  - The existing path-conflict replay test (contact exogenous, counts exogenous 2) is unchanged.
- Test "C-ON2: exact checkpoints carry the taker history" (corridor-path-conflicts): the path takeover at step 8 puts cross's history in the checkpoint before its exogenous contact at 9. The history round-trips through a restore, and malformed rows throw.
- Limit found (existing, for the 7E inventory): an exact checkpoint of a U9 co-occupancy cannot be restored. The restore footprint validation refuses two bodies inside one merge region ("Overlapping merge zone footprints") or two opposing bodies inside one path region ("Opposing paths inside path conflict"), so a restore between a takeover and its contact is impossible in both kinds.
- Fails before: with the source changes reverted, both new merge-guard tests and the path checkpoint test fail (JS).

#### Native build and targeted results (commit A)
- $NB (worktree .verification/g27-p1b/nbuild) junction_core.node sha256 5cef5ac566a900a2c6b7ed7df62ae69928e03a232db5cbc7d971df9638007e82.
- 18 targeted files (round 3 list plus vd-queue-spillback), one at a time under thermal-run 12 82, in JS, native and pre-g27: 0 failures. corridor-merge-guard 49 (47 JS, 49 native), corridor-path-conflicts 18, corridor-g27-overrun 142/147 (the single marker is the existing todo).
## 7D: the incident onset rulings (C-IN1, C-IN2, C-IN3, C-58 state, C-R25b, C-R12a)

The reviewer located the cause of the probe finding above. The decision traffic carried the previous tick's `incidentClosed`. So on an incident's first tick the closure was labelled `closedGate:closure` (1.7a), and from the next tick `incidentGate:closure` (1.7b). The relabel changed the operand key, and `follow` dropped the infeasible mark. The later body overrun was model too, because `road_incident` is not a table 4 body reason. Everything below is "off" only.

### C-IN1 (a): the decision traffic's incident closures
In the road-update branch, `decisionTraffic.incidentClosed` is the new road's `byLane`, the same state that adds the incident lanes to `closed`. pre-g27 keeps the old object.

### C-IN1 (b): the incident mark
- An operand now carries its road incidents:
  - a body of reason `road_incident` carries `incident` and `incidents = [id]`;
  - an `incidentGate:closure` carries `incidents`, the ids that close its lane;
  - it carries `incident` only when one incident alone closes the lane.
- `markInfeasible(agent, key, incidents)` stores the incidents.
- `follow` keeps a mark with incidents across a key change, a relabel or a mask by another operand. It drops the mark when:
  - the agent stops;
  - the agent can stop before its nearest contact (no operand counts as stoppable);
  - none of its incidents is still in force.
- A mark without incidents keeps the 7B rule: it is dropped when the key changes.
- `onsetOf(agent, key, incident)` is exogenous when the key matches, or when the body's incident is one of the marked incidents. It never transfers to another constraint.
- The exact checkpoint writes a mark as `[id, key]`, or as `[id, key, incidents]` when it has incidents.

**Interpretation to confirm.** When several incidents close one lane, the gate's mark is kept for each of them. So their bodies inherit the exogenous onset, but each counts as its own collision (C-IN3, below). The ruling text names one incident instance. Without this, a car that could not stop at the closure would get a model onset for the body behind it.

### C-IN2: an incident region ahead
- `newTable4Instance` treats `leaderWaitReason:road_incident` as new only when all of these hold:
  - the incident id was not in force on the previous tick (`onsetFacts.incidents`);
  - the incident was not made by a model contact (1b-Y; `motion.contactIncidentIds`);
  - the previous tick's facts exist.
- "In force" means the incident has an occupied interval: a whole lane or a lane range. A "reported" or "restricted" row is not in force.
- Any road-incident row that first comes into force counts as an external input, whether a physics input or a scenario update. A later update of a row already in force (moved or widened) is not a first activation, so it stays model.
- The exact checkpoint carries `onset_facts.incidents` (sorted, only when not empty). A checkpoint without it restores the incidents in force on its road as existing ones.
- An overlap of the car is still C-58 under 1b-AA.

### C-IN3: one counting key
- When the operand has a unique `incident`, the overrun event gets `collision_key: "road_incident:<id>"`. This covers the gate overrun, the body overrun and the C-58 exposure collision. `other_id` is unchanged.
- `collisionPairs` and `collisionCounts` count against `collision_key` when it is present.
- In a key group, an exogenous event removes the model count for that key, so the group inherits the exogenous judgement. Events without a key count exactly as before.
- Both R24 events are kept, so `physicalOverruns` still counts 2.

### C-58 state
- `#exposureCollisions` ("agent|incident" strings) and the lane-keyed `#incidentGateLanes` are replaced by `#incidentPairs`, a map from agent id to a Set of incident ids.
- A pair is recorded by three events:
  - an overrun of an incident body;
  - an overrun of the closure of a lane that one incident alone closes;
  - a C-58 exposure collision.
- A cleared incident drops its pairs on the road update.
- The exact checkpoint field `incident_pairs` (`[[agent, [ids]]]`, sorted, present agents only) replaces `exposure_collisions` and `incident_gate_overruns`.
- `exposureCovered(pairs, contact, agent, incident)` no longer lets an old incident on a lane cover a new one.

### C-R25b
The lane-change target gate's yellow approach is now `{ capability: braking·r, front: targetPosition + half, speed: speed·r }`, where r = `zone.ratioAt(position − sourceOffset)`. The room terms keep the zone's maximum ratio and the envelope. In the C-R25a go case (ratio 1), yellow_go `distance_m` changes from 14.43 m (the envelope front) to 14.60 m (the observed front). The frames' observations are identical.

### C-R12a
`gateAhead(…, admission = true)` passes `admission` to `canReceive`, which adds no ahead reserve. This applies to the three admission queries with a request front: `queuedEntrySpeed`, the admission's yellow-commitment `hasSpace`, and the admission terms.

In a world scene the reserve's vehicles are always ahead of the request on its own path, so the request's room term binds first. The test is therefore a unit test on `gateAheadForTest`: room 25.3 m, need 24.63 m without the reserve and 30.96 m with it.

### Probe and case results (`INCIDENT_ONSET_CASES`, `LANE_CHANGE_RATIO_CASES` in corridor-g27-7d-cases.mjs)
| Case | fa6aeea "off" | now "off" |
| --- | --- | --- |
| gate (the reviewer's onset2 probe: east closes at tick 25, car 18.4 m out) | 1.7b model + 1.2 model; counts {model 2, exo 0} | 1.7b exogenous + 1.2 exogenous, one key; counts {0, 1, 1} |
| gateFirstTick (the closure appears on the crossing tick, 27) | **1.7a** (`closedGate`) exogenous + 1.2 model; {1, 1, 2} | 1.7b exogenous + 1.2 exogenous; {0, 1, 1} |
| region (no gate: the span fails 7.2 m ahead at 14 m/s) | 1.2 model; {1, 0, 1} | 1.2 exogenous; {0, 1, 1} |
| gateTwo (two incidents close east) | 1.7b model + 1.2 model; the second incident's exposure was hidden by the lane record; {2, 0, 2} | 1.7b exogenous (no key) + 1.2 span-loss exogenous + 1.2 slide exogenous (its exposure); {0, 3, 3} |
| gateStoppable (closure 60 m out) | none | none |
| regionStoppable (appears far ahead, then a second report moves it 13 m ahead) | 1.2 model | 1.2 model (the move is not a first activation) |
| leaderLeaves (rockfall in force from tick 1, hidden by a leader that takes the bypass) | 1.2 model | 1.2 model |

- Every "off" observation stream (positions, speeds) is identical to fa6aeea. Only event labels and counts changed.
- Every pre-g27 frame stream is byte-identical (sha of the JSON frames). This holds for these cases and for YELLOW, RESERVE, FOLLOWER_EXIT and LANE_CHANGE_YELLOW.
- JS = C++ frame by frame for all the new cases (the gate car is in the centered batch until its exposure).
- All 10 tests in the new file fail on fa6aeea.

**Model-onset collisions that remain by ruling.** regionStoppable and leaderLeaves each give one model-onset physical collision (1.2), as the ruling expects. leaderLeaves shows that a car does not see an incident past a leader that diverges. That is a perception limit of the model, not of the counting.

### Tests
- New: `research/corridor-g27-incident-onset.test.mjs`.
  - Units for the tracker, `newTable4Instance` and the counting key.
  - The seven world cases.
  - JS = C++.
  - The checkpoint (`onset_facts.incidents`, incident marks, a twin continuation, the fallback for a checkpoint without the field).
  - C-R25b (ratio 0.984 at the car, maximum 1.016): `capability = 4·r`, `speed = 12/1.016·0.984`, `distance = 100 − (target + half)` to 1e-9.
  - C-R12a.
- Updated in `corridor-g27-overrun.test.mjs`:
  - The C-58 exposure event now carries `collision_key`.
  - `exposureCoveredForTest` uses structured pairs, with new cases for a later incident on the same lane and for ids that contain "|".
  - The checkpoint test now uses `incident_pairs` (round trip, absent agent, validation).
  - The C-R25a go distance is now asserted equal to 100 − observed front (it was a range).

### Native build
The native core is unchanged by this step. `$NB/junction_core.node` was rebuilt at fa6aeea, sha256 `479b177f26d5c1de7eddf0e7e1a4e8c85c9ba10bed322a562ef231dbd4b0b4ad`.

### Targeted results (thermal-run 12 82, one file at a time)
| Mode | Files | Result |
| --- | --- | --- |
| JS | incident-onset 11 (10 pass, 1 native-only skipped), g27-overrun 142 (111 pass, 4 skipped, 27 todo), waiting-transfer 8, stop-setback 15, road-incidents 12, waiting-contention 7, g27-contact 11, g27-pedestrian 14, queue-discharge 15, merge-guard 43, path-conflicts 17, waiting-area 35, lane-change 62, lane-change-demo 1, lane-change-target-brake 4, world 16, controls 24, yellow-commitment 3, g27-invariants 14, exact-checkpoint 6, migration 10, bridge-settlement 3, landslide-deposit 8, pileup-response 5, physics-return 9, g15-admission 16, admission-hook 5, exploration-baseline 3 | 0 fail |
| native (`$NB`) | the same files plus native-core 21; g27-overrun 147 (120 pass, 27 todo); incident-onset 11 | 0 fail |
| `JUNCTION_BEHAVIOUR_LEGACY=pre-g27` JS | the same files as JS | 0 fail |
| `JUNCTION_BEHAVIOUR_LEGACY=pre-g27` native | native-core, g27-overrun, incident-onset, stop-setback, queue-discharge, road-incidents, lane-change, g15-admission | 0 fail |
| `JUNCTION_G27_INVARIANTS=throw` (JS) | incident-onset, g27-overrun, waiting-transfer, waiting-contention, road-incidents, stop-setback, lane-change, g27-contact, g15-admission | 0 fail |

## 7D round 3 review of aab9f44 (rulings after Codex codex-a-IN2: C-IN3a, C-IN2a, M-1 to M-3)

### C-IN3a: one collision key per live mark (review I-1)
- An overrun event now gets `collision_key: "road_incident:<id>#<markTick>"` only when the agent has a live incident mark that names that incident. `markTick` is the decision tick of the step that created the mark.
- So only the same car, the same incident and the same live mark share a key. The key covers the gate overrun, the body overrun and a C-58 exposure collision.
- With no live mark there is no key, so the event counts by its old pair. This applies, for example, to a C-58 exposure of a car without a mark, as in the 1b-AA test, whose event is back to its fa6aeea form.
- `collisionCounts` no longer deletes a model count under a shared key. All events under one key are exogenous by construction, and a later model collision with the same incident counts on its own.
- Incident marks now live in their own tracker map: `{ keys, incidents, tick }`. The exact checkpoint field is `overrun_episodes.incident_marks: [[id, keys, incidents, tick]]`.
- `infeasible` holds only `[id, key]` again, as at fa6aeea. A new mark without incidents no longer replaces an incident mark.

### C-IN2a: a moved or widened incident
- `onset_facts.extents` maps each incident in force to `[lane, from, until]`, one per lane it occupies. It is checkpointed (sorted, only when not empty); a checkpoint without it restores the road's extents.
- When the operand is the incident's body, the id was in force on the previous tick, and its extent changed, the update is an activation if both hold:
  - the lane of the new nearest start held an extent of the same id on the previous tick;
  - the car could stop before the old extent but cannot stop before the new one.
- Both extents are judged with the same step-start front, speed and this tick's capability.
- It is not an activation when either extent covers the car (C-58), for a model-made (contact) incident, when there is no extent change (the car's own approach, a leader that moves away), or on another lane.

### Minors
- **M-1.** A marked incident is judged on its own room when it has one ahead: the entry of a lane it closes on the route, or its occupied interval on the route (0 if it covers the car). The nearest-contact term is used only when it has none. Each incident leaves the mark on its own; the mark ends with its last incident. The room is computed in JS from the step-start state, so both backends use the same value.
- **M-2.** `markInfeasible` with incidents merges into a live incident mark: keys and incidents are added, and the tick is kept.
- **M-3.** `restoreSnapshot` type-checks `infeasible` rows (`[id, string key]`) and `incident_marks` rows (`[id, non-empty string keys, non-empty string incidents, integer tick]`), and rejects bad rows.

### Case results (now, "off")
| Case | aab9f44 | now |
| --- | --- | --- |
| gate / gateFirstTick | one key `road_incident:span-loss`; {0, 1, 1} | key `…#24` / `…#26`; {0, 1, 1} |
| region | exogenous | exogenous, key `…#3` |
| gateTwo | {0, 3, 3} | {0, 3, 3}, keys `span-loss#24`, `slide#24` (both bodies under the closure's mark) |
| regionStoppable (rockfall moved from span 30–40 m to span 0–10 m, 13 m ahead) | model; {1, 0, 1} | **exogenous** (C-IN2a); {0, 1, 1} |
| regionMovedStoppable (new: moved only to span 20–30 m) | — | no overrun, the car stops before it |
| leaderLeaves | model, key `road_incident:rock`; {1, 0, 1} | model, no key; {1, 0, 1} |
| gateStoppable | none | none |

- Every pre-g27 frame stream is byte-identical to fa6aeea, for these cases and for YELLOW, RESERVE, FOLLOWER_EXIT and LANE_CHANGE_YELLOW.
- Every "off" observation stream is identical to fa6aeea.
- JS = C++ for all incident and ratio cases.

### Tests
- `corridor-g27-incident-onset.test.mjs`:
  - The tracker test now uses mark ticks, `incidentMarkTick` and M-1 (own room against the nearest term).
  - New M-2 and M-3 tests.
  - The C-IN3 unit test is replaced by C-IN3a: one mark gives 1 exogenous collision; after the mark ends, a model hit on the same incident gives {model 1, exogenous 1, total 2}; a second mark gives a second key.
  - The world cases use the tick keys.
  - regionStoppable is now exogenous, with the old and new extents checked by `canStopBefore` from the tick-13 front and speed.
  - regionMovedStoppable is new.
  - The checkpoint test now covers `extents`, `incident_marks` with their tick, the restore of a checkpoint that lacks both, and the validation errors.
- `corridor-g27-overrun.test.mjs`: the C-58 exposure event (a car with no mark) has no `collision_key`, as at fa6aeea.

### Targeted results (thermal-run 12 82, one file at a time)
| Mode | Files | Result |
| --- | --- | --- |
| JS | incident-onset 13 (12 pass, 1 native-only skipped), g27-overrun 142 (111 pass, 4 skipped, 27 todo), and the 26 other files of the previous section | 0 fail |
| native (`$NB`, unchanged: sha256 `479b177f…b4ad`) | the same files plus native-core 21; g27-overrun 120 pass, 27 todo; incident-onset 13 | 0 fail |
| `JUNCTION_BEHAVIOUR_LEGACY=pre-g27` JS | the same files as JS | 0 fail |
| `JUNCTION_BEHAVIOUR_LEGACY=pre-g27` native | native-core, g27-overrun, incident-onset, stop-setback, queue-discharge, road-incidents, lane-change, g15-admission | 0 fail |
| `JUNCTION_G27_INVARIANTS=throw` (JS) | incident-onset, g27-overrun, waiting-transfer, waiting-contention, road-incidents, stop-setback, lane-change, g27-contact, g15-admission | 0 fail |

## 7C fixer P, review round 2 (after e58037c): C-1, C-AL3, M-a, M-d

### Engine ("off" only)
- **C-1 (the C-AK1 deadlock).**
  - Fix (a), `advanceColumn`: a step into a band the walker is not in, whose crossing a vehicle body blocks, holds at the band edge (`band.start - HALF_BODY_M`). The walker is then held outside the path because entry is unsafe, so it counts as a gap hold (`gapHeld`) and does not lock the movement.
  - Deviation: the check looks ahead to the pose where the body has left the band. The walker in the review's `dead.mjs` entered the declared band one tick before the body cut (path entry 7.86).
  - Fix (b), admission: a walker whose start pose touches a vehicle body is refused (`touchesVehicle`).
  - The review's `dead.mjs` (crosswalk x 57/58/59) and `adm.mjs` now complete: the car leaves at 201, the walker at 211 and 206.
- **I-1, then ruling C-AL3 (option A).**
  - What b8ee07e built (lock only for a walker in the path band, or one that passed the gap this tick) was reverted. It caused a T3: in corridor-mixed-junction queued-filtering, a turning car's corner hit a walker held at the `right` band edge (model-onset `vehicle_contact`, then a permanent deadlock); in corridor-right-turn-on-red-demo, one swept car/pedestrian overlap each in california-circular and quebec-unrestricted.
  - Restored: the e58037c lock (an admitted walker locks the whole movement anywhere on the crosswalk, unless held by the gap judgement or by C-1).
  - Removed: the pending-request term (`mayStart && !startHeld`). A pending request does not lock.
  - Test: "C-AL3: a pending (not yet admitted) request ... does not lock the car". It fails with the term restored.
- **M-a.** `stopWalker` caps the walker at the stopped fraction of its whole step (`stepTo`) and clamps its column followers to the spacing. The world's contact loop judges later cars against the stopped fraction. There is no dedicated test: I did not build a two-car contact in one tick.
- **M-d.** The waiting-area I-2 test sorts only the request and spawn rows and keeps the exact order of the others.

### T2 movers
- **side50, side52 (C-1).** The runner now waits at the band edge. When the car has passed, it enters the band, and its lock closes the movement entry ahead of the car. Result: one line-only `pedestrian_crossing_overrun` per run (model onset, not physical, not counted, tick 12). There is no contact and no overlap.
- **The C-AK1 under-car test.** The walker holds at y −1.25, the band edge; before, it held at the car's side, −1.14.
- **No other movers.** All of b8ee07e's I-1 twins were undone, and the originals are back as at e58037c: crosswalk-weather, emergency-integration, japan-moped-turn, stop-compliance, controls, waiting-area parallel-walk, amit field map and roundabout crossing.

### Inventory: line-only overruns (C-D3, 7E; C-AL4, LINEJUDGE, not adopted)
These counts were taken after the revert. Every event is a model-onset `pedestrian_crossing_overrun`, not physical and not counted.

| Case | Runs with events | Same as e58037c? |
| --- | --- | --- |
| C-AL2 curb grid | 6 of 48 (pinned in the test) | yes |
| Two-car whole (review `two.mjs`) | 6 of 49 | yes |
| Two-car narrow | 1 of 49 | yes |
| side50, side52 | 1 each | new from C-1 |
| Crossing-approach late preview, normal run (`traffic-crossing-approach` "(g27-1b)" twin) | 1 of 1 (pinned in the test) | yes. First read on g27-1b at d995690 |

**The crossing-approach row (integration at d995690).**
- **Bisect.** `brakes` is empty on e58037c, 8342dbb and ba80649. It first contains the event at 9bf02a6, 7D's R28 consumer change: `runPedestrianZebra` collects `isCannotStopEvent` instead of `safety_brake`. The event then stays identical through fa6aeea, 7b9c13f, cbdb84a and d995690. On e58037c, a scratch copy with only that filter patched in shows the same event, field for field. The P branch still has the old filter, so its twin's `normal.brakes.length === 0` held.
- **Verdict.** This is case (b): a correct line-only event, newly read.
  - Step start: `contact_room_m` 0.0013 m at 0.80 m/s with capability 4 m/s².
  - The front at the step start is s 95.1837 + 2.315 = 97.4987, the end of lane `in`.
  - The observer's entry time (6.652 s) lies inside tick 135's step (6.65 to 6.70 s), so the front does cross the line.
  - The walker steps in at 6.875 s, and the swept overlap is 0.
  - JS equals C++ bit for bit, and trajectories, gates and completion times are unchanged.
- **Test.** The "(g27-1b)" twin pins the exact event. The pre-g27 original is unchanged.

### Recorded for 7E
- **M-b.** `resume()` has no vehicle-body check.
- **M-c.** Lane changers are skipped by the contact sweep.
- **Option B (7E/G26).** Use the vehicle's real swept footprint on curved movements for the walker hold edge and for the car's sweep against walker bodies. A rectangle on a curve overhangs the road-occupancy corridor that `movementPathHits` and the 1b-AI occupancy use. Acceptance cases:
  - corridor-mixed-junction queued-filtering with I-1 applied: no `vehicle_contact` between walker-3 and wave-0-2, and 49/49 vehicles, 4/4 walkers.
  - corridor-right-turn-on-red-demo california-circular and quebec-unrestricted: 0 swept car/pedestrian overlap intervals.

### C-PI3: a physics-confirmed car-person contact is one incident and one counted collision ("off")
- **Engine** (`research/corridor-world.mjs`).
  - `#confirmPersonContacts` runs on the step's physics feed, before vehicles and walkers are taken over. It handles each external `contact` of kind `pedestrian` between a corridor vehicle and a crosswalk walker, once per pair, in pair-key order.
  - It opens the pair's contact incident through the same entry as the world's sweep: `#openContactIncident`, which is extracted unchanged from `#applyContacts`. The incident carries the walker's body and the physics contact point, and its `vehicle_contact` event has `source: "external_physics"`.
  - It counts one collision through the pair's overrun episode: a `pedestrian_overrun` with `confirmed_by: "external_physics"`, physical, counts_as_collision. The onset is the pair's runner judgement (`runnerOnsets`, C-ON1 I-4): exogenous when the car could not stop at the runner's first constraint, otherwise model (1b-AJ).
  - A pair that already has a contact incident (the world's sweep found it, or an earlier physics contact) is neither opened nor counted again. A later world overrun of the same pair meets the open episode.
- **Runner twins** (`RUNNER_IMPACT`). Every twin expects:
  - one physics contact and no contact found by the world's sweep;
  - one physics incident with an exogenous onset, and one takeover;
  - collisionCounts {model 0, exogenous 1, total 1}.
- **Scene clearance.** The 1506 and 1507/1513 demos clear the incident with the crash participants (`cleared_road_incidents`, "off" only).
- **T2 movers.**
  - 1507/1513 planar: the follower exits at 334 instead of 326, because the incident closes its lane until the scene is cleared.
  - corridor-pedestrian-physics "same ID" test: twinned. The scripted contact (the car 33 m short of a walker who is not a runner) now opens an incident and counts **one model collision**: the onset follows 1b-AJ, and the contact itself is scripted. The car waits 96 ticks for the incident (`road_failure`) instead of waiting for the landed walker (`pedestrian_crossing`). The clearance clears the incident.
- **New tests.**
  - Dedup: a physics contact of the pair the world already opened at tick 9 adds no incident and no count. The test fails without the dedup.
  - The twins' `RUNNER_IMPACT`.
- **Package.** `physics/impact-effects-package.mjs` clears the incident with the crash scene at CLEAR_TICK ("off").

### C-PI2: stopped, because the R35 restore path cannot build this initial state
- **What C-PI2 asks for.** package-pedestrian-kinematics and `physics/ragdoll-check.mjs` should build a not-yet-touching initial state, through the R35 restore path, in which the vehicle can no longer stop. The impact speed must equal the 「撞擊車速」 option, for car and truck across 5–90 km/h. Export and replay must carry the same state.
- **Why the restore path cannot do it.** `CorridorWorld.restoreFlow` and `restoreExactFlow` both require `supportsMigration`. That excludes synchronous boundary exchange and crosswalk walkers. The package's scene (`createDisabledVehicleDemoScene`) has both.
  - Probe: `restoreFlow` throws "Corridor scenario does not support flow migration" with walkers, and again with the walkers removed.
  - Restore carries vehicles only; there is no walker restore.
  - A package replays from reset plus `actions.jsonl` (`corridor-cli.mjs`, Studio). There is no initial-state field.
- **Why the runner scene cannot do it either.** The runner's body enters the car's lane occupancy as soon as it steps off the kerb (lane edge y 5.25, kerb 5.5). The car then brakes for about 0.75 s before the walker reaches the car's side (1b-AI), so the speed at contact cannot equal the option.
- **Options (need a ruling).**
  - (a) Extend R35 restore: walkers (crosswalk, station, direction, speed) and synchronous boundary scenes, plus an initial-state field in the package format and in CLI/Studio replay. This is engine, package and Studio work.
  - (b) Use I4 `oracleEntry` admission. It is diagnostic-only by validation (`field-replay-oracle-v1 is diagnostic only`).
  - (c) Use R35's exogenous-onset mechanism: a physics pedestrian-incident arrival placed half a step ahead of the cruising vehicle, in the same step that physics takes over. The speed just before contact is then the option exactly, and replay already carries it through `actions.jsonl`. C-PI3 would need to count a contact with an incident person, not only with a crosswalk walker.
- **Kept meanwhile.** The C-PI1 runner case at 40 km/h for every front, which checks 1b-AJ at the first constraint. Below about 24 km/h the run still throws. ragdoll-check is unchanged.

## 7C fixer P, round 3 (after b5ff625): C-PI2b, C-PI3a, the C-1 variant and the x 59.9 contact

### C-PI2b: option (c), the R35 exogenous pedestrian entry ("off")
- **Package.** `physics/impact-effects-package.mjs` defaults to `person_entry: "incident"` in "off". The crosswalk has no walker. The vehicle enters at tick 1 at the chosen speed and cruises.
- **Takeover step.** This is the first step whose start has the front within one step of the crosswalk (x 48 − 0.25). In it:
  - a `pedestrian_incident_arrivals` row (4 keys, `source_edge_id: "kerb"`) places the walking person (1.2 m/s across the lane) on the vehicle's lane centre line, just ahead of the front;
  - the x position is solved from one probe of `PedestrianImpact`, so that the model's first contact (`contactTime`) falls at mid-step. The solve uses the pose the row carries, rounded to 4 decimals;
  - the same step carries the person's moving pose, the vehicle's `physics.moving` row and the computed contact (`target-step` basis).
- **New summary fields.** `entry_tick`, `entry_position_m`, `impact_speed_kmh` (the vehicle's speed at first contact) and `collisions`. Their result-json units are declared: model, exogenous and total are counts.
- **Guards.** The run throws if the model misses the person or reports the contact after the entry step. C-PI3 pairs a vehicle still under the world.
- **Measured.** car and truck at every integer km/h from 5 to 90, and suv and van every 5 km/h:
  - `impact_speed_kmh` equals the option;
  - the contact is in the entry step;
  - `collisions` are {model 0, exogenous 1, total 1};
  - the person settles.
- **Runner case and pre-g27.** The C-PI1 runner design stays as `person_entry: "runner"`, the one runner test at 40 km/h; it still throws at 5 km/h. pre-g27 keeps the crosswalk walker path unchanged.
- **ragdoll-check.** The 5–90 sweep passes in "off" and in pre-g27. In "off" it also checks that `impact_speed_kmh` equals the option and that exactly one exogenous collision is counted.
- **Tests** (`corridor-pedestrian-physics.test.mjs`):
  - the C-PI2b sweep: car and truck at 14 speeds from 5 to 90, plus van front and back facings at 90;
  - export plus `corridor-cli --actions` replay for car 5 and truck 90: two replays byte-identical, one exogenous collision, the same contact time and speed;
  - C-PI3a (see below).

### C-PI3a: onset by source; C-PI3 for incident persons
- **Onset.** `#confirmPersonContacts` sets `onset: "exogenous"` for every external physics contact it opens.
  - The script injects the contact; the world geometry did not produce it.
  - A contact the world produced already holds the pair's incident in `#contactIncidents` and is skipped, as before.
  - The pair's runner judgement (`#runnerOnsets`) no longer decides this onset. It still decides the world's own runner contacts (1b-AJ, C-ON1 I-4).
- **Incident persons.** People now include physics pedestrians that came from `pedestrian_incident_arrivals` (they carry `incidentOrigin`), arriving this step or earlier. Their projected body gives the lane ranges.
- **Count.** Once per pair, with the class leaderWaitReason:pedestrian_crossing. That is the reason the world gives a physics pedestrian it follows (`road_pedestrian`), so no new class row is needed.
- **T2, "off" only.** The "same ID" twin keeps its scene. It now expects `vehicle_contact` and `pedestrian_overrun` with onset exogenous and collisionCounts {model 0, exogenous 1, total 1}; before, model 1. It also expects exactly one `vehicle_contact` over the run (same-ID dedup).
- **Separate case.** After the (c) entry, `PedestrianImpact` is solved independently from the world's step-start car state and the entered pose. The world's contact event has the same time (ns), point and closing speed, and opens `vehicle_contact` plus `pedestrian_overrun`, both exogenous, plus `pedestrian_incident_admitted`.

### Review P C-1 variant (CRITICAL): a walker held by a vehicle body never locks that vehicle's movement ("off")
- **Case.** Reviewer dead2: crosswalk at x 57, declared band [5, 13] (y −4 to 4), car from s 10 at 10 m/s, red until 150.
  - The walker entered the wide band outside the car's path and reached the car's side inside the band.
  - The car body held it (C-AK1), and protectBands kept the movement locked. Both waited forever.
- **Rule** (`corridor-crossings.mjs` advanceColumn). For each band whose movement is on the remaining route of a body that cuts the step:
  - "cuts the step" is judged per body (`vehicleBodyLimit([body]) < gapped`); "remaining" means a movement whose exit is beyond the body's rear (`vehicleBodies[].movements`);
  - if the walker's post-step body is outside that band's path region (tolerance 1e-8), the band is not protected by this walker, and the walker is marked `gapHeld` for its movement.
- **Consequence needed for the rule to hold** (bandLimit). The vehicle may now commit while the walker is in the declared band but wholly outside the vehicle's path region.
  - Before, that state was impossible, and the code asserted it ("Pedestrian and committed vehicle share band").
  - In "off" the walker now holds at the path region's edge (`path.entry`, the C-AL1 boundary) and does not lock the movement (`pathHeld`). A walker beyond the region walks on.
  - This branch comes after the explained-overrun branch (1b-AL, P-Q4), which is unchanged. It only replaces the throw.
  - **Flagged for confirmation:** it is the C-AL1 edge applied to a committed vehicle. It is not a new value.
- **Test.** `wideBand` named run: car despawns at 251, walker at 260, no overlap, the car never waits for the walker and leaves on tick 151. The walker waits at y −1.14 from tick 58 until the car has left the movement.

### Review P x 59.9 (T3, pre-existing at e58037c and b0759d3): a model physical contact, fixed by applying 1b-AL to the path-region entry
- **Case.** Crosswalk at x 59.9, straddling the stop line, with the same band.
  - The walker was accepted at the declared band's entry, while the car was far.
  - It then stepped from the band into the car's path region with no judgement. In gapLimit, `intersectsBand(from, from, band)` skipped any walker already in the joined band.
  - The car (front 59.0, 2.85 m/s) could not stop: a model `pedestrian_overrun` plus `vehicle_contact` at tick 61.
- **Fix (gapLimit).** A walker in the declared band whose body is still wholly outside the movement's path region (`from <= path.entry`) is judged again (1b-AL, `judgedPosition`) when its step would put its body into the region. A refused step holds at `path.entry`. Nothing else changed.
- **Test.** `lineBand` named run: no contact, no overlap, despawns at 251 and 260. The walker waits outside the path (y −1.14) while the car is still braking (ticks 58–66), until the car has stopped and gone.
- **Reviewer grids** (grid.mjs 360 configs, gridw.mjs 180 configs, "off"): 0 bad after both fixes.

### Verification (after 77938fa)
- **JS.** 56 files: 579 pass. The only failure is scenario-generator, as at e58037c.
- **Native** (NB a9d84b80…; no C++ change): 23 files, 335/335.
- **pre-g27.** 23 files, 326/326.
- **result-coverage** with RESULT_SWEEP=package-pedestrian-impact,package-planar-pedestrian,package-pedestrian-kinematics: 2/2 in JS, and 2/2 in pre-g27.
- **ragdoll-check.** All checks pass, in "off" and in pre-g27.
- **Scene hashes against e58037c** (rev7cP hash set): pre-g27 identical and "off" identical.
- **The package under pre-g27** (car, truck, suv at 5, 17, 40, 90 km/h: actions, sidecar and summary): identical.
- **Reviewer grids:** 0 bad.
### 7C fixer Q part 5 (on 22ef1b4): C-AQ4, the C-AF3 fixture
C-AQ3 (ab51554) was dropped. This part rebuilds its trigger and priority under C-AQ4.

#### C-AQ4 (replaces C-AQ3), approach_following: the taker stops clear of the priority body's path
- Trigger and priority are unchanged from C-AQ3:
  - trigger: the step-start owner took the region by overrunning and has not crossed its own seam, while another approach's body occupies the region and has not cleared its seam by the owner's gap;
  - priority: the body most advanced towards its own seam, then the lower id;
  - the convergence sweep (C-OR1) belongs to the seam priority.
- Braking target (`clearancePoint`, corridor-merge-guard), built like the C-AL1 walker boundary:
  - the yielding taker's front stops where its whole body stays clear of the priority body's remaining swept path through the merge;
  - the path is the priority's poses from its step-start position until its rear is a taker standstill gap past its own seam (the C-AQ2 release);
  - poses are sampled every half body, plus one each side of every route part boundary, because a polyline corner turns the body;
  - the taker's poses are sampled forward every half body, and the first touching pose is bisected (40 iterations);
  - the target is capped at the seam;
  - if the taker's body already touches that path, or the point cannot be reached with this tick's capability braking (canStopBefore, tau = 0), it gets no line.
- The overlap test is planar, the same as the I-5 contact check (snapshot, footprint, footprintsOverlap, z within 1.5 m). The world passes it to `planRanks`. A restored local s describes only the step-start pose, so it is dropped for any other trial position.
- The JS line goes to C++ in the existing SeamLine column, so the native binary is unchanged.
- Probe 5 (b-feeder at rest, front 29.99 m): c-ramp's clear front is 27.685 m (its body clears b-feeder's turn into out), reachable from step 1 (15.86 m at 9.6 m/s). After the release the line follows b-feeder's shrinking path (29.11 m) until the C-AQ2 release.
- C-AF3 probe in approach_following: b-feeder (the taker) gets 29.11 m, clear of a-main's path. Both complete without contact.
- Every case below reached a clear point, so the "no clear point" branch never ran.
- Test "C-AQ4: an overrunning taker stops clear ..." (both orders, JS equals C++):
  - probe 5 held 60 steps, and b-feeder at rest at 29.99, 25 and 20 m, released at step 40;
  - in each: the only overrun is c-ramp's exogenous merge_overrun at 0, c-ramp owns the region from step 1, no model-onset physical overrun, footprint audit 0 pairs, both complete after a release;
  - the C-AQ2 three-approach scene keeps footprint audit 0 pairs;
  - with the target reset to the seam (C-AQ3), the test fails.

  Footprint audit, probe 5 released at step 40:

  | b-feeder at rest | C-AQ3 (dropped) | C-AQ4 |
  |---|---|---|
  | 29.99 m | model contact at 40 | no contact; both complete (132, 148) |
  | 25 m | model contact at 59 | no contact; both complete (137, 159) |
  | 20 m | model contact at 68 | no contact; both complete (142, 166) |

- The C-AQ3 priority unit test is kept, renamed C-AQ4. Without the geometry callback the guard falls back to the seams, so it checks the priority alone. The "C-AQ3 open" todo is removed.

#### C-AF3 fixture
- The pass test now uses a stoppable b-feeder (front 12 m, 4 m/s): three modes, both orders, the frame and owner comparison, JS equals C++. a-main enters at 0, b-feeder at 25, there is no overrun, and both complete.
- Finding: this fixture does not fail with C-AF3 reverted, and no stoppable fixture in this scene family does. On the round 3 code I scanned a-main front 12 to 14.6 m at 2 to 10 m/s and b-feeder front 5 to 13 m at 1 to 9 m/s, in all three modes:
  - no order dependence appears when b-feeder can stop at step 0 (canStopBefore at capability);
  - every order-dependent case starts with b-feeder unable to stop.
  - The likely reason: yieldCaps already caps a stoppable b-feeder at step 0, so the extra live-owner line changes nothing.
- So the discriminator is a separate pass test on the original scene, "C-AF3: an unstoppable unranked rival gets the same frames ...". It asserts only order independence and JS equals C++ in three modes, and it fails with C-AF3 reverted.
- The original scene's outcome is the todo "C-AF3 diagnostic ..." (T3; not a pass condition).
- Analysis of its step-19 model contact (exclusive, predictive_zipper):
  - b-feeder cannot stop at step 0, but no constraint is in force for it at step 0: it is unranked, there is no step-start owner, and the live owner is no longer read. So its step-3 merge_overrun is model (restoreFlow, table 4.8).
  - It takes the region from a-main (U9, corridor-merge-guard.mjs:819).
  - a-main, the old owner, is then held by the new step-start owner at the exclusive target region's start, which is its own seam (the target-lane region, corridor-merge-guard.mjs:166, held at roomAhead :733). Its room shrinks from 11.4 m at step 3 to 0 (queue) at 17.
  - b-feeder, the owner, has no line. Its body meets a-main's at the merge point at step 19.
  - Avoidable: at step 4 b-feeder was 13.4 m from the merge at 9 m/s and needed about 10.6 m.
  - C-AQ4 covers it only in approach_following: b-feeder yields to a-main's body and both complete. In exclusive and predictive_zipper, the C-AQ3 trigger needs approach-following seams, so no existing rule covers it. Extending C-AQ4's trigger and clearance point to those zones would need a ruling.
- Fails before:
  - with the target reset to the seam, the C-AQ4 test fails;
  - with C-AF3's roomAhead line reverted, the order-only C-AF3 test fails, while the stoppable fixture passes (as the scan predicts).

#### Native build and targeted results (part 5)
- $NB rebuilt on 22ef1b4: junction_core.node sha256 5cef5ac566a900a2c6b7ed7df62ae69928e03a232db5cbc7d971df9638007e82 (unchanged; C-AQ4 needs no C++ change).
- 18 targeted files, one at a time under thermal-run 12 82, in JS, native and pre-g27: 0 failures.
  - corridor-merge-guard: 53 tests, 0 failures. Its one marker is the C-AF3 diagnostic todo.
  - corridor-g27-overrun: its one marker is the existing todo.

### 7C fixer Q part 6 (on 0a8931d): C-AQ5, C-AQ4 extended to exclusive and predictive_zipper
- Trigger, priority and clearance point are the C-AQ3/C-AQ4 ones, now for every zone mode (corridor-merge-guard.mjs `planYields`, from the step-start snapshot):
  - an owner that took the region by overrunning and whose front has not crossed its own seam yields to the most advanced body of another approach that is inside the region (front past its entry line) and has not cleared its seam by the owner's standstill gap;
  - the seam of each vehicle is its path-to-target-lane boundary (an exclusive or zipper approach region ends at the seam; approach_following keeps region end less the outlet clearance);
  - the braking target is the whole-body clearance point (`clearancePoint`), at this tick's capability; none when it cannot be reached.
- `planYields` now runs in the world before the zipper planner (`planRanks` runs it itself when it was not called, as in the guard unit tests). approach_following is unchanged: the same frames as part 5 (hashes equal in the probes).
- EXCLUSIVE and PREDICTIVE_ZIPPER, while the taker has a reachable clearance point:
  - the taker gets its clearance point as its line (the SeamLine column);
  - the step-start owner's hold on the priority body (at the target-lane region start, its own seam) is lifted. The packed StartHeld column is now 0 (free), 1 (held) or 2 (lifted): C++ holds only on 1 and, like JS `reserve`, tolerates the lifted body's entry into the rest of the region with the owner keeping the reservation (U9). Closures, entry denials, gates and downstream space are separate holds and still apply;
  - the priority body is the C-OR1 sweep (as in C-AQ4).
- Without a reachable clearance point the taker cannot yield: it keeps going first (owner hold, C-OR1 sweep and zipper forecast stay the owner's) and C-ON2 classifies what follows. A first version that switched the sweep to the priority body even then was order dependent (hold 5 m, c-ramp front 24.9 m: b-feeder's wait reason differed by input order); fixed before commit.
- PREDICTIVE_ZIPPER: the release forecast (CLEARING_OWNER) is recorded for the body that goes first, the priority body, not the yielding taker. The alternation is unchanged (the existing rear-clear record).

#### Results (C-AQ5)
| Scene | Before (0a8931d) | C-AQ5 |
|---|---|---|
| Probe 5, exclusive and predictive_zipper, b-feeder held 60 steps | model contact at 15 | no contact; c-ramp waits clear of the merge |
| Probe 5 released at 40 from 29.99 / 25 / 20 m (both modes) | contact at 15 (29.99); no contact (25, 20) | no contact; both complete (132, 148), (137, 159), (142, 166) |
| C-AF3 scene (a-main 14.6 m, b-feeder 12 m, both 10 m/s), exclusive and predictive_zipper | model contact at 19 | no contact; both complete (87, 103) |
| The same with a third car on the ramp (zipper, front 5 m at 10 m/s / 8 m at 6 m/s; scratch only) | contact at 19, and order dependent at 5 m | no contact, order independent, JS equals C++ |

- The C-AF3 scene: b-feeder's clearance point is 29.11 m, reachable from step 4 (13.35 m ahead at 8.8 m/s, capability 4 m/s2); a-main never brakes.
- Every case above: both input orders give the same frames, JS equals C++, the footprint audit has 0 pairs.

#### Tests
- "C-AF3/C-AQ5: the unstoppable rival's takeover ends in no contact in every mode" replaces the T3 diagnostic todo: three modes, both orders, key events (the model merge_overrun at 3 stays), audit 0, both complete, JS equals C++.
- "C-AQ5: in exclusive and predictive_zipper zones an overrunning taker stops clear ...": probe 5 held and its three releases, both modes, the C-AQ4 assertions.
- "C-AQ5: the lifted hold, the taker's clearance line and the zipper release forecast ...": guard unit test (lifted hold and taker line with a reachable point; hold kept and no line without; the zipper forecast is the priority body's).
- C-ON2 "avoidable" fixture moved: probe 5 (hold 15 m) is now contact-free, so the avoidable pair is probe 5 with a 14 m hold line and c-ramp 0.1 m before it (front 15.9 m). Same assertions: exogenous merge_overrun at 0, model contact at 14, counts {model 1, exogenous 1}.
- The C-AQ4 tests (and their C-AQ2 audit) are unchanged and pass.
- Fails before: with the C-AQ5 trigger reverted to approach_following only, the three C-AQ5 tests fail (the C-AF3 scene's contact at 19 returns); with only the zipper forecast reverted, the unit test fails.

#### No clear point (reported, pre-existing, every mode)
- A band of scenes where the taker's whole-body clearance point is out of reach at the takeover step while the contact boundary (about 0.9 m further on) is not: the taker gets no line, accelerates on and meets the priority body. C-ON2 classifies the contact model.
- Scan (exclusive; b-feeder held at 29.99 m; c-ramp at 10 m/s just before the hold line): model contacts at hold 8 to 14 m, e.g. hold 14 m / front 15.9 m (contact at 14), hold 12 m / front 16 m (overrun at 2, contact at 14; at step 2 the point is 10.35 m ahead at 8.8 m/s, out of reach at 4 m/s2). Hold 5 to 7 m: unavoidable, exogenous. Hold 15 m: no contact.
- The same contacts occur at 0a8931d and in approach_following (C-AQ4): not introduced here. Closing it would need a fallback target (for example the contact boundary, or the hardest stop) when the clearance point cannot be reached: a ruling.

#### Native build and targeted results (part 6)
- C++ change: StartHeld 2 (hold only on 1; the lifted body's entry tolerated) in native/core/longitudinal.cpp, and the merge row validator accepts 0 to 2 (node_binding.cpp). Without it the C-AF3 scene in exclusive threw "Unable to advance centered road batch" at 15 (a-main entering the target-lane region).
- $NB rebuilt on this branch: junction_core.node sha256 3a9572403de99be5b00c8cdaf12b533cac335e9c1daf1f79c450a37fb3be80fc.
- 18 targeted files, one at a time under thermal-run 12 82, in JS, native and pre-g27: 0 failures (corridor-merge-guard 55 tests, no todo left; corridor-g27-overrun keeps its one existing todo).

### 7C fixer Q part 7 (on 06557e9): review C1, C-AQ6, fixtures

#### Review C1: a moving step-start owner on the takeover tick
- Reproduced: exclusive and predictive_zipper, hold 15 m, c-ramp 0.1 m before the hold line at 10 m/s; b-feeder the step-start owner at 29.6 m / 5 m/s, 29.2 m / 8 m/s, or at rest uncapped at 29.99 m. Forward order ran; reversed threw (JS "Overlapping merge zone footprints for out: c-ramp, b-feeder"). approach_following did not throw (its approach region runs across the seam, so b-feeder was already inside it).
- Contact consequence: none. The forward runs (and now both orders) have footprint audit 0 pairs and both cars complete; the forward frames are unchanged by the fix (identical hashes).
- Fix (as accepted): in `reserve` (JS) and the C++ batch (longitudinal.cpp), a co-entry that is not itself an overrun is tolerated when the step-start snapshot did not hold the entering vehicle (JS `!startHeld`, C++ StartHeld != 1) and the live owner took the region by overrunning; the in-step owner keeps the reservation; every other co-entry still throws. Given the step-start hold, an overrunning live owner met by an unheld vehicle can only be one that took the region in this step (the earlier-tick case is handled by the rank displacement or the step-start hold), so the two backends use the same test without new state.
- Test "Review C1: a moving step-start owner and an overrunning taker ...": three modes, the three b-feeder states, both orders, the frames and owners equal, only c-ramp's exogenous merge_overrun at 0, audit 0, both complete, JS equals C++. Fails (the throw) with the JS tolerance reverted.

#### C-AQ6: the fallback stop target
- `planYields`: when the clearance point (C-AQ4) cannot be reached, `contactBoundary` finds the front position on the taker's route where its body first touches the priority body at its step-start pose (searched to a priority body length past the seam). Reachable (canStopBefore, capability, tau = 0): that is the taker's line. Not reachable (or already touching): the taker brakes at capability through a merge yield speed cap of 0 (`yieldBrakes`, merged into the world's mergeYieldCaps, read by JS and C++), with no position line. No touch ahead: no line. Re-evaluated every step; the clearance point takes over again when it can be reached.
- The trigger also covers a taker whose front has crossed its seam while its rear has not (the contact boundary can lie past the seam, 30.01 m in probe 5); there only the fallback applies and the priority is unchanged. The fallback line binds in any region of the target that the front is still inside (`front >= start`, `front < end`), the window C++ visits.
- Without a reachable clearance point the taker still goes first: the owner's hold on the priority body is not lifted, and the C-OR1 sweep and the zipper forecast stay the owner's (the C-AQ5 decisions apply only to a clearance point).
- JS = C++ fix found on the way: the C-AQ5 exclusive/zipper clearance window was `front <= region.end + tolerance`, but C++ skips a region the front has reached (`front >= until - tolerance`); a taker exactly at its seam then had a line in JS only (4 of 726 scan cases differed). Both now use `front < region.end - tolerance`.

#### C-AQ6 scan (726 cases)
- Probe 5, every mode; b-feeder held at rest at 29.99 m or 25 m (cap for 30 steps, 30 steps); c-ramp at 10 m/s, 0.1 to 5 m before hold lines of 5 to 15 m; both input orders; JS and C++.

| | 06557e9 | C-AQ6 |
|---|---|---|
| model-onset contacts | 75 (25 per mode, b-feeder at 29.99 m, holds 7 to 14 m) | 0 |
| contacts in the unavoidable band (holds 5 to 7 m) | exogenous | 174 still exogenous (braking at capability), 24 now none; none model |
| throws | 0 | 0 |
| JS differs from C++ | n/a | 0 of 726 |
| order-dependent frames | 91 (approach_following only) | the same 91 (review M3, b-feeder's wait reason; no new case) |

- Frame hashes changed only in cases that had a contact before (the gap band and the unavoidable band). The round 6 probes (C-AF3 scene and probe 5 held and released at 29.99, 25 and 20 m, all three modes) keep their round 6 hashes.
- Stand-off (reported, not a contact): with b-feeder at 29.99 m, c-ramp stops at the contact boundary (front 30.01 m) nose to nose with it. After b-feeder's release it stays held by c-ramp's ownership and could not move without touching c-ramp anyway; neither completes in 300 steps. With b-feeder at 25 m c-ramp passes and both complete.

#### Tests and fixtures
- "C-AQ6: without a reachable clearance point the taker stops at the contact boundary ...": every mode, holds 14 / 12 / 10 / 8 m (c-ramp front 15.9 / 16 / 17 / 17 m), b-feeder at 29.99 m and 25 m released at 40, both orders, JS equals C++: one exogenous merge_overrun, no model physical overrun, audit 0; at 25 m both complete; at 29.99 m c-ramp rests at the boundary. In approach_following the order comparison leaves out the wait reason (M3); the full comparison is a todo, "Review M3 ...". Fails with the fallback disabled.
- C-ON2 14 m fixture: now zero contact; the step-0 exogenous merge_overrun stays, counts {model 0, exogenous 1}, with the run's footprint pairs (none; audit 0). The unavoidable 5 m example stays exogenous (contact at 5).
- Controlled "once avoidable, model" contact: on a path-conflict takeover, so no merge-guard line is involved (corridor-path-conflicts.test.mjs, "C-ON2: a path takeover's contact that was once avoidable is model"): main 22 m at 3 m/s, cross 17 m at 9 m/s; exogenous path_overrun at 16, contact at 19 model, both orders, counts {model 1, exogenous 1}.
- M1, world test "C-AQ5: the zipper paces a third car on the release of the body that goes first ...": predictive_zipper, the C-AF3 scene plus c-ramp (front 8 m, 6 m/s). From step 4 (b-feeder owns the region) to 11, c-ramp's speed is nearer the zipperSpeed pacing on a-main's release than on b-feeder's (with the forecast change reverted it is the other way round, about 0.035 m/s apart). Both orders, no contact, all complete, JS equals C++.
- Fails before: C1 tolerance reverted, the C1 test throws; fallback disabled, the C-AQ6 and C-ON2 tests fail; zipper forecast reverted, the M1 test fails.

#### Findings for the ledger
- Path conflicts have no C-AQ4..C-AQ6 analogue: a path takeover still drives into the old owner when it could have stopped (the controlled fixture above). A coarse scan (main 20 to 23 m at 2 to 6 m/s, cross 14 to 20 m at 8 to 12 m/s) also shows model-onset path_overruns followed by model contacts (main 20 m / 3 m/s with cross 14 m / 10 m/s; main 20 m / 4 m/s with cross 16 m / 9 m/s). Pre-existing; outside C-AQ6's merge scope; needs a ruling if it must close for Task 7.
- The gap-band stand-off: a deadlock-resolution rule would be needed for both cars to complete.

#### Native build and targeted results (part 7)
- C++: the C1 tolerance (longitudinal.cpp). $NB rebuilt: junction_core.node sha256 f9973cb3d70501fafed3ef526f0102c5aa9f9444c73aa5188c47a90a854230e5.
- 18 targeted files, one at a time under thermal-run 12 82, JS, native and pre-g27: 0 failures. corridor-merge-guard 59 tests (one todo, M3); corridor-path-conflicts 19; corridor-g27-overrun keeps its one existing todo.

### 7C fixer Q part 8 (on f27800d): C-AQ6b, review I2, C-ON2u, minors; T3 stop before C-PC1

#### C-AQ6b (closes review I1)
- I1 reproduced at f27800d: approach_following, hold 15 m; b-feeder 29.6 m at 5 m/s, b2 22 m at 8 m/s, c-ramp 14.9 m at 10 m/s. c-ramp's step-0 merge_overrun is exogenous, then a model vehicle_contact c-ramp/b2 at step 20, in both orders; JS equals C++.
- `planYields`: the single priority body (`best`) is unchanged. The new `bodies` map holds every other-approach body of the region that has not cleared, using the same filter as the priority candidates.
- `clearancePoint(taker, seam, bodies, ...)` takes the union of all their remaining swept paths, so the most restrictive point binds. The extra bodies constrain only the taker: `lifted`, the C-OR1 sweep and the zipper forecast still read the single priority.
- `contactBoundary` (C-AQ6b, time-consistent):
  - The taker brakes at capability from its step-start state, in the solver's discrete form: speed max(0, v - b dt), then position + speed dt.
  - At each step k of that braking window, each body is at its step-start position plus its step-start speed times k dt (constant speed; a body at rest keeps its step-start pose).
  - The taker is searched forward from its braking position at step k, up to the body's length past its seam. The boundary is the smallest first-touch front position over all steps and bodies.
  - The result is `{ line }` when it can be reached, and `{ brake: true }` when it cannot be reached or the braking position already touches (contact cannot be ruled out). It is null when nothing is met.
  - When a body's pose has not changed and the braking position is still clear of it, the previous step's first touch is reused. For a body at rest this keeps the C-AQ6 boundary bit-identical (without the reuse, the bisection grid shifted the line by about 1e-12 in 84 gap-band cases).
- First tried, then dropped: an envelope for the other body (anywhere between braking at capability and free acceleration). It made c-ramp brake at capability in 240 contact-free bf=25 cases where b-feeder, held at rest 5 m behind its seam, could not have reached the merge. Braking there is what would have brought c-ramp and b-feeder into contact.
- I1 now: c-ramp holds at its clearance point until b2 has cleared too. There is no contact, the step-0 exogenous overrun is kept, all three complete (77, 93, 109), both orders give the same result, and JS equals C++.

#### Scans after C-AQ6b
- The 726-case gap-band scan (probe 5, every mode, b-feeder at 29.99 / 25 m, holds 5 to 15 m) gives exactly the round 7 frames: 0 hash differences, 0 model contacts, 174 exogenous, the same 91 approach_following order-dependent cases (M3). JS equals C++ in 726 of 726.
- Platoon scan:
  - Grid: every mode × holds 8 / 10 / 12 / 15 m × b-feeder (29.6 m at 5, 28 m at 10, at rest at 29.99 m, at rest at 25 m, held until step 40) × b2 6 / 8 / 12 m behind it at 5 / 8 / 10 m/s × c-ramp 0.1 / 1 / 3 m before the hold line at 10 m/s.
  - Both orders, 300 steps. In exclusive and predictive_zipper, b2 starts outside the region.
  - 774 scenes. 324 are excluded because the b-feeder + b2 baseline without c-ramp already has a contact or a model onset (for example, b2 cannot stop behind the held b-feeder). 450 remain.

| 450 scenes | f27800d | C-AQ6b |
|---|---|---|
| model vehicle_contact | 148 | 50 (all present at f27800d; none new) |
| exogenous contact only | 95 | 88 |
| footprint overlap with no contact event | 9 | the same 9 (identical frames) |
| contact-free | 198 | 303 |
| order-dependent | 88 | 51 (none new) |
| not all three complete in 300 steps | 263 | 173 (none new) |

- JS equals C++ in 774 of 774.
- Hash changes among contact-free scenes (59) are platoon scenes where c-ramp now also waits for b2.
- Fixture: "C-AQ6b: a platoon follower behind the priority body constrains the yielding taker ...":
  - I1 in approach_following.
  - Exclusive and predictive_zipper: hold 12 m, b-feeder 29.6 m at 5 m/s, b2 17.6 m at 8 m/s, c-ramp 15 m at 10 m/s. The exogenous overruns are b2 at 0 and c-ramp at 3; before, a model contact c-ramp/b2 at 20.
  - Both orders, only the exogenous overruns, audit 0, all complete, JS equals C++.
  - Fails on f27800d (model contact at 20).

#### T3: model-onset contacts that C-AQ6b does not close (present at f27800d; stopped before C-PC1)
- (a) approach_following, takeover-tick reservation order dependence (review I3 scene b-feeder 29.6 / 5, b2 14.6 / 8, c-ramp 14.9 / 10, hold 15; 22 platoon scenes).
  - planRanks ranks b2 0 and c-ramp 1. b2 is a same-approach follower of the step-start owner b-feeder (unheld); c-ramp overruns on that tick.
  - With c-ramp processed first, c-ramp takes the region from b-feeder; then b2 enters and, ranking better, displaces the overrunning owner (1b-AF), so b2 owns and the next tick's rebuild returns b-feeder.
  - With b2 processed first, b2 joins b-feeder's owner record, whose rank stays unset, and c-ramp then takes the region from it.
  - In the first order c-ramp is a non-owner overrunner. It gets only the C-AQ2 seam line, which releases on b-feeder alone, so c-ramp meets b2: a model contact at 24 in the I3 scene. In the other order C-AQ6b holds c-ramp and the run is contact-free.
  - Making the record carry its sharers' best rank would remove the order dependence. But it would put both orders on the C-AQ2-only path (a model contact), unless C-AQ6b's clearance also covered a non-owner overrunner. Either is a new rule.
- (b) exclusive and predictive_zipper with two exogenous overrunners on one approach pair (review I3 exclusive scene; 28 platoon scenes with model contacts, 6 with a footprint overlap and no contact event).
  - Example: hold 10 m, b-feeder at rest at 29.99 m (held to 40), b2 17.99 m at 5 m/s, c-ramp 19.9 m at 10 m/s. c-ramp overruns at 0 and b2 at 5, both exogenous.
  - c-ramp then re-accelerates and drives across b-feeder's nose at steps 11 to 15 (feeder/ramp and feeder/out footprint pairs). No vehicle_contact event is emitted, so this is an unreported physical overlap; the frames are identical at f27800d.
  - Other scenes of this family: c-ramp gets a model merge_overrun at its line and a model contact with b2 (for example, hold 8 m, b-feeder 29.6 / 5, b2 17.6 / 10, c-ramp 21.9 / 10: contact at 19).
  - The family needs a rule for a second overrunner that displaces or joins the yielding taker; C-AQ6b names only the step-start owner.
- Both are recorded as todos in corridor-merge-guard.test.mjs ("Review I3: ..."; the approach_following todo asserts no model physical overrun in the reversed order). The exclusive I3 scene still differs by order (completion 118 / 119) and has one overlapping pair in both orders.

#### Review I2, C-ON2u and minors
- I2: the C-AQ6 test no longer asserts the 29.99 m stand-off. It keeps the no-contact assertions and the completion check at 25 m. The new todo "C-LV1: gap-band stand-off liveness (G26)" asserts that both complete.
- C-ON2u:
  - The C-ON2 classification is now an exported pure function, `takeoverContactOnset(onset, history, boundary, dt, tolerance)` (corridor-overrun.mjs). The world calls it; there is no behaviour change.
  - Unit test "C-ON2u ..." (corridor-g27-overrun.test.mjs): once able to stop then contact gives model; never able gives exogenous; a model onset stays model; an empty or missing history gives model; collisionCounts reads the per-pair onset ({1, 1} and {0, 2}).
  - The path-conflict world scene (main 22 m at 3 m/s, cross 17 m at 9 m/s) is now the todo "C-PC1: a path takeover that could still stop before the old owner's body ends with no contact". It asserts both orders, no contact, audit 0 and no model physical overrun; it is the open T3 until C-PC1 lands.
- C1 comment (JS reserve, C++): the unheld entrants are the step-start owner and, in approach_following, a same-approach follower of it.
- M1: c-ramp's speed equals the pacing on a-main's forecast within 1e-6 at steps 4 to 11 (JS and C++) and is more than 1e-3 off b-feeder's.

#### Not done in part 8
- C-PC1 (the path takeover stop target) was not started: stopped on the T3 above.
- A naming note for the ledger: "C-PC1" is already the restricted path hysteresis (pathConflicts.hysteresis, test 2300). The new rule needs its own id.

### 7C fixer Q part 9 (on 478066b): C-CD1, C-AQ6c; T3 stop on C-AQ7

#### C-CD1 (4114aed): all-pairs contact detection
- What I-5 tests ("off"): every unordered pair of bodies in which one body is a taker or lies inside a merge or path region (protectsPlacement). A taker is a current owner, this tick's taker, or a displaced taker whose history is kept.
- How it tests them: on the end-of-step snapshot, before any correction, with the footprint audit's conditions (planar overlap, height overlap with top = z + height). The actual overlaps are collected first, deduplicated by pair key, then resolved.
- Follower: a current taker, then a displaced taker, then (with no taker) the body that moved further this step. A body that follows in several pairs keeps the nearest stop.
- Onset is unchanged. A taker gets C-ON2 (takeoverContactOnset). Any other body gets its candidate's onset, else model.
- A displaced taker keeps its C-ON2 history while its body stays inside a region.
- Completeness check `unreported(frames)`: every audit pair has a vehicle_contact at or before the overlap frame. It is asserted in the scan-style fixtures (C-AF3/C-AQ5, C-AQ4, C-AQ5, Review C1, C-AQ6, C-AQ6b), both orders.
- New test on the 9 scenes: every mode; hold 10 m; b-feeder at rest at 29.99 m, held until step 40; b2 17.99 m at 5 m/s; c-ramp 19.9 / 19 / 17 m at 10 m/s. Result: the same frames in either order, no unreported overlap, JS equals C++.
- Platoon scan (450 scenes, JS = C++ in 774/774):
  - Unreported overlaps are 0 in every scene, both orders.
  - The 9 former scenes now report contacts: 6 exogenous, 3 model (c-ramp at 17 m).
  - 11 reversed-order runs now report the forward order's contact instead of a later one, which changes their onset from model to exogenous. No contact-free scene changed.
- Exposed: C-OR2 "overrun" (approach_following) now fails.
  - At 478066b, b-feeder (the owner, creeping at 1 m/s) crossed c-ramp's front from step 57 to 75 with no event. c-ramp was held at its C-AQ2 seam, which is the convergence point.
  - It is now a model vehicle_contact at 57. This is the C-AQ7 family. The test is left failing; it was not changed.

#### C-AQ6c (801c08a): two-profile choice when no stop line is reachable
- A reachable clearance point or contact boundary is still kept. Otherwise two taker profiles are swept in lockstep from the step-start snapshot:
  - braking at capability;
  - proceeding (acceleration up to cruise).
- Each body is predicted by its legal envelope: every position between capability braking and unconstrained acceleration up to cruise, sampled as in clearancePoint.
- The sweep ends when the taker's rear has cleared (the contactBoundary limit) or both are at rest (taker at rest and every body's braking bound at rest).
- Choice:
  - exactly one profile contact-free: take it;
  - both contact-free: the owner proceeds;
  - both may touch: the lower worst-case normal closing speed wins, then the later earliest impact; ties brake.
- The contact normal is the least-penetration face normal (separating-axis depth), not the centre line. The centre line gave closing speed 0 for corner contacts at the convergence point, then ties to brake in the middle of the crossing.
- contactBoundary now returns { brake: true } when braking <= 0, so its loop always terminates.
- Reviewer's two-car grid (288 scenes, both orders, JS = C++ 288/288):

| 288 scenes | f27800d | 478066b | C-CD1 | C-AQ6c |
|---|---|---|---|---|
| model contact | 44 | 23 | 24 | 18 |
| any contact | 134 | – | 123 | 103 |
| unreported overlap | 1 | – | 0 | 0 |

  - The 10 new contacts of 67cb9c5 are all contact-free and both cars complete. Several runs are hash-identical to f27800d.
  - Model contacts not present at f27800d: only approach_following hold 8, off 0.1, b-feeder 22 at 3. That scene had an unreported overlap at f27800d.
  - Of the 31 fixed at 478066b, 26 stay fixed. The other 5 had a contact at every version (f27800d, 478066b, C-CD1); at 478066b it was only labelled exogenous. They are exclusive and approach_following H=8 off 1 bf 25@1.5 and off 3 bf 25@0.5, and approach_following H=10 off 1 bf 22@3.
  - Mechanism of those 5: b-feeder is inside the region (past its hold line) and is held at its seam, which is the convergence point. Its front reaches about 0.9 m before the seam (half a body width), into c-ramp's body as c-ramp turns into out. That contact happens whether c-ramp brakes (478066b) or proceeds (C-AQ6c).
  - When c-ramp proceeds, C-ON2 finds that it could once have stopped before the contact position, so the onset is model. The cause is the seam hold geometry of a non-overrunning body, which no signed rule covers.
- 726 gap band: hash-identical to round 8 (0 diffs; 552 contact-free, 174 exogenous, the same 91 M3 cases); JS = C++. No over-braking.
- Platoon scan (450 scenes): model contacts 42 → 44 (4 fixed, 4 new, all exclusive/zipper b-feeder 28 at 10, b2 16 at 10: the I3(b) family).
  - Order-dependent scenes 51 → 87. All 36 new ones are exclusive/zipper with b-feeder at 28 m going 10 m/s; 26 are contact-free and 10 have model contacts.
  - Mechanism: c-ramp, the taker, now proceeds (both profiles free) instead of the old cap 0. In one order it sees b-feeder's in-step position, already moved this step, and brakes; in the other order it sees the step-start position.
  - This in-step occupancy order dependence was there before; the old brake cap hid it. JS = C++ in 774/774.
- Tests:
  - "C-AQ6c: with no reachable stop line ...": the 10 scenes; no contact, no unreported overlap, both complete, both orders, JS = C++; the same frames in either order for the 7 that were order independent at f27800d.
  - The braking <= 0 unit test.
  - Todo "Review M3/I3: the order-dependent C-AQ6c approach_following scenes ..." for the other 3: their poses differ from step 12 or 13 in either order, as at f27800d.

#### C-AQ7: not committed (T3 stop)
- Work-in-progress patch, measured but not committed:
  - Part A: a shared owner record carries the best rank of its approach's step-start contenders.
  - Part B: every merge overrunner that is not the priority and not of the priority's approach gets C-AQ4/6/6b/6c against the other-approach bodies. The overrunners are a checkpointed [target, id] set from merge_overrun events, kept while the body is inside. Their lines are combined with the C-AQ2 seam or the owner's target-lane hold, the most restrictive binding, and a proceeding occupant is not held.
- With Part A alone, c-ramp (rank 1) no longer takes the region in either order, which is the intended effect. But it is then not a taker, so its unavoidable contacts lose the C-ON2 exogenous onset: 13 contacts go from exogenous to model.
- Measured with C-ON2 extended to exogenous merge overrunners (an experiment, not a signed rule):
  - Platoon model contacts 42 → 39.
  - Review I3 approach_following becomes order independent and contact-free.
  - But 6 contact-free scenes get model contacts (exclusive/zipper, b-feeder 28 at 10, b2 16 at 10, c-ramp 17 / 17.9). c-ramp's plan alternates between brake and a contact-boundary line step by step; it reaches its hold too fast, overruns (model) and meets b2.
  - Review I3 exclusive still has a model contact by b2 in both orders and is order dependent from step 2.
- Including displaced legitimate owners as occupants (a broader reading of "displaced owner") made both bodies yield to each other: 7 new model contacts in the two-car grid. It was dropped.
- Questions for a ruling:
  1. Does C-ON2's exogenous onset extend to a never-owner exogenous merge overrunner (needed once Part A stops it taking the region)?
  2. In I3(b), is the priority the most advanced body over all approaches? c-ramp is the priority relative to the second taker b2 and is exempt, yet b-feeder sits in its path.
  3. How should step-to-step switching between brake and line be damped, for example by keeping a chosen profile until release?
  4. Should a non-overrunning body held at its seam (the convergence point) stop clear of the crossing body's path? This covers the 5 grid scenes and C-OR2.

#### Native build
- C++ is unchanged this round. nbuild sha256 f9973cb3d70501fafed3ef526f0102c5aa9f9444c73aa5188c47a90a854230e5 (as round 8).

#### Targeted matrix (801c08a; JS, C++ and legacy; one file at a time on core 12)
- corridor-merge-guard 67 tests: 59 pass in JS and legacy, 61 in C++, plus 5 todo. One failure in every backend: C-OR2 "overrun", the contact exposed by C-CD1 (see above).
- Every other file has 0 failures (only existing todos): path-conflicts, native-core (21/21 in C++), g27-overrun, g27-contact, world, congestion-routing, amit-crosswalk, site-scenario (oxford), road-incidents, g27-pedestrian, curved-lane-change-demo, lane-change, exact-checkpoint, heavy-vehicles, g27-streams, vd-merge-occupancy.
- research/scenario-generator.test.mjs, run from the worktree root: 9 of 10 pass. The only failure is "mountain parking rain and fog replay" at 44/93, as expected (C-PC1a pending).

## F2 round 6 (branch g27-1b-fork-f2-ccd1): the per-constraint onset state (I2, M7)

The per-pair onset proof (item 4) runs per constraint. Exact-checkpoint state in "off" (`checkpointExactFlow` / `restoreExactFlow`; the fork copies the same fields):

- `cause_history`: `{ starts, leader_starts, epochs }`. `starts`: `[agent id, tick]`, the tick the agent's own table 4 cause (an exogenous mark or open episode, or an
  exogenous takeover) became active, while it stays active. `leader_starts`: the same for a cause that activates the constraints of the bodies behind the agent (its own
  cause, a vehicle failure, or a scenario road incident on it; a contact's own incident is not one). `epochs`: `[tick, [[agent id, state | null]]]`, per cause tick, each
  agent's dominating step-start state `[position, speed, capability]` since that tick (the least position plus the distance it cannot stop within; null once one step start
  could stop anywhere ahead). Every tick a start names must have an epoch. Replaces the per-agent history of round 4 (`[agent id, [states]]`), which restarted per agent.
- `restore_cause`: `{ ids, bounds, leaders? }`. `ids`: the bodies the restore imported, while they stay. `bounds`: per restored id, its dominating step-start state since the
  restore (null once it could stop anywhere ahead). `leaders` (absent until the first step after the restore computes it): `[id, committed, standing]`, whether the
  constraint the body imposes was active at the restore (table 4.8): `committed` when at the restore it could no longer stop before the first seam its body had not
  passed, `standing` its position while it has stood there from the restore on (null once it moved, or if it was moving). `bounds` and `leaders` name ids in `ids` only.

A contact is exogenous only if one of its constraint's causes holds with the follower unable to stop before the contact boundary at every step start since that cause's
tick: the follower's own cause (with the candidate's exogenous onset, as before), the leader's cause, or the restore when both bodies were imported and the leader's
constraint was active at the restore (committed, or standing where it stands at the contact). Otherwise model.

## F2 round 7 (5a, 5b): corner car-following and C-CD1 follower attribution (controller rulings, 2026-12-03)

### 5a, corner car-following (e39e452)

A follower on the same route must never touch its leader's real body. The engine's pose is a polyline (a body lies along the span that holds its centre), so at a
corner the leader's turned body reaches back across the approach and the 1-D gap along the route overstates the room. Follower room = min(the 1-D room, the planar
clearance of the follower's own swept path, corner poses included, to the leader's start-of-step footprint, minus the standstill gap).

- Same route: every lane of the follower's route from the one holding its centre to the one holding the leader's centre is on the leader's route (`sameRoute`). Converging
  approaches that only share the exit (bare seams) are not covered; the bare-junction plan governs them.
- The clearance is the largest travel whose swept boxes stay clear, bisected (the swept set grows with travel). It never exceeds the 1-D raw distance and is not computed on
  a network with no bend, so straight scenes are bit-identical. The contact operand takes the same distance.
- Native: the followers the check binds at the step start leave the centered C++ batch for the JS planner (`cornerFollowers`, start-of-step bodies), so JS and C++ apply it
  identically. C++ is unchanged.
- Pins: corridor-world #11 (four-car bare seam) moved. There c-s2 follows a-s through the 90-degree seam on the same route, and from tick 55 it runs up to 0.7 m/s slower.
  Every assertion still holds, and a pairwise no-overlap check was added. No other pin moved: corridor-world #10, stop-setback (8), g15-start-response (6),
  g15-admission and exploration-baseline (9) are unchanged. The 840-case bare-seam grid is unchanged (17 model).
- Test: K1's platoon held at a polyline corner by a red signal (leader's rear 0.85 m past the corner, under the car width minus the standstill gap). Before the fix: a
  contact at tick 135, and the follower never exits. After it: no contact, the follower stops 1.7 m from the protrusion, and it completes.
- Caveat: a moving leader still gets the kernel's leader credit on this room (the ruling puts the clearance into the following room). Moving along the exit does not
  reduce the leader's protrusion until its rear clears W/2, so a leader that brakes hard right at the corner can still be reached. No test or grid case shows it.

### 5b, follower attribution as ruled: not committed (existing assertions break)

Ruling:
- A pair on the same route, or sharing a lane or movement, follows in route order.
- Every other pair (crossing, undeclared, a lane changer) goes by the larger closing component of velocity along the contact normal.
- A tie rolls back both.
- "Moved further this step" is dropped.

Implemented as stated (patch kept outside the tree), the two new tests pass: the K1 platoon names b2, and a crossing names the car that drives into the other's side.
These existing assertions break:

- corridor-world #23 (table 4.8, I2), case 1 m at 0.3 m/s. a-w and b-s only share the exit. b-s turns through the seam, and its turned rear swings back into the nose of
  a-w, which stands 1 m short of the seam. On the exit, b-s is ahead, so a-w is named. a-w stands still, so rolling it back changes nothing, and the overlap persists
  for 66 frames. Before, b-s was rolled back and nothing overlapped.
- corridor-world #26 (R-4, U3 user ruling): the same mechanism. The failed, stationary a-west is named instead of b-south.
- corridor-merge-lookahead #9 (U2 user ruling): c-cd1/exclusive/19.9 changes from c-ramp>b-feeder exogenous to b-feeder>c-ramp model.
- corridor-world #22 (M6 crossing): a>b changes to b>a. Both cars run at 10 m/s, so the old value came from the id tie-break of the dropped rule. b drives into a's side,
  so the new value is the physical one.

Closing velocity alone does not settle the seam swing either. The overlap comes from the pose turning at the corner, not from the centre's translation; b-s's centre moves
away from a-w along the normal.

### Variant measured for the controller

1. Route order only for a same-route pair (5a's `sameRoute`, either way round). Two bodies on the same lane compare positions on that lane.
2. For any other pair: if only one body's end pose overlaps the other body's start pose, that body made the overlap and is the follower.
3. Otherwise the closing component along the normal decides, and a tie rolls back both.

Results:
- corridor-world: only #22 differs (b>a, as above).
- corridor-merge-lookahead, merge-corpus and merge-guard are identical to 5a.
- Every other file in the regression set passes in JS and C++.
- 840-case grid: 13 model contacts (from 17). Two class-A cases (1-6-10-14, 2-4-10-14) and two class C/D cases (5-6-12-8, 5-9-12-10) become exogenous; 55 rows change
  their follower.

### 5b′, follower attribution (controller ruling 2026-12-03, logged "no Codex review"): the variant above, adopted

For a pair with no taker, this supersedes the C-CD1 rule "the body that moved further this step, then the lower id". The taker ranks are unchanged.

1. A same-route pair (5a's `sameRoute`, either way round, neither changing lanes): the follower is the body behind in route order.
2. Otherwise, when exactly one body's end pose overlaps the other's step-start pose, that body made the overlap with its own motion this step, and it is the follower.
3. Otherwise, the larger closing component of the mean step velocity along the contact normal decides.
4. A tie rolls back both bodies. The contact names the lower id.

Rule 2 is what keeps the U2 (merge-lookahead c-cd1 19.9 and 19) and U3 (R-4) assertions, and corridor-world #23 (table 4.8). Without it, a stationary body that a turning
body's swung rear reaches at a bare seam is named the follower. Rolling a stationary body back changes nothing, so the overlap persists.

corridor-world #22 (M6) changes from a>b to b>a. The two cars tied on distance moved, so the old value came from the id tie-break alone. b's front drives into a's side:
rule 2 decides, and closing velocity agrees.

New tests:
- The K1 platoon: b2 is the follower, by rule 1.
- An undeclared crossing: the slow car that drives into the fast car's side is the follower, by rule 2. The old rule named the fast car.

### Item 2: the I5 band's slow bound takes the solver's moving-leader term (2026-12-03)

The band's slow bound (passesClear, corridor-bare-junction.mjs) used only the stationary-safe term behind the band's leader, which brakes at capability. The solver also
applies the moving-leader term (leaderBrakingSpeed: time headway plus the leader's braking credit) while the leader moves. Behind a slowly moving leader the real body ran
slower than the bound, so the band was not a band (grid classes B and C).

The fix: the slow bound now takes the smaller of the two terms. `leaderOf` also returns the largest headway the solver can apply to the body (driver headway, else the
speed-dependent headway at its top, else the scenario's), and the leader search horizon grows by headway × cruise. Both terms use the band's leader braking at capability
from its step-start state, which is never faster than the real leader, so the bound is still a lower bound of the solver.

Regression set (JS and C++): every assertion is unchanged. merge-lookahead #8/#10 and merge-guard #47 fail with byte-identical output to 5b′.

840-case grid: model contacts 13 → 4, contact rows 139 → 131, 29 rows change.
- Nine model contacts go away. Six rows (0-9-12-14, 1-9-12-14, 2-6-12-14, 3-4-12-14, 3-6-12-14, 5-2-12-14) become stand-offs where nobody enters (no contact). The others
  now enter in the order b-w, a-s with no contact.
- One new contact, exogenous: 5-9-12-8, a-s>b-w at 19.
- The four model contacts left are all class A: 0-6-10-14, 1-2-10-14, 1-4-10-14, 2-2-10-14.

### C-AQ7: a non-owner seam yielder holds at its whole-body clearance point (controller ruling 2026-12-03, logged "no Codex review"; merge-guard #47)

#47 (C-OR2 "overrun") was an overlap that g27-1b had all along. C-CD1 (4114aed) began reporting it. The scene converges head-on: feeder runs north to (30, 0), ramp runs
south to (30, 0), and out turns east from there. c-ramp, a non-owner of another approach, yielded at its C-AQ2 seam. The seam is region end less the outlet clearance,
which here is the convergence point itself. With c-ramp's nose on that point, the owner b-feeder cannot get onto out without contact:
- at its part boundary b-feeder's body still points north and reaches HALF_M past the point;
- on out its body covers y in [-0.89, 0.89], which overlaps c-ramp's nose.

The owner's 1-D plan never saw c-ramp's body, which sits on another lane. The C-AQ4 clearance point was computed only for an overrunning owner that yields.

The fix keeps the priority: b-feeder proceeds and c-ramp yields. In planYields, a non-owner that yields at its seam gets the C-AQ4 clearance point against the priority
body's swept path through the merge, when that point is reachable this tick. Otherwise it keeps the seam.

Monotone hold (ruling): the path is taken from the priority's own region entry, not from its current position. The line therefore never moves forward while the priority
clears. It can only move back, from the seam to the point once the point is reachable. The release is still the C-AQ2 standstill-gap release.

Test changes:
- #47: c-ramp's front is re-pinned from 30 to 30 - HALF_M (its clearance point) in both cases. Front = 30 is geometrically infeasible with 0 contacts (planar body,
  head-on).
- #45 (C-AQ2 seam release): unchanged. With the monotone line, c-ramp brakes until the release step exactly as asserted, so the restated "held" check was not needed.
- Corpus: c-or2/overrun passes and is a test again (no longer TODO).

Regression (JS and C++): the 20-file set, plus merge-oracle and merge-containment.
- Changed from 8e13f60: merge-guard (#47 passes, 60/0 JS and 62/0 C++) and merge-corpus (c-or2/overrun passes, 106/0).
- Every other tap is byte-identical apart from durations.
- merge-oracle passes 15/0.
- merge-containment fails 4 of 5, with output identical to 8e13f60. These failures already exist at 8e13f60 and are outside this change.

Grid delta: 0 by construction. The diagnostic grid scenes have no merge zones.

### Restore refuses a planar overlap (controller ruling 2026-12-03, item 3 side finding: a bug)

An "off" restoreFlow now refuses two bodies that overlap in the plane where their lane intervals do not. The error is "Overlapping corridor flow vehicle bodies in the plane:
a, b (overlap X m)". X is the separating-axis penetration depth.

- Pairs whose lane intervals overlap stay 1b-Y restore contacts, as before. Confirmed by the controller, 2026-12-03, as consistent with the signed rule.
- The pairs tested are the same ones the C-CD1 contact pass tests: a shared lane or movement, a merge or path region, or both on movements.
- pre-g27 is unchanged.
- The exact checkpoint (restoreExactFlow) is not covered by this ruling. A checkpoint taken during a live contact has to round-trip. Confirmed by the controller, 2026-12-03.

Pairs whose intervals overlap on a lane are all skipped, not only the running-maximum pairs validateFlowFootprints records (M-7: a and c with b between them).
Found by the corner-braking probe. At p = 2, g = 0.5 the turned leader's rear lay over the follower's nose at the restore, and the pair stayed overlapped for the whole run.
New corridor-world test: p = 2, g = 0.5 is refused (overlap 0.075 m), and g = 1 restores.

### Class A stays model (controller ruling 2026-12-03)

Table 4.8 stays as it is. Moving "committed" from the seam to the corner (clearance) line would change onset classification, which needs sign-off, and model is the
conservative choice. The four class A cases left after item 2 (0-6-10-14, 1-2-10-14, 1-4-10-14, 2-2-10-14) stay recorded as model contacts in the diagnostic grid.

Mechanism: a-s's centre crosses the seam, its pose turns onto the exit span, and its rear swings into b-w. b-w had overrun its corner line (infeasible at the restore) and
could still stop before the seam. 5b' rule 2 names a-s as the follower, and the onset is model because the leader b-w is neither committed against the seam nor standing.

Regression (JS and C++): the 20-file set plus external-pass-through, migration, merge-lines, heavy-vehicles, g27-streams, exploration-ltm-window, merge-geometry,
exploration-window, merge-oracle and merge-containment (every test file that restores a flow).
- All pass except the known failures: merge-lookahead #8/#10, and merge-containment, whose 4 of 5 failures are identical to 8e13f60 and already exist.
- corridor-world has 34 tests; the new one is the only difference.

### Item 3, corner braking in live runs (measurement, 2026-12-03)

Setup:
- A live two-car platoon on one polyline lane with a 90-degree corner 200 m in. Both cars are external arrivals at cruise V.
- The follower arrives 1, 10 or 40 ticks later, with desired speed V or V + 3. The V + 3 case lets it close to its own car-following equilibrium.
- When the leader's centre is p m from the corner, p in {-3, -2, -1, -0.5, 0, 0.5, 1, 1.5, 2, 3}, the leader is capped to 0 and brakes at capability.
- V is in {6, 9, 12, 15} m/s.

Results:
- 240 corner runs and 240 straight controls: 0 contacts, 0 overruns, 0 safety brakes and 0 planar overlaps.
- The natural 1-D gaps at the trigger ranged from 7.7 m (V = 6) to 55 m.
- Every follower stopped with a 1-D gap of at least 1.7 m, its standstill gap. That is more than the largest planar shortfall at a corner, L/2 - W/2 = 1.43 m.

Conclusion: the contacts in the restore probe came from restored gaps (1 m or less) that live runs do not reach. The restore refusal above covers the overlapping ones,
and no Gipps-style planar room change is proposed.

### Converging bare movements: the seam is the exit's start (user decision 2026-12-05, option A)

Fixes triage #512/#556/#557 (freeway/exit-queued). The inner-next and middle-next movements converge over 60 m. Before, the seam was the movement's start, so the hold
and the verification ended where the paths were still apart, and the bodies met 27-48 m into the movements with no rule between them.

`seamOf` now puts the seam of a bare movement transition at the exit lane's start. The hold lines, U1's shared strip, the verification and 1b-AQ's release are measured
from it.

Scope:
- It applies only to bare movement transitions whose swept envelopes overlap before the exit's start. There the two movements form a U1 shared strip, and the order on
  the strip decides.
- 1b-AG still decides wherever there is no shared strip. Seams with no movement are byte-identical (`seamOf` returns the transition's entry).

Evidence (freeway/exit-queued, seeds 1 and 4, reference and B-CV runs):
- 1,685 U1 decisions, of which 496 now take a different order from the 1b-AG comparator.
- 0 contacts in all 4 runs. Seed 1's follower delay is 125.9 veh·s, uncensored. Seed 4's censoring is the same ego_blocked case as at 6c01f6c (middle-3 behind the B-CV
  ego at the roadside queue).
- Regression set (37 files, JS and C++): identical to f4bcc3c, no pin moved. The 840-case grid and the corpus core show 0 delta, and JS equals C++.

Option B (a per-pair seam at the first swept-envelope overlap, with 1b-AG kept on the strip) was measured first and rejected: contacts remained in both seeds (a
zero-clearance hold line with no lateral margin, and a fast late contender that neither order could verify).

### #16: a binding planar clearance is a stationary room (controller ruling 2026-12-05, logged for veto)

Fixes site-scenario #16 (A05 hairpin; first bad e39e452) and closes the caveat in 5a above.

Mechanism (traced at 14fe74b):
- From tick 1424, trip-11's body has turned onto lane 151, and its rear corner lies over the end of lane 153, where trip-12 approaches on the same route. 5a binds
  trip-12 from tick 1421.
- trip-11 runs at 5-6.5 m/s, but its corner only slides across trip-12's path. The planar clearance fell 1.902, 1.602, 1.303, 1.003, 0.702, 0.430, 0.191 m, by exactly
  trip-12's own travel each tick.
- The speed law still credited the moving leader's braking distance on that room, so trip-12 went from 2.1 to 3.0 m/s while its room fell from 1.75 m to 0.30 m. At
  tick 1428 it braked at capability (3.5 m/s2) and met trip-11's corner at tick 1431. The overrun check also added the leader's travel, so no overrun was reported.
- 5b' names trip-12 the follower (rule 1). trip-11's end pose never touches trip-12's start pose.

Rule: when 5a's planar clearance binds (planar < the 1-D raw distance), the follower must be able to stop within the planar clearance minus the standstill gap
(`cornerRoom` joins the stationary rooms), and the contact operand takes the planar distance with no leader travel. The 1-D moving-leader and headway terms are kept,
so the bound only gets stricter. Geometry only, nothing tuned.

Measured (JS and C++):
- site-scenario 19/19. corridor-world 34/34 with #11 re-pinned (a 5a pin; was 39394bda..., now 6ea022ec...): from tick 57 c-s2 runs up to 0.29 m/s slower behind
  a-s's turned body (at most 0.72 m further back); it enters the exit at the same tick (70); no other body and no event changes.
- The 37-file regression set: every other file has the same pass and fail lists as before. merge-lookahead #8/#10 and scenario-generator #3/#6 fail with the same text.
  merge-containment fails the same 4 of 5; two of those already-failing measurements move: #3's check count 27666 -> 27198 (pinned 30723, unmet either way), and #4's
  gs-static-row cause counts.
- Freeway probe: 0 contacts in both seeds. Seed 1's follower delay 125.9 -> 126.1 veh·s; seed 4 unchanged (28.8, the same censored follower).
- 840-case grid: 0 rows change (the rows record the entry order and the contacts).
- Corpus core round trip: the same contacts per family, 0 round-trip mismatches and 0 refusals, JS equal to C++. 46 of 282 plays change frames; no play's end changes;
  36 plays run 1-6 steps longer (c-aq6b, r7-three, r8-i1, many, prefix-break, throughput) with 1-4 more tier-1 arbitrations.
- The K1 list (11 oracle scenes): F and AL each find all 11 and complete 7, with the same members and completion ticks as before.
