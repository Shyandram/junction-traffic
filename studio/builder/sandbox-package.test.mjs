import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { COMMON_SETTINGS, SCENARIOS } from "../sandbox/scenarios.js";
import { CAPABILITY, OFFERED_SCENARIOS, SandboxExportError, UNMAPPED_LEVELS, classWeights, sandboxPackage, uncoveredSettings } from "./sandbox-package.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const TOLERANCE = 1e-9; // K-40 (also used for the weight sums)
const work = mkdtempSync(join(tmpdir(), "v06-sandbox-package-"));
after(() => rmSync(work, { recursive: true, force: true }));

const parsed = (result, name) => JSON.parse(result.files[name]);
const row = (result, key) => result.unmapped.find(item => item.key === key);

test("v06 only the four built-in scenarios are offered and the loaded-map scenario is not", () => {
  assert.deepEqual([...OFFERED_SCENARIOS], SCENARIOS.map(scenario => scenario.id));
  assert.deepEqual([...OFFERED_SCENARIOS], ["junction", "narrow", "obstacle", "crash"]);
  for (const scenarioId of ["scene", "../x", "", "Junction", "junction/../narrow", undefined, 7]) {
    assert.throws(() => sandboxPackage({ scenarioId, durationS: 60 }), SandboxExportError, String(scenarioId));
  }
});

test("v06 each of the four scenarios exports a package the core accepts", { skip: CLI ? false : "JUNCTION_CORE_CLI is not set" }, () => {
  for (const scenarioId of OFFERED_SCENARIOS) {
    const result = sandboxPackage({ scenarioId, durationS: 10 });
    const directory = join(work, `accept-${scenarioId}`);
    rmSync(directory, { recursive: true, force: true });
    spawnSync("mkdir", ["-p", directory]);
    for (const [name, text] of Object.entries(result.files)) writeFileSync(join(directory, name), text);
    const run = spawnSync(CLI, [directory], { encoding: "utf8", maxBuffer: 1 << 28 });
    assert.equal(run.status, 0, `${scenarioId}: ${run.stderr}`);
    const lines = run.stdout.trim().split("\n");
    assert.equal(JSON.parse(lines[0]).type, "scene");
    assert.equal(lines.length, 102, `${scenarioId}: scene line, frame 0 and 100 steps`);
  }
});

test("v06 the same scenario, settings and seed export identical bytes", () => {
  for (const scenarioId of OFFERED_SCENARIOS) {
    const a = sandboxPackage({ scenarioId, settings: { seed: 3 }, durationS: 120 });
    const b = sandboxPackage({ scenarioId, settings: { seed: 3 }, durationS: 120 });
    assert.deepEqual(a.files, b.files);
    assert.equal(a.manifest_sha256, b.manifest_sha256);
    assert.match(a.manifest_sha256, /^[0-9a-f]{64}$/u);
    const other = sandboxPackage({ scenarioId, settings: { seed: 4 }, durationS: 120 });
    assert.notEqual(other.manifest_sha256, a.manifest_sha256, "the seed is part of the package");
  }
});

test("v06 the step is 100 ms and the duration is clamped to 10 to 3600 s", () => {
  const manifest = result => parsed(result, "manifest.json");
  assert.equal(manifest(sandboxPackage({ scenarioId: "crash", durationS: 60 })).step_ns, 100_000_000);
  assert.equal(manifest(sandboxPackage({ scenarioId: "crash", durationS: 60 })).duration_ticks, 600);
  assert.equal(manifest(sandboxPackage({ scenarioId: "crash", durationS: 1 })).duration_ticks, 100);
  assert.equal(manifest(sandboxPackage({ scenarioId: "crash", durationS: 99999 })).duration_ticks, 36000);
  assert.equal(manifest(sandboxPackage({ scenarioId: "crash" })).duration_ticks, 6000, "no duration means the 600 s of K-14");
  assert.throws(() => sandboxPackage({ scenarioId: "crash", durationS: Number.NaN }), SandboxExportError);
  assert.throws(() => sandboxPackage({ scenarioId: "crash", durationS: "60" }), SandboxExportError);
});

test("v06 a setting with no core field is listed in unmapped with a level and a reason and never dropped silently", () => {
  const result = sandboxPackage({ scenarioId: "junction", durationS: 60, settings: { trafficControl: "flagger", redRunner: 0.1, reaction: 0.5 } });
  for (const item of result.unmapped) {
    assert.deepEqual(Object.keys(item).sort(), ["key", "level", "reason", "value"]);
    assert.ok(UNMAPPED_LEVELS.includes(item.level), item.level);
    assert.ok(typeof item.reason === "string" && item.reason.length > 0);
  }
  assert.equal(row(result, "trafficControl").level, "blocked");
  assert.match(row(result, "trafficControl").reason, /延後/u);
  assert.equal(row(result, "trafficControl").value, "flagger");
  assert.equal(row(result, "redRunner").level, "ignored");
  assert.equal(row(result, "redRunner").value, 0.1);
  assert.equal(row(result, "reaction").level, "ignored");
  assert.equal(row(result, "fidelity").level, "ignored");
  assert.equal(row(sandboxPackage({ scenarioId: "junction", durationS: 60 }), "trafficControl"), undefined, "no flagger asked, no row");
});

test("v06 the settings that do map are not listed in unmapped", () => {
  const result = sandboxPackage({ scenarioId: "junction", durationS: 60 });
  for (const key of ["seed", "demandScale", "motorcycleShare", "heavyShare", "pedestrianScale", "greenNS", "greenEW", "approachRate", "turnShare", "lanesPerApproach", "leftTurnLane", "timeOfDay"]) {
    assert.equal(row(result, key), undefined, key);
  }
});

