import assert from "node:assert/strict";
import test from "node:test";

import { MesoNetwork } from "./meso-network.mjs";

const section = (id, successor_id = null, settings = {}) => ({
  id, successor_id, storage: 2, travel_ticks: 1, headway_ticks: 1, ...settings,
});
const trip = id => ({ id, type: "car", request_tick: 1 });
const arrival = (id, entry_section_id) => ({ ...trip(id), entry_section_id });
const confluence = [section("west", "exit"), section("ramp", "exit"), section("exit", null, { storage: 1 })];
const demand = [arrival("w1", "west"), arrival("w2", "west"), arrival("r1", "ramp"), arrival("r2", "ramp")];

test("rotates grants among ready approaches and preserves FIFO across a downstream queue", () => {
  const road = new MesoNetwork([
    ...confluence.slice(0, -1), section("exit", "far", { storage: 1, travel_ticks: 2 }), section("far"),
  ]);
  const departureTicks = [];
  for (let tick = 1; tick <= 11; tick++) {
    const frame = road.step({ arrivals: tick === 1 ? demand : [], outlet_capacity: 1 });
    for (const vehicle of frame.departures) departureTicks.push([frame.tick, vehicle]);
    if (tick === 2) assert.deepEqual(frame.observation.sections.map(row => row.occupancy), [1, 2, 1, 0]);
    if (tick === 3) assert.deepEqual(frame.observation.sections.map(row => row.occupancy), [1, 2, 1, 0]);
  }
  assert.deepEqual(departureTicks, [[5, trip("w1")], [7, trip("r1")], [9, trip("w2")], [11, trip("r2")]]);
});

test("skips an approach within its release headway and gives it the next eligible grant", () => {
  const road = new MesoNetwork([
    section("west", "exit", { headway_ticks: 3 }), section("ramp", "exit"), section("exit"),
  ]);
  const arrivals = [...demand, arrival("r3", "ramp")];
  const departures = [];
  for (let tick = 1; tick <= 7; tick++) {
    departures.push(...road.step({ arrivals: tick === 1 ? arrivals : [], outlet_capacity: 1 }).departures);
  }
  assert.deepEqual(departures.map(row => row.id), ["w1", "r1", "r2", "w2", "r3"]);
});

test("reports internal transfers without exposing the queued trip", () => {
  const road = new MesoNetwork(confluence);
  const first = road.step({ arrivals: [arrival("w1", "west")] });
  assert.deepEqual(first.transfers, []);
  const second = road.step();
  assert.deepEqual(second.transfers, [{ trip: trip("w1"), from_section_id: "west", to_section_id: "exit" }]);
  second.transfers[0].trip.id = "changed";
  assert.deepEqual(road.step({ outlet_capacity: 1 }).departures, [trip("w1")]);
});

test("a receiving closure blocks both entries while allowing an occupant to leave", () => {
  const road = new MesoNetwork(confluence);
  assert.deepEqual(road.step({ arrivals: demand }).observation.entry_slots, { west: 0, ramp: 0, exit: 1 });
  road.step();
  const closed = road.step({ arrivals: [arrival("local", "exit")], outlet_capacity: 1, closed_sections: ["exit"] });
  assert.deepEqual(closed.departures, [trip("w1")]);
  assert.deepEqual(closed.observation.sections.map(row => row.occupancy), [1, 2, 0]);
  assert.equal(closed.observation.entry_slots.exit, 0);
  assert.equal(closed.observation.pending, 1);

  const departures = [];
  for (let tick = 4; tick <= 8; tick++) departures.push(...road.step({ outlet_capacity: 1 }).departures);
  assert.deepEqual(departures, [trip("r1"), trip("w2"), trip("r2"), trip("local")]);
});

