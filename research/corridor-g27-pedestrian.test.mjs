// G27 phase 1b, Task 7C: the crosswalk walker as a body in the vehicle solver (1b-AI), the onset of a red-light runner (1b-AJ) and the car-person contact as an incident (1b-AK).
// Every case runs in the loaded backend and, in native mode, must equal the JavaScript core's trace.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { collisionCounts, physicalOverruns } from "./corridor-overrun.mjs";
import { CURB_WHOLE, NAMED_RUNS, runCrosswalk } from "./corridor-g27-pedestrian-cases.mjs";
import { compileCorridorCrossings } from "./corridor-crossings.mjs";
import { canStopBefore } from "./corridor-longitudinal.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { CorridorWorld, newTable4Instance } from "./corridor-world.mjs";
import { scene } from "./corridor-g27-pedestrian-cases.mjs";

const addon = process.env.JUNCTION_NATIVE_CORE;
const casesModule = new URL("./corridor-g27-pedestrian-cases.mjs", import.meta.url).href;
const javascript = (() => {
  let cached;
  return () => {
    if (cached) return cached;
    const env = { ...process.env };
    delete env.JUNCTION_NATIVE_CORE;
    const code = `import { runCrosswalk } from ${JSON.stringify(casesModule)};
import { NAMED_RUNS } from ${JSON.stringify(casesModule)};
console.log(JSON.stringify({ off: runCrosswalk({ start: 20, runner: true, legacy: "off" }), waits: runCrosswalk({ start: 20, legacy: "off" }), gap: runCrosswalk({ start: 5, legacy: "off" }), legacy: runCrosswalk({ start: 20, legacy: "pre-g27" }), clear: runCrosswalk({ start: 30, legacy: "off" }),
  named: Object.fromEntries(Object.entries(NAMED_RUNS).map(([name, run]) => [name, run()])) }));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env, encoding: "utf8", maxBuffer: 1 << 26 });
    assert.equal(child.status, 0, child.stderr);
    return cached = JSON.parse(child.stdout);
  };
})();
const eventsOf = run => run.frames.flatMap(frame => frame.events);
// the planar footprints of the trace (the car on the straight x-axis lanes, yaw 0; the walker's 0.5 m square body)
const bodiesOverlap = frame => frame.car && frame.person && footprintsOverlap(
  footprint({ position_m: [frame.car.x, 0], yaw_rad: 0, length_m: frame.car.length, width_m: frame.car.width }),
  footprint({ position_m: frame.person.position, yaw_rad: Math.PI / 2, length_m: 0.5, width_m: 0.5 }));
const named = name => {
  const run = NAMED_RUNS[name]();
  if (addon) assert.deepEqual(JSON.parse(JSON.stringify(run)), javascript().named[name], `${name}: JS equals C++`);
  return run;
};
const CAR_HALF_WIDTH = 1.78 / 2, HALF_BODY = 0.25, CAPABILITY = 4, DT = 0.1; // the fixture's car (car profile: 1.78 m wide, 4 m/s2 capability) and walker

test("1b-AI: a car that cannot stop for the (red-light runner) walker has the physical overrun class pedestrian_overrun (exogenous onset under C-ON1: it could not stop when the runner first constrained it), after the 1.8 line event", () => {
  const run = runCrosswalk({ start: 20, runner: true, legacy: "off" }); // a red-light runner: ruling 1b-AL exempts it from gap acceptance
  const events = eventsOf(run);
  const line = events.find(event => event.type === "pedestrian_crossing_overrun");
  const body = events.find(event => event.type === "pedestrian_overrun");
  assert.deepEqual([line.agent_id, line.physical, line.onset, line.counts_as_collision], ["car", false, "model", false], "the 1.8 line event keeps its definition");
  // C-ON1 (I-4): the onset of a runner is judged on the first tick its body is on the car's way, from the car's step-start state (T2 under C-ON1: "model" before)
  assert.deepEqual([body.agent_id, body.other_id, body.source, body.reason, body.physical, body.onset, body.counts_as_collision],
    ["car", "person", "leaderWaitReason", "pedestrian_crossing", true, "exogenous", true]);
  assert.ok(line.tick < body.tick, "the line is crossed before the body is reached");
  assert.equal(events.filter(event => event.type === "safety_brake").length, 0);
  // I-6: braking at capability (4 m/s2 for a car at dt 0.1). From the first tick the walker's body is in the car's path until the tick before the contact, the speed falls by
  // exactly 0.4 m/s per tick (the contact tick itself stops the car in one step, ruling 1b-Y, as C-58); before it, by at most 0.4
  const contactTick = events.find(event => event.type === "vehicle_contact").tick;
  const binds = run.frames.find(frame => frame.person && frame.person.position[1] + HALF_BODY > -CAR_HALF_WIDTH).tick;
  assert.ok(binds < contactTick - 1);
  for (let tick = 2; tick < contactTick; tick++) {
    const drop = run.frames[tick - 2].car.v - run.frames[tick - 1].car.v;
    if (tick >= binds) assert.ok(Math.abs(drop - CAPABILITY * DT) < 1e-9, `tick ${tick}: drop ${drop}`);
    else assert.ok(drop <= CAPABILITY * DT + 1e-9, `tick ${tick}: drop ${drop}`);
  }
  if (addon) assert.deepEqual(JSON.parse(JSON.stringify(run)), javascript().off, "JS equals C++");
});

test("1b-AK + 1b-AH: the car-person contact (red-light runner) is recorded with the car and person ids and counted once (R24); the car stops with no overlap; inside the junction box the incident blocks the movements whose paths meet it", () => {
  const run = runCrosswalk({ start: 20, runner: true, legacy: "off" }); // a red-light runner: ruling 1b-AL exempts it from gap acceptance
  const events = eventsOf(run);
  const contacts = events.filter(event => event.type === "vehicle_contact");
  assert.equal(contacts.length, 1, "one contact, not one per tick");
  const [contact] = contacts;
  assert.deepEqual([contact.follower_id, contact.leader_id, contact.leader_kind, contact.vehicle_ids, contact.onset], ["car", "person", "pedestrian", ["car", "person"], "exogenous"]);
  // the crosswalk lies over the movement box of this fixture: both bodies are wholly inside it, so there is no lane range to close and the incident blocks the movement
  assert.deepEqual([contact.lane_ranges, contact.movement_ids, contact.incident_id !== null], [[], ["through"], true]);
  assert.equal(events.filter(event => event.type === "road_incident_applied").length, 0);
  assert.deepEqual(run.contacts.map(record => [record.incident_id, record.vehicle_ids, record.movement_ids]), [[contact.incident_id, ["car", "person"], ["through"]]],
    "the 1b-AE adapter keeps the incident, both ids and the blocked movements");
  // the car stops at the contact point and stays held (C-58): speed 0 from the contact tick on, and its body never overlaps the person's
  const after = run.frames.filter(frame => frame.tick >= contact.tick && frame.car);
  assert.ok(after.every(frame => frame.car.v === 0));
  assert.ok(after.filter(frame => frame.tick > contact.tick).every(frame => frame.car.wait === "road_failure"), "held by the incident (C-58) from the next tick");
  // C-AK1: no overlap in any frame, the stopped car's frames included (the engine's planar footprint test; the car stops touching the walker's body)
  assert.ok(run.frames.filter(frame => frame.car && frame.person).length > contact.tick);
  assert.ok(run.frames.every(frame => !bodiesOverlap(frame)));
  // M-5: the contact point is where the bodies meet (the point of the car's body nearest to the walker), and both bodies are in the box (no lane range)
  const atContact = run.frames[contact.tick - 1];
  assert.ok(Math.abs(contact.contact_point_m[0] - (atContact.car.x + atContact.car.length / 2)) < 1e-9, "on the car's front");
  assert.ok(Math.abs(contact.contact_point_m[1]) <= CAR_HALF_WIDTH + 1e-9 && contact.contact_point_m[1] !== 0, "at the walker's side of the front, not the front centre");
  // an exogenous-onset physical overrun (C-ON1) is a collision, counted once with the contact pair
  assert.equal(physicalOverruns(events, "model"), 0);
  assert.equal(physicalOverruns(events, "exogenous"), 1);
  assert.deepEqual(collisionCounts(events, [["car", "person"]]), { model: 0, exogenous: 1, total: 1 });
  if (addon) assert.deepEqual(JSON.parse(JSON.stringify(run)), javascript().off, "JS equals C++");
});

test("1b-AI: a car that can stop or pass has no overrun and no contact; pre-g27 is unchanged (no body, a safety_brake, no contact)", () => {
  const clear = runCrosswalk({ start: 30, legacy: "off" });
  assert.equal(eventsOf(clear).filter(event => /_overrun$|^vehicle_contact$/.test(event.type)).length, 0);
  const legacy = runCrosswalk({ start: 20, legacy: "pre-g27" });
  const events = eventsOf(legacy);
  assert.ok(events.some(event => event.type === "safety_brake" && event.reason === "pedestrian_crossing"));
  assert.equal(events.filter(event => /_overrun$|^vehicle_contact$/.test(event.type)).length, 0);
  if (addon) {
    assert.deepEqual(JSON.parse(JSON.stringify(clear)), javascript().clear);
    assert.deepEqual(JSON.parse(JSON.stringify(legacy)), javascript().legacy);
  }
});

test("1b-AL: a walker that is not a runner waits at the band edge while an approaching car cannot stop, and enters when the car can", () => {
  const waits = runCrosswalk({ start: 20, legacy: "off" }), gap = runCrosswalk({ start: 5, legacy: "off" });
  for (const run of [waits, gap]) {
    assert.equal(eventsOf(run).filter(event => /_overrun$|^vehicle_contact$|^safety_brake$|^gap_intrusion$/.test(event.type)).length, 0, "no overrun, no contact");
    assert.equal(run.contacts.length, 0);
  }
  // start 20: at 10 m/s the car cannot stop before the band (4 m/s2, 12.5 m) when the walker reaches the band edge, so the walker holds at the edge (y -1.25: the band's -1 less its half body)
  const approaching = waits.frames.filter(frame => frame.car && frame.person && frame.car.x < 65);
  assert.ok(approaching.every(frame => frame.person.position[1] <= -1.25 + 1e-9), "the walker never enters the band under the approaching car");
  assert.ok(approaching.every(frame => Math.abs(frame.car.v - 10) < 1e-9), "the car is not slowed: nobody is in the band");
  assert.ok(waits.frames.some(frame => frame.person && frame.person.position[1] > 0), "the walker crosses after the car has gone");
  // start 5: the car can stop, so the walker enters the band while the car is still short of the crosswalk, and the car yields
  assert.ok(gap.frames.some(frame => frame.car && frame.person && frame.car.x < 55 && frame.person.position[1] > -1.25), "the walker enters with the car still far");
  assert.ok(gap.frames.some(frame => frame.car && frame.car.v < 9));
  if (addon) {
    assert.deepEqual(JSON.parse(JSON.stringify(waits)), javascript().waits, "JS equals C++");
    assert.deepEqual(JSON.parse(JSON.stringify(gap)), javascript().gap, "JS equals C++");
  }
});

test("1b-AJ: only a scheduled red-light runner is a table 4 input; the other walker's onset is model (above), and redRunnerIds names the runners", () => {
  const lane = (id, from, to, successors) => ({ id, centerline_m: [[from, 0, 0], [to, 0, 0]], allowed_types: ["car"], successors });
  const map = { topology_version: "connected-3d-v1", lanes: [lane("in", 0, 60, ["out"]), lane("out", 72, 140, [])],
    movements: [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: [[60, 0, 0], [72, 0, 0]] }], stop_lines: [],
    signal_groups: [{ id: "walk-signal", movement_ids: [], stop_line_ids: [] }],
    crosswalks: [{ id: "walk", path_m: [[65, -9, 0], [65, 9, 0]], conflict_movement_ids: ["through"], signal_group_id: "walk-signal",
      conflict_bands: [{ movement_id: "through", start_s_m: 8, end_s_m: 10 }] }] };
  const pedestrians = [{ id: "runner", crosswalk_id: "walk", tick: 1, speed_mps: 2, red_entry_until_tick: 20 }, { id: "patient", crosswalk_id: "walk", tick: 1, speed_mps: 1 }];
  const world = compileCorridorCrossings(map, pedestrians, 60).createWorld(new Set(["through"]), undefined, false);
  const events = [];
  world.step({ tick: 1, dt: 0.1, signals: { "walk-signal": { state: "red" } }, vehicleMovements: new Set(), events });
  assert.deepEqual([...world.redRunnerIds()], ["runner"]);
});

test("C-AL1 (review C-1): a band narrower than the car's path holds the walker at the last pose wholly outside the path; no deadlock and no contact", () => {
  // the vehicle path is the lane occupancy the solver sees for a body: 0.89 m each side of the centre line, so a walker's centre must stay at |y| >= 1.14
  const edge = -(CAR_HALF_WIDTH + HALF_BODY);
  for (const name of ["narrowFast", "narrowFast14"]) {
    const run = named(name);
    assert.equal(eventsOf(run).filter(event => /_overrun$|^vehicle_contact$|^gap_intrusion$|^safety_brake$/.test(event.type)).length, 0, `${name}: no overrun, no contact`);
    assert.equal(run.contacts.length, 0);
    const approaching = run.frames.filter(frame => frame.car && frame.person && frame.car.x < 65);
    assert.ok(approaching.every(frame => frame.person.position[1] <= edge + 1e-6 && !bodiesOverlap(frame)), `${name}: the walker stays wholly outside the car's path`);
    assert.ok(approaching.some(frame => Math.abs(frame.person.position[1] - edge) < 1e-6), `${name}: it waits exactly at the path edge`);
    assert.ok(approaching.every(frame => Math.abs(frame.car.v - 10) < 1e-9), `${name}: the car is not slowed`);
    assert.ok(run.frames.some(frame => frame.person && frame.person.position[1] > 0), `${name}: the walker crosses after the car`);
  }
  // the slow car reserves the movement; the walker's reservation wait uses the same edge, so neither waits for the other (before: both stuck for the rest of the run)
  const slow = named("narrowSlow"), legacy = named("narrowSlowLegacy");
  const done = run => run.frames.flatMap(frame => frame.events.filter(event => event.type === "despawn").map(event => [event.agent_id, frame.tick]));
  assert.deepEqual(done(slow), [["person", 239]]);
  assert.ok(slow.frames.at(-1).car.x - slow.frames.at(-1).car.length / 2 > 72, "the car has left the movement box");
  assert.ok(slow.frames.every(frame => !bodiesOverlap(frame) && (!frame.car || frame.car.wait !== "pedestrian_crossing")), "the car never waits for the walker");
  assert.equal(eventsOf(slow).filter(event => /_overrun$|^vehicle_contact$/.test(event.type)).length, 0);
  assert.deepEqual(done(legacy), [["person", 237]], "pre-g27 is unchanged");
});

