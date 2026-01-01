// G15 Task 17 (spec §5.3 model 1; plan R13, R14 as amended): the position-aware lognormal start response
// "lognormal-position-v1". The head's delay counts from green onset, a follower's from its leader's confirmed-onset
// detection tick, which the core computes online from the leader's own front positions with the shared start rule
// (research/amit-signal-motion.mjs START_RULE_FUNCTIONS).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { START_RULE_FUNCTIONS, createAmitSignalMotionAudit } from "./amit-signal-motion.mjs";
import { longitudinalBackend } from "./corridor-longitudinal.mjs";
import { resolveBehaviourLegacy } from "../physics/behaviour-legacy.js";
import { traitFraction } from "./corridor-trait-draw.mjs";
import { countStartReleases } from "./corridor-queue-start.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

const addon = process.env.JUNCTION_NATIVE_CORE;
const fixture = path => JSON.parse(readFileSync(new URL(`./fixtures/g15/${path}`, import.meta.url), "utf8"));

// Pre-flight F10: recorded at commit 4c01858 (unmodified corridor-world.mjs and corridor-queue-start.mjs, before this file
// existed) by .verification/t17/pre-change.mjs, a standalone script importing corridor-world.mjs only and running
// startScene(legacy(mode), { types: MIXED, following: null }) and digest() exactly as written below, in JS and with the
// native addon (both gave these values). With no start response the scene gives f29d7963…, so both modes act on it, and
// signal_queue also holds the five followers (wait "queue"), so the two modes differ.
const PRE_CHANGE_4C01858 = {
  signal_head: "c1b6f3d60bd134a2090db1f3f465bc880e0e4dcafa9bbc5652a61578252bb311",
  signal_queue: "d70a8af9cdd91125d5d85c26c56fb4971144ca40f63b33adf617bd3aae9c1b0e",
  none: "f29d7963ba340bf1a09f505b59a3ecf83b6cbabd298262f47ddc70e5d9d25b35",
};
// G27 1b Task 2 (T2 twin): the same scene in "off", where the signal_head / signal_queue start delay draws
// engine.corridor.queue_start_uniform (D11). Re-pinned in Task 5 (D58 moving leader by default, rule 1b-M rest snap): recorded on
// Actions 46688635123 at 22424f9 (rules 1b-R and 1b-S in), identical in js-legacy, js and native; rule 1b-U (rest-held followers do not ask) kept these digests. signal_queue differs from signal_head again (the follower
// wave), and "none" moved with D58 and the snap (followers stop exactly).
const G27_1B_OFF = {
  signal_head: "eaa344c8ea94a844982819a25e9f4aa2ba711519a29ac93cbc2b7f4042d03cd0",
  signal_queue: "0a51640e38e151f8817fbef3b1654801b152286da8929751017609c94972edb2",
  none: "249de941dc0d792b559baa235159c1ab89a9406492367ea931e9fd5d0b7aa310",
};
const MIXED = ["car", "car", "motorcycle", "car", "car", "car"];

