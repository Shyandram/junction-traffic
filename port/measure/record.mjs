// AV port P2 measurement records (plan ruling R18): { ...buildResult({...}), measurement: {...} }, a junction-result-v1 record
// whose `measurement` block carries the host, the phase 1b state and the "single host, <date>" label (plan Anti-goals).
// The provenance helpers are async; they run once at import, as in port/server.mjs, so building a record stays synchronous
// and no git child process or file hashing runs inside a timed loop.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { fileURLToPath } from "node:url";

import { gitInfo, nativeCoreHash, sourceFingerprint } from "../../studio/lab/provenance.mjs";
import { buildResult, validateResult } from "../../studio/lab/result.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

// Controller ruling P2-T1b: git_dirty ignores untracked paths under .superpowers/ (the SDD briefs and reports, present before
// P2 started) and .verification/ (local outputs) only. Any other untracked path, and any modified, added, deleted or renamed
// path anywhere, including under those two directories, still makes the record dirty.
export const GIT_DIRTY_RULE = "git_dirty ignores untracked (??) paths under .superpowers/ and .verification/ only " +
  "(controller ruling P2-T1b); any other untracked or changed path counts";
const IGNORED_UNTRACKED = [".superpowers/", ".verification/"];

// `git status --porcelain --untracked-files=all` (v1) text -> dirty under GIT_DIRTY_RULE. The untracked-files mode is explicit so
// that a repository setting such as status.showUntrackedFiles=no cannot hide an untracked code file (review I1).
export function dirtyFromPorcelain(text) {
  return text.split("\n").filter(line => line.length > 0).some(line => {
    const code = line.slice(0, 2), path = line.slice(3).replace(/^"|"$/g, "");
    return !(code === "??" && IGNORED_UNTRACKED.some(prefix => path.startsWith(prefix)));
  });
}

export const PORCELAIN_ARGS = Object.freeze(["status", "--porcelain", "--untracked-files=all"]);

function gitDirty(root) {
  try {
    return dirtyFromPorcelain(execFileSync("git", PORCELAIN_ARGS, { cwd: root, encoding: "utf8" }));
  } catch {
    return null;
  }
}

// The code identity a record claims: git commit, dirty state and the source fingerprint. Taken once at import (the harness
// start) and again just before the record is built (review I1), because repeat processes load the code from disk long after
// the import, possibly after hours of waiting for a quiet host.
export async function snapshotProvenance(root = ROOT) {
  const [source, git] = await Promise.all([sourceFingerprint(root), gitInfo(root)]);
  return { git_commit: git.commit, git_dirty: git.commit === null ? null : gitDirty(root), source_sha256: source.sha256 };
}

const [START, NATIVE_SHA256] = await Promise.all([snapshotProvenance(), nativeCoreHash()]);
export const PROVENANCE_AT_START = Object.freeze({ ...START });

// The two snapshots -> the record's git_commit, git_dirty and source_sha256. A dirty snapshot, or any difference between the
// two, makes the record dirty; the record then keeps both snapshots (it always keeps both, so a reader can check).
export function reconcileProvenance(atStart, atRecord) {
  const changed = ["git_commit", "git_dirty", "source_sha256"].filter(key => atStart[key] !== atRecord[key]);
  const dirty = atStart.git_dirty === null || atRecord.git_dirty === null ? null :
    atStart.git_dirty || atRecord.git_dirty || changed.length > 0;
  return { git_commit: atRecord.git_commit, git_dirty: dirty, source_sha256: atRecord.source_sha256,
    provenance_at_start: { ...atStart }, provenance_at_record: { ...atRecord }, provenance_changed: changed };
}

