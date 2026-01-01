# v0.3: why ON produces more contacts than OFF in cut-ins (2026-12-07)

Follow-up to `2026-12-07-v03-ngsim-us101.md`, which found 99 sim contacts in ON against 78 in OFF out of 438 replayed events. This note is a diagnosis on synthetic scenes only. No US-101 row was read again, nothing was tuned toward field data, and no C++ was changed. The installed main build (CLI hash `dc1298da...`) was used, one core, `thermal-run`, Tctl at most 61 C.

Code: `research/g32/v03-on-contacts-sweep.mjs` (scenes, modes, summariser, `analyticMinGap`). Scenes are built from the published ranges in the plan and in `port/suite/v1/cutin.mjs` (time gaps 0.6 to 1.5 s, follower 18 m/s and cutter 15 m/s as demonstration values) plus the lateral speed of a 4 s lane change (0.9 m/s) and stop-and-go bumper gaps of 0.5 to 5 m. The summary JSON from the data run holds no gap or closing-speed distribution, so I could not compare an analytic gap with the field distribution. That comparison needs G27 data, not this note.

## Short answer

There are two causes, and only one of them is a bug.

1. **A real C++ mechanism bug, in the in-lane sidestep (R5a).** When a follower decides to sidestep, it drops the cutter from its hazard strip for about three ticks, so it stops braking and the jerk ramp restarts from zero. Capability braking then comes 0.4 to 0.5 s later and the follower hits a cutter it would have missed. Over 420 synthetic runs per mode (60 follower ids, 7 tight cut-ins), OFF lost 0, ON without sidestep lost 33, ON with sidestep lost 53. Twenty of the 63 sidesteps (32 %) turned a clean stop into a contact. In the US-101 ON run there were 61 sidestep events and 21 more contacts than OFF; the sizes are consistent, but that is a coincidence of scale until the run is repeated with the fix (which needs the third look, so not now).
2. **The reaction delay plus jerk ramp is working as designed, and it costs about 0.6 s of braking onset against OFF.** It is a consequence of the unfitted priors (0.4 s delay, 8 m/s3 jerk, 0.5 s prediction horizon), not a coding error. Below a gap of roughly (closing speed x 1.2 s) ON cannot stop, while OFF, which brakes at full capability 0.3 s before the lane line is crossed, can. That is a parameter question for G27 and the user.

## Q1. Is the delay applied where it should not be?

Partly. The delay itself is the D54 base value (0.4 s median, sampled per vehicle). The "unexpected" extra (`unexpected_delay_s`) is 0 in the priors, so the exogenous label adds nothing here. What the label decides is whether a delay is applied at all:

- `world.cpp:5030` puts every `physics_actors_` body into `exogenous_sources`; `world.cpp:5041-5045` adds every moving physics body to the intrusion actors; lateral-steered traffic cars (`world.cpp:5050-5054`) also become intrusion actors. `perceived_source` (`world.cpp:2214`) then makes the follower ignore such a source until `now >= due` (`world.cpp:2464-2470`).
- A core lane change is not in that list. Evidence from the sweep (`corelc`): a policy lane change starts only when the target follower's gap is large (OFF at 45 m, ON at 41 m at 15 m/s; blocked below that), and no `interaction_perceived` event is ever produced for the target follower. The lane-change check includes the response buffer (`world.cpp:5142-5147`), so a core cut-in never produces a tight gap. This is the D13 (b) guarantee of the design, and it holds.
- A scripted pose body (the replay) and a laterally steered traffic cutter (the v1 cut-in cells) both go through the delay. Lateral-steered cutter, 10 tight gaps: OFF lost 1, ON 7 of 10, ON without reaction 1.
- A replayed leader that never leaves its lane is also delayed once, at first sight (perceived at tick 8 to 27 of the run). In 36 braking-leader scenes (gap 2 to 6 m, leader braking at 3 to 4 m/s2, brake onset at tick 4, 10, 30) nobody was lost in OFF or ON, so this is a classification oddity with no contact consequence in the cases I tried.

So the design intent "normal flow: D54 base, exogenous only for injected events" is honoured, with one reading to confirm: a replayed body from data is an injected body for the core, so it is exogenous, while the real-world event it represents is a normal cut-in. That is a decision for the user, not a bug. See "Recommended fix".

