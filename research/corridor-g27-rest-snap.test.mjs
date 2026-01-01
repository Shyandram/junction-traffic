// G27 phase 1b, rules 1b-M, 1b-R, 1b-S (inventory C-93, assumed): a follower under leader-braking-v1 that the gap holds behind a leader at exact
// rest rolls the last part at a constant low speed and stops exactly at the standstill gap.
// Every world test sets the flag explicitly. The kernel test compares the native kernel with the JavaScript reference bit for bit
// (it runs only when JUNCTION_NATIVE_CORE is set); the world fixture runs once without and once with the addon.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { REST_SNAP_MPS } from "./corridor-leader-braking.mjs";
import { advanceLongitudinalReference, advanceLongitudinalVehicle, asksStartResponse } from "./corridor-longitudinal.mjs";
import { createRestSnapScene } from "./corridor-rest-snap-scene.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

const addon = process.env.JUNCTION_NATIVE_CORE;
const DT = 0.1;
const TOL = 1e-8;
// speed, freeSpeed, room, stoppingRoom, braking, preferredBraking, dt, tolerance, pacedSpeed, spacing, leaderSpeed, leaderBraking,
// leaderHeadway, position, limit. test fixture, not a model value
const call = (kernel, over = {}, snap = REST_SNAP_MPS) => {
  const a = { speed: 0.05, free: 13, room: 0.04, stopping: 5, braking: 4, preferred: 4, paced: Infinity, spacing: 0.04, leaderSpeed: 0,
    leaderBraking: 4, headway: 1, position: 10, limit: 100, ...over };
  return kernel(a.speed, a.free, a.room, a.stopping, a.braking, a.preferred, DT, TOL, a.paced, a.spacing, a.leaderSpeed,
    a.leaderBraking, a.headway, a.position, a.limit, snap);
};

test("REST_SNAP_MPS is 0.1 m/s, the roll speed: 0.01 m per step at dt 0.1 s", () => {
  assert.equal(REST_SNAP_MPS, 0.1);
  assert.ok(Math.abs(REST_SNAP_MPS * DT - 0.01) < 1e-12);
});

test("1b-R: a follower held by the gap behind a leader at exact rest rolls at the roll speed; with the rule disabled it creeps below it", () => {
  const held = call(advanceLongitudinalReference); // gap 0.04 m: the leader bound 0.04 m/s is under 0.1
  assert.ok(Object.is(held.nextSpeed, REST_SNAP_MPS), `nextSpeed ${held.nextSpeed}`);
  assert.ok(Math.abs(held.nextPosition - 10 - REST_SNAP_MPS * DT) < 1e-12, "it advances speed x dt, no jump");
  const off = call(advanceLongitudinalReference, {}, 0);
  assert.ok(off.nextSpeed > 0 && off.nextSpeed === off.plannedSpeed && off.nextSpeed < REST_SNAP_MPS);
});

test("1b-R: an acceleration-limited follower with room is not snapped and starts", () => {
  // the car at rest, 0.35 m beyond the standstill gap behind a stopped leader, opening limit 0.09 m/s (the case of traffic-following-benchmark)
  const tight = call(advanceLongitudinalReference, { speed: 0, free: 0.09, room: 0.35, spacing: 0.35, stopping: 0.35 });
  assert.ok(tight.nextSpeed > 0, `nextSpeed ${tight.nextSpeed}`);
  assert.equal(tight.nextSpeed, call(advanceLongitudinalReference, { speed: 0, free: 0.09, room: 0.35, spacing: 0.35, stopping: 0.35 }, 0).nextSpeed);
  // a start from rest with plenty of room
  const start = call(advanceLongitudinalReference, { speed: 0, free: 0.3, room: 20, spacing: 20, stopping: 20 });
  assert.ok(start.nextSpeed > 0);
  assert.equal(start.nextSpeed, call(advanceLongitudinalReference, { speed: 0, free: 0.3, room: 20, spacing: 20, stopping: 20 }, 0).nextSpeed);
});

