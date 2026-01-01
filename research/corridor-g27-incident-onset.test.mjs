// G27 phase 1b, Task 7D, delegated rulings after codex-a-T3c (the reviewer's T3 finding): the onset and the collision count of a road incident.
// C-IN1 (a) the decision traffic labels an incident closure from the same incident state as its closed lanes; (b) the infeasible mark is kept by its
// road incident across a relabel or a temporary mask while that incident is in force. C-IN2: an incident region ahead (no gate in front) is a table 4
// instance on the tick an external input first puts it in force. C-IN3: the closure and the body of one incident are two events with one counting
// key. Also C-58 state (structured pairs), C-R25b (the lane-change target yellow at the local ratio and the half-length front) and C-R12a (no ahead
// reserve in an admission query). Scenes: research/corridor-g27-7d-cases.mjs. Test fixtures, not model values.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { INCIDENT_ONSET_CASES, LANE_CHANGE_RATIO_CASES, LANE_CHANGE_RATIO_PAIRS } from "./corridor-g27-7d-cases.mjs";
import { restoreRows, roadScene } from "./corridor-g27-contact-cases.mjs";
import { canStopBefore } from "./corridor-longitudinal.mjs";
import { collisionCounts, collisionPairs, OVERRUN_TYPES, overrunClass, overrunEpisodes, physicalOverruns } from "./corridor-overrun.mjs";
import { CorridorWorld, gateAheadForTest, newTable4Instance } from "./corridor-world.mjs";

const addon = process.env.JUNCTION_NATIVE_CORE;
const casesModule = new URL("./corridor-g27-7d-cases.mjs", import.meta.url).href;
const DT = 0.1;
const TOL = 1e-8;

