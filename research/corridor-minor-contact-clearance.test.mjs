// closed_loop.minor_contact_clearance = { after_ticks }: after a contact in which nobody can be hurt, a vehicle that can still drive
// stays that long where it stopped and then leaves the road (道路交通事故處理辦法 art. 3 para. 1 item 4 and para. 2, 道路交通管理處罰條例
// art. 62 para. 2). A motorcycle counts only if the core computed that its rider stayed on. Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { describeEvent } from "../studio/js/sources/common.js";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";
import { crashPhysicsBlock } from "./crash-physics-specs.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = !cli;
const AFTER = 300;

const arrival = (id, front, speed, type = "car") =>
  ({ id, type, start_lane_id: "main", end_lane_id: "main", entry_front_s_m: front, desired_mps: speed, entry_speed_mps: speed });

// One lane: `lead` crawls, `rear` runs into it without braking (scripted acceleration 0). `third` (optional) does the same to the wrecks.
// `tail` (optional) is ordinary traffic that has to wait behind them.
function scene({ duration = 900, lead = "car", rear = "car", leadMps = 1, rearMps = 3, third, tail = false, thirdTick = 20 } = {}) {
  const made = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  for (const lane of made.map.lanes) lane.allowed_types = ["car", "motorcycle", "bicycle"];
  made.actions = Array.from({ length: duration }, (_, index) => {
    const arrivals = [], accelerations = [];
    if (index === 0) arrivals.push(arrival("lead", 90, leadMps, lead));
    if (index === 1) arrivals.push(arrival("rear", 60, rearMps, rear));
    if (third && index === thirdTick) arrivals.push(arrival("third", 20, 3, third));
    if (tail && index === 200) arrivals.push(arrival("tail", 20, 8));
    if (index >= 2) accelerations.push({ agent_id: "rear", acceleration_mps2: 0 });
    if (third && index > thirdTick) accelerations.push({ agent_id: "third", acceleration_mps2: 0 });
    return { target_tick: index + 1, ...(arrivals.length && { arrivals }), ...(accelerations.length && { accelerations }) };
  });
  return made;
}

async function run(t, made, { after = AFTER, crash, setting, masses } = {}) {
  const temp = await mkdtemp(join(tmpdir(), "junction-clearance-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "scene"), path = await writeCorridorPackage(made, dir);
  const manifest = JSON.parse(await readFile(path, "utf8"));
  if (after !== null) manifest.closed_loop.minor_contact_clearance = setting ?? { after_ticks: after };
  if (crash) manifest.closed_loop.crash_physics = { ...crashPhysicsBlock(), ...(masses && { vehicle_mass_kg: masses }),
    ...(crash === "bodies" && { bodies: "articulated-v1" }) };
  await writeFile(path, JSON.stringify(manifest));
  const child = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 512 << 20 });
  const frames = child.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
  return { child, frames };
}

const events = (frames, type) => frames.flatMap(frame => frame.events.filter(event => event.type === type)
  .map(event => ({ ...event, tick: frame.observation.tick })));
const ids = rows => rows.map(row => row.agent_id).sort();
const lastStop = (frames, id) => events(frames, "vehicle_disabled").filter(row => row.agent_id === id).at(-1).tick;
const onRoad = frames => frames.at(-1).observation.agents.map(row => row.id).sort();
const clearedBy = frames => events(frames, "vehicle_cleared").map(row => [row.agent_id, row.tick, row.reason ?? ""]);

// The physics side takes the named vehicles away at `tick`; they get no more scripted actions from then on.
function feedClear(made, tick, ...gone) {
  made.actions[tick - 1].physics = { cleared: gone };
  for (const action of made.actions.slice(tick - 1)) if (action.accelerations) action.accelerations = action.accelerations.filter(row => !gone.includes(row.agent_id));
  return made;
}

async function stays(t, made, options) {
  const { child, frames } = await run(t, made, options);
  assert.equal(child.status, 0, child.stderr);
  assert(events(frames, "contact").length > 0, "the scene must produce a contact");
  assert.deepEqual(ids(events(frames, "vehicle_cleared")), options?.expectCleared ?? []);
  return frames;
}