// One signalised approach: 100 m to the stop line at x = 0, red to tick 300, then green. Cars (and optionally a
// motorcycle) arrive 1.5 s apart and queue at the red. step_ns 100_100_100 is the AMIT field frame interval
// (research/amit-trajectories.mjs:7), so the confirmed-onset trigger samples every tick. `approaches: 2` adds a second,
// independent approach at y = 40 (lanes in2/out2, group T2, vehicles w1…) with the same signal timing.
const GREEN_TICK = 300;
// G27 1b (Ruling P1b-T2f): this test file is the entry point, so it resolves JUNCTION_BEHAVIOUR_LEGACY once; its tests run
// "off" in the default suite and "pre-g27" in the legacy-switch run. Explicit "pre-g27" stays only on tests pinning a BASE
// literal.
const SWITCH = resolveBehaviourLegacy(undefined);
// Scenes omit behaviour_legacy (the world then follows the switch) unless a test passes one.
function startScene(response, { cars = 6, types, order = "sorted", duration = 600, following = "leader-braking-v1", approaches = 1,
  behaviourLegacy } = {}) {
  const map = { topology_version: "connected-3d-v1", coordinate_frame: { axes: "ENU", origin: null, registration: "unregistered_local" },
    lanes: [
      { id: "in", centerline_m: [[-100, 0, 0], [0, 0, 0]], successors: ["out"], allowed_types: ["car", "motorcycle"] },
      { id: "out", centerline_m: [[20, 0, 0], [120, 0, 0]], successors: [], allowed_types: ["car", "motorcycle"] }],
    movements: [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: [[0, 0, 0], [20, 0, 0]] }],
    stop_lines: [{ id: "stopline:in", line_m: [[0, -2, 0], [0, 2, 0]], lane_id: "in" }],
    signal_groups: [{ id: "T", movement_ids: ["through"], stop_line_ids: ["stopline:in"] }] };
  const kinds = types ?? Array.from({ length: cars }, () => "car");
  const sorted = kinds.map((type, i) => ({ id: `v${i + 1}`, type, tick: 1 + 15 * i, start_lane_id: "in", end_lane_id: "out",
    desired_mps: type === "car" ? 13 : 14, entry_front_s_m: 5, entry_speed_mps: 8 }));
  let arrivals = order === "sorted" ? sorted : sorted.toReversed().toSorted((a, b) => a.tick - b.tick);
  const signalIntervals = [
    { signal_group_id: "T", tick: 0, until_tick: GREEN_TICK, state: "red", source: "fixture" },
    { signal_group_id: "T", tick: GREEN_TICK, until_tick: duration + 1, state: "green", source: "fixture" }];
  if (approaches === 2) {
    map.lanes.push(
      { id: "in2", centerline_m: [[-100, 40, 0], [0, 40, 0]], successors: ["out2"], allowed_types: ["car", "motorcycle"] },
      { id: "out2", centerline_m: [[20, 40, 0], [120, 40, 0]], successors: [], allowed_types: ["car", "motorcycle"] });
    map.movements.push({ id: "through2", incoming_lane_id: "in2", outgoing_lane_id: "out2", path_m: [[0, 40, 0], [20, 40, 0]] });
    map.stop_lines.push({ id: "stopline:in2", line_m: [[0, 38, 0], [0, 42, 0]], lane_id: "in2" });
    map.signal_groups.push({ id: "T2", movement_ids: ["through2"], stop_line_ids: ["stopline:in2"] });
    const second = sorted.map(row => ({ ...row, id: row.id.replace("v", "w"), start_lane_id: "in2", end_lane_id: "out2" }));
    // Same ticks on both approaches: "sorted" lists v before w at each tick, "shuffled" w before v.
    arrivals = order === "sorted" ? sorted.flatMap((row, i) => [row, second[i]]) : sorted.flatMap((row, i) => [second[i], row]);
    signalIntervals.push(...signalIntervals.map(row => ({ ...row, signal_group_id: "T2" })));
  }
  const manifest = { schema_version: "0.1", scenario_id: "g15-start-response", site_id: "synthetic", coordinate_frame: map.coordinate_frame,
    step_ns: 100_100_100, duration_ticks: duration,
    closed_loop: { model: "lane-following-v1", ...(following && { following }),
      ...(response !== undefined && { queue_start_response: response }),
      ...(behaviourLegacy !== undefined && { behaviour_legacy: behaviourLegacy }) } };
  return { manifest, map, arrivals, signalIntervals };
}

const STEP_S = 100_100_100 / 1e9;
/** The A03 standing-jitter amplitude ([derived], research/fixtures/g15/standing-jitter.json). */
const J = fixture("standing-jitter.json").sites.A03.jitter_m;
const DISTANCE_M = 40;
const SEED = 7;
/** The draw salt of the brief: u = traitFraction(seed, id, "queue_start"). */
const QUEUE_START_SALT = "queue_start";
const legacy = mode => ({ mode, seed: 7, distance_m: 50, by_type_s: { car: [0.5, 2.0], motorcycle: [0.2, 1.0] } });
const cellsOf = valueOf => Object.fromEntries(["car", "motorcycle"].flatMap(type => ["1", "2-4", "5+"].map(group =>
  [`${type}:${group}`, { quantiles_s: Array.from({ length: 100 }, (_, i) => valueOf(type, group, i)) }])));
