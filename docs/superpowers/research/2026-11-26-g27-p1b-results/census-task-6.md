# Census, Task 6 (Step 0 inventory gate, Step 1 tables 1 to 6)

Status: analysis only, from reading the code at HEAD 4f40dce (Task 5 final). No code was run. The stop-and-report items were ruled on 2026-12-02 (Rulings 1b-Y, 1b-Z, 1b-AA and the controller rulings on SR-2, SR-3 and SR-6;
`progress.md`, last block) and the tables below are set accordingly. Line numbers are those of 4f40dce;
the plan's numbers (2026-11-26) have moved. "C++" cites `native/core/longitudinal.cpp` (the centered road batch `advance_centered_batch`, `advance_longitudinal_vehicle`) and
"JS" cites `research/corridor-world.mjs` unless a file is named. Classes follow R23 (physical when crossing means contact with a body or leaving the world; otherwise a rule constraint);
the SR-2 controller ruling applies R23 by the binding term at that tick (a body term or leaving the world is physical, a line is a rule). Counts are at the end.

## Stop and report (all resolved)

The five Step 1 stop conditions and the module count were put to the user and the controller on 2026-12-02. Each item below keeps the finding and states its ruling.

**SR-1. Step 0: capability products that are not on the plan's list. Resolved by Ruling 1b-Z (user).**
Finding: published leader braking, `profile.braking` without grip, put into occupancy intervals and read by the follower as `leader.braking_mps2`: `corridor-world.mjs:570`, `corridor-emergency-passage.mjs:449`,
`corridor-roadside-stops.mjs:188`, `corridor-waiting-transfer.mjs:196`. Ruling: the published value stays the catalogue value without grip (conservative); a new inventory row, `[假設]`, 「前車公布的煞車能力不含抓地力（保守）」,
is revisited in phase 2. The research core is unchanged. The lines that are not capability products are mapped and need no ruling: `corridor-world.mjs:155`, `:375`, `:576`, `corridor-lane-change.mjs:417` (D15 comfort default),
`corridor-lane-change.mjs:500-501`, `:547-548` (use the listed `braking` variable).

**SR-2. R23 classes. Resolved by the controller ruling (applying signed R23, no new rule): class each constraint by its binding term at that tick.**
- `(closedGate, closure)` JS `:916` splits at the source: a scheduled closure is a rule; an incident lane (`trafficAt` adds the incident lanes, `:1994-1999`) is physical (a region, U8). Rows 1.7a and 1.7b.
- `(leaderWaitReason, road_incident)` JS `:1289`: physical (a region, U8 C-58 exposure). Row 1.2.
- `(closedGate, rail_crossing)` JS `:922`: physical (a region: the closed crossing stands for a train; an overrun counts as a collision). Row 1.10.
- `(gateAhead, conflict)` JS `:1051`, `:1061`, `:1070` and the native `ConflictHold`: a rule (the movement entry line; a body contact inside the movement goes through path-conflict, U9). Rows 1.24, 1.27, 1.28, 1.53.
- `lane_change_target` (JS `:1703-1706`), `vehicle_failure` (`:1716-1717`), `protectedGap` (`:1695-1696`): the binding term decides (a body or the world end is physical; a control or refuge line is a rule). Task 7 records the binding term per tick;
  the table rows below split the term and give the class of each. Rows 1.39, 1.42, 1.44, 1.45.

**SR-3. Native flags with no JS reason string. Resolved by the controller ruling: no rows needed.** `BoundaryExit` (2) and `ZipperPace` (256) of the C++ `ResultFlag` (`longitudinal.cpp:211-214`) are not holds (a boundary exit mark; a pacing step, JS event
`zipper_pace`, `:1574`). They are noted in the native flag table and are not constraints.

**SR-4. C-58 `road_failure_hold`. Resolved by Ruling 1b-AA (user).** JS `:3119-3123` is an exempt contact state (an overlap with a road incident means the vehicle has already hit it). It gets an `INVARIANT_EXEMPT_STATES` predicate
(`roadIncidentContact`, with a named test) and a collision event with `onset: "exogenous"`; the existing stop and incident handling stays. Table 3 row 3.1.

**SR-5. Table 6 classes with no handover inside the research core. Resolved by Ruling 1b-Y (user).** Contact between two corridor agents with exogenous onset (restore or import, a disabled vehicle and so on) counts as a collision with
`onset: "exogenous"`: the follower stops at the leader's rear without overlap, a road incident is created at the contact point, and the existing road-incident rules take over (C-58 hold, closure, crew and tow, recovery).
Every corridor-body class in table 6 hands over this way (rows 6.7 to 6.12).

**SR-6. The module count. Resolved by the controller ruling:** 34 JS modules plus the 2 C++ files; the plan's 33 is stale. All of them are mapped below.

## Step 0. Capability products (old line to new line)

Needle counts re-run at 4f40dce: `const braking = profile.braking * grip;` appears 4 times, as planned.

| Plan reference (2026-11-26) | Now | Site | On the plan's list |
| --- | --- | --- | --- |
| world `:937`, `:1050`, `:1445`, `:1591` (`const braking = profile.braking * grip;`) | `:1012`, `:1126`, `:1522`, `:1669` | signal setback gate, `queuedEntrySpeed`, `prepareCenteredBatch`, `advance` | yes |
| world `:884` | `:959` | `priorityYieldGate` `roadIncidentSpeedLimit(... agent.profile.braking * grip ...)` | yes |
| world `:1287` | `:1364` | `filteringStoppingClearance` (also a D15 site) | yes |
| world `:2218` | `:2318` | `#admitToRoad` `entryBraking = braking * grip` | yes |
| world `:2268`, `:2272` | `:2368`, `:2372` | admission `flashingYellowLimit`, `roadIncidentSpeedLimit` (`braking * grip`) | yes |
| world `:2875` | `:2998` | `agent.profile.braking * drivingEnvironment(...).grip` (path-conflict forecast) | yes |
| world `:2893-2895` | `:3016-3018` | path-conflict callback (also a D15 site) | yes |
| world `:2907` | `:3030` | `agent.profile.braking * motionGripAt(...)` (rolling stop proposal) | yes |
| lane-change `:296`, `:327` | `:309`, `:340` | `braking = agent.profile.braking * gripAt(...)`, `* Math.min(currentGrip, entryGrip)` | yes |
| `corridor-yellow-commitment.mjs:42` | `:42` | `Math.min(comfortable, agent.profile.braking) * grip` | yes |
| `corridor-emergency-pullovers.mjs:58` | `:58` | `2 * agent.profile.braking * grip` | yes |
| `corridor-seam-filtering.mjs:60` | `:60` | `agent.profile.braking * grip` | yes |
| (none) | world `:570`, emergency-passage `:449`, roadside-stops `:188`, waiting-transfer `:196` | published `braking_mps2` without grip | **no** (SR-1) |
| (none) | world `:155`, `:375`, `:576`; lane-change `:417` | accessor, validation, D15 comfort default | no, not capability products (SR-1) |

