// F2, freeway exit weave (v0.4 Task 11b). The ego drives on the outer through lane (through-0) and needs the exit, across a weave: the F1 weave lowering of
// research/freeway-template.mjs joins the entrance e1 and the exit x1 by one auxiliary (weave) lane `ramp-e1`, with two opposed required zones on the same stretch:
// `req-e1` (weave lane to through-0, entering cars) and `req-x1-0` (through-0 to weave lane, the ego and the other exit-bound cars). `closed_loop.freeway.weave_priority`
// is on (T9, V-07): a car waiting on the weave lane has priority, and a through-lane waiter that has no way across takes its own lane as the continuation, so a car that
// cannot weave gets a counted `missed_exit` event instead of holding the through lane for ever (T9 probe section 3: without it 37 of 56 cars stall). The continuation of
// every exit-bound through-lane arrival is written by freewayScenario inside the freeway block (T5b, V-08). The exit is then either taken or missed; both are events.
// Demand is seeded Poisson at the six flows of the F1 U8a weave fixture; the ego is one more exit-bound arrival of through-0. The seed moves the Poisson arrivals and the ego entry tick.
import { EMERGENCY_VARIANTS, EGO_WINDOW_HALF_WIDTH_TICKS } from "../../template.mjs";
import { createDemand } from "../../../demand.mjs";
import { createRng, deriveSeed } from "../../../seeds.mjs";
import { CAR_LENGTH_M, EGO_ID, NOSE_DISTANCES_M, STEP_NS, WEAVE_ENTRANCE, WEAVE_EXIT, WEAVE_MAIN, cite, freewayBuild, laneLimit, laneOf, laneWidth, packageScenario, weaveTemplate } from "../geometry.mjs";

export const ID = "freeway/f2-exit-weave";
export const WEAVE_LANE = "ramp-e1";
export const EXIT_LANE = "ramp-x1";
export const SWITCHES = Object.freeze({ version: "g12-v1", weave_priority: true }); // FREEWAY_BLOCK_VERSION (research/freeway-template.mjs:121); cooperative_yield stays off
// Veh/h per flow: 3600 / the period of each flow of the F1 U8a fixture (research/freeway-template-f1.test.mjs weaveDemand: every 10, 20, 12, 24, 8, 15 s), the same flows
// as the T9 weave probe (research/v04/weave-probe-cases.mjs weaveDemand). Poisson in place of periodic: seeded arrivals.
export const FLOWS_VPH = Object.freeze({ enter: 360, ramp: 180, out1: 300, out0: 150, thru1: 450, thru0: 240 });
export const DEMAND_S = 120; // F1 U8a ADMIT_S (research/freeway-template-f1.test.mjs)
export const DURATION_TICKS = 6000; // F1 U8a H_S 600 s (the same run length as research/v04/probe-set.mjs RUN_TICKS)
export const EGO_ANCHOR_TICK = 600; // [assumption] 60 s in, so the weave is populated when the ego arrives (it reaches the entrance nose about 22 s later)