test("v06 every declared setting of the four scenarios is either mapped or listed, and an unknown key is refused", () => {
  for (const scenario of SCENARIOS) {
    const keys = [...COMMON_SETTINGS, ...scenario.settings].map(field => field.key);
    const result = sandboxPackage({ scenarioId: scenario.id, durationS: 30 });
    for (const item of result.unmapped) assert.ok([...keys, "rules"].some(key => item.key === key || item.key.startsWith(`${key}.`)), `${scenario.id}: ${item.key}`);
  }
  for (const settings of [{ packageDir: "/tmp/x" }, { "../y": 1 }, { greenNS: 20, notASetting: 1 }, { roadWidth: 4 }]) {
    assert.throws(() => sandboxPackage({ scenarioId: "junction", durationS: 30, settings }), SandboxExportError, JSON.stringify(settings));
  }
});

test("v06 the capability matrix describes every setting the panel shows, with a status and evidence", () => {
  assert.deepEqual(uncoveredSettings(), []);
  for (const [key, entry] of Object.entries(CAPABILITY)) {
    assert.ok(["core", "lossy", "none", "deferred"].includes(entry.status), key);
    assert.ok(entry.core && entry.evidence, key);
  }
});

test("v06 a value outside its declared range or option list is refused", () => {
  for (const settings of [{ heavyShare: 0.9 }, { heavyShare: -0.1 }, { heavyShare: "0.1" }, { weather: "hail" }, { seed: 1.5 }, { demandScale: Number.NaN }, { lanesPerApproach: null }]) {
    assert.throws(() => sandboxPackage({ scenarioId: "junction", durationS: 30, settings }), SandboxExportError, JSON.stringify(settings));
  }
  assert.throws(() => sandboxPackage({ scenarioId: "junction", durationS: 30, settings: [] }), SandboxExportError);
  assert.throws(() => sandboxPackage({ scenarioId: "junction", durationS: 30, settings: null }), SandboxExportError);
});

test("v06 weather settings map to closed_loop.weather ambient periods", () => {
  const clear = sandboxPackage({ scenarioId: "junction", durationS: 120 });
  assert.equal(parsed(clear, "manifest.json").closed_loop.weather, undefined, "clear weather writes no sidecar");
  const steady = sandboxPackage({ scenarioId: "junction", durationS: 120, settings: { weather: "rain" } });
  assert.equal(parsed(steady, "manifest.json").closed_loop.weather, "weather.json");
  const ambient = parsed(steady, "weather.json").ambient;
  assert.equal(ambient.condition, "rain");
  assert.ok(ambient.rain_mm_h > 0 && ambient.grip_scale > 0 && ambient.grip_scale < 1 && ambient.visibility_m > 0);

  // K-16: onset is cloudy until 60 s, then the chosen weather; clearing is the chosen weather until 120 s, then clear.
  const onset = parsed(sandboxPackage({ scenarioId: "junction", durationS: 300, settings: { weather: "rain", weatherChange: "onset" } }), "weather.json").ambient;
  assert.equal(onset.length, 2);
  assert.deepEqual([onset[0].tick, onset[0].until_tick, onset[0].condition], [0, 600, "cloudy"]);
  assert.deepEqual([onset[1].tick, onset[1].until_tick, onset[1].condition], [600, 3001, "rain"]);
  const clearing = parsed(sandboxPackage({ scenarioId: "junction", durationS: 300, settings: { weather: "fog", weatherChange: "clearing" } }), "weather.json").ambient;
  assert.deepEqual([clearing[0].tick, clearing[0].until_tick, clearing[0].condition], [0, 1200, "fog"]);
  assert.deepEqual([clearing[1].tick, clearing[1].until_tick, clearing[1].condition], [1200, 3001, "clear"]);
  assert.ok(clearing[0].visibility_m < clearing[1].visibility_m);
  const shortRun = parsed(sandboxPackage({ scenarioId: "junction", durationS: 30, settings: { weather: "rain", weatherChange: "onset" } }), "weather.json").ambient;
  assert.equal(shortRun.length, 1, "a run that ends before the change has one period");
  assert.equal(shortRun[0].until_tick, 301);

  const changed = sandboxPackage({ scenarioId: "junction", durationS: 300, settings: { weather: "rain", weatherChange: "onset" } });
  assert.equal(row(changed, "weatherChange").level, "approximated");
  assert.equal(row(steady, "weatherChange"), undefined);
  assert.equal(row(sandboxPackage({ scenarioId: "junction", durationS: 60, settings: { weather: "rain", windSpeed: 8 } }), "windSpeed").level, "ignored");
  const basic = sandboxPackage({ scenarioId: "junction", durationS: 60, settings: { weather: "rain", physics: "basic" } });
  assert.equal(parsed(basic, "manifest.json").closed_loop.weather, undefined, "the simplified physics has no weather, as in the sandbox");
  assert.equal(row(basic, "weather").level, "ignored");
});

