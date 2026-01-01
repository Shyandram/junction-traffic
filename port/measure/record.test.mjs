import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import test from "node:test";

import { validateResult } from "../../studio/lab/result.mjs";
import { GIT_DIRTY_RULE, MAX_LOAD, PHASE1B_MARKER, PHASE1B_MARKER_PRESENT, PHASE1B_MERGED, PORCELAIN_ARGS, PROVENANCE_AT_START,
  buildMeasureRecord, compactCopy, dirtyFromPorcelain, hostQuiet, reconcileProvenance, snapshotProvenance, waitForQuietHost }
  from "./record.mjs";

const base = () => ({
  experimentId: "av-port-p2/test", runId: "test/1", entry: "port/measure/m1-step-cost.mjs", parameters: { corridors: 1 },
  seed: null, status: "done", error: null, startedAt: "2026-11-27T01:00:00.000Z", endedAt: "2026-11-27T01:00:02.000Z",
  metrics: [{ name: "step_ms_p50", value: 0.1, unit: "ms", source: "test" }],
  measurement: { loadavg_start: loadavg(), loadavg_end: loadavg(), level: "L0", repeats: [{ repeat: 1, loadavg_at_start: [1, 1, 1] }] },
});

test("a measure record validates", () => {
  const record = buildMeasureRecord(base());
  assert.deepEqual(validateResult(record), []);
  assert.equal(record.measurement.host.cores, cpus().length);
  assert.equal(record.target.kind, "core");
  assert.equal(record.target.entry, "port/measure/m1-step-cost.mjs");
  assert.equal(typeof record.measurement.phase1b_merged, "boolean");
  assert.equal(record.measurement.label, "single host, 2026-11-27 (UTC)");
  assert.equal(record.measurement.level, "L0");
  assert.match(record.provenance.source_sha256, /^[0-9a-f]{64}$/);
});

test("a null metric is rejected before writing", () => {
  assert.throws(() => buildMeasureRecord({ ...base(), metrics: [{ name: "x", value: null, unit: null, source: "test" }] }),
    /Metric x must be a finite number/);
  assert.throws(() => buildMeasureRecord({ ...base(), metrics: [{ name: "x", value: null }] }), /Metric x/);
});

test("waitForQuietHost retries every retryMs and gives up at maxWaitMs", async () => {
  const loads = [[9, 9, 9], [7, 3, 3], [3, 3, 9]];
  const slept = [];
  const quiet = await waitForQuietHost({ retryMs: 600_000, maxWaitMs: 21_600_000, readLoads: () => loads.shift(),
    sleep: async ms => { slept.push(ms); } });
  assert.equal(quiet, true);
  assert.deepEqual(slept, [600_000, 600_000]);
  const checks = [];
  const busy = await waitForQuietHost({ retryMs: 600_000, maxWaitMs: 1_200_000, readLoads: () => [9, 9, 9], sleep: async () => {},
    onCheck: row => checks.push(row.waitedMs) });
  assert.equal(busy, false);
  assert.deepEqual(checks, [0, 600_000, 1_200_000]);
});

test("P2-T1b git_dirty ignores untracked .superpowers/ and .verification/ only", async () => {
  assert.equal(dirtyFromPorcelain(""), false);
  assert.equal(dirtyFromPorcelain("?? .superpowers/\n"), false);
  assert.equal(dirtyFromPorcelain("?? .superpowers/sdd/x.md\n?? .verification/av-p2/\n"), false);
  assert.equal(dirtyFromPorcelain("?? .superpowers/\n?? port/measure/new.mjs\n"), true);
  assert.equal(dirtyFromPorcelain(" M port/measure/record.mjs\n"), true);
  assert.equal(dirtyFromPorcelain("M  .superpowers/tracked.md\n"), true);
  assert.equal(dirtyFromPorcelain("?? .superpowers-other/\n"), true);
  const record = buildMeasureRecord(base());
  assert.equal(record.provenance.git_dirty_rule, GIT_DIRTY_RULE);
  // Review M7: the real wiring, not only its type. Under a running SUITE the tree can change for a moment
  // (studio/site-import.test.mjs rewrites a tracked source record and restores it), so the live snapshot is compared with a
  // porcelain read only when the reads before and after it agree (Task 2 fix round 1: this raced once in native mode).
  const root = new URL("../..", import.meta.url);
  const porcelain = () => execFileSync("git", PORCELAIN_ARGS, { cwd: root, encoding: "utf8" });
  let checked = false;
  for (let attempt = 0; attempt < 5 && !checked; attempt++) {
    const before = porcelain();
    const snapshot = await snapshotProvenance();
    if (porcelain() !== before) continue;
    assert.equal(snapshot.git_dirty, dirtyFromPorcelain(before));
    checked = true;
  }
  assert.ok(checked, "the working tree kept changing during five attempts");
  assert.equal(typeof PROVENANCE_AT_START.git_dirty, "boolean");
  assert.deepEqual(PORCELAIN_ARGS, ["status", "--porcelain", "--untracked-files=all"]);
});

