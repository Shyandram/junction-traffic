// closed_loop.crash_physics.bodies = "articulated-v1" (native/core/human_body.cpp, world/crash_bodies.cpp): whole bodies, grips and a
// falling motorcycle reach the stream. Absent, streams are unchanged (the T0 pins of corridor-native-sandbox-crash*.test.mjs hold that).
// Needs JUNCTION_CORE_CLI; the solver's own checks run from junction_human_body_test beside it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";
import { crashPhysicsBlock } from "./crash-physics-specs.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const binary = cli ? join(dirname(cli), "junction_human_body_test") : null;
const arrival = (id, lane, front, speed, desired = speed, type = "car") =>
  ({ id, type, start_lane_id: lane, end_lane_id: lane, entry_front_s_m: front, desired_mps: desired, entry_speed_mps: speed });
const script = (scene, duration, first, hold) => {
  scene.actions = Array.from({ length: duration }, (_, index) => ({ target_tick: index + 1, ...first(index),
    ...(index >= 1 && { accelerations: [{ agent_id: hold, acceleration_mps2: 0 }] }) }));
  return scene;
};
const pedestrianScene = (duration = 250) => script(twoLaneScenario({ length_m: 400, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration }),
  duration, index => index === 0 ? { arrivals: [arrival("striker", "main", 60, 12)],
    pedestrian_incident_arrivals: [{ id: "person", source_edge_id: "kerb", position_m: [100, 0, 0], yaw_rad: -Math.PI / 2 }] } : {}, "striker");
function motorcycleScene(speed, duration = 600) {
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  for (const lane of scene.map.lanes) lane.allowed_types = ["car", "motorcycle"];
  return script(scene, duration, index => index === 0 ? { arrivals: [arrival("moto", "main", 120, 2, 2, "motorcycle")] } :
    index === 1 ? { arrivals: [arrival("rear", "main", 60, speed)] } : {}, "rear");
}