test("C-AL2 (review C-2): a band-less crosswalk from the curb gets 1b-AL on its path; no car-person contact in the grid where 5 of 48 runs collided; pre-g27 unchanged", () => {
  const grid = legacy => {
    const rows = [];
    for (const start of [10, 15, 20, 25, 28, 30, 32, 35, 38, 40, 42, 45]) for (const walkTick of [1, 10, 20, 25]) {
      const run = runCrosswalk({ start, walkTick, walkSpeed: 1.4, legacy, crosswalk: CURB_WHOLE }, 200);
      rows.push({ start, walkTick, events: eventsOf(run), contacts: run.contacts.length, overlap: run.frames.some(bodiesOverlap) });
    }
    return rows;
  };
  const off = grid("off");
  assert.equal(off.length, 48);
  for (const row of off) {
    assert.deepEqual([row.events.filter(event => event.type === "pedestrian_overrun" || event.type === "vehicle_contact").length, row.contacts, row.overlap], [0, 0, false],
      `start ${row.start}, walker tick ${row.walkTick}`);
    assert.deepEqual(collisionCounts(row.events), { model: 0, exogenous: 0, total: 0 });
  }
  // review P (C-AL3, C-AL4 not adopted): no overrun of any kind counts as a collision. The overruns left are line-only (non-physical) pedestrian_crossing_overrun events with a model
  // onset, in 6 runs (as at e58037c): the walker accepts the gap (the car can stop before its body) and its lock then gates the car at the movement entry, which it can no longer
  // stop at. Inventory (C-D3, 7E).
  const overruns = off.flatMap(row => row.events.filter(event => /_overrun$/.test(event.type)).map(event => [row.start, row.walkTick, event.type, event.onset, event.physical,
    event.counts_as_collision, event.tick]));
  assert.deepEqual(overruns, [[28, 25, "pedestrian_crossing_overrun", "model", false, false, 37], [32, 20, "pedestrian_crossing_overrun", "model", false, false, 34],
    [35, 25, "pedestrian_crossing_overrun", "model", false, false, 27], [40, 20, "pedestrian_crossing_overrun", "model", false, false, 22],
    [42, 10, "pedestrian_crossing_overrun", "model", false, false, 24], [42, 20, "pedestrian_crossing_overrun", "model", false, false, 20]]);
  const legacy = grid("pre-g27");
  assert.ok(legacy.every(row => row.contacts === 0 && row.events.every(event => event.type === "safety_brake")), "pre-g27: safety brakes only");
  assert.equal(legacy.filter(row => row.events.length).length, 11);
});

