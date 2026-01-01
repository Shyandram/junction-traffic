# Traffic C++ port, Slice 1 smoke check (2026-12-06)

Slice 1 adds a C++ world (single-lane following, admission, despawn) and `junction_core_cli`, which emits protocol-1 JSONL. The code was written by agy Gemini 4 Hydrogen; the controller built and ran it. See native/core/world/README.md.

## Build
Release with `-j1`, under thermal-run on core 12. The first build succeeded with no errors: max Tctl 62 °C in 14 s.

## Smoke comparison
The package is `createMixedCorridor()` from research/corridor-example.mjs, written out with `writeCorridorPackage`: 12,600 ticks with 224 cars and motorcycles. Each side runs in about 2 s.

| | JS `corridor-cli.mjs` | C++ `junction_core_cli` |
|---|---|---|
| frames | 12,601 | 12,601 |
| max agents in one frame | 17 | 17 |
| unique agents | 224 | 224 |
| events: arrival_requested, spawn, lane_enter, despawn, movement_enter | 224, 224, 840, 224, 168 | 224, 224, 840, 224, 168 |
| non-finite values | 0 | 0 |
| end | duration_reached at tick 12,600; 0 agents left | the same |

Per-agent fields at ticks 500, 2000 and 6000: `s_m`, sizes and request ticks are identical, and `yaw_rad` differs by at most 2.8e-17. On this scene the outputs match apart from float rounding.

## Addon unchanged
research/corridor-native-core.test.mjs passes 18/18 against the new junction_core.node.

## Not in Slice 1
Signals, lane changes, merges, pedestrians, weather, sensors and incidents. Packages that use any of them are rejected with an error message.

## Slice 2 (signals): smoke check
The scene is `createMixedJunctionScenario("queued-centered")`, exported with native/core/world/smoke/export-signal-scene.mjs: 3,600 ticks and 49 agents. It has signal groups, stop lines and conflicting movements. The comparison uses native/core/world/smoke/compare-streams.py.

| | JS | C++ |
|---|---|---|
| frames, max agents, unique agents | 3,601, 15, 49 | 3,601, 15, 49 |
| events: spawn, despawn, lane_enter, movement_enter, signal_pass | 49, 49, 81, 81, 81 | the same |
| non-finite values | 0 | 0 |

At ticks 300, 1200 and 2400, `s_m`, `yaw_rad`, `wait_reason` and the signal states are identical.

## Slice 3 (lane changes and exclusive merges): smoke check
Two scenes were run.

1. **The marking-compliance scene**: `createMarkingComplianceScenario("mixed")`, exported with native/core/world/smoke/export-lanechange-scene.mjs. It has 15 agents and 4,900 ticks. All event counts are identical, including lane_change_intent, start, end and blocked; lane_marking_decision and crossed; and merge_zone_enter. The positions are identical.
2. **A dense stress version of the same map**: 300 random arrivals, seed 7, on aux and main (built by hand in .verification). The merge saturates: 156 agents spawn and 144 are still pending at the end.

| | JS | C++ |
|---|---|---|
| max agents in one frame, unique agents | 91, 156 | 91, 156 |
| lane_change_intent, blocked, start | 250, 347, 1 | 250, 347, 1 |
| merge_zone_enter, safety_brake, despawn | 69, 2, 68 | 69, 2, 68 |
| agents at the end, pending | 88, 109 cars + 35 motorcycles | the same |

At ticks 500, 1500, 3000 and 4500, `s_m` and `wait_reason` are identical; `yaw_rad` differs by at most 1.4e-17. The saturation is the JS model's own behaviour on this map, and C++ reproduces it.

## Slice 4 (actions boundary, collisions and their consequences): smoke check
- **External physics feed and return.** The scene is `createMovingCrashReplay()` from research/corridor-moving-crash-demo.mjs, exported with native/core/world/smoke/export-collision-scene.mjs and run with `--actions`. JS and C++ are identical: 501 frames; 2 contacts, 3 vehicles disabled, 3 cleared, 171 vehicle_physics_motion events; the positions match.
- **Internal contact detection is new in C++.** JS CorridorWorld has no internal detection; it only takes contacts through `actions.physics`. Test: the moving-crash map with its physics actions removed. `chain-c` gets a 0 m/s speed cap, and `chain-a` is driven at a 15 m/s target speed (`target_speeds` is a C++-only control). Result:
  - tick 18: a→b rear-end contact at 12.2 m/s, severe;
  - tick 21: b→c at 6.1 m/s, moderate;
  - tick 26: a→b again at 1.0 m/s, minor;
  - all three settle and are disabled by tick 28;
  - `follower` queues behind the wreck with `wait_reason: disabled_vehicle`;
  - no NaN, no jump over 5 m in one tick.
