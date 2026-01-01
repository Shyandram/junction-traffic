# v0.3 ON on v0 templates: two regressions diagnosed (2026-12-07)

Follow-up of `docs/superpowers/research/2026-12-07-v03-on-group.md` (Task 10b). With `closed_loop.interaction` on, two v0 templates regress on the dev seeds: `narrow-road/meeting` (head-on contact on seeds 2, 3, 5) and `unsignalized/all-way-stop` (time limit on seeds 3, 4). Build: main 3ddb4b1 (installed core 67430a9), Node 24, `thermal-run` on core 12. No C++ changed; every claim below comes from the C++ source and from traces of single-flag runs (`buildScenario(id, seed, { interaction: "on" })`, then patching the flags of `manifest.closed_loop.interaction`, null policy, C++ backend).

Short answers.

| Scene | Mechanism | Verdict | Smallest fix |
| --- | --- | --- | --- |
| narrow-road/meeting, `jerk` alone | the oncoming car is admitted at the speed from which it can just stop at the yield line with instant braking (`world.cpp:1055`); the brake ramp then costs about 1 m it does not have, it crosses the hold line, and the gate that makes it yield disappears (`world.cpp:800`) | design gap (admission) with a latent hole in the yield gate that OFF also has | add the response buffer to the admission speed (`world.cpp:1049`, `1055`, `986`) |
| all-way-stop, `reaction` and `jerk` | the response buffer turns the final approach to the stop line into a geometric decay (speed proportional to remaining room); speed never reaches the 1e-8 the full-stop test needs (`world.cpp:2690`) for 50 to 120 ticks | bug (an artifact of the buffered stationary limit; the design says normal-flow events add no delay) | extend the rest-snap roll to the buffered stationary limit (`longitudinal.cpp:137`) |

## 1. narrow-road/meeting

Scene: a single-lane neck (`ridge-neck`, uncontrolled, yield setback 9 m, approach distance 25 m). `ego` enters from the west at tick 7 (8 m/s); `oncoming` enters from the east at tick 46 with `entry_front_s_m` 49 and 8 m/s. The yield line of the oncoming car is at lane station 60.43 - 9 = 51.43 m (lane length 60.43 m, entry of the movement at its end). Flags: only `jerk` on (`reaction`, `intrusion`, `sidestep` off); seeds 2, 3, 5 all collide; with none of the four flags on, all three reach the goal (ticks 159, 159, 161). `reaction`, `intrusion`, `sidestep` alone do not collide either.

### Trace, seed 2 (oncoming car, centre station s, speed v, applied acceleration a)

`none` (the four flags off, same package):

| tick | 46 | 48 | 50 | 52 | 54 | 56 | 58 | 60 | 62 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v (m/s) | 4.41 | 3.65 | 2.90 | 2.15 | 1.44 | 0.76 | 0.21 | 0.00 | 0.00 |
| a (m/s2) | 0 | -3.80 | -3.76 | -3.68 | -3.56 | -3.29 | -2.50 | -0.48 | 0 (wait `single_lane_yield`) |

The car brakes at once, stops at x 62.88 (centre station 49.12, front station 51.43: on the hold line) and waits there while `ego` crosses the neck.

`jerk` only:

| tick | 47 | 48 | 49 | 50 | 51 | 52 | 53 | 54 | 56 | 58 | 60 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| s centre (m) | 47.12 | 47.55 | 47.97 | 48.35 | 48.69 | 49.00 | 49.26 | 49.53 | 50.14 | 50.82 | 51.49 |
| v (m/s) | 4.36 | 4.22 | 3.98 | 3.64 | 3.24 | 2.84 | 2.44 | 2.68 | 3.16 | 3.64 | 4.12 |
| a (m/s2) | -0.48 | -1.45 | -2.41 | -3.37 | -3.99 | -4.00 | -4.00 | +2.40 | +2.40 | +2.40 | +2.40 |

The ramp (trait jerk 9.64 m/s3) takes 5 ticks to reach the capability. At tick 52 the front is at 49.00 + 2.315 = 51.31, 0.12 m before the hold line, with 2.84 m/s left; one more tick of braking reaches 51.575, 0.15 m beyond it. The core reports `gap_intrusion` (`single_lane_yield`, planned 0.244 m, allowed 0.123 m) at tick 53. From tick 54 the car accelerates at +2.4 m/s2 (full acceleration of a free car), passes `ego` coming the other way at the neck and the two meet at tick 89 (`ego_collision`, ACTIVE_FRONT or STOPPED_TRACK in the panel). It slows again at tick 67 for `ego` as a leader and has crept to 0 m/s at x 54.18, inside the neck, when `ego` arrives at 9 m/s.

