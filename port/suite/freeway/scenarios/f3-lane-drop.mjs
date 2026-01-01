// F3, freeway lane drop (v0.4 Task 11a). The ego drives in the dropping lane (through-0) and has to change into lane 1 before the lane ends. The lane drop is the F0
// template's dead-end lane with one required transfer zone (research/freeway-template.mjs, v0.4 T11a): the zone ends at the taper start, and a car that has not changed
// lanes stops at the zone's hold point and waits (freewayScenario dropped_lane_continuation "wait"). The other choice, "own-lane", runs the car through the taper into the
// traffic of lane 1; the task probe measured tolerated touches at 500 veh/h and contacts at 1,500 veh/h in the target lane. The exclusive end-merge is not used (it caps
// the lane at about 600 veh/h, merge-probe X2). Target-lane traffic is seeded Poisson demand at a light or a heavy density; lane 2 carries the same flow.
import { EMERGENCY_VARIANTS, EGO_WINDOW_HALF_WIDTH_TICKS } from "../../template.mjs";
import { createDemand } from "../../../demand.mjs";
import { createRng, deriveSeed } from "../../../seeds.mjs";
import { CAR_LENGTH_M, DROP, EGO_ID, MAIN, PROBE_SET, STEP_NS, cite, dropTemplate, freewayBuild, laneLimit, laneWidth, packageScenario, sightDistanceM } from "../geometry.mjs";

export const ID = "freeway/f3-lane-drop";
export const DENSITIES = Object.freeze({ light: 500, heavy: 1500 }); // veh/h in each of lanes 1 and 2
export const DROPPED_LANE_VPH = 500; // [assumption] other traffic in the dropping lane, the probe per-lane flow
export const DEMAND_S = 300; // research/v04/probe-set.mjs DEMAND_S (admit 300 s)
export const DURATION_TICKS = 6000; // research/v04/probe-set.mjs RUN_TICKS (a 600 s run)
export const EGO_ANCHOR_TICK = 600; // [assumption] 60 s in, so the lanes are populated when the ego reaches the zone

function provenanceOf() {
  const t = dropTemplate();
  const provenance = {};
  const synthetic = `the T3/T7 probe fixture (${PROBE_SET} MAIN; plan constants register "Vd 100, 3 lanes, car only")`;
  cite(provenance, "mainline", MAIN, "assumed", `${synthetic}; synthetic geometry, not a measured site`);
  cite(provenance, "lane_width_m", laneWidth(t), "source", "the design-code minimum for the design speed (research/freeway-design-code.mjs laneWidthRange, via buildFreewayTemplate)");
  cite(provenance, "drop", { ...DROP }, "assumed", "the taper starts at 1,200 m: a station with the Sd window upstream and more than 600 m of lane after the taper end");
  const drop = t.layout.elements.find(r => r.kind === "lane_drop");
  cite(provenance, "taper_length_m", drop.taper_length_m, "source", "規範 4.3.5, spec section 5.2: Vd/2 : 1 times the lane width (research/freeway-elements.mjs layoutLaneDrop)");
  cite(provenance, "zone_window_m", sightDistanceM(), "assumed", "the required zone is one decision sight distance (規範 table 3.4) long and ends at the taper start; the exit window length reused, no spec value gives a drop window (research/freeway-template.mjs v0.4 T11a)");
  cite(provenance, "target_lane_veh_per_h", { ...DENSITIES }, "assumed", "light: the probe per-lane flow (500 veh/h, research/v04/probe-set.mjs f0Flows); heavy: 1,500 veh/h, about 0.6 of the 2,400 veh/h/lane upper envelope of spec section 12.0 V-G12-1; both fixed before any run");
  cite(provenance, "dropped_lane_veh_per_h", DROPPED_LANE_VPH, "assumed", "other traffic in the dropping lane, the probe per-lane flow");
  cite(provenance, "demand_s", DEMAND_S, "source", `${PROBE_SET} DEMAND_S`);
  cite(provenance, "duration_ticks", DURATION_TICKS, "source", `${PROBE_SET} RUN_TICKS`);
  cite(provenance, "ego_entry_window_ticks", [EGO_ANCHOR_TICK - EGO_WINDOW_HALF_WIDTH_TICKS, EGO_ANCHOR_TICK + EGO_WINDOW_HALF_WIDTH_TICKS], "assumed",
    `${EGO_WINDOW_HALF_WIDTH_TICKS} ticks either side of an anchor at tick ${EGO_ANCHOR_TICK} (port/suite/template.mjs EGO_WINDOW_HALF_WIDTH_TICKS); the anchor is 60 s in so the lanes are populated`);
  cite(provenance, "ego_speed_mps", laneLimit(t, "through-0"), "assumed", "the ego enters at the lane limit and desires it, as the probe demand does (research/v04/probe-set.mjs poisson)");
  cite(provenance, "dropped_lane_continuation", "wait", "assumed", "a car that cannot change lanes stops at the hold point; the own-lane continuation touches or collides with lane 1's traffic (task report)");
  cite(provenance, "seed", "demand and ego entry", "assumed", "sub-seeds demand:<entrance> (port/demand.mjs) and ego_entry (port/suite/template.mjs); the seed moves the Poisson arrivals and the ego's entry tick");
  return provenance;
}

