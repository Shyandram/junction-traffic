// v0.4 T5b items 2 and 3 (C++ loader side): missed_exit_end_lane_id for the freeway transfer classes and for a start lane that is its own continuation.
// Register V-08: the car part is signed (C-173); the non-car extension is an unsigned simplest form under D1, behind closed_loop.freeway.class_lane_changes.
// Skipped when JUNCTION_CORE_CLI is unset (pattern: research/corridor-native-freeway-switch.test.mjs).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { buildFreewayTemplate, freewayScenario } from "../freeway-template.mjs";
import { writeFreewayPackage } from "../freeway-package.mjs";

const cli = process.env.JUNCTION_CORE_CLI;

// Fixture values (not model values, not tuned): Vd 100 rural, 3 lanes, one 60 km/h exit.
const MAIN = { design_speed_kph: 100, lanes: 3, length_m: 2200, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const EXIT = { kind: "exit_parallel", id: "x1", side: "right", at_m: 1500, ...RAMP };
const arrival = (id, type, start, end, tick, extra = {}) => ({ id, tick, type, start_lane_id: start, end_lane_id: end, desired_mps: 25, entry_speed_mps: 15, ...extra });

// A written package whose arrivals and freeway block are then replaced on disk.
async function pack(t, { types, rules = {}, arrivals, block, duration_ticks = 900 }) {
  const root = await mkdtemp(join(tmpdir(), "junction-v04-missed-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const template = buildFreewayTemplate({ mainline: MAIN, elements: [EXIT], vehicle_types: types }, rules);
  const scenario = freewayScenario(template, { arrivals: [arrival("seed", "car", "through-0", "ramp-x1", 5)], duration_ticks, seed: 1, closed_loop: { following: "leader-braking-v1" } });
  const dir = join(root, "pkg");
  await writeFreewayPackage(scenario, dir, { cli });
  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  if (block === null) delete manifest.closed_loop.freeway;
  else if (block !== undefined) manifest.closed_loop.freeway = block;
  await writeFile(join(dir, "manifest.json"), JSON.stringify(manifest));
  await writeFile(join(dir, "arrivals.json"), JSON.stringify(arrivals));
  return dir;
}

function run(dir) {
  const result = spawnSync(cli, [dir], { encoding: "utf8", maxBuffer: 64 << 20 });
  const rows = (result.stdout ?? "").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const frames = rows.filter(row => row.type === "frame");
  return { status: result.status, error: `${result.stderr ?? ""}${result.error?.message ?? ""}`, frames, events: frames.flatMap(frame => frame.events) };
}

const ALL = ["car", "bus", "heavy_vehicle"];
const ON = { class_lane_changes: "on" };

test("v04 a bus with a missed-exit continuation loads behind class_lane_changes", { skip: !cli }, async t => {
  const dir = await pack(t, { types: ALL, rules: ON, arrivals: [arrival("bus1", "bus", "through-1", "ramp-x1", 10, { missed_exit_end_lane_id: "through-1" })] });
  const result = run(dir);
  assert.equal(result.status, 0, result.error);
});

test("v04 a non-car missed-exit continuation keeps the old error with the switch off or the block absent", { skip: !cli }, async t => {
  for (const block of [null, { version: "g12-v1" }, { version: "g12-v1", class_lane_changes: false }]) {
    const dir = await pack(t, { types: ["car"], arrivals: [arrival("bus1", "bus", "through-1", "ramp-x1", 10, { missed_exit_end_lane_id: "through-1" })], block });
    const lanes = JSON.parse(await readFile(join(dir, "map.json"), "utf8"));
    for (const lane of lanes.lanes) lane.allowed_types = ["car", "bus"];
    await writeFile(join(dir, "map.json"), JSON.stringify(lanes));
    const result = run(dir);
    assert.notEqual(result.status, 0);
    assert.match(result.error, /^Invalid missed-exit continuation for bus1$/m);
  }
});

test("v04 a car whose continuation is its own start lane loads only behind a freeway block", { skip: !cli }, async t => {
  const arrivals = [arrival("c1", "car", "through-1", "ramp-x1", 10, { missed_exit_end_lane_id: "through-1" })];
  const withBlock = run(await pack(t, { types: ["car"], arrivals, block: { version: "g12-v1" } }));
  assert.equal(withBlock.status, 0, withBlock.error);
  const without = run(await pack(t, { types: ["car"], arrivals, block: null }));
  assert.notEqual(without.status, 0);
  assert.match(without.error, /^Invalid missed-exit continuation for c1$/m);
});

test("v04 a continuation equal to the end lane stays invalid", { skip: !cli }, async t => {
  const arrivals = [arrival("c1", "car", "through-1", "ramp-x1", 10, { missed_exit_end_lane_id: "ramp-x1" })];
  const result = run(await pack(t, { types: ["car"], arrivals, block: { version: "g12-v1" } }));
  assert.notEqual(result.status, 0);
  assert.match(result.error, /Invalid missed-exit continuation for c1/);
});

test("v04 a two-transfer car and a bus abandon the exit at the hold point and leave on their own lane; without the continuation they wait there (X3)", { skip: !cli }, async t => {
  // A solid car platoon on through-0 (one car every 0.8 s, 130 cars) leaves no gap for either probe. Entry speeds and spacing: fixtures, not
  // model values (a bus needs an entry speed below the car platoon's).
  const platoon = Array.from({ length: 130 }, (_, i) => arrival(`p${i}`, "car", "through-0", "through-0", 1 + i * 8, { entry_speed_mps: 24 }));
  const probe = (continuation) => [
    arrival("two", "car", "through-2", "ramp-x1", 20, { entry_speed_mps: 24, ...(continuation && { missed_exit_end_lane_id: "through-2" }) }),
    arrival("bus1", "bus", "through-1", "ramp-x1", 500, { ...(continuation && { missed_exit_end_lane_id: "through-1" }) })
  ];
  const left = result => new Set(result.frames.at(-1).observation.agents.map(agent => agent.id));
  const withContinuation = run(await pack(t, { types: ALL, rules: ON, arrivals: [...platoon, ...probe(true)], duration_ticks: 3000 }));
  assert.equal(withContinuation.status, 0, withContinuation.error);
  const missed = withContinuation.events.filter(event => event.type === "missed_exit");
  assert.deepEqual(missed.map(event => event.agent_id).sort(), ["bus1", "two"]);
  for (const event of missed) assert.equal(event.requested_exit_lane_id, "ramp-x1");
  assert(!left(withContinuation).has("two") && !left(withContinuation).has("bus1"), "both left the network");
  // Control: no continuation, as before X3. Both are still on the network at the end, waiting at the hold point.
  const without = run(await pack(t, { types: ALL, rules: ON, arrivals: [...platoon, ...probe(false)], duration_ticks: 3000 }));
  assert.equal(without.status, 0, without.error);
  assert.equal(without.events.filter(event => event.type === "missed_exit").length, 0);
  assert(left(without).has("two") && left(without).has("bus1"), "both wait at the hold point");
});
