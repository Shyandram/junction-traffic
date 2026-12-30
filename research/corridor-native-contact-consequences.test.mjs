// closed_loop.contact_consequences = "record_only" (user 2026-12-23, docs/RULES.md section 7): a crash-free field sample must not get
// wrecks from the simulator's own contacts. The contact is recorded once per encounter and nothing else happens. Needs JUNCTION_CORE_CLI.
// The scenes force a contact with scripted acceleration levels, then release the follower to the ordinary rules.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { crashPhysicsBlock } from "./crash-physics-specs.mjs";
import { createRedPedestrianScenario } from "./corridor-red-pedestrian-demo.mjs";
import { baselinePackages } from "./v07/baseline-packages.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const SWITCH = "record_only";

const arrival = (id, lane, front, speed, desired = Math.max(speed, 1), type = "car") =>
  ({ id, type, start_lane_id: lane, end_lane_id: lane, entry_front_s_m: front, desired_mps: desired, entry_speed_mps: speed });

async function runScene(t, scene, mode, edit) {
  const temp = await mkdtemp(join(tmpdir(), "contact-consequences-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "scene");
  const path = await writeCorridorPackage(scene, dir);
  const manifest = JSON.parse(await readFile(path, "utf8"));
  if (mode !== undefined) manifest.closed_loop.contact_consequences = mode;
  edit?.(manifest);
  await writeFile(path, JSON.stringify(manifest));
  const run = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 1 << 28 });
  const rows = (run.stdout ?? "").split("\n").filter(Boolean).map(line => JSON.parse(line));
  const frames = rows.filter(row => row.type === "frame");
  return { run, frames, events: frames.flatMap(f => f.events.map(e => ({ tick: f.observation.tick, ...e }))) };
}

const of = (events, type) => events.filter(e => e.type === type);
const pairKey = e => [...e.agent_ids].sort().join("|");
const agent = (frame, id) => frame.observation.agents.find(a => a.id === id);
const speed = a => Math.hypot(a.velocity_mps[0], a.velocity_mps[1]);
const CONSEQUENCES = ["vehicle_disabled", "vehicle_physics_motion", "vehicle_cleared"];

// Each row: arrivals on the listed ticks; `held` ids get acceleration 0 (speed kept) until `release`.
function straight({ duration = 600, width = 3.5, arrivals, held }) {
  const scene = twoLaneScenario({ length_m: 300, lane_width_m: width, step_ns: 100_000_000, duration_ticks: duration });
  for (const lane of scene.map.lanes) lane.allowed_types = ["car", "motorcycle"];
  scene.actions = Array.from({ length: duration }, (_, index) => {
    const enter = arrivals.filter(([tick]) => tick === index).map(([, row]) => row);
    const accelerations = Object.entries(held)
      .filter(([id, release]) => index < release && arrivals.some(([tick, row]) => row.id === id && tick < index))
      .map(([agent_id]) => ({ agent_id, acceleration_mps2: 0 }));
    return { target_tick: index + 1, ...(enter.length && { arrivals: enter }), ...(accelerations.length && { accelerations }) };
  });
  return scene;
}

const standing = (id, x) => ({ id, source_edge_id: "kerb", position_m: [x, 0, 0], yaw_rad: -Math.PI / 2 });
const lead = () => arrival("lead", "main", LEAD, 0, 8);
const LEAD = 120, BEHIND = LEAD - 4.63 - 15;
const SCENES = {
  rear: () => straight({ arrivals: [[0, lead()], [1, arrival("rear", "main", BEHIND, 8)]], held: { lead: 80, rear: 25 } }),
  // 1.4 m lanes and two cars side by side overlap 0.38 m: beyond every tolerated condition.
  side: () => straight({ width: 1.4, arrivals: [[0, arrival("a", "main", 100, 5)], [0, arrival("b", "adjacent", 100, 5)]], held: { a: 60, b: 60 } }),
  motorcycle: () => straight({ arrivals: [[0, lead()], [1, arrival("moto", "main", BEHIND, 8, 8, "motorcycle")]], held: { lead: 80, moto: 25 } }),
  three: () => straight({
    arrivals: [[0, lead()], [1, arrival("second", "main", BEHIND, 8)], [12, arrival("third", "main", BEHIND, 12)]],
    held: { lead: 90, second: 30, third: 75 },
  }),
};
const PAIRS = { rear: ["lead|rear"], side: ["a|b"], motorcycle: ["lead|moto"] };

