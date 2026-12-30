import assert from "node:assert/strict";
import test from "node:test";

import { createAccidentLog, createIncidents, incidentTracker, INCIDENT_GAP_S, linkIds } from "./accident-accounting.js";

const count = (rows, at = Infinity) => {
  const incidents = createIncidents();
  for (const [time, ...ids] of rows) incidents.add(time, ids);
  return incidents.count(at);
};

test("incidents: the same bodies still touching are one; after they have been apart for the stated time, another", () => {
  assert.equal(INCIDENT_GAP_S, 10);
  assert.equal(count([[1, "a", "b"], [1.1, "a", "b"], [3, "a", "b"], [12.9, "a", "b"]]), 1);
  assert.equal(count([[1, "a", "b"], [11.1, "a", "b"]]), 2);
});

test("incidents: vehicles joined by contact are one, also when a later contact joins two", () => {
  assert.equal(count([[1, "a", "b"], [2, "b", "c"], [3, "c", "d"]]), 1);
  assert.equal(count([[1, "a", "b"], [2, "c", "d"]]), 2);
  const rows = [[1, "a", "b"], [2, "c", "d"], [5, "b", "c"]];
  assert.equal(count(rows), 1);
  assert.equal(count(rows, 4), 2, "as it stood at 4 s");
  assert.equal(count(rows, 0.5), 0);
});

test("incidents: a fixed pole or guardrail does not join vehicles; a train conflict is kept", () => {
  assert.deepEqual(linkIds({ type: "contact", agent_ids: ["a", "p1"], source: "breakaway_pole", object_id: "p1" }), ["a"]);
  assert.deepEqual(linkIds({ type: "contact", agent_ids: ["rail-1", "a"], source: "guardrail_post", guardrail_post_contact: true }), ["a"]);
  assert.deepEqual(linkIds({ type: "rail_crossing_train_conflict", agent_id: "a", train_id: "t1" }), ["a", "t1"]);
  assert.equal(linkIds({ type: "tolerated_touch", agent_ids: ["a", "b"] }), null);
});

test("incidents: the event list is marked, one first row per incident, and counted up to a time", () => {
  const event = (time, ...agent_ids) => ({ time, raw: { type: "contact", agent_ids } });
  const events = [event(1, "a", "b"), { time: 1, raw: { type: "spawn" } }, event(1.5, "a", "b"), event(2, "c", "d")];
  const tracker = incidentTracker(events);
  assert.deepEqual(events.map(row => Boolean(row.incidentRepeat)), [false, false, true, false]);
  assert.deepEqual([tracker.count(1.6), tracker.touches(1.6), tracker.count(2)], [1, 2, 2]);
  events.push(event(3, "b", "c"));
  const merged = incidentTracker(events);
  assert.equal(merged, tracker);
  assert.equal(merged.count(3), 1);
  assert.equal(events[3].incidentRepeat, true, "the later first row gives way");
  assert.equal(events[0].incident.touches, 4);
  assert.deepEqual([...events[0].incident.ids].sort(), ["a", "b", "c", "d"]);
});

test("accident log: incidents and raw touches beside the pair encounters", () => {
  const log = createAccidentLog({ stepS: 0.1 });
  const touch = (a, b) => ({ type: "contact", agent_ids: [a, b] });
  for (const [tick, events] of [[10, [touch("a", "b")]], [11, [touch("a", "b")]], [30, [touch("a", "b"), touch("b", "c")]]]) {
    log.observe({ observation: { tick, agents: [] }, events });
  }
  const run = log.result();
  assert.deepEqual([run.with_accidents.incidents, run.with_accidents.touches, run.with_accidents.contacts], [1, 4, 3]);
});

test("incidents: a source that drops its oldest events keeps its count", () => {
  const event = (time, ...agent_ids) => ({ time, raw: { type: "contact", agent_ids } });
  const events = [event(1, "a", "b"), event(20, "c", "d"), event(40, "e", "f")];
  assert.equal(incidentTracker(events).count(), 3);
  events.splice(0, 2);
  events.push(event(60, "g", "h"));
  const tracker = incidentTracker(events);
  assert.deepEqual([tracker.count(), tracker.touches()], [4, 4]);
});