test("a light rear-end: both cars stay after_ticks where they stopped, then leave the road and the queue drives on", { skip }, async t => {
  const { child, frames } = await run(t, scene({ tail: true, duration: 2000 }));
  assert.equal(child.status, 0, child.stderr);
  const contacts = events(frames, "contact");
  assert(contacts.length >= 1);
  for (const contact of contacts) assert.equal(contact.severity, "minor");
  const due = Math.max(lastStop(frames, "lead"), lastStop(frames, "rear")) + AFTER;
  const cleared = events(frames, "vehicle_cleared");
  assert.deepEqual(ids(cleared), ["lead", "rear"]);
  for (const row of cleared) assert.deepEqual([row.tick, row.reason], [due, "minor_contact_cleared"]);
  const gone = events(frames, "despawn").filter(row => row.agent_id !== "tail");
  assert.deepEqual(gone.map(row => [row.agent_id, row.reason]).sort(), [["lead", "minor_contact_cleared"], ["rear", "minor_contact_cleared"]]);
  const before = frames.find(frame => frame.observation.tick === due - 1).observation.agents;
  assert(before.find(row => row.id === "tail").wait_reason, "the queue waits until then");
  for (const frame of frames.filter(row => row.observation.tick >= due)) {
    assert(frame.observation.agents.every(row => row.id !== "lead" && row.id !== "rear"), "gone from the observation");
  }
  const tail = events(frames, "despawn").find(row => row.agent_id === "tail");
  assert.equal(tail?.reason, "route_completed", "the follower drives through");
});

test("without the setting the wrecks stay", { skip }, async t => {
  const frames = await stays(t, scene(), { after: null });
  assert.deepEqual(onRoad(frames), ["lead", "rear"]);
});

test("run end before the time: nothing is removed", { skip }, async t => {
  const frames = await stays(t, scene({ duration: 300 }));
  assert.deepEqual(onRoad(frames), ["lead", "rear"]);
});

for (const [name, pair] of [["car into motorcycle", { lead: "motorcycle" }], ["motorcycle into car", { rear: "motorcycle" }]]) {
  test(`${name}: the rider's injury cannot be excluded, both stay`, { skip }, async t => {
    const frames = await stays(t, scene(pair));
    assert.deepEqual(onRoad(frames), ["lead", "rear"]);
  });
}

test("a contact above the minor class stays", { skip }, async t => {
  const frames = await stays(t, scene({ rearMps: 14 }));
  assert(events(frames, "contact").some(row => row.severity !== "minor"));
});

test("chain of three: the second contact starts the time again and all three leave together", { skip }, async t => {
  const { child, frames } = await run(t, scene({ third: "car" }));
  assert.equal(child.status, 0, child.stderr);
  const contacts = events(frames, "contact");
  const second = contacts.find(row => row.agent_ids.includes("third"));
  assert(second && second.tick > contacts[0].tick + 20, "the third car arrives later");
  assert(second.tick < lastStop(frames, "lead") + AFTER + 1 || second.tick < contacts[0].tick + AFTER, "before the first time is up");
  for (const contact of contacts) assert.equal(contact.severity, "minor");
  const due = Math.max(...["lead", "rear", "third"].map(id => lastStop(frames, id))) + AFTER;
  assert(due > contacts[0].tick + AFTER + 20, "the time started again");
  const cleared = events(frames, "vehicle_cleared");
  assert.deepEqual(ids(cleared), ["lead", "rear", "third"]);
  for (const row of cleared) assert.equal(row.tick, due);
});

test("a motorcycle that joins the chain keeps every party of the accident on the road", { skip }, async t => {
  const frames = await stays(t, scene({ third: "motorcycle" }));
  assert(events(frames, "contact").some(row => row.agent_ids.includes("third")));
  assert.deepEqual(onRoad(frames), ["lead", "rear", "third"]);
});

// A slow car drives into a person standing on its lane: a light push, but a person was struck.
function pedestrianScene() {
  const made = twoLaneScenario({ length_m: 400, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 900 });
  made.actions = Array.from({ length: 900 }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("rear", 60, 2)],
      pedestrian_incident_arrivals: [{ id: "person", source_edge_id: "kerb", position_m: [75, 0, 0], yaw_rad: -Math.PI / 2 }] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "rear", acceleration_mps2: 0 }] }),
  }));
  return made;
}

