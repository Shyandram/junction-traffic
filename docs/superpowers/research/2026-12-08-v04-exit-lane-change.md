# v0.4: why required exit lane changes fail on the C++ core (read-only investigation, 2026-12-08)

Scope: diamond and parclo_a2 miss 95 to 98% of exit-bound cars when the T10c continuation is on, and stall 61 to 311 s at the hold point when it is off. The trumpet misses 77 to 80%. SUMO completes more exit changes, earlier. This note finds the cause. Nothing was fixed and no tracked file was edited. Controller to commit this file.

## 1. Result in six lines

1. **The exit zones ask for a gap that the traffic never offers at matched speed.** At 27.78 m/s the fixed 1.0 s rule needs 124.2 m clear ahead and 124.2 m clear behind in the target lane, a hole of 258 m (9.3 s) between two consecutive target-lane cars. A lane at 1,200 veh/h has a 3.0 s mean headway, and the engine's own saturated streams sit at 66.7 m (2.4 s). Under a Poisson stream the chance of such a hole is 4.5%; under uniform 3.0 s spacing it is zero.
2. **A second rule, the keep-clear room, blocks almost as hard.** A required transfer needs 86.1 m of free road ahead in its own lane and in the target lane at the instant it starts (3.1 s at 27.78 m/s), counted to the rear of a leader that may be moving at the same speed. That is a car spacing of 92.6 m (3.33 s), longer than the engine's own 2.4 s equilibrium spacing.
3. **At matched speed nothing changes during the window.** All cars run at the same desired speed (the fixtures have no speed spread). The relative positions of the exit car and the target-lane cars are frozen, so the 81 attempts in the window repeat one draw. A lane-2 car needs three such draws in a row (2 to 1, 1 to 0, 0 to decel).
4. **The last zone (lane 0 to the decel lane) is open for 3 ticks at full speed.** The zone is 100 m, the attempt distance at 27.78 m/s is 83.3 m, so only 8.9 m of it can start a change.
5. **Hold mode works only because the car stops.** Without the continuation, the car brakes to rest at the hold point and merges at 0 to 10 m/s, where the rules ask for very little. All 24 of 24 exit cars completed in that run, after waits of up to 268 s. The T10c continuation removes the braking (`world.cpp:997-1000`), so the car stays at 27.78 m/s through the window and hits the frozen-draw problem.
6. **Class: (a), a faithful port, plus (c), template and parameter choices.** A frozen-JS run and the C++ core produced identical lane-change events on the same scenario (section 5). There is no port bug (class b) in the rules examined.

## 2. Method and what was run

- Worktree `<repo>/.worktrees/v04`, Node v24.22.3, the worktree's `.verification/v04/nbuild` binaries. The controller merged T9 (`03e86bd`) and rebuilt the binary during the work (02:09). The diamond seed 1 `exit-only` stream hash was `b4fe93eef3f1` before and after (it matches T10c section 8), so the T9 switches, default off, change nothing here.
- Debug build, scratch only (`.../scratchpad/exit-lc/`, deleted at the end): a copy of `lane_change.cpp` with `LC_TRACE` output on stderr (one line per attempt tick for cars with a required transfer: position, speed, nearest target leader and follower with gap, speed and required gap, source and target clearance, the reason). Only that object was recompiled, relinked with the repo's other objects. With the trace on or off the diamond stream hash is `b4fe93eef3f1`, so the trace changes no behaviour. A second hack, env `LC_NOCLEAR`, skips the keep-clear check; it exists only to measure what that check costs (section 7).
- Data sets:
  - **D**: diamond seed 1, `exit-only` continuation (`research/v04/interchange-run.mjs` semantics), 181 exit-bound cars.
  - **F0 reproducer**: a 3-lane freeway, mainline 2,600 m, one exit x1 at 1,500 m (`rules.acceleration_lane: dead-end`, ramp 60 km/h, 150 m), car only. Background traffic per lane at a stated flow (Poisson headways, desired and entry speed 27.78 m/s) plus 24 exit cars per lane (lanes 2, 1, 0 in turn, one every 6 s from t = 90 s) with `missed_exit_end_lane_id` = own lane and `closed_loop.freeway {version: g12-v1}`. Zones: `req-x1-2` 700 to 1,015 m (lane 2 to 1), `req-x1-1` 1,015 to 1,330 m (1 to 0), `req-x1-0` 1,400 to 1,500 m (0 to the decel lane). Flows 1,200, 600 and 300 veh/h/lane; 1,200 and 600 with 3 seeds.
  - **F0 hold mode**: the same at 1,200 veh/h, no continuation, 8 exit cars per lane.
  - **Frozen JS**: the same F0 hold-mode scenario run in `research/corridor-world.mjs` (`CorridorWorld`, read-only).