### Mechanism

1. Admission ignores the ramp. `try_admit_to_road` (`native/core/world/world.cpp`) gives a boundary arrival the speed from which an instant brake stops it within the room to the nearest gate: `speed = std::sqrt(2.0 * braking * spacing)` (line 1055; line 1049 for demand entries, line 986 for `queued_entry_speed`, line 1033 for the leader case). `spacing` includes `gate_room`, the single-lane yield line. Here the room to the hold line at spawn is 51.43 - 49.0 = 2.43 m, so v = sqrt(2 * 4.0 * 2.43) = 4.41 m/s, the number in the trace. This is exactly the instant-braking stopping distance with zero margin. The car without the switch stops exactly on the line (traced above, margin 0 m). The `jerk` car needs v * b / (2 J) = 4.41 * 4.0 / (2 * 9.64) = 0.9 m more, which does not exist.
2. The driver's own planner does know about the ramp: `safety_buffer = interaction.response_buffer(traits, braking)` (`world.cpp:2257`, `interaction.cpp:109`) is passed as `stationary_response_s` (`world.cpp:2637`) and enters the stationary limit (`longitudinal.cpp:126-128`). But a car that is admitted already too fast cannot slow down enough in the room left: the buffer lowers the wanted speed, the ramp (`advance_brake_ramp`, `reaction.cpp:84`) limits how fast the brake can build, and the car overruns the line (`gap_intrusion`).
3. The overrun silently cancels the yield. `gate_ahead` (`world.cpp:794-803`) returns the single-lane hold only while `hold + kTolerance >= front` (line 800). Once the front is 0.15 m beyond the line, the condition is false, the gate is gone, `room` becomes unbounded and the car accelerates into the neck without permission. The permission logic (`plan->single_lane_permission`) is not consulted for a car that has already crossed the hold line but has not entered the section.

### Is the latent hole in the gate OFF too?

Yes. With all four flags off the same package collides as soon as the oncoming car is admitted closer to the line: moving `oncoming.entry_front_s_m` from 49 to 52, 53, 54 gives head-on contact on seeds 2, 3, 5 (ticks 89, 89, 108), while 44 to 51 are clean. OFF has no margin at the template's spawn point (it stops on the line) and fails 3 m closer; `jerk` removes the 3 m. With `jerk` on every spawn point tested (44 to 54) collides, because the admission speed is always the instant-braking one (the entry speed adapts to the room: 7.66 m/s at 44, 4.41 at 49).

### Bug or design gap

A design gap. The design (plan section 4 and G27 D15) says the ramp is a limit on how fast a brake builds; it never said how admission and gates should treat a car that cannot stop with the ramp. The yield gate dropping after an overshoot is an older property of the single-lane code that OFF never reached on the template's own geometry.

### Check of the fix idea (scenario input only, no C++)