test("review I1: a code change between harness start and record time makes the record dirty and keeps both snapshots", async () => {
  const start = { git_commit: "aaaaaaa", git_dirty: false, source_sha256: "1".repeat(64) };
  assert.deepEqual(reconcileProvenance(start, { ...start }).provenance_changed, []);
  assert.equal(reconcileProvenance(start, { ...start }).git_dirty, false);
  const edited = reconcileProvenance(start, { ...start, source_sha256: "2".repeat(64) });
  assert.equal(edited.git_dirty, true);
  assert.deepEqual(edited.provenance_changed, ["source_sha256"]);
  assert.equal(edited.source_sha256, "2".repeat(64));
  assert.deepEqual(edited.provenance_at_start, start);
  const committed = reconcileProvenance(start, { ...start, git_commit: "bbbbbbb" });
  assert.equal(committed.git_dirty, true);
  assert.equal(reconcileProvenance(start, { ...start, git_dirty: true }).git_dirty, true);
  // Through buildMeasureRecord: a record-time snapshot that differs from the import-time one.
  const atRecord = { ...PROVENANCE_AT_START, source_sha256: "f".repeat(64) };
  const record = buildMeasureRecord({ ...base(), provenanceAtRecord: atRecord });
  assert.equal(record.provenance.git_dirty, true);
  assert.deepEqual(record.provenance.provenance_at_start, { ...PROVENANCE_AT_START });
  assert.deepEqual(record.provenance.provenance_at_record, atRecord);
  assert.equal(record.provenance.source_sha256, "f".repeat(64));
  // snapshotProvenance gives the same shape as the import-time snapshot.
  assert.deepEqual(Object.keys(await snapshotProvenance()).sort(), Object.keys(PROVENANCE_AT_START).sort());
});

test("P2-T1c phase1b_merged is flipped once the G27 phase 1b marker is in research/corridor-world.mjs", () => {
  // Marker: the useEnvLegacy option of G27 phase 1b Task 2 (docs/superpowers/plans/2026-11-26-g27-phase1b-engine-integration.md).
  const source = readFileSync(new URL("../../research/corridor-world.mjs", import.meta.url), "utf8");
  assert.equal(PHASE1B_MARKER, "useEnvLegacy");
  assert.equal(PHASE1B_MARKER_PRESENT, source.includes(PHASE1B_MARKER));
  assert.equal(source.includes("useEnvLegacy"), PHASE1B_MERGED,
    "research/corridor-world.mjs and PHASE1B_MERGED disagree: update PHASE1B_MERGED and PHASE1B_BASIS in port/measure/record.mjs");
});

test("P2-T1f: a repeat starts only when both the 1-minute and the 5-minute load are <= 4, and records that break it are refused", async () => {
  assert.equal(MAX_LOAD, 4);
  assert.equal(hostQuiet([4, 4, 9]), true);
  assert.equal(hostQuiet([3.5, 6.6, 8]), false);
  assert.equal(hostQuiet([4.1, 1, 1]), false);
  assert.equal(hostQuiet(undefined), false);
  // The wait does not start a repeat while the 5-minute load is above 4, even with a quiet 1-minute load.
  const loads = [[3.52, 6.56, 7.97], [3.91, 4.2, 7.9], [1.2, 3.9, 6]];
  const seen = [];
  const quiet = await waitForQuietHost({ readLoads: () => loads.shift(), sleep: async () => {}, onCheck: row => seen.push(row.loads) });
  assert.equal(quiet, true);
  assert.deepEqual(seen.at(-1), [1.2, 3.9, 6]);
  assert.equal(seen.length, 3);
  const repeat = (loadavg_at_start, n = 1) => ({ repeat: n, loadavg_at_start });
  const ok = { ...base(), measurement: { ...base().measurement, repeats: [repeat([1, 2, 3]), repeat([4, 4, 5], 2)] } };
  assert.equal(buildMeasureRecord(ok).status, "done");
  const late = { ...base(), measurement: { ...base().measurement, repeats: [repeat([1, 2, 3]), repeat([3.52, 6.56, 7.97], 2)] } };
  assert.throws(() => buildMeasureRecord(late), /Repeat 2 started at load .*5-minute load <= 4/);
  assert.throws(() => buildMeasureRecord({ ...ok, measurement: { ...ok.measurement, repeats: [{ repeat: 1 }] } }), /Repeat 1/);
  // A failed record (host_busy) has no kept-repeat claim to check.
  assert.equal(buildMeasureRecord({ ...late, status: "failed", error: "host_busy", metrics: [] }).status, "failed");
});

