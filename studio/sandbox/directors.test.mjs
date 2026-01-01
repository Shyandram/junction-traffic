// Traffic directors (G19: flaggers and police, docs/superpowers/specs/2026-11-24-traffic-direction-design.md).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveBehaviourLegacy } from "../../physics/behaviour-legacy.js";
import { approachesOf, canStop, obstructionClusters, perceived, policePhases, policeStand, SIGNAL_CONTROL, stopBrake } from "./directors.js";
import { DT, LATERAL, SandboxWorld, SWING_HOLDS, trailingClosing } from "./engine.js";
import { driverProfile, VEHICLE } from "./profiles.js";
import { bothInZoneKind, contactClass, contactsTotal, distractedWithin, excusedCrossing, pinnedContacts, stopHorizon, T1_SETS, t1Set, t1Zone } from "./regress/director-t1.mjs";
import { goldenOf } from "./regress/golden.mjs";
import { turnOf } from "./rules.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

// Police at a junction is built but not released (Task 12 ruling): these tests opt in with the engine's internal
// allowPolice argument, which no setting, rules patch or worker message reaches.
const INTERNAL = { allowPolice: true };

function world(id, extra = {}) {
  const scene = SCENARIOS.find(item => item.id === id);
  return new SandboxWorld(scene, settingsFor(scene, { seed: 7, maxFrames: 0, ...extra }), INTERNAL);
}

// Places a vehicle of `type` on the route `laneIds` with its centre at path position `s` (junction-keep-clear.test.mjs).
function place(w, type, laneIds, s, speed = 0) {
  const route = w.route(laneIds);
  const before = new Set(w.agents.keys());
  w.spawnAgent(type, route, driverProfile(type, w.settings, w.rng), speed, null);
  const agent = [...w.agents.values()].find(item => !before.has(item.id));
  agent.s = s;
  const pose = route.path.offsetPose(s, agent.d);
  Object.assign(agent, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw });
  return agent;
}

// A vehicle held in a queue (not a parked obstruction to drive around): it stays where it is.
function hold(agent) {
  agent.profile = { ...agent.profile, v0: 0.01 };
  agent.v = 0;
}

const placeCar = (w, lane, s, v = 0) => place(w, "car", [lane], s, v);

// Puts the vehicle's front at path position `front` (body length is sampled per variant, so it is not assumed).
function setFront(agent, front) {
  agent.s = front - agent.length / 2;
  const pose = agent.route.path.offsetPose(agent.s, agent.d);
  Object.assign(agent, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw });
}

const OBSTACLE = SCENARIOS.find(s => s.id === "obstacle");
// The obstacle scene with only the parked truck (zone: eastbound enters at x = −24.25, westbound at x = 34.25).
const SOLO = { ...OBSTACLE, create: s => { const b = OBSTACLE.create(s); b.statics = b.statics.filter(i => i.id === "illegal-truck"); return b; } };

const police = params => ({ directors: { p1: { role: "police", kind: "junction", junction_id: "J1", ...(params ? { params } : {}) } } });

// The test-suite switch, resolved once (Ruling P1b-T2f): tests without an explicit flag run "off" unless it is "pre-g27".
const SWITCH = resolveBehaviourLegacy(undefined);
// Known failures under "off" (G27 1b Task 3, user decision 4, 2026-11-28; census-task-3.md "Known failures"): the test still
// runs and is reported as todo under "off", and is an ordinary test under "pre-g27". 1b must not merge until fixed or the
// user rules again.
const knownOff = id => (SWITCH ? false : `known failure ${id} under "off" (docs/superpowers/research/2026-11-26-g27-p1b-results/census-task-3.md, Known failures ${id})`);
// The flagger approach-contacts gate (T1 contacts summed over the six sets, "g27-1b" pins) is removed from 1b by the user
// decision of 2026-12-01 (flagger and police traffic control are deferred) and Ruling 1b-C; it stays a recorded known
// failure and is reported as todo. The test reads the pinned "off" contact counts, so it does not depend on the switch.
const KNOWN_FLAGGER_APPROACH = 'known failure: flagger approach contacts 12 > none 11 under "off" (user decision 2026-12-01, Ruling 1b-C; docs/superpowers/research/2026-11-26-g27-p1b-results/census-task-3.md, approach-contacts diagnosis); gate returns with the T1 resume';

// The crash trace digest was repinned for G31 (IDM (v/v0)⁴ by multiplication, an ulp-level change); the rest are ef6f6c3's.
// G27 1b (T2): the top-level entries are the "pre-g27" pins; the "g27-1b" block pins the same cases under "off".
test("T4 golden: without directors frames and metrics are byte-identical to ef6f6c3", async () => {
  const { "g27-1b": _off, ...golden } = JSON.parse(readFileSync(new URL("./fixtures/director-golden.json", import.meta.url)));
  void _off;
  assert.deepEqual(await goldenOf(fileURLToPath(new URL("../..", import.meta.url)), { behaviourLegacy: "pre-g27" }), golden);
});
test("T4 golden: without directors frames and metrics are byte-identical to ef6f6c3 (g27-1b)", async () => {
  const golden = JSON.parse(readFileSync(new URL("./fixtures/director-golden.json", import.meta.url)))["g27-1b"];
  const got = await goldenOf(fileURLToPath(new URL("../..", import.meta.url)), { behaviourLegacy: "off" });
  assert.deepEqual(got, golden);
  assert.deepEqual(got["junction-flagger"], got.junction, "the junction has no obstruction, so the flagger changes nothing");
});

test("rules: a director entry replaces whole, null deletes, replaceRules({}) clears", () => {
  const w = world("obstacle");
  w.rules.apply({ directors: { d1: { role: "flagger", kind: "segment", lane_id: "east", params: { gap_s: 3, min_go_s: 5 } } } });
  w.rules.apply({ directors: { d1: { role: "police", kind: "segment", lane_id: "east" } } });
  assert.equal(w.rules.rules.directors.d1.params, undefined);
  w.rules.apply({ directors: { d1: null } }); assert.deepEqual(w.rules.rules.directors, {});
  w.rules.apply({ directors: { d2: { role: "flagger", kind: "segment", lane_id: "east" } } });
  w.rules.replace({}); assert.deepEqual(w.rules.rules.directors, {});
});

test("controlFor without police reads the lamp and keeps each read point's default", () => {
  const w = world("junction");
  assert.equal(w.controlFor("ns").state, w.signalState.ns);
  assert.equal(w.controlFor("ns").source, "signal");
  assert.equal(w.controlFor(undefined, "south-in"), null);
  assert.strictEqual(w.controlFor("ns"), w.controlFor("ns"));   // shared frozen object, no allocation
  // Every read point goes through controlFor: stop lines and movements with a lane, crosswalks with a crosswalk id.
  const calls = { lane: 0, crosswalk: 0 };
  const read = w.directors.controlFor.bind(w.directors);
  w.directors.controlFor = (group, laneId = null, crosswalkId = null) => {
    if (laneId) calls.lane++; if (crosswalkId) calls.crosswalk++;
    return read(group, laneId, crosswalkId);
  };
  for (let i = 0; i < 60 / DT; i++) w.step({ observe: false });
  assert.ok(calls.lane > 0 && calls.crosswalk > 0, JSON.stringify(calls));
  // With no control at all, each read point falls back to its own default: no one waits for a lamp ("unknown" at the
  // stop line), a red movement is permitted (movementPermitted: no control → allowed), pedestrians walk ("green").
  const free = world("junction", { pedestrianScale: 2 });
  free.directors.controlFor = () => null;
  let signalWaits = 0, walking = 0;
  for (let i = 0; i < 90 / DT; i++) {
    free.step({ observe: false });
    for (const a of free.agents.values()) if (a.waitReason === "signal") signalWaits++;
    for (const person of free.pedestrians.values()) if (person.state === "walking") walking++;
  }
  assert.equal(signalWaits, 0); assert.ok(walking > 0);
  const red = [...free.movements.keys()].find(id => free.groupsByMovement.get(id));
  assert.equal(free.movementPermitted({ route: { movementStart: new Map() }, s: 0, length: 4 }, red), true);
  const lamp = world("junction"); lamp.directors.controlFor = () => SIGNAL_CONTROL("red");
  assert.equal(lamp.movementPermitted({ route: { movementStart: new Map() }, s: 0, length: 4 }, red), false);
});

test("trafficControl is no longer a live setting", () => {
  const w = world("obstacle"); w.setLive({ trafficControl: "flagger" });
  assert.equal(w.settings.trafficControl, "none");
});

test("WAITING covers the director wait reasons", () => {
  const w = world("obstacle"); const a = placeCar(w, "east", 100, 0);
  Object.assign(a, { stoppedFor: 10, waitReason: "single_lane_control" }); assert.equal(w.isBlockingObject(a), false);
  a.waitReason = "police"; assert.equal(w.isBlockingObject(a), false);
});

test("without any obstruction, trafficControl flagger is the same world as none", () => {
  const run = trafficControl => {
    const w = world("junction", { trafficControl, maxFrames: 400 });
    for (let i = 0; i < 20 / DT; i++) w.step();
    return [w.toJsonl(), JSON.stringify(w.metrics()), w.rules.describe().directors.length];
  };
  assert.deepEqual(run("flagger"), run("none"));
});

test("T4 obstacle with trafficControl flagger: one merged auto flagger, not in rules", () => {
  const w = world("obstacle", { trafficControl: "flagger" });
  const { directors } = w.rules.describe();
  assert.equal(directors.length, 1);
  const d = directors[0];
  assert.equal(d.id, "auto-east-166"); assert.equal(d.origin, "auto"); assert.equal(d.status, "active");
  const xs = [d.entry_m[0][0], d.exit_m[0][0]].sort((a, b) => a - b);
  assert.ok(Math.abs(xs[0] + 24.25) < 0.05 && Math.abs(xs[1] - 70.225) < 0.05, JSON.stringify(xs));
  assert.equal(d.stands.length, 2);
  assert.deepEqual(w.rules.rules.directors, {});
});

test("T4 lifecycle: none → no flagger; a withdrawn auto flagger stays withdrawn across reset", () => {
  assert.equal(world("obstacle").rules.describe().directors.length, 0);
  const w = world("obstacle", { trafficControl: "flagger" });
  w.rules.apply({ directors: { "auto-east-166": { suppressed: true } } });
  const again = world("obstacle", { trafficControl: "flagger", rules: w.rules.rules });
  assert.equal(again.rules.describe().directors[0].status, "suppressed");
  assert.equal(world("obstacle", { trafficControl: "none", rules: w.rules.rules }).rules.describe().directors.length, 0);
});

test("needs-borrow predicate (R5) on the default obstacle scene", () => {
  const c = obstructionClusters(world("obstacle"), { staticOnly: true });
  assert.deepEqual(c.map(k => [k.lane_id, k.needs_borrow, k.object_ids.length]), [["east", true, 1], ["west", true, 5]]);
  const wide = obstructionClusters(world("obstacle", { laneWidth: 4.2, intrusion: 0.4 }), { staticOnly: true });
  assert.equal(wide.find(k => k.lane_id === "east").needs_borrow, false);
});

test("Review Focus 5: invalid placements are rejected with a reason and the run goes on", () => {
  const j = world("junction");
  j.rules.apply({ directors: { bare: { role: "flagger", kind: "segment", lane_id: "south-in", s_m: 60 } } });
  assert.equal(j.rules.describe().directors[0].reason, "no_obstruction");
  j.addStatic({ id: "box", type: "obstacle", lane_id: "south-in", s_m: 100, lateral_offset_m: 0, length_m: 2, width_m: 2.5 });
  j.rules.apply({ directors: { bare: null, near: { role: "flagger", kind: "segment", lane_id: "south-in", s_m: 100 } } });
  assert.match(j.rules.describe().directors[0].reason, /^(junction|crosswalk)$/);
  for (let i = 0; i < 200; i++) j.step({ observe: false });
  const o = world("obstacle", { trafficControl: "flagger" });
  o.rules.apply({ directors: { u1: { role: "flagger", kind: "segment", lane_id: "west", s_m: 125 } } });
  assert.equal(o.rules.describe().directors.find(d => d.id === "u1").reason, "overlap");
});

test("Review Focus 3: replaceRules({}) mid-run drops user directors, keeps the auto flagger, no contacts", async t => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 900, westRate: 900 });
  w.rules.apply({ directors: { "auto-east-166": { suppressed: true }, u1: { role: "police", kind: "segment", lane_id: "east", s_m: 170 } } });
  for (let i = 0; i < 60 / DT; i++) w.step({ observe: false });
  w.rules.replace({});
  const ids = w.rules.describe().directors.map(d => d.id);
  assert.deepEqual(ids, ["auto-east-166"]);
  await t.test("no contacts after the reset", () => {
    for (let i = 0; i < 60 / DT; i++) w.step({ observe: false });
    assert.equal(w.stats.contacts.minor + w.stats.contacts.severe, 0);
  });
});

// T1 (Task 4 rulings): the gates live in regress/director-t1.mjs; the tuning seeds run here, the held-out seeds
// and the stress rates in director-t1-*.test.mjs (separate files so the runner takes them in parallel). Each set test
// asserts the per-run hard gates and pins its contact counts in fixtures/director-t1-contacts.json.
test("T1 tuning seeds: never both sides go, no contacts between directions, both sides keep moving", t => {
  t.diagnostic(JSON.stringify(t1Set("tuning", "pre-g27")));
});
test("T1 tuning seeds without distraction", t => {
  t.diagnostic(JSON.stringify(t1Set("tuningCalm", "pre-g27")));
});
// Fix round 4 ruling: contacts against "none" are gated on the total over the six sets, obstruction and same-direction
// separately (the set tests above and in director-t1-*.test.mjs keep the pinned per-set counts honest).
test("T1 contacts in the zone, summed over the six sets: no more than without a director", t => {
  const pinned = pinnedContacts();
  assert.deepEqual(Object.keys(pinned).sort(), Object.keys(T1_SETS).sort());
  const total = contactsTotal(pinned);
  t.diagnostic(JSON.stringify(total));
  assert.ok(total.flagger.obstruction <= total.none.obstruction, `obstruction contacts ${JSON.stringify(total)}`);
  assert.ok(total.flagger.same <= total.none.same, `same-direction contacts ${JSON.stringify(total)}`);
  assert.ok(total.flagger.approach <= total.none.approach, `approach contacts ${JSON.stringify(total)}`);
});
test("T1 contacts in the zone, summed over the six sets: no more than without a director (g27-1b)", { todo: KNOWN_FLAGGER_APPROACH }, t => {
  const pinned = pinnedContacts("off");
  assert.deepEqual(Object.keys(pinned).sort(), Object.keys(T1_SETS).sort());
  const total = contactsTotal(pinned);
  t.diagnostic(JSON.stringify(total));
  assert.ok(total.flagger.obstruction <= total.none.obstruction, `obstruction contacts ${JSON.stringify(total)}`);
  assert.ok(total.flagger.same <= total.none.same, `same-direction contacts ${JSON.stringify(total)}`);
  assert.ok(total.flagger.approach <= total.none.approach, `approach contacts ${JSON.stringify(total)}`);
});
test("T1 contacts total: sums each class over every set and refuses a missing set", () => {
  const pinned = pinnedContacts();
  const worse = structuredClone(pinned);
  worse.heldoutCalm.flagger.obstruction += 1 + contactsTotal(pinned).none.obstruction;
  assert.ok(contactsTotal(worse).flagger.obstruction > contactsTotal(worse).none.obstruction);
  const approach = structuredClone(pinned);
  approach.tuning.flagger.approach += 1 + contactsTotal(pinned).none.approach;
  assert.ok(contactsTotal(approach).flagger.approach > contactsTotal(approach).none.approach);
  delete approach.tuning.none.approach;
  assert.throws(() => contactsTotal(approach), /approach missing/);
  delete worse.heldoutCalm;
  assert.throws(() => contactsTotal(worse), /missing/);
});

