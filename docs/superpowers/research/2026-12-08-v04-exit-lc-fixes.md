# v0.4 T15: required exit lane changes at speed, three opt-in rules (2026-12-08)

Plan: `docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md` (task T15, added 2026-12-08). Cause analysis: `docs/superpowers/research/2026-12-08-v04-exit-lane-change.md` (read first; section 9 ranks the candidates). Branch `v04-t15-exit-lc`, from `v04` at `a91a080`. Rules register rows V-14, V-15, V-16 (`2026-12-08-v04-rules-register.md`).

Controller decision, vetoable by the user: build candidate fixes 1, 2 and 4 of the investigation. Each is opt-in and off by default. Candidates 3 (a bounded wait before abandoning) and 6 (gap seeking) are not built here; section 6 says how far 1 + 2 + 4 get.

## 1. Measurement plan and pass criteria (written before any behaviour code)

Nothing below is tuned. Demand, geometry, the gap constants, the 60 s stall time and every window are the investigation's. The only parameters this task adds are the three keys; none carries a number.

### 1.1 What is measured

**M1. The F0 reproducer** (investigation section 2): 3-lane freeway, mainline 2,600 m, one exit `x1` at 1,500 m, `acceleration_lane: dead-end`, ramp 60 km/h, 150 m, car only. Background traffic per lane at a flow with Poisson headways (desired and entry speed 27.78 m/s); 24 exit cars per lane (lanes 2, 1, 0 in turn, one every 6 s from t = 90 s) with `missed_exit_end_lane_id` = own lane and `closed_loop.freeway {version: g12-v1}`. Duration 90 s + 6 s x 72 + 120 s = 642 s. Flows 1,200 and 600 veh/h/lane. Seeds 1 to 3. Output per cell: exit cars that did not `missed_exit` (completed) out of 72 per lane, and the count of `contact` and `tolerated_touch` events.

Cells (8 per flow and seed set): `off`, `room` (rule V-14 alone), `gap` (V-15 alone), `window` (V-16 alone), `all` (all three). Pairs are run only if a single fix needs explaining.

**M2. Interchanges**: diamond and parclo_a2, seeds 1 to 3, `research/v04/interchange-run.mjs` with `missed_exit: true` (the exit-only continuation of T10c), 600 s, fixture demand. Two cells per type and seed: `off` (the T10c baseline, same binary) and `all` (the three keys on). Gates A1 to A6 and completion from `research/v04/interchange-gates.mjs`.

**M3. Neutrality**: `node research/v04/neutrality-pin.mjs --check` (14 identical) and `node research/g32/v1-neutrality-pin.mjs --check` (7 identical), on the final binary.

### 1.2 Pass criteria, fixed now

| id | criterion | on failure |
| --- | --- | --- |
| P1 | Both pins identical (14 and 7). Off-state packages are byte-identical (the keys are absent). | The task is not done. |
| P2 | Contacts: 0 `contact` and 0 `tolerated_touch` events in every F0 cell with a fix on (the investigation measured 0 for the as-built rules). | Reported with the cell and kept visible; the fix is not hidden or retuned. |
| P3 | Each single fix: completed exit cars summed over all lanes, flows and seeds is not below `off`. Combined: strictly above `off` in the sum, and not below `off` in any lane and flow cell. | Reported as measured; the rule stays as a documented negative result. |
| P4 | A stationary leader blocks a required transfer exactly as before with `room` on (same reason, same gap fields). | The task is not done. |
| P5 | Interchanges: with the keys on, A3 (no contact) holds on every type and seed. A1, A2, A4, A5, A6 and completion are reported against `off`, with no verdict of mine on A4 or A6 beyond the gate's own. | A3 failures are reported with seed and zone; A4 todos stay. |

A4 todos of T10a are not removed unless a type passes A4 on all three seeds with an option that a test actually uses.

### 1.3 Method

- Binary: the worktree build `.verification/v04/nbuild`, the one binary for every cell (so `off` is the same code with the keys absent).
- One run set at a time, `thermal-run 12 82 t15`, Tctl below 70 C before each set.
- The generator and the reducer of M1 are committed (`research/v04/exit-lc-f0.mjs`), so a reader can rerun a cell. Seeds are the investigation's (1 to 3).
- Results go into section 5 of this document as measured, before and after.

## 2. The rules as designed

All three are off unless their key is set. The two native ones live in `closed_loop.freeway`. Unknown values and keys at any other place are refused at load.

### 2.1 V-14 `closed_loop.freeway.required_room: "relative-braking-v1"` (candidate 1)