// Plan Global Constraints, "Phase 1b side": every result record states phase1b_merged. Set by hand, not derived: at this BASE
// the g27-p1b branch tip (a841047) is an ancestor of main and carries the 1b plan only, no 1b code, so ancestry would say
// "merged" for code that does not exist yet. Change it, and the basis, when 1b's code merges to main. The marker is the
// `useEnvLegacy` option that G27 phase 1b Task 2 adds to research/corridor-world.mjs
// (docs/superpowers/plans/2026-11-26-g27-phase1b-engine-integration.md); record.test.mjs fails once it appears while this
// constant is still false (controller ruling P2-T1c).
export const PHASE1B_MERGED = true;
export const PHASE1B_BASIS = "set by hand in port/measure/record.mjs: G27 phase 1b code is in this tree (m1 integration, 2026-12-06)";
export const PHASE1B_MARKER = "useEnvLegacy";
// Review M9: the marker is checked whenever a record is built, not only when the suite runs.
export const PHASE1B_MARKER_PRESENT = readFileSync(new URL("../../research/corridor-world.mjs", import.meta.url), "utf8")
  .includes(PHASE1B_MARKER);

const isNumberMetric = metric => metric !== null && typeof metric === "object" && typeof metric.name === "string" &&
  metric.name.length > 0 && typeof metric.value === "number" && Number.isFinite(metric.value) && typeof metric.source === "string";

const loadTriple = (value, label) => {
  if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isFinite)) {
    throw new Error(`measurement.${label} must be os.loadavg() (three finite numbers)`);
  }
  return [...value];
};

// buildMeasureRecord({ experimentId, runId, entry, parameters, seed, status, error, startedAt, endedAt, metrics, measurement })
// -> record. `measurement` must give loadavg_start and loadavg_end (os.loadavg() at start and end); phase1b_merged defaults to
// PHASE1B_MERGED, and the default throws when it disagrees with the phase 1b marker in research/corridor-world.mjs.
// `provenanceAtRecord` is the snapshotProvenance() taken just before the call (default: the import-time snapshot).
// `phase1bMarkerPresent` defaults to PHASE1B_MARKER_PRESENT (read at import); tests pass the other value to reach the mismatch
// throw (review N2). Every metric must be a finite number with a source string: a null or NaN metric throws before anything is
// written, instead of being dropped.
// `dryRun` (AV P2 Task 8, the M4 --route-chunks runs used by tests) skips the R16 start-load check and marks the record
// measurement.dry_run: a dry run is never a measurement, and port/measure/judge.mjs never uses one.
export function buildMeasureRecord({ experimentId, runId, entry, parameters = {}, seed = null, status, error = null, startedAt,
  endedAt, metrics = [], measurement = {}, warnings = [], provenanceAtRecord = PROVENANCE_AT_START,
  phase1bMarkerPresent = PHASE1B_MARKER_PRESENT, dryRun = false }) {
  if (!Array.isArray(metrics)) throw new Error("metrics must be an array");
  for (const metric of metrics) {
    if (!isNumberMetric(metric)) {
      throw new Error(`Metric ${metric?.name ?? "(unnamed)"} must be a finite number with a source string, got ${metric?.value}`);
    }
  }
  const { loadavg_start: loadStart, loadavg_end: loadEnd, phase1b_merged: merged = PHASE1B_MERGED, ...rest } = measurement;
  if (typeof merged !== "boolean") throw new Error("measurement.phase1b_merged must be a boolean");
  if (measurement.phase1b_merged === undefined && phase1bMarkerPresent !== PHASE1B_MERGED) {
    throw new Error(`research/corridor-world.mjs ${phase1bMarkerPresent ? "has" : "lacks"} the phase 1b marker ` +
      `${PHASE1B_MARKER} but PHASE1B_MERGED is ${PHASE1B_MERGED}: update port/measure/record.mjs`);
  }
  if (!dryRun) checkRepeatLoads(status, measurement);
  const code = reconcileProvenance(PROVENANCE_AT_START, provenanceAtRecord);
  const record = buildResult({
    experimentId, runId, target: { kind: "core", entry }, parameters, seed, status, error, warnings, startedAt, endedAt,
    provenance: { ...code, native_core_sha256: NATIVE_SHA256, git_dirty_rule: GIT_DIRTY_RULE,
      command: process.argv.slice(1).join(" ") },
    metrics: metrics.map(({ name, value, unit = null, source }) => ({ name, value, unit, source })),
    validity: { level: "unvalidated", basis: null },
  });
  // started_at is UTC; the label says so (review M5: the host runs at +08:00).
  const day = record.started_at.slice(0, 10);
  record.measurement = {
    ...structuredClone(rest),
    host: { cpu: cpus()[0]?.model ?? null, cores: cpus().length, loadavg_start: loadTriple(loadStart, "loadavg_start"),
      loadavg_end: loadTriple(loadEnd, "loadavg_end") },
    phase1b_merged: merged,
    phase1b_basis: rest.phase1b_basis ?? (measurement.phase1b_merged === undefined ? PHASE1B_BASIS : "given by the caller"),
    label: `single host, ${day} (UTC)`,
    ...(dryRun && { dry_run: true, r16: "not applied (dry run): no host wait, no pinning, not a measurement" }),
  };
  const problems = validateResult(record);
  if (problems.length) throw new Error(`Invalid measure record: ${problems.join("; ")}`);
  return record;
}

