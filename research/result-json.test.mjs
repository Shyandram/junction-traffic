import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Test-only import across the layer boundary (research code itself never imports studio/): the record the core writes
// must pass the Studio validator, and the two schema strings must not drift apart.
import { RESULT_SCHEMA as STUDIO_SCHEMA, validateResult } from "../studio/lab/result.mjs";
import {
  DIMENSIONLESS, KNOWN_UNITS, RESULT_SCHEMA, reportMetrics, resultJsonOption, resultRecord, streamCollector, unitFor, writeResultJson,
} from "./result-json.mjs";

const tempDir = t => {
  const dir = mkdtempSync(join(tmpdir(), "result-json-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("the schema string matches Studio's", () => {
  assert.equal(RESULT_SCHEMA, STUDIO_SCHEMA);
  assert.equal(DIMENSIONLESS, "1");
  assert.deepEqual(resultJsonOption, { "result-json": { type: "string" } });
});

test("units come from declared keys, then the unit suffix, nearest key first; otherwise null", () => {
  assert.equal(unitFor(["exit_s"]), "s");
  assert.equal(unitFor(["min_gap_m"]), "m");
  assert.equal(unitFor(["peak_speed_mps"]), "m/s");
  assert.equal(unitFor(["peak_decel_mps2"]), "m/s^2");
  assert.equal(unitFor(["speed_kmh"]), "km/h");
  assert.equal(unitFor(["step_ns"]), "ns");
  assert.equal(unitFor(["wait_ticks"]), "tick");
  // A map keyed by agent id inherits the unit of the key that names it.
  assert.equal(unitFor(["exit_ticks", "bike"]), "tick");
  // Identity and index segments are labels, not keys.
  assert.equal(unitFor(["runs", "capacity=1", "delay_s"]), "s");
  assert.equal(unitFor(["arrivals[3]", "tick"]), "tick");
  // Declared keys beat the suffix rule; the nearest declaration wins.
  assert.equal(unitFor(["completed"], { completed: "count" }), "count");
  assert.equal(unitFor(["gap_m", "count"]), "count");
  assert.equal(unitFor(["things", "unknown_value"]), null);
  // "_s" only as a unit suffix: a plural name is not seconds.
  assert.equal(unitFor(["axles"]), null);
  // Compound units are read whole, never by their last token.
  assert.equal(unitFor(["normal_impulse_ns"]), "N*s");
  assert.equal(unitFor(["impulse_magnitude_ns"]), "N*s");
  assert.equal(unitFor(["onset_ns"]), "ns");
  assert.equal(unitFor(["yaw_rate_rad_s"]), "rad/s");
  assert.equal(unitFor(["momentum_kg_mps"]), "kg*m/s");
  assert.equal(unitFor(["angular_momentum_kg_m2_s"]), "kg*m^2/s");
  assert.equal(unitFor(["fog_extinction_per_m"]), "1/m");
  assert.equal(unitFor(["rain_mm_h"]), "mm/h");
  assert.equal(unitFor(["excess_queue_vehicle_seconds"]), "veh*s");
  assert.equal(unitFor(["vehicle_ticks"]), "veh*tick");
  assert.equal(unitFor(["spillback_share_of_usable_ticks"]), "1");
  assert.equal(unitFor(["paired_minutes"]), "min");
  // Shared vocabulary: exit maps hold ticks, lifecycle tallies and plural nouns are counts, the latter only as the leaf.
  assert.equal(unitFor(["exits", "follower"]), "tick");
  assert.equal(unitFor(["ground_exits", "car-1"]), "tick");
  assert.equal(unitFor(["completed"]), "count");
  assert.equal(unitFor(["pedestrians_requested"]), "count");
  // Name-based tallies hold for a single number only: a map or list under such a name may hold ticks
  // (narrow-road `completed[id] = tick`, recovery-worker `attempts.push(tick)`, landslide `[tick, label]` events).
  assert.equal(unitFor(["completed", "far"]), null);
  assert.equal(unitFor(["completed", "far"], { completed: "tick" }), "tick");
  assert.equal(unitFor(["attempts[2]"]), null);
  assert.equal(unitFor(["incident_events[0][0]"]), null);
  assert.equal(unitFor(["tunnel_entries", "detour"]), null);
  assert.equal(unitFor(["overlap_frames"]), "count");
  assert.equal(unitFor(["lidar", "samples"]), "count");
  assert.equal(unitFor(["vehicles", "id=v0", "seam"]), null);
  assert.equal(unitFor(["frames_checked"]), "count");
  assert.equal(unitFor(["seam_headway_s", "n"]), "count");
  assert.equal(unitFor(["seam_headway_s", "p90"]), "s");
  assert.equal(unitFor(["curve[3]", "cumulative", "car"]), "count");
  // A list of records names the list; its members' fields keep their own units.
  assert.equal(unitFor(["downstream_minutes[3]", "field", "volume"]), null);
  assert.equal(unitFor(["exit_ticks[2]"]), "tick");
  assert.equal(unitFor(["stops_s", "id=a", "value"]), null);
  // Statistic suffixes are not units, and a histogram's bin counts are counts whatever the histogram measures.
  assert.equal(unitFor(["speed_min"]), null);
  // Review fixes: an exclusive end tick is a tick; a key that is a bare multi-letter unit name takes that unit (single
  // letters stay ambiguous: a lane coordinate `s` is metres, not seconds); step counts are ticks.
  assert.equal(unitFor(["ramp_queue", "connected_queue", "end_tick_exclusive"]), "tick");
  assert.equal(unitFor(["acceleration", "mps2"]), "m/s^2");
  assert.equal(unitFor(["position", "s"]), null);
  // ...but only after the parents, and never for an agent-id-shaped key: `exits.m3` is agent m3's exit tick.
  assert.equal(unitFor(["exits", "m3"]), "tick");
  assert.equal(unitFor(["by_agent", "m2"]), null);
  assert.equal(unitFor(["paced_steps"]), "tick");
  assert.equal(unitFor(["gap_m", "counts[2]"]), "count");
  assert.equal(unitFor(["gap_m", "upper_bounds[2]"]), "m");
});

test("reportMetrics flattens like Studio's adapter and drops inputs and non-numbers", () => {
  const report = {
    seed: 42, label: "x", ok: true, missing: null, bad: Number.NaN,
    runs: [{ capacity: 1, completed: 7, delay_s: 2.5 }, { capacity: 2, completed: 9, delay_s: 1.5 }],
    trace: [{ tick: 4 }, { tick: 9 }],
  };
  const metrics = reportMetrics(report, { units: { completed: "count" }, exclude: ["seed"] });
  assert.deepEqual(metrics, [
    { name: "ok", value: 1, unit: DIMENSIONLESS, source: "result-json" },
    { name: "runs.capacity=1.completed", value: 7, unit: "count", source: "result-json" },
    { name: "runs.capacity=1.delay_s", value: 2.5, unit: "s", source: "result-json" },
    { name: "runs.capacity=2.completed", value: 9, unit: "count", source: "result-json" },
    { name: "runs.capacity=2.delay_s", value: 1.5, unit: "s", source: "result-json" },
    { name: "trace[0].tick", value: 4, unit: "tick", source: "result-json" },
    { name: "trace[1].tick", value: 9, unit: "tick", source: "result-json" },
  ]);
  // A prefix keeps several reports apart in one record.
  assert.equal(reportMetrics({ n_count: 1 }, { prefix: "a" })[0].name, "a.n_count");
});

test("resultRecord passes Studio's validator", () => {
  const record = resultRecord({ script: "research/x.mjs", parameters: { case: "a", export: "/tmp/e", "result-json": "/tmp/r" },
    metrics: reportMetrics({ delay_s: 3 }), startedAt: Date.parse("2026-11-24T00:00:00Z"), endedAt: Date.parse("2026-11-24T00:00:02Z") });
  assert.deepEqual(validateResult(record), []);
  assert.equal(record.schema, RESULT_SCHEMA);
  assert.deepEqual(record.target, { kind: "core", entry: "research/x.mjs" });
  // Output paths are not parameters.
  assert.deepEqual(record.parameters, { case: "a" });
  assert.equal(record.wall_s, 2);
  assert.equal(record.status, "done");
});

test("writeResultJson writes atomically, only when asked, and computes the report lazily", async t => {
  const dir = tempDir(t);
  let called = 0;
  await writeResultJson(undefined, { script: "research/x.mjs", report: () => { called++; return {}; } });
  assert.equal(called, 0);
  const path = join(dir, "sub", "result.json");
  await writeResultJson(path, { script: "research/x.mjs", parameters: {}, report: () => ({ delay_s: 1, n_count: 2 }) });
  const record = JSON.parse(readFileSync(path, "utf8"));
  assert.deepEqual(validateResult(record), []);
  assert.deepEqual(record.metrics.map(m => [m.name, m.unit]), [["delay_s", "s"], ["n_count", "count"]]);
  assert.equal(existsSync(`${path}.tmp`), false);
  // Several reports (one per exported part) are named apart by their prefix.
  const many = join(dir, "many.json");
  await writeResultJson(many, { script: "research/x.mjs", reports: () => ({ a: { delay_s: 1 }, b: { delay_s: 2 } }) });
  assert.deepEqual(JSON.parse(readFileSync(many, "utf8")).metrics.map(m => m.name), ["a.delay_s", "b.delay_s"]);
});

test("streamCollector measures a streamed run from its frames, in seconds and counts", () => {
  const collector = streamCollector();
  const frame = (tick, agents, events = []) => ({ type: "frame", observation: { tick, time_ns: tick * 100_000_000, agents }, events });
  collector.onFrame({ type: "scene" });
  collector.onFrame(frame(0, [{ id: "a", type: "car" }]));
  collector.onFrame(frame(10, [{ id: "a", type: "car" }, { id: "b", type: "bicycle" }]));
  collector.onFrame(frame(30, [{ id: "b", type: "bicycle" }], [{ type: "despawn", reason: "route_completed", agent_id: "a" }]));
  const metrics = reportMetrics(collector.report());
  const byName = Object.fromEntries(metrics.map(m => [m.name, [m.value, m.unit]]));
  assert.deepEqual(byName, {
    frames_count: [3, "count"], final_tick: [30, "tick"], simulated_s: [3, "s"], agents_seen_count: [2, "count"],
    "agents_seen_by_type_count.bicycle": [1, "count"], "agents_seen_by_type_count.car": [1, "count"], agents_at_end_count: [1, "count"],
    "despawns_by_reason.route_completed.count": [1, "count"], "despawns_by_reason.route_completed.first_exit_s": [3, "s"],
    "despawns_by_reason.route_completed.last_exit_s": [3, "s"], "despawns_by_reason.route_completed.mean_exit_s": [3, "s"],
    "despawns_by_reason.route_completed.travel_time_mean_s": [3, "s"], "despawns_by_reason.route_completed.travel_time_max_s": [3, "s"],
    "events_count.despawn": [1, "count"],
  });
});

test("a script names itself by its project path", async t => {
  const path = join(tempDir(t), "r.json");
  await writeResultJson(path, { script: new URL("./capacity-cli.mjs", import.meta.url).href, report: () => ({ a_s: 1 }) });
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).target, { kind: "core", entry: "research/capacity-cli.mjs" });
});