- The diamond is polluted by queues. The exit-then-merge arrivals have no continuation and stall at the hold point, which backs queues into lanes 1 and 2. Of 57 lane-2 exit cars only 24 made their first attempt at above 20 m/s. The matched-speed numbers below use those cars, and the F0 reproducer, which has no such queue.

## 3. Question 1: the rules, and what the first attempts see

### 3.1 The rules, in the order `plan_candidate` applies them

All in `native/core/world/lane_change.cpp`. The frozen JS counterpart is `research/corridor-lane-change.mjs`, same logic line for line.

| Rule | C++ | JS | Value at 27.78 m/s, car (length 4.63 m, gap 1.7 m, braking 4 m/s2) |
| --- | --- | --- | --- |
| Constants | `:22` intent 8.0 s, `:24` gap response 1.0 s, `:25` cooldown 3.0 s, `:28` hold margin 0.1 m, `:29` max transfers 4, `:33` path margin 2.75 m | `:15`, `:17`, `:18`; `PATH_MARGIN_M` `research/corridor-lane-change-geometry.mjs:5` | The path margin only clips zone geometry at compile (`:327`, `:532`). It never enters gap acceptance. |
| Window geometry, hold | `required_entry` `:1205`, `required_window` `:1243`: hold = zone end - padding - run - cruise x dt - 0.1 m, with run = width x 8 = 28 m | `:136-137` | hold = end - 33.4 m. For `req-x1-2` (end 1,015): 981.6 m. |
| Attempt distance | `:1517-1521`: `max(width x 8, recent x 3)`, `recent` = max(speed, decayed past speed, 5 s time constant) | `:279-280` | 83.3 m at 27.78 m/s |
| First eligible position | `:1523-1524`: `approach = max(0, zone.start + padding - local)`, no attempt while `approach > 0` unless the zone paces its entry | `:282-283` | start + 2.5 m |
| Intent gate | `:1533`: no attempt until `remaining <= distance + recent x 8 + radius` | `:290` | 308 m at 27.78 m/s: open from the start of a 315 m zone |
| Last eligible position | `:1531-1532`: `remaining = zone end - candidate - padding - step_room` must be at least `distance`, or the call returns false | `:288-290` | end - 88.6 m (see 3.4) |
| Cooldown | `:1374` (and `:1319` policy path): 3.0 s after a change | `:189`, `:214` | 83 m. Not binding: the staged zones are 90 m or more apart. |
| Target leader | `target_gap` `:762-805`; `required_front` `:783` = `max(gap, v x 1.0 + v^2 / (2b))` with the ego's own speed; used at `:795-796` when `relative_braking_gap` is off | `:500-504`, `:511` | 27.78 + 96.45 = **124.23 m** |
| Target follower | `:795-796`: `need(row.speed, row_brake, row.gap_m, buffer)` = the follower's own stopping distance | `:511` | **124.23 m**, whatever the ego does |
| Relative braking (not used on freeway zones) | `relative_braking_gap` `:729`; switch `zone->relative_braking_gap` `:1046`, parse `:952`; use `:789-794` | `:51-52`, `:509-511` | **29.48 m** for the same pair |
| Source and target clearance | `:1623-1640`: `required = distance + step_room`, forced on for any `required_transfer` by `agent.required_transfer != nullptr` (`:1623`); `checks.progress_room` counts a moving leader's rear | `:323-332` | 86.11 m of free road ahead, in both lanes (reasons `source_clearance`, `target_clearance`) |
| Hold braking | `world.cpp:997-1000`: the hold is a stationary wall unless `missed_exit_destination` is set | `corridor-world.mjs:1445-1446` | With the T10c continuation set, no braking |
| Abandon | `lane_change.cpp:1361-1368`: past the hold, a car with a continuation emits `missed_exit` and drops the transfer | `:209-211` | at 981.6 m for lane 2 in the F0 reproducer |
| Event dedupe | `:1690-1696`: `lane_change_blocked` is emitted only when `reason + blocker_id` changes | `:358-361` | The 6,970 blocked events of diamond seed 1 are transitions, not attempts. |

