// Riders and struck pedestrians reach a replay through attachBodies (core-frame-adapter.js). The frames are recorded from the real
// CLI (core-bodies.fixture.jsonl: a few frames of the rear-ended motorcycle and of the struck pedestrian of
// research/corridor-articulated-bodies.test.mjs).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { BODY_JOINTS, adaptCoreFrame } from "./core-frame-adapter.js";
import { ReplaySource } from "./replay.js";

const lines = readFileSync(new URL("./core-bodies.fixture.jsonl", import.meta.url), "utf8").trim().split("\n");
const load = () => {
  const source = new ReplaySource("bodies");
  for (const line of lines) source.ingest(line);
  source.time = source.frames[0].time;
  source.status = "paused";
  return source;
};
const at = (source, time) => { source.seek(time); return source.sample().observation.agents; };
const find = (agents, id) => agents.find(agent => agent.id === id);

test("a replay shows the thrown rider as its own jointed body and the motorcycle without one, in both seek directions", () => {
  const source = load();
  const first = source.frames.findIndex((_, i) => source.frame(i).riders?.length);
  assert(first > 0, "the fixture has a frame before the separation");
  const before = source.frames[first - 1].time, after = source.frames[first].time;
  for (const time of [after, before, after]) {
    const agents = at(source, time);
    const rider = find(agents, "moto-rider"), bike = find(agents, "moto");
    if (time === before) {
      assert.equal(rider, undefined);
      assert(!bike.rider_separated);
    } else {
      assert.deepEqual(rider.joints.map(joint => joint.name), [...BODY_JOINTS]);
      assert.equal(rider.source_vehicle_id, "moto");
      assert.equal(bike.rider_separated, true);
      assert(Math.abs(bike.roll_rad) >= 0);
    }
  }
  // Between two frames: whenever the rider agent is there, the bike is named as its source, so it is drawn once.
  const between = at(source, (before + after) / 2);
  const riders = between.filter(agent => agent.source_vehicle_id === "moto");
  assert(riders.length <= 1);
  const later = source.frames[first + 1].time;
  const mid = find(at(source, (after + later) / 2), "moto-rider");
  const a = find(at(source, after), "moto-rider").joints[0].position_m[0], b = find(at(source, later), "moto-rider").joints[0].position_m[0];
  assert(Math.abs(mid.joints[0].position_m[0] - (a + b) / 2) < 1e-6, "joints move between frames");
  assert(mid.joints.every(joint => Math.abs(Math.hypot(...joint.quaternion) - 1) < 1e-6));
});

test("a struck pedestrian carries named joints, and the live path gives the same ones", () => {
  const source = load();
  const index = source.frames.findIndex((_, i) => source.frame(i).ragdolls?.length);
  assert(index >= 0);
  const person = find(source.frame(index).agents, "person");
  assert.equal(person.joints.length, 15);
  const raw = JSON.parse(lines.filter(line => line.includes('"type":"frame"'))[index]).observation;
  assert.deepEqual(find(adaptCoreFrame(raw, { ragdolls: raw.ragdolls }), "person").joints, person.joints);
});

// Joints of a body in the BODY_JOINTS order: flat on the road with the head towards +y, or standing.
const rows = lying => [1.0, 1.15, 1.6, 1.55, 1.25, 1.55, 1.25, 0.95, 0.52, 0.08, 0.95, 0.52, 0.08, 0.98, 0.98].map(up =>
  lying ? [10, 20 + up, 0.1, Math.SQRT1_2, -Math.SQRT1_2, 0, 0] : [10, 20, up, 1, 0, 0, 0]);
test("a body lying at rest is bounded as lying, head end forward, for riders and struck pedestrians alike", () => {
  const observation = { tick: 1, time_ns: 1e8, agents: [{ id: "person", type: "pedestrian", position_m: [10, 21, 0], yaw_rad: 0 }] };
  const agents = adaptCoreFrame(observation, {
    riders: [{ id: "moto-rider", type: "pedestrian", source_vehicle_id: "moto", phase: "rest", position_m: [10, 21, 0.12], yaw_rad: 0, joints: rows(true) }],
    ragdolls: [{ id: "person", joints: rows(true) }] });
  for (const id of ["moto-rider", "person"]) {
    const body = find(agents, id), { min, max } = body.body_bounds_m ?? assert.fail(`${id} has no lying bounds`);
    assert(Math.abs(body.yaw_rad - Math.PI / 2) < 1e-6, "forward is feet to head");
    assert(max[2] - min[2] < 0.6 && max[0] - min[0] > 1.5 && max[1] - min[1] < 0.8, JSON.stringify(body.body_bounds_m));
    // Feet at 20.08 and crown near 21.84 in the world, along +y from the agent's own position.
    assert(Math.abs(body.position_m[1] + min[0] - 19.98) < 0.1 && body.position_m[1] + max[0] > 21.8, JSON.stringify(body.body_bounds_m));
  }
  const up = adaptCoreFrame(observation, { ragdolls: [{ id: "person", joints: rows(false) }] });
  assert.equal(find(up, "person").body_bounds_m, undefined);
});

test("the lying bounds come through a replay, between two frames as on them", () => {
  const source = new ReplaySource("lying");
  const frame = JSON.parse(lines.find(line => line.includes('"ragdolls":[')));
  const person = { ...frame.observation.agents.find(agent => agent.id === "person"), position_m: [10, 21, 0] };
  source.ingest(lines[0]);
  for (const step of [0, 1]) {
    source.ingest(JSON.stringify({ ...frame, observation: { ...frame.observation, tick: frame.observation.tick + step,
      time_ns: frame.observation.time_ns + step * 1e8, agents: [person], ragdolls: [{ id: "person", joints: rows(true) }] } }));
  }
  source.time = source.frames[0].time;
  source.status = "paused";
  const [a, b] = source.frames.map(f => f.time);
  for (const time of [a, (a + b) / 2, b, a]) {
    const body = find(at(source, time), "person");
    assert(body.body_bounds_m && body.body_bounds_m.max[2] - body.body_bounds_m.min[2] < 0.6, `lying at ${time}`);
    assert(Math.abs(body.yaw_rad - Math.PI / 2) < 1e-6, `head end at ${time}`);
  }
});