test("a script run from the command line never prints the record to stdout", t => {
  const dir = tempDir(t);
  const script = join(dir, "cli.mjs");
  const out = join(dir, "r.json");
  writeFileSync(script, `import { writeResultJson } from ${JSON.stringify(new URL("./result-json.mjs", import.meta.url).href)};
await writeResultJson(process.argv[2], { script: "research/cli.mjs", report: () => ({ delay_s: 4 }) });
`);
  const stdout = execFileSync(process.execPath, [script, out], { encoding: "utf8" });
  assert.equal(stdout, "");
  assert.equal(JSON.parse(readFileSync(out, "utf8")).metrics[0].value, 4);
});

test("units come from a closed, documented list", () => {
  // studio/README.md「核心結果檔與單位」lists the same units; the coverage test rejects any other unit string.
  assert.deepEqual([...KNOWN_UNITS].sort(), [
    "%", "1", "1/m", "GHz", "Hz", "J", "MJ", "MW", "N", "N*s", "Pa", "W", "agent*s", "agent*tick", "cm^3", "count", "dB", "deg",
    "kJ", "kN", "kPa", "kW", "kg", "kg*m/s", "kg*m^2/s", "km", "km/h", "m", "m/s", "m/s^2", "m^2", "m^3", "min", "mm", "mm/h",
    "ms", "ns", "rad", "rad/s", "s", "tick", "veh*s", "veh*tick",
  ].sort());
});