// Fix round 2 ruling: distracted only when the episode overlaps the stop horizon before the crossing,
// [t − (reaction + v/stopBrake + 1 s), t]; not merely somewhere between the side's close and the crossing.
test("T1 harness: a violation is distracted only when the episode overlaps the stop horizon before the crossing", () => {
  const profile = { reaction: 1.07, b: 3, bMax: 7 };
  const horizon = stopHorizon({ profile, v: 3 }, null);
  assert.ok(Math.abs(horizon - (1.07 + 3 / 3.9 + 1)) < 1e-12); // stopBrake = min(1.3 b, bMax)
  assert.equal(stopHorizon({ profile, v: 3 }, { maxBrake: 2 }), 1.07 + 3 / 2 + 1); // capped by grip
  // The seed-11 rider: episode to 879.85 s, crossing at 879.95 s (attentive at the crossing instant, distracted here).
  assert.equal(distractedWithin({ distractedUntil: 879.85 }, 879.95, horizon), true);
  // An early episode, then an attentive approach: the side closed at 865 s, the episode ended at 870 s, the crossing
  // at 879.95 s. The close-to-crossing window of fix round 1 called this distracted; it is attentive.
  assert.equal(distractedWithin({ distractedUntil: 870 }, 879.95, horizon), false);
  assert.equal(distractedWithin({ distractedUntil: 0 }, 879.95, horizon), false);
});

test("R19 a car already borrowing when its side closes is committed and joins the platoon", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "A");
  const car = placeCar(w, "east", 100, 8);
  while (!car.maneuver?.borrow && w.time < 20) w.step({ observe: false });
  assert.ok(car.maneuver?.borrow && car.s + car.length / 2 < c.stopS(w.route(["east"]), "A"), "precondition: borrowing upstream of the stop position");
  placeCar(w, "west", 60, 0); c.force("closing", "A");
  assert.equal(car.directorCommit, c.serial); assert.ok(c.platoon.has(car.id));
});

test("T6 a car that cannot stop at the changeover joins the platoon; the other side waits for it", () => {
  // Truck-only scene: the westbound (B) stop sits 50 m past the truck, so the car needs no pass of its own.
  const w = new SandboxWorld(SOLO, settingsFor(SOLO, { seed: 7, maxFrames: 0, trafficControl: "flagger", fidelity: "detailed",
    reaction: 0.9, weather: "rain", eastRate: 0, westRate: 0 }));
  const c = w.directors.get("auto-east-166"); c.force("go", "B");
  const west = w.route(["west"]);
  const car = placeCar(w, "west", 50, 13.9); setFront(car, c.stopS(west, "B") - 8);
  placeCar(w, "east", 100, 0);                             // demand on A
  c.force("closing", "B");
  assert.equal(car.directorCommit, c.serial);
  let minAcc = 0, released = null;
  for (let i = 0; i < 30 / DT && released === null; i++) {
    const { events } = w.step({ observe: false }); minAcc = Math.min(minAcc, car.acc);
    if (events.some(e => e.type === "single_lane_phase" && e.permitted_side === "A")) released = w.time;
  }
  assert.ok(released !== null, "A never released");
  assert.ok(!w.agents.has(car.id) || car.s - car.length / 2 > c.exitS(west), "A released before the car left the zone");
  assert.ok(minAcc > -car.profile.b * 1.3, `braked ${minAcc}`);
});

test("T7 placed while a car borrows inside the zone: all_stop until the zone is clear", () => {
  const w = world("obstacle", { eastRate: 900, westRate: 900 });
  while (w.time < 300 && ![...w.agents.values()].some(a => a.maneuver?.borrow && a.s > 150 && a.s < 180)) w.step({ observe: false });
  w.rules.apply({ directors: { u1: { role: "flagger", kind: "segment", lane_id: "east", s_m: 170 } } });
  const c = w.directors.get("u1"); assert.equal(c.state, "all_stop");
  let contacts = 0;
  for (let i = 0; i < 120 / DT; i++) {
    const { events } = w.step({ observe: false }); contacts += events.filter(e => e.type === "contact").length;
    if (events.some(e => e.type === "single_lane_phase" && e.previous === "all_stop")) assert.ok(c.zoneEmpty());
  }
  assert.equal(contacts, 0);
});

test("T9 a wreck in the zone holds the changeover", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "A");
  const wreck = placeCar(w, "east", 200, 0);                         // x = 10: inside the zone
  Object.assign(wreck, { state: "collided", clearAt: 1e9 });
  placeCar(w, "west", 60, 0); c.force("closing", "A");
  const holds = [];
  for (let i = 0; i < 20 / DT; i++) holds.push(...w.step({ observe: false }).events.filter(e => e.type === "director_hold"));
  assert.equal(c.state, "closing"); assert.deepEqual(holds.map(e => e.reason), ["wreck"]);
});

test("Review Focus 2: one-sided demand keeps that side going; no demand does not cycle", () => {
  const w = world("obstacle", { trafficControl: "flagger", westRate: 0 });
  const phases = []; for (let i = 0; i < 300 / DT; i++) phases.push(...w.step({ observe: false }).events.filter(e => e.type === "single_lane_phase"));
  assert.deepEqual(phases.map(e => e.permitted_side), ["A"]);
});

test("stop judgement carries the current acceleration over the reaction time (seed-3 creeping rider)", () => {
  // Seed 3 (distraction off): a rider at 0.69 m/s, 0.85 m short of the stop, reaction 0.77 s, speeding up at 0.5 m/s².
  assert.equal(canStop(0.69, 0.85, 0.77, 3), true);          // constant speed: it would stop (spec §5.6 as written)
  assert.equal(canStop(0.69, 0.85, 0.77, 3, 0.5), false);    // still accelerating through its reaction: it cannot
  assert.equal(canStop(0.69, 0.85, 0.77, 3, -2), true);      // braking already: clamped to the constant-speed form
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "B");
  const rider = place(w, "motorcycle", ["west"], 100, 0.69); setFront(rider, c.stopS(w.route(["west"]), "B") - 0.85);
  rider.profile = { ...rider.profile, reaction: 0.77, b: 3 / 1.3 }; rider.acc = 0.5;   // stopBrake = 1.3·b = 3 m/s²
  placeCar(w, "east", 100, 0); c.force("closing", "B");
  assert.equal(rider.directorCommit, c.serial); assert.ok(c.platoon.has(rider.id));
});

test("a rider beside (not behind) a held car is judged on its own", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "B");
  const stop = c.stopS(w.route(["west"]), "B");
  const car = placeCar(w, "west", 100, 0); setFront(car, stop - 1);
  const rider = place(w, "motorcycle", ["west"], 100, 8); rider.d = -1.4; setFront(rider, stop - 6);
  placeCar(w, "east", 100, 0); c.force("closing", "B");
  assert.ok(!c.platoon.has(car.id)); assert.equal(rider.directorCommit, c.serial, "it cannot stop and nothing is ahead of it");
});

test("no filtering past vehicles in the work segment, released or not; obstructions may still be passed", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "A");
  const stop = c.stopS(w.route(["east"]), "A");
  const car = placeCar(w, "east", 100, 3); setFront(car, stop - 30);
  const rider = place(w, "motorcycle", ["east"], 100, 8); setFront(rider, stop - 40);
  const truck = w.agents.get("illegal-truck");
  assert.equal(c.holdsPass(rider, { agent: car }), true);
  assert.equal(c.holdsPass(rider, { agent: truck }), false);
  setFront(rider, stop - c.params.detect_m - 5);
  assert.equal(c.holdsPass(rider, { agent: car }), false, "outside the work segment the engine's rules apply");
  // A filter past a vehicle begun upstream ends once the rider is in the segment, and the rider gets back in line.
  setFront(rider, stop - 40); rider.d = 0.5;
  rider.maneuver = { type: "filter", target_offset_m: 0.5, reason_agent_id: car.id, borrow: false, passSpeed: 9, clearS: car.s + 5 };
  const ends = w.step({ observe: false }).events.filter(e => e.type === "maneuver_end" && e.agent_id === rider.id);
  assert.deepEqual(ends.map(e => e.outcome), ["work_zone"]); assert.equal(rider.maneuver?.type, "return");
});

test("seed-5 pattern: a driver standing in the oncoming lane is not held in the other side's exit path", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "B");
  const east = w.route(["east"]), stop = c.stopS(east, "A");
  for (const gap of [1, 7.5, 14]) { const q = placeCar(w, "east", 100, 0); hold(q); setFront(q, stop - gap); }
  // Out in the westbound lane beside the queue (a return the standing queue blocked), 50 m short of the stop: held
  // 30 m short of it, so the westbound batch can leave the zone in that lane and stop clear of it.
  const out = placeCar(w, "east", 100, 0); out.d = 2.35; setFront(out, stop - 50);
  out.maneuver = { type: "return", target_offset_m: 0, reason_agent_id: null };
  const constraints = []; c.constrain(out, out.s + out.length / 2, constraints);
  assert.deepEqual(constraints.map(k => [k.reason, +k.gap.toFixed(2)]), [["single_lane_control", 50 - 30 - 0.3]]);
  // Inside the run-out when its side closes: committed, it goes through with that batch rather than stand there.
  c.force("go", "A"); setFront(out, stop - 12); c.force("closing", "A");
  assert.equal(out.directorCommit, c.serial); assert.ok(c.platoon.has(out.id));
  // Still out in the westbound lane, standing behind a westbound vehicle that faces it: it stays committed (that one
  // will move on past it) ...
  const g = c.geometry(east);
  const facing = placeCar(w, "west", 210, 0);
  Object.assign(out, { v: 0, waitFor: facing.id }); c.release(out, g, out.s + out.length / 2);
  assert.ok(c.committed(out) && c.platoon.has(out.id));
  // ... but standing queued behind a held driver of its own side it is a held driver again, out of the batch.
  const queueHead = [...w.agents.values()].find(a => a.route === east && a !== out && !a.static);
  Object.assign(out, { waitFor: queueHead.id }); c.release(out, g, out.s + out.length / 2);
  assert.ok(!c.committed(out)); assert.ok(!c.platoon.has(out.id));
  // Back in its own lane short of the stop (it rejoined the queue): likewise.
  c.force("go", "A"); setFront(out, stop - 12); out.d = 2.35; c.force("closing", "A");
  assert.ok(c.committed(out));
  out.d = 0; w.step({ observe: false });
  assert.ok(!c.committed(out)); assert.ok(!c.platoon.has(out.id));
});

test("the swerve creep does not take a driver past a flagger's stop (spec §7: nothing bypasses the stop)", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0, fidelity: "detailed" });
  const c = w.directors.get("auto-east-166"); c.force("go", "B");
  const stop = c.stopS(w.route(["east"]), "A");
  const car = placeCar(w, "east", 100, 0.3); setFront(car, stop - 0.4);
  car.maneuver = { type: "swerve", target_offset_m: 2.6, reason_agent_id: "illegal-truck", borrow: true, passSpeed: 8, clearS: 176 };
  car.dTarget = 2.6;
  const violations = [];
  for (let i = 0; i < 8 / DT; i++) violations.push(...w.step({ observe: false }).events.filter(e => e.type === "director_violation"));
  assert.deepEqual(violations, []); assert.ok(car.s + car.length / 2 < stop, `front ${car.s + car.length / 2} stop ${stop}`);
});

test("in the work segment only static or collided obstacles may be passed (holdsPass, as obstruction() at junctions)", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "A");
  const stop = c.stopS(w.route(["east"]), "A");
  const stopped = placeCar(w, "east", 100, 0); setFront(stopped, stop - 30);
  Object.assign(stopped, { v: 0, stoppedFor: 30, waitReason: null });
  assert.ok(w.isBlockingObject(stopped), "precondition: the engine would drive round it");
  const rider = place(w, "motorcycle", ["east"], 100, 8); setFront(rider, stop - 40);
  assert.equal(c.holdsPass(rider, { agent: stopped }), true);
  Object.assign(stopped, { state: "collided" });
  assert.equal(c.holdsPass(rider, { agent: stopped }), false);
});

test("stall (a): a batch member short of its entry line, stationary for 10 s, leaves the batch and is held there", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "A");
  const g = c.geometry(w.route(["east"]));
  const rider = place(w, "motorcycle", ["east"], 100, 0); hold(rider); setFront(rider, g.stopS + 0.5); // past the stop, short of the entry
  c.platoon.set(rider.id, ++c.order);
  placeCar(w, "west", 60, 0); c.force("closing", "A");
  rider.stoppedFor = 9.9; w.step({ observe: false }); rider.stoppedFor = 9.9;
  assert.ok(c.platoon.has(rider.id), "kept while stationary < 10 s");
  rider.stoppedFor = 10.1; w.step({ observe: false });
  assert.ok(!c.platoon.has(rider.id)); assert.ok(!c.committed(rider));
  const constraints = []; c.constrain(rider, rider.s + rider.length / 2, constraints);
  assert.deepEqual(constraints.map(k => [k.reason, +k.gap.toFixed(2)]), [["single_lane_control", +(g.entryS - g.stopS - 0.5 - 0.3).toFixed(2)]]);
});

test("crossings in one step and a judgement's batch order are sorted by vehicle ID (plan: 同時發生的事以車輛 ID 排序)", () => {
  // Spawned motorcycle first, car second: by ID the car ("car-…") comes first.
  const setup = () => {
    const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
    const c = w.directors.get("auto-east-166"); c.force("go", "B");
    const stop = c.stopS(w.route(["west"]), "B");
    const rider = place(w, "motorcycle", ["west"], 100, 10); rider.d = -1.3; setFront(rider, stop - 0.7);
    const car = place(w, "car", ["west"], 100, 10); car.d = 0.5; setFront(car, stop - 0.7);
    placeCar(w, "east", 100, 0);
    return { w, c, rider, car };
  };
  let { w, c, rider, car } = setup();
  assert.ok(rider.uid < car.uid && car.id < rider.id, "precondition: spawn order and ID order differ");
  const steps = [0, 1, 2].map(() => w.step({ observe: false }).events.filter(e => e.type === "single_lane_enter").map(e => e.agent_id));
  assert.deepEqual(steps.filter(list => list.length), [[car.id, rider.id]], "both cross in one step, car first");
  ({ w, c, rider, car } = setup());
  for (const a of [rider, car]) setFront(a, c.stopS(w.route(["west"]), "B") - 4);
  c.force("closing", "B");
  assert.ok(c.platoon.get(car.id) < c.platoon.get(rider.id), JSON.stringify([...c.platoon]));
});

