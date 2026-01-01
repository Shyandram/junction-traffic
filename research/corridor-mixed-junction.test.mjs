import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { resolveBehaviourLegacy } from "../physics/behaviour-legacy.js";
import { createMixedJunctionScenario, runMixedJunctionExperiment } from "./corridor-mixed-junction.mjs";
import { expandSignalDeltas } from "./signal-delta-frames.mjs";

const cases = ["open-centered", "open-filtering", "queued-centered", "queued-filtering"];
const cli = "research/corridor-mixed-junction.mjs";

test("the junction matrix fixes individual arrivals and the upstream signal", () => {
  const scenarios = cases.map(createMixedJunctionScenario);
  const [reference] = scenarios;
  for (const scenario of scenarios) {
    assert.equal(scenario.arrivals.length, 49);
    assert.deepEqual(scenario.arrivals, reference.arrivals);
    const upstream = scenario.signalIntervals.filter(row => row.signal_group_id === "approach-signal");
    assert.deepEqual(upstream, reference.signalIntervals.filter(row => row.signal_group_id === "approach-signal"));
  }
  const queues = scenarios.map(row => row.signalIntervals.find(signal => signal.signal_group_id === "receiving-signal").state);
  assert.deepEqual(queues, ["green", "green", "red", "red"]);
  assert.deepEqual(scenarios.map(row => Boolean(row.map.lanes.find(lane => lane.id === "approach").filtering)),
    [false, true, false, true]);
});

let report;
const comparison = () => report ??= runMixedJunctionExperiment();

test("the short receiving lane physically blocks through entry under a green and eventually drains", () => {
  const { runs } = comparison();
  for (const filter of ["centered", "filtering"]) {
    const open = runs[`open-${filter}`];
    const queued = runs[`queued-${filter}`];
    assert(open.downstream_wait.vehicle_ticks < queued.downstream_wait.vehicle_ticks);
    assert(queued.downstream_wait.first_decision_tick < 380);
    assert(queued.downstream_wait.vehicle_ids.some(id => id.startsWith("wave-")));
    assert(queued.green_cycles[0].stopped_on_receiving_lane_ids.includes("receiving-seed"));
    assert(!open.green_cycles[0].stopped_on_receiving_lane_ids.includes("receiving-seed"));
    const firstGreenThrough = run => run.crossings.filter(row => row.movement_id === "through" &&
      220 <= row.decision_tick && row.decision_tick < 360).length;
    assert(firstGreenThrough(open) > 0);
    assert.equal(firstGreenThrough(queued), 0);
    assert.equal(queued.flow.completed, 49);
    assert(queued.flow.demand_drained_tick <= comparison().duration_ticks);
  }
});

test("under the same queue treatment, opt-in filtering permits side-by-side travel and completed car passes", () => {
  for (const condition of ["open", "queued"]) {
    const centered = comparison().runs[`${condition}-centered`];
    const filtering = comparison().runs[`${condition}-filtering`];
    assert.equal(centered.filtering.parallel_frames, 0);
    assert.equal(centered.filtering.policy_passes.length, 0);
    assert(filtering.filtering.parallel_frames > 0);
    assert(filtering.filtering.policy_passes.length > 0);
    assert(filtering.filtering.observed_passes > 0);
    assert(filtering.filtering.parallel_min_clearance_m > 0);
    assert(filtering.filtering.parallel_min_clearance_m < 0.5);
  }
});

test("the event ledger accounts for every car and bike and attributes green discharge by turn", () => {
  for (const run of Object.values(comparison().runs)) {
    assert.deepEqual(run.flow.violations, []);
    assert.equal(run.flow.requested, 49);
    assert.equal(run.flow.admitted, 49);
    assert.equal(run.flow.completed, 49);
    assert.equal(run.flow.pending_end, 0);
    assert.equal(run.flow.active_end, 0);
    assert(run.flow.pending_peak > 0);
    assert(run.flow.pending_vehicle_ticks > 0);
    assert.equal(new Set(run.trips.map(row => row.id)).size, 49);
    for (const trip of run.trips) {
      assert.equal(trip.requested_tick, trip.tick);
      assert(trip.admitted_tick >= trip.tick);
      assert(trip.completed_tick > trip.admitted_tick);
    }
    for (const movement of ["through", "right"]) {
      const crossings = run.crossings.filter(row => row.movement_id === movement);
      assert(crossings.some(row => row.type === "car"));
      assert(crossings.some(row => row.type === "motorcycle"));
      assert(crossings.every(row => row.tick === row.decision_tick + 1 && row.state === "green"));
      const windows = run.discharge_by_movement[movement].windows;
      assert.equal(windows.reduce((sum, row) => sum + row.observed_count.total, 0), crossings.length);
      assert.equal(windows[0].green_start_ns, 22_000_000_000);
    }
    const upstream = run.crossings.filter(row => row.movement_id === "through" || row.movement_id === "right");
    assert.equal(upstream.length, 48);
    assert.equal(new Set(upstream.map(row => row.agent_id)).size, 48);
    assert(run.green_cycles.some(row => row.stopped_on_approach_ids.length > 0));
    assert(run.green_cycles.every(row => row.stopped_on_approach_ids.length >= row.stopped_cohort_crossed_ids.length));
    assert(run.green_cycles.at(-1).stopped_cohort_cleared_tick > run.green_cycles.at(-1).green_start_tick);
    assert.equal(run.footprint_audit.overlapping_frames, 0);
    assert(run.footprint_audit.swept_actors.intervals_with_selected_actor > 0);
    assert.equal(run.footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(run.footprint_audit.swept_actors.inconclusive_intervals, 0);
  }
});

test("the comparison CLI emits the same report as the callable experiment", () => {
  const result = spawnSync(process.execPath, [cli], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), comparison());
});