test("1b-S: a rolling follower ends at exactly the standstill gap and speed 0 in finite ticks, with no step above the roll displacement", () => {
  for (const gap of [0.09, 0.05, 0.005]) for (const speed of [0, 0.05, 0.3]) {
    let spacing = gap, position = 10, current = speed, ticks = 0, maxStep = 0;
    while (ticks < 60) {
      const step = call(advanceLongitudinalReference, { speed: current, spacing, room: spacing, position });
      maxStep = Math.max(maxStep, step.nextPosition - position);
      spacing = Math.max(0, spacing - (step.nextPosition - position)); // the world clamps the room at 0 (roomAhead)
      position = step.nextPosition;
      current = step.nextSpeed;
      ticks++;
      if (current === 0 && spacing <= TOL) break;
    }
    assert.ok(ticks < 60, `gap ${gap} speed ${speed} still moving after ${ticks} ticks`);
    assert.ok(Object.is(current, 0) && Math.abs(spacing) <= 1e-9, `ends with speed ${current}, spacing ${spacing}`);
    assert.ok(maxStep <= REST_SNAP_MPS * DT + 1e-12, `a step of ${maxStep} m exceeds the roll displacement`);
  }
});

test("1b-S: no step brakes harder than the capability, and a follower too fast to roll keeps its planned speed", () => {
  for (const speed of [0, 0.05, 0.3, 0.45, 0.6]) {
    const step = call(advanceLongitudinalReference, { speed });
    assert.ok((speed - step.nextSpeed) / DT <= 4 + 1e-9, `speed ${speed} to ${step.nextSpeed}`);
  }
  // 0.6 m/s: full braking only gets to 0.2, above the roll speed, so the planned speed stands
  const fast = call(advanceLongitudinalReference, { speed: 0.6 });
  assert.ok(fast.nextSpeed > REST_SNAP_MPS && fast.nextSpeed === fast.plannedSpeed, `nextSpeed ${fast.nextSpeed}`);
});

test("restHeld (reported for tests only): a follower the rule holds at exact rest reports it; one that rolls, starts, follows a moving leader or has the rule disabled does not", () => {
  const held = call(advanceLongitudinalReference, { speed: 0, spacing: 0, room: 0 });
  assert.ok(Object.is(held.nextSpeed, 0) && held.restHeld === true, `restHeld ${held.restHeld}`);
  assert.equal(call(advanceLongitudinalReference, { speed: 0, spacing: 0, room: 0 }, 0).restHeld, false);
  assert.equal(call(advanceLongitudinalReference).restHeld, false, "still rolling at 0.1 m/s");
  assert.equal(call(advanceLongitudinalReference, { speed: 0, free: 0.09, room: 0.35, spacing: 0.35, stopping: 0.35 }).restHeld, false, "an acceleration-limited start");
  assert.equal(call(advanceLongitudinalReference, { speed: 0, leaderSpeed: 0.5, spacing: 0, room: 0 }).restHeld, false, "a moving leader");
  assert.equal(call(advanceLongitudinalReference, { speed: 0, headway: 0, spacing: 0, room: 0 }).restHeld, false, "no leader");
});

