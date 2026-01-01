# v0.6 sandbox probe: what the C++ core does with the four sandbox scenes (Task 3)

Date: 2026-12-08 (the plan is dated 2026-12-09). First written on branch `v06-t3`; **revised on `v06-t3b` (from `v06` at ab8bc2c)** after two coordinator decisions: the crash scene goes through the core's action channel, and narrow stretches use `single_lane_sections`. Sections 1, 2 and 4 are the revised ones. Plan: `docs/superpowers/plans/2026-12-09-v06-sandbox-cpp.md`, Task 3. Rows below come from `research/v06/probe-sandbox.mjs` (run under `thermal-run 12 82`, one process at a time); the scripts and the package exporter are in the branch.

Core: the v0.5 integration build, `JUNCTION_CORE_CLI=.../v05/.verification/v05/nbuild/junction_core_cli` (byte-identical to T0). Seeds 1, 2, 3 (K-13), 600 s (K-14), stall = 300 s without a completed vehicle (K-12). A "completed vehicle" is a `despawn` event of a non-pedestrian. No value was chosen after seeing a run; the exporter's constants are K-80 to K-85 of the register (added before the code).

## 1. Items that needed a decision (status after T3b)

1. **Crash scene: a rear-end now happens in seeds 1, 2 and 3, through a session.** The core's actions channel can express both parts (`accelerations` on any active vehicle: `stream.cpp:290-300`, `world.cpp:2942-2983`), so no core rule was added. `studio/builder/sandbox-script.mjs` reads each frame the session gets and returns the scripted acceleration rows; `studio/core-session.mjs` merges them with the user's action on every tick (`mergeActions`, 18 lines). The lead brakes with `acceleration = -decel` until it stops, holds still for `hold` s and is released; the follower's acceleration is held at its value when the distraction starts for `distractFollower` s. Result at the defaults (brakeTime 30 s): rear-end contact at 58.8 s (seed 1, a car and a motorcycle behind it), 35.6 s (seed 2) and 35.6 s (seed 3), each followed by 2 `vehicle_disabled` (a test per seed, and one that the same seed twice gives the same events). `brakeTime` and `distractFollower` moved from `blocked` to `approximated`. Three differences from the sandbox, all in the unmapped reasons: (a) the core clamps a braking command to the vehicle's braking capability (car 4.0 m/s2, K-89), not the script's 7.5; (b) the sandbox makes its chosen follower tailgate (a tighter driver profile) until the pair fits; the core cannot change one driver, so the script checks every pair on the lane each tick and uses the first that already fits, and after the sandbox's own 25 s wait (40 s if there is no pair) it takes the nearest pair anyway (seed 1 went this way: no pair fitted, so it fired at 54.7 s and the motorcycle behind the car hit it); (c) **only a session sends the script**: a package run offline (`junction_core_cli <dir>`, experiments, the G29 runs) has no crash, which the `brakeTime` reason says. After the crash the right lane stays blocked for the rest of the run (the core has no incident clearing, `clearTime` is `ignored`), the left lane keeps flowing (longest gap 47 to 49 s).
2. **Narrow road: 0 of 3 seeds stall.** A stretch whose usable width (this lane plus the oncoming lane) is below 2 x 2.5 m (heavy-vehicle width) + 0.9 m (the engine's clearance) = 5.9 m (K-86) is now a `single_lane_sections` row, as the bridge already was; the default road (4.2 m) and bridge (3.2 m) both qualify, so the whole road takes turns. The reason shown is 「窄路段以輪流通行近似會車；轎車可並行的情形被保守處理」 on `roadWidth` and `bridgeWidth` (only when the value is below the threshold). 600 s, default `heavyShare`: no contact, longest gap without a completed vehicle 91, 78 and 84 s. **The cost is throughput:** 7, 8 and 8 vehicles complete of 39 to 50 arrivals, and 25 to 38 vehicles wait at 600 s, because 560 m of road is exclusive and convoys are limited to the core's default of 3. Two rounds of probing came before this and are the reason for K-87 and K-91: with the entry and exit lanes cut from the road itself, seeds 2 and 3 still had a `head_on` contact at the road end, between a vehicle waiting for the section and the opposite vehicle leaving it (two heavy vehicles do not fit side by side in two 2.1 m lanes). The entry lane is now a straight 22.21 m run-up laid outside the road (setback 11.105 m plus one heavy vehicle), the exit lane is the last polyline segment, and `yield_setback_m` is 11.105 m. Wide variants (roadWidth 7, bridgeWidth 7) are not single-lane (tests).
3. **Roadworks cones and barrier (obstacle scene): unchanged**, not exported (a note says so); the core has no small-object obstacle.
4. **Known gaps already on the plan:** the obstacle scene's borrowing of the oncoming lane (G3, deferred; `intrusion` is `approximated`); lane changes around the crash (no `lane_change_zones` are exported, T8); full collision physics (T5a/T5b; `physics: full` is `approximated`).

Everything loads: the core refuses none of the sandbox packages (section 4). What it lacks shows up as behaviour, not as a load error.

## 2. What the exporter writes (summary; code in `studio/builder/sandbox-package.mjs`)

- `manifest.json` (step 100 ms, K-10; `generation` carries the seed, the class weights, the settings hash and the hash of every other file), `map.json`, `arrivals.json`, and as needed `signals.json`, `pedestrians.json`, `weather.json`. No file holds a client string; the glue chooses the directory name.
- **Arrivals:** the engine's own process (K-80): 1.2 s plus an exponential gap of mean 1 / rate, rate times `demandScale`; type from the class weights (`car` = 1 - motorcycleShare - heavyShare, scaled to sum 1 if the pair exceeds 1, K-15, K-40); a route drawn uniformly among the entry's routes that the type may use; `desired_mps` = the lowest lane speed limit on the route. One random stream per entry, seeded from the `seed` and the entry prefix.
- **Junction:** the sandbox crosswalk polygons become the core's crosswalk line (`path_m`) plus the movements that cross them; movements list the movements they cross or merge with (the engine's rule). Without those lists the 60 s default run already has a head-on crash (north left turn against south through); with them the 600 s default runs have none.
- **Signals:** the sandbox programs sampled per tick into explicit red, yellow, green intervals. Walk groups use `yellow` for the clearance interval, as the engine does.
- **Crash script:** `sandboxPackage` returns the scene's `scripts`; the glue (`packageFor`) gives every session its own `createScripter(scripts)`; the session manager takes it as `open({ scripter })`. Nothing is written to the package.
- **Weather:** `weather.json` only when the weather is not clear and the physics is "full". `ambient` is `WeatherModel(...).ambient()` plus `grip_scale` (K-85). `weatherChange` becomes two periods (the change happens at the start of the sandbox's blend, K-16); this is listed as `approximated`.
- **Narrow road:** lane seams that the sandbox builds from per-piece tangents missed by up to 0.051 m (the core's limit is 0.05 m); the successor now starts exactly at its predecessor's end (a note records the count and the largest move). Stretches narrower than K-86 become `single_lane_sections` (item 2 above); the movement takes the lowest speed limit of its stretch (8.3 m/s on the bridge, so the whole road when all of it is narrow). Only the narrow scene is converted: the obstacle scene's road has `opposite_lane_id` too but its meeting rule is the G3 gap.
- **Obstacle:** the truck becomes a `roadside_stops` row with its `type` and, when `truckStay` > 0, a `clear_tick`.
- **Rules (`settings.rules`):** `lanes.*.speed_mps`, `lanes.*.types` and `movements.*: false` are applied to the map and the arrivals; `junctions.*` is listed `ignored`; `directors.*` is `blocked` ("延後").
- **Settings the core cannot honour** are in `unmapped` (`{key, value, level, reason}`); "flagger" is `blocked` with the reason 「延後」(U5). The loaded-map scenario (`sceneScenario`, `scenarios.js:517`) is not offered (U9): `OFFERED_SCENARIOS` has the four ids and any other id is refused.

Deviation from the plan text, on the caller's instruction: **a settings key a scenario does not declare is refused (HTTP 400 `bad_request`), not listed in `unmapped`**; a value outside its declared range or option list is refused the same way. The cache key of the glue is the canonical JSON of `(scenarioId, settings, durationS)`, not `manifest_sha256` plus the seed. `openSandboxSession(request, { manager, packages })` takes the package pool made by `createSandboxPackages({ parentDir })` instead of a `tmpRoot` string; the routes use `packages.packageFor`.

## 3. Capability matrix

Status: `core` = the core has the field and the exporter writes it; `lossy` = mapped with a loss; `none` = the core has nothing; `deferred` = postponed by decision. "Values that add an unmapped row" come from loading every declared setting at its lowest, default and highest value (every option of a select), one at a time; a row that needs two settings together (`weatherChange` needs a weather other than clear; `physics: basic` hides the weather) is covered by the unit tests, not by this sweep.

### Settings shared by the four scenes

| setting | status | core field | values that add an unmapped row (level) | reason shown |
| --- | --- | --- | --- | --- |
| seed | core | arrivals.json 與 pedestrians.json 的抽樣種子 | none (always mapped) |  |
| fidelity | none | 沒有擬真程度分級 | "minimal" → ignored, "detailed" → ignored | 核心沒有擬真程度分級；反應、分心與車距分布走核心固定設定 |
| demandScale | core | arrivals.json 的到達率乘上倍率 | none (always mapped) |  |
| motorcycleShare | core | arrivals.json 的車種權重（car、motorcycle、heavy_vehicle） | none (always mapped) |  |
| heavyShare | core | arrivals.json 的車種權重（heavy_vehicle） | none (always mapped) |  |
| vehicleDetail | lossy | 核心每個車種一組固定車體（長、寬、高、質量） | "variant" → approximated | 核心每個車種只有一組固定車體；依參數庫型號抽樣只在 JS 沙盒 |
| pedestrianScale | core | pedestrians.json 的行人到達率乘上倍率 | none (always mapped) |  |
| trafficControl | deferred | 核心沒有旗手 | "flagger" → blocked |  |
| clearTime | none | 核心沒有事故排除計時 | 5 → ignored, 40 → ignored, 120 → ignored | 核心沒有事故排除計時；撞毀的車輛停在原處 |
| aggressiveShare | none | 沒有每車駕駛風格 | 0 → ignored, 0.15 → ignored, 1 → ignored | 核心沒有激進駕駛這個參數 |
| reaction | none | 沒有反應時間設定 | 0 → ignored, 0.9 → ignored, 1.6 → ignored | 核心沒有反應時間設定 |
| distractionRate | none | 沒有分心 | 0 → ignored, 0.3 → ignored, 3 → ignored | 核心沒有駕駛分心 |
| redRunner | none | 沒有隨機闖紅燈（red_entry 只用於重播） | 0 → ignored, 0.02 → ignored, 0.3 → ignored | 核心沒有隨機闖紅燈；red_entry 只用在重播已知的闖入 |
| physics | lossy | 碰撞後走核心的簡化路徑（單次衝量加固定拖曳）；完整物理等 T5a、T5b | "full" → approximated | 完整碰撞物理（輪胎滑移、壓潰、行人人體、騎士分離）尚未接進核心；碰撞後走簡化路徑 |
| weather | core | weather.json 的 ambient 時段（grip_scale、visibility_m 等） | none (always mapped) |  |
| weatherChange | lossy | ambient 時段在漸變開始的時刻換成目標天氣 | none (always mapped) |  |
| windSpeed | none | 風只進 ambient 輸出，車輛動力不受風影響 | 25 → ignored |  |
| timeOfDay | core | ambient.time_of_day_h（只在有天氣時輸出） | none (always mapped) |  |

### Settings of one scene

### junction

| setting | status | core field | values that add an unmapped row (level) | reason shown |
| --- | --- | --- | --- | --- |
| greenNS | core | signals.json 的 ns 與 walk-ns 時段 | none (always mapped) |  |
| greenEW | core | signals.json 的 ew 與 walk-ew 時段 | none (always mapped) |  |
| approachRate | core | arrivals.json 的每向到達率 | none (always mapped) |  |
| turnShare | core | arrivals.json 的路線抽樣 | none (always mapped) |  |
| lanesPerApproach | core | map.json 的車道與 movements | none (always mapped) |  |
| leftTurnLane | core | map.json 的車道與 movements | none (always mapped) |  |
| laneDivider | core | map.json 的 lane_change_zones：虛線與不畫是開放換道區，實線是 prohibited_crossing（意願 0）的換道區（T8） | none (always mapped) |  |
| solidBeforeStop | core | map.json 的 lane_change_zones：停止線前這一段是 prohibited_crossing（意願 0）的換道區（T8） | none (always mapped) |  |
| centreLine | core | map.json 的車道標線（只繪製）；沒有任何換道區跨過分向線（T8） | none (always mapped) |  |
| stopLineMarking | core | map.json 的停止線 painted（只繪製） | none (always mapped) |  |
| crosswalkMarking | core | map.json 的行人穿越道 painted（只繪製） | none (always mapped) |  |

### narrow

| setting | status | core field | values that add an unmapped row (level) | reason shown |
| --- | --- | --- | --- | --- |
| roadWidth | lossy | 車道 width_m；寬度低於兩個大型車加間隙的路段成為 single_lane_sections | 3.6 → approximated, 4.6 → approximated | 窄路段以輪流通行近似會車；轎車可並行的情形被保守處理 |
| bridgeWidth | lossy | 橋面（低於門檻時）成為 single_lane_sections 的兩條動線 | 3 → approximated, 3.4 → approximated | 窄路段以輪流通行近似會車；轎車可並行的情形被保守處理 |
| bays | none | 避車彎只留在地圖（繪製） | 3 → ignored, 5 → ignored | 避車彎只進地圖繪製；核心沒有避車規則 |
| grade | lossy | 車道高程（車身姿態）；核心車流不算坡度阻力 | 0.025 → approximated, 0.08 → approximated | 坡度只進車道高程與車身姿態；核心沒有坡度阻力 |
| rate | core | arrivals.json 的每向或總到達率 | none (always mapped) |  |

### obstacle

| setting | status | core field | values that add an unmapped row (level) | reason shown |
| --- | --- | --- | --- | --- |
| laneWidth | core | 車道 width_m | none (always mapped) |  |
| intrusion | lossy | roadside_stops 的 lateral_offset_m；核心沒有借對向車道 | 0.4 → approximated, 1.6 → approximated, 2.6 → approximated | 違停位置進核心的路邊停車；後車借對向車道繞行（G3）核心尚未支援 |
| eastRate | core | arrivals.json 的東向到達率 | none (always mapped) |  |
| westRate | core | arrivals.json 的西向到達率 | none (always mapped) |  |
| truckStay | core | roadside_stops 的 clear_tick | none (always mapped) |  |

### crash

| setting | status | core field | values that add an unmapped row (level) | reason shown |
| --- | --- | --- | --- | --- |
| rate | core | arrivals.json 的每向或總到達率 | none (always mapped) |  |
| brakeTime | lossy | 伺服端依畫面逐 tick 送核心的 accelerations 動作（前車急煞） | 8 → approximated, 30 → approximated, 180 → approximated | 前車急煞由工作階段經核心的動作通道送出（只在即時工作階段有，離線跑套件沒有）；核心把煞車夾在車種的煞車能力（轎車 4.0 m/s²），不是腳本的 7.5 m/s² |
| distractFollower | lossy | 後車的 accelerations 鎖在分心起點的加速度，持續 distractFollower 秒 | 0 → approximated, 2.2 → approximated, 3 → approximated | 後車分心由工作階段鎖住後車的加速度；沙盒會讓後車先貼近前車，核心不能逐車改駕駛參數，所以改成等到適合的一對車（最多 25 s）才動手 |

`rules` (the traffic tools): see section 2.

## 4. Runs (600 s, seeds 1 to 3) and the load sweep

Eight cases (the four scenes with defaults, plus four variants), three seeds each. The crash scene runs through a session (the script needs it), the others through the CLI. "Rerun identical" compares a second run of seed 1: identical in all 8 cases. Each run took 0.1 to 1.3 s (the crash session a few seconds).

| case | seed | core | arrivals | completed vehicles | longest gap without a completion (s) | stall (>= 300 s) | rerun identical | contacts (first 3) | other events |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| junction (defaults) | 1 | accepted | 253 | 116 | 26.5 | no | true |  | conflict_overrun 1, red_overrun 3 |
| junction (defaults) | 2 | accepted | 230 | 103 | 45.9 | no |  |  | red_overrun 3 |
| junction (defaults) | 3 | accepted | 239 | 119 | 24.7 | no |  |  | conflict_overrun 1, red_overrun 3 |
| narrow (defaults) | 1 | accepted | 39 | 7 | 90.7 | no | true |  | single_lane_phase 16, single_lane_enter 8 |
| narrow (defaults) | 2 | accepted | 45 | 8 | 78.4 | no |  |  | single_lane_phase 18, single_lane_enter 9 |
| narrow (defaults) | 3 | accepted | 50 | 8 | 84.1 | no |  |  | single_lane_phase 18, single_lane_enter 8 |
| obstacle (defaults) | 1 | accepted | 124 | 75 | 39.8 | no | true |  |  |
| obstacle (defaults) | 2 | accepted | 114 | 54 | 51.4 | no |  |  |  |
| obstacle (defaults) | 3 | accepted | 129 | 58 | 38.8 | no |  |  |  |
| crash (defaults) | 1 | accepted | 221 | 88 | 47.4 | no | true | rear_end r-0008+r-0009 @588 | gap_intrusion 1, queue_overrun 1, contact 1, vehicle_physics_motion 4, vehicle_disabled 2 |
| crash (defaults) | 2 | accepted | 231 | 94 | 48.5 | no |  | rear_end r-0003+r-0004 @356 | gap_intrusion 4, queue_overrun 1, contact 1, vehicle_physics_motion 5, vehicle_disabled 2 |
| crash (defaults) | 3 | accepted | 205 | 89 | 47.6 | no |  | rear_end r-0003+r-0004 @356 | gap_intrusion 4, queue_overrun 1, contact 1, vehicle_physics_motion 5, vehicle_disabled 2 |
| junction heavyShare 0.3, lanesPerApproach 2 (T3, no lane changes) | 1 | accepted | 253 | 113 | 24.3 | no | true | side east-0017+east-0023 @3442; side east-0023+west-0069 @5977 | red_overrun 2, vehicle_physics_motion 66, vehicle_disabled 6, contact 2 |
| junction heavyShare 0.3, lanesPerApproach 2 (T3, no lane changes) | 2 | accepted | 230 | 75 | 41.0 | no |  | side east-0008+east-0009 @1942 | red_overrun 1, vehicle_physics_motion 46, vehicle_disabled 3, conflict_overrun 1, tolerated_touch 1, contact 1 |
| junction heavyShare 0.3, lanesPerApproach 2 (T3, no lane changes) | 3 | accepted | 239 | 122 | 40.5 | no |  | head_on north-0024+south-0038 @3685 | vehicle_physics_motion 54, vehicle_disabled 3, red_overrun 2, conflict_overrun 1, contact 1 |
| junction heavyShare 0.3, lanesPerApproach 2 (T8: lane changes on) | 1 | accepted | 253 | 52 | 87.9 | no | | side west-0004+west-0007 @1325 | lane_change_start 17, lane_marking_decision 20, red_overrun 1, vehicle_disabled 2, contact 1, tolerated_touch 2 |
| junction heavyShare 0.3, lanesPerApproach 2 (T8: lane changes on) | 2 | accepted | 230 | 161 | 20.9 | no | | | lane_change_start 30, lane_marking_decision 64, red_overrun 4, vehicle_disabled 1, conflict_overrun 2, tolerated_touch 1 |
| junction heavyShare 0.3, lanesPerApproach 2 (T8: lane changes on) | 3 | accepted | 239 | 99 | 94.3 | no | | side east-0027+west-0028 @2980 | lane_change_start 23, lane_marking_decision 56, vehicle_disabled 3, red_overrun 1, contact 1 |
| junction lanesPerApproach 3 with left-turn lane | 1 | accepted | 253 | 218 | 20.5 | no | true |  | conflict_overrun 5, downstream_queue_overrun 1, vehicle_physics_motion 18, vehicle_disabled 1, red_overrun 1 |
| junction lanesPerApproach 3 with left-turn lane | 2 | accepted | 230 | 193 | 20.9 | no |  | side south-0053+north-0045 @4908; side south-0053+north-0045 @4908; side south-0053+north-0045 @4909 | red_overrun 2, conflict_overrun 2, contact 5, vehicle_physics_motion 33, vehicle_disabled 2 |
| junction lanesPerApproach 3 with left-turn lane | 3 | accepted | 239 | 171 | 23.3 | no |  | side west-0023+east-0028 @2666 | red_overrun 5, contact 1, vehicle_physics_motion 34, vehicle_disabled 2 |
| junction weather rain, onset | 1 | accepted | 253 | 101 | 26.5 | no | true |  | conflict_overrun 1, red_overrun 4 |
| junction weather rain, onset | 2 | accepted | 230 | 81 | 50.1 | no |  |  | red_overrun 2 |
| junction weather rain, onset | 3 | accepted | 239 | 109 | 29.0 | no |  |  | conflict_overrun 1, red_overrun 3 |
| obstacle truckStay 60 | 1 | accepted | 124 | 121 | 39.8 | no | true |  | roadside_stop_cleared 1 |
| obstacle truckStay 60 | 2 | accepted | 114 | 109 | 49.4 | no |  |  | roadside_stop_cleared 1 |
| obstacle truckStay 60 | 3 | accepted | 129 | 120 | 38.8 | no |  |  | roadside_stop_cleared 1 |

Reading the table:

- **Junction defaults:** unchanged from the first probe: no contact, 103 to 119 vehicles completed, no stall (longest gap 25 to 46 s).
- **Junction, heavyShare 0.3 and 2 lanes per approach (the G13 event), T3, no lane changes:** no stall (longest gap 24 to 41 s); every seed has 1 or 2 `contact` events and 3 to 6 `vehicle_disabled`. **With T8's lane changes** (section 7, at the end): no stall (longest gap 21 to 94 s), 0 or 1 contact and 1 to 3 `vehicle_disabled` per seed.
- **Junction, 3 lanes and a left-turn lane:** 171 to 218 completed, 0 to 5 contacts per seed.
- **Rain with onset:** fewer completions than defaults (81 to 109 against 103 to 119).
- **Obstacle:** no contact, no stall; `truckStay` 60 gives a `roadside_stop_cleared` event and 109 to 121 completions.
- **Narrow (revised):** no contact, no stall, 7 to 8 completions (item 2 of section 1).
- **Crash (revised):** one rear-end contact per seed, 2 `vehicle_disabled`; 88 to 94 completions because the right lane stays blocked (item 1 of section 1). No stall (longest gap 47 to 49 s, from the left lane).

**Load sweep:** 265 packages (every declared setting of the four scenes at its lowest, default and highest value, every option of a select; 10 s each), **0 rejected**.

## 5. Not covered

- No comparison with the JS engine (G29, T13). No browser, no `/core-sandbox` stream beyond the unit and route tests.
- Settings are swept one at a time; pairs are covered only by the eight cases above.
- `junction` pedestrians were not inspected beyond the core accepting them and the `pedestrian_requested` and `crosswalk_cleared` events; `pending` pedestrians at 600 s are 10 to 67 per run, which may mean the crosswalk phases hold walkers a long time (not investigated).

## 6. Reproduce

```
source <repo>/.junction-env/activate.sh      # Node 24
export JUNCTION_CORE_CLI=<path to junction_core_cli>
flock /tmp/junction-heavy.lock <thermal-run> 12 82 v06p -- node research/v06/probe-sandbox.mjs --json probe.json
node --test studio/builder/sandbox-package.test.mjs studio/builder/sandbox-open.test.mjs
```

## 7. T8: multi-lane junction with lane changes (branch `v06-t8`, from `v06` at 40344f4)

No C++ change. The exporter writes `lane_change_zones` and `destination_groups` for a junction with two or more through lanes per approach (register K-100 to K-104). Same core build as above (current `v06`, built in the worktree), seeds 1 to 3 (K-13), 600 s (K-14), `heavyShare` 0.3 and 2 lanes (K-15, K-17), stall = 300 s (K-12). Test file: `research/corridor-native-sandbox-lanes.test.mjs`. One run per row, one process at a time under `thermal-run 12 82`.

| case | seed | completed | longest gap (s) | contacts | `vehicle_disabled` | `lane_change_start` | `lane_marking_crossed` | before T8 (T3 package, same core): completed, longest gap, contacts, disabled |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **gate: heavyShare 0.3, 2 lanes** | 1 | 52 | 87.9 | 1 | 2 | 17 | 0 | 113, 24.3 s, 2, 6 |
| gate | 2 | 161 | 20.9 | 0 | 1 | 30 | 0 | 75, 41.0 s, 1, 3 |
| gate | 3 | 99 | 94.3 | 1 | 3 | 23 | 0 | 122, 40.5 s, 1, 3 |
| 3 lanes + left-turn lane, heavyShare 0.04 | 1 | 222 | 20.5 | 0 | 1 | 13 | 0 | 218, 20.5 s, 0, 1 |
| 3 lanes + left-turn lane | 2 | 204 | 20.9 | 5 | 2 | 16 | 0 | 193, 20.9 s, 5, 2 |
| 3 lanes + left-turn lane | 3 | 178 | 23.3 | 1 | 2 | 21 | 0 | 171, 23.3 s, 1, 2 |
| 2 lanes, heavyShare 0.04 | 1 | 110 | 43.2 | 1 | 2 | 23 | 0 | 101, 43.2 s, 1, 2 |
| 2 lanes, heavyShare 0.04 | 2 | 48 | **229.4** | 1 | 2 | 25 | 0 | 55, 46.9 s, 1, 2 |
| 2 lanes, heavyShare 0.04 | 3 | 217 | 28.1 | 0 | 0 | 25 | 0 | 174, 28.1 s, 4, 2 |

Reading the table:

- **The gate passes**: no seed reaches a 300 s gap. The longest are 87.9 s (seed 1) and 94.3 s (seed 3), which is more than the 24 to 41 s before lane changes. Completions fall in seeds 1 and 3 (113 to 52, 122 to 99) and rise in seed 2 (75 to 161): the runs diverge after the first lane change, so a per-seed comparison is not a measure of lane changes alone.
- **Contacts stay**: 1, 0 and 1 in the gate seeds (before: 2, 1, 1). The gate seed 1 contact (`west-0004+west-0007`, both heavy vehicles, neither changed lane) and the seed 3 contact (`east-0027+west-0028`, opposing approaches) are not lane-change contacts by their ids; no contact in these nine runs involves a vehicle that changed lane (checked by agent id). Tolerated contact is allowed; this is a count, not a gate.
- **Not in the gate, close to it**: 2 lanes at the default `heavyShare` 0.04, seed 2: longest gap 229.4 s with 48 completions (before T8: 46.9 s, 55). The contact (a `head_on`, `south-0009+north-0008` @1169) is the same one as before T8; its two `vehicle_disabled` block lanes, and with lane changes on the queues behind them stay longer. This stays under 300 s, so it is not a stall by K-12, but it is the nearest miss in these runs. Not investigated further (no fitting, no tuning).
- **Prohibited crossing**: 0 `lane_marking_crossed` in all nine runs; the solid stretch (the last 30 m of the approach, the default `solidBeforeStop`) produced 20 to 104 `lane_marking_decision` events per run, all `respect_marking`. With `laneDivider: "lane_double_solid"` the whole approach is solid and no vehicle changes lane; with `laneDivider: "none"` they do (tests).
- **Left-turn lane**: left-turners spawn in the bay (the sandbox's own choice) and drive their `-left-` movement from it; no lane-change event touches the bay. The package carries no required zone (register K-103).
- **Destination groups matter**: with the same zones but no `destination_groups` and no group on the arrivals, a 300 s run (seed 1, 2 lanes, `heavyShare` 0.04) has no lane-change event at all; with them, 26 starts.
- Heavy vehicles do not change lanes (the core allows only car and motorcycle zones, K-104).
