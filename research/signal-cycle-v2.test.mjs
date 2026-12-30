import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { createRedPedestrianScenario } from "./corridor-red-pedestrian-demo.mjs";
import { createRightTurnOnRedScenario } from "./corridor-right-turn-on-red-demo.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { expandSignalCycles, redSignalWindows, yellowSignalWindows } from "./signal-timeline.mjs";
import { YIELD_BLOCK } from "./v07/yield-scene.mjs";
import { readReplayFrames } from "./view-replay.mjs";

const v2 = groups => ({ format: "red-green-cycle-v2", groups: groups.map(row => ({ source: "synthetic", ...row })) });
const states = (rows, id) => rows.filter(row => row.signal_group_id === id).map(row => [row.state, row.tick, row.until_tick]);
// The red-pedestrian demo as one cyclic plan: the car group gets red-with-amber and amber, the walk group a clearance.
const demoCycles = () => v2([
  { signal_group_id: "town", cycle_ticks: 600, green_from_tick: 205, green_until_tick: 335, yellow_ticks: 30, red_yellow_ticks: 20 },
  { signal_group_id: "walk", cycle_ticks: 350, green_from_tick: 0, green_until_tick: 200, walk_clearance_ticks: 100 },
]);

test("cyclic v2 expands yellow, red with yellow and walk clearance, wrapping round the cycle", () => {
  const rows = expandSignalCycles(v2([
    { signal_group_id: "a", cycle_ticks: 100, green_from_tick: 0, green_until_tick: 40, yellow_ticks: 30, red_yellow_ticks: 20 },
    { signal_group_id: "b", cycle_ticks: 100, green_from_tick: 60, green_until_tick: 100, yellow_ticks: 30, red_yellow_ticks: 20 },
    { signal_group_id: "w", cycle_ticks: 100, green_from_tick: 50, green_until_tick: 80, walk_clearance_ticks: 40 },
  ]), 129);
  assert.deepEqual(states(rows, "a"), [["green", 0, 40], ["yellow", 40, 70], ["red", 70, 80], ["red_yellow", 80, 100],
    ["green", 100, 130]]);
  assert.deepEqual(states(rows, "b"), [["yellow", 0, 30], ["red", 30, 40], ["red_yellow", 40, 60], ["green", 60, 100],
    ["yellow", 100, 130]]);
  assert.deepEqual(states(rows, "w"), [["yellow", 0, 20], ["red", 20, 50], ["green", 50, 80], ["yellow", 80, 120],
    ["red", 120, 130]]);
});

const invalid = [
  { yellow_ticks: -1 }, { yellow_ticks: 1.5 }, { red_yellow_ticks: -1 }, { walk_clearance_ticks: -1 },
  { yellow_ticks: 40, red_yellow_ticks: 21 }, { walk_clearance_ticks: 61 }, { walk_clearance_ticks: 10, yellow_ticks: 10 },
  { walk_clearance_ticks: 10, red_yellow_ticks: 10 },
];
const plan = extra => v2([{ signal_group_id: "portal", cycle_ticks: 100, green_from_tick: 0, green_until_tick: 40, ...extra }]);

test("cyclic v2 rejects lengths that are not whole, overlap or mix walk and vehicle fields", () => {
  for (const extra of invalid) assert.throws(() => expandSignalCycles(plan(extra), 10), /Invalid cyclic signal plan/, JSON.stringify(extra));
});

test("red with yellow is part of the red window, and yellow still follows a known green", () => {
  const rows = expandSignalCycles(plan({ yellow_ticks: 10, red_yellow_ticks: 20 }), 120).map(row => ({ ...row }));
  assert.deepEqual(redSignalWindows(rows).map(row => [row.tick, row.until_tick, row.knownOnset]), [[50, 100, true]]);
  assert.deepEqual(yellowSignalWindows(rows).map(row => [row.tick, row.redUntilTick]), [[40, 100]]);
});