There is no double counting of vehicle length. Gaps are measured bumper to bumper (`row.from - position - radius`, `position - radius - row.until`); the radius used is the half diagonal (2.48 m) rather than half the length (2.315 m), a 0.17 m difference per side. "Stopped-speed distances while moving" is, however, exactly what the fixed rule does: `required_front` treats the target leader as a wall (the ego's full stopping distance, ignoring the leader's speed), and the follower term is the follower's own stopping distance, ignoring the ego's speed.

One more point. The blocker `source_obstruction` (`:1579`) cannot occur for a required transfer: the early return at `:1532` fires first, so the last 55 m before the hold of the x1-2 zone (926 to 981.6 m) are silent, with no event. JS has the same dead branch (`:288-290` then `:303`).

### 3.2 When and where the first attempt happens

- **Cars at full speed attempt at the first eligible position.** F0 reproducer, 1,200 veh/h: every lane-2 exit car makes its first attempt at s = 704.1 m (zone start 700 m + padding 2.5 m + one step), and keeps attempting every tick for 81 ticks (8.1 s) up to s = 926.3 m, where `remaining < distance` closes the window. Lane 1 cars: 1,018 to 1,020 m up to 1,240 m. They then run silently to the hold (981.6 m, 1,296.6 m) and are abandoned there (`missed_exit` at tick 1,361 for `x2-0`).
- **In the diamond, 23 of 57 lane-2 and 18 of 66 lane-1 exit cars attempt within 15 m of the zone start**; the rest arrive late and slow, in a queue (median first attempt at 572 m and 7.2 m/s for lane 2, 878 m and 8.8 m/s for lane 1). Median attempt ticks per car: 116 to 128 (lane 2), 86 to 101 (lane 1), 5 to 8 (lane 0).
- So the cars do not wait for the hold. The window is simply spent at a frozen configuration.

### 3.3 What gap each attempt sees, and which rule rejects it

F0 reproducer, 1,200 veh/h/lane, seed 1, the first attempt of the first six lane-2 and five lane-1 exit cars (all v = 27.8 m/s, all neighbours at 27.8 m/s):

| car | zone | s (m) | target leader gap / required (m) | target follower gap / required (m) | own-lane room / target room / required (m) | first reason |
| --- | --- | --- | --- | --- | --- | --- |
| x2-0 | x1-2 | 704.1 | 23.8 / 124.2 | 46.1 / 124.2 | 60.2 / 22.1 / 86.1 | target_leader |
| x2-3 | x1-2 | 704.1 | -1.1 / 124.2 | 75.8 / 124.2 | 60.2 / 0.0 / 86.1 | target_leader |
| x2-6 | x1-2 | 704.1 | 144.8 / 124.2 | -0.3 / 124.2 | 122.2 / 143.1 / 86.1 | target_follower |
| x2-9 | x1-2 | 704.1 | 20.2 / 124.2 | 36.9 / 124.2 | 60.2 / 18.5 / 86.1 | target_leader |
| x2-12 | x1-2 | 704.1 | 18.4 / 124.2 | 56.3 / 124.2 | 60.2 / 16.7 / 86.1 | target_leader |
| x2-15 | x1-2 | 704.1 | 9.1 / 124.2 | 48.0 / 124.2 | 60.2 / 7.4 / 86.1 | target_leader |
| x1-1 | x1-1 | 1,019.9 | 47.2 / 124.2 | 3.7 / 124.2 | 73.1 / 45.5 / 86.1 | target_leader |
| x1-4 | x1-1 | 1,018.0 | 41.7 / 124.2 | 75.3 / 124.2 | 77.7 / 40.0 / 86.1 | target_leader |
| x1-7 | x1-1 | 1,019.0 | 23.4 / 124.2 | 109.1 / 124.2 | 147.3 / 21.7 / 86.1 | target_leader |
| x1-10 | x1-1 | 1,018.0 | 26.4 / 124.2 | 32.0 / 124.2 | 60.2 / 24.7 / 86.1 | target_leader |
| x1-13 | x1-1 | 1,019.0 | 81.9 / 124.2 | 49.0 / 124.2 | 28.0 / 80.2 / 86.1 | target_leader |