function provenanceOf(noseM = NOSE_DISTANCES_M.fixture) {
  const t = weaveTemplate(noseM);
  const provenance = {};
  const fixture = "the F1 U8a weave fixture (research/freeway-template-f1.test.mjs: two lanes, Vd 100 rural, entrance e1 at 600 m); a test fixture, not a model value, synthetic geometry, not a measured site";
  cite(provenance, "mainline", { ...WEAVE_MAIN }, "assumed", fixture);
  cite(provenance, "lane_width_m", laneWidth(t), "source", "the design-code minimum for the design speed (research/freeway-design-code.mjs laneWidthRange, via buildFreewayTemplate)");
  cite(provenance, "entrance", { ...WEAVE_ENTRANCE }, "assumed", `${fixture}: ramp 60 km/h, ramp 150 m`);
  cite(provenance, "exit", { ...WEAVE_EXIT, at_m: WEAVE_ENTRANCE.at_m + noseM }, "assumed", `${fixture}: ramp 60 km/h, ramp 150 m, exit nose at the entrance nose plus the nose distance`);
  cite(provenance, "nose_distance_m", noseM, "source", `${noseM === NOSE_DISTANCES_M.cloverleaf ? "F1 final-gate section 7: the cloverleaf e1 to x2 weave length (220 m)" : "research/freeway-template-f1.test.mjs: the weave fixture's 360 m (exit x1 at 960 m, entrance e1 at 600 m)"}; both lengths are below 2Lr, so the weave fails the 2Lr row and is generated (F1 Task 9)`);
  cite(provenance, "lowering", "f1", "source", "research/freeway-template.mjs F1-R5, C-181: one weave lane from the entrance ramp to the exit nose, zones req-e1 and req-x1-0 opposed; acceleration_lane dead-end (F1-R4)");
  cite(provenance, "weave_lane_speed_limit_mps", laneLimit(t, WEAVE_LANE), "source", "the entrance ramp's design speed limit over the whole weave (research/freeway-template.mjs F1-C10)");
  cite(provenance, "freeway_switches", { ...SWITCHES }, "assumed", "weave_priority on, cooperative_yield off: the rule is built in T9 (V-07, docs/superpowers/research/2026-12-08-v04-weave-probe.md section 4.3, default off in the core; its rule row is not signed off, it ships in the simplest form); the block version is research/freeway-template.mjs FREEWAY_BLOCK_VERSION");
  cite(provenance, "flows_veh_per_h", { ...FLOWS_VPH }, "assumed", "3600 / the period of each flow of the F1 U8a fixture (10, 20, 12, 24, 8, 15 s: research/freeway-template-f1.test.mjs weaveDemand, the T9 probe flows); enter = ramp to through-0, ramp = ramp to exit, out1/out0 = through-1/through-0 to the exit, thru = through; Poisson instead of periodic");
  cite(provenance, "demand_s", DEMAND_S, "source", "research/freeway-template-f1.test.mjs ADMIT_S (120 s)");
  cite(provenance, "duration_ticks", DURATION_TICKS, "source", "research/freeway-template-f1.test.mjs H_S (600 s)");
  cite(provenance, "desired_speeds_mps", { weave_lane_flows: laneLimit(t, WEAVE_LANE), through_flows: laneLimit(t, "through-0") }, "assumed", "each flow desires the posted limit of its start lane (the probe demand's rule, research/v04/probe-set.mjs poisson): ramp-side flows 16.7 m/s, through flows 27.8 m/s; the F1 U8a fixture used one speed (25 m/s) for all, so entering cars here keep the ramp limit on the mainline (a limitation, fixed before any run)");
  cite(provenance, "ego_entry_window_ticks", [EGO_ANCHOR_TICK - EGO_WINDOW_HALF_WIDTH_TICKS, EGO_ANCHOR_TICK + EGO_WINDOW_HALF_WIDTH_TICKS], "assumed",
    `${EGO_WINDOW_HALF_WIDTH_TICKS} ticks either side of an anchor at tick ${EGO_ANCHOR_TICK} (port/suite/template.mjs EGO_WINDOW_HALF_WIDTH_TICKS); the anchor is 60 s in, inside the 120 s admission window`);
  cite(provenance, "ego_speed_mps", laneLimit(t, "through-0"), "assumed", "the ego enters at the lane limit and desires it, as the F3 ego and the probe demand do");
  cite(provenance, "ego_route", ["through-0", EXIT_LANE], "assumed", "the ego starts on the outer through lane and needs the exit: the case the weave makes hardest (it is among the through-0 to exit flow); its continuation is its own lane (T5b, V-08)");
  cite(provenance, "seed", "demand and ego entry", "assumed", "sub-seeds demand:<flow> (port/demand.mjs) and ego_entry (port/suite/template.mjs); the seed moves the Poisson arrivals and the ego's entry tick");
  return provenance;
}

