# `native/core/world` — Slices 1–4 (Following, Signals, Lane Changes, Merge, Synchronous Actions & Collisions)

This module implements Slices 1–2 (single-lane following and minimal signalized junctions), Slice 3 (minimal multi-lane discretionary/mandatory lane changes and plain exclusive merges), and Slice 4 (synchronous `--actions` / `--stdin-actions` boundary, controlled ego commands, collision detection, and rigid-body/damage handoff) of the C++ traffic simulation port (`docs/superpowers/plans/2026-12-05-traffic-cpp-port.md`) inside `junction_core_lib` and exposes it through `junction_core_cli`.

## What Is Implemented (Slices 1–4)

- **Scenario loader (`scenario.h`, `scenario.cpp`):**
  - Reads a scenario package directory (`<dir>/manifest.json`) or a direct `manifest.json` path.
  - Validates `manifest.json` (`schema_version: "0.1"`, `ENU` coordinate frame, `step_ns`, `duration_ticks`, `closed_loop.model: "lane-following-v1"`, optional `external_flow`, `boundary_exchange: "synchronous-v1"`, `external_signal_group_ids`, and optional `range_sensors` currently accepted/ignored).
  - Loads relative `map`, optional `closed_loop.demand` (`arrivals.json`, optional when `boundary_exchange: "synchronous-v1"`), and optional `closed_loop.signals` (`signals.json`) files via vendored `yyjson`.
  - Validates `map.json` (`connected-3d-v1` topology, lane centerlines, optional `width_m`, successors, allowed types, seam tolerances `<= 0.05 m`, `movements` with optional `conflict_movement_ids` and `speed_limit_mps`, `stop_lines` crossing lane endpoints within `0.05 m`, `signal_groups`, `destination_groups`, `merge_zones` in `"exclusive"` mode, `lane_change_zones`, and `lane_change_restrictions`).
  - Validates `signals.json` timelines (`red`, `yellow`, `green`, `off`, `unknown`, non-overlapping sorted intervals per signal group) and `red-green-cycle-v1` signal plans.
  - Validates `arrivals.json` (`id`, `type`, `tick`, `start_lane_id`, `end_lane_id`, optional `destination_group_id`, optional `missed_exit_end_lane_id`, `desired_mps`, optional `entry_front_s_m`, optional `entry_speed_mps`, controlled entrance and merge-outlet clearance checks) and stably sorts requests by `tick`.
  - The v0 AV suite uses native support for Taiwan outage priority, stop controls, in-lane and seam motorcycle filtering, multichannel waiting areas and in-box transfers, single-lane sections and joint controls, roadside stops, road incidents and crosswalk trips, pedestrian itineraries and capacity-limited refuges. Weather volumes and ambient periods affect acceleration, braking capability and visibility-limited driving. Following uses those limits with the configured headway, including optional low-speed interpolation. Frames include rain, shelter and drying-film weather metadata.
  - Remaining gaps include flashing/permissive signals, signal setbacks/faults/fail-safes, red/yellow commitment, RTOR, independent yield rules, rail controls, parking, transit and sensor output. Unsupported inputs are rejected where validated.
- **Vehicle profiles (`profile.h`):**
  - Calibrated corridor profiles (`car`, `motorcycle`, `bicycle`, `bus`, `heavy_vehicle`, `articulated_vehicle`) matching `research/corridor-world.mjs`.
- **Route geometry & routing (`route.h`, `route.cpp`):**
  - 3D polyline `Segment` / `Span` representation for lanes, movements, and direct seam connectors, plus `LaneNetwork::projection_segments()` for roadside footprint projection.
  - `LaneNetwork::find_route` supporting `lane-count` (BFS), `distance` (Dijkstra), and `free-flow-time` (Dijkstra) with optional excluded lanes.
  - Static `no` and `only` turn restrictions constrain routing and explicit routes by lane sequence and vehicle type. Scheduled restrictions match the same patterns in half-open `active_ticks` windows. The package exporter evaluates weekly calendars in the simulation's time zone.
  - `route_part_at`, `pose_at`, and `visit_route_sections`.
