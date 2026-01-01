import assert from "node:assert/strict";
import test from "node:test";

import { fingerprintFiles, listSourceFiles, sourceFingerprint } from "../studio/lab/provenance.mjs";
import { RESULT_SCHEMA, validateResult } from "../studio/lab/result.mjs";
import { AMIT_RUN_SCHEMA } from "./amit-run.mjs";
import { ROOT } from "./ledger.mjs";
import { protocolSha256 } from "./protocol.mjs";
import { G15_RECORD_TARGET, g15Record, g15SourceFiles, validateG15Record } from "./records.mjs";

function modelRun() {
  return {
    schema: AMIT_RUN_SCHEMA, engine: "junction", clip: "A02-01", site: "A02", data_role: "development", variant: "I1", seed: null,
    step_ns: 100_100_100, duration_ticks: 100, channels: { count: 2 }, cycles: [], exit_windows: [], partial_window: null, trips: [],
    admissions: [], pending_at_end: 0, collisions: 0, safety_brakes: 0, frames_sha256: "a".repeat(64),
  };
}

const sampleArgs = {
  run: modelRun(), protocolSha256: protocolSha256(), command: "node parity/cli.mjs run-job --job jobs/x.json",
  startedAt: "2026-11-25T00:00:00.000Z", endedAt: "2026-11-25T00:00:01.500Z", experimentId: "E1",
  parameters: { variant: { name: "I1", engine: "junction" }, seed: null },
  metrics: [{ name: "headway_w1_s", value: 0.25, unit: "s", source: "parity/amit-metrics.mjs" },
    { name: "lead_mae_s", value: null, unit: "s", source: "parity/amit-metrics.mjs", reason: "no queued cycle" }],
  outputs: [{ kind: "result", path: "runs/x.json", sha256: "b".repeat(64) }],
};

test("G15 records are valid junction-result-v1", async () => {
  const r = await g15Record(sampleArgs);
  assert.deepEqual(validateResult(r), []);
  assert.deepEqual(validateG15Record(r), []);
  assert.equal(r.schema, RESULT_SCHEMA);
  assert.equal(r.data_role, "development");
  assert.match(r.protocol_sha256, /^[0-9a-f]{64}$/);
  assert.equal(r.protocol_sha256, protocolSha256());
  assert.deepEqual(r.target, G15_RECORD_TARGET);
  assert.deepEqual(r.target, { kind: "core", entry: "parity/cli.mjs" });
  assert.deepEqual(r.validity, { level: "unvalidated", basis: null });
  assert.equal(r.run_id, "E1/A02-01/junction/I1/det");
  assert.equal(r.wall_s, 1.5);
  assert.equal(r.provenance.command, sampleArgs.command);
  assert.match(r.provenance.source_sha256, /^[0-9a-f]{64}$/);
});

test("an undefined metric is left out and named in warnings, never written as a number", async () => {
  const r = await g15Record(sampleArgs);
  assert.deepEqual(r.metrics.map(m => m.name), ["headway_w1_s"]);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /lead_mae_s.*no queued cycle/);
});

test("the record's source hash covers parity/ on top of the Studio lab scope (F16)", async () => {
  const files = await g15SourceFiles(ROOT);
  assert.ok(files.includes("parity/amit-metrics.mjs"));
  assert.ok(files.includes("parity/records.mjs"));
  const lab = await listSourceFiles(ROOT);
  assert.ok(lab.every(path => files.includes(path)));
  assert.ok(!lab.some(path => path.startsWith("parity/")), "SOURCE_SCOPE itself is unchanged");
  const r = await g15Record(sampleArgs);
  assert.equal(r.provenance.source_sha256, (await fingerprintFiles(ROOT, files)).sha256);
  assert.notEqual(r.provenance.source_sha256, (await sourceFingerprint(ROOT)).sha256);
});

test("records refuse a run without a G15 data role or a protocol hash", async () => {
  await assert.rejects(g15Record({ ...sampleArgs, run: { ...modelRun(), data_role: "test" } }), /data_role/);
  await assert.rejects(g15Record({ ...sampleArgs, protocolSha256: "abc" }), /protocol SHA-256/);
  const r = await g15Record(sampleArgs);
  assert.match(validateG15Record({ ...r, protocol_sha256: undefined }).join(), /protocol_sha256/);
  assert.match(validateG15Record({ ...r, data_role: undefined }).join(), /data_role/);
});
