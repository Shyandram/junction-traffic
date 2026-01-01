import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { SCENARIO_FORMAT, validateScenario } from "./scenario.mjs";

const load = () => JSON.parse(readFileSync(new URL("./fixtures/crossing.scenario.json", import.meta.url), "utf8"));
const codes = result => result.issues.map(row => row.code);
const blocking = result => result.issues.filter(row => row.level === "block").map(row => row.code);
const mutate = change => { const scenario = load(); change(scenario); return validateScenario(scenario); };

test("the demo crossing is valid and defaults are labelled assumptions", () => {
  const result = validateScenario(load());
  assert.deepEqual(blocking(result), []);
  assert.equal(result.scenario.format, SCENARIO_FORMAT);
  assert.equal(result.scenario.roads[0].lane_width_m, 3.25);
  assert.ok(result.assumptions.some(row => row.field === "lane_width_m" && row.status === "假設"));
  assert.ok(result.assumptions.some(row => row.field === "junctions.c.corner_radius_m") === false, "explicit radius is not an assumption");
  assert.equal(result.scenario.run.engine, "cpp");
});

test("a missing corner radius becomes the labelled default", () => {
  const result = mutate(s => { delete s.junctions[0].corner_radius_m; });
  assert.equal(result.scenario.junctions[0].corner_radius_m, 8);
  assert.ok(result.assumptions.some(row => row.field === "junctions.c.corner_radius_m" && row.status === "假設"));
});

test("the input is never mutated and results are frozen-equal across calls", () => {
  const input = load();
  const copy = structuredClone(input);
  const a = validateScenario(input), b = validateScenario(input);
  assert.deepEqual(input, copy);
  assert.deepEqual(a, b);
});

test("rejects bad documents", () => {
  assert.ok(blocking(validateScenario(null)).includes("not_object"));
  assert.ok(blocking(mutate(s => { s.format = "other"; })).includes("bad_format"));
  assert.ok(blocking(mutate(s => { s.id = "../evil"; })).includes("bad_id"));
  assert.ok(blocking(mutate(s => { s.id = ""; })).includes("bad_id"));
});

test("rejects bad nodes and roads", () => {
  assert.ok(blocking(mutate(s => { s.nodes.push({ id: "c", x: 1, y: 1 }); })).includes("duplicate_id"));
  assert.ok(blocking(mutate(s => { s.nodes[1].x = "far"; })).includes("bad_number"));
  assert.ok(blocking(mutate(s => { s.roads[0].to = "nowhere"; })).includes("unknown_node"));
  assert.ok(blocking(mutate(s => { s.roads[0].to = "c"; })).includes("road_loop"));
  assert.ok(blocking(mutate(s => { s.roads[0].lanes = { forward: 0, backward: 0 }; })).includes("no_lanes"));
  assert.ok(blocking(mutate(s => { s.roads[0].lanes = { forward: 9, backward: 1 }; })).includes("bad_lane_count"));
  assert.ok(blocking(mutate(s => { s.roads[0].lane_width_m = -1; })).includes("bad_number"));
  assert.ok(blocking(mutate(s => { s.roads[0].allowed_types = ["spaceship"]; })).includes("bad_vehicle_type"));
  assert.ok(blocking(mutate(s => { s.roads[0].turns = { forward: [["sideways"]] }; })).includes("bad_turn"));
  assert.ok(blocking(mutate(s => { s.roads[1].id = "rn"; })).includes("duplicate_id"));
  assert.ok(blocking(mutate(s => { s.nodes[1].x = 0; s.nodes[1].y = 0; })).includes("zero_length_road"));
});

test("rejects bad junctions", () => {
  assert.ok(blocking(mutate(s => { s.junctions[0].node = "zz"; })).includes("unknown_node"));
  assert.ok(blocking(mutate(s => { s.junctions[0].control = { type: "roundabout" }; })).includes("bad_control"));
  assert.ok(blocking(mutate(s => { s.junctions[0].control = { type: "priority" }; })).includes("missing_roads"));
  assert.ok(blocking(mutate(s => { s.junctions[0].control = { type: "stop", stop_roads: ["rzz"] }; })).includes("unknown_road"));
  assert.ok(blocking(mutate(s => { s.junctions[0].corner_radius_m = 0; })).includes("bad_number"));
  assert.ok(blocking(mutate(s => { s.junctions.push(structuredClone(s.junctions[0])); })).includes("duplicate_id"));
  assert.ok(blocking(mutate(s => { s.junctions[0].signal = { phases: [{ movements: [{ road: "rzz" }], green_s: 10 }] }; })).includes("unknown_road"));
  assert.ok(blocking(mutate(s => { s.junctions[0].signal = { green_s: 0 }; })).includes("bad_number"));
  assert.ok(blocking(mutate(s => { s.junctions[0].corner_radii = { "rn|rzz": 5 }; })).includes("unknown_road"));
});

test("rejects bad demand, ego, events and run", () => {
  assert.ok(blocking(mutate(s => { s.demand.entries[0].node = "c"; })).includes("entry_not_end"));
  assert.ok(blocking(mutate(s => { s.demand.entries[0].vehicles_per_hour = -5; })).includes("bad_number"));
  assert.ok(blocking(mutate(s => { s.demand.entries[0].mix = { car: 0 }; })).includes("bad_mix"));
  assert.ok(blocking(mutate(s => { s.demand.entries[0].destinations = { nowhere: 1 }; })).includes("unknown_node"));
  assert.ok(blocking(mutate(s => { s.demand.arrival = "bursty"; })).includes("bad_arrival"));
  assert.ok(blocking(mutate(s => { s.demand.seed = 1.5; })).includes("bad_number"));
  assert.ok(blocking(mutate(s => { s.run.engine = "js"; })).includes("engine_cpp_only"));
  assert.ok(blocking(mutate(s => { s.run.duration_s = 100000; })).includes("bad_number"));
  assert.ok(blocking(mutate(s => { s.events = [{ id: "x", kind: "meteor" }]; })).includes("bad_event_kind"));
  assert.ok(blocking(mutate(s => { s.ego = { speed_mps: 5 }; })).includes("missing_field"));
  assert.ok(blocking(mutate(s => { s.ego = { road: "rn", direction: "forward", lane_index: 0, s_m: 10, speed_mps: -1, destination: "n" }; })).includes("bad_number"));
});

test("accepts a well-formed ego and events", () => {
  const result = mutate(s => {
    s.ego = { road: "rw", direction: "backward", lane_index: 0, s_m: 20, speed_mps: 8, destination: "e", script: [{ from_s: 5, until_s: 9, target_speed_mps: 3 }] };
    s.events = [
      { id: "ev1", kind: "breakdown", road: "re", direction: "forward", lane_index: 0, s_m: 60, from_s: 10, until_s: 80 },
      { id: "ev2", kind: "closure", road: "rn", direction: "forward", lane_index: 0, from_s: 20, until_s: 40 },
      { id: "ev3", kind: "pedestrian", road: "rs", s_m: 50, from_s: 15, speed_mps: 1.4 },
      { id: "ev4", kind: "weather", condition: "rain", rain_mm_h: 10, grip_scale: 0.8, visibility_m: 300 },
    ];
  });
  assert.deepEqual(blocking(result), []);
});