async function run(t, scene, bodies = "articulated-v1") {
  const temp = await mkdtemp(join(tmpdir(), "junction-articulated-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "scene");
  const path = await writeCorridorPackage(scene, dir);
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.closed_loop.crash_physics = { ...crashPhysicsBlock(), ...(bodies && { bodies }) };
  await writeFile(path, JSON.stringify(manifest));
  const result = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 256 << 20 });
  const frames = result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
  if (process.env.JUNCTION_RECORD_BODIES) await record(result.stdout);
  return { result, frames, events: type => frames.flatMap(frame => frame.events.filter(e => e.type === type)) };
}
// JUNCTION_RECORD_BODIES=<file>: the scene line and the frames around a body's first rows, for studio/js/sources/core-bodies.test.mjs.
async function record(stdout) {
  const all = stdout.trim().split("\n"), first = all.findIndex(line => /"(riders|ragdolls)":\[/.test(line));
  if (first < 0) return;
  const path = process.env.JUNCTION_RECORD_BODIES, old = await readFile(path, "utf8").catch(() => "");
  if (old.includes('"riders":[') && old.includes('"ragdolls":[')) return;
  if (!old) await writeFile(path, [all[0], ...all.slice(first - 2, first + 4)].join("\n") + "\n");
  else if (!old.includes(all[first].includes('"riders":[') ? '"riders":[' : '"ragdolls":['))
    await writeFile(path, old + all.slice(first - 2, first + 4).join("\n") + "\n");
}
const agent = (frame, id) => frame.observation.agents.find(row => row.id === id);
function summary(label, t, { frames }, id) {
  const last = frames.at(-1).observation;
  t.diagnostic(`${label}: ${JSON.stringify({ agent: agent(frames.at(-1), id), rows: last.ragdolls ?? last.riders })?.slice(0, 500)}`);
}

test("articulated bodies: the solver's own checks", { skip: !binary || !existsSync(binary) }, () => {
  const out = spawnSync(binary, [], { encoding: "utf8" });
  assert.equal(out.status, 0, out.stdout);
});

test("articulated bodies: a struck pedestrian is fifteen joints that come to rest on the road", { skip: !cli }, async t => {
  const { result, frames, events } = await run(t, pedestrianScene());
  assert.equal(result.status, 0, result.stderr);
  const contact = events("contact").find(e => e.agent_ids.includes("person"));
  assert(contact && contact.normal_impulse_ns > 0 && contact.closing_speed_mps > 5, JSON.stringify(contact));
  const rows = frames.filter(frame => frame.observation.ragdolls?.length);
  assert(rows.length > 5);
  const last = rows.at(-1).observation.ragdolls[0];
  assert.equal(last.id, "person");
  assert.equal(last.joints.length, 15);
  assert.equal(last.points_m, undefined);
  assert.equal(last.physics_state, "settled");
  assert(last.joints.every(s => s.length === 7 && s[2] > 0 && s[2] < 0.6), JSON.stringify(last.joints.map(s => s[2])));
  const person = agent(frames.at(-1), "person");
  assert.equal(person.physics_state, "settled");
  assert(person.position_m[0] > 101, `the body was carried forward (x ${person.position_m[0]})`);
  assert(agent(frames.at(-1), "striker"), "the car is still there");
  t.diagnostic(`contact ${JSON.stringify(contact)}; rest x ${person.position_m[0]}; row bytes ${JSON.stringify(last).length}`);
});

test("articulated bodies: a rear-ended motorcycle falls and its rider leaves it by contact dynamics", { skip: !cli }, async t => {
  const outcome = await run(t, motorcycleScene(15));
  const { result, frames, events } = outcome;
  assert.equal(result.status, 0, result.stderr);
  const contact = events("contact").find(e => e.agent_ids.includes("moto"));
  assert(contact, "the car must hit the motorcycle");
  assert(frames.filter(f => f.observation.tick <= contact.tick).every(f => !f.observation.riders?.length), "no rider row before the strike");
  const rows = frames.filter(f => f.observation.riders?.length);
  assert(rows.length > 5, "the thrown rider is streamed");
  assert.equal(rows[0].observation.riders[0].joints.length, 15);
  assert.equal(rows[0].observation.riders[0].ground_z_m, 0, "the display needs the road under the rider");
  const rider = rows.at(-1).observation.riders[0];
  const settledAt = rows.find(f => f.observation.riders[0].phase === "rest").observation.tick;
  assert(settledAt - contact.tick < 150, `the rider settles within 15 s (${(settledAt - contact.tick) / 10} s)`);
  assert(rows.every(f => f.observation.riders[0].joints.every(j => j[2] < 3)), "nothing is flung");
  t.diagnostic(JSON.stringify({ outcome: events("rider_outcome").map(e => [e.tick, e.outcome]), contact: contact.tick, settledAt, bike: agent(frames.at(-1), "moto").position_m, rider: rider.position_m }));
  assert.equal(rider.source_vehicle_id, "moto");
  assert.equal(rider.phase, "rest");
  assert(rider.joints.every(s => s[2] > 0), "no segment below the road");
  const bike = agent(frames.at(-1), "moto");
  assert(Math.abs(bike.roll_rad) > 1 || Math.abs(bike.pitch_rad) > 1, `the motorcycle lies down (roll ${bike.roll_rad}, pitch ${bike.pitch_rad})`);
  assert.equal(bike.physics_state, "settled");
  assert.equal(events("rider_outcome").length, 1, JSON.stringify(events("rider_outcome")));
  const again = await run(t, motorcycleScene(15));
  assert.equal(again.result.stdout, result.stdout, "deterministic");
});

// What a slow tap does follows from the contact; recorded, not asserted beyond being finite and on the road.
test("articulated bodies: a slow tap on a stopped motorcycle", { skip: !cli }, async t => {
  for (const speed of [1.5, 3]) {
    const scene = motorcycleScene(speed, 500);
    scene.actions[0].arrivals = [arrival("moto", "main", 120, 0.1, 0.1, "motorcycle")];
    scene.actions[1].arrivals = [arrival("rear", "main", 108, speed)];
    const { result, frames, events } = await run(t, scene);
    assert.equal(result.status, 0, result.stderr);
    const bike = agent(frames.at(-1), "moto");
    assert(bike.position_m.every(Number.isFinite) && Math.abs(bike.position_m[2]) < 0.5);
    const rider = frames.at(-1).observation.riders?.[0];
    t.diagnostic(`tap at ${speed} m/s: contact ${events("contact").length}, outcome ${JSON.stringify(events("rider_outcome").map(e => e.outcome))}, roll ${bike.roll_rad}, x ${bike.position_m[0]}, ${bike.physics_state}, rider ${rider?.phase}`);
  }
});

// Review scenes: a contact the grips can carry leaves the rider on the motorcycle; a sliding motorcycle that hits a person says so.
test("articulated bodies: a gentle rear contact does not unseat the rider", { skip: !cli }, async t => {
  for (const [speed, faster, gap] of [[8, 9, 15], [3, 3.6, 8]]) {
    const scene = motorcycleScene(faster, 300);
    scene.actions[0].arrivals = [arrival("moto", "main", 60 + gap, speed, speed, "motorcycle")];
    scene.actions[1].arrivals = [arrival("rear", "main", 60, faster)];
    const { result, frames, events } = await run(t, scene);
    assert.equal(result.status, 0, result.stderr);
    assert(events("contact").some(e => e.agent_ids.includes("moto")), "the car reaches the motorcycle");
    assert.deepEqual(events("rider_outcome").map(e => e.outcome), ["stayed"], `at ${speed} m/s`);
    assert(frames.every(f => !f.observation.riders?.length && !agent(f, "moto")?.roll_rad), `upright with its rider at ${speed} m/s`);
  }
});

test("articulated bodies: a person hit by a sliding motorcycle is a contact", { skip: !cli }, async t => {
  const scene = motorcycleScene(15, 300);
  scene.actions[0] = { ...scene.actions[0], pedestrian_incident_arrivals: [{ id: "p1", source_edge_id: "kerb", position_m: [140, 0, 0], yaw_rad: -Math.PI / 2 }] };
  const { result, events } = await run(t, scene);
  assert.equal(result.status, 0, result.stderr);
  const pairs = events("contact").map(e => [...e.agent_ids, e.closing_speed_mps.toFixed(2)]);
  t.diagnostic(JSON.stringify(pairs));
  assert(events("contact").some(e => e.agent_ids.includes("moto") && e.agent_ids.includes("p1")), JSON.stringify(pairs));
});

test("articulated bodies: an unknown value is rejected at load", { skip: !cli }, async t => {
  const { result } = await run(t, pedestrianScene(4), "capsules");
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /crash_physics.*bodies/);
});