const cellsConstant = value => cellsOf(() => value);
const distinctCells = cellsOf((type, group) => ({ 1: 0.1, "2-4": 0.2, "5+": 0.3 })[group]);
/** The A03 fit's tables (research/fixtures/g15/start-response-fit.json, Task 17 Step 0), projected to quantiles_s. */
const fittedCells = Object.fromEntries(Object.entries(fixture("start-response-fit.json").cells)
  .map(([key, cell]) => [key, { quantiles_s: cell.quantiles_s }]));
const lognormal = (cells, patch = {}) => ({ mode: "lognormal-position-v1", seed: SEED, distance_m: DISTANCE_M,
  trigger: { rule: "confirmed-onset-v1", min_step_m: 0.02, min_intervals: 3, interval_s: STEP_S, jitter_m: J }, cells, ...patch });

const oneCar = cells => startScene(lognormal(cells), { cars: 1 });
const twoCars = cells => startScene(lognormal(cells), { cars: 2 });
const sixCars = cells => startScene(lognormal(cells), { cars: 6 });

function digest(scene) {
  const world = new CorridorWorld();
  const trace = createHash("sha256");
  trace.update(JSON.stringify(world.reset(scene)));
  let frame;
  do { frame = world.step(); trace.update(JSON.stringify(frame)); } while (!frame.done);
  return trace.digest("hex");
}

/** Frames with agents and events in id order: equal exactly when every vehicle has the same history in both runs. */
function canonicalDigest(scene) {
  const world = new CorridorWorld();
  const trace = createHash("sha256");
  world.reset(scene);
  let frame;
  do {
    frame = world.step();
    const agents = frame.observation.agents.toSorted((a, b) => a.id.localeCompare(b.id));
    const events = frame.events.map(row => JSON.stringify(row)).sort();
    trace.update(JSON.stringify({ tick: frame.observation.tick, agents, events }));
  } while (!frame.done);
  return trace.digest("hex");
}

function simulate(scene) {
  const world = new CorridorWorld();
  const frames = [world.reset(scene)];
  const events = [];
  let frame;
  do {
    frame = world.step();
    frames.push(frame.observation);
    events.push(...frame.events);
  } while (!frame.done);
  return { frames, events };
}

/** The model's frames replayed through the field audit with the shared start rule (parity/amit-run.mjs startOptions). */
function auditStarts(scene, frames, { group = "T", y = 0 } = {}) {
  const observation = { upstream: { id: "entry", line_m: [[-60, y - 2, 0], [-60, y + 2, 0]], direction_xy: [1, 0] },
    stop: { id: "stop", line_m: [[0, y - 2, 0], [0, y + 2, 0]], direction_xy: [1, 0] } };
  const intervals = scene.signalIntervals.filter(row => row.signal_group_id === group);
  const audit = createAmitSignalMotionAudit(observation, intervals, scene.manifest.step_ns,
    { start: { jitter_m: J, window_m: DISTANCE_M, channelOf: () => 0, ...START_RULE_FUNCTIONS } });
  for (const frame of frames) audit.observe({ tick: frame.tick, agents: frame.agents });
  return audit.result([]).starts;
}

/** The first frame from which a vehicle advances ≥ 0.02 m in one interval (the trigger's step) after green onset. */
function firstMoveTick(frames, id) {
  for (let i = GREEN_TICK - 1; i + 1 < frames.length; i++) {
    const at = frames[i].agents.find(a => a.id === id), next = frames[i + 1].agents.find(a => a.id === id);
    if (at && next && next.position_m[0] - at.position_m[0] >= 0.02 - 1e-8) return frames[i].tick;
  }
  return null;
}