- **Controller change.** Controls sent to an agent that is no longer under traffic control (crashed, despawned or not yet spawned) are now dropped with an `action_ignored` event. They no longer abort the run, so an AV planner that keeps commanding a crashed ego keeps running.
- The Slice 2 and Slice 3 smokes are unchanged with this binary.

## Tolerated contact

The guarded `-j1` build passed. The `pkg`, `pkg2`, `pkg3`, `pkg5`, `pkg6`, and `pkg7` streams match the latest saved C++ baselines byte for byte. For `pkg`, the latest baseline is `re.jsonl`. The older `cpp.jsonl` already differed in event order. The first internal impact in `pkg7` still occurs at tick 18 at 12.18 m/s, and all three chain vehicles are disabled by tick 28.

Run the synthetic stopped-lead package from the worktree root:

```bash
.verification/cpp/nbuild/junction_core_cli .verification/cpp/pkg8 --actions .verification/cpp/pkg8/actions.jsonl
```

The ego reaches the stopped lead at 0.5 m/s. Tick 70 emits one `creep_kiss` at 0.03 m of penetration and 0.5 m/s normal closing speed. Both cars stay under traffic control through tick 80 with zero `contact`, `vehicle_disabled`, or damage records. Separate two-tick synthetic probes emitted `corner_graze`, `lateral_brush`, and `standoff_crawl` with no physics takeover. The native backend test also verifies that five consecutive touches leave the episode open and the sixth ends it with `ego_collision`.

## Phase 1b in C++

The Release build and smokes ran with Node 24 and the worktree addon and CLI, under thermal-run on core 12. Both stages used all seven packages and `cmp.py`. Each engine reached the configured duration in both switch settings. The motion check found no non-finite positions or velocities, teleport, or whole-scene deadlock.

With phase 1b OFF (`closed_loop.behaviour_legacy: "pre-g27"`), all seven C++ frame streams were byte-identical to the regenerated `361ce8f` baseline at both stages. The scene header was byte-identical after removing only the explicit manifest switch echoed by the CLI.

With phase 1b ON (`"off"`), the first stage used longitudinal 1b with the existing merge guard. The second stage also enabled `closed_loop.merge_arbitration: "c-mz1"`. The JS record CLI declines that switch, so the C-MZ1 comparison used the live JS world and the same stream writer. The regular CLI smokes were repeated after tier 1. The JS copies of `pkg7` and `pkg8` mapped C++ target speeds to JS speed caps, and the JS copy of `pkg8` supplied empty demand.

The table gives the maximum sampled difference in lane-local `s_m` for common agent IDs. Values can span different lanes when the engines reach a seam at different times. Event changes are C++ minus JS.

| Package | Frames per engine | Longitudinal stage | With C-MZ1 tier 1 |
|---|---:|---|---|
| pkg | 12,601 | 232 m. Event counts match. | Same |
| pkg2 | 3,601 | 0 m. Event counts match. | Same |
| pkg3 | 4,901 | 2.64e-11 m. Two extra lane changes. | 0.00215 m. Two extra lane changes. |
| pkg5 | 4,901 | 218 m. 68 / 67 despawns, 152 / 402 blocked lane changes (JS / C++). | 240 m. 243 / 246 spawns, 184 / 195 despawns, 19 / 14 blocked lane changes (JS / C++). |
| pkg6 | 501 | 0 m. Event counts match, including both input contacts. | Same |
| pkg7 | 501 | 5.21 m. C++ adds 2 contacts, 3 disabled vehicles, 24 physics-motion events, and 961 ignored actions. | Same |
| pkg8 | 81 | 1.70 m. C++ adds one tolerated touch. | Same |

In `pkg5` with tier 1, C++ held 58 vehicles at zero with an arbiter cap, and 56 of those later despawned. Separate four-tick probes matched the JS exogenous `boundary_overrun` at tick 3 and both `gap_intrusion` events at ticks 3 and 4. The tier-2 lookahead and its held-rest certificate are deferred. Unresolved tier-1 cases use the JS fallback order and yields.

The three requested test files passed `research/corridor-native-core.test.mjs` (25/25), `port/native-backend.test.mjs` (8/8), and `studio/lab/cpp-engine.test.mjs` (3/3).

## Phase B v0 AV suite