The own-lane room of 60.2 m seen for 12 of 24 lane-2 cars is the engine's own spacing: a leader 66.67 m ahead (centre to centre), 66.67 - 2.315 - 2.48 - 1.7 = 60.17 m. So the saturated stream spacing of this engine (2.40 s) is already below the 3.33 s spacing that the keep-clear room needs. Leader and follower speeds equal the ego's, so the rule's closing-speed inputs are all zero; the 124 m is the stopping distance, not a closure.

Aggregates over the attempt ticks of cars above 20 m/s (F0, 1,200 veh/h; 24 exit cars per lane): reported reasons are target_leader 1,858 ticks and target_follower 81 (lane 2), target_leader 1,943 (lane 1). The leader rule was met in 4% of lane-2 ticks and 0% of lane-1 ticks, the follower rule in 0%, the source clearance in 33% and 4%. Only the first failing rule is reported, and rows are tested in occupancy order, so target_leader can mask target_follower and clearance; the pass fractions above come from testing each rule separately.

Diamond seed 1 (D), exit cars attempting above 20 m/s, lanes 1 and 2 together (44 cars): leader rule met by 6, follower rule by 4, both by 0, source clearance by 15, target clearance by 12, all four by 0. Median first-attempt gaps: leader 41 m (lane 2) and 94 m (lane 1) against 124.2 m; follower 50 m and 57 m against 124.2 m.

Lane 0 to the decel lane, diamond: 23 of 58 cars attempt (the others are slower than the attempt window allows or queued), at 1,053 to 1,055 m, 18 to 28 m/s, for a median of 5 to 8 ticks. The target is the decel lane. Its leader is a previous exit car moving at 18 to 26 m/s, 29 to 66 m ahead against a requirement of 64 to 124 m: 20 of 23 first reasons are target_leader, 3 source_clearance.

### 3.4 Why the last zone has a 3-tick window

`req-x1-0` spans 100 m (`decel.zoneFrom` to the nose, `research/freeway-template.mjs:923`; the parallel part of the decel lane, `:589-594`). The hold is derived from `run` = 28 m, but the attempt uses `distance` = 3 x speed = 83.3 m. Start eligible at 1,050 + 2.48 = 1,052.5 m; last eligible at 1,150 - 2.48 - 2.78 - 83.33 = 1,061.4 m. That is 8.9 m, or 3 ticks at 27.78 m/s (traced: 1,405.1, 1,407.9, 1,410.7 m in the F0 geometry, then the window is shut). The hold (1,116.7 m) lies 55 m beyond the last position where an attempt can start. The mismatch is in the frozen JS too (`:136-137` against `:279-280`); the F0 hold-mode cars in that zone start at 22.4 m/s because the zone's lateral-speed envelope paces them (window about 25 m, 1.1 s).

## 4. Question 2: is the gap acceptance reasonable at matched speed

No. At matched speed there is no closing speed, and the fixed rule still demands the full stopping distance on both sides.

