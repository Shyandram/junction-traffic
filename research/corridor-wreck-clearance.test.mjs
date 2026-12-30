// closed_loop.wreck_clearance (user 2026-12-24): what nobody drives away is taken off the road by recovery after a time drawn for the
// accident's class. Sources and the values imported places use: research/wreck-clearance.mjs. Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { crashPhysicsBlock } from "./crash-physics-specs.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = !cli;

// sigma 0: every draw is the median, so the tick is known
const block = ({ sigma = 0, seed = 1, none = 30, injury = 50, person = 60, heavy = 20 } = {}) => ({ version: "v1", seed,
  provenance: "test", heavy_add_s: heavy, by_class: { no_injury: { median_s: none, sigma }, injury: { median_s: injury, sigma },
    person_down: { median_s: person, sigma } } });

const arrival = (id, front, speed, type = "car") =>
  ({ id, type, start_lane_id: "main", end_lane_id: "main", entry_front_s_m: front, desired_mps: speed, entry_speed_mps: speed });

// One lane: `lead` crawls, `rear` runs into it without braking. `tail` is ordinary traffic behind them.
function scene({ duration = 2500, lead = "car", rear = "car", leadMps = 1, rearMps = 3 } = {}) {
  const made = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  for (const lane of made.map.lanes) lane.allowed_types = ["car", "motorcycle", "bicycle", "bus"];
  made.actions = Array.from({ length: duration }, (_, index) => {
    const arrivals = [], accelerations = [];
    if (index === 0) arrivals.push(arrival("lead", 90, leadMps, lead));
    if (index === 1) arrivals.push(arrival("rear", 60, rearMps, rear));
    if (index === 200) arrivals.push(arrival("tail", 20, 8));
    if (index >= 2) accelerations.push({ agent_id: "rear", acceleration_mps2: 0 });
    return { target_tick: index + 1, ...(arrivals.length && { arrivals }), ...(accelerations.length && { accelerations }) };
  });
  return made;
}

async function run(t, made, { wreck = block(), minor, crash, extra } = {}) {
  const temp = await mkdtemp(join(tmpdir(), "junction-wreck-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "scene"), path = await writeCorridorPackage(made, dir);
  const manifest = JSON.parse(await readFile(path, "utf8"));
  if (wreck !== "absent") manifest.closed_loop.wreck_clearance = wreck;
  if (minor) manifest.closed_loop.minor_contact_clearance = { after_ticks: minor };
  if (crash) manifest.closed_loop.crash_physics = { ...crashPhysicsBlock(), bodies: "articulated-v1" };
  Object.assign(manifest.closed_loop, extra);
  await writeFile(path, JSON.stringify(manifest));
  const child = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 512 << 20 });
  const frames = child.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
  return { child, frames };
}

const events = (frames, type) => frames.flatMap(frame => frame.events.filter(event => event.type === type)
  .map(event => ({ ...event, tick: frame.observation.tick })));
const firstStop = frames => frames.find(frame => frame.observation.agents.some(row => ["lead", "rear"].includes(row.id) &&
  row.wait_reason === "waiting_for_recovery"))?.observation.tick;
const onRoad = frames => frames.at(-1).observation.agents.map(row => row.id).sort();
const removed = frames => events(frames, "vehicle_cleared").map(row => [row.agent_id, row.reason, row.recovery_class]).sort();

