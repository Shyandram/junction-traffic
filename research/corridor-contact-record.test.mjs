// A crash that stops a vehicle leaves a record: every vehicle_disabled by an impact has a contact event naming it and the other party.
// Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { crashPhysicsBlock } from "./crash-physics-specs.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";

const skip = !process.env.JUNCTION_CORE_CLI;

// Every event of the run of a scripted scene, with its tick.
async function eventsFor(t, made, crash = false) {
  const temp = await mkdtemp(join(tmpdir(), "junction-contact-record-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "scene");
  const path = await writeCorridorPackage(made, dir);
  if (crash) {  // the post-crash physics that imported places carry
    const manifest = JSON.parse(await readFile(path, "utf8"));
    manifest.closed_loop.crash_physics = { ...crashPhysicsBlock(), bodies: "articulated-v1" };
    await writeFile(path, JSON.stringify(manifest));
  }
  const child = spawnSync(process.env.JUNCTION_CORE_CLI, [dir, ...(made.actions ? ["--actions", join(dir, "actions.jsonl")] : [])], { encoding: "utf8", maxBuffer: 512 << 20 });
  assert.equal(child.status, 0, child.stderr);
  return child.stdout.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.type === "frame")
    .flatMap(row => row.events.map(event => ({ ...event, tick: row.observation.tick })));
}

// One lane: `lead` crawls at 1 m/s and `rear` runs into it `closing` m/s faster, without braking (scripted acceleration 0).
async function rearEnd(t, closing, crash) {
  const made = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 3000 });
  const arrival = (id, front, speed) => ({ id, type: "car", start_lane_id: "main", end_lane_id: "main", entry_front_s_m: front, desired_mps: speed, entry_speed_mps: speed });
  made.actions = Array.from({ length: 3000 }, (_, index) => ({ target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("lead", 90, 1)] }), ...(index === 1 && { arrivals: [arrival("rear", 60, 1 + closing)] }),
    ...(index >= 2 && { accelerations: [{ agent_id: "rear", acceleration_mps2: 0 }] }) }));
  return eventsFor(t, made, crash);
}

// The vehicles stopped by an impact that no contact event names together with another party.
export function unrecorded(events) {
  const faulted = new Set(events.filter(event => event.type === "vehicle_fault").map(event => event.agent_id));
  const met = new Set(events.filter(event => event.type === "contact" && new Set(event.agent_ids).size === 2).flatMap(event => event.agent_ids));
  return [...new Set(events.filter(event => event.type === "vehicle_disabled").map(event => event.agent_id))].filter(id => !faulted.has(id) && !met.has(id));
}

for (const crash of [false, true]) {
  const under = crash ? " under the crash physics" : "";
  test(`a car run into from behind at 3 m/s${under}: a contact names both`, { skip }, async t => {
    const events = await rearEnd(t, 3, crash);
    assert.ok(events.some(event => event.type === "vehicle_disabled" || event.type === "contact"), "they meet");
    assert.ok(events.some(event => event.type === "contact" && event.agent_ids.toSorted().join() === "lead,rear"));
    assert.deepEqual(unrecorded(events), []);
  });

  // Put side by side at rest on lanes 1.4 m apart they overlap with no closing speed: under the 0.25 m/s at which the impulse step
  // records a contact, so the record has to come from the meeting itself.
  test(`two cars that meet with no closing speed${under} are stopped and one contact names both`, { skip }, async t => {
    const made = twoLaneScenario({ length_m: 300, lane_width_m: 1.4, step_ns: 100_000_000, duration_ticks: 200 });
    const at = (id, lane) => ({ id, type: "car", start_lane_id: lane, end_lane_id: lane, entry_front_s_m: 40, desired_mps: 5, entry_speed_mps: 0 });
    made.actions = Array.from({ length: 200 }, (_, index) => ({ target_tick: index + 1, ...(index === 0 && { arrivals: [at("left", "adjacent"), at("right", "main")] }) }));
    const events = await eventsFor(t, made, crash);
    assert.ok(events.some(event => event.type === "vehicle_disabled"), "they are stopped");
    assert.ok(events.some(event => event.type === "contact" && event.agent_ids.toSorted().join() === "left,right"), [...new Set(events.map(event => event.type))].join(" "));
    assert.deepEqual(unrecorded(events), []);
  });
}

// Two lanes side by side with no conflict between them, `apart` metres from centre to centre, the second beginning 40 m along: a car comes
// at 9 m/s on the first, and a car is asked for at rest at the start of the second, just ahead of it.
async function besidePassing(t, apart) {
  const made = twoLaneScenario({ length_m: 300, lane_width_m: apart, step_ns: 100_000_000, duration_ticks: 400 });
  made.map.lanes[1].centerline_m[0][0] = 40;
  // Arrivals of the package, as an imported place has them: the newcomer names no place and appears at its lane's start.
  delete made.manifest.closed_loop.boundary_exchange;
  made.arrivals = [{ id: "passing", tick: 1, type: "car", start_lane_id: "main", end_lane_id: "main", desired_mps: 9, entry_front_s_m: 10, entry_speed_mps: 9 },
    { id: "new", tick: 31, type: "car", start_lane_id: "adjacent", end_lane_id: "adjacent", desired_mps: 5 }];
  return eventsFor(t, made);
}

test("a car is not put at rest where a passing car cannot stop before it: it waits outside and then enters", { skip }, async t => {
  const events = await besidePassing(t, 1.4);
  assert.deepEqual(events.filter(event => event.type === "vehicle_disabled" || event.type === "contact"), []);
  const spawn = events.find(event => event.type === "spawn" && event.agent_id === "new");
  assert.ok(spawn.tick > spawn.request_tick + 1, `waited: ${spawn.request_tick} to ${spawn.tick}`);
});

test("a car beside a passing car's path, out of its reach, enters when asked", { skip }, async t => {
  const spawn = (await besidePassing(t, 3.5)).find(event => event.type === "spawn" && event.agent_id === "new");
  assert.ok(spawn.tick <= spawn.request_tick + 1, `${spawn.request_tick} to ${spawn.tick}`);
});