| quantity, v = 27.78 m/s | fixed 1.0 s rule (as built) | `relative-braking-v1` (exists, unused) |
| --- | --- | --- |
| required leader gap | 124.2 m | 29.5 m |
| required follower gap | 124.2 m | 29.5 m |
| hole between two consecutive target-lane cars (2 x gap + 4.63 m length + 2 x 2.48 m radius) | 258.0 m = 9.29 s | 68.5 m = 2.47 s |
| P(hole) for Poisson headways at 1,200 veh/h (3.0 s) | 4.5% | 43.9% |
| P(hole) at 600 veh/h (6.0 s) | 21.3% | 66.3% |
| P(hole) for uniform 3.0 s headway | 0 | yes (83.3 m > 68.5 m) |
| own-lane spacing needed by keep-clear (86.11 + 1.7 + 2.48 + 2.315 m) | 92.6 m = 3.33 s | same, rule unchanged |

Observed target-lane gaps at the first attempt match the arithmetic. At 1,200 veh/h, 48 first attempts (lanes 1 and 2): target leader gap p10/p50/p90 = 10/42/60 m, follower 6/31/75 m. The fixed rule passed the leader test for 1 of 48 cars, the follower test for 0, both for 0. At 600 veh/h: 17, 14 and 3 of 48; at 300 veh/h: 28, 34 and 17 of 48. Under `relative-braking-v1` the same 48 cars pass both neighbour tests 6, 30 and 36 times; adding the keep-clear rooms they pass 0, 7 and 18 times. The relative rule alone does not open the road at 1,200 veh/h: its 68.5 m hole is only just below the engine's own 66.7 m spacing in saturated platoons, and the keep-clear room is a separate wall.

Near misses exist: `x2-0` was refused with a leader gap of 122.19 m against 124.23 m (tick 1,338, s = 920.7 m).

## 5. Question 3: structural cause, and the class

### 5.1 Port faithfulness

- **Event parity.** I ran the F0 hold-mode scenario (1,200 veh/h Poisson, 8 exit cars per lane, seed 1, 6,340 ticks) in the frozen JS engine and on the C++ core. The comparison key is (type, agent, zone, tick). `lane_change_start` 48 of 48 identical, `lane_change_end` 48 of 48, `lane_change_intent` 48 of 48, `lane_change_blocked` 801 of 801, `spawn` 302 of 302, `despawn` 302 of 302. The first blocked event matches to the field (`blocker b1-29, gap 59.970314..., required 123.983774...`). The C++ rules in section 3.1 are therefore the JS rules, including the numbers.
- I found no port bug. A minor difference: with a target row that has no kinematics, C++ sets the brake to 0 and the required gap becomes infinite (`:793`), where JS computes NaN (accepts). It does not affect cars on a freeway.
- JS has no continuation form in `CorridorWorld` for this scenario (it threw), so the continuation run itself has no JS twin. The abandon rule is identical (`:209-211` against `:1361-1368`).

### 5.2 What actually produces the 95 to 98% miss rate