- **Lane changes & destination groups (`lane_change.h`, `lane_change.cpp`):**
  - Straight and curved (`station_pairs_m`) lane-change zone geometry and clear-path checks matching `research/corridor-lane-change-geometry.mjs`.
  - Mandatory transfers (`required_entry` multi-stage transfer planning, `required_lane_change` holds, `missed_exit_end_lane_id` / `missed_exit`), discretionary triggers (`slower-leader`, `stopped-queue`), optional MOBIL (`mobil`), `prohibited_crossing` (SHA-256 draw + `lane_marking_decision` / `lane_marking_crossed`), `allow_overtaking_return`, `relative-braking-v1`, `compact-keep-clear-v1` lateral speed envelopes, `lane_change_restrictions` (`temporary_marking`, `lane_change_restriction_activated` / `released`), policy lane-change requests (`World::step(StepActions)`), quintic lateral `lane_change` pose, and `lane_change_intent` / `lane_change_blocked` / `lane_change_start` / `lane_change_end` events.
- **Plain exclusive merge guard (`merge_guard.h`, `merge_guard.cpp`):**
  - `merge_zones` in `"exclusive"` mode (including `hold_distance_m`, `approach_hold_by_type_m`, `outlet_clearance_m`), admission gating, `merge_queue` holds, and `merge_zone_enter` events, wired into both `RoadOccupancyIndex::advance_centered_batch` and scalar `advance_longitudinal_vehicle`.
- **World loop (`world.h`, `world.cpp`):**
  - `World::reset()`, `World::step()`, `World::step(StepActions)`, and `World::observe()`.
  - Hybrid batch/scalar stepping: contiguous runs without active lane changes/transfers use `RoadOccupancyIndex::advance_centered_batch`; lane-changing or transfer-holding agents use scalar `advance_longitudinal_vehicle` with source and target lane clearance checks, sharing live occupancy and merge ownership.
  - Road admission (`adaptive-queued-v1`, `demand-speed-v1`, `demand-speed-adaptive-v1`, `field-replay-oracle-v1`, and `admission_occupancy: "end-of-step"`) with signal, merge, transfer, and downstream gate checks at entry.
- **Synchronous actions boundary & controlled ego agents (`world.h`, `world.cpp`, `stream.cpp`):**
  - Supports `synchronous-v1` boundary exchange (`target_tick`, external `arrivals`, `receiving_slots`, `receiving_groups`, `signals`) and emits `boundary` (`entered`, `rejected`, `exited`, `exited_groups`).
  - Supports external control of active traffic agents via `accelerations`, `target_speeds`, `speed_caps`, and `lane_change_requests` (`applied_actions` reports `requested_acceleration_mps2`, `requested_target_speed_mps`, `requested_speed_cap_mps`, and lane-change requests).
- **Collisions & rigid-body/damage handoff (`world.h`, `world.cpp`, `broad_phase`, `sweep`, `contact`, `body`, `damage`, `roadside_projection`, `physics_return`):**
  - Detects oriented-box sweep/overlap contacts between active agents, physics bodies, and physics objects; emits `contact` events.
  - With `closed_loop.crash_physics = { version: "world-v1", vehicle_specs, environment, effect_kinds }` (v0.6 T5a, T5b; `crash_physics.cpp`) the post-collision path is the standalone `PhysicsWorld` instead (tyre slip, crush damage, pedestrian ragdolls as `ragdolls` rows, motorcycle riders as `riders` rows and `rider_outcome` events). The package carries the tyre specifications and the road (dry only); absent, the legacy path below runs and the stream is bit-identical.
  - With `closed_loop.behaviour_source = "library-v1"` (v0.6 T11) an arrival may carry `profile = { acceleration_mps2, braking_mps2, gap_m, leader_headway_s }`, overriding that vehicle's class values; absent, the class table. Wiring only: calibration is blocked until G27 is signed off.
  - Transfers colliding vehicles out of traffic control into internal rigid-body + Campbell crush damage stepping (`physics_state: "moving"` -> `"settled"`, `damage` snapshot, post-crash braking drag, `vehicle_physics_motion`, and `vehicle_disabled`).
  - Projects physics bodies and external physics feed/objects (`actions.physics` with `moving`, `disabled`, `cleared`, `contacts`, `objects`, `cleared_objects`, `returned`, `contact_time_basis`) into `RoadOccupancyIndex` so following traffic treats them as stopped obstacles (`blocked_lane_ids`, `wait_reason: "disabled_vehicle"` / `"road_object"`).