test("C-AL2: a walker whose start pose is already in the car's path is judged at admission, and its pending request does not lock the car", () => {
  const run = named("inPath");
  // the walker requests at tick 35 with the 10 m/s car 10 m short of the crosswalk: it is not admitted, and the car passes without a gate or a brake
  assert.ok(run.frames.filter(frame => frame.tick >= 35 && frame.car && frame.car.x - frame.car.length / 2 < 65.25).every(frame => !frame.person && Math.abs(frame.car.v - 10) < 1e-9));
  assert.equal(eventsOf(run).length, 0, "no line overrun, no brake, no contact");
  assert.ok(run.frames.some(frame => frame.person && frame.person.position[1] > 0), "the walker crosses after the car");
});

// Ruling C-AL3 (option A): in the deferred whole mode an admitted walker locks the movement anywhere on the crosswalk unless the gap judgement (or the C-1 body hold) keeps it
// outside the path; a request that is only pending does not lock. Here the walker requests at tick 30 but is not admitted while its start pose is under the car held by the
// red signal (C-1 (b)); the pending request must not hold the car when its signal turns green at tick 100.
test("C-AL3: a pending (not yet admitted) request on a band-less crosswalk does not lock the car", () => {
  const whole = named("underCarWhole");
  const admitted = whole.frames.find(frame => frame.person);
  assert.ok(admitted.tick > 101, "still pending when the signal turns green");
  assert.ok(whole.frames.every(frame => !frame.car || frame.car.wait !== "pedestrian_crossing"), "the car never waits for the pending request");
  assert.deepEqual(whole.frames.filter(frame => frame.tick >= 30 && frame.tick <= 100).map(frame => frame.car.wait).filter((wait, index, all) => all.indexOf(wait) === index), ["signal"]);
  assert.equal(whole.frames.find(frame => frame.car.v > 0).tick, 101, "the car leaves on the first green tick");
  assert.ok(whole.frames.every(frame => !bodiesOverlap(frame)));
});

