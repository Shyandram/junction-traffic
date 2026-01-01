// junction-bench long-distance freeway templates (v0.5 Task 6; plan docs/superpowers/plans/2026-12-08-v05-long-distance-benchmark.md), suite version 1.2.0.
// A straight one-way freeway of 3 lanes, 10, 100 or 500 km of ego route. The ego drives it through a moving window of real cars (port/long/long-episode.mjs);
// the cars outside the window are ghosts (port/long/ghost.mjs). The v0 suite (port/suite/index.mjs), the v1 suite (1.0.0) and the freeway suite (1.1.0)
// are not edited and do not list these scenarios. C++ only.
import { createHash } from "node:crypto";

import { canonicalJson } from "../../../studio/lab/provenance.mjs";
import { buildFreewayTemplate } from "../../../research/freeway-template.mjs";
import { DEMANDS, ghostField, prefill } from "../../long/ghost.mjs";
import { STANDSTILL_GAP_M } from "../../long/window.mjs";
import { deriveSeed } from "../../seeds.mjs";
import { EMERGENCY_VARIANTS } from "../template.mjs";
import { CAR_LENGTH_M, DT_S, EGO_ID, LEADER_HEADWAY_S, MAIN, STEP_NS, cite, freewayBuild, laneLimit, packageScenario } from "../freeway/geometry.mjs";

export const SUITE_VERSION = "1.2.0"; // not frozen yet: W-10 (below) was added to 1.2.0 in v0.5 Task 7, W-11 in the Task 7 fix, before any frozen record exists
export const FAMILY = "G14-LONG";
export const DISTANCES_M = Object.freeze({ "long-freeway/10km": 10_000, "long-freeway/100km": 100_000, "long-freeway/500km": 500_000 });
// Window (rules register K-01, K-02, K-03, all [assumption]).
export const WINDOW = Object.freeze({ rear_m: 300, front_m: 1000, margin_m: 100 });
export const LANES = Object.freeze(["through-0", "through-1", "through-2"]);
export const EGO_LANE = "through-1";
// A car enters at the speed it asked for or waits (queued) until it can; the default mode would cap the entry speed to what stops in the room to the
// leader (native/core/world/world.cpp try_admit_to_road), about 96 m at 27.8 m/s, so every dense ghost would enter slow (docs: T6 report).
export const ADMISSION = "demand-speed-v1";
export const LONG_RUN_BLOCK = Object.freeze({ version: "w1", retire: true }); // closed_loop.long_run (T3, W-01)
// W-10 (rules register, K-61 to K-63): a large vehicle runs at the posted limit of its class, not at the lane limit. 高速公路及快速公路交通管制規則
// Art. 5 (1) says a car on a freeway follows the posted limit sign; the Freeway Bureau's limit page (https://www.freeway.gov.tw/Publish.aspx?cnid=183&p=6) says that
// where the general limit is 100 or 110 km/h a heavy truck of 20 t gross weight or more is limited to 90 km/h. The class is the core's heavy_vehicle (a rigid truck).
export const LARGE_CLASS = "heavy_vehicle";
export const LARGE_SPEED_MPS = 90 / 3.6; // 25 m/s. K-61; the 20 t condition is applied to every heavy_vehicle ghost: [assumption] (the core has no gross weight)
export const LARGE_SHARE = 0.122; // K-62: 1 - 0.878, the share of freeway passages that were not 小型車 in 2021 (國情統計通報 第040號), all of it modelled as heavy_vehicle: [assumption]
export const LARGE_EXCLUDED_VARIANTS = Object.freeze(["heavy_vehicle.fire_engine"]); // an emergency variant, kept out of ordinary demand (ruling P8, as EMERGENCY_VARIANTS)
// Admission rule (K-11, K-12) used by the prefill too.
export const HEADWAY_S = 1.0;
// W-11 (rules register K-68, K-69): the ghosts of one lane and class keep the headway the admission rule asks for, so the stream already satisfies it inside its lane.
// The three numbers are the ones the admission check (window.mjs admit) and the prefill use: headway HEADWAY_S, standstill gap STANDSTILL_GAP_M, one tick of travel DT_S.
export const MIN_HEADWAY = Object.freeze({ headway_s: HEADWAY_S, gap_m: STANDSTILL_GAP_M, dt_s: DT_S });
// `merge: false` is the diagnostic variant without the lane merge (Cowan M2 only, ghosts of one lane may pass through each other); the suite default merges.
const minHeadwayOf = merge => (merge ? { ...MIN_HEADWAY } : { ...MIN_HEADWAY, merge: false });
const SOURCES = ["docs/superpowers/plans/2026-12-08-v05-long-distance-benchmark.md", "docs/superpowers/research/2026-12-09-v05-rules-register.md",
  "docs/superpowers/research/2026-12-09-v05-longrun-probe.md"];