- **Protocol-1 JSONL streaming (`stream.h`, `stream.cpp`, `cli/main.cpp`):**
  - Emits the initial `scene` record (`protocol_version: 1`, `manifest`, `map`), initial `frame` (`tick: 0`), and per-step `frame` records (`observation` including `signals`, `active_lane_change_restriction_ids`, `lane_change` pose, `required_lane_change_zone_id`, destination-group assignment, `physics_state`, `damage`, `blocked_lane_ids`, and `physics_objects`; `events`; `applied_actions`; `boundary`; `done`; `end_reason`) matching `research/world-stream.mjs`.
  - `junction_core_cli` supports `--actions INPUT.jsonl` (offline per-tick actions file) and `--stdin-actions` (read one action JSON line per tick from `stdin`, step, write frame JSON line and flush immediately).
  - Recorded observations include a full signal snapshot on the first frame and at the first retained frame in each 600-tick interval. Other signal-bearing frames set `signals_delta: true` and include only changed groups under `signals`, omitting the field when unchanged. Interactive stdin observations carry full snapshots.
  - For closed-loop demand, `--record-stride TICKS` samples ordinary snapshots and keeps the initial, final, and event frames.

## Tolerated contact

Internal contacts between traffic-controlled vehicles can emit `tolerated_touch` while both vehicles stay under traffic control without damage. The event includes `agent_ids`, `condition`, `penetration_m`, signed `normal_speed_mps` (positive when closing), and `tick`. The core removes end-of-tick overlap along the least-penetration axis, within the measured depth.

| Condition | Geometry and speed limits | Max depth | Max closing speed |
|---|---|---:|---:|
| `corner_graze` | Follower normal alignment < 0.7 in magnitude or yaw changes at a route vertex, follower ≤ 1.5 m/s | 0.35 m | 0.5 m/s |
| `creep_kiss` | Front to rear, follower normal alignment ≥ 0.7, heading dot product > 0.7, follower ≤ 1.5 m/s, leader ≤ 1.0 m/s | 0.15 m | 1.0 m/s |
| `lateral_brush` | Both normal alignments < 0.5 in magnitude, any tangential speed | 0.20 m | 0.5 m/s |
| `standoff_crawl` | Oblique or turning, follower ≤ 1.5 m/s, actively held leader ≤ 0.1 m/s, heading dot product > −0.7 | 0.40 m | 0.8 m/s |

When criteria overlap, the core checks `creep_kiss`, `lateral_brush`, `corner_graze`, then `standoff_crawl`. A kiss or closing corner graze caps the follower to the leader's speed for that tick. A brush preserves longitudinal speed. A standoff crawl holds the leader at zero. A sixth consecutive detected touch for any pair enters the collision path. Pedestrians have zero tolerance, and external physics contacts retain their existing handling. The phase 1b longitudinal solver reports gap encroachment as a diagnostic.

## Phase 1b in C++

Set `closed_loop.behaviour_legacy` to `"off"` for G27 phase 1b or `"pre-g27"` for the previous behavior. The CLI defaults to `"off"` and resolves the setting from the manifest, as the JS record CLI does.

Phase 1b uses capability-limited braking, moving-leader following by default, the rest snap, and the ABI 3 contact room. The solver advances at the planned speed or at the capability floor without clamping travel to the gap. It emits `gap_intrusion` when the plan exceeds the gap and typed overrun events when even capability braking crosses a contact line.

Set `closed_loop.merge_arbitration` to `"c-mz1"` to replace the exclusive merge guard with C-MZ1. The arbiter uses lane FIFO order, passage commitments, predicted arrival, request tick, and ID. It keeps a yielding vehicle at rest at its held line until its predecessors clear. When tier 1 cannot decide, the JS unknown-result fallback holds existing yields and uses a safe line or capability braking for lower-priority bodies. The C++ yield line includes a 0.1 mm margin for swept contact detection. Tier 2 checks FIFO passage and yield candidates on a whole-world fork within a deterministic step budget. Held-rest plans require persistent zero-speed caps, an inert whole-world dependency closure and a one-step replay that leaves the closure unchanged. Stage B merge participants see occupancy from step start and the prewritten sweeps.

