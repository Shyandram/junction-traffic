// v10 T2 (docs/superpowers/specs/2026-12-10-motorcycle-lateral-default-design.md sections 3.3, 5): the behaviour of the motorcycle lateral default.
//   native checks  D1 leader classes, D3 return guard, D4 open end, D5 ease: `junction_moto_lateral_test --behaviour` (JUNCTION_MOTO_LATERAL_TEST)
//   scenes         S1 red-light queue, S2 straight flow, D8 both seams, D6 scripted lateral exclusion, the off switch: JUNCTION_CORE_CLI
// Synthetic packages only (research/v10/moto-scenes.mjs). The 40-minute run is in research/v10/moto-long-run.mjs, not here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";

import { capabilityFor, GATE_TOLERANCE } from "../v09/g21-observer.mjs";
import { flowStraight, nonzeroOffsets, redQueue, runScene, scriptedLateral, seamBothSides, unfinished } from "./moto-scenes.mjs";

const candidates = [process.env.JUNCTION_MOTO_LATERAL_TEST, process.env.JUNCTION_CORE_CLI && join(dirname(process.env.JUNCTION_CORE_CLI), "junction_moto_lateral_test")].filter(Boolean);
const exe = candidates.find(path => existsSync(path));
const skipNative = exe ? false : "JUNCTION_MOTO_LATERAL_TEST (the junction_moto_lateral_test of this worktree's build) is needed";
const skipCore = process.env.JUNCTION_CORE_CLI && existsSync(process.env.JUNCTION_CORE_CLI) ? false : "JUNCTION_CORE_CLI is needed";

// --- native checks -----------------------------------------------------------------------------------------------------------------------

let native;
const checks = () => {
  if (!native) {
    const result = spawnSync(exe, ["--behaviour"], { encoding: "utf8" });
    native = JSON.parse(result.stdout.trim().split("\n").pop());
  }
  return native;
};
const NATIVE = ["d1_leader_codes_and_masks", "d4_open_end_keeps_offset_to_the_line", "d3_return_blocked", "d5_ease_zone"];
for (const name of NATIVE) {
  test(`native: ${name}`, { skip: skipNative }, () => {
    assert.ok(checks().checks[name], `the native test reports ${name}`);
    assert.ok(checks().checks[name].ok, checks().checks[name].detail);
  });
}
test("native: exactly the named behaviour checks ran", { skip: skipNative }, () => {
  assert.deepEqual(Object.keys(checks().checks), NATIVE);
  assert.ok(checks().ok);
});

// --- scenes ------------------------------------------------------------------------------------------------------------------------------

const frameAgents = (frame, predicate = () => true) => frame.observation.agents.filter(agent => agent.type !== "pedestrian" && predicate(agent));
// Along the heading: research/v09/g21-observer.mjs speedOf is the planar |v|, which counts the 0.8 m/s lateral move of a rider as speed and reads the end of that
// move as a deceleration of 8 m/s2 (reported to the controller); the capability gate is about the longitudinal brake, so the heading component is used here.
const speedOf = agent => { const [vx, vy] = agent.velocity_mps ?? [0, 0]; return vx * Math.cos(agent.yaw_rad ?? 0) + vy * Math.sin(agent.yaw_rad ?? 0); };

/** The G21 hard gate: no vehicle brakes harder than its class capability in any tick (research/v09/g21-observer.mjs T17-4). */
function brakingViolations(result) {
  const capability = capabilityFor();
  const previous = new Map();
  const bad = [];
  for (const frame of result.frames) {
    const next = new Map();
    for (const agent of frameAgents(frame)) {
      next.set(agent.id, speedOf(agent));
      if (previous.has(agent.id)) {
        const decel = (previous.get(agent.id) - speedOf(agent)) / 0.1;
        if (decel > capability(agent.type) + GATE_TOLERANCE) bad.push({ id: agent.id, tick: frame.observation.tick, decel });
      }
    }
    previous.clear();
    for (const [id, speed] of next) previous.set(id, speed);
  }
  return bad;
}

const hazards = counts => ({ contact: counts.contact ?? 0, queue_overrun: counts.queue_overrun ?? 0, stalled: counts.stalled_vehicle_overrun ?? 0 });