for (const [name, scene] of Object.entries(SCENES)) {
  test(`without the setting the ${name} scene wrecks vehicles`, { skip: !cli }, async t => {
    const { run, events } = await runScene(t, scene());
    assert.equal(run.status, 0, run.stderr);
    assert.ok(of(events, "contact").length > 0);
    assert.ok(of(events, "vehicle_disabled").length + of(events, "vehicle_physics_motion").length > 0);
    assert.ok(of(events, "contact").every(e => e.consequence === undefined));
  });

  test(`record_only, ${name}: each pair recorded once, nobody disabled, everyone leaves in order`, { skip: !cli }, async t => {
    const { run, events, frames } = await runScene(t, scene(), SWITCH);
    assert.equal(run.status, 0, run.stderr);
    for (const type of CONSEQUENCES) assert.equal(of(events, type).length, 0, type);
    const contacts = of(events, "contact");
    const keys = contacts.map(pairKey).sort();
    assert.equal(new Set(keys).size, keys.length, `one record per encounter: ${keys}`);
    if (name === "three") assert.ok(keys.length >= 2, `${keys}`);
    else assert.deepEqual(keys, PAIRS[name]);
    for (const e of contacts) {
      assert.equal(e.consequence, "none");
      assert.ok(e.kind && e.lane_id && Array.isArray(e.position_m) && Number.isFinite(e.contact_time_ns) && Number.isFinite(e.relative_speed_mps), JSON.stringify(e));
    }
    const ids = frames.flatMap(f => f.events).filter(e => e.type === "spawn").map(e => e.agent_id);
    assert.equal(of(events, "despawn").length, ids.length, "every vehicle finishes");
    for (const frame of frames) for (const a of frame.observation.agents) {
      assert.equal(a.damage, undefined);
      assert.equal(a.physics_state, undefined);
    }
  });
}

test("record_only never moves a vehicle further than its own speed allows and lets the leader keep its motion", { skip: !cli }, async t => {
  const { frames } = await runScene(t, SCENES.rear(), SWITCH);
  for (let i = 1; i < frames.length; i++) for (const a of frames[i].observation.agents) {
    const before = agent(frames[i - 1], a.id);
    if (!before) continue;
    const advance = a.position_m[0] - before.position_m[0];
    // The cap lowers the speed after the tick's motion, so the tick is bounded by the faster of its two speeds.
    assert.ok(advance <= Math.max(speed(a), speed(before)) * 0.1 + 1e-6, `${a.id} tick ${frames[i].observation.tick}: ${advance} m at ${speed(a)} m/s`);
    // The lead is at rest until released and must not be shoved.
    if (a.id === "lead" && frames[i].observation.tick <= 80) assert.equal(advance, 0);
  }
});

// The one behind brakes while they touch, no harder than its brakes. From a high closing speed that is not enough: it runs into or
// past the one ahead (a defect of having no crash, reported), so the order of leaving is only kept from a low closing speed.
test("record_only: the one behind slows only as its brakes allow; from a low closing speed it leaves after the one it hit", { skip: !cli }, async t => {
  let deepest = 0;
  const run_one = async (scene, label, rear, front) => {
    const { run, frames, events } = await runScene(t, scene, SWITCH);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(of(events, "despawn").length, spawned(events), label);
    honest(frames, label);
    for (const frame of frames) {
      const a = agent(frame, rear), b = agent(frame, front);
      if (a && b) deepest = Math.max(deepest, (a.length_m + b.length_m) / 2 - Math.abs(a.position_m[0] - b.position_m[0]));
    }
    return { frames, events };
  };
  for (const [name, rear, front] of [["rear", "rear", "lead"], ["motorcycle", "moto", "lead"], ["three", "second", "lead"]]) {
    await run_one(SCENES[name](), name, rear, front);
  }
  let touched = 0;
  for (const release of [32, 34, 36, 38, 40]) for (const v of [0, 3]) {  // closing 4 m/s: 2 m to stop
    const scene = straight({ arrivals: [[0, arrival("lead", "main", LEAD, v, 8)], [1, arrival("rear", "main", BEHIND, 4 + v)]],
      held: { lead: 80, rear: release } });
    const label = `release ${release} speed ${v}`;
    const { events } = await run_one(scene, label, "rear", "lead");
    touched += of(events, "contact").length > 0 ? 1 : 0;
    const left = of(events, "despawn").map(e => e.agent_id);
    assert.deepEqual(left, ["lead", "rear"], label);
  }
  assert.ok(touched >= 2, `${touched} contacts`);
  t.diagnostic(`deepest overlap along the road ${deepest.toFixed(2)} m, ${touched} low-speed runs with a contact`);
});