Seed 1, empty planner actions, episode completion or the template time limit. Event counts include reset warm-up. Each feature ran under thermal-run on core 12 and reproduced the seven saved 1b-OFF C++ streams (`pkg`, `pkg2`, `pkg3`, `pkg5`, `pkg6`, `pkg7`, `pkg8`).

| Template | Unlocked? | JS vs C++ end reason and differences |
|---|---|---|
| unsignalized/taiwan-outage | Yes | Both goal_reached (136 / 140 ticks, 66.00 / 68.40 m). All event counts match, including one junction stop and one junction pass. |
| unsignalized/all-way-stop | Yes | Both goal_reached (114 / 117 ticks, 62.66 / 65.06 m). C++ records one extra movement entry. Both record two full stops and two stop-sign passes. |
| arterial-filtering/mixed-queued | Yes | Both goal_reached (539 / 543 ticks, 105.77 / 108.17 m). C++ adds 12 gap intrusions and one each of filter end, signal pass and movement entry. |
| arterial-filtering/straight-street | Yes | Both goal_reached (820 / 834 ticks, 145.89 / 148.19 m). C++ records one fewer filter pass, 19 extra gap intrusions and one extra signal pass and movement entry. |
| two-stage-left/cross-traffic | Yes | Both goal_reached (101 / 105 ticks, 53.40 / 55.80 m). All event counts match, including one box reservation. |
| narrow-road/meeting | Yes | Both goal_reached (226 / 228 ticks, 134.61 / 136.41 m). C++ records one fewer lane entry. Six phase changes and three section entries match. |
| freeway/exit-queued | Yes, synthetic demand smoke | Both goal_reached (332 / 333 ticks, 807.22 / 809.67 m), with one missed exit in each. C++ records one extra lane-change intent and two extra blocked lane changes. |
| incident/bridge-staged | Yes | Both goal_reached (650 / 652 ticks, 296.08 / 298.08 m). All event counts match, including three incident updates, one closure, one reopening and one clearance. |
| pedestrian/early-red | Yes | Both goal_reached (167 / 170 ticks, 118.10 / 120.50 m). All event counts match, including one pedestrian red entry and one conflict-band entry. |
| weather/crosswalk-fog | Yes | Both goal_reached (339 / 341 ticks, 151.24 / 153.04 m). All event counts match. C++ includes the fog volume in frames. |

The freeway smoke used the template geometry, parked queue and ego with synthetic mainline demand (996 vehicles/h/lane, 25 m/s) on both backends. The detector fixtures were not read.

The final rerun reproduced all ten rows. Position and velocity values were finite, the largest displacement was 2.51 m in one 0.1 s tick, and the longest interval with active agents and no motion was 34 ticks. The targeted native backend, native addon and studio tests passed 8/8, 25/25 and 3/3.

## Phase C

Each step used Node 24, the worktree Release build and thermal-run on core 12. The seven saved 1b-OFF streams are compared byte for byte, allowing only the explicit behavior switch in the scene header.

### C-MZ1 tier 2 and Stage B

All seven 1b-OFF streams match. In the C-AQ6 clear scene, both engines cleared both cars with no contacts. The A7 held-rest and release scenes each accepted a held-rest plan. JS restored all four cars together and decided on arbitration step 0. C++ admitted them through the package queue and committed at tick 3. Both kept the two zero-capped cars at rest, then cleared the released car in the release scene. Both reported three gap intrusions and no contacts per A7 run. Positions and velocities were finite and maximum displacement was 1.0 m per tick.

The native search uses a bounded FIFO passage/yield enumeration and a whole-world rest audit. The JS search also checks extended candidate families, shared-region plan composition and a smaller dependency closure for some held-rest plans.

### Pedestrian itineraries and refuges

All seven 1b-OFF streams match. The Studio red-pedestrian itinerary entered the crossing at tick 351, left it at tick 398 and finished at tick 418 on both engines. The capacity-one refuge scene from the crossings tests completed all three itineraries with the same six crossing entries and exits at the same ticks. Both engines admitted walkers to the east crossing in order a, c, b, and refuge reservations stayed within capacity. Both scenes finished with finite poses and no teleport or deadlock. In the refuge scene, JS publishes 1 m/s on admission to an unbanded crossing and C++ publishes 0 m/s for that entry frame. Walker positions and wait reasons match throughout.

### Multichannel waiting areas and transfers