test("C-AK1 (review I-7): a walker does not step into a vehicle body already on its way; the car held at the line over the crosswalk is never overlapped", () => {
  const run = named("underCar");
  const frames = run.frames.filter(frame => frame.car && frame.person);
  assert.ok(frames.length > 100);
  assert.ok(run.frames.every(frame => frame.car && frame.car.v === 0 && Math.abs(frame.car.x - run.frames[0].car.x) < 1e-12), "the car is stationary throughout");
  assert.ok(frames.every(frame => !bodiesOverlap(frame)), "no overlap in any frame");
  // review P C-1: the walker holds at the band's edge (station 8 - 0.25 on the path from y -9), outside the band, so it locks nothing; before, it held where its body met the
  // car's side (y -1.14), inside the band [8, 10], which locked the movement of the car waiting for it
  const edge = 8 - HALF_BODY - 9;
  assert.ok(frames.slice(-60).every(frame => Math.abs(frame.person.position[1] - edge) < 1e-9), "the walker holds at the band edge");
  assert.equal(eventsOf(run).length, 0);
  // review P C-1: the same with the car's signal turning green at tick 100: the car leaves first (it was locked from tick 75 to the end before), then the walker crosses
  const green = named("underCarGreen");
  assert.ok(green.frames.every(frame => !bodiesOverlap(frame)), "green: no overlap");
  assert.deepEqual(eventsOf(green).map(event => [event.type, event.agent_id, event.tick]), [["despawn", "person", 189], ["despawn", "car", 201]]);
  assert.equal(green.frames.find(frame => frame.car.v > 0).tick, 101);
  // review P C-1 (b): a band-less crosswalk whose start pose is under the stopped car: the walker is not admitted inside the car's body; it starts once the car has gone
  const whole = named("underCarWhole");
  assert.ok(whole.frames.every(frame => !bodiesOverlap(frame)), "whole: no overlap");
  assert.deepEqual(eventsOf(whole).map(event => [event.type, event.agent_id, event.tick]), [["despawn", "car", 201], ["despawn", "person", 206]]);
  const entered = whole.frames.find(frame => frame.person);
  assert.ok(entered.tick > 101 && entered.car.x - entered.car.length / 2 > 58 + HALF_BODY, "admitted only once the car's rear has passed the crosswalk");
  // a runner on a crosswalk a 10 m/s car is already over: the runner waits at the car's side until it has passed (before: 11 ticks of overlap)
  for (const name of ["side50", "side52"]) {
    const side = named(name);
    assert.ok(side.frames.every(frame => !bodiesOverlap(frame)), `${name}: no overlap`);
    // review P C-1: the runner now waits at the band edge (not beside the car inside the band); when the car has passed the crosswalk it enters the band, whose lock closes
    // the movement entry ahead of the car (x 60): one line-only event, not a collision (C-D3 family, reported); no physical overrun, no contact
    assert.deepEqual(eventsOf(side).filter(event => /_overrun$|^vehicle_contact$/.test(event.type)).map(event => [event.type, event.physical, event.counts_as_collision, event.onset, event.tick]),
      [["pedestrian_crossing_overrun", false, false, "model", 12]], name);
    assert.ok(side.frames.some(frame => frame.person && frame.person.position[1] > 1.14), `${name}: the runner crosses after the car`);
  }
});