const eventsOf = (events, type) => new Map(events.filter(e => e.type === type).map(e => [e.agent_id, e]));
const groupOf = position => (position === 1 ? "1" : position <= 4 ? "2-4" : "5+");
const drawnDelayTicks = (cells, type, position, id) =>
  Math.ceil(cells[`${type}:${groupOf(position)}`].quantiles_s[Math.floor(traitFraction(SEED, id, QUEUE_START_SALT, { legacy: SWITCH }) * 100)] / STEP_S);

function delaysByPosition(cells) {
  const { events } = simulate(sixCars(cells));
  return Object.fromEntries([...eventsOf(events, "queue_start_position").values()].map(e => [e.position, e.delay_s]));
}

test("existing start-response modes keep their frames", () => {
  const behaviourLegacy = "pre-g27"; // G27 1b Task 2 census: T2, the start delay draw moves in "off"
  for (const mode of ["signal_head", "signal_queue"]) {
    assert.equal(digest(startScene(legacy(mode), { types: MIXED, following: null, behaviourLegacy })), PRE_CHANGE_4C01858[mode]);
  }
  assert.equal(digest(startScene(undefined, { types: MIXED, following: null, behaviourLegacy })), PRE_CHANGE_4C01858.none);
});

test("existing start-response modes keep their frames (g27-1b)", () => {
  const behaviourLegacy = "off";
  // One assertion over all three digests, so a mismatch reports every actual value at once.
  const actual = Object.fromEntries([["signal_head", legacy("signal_head")], ["signal_queue", legacy("signal_queue")], ["none", undefined]]
    .map(([mode, response]) => [mode, digest(startScene(response, { types: MIXED, following: null, behaviourLegacy }))]));
  assert.deepEqual(actual, G27_1B_OFF);
});

test("the head waits its drawn delay from green", () => {
  const { frames, events } = simulate(oneCar(cellsConstant(0.3)));
  assert.equal(firstMoveTick(frames, "v1") - GREEN_TICK, Math.ceil(0.3 / STEP_S));
  const release = eventsOf(events, "queue_start_release").get("v1");
  assert.deepEqual([release.base, release.base_tick, release.ready_tick], ["green", GREEN_TICK, GREEN_TICK + Math.ceil(0.3 / STEP_S)]);
});

test("a follower waits from its leader's confirmed-onset detection tick", () => {
  const scene = twoCars(cellsConstant(0.5));
  const { frames, events } = simulate(scene);
  const follower = auditStarts(scene, frames).find(row => row.agent_id === "v2");
  assert.equal(follower.leader_id, "v1");
  const leaderDetectionTick = GREEN_TICK + Math.round(follower.leader_trigger_s / STEP_S);
  const followerReadyTick = firstMoveTick(frames, "v2");
  assert.equal(followerReadyTick - leaderDetectionTick, Math.ceil(0.5 / STEP_S));
  const release = eventsOf(events, "queue_start_release").get("v2");
  assert.deepEqual([release.base, release.base_tick, release.ready_tick], ["leader_detection", leaderDetectionTick, followerReadyTick]);
});

test("position groups select their own cells", () =>
  assert.deepEqual(delaysByPosition(distinctCells), { 1: 0.1, 2: 0.2, 3: 0.2, 4: 0.2, 5: 0.3, 6: 0.3 }));

test("draws do not depend on advance order", () => {
  const sorted = startScene(lognormal(fittedCells), { approaches: 2, types: MIXED });
  const shuffled = startScene(lognormal(fittedCells), { approaches: 2, types: MIXED, order: "shuffled" });
  assert.notDeepEqual(shuffled.arrivals.map(row => row.id), sorted.arrivals.map(row => row.id));
  const held = simulate(sorted).events.filter(e => e.type === "queue_start_position");
  assert.equal(held.length, 12);
  assert.equal(canonicalDigest(shuffled), canonicalDigest(sorted));
});