All seven 1b-OFF streams match. Both engines completed every trip in parallel-four, fixed-row, transfer and queue-adaptive with matching event counts. The last parallel-four rider finished eight ticks earlier in C++. The fixed-row rider finished at tick 627 in both engines. The transfer ran from tick 97 to 196 and the rider finished at tick 433 in both engines. The adaptive scene chose west/east/west/east in JS and west/east/east/west in C++. The fixed-row, transfer and adaptive packages omit the separate sink path-conflict rule on both engines. Positions were finite and displacement stayed at or below 0.8 m per tick.

### Joint single-lane controls and seam filtering

All seven 1b-OFF streams match. The joint passing-bay scene used the narrow-rescue topology with ordinary traffic. All four section entries and both trip completions matched by tick. In the sublane benchmark scenes, both engines started, retreated and cleared the wide seam at ticks 61, 191 and 204, and neither rider used the narrow seam. In the pinched scene, both began retreat at tick 173. C++ cleared at 347 versus JS at 425 and reported 11 additional gap intrusions. All seven vehicles completed each seam scene without contact, teleport or deadlock.

### Weather-dependent driving

All seven 1b-OFF streams match. Both engines completed all 30 trips in each crosswalk scene and both trips in each dry, wet and sheltered following scene. Vehicle positions match at every common frame. The largest speed difference was 1.8e-15 m/s in the wet following scene. At tick 50 the follower ran at 8.47 m/s dry and sheltered, and 4.36 m/s in fog and rain. Both reported grip recovering from 0.75 to 0.913 over ticks 180–205. Range-sensor measurements remain on the JS stream.

## Phase D catalog

The Release CLI accepted 43 of 93 catalog entries at `d8d27f5` and all 93 in the final audit. The audit used Studio defaults and tried each generated manifest with its action log when present. The site and boundary demos used a synthetic OSM junction because the fixture contents were excluded from this run. The custom manifest used the built-in corridor. At baseline, accepted sensor packages could omit range measurements.

