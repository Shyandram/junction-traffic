import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

test("the 20-minute paired run conserves demand, recovers, and reproduces its traces", async () => {
  const { runCapacityExperiment } = await import("./capacity-experiment.mjs").catch(error => {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
    assert.fail("The capacity report is not implemented");
  });
  const report = runCapacityExperiment({ seed: 42 });
  assert.deepEqual(report, runCapacityExperiment({ seed: 42 }));
  const [single, double] = report.runs;
  assert.match(report.demand_sha256, /^[0-9a-f]{64}$/);
  for (const run of [single, double]) {
    assert.equal(run.ticks, 12_000);
    assert.equal(run.duration_s, 1_200);
    assert.equal(run.end_reason, "duration_reached");
    assert.equal(run.by_type.motorcycle.requested, 32);
    assert.equal(run.by_type.motorcycle.completed, 32);
    assert.equal(run.box.entered, 32);
    assert.equal(run.box.released, 32);
    assert.equal(run.box.cleared, 32);
    for (const flow of Object.values(run.by_type)) {
      assert.equal(flow.requested, flow.admitted + flow.pending);
      assert.equal(flow.admitted, flow.completed + flow.active);
      assert(flow.waiting_agent_s > 0);
      assert(flow.peak_waiting >= 1);
    }
    assert.equal(run.unfinished.length, run.by_type.car.active + run.by_type.car.pending);
    assert(run.unfinished.some(agent => agent.id === "car-39-1" && agent.status === "active" &&
      agent.end_reason === "duration_reached" && agent.wait_reason === "entry_signal"));
    assert.equal(run.recovery.length, 4);
    assert(run.recovery.every(window => window.clear_tick !== null));
  }
  assert.equal(single.box.peak_occupancy, 1);
  assert.equal(double.box.peak_occupancy, 2);
  assert(single.box.capacity_wait_agent_s > double.box.capacity_wait_agent_s);
  assert(single.box.mean_request_to_entry_s > double.box.mean_request_to_entry_s);
  assert.notEqual(single.trace_sha256, double.trace_sha256);
  assert.notEqual(report.demand_sha256, runCapacityExperiment({ seed: 43 }).demand_sha256);
});

test("the capacity command emits a JSON report, rejects invalid capacity and drives the existing viewer", () => {
  const cli = "research/capacity-cli.mjs";
  const report = spawnSync(process.execPath, [cli, "--seed", "42"], { encoding: "utf8" });
  assert.equal(report.status, 0, report.stderr);
  assert.equal(JSON.parse(report.stdout).runs[1].capacity, 2);

  const invalid = spawnSync(process.execPath, [cli, "--stream", "3"], { encoding: "utf8" });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /capacity/);
  assert.equal(invalid.stdout, "");

  const stream = spawnSync(process.execPath, [cli, "--stream", "2", "--seed", "42"], {
    encoding: "utf8", maxBuffer: 32_000_000,
  });
  assert.equal(stream.status, 0, stream.stderr);
  const lines = stream.stdout.trimEnd().split("\n");
  const header = JSON.parse(lines[0]);
  assert.equal(header.protocol_version, 1);
  assert.deepEqual(header.manifest.closed_loop, { experiment: "hook-box-capacity", capacity: 2, seed: 42 });
  assert.equal(lines.length, 12_002);
  assert.equal(JSON.parse(lines.at(-1)).done, true);

  const twoPlaceFrame = JSON.parse(lines[401]);
  assert.equal(twoPlaceFrame.observation.agents.filter(agent => agent.behavior === "box_waiting").length, 2);
  const view = spawnSync(process.execPath, ["research/view-replay.mjs", "--tick", "400"], {
    input: stream.stdout, encoding: "utf8",
  });
  assert.equal(view.status, 0, view.stderr);
  assert.match(view.stdout, /Tick 400 .*40\.0 s/);
  assert.match(view.stdout, /M scooter-0-1/);
  assert.match(view.stdout, /M scooter-1-0/);
});