for (const crash of [false, true]) {
  test(`a struck pedestrian: the car stays (${crash ? "world-v1" : "default physics"})`, { skip }, async t => {
    const frames = await stays(t, pedestrianScene(), { crash });
    // a light touch by the delta-v class: only the person keeps the car there
    for (const contact of events(frames, "contact")) assert.deepEqual([contact.kind, contact.severity ?? "minor"], ["pedestrian", "minor"]);
    assert(onRoad(frames).includes("rear"));
  });
}

test("world-v1: a light rear-end is cleared the same way", { skip }, async t => {
  const { child, frames } = await run(t, scene(), { crash: true });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(ids(events(frames, "vehicle_cleared")), ["lead", "rear"]);
});

test("a vehicle held by the external physics side keeps its accident on the road", { skip }, async t => {
  const made = scene({ duration: 700, rearMps: 2 });  // slow enough to stay minor against a car that does not give way
  for (const action of made.actions.slice(4)) if (action.accelerations) action.accelerations = action.accelerations.filter(row => row.agent_id !== "lead");
  made.actions[4].physics = { disabled: [{ agent_id: "lead", position_m: [90.4, 0, 0], yaw_rad: 0 }] };
  const frames = await stays(t, made);
  for (const contact of events(frames, "contact")) assert.equal(contact.severity ?? "minor", "minor");
  assert(events(frames, "contact").some(row => row.agent_ids.includes("lead") && row.agent_ids.includes("rear")));
  assert.deepEqual(onRoad(frames), ["lead", "rear"]);
});

for (const [gone, left] of [["rear", ["lead", "third"]], ["third", ["lead", "rear"]]]) {
  test(`the accident stays one after the feed has taken ${gone} away: the motorcycle chain still stays`, { skip }, async t => {
    const made = feedClear(scene({ third: "motorcycle" }), 400, gone);
    const frames = await stays(t, made, { expectCleared: [gone] });
    assert.deepEqual(onRoad(frames), left);
  });
}

test("a car that runs into what is left of a motorcycle accident joins it, though the motorcycle has gone", { skip }, async t => {
  const made = feedClear(scene({ lead: "motorcycle", third: "car", thirdTick: 250 }), 200, "lead");
  const frames = await stays(t, made, { expectCleared: ["lead"] });
  assert(events(frames, "contact").some(row => row.agent_ids.includes("third") && row.tick > 250));
  assert.deepEqual(onRoad(frames), ["rear", "third"]);
});

test("the middle car of a chain taken away by the feed: the other two still share the restarted time", { skip }, async t => {
  // a slow, very light third car (100 kg) disturbs `rear` but not `lead`: only the accident record carries the later time to `lead`
  const chain = () => {
    const made = scene({ third: "car" });
    made.actions[20].arrivals[0].desired_mps = made.actions[20].arrivals[0].entry_speed_mps = 2;
    return made;
  };
  const options = { crash: true, masses: { third: 100 } };
  const whole = await run(t, chain(), options);
  const due = Math.max(...["lead", "rear", "third"].map(id => lastStop(whole.frames, id))) + AFTER;
  assert(due > lastStop(whole.frames, "lead") + AFTER + 100, "`lead` alone would have left long before");
  const at = lastStop(whole.frames, "rear") + 20;
  const { child, frames } = await run(t, feedClear(chain(), at, "rear"), options);
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(clearedBy(frames).sort(), [["lead", due, "minor_contact_cleared"], ["rear", at, ""], ["third", due, "minor_contact_cleared"]]);
});

test("a feed clearance that arrives after the automatic one is accepted once and does nothing", { skip }, async t => {
  const { child, frames } = await run(t, feedClear(scene(), 600, "lead", "rear"));
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(clearedBy(frames).map(([id, , reason]) => [id, reason]).sort(), [["lead", "minor_contact_cleared"], ["rear", "minor_contact_cleared"]]);
  assert.equal(events(frames, "despawn").length, 2);
});