// Both leave together, `seconds` after the first of them came to rest, and the follower then drives through the spot.
async function cleared(t, made, options, cls, seconds) {
  const { child, frames } = await run(t, made, options);
  assert.equal(child.status, 0, child.stderr);
  assert(events(frames, "contact").length > 0, "the scene must produce a contact");
  assert.deepEqual(removed(frames), [["lead", "removed_by_recovery", cls], ["rear", "removed_by_recovery", cls]]);
  const from = firstStop(frames);
  for (const row of events(frames, "vehicle_cleared")) {
    assert(row.tick >= from + seconds * 10 - 1 && row.tick <= from + seconds * 10 + 50, `${row.agent_id}: ${row.tick} after rest at ${from}`);
  }
  const last = Math.max(...events(frames, "vehicle_cleared").map(row => row.tick));
  assert.equal(events(frames, "contact").filter(row => row.tick >= last).length, 0, "nothing unseen is left to hit");
  for (const frame of frames.filter(row => row.observation.tick >= last)) {
    assert(frame.observation.agents.every(row => row.id !== "lead" && row.id !== "rear"));
    assert.equal((frame.observation.riders ?? []).length + (frame.observation.ragdolls ?? []).length, 0);
  }
  const gone = events(frames, "despawn");
  assert.deepEqual(gone.filter(row => row.agent_id !== "tail").map(row => row.reason), ["removed_by_recovery", "removed_by_recovery"]);
  assert.equal(gone.find(row => row.agent_id === "tail")?.reason, "route_completed", "the follower drives through");
  return frames;
}

test("light contact, no 300 s rule: no-injury time", { skip }, async t => { await cleared(t, scene(), {}, "no_injury", 30); });

test("a contact above the minor class: injury time", { skip }, async t => { await cleared(t, scene({ rearMps: 14 }), { minor: 100 }, "injury", 50); });

test("a bus in it: the heavy addition", { skip }, async t => {
  await cleared(t, scene({ lead: "bus" }), {}, "no_injury", 30 + 20);
});

test("a struck motorcycle: rider and machine are taken away and nothing unseen stays", { skip }, async t => {
  const { frames } = await run(t, scene({ lead: "motorcycle", rearMps: 14 }), { crash: true, minor: 100 });
  assert(frames.some(frame => (frame.observation.riders ?? []).length), "the rider comes off");
  await cleared(t, scene({ lead: "motorcycle", rearMps: 14 }), { crash: true, minor: 100 }, "person_down", 60);
});

test("the 300 s rule keeps its place: drivable cars move themselves, at its time and with its reason", { skip }, async t => {
  const { child, frames } = await run(t, scene(), { minor: 100, wreck: block({ none: 30 }) });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(removed(frames), [["lead", "minor_contact_cleared", undefined], ["rear", "minor_contact_cleared", undefined]]);
  assert.equal(firstStop(frames), undefined, "they do not wait for recovery");
});

test("without the setting the wrecks stay, and null is absent byte for byte", { skip }, async t => {
  const absent = await run(t, scene(), { wreck: "absent" }), none = await run(t, scene(), { wreck: null });
  assert.equal(absent.child.status, 0, absent.child.stderr);
  assert.deepEqual(onRoad(absent.frames), ["lead", "rear", "tail"]);
  assert.deepEqual(none.frames, absent.frames); // the scene record echoes the manifest, null and all
});

test("the time is drawn from the seed: same seed same stream, another seed another time", { skip }, async t => {
  const spread = seed => ({ wreck: block({ sigma: 1, none: 40, seed }) });
  const [a, b, c] = [await run(t, scene(), spread(1)), await run(t, scene(), spread(1)), await run(t, scene(), spread(2))];
  assert.equal(a.child.stdout, b.child.stdout);
  assert.notDeepEqual(events(a.frames, "vehicle_cleared").map(row => row.tick), events(c.frames, "vehicle_cleared").map(row => row.tick));
});

test("bad values and record_only are refused", { skip }, async t => {
  for (const wreck of [{ ...block(), version: "v2" }, { ...block(), more: 1 }, { ...block(), by_class: {} }, block({ none: 0 }), block({ sigma: -1 })]) {
    const { child } = await run(t, scene(), { wreck });
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /wreck_clearance/);
  }
  const both = await run(t, scene(), { extra: { contact_consequences: "record_only" } });
  assert.match(both.child.stderr, /contact_consequences.*wreck_clearance/);
});
