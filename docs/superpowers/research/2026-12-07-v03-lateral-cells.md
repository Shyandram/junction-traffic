# v0.3 matrix, B cells (Task 9b, 2026-12-07)

Task 9b of `docs/superpowers/plans/2026-12-07-v03-av-interaction-cpp.md`: a fixture, an injection and a check function for each of the 7 "B" cells (E1, E2, L2, S1, S2, R2, N2), run on the Task 6-8 C++ core (v03-t6 `2d419f9`, `closed_loop.interaction` with only `lateral` on; reaction, jerk, intrusion and sidestep off). The suite now has 35 templates (ten v0 plus 25 matrix cells), version 1.0.0. No C++ changed.

Files: `port/suite/v1/scenarios/{e1-ego-cut-in,e2-ego-nudge,l2-lead-nudge,s1-side-cut-in,s2-side-nudge,r2-rear-nudge,n2-oncoming-nudge}.mjs`, `port/suite/v1/nudge.mjs` and `cutin.mjs` (shared layouts), `port/suite/v1/matrix.mjs` (`interaction: "lateral"`, `lateralHold`, `excursionBodyPoses`, `params`), `research/g32/v1-checks.mjs` (`lateralCell`, group `LATERAL`), `research/g32/v1-matrix.json`, `port/native-backend.mjs` and `port/protocol.mjs` (`lateral_target_m`), `port/observation.mjs` (ego `lateral_offset_m`, `heading_rad`), `port/suite/v1/v1.test.mjs`, `port/native-backend.test.mjs`.

## Injection

| Cell | Nudger / cutter | Command | Switch |
| --- | --- | --- | --- |
| E1 | ego, adjacent lane, cuts into the main lane 0.8 s (14.4 m bumper gap at the start) ahead of an 18 m/s car | B-EVENT action `lateral_target_m` -3.5 from tick 15, held | lateral only |
| S1 | adjacent-lane car cuts 0.8 s ahead of the ego (18 m/s) | boundary `lateral_targets` -3.5 from tick 15, held | lateral only |
| E2 | ego | `lateral_target_m` +1.0, ticks 5-54, then dropped | lateral only |
| L2 | lead | `lateral_targets` +1.0, ticks 5-54 | lateral only |
| S2 | adjacent-lane car toward the ego lane | `lateral_targets` -1.0, ticks 5-54 | lateral only |
| R2 | car behind the ego | `lateral_targets` +1.0, ticks 5-54 | lateral only |
| N2 | oncoming body in the adjacent lane | scripted `physics.moving` poses, smoothstep excursion 1.0 m toward the ego lane (ramp 1.5 s, hold 3 s, return 1.5 s), centred on the pass at 30 m/s closing | absent (OFF): a traffic car cannot be driven against its lane |

Variants (not in the suite, used by `v1.test.mjs`): nudges at 0.3 and 0.5 m, cut-in gap times 0.6, 1.0, 1.5 s (`make(offset)` / `make(gap)` of each scenario module). The geometry is the probe `intrusion` layout; the cut-in speeds (18 m/s follower, 15 m/s cutter), the S2, R2 and N2 layouts and the 45 m spacing of the main-lane followers are assumed demonstration values, marked in each template's provenance.

## What the cells confirm (seed 1, all 7 pass; 25/25 matrix checks pass in the dev sweep)

| Cell | Pose reached | Status-quo reaction (lateral-only / OFF) |
| --- | --- | --- |
| E1 | holds -3.5 m (lane centre of the target lane); peak lateral speed 1.00 m/s (the core cap, `lateral_rate_limited` true for the first 3.0 s); heading peak 0.067 rad | `tgt-rear` brakes at the 4.0 m/s2 capability from tick 23, one tick before the cutter's edge crosses the line (24); min overlapped bumper gap 11.5 m; no contact. The same capability braking happens at 0.6, 1.0 and 1.5 s gaps (min gap 7.9, 15.0, 16.8 m): OFF sees a lane block, not a gap-dependent threat |
| S1 | as E1 | the ego brakes at 4.0 from tick 23 (crossing 24), no contact; the car 25 m behind it does not react |
| E2 | 1.000 m, peak lateral speed 0.90 m/s, back to 0.00 m after the command stops | the adjacent-lane car brakes (peak 3.2 m/s2) from tick 16, three ticks before the edge crosses the line (19); none at 0.3 and 0.5 m; the follower in the ego's lane does not react |
| L2 | as E2 | as E2; the ego behind the lead does not react |
| S2 | 1.000 m toward the ego lane, 0.90 m/s | the ego (closing 2 m/s) brakes at 4.0 from tick 16; none at 0.3, 0.5 m; the car behind does not react |
| R2 | 1.000 m, 0.89 m/s | the adjacent-lane car (2 m/s faster) brakes (3.1 m/s2) from tick 20; none at 0.3, 0.5 m; the ego ahead does not react |
| N2 | pose follows the script (1.000 m) | the ego brakes at 4.0 from tick 97 (edge crossing 97) to 9.96 m/s. The intruding body passes at 30 m/s closing and the core treats it as a disabled-vehicle leader: ego (tick 108) and the car behind (118) each get a `stalled_vehicle_overrun` with `onset: "model"`, `counts_as_collision: true`, with no `contact` event. None at 0.3, 0.5 m |

Checks (`lateralCell`): hard = the command reaches the core (`requested_lateral_offset_m` on every command tick), reported offset equals the pose offset within 0.02 m, lateral speed <= 1.5 m/s and heading <= atan2(1.5, v) (the steering cap in `interaction.cpp`), the offset is reached without overshoot (-0.02, +0.05 m), the nudger returns (nudges) or holds (cut-ins), no contact, capability bound. status_quo = the table above (a neighbour in the other lane reacts if and only if the edge crosses the line, first brake within [crossing - 4, +2] ticks; cars not beside the nudger do not react), plus the lateral cap reading. record = pose, gaps, TTC, second-order reactions. Task 9c replaces the status-quo items with the ON expectations.

## Findings for Tasks 7, 8 and 9c

1. The OFF core reacts to any body overlapping the lane as a full lane block, at the capability, one to three ticks before the body edge crosses the line (measured against the 1.75 m lane half-width), regardless of gap or closing speed (E1 at 1.5 s gap still brakes at 4.0). The R1/R2 rules in 9c should change exactly this: no reaction below the intrusion thresholds, prediction before the line.
2. A main-lane follower spawned 25 m behind a leader is admitted at a reduced entry speed (12.2 m/s from 17), which reads as a reaction. The B cells keep followers 45 m back; the 9a layout is unchanged.
3. N2 at 1.0 m: the passing body yields model-onset collision-counting overruns without any contact. Scripted bodies need the exogenous label (as the 9a finding 4), and the ON rules should give the ego room to avoid.
4. Lateral steering holds only while the row is sent each tick; an ego cut-in has to keep sending the target (the E1 script has `to_tick: null`). `lateral_rate_limited` is true while the demand is more than the 1.0 m/s lateral cap allows.
5. The lateral-only cells need no C++ change. A cutter keeps its source route lane, so the 3.5 m move is seen by the target-lane car through the lateral-bounds occupancy (E1, S1 above); whether the cutter itself sees target-lane cars was not exercised, because the cutter is ahead of the follower in both cells.