test("review P (C-1 variant): a walker held by a vehicle body never locks that vehicle's movement; a wide declared band at x 57 under the car stopped at the line", () => {
  // the walker (1.4 m/s from y -9) enters the band [5, 13] (y -4 to 4) while outside the car's path and reaches the car's side inside the band as the car stops at the
  // x 60 line for a red until tick 150. Before: the body-held walker locked the movement (protectBands) and both waited forever. Now it holds at the path edge, outside
  // the car's path (y -1.14, station path.entry), marked held for the movement; the car leaves on the first green tick, then the walker crosses.
  const run = named("wideBand");
  assert.ok(run.frames.every(frame => !bodiesOverlap(frame)), "no overlap");
  assert.deepEqual(eventsOf(run).map(event => [event.type, event.agent_id, event.tick]), [["despawn", "car", 251], ["despawn", "person", 260]]);
  assert.ok(run.frames.every(frame => !frame.car || frame.car.wait !== "pedestrian_crossing"), "the car never waits for the walker");
  assert.equal(run.frames.find(frame => frame.tick > 150 && frame.car.v > 0).tick, 151, "the car leaves on the first green tick");
  const held = run.frames.filter(frame => frame.tick >= 58 && frame.tick <= 185);
  assert.ok(held.every(frame => Math.abs(frame.person.position[1] - (-1.14)) < 1e-6), "the walker waits at the car's side, outside its path");
});

