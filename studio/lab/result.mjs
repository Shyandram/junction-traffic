// Result record (junction-result-v1): one record per run, for Studio jobs and experiment runs alike.
// Field names are snake_case on disk; buildResult takes camelCase input.
import { environment, parameterHash } from "./provenance.mjs";

export const RESULT_SCHEMA = "junction-result-v1";
export const STATUSES = ["done", "failed", "timeout", "cancelled", "interrupted"];
export const OUTPUT_KINDS = ["replay", "stdout", "export", "result"];
export const VALIDITY_LEVELS = ["validated", "indicative", "unvalidated"];

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === "string" && v.length > 0;

function toMillis(value, label) {
  const ms = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : value;
  if (typeof ms !== "number" || !Number.isFinite(ms)) throw new TypeError(`${label} is not a valid time`);
  return ms;
}

export function buildResult(input) {
  const {
    experimentId = null, runId, designPoint = null, replicate = null, rerun = 0, target, parameters = {},
    requestedParameters = null, seed = null, status, error = null, warnings = [], startedAt, endedAt = null, provenance: suppliedProvenance,
    metrics = [], outputs = [], validity = { level: "unvalidated", basis: null },
  } = input;
  const start = toMillis(startedAt, "startedAt");
  const end = endedAt === null ? null : toMillis(endedAt, "endedAt");
  const env = environment();
  // null means "not given", like omitted.
  const provenance = suppliedProvenance ?? {};
  const pick = (key, fallback) => (provenance[key] !== undefined ? provenance[key] : fallback);
  return structuredClone({
    schema: RESULT_SCHEMA,
    experiment_id: experimentId,
    run_id: runId,
    design_point: designPoint,
    replicate,
    rerun,
    target,
    parameters,
    // What was submitted, before defaults; parameters (and its hash) hold the values actually used.
    requested_parameters: requestedParameters,
    seed,
    status,
    error,
    warnings,
    started_at: new Date(start).toISOString(),
    ended_at: end === null ? null : new Date(end).toISOString(),
    wall_s: end === null ? null : (end - start) / 1000,
    provenance: {
      ...provenance,
      // Spec keys are always present (null when unknown) so records keep one shape.
      git_commit: pick("git_commit", null),
      git_dirty: pick("git_dirty", null),
      source_sha256: pick("source_sha256", null),
      native_core_sha256: pick("native_core_sha256", null),
      // The C++ core CLI binary (JUNCTION_CORE_CLI); null when the JS core ran. Records written before this field lack it.
      core_cli_sha256: pick("core_cli_sha256", null),
      core_cli_path: pick("core_cli_path", null),
      command: pick("command", null),
      // Set when the output is streamed by a second command (a package's corridor-cli run after its export).
      replay_command: pick("replay_command", null),
      // Environment fields are filled in only when the caller did not record its own.
      node: pick("node", env.node),
      platform: pick("platform", env.platform),
      cpu: pick("cpu", env.cpu),
      // Always derived from parameters so the hash cannot disagree with the record.
      parameter_sha256: parameterHash(parameters),
    },
    metrics,
    outputs,
    validity,
  });
}

function checkTarget(target, errors) {
  if (!isPlainObject(target)) return errors.push("target 必須是物件");
  if (target.kind === "core") {
    if (!isNonEmptyString(target.entry)) errors.push("target.kind 為 core 時需要 target.entry");
  } else if (target.kind === "sandbox") {
    if (!isNonEmptyString(target.scenario)) errors.push("target.kind 為 sandbox 時需要 target.scenario");
  } else if (target.kind === "user-scenario") {
    if (!isNonEmptyString(target.scenario)) errors.push("target.kind 為 user-scenario 時需要 target.scenario");
  } else errors.push("target.kind 必須是 core、sandbox 或 user-scenario");
}

