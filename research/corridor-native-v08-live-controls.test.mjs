// v0.8 live controls in the C++ core (closed_loop.live_controls, native/core/world/live_controls.h): a run that changes settings through
// recorded control actions. Needs the CLI: skipped without JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { writePackage } from "../studio/builder/compile.mjs";
import { sandboxPackage } from "../studio/builder/sandbox-package.mjs";
import { corpusSceneJson, corpusScenes } from "./corridor-merge-corpus.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = cli ? false : "JUNCTION_CORE_CLI is not set";
const root = mkdtempSync(join(tmpdir(), "junction-v08-live-"));
after(() => rmSync(root, { recursive: true, force: true }));

const packageDir = (name, live, settings = {}, durationS = 120) => {
  const dir = join(root, name);
  writePackage(dir, sandboxPackage({ scenarioId: "junction", settings, durationS, crashPhysics: true, ...(live ? { liveControls: true } : {}) }).files);
  return dir;
};
const live = skip ? null : packageDir("live", true);
const plain = skip ? null : packageDir("plain", false);

// Runs `ticks` ticks; `controls` is { tick: [control rows] } sent on that tick's action line. Returns the frames and the raw status.
function run(dir, ticks, controls = {}) {
  const lines = [];
  for (let tick = 1; tick <= ticks; tick++) lines.push(JSON.stringify(controls[tick] ? { controls: controls[tick] } : {}));
  const result = spawnSync(cli, [dir, "--stdin-actions"], { input: `${lines.join("\n")}\n`, maxBuffer: 1 << 30 });
  const frames = result.stdout.toString().trim().split("\n").filter(line => line.startsWith('{"type":"frame"'));
  // Ending the input before the run's end is the normal close: the core says so once and exits 1 (core-session.mjs EOF_MESSAGE).
  const error = result.stderr.toString().replace(/^Missing boundary action for target tick \d+\s*$/mu, "").trim();
  return { status: result.status, error, stderr: result.stderr.toString(), frames, rows: frames.map(line => JSON.parse(line)),
    hash: createHash("sha256").update(frames.join("\n")).digest("hex") };
}
const arrivals = (rows, from, to) => rows.slice(from, to).flatMap(row => (row.events ?? []).filter(event => event.type === "arrival_requested"));
const vehicles = row => row.observation.agents.filter(agent => agent.type !== "pedestrian");
const meanSpeed = (rows, from) => {
  const speeds = rows.slice(from).flatMap(row => vehicles(row).map(agent => Math.hypot(...(agent.velocity_mps ?? [0, 0]))));
  return speeds.reduce((a, b) => a + b, 0) / speeds.length;
};
const NORTH_SOUTH_EAST_WEST = ["north", "south", "east", "west"];
const rates = vph => Object.fromEntries(NORTH_SOUTH_EAST_WEST.map(id => [id, vph]));

test("v08 live a package without the block refuses controls, and a block without controls leaves every frame as it was", { skip }, () => {
  const refused = run(plain, 5, { 2: [{ kind: "clear_traffic" }] });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Invalid synchronous boundary fields/u);
  const without = run(plain, 400);
  const withBlock = run(live, 400);
  assert.equal(without.error, "");
  assert.equal(withBlock.error, "");
  assert.equal(withBlock.hash, without.hash, "frames must not change when no control is sent");
});

test("v08 live the same controls give the same frames", { skip }, () => {
  const controls = { 100: [{ kind: "demand", rates: rates(900), weights: { car: 0.5, motorcycle: 0.4, heavy_vehicle: 0.1 } }],
    200: [{ kind: "speed_limits", limits: { "north-in": 8 } }, { kind: "weather", ambient: { condition: "rain", surface: "wet", grip_scale: 0.8, visibility_m: 400 } }] };
  const a = run(live, 400, controls);
  const b = run(live, 400, controls);
  assert.equal(a.error, "");
  assert.equal(a.hash, b.hash);
  assert.notEqual(a.hash, run(live, 400).hash, "the controls must change something");
});