test("held exits stop transfers and departures but not entries", () => {
  const road = new MesoNetwork(confluence);
  road.step({ arrivals: demand, outlet_capacity: 1 });
  const frames = [];
  for (let k = 0; k < 3; k++) frames.push(road.step({ outlet_capacity: 1, held_exits: ["west"] }));
  const transfers = frames.flatMap(frame => frame.transfers);
  assert.equal(transfers.filter(row => row.from_section_id === "west").length, 0);
  assert.deepEqual(transfers.map(row => row.trip.id), ["r1", "r2"]);
  assert.equal(frames.at(-1).observation.pending, 0);
  assert.equal(frames.at(-1).observation.sections[0].occupancy, 2);

  const before = road.checkpoint();
  assert.throws(() => road.step({ held_exits: ["nowhere"] }), /Unknown meso held section/);
  assert.deepEqual(road.checkpoint(), before);

  assert.deepEqual(road.step({ outlet_capacity: 1 }).transfers.map(row => row.trip.id), ["w1"]);
  assert.deepEqual(road.step({ outlet_capacity: 1, held_exits: ["exit"] }).departures, []);
  assert.deepEqual(road.step({ outlet_capacity: 1 }).departures, [trip("w1")]);
});

test("applies outlet capacity across multiple sinks", () => {
  const road = new MesoNetwork([section("a"), section("b"), section("c")]);
  road.step({ arrivals: [arrival("x", "a"), arrival("y", "b"), arrival("z", "c")], outlet_capacity: 3 });
  const frame = road.step({ outlet_capacity: 2 });
  assert.equal(frame.departures.length, 2);
  assert.equal(frame.observation.in_sections, 1);
  const tail = road.step({ outlet_capacity: 1 });
  assert.deepEqual([...frame.departures, ...tail.departures].map(row => row.id).sort(), ["x", "y", "z"]);
});

test("appends after an active sink and preserves its traffic and release headway", () => {
  const road = new MesoNetwork([
    ...confluence.slice(0, -1), section("exit", null, { storage: 1, headway_ticks: 3 }), section("side"),
  ]);
  road.step({ arrivals: [...demand, arrival("r3", "ramp")] });
  road.step();
  assert.deepEqual(road.step({ outlet_capacity: 1 }).departures, [trip("w1")]);
  road.step({ arrivals: [arrival("local", "exit")], closed_sections: ["west"] });
  const before = road.checkpoint();

  const east = section("east", "far");
  const far = section("far", undefined, { successor_id: undefined });
  const observation = road.appendPath("exit", [east, far]);
  assert.deepEqual(observation, road.observe());
  assert.deepEqual(observation.sections.map(row => row.id), ["west", "ramp", "exit", "side", "east", "far"]);
  const after = road.checkpoint();
  assert.deepEqual(after, {
    ...before,
    sections: [
      ...before.sections.map(row => row.id === "exit" ? { ...row, successor_id: "east" } : row),
      { ...east, queue: [], last_release_tick: null },
      { ...far, successor_id: null, queue: [], last_release_tick: null },
    ],
  });
  const restored = MesoNetwork.fromCheckpoint(after);

  const first = road.step({ outlet_capacity: 2 });
  assert.deepEqual(first, restored.step({ outlet_capacity: 2 }));
  assert.deepEqual(first.transfers, []);
  assert.deepEqual(first.departures, []);
  const second = road.step({ outlet_capacity: 2 });
  assert.deepEqual(second.transfers[0], { trip: trip("r1"), from_section_id: "exit", to_section_id: "east" });
  assert.deepEqual(second.departures, []);
  const third = road.step({ outlet_capacity: 2 });
  assert.deepEqual(third.transfers[0], { trip: trip("r1"), from_section_id: "east", to_section_id: "far" });
  assert.deepEqual(third.departures, []);
  assert.deepEqual(road.step({ outlet_capacity: 2 }).departures, [trip("r1")]);
});

