# G32 survey K1: what the research core and `physics/` do today

Date 2026-12-01. Read-only code survey, no design. Tree: `.worktrees/claude-md` (main). Paths are relative to that tree.
No fixture data was read or grepped. No probe or suite was run (1-minute load was 5.2 at the start, above the 4 limit), so every statement below comes from reading code, tests and docs, not from execution.

Short version: a physics-driven vehicle (the L1 ego, or any taken-over core car) is, for core drivers, a **stationary occupied interval** swept over the last step, not a moving leader. Any lateral overlap above 1e-8 m blocks the whole lane. Core drivers have no reaction delay and brake with perfect information, with an unbounded `safety_brake` as the last resort. Nothing in the repo measures reaction time against a reference.

## Q1 Ego (any physical actor) as seen by core vehicles

Path of a `physics.moving` row: `CorridorWorld.step` calls `preparePhysicsFeed` (`research/corridor-world.mjs:2533-2540`) -> `actorFromPhysics` (`research/corridor-physics-feed.mjs:137`) -> `project(actor, profile, from)` (feed `:326`, which is `projectDisabled` from `compileRoadsideStops`, `research/corridor-roadside-stops.mjs:185-196`) -> `trafficObstacles` (feed `:441`) -> `physicalObstacles` (`corridor-world.mjs:2601-2602`) -> appended to `stops` and written into the same road-occupancy table as parked cars (`corridor-world.mjs:2616-2625`, `appendRoadOccupancy`).

(a) Static interval, not a leader.
- The interval is built with `roadside_stop: true, speed_mps: 0` plus the vehicle's `braking_mps2` and `gap_m` (`corridor-roadside-stops.mjs:187-189`), and the flag `disabled_vehicle` for vehicles (`:196`, kind passed by `projectDisabled`).
- The pose's `velocity_mps` and `yaw_rate_rad_s` are stored on the actor (feed `:151`) and reported in observations, but the occupancy interval carries no velocity.
- Followers only treat a leader as moving if `!leader.roadside_stop` (`corridor-world.mjs:1677`, also `:2249` for admission, `corridor-lane-change.mjs:400,474`, `corridor-mobil.mjs:26`). A physical actor is therefore always the "wall" branch: stopping room only, `stoppingRoom = room` (`corridor-world.mjs:1678`), no `leaderBrakingSpeed` term.
- Followers' wait reason is `disabled_vehicle` or `road_object` (`corridor-world.mjs:1223-1226`).

(b) Footprint projection.
- Each step the physical actor's footprint is swept from its previous pose to the new pose: `sweptRoadsideBodies` (`corridor-roadside-stops.mjs:120-155`), at most 32 boxes per sweep (`:143`), padded for travel and rotation. First step after takeover uses the snapshot of the core vehicle as "previous" (feed `:325`).
- The body is the yaw-aligned rectangle (a bounding rectangle when pitch, roll or `body_bounds_m` are present, `roadsideBody` `:102-118`), clipped against each lane span in 3D (height window `base-height..top`, so decks above/below are excluded).
- A hit needs only `minLateral < halfWidth - EPS` and `maxLateral > -halfWidth + EPS` with `EPS = 1e-8` (`:41`). So 0.3 m, 0.5 m or 1.0 m into the next lane are all the same: the whole lane strip is occupied over the longitudinal range where the rectangle overlaps it. The lateral amount is recorded (`min_lateral_m`, `max_lateral_m`) but ignored by followers except on filtering lanes (see c).
- Lane strip half-width is `max(lane.width_m, widest allowed vehicle width) / 2` (`:173`); for junction movement links it is the widest allowed vehicle width / 2.
- On curved lanes the whole lane is blocked over the object's station projection (`:54`).
- Not found: any lateral safety margin beyond the body (no "side clearance" buffer for cars), and any use of tyre or wheel footprints separate from the body.

