# Junction AV evaluation port and benchmark: research and design options

Date: 2026-11-24. Scope: realism goal G14 (`docs/realism-goals.md:29`). Read-only study; no repo files changed.
Repo root: `<repo>` (all paths below are relative to it).

Evidence labels used throughout:
- **[repo]** verified by reading the file at the cited line.
- **[derived]** arithmetic on a repo number, not a measurement.
- **[cited]** from a primary public source, URL given.
- **not found**: searched for, no primary source or repo measurement located.

---

## 1. Repo inventory: what an external driving policy can plug into today

### 1.1 Step protocols that already exist

| Interface | Where | What an external caller controls | Status |
| --- | --- | --- | --- |
| `reset(scenario, config) -> Observation`, `step(actions) -> StepResult` with `config = { mode, seed, controlled_agent_ids, policy_versions }` and per-class actions (car/motorcycle: longitudinal accel m/s² + front-wheel angle rad; pedestrian: ENU velocity) | `docs/scenario-step-v0.md:221-235` | Raw accel + steer for named agents, rule agents fill in omitted actions, a shield logs takeovers | **Specified, not implemented.** `controlled_agent_ids` / `ClassAction` occur only in that doc (grep over `research/`, `docs/`). `CorridorWorld.step()` rejects any non-empty action outside boundary mode (`research/corridor-world.mjs:2326-2327`: "The rule-controlled corridor requires empty actions"). |
| `CorridorWorld.reset(scenario)` / `step(actions)` | `research/corridor-world.mjs:1893`, `:2272` | In synchronous-boundary mode: the action fields in `SYNCHRONOUS_ACTION_FIELDS` (`research/corridor-boundary.mjs:7-10`): `target_tick, arrivals, receiving_slots, receiving_groups, signals, physics, speed_caps, pedestrian_speed_caps, lane_change_requests, vehicle_failures, vehicle_repairs, emergency_signals, pedestrian_arrivals, pedestrian_incident_arrivals` | Implemented, deterministic |
| Synchronous boundary `synchronous-v1` (manifest `closed_loop.external_flow: true`, `boundary_exchange: "synchronous-v1"`) | `docs/synchronous-boundary.md:5-21` | External clock; per-step arrivals, exits, signals, physics feeds | Implemented; used by SUMO cosim |
| `speed_caps: [{agent_id, max_speed_mps}]` on an in-traffic vehicle | `docs/synchronous-boundary.md:109`; demo `research/corridor-ego-braking-demo.mjs` (agent literally named `ego`) | Longitudinal intent of one vehicle; the core still enforces following, signals, occupancy | Implemented. 20-min two-lane test, 88 exits both arms, 12,000-step replay identical (`docs/synchronous-boundary.md:129`) |
| `lane_change_requests` (zone id) | `research/corridor-world.mjs:2212-2269` | Tactical lane-change choice within declared `lane_change_zones` | Implemented |
| `stepWithTrafficPolicy(actions, predict)` / `stepWithSpeedPolicy` | `research/corridor-world.mjs:2208-2270` | A synchronous JS callback receives `{target_tick, step_ns, observation, vehicles[], pedestrians[]}` (each vehicle with route lanes, `route_s_m`, `remaining_route_m`, next movement, distance to movement, next signal group, lane-change options) and returns `[{agent_id, max_speed_mps}|{agent_id, lane_change_zone_id}]`; invalid rows are returned as `rejected` | Implemented. Already drives a learned Ridge speed model (`research/amit-calibration.mjs:307`; `docs/amit-learned-speed.md`) and lane-change / pedestrian policies (`research/corridor-lane-change-demo.mjs:152`, `research/corridor-red-pedestrian-demo.mjs:107`). This is the closest thing to a policy port today, but in-process JS only and at "tactical" level (speed cap + lane choice), not accel/steer. |
| `physics.moving[]` full-pose takeover | `docs/disabled-vehicle-feed.md:43-51`, validator `research/corridor-physics-feed.mjs:12-30` | An external integrator owns an agent's pose (position, yaw, pitch, roll, velocity, yaw rate) every step; the core stops controlling that ID and treats the swept pose as occupancy for followers, pedestrians and sensors | Implemented. **Constraints:** the agent must already exist in the previous observation (first takeover), a pose update is required every step, and a reported pose that overlaps a still-core-controlled vehicle or pedestrian **rejects the whole step** (`docs/disabled-vehicle-feed.md:25`). So an externally driven ego cannot simply "hit" traffic; the physics side must detect the contact and take over the struck body in the same step (pattern used by `research/corridor-pileup-demo.mjs`, `research/corridor-moving-crash-demo.mjs`). |
| `PhysicsWorld` / `VehicleBody` | `physics/world.js:87`, `physics/vehicle.js:1-8`, `:60`, `:134-160` | Accepts `{ax, steer}` or raw `{throttle, brake, steer}`; two-axle planar model, load transfer, friction-ellipse tyres, slip relaxation, rate-limited steering, ABS, drag, grade, crosswind, faults (tyre, brake, steering), Campbell crush, damage, rollover | Implemented. This is the natural low-level ego plant. |
| `ClosedLoopWorld` (waiting-area capacity scenario) | `research/closed-loop.mjs:213-262` | Built-in scenario only; rule actions | Implemented, narrow |
| `ReplayWorld` (log replay, empty actions) | `research/replay.mjs`; `docs/scenario-step-v0.md:245` | None (open-loop replay of recorded states) | Implemented |
| Studio `SandboxWorld` (browser) | `studio/sandbox/engine.js:1-25`, `:159-181` (DT 0.05 s, protocol 1 scene+frame) | Independent compact IDM engine with swerving, narrow-road meeting, motorcycle filtering, OBB contacts, optional full physics, rider ejection (`studio/sandbox/rider.js`, uncalibrated per G6) | Implemented, no external action input found |

### 1.2 Transport layers

- **CLI / JSONL.** `node research/corridor-cli.mjs <manifest.json> [--actions INPUT.jsonl]` (`research/corridor-cli.mjs:13`, `:57-60`). Synchronous packages require `--actions`; output is UTF-8 JSONL with a `scene` line (`protocol_version: 1`) then one `frame` per tick (`docs/scenario-step-v0.md:251-256`). Every live run (SUMO cosim, demos) writes `actions.jsonl`, and offline rerun must be **byte-identical** (`cosim/README.md` step 7; three repeated runs hash-identical).
- **Local HTTP.** `research/simulation-server.mjs`: `GET /api/session`, `GET /api/state`, `GET /api/events?since=`, `POST /api/command` with `{session_id, revision, action: play|pause|step|reset}` (`research/simulation-server.mjs:21`, `:246-251`; `docs/shared-core.md:23-28`). In boundary mode a `step` accepts all `SYNCHRONOUS_ACTION_FIELDS` (`research/simulation-server.mjs:85`) and requires `target_tick = tick+1`; 64 KiB command limit, 256 KiB with `physics` (`docs/synchronous-boundary.md`, "回覆、錯誤與離線重跑"). Optimistic concurrency via `revision` (409 on stale).
- **TraCI client in Node.** `cosim/traci.mjs` (own binary TraCI implementation, `:12-19`), `cosim/bridge.mjs:51` `OneWayBridge`, bidirectional exchange (`cosim/README.md` "雙向交換"). No Python required. SUMO 1.28.0.
- **libsumo in-process (C++).** CMake target `junction-libsumo` runs a whole SUMO network in-process (`docs/sumo-cosim-and-native-core.md:121-137`; 42,000-step C01 evening peak, 4,437 veh/h).
- **Native core.** `native/core/*.cpp` (~4,300 lines: longitudinal batch stepping, occupancy, STOP/unsignalised arbitration, zipper merges, path conflicts, wheel forces, body integration, crush outline, rollover), loaded through `JUNCTION_NATIVE_CORE` (`physics/native-core.js`, `docs/sumo-cosim-and-native-core.md:7-14`). JS and C++ outputs are checked hash-equal on regression scenes. **Native throughput figure: not found** (`docs/sumo-cosim-and-native-core.md:266` lists per-stage p50/p95/p99 and wall-clock ratio as still to be measured).
- **No Python client, Gym/Gymnasium wrapper, gRPC or vectorised API exists** (grep for gym/gymnasium/grpc in repo: none in `research/`, `cosim/`, `studio/`).

### 1.3 Observation content available to a policy

- Ground-truth object list: `observation.agents[]` with id, type, length/width/height, `position_m`, `yaw_rad`, 3-D `velocity_mps`, lane or movement id, `s_m`, lane-change progress, wait reason, roadside stop kind, physics state, damage (`docs/scenario-step-v0.md:84-88`, `docs/core-client-handoff.md`). Signals with full state set incl. flashing and faults; weather volumes; parking; waiting areas.
- Per-vehicle route context through `stepWithTrafficPolicy` (route lanes, remaining route, next movement and signal group, lane-change options) (`research/corridor-world.mjs:2228-2240`).
- Range sensors: fixed or vehicle-mounted lidar/radar ray casting with rain attenuation and clutter, `mount.agent_id` for ego-mounted sensors (`docs/scenario-step-v0.md:208-216`; `research/range-sensors.mjs:322`; `docs/actors-and-sensors.md:56`).
- Driver visibility / occlusion model (`research/driver-visibility.mjs:55`).
- **No camera rendering in the core.** The `ego` view in `research/view-scene.mjs` is a ground-truth SVG viewpoint "with no camera physics" (`docs/views-and-generation.md:85`). Studio has a 3-D renderer for display, not a sensor model.
- **Consequence:** the honest comparison class for Junction is object-level (mid-to-mid) planning benchmarks: nuPlan, NAVSIM, Waymax, GPUDrive, highway-env, MetaDrive. It is not a camera/lidar end-to-end sim like CARLA or Bench2Drive.

### 1.4 Metric building blocks

- PET observer (`research/pet-observer.mjs:220`, `:277`), replay micro-metrics (`research/replay-metrics.mjs:35`), signal compliance (`research/signal-compliance.mjs:143`), filtering / parallel-rider / crosswalk-encounter observers (`research/filtering-observer.mjs`, `research/parallel-rider-observer.mjs`, `research/crosswalk-encounter-observer.mjs`), impact ledger with per-vehicle Δv, crush and dissipated energy (`physics/impact-ledger.js`; `docs/vehicle-deformation-validation.md:7`), `safety_brake` events with planned vs allowed travel (`docs/scenario-step-v0.md:87`), conservation checks every step (`cosim/README.md` step 7).
- Experiment harness: `studio/lab/` (`runner.mjs`, `stats.mjs`, `provenance.mjs`, `result.mjs`) implementing `junction-result-v1` with provenance, seeds, mean / SD / t-based 95% CI, reproducibility check (`docs/superpowers/specs/2026-11-24-experiment-foundation-design.md:1-30`). This is the natural benchmark-report backend.

### 1.5 Recorded throughput (the only measured numbers found)

`docs/shared-core.md:62-84`. Synthetic disconnected corridors (town, bridge, rural, tunnel, detour), 10 Hz, 12,000 steps (20 min simulated); single run on Windows, Node.js v24.22.1, Intel Core i7-12700K; hashing, HTTP, rendering and file output off; **pure JS, no ego in the loop, no physics bodies**.

| Load | Lanes | Peak vehicles | p50 / p95 / p99 ms per step | Peak RSS | Wall time | Real-time factor [derived = 1200 s / wall] |
| --- | ---: | ---: | --- | ---: | ---: | ---: |
| 1 corridor | 8 | 76 | 0.04 / 0.10 / 0.18 | 74.6 MiB | 0.60 s | ~2,000× |
| 4 corridors | 32 | 304 | 0.18 / 0.38 / 0.55 | 123.6 MiB | 2.32 s | ~517× |
| 12 corridors | 96 | 912 | 0.60 / 1.18 / 1.54 | 193.2 MiB | 7.27 s | ~165× |
| 12 corridors + 12 lidars (optimised) | 96 | 912 | 0.61 / 1.43 / 1.88 | 194.5 MiB | 7.75 s | ~155× |

Caveats: one machine, one run, synthetic disconnected corridors, no connected city network, no ego, no rigid-body physics in the loop. Physics sub-steps are 10 / 5 / 2.5 ms (`docs/vehicle-deformation-validation.md:182`), so a crash window costs much more per traffic step; **its cost is not measured**. Native-core speed-up: not found.

### 1.6 Micro / meso / macro capability today

- **Micro:** `CorridorWorld` (lane-following, leader braking, MOBIL-type and strategic lane change, motorcycle same-lane filtering and lateral offset, merges, signals, STOP, unsignalised Taiwanese junction rules, waiting areas (two-stage turn boxes), parking, pedestrians, rail crossings, emergency vehicles, incidents) (`research/corridor-*.mjs`).
- **Meso:** `MesoNetwork` / `MesoCorridor` FIFO sections with integer `storage`, `travel_ticks`, `headway_ticks`, successor links, closures (`research/meso-network.mjs:16-40`, `research/meso-corridor.mjs:12`). This is a queue (point/spatial-queue-like) model with **synthetic parameters**: 8 m storage per vehicle, nominal 13 m/s, 1.5 s / 1.9 s headways (`docs/exploration-corridor.md:5`).
- **Micro↔meso coupling:** `HybridCorridorWorld` (`research/exploration-corridor.mjs:174`), procedural 400 m chunks with index range ±1,000,000 (`research/corridor-chunks.mjs:7`), moving micro window, runtime eastward extension of 1–16 chunks per command, at most 256 chunks loaded (`research/exploration-corridor.mjs:17-18`, `docs/exploration-corridor.md:83-96`), checkpoint/resume/branch with SHA-256 (`docs/exploration-corridor.md:100-110`).
  - Addressable length [derived]: 2,000,001 chunks × 0.4 km ≈ 800,000 km; simultaneously loaded [derived]: 256 × 0.4 km = 102.4 km.
  - Measured: 11 chunks (4.4 km) and an 11→17-chunk (6.8 km) extension run of 24 min with 132 trips (`docs/exploration-corridor.md:94`). Longest core runs found in the docs read: 12,000 steps (load test), 18,443 steps (A05 cosim) and 42,000 steps (libsumo C01, SUMO-controlled). No Junction-core corridor run longer than about 31 simulated minutes or 6.8 km was found in the docs read.
  - **No ego hook in the hybrid world.** `HybridCorridorWorld.step(actions)` accepts only `window_index` and `extend_chunks` (`research/exploration-corridor.mjs:307-309`). There is no pass-through of `speed_caps`, `lane_change_requests` or `physics` to the inner micro world, and window moves are scheduled or manual, not ego-following. The initial layout is 3–31 chunks, i.e. 1.2–12.4 km (`research/exploration-corridor.mjs:87-88`); longer runs need repeated eastward extensions of at most 16 chunks per command.
  - Known bias: hybrid mode is 27.9 s faster on mean travel time than full micro in the closure case (423.3 s vs 395.4 s; `docs/exploration-corridor.md:44`). Note: the doc also states the 27.9 s figure; 423.3 − 395.4 = 27.9.
- **Macro (LWR / CTM / METANET): not implemented.** Only recommended in research briefs: link-node CTM with a Tampère-class node model, triangular FD per segment fitted to VD data, ALINEA hooks (`docs/superpowers/research/2026-11-24-freeway-interchange-brief.md:176-188`; `docs/superpowers/research/2026-11-24-simulation-roadmap-survey.md:54-57`, `:102`).
- Freeway: VD-based studies (`docs/freeway-vd-study.md`, `research/freeway-vd*.mjs`), shoulder and exit demos; G12 says freeway / interchange modelling is still research only (`docs/realism-goals.md:27`).

### 1.7 Map, scenario and data assets relevant to a benchmark

- Importers: OSM (`research/site-osm.mjs`), OpenDRIVE 1.4–1.8 (lines, arcs, cubic elevation, lane offset/width, explicit links) and Lanelet2 (`research/import-opendrive.mjs:478`, `research/import-lanelet2.mjs:299`, `docs/map-import.md:15`). The OpenDRIVE importer has **no `spiral` or `paramPoly3` handling** (grep: none) and native junction connections and cross-slope need separate handling (`docs/map-import.md:15`). Any `.xodr` that uses those geometries (to be checked per CARLA town) will not import yet.
- Site snapshots under `research/fixtures/` (A05, Taichung Yingcai / Route 300, Ankeng VD with hold-out dates 2025-03-31 … 04-21, London, Oxford, Chicago).
- Field data used: AMIT-SI drone trajectories (Kaohsiung / Taoyuan; `docs/amit-motorcycle-discharge.md`), Ankeng freeway-ramp VD, SinD crosswalk, NHTSA rear impacts.
- Vehicle parameter library with per-value source and status (`library/README.md`); G7 records 76% of 785 physical fields still `unavailable` (`docs/realism-goals.md:22`).
- Scenario catalogue `docs/scenario-catalog.md`, incident coverage with 2 / 5 / 7-vehicle pileups (`docs/incident-scenario-coverage.md:3`).

### 1.8 Validation status that bounds product claims (from the repo's own ledger)

- **Field alignment:** G4 open. Ankeng merge 45–46 veh/min simulated vs 75–77 observed; speed MAE 12.14 km/h vs 5 km/h threshold; AMIT A02 misses the 15% threshold; A04-03 exit counts car 45/72, motorcycle 161/236 (`docs/realism-goals.md:19`). A05 entry-time MAE 4.9–12.1 s (`docs/engine-field-validation-results.md`, first table). Site alignment is on hold (COORDINATION.md).
- **SUMO cosim:** core zone time ≈4× SUMO, attributed to synthetic signals (`cosim/README.md`, known difference 2).
- **Crash:** crush zone coefficients are representative values (`docs/vehicle-deformation-validation.md:7`); only three NHTSA cases with Δv within threshold, equal masses (G9, `docs/realism-goals.md:24`); impulse contact cannot reproduce 93–116 ms pulses (G8); rider outcome weights uncalibrated (G6).
- **Strongest evidence:** determinism (byte-identical replay from `actions.jsonl`, JS = C++ hashes), conservation accounting, and controlled head-to-heads against SUMO (Krauss follower RMSE 0.00024–0.00033 m/s; MOBIL / LC2013 / sublane comparisons, `docs/traffic-core-algorithm-research.md:20`, `:70`, `:570-594`).

### 1.9 Ownership note

