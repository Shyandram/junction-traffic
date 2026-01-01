import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compileScenario } from "./compile.mjs";

const load = change => {
  const scenario = JSON.parse(readFileSync(new URL("./fixtures/crossing.scenario.json", import.meta.url), "utf8"));
  change?.(scenario);
  return scenario;
};

test("compiling twice gives identical files and hashes", () => {
  const a = compileScenario(load()), b = compileScenario(load());
  assert.ok(a.ok);
  assert.deepEqual(a.files, b.files);
  assert.deepEqual(a.hashes, b.hashes);
  assert.equal(a.package_sha256, b.package_sha256);
  assert.equal(a.scenario_sha256, b.scenario_sha256);
  assert.match(a.package_sha256, /^[0-9a-f]{64}$/);
});

test("key order in the scenario file does not change the hashes, a content change does", () => {
  const original = load();
  const shuffled = Object.fromEntries(Object.entries(original).reverse());
  assert.equal(compileScenario(shuffled).scenario_sha256, compileScenario(original).scenario_sha256);
  const changed = load(s => { s.junctions[0].signal.green_s = 21; });
  assert.notEqual(compileScenario(changed).package_sha256, compileScenario(original).package_sha256);
  assert.notEqual(compileScenario(load(s => { s.demand.seed = 8; s.demand.arrival = "poisson"; })).hashes["arrivals.json"], compileScenario(load(s => { s.demand.arrival = "poisson"; })).hashes["arrivals.json"]);
});

test("the demo package has the files and manifest the core needs", () => {
  const result = compileScenario(load());
  assert.deepEqual(Object.keys(result.files).sort(), ["arrivals.json", "manifest.json", "map.json", "signals.json"]);
  const manifest = JSON.parse(result.files["manifest.json"]);
  assert.equal(manifest.step_ns, 100_000_000);
  assert.equal(manifest.duration_ticks, 1200);
  assert.equal(manifest.closed_loop.model, "lane-following-v1");
  assert.equal(manifest.closed_loop.external_flow, undefined, "no boundary exchange without an ego or breakdown");
  const map = JSON.parse(result.files["map.json"]);
  assert.equal(map.lanes.length, 8);
  assert.ok(map.signal_groups.length >= 2);
  assert.equal(map.import_metadata, undefined, "no OSM provenance on a user-drawn map");
  assert.equal(map.user_scenario.id, "crossing-demo");
  const arrivals = JSON.parse(result.files["arrivals.json"]);
  assert.ok(arrivals.length > 15);
});

test("ego and breakdown switch on the boundary exchange and write actions.jsonl", () => {
  const result = compileScenario(load(s => {
    s.ego = { road: "rw", direction: "backward", lane_index: 0, s_m: 30, speed_mps: 8, destination: "e", script: [{ from_s: 5, lateral_target_m: 0.5 }] };
    s.events = [{ id: "b1", kind: "breakdown", road: "re", direction: "forward", lane_index: 0, s_m: 60, from_s: 10 }];
  }));
  assert.ok(result.ok, JSON.stringify(result.report.issues));
  const manifest = JSON.parse(result.files["manifest.json"]);
  assert.equal(manifest.closed_loop.external_flow, true);
  assert.equal(manifest.closed_loop.boundary_exchange, "synchronous-v1");
  assert.equal(manifest.closed_loop.interaction.lateral, true);
  const rows = result.files["actions.jsonl"].trim().split("\n").map(line => JSON.parse(line));
  assert.equal(rows.length, 1200);
  assert.equal(rows[0].arrivals[0].id, "ego");
});

test("sidecars appear only when the scenario has them", () => {
  const result = compileScenario(load(s => { s.events = [
    { id: "c1", kind: "closure", road: "rn", direction: "forward", lane_index: 0, from_s: 20, until_s: 40 },
    { id: "p1", kind: "pedestrian", road: "rs", s_m: 50, from_s: 15 },
    { id: "w1", kind: "weather", condition: "rain", rain_mm_h: 10, grip_scale: 0.8, visibility_m: 300 }]; }));
  assert.ok(result.ok);
  for (const name of ["closures.json", "pedestrians.json", "weather.json"]) assert.ok(result.files[name], name);
  assert.equal(JSON.parse(result.files["map.json"]).crosswalks.length, 1);
});

test("a scenario with an uncontrolled crossing compiles without conflict lists (the core would refuse them)", () => {
  const result = compileScenario(load(s => { s.junctions[0].control = { type: "none" }; }));
  assert.ok(result.ok);
  const map = JSON.parse(result.files["map.json"]);
  assert.ok(map.movements.every(m => m.conflict_movement_ids === undefined));
  assert.equal(map.stop_lines.length, 0);
  assert.equal(result.files["signals.json"], undefined);
});

test("an invalid scenario returns its issues and no files", () => {
  const result = compileScenario({ format: "nope" });
  assert.equal(result.ok, false);
  assert.equal(result.files, null);
  assert.ok(result.report.issues.some(row => row.code === "bad_format"));
});

test("odd but legal scenarios never throw: random geometry and lane counts either compile to a valid map or come back with block rows", () => {
  let state = 12345;
  const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
  let compiled = 0, blocked = 0;
  for (let i = 0; i < 60; i++) {
    const s = load();
    for (const node of s.nodes) { node.x += (random() - 0.5) * 80; node.y += (random() - 0.5) * 80; }
    for (const road of s.roads) road.lanes = { forward: Math.floor(random() * 4), backward: Math.floor(random() * 4) };
    s.junctions[0].corner_radius_m = 0.5 + random() * 40;
    s.junctions[0].control = { type: ["none", "signal", "all_way_stop", "priority", "stop"][Math.floor(random() * 5)], major_roads: ["rn", "rs"], stop_roads: ["re"] };
    if (random() < 0.3) s.roads[1].via = [[(random() - 0.5) * 100, -40 - random() * 40]];
    let result;
    assert.doesNotThrow(() => { result = compileScenario(s); }, `iteration ${i}`);
    assert.equal(typeof result.ok, "boolean");
    if (result.ok) { compiled++; assert.ok(result.files["map.json"]); } else { blocked++; assert.ok(result.report.issues.some(row => row.level === "block")); }
  }
  assert.ok(compiled > 5 && blocked > 5, `compiled ${compiled}, blocked ${blocked}`);
});