## Freeway

The v0.4 freeway rules (G12) live in one optional manifest block, `closed_loop.freeway`. Without the block, or with a key at its off value, every package keeps its bytes (pinned by `research/v04/neutrality-pin.mjs` and `research/g32/v1-neutrality-pin.mjs`). Rule ids are rows of `docs/superpowers/research/2026-12-08-v04-rules-register.md`. Parser: `freeway.cpp` (`parse_freeway`); plumbing: `scenario.cpp`. An unknown key, an unknown `version`, or a wrong value type is refused at load with `closed_loop.freeway: ...`. Every key is off unless set.

| Key | Rule | Default | Allowed values | Effect |
|---|---|---|---|---|
| `version` | none | none (the block does not require it) | `"g12-v1"` only | Any other value is refused. |
| `class_speed_limits` | V-09 | off | `true`, `false` | A lane field `speed_limit_by_type_mps` (`{ "<type>": m/s }`) caps that vehicle type below the lane limit. The field without the switch is refused at load. |
| `class_lane_changes` | V-01, V-08 | off | `true`, `false` | `bus`, `heavy_vehicle` and `articulated_vehicle` use the car required-transfer path (and the missed-exit continuation). Their arrivals are accepted only with this switch. |
| `merge_urgency` | V-03 | off, reserved | `false` | Not built: the merge probe found no stall under the fixed 1.0 s gap rule. `true` is refused at load. |
| `cooperative_yield` | V-05 | off | `true`, `false` | A follower on the target lane, within the zone length behind a waiting required transfer whose block is `target_follower`, may not go faster than `speed - yield_decel_mps2 x dt` (so the yield alone brakes at most `yield_decel_mps2`). Needs a `lane_change_zones` row with `yield_decel_mps2` (a number above 0, no default); the row field without the switch is refused, and the switch without any such row is refused. |
| `weave_priority` | V-07 | off | `true`, `false` | Opposed required zones (A to B and B to A, same vehicle type) form a weave. The lane with the lower posted limit is the weave lane and a car waiting on it has priority. While it waits, a car blocked in the opposed zone takes its own lane as its missed-exit continuation, so it stops hold-stopping and the core emits a counted `missed_exit`. Equal or missing limits give no priority. |
| `required_room` | V-14 | off | `"relative-braking-v1"` | The keep-clear room of a required transfer follows the closing speed of a moving leader (never more than the fixed room). A stopped or absent leader keeps the fixed room. |
| `required_distance` | V-16 | off | `"hold-run-v1"` | The attempt distance of a required transfer is capped at the zone length still ahead, down to the hold run (28 m). Opt-in only. In the T15 measurements it raised the ramp-speed (A6) exceedances on interchanges. |
| `missed_exit_scope` | V-17 | off | `"exit-zones"` | The missed-exit continuation applies only at required zones marked `required_role: "exit"`. Without the key it applies at every required zone of the route. Needs at least one marked zone, or the load is refused. |
| `gap_seeking` | V-18 | off | `"target-gap-v1"` | A required transfer blocked by the gap rule slows (at most `min(2, braking)` m/s2) toward the gap it would be accepted in soonest. Opt-in only. In the T17 measurements it raised `lane_change_target_overrun` events three to five times. |

Zone row fields (in `map.json` `lane_change_zones`, each refused when its switch is off):

- `yield_decel_mps2` (V-05): finite number above 0, with `cooperative_yield`.
- `required_role` (V-17): the only value is `"exit"`, with `missed_exit_scope`.

Template rule (JS side, not a manifest key): `rules.exit_gap_policy: "relative-braking-v1"` (V-15, `research/freeway-rules.mjs`, off by default, refused when the package has no `closed_loop.freeway` block). It writes `gap_policy: "relative-braking-v1"` on the required zones of every exit element; the core already parses that zone field.

