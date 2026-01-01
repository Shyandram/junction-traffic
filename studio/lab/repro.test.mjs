import assert from "node:assert/strict";
import test from "node:test";

import { EXPORT_SCHEMA, REPRO_SCHEMA, buildExport, buildRepro } from "./repro.mjs";
import { findTarget } from "./targets.mjs";

const target = findTarget("sandbox", "junction");
const sha = ch => ch.repeat(64);

function experiment(extra = {}) {
  const params = (seed, demandScale) => ({ ...Object.fromEntries(target.parameters.map(p => [p.key, p.default])), seed, demandScale, durationS: 20 });
  return {
    schema: "junction-experiment-v1", id: "exp-20261207-1200-abcd", created: "2026-12-07T12:00:00.000Z", ended: "2026-12-07T12:05:00.000Z",
    status: "done", target: { kind: "sandbox", id: "junction" }, label: "路口", total: 4, sourceChanged: false,
    design: { target: { kind: "sandbox", id: "junction" }, fixed: { motorcycleShare: 0.3 }, vary: [{ key: "demandScale", values: [0.5, 1] }],
      seeds: { start: 1, count: 2 }, durationS: 20 },
    settings: { concurrency: 1, timeoutS: 600, keepReplays: true, reproCheck: false, durationS: 20 },
    points: [{ design_point: 0, values: { demandScale: 0.5 } }, { design_point: 1, values: { demandScale: 1 } }],
    provenance: { git_commit: "abc1234", git_dirty: true, source_sha256: sha("a"), native_core_sha256: sha("b"), core_cli_sha256: sha("c"),
      core_cli_path: "/opt/junction_core_cli" },
    lab: { max_concurrency: 1, wrapper: ["thermal-run", "12", "82", "x", "--"], wrapper_abort_code: 4, cooldown_s: 0 },
    environment: { node: "v24.22.3", platform: "linux-x64", cpu: "Test CPU" },
    plan: [[0, 0.5, 1], [1, 0.5, 2], [2, 1, 1], [3, 1, 2]].map(([i, scale, seed]) => ({ run_id: `r000${i}`, design_point: i < 2 ? 0 : 1,
      replicate: seed - 1, rerun: 0, seed, parameters: { ...params(seed, scale), motorcycleShare: 0.3 } })),
    ...extra,
  };
}
const record = (run_id, extra = {}) => ({ schema: "junction-result-v1", run_id, design_point: 0, replicate: 0, rerun: 0, seed: 1, status: "done",
  parameters: {}, metrics: [{ name: "m", value: 1, unit: null, source: "sandbox" }], warnings: [],
  outputs: [{ kind: "replay", path: null, sha256: sha("1"), bytes: 10, part: "junction" }],
  provenance: { source_sha256: sha("a"), native_core_sha256: sha("b"), core_cli_sha256: sha("c"), engine: "js", node: "v24.22.3", cpu: "Test CPU", platform: "linux-x64" },
  ...extra });