test("v06 heavyShare and motorcycleShare map to the arrival class weights and the weights sum to 1", () => {
  // K-15: heavyShare 0, 0.04 (default) and 0.3; motorcycleShare 0.35 (default); the sum tolerance is K-40.
  for (const [heavy, car] of [[0, 0.65], [0.04, 0.61], [0.3, 0.35]]) {
    const weights = classWeights({ motorcycleShare: 0.35, heavyShare: heavy });
    assert.ok(Math.abs(weights.car - car) < TOLERANCE, `car at heavyShare ${heavy}`);
    assert.ok(Math.abs(weights.motorcycle - 0.35) < TOLERANCE);
    assert.ok(Math.abs(weights.heavy_vehicle - heavy) < TOLERANCE);
    assert.ok(Math.abs(weights.car + weights.motorcycle + weights.heavy_vehicle - 1) < TOLERANCE);
    const result = sandboxPackage({ scenarioId: "crash", durationS: 600, settings: { motorcycleShare: 0.35, heavyShare: heavy, rate: 2600 } });
    const recorded = parsed(result, "manifest.json").generation.class_weights;
    assert.deepEqual(recorded, weights);
    const types = new Set(parsed(result, "arrivals.json").map(arrival => arrival.type));
    assert.equal(types.has("heavy_vehicle"), heavy > 0, `heavy vehicles are drawn exactly when the weight is positive (${heavy})`);
    assert.equal(types.has("motorcycle"), true);
    assert.equal(types.has("car"), true);
  }
  // Defaults: the scenario's own defaults apply (narrow: 0.25 and 0.08).
  const narrow = parsed(sandboxPackage({ scenarioId: "narrow", durationS: 60 }), "manifest.json").generation.class_weights;
  assert.ok(Math.abs(narrow.motorcycle - 0.25) < TOLERANCE && Math.abs(narrow.heavy_vehicle - 0.08) < TOLERANCE && Math.abs(narrow.car - 0.67) < TOLERANCE);
  // A pair that adds up to more than 1 is scaled to 1 and says so.
  const over = sandboxPackage({ scenarioId: "crash", durationS: 60, settings: { motorcycleShare: 0.8, heavyShare: 0.3 } });
  const weights = parsed(over, "manifest.json").generation.class_weights;
  assert.ok(Math.abs(weights.car + weights.motorcycle + weights.heavy_vehicle - 1) < TOLERANCE);
  assert.equal(weights.car, 0);
  assert.equal(row(over, "motorcycleShare").level, "approximated");
});

test("v06 vehicleDetail class maps and variant is listed as approximated, with identical class weights", () => {
  const klass = sandboxPackage({ scenarioId: "crash", durationS: 60, settings: { vehicleDetail: "class" } });
  const variant = sandboxPackage({ scenarioId: "crash", durationS: 60, settings: { vehicleDetail: "variant" } });
  assert.equal(row(klass, "vehicleDetail"), undefined);
  assert.equal(row(variant, "vehicleDetail").level, "approximated");
  assert.deepEqual(parsed(klass, "manifest.json").generation.class_weights, parsed(variant, "manifest.json").generation.class_weights);
  assert.equal(klass.files["arrivals.json"], variant.files["arrivals.json"], "the detail level does not change which vehicles arrive");
});

test("v06 demandScale scales the arrivals and the arrivals follow the entry rate", () => {
  const count = settings => parsed(sandboxPackage({ scenarioId: "obstacle", durationS: 600, settings }), "arrivals.json").length;
  const base = count({});
  const double = count({ demandScale: 2 });
  assert.ok(double > base * 1.5 && double < base * 2.5, `${base} -> ${double}`);
  assert.equal(count({ eastRate: 60, westRate: 0 }) < base, true);
  const arrivals = parsed(sandboxPackage({ scenarioId: "obstacle", durationS: 60, settings: { westRate: 0 } }), "arrivals.json");
  assert.ok(arrivals.length > 0 && arrivals.every(arrival => arrival.start_lane_id === "east"));
  assert.ok(arrivals.every(arrival => arrival.tick >= 1 && arrival.tick <= 600 && arrival.desired_mps > 0));
  assert.deepEqual(arrivals.map(arrival => arrival.tick), [...arrivals.map(arrival => arrival.tick)].sort((a, b) => a - b));
  assert.equal(new Set(arrivals.map(arrival => arrival.id)).size, arrivals.length);
});

test("v06 the junction exports signals for every group, crosswalks with a path, and pedestrians that follow pedestrianScale", () => {
  const result = sandboxPackage({ scenarioId: "junction", durationS: 120 });
  const manifest = parsed(result, "manifest.json");
  assert.equal(manifest.closed_loop.signals, "signals.json");
  const signals = parsed(result, "signals.json");
  assert.deepEqual([...new Set(signals.map(item => item.signal_group_id))].sort(), ["ew", "ns", "walk-ew", "walk-ns"]);
  for (const id of ["ns", "ew", "walk-ns", "walk-ew"]) {
    const rows = signals.filter(item => item.signal_group_id === id);
    assert.equal(rows[0].tick, 0);
    assert.equal(rows.at(-1).until_tick, 1201);
    rows.slice(1).forEach((item, index) => assert.equal(item.tick, rows[index].until_tick, `${id} is gap-free`));
  }
  // greenNS 22 s with the 4.5 m lane: ns is green from 0 and turns yellow at 22 s.
  const ns = signals.filter(item => item.signal_group_id === "ns");
  assert.deepEqual([ns[0].state, ns[0].until_tick, ns[1].state, ns[1].until_tick], ["green", 220, "yellow", 250]);
  const map = parsed(result, "map.json");
  assert.equal(map.crosswalks.length, 4);
  for (const crossing of map.crosswalks) {
    assert.equal(crossing.path_m.length, 2);
    assert.equal(crossing.path_m[0][2], crossing.path_m[1][2]);
    assert.ok(crossing.conflict_movement_ids.length > 0, `${crossing.id} conflicts with the movements that cross it`);
    for (const id of crossing.conflict_movement_ids) assert.ok(map.movements.some(movement => movement.id === id));
  }
  const pedestrians = parsed(result, "pedestrians.json");
  assert.ok(pedestrians.length > 0);
  assert.ok(pedestrians.every(item => map.crosswalks.some(crossing => crossing.id === item.crosswalk_id) && [1, -1].includes(item.direction) && item.speed_mps >= 1.1 && item.speed_mps <= 1.6));
  const none = sandboxPackage({ scenarioId: "junction", durationS: 120, settings: { pedestrianScale: 0 } });
  assert.equal(none.files["pedestrians.json"], undefined);
  assert.equal(parsed(none, "manifest.json").closed_loop.pedestrians, undefined);
});