test("v08 live raising vehicles per hour raises arrivals, lowering it lowers them, and nothing on the road is removed or moved", { skip }, () => {
  const base = run(live, 600);
  const up = run(live, 600, { 100: [{ kind: "demand", rates: rates(3000) }] });
  const down = run(live, 600, { 100: [{ kind: "demand", rates: rates(0) }] });
  assert.equal(up.error, "");
  assert.ok(arrivals(up.rows, 100, 600).length > 2 * arrivals(base.rows, 100, 600).length, "raised demand");
  assert.equal(arrivals(down.rows, 100, 600).length, 0, "zero demand: no arrival after the control");
  assert.deepEqual(up.frames.slice(0, 99), base.frames.slice(0, 99), "before the control tick the run is the baseline");
  // Vehicles already in the world at the control tick keep their identity and move continuously (no teleport, no deletion).
  const before = new Map(vehicles(down.rows[99]).map(agent => [agent.id, agent.position_m]));
  assert.ok(before.size > 0);
  const events = down.rows.slice(99, 130).flatMap(row => row.events ?? []);
  assert.equal(events.filter(event => event.type === "retire").length, 0);
  for (const agent of vehicles(down.rows[100])) {
    const was = before.get(agent.id);
    if (was) assert.ok(Math.hypot(agent.position_m[0] - was[0], agent.position_m[1] - was[1]) < 2.5, `${agent.id} moved ${JSON.stringify([was, agent.position_m])}`);
  }
  for (const id of before.keys()) {
    const gone = down.rows.slice(100, 101).every(row => !vehicles(row).some(agent => agent.id === id));
    if (gone) assert.ok(down.rows.slice(99, 101).flatMap(row => row.events ?? []).some(event => event.agent_id === id && event.type === "despawn"), `${id} vanished without leaving`);
  }
});

test("v08 live a per-approach rate changes only that approach, and the live arrivals carry their own ids", { skip }, () => {
  const rows = run(live, 600, { 100: [{ kind: "demand", rates: { north: 3000, south: 0, east: 0, west: 0 } }] }).rows;
  const after = arrivals(rows, 120, 600).map(event => event.agent_id);
  assert.ok(after.length > 20);
  assert.ok(after.every(id => /^live1-north-\d{4}$/u.test(id)), after.slice(0, 5).join());
  assert.equal(new Set(after).size, after.length);
});

test("v08 live the vehicle mix control sets the shares of later arrivals", { skip }, () => {
  const rows = run(live, 900, { 50: [{ kind: "demand", rates: rates(1800), weights: { car: 0, motorcycle: 1, heavy_vehicle: 0 } }] }).rows;
  const types = arrivals(rows, 60, 900).map(event => event.agent_type);
  assert.ok(types.length > 20);
  assert.ok(types.every(type => type === "motorcycle"));
  const heavy = run(live, 900, { 50: [{ kind: "demand", rates: rates(1800), weights: { car: 0.5, motorcycle: 0, heavy_vehicle: 0.5 } }] }).rows;
  const share = arrivals(heavy, 60, 900).filter(event => event.agent_type === "heavy_vehicle").length / arrivals(heavy, 60, 900).length;
  assert.ok(share > 0.3 && share < 0.7, `heavy share ${share}`);
});

test("v08 live a weather control shows in the frames from its tick on and slows traffic", { skip }, () => {
  const ambient = { condition: "fog", surface: "wet", grip_scale: 0.25, visibility_m: 25 };
  const base = run(live, 1200);
  const foggy = run(live, 1200, { 300: [{ kind: "weather", ambient }] });
  assert.equal(foggy.error, "");
  assert.equal(foggy.rows[299].observation.weather, undefined, "the frame before the control tick has no weather");
  assert.equal(foggy.rows[300].observation.weather.ambient.visibility_m, 25);
  assert.equal(foggy.rows[300].observation.weather.ambient.grip_scale, 0.25);
  assert.ok(meanSpeed(foggy.rows, 600) < meanSpeed(base.rows, 600), "traffic is slower in fog on a wet road");
  // Back to clear: the later period replaces the earlier one.
  const cleared = run(live, 400, { 100: [{ kind: "weather", ambient }], 200: [{ kind: "weather", ambient: { condition: "clear", surface: "dry", grip_scale: 1, visibility_m: 20000 } }] });
  assert.equal(cleared.rows[150].observation.weather.ambient.condition, "fog");
  assert.equal(cleared.rows[250].observation.weather.ambient.condition, "clear");
});