Should R1 prediction reset or shorten the delay? Not in the current rules. The delay clock starts when the cutter first becomes the nearest leader (`world.cpp:2221`), which with R1 is the tick of `interaction_intrusion`, so R1 does start the clock early, but it does not shorten the delay. The result is in Q2.

## Q2. Does R1/R2 start braking later than the OFF stopped-body rule?

Yes, by about 0.6 s, and it is the sum of the delay and the ramp, partly paid back by early detection. Ticks are 0.1 s; the cutter's body edge crosses the lane line at the "crossing" tick. Case: follower 10 m/s, cutter 6 m/s, lateral speed 0.9 m/s, 3 m bumper gap at the crossing.

| Look | Detected (R1) | Perceived (delay over) | First braking | Capability braking (3.8 m/s2 or more) |
| --- | --- | --- | --- | --- |
| OFF | none | none | tick 37 | tick 37 (3 ticks before crossing at 40) |
| ON full | 33 (7 ticks before) | 38 (5 ticks later) | 39 | 43 (3 ticks after crossing) |
| ON, no reaction | 33 | none | 34 | 38 |
| ON, reaction only (no R1) | none | 42 | 42 | 42 |
| ON, fixed timing (sigma 0, jerk width 0) | 33 | 37 (exactly 4 ticks) | 38 | 42 (exactly 5 ticks after) |

Why OFF is early: I did not trace the code, but the numbers fit the yawed footprint: a cutter with 0.9 m/s lateral and 6 m/s forward speed is yawed 8.5 degrees, which widens its lateral half-extent from 0.89 m to 1.22 m, so the lane line is touched about 0.4 s before the nominal edge crossing (tick 36.7 against 40.4). Why ON is later: R1 detects 0.7 s before the crossing (prediction horizon 0.5 s plus the inward-speed gate), but the 0.4 to 0.5 s delay uses that lead up, and the 0.5 s ramp (4.0 / 8 m/s3) delays full braking by another half second. In ticks this is the same +0.57 s median difference the data run showed (+0.53 s against -0.04 s).

Lengthening the R1 horizon does not close the gap in the scenes where the lateral motion only starts 1 s before the crossing (horizon 1.0 s and 1.5 s: detection at tick 31, the earliest possible, capability braking at tick 41, still after OFF at 37). That is a sensitivity run, not a recommended setting.

## Q3. Is there enough deceleration left?

`analyticMinGap` gives the bumper gap at the instant the follower starts to react, below which contact is unavoidable at constant speeds, with the cap 4.0 m/s2, jerk 8 m/s3 and a delay (0.5 s used for the table; it is the median-ish delay seen in the sweep).

| Closing speed (m/s) | Instant brake, no delay (OFF-like) | Jerk ramp only | Ramp plus 0.5 s delay |
| --- | --- | --- | --- |
| 2 | 0.50 m | 0.96 m | 1.96 m |
| 3 | 1.13 m | 1.83 m | 3.33 m |
| 4 | 2.00 m | 2.96 m | 4.96 m |
| 6 | 4.50 m | 5.96 m | 8.96 m |
| 8 | 8.00 m | 9.96 m | 13.96 m |
| 9 | 10.13 m | 12.33 m | 16.83 m |

The sweep agrees with the analytic table once you add the time lead (R1 detection 0.7 s before the crossing adds closing x 0.7 m to the gap at the start of the reaction; OFF brakes 0.3 s before the crossing). For follower 10 m/s and cutter 6 m/s: OFF stays clear down to 0.5 m at the crossing; ON is lost at 0.5 and 1 m and survives at 2 m. For follower 14 and cutter 5 (9 m/s closing, plan time gaps 0.6 to 1.5 s, gaps 8.4 to 21 m): ON is lost at 0.6 s (8.4 m), survives at 0.8 s with 2.4 m left; OFF keeps 2.3 m at 0.6 s. In the plan's full gap range (24 scenes, follower 14 and 18 m/s, closing 3, 6 and 9 m/s) OFF loses 0, ON 1.

## Q4. Is anything wrong in the C++?