test("v06 the junction lane settings change the map and every arrival route is a movement of that map", () => {
  const result = sandboxPackage({ scenarioId: "junction", durationS: 300, settings: { lanesPerApproach: 2, leftTurnLane: "on" } });
  const map = parsed(result, "map.json");
  assert.equal(map.lanes.filter(lane => lane.id.startsWith("north-in")).length, 3);
  const pairs = new Set(map.movements.map(movement => `${movement.incoming_lane_id}>${movement.outgoing_lane_id}`));
  const arrivals = parsed(result, "arrivals.json");
  assert.ok(arrivals.length > 0);
  for (const arrival of arrivals) assert.ok(pairs.has(`${arrival.start_lane_id}>${arrival.end_lane_id}`), `${arrival.start_lane_id}>${arrival.end_lane_id}`);
});

test("v06 the junction movements list the movements they cross or merge with, as the sandbox engine finds them", () => {
  const map = parsed(sandboxPackage({ scenarioId: "junction", durationS: 60 }), "map.json");
  const byId = new Map(map.movements.map(movement => [movement.id, movement]));
  for (const movement of map.movements) {
    for (const id of movement.conflict_movement_ids ?? []) {
      const other = byId.get(id);
      assert.ok(other, id);
      assert.ok(other.conflict_movement_ids.includes(movement.id), `${movement.id} and ${id} list each other`);
      assert.notEqual(other.incoming_lane_id, movement.incoming_lane_id, "movements of one approach do not conflict");
    }
  }
  // The northbound left turn crosses the southbound through movement (the permissive left turn the junction is built for).
  assert.ok(byId.get("north-left").conflict_movement_ids.includes("south-through"));
  assert.ok(byId.get("north-through").conflict_movement_ids.includes("east-through"));
  assert.equal(byId.get("north-through").conflict_movement_ids.includes("south-through"), false, "opposed through movements do not meet");
});

test("v06 the narrow road joins lane seams so the core accepts them", () => {
  const result = sandboxPackage({ scenarioId: "narrow", durationS: 60 });
  const map = parsed(result, "map.json");
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const movements = new Set(map.movements.map(movement => `${movement.incoming_lane_id}>${movement.outgoing_lane_id}`));
  for (const lane of map.lanes) for (const successor of lane.successors) {
    if (movements.has(`${lane.id}>${successor}`)) continue; // a movement joins them (the bridge), checked below
    assert.deepEqual(lane.centerline_m.at(-1), lanes.get(successor).centerline_m[0], `${lane.id} -> ${successor}`);
  }
  for (const movement of map.movements) {
    assert.deepEqual(movement.path_m[0], lanes.get(movement.incoming_lane_id).centerline_m.at(-1));
    assert.deepEqual(movement.path_m.at(-1), lanes.get(movement.outgoing_lane_id).centerline_m[0]);
  }
  assert.ok(result.notes.some(note => /接縫/u.test(note)));
  assert.equal(row(result, "bays").level, "ignored");
  assert.equal(row(sandboxPackage({ scenarioId: "narrow", durationS: 60, settings: { bays: 0 } }), "bays"), undefined);
});

const NARROW_REASON = "窄路段以輪流通行近似會車；轎車可並行的情形被保守處理";
const laneOf = (map, id) => map.lanes.find(lane => lane.id === id);
const arcOf = points => points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point[0] - points[i][0], point[1] - points[i][1], point[2] - points[i][2]), 0);