// Conformance (Task 17 decision 4): the model's own frames, replayed through START_RULE_FUNCTIONS by the field audit, give
// every follower's release tick as its leader's detection tick plus its drawn delay ticks, and the core's queue positions
// and leaders equal the audit's chain. Runs on whichever backend this process uses (JS, or native under JUNCTION_NATIVE_CORE).
test("conformance: model releases follow the audit's leader detection ticks and chain depths", t => {
  for (const [name, scene, audits] of [
    ["six mixed vehicles, fitted cells", startScene(lognormal(fittedCells), { types: MIXED }), [{}]],
    ["two approaches, fitted cells", startScene(lognormal(fittedCells), { approaches: 2, types: MIXED }),
      [{ prefix: "v" }, { group: "T2", y: 40, prefix: "w" }]],
  ]) {
    const { frames, events } = simulate(scene);
    const positions = eventsOf(events, "queue_start_position");
    const releases = eventsOf(events, "queue_start_release");
    // The audit's stop line is unbounded across the approach, so each approach's audit also lists the other's vehicles
    // (never as leaders: no lateral overlap); keep each audit's own approach.
    const rows = audits.flatMap(({ prefix = "v", ...options }) => auditStarts(scene, frames, options).filter(row => row.agent_id.startsWith(prefix)));
    assert.equal(rows.length, positions.size, `${name}: every held vehicle is an audit start row`);
    let followers = 0;
    for (const row of rows) {
      const id = row.agent_id;
      const position = positions.get(id);
      assert.equal(position.position, row.position, `${name} ${id}: chain depth`);
      assert.equal(position.leader_id, row.leader_id, `${name} ${id}: leader`);
      const delay = drawnDelayTicks(fittedCells, row.type, row.position, id);
      assert.equal(position.delay_ticks, delay, `${name} ${id}: drawn delay`);
      const green = row.green_start_ns / scene.manifest.step_ns;
      const base = row.position === 1 ? green : green + Math.round(row.leader_trigger_s / STEP_S);
      if (row.position > 1) followers++;
      assert.equal(releases.get(id).ready_tick, base + delay, `${name} ${id}: release = base + drawn delay`);
      assert.equal(green + Math.round(row.onset_s / STEP_S), releases.get(id).ready_tick, `${name} ${id}: audit onset = release`);
      assert.equal(row.status, "paired", `${name} ${id}`);
    }
    assert(followers >= 5, `${name}: ${followers} followers`);
    t.diagnostic(`${name}: ${rows.length} starts (${followers} followers) conform on ${longitudinalBackend}`);
  }
});

test("invalid lognormal-position-v1 settings are refused", () => {
  const bad = [
    lognormal(fittedCells, { trigger: { ...lognormal(fittedCells).trigger, min_step_m: 0.03 } }),
    lognormal(fittedCells, { trigger: { ...lognormal(fittedCells).trigger, min_intervals: 2 } }),
    lognormal(fittedCells, { trigger: { ...lognormal(fittedCells).trigger, interval_s: 0.1 } }),
    lognormal(fittedCells, { trigger: { ...lognormal(fittedCells).trigger, rule: "speed-v1" } }),
    lognormal(fittedCells, { trigger: { speed_mps: 0.15, hold_s: 0.2 } }),
    lognormal({ ...fittedCells, "car:5+": undefined }),
    lognormal({ ...fittedCells, "car:1": { quantiles_s: [0.4, 0.3] } }),
    lognormal({ ...fittedCells, "car:1": { quantiles_s: fittedCells["car:1"].quantiles_s, mu: 0 } }),
    lognormal(fittedCells, { distance_m: 0 }),
    lognormal(fittedCells, { by_type_s: { car: [0.3, 0.3] } }),
  ];
  for (const response of bad) {
    const scene = JSON.parse(JSON.stringify(oneCar(fittedCells)));
    scene.manifest.closed_loop.queue_start_response = JSON.parse(JSON.stringify(response));
    assert.throws(() => new CorridorWorld().reset(scene), /start response/i, JSON.stringify(response).slice(0, 120));
  }
});