- **Delay counted twice: no.** With reaction sigma 0 the perceived tick is exactly detection plus 4 ticks (0.4 s). Capability braking is exactly 5 ticks later (4.0 / 8 = 0.5 s ramp). The delay and the ramp are in sequence, once each.
- **Ramp restarting every tick: no, but it does restart whenever the planned braking falls to zero.** The ramp state is `response->brake_mps2` (`world.cpp:2654`), set from the applied brake each tick. A tick with no braking sets it to zero and the next braking tick climbs again from zero.
- **Sidestep: this is the bug.** Minimal repro (no data): `poseScene({ v: 10, u: 6, gapM: 3, vlat: 0.9, folId: "fol-4" })` from the sweep script, ON full against ON without sidestep:

  | Tick | 37 | 38 | 39 | 40 | 41 | 42 | 43 | 44 | 45 | 46 |
  | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
  | With sidestep, brake (m/s2) | 0.35 | -0.35 | 0 | 0 | 0.35 | 1.06 | 1.77 | 2.48 | 3.19 | 3.85 |
  | Without sidestep, brake | 0.35 | 1.06 | 1.77 | 2.48 | 3.19 | 3.85 | 4.0 | 4.0 | 4.0 | 4.0 |

  Sidestep chosen at tick 37 (`interaction_sidestep`), brake released at ticks 38 to 40, ramp restarted at 41, capability braking 4 ticks later than without; the follower with sidestep hits the cutter, the one without does not. Mechanism: `world.cpp:2434` replaces the lane-wide hazard strip with the follower's own body strip as soon as `agent.sidestep` is set; the cutter's extents come from the 0.5 s prediction, so the cutter looks "separated" from the narrowed strip for a few ticks, the plan stops braking, and `response->brake_mps2` falls to zero (`world.cpp:2654`). `select_sidestep` (`world.cpp:2161-2210`, `choose_in_lane_sidestep` in `reaction.cpp:157`) accepts a hazard whose predicted edge is still moving inward; a car finishing a lane change ends centred in the lane and no 0.7 m offset can avoid it, so the sidestep is chosen exactly when it cannot work, and then it removes the braking that could have worked.
- **Sidestep not engaging: it engages at the sampled probability** (9 of 60 ids per scene, 15 % of ids as designed) and a deterministic draw per (follower, leader) pair; with the default id pair of the first sweeps the draw was above 0.15, so those scenes show no sidestep and no difference between ON and ON without sidestep.

## Synthetic sweep

Count of runs in which the follower ended in contact or physics takeover. Modes: ON = reaction + jerk + intrusion + sidestep with the frozen priors; "no sidestep", "no reaction" and so on switch one part off.

| Scene (runs) | OFF | ON | ON no sidestep | ON no reaction | ON no jerk | ON reaction only | ON intrusion only | ON jerk only |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pose, plan gaps (54) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| lateral-steered, plan gaps (18) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| leader braking in lane (27 + 24) | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pose, plan speeds and closing 3 to 9 m/s (24) | 0 | 1 | 1 | 0 | n/a | n/a | n/a | n/a |
| pose, tight gaps 0.5 to 5 m (45) | 0 | 3 | 3 | 0 | 1 | 4 | 0 | 2 |
| lateral-steered, tight gaps (10) | 1 | 7 | n/a | 1 | n/a | 1 | n/a | n/a |
| sidestep ids: 7 scenes x 60 ids (420) | 0 | 53 | 33 | 0 | n/a | n/a | n/a | n/a |

Pose, tight gaps, extra modes: fixed timing 2, horizon 1.0 s 3, horizon 1.5 s 3, sidestep probability 1 gives 8. "Pose, plan gaps" is gaps of 0.5, 0.8, 1.2 s at 6, 10 and 14 m/s, closing 0 and 3 m/s, lateral speed 0.5, 0.9, 1.5 m/s.

Two readings of the table. First, contacts need a tight gap and a real closing speed: nothing is lost in the plan's range at 3 m/s closing, in OFF or ON. Second, in every row the contacts follow the reaction delay (ON without reaction loses nothing, matching OFF) and, on top of that, the sidestep (the last row).

## Recommended fix

