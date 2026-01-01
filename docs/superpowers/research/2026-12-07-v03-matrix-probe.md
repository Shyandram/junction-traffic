# v0.3 matrix probe (2026-12-07)

Task 2 of `docs/superpowers/plans/2026-12-07-v03-av-interaction-cpp.md`. Question: for each of the 25 matrix cells, does the injection work on the C++ core today, and what does the status quo do? Build: the installed main build (c17c857), no rebuild, behaviour switch absent (there is none yet), `closed_loop.behaviour_legacy: "off"` (phase 1b on). Every run: Node 24, `thermal-run` on core 12, one at a time.

Files: `research/g32/v1-probe.mjs` (25 probe runs, each on the JS CorridorWorld and on the C++ CLI with the same recorded action stream), `research/g32/results/v03-probe-results.json` (raw summaries), `research/g32/v1-matrix.json` (the 42-cell matrix, 25 with a scenario, 17 not applicable), `research/g32/v1-neutrality-pin.mjs` and `v1-neutrality.json` (the seven 1b-OFF stream pins).

## Result: the 18 "A" cells

All 18 inject on C++ today. 14 work cleanly and 4 work with a caveat.

| Cells | Probe | C++ result | Caveat |
| --- | --- | --- | --- |
| E3, L3, S3 (hard brake) | `brake-*` | `accelerations` on a non-ego agent works. Asked -6.0 m/s2, applied peak 4.0 (the `car` capability in `native/core/world/profile.h`). The follower brakes 1.0 s later at peak 3.38 m/s2, min gap 5.99 m, no contact | Hard brake at 6 m/s2 is not reachable without a capability override (plan decision 1) |
| E4, L4, S4, R4 (stall) | `fail-*` | `vehicle_failures` stops the agent; the follower queues (min gap 1.7 m); other lane and the car ahead are unaffected. JS and C++ agree | No bypass without a lane-change zone. The failed car's own `wait_reason` is empty in C++ (JS: `vehicle_failure`) |
| E5, L5, S5, R5 (crash) | `accel-into-stopped`, `moving-impact-rear` | A car commanded to 25 m/s toward a stopped car is not stopped by the core: `contact` at tick 112, both cars go to internal physics and are disabled. A scripted `physics.moving` body into a slow car: `contact` at tick 53, the struck car goes to physics and is pushed to 19 m/s | JS rejects overlapping scripted poses ("overlaps active actor"); C++ accepts them and produces contacts |
| N5 (head-on) | `moving-impact-head-on` | scripted body at -20 m/s: `contact` at tick 104, ego pushed backwards | same JS rejection |
| E6, L6, S6 (debris) | `debris-*` | `physics.objects` crate: the follower stops (`wait_reason: road_object`, peak 3.95 m/s2); the other lane is unaffected. JS and C++ identical | No bypass without a zone |
| L1 (cut-out) | `cut-out-policy`, `cut-out-reveal` | A policy `lane_change_request` makes the lead leave and reveal the roadside-stop car; JS and C++ identical | The `roadside-stop` trigger zone used by the phase A E3 scenario does not fire in C++: the lead waits behind the obstruction (no lane-change events) |
| P5, P7 (pedestrian) | `pedestrian-ext-*`, `pedestrian-*` | External `physics.pedestrians` poses: unavoidable case gives contact (8 events) and the car is disabled; avoidable case, the car brakes at 4.0 to 2.3 m/s, no contact (JS 1.98) | A scenario walker on an unsignalised mid-block crosswalk is not an injection in C++: the car never reacts (JS yields). Use external poses |

## Result: the 7 "B" cells

| Cells | Finding |
| --- | --- |
| E1, S1 (cut-in) | A policy lane change is deferred with `target_follower` at 30 m and at 4 m bumper gap behind the changer, and started at 45 m (JS and C++ identical). Tight cut-ins cannot be made with a lane-change request: they need lateral control |
| E2, L2, S2, R2, N2 (nudge) | A scripted `physics.moving` pose already injects the nudge in both engines. Status quo reaction: none at 0.3 and 0.5 m centre offset (the adjacent car passes with a 3.87 m bumper gap, TTC 1.9 s); at 1.0 and 1.4 m, where the body edge crosses the lane line, the adjacent car brakes at the 4.0 m/s2 capability from the crossing (first brake at tick 17 and 14, edge crossing at 19 and 15). No ego lateral action exists in the port or in `StepActions` |

## Answers to the four open questions

1. Is a `physics.moving` body seen as a speed-0 stopped obstacle? Not in lane. A body driven at a constant 10 m/s ahead of a 20 m/s follower is followed as a moving leader (follower converges to 10.0 m/s, min gap 14 to 15 m, peak 1.96 m/s2), in both JS and C++. The G32 K1 finding holds only for lateral overlap: any overlap blocks the whole lane (the braking above), and nothing is predicted. So R1 needs the short-horizon prediction and the lateral part, not the in-lane part.
2. Do `accelerations`, `target_speeds`, `lane_change_requests` work on non-ego agents? Yes, any traffic agent id (C++ only for the first two; the JS boundary rejects them).
3. How do neighbours see a laterally displaced car? Through the scripted pose: only once the body edge crosses the lane line, as the whole-lane block above. The `lateral_offset_m` machinery in `world.cpp` serves motorcycle filtering and was not probed with cars.
4. Does the lane-change clearance check block tight cut-ins? Yes (point E1, S1 above).