// Nothing else in the core separates a side or crossing pair: they must simply drive on.
test("record_only: a side by side pair in a standing queue does not wait for ever", { skip: !cli }, async t => {
  const scene = straight({ width: 1.4, arrivals: [[0, arrival("a", "main", 100, 0, 8)], [0, arrival("b", "adjacent", 100, 0, 8)]], held: { a: 100, b: 140 } });
  const { run, events } = await runScene(t, scene, SWITCH);
  assert.equal(run.status, 0, run.stderr);
  assert.ok(of(events, "contact").length >= 1);
  assert.equal(of(events, "despawn").length, 2);
});

// Two motorcycles offset sideways: the overlap axis flips between lateral and along, so the roles must be the latched ones.
test("record_only: an offset motorcycle pair is not held for ever", { skip: !cli }, async t => {
  for (const width of [0.3, 0.45, 0.6]) for (const gap of [0, 0.5, 1.2]) {
    const moto = (id, lane, front) => arrival(id, lane, front, 0, 8, "motorcycle");
    const scene = straight({ width, arrivals: [[0, moto("a", "main", 100)], [0, moto("b", "adjacent", 100 - gap)]], held: { a: 100, b: 140 } });
    const { run, events } = await runScene(t, scene, SWITCH);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(of(events, "despawn").length, 2, `width ${width} gap ${gap}: ${JSON.stringify(of(events, "contact").map(pairKey))}`);
  }
});

