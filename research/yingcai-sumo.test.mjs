import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { sumoActorPose } from "./sumo-native-replay.mjs";
import { buildSumoInputs, pairEngineResults, summarizeSumoPassages } from "./yingcai-sumo.mjs";
import { createYingcaiScenario, loadYingcaiInputs } from "./yingcai-turn-demand.mjs";
import { loadCorridorClassCounts, prepareMixedYingcai } from "./yingcai-mixed-traffic.mjs";
import { compareMixedYingcai } from "./yingcai-mixed-sumo.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";

const data = await loadYingcaiInputs();

test("the native SUMO observation uses the original vehicle id and converts front to center", () => {
  const model = { request: { id: "turn-1", type: "car" } };
  const row = ["v0", "L0_0", 12, 19, 2, 0, 90, 5];
  const agent = sumoActorPose(row, model, { lane_id: "fast-east", start_m: 0 });
  assert.equal(agent.id, "turn-1");
  assert.equal(agent.lane_id, "fast-east");
  const half = corridorVehicleFootprint("car").length_m / 2; // SUMO reports the front (s 12, x 19); the corridor uses the centre
  assert.equal(agent.s_m, 12 - half);
  assert.deepEqual(agent.position_m, [19 - half, 2, 0]);
  assert.deepEqual(agent.velocity_mps, [5, 0, 0]);
  assert.throws(() => sumoActorPose(row, model, undefined), /lane/i);
  assert.throws(() => sumoActorPose([...row.slice(0, -1), -5], model, { lane_id: "fast-east", start_m: 0 }), /speed/i);
});

test("exports all explicit lane links, common demand and the original fixed phase lengths", () => {
  const input = createYingcaiScenario(data, "am", "parallel-through");
  const model = buildSumoInputs(input);
  assert.equal(model.edges.size, 22);
  assert.equal(model.links.length, 27);
  assert.equal(model.vehicles.size, 5957);
  assert.equal(model.phases.reduce((total, { duration }) => total + duration, 0), 180);
  assert.equal(model.phases[0].duration, 54);
  assert.equal(model.phases[0].state.replace(/r/g, "").length, 8);
  assert.equal((model.files["trips.rou.xml"].match(/<vehicle /g) ?? []).length, 5957);
  assert.equal((model.files["network.con.xml"].match(/<connection /g) ?? []).length, 27);
  assert.deepEqual([...model.vehicles.values()].map(row => row.request), input.scenario.arrivals);
});

test("exports the same classified requests and explicit motorcycle permissions", async () => {
  const fleet = await loadCorridorClassCounts();
  const input = prepareMixedYingcai(data, fleet, "am", "tai12-1");
  const model = buildSumoInputs(input);
  const routeFile = model.files["trips.rou.xml"];
  const motorcycle = corridorVehicleFootprint("motorcycle");
  assert.match(routeFile, new RegExp(`vType id="pcu-motorcycle" vClass="motorcycle"[^\\n]*length="${motorcycle.length_m}"[^\\n]*width="${motorcycle.width_m}"[^\\n]*accel="3"[^\\n]*decel="3.5"`));
  assert.equal((routeFile.match(/<vehicle id="v\d+" type="pcu-motorcycle"/g) ?? []).length, 2576);
  assert.deepEqual([...model.vehicles.values()].map(row => row.request), input.scenario.arrivals);
  const fast = input.scenario.arrivals.find(row => row.start_lane_id.includes("-fast:"));
  fast.type = "motorcycle";
  assert.throws(() => buildSumoInputs(input), /lane permissions/i);
});

test("counts two motorcycles as one PCU and rejects a mismatch in SUMO vehicle type", () => {
  const first = { id: "a>b#1", start_lane_id: "a", end_lane_id: "b", tick: 50, type: "car" };
  const motorcycles = [2, 3].map(i => ({ ...first, id: `a>b#${i}`, type: "motorcycle" }));
  const vehicles = new Map([first, ...motorcycles].map((request, i) => [`v${i}`,
    { request, edges: "a b", sumoType: i ? "pcu-motorcycle" : "pcu" }]));
  const period = { turns: [{ id: "a>b", inlet: "a", outlet: "b", pcu: 2 }] };
  const xml = `<routes>
    <vehicle id="v0" type="pcu" depart="5.10" arrival="8.00"><route edges="a b" exitTimes="7.00 8.00"/></vehicle>
    <vehicle id="v1" type="pcu-motorcycle" depart="5.10"><route edges="a b" exitTimes="3600.10 -1"/></vehicle>
  </routes>`;
  const model = { vehicles, period, study: "tai12-1" };
  const result = summarizeSumoPassages(xml, model);
  assert.deepEqual([result.requested_vehicles, result.requested_pcu, result.crossed_during_window_pcu, result.crossed_after_window_pcu], [3, 2, 1, 0.5]);
  assert.equal(result.waiting_to_enter_at_end_pcu, 0.5);
  assert.equal(result.by_type.motorcycle.crossed_after_window, 1);
  assert.throws(() => summarizeSumoPassages(xml.replace('id="v1" type="pcu-motorcycle"', 'id="v1" type="pcu"'), model), /SUMO vehicle type mismatch/);
});

