// v0.5 Task 3: the `retire` step action behind closed_loop.long_run (C++ core). Plan docs/superpowers/plans/2026-12-08-v05-long-distance-benchmark.md
// Task 3; rules register W-01 (docs/superpowers/research/2026-12-09-v05-rules-register.md). `retire` removes a traffic vehicle by id and changes no
// vehicle behaviour. Packages are an F0 template written by writeCorridorPackage, then edited on disk (the frozen JS engine never sees a
// long_run key); the action stream is a JSONL file with one line per tick. Skipped when JUNCTION_CORE_CLI is unset (pattern:
// research/corridor-native-interaction.test.mjs:9). Fixture values below are not model values and are not tuned.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { buildFreewayTemplate, freewayScenario } from "./freeway-template.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";

const cli = process.env.JUNCTION_CORE_CLI;

// Same F0 fixture as research/corridor-native-freeway-merge.test.mjs: Vd 100 rural, 2 lanes, one 60 km/h parallel entrance.
const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const ENTRANCE = { kind: "entrance_parallel", id: "e1", side: "right", at_m: 300, ramp_lanes: 1, ...RAMP };
const BLOCK = { version: "w1", retire: true };
const arrival = (id, start, end, tick, desired = 25, entry = 15) =>
  ({ id, tick, type: "car", start_lane_id: start, end_lane_id: end, desired_mps: desired, entry_speed_mps: entry });

// `retire` is { tick: [ids] }; `long_run` is the closed_loop.long_run block (null leaves it out).
async function pack(t, { arrivals, duration_ticks = 900, long_run = BLOCK, retire = {}, edit = () => {} }) {
  const temp = await mkdtemp(join(tmpdir(), "junction-v05-retire-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const template = buildFreewayTemplate({ mainline: MAIN, elements: [ENTRANCE], vehicle_types: ["car"] }, { acceleration_lane: "dead-end" });
  const scenario = freewayScenario(template, { arrivals: [arrival("seed", "ramp-e1", "through-0", 1)], duration_ticks, seed: 1, closed_loop: { following: "leader-braking-v1" } });
  const dir = join(temp, "pkg");
  await writeCorridorPackage(scenario, dir);
  const docs = {
    manifest: JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")),
    map: JSON.parse(await readFile(join(dir, "map.json"), "utf8")),
    arrivals,
  };
  if (long_run) docs.manifest.closed_loop.long_run = long_run;
  edit(docs);
  await writeFile(join(dir, "manifest.json"), JSON.stringify(docs.manifest));
  await writeFile(join(dir, "map.json"), JSON.stringify(docs.map));
  await writeFile(join(dir, "arrivals.json"), JSON.stringify(docs.arrivals));
  const lines = Array.from({ length: duration_ticks }, (_, index) => JSON.stringify(retire[index + 1] ? { retire: retire[index + 1] } : {}));
  await writeFile(join(dir, "actions.jsonl"), `${lines.join("\n")}\n`);
  return dir;
}

function run(dir) {
  const result = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 64 << 20 });
  const rows = (result.stdout ?? "").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const frames = rows.filter(row => row.type === "frame");
  return {
    status: result.status,
    error: `${result.stderr ?? ""}${result.error?.message ?? ""}`,
    stdout: result.stdout ?? "",
    frames,
    events: frames.flatMap(frame => frame.events),
  };
}

const find = (frame, id) => frame.observation.agents.find(agent => agent.id === id);
const at = (result, tick) => result.frames.find(frame => frame.observation.tick === tick);
const speedOf = agent => Math.hypot(...agent.velocity_mps);

test("v05 retire without the long_run block is rejected exactly as today", { skip: !cli }, async t => {
  const arrivals = [arrival("lead", "through-0", "through-0", 1, 5, 5)];
  for (const long_run of [null, { version: "w1" }, { version: "w1", retire: false }]) {
    const result = run(await pack(t, { arrivals, duration_ticks: 30, long_run, retire: { 10: ["lead"] } }));
    assert.notEqual(result.status, 0);
    assert.match(result.error, /Invalid synchronous boundary fields/);
    assert.doesNotMatch(result.error, /retire:/);
    assert.equal(result.frames.at(-1).observation.tick, 9, "the tick does not advance past the rejected line");
  }
  // An unknown closed_loop key keeps its loader message, with and without the block present.
  for (const long_run of [null, BLOCK]) {
    const result = run(await pack(t, { arrivals, duration_ticks: 30, long_run, edit: docs => { docs.manifest.closed_loop.long_runs = true; } }));
    assert.notEqual(result.status, 0);
    assert.equal(result.frames.length, 0);
    assert.match(result.error, /Unsupported closed_loop setting in Slice 3: long_runs/);
  }
  // Block errors are named.
  for (const [long_run, message] of [[{ version: "w9" }, /closed_loop\.long_run: unsupported version/],
    [{ version: "w1", retires: true }, /closed_loop\.long_run: unsupported retires/],
    [{ version: "w1", retire: 1 }, /closed_loop\.long_run: expected boolean for retire/]]) {
    const result = run(await pack(t, { arrivals, duration_ticks: 30, long_run }));
    assert.notEqual(result.status, 0);
    assert.match(result.error, message);
  }
});