test("v08 live a signal program control switches the groups from its tick", { skip }, () => {
  const allRed = { ns: { cycle: [["red", 10]] }, ew: { cycle: [["red", 10]] }, "walk-ns": { cycle: [["red", 10]] }, "walk-ew": { cycle: [["red", 10]] } };
  const base = run(live, 800);
  const red = run(live, 800, { 100: [{ kind: "signals", programs: allRed }] });
  assert.equal(red.error, "");
  assert.ok(red.rows.slice(100).every(row => ["ns", "ew"].every(group => row.observation.signals[group].state === "red")));
  assert.deepEqual(red.rows.slice(0, 98).map(row => row.observation.signals), base.rows.slice(0, 98).map(row => row.observation.signals));
  const passes = rows => rows.slice(150).flatMap(row => row.events ?? []).filter(event => event.type === "signal_pass").length;
  assert.ok(passes(base.rows) > 0);
  assert.equal(passes(red.rows), 0, "nobody passes a signal that stays red");
  // A cycle that starts at the control tick: green first, with the offset given in seconds into the cycle.
  const green = run(live, 400, { 100: [{ kind: "signals", programs: { ns: { cycle: [["green", 20], ["red", 20]], offset_s: 0 } } }] });
  assert.equal(green.rows[99].observation.signals.ns.state, "green");
  assert.equal(green.rows[100].observation.signals.ns.state, "green");
  assert.equal(green.rows[299].observation.signals.ns.state, "green");
  assert.equal(green.rows[301].observation.signals.ns.state, "red");
  const shifted = run(live, 400, { 100: [{ kind: "signals", programs: { ns: { cycle: [["green", 20], ["red", 20]], offset_s: 20 } } }] });
  assert.equal(shifted.rows[100].observation.signals.ns.state, "red");
  assert.equal(shifted.rows[301].observation.signals.ns.state, "green");
});

test("v08 live a speed limit control lowers the speed on that lane", { skip }, () => {
  const base = run(live, 1200);
  const slow = run(live, 1200, { 300: [{ kind: "speed_limits", limits: { "north-in": 3, "south-in": 3, "east-in": 3, "west-in": 3 } }] });
  assert.equal(slow.error, "");
  const onLane = rows => {
    const speeds = rows.slice(400, 800).flatMap(row => vehicles(row).filter(agent => /-in$/u.test(agent.lane_id ?? "") && agent.wait_reason === null).map(agent => Math.hypot(...agent.velocity_mps)));
    return speeds.reduce((a, b) => a + b, 0) / speeds.length;
  };
  assert.ok(onLane(slow.rows) < 0.7 * onLane(base.rows), `${onLane(slow.rows)} vs ${onLane(base.rows)}`);
  assert.ok(vehicles(slow.rows[400]).every(agent => Math.hypot(...agent.velocity_mps) <= 14));
});

test("v08 live a lane type control keeps the banned types out of later arrivals", { skip }, () => {
  const rows = run(live, 800, { 100: [{ kind: "lane_types", types: { "north-in": ["car"] } }, { kind: "demand", rates: { north: 1800 } }] }).rows;
  const north = arrivals(rows, 110, 800).filter(event => event.agent_id.includes("-north-"));
  assert.ok(north.length > 10);
  assert.ok(north.every(event => event.agent_type === "car"), "only cars may enter the north approach");
});

test("v08 live clear traffic retires every vehicle the road holds and leaves the run going", { skip }, () => {
  const rows = run(live, 400, { 300: [{ kind: "clear_traffic" }] }).rows;
  const present = vehicles(rows[299]).length;
  assert.ok(present > 3);
  const retired = rows[300].events.filter(event => event.type === "retire");
  assert.equal(retired.length, present);
  assert.ok(vehicles(rows[300]).length < present);
  assert.ok(rows.at(-1).observation.tick === 400);
});

test("v08 live a malformed or unknown control stops the run with a message instead of being ignored", { skip }, () => {
  for (const [row, pattern] of [
    [{ kind: "demand", rates: { nowhere: 10 } }, /unknown stream/u],
    [{ kind: "speed_limits", limits: { nowhere: 10 } }, /unknown lane/u],
    [{ kind: "demand", rates: { north: -1 } }, /must not be negative/u],
    [{ kind: "signals", programs: { ns: { cycle: [["blue", 5]] } } }, /red, red_yellow, yellow, green or off/u],
    [{ kind: "weather", ambient: { warp: 1 } }, /Unknown ambient weather field/u],
    [{ kind: "teleport" }, /unknown kind/u],
    [{ kind: "clear_traffic", extra: 1 }, /unsupported extra/u],
  ]) {
    const result = run(live, 3, { 2: [row] });
    assert.notEqual(result.status, 0, JSON.stringify(row));
    assert.match(result.stderr, pattern, JSON.stringify(row));
  }
});