test("v06 a stretch narrower than two heavy vehicles plus 0.9 m becomes one single-lane section, the downhill side yielding", () => {
  // K-86: usable width = this lane + the oncoming lane; the default road (4.2 m) and bridge (3.2 m) are both below 5.9 m.
  const result = sandboxPackage({ scenarioId: "narrow", durationS: 120, settings: { grade: 0.03 } });
  const map = parsed(result, "map.json");
  assert.deepEqual(map.lanes.map(lane => lane.id).sort(), ["east-a", "east-c", "west-a", "west-c"], "the bridge lanes are gone, the ends stay as the in and out lanes");
  assert.deepEqual(map.movements.map(movement => movement.id).sort(), ["east-narrow-1", "west-narrow-1"]);
  assert.deepEqual(map.single_lane_sections, [{ id: "narrow-1", movement_ids: ["east-narrow-1", "west-narrow-1"], control_source: "uncontrolled", priority_rule: "uphill", yield_setback_m: 11.105 }]);
  const east = map.movements.find(movement => movement.id === "east-narrow-1");
  assert.deepEqual([east.incoming_lane_id, east.outgoing_lane_id], ["east-a", "east-c"]);
  assert.deepEqual(east.path_m[0], laneOf(map, "east-a").centerline_m.at(-1));
  assert.deepEqual(east.path_m.at(-1), laneOf(map, "east-c").centerline_m[0]);
  assert.equal(east.speed_limit_mps, 8.3, "the lowest limit of the stretch (the bridge's) travels with the movement");
  assert.ok(east.path_m.at(-1)[2] > east.path_m[0][2], "eastbound climbs");
  // K-87 and K-91: the waiting vehicle holds 11.105 m before the stretch (yield_setback_m). The entry lane is a run-up of that setback plus
  // one vehicle (22.21 m) laid beyond the road's start, so waiting vehicles are not beside the opposite direction's leaving ones; the
  // exit lane is the last polyline segment, shorter than the setback.
  const entry = laneOf(map, "east-a").centerline_m;
  assert.equal(entry.length, 2);
  assert.ok(Math.abs(arcOf(entry) - 2 * 11.105) < 1e-9);
  assert.ok(Math.abs(arcOf([entry[0], east.path_m[1]]) - (2 * 11.105 + arcOf(east.path_m.slice(0, 2)))) < 1e-6, "the run-up continues straight behind the road's first segment");
  const exit = laneOf(map, "east-c").centerline_m;
  assert.equal(exit.length, 2);
  assert.ok(arcOf(exit) < 11.105);
  assert.deepEqual(laneOf(map, "east-a").successors, ["east-c"]);
  const arrivals = parsed(result, "arrivals.json");
  assert.ok(arrivals.length > 0);
  for (const arrival of arrivals) assert.deepEqual([arrival.start_lane_id, arrival.end_lane_id], arrival.start_lane_id.startsWith("east") ? ["east-a", "east-c"] : ["west-c", "west-a"]);
  for (const key of ["roadWidth", "bridgeWidth"]) {
    assert.equal(row(result, key).level, "approximated");
    assert.equal(row(result, key).reason, NARROW_REASON);
  }
});

test("v06 only the stretches below the threshold become single-lane: a wide road with the default bridge, and a wide bridge", () => {
  const wideRoad = sandboxPackage({ scenarioId: "narrow", durationS: 120, settings: { roadWidth: 7, grade: 0.03 } });
  const map = parsed(wideRoad, "map.json");
  assert.deepEqual(map.lanes.map(lane => lane.id).sort(), ["east-a", "east-c", "west-a", "west-c"]);
  assert.deepEqual(map.movements.map(movement => movement.id).sort(), ["east-narrow-1", "west-narrow-1"]);
  assert.deepEqual(laneOf(map, "east-a").centerline_m.at(-1), map.movements.find(movement => movement.id === "east-narrow-1").path_m[0]);
  assert.ok(arcOf(laneOf(map, "east-a").centerline_m) > 200, "the wide approach keeps its whole length");
  const wide = sandboxPackage({ scenarioId: "narrow", durationS: 120, settings: { roadWidth: 7, bridgeWidth: 7 } });
  const open = parsed(wide, "map.json");
  assert.deepEqual(open.lanes.map(lane => lane.id).sort(), ["east-a", "east-b", "east-c", "west-a", "west-b", "west-c"]);
  assert.deepEqual(open.movements, []);
  assert.equal(open.single_lane_sections, undefined);
  assert.equal(row(wide, "roadWidth"), undefined, "nothing was approximated");
  assert.equal(row(wide, "bridgeWidth"), undefined);
  const narrowRoadWideBridge = sandboxPackage({ scenarioId: "narrow", durationS: 120, settings: { bridgeWidth: 7 } });
  const split = parsed(narrowRoadWideBridge, "map.json");
  assert.equal(split.single_lane_sections.length, 2, "the two mountain stretches are separate sections around the open bridge");
  assert.ok(split.lanes.some(lane => lane.id === "east-b"));
});

test("v06 the narrow road with the default heavy share never goes 300 s without a completed vehicle in seeds 1 to 3", { skip: CLI ? false : "JUNCTION_CORE_CLI is not set" }, () => {
  for (const seed of [1, 2, 3]) {
    const result = sandboxPackage({ scenarioId: "narrow", durationS: 600, settings: { seed } });
    const directory = join(work, `narrow-600-${seed}`);
    spawnSync("mkdir", ["-p", directory]);
    for (const [name, text] of Object.entries(result.files)) writeFileSync(join(directory, name), text);
    const run = spawnSync(CLI, [directory], { encoding: "utf8", maxBuffer: 1 << 29 });
    assert.equal(run.status, 0, run.stderr);
    const marks = [0];
    for (const line of run.stdout.trim().split("\n").slice(1)) {
      const frame = JSON.parse(line);
      for (const event of frame.events ?? []) if (event.type === "despawn" && event.agent_type !== "pedestrian") marks.push(frame.observation.tick);
    }
    marks.push(6000);
    const longest = Math.max(...marks.slice(1).map((tick, index) => tick - marks[index]));
    assert.ok(marks.length > 3, `seed ${seed}: vehicles complete`);
    assert.ok(longest < 3000, `seed ${seed}: longest gap ${longest / 10} s`); // K-12: 300 s
  }
});

test("v06 the obstacle scene writes the double-parked truck as a roadside stop with its type and clearing tick", () => {
  const map = parsed(sandboxPackage({ scenarioId: "obstacle", durationS: 120 }), "map.json");
  assert.equal(map.roadside_stops.length, 1);
  const stop = map.roadside_stops[0];
  assert.equal(stop.type, "heavy_vehicle");
  assert.equal(stop.kind, "illegal-stop");
  assert.equal(stop.clear_tick, undefined, "truckStay 0 means it never leaves");
  const leaving = parsed(sandboxPackage({ scenarioId: "obstacle", durationS: 120, settings: { truckStay: 60 } }), "map.json").roadside_stops[0];
  assert.equal(leaving.clear_tick, 600);
  const result = sandboxPackage({ scenarioId: "obstacle", durationS: 120 });
  assert.ok(result.notes.some(note => /施工/u.test(note)), "the roadworks cones are reported, not dropped silently");
  assert.equal(row(result, "intrusion").level, "approximated");
});

