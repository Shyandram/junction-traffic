import assert from "node:assert/strict";
import { test } from "node:test";

import { environment, parameterHash } from "./provenance.mjs";
import { RESULT_SCHEMA, buildResult, recordSummary, validateResult } from "./result.mjs";

const base = () => ({
  runId: "r0001",
  target: { kind: "sandbox", scenario: "junction" },
  parameters: { seed: 3 },
  seed: 3,
  status: "done",
  startedAt: new Date(0),
  endedAt: new Date(1500),
  provenance: { source_sha256: "s" },
  metrics: [],
  outputs: [],
});
const good = buildResult(base());

test("built records validate and default to unvalidated", () => {
  const r = buildResult(base());
  assert.equal(RESULT_SCHEMA, "junction-result-v1");
  assert.equal(r.schema, "junction-result-v1");
  assert.equal(r.experiment_id, null);
  assert.equal(r.wall_s, 1.5);
  assert.deepEqual(r.validity, { level: "unvalidated", basis: null });
  assert.equal(r.provenance.parameter_sha256, parameterHash({ seed: 3 }));
  assert.deepEqual(validateResult(r), []);
});

test("buildResult applies documented defaults and snake_case names", () => {
  const r = buildResult({
    runId: "r2", target: { kind: "core", entry: "e" }, status: "failed", startedAt: 0, provenance: {},
  });
  assert.equal(r.design_point, null);
  assert.equal(r.replicate, null);
  assert.equal(r.rerun, 0);
  assert.deepEqual(r.parameters, {});
  assert.equal(r.seed, null);
  assert.equal(r.error, null);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.metrics, []);
  assert.deepEqual(r.outputs, []);
  assert.equal(r.started_at, "1970-01-01T00:00:00.000Z");
  assert.equal(r.ended_at, null);
  assert.equal(r.wall_s, null);
  assert.equal(r.requested_parameters, null);
  assert.equal(r.provenance.replay_command, null);
  assert.deepEqual(validateResult(r), []);
});

test("requested_parameters keeps what was submitted and must be an object or null", () => {
  const r = buildResult({ ...base(), parameters: { seed: 42, stream: "2" }, requestedParameters: { stream: "2" } });
  assert.deepEqual(r.requested_parameters, { stream: "2" });
  assert.equal(r.provenance.parameter_sha256, parameterHash({ seed: 42, stream: "2" }));
  assert.deepEqual(validateResult(r), []);
  assert.ok(validateResult({ ...r, requested_parameters: [] }).length);
  assert.ok(validateResult({ ...r, requested_parameters: "x" }).length);
  assert.deepEqual(validateResult({ ...r, requested_parameters: null }), []);
  // Run lists show what the user chose, so the summary prefers the submitted options.
  assert.deepEqual(recordSummary(r).options, { stream: "2" });
  assert.deepEqual(recordSummary({ ...r, requested_parameters: null }).options, { seed: 42, stream: "2" });
});

test("buildResult accepts Date, number and ISO string times", () => {
  const iso = "2026-11-24T00:00:00.000Z";
  const t = Date.parse(iso);
  const r = buildResult({ ...base(), startedAt: iso, endedAt: t + 2500 });
  assert.equal(r.started_at, iso);
  assert.equal(r.ended_at, new Date(t + 2500).toISOString());
  assert.equal(r.wall_s, 2.5);
});

test("provenance merge: caller wins except parameter_sha256; environment fills the rest", () => {
  const env = environment();
  const r = buildResult({ ...base(), provenance: { parameter_sha256: "forged", node: "v0", git_commit: "abc" } });
  assert.equal(r.provenance.parameter_sha256, parameterHash({ seed: 3 }));
  assert.equal(r.provenance.node, "v0");
  assert.equal(r.provenance.platform, env.platform);
  assert.equal(r.provenance.cpu, env.cpu);
  assert.equal(r.provenance.git_commit, "abc");
});

test("buildResult does not alias caller arrays or objects", () => {
  const input = base();
  input.parameters = { a: { b: 1 } };
  input.metrics = [{ name: "m", value: 1, unit: null, source: "replay" }];
  const r = buildResult(input);
  input.parameters.a.b = 2;
  input.metrics[0].value = 9;
  assert.equal(r.parameters.a.b, 1);
  assert.equal(r.metrics[0].value, 1);
});

test("buildResult rejects an unparseable start time", () => {
  assert.throws(() => buildResult({ ...base(), startedAt: "not a date" }), /startedAt/);
});

test("validation rejects bad status and non-finite metrics", () => {
  assert.ok(validateResult({ ...good, status: "maybe" }).length);
  assert.ok(validateResult({ ...good, metrics: [{ name: "x", value: NaN }] }).length);
});

test("validation accepts every documented status and output kind", () => {
  for (const status of ["done", "failed", "timeout", "cancelled", "interrupted"]) {
    assert.deepEqual(validateResult({ ...good, status }), [], status);
  }
  for (const kind of ["replay", "stdout", "export", "result"]) {
    const outputs = [{ kind, path: "p", sha256: "a".repeat(64), bytes: 1 }, { kind, path: "q", sha256: null, bytes: 0 }];
    assert.deepEqual(validateResult({ ...good, outputs }), [], kind);
  }
});