// Controller ruling P2-T2f: a record copied into the results directory may be a compact re-serialisation (JSON.stringify, no
// indent) of the same content, to stay under the 200 KiB copy limit. Both sha256 values go into the copy manifest.
const sha256 = text => createHash("sha256").update(text).digest("hex");
export function compactCopy(sourceText) {
  const text = `${JSON.stringify(JSON.parse(sourceText))}\n`;
  return { text, source_sha256: sha256(sourceText), copy_sha256: sha256(text) };
}

const pause = ms => new Promise(done => setTimeout(done, ms));

// Plan ruling R16 as amended by controller ruling P2-T1f (for the rest of P2): a repeat may start only when both the 1-minute and
// the 5-minute load average are <= 4. `loads` is os.loadavg() ([1 min, 5 min, 15 min]).
export const MAX_LOAD = 4;
export function hostQuiet(loads, maxLoad = MAX_LOAD) {
  return Array.isArray(loads) && Number.isFinite(loads[0]) && Number.isFinite(loads[1]) && loads[0] <= maxLoad &&
    loads[1] <= maxLoad;
}

// Every kept repeat of a finished record must have started on a quiet host under hostQuiet, judged on the loads it recorded
// at start (`loadavg_at_start`). A record that breaks the rule is refused, not written.
function checkRepeatLoads(status, measurement) {
  if (status !== "done") return;
  // Task 2 review M4: a finished record must list its kept repeats as an array, or the check below could be skipped unseen.
  if (!Array.isArray(measurement.repeats) || measurement.repeats.length === 0) {
    throw new Error("measurement.repeats must list the kept repeats (an array of rows with loadavg_at_start) in a done record");
  }
  for (const [index, run] of measurement.repeats.entries()) {
    if (!hostQuiet(run?.loadavg_at_start)) {
      throw new Error(`Repeat ${run?.repeat ?? index + 1} started at load ${JSON.stringify(run?.loadavg_at_start ?? null)}: ` +
        `R16 as amended by P2-T1f needs both the 1-minute and the 5-minute load <= ${MAX_LOAD}`);
    }
  }
}

// waitForQuietHost({ maxLoad, retryMs, maxWaitMs }) -> Promise<boolean>. R16 (amended, P2-T1f): a run starts only when the
// 1-minute and the 5-minute load are both <= 4, checked in 10-minute retries, within the task's 6 h wait budget. Resolves true
// as soon as hostQuiet holds, false when the next retry would pass maxWaitMs. `onCheck({ load, load5, loads, waitedMs })` sees
// every check (the load series; the last one is the load the repeat starts at); `sleep` and `readLoads` (os.loadavg() by
// default) are replaceable in tests.
export async function waitForQuietHost({ maxLoad = 4, retryMs = 600_000, maxWaitMs = 21_600_000, onCheck = () => {},
  sleep = pause, readLoads = () => loadavg() } = {}) {
  let waitedMs = 0;
  for (;;) {
    const loads = [...readLoads()];
    onCheck({ load: loads[0], load5: loads[1], loads, waitedMs });
    if (hostQuiet(loads, maxLoad)) return true;
    if (waitedMs + retryMs > maxWaitMs) return false;
    await sleep(retryMs);
    waitedMs += retryMs;
  }
}
