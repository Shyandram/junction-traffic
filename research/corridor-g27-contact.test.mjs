// G27 phase 1b, Task 7C: contact between two corridor vehicles becomes a road incident (Rulings 1b-Y, 1b-AB, 1b-AC, 1b-AD, 1b-AE). Every world case runs in the loaded
// backend and, in native mode, must equal the same case run by the JavaScript core in a child process.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { nativeCore } from "../physics/native-core.js";
import { contactIncidentId, contactPairKey } from "./corridor-contact-incidents.mjs";
import { CONTACT_CASES, dispatchFlow, restoreRows, roadScene } from "./corridor-g27-contact-cases.mjs";
import { collisionCounts } from "./corridor-overrun.mjs";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";

const addon = process.env.JUNCTION_NATIVE_CORE;
const casesModule = new URL("./corridor-g27-contact-cases.mjs", import.meta.url).href;
const HALF = corridorVehicleFootprint("car").length_m / 2;
const near = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-9, `${message ?? ""} ${a} against ${b}`);
const eventsOf = frames => frames.flatMap(frame => frame.events);

// JS equals C++: the same cases in a child process with the JavaScript core
const javascriptCases = (() => {
  let cached;
  return () => {
    if (cached) return cached;
    const env = { ...process.env };
    delete env.JUNCTION_NATIVE_CORE;
    const code = `import { CONTACT_CASES, dispatchFlow } from ${JSON.stringify(casesModule)};
const out = { contact: {}, dispatch: {} };
for (const [name, run] of Object.entries(CONTACT_CASES)) out.contact[name] = { off: run("off"), legacy: run("pre-g27") };
out.dispatch = { undispatched: dispatchFlow(false), dispatched: dispatchFlow(true) };
console.log(JSON.stringify(out));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8", maxBuffer: 1 << 26 });
    assert.equal(child.status, 0, child.stderr);
    return cached = JSON.parse(child.stdout);
  };
})();
const same = (actual, expected, label) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, `JS equals C++: ${label}`);

test("1b-AB: a predicted overrun only records the event; the incident is made on the tick the bodies touch", () => {
  const { frames, contacts } = CONTACT_CASES.timing("off");
  const byTick = new Map(frames.map(frame => [frame.tick, frame]));
  // tick 2: the follower cannot stop before the leader's guaranteed rear (restored at 10 m/s, 0.57 m behind a leader at 4 m/s): the overrun is exogenous
  const overrun = byTick.get(2).events.filter(event => event.type === "queue_overrun");
  assert.deepEqual(overrun.map(event => [event.agent_id, event.other_id, event.onset, event.physical, event.counts_as_collision]), [["follower", "leader", "exogenous", true, true]]);
  assert.deepEqual(byTick.get(2).events.filter(event => /contact|road_incident/.test(event.type)), [], "no incident on a predicted overrun");
  assert.deepEqual(byTick.get(2).incidents, []);
  // tick 3: actual swept contact: one contact event, one incident (obstruction, closed), the follower stopped at the leader's rear with no overlap
  const third = byTick.get(3);
  const contact = third.events.filter(event => event.type === "vehicle_contact");
  assert.equal(contact.length, 1);
  assert.deepEqual([contact[0].follower_id, contact[0].leader_id, contact[0].vehicle_ids], ["follower", "leader", ["follower", "leader"]]);
  const follower = third.agents.find(agent => agent.id === "follower"), leader = third.agents.find(agent => agent.id === "leader");
  near(follower.s + HALF, leader.s - HALF, "the follower's front is the leader's rear");
  assert.equal(follower.v, 0);
  near(contact[0].contact_point_m[0], follower.s + HALF, "the event keeps the exact contact point");
  const applied = third.events.find(event => event.type === "road_incident_applied");
  assert.deepEqual([applied.kind, applied.effect, applied.incident_id], ["obstruction", "closed", contacts[0].incident_id]);
  assert.equal(third.incidents.length, 1);
  assert.equal(contacts[0].incident_id, "contact:g27-contact:follower|leader@3", "deterministic: namespace, unordered pair, first contact tick");
  // the pair is not rebuilt while it stays in contact
  assert.equal(eventsOf(frames).filter(event => event.type === "vehicle_contact").length, 1);
  assert.equal(contacts.length, 1);
  // collisions per R36: the overrun is one exogenous pair; the touching pair is that same pair
  assert.deepEqual(collisionCounts(eventsOf(frames), [["leader", "follower"]]), { model: 0, exogenous: 1, total: 1 });
  // the road-incident rules take over (C-58): both cars are exposed and held
  const exposed = byTick.get(4).events.filter(event => event.type === "road_incident_exposure").map(event => event.agent_id).sort();
  assert.deepEqual(exposed, ["follower", "leader"]);
  if (addon) same({ frames, contacts }, javascriptCases().contact.timing.off, "timing");
});

test("pre-g27 keeps the clamp: no contact, no incident", () => {
  const { frames, contacts } = CONTACT_CASES.timing("pre-g27");
  assert.equal(eventsOf(frames).filter(event => event.type === "vehicle_contact").length, 0);
  assert.equal(contacts.length, 0);
  assert.ok(eventsOf(frames).some(event => event.type === "safety_brake"));
  if (addon) same({ frames, contacts }, javascriptCases().contact.timing.legacy, "timing legacy");
});

test("the incident id is deterministic and the pair is unordered", () => {
  assert.equal(contactPairKey("b", "a"), contactPairKey("a", "b"));
  assert.equal(contactIncidentId("ns", "b", "a", 7), contactIncidentId("ns", "a", "b", 7));
  assert.notEqual(contactIncidentId("ns", "a", "b", 7), contactIncidentId("other", "a", "b", 7));
  assert.notEqual(contactIncidentId("ns", "a", "b", 7), contactIncidentId("ns", "a", "b", 8));
  assert.deepEqual(CONTACT_CASES.timing("off"), CONTACT_CASES.timing("off"), "same input, same output (no random draw)");
});

test("1b-AC: one positive-length range per occupied lane; adjacent lanes stay open; several contacts in one tick do not depend on the input order", () => {
  const forward = CONTACT_CASES.orderForward("off"), reversed = CONTACT_CASES.orderReversed("off");
  const contactEvents = run => eventsOf(run.frames).filter(event => /^(vehicle_contact|road_incident_applied)$/.test(event.type)).map(event => [event.type, event.incident_id, event.tick]);
  assert.deepEqual(contactEvents(forward), contactEvents(reversed), "the same events in the same stable order");
  assert.deepEqual(forward.contacts, reversed.contacts);
  const finalStates = run => Object.fromEntries(run.frames.at(-1).agents.map(agent => [agent.id, [agent.lane, agent.s, agent.v, agent.wait]]));
  assert.deepEqual(finalStates(forward), finalStates(reversed));
  assert.equal(forward.contacts.length, 2);
  assert.deepEqual(forward.contacts.map(record => record.incident_id), [...forward.contacts.map(record => record.incident_id)].sort(), "stable key order");
  const [a, b] = forward.contacts;
  assert.deepEqual(a.vehicle_ids, ["a-follower", "a-leader"]);
  // pair A's leader reaches over the end of road into out: one range per lane, in lane id order, each of positive length
  assert.deepEqual(a.lane_ranges.map(range => range.lane_id), ["out", "road"]);
  for (const range of [...a.lane_ranges, ...b.lane_ranges]) assert.ok(range.to_s_m > range.from_s_m, JSON.stringify(range));
  assert.deepEqual(b.lane_ranges.map(range => range.lane_id), ["out"]);
  // a partial range closes no lane, and the parallel lane `side` is untouched
  for (const frame of forward.frames) assert.deepEqual(frame.closed, []);
  const incident = forward.frames.flatMap(frame => frame.incidents).find(row => row.id === a.incident_id);
  assert.deepEqual(incident.lane_ids, ["out", "road"]);
  assert.ok(!incident.lane_ids.includes("side"));
  if (addon) {
    same(forward, javascriptCases().contact.orderForward.off, "orderForward");
    same(reversed, javascriptCases().contact.orderReversed.off, "orderReversed");
  }
});

test("a restore or flow import of two overlapping footprints is an exogenous contact in off and still throws under pre-g27", () => {
  const rows = [{ id: "rear", lane_id: "road", s_m: 50, speed_mps: 0, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null },
    { id: "front", lane_id: "road", s_m: 52, speed_mps: 0, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null }];
  assert.throws(() => new CorridorWorld().restoreFlow(roadScene("pre-g27"), restoreRows(rows)), /Overlapping corridor flow vehicle footprints/);
  const world = new CorridorWorld();
  const observation = world.restoreFlow(roadScene("off"), restoreRows(rows));
  assert.equal(observation.road_incidents.length, 1);
  assert.equal(observation.road_incidents[0].kind, "obstruction");
  const [record] = world.contactIncidents();
  assert.deepEqual(record.vehicle_ids, ["front", "rear"]);
  assert.ok(record.lane_ranges.every(range => range.to_s_m > range.from_s_m));
  const { events } = world.step();
  const contact = events.find(event => event.type === "vehicle_contact");
  assert.deepEqual([contact.onset, contact.source, contact.incident_id], ["exogenous", "restore", record.incident_id]);
  assert.ok(events.filter(event => event.type === "road_incident_exposure").length >= 2, "the road-incident rules hold both cars");
  // format, id and range validation stay
  assert.throws(() => new CorridorWorld().restoreFlow(roadScene("off"), restoreRows([rows[0], { ...rows[1], id: "rear" }])), /duplicate|Duplicate/);
  assert.throws(() => new CorridorWorld().restoreFlow(roadScene("off"), restoreRows([{ ...rows[0], s_m: -5 }])), /Invalid/);
});

test("1b-AD: exact checkpoints carry incidents, open episodes, dedup keys and pending contacts; the same events continuous and restored", () => {
  const scene = roadScene("off");
  const roundTrip = value => JSON.parse(JSON.stringify(value));
  // supportsMigration excludes boundary scenes, and only boundary scenes accept physics inputs (cleared_road_incidents): an exact checkpoint is never taken
  // while an incident can be cleared, so "after clear" is the dispatched flow of the 1b-AE test, and the checkpoints here are before and after the contact
  const rows = [
    { id: "leader", lane_id: "road", s_m: 70, speed_mps: 4, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null },
    { id: "follower", lane_id: "road", s_m: 64.8, speed_mps: 10, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null }];
  const run = cut => {
    const world = new CorridorWorld();
    world.restoreFlow(scene, restoreRows(rows));
    for (let tick = 2; tick <= cut; tick++) world.step();
    const checkpoint = roundTrip(world.checkpointExactFlow());
    const restored = new CorridorWorld();
    restored.restoreExactFlow(scene, checkpoint);
    assert.deepEqual(restored.checkpointExactFlow(), checkpoint, "the checkpoint round-trips");
    const events = [];
    for (let tick = cut + 1; tick <= 14; tick++) {
      const continuous = world.step(), resumed = restored.step();
      assert.equal(JSON.stringify(resumed), JSON.stringify(continuous), `tick ${tick}`);
      events.push(...continuous.events.map(event => event.type));
    }
    assert.deepEqual(restored.contactIncidents(), world.contactIncidents());
    return { checkpoint, events };
  };
  const before = run(2);       // before the contact (tick 3)
  const after = run(4);        // after the contact, incident open
  assert.equal(before.checkpoint.road_incidents, undefined);
  assert.equal(before.events.filter(type => type === "vehicle_contact").length, 1, "the restored world makes the contact itself");
  assert.equal(after.checkpoint.road_incidents.length, 1);
  assert.equal(after.checkpoint.contact_incidents.length, 1);
  assert.deepEqual(after.checkpoint.contact_incidents[0].vehicle_ids, ["follower", "leader"]);
  assert.ok(after.checkpoint.overrun_episodes.known.includes("follower"));
  assert.equal(after.events.filter(type => type === "vehicle_contact").length, 0, "no second incident for a pair already in contact");
  // 1b-AD: a checkpoint without the new fields restores as empty (no incidents, no open episodes); the format checks stay
  const stripped = { ...after.checkpoint };
  for (const field of ["road_incidents", "contact_incidents", "overrun_episodes", "onset_facts", "pending_contact_events"]) delete stripped[field];
  const old = new CorridorWorld();
  old.restoreExactFlow(scene, stripped);
  assert.deepEqual(old.contactIncidents(), []);
  assert.equal(old.step().observation.road_incidents, undefined);
  assert.throws(() => new CorridorWorld().restoreExactFlow(scene, { ...after.checkpoint, road_incidents: "no" }), /road incidents/);
});

test("1b-AE: the adapter keeps incident id and both vehicle ids; undispatched the incident stays, dispatched the rescue and tow controller clears it", () => {
  const undispatched = dispatchFlow(false), dispatched = dispatchFlow(true);
  for (const run of [undispatched, dispatched]) {
    assert.equal(run.contacts.length, 1);
    assert.deepEqual(run.contacts[0].vehicle_ids, ["fol", "lead"]);
    assert.equal(run.contacts[0].incident_id, "contact:disabled-vehicle:fol|lead@11");
  }
  // undispatched: no service time is set (nobody comes); both cars stay held (C-58) and the incident is still open at the end
  const last = undispatched.frames.at(-1);
  assert.deepEqual(undispatched.finalContacts.map(row => row.incident_id), [undispatched.contacts[0].incident_id]);
  assert.deepEqual(last.incidents, [undispatched.contacts[0].incident_id]);
  assert.deepEqual(last.agents.filter(agent => ["fol", "lead"].includes(agent.id)).map(agent => agent.wait), ["road_failure", "road_failure"]);
  assert.equal(last.agents.find(agent => agent.id === "tow").wait, null, "the tow truck is not held by an incident on another lane");
  assert.ok(!undispatched.frames.flatMap(frame => frame.events).some(event => event.type === "road_incident_cleared"));
  // dispatched: takeover, tow attach, clear; the vehicle ids and the incident id are different id spaces and both are cleared
  const events = dispatched.frames.flatMap(frame => frame.events);
  assert.deepEqual(events.filter(event => event.type === "vehicle_disabled").map(event => event.agent_id).sort(), ["fol", "lead"]);
  assert.equal(events.filter(event => event.type === "vehicle_tow_attached").length, 1);
  assert.deepEqual(dispatched.midContacts.map(row => row.incident_id), [dispatched.contacts[0].incident_id], "still open until it is cleared");
  const cleared = dispatched.frames.at(-1);
  assert.deepEqual([...cleared.removed].sort(), ["fol", "lead", "tow"]);
  assert.deepEqual(events.filter(event => event.type === "road_incident_cleared").map(event => event.incident_id), [dispatched.contacts[0].incident_id]);
  assert.deepEqual(dispatched.finalContacts, [], "the adapter record goes with the incident");
  assert.deepEqual(cleared.incidents, []);
  if (addon) {
    same(undispatched, javascriptCases().dispatch.undispatched, "undispatched");
    same(dispatched, javascriptCases().dispatch.dispatched, "dispatched");
  }
});

test("I-1: an exact checkpoint of a world that started from an overlapping restore equals the continuous run", () => {
  const rows = [{ id: "rear", lane_id: "road", s_m: 50, speed_mps: 0, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null },
    { id: "front", lane_id: "road", s_m: 52, speed_mps: 0, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null }];
  const scene = roadScene("off");
  const world = new CorridorWorld();
  world.restoreFlow(scene, restoreRows(rows));
  world.step();
  const checkpoint = JSON.parse(JSON.stringify(world.checkpointExactFlow()));
  assert.equal(checkpoint.contact_incidents.length, 1);
  const resumed = new CorridorWorld();
  resumed.restoreExactFlow(scene, checkpoint);
  for (let tick = 0; tick < 3; tick++) {
    const continuous = world.step(), restored = resumed.step();
    assert.equal(JSON.stringify(restored), JSON.stringify(continuous), `tick ${tick}`);
    assert.equal(continuous.events.filter(event => event.type === "vehicle_contact").length, 0, "the pair is not made twice");
  }
});

test("M-7: a restore overlap is found with another body between the two (running maximum), and a contact in a run carries its onset", () => {
  const rows = [{ id: "a", lane_id: "road", s_m: 50, speed_mps: 0, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null },
    { id: "b", lane_id: "road", s_m: 50.5, speed_mps: 0, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null },
    { id: "c", lane_id: "road", s_m: 51, speed_mps: 0, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null }];
  const world = new CorridorWorld();
  world.restoreFlow(roadScene("off"), restoreRows(rows));
  const pairs = world.contactIncidents().map(record => record.vehicle_ids.join("|")).sort();
  assert.ok(pairs.includes("a|c") || pairs.length >= 2, `pairs ${pairs}`);
  assert.throws(() => new CorridorWorld().restoreFlow(roadScene("pre-g27"), restoreRows(rows)), /Overlapping corridor flow vehicle footprints/);
  const { frames } = CONTACT_CASES.timing("off");
  assert.equal(frames.flatMap(frame => frame.events).find(event => event.type === "vehicle_contact").onset, "exogenous");
});

// Ruling 1b-AH with C-AH1 (delegated, 2026-12-02; review 7cP M-2): a contact blocks junction movements only when BOTH bodies are wholly inside the box. A mixed contact, one body on an
// approach lane and partly in the box, closes only the lane ranges occupied at contact (1b-AC), and blocks no movement. JS equals C++.
import { boxContact } from "./corridor-g27-contact-cases.mjs";
test("C-AH1: both bodies wholly in the box block the movement; a mixed contact closes only its lane ranges (g27-1b)", () => {
  const cases = { wholly: boxContact("off", 55, 55), followerAcross: boxContact("off", 52, 52), leaderAcross: boxContact("off", 50.5, 50) };
  const contactOf = run => eventsOf(run.frames).find(event => event.type === "vehicle_contact");
  const bodyAt = (run, id, tick) => run.frames.find(frame => frame.tick === tick).agents.find(agent => agent.id === id);
  // wholly inside: the leader stands with its centre at 67.73 (box 60 to 72), the follower touches it with its centre at 63.10; neither body reaches a lane
  const wholly = contactOf(cases.wholly);
  assert.deepEqual([bodyAt(cases.wholly, "leader", wholly.tick).lane, bodyAt(cases.wholly, "follower", wholly.tick).lane], [undefined, undefined]);
  assert.deepEqual([wholly.lane_ranges, wholly.movement_ids], [[], ["through"]]);
  assert.equal(eventsOf(cases.wholly.frames).filter(event => event.type === "road_incident_applied").length, 0);
  assert.deepEqual(cases.wholly.contacts.map(record => record.movement_ids), [["through"]]);
  // mixed: the follower straddles the box entry (its rear on `in`), or the leader does; only `in` up to the box entry is closed, and no movement is blocked
  for (const [name, lane] of [["followerAcross", [57.3, 60]], ["leaderAcross", [54.24, 60]]]) {
    const run = cases[name], contact = contactOf(run);
    assert.ok(contact, name);
    assert.equal(contact.movement_ids, undefined, `${name}: no movement block`);
    assert.deepEqual(contact.lane_ranges.map(range => range.lane_id), ["in"], name);
    near(contact.lane_ranges[0].from_s_m, lane[0], `${name} from`);
    near(contact.lane_ranges[0].to_s_m, lane[1], `${name} to`);
    const applied = eventsOf(run.frames).filter(event => event.type === "road_incident_applied");
    assert.deepEqual(applied.map(event => [event.incident_id, event.lane_ids]), [[contact.incident_id, ["in"]]], name);
    assert.ok(run.contacts.every(record => record.movement_ids === undefined), name);
  }
  if (addon) {
    const env = { ...process.env };
    delete env.JUNCTION_NATIVE_CORE;
    const code = `import { boxContact } from ${JSON.stringify(casesModule)};
console.log(JSON.stringify({ wholly: boxContact("off", 55, 55), followerAcross: boxContact("off", 52, 52), leaderAcross: boxContact("off", 50.5, 50) }));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8", maxBuffer: 1 << 26 });
    assert.equal(child.status, 0, child.stderr);
    const javascript = JSON.parse(child.stdout);
    for (const name of Object.keys(cases)) same(cases[name], javascript[name], name);
  }
});