test("v06 the crash scene hands its script to the session and lists what the core only approximates", () => {
  const result = sandboxPackage({ scenarioId: "crash", durationS: 60 });
  assert.deepEqual(result.scripts, [{ time: 30, type: "sudden_brake", lane_id: "right", near_s: 360, decel: 7.5, hold: 5, distract_follower: 2.2 }]);
  assert.equal(row(result, "brakeTime").level, "approximated");
  assert.match(row(result, "brakeTime").reason, /4\.0/u, "the core limits the braking to the vehicle's capability");
  assert.equal(row(result, "distractFollower").level, "approximated");
  assert.equal(row(result, "brakeTime").value, 30);
  assert.equal(result.notes.some(note => /腳本/u.test(note) && /沒有輸出/u.test(note)), false);
  const later = sandboxPackage({ scenarioId: "crash", durationS: 60, settings: { brakeTime: 12, distractFollower: 0 } });
  assert.equal(later.scripts[0].time, 12);
  assert.equal(later.scripts[0].distract_follower, 0);
  for (const scenarioId of ["junction", "narrow", "obstacle"]) assert.deepEqual(sandboxPackage({ scenarioId, durationS: 30 }).scripts, [], scenarioId);
  assert.equal(parsed(result, "manifest.json").closed_loop.actions, undefined, "the script is not in the package: a session sends it");
  assert.equal(result.files["actions.jsonl"], undefined);
});

test("v06 physics full is listed as approximated while the crash physics is not requested, basic is not", () => {
  assert.equal(row(sandboxPackage({ scenarioId: "crash", durationS: 60 }), "physics").level, "approximated");
  assert.equal(row(sandboxPackage({ scenarioId: "crash", durationS: 60, settings: { physics: "basic" } }), "physics"), undefined);
});

test("v06 crashPhysics true writes closed_loop.crash_physics world-v1 for physics full only, and is off by default (T13 D-A)", () => {
  const bare = sandboxPackage({ scenarioId: "crash", durationS: 60 });
  assert.equal(parsed(bare, "manifest.json").closed_loop.crash_physics, undefined, "the bare exporter default is unchanged");
  const on = sandboxPackage({ scenarioId: "crash", durationS: 60, crashPhysics: true });
  const block = parsed(on, "manifest.json").closed_loop.crash_physics;
  assert.equal(block.version, "world-v1");
  assert.deepEqual(Object.keys(block.vehicle_specs).sort(), ["articulated_vehicle", "bicycle", "bus", "car", "heavy_vehicle", "motorcycle"]);
  assert.equal(block.effect_kinds.pedestrian, 5);
  assert.equal(row(on, "physics"), undefined, "clear weather: nothing is simplified any more");
  const basic = sandboxPackage({ scenarioId: "crash", durationS: 60, crashPhysics: true, settings: { physics: "basic" } });
  assert.equal(parsed(basic, "manifest.json").closed_loop.crash_physics, undefined, "physics basic keeps the simplified path");
  const rain = sandboxPackage({ scenarioId: "crash", durationS: 60, crashPhysics: true, settings: { weather: "rain" } });
  assert.equal(row(rain, "physics").level, "approximated");
  assert.match(row(rain, "physics").reason, /乾燥/u, "world-v1 accepts only a dry surface");
  assert.throws(() => sandboxPackage({ scenarioId: "crash", durationS: 60, crashPhysics: "yes" }), SandboxExportError);
  for (const scenarioId of ["junction", "narrow", "obstacle"]) {
    assert.ok(parsed(sandboxPackage({ scenarioId, durationS: 30, crashPhysics: true }), "manifest.json").closed_loop.crash_physics, scenarioId);
  }
});

test("v06 the traffic tools in settings.rules map where the core has a field and are listed otherwise", () => {
  const rules = { lanes: { "north-in": { speed_mps: 5 }, "south-in": { types: ["car"] } }, movements: { "north-left": false },
    junctions: { J1: { signals: "off", blockBox: false } }, directors: { d1: { role: "flagger", kind: "segment", lane_id: "north-in", s_m: 50 } } };
  const result = sandboxPackage({ scenarioId: "junction", durationS: 120, settings: { rules } });
  const map = parsed(result, "map.json");
  assert.equal(map.lanes.find(lane => lane.id === "north-in").speed_limit_mps, 5);
  assert.deepEqual(map.lanes.find(lane => lane.id === "south-in").allowed_types, ["car"]);
  assert.equal(map.movements.some(movement => movement.id === "north-left"), false);
  assert.equal(map.lanes.find(lane => lane.id === "north-in").successors.includes("west-out"), false);
  for (const arrival of parsed(result, "arrivals.json")) {
    assert.equal(arrival.start_lane_id === "north-in" && arrival.end_lane_id === "west-out", false);
    if (arrival.start_lane_id === "south-in") assert.equal(arrival.type, "car");
  }
  assert.equal(row(result, "rules.junctions.J1.signals").level, "ignored");
  assert.equal(row(result, "rules.junctions.J1.blockBox").level, "ignored");
  assert.equal(row(result, "rules.directors.d1").level, "blocked");
  assert.match(row(result, "rules.directors.d1").reason, /延後/u);
  assert.equal(row(result, "rules.lanes.north-in.speed_mps"), undefined);
  for (const bad of [{ roads: {} }, { lanes: { nowhere: { speed_mps: 3 } } }, { movements: { nowhere: false } }, { lanes: { "north-in": { speed_mps: -1 } } }]) {
    assert.throws(() => sandboxPackage({ scenarioId: "junction", durationS: 60, settings: { rules: bad } }), SandboxExportError, JSON.stringify(bad));
  }
});