1. **Rule scale (class a, inherited).** The fixed rule and keep-clear room are the urban corridor rules: stopping-distance gaps, a 3 s transfer length. At 27.78 m/s they need a 258 m hole and 3.3 s of free road. The JS engine was built and gated on lower speeds.
2. **No speed adaptation in continuation mode (class c, T10c plus the hold semantics).** `required_transfer_room` returns infinity once a continuation exists (`world.cpp:998`), so the car cruises through the window at 27.78 m/s. Because every car has the same speed, the relative configuration is frozen and the window is one draw, not 81. In hold mode the car brakes toward the hold wall; lower speed shrinks every required gap (at 8 m/s the fixed rule needs 16 m; at 0 it needs 1.7 m ahead and the follower's 124 m behind), and the change happens at the hold with 0 to 10 m/s. Observed starts in hold mode (F0, 1,200 veh/h): `req-x1-2` 973 to 982 m (hold 981.6 m) at 0 to 8.2 m/s; `req-x1-1` 1,285 to 1,297 m (hold 1,296.6 m) at 0 to 9.8 m/s, with 7 early starts at 1,071 to 1,083 m and 22 to 23 m/s. The SUMO report's later placement in `req-x1-1` and `req-x1-2` (C++ 960 m and 646 m against SUMO 805 m and 419 m, `2026-12-08-v04-sumo-report.md` section 3) fits this: C++ cars merge at the hold.
3. **Staged single draws (class c, template).** The F1 chain gives each lane its own window: lane 2 to 1 in 352.5 to 576.4 m (diamond; 704 to 926 m in F0), lane 1 to 0 in 667.5 to 891.4 m (1,018 to 1,240 m in F0), lane 0 to decel in 1,052.5 to 1,061.4 m (3 ticks). A lane-2 car needs all three to succeed. With per-draw success p, a lane-2 car succeeds with about p^3.
4. **Short last zone (class c, template and parameter).** Section 3.4.

Candidate causes I checked and ruled out: the window starting too late (cars attempt at the zone start, section 3.2); a cooldown (3 s = 83 m; zone gaps are 90 m and more); length counted twice in the gap or clearance (no); the intent gate (open from the start for fast cars; slower cars attempt later, at lower speed, where rules are looser).

**Class:** (a) for the gap rule, the keep-clear room and the hold arithmetic; (c) for the template windows, the missing `gap_policy` on the freeway zones, and the continuation form that drops the hold braking. Class (b): none found.

## 6. Question 4: lane-2 cars and the chain windows

At 27.78 m/s the windows in which an attempt can start (diamond zone positions, `source_s`; F0 in brackets):

| transfer | zone | first | last | length | hold |
| --- | --- | --- | --- | --- | --- |
| lane 2 to 1 | x1-2, 350 to 665 m [700 to 1,015] | 352.5 [702.5] | 576.4 [926.4] | 224 m, 8.1 s | 631.6 [981.6] |
| lane 1 to 0 | x1-1, 665 to 980 m [1,015 to 1,330] | 667.5 [1,017.5] | 891.4 [1,241.4] | 224 m, 8.1 s | 946.6 [1,296.6] |
| lane 0 to decel | x1-0, 1,050 to 1,150 m [1,400 to 1,500] | 1,052.5 [1,402.5] | 1,061.4 [1,411.4] | 8.9 m, 0.32 s | 1,116.6 [1,466.6] |

The windows do not overlap and the 3 s cooldown (83 m) fits in the gaps between them, so each transfer is a separate single draw. The required cars do not get a second look: in the diamond (D) 57 of 57 lane-2 exit cars and 66 of 66 lane-1 cars missed at their first zone, and 52 of 58 lane-0 cars missed theirs. In the F0 reproducer at 1,200 veh/h (3 seeds, 72 cars per lane) 0 of 72 lane-2 cars, 1 of 72 lane-1 cars and 16 of 72 lane-0 cars completed. The planner accepts the chain (`required_entry` `:1198-1235` only checks `hold >= enter_at`), so the lane-2 car is routed on a path that is nearly never completable at this speed and flow.

## 7. Scratch experiments on the F0 reproducer (exit cars completed, 3 seeds, 72 per lane)

Each cell is completed exits / exit cars. "relative" sets `gap_policy: relative-braking-v1` on the `req-x1-*` rows of the package map. "no clearance" is the scratch hack `LC_NOCLEAR` (skips the source and target keep-clear checks for every required transfer). No contact or tolerated_touch event in any of these 24 runs. They are one design of traffic and three seeds; the numbers rank the levers, they do not predict the diamond.

| flow (veh/h/lane) | variant | lane 2 | lane 1 | lane 0 |
| --- | --- | --- | --- | --- |
| 1,200 | as built | 0/72 | 1/72 | 16/72 |
| 1,200 | relative | 0/72 | 1/72 | 16/72 |
| 1,200 | no clearance | 0/72 | 1/72 | 72/72 |
| 1,200 | relative + no clearance | 1/72 | 17/72 | 69/72 |
| 600 | as built | 0/72 | 5/72 | 40/72 |
| 600 | relative | 5/72 | 13/72 | 38/72 |
| 600 | no clearance | 0/72 | 8/72 | 72/72 |
| 600 | relative + no clearance | 19/72 | 30/72 | 66/72 |

Reading: keep-clear is what stops lane 0 (the decel lane is empty, so the only wall is the own-lane room). Lanes 1 and 2 need both the relative gap rule and the clearance change, and even then reach 24% and 1% at 1,200 veh/h (the lane-2 car still needs three draws). Hold mode, for contrast, completed 24 of 24 at 1,200 veh/h, with the intent-to-start wait up to 268 s (`req-x1-2`) and 170 s (`req-x1-1`), and a median 143 s stationary per exit car; that is the A4 failure.

## 8. SUMO report side findings

- The report's "decel lane carries 0 in C++, 68 to 93 veh/h in SUMO" (section 3, not investigated there) is a lane-attribution effect. A car stays on its source lane until the whole transfer is done (`lane_change.cpp:1519-1521` comment at `:1534`, JS `:286`). In the diamond the change ends at source 1,122 to 1,139 m, which is decel-lane station 142 to 159 m of 170 m. The report's station line for `decel|1` sits at the middle of section 1 (reference 980 to 1,150 m, i.e. decel station about 85 m), which no car is on. The off-ramp flow is similar on both sides (308 against 344 veh/h). So the decel-lane count is zero by measurement and says nothing about how many cars exit. Inferred from the stated section extents; not separately measured.
- The report's lane-change positions per zone (C++ later by 150 to 227 m) agree with the hold-and-merge mechanism of section 5.2 point 2.
- The report's 81.5 against 103.5 completed exit changes per seed: the C++ count is the hold-mode run (no continuation), so it counts cars that waited. I did not examine SUMO's own lane-change model (no SUMO source was read, by instruction), so the reasons for its higher count are not established here.

## 9. Candidate fixes, ranked

Neutrality note first. The pin (`research/v04/neutrality-pin.mjs`, 14 packages) includes two F0 packages with an exit and a through-1 to ramp-x1 car, `f0-entrance-exit-dead-end` and `f0-entrance-exit-end-merge`, built with no `closed_loop.freeway` block and the default rules. Any fix must therefore be opt-in: a key inside `closed_loop.freeway` (parsed at `native/core/world/freeway.cpp:parse_freeway`) for native behaviour, or a template `rules` key that stays absent by default for a map change. A default-on `gap_policy` in the template would change the `map.json` hashes of those packages. I did not run the pin; the statements below follow from the gating, not from a run.

| rank | candidate | where | evidence for the effect | pin effect |
| --- | --- | --- | --- | --- |
| 1 | Make the keep-clear room closing-speed aware for required transfers (room needed = `gap + max(0, distance x (1 - v_lead / v_ego))`, or skip it when the leader is not slower than the ego), behind a freeway switch | `lane_change.cpp:1623-1640`; `progress_room` would also need the leader speed (callback at `world.cpp:5258-5262`) | Removing it raises lane 0 from 16/72 to 72/72 (1,200 veh/h) and 40/72 to 72/72 (600), and it is a precondition for any gain on lanes 1 and 2 (rows "relative + no clearance") | None if gated on the freeway block (the pin packages have none). The safe form needs a real closing-speed test, not the full removal used in the experiment. |
| 2 | `gap_policy: relative-braking-v1` on the exit required zones, as an opt-in rules key of the freeway template | `freeway-template.mjs` `required(...)` rows (`:910-923`); C++ parses it already (`lane_change.cpp:952`, `:1046`) | Required gap 124.2 to 29.5 m at matched speed; hole 258 to 68.5 m. Alone: no change at 1,200 veh/h, +5 on lane 2 at 600. With rank 1: lane 1 1 to 17 of 72 (1,200), 5 to 30 (600); lane 2 0 to 19 (600). | None if the key is absent by default. No native change. |
| 3 | Let a continuation car keep braking toward the hold (as in hold mode) and abandon only after a bounded wait, instead of cruising past it | `world.cpp:997-1008` (`required_transfer_room`, `_req`), abandon test `lane_change.cpp:1361-1368`; new bound as a freeway key | Hold mode completes 24 of 24 exit cars (merges at 0 to 10 m/s at the hold). The wait must stay below the A4 60 s limit, so some cars will still abandon. It also queues traffic behind the waiting car, a stop-and-merge behaviour at freeway speed that is a realism cost, not a fix of the gap rule. | None if gated. |
| 4 | Make the attempt distance of a required transfer consistent with the hold arithmetic (use `run`, 28 m, or cap `distance` at the zone length available) | `lane_change.cpp:1517-1521` against `:1205`, `:1243` | Lane-0 window from 8.9 m (0.32 s) to about 64 m (2.3 s) at 27.78 m/s. Little gain in F0 (clearance, not the window, stops lane 0); more in the diamond, where the decel lane holds a moving platoon of earlier exit cars. It also diverges from the frozen JS. | None if gated. A longer decel zone in the template (taper included) is the template-only alternative and changes F0 map hashes unless opt-in. |
| 5 | `cooperative_yield` (T9, already merged, default off) | `closed_loop.freeway.cooperative_yield` and `yield_decel_mps2` on a zone (`freeway.cpp parse_yield_decel`, `freeway_weave.cpp compute_yield_caps`) | Acts only on a waiting car blocked by a target follower. At matched speed the first reason is target_leader in 1,858 of 1,939 (lane 2) and 1,943 of 1,943 (lane 1) F0 attempt ticks, so it addresses little. Not run. | Already gated. |
| 6 | A gap-seeking model: slow or speed up to a chosen target-lane gap, with followers yielding | new native logic; not in JS | Not tested. It is the only change that removes the frozen-draw problem at matched speed; SUMO's higher count could come from something like it, but that is not shown. | Gate on the freeway block. |

The smallest set with a visible effect is ranks 1 and 2 together plus rank 4 for the decel zone. They raise lane 0 to near 100% and lanes 1 and 2 to a quarter or less at 1,200 veh/h in the experiment. Reaching the SUMO-like completion rate of the diamond needs rank 3 or rank 6 as well.

## 10. Not determined

- **The trumpet's 77 to 80% miss rate was not traced.** It shares the F1 exit zone builder and the same rules, so the same mechanism is expected; its geometry (no signal, lighter demand) was not run through the trace.
- **Parclo A2 was not traced separately.** It shares the diamond's arrival stream upstream of the exit.
- **Fix effects are measured on the F0 reproducer only** (3 seeds, one traffic design), not on the interchanges, and not against the A4 or A3 gates. "No clearance" is an upper bound with the whole check removed; a closing-speed form was not built, so its safety (contacts) is untested.
- **Why SUMO completes more exit changes** is not established (no SUMO source read, by instruction). The mechanisms above explain the C++ side only.
- **The decel-lane attribution** in section 8 is inferred from section extents and `lane_change_end` stations; I did not recompute the SUMO report's station lines.
- **The neutrality pin was not run** for any candidate (no candidate was built in the repo).
- The diamond data (D) is one seed, and its queues, caused by the exit-then-merge arrivals that have no continuation, limit how many exit cars met the traffic at matched speed.

## 11. Reproducing

The scratch scripts were in `<scratchpad>` (generator `mkf0.mjs`, runner `runpkg.mjs`, analysis `an5` to `an9`, patch `patch.py`). The generator is in the data-set description of section 2: arrivals per lane `t += -ln(1 - u) x 3600 / flow` from a seeded generator, desired and entry speed 27.78 m/s, exit cars from `through-2`, `through-1`, `through-0` in turn every 6 s from 90 s with `missed_exit_end_lane_id` = start lane. The trace patch adds `std::fprintf(stderr, ...)` lines to `target_gap` and `plan_candidate` and an env gate; it adds no behaviour. Build outputs and the large trace files were deleted at the end.