// the JavaScript core's frames of a case set, in a child process without the addon (each case, both flags)
const javascript = (() => {
  const cached = new Map();
  return name => {
    if (cached.has(name)) return cached.get(name);
    const env = { ...process.env };
    delete env.JUNCTION_NATIVE_CORE;
    const code = `import * as cases from ${JSON.stringify(casesModule)};
const out = {};
for (const [key, run] of Object.entries(cases[${JSON.stringify(name)}])) out[key] = { off: run("off"), legacy: run("pre-g27") };
console.log(JSON.stringify(out));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8", maxBuffer: 1 << 28 });
    assert.equal(child.status, 0, child.stderr);
    cached.set(name, JSON.parse(child.stdout));
    return cached.get(name);
  };
})();
const frameEvents = frames => frames.flatMap(frame => frame.events.map(event => ({ ...event, tick: frame.observation.tick })));
const overruns = events => events.filter(event => OVERRUN_TYPES.includes(event.type));
const row = event => [event.tick, event.type, event.source, event.reason, event.onset, overrunClass(event.source, event.reason).row, event.collision_key ?? null];
const runs = new Map();
const caseRun = (name, legacy) => {
  const key = `${name}:${legacy}`;
  if (!runs.has(key)) runs.set(key, INCIDENT_ONSET_CASES[name](legacy));
  return runs.get(key);
};

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Units: the tracker (C-IN1 b), the table 4 instance (C-IN2), the counting key (C-IN3)

test("C-IN1 (b): an incident mark is kept across a relabel and a mask while its incident is in force and the car cannot stop; it never transfers", () => {
  const episodes = overrunEpisodes();
  const active = new Set(["X"]);
  const incidentActive = id => active.has(id);
  const gate = "incidentGate:closure#we", body = "leaderWaitReason:road_incident#X", leader = "leaderWaitReason:queue#lead";
  episodes.beginTick(["car"]);
  episodes.beginTick(["car"]); // a previous tick: no longer fresh
  episodes.markInfeasible("car", gate, ["X"], 24);
  episodes.follow("car", gate, false, { stoppable: false, incidentActive });
  assert.equal(episodes.onsetOf("car", gate), "exogenous");
  assert.equal(episodes.incidentMarkTick("car", "X"), 24, "C-IN3a: the tick the mark was created");
  // relabel: the closure is passed, the body of the same incident is the nearest operand
  episodes.follow("car", body, false, { stoppable: false, incidentActive });
  assert.equal(episodes.onsetOf("car", body, "X"), "exogenous");
  // a temporary mask: a leader is nearer and the car cannot stop before it; the mark stays but does not transfer to the leader
  episodes.follow("car", leader, false, { stoppable: false, incidentActive });
  assert.equal(episodes.onsetOf("car", leader), "model", "another constraint");
  assert.equal(episodes.onsetOf("car", "leaderWaitReason:road_incident#Y", "Y"), "model", "another incident");
  assert.equal(episodes.incidentMarkTick("car", "Y"), undefined);
  assert.equal(episodes.onsetOf("car", body, "X"), "exogenous");
  // the car becomes stoppable before its nearest contact: the mark ends, a later crossing is judged on its own (and gets no shared key)
  episodes.follow("car", body, false, { stoppable: true, incidentActive });
  assert.equal(episodes.onsetOf("car", body, "X"), "model");
  assert.equal(episodes.incidentMarkTick("car", "X"), undefined);
  // the incident clears: the mark ends
  episodes.markInfeasible("car", gate, ["X"], 30);
  active.delete("X");
  episodes.follow("car", gate, false, { stoppable: false, incidentActive });
  assert.equal(episodes.onsetOf("car", gate), "model");
  // no operand at all (follow with stoppable true) ends it; a stop ends it
  active.add("X");
  episodes.markInfeasible("car", gate, ["X"], 31);
  episodes.follow("car", undefined, false, { stoppable: true, incidentActive });
  assert.equal(episodes.onsetOf("car", gate), "model");
  episodes.markInfeasible("car", gate, ["X"], 32);
  episodes.follow("car", gate, true, { stoppable: false, incidentActive });
  assert.equal(episodes.onsetOf("car", gate), "model");
  // a mark without incidents keeps the 7B rule: dropped when the operand changes
  episodes.markInfeasible("car", "closedGate:closure#m");
  episodes.follow("car", body, false, { stoppable: false, incidentActive });
  assert.equal(episodes.onsetOf("car", "closedGate:closure#m"), "model");
  // the gate of a lane two incidents close keeps the mark for both bodies
  episodes.markInfeasible("car", gate, ["X", "Z"], 33);
  active.add("Z");
  episodes.follow("car", body, false, { stoppable: false, incidentActive });
  assert.equal(episodes.onsetOf("car", "leaderWaitReason:road_incident#Z", "Z"), "exogenous");
  // review M-1: an incident with a room of its own is judged on it: Z is stoppable on its own room (though the nearest contact is not), X is not
  episodes.follow("car", leader, false, { stoppable: false, incidentActive, incidentStoppable: id => id === "Z" ? true : undefined });
  assert.deepEqual(episodes.incidentMarkOf("car"), ["X"]);
  assert.equal(episodes.onsetOf("car", "leaderWaitReason:road_incident#Z", "Z"), "model");
  assert.equal(episodes.onsetOf("car", body, "X"), "exogenous");
  episodes.follow("car", leader, false, { stoppable: true, incidentActive, incidentStoppable: () => false });
  assert.deepEqual(episodes.incidentMarkOf("car"), ["X"], "its own room, not the nearest term, decides");
  // the exact checkpoint form: [id, key] (no incidents) in `infeasible`, [id, keys, incidents, tick] in `incident_marks`
  episodes.markInfeasible("other", "closedGate:closure#m");
  const snapshot = episodes.snapshot(new Set(["car", "other"]));
  assert.deepEqual(snapshot.infeasible, [["other", "closedGate:closure#m"]]);
  assert.deepEqual(snapshot.incident_marks, [["car", [gate], ["X"], 33]]);
  const restored = overrunEpisodes();
  restored.restoreSnapshot(JSON.parse(JSON.stringify(snapshot)), new Set(["car", "other"]));
  assert.deepEqual(restored.snapshot(new Set(["car", "other"])), snapshot);
  assert.equal(restored.onsetOf("car", body, "X"), "exogenous");
  assert.equal(restored.incidentMarkTick("car", "X"), 33);
});

test("review M-2: a new incident operand joins the live incident mark (its keys and incidents merged, its tick kept)", () => {
  const episodes = overrunEpisodes();
  const incidentActive = () => true;
  episodes.beginTick(["car"]);
  episodes.beginTick(["car"]);
  episodes.markInfeasible("car", "incidentGate:closure#we", ["X"], 10);
  episodes.markInfeasible("car", "leaderWaitReason:road_incident#Y", ["Y"], 12);
  assert.deepEqual(episodes.incidentMarkOf("car"), ["X", "Y"]);
  assert.equal(episodes.incidentMarkTick("car", "Y"), 10, "one live mark, one tick");
  assert.equal(episodes.onsetOf("car", "incidentGate:closure#we"), "exogenous", "the earlier key is kept");
  episodes.follow("car", "leaderWaitReason:road_incident#Y", false, { stoppable: false, incidentActive });
  assert.equal(episodes.onsetOf("car", "leaderWaitReason:road_incident#X", "X"), "exogenous");
  assert.deepEqual(episodes.snapshot(new Set(["car"])).incident_marks, [["car", ["incidentGate:closure#we", "leaderWaitReason:road_incident#Y"], ["X", "Y"], 10]]);
  // a mark without incidents does not touch the incident mark
  episodes.markInfeasible("car", "closedGate:closure#m");
  assert.deepEqual(episodes.incidentMarkOf("car"), ["X", "Y"]);
});

test("review M-3: restored infeasible rows are type-checked", () => {
  const ids = new Set(["car"]);
  const restore = snapshot => overrunEpisodes().restoreSnapshot(snapshot, ids);
  restore({ infeasible: [["car", "closedGate:closure#m"]], incident_marks: [["car", ["k"], ["X"], 3]] });
  for (const bad of [{ infeasible: [["car", 7]] }, { infeasible: [["car"]] }, { infeasible: ["car"] }, { incident_marks: [["car", "k", ["X"], 3]] },
    { incident_marks: [["car", ["k"], [], 3]] }, { incident_marks: [["car", ["k"], [5], 3]] }, { incident_marks: [["car", ["k"], ["X"], 1.5]] },
    { incident_marks: [["car", ["k"], ["X"]]] }, { incident_marks: "x" }]) {
    assert.throws(() => restore(bad), /Invalid overrun episode snapshot/, JSON.stringify(bad));
  }
});

test("C-IN2: an incident region is a table 4 instance only on the first tick an external input puts it in force", () => {
  const operand = { source: "leaderWaitReason", reason: "road_incident", instance: "X", other_id: "X", incident: "X", incidents: ["X"] };
  const motion = (before, contact = []) => ({ onsetFacts: { closed: new Set(), bodies: new Map(), slotZero: new Set(), boxBlocked: new Set(),
    ...(before && { incidents: new Set(before) }) }, onsetNow: { bodies: new Map(), incidents: new Set(["X"]) }, contactIncidentIds: new Set(contact),
  traffic: { incidentClosed: null } });
  assert.equal(newTable4Instance(motion([]), { id: "car" }, operand), true, "its first tick");
  assert.equal(newTable4Instance(motion(["X"]), { id: "car" }, operand), false, "it was in force on the previous tick");
  assert.equal(newTable4Instance(motion(["Y"]), { id: "car" }, operand), true, "another incident existed");
  assert.equal(newTable4Instance(motion([], ["X"]), { id: "car" }, operand), false, "a contact of the model made it (1b-Y): not an external input");
  assert.equal(newTable4Instance(motion(undefined), { id: "car" }, operand), false, "no record of the previous tick");
});

test("C-IN3a: one collision key per incident and live mark; a later collision with the same incident after the mark ended counts on its own", () => {
  const event = (type, source, reason, onset, extra) => ({ type, agent_id: "car", source, reason, onset, physical: true, counts_as_collision: true, ...extra });
  // under one mark (created on tick 24): the closure and the body are one exogenous collision
  const gate = event("closure_overrun", "incidentGate", "closure", "exogenous", { constraint_id: "we", collision_key: "road_incident:X#24" });
  const body = event("road_incident_overrun", "leaderWaitReason", "road_incident", "exogenous", { other_id: "X", constraint_id: "X", collision_key: "road_incident:X#24" });
  assert.deepEqual(collisionCounts([gate, body]), { model: 0, exogenous: 1, total: 1 });
  assert.equal(collisionPairs([gate, body]).size, 1);
  assert.equal(physicalOverruns([gate, body]), 2, "both events are kept (R24)");
  // the mark ended (the car stopped), then it crept into the body: a model collision of its own, not hidden by the exogenous one
  const later = event("road_incident_overrun", "leaderWaitReason", "road_incident", "model", { other_id: "X", constraint_id: "X" });
  assert.deepEqual(collisionCounts([gate, later]), { model: 1, exogenous: 1, total: 2 });
  // a second mark on the same incident is another key
  const again = { ...body, collision_key: "road_incident:X#40" };
  assert.deepEqual(collisionCounts([gate, body, again]), { model: 0, exogenous: 2, total: 2 });
  // without the shared key (several incidents on the lane): the closure counts on its own
  const { collision_key: _, ...plainGate } = gate;
  assert.deepEqual(collisionCounts([plainGate, body]), { model: 0, exogenous: 2, total: 2 });
  // an independent body behind the closure counts on its own
  const stalled = event("stalled_vehicle_overrun", "leaderWaitReason", "disabled_vehicle", "model", { other_id: "stalled" });
  assert.deepEqual(collisionCounts([gate, body, stalled]), { model: 1, exogenous: 1, total: 2 });
  // events without a key keep their pair, both onsets counted as before
  const a = event("queue_overrun", "leaderWaitReason", "queue", "model", { other_id: "lead" });
  assert.deepEqual(collisionCounts([a, { ...a, onset: "exogenous" }]), { model: 1, exogenous: 1, total: 2 });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// World cases

test("an incident closure that appears inside the car's capability distance is one exogenous 1.7b collision with its body (C-IN1, C-IN3: the reviewer's probe)", () => {
  for (const name of ["gate", "gateFirstTick"]) {
    const events = frameEvents(caseRun(name, "off"));
    // gateFirstTick: the closure appears on tick 27, the tick the car crosses the line (C-IN1 a: 1.7b on its first tick, not 1.7a)
    // C-IN3a: one key, the incident and the decision tick of the step that created the mark (the incident's first tick, 25 or 27)
    const closure = 27, body = name === "gate" ? 36 : 35, key = `road_incident:span-loss#${name === "gate" ? 24 : 26}`;
    assert.deepEqual(overruns(events).map(row), [
      [closure, "closure_overrun", "incidentGate", "closure", "exogenous", "1.7b", key],
      [body, "road_incident_overrun", "leaderWaitReason", "road_incident", "exogenous", "1.2", key]], name);
    assert.deepEqual(collisionCounts(events), { model: 0, exogenous: 1, total: 1 }, name);
    assert.equal(physicalOverruns(events, "model"), 0, name);
    // the incident's C-58 exposure follows the body overrun and is covered by the recorded pair (no third event)
    assert.deepEqual(events.filter(event => event.type === "road_incident_exposure").map(event => event.tick), [body + 1], name);
    const legacy = frameEvents(caseRun(name, "pre-g27"));
    assert.deepEqual(overruns(legacy), [], `${name}: pre-g27 has no overrun type`);
    assert.ok(legacy.some(event => event.type === "safety_brake" && event.reason === "closure"), `${name}: pre-g27 clamps`);
  }
  // the first-tick case: the incident is injected on tick 27 itself
  const firstTick = caseRun("gateFirstTick", "off");
  assert.ok(firstTick[26].events.some(event => event.type === "road_incident_applied" && event.incident_id === "span-loss"));
});