test("validation rejects each malformed field", () => {
  const bad = (patch) => validateResult({ ...good, ...patch });
  assert.ok(bad({ schema: "other" }).length);
  assert.ok(bad({ run_id: "" }).length);
  assert.ok(bad({ run_id: 7 }).length);
  assert.ok(bad({ target: null }).length);
  assert.ok(bad({ target: { kind: "core" } }).length);
  assert.ok(bad({ target: { kind: "sandbox" } }).length);
  assert.ok(bad({ target: { kind: "web", entry: "x" } }).length);
  assert.ok(bad({ parameters: [] }).length);
  assert.ok(bad({ parameters: null }).length);
  assert.ok(bad({ metrics: "x" }).length);
  assert.ok(bad({ metrics: [{ name: "", value: 1, unit: null, source: "s" }] }).length);
  assert.ok(bad({ metrics: [{ name: "x", value: Infinity, unit: null, source: "s" }] }).length);
  assert.ok(bad({ metrics: [{ name: "x", value: "1", unit: null, source: "s" }] }).length);
  assert.ok(bad({ metrics: [{ name: "x", value: 1, unit: 3, source: "s" }] }).length);
  assert.ok(bad({ metrics: [{ name: "x", value: 1, unit: null }] }).length);
  assert.ok(bad({ metrics: [{ name: "x", value: 1, unit: "u", source: "s" }, { name: "x", value: 2, unit: null, source: "s" }] }).length);
  assert.ok(bad({ outputs: [{ kind: "log", path: "p", sha256: null }] }).length);
  assert.ok(bad({ outputs: [{ kind: "replay", path: "p", sha256: "abc" }] }).length);
  assert.ok(bad({ outputs: [{ kind: "replay", path: "p", sha256: "A".repeat(64) }] }).length);
  assert.ok(bad({ outputs: "x" }).length);
  assert.ok(bad({ warnings: "x" }).length);
  assert.ok(bad({ warnings: [1] }).length);
  assert.ok(bad({ validity: { level: "great", basis: null } }).length);
  assert.ok(bad({ validity: null }).length);
  assert.ok(validateResult(null).length);
  assert.ok(validateResult("x").length);
  assert.ok(validateResult([]).length);
});

test("validation reports all problems, not just the first", () => {
  assert.ok(validateResult({ ...good, status: "maybe", run_id: "" }).length >= 2);
});

test("recordSummary reads new and legacy records", () => {
  assert.deepEqual(
    recordSummary({
      schema: "junction-result-v1",
      target: { kind: "core", entry: "stream-fog", part: "stream-fog" },
      parameters: { a: 1 },
      started_at: "2026-11-24T00:00:00.000Z",
    }),
    { entry: "stream-fog", part: "stream-fog", options: { a: 1 }, created: "2026-11-24T00:00:00.000Z" },
  );
  assert.deepEqual(recordSummary({ entry: "x", part: "y", options: {}, created: "c" }), { entry: "x", part: "y", options: {}, created: "c" });
  assert.equal(recordSummary(null), null);
  assert.equal(recordSummary(undefined), null);
});

test("recordSummary falls back to scenario and fills missing fields", () => {
  assert.deepEqual(
    recordSummary({ schema: "junction-result-v1", target: { kind: "sandbox", scenario: "junction" } }),
    { entry: "junction", part: null, options: {}, created: null },
  );
  assert.deepEqual(recordSummary({ entry: "x" }), { entry: "x", part: null, options: {}, created: null });
  assert.deepEqual(recordSummary({}), { entry: null, part: null, options: {}, created: null });
});

test("a validated or indicative label needs a declared basis; unvalidated has none", () => {
  const v = (validity) => validateResult({ ...good, validity });
  assert.ok(v({ level: "validated", basis: null }).length);
  assert.ok(v({ level: "validated", basis: "" }).length);
  assert.ok(v({ level: "indicative", basis: null }).length);
  assert.ok(v({ level: "indicative", basis: 5 }).length);
  assert.ok(v({ level: "unvalidated", basis: "x" }).length);
  assert.deepEqual(v({ level: "indicative", basis: "docs/x.md" }), []);
  assert.deepEqual(v({ level: "validated", basis: { doc: "docs/x.md", range: "a<b" } }), []);
  assert.deepEqual(v({ level: "unvalidated", basis: null }), []);
});

test("provenance always has the spec keys, null when omitted, and null provenance is tolerated", () => {
  const keys = ["git_commit", "git_dirty", "source_sha256", "native_core_sha256", "core_cli_sha256", "core_cli_path", "command", "replay_command", "node", "platform", "cpu", "parameter_sha256"];
  for (const provenance of [undefined, null]) {
    const input = { ...base(), provenance };
    if (provenance === undefined) delete input.provenance;
    const r = buildResult(input);
    for (const k of keys) assert.ok(k in r.provenance, k);
    for (const k of ["git_commit", "git_dirty", "source_sha256", "native_core_sha256", "core_cli_sha256", "core_cli_path", "command", "replay_command"]) assert.equal(r.provenance[k], null, k);
    assert.deepEqual(validateResult(r), []);
  }
  const withCli = buildResult({ ...base(), provenance: { core_cli_sha256: "c".repeat(64), core_cli_path: "/x/junction_core_cli" } });
  assert.equal(withCli.provenance.core_cli_sha256, "c".repeat(64));
  assert.equal(withCli.provenance.core_cli_path, "/x/junction_core_cli");
  assert.deepEqual(validateResult(withCli), []);
  const r = buildResult({ ...base(), provenance: { command: ["node", "x"], git_dirty: false } });
  assert.deepEqual(r.provenance.command, ["node", "x"]);
  assert.equal(r.provenance.git_dirty, false);
});
