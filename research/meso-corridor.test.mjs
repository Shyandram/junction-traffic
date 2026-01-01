import assert from "node:assert/strict";
import test from "node:test";

import { MesoCorridor } from "./meso-corridor.mjs";

const sections = [
  { id: "west", storage: 2, travel_ticks: 1, headway_ticks: 2 },
  { id: "east", storage: 1, travel_ticks: 2, headway_ticks: 1 },
];
const entry = (id, type = "car", request_tick = 1) => ({ id, type, request_tick, journey: { end: 3 } });
const occupancy = observation => observation.sections.map(section => section.occupancy);

test("feeds one boundary at a time, preserving FIFO, travel time and headway", () => {
  const road = new MesoCorridor(sections);
  const demand = [entry("a"), entry("b", "motorcycle"), entry("c")];
  assert.equal(road.observe().first_entry_slots, 2);
  const rows = [];
  for (let tick = 1; tick <= 8; tick++) {
    const frame = road.step({ arrivals: tick === 1 ? demand : [], outlet_capacity: 1 });
    assert.equal(frame.tick, tick);
    rows.push([occupancy(frame.observation), frame.observation.pending, frame.departures.map(vehicle => vehicle.id)]);
  }
  assert.deepEqual(rows, [
    [[1, 0], 2, []], [[1, 1], 1, []], [[2, 1], 0, []], [[1, 1], 0, ["a"]],
    [[1, 1], 0, []], [[0, 1], 0, ["b"]], [[0, 1], 0, []], [[0, 0], 0, ["c"]],
  ]);
});

test("closed downstream sections and a full outlet retain demand until receiving space returns", () => {
  const road = new MesoCorridor(sections);
  road.step({ arrivals: [entry("a"), entry("b"), entry("c")], closed_sections: ["east"] });
  const closed = road.step({ outlet_capacity: 1, closed_sections: ["east"] });
  assert.deepEqual(occupancy(closed.observation), [2, 0]);
  assert.equal(closed.observation.pending, 1);
  assert.equal(closed.observation.first_entry_slots, 0);
  assert.equal(closed.observation.sections[1].entry_closed, true);
  road.step();
  road.step();
  const full = road.step();
  assert.deepEqual(occupancy(full.observation), [2, 1]);
  assert.equal(full.observation.sections[1].ready, true);
  assert.deepEqual(full.departures, []);
  const opened = road.step({ outlet_capacity: 1, closed_sections: ["east"] });
  assert.deepEqual(opened.departures, [entry("a")]);
  assert.deepEqual(occupancy(opened.observation), [2, 0]);
  const drained = [];
  for (let tick = 7; tick <= 11; tick++) drained.push(...road.step({ outlet_capacity: 1 }).departures);
  assert.deepEqual(drained, [entry("b"), entry("c")]);
});

test("checks every command before advancing and holds independent vehicle payloads", () => {
  const road = new MesoCorridor(sections, { tick: 12 });
  const vehicle = entry("a", "motorcycle", 10);
  road.step({ arrivals: [vehicle] });
  vehicle.journey.end = 999;
  const before = road.observe();
  for (const command of [{ arrivals: [entry("a")] }, { arrivals: [entry("b"), entry("b")] },
    { arrivals: [{ id: "b" }] }, { closed_sections: ["missing"] }, { outlet_capacity: -1 }]) {
    assert.throws(() => road.step(command), /meso|section|outlet/i);
    assert.deepEqual(road.observe(), before);
  }
  road.step({ outlet_capacity: 1 });
  road.step({ outlet_capacity: 1 });
  assert.deepEqual(road.step({ outlet_capacity: 1 }).departures, [entry("a", "motorcycle", 10)]);
  assert.throws(() => new MesoCorridor([{ id: "false", storage: 0, travel_ticks: 1, headway_ticks: 1 }]), /section/i);
  assert.equal(road.observe().first_entry_slots, 2);
});

test("checkpoint restores queues, deadlines and closures without changing subsequent output", () => {
  const road = new MesoCorridor(sections);
  road.step({ arrivals: [entry("a"), entry("b"), entry("c")] });
  road.step({ closed_sections: ["west"] });
  const checkpoint = JSON.parse(JSON.stringify(road.checkpoint()));
  const restored = MesoCorridor.fromCheckpoint(checkpoint);
  assert.deepEqual(restored.observe(), road.observe());
  for (let index = 0; index < 8; index++) {
    const command = { outlet_capacity: 1, closed_sections: index === 1 ? ["east"] : [] };
    assert.deepEqual(restored.step(command), road.step(command));
  }
  checkpoint.sections[1].queue[0].ready_tick = -5;
  assert.throws(() => MesoCorridor.fromCheckpoint(checkpoint), /checkpoint/i);
});

test("a migrated over-capacity queue retains its occupants and rejects new admission until it drains", () => {
  const sections = [{ id: "lane", storage: 1, travel_ticks: 5, headway_ticks: 1 }];
  const snapshot = new MesoCorridor(sections, { tick: 10 }).checkpoint();
  snapshot.sections[0].queue = ["a", "b"].map(id => ({ trip: entry(id), ready_tick: 10 }));
  assert.throws(() => MesoCorridor.fromCheckpoint(snapshot), /checkpoint/i);
  const migrated = MesoCorridor.fromCheckpoint(snapshot, { migrated: true });
  assert.equal(migrated.observe().first_entry_slots, 0);
  const first = migrated.step({ arrivals: [entry("c")], outlet_capacity: 1 });
  assert.deepEqual(first.departures, [entry("a")]);
  assert.equal(first.observation.pending, 1);
  const second = migrated.step({ outlet_capacity: 1 });
  assert.deepEqual(second.departures, [entry("b")]);
  assert.equal(second.observation.pending, 0);
  assert.equal(second.observation.in_sections, 1);
});