test("rejects a cross-engine match with changed vehicle counts or signal timing", () => {
  const arrivals = [{ id: "a>b#1", type: "car" }, { id: "a>b#2", type: "motorcycle" }, { id: "a>b#3", type: "motorcycle" }];
  const scenario = { manifest: { scenario_id: "matched", generation: { cycle_seconds: 180, green_seconds: { a: 48 } } }, arrivals };
  const input = { scenario, period: { total: 2, window: ["07:45", "08:45"], turns: [{ id: "a>b", pcu: 2 }] }, study: "tai12-1" };
  const row = { scenario: "matched", study: input.study, demand_sha256: createHash("sha256").update(JSON.stringify(arrivals)).digest("hex"),
    survey_window: input.period.window, requested_vehicles: 3, requested_pcu: 2, cycle_seconds: 180, green_seconds: { a: 48 },
    crossed_during_window: 3, crossed_during_window_pcu: 2,
    by_type: { car: { requested: 1, crossed_during_window: 1 }, motorcycle: { requested: 2, crossed_during_window: 2 } },
    movements: [{ id: "a>b", requested_pcu: 2, crossed_during_window_pcu: 2 }],
    footprints: { overlapping_frames: 0, swept_actors: { overlapping_intervals: 0 } } };
  assert.deepEqual(compareMixedYingcai(input, row, row).requested_by_type, { car: 1, motorcycle: 2 });
  assert.throws(() => compareMixedYingcai(input, row, { ...row, by_type: { ...row.by_type, motorcycle: { requested: 1 } } }), /vehicle class/);
  assert.throws(() => compareMixedYingcai(input, { ...row, green_seconds: { a: 49 } }, row), /phase plan/);
});

test("counts the approach edge exit independently of destination completion or late insertion", () => {
  const first = { id: "a>b#1", start_lane_id: "a", end_lane_id: "b", tick: 50 };
  const vehicles = new Map([['v0', { request: first, edges: "a b" }], ['v1', { request: { ...first, id: "a>b#2" }, edges: "a b" }],
    ['v2', { request: { ...first, id: "a>b#3" }, edges: "a b" }], ['v3', { request: { ...first, id: "a>b#4" }, edges: "a b" }]]);
  const period = { turns: [{ id: "a>b", inlet: "a", outlet: "b", pcu: 4 }] };
  const xml = `<routes>
    <vehicle id="v0" depart="5.10" arrival="3606.00"><route edges="a b" exitTimes="3600.00 3606.00"/></vehicle>
    <vehicle id="v1" depart="3600.00"><route edges="a b" exitTimes="3600.10 -1"/></vehicle>
    <vehicle id="v2" depart="4099.00"><route edges="a b" exitTimes="-1 -1"/></vehicle>
  </routes>`;
  const report = summarizeSumoPassages(xml, { vehicles, period });
  assert.deepEqual(report.movements[0], { id: "a>b", inlet: "a", outlet: "b", pcu: 4, admitted: 3,
    crossed_during_window: 1, crossed_after_window: 1, completed: 1 });
  assert.equal(report.not_crossed_at_end, 2);
  assert.equal(report.completed_trips, 1);
  assert.equal(report.active_at_end, 2);
  assert.equal(report.waiting_to_enter_at_end, 1);
  const links = [{ from: "a", to: "b", index: 0 }];
  const withSignal = summarizeSumoPassages(xml, { vehicles, period, links,
    phases: [{ duration: 60, state: "g" }, { duration: 3, state: "y" }, { duration: 117, state: "r" }] });
  assert.deepEqual(withSignal.peak_passage_signal_states, { green: 0, yellow: 0, red: 0, phase_boundary: 1 });
  assert.throws(() => summarizeSumoPassages(xml.replace('edges="a b"', 'edges="a c"'), { vehicles, period }), /route mismatch/i);
  assert.throws(() => summarizeSumoPassages(xml.replace('id="v2"', 'id="v1"'), { vehicles, period }), /duplicate/i);
  assert.throws(() => summarizeSumoPassages(xml.replace('exitTimes="3600.10 -1"', 'exitTimes="3600.10 4200"'), { vehicles, period }), /inconsistent/i);
});

test("pairs comparison results only when demand, period, timing and turn counts are identical", () => {
  const input = { scenario: "c01-am", survey_window: ["07:45", "08:45"], demand_sha256: "same-demand", requested_pcu: 4,
    cycle_seconds: 180, green_seconds: { a: 20 }, crossed_during_window: 3, waiting_to_enter_at_window_end: 1,
    inlets: { b: { crossed_during_window: 1 }, d: { crossed_during_window: 0 } }, movements: [{ id: "a>b", pcu: 4, crossed_during_window: 3 }] };
  const sumo = { cases: [input] }, serial = { cases: [{ ...input, crossed_during_window: 2 }] };
  const protectedReport = { cases: [{ ...input, scenario: "c01-am-protected", crossed_during_window: 2 }] };
  assert.deepEqual(pairEngineResults(sumo, serial, protectedReport)[0].peak_passages, { junction_serial: 2, junction_protected: 2, sumo: 3 });
  assert.throws(() => pairEngineResults(sumo, serial, { cases: [{ ...protectedReport.cases[0], demand_sha256: "different-demand" }] }), /support|demand/i);
  assert.throws(() => pairEngineResults(sumo, { cases: [{ ...serial.cases[0], green_seconds: { a: 21 } }] }, protectedReport), /phase/i);
});
