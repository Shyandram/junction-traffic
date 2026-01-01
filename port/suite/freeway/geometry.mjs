// Freeway AV templates, shared geometry and plumbing (v0.4 Task 11a; plan docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md).
// A freeway template is built on the F0 template skeleton (research/freeway-template.mjs buildFreewayTemplate / freewayScenario): the road,
// its lane lengths, the acceleration lane, the lane drop and the zones all come from the design code through that module, never from a number
// typed here. What is typed here is the fixture (how many lanes, where the element sits, what the traffic does) and every such number has a
// provenance entry: a `source` (file, line or table) or an `assumed` reason (G27 rule before fitting; nothing here was chosen after a run).
// The packages are C++-only: they use the closed-loop freeway key set and the lateral command, which the JS CorridorWorld does not run.
import { createHash } from "node:crypto";

import { canonicalJson } from "../../../studio/lab/provenance.mjs";
import { decisionSightDistance } from "../../../research/freeway-design-code.mjs";
import { buildFreewayTemplate, freewayScenario } from "../../../research/freeway-template.mjs";
import { createRng, deriveSeed } from "../../seeds.mjs";

export const STEP_NS = 100_000_000;
export const DT_S = 0.1;
export const CAR_LENGTH_M = 4.63; // port/suite/v1/matrix.mjs:17 (CAR_LENGTH_M); native/core/world/profile.h car length
export const EGO_ID = "ego";
export const LIMITS = Object.freeze({ egoBlockedS: 180, entryCapTicks: 600 }); // port/suite/v1/matrix.mjs:19 (LIMITS), the v1 episode limits
export const LEADER_HEADWAY_S = 1; // research/v04/probe-set.mjs:15 FOLLOWING (leader_headway_s 1), as the F1 tests

const PROBE_SET = "research/v04/probe-set.mjs";
const sha256Hex = text => createHash("sha256").update(text).digest("hex");

// The road fixture, the same as the T3 and T7 probes (plan constants register: "Vd 100, 3 lanes, car only" is a probe choice, [assumption]).
export const MAIN = Object.freeze({ design_speed_kph: 100, lanes: 3, length_m: 2000, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 });
// The entrance fixture, the same as the T3 and T7 probes (research/v04/probe-set.mjs ENTRANCE, RAMP): ramp design speed 60 km/h, ramp 150 m, nose at 300 m.
export const RAMP = Object.freeze({ ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 });
export const ENTRANCE = Object.freeze({ kind: "entrance_parallel", id: "e1", side: "right", at_m: 300, ramp_lanes: 1, ...RAMP });
// The lane drop: the taper starts at 1,200 m. [assumption] a station with the Sd window (decision sight distance, 規範 table 3.4) upstream of it and more than 600 m of
// lane after the taper end; the taper length itself is Vd/2 times the lane width (規範 4.3.5), read from the layout.
export const DROP = Object.freeze({ kind: "lane_drop", id: "d1", at_m: 1200 });

// The lateral-command switch of the Task 9b cells (port/suite/v1/matrix.mjs:89 LATERAL_ONLY): only `lateral` on.
export const LATERAL_ONLY = Object.freeze({ version: "g32-v1", reaction: false, jerk: false, intrusion: false, sidestep: false, lateral: true });

export const cite = (provenance, key, value, kind, text) => { provenance[key] = { value, [kind]: text }; };

let entrance = null, drop = null;
// The F0 template of the entrance with a parallel (dead-end) acceleration lane. The exclusive end-merge caps at about 600 veh/h (merge-probe X2), so it is not used.
export function entranceTemplate() {
  entrance ??= buildFreewayTemplate({ mainline: { ...MAIN }, elements: [{ ...ENTRANCE }], vehicle_types: ["car"] }, { acceleration_lane: "dead-end" });
  return entrance;
}
// The F0 template of the lane drop (dead-end lane with a required zone into lane 1, research/freeway-template.mjs, v0.4 T11a).
export function dropTemplate() {
  drop ??= buildFreewayTemplate({ mainline: { ...MAIN }, elements: [{ ...DROP }], vehicle_types: ["car"] });
  return drop;
}

// The weave fixture of F2 (v0.4 T11b): the F1 U8a weave of research/freeway-template-f1.test.mjs (two lanes, Vd 100 rural, entrance e1 at 600 m, exit x1 at the entrance
// nose plus the nose distance, the F1 weave lowering with the dead-end acceleration lane). The test's own comment: "every number below is a test fixture, not a model value".
export const WEAVE_MAIN = Object.freeze({ design_speed_kph: 100, lanes: 2, length_m: 3000, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 });
export const WEAVE_ENTRANCE = Object.freeze({ kind: "entrance_parallel", id: "e1", side: "right", at_m: 600, ramp_lanes: 1, ...RAMP });
export const WEAVE_EXIT = Object.freeze({ kind: "exit_parallel", id: "x1", side: "right", ...RAMP });
export const NOSE_DISTANCES_M = Object.freeze({ fixture: 360, cloverleaf: 220 }); // F1 test fixture (360 m); F1 final-gate section 7, the cloverleaf e1 to x2 weave length (220 m)

