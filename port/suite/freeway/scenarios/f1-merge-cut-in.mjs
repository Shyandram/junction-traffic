// F1, freeway merge cut-in (v0.4 Task 11a). The ego drives on the mainline outer lane (through-0). A ramp car on the parallel (dead-end) acceleration lane of an
// entrance merges into the ego's lane 0.8 s of time gap ahead of it (TIGHT_GAP_S, port/suite/v1/cutin.mjs: the E1/S1 tight gap). The lane-change request cannot make
// that gap (the probe cut-in-policy-tight is blocked, port/suite/v1/cutin.mjs header), so the merge is the lateral command of the v1 cut-in cells (closed_loop.interaction
// with only `lateral` on): the ramp car keeps its route lane (the acceleration lane, route end = its own lane, so it plans no required transfer) and the world sees its
// swept body in lane 0. The exclusive end-merge is not used (it caps at about 600 veh/h, merge-probe X2); `cooperative_yield` was not built (T7: no stall), so there is one variant.
// The episode ends before the ramp car's rear leaves the parallel part of the lane: the lateral offset is measured from the route lane, and after the taper starts the
// route lane moves toward lane 0 and the body would follow it into lane 1.
// Mainline traffic on lanes 1 and 2 is seeded initial placement at light density (the seed moves it, nothing else).
import { CUT_TICK, CUTTER_MPS, FOLLOWER_MPS, TIGHT_GAP_S, cutInParts } from "../../v1/cutin.mjs";
import { lateralHold } from "../../v1/matrix.mjs";
import { deriveSeed } from "../../../seeds.mjs";
import { CAR_LENGTH_M, DT_S, EGO_ID, ENTRANCE, LATERAL_ONLY, MAIN, PROBE_SET, RAMP, cite, entranceTemplate, freewayBuild, laneLimit, laneOf, laneWidth,
  packageScenario, seededLane } from "../geometry.mjs";

export const ID = "freeway/f1-merge-cut-in";
export const RAMP_CAR_ID = "ramp-car";
export const RAMP_LANE = "ramp-e1";
export const BACKGROUND_VPH = 500; // [assumption] one light-density figure for the three-lane road: the per-lane mainline flow of research/v04/probe-set.mjs f0Flows (500 veh/h)
export const CUT_FRONT_ABOVE_NOSE_M = 20; // [assumption] the ramp car's front at the cut tick, past the nose, so its body is inside the parallel part (zone req-e1)

export function describe() {
  const template = entranceTemplate();
  const zone = template.map.lane_change_zones.find(item => item.id === "req-e1");
  const w = laneWidth(template);
  const rampStart = laneOf(template, RAMP_LANE).reference_s_m[0];
  const nose = ENTRANCE.at_m, parallelEnd = zone.target_s_m[1];
  const closing = (FOLLOWER_MPS - CUTTER_MPS) * DT_S * (CUT_TICK - 1);
  const cutFront = nose + CUT_FRONT_ABOVE_NOSE_M; // reference station of the ramp car's front at the cut tick
  const cutterSpawn = cutFront - CUTTER_MPS * DT_S * (CUT_TICK - 1);
  const egoFront = Math.round((cutterSpawn - (CAR_LENGTH_M + TIGHT_GAP_S * FOLLOWER_MPS + closing)) * 100) / 100;
  // The episode runs until the ramp car's rear reaches the end of the parallel part.
  const durationTicks = CUT_TICK + Math.floor((parallelEnd - (cutFront - CAR_LENGTH_M)) / (CUTTER_MPS * DT_S));
  return { template, zone, w, rampStart, nose, parallelEnd, egoFront, durationTicks, cutFront };
}