// Rule 1b-U edge: with a low-speed headway under 1 s the planned speed room / headway can exceed the tolerance while the follower is held at
// exact rest (room under the tolerance). The 1b-M fallback on the planned speed must not make it ask the start response.
test("1b-U: a follower held at exact rest asks no start response even when its planned speed is above the tolerance (headway 0.1 s, room 5e-9)", () => {
  const kernels = [["reference", advanceLongitudinalReference]];
  if (addon) kernels.push(["native", advanceLongitudinalVehicle]);
  for (const [name, kernel] of kernels) {
    const edge = call(kernel, { speed: 0, spacing: 5e-9, room: 5e-9, headway: 0.1 });
    assert.ok(edge.plannedSpeed > TOL, `${name} plannedSpeed ${edge.plannedSpeed}`);
    assert.ok(Object.is(edge.nextSpeed, 0) && edge.restHeld === true && edge.safetyBrake === false, `${name} ${JSON.stringify(edge)}`);
    assert.equal(asksStartResponse(edge, TOL), false, `${name}: held at exact rest, no start response`);
    // the rule disabled (pre-g27): the follower is not held, and the unchanged 1b-M condition still decides
    const off = call(kernel, { speed: 0, spacing: 5e-9, room: 5e-9, headway: 0.1 }, 0);
    assert.equal(off.restHeld, false, name);
    assert.equal(asksStartResponse(off, TOL), off.nextSpeed > TOL || off.plannedSpeed > TOL, name);
    // a follower that rolls (not at exact rest) still asks when it would move
    const rolling = call(kernel);
    assert.equal(rolling.restHeld, false, name);
    assert.equal(asksStartResponse(rolling, TOL), true, `${name}: a rolling follower asks`);
  }
});

test("no roll behind a moving leader, with no leader, or when a leader that was at rest has started", () => {
  const moving = call(advanceLongitudinalReference, { leaderSpeed: 0.05, spacing: 0.4, room: 0.4 });
  assert.ok(moving.nextSpeed > 0 && moving.nextSpeed === moving.plannedSpeed, "a leader at 0.05 m/s is not at rest");
  assert.equal(call(advanceLongitudinalReference, { headway: 0, leaderSpeed: 0 }).nextSpeed, call(advanceLongitudinalReference, { headway: 0 }, 0).nextSpeed);
  // a car at rest whose leader has started moving restarts, with the rule on or off
  const restart = call(advanceLongitudinalReference, { speed: 0, leaderSpeed: 0.5, spacing: 0.04, room: 0.04, free: 13 });
  assert.ok(restart.nextSpeed > 0, `restart nextSpeed ${restart.nextSpeed}`);
  assert.equal(restart.nextSpeed, call(advanceLongitudinalReference, { speed: 0, leaderSpeed: 0.5, spacing: 0.04, room: 0.04, free: 13 }, 0).nextSpeed);
});

test("the native kernel and the JavaScript reference agree bit for bit on the snap", { skip: !addon && "Set JUNCTION_NATIVE_CORE" }, () => {
  const cases = [];
  for (const speed of [0, 0.02, 0.05, 0.3, 2]) for (const spacing of [0, 0.005, 0.04, 0.09, 0.5, 6]) for (const leaderSpeed of [0, 0.05, 3])
    for (const headway of [0, 1]) for (const free of [0.09, 13]) cases.push({ speed, spacing, room: spacing, leaderSpeed, headway, free });
  for (const over of cases) for (const snap of [0, REST_SNAP_MPS]) {
    const native = call(advanceLongitudinalVehicle, over, snap), reference = call(advanceLongitudinalReference, over, snap);
    for (const key of ["boundedSpeed", "plannedSpeed", "nextSpeed", "nextPosition", "heldPosition", "restHeld"]) {
      assert.ok(Object.is(native[key], reference[key]), `${key} ${JSON.stringify(over)} snap ${snap}: ${native[key]} vs ${reference[key]}`);
    }
    assert.equal(native.safetyBrake, reference.safetyBrake);
  }
});

function run(scene) {
  const world = new CorridorWorld();
  const frames = [world.reset(scene)];
  do frames.push(world.step()); while (!frames.at(-1).done);
  return frames;
}
const speedOf = agent => Math.hypot(...agent.velocity_mps);
const atTick = (frames, tick) => {
  const frame = frames.find(row => (row.observation ?? row).tick === tick);
  return (frame.observation ?? frame).agents;
};