// Task 17 fix round 1: two stop lines in series, A (x = 0, group A) and B (x = 3, group B), with a 2 m link b between
// them, run as an external-flow scene so a vehicle can wait at a route end. A is green to tick 150, red to GREEN_TICK,
// green to 450 and red after; B is red to GREEN_TICK and green after. L enters at tick 1 and passes A on green; ending its
// route on b (`leaderEnd: "b"`) it waits at the boundary with its front at x = 3 until a receiving slot opens at `exitTick`
// (then it leaves at once, without moving), so it stands over line A (front 3 m past it, rear upstream) through A's red.
// Continuing to `out` it queues at B instead, a queued candidate of B's window while it also straddles A. F1 enters during
// A's red and queues behind L; F2 enters at `rollTick` and is still rolling at the pregreen frame, inside distance_m of A.
function twoStopScene({ leaderEnd = "b", exitTick = Infinity, rollTick = 250, behaviourLegacy } = {}) {
  const lane = (id, from, to, successors) => ({ id, centerline_m: [[from, 0, 0], [to, 0, 0]], successors, allowed_types: ["car", "motorcycle"] });
  const map = { topology_version: "connected-3d-v1", coordinate_frame: { axes: "ENU", origin: null, registration: "unregistered_local" },
    lanes: [lane("a", -100, 0, ["b"]), lane("b", 1, 3, ["out"]), lane("out", 4, 120, [])],
    movements: [{ id: "mA", incoming_lane_id: "a", outgoing_lane_id: "b", path_m: [[0, 0, 0], [1, 0, 0]] },
      { id: "mB", incoming_lane_id: "b", outgoing_lane_id: "out", path_m: [[3, 0, 0], [4, 0, 0]] }],
    stop_lines: [{ id: "stop:A", line_m: [[0, -2, 0], [0, 2, 0]], lane_id: "a" }, { id: "stop:B", line_m: [[3, -2, 0], [3, 2, 0]], lane_id: "b" }],
    signal_groups: [{ id: "A", movement_ids: ["mA"], stop_line_ids: ["stop:A"] }, { id: "B", movement_ids: ["mB"], stop_line_ids: ["stop:B"] }] };
  const signalIntervals = [["A", 0, 150, "green"], ["A", 150, GREEN_TICK, "red"], ["A", GREEN_TICK, 450, "green"], ["A", 450, 601, "red"],
    ["B", 0, GREEN_TICK, "red"], ["B", GREEN_TICK, 601, "green"]]
    .map(([group, tick, until, state]) => ({ signal_group_id: group, tick, until_tick: until, state, source: "fixture" }));
  const manifest = { schema_version: "0.1", scenario_id: "g15-two-stop", site_id: "synthetic", coordinate_frame: map.coordinate_frame,
    step_ns: 100_100_100, duration_ticks: 600,
    closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", external_flow: true, queue_start_response: lognormal(distinctCells),
      ...(behaviourLegacy !== undefined && { behaviour_legacy: behaviourLegacy }) } };
  const car = (id, end = "out") => ({ id, type: "car", start_lane_id: "a", end_lane_id: end, desired_mps: 13, entry_front_s_m: 5, entry_speed_mps: 8 });
  const arrivals = { 1: [car("L", leaderEnd)], 160: [car("F1")], [rollTick]: [car("F2")] };
  return { scene: { manifest, map, arrivals: [], signalIntervals }, actionsAt: tick => ({ ...(arrivals[tick] && { arrivals: arrivals[tick] }), receiving_slots: tick >= exitTick ? 1 : 0 }) };
}

function simulateExternal({ scene, actionsAt }) {
  const world = new CorridorWorld();
  const frames = [world.reset(scene)];
  const events = [];
  let frame;
  do {
    frame = world.step(actionsAt(frames.at(-1).tick + 1));
    frames.push(frame.observation);
    events.push(...frame.events);
  } while (!frame.done);
  return { frames, events };
}

const agentAt = (frames, tick, id) => frames.find(frame => frame.tick === tick)?.agents.find(agent => agent.id === id);
const frontX = agent => agent.position_m[0] + agent.length_m / 2;