test("rejects invalid path extensions without changing active traffic or routing", () => {
  const road = new MesoNetwork(confluence);
  road.step({ arrivals: demand });
  road.step({ closed_sections: ["west"] });
  const before = road.checkpoint();
  const invalid = [
    ["missing", [section("east")]],
    ["west", [section("east")]],
    ["exit", []],
    ["exit", null],
    ["exit", [section("east", "west"), section("west")]],
    ["exit", [section("east", "east"), section("east")]],
    ["exit", [section("east", "far"), section("far", null, { storage: 0 })]],
    ["exit", [section("east", "far"), section("far", null, { travel_ticks: 1.5 })]],
    ["exit", [section("east", "far"), section("far", null, { headway_ticks: -1 })]],
    ["exit", [section("east"), section("far")]],
    ["exit", [section("east", "far"), section("far", "west")]],
  ];
  for (const [outlet, sections] of invalid) {
    assert.throws(() => road.appendPath(outlet, sections), /meso/i);
    assert.deepEqual(road.checkpoint(), before);
  }
  const restored = MesoNetwork.fromCheckpoint(before);
  assert.deepEqual(road.step({ outlet_capacity: 1 }), restored.step({ outlet_capacity: 1 }));
});

test("checkpoint round trip preserves closure, waiting trips, and the previous merge grant", () => {
  const road = new MesoNetwork(confluence);
  road.step({ arrivals: demand });
  road.step({ closed_sections: ["west"] });
  const snapshot = JSON.parse(JSON.stringify(road.checkpoint()));
  assert.deepEqual(snapshot.closed_sections, ["west"]);
  assert.deepEqual(snapshot.last_grants, { exit: "west" });
  assert.deepEqual(snapshot.pending, [arrival("w2", "west")]);
  const restored = MesoNetwork.fromCheckpoint(snapshot);
  assert.deepEqual(restored.observe(), road.observe());
  const departures = [];
  for (let index = 0; index < 6; index++) {
    const command = { outlet_capacity: 1 };
    const frame = restored.step(command);
    assert.deepEqual(frame, road.step(command));
    departures.push(...frame.departures);
  }
  assert.deepEqual(departures, [trip("w1"), trip("r1"), trip("w2"), trip("r2")]);
});

test("restores an over-capacity migrated lane and lets its occupants drain in stored order", () => {
  const original = new MesoNetwork([section("exit", null, { storage: 1 })], { tick: 10 });
  const snapshot = original.checkpoint();
  snapshot.sections[0].queue = [trip("x"), trip("y")].map(vehicle => ({ trip: vehicle, ready_tick: 10 }));
  assert.throws(() => MesoNetwork.fromCheckpoint(snapshot), /checkpoint/i);
  const restored = MesoNetwork.fromCheckpoint(snapshot, { migrated: true });
  assert.deepEqual(restored.observe().entry_slots, { exit: 0 });
  const first = restored.step({ arrivals: [arrival("z", "exit")], outlet_capacity: 1 });
  assert.deepEqual(first.departures, [trip("x")]);
  assert.equal(first.observation.pending, 1);
  const second = restored.step({ outlet_capacity: 1 });
  assert.deepEqual(second.departures, [trip("y")]);
  assert.equal(second.observation.pending, 0);
  assert.deepEqual(restored.step({ outlet_capacity: 1 }).departures, [trip("z")]);
});

test("validates routing and merge grants without altering an active network", () => {
  assert.throws(() => new MesoNetwork([section("a", "b"), section("b", "a")]), /successor/i);
  assert.throws(() => new MesoNetwork([section("a", "missing")]), /successor/i);
  const road = new MesoNetwork(confluence);
  road.step({ arrivals: demand });
  const before = road.checkpoint();
  for (const command of [{ arrivals: [arrival("new", "missing")] }, { arrivals: [arrival("w1", "ramp")] },
    { closed_sections: ["missing"] }, { outlet_capacity: -1 }]) {
    assert.throws(() => road.step(command), /meso/i);
    assert.deepEqual(road.checkpoint(), before);
  }
  before.last_grants = { exit: "exit" };
  assert.throws(() => MesoNetwork.fromCheckpoint(before), /checkpoint/i);
});