| Catalog entry | Baseline C++ | Phase D C++ |
| --- | --- | --- |
| `stream-corridor` | accepted | accepted |
| `stream-closure` | accepted | accepted |
| `stream-detour` | accepted | accepted |
| `stream-parking` | Unsupported closed_loop setting in Slice 3: parking | accepted |
| `stream-parking-three` | Unsupported closed_loop setting in Slice 3: parking | accepted |
| `stream-clear` | accepted | accepted |
| `stream-fog` | accepted | accepted |
| `stream-filtering` | accepted | accepted |
| `stream-corridor-manifest` | accepted | accepted |
| `stream-capacity` | Unsupported closed_loop setting in Slice 3: capacity | accepted |
| `stream-replay` | Expected closed_loop object in manifest | accepted |
| `package-roadside` | accepted | accepted |
| `package-stop` | Unsupported yield rule outside an unsignalized junction: south-to-north | accepted |
| `package-all-way` | accepted | accepted |
| `package-flashing` | Unsupported yield rule outside an unsignalized junction: south-to-north | accepted |
| `package-outage` | accepted | accepted |
| `package-congestion` | Unsupported unsignalized junction feature in Slice 3: congestion_alternation | accepted |
| `package-marking` | accepted | accepted |
| `package-work-zone` | accepted | accepted |
| `package-site` | accepted | accepted |
| `package-red-pedestrian` | accepted | accepted |
| `package-driver-visibility` | Unsupported closed_loop setting in Slice 3: driver_visibility | accepted |
| `package-driver-response` | Unsupported closed_loop setting in Slice 3: driver_visibility | accepted |
| `package-mixed-junction` | accepted | accepted |
| `package-jurisdiction` | Unsupported unsignalized junction rule: jp_article_36_equal | accepted |
| `package-right-turn-on-red` | Unsupported map feature in Slice 3: right_turn_on_red | accepted |
| `package-waiting-area-corridor` | accepted | accepted |
| `package-waiting-transfer` | Unsupported map feature in Slice 3: path_conflicts | accepted |
| `package-waiting-contention` | accepted | accepted |
| `package-melbourne-hook` | accepted | accepted |
| `package-japan-moped-turn` | accepted | accepted |
| `package-roundabout-crossing` | Unsupported yield rule outside an unsignalized junction: enter-ring | accepted |
| `package-pedestrian-impact` | Unsupported boundary action field in Slice 4: pedestrians | accepted |
| `package-planar-pedestrian` | Unsupported boundary action field in Slice 4: pedestrians | accepted |
| `package-structural-side` | Unsupported boundary action field in Slice 4: vehicle_faults | accepted |
| `package-motorcycle-impact` | Unsupported boundary action field in Slice 4: vehicle_faults | accepted |
| `package-rider-separation` | Unsupported boundary action field in Slice 4: pedestrians | accepted |
| `package-pileup` | accepted | accepted |
| `package-pileup-response` | Unsupported closed_loop setting in Slice 3: emergency_response | accepted |
| `package-response-exposure` | Unsupported closed_loop setting in Slice 3: emergency_response | accepted |
| `package-tow-dynamics` | Unsupported boundary action field in Slice 4: response_role | accepted |
| `package-winch-recovery` | Unsupported boundary action field in Slice 4: response_role | accepted |
| `package-parallel-recovery` | Unsupported boundary action field in Slice 4: response_role | accepted |
| `package-wheel-lift-recovery` | Unsupported boundary action field in Slice 4: response_role | accepted |
| `package-recovery-worker` | Unsupported boundary action field in Slice 4: pedestrians | accepted |
| `package-moving-crash` | accepted | accepted |
| `package-detached-wheel` | accepted | accepted |
| `package-ego-braking` | accepted | accepted |
| `package-obstacle-braking` | accepted | accepted |
| `package-brake-fault` | Unsupported boundary action field in Slice 4: vehicle_faults | accepted |
| `package-lane-change` | accepted | accepted |
| `package-curved-lane-change` | accepted | accepted |
| `package-destination-group` | accepted | accepted |
| `package-bicycle` | accepted | accepted |
| `package-narrow-road` | accepted | accepted |
| `package-narrow-rescue` | Unsupported closed_loop setting in Slice 3: emergency_response | accepted |
| `package-passing-bay` | accepted | accepted |
| `package-permissive-green` | Unsupported yield rule outside an unsignalized junction: south-to-north | accepted |
| `package-red-vehicle` | Unsupported arrival feature in Slice 3: red_entry | accepted |
| `package-stop-compliance` | Unsupported closed_loop setting in Slice 3: stop_compliance | accepted |
| `package-marking-compliance` | accepted | accepted |
| `package-signal-fault` | Unsupported closed_loop setting in Slice 3: signal_faults | accepted |
| `package-rail-crossing` | Unsupported map feature in Slice 3: rail_crossings | accepted |
| `package-freeway-exit` | accepted | accepted |
| `package-freeway-shoulder` | Unsupported boundary action field in Slice 4: response_role | accepted |
| `package-incident-recovery` | accepted | accepted |
| `package-road-incident` | accepted | accepted |
| `package-falling-object` | accepted | accepted |
| `package-landslide-deposit` | Unsupported boundary action field in Slice 4: surface_patches | accepted |
| `package-bridge-settlement` | accepted | accepted |
| `package-rescue-priority` | Unsupported single-lane section feature in Slice 3: response_priority_roles | accepted |
| `package-emergency-road` | Unsupported closed_loop setting in Slice 3: emergency_response | accepted |
| `package-response` | Unsupported boundary action field in Slice 4: response_role | accepted |
| `package-pullover` | Unsupported map feature in Slice 3: emergency_pullovers | accepted |
| `package-shoulder-reentry` | Unsupported yield rule outside an unsignalized junction: shoulder-merge | accepted |
| `package-median-intrusion` | accepted | accepted |
| `package-median-visibility` | Unsupported closed_loop setting in Slice 3: driver_visibility | accepted |
| `package-median-driver-response` | Unsupported closed_loop setting in Slice 3: driver_visibility | accepted |
| `package-disabled-vehicle` | accepted | accepted |
| `package-towing` | Unsupported boundary action field in Slice 4: response_role | accepted |
| `package-surface-patch` | Unsupported boundary action field in Slice 4: surface_patches | accepted |
| `package-boundary` | accepted | accepted |
| `package-radar-rain` | accepted | accepted |
| `package-radar-clutter` | accepted | accepted |
| `package-sensor-continuity` | Unsupported closed_loop setting in Slice 3: driver_visibility | accepted |
| `package-merge-stages` | Unsupported merge zone mode in Slice 3: predictive_zipper | accepted |
| `package-mountain-parking-surge` | Unsupported closed_loop setting in Slice 3: parking | accepted |
| `package-tyre-driven-shoulder-return` | Unsupported yield rule outside an unsignalized junction: shoulder-merge | accepted |
| `package-mounted-fog` | accepted | accepted |
| `package-mounted-shelter` | accepted | accepted |
| `package-pedestrian-kinematics` | Unsupported boundary action field in Slice 4: pedestrian_incident_arrivals | accepted |
| `package-vehicle-fire` | Unsupported closed_loop setting in Slice 3: driver_visibility | accepted |
| `stream-impact` | manifest: expected string for 'schema_version' | accepted |