const weaves = new Map();
// The F1 weave template for a nose distance: one weave lane `ramp-e1` from the entrance ramp to the exit nose, zones `req-e1` and `req-x1-0` on the same stretch, opposed.
export function weaveTemplate(noseM = NOSE_DISTANCES_M.fixture) {
  if (!weaves.has(noseM)) {
    weaves.set(noseM, buildFreewayTemplate({ mainline: { ...WEAVE_MAIN }, elements: [{ ...WEAVE_ENTRANCE }, { ...WEAVE_EXIT, at_m: WEAVE_ENTRANCE.at_m + noseM }], vehicle_types: ["car"] },
      { acceleration_lane: "dead-end" }, { lowering: "f1" }));
  }
  return weaves.get(noseM);
}

export const laneOf = (template, id) => {
  const lane = template.map.lanes.find(item => item.id === id);
  if (!lane) throw new Error(`no lane ${id} in the template`);
  return lane;
};
export const laneLimit = (template, id) => laneOf(template, id).speed_limit_mps;
export const laneWidth = template => laneOf(template, "through-0").width_m;
export const sightDistanceM = () => decisionSightDistance(MAIN.design_speed_kph, MAIN.setting).value;

// freewayScenario with the manifest fields the synchronous boundary needs (external_flow, boundary_exchange: port/suite/v1 twoLaneScenario manifest).
// `closedLoop` is merged over those; arrivals are package arrivals (a required transfer is planned for those, native/core/world/scenario.cpp).
export function packageScenario(template, arrivals, { durationTicks, seed, closedLoop = {}, droppedLane = "wait" }) {
  const scenario = freewayScenario(template, { arrivals, duration_ticks: durationTicks, step_ns: STEP_NS, seed,
    closed_loop: { following: "leader-braking-v1", leader_headway_s: LEADER_HEADWAY_S, external_flow: true, boundary_exchange: "synchronous-v1", ...closedLoop },
    dropped_lane_continuation: droppedLane });
  scenario.manifest.scenario_id = `${scenario.manifest.scenario_id}`;
  return scenario;
}

// The build object the Episode takes (port/suite/v1/matrix.mjs buildCell, port/suite/template.mjs buildFromTemplate).
export function freewayBuild({ id, scenario, schedule = new Map(), egoArrival, durationTicks, seed, subSeeds, extra = {} }) {
  const sorted = new Map([...schedule].sort(([a], [b]) => a - b));
  return {
    scenario, schedule: sorted,
    ego: { id: EGO_ID, entryTick: egoArrival.tick, route: { start_lane_id: egoArrival.start_lane_id, end_lane_id: egoArrival.end_lane_id } },
    limits: { durationTicks, ...LIMITS },
    scenarioSha256: sha256Hex(canonicalJson({ scenario, schedule: [...sorted] })),
    subSeeds: { master: seed, ...subSeeds }, signalOffsetTicks: null, meetingTick: null, signalCycleTicks: null,
    scenarioId: id, ...extra,
  };
}

// Seeded initial traffic on one lane (a lane-local station window): spacing is exponential with the mean the rate and speed give, floored at the car length
// plus the leader headway at that speed so no two cars start closer than the following model keeps. Every car moves at `speedMps` (free flow), so the
// background does not interact with itself. Source of the rate: the caller's provenance.
export function seededLane({ lane, prefix, seed, rateVph, speedMps, from, to, tick = 1 }) {
  const rng = createRng(deriveSeed(seed, `${prefix}:${lane}`));
  const mean = 3600 * speedMps / rateVph; // metres between cars at this flow and speed (flow = density x speed)
  const floor = CAR_LENGTH_M + LEADER_HEADWAY_S * speedMps;
  const rows = [];
  let front = from;
  for (let n = 1; ; n += 1) {
    front += floor + (-Math.log(1 - rng()) * Math.max(0, mean - floor));
    if (front > to) break;
    rows.push({ id: `${prefix}-${lane}-${n}`, tick, type: "car", start_lane_id: lane, end_lane_id: lane, desired_mps: speedMps,
      entry_front_s_m: Math.round(front * 100) / 100, entry_speed_mps: speedMps });
  }
  // The core admits one arrival per lane and tick, and an arrival admitted after its own tick enters at rest (native/core/world/world.cpp try_admit_to_road, speed 0
  // unless current_tick == req.tick), so the leader goes first and each car after it one tick later; positions are the stations at its own tick.
  return rows.reverse().map((row, index) => ({ ...row, tick: row.tick + index }));
}

export { PROBE_SET };