A required transfer asks, at the instant it starts, for free road ahead of `distance + step_room` (86.1 m at 27.78 m/s) in its own lane and in the target lane (`lane_change.cpp`, the keep-clear block of `plan_candidate`). With the key on, when the nearest leader in that lane is moving (speed above the existing 1e-6 m/s epsilon, with braking data), the room asked for is the **closure** of the relative-braking-v1 gap rule: the braking distance the follower's stopping and response cover beyond the leader's own stopping, computed by the existing `relative_braking_gap` with static gap 0 (the profile gap is already subtracted from the measured room). It is never more than the fixed room: the requirement is the smaller of the two.

- A stopped leader (speed at or below the epsilon) and no leader: the fixed room, unchanged. This is the case the test pins.
- A moving leader that is slower than the ego: the closure exceeds the fixed room once the leader is slow enough (about 17 m/s for an ego at 27.78 m/s), so the fixed room stays; for a leader between 17 m/s and the ego's speed the closure is the smaller number. **Interpretation of "at least as strict as now" for a slower leader:** the controller's rule is "do not reduce safety against stationary obstacles"; a slower moving leader is covered by the braking physics of the same rule that the gap check already uses on the target lane, so I take the minimum. The numbers are in section 5.
- No new number. Ego braking: the profile braking (as the target gap rule). Response time: the existing 1.0 s (`kGapSeconds`) or the interaction buffer, as `target_gap` does.

### 2.2 V-15 template rule `rules.exit_gap_policy: "relative-braking-v1"` (candidate 2)

An optional eighth rule value of `research/freeway-rules.mjs` (no default entry, like `class_lane_changes`). On, every required zone of an exit (owner = an exit element, including the weave-join exit zone) carries `gap_policy: "relative-braking-v1"`, the existing per-zone policy the core already parses (`lane_change.cpp` `relative_braking_gap`, `zone->relative_braking_gap`). No native change. `freewayScenario` refuses the rule when `closed_loop.freeway` is absent, so the rule only acts inside a freeway block. The investigation's section 4 table gives the effect at matched speed: required gap 124.2 m to 29.5 m.

### 2.3 V-16 `closed_loop.freeway.required_distance: "hold-run-v1"` (candidate 4)

The hold of a required transfer is derived from the run `width x 8` (28 m, `required_window`), but the attempt distance is `max(width x 8, recent x 3)` (83.3 m at 27.78 m/s), so a 100 m zone is open for 8.9 m (the investigation, section 3.4). With the key on, a required transfer plans with `distance = max(width x 8, min(attempt distance, remaining))`, where `remaining` is the zone length still ahead of the candidate (the existing quantity). The window then stays open down to `remaining = width x 8`, which is exactly the run the hold uses. The change is executed over the shortened distance. No new number.

Realism cost, stated now: a transfer started with `remaining` between 28 m and 83 m is a shorter and therefore faster lateral move (28 m at 27.78 m/s is 1 s for 3.5 m). That is what the hold arithmetic already assumed for the last possible start. The rule is the "consistent" form, not a claim that such a move is comfortable.

## 3. Register rows (V-14, V-15, V-16)

Appended to `2026-12-08-v04-rules-register.md` (section 1). Sources and assumptions are in the rows.

## 4. Native and template changes

