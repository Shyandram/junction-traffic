# v0.4 T9: weave probe, and the cooperative yield and weave priority rules (2026-12-08)

Plan: `docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md`, Task 9, Step 1, plus the controller extension of 2026-12-08 (build `cooperative_yield` and `weave_priority`, both default off; `merge_urgency` stays refused). Branch `v04-t9-weave`, from `v04` at `fe3a70d`. Rules register rows V-05 (F-16), V-07 (F-19), V-03 (not built here), V-06 (F-17, not built). Part 1 to 3 are measurements on the **unchanged** v04 build (`.worktrees/v04/.verification/v04/nbuild/junction_core_cli`, Release, Node v24.22.3), switches off. Part 4 is written before any behaviour code and before any run that uses a yield value.

Tools (committed with this document): `research/v04/weave-probe.mjs` (stream reducer and CLI; `analyse` reports, for every vehicle with a `lane_change_intent`, the wait to `lane_change_start`, the `lane_change_blocked` reasons, gap against required gap, the blocker's speed and wait reason, the stationary episodes of more than 60 s and the wait graph of the episodes still open at the end) and `research/v04/weave-probe-cases.mjs` (the four scenarios). Every run was under `thermal-run 12 82`, one at a time, peak Tctl 77 C.

## 1. Case 1: F3 lane drop at heavy density (T11a), dev seeds 1 to 5

`port/suite/freeway` F3, `density: heavy` (1,500 veh/h in each of lanes 1 and 2, 500 veh/h in the dropping lane, `DENSITIES` in `port/suite/freeway/scenarios/f3-lane-drop.mjs`), packaged without the synchronous keys (`standaloneScenario`), 6,000 ticks. Wait = `lane_change_intent` to `lane_change_start` of the zone `req-d1`. Still = seconds below 0.1 m/s in that life (waiting plus other stops).

| Seed | Ego entry tick | Ego wait (s) | Ego still (s) | Waiters in `req-d1` (>= 10 s) | Median / max waiter wait (s) | Ego blocks: leader / follower / source clearance / target clearance | Ego follower gap / required (median, max) | Spawned / completed | Contacts / touches |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 596 | 279.3 | 232.5 | 40 | 231.7 / 291.6 | 99 / 95 / 9 / 1 | 0.43, 1.00 | 290 / 289 | 0 / 0 |
| 2 | 562 | 300.5 | 225.8 | 35 | 243.8 / 313.5 | 101 / 97 / 5 / 1 | 0.43, 0.99 | 259 / 259 | 0 / 0 |
| 3 | 562 | 328.5 | 265.1 | 40 | 272.8 / 347.8 | 118 / 112 / 5 / 1 | 0.44, 0.99 | 280 / 273 | 0 / 0 |
| 4 | 596 | 211.3 | 157.7 | 40 | 211.2 / 268.6 | 76 / 72 / 9 / 1 | 0.43, 1.00 | 291 / 289 | 0 / 0 |
| 5 | 567 | 398.2 | 321.3 | 33 | 378.3 / 400.1 | 138 / 133 / 3 / 1 | 0.44, 0.45 | 324 / 305 | 0 / 0 |

The controller brief said the ego waits 180 s on 2 of 5 seeds. This build gives 211 to 398 s on all five (the figures above are intent to start; the part below 0.1 m/s is 158 to 321 s). Every merge of the dropping lane's 33 to 40 cars happens after the target-lane admission has stopped (300 s) plus the time the stream needs to pass. No stall ends before that.

Gap pattern (seed 1 ego, first block at tick 920): the stopped waiter needs a follower at least 124.2 m behind its position (the fixed 1.0 s rule: `speed x 1.0 + speed^2 / (2 x braking)` at 27.8 m/s, braking 4.0 m/s2, `native/core/world/lane_change.cpp:23,762-806`) and a leader gap of only 1.7 m (its own speed is 0, so the leader rule asks the profile gap). The blocks alternate: a vehicle alongside gives `target_leader` with gap -2.4 m against 1.7 m, and 2 s later the next vehicle gives `target_follower` with 50 to 123 m against 124.2 m. The median follower gap is 0.43 of the required one, the largest seen is 0.99 to 1.00. The target lane's followers all run at 27.8 m/s (median 27.8 m/s in the follower blocks), nothing in the stream reacts to the waiter. Spacing at 1,500 veh/h is 2.4 s, 66 m; a hole of 124 m plus the vehicle length is a 4.6 s headway.

## 2. Case 2: diamond and parclo A2 (T10a), seeds 1 to 5

`research/v04/interchange-run.mjs` (fixture demand, `required_successor_transfer_routes: true`, no freeway block), 600 s. Seeds 1 to 3 reproduce the T10a report exactly (diamond completed 175, 189, 151; parclo 236, 257, 247; stalls 7, 6, 5 and 5, 5, 5 of the `required_lane_change` kind). Seeds 4 and 5 are added.

| Type | Seed | Completed | Stalls > 60 s (all / `required_lane_change`) | Waits >= 60 s | Longest wait to start (s) | Zones with a wait >= 60 s |
| --- | --- | --- | --- | --- | --- | --- |
| diamond | 1 | 175 / 457 | 316 / 7 | 22 | 378.4 | EB x1-0, x1-1, x1-2, WB x1-0 |
| diamond | 2 | 189 / 451 | 213 / 6 | 11 | 111.4 | EB x1-0, WB x1-0 |
| diamond | 3 | 151 / 457 | 324 / 5 | 10 | 415.1 | EB x1-0, WB x1-0, WB x1-2 |
| diamond | 4 | 205 / 451 | 137 / 5 | 12 | 123.3 | EB x1-0, WB x1-0 |
| diamond | 5 | 168 / 455 | 271 / 7 | 15 | 365.2 | EB x1-0, EB x1-2, WB x1-0, WB x1-2 |
| parclo A2 | 1 | 236 / 457 | 246 / 5 | 2 | 378.4 | EB x1-2 |
| parclo A2 | 2 | 257 / 451 | 132 / 5 | 0 | 34.7 | none |
| parclo A2 | 3 | 247 / 457 | 204 / 5 | 5 | 415.1 | WB x1-2 |
| parclo A2 | 4 | 248 / 451 | 119 / 4 | 0 | 38.4 | none |
| parclo A2 | 5 | 239 / 455 | 180 / 6 | 2 | 365.5 | WB x1-2 |

Two kinds of wait, told apart by the block reasons of the waits of 60 s and more:

- **Lane 2 to lane 1 transfers (`x1-2`, 365 to 415 s):** the blocks are `target_leader` and `target_follower` in equal numbers (diamond seed 1: 848 and 780; parclo A2 seed 3: 222 and 201), the same alternating pattern as the F3 ego. The target is a busy mainline lane and no 124 m hole opens.
- **Lane 1 to lane 0 transfers (`x1-0`, 60 to 160 s):** mostly `source_clearance` (diamond seeds 2 and 4: 21 and 27 events, `target_leader` 10 and 18, no `target_follower`). These are queue spill-back waits behind the exit ramp, not gap waits. A follower yield does not apply to them.

**Same pattern as T10c's report (controller note, T10c merged at `029368e`: with the opt-in missed-exit continuation 95 to 98 % of exit-bound cars miss their exit at the diamond and parclo A2, 77 to 80 % at the trumpet).** Every wait of 10 s or more that ended in a lane-change start began from standstill: F3 187 of 187, diamond 153 of 153, parclo A2 199 of 199 (`start_speed_mps` below 1 m/s, seeds 1 to 5). No transfer in these waits is made at speed inside the zone; the car reaches its hold point, stops, and then needs the stopped-waiter gap (a 124.2 m follower hole at 27.8 m/s, section 1). This probe does not explain why the in-zone transfers at speed fail, that is the separate read-only investigation's question, and the gap rule is not touched here.

## 3. Case 3: the F1 weave (cloverleaf e1 to x2), T3's U8a fixture

The cloverleaf cannot run on this build (T10b waits for this task and `REQUIRED_SUCCESSOR_ROUTE_PLANNING_LIMIT`, F1 final-gate section 7), so the probe is the F1 weave template of `research/freeway-template-f1.test.mjs` (U8a): two lanes, Vd 100 rural, entrance e1 at 600 m, exit x1 at 960 m (nose distance 360 m), `acceleration_lane: dead-end`, lowering `f1`, one weave lane `ramp-e1` (the entrance ramp's speed limit over the whole weave), zones `req-e1` (`ramp-e1` to `through-0`) and `req-x1-0` (`through-0` to `ramp-e1`) opposed on the same stretch. Demand: the test's six periodic flows, 120 s admitted, 600 s run, copied from the test (fixture, written before any run). Nose distance 220 m is the F1 cloverleaf e1 to x2 weave length (F1 final-gate section 7); the template accepts it. Arrivals carry no missed-exit continuation (no `closed_loop.freeway` block, the same as the F1 interchange arrival builder before T10c). The fixture has no randomness, so seeds 1 to 3 are identical. With a `closed_loop.freeway` block `{ "version": "g12-v1" }` present and the continuations stripped from the arrivals (`weaveScenario`'s default, `continuations: false`) the result is the same (56 / 19, 37 stalls), so the block alone changes nothing.

| Nose | Spawned / completed | Stalls > 60 s (reason) | Waits that started / still open | Largest started wait | Contacts / touches / missed exits |
| --- | --- | --- | --- | --- | --- |
| 360 m | 56 / 19 | 37 (35 `queue`, 2 `required_lane_change`) | 6 / 21 | 2.6 s | 0 / 0 / 0 |
| 220 m | 56 / 19 | 37 (35 `queue`, 2 `required_lane_change`) | 6 / 21 | 20.1 s | 0 / 0 / 0 |

The 56 spawned and 19 completed are the numbers of the frozen JS engine in `freeway-template-f1.test.mjs` (F1 final-gate: 56 admitted, 19 completed). The stall is reproduced on C++.

**The mutual wait**, from the wait graph at the end of the 360 m run (tick 6,000):

| Vehicle | Lane, station | Wait reason | Waits for | That vehicle |
| --- | --- | --- | --- | --- |
| `enter2` (ramp to through) | `ramp-e1`, local 476.9 (corridor 926.9) | `required_lane_change`, zone `req-e1`, last block `target_follower` | `out1-0` on `through-0` | `queue`, 0 m/s |
| `out0-0` (through to ramp) | `through-0`, 926.9 | `required_lane_change`, zone `req-x1-0`, last block `target_leader` | `enter2` on `ramp-e1` | `required_lane_change`, 0 m/s |
| `out1-0` (through to ramp) | `through-0`, 920.6 | `queue` behind `out0-0`, zone `req-x1-0`, last block `target_leader` | `enter2` | |

Each waiter stopped at its hold, 33 m before the end of its zone (zone end at the exit nose, corridor 960 m), and the two holds are the same corridor station. `enter2` on the weave lane is alongside `out0-0` on `through-0`; each is the other's `target_leader` (gap -4.8 m against 1.7 m) and `out1-0` behind `out0-0` is `enter2`'s `target_follower` (gap 1.7 m). All 37 stationary vehicles at the end are the two lanes' queues behind these two. The cycle `enter2 -> out1-0 -> (queue behind) out0-0 -> enter2` has no exit: nothing opens a gap, and the stationary vehicles hold the stations the others need. The 220 m run has the same cycle (`enter2` at corridor 786.9 with `out0-0`).

**With continuations** (a `closed_loop.freeway` block, which makes `freewayScenario` give every exit-bound through-lane arrival its own lane as missed-exit continuation, T5b/V-08): 56 / 56 complete, 0 stalls, 14 `missed_exit` events, largest wait 22.4 s (360 m) and 19.4 s (220 m). So the deadlock is the absence of a way out for the through-lane waiter. The F1 interchange arrival builder still sets no continuation (T10c adds them to the JS arrivals); this is what `weave_priority` covers for a package that does not set them.

## 4. Decisions written before any behaviour code

### 4.1 Parameter `yield_decel_mps2` (V-05)

**Value used by the tests and the probes below: 2.0 m/s2, labelled [assumption] (no field source).** It is not a code default (the key has no default; a zone row without it gets no yield, and a scenario with the switch on and no row carrying it is refused at load). The number is the repository's own comfortable deceleration for gap and lane-change decisions: `min(2, braking)` in `native/core/world/world.cpp:293` and `:5177` (the `comfort_braking_mps2` of the occupancy record) and `research/corridor-lane-change.mjs:429` (MOBIL, C-38). That figure is a code constant of the repository, which itself has no external source in the register; its use as a yielding deceleration is the assumption. It is fixed here before any run that uses it; no other value will be tried.

### 4.2 Rule V-05, `closed_loop.freeway.cooperative_yield` (default false)

In each step, from the state at the step start:

- **Waiter** W: an agent with a `required_transfer`, not in a lane change, with a lane-change intent on that transfer's zone Z whose current block (`lane_change_intent.blocked_key`) is `target_follower`, and Z has `yield_decel_mps2`. Only the follower block counts: a follower slowing opens nothing when the blocker is a leader, a source-clearance wait or a closed target.
- **Window**: the target-lane stations from `Z.target_at(W's station) - (Z.end - Z.start)` up to that station (Z's own length behind the waiter's target point; no new number).
- **Yielding follower** F: a car-or-other vehicle on Z's target segment whose centre is in the window and behind the waiter, with no `required_transfer`, no lane change and no lane-change intent (never when it is itself transferring), and whose gap to its own leader is not inside `relative-braking-v1` (`relative_braking_gap` of `lane_change.cpp:740`: a follower that already has to brake for its leader is left to car following).
- **Cap**: F's motion cap is `max(0, speed - yield_decel_mps2 x dt)`, which goes through the existing `motion_cap` (so the fast path and the full path both see it) and is composed with the other caps by `min`. The cap lowers the free speed by at most `yield_decel_mps2 x dt` per step, so the yield alone never brakes harder than `yield_decel_mps2`. Nothing else changes: leader following and the safety brake are untouched.
- It stops the step after the waiter starts its lane change, the block changes, the waiter leaves the window, or the follower stops meeting a condition.

### 4.3 Rule V-07, `closed_loop.freeway.weave_priority` (default false)

Deterministic anti-deadlock (F-19, "outer lane first, and an exit-bound car that cannot weave takes F-22", spec 6.2). No number.

- **Opposed pair**: two required zones Z1 (A to B) and Z2 (B to A) on the same two lanes. The **weave lane** is the one of A and B with the lower posted speed limit (the F1 weave lowering gives the whole weave lane the entrance ramp's limit, `freeway-template.mjs` F1-C10); a pair with equal limits has no priority and nothing changes for it. The **priority vehicle** is a vehicle waiting on the weave lane for Z (weave lane to through lane).
- **Rule**: while a priority vehicle waits (blocked on Z, not in a lane change), a vehicle that waits for the opposed zone (through lane to weave lane) and has no missed-exit continuation takes its own lane as the continuation (the V-08 own-lane form): it does not hold-stop, it keeps going, tries the transfer while it is inside the zone and at the hold station emits the existing counted `missed_exit` and runs on. A vehicle that already has a continuation is unchanged (it never hold-stops). So the through-lane waiter never holds stopped on the through lane while a priority vehicle waits within the zone.
- The through-lane followers of the priority vehicle get the V-05 yield cap when `cooperative_yield` is also on and the zone has `yield_decel_mps2` (no second mechanism).

### 4.4 What the tests will check, and the pass criteria, written before any run

- OFF: the stream is byte-identical to the pin (`cooperative_yield` and `weave_priority` false or absent); both neutrality pins unchanged.
- Weave: with `weave_priority` on, arrivals without continuations: all 56 complete, no vehicle below 0.1 m/s for 60 s on the through lane, counted `missed_exit` events only on through-lane waiters, contacts 0. With it off: the stall of section 3 (19 of 56).
- Yield: no follower's per-tick speed loss caused by the yield exceeds `yield_decel_mps2 x dt` (measured on a scripted scene with a free follower), never on a follower in a lane change.
- F3 heavy, dev seeds 1 to 5, `cooperative_yield` on, `yield_decel_mps2` 2.0: **pass = on every seed the ego changes lanes and completes its route, with zero contacts**. If it does not, the numbers are reported and that test stays `todo` with the reason. The wait figures of section 1 are the baseline; no threshold is set on them.
- Not built: `merge_urgency` (still refused with its error), F-17, a yield for waits whose block is not `target_follower`.

### 4.5 Revision of rule V-05 after the first F3 run (a logic defect, not a value)

First build of 4.2 (cap on every follower in the window), F3 heavy, dev seeds 1 to 5, `yield_decel_mps2` 2.0 (`node research/v04/weave-probe.mjs f3-heavy --switches '{"version":"g12-v1","cooperative_yield":true}'`): the waiters that started waited 19 to 38 s at most (against 268 to 400 s), but 21 to 24 waiters per seed were still waiting at the end, the ego never changed lanes (open at 508 to 512 s on all five seeds), 108 to 153 of 259 to 324 vehicles completed, 137 to 193 stalls of 60 s and more, contacts 0. Cause, from the stall rows: a mainline vehicle (for example `tgt1-14`) stood 5 m behind the waiter at its hold (`drop-3`, 1,166.6 m) at a gap of 0.8 m, below the 1.7 m profile gap the waiter needs from a stopped follower. That vehicle was the waiter's `target_follower` block, so the yield cap (speed 0) kept it stopped for ever and the waiter could never merge; the lane queued behind it. A cap that holds a stopped follower stationary is a deadlock of the rule's own making.

Revision (logic, no new number): a follower yields only if it can stop short of the waiter's body at the yield deceleration, that is `gap_to_waiter_rear - speed^2 / (2 x yield_decel_mps2) >= its profile gap_m` (1.7 m for a car, `native/core/world/profile.h`). Braking at exactly the yield deceleration keeps that margin constant, so a yielding follower comes to rest at least `gap_m` behind the waiter, which is the gap a stopped waiter needs from a follower, and the block ends. A follower that cannot stop short (it will pass the waiter) is not capped, so the waiter's `target_leader` rule handles it. The value 2.0 is unchanged. The first-run numbers above are kept as the "first build" row.

## 5. Results with the rules on (build of this branch, `.verification/v04/nbuild`)

Same tools and fixtures as sections 1 to 3; `yield_decel_mps2` 2.0 on every required zone for the yield runs (`research/v04/weave-probe-cases.mjs`). One build, one run at a time under `thermal-run`.

| Case | Switches | Before (section) | After |
| --- | --- | --- | --- |
| F3 heavy, dev seeds 1 to 5 | `cooperative_yield` | ego waits 211.3 to 398.2 s, 33 to 40 waiters of 211 to 400 s median, 3 to 48 stalls | ego waits 24.9 to 65.5 s on seeds 1 to 3 and 5, under 10 s on seed 4; median waiter wait 35.0 to 61.4 s, longest 93.7 to 191.8 s; completed 290/290, 259/259, 280/280, 291/291, 314/324 (10 still driving at 600 s on seed 5); contacts 0, touches 0, 0 to 1 stall of 60 s |
| F1 weave 360 m | `weave_priority` | 56 spawned, 19 completed, 37 stalls | 56 completed, 0 stalls, 11 counted `missed_exit`, longest started wait 23.6 s |
| F1 weave 220 m | `weave_priority` | 56 spawned, 19 completed, 37 stalls | 56 completed, 0 stalls, 10 counted `missed_exit`, longest started wait 18.2 s |
| diamond seeds 1 to 3 | `cooperative_yield` | completed 175, 189, 151; `required_lane_change` stalls 7, 6, 5; longest lane 2 to 1 wait 378.4, none (> 60 s on x1-0 only), 415.1 s | completed 173, 183, 154; stalls 2, 4, 4; waits >= 60 s 24, 10, 8; longest lane 2 to 1 wait 364.7 (EB), 339.1 (WB), 173.9 (WB) s |
| parclo A2 seeds 1 to 3 | `cooperative_yield` | completed 236, 257, 247; stalls 5, 5, 5; longest lane 2 to 1 wait 378.4, none, 415.1 s | completed 227, 251, 242; stalls 3, 2, 6; longest lane 2 to 1 wait none, 358.6, 327.6 s |

Reading: the yield cures the F3 case it was built for (the gap exists once the followers slow) and the weave priority removes the weave deadlock, at the price of counted missed exits. The yield does not cure the interchange waits: it moves the long lane 2 to 1 waits between carriageways and seeds (diamond seed 1: EB 378.4 to 364.7 s and a new WB wait of 272.5 s; parclo A2 seed 2: none to 358.6 s) and removes some, and the drain stays at 33 to 52 % completed. Lane 1 to lane 0 waits behind the exit ramp are queue spill-back (source clearance), which no follower yield can open. The interchange gates are not re-evaluated here (T10c's files and runs).