test("a feed clearance on the tick the time is up wins", { skip }, async t => {
  const { frames: plain } = await run(t, scene());
  const due = clearedBy(plain)[0][1];
  const { child, frames } = await run(t, feedClear(scene(), due, "lead"));
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(clearedBy(frames).sort(), [["lead", due, ""], ["rear", due, "minor_contact_cleared"]]);
});

test("an unknown, repeated or twice-late feed clearance is still refused", { skip }, async t => {
  const twice = feedClear(scene(), 600, "lead");
  twice.actions[699].physics = { cleared: ["lead"] };
  for (const made of [feedClear(scene(), 600, "nobody"), feedClear(scene(), 600, "lead", "lead"), twice]) {
    const { child } = await run(t, made);
    assert.notEqual(child.status, 0);
    assert.match(child.stderr + child.stdout, /Invalid or duplicate disabled vehicle clearance/);
  }
});

// Heavy cars (30 t each, so the crush is large while delta-v stays in the minor class): one is crushed past driving.
test("minor by delta-v but crushed past driving: that vehicle stays, the drivable one leaves", { skip }, async t => {
  const { child, frames } = await run(t, scene({ rearMps: 5.2 }), { crash: true, masses: { lead: 30000, rear: 30000 } });
  assert.equal(child.status, 0, child.stderr);
  const contacts = events(frames, "contact");
  for (const contact of contacts) assert.equal(contact.severity, "minor");
  const disabled = [0, 1].map(side => contacts.some(row => row.damage?.[side]?.disabled));
  assert.equal(disabled.filter(Boolean).length, 1, `one side only: ${JSON.stringify(contacts.map(row => row.damage))}`);
  const broken = contacts[0].agent_ids[disabled.indexOf(true)], whole = contacts[0].agent_ids[disabled.indexOf(false)];
  assert.deepEqual(ids(events(frames, "vehicle_cleared")), [whole]);
  assert.deepEqual(onRoad(frames), [broken]);
});

test("a light hit on a placed object does not keep the car there", { skip }, async t => {
  const made = pedestrianScene();
  delete made.actions[0].pedestrian_incident_arrivals;
  made.actions[0].physics = { objects: [{ id: "block", kind: "debris", position_m: [75, 0, 0], yaw_rad: 0, length_m: 1, width_m: 2, height_m: 1, physics_state: "settled" }] };
  const { child, frames } = await run(t, made);
  assert.equal(child.status, 0, child.stderr);
  assert(events(frames, "contact").some(row => row.agent_ids.includes("block")));
  assert.deepEqual(ids(events(frames, "vehicle_cleared")), ["rear"]);
});

// Two-wheelers: only the core's own "stayed" (bodies = "articulated-v1", a computed rider) lets the accident clear.
const outcomes = frames => events(frames, "rider_outcome").map(row => [row.agent_id, row.outcome]);
const hit = frames => [...new Set(events(frames, "contact").flatMap(row => row.agent_ids))].sort();
// a motorcycle at 3 m/s lightly run into by a car: the rider rides it out
const lightMoto = (options = {}) => scene({ lead: "motorcycle", leadMps: 3, rearMps: 4.5, ...options });

async function ran(t, made, options = { crash: "bodies" }) {
  const { child, frames } = await run(t, made, options);
  assert.equal(child.status, 0, child.stderr);
  assert(events(frames, "contact").length > 0, "the scene must produce a contact");
  for (const contact of events(frames, "contact")) t.diagnostic(`${contact.tick} ${contact.agent_ids} ${contact.severity ?? contact.kind}`);
  t.diagnostic(`riders ${JSON.stringify(outcomes(frames))} cleared ${JSON.stringify(clearedBy(frames))} left ${onRoad(frames)}`);
  return frames;
}

test("a rider who stayed on: motorcycle (with rider) and car leave after_ticks after they stopped", { skip }, async t => {
  const frames = await ran(t, lightMoto());
  assert.deepEqual(outcomes(frames), [["lead", "stayed"]]);
  const due = Math.max(lastStop(frames, "lead"), lastStop(frames, "rear")) + AFTER;
  assert.deepEqual(clearedBy(frames), ["lead", "rear"].map(id => [id, due, "minor_contact_cleared"]));
  assert.deepEqual(onRoad(frames), []);
});

