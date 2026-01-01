# v0.4 T17: gap seeking for required lane changes (2026-12-08)

Plan: `docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md`, task T17 (added 2026-12-08). Branch `v04-t17-gap-seek`, from `v04` at `7d4b153`. Rules register row V-18 (`2026-12-08-v04-rules-register.md`). This is candidate fix 6 of the exit lane-change investigation (`2026-12-08-v04-exit-lane-change.md` section 9) and the "only candidate that removes the frozen-draw problem" of `2026-12-08-v04-exit-lc-fixes.md` section 6.

Sections 1 to 4 are written before any behaviour code and before any run with the key on. Section 5 (build) and section 6 (results) are filled in afterwards. Nothing in sections 1 to 4 is changed after a run.

## 1. The problem, in two lines

At matched speed the relative positions of an exit car and the target-lane cars are frozen, so a car gets one draw per zone however long the window is (investigation section 1, point 3). With `room + gap` (V-14 + V-15) lane 0 reaches about 90 %, lane 1 21 to 26 %, lane 2 about 1 % at 1,200 veh/h/lane (T15 section 6). Every rule built so far changes what a draw accepts; none changes the draw.

## 2. The rule V-18, and its source

### 2.1 Published basis, and how far I take it

I have no network. The claims below are the level I can stand behind from memory, and each uncertain item is marked `[to verify]`.

- **Toledo, Koutsopoulos and Ben-Akiva (2007), "Integrated driving behavior modeling", Transportation Research Part C 15(2):96-112.** The model couples the lane-change decision and the acceleration decision through a short-term goal: a driver who wants to change lanes chooses a **target gap** in the target lane among the adjacent gap, the forward gap and the backward gap, and the driver's acceleration is then driven by that target gap (the driver accelerates or decelerates to reach it) until the gap is acceptable and the change is executed. That structure (target gap among adjacent, forward and backward gaps, then a speed adaptation toward it) is what I take. `[to verify]`: the exact definition of the three gaps in the paper (which pair of vehicles bounds each), and that it is the 2007 paper and not the earlier lane-change paper (Toledo, Choudhury, Ben-Akiva 2005, "Lane-changing model with explicit target lane choice", Transportation Research Record 1934) that introduces the gap choice. I do **not** use the paper's utility functions or any of its estimated parameters: the choice criterion below is the repository's own acceptance rule, not the paper's utility.
- **Choudhury, Ramanujam, Ben-Akiva et al. (2007), cooperative and forced merging** (Transportation Research Board annual meeting, "Modeling Cooperative Lane Changing and Forced Merging Behavior"). `[to verify]` title, authors and venue. What I rely on: a merging driver who cannot find an acceptable gap adapts speed to a gap in the target lane, and in the forced case the lag vehicle yields. I take only the first half. The yielding half is T9's `cooperative_yield` (V-05) and is not used here.
- **Hidas (2002), "Modelling lane changing and merging in microscopic traffic simulation", Transportation Research Part C 10(5-6):351-371, and Hidas (2005), "Modelling vehicle interactions in microscopic simulation of merging and weaving", Transportation Research Part C 13(1):37-62.** Both describe, for a vehicle that needs to change lane, "forced" and "cooperative" lane changes in a gap-acceptance setting (SITRAS). `[to verify]` which of the two papers describes which mode, and whether the subject vehicle itself slows to fit a gap. I cite them as background that gap seeking exists in the merging literature, and take nothing numeric from them.

What is **not** from a source: the criterion "choose the gap the current acceptance rule would accept soonest", the use of the 8 s intent horizon as the look-ahead, and the three speed policies of 2.2. They are the simplest form I can build on the repository's own rules, and are flagged as such in the register (unsigned rule, default off, decision D1).

### 2.2 The simplest form

Opt-in key `closed_loop.freeway.gap_seeking: "target-gap-v1"` (the only value; anything else is refused at load; the key outside a `closed_loop.freeway` block is refused because the key only exists inside it).

**Who.** An agent with a `required_transfer`, inside its zone, not in a lane change, that has a lane-change intent whose current block is `target_leader` or `target_follower` (the two gap-rule reasons). A block of any other kind (`source_clearance`, `target_clearance`, `lateral_speed_entry`, ...) never starts seeking, and a car with no block never slows.

