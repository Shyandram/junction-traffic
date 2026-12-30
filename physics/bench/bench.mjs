// Mechanics bench: runs the four physics check scripts and the development field cases, and compares each result with
// physics/bench/locks.mjs. Shared by the node tests and the catalog runner (physics/bench/run.mjs).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { LEGACY } from "../../library/data/legacy.js";
import { cases as esvCases, impact as esvImpact } from "../../research/engine-field-rear-impact.mjs";
import { brake } from "../../research/engine-field-braking.mjs";
import { loadMeasured, rigidImpact, score, tests as nhtsaTests } from "../../research/engine-field-nhtsa-rear.mjs";
import { CAR_FRONT_TESTS, leaveOneOut, logRms, scoreCarFront } from "../crush-fit.mjs";
import { LIBRARY } from "../../library/index.js";
import { nativeCore } from "../native-core.js";
import { BRAKING_WET_RANGE_M, FIELD_LOCKS, SCRIPT_LOCKS } from "./locks.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const nativeLoaded = Boolean(nativeCore);

// EV5 archive directory for NHTSA 8550 (development only). Override with JUNCTION_NHTSA_REAR_DIR.
export const nhtsaRearDir = () => process.env.JUNCTION_NHTSA_REAR_DIR
  ?? join(ROOT, ".junction-env", "data", "physics-validation", "nhtsa-rear");

const sha256 = path => createHash("sha256").update(readFileSync(join(ROOT, path))).digest("hex");

// One check script in a child process (same env, so the same native core). Returns { sha256, rows, exitCode }.
export function runCheckScript(script) {
  const out = spawnSync(process.execPath, [join(ROOT, script)], { cwd: ROOT, encoding: "utf8", env: process.env,
    maxBuffer: 64 << 20 });
  if (out.error) throw out.error;
  const rows = out.stdout.split("\n").filter(line => /^[✓✗≈] /.test(line)).map(line => {
    const mark = line[0], rest = line.slice(2);
    // ≈ lines read "≈ <label>  resting-contact difference: …"; ✓/✗ lines "<mark> <label>  <detail>".
    const cut = rest.indexOf("  ");
    const label = cut < 0 ? rest : rest.slice(0, cut);
    return { label, status: mark === "✓" ? "pass" : mark === "✗" ? "fail" : "approx", detail: cut < 0 ? "" : rest.slice(cut).trim() };
  });
  return { sha256: sha256(script), rows, exitCode: out.status, stderr: out.stderr.slice(-2000) };
}

// The development field cases. Each row: { label, ok, value, detail }.
export function fieldCases() {
  const rows = [];

  // NCAP frontal crush (physics/crush-fit.test.mjs:32, :34).
  const legacyFront = LEGACY.physics_damage.types.car.values.front;
  const sedan = field => LIBRARY.value(LIBRARY.resolve("car.sedan"), field);
  const legacy = logRms(scoreCarFront(CAR_FRONT_TESTS, { A: legacyFront[0], B: legacyFront[1] }));
  const loo = logRms(leaveOneOut(CAR_FRONT_TESTS));
  const shipped = logRms(scoreCarFront(CAR_FRONT_TESTS, { A: sedan("crush_front_a_npm"), B: sedan("crush_front_b_npm2") }));
  rows.push({ label: FIELD_LOCKS[0].label, ok: loo <= legacy, value: { loo_log_rms: loo, legacy_log_rms: legacy } });
  rows.push({ label: FIELD_LOCKS[1].label, ok: shipped <= legacy, value: { shipped_log_rms: shipped, legacy_log_rms: legacy } });

  // ESV-285 OW3759, existing e = 0.15, equal masses.
  const ow = esvImpact(esvCases.find(row => row.id === "OW3759"), 0.15, 1);
  rows.push({ label: FIELD_LOCKS[2].label, ok: ow.within_delta_v_threshold,
    value: { delta_v_kmh: ow.delta_v_kmh, error_kmh: ow.error_kmh, threshold_kmh: ow.threshold_kmh } });

  // NHTSA 8550, existing e = 0.15 rigid impulse. Only the development archive is read.
  const dir = nhtsaRearDir();
  const test = nhtsaTests.find(row => row.id === 8550);
  if (existsSync(join(dir, "8550-ev.zip"))) {
    const measured = loadMeasured(dir, test);
    const model = rigidImpact(test, 0.15);
    for (const role of ["striker", "target"]) {
      const scored = score(measured[role], model[role]);
      rows.push({ label: `nhtsa 8550 ${role}: Δv within max(1 km/h, 10 %)`, ok: scored.within_delta_v_threshold,
        value: { measured_delta_v_kph: measured[role].area * 3.6, model_delta_v_kph: scored.delta_v_kph,
          error_kph: scored.delta_v_error_kph, threshold_kph: scored.delta_v_threshold_kph,
          measured_central_90_ms: measured[role].central_90_ms } });
    }
  } else {
    for (const role of ["striker", "target"]) {
      rows.push({ label: `nhtsa 8550 ${role}: Δv within max(1 km/h, 10 %)`, ok: null, detail: `no archive in ${dir}` });
    }
  }

  // NHTSA DOT HS 808 874 braking (research/engine-field-braking.mjs inputs).
  const [low, high] = BRAKING_WET_RANGE_M;
  for (const [vehicle, mass] of [["Neon", 1234], ["Taurus", 1710], ["Town Car", 1941]]) {
    for (const model of ["regulated", "legacy"]) {
      const wet = brake(vehicle, mass, "wet", 0.66, model);
      const dry = brake(vehicle, mass, "dry", 0.86, model);
      rows.push({ label: `braking ${vehicle} wet ${model} ABS: 47–71 m`, ok: wet.stop_distance_m >= low && wet.stop_distance_m <= high,
        value: { wet_stop_distance_m: wet.stop_distance_m, dry_stop_distance_m: dry.stop_distance_m } });
    }
  }
  return rows;
}