(c) Reaction of adjacent-lane core vehicles to partial intrusion.
- Core cars hold lane centre; `offset_m` exists only for motorcycles on filtering lanes and emergency-passage lateral moves. `roomAhead` skips an interval via `laterallySeparated` (`corridor-world.mjs:587-591`) only when `lateral` is set, and `lateral` is set only for filtering or seam-filtering lanes (`:1596-1600`). Ordinary car traffic gets `lateral = undefined`, so any occupancy interval blocks fully.
- Result: a car following in the adjacent lane reacts at the first step the ego rectangle overlaps its lane strip by more than 1e-8 m, and then as to a stationary obstacle at that interval's start (gap `profile.gap`, 1.7 m for car). There is no graded reaction to 0.3 m vs 1.0 m, and no earlier reaction while the ego is merely drifting toward the line.
- Motorcycles on a filtering lane can pass a partial intrusion if the lateral clearance holds (`corridor-filtering.mjs:112-118,142,164`; `lateral_clearance_m` default 0.15, `:9`) and only against `type === "car"` candidates (`:115`).
- Core-initiated cut-ins are the opposite: a core lane changer reserves both source and target occupancy from the start (`visitLaneChangeOccupancy`, `corridor-world.mjs:554-563`), so target-lane followers react before the body crosses the line. See `docs/superpowers/research/2026-11-26-lane-change-target-brake-baseline.md` (target-lane leader treated as a static wall, decel up to 3.07-3.47 m/s2 for the changer).
- Own lane-change gap acceptance against a physical actor: `targetGap` (`corridor-lane-change.mjs:464-494`) uses `row.speed_mps` = 0 for these rows, so a physics ego approaching from behind in the target lane needs only `gap_m` (`need(0, brake, gap_m)`) and a fast approaching ego is not accounted for. Roadside-stop-triggered bypass zones (`ROADSIDE_STOP_TRIGGER`, `corridor-lane-change.mjs:19,212,363`) also fire on physical actors, only if the map has such a zone.

(d) Prediction of the actor's future motion: none in the core.
- The core sees the end-of-step pose and the swept path of the step being decided (the host supplies the pose for `target_tick`, so it is "one step of foresight" for free). No extrapolation by velocity or yaw rate, no time-to-collision, no prediction of intent.
- The only forward prediction is host-side: `predictObstacleTakeovers` (`research/corridor-obstacle-handoff.mjs:58-86`) predicts whether a **core** vehicle can avoid a physical object within the next step under full braking, and proposes a takeover into physics. Only `corridor-late-obstacle-impact.mjs:96` calls it; the port does not (grep `predictObstacleTakeovers` over `*.mjs` outside fixtures: handoff module, its test, and the late-obstacle script). It handles physical objects (static, or constant velocity) only, not a physics-driven vehicle hitting core cars (spec `docs/superpowers/specs/2026-11-24-av-evaluation-port-design.md` section 5.6 says so too).
- Overlap check is against core vehicles' start-of-step snapshots: a physical pose that overlaps an active core actor is rejected with a string error, `Physics pose for ${id} overlaps active actor ${other}` (feed `:322-328`), no structured code.

Gap for G32: partial or lateral intrusion by a physical ego is binary (any overlap above 1e-8 m = full lane block, speed treated as 0), with no lateral margin, no prediction and no graded or early reaction by neighbours, and nothing measures how realistic that is.

## Q2 Reaction model of core vehicles