### Responder roles, warnings and single-lane priority

Both engines ran response, freeway shoulder, rescue priority and narrow rescue. All seven 1b-OFF streams matched byte for byte. In narrow rescue, both trips completed, with the native last movement two ticks later. Native warning and readiness counts matched, and C++ did not emit the separate single-lane response-priority event.

### External tow coupling

Both engines ran towing, winch, parallel recovery, wheel lift, pileup response and tow dynamics. All seven 1b-OFF streams matched. In tow dynamics both engines cleared the scene and the last native movement occurred two ticks later.

### External pedestrian and rider poses

Both engines ran pedestrian impact, planar impact, pedestrian kinematics, rider separation, recovery worker and response exposure. All seven 1b-OFF streams matched. C++ projects the recorded pedestrian bodies onto the road and generates clearable obstructions for pedestrian contacts. Pedestrian event and traffic completion counts can differ.

### Range sensors and driver perception

Both engines ran the driver visibility and response, median, sensor continuity, fire, mounted sensor, radar and fog packages. All seven 1b-OFF streams matched. Pre-G27 streams retain their original omission of range measurements. Fog produced 962 scans and 1,087 echoes on each engine. Sensor continuity matched 298 scans and 16 damaged-mount samples. C++ produced 604 echoes against 594 in JS. The clutter demo used a distinct deterministic noise sequence and produced 196 echoes against 181 in JS.

### Independent yields and permissive or flashing signals

Both engines ran the STOP and yield, flashing, permissive green, roundabout, shoulder reentry and tyre-driven shoulder-return packages. All seven 1b-OFF streams matched. The native tyre-driven scene cleared its last traffic one tick after JS.

### Path conflicts

Both engines replayed waiting-area transfers with the sink conflict enabled. The last movement was at tick 432 on both engines. All seven 1b-OFF streams matched.

### Parking

Both engines ran two gates, three gates and mountain parking surge. All seven 1b-OFF streams matched. The mountain scene emptied on both engines with the last movement at tick 7,830. Queue positions differed during the entry surge.

#### Exit admissions at the unsigned merge (2026-12-07)

The gap in the two- and three-gate scenes (94 exits against 150) came from the merge guard that `add_parking_throats` (native/core/world/scenario.cpp) installs at the lot-exit merge. The guard was exclusive per zone: a car on the lot-exit lane took ownership of the receiving road's zone at its hold line (35 m before the seam), and the next exit car, also on lot-exit, had to stop at that line until the leader's rear cleared 10 m past the seam (`MergeGuard::room_ahead` and `reserve`, native/core/world/merge_guard.cpp). Each exit car therefore started from rest, and the lot-exit lane discharged one car about every 85 ticks. The three exit gates need about 23 ticks per car. JS has no such guard. A same-approach follower there follows its leader through the seam, and only vehicles from other approaches are held by the bare-junction rule (research/corridor-bare-junction.mjs), which C++ has not ported.

Fix: the guard gained a platoon mode, which `add_parking_throats` turns on. A vehicle that arrives from the same lane as the zone's owner follows its leader through (`MergeOwner::approach`, `joins_platoon`). Vehicles from other lanes still wait for the zone to empty, so the exclusion that removed the contacts is unchanged. Guards built from marking-based merge zones keep platoon mode off, so their behaviour does not change.

| Scene | Exits at tick 13,000 / 14,000 / 15,000 / 16,000 | Total exits | Last exit | Contacts |
|---|---|---|---|---|
| Two gates, JS | 19 / 61 / 103 / 146 | 150 | 16,086 | 0 |
| Two gates, C++ before | 15 / 25 / 36 / 47 | 94 | 19,918 | 0 |
| Two gates, C++ after | 19 / 61 / 103 / 146 | 150 | 16,086 | 0 |
| Three gates, JS | 19 / 61 / 103 / 146 | 150 | 16,086 | 0 |
| Three gates, C++ before | 15 / 25 / 36 / 47 | 94 | 19,918 | 0 |
| Three gates, C++ after | 19 / 61 / 103 / 146 | 150 | 16,086 | 0 |

(JS and C++ after agree at every 2,000-tick bin: 61, 85 and 4 exits in ticks 12,000 to 17,999, and venue despawns agree to within one tick on average.) Mountain parking surge: 29 entries and 29 exits on JS, C++ before and C++ after, last exit at tick 6,814 (JS) and 6,810 (C++ both), no contacts. The guard is not installed in that scene, so it is unchanged.