test("review P (C-AL1, x 59.9): a walker already in the declared band is gap-judged when its step enters the vehicle path; no contact with the car that cannot stop", () => {
  // the crosswalk straddles the x 60 stop line. Before (e58037c, b0759d3): the walker, accepted at the band's entry, stepped from the band into the car's path inside its
  // stopping distance (front 59.65) with no judgement: a model pedestrian_overrun and vehicle_contact at tick 61. Now the step into the path region is judged (1b-AL) and
  // refused while the car cannot stop: the walker waits at the path edge until the car has stopped and gone, then crosses.
  const run = named("lineBand");
  assert.ok(run.frames.every(frame => !bodiesOverlap(frame)), "no overlap");
  assert.deepEqual(eventsOf(run).map(event => [event.type, event.agent_id, event.tick]), [["despawn", "car", 251], ["despawn", "person", 260]]);
  assert.deepEqual(run.contacts, []);
  const held = run.frames.filter(frame => frame.tick >= 58 && frame.tick <= 185);
  assert.ok(held.every(frame => Math.abs(frame.person.position[1] - (-1.14)) < 1e-6), "the walker waits outside the car's path");
  assert.ok(run.frames.filter(frame => frame.tick >= 58 && frame.tick <= 66).every(frame => frame.car.v > 0), "while the car is still braking to the line");
});