test("repro.json lists code versions, environment, lab limits, every parameter with its role and the replay hashes", () => {
  const runs = [record("r0000"), record("r0001", { replicate: 1, seed: 2, outputs: [{ kind: "replay", path: "x", sha256: sha("2"), bytes: 20, part: "junction" }] })];
  const repro = buildRepro(experiment(), runs, { target });
  assert.equal(repro.schema, REPRO_SCHEMA);
  assert.equal(repro.experiment_id, "exp-20261207-1200-abcd");
  assert.deepEqual(repro.git, { commit: "abc1234", dirty: true, note: "程式有未提交修改，無法由提交重現" });
  assert.deepEqual(repro.code, { source_sha256: sha("a"), native_core_sha256: sha("b"), core_cli_sha256: sha("c"), core_cli_path: "/opt/junction_core_cli" });
  assert.deepEqual(repro.seeds, [1, 2]);
  assert.deepEqual(repro.environment, { node: "v24.22.3", platform: "linux-x64", cpu: "Test CPU" });
  assert.deepEqual(repro.lab, { max_concurrency: 1, wrapper: ["thermal-run", "12", "82", "x", "--"], wrapper_abort_code: 4, cooldown_s: 0 });
  assert.equal(repro.engine, "js");
  assert.deepEqual(repro.settings, { durationS: 20, timeoutS: 600, keepReplays: true, reproCheck: false });
  // Every parameter of the target, with its role.
  const byKey = Object.fromEntries(repro.parameters.map(p => [p.key, p]));
  assert.deepEqual(byKey.demandScale, { key: "demandScale", label: byKey.demandScale.label, role: "vary", values: [0.5, 1] });
  assert.equal(byKey.motorcycleShare.role, "fixed"); assert.equal(byKey.motorcycleShare.value, 0.3);
  const defaulted = repro.parameters.filter(p => p.role === "default");
  assert.ok(defaulted.length >= 5, "defaults are listed one by one");
  assert.ok(defaulted.every(p => "value" in p && p.value !== undefined), "each default carries its value");
  assert.equal(byKey.seed.role, "seeds");
  assert.equal(byKey.durationS.role, "fixed"); assert.equal(byKey.durationS.value, 20);
  assert.deepEqual(repro.runs.map(r => [r.run_id, r.replays.map(x => x.sha256)]), [["r0000", [sha("1")]], ["r0001", [sha("2")]]]);
  assert.equal(repro.scenario, null);
});

test("a clean tree has no note; no core CLI and no wrapper read as null; engines are summarised", () => {
  const exp = experiment({ provenance: { git_commit: "abc1234", git_dirty: false, source_sha256: sha("a"), native_core_sha256: null,
    core_cli_sha256: null, core_cli_path: null }, lab: { max_concurrency: 1, wrapper: null, wrapper_abort_code: 4, cooldown_s: 0 } });
  const mixed = buildRepro(exp, [record("r0000", { provenance: { engine: "cpp" } }), record("r0001", { provenance: { engine: "js" } })], { target });
  assert.equal(mixed.git.note, null);
  assert.equal(mixed.engine, "mixed");
  assert.equal(mixed.code.core_cli_sha256, null);
  assert.equal(mixed.lab.wrapper, null);
  assert.equal(buildRepro(exp, [record("r0000", { provenance: { engine: "cpp" } })], { target }).engine, "cpp");
  assert.equal(buildRepro(exp, [], { target }).engine, null);
});

test("an experiment written before the new fields still produces a record", () => {
  const old = experiment();
  delete old.lab; delete old.environment; delete old.plan;
  old.provenance = { git_commit: "abc1234", git_dirty: false, source_sha256: sha("a"), native_core_sha256: null };
  const repro = buildRepro(old, [record("r0000")], { target });
  assert.equal(repro.lab, null);
  assert.equal(repro.code.core_cli_sha256, null);
  assert.deepEqual(repro.environment, { node: "v24.22.3", platform: "linux-x64", cpu: "Test CPU" }); // from the first run
  assert.deepEqual(repro.seeds, [1]); // from the records when there is no plan
  assert.ok(repro.parameters.length > 0);
});

test("the export is one file: design, repro record, summary and every run", () => {
  const runs = [record("r0000")];
  const summary = { points: [], metricNames: ["m"], sourceChanged: false, groups: [], paired: null };
  const file = buildExport(experiment(), runs, summary, { target });
  assert.equal(file.schema, EXPORT_SCHEMA);
  assert.equal(file.experiment.id, "exp-20261207-1200-abcd");
  assert.deepEqual(file.experiment.design, experiment().design);
  assert.deepEqual(file.repro, buildRepro(experiment(), runs, { target }));
  assert.equal(file.summary, summary);
  assert.deepEqual(file.runs, runs);
  assert.equal("plan" in file.experiment, false, "the plan is bulk, the runs carry the same data");
});