// A touch below the solver's resting speed (0.2 m/s) gets no contact from it: the riders are accounted for from the meeting's own
// closing speed, and stayed on. Without a record the pair stood for ever (Taipei seed 1, tick 3972).
test("a touch too slow for the solver: both riders stayed on and the two motorcycles leave", { skip }, async t => {
  const frames = await ran(t, scene({ lead: "motorcycle", rear: "motorcycle", leadMps: 3, rearMps: 3.2, duration: 2200 }));
  const [contact] = events(frames, "contact");
  assert(contact && contact.closing_speed_mps < 0.25, "the scene must touch below the resting speed");
  assert.deepEqual(ids(events(frames, "vehicle_cleared")), ["lead", "rear"]);
});

// the same delta-v class, but the motorcycle is left below walking speed, so the core takes the rider off it
test("a rider who fell: everything stays", { skip }, async t => {
  const frames = await ran(t, scene({ lead: "motorcycle", leadMps: 0.5, rearMps: 1.5 }));
  for (const contact of events(frames, "contact")) assert.equal(contact.severity, "minor");
  assert(outcomes(frames).length && outcomes(frames).every(([, outcome]) => outcome !== "stayed"), JSON.stringify(outcomes(frames)));
  assert.deepEqual(clearedBy(frames), []);
  assert.deepEqual(onRoad(frames), ["lead", "rear"]);
});

test("a fallen motorcycle taken away by the feed still keeps the car there", { skip }, async t => {
  const frames = await ran(t, feedClear(scene({ lead: "motorcycle", leadMps: 0.5, rearMps: 1.5 }), 600, "lead"));
  assert.deepEqual(onRoad(frames), ["rear"]);
});

test("a car into a stopped motorcycle: the core unseats the rider, both stay", { skip }, async t => {
  const made = lightMoto({ leadMps: 1, rearMps: 1.2 });
  for (const action of made.actions.slice(2)) action.accelerations.push({ agent_id: "lead", acceleration_mps2: -2 });
  const frames = await ran(t, made);
  assert.deepEqual(hit(frames), ["lead", "rear"]);
  assert(outcomes(frames).every(([, outcome]) => outcome !== "stayed"), JSON.stringify(outcomes(frames)));
  assert.deepEqual(clearedBy(frames), []);
});

test("car, car and motorcycle in one chain with a seated rider: all three leave together", { skip }, async t => {
  const frames = await ran(t, lightMoto({ third: "car", thirdTick: 40 }));
  assert.deepEqual(hit(frames), ["lead", "rear", "third"]);
  const due = Math.max(...["lead", "rear", "third"].map(id => lastStop(frames, id))) + AFTER;
  assert.deepEqual(clearedBy(frames), ["lead", "rear", "third"].map(id => [id, due, "minor_contact_cleared"]));
});

// a motorcycle rides into a car and stays on; a slow car then runs into it where it stopped and unseats him
test("a rider who stayed on and is then knocked off: the earlier evidence does not count", { skip }, async t => {
  const made = scene({ lead: "car", leadMps: 3, rear: "motorcycle", rearMps: 4, third: "car", thirdTick: 320, duration: 2000 });
  for (const row of made.actions[320].arrivals) Object.assign(row, { entry_front_s_m: 145, desired_mps: 1.5, entry_speed_mps: 1.5 });
  const frames = await ran(t, made);
  assert.deepEqual(outcomes(frames)[0], ["rear", "stayed"]);
  assert(outcomes(frames).some(([, outcome]) => outcome !== "stayed"), JSON.stringify(outcomes(frames)));
  for (const contact of events(frames, "contact")) assert.equal(contact.severity, "minor");
  assert.deepEqual(clearedBy(frames), []);
});