test("conformance: a stop-line straddler leads, a vehicle rolling inside distance_m is no candidate (fix round 1, I2)", () => {
  const built = twoStopScene();
  const { frames, events } = simulateExternal(built);
  // The scene is what it claims at the pregreen frame: L over line A, F1 standing behind it, F2 moving inside distance_m.
  const pregreen = id => agentAt(frames, GREEN_TICK - 1, id);
  assert.ok(frontX(pregreen("L")) > 0 && frontX(pregreen("L")) - pregreen("L").length_m < 0, "L straddles line A");
  assert.ok(pregreen("L").velocity_mps[0] === 0 && Math.abs(pregreen("F1").velocity_mps[0]) < 0.1, "L and F1 stand");
  assert.ok(frontX(pregreen("F2")) > -DISTANCE_M && pregreen("F2").velocity_mps[0] > 5, `F2 rolls inside distance_m: ${frontX(pregreen("F2"))}`);
  const positions = [...eventsOf(events, "queue_start_position").values()].filter(e => e.green_tick === GREEN_TICK);
  const rows = auditStarts(built.scene, frames, { group: "A" }).filter(row => row.green_start_ns / built.scene.manifest.step_ns === GREEN_TICK);
  const chain = list => list.map(row => [row.agent_id, row.position, row.leader_id]).toSorted((a, b) => a[0].localeCompare(b[0]));
  // The literal chain first (both sides empty cannot pass), then the audit's.
  assert.deepEqual(chain(positions), [["F1", 2, "L"]], "core: the straddler is F1's leader and no candidate; F2 is no candidate");
  assert.deepEqual(chain(positions), chain(rows), "core candidates, positions and leaders equal the audit's");
});

test("leader lost: a leader gone before confirming releases its follower from the tick the loss is seen ([assumed])", () => {
  const exitTick = GREEN_TICK + 10;
  const { events } = simulateExternal(twoStopScene({ exitTick }));
  const despawn = events.find(e => e.type === "despawn" && e.agent_id === "L");
  assert.equal(despawn.tick, exitTick, "L leaves at the slot, without moving");
  const release = eventsOf(events, "queue_start_release").get("F1");
  const position = eventsOf(events, "queue_start_position").get("F1");
  assert.deepEqual([position.position, position.leader_id], [2, "L"]);
  // The pre-motion pass of step exitTick + 1 sees frame exitTick, the first without L.
  assert.deepEqual([release.base, release.base_tick, release.ready_tick, release.tick], ["leader_lost", exitTick, exitTick + position.delay_ticks, exitTick + 1]);
  assert.deepEqual(countStartReleases(events), { green: 0, leader_detection: 0, leader_lost: 1 });
});

test("leader lost: a leader whose window is another stop line's counts as lost at green ([assumed])", () => {
  const { events } = simulateExternal(twoStopScene({ leaderEnd: "out", exitTick: 0 }));
  const positions = eventsOf(events, "queue_start_position");
  // L straddles A and is a queued candidate at B: it keeps B's window (corridor-queue-start.mjs, one window per tick).
  assert.deepEqual([positions.get("L").stop_line_id, positions.get("L").position, positions.get("L").leader_id], ["stop:B", 1, null]);
  assert.deepEqual([positions.get("F1").stop_line_id, positions.get("F1").position, positions.get("F1").leader_id], ["stop:A", 2, "L"]);
  const releases = eventsOf(events, "queue_start_release");
  assert.deepEqual([releases.get("L").base, releases.get("L").base_tick], ["green", GREEN_TICK]);
  // F1's leader is in window stop:B@300, not stop:A@300: lost from the first green frame on.
  assert.deepEqual([releases.get("F1").base, releases.get("F1").base_tick, releases.get("F1").tick], ["leader_lost", GREEN_TICK, GREEN_TICK + 1]);
  assert.deepEqual(countStartReleases(events), { green: 1, leader_detection: 0, leader_lost: 1 });
});