Per `COORDINATION.md`, `research/**`, `native/**`, `physics/**`, `cosim/**` are Codex-owned; `studio/**` and `scripts/**` are Claude-owned. Any port in the core (Option A's server, actions, ego plant) is Codex territory or needs a request under "Requests"; a Python shim and a benchmark front end can live outside those trees.

---


## 2. Landscape survey (primary sources only)

Method: three parallel web surveys, fetched 2026-11-24, primary sources only (official docs, arXiv, GitHub READMEs and source files). Full per-system notes with a URL on every bullet:
- `survey-carla-sumo.md` (CARLA, Leaderboard 2.0/2.1, Bench2Drive, SUMO/TraCI/libsumo/MESO, SUMO–CARLA co-sim, ScenarioRunner)
- `survey-logbased.md` (nuPlan, tuPlan Garage/PDM, interPlan, NAVSIM v1/v2, Waymax, GPUDrive, WOSAC, PufferDrive, Nocturne, TerraZero)
- `survey-rl-light.md` (highway-env, MetaDrive, ScenarioNet, SMARTS, InterSim, TrafficSim, TrafficBots, motorcycle / lane-splitting and crash-severity searches)

They are reproduced in full as Appendices A–C at the end of this file (the separate copies are also in this scratchpad directory). I re-fetched these headline numbers myself: SUMO FAQ UPS figures, GPUDrive "over a million simulation steps per second", Waymax "over 1000Hz for Step function" and "44K scenarios ... less than 2min", MetaDrive README "+1000 FPS". Speed figures are **not comparable to each other**: they count different things (agent-steps, env-steps, vehicle updates, training steps), on different hardware, with or without rendering and learning.

### 2.1 Comparison table

Abbreviations: CL = closed loop, OL = open loop, NR = non-reactive (log replay), R = reactive. "nf" = not found in the primary sources checked.

| System | Interface | Ego observation / action | Loop; background traffic | Scale and speed (exact cited) | Hardware / headless | Motorcycles, mixed traffic | Collision realism | Metrics | License |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **CARLA 0.9.x** ([docs](https://carla.readthedocs.io/en/latest/core_world/)) | Python API over TCP client/server, ports 2000/2001; ROS bridge; official Gym/gRPC: nf | Sensors: RGB, depth, semantic/instance, DVS, flow, lidar, radar, GNSS, IMU, collision/lane-invasion ([ref](https://carla.readthedocs.io/en/latest/ref_sensors/)); action `VehicleControl` throttle [0,1], steer [-1,1], brake [0,1] ([API](https://carla.readthedocs.io/en/latest/python_api/)) | CL; Traffic Manager (PID, collision/light/junction stages) ([TM](https://carla.readthedocs.io/en/latest/adv_traffic_manager/)); recorder replay | Town12/13 10×10 km² ([Town12](https://carla.readthedocs.io/en/latest/map_town12/)); real-time factor nf; agent limit nf; hybrid physics off beyond 50 m of `hero` ([TM](https://carla.readthedocs.io/en/latest/adv_traffic_manager/)) | NVIDIA 2070+, ≥8 GB VRAM recommended ([quickstart](https://carla.readthedocs.io/en/latest/start_quickstart/)); UE5 line: RTX 3070+ ≥16 GB VRAM, 32 GB RAM ([GitHub](https://github.com/carla-simulator/carla)); `-RenderOffScreen`, no-rendering mode ([rendering](https://carla.readthedocs.io/en/latest/adv_rendering_options/)) | 0.9.x: 4 motorcycle + 3 bicycle blueprints ([catalogue](https://carla.readthedocs.io/en/latest/catalogue_vehicles/)); 0.10.0 removed all but 11 vehicles ([release](https://carla.org/2024/12/19/release-0.10.0)); TM motorcycle behaviour nf | Collision sensor with `normal_impulse` ([ref](https://carla.readthedocs.io/en/latest/ref_sensors/)); failure states: only Rollover implemented ([API](https://carla.readthedocs.io/en/latest/python_api/)); deformation nf | Via Leaderboard / ScenarioRunner | Code MIT, assets CC-BY ([GitHub](https://github.com/carla-simulator/carla)) |
| **CARLA Leaderboard 2.0/2.1** ([site](https://leaderboard.carla.org/)) | Agent class `setup / sensors / run_step → VehicleControl` ([get started](https://leaderboard.carla.org/get_started_v2_0/)) | SENSORS track: ≤8 cameras, 2 lidar, 4 radar, GNSS, IMU, speedometer; MAP track adds OpenDRIVE string | CL with scenario actors and TM traffic (characterisation, not quoted) | Routes: 90 training on Town12, 20 validation on Town13, mean 8.67 / 12.39 km ([arXiv 2412.09602](https://arxiv.org/html/2412.09602v2), not official site); secret Town14 test | AWS g5.12xlarge for submissions | as CARLA | Infraction counts | DS = RC × P; 2.0: P = ∏ p^n (ped 0.50, veh 0.60, static 0.65, red 0.70, stop 0.80) ([v2.0](https://leaderboard.carla.org/evaluation_v2_0/)); 2.1: P = 1/(1+Σ c·n) ([v2.1](https://leaderboard.carla.org/evaluation_v2_1/)) | **Permanently closed**, servers shut down ([site](https://leaderboard.carla.org/)) |
| **Bench2Drive** ([arXiv 2406.03877](https://arxiv.org/abs/2406.03877)) | CARLA 0.9.15 + Leaderboard 2.0 evaluator ([GitHub](https://github.com/Thinklab-SJTU/Bench2Drive)) | 6 cameras, 64-ch lidar, 5 radars, IMU/GNSS, HD map ([html](https://arxiv.org/html/2406.03877)) | CL, 220 routes of ~150 m, one scenario each; 44 scenarios, 23 weathers, 12 towns | 2 M frames / 13,638 clips; Full set ~4 TB | ~1 GPU per 2 eval tasks ([GitHub](https://github.com/Thinklab-SJTU/Bench2Drive)) | as CARLA 0.9.15 | as CARLA | DS, Success Rate, Efficiency, Comfortness, 5 multi-ability scores; OL L2 | CC-BY-NC-ND ([GitHub](https://github.com/Thinklab-SJTU/Bench2Drive)) |
| **nuPlan** ([arXiv 2106.11810](https://arxiv.org/abs/2106.11810); [devkit](https://github.com/motional/nuplan-devkit)) | Python devkit, Hydra; `AbstractPlanner.compute_trajectory` ([code](https://github.com/motional/nuplan-devkit/blob/master/nuplan/planning/simulation/planner/abstract_planner.py)) | Tracked-object boxes, map API, route, traffic lights (lidar optional); action: ≥8 s trajectory tracked by LQR + kinematic bicycle ([competition](https://github.com/motional/nuplan-devkit/blob/master/docs/competition.md)) | OL; CL-NR (log replay); CL-R (vehicles IDM within 100 m, VRUs replayed) ([IDM cfg](https://github.com/motional/nuplan-devkit/blob/master/nuplan/planning/script/config/simulation/observation/idm_agents_observation.yaml)); 10 Hz, 15 s rollouts | 1282 h real driving, 4 cities ([arXiv 2403.04133](https://arxiv.org/html/2403.04133v1)); sim speed nf; "number of simulated agents had to be limited to maintain acceptable simulation runtime" (same) | Challenge sim container 0 GPU, 2 vCPU, 28 GB; 1 s per iteration budget ([competition](https://github.com/motional/nuplan-devkit/blob/master/docs/competition.md)); headless statement nf | No motorcycle class (`TrackedObjectType`) ([code](https://github.com/motional/nuplan-devkit/blob/master/nuplan/common/actor_state/tracked_objects_types.py)) | "ego's bounding box intersecting another agent's bounding box"; collision "energy" reported, not scored ([metrics](https://nuplan-devkit.readthedocs.io/en/latest/metrics_description.html)) | CLS = ∏(collision, drivable, progress) × (5 TTC + 5 progress + 5 direction + 4 speed + 2 comfort)/21 ([aggregation](https://nuplan-devkit.readthedocs.io/en/latest/nuplan_metrics_aggeregation.html)) | Code Apache-2.0; data CC BY-NC-SA 4.0 + terms ([LICENSE](https://motional-nuplan.s3-ap-northeast-1.amazonaws.com/LICENSE)) |
| **NAVSIM v1/v2** ([arXiv 2406.15349](https://arxiv.org/html/2406.15349); [GitHub](https://github.com/autonomousvision/navsim)) | Python; agent `get_sensor_config / compute_trajectory` ([agents](https://github.com/autonomousvision/navsim/blob/main/docs/agents.md)) | 8 cameras, merged lidar, ego state, driving command; output BEV pose trajectory, scored 4 s at 10 Hz | v1 NR pseudo-sim; v2 two-stage pseudo-CL with log-replay / const-vel / IDM agents, VRUs replayed ([traffic agents](https://github.com/autonomousvision/navsim/blob/main/docs/traffic_agents.md)) | OpenScene (nuPlan at 2 Hz); navtrain 103k, navtest 12k samples; leaderboard eval "approximately 2 hours" ([GitHub](https://github.com/autonomousvision/navsim)) | nf | Inherits nuPlan classes | 2-D polygon intersection ([scorer](https://github.com/autonomousvision/navsim/blob/main/navsim/planning/simulation/planner/pdm_planner/scoring/pdm_scorer.py)) | PDMS = NC × DAC × (5 EP + 5 TTC + 2 C)/12; EPDMS adds DDC, TLC, LK, HC, EC ([metrics](https://github.com/autonomousvision/navsim/blob/main/docs/metrics.md)) | Apache-2.0; data inherits nuPlan |
| **Waymax** ([arXiv 2310.08710](https://arxiv.org/html/2310.08710); [GitHub](https://github.com/waymo-research/waymax)) | JAX, functional `reset/step(state, action)`, XLA on CPU/GPU/TPU | Full state in agent frame; actions delta (Δx, Δy, Δθ) or bicycle (a, κ) | CL; log replay, IDM along logged path, learned agents | WOMD (paper: >250 h, >100k snippets of 9 s, ≤128 objects); V100 batch-1 Step 0.75 ms, "over 1000Hz for Step function"; 44K scenarios on 8×V100 "less than 2min" | Accelerator-oriented; headless statement nf | WOMD types vehicle / pedestrian / cyclist / other, no motorcycle ([proto](https://github.com/waymo-research/waymo-open-dataset/blob/master/src/waymo_open_dataset/protos/scenario.proto)) | Binary 2-D box overlap | Overlap, offroad, log divergence, kinematic infeasibility, progress, off-route, wrong-way | Code: Waymax non-commercial licence ([LICENSE](https://github.com/waymo-research/waymax/blob/main/LICENSE)); WOMD non-commercial |
| **GPUDrive** ([arXiv 2408.01584](https://arxiv.org/abs/2408.01584); [GitHub](https://github.com/Emerge-Lab/gpudrive)) | C++/CUDA on Madrona, Gymnasium-style Torch/JAX envs | Ego state, partner obs, road points, optional lidar; discrete 13 steer × 7 accel by default ([env README](https://github.com/Emerge-Lab/gpudrive/blob/main/gpudrive/env/README.md)) | CL multi-agent from WOMD initial states; behaviour of non-controlled agents nf | "over a million simulation steps per second"; peak 2.3 M agent-steps/s, GPU nf; ~200k controlled-agent steps/s; `kMaxAgentCount = 64`, `episodeLen = 91` ([consts](https://github.com/Emerge-Lab/gpudrive/blob/main/src/consts.hpp)) | CUDA 12.2–12.4, NVIDIA container toolkit ([GitHub](https://github.com/Emerge-Lab/gpudrive)) | `remove_non_vehicles: True` default ([config](https://github.com/Emerge-Lab/gpudrive/blob/main/gpudrive/env/config.py)) | Convex-shape check; `collision_behavior: "remove"` default | Goal reach, collision, offroad | MIT; data WOMD non-commercial |
| **PufferDrive 2.0** ([post](https://emerge-lab.github.io/PufferDrive/pufferdrive-2.0.html)) | C core + PufferLib Python | Kinematic bicycle or jerk model; vehicles or all classes | CL, WOMD scenarios; "reach goals indefinitely on large CARLA maps" | "300,000 steps per second on a single GPU" (RTX 4080); `num_agents` default 32, max 64, episodes 91 steps ([docs](https://emerge-lab.github.io/PufferDrive/simulator.html)) | Whether the sim step runs on CPU or GPU: nf | Can control vehicles only or vehicles + cyclists + pedestrians; no motorcycle class nf | nf; a CoRL 2026 paper on it scores Δv with a closed-form momentum formula ([arXiv 2606.19370](https://arxiv.org/abs/2606.19370), per survey; formula is in the paper body, not re-verified by me) | nf | MIT |
| **WOSAC** ([arXiv 2305.12032](https://arxiv.org/html/2305.12032)) | Submission format (sim agents) | 1.1 s history → 32 rollouts × 8 s, ≤128 agents | CL autoregressive, learned agents | WOMD test | — | vehicles / cyclists / pedestrians | Capsule collision (2025) ([challenge](https://waymo.com/open/challenges/2025/sim-agents/)) | Likelihood meta-metric; 2025 weights collision 0.25, offroad 0.25, TTC 0.1 ([config](https://github.com/waymo-research/waymo-open-dataset/blob/master/src/waymo_open_dataset/wdl_limited/sim_agents_metrics/challenge_2025_sim_agents_config.textproto)) | Non-commercial (`wdl_limited`) |
| **highway-env** ([GitHub](https://github.com/Farama-Foundation/HighwayEnv)) | Gymnasium | Kinematics / OccupancyGrid / Grayscale / TTC / Lidar obs; Continuous, Discrete, DiscreteMetaAction (lane left/right, faster/slower) ([obs](https://highway-env.farama.org/observations/), [actions](https://highway-env.farama.org/actions/)) | CL; IDM + MOBIL reactive ([behaviour](https://highway-env.farama.org/dynamics/vehicle/behavior/)) | highway-v0: 4 lanes, 50 vehicles, 40 s; `highway-fast-v0` "x15 speedup"; absolute speed nf ([highway](https://highway-env.farama.org/environments/highway/)) | CPU; headless statement nf | No motorcycle code (repo search) | Binary polygon overlap, `crashed` flag ([objects.py](https://github.com/Farama-Foundation/HighwayEnv/blob/main/highway_env/vehicle/objects.py)) | Rewards (collision −1, speed) | MIT |
| **MetaDrive** ([arXiv 2109.12674](https://arxiv.org/abs/2109.12674); [GitHub](https://github.com/metadriverse/metadrive)) | Gymnasium; Panda3D + Bullet | Lidar-state (default), image, top-down obs; continuous [-1,1] or discrete | CL; IDM reactive on procedural maps; replay or IDM on real maps | Paper "up to 300 FPS on a standard PC"; README "up to +1000 FPS on a standard PC"; docs "up to 1,500 FPS"; hardware nf | Offscreen rendering, `use_render=False` ([obs docs](https://metadrive-simulator.readthedocs.io/en/latest/obs.html)) | Cyclist participant only ([cyclist.py](https://github.com/metadriverse/metadrive/blob/main/metadrive/component/traffic_participants/cyclist.py)) | Bullet contacts; binary crash termination flags ([env](https://github.com/metadriverse/metadrive/blob/main/metadrive/envs/metadrive_env.py)) | Crash penalties and costs in the env config; benchmark metric set nf | Apache-2.0 |
| **ScenarioNet** ([arXiv 2306.12241](https://arxiv.org/abs/2306.12241)) | Via MetaDrive | as MetaDrive | ReplayPolicy or IDMPolicy (CL) | ~50k nuPlan + 50k PG scenarios; render 11→300 FPS at 1920×1080; physics-only speed nf | as MetaDrive | No motorcycle (paper grep) | Reward penalty (2 for human / vehicle, 0.5 for object) | nf beyond the reward | Apache-2.0 |
| **SMARTS** ([arXiv 2010.09776](https://arxiv.org/abs/2010.09776); [GitHub](https://github.com/huawei-noah/SMARTS)) | Gym API; Bullet + vehicle dynamics | Object list, BEV occupancy, RGB, ego state; controllers throttle-brake-steer, trajectory, lane-following | CL; SUMO background, "bubbles" hand vehicles to Social Agent Zoo | Speed nf | Paper lists "Headless mode" | `motorcycle` VehicleConfig 2.5 × 1 m ([vehicle_state.py](https://github.com/huawei-noah/SMARTS/blob/master/smarts/core/vehicle_state.py)); SUMO `--lateral-resolution` commented out ("causes lane change crashes as of SUMO 1.6.0") ([sumo_traffic_simulation.py](https://github.com/huawei-noah/SMARTS/blob/master/smarts/core/sumo_traffic_simulation.py)) | Binary collision rate | Collision rate, completion, behaviour distribution | MIT; last push 2025-01-31 |
| **SUMO + TraCI / libsumo** ([GitHub](https://github.com/eclipse-sumo/sumo); [TraCI](https://sumo.dlr.de/docs/TraCI/index.html)) | TraCI TCP (Python, C++, Java, .NET, Matlab); libsumo in-process | Subscriptions; ego via `setSpeed`, `setAcceleration`, `changeLane`, `changeSublane`, `moveToXY` ([change state](https://sumo.dlr.de/docs/TraCI/Change_Vehicle_State.html)) | CL, model-driven traffic (Krauss, SL2015 etc.) | FAQ: ~700k / 240k / 80k vehicle updates/s (single lane / four-lane / grid); "3.8 million vehicles can be simulated in 24h wall-clock time" ([FAQ](https://sumo.dlr.de/docs/FAQ.html)); TraCI Bologna: 8 s without TraCI vs 28–90 s with it ([TraCI](https://sumo.dlr.de/docs/TraCI/index.html)); MESO "up to 100 times faster" ([MESO](https://sumo.dlr.de/docs/Simulation/Meso.html)) | CPU, command-line `sumo` ([sumo](https://sumo.dlr.de/docs/sumo.html)) | Sublane model: two-wheelers side by side, virtual lanes ([sublane](https://sumo.dlr.de/docs/Simulation/SublaneModel.html)); no lane-filtering model documented; MESO does not support sublane | Gap < minGap counts; default action teleport ([safety](https://sumo.dlr.de/docs/Simulation/Safety.html)); SSM device for TTC etc. | Detector outputs, tripinfo, SSM | EPL-2.0 |
| **SUMO–CARLA co-sim** ([docs](https://carla.readthedocs.io/en/latest/adv_sumo/)) | `run_synchronization.py`, step 0.05 s default | CARLA ego, SUMO-managed background | CL | — | as CARLA + SUMO | as both | as CARLA | — | 0.10.0: SUMO co-sim disabled/untested ([release](https://carla.org/2024/12/19/release-0.10.0)) |
| **InterSim** ([arXiv 2210.14413](https://arxiv.org/abs/2210.14413); [GitHub](https://github.com/Tsinghua-MARS-Lab/InterSim)) | Pure Python, gym 0.18.3 | Ego plan → reactive env agents | CL learned relation-based reactions; 2 Hz, 8 s | WOMD interactive val 42,318 scenarios; speed nf | Batch mode without visualisation | nf | Collision rate split front / side / rear | Collision, progress | MIT |
| **TrafficSim** ([arXiv 2101.06557](https://arxiv.org/abs/2101.06557)) | Research model, public code nf | — | Learned joint actor policy | ATG4D 6,500 × 25 s | — | nf | Box IoU threshold | Scenario collision rate | — |
| **TrafficBots** ([arXiv 2303.04116](https://arxiv.org/abs/2303.04116)) | Research code | — | Learned multi-agent world model | WOMD; "6 NVIDIA RTX 2080Ti ... at least 5 days" ([GitHub](https://github.com/zhejz/TrafficBots)) | GPU | nf | nf | — | CC BY-NC 4.0 |
| **Junction (this repo)** | JS in-process (`CorridorWorld.step`, `stepWithTrafficPolicy`), JSONL CLI with `--actions`, local HTTP `/api/command`; Python/Gym: none | Ground-truth object list + route context + signals + weather; mounted lidar/radar; no camera. Actions today: speed cap, lane-change zone, full-pose takeover via `physics.moving`; accel/steer spec only (§1.1) | CL synchronous; rule traffic with Taiwanese controls; log replay via `ReplayWorld`; SUMO/libsumo co-sim | Measured: 912 vehicles, 12,000 steps in 7.27 s, p50 0.60 ms/step, i7-12700K (`docs/shared-core.md:78-84`) ≈165× real time [derived]; longest measured corridor 6.8 km / 24 min; native speed nf | CPU only, no GPU, headless by default | Motorcycles first-class: same-lane filtering, lateral offset, two-stage turn boxes, side-by-side riding vs AMIT-SI drone data | Rigid-body impulses, Campbell crush, per-vehicle Δv, faults, rollover, rider ejection; wrecks occupy lanes and drive recovery | PET, safety-brake, conservation, Δv/crush ledger, signal compliance; `junction-result-v1` with CI | No LICENSE file; README.md:12 says source release planned for non-commercial academic use, formal licence undecided |

### 2.2 Cross-cutting facts from the survey

- **Collision is a geometric event everywhere surveyed.** nuPlan (box intersection), NAVSIM (polygon intersects), Waymax (binary box overlap), GPUDrive (convex check, agent removed by default), highway-env (polygon overlap, `crashed`), MetaDrive (termination flag), SUMO (gap < minGap, teleport by default), CARLA (collision event with `normal_impulse`, no documented deformation). The only open severity scoring found is a closed-form Δv in one CoRL 2026 paper built on PufferDrive ([arXiv 2606.19370](https://arxiv.org/abs/2606.19370); body not re-verified). Waymo's collision-avoidance testing uses an impulse-momentum model with p(MAIS3+) thresholds, but in proprietary simulation ([arXiv 2212.08148](https://arxiv.org/pdf/2212.08148)). No surveyed benchmark simulates what a crash does to the rest of traffic.
- **Motorcycles.** No log benchmark has a motorcycle class (nuPlan, WOMD). Waymo's labelling spec puts motorcycles under vehicle ([spec](https://github.com/waymo-research/waymo-open-dataset/blob/master/docs/labeling_specifications.md); written for the Perception dataset, its use for WOMD is an inference). SMARTS has a motorcycle type but SUMO sublane is off by default. SUMO sublane is the only documented model of two-wheelers sharing a lane; no lane-filtering model and no AV benchmark with lane-splitting was found (about four searches; absence is not proof).
- **Long horizon.** Longest documented evaluation routes are CARLA Leaderboard 2.0 (mean 8.67 / 12.39 km, from a paper). nuPlan rollouts are 15 s, NAVSIM 4 s, WOSAC 8 s, GPUDrive episodes 91 steps, highway-env 40 s by default, Bench2Drive routes ~150 m. PufferDrive claims indefinite goal reaching on CARLA maps. No CARLA-free long-distance freeway benchmark was found.
- **Throughput.** The fastest claims are GPU-batched (GPUDrive > 1 M steps/s, PufferDrive 300k training steps/s). CPU options: SUMO (80k–700k vehicle updates/s, no ego physics), MetaDrive (300–1,500 FPS by source). nuPlan publishes no speed and notes runtime-limited agent counts.
- **Licences.** Real-log data (nuPlan, WOMD) and Waymax code are non-commercial; Bench2Drive is CC-BY-NC-ND. CARLA, SUMO, highway-env, MetaDrive, SMARTS, GPUDrive, PufferDrive and nuplan-devkit code are permissive or EPL.
- **Status.** CARLA Leaderboard is permanently closed. CARLA 0.10.0 (UE5) dropped SUMO co-sim, OpenDRIVE import, large maps and most vehicles, so a CARLA bridge should target the 0.9.x (UE4) line; the status of these features in later UE5 releases was not checked (the survey found conflicting UE5 catalogue material).

---

## 3. Differentiation: what we can claim, and the experiment that would prove each claim

### 3.1 Positioning in one sentence

Junction should not compete with CARLA on sensors or with nuPlan/Waymax on real-log breadth. Its credible niche is a **CPU-only, headless, deterministic, object-level closed-loop benchmark** for dense mixed traffic (Taiwanese motorcycles first), with **crash severity and post-crash traffic consequences** and **long corridors via micro↔meso coupling**. It sits in the same class as nuPlan / Waymax / highway-env (object-level planners), and it adds things none of them model.

### 3.2 Claims, current evidence, and the proving experiment

(A single port for tactical and control-level policies with a takeover-logging shield is a build item, not a competitor claim; it is part of Option A.)

Status labels: **provable today** (the repo can already run the experiment), **needs measurement** (the capability exists, the numbers do not), **needs model work first** (the repo's own ledger records the gap).

Same-machine rule for every speed comparison: run all baselines on one host, with the same simulated duration, step (0.1 s), traffic density and outputs off. Report p50/p95 ms per step, real-time factor (RTF) and RSS, with 5 repeats and 95% CI through `studio/lab`. Never rank against a competitor's published steps/s.

| # | Claim | Competitor baseline that falls short (cited §2) | Current repo evidence / gap | Status |
| --- | --- | --- | --- | --- |
| C1 | Motorcycles are first-class reactive agents: same-lane filtering, lateral offset, two-stage turn boxes, side-by-side discharge | nuPlan and WOMD have no motorcycle class; nuPlan / NAVSIM VRUs are replayed, not reactive; SMARTS sublane off; SUMO sublane exists but no filtering model | Filtering, waiting areas and parallel-rider observers exist; AMIT-SI comparisons exist (`docs/amit-motorcycle-discharge.md`, `docs/motorcycle-filtering.md`); G4 records field misses on exit counts (motorcycles 161/236 at A04-03) | Needs measurement, partly model work (G4) |
| C2 | Collisions have severity (Δv, crush, energy, faults, rider outcome), not just a flag | All surveyed: binary or ternary overlap; only one open Δv metric (closed-form, PufferDrive paper) | Campbell crush, per-vehicle Δv, impact ledger (`physics/impact-ledger.js`); only 3 NHTSA cases, equal mass (G9); crush coefficients representative; rider weights uncalibrated (G6); 76% library fields unavailable (G7) | Needs model work first (G8, G9) for validated numbers; the plumbing is provable today |
| C3 | A crash changes traffic afterwards: wrecks occupy lanes, queues form, secondary collisions, recovery and towing | GPUDrive removes collided agents; SUMO teleports by default; nuPlan / NAVSIM end in a score; CARLA has no recovery model | Pileups 2/5/7, disabled-vehicle feed, recovery / tow / winch, emergency passage, all deterministic (`docs/incident-response-and-freeway.md`, `docs/incident-scenario-coverage.md:3`); recovery-time field validation missing (G10) | Provable today (mechanism); calibration needs G10 |
| C4 | Long corridors headless, at high RTF, with micro window around the ego and meso elsewhere | Longest routes: Leaderboard mean 8.67 / 12.39 km (paper); nuPlan 15 s; NAVSIM 4 s; GPUDrive 91 steps; highway-env 40 s | 912 vehicles at ≈165× real time [derived] without ego or physics; hybrid micro↔meso with ±1,000,000-chunk index, ≤256 loaded; measured only to 6.8 km / 24 min; hybrid travel-time bias −27.9 s (−6.6%) vs full micro in the closure case; no CTM | Needs measurement (length, ego in loop); macro needs model work |
| C5 | Bit-exact reproducibility: any run can be replayed from `actions.jsonl`, and JS and C++ produce the same hashes | CARLA deterministic only in synchronous TM mode with seed; nuPlan / Waymax determinism not claimed in the sources read | Byte-identical offline reruns in cosim and demos; JS = C++ JSONL hashes (`cosim/README.md`; `docs/engine-field-validation-results.md`) | **Provable today**, the best-evidenced asset |
| C6 | Field-calibrated against Taiwanese drone and VD data, with held-out dates | nuPlan / WOMD are real logs, but their reactive agents are IDM; calibration against local mixed traffic nf | Ankeng VD hold-out fixtures exist; AMIT-SI Ridge speed model beats constant-speed on held-out clips (`docs/amit-learned-speed.md`); G4 thresholds not met (Ankeng 45–46 vs 75–77 veh/min; speed MAE 12.14 vs 5 km/h) | Needs model work first; do **not** market until G4 passes |
| C7 | Ultra-lightweight: CPU only, no GPU, no game engine, ~75–195 MiB RSS | CARLA: dedicated GPU, 8–16 GB VRAM; GPUDrive: CUDA 12.2–12.4; Waymax: accelerator-oriented | RSS figures in `docs/shared-core.md:80-84` | Provable today (footprint); speed vs baselines needs measurement |
| C8 | Vehicle parameters come from a sourced catalogue (each value with source and status), sized for the local fleet, not one generic car | CARLA tunable physics per blueprint, sources nf; highway-env fixed 5.0 × 2.0 m; GPUDrive shrinks boxes by `vehicleLengthScale = 0.7`; SUMO defaults car 5.0 × 1.8 m, motorcycle 2.2 × 0.9 m ([defaults](https://sumo.dlr.de/docs/Vehicle_Type_Parameter_Defaults.html)) | `library/` with per-value `source` / `status` (`library/README.md`); core footprints car 4.5 × 1.85 m, motorcycle 1.9 × 0.7 m vs SUMO defaults (`cosim/README.md` step 4); 76% of 785 physical fields `unavailable` (G7) | Provable today for provenance; for effect on results it needs measurement (E5) |

### 3.3 Experiments that would prove the top claims

**E1 (C1). Motorcycles change the ranking, and our motorcycles are closer to real ones.**
- *Scenarios:* (a) signalised arterial with 35–60% motorcycle share, filtering enabled (A04 / A05 geometry, `research/corridor-mixed-junction.mjs`, `research/corridor-filtering-experiment.mjs`); (b) two-stage-turn waiting-area junction; (c) narrow two-way road with roadside stops.
- *Arms:*
  1. Junction full (motorcycles filter).
  2. Junction "nuPlan-style", where motorcycles become cars of matched demand, or are replayed open-loop with no reaction. This is what nuPlan / WOMD-based benchmarks can represent.
  3. SUMO SL2015 sublane on the same netconvert network through the existing bridge (`cosim/`).
- *Policies:* at least six to eight reproducible planners (with four, Kendall τ moves in steps of 1/3 and is too coarse), for example: an IDM lane-follower, a PDM-Closed re-implementation (15 IDM proposals, nuPlan-like scoring; algorithm described in [arXiv 2306.07962](https://arxiv.org/html/2306.07962v2)), a MOBIL-based lane changer, and one RL policy trained in highway-env, plus parameter variants (aggressive / conservative IDM, PDM with 1 vs 3 lateral offsets).
- *Measure:*
  - Policy ranking under each arm (Kendall τ between arms).
  - Ego–two-wheeler minimum lateral clearance, PET distribution, collisions with two-wheelers.
  - Realism gate: on a **held-out** AMIT-SI clip, the Wasserstein distance between simulated and observed motorcycle lateral position and the side-by-side share at the stop line. Compare Junction with SUMO SL2015 under the same demand.
- *Win:*
  - Proposed threshold (to fix before running): at least one planner pair whose score difference changes sign between arm 1 and arm 2 with 95% CIs across ≥20 seeds excluding zero in both arms, and Kendall τ between arms below 0.6 with a bootstrap CI excluding 1. Either means a motorcycle-free benchmark mis-ranks planners.
  - Junction's held-out distribution distance is smaller than SUMO SL2015's with non-overlapping 95% CIs.
  - If Junction does not beat SUMO on the held-out clip, the claim drops to "motorcycles are present", which is still more than nuPlan / Waymax / GPUDrive offer.

**E2 (C2 + C3). Severity and consequences separate policies that binary collision metrics call equal.**
- *Scenarios:* rear-end and side-impact families (`research/corridor-pileup-response.mjs` with 2/5/7 vehicles, `research/corridor-moving-crash-demo.mjs`, `research/corridor-motorcycle-impact.mjs`, late obstacle), each with a seeded sweep over closing speed and mass ratio, including car–truck and car–motorcycle.
- *Validation half (needs G9):* reproduce published crash tests with Δv and residual crush tolerances fixed **before** running, on at least 10 cases including unequal mass. Baselines:
  1. Binary overlap (nuPlan / Waymax / GPUDrive style), which gives no Δv at all.
  2. The closed-form momentum Δv with e = 0.1 used in arXiv 2606.19370 (formula taken from the survey's reading of the paper body, not re-verified).
- *Benchmark half:*
  - Take policy pairs with statistically equal nuPlan-style collision rates.
  - Report Δv-weighted severity, injury-risk proxy (only after G6 / G9 calibration; until then label it "uncalibrated"), secondary-collision count, upstream delay (vehicle-hours) and time to reopen.
- *Win:*
  - Δv error within the preset tolerance on the held-out crash-test set, and smaller than the closed-form baseline's error.
  - At least one policy pair that ties on collision rate but differs significantly on severity or post-crash delay.

**E3 (C4 + C5 + C7). Long distance per CPU-hour, without losing accuracy or determinism.**
- *Prerequisite build (M):* an ego pass-through in `HybridCorridorWorld` (forward `speed_caps` / `lane_change_requests` / `physics` to the micro world, keep the ego inside micro across window moves, and have the window follow the ego automatically with scheduled extensions). None of this exists today (§1.6).
- *Scenario:* a procedural exploration corridor of 100 km (250 chunks, within the 256-loaded limit), plus a 10 km dense urban corridor. The ego drives the full length with the micro window following it; demand matches Ankeng-like freeway flow and an arterial mix. Simulated duration ≥ 2 h.
- *Arms:*
  1. Junction hybrid.
  2. Junction full-micro on the 10 km case (accuracy reference).
  3. SUMO micro, and SUMO MESO, on the same netconvert network with the ego driven by TraCI `setAcceleration` / `changeLane`, and with libsumo.
  4. MetaDrive and highway-env with the closest equivalent long road. Their episode lengths are configurable, so this tests how cost scales with length.
  5. CARLA 0.9.15 synchronous, no-rendering mode, Town12/13 route of the same length, TM background at matched density.
- *Measure:* RTF with the ego in the loop, p95 step time, RSS, CPU-only versus GPU needed, hybrid-vs-micro error (ego travel time, queue length, flow at detectors), and a hash of the full JSONL across 3 reruns and across JS/C++.
- *Win:* fixed beforehand, for example:
  - Junction hybrid RTF ≥ 50× on one CPU core with the ego in the loop.
  - Hybrid error ≤ 5% on ego travel time and ≤ 10% on detector flow against full micro. The current −6.6% closure-case bias already fails the first, so the meso calibration has to improve.
  - Byte-identical reruns.
  - Higher RTF than CARLA no-render and MetaDrive at equal length. SUMO MESO will very likely be faster ([MESO "up to 100 times faster"](https://sumo.dlr.de/docs/Simulation/Meso.html)); the claim against SUMO is "comparable cost with an AV ego, motorcycles and crash physics in the loop", not raw speed.

**E5 (C8). Does the sourced, local fleet change outcomes?**
- *Scenarios:* E1 arterial and E2 rear-end families.
- *Arms:* (1) Junction library variants and Taiwanese composition (`library/data/composition.js`); (2) the same runs with SUMO default dimensions and a single generic car / motorcycle; (3) a CARLA-like single tuned sedan for all cars.
- *Measure:* saturation flow and motorcycle side-by-side share against the held-out AMIT-SI clip; Δv and crush spread across mass ratios; planner score differences.
- *Win (proposed):* arm 1 is closer to the held-out field data than arms 2 and 3 with non-overlapping CIs, and at least one planner score changes beyond its CI. If not, the catalogue is a provenance feature only, not a realism claim. Fields still `unavailable` (G7) must be listed in the result record.

**E6 (C6). Field calibration that holds on unseen days and sites.**
- *Data:* Ankeng VD calibration dates and the hold-out dates already in `research/fixtures/ankeng-vd-holdout-2025*`; AMIT-SI clips split by site (calibrate on A03, test on A04 / A05).
- *Arms:* Junction calibrated on the calibration split; SUMO (Krauss + SL2015) calibrated on the same split with the same optimiser budget; uncalibrated defaults of both.
- *Measure:* per-minute flow, speed MAE, motorcycle discharge, exit counts per class on the hold-out split, using the G4 thresholds (speed MAE ≤ 5 km/h; the 15% site threshold used for AMIT).
- *Win:* Junction meets the G4 thresholds on hold-out data and beats calibrated SUMO with non-overlapping CIs. Today Junction fails G4 (Ankeng 45–46 vs 75–77 veh/min; speed MAE 12.14 km/h), so this claim is not marketable until this experiment passes.

**E4 (C5). Reproducibility audit (cheap, do first).** Run every benchmark scenario 3× and with JS / C++, hash the full JSONL, publish the hashes in `junction-result-v1`. Run the same audit on CARLA (synchronous, fixed seed) and SUMO for the matched scenarios, and report which ones reproduce bit-exactly.

### 3.4 Where competitors are clearly stronger (state this in the product material)

- **Sensors and perception:** CARLA renders cameras, lidar and radar for end-to-end driving; Bench2Drive and Leaderboard evaluate sensor-to-control stacks; NAVSIM v2 synthesises views with 3D Gaussian Splatting. Junction has ray-cast lidar/radar and no camera.
- **Real-log breadth and realism of initial states:** nuPlan 1282 h in 4 cities, WOMD >100k scenarios; Junction's real data is a few Taiwanese sites, and G4 alignment is not met.
- **Community and comparability:** nuPlan / NAVSIM / WOSAC metrics and leaderboards are the reference for planning papers; any Junction score is new and unproven.
- **GPU-batched training throughput:** GPUDrive (>1 M steps/s), PufferDrive (300k training steps/s), Waymax (44K scenarios in under 2 min on 8×V100). Junction has no batched mode and no native throughput measurement.
- **Learned reactive agents:** WOSAC, InterSim, TrafficBots, TrafficSim; Junction's agents are rule-based, with one learned speed model.
- **Large networks and meso/macro maturity:** SUMO (80k–700k vehicle updates/s, MESO, mature tooling). Junction has a FIFO meso and no CTM.
- **Python ecosystem:** Gymnasium environments (highway-env, MetaDrive, GPUDrive); Junction is Node-only today.
- **Scenario standards:** CARLA ScenarioRunner supports OpenSCENARIO 1.0 (partially); Junction has its own manifest format.

---

## 4. Design options for the evaluation port and benchmark

All options keep the existing synchronous step semantics: the observation at tick k, actions for k→k+1, `applied_actions` and events returned, every input logged to `actions.jsonl`, and byte-identical offline replay. Ownership: the core-side work (ego plant, contact arbiter, `controlled_agent_ids`) is in Codex-owned `research/`, `physics/` and `cosim/` (`COORDINATION.md`), so it goes through the "Requests" section or a change of ownership. A new top-level `port/` (Python package plus Node server entry) and the Studio benchmark tab can be built without touching Codex trees, except to import from them.

### Option A: Minimal headless step/reset port + scenario suite + metrics (testing first)

*What is built*
1. **Wire protocol `junction-av-v1`.** Newline-delimited JSON over stdin/stdout, with an optional TCP or Unix socket using the same messages: `hello` (versions, capabilities), `reset {scenario_id, seed, ego_id, action_level}` → `observation`, `step {tick, action}` → `{observation, reward_terms, events, applied_actions, shield, done, end_reason}`, `close`. The HTTP server stays for Studio. A stdio pipe avoids the 64 / 256 KiB HTTP command limits and the revision handshake.
2. **Action levels**, each with its own size:
   - **L0 tactical (S).** `{target_speed_mps, lane_change_zone_id?}` mapped to the existing `speed_caps` / `lane_change_requests` / `stepWithTrafficPolicy` (`research/corridor-world.mjs:2212-2270`). Comparable to highway-env DiscreteMetaAction. `stepWithTrafficPolicy` requires a synchronous-v1 package, so rule-demand demo packages must first be converted to synchronous form (arrivals supplied per step, as `research/corridor-ego-braking-demo.mjs` already does). The core still enforces following, so the ego **cannot crash**. That makes L0 useful for efficiency and rule-compliance testing only.
   - **L1 control (M–L).**
     - `{ax, steer}` or `{throttle, brake, steer}` drive a `physics/vehicle.js` `VehicleBody` ego.
     - Each step the ego pose goes to the core as `physics.moving[]`.
     - A **contact arbiter** in the same step detects ego–agent overlap from the physics side and takes over the struck agent(s) into `PhysicsWorld`, because the core rejects a pose that overlaps a core-controlled agent (`docs/disabled-vehicle-feed.md:25`). The pattern already exists in `research/corridor-pileup-demo.mjs`.
     - Needs a "takeover from spawn" path: today the first takeover requires that the agent already exists in the previous observation.
     - Comparable to CARLA `VehicleControl`, Waymax bicycle and GPUDrive.
   - **L2 trajectory (M, after L1).** An ≥4–8 s pose trajectory tracked by an LQR / pure-pursuit controller onto L1, so nuPlan / NAVSIM planners plug in unchanged.
   - **Implement `controlled_agent_ids` from `docs/scenario-step-v0.md:221-235` (L)** only if multi-agent external control is needed. L1 covers the single-ego case.
3. **Ego-centric observation.**
   - Ground-truth object list within radius R, transformed to the ego frame, with type including `motorcycle`, dims, velocity, lane-change state, physics state and damage.
   - Route lanes and remaining distance, next movement and signal, speed limit, lane geometry polyline samples, weather and grip.
   - Optional mounted lidar / radar (`closed_loop.range_sensors` with `mount.agent_id`).
   - Optional occlusion mask from `driver-visibility`.
   - Fixed-size tensor views (Kinematics-like V×F, occupancy grid) are produced in the Python shim, not the core.
4. **Python package `junction_gym`.** A Gymnasium `Env` that spawns `node port/server.mjs`. It sets `JUNCTION_NATIVE_CORE` when present, and keeps `observation_space` / `action_space` per action level.
5. **Scenario suite v0 (about 30 scenarios, all from existing demos).**
   - Mixed arterial with filtering, two-stage turn box, unsignalised Taiwanese junction and signal outage.
   - Narrow road with roadside stops, emergency vehicle passage, pedestrian red-crossing, rail crossing.
   - Fog / rain grip, freeway shoulder / exit and merge zipper, pileup 2/5/7 with recovery.
   - Exploration corridor 10 km and 100 km.
   - Each with fixed seeds, splits (dev / test), and the test-split seeds kept private if a leaderboard is wanted.
6. **Metrics.**
   - (a) A **nuPlan-compatible composite** (no at-fault collision, drivable area, progress, TTC, speed limit, comfort with nuPlan thresholds), so scores are recognisable.
   - (b) **Junction-specific:** two-wheeler clearance and PET, Δv / crush severity with "uncalibrated" flags until G9, post-crash delay and secondary collisions, rule compliance for Taiwanese controls, km per intervention (shield takeovers) for long runs.
   - (c) Determinism hash.
   - Output is `junction-result-v1` through `studio/lab`, with CIs.
7. **Reference planners:** IDM follower, PDM-Closed-like, MOBIL lane changer, constant-velocity. These anchor the score range.

*Size:* L0-only slice **S** (on the order of one to two weeks including converting about 10 scenarios to synchronous form; a single-scenario prototype is a few days); A with L1 + contact arbiter + suite + metrics **L**; L2 adds **M**.
*Enables:* testing and evaluation of tactical and control-level planners, headless, long runs, determinism.
*Proves:* C1 (E1), C3 (E2 benchmark half), C4 / C5 / C7 (E3 after the hybrid ego pass-through, E4), C8 (E5). C2's validated numbers still need G9; C6 needs G4 and E6.

### Option B: A + bridges so one policy runs in Junction and elsewhere

*What is built (choose sub-bridges by need)*
- **B1, SUMO ego bridge (M).** The same `junction-av-v1` messages served by a SUMO backend through the existing Node TraCI client (`cosim/traci.mjs`), with the ego through `setAcceleration` / `changeLane` / `moveToXY`. This is the cheapest bridge, since the network import, lane maps and two-way exchange already exist (`cosim/README.md`). It is also the main baseline for E1 and E3.
- **B2, CARLA bridge (L–XL).** Two modes:
  - Junction as CARLA's traffic provider: the same pattern as `run_synchronization.py` for SUMO ([CARLA SUMO co-sim](https://carla.readthedocs.io/en/latest/adv_sumo/)). Junction agents become CARLA actors set by pose each tick, and the CARLA ego goes back to Junction as `physics.moving`. This lets sensor-based agents (Leaderboard `run_step`) face Junction's motorcycles.
  - A Leaderboard-agent adapter: a `junction-av-v1` client that wraps an existing Leaderboard agent.
  - Prerequisites:
    - OpenDRIVE importer support for `spiral` and `paramPoly3` geometries and native junction connections (`docs/map-import.md:15`; grep shows neither geometry handled).
    - Targeting CARLA 0.9.15 (UE4), because 0.10.0 dropped co-sim and OpenDRIVE import ([release](https://carla.org/2024/12/19/release-0.10.0)); later UE5 releases not checked.
    - A GPU host for CARLA.
- **B3, log-scenario import (L).** Converters from nuPlan DB / WOMD scenarios to Junction manifests, through `ReplayWorld` for the initial state and Junction reactive agents afterwards, so the same planner is scored on nuPlan-like scenes in both systems. Licence: both datasets are non-commercial (§2), so this is research-only.

*Size:* B1 **M**; B2 **L–XL**; B3 **L**. Each is on top of A.
*Enables:* one policy, several simulators. The comparisons in E1 and E3 become apples to apples. Sensor-based stacks can be tested against Junction traffic (B2).
*Proves:* strengthens C1 and C4 (same policy, same scenario, different simulator), and gives an external sanity check of Junction scores (B3: does a planner's nuPlan ranking survive in Junction on the same scenes?).

### Option C: Batched / vectorised headless mode for training

*What is built*
- `VectorEnv` with N independent worlds:
  - N Node worker threads or processes, each a `CorridorWorld` + ego plant.
  - Shared-memory observation and action buffers (SoA `Float32Array`) instead of JSON per step.
  - Python side reads through a zero-copy pipe (shared memory / `multiprocessing.shared_memory`).
- **Training profile:**
  - JSONL off, hashing off, physics sub-stepping only within a contact window.
  - Reduced-observation preset; automatic reset with scenario and seed curricula (procedural chunks give unbounded variety).
  - Domain randomisation over library variants (vehicle classes, driver profiles, weather).
- Native core batch stepping for the longitudinal model where the regression set already matches JS.
- First, **measure** the native-core speed-up (currently not found, `docs/sumo-cosim-and-native-core.md:266`) and the per-step cost with ego + physics in the loop, to set a target.
- Optional later: a GPU kernel for the traffic step. Only if the CPU numbers show training is bottlenecked by the simulator rather than the learner (GPUDrive's own numbers show end-to-end training far below simulator-only throughput; PufferDrive reports ~30K steps/s for GPUDrive training).

*Size:* **L** (CPU vectorised, shared memory); **XL** with a GPU traffic kernel.
*Enables:* RL and imitation training in Taiwanese mixed traffic and on long corridors, still CPU-only and deterministic per worker seed.
*Proves:* C7 at training scale (steps/s per CPU core with motorcycles and crash physics), and lets E1 include RL policies trained inside Junction versus trained in highway-env / MetaDrive. Closed-loop transfer is then a further differentiation test: train in X, test in Junction, and the reverse.

### Comparison of options

| | A (port + suite + metrics) | B1 (SUMO) | B2 (CARLA) | B3 (nuPlan / WOMD import) | C (vectorised training) |
| --- | --- | --- | --- | --- | --- |
| Size | S (L0) → L (L1 + suite) | M | L–XL | L | L (CPU) / XL (GPU) |
| Testing | Yes | Baseline | Sensor stacks | External sanity | Indirect |
| Training | Slow (single env) | — | — | Data | Yes |
| Claims proved | C1, C3, C4, C5, C7, C8 (C6 via E6 once G4 passes) | Strengthens C1, C4 | C1 for sensor agents | Credibility of scores | C7 at scale, transfer |
| Main risk | Contact arbiter and spawn-takeover in Codex-owned core | Low, the bridge exists | OpenDRIVE geometry, CARLA version churn, GPU | Non-commercial licences, map conversion | No native speed numbers yet |

---

## 5. Recommended ordering

1. **A-L0 + E4 (S).** Stdio protocol, Python shim, tactical actions on the existing `stepWithTrafficPolicy` path, 10 suite scenarios, nuPlan-compatible composite, `junction-result-v1` output, and the determinism audit. A single-scenario prototype takes days; the 10-scenario slice is the S estimate in §4. It gives the first provable claim (C5).
2. **Measurement pass and hybrid ego pass-through (S + M).** Measure native-core and ego-in-loop throughput on ordinary corridors (S). Then build the ego pass-through and ego-following window in `HybridCorridorWorld` (M; see E3 prerequisite) and measure at 10 km and 100 km. Fill in the "not found" rows of §1.5. This sets real targets for E3 and C.
3. **A-L1 (L).** Ego `VehicleBody`, contact arbiter with same-step takeover of struck agents, takeover-from-spawn, shield logging, the rest of the suite, Junction-specific metrics (two-wheeler clearance, Δv with "uncalibrated" flags, post-crash delay). This is the first point where the ego can actually crash, and C2 / C3 become measurable. Raise this with Codex through `COORDINATION.md` "Requests", since it touches `research/` and `physics/`.
4. **B1 SUMO ego bridge (M), then run E1 and E3.** Cheap, because the cosim exists, and it supplies the main same-machine baseline. Publish results only with pre-registered win thresholds.
5. **C CPU vectorised training mode (L).** After the single-env cost is known. Then train RL in Junction and run the transfer tests.
6. **A-L2 trajectory interface + B3 log import (M + L).** Lets nuPlan / NAVSIM planners and scenes run unchanged; it gives external credibility to scores. Research-only licence.
7. **B2 CARLA bridge (L–XL), only if** a user needs sensor-based stacks against Junction traffic. Needs the OpenDRIVE importer work and CARLA 0.9.15.

In parallel, and gating the marketing of C2 and C6: G9 crash-test bench, G6 rider calibration, and G4 field alignment. Until those pass, label severity as "uncalibrated" and field realism as "under validation" in all benchmark output.

### Risks and open questions

- If the L1 contact arbiter cannot take over a struck agent in the same step, the ego could pass through traffic or the step could be rejected. That must be solved before any collision metric is trusted.
- Δv with impulse contact cannot reproduce 93–116 ms pulses (G8). Severity is a ranking signal until G8 / G9 are done.
- Macro (CTM) does not exist. "Micro/macro" in product material must say "micro/meso" until G12 / CTM lands. The meso parameters are synthetic, and the hybrid bias is −6.6% in the one closure case measured.
- No licence is chosen for Junction yet (`README.md:12`). An open benchmark needs one.
- The Leaderboard is closed, so "CARLA comparability" means running CARLA locally, not submitting scores.


---

## Appendices: full survey notes (per-claim URLs)

The three appendices below are the raw survey notes, copied in verbatim so this file is self-contained. Each bullet carries its primary-source URL; [FLAG] marks conflicts or unverified items.


## Appendix A: CARLA, Leaderboard, Bench2Drive, SUMO, co-simulation, ScenarioRunner

### Survey: CARLA, Leaderboard 2.0/2.1, Bench2Drive, SUMO/TraCI, SUMO–CARLA co-sim, ScenarioRunner

Fetched 2026-11-24 from primary sources. "not found" means the fetched primary page does not state it. Text in quotation marks is page wording; other text paraphrases the cited page. **Version note:** `carla.readthedocs.io/en/latest` documents the **UE4 0.9.x line** (CarlaUE4.sh, UE 4.26). The GitHub `main` README documents the **UE5 line**. The 0.10.0 release post is **UE 5.5**. Leaderboard 2.0 is on 0.9.14 and Bench2Drive on 0.9.15, so both use the UE4 line. CARLA facts are tagged [0.9.x], [0.10.0] or [UE5 main] where the version matters. Untagged CARLA facts come from the 0.9.x (`/en/latest`) docs.

---

#### 1. CARLA simulator

**Interface and architecture**
- Client/server. Clients connect with an IP and "two TCP ports". The default is port 2000, and "the second port will always be n+1". "It is possible to have many clients connected." [0.9.x] https://carla.readthedocs.io/en/latest/core_world/
- Python API (https://carla.readthedocs.io/en/latest/python_api/). The Traffic Manager is built in C++ on the client side, under `LibCarla/source/carla/trafficmanager`. [0.9.x] https://carla.readthedocs.io/en/latest/adv_traffic_manager/ A standalone C++ client API was not checked.
- ROS bridge: "Interface to connect CARLA 0.9.X to ROS". The UE5 build has a `-DENABLE_ROS2=ON` configure flag. https://github.com/carla-simulator/carla
- Official Gym or gRPC interface: not found on the pages reviewed.

**Action space for the ego vehicle**
- `carla.VehicleControl`: throttle [0.0, 1.0], steer [-1.0, 1.0], brake [0.0, 1.0], plus hand_brake, reverse, manual_gear_shift and gear. https://carla.readthedocs.io/en/latest/python_api/
- `carla.WalkerControl`: direction (Vector3D), speed (m/s) and jump. https://carla.readthedocs.io/en/latest/python_api/
- Autopilot vehicles are controlled by the Traffic Manager. https://carla.readthedocs.io/en/latest/adv_traffic_manager/

**Observation space (sensors)** [0.9.x]
- RGB, depth, semantic and instance segmentation, DVS, optical flow and wide-angle cameras.
- LIDAR, semantic LIDAR and Hybrid Solid State LiDAR.
- Radar, GNSS and IMU.
- Collision, lane-invasion and obstacle detectors.
- RSS sensor and V2X sensor.
- Source: https://carla.readthedocs.io/en/latest/ref_sensors/

**Closed loop vs log replay**
- The simulator is closed loop. Synchronous mode makes the server wait for a client tick. Asynchronous mode is the default and runs "as fast as possible". https://carla.readthedocs.io/en/latest/adv_synchrony_timestep/
- Log replay comes from the server-side recorder:
  - It records actors, traffic lights, vehicle pose, velocity, light state and physics control, plus pedestrian pose.
  - `client.replay_file(...)` plays a recording back.
  - Actors not in the recording "will continue their way as if nothing happened".
  - At the end of playback, vehicles are set to autopilot.
  - The page gives a size estimate: "1h recording with 50 traffic lights and 100 vehicles takes around 200MB".
  - Source: https://carla.readthedocs.io/en/latest/adv_recorder/

**Background traffic (Traffic Manager)** [0.9.x]
- Stages: localization, then collision (bounding boxes extended along each path), then traffic light, stop sign and junction priority, then a motion planner. "A PID controller determines how to reach the target waypoints." https://carla.readthedocs.io/en/latest/adv_traffic_manager/
- Per-vehicle settings: speed as a percentage of the limit, ignore lights, following distance, forced or disabled lane change. https://carla.readthedocs.io/en/latest/adv_traffic_manager/
- "TM is designed to work in synchronous mode". Deterministic mode works in synchronous mode only, seeded with `set_random_device_seed`. https://carla.readthedocs.io/en/latest/adv_traffic_manager/
- Hybrid physics mode disables physics outside a default radius of 50 m around vehicles tagged `hero`. Those vehicles "move by teleportation". https://carla.readthedocs.io/en/latest/adv_traffic_manager/
- The page does not call the TM "reactive". Reading the reactivity from its collision and traffic-light stages is my interpretation. The page gives no vehicle-count limit or benchmark, and it does not mention whether the TM drives motorcycles.

**Time step and physics stepping** [0.9.x]
- `fixed_delta_seconds` defaults to 0.0, which means a variable step.
- Substepping is on by default, with `max_substep_delta_time` 0.01 and `max_substeps` 10.
- The constraint is `fixed_delta_seconds <= max_substep_delta_time * max_substeps`.
- Physics "cannot run properly when the time-step is bigger than 0.1s" (stated for a variable time-step).
- Sources: https://carla.readthedocs.io/en/latest/adv_synchrony_timestep/ and https://carla.readthedocs.io/en/latest/python_api/
- Real-time factor: not found. The docs only say a fixed step lets you simulate long periods "in much less real time" if the server is fast enough. https://carla.readthedocs.io/en/latest/adv_synchrony_timestep/

**Headless and off-screen rendering** [0.9.x]
- `./CarlaUE4.sh -RenderOffScreen` (0.9.12+): "rendering is computed but there is no display available". GPU sensors still return data.
- No-rendering mode (`settings.no_rendering_mode = True`): "cameras and GPU sensors will return empty data", and "The GPU is not used".
- `-quality-level=Low` disables post-processing and shadows, and sets a 50 m draw distance.
- UE 4.26 "only supports the Vulkan graphics API".
- Source: https://carla.readthedocs.io/en/latest/adv_rendering_options/

**Scale and maps**
- Large maps are streamed in tiles "no larger than 2kmx2km". Actors beyond `actor_active_distance` go dormant (no rendering, no physics). Default distances: not found. https://carla.readthedocs.io/en/latest/large_map_overview/
- Town12 is "10x10 km²" in 36 tiles, partly modelled on Amarillo, Texas. https://carla.readthedocs.io/en/latest/map_town12/
- Town13 is 10x10 km² in 36 tiles, built as Town12's "adjunct" for train/test pairing. https://carla.readthedocs.io/en/latest/map_town13/
- [0.10.0] Large maps are not supported, and only Town10 plus a new mine map ship. https://carla.org/2024/12/19/release-0.10.0
- Maximum agent count: not found.

**Hardware**
- [0.9.x] Ubuntu 20.04/22.04 or Windows 10/11, about 20 GB disk, Python 3.7–3.12. A dedicated GPU is recommended, an NVIDIA 2070 or better, with at least 8 GB VRAM. https://carla.readthedocs.io/en/latest/start_quickstart/
- [0.10.0] "We recommend a minimum of 16 Gb of VRAM". GPUs under 12 GB may not load Town10. Internal tests peaked around 24–25 FPS. https://carla.org/2024/12/19/release-0.10.0
- [UE5 main] The README recommends:
  - CPU: i7/i9 9th–11th gen or Ryzen 7/9.
  - RAM: 32 GB or more.
  - GPU: RTX 3070/3080/3090/4090/5090 with 16 GB or more VRAM.
  - OS: Ubuntu 22.04/24.04 or Windows 11 only.
  - The `main` branch targets UE 5.8, and the UE 4.26 line lives in the `ue4-dev` branch.
  - Source: https://github.com/carla-simulator/carla

**Motorcycles, bicycles and pedestrians**
- [0.9.x] The catalogue has 41 vehicles: 25 cars, 4 trucks, 4 vans, 1 bus, 4 motorcycles and 3 bicycles. https://carla.readthedocs.io/en/latest/catalogue_vehicles/
  - Motorcycles: `vehicle.harley-davidson.low_rider`, `vehicle.kawasaki.ninja`, `vehicle.vespa.zx125`, `vehicle.yamaha.yzf`.
  - Bicycles: `vehicle.bh.crossbike`, `vehicle.diamondback.century`, `vehicle.gazelle.omafiets`.
- [0.10.0] 11 remodelled vehicles. The post says all other vehicles were removed, so no motorcycles are listed. https://carla.org/2024/12/19/release-0.10.0
- [UE5 docs, latest] The catalogue lists 26 blueprints, again including the same 4 motorcycles and 3 bicycles. This **conflicts** with the 0.10.0 post. It probably reflects a later UE5 release, but that is not verified. https://carla-ue5.readthedocs.io/en/latest/catalogue_vehicles/
- Pedestrians are controlled with WalkerControl. https://carla.readthedocs.io/en/latest/python_api/

**Collisions, damage and physics engine**
- The collision sensor "registers an event each time its parent actor collides against something". It reports `actor`, `other_actor` and `normal_impulse`, one event per collision per frame. https://carla.readthedocs.io/en/latest/ref_sensors/
- Deformation and damage are not documented on the sensor page. `VehicleFailureState` has NONE, Rollover, Engine and TirePuncture, but the reference notes that only Rollover is currently implemented. https://carla.readthedocs.io/en/latest/python_api/
- Tunable physics: torque_curve, max_rpm, moi, mass, drag_coefficient, steering_curve, use_sweep_wheel_collision, and per-wheel tire_friction, damping_rate, max_steer_angle and long_stiff_value. https://carla.readthedocs.io/en/0.9.14/tuto_G_control_vehicle_physics
- [0.10.0] Chaos: "UE 5.5 also introduces the new Chaos physics engine with additional options for vehicle dynamics modeling." "All vehicles included in CARLA 0.10.0 use the new physics engine." https://carla.org/2024/12/19/release-0.10.0
- [0.9.x] Physics engine (PhysX): not found in CARLA docs. A third-party paper (arXiv 2504.17968) says CARLA physics_control uses PhysX. This came from a search snippet and the paper was not fetched. https://arxiv.org/pdf/2504.17968
- CarSim integration [0.9.13]: "CarSim will do all required physics calculations of the vehicle and return the new state to CARLA". "The role of the CARLA vehicle is only to act as a placeholder". Enable it with `vehicle.enable_carsim(<.sim>)`; a source build needs `--carsim`. UE5 support: not found. https://carla.readthedocs.io/en/0.9.13/tuto_G_carsim_integration/

**What 0.10.0 drops**
- SUMO, Chrono and PTV Vissim co-simulation are disabled or untested (paraphrased from the post).
- OpenDRIVE and OSM import are not supported.
- Weather is fixed to daylight, and V2X is not supported.
- Source: https://carla.org/2024/12/19/release-0.10.0

**Licence**
- Code: "MIT License". Assets: "CC-BY License". UE5 "follows its own license terms". https://github.com/carla-simulator/carla

---

#### 2. CARLA Leaderboard 2.0 / 2.1

**Status**
- "permanently closed… evaluation servers have been shut down". https://leaderboard.carla.org/
- Submissions ran on AWS g5.12xlarge, with a limit of 20 submissions per team per month. The GPU model in that instance is not stated on the page. https://leaderboard.carla.org/

**Setup and tracks**
- Based on CARLA 0.9.14, with some 0.9.15 features such as Large Maps. https://leaderboard.carla.org/get_started_v2_0/
- **SENSORS** track: "multiple cameras, a LIDAR, a RADAR, a GNSS, an IMU, and a speedometer". https://leaderboard.carla.org/get_started_v2_0/
- **MAP** track: adds `sensor.opendrive_map`, the "HD map in OpenDRIVE format parsed as a string". https://leaderboard.carla.org/get_started_v2_0/
- Sensor limits, as competition / qualifier:

  | Sensor | Competition | Qualifier |
  |---|---|---|
  | rgb camera | 8 | 4 |
  | lidar.ray_cast | 2 | 1 |
  | radar | 4 | 2 |
  | gnss | 1 | 1 |
  | imu | 1 | 1 |
  | opendrive_map | 1 | 1 |
  | speedometer | 1 | 1 |

  A sensor mounted more than 3 m from its parent fails setup. Sensor rate: not found. https://leaderboard.carla.org/get_started_v2_0/

**Agent interface**
- `setup()`, `sensors()`, and `run_step(input_data, timestamp)`, which returns `carla.VehicleControl`. https://leaderboard.carla.org/get_started_v2_0/
- The route is given as `_global_plan` (GPS) or `_global_plan_world_coord`. https://leaderboard.carla.org/get_started_v2_0/
- The ego observation is the sensors above. The action is VehicleControl (throttle, steer, brake). Calling the evaluation closed loop with scenario actors and background traffic is my characterisation; no single quoted source states it.

**Leaderboard 2.0 metrics**
- Driving Score = R_i × P_i, averaged over routes. https://leaderboard.carla.org/evaluation_v2_0/
- Route Completion = percentage of the route distance completed. https://leaderboard.carla.org/evaluation_v2_0/
- Infraction penalty: P_i = ∏_j p_j^(#infractions_j). https://leaderboard.carla.org/evaluation_v2_0/
- Coefficients:

  | Infraction | Coefficient |
  |---|---|
  | Pedestrian collision | 0.50 |
  | Vehicle collision | 0.60 |
  | Static collision | 0.65 |
  | Red light | 0.70 |
  | Failure to yield to emergency vehicle | 0.7 |
  | Stop sign | 0.80 |
  | Scenario timeout | 0.7 |
  | Minimum speed | up to 0.7, applied each quarter of the route |

  Off-road driving gives "no change in driving score". https://leaderboard.carla.org/evaluation_v2_0/
- Route termination:
  - Route deviation: more than 30 m from the route.
  - Agent blocked: no actions for 180 s.
  - Simulation timeout: no client-server communication within 60 s.
  - Route timeout: no duration given.
  - Scenarios that block the ego vehicle time out after 4 minutes.
  - Source: https://leaderboard.carla.org/evaluation_v2_0/

**Leaderboard 2.1 metrics**
- Formula: P_i = 1 / (1 + Σ_j c_j × #infractions_j). The evaluation page shows it as this reciprocal form, while the landing page calls the change from exponential "linear". https://leaderboard.carla.org/evaluation_v2_1/ and https://leaderboard.carla.org/
- Coefficients:

  | Infraction | Coefficient |
  |---|---|
  | Pedestrian collision | 1.0 |
  | Vehicle collision | 0.70 |
  | Static collision | 0.60 |
  | Red light | 0.40 |
  | Failure to yield to emergency vehicle | 0.40 |
  | Stop sign | 0.25 |
  | Scenario timeout | 0.4 |
  | Minimum speed | up to 0.4 |

  Source: https://leaderboard.carla.org/evaluation_v2_1/
- The leaderboard warns against comparing 2.1 scores with 2.0 scores. Routes and scenarios are unchanged from 2.0. https://leaderboard.carla.org/

**Scenarios and routes**
- The scenarios page says "10 traffic scenarios selected from the NHTSA pre-crash typology" but lists 21 numbered entries (24 counting "a" variants). The entries include unprotected left turn, highway merge and cut-in, yielding to an emergency vehicle, door obstacle, pedestrian emerging from behind a parked vehicle, and parking exit. This inconsistency is on the official page. https://leaderboard.carla.org/scenarios/
- Route counts come from a paper, not the leaderboard site: "90 training routes on Town12 and 20 validation routes on Town13", averaging "8.67 km and 12.39 km". The test routes are on a secret Town 14. https://arxiv.org/html/2412.09602v2

---

#### 3. Bench2Drive (arXiv 2406.03877; github Thinklab-SJTU/Bench2Drive)

**Scale**
- 44 interactive scenarios, 23 weathers and 12 towns. https://arxiv.org/abs/2406.03877
- Evaluation uses **220 routes**, closed loop. https://arxiv.org/abs/2406.03877
- Routes are "around 150 meters in length", with one scenario each. https://arxiv.org/html/2406.03877
- Training data: 2 million annotated frames from 13,638 clips. https://arxiv.org/abs/2406.03877

**Simulator**
- CARLA 0.9.15, evaluated through the Leaderboard 2.0 evaluator. https://github.com/Thinklab-SJTU/Bench2Drive

**Sensors (expert dataset)**
- 1 LiDAR (64 channels, 85 m).
- 6 cameras (900×1600).
- 5 radars (100 m).
- IMU and GNSS.
- A BEV camera for visualisation.
- HD map.
- The expert driver is Think2Drive (RL). Source: https://arxiv.org/html/2406.03877

**Metrics**
- DS: Leaderboard-style, using Leaderboard v2 penalties. The paper lists pedestrian 0.50, vehicle 0.60 and other collision 0.65. It lists 0.70 for red light, scenario timeout, too slow and no give way. Stop sign was not listed in the fetched summary. https://arxiv.org/html/2406.03877
- SR (Success Rate) = n_success / n_total, where a success reaches the destination in time with no infraction. https://arxiv.org/html/2406.03877
- Efficiency: the ego vehicle's speed divided by the mean speed of nearby vehicles, checked at 20 checkpoints. https://arxiv.org/html/2406.03877
- Comfortness: fraction of segments within nuPlan-style bounds, such as longitudinal acceleration [-4.05, 2.40] and yaw rate [-0.95, 0.95]. Segments are n=20 timesteps. https://arxiv.org/html/2406.03877
- Multi-ability: Merging, Overtaking, Emergency Brake, Give Way and Traffic Sign. https://arxiv.org/html/2406.03877
- Open-loop metric: L2 error over 2 s at 2 Hz on 50 clips. https://arxiv.org/html/2406.03877

**Background traffic**
- Reactive vs log-replay background traffic: not stated in the fetched pages. My inference is that it uses the Leaderboard 2.0 scenario and traffic machinery in CARLA, since evaluation runs through the leaderboard evaluator. https://github.com/Thinklab-SJTU/Bench2Drive

**Data and compute**
- Dataset sizes: Mini 10 clips (about 4 GB), Base 1,000 clips (about 400 GB), Full 13,638 clips (about 4 TB). https://github.com/Thinklab-SJTU/Bench2Drive
- Parallel evaluation runs multi-process and multi-GPU, with about one GPU per two tasks ("Task(1:2)"). A specific GPU model is not given. https://github.com/Thinklab-SJTU/Bench2Drive

**Licence**
- "CC-BY-NC-ND, unless specified otherwise". https://github.com/Thinklab-SJTU/Bench2Drive

---

#### 4. SUMO, TraCI and libsumo

**What SUMO is**
- "open source, highly portable, microscopic and continuous traffic simulation package designed to handle large networks", with intermodal simulation including pedestrians. https://github.com/eclipse-sumo/sumo
- Licence: Eclipse Public License v2.0. The LICENSE file includes the EPL "Secondary License" (GPL-2.0+) template, but the Exhibit A placeholder is unfilled. The fetched file therefore does not confirm a GPL secondary licence. https://raw.githubusercontent.com/eclipse-sumo/sumo/main/LICENSE

**TraCI**
- "TCP based client/server architecture". SUMO listens on `--remote-port`. https://sumo.dlr.de/docs/TraCI/index.html
- `--num-clients` allows multiple clients (default 1). The simulation advances once all clients call `simulationStep`. https://sumo.dlr.de/docs/TraCI/index.html
- Clients: Python `traci` (all commands), libtraci for C++ and Java, TraCI.NET, and Matlab. https://sumo.dlr.de/docs/TraCI/index.html
- Ego action space through TraCI:
  - `setSpeed`, `slowDown`, `setAcceleration`.
  - `changeLane`, `changeSublane` (lateral metres).
  - `moveTo`; `moveToXY` with the keepRoute bitset (bit1 places the vehicle at the exact lateral position).
  - `setSpeedMode` and `setLaneChangeMode`, bitsets that disable safety checks.
  - Source: https://sumo.dlr.de/docs/TraCI/Change_Vehicle_State.html
- Observation: value retrieval and subscriptions for vehicles, lanes, edges, traffic lights, persons and more. Context subscriptions cover nearby objects. https://sumo.dlr.de/docs/TraCI/index.html
- An official Gym interface: not found on the pages reviewed.

**TraCI performance**
- "Using TraCI slows down the simulation speed." The page recommends: "Please always consider using libsumo if performance is important." It warns that subscriptions might be slower with libsumo. https://sumo.dlr.de/docs/TraCI/index.html
- Bologna benchmark (9,000 vehicles, 5,000 steps):

  | Setup | Running time |
  |---|---|
  | Without TraCI | 8 s |
  | Python, plain retrieval | 90 s |
  | Python, subscriptions | 42 s |
  | C++, plain retrieval | 80 s |
  | C++, subscriptions | 28 s |

  This table compares TraCI with no TraCI. It is not a libsumo-vs-TraCI comparison. https://sumo.dlr.de/docs/TraCI/index.html

**libsumo**
- A C++ interface with TraCI-like signatures and "without the need for socket communication". Java and Python bindings are built with SWIG. https://sumo.dlr.de/docs/Libsumo.html
- Limits:
  - It "cannot be used to connect multiple clients"; use libtraci instead.
  - sumo-gui "does not work on Windows" and is experimental elsewhere.
  - Parallel instances need Python multiprocessing.
  - Source: https://sumo.dlr.de/docs/Libsumo.html
- A numeric libsumo-vs-TraCI speed factor: not found.

**Simulation speed (FAQ)**
- Measured in vehicle updates per second on an average desktop PC:
  - Single lane: about 700k UPS.
  - Four-lane road: about 240k UPS.
  - Complex grid: about 80k UPS.
  - Source: https://sumo.dlr.de/docs/FAQ.html
- "3.8 million vehicles can be simulated in 24h wall-clock time", for a city-day with 30-minute trips at 80k UPS. https://sumo.dlr.de/docs/FAQ.html
- The simulation is slower than real time with more than 80k vehicles in the network at once. https://sumo.dlr.de/docs/FAQ.html
- "no hard limits" on streets, intersections or vehicles; RAM is the practical constraint. https://sumo.dlr.de/docs/FAQ.html
- The default step length is 1 s (`--step-length`). https://sumo.dlr.de/docs/Simulation/Basic_Definition.html

**Sublane model (two-wheelers)**
- Enabled with `--lateral-resolution`, which automatically uses the SL2015 lane-change model. https://sumo.dlr.de/docs/Simulation/SublaneModel.html
- Use cases include two-wheelers driving side by side, overtaking a bicycle within one lane, and aggressive lateral encroachment. https://sumo.dlr.de/docs/Simulation/SublaneModel.html
- Key settings: `latAlignment` (right, center, left, arbitrary, compact, nice, or an offset), `minGapLat` and `maxSpeedLat`. https://sumo.dlr.de/docs/Simulation/SublaneModel.html
- Cost: "increased computational load", and smaller resolutions give a "higher the running time". https://sumo.dlr.de/docs/Simulation/SublaneModel.html
- The cheaper alternative is `--lanechange.duration`, a simple continuous lane change. https://sumo.dlr.de/docs/Simulation/SublaneModel.html
- The page does not use the terms "lane-splitting" or "filtering". No official motorcycle lane-filtering model was found.

**Vehicle class defaults**

| Class | Length | Width | minGap | accel | decel | maxSpeed |
|---|---|---|---|---|---|---|
| motorcycle | 2.2 m | 0.9 m | 2.5 m | 6 m/s² | 10 m/s² | 200 km/h |
| moped | 2.1 m | 0.8 m | 2.5 m | 1.1 | 7 | 45 km/h |
| bicycle | 1.6 m | 0.65 m | 0.5 m | 1.2 | 3 | 50 km/h (desired 20 km/h) |
| passenger | 5 m | 1.8 m | 2.5 m | 2.6 | 4.5 | 200 km/h |

Source: https://sumo.dlr.de/docs/Vehicle_Type_Parameter_Defaults.html

**MESO (mesoscopic)**
- A queue-based model after Eissfeldt, enabled with `--mesosim`. It "runs up to 100 times faster than the microscopic model". https://sumo.dlr.de/docs/Simulation/Meso.html
- Segment length is set with `--meso-edgelength` (100 m default per the GUI note). Junction control is set with `--meso-junction-control`. https://sumo.dlr.de/docs/Simulation/Meso.html
- Not supported: the sublane model, opposite-direction driving, E2/E3 detectors and lane-specific output. https://sumo.dlr.de/docs/Simulation/Meso.html
- TraCI support under MESO: not stated on the page.

**Collisions**
- A collision is registered when the gap falls below minGap. `--collision.mingap-factor 0` restricts this to physical overlap. https://sumo.dlr.de/docs/Simulation/Safety.html
- `--collision.action` takes teleport (default), warn, none or remove. `--collision.stoptime` holds vehicles first. `--collision.check-junctions` checks shape overlap on intersections. https://sumo.dlr.de/docs/Simulation/Safety.html
- No crash physics is described. An SSM device outputs surrogate safety measures such as TTC and brake rates. https://sumo.dlr.de/docs/Simulation/Safety.html
- The FAQ says the default model aims to be accident-free, so accidents must be created deliberately. https://sumo.dlr.de/docs/FAQ.html

**Rendering**
- `sumo` "runs on command line"; visualisation is done with sumo-gui. https://sumo.dlr.de/docs/sumo.html
- Hardware or GPU requirements: not stated on that page. https://sumo.dlr.de/docs/sumo.html

**Loop type and background traffic**
- My characterisation: SUMO is closed loop when driven step by step through TraCI `simulationStep`, and background traffic is model driven (car-following and lane-change models), not log replay. The docs reviewed state the stepping (https://sumo.dlr.de/docs/TraCI/index.html) but do not use the words "closed loop" or "log replay".

---

#### 5. SUMO–CARLA co-simulation and Traffic Manager

**Co-simulation** [0.9.x]
- Run with `run_synchronization.py <sumo_cfg>`. Options:
  - `--carla-host`/`--carla-port` (default 2000) and `--sumo-host`/`--sumo-port` (default 8813).
  - `--sumo-gui`.
  - `--step-length` (default 0.05 s).
  - `--sync-vehicle-lights`, `--sync-vehicle-color`, `--sync-vehicle-all`.
  - `--tls-manager` (none, carla or sumo).
  - Source: https://carla.readthedocs.io/en/latest/adv_sumo/
- Vehicles spawned in CARLA through SUMO are managed by SUMO, in the same way the TM manages its vehicles. With `--tls-manager none`, "Each vehicle would only obey the traffic lights in the simulator that spawn it". https://carla.readthedocs.io/en/latest/adv_sumo/
- Network: `netconvert_carla.py` converts .xodr to `net.net.xml`. `--guess-tls` is needed because "SUMO can set traffic lights only for specific lanes in a road, but CARLA can't". https://carla.readthedocs.io/en/latest/adv_sumo/
- vTypes: `create_sumo_vtypes.py` writes `carlavtypes.rou.xml` from the blueprint library using `data/vtypes.json`. It needs a running CARLA. https://carla.readthedocs.io/en/latest/adv_sumo/
- The required SUMO version is not stated; the page recommends building from source. Pedestrian handling in the co-sim: not stated. https://carla.readthedocs.io/en/latest/adv_sumo/
- [0.10.0] SUMO co-sim is disabled or untested (paraphrased). https://carla.org/2024/12/19/release-0.10.0
- Traffic Manager: see §1.

---

#### 6. ScenarioRunner and OpenSCENARIO

**ScenarioRunner**
- "Traffic scenario definition and execution engine" for CARLA. Scenarios are written in Python or OpenSCENARIO. https://github.com/carla-simulator/scenario_runner
- Licence: MIT. https://github.com/carla-simulator/scenario_runner
- Version mapping: releases cover CARLA 0.9.2 to 1.0. The `ue5-master` branch targets 0.10.0 and `ue58-dev` targets 1.0. https://github.com/carla-simulator/scenario_runner
- The README says it supports OpenSCENARIO 2.0. https://github.com/carla-simulator/scenario_runner

- Interface and loop type: my characterisation is that scenarios run closed loop on a live CARLA server through the Python API. The README does not state the loop type. https://github.com/carla-simulator/scenario_runner

**OpenSCENARIO 1.0 support**
- "support for the OpenSCENARIO 1.0 standard". https://scenario-runner.readthedocs.io/en/latest/openscenario_support/
- Not supported: SynchronizeAction, VisibilityAction, TrafficAction, EntitySelection, ObjectController, RoutePosition and UserDefinedValueCondition. https://scenario-runner.readthedocs.io/en/latest/openscenario_support/
- Partially supported: LongitudinalDistanceAction (no timeGap) and LaneOffsetAction (ignores dynamicShape). https://scenario-runner.readthedocs.io/en/latest/openscenario_support/
- `AssignControllerAction` needs a user Python controller module. `ActivateControllerAction` toggles the autopilot. https://scenario-runner.readthedocs.io/en/latest/openscenario_support/
- The support page does not mention OpenSCENARIO 2.0. https://scenario-runner.readthedocs.io/en/latest/openscenario_support/

---

#### Unverified or not found

- CARLA 0.9.x physics engine name (PhysX): no CARLA primary source; a secondary arXiv paper only.
- CARLA vehicle deformation: not documented. Only the Rollover failure state is implemented.
- CARLA speed versus real time, Traffic Manager vehicle-count limits, and maximum agent count: not found. The only throughput figure is 0.10.0's peak of about 24–25 FPS.
- Official Gym or gRPC interfaces for CARLA or SUMO: not found on the pages reviewed.
- UE5 motorcycles: the 0.10.0 post says the other vehicles were removed, but the UE5 latest catalogue lists 4 motorcycles and 3 bicycles. The exact version where they returned is not verified.
- Traffic Manager support for motorcycles: not stated.
- Leaderboard sensor rate and the GPU in g5.12xlarge: not stated on leaderboard pages.
- Leaderboard route counts come from arXiv 2412.09602, not the official site. The official scenarios page says "10" but lists 21.
- libsumo-vs-TraCI numeric speedup: not found. The only benchmark compares TraCI with no TraCI.
- SUMO GPL secondary licence: the LICENSE Exhibit A is an unfilled template.
- SUMO motorcycle lane-splitting or filtering model: none documented beyond the general sublane model.
- MESO TraCI support, co-sim SUMO version, and co-sim pedestrians: not stated.
- Large-map default `actor_active_distance` and tile stream distance: not stated (the example uses 2000 m).
- Bench2Drive stop-sign coefficient and background-traffic type: not confirmed.
- ScenarioRunner OpenSCENARIO 2.0 support is stated only in the README; the support docs cover 1.0.


## Appendix B: nuPlan, PDM / interPlan, NAVSIM, Waymax, GPUDrive, WOSAC, PufferDrive, Nocturne, TerraZero

### Survey: log-based planning benchmarks and accelerator-batched driving simulators

Compiled 2026-11-24 from primary sources only: arXiv papers, official docs, GitHub READMEs and source files. Each bullet ends with its URL. "not found" means no primary source I checked states the value. **[FLAG]** marks a conflict between sources or a claim I could not verify.

---

#### 1. nuPlan (Motional): arXiv 2106.11810, motional/nuplan-devkit

**Scale and data**
- The paper reports "1500h of human driving data from 4 cities across the US and Asia": Boston, Pittsburgh, Las Vegas and Singapore. https://arxiv.org/abs/2106.11810
- The devkit changelog for the full release gives a different figure: "over 1,300 hours of driving data (15,000+ logs) across 4 cities". https://github.com/motional/nuplan-devkit
- The later nuPlan benchmark paper (arXiv 2403.04133) states: "In total, we have 1282 hours of challenging and real-world driving scenarios." https://arxiv.org/html/2403.04133v1
- **[FLAG]** The three figures differ: 1500 h in the original 2021 paper, 1300+ h in the devkit and 1282 h in the 2024 paper. The later figures describe the actual release.
- The 2024 paper also notes that "the number of simulated agents had to be limited to maintain acceptable simulation runtime." https://arxiv.org/html/2403.04133v1
- The database is sampled at 20 Hz. The FAQ says `NuPlanScenario` "generates a sample per timestep in the database, which is `20Hz`". https://github.com/motional/nuplan-devkit/blob/master/docs/faq.md
- Sensor data for v1.1 was released, but "gradually" because of its size. https://github.com/motional/nuplan-devkit

**Interface**
- The interface is a Python devkit (badge: Python 3.9) configured with Hydra. https://github.com/motional/nuplan-devkit
- A planner subclasses `AbstractPlanner` and implements `initialize(PlannerInitialization)` and `compute_trajectory(...)`, which returns an `AbstractTrajectory`. https://github.com/motional/nuplan-devkit/blob/master/nuplan/planning/simulation/planner/abstract_planner.py
  - `PlannerInitialization` holds `route_roadblock_ids`, `mission_goal` (StateSE2) and `map_api`. Same URL.
  - `PlannerInput` holds `iteration`, `history` (SimulationHistoryBuffer) and `traffic_light_data`. Same URL.
- Observation types are box observations (tracked objects), IDM agents, ego-centric ML agents and lidar point clouds. These are config files `box_observation.yaml`, `idm_agents_observation.yaml`, `ego_centric_ml_agents_observation.yaml` and `lidar_pc_observation.yaml`. https://github.com/motional/nuplan-devkit/tree/master/nuplan/planning/script/config/simulation/observation
- The challenge planner input is "a top-down semantic representation of detected traffic participants (vehicles, bicycles, etc.) and static obstacles". https://github.com/motional/nuplan-devkit/blob/master/docs/competition.md

**Action / ego dynamics**
- The output is a trajectory of at least 8 s and at least 2 steps. Each point gives the rear-axle x and y, heading and timestamp in the global frame. https://github.com/motional/nuplan-devkit/blob/master/docs/competition.md
- The available ego controllers are `log_play_back_controller`, `perfect_tracking_controller` and `two_stage_controller`. The two-stage controller defaults to `tracker: lqr_tracker` and `motion_model: kinematic_bicycle_model`. https://github.com/motional/nuplan-devkit/tree/master/nuplan/planning/script/config/simulation/ego_controller

**Open- vs closed-loop, and background agents**
- There are three challenges:
  - Challenge 1, open-loop: the planner is scored against the log and its output "will not be used to alter the state of the simulation".
  - Challenge 2, closed-loop non-reactive: other agents "are replayed from a log according to their observed states in open-loop".
  - Challenge 3, closed-loop reactive: vehicles are controlled by an IDM policy, and "The rest of the observations are still replayed in open-loop".
  https://github.com/motional/nuplan-devkit/blob/master/docs/competition.md
- IDM agent parameters:
  - target_velocity 10 m/s, min_gap_to_lead_agent 1.0 m, headway_time 1.5 s, accel_max 1.0 m/s², decel_max 2.0 m/s², radius 100 m ("Only agents within this radius around the ego will be simulated").
  - `open_loop_detections_types: ["PEDESTRIAN","BARRIER","CZONE_SIGN","TRAFFIC_CONE","GENERIC_OBJECT"]`.
  - BICYCLE is not in that list. **[FLAG]** I did not check whether bicycles become IDM agents or are dropped in reactive mode.
  https://github.com/motional/nuplan-devkit/blob/master/nuplan/planning/script/config/simulation/observation/idm_agents_observation.yaml
- Common challenge configuration: "Frequency 10Hz", "Rollout horizon 15s", "Past observation horizon 2s". https://github.com/motional/nuplan-devkit/blob/master/docs/competition.md

**Metrics** (all from https://nuplan-devkit.readthedocs.io/en/latest/metrics_description.html)
- **No at-fault collisions** (multiplier): "A collision is defined as the event of ego's bounding box intersecting another agent's bounding box." The thresholds are max_violation_threshold_vru = 0, _vehicle = 0 and _object = 1. Collision is pure 2D box overlap; there is no damage model.
- **Drivable area compliance** (multiplier): the score is 0 if ego leaves the drivable area by more than max_violation_threshold = 0.3 m, otherwise 1.
- **Ego is making progress** (multiplier): the score is 1 if the progress ratio exceeds min_progress_threshold = 0.2, otherwise 0.
- **TTC within bound**: least_min_ttc = 0.95 s, computed at a time_step_size of 0.1 s over a time_horizon of 3.0 s, assuming each agent keeps its current speed and heading.
- **Ego progress along expert route**: score_progress_threshold = 0.1 m. The ratio is capped to [0, 1] against the expert's progress.
- **Comfort**: min_lon_accel −4.05 m/s², max_lon_accel 2.40 m/s², max_abs_lat_accel 4.89 m/s², max_abs_yaw_accel 1.93 rad/s², max_abs_yaw_rate 0.95 rad/s, max_abs_lon_jerk 4.13 m/s³, max_abs_mag_jerk 8.37 m/s³.
- **Speed limit compliance**: max_overspeed_value_threshold = 2.23 m/s (5 mph).
- **Driving direction compliance**: 1 if travel against the flow stays within 2 m, 0 if it exceeds 6 m, 0.5 otherwise, over a 1 s horizon.
- **Open-loop metrics**: ADE, FDE, AHE, FHE and miss rate, compared at 1 Hz over horizons of 3, 5 and 8 s. Thresholds: ADE/FDE 8 m, heading errors 0.8 rad, miss rate 0.3.
- **Aggregation**, from https://nuplan-devkit.readthedocs.io/en/latest/nuplan_metrics_aggeregation.html
  - Closed-loop score per scenario = ∏(no_at_fault_collisions ∈ {0, 0.5, 1}, drivable_area ∈ {0, 1}, making_progress ∈ {0, 1}) × (5·TTC + 5·progress + 5·driving_direction + 4·speed_limit + 2·comfort) / 21.
  - Open-loop score = 0 if the miss-rate gate fails, otherwise (1·ADE + 1·FDE + 2·AHE + 2·FHE) / 6.
  - The planner score is the mean over scenarios.
  - **[FLAG]** The page lists driving direction compliance as a 0/0.5/1 multiplier in its narrative and as a weight-5 term in its table.
- The abbreviations CLS-NR, CLS-R and OLS for challenges 2, 3 and 1 are community usage, for example the tuPlan Garage README. The devkit docs do not use these terms. https://github.com/autonomousvision/tuplan_garage

**2023 challenge**
- The warm-up and test phases opened 2023-01-30. The competition closed 2023-05-26, winners were announced 2023-06-02, and results were presented at the CVPR 2023 workshop on 2023-06-18. https://nuplan-devkit.readthedocs.io/en/latest/competition.html
- Prizes: USD 10k, 8k and 5k for places 1–3, plus a 5k innovation prize. Ranking used "the mean overall score across all three challenges". Same URL.
- Evaluation server:
  - "Simulation iteration time budget 1s".
  - SimulationContainer: 0 GPU, 2 vCPU, 28 GB RAM. SubmissionContainer: 1 GPU, 8 vCPU, 32 GB RAM.
  https://github.com/motional/nuplan-devkit/blob/master/docs/competition.md

**Scale and speed**
- I found no published simulation speed or real-time factor. Wall-clock per 15 s scenario: not found.
- I found no published maximum agent count. The IDM radius is 100 m (see above).

**Headless**
- Simulation is a Python/Hydra pipeline, and results are inspected in a separate tool: "You can check your results on the nuboard" (interPlan README). https://github.com/mh0797/interPlan
- No source states a headless mode explicitly: not found.

**Motorcycles / mixed traffic**
- `TrackedObjectType` has VEHICLE, PEDESTRIAN, BICYCLE, TRAFFIC_CONE, BARRIER, CZONE_SIGN, GENERIC_OBJECT and EGO. There is no motorcycle class. https://github.com/motional/nuplan-devkit/blob/master/nuplan/common/actor_state/tracked_objects_types.py
- Which class motorcycles are labelled as: not found in any primary source. The 2024 nuPlan paper does not mention motorcycles; its class list is vehicle, pedestrian, generic object, traffic cone, barrier, bicycle and construction zone sign. https://arxiv.org/html/2403.04133v1
- A third-party source (tactics2d docs) says the nuPlan bicycle class "Includes bicycles, motorcycles and tricycles" and the vehicle class "Includes all four or more wheeled vehicles". **[FLAG]** This is not primary and I could not confirm it in nuPlan docs. https://tactics2d.readthedocs.io/en/latest/dataset_support/nuplan/
- Dynamics: the only dynamics models are the ego kinematic bicycle and IDM for background agents. No two-wheeler dynamics.

**License**
- Code: Apache 2.0. https://github.com/motional/nuplan-devkit
- Data: "nuScenes, nuPlan, nuImages, and nuReality Terms of Use — Non-Commercial Use … provided to You under a Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International Public License (CC BY-NC-SA 4.0), with the additional terms included herein". https://motional-nuplan.s3-ap-northeast-1.amazonaws.com/LICENSE
- Motional says commercial licensing is available. **[FLAG]** This comes from a search snippet; I did not fetch the page. https://motional.com/news/nuplan

---

#### 2. tuPlan Garage / PDM ("Parting with Misconceptions…", arXiv 2306.07962) and interPlan

- Dauner, Hallgarten, Geiger and Chitta, CoRL 2023. https://arxiv.org/abs/2306.07962
- How PDM-Closed works (https://arxiv.org/html/2306.07962v2):
  - It runs IDM at 5 target speeds (20–100% of the speed limit) and 3 lateral offsets (−1, 0, +1 m), giving 15 proposals over a 4 s horizon at 10 Hz.
  - Other agents are forecast at constant velocity over 8 s.
  - Each proposal is simulated with an LQR controller and a kinematic bicycle model, then scored with a nuPlan-like metric.
  - The best proposal is extended to 8 s with IDM, and an emergency brake fires if a collision is predicted within 2 s.
- The paper reports "a negative correlation between both evaluation schemes" (open-loop vs closed-loop). https://arxiv.org/html/2306.07962v2
- 2023 challenge result: PDM-Hybrid ranked 1st of 25 teams with Score 90 (CLS-R 93, CLS-NR 93, OLS 83). The score is the mean of the three. https://arxiv.org/html/2306.07962v2
- Val14 benchmark: 100 scenarios per scenario type × 14 types. Some types have fewer than 100, so the total is 1,118. https://arxiv.org/html/2306.07962v2
- PDM-Closed on Val14: CLS-R 92, CLS-NR 93, OLS 42, planner runtime 91 ms. https://github.com/autonomousvision/tuplan_garage
- License: Apache 2.0 ("Copyright 2023 Daniel Dauner, Marcel Hallgarten, Andreas Geiger, and Kashyap Chitta. Licensed under the Apache License, Version 2.0"). It includes nuplan-devkit code. https://github.com/autonomousvision/tuplan_garage/blob/main/LICENSE
- **interPlan** (Hallgarten, Zapata, Stoll, Renz and Zell, arXiv 2404.07569). The paper describes passing accident sites and construction zones as long-tail cases where existing planners fail. **[FLAG]** The paper-level details come from search snippets only. https://arxiv.org/html/2404.07569v2
  - From the README: it "modifies original nuPlan scenarios by augmenting traffic agents quantitiy and behavior and by modifying the navigation target so that lane-changes become necessary".
  - It "is an easy-to-use plugin for nuPlan. Currently it contains 335 diverse scenarios. The official interPlan split comprises 80 scenarios, 10 for each of the types".
  - License: Apache-2.0 (from the GitHub API).
  https://github.com/mh0797/interPlan

---

#### 3. NAVSIM v1 / v2 (autonomousvision/navsim; arXiv 2406.15349; v2 paper arXiv 2506.04218)

**Interface**
- Python devkit. An agent implements `get_sensor_config()` and `compute_trajectory()` and returns a `Trajectory` of BEV poses (x, y, heading). https://github.com/autonomousvision/navsim/blob/main/docs/agents.md
- "The PDM score is evaluated for a horizon of 4 seconds at a frequency of 10Hz." Same URL.

**Observations**
- The agent gets 8 cameras and a merged point cloud from 5 LiDARs, with 2 s of history at 2 Hz (4 frames). It also gets the ego pose, velocity and acceleration, and a discrete driving command (left, straight, right or unknown). https://github.com/autonomousvision/navsim/blob/main/docs/agents.md
- Test frames come without maps, tracks or occupancy. Same URL.

**Open- vs closed-loop**
- v1 is "non-reactive" simulation: "all metrics were computed after a 4-second non-reactive simulation of the planner output: background actors followed their recorded future trajectories, and the ego vehicle moves based on an LQR controller". https://github.com/autonomousvision/navsim/blob/main/docs/metrics.md
- The v1 paper adds that a kinematic bicycle model propagates the ego at 10 Hz, and that agents "are only queried in the initial frame of each scene". https://arxiv.org/html/2406.15349
- v2 "two-stage pseudo closed-loop" simulation, from https://github.com/autonomousvision/navsim/blob/main/docs/metrics.md:
  - Stage 1 scores the initial scene over 4 s.
  - Stage 2 scores pre-computed follow-up scenes that start with lateral or speed offsets.
  - Follow-up scenes are weighted by a Gaussian kernel on their distance to where the planner actually ended stage 1.
  - The stage-1 and stage-2 scores are multiplied.
- v2 synthetic observations are generated with 3D Gaussian Splatting. The v2 paper reports pseudo-simulation correlating with closed-loop at R² = 0.8, against 0.7 for the best open-loop approach. https://arxiv.org/abs/2506.04218
- The repo claims pseudo-simulation needs "6x less compute" than traditional closed-loop simulation, and that leaderboard evaluation takes "approximately 2 hours". https://github.com/autonomousvision/navsim

**Reactive agents**
- v2 adds traffic-agent policies: Log-Replay (non-reactive), Constant-Velocity (for debugging) and IDM (reactive).
- With IDM, "Pedestrians, static objects, and other non-vehicle agents still follow pre-recorded log data".
- The ego stays non-reactive and commits to one plan for the whole horizon.
- Two-stage simulations use reactive agents by default.
https://github.com/autonomousvision/navsim/blob/main/docs/traffic_agents.md

**Metrics**
- PDMS (v1) = NC × DAC × (5·EP + 5·TTC + 2·C) / 12. NC takes values in {0, ½, 1}. The formula is in https://github.com/autonomousvision/navsim/blob/main/docs/metrics.md ; the 5/5/2 weights are stated in https://arxiv.org/html/2406.15349
- EPDMS (v2) = ∏ filter(NC, DAC, DDC, TLC) × weighted average of (EP 5, TTC 5, LK 2, HC 2, EC 2). https://github.com/autonomousvision/navsim/blob/main/docs/metrics.md
  - New terms: LK is lane keeping (disabled at intersections), HC is history comfort, EC is extended comfort (consistency between consecutive frames), DDC is driving direction compliance, TLC is traffic-light compliance.
  - filter: a metric counts as 1.0 for the planner if the human driver also violates it.

**Data / scale**
- OpenScene is nuPlan downsampled to 2 Hz. https://github.com/autonomousvision/navsim/blob/main/docs/splits.md
- Split sizes: trainval sensors over 2000 GB, navtrain 445 GB (300 GB without history), navtest 223 GB. https://github.com/autonomousvision/navsim/blob/main/docs/splits.md
- navtrain has 103k samples and navtest 12k. https://arxiv.org/html/2406.15349
- **[FLAG]** The paper HTML renders the frequency as "22Hz"; the repo docs say 2 Hz.
- 2024 challenge: 143 teams and 463 submissions. https://arxiv.org/html/2406.15349
- v2.2 is the devkit for the 2025 challenge (AGC 2025), with a 2025-05-11 deadline. https://github.com/autonomousvision/navsim

**Collision realism**
- The scorer builds ego polygons from box corners (`coords_array_to_polygon_array`) and queries observed object geometries with `predicate="intersects"`. It imports nuPlan's `CollisionType`. Collision is a 2D polygon overlap test. https://github.com/autonomousvision/navsim/blob/main/navsim/planning/simulation/planner/pdm_planner/scoring/pdm_scorer.py
- NC is 0.5 for static-object collisions. https://arxiv.org/html/2406.15349
- No damage model.

**Motorcycles**
- Inherits nuPlan classes, so there is no motorcycle class.

**License**
- "All assets and code in this repository are under the Apache 2.0 license". Datasets "inherit their own distribution licenses", which for nuPlan/OpenScene means CC BY-NC-SA 4.0 (see §1). https://github.com/autonomousvision/navsim

**Headless**
- No sensors are rendered in v1 evaluation, and evaluation is a batch script. An explicit statement about headless operation: not found.

---

#### 4. Waymax (Waymo): arXiv 2310.08710, waymo-research/waymax

**Interface**
- JAX, "functionally pure initialization and transition functions" in the style of Brax. https://arxiv.org/html/2310.08710
  - It offers a "Gym-like" API, `reset(scenario)` and `step(state, action)`, but the user holds the state.
  - Environment classes are `MultiAgentEnvironment` and `PlanningAgentEnvironment`.
  - It compiles with XLA for CPU, GPU and TPU.
- Install: `pip install git+https://github.com/waymo-research/waymax.git@main#egg=waymo-waymax`. https://github.com/waymo-research/waymax

**Actions / dynamics**
- Delta (Δx, Δy, Δθ) works for all object types. Bicycle (acceleration a, curvature κ) is for vehicles only. Discretized variants of both exist. https://arxiv.org/html/2310.08710
- Repo modules: `bicycle_model.py` (`InvertibleBicycleModel`), `delta.py`, `state_dynamics.py`, `discretizer.py`. https://github.com/waymo-research/waymax/tree/main/waymax/dynamics

**Observations**
- Full simulator state:
  - Dynamic: position, rotation, velocity and box dimensions for vehicles, cyclists and pedestrians, plus traffic-light state.
  - Static: roadgraph points and on-route/off-route paths.
- The default observation transforms everything into the agent's frame. Partial observability needs a custom observation function.
https://arxiv.org/html/2310.08710

**Agents**
- Log playback; IDM agents, which per the paper follow the logged path and use IDM to adjust speed (my paraphrase via the fetch summary, not a verbatim quote); expert agents (inverted actions); plus learned baselines (Wayformer, BC, DQN). https://arxiv.org/html/2310.08710
- Repo agents: `constant_speed`, `expert`, `sim_agent`, `waypoint_following_agent`. https://github.com/waymo-research/waymax/tree/main/waymax/agents
- The repo says Waymax supports "closed-loop simulation for planning and sim agent research". https://github.com/waymo-research/waymax

**Metrics** (https://arxiv.org/html/2310.08710)
- Overlap is binary: objects collide if their 2D top-down bounding boxes overlap at the same timestep. No damage or impulse model.
- Offroad is binary, computed against oriented roadgraph edges.
- Log divergence is ADE to the logged trajectory.
- Kinematic infeasibility triggers above |a| 6 m/s² or |κ| 0.3 m⁻¹.
- Other metrics: route progress ratio and off-route.
- The repo also lists wrong-way. https://github.com/waymo-research/waymax

**Speed** (Table 2, in ms, "the environment controls all objects in the scene (up to 128 as defined in WOD)"; Intel Xeon W-2135 CPU and Nvidia V100 GPU) https://arxiv.org/html/2310.08710

| Env | Device | Batch | Step | Rollout expert (80 steps) |
|---|---|---|---|---|
| Single-agent | CPU | 1 | 131 | 1.0×10⁴ |
| Single-agent | CPU | 16 | 1.7×10³ | 1.4×10⁵ |
| Single-agent | V100 | 1 | 0.75 | 56.2 |
| Single-agent | V100 | 16 | 2.48 | 279 |
| Multi-agent | CPU | 1 | 129 | 1.1×10⁴ |
| Multi-agent | CPU | 16 | 1.1×10³ | 1.6×10⁵ |
| Multi-agent | V100 | 1 | 0.92 | 73.3 |
| Multi-agent | V100 | 16 | 2.86 | OOM |

- "When considering batch size 1 and using a GPU, Waymax achieves over 1000Hz for Step function". https://arxiv.org/html/2310.08710
- "evaluating the full WOD evaluation dataset (44K scenarios) with 8-V100 machine takes less than 2min". Same URL.
- In GPUDrive's tests, Waymax "could not run more than 16 environments in parallel due to Out of Memory (OOM) issues". https://arxiv.org/html/2408.01584
- The paper gives no explicit steps-per-second figure. Steps/s can be derived from the table, but that is my arithmetic, not a cited claim: for example 1 / 0.75 ms ≈ 1333 steps/s single-agent at batch 1.

**Data**
- Waymo Open Motion Dataset (WOMD). Waymax describes "over 250 hours of real driving data", over 100,000 snippets, 7.64M unique objects, 9 s per snippet, and at most 128 objects. https://arxiv.org/html/2310.08710
- **[FLAG]** The WOMD paper says "more than 570 hours" from "over 100,000 scenes", each "20 seconds long at 10 Hz", across 6 US cities. https://arxiv.org/abs/2104.10133
- **[FLAG]** Waymax's text says snippets are "recorded with 0.1 Hz", which reads as a typo for a 0.1 s timestep (10 Hz).

**Motorcycles / mixed traffic**
- The WOMD `Track.ObjectType` enum is TYPE_UNSET, TYPE_VEHICLE, TYPE_PEDESTRIAN, TYPE_CYCLIST, TYPE_OTHER. There is no motorcycle type. https://github.com/waymo-research/waymo-open-dataset/blob/master/src/waymo_open_dataset/protos/scenario.proto
- The Waymo Open Dataset labeling specification says verbatim: "Motorcycles and motorcyclists are labeled as vehicles." A cyclist box covers "a child riding a bicycle, tricycle or toy with wheels", "unicycles, tricycles, and recumbent bicycles" and "large, multi-seat cyclists". Riders of kick scooters, segways and skateboards are labelled as pedestrians. https://github.com/waymo-research/waymo-open-dataset/blob/master/docs/labeling_specifications.md
- **[FLAG]** That spec is written for the Perception dataset's 3D/2D boxes. I found no WOMD-specific statement, so its application to WOMD `TYPE_VEHICLE`/`TYPE_CYCLIST` is my inference. If it applies, motorcycles in WOMD are vehicles: indistinguishable from cars except by box size, and simulated with car dynamics.
- The bicycle dynamics model is for vehicles only, so cyclists use the delta model. https://arxiv.org/html/2310.08710

**License**
- Code: "Waymax License Agreement for Non-Commercial Use" (dated October 17, 2023). https://github.com/waymo-research/waymax/blob/main/LICENSE
- Data: WOMD is under the "Waymo Dataset License Agreement for Non-Commercial Use". The waymo-open-dataset code itself is Apache 2.0, excluding `wdl_limited`. https://github.com/waymo-research/waymo-open-dataset
- Access requires applying to the Waymo Open Dataset and authenticating with gcloud. https://github.com/waymo-research/waymax

**Headless**
- Waymax is a library with no display requirement. No source states this explicitly: not found.

---

#### 5. GPUDrive (Emerge Lab, NYU): arXiv 2408.01584, Emerge-Lab/gpudrive

**Speed claims (exact quotes)**
- Title: "GPUDrive: Data-driven, multi-agent driving simulation at 1 million FPS". https://arxiv.org/html/2408.01584
- Abstract: "capable of generating over a million simulation steps per second". Same URL.
- "GPUDrive runs at over a million steps per second on both consumer-grade and datacenter-class GPUs". Same URL.
- "GPUDrive achieves a peak ASPS of 2.3 million steps, which is 2 to 3 orders of magnitude faster compared to Nocturne". ASPS is defined as "the total number of agents across all worlds in a batch that can be fully stepped in a second". Same URL.
- The GPU model and number of worlds for the 2.3M peak are not stated in the text: not found. The RL experiments ran on "an NVIDIA RTX 4080 or A100". Same URL.
- Nocturne baseline: "the maximum achievable ASPS of Nocturne is 15,000". Same URL.
- Controlled-agent steps per second (CASPS) on a random WOMD subset is "around 200,000". Same URL.
- **[FLAG]** The headline "1M FPS" counts all agents stepped by the simulator alone. End-to-end training is much slower:
  - The paper reports PufferLib PPO at 200K–500K controlled agent steps/s. https://arxiv.org/html/2408.01584
  - The later PufferDrive post describes GPUDrive "end-to-end training throughput (~30K steps/sec)". https://emerge-lab.github.io/PufferDrive/pufferdrive-2.0.html

**Interface**
- C++ on the Madrona ECS engine, compiled to CUDA, with nanobind Python bindings. Provides Gymnasium-style environments for both PyTorch and JAX. https://arxiv.org/html/2408.01584
- `GPUDriveTorchEnv(config, num_worlds, max_cont_agents, data_dir)` with `step_dynamics`, `get_obs`, `get_rewards` and `get_dones`. https://github.com/Emerge-Lab/gpudrive/blob/main/gpudrive/env/README.md
- Requirements: CUDA Toolkit 12.2–12.4 ("We do not support CUDA versions 12.5+"), Python 3.11 or later, CMake 3.24 or later, and Docker with the NVIDIA Container Toolkit. https://github.com/Emerge-Lab/gpudrive
- The optional Madrona viewer needs X11/OpenGL. A CPU-only mode or explicit headless statement: not found.

**Actions / dynamics** (https://github.com/Emerge-Lab/gpudrive/blob/main/gpudrive/env/README.md)
- Dynamics models:
  - Classic: kinematic bicycle as in Nocturne, with acceleration and steering inputs.
  - InvertibleBicycleModel, from Waymax.
  - DeltaLocal (dx, dy, dyaw).
  - StateDynamics: 10-D state set directly.
- Actions are discrete by default: 13 steering values in [−1, 1] × 7 acceleration values in [−3, 3]. A continuous mode is available.

**Observations** (https://github.com/Emerge-Lab/gpudrive/blob/main/gpudrive/env/README.md)
- `ego_state` has 7 features: speed, length, width, goal xy, collision flag and ID.
- `partner_obs` has 11 features per partner. Type codes: 1 vehicle, 2 pedestrian, 3 cyclist.
- `road_map_obs` covers the top-k road points with 13 features each.
- Optional LiDAR.
- The paper describes three modes: radius filter, 360° LiDAR, and a 120° view cone. https://arxiv.org/html/2408.01584

**Scale**
- `kMaxAgentCount = 64` and `episodeLen = 91`. https://github.com/Emerge-Lab/gpudrive/blob/main/src/consts.hpp
- **[FLAG]** The paper's comparison table lists "≥128" multi-agent support and speaks of "hundreds of agents per world". The current code caps agents per world at 64 (`kMaxAgentCount`). https://arxiv.org/html/2408.01584
- Datasets: WOMD with 103,354 scenarios. Across 512 scenes, the mean is about 10.8 controllable agents per scene (standard deviation about 9.3). https://arxiv.org/html/2408.01584
- Hugging Face hosts a mini set (1000 training scenes) and a full set (100k scenes). https://github.com/Emerge-Lab/gpudrive

**Collision realism**
- Collision detection uses a BVH broad phase, then a check that "relies on the objects being represented as convex objects". https://arxiv.org/html/2408.01584
- `collision_behavior: "remove"`, with options "remove", "stop" and "ignore". `remove_non_vehicles: True` is the default. https://github.com/Emerge-Lab/gpudrive/blob/main/gpudrive/env/config.py
- `vehicleLengthScale = 0.7` shrinks vehicles to avoid initial collisions caused by noise in the dataset. https://github.com/Emerge-Lab/gpudrive/blob/main/src/consts.hpp
- No damage model.

**Agent classes**
- Vehicles, cyclists and pedestrians come from WOMD, with no motorcycle class. Under the WOD labeling spec, motorcycles fall under vehicle (see §4). Non-vehicles are removed by default (config above).
- There is no class-specific dynamics model for cyclists or motorcyclists: not found.

**Metrics / RL**
- Goal reached within δ (+1 reward), collision and offroad. A scene counts as "solved" at 95% goal reaching without collision or offroad. https://arxiv.org/html/2408.01584
- Reported training results:
  - About 95% goal reaching on 1000 scenes in about 15–16 h on a single A100.
  - "solving 10 scenarios in less than 3 minutes compared to approximately 10 hours in Nocturne".
  https://arxiv.org/html/2408.01584

**License**
- Code: MIT. https://github.com/Emerge-Lab/gpudrive
- Data: WOMD is non-commercial (see §4). **[FLAG]** GPUDrive's appendix calls the Waymo data Apache 2.0 while also saying it is "available under a non-commercial license". https://arxiv.org/html/2408.01584

---

#### 6. Brief: WOSAC, PufferDrive, Nocturne, and one newer entry

##### Waymo Open Sim Agents Challenge (WOSAC): arXiv 2305.12032
- Task: from 1.1 s of history (11 steps), produce 32 rollouts of 8 s (80 steps at 10 Hz) on WOMD v1.2 test data, for up to 128 agents including the AV. Classes are vehicles, cyclists and pedestrians. https://arxiv.org/html/2305.12032
- Submissions must be autoregressive and closed-loop, and must factorize into an AV policy and an environment simulator. Same URL.
- Metric: the approximate likelihood of the logged future under histograms fit to the 32 samples, combined as a weighted mean of 9 features:
  - Kinematic: linear speed, linear acceleration, angular speed, angular acceleration.
  - Interaction: distance to nearest object, collision, TTC.
  - Map: distance to road edge, offroad.
  - In the 2023 paper, the collision and offroad weights are twice the others; see the 2025 weights below.
  https://arxiv.org/html/2305.12032
- 2025 changes (paraphrased from the challenge page via the fetch summary):
  - A traffic-light violation feature was added.
  - TTC is computed for vehicles only.
  - Kinematic features use smoother estimates.
  - Collision checking uses capsules rather than boxes.
  https://waymo.com/open/challenges/2025/sim-agents/
- 2025 metametric weights, read from the config file:

  | Feature | Weight |
  |---|---|
  | linear_speed | 0.05 |
  | linear_acceleration | 0.05 |
  | angular_speed | 0.05 |
  | angular_acceleration | 0.05 |
  | distance_to_nearest_object | 0.1 |
  | collision_indication | 0.25 |
  | distance_to_road_edge | 0.05 |
  | offroad_indication | 0.25 |
  | time_to_collision | 0.1 |
  | traffic_light_violation | 0.05 |

  https://github.com/waymo-research/waymo-open-dataset/blob/master/src/waymo_open_dataset/wdl_limited/sim_agents_metrics/challenge_2025_sim_agents_config.textproto
- The sim-agents metric code is in `wdl_limited/sim_agents_metrics` under the non-commercial dataset license. https://github.com/waymo-research/waymo-open-dataset

##### PufferDrive (successor to GPUDrive)
- "train agents at 300,000 steps per second on a single GPU" (v2.0). v1.0 "reached ~200,000 steps per second on a single GPU". The figure was measured on "an NVIDIA RTX 4080". https://emerge-lab.github.io/PufferDrive/pufferdrive-2.0.html
- 10,000 WOMD scenarios train in about 15 min, against about 24 h with GPUDrive. **[FLAG]** A different version of the same post says about 2 h. https://emerge-lab.github.io/PufferDrive/pufferdrive-2.0.html vs https://emerge-lab.github.io/PufferDrive/pufferdrive-2.0
- Core written in C with Python bindings, built on PufferLib. https://emerge-lab.github.io/PufferDrive/simulator.html
  - Dynamics: classic kinematic bicycle (dt 0.1 s, wheelbase 0.6 × length), or a jerk model (steering ±0.55 rad, speed 0–20 m/s).
  - `num_agents` defaults to 32 with a maximum of 64; episodes are 91 steps.
  - Can control vehicles only, or vehicles, cyclists and pedestrians.
  - Collision geometry is not described: not found.
- It also supports CARLA maps. https://emerge-lab.github.io/PufferDrive/pufferdrive-2.0.html
- License: MIT. Repo: github.com/Emerge-Lab/PufferDrive, active and last pushed 2026-11-23 (from the GitHub API). https://github.com/Emerge-Lab/PufferDrive
- Whether the simulation step itself runs on CPU or GPU is not stated: not found.

##### Nocturne (Meta AI / NYU): arXiv 2206.09889
- The abstract says "2000+ steps-per-second". https://arxiv.org/pdf/2206.09889
- Appendix F: single-agent SPS is "around 3400". With 10, 20 and 30 non-agent vehicles it is 4543, 4049 and 3497. In multi-agent mode it is an "average per-agent SPS of 452", or "about 3800 frames of experience per-second" at about 8.5 agents per scene. Same URL.
- Hardware for the SPS figures: not stated. RL used 1 V100 and 10 Xeon E5-2698 v4 CPUs. Same URL.
- C++ back end; the repo is driven from Python, though the abstract does not name the bindings. View cone of 120° and 80 m, with ray-cast occlusion. https://arxiv.org/pdf/2206.09889
- Actions are discrete: 6 acceleration values in [−3, 2] m/s², 21 steering values in [−0.7, 0.7] rad, and 5 head-tilt values, fed to a bicycle model. Episodes are 9 s at 0.1 s per step, with 1 s of warm-up and then 80 steps. Same URL.
- Vehicles only: "we remove all pedestrians and cyclists … appropriate modeling of pedestrian and cyclist dynamics is challenging". "A vehicle will also be removed if it collides with any road edge or object". At most 20 vehicles are controlled and the rest replay expert data. Same URL.
- Vehicles are represented as rectangles. Same URL.
- License: code MIT, with portions under the Waymo license. The repo was "archived by the owner on Aug 6, 2025". https://github.com/facebookresearch/nocturne
- **[FLAG]** The Nocturne paper says WOMD is "released under a Apache License 2.0". The current WOD README says the dataset is under the non-commercial agreement. https://arxiv.org/pdf/2206.09889 vs https://github.com/waymo-research/waymo-open-dataset

##### TerraZero (Applied Intuition): arXiv 2607.13028, newer and procedural rather than log-replay
- "1.3M agent-steps per second on a single server-grade GPU". Its C engine runs simulation on the CPU and policy inference on the GPU over a zero-copy path. It uses logged data only for map geometry, filled with randomized rule-based road users, and supports heterogeneous agents and multiple dynamics models. https://arxiv.org/abs/2607.13028
- It claims to top val14 and interPlan with one RL-only checkpoint; the abstract gives no numbers. Same URL.
- Only the abstract was read; the full text was not checked.

---

#### Cross-cutting takeaways (each restated from the cited facts above)

- **Collision realism.** Every system detects collisions as geometric overlap of 2D shapes:
  - nuPlan: bounding boxes.
  - NAVSIM: polygons built from box corners.
  - Waymax: 2D boxes.
  - GPUDrive: convex shapes.
  - WOSAC 2025: capsules.
  - Responses are binary or ternary scores, or removing/stopping/ignoring the agent.
  - No system models crush, impulse or damage.
- **Motorcycles.** No dataset here has a motorcycle agent class. nuPlan has vehicle, pedestrian and bicycle; WOMD has vehicle, pedestrian, cyclist and other.
  - Waymo's labeling spec puts motorcycles and motorcyclists under vehicle. Its application to WOMD is inferred.
  - For nuPlan, only a third-party source says motorcycles fall under bicycle.
  - Among the systems whose docs and code I checked (nuPlan, NAVSIM, Waymax, GPUDrive, Nocturne, PufferDrive), none has a motorcycle-specific dynamics model.
  - Nocturne removes pedestrians and cyclists, and GPUDrive removes non-vehicles by default.
  - TerraZero's abstract claims "heterogeneous agents" and "multiple dynamics models" but gives no details: not verified.
- **Reactive agents.** nuPlan and NAVSIM v2 use log replay or IDM; Waymax uses log replay or IDM along the logged path. Learned sim agents are a separate track (WOSAC).
- **Speed.** Cited throughput figures:
  - nuPlan: not found.
  - Waymax: 0.75 ms per step on V100 at batch 1 ("over 1000Hz").
  - Nocturne: about 3400 single-agent SPS.
  - GPUDrive: 2.3M peak agent-steps/s, simulator only.
  - PufferDrive: 300K training steps/s on an RTX 4080.
  - TerraZero: 1.3M agent-steps/s.
  - These metrics are not comparable to each other: agent-steps vs env-steps, and simulator-only vs training throughput.
- **Licenses.** Code licenses:
  - nuplan-devkit and NAVSIM: Apache 2.0.
  - GPUDrive, PufferDrive and Nocturne: MIT.
  - Waymax: non-commercial.
  - Data licenses are all non-commercial: nuPlan/OpenScene under CC BY-NC-SA 4.0 with added terms, WOMD under the Waymo non-commercial agreement.


## Appendix C: highway-env, MetaDrive, ScenarioNet, SMARTS, learned reactive agents, motorcycles, crash severity

### Survey: lightweight RL / reactive-traffic driving simulators (web, primary sources)

Compiled 2026-11-24. Each fact is followed by its source. "not found" means I looked in the cited primary sources and the item was not there. Where I read source code instead of docs, the code URL is given. Repo metadata (license, last push) comes from the GitHub REST API (`gh api repos/<owner>/<repo>`), checked 2026-11-24.

---

#### 1. highway-env (Farama-Foundation/HighwayEnv)

- **Interface:** Gymnasium. `gym.make("highway-v0", config={...}, render_mode="human")` with the standard reset/step loop. https://github.com/Farama-Foundation/HighwayEnv
- **Environments:** highway, intersection, exit, lane-keeping, merge, parking, racetrack, roundabout, two-way, u-turn. Some have fast, continuous, multi-agent and other variants. https://github.com/Farama-Foundation/HighwayEnv
- **highway-v0 defaults:** `lanes_count: 4`, `vehicles_count: 50`, `duration: 40` [s], `simulation_frequency: 15` [Hz], `policy_frequency: 1` [Hz], `collision_reward: -1`, `high_speed_reward: 0.4`, `reward_speed_range: [20, 30]` m/s. https://highway-env.farama.org/environments/highway/
- **Speed:** The only figure is that `highway-fast-v0` is "A faster (x15 speedup) variant" of highway. https://highway-env.farama.org/environments/highway/ **Absolute FPS or steps/s: not found.**
- **Observation types:**
  - Kinematics: V×F, ego in the first row, default features presence/x/y/vx/vy.
  - Grayscale: W×H stacked images.
  - OccupancyGrid: W×H×F.
  - TimeToCollision: V×L×H, 1 s bins.
  - Lidar: cells×2 (distance, relative velocity).
  - Also KinematicsGoal and ExitObservation.
  - Source: https://highway-env.farama.org/observations/
- **Action types:**
  - ContinuousAction: throttle and/or steering.
  - DiscreteAction: uniform quantization of the continuous action.
  - DiscreteMetaAction: 0 LANE_LEFT, 1 IDLE, 2 LANE_RIGHT, 3 FASTER, 4 SLOWER, on top of speed and steering controllers.
  - Source: https://highway-env.farama.org/actions/
- **Ego dynamics:** "a modified bicycle model" (kinematic, with slip angle β = arctan(½ tan δ)). https://highway-env.farama.org/dynamics/vehicle/kinematics/
- **Background vehicles:** IDM longitudinal (ACC_MAX 6.0, COMFORT_ACC_MAX 3.0, COMFORT_ACC_MIN −5.0, DISTANCE_WANTED 10.0, TIME_WANTED 1.5, DELTA 4.0) and MOBIL lane changes (POLITENESS, LANE_CHANGE_MIN_ACC_GAIN and LANE_CHANGE_MAX_BRAKING_IMPOSED are named, but the docs page gives no values). https://highway-env.farama.org/dynamics/vehicle/behavior/
- **Open vs closed loop:** closed-loop, with reactive rule-based traffic. No log replay in the core environments (not found in the docs pages fetched).
- **Collision realism:** binary.
  - Polygons that overlap set `crashed = True` on both objects, and an `impact` vector, which is a geometric separating translation, is applied to position. https://github.com/Farama-Foundation/HighwayEnv/blob/main/highway_env/vehicle/objects.py
  - Once crashed, "the actions are overridden with erratic steering and braking until complete stop." https://highway-env.farama.org/dynamics/vehicle/kinematics/
  - Fixed default vehicle size `LENGTH = 5.0`, `WIDTH = 2.0`, `MAX_SPEED = 40.0`. https://github.com/Farama-Foundation/HighwayEnv/blob/main/highway_env/vehicle/kinematics.py
  - No mass, delta-v or damage model was found.
- **Motorcycles / mixed traffic:** GitHub code search for "motorcycle" in the repo returned no hits (my search, 2026-11-24). **Not supported as far as found.**
- **Headless:** rendering is chosen through `render_mode`. No explicit headless or offscreen section was found on the pages fetched (**unverified**).
- **Platforms:** Linux/macOS primary, Windows best-effort. https://github.com/Farama-Foundation/HighwayEnv
- **License:** MIT. Last push 2026-11-23 (GitHub API).

#### 2. MetaDrive (arXiv 2109.12674; metadriverse/metadrive)

- **Paper:** "MetaDrive: Composing Diverse Driving Scenarios for Generalizable Reinforcement Learning". The arXiv listing names no venue (cs.LG, v3 16 Jul 2022). https://arxiv.org/abs/2109.12674
- **Procedural generation plus real-data import:** "can generate an infinite number of diverse driving scenarios from both the procedural generation and the real data importing." https://arxiv.org/abs/2109.12674
- **Speed claims (these differ by source; each string was confirmed verbatim from the raw README or docs HTML):**
  - Paper: "a single MetaDrive instance with 100 MB size can run realistic physical simulation up to 300 FPS on a standard PC", and "300 FPS in the single-agent environment with 10 rule-based traffic vehicles and 60 FPS in the multi-agent environment with 40 RL agents." https://arxiv.org/pdf/2109.12674v3
  - GitHub README: "It can run up to +1000 FPS on a standard PC." https://github.com/metadriverse/metadrive
  - Docs: "It can run up to 1,500 FPS on a standard PC" and "It can run at +2000FPS at MacBook Pro." https://metadrive-simulator.readthedocs.io/en/latest/
  - Hardware for "standard PC": **not found.** Whether rendering was on during these measurements: **not found.**
- **Parallel instances:** compatible with RLLib/SB3, "which can launch more than 100 instances to generate batch data in parallel." https://arxiv.org/pdf/2109.12674v3
- **Engine:** Panda3D rendering plus Bullet physics. https://arxiv.org/pdf/2109.12674v3
- **Interface:** Gymnasium format (README), and the paper says "OpenAI Gym API". https://github.com/metadriverse/metadrive , https://arxiv.org/pdf/2109.12674v3
- **Observations:**
  - LidarStateObservation is the default. The example shape is (259,): 240 lasers single-agent, 70 multi-agent, 50 m radius.
  - ImageStateObservation, e.g. (100,200,3,3).
  - TopDownObservation [84,84,5].
  - Source: https://metadrive-simulator.readthedocs.io/en/latest/obs.html
- **Sensors:** "point cloud, RGB/Depth/Semantic images" (README). https://github.com/metadriverse/metadrive
- **Actions:** continuous, "bounded by `[-1, 1]`", or `discrete_action=True`. https://metadrive-simulator.readthedocs.io/en/latest/action.html
- **Headless:**
  - Offscreen image rendering is supported, but the docs say "make sure the offscreen rendering is working in your machine".
  - `image_on_cuda=True` is claimed to give "10x faster rollout efficiency".
  - State-only observations with `use_render=False`.
  - Source: https://metadrive-simulator.readthedocs.io/en/latest/obs.html
- **Background traffic:**
  - PG maps: "IDM Traffic Manager is the default traffic manager ... so they are responsive to the target vehicles."
  - Real maps (Argoverse/Waymo): Replay Traffic Manager ("strictly reproduce the trajectories ... without any reaction"), or IDM synced to the first log frame and then reactive.
  - Source: https://arxiv.org/pdf/2109.12674v3
- **Collision realism:** binary termination flags.
  - Defaults: `crash_vehicle_done=True`, `crash_object_done=True`, `crash_human_done=True`, `crash_vehicle_penalty=5.0`, `crash_vehicle_cost=1.0`.
  - TerminationState covers CRASH_VEHICLE/OBJECT/BUILDING/HUMAN/SIDEWALK.
  - Source: https://github.com/metadriverse/metadrive/blob/main/metadrive/envs/metadrive_env.py
  - Bullet does resolve the contacts physically, but no delta-v or injury metric was found.
- **Two-wheelers:**
  - A `Cyclist` traffic participant exists: MASS 80 kg, 1.75×0.4 m Bullet box. https://github.com/metadriverse/metadrive/blob/main/metadrive/component/traffic_participants/cyclist.py
  - The constants file groups "cyclist and motorcycle" under CYCLIST for color only. https://github.com/metadriverse/metadrive/blob/main/metadrive/constants.py
  - No motorcycle vehicle class was found. No lane-splitting behavior was found.
- **Scale:** multi-agent tasks with 10–40 agents ("60 FPS with 40 agents"). https://arxiv.org/pdf/2109.12674v3 Max map km: **not found.**
- **License:** Apache-2.0. Last push 2026-10-16 (GitHub API). Platforms Linux/Windows/macOS (README).

#### 3. ScenarioNet (arXiv 2306.12241; metadriverse/scenarionet)

- **Venue:** "37th Conference on Neural Information Processing Systems (NeurIPS 2023) Track on Datasets and Benchmarks" (paper footer). https://arxiv.org/pdf/2306.12241
- **Datasets:**
  - The paper lists "Waymo, nuScenes, Lyft L5, Argoverse, and nuPlan" in a unified scenario description format. https://arxiv.org/pdf/2306.12241
  - The README lists Waymo, nuPlan, nuScenes, l5, plus procedurally generated (PG) and safety-critical sets. It does not mention Argoverse. https://github.com/metadriverse/scenarionet
  - The paper is also inconsistent with itself. Its converter list reads "we provide data converters for parsing data from Waymo, nuPlan, nuScenes, L5, and procedurally generated dataset", with no Argoverse. https://arxiv.org/pdf/2306.12241 So Argoverse support is **unverified**.
- **Simulator:** scenarios are "replayed and interacted with ... in MetaDrive simulator". https://arxiv.org/abs/2306.12241
- **Replay vs reactive:**
  - "vehicles can be controlled by either the ReplayPolicy to replay logged trajectories or the IDMPolicy to not only replay but react to other objects. The IDMPolicy enables closed-loop simulation..."
  - "by assigning the EnvInputPolicy to traffic vehicles, the task can be turned into a multi-agent setting."
  - In the RL experiments: "Traffic vehicles behind the ego car are controlled by IDMPolicy to achieve closed-loop training."
  - Source: https://arxiv.org/pdf/2306.12241
- **Scale:**
  - nuPlan (Boston split only): "50,261 20-second scenarios". The appendix says nuPlan "V.1.0 version data ... contains approximately 50,000 scenarios" after filtering.
  - 50,000 PG scenarios.
  - Waymo scenario count: **not found** in my grep.
  - RL train splits of 40,000 scenarios and test splits of 5,000.
  - Source: https://arxiv.org/pdf/2306.12241
- **Speed:** "an improvement from 11 FPS to 300 FPS when simulating a 1920x1080 image" (CUDA–OpenGL bridge, rendering). https://arxiv.org/pdf/2306.12241 Physics-only FPS: **not found** in ScenarioNet itself.
- **Collision:** a reward penalty only. "Pcollision = 2 when colliding with a human or vehicle and Pcollision = 0.5 for colliding with an [object]". https://arxiv.org/pdf/2306.12241 No severity metric.
- **Motorcycles:** grep of the paper text for "motorcycl" returned no hits.
- **License:** Apache-2.0 (README and GitHub API).

#### 4. SMARTS (arXiv 2010.09776; huawei-noah/SMARTS)

- **Venue:** CoRL 2020 ("Paper accepted to CoRL 2020", arXiv comment). https://arxiv.org/abs/2010.09776
- **Background traffic:** "SMARTS currently supports SUMO as a background traffic provider", and "may also be adapted to work with Aimsun Next or Berkeley Flow." https://arxiv.org/pdf/2010.09776
- **Physics:** "utilizes the Bullet physics engine and supplements it with vehicle-specific dynamics and controllers." Control interfaces are "throttle-brake-steering, trajectory tracking, and lane following". https://arxiv.org/pdf/2010.09776
- **Social agents and Zoo:**
  - "the Social Agent Zoo, which collects social agents that are used to control social vehicles."
  - "Bubbles" hand vehicles over from the SUMO traffic provider to Zoo agents, and social agents run in separate processes, possibly on remote machines.
  - Source: https://arxiv.org/pdf/2010.09776
- **Observations:** "a configurable subset of available sensor types that include dynamic object list, bird's-eye view occupancy grid maps and RGB images, ego vehicle states, and road structure", with built-in adapters to tensors. https://arxiv.org/pdf/2010.09776
- **Controllers/actions:** ContinuousController, ActuatorDynamicController, TrajectoryTrackingController, LaneFollowingController. The action space depends on the controller (paper App. C). https://arxiv.org/pdf/2010.09776
- **Interface:** "we follow the standard OpenAI Gym" API. The paper's feature figure lists "Headless mode" and "SUMO integration". The visualizer is Envision. https://arxiv.org/pdf/2010.09776 , https://github.com/huawei-noah/SMARTS
- **Metrics:**
  - "Collision rate: # of collisions over # of episodes", plus completion, behavior-distribution and game-theoretic metrics.
  - The raw reward is distance travelled along the route.
  - Source: https://arxiv.org/pdf/2010.09776
  - No severity metric.
- **Motorcycles:**
  - A `"motorcycle"` VehicleConfig exists with dimensions length 2.5, width 1, height 1.4. https://github.com/huawei-noah/SMARTS/blob/master/smarts/core/vehicle_state.py
  - Traffic-history import maps NGSIM/INTERACTION type "1=motorcycle". https://github.com/huawei-noah/SMARTS/blob/master/smarts/core/traffic_history.py
  - **SUMO sublane is disabled by default in SMARTS.** The SUMO launch args contain `# "--lateral-resolution=100",  # smooth lane changes` commented out, next to the note that `--lateral-resolution` "causes lane change crashes as of SUMO 1.6.0". https://github.com/huawei-noah/SMARTS/blob/master/smarts/core/sumo_traffic_simulation.py So lane-splitting motorcycles are not available out of the box. Whether motorcycles get distinct dynamics: **not found.**
- **Speed:** **not found** in the paper or README.
- **License and status:** MIT. Last push 2025-01-31 (GitHub API), not archived. No deprecation notice was found; whether it is still maintained is **not verified**.

#### 5. Learned reactive-agent simulators

##### InterSim (arXiv 2210.14413)
- **Venue and code:** IROS 2022. "Code and demo available at paper website" (arXiv comment). https://arxiv.org/abs/2210.14413
- **Method:** "Given a test plan trajectory from the ego agent, InterSim reasons about the interaction relations ... and generates realistic trajectories for each environment agent." https://arxiv.org/abs/2210.14413
- **Setup:** WOMD interactive validation set of 42,318 scenarios, 1 s history, simulates "the next 8 seconds", simulation frequency 2 Hz. https://arxiv.org/pdf/2210.14413
- **Metrics:** collision rate is "colliding agent pairs divided by the number of simulated agents", split into front, side and rear collisions. Progress is distance per agent. https://arxiv.org/pdf/2210.14413
- **Software:**
  - "runs on pure Python with NO C/C++, NO ROS, and NO CARLA". Supports WOMD and nuPlan. Pins `gym==0.18.3`.
  - Mode 1 is "batch simulation without per step visualization" (headless). Mode 0 needs a monitor.
  - Source: https://github.com/Tsinghua-MARS-Lab/InterSim
- **License:** MIT (GitHub API). Last push 2023-10-23.
- **Speed:** **not found.**

##### TrafficSim (arXiv 2101.06557)
- **Venue:** CVPR 2021, pp. 10400–10409. https://openaccess.thecvf.com/content/CVPR2021/html/Suo_TrafficSim_Learning_To_Simulate_Realistic_Multi-Agent_Behaviors_CVPR_2021_paper.html
- **Method:** an "implicit latent variable model to parameterize a joint actor policy that generates socially-consistent plans for all actors". It is trained by unrolling through "fully differentiable simulation", with a common-sense collision loss. https://arxiv.org/abs/2101.06557
- **Data:** ATG4D (Uber ATG in-house dataset; I found no public release, but that is my inference): 6,500 snippets of 25 s each, ROI 140 m × 80 m, δt = 0.5 s (2 Hz). https://arxiv.org/pdf/2101.06557
- **Metric:** scenario collision rate (SCR), "Two actors are considered in collision if the overlap between their bounding boxes ... is higher than a small IOU threshold." https://arxiv.org/pdf/2101.06557
- **Code:** no code link in the paper text (my grep of the arXiv PDF). **Public code not found.**

##### TrafficBots (arXiv 2303.04116)
- **Venue:** ICRA 2023. https://arxiv.org/abs/2303.04116
- **Method:** a multi-agent policy with per-agent destination and a "time-invariant latent personality". It is framed as a world model and trained on WOMD. https://arxiv.org/abs/2303.04116
- **Repo:** "We use 6 NVIDIA RTX 2080Ti for training ... at least 5 days to converge". It contains only the WOMD motion-prediction experiments. https://github.com/zhejz/TrafficBots
- **License:** CC BY-NC 4.0 (LICENSE file). https://github.com/zhejz/TrafficBots

##### Waymo Open Sim Agents Challenge (WOSAC; arXiv 2305.12032)
- **Venue:** NeurIPS 2023 Datasets and Benchmarks. https://arxiv.org/abs/2305.12032
- **Task rules:** sim agents must be autoregressive at 10 Hz. Metrics are computed from "32 submitted samples of agent futures" (K = 32). Submissions must simulate "all three WOMD object types (vehicles, cyclists, and pedestrians)". https://arxiv.org/pdf/2305.12032
- **Metrics:** NLLs over 9 measurements: speed, acceleration, angular speed, angular acceleration, distance to nearest object, collisions, TTC, distance to road edge, road departures. Collision is a likelihood feature, not a severity measure. https://arxiv.org/pdf/2305.12032

##### Related JAX/GPU data-driven simulators
- **Waymax (arXiv 2310.08710):**
  - "runs entirely on hardware accelerators such as TPUs/GPUs". Uses WOMD. Behavior models are log replay, IDM, and learned. https://arxiv.org/abs/2310.08710
  - "The collision metric is a binary metric ... if the 2D top-down view of their bounding boxes overlap". https://arxiv.org/pdf/2310.08710
  - Table 2 runtime, in ms, with "the environment controls all objects in the scene (up to 128 as defined in WOD)". Values below are read with `pdftotext -layout`:
    - Single-agent env, GPU-v100, batch size 1: Reset 0.58, Step 0.75, Transition 0.47, Metrics 0.21, Rollout Expert 56.2.
    - Same, batch size 16: Step 2.48, Rollout 279.
    - Same, CPU, batch size 1: Step 131.
    - Source: https://arxiv.org/pdf/2310.08710
  - License: "Waymax License Agreement for Non-Commercial Use". https://github.com/waymo-research/waymax
- **GPUDrive (arXiv 2408.01584, ICLR 2025):** "capable of generating over a million simulation steps per second", built on the Madrona engine with C++/CUDA and a Python API, using WOMD. https://arxiv.org/abs/2408.01584 License MIT (GitHub API, Emerge-Lab/gpudrive).
- **Nocturne (arXiv 2206.09889):** 2D, partial observability, "run at over 2000 steps-per-second". https://arxiv.org/abs/2206.09889
- **PufferDrive 2.0:**
  - "train agents at 300,000 steps per second on a single GPU". The benchmark table gives 320,000 steps/s on an RTX 4080. https://emerge-lab.github.io/PufferDrive/pufferdrive-2.0.html
  - Long horizon: "reach goals indefinitely on large CARLA maps". The page does not say whether the CARLA runtime is needed; that it uses only the maps is my inference. https://emerge-lab.github.io/PufferDrive/pufferdrive-2.0.html
  - License MIT (GitHub API, Emerge-Lab/PufferDrive).

#### 6. Long-horizon / freeway CARLA-free benchmarks; motorcycles and mixed traffic

##### Long-horizon / freeway
- **No CARLA-free benchmark found that is specifically for long-distance freeway driving.** The closest candidates:
  - highway-env highway-v0. Default episode is 40 s (configurable), on a straight multi-lane road. https://highway-env.farama.org/environments/highway/
  - PufferDrive "indefinitely" goal-reaching on large CARLA *maps*, which are urban. https://emerge-lab.github.io/PufferDrive/pufferdrive-2.0.html
  - TorchDriveEnv (arXiv 2405.04491): "a lightweight reinforcement learning benchmark programmed entirely in Python". It follows the "Open-AI gym environment standard" and includes a "Crowded Highway" scenario. Its NPCs come via a "state of the art commercial (free and low cost academic licensing available) API". The author affiliation is Inverted AI, but the text I saw does not name the API's vendor. https://arxiv.org/abs/2405.04491 , https://arxiv.org/pdf/2405.04491
- **nuPlan for reference:** 1282 h of data. Closed-loop reactive agents are IDM for vehicles only, and "Vulnerable Road Users (VRUs) are replayed from the log". https://arxiv.org/pdf/2403.04133 The scenarios are short urban snippets, not freeway runs (max scenario length **not checked**).
- Long-route evaluation such as CARLA longest6 (1–2 km routes) exists only in CARLA (search result: https://arxiv.org/html/2504.17838v1). I did not verify it beyond the search snippet.

##### Motorcycles / two-wheelers / lane-splitting
- **SUMO sublane model:**
  - It can simulate "multiple 2-wheeled vehicles driving in parallel on a single lane", "vehicles overtaking a bicycle on a single lane", and "formation of virtual lanes in dense traffic".
  - It is enabled with `--lateral-resolution`, and "SL2015 is automatically used". The resolution should match "the least wide vehicle being simulated (i.e. motorcycles)". Gaps are set by `latAlignment` and `minGapLat`.
  - Cost: "The smaller the value of --lateral-resolution, the higher the running time."
  - Source: https://sumo.dlr.de/docs/Simulation/SublaneModel.html
  - SUMO is EPL-2.0 (GitHub API).
- **Izadi, Gholamhosseinian, Seitz (2021), J. Transportation Technologies 11(3):426–435:** evaluate six SUMO motorcycle mobility scenarios (sublane, lane change, normal, accel/decel, incident, density). SL2015 is used "to support the mobility of motorcycles in a shared lane". The sublane setup divides "each lane ... into two 2-meter sublanes". https://www.db-thueringen.de/servlets/MCRFileNodeServlet/dbt_derivate_00056130/2160-0481_11_2021_3_426-435.pdf (CC BY 4.0). They do not test against an AV planner.
- **SMARTS:** motorcycle vehicle type exists (see section 4). It is the only RL platform in this list where I found an explicit motorcycle type. SUMO's sublane mode, which lane-splitting needs, is commented out of SMARTS' default SUMO launch (see section 4).
- **SUMMIT (arXiv 1911.04074):** an extension *of CARLA*, so it is not CARLA-free. It motivates heterogeneous traffic ("Cars, buses, bicycles, and motorcycles have different geometry, kinematics, and dynamics") using the Context-GAMMA crowd model. https://arxiv.org/pdf/1911.04074
- **WOMD-based simulators:** WOSAC requires "vehicles, cyclists, and pedestrians", with no separate motorcycle class. https://arxiv.org/pdf/2305.12032 Waymax covers "the autonomous vehicle (AV), other vehicles, pedestrians, and cyclists". https://arxiv.org/pdf/2310.08710 GPUDrive and ScenarioNet agent classes: not checked.
- **Lane-splitting specifically:** in about 4 web searches I found no open RL or AV simulator with a lane-splitting or filtering motorcycle model. That is a "not found in this search", not proof that none exists. Related hits:
  - arXiv 1605.06462 (abstract read): "a minimalist agent-based model to analyze the interaction of road users" with and without motorcyclists riding between lanes, based on Venezuelan traffic. There is no AV and no released simulator was mentioned. https://arxiv.org/abs/1605.06462
  - Wei, Ma, Chen, Wong (2025), "Risk-aware motorcycle interaction in mixed traffic flow via deep reinforcement learning", Computer Animation and Virtual Worlds, DOI 10.1002/cav.70161. An RL ego-motorcycle in mixed traffic, oriented to animation. **Search-snippet only, not read.** https://www.citedrive.com/en/discovery/riskaware-motorcycle-interaction-in-mixed-traffic-flow-via-deep-reinforcement-learning/
  - arXiv 1903.08606, "Single-step Options for Adversary Driving". The search snippet said its simulator has car and motorcycle types (motorcycle 0.6 m × 1.5 m), but the abstract I fetched does not mention motorcycles. **Unverified.** https://arxiv.org/abs/1903.08606
  - arXiv 2501.01189, lane-free CAV/HDV ring-road microsimulation. The abstract mentions no motorcycles. https://arxiv.org/abs/2501.01189
  - CommonRoad 2024 motion-planning competition: highway and urban scenarios "including passenger cars, buses, and bicycles" (search snippet). **Not read.** https://arxiv.org/html/2512.19564

#### 7. Crash severity / injury / delta-v instead of binary collision

- **Binary collision is the norm:** highway-env, MetaDrive, ScenarioNet, SMARTS, Waymax, InterSim and TrafficSim all use binary overlap or termination (sources above).
- **nuPlan:**
  - The paper's Table II gives the "No at-fault collisions" multiplier values {0, 0.5, 1}. https://arxiv.org/pdf/2403.04133 My fetch of the devkit docs (summarized by a fetcher) did not reproduce a 0.5 level for this metric. **Discrepancy unresolved.**
  - The devkit docs classify collisions as STOPPED_EGO, STOPPED_TRACK, ACTIVE_FRONT, ACTIVE_REAR and ACTIVE_LATERAL, and by VRU/vehicle/object, with thresholds 0/0/1.
  - For at-fault collisions, "kinematic energy of collision ... is calculated based on the loss of velocity during the collision", reported in m/s as min/max/mean. This is reported, not scored.
  - Source: https://nuplan-devkit.readthedocs.io/en/latest/metrics_description.html
- **Waymo CAT (arXiv 2212.08148):**
  - Serious-injury metric from an "impulse-momentum based collision model and omni-directional injury risk model (McMurry et al., 2021)", output p(MAIS3+).
  - Thresholds: p(MAIS3+) ≥ 5% for vehicle-to-vehicle, ≥ 1.5% for child pedestrians, ≥ 10% for other pedestrians, cyclists and motorcyclists. The paper notes ISO 26262 uses p(MAIS3+) ≥ 10% for S2.
  - Source: https://arxiv.org/pdf/2212.08148
  - This is proprietary simulation, not an open benchmark.
- **"Human-like autonomy emerges from self-play and a pinch of human data" (arXiv 2606.19370, CoRL 2026):**
  - Open-source code, on PufferDrive 2.0 (390k SPS on an RTX 5090).
  - Delta-v per at-fault collision: Δv_i = m_j/(m_i+m_j)·(1+e)·[(v_j − v_i)·n̂]₊ with e = 0.1. Masses are proxied from footprint, anchored at 1500 kg for a 4.5×1.8 m sedan, 75 kg for pedestrians and 90 kg for cyclists.
  - Results: mean Δv 2.10 to 1.78 m/s. Share of collisions above 15 mph: 23.3% to 2.0%.
  - Source: https://arxiv.org/pdf/2606.19370
  - This is the only *open* RL driving work I found with a delta-v severity metric.
- **Waymo maximum-injury-potential methodology:** counterfactual impulse-momentum delta-V plus injury risk function. https://waymo.com/research/methodology-for-determining-maximum-injury-potenti (seen only in search results, **not read**; the URL may be truncated).
- **Importance-sampling lane-change evaluation (arXiv 1605.04965):** estimates "conflicts, crashes and injuries" with an accelerated rate "around 2,000 to 20,000". https://arxiv.org/abs/1605.04965 The injury model details were not read.
- **ISO 34502:2022:** scenario-based safety evaluation framework for ADS on limited-access highways. Its severity criteria sit behind the paywall: **not found.** https://www.iso.org/standard/78951.html
- **Euro NCAP:** not covered. No primary source was fetched.

#### Summary table (✓ = confirmed in cited source; ✗ = looked, not found; ? = not checked)

| System | API | Traffic | Log replay | Speed (exact cited) | Headless | Motorcycle | Collision | License |
|---|---|---|---|---|---|---|---|---|
| highway-env | Gymnasium | IDM+MOBIL reactive | ? | "x15 speedup" (fast variant), abs ✗ | ? | ✗ (code search) | binary | MIT |
| MetaDrive | Gymnasium | IDM reactive / replay | ✓ | 300 FPS (paper) / +1000 (README) / 1,500 (docs) | ✓ offscreen | ✗ (cyclist only, code search) | binary flags | Apache-2.0 |
| ScenarioNet | via MetaDrive | ReplayPolicy / IDMPolicy | ✓ | render 11→300 FPS | ✓ (via MetaDrive) | ✗ (paper grep) | penalty | Apache-2.0 |
| SMARTS | Gym | SUMO + Social Zoo | ✓ (NGSIM/INTERACTION history) | ✗ | ✓ "Headless mode" | ✓ type exists; sublane off | binary rate | MIT |
| InterSim | Python (gym 0.18.3) | learned relation-based | base is log | ✗ | ✓ batch mode | ✗ (paper grep) | front/side/rear rate | MIT |
| TrafficSim | n/a (no code found) | learned joint policy | — | ✗ | — | ✗ (paper grep) | SCR (IoU) | — |
| TrafficBots | research code | learned | — | ✗ | ? | ? | ? | CC BY-NC 4.0 |
| Waymax | JAX | replay/IDM/learned | ✓ | GPU-v100 step 0.75 ms (BS-1) | ? | ✗ (paper grep) | binary | non-commercial |
| GPUDrive | Python/C++/CUDA | data-driven (WOMD) | ? | ">a million simulation steps per second" | ? | ? | ? | MIT |
| PufferDrive 2.0 | PufferLib | WOMD scenarios (policy type ?) | ? | 300k SPS (single GPU), 320k on RTX 4080 | ? | ? | Δv used in 2606.19370 | MIT |

Motorcycle "paper grep" means `grep -i motorcycl` over the pdftotext output returned nothing. Only the SUMMIT, Izadi and Waymo CAT texts matched.

#### Unverifiable / flagged items
- MetaDrive's FPS figures disagree across paper, README and docs (300 / +1000 / 1,500 / +2000 on a MacBook), and no hardware is specified.
- highway-env has no absolute steps/s figure, and headless use was not confirmed from the docs.
- ScenarioNet's Argoverse support is inconsistent within the paper and absent from the README.
- SMARTS motorcycle dynamics: not verified. Sublane is off by default (code comment). No speed numbers were found.
- Waymax runtime values were read from layout-extracted PDF text; spot-check against the PDF before quoting.
- nuPlan's {0, 0.5, 1} at-fault multiplier (paper) vs the docs fetch: unresolved.
- Search-only, not read: the Waymo injury-potential page, the CAVW 2025 motorcycle RL paper, and the CommonRoad 2024 report.
- ISO 34502 and Euro NCAP severity criteria were not obtained.
- Several highway-env and MetaDrive doc facts came through a summarizing fetcher. The FPS strings were re-verified from raw HTML or the README; the others were not.

