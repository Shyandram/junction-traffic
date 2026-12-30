import assert from "node:assert/strict";
import { test } from "node:test";
import { blockerOf, createRingLog, findRings, holdCause, parseWaitLine, queueHead, rememberHolds, rootOf } from "./site-wait-graph.mjs";

const line = (tick, id, wait, gate, { leader = "-", merge = "-" } = {}) =>
  parseWaitLine(`W ${tick} ${id} ${wait} ${wait} 0.00 ${gate} 1.00 ${leader} 10.00 ${merge} -`);

test("a line names the blocker its wait reason points at", () => {
  assert.equal(blockerOf(line(10, "a", "yield", "b", { leader: "c" })), "b");
  assert.equal(blockerOf(line(10, "a", "queue", "-", { leader: "c" })), "c");
  assert.equal(blockerOf(line(10, "a", "merge_queue", "-", { merge: "d" })), "d");
  assert.equal(blockerOf(line(10, "a", "signal", "-", { leader: "c" })), null);
});

test("a ring is found once, and a vehicle behind it ends in it", () => {
  const rows = [line(10, "t", "queue", "-", { leader: "c" }), line(10, "c", "yield", "a"), line(10, "a", "conflict", "c")];
  assert.deepEqual(findRings(rows), [["a", "c"]]);
  assert.deepEqual(rootOf(rows, "t"), { ring: ["a", "c"] });
});

test("a chain that ends at a red light is no ring", () => {
  const rows = [line(10, "a", "queue", "-", { leader: "b" }), line(10, "b", "signal", "-")];
  assert.deepEqual(findRings(rows), []);
  assert.deepEqual(rootOf(rows, "a"), { end: "b", reason: "signal", on: null });
});

test("only a ring that outlasts the hold counts, dated at its start", () => {
  const log = createRingLog(100);
  const at = tick => [line(tick, "a", "yield", "b"), line(tick, "b", "conflict", "a")];
  log.observe(at(10), row => row.id);
  log.observe(at(60), row => row.id);
  assert.equal(log.first(), null);
  log.observe(at(110), row => row.id);
  assert.deepEqual(log.first(), { since: 10, members: ["a", "b"] });
});

test("a red light keeps the hold the vehicle had when it could go, until it moves", () => {
  const green = [line(10, "a", "downstream_queue", "b")], red = [line(20, "a", "signal", "-")];
  const first = rememberHolds(new Map(), green);
  const second = rememberHolds(first.held, red);
  assert.equal(blockerOf(second.rows[0]), "b");
  assert.equal(blockerOf(rememberHolds(rememberHolds(second.held, []).held, red).rows[0]), null);
});

test("an exit held by a standing vehicle the trace does not list is named so, not followed", () => {
  const row = line(10, "a", "downstream_queue", "b"), rows = new Map([["a", row]]);
  // the frame says b stands, on another lane; the trace of that second has no row for it
  const agents = new Map([["a", { lane: "one", still: true }], ["b", { lane: "two", still: true }]]);
  assert.deepEqual(queueHead(rows, "a"), { row, ring: false });
  assert.equal(queueHead(rows, "b"), null);
  assert.equal(holdCause(rows, agents, row, false, agent => agent.lane), "full exit, its holder not in the trace");
});