Separate `closed_loop` key (not inside the freeway block): `required_successor_transfer_routes` (V-02, off when absent or `null`). It lets a required transfer be planned after a successor lane (an interchange connector). Allowed values: a boolean, or `{ "cuts": [{ "lane_id", "station_m", "kind" }] }` (a lane that a route may not enter before its last ordinary segment; the JS arrival builder writes the cuts). Search limits: 4,096 states per search and 32,768 per scenario, then `REQUIRED_SUCCESSOR_ROUTE_PLANNING_LIMIT`. Parser: `parse_successor_option` in `required_search.cpp`.

Related load checks that apply when a `closed_loop.freeway` block is present: a start lane that forbids the vehicle type is refused with the lane id (V-10), and an arrival may name its own start lane as `missed_exit_end_lane_id`.

Template rule (JS side, not a manifest key), v0.5: `rules.entrance_gap_policy: "off" | "relative-braking-v1"` (W-09, `research/freeway-rules.mjs`, `research/freeway-template.mjs`, off by default, refused when the package has no `closed_loop.freeway` block). It is the V-15 mechanism applied to the required zones whose owner is an entrance (a dead-end acceleration lane or a weave join): it writes `gap_policy: "relative-braking-v1"` on those zones. Map data only, no native change. Without it an entrance zone keeps the fixed 1.0 s room (a 124 m hole at 27.8 m/s); `double_c` seed 3 then waits 148.7 s at `WB-ramp-e1` and fails the A4 stall gate. The cost is more counted `lane_change_target_overrun` events (0 to 14 per interchange run).

Recommended v0.4 configuration and its results: `docs/superpowers/research/2026-12-08-v04-final-gate.md`. The v0.5 recommended configuration is the v0.4 one plus `entrance_gap_policy: "relative-braking-v1"`; the results of all twelve interchange types are in `docs/superpowers/research/2026-12-09-v05-final-gate.md`.

### Long run (v0.5, W-01)

One optional `closed_loop` key, outside the freeway block: `closed_loop.long_run`. Parser: `long_run.cpp` (`parse_long_run`); plumbing: `scenario.cpp`. Absent by default; without it a package keeps its bytes (pinned by the two neutrality pins).

| Key | Rule | Default | Allowed values | Effect |
|---|---|---|---|---|
| `version` | none | none | `"w1"` only | Any other value is refused: `closed_loop.long_run: unsupported version`. |
| `retire` | W-01 | off | `true`, `false` | Enables the step action `retire: ["<agent_id>", ...]`. A non-boolean is refused (`closed_loop.long_run: expected boolean for retire`); an unknown key is refused (`closed_loop.long_run: unsupported <key>`). |

The `retire` action removes active vehicles by id. Each removal emits a `retire` event; a retired vehicle is neither completed nor failed (the conservation count is `admitted = completed + active + retired`), and it frees its lane position, merge zone and queue. The id stays reserved and is never reused. Errors are exact strings: `retire: unknown agent <id>`, `retire: agent <id> is owned by external physics`, `retire: duplicate id <id>`. Without `closed_loop.long_run.retire`, the action key is refused as before (`world.cpp` `World::retire`, `stream.cpp` action whitelist). `retire` changes no vehicle behaviour; the window and ghost stream that use it are the interface layer in `port/long/` (register rows W-02 and W-03).

Known limit: the core keeps one `ArrivalRequest` record per external arrival and its id in `reserved_ids_` for the life of the world (`world.cpp:7309-7311`, `:4217`); `retire` does not drop them, so core memory (`VmHWM`) grows with the number of cars ever sent, not with the live set. It was flat (1.000 times the 100 km value at 500 km) in the W-12 run because few cars cross the window edges.

## What Is Not Implemented Yet (Remaining Gaps)

