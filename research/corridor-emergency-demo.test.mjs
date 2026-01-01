import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";

import { createEmergencyDemoReplay, measureEmergencyCondition, runEmergencyDemo } from "./corridor-emergency-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { expandSignalDeltas } from "./signal-delta-frames.mjs";

test("independently surveyed hairpin clears before the responder passes", t => {
  const name = "curve-line-surveyed-hairpin-blocked";
  const result = measureEmergencyCondition(name);
  assert(result.curved_lane_line.passed_in_bend);
  assert(result.curved_lane_line.waited_for_adjacent_obstacle_ticks > 0);
  assert(result.passed_leader_at_tick > result.obstruction_cleared_tick);
  assert.equal(result.curved_lane_line.final_actors_centered, true);
  assert.equal(result.peak_lateral_offset_m.deck, 0);
  assert.equal(result.footprint_audit.overlapping_frames, 0);
  assert.equal(result.footprint_audit.swept_actors.overlapping_intervals, 0);
  assert.equal(result.footprint_audit.swept_actors.inconclusive_intervals, 0);

  const { scenario } = createEmergencyDemoReplay(name);
  scenario.map.lanes.find(row => row.id === "adjacent").centerline_m[20][2] += 0.09;
  assert.throws(() => new CorridorWorld().reset(scenario), /discontinuous seam or differing road levels/);
  t.diagnostic(JSON.stringify({ clear_tick: result.obstruction_cleared_tick, passed_tick: result.passed_leader_at_tick,
    wait_ticks: result.curved_lane_line.waited_for_adjacent_obstacle_ticks }));
});