test("off: every follower of a queue behind a red head is at exact 0 with wait queue; pre-g27 keeps its wall stop", () => {
  for (const flag of ["off", "pre-g27"]) {
    const frames = run(createRestSnapScene({ behaviourLegacy: flag }));
    const agents = atTick(frames, 299);
    assert.equal(agents.length, 6, flag);
    for (const agent of agents) {
      assert.ok(Object.is(speedOf(agent), 0), `${flag} ${agent.id} speed ${speedOf(agent)}`);
      assert.equal(agent.wait_reason, agent.id === "v1" ? "signal" : "queue", `${flag} ${agent.id}`);
    }
  }
});

test("signal_queue differs from signal_head again in off, and the head-only mode applies one wait", () => {
  const waits = mode => run(createRestSnapScene({ mode, behaviourLegacy: "off" })).flatMap(frame => frame.events ?? [])
    .filter(event => event.type === "queue_start_wait").map(event => event.agent_id);
  const head = waits("signal_head"), queue = waits("signal_queue");
  assert.deepEqual(head, ["v1"]);
  assert.ok(queue.length > 1, `signal_queue waits ${JSON.stringify(queue)}`);
  assert.ok(queue.includes("v2"));
});

// Rule 1b-U (docs/amit-green-start-response.md:11): the start delay is drawn when a car stopped at red first can move safely at green. A follower the gap
// holds behind a leader at rest cannot, so it does not ask; signal_queue's delays chain: each follower asks after its leader has started.
test("off: signal_queue followers ask in a chain, each after its leader starts", () => {
  const frames = run(createRestSnapScene({ mode: "signal_queue", behaviourLegacy: "off" }));
  const events = frames.flatMap(frame => frame.events ?? []);
  const firstWait = new Map();
  for (const event of events) if (event.type === "queue_start_wait" && !firstWait.has(event.agent_id)) firstWait.set(event.agent_id, event.tick);
  const firstMove = id => frames.find(frame => (frame.observation ?? frame).tick > 300 &&
    ((frame.observation ?? frame).agents.find(agent => agent.id === id)?.velocity_mps ?? [0]).some(component => component !== 0));
  const ids = ["v1", "v2", "v3", "v4", "v5", "v6"];
  for (const id of ids) assert.ok(firstWait.has(id), `${id} asks`);
  for (let i = 1; i < ids.length; i++) {
    assert.ok(firstWait.get(ids[i]) > firstWait.get(ids[i - 1]), `${ids[i]} asks after ${ids[i - 1]}: ${JSON.stringify([...firstWait])}`);
    const leaderMoved = (firstMove(ids[i - 1]).observation ?? firstMove(ids[i - 1])).tick;
    assert.ok(firstWait.get(ids[i]) > leaderMoved, `${ids[i]} asks at ${firstWait.get(ids[i])}, its leader ${ids[i - 1]} first moves at ${leaderMoved}`);
  }
  // the head asks at the green; no follower asks at the green frame (they are held at rest by the gap)
  assert.ok(firstWait.get("v1") <= 302);
  assert.ok(ids.slice(1).every(id => firstWait.get(id) > 302));
});

test("off: all six cars of the queue depart after the green, in order, with and without a start response", () => {
  // The run is 1200 ticks (120 s), not the 600 of the other scenes: after the green at tick 300 the discharge wave of a leader-braking-v1
  // queue is slow (each follower's speed is bounded by its gap over the headway, so a gap that opens from a few centimetres grows with a
  // time constant of about the headway), and the last cars have 151 m to the end of the out lane. In the 600-tick run all six cars pass
  // the stop line in order but only four have left the lane when it ends.
  for (const mode of [undefined, "signal_head", "signal_queue"]) {
    const label = mode ?? "no start response";
    const frames = run(createRestSnapScene({ mode, behaviourLegacy: "off", duration: 1200 }));
    const events = frames.flatMap(frame => frame.events ?? []);
    const passes = events.filter(event => event.type === "signal_pass").map(event => event.agent_id);
    assert.deepEqual(passes, ["v1", "v2", "v3", "v4", "v5", "v6"], `${label} signal passes`);
    const last = frames.at(-1).observation;
    const remaining = last.agents.map(agent => [agent.id, agent.lane_id, Math.round(agent.s_m * 10) / 10, Math.round(speedOf(agent) * 100) / 100]);
    assert.equal(events.filter(event => event.type === "despawn").length, 6, `${label} despawns; still on the road: ${JSON.stringify(remaining)}`);
    for (const id of ["v1", "v2", "v3", "v4", "v5", "v6"]) {
      const movedAt = frames.find(frame => (frame.observation ?? frame).tick > 300 && ((frame.observation ?? frame).agents.find(agent => agent.id === id)?.velocity_mps ?? [0])
        .some(component => component !== 0));
      assert.ok(movedAt, `${label} ${id} leaves rest after the green`);
    }
  }
});