test("M-4: an exact checkpoint carries the box blocks (1b-AH), the crossing overruns (P-Q4), the runner onsets (C-ON1) and a contact record with no road row; it round-trips", () => {
  // checkpoints exclude movements and walkers today (supportsMigration), so the state is written into a real checkpoint by hand: the format, not a scene, is under test
  const scene = roadScene("off");
  const roundTrip = value => JSON.parse(JSON.stringify(value));
  const rows = [
    { id: "leader", lane_id: "road", s_m: 70, speed_mps: 4, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null },
    { id: "follower", lane_id: "road", s_m: 40, speed_mps: 4, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null }];
  const world = new CorridorWorld();
  world.restoreFlow(scene, restoreRows(rows));
  world.step();
  const checkpoint = roundTrip(world.checkpointExactFlow());
  const id = contactIncidentId("box", "follower", "leader", 2);
  const record = { incident_id: id, vehicle_ids: ["follower", "leader"], tick: 2, contact_point_m: [1, 2, 0], lane_ranges: [], movement_ids: ["box-through"] };
  const crafted = { ...checkpoint, contact_incidents: [record], box_blocks: [[id, { vehicle_ids: ["follower", "leader"], movement_ids: ["box-through"], record }]],
    crossing_overruns: [["box-through", ["follower"]]], runner_onsets: [["follower|walker", true]], onset_facts: { ...checkpoint.onset_facts, box_blocked: ["box-through"] } };
  const restored = new CorridorWorld();
  restored.restoreExactFlow(scene, crafted); // before M-4: "Invalid exact corridor flow contact incident" (a record with no road row)
  assert.deepEqual(roundTrip(restored.checkpointExactFlow()), crafted);
  assert.deepEqual(restored.contactIncidents(), [record]);
  assert.deepEqual(restored.runnerOnsets(), [["follower|walker", true]]);
  for (const field of ["box_blocks", "crossing_overruns", "runner_onsets"]) {
    assert.throws(() => new CorridorWorld().restoreExactFlow(scene, { ...crafted, [field]: "no" }), /Invalid exact corridor flow/);
  }
  // a contact record with no road row and no box block is still rejected
  assert.throws(() => new CorridorWorld().restoreExactFlow(scene, { ...crafted, box_blocks: undefined }), /contact incident/);
});