test("rescue passage in a gentle curve preserves swept clearance and reuses the matched demand", () => {
  const { cases } = runEmergencyDemo();
  assert.equal(cases["curve-ordinary"].demand_sha256, cases["curve-wide"].demand_sha256);
  assert.equal(cases["curve-narrow"].demand_sha256, cases["curve-wide"].demand_sha256);
  assert.equal(cases["curve-blocked"].demand_sha256, cases["curve-wide"].demand_sha256);
  assert.equal(cases["curve-ordinary"].passed_leader_at_tick, null);
  assert.equal(cases["curve-narrow"].passed_leader_at_tick, null);
  assert(cases["curve-wide"].passed_leader_at_tick > 0);
  assert(cases["curve-wide"].peak_lateral_offset_m.medic > 0);
  assert(cases["curve-blocked"].passed_leader_at_tick > cases["curve-blocked"].obstruction_cleared_tick);
  assert(cases["curve-blocked"].passed_leader_at_tick > cases["curve-wide"].passed_leader_at_tick);
  for (const condition of ["curve-ordinary", "curve-wide", "curve-narrow", "curve-blocked"]) {
    assert.equal(cases[condition].footprint_audit.overlapping_frames, 0);
    assert.equal(cases[condition].footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(cases[condition].footprint_audit.swept_actors.inconclusive_intervals, 0);
  }
});

test("a paired tighter bend gives the rescue seam back to ordinary traffic after a passing intervention", () => {
  const { cases } = runEmergencyDemo();
  const control = cases["curve-line-ordinary"], open = cases["curve-line-open"], blocked = cases["curve-line-blocked"];
  const late = cases["curve-line-late-clear"];
  assert.equal(open.demand_sha256, control.demand_sha256);
  assert.equal(blocked.demand_sha256, control.demand_sha256);
  assert.equal(late.demand_sha256, control.demand_sha256);
  assert.equal(control.passed_leader_at_tick, null);
  assert(open.passed_leader_at_tick && open.curved_lane_line.passed_in_bend);
  assert(open.peak_lateral_offset_m.medic > 1 && open.peak_lateral_offset_m.lead < 0 && open.peak_lateral_offset_m.neighbor > 0);
  assert(blocked.curved_lane_line.waited_for_adjacent_obstacle_ticks > 0);
  assert(blocked.passed_leader_at_tick > blocked.obstruction_cleared_tick);
  assert(late.curved_lane_line.waited_for_adjacent_obstacle_ticks > blocked.curved_lane_line.waited_for_adjacent_obstacle_ticks);
  assert.equal(control.curved_lane_line.last_pass_authorized_tick, null);
  const warningCleared = late.warning_events.find(event => event.type === "emergency_warning_cleared" && event.agent_id === "lead");
  assert(warningCleared);
  assert(late.curved_lane_line.last_pass_authorized_tick < warningCleared.tick);
  assert(late.curved_lane_line.last_pass_authorized_tick > late.obstruction_cleared_tick);
  assert(late.passed_leader_at_tick >= warningCleared.tick);
  assert.equal(late.curved_lane_line.passed_in_bend, false);
  for (const result of [control, open, blocked, late]) {
    assert.equal(result.curved_lane_line.final_actors_centered, true);
    assert.equal(result.peak_lateral_offset_m.deck, 0);
    assert.equal(result.footprint_audit.overlapping_frames, 0);
    assert.equal(result.footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(result.footprint_audit.swept_actors.inconclusive_intervals, 0);
  }
});

test("a graded compound bend leaves the adjacent rescue seam clear or waits for physical blockage", t => {
  const ordinary = measureEmergencyCondition("curve-line-compound-ordinary");
  const open = measureEmergencyCondition("curve-line-compound-open");
  const blocked = measureEmergencyCondition("curve-line-compound-blocked");
  assert.equal(ordinary.passed_leader_at_tick, null);
  assert(open.curved_lane_line.passed_in_bend);
  assert(open.peak_lateral_offset_m.medic > 1);
  assert(blocked.curved_lane_line.waited_for_adjacent_obstacle_ticks > 0);
  assert(blocked.passed_leader_at_tick > blocked.obstruction_cleared_tick);
  assert(blocked.passed_leader_at_tick > open.passed_leader_at_tick);
  for (const result of [ordinary, open, blocked]) {
    assert.equal(result.demand_sha256, open.demand_sha256);
    assert.equal(result.curved_lane_line.final_actors_centered, true);
    assert.equal(result.peak_lateral_offset_m.deck, 0);
    assert.equal(result.footprint_audit.overlapping_frames, 0);
    assert.equal(result.footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(result.footprint_audit.swept_actors.inconclusive_intervals, 0);
  }
  t.diagnostic(`graded curve open ${open.passed_leader_at_tick}, after obstruction ${blocked.passed_leader_at_tick}, ` +
    `wait ${blocked.curved_lane_line.waited_for_adjacent_obstacle_ticks} ticks`);
});

test("synthetic emergency comparisons attribute priority to a mission and preserve clearances", () => {
  const { cases } = runEmergencyDemo();
  assert.equal(cases.ordinary.passed_leader_at_tick, null);
  assert.equal(cases.ordinary.peak_lateral_offset_m.medic, 0);
  assert.equal(cases.ordinary.demand_sha256, cases.wide.demand_sha256);
  assert(cases.wide.passed_leader_at_tick > 0);
  assert.equal(cases.narrow.passed_leader_at_tick, null);
  assert(cases.narrow.peak_lateral_offset_m.lead < 0);
  assert.equal(cases.narrow.peak_lateral_offset_m.medic, 0);
  assert(cases["lane-line"].passed_leader_at_tick > 0);
  assert(cases["lane-line"].peak_lateral_offset_m.neighbor > 0);
  assert.equal(cases["lane-line"].peak_lateral_offset_m.deck, 0);
  assert(cases.blocked.passed_leader_at_tick > cases.blocked.obstruction_cleared_tick);
  assert(cases.blocked.passed_leader_at_tick > cases.wide.passed_leader_at_tick);
  const ordinaryRed = cases["red-ordinary"];
  const activeRed = cases["red-junction"];
  assert.equal(ordinaryRed.demand_sha256, activeRed.demand_sha256);
  assert.equal(ordinaryRed.signal_passes.some(event => event.agent_id === "medic"), false);
  const crossing = activeRed.signal_passes.find(event => event.agent_id === "crossing");
  const medic = activeRed.signal_passes.find(event => event.agent_id === "medic");
  assert(crossing && medic && crossing.tick < medic.tick);
  assert.equal(medic.entry_source, "emergency_priority");
  assert.equal(medic.signal_state, "red");
  const legacy = cases["signal-priority-legacy"];
  const priority = cases["signal-priority"];
  assert.equal(legacy.demand_sha256, priority.demand_sha256);
  assert.deepEqual(legacy.signal_priority_phases, []);
  assert.equal(legacy.signal_passes.find(event => event.agent_id === "medic").signal_state, "red");
  assert.equal(priority.signal_passes.find(event => event.agent_id === "medic").signal_state, "green");
  const phases = priority.signal_priority_phases;
  assert.deepEqual(phases.map(row => row.phase), ["yellow", "all_red", "granted", "release_yellow", "recovery_all_red", "inactive"]);
  assert(phases[2].tick > phases[1].tick + 3);
  assert.deepEqual(phases[2].command_overrides, { "west-light": "green", "south-light": "red", "walk-light": "red" });
  assert.deepEqual(phases.at(-1).command_overrides, {});
  const allWayOrdinary = cases["all-way-ordinary"];
  const allWayPriority = cases["all-way-priority"];
  assert.equal(allWayOrdinary.demand_sha256, allWayPriority.demand_sha256);
  assert.deepEqual(allWayOrdinary.stop_passes.map(row => row.agent_id), ["committed", "waiting", "medic"]);
  assert.deepEqual(allWayPriority.stop_passes.map(row => row.agent_id), ["committed", "medic", "waiting"]);
  assert.equal(allWayPriority.stop_passes[1].entry_source, "emergency_priority");
  assert.deepEqual(allWayPriority.signal_passes, []);
  for (const condition of Object.values(cases)) {
    assert.equal(condition.footprint_audit.overlapping_frames, 0);
    assert.equal(condition.footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(condition.footprint_audit.swept_actors.inconclusive_intervals, 0);
    assert.deepEqual(condition.signal_violations, []);
  }
});

test("portable lane-line, curve, signal-priority and all-way STOP demos replay identically via the normal corridor CLI", async t => {
  const workspace = process.cwd();
  const root = await mkdtemp(join(workspace, ".junction-emergency-demo-"));
  assert.equal(dirname(root), workspace);
  t.after(() => rm(root, { recursive: true, force: true }));
  function replayCondition(condition) {
    const demo = "research/corridor-emergency-demo.mjs";
    const generate = spawnSync(process.execPath, [demo, "--condition", condition, "--export", join(root, condition)], { encoding: "utf8" });
    assert.equal(generate.status, 0, generate.stderr);
    const { manifest, actions_log } = JSON.parse(generate.stdout);
    const replay = () => spawnSync(process.execPath, ["research/corridor-cli.mjs", manifest, "--actions", actions_log], { maxBuffer: 16 * 1024 * 1024 });
    const first = replay();
    const second = replay();
    assert.equal(first.status, 0, first.stderr?.toString());
    assert.equal(second.status, 0, second.stderr?.toString());
    assert.deepEqual(first.stdout, second.stdout);
    const frames = expandSignalDeltas(first.stdout.toString().trim().split("\n").map(line => JSON.parse(line)));
    assert(frames.some(record => record.observation?.emergency_signals?.some(row => row.active)));
    assert.equal(frames.at(-1).done, true);
    return frames;
  }
  const laneLine = replayCondition("lane-line");
  assert(laneLine.some(record => record.applied_actions?.medic?.emergency_passage?.action === "pass_lane_line"));
  const pairedCurve = replayCondition("curve-line-late-clear");
  assert(pairedCurve.some(record => record.observation?.agents?.some(row => row.id === "medic" && row.wait_reason === "emergency_passage_clearance")));
  assert(pairedCurve.at(-1).observation.agents.every(row => (row.lateral_offset_m ?? 0) === 0));
  const curve = replayCondition("curve-wide");
  assert(curve.some(record => record.applied_actions?.medic?.emergency_passage?.action === "pass_same_lane"));
  const afterMission = curve.find(record => record.observation?.tick === 240);
  assert(afterMission.observation.agents.some(row => row.id === "medic"));
  assert(afterMission.observation.agents.every(row => (row.lateral_offset_m ?? 0) === 0));
  const signalPriority = replayCondition("signal-priority");
  const grant = signalPriority.find(record => record.observation?.emergency_signal_priority?.some(row => row.phase === "granted"));
  assert.equal(grant?.observation.signals["west-light"].state, "green");
  assert.equal(grant?.observation.signals["south-light"].state, "red");
  const allWay = replayCondition("all-way-priority");
  const allWayPasses = allWay.flatMap(record => record.events ?? []).filter(row => row.type === "stop_sign_pass");
  assert.deepEqual(allWayPasses.map(row => row.agent_id), ["committed", "medic", "waiting"]);
  assert.equal(allWayPasses[1].entry_source, "emergency_priority");
  assert(allWay.every(record => Object.keys(record.observation?.signals ?? {}).length === 0));
});
