// v0.4 Task 4: the closed_loop.freeway switch scaffold, class speed limits and multi-class required transfers (C++ core).
// Plan docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md Task 4; rules register V-01, V-09, V-10.
// Packages are an F0 template (car only) written by writeCorridorPackage, then edited on disk, so the frozen JS engine never sees a
// freeway key. Skipped when JUNCTION_CORE_CLI is unset (pattern: research/corridor-native-interaction.test.mjs:9).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { buildFreewayTemplate, freewayScenario } from "./freeway-template.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const ROOT = fileURLToPath(new URL("..", import.meta.url));

// Test fixture values (not model values, not tuned): Vd 100 rural, 2 lanes, one 60 km/h parallel entrance, as in
// research/v04/neutrality-pin.mjs. 22.2 and 27.8 m/s limits and the 0.01 m/s tolerance: register V-09 [assumption] (fixtures).
const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const ENTRANCE = { kind: "entrance_parallel", id: "e1", side: "right", at_m: 300, ramp_lanes: 1, ...RAMP };
const LANE_LIMIT = 27.8;
const HEAVY_LIMIT = 22.2;
const TOLERANCE = 0.01;
const arrival = (id, type, start, end, tick, desired = 25, entry = 15) =>
  ({ id, tick, type, start_lane_id: start, end_lane_id: end, desired_mps: desired, entry_speed_mps: entry });