- **Signals:** signal setbacks (`signal_stop_setback_m` / `signal_stop_offset_m`), red-entry behaviour, yellow commitment, queue-start response, RTOR, flashing red/yellow and permissive green, signal faults and fail-safes. The v0.4 interchange terminals are protected-phase, fixed-time only.
- **Unsignalized and rail:** STOP signs, all-way stops, Taiwan unsignalized junctions, independent yield rules, rail crossings, geometric movement clearance, concurrent followers, path conflicts.
- **Parking and transit:** parking facilities, transit stops, congestion rerouting.
- **Merge and order:** `approach_following` and `predictive_zipper` legacy merge guards, exact-flow checkpoints.
- **Sensors and environment:** surface patches, active `range_sensors` outputs (accepted in the manifest and ignored), driver visibility occlusion, driver response delays and profiles.
- **Incidents and emergency:** road closures and incidents beyond the supported roadside stops, vehicle failures, repairs and pullovers, emergency response, passage and signal priority.
- **Freeway, not built in v0.4:** minimum speed (F-12), ramp metering (F-25), cooperative lane change to the inside lane (F-17), shoulder lanes, heavy motorcycles (no C++ profile), left-side entries, two-lane ramps (v0.5 gates `stack`, `turbine` and `directional_y` as built, with no lane change between two-lane ramps and no left-side rule, W-06 and W-07), collector-distributor roads. All twelve interchange types are gated in v0.5. `merge_urgency` is reserved and refused when on.
- **Studio wiring:** the sandbox scenarios (junction, narrow road, obstacle, crash) are wired end to end since v0.6 (`studio/builder/sandbox-package.mjs`, `studio/core-session.mjs`, `studio/js/sources/core-sandbox.js`); not every other package class has been validated through `studio/`, and the freeway region select is C++ only.
- **Sandbox gaps (v0.6):** no incident clearing (`clearTime` is ignored, a wreck stays and can jam a junction), no oncoming-lane borrowing around a stopped truck (G3), no flagger or police (G22 to G25), no driver reaction, distraction, aggressive-driver or random red-running settings, heavy vehicles do not change lanes, and a tolerated touch can shift a stationary neighbour by the penetration depth (found by T10, planned for v0.7 contact handling).

## Build and Run Commands

Configure and build both `junction_core.node` and `junction_core_cli` from the repository root:

```bash
cmake -S native/core -B build/native-core -DCMAKE_BUILD_TYPE=Release
cmake --build build/native-core -j
```

Run the CLI on a corridor package directory or `manifest.json` (optionally with `--actions` or interactive `--stdin-actions`):

```bash
./build/native-core/junction_core_cli path/to/package > out.jsonl
./build/native-core/junction_core_cli path/to/package/manifest.json > out.jsonl
./build/native-core/junction_core_cli path/to/package --actions path/to/actions.jsonl > out.jsonl
./build/native-core/junction_core_cli path/to/package --stdin-actions < path/to/actions.jsonl > out.jsonl
```

Export the Slice 2 signalized junction smoke package (`createMixedJunctionScenario("queued-centered")` from `research/corridor-mixed-junction.mjs`):

```bash
node native/core/world/smoke/export-signal-scene.mjs /tmp/signal-smoke
./build/native-core/junction_core_cli /tmp/signal-smoke > /tmp/signal-smoke.jsonl
```

Export the Slice 3 lane-change and merge smoke package (`createMarkingComplianceScenario("mixed")` from `research/corridor-marking-compliance-demo.mjs`, using discretionary `slower-leader` lane changes with `prohibited_crossing` and an `exclusive` lane-drop merge zone, without any skipped features):

```bash
node native/core/world/smoke/export-lanechange-scene.mjs /tmp/lanechange-smoke
./build/native-core/junction_core_cli /tmp/lanechange-smoke > /tmp/lanechange-smoke.jsonl
```

Export the Slice 4 collision & synchronous actions smoke package (`createMovingCrashReplay()` from `research/corridor-moving-crash-demo.mjs`, which runs in both JS `research/corridor-cli.mjs --actions` and C++ `junction_core_cli --actions`: `chain-a` overtakes/rears into `chain-b` and `chain-c` via `actions.physics`, settles as disabled obstacles, `follower` queues with `wait_reason: "disabled_vehicle"`, and all three clear at tick 240):

```bash
node native/core/world/smoke/export-collision-scene.mjs /tmp/collision-smoke
node research/corridor-cli.mjs /tmp/collision-smoke/manifest.json --actions /tmp/collision-smoke/actions.jsonl > /tmp/collision-smoke-js.jsonl
./build/native-core/junction_core_cli /tmp/collision-smoke --actions /tmp/collision-smoke/actions.jsonl > /tmp/collision-smoke.jsonl
```