test("review N2: buildMeasureRecord throws when the phase 1b marker and PHASE1B_MERGED disagree, unless the caller states it", () => {
  // The marker read at import, flipped: the record must be refused, naming the marker and the file to update.
  const flipped = !PHASE1B_MERGED;
  assert.throws(() => buildMeasureRecord({ ...base(), phase1bMarkerPresent: flipped }),
    new RegExp(`research/corridor-world.mjs ${flipped ? "has" : "lacks"} the phase 1b marker ${PHASE1B_MARKER} but ` +
      `PHASE1B_MERGED is ${PHASE1B_MERGED}: update port/measure/record.mjs`));
  // Agreement builds, with the hand-set basis.
  const agreed = buildMeasureRecord({ ...base(), phase1bMarkerPresent: PHASE1B_MERGED });
  assert.equal(agreed.measurement.phase1b_merged, PHASE1B_MERGED);
  // A caller that states phase1b_merged skips the marker check, and the record says the value was given.
  const given = buildMeasureRecord({ ...base(), phase1bMarkerPresent: flipped,
    measurement: { ...base().measurement, phase1b_merged: flipped } });
  assert.equal(given.measurement.phase1b_merged, flipped);
  assert.equal(given.measurement.phase1b_basis, "given by the caller");
});

test("Task 2 review M4: a done record must list its kept repeats as an array", () => {
  const { repeats, ...rest } = base().measurement;
  assert.ok(repeats.length === 1);
  assert.throws(() => buildMeasureRecord({ ...base(), measurement: rest }), /measurement.repeats must list the kept repeats/);
  assert.throws(() => buildMeasureRecord({ ...base(), measurement: { ...rest, repeats: { inproc: [] } } }),
    /measurement.repeats must list/);
  assert.throws(() => buildMeasureRecord({ ...base(), measurement: { ...rest, repeats: [] } }), /measurement.repeats must list/);
  // A failed record (host_busy) may have no kept repeats.
  assert.equal(buildMeasureRecord({ ...base(), status: "failed", error: "host_busy", metrics: [], measurement: rest }).status,
    "failed");
});

test("Task 8: a dry-run record skips the R16 start-load check and says so", () => {
  const busy = { ...base(), measurement: { ...base().measurement, repeats: [{ repeat: 1, loadavg_at_start: [9, 9, 9] }] } };
  assert.throws(() => buildMeasureRecord(busy), /Repeat 1 started at load/);
  const dry = buildMeasureRecord({ ...busy, dryRun: true });
  assert.deepEqual(validateResult(dry), []);
  assert.equal(dry.measurement.dry_run, true);
  assert.match(dry.measurement.r16, /dry run/);
  assert.equal(buildMeasureRecord(base()).measurement.dry_run, undefined);
});

test("P2-T2f: a compact copy re-serialises the same content and records both sha256", () => {
  const source = `${JSON.stringify({ a: [1, 2, { b: "x" }], c: 0.1 }, null, 2)}\n`;
  const copy = compactCopy(source);
  assert.deepEqual(JSON.parse(copy.text), JSON.parse(source));
  assert.ok(copy.text.length < source.length);
  assert.match(copy.source_sha256, /^[0-9a-f]{64}$/);
  assert.match(copy.copy_sha256, /^[0-9a-f]{64}$/);
  assert.notEqual(copy.source_sha256, copy.copy_sha256);
});