test("v05 retire removes a car from the next frame and frees its lane position", { skip: !cli }, async t => {
  // A 5 m/s leader holds a 25 m/s follower to its speed; retiring the leader at tick 600 releases the follower.
  const arrivals = [arrival("lead", "through-0", "through-0", 1, 5, 5), arrival("foll", "through-0", "through-0", 150, 25, 5)];
  const base = run(await pack(t, { arrivals, duration_ticks: 800 }));
  const retired = run(await pack(t, { arrivals, duration_ticks: 800, retire: { 600: ["lead"] } }));
  assert.equal(base.status, 0, base.error);
  assert.equal(retired.status, 0, retired.error);
  assert(find(at(retired, 599), "lead"), "the leader is on the road before the action");
  assert(!find(at(retired, 600), "lead"), "the leader is absent from the frame of the action tick");
  for (const frame of retired.frames.filter(row => row.observation.tick >= 600)) assert(!find(frame, "lead"));
  const held = speedOf(find(at(retired, 599), "foll"));
  assert(held < 7, `the follower is held by the leader (${held} m/s)`);
  assert(speedOf(find(at(base, 700), "foll")) < 7, "without the retire the follower is still held");
  const freed = speedOf(find(at(retired, 700), "foll"));
  assert(freed > 12, `ten seconds after the retire the follower is free (${freed} m/s)`);
  assert.equal(retired.events.filter(event => event.type === "contact").length, 0);
});

test("v05 retire of an unknown id is rejected with a named error and the tick does not advance", { skip: !cli }, async t => {
  const arrivals = [arrival("lead", "through-0", "through-0", 1, 5, 5)];
  const unknown = run(await pack(t, { arrivals, duration_ticks: 60, retire: { 20: ["ghost"] } }));
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.error, /retire: unknown agent ghost/);
  assert.equal(unknown.frames.at(-1).observation.tick, 19, "no frame for the rejected tick");
  assert(find(unknown.frames.at(-1), "lead"), "the world was not changed");
  const dup = run(await pack(t, { arrivals, duration_ticks: 60, retire: { 20: ["lead", "lead"] } }));
  assert.notEqual(dup.status, 0);
  assert.match(dup.error, /retire: duplicate id lead/);
  assert.equal(dup.frames.at(-1).observation.tick, 19);
  assert(find(dup.frames.at(-1), "lead"), "the first id of a rejected list is not removed");
  // An id that is not yet in the world is unknown, and an id retired earlier stays unknown (ids are not reused).
  const late = run(await pack(t, { arrivals, duration_ticks: 60, retire: { 20: ["lead"], 21: ["lead"] } }));
  assert.notEqual(late.status, 0);
  assert.match(late.error, /retire: unknown agent lead/);
  assert.equal(late.frames.at(-1).observation.tick, 20);
  const wrongShape = run(await pack(t, { arrivals, duration_ticks: 60, retire: { 20: "lead" } }));
  assert.notEqual(wrongShape.status, 0);
  assert.match(wrongShape.error, /retire: expected an array of agent ids/);
});