The changed functions since Task 0 that bear on this task: `advanceReference` and `advance_longitudinal_vehicle` (Task 5 rest rule, rules 1b-R and 1b-S: a follower held by the gap behind a leader at exact rest rolls the last part at
`min(REST_SNAP_MPS, room/dt, freeSpeed, pacedSpeed)` and stops exactly; the speed change stays within `speed - braking*dt`, so the rule never removes more than `braking*dt` of speed and is not an instant-stop site,
`corridor-longitudinal.mjs:30-41`, `longitudinal.cpp:93-109`), the batch job column `RestSnap` (stride 29, `longitudinal.cpp:196`), `wouldMove` (JS `:1759-1761`, C++ `:392-393`) and `restHeld` (reported, not used for holds).

File:line references in tables 1 to 6 are as of 4f40dce; Task 6 shifted corridor-world.mjs by up to +34 lines.

Lines Task 7 touches first, refreshed at a6ef5c1 plus the review fixes:

| Site | Was (4f40dce) | Now |
| --- | --- | --- |
| `stationaryRoom` (JS `advance`) | `:1726` | `:1750` |
| `room` | `:1728` | `:1752` |
| `positionLimit` (native batch) | `:1551` | `:1555` |
| `wouldMove` | `:1760` | `:1784` |
| the 3.1 hold (`road_failure_hold`) | `:3123` | `:3153` |
| the `route_completed` despawn | `:3153` | `:3184` |
| C++ `stationary_room` | `:384` (`room` `:386`) | `longitudinal.cpp:388` (`room` `:390`) |

## Table 1. Stopping constraints