test("a filter whose vehicle has left also ends in the work segment", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "A");
  const rider = place(w, "motorcycle", ["east"], 100, 6); setFront(rider, c.stopS(w.route(["east"]), "A") - 40); rider.d = 0.5;
  rider.maneuver = { type: "filter", target_offset_m: 0.5, reason_agent_id: "east-gone", borrow: false, passSpeed: 9, clearS: rider.s };
  const ends = w.step({ observe: false }).events.filter(e => e.type === "maneuver_end" && e.agent_id === rider.id);
  assert.deepEqual(ends.map(e => e.outcome), ["work_zone"]); assert.equal(rider.maneuver?.type, "return");
});

test("a driver out in the oncoming lane: held short of the run-out; the far side's batch fits beside it; no release into a blocked exit", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "B");
  const east = w.route(["east"]), stop = c.stopS(east, "A");
  // Its own queue beside it, so it cannot get back in.
  for (const gap of [24, 30.5, 37]) { const q = placeCar(w, "east", 100, 0); hold(q); setFront(q, stop - gap); }
  const out = placeCar(w, "east", 100, 0); out.d = 2.35; setFront(out, stop - 32);
  out.maneuver = { type: "return", target_offset_m: 0, reason_agent_id: null };
  const constraints = []; c.constrain(out, out.s + out.length / 2, constraints);
  assert.deepEqual(constraints.map(k => [k.reason, +k.gap.toFixed(2)]), [["single_lane_control", 1.7]]);
  // A borrower past this zone's own obstruction is held at the stop as usual (R19 territory, not the run-out).
  out.maneuver = { type: "swerve", target_offset_m: 2.35, reason_agent_id: "illegal-truck", borrow: true };
  const plain = []; c.constrain(out, out.s + out.length / 2, plain);
  assert.deepEqual(plain.map(k => +k.gap.toFixed(2)), [31.7]);
  out.maneuver = { type: "return", target_offset_m: 0, reason_agent_id: null };
  // Westbound released with that car waiting: once the westbound batch would fill the room beside it (room for one
  // more car kept for a late commit), westbound closes; while that batch is out the car's hold point recedes.
  c.force("go", "B"); c.goSince -= c.params.min_go_s; // the reason as it stands once min_go_s is over (invariant)
  const g = c.geometry(east), room = g.entryS - (out.s + out.length / 2), car = 4.5 + 2.2;
  assert.ok(Math.abs(c.runoutRoom("B") - room) < 1e-9);
  c.batchLength = room - car - 0.01; assert.notEqual(c.changeReason(), "runout");
  c.batchLength = room - car; assert.equal(c.changeReason(), "runout");
  c.batchLength = 40; assert.ok(Math.abs(c.outHoldS(g) - (g.entryS - 40 - car)) < 1e-9);
  const held = []; c.constrain(out, out.s + out.length / 2, held);
  assert.deepEqual(held.map(k => [k.reason, k.gap]), [["single_lane_control", -0.3]], "past the receded point: it stops where it is");
  // Its own side released: it moves on (with its queue, or through the zone in the lane it is in).
  c.force("go", "A"); const go = []; c.constrain(out, out.s + out.length / 2, go); assert.deepEqual(go, []);
  // With it standing 12 m short of the stop (no room for a westbound batch), the next release is eastbound again.
  setFront(out, stop - 12); c.lastServed = "A";
  hold(placeCar(w, "west", 60, 0));
  assert.ok(c.runoutRoom("B") < 2 * car); assert.equal(c.pick(), "A");
});

test("stall (b): a rider wedged against the cone taper inside the zone gets free (gated anti-wedge nudge)", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0, fidelity: "detailed" });
  const c = w.directors.get("auto-east-166"); c.force("go", "B");
  const rider = place(w, "motorcycle", ["west"], 123.74, 0); rider.d = 0.22; setFront(rider, 123.74 + rider.length / 2);
  rider.dTarget = 0.22;
  assert.ok(c.bodyInZone(rider));
  placeCar(w, "east", 100, 0); c.platoon.set(rider.id, ++c.order); c.force("closing", "B");
  for (let i = 0; i < 40 / DT && w.agents.has(rider.id) && c.bodyInZone(rider); i++) w.step({ observe: false });
  assert.ok(!w.agents.has(rider.id) || !c.bodyInZone(rider), `still at s ${rider.s.toFixed(2)} d ${rider.d.toFixed(2)} ${rider.waitReason}`);
});

test("no passing in the work segment: a rider beside the queue follows the vehicle ahead of it, whatever its offset", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "B");
  const g = c.geometry(w.route(["west"]));
  const car = placeCar(w, "west", 100, 2); car.d = 1.2; setFront(car, g.entryS + 30);
  const rider = place(w, "motorcycle", ["west"], 100, 6); rider.d = -1.0; setFront(rider, g.entryS + 26);
  w.step({ observe: false });
  const follow = []; c.constrain(rider, rider.s + rider.length / 2, follow);
  const queue = follow.find(k => k.by === car.id);
  assert.ok(queue && queue.reason === "queue", JSON.stringify(follow));
  assert.ok(Math.abs(queue.gap - ((car.s - car.length / 2) - (rider.s + rider.length / 2))) < 1e-9);
  // Fix round 2 ruling: only a body inside the work segment (entry to exit line); §101-I-1 covers 道路施工地段, not the
  // approach queue, where the engine's own rules apply (seeds 4 and 9: a car beside a rider on the approach was held
  // behind it, and the rider's pass was refused for the car beside it).
  setFront(car, g.entryS - 1); setFront(rider, g.entryS - 4); w.step({ observe: false });
  const approach = []; c.constrain(rider, rider.s + rider.length / 2, approach);
  assert.ok(!approach.some(k => k.by === car.id), JSON.stringify(approach));
  setFront(rider, g.stopS - c.params.detect_m - 10); setFront(car, g.stopS - c.params.detect_m - 4); w.step({ observe: false });
  const outside = []; c.constrain(rider, rider.s + rider.length / 2, outside);
  assert.ok(!outside.some(k => k.by === car.id));
});

// Fix round 2 ruling: the wedge test covers the approach, from the stop position to the exit line, and is the one test
// of wedged() (the engine's anti-wedge nudge) and unstick(). The seed-4 rider: front 0.46 m past the stop position,
// waiting ("queue") for cone-1, stationary.
function wedgedRider(w, c, frontPastStop = 0.46) {
  const g = c.geometry(w.route(["west"]));
  const rider = place(w, "motorcycle", ["west"], 100, 0); hold(rider); rider.d = -1.89; setFront(rider, g.stopS + frontPastStop);
  Object.assign(rider, { waitReason: "queue", waitFor: "cone-1", stoppedFor: 10.1 });
  return { rider, g };
}

test("the wedge test covers the approach: stop position to exit line, stopped ≥ 10 s by a static object", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166");
  const { rider, g } = wedgedRider(w, c);
  assert.ok(rider.s + rider.length / 2 < g.entryS);
  assert.equal(c.wedged(rider), true);
  assert.equal(w.directors.wedged(rider), true);
  rider.stoppedFor = 9.9; assert.equal(c.wedged(rider), false);
  rider.stoppedFor = 10.1; rider.waitReason = "blocked"; rider.waitFor = null; assert.equal(c.wedged(rider), true);
  rider.waitReason = "queue"; rider.waitFor = placeCar(w, "west", 60, 0).id; assert.equal(c.wedged(rider), false); // a vehicle: a queue
  rider.waitFor = "cone-1";
  setFront(rider, g.stopS - 1.1); assert.equal(c.wedged(rider), false); // short of the stop position: the director's hold
  setFront(rider, g.exitS + rider.length + 0.1); assert.equal(c.wedged(rider), false); // its tail past the exit line
});

test("unstick() drops a wedged batch member, past the entry line too, and takes it back only once it moves", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "B");
  const { rider, g } = wedgedRider(w, c, 3); // past the entry line, in the zone
  const front = () => rider.s + rider.length / 2;
  assert.ok(front() > g.entryS);
  c.platoon.set(rider.id, ++c.order);
  c.unstick(rider, g, front());
  assert.ok(!c.platoon.has(rider.id), "wedged in the zone: dropped");
  c.unstick(rider, g, front());
  assert.ok(!c.platoon.has(rider.id), "still wedged and released: not taken back");
  rider.v = 1; rider.stoppedFor = 0; c.unstick(rider, g, front());
  assert.ok(c.platoon.has(rider.id), "moving again on its released side: back in the batch");
});



// Fix round 3 invariants (ruled): a go shorter than a reaction time manufactures violations (stress 1500/600 seed 1 and
// held-out calm 14: released, then closed within 0.05–0.75 s).
test("invariant: no go closes before min_go_s, except by force", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166");
  const east = w.route(["east"]), stop = c.stopS(east, "A");
  for (const gap of [24, 30.5, 37]) { const q = placeCar(w, "east", 100, 0); hold(q); setFront(q, stop - gap); }
  const out = placeCar(w, "east", 100, 0); out.d = 2.35; setFront(out, stop - 32);
  out.maneuver = { type: "return", target_offset_m: 0, reason_agent_id: null };
  c.force("go", "B");
  c.batchLength = 80; // the run-out is full
  assert.equal(c.changeReason(), null, "inside min_go_s: no close");
  c.goSince = w.time - c.params.min_go_s + 0.05; assert.equal(c.changeReason(), null);
  c.goSince = w.time - c.params.min_go_s; assert.equal(c.changeReason(), "runout");
  c.goSince = w.time; c.force("closing", "B"); assert.equal(c.state, "closing", "force still closes at once");
});

test("invariant: pick() never releases a side that would close at once; it holds instead", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166");
  const east = w.route(["east"]), stop = c.stopS(east, "A");
  // An eastbound car standing out in the oncoming lane 3 m short of the stop: no run-out room for a westbound batch.
  const out = placeCar(w, "east", 100, 0); hold(out); out.d = 2.35; setFront(out, stop - 3);
  out.maneuver = { type: "return", target_offset_m: 0, reason_agent_id: null };
  hold(placeCar(w, "west", 60, 0));
  assert.ok(c.runoutRoom("B") <= 4.5 + 2.2);
  c.lastServed = "A";
  assert.equal(c.pick(), "A", "the side with room is released");
  // A westbound car out of its lane 3 m short of its own stop as well: each side's exit is blocked by the other's
  // driver; neither side may go, and the director holds.
  const west = w.route(["west"]);
  const back = placeCar(w, "west", 100, 0); hold(back); back.d = 2.35; setFront(back, c.stopS(west, "B") - 3);
  back.maneuver = { type: "return", target_offset_m: 0, reason_agent_id: null };
  assert.equal(c.closesAtOnce("A"), "runout"); assert.equal(c.closesAtOnce("B"), "runout");
  assert.equal(c.pick(), null);
});

// Fix round 4 ruling: the moving-away exemption with the swing bound (engine.js trailingClosing) [derived]; fix round 5
// bounds the pass's own schedules [選擇] (seed 3 is a standing start and still clears).
// Stress 1200 seed 3 at 600 s: rider east-57 (moving left to 1.5) and rider east-155 beside its rear half.
const EAST_57 = { type: "motorcycle", length: 1.804050275305286, width: 0.7, d: -0.9, v: 0, vd: 0, profile: { a: 2.139176398461685 } };
const EAST_155 = { d: -1.8276015214763393, halfLat: 0.35, halfLon: 0.9055355677166954, ds: -0.3097380691852831 };
const trailingGap = (mover, object) => mover.d - mover.width / 2 - (object.d + object.halfLat);

test("moving-away exemption: the seed-3 rider beside the rear half is clear of the dynamic swing bound", () => {
  const gap = trailingGap(EAST_57, EAST_155);
  assert.ok(Math.abs(gap - 0.2276) < 1e-3);
  const closing = trailingClosing(EAST_57, EAST_155, 1.5);
  assert.ok(closing > 0 && closing < gap, `closing ${closing}`);
  // The static 35° bound (½ L sin 35°) would refuse it: it overstates the swing at a standing start.
  assert.ok(EAST_57.length / 2 * Math.sin(Math.atan(0.7)) > gap);
  // Beside the front half only (the seed-3 car and rider at 320 s, gap 0.243 m): over the pass's own schedules the rear
  // reaches it only after the car has advanced and moved off, so it clears (a creep-then-go schedule would not: the
  // diagnostic below); a neighbour wholly behind the body gives 0.
  assert.ok(trailingClosing({ type: "car", length: 4.62, width: 1.78, d: 0.242, v: 0, vd: 0, profile: { a: 2, b: 2.4, bMax: 8 } },
    { d: -1.241, halfLat: 0.35, halfLon: 0.93, ds: 1.04 }, 1.54) < 0.243);
  assert.equal(trailingClosing(EAST_57, { ...EAST_155, ds: -EAST_57.length / 2 - EAST_155.halfLon - 0.01 }, 1.5), 0);
});

test("moving-away exemption: a stationary neighbour beside the rear half closer than the bound still refuses the pass", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "A");
  const stop = c.stopS(w.route(["east"]), "A");
  const mover = place(w, "motorcycle", ["east"], 100, 0); hold(mover); mover.d = -0.9; setFront(mover, stop - 0.86);
  const side = place(w, "motorcycle", ["east"], 100, 0); hold(side); side.d = -1.83; setFront(side, stop - 0.86 - 0.31);
  let call = null;
  const original = w.passOption.bind(w);
  w.passOption = (agent, blocking, neighbors, queueAtRed) => {
    if (agent === mover && !call) call = { blocking, neighbors: neighbors.map(item => ({ ...item })), queueAtRed };
    return original(agent, blocking, neighbors, queueAtRed);
  };
  for (let i = 0; i < 5 && !call; i++) w.step({ observe: false });
  assert.ok(call, "the mover considered a pass around the truck");
  const result = neighbour => original(mover, call.blocking, call.neighbors.map(item => item.agent === side ? { ...item, ...neighbour } : item), call.queueAtRed);
  const beside = call.neighbors.find(item => item.agent === side);
  const gapNow = mover.d - mover.width / 2 - (beside.d + beside.halfLat);
  assert.ok(gapNow > trailingClosing(mover, beside, 1.5) && gapNow < 0.25, `gap ${gapNow}`);
  assert.ok(result({}).maneuver, "clear of the bound: the pass is taken");
  // Closer than the bound (0.10 m from the body edge): refused.
  const closer = { d: mover.d - mover.width / 2 - 0.10 - beside.halfLat };
  assert.ok(0.10 < trailingClosing(mover, { ...beside, ...closer }, 1.5));
  assert.ok(!result(closer).maneuver, "inside the bound: still refused");
});