Known difference: background cars on the public road now wait longer in C++. In JS the exit platoon and the main road interleave. In C++ the platoon keeps the zone while exit cars arrive about every 24 ticks, so a main-road car stopped at its hold line gets through only when the platoon pauses. Mean background trip time is 1,720 / 1,162 ticks (two / three gates) on C++ against 1,286 / 766 on JS, and the longest is 4,287 ticks against 3,203 / 823. Before the fix the longest was 1,113 ticks in the three-gate scene, because the exits themselves were slow. Venue cars have earlier request ticks than the background cars, so they also win the JS comparator, but JS lets background cars use the gaps between exit cars. A gap-acceptance rule for the other approach would need the bare-junction port. Shrinking the hold distance and the clearance (8 m and 4 m, 12 m and 6 m, 20 m and 10 m) did not change exit counts or the longest wait.

Verification: the seven 1b-OFF streams (`pkg`, `pkg2`, `pkg3`, `pkg5`, `pkg6`, `pkg7`, `pkg8`) are byte-identical to the saved baselines after the change. research/corridor-native-core.test.mjs passes 25/25 and studio/lab/cpp-engine.test.mjs 3/3.

#### Gap acceptance at the unsigned merge (2026-12-07)

The C++ world now runs the 1b-OFF bare-junction rule from the step-start snapshot. It checks which approaches can take the seam using swept body clearance, follows the longitudinal order on shared approach strips, and uses request tick then agent ID to choose among verified approaches. The world applies the resulting speed caps before motion and reserves the priority body's predicted sweep. It excludes seams covered by merge zones and movements governed by other controls.

The three parking scenes had zero contacts with the synthetic exit MergeGuard removed, so the port replaces that guard and its platoon mode. The lot-entry diverge still has its own path protection. In an additional unsigned right-angle merge, JS and C++ both moved the south vehicle onto the exit lane at tick 39 and the west vehicle at tick 63, with zero contacts. The prior native CLI reported contacts at tick 36 and neither vehicle entered the exit lane.

Background trip time runs from the demand request to despawn. The table reports exits admitted from parking, mean and maximum background trip time in ticks, and contacts. Each gate scene completed all 75 background trips and the mountain scene completed all 64. The JS runs used the JavaScript longitudinal kernel.

| Scene | Engine | Exits before → after | Mean before → after | Max before → after | Contacts before → after |
|---|---|---:|---:|---:|---:|
| Two gates | JS | 150 → 150 | 1,286.6 → 1,286.6 | 3,208 → 3,208 | 0 → 0 |
| Two gates | C++ | 150 → 150 | 1,720.9 → 1,329.3 | 4,287 → 3,313 | 0 → 0 |
| Three gates | JS | 150 → 150 | 767.4 → 767.4 | 824 → 824 | 0 → 0 |
| Three gates | C++ | 150 → 150 | 1,162.9 → 771.3 | 4,287 → 836 | 0 → 0 |
| Mountain | JS | 29 → 29 | 816.3 → 816.3 | 2,681 → 2,681 | 0 → 0 |
| Mountain | C++ | 29 → 29 | 811.1 → 811.1 | 2,650 → 2,650 | 0 → 0 |

The final two- and three-gate exits were at tick 16,086 on both engines. The final mountain exit was at tick 6,814 on JS and 6,810 on C++. The largest difference from JS in the background means and maxima was 3.3%.

All seven 1b-OFF streams had identical SHA-256 hashes before and after the port using clean Release builds. The archived streams also matched byte for byte after expanding the signal deltas that the current CLI writes and applying the smoke script's scene-header normalization. The CLI accepted all 93 catalog entries. `research/corridor-native-core.test.mjs` passed 25/25 and `studio/lab/cpp-engine.test.mjs` passed 4/4. The Studio boundary tests used the audit's synthetic OSM junction in place of the site data.

### Recorded vehicle faults

Both engines ran brake fault, structural side impact and motorcycle impact. All seven 1b-OFF streams matched. C++ emits recorded fault metadata while the action log supplies the faulted body's motion. Motorcycle impact matched 1,002 scans and 228 damaged-mount samples.

Native two- and three-gate replays initially blocked their exit queues after contacts at the unsigned merge. The access controls removed those contacts. Both native runs served all 150 entries and admitted 94 exits to the road by the time limit, versus 150 exits in JS. Native traffic was still moving at the last tick. Resolved on 2026-12-07; see "Exit admissions at the unsigned merge" under Parking. All seven 1b-OFF streams matched after the fix.

### Surface patches