export const isLongFreeway = id => typeof id === "string" && Object.hasOwn(DISTANCES_M, id);

const templates = new Map();
// W-10 on (the default): the road allows heavy_vehicle and caps it at LARGE_SPEED_MPS on every lane (closed_loop.freeway.class_speed_limits, V-09 of v0.4,
// native/core/world/freeway.cpp parse_class_limits and scenario.h posted_for): a materialised large ghost keeps its class speed in the core. Off: cars only.
const roadTemplate = (roadM, w10 = true) => {
  const key = `${roadM}/${w10}`;
  if (!templates.has(key)) {
    const mainline = { ...MAIN, length_m: roadM };
    templates.set(key, w10
      ? buildFreewayTemplate({ mainline, elements: [], vehicle_types: ["car", LARGE_CLASS], class_speed_limits: [{ vehicle_class: LARGE_CLASS, speed_mps: LARGE_SPEED_MPS }] },
        { class_speed_limits: "map" })
      : buildFreewayTemplate({ mainline, elements: [], vehicle_types: ["car"] }));
  }
  return templates.get(key);
};

// The ego starts rear_m + 2 margin_m from the start of the road, so the first window (rear_m behind the ego) and the retire line behind it
// (another margin_m) both lie on the road. A layout choice, not a model value.
export const egoStartM = ({ rear_m, margin_m }) => rear_m + 2 * margin_m;

function provenanceOf(id) {
  const provenance = {};
  const distance = DISTANCES_M[id];
  cite(provenance, "route_distance_m", distance, "assumed", "the plan's long-distance targets 10 km, 100 km, 500 km (docs/superpowers/plans/2026-12-08-v05-long-distance-benchmark.md Goal); not a model value");
  cite(provenance, "mainline", { ...MAIN, length_m: "ego start + route_distance_m" }, "assumed", "the F0 freeway fixture of port/suite/freeway/geometry.mjs MAIN with a straight one-way road of the route length (rules register K-31)");
  cite(provenance, "window_m", { ...WINDOW }, "assumed", "rules register K-01 (rear 300 m), K-02 (front 1,000 m), K-03 (margin 100 m); all [assumption], fixed before any run");
  cite(provenance, "demand_veh_per_h_lane", { ...DEMANDS }, "assumed", "rules register K-07 (light 600), K-08 (heavy 1,200, the frozen list), K-09 (congested 2,400, dev only)");
  cite(provenance, "desired_mps", laneLimit(roadTemplate(1000), "through-0"), "source", "rules register K-06: the lane speed limit of the F0 template (100 km/h)");
  cite(provenance, "admission", { headway_s: HEADWAY_S, defer_max_s: 5 }, "assumed", "rules register K-11 (1.0 s, value from scenario.cpp and lane_change.cpp, use as a threshold is [assumption]) and K-12 (5 s)");
  cite(provenance, "long_run", { ...LONG_RUN_BLOCK }, "source", "W-01 retire action, native/core/world/long_run.cpp (v0.5 Task 3)");
  cite(provenance, "duration", "ego start tick + route distance at 0.5 x the speed limit", "assumed", "an upper bound on the run time so a slow ego still ends by ego_blocked or by the road end; the 0.5 factor is the congestion speed ratio of rules register K-15");
  cite(provenance, "ego", { lane: EGO_LANE, entry_speed: "lane limit" }, "assumed", "the ego enters the middle lane at the lane limit and desires it, as the freeway templates do (port/suite/freeway/scenarios)");
  cite(provenance, "ghosts", "Poisson per lane and class, free flow, one body per ghost from its own seed", "assumed", "W-02 ghost-v1 (port/long/ghost.mjs); the road is full at tick 0, the cars of the first window enter one per lane and tick before the ego (T2a fill_s)");
  cite(provenance, "ghost_headway", { model: "Cowan M2 (shifted negative exponential)", ...MIN_HEADWAY, minimum_s: "headway_s + dt_s + (gap_m + (L_leader + L_own) / 2) / speed", mean_s: "1 / rate (unchanged)", lane_merge: "Newell simplified car-following, x_m(t) = min(free line, x_(m-1)(t) - d_m)" }, "assumed",
    "W-11, rules register K-68 and K-69. Model: Cowan, R. J. (1975), Useful headway models, Transportation Research 9(6), 371-375, model M2 (a minimum headway plus an exponential, the mean kept at 1 / rate). The minimum is the headway the admission rule of window.mjs asks of a ghost behind a leader of its own class and speed (K-11 and K-12 numbers), so a ghost stream satisfies the rule inside its lane. A demand above what the minimum carries is capped at saturation and counted (ghost field stats), never changed. Lane merge (part B): the car and large ghosts of one lane are independent streams at different speeds, so open loop a car ghost drives through the large ghost ahead of it and two bodies reach the window edge on top of each other; the merge keeps every ghost the admission spacing d_m behind the ghost ahead (Newell, G. F. (2002), A simplified car-following theory: a lower order model, Transportation Research Part B 36(3), 195-205), so a car that reaches a large ghost follows it at its speed. Added to 1.2.0 before any frozen record; w11: false is the W-10-only stream of the Task 7 first run");
  cite(provenance, "front_entry_speed_hold", { rule: "a ghost entering at the FRONT edge gets desired_mps = its ghost's current (merged) speed, not the class maximum", rear_entries: "class maximum (unchanged)", new_numbers: 0 }, "assumed",
    "W-12, rules register K-70. With W-11's lane merge a ghost lane runs at its slowest member (25 m/s behind a heavy_vehicle). The front edge sweeps such a platoon from behind and its cars enter rear-most first; the core then accelerates an entered car toward its class maximum (27.78) because its leader is still a ghost, and the car closes on the next candidate, which is forced in with overlap. Holding a front entry at the speed of its ghost keeps it consistent with the ghost world (a lane cannot pass its slowest member); the speed comes from the ghost trajectory, no number is added. Limitation: a held car never speeds up after its platoon dissolves inside the window; inside the 1 km front zone it is far from the ego. Added to 1.2.0 before any frozen record; w12: false is the W-11 stream");
  cite(provenance, "large_vehicle_speed", { class: LARGE_CLASS, speed_mps: LARGE_SPEED_MPS, share: LARGE_SHARE, excluded_variants: [...LARGE_EXCLUDED_VARIANTS] }, "source",
    "W-10, rules register K-61 to K-63. Speed: the Freeway Bureau speed-limit page https://www.freeway.gov.tw/Publish.aspx?cnid=183&p=6 (a heavy truck of 20 t gross weight or more: 90 km/h where the general limit is 100 or 110), under 高速公路及快速公路交通管制規則 Art. 5 (1) (follow the posted limit sign, https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0040019&flno=5); applied to every heavy_vehicle ghost: [assumption]. Share: 2021 freeway passages, 小型車 87.8 percent (行政院主計總處 國情統計通報 第040號): [assumption] that the rest is all heavy_vehicle. Added to 1.2.0 before any frozen record; the T6 run had no large class (every ghost at the lane limit)");
  return provenance;
}