// Fix round 5 (review): the swing bound must hold under any longitudinal schedule the engine allows, braking included.
// swingActual drives the engine's own lateral law (engine.js integrate(): LATERAL caps, shuffle, ramp, crab yaw about
// the centre) for a mover passing toward `target` with a stationary neighbour on the side being left, and returns the
// largest intrusion of the mover's outline past its starting trailing edge at any station beside the neighbour.
const VEH = { car: { length: 4.5, width: 1.85, a: 1.8, b: 2.4, bMax: 8 }, motorcycle: { length: 1.95, width: 0.75, a: 2.6, b: 3.2, bMax: 7 } };
function swingActual(mover, object, target, schedule, shuffle, seconds = 10) {
  const kind = mover.type === "motorcycle" ? "motorcycle" : "other";
  const halfL = mover.length / 2, halfW = mover.width / 2, toward = target > mover.d ? 1 : -1, range = Math.abs(target - mover.d);
  const lo = object.ds - object.halfLon, hi = object.ds + object.halfLon;
  let v = mover.v, vd = (mover.vd ?? 0) * toward, x = 0, moved = 0, worst = 0;
  const outline = [];
  for (let i = 0; i <= 40; i++) outline.push([-halfL + i * mover.length / 40, -halfW]);
  for (let i = 1; i <= 10; i++) outline.push([-halfL, -halfW + i * mover.width / 10], [halfL, -halfW + i * mover.width / 10]);
  for (let step = 0; step * DT < seconds; step++) {
    const a = schedule(step * DT, v);
    const next = Math.max(0, v + a * DT);
    x += (v + next) / 2 * DT;
    v = Math.abs(next) < 1e-3 ? 0 : next;
    let maxLat = v < LATERAL.minV ? 0 : Math.min(LATERAL.cap[kind], v * LATERAL.ratio[kind]);
    if (shuffle) maxLat = Math.max(maxLat, LATERAL.shuffle[kind]);
    const desired = Math.min(maxLat, Math.max(-maxLat, (range - moved) * LATERAL.gain));
    vd += Math.min(LATERAL.ramp * DT, Math.max(-LATERAL.ramp * DT, desired - vd));
    moved += vd * DT;
    const psi = Math.atan2(vd, Math.max(v, LATERAL.crabV)), c = Math.cos(psi), sn = Math.sin(psi);
    for (const [u, l] of outline) {
      const along = x + u * c - l * sn;
      if (along < lo || along > hi) continue;
      worst = Math.max(worst, -halfW - (moved + u * sn + l * c));
    }
    if (x - halfL - 0.5 > hi) break;
  }
  return worst;
}

// Fix round 5 ruling [選擇]: trailingClosing bounds the pass's own control schedules — a constant acceleration (0, 0.5,
// 1.3 a) held for SWING_HOLDS seconds, then −b or −bMax to a stop — not every schedule (engine.js comment: the rear swing
// is integrate()'s centre-pivot yaw; a true bound starves the road). Asserted over exactly those schedules, with the
// independent swingActual geometry; the wider grid below is a reported diagnostic of the exceedances, not asserted.
test("swing bound: an upper bound over the pass's own schedules (hold, then −b or −bMax to a stop)", t => {
  let excess = -Infinity, worstCase = null, cases = 0;
  for (const type of ["car", "motorcycle"]) {
    const size = VEH[type], kind = type === "motorcycle" ? "motorcycle" : "other";
    const profile = { a: size.a, b: size.b, bMax: size.bMax };
    for (const accel of [0, 0.5, 1.3 * size.a]) for (const hold of SWING_HOLDS) for (const brake of Number.isFinite(hold) ? [size.b, size.bMax] : [0])
      for (const v0 of [0, 1, 2, 3, 4, 5, 6]) for (const vd0 of [0, LATERAL.cap[kind], -0.3]) for (const shuffle of [false, true])
        for (const ds of [-size.length / 2 - 0.4, -size.length / 4, 0, size.length / 4]) {
          const mover = { type, length: size.length, width: size.width, d: 0, v: v0, vd: vd0, profile };
          const object = { ds, halfLon: 0.9 };
          const actual = swingActual(mover, object, 2.0, (time, v) => time < hold ? accel : v > 0 ? -brake : 0, shuffle);
          const bound = trailingClosing(mover, object, 2.0);
          cases++;
          if (actual - bound > excess) { excess = actual - bound; worstCase = { type, v0, vd0, shuffle, ds, accel, hold, brake, bound, actual }; }
        }
  }
  t.diagnostic(JSON.stringify({ cases, maxExcess: excess, worstCase }));
  assert.ok(excess <= 1e-9, `bound below the actual closing: ${JSON.stringify(worstCase)}`);
});

test("swing bound (diagnostic, not asserted): exceedances over other schedules, the review's cases and the seed-3 creep", t => {
  // The review's braking cases (car 4.5 × 1.8 m, neighbour 1.5 m behind the centre, hold 0.3 s then −2 / −3 / −4).
  const review = [];
  const object = { ds: -1.5, halfLon: 1.0 };
  for (const v0 of [3, 4]) for (const brake of [-2, -3, -4]) {
    const mover = { type: "car", length: 4.5, width: 1.8, d: 0, v: v0, vd: 0, profile: { a: 2, b: 2.4, bMax: 8 } };
    review.push({ v0, brake, bound: trailingClosing(mover, object, 2.5), actual: swingActual(mover, object, 2.5, (time, v) => time < 0.3 ? 0 : v > 0 ? brake : 0, false) });
  }
  // The seed-3 car beside the front half (gap 0.243 m): creep below minV until the rider is beside the rear, then go.
  const car = { type: "car", length: 4.62, width: 1.78, d: 0.242, v: 0, vd: 0, profile: { a: 2, b: 2.4, bMax: 8 } };
  const rider = { d: -1.241, halfLat: 0.35, halfLon: 0.93, ds: 1.04 };
  let creep = 0;
  for (const until of [0.5, 1, 1.5, 2, 2.4]) {
    let gone = 0;
    const schedule = (time, v) => gone < until ? (gone += v * DT, v < 0.19 ? 0.5 : 0) : 2.6;
    creep = Math.max(creep, swingActual(car, rider, 1.54, (time, v) => { const a = schedule(time, v); return gone < until ? Math.min(a, (0.19 - v) / DT) : a; }, false, 20));
  }
  // The wider grid: off-grid holds, partial braking, brake-then-accelerate and seeded piecewise-random schedules.
  let seed = 12345;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let excess = -Infinity, worstCase = null, cases = 0;
  for (const type of ["car", "motorcycle"]) {
    const size = VEH[type], kind = type === "motorcycle" ? "motorcycle" : "other";
    const profile = { a: size.a, b: size.b, bMax: size.bMax }, top = 1.3 * size.a;
    const schedules = [];
    const add = (label, fn) => { fn.label = label; schedules.push(fn); };
    for (const accel of [0, 0.5, top]) {
      add(`a ${accel}`, () => accel);
      for (const hold of [0, 0.05, 0.25, 0.33, 0.5, 0.77, 1]) for (const brake of [-size.b, -size.bMax, -size.b / 2])
        add(`a ${accel} for ${hold} s then ${brake}`, (time, v) => time < hold ? accel : v > 0 ? brake : 0);
      add(`a ${accel}, -bMax 0.6-0.9 s, then max`, (time, v) => time < 0.6 ? accel : time < 0.9 ? -size.bMax : top);
    }
    for (let i = 0; i < 40; i++) {
      const pieces = Array.from({ length: 40 }, () => -size.bMax + random() * (size.bMax + top));
      add(`random ${i}`, time => pieces[Math.min(39, Math.floor(time / 0.25))]);
    }
    for (const v0 of [0, 1, 2, 3, 4, 5, 6]) for (const vd0 of [0, LATERAL.cap[kind], -0.3]) for (const shuffle of [false, true])
      for (const ds of [-size.length / 2 - 0.4, -size.length / 4, 0, size.length / 4]) for (const schedule of schedules) {
        const mover = { type, length: size.length, width: size.width, d: 0, v: v0, vd: vd0, profile };
        const object = { ds, halfLon: 0.9 };
        const actual = swingActual(mover, object, 2.0, schedule, shuffle);
        const bound = trailingClosing(mover, object, 2.0);
        cases++;
        if (actual - bound > excess) { excess = actual - bound; worstCase = { type, v0, vd0, shuffle, ds, schedule: schedule.label, bound, actual }; }
      }
  }
  t.diagnostic(JSON.stringify({ review, seed3CarCreep: { gap: 0.243, bound: trailingClosing(car, rider, 1.54), actual: creep },
    grid: { cases, maxExcess: excess, worstCase } }));
});

// Fix round 4 ruling: both directions in the zone only through a violator's body, the violator having crossed after the
// other side's release (bad releases 0), is the violation's, not a director failure. Held-out seed 9 (round 2 tree):
// westbound released at 490.05 s, west-67 in the zone from 492.70 s, east-44 across the closed A stop at 493.30 s, its
// body in the zone from 494.05 s.
test("T1 harness: both-in-zone owed solely to a violator that crossed after the other side's release is the violation's", () => {
  assert.equal(excusedCrossing(493.30, 490.05), true);
  assert.equal(excusedCrossing(489.00, 490.05), false, "crossed before the other side's release: no excuse");
  assert.equal(excusedCrossing(493.30, null), false, "the other side not released");
  const excused = new Set(["east-44"]);
  assert.equal(bothInZoneKind([{ id: "west-67", side: "B" }], excused), null);
  assert.equal(bothInZoneKind([{ id: "west-67", side: "B" }, { id: "east-44", side: "A" }], excused), "violation");
  assert.equal(bothInZoneKind([{ id: "west-67", side: "B" }, { id: "east-44", side: "A" }, { id: "east-45", side: "A" }], excused),
    "director", "a lawful eastbound body in the zone as well");
  assert.equal(bothInZoneKind([{ id: "west-67", side: "B" }, { id: "east-44", side: "A" }], new Set()), "director", "not excused");
});

// --- Task 5: compliance details, events, observation and metrics ---------------------------------------------

// The T1 run settings (spec §9 T1): the automatic flagger, 900 veh/h each way, detailed drivers.
const T1 = { eastRate: 900, westRate: 900, fidelity: "detailed", trafficControl: "flagger" };

test("T2 aggressive drivers stop: every entry against the flagger was committed and could not stop", t => {
  // Completions against "none" per seed, reported, not gated (controller ruling: the seed-2 stall is the parked
  // engine lateral-kinematics goal's residual, the wedge blockers being riders). Also report-only (Tasks 5+6 review
  // carry): per seed, contacts between the two directions in the zone (opposing) and on the approaches (approach),
  // classed as in T1 (contactClass), under the flagger and under "none".
  const completed = {}, contacts = {};
  const count = (w, zone, events, tally) => {
    for (const e of events) if (e.type === "contact") { const kind = contactClass(w, zone, e); if (kind === "opposing" || kind === "approach") tally[kind]++; }
  };
  for (const seed of [1, 2, 3, 5, 7, 11]) {
    const none = world("obstacle", { ...T1, seed, aggressiveShare: 1, distractionRate: 0, trafficControl: "none" });
    const noneZone = t1Zone(none, seed, "none"), noneTally = { opposing: 0, approach: 0 };
    for (let i = 0; i < 600 / DT; i++) count(none, noneZone, none.step({ observe: false }).events, noneTally);
    const w = world("obstacle", { ...T1, seed, aggressiveShare: 1, distractionRate: 0 });
    const zone = w.directors.get("auto-east-166"), tally = { opposing: 0, approach: 0 };
    for (let i = 0; i < 600 / DT; i++) {
      const { events } = w.step({ observe: false });
      count(w, zone, events, tally);
      for (const e of events) {
        assert.notEqual(e.type, "director_violation");
        if (e.type !== "single_lane_enter") continue;
        // Plan R19 and the run-out ruling commit a driver that could stop but is already borrowing past the obstruction
        // or standing in the oncoming lane (held there it would block the other side); any other commit could not stop.
        if (e.committed) {
          assert.equal(e.commit_reason === "cannot_stop", e.cannot_stop_at_change, `${seed} ${e.agent_id} at ${w.time}`);
          assert.ok(e.cannot_stop_at_change === true || ["borrowing", "oncoming"].includes(e.commit_reason), `${seed} ${e.agent_id} at ${w.time}`);
        } else assert.deepEqual([e.cannot_stop_at_change, e.commit_reason], [null, null]);
      }
    }
    completed[seed] = { flagger: w.stats.completed, none: none.stats.completed };
    contacts[seed] = { flagger: tally, none: noneTally };
  }
  t.diagnostic(`completions ${JSON.stringify(completed)}`);
  t.diagnostic(`contacts (opposing in the zone, approach) ${JSON.stringify(contacts)}`);
});

test("T8 motorcycles: no one crosses a held stop position, no filter or swerve starts on a held approach", () => {
  for (const seed of [1, 2, 3]) {
    const w = world("obstacle", { ...T1, seed, motorcycleShare: 0.8 }); const c = w.directors.get("auto-east-166");
    for (let i = 0; i < 600 / DT; i++) for (const e of w.step({ observe: false }).events) {
      assert.notEqual(e.type, "director_violation");
      if (e.type === "maneuver_start") assert.ok(!c.holdsPass(w.agents.get(e.agent_id)), `${e.agent_id} ${e.maneuver.type} at ${w.time}`);
    }
  }
});

test("reaction: a driver sees a new state only after its own reaction time", () => {
  const w = new SandboxWorld(SOLO, settingsFor(SOLO, { seed: 7, maxFrames: 0, trafficControl: "flagger", fidelity: "detailed",
    reaction: 0.9, distractionRate: 0, eastRate: 0, westRate: 0 }));
  const c = w.directors.get("auto-east-166");
  c.force("go", "B");                                               // A held; no B traffic, so B stays released for min_go_s
  const car = placeCar(w, "east", 100, 0); setFront(car, c.stopS(w.route(["east"]), "A") - 0.4);
  const held = [];
  const constrain = w.directors.constrain.bind(w.directors);
  w.directors.constrain = (agent, front, constraints, limits) => {
    const before = constraints.length;
    constrain(agent, front, constraints, limits);
    if (agent === car) held.push(constraints.slice(before).some(item => item.reason === "single_lane_control"));
  };
  for (let i = 0; i < 20; i++) w.step({ observe: false });
  assert.ok(held.length === 20 && held.every(Boolean), "held at its stop while A is stopped");
  held.length = 0;
  c.force("go", "A");
  for (let i = 0; i < 40; i++) w.step({ observe: false });
  const steps = Math.floor(car.profile.reaction / DT);
  assert.ok(car.profile.reaction > 0.5, `${car.profile.reaction}`);
  assert.deepEqual(held, [...Array(40)].map((_, k) => k < steps), `reaction ${car.profile.reaction}`);
});