test("writeResultJson refuses a report with no metrics", async t => {
  const path = join(tempDir(t), "empty.json");
  await assert.rejects(writeResultJson(path, { script: "research/x.mjs", report: () => ({ label: "x" }) }), /no metrics/);
  assert.equal(existsSync(path), false);
});

test("streamCollector counts every despawn reason as an exit, with exit times and travel times per reason", () => {
  const collector = streamCollector();
  const frame = (tick, agents, events = []) => ({ type: "frame", observation: { tick, time_ns: tick * 100_000_000, agents }, events });
  collector.onFrame(frame(0, [{ id: "a", type: "car" }, { id: "b", type: "car" }]));
  collector.onFrame(frame(20, [{ id: "b", type: "car" }], [{ type: "despawn", reason: "boundary_transfer", agent_id: "a" }]));
  collector.onFrame(frame(50, [], [{ type: "despawn", reason: "boundary_transfer", agent_id: "b" }]));
  const byName = Object.fromEntries(reportMetrics(collector.report()).map(m => [m.name, [m.value, m.unit]]));
  assert.deepEqual(byName["despawns_by_reason.boundary_transfer.count"], [2, "count"]);
  assert.deepEqual(byName["despawns_by_reason.boundary_transfer.first_exit_s"], [2, "s"]);
  assert.deepEqual(byName["despawns_by_reason.boundary_transfer.last_exit_s"], [5, "s"]);
  assert.deepEqual(byName["despawns_by_reason.boundary_transfer.mean_exit_s"], [3.5, "s"]);
  assert.deepEqual(byName["despawns_by_reason.boundary_transfer.travel_time_mean_s"], [3.5, "s"]);
  assert.deepEqual(byName["despawns_by_reason.boundary_transfer.travel_time_max_s"], [5, "s"]);
});