// Measurement, not an assertion (yet): the discharge of the six-car queue after the green at tick 300, for off and pre-g27, without a start
// response and with the two modes. Field saturation headways are about 2 s per vehicle (HCM order), so these lines say whether
// leader-braking-v1 discharges a queue slower than the field. `headways_s[0]` is green to the first pass, then pass to pass.
test("records the queue discharge (measurement only)", () => {
  const STEP_S = 100_100_100 / 1e9; // the scene's step
  const GREEN_TICK = 300;
  for (const flag of ["off", "pre-g27"]) for (const mode of [undefined, "signal_head", "signal_queue"]) {
    const frames = run(createRestSnapScene({ mode, behaviourLegacy: flag, duration: 1200 }));
    const events = frames.flatMap(frame => frame.events ?? []);
    const passes = events.filter(event => event.type === "signal_pass");
    const ticks = passes.map(event => event.tick);
    const despawns = events.filter(event => event.type === "despawn").map(event => [event.agent_id, event.tick]);
    const headways = ticks.map((tick, index) => Math.round((tick - (index === 0 ? GREEN_TICK : ticks[index - 1])) * STEP_S * 100) / 100);
    console.log(`# discharge ${JSON.stringify({ flag, mode: mode ?? "none", green_tick: GREEN_TICK, passes: passes.map(event => [event.agent_id, event.tick]),
      headways_s: headways, mean_follower_headway_s: Math.round((ticks.at(-1) - ticks[0]) / Math.max(1, ticks.length - 1) * STEP_S * 100) / 100, despawns })}`);
  }
});

test("pre-g27 keeps the wall-rule start waves: signal_queue still delays the followers", () => {
  const frames = run(createRestSnapScene({ mode: "signal_queue", behaviourLegacy: "pre-g27" }));
  assert.ok(frames.flatMap(frame => frame.events ?? []).filter(event => event.type === "queue_start_wait").length > 1);
});

const fixture = flag => `
import { createHash } from "node:crypto";
import { CorridorWorld } from ${JSON.stringify(new URL("./corridor-world.mjs", import.meta.url).href)};
import { createRestSnapScene } from ${JSON.stringify(new URL("./corridor-rest-snap-scene.mjs", import.meta.url).href)};
const world = new CorridorWorld();
const hash = createHash("sha256");
hash.update(JSON.stringify(world.reset(createRestSnapScene({ mode: "signal_queue", behaviourLegacy: ${JSON.stringify(flag)} }))));
let frame;
do { frame = world.step(); hash.update(JSON.stringify(frame)); } while (!frame.done);
console.log(JSON.stringify({ digest: hash.digest("hex") }));
`;
function digest(flag, useAddon) {
  const env = { ...process.env };
  if (useAddon) env.JUNCTION_NATIVE_CORE = addon; else delete env.JUNCTION_NATIVE_CORE;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", fixture(flag)], { env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout).digest;
}

test("JS == native on the whole queue world, off and pre-g27", { skip: !addon && "Set JUNCTION_NATIVE_CORE" }, () => {
  for (const flag of ["off", "pre-g27"]) assert.equal(digest(flag, true), digest(flag, false), flag);
});