// Review 2026-12-23: the two cars of a merge stood inside each other for ever. Two lanes that meet at (200, 0), no scripted action.
const ADJACENT_M = 150 + Math.hypot(50, 30);
function merge(cars, duration = 900) {
  const scene = twoLaneScenario({ length_m: 200, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  const [main, adjacent] = scene.map.lanes;
  adjacent.centerline_m = [[0, 30, 0], [150, 30, 0], [200, 0, 0]];
  main.successors = adjacent.successors = ["out"];
  scene.map.lanes.push({ ...main, id: "out", centerline_m: [[200, 0, 0], [500, 0, 0]], successors: [] });
  scene.actions = Array.from({ length: duration }, (_, index) => {
    const enter = cars.filter(([tick]) => tick === index).map(([, row]) => ({ ...row, end_lane_id: "out" }));
    return { target_tick: index + 1, ...(enter.length && { arrivals: enter }) };
  });
  return scene;
}
// `short` is the distance still to drive to the merge point.
const mergeCar = (id, lane, short, speed) => arrival(id, lane, (lane === "main" ? 200 : ADJACENT_M) - short, speed, 14);

// Nothing but the vehicle's own motion moves it: each tick covers no more than its speed, and it never slows faster than its brakes
// (profile.h). Below 1.5 m/s the existing tolerated-touch caps set the speed at once.
const BRAKING = { car: 4, motorcycle: 3.5 };
function honest(frames, label = "", straight = true) {  // off a straight line an offset body covers more ground than its speed
  for (let i = 1; i < frames.length; i++) for (const a of frames[i].observation.agents) {
    const before = agent(frames[i - 1], a.id);
    if (!before) continue;
    const advance = Math.hypot(a.position_m[0] - before.position_m[0], a.position_m[1] - before.position_m[1]);
    const where = `${label} ${a.id} tick ${frames[i].observation.tick}`;
    if (straight) assert.ok(advance <= Math.max(speed(a), speed(before)) * 0.1 + 1e-6, `${where}: ${advance} m at ${speed(before)} -> ${speed(a)} m/s`);
    // Along the heading: the sideways part of a lane change is not braking.
    const along = x => x.velocity_mps[0] * Math.cos(x.yaw_rad) + x.velocity_mps[1] * Math.sin(x.yaw_rad);
    if (speed(before) > 1.5 && BRAKING[a.type]) assert.ok(along(before) - along(a) <= BRAKING[a.type] * 0.1 + 1e-6, `${where}: ${along(before)} -> ${along(a)} m/s`);
  }
}
const spawned = events => events.filter(e => e.type === "spawn").length;

test("record_only: a merging pair that touched or lies on top of each other drives away", { skip: !cli }, async t => {
  for (const [name, short, v] of [["A", 12, 14], ["B", 8, 8]]) for (const third of [false, true]) {
    const cars = [[0, mergeCar("a", "main", short, v)], [0, mergeCar("b", "adjacent", short, v)]];
    if (third) cars.push([30, mergeCar("c", "main", 100, 8)]);
    const { run, events, frames } = await runScene(t, merge(cars), SWITCH);
    assert.equal(run.status, 0, run.stderr);
    assert.ok(of(events, "contact").length > 0, name);
    assert.equal(spawned(events), third ? 3 : 2);
    assert.equal(of(events, "despawn").length, spawned(events), `${name} third ${third}: ${JSON.stringify(frames.at(-1).observation.agents.map(a => [a.id, a.position_m, a.wait_reason]))}`);
    honest(frames, name);
  }
});

test("record_only: a grid of merges leaves nobody on the road", { skip: !cli, timeout: 600_000 }, async t => {
  const stuck = [];
  let contacts = 0, run_count = 0;
  for (const short of [4, 8, 12, 16]) for (const lag of [-3, -1.5, 0, 1.5, 3]) for (const va of [2, 8, 14]) for (const vb of [2, 8, 14]) {
    const cars = [[0, mergeCar("a", "main", short, va)], [0, mergeCar("b", "adjacent", Math.max(1, short + lag), vb)]];
    if ((short + va + vb) % 3 === 0) cars.push([30, mergeCar("c", "main", 100, 8)]);
    const { run, events } = await runScene(t, merge(cars), SWITCH);
    assert.equal(run.status, 0, run.stderr);
    run_count++;
    contacts += of(events, "contact").length > 0 ? 1 : 0;
    if (of(events, "despawn").length !== spawned(events)) stuck.push(`short ${short} lag ${lag} speeds ${va}/${vb}`);
  }
  t.diagnostic(`${run_count} runs, ${contacts} with a contact, ${stuck.length} stuck`);
  assert.deepEqual(stuck, []);
});

// Review 2026-12-23: capped only after its motion, the latched car behind crept through the one ahead at 0.024 m a tick.
test("record_only: a car behind does not creep through the one it hit across a lane offset", { skip: !cli }, async t => {
  const rows = [[0, "v0", "car", "main", 120, 0, 3, 10], [20, "v1", "car", "main", 78.9, 8, 8, 25], [40, "v2", "motorcycle", "adjacent", 100.4, 2, 8, 40],
    [45, "v3", "car", "adjacent", 110.2, 0, 8, 55], [45, "v4", "car", "adjacent", 86.6, 5, 5, 50]];
  const scene = straight({ width: 0.3, duration: 900, arrivals: rows.map(([tick, id, type, lane, front, v, desired]) => [tick, arrival(id, lane, front, v, desired, type)]),
    held: Object.fromEntries(rows.map(([, id, , , , , , until]) => [id, until])) });
  const { run, events, frames } = await runScene(t, scene, SWITCH);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(of(events, "despawn").length, spawned(events));
  honest(frames, "offset");
  // v3 touches v0 at tick 115 and passed its centre at tick 303 by creeping; now it waits and leaves after it.
  const left = of(events, "despawn").map(e => e.agent_id);
  assert.ok(left.indexOf("v0") < left.indexOf("v3"), `${left}`);
});

// Under merge arbitration a plan is taken only if its trial run holds no contact: a recorded encounter is written once, so the check
// reads the open pairs too. Without that the plan below is issued a tick early, on two cars still in each other.
test("record_only: merge arbitration takes no plan that holds an open contact", { skip: !cli }, async t => {
  const scene = merge([[0, mergeCar("a", "main", 8, 8)], [0, mergeCar("b", "adjacent", 6.5, 8)]]);
  scene.map.merge_zones = [{ target_lane_id: "out", approach_lane_ids: ["main", "adjacent"], hold_distance_m: 4 }];
  const { run, events } = await runScene(t, scene, SWITCH, m => { m.closed_loop.merge_arbitration = "c-mz1"; });
  assert.equal(run.status, 0, run.stderr);
  const [contact] = of(events, "contact"), [plan] = of(events, "merge_arbitration_plan");
  assert.ok(plan.tick >= contact.tick + 2, `contact ${contact.tick}, plan ${plan.tick}`);
  assert.equal(of(events, "despawn").length, 2);
});

// Other vehicle types, a third one that arrives with the pair, a declared merge zone and the pre-g27 following that AMIT runs.
test("record_only: merges of other types, three at once, merge zones and pre-g27 all finish", { skip: !cli }, async t => {
  let contacts = 0;
  for (const legacy of [undefined, "pre-g27"]) for (const zone of [false, true]) {
    for (const [ta, tb] of [["car", "motorcycle"], ["motorcycle", "motorcycle"], ["heavy_vehicle", "car"]]) for (const short of [8, 12]) {
      const car = (id, lane, type) => ({ ...mergeCar(id, lane, short, 8), type });
      const scene = merge([[0, car("a", "main", ta)], [0, car("b", "adjacent", tb)], [0, { ...mergeCar("c", "main", short + 14, 8), type: "motorcycle" }]]);
      for (const lane of scene.map.lanes) lane.allowed_types = ["car", "motorcycle", "heavy_vehicle"];
      if (zone) scene.map.merge_zones = [{ target_lane_id: "out", approach_lane_ids: ["main", "adjacent"], hold_distance_m: 4 }];
      const { run, events } = await runScene(t, scene, SWITCH, legacy && (m => { m.closed_loop.behaviour_legacy = legacy; }));
      const label = `${legacy} zone ${zone} ${ta}/${tb} short ${short}`;
      assert.equal(run.status, 0, `${label}: ${run.stderr}`);
      assert.equal(of(events, "despawn").length, spawned(events), label);
      contacts += of(events, "contact").length > 0 ? 1 : 0;
    }
  }
  assert.ok(contacts > 0);
  t.diagnostic(`${contacts} of 24 with a contact`);
});

// Junction traffic that makes its own contacts (crossing and turning pairs), with the crash block removed.
test("record_only: contacts that arise in a junction wreck nobody, hold nobody, and none is a vehicle with itself", { skip: !cli, timeout: 600_000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), "contact-natural-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  for (const { name, dir } of await baselinePackages({ root: temp, only: ["junction-s2", "multilane-heavy30-s2"] })) {
    const path = join(dir, "manifest.json"), manifest = JSON.parse(await readFile(path, "utf8"));
    delete manifest.closed_loop.crash_physics;
    manifest.closed_loop.contact_consequences = SWITCH;
    await writeFile(path, JSON.stringify(manifest));
    const run = spawnSync(cli, [dir], { encoding: "utf8", maxBuffer: 1 << 30 });
    assert.equal(run.status, 0, run.stderr);
    const frames = run.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
    const events = frames.flatMap(f => f.events), contacts = of(events, "contact");
    assert.ok(contacts.length > 0, name);
    assert.ok(contacts.every(e => e.agent_ids[0] !== e.agent_ids[1]), `${name}: ${contacts.map(pairKey)}`);
    assert.equal(of(events, "vehicle_disabled").length + of(events, "vehicle_physics_motion").length, 0, name);
    honest(frames, name, false);
    const gone = new Set(of(events, "despawn").map(e => e.agent_id));
    const early = frames.filter(f => f.observation.tick < frames.length - 1200).flatMap(f => of(f.events, "contact")).flatMap(e => e.agent_ids);
    assert.deepEqual(early.filter(id => !gone.has(id)), [], `${name}: a vehicle in an earlier contact never left`);
  }
});

