// G15 result records: one junction-result-v1 record per model run (spec §8.7; pre-flight F2 ruling: parity/ writes them
// through studio/lab/result.mjs buildResult). The record carries the run's data role and the locked protocol hash at the
// top level, the run's per-metric errors against its field run, and provenance whose source hash also covers parity/
// (pre-flight F16), because the harness and the metric code live there. validity is always unvalidated (spec §8.7).
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { fingerprintFiles, gitInfo, listSourceFiles, nativeCoreHash } from "../studio/lab/provenance.mjs";
import { buildResult, validateResult } from "../studio/lab/result.mjs";
import { ROOT } from "./ledger.mjs";

export const G15_RECORD_TARGET = { kind: "core", entry: "parity/cli.mjs" };
/** F16: the record's source hash covers the Studio lab scope plus the G15 harness, without editing SOURCE_SCOPE. */
export const G15_EXTRA_SCOPE = ["parity"];
const SOURCE_EXTENSIONS = [".mjs", ".js", ".cpp", ".h", ".json", ".py"];
const ROLES = ["calibration", "development", "holdout", "external_check"];

const exec = promisify(execFile);
const finite = value => typeof value === "number" && Number.isFinite(value);

/** SOURCE_SCOPE files (studio/lab/provenance.mjs listSourceFiles) plus tracked and untracked-not-ignored parity/ files. */
export async function g15SourceFiles(root = ROOT) {
  const { stdout } = await exec("git", ["ls-files", "-co", "--exclude-standard", "-z", "--", ...G15_EXTRA_SCOPE], { cwd: root, maxBuffer: 1 << 26 });
  const extra = stdout.split("\0").filter(path => path && SOURCE_EXTENSIONS.some(ext => path.endsWith(ext)));
  return [...new Set([...(await listSourceFiles(root)), ...extra])].sort();
}

export async function g15SourceFingerprint(root = ROOT) {
  return fingerprintFiles(root, await g15SourceFiles(root));
}

/**
 * metrics: [{ name, value, unit, source }]. A null (or non-finite) value is never written as a number: it is left out of
 * `metrics` and named in `warnings`, so a record never claims 0 for an undefined error.
 */
function splitMetrics(metrics) {
  const kept = [];
  const warnings = [];
  for (const metric of metrics ?? []) {
    if (finite(metric.value)) kept.push({ name: metric.name, value: metric.value, unit: metric.unit ?? null, source: metric.source ?? "" });
    else warnings.push(`metric ${metric.name} is undefined for this run (${metric.reason ?? "no usable block"}); left out of metrics`);
  }
  return { kept, warnings };
}

/**
 * g15Record({ run, metrics, protocolSha256, command, startedAt, endedAt, ... }) -> junction-result-v1.
 * Optional: experimentId, parameters (the resolved variant, seed and package), outputs ([{ kind, path, sha256 }]),
 * status ("done" unless given), error, root (source tree), env (for the native core hash).
 */
export async function g15Record({ run, metrics = [], protocolSha256, command, startedAt, endedAt, experimentId = null, parameters = {},
  outputs = [], status = "done", error = null, root = ROOT, env = process.env }) {
  if (!ROLES.includes(run?.data_role)) throw new Error(`G15 record: run data_role ${run?.data_role} is not a G15 data role`);
  if (typeof protocolSha256 !== "string" || !/^[0-9a-f]{64}$/.test(protocolSha256)) throw new Error("G15 record: needs the locked protocol SHA-256");
  const { kept, warnings } = splitMetrics(metrics);
  const git = await gitInfo(root);
  const source = await g15SourceFingerprint(root);
  const record = buildResult({
    experimentId,
    runId: [experimentId ?? "g15", run.clip, run.engine, run.variant ?? "none", run.seed ?? "det"].join("/"),
    designPoint: run.variant ?? null,
    replicate: run.seed ?? null,
    target: G15_RECORD_TARGET,
    parameters,
    seed: run.seed ?? null,
    status,
    error,
    warnings,
    startedAt,
    endedAt,
    provenance: {
      git_commit: git.commit, git_dirty: git.dirty, source_sha256: source.sha256, source_files: source.files,
      source_scope: "studio/lab/provenance.mjs SOURCE_SCOPE + parity (pre-flight F16)",
      native_core_sha256: await nativeCoreHash(env), command,
    },
    metrics: kept,
    outputs,
    validity: { level: "unvalidated", basis: null },
  });
  // Spec §4 rule 4 and §8.7: every record names its data role and the protocol it ran under.
  return { ...record, data_role: run.data_role, protocol_sha256: protocolSha256,
    g15: { clip: run.clip, site: run.site, engine: run.engine, variant: run.variant ?? null, seed: run.seed ?? null } };
}

/** validateResult plus the G15 top-level keys. Empty means valid. */
export function validateG15Record(record) {
  const errors = validateResult(record);
  if (!ROLES.includes(record?.data_role)) errors.push(`data_role: ${record?.data_role}`);
  if (typeof record?.protocol_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(record.protocol_sha256)) errors.push("protocol_sha256: not a SHA-256 hex digest");
  if (record?.validity?.level !== "unvalidated") errors.push("validity: G15 records are unvalidated (spec §8.7)");
  return errors;
}