1. **Sidestep brake release (bug fix, no decision needed for the fix itself).** While a sidestep is active, keep the hazard check on the lane-wide strip or hold the previous braking demand until the cutter is clear of the sidestepper's whole predicted path, and do not let a sidestep reset the jerk ramp. The repro above and the 420-run sweep are the failing test; the pass condition is ON with sidestep never worse than ON without sidestep in those scenes. I would also make `select_sidestep` refuse a hazard whose inward speed is still positive, since it cannot clear a car that ends in the middle of the lane. That second point changes what R5a does, so it should be confirmed by the user, but with it only the delay-driven contacts are left.
2. **Reaction delay and ramp (user decision, not a bug).** ON is more cautious in ordinary traffic (the response buffer is in the headway) but blind for about 1 s to a cutter that appears closer than closing speed x 1.2 s. Whether the field has contacts in that range is a G27 question: the third look is reserved for that, and I would not retune the 0.4 s, 8 m/s3 or 0.5 s horizon against US-101. If the user wants the replay to be fairer meanwhile, the open question is whether a replayed body should be exogenous at all (the delay is real for an injected hazard, but a data cut-in is a normal event); that is a rule choice under R3 and should be decided before the third look.
3. After fix 1, the US-101 ON run should be repeated only as the reserved third look, together with any change from item 2. I do not recommend a rerun for fix 1 alone.

## Reproduce

```
source .junction-env/activate.sh
node research/g32/v03-on-contacts-sweep.mjs out.json pose-tight   # also: pose-plan, lateral-tight, corelc, sidestep-ids, leader-tight
```
Each scene runs in a few seconds on one core.

## Fix applied (2026-12-07, same branch)

- `world.cpp` (the former line 2434): a sidestepping car no longer swaps the braking strip for its own body width, so braking is planned as for any other car; the offset is added on top.
- `world.cpp` near line 2654: while a sidestep is active or just chosen, the jerk-ramp brake level decays at the jerk rate instead of dropping to zero.
- `choose_in_lane_sidestep` (`reaction.cpp`, binding now 8 arguments) refuses a hazard whose inward speed is above the driver's R2 threshold; `OccupancyIntervalInfo::inward_speed_mps` carries the speed from `recognize_intrusions`.
- Result on the same sweeps: the 420-run sidestep sweep gives OFF 0, ON 33 (53 before), ON without sidestep 33, and 0 sidesteps in cut-ins; N2 at 1.0 m still sidesteps. The 33 left are the reaction delay plus ramp (cause 2), unchanged by design.

## Follow-up: is the planner under-budgeting for its own delay? (2026-12-07)

Question: the moving-leader limit (`moving_leader_speed`, `longitudinal.cpp:73`) has no buffer term, and the headway is `max(normal_headway, safety_buffer)` (`world.cpp:2415`), not their sum; only the stationary limit adds the response buffer. Do the 33 + 3 + 7 contacts that remain after the sidestep fix come from delay-plus-ramp physics, or from a planner that does not budget for its own delay? Synthetic scenes only, no data read, no C++ committed.

**Classification: neither a bug nor an under-budget. The remaining contacts are unavoidable at the gap the follower has when it perceives the cutter (physics of the priors). The max-versus-sum point is a design reading, not a defect, and a local sum patch changes none of the contacts.**

### 1. Gap at perception against the analytic minimum

`research/g32/v03-on-contacts-budget.mjs` reruns the three contact scenes in ON (120 + 45 + 10 runs, the same ones as above, minus the cells with a cutter at rest, which are not valid arrivals and were counted as errors, not contacts, in the earlier tight sweep) and, for every run that ends in contact, reads the bumper gap and the closing speed at the tick of `interaction_perceived`. The delay is already spent at that tick, so the test is: could a follower that starts the jerk ramp right then have avoided the cutter? The analytic minimum is the "jerk ramp only" column of the table above (`analyticMinGap(closing, { tau: 0 })`).

| Scene | Contacts | Gap at perception below the ramp minimum | Gap at or above the minimum (planner under-budgets) |
| --- | --- | --- | --- |
| Sidestep ids (420 runs) | 33 | 33 | 0 |
| Pose, tight gaps (36 valid cells) | 3 | 3 | 0 |
| Lateral-steered, tight gaps (10) | 7 | 7 | 0 |