test("v08 live the package block is refused when malformed", { skip }, () => {
  const bad = join(root, "bad");
  const built = sandboxPackage({ scenarioId: "junction", settings: {}, durationS: 20, liveControls: true });
  const manifest = JSON.parse(built.files["manifest.json"]);
  manifest.closed_loop.live_controls.streams[0].rate_vph = -1;
  writePackage(bad, { ...built.files, "manifest.json": `${JSON.stringify(manifest)}\n` });
  const result = spawnSync(cli, [bad, "--stdin-actions"], { input: "" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr.toString(), /closed_loop\.live_controls/u);
});

// A merge-arbitration package (closed_loop.merge_arbitration "c-mz1"; its tier-2 check forks the world and steps the forks with the step's
// actions) that also carries live controls. The scene is the corpus row "c-cd1/predictive_zipper/17": two cars meet at the zone, and the
// arbiter's lookahead runs on dozens of the first ticks. Each control must run once, in the main world only.
function mergePackage() {
  const row = corpusScenes({ tier: "core", raw: true }).find(item => item.id === "c-cd1/predictive_zipper/17");
  const scene = corpusSceneJson({ ...row, steps: 600 });
  const arrivals = row.vehicles.map(([id, lane, front, speed]) => ({ id, type: "car", tick: 1, start_lane_id: lane, end_lane_id: "out", desired_mps: 10, entry_front_s_m: front, entry_speed_mps: speed }));
  const streams = ["feeder", "ramp"].map(id => ({ id, prefix: id, rate_vph: 300, min_headway_s: 1.2,
    options: [{ start_lane_id: id, end_lane_id: "out", lanes: [id, "out"], desired_mps: 10 }] }));
  const manifest = { ...scene.manifest, closed_loop: { model: "lane-following-v1", behaviour_legacy: "off", merge_arbitration: "c-mz1", demand: "arrivals.json",
    live_controls: { version: "v08-live-1", seed: 5, weights: { car: 1, motorcycle: 0, heavy_vehicle: 0 }, streams } }, map: "map.json" };
  const dir = join(root, "merge");
  writePackage(dir, { "manifest.json": `${JSON.stringify(manifest)}\n`, "map.json": `${JSON.stringify(scene.map)}\n`, "arrivals.json": `${JSON.stringify(arrivals)}\n` });
  return dir;
}

test("v08 live with merge arbitration on, each control runs exactly once and the same actions give the same frames", { skip }, () => {
  const dir = mergePackage();
  const weather = condition => [{ kind: "weather", ambient: { condition, surface: "dry", grip_scale: 1, visibility_m: 5000 } }];
  const controls = {};
  for (let tick = 3; tick <= 40; tick++) controls[tick] = weather(tick % 2 ? "cloudy" : "clear");
  controls[10] = [...controls[10], { kind: "demand", rates: { feeder: 1200, ramp: 1200 } }];
  controls[300] = [{ kind: "clear_traffic" }];
  const base = run(dir, 500);
  const a = run(dir, 500, controls);
  const b = run(dir, 500, controls);
  assert.equal(a.error, "", "no control ran on a lookahead fork (that throws)");
  assert.equal(a.hash, b.hash);
  const noted = a.rows.flatMap((row, index) => (row.events ?? []).filter(event => event.type === "live_control").map(event => [index, event.reason]));
  const given = Object.entries(controls).flatMap(([tick, rows]) => rows.map(row => [Number(tick), row.kind]));
  assert.deepEqual(noted, given, "one live_control event per control, on the tick it was given");
  const retired = a.rows[300].events.filter(event => event.type === "retire").length;
  assert.ok(retired > 0 && retired <= vehicles(a.rows[299]).length, "clear traffic retired the vehicles traffic control owned (wrecks stay)");
  assert.ok(arrivals(a.rows, 40, 300).length > arrivals(base.rows, 40, 300).length, "the raised demand took effect");
});