export const template = Object.freeze({ id: ID, family: "G12-F2", title: "The ego takes an exit across a weave, against entering traffic", backends: ["cpp"], fixedSeed: false,
  noseDistances: Object.freeze({ ...NOSE_DISTANCES_M }),
  sources: ["docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md", "docs/superpowers/research/2026-12-08-v04-weave-probe.md", "research/freeway-template.mjs", "research/freeway-template-f1.test.mjs"],
  get provenance() { return provenanceOf(); } });
// The provenance of a given nose distance (the template's default is the fixture's 360 m).
export const provenanceFor = noseM => provenanceOf(noseM);

export function build(seed, { noseM = NOSE_DISTANCES_M.fixture } = {}) {
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error(`seed must be a non-negative integer: ${seed}`);
  if (!Object.values(NOSE_DISTANCES_M).includes(noseM)) throw new Error(`noseM must be one of ${Object.values(NOSE_DISTANCES_M).join(", ")}: ${noseM}`);
  const t = weaveTemplate(noseM);
  const limit = laneLimit(t, "through-0");
  const flow = (id, start, end, rate) => ({ id, start_lane_id: start, end_lane_ids: [end], rate_veh_per_h: rate, desired_mps: laneLimit(t, start), class_shares: { car: 1 }, exclude_variants: [...EMERGENCY_VARIANTS] });
  const entrances = [
    flow("enter", WEAVE_LANE, "through-0", FLOWS_VPH.enter), flow("ramp", WEAVE_LANE, EXIT_LANE, FLOWS_VPH.ramp),
    flow("out1", "through-1", EXIT_LANE, FLOWS_VPH.out1), flow("out0", "through-0", EXIT_LANE, FLOWS_VPH.out0),
    flow("thru1", "through-1", "through-1", FLOWS_VPH.thru1), flow("thru0", "through-0", "through-0", FLOWS_VPH.thru0),
  ];
  const demand = createDemand({ entrances, seed: deriveSeed(seed, "demand"), stepNs: STEP_NS, durationTicks: DEMAND_S * 10 });
  const arrivals = [];
  for (const [tick, rows] of demand) {
    for (const { variant, ...row } of rows) arrivals.push({ ...row, tick, type: "car", entry_front_s_m: Math.max(row.entry_front_s_m, CAR_LENGTH_M), entry_speed_mps: laneLimit(t, row.start_lane_id) });
  }
  const entrySeed = deriveSeed(seed, "ego_entry");
  const [first, last] = [EGO_ANCHOR_TICK - EGO_WINDOW_HALF_WIDTH_TICKS, EGO_ANCHOR_TICK + EGO_WINDOW_HALF_WIDTH_TICKS];
  const entryTick = first + Math.floor(createRng(entrySeed)() * (last - first + 1));
  const ego = { id: EGO_ID, tick: entryTick, type: "car", start_lane_id: "through-0", end_lane_id: EXIT_LANE, desired_mps: limit, entry_speed_mps: limit };
  arrivals.push(ego);
  arrivals.sort((a, b) => a.tick - b.tick || a.id.localeCompare(b.id));
  const scenario = packageScenario(t, arrivals, { durationTicks: DURATION_TICKS, seed, closedLoop: { freeway: { ...SWITCHES } } });
  const exitLane = laneOf(t, EXIT_LANE);
  return freewayBuild({ id: ID, scenario, egoArrival: ego, durationTicks: DURATION_TICKS, seed, subSeeds: { demand: deriveSeed(seed, "demand"), ego_entry: entrySeed },
    extra: { roles: { ego: EGO_ID }, routeLengthM: exitLane.reference_s_m[1],
      params: { nose_distance_m: noseM, flows_veh_per_h: { ...FLOWS_VPH }, freeway_switches: { ...SWITCHES } } } });
}