test("the mixed junction drains identical vehicle and pedestrian demand after downstream spillback", t => {
  const { runs } = runMixedJunctionExperiment({ pedestrians: true });
  const open = runs["open-filtering"], queued = runs["queued-filtering"];
  for (const [name, run] of Object.entries(runs)) {
    assert.deepEqual(run.flow.violations, []);
    assert.equal(run.flow.completed, 49);
    assert.deepEqual([run.flow.pending_end, run.flow.active_end], [0, 0]);
    const walking = run.pedestrian_flow;
    assert.deepEqual([walking.requested, walking.admitted, walking.completed], [4, 4, 4], JSON.stringify(walking.trips));
    assert.deepEqual([walking.pending_end, walking.active_end, walking.conflicting_occupancy_frames], [0, 0, 0]);
    assert.deepEqual(walking.violations, []);
    assert(walking.vehicle_hold_ticks > 0);
    assert.equal(run.footprint_audit.overlapping_frames, 0);
    assert.equal(run.footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(run.footprint_audit.swept_actors.inconclusive_intervals, 0);
    t.diagnostic(JSON.stringify({ case: name, vehicles: run.flow.completed, pedestrians: walking.completed,
      vehicle_hold_ticks: walking.vehicle_hold_ticks, downstream_wait_ticks: run.downstream_wait.vehicle_ticks,
      drained_tick: run.flow.demand_drained_tick, trace_sha256: run.trace_sha256 }));
  }
  const firstGreenThrough = run => run.crossings.filter(row => row.movement_id === "through" && row.decision_tick < 360).length;
  assert(firstGreenThrough(open) > 0);
  assert.equal(firstGreenThrough(queued), 0);
  assert(queued.downstream_wait.vehicle_ticks > open.downstream_wait.vehicle_ticks);
  assert(queued.flow.demand_drained_tick > open.flow.demand_drained_tick);
});

test("the exported mixed scene reproduces the audited trace through the standard corridor CLI", async t => {
  const directory = await mkdtemp(fileURLToPath(new URL("../.junction-mixed-", import.meta.url)));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const output = join(directory, "queued-filtering");
  // The CLI replays a written package, a record writer that never reads the test-only switch. The in-process run follows the switch,
  // so the export carries the flag the switch resolves to: both sides then run the same behaviour in every mode (G27 1b Task 5, T1).
  const flag = resolveBehaviourLegacy(undefined) ? "pre-g27" : "off";
  const exported = spawnSync(process.execPath, [cli, "--export", output, "--case", "queued-filtering", "--behaviour-legacy", flag], { encoding: "utf8" });
  assert.equal(exported.status, 0, exported.stderr);
  const replayed = spawnSync(process.execPath, ["research/corridor-cli.mjs", exported.stdout.trim()],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  assert.equal(replayed.status, 0, replayed.stderr || replayed.error?.message);
  // The CLI stream carries protocol-1 signals_delta frames; expand them to the full per-frame signals the in-process trace hashes.
  const [scene, reset, ...frames] = expandSignalDeltas(replayed.stdout.trimEnd().split("\n").map(line => JSON.parse(line)));
  assert.equal(scene.type, "scene");
  assert.equal(reset.observation.tick, 0);
  assert.equal(frames.length, comparison().duration_ticks);
  const digest = createHash("sha256");
  for (const record of frames) {
    const { type, ...frame } = record;
    assert.equal(type, "frame");
    digest.update(JSON.stringify(frame) + "\n");
  }
  assert.equal(digest.digest("hex"), comparison().runs["queued-filtering"].trace_sha256);
});