test("C-ON1 (1b-AJ, I-4): a runner's onset is judged on the first tick its body is on the car's way, from the car's step-start state: exogenous if it could not stop then, model otherwise", () => {
  // exogenous: the perpendicular runner (start 20). Recomputed from the trace: on the first tick the walker's swept body reaches the car's path, the car (its previous frame)
  // cannot stop before the walker's body
  const exogenous = runCrosswalk({ start: 20, runner: true, legacy: "off" });
  if (addon) assert.deepEqual(JSON.parse(JSON.stringify(exogenous)), javascript().off);
  const first = exogenous.frames.find(frame => frame.person && frame.person.position[1] + HALF_BODY > -CAR_HALF_WIDTH);
  const before = exogenous.frames[first.tick - 2].car;
  assert.equal(canStopBefore(65 - HALF_BODY - (before.x + before.length / 2), before.v, CAPABILITY, DT, 0, 1e-9), false);
  assert.deepEqual(exogenous.runnerOnsets, [["car|person", true]]);
  assert.deepEqual(eventsOf(exogenous).filter(event => event.type === "pedestrian_overrun" || event.type === "vehicle_contact").map(event => [event.type, event.onset]),
    [["pedestrian_overrun", "exogenous"], ["vehicle_contact", "exogenous"]]);
  // model: a diagonal crosswalk; the runner's body is first on the car's way while the 6 m/s car can still stop, then walks toward the car, which overruns it later
  const model = named("diagonal");
  assert.deepEqual(model.runnerOnsets, [["car|person", false]]);
  assert.deepEqual(eventsOf(model).filter(event => event.type === "pedestrian_overrun" || event.type === "vehicle_contact").map(event => [event.type, event.onset]),
    [["pedestrian_overrun", "model"], ["vehicle_contact", "model"]]);
  assert.deepEqual(collisionCounts(eventsOf(model), [["car", "person"]]), { model: 1, exogenous: 0, total: 1 });
});