**Which gap.** Three candidate gaps, one per speed policy, each evaluated with the repository's own gap rule (`target_gap` in `lane_change.cpp`, with whatever `gap_policy` the zone has: the fixed rule or `relative-braking-v1`):

| candidate gap | speed policy of the agent | ego speed at step k (k = 1, 2, ...) |
| --- | --- | --- |
| adjacent: the neighbours it has now, as they drift | keep speed | `v0` |
| backward: drop back behind a follower | decelerate | `max(0, v0 - a_dec x k x dt)` |
| forward: move up ahead of a leader | accelerate | `min(cruise, v0 + a_acc x k x dt)` |

The target-lane rows (position, speed, braking) are advanced at their current speeds (constant speed over the look-ahead). Ego progress along the target lane is the integral of its policy speed. At every step k the real `target_gap` is evaluated on the advanced rows with the ego at its advanced station and speed. The candidate's **time to accept** is the first step at which it returns "no blocker". The look-ahead ends at whichever comes first: the intent horizon (8 s, `lane_change.cpp:kIntentSeconds`, the repository's own look-ahead for a required transfer), or the end of the attempt window of the zone (the ego's progress would make `remaining < distance`, the existing close of the window).

**The choice.** The candidate with the smallest finite time to accept. Ties go to keep speed, then accelerate, then decelerate (the policy that changes least wins). If no candidate accepts inside the look-ahead, the agent does nothing special (no speed cap), exactly as without the key: it does not slow down for a gap it is not predicted to get.

**The speed adaptation.**

- Chosen = decelerate: the agent gets a speed cap of `max(0, speed - a_dec x dt)` for the step, through the existing `motion_cap` composition (same hook as T9's `compute_yield_caps`, `world.cpp` `motion_cap`). It is recomputed every step from the step-start state (stateless, no memory), so it ends the step after the block changes, the transfer starts, the agent leaves its zone or the prediction stops finding a gap.
- Chosen = keep speed or accelerate: **no cap**. The agent keeps what car following gives it. This is not a shortcut: the engine already accelerates every agent toward its desired speed and nothing below the desired speed holds it back unless its own leader does, so "accelerate to move up" needs no extra force. It only matters as a prediction, and at matched speed (agent already at `cruise`) it predicts no progress, so only a speed spread between the agent and the target lane can make the forward gap win.
- Safety: the cap only lowers the speed. It composes with car following by `min()` like every other cap, so car following still bounds the agent from its own leader on every step, and the cap can only increase the headway to that leader. It cannot make the agent exceed its lane limit or desired speed, since it never raises a speed. The deceleration the cap itself asks for is at most `a_dec` (the agent's own car following may brake harder if its own leader needs it).

### 2.3 The values (fixed now, before any run)

| value | what | source |
| --- | --- | --- |
| `a_dec` = `min(2, braking)` | the deceleration the cap asks for, and the deceleration of the "decelerate" prediction | repo: the comfortable deceleration of the repository's gap and lane-change decisions, `native/core/world/world.cpp:293` and `:5177` (`comfort_braking_mps2` of the occupancy record), `research/corridor-lane-change.mjs:429` (MOBIL), rule C-38. `braking` is the agent's profile braking. T9's V-05 uses the same figure as its `yield_decel_mps2`, as an [assumption]; here it is the repository's own value with no parameter. |
| `a_acc` | acceleration of the "accelerate" prediction | repo: the agent's own profile acceleration, `profile.acceleration_mps2` (the figure car following uses). Capped at `cruise` (the agent's desired speed). |
| 8 s | look-ahead of the prediction | repo: `lane_change.cpp:kIntentSeconds`. Used as the repository's own horizon for a required transfer (intent gate). **[assumption]** that it is also a sensible look-ahead for gap prediction. No other value is tried. |
| `dt` | prediction step | the simulation step of the run (0.1 s) |
| constant speeds of the other vehicles | prediction | **[assumption]** (the prediction is replaced by a fresh one every step, so an error lasts one step) |

No new constant is introduced. No value is tuned. Demand, geometry, the gap constants and the 60 s stall time are not touched.

### 2.4 What the rule does not do, stated now

- It predicts the gap rule (`target_leader`, `target_follower`) only. The keep-clear rooms (`source_clearance`, `target_clearance`) are not in the prediction, so an agent may drop back to an accepted gap and then wait on a clearance block. Not corrected here.
- It ignores the agent's own leader when predicting "accelerate" (optimistic for a car in a platoon). The hook only caps; it never forces an acceleration.
- It slows a car on a freeway lane, up to the comfortable deceleration, for up to the look-ahead. Cars behind it in the source lane must follow it. That is a realism cost (stop-and-go risk) that is measured, not argued: the F0 and interchange runs report contacts, touches and `lane_change_target_overrun` events.
- Followers do not yield (T9 `cooperative_yield` is a separate switch and is off in every cell below).
- It is not a Toledo et al. reproduction (no utility, no estimated parameters, no random terms).

## 3. Pass criteria, written before measuring

Binary: this branch's `.verification/v04/nbuild`, one binary for every cell (so `off` is the same binary with the key absent). Measurement plan: the F0 reproducer `research/v04/exit-lc-f0.mjs` at 600 and 1,200 veh/h/lane, seeds 1 to 3, completed exits out of 72 per lane, for `off`, `room+gap`, `room+gap+seek`; then `research/v04/interchange-run.mjs` on diamond and parclo_a2, seeds 1 to 3, `missed_exit` exit-only, `room+gap` with and without the key.

| id | criterion | on failure |
| --- | --- | --- |
| Q1 | Both pins identical (14 and 7). With the key absent every output is byte-identical (the key is not read). | Task not done. |
| Q2 | Key validation: `gap_seeking` accepts exactly `"target-gap-v1"`; other values (`true`, `"on"`, a number, `""`) are refused at load; the key outside `closed_loop.freeway` is refused. | Task not done. |
| Q3 | Deceleration bound: on a scripted scene with a free agent (no own leader in range), the speed the agent loses in any one tick while seeking does not exceed `min(2, braking) x dt` (plus 1e-6). Lane limit: no speed above the lane limit plus the A6 tolerance 0.01 m/s in any cell. | Task not done. |
| Q4 | F0, with the key on added to `room+gap`: in each flow (sum over 3 seeds), lane-1 completed and lane-2 completed are each **not below** `room+gap`, and their sum is **strictly above**. Contacts and tolerated touches are 0 in every F0 cell. | Reported as measured; the rule stays a documented negative result (default off anyway). |
| Q5 | Interchanges, key on against key off (both `room+gap`): A3 (no contact) true on every type and seed. A1, A2, A4, A5, A6, exits taken out of exit-bound, contacts, touches, `lane_change_target_overrun` count and completion are reported next to the key-off figures. No verdict on A4 or A6 beyond the gate's own. | An A3 failure is reported with type, seed and zone. |
| Q6 | A4 is not claimed unless a type passes it on all three seeds. | Reported as measured. |

## 4. Register row V-18

Added to `2026-12-08-v04-rules-register.md` section 1: V-18, unsigned simplest form (D1), default off, key `closed_loop.freeway.gap_seeking: "target-gap-v1"`, no new number (the figures of 2.3 and their sources).

## 5. Build

One binary, `.verification/v04/nbuild` of this branch (Release, `-j1`, under `flock /tmp/junction-nbuild.lock` and `thermal-run 12 82`, peak Tctl 66 C). Hooks are small and the choice is in a new file.

| Piece | Where |
| --- | --- |
| Key parse, one value `"target-gap-v1"`, anything else refused (`closed_loop.freeway: gap_seeking must be "target-gap-v1"`); the key outside the freeway block is refused by the existing closed_loop key check | `native/core/world/freeway.cpp:46-51`, `freeway.h:22` (`FreewaySwitches::gap_seeking`) |
| The choice (three speed policies, time to accept, tie order) | new `native/core/world/freeway_gap_seek.cpp:29` (`choose_gap_seek`), `freeway_gap_seek.h`; `native/core/CMakeLists.txt` |
| The acceptance test: the planner's own `target_gap` on target-lane rows advanced at their speeds, the agent speed set and restored | `native/core/world/lane_change.cpp:816-845` (`gap_seek_decelerates`) |
| Trigger: required transfer, blocker `target_leader` or `target_follower`, `remaining - distance` as the window; sets the one-step cap `max(0, speed - min(2, braking) x dt)` on the intent | `lane_change.cpp:1701-1707` |
| Reset every `plan()` (stateless) | `lane_change.cpp:1392` |
| Fields and switch | `lane_change.h:191-192` (`has_seek_cap`, `seek_speed_cap`), `:270` (`set_gap_seeking`), `:356` |
| The cap applied through `motion_cap`, by `min()` with the other caps, not while in a lane change | `native/core/world/world.cpp:5373-5374` |
| Switch plumbing | `native/core/world/scenario.cpp:2281` |
| Variant name `seek` (not in `all`) | `research/v04/exit-lc.mjs`; `interchange-run.mjs` and `interchange-set.mjs --exit-lc room+gap+seek` take it unchanged |

Added lines: `lane_change.cpp` 44 (30 of them the helper), `world.cpp` 3, `scenario.cpp` 1, `freeway.cpp` 6, `lane_change.h` 6, `freeway.h` 1. Shared `world.cpp` and `scenario.cpp` have one hook each, away from the continuation and hold code T16 edits.

Two facts found while testing, neither a change of the rule:

- A seeking agent that has found its gap is often then held by the engine's own lateral-speed entry pace (`lateral_speed_entry`, the zone's maximum lateral speed): the car brakes at its profile braking (4 m/s2) to the entry speed before it may start. That brake is not the cap and exists without the key. The deceleration test therefore counts only ticks whose latest block is a gap block (`target_leader`, `target_follower`).
- `velocity_mps` of a car in a lane change includes the lateral part and reads up to 27.84 m/s on a 27.78 m/s lane. The lane-limit test skips agents inside a lane change.

## 6. Results

Binary and one-at-a-time runs as in section 3. Neutrality (Q1): `node research/v04/neutrality-pin.mjs --check` prints 14 identical; `node research/g32/v1-neutrality-pin.mjs --check` prints 7 identical. Tests: section 7.

### 6.1 F0 reproducer (3 seeds, completed exit cars of 72 per lane)

Contacts plus tolerated touches: 0 in all 18 runs. No exit car left unfinished. The `off` and `room+gap` cells equal T15 section 5.1 (so the reproducer and the binary are the same as there).

| Flow (veh/h/lane) | Rules | Lane 2 | Lane 1 | Lane 0 | All (of 216) |
| --- | --- | --- | --- | --- | --- |
| 1,200 | off | 0 | 1 | 16 | 17 |
| 1,200 | room+gap | 1 | 15 | 64 | 80 |
| 1,200 | room+gap+seek | **8** | **28** | 61 | 97 |
| 600 | off | 0 | 5 | 40 | 45 |
| 600 | room+gap | 16 | 30 | 63 | 109 |
| 600 | room+gap+seek | **42** | **43** | **54** | 139 |

Per seed (lane 2 / lane 1 / lane 0 of 24), `room+gap` then `room+gap+seek`: 1,200 seed 1: 0/5/22 then 2/9/20; seed 2: 0/7/21 then 2/12/19; seed 3: 1/3/21 then 4/7/22. 600 seed 1: 8/10/20 then 16/15/16; seed 2: 5/11/20 then 14/12/17; seed 3: 3/9/23 then 12/16/21.

Q4 holds: lane 1 and lane 2 are above `room+gap` at both flows in every seed, and the sums are above, at 0 contacts. Not a result to hide: **lane 0 fell** at 1,200 (64 to 61) and at 600 (63 to 54). The cause is not established. Cars of lanes 1 and 2 that drop back reach lane 0 slower, so a slower lane 0 stream meets the last zone, whose window and room rules are speed dependent; I did not trace it. Lane 2 is still at 8 of 72 at 1,200 veh/h (11 %), 42 of 72 at 600 (58 %): the three draws in a row are no longer one draw each, but the heavy flow still blocks most of them.

### 6.2 Interchanges (diamond, parclo A2, seeds 1 to 3, `missed_exit` exit-only, 600 s, `room+gap`)

Exit-bound cars per seed: 181, 165, 160 (same on both types). Exits taken = exit-bound minus `missed_exit` events. Cells: key off, then key on.

| Type, seed | Exits taken, of exit-bound | `lane_change_start` | `lane_change_target_overrun` | Contacts / touches | Completed (of admitted) | Active at end | A4 stalls |
| --- | --- | --- | --- | --- | --- | --- | --- |
| diamond 1 | 100 to **150** of 181 | 440 to 442 | 6 to **17** | 0 / 0 both | 256 to 215 of 457 | 201 to 242 | 5 to 5 |
| diamond 2 | 85 to **137** of 165 | 417 to 432 | 5 to **17** | 0 / 0 | 270 to 223 of 451 | 181 to 228 | 4 to 2 |
| diamond 3 | 96 to **128** of 160 | 396 to 408 | 3 to **17** | 0 / 0 | 218 to 201 of 457 | 239 to 256 | 7 to 4 |
| parclo A2 1 | 115 to **150** of 181 | 526 to 576 | 5 to **18** | 0 / 0 | 310 to 276 of 457 | 147 to 181 | 3 to 3 |
| parclo A2 2 | 97 to **135** of 165 | 487 to 527 | 5 to **20** | 0 / 0 | 338 to 294 of 451 | 113 to 157 | 2 to 2 |
| parclo A2 3 | 100 to **132** of 160 | 500 to 536 | 3 to **17** | 0 / 0 | 314 to 286 of 457 | 143 to 171 | 3 to 3 |

Gates, key on (the key-off cells equal T15 section 5.2 `room + gap`): A1 pass, A2 pass (second run hash equal), A3 pass (0 contacts, 0 tolerated touches on all six runs), **A4 fail on every run** (2 to 5 stalls over 60 s), A5 pass, A6 pass (0 speed violations and 0 class violations on all six runs).

What the numbers say:

- Exit success rises from 52 to 60 % (diamond) and 59 to 64 % (parclo A2) of exit-bound cars to 80 to 83 % on both types (128 to 150 of 160 to 181).
- **`lane_change_target_overrun` goes up about three to five times** (3 to 6 per run to 17 to 20). The event is the engine's own signal that a follower could not stop for the spacing the lane changer took. It is not a contact or touch, so A3 holds, but it is the visible safety cost of dropping back into a gap in front of a follower. The seeker predicts the target gap rule only, not the follower's later reaction.
- **Completion falls again** (by 17 to 47 cars, 4 to 10 % of admitted: 256 to 215, 270 to 223, 218 to 201, 310 to 276, 338 to 294, 314 to 286) for the reason T15 gave: more exit cars reach the off-ramps and the crossroad signal and queue there (active cars at the end rise by 17 to 47).
- **A4 does not pass anywhere.** The stalls fall on diamond seeds 2 and 3 (4 to 2, 7 to 4) and stay equal elsewhere. Q6: no A4 claim.

### 6.3 Pass criteria of section 3

| id | result |
| --- | --- |
| Q1 | Met: pins 14 and 7 identical; the stream with the block present and no key equals the pinned frames (test). |
| Q2 | Met (test). |
| Q3 | Met (test): worst per-tick loss while blocked by a gap rule is at most 0.2 m/s (2.0 m/s2 x 0.1 s); fastest speed outside a lane change is within the lane limit plus 0.01. The test is not vacuous: with the key on the cars do lose speed in that state; with the key off they never do. |
| Q4 | Met on lanes 1 and 2 (section 6.1). Lane 0 falls; reported, not a criterion. |
| Q5 | A3 met on all six runs; the rest reported in 6.2. |
| Q6 | No A4 claim. |

### 6.4 Limits (what these numbers do not show)

- F0 has one traffic design and no speed spread, so only the drop-back policy can win; the move-up policy is predicted but never chosen in F0 (an agent at its desired speed cannot accelerate). It is not tested.
- The deceleration bound is the cap's. The agent's own car following may brake harder, and the lateral-speed entry pace does (4 m/s2, section 5).
- No follower yields (`cooperative_yield` off). The rule is one-sided: the seeker slows, the follower is not asked to.
- A drop to low speed on a freeway lane makes followers in the source lane slow too. I did not measure that delay: the runs report completion and stalls, not the speed of the cars behind a seeker.

## 7. Tests

`research/corridor-native-freeway-gap-seek.test.mjs` (five tests, all start with `v04 gap seek`): variant table; key validation; off-state frames equal the pin; deceleration bound and lane limit; F0 lane 1 and lane 2 completions above `room+gap` at 0 contacts. Run with `research/corridor-native-freeway-exit-lc.test.mjs` and `research/v04/*.test.mjs` unchanged.