test("T5 determinism with a placement at t = 60 s", () => {
  const run = () => { const w = world("obstacle", { eastRate: 900, westRate: 900, maxFrames: 4000 });
    for (let i = 0; i < 180 / DT; i++) { if (i === 60 / DT) w.rules.apply({ directors: { u1: { role: "flagger", kind: "segment", lane_id: "east", s_m: 170 } } }); w.step(); }
    return w.toJsonl(); };
  const a = run(); assert.equal(a, run()); assert.match(a, /"type":"director_placed"[^}]*"placed_tick":1200/);
});

test("director_placed / director_removed: announced at the next step, once; not for the scene's own directors", () => {
  // Placed with the world (tick 0, as settings.rules) it is part of the scene: no event.
  const initial = world("obstacle", { eastRate: 0, westRate: 0, rules: { directors: { u0: { role: "flagger", kind: "segment", lane_id: "east", s_m: 170 } } } });
  assert.equal(initial.directors.get("u0").state, "all_stop");
  assert.deepEqual(initial.step({ observe: false }).events.filter(e => e.type.startsWith("director_")), []);
  const w = world("obstacle", { eastRate: 0, westRate: 0 });
  w.step({ observe: false });
  w.rules.apply({ directors: { u1: { role: "flagger", kind: "segment", lane_id: "east", s_m: 170 } } });
  const first = w.step({ observe: false }).events.filter(e => e.type.startsWith("director_"));
  assert.deepEqual(first.map(e => [e.type, e.director_id, e.role, e.kind, e.placed_tick]), [["director_placed", "u1", "flagger", "segment", 1]]);
  w.rules.apply({ directors: { u1: null } });
  const events = [];
  for (let i = 0; i < 5; i++) events.push(...w.step({ observe: false }).events.filter(e => e.type.startsWith("director_")));
  assert.deepEqual(events.map(e => [e.type, e.director_id, e.reason]), [["director_removed", "u1", "deleted"]]);
});

test("Review Focus 1: the auto flagger retires when its obstruction leaves", () => {
  const w = new SandboxWorld(SOLO, settingsFor(SOLO, { seed: 7, maxFrames: 0, trafficControl: "flagger", truckStay: 60 }));
  let removed = null; for (let i = 0; i < 180 / DT; i++) removed ??= w.step({ observe: false }).events.find(e => e.type === "director_removed");
  assert.equal(removed?.reason, "obstruction_cleared"); assert.equal(w.currentObservation().directors, undefined);
  assert.equal(w.directors.get("auto-east-166"), null);
  w.rules.apply({ lanes: {} });                                     // a later rules edit does not bring it back
  assert.equal(w.directors.get("auto-east-166"), null);
  assert.equal(w.rules.describe().directors[0].status, "retired");
});

test("observation and metrics carry directors only when there are some", () => {
  assert.equal(world("obstacle").currentObservation().directors, undefined);
  assert.equal(world("obstacle").metrics().directors, undefined);
  const w = world("obstacle", { trafficControl: "flagger" }); for (let i = 0; i < 200; i++) w.step({ observe: false });
  assert.equal(w.currentObservation().directors[0].id, "auto-east-166");
  assert.equal(w.metrics().directors["auto-east-166"].simultaneous_go_steps, 0);
});

test("SegmentControl.observe(): gesture, facing, lane states, zone and stands", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166");
  const o = c.observe();
  assert.deepEqual([o.id, o.role, o.kind, o.gesture, o.facing, o.states], ["auto-east-166", "flagger", "segment", "all_stop", null,
    { east: "stop", west: "stop" }]);
  assert.deepEqual(o.zone_m, [c.zone.entry_m, c.zone.exit_m].map(line => line.map(p => p.map(v => +v.toFixed(3)))));
  assert.equal(o.stands.length, 2); assert.deepEqual(o.position_m, o.stands[0].position_m);
  c.force("go", "B");
  assert.deepEqual([c.observe().gesture, c.observe().facing, c.observe().states], ["go", "west", { east: "stop", west: "go" }]);
  c.force("closing", "B");
  assert.deepEqual([c.observe().gesture, c.observe().facing, c.observe().states], ["stop", "west", { east: "stop", west: "clearing" }]);
});

test("SegmentControl.metrics(): TTI stop cycles and queues, platoons, throughput, delay (R14)", () => {
  const w = world("obstacle", { ...T1, seed: 3, distractionRate: 0 });
  const c = w.directors.get("auto-east-166");
  const clears = [], enters = [];
  for (let i = 0; i < 300 / DT; i++) for (const e of w.step({ observe: false }).events) {
    if (e.type === "director_clear" && e.director_id === c.id) clears.push(e.platoon_size);
    if (e.type === "single_lane_enter") enters.push(e);
  }
  const m = w.metrics().directors[c.id];
  const keys = ["cycles", "hold_mean_s", "hold_max_s", "queue_mean", "queue_max", "platoon_mean", "platoon_max", "throughput_A",
    "throughput_B", "delay_mean_s", "violations", "simultaneous_go_steps"];
  assert.deepEqual(Object.keys(m), keys);
  for (const key of keys) assert.ok(Number.isFinite(m[key]), `${key} ${m[key]}`);
  assert.equal(m.platoon_max, Math.max(...clears));
  assert.ok(Math.abs(m.platoon_mean - clears.reduce((a, b) => a + b, 0) / clears.length) < 1e-9);
  assert.equal(m.throughput_A + m.throughput_B, enters.length);
  assert.ok(m.cycles > 2 && m.hold_max_s >= m.hold_mean_s && m.hold_mean_s > 0 && m.queue_max >= m.queue_mean && m.queue_mean >= 1);
  assert.ok(m.delay_mean_s > 0 && m.hold_max_s < 165, JSON.stringify(m));
  // Before any stop cycle the means are 0 (never NaN: flattenNumeric drops it).
  const fresh = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 }).metrics().directors["auto-east-166"];
  for (const key of keys) assert.equal(fresh[key], 0, key);
});

// --- Task 6: police phases, stand position and phase controller -------------------------------------------------

// Least distance from point p to segment ab (2-D).
function distanceToSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

test("police phases on the default junction follow its timing steps", () => {
  const w = world("junction"); const J1 = w.rules.junctions[0];
  const { phases, yellow_s, all_red_s } = policePhases(w, J1);
  assert.deepEqual(phases.map(p => [p.lanes.sort(), p.crosswalks.sort()]), [
    [["north-in", "south-in"], ["cross-east", "cross-west"]],
    [["east-in", "west-in"], ["cross-north", "cross-south"]]]);
  assert.deepEqual([yellow_s, all_red_s], [3, 2]);
  assert.deepEqual(phases.map(p => p.max_go_s), [33, 27]);   // 22 × 1.5, 18 × 1.5
});

test("an approach is the linked lane group (2 lanes + left-turn bay)", () => {
  const w = world("junction", { lanesPerApproach: 2, leftTurnLane: "on" });
  const map = approachesOf(w, w.rules.junctions[0]);
  assert.equal(new Set(["south-in-bay", "south-in-1", "south-in-2"].map(id => map.get(id))).size, 1);
  assert.equal(policePhases(w, w.rules.junctions[0]).phases[0].lanes.length, 6);
  // Without lane links each incoming lane is its own approach, keyed by its ID (R4).
  const plain = world("junction");
  assert.deepEqual([...approachesOf(plain, plain.rules.junctions[0])].sort(), [["east-in", "east-in"], ["north-in", "north-in"],
    ["south-in", "south-in"], ["west-in", "west-in"]]);
});

test("signals off: greedy phases pair non-conflicting approaches", () => {
  const w = world("junction", { rules: { junctions: { J1: { signals: "off" } } } });
  const { phases, yellow_s, all_red_s } = policePhases(w, w.rules.junctions[0]);
  assert.deepEqual(phases.map(p => p.approaches), [["east-in", "west-in"], ["north-in", "south-in"]]);
  assert.deepEqual(phases.map(p => p.crosswalks.sort()), [["cross-north", "cross-south"], ["cross-east", "cross-west"]]);
  assert.deepEqual([yellow_s, all_red_s, phases[0].max_go_s], [3, 2, 40]);
});

test("police switching: min go on an empty phase, then changeover waits for a walker (R9)", () => {
  const w = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, rules: police() });
  w.directors.get("p1").force(0);                                    // ns goes at t = 0
  hold(place(w, "car", ["east-in", "east-out"], 60));                // demand on phase 1 only
  const walker = w.addPedestrian("cross-east", { direction: 1, offset: 0, speed: 0.5 });
  walker.state = "walking"; walker.p = 1; w.integratePedestrian(walker);  // on a phase-1 path from t = 0 until about 22 s
  let done = null, go = null;
  for (let i = 0; i < 40 / DT && !go; i++) {
    go = w.step({ observe: false }).events.find(e => e.type === "police_phase");
    if (done === null && walker.state === "done") done = w.time;
  }
  assert.equal(go.reason, "empty"); assert.ok(Math.abs(go.ended_at_tick * DT - 10) < 0.06, "no switch before min_go_s");
  assert.ok(go.tick * DT >= 15 - 1e-9, "yellow 3 s + all-red 2 s"); assert.ok(done !== null && go.tick * DT >= done, "waits for the walker");
  assert.deepEqual([go.director_id, go.junction_id, go.phase, go.approaches], ["p1", "J1", 1, ["east-in", "west-in"]]);
});

test("police switching: max go with a phase that never shows a gap", () => {
  const w = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, rules: police({ gap_s: 1e6 }) });
  w.directors.get("p1").force(0);
  hold(place(w, "car", ["north-in", "north-out"], 60)); hold(place(w, "car", ["east-in", "east-out"], 60));
  let go = null; for (let i = 0; i < 45 / DT && !go; i++) go = w.step({ observe: false }).events.find(e => e.type === "police_phase");
  assert.equal(go.reason, "max"); assert.ok(Math.abs(go.ended_at_tick * DT - 33) < 0.06);
});

test("police switching: gap with demand left; the changeover waits for a car still on a conflicting path (R9)", () => {
  const w = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, rules: police() });
  w.directors.get("p1").force(0);
  hold(place(w, "car", ["north-in", "north-out"], 60)); hold(place(w, "car", ["east-in", "east-out"], 60));
  let go = null; for (let i = 0; i < 20 / DT && !go; i++) go = w.step({ observe: false }).events.find(e => e.type === "police_phase");
  assert.equal(go.reason, "gap"); assert.ok(Math.abs(go.ended_at_tick * DT - 10) < 0.06);
  // R9: a car standing on a movement that conflicts with the next phase holds the release after the change interval.
  const v = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, rules: police() });
  v.directors.get("p1").force(0);
  hold(place(v, "car", ["east-in", "east-out"], 60));
  const route = v.route(["south-in", "south-out"]);
  const blocker = place(v, "car", ["south-in", "south-out"], route.movementStart.get("south-through") + 8); hold(blocker);
  let released = null;
  for (let i = 0; i < 30 / DT && released === null; i++) if (v.step({ observe: false }).events.some(e => e.type === "police_phase")) released = v.time;
  assert.equal(released, null, "released while a car stood on a conflicting movement");
  v.agents.delete(blocker.id);
  for (let i = 0; i < 2 / DT && released === null; i++) if (v.step({ observe: false }).events.some(e => e.type === "police_phase")) released = v.time;
  assert.ok(released !== null, "released once the movement is clear");
});

test("police states and controlFor: go is green, the changeover yellow then red, the others red", () => {
  const w = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, rules: police() });
  const p = w.directors.get("p1");
  assert.deepEqual([p.mode, p.serial], ["clearing", 1]);                     // R20: placed in changeover
  // Built with the world (no lamp states read yet): no usable lamps and no signs, so all stopped (fix round 1); the
  // first update() reads the lamps: whatever the lamp let go turns yellow (ns is green at t = 0), the rest stays red.
  assert.deepEqual(["north-in", "east-in"].map(lane => w.controlFor(null, lane).state), ["red", "red"]);
  w.step({ observe: false });
  assert.equal(w.signalState.ns, "green");
  assert.deepEqual(["north-in", "east-in"].map(lane => w.controlFor(null, lane)).map(c => [c.state, c.previous, c.source, c.serial]),
    [["yellow", "green", "police", 1], ["red", "red", "police", 1]]);
  assert.equal(w.controlFor("walk-ew", null, "cross-north").state, "red");
  for (let i = 0; i < 3 / DT; i++) w.step({ observe: false });
  assert.equal(w.controlFor(null, "north-in").state, "red", "red after yellow_s");
  p.force(0);
  assert.deepEqual([p.mode, p.phase, p.serial], ["go", 0, 2]);
  const green = w.controlFor("ns", "south-in");
  assert.deepEqual([green.state, green.previous, green.serial], ["green", "red", 2]);
  assert.equal(w.controlFor("walk-ns", null, "cross-east").state, "green");
  assert.equal(w.controlFor("ew", "east-in").state, "red");
  assert.equal(w.controlFor("walk-ns", null, "cross-west").state, "green");
  assert.equal(w.directors.policeFor("south-in"), p); assert.equal(w.directors.policeFor("nowhere"), null);
  assert.equal(w.directors.policeAt("J1"), true); assert.equal(w.rules.sign("south-in"), "none");
  hold(place(w, "car", ["east-in", "east-out"], 60));
  const seen = new Set();
  // (The scene's first pedestrians still follow the lamps until Task 7; R9 may hold the release for them.)
  for (let i = 0, go = false; i < 40 / DT && !go; i++) {
    go = w.step({ observe: false }).events.some(e => e.type === "police_phase");
    seen.add(`${p.mode}:${w.controlFor("ns", "south-in").state}`);
  }
  assert.deepEqual([...seen], ["go:green", "clearing:yellow", "clearing:red", "go:red"]);
  assert.equal(p.serial, 3);
  // An observed step and the metrics carry the officer.
  const frame = w.step();
  assert.equal(frame.observation.directors[0].kind, "junction");
  assert.equal(w.metrics().directors.p1.simultaneous_go_steps, 0);
});

test("the officer stands clear of every movement path", () => {
  for (const extra of [{}, { lanesPerApproach: 3, leftTurnLane: "on" }]) {
    const w = world("junction", extra); const { position_m: [x, y] } = policeStand(w, w.rules.junctions[0]);
    const R = VEHICLE.heavy_vehicle.width / 2 + 0.5;
    for (const m of w.movements.values()) for (let k = 1; k < m.path_m.length; k++)
      assert.ok(distanceToSegment([x, y], m.path_m[k - 1], m.path_m[k]) >= R - 1e-9, `${m.id} ${JSON.stringify(extra)}`);
  }
});

