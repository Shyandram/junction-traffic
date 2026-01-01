// v0.4 T10c: interchange arrivals that need an exit transfer carry the missed-exit continuation (register V-08, spec F-22, G12-D8, C-173).
// Same continuation as T5b gives the F0 template: the start lane, inside a closed_loop.freeway block (only the C++ loader accepts it, scenario.cpp own_lane).
// The JS structure tests need no binary; the native test is skipped when JUNCTION_CORE_CLI is unset.
import assert from "node:assert/strict";
import test from "node:test";

import { INTERCHANGE_RUN_TYPES, buildInterchangeScenario, runInterchange } from "./interchange-run.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const BLOCK = { version: "g12-v1" };

test("v04 the interchange runner with missed_exit sends a closed_loop.freeway block, so the C++ loader accepts an own-lane continuation", () => {
  for (const type of INTERCHANGE_RUN_TYPES) {
    const { scenario } = buildInterchangeScenario({ type, seed: 1, missed_exit: true });
    assert.deepEqual(scenario.manifest.closed_loop.freeway, BLOCK, type);
    assert.equal(scenario.manifest.closed_loop.required_successor_transfer_routes !== undefined, true, type);
  }
});

test("v04 every arrival that starts on a through lane and needs an exit transfer carries its start lane as the missed-exit continuation", () => {
  for (const type of INTERCHANGE_RUN_TYPES) {
    const { scenario } = buildInterchangeScenario({ type, seed: 1, missed_exit: true });
    const lanes = new Map(scenario.map.lanes.map(lane => [lane.id, lane]));
    const exiting = scenario.arrivals.filter(a => lanes.get(a.start_lane_id).element_role === "through" && lanes.get(a.end_lane_id).element_role !== "through");
    assert.ok(exiting.length > 50, `${type}: the fixture has exiting through traffic`);
    for (const a of exiting) assert.equal(a.missed_exit_end_lane_id, a.start_lane_id, `${type} ${a.id}`);
  }
});

// The continuation is one lane per arrival and the C++ core applies it at every required transfer of the route, so it would also make an entering
// car abandon its merge (diamond seed 2: a brush on the through lane, a disabled vehicle, a 446 s queue). A car that must exit and then merge onto
// the other carriageway keeps no continuation: its entrance wait (F1: "an entering car that cannot merge waits at its hold") is the rule that matters.
test("v04 an arrival that must exit and then merge onto a mainline carries no continuation", () => {
  for (const type of INTERCHANGE_RUN_TYPES) {
    const { scenario } = buildInterchangeScenario({ type, seed: 1, missed_exit: true });
    const lanes = new Map(scenario.map.lanes.map(lane => [lane.id, lane]));
    const both = scenario.arrivals.filter(a => lanes.get(a.start_lane_id).element_role === "through" && lanes.get(a.end_lane_id).element_role === "through"
      && a.start_lane_id !== a.end_lane_id);
    if (type !== "trumpet") assert.ok(both.length > 10, `${type}: the fixture has exit-then-merge traffic`);
    for (const a of both) assert.equal(Object.hasOwn(a, "missed_exit_end_lane_id"), false, `${type} ${a.id}`);
  }
});

test("v04 arrivals with a direct route, and arrivals that start off the mainline, carry no continuation", () => {
  for (const type of INTERCHANGE_RUN_TYPES) {
    const { scenario } = buildInterchangeScenario({ type, seed: 1, missed_exit: true });
    const lanes = new Map(scenario.map.lanes.map(lane => [lane.id, lane]));
    for (const a of scenario.arrivals) {
      const own = a.start_lane_id === a.end_lane_id;
      const through = lanes.get(a.start_lane_id).element_role === "through";
      if (own || !through) assert.equal(Object.hasOwn(a, "missed_exit_end_lane_id"), false, `${type} ${a.id}`);
    }
  }
});

test("v04 without the option (no closed_loop.freeway block) the arrivals keep no continuation: the frozen JS engine and the pins are unchanged", () => {
  for (const type of INTERCHANGE_RUN_TYPES) {
    const { scenario } = buildInterchangeScenario({ type, seed: 1 });
    assert.equal(scenario.manifest.closed_loop.freeway, undefined, type);
    assert.equal(scenario.arrivals.some(a => Object.hasOwn(a, "missed_exit_end_lane_id")), false, type);
  }
});

test("v04 the diamond with a continuation loads on C++ and an exiting car that cannot transfer gives a counted missed_exit", { skip: !cli }, async () => {
  const run = await runInterchange({ type: "diamond", seed: 1, missed_exit: true, duration_ticks: 3000 });
  assert.equal(run.exit_code, 0, run.stderr);
  const missed = run.events.filter(e => e.type === "missed_exit");
  assert.ok(missed.length > 0, "the busy hold points end some exits as missed");
  for (const e of missed) assert.equal(e.continuation_lane_id, run.arrivals.find(a => a.id === e.agent_id).start_lane_id);
});

test("v04 missed_exit \"all\" keeps the continuation on exit-then-merge routes too", () => {
  const { scenario } = buildInterchangeScenario({ type: "diamond", seed: 1, missed_exit: "all" });
  const lanes = new Map(scenario.map.lanes.map(lane => [lane.id, lane]));
  const both = scenario.arrivals.filter(a => lanes.get(a.start_lane_id).element_role === "through" && lanes.get(a.end_lane_id).element_role === "through"
    && a.start_lane_id !== a.end_lane_id);
  assert.ok(both.length > 10);
  for (const a of both) assert.equal(a.missed_exit_end_lane_id, a.start_lane_id, a.id);
});