// G27 1b Task 5 (D58 and the rest rule, T3 re-expression, Ruling 1b-U). Under the wall rule F1 stops with a tiny positive room behind L, so it wants to move
// and the start response holds it: `queue_start_response` until the green ends. Under "off" F1 sits exactly at the standstill gap behind L (the rest rule rolls
// the last part and stops it, room 0): it cannot move safely, so no start response is due. docs/amit-green-start-response.md:11 draws the delay when a car
// stopped at red first CAN move forward safely at green; signal_queue waits "when the space ahead opens". The physical reason, `queue`, is the label.
test("a leader that never moves holds its follower until green ends", () => {
  const { frames, events } = simulateExternal(twoStopScene({ behaviourLegacy: "pre-g27" }));
  assert.equal(eventsOf(events, "queue_start_release").get("F1"), undefined, "never released");
  for (let tick = GREEN_TICK + 1; tick < 450; tick++) assert.equal(agentAt(frames, tick, "F1").wait_reason, "queue_start_response", `tick ${tick}`);
  // A turns red at 450 and its window closes; the hold ends with it.
  for (let tick = 451; tick <= 600; tick++) assert.notEqual(agentAt(frames, tick, "F1").wait_reason, "queue_start_response", `tick ${tick}`);
  assert.deepEqual(countStartReleases(events), { green: 0, leader_detection: 0, leader_lost: 0 });
});

test("a leader that never moves holds its follower until green ends (g27-1b)", () => {
  const { frames, events } = simulateExternal(twoStopScene({ behaviourLegacy: "off" }));
  assert.equal(eventsOf(events, "queue_start_release").get("F1"), undefined, "never released");
  assert.deepEqual(countStartReleases(events), { green: 0, leader_detection: 0, leader_lost: 0 });
  // F1 stops, then stays at exact rest, never passing L, until the green window closes at tick 450.
  const stop = frames.find(frame => frame.tick >= 160 && agentAt(frames, frame.tick, "F1") && agentAt(frames, frame.tick, "F1").velocity_mps.every(v => v === 0));
  assert.ok(stop && stop.tick <= GREEN_TICK, `F1 stops before the green (first rest at ${stop?.tick})`);
  const atStop = agentAt(frames, stop.tick, "F1").position_m[0];
  for (let tick = stop.tick; tick < 450; tick++) {
    const f1 = agentAt(frames, tick, "F1"), leader = agentAt(frames, tick, "L");
    assert.ok(f1.velocity_mps.every(v => v === 0), `F1 at exact rest at tick ${tick}`);
    assert.equal(f1.position_m[0], atStop, `F1 does not move at tick ${tick}`);
    assert.ok(frontX(f1) <= leader.position_m[0] - leader.length_m / 2 + 1e-9, `F1 stays behind L at tick ${tick}`);
  }
  for (let tick = GREEN_TICK + 1; tick < 450; tick++) assert.equal(agentAt(frames, tick, "F1").wait_reason, "queue", `tick ${tick}`);
});

const worldModule = new URL("./corridor-world.mjs", import.meta.url).href;
const kernelModule = new URL("./corridor-longitudinal.mjs", import.meta.url).href;

function runFixture(nativeAddon, scene = startScene(lognormal(fittedCells), { approaches: 2, types: MIXED })) {
  const code = `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(worldModule)};
import { longitudinalBackend } from ${JSON.stringify(kernelModule)};
const world = new CorridorWorld();
const trace = createHash("sha256");
trace.update(JSON.stringify(world.reset(${JSON.stringify(scene)})));
let frame;
let frames = 1;
do { frame = world.step(); trace.update(JSON.stringify(frame)); frames++; } while (!frame.done);
console.log(JSON.stringify({ backend: longitudinalBackend, frames, digest: trace.digest("hex") }));`;
  const env = { ...process.env };
  if (nativeAddon) env.JUNCTION_NATIVE_CORE = nativeAddon;
  else delete env.JUNCTION_NATIVE_CORE;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", code], { env, encoding: "utf8" });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

test("C++ and JS frames match for lognormal-position-v1", { skip: !addon && "Set JUNCTION_NATIVE_CORE to the built addon" }, t => {
  const js = runFixture();
  const native = runFixture(addon);
  assert.equal(js.backend, "javascript");
  assert.equal(native.backend, "cpp");
  assert.equal(native.frames, 601);
  assert.equal(native.digest, js.digest);
  t.diagnostic(`601 matching frames, SHA-256 ${native.digest}`);
});