// the person stands beside the lane, within the car's width but clear of the motorcycle
test("a struck pedestrian beside a rider who stayed on keeps the whole accident", { skip }, async t => {
  const made = lightMoto();
  made.actions[0].pedestrian_incident_arrivals = [{ id: "person", source_edge_id: "kerb", position_m: [146, 1, 0], yaw_rad: -Math.PI / 2 }];
  for (const action of made.actions.slice(2)) action.accelerations.push({ agent_id: "lead", acceleration_mps2: 0 });
  const frames = await ran(t, made);
  assert.deepEqual(hit(frames), ["lead", "person", "rear"]);
  assert.deepEqual(outcomes(frames), [["lead", "stayed"]]);
  for (const contact of events(frames, "contact")) assert.equal(contact.severity ?? "minor", "minor");
  assert.deepEqual(clearedBy(frames), []);
});

test("a bicycle: the core computes no rider for it, so it stays", { skip }, async t => {
  const frames = await ran(t, lightMoto({ lead: "bicycle" }));
  assert.deepEqual(clearedBy(frames), []);
  assert.deepEqual(onRoad(frames), ["lead", "rear"]);
});

test("without computed riders (no crash_physics, or world-v1's drawn ones) a motorcycle accident stays", { skip }, async t => {
  for (const crash of [false, true]) {
    const frames = await ran(t, lightMoto(), { crash });
    assert.deepEqual(clearedBy(frames), [], String(crash));
    assert.deepEqual(onRoad(frames), ["lead", "rear"], String(crash));
  }
});

test("a malformed setting is refused", { skip }, async t => {
  for (const setting of [{}, { after_ticks: 0 }, { after_ticks: 1.5 }, { after_ticks: 3, other: 1 }, true]) {
    const { child } = await run(t, scene({ duration: 5 }), { setting });
    assert.notEqual(child.status, 0, JSON.stringify(setting));
    assert.match(child.stderr + child.stdout, /minor_contact_clearance/);
  }
});

test("an imported real place carries the setting, 300 s", async () => {
  const bytes = await readFile(new URL("./fixtures/place-a05/osm.json", import.meta.url));
  const scenario = createApproximateSiteScenario(planSiteScenario(bytes, selectSite("25.006206,121.312167", 150).area, { trafficProfile: "peak" }));
  assert.deepEqual(scenario.manifest.closed_loop.minor_contact_clearance, { after_ticks: 3000 });
});

test("an import computes crashes and bodies in the core; switched off, the package is the earlier one", async () => {
  const bytes = await readFile(new URL("./fixtures/place-a05/osm.json", import.meta.url));
  const plan = planSiteScenario(bytes, selectSite("25.006206,121.312167", 150).area, { trafficProfile: "peak" });
  const plain = createApproximateSiteScenario(plan, { crashPhysics: false }), on = createApproximateSiteScenario(plan);
  assert.equal(plain.manifest.closed_loop.crash_physics, undefined);
  const { vehicle_bodies, ...block } = on.manifest.closed_loop.crash_physics;
  assert.deepEqual(block, { ...crashPhysicsBlock(), bodies: "articulated-v1" });
  assert.deepEqual(Object.keys(vehicle_bodies), [...new Set(on.arrivals.map(row => row.variant))].sort());
  assert.notEqual(on.manifest.scenario_id, plain.manifest.scenario_id);
  assert.deepEqual(on.arrivals.map(({ variant, ...row }) => row), plain.arrivals);  // traffic is the same; only the body types are added
});

test("the Studio names the event in plain words", () => {
  const scene = { agents: [], frames: [] };
  const cleared = describeEvent({ type: "vehicle_cleared", agent_id: "site-trip-1", reason: "minor_contact_cleared", blocked_lane_ids: ["a"] }, scene);
  assert.equal(cleared.label, "輕碰撞車輛已移離車道");
  assert.equal(cleared.marker, "cleared");
  assert.equal(describeEvent({ type: "vehicle_cleared", agent_id: "x" }, scene).label, "事故車清除");
  assert.match(describeEvent({ type: "despawn", agent_id: "x", reason: "minor_contact_cleared" }, scene).detail, /輕碰撞後移離/);
});

test("the struck person is still remembered after the feed has taken them away", { skip }, async t => {
  const made = pedestrianScene();
  for (const action of made.actions.slice(149)) delete action.accelerations;
  made.actions[149].physics = { cleared: ["person"] };
  const frames = await stays(t, made, { crash: false, expectCleared: ["person"] });
  assert(onRoad(frames).includes("rear"));
});