test("C-ON1 (I-3): a box block (1b-AH) is a table 4 instance by its blocked movement id, new only on its first tick", () => {
  const operand = { source: "incidentGate", reason: "closure", instance: "through", lane: "out" };
  const facts = blocked => ({ closed: new Set(), bodies: new Map(), slotZero: new Set(), boxBlocked: new Set(blocked) });
  const motion = blocked => ({ onsetFacts: facts(blocked), boxBlocked: new Set(["through"]), traffic: { incidentClosed: null }, onsetNow: { bodies: new Map() } });
  assert.equal(newTable4Instance(motion([]), { id: "car" }, operand), true, "the block's first tick");
  assert.equal(newTable4Instance(motion(["through"]), { id: "car" }, operand), false, "a block that existed on the previous tick");
});

test("M-7: one runner definition (a walker that started against a red signal) for 1b-AL and 1b-AJ, on a band-less crosswalk too", () => {
  const lane = (id, from, to, successors) => ({ id, centerline_m: [[from, 0, 0], [to, 0, 0]], allowed_types: ["car"], successors });
  const map = { topology_version: "connected-3d-v1", lanes: [lane("in", 0, 60, ["out"]), lane("out", 72, 140, [])],
    movements: [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: [[60, 0, 0], [72, 0, 0]] }], stop_lines: [],
    signal_groups: [{ id: "walk-signal", movement_ids: [], stop_line_ids: [] }],
    crosswalks: [{ id: "walk", path_m: [[65, -9, 0], [65, 9, 0]], conflict_movement_ids: ["through"], signal_group_id: "walk-signal" }] };
  const world = compileCorridorCrossings(map, [{ id: "runner", crosswalk_id: "walk", tick: 1, speed_mps: 2, red_entry_until_tick: 20 }], 60)
    .createWorld(new Set(["through"]), undefined, false);
  world.step({ tick: 1, dt: 0.1, signals: { "walk-signal": { state: "red" } }, vehicleMovements: new Set(), events: [] });
  assert.deepEqual([...world.redRunnerIds()], ["runner"]);
});

test("M-1: a box contact blocks the movements its bodies' road projection meets, elevation respected: a road bridging the box above it stays open", () => {
  const world = new CorridorWorld();
  world.reset(scene({ start: 20, runner: true, legacy: "off", bridge: true }));
  const contacts = [];
  for (let tick = 1; tick <= 60; tick++) contacts.push(...world.step({ target_tick: tick }).events.filter(event => event.type === "vehicle_contact"));
  assert.deepEqual(contacts.map(event => event.movement_ids), [["through"]]); // before M-1 (a 2-D 0.9 m probe): ["over", "through"]
});

test("M-3: a box-only contact incident (no road row) is cleared by its id through cleared_road_incidents; the held car is released", () => {
  const world = new CorridorWorld();
  world.reset(scene({ start: 20, runner: true, legacy: "off" }));
  let contact, cleared;
  const cars = [];
  for (let tick = 1; tick <= 80; tick++) {
    const frame = world.step({ target_tick: tick, ...(tick === 60 && { physics: { cleared_road_incidents: [contact.incident_id] } }) });
    contact ??= frame.events.find(event => event.type === "vehicle_contact");
    cleared ??= frame.events.find(event => event.type === "road_incident_cleared");
    cars.push(frame.observation.agents.find(agent => agent.id === "car"));
    if (tick === 59) assert.deepEqual(world.contactIncidents().map(row => row.incident_id), [contact.incident_id]);
  }
  assert.deepEqual([cleared.tick, cleared.incident_id, cleared.lane_ids, cleared.movement_ids], [60, contact.incident_id, [], ["through"]]);
  assert.deepEqual(world.contactIncidents(), []);
  assert.equal(cars[58].wait_reason, "road_failure");
  assert.ok(cars[79].position_m[0] > cars[58].position_m[0] && cars[79].wait_reason !== "road_failure", "the car drives on");
  // an unknown id still throws
  const other = new CorridorWorld();
  other.reset(scene({ start: 20, runner: true, legacy: "off" }));
  assert.throws(() => other.step({ target_tick: 1, physics: { cleared_road_incidents: ["nope"] } }), /road incident clearance/);
});