| Rule | Where |
| --- | --- |
| V-14 `required_room` | parse `native/core/world/freeway.cpp:39-45` (value must be exactly `"relative-braking-v1"`; `FreewaySwitches::required_room_relative`, `freeway.h`); callback `progress_probe` `world.cpp:5269-5275` (the `progress_room` query with its two parts and the nearest leader's kinematics, only built with the key on); the room test `lane_change.cpp:1630-1645` (source) and `:1655` (target) |
| V-16 `required_distance` | parse the same lines (`"hold-run-v1"`); the distance rule `lane_change.cpp:1532-1536` in `plan_candidate`, right after `remaining` |
| V-15 `rules.exit_gap_policy` | `research/freeway-rules.mjs:21` (optional rule value, no default entry); the zone field `research/freeway-template.mjs:863-866` (exit-owned required zones, every emitted row); refusal without a freeway block `research/freeway-template.mjs:1152-1154` |
| Switch plumbing | `lane_change.h` `set_required_options`, called once at `scenario.cpp:2280`. Hook sizes: `world.cpp` 7 lines, `scenario.cpp` 1, `lane_change.cpp` about 25 |
| Reproducer and runner | `research/v04/exit-lc-f0.mjs` (generator, runner, CLI), `research/v04/exit-lc.mjs` (variant table), `exit_lc` option of `research/v04/interchange-run.mjs` and `--exit-lc` of `interchange-set.mjs` |

The native binary is `.verification/v04/nbuild` built from this branch; the "off" cells below are the same binary with the keys absent. The F0 `off` cells equal the investigation's figures (1,200 veh/h: 0, 1, 16 of 72; 600 veh/h: 0, 5, 40 of 72), and the `gap` cells equal its "relative" cells, so the reproducer is the investigation's.

## 5. Results

### 5.1 F0 reproducer (3 seeds, 72 exit cars per lane, exit cars that did not `missed_exit`)

Contacts plus tolerated touches: 0 in every one of the 36 runs below. No exit car was left unfinished at the end of a run.

| Flow (veh/h/lane) | Rules on | Lane 2 | Lane 1 | Lane 0 | All lanes (of 216) |
| --- | --- | --- | --- | --- | --- |
| 1,200 | off | 0 | 1 | 16 | 17 |
| 1,200 | room (V-14) | 0 | 1 | 67 | 68 |
| 1,200 | gap (V-15) | 0 | 1 | 16 | 17 |
| 1,200 | window (V-16) | 0 | 1 | 66 | 67 |
| 1,200 | room + gap | 1 | 15 | 64 | 80 |
| 1,200 | all three | 1 | 19 | 66 | 86 |
| 600 | off | 0 | 5 | 40 | 45 |
| 600 | room | 0 | 8 | 69 | 77 |
| 600 | gap | 5 | 13 | 38 | 56 |
| 600 | window | 0 | 7 | 68 | 75 |
| 600 | room + gap | 16 | 30 | 63 | 109 |
| 600 | all three | 17 | 33 | 68 | 118 |

P2 holds. P3 holds: no single fix is below `off` in the sum; the combination is above `off` in every cell (lane 0 at 600 veh/h: `gap` alone is 38 against 40, a lane cell of one rule alone, not of the combination). Lane 0 is opened by `room` or `window`; lanes 1 and 2 need `room` and `gap` together; `window` adds 6 (1,200) and 9 (600) on top of `room + gap`. Lane 2 stays low (1 of 72 at 1,200 veh/h, 17 of 72 at 600): a lane-2 car still needs three draws in a row.

### 5.2 Interchanges (diamond and parclo A2, seeds 1 to 3, `missed_exit` exit-only, 600 s)

Each cell is: exit cars that did not miss their exit / completed (despawned) / stalls over 60 s / A6 speed violations (ticks) / `lane_change_target_overrun` events. Exit-bound cars per seed: 181, 165, 160 (the same on both types). A1, A2 (second run hash, `off` and `all` runs) and A5 are true in every cell. A3 (no contact) is true in every cell: 0 contacts and 0 tolerated touches.

| Type, seed | Exit-bound | off | room | room + gap | window | all three |
| --- | --- | --- | --- | --- | --- | --- |
| diamond 1 | 181 | 6 / 338 / 5 / 0 / 0 | 29 / 317 / 1 / 0 / 0 | 100 / 256 / 5 / 0 / 6 | 32 / 321 / 5 / 89 / 0 | 105 / 261 / 6 / 34 / 6 |
| diamond 2 | 165 | 9 / 333 / 3 / 0 / 0 | 29 / 320 / 2 / 0 / 0 | 85 / 270 / 4 / 0 / 5 | 32 / 323 / 3 / 53 / 0 | 103 / 254 / 3 / 61 / 5 |
| diamond 3 | 160 | 4 / 301 / 3 / 0 / 0 | 32 / 283 / 2 / 0 / 0 | 96 / 218 / 7 / 0 / 3 | 24 / 292 / 3 / 57 / 0 | 106 / 213 / 4 / 28 / 3 |
| parclo A2 1 | 181 | 6 / 404 / 5 / 0 / 0 | 29 / 386 / 1 / 0 / 0 | 115 / 310 / 3 / 0 / 5 | 32 / 393 / 5 / 89 / 0 | 122 / 304 / 3 / 34 / 5 |
| parclo A2 2 | 165 | 9 / 406 / 3 / 0 / 0 | 29 / 392 / 2 / 0 / 0 | 97 / 338 / 2 / 0 / 5 | 32 / 396 / 3 / 53 / 0 | 112 / 324 / 2 / 62 / 5 |
| parclo A2 3 | 160 | 4 / 395 / 4 / 0 / 0 | 31 / 375 / 2 / 0 / 0 | 100 / 314 / 3 / 0 / 3 | 24 / 386 / 3 / 56 / 0 | 109 / 307 / 4 / 28 / 3 |

The gate letters (A1 to A6 as `interchange-gates.mjs` computes them; the set runner repeats each run for A2):

| Rules | A1 | A2 | A3 | A4 | A5 | A6 |
| --- | --- | --- | --- | --- | --- | --- |
| off (T10c baseline) | pass | pass | pass | fail, 3 to 5 stalls per run | pass | pass |
| room, room + gap | pass | not repeated for these two sets | pass | fail (1 to 7 stalls) | pass | pass |
| window, all three | pass | pass (all three) | pass | fail (3 to 6 stalls) | pass | **fail, 28 to 89 ticks over the ramp cap** |

What the numbers say:

- **Exit success rose from 2 to 6 per cent of exit-bound cars to 52 to 64 per cent with `room + gap`** (all three: 58 to 68 per cent). That is the fix doing what the investigation said it would at the interchanges, which it had not measured.
- **Completion went down, not up.** The count is cars despawned within 600 s. A car that misses its exit runs on and leaves the corridor; a car that takes the exit joins the ramp and waits at the crossroad signal. Diamond seed 1 at the end of the run, active cars on the exit ramps and the crossroad: `off` 119 active (25 on each off-ramp), `room + gap` 201 active (42 and 41 on the off-ramps, 29 on the lane-0 queue that the ramp spill-back feeds). So the lower completion is the queue at the off-ramps and the crossroad, which more exit cars now reach. Stalls over 60 s: 2 to 7 per run with `room + gap` against 3 to 5 for `off` (diamond seed 3: 3 to 7).
- **A6 fails with `window` on** (hard gate). The cars start the last transfer late, so they enter the exit ramp at 19 m/s against a 16.7 m/s cap while the decel lane has too little left to slow them. The violations come with `window` alone and go with it; `room + gap` has none. This is a consequence of the rule as specified (a transfer may start with only the hold run, 28 m, left), not a tuning issue.
- **`lane_change_target_overrun`**: 3 to 6 events per run with `room + gap` and with all three (0 for `off`, `room`, `window`). It is the engine's own event for a follower that could not stop for the lane changer's target spacing. It is not a contact or a tolerated touch, so A3 holds, but it is a safety signal that comes with the `relative-braking-v1` zone gap once the keep-clear room no longer stops the transfer.
- **A4 stays red** with every option. `room` cuts the stalls (5 to 1, 3 to 2, 3 to 2 on the diamond); the others do not. The T10a A4 todos stay.

### 5.3 Pass criteria of section 1.2

| id | result |
| --- | --- |
| P1 | Met: pins 14 identical and 7 identical on the final binary; the stream test with the block present and no T15 key equals the pinned frames. |
| P2 | Met on F0 (0 of 36 runs) and on the interchanges (A3 true in all 30 runs). |
| P3 | Met (section 5.1). |
| P4 | Met within what the fixtures can show: a stationary S gives the identical event stream with the key on, up to the first tick at which S moves (the test). A physical scene with a stopped leader inside the keep-clear check of a transferring car could not be built from the template: a car queued behind a stopped leader is refused by the target gap rule first. The stopped-leader branch is the `leader_speed > kEps` condition in `lane_change.cpp:1636`. |
| P5 | A3 met. A6 **fails with `window` on** (28 to 89 ticks over the ramp cap in every run); A4 stays red; completion falls because more exit cars take the exit (section 5.2). |

## 6. How far 1 + 2 + 4 get, and candidates 3 and 6

- F0, 1,200 veh/h: 17 of 216 exit cars to 86 (all three) or 80 (`room + gap`); 600 veh/h: 45 to 118 or 109. Lane 0 reaches 89 to 94 per cent. Lane 1 reaches 21 to 26 per cent of its cars at 1,200 and 42 to 46 per cent at 600 veh/h; lane 2 reaches 1 per cent at 1,200 and 22 to 24 per cent at 600. The three-draw problem of lane 2 is not solved.
- Interchanges: 52 to 64 per cent of exit-bound cars take the exit with `room + gap` (the pair without `window`, which keeps A6), against 2 to 6 per cent. A4 does not turn green with any set.
- **Candidate 3 (bounded wait before abandoning)** would address the stalls that remain at the hold on the lane-2 and lane-1 transfers, but it brings back stop-and-merge at freeway speed (investigation section 9, rank 3). It cannot be judged from these numbers.
- **Candidate 6 (gap seeking)** is the only candidate that removes the frozen-draw problem: at matched speed the relative configuration never changes, so a lane-2 car gets one draw per zone however long the window is. That is where lanes 1 and 2 stay low here. If the controller wants lane-2 and lane-1 completion near the lane-0 figure, candidate 6 is needed; candidate 3 is needed only if A4 (stalls at the hold) must be met by waiting rather than by transferring.