test("v06 no file of a package carries a path or a client string outside its own fields", () => {
  const result = sandboxPackage({ scenarioId: "junction", durationS: 60, settings: { seed: 9 } });
  assert.deepEqual(Object.keys(result.files).sort(), ["arrivals.json", "manifest.json", "map.json", "pedestrians.json", "signals.json"]);
  assert.equal(Object.values(result.files).some(text => text.includes("/tmp") || text.includes("..")), false);
});

// --- T8: multi-lane junction lane changes (register K-100 to K-104) -------------------------------------

const lanesOf = (map, prefix) => map.lanes.filter(lane => lane.id.startsWith(prefix));
const T3_JUNCTION_FILES_SHA256 = { // exported by T3 (before T8), junction defaults, 600 s (reference run 2026-12-08, the commit 40344f4)
  default: { seed: undefined, manifest: "4e936a70f5f5a2fd3a6b972e2a11539e9c405a36795e93312ccf46c3fc26ed51" },
  seed2: { seed: 2, manifest: "cdf826341e064b3dae15ed6872902eab75f09ad49ec7bc3f5492e429d335ef3d" },
};

test("v06 default junction settings still export the one-lane package of T3 byte for byte", () => {
  for (const [name, { seed, manifest }] of Object.entries(T3_JUNCTION_FILES_SHA256)) {
    const result = sandboxPackage({ scenarioId: "junction", durationS: 600, settings: seed === undefined ? {} : { seed } });
    assert.equal(result.manifest_sha256, manifest, name);
    assert.equal("lane_change_zones" in parsed(result, "map.json"), false, name);
    assert.equal("destination_groups" in parsed(result, "map.json"), false, name);
    assert.equal(parsed(result, "arrivals.json").some(arrival => "destination_group_id" in arrival), false, name);
  }
  const bay = parsed(sandboxPackage({ scenarioId: "junction", durationS: 60, settings: { leftTurnLane: "on" } }), "map.json");
  assert.equal("lane_change_zones" in bay, false, "one through lane and a bay: no adjacent through pair");
});

test("v06 junction with lanesPerApproach 2 exports one lane-change zone per ordered adjacent lane pair and vehicle type", () => {
  const map = parsed(sandboxPackage({ scenarioId: "junction", durationS: 60, settings: { lanesPerApproach: 2, laneDivider: "none" } }), "map.json");
  const zones = map.lane_change_zones;
  assert.equal(zones.length, 4 * 2 * 2, "4 approaches x 2 directions x (car, motorcycle), one stretch each (marking none)");
  const ids = new Set();
  for (const zone of zones) {
    assert.equal(ids.has(zone.id), false, `unique id ${zone.id}`);
    ids.add(zone.id);
    assert.equal(zone.trigger, "slower-leader");
    assert.equal(zone.allowed_types.length, 1);
    assert.ok(["car", "motorcycle"].includes(zone.allowed_types[0]), "the core refuses other classes without the freeway block");
    assert.deepEqual(zone.source_s_m, zone.target_s_m, "parallel lanes: the same stations");
    assert.equal(zone.has_prohibited_crossing, undefined);
    assert.equal(zone.prohibited_crossing, undefined, "no marking: nothing to cross");
    const [from, to] = [zone.source_lane_id, zone.target_lane_id].map(id => map.lanes.find(lane => lane.id === id));
    assert.ok(from && to, zone.id);
    assert.equal(from.id.slice(0, from.id.indexOf("-")), to.id.slice(0, to.id.indexOf("-")), "same approach");
    assert.ok(/-in-\d$/u.test(from.id) && /-in-\d$/u.test(to.id), "incoming lanes only");
    assert.ok(from.adjacent_left_id === to.id || from.adjacent_right_id === to.id, "adjacent");
  }
});

test("v06 the junction exports one destination group per outgoing arm and through arrivals carry it", () => {
  const result = sandboxPackage({ scenarioId: "junction", durationS: 300, settings: { lanesPerApproach: 2 } });
  const map = parsed(result, "map.json");
  assert.deepEqual(map.destination_groups.map(group => group.id).sort(), ["east-out", "north-out", "south-out", "west-out"]);
  for (const group of map.destination_groups) assert.deepEqual(group.lane_ids, lanesOf(map, `${group.id}-`).map(lane => lane.id));
  const movements = new Map(map.movements.map(movement => [`${movement.incoming_lane_id}>${movement.outgoing_lane_id}`, movement.id]));
  const arrivals = parsed(result, "arrivals.json");
  let through = 0;
  for (const arrival of arrivals) {
    const id = movements.get(`${arrival.start_lane_id}>${arrival.end_lane_id}`);
    if (id.includes("-through-")) {
      through++;
      assert.equal(arrival.destination_group_id, arrival.end_lane_id.replace(/-\d$/u, ""), `${arrival.id} goes to any lane of the arm it drives to`);
    } else assert.equal(arrival.destination_group_id, undefined, `${arrival.id}: a turn keeps its lane (only that lane reaches it)`);
  }
  assert.ok(through > 20, "the sample has through arrivals");
});