## AV interaction

The native traffic core accepts an optional `closed_loop.interaction` object with
`version: "g32-v1"` and boolean `lateral`, `reaction`, `jerk`, `intrusion`, and
`sidestep` switches. The switches default to false. The native boundary action
`lateral_targets: [{ "agent_id": "ego", "offset_m": 0.5 }]` requests a body-centre
offset in metres from the current route lane's centreline, positive to the left.
Send the target on each tick that should hold it. Omitting the row lets the
steering return to centre. The agent retains its route, and the native observation
reports its physical `position_m`, `yaw_rad`, and `lateral_offset_m`. The applied
row reports `requested_lateral_offset_m`, `lateral_offset_m`, and
`lateral_rate_limited`. A lane change already in progress keeps steering priority.

`interaction.params` accepts the following optional settings. The defaults are
unfitted priors. Each trait is sampled deterministically per vehicle using `seed`
(default 0).

| Parameter | Default and interpretation |
| --- | --- |
| `reaction_time_median_s`, `reaction_time_log_sigma` | 0.4 s (UN R157 Annex 3 implementation reference), 0.25 lognormal width (assumed) |
| `unexpected_delay_s` | 0 s (assumed R3(a) shift for external events) |
| `brake_jerk_center_mps3`, `brake_jerk_half_width_mps3` | 8 m/s³ (Markkula 2016), uniform ±2 m/s³ (assumed) |
| `max_decel_override_mps2` | Empty map. For example, `{"scripted-lead": 6}` applies to that car's explicit negative acceleration commands, subject to grip. |
| `prediction_horizon_center_s`, `prediction_horizon_half_width_s` | 0.5 s, uniform ±0.1 s (assumed) |
| `intrusion_speed_center_mps`, `intrusion_speed_half_width_mps` | 0.2 m/s inward speed, uniform ±0.05 m/s (assumed) |
| `sidestep_probability_center`, `sidestep_probability_half_width` | 0.15, uniform ±0.10 (assumed) |
| `distraction_probability`, `intrusion_edge_noise_half_width_m`, `intrusion_speed_noise_half_width_mps` | 0 probability, 0 m, 0 m/s. Distracted observers can draw deterministic uniform noise within these widths. |

A sidestep (K4) is chosen only for a hazard that holds or retreats (inward speed at most the driver's R2 threshold); it adds a lateral offset to braking and never narrows the braking strip or restarts the jerk ramp.

The core reports `interaction_intrusion` when the R1 edge prediction and R2
inward-speed gate first pass, `interaction_perceived` when an external stimulus
becomes actionable after the reaction delay, and `interaction_sidestep` when a
driver commits to an in-lane offset. These events identify the driver with
`agent_id` and the hazard with `other_id`. The applied row reports
`longitudinal_path: "scalar"` for vehicles using the interaction solver.

With `reaction` or `jerk` on, the response buffer (reaction time plus `braking / (2 * jerk)`) also sets the admission speed of a boundary arrival (`admission_stop_speed` in `world.cpp`), the rest snap covers a buffered stationary stop so a car at a stop line reaches exact rest (`longitudinal.cpp`), and a car the brake ramp carried past a single-lane hold line keeps the hold until it has the permission; OFF is unchanged.

## Live controls (v0.8)

`closed_loop.live_controls` (`live_controls.h`) lets a step action carry `controls`, an array applied at the boundary before that step's tick: `demand` (stream rates, vehicle mix), `weather` (ambient state from this tick on), `signals` (repeating programs from this tick on), `speed_limits`, `lane_types` and `clear_traffic`. Without the block the key is refused and every package keeps its bytes (pinned by both neutrality pins). Demand, limit and lane-type controls hand the future arrivals to a live renewal process drawn from the block's streams (a splitmix64 stream seeded by package seed, rebuild count and stream index). Rules and constants: `docs/v08-live-controls.md`. The CLI loads the package into a non-const `Scenario` because live controls edit it in place.
