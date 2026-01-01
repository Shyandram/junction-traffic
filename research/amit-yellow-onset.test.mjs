import assert from "node:assert/strict";
import test from "node:test";

import { createAmitYellowOnsetObserver } from "./amit-yellow-onset.mjs";

test("yellow and early red stop crossings retain the onset decision and missing observations", () => {
  const phases = [{ tick: 0, until_tick: 5, state: "green" }, { tick: 5, until_tick: 6, state: "yellow" },
    { tick: 6, until_tick: 7, state: "yellow" }, { tick: 7, until_tick: 15, state: "red" },
    { tick: 15, until_tick: 20, state: "green" }, { tick: 20, until_tick: 24, state: "red" }];
  const stop = { id: "stop", line_m: [[0, -5, 0], [0, 5, 0]], direction_xy: [1, 0] };
  const observer = createAmitYellowOnsetObserver({ stop, signal_group_id: "a" }, phases, 1e9,
    { reaction_s: 1, comfortable_deceleration_mps2: 3, max_red_carry_s: 1 }, { front: agent => agent.position_m.slice(0, 2) });
  const actor = (id, distance, speed) => ({ id, valid: true, type: "motorcycle", position_m: [-distance, 0, 0], velocity_mps: [speed, 0, 0] });
  observer.observe({ tick: 5, signals: { a: { state: "yellow" } }, agents: [actor("proceed", 8, 5), actor("stop", 20, 5),
    actor("too-late", 48, 15), actor("yellow", 4, 5)] });
  observer.observe({ tick: 6, signals: { a: { state: "yellow" } }, agents: [actor("missing", 4, 5)] });
  const crossing = (agent_id, time, signal_state = "red") => ({ agent_id, line_id: "stop", type: "motorcycle", time_ns: time * 1e9, signal_state });
  const report = observer.result([crossing("yellow", 6.5, "yellow"), crossing("proceed", 7.5), crossing("stop", 8),
    crossing("missing", 8.5), crossing("too-late", 9), crossing("late-red", 12), crossing("no-yellow", 21)]);
  assert.equal(report.by_type.motorcycle.early_red.total, 5);
  assert.deepEqual(report.by_type.motorcycle.early_red.by_status,
    { kinematic_candidate: 1, able_to_stop: 1, missing_onset_sample: 1, outside_time_budget: 1, no_preceding_yellow: 1 });
  assert.equal(report.by_type.motorcycle.yellow.by_status.kinematic_candidate, 1);
  assert.equal(report.events.find(event => event.agent_id === "proceed").red_elapsed_s, 0.5);
  assert.equal(report.events.find(event => event.agent_id === "proceed").yellow_duration_s, 2);
  assert.equal(report.events.find(event => event.agent_id === "proceed").coast_to_line_s, 1.6);
  assert.equal(report.events.some(event => event.agent_id === "late-red"), false);
});

test("pairs field-candidate yellow passages with requests, actual admission and simulated pose", () => {
  const phases = [{ tick: 0, until_tick: 5, state: "green" }, { tick: 5, until_tick: 8, state: "yellow" },
    { tick: 8, until_tick: 20, state: "red" }];
  const stop = { id: "stop", line_m: [[0, -5, 0], [0, 5, 0]], direction_xy: [1, 0] };
  const audit = createAmitYellowOnsetObserver({ stop, signal_group_id: "a" }, phases, 1e9,
    { reaction_s: 1, comfortable_deceleration_mps2: 3, max_red_carry_s: 1 }, { front: actor => actor.position_m.slice(0, 2) });
  const actor = (id, distance) => ({ id, valid: true, type: "motorcycle", position_m: [-distance, 0, 0], velocity_mps: [5, 0, 0] });
  audit.observe({ tick: 5, signals: { a: { state: "yellow" } }, agents: [actor("can-stop", 20), actor("candidate", 8), actor("on-line", 0)] });
  const ids = ["passed", "later", "queued", "can-stop", "candidate", "on-line", "unknown"];
  const field = ids.map(agent_id => ({ agent_id, type: "motorcycle", outcome: "yellow", status: "kinematic_candidate", yellow_tick: 5,
    crossing_time_ns: 6.7e9, distance_m: 6, speed_mps: 6 }));
  const stops = [{ agent_id: "passed", line_id: "stop", time_ns: 4.8e9, signal_state: "green" },
    { agent_id: "candidate", line_id: "stop", time_ns: 7e9, signal_state: "yellow" },
    { agent_id: "on-line", line_id: "stop", time_ns: 5e9, signal_state: "yellow" }];
  const arrivals = ids.map(id => ({ id, tick: id === "later" ? 6 : 4 }));
  const spawn = new Map([["passed", 4], ["queued", 7], ["can-stop", 4], ["candidate", 4], ["on-line", 4], ["unknown", 4]]);
  const report = audit.pairFieldCandidates(field, stops, arrivals, spawn);
  assert.deepEqual(report.by_type.motorcycle, { total: 7, same_yellow_passages: 2, by_status: { already_passed: 1, request_after_onset: 1,
    waiting_for_admission: 1, able_to_stop: 1, kinematic_candidate: 2, missing_onset_sample: 1 } });
  const candidate = report.pairs.find(row => row.agent_id === "candidate");
  assert.equal(candidate.simulated.distance_m, 8);
  assert.equal(candidate.simulated.crossing.signal_state, "yellow");
  assert.equal(candidate.distance_error_m, 2);
  assert.equal(candidate.speed_error_mps, -1);
});