- Reaction or perception delay: none by default. `docs/superpowers/specs/2026-11-26-g27-behaviour-rules-design.md:47` says "研究核心沒有預設的反應延遲（C-49）". The 1b plan (`docs/superpowers/plans/2026-11-26-g27-phase1b-engine-integration.md:205`, R13) keeps tau = 0 and only plumbs a `reaction` argument through `canStopBefore`; D54 (per-vehicle reaction time, spec `:191`) is phase 2, not built.
- Only reaction constants found in the core: `WEATHER_REACTION_S = 1.2` s, used solely for the visibility speed limit (`corridor-world.mjs:74,1094-1099`), and `CORRIDOR_EMERGENCY_REACTION_STEPS = 0` (`library/behaviour/constants.js:489`).
- Scenario-configured, per-agent only: `closed_loop` `driver_response` (`research/corridor-driver-response.mjs:17-49`): `reaction_ticks`, `hold_ticks`, `max_speed_mps`, attention gaps, tied to a `driver_visibility` observer; after the delay the driver gets a speed cap, not a manoeuvre. Used in `corridor-median-intrusion.mjs` (reaction 4 or 12 ticks, hard brake 3 m/s2, `:22-28`) and `corridor-driver-response-demo.mjs`.
- G27 1b D11 (branch `g27-p1b`, `git log` read only): commits `d9a7534` (engine streams, research-core purpose salts), `dca344e`/`5493334`/`4994104` (sandbox `perception_noise` per-(vehicle,tick) draw). That is deterministic seeded streams plus a sandbox-only multiplicative perception noise (plan `:157`, R4, U7 `:304`). It does not add a perception model to the research core. D1 forbids behaviour distributions in the sandbox before G29. The branch's last commits are the paused T1 flagger work.
- Following: `leader-braking-v1` (`corridor-leader-braking.mjs:13-24`): speed is chosen so the follower can stop if the leader brakes at `max(braking, leaderBraking)`, with a headway term. `leader_headway_s` defaults to `max(1, dt)` (`corridor-world.mjs:261-262`). This is a time gap, not a delay. Static obstacles get no headway or reaction distance: stationary safe speed is `sqrt(p^2 + 2 b d) - p` with `p = preferredBraking*dt` (`corridor-longitudinal.mjs:13-14`), where `d` is the room to the interval minus `profile.gap`.
- Braking limits: car `braking` 4 m/s2, motorcycle 3.5, bicycle 3.1, bus 3.5, heavy and articulated 4 (`library/data/legacy.js:21-33`), multiplied by weather/surface grip (`corridor-world.mjs:1602`). There is no separate emergency limit: `preferredBraking = braking` unless `driver_profiles` sets `comfortable_braking_mps2` (`corridor-world.mjs:1603`, `corridor-driver-profiles.mjs:6-9`). Without driver profiles comfortable and maximum deceleration are the same 4 m/s2.
- Collision-free by construction: `solveLongitudinalReference` returns `safetyBrake = nextSpeed*dt > room` (`corridor-longitudinal.mjs:19`), and then `nextSpeed = room / dt` (`:28`), i.e. the vehicle stops within the available room with **no deceleration limit**. A `safety_brake` event is logged (`corridor-world.mjs:1229-1236`). The target-brake baseline records an earlier scene with 36.5 and 25.5 m/s2 (`lane-change-target-brake-baseline.md` section 4). Road incidents with effect `closed` also set speed to 0 in one tick (same doc, section 1, item 3).
- Steering or swerving: none for sudden obstacles. Lateral moves exist only as (1) map-authored lane-change zones with triggers `roadside-stop`, `slower-leader` (MOBIL), `stopped-queue` (`corridor-lane-change.mjs:19-21`), (2) motorcycle filtering and seam filtering (0.8 m/s lateral, `library/behaviour/constants.js:277`), (3) emergency-passage yielding (0.8 m/s, `:490`), (4) `vehicle_failures` pull-over to a mapped refuge (`corridor-emergency-pullovers.mjs:49`). A lane change that has started is not aborted (D72 not built; baseline doc section 4).
- Yielding to a cut-in: only through occupancy (the cutter's target interval); braking within 4 m/s2 or `safety_brake`. No yielding model (no courtesy, no gap-creating), no lateral evasion.
- Appears closer than stopping distance: (i) a settled object or physical actor inside the follower's room triggers `safety_brake` (instant stop). (ii) Host-side only: `predictObstacleTakeovers` proposes taking the core vehicle into physics when even full braking over the next step cannot avoid contact; `corridor-late-obstacle-impact.mjs` then hands it to `ImpactWorld` (`beginImpact`, `:54`, `:100`) and the contact is solved by physics. The core never makes that decision itself. (iii) `corridor-obstacle-braking-demo.mjs` (landing at tick 33) shows the lead core car braking at 3.95 m/s2 with `safety_brake_ticks == 0` for the lead, follower and second follower.

Gap for G32: reaction delay, comfort versus emergency deceleration, evasive steering and cut-in yielding do not exist as behaviour (only an unbounded `safety_brake` stands in), so every cell of the reaction matrix needs a model before it can be validated.

## Q3 Event injection among non-ego vehicles

All go through `physics`/`actions` keys validated in `research/corridor-physics-feed.mjs:12-14` and `research/corridor-boundary.mjs`.

| Mechanism | Trigger | What core vehicles do | Secondary collision | Measured/tested today |
| --- | --- | --- | --- | --- |
| `speed_caps` (cap 0 on a car) | host action, any tick | cap lowers `freeSpeed`, car decelerates at its own limit (4 m/s2); followers see a braking leader (leader-braking-v1) | no (core vehicles do not collide) | `corridor-ego-braking-demo.mjs` (follower and second follower brake, gaps), lane-change target-brake baseline |
| `vehicle_failures` (`{agent_id, max_speed_mps}`) | host action; docs `docs/synchronous-boundary.md:172`, `docs/incident-response-and-freeway.md:302` | car seeks a mapped `emergency_pullovers` refuge or brakes in lane, states `seeking_refuge`/`braking_in_lane`/`awaiting_recovery`; stopped car keeps its footprint (`corridor-world.mjs:1649-1650,1797-1820`) | no | pull-over tests in `corridor-emergency-pullovers.test.mjs`, `corridor-incident-recovery*` |
| `physics.disabled` / `moving` takeover | host supplies pose each step (`physics/world.js` `PhysicsWorld` or `research/impact-world.mjs`) | followers see swept or settled interval; `blocked_lane_ids`, wait reason `disabled_vehicle` | only if the host takes the other vehicles over too | `corridor-disabled-vehicle-demo.mjs`, `corridor-brake-fault-demo.mjs`, `corridor-moving-crash-demo.mjs`, `corridor-pileup-demo.mjs` |
| `physics.vehicle_faults` (telemetry) | host reports a fault the physics applied | event `vehicle_fault` and `damage.components`; no effect on traffic logic by itself (feed `:198`) | no | `corridor-brake-fault-demo.test.mjs` (stopping distance +15 %, follower never in contact) |
| Physics faults inside `PhysicsWorld` (`physics/faults.js`) | `body.addFault`/`setFaults`, `start_s`, `onset_s` | n/a (physics only) | via contacts the host feeds back | `physics/faults-check.mjs`, `physics/wheel-brake.test.mjs` |
| `physics.objects` (debris, loose wheel, falling cargo) | host (`corridor-physics-objects.mjs`, `corridor-falling-object-demo.mjs`, `corridor-detached-wheel-demo.mjs`) | static or moving obstacle interval, followers brake | host-side via `predictObstacleTakeovers` only in `corridor-late-obstacle-impact.mjs` | `corridor-obstacle-braking-demo.test.mjs`, falling-object tests |
| Roadside stops (`map.roadside_stops`: curb-parking, illegal-stop, obstruction) | map, with `clear_tick` | static interval; optional bypass lane change, filtering motorcycles pass | no | `corridor-roadside-stops.test.mjs`, `traffic-roadside-*` benchmarks |
| Road incidents (`physics.road_incidents`: bridge_failure, obstruction, landslide, ...; effect reported/restricted/closed) | host | speed limit or closure; vehicles in range set to 0 in one tick when closed | no | `corridor-road-incidents.test.mjs`, `corridor-incident-recovery*`, `corridor-landslide-deposit*` |
| Surface patches | host | grip scale in `drivingEnvironment` (`corridor-world.mjs:1275`) | no | `corridor-surface-patches.test.mjs` |
| Takeover for a crash | host script, before contact (pileup: all participants taken over at once, `corridor-pileup-demo.mjs:53-80`) | the wrecks become `disabled`/`moving` intervals; followers arrive and brake | within the physics group only; core followers never hit the pile (tests: zero contacts) | 2/5/7-vehicle pileups, `corridor-pileup-response.mjs` (follower first brake tick, peak decel, hard-brake threshold 3 m/s2) |
| Rider separation | host `physics.pedestrians` with `source_vehicle_id` | `corridor-rider-separation-demo.mjs`: bike disabled at tick 2, rider flies and settles on road or roadside | host decides | demo with follower wait ticks |
| Pedestrians | scripted arrivals, `pedestrian_incident_arrivals`, `physics.pedestrians` | core cars treat road pedestrians as `road_pedestrian` static intervals | host impact demos | `corridor-pedestrian-impact-demo.mjs`, `corridor-obstacle-braking-demo.mjs` (pedestrian case) |
| Cross-median loss of control | prescribed pose (not tyre physics) | `corridor-median-intrusion.mjs`: contained, rollover (RolloverBody) or impact; driver response with reaction ticks | contact with oncoming lead solved in `ImpactWorld` | `corridor-median-intrusion.test.mjs` |

Fault types in `physics/faults.js:18-19`: `tyre_deflation`, `brake_limited`, `steer_limited` (max angle, rate scale, stuck), `telemetry_loss`. Effects: a flat tyre keeps `1 - 0.65*loss` of cornering stiffness, `1 - 0.25*loss` of peak grip and gains `0.14*loss^2` rolling resistance (`:148-152`), "typical published magnitudes, not a calibration" (header). Detached wheel in crash damage: `components.js` and `DETACHED_MU = 0.5` (`vehicle.js:16`). A blow-out is a `tyre_deflation` with small `onset_s`. Not found: any test that runs a deflation to a lane departure and feeds the result to the core (the deflation tests in `physics/faults-check.mjs` stop at stopping distance, lateral deviation, yaw); the median-intrusion demo uses a prescribed departure, not a faulted tyre.

Secondary collisions: core vehicles cannot collide with each other (Q2). Secondary collisions exist only when the host script takes several vehicles into physics before contact (pileup, moving-crash, late-obstacle). Nothing detects a physical actor striking a core vehicle in the same step: the core rejects an overlapping pose (feed `:328`); the spec's proposed arbitration is P3 and unbuilt.

Gap for G32: every injected event is scripted by the host, secondary collisions exist only for pre-chosen participants, and the core's reaction is a stationary-obstacle brake; no mechanism chooses who gets hit.

## Q4 Ego events

- The port exposes L0 only: `port/hybrid-episode.mjs:12-27` accepts only `max_speed_mps` (and rejects any `lane_change_zone_id` in the single-lane corridor); `port/episode.mjs` does the same for the suite scenarios. `port/metrics/l0.mjs:8-28` marks collisions, drivable area etc. `structural_na`. No `ego_collision`, `ego_disabled` or `off_road` termination exists in code (`end_reason` values found: `ego_blocked`, `time_limit`, goal; `port/hybrid-episode.mjs:185`). L1, `VehicleBody` ego and arbitration are P3, not built (spec lines 25, 216-234).
- Core capability that already exists for a given id: in ego mode the hybrid forwards `speed_caps`, `lane_change_requests` and `physics` with sub-keys `disabled, moving, objects, cleared, cleared_objects` to the inner micro world (`research/exploration-corridor.mjs:51-53,787-801`). `vehicle_failures`, `contacts` and `vehicle_faults` are not forwarded ("other keys: AV P3 / D2"). `corridor-ego-braking-demo.mjs`, `corridor-brake-fault-demo.mjs` and `corridor-late-obstacle-impact.mjs` call a core car "ego" and move it into physics by script; the port is not involved.
- What surrounding vehicles see if the ego has an event: nothing special. A faulted, crashed or stopped physical ego is the same swept or settled stationary interval as in Q1 (`vehicle_disabled` or `vehicle_physics_motion` events, `blocked_lane_ids`); core followers brake as to a wall; a crash needs the host to also take over the struck vehicle.
- Ego-as-core-car (L0): it is an ordinary core vehicle, collision-free, so an ego "event" can only be a `speed_caps` of 0 or a `vehicle_failures` row, and the latter is not in the port.

Gap for G32: ego events are reachable only through hand-written host scripts around a core car; the port cannot express a fault, crash or continuous steering, and the contact arbitration it needs does not exist.

## Q5 Vehicle dynamics (`physics/vehicle.js`, `physics/check.mjs`)

Model (`physics/vehicle.js`, 434 lines):
- Planar two-axle body, per-wheel tyre forces (4 wheels, 2 for two-wheelers), one road-wheel steer angle. Native C++ path via `solveWheelForces` and `integrateVehicleBody` with a JS reference path.
- Tyre: linear cornering stiffness times relaxed slip angle, shared between wheels by load (`:180-300`); no Pacejka or load sensitivity. Slip angle relaxation: first order, `relax = min(1, max(speed, 0.5) dt / 0.45 m)` (`RELAXATION_M`, `:26,203`).
- Limit: combined force `hypot(fx, fy)` against `mu.peak * fz` (a friction circle with equal axes, not a general ellipse); beyond peak the force falls to sliding mu over `over = min(1, (saturation-1)*2)` (`:214-240`); locked wheel (no ABS) slides against its contact-patch velocity; ABS caps at 0.92 peak in the regulated model.
- Steering: target clamped to `maxSteer`, actuator rate-limited by `steerRate` (`:145-152`), with fault effects (cap, rate scale, stuck).
- Load transfer: longitudinal from the previous step's `ax` (`:184`), lateral from the previous step's `ay` split 0.55 front (`FRONT_ROLL_SHARE`, `:15,242`), wheel load floors at 2 % of weight. One-step lag in both.
- Low speed: slip angle uses `max(|u|, 1.2 m/s)`; yaw rate blends to the kinematic bicycle `u tan(steer)/wheelbase` below 2.4 m/s (`:376-377`); a stopped vehicle that wants to stay stopped holds (`|u| < 0.15`, `:180`).
- Also: aero drag, rolling, grade, crosswind, modal pitch and roll (presentation and load transfer; two-wheelers lean `atan(ay/g)`), brake front share, power-limited drive, per-wheel faults, detached corner (mu 0.5). Surface grip from `physics/weather.js` `tyreFriction(surface, speed, {waterFilmMm})`.
- Driver commands: `{ax, steer}` or `{throttle, brake, steer}`; there is no driver or controller model in this file.

Checks in `physics/check.mjs` (run with `node physics/check.mjs`; not run here). Tolerances, all one-sided or loose:
- impact benchmarks vs `research/impact-cli.mjs` (rear-end, offset, barrier, overpass): velocity error < 0.02 m/s, yaw rate < 0.01, position < 0.05 m, contact times within 1 ms, impulses within 1 %.
- Braking 100 -> 0 km/h dry with ABS: stopping distance between 1.0 and 1.25 times the mu = 1 ideal (about 38.6 m, so 38.6-48 m; the printed "typical test 36-42 m" is not asserted). Locked wheels longer than ABS. Wet more than 1.25 times dry. Ice 50 km/h stop more than 50 m.
- Skidpad ramp steer at 20 m/s (labelled "ISO 4138 style"): peak lateral acceleration 0.75-1.05 g dry, wet lower.
- Step steer at 80 km/h: yaw-rate gain within 15 % of the linear bicycle gain, peak below 1.4 times steady.
- Near limit: bounded (< 1.05 g) for steady 0.1 rad at 20 m/s and braking in a turn; locked front wheels give no yaw authority.
- Post-crash slide comes to rest; 2000-vehicle throughput under 100 ms/step.
- Other: `physics/faults-check.mjs` (paired fault experiments, mostly qualitative with directional asserts), `physics/wheel-brake.test.mjs`, `physics/weather.test.mjs`, `physics/library-presets.test.mjs`.
- Not found (searched `physics`, `research/*.mjs`, `port`, `docs/*.md` for ISO 3888, ISO 7401, FMVSS, double lane change, fishhook): no double-lane-change, no ISO 7401 transient response test, no FMVSS 126 sine-with-dwell, no comparison with published same-class vehicle numbers, no check of a blow-out trajectory. "ISO 4138" appears only as a comment label on the skidpad check.

Parameters (`physics/library-presets.js`): start from the legacy snapshot `physics_vehicle` (`library/data/legacy.js:36-43`) and take every finite library value of the mapped variant (car -> `car.sedan`, van -> `car.van`, bus -> `bus.city`, truck -> `heavy_vehicle.rigid_truck`, motorcycle -> `motorcycle.scooter`, bicycle -> `bicycle.standard`) for length, width, height, wheelbase, track, mass, cg height, cornering stiffnesses, max steer, steer rate, power, brake share, cda, rolling, roll/pitch stiffness and damping. Two-wheelers take only length, width and wheelbase from the library. Legacy car values: 1500 kg, wheelbase 2.7 m, cornering 95/105 kN/rad, max steer 0.6 rad, steer rate 0.9 rad/s. Which of these are actually sourced versus legacy was not audited here.
Presets: car, motorcycle, bus, truck, van, bicycle; `heavy_vehicle` and `articulated_vehicle` run on `truck` with the caller's mass and size (`vehicle.js:37`). Pedestrians use `physics/ragdoll.js`, not `VehicleBody`.

Gap for G32: the model has the right ingredients but its checks are one-sided (distance within 25 %, yaw gain within 15 %) and none of ISO 7401, ISO 3888, FMVSS 126 or blow-out behaviour is exercised.

## Q6 Motorcycles and pedestrians in the research core

Motorcycles (profile: 1.9 x 0.7 m, braking 3.5 m/s2, gap 0.7 m, `library/data/legacy.js:22`):
- Longitudinal reaction is the same machinery as cars (stationary-obstacle brake, `safety_brake`). No swerve for a sudden obstacle.
- Lateral: filtering on map lanes with a filtering config (`corridor-filtering.mjs`): target lateral speed 0.8 m/s, speed cap 4 m/s while filtering, edge clearance 0.1 m, lateral clearance 0.15 m, only past `car` candidates, 9 m lookahead. Seam filtering (`corridor-seam-filtering.mjs`) and emergency passage. Because the physical actor's interval carries `min_lateral_m`/`max_lateral_m`, a motorcycle on a filtering lane can pass a physical car that intrudes partially, but the lane must be configured.
- Events: `corridor-motorcycle-impact.mjs` (two-wheeler physics with braking tick 36, scripted), rider separation (`corridor-rider-separation-demo.mjs`, `physics.pedestrians` with `source_vehicle_id`, bike becomes disabled), `corridor-japan-moped-turn.mjs`, `rider-channel-choice.mjs`. No test of a motorcycle reacting to a car's partial intrusion.

Pedestrians (`corridor-crossings.mjs`):
- Rule-driven: walk crosswalk columns, wait while vehicle movements are reserved or signals bar them (`:386-440`), speed caps from the host (`pedestrian_speed_caps`). They stop short of disabled or physical obstacle ranges (`setDisabledRanges`, `:274`). They do not react to approaching vehicles outside the reservation logic: no evasive step, no hesitation on a car that does not yield.
- Vehicles react to pedestrians through `crossingPreviewLimit` (`corridor-world.mjs:1307`, decel capped at 1.6 m/s2) and the movement reservation. A fallen or thrown pedestrian is a `road_pedestrian` static interval (`corridor-roadside-stops.mjs:221`).
- Pedestrian physics takeover and impact: `corridor-pedestrian-physics.mjs`, `corridor-pedestrian-impact-demo.mjs`, `physics/ragdoll.js`.

Gap for G32: two-wheeler and pedestrian reactions to events are limited to the stationary-obstacle brake and reservation waiting; swerving, hesitation and rider evasive action are absent.

## Q7 Sandbox versus research core

- `studio/sandbox/engine.js` is a separate engine ("Independent of the research core", header `:1`): IDM following, swerving around blockers, meeting on narrow roads, OBB contacts and wrecks, rider ejection (`rider.js`), reaction delay with history (`perceived`, `engine.js:1029-1048`, `reaction * (0.75 + rng() * 0.5)` in `profiles.js:50`), distraction, perception noise.
- The AV port does not use it. `port/` imports `research/corridor-world.mjs` (`port/episode.mjs:8`) and `research/exploration-corridor.mjs` (`port/hybrid-episode.mjs:3`), plus `studio/lab/provenance.mjs` for hashing only. The spec contains no mention of the sandbox, and grep of `port/*.mjs` for "sandbox" found nothing.
- G32 should therefore target the research core (and `physics/`) as the system under test. The sandbox is useful only as a place where reaction delay, swerving and rider outcomes already exist in some form, and its reaction models can be read as a reference, not validated.

Gap for G32: validation targets the research core, which lacks the sandbox's reaction, swerve and ejection behaviours.

## Q8 Existing measurements of reaction, deceleration or evasion

Measured and asserted today:
- `research/corridor-obstacle-braking-demo.test.mjs`: sudden obstacle, fallen vehicle, fallen pedestrian. Asserts ordering only (lead brakes hard, follower later and also hard, tail brakes later and not hard, adjacent lane unaffected, zero contacts, zero `safety_brake`, no footprint overlap). Numbers in `docs/incident-response-and-freeway.md:415-423`: first brake 3.3/4.0/4.7 s, peak decel 3.95/3.17/2.57 m/s2 (lead/follower/third), lead exit delay about 5.3 s. The doc itself says human reaction time, visibility, wet and headway sensitivity "need separate input and observation validation".
- `research/corridor-brake-fault-demo.test.mjs` and `docs/vehicle-deformation-validation.md:140-152`: front brake at 30 % capacity, stopping 13.2 -> 20.5 m (asserted > 1.15 x), follower minimum gap 1.72 / 1.71 m, no contact. The doc: "駕駛反應時間和實車制動距離仍需實測校正".
- `docs/superpowers/research/2026-11-26-lane-change-target-brake-baseline.md`: changer decel 3.07/3.47 m/s2 after target leader braking, zero `safety_brake`, and an out-of-test earlier scene with `safety_brake` decel 36.5 and 25.5 m/s2.
- `research/corridor-pileup-response.mjs`: follower and second follower `first_brake_tick`, `first_hard_brake_tick` (3 m/s2), `peak_deceleration_mps2`, stopped ticks, for 2/5/7 vehicles with clear or blocked access.
- `research/corridor-median-intrusion.test.mjs:31-60`: `first_speed_cap_tick == first_visible_tick + reaction_delay_ticks + 1` (checks the scripted delay is applied, not its value). Reaction ticks 4 and 12 and hard brake 3 m/s2 are scenario inputs (`corridor-median-intrusion.mjs:22-28`), with no cited source in the file.
- `research/corridor-driver-response.test.mjs`: delay mechanics only.
- G27 documents: `docs/superpowers/research/2026-11-26-k3-driver-heterogeneity.md` (literature on reaction time and deceleration distributions, with DTW on NGSIM, line 69), `k1-taiwan-rules.md:187,349` (no legal parameter for "can stop at any time"), `2026-11-24-car-following-study.md` (Gipps/Krauss reaction time notes). G27 D54 per-vehicle reaction time is designed but unbuilt.
- `docs/incident-scenario-coverage.md` lists the intended comparisons (TTC, PET, SSAM) as targets, not results.

Not found (searched `docs`, `research/*.mjs`, `port`, `physics` for reaction time, deceleration, evasive, swerve, TTC, PET, R157): any comparison of a core or physics reaction time or deceleration against a published or field value; any evasive-manoeuvre measurement; any UN R157 reference in code or docs outside `docs/realism-goals.md`; any use of NGSIM US-101 (the NGSIM mentions found are G15 and K3 literature notes, not fixtures, and were not opened).

Gap for G32: existing numbers are demonstration outputs with ordinal assertions, not validation against reference reaction times, decelerations or distributions.