test("v05 retire of a vehicle owned by external physics is rejected with a named error", { skip: !cli }, async t => {
  const { movingRow } = await import("./g32/scripted-actor.mjs");
  const temp = await mkdtemp(join(tmpdir(), "junction-v05-retire-phys-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 30 });
  scene.actions = Array.from({ length: 30 }, (_, index) => {
    const tick = index + 1;
    return {
      target_tick: tick,
      ...(tick === 1 && { arrivals: [{ id: "body", type: "car", start_lane_id: "main", end_lane_id: "main", entry_front_s_m: 155, desired_mps: 10, entry_speed_mps: 10 }] }),
      ...(tick >= 3 && { physics: { moving: [movingRow({ id: "body", x_m: 155 - 4.63 / 2 + tick - 1, y_m: 0, speed_mps: 10 })] } }),
      ...(tick === 8 && { retire: ["body"] }),
    };
  });
  const dir = join(temp, "scene");
  const path = await writeCorridorPackage(scene, dir);
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.closed_loop.long_run = BLOCK;
  await writeFile(path, JSON.stringify(manifest));
  const result = run(dir);
  assert.notEqual(result.status, 0);
  assert.match(result.error, /retire: agent body is owned by external physics/);
  assert.equal(result.frames.at(-1).observation.tick, 7);
});

test("v05 retire emits one retire event per id and no boundary exit", { skip: !cli }, async t => {
  const arrivals = [arrival("a", "through-0", "through-0", 1, 20, 20), arrival("b", "through-1", "through-1", 1, 20, 20), arrival("c", "through-0", "through-0", 200, 20, 20)];
  const result = run(await pack(t, { arrivals, duration_ticks: 400, retire: { 100: ["a", "b"] } }));
  assert.equal(result.status, 0, result.error);
  const events = result.events.filter(event => event.type === "retire");
  assert.equal(events.length, 2);
  assert.deepEqual(events.map(event => event.agent_id).sort(), ["a", "b"]);
  for (const event of events) {
    assert.equal(event.tick, 100);
    assert.match(event.lane_id, /^through-[01]/);
    assert(Number.isFinite(event.s_m) && event.s_m > 0, `s_m ${event.s_m}`);
  }
  assert.equal(at(result, 100).events.filter(event => event.type === "retire").length, 2, "both events are in the frame of the action tick");
  // Not a completion, not a failure, not a boundary exit.
  for (const id of ["a", "b"]) {
    assert.equal(result.events.filter(event => event.agent_id === id && event.type !== "retire" && event.tick >= 100).length, 0, `${id} has no other event after the retire`);
  }
  assert(!result.frames.some(frame => (frame.boundary?.exited ?? []).length > 0), "no boundary exit row");
  assert(find(at(result, 399), "c") || result.events.some(event => event.agent_id === "c"), "an untouched car is unaffected");
});

test("v05 retiring a car in a lane change or a merge zone leaves no stale merge ownership", { skip: !cli, timeout: 120000 }, async t => {
  const arrivals = [
    arrival("r1", "ramp-e1", "through-0", 40),
    arrival("r2", "ramp-e1", "through-0", 400),
    arrival("m1", "through-0", "through-0", 30, 25, 25),
    arrival("m2", "through-0", "through-0", 70, 25, 25),
  ];
  const duration_ticks = 1500;
  const base = run(await pack(t, { arrivals, duration_ticks }));
  assert.equal(base.status, 0, base.error);
  const start = base.events.find(event => event.type === "lane_change_start" && event.agent_id === "r1");
  const end = base.events.find(event => event.type === "lane_change_end" && event.agent_id === "r1");
  assert(start && end && end.tick - start.tick >= 2, "the fixture merges r1 over at least two ticks");
  const middle = Math.floor((start.tick + end.tick) / 2);
  assert(find(at(base, middle), "r1"), "r1 is on the road in the middle of its lane change");
  assert(base.events.some(event => event.type === "lane_change_end" && event.agent_id === "r2"), "the late ramp car merges without the retire");
  const retired = run(await pack(t, { arrivals, duration_ticks, retire: { [middle]: ["r1"] } }));
  assert.equal(retired.status, 0, retired.error);
  assert(!retired.events.some(event => event.agent_id === "r1" && event.tick >= middle && event.type !== "retire"));
  for (const frame of retired.frames.filter(row => row.observation.tick >= middle)) assert(!find(frame, "r1"));
  assert(retired.events.some(event => event.type === "lane_change_end" && event.agent_id === "r2"), "the same zone takes the next ramp car");
  assert.equal(retired.events.filter(event => event.type === "contact").length, 0);
  assert.equal(retired.frames.at(-1).observation.tick, duration_ticks, "the run reaches the end");
  assert.equal(retired.frames.at(-1).observation.agents.length, 0, "every other car leaves the road");
});

test("v05 the same package and retire schedule twice gives the same stream hash", { skip: !cli }, async t => {
  const arrivals = [arrival("lead", "through-0", "through-0", 1, 5, 5), arrival("foll", "through-0", "through-0", 150, 25, 5), arrival("r1", "ramp-e1", "through-0", 40)];
  const hash = result => createHash("sha256").update(result.stdout).digest("hex");
  const one = run(await pack(t, { arrivals, duration_ticks: 700, retire: { 300: ["lead"], 450: ["foll"] } }));
  const two = run(await pack(t, { arrivals, duration_ticks: 700, retire: { 300: ["lead"], 450: ["foll"] } }));
  assert.equal(one.status, 0, one.error);
  assert.equal(hash(one), hash(two));
  const other = run(await pack(t, { arrivals, duration_ticks: 700, retire: { 300: ["lead"] } }));
  assert.notEqual(hash(one), hash(other), "the schedule is part of the stream");
});