test("an incident region ahead with no gate in front is exogenous when it appears inside the capability distance (C-IN2)", () => {
  const events = frameEvents(caseRun("region", "off"));
  assert.deepEqual(overruns(events).map(row), [[9, "road_incident_overrun", "leaderWaitReason", "road_incident", "exogenous", "1.2", "road_incident:span-loss#3"]]);
  assert.deepEqual(collisionCounts(events), { model: 0, exogenous: 1, total: 1 });
  // it could not stop on the incident's first tick (tick 4): 7.2 m at 14 m/s against 24.5 m at 4 m/s2
  assert.equal(canStopBefore(7.2, 14, 4, DT, 0, TOL), false);
  assert.deepEqual(overruns(frameEvents(caseRun("region", "pre-g27"))), []);
});

test("an incident that appears where the car can stop: a move that makes it unstoppable is exogenous (C-IN2a); one that does not, and a leader that leaves, are not", () => {
  // the gate case: east closes with the car 60 m out; it stops before the line and nothing is recorded
  const stoppable = caseRun("gateStoppable", "off");
  assert.deepEqual(overruns(frameEvents(stoppable)), []);
  const last = stoppable.at(-1).observation.agents.find(agent => agent.id === "car");
  assert.ok(Math.hypot(...last.velocity_mps) === 0 && last.lane_id === "west", "held at the line");
  // the rockfall appears far ahead (stoppable), a second report moves it 13 m in front of the car: on the report's tick (14, decided from 13) the car
  // could stop for the old extent (span 30 to 40 m) and cannot for the new one (span 0 to 10 m), both judged from its step-start front and speed
  const movedRun = caseRun("regionStoppable", "off");
  const car13 = movedRun[12].observation.agents.find(agent => agent.id === "car");
  const front13 = car13.s_m + car13.length_m / 2, speed13 = Math.hypot(...car13.velocity_mps);
  assert.equal(canStopBefore(40 + 30 - front13, speed13, 4, DT, 0, TOL), true, "the old extent");
  assert.equal(canStopBefore(40 + 0 - front13, speed13, 4, DT, 0, TOL), false, "the new extent");
  const moved = frameEvents(movedRun);
  assert.deepEqual(overruns(moved).map(row), [[25, "road_incident_overrun", "leaderWaitReason", "road_incident", "exogenous", "1.2", "road_incident:rock#13"]]);
  assert.deepEqual(collisionCounts(moved), { model: 0, exogenous: 1, total: 1 });
  // a report that moves it only to span 20 to 30 m leaves the car able to stop: no activation, and it stops before the rockfall
  const near = caseRun("regionMovedStoppable", "off");
  assert.deepEqual(overruns(frameEvents(near)), []);
  const held = near.at(-1).observation.agents.find(agent => agent.id === "car");
  assert.ok(Math.hypot(...held.velocity_mps) === 0 && held.lane_id === "span" && held.s_m + held.length_m / 2 <= 20 + 1e-9, `stopped before span 20 m (${held.s_m})`);
  // the rockfall has been in force since tick 1; it becomes the car's nearest body only when the leader takes the bypass (tick 14)
  const masked = caseRun("leaderLeaves", "off");
  const lead = masked[13].observation.agents.find(agent => agent.id === "lead");
  assert.equal(lead.lane_id, "bypass");
  assert.deepEqual(overruns(frameEvents(masked)).map(row), [[28, "road_incident_overrun", "leaderWaitReason", "road_incident", "model", "1.2", null]]);
  assert.deepEqual(collisionCounts(frameEvents(masked)), { model: 1, exogenous: 0, total: 1 });
  for (const name of ["gateStoppable", "regionStoppable", "regionMovedStoppable", "leaderLeaves"]) assert.deepEqual(overruns(frameEvents(caseRun(name, "pre-g27"))), [], name);
});