test("Review Focus 4: retiming a policed junction rebuilds phases and restarts from changeover", () => {
  const w = world("junction", { rules: police() }); const p = w.directors.get("p1"); p.force(0); const serial = p.serial;
  w.rules.apply({ junctions: { J1: { timing: { steps: [{ groups: ["ns", "walk-ns"], green: 30 }, { groups: ["ew", "walk-ew"], green: 10 }], yellow: 3, allRed: 2 } } } });
  assert.deepEqual(p.phases.map(x => x.max_go_s), [45, 15]); assert.equal(p.mode, "clearing"); assert.equal(p.serial, serial + 1);
  // An unrelated rules edit keeps the phases and the state; switching the lamps off rebuilds them (greedy pairing).
  w.rules.apply({ lanes: { "north-out": { speed_mps: 10 } } }); assert.equal(p.serial, serial + 1);
  w.rules.apply({ junctions: { J1: { signals: "off" } } });
  assert.deepEqual(p.phases.map(x => x.max_go_s), [40, 40]); assert.equal(p.serial, serial + 2);
});

test("police placement: a flagger at a junction or an unknown junction is rejected; one officer per junction", () => {
  const w = world("junction", { rules: { directors: {
    a: { role: "police", kind: "junction", junction_id: "J1" }, b: { role: "police", kind: "junction", junction_id: "J1" },
    f: { role: "flagger", kind: "junction", junction_id: "J1" }, x: { role: "police", kind: "junction", junction_id: "J9" } } } });
  assert.deepEqual(w.rules.describe().directors.map(d => [d.id, d.status, d.reason]),
    [["a", "active", null], ["b", "rejected", "overlap"], ["f", "rejected", "role"], ["x", "rejected", "no_junction"]]);
  assert.ok(Array.isArray(w.rules.describe().directors[0].position_m));
});

// --- Fix round 1 (Tasks 5+6) ----------------------------------------------------------------------------------

// Approaches whose through movements cross in world.conflicts (the phase-pairing notion of conflict, spec §6.1).
function conflictingApproaches(w, junction, a, b) {
  const through = lane => junction.movementIds.map(id => w.movements.get(id))
    .filter(m => m.incoming_lane_id === lane && turnOf(m) === "through");
  return through(a).some(m => (w.conflicts.get(m.id) ?? []).some(c => through(b).some(n => n.id === c.other)));
}

test("fix 1: at placement no two conflicting approaches are non-red (lamps, lamps off, signs)", () => {
  const layouts = [
    ["lamps", {}],
    ["lamps off", { junctions: { J1: { signals: "off" } } }],
    ["signs: north/south stop", { junctions: { J1: { signals: "off", signs: { "north-in": "stop", "south-in": "stop" } } } }],
  ];
  // The junction scene without its lamps (no signal programs at all): an unsignalised crossroads.
  const base = SCENARIOS.find(item => item.id === "junction");
  const bare = { ...base, create: settings => ({ ...base.create(settings), signals: {} }) };
  layouts.push(["unsignalised", {}, bare], ["unsignalised, east/west yield", { junctions: { J1: { signs: { "east-in": "yield", "west-in": "yield" } } } }, bare]);
  const nonRed = {};
  for (const [name, rules, scene] of layouts) for (const when of [0, 100]) {
    const w = scene ? new SandboxWorld(scene, settingsFor(scene, { seed: 1, maxFrames: 0, rules }), INTERNAL) : world("junction", { seed: 1, rules });
    if (scene) assert.equal(w.rules.junctions[0].signalized, false);
    for (let i = 0; i < when; i++) w.step({ observe: false });
    w.rules.apply({ directors: { p1: { role: "police", kind: "junction", junction_id: "J1" } } });
    w.step({ observe: false });                                     // placement states settle from the lamps in update()
    const J = w.rules.junctions[0];
    const open = J.incoming.filter(lane => w.controlFor(null, lane)?.state !== "red");
    for (const a of open) for (const b of open) assert.ok(a === b || !conflictingApproaches(w, J, a, b), `${name} @${when}: ${a} ${b}`);
    nonRed[`${name}@${when}`] = open.sort();
  }
  // Lamps off and no signs: no approach has priority, so all start stopped; with signs the priority road clears.
  assert.deepEqual(nonRed["lamps off@100"], []);
  assert.deepEqual(nonRed["signs: north/south stop@100"], ["east-in", "west-in"]);
  assert.deepEqual(nonRed["unsignalised@0"], []);
  assert.deepEqual(nonRed["unsignalised, east/west yield@0"], ["north-in", "south-in"]);
  assert.ok(nonRed["lamps@0"].length > 0, "the lamp's green approaches clear");
});

test("fix 1: placement states settle in update(), never from the controlFor() read path", () => {
  const w = world("junction", { seed: 1, rules: police() });
  const p = w.directors.get("p1");
  let rebuilds = 0; const rebuild = p.rebuild.bind(p); p.rebuild = () => { rebuilds++; return rebuild(); };
  for (const lane of ["north-in", "east-in"]) w.controlFor("ns", lane);
  assert.equal(rebuilds, 0);
  w.step({ observe: false });
  assert.equal(rebuilds, 1); assert.equal(w.controlFor(null, "north-in").state, "yellow");
});



test("fix 5: an open stop cycle counts in metrics() at the time of the call", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const c = w.directors.get("auto-east-166"); c.force("go", "B");
  const car = placeCar(w, "east", 100, 0); hold(car); setFront(car, c.stopS(w.route(["east"]), "A") - 0.5);
  c.params = { ...c.params, max_go_s: 1e6, min_go_s: 1e6 };       // B stays released: A's cycle never closes
  for (let i = 0; i < 30 / DT; i++) w.step({ observe: false });
  const m = c.metrics();
  assert.ok(Math.abs(m.hold_max_s - 30) < 0.2 && Math.abs(m.hold_mean_s - m.hold_max_s) < 1e-9, JSON.stringify(m));
  assert.equal(m.queue_max, 1);
  assert.deepEqual(c.metrics(), m, "metrics() does not close the cycle itself");
});

test("fix 5: police simultaneous_go_steps counts green lanes on movements conflicting with the phase in go", () => {
  const w = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, rules: police() });
  const p = w.directors.get("p1"); p.force(0);
  for (let i = 0; i < 10; i++) w.step({ observe: false });
  assert.equal(p.metrics().simultaneous_go_steps, 0);
  const key = p.laneKey.get("east-in");                            // inject a conflicting green (test only)
  p.controls.set(key, Object.freeze({ ...p.controls.get(key), state: "green" }));
  for (let i = 0; i < 3; i++) w.step({ observe: false });
  assert.equal(p.metrics().simultaneous_go_steps, 3);
});

// Tasks 5+6 fix round 1 ruling [選擇]: no overtake, borrow or filter starts in the oncoming lane around vehicles queued
// for a held flagger stop within detect_m of it (T8's held-approach rule upstream; holdsPass, Task 4 ruling b); a wreck
// in that queue may be passed once its side is released (while held nothing is passed at all, T8). The heldout-6
// pattern: a car arriving behind its held queue. Already the Task 4 behaviour: this test pins it.
test("fix 4: no borrow starts around a queue held for the flagger; a wreck in it may be passed once released", () => {
  const run = (wreck, side) => {
    const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
    const c = w.directors.get("auto-east-166"); c.force("go", side);
    c.params = { ...c.params, max_go_s: 1e6, min_go_s: 1e6 };                          // that side stays released
    const stop = c.stopS(w.route(["east"]), "A");
    // A queue standing at the stop, or a lone wreck 30 m short of it (room to get back in after it).
    const queue = (wreck ? [30] : [0.5, 7.5, 14.5]).map(gap => { const q = placeCar(w, "east", 100, 0); hold(q); setFront(q, stop - gap); return q; });
    for (let i = 0; i < 6 / DT; i++) w.step({ observe: false });                       // the queue has stood > 4 s
    if (wreck) Object.assign(queue[0], { state: "collided", v: 0 });
    const car = placeCar(w, "east", 100, 6); setFront(car, stop - 60);
    let borrowed = false;
    for (let i = 0; i < 30 / DT; i++) { w.step({ observe: false }); borrowed ||= !!car.maneuver?.borrow; }
    return { borrowed, c };
  };
  const held = run(false, "B");
  assert.equal(held.c.state === "go" && held.c.side === "B", true, "precondition: eastbound held throughout");
  assert.equal(held.borrowed, false);
  assert.equal(run(false, "A").borrowed, false, "released, a standing queue is not passed either");
  assert.equal(run(true, "B").borrowed, false, "held, not even a wreck");
  assert.equal(run(true, "A").borrowed, true, "released, a wreck in the queue is an obstruction and may be passed");
});

// --- Task 7: the officer reaches drivers and pedestrians (spec §6.2, §6.4, §7, §9 T3) ---------------------------

test("T3 police overrides the lamps at J1", { todo: knownOff("K3-S1") }, () => {
  // turnOnRed on at J1, so "no turn on red under the officer" is not vacuous: before the police branch (Task 7 red run,
  // .verification/g19-t7/red-run.txt) this run turned on red under the officer's stop (north-1 at 15.05 s, west-11 at
  // 28.35 s).
  const opts = { seed: 7, fidelity: "detailed", aggressiveShare: 1, redRunner: 0.3, maxFrames: 0 };
  const lampRules = { junctions: { J1: { turnOnRed: true } } };
  const w = world("junction", { ...opts, rules: { ...lampRules, directors: { p1: { role: "police", kind: "junction", junction_id: "J1" } } } });
  const ref = world("junction", { ...opts, rules: lampRules });
  w.directors.get("p1").force(1);                                      // east–west goes while the lamps show ns green
  let ewOnRed = 0, nsOnGreen = 0, redRunnersHeld = 0;
  const bad = [];
  for (let i = 0; i < 60 / DT; i++) {
    const before = new Map([...w.agents.values()].map(a => [a.id, a.s + a.length / 2]));
    const { events } = w.step({ observe: false });
    ref.step({ observe: false });
    assert.deepEqual(w.signalState, ref.signalState);
    for (const e of events) if (["director_violation", "red_light_violation", "contact"].includes(e.type) || e.turn_on_red) bad.push([w.time, e.type, e.agent_id ?? e.agent_ids]);
    for (const a of w.agents.values()) {
      if (a.profile?.ignoresRed && a.waitReason === "police" && a.v < 0.1) redRunnersHeld++;
      for (const stop of a.route.stops) {
        if (stop.virtual || !(before.get(a.id) < stop.s && a.s + a.length / 2 >= stop.s)) continue;
        if (stop.group === "ew" && w.signalState.ew === "red") ewOnRed++;
        if (stop.group === "ns" && w.signalState.ns === "green" && w.controlFor("ns", stop.lane).state === "red") nsOnGreen++;
      }
    }
  }
  assert.deepEqual(bad, []); assert.ok(ewOnRed > 0); assert.equal(nsOnGreen, 0);
  assert.ok(redRunnersHeld > 0, "red runners reach the officer's stop and are held");
});

// Task 7 ruling (distracted exemption, carried to police Gate B; fix round 1 minor 3): a director_violation by a driver
// distracted within the stop horizon before the crossing (Task 4 rule: distractedWithin / stopHorizon) is reported as
// distracted and not counted against Gate B; every other one is. The judgement the driver was held on (made when it
// perceived the stop, the event's judged_can_stop) is reported with it.
test("T3 aggressive J1 under the officer: every director_violation is by a driver distracted within the stop horizon", t => {
  const report = {};
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const w = world("junction", { seed, fidelity: "detailed", aggressiveShare: 1, redRunner: 0.3, rules: police() });
    const tally = { attentive: [], distracted: [] };
    for (let i = 0; i < 600 / DT; i++) for (const e of w.step({ observe: false }).events) {
      if (e.type !== "director_violation") continue;
      const a = w.agents.get(e.agent_id);
      const distracted = !!a && distractedWithin(a, w.time, stopHorizon(a, w.physics ? w.driverLimits(a) : null));
      (distracted ? tally.distracted : tally.attentive).push([+w.time.toFixed(2), e.agent_id, e.judged_can_stop]);
    }
    assert.deepEqual(tally.attentive, [], `seed ${seed}: attentive director violations count against Gate B`);
    assert.equal(w.metrics().directors.p1.simultaneous_go_steps, 0);
    report[seed] = tally.distracted;
  }
  t.diagnostic(`distracted director violations (reported, not gated: time, agent, judged_can_stop) ${JSON.stringify(report)}`);
});

test("T3 pedestrians start on the officer's phase, not the walk lamp", () => {
  const w = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, rules: police() });
  w.directors.get("p1").force(1);                                      // east–west phase: cross-north and cross-south walk
  const north = w.addPedestrian("cross-north", { direction: 1 });
  const east = w.addPedestrian("cross-east", { direction: 1 });
  let started = null;
  for (let i = 0; i < 5 / DT; i++) {
    w.step({ observe: false });
    if (started === null && north.state === "walking") started = w.time;
    assert.equal(w.signalState["walk-ew"], "red"); assert.equal(w.signalState["walk-ns"], "green");
  }
  assert.ok(started !== null && started <= 1 + 1e-9, `started at ${started}`);
  assert.equal(east.state, "waiting", "the walk-ns lamp is green, but the officer holds cross-east");
});

test("T3 pedestrians at an unsignalised policed junction follow the officer, not gaps in traffic", () => {
  // No lamps and no walk groups on the crosswalks (pedestrians without a group, Task 2 carry: decidePedestrian
  // consults the officer whatever the group).
  const base = SCENARIOS.find(item => item.id === "junction");
  const bare = { ...base, create: settings => { const b = base.create(settings);
    for (const crossing of b.map.crosswalks) delete crossing.signal_group_id;
    b.map.signal_groups = b.map.signal_groups.filter(g => !g.id.startsWith("walk"));
    return { ...b, signals: {} }; } };
  const w = new SandboxWorld(bare, settingsFor(bare, { seed: 1, maxFrames: 0, demandScale: 0, pedestrianScale: 0, rules: police() }), INTERNAL);
  const p = w.directors.get("p1"); p.force(0);
  assert.equal(w.rules.junctions[0].signalized, false);
  const phase0 = p.phases[0].crosswalks, phase1 = p.phases[1].crosswalks;
  const go = w.addPedestrian(phase0[0], { direction: 1 }), held = w.addPedestrian(phase1[0], { direction: 1 });
  assert.deepEqual([go.group, held.group], [undefined, undefined]);
  for (let i = 0; i < 3 / DT; i++) w.step({ observe: false });
  assert.equal(go.state, "walking"); assert.equal(held.state, "waiting", "no traffic at all, yet held by the officer");
});

test("T3 multilane: 2 lanes + bay under police, 600 s, no violations, no conflicting go, no contacts", { todo: knownOff("K3-S2") }, () => {
  for (const seed of [1, 7]) {
    const w = world("junction", { seed, lanesPerApproach: 2, leftTurnLane: "on", rules: police() });
    const p = w.directors.get("p1");
    const bad = [];
    let outside = 0;
    for (let i = 0; i < 600 / DT; i++) {
      for (const e of w.step({ observe: false }).events) {
        if (["director_violation", "red_light_violation", "contact"].includes(e.type) || e.turn_on_red) bad.push([seed, w.time, e.type, e.agent_id ?? e.agent_ids]);
      }
      // Independent of conflictingGreen(): every green lane belongs to the phase in go; none is green in changeover.
      for (const [key, control] of p.controls) {
        if (control.state !== "green") continue;
        if (p.mode !== "go" || !p.phaseKeys[p.phase].has(key)) outside++;
      }
    }
    const m = w.metrics().directors.p1;
    assert.deepEqual(bad, []); assert.equal(outside, 0); assert.equal(m.simultaneous_go_steps, 0); assert.equal(m.violations, 0);
    assert.ok(m.cycles >= 10, `seed ${seed}: ${m.cycles} cycles`); assert.ok(w.stats.completed > 100, `seed ${seed}: ${w.stats.completed} completed`);
  }
});