// edit({ manifest, map, arrivals }) mutates the three documents before they are written back.
async function pack(t, { arrivals, duration_ticks = 900, edit = () => {} }) {
  const temp = await mkdtemp(join(tmpdir(), "junction-v04-freeway-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const template = buildFreewayTemplate({ mainline: MAIN, elements: [ENTRANCE], vehicle_types: ["car"] }, { acceleration_lane: "dead-end" });
  const scenario = freewayScenario(template, { arrivals: [arrival("seed", "car", "ramp-e1", "through-0", 40)], duration_ticks, seed: 1, closed_loop: { following: "leader-braking-v1" } });
  const dir = join(temp, "pkg");
  await writeCorridorPackage(scenario, dir);
  const docs = {
    manifest: JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")),
    map: JSON.parse(await readFile(join(dir, "map.json"), "utf8")),
    arrivals,
  };
  edit(docs);
  await writeFile(join(dir, "manifest.json"), JSON.stringify(docs.manifest));
  await writeFile(join(dir, "map.json"), JSON.stringify(docs.map));
  await writeFile(join(dir, "arrivals.json"), JSON.stringify(docs.arrivals));
  return dir;
}

function run(dir) {
  const result = spawnSync(cli, [dir], { encoding: "utf8", maxBuffer: 64 << 20 });
  const rows = (result.stdout ?? "").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const frames = rows.filter(row => row.type === "frame");
  return { status: result.status, error: `${result.stderr ?? ""}${result.error?.message ?? ""}`, frames, events: frames.flatMap(frame => frame.events) };
}

const everyClass = ({ map }, types = ["car", "bus", "heavy_vehicle"]) => { for (const lane of map.lanes) lane.allowed_types = types; };
const rowPerClass = ({ map }, types) => {
  const [base] = map.lane_change_zones;
  map.lane_change_zones = types.map(type => ({ ...base, id: `${base.id}-${type}`, allowed_types: [type] }));
};
const freeway = (docs, block) => { docs.manifest.closed_loop.freeway = block; };
const speedOf = agent => Math.hypot(...agent.velocity_mps);
const maxSpeed = (frames, id) => Math.max(...frames.flatMap(frame => frame.observation.agents.filter(a => a.id === id).map(speedOf)));

test("v04 freeway block absent leaves the stream byte-identical to the pin", { skip: !cli }, () => {
  const result = spawnSync(process.execPath, ["research/v04/neutrality-pin.mjs", "--check"], { cwd: ROOT, encoding: "utf8", env: process.env, maxBuffer: 64 << 20 });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.equal(result.stdout.match(/: identical/g)?.length, 14, result.stdout);
  assert.doesNotMatch(result.stdout, /CHANGED/);
});

test("v04 unknown freeway.version is rejected with a named error", { skip: !cli }, async t => {
  const dir = await pack(t, { arrivals: [], edit: docs => freeway(docs, { version: "g12-v9" }) });
  const result = run(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.error, /closed_loop\.freeway: unsupported version/);
});

test("v04 unknown freeway key is rejected with a named error", { skip: !cli }, async t => {
  const dir = await pack(t, { arrivals: [], edit: docs => freeway(docs, { version: "g12-v1", class_speed_limit: true }) });
  const result = run(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.error, /closed_loop\.freeway: unsupported class_speed_limit/);
});

test("v04 an empty freeway block loads and changes nothing", { skip: !cli }, async t => {
  const arrivals = [arrival("c1", "car", "ramp-e1", "through-0", 40)];
  const base = run(await pack(t, { arrivals }));
  const withBlock = run(await pack(t, { arrivals, edit: docs => freeway(docs, { version: "g12-v1" }) }));
  assert.equal(withBlock.status, 0, withBlock.error);
  const strip = frames => frames.map(frame => JSON.stringify(frame));
  // The manifest echo in the scene row differs by the block; every frame is identical.
  assert.deepEqual(strip(withBlock.frames), strip(base.frames));
});

test("v04 speed_limit_by_type_mps without class_speed_limits is rejected", { skip: !cli }, async t => {
  const edit = block => docs => {
    freeway(docs, block);
    docs.map.lanes[0].speed_limit_by_type_mps = { heavy_vehicle: HEAVY_LIMIT };
  };
  for (const block of [{ version: "g12-v1" }, { version: "g12-v1", class_speed_limits: false }]) {
    const result = run(await pack(t, { arrivals: [], edit: edit(block) }));
    assert.notEqual(result.status, 0);
    assert.match(result.error, /speed_limit_by_type_mps/);
    assert.match(result.error, /through-1/);
  }
  const absent = run(await pack(t, { arrivals: [], edit: docs => { docs.map.lanes[0].speed_limit_by_type_mps = { heavy_vehicle: HEAVY_LIMIT }; } }));
  assert.notEqual(absent.status, 0);
  assert.match(absent.error, /speed_limit_by_type_mps/);
});

test("v04 class speed limit caps a heavy_vehicle below the lane limit and leaves a car at the lane limit", { skip: !cli }, async t => {
  const arrivals = [
    arrival("heavy", "heavy_vehicle", "through-1", "through-1", 1, 30, 10),
    arrival("car", "car", "through-0", "through-0", 1, 30, 10),
  ];
  const edit = on => docs => {
    everyClass(docs, ["car", "heavy_vehicle"]);
    for (const lane of docs.map.lanes) {
      lane.speed_limit_mps = LANE_LIMIT;
      if (on) lane.speed_limit_by_type_mps = { heavy_vehicle: HEAVY_LIMIT };
    }
    freeway(docs, { version: "g12-v1", class_speed_limits: on });
  };
  const capped = run(await pack(t, { arrivals, duration_ticks: 1500, edit: edit(true) }));
  assert.equal(capped.status, 0, capped.error);
  const heavy = maxSpeed(capped.frames, "heavy");
  const car = maxSpeed(capped.frames, "car");
  assert(heavy <= HEAVY_LIMIT + TOLERANCE, `heavy ${heavy}`);
  assert(heavy >= HEAVY_LIMIT - TOLERANCE, `heavy should reach its cap, got ${heavy}`);
  assert(Math.abs(car - LANE_LIMIT) <= TOLERANCE, `car ${car}`);
  // Control: with the switch off (and no by-type field) the heavy_vehicle reaches the lane limit.
  const plain = run(await pack(t, { arrivals, duration_ticks: 1500, edit: docs => { edit(false)(docs); } }));
  assert.equal(plain.status, 0, plain.error);
  assert(Math.abs(maxSpeed(plain.frames, "heavy") - LANE_LIMIT) <= TOLERANCE);
});

test("v04 a heavy_vehicle zone row is still rejected when class_lane_changes is off", { skip: !cli }, async t => {
  for (const block of [undefined, { version: "g12-v1" }, { version: "g12-v1", class_lane_changes: false }]) {
    const dir = await pack(t, {
      arrivals: [],
      edit: docs => {
        everyClass(docs, ["car", "heavy_vehicle"]);
        rowPerClass(docs, ["heavy_vehicle"]);
        if (block) freeway(docs, block);
      },
    });
    const result = run(dir);
    assert.notEqual(result.status, 0);
    assert.match(result.error, /Invalid lane-change vehicle class: req-e1-heavy_vehicle/);
  }
});

test("v04 a bus and a heavy_vehicle merge from a dead-end entrance lane into lane 0 and complete", { skip: !cli }, async t => {
  const arrivals = [
    arrival("bus", "bus", "ramp-e1", "through-0", 40),
    arrival("heavy", "heavy_vehicle", "ramp-e1", "through-0", 400),
  ];
  const dir = await pack(t, {
    arrivals,
    duration_ticks: 1800,
    edit: docs => {
      everyClass(docs);
      rowPerClass(docs, ["car", "bus", "heavy_vehicle"]);
      freeway(docs, { version: "g12-v1", class_lane_changes: true });
    },
  });
  const result = run(dir);
  assert.equal(result.status, 0, result.error);
  for (const id of ["bus", "heavy"]) {
    const mine = result.events.filter(event => event.agent_id === id);
    assert(mine.some(event => event.type === "lane_change_start"), `${id} start`);
    assert(mine.some(event => event.type === "lane_change_end"), `${id} end`);
    assert(!mine.some(event => event.type === "missed_exit"), `${id} missed the merge`);
  }
  assert.equal(result.events.filter(event => event.type === "contact" || event.counts_as_collision).length, 0);
  const last = result.frames.at(-1).observation.agents.map(agent => agent.id);
  assert(!last.includes("bus") && !last.includes("heavy"), "both reach the end of through-0 and leave");
});

test("v04 a start lane that forbids the vehicle type is rejected at load with its lane id", { skip: !cli }, async t => {
  const dir = await pack(t, {
    arrivals: [arrival("heavy", "heavy_vehicle", "ramp-e1", "through-0", 40)],
    edit: docs => {
      for (const lane of docs.map.lanes) if (lane.id !== "ramp-e1") lane.allowed_types = ["car", "heavy_vehicle"];
      freeway(docs, { version: "g12-v1" });
    },
  });
  const result = run(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.error, /ramp-e1/);
  assert.match(result.error, /forbids/);
  assert.match(result.error, /heavy/);
});