test("two incidents on one lane: the closure names neither, so the closure and each incident count on their own (C-IN3, C-58 state)", () => {
  const events = frameEvents(caseRun("gateTwo", "off"));
  // the closure overrun is exogenous (the closure is new on tick 25 and the car cannot stop); both bodies inherit the mark of the lane's incidents;
  // the second body (slide) is first met by its C-58 exposure, which the pair records do not cover (no pair for a closure two incidents share)
  assert.deepEqual(overruns(events).map(row), [
    [27, "closure_overrun", "incidentGate", "closure", "exogenous", "1.7b", null],
    [36, "road_incident_overrun", "leaderWaitReason", "road_incident", "exogenous", "1.2", "road_incident:span-loss#24"],
    [37, "road_incident_overrun", "leaderWaitReason", "road_incident", "exogenous", "1.2", "road_incident:slide#24"]]);
  assert.deepEqual(collisionCounts(events), { model: 0, exogenous: 3, total: 3 });
  assert.deepEqual(overruns(frameEvents(caseRun("gateTwo", "pre-g27"))), []);
});

test("the incident onset cases: JS equals C++ frame by frame (the gate car is in the centered batch until its exposure)", { skip: !addon && "no native core" }, () => {
  const expected = javascript("INCIDENT_ONSET_CASES");
  for (const name of Object.keys(INCIDENT_ONSET_CASES)) {
    assert.deepEqual(JSON.parse(JSON.stringify({ off: caseRun(name, "off"), legacy: caseRun(name, "pre-g27") })), expected[name], name);
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The exact checkpoint (1b-AD): the incidents in force (C-IN2) and the incident marks (C-IN1 b)

test("C-IN1, C-IN2, C-IN2a, C-IN3a: the exact checkpoint carries the incidents in force, their extents and the incident marks with their ticks; a checkpoint without them restores the road's incidents as existing", () => {
  // the contact scene of 1b-AD (a migrating world takes no road-incident input): the contact makes an incident that is in force when checkpointed
  const rows = [
    { id: "leader", lane_id: "road", s_m: 70, speed_mps: 4, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null },
    { id: "follower", lane_id: "road", s_m: 64.8, speed_mps: 10, start_lane_id: "road", type: "car", tick: 1, desired_mps: 10, wait_reason: null }];
  for (const legacy of ["off", "pre-g27"]) {
    const scene = roadScene(legacy);
    const world = new CorridorWorld();
    world.restoreFlow(scene, restoreRows(rows));
    for (let tick = 2; tick <= 4; tick++) world.step();
    const checkpoint = JSON.parse(JSON.stringify(world.checkpointExactFlow()));
    if (legacy === "pre-g27") {
      assert.equal(checkpoint.onset_facts, undefined);
      continue;
    }
    const incident = checkpoint.road_incidents[0].id;
    assert.deepEqual(checkpoint.onset_facts.incidents, [incident], "the contact's incident was in force at the start of the last tick");
    // C-IN2a: its extent on each lane it occupies, [lane, from, until]
    const [[extentId, spans]] = checkpoint.onset_facts.extents;
    assert.equal(extentId, incident);
    const range = checkpoint.road_incidents[0].lane_ranges.map(({ lane_id, from_s_m, to_s_m }) => [lane_id, from_s_m, to_s_m]);
    assert.deepEqual(spans, range);
    // a carried incident mark (keys, incidents, the tick it was created) round-trips in its own form
    const mark = ["follower", [`leaderWaitReason:road_incident#${incident}`], [incident], 3];
    const carried = { ...checkpoint, overrun_episodes: { ...checkpoint.overrun_episodes, incident_marks: [mark] } };
    const restored = new CorridorWorld();
    restored.restoreExactFlow(scene, carried);
    const again = JSON.parse(JSON.stringify(restored.checkpointExactFlow()));
    assert.deepEqual(again.overrun_episodes.incident_marks, [mark]);
    assert.deepEqual(again.onset_facts, checkpoint.onset_facts);
    // the round trip continues as the original
    const next = (target, ticks) => Array.from({ length: ticks }, () => JSON.parse(JSON.stringify(target.step())));
    const twin = new CorridorWorld();
    twin.restoreExactFlow(scene, checkpoint);
    assert.deepEqual(next(twin, 5), next(world, 5));
    // a checkpoint written without the field: the road's incidents in force are the previous tick's
    const { incidents: _, extents: __, ...oldFacts } = checkpoint.onset_facts;
    const older = new CorridorWorld();
    older.restoreExactFlow(scene, { ...checkpoint, onset_facts: oldFacts });
    assert.deepEqual(older.checkpointExactFlow().onset_facts, checkpoint.onset_facts);
    assert.throws(() => new CorridorWorld().restoreExactFlow(scene, { ...checkpoint, onset_facts: { ...checkpoint.onset_facts, incidents: "x" } }), /onset facts/);
    assert.throws(() => new CorridorWorld().restoreExactFlow(scene, { ...checkpoint, onset_facts: { ...checkpoint.onset_facts, extents: [[incident, [["road", 1]]]] } }), /onset facts/);
    assert.throws(() => new CorridorWorld().restoreExactFlow(scene, { ...carried, overrun_episodes: { ...carried.overrun_episodes, incident_marks: [["follower", "k", [incident], 3]] } }),
      /overrun episode/);
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------------------
// C-R25b and C-R12a

test("C-R25b: the lane-change target yellow uses the zone's local ratio and the target-path front at the half length; JS equals C++", () => {
  const [[s0, t0], [s1, t1], [s2, t2]] = LANE_CHANGE_RATIO_PAIRS;
  const first = (t1 - t0) / (s1 - s0), second = (t2 - t1) / (s2 - s1);
  const off = LANE_CHANGE_RATIO_CASES.go("off"), legacy = LANE_CHANGE_RATIO_CASES.go("pre-g27");
  const events = frameEvents(off);
  const go = events.filter(event => event.type === "yellow_go");
  assert.equal(go.length, 1);
  const [event] = go;
  const before = off.find(frame => frame.observation.tick === event.decision_tick).observation.agents.find(agent => agent.id === "car");
  assert.ok(before.lane_change, "mid lane change");
  // the car's centre (source station) is past 75: the local ratio is the second span's (0.984), not the zone's maximum (1.016) nor 1
  assert.ok(before.s_m > s1);
  assert.ok(Math.abs(event.capability_mps2 - 4 * second) < 1e-12, `${event.capability_mps2}`);
  // its speed on the source path is the cruise the maximum ratio bounds (12 / 1.016); the yellow judges it in the target frame at the local ratio
  assert.ok(Math.abs(event.speed_mps - 12 / first * second) < 1e-9, `${event.speed_mps}`);
  // distance: from the target-path position of the centre plus the half length (not the lane change envelope) to the stop line (100)
  const target = t1 + (before.s_m - s1) * second;
  assert.ok(Math.abs(event.distance_m - (100 - (target + before.length_m / 2))) < 1e-9, `${event.distance_m}`);
  assert.equal(canStopBefore(event.distance_m, event.speed_mps, event.capability_mps2, DT, 0, TOL), false, "it could not stop at capability");
  assert.ok(events.some(item => item.type === "signal_pass" && item.agent_id === "car"));
  assert.deepEqual(overruns(events), []);
  assert.equal(frameEvents(legacy).filter(item => item.type === "yellow_go").length, 0, "pre-g27 has no yellow_go");
  if (addon) assert.deepEqual(JSON.parse(JSON.stringify({ off, legacy })), javascript("LANE_CHANGE_RATIO_CASES").go, "JS equals C++");
});

test("C-R12a: an admission query (a request's hypothetical front) adds no ahead reserve; the vehicle's own query does", () => {
  // the movement m (entry 15, exit 35) into out (35 on), always green; a stopped car in out 7 m from its start leaves 25.3 m of room from the entry:
  // a 4.63 m car needs 24.63 m (exit - entry + its length) without the reserve and 30.96 m with p1 (6.33 m) nearer the entry. Test fixture.
  const motion = { legacy: false, dt: DT, tick: 5, traffic: { closed: new Set(), signals: { g: { state: "green", source: "fixture" } } },
    permits: new Map([["m", { groupId: "g", conflicts: new Set() }]]), reservations: new Map(), crossingMovements: new Set(), blockedCrossings: new Set(),
    occupied: new Map([["out", [{ id: "stopped", from: 7, until: 11.63 }]]]),
    aheadReserve: new Map([["m", [{ id: "p1", distance: 5, lengthWithGap: 6.33 }]]]) };
  const agent = { id: "car", type: "car", speed: 12, position: -4.63 / 2, profile: { length: 4.63, gap: 1.7 },
    route: { parts: [{ offset: 0, end: 15, length: 15, segment: "in" }, { offset: 15, end: 35, length: 20, segment: "box" },
      { offset: 35, end: 135, length: 100, segment: "out" }], transitions: [{ entry: 15, exit: 35, movementId: "m", nextLane: "out" }] } };
  assert.deepEqual(gateAheadForTest(agent, 0, 20, motion), { gap: 15, reason: "downstream_queue" }, "the vehicle's own query counts p1");
  assert.deepEqual(gateAheadForTest(agent, 0, 20, motion, true, undefined, true), { gap: Infinity, reason: null }, "an admission query does not");
  assert.deepEqual(gateAheadForTest(agent, 0, 20, motion, true), { gap: 15, reason: "downstream_queue" }, "entering alone is not an admission");
  // the room itself still binds an admission
  const full = { ...motion, occupied: new Map([["out", [{ id: "stopped", from: 6, until: 10.63 }]]]) };
  assert.deepEqual(gateAheadForTest(agent, 0, 20, full, true, undefined, true), { gap: 15, reason: "downstream_queue" });
  // with no reserve rows ("pre-g27") both queries agree
  const none = { ...motion, aheadReserve: undefined };
  assert.deepEqual(gateAheadForTest(agent, 0, 20, none), gateAheadForTest(agent, 0, 20, none, true, undefined, true));
});