function checkMetrics(metrics, errors) {
  if (!Array.isArray(metrics)) return errors.push("metrics 必須是陣列");
  const seen = new Set();
  metrics.forEach((m, i) => {
    const at = `metrics[${i}]`;
    if (!isPlainObject(m)) return errors.push(`${at} 必須是物件`);
    if (!isNonEmptyString(m.name)) errors.push(`${at}.name 必須是非空字串`);
    else if (seen.has(m.name)) errors.push(`${at}.name 重複：${m.name}`);
    else seen.add(m.name);
    if (typeof m.value !== "number" || !Number.isFinite(m.value)) errors.push(`${at}.value 必須是有限數字`);
    if (m.unit !== null && typeof m.unit !== "string") errors.push(`${at}.unit 必須是字串或 null`);
    if (typeof m.source !== "string") errors.push(`${at}.source 必須是字串`);
  });
}

function checkOutputs(outputs, errors) {
  if (!Array.isArray(outputs)) return errors.push("outputs 必須是陣列");
  outputs.forEach((o, i) => {
    const at = `outputs[${i}]`;
    if (!isPlainObject(o)) return errors.push(`${at} 必須是物件`);
    if (!OUTPUT_KINDS.includes(o.kind)) errors.push(`${at}.kind 必須是 ${OUTPUT_KINDS.join("、")} 之一`);
    if (o.sha256 !== null && !(typeof o.sha256 === "string" && /^[0-9a-f]{64}$/.test(o.sha256))) {
      errors.push(`${at}.sha256 必須是 64 位小寫十六進位字串或 null`);
    }
  });
}

// Returns a list of problems; an empty list means the record is valid.
export function validateResult(record) {
  if (!isPlainObject(record)) return ["紀錄必須是物件"];
  const errors = [];
  if (record.schema !== RESULT_SCHEMA) errors.push(`schema 必須是 ${RESULT_SCHEMA}`);
  if (!isNonEmptyString(record.run_id)) errors.push("run_id 必須是非空字串");
  if (!STATUSES.includes(record.status)) errors.push(`status 必須是 ${STATUSES.join("、")} 之一`);
  checkTarget(record.target, errors);
  if (!isPlainObject(record.parameters)) errors.push("parameters 必須是物件");
  if (record.requested_parameters != null && !isPlainObject(record.requested_parameters)) {
    errors.push("requested_parameters 必須是物件或 null");
  }
  checkMetrics(record.metrics, errors);
  checkOutputs(record.outputs, errors);
  if (!Array.isArray(record.warnings) || !record.warnings.every((w) => typeof w === "string")) {
    errors.push("warnings 必須是字串陣列");
  }
  if (!isPlainObject(record.validity) || !VALIDITY_LEVELS.includes(record.validity.level)) {
    errors.push(`validity.level 必須是 ${VALIDITY_LEVELS.join("、")} 之一`);
  } else {
    // A validated/indicative label without a declared basis is not allowed; unvalidated carries none.
    const { level, basis } = record.validity;
    const hasBasis = isNonEmptyString(basis) || isPlainObject(basis);
    if (level === "unvalidated" && basis !== null) errors.push("validity.level 為 unvalidated 時 validity.basis 必須是 null");
    else if (level !== "unvalidated" && !hasBasis) errors.push(`validity.level 為 ${level} 時必須提供 validity.basis（非空字串或物件）`);
  }
  return errors;
}

// Reads both junction-result-v1 records and the legacy { entry, part, options, created } shape.
export function recordSummary(record) {
  if (record === null || record === undefined) return null;
  if (record.schema === RESULT_SCHEMA) {
    const target = record.target ?? {};
    return {
      entry: target.entry ?? target.scenario ?? null,
      part: target.part ?? null,
      options: record.requested_parameters ?? record.parameters ?? {},
      created: record.started_at ?? null,
      ...(record.provenance?.engine ? { engine: record.provenance.engine } : {}),
    };
  }
  return {
    entry: record.entry ?? null,
    part: record.part ?? null,
    options: record.options ?? {},
    created: record.created ?? null,
  };
}