test("keep-clear still holds under a police go while the lamp is red (§102-I-13)", () => {
  // junction-keep-clear.test.mjs "A: a platoon behind a short exit queue", with the officer waving ns on during ns red (25–50 s).
  const w = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, rules: police() });
  while (w.time < 26) w.step({ observe: false });
  w.directors.get("p1").force(0);
  const lanes = ["south-in", "south-out"], route = w.route(lanes);
  const [, far] = [...route.crossings].sort((a, b) => a.s0 - b.s0);
  const stop = route.stops.find(item => !item.virtual && item.movement);
  const leader = place(w, "car", lanes, 0); setFront(leader, far.s1 + 8.5 + leader.length); hold(leader);
  const platoon = [80, 70, 60].map(s => place(w, "car", lanes, s, 8));
  for (let i = 0; i < 18 / DT; i++) { w.step({ observe: false }); leader.stoppedFor = 0; }
  assert.equal(w.signalState[stop.group], "red");
  const [first, second, third] = platoon;
  assert.ok(first.s - first.length / 2 > far.s1, "the first car is beyond the far crosswalk");
  assert.ok(second.s + second.length / 2 <= stop.s + 0.3, "the second car waits at the stop line");
  assert.equal(second.waitReason, "box"); assert.ok(third.s < second.s);
});

test("T3 police metrics: simultaneous_go_steps is 0 and observation lists the officer", () => {
  const w = world("junction", { rules: police() }); for (let i = 0; i < 300 / DT; i++) w.step({ observe: false });
  const m = w.metrics().directors.p1;
  assert.deepEqual(Object.keys(m).sort(), ["cycles", "delay_mean_s", "go_max_s", "go_mean_s", "simultaneous_go_steps", "violations"]);
  assert.equal(m.simultaneous_go_steps, 0); assert.equal(m.violations, 0);
  assert.ok(m.cycles > 5 && m.go_mean_s >= 10 - 1e-9 && m.go_max_s <= 33 + DT && m.go_mean_s <= m.go_max_s, JSON.stringify(m));
  assert.ok(m.delay_mean_s > 0 && m.delay_mean_s < 120, JSON.stringify(m));
  const frame = w.step();
  const entry = frame.observation.directors[0];
  assert.equal(entry.kind, "junction");
  assert.deepEqual(Object.keys(entry.states).sort(), ["cross-east", "cross-north", "cross-south", "cross-west", "east-in", "north-in", "south-in", "west-in"]);
  assert.deepEqual(w.metrics().directors.p1.cycles, m.cycles + (frame.events.some(e => e.type === "police_phase") ? 1 : 0));
});

test("police metrics before the first go are 0, never NaN; an open go counts at the time of the call", () => {
  const w = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, rules: police() });
  const p = w.directors.get("p1");
  assert.deepEqual(p.metrics(), { cycles: 0, go_mean_s: 0, go_max_s: 0, violations: 0, simultaneous_go_steps: 0, delay_mean_s: 0 });
  p.force(0);
  for (let i = 0; i < 4 / DT; i++) w.step({ observe: false });
  const m = p.metrics();
  assert.ok(Math.abs(m.go_max_s - 4) < 0.06 && m.go_mean_s === m.go_max_s, JSON.stringify(m));
  assert.deepEqual(p.metrics(), m, "metrics() is a read");
});

// Task 7 fix round 1 (ruling I1): the police stop judgement is made at the first step the driver perceives the
// officer's non-go (plan R8: until then it acts on go), on its state then: canStop(v, d, 0, stopBrake), cached under
// `${stop.id}:${serial}`. A crossing made while it still perceives go is committed (R8).
test("police: a crossing made while the driver still perceives go is committed (R8), no judgement needed", () => {
  // J1 aggressive seed 3, east-53: standing 0.69 m short (keep-clear box) as its approach went, it started as the box
  // cleared at the change and crossed within its reaction time.
  const w = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, fidelity: "detailed", reaction: 1.6, distractionRate: 0, rules: police() });
  const p = w.directors.get("p1"); p.force(0);
  const lanes = ["south-in", "south-out"], route = w.route(lanes);
  const stop = route.stops.find(item => !item.virtual && item.movement);
  const car = place(w, "car", lanes, 0, 0); setFront(car, stop.s - 0.7);
  hold(place(w, "car", ["east-in", "east-out"], 60));             // demand on the other phase
  w.step({ observe: false });
  p.beginClearing("gap", 1);                                          // the change; its reaction time is 1.2–2.0 s
  const key = `${stop.id}:${p.serial}`, since = w.time;
  const events = [];
  let crossedAt = null;
  for (let i = 0; i < 4 / DT; i++) {
    events.push(...w.step({ observe: false }).events);
    if (crossedAt === null && car.s + car.length / 2 > stop.s) crossedAt = w.time;
  }
  assert.ok(crossedAt !== null && crossedAt - since < car.profile.reaction, "it went on within its reaction time");
  assert.equal(car.yellow.has(key), false, "never perceived the stop before crossing: no judgement");
  assert.deepEqual(events.filter(e => ["director_violation", "red_light_violation"].includes(e.type)), []);
});

test("police: a driver standing short of the line at the change does not cross after perceiving the stop", () => {
  // J1 aggressive seed 3, east-34: standing in a queue at the change, judged committed there (goAccel, since removed), it started
  // from rest 0.25 s after perceiving the stop and crossed, excused.
  const w = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, fidelity: "detailed", reaction: 1.2, distractionRate: 0, rules: police() });
  const p = w.directors.get("p1"); p.force(0);
  const lanes = ["south-in", "south-out"], route = w.route(lanes);
  const stop = route.stops.find(item => !item.virtual && item.movement);
  const leader = place(w, "car", lanes, 0, 0); hold(leader); setFront(leader, stop.s + 0.5 + leader.length); // just in the box
  leader.profile = { ...leader.profile, a: 1e-6 };                    // standing still (hold() alone creeps at 0.01 m/s)
  const car = place(w, "car", lanes, 0, 0); setFront(car, stop.s - 1.5);
  hold(place(w, "car", ["east-in", "east-out"], 60));
  for (let i = 0; i < 3 / DT; i++) { w.step({ observe: false }); leader.stoppedFor = 0; }
  assert.ok(car.v < 0.05 && car.s + car.length / 2 < stop.s, `standing behind the leader, short of the line (v ${car.v})`);
  p.beginClearing("gap", 1);
  const key = `${stop.id}:${p.serial}`;
  for (let i = 0; i < 2.5 / DT; i++) { w.step({ observe: false }); leader.stoppedFor = 0; }
  assert.equal(car.yellow.get(key), true, "judged on perception, standing: it can stop");
  w.agents.delete(leader.id);                                         // the way ahead clears
  const events = [];
  for (let i = 0; i < 6 / DT; i++) events.push(...w.step({ observe: false }).events);
  assert.ok(car.s + car.length / 2 < stop.s, "it stays short of the line");
  assert.equal(car.waitReason, "police");
  assert.deepEqual(events.filter(e => e.type === "director_violation"), []);
});

test("police: a driver braking at the change is judged on its state when it perceives the stop", () => {
  const w = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, fidelity: "detailed", reaction: 1.0, distractionRate: 0, rules: police() });
  const p = w.directors.get("p1"); p.force(0);
  const lanes = ["south-in", "south-out"], route = w.route(lanes);
  const stop = route.stops.find(item => !item.virtual && item.movement);
  const car = place(w, "car", lanes, 0, 12); setFront(car, stop.s - 30);
  hold(place(w, "car", ["east-in", "east-out"], 60));
  car.script = { type: "sudden_brake", decel: 3, hold: 30, holdUntil: null };   // braking through the change (test)
  p.beginClearing("gap", 1);
  const key = `${stop.id}:${p.serial}`, limits = () => (w.physics ? w.driverLimits(car) : null);
  // At the change (12 m/s, 30 m, its reaction time to cover first) it could not stop at stopBrake.
  assert.equal(canStop(car.v, stop.s - car.s - car.length / 2, car.profile.reaction, stopBrake(car, limits())), false);
  let seen = null;
  for (let i = 0; i < 3 / DT && !car.yellow.has(key); i++) {
    seen = { v: car.v, d: stop.s - car.s - car.length / 2, brake: stopBrake(car, limits()) };   // the state decide() reads
    w.step({ observe: false });
  }
  assert.ok(car.yellow.has(key), "judged once it perceives the stop");
  assert.ok(seen.v < 12 - 1, "it had slowed by then");
  assert.equal(car.yellow.get(key), canStop(seen.v, seen.d, 0, seen.brake), "the judgement is on its state at perception");
  assert.equal(car.yellow.get(key), true);
});

test("police: no driver is held with its front over the line (any crossing is already recorded); short of it, it is", () => {
  // J1 aggressive seed 5, north-129 (committed) and seed 2, north-203 (a violator): held 0–0.5 m past the line by the
  // stop, the body on the movement held R9's next release.
  const w = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, rules: police() });
  const p = w.directors.get("p1"); p.force(1);                        // ns stopped
  const lanes = ["south-in", "south-out"], route = w.route(lanes);
  const stop = route.stops.find(item => !item.virtual && item.movement);
  const over = place(w, "car", lanes, 0, 0.3); setFront(over, stop.s + 0.15);
  over.yellow.set(`${stop.id}:${p.serial}`, true);                    // judged able to stop: a violator
  const short = place(w, "car", ["north-in", "north-out"], 0, 0.3);
  const northStop = short.route.stops.find(item => !item.virtual && item.movement); setFront(short, northStop.s - 0.4);
  short.yellow.set(`${northStop.id}:${p.serial}`, false);             // committed, short of the line
  for (let i = 0; i < 3 / DT; i++) w.step({ observe: false });
  assert.ok(over.s - over.length / 2 > stop.s + 2, "the one over the line drove on");
  assert.ok(short.s + short.length / 2 < northStop.s, "the one short of it is held at red");
  assert.equal(short.waitReason, "police");
});

// Census (Task 7 review, I1): no excused crossing by a driver who could have stopped when it perceived the stop.
// Reviewer's percv7.mjs: a committed driver short of the line, first seen perceiving non-go, re-checked then with
// canStop(v, d − 0.3, 0, stopBrake); crossed = its front passed the line while the officer's state was not go.
test("police census, aggressive J1 seeds 1 and 3: no excused crossing by a driver that could stop at perception", t => {
  const out = {};
  for (const seed of [1, 3]) {
    const w = world("junction", { seed, fidelity: "detailed", aggressiveShare: 1, redRunner: 0.3, rules: police() });
    const p = w.directors.get("p1");
    const checked = new Map();
    for (let i = 0; i < 600 / DT; i++) {
      w.step({ observe: false });
      for (const a of w.agents.values()) {
        if (!a.yellow) continue;
        for (const stop of a.route.stops) {
          if (stop.virtual || !p.laneKey.has(stop.lane)) continue;
          const c = p.controlFor(stop.lane, null); if (!c) continue;
          const key = `${stop.id}:${c.serial}`, id = `${a.id}|${key}`, dist = stop.s - a.s - a.length / 2;
          const rec = checked.get(id);
          if (rec) { if (!rec.crossed && dist < 0 && c.state !== "green") rec.crossed = true; continue; }
          if (a.yellow.get(key) !== false || dist < 0 || perceived(c, a, w.time) === "green") continue;
          checked.set(id, { couldStop: canStop(a.v, dist - 0.3, 0, stopBrake(a, w.physics ? w.driverLimits(a) : null), 0), crossed: false });
        }
      }
    }
    const all = [...checked.values()], could = all.filter(r => r.couldStop);
    out[seed] = { committedShortOfLine: all.length, couldStop: could.length, couldStopCrossed: could.filter(r => r.crossed).length };
    assert.equal(out[seed].couldStopCrossed, 0, `seed ${seed}`);
  }
  t.diagnostic(`census ${JSON.stringify(out)}`);
});

// Minor 4: a lane of a policed junction that is in no phase keeps its lamp, and a crossing there on red is recorded
// against the lamp (red_light_violation), not dropped.
test("police: a crossing on a policed junction's lane in no phase is recorded against its lamp", () => {
  const timing = { steps: [{ groups: ["n", "walk-ns"], green: 20 }, { groups: ["ew", "walk-ew"], green: 18 }], yellow: 3, allRed: 2 };
  const w = new SandboxWorld(SPLIT, settingsFor(SPLIT, { seed: 1, maxFrames: 0, demandScale: 0, pedestrianScale: 0, rules: { junctions: { J1: { timing } }, ...police() } }), INTERNAL);
  const p = w.directors.get("p1"); w.step({ observe: false });
  assert.equal(p.laneKey.has("south-in"), false, "south-in is in no phase");
  assert.equal(w.directors.policeFor("south-in"), p, "yet it is an incoming lane of the policed junction");
  const lanes = ["south-in", "south-out"], route = w.route(lanes);
  const stop = route.stops.find(item => !item.virtual && item.movement);
  const car = place(w, "car", lanes, 0, 10); setFront(car, stop.s - 20);
  car.profile = { ...car.profile, ignoresRed: true };
  const events = [];
  for (let i = 0; i < 4 / DT; i++) events.push(...w.step({ observe: false }).events);
  assert.equal(w.signalState.s, "red");
  assert.ok(car.s + car.length / 2 > stop.s, "it ran the red");
  assert.deepEqual(events.filter(e => e.type === "red_light_violation").map(e => e.agent_id).slice(0, 1), [car.id]);
  assert.deepEqual(events.filter(e => e.type === "director_violation"), []);
});

test("police: a driver that could stop and crosses on the officer's stop is a director_violation, not a red-light one", () => {
  const w = world("junction", { seed: 1, demandScale: 0, pedestrianScale: 0, rules: police() });
  const p = w.directors.get("p1"); p.force(1);                        // ns stopped (the lamp shows ns green)
  const lanes = ["south-in", "south-out"], route = w.route(lanes);
  const stop = route.stops.find(item => !item.virtual && item.movement);
  const car = place(w, "car", lanes, 0, 12); setFront(car, stop.s - 30);
  car.yellow.set(`${stop.id}:${p.serial}`, true);                     // judged able to stop
  car.profile = { ...car.profile, b: 0.05, bMax: 0.05 };              // but cannot brake (test only)
  const events = [];
  for (let i = 0; i < 4 / DT; i++) events.push(...w.step({ observe: false }).events);
  assert.equal(w.signalState.ns, "green");
  const v = events.filter(e => e.type === "director_violation");
  assert.deepEqual(v.map(e => [e.agent_id, e.director_id]), [[car.id, "p1"]]);
  assert.equal(typeof v[0].cannot_stop, "boolean");
  assert.equal(events.filter(e => e.type === "red_light_violation").length, 0);
  assert.equal(p.metrics().violations, 1);
});

