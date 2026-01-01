// v0.4 T12 Step 1: the SUMO comparison report carries no pass, verdict or tolerance field anywhere.
// The first test needs no binary: it builds the report table from synthetic per-seed summaries. The second runs the real F0 case with one
// seed when SUMO and the C++ CLI are both present (it skips otherwise).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";

import { REPORT_TYPES, SEMANTIC_DIFFERENCES, assembleReport, forbiddenKeys, sumoReport } from "./sumo-report.mjs";

const lane = (lane_id, flow, speed) => ({ key: `${lane_id}|0`, lane_id, section: 0, count: flow / 6, flow_veh_h: flow, mean_speed_mps: speed });
const seedSummary = (side, seed, shift) => ({
  side, seed, window_s: 600, admitted: 100, inserted: 100, active_at_end: 3,
  mean_speed_mps_samples: 20 + shift, mean_speed_mps_stations: 22 + shift, through_mean_speed_mps_stations: 24 + shift,
  lanes: [lane("through-0", 1200, 25 + shift), lane("through-1", 600, 23 + shift)],
  merge_fractions: [0.2 + shift / 100, 0.4], zones: { "req-x1-0": { n: 2, reference_s_m: [1300, 1320] } },
  events: {}, engine_counts: {}
});

test("v04 the report has no pass or verdict field", () => {
  const report = assembleReport({
    type: "f0", seeds: [1, 2], window_s: 600,
    summaries: { cpp: [seedSummary("cpp", 1, 0), seedSummary("cpp", 2, 1)], sumo: [seedSummary("sumo", 1, 2), seedSummary("sumo", 2, 3)] },
    provenance: { core_commit: "abc", sumo_version: "1.28.0" }
  });
  assert.deepEqual(forbiddenKeys(report), []);
  assert.ok(report.semantic_differences.length >= 6);
  assert.equal(report.semantic_differences, SEMANTIC_DIFFERENCES);
  // The table has numbers for both sides and their plain difference, nothing else.
  const speed = report.rows.find(row => row.measure === "mean_speed_mps_samples");
  assert.equal(speed.junction_cpp.mean, 20.5);
  assert.equal(speed.sumo.mean, 22.5);
  assert.equal(speed.junction_minus_sumo, -2);
  assert.equal(speed.junction_cpp.n, 2);
  // The detector itself: it finds a verdict-like key at any depth, and nothing in a clean tree.
  assert.deepEqual(forbiddenKeys({ a: [{ b: { pass: true } }] }), ["a[0].b.pass"]);
  assert.deepEqual(forbiddenKeys({ rows: [{ tolerance_mps: 1 }], verdict: null }).sort(), ["rows[0].tolerance_mps", "verdict"]);
  assert.deepEqual(REPORT_TYPES, ["diamond", "f0"]);
});

test("v04 the semantic differences name the F1 records and the two found in v0.4", () => {
  const ids = SEMANTIC_DIFFERENCES.map(d => d.id);
  for (const id of ["F1:lane-limit-semantics", "F1-C11", "F1-C13", "v04:dead-end-acceleration-lanes", "v04:trumpet-exclusive-merge-hold"]) assert.ok(ids.includes(id), id);
  assert.ok(SEMANTIC_DIFFERENCES.every(d => typeof d.note === "string" && d.note.length > 20));
});

function findTool(name) {
  const dirs = [...(process.env.SUMO_HOME ? [join(process.env.SUMO_HOME, "bin")] : []), join(process.cwd(), ".junction-env", "sumo", "bin"), ...(process.env.PATH ?? "").split(delimiter)];
  return dirs.map(d => join(d, name)).find(f => existsSync(f)) ?? null;
}
const sumo = findTool("sumo");
const netconvert = findTool("netconvert");
const cli = process.env.JUNCTION_CORE_CLI;

test("v04 the report has no pass or verdict field on a live F0 run", { skip: sumo && netconvert && cli ? false : "sumo, netconvert or JUNCTION_CORE_CLI not found" }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "v04-sumo-report-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const report = await sumoReport({ type: "f0", seeds: [1], window_s: 120, demand_duration_s: 60, dir, sumo, netconvert, cli });
  assert.deepEqual(forbiddenKeys(report), []);
  assert.equal(report.type, "f0");
  assert.deepEqual(report.seeds, [1]);
  assert.ok(report.rows.length > 0);
  for (const row of report.rows) assert.ok(Number.isFinite(row.junction_cpp.n) && Number.isFinite(row.sumo.n), row.measure);
});