test("S1 red-light queue: motorcycles end beside and ahead of the cars, with room, and everyone gets through", { skip: skipCore }, () => {
  const scene = redQueue();
  const result = runScene(scene);
  const { red, length } = scene;
  // (i) at the end of red: a motorcycle whose front is level with or beyond the head car of its lane, and a pair that overlaps lengthwise with the clearance kept
  const frame = result.frames.find(row => row.observation.tick === red - 1);
  const agents = frameAgents(frame);
  const cars = agents.filter(agent => agent.type === "car");
  const motos = agents.filter(agent => agent.type === "motorcycle" && agent.lane_id !== undefined);
  assert.ok(motos.length >= 4, `motorcycles are in the queue (${motos.length})`);
  const front = agent => agent.s_m + agent.length_m / 2;
  const headFront = id => Math.max(...cars.filter(car => car.lane_id === id).map(front));
  const ahead = motos.filter(moto => moto.lane_id in { a: 1, b: 1 } && front(moto) >= headFront(moto.lane_id) - 1e-6);
  assert.ok(ahead.length >= 1, `a motorcycle is level with or ahead of the head car (${motos.map(m => `${m.id}:${m.lane_id}:${front(m).toFixed(1)}`)}, head a ${headFront("a").toFixed(1)}, b ${headFront("b").toFixed(1)}, line ${length})`);
  let pairs = 0;
  for (const moto of motos) {
    for (const car of cars) {
      const overlap = Math.min(moto.position_m[0] + 0.9, car.position_m[0] + car.length_m / 2) - Math.max(moto.position_m[0] - 0.9, car.position_m[0] - car.length_m / 2);
      if (overlap <= 0) continue;
      const lateral = Math.abs(moto.position_m[1] - car.position_m[1]) - 0.35 - car.width_m / 2;
      assert.ok(lateral >= 0.15 - 1e-6, `${moto.id} beside ${car.id} keeps 0.15 m (got ${lateral.toFixed(3)})`);
      pairs += 1;
    }
  }
  assert.ok(pairs >= 1, "at least one motorcycle stands beside a car");
  // (ii) after green all trips finish; (iii) no vehicle-to-vehicle contact and no overrun; (iv) G21
  assert.deepEqual(unfinished(result), [], "every trip completes");
  assert.deepEqual(hazards(result.counts), { contact: 0, queue_overrun: 0, stalled: 0 }, JSON.stringify(result.counts));
  assert.deepEqual(brakingViolations(result), [], "no braking beyond the class capability");
  assert.ok((result.counts.filter_start ?? 0) + (result.counts.seam_filter_start ?? 0) > 0, "filtering events happen");
});

test("S2 straight flow: seam filtering happens, no new contact, every trip completes", { skip: skipCore }, () => {
  const scene = flowStraight();
  const on = runScene(scene);
  const off = runScene(scene, { off: true });
  assert.ok((on.counts.seam_filter_start ?? 0) > 0, `seam filtering on the 3.5 m lanes: ${JSON.stringify(on.counts)}`);
  assert.equal(off.counts.filter_start ?? 0, 0, "off has no filtering");
  assert.equal(off.counts.seam_filter_start ?? 0, 0);
  assert.ok((on.counts.contact ?? 0) <= (off.counts.contact ?? 0), `contacts ${on.counts.contact ?? 0} (default) against ${off.counts.contact ?? 0} (off)`);
  assert.ok((on.counts.queue_overrun ?? 0) <= (off.counts.queue_overrun ?? 0));
  assert.deepEqual(unfinished(on), [], "every trip completes");
  assert.deepEqual(brakingViolations(on), []);
});

test("D8: with the right seam taken the next rider uses the left seam of the middle lane", { skip: skipCore }, () => {
  const result = runScene(seamBothSides());
  const seen = nonzeroOffsets(result).filter(row => row.type === "motorcycle");
  const first = seen.filter(row => row.id === "moto-1").map(row => row.offset);
  const second = seen.filter(row => row.id === "moto-2").map(row => row.offset);
  assert.ok(first.length > 0 && Math.min(...first) <= -WIDTH_HALF + 1e-6, "the first rider takes the right seam (negative offset)");
  assert.ok(second.length > 0 && Math.max(...second) >= WIDTH_HALF - 1e-6, `the second rider takes the left seam (positive offset): ${JSON.stringify(second.slice(0, 3))}`);
  assert.deepEqual(unfinished(result), []);
  assert.equal(result.counts.contact ?? 0, 0);
});
const WIDTH_HALF = 1.75;

test("off switch: no derived zone, no filtering event, in the same scenes", { skip: skipCore }, () => {
  const result = runScene(redQueue(), { off: true });
  const types = Object.keys(result.counts).filter(type => /filter|seam/.test(type));
  assert.deepEqual(types, [], "no filtering events when off");
});

test("D6: a motorcycle under a scripted lateral target does not start filtering", { skip: skipCore }, () => {
  // closed_loop.interaction.lateral and a lateral_targets row give the rider a G26 lateral state; the zone logic stays out of its way.
  const own = scene => runScene(scene).events.filter(event => event.agent_id === "rider" && /filter/.test(event.type));
  assert.deepEqual(own(scriptedLateral()), [], "the scripted rider starts no filtering");
});