Columns: row; JS site; C++ twin; `(source, reason)`; class (R23); contact room (R22: body, to the body's rear, at end of tick for a moving leader and now for a stationary one, standstill gap not subtracted; rule, to the line);
event type after Task 7; handover (an existing function or event that already applies when a vehicle passes without stopping; `none` adds a 待簽核 row). The JS operand is the one named in `advance` `stationaryRoom` (`:1726-1727`) and
`room` (`:1728`); in the native batch it is the term of `stationary_room` (`longitudinal.cpp:384-385`) and `room` (`:386`). A row marked "JS only" belongs to a vehicle that `canBatch` (JS `:1602-1610`) excludes from the native batch
(`laneChange`, `laneChangeIntent`, `requiredTransfer`, `waitingArea`, `emergencyLateral`, `parking`, `transit`, a route-closed refuge blockage, `roadIncidentIds`, a lateral offset, a waiting-area movement, emergency passage, seam lanes, a filtering motorcycle).
Today `roomAhead` (JS `:657-680`, C++ `clearance` `:226-262`) subtracts `profile.gap` from every body room; R22 does not.

Body leader, operand `spacing` (JS `:1694`, C++ `:268-269`, `leaderWaitReason` JS `:1288-1292`, reason chosen `:1730`, batch `:1570-1572`):

| Row | `(source, reason)` | Class | Contact room | Event | Handover |
| --- | --- | --- | --- | --- | --- |
| 1.1 | `(leaderWaitReason, queue)` | physical (a corridor vehicle's rear) | rear + minimum travel `max(0, vL - bL*dt)*dt` | `queue_overrun`, collision | the road incident at the contact point, Ruling 1b-Y (table 6) |
| 1.2 | `(leaderWaitReason, road_incident)` | physical (a region, U8; SR-2) | to `interval.from` of the region | `road_incident_overrun` | `road_incident_exposure` (JS `:2761`) then `road_failure_hold` (C-58, `:3119`) |
| 1.3 | `(leaderWaitReason, pedestrian_crossing)` (a road pedestrian, `corridor-roadside-stops.mjs:221`) | physical (a person) | rear of the pedestrian body | `pedestrian_overrun`, collision | cosim `physics` objects takeover (table 6) |
| 1.4 | `(leaderWaitReason, road_object)` | physical | rear of the object | `object_overrun` | same |
| 1.5 | `(leaderWaitReason, disabled_vehicle)` | physical | rear of the disabled body | `disabled_vehicle_overrun` | same |
| 1.6 | `(leaderWaitReason, roadside_stop)` | physical | rear of the stopped body | `roadside_stop_overrun` | same |

Gate operand `gate.gap` (JS `gateAhead` `:1027-1078` for the single-vehicle path, `centeredGates` `:1401-1447` for the batch, called `:1548`; C++ `:284-285` `gate_gap = job[GateGap]`, open gates `:289-334` `can_receive`, flag `GateHold` or `ConflictHold` or `DownstreamHold` `:334`).
Rule rows are measured to `entry` (or the setback line); the event is `<reason>_overrun` with `counts_as_collision` (U8).

| Row | `(source, reason)` and JS line | Class | Contact room | Handover |
| --- | --- | --- | --- | --- |
| 1.7a | `(closedGate, closure)` `:916`, scheduled closure (`corridor-controls.mjs:298-299`) | rule (SR-2 split by source) | to the entry line of the closed lane | `lane_closed` and `lane_reopened` events only; a vehicle that enters a closed lane has no rule |
| 1.7b | `(closedGate, closure)` `:916`, incident lane (`trafficAt` `:1996-1999`) | physical (a region, U8; SR-2 split by source) | to the entry line of the closed lane | `lane_closed` and `lane_reopened`, then the incident rules (1b-Y) |
| 1.8 | `(closedGate, pedestrian_crossing)` `:917` | rule (line at the entry; the pedestrian is downstream, R23 criterion) | to the entry | none found |
| 1.9 | `(closedGate, turn_restriction)` `:918` | rule | to the entry | none |
| 1.10 | `(closedGate, rail_crossing)` `:922` | physical (a region standing for a train; SR-2) | to the entry | `rail_crossing_enter` (`:1201`) and the rail control's `rail_crossing_train_conflict` |
| 1.11 | `(closedGate, rail_pre_signal)` `:923` | rule | to the entry | `rail_crossing_enter` |
| 1.12 | `(closedGate, emergency_yield)` `:925` | rule | to the entry | none (`emergency_junction_request` and `_released` exist, no rule for an early entry) |
| 1.13 | `(closedGate, signal)` `:931`, `:938` | rule | to the stop line | yellow: `allowsYellowCommitment` (`:991-994`, R25); red: `signal_pass` with `signal_state` and `vehicle_signal_violation` (`:1246-1260`) only when `agent.redEntry` is set, so an unplanned red entry has no rule |
| 1.14 | `(signalSetbackGate, signal)` `:1004-1026` (line `:1023`) | rule | to the drawn or comfortable setback line | as 1.13 |
| 1.15 | `(closedGate, waiting_area_stop)` `:932` | rule | to the entry | none |
| 1.16 | `(gateAhead, waiting_area_full)` `:1044` | rule | to the entry | none |
| 1.17 | `(gateAhead, single_lane_control)` `:1045` (setback 0) | rule | to the entry | `single_lane_enter` and `singleLane.commit` (`:1201-1203`) |
| 1.18 | `(singleLaneSetbackGate, single_lane_yield)` `:988` | rule | to the yield line `entry - setback` | `single_lane_enter` |
| 1.19 | `(singleLaneSetbackGate, single_lane_control)` `:988` | rule | to the yield line | `single_lane_enter` |
| 1.20 | `(requiredStopReason, stop_sign)` `:944` | rule | to the stop line | rolling stop: `stop_sign_pass` and `stop_sign_violation` (`:1214-1219`) |
| 1.21 | `(requiredStopReason, junction_stop)` `:944` | rule | to the stop line | `junction_pass` (`:1233`) |
| 1.22 | `(requiredStopReason, right_turn_on_red_stop)` `:944` | rule | to the stop line | `signal_pass` with `entry_source: right_turn_on_red` |
| 1.23 | `(requiredStopReason, all_way_stop)` `:947` | rule | to the stop line | `stop_sign_pass` with the all-way id |
| 1.24 | `(gateAhead, conflict)` `:1051` (admission `entering` only) | rule (SR-2) | to the entry | none |
| 1.25 | `(unsignalizedGate, junction_alternation)` `:977` | rule | to the entry | `junction_pass` with `control_mode: congestion_alternation` |
| 1.26 | `(unsignalizedGate and priorityYieldGate, yield)` `:970`, `:980` | rule | to the yield line | `yield_pass` (`:1262`) |
| 1.27 | `(gateAhead, conflict)` junction owners `:1061` | rule (SR-2) | to the entry | none |
| 1.28 | `(gateAhead, conflict)` permit conflicts `:1070` | rule (SR-2) | to the entry | none |
| 1.29 | `(gateAhead, waiting_area_blocked)` `:1075` | physical (the rear of a queued body in the box) | rear of the queued body | the road incident at the contact point, Ruling 1b-Y (table 6) |
| 1.30 | `(canReceive, downstream_queue)` storage closed, `fixedReceivingSpaceOpen` `:825`, C++ `StorageClosed` `:290` | rule (storage rule) | to the entry | none |
| 1.31 | `(canReceive, downstream_queue)` reserved lengths `motion.followerExitLengths` `:848-860`, C++ `:293-311` | rule (reservation) | to the entry | none |
| 1.32 | `(canReceive, downstream_queue)` outlet too short, `segment.length < required` `:864`, C++ `:312` | rule (geometry) | to the entry | none |
| 1.33 | `(canReceive, downstream_queue)` body rear, `roomAhead(... required)` `:866`, `:884`, C++ `clearance(...)` `:313` | physical (a body in the receiving lane) | rear of the body in the receiving space | the road incident at the contact point, Ruling 1b-Y (table 6) |

Room-variable operands (JS `advance`):

| Row | Operand, JS and C++ | `(source, reason)` | Class | Contact room | Event | Handover |
| --- | --- | --- | --- | --- | --- | --- |
| 1.34 | `parkingGap` `:1715`; JS only | `(room variable, parking_gate)` `:1731` | physical (the route end of a parking leg: leaving the world) | to `route.length - half` | `parking_gate_overrun` | the position `limit` clamp (`:1747`, kernel `atSpeed`); no facility rule |
| 1.35 | `filterGap` `:1718` (`decision.gate_gap_m`, `corridor-filtering.mjs:147`); JS only | `(room variable, filter_merge)` `:1732` | rule (end of the filtering strip) | to `end_s_m` | `filter_merge_overrun` | `filter_end` (`:1790`) |
| 1.36 | `boundaryGap` `:1723`; C++ `boundary_room` `:338`, flag `BoundaryHold` | `(room variable, boundary_queue)` `:1733`, batch `:1571` | physical (leaving the world, `receiving_slots` 0) | to `route.length - half` | `boundary_queue_overrun` | the `limit` clamp (JS `:1747`, `:1551`; C++ `job[Limit]`) holds the vehicle in an open episode (R27 `limitFrozen`) |
| 1.37 | `mergeEntryGap` `:1713`; C++ `merge_entry_room` `:370-381`, flag `MergeYield` | `(room variable, merge_yield)` `:1734` | rule (U9 b) | to the region start | `merge_overrun` | the overrunner takes the reservation, the other approach yields (`merge_zone_enter`, `corridor-merge-guard.mjs:462-480`) |
| 1.38 | `mergeGap` `:1712`; C++ `merge_room` `:370-381`, flag `MergeQueue` | `(room variable, merge_queue)` `:1735` | rule (U9 b); physical when a body occupies the region | to the region start | `merge_overrun` | as 1.37; a body in the region is a collision (table 6) |
| 1.39 | `targetSpacing` `:1697-1706`; JS only | `(room variable, lane_change_target)` `:1736` | by the binding term (SR-2): the target-lane `roomAhead` is physical (a body); `targetControlRoom` is a rule (its gate and merge terms, rows 1.7a to 1.38) or physical (its `receiving_slots` term is the route end); `pathConflictRoom` is a rule (row 1.40) | the binding term | `lane_change_target_overrun` | a body term: the incident at the contact (1b-Y); a rule term: the row of that term |
| 1.40 | `pathGap` `:1714`; C++ `path_room` `:345-361`, flag `PathHold` | `(room variable, path_conflict)` `:1737` | rule (U9 b); physical when a body occupies the region | to the region start | `path_overrun` | the overrunner takes the path side, the other yields (`corridor-path-conflicts.mjs:262-280`) |
| 1.41 | `transferRoom` `:1724` (`requiredTransferRoom` `:1143`); JS only | `(room variable, required_lane_change)` `:1738` | rule (the transfer hold line) | to `requiredTransfer.hold` | `required_lane_change_overrun` | `missed_exit` (`missedExitDestination`) |
| 1.42 | `failureGap` `:1717`; C++ `failure_room` `:383`, flag `FailureHold` | `(room variable, vehicle_failure)` `:1739` | by the binding term (SR-2): the refuge `stopFront` is a rule (a refuge line); `route.length` for `requiredTransfer` is physical (the world end) | to `failureStopFront - half` | `vehicle_failure_overrun` | `vehicle_failure_stop` (`finishVehicleFailureStop` `:1867`) |
| 1.43 | `transitGap` `:1725` (`corridor-transit.mjs:46`); JS only | `(room variable, transit_stop)` `:1740` | rule | to the stop position | `transit_stop_overrun` | none |
| 1.44 | `protectedGap` seam part `:1695` (`emergencySeamRoom`, `corridor-emergency-passage.mjs:408`); JS only | `(room variable, motorcycle_seam_clearance)` `:1741` | physical (the binding term is a body clearance; SR-2) | body clearance | `seam_clearance_overrun` | `seam_filter_retreat` |
| 1.45 | `protectedGap` boundary part `:1696` (`boundaryRoom`, `corridor-emergency-passage.mjs:404`); JS only | `(room variable, emergency_passage_clearance)` `:1741` | physical (the binding term is the lane end, the world end; SR-2) | to the lane end | `passage_clearance_overrun` | none |
| 1.46 | `waitingGap` `:1721` (`waitingAreaPlan`, `corridor-waiting-areas.mjs:361-382`); JS only | `(waitingPlan, waiting_area_stop)` `:1742`, `corridor-waiting-areas.mjs:365`, `:381` | rule (slot centre line) | to `state.center` | `waiting_area_stop_overrun` | none (the stage test `position >= center - EPS && speed === 0`, `:399`, never fires) |
| 1.47 | `waitingGap` | `(waitingPlan, waiting_area_next_green)` `corridor-waiting-areas.mjs:367` | rule | gap 0 | `waiting_area_next_green_overrun` | none |
| 1.48 | `waitingGap` through `exitGate` (`gateAhead(gateAgent, exitLine, 0, motion)`) | the gate reasons of rows 1.7 to 1.33, evaluated at the exit line | as the row | to the exit line | as the row | as the row |

Native flags (every native hold flag, `longitudinal.cpp:211-214`, set `:467-472`, read by JS `take()` `:1566-1572`):

| Row | Flag | JS reason | Class |
| --- | --- | --- | --- |
| 1.49 | `BoundaryHold` (1) | `boundary_queue` (row 1.36) | as 1.36 |
| 1.50 | `BoundaryExit` (2) | no reason: a boundary exit mark (JS `boundaryExit`) | not a hold (SR-3 resolved: no row needed) |
| 1.51 | `GateHold` (4) | `gate.reason` (rows 1.7 to 1.29) | as the row |
| 1.52 | `DownstreamHold` (8) | `downstream_queue` (rows 1.30 to 1.33) | as the row |
| 1.53 | `ConflictHold` (16) | `conflict` (rows 1.27, 1.28) | rule (SR-2) |
| 1.54 | `PathHold` (32) | `path_conflict` (row 1.40) | as 1.40 |
| 1.55 | `MergeQueue` (64) | `merge_queue` (row 1.38) | as 1.38 |
| 1.56 | `MergeYield` (128) | `merge_yield` (row 1.37) | as 1.37 |
| 1.57 | `ZipperPace` (256) | no reason: event `zipper_pace` | not a hold (SR-3 resolved: no row needed) |
| 1.58 | `FailureHold` (512) | `vehicle_failure` (row 1.42) | as 1.42 |
| 1.59 | `StartHeld` (1024) | wait label `queue_start_response` (not a stopping constraint: held from rest) | not a constraint |

Admission-time room terms (the same constraints at entry, so a Task 7 change reaches them): `queuedEntrySpeed` `:1121-1141` (`roomAhead`, `requiredTransferRoom`, `transitStopRoom`, `gateAhead(... entering=true).gap`, merge `roomAhead` and `entryGap`,
`pathConflictRoom`, the route end for `parking` or external flow), and the `#admitToRoad` spacing minimum (`:71` lists its terms in evaluation order, `:2284-2380`). They map to rows 1.1 to 1.45 by operand; the `conflict` reason with `entering` is row 1.24.

## Table 2. Reason strings

Every string that `closedGate` (JS `:915`), `gateAhead` (`:1027`), `centeredGates` (`:1401`) and `leaderWaitReason` (`:1288`) can return, mapped to table 1 rows; plus the room-variable and waiting-plan strings that the chain `:1730-1743` assigns.

| String | Returned by | Table 1 rows |
| --- | --- | --- |
| `closure` | `closedGate` `:916` | 1.7 |
| `pedestrian_crossing` | `closedGate` `:917`; `leaderWaitReason` `:1289` | 1.8; 1.3 |
| `turn_restriction` | `closedGate` `:918` | 1.9 |
| `rail_crossing` | `closedGate` `:922` | 1.10 |
| `rail_pre_signal` | `closedGate` `:923` | 1.11 |
| `emergency_yield` | `closedGate` `:925` | 1.12 |
| `signal` | `closedGate` `:931`, `:938`; `signalSetbackGate` `:1023` | 1.13; 1.14 |
| `waiting_area_stop` | `closedGate` `:932`; `waitingAreaPlan` `corridor-waiting-areas.mjs:365`, `:381` | 1.15; 1.46 |
| `waiting_area_full` | `gateAhead` `:1044` | 1.16 |
| `single_lane_control` | `gateAhead` `:1045`; `singleLaneSetbackGate` `:988`; `centeredGates` `sectionHold` `:1412` | 1.17; 1.19 |
| `single_lane_yield` | `singleLaneSetbackGate` `:988` | 1.18 |
| `stop_sign`, `junction_stop`, `right_turn_on_red_stop` | `requiredStopReason` `:944` | 1.20, 1.21, 1.22 |
| `all_way_stop` | `requiredStopReason` `:947` | 1.23 |
| `conflict` | `gateAhead` `:1051`, `:1061`, `:1070`; the native `ConflictHold` and the batch chain `:1570` | 1.24, 1.27, 1.28, 1.53 |
| `junction_alternation` | `unsignalizedGate` `:977` | 1.25 |
| `yield` | `unsignalizedGate` `:980`; `priorityYieldGate` `:970` | 1.26 |
| `waiting_area_blocked` | `gateAhead` `:1075` | 1.29 |
| `downstream_queue` | `gateAhead` `:1077`; native `DownstreamHold` | 1.30 to 1.33 |
| `queue`, `road_incident`, `road_object`, `disabled_vehicle`, `roadside_stop` | `leaderWaitReason` `:1289-1291` | 1.1, 1.2, 1.4, 1.5, 1.6 |
| `parking_gate`, `filter_merge`, `boundary_queue`, `merge_yield`, `merge_queue`, `lane_change_target`, `path_conflict`, `required_lane_change`, `vehicle_failure`, `transit_stop`, `motorcycle_seam_clearance`, `emergency_passage_clearance` | the chain `:1731-1741` and the batch chain `:1570-1571` (the last six of the batch: `vehicle_failure`, `path_conflict`, `merge_queue`, `merge_yield`, `boundary_queue`, `conflict`, `downstream_queue`) | 1.34 to 1.45 |
| `waiting_area_next_green` | `waitingAreaPlan` `corridor-waiting-areas.mjs:367` | 1.47 |
| `queue_start_response` (wait label, not a stopping reason) | `recordQueueStartResponse` | 1.59 |

Every string above fits a row. Other `wait_reason` labels that are not constraints and are set outside these functions: `road_failure` (`:3119`), `waiting_area_stop` (transfer end, `corridor-waiting-transfer.mjs:226`).

## Table 3. Other instant stops

A site is listed when it can remove more than `capability*dt` of speed in one tick, or move position without matching speed. "Convert" means Task 7 brakes at capability (an overrun event if it cannot stop); "exempt" gives the `INVARIANT_EXEMPT_STATES` predicate that carries a named test.

| Row | Site (JS, C++) | What it does | Task 7 status |
| --- | --- | --- | --- |
| 3.1 | C-58 `road_failure_hold`, JS `:3119-3123` | sets speed 0, `acceleration_mps2 = -speed/dt`, for a vehicle that overlaps a road incident | exempt contact state, Ruling 1b-AA: predicate `roadIncidentContact` with a named test, and a collision event with `onset: "exogenous"`; the stop and incident handling stay |
| 3.2 | `advanceWaitingTransfer`, `corridor-waiting-transfer.mjs:219-228`, `clockRate = blocked ? 0` `:222`, end state `speed: 0` `:226` | in-box transfer: position moves on a clock, not on speed; ends at rest | exempt `waitingTransfer` |
| 3.3 | `transferCap = 0` for `roadIncidentIds` or `vehicleFailure`, JS `:3129` | stops the in-box transfer clock, not a speed | exempt `waitingTransfer` |
| 3.4 | position `limit` clamp, JS `:1747` (`positionLimit` `:1551`), kernel `atSpeed` `corridor-longitudinal.mjs:42`, C++ `longitudinal.cpp:107-109`, batch `job[Limit]` | position held at `max(position, route.length - half)` at an external boundary while speed stays positive | exempt `limitFrozen` (open episode) |
| 3.5 | `physics_return`, JS `:3115`, `corridor-physics-return.mjs:154` | the returned vehicle starts at speed 0 | exempt `physicsHandover` |
| 3.6 | physics takeover removal, JS `:2677` (`this.#agents` filter) | the vehicle leaves the corridor | exempt `physicsHandover` |
| 3.7 | queue-start hold, JS `:1762-1763`, C++ `longitudinal.cpp:392-394`, `heldPosition` | `speed = 0` and held position, only from rest (`planStart` requires `agent.speed === 0`, `corridor-queue-start.mjs:51`) | exempt: removes no speed (precondition `speed === 0`); named test in Task 7 |
| 3.8 | removal at route end, JS `:3153` (`despawn route_completed`) and `:3148` (`boundary_transfer`) | the vehicle leaves | exempt `admittedRestoredRemovedOrExited` |
| 3.9 | spawn, `#admitToRoad` JS `:2284-2380`, `spawn` event `:2415` | speed from `queuedEntrySpeed` and the requested speed | exempt `admittedRestoredRemovedOrExited` |
| 3.10 | restore, `restoreFlow` `:2115`, `restoreExactFlow` `:2174`, `restoreFlowAgent` `:1945` | arbitrary position and speed | exempt `admittedRestoredRemovedOrExited` |
| 3.11 | lane-change end rescale and remap, `finishLaneChange` `corridor-lane-change.mjs:587-600` | position rescaled onto the target route | exempt `laneChangeEnd` |
| 3.12 | reroute (`route_changed` `:779`, `:809`) and `vehicle_reentry` `:2797` | the route identity changes | exempt `routeChanged` |
| 3.13 | parking leg changes (facility entry and exit, `parking.advance` `:3180`) | agent consumed or admitted | exempt `routeChanged` and `admittedRestoredRemovedOrExited` |
| 3.14 | rest rule (Task 5), `corridor-longitudinal.mjs:30-41`, C++ `:93-109` | roll or stop exactly, within `speed - braking*dt` | not an instant stop: within capability by construction; no exemption |
| 3.15 | external `speed_caps`, driver caps, `vehicleFailure.max_speed_mps` (`requestedCap`, `:1690`) | enter `freeSpeed` as `max(speed - braking*dt, cap)` | not an instant stop: within capability |
| 3.16 | the kernel `safetyBrake` clamp, JS `:1752-1753`, kernel `corridor-longitudinal.mjs:41`, C++ `longitudinal.cpp:105` (`room/dt`) | one-tick teleport stop | converted: removed outside pre-g27 (U2, R11); this is the site Task 7 deletes |

## Table 4. Exogenous onset (U8)

Under U8 every row's overrun is a collision with `onset: "exogenous"`. The type column decides only whether contact physics is involved (body) or the constraint's existing rule takes over (line or region). Task 7 sets `onset` as the last column.

| Row | Input (JS, C++) | Constraint type | Task 7 `onset` |
| --- | --- | --- | --- |
| 4.1 | closure intervals, `corridor-controls.mjs:298-299`, read by `closedGate` `:916` | line (entry of the closed lane); region for an incident closure (row 1.7) | `exogenous`, set by the tick the closed set changes (`trafficAt` `:1994`) |
| 4.2 | incident lane closures, `trafficAt` `:1996-1999` (`incidentLanes`) | region | `exogenous` |
| 4.3 | `physics.objects` injection, JS `:2613-2650`, `corridor-roadside-stops.mjs:221` (`projectObject`) | body | `exogenous`, at the injection tick |
| 4.4 | external `receiving_slots` change to 0, JS `:2559`, `:2580`, C++ `boundary_room` `:338` | line (route end, leaving the world) | `exogenous` at the tick the slots drop |
| 4.5 | road-incident exposure C-58, JS `:2758-2761`, `:3119` | region | `exogenous` (exempt contact state, 1b-AA) |
| 4.6 | road pedestrians and disabled vehicles injected as leaders, `corridor-roadside-stops.mjs:187-221` (`projectDisabled`, `projectObject`) | body | `exogenous` |
| 4.7 | I4 `oracleEntry` admission, JS `:2302-2360` (`FIELD_REPLAY_ORACLE_ENTRY` `:69`, flag `oracleEntry` `:554`) | body (a spacing the oracle sets without the model's room checks) | `exogenous` (diagnostic only, `diagnostic_only: true`) |
| 4.8 | restore and flow import, `restoreFlow` `:2115`, `restoreFlowAgent` `:1945`, `restoreExactFlow` `:2174` | body or line, whatever the imported state meets | `exogenous` |
| 4.9 | a boundary arrival injected from outside, JS `:2559` (`arrivals`), `reservedIds` | body (the arrival's spacing) or line | `exogenous` |

Not exogenous (N3): another movement filling the receiving lane (`downstream_queue`, rows 1.30 to 1.33) and a lane changer cutting in are model-internal (`onset: "model"`, asserted 0); they are not in this table.

## Table 5. Clamp invariants (U9)

Every invariant or `throw` that assumes `travel <= room` and is reached after an advance.

| Row | Site | What it asserts | Task 7 adaptation (U9) |
| --- | --- | --- | --- |
| 5.1 | `corridor-merge-guard.mjs:468-469` | `!conflicts(region, owner, agent)`: no two footprints in a merge region ("Overlapping merge zone footprints") | for an overrun the overrunner enters and takes the reservation, the other yields; no throw; if a body occupies the region it is a collision |
| 5.2 | `longitudinal.cpp:404` | `Overlapping native merge reservations` (`std::logic_error`) | same adaptation, JS equals C++ |
| 5.3 | `longitudinal.cpp:419` | `Opposing native path reservations` | the overrunner takes the path side (`path_overrun`), no throw |
| 5.4 | `corridor-path-conflicts.mjs:279` | `Opposing paths inside path conflict` | same, JS equals C++ |
| 5.5 | `validateFlowFootprints`, JS `:1973-1992` (`:1988-1989`) | no overlapping footprints at flow import | unchanged for imports (an imported overlap is a collision by U8); the restore path keeps the check |
| 5.6 | `corridor-waiting-areas.mjs:54` | no overlapping body footprints between two slots of an area (compile time) | unchanged: a compile-time check, not reached after an advance |
| 5.7 | the batch non-overlap arithmetic, `longitudinal.cpp:384-386` (`stationary_room`, `room`) and `at_speed` `:107-109` | `position + min(velocity*dt, room)` | the `room` clamp is removed for `"off"` (R22: nothing clamps to `room`); `limit` stays. Step 7 found the JS twin: the reference kernel `atSpeed`, `corridor-longitudinal.mjs:42`, `Math.min(velocity * dt, room)`, which keeps the speed and sets no `safetyBrake` (about 12.3k hook hits, group G2 below); it is removed together with this row |

No other `requireValid` or `throw` reached after an advance was found by reading `advance`, `prepareCenteredBatch`, `reserveCrossings`, `reserveOccupancy` and `finishLaneChange`; Step 7 of the plan (the record run) is the check for any other.

## Table 6. Contact handover (I8)

Rulings: SR-5 is resolved by 1b-Y. The existing contact path: the cosim `physics` takeover and return (JS `:2605-2680`, `corridor-physics-feed.mjs:195-447`, return `:412-443`) driven by the external engine's rows, and `predictObstacleTakeovers`
(`corridor-obstacle-handoff.mjs:58`) as used by `corridor-late-obstacle-impact.mjs:96`, which proposes a takeover for a vehicle that cannot stop before an injected obstacle, disabled or moving body (`startingBodies`).
Neither detects contact between two corridor agents inside the research core; for those classes (rows 6.7 to 6.12) Ruling 1b-Y applies: a collision with `onset: "exogenous"`, the follower stops at the leader's rear without overlap, a road incident is created at the contact point, and the road-incident rules take over (C-58 hold, closure, crew and tow, recovery).

| Row | Physical class (table 1 rows) | Covered by the existing contact path | Handover |
| --- | --- | --- | --- |
| 6.1 | road pedestrian (1.3) | yes, as a `physics.objects` body: `predictObstacleTakeovers` | cosim takeover |
| 6.2 | road object (1.4) | yes | cosim takeover |
| 6.3 | disabled vehicle (1.5) | yes | cosim takeover |
| 6.4 | roadside stop body (1.6) | yes, if the stop is a `physics.objects` body; a map `roadside_stops` row is not a physics actor | conditional |
| 6.5 | route end: `boundary_queue`, `parking_gate` (1.34, 1.36) | not a contact; leaving the world | the `limit` clamp holds the vehicle (R27 `limitFrozen`) |
| 6.6 | road-incident region (1.2, 1.7b) | yes, as an exposure rule: `road_incident_exposure` and C-58 `road_failure_hold` (exempt contact state, Ruling 1b-AA) | existing rule |
| 6.7 | queue: a corridor vehicle's rear (1.1) | **no** | the road incident at the contact point, Ruling 1b-Y (SR-5 resolved) |
| 6.8 | `downstream_queue` body term (1.33) | **no** | the road incident at the contact point, Ruling 1b-Y (SR-5 resolved) |
| 6.9 | `merge_queue` or `path_conflict` with a body in the region (1.38, 1.40) | **no** | the road incident at the contact point, Ruling 1b-Y (SR-5 resolved) |
| 6.10 | `lane_change_target` body term (1.39) | **no** | the road incident at the contact point, Ruling 1b-Y (SR-5 resolved) |
| 6.11 | `waiting_area_blocked` (1.29) | **no** | the road incident at the contact point, Ruling 1b-Y (SR-5 resolved) |
| 6.12 | `emergency_passage_clearance`, `motorcycle_seam_clearance` body term (1.44, 1.45) | **no** | the road incident at the contact point, Ruling 1b-Y (SR-5 resolved) |
| 6.13 | rail crossing train (1.10, a physical region) | partly: the rail control's `rail_crossing_train_conflict` and `rail_obstruction_*` events | existing rule; an overrun counts as a collision (SR-2) |

## `safety_brake` modules

`safety_brake` is emitted only by `corridor-world.mjs:1297` (`recordSafetyBrake`, called `:1573`, `:1753`); the C++ side carries the flag `safety_brake` in `advance_longitudinal_vehicle` (`longitudinal.cpp:105`) and `node_binding.cpp:200`, `:891`.
The other 33 matching files read the event. In `"off"` after Task 7 the event is no longer emitted: a reader counts either `cannotStopEvents` (the overrun events that replace it, Task 7) or a documented zero.
All 34 JS modules are mapped (the emitter, 31 modules that count or list the event from a `CorridorWorld` run they construct, `vd-lane-transfer-audit.mjs` which reads a stream, and `studio/js/sources/common.js` which labels it) together with the 2 C++ files.

| Module | Reads `safety_brake` for | Mapping |
| --- | --- | --- |
| `research/corridor-world.mjs:1297` | emits it | the site Task 7 deletes (table 3 row 3.16) |
| `native/core/longitudinal.cpp`, `node_binding.cpp` | the kernel flag | removed with the clamp; JS equals C++ |
| `parity/amit-run.mjs:220`, `:233` | the G15 v1 record field `safety_brakes` | documented zero in `"off"`; G15 v1 runs are pinned pre-g27 in code (R20) so the field keeps its value there |
| `parity/e2-tables.mjs:240` | counts events in a window | pinned pre-g27 (R20); documented zero otherwise |
| `research/amit-calibration.mjs:366`, `amit-sumo-ablation.mjs:317`, `amit-turn-conflict-stress.mjs:44` | counts | `cannotStopEvents` |
| `research/ankeng-handoff-attribution.mjs:138`, `ankeng-sumo-handoff.mjs:247` | counts | `cannotStopEvents` |
| `research/corridor-closure-experiment.mjs:38`, `corridor-load-benchmark.mjs:197`, `corridor-roadside-demo.mjs:124`, `corridor-surface-patch-demo.mjs:40`, `corridor-lane-change-demo.mjs:99`, `corridor-filtering-sweep.mjs:54` | counts or lists | `cannotStopEvents` |
| `research/corridor-ego-braking-demo.mjs:67`, `:99`, `corridor-obstacle-braking-demo.mjs:90`, `corridor-recovery-worker.mjs:188`, `corridor-response-exposure.mjs:132`, `corridor-late-obstacle-impact.mjs:135`, `corridor-lane-change-target-brake-scene.mjs:69`, `:82` | per-agent counts | `cannotStopEvents` (agent-keyed) |
| `research/engine-field-merge-stages.mjs:115` | counts | `cannotStopEvents` |
| `research/traffic-following-benchmark.mjs:203`, `traffic-merge-capacity-benchmark.mjs:226`, `traffic-merge-gap-benchmark.mjs:151`, `traffic-pedestrian-sumo-benchmark.mjs:93`, `traffic-priority-benchmark.mjs:82`, `traffic-routing-benchmark.mjs:138`, `traffic-strategic-lane-benchmark.mjs:124`, `traffic-sublane-benchmark.mjs:215` | counts events of a `CorridorWorld` run (not standalone loops); R26 names only `traffic-roadside-bypass`, `traffic-roadside-closed-loop` and `traffic-lane-choice-benchmark.mjs:85` as outside U2 | `cannotStopEvents` for the `CorridorWorld` runs (the R26 scope is narrower than the file list) |
| `research/traffic-lane-choice-benchmark.mjs:176` | counts events; also calls `advanceLongitudinalVehicle` (R26) | the R26 call sites keep the teleport (U10); the event count maps to `cannotStopEvents` |
| `research/vd-conditional-trial.mjs:237-238` | counts `safety_brake` with `reason === "path_conflict"` for an audit | `cannotStopEvents` with reason `path_conflict` (`path_overrun`) |
| `research/vd-lane-transfer-audit.mjs:68`, `vd-safety-brake-audit.mjs:20` | reads event streams | `cannotStopEvents` |
| `studio/js/sources/common.js:315` | a Studio timeline label `安全煞停` | documented zero in `"off"`; the label stays for pre-g27 streams; a new label for the overrun events is a Task 7 Studio item |

## New inventory rows (待簽核 or [假設]), proposed here and added to the inventory in the same commit

| Id | Content | Status |
| --- | --- | --- |
| C-94 | 前車公布的煞車能力不含抓地力（保守）：`corridor-world.mjs:570`、`corridor-emergency-passage.mjs:449`、`corridor-roadside-stops.mjs:188`、`corridor-waiting-transfer.mjs:196`（Ruling 1b-Z，第 2 期重新檢討） | `[假設]`，待簽核 |
| C-95 | 兩輛研究核心車之間的外來接觸算碰撞（`onset: "exogenous"`）：後車停在前車車尾、不重疊，在接觸點建立道路事故，由既有道路事故規則接手（C-58 停止、封閉、人員與拖吊、復原）（Ruling 1b-Y） | 待簽核 |
| C-96 | C-58 `road_failure_hold` 是豁免的接觸狀態（重疊即已撞到）：`INVARIANT_EXEMPT_STATES` 述詞 `roadIncidentContact`，加碰撞事件 `onset: "exogenous"`；既有停止與事故處理不變（Ruling 1b-AA） | 待簽核 |
| C-97 | 停不下越過 <reason> 後沒有既有規則接手，一列一個 `(source, reason)`：`closure`（排程封閉，1.7a）、`turn_restriction`（1.9）、`emergency_yield`（1.12）、`waiting_area_stop`（1.15、1.46）、`waiting_area_full`（1.16）、`conflict`（1.24、1.27、1.28）、`downstream_queue` 的規則項（1.30 至 1.32）、`transit_stop`（1.43）、`waiting_area_next_green`（1.47）、行人穿越道閘（1.8）。實體類（隊列、下游隊列的車身項、並線與路徑區內有車身、換道目標的車身項、等候區阻塞、緊急通道與縫隙淨空的車身項）改由 C-95 接手，不另列 | 待簽核 |
| C-98 | 停不下越過紅燈但沒有 `redEntry` 狀態時沒有既有規則接手（`signal_pass` 只在 `allowsRedEntry` 或黃燈承諾時帶 `vehicle_signal_violation`，`corridor-world.mjs:1246-1260`），列 1.13、1.14 | 待簽核 |

The Task 6 Step 6 grip-over-1 row and the Task 7 Step 8 U10 row are not Step 1 items and are not added here.

## Counts

| Table | Rows |
| --- | --- |
| Step 0 capability products | 12 mapped lines (all on the plan's list, old line to new line) plus 4 published-braking lines not on the list (Ruling 1b-Z) and 4 non-capability lines |
| 1. Stopping constraints | 60 rows: 6 body-leader rows (1.1 to 1.6), 28 gate rows (1.7a, 1.7b, 1.8 to 1.33), 12 room-variable rows (1.34 to 1.45), 3 waiting-plan rows (1.46 to 1.48), 11 native flag rows (1.49 to 1.59); 9 of the 11 flags are holds and 2 (`BoundaryExit`, `ZipperPace`) are not (SR-3). No row is left unsettled (SR-2 resolved) |
| 2. Reason strings | 22 table rows covering 39 distinct strings (38 stopping reasons and the label `queue_start_response`); every string fits a table 1 row |
| 3. Other instant stops | 16 sites: 1 exempt contact state (3.1, Ruling 1b-AA), 12 exempt by a named `INVARIANT_EXEMPT_STATES` predicate or a stated precondition (3.2 to 3.13), 2 not instant stops (3.14, 3.15), 1 converted (3.16, the kernel `safetyBrake` clamp) |
| 4. Exogenous onset | 9 inputs (4.1 to 4.9) |
| 5. Clamp invariants | 7 sites (5.1 to 5.7) |
| 6. Contact handover | 13 classes: 3 covered by `predictObstacleTakeovers` (6.1 to 6.3), 1 conditional (6.4), 2 covered by an existing rule (6.5 the `limit` clamp, 6.6 the exposure rule), 6 corridor-body classes handed over by Ruling 1b-Y (6.7 to 6.12), 1 partly covered by the rail control (6.13) |
| `safety_brake` modules | 34 JS modules plus 2 C++ files, all mapped (1 emitter, 31 `CorridorWorld` event counters or lists, 1 stream reader, 1 Studio label) |
| Stop and report items | 6 raised, 6 resolved (SR-1 by 1b-Z, SR-2 by the controller ruling, SR-3 by the controller ruling, SR-4 by 1b-AA, SR-5 by 1b-Y, SR-6 by the controller ruling) |
| New inventory ids | C-94 to C-99 (6 rows, 待簽核; C-94 also [假設]; C-99 is the grip above 1 row, Step 6) |


## Implementation (Task 6 Steps 2 to 6)

Written after the census commit f56ec1b. Locally only `node --check` and sub-second probes ran (the CPU fault), so no test below has been executed; the Actions gate is the first run.

- `library/behaviour/capability.js`: `FRICTION_LIMIT_ZETA = 0.92`, `FRICTION_LIMIT_ZETA_SOURCE` (S-47, [假設]), `brakingCapability`. Exported from `library/behaviour/index.js` (public API 30 to 33 names).
- `physics/weather.js`: `DRY_PEAK_MU` (= the dry surface peak, 1).
- `research/corridor-capability.mjs` (new; the plan puts `capabilityOf` in `corridor-world.mjs`, a separate module avoids an import cycle with the lane-change, yellow, pullover and seam modules). It keeps `capability * grip` outside the domain of `brakingCapability` (a non-positive grip or capability), so the research core never throws where it did not. Bit identity was checked in a probe for the six v0 classes at grips 1, 0.9, 0.72, 0.44, 0.3, 0.05, 1.5, 3 (`Object.is`).
- Step 0 capability products now read `capabilityOf`: world `:959`, `:1012`, `:1126`, `:1364` (comfort min kept: `min(capability * grip, comfort * grip)`), `:1522`, `:1669`, `:2318`, `:2368`, `:2372`, `:2998`, `:3016-3018` (same), `:3030`; lane-change `:309`, `:340`; yellow-commitment `:42`; emergency-pullovers `:58` (takes `legacy` in its options); seam-filtering `:60` (takes `legacy` from `motion`). Published `braking_mps2` stays without grip (Ruling 1b-Z).
- Sandbox: `studio/sandbox/engine.js` `bMax` line as in the plan, with `this.legacy` and a non-positive `bMax` keeping the legacy form.
- `physics/g27-invariants.js` (R27): `invariantMode`, `checkLongitudinalInvariant`, `INVARIANT_EXEMPT_STATES` (laneChangeEnd, waitingTransfer, routeChanged, limitFrozen, physicsHandover, admittedRestoredRemovedOrExited, and roadIncidentContact for Ruling 1b-AA), `recordedInvariantHits`. World call sites in the `#agents` loop of `step`: the C-58 branch, and after `centeredStep ?? advanceWaitingTransfer ?? advance`, which covers the JS path, the native consumer and the waiting transfer. The capability of each tick is passed from `advance` and the native consumer through `motion.invariants`; the whole hook is off in `pre-g27` worlds and when the variable is unset.
- Check (c) takes `contactRoom` and `overrun` from the engine; the world supplies neither before Task 7, so (c) is skipped in worlds. The 1000-draw kernel test needs mode 1 (Task 7): it is a registered TODO in `research/corridor-g27-invariants.test.mjs`, together with the real-scene variant of the `limitFrozen` exemption (it needs overrun episodes). Both are turned on in Task 7.
- Hits to expect in the Step 7 census run, because the one-tick clamp is still there: (a) wherever `safetyBrake` sets `room / dt` (table 3 row 3.16), and (b) at the `limit` clamp (row 3.4) while no open episode exists yet. They were found (next section), plus the room clamp of row 5.7.
- Hook ordering fix (Step 8, defect H1): `observeInvariant` first ran right after `next` was computed, before the same iteration pushed its `despawn` (`route_completed`, `boundary_transfer`) events, so the event-based exemption `admittedRestoredRemovedOrExited` missed a vehicle on its exit tick (`car-1` tick 185, `rider` tick 432). The call now sits at the end of the iteration of the `#agents` loop, after the despawn decision. A boundary hold at `limit` (no exit) still has no despawn event and stays a hit until Task 7 supplies `openEpisode`. The rider case had the same cause (its `despawn` is at tick 433, the hit at tick 432 of that tick's state); it was not the room clamp.

## Step 7 invariant census

Source: Actions run 46725401750, the whole JS suite in record mode (`JUNCTION_G27_INVARIANTS=record`), 75,402 hits, all in `"off"` worlds. Classified by the signature of `before` and `after`:

| Group | Hits | Signature | Census row | Status |
| --- | --- | --- | --- | --- |
| G1 | 59,297 | check b; `after.position === after.limit` (the route end), speed above 0, no open episode | 3.4 (the `limit` clamp in `atSpeed`) together with 3.8 (removal at the route end) | known. Under 3.4 it is exempt (`limitFrozen`) only with an open episode, which Task 7 supplies (`invariantState` has `openEpisode: false`). The route-end tick before `despawn route_completed` was part of it until the H1 fix |
| G2 | 12,335 (11,863 with the speed unchanged, 472 with the speed also changed) | check b; position not at the limit; displacement under `speed * dt` | 5.7, new JS site: the reference kernel `atSpeed` room clamp, `corridor-longitudinal.mjs:42` | the R22 room clamp that Task 7 removes for `"off"` (R22). Row 5.7 now names the JS and the C++ twin |
| G3 | 3,769 | check a; `nextSpeed = room / dt` (displacement `after.speed * dt`), or a drop to 0 with no displacement | 3.16 (the kernel `safetyBrake` clamp) | known; the site Task 7 deletes |
| G4 | 1 | check c, agent `a`, tick 1 | none | the hook unit test (`check (c)` with a supplied `contactRoom`), a test fixture and not a site |

Every group is in table 1, 3 or 5. No exemption predicate was added and no check was loosened by this census.

## Mover census (U5), predicted and confirmed

U5 changes behaviour only where the sandbox `mu.peak` is not 1. The research core cannot move: every corridor v0 capability is at most 4 m/s2, below 0.92 * 9.81 = 9.03, and the cap scales with the same grip, so `capabilityOf` equals `profile.braking * grip` bit for bit (`capability.test.mjs` states and checks this); a research mover is a T3.

Where the sandbox moves. The new `bMax` is `min(bMax * mu, mu * g * 0.92)`; the legacy one is `min(bMax, mu * g * 0.92)`. They are equal only at `mu.peak = 1` (with `bMax` under 9.03). `mu.peak` differs from 1 where the lane `road_class` has a factor other than 1 (`bridge` 0.96, `mountain` 0.94, `rural` 0.97, `ramp` 0.97; `town`, `freeway` and `tunnel` are 1), where the weather surface is not dry, and where a weather volume has `grip_scale` other than 1. A trajectory moves only where `bMax` binds: the `acc = min(acc, -bMax)` overlap branch (`engine.js:1707`) and the final `clamp(acc, -bMax, ...)` (`:1748`).

Predicted sandbox movers (all T2, repin from the Actions TAP):

| # | Test and pin | Why | Class |
| --- | --- | --- | --- |
| M1 (confirmed, re-pinned) | `studio/sandbox/g27-legacy-goldens.test.mjs` "renames move no sandbox golden": `fixtures/director-golden.json` block `g27-1b`, case `narrow` (`jsonl_sha256` and `metrics_sha256`) | the `narrow` scenario lanes are `mountain` (0.94) and `bridge` (0.96) from `scenarios.js:380-399`, so `mu.peak` is 0.94 or 0.96 on dry road | T2, repinned: jsonl `134bcd04...3ce12`, metrics `b4d0e50a...30c8f21` (the same pin is read by `directors.test.mjs` "T4 golden ... (g27-1b)") |
| M2 (confirmed, re-pinned) | `studio/sandbox/kinematics-pins.test.mjs` "rear-axle golden ... (g27-1b)": `fixtures-rear-axle/director-golden.json` block `g27-1b`, case `narrow` (2 digests) | the same scenario with `kinematics: "rear-axle"` | T2, repinned: jsonl `e43e64d7...611f2a`, metrics `0cd2d8cd...4459a` |

Actions gate 46725268002 (JS, native, JS legacy): exactly these narrow pins moved, identically in all three modes, and nothing else did. `directors.test.mjs` T6 (rain) did not move.

Not predicted to move (checked by reading; the gate decides):
- `junction`, `obstacle`, `crash`, `junction-flagger` in both golden files, `variants.test.mjs` class-mode digest, `director-t1-*` pins and `fixtures/director-t1-contacts.json`: their lanes are `town` or `freeway` (factor 1) and the weather is clear, so `mu.peak` is 1.
- `studio/sandbox/kinematics-world.test.mjs` "rear-axle truck and semi-trailer exit the narrow scene's short last segment": the test overwrites `agent.acc = 0` every tick, so `bMax` never binds.
- `studio/sandbox/g27-streams.test.mjs` "no draw goes through world.rng" (narrow), `studio/lab/sandbox-run.test.mjs` "cli without --replay" (narrow, schema only) and `studio/lab/targets.test.mjs`: they pin no trajectory.
- every `pre-g27` pin: unchanged by construction (`this.legacy` keeps `Math.min(bMax, maxBrake)`).

Possible assertion mover (confirmed not moved in gate 46725268002): `studio/sandbox/directors.test.mjs:266` "T6 a car that cannot stop at the changeover joins the platoon" runs with `weather: "rain"`, where the capability drops from `min(bMax, 0.72 * 9.03)` to `bMax * 0.72`; the test asserts that a car cannot stop in time, and a lower capability can only make that more true, but `directorCommit` and the platoon membership are read from the run and are unconfirmed.

Sandbox capability products outside Step 0 (read only, not changed by this task, no ruling needed): `studio/sandbox/directors.js:92` (`limits?.maxBrake ?? agent.profile.bMax`, the director's own cap) and `engine.js:850` (raw `bMax` in a reach estimate). They keep reading `maxBrake` and `bMax`; a later task decides whether they read the U5 capability.

The grip-above-1 question (review M18) is inventory row C-99; `capabilityOf` and the sandbox line leave it uncapped as the plan says.