Examples (gap at perception against the ramp minimum, closing about 4 m/s): 2.4 against 2.9 m; 1.3 against 2.9 m; 0.9 against 2.9 m; at closing 4.2 m/s, 0.3 to 2.8 m against 3.2 m. The closing speed of the contact runs is 4 m/s, for which the instant-brake minimum is 2.0 m and the ramp minimum 2.9 m; some contact runs sit between the two (for example 2.2 m at perception), which is the 0.9 m the 0.5 s ramp costs. Every contact lies below the minimum that perfect planning from the perception tick could not beat. Nothing was lost above it.

### 2. Local patch (not committed, reverted)

Patch: `world.cpp:2415` `const double headway = normal_headway + safety_buffer;` instead of `std::max(...)` (the buffer then enters the moving-leader limit additively). Rebuilt in `.verification/nbuild`, then reverted with `git checkout` and rebuilt; the base results were reproduced afterwards (43 contacts, 40/40 ON acceptance tests).

| Check | Base | Patched |
| --- | --- | --- |
| Sidestep ids, 420 runs: OFF / ON / ON no sidestep / ON no reaction | 0 / 33 / 33 / 0 | 0 / 33 / 33 / 0 |
| Pose, tight gaps (45): OFF / ON | 0 / 3 | 0 / 3 |
| Lateral-steered, tight gaps (10): OFF / ON | 1 / 7 | 1 / 7 |
| Pose, plan time gaps (24): OFF / ON | 0 / 1 | 0 / 1 |
| Leader-tight (24 scenes): OFF / ON | 0 / 0 | 0 / 0 |
| `v1-neutrality-pin.mjs --check` | 7 identical | 7 identical (OFF untouched) |
| `g32-on-sidestep`, `corridor-native-interaction` | pass | pass (4/4, 23/23) |
| `v1-acceptance-on` (40) | 40 pass | 39 pass, 1 fail: the N5/P5 injected-impact labelling test |
| `bench-v1 --split dev --planner B-EVENT --interaction on` | 125/125 cell checks | 125/125 |

The patch is active: in settled following it widens the gap (follower 14 m/s behind a cutter at 11 m/s: minimum bumper gap 11.7 m to 19.5 m at the 1.5 s plan gap), and it changes how the N5/P5 impacts are approached. It does not change one contact.

### 3. Why the existing form is adequate where the delay can be budgeted

- The design asks for exactly this amount: R4 (design section 5.5) says the D13 (b) safe speed must include the ramp loss (about v times t_ramp / 2), and the v0.3 plan (Task 7, line 173) says D13 (b) and the D35 gap acceptance must include the reaction time and the ramp loss. `response_buffer` is the reaction time plus braking / (2 x jerk), which is that amount in seconds, and `world.cpp:2415` uses it as a floor of the following headway; the default normal headway is 1.0 s (`scenario.cpp:377`) against a buffer of about 0.65 s, so the floor does not bind at default settings and the normal headway already covers it. The buffer binds only where the normal headway is lower (low-speed headway, or a slow driver).
- Evidence that a followed, braking leader is covered: 87 scenes of an in-lane replayed leader that brakes (27 + 24 sweep scenes at 1 to 3 m/s2, bumper gaps 0.5 to 8 m, 3 to 14 m/s; 36 more at 3 and 4 m/s2 starting at tick 4, 10 or 30, gaps 2 to 6 m) end in no contact in OFF or ON.
- A cut-in is a different case: the cutter becomes a hazard 0.7 s before the line, the follower ignores it for its reaction time (by design for an exogenous event) and then ramps. A planner cannot budget for an event it is not allowed to see yet. The only lever is the time at which it sees it (R1 horizon, reaction time, jerk), and those are the priors that G27 fits.

### Recommended action

No C++ change for the remaining contacts. If the strict additive reading of R4 is wanted for normal flow (a more conservative following gap, +0.65 s of headway in ON), the change is one line at `world.cpp:2415`, and it needs a user decision under D20 (it alters normal-flow spacing, and it breaks the N5/P5 labelling expectation in `research/g32/v1-acceptance-on.test.mjs` as it stands). Neither the plan nor the design asks for it. The contacts that remain are for G27, with the reserved third look.