export const template = Object.freeze({ id: ID, family: "G12-F3", title: "The ego changes lanes before a dropped lane ends", backends: ["cpp"], fixedSeed: false,
  densities: Object.freeze(Object.keys(DENSITIES)),
  sources: ["docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md", "docs/superpowers/research/2026-12-08-v04-merge-probe.md", "research/freeway-template.mjs"],
  get provenance() { return provenanceOf(); } });

export function build(seed, { density = "light" } = {}) {
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error(`seed must be a non-negative integer: ${seed}`);
  if (!Object.hasOwn(DENSITIES, density)) throw new Error(`density must be one of ${Object.keys(DENSITIES).join(", ")}: ${density}`);
  const t = dropTemplate();
  const limit = laneLimit(t, "through-0");
  const lane = id => ({ start_lane_id: id, desired_mps: laneLimit(t, id), class_shares: { car: 1 }, exclude_variants: [...EMERGENCY_VARIANTS] });
  const entrances = [
    { id: "tgt1", ...lane("through-1"), end_lane_ids: ["through-1"], rate_veh_per_h: DENSITIES[density] },
    { id: "tgt2", ...lane("through-2"), end_lane_ids: ["through-2"], rate_veh_per_h: DENSITIES[density] },
    { id: "drop", ...lane("through-0"), end_lane_ids: ["through-1"], rate_veh_per_h: DROPPED_LANE_VPH },
  ];
  const demand = createDemand({ entrances, seed: deriveSeed(seed, "demand"), stepNs: STEP_NS, durationTicks: DEMAND_S * 10 });
  const arrivals = [];
  for (const [tick, rows] of demand) {
    // A package arrival's front must be at least the car profile length (native/core/world/scenario.cpp "Invalid entry front position"), and a library variant can be shorter.
    for (const { variant, ...row } of rows) arrivals.push({ ...row, tick, type: "car", entry_front_s_m: Math.max(row.entry_front_s_m, CAR_LENGTH_M), entry_speed_mps: laneLimit(t, row.start_lane_id) });
  }
  const entrySeed = deriveSeed(seed, "ego_entry");
  const [first, last] = [EGO_ANCHOR_TICK - EGO_WINDOW_HALF_WIDTH_TICKS, EGO_ANCHOR_TICK + EGO_WINDOW_HALF_WIDTH_TICKS];
  const entryTick = first + Math.floor(createRng(entrySeed)() * (last - first + 1));
  const ego = { id: EGO_ID, tick: entryTick, type: "car", start_lane_id: "through-0", end_lane_id: "through-1", desired_mps: limit, entry_speed_mps: limit };
  arrivals.push(ego);
  arrivals.sort((a, b) => a.tick - b.tick || a.id.localeCompare(b.id));
  const scenario = packageScenario(t, arrivals, { durationTicks: DURATION_TICKS, seed, droppedLane: "wait" });
  return freewayBuild({ id: ID, scenario, egoArrival: ego, durationTicks: DURATION_TICKS, seed, subSeeds: { demand: deriveSeed(seed, "demand"), ego_entry: entrySeed },
    extra: { density, roles: { ego: EGO_ID }, params: { target_lane_veh_per_h: DENSITIES[density], drop: { ...DROP } } } });
}