const native = async (path, args = []) => {
  const result = spawnSync(process.env.JUNCTION_CORE_CLI, [path, ...args], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(result.status, 0, result.stderr);
  return Array.fromAsync(readReplayFrames(Readable.from([result.stdout])), ({ frame }) => frame);
};
const javascript = async path => {
  const result = spawnSync(process.execPath, ["research/corridor-cli.mjs", path], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(result.status, 0, result.stderr);
  return Array.fromAsync(readReplayFrames(Readable.from([result.stdout])), ({ frame }) => frame);
};
const packages = async (t, scenes) => {
  const root = await mkdtemp(join(process.cwd(), ".junction-signal-v2-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return Promise.all(scenes.map((scene, index) => writeCorridorPackage(scene, join(root, `p${index}`))));
};
const withoutSignals = frames => frames.map(({ observation: { signals, ...observation }, ...frame }) => ({ ...frame, observation }));
const skip = !process.env.JUNCTION_CORE_CLI && "needs JUNCTION_CORE_CLI";

test("the core shows the states the JavaScript expansion lists, at every tick, and the JavaScript engine agrees", { skip }, async t => {
  for (const name of ["compliant", "early-red"]) {
    const scene = createRedPedestrianScenario(name);
    const signalCycles = demoCycles();
    const signalIntervals = expandSignalCycles(signalCycles, scene.manifest.duration_ticks);
    const [path] = await packages(t, [{ ...scene, signalCycles, signalIntervals }]);
    const frames = await native(path);
    for (const { observation } of frames) {
      for (const [id, shown] of Object.entries(observation.signals)) {
        const row = signalIntervals.find(row => row.signal_group_id === id && row.tick <= observation.tick && observation.tick < row.until_tick);
        assert.deepEqual([shown.state, shown.tick, shown.until_tick], [row.state, row.tick, row.until_tick], `${id} at ${observation.tick}`);
      }
    }
    // The two engines report different extra pedestrian fields (request_tick, wait_reason): compare what moves and what happens.
    const seen = rows => rows.map(({ observation, events }) => ({ events, signals: observation.signals,
      agents: observation.agents.map(({ id, position_m, velocity_mps }) => ({ id, position_m, velocity_mps })) }));
    assert.deepEqual(seen(await javascript(path)), seen(frames));
  }
});

test("red with yellow and a walk clearance move nobody differently from the red they stand in for", { skip }, async t => {
  for (const name of ["compliant", "early-red"]) {
    const scene = createRedPedestrianScenario(name);
    const signalCycles = demoCycles();
    const signalIntervals = expandSignalCycles(signalCycles, scene.manifest.duration_ticks);
    const red = signalIntervals.map(row => ({ ...row, state: row.state === "red_yellow" || row.signal_group_id === "walk" && row.state === "yellow"
      ? "red" : row.state }));
    const [timed, plain] = await packages(t, [{ ...scene, signalCycles, signalIntervals }, { ...scene, signalIntervals: red }]);
    const [a, b] = [await native(timed), await native(plain)];
    assert.deepEqual(withoutSignals(a), withoutSignals(b));
    // The runner of the early-red case starts in the clearance (tick 201): it is still a red-light entry.
    if (name === "early-red") assert(a.some(frame => frame.events.some(row => row.type === "pedestrian_signal_violation" && row.signal_state === "red")));
  }
});

test("the core refuses the same cyclic plans as the JavaScript expansion", { skip }, async t => {
  const scene = createRedPedestrianScenario("compliant");
  const good = demoCycles();
  const [path] = await packages(t, [{ ...scene, signalCycles: good, signalIntervals: expandSignalCycles(good, scene.manifest.duration_ticks) }]);
  const { readFile, writeFile } = await import("node:fs/promises");
  const file = join(path, "..", "signals.json");
  const original = await readFile(file, "utf8");
  for (const extra of invalid) {
    const bad = JSON.parse(original);
    Object.assign(bad.groups[0], { cycle_ticks: 100, green_from_tick: 0, green_until_tick: 40, yellow_ticks: 0, red_yellow_ticks: 0 }, extra);
    if ("walk_clearance_ticks" in extra) for (const key of ["yellow_ticks", "red_yellow_ticks"]) if (!(key in extra)) delete bad.groups[0][key];
    await writeFile(file, JSON.stringify(bad));
    const result = spawnSync(process.env.JUNCTION_CORE_CLI, [path], { encoding: "utf8" });
    assert.notEqual(result.status, 0, JSON.stringify(extra));
    assert.match(result.stderr, /cyclic signal|Expected/i, JSON.stringify(extra));
  }
});

// An edit to the rows of a loaded or built v2 scene is what gets written; an untouched plan is written as the plan.
test("a package keeps edited signal rows instead of the plan they came from", async t => {
  const scene = createRedPedestrianScenario("compliant");
  const signalCycles = demoCycles();
  const signalIntervals = expandSignalCycles(signalCycles, scene.manifest.duration_ticks);
  const [path] = await packages(t, [{ ...scene, signalCycles, signalIntervals }]);
  const { readFile } = await import("node:fs/promises");
  const written = async manifest => JSON.parse(await readFile(join(manifest, "..", "signals.json"), "utf8"));
  const loaded = await loadCorridorScenario(path);
  const stretched = { ...loaded, manifest: { ...loaded.manifest, duration_ticks: 900 } };
  const [again, longer] = await packages(t, [loaded, stretched]);
  assert.deepEqual(await written(again), signalCycles);
  assert.deepEqual(await written(longer), signalCycles);
  const red = loaded.signalIntervals.map(row => row.signal_group_id === "town" ? { ...row, state: "red" } : row);
  const [edited] = await packages(t, [{ ...loaded, signalIntervals: red }]);
  const rows = await written(edited);
  assert(Array.isArray(rows), "the edited rows, not the plan");
  assert(rows.every(row => row.signal_group_id !== "town" || row.state === "red"));
  // Without the plan a walk group's clearance cannot be told from an amber, so it is written as the red it behaves as.
  assert.deepEqual(rows.filter(row => row.signal_group_id === "walk"),
    signalIntervals.filter(row => row.signal_group_id === "walk").map(row => row.state === "yellow" ? { ...row, state: "red" } : row));
});

// Red with amber is STOP for every rule (TSM ch. 6, 6.1.1): the last part of a red shown as red_yellow changes nothing anyone does,
// compared with one unbroken red.
const phase = (signal_group_id, state, tick, until_tick) => ({ signal_group_id, state, tick, until_tick, source: "synthetic" });
const tail = (rows, id, from) => rows.flatMap(row => row.signal_group_id !== id || row.state !== "red" || row.until_tick <= from ? [row]
  : [...(row.tick < from ? [{ ...row, until_tick: from }] : []), { ...row, state: "red_yellow", tick: Math.max(row.tick, from) }]);
const moves = frames => frames.map(({ observation, events }) => ({ events,
  agents: observation.agents.map(({ id, position_m, velocity_mps }) => ({ id, position_m, velocity_mps })) }));
const inProcess = scene => {
  const world = new CorridorWorld();
  world.reset(scene);
  const frames = [];
  do frames.push(world.step()); while (!frames.at(-1).done);
  return frames;
};
async function sameAsRed(t, scene, id, from, { engines = ["native", "javascript"], edit = manifest => manifest } = {}) {
  const amber = { ...scene, signalIntervals: tail(scene.signalIntervals, id, from) };
  const paths = await packages(t, [scene, amber]);
  const { readFile, writeFile } = await import("node:fs/promises");
  for (const path of paths) await writeFile(path, JSON.stringify(edit(JSON.parse(await readFile(path, "utf8")))));
  const [plain, shown] = [await native(paths[0]), await native(paths[1])];
  assert(shown.some(({ observation }) => observation.signals[id].state === "red_yellow"));
  assert.deepEqual(moves(shown), moves(plain));
  if (engines.includes("javascript")) assert.deepEqual(moves(inProcess(amber)), moves(inProcess(scene)));
  return shown;
}

test("a turn on red goes on red with amber as on red", { skip }, async t => {
  const scene = createRightTurnOnRedScenario("california-circular");
  const frames = await sameAsRed(t, scene, "turn-signal", 0);
  assert(frames.some(({ events }) => events.some(event => event.entry_source === "right_turn_on_red")));
});

test("a queue's start response counts from green when red with amber precedes it", { skip }, async t => {
  const base = createRightTurnOnRedScenario("california-circular");
  const car = i => ({ id: `v${i}`, type: "car", tick: 1 + 15 * i, start_lane_id: "west", end_lane_id: "east", desired_mps: 9,
    entry_front_s_m: 5, entry_speed_mps: 8 });
  const cells = Object.fromEntries(["1", "2-4", "5+"].map(group => [`car:${group}`, { quantiles_s: [0.5] }]));
  const scene = { ...base, arrivals: [car(0), car(1), car(2)], pedestrians: [],
    manifest: { ...base.manifest, closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", queue_start_response: {
      mode: "lognormal-position-v1", seed: 7, distance_m: 40, cells,
      trigger: { rule: "confirmed-onset-v1", min_step_m: 0.02, min_intervals: 3, interval_s: 0.1, jitter_m: 0.05 } } } },
    signalIntervals: [phase("major-signal", "red", 0, 300), phase("major-signal", "green", 300, 851),
      phase("turn-signal", "red", 0, 851), phase("walk-signal", "red", 0, 851)] };
  // The core takes the same settings under closed_loop.behaviour.
  const edit = ({ closed_loop: { queue_start_response, ...closed_loop }, ...manifest }) =>
    ({ ...manifest, closed_loop: { ...closed_loop, behaviour: { start_response: queue_start_response } } });
  const frames = await sameAsRed(t, scene, "major-signal", 280, { edit });
  const releases = frames.flatMap(({ events }) => events).filter(event => event.type === "queue_start_release");
  assert(releases.some(event => event.base === "green" && event.base_tick === 300), JSON.stringify(releases));
});

test("a car held by red with amber is no reason for a walker to wait, as on red", { skip }, async t => {
  const base = createRedPedestrianScenario("compliant");
  delete base.map.crosswalks[0].signal_group_id;
  base.map.signal_groups = base.map.signal_groups.filter(group => group.id !== "walk");
  const scene = state => ({ ...base, manifest: { ...base.manifest, closed_loop: { ...base.manifest.closed_loop, pedestrian_yield: { ...YIELD_BLOCK } } },
    pedestrians: [{ id: "w1", crosswalk_id: "town-crosswalk", tick: 10, speed_mps: 1.35, direction: 1 }],
    arrivals: [{ id: "c1", type: "car", tick: 5, start_lane_id: "west", end_lane_id: "east", entry_front_s_m: 30, entry_speed_mps: 8, desired_mps: 8 }],
    signalIntervals: [phase("town", state, 0, base.manifest.duration_ticks + 1)] });
  const gapWaits = frames => frames.flatMap(({ events }) => events).filter(event => event.type === "pedestrian_wait_gap").length;
  const [green] = await packages(t, [scene("green")]);
  assert(gapWaits(await native(green)) > 0, "control: an approaching car on green makes the walker wait for a gap");
  // The JavaScript engine has no pedestrian_yield.
  const frames = await sameAsRed(t, scene("red"), "town", 0, { engines: ["native"] });
  assert.equal(gapWaits(frames), 0);
});