const titleOf = id => `The ego drives ${DISTANCES_M[id] / 1000} km of freeway through a moving window of traffic`;
export const TEMPLATES = new Map(Object.keys(DISTANCES_M).map(id => [id, Object.freeze({ id, family: FAMILY, title: titleOf(id), backends: ["cpp"], fixedSeed: false,
  distance_m: DISTANCES_M[id], demands: Object.freeze(Object.keys(DEMANDS)), sources: [...SOURCES], get provenance() { return provenanceOf(id); } })]));

export function listScenarios() {
  return [...TEMPLATES.values()].map(({ id, family, title, sources }) => ({ id, family, title, sources: [...sources] }));
}

// buildScenario(id, seed, { demand, rear_m, front_m, margin_m, distance_m, w10 (default on), w11 (default on), w12 (default on), full }) -> the build object of NativeEpisode plus `long` (the window and ghost parameters).
export function buildScenario(id, seed, { demand = "heavy", rear_m = WINDOW.rear_m, front_m = WINDOW.front_m, margin_m = WINDOW.margin_m, distance_m, w10 = true, w11 = true, w11_merge = true, w12 = true, full = false } = {}) {
  if (!isLongFreeway(id)) throw new Error(`Unknown long-freeway scenario: ${id}`);
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error(`seed must be a non-negative integer: ${seed}`);
  if (!Object.hasOwn(DEMANDS, demand)) throw new Error(`demand must be one of ${Object.keys(DEMANDS).join(", ")}: ${demand}`);
  // `distance_m` (a dev and test seam) replaces the template's route distance, for example the 20 km run of the memory test.
  const distance = distance_m ?? DISTANCES_M[id];
  // `full` (test seam, Task 7 L6): the whole road is the window, so every ghost of the road is a real car from the start and none is retired: the full-micro twin of a windowed run.
  const s0 = full ? egoStartM(WINDOW) : egoStartM({ rear_m, margin_m });
  const roadM = s0 + distance;
  if (full) { rear_m = roadM; front_m = roadM; margin_m = roadM; }
  const t = roadTemplate(roadM, w10);
  const v = laneLimit(t, "through-0");
  const ghostSeed = deriveSeed(seed, "ghost");
  const classes = ghostClasses(v, w10);
  const field = ghostField({ seed: ghostSeed, lanes: [...LANES], rate_veh_per_h: DEMANDS[demand], desired_mps: v, ...classes, ...(w11 && { min_headway: minHeadwayOf(w11_merge) }), origin_s_m: 0,
    dt_s: DT_S, road_end_m: roadM, t_start_s: -roadM / v, exclude_variants: excludedVariants(w10) });
  const bounds = { rear: s0 - rear_m, front: s0 + front_m };
  const egoRow = { lane_id: EGO_LANE, s_m: s0, length_m: CAR_LENGTH_M };
  const fill = prefill(field, { bounds, ego: egoRow, headway_s: HEADWAY_S, gap_m: STANDSTILL_GAP_M });
  const entryTick = fill.entryTick;
  const durationTicks = entryTick + Math.ceil(distance / (0.5 * v) / DT_S);
  const ego = { id: EGO_ID, tick: entryTick, type: "car", start_lane_id: EGO_LANE, end_lane_id: EGO_LANE, desired_mps: v, entry_speed_mps: v,
    entry_front_s_m: s0 + CAR_LENGTH_M / 2 };
  const schedule = new Map();
  for (const [tick, arrivals] of fill.arrivals) schedule.set(tick, { target_tick: tick, arrivals });
  const { tick: egoTick, ...egoArrival } = ego;
  schedule.set(entryTick, { target_tick: entryTick, arrivals: [...(schedule.get(entryTick)?.arrivals ?? []), egoArrival] });
  const scenario = packageScenario(t, [], { durationTicks, seed, closedLoop: { long_run: { ...LONG_RUN_BLOCK }, admission: ADMISSION } });
  scenario.manifest.scenario_id = `${id}@${seed}/${demand}`;
  const build = freewayBuild({ id, scenario, schedule, egoArrival: ego, durationTicks, seed, subSeeds: { ghost: ghostSeed, master: seed },
    extra: { demand, params: { demand_veh_per_h: DEMANDS[demand] } } });
  // W-12 holds a front entry at the merged ghost speed, so it needs W-11 (the key is absent without it).
  build.long = { w10, ...(w11 && { w11, min_headway: minHeadwayOf(w11_merge) }), ...(w11 && w12 && { w12 }), full, class_shares: classes.class_shares, class_speeds_mps: w10 ? { ...classes.class_speeds_mps } : null, distance_m: distance, road_m: roadM, start_m: s0, rear_m, front_m, margin_m, demand, rate_veh_per_h: DEMANDS[demand], desired_mps: v,
    lanes: [...LANES], ego_lane: EGO_LANE, ghost_seed: ghostSeed, dt_s: DT_S, step_ns: STEP_NS, entry_tick: entryTick, fill_ticks: fill.fillTicks,
    prefill: { count: fill.count, shifted: fill.shifted, cleared: fill.cleared }, leader_headway_s: LEADER_HEADWAY_S };
  build.scenarioSha256 = createHash("sha256").update(canonicalJson({ scenario, schedule: [...schedule], long: build.long })).digest("hex");
  return build;
}