function provenanceOf(d) {
  const provenance = {};
  const synthetic = `the T3/T7 probe fixture (${PROBE_SET} MAIN, ENTRANCE, RAMP; plan constants register "Vd 100, 3 lanes, car only")`;
  cite(provenance, "mainline", MAIN, "assumed", `${synthetic}; synthetic geometry, not a measured site`);
  cite(provenance, "lane_width_m", d.w, "source", "the design-code minimum for the design speed (research/freeway-design-code.mjs laneWidthRange, via buildFreewayTemplate)");
  cite(provenance, "entrance", { ...ENTRANCE }, "assumed", `${synthetic}: ramp 60 km/h, ramp 150 m, nose at 300 m, parallel (dead-end) acceleration lane`);
  cite(provenance, "acceleration_lane", "dead-end", "source", "controller decision 2026-12-08 and merge-probe X2 (docs/superpowers/research/2026-12-08-v04-merge-probe.md section 1.4, option 3): the exclusive end-merge caps at 603 veh/h");
  cite(provenance, "parallel_part_m", [d.nose, d.parallelEnd], "source", "zone req-e1 of the template: nose + ML (規範 table of acceleration lane lengths via research/freeway-elements.mjs layoutEntrance)");
  cite(provenance, "gap_time_s", TIGHT_GAP_S, "source", "port/suite/v1/cutin.mjs TIGHT_GAP_S (the E1/S1 tight version, plan section 3.3)");
  cite(provenance, "cut_tick", CUT_TICK, "source", "port/suite/v1/cutin.mjs CUT_TICK");
  cite(provenance, "speeds_mps", { ego: FOLLOWER_MPS, ramp_car: CUTTER_MPS }, "assumed", "port/suite/v1/cutin.mjs FOLLOWER_MPS and CUTTER_MPS (demonstration values; the ramp lane limit is 16.7 m/s)");
  cite(provenance, "lateral_target_m", d.w, "source", "one lane width to the left of the acceleration lane, the centre of lane 0 (port/suite/v1/cutin.mjs CUT_TARGET_M is one lane width)");
  cite(provenance, "cut_front_m_past_nose", CUT_FRONT_ABOVE_NOSE_M, "assumed", "the ramp car's front 20 m past the nose at the cut tick, so the body is inside the parallel part; fixed before any run");
  cite(provenance, "ego_front_m", d.egoFront, "source", "port/suite/v1/cutin.mjs cutInParts formula: the bumper gap at the cut tick equals the time gap times the ego speed");
  cite(provenance, "duration_ticks", d.durationTicks, "source", "the ticks until the ramp car's rear reaches the end of the parallel part at its speed, so the lateral offset (measured from the route lane) stays valid");
  cite(provenance, "background_veh_per_h", BACKGROUND_VPH, "assumed", `light density on lanes 1 and 2: ${PROBE_SET} f0Flows mainline per-lane flow (500 veh/h); seeded initial placement over [nose - 250 m, nose + 450 m] at the lane limit`);
  cite(provenance, "interaction", LATERAL_ONLY, "source", "port/suite/v1/matrix.mjs LATERAL_ONLY: only the lateral command is on (Task 9b)");
  cite(provenance, "seed", "background placement", "assumed", "the seed moves the background traffic on lanes 1 and 2 only; the cut-in itself is fixed");
  return provenance;
}

export const template = Object.freeze({ id: ID, family: "G12-F1", title: "A ramp car merges 0.8 s ahead of the ego at an entrance", backends: ["cpp"], fixedSeed: false,
  sources: ["docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md", "docs/superpowers/research/2026-12-08-v04-merge-probe.md", "port/suite/v1/cutin.mjs"],
  get provenance() { return provenanceOf(describe()); } });

export function build(seed) {
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error(`seed must be a non-negative integer: ${seed}`);
  const d = describe();
  const parts = cutInParts({ follower: { id: EGO_ID, lane: "through-0", front: d.egoFront }, cutter: { id: RAMP_CAR_ID, lane: RAMP_LANE }, cutterTarget: d.w, gapS: TIGHT_GAP_S });
  const arrivals = parts.vehicles.map(item => ({ id: item.id, tick: item.tick, type: "car", start_lane_id: item.lane, end_lane_id: item.lane, desired_mps: item.desired,
    entry_front_s_m: item.id === RAMP_CAR_ID ? Math.round((item.front - d.rampStart) * 100) / 100 : item.front, entry_speed_mps: item.speed }));
  const limit = laneLimit(d.template, "through-1");
  for (const lane of ["through-1", "through-2"]) {
    arrivals.push(...seededLane({ lane, prefix: "bg", seed, rateVph: BACKGROUND_VPH, speedMps: limit, from: d.nose - 250, to: d.nose + 450 }));
  }
  const scenario = packageScenario(d.template, arrivals, { durationTicks: d.durationTicks, seed, closedLoop: { interaction: structuredClone(LATERAL_ONLY), behaviour_legacy: "off" } });
  const schedule = new Map();
  for (const { tick, note, assumed, ...fields } of lateralHold(RAMP_CAR_ID, CUT_TICK, d.durationTicks, d.w)) schedule.set(tick, { target_tick: tick, ...fields });
  const ego = arrivals.find(row => row.id === EGO_ID);
  return freewayBuild({ id: ID, scenario, schedule, egoArrival: ego, durationTicks: d.durationTicks, seed, subSeeds: { background: deriveSeed(seed, "bg") },
    extra: { roles: { ego: EGO_ID, cutter: RAMP_CAR_ID }, params: { gap_time_s: TIGHT_GAP_S, cut_tick: CUT_TICK, lateral_target_m: d.w, parallel_part_m: [d.nose, d.parallelEnd] } } });
}