Admitting the oncoming car at the buffered speed `sqrt((b s)^2 + 2 b gap) - b s` with `s = b / (2 J)` (J the car's trait; v0 = 3.66, 3.42, 3.55 m/s for seeds 2, 3, 5 instead of 4.41), by setting `entry_speed_mps` of the arrival, gives `goal_reached` at ticks 159, 159, 161 on all three seeds, the same as with the switch fully off.

### Fix sketch (smallest first)

1. Admission, `native/core/world/world.cpp` lines 1049 and 1055 (and the same expression at 1033 and in `queued_entry_speed`, line 986):

```cpp
// before: speed = std::sqrt(2.0 * braking * spacing);
const auto& ix = scenario.interaction;
const double buffer = ix.longitudinal()
    ? ix.response_buffer(sample_reaction_traits(ix.seed, req.id, ix.params), braking) : 0.0;
speed = buffer > 0
    ? stationary_safe_speed(spacing, braking, scenario.dt + buffer, kTolerance)   // the driver's own stationary limit (longitudinal.cpp:126-128)
    : std::sqrt(2.0 * braking * spacing);
```

`sample_reaction_traits` is deterministic from `(seed, id)`, so the admitted car and the driver use the same traits. OFF is unchanged (`longitudinal()` false).

2. Optional, closes the OFF hole too, behind the switch so the neutrality pins hold: in `gate_ahead` line 800 keep the hold for a car that has crossed the line but not entered the section and has no permission:

```cpp
const bool crossed = hold + kTolerance < front && front <= tr.entry;   // beyond the line, before the section
if (hold <= front + horizon && (hold + kTolerance >= front || (scenario.interaction.jerk && crossed)) && ...
    return {0.0, "single_lane_yield"};   // stop where it is (gap 0), brake at capability
```

Fix 1 alone removes the regression on the three seeds (emulated above); fix 2 is defence in depth for cars that are in range but late.

## 2. unsignalized/all-way-stop

Scene: four approaches with a `stop_controls` row each (`min_stop_s` 0.4) in one all-way stop; `ego` enters the north approach at tick 4 at 8 m/s, front 18 m from the line (the car's centre stops at station 41.685). Flags per run on seed 3 (the other failing seed, 4, behaves the same); trait of `ego`: reaction time 0.353 s, brake jerk 6.32 m/s3.

| Flags | Goal tick | Tick the speed first reaches 1e-8 | `stop_sign_full_stop` | `stop_sign_pass` |
| --- | --- | --- | --- | --- |
| none | 121 | about 51 | 56 | 57 |
| `jerk` | 168 | 99 | 103 | 104 |
| `reaction` | 192 | 123 | 127 | 128 |
| `reaction` + `jerk` | time limit 240 | 174 | 178 | 179 |

(`stop_sign_full_stop` is logged when the car has been counted stopped for `min_stop_s` = 4 ticks, that is 4 ticks after the speed first reaches 1e-8; the 127 of `reaction` is read from the pass tick 128.)

### Trace, seed 3, `jerk` only (ego speed v, applied a; the stop line is at station 41.685)

| tick | 40 | 44 | 48 | 52 | 56 | 60 | 66 | 72 | 78 | 96 | 100 | 103 | 104 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v (m/s) | 2.47 | 0.99 | 0.422 | 0.142 | 0.040 | 0.0106 | 0.0014 | 0.0002 | 0.0000 | 0.0000 | 0 (wait `stop_sign`) | 0 | 0.24 |
| a (m/s2) | -4.00 | -2.76 | -1.12 | -0.48 | -0.155 | -0.043 | -0.006 | -0.001 | -0.000 | -0.000 | 0 | 0 | +2.40 |

`none` for comparison: v = 0.0324 at tick 49, 0.0013 at 50, exactly 0 at 51, `stop_sign` wait from 52, pass at 57. In `jerk` the speed halves every two ticks (ratio 0.71 per tick from tick 56 on) and shows 0.0000 at four decimals from tick 78, but the car does not count as stopped until tick 99.

### Mechanism

1. With a response buffer the stationary limit is `stationary_safe_speed(room, braking, dt + buffer)` (`longitudinal.cpp:126-128`, buffer = `response_buffer` = reaction time if `reaction`, plus `braking / (2 * jerk)` if `jerk`, `interaction.cpp:109`). For small room this is `v = sqrt((b tau)^2 + 2 b room) - b tau`, about `room / tau` with `tau = dt + buffer`. Without the buffer it is `sqrt(2 b room)`, which hits `room <= tolerance` (1e-8, `stationary_safe_speed` returns 0) in a few ticks.
2. With `v ~ room / tau` each step removes `v * dt`, so `room(n+1) = room(n) * (1 - dt / tau)`: a geometric decay, never zero. Predicted ratio per tick: `reaction` 1 - 0.1 / (0.1 + 0.353) = 0.779, measured 0.779 (exact); `jerk` 0.760 predicted (ramp state adds a little), measured 0.711; both 0.870 predicted, 0.859 measured. The time to cross from 1e-3 m/s to 1e-8 m/s at a ratio of 0.71 is about 35 ticks, at 0.78 about 47 ticks, at 0.86 about 80 ticks: the observed 99, 123, 174.
3. The only thing that makes the speed exactly zero in the buffered path is the rest-snap roll (`kRestSnapMps` 0.1 m/s, `longitudinal.cpp:135-143`), and it is gated to a stationary leader: `input.leader_headway != 0.0 && input.leader_speed == 0.0 && leader_limit < rest_snap_mps` (line 137). A stop line is not a leader, so it never applies.
4. The stop-sign count needs `agent.speed <= kTolerance && step_res.next_speed <= kTolerance` with `kTolerance = 1e-8` (`world.cpp:2690`, `stopped_ticks` increment 2708), then `min_stop_s` (0.4 s) more. So the car stands at the line, visibly at rest (under 1 mm/s from tick 66) while the stop-sign rule has not started its 0.4 s count. In the stop-sign queue every extra tick the ego needs to count its stop shifts it behind the other approaches; with `reaction` and `jerk` together the stop completes at tick 178 of 240, and seeds 3 and 4 run out of time.

### Bug or design gap

A bug: the buffered stationary limit introduces an asymptote the design never intended. The plan says the response (reaction delay and ramp) applies to events from outside normal flow and that "normal-flow core spontaneous events add no delay" (plan section 3.2, K1); a stop at a stop line is a normal-flow event. The buffer was meant to lengthen the braking distance, not to prevent the car from ever coming to rest. The same decay affects every car stopping at any stationary obstacle (red signal, yield line, queue end), not only the stop sign; the stop sign is where the test of exact rest turns it into a visible wait. I did not measure the other cases.

### Fix sketch

Smallest: make the existing rest-snap roll also apply to the buffered stationary limit. `native/core/longitudinal.cpp` line 137 (inside `advance_longitudinal_vehicle`):

```cpp
// before: if (!plan.safety_brake && input.leader_headway != 0.0 && input.leader_speed == 0.0 && leader_limit < input.rest_snap_mps) {
const bool leader_rest = input.leader_headway != 0.0 && input.leader_speed == 0.0 && leader_limit < input.rest_snap_mps;
const bool buffered_rest = input.stationary_response_s > 0 && obstacle_limit < input.rest_snap_mps;   // the buffered stop-line approach
if (!plan.safety_brake && (leader_rest || buffered_rest)) {
```

The roll then moves the remaining `room` at `min(rest_snap, room / step)` and stops exactly (the body of the block, lines 138-143, is unchanged), so the speed reaches 0 within one or two ticks of dropping under 0.1 m/s and `world.cpp:2690` is satisfied. The jerk ramp still limits the deceleration (`longitudinal.cpp:150-156`); at that point the brake force is about 0.3 m/s2, far under the capability, so the roll is not ramp-limited. OFF is unaffected (`stationary_response_s` is 0 without the switch). Acceptance check: the ON sweep of the two scenes, expecting 5 of 5 goals for all-way-stop and no change for the other eight v0 templates.

An alternative (not preferred): widen the full-stop test at `world.cpp:2690` to `kRestSnapMps`. It hides the asymptote for the stop sign only and leaves the car creeping in front of other obstacles.

## Shared cause with the US-101 cut-in contacts?

Not verified, only a pointer: both scenes come from stopping or admission calculations that assume instant capability somewhere and add the ramp somewhere else. Admission (`try_admit_to_road`) and the single-lane gate use instant braking, and the moving-leader limit (`moving_leader_speed`, `longitudinal.cpp:73`) takes no buffer term of its own (the headway is `max(normal_headway, safety_buffer)`, `world.cpp:2413`, not their sum), while the stationary limit does. If the US-101 contacts involve a cut-in follower braking for a moving leader, the leader-limit path is the one to check first. The lane-change gap check does include the buffer (`checks.response_buffer`, `world.cpp:5142`).

## Reproduction

```js
import { Episode } from "port/episode.mjs";
import { buildScenario } from "port/suite/v1/index.mjs";
const build = buildScenario("narrow-road/meeting", 2, { interaction: "on" });
Object.assign(build.scenario.manifest.closed_loop.interaction, { reaction: false, intrusion: false, sidestep: false }); // jerk only
const ep = new Episode({ build, backend: "cpp" });
let r = ep.reset(); while (!ep.ended) r = ep.step(null);   // ego_collision at world tick 89
// all-way-stop: buildScenario("unsignalized/all-way-stop", 3, { interaction: "on" }) with intrusion and sidestep false
```

## Fixes implemented (2026-12-07, same branch)

Files and lines are in the commit; summary:

- `native/core/world/world.cpp`, `admission_buffer` / `admission_stop_speed` (before `queued_entry_speed`): the admitted speed of a boundary arrival leaves room for the response buffer of the stationary constraints (gate, transfer, merge), with the driver's own `stationary_safe_speed(room, braking, dt + buffer)`; a leader keeps the plain instant-braking bound (an admission leader bound that carried the buffer changed the follower start of `corridor-native-interaction.test.mjs` E3 and L3, so the leader path is untouched). A stationary lane obstacle without kinematics also gets the buffer.
- `world.cpp`, `gate_ahead` (single-lane hold): a car past the hold line, not in the section, not holding a reservation of it, and without the permission keeps the hold (gap 0) when `reaction` or `jerk` is on. A car that already holds the reservation is committed and does not hold (without that exception the shifted-arrival runs deadlocked: both cars waiting). The same car asks for the permission again (`approach`, single-lane planning), so the arbitration sees it.
- `native/core/longitudinal.cpp`, `advance_longitudinal_vehicle`: the buffered stationary limit counts the room as used up under `rest_snap_mps * step / 2` (5 mm), so the car comes to exact rest. The roll of the sketch (`longitudinal.cpp:137`) was tried first and dropped: the roll holds 0.1 m/s until the last tick and the brake ramp cannot stop that in one step, so the car passed the stop line (`gap_intrusion`, `stop_sign_pass` without a full stop); the tolerance version keeps the decay (smooth, ramp-feasible) and ends it.
- `native/core/node_binding.cpp`: `advanceLongitudinalVehicle` takes three optional arguments (19 to 21: response buffer, brake jerk, previous brake) so the kernel can be tested; the argument-count message is now "fifteen to twenty-one" (`research/corridor-g27-overrun.test.mjs` updated).
- `native/core/world/README.md`: one paragraph. Tests: `research/corridor-native-on-v0.test.mjs` (17), measurement script `research/g32/v03-rest-lag.mjs`.

OFF is untouched (all new code is behind `interaction.longitudinal()` or a zero buffer): per-episode frames, actions and scenario hashes of the OFF dev sweeps (B-EVENT and B-RULE, 75 episodes each) equal those of main, and the neutrality pins give 7 identical.

Results, ON dev sweep (5 seeds, 175 episodes):

| | v0 templates reaching the goal | v0 collisions | cell checks | matrix collisions (the injected, exogenous impacts) |
| --- | --- | --- | --- | --- |
| before, B-EVENT | 45/50 | 3 | 125/125 | 20 |
| after, B-EVENT | 50/50 | 0 | 125/125 | 20 |
| before, B-RULE | 45/50 | 3 | none | 15 |
| after, B-RULE | 50/50 | 0 | none | 15 |

The narrow-road meeting with the oncoming arrival shifted by -12 to +30 ticks (45 runs, ON): before 30 contacts or time limits (the contact family above and a deadlock family), after 45 of 45 reach the goal.

Rest lag at other stop types (`node research/g32/v03-rest-lag.mjs`, ticks from the speed first under 0.02 m/s to exactly 0, v0 templates plus the stall and debris cells, seeds 1 to 3; max lag per wait reason):

| Wait reason | OFF | ON before | ON after |
| --- | --- | --- | --- |
| signal (red light) | 3 | 213 | 13 |
| single_lane_yield (yield line) | 3 | not seen (collision) | 10 |
| stop_sign | 3 | 94 | 8 |
| junction_stop | 2 | 106 | 8 |
| queue (car ahead stopped) | 1 | 93 | 1 |
| downstream_queue | 63 | 94 | 11 |
| road_incident | 3 | 94 | 9 |
| road_object | 3 | 99 | 10 |
| filter_return | 3 | 109 | 10 |
| pedestrian_crossing | n/a | n/a | 8 |

So the fix covers all of them: the largest ON lag is 13 ticks (1.3 s, a red light with the largest buffer) against 213 before. The ON lag stays above OFF's 2 to 3 ticks by design: the last 2 cm are approached with the buffered decay, ending at 5 mm before the line. One OFF value, 63 for `downstream_queue` (a motorcycle in the arterial-filtering case), is an OFF property outside this change.

Recorded, not changed: the moving-leader limit takes the buffer only through `headway = max(normal_headway, safety_buffer)` (`world.cpp` around `following_horizon`), the path the coordinator asked to leave alone.