// The core has no traffic pedestrian that can be struck: agents are never pedestrians and crosswalk walkers have no contact test.
// A struck pedestrian only exists through the external incident feed, which is a sample that contains a crash.
function struckPedestrian() {
  const scene = twoLaneScenario({ length_m: 300, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 200 });
  scene.actions = Array.from({ length: 200 }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("striker", "main", 60, 12)],
      pedestrian_incident_arrivals: [standing("person", 100)] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "striker", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

test("a struck pedestrian needs the incident feed, which record_only refuses", { skip: !cli }, async t => {
  const off = await runScene(t, struckPedestrian());
  assert.equal(off.run.status, 0, off.run.stderr);
  assert.ok(of(off.events, "contact").some(e => e.agent_ids.includes("person")), "the scene does strike the pedestrian");
  const on = await runScene(t, struckPedestrian(), SWITCH);
  assert.notEqual(on.run.status, 0);
  assert.match(on.run.stderr, /contact_consequences/);
});

// Crosswalk walkers are not in the core's contact pairs (only agents, physics actors and objects are). No synthetic timing made a car
// and a walker overlap, so this checks the nearest case: a walker entering against a coming car.
test("a walker entering on red against a coming car leaves no contact, and the setting changes nothing", { skip: !cli }, async t => {
  const scene = () => {
    const s = createRedPedestrianScenario("early-red");
    s.actions = Array.from({ length: 600 }, (_, index) => ({ target_tick: index + 1 }));
    return s;
  };
  const off = await runScene(t, scene()), on = await runScene(t, scene(), SWITCH);
  for (const { run, events } of [off, on]) {
    assert.equal(run.status, 0, run.stderr);
    assert.ok(of(events, "pedestrian_conflict_entry").length > 0);
    assert.equal(of(events, "contact").length, 0);
  }
  assert.deepEqual(on.frames, off.frames);
});

// A queue at a red light (town signal, green from tick 205): the second car is driven into the first at the stop line.
function stopLine() {
  const scene = createRedPedestrianScenario("compliant");
  scene.manifest.duration_ticks = 900;
  scene.pedestrians = [];
  scene.signalIntervals = [["walk", "red", 0, 901], ["town", "red", 0, 205], ["town", "green", 205, 901]]
    .map(([signal_group_id, state, tick, until_tick]) => ({ signal_group_id, state, tick, until_tick, source: "synthetic" }));
  const car = (id, tick) => ({ id, type: "car", tick, start_lane_id: "west", end_lane_id: "east", entry_front_s_m: 10, entry_speed_mps: 8, desired_mps: 8 });
  scene.arrivals = [car("q0", 1), car("q1", 40), car("q2", 80), car("q3", 110)];
  scene.actions = Array.from({ length: 900 }, (_, index) => ({
    target_tick: index + 1,
    ...(index > 40 && index < 100 && { accelerations: [{ agent_id: "q1", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

test("record_only: a contact at the stop line with a queue behind it discharges after the green", { skip: !cli }, async t => {
  const off = await runScene(t, stopLine());
  assert.equal(off.run.status, 0, off.run.stderr);
  assert.ok(of(off.events, "despawn").length < 4, "without the setting the queue stays behind the wrecks");
  const on = await runScene(t, stopLine(), SWITCH);
  assert.equal(on.run.status, 0, on.run.stderr);
  assert.ok(of(on.events, "contact").some(e => pairKey(e) === "q0|q1"), JSON.stringify(of(on.events, "contact")));
  assert.equal(of(on.events, "despawn").length, 4);
  assert.equal(of(on.events, "vehicle_disabled").length, 0);
});

test("contact_consequences refuses other values, crash_physics and external incidents; null is absent", { skip: !cli }, async t => {
  for (const bad of ["none", "", true, "Record_only"]) {
    const { run } = await runScene(t, SCENES.rear(), bad);
    assert.notEqual(run.status, 0, JSON.stringify(bad));
    assert.match(run.stderr, /contact_consequences/);
  }
  const crash = await runScene(t, SCENES.rear(), SWITCH, m => { m.closed_loop.crash_physics = crashPhysicsBlock(); });
  assert.notEqual(crash.run.status, 0);
  assert.match(crash.run.stderr, /contact_consequences.*crash_physics|crash_physics.*contact_consequences/);
  const clear = await runScene(t, SCENES.rear(), SWITCH, m => { m.closed_loop.minor_contact_clearance = { after_ticks: 3000 }; });
  assert.notEqual(clear.run.status, 0);
  assert.match(clear.run.stderr, /contact_consequences.*minor_contact_clearance/);
  // External physics is a feed of the same kind; it needs a package without the synchronous boundary.
  for (const incident of [{ physics: { contact_time_basis: "prior-step" } },
    { pedestrian_incident_arrivals: [standing("p", 200)] }]) {
    const scene = "physics" in incident ? stopLine() : SCENES.rear();
    Object.assign(scene.actions[2], incident);
    const { run } = await runScene(t, scene, SWITCH);
    assert.notEqual(run.status, 0, JSON.stringify(incident));
    assert.match(run.stderr, /contact_consequences/);
  }
  const absent = await runScene(t, SCENES.rear()), nulled = await runScene(t, SCENES.rear(), null);
  assert.deepEqual(nulled.frames, absent.frames);
});