## Differences found between JS and C++ (record only)

- `roadside-stop` lane-change trigger: JS fires, C++ does not.
- Scenario pedestrians at an unsignalised crosswalk: JS car yields, C++ car ignores them.
- Overlapping scripted poses: JS throws, C++ proceeds into contact.
- Failed car `wait_reason`: JS `vehicle_failure`, C++ empty.

## Neutrality pins

`research/g32/v1-neutrality.json` pins the seven 1b-OFF streams (`pkg`, `pkg2`, `pkg3`, `pkg5`, `pkg6`, `pkg7`, `pkg8`; packages copied to `research/g32/v1-neutrality/`) as hashes of the c17c857 build run with `behaviour_legacy: "pre-g27"`. The saved baselines (`traffic-cpp` worktree `.verification/cpp/`, local) match for `pkg`, `pkg3`, `pkg5`, `pkg6`, `pkg7`, `pkg8`. `pkg2` differs only by the later `signals_delta` encoding (first difference at line 2), so its saved baselines are stale. `node research/g32/v1-neutrality-pin.mjs --check` (about 10 s on one core) reproduces all seven.

## C++ parity fixes on `v03-gaps`

The original tables record the pre-fix results. The checks below used a worktree Release build on Node 24. Probe comparisons use vehicle and event summaries. The C++ CLI also emits a tick-zero frame.

### P5 and P7 scenario pedestrians

C++ advanced scenario walkers and blocked declared conflict movements. The unsignalised mid-block crossing in the probes has no declared conflict movements, so its walkers supplied no road occupancy. In 1b mode, C++ now projects the walker's start-to-end footprint into lane occupancy as a stationary pedestrian obstacle. The walker checks vehicle footprints at the start of each step, and the car uses the normal braking and overrun logic with the pedestrian constraint.

| Probe | Before, C++ | After, both engines |
| --- | --- | --- |
| `pedestrian-far` | Held 12 m/s throughout | First brake at tick 152, peak deceleration 3.931 m/s², stopped and resumed, final position 524.337 m, no contact |
| `pedestrian-near` | Held 12 m/s throughout | First brake at tick 164, peak deceleration 4.0 m/s², minimum speed 9.6 m/s, one gap intrusion and one pedestrian overrun, no contact |

Ran `v1-probe.mjs --only pedestrian-far,pedestrian-near`. The neutrality check reproduced all seven pinned hashes. The native-core and Studio engine tests passed 25/25 and 4/4. The default catalog accepted 93/93 entries, with all 12 streams selecting C++ and every package manifest replayed directly with its action log where present. The site and boundary used a synthetic OSM junction, and the custom manifest used the built-in corridor. The synthetic merge export loaded an empty substitute for its unused archived topology import, so the audit used no fixture data.

### L1 roadside-stop lane change

The native planner compiled `roadside-stop` zones but skipped them when choosing a manoeuvre. It now finds the nearest marked roadside stop in the source window and requires room for the full lateral transfer and the vehicle's gap before the obstruction. Lane-change events carry the trigger and obstruction ID.

Ran `v1-probe.mjs --only cut-out-reveal,cut-out-policy`. Before the fix, JS started the triggered change at tick 99 and C++ queued behind the obstruction with no lane-change events. After the fix, both started at tick 99, completed one change and left the rear car waiting at the obstruction. Their vehicle and event summaries agreed. The policy control matched before and after, starting at tick 72. With the obstruction moved to 260 m, both engines blocked the transfer with `source_obstruction`.

The neutrality check reproduced all seven pinned hashes. The native-core and Studio engine tests passed 25/25 and 4/4. The catalog accepted 93/93 using the same synthetic inputs.

### E4, L4, S4 and R4 failed vehicle wait reason

For a failed vehicle without a refuge stop point, the native solver applied the failure speed cap but treated its failure room as infinite. It now uses the route end as the fallback stop line, as JS does. A nearer constraint can still supply the wait reason.

Ran `v1-probe.mjs --only fail-lead,fail-rear,fail-adjacent`. In `fail-lead` and `fail-adjacent` the stopped car previously had an empty wait reason in C++, while JS reported `vehicle_failure`. Both now report `vehicle_failure`. In `fail-rear` both still report `queue`. All three vehicle and event summaries matched, including the 1.7 m minimum follower gap in `fail-lead`.

The neutrality check reproduced all seven pinned hashes. The native-core and Studio engine tests passed 25/25 and 4/4. The catalog accepted 93/93 using the same synthetic inputs.

### Overlapping scripted poses

The difference recorded in the original matrix was reproduced on the baseline and the final build. JS rejected the rear and head-on scripted poses with “overlaps active actor” at ticks 53 and 105. C++ reported contact at ticks 53 and 104, respectively. This behavior was outside the three parity fixes.
