// v0.8: what a settings or rules change from the page becomes as core controls (studio/builder/live-session.mjs).
import assert from "node:assert/strict";
import test from "node:test";

import { createLiveSession } from "./live-session.mjs";
import { sandboxPackage } from "./sandbox-package.mjs";

function session(scenarioId = "junction", settings = {}) {
  const built = sandboxPackage({ scenarioId, settings, durationS: 60, liveControls: true });
  return { built, live: createLiveSession(built.live) };
}

test("v08 live the package block lists one stream per demand row and is absent unless asked for", () => {
  const { built } = session();
  const block = JSON.parse(built.files["manifest.json"]).closed_loop.live_controls;
  assert.equal(block.version, "v08-live-1");
  assert.deepEqual(block.streams.map(item => item.id), ["north", "south", "east", "west"]);
  assert.ok(block.streams.every(item => item.options.length > 0 && item.min_headway_s === 1.2));
  assert.equal(JSON.parse(sandboxPackage({ scenarioId: "junction", settings: {}, durationS: 60 }).files["manifest.json"]).closed_loop.live_controls, undefined);
  const narrow = JSON.parse(sandboxPackage({ scenarioId: "narrow", settings: {}, durationS: 60, liveControls: true }).files["manifest.json"]).closed_loop.live_controls;
  assert.ok(narrow.streams.every(item => item.min_headway_s === 4), "the narrow road keeps its own 4 s gap");
});

test("v08 live a demand scale, a vehicle mix and a weather change become demand and weather controls", () => {
  const { live } = session();
  const first = live.change({ settings: { demandScale: 2, motorcycleShare: 0.5, weather: "rain" } });
  assert.deepEqual(first.rejected, []);
  assert.deepEqual(first.controls.map(item => item.kind), ["demand", "weather"]);
  const demand = first.controls[0];
  assert.ok(Math.abs(demand.rates.north - 418 * 2) < 1e-6);
  assert.ok(Math.abs(demand.weights.motorcycle - 0.5) < 1e-9 && Math.abs(demand.weights.car + demand.weights.heavy_vehicle + 0.5 - 1) < 1e-9);
  assert.equal(first.controls[1].ambient.condition, "rain");
  assert.ok(first.controls[1].ambient.grip_scale <= 1);
  assert.equal(first.settings.demandScale, 2);
  assert.match(first.label, /車流/u);
  // The same values again change nothing.
  assert.deepEqual(live.change({ settings: { demandScale: 2 } }).controls, []);
});

test("v08 live a green time becomes signal programs for the groups the package has", () => {
  const { live } = session();
  const result = live.change({ settings: { greenNS: 40 } });
  const row = result.controls.find(item => item.kind === "signals");
  assert.deepEqual(Object.keys(row.programs).sort(), ["ew", "ns", "walk-ew", "walk-ns"]);
  const total = program => program.cycle.reduce((sum, [, seconds]) => sum + seconds, 0);
  assert.ok(Math.abs(total(row.programs.ns) - total(row.programs.ew)) < 1e-9);
  assert.ok(row.programs.ns.cycle[0][1] >= 40);
});

test("v08 live settings that need a restart are refused with the reason, and the rest still goes through", () => {
  const { live } = session();
  const result = live.change({ settings: { seed: 3, pedestrianScale: 2, demandScale: 1.5, windSpeed: 400 } });
  assert.deepEqual(result.rejected.map(item => item.key).sort(), ["pedestrianScale", "seed", "windSpeed"]);
  assert.match(result.rejected.find(item => item.key === "seed").reason, /需要重新開始/u);
  assert.deepEqual(result.controls.map(item => item.kind), ["demand"]);
  assert.equal(result.settings.seed, 7, "a refused setting is not remembered");
});

test("v08 live the rules the core can honour become controls, the others are refused in words", () => {
  const { live } = session();
  const info = live.describe();
  assert.ok(info.rules_info.junctions.length >= 1 && info.rules_info.lanes.length > 0);
  assert.deepEqual(Object.keys(info.disabled_tools).sort(), ["connect", "direct", "restrict", "signals", "signs"]);
  const lane = info.rules_info.lanes[0].id;
  const junction = info.rules_info.junctions[0];
  const result = live.change({ rules: { lanes: { [lane]: { speed_mps: 8, types: ["car"] } },
    junctions: { [junction.id]: { signals: "off", blockBox: false, timing: { steps: junction.baseTiming.steps, yellow: 3, allRed: 2 } } }, movements: { x: false } } });
  assert.deepEqual(result.controls.map(item => item.kind), ["speed_limits", "lane_types", "signals"]);
  assert.deepEqual(result.controls[0].limits, { [lane]: 8 });
  assert.deepEqual(result.controls[1].types, { [lane]: ["car"] });
  assert.deepEqual(result.rejected.map(item => item.key).sort(), ["junctions.J1.blockBox", "junctions.J1.signals", "movements"]);
  assert.equal(result.rules_info.rules.lanes[lane].speed_mps, 8);
  assert.equal(result.rules_info.rules.junctions[junction.id].signals, undefined, "a refused rule is not kept");
});

test("v08 live removing a rule sends the package's own value back, and replacing the rules resets what is no longer set", () => {
  const { built, live } = session();
  const map = JSON.parse(built.files["map.json"]);
  const lane = map.lanes[0];
  live.change({ rules: { lanes: { [lane.id]: { speed_mps: 5 } } } });
  const back = live.change({ rules: { lanes: { [lane.id]: null } } });
  assert.deepEqual(back.controls, [{ kind: "speed_limits", limits: { [lane.id]: lane.speed_limit_mps } }]);
  live.change({ rules: { lanes: { [lane.id]: { speed_mps: 5, types: ["car"] } } } });
  const reset = live.change({ replaceRules: {} });
  assert.deepEqual(reset.controls.map(item => item.kind), ["speed_limits", "lane_types"]);
  assert.deepEqual(reset.controls[1].types[lane.id], lane.allowed_types);
  assert.deepEqual(reset.rules_info.rules.lanes, {});
});

test("v08 live a clear request is a clear_traffic control; an empty change sends nothing", () => {
  const { live } = session();
  assert.deepEqual(live.change({ clearTraffic: true }).controls, [{ kind: "clear_traffic" }]);
  assert.deepEqual(live.change({}).controls, []);
  assert.throws(() => live.change(5), TypeError);
});

test("v08 live every scenario the studio offers builds a block and a session", () => {
  for (const id of ["junction", "narrow", "obstacle", "crash"]) {
    const { built, live } = session(id);
    assert.ok(JSON.parse(built.files["manifest.json"]).closed_loop.live_controls.streams.length > 0, id);
    assert.ok(live.describe().live_keys.includes("demandScale"), id);
  }
});