// Compare observed rows with a lock list. A mismatch is a status that differs from `expect` (an "unstable" row never
// mismatches). Returns { results, mismatches, missing, extra }.
export function compare(lockRows, observed) {
  const byLabel = new Map(observed.map(row => [row.label, row]));
  const results = lockRows.map(lock => {
    const seen = byLabel.get(lock.label);
    let status = !seen ? "missing" : seen.status ?? (seen.ok === null ? "no-data" : seen.ok ? "pass" : "fail");
    // A retired limit gives no verdict: the value stays, and whether it exceeds the old limit is recorded.
    const retired = lock.expect === "retired" && (status === "pass" || status === "fail");
    const exceeds = retired ? status === "fail" : undefined;
    if (retired) status = "retired";
    const expected = lock.expect === "known-fail" ? "fail" : lock.expect;
    // No data (the NHTSA archive is not on this host) is reported, not a mismatch.
    const matches = status === "no-data" || status === "retired" || (lock.expect === "unstable" ? status !== "missing" : status === expected);
    return { ...lock, status, matches, value: seen?.value, detail: seen?.detail, ...(retired && { exceeds_retired_limit: exceeds }) };
  });
  const locked = new Set(lockRows.map(row => row.label));
  return { results, mismatches: results.filter(row => !row.matches), extra: observed.filter(row => !locked.has(row.label)).map(row => row.label) };
}

// The whole bench: every script and the field cases, compared with the locks.
export function runBench() {
  const scripts = SCRIPT_LOCKS.map(lock => {
    const run = runCheckScript(lock.script);
    return { script: lock.script, sha256_matches: run.sha256 === lock.sha256, exit_code: run.exitCode, stderr: run.stderr,
      ...compare(lock.checks, run.rows) };
  });
  const field = compare(FIELD_LOCKS, fieldCases());
  return { native_core: nativeLoaded, scripts, field };
}

// Counts over a bench report. "approx" rows are not checks (the script prints them as ≈ notes).
export function summarize(report) {
  const rows = [...report.scripts.flatMap(script => script.results), ...report.field.results].filter(row => row.expect !== "approx" && row.expect !== "retired");
  return {
    checks: rows.length,
    passed: rows.filter(row => row.status === "pass").length,
    failed: rows.filter(row => row.status === "fail").length,
    no_data: rows.filter(row => row.status === "no-data").length,
    js_only: rows.filter(row => row.layer.startsWith("js-only")).length,
    native: rows.filter(row => row.layer === "native").length,
    known_failures: rows.filter(row => row.expect === "known-fail" || (row.expect === "unstable" && row.status === "fail")).length,
    unexpected: rows.filter(row => !row.matches).length
      + report.scripts.filter(script => !script.sha256_matches || script.extra.length).length,
  };
}
