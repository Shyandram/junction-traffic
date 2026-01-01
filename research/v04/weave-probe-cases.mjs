// v0.4 T9: the scenarios of the three controller-extension probe cases (research/v04/weave-probe.mjs). Every number here is a fixture written
// before any run and not changed after one:
//   f3-heavy   port/suite/freeway F3, density heavy (1,500 veh/h per lane, an assumption of that template), dev seeds
//   diamond, parclo_a2   the T10a runs (research/v04/interchange-run.mjs, fixture demand, 600 s)
//   weave      the F1 weave fixture of research/freeway-template-f1.test.mjs (U8a: 2 lanes, Vd 100, entrance e1 at 600 m, exit x1 at nose + `nose_m`,
//              admission 120 s, run 600 s), with the same demand periods as that test. nose 360 m is the test's value; 220 m is the F1 cloverleaf
//              e1 to x2 weave length (F1 final-gate section 7). The demand periods are the test's, copied.
import * as freeway from "../freeway-template.mjs";
import { buildInterchangeScenario } from "./interchange-run.mjs";
import { buildScenario, standaloneScenario } from "../../port/suite/freeway/index.mjs";

const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 3000, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const DEAD_END = { acceleration_lane: "dead-end" };
const CRUISE = 25; // the test's fixture speed
export const YIELD_DECEL_MPS2 = 2.0; // [assumption] written before use, probe doc section 4.1
export const WEAVE_ADMIT_S = 120, WEAVE_RUN_S = 600;

const car = (id, start_lane_id, end_lane_id, tick, over = {}) => ({ id, tick, type: "car", start_lane_id, end_lane_id, desired_mps: CRUISE, entry_speed_mps: 15, ...over });

export function weaveDemand() {
  const rows = [];
  const every = (periodS, firstS, make) => { for (let k = 0; firstS + k * periodS < WEAVE_ADMIT_S; k += 1) rows.push(make(Math.round((firstS + k * periodS) * 10) + 1, k)); };
  every(10, 0, (tick, k) => car(`enter${k}`, "ramp-e1", "through-0", tick));
  every(20, 5, (tick, k) => car(`ramp${k}`, "ramp-e1", "ramp-x1", tick));
  every(12, 2, (tick, k) => car(`out1-${k}`, "through-1", "ramp-x1", tick, { entry_speed_mps: CRUISE }));
  every(24, 8, (tick, k) => car(`out0-${k}`, "through-0", "ramp-x1", tick, { entry_speed_mps: CRUISE }));
  every(8, 1, (tick, k) => car(`thru1-${k}`, "through-1", "through-1", tick, { entry_speed_mps: CRUISE }));
  every(15, 3, (tick, k) => car(`thru0-${k}`, "through-0", "through-0", tick, { entry_speed_mps: CRUISE }));
  return rows;
}

// continuations false (default): the arrivals carry no missed-exit continuation, as the F1 interchange arrival builder writes them (T3 finding X3).
export function weaveScenario({ nose_m = 360, switches, demand = weaveDemand(), duration_s = WEAVE_RUN_S, seed = 1, continuations = false } = {}) {
  const entrance = { kind: "entrance_parallel", id: "e1", side: "right", at_m: 600, ramp_lanes: 1, ...RAMP };
  const exit = { kind: "exit_parallel", id: "x1", side: "right", at_m: 600 + nose_m, ...RAMP };
  const template = freeway.buildFreewayTemplate({ mainline: MAIN, elements: [entrance, exit], vehicle_types: ["car"] }, DEAD_END, { lowering: "f1" });
  const closed_loop = { following: "leader-braking-v1", ...(switches && { freeway: switches }) };
  const scenario = freeway.freewayScenario(template, { arrivals: demand, duration_ticks: duration_s * 10, seed, closed_loop });
  if (!continuations) for (const row of scenario.arrivals) delete row.missed_exit_end_lane_id;
  return { scenario, template };
}

// cooperative_yield: the zone parameter on every required zone (docs/superpowers/research/2026-12-08-v04-weave-probe.md section 4.1).
function withYield(scenario, switches) {
  if (switches?.cooperative_yield) for (const zone of scenario.map.lane_change_zones) if (zone.trigger === undefined) zone.yield_decel_mps2 = YIELD_DECEL_MPS2;
}

export async function scenarioFor(name, seed, { density = "heavy", switches, nose_m, continuations } = {}) {
  if (name === "f3-heavy") {
    const build = buildScenario("freeway/f3-lane-drop", seed, { density });
    const scenario = standaloneScenario(build);
    if (switches) scenario.manifest.closed_loop.freeway = switches;
    withYield(scenario, switches);
    return { scenario, extra: { density, ego: build.ego.id, ego_entry_tick: build.ego.entryTick } };
  }
  if (name === "diamond" || name === "parclo_a2") {
    const { scenario } = buildInterchangeScenario({ type: name, seed, switches });
    withYield(scenario, switches);
    return { scenario, extra: {} };
  }
  if (name === "weave") {
    const { scenario } = weaveScenario({ nose_m: nose_m ?? 360, switches, seed, continuations });
    withYield(scenario, switches);
    return { scenario, extra: { nose_m: nose_m ?? 360 } };
  }
  throw new Error(`unknown probe case ${name}`);
}