Both engines replayed temporary surface contamination and landslide deposits. All seven 1b-OFF streams matched. Both landslide trips completed, with the last movement three ticks later in C++. Native grip samples the vehicle center at the start of the step.

### Rail crossing phases

Both engines completed all three trips in the default two-train rail scenario. Each reported six phase changes, two train arrivals and two road entries. All seven 1b-OFF streams matched. Rail signal preemption, track bands and detectors are outside this first port.

### Failures, pullovers and repairs

Both engines stopped the failing car in its refuge and completed the other trip. The repaired busy case cleared both trips on both engines after C++ began reserving the merge for the full clearance time. The default shoulder and tyre-driven return cases also cleared. All seven 1b-OFF streams matched.

### Signal faults and recovery

Both engines ran the default dark-signal case and the flashing-fallback recovery case. All seven 1b-OFF streams matched. Flashing recovery's last movement occurred at tick 926 on both engines.

### Emergency passage

Both engines ran the default lane-line scene through tick 280. Awareness counts matched. The native driver used a lateral clearance maneuver, while JS kept the adjacent traffic in its original lanes. Native completed two trips and JS completed one. All seven 1b-OFF streams matched.

### Closure detours

Both engines completed all 224 trips with the tunnel closed and with the ridge detour available. The native detour emitted seven active route changes and assigned additional new trips to the open ridge. All seven 1b-OFF streams matched.

### Red-entry windows and right turn on red

Both engines ran early red entry and the California circular-red case. The early-red scenario ends with the scripted collision blocking its trips on both engines. The right-turn case matched four full stops, seven completed trips and tick 535 for the last movement. All seven 1b-OFF streams matched.

### Jurisdiction and congestion alternation

Both engines completed all eight trips in the Japanese junction and all 296 trips in the alternating junction. C++ cleared the alternating case sooner and emits fewer yield and stop diagnostics. All seven 1b-OFF streams matched.

### STOP compliance

Both engines completed the signed mixed case. The native deterministic compliance draw can choose different drivers to roll. The final native motion was 16 ticks earlier. All seven 1b-OFF streams matched.

### Merge stages

The native loader selects C-MZ1 for the package's predictive merge mode. Both engines ran to the 1,200-tick limit with motion through the last tick. The native scheduler can choose a different order from JS. All seven 1b-OFF streams matched.

### Standalone stream models

The recorded junction, planar impact and hook-box capacity streams now run through the native CLI. The capacity run matched the sampled vehicle positions, event counts and final movement tick. The capacity signal objects include interval fields in C++. Planar impact emitted two contacts in C++ and three in JS. All seven 1b-OFF streams matched.

### Studio dispatch

Studio now exports built-in streams for native execution and retains the configured fallback when export or native execution fails. The Studio runner selected C++ for filtering, parking, a custom corridor manifest, planar impact, the synthetic recording and capacity. The existing engine-switch test passed all three cases. All seven 1b-OFF streams matched.

### Transit dwell

The dedicated-lane arterial produced 32 arrivals at stops and 32 departures in each engine. Native traffic completed 355 of 376 trips by the limit, compared with all 376 in JS. Both engines were still producing finite motion during their clearance windows. All seven 1b-OFF streams matched.

### Emergency signal and stop priority

Both engines ran the red-junction, managed signal priority and all-way priority cases as well as the default lane-line passage. The native managed controller published six phase changes and cleared all three vehicle trips. All seven 1b-OFF streams matched.

### Flow checkpoint and restore

The CLI supports `--checkpoint-flow NEW_FILE` and `--restore-flow FILE` for simple external-flow corridors. JS and C++ resumed the same native checkpoint at tick 50 and matched the sampled positions and speeds. Both finished the trip at tick 225. All seven 1b-OFF streams matched. Stateful exact-flow checkpoints and the live mesoscopic host remain in JS.

### Queue-based rerouting

Both engines sent the early trip around the queued branch in the synthetic fork and completed every trip. They matched the last movement at tick 768. The native route cost uses snapshot queue delay, and all seven 1b-OFF streams matched.


### Final Studio verification

All 12 `stream-*` entries selected C++ through the Studio runner. All 81 `package-*` entries passed the direct CLI audit. Replays used the worktree Release CLI and the Node 24 environment under thermal-run on core 12. Large per-engine replay files were removed after comparisons.

The rail `preemption-on` option still falls back to JS. The native rail implementation also rejects custom track bands and obstruction detectors. Custom packages using turn calendars, scheduled-clearance congestion forecasts or recorded weather and sensor sidecars still require JS. This audit covered the default catalog choices and the additional cases listed above.