const ghostClasses = (v, w10) => w10 ? { class_shares: { car: 1 - LARGE_SHARE, [LARGE_CLASS]: LARGE_SHARE }, class_speeds_mps: { [LARGE_CLASS]: LARGE_SPEED_MPS } }
  : { class_shares: { car: 1 }, class_speeds_mps: {} };
const excludedVariants = w10 => [...EMERGENCY_VARIANTS, ...(w10 ? LARGE_EXCLUDED_VARIANTS : [])];

// A fresh ghost field for a build (the same parameters buildScenario used), with the first window's cars already taken.
export function ghostFieldFor(build, seed = build.long.ghost_seed) {
  const { long } = build;
  const field = ghostField({ seed, lanes: long.lanes, rate_veh_per_h: long.rate_veh_per_h, desired_mps: long.desired_mps, class_shares: long.class_shares,
    class_speeds_mps: long.class_speeds_mps ?? {}, ...(long.w11 && { min_headway: { ...long.min_headway } }), origin_s_m: 0,
    dt_s: long.dt_s, road_end_m: long.road_m, t_start_s: -long.road_m / long.desired_mps, exclude_variants: excludedVariants(long.w10) });
  const bounds = { rear: long.start_m - long.rear_m, front: long.start_m + long.front_m };
  field.crossings(bounds, long.entry_tick - 1, long.entry_tick);
  return field;
}