test("police: the officer replaces the map's stop controls and the toolbar's signs", () => {
  // An unsignalised J1 whose map has a STOP control on the south stop line, and a toolbar STOP sign on south-in too.
  const base = SCENARIOS.find(item => item.id === "junction");
  const stopped = { ...base, create: settings => { const b = base.create(settings);
    return { ...b, signals: {}, map: { ...b.map, stop_controls: [{ stop_line_id: "stop-south" }] } }; } };
  const w = new SandboxWorld(stopped, settingsFor(stopped, { seed: 1, maxFrames: 0, demandScale: 0, pedestrianScale: 0,
    rules: { junctions: { J1: { signs: { "south-in": "stop" } } }, ...police() } }), INTERNAL);
  const p = w.directors.get("p1"); w.step({ observe: false });
  const k = p.phases.findIndex(phase => phase.lanes.includes("south-in")); p.force(k);
  const lanes = ["south-in", "south-out"], route = w.route(lanes);
  const stop = route.stops.find(item => item.movement);
  const car = place(w, "car", lanes, 0, 10); setFront(car, stop.s - 40);
  const events = [];
  for (let i = 0; i < 8 / DT; i++) events.push(...w.step({ observe: false }).events);
  assert.ok(car.s + car.length / 2 > stop.s + 5, "waved on through the stop sign without a full stop");
  assert.equal(events.filter(e => e.type === "stop_sign_full_stop").length, 0);
});

// Carry (Tasks 5+6 review): a layout with a green outside the phase in go that conflicts with none of its movements. J1
// with through movements only and north and south as separate steps: south-in's through runs parallel to north-in's,
// so a green on south-in during north's go is outside the phase yet no conflict; a "green outside the phase" count
// would count it, conflictingGreen() does not.
const JUNCTION_SCENE = SCENARIOS.find(item => item.id === "junction");
const SPLIT = { ...JUNCTION_SCENE, create: settings => {
  const b = JUNCTION_SCENE.create(settings);
  b.map.movements = b.map.movements.filter(m => turnOf(m) === "through");
  const ids = new Set(b.map.movements.map(m => m.id));
  for (const lane of b.map.lanes) lane.successors = lane.successors.filter(out => b.map.movements.some(m => m.incoming_lane_id === lane.id && m.outgoing_lane_id === out));
  const ns = b.map.signal_groups.find(g => g.id === "ns");
  const part = name => ({ id: name[0], stop_line_ids: ns.stop_line_ids.filter(id => id.includes(name)), movement_ids: ns.movement_ids.filter(id => ids.has(id) && id.startsWith(name)) });
  b.map.signal_groups = [part("north"), part("south"), ...b.map.signal_groups.filter(g => g.id !== "ns").map(g => ({ ...g, movement_ids: g.movement_ids.filter(id => ids.has(id)) }))];
  const { ns: program, ...rest } = b.signals;
  b.signals = { n: program, s: program, ...rest };
  b.demand = b.demand.map(d => ({ ...d, route: d.route.filter(([a, o]) => b.map.movements.some(m => m.incoming_lane_id === a && m.outgoing_lane_id === o)) }));
  return b;
} };

test("simultaneous_go_steps counts only real conflicts: a non-conflicting green outside the phase is not counted", () => {
  const timing = { steps: [{ groups: ["n", "walk-ns"], green: 20 }, { groups: ["s"], green: 20 }, { groups: ["ew", "walk-ew"], green: 18 }], yellow: 3, allRed: 2 };
  const w = new SandboxWorld(SPLIT, settingsFor(SPLIT, { seed: 1, maxFrames: 0, demandScale: 0, pedestrianScale: 0, rules: { junctions: { J1: { timing } }, ...police() } }), INTERNAL);
  const p = w.directors.get("p1"); p.force(0);
  assert.deepEqual(p.phases.map(phase => phase.lanes), [["north-in"], ["south-in"], ["east-in", "west-in"]]);
  // Precondition: no movement conflicting with phase 0 comes from south-in; one does from east-in.
  const from = lane => p.conflicting[0].filter(id => w.movements.get(id).incoming_lane_id === lane);
  assert.deepEqual(from("south-in"), []); assert.ok(from("east-in").length > 0);
  const inject = lane => { const key = p.laneKey.get(lane); p.controls.set(key, Object.freeze({ ...p.controls.get(key), state: "green" })); };
  const outsideGreen = () => [...p.controls].some(([key, c]) => !key.startsWith("crosswalk:") && c.state === "green" && !p.phaseKeys[p.phase].has(key));
  let old = 0;
  inject("south-in");                                                 // test only
  for (let i = 0; i < 3; i++) { w.step({ observe: false }); if (outsideGreen()) old++; }
  assert.equal(old, 3, "the old count would count these steps");
  assert.equal(p.metrics().simultaneous_go_steps, 0, "conflictingGreen() does not");
  inject("east-in");
  for (let i = 0; i < 3; i++) w.step({ observe: false });
  assert.equal(p.metrics().simultaneous_go_steps, 3, "a conflicting green still counts");
});

// Task 11 ruling (police circular wait; Task 10 traces, default seed 7 west-29 / south-56): a right-turning heavy
// vehicle in J1 and a car held by the officer at the south stop line. With the swing allowance the turning vehicle
// took the held car for an oncoming obstacle and waited for it, while the officer's box check (R9) waited for the
// turning vehicle: neither ever moved. A driver held by an officer is not a yield target (heldByOfficer); the turning
// vehicle clears while its body stays clear of the held car (probeClear), then the next phase is released.
test("police: a turning vehicle in the box does not wait for a driver the officer holds (circular wait)", () => {
  const w = world("junction", { demandScale: 0, pedestrianScale: 0, rules: police() });
  const p = w.directors.get("p1");
  p.force(1); // east–west go: the turning vehicle's phase
  const stopOf = a => a.route.stops.find(stop => stop.id.startsWith("stop-")).s;
  const truck = place(w, "heavy_vehicle", ["west-in", "north-out"], 0);
  setFront(truck, stopOf(truck) + 15.63);
  const car = place(w, "car", ["south-in", "west-out"], 0);
  car.d = 0.35;
  setFront(car, stopOf(car) - 0.8);
  const held = () => [w.directors.heldByOfficer?.(car), w.directors.heldByOfficer?.(truck)];
  const heldAtStart = held();
  const events = [];
  let released = null;
  for (let i = 0; i < 60 / DT && released === null; i++) for (const e of w.step({ observe: false }).events) {
    events.push(e);
    if (e.type === "police_phase" && e.phase === 0) released = w.time;
  }
  assert.ok(!w.agents.has(truck.id) || truck.s - truck.length / 2 > truck.route.movementStart.get("west-right") + 20,
    `the turning vehicle left the box (wait ${truck.waitReason} for ${truck.waitFor})`);
  assert.ok(released !== null, "the officer released the held approach");
  for (let i = 0; i < 30 / DT; i++) events.push(...w.step({ observe: false }).events);
  assert.deepEqual(events.filter(e => e.type === "contact" || e.type === "director_violation"), []);
  assert.deepEqual(heldAtStart, [true, false], "held by the officer: the car at the red stop line, not the vehicle in the box");
});

// Task 12 ruling: police at a junction is built but not released. Without the engine-internal allowPolice argument,
// rules.apply (and settings.rules) leave a junction director rejected ("police_disabled"): no officer, no control,
// the lamps run as without it. A flagger is unaffected.
test("police not released: a junction director is rejected without allowPolice; a flagger still runs", () => {
  const scene = SCENARIOS.find(item => item.id === "junction");
  const fromSettings = new SandboxWorld(scene, settingsFor(scene, { seed: 7, maxFrames: 0, rules: police() }));
  const plain = new SandboxWorld(scene, settingsFor(scene, { seed: 7, maxFrames: 0 }));
  const applied = new SandboxWorld(scene, settingsFor(scene, { seed: 7, maxFrames: 0 }));
  applied.rules.apply(police());
  for (const w of [fromSettings, applied]) {
    const row = w.rules.describe().directors.find(d => d.id === "p1");
    assert.deepEqual([row.status, row.reason], ["rejected", "police_disabled"]);
    assert.equal(w.directors.policeAt("J1"), false);
    assert.equal(w.directors.get("p1"), null);
  }
  for (let i = 0; i < 600; i++) for (const w of [fromSettings, plain]) w.step({ observe: false });
  const state = w => JSON.stringify([w.stats, [...w.agents.values()].map(a => [a.id, a.x, a.y, a.v])]);
  assert.ok(plain.stats && plain.agents.size > 0);
  assert.equal(state(fromSettings), state(plain)); // the lamps run exactly as without the entry
  assert.equal(world("junction", { rules: police() }).directors.policeAt("J1"), true); // the internal opt-in
  const flagger = new SandboxWorld(OBSTACLE, settingsFor(OBSTACLE, { seed: 7, maxFrames: 0, trafficControl: "flagger" }));
  assert.ok(flagger.rules.describe().directors.some(d => d.role === "flagger" && d.status === "active"));
});

// G19 final review (fix pass): a segment zone must keep entry < exit with the seed obstruction between its lines,
// a flagger needs a lane pair (spec §4.2), and police on a segment is not released either. Rejections go through
// the existing path (describe() status "rejected" with a reason; the toolbar's toast and undo).
const userFlagger = (w, extra = {}) => {
  const cluster = w.rules.describe().obstructions.find(item => item.lane_id === "east" && item.needs_borrow);
  return { directors: { "user-1": { role: "flagger", kind: "segment", lane_id: "east", s_m: (cluster.s0 + cluster.s1) / 2, ...extra } } };
};
const statusOf = (w, id = "user-1") => { const row = w.rules.describe().directors.find(d => d.id === id); return [row?.status, row?.reason]; };

test("zones: an inverted zone, an entry line past its obstruction or an exit line short of it is rejected", () => {
  for (const [shifts, expected] of [
    [{}, ["active", null]],
    [{ entry_shift_m: -30, exit_shift_m: 30 }, ["active", null]],
    [{ entry_shift_m: 50, exit_shift_m: -50 }, ["rejected", "zone_inverted"]],
    [{ entry_shift_m: 30 }, ["rejected", "entry_past_obstruction"]],
    [{ entry_shift_m: -30, exit_shift_m: -95 }, ["rejected", "exit_before_obstruction"]], // exit 260 m → 165 m, short of the truck (174 m)
  ]) {
    const w = world("obstacle", { trafficControl: "none" });
    w.rules.apply(userFlagger(w, shifts));
    assert.deepEqual(statusOf(w), expected, JSON.stringify(shifts));
    if (expected[0] === "rejected") assert.equal(w.directors.directors.size, 0);
  }
});

test("one-way: a flagger on a lane without an opposite lane is rejected (crash scene, wreck right-456)", () => {
  // G27 1b T1 (foreign pin: the wreck id comes from the seeded crash run; census-task-3.md mover 2).
  const w = world("crash", { behaviourLegacy: "pre-g27" });
  while (w.time < 50) w.step({ observe: false });
  const wreck = w.rules.describe().obstructions.find(item => item.id === "right-456");
  assert.ok(wreck?.needs_borrow, "the wreck blocks its lane");
  assert.equal(wreck.zone.rejected, "no_opposite");
  w.rules.apply({ directors: { "user-1": { role: "flagger", kind: "segment", lane_id: "right", s_m: (wreck.s0 + wreck.s1) / 2 } } });
  assert.deepEqual(statusOf(w), ["rejected", "no_opposite"]);
});

test("police not released: a police-role segment is rejected too, unless allowPolice", () => {
  const scene = OBSTACLE;
  const plain = new SandboxWorld(scene, settingsFor(scene, { seed: 7, maxFrames: 0, trafficControl: "none" }));
  plain.rules.apply(userFlagger(plain, { role: "police" }));
  assert.deepEqual(statusOf(plain), ["rejected", "police_disabled"]);
  const internal = world("obstacle", { trafficControl: "none" });
  internal.rules.apply(userFlagger(internal, { role: "police" }));
  assert.deepEqual(statusOf(internal), ["active", null]);
});

test("metrics: rejected directors are listed with their reasons, only when there are any", () => {
  const scene = SCENARIOS.find(item => item.id === "junction");
  const w = new SandboxWorld(scene, settingsFor(scene, { seed: 7, maxFrames: 0, rules: police() }));
  w.step({ observe: false });
  assert.deepEqual(w.metrics().directors_rejected, [{ id: "p1", role: "police", kind: "junction", reason: "police_disabled" }]);
  assert.ok(!("directors" in w.metrics()));
  const none = new SandboxWorld(scene, settingsFor(scene, { seed: 7, maxFrames: 0 }));
  none.step({ observe: false });
  assert.ok(!("directors_rejected" in none.metrics()) && !("directors" in none.metrics()));
});

// G19 re-review: zone validity covers every merged cluster on both lanes, not only the seed. On 臨停閃車 an east
// placement (seed truck east-166) merges the westbound cones west-120: an exit shift of −10 m moved the westbound
// entry past the cones, and a west placement with exit −60 m moved the eastbound entry past the truck.
test("zones: every merged cluster on both lanes must stay between the lines", () => {
  const place = (lane, shifts) => {
    const w = world("obstacle", { trafficControl: "none" });
    const cluster = w.rules.describe().obstructions.find(item => item.lane_id === lane && item.needs_borrow);
    w.rules.apply({ directors: { "user-1": { role: "flagger", kind: "segment", lane_id: lane, s_m: (cluster.s0 + cluster.s1) / 2, ...shifts } } });
    return statusOf(w);
  };
  assert.deepEqual(place("east", {}), ["active", null]);
  assert.deepEqual(place("west", {}), ["active", null]);
  for (const exit_shift_m of [-10, -20, -30]) assert.deepEqual(place("east", { exit_shift_m }), ["rejected", "opposite_obstruction_outside"], `${exit_shift_m}`);
  assert.deepEqual(place("west", { exit_shift_m: -60 }), ["rejected", "opposite_obstruction_outside"]);
  assert.deepEqual(place("east", { entry_shift_m: -30, exit_shift_m: 30 }), ["active", null]);
});

test("zones: default zones and automatic flaggers stay valid on every scene", () => {
  const invalid = new Set(["zone_inverted", "entry_past_obstruction", "exit_before_obstruction", "opposite_obstruction_outside"]);
  for (const scene of SCENARIOS) {
    const w = new SandboxWorld(scene, settingsFor(scene, { seed: 7, maxFrames: 0, trafficControl: "flagger" }));
    const described = w.rules.describe();
    for (const o of described.obstructions) assert.ok(!invalid.has(o.zone.rejected), `${scene.id} ${o.id}: ${o.zone.rejected}`);
    for (const d of described.directors.filter(item => item.origin === "auto")) assert.equal(d.status, "active", `${scene.id} ${d.id}`);
  }
});