test("v06 the lane markings map to open zones and to prohibited_crossing zones that nobody crosses", () => {
  const zonesOf = settings => parsed(sandboxPackage({ scenarioId: "junction", durationS: 60, settings: { lanesPerApproach: 2, ...settings } }), "map.json");
  // The default: dashed divider, 30 m solid before the stop line (scenarios.js SOLID_BEFORE_STOP_M).
  const normal = zonesOf({});
  const length = lane => Math.hypot(...[0, 1].map(axis => lane.centerline_m.at(-1)[axis] - lane.centerline_m[0][axis]));
  const open = normal.lane_change_zones.filter(zone => !zone.prohibited_crossing);
  const solid = normal.lane_change_zones.filter(zone => zone.prohibited_crossing);
  assert.equal(open.length, 16);
  assert.equal(solid.length, 16);
  for (const zone of solid) {
    const lane = normal.lanes.find(item => item.id === zone.source_lane_id);
    assert.ok(Math.abs(zone.source_s_m[1] - length(lane)) < 1e-6, "the solid stretch runs to the end of the approach lane");
    assert.ok(Math.abs(zone.source_s_m[1] - zone.source_s_m[0] - 30) < 1e-6, "30 m, the default solidBeforeStop");
    assert.equal(zone.prohibited_crossing.willingness_probability, 0, "K-101: full compliance");
    assert.ok(Number.isSafeInteger(zone.prohibited_crossing.seed));
    assert.ok(zone.source.length > 0);
  }
  for (const zone of open) assert.equal(zone.source_s_m[0], 0), assert.ok(zone.source_s_m[1] > 0);
  const widthOf = solidBeforeStop => zonesOf({ solidBeforeStop }).lane_change_zones;
  assert.equal(widthOf(0).every(zone => !zone.prohibited_crossing), true, "no solid stretch at 0 m");
  const double = zonesOf({ laneDivider: "lane_double_solid" }).lane_change_zones;
  assert.equal(double.length, 16);
  assert.equal(double.every(zone => zone.prohibited_crossing?.willingness_probability === 0 && zone.source_s_m[0] === 0), true, "solid for the whole lane");
  const none = zonesOf({ laneDivider: "none" }).lane_change_zones;
  assert.equal(none.length, 16);
  assert.equal(none.every(zone => !zone.prohibited_crossing), true, "unpainted: allowed");
  assert.deepEqual(zonesOf({ solidBeforeStop: 60 }).lane_change_zones.filter(zone => zone.prohibited_crossing).map(zone => zone.source_s_m[1] - zone.source_s_m[0]).filter(x => Math.abs(x - 60) > 1e-6), []);
});

test("v06 three lanes give pairs 1-2 and 2-3, and a left-turn lane gets no zone and keeps its left-turners", () => {
  const three = parsed(sandboxPackage({ scenarioId: "junction", durationS: 60, settings: { lanesPerApproach: 3, laneDivider: "none" } }), "map.json");
  assert.equal(three.lane_change_zones.length, 4 * 2 * 2 * 2);
  const bay = sandboxPackage({ scenarioId: "junction", durationS: 600, settings: { lanesPerApproach: 2, leftTurnLane: "on", laneDivider: "none" } });
  const map = parsed(bay, "map.json");
  assert.equal(map.lane_change_zones.length, 4 * 2 * 2, "bay + 2 through lanes: one through pair per approach");
  for (const zone of map.lane_change_zones) assert.ok(!zone.source_lane_id.endsWith("-bay") && !zone.target_lane_id.endsWith("-bay"), zone.id);
  const movements = new Map(map.movements.map(movement => [`${movement.incoming_lane_id}>${movement.outgoing_lane_id}`, movement.id]));
  const lefts = parsed(bay, "arrivals.json").filter(arrival => movements.get(`${arrival.start_lane_id}>${arrival.end_lane_id}`).includes("-left-"));
  assert.ok(lefts.length > 10);
  for (const arrival of lefts) assert.match(arrival.start_lane_id, /-in-bay$/u, "left-turners spawn in the left-turn lane, so no required transfer is needed");
});

test("v06 the exported vehicle mix at heavyShare 0.3 has heavy_vehicle weight 0.3 in the arrivals", () => {
  const result = sandboxPackage({ scenarioId: "junction", durationS: 600, settings: { lanesPerApproach: 2, heavyShare: 0.3, seed: 1 } });
  const weights = parsed(result, "manifest.json").generation.class_weights;
  assert.ok(Math.abs(weights.heavy_vehicle - 0.3) < TOLERANCE);
  const arrivals = parsed(result, "arrivals.json");
  const heavy = arrivals.filter(arrival => arrival.type === "heavy_vehicle").length;
  assert.ok(arrivals.length > 200);
  assert.ok(Math.abs(heavy / arrivals.length - 0.3) < 0.07, `${heavy} of ${arrivals.length}`); // a sample of ~250 draws: 3 sigma is 0.087; 0.07 keeps the sign of the gate
});

test("v06 the one-lane road and the other scenes export no lane-change zone, and a multi-lane note says heavy vehicles do not change lanes", () => {
  for (const scenarioId of ["narrow", "obstacle", "crash"]) assert.equal("lane_change_zones" in parsed(sandboxPackage({ scenarioId, durationS: 60 }), "map.json"), false, scenarioId);
  const multi = sandboxPackage({ scenarioId: "junction", durationS: 60, settings: { lanesPerApproach: 2 } });
  assert.ok(multi.notes.some(note => /大型車/u.test(note) && /換道/u.test(note)), multi.notes.join("|"));
  assert.equal(sandboxPackage({ scenarioId: "junction", durationS: 60 }).notes.length, 0);
});
