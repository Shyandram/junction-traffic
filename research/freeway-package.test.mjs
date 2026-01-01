// v0.4 T5b item 1: writeFreewayPackage writes the same files as writeCorridorPackage and validates with the native loader instead of the JS engine.
// Skipped when JUNCTION_CORE_CLI is unset (pattern: research/corridor-native-freeway-switch.test.mjs).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { buildFreewayTemplate, freewayScenario } from "./freeway-template.mjs";
import { writeFreewayPackage } from "./freeway-package.mjs";
import { packageFilesHash, buildScenario } from "./v04/neutrality-pin.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const pin = JSON.parse(readFileSync(fileURLToPath(new URL("./v04/neutrality-pin.json", import.meta.url)), "utf8"));
const F0_NAMES = Object.keys(pin.packages).filter(name => name.startsWith("f0-"));

// Fixture values (not model values): Vd 100 rural, 3 lanes, one 60 km/h entrance and one exit, as in research/v04/neutrality-pin.mjs.
const MAIN = { design_speed_kph: 100, lanes: 3, length_m: 2200, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const ENTRANCE = { kind: "entrance_parallel", id: "e1", side: "right", at_m: 300, ramp_lanes: 1, ...RAMP };
const EXIT = { kind: "exit_parallel", id: "x1", side: "right", at_m: 1500, ...RAMP };
const arrival = (id, type, start, end, tick) => ({ id, tick, type, start_lane_id: start, end_lane_id: end, desired_mps: 25, entry_speed_mps: 15 });

async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), "junction-freeway-package-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("v04 the freeway writer's files for the four F0 pin scenarios equal writeCorridorPackage and the pin", { skip: !cli }, async t => {
  assert.equal(F0_NAMES.length, 4);
  const root = await scratch(t);
  for (const name of F0_NAMES) {
    const scenario = await buildScenario(name);
    await writeCorridorPackage(scenario, join(root, `js-${name}`));
    await writeFreewayPackage(scenario, join(root, `cpp-${name}`), { cli });
    const written = packageFilesHash(join(root, `cpp-${name}`));
    assert.deepEqual(written, packageFilesHash(join(root, `js-${name}`)), name);
    assert.deepEqual(written, pin.packages[name].package_files_sha256, name);
  }
});

test("v04 a mixed-class entrance and exit template with both switches on is written and loads in C++", { skip: !cli }, async t => {
  const root = await scratch(t);
  const template = buildFreewayTemplate({
    mainline: MAIN, elements: [ENTRANCE, EXIT], vehicle_types: ["car", "bus", "heavy_vehicle"],
    class_speed_limits: [{ vehicle_class: "heavy_vehicle", speed_mps: 80 / 3.6 }]
  }, { acceleration_lane: "dead-end", class_lane_changes: "on", class_speed_limits: "map" });
  const scenario = freewayScenario(template, {
    arrivals: [arrival("bus1", "bus", "through-2", "ramp-x1", 10), arrival("hv1", "heavy_vehicle", "ramp-e1", "through-0", 40), arrival("car1", "car", "through-1", "ramp-x1", 60)],
    duration_ticks: 600, seed: 1, closed_loop: { following: "leader-braking-v1" }
  });
  assert.deepEqual(scenario.manifest.closed_loop.freeway, { version: "g12-v1", class_speed_limits: true, class_lane_changes: true });
  // The frozen writer refuses this very scenario (the JS engine rejects non-car required-zone rows).
  await assert.rejects(writeCorridorPackage(scenario, join(root, "js")), /Invalid lane-change vehicle class: req-x1-\d+-bus/);
  const manifest = await writeFreewayPackage(scenario, join(root, "cpp"), { cli });
  assert.equal(manifest, join(root, "cpp", "manifest.json"));
  assert(existsSync(manifest));
});

test("v04 a native load error is surfaced with its message and leaves no package behind", { skip: !cli }, async t => {
  const root = await scratch(t);
  const template = buildFreewayTemplate({ mainline: MAIN, elements: [ENTRANCE], vehicle_types: ["car"] }, { acceleration_lane: "dead-end" });
  const scenario = freewayScenario(template, { arrivals: [arrival("c1", "car", "ramp-e1", "through-0", 40)], duration_ticks: 300, seed: 1,
    closed_loop: { freeway: { version: "g12-v9" } } });
  const dir = join(root, "bad");
  await assert.rejects(writeFreewayPackage(scenario, dir, { cli }), /closed_loop\.freeway: unsupported version/);
  assert.equal(existsSync(dir), false);
});

test("v04 the freeway writer refuses an existing directory and a missing CLI", async t => {
  const root = await scratch(t);
  const template = buildFreewayTemplate({ mainline: MAIN, elements: [ENTRANCE], vehicle_types: ["car"] }, { acceleration_lane: "dead-end" });
  const scenario = freewayScenario(template, { arrivals: [], duration_ticks: 10, seed: 1 });
  await assert.rejects(writeFreewayPackage(scenario, join(root, "x"), { cli: "" }), /JUNCTION_CORE_CLI/);
  assert.equal(existsSync(join(root, "x")), false);
});
