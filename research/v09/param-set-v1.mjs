// v0.9 Task 13: assembles parameter set v1 from the direct-estimate results (research/v09/results/direct-*.json).
// What goes in follows rules register T13-2 and T13-15: an F1 or F1-lite cell is written with its fit tag; an F2 value is a library-v2 centre with
// the tag [假設] and a note naming the source row; a quantity the data cannot identify has no entry (the core then keeps the class table value).
//
//   node research/v09/param-set-v1.mjs --write      writes research/v09/results/param-set-v1.json (with its sha256)
//   node research/v09/param-set-v1.mjs --check      verifies the stored file equals what the results produce
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { priorFor } from "../../library/v2.js";
import { startOptions } from "../../parity/amit-run.mjs";
import { START_RULE_CONSTANTS } from "../amit-signal-motion.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const RESULTS = join(HERE, "results");
export const PARAM_SET_PATH = join(RESULTS, "param-set-v1.json");
export const MODEL_VERSION = "v09-param-set-v1";
const read = name => JSON.parse(readFileSync(join(RESULTS, name), "utf8"));

/** Canonical JSON: keys sorted at every level, no whitespace. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
export const sha256Of = value => createHash("sha256").update(canonical(value)).digest("hex");

const MIN_TWO_PARAMETER = 30; // K-519

/** The corridor entries (compileParameterSet input). */
export function buildEntries(following) {
  const entries = [];
  const s0 = following.s0.motorcycle;
  // N-001 s0 (library name `gap`), motorcycle: observed stopped-pair gap, a two-parameter cell (n >= 30). The lognormal's median is the geometric mean.
  if (s0.n >= MIN_TWO_PARAMETER) {
    entries.push({ engine: "corridor", quantity: "gap", level: "class", key: "motorcycle", median: s0.log.median, sigma: s0.log.sigma_log, inventory: ["C-04", "N-001"],
      tag: "fit:T13-s0-motorcycle",
      note: `T13-7: observed stopped-pair bumper gap, A03-01..03 (calibration), n = ${s0.n} stop events; sample median ${s0.median_m.toFixed(3)} m, 95% interval of the median [${s0.interval_95.lo.toFixed(3)}, ${s0.interval_95.hi.toFixed(3)}]; sigma is the total log spread of the events (individual spread plus measurement noise)` });
  }
  // N-004 comfort deceleration (T13-18): the observed deceleration of approaches to a stop, never a capability source. n >= 30: two parameters;
  // 10 to 29: the location only (sigma 0: no upper-level scale exists); under 10: no entry.
  for (const type of ["car", "motorcycle"]) {
    const c = following.comfort_decel?.[type];
    if (!c || c.n < 10) continue;
    entries.push({ engine: "corridor", quantity: "comfort_decel_mps2", level: "class", key: type, median: c.n >= MIN_TWO_PARAMETER ? c.log.median : c.median_mps2,
      sigma: c.n >= MIN_TWO_PARAMETER ? c.log.sigma_log : 0, inventory: ["C-02", "N-004"], tag: `fit:T13-comfort-${type}`,
      note: `T13-18: mean deceleration of the braking phase of first stops at the signal (observed choice, not capability), A03-01..03, n = ${c.n}; median ${c.median_mps2.toFixed(3)} m/s^2, quartiles [${c.quartiles.map(v => v.toFixed(2)).join(", ")}], 95% interval of the median [${c.interval_95.lo.toFixed(2)}, ${c.interval_95.hi.toFixed(2)}]${c.n >= MIN_TWO_PARAMETER ? "" : "; location only, sigma 0 (n < 30)"}` });
  }
  // F2: library-v2 centres of the cells with a source on the engine's definition (T13-12, T13-13). a: mean 0-to-v full throttle; b: v^2/2s.
  for (const [cls, q, quantity] of [["car", "a", "acceleration"], ["car", "b", "max_decel_mps2"], ["bus", "a", "acceleration"], ["bus", "b", "max_decel_mps2"]]) {
    const prior = priorFor(cls, q);
    const wanted = q === "a" ? "mean_0_to_v_full_throttle" : "v2s";
    if (prior.outcome !== "sourced" || prior.basis !== wanted) continue;
    entries.push({ engine: "corridor", quantity, level: "class", key: cls, median: prior.centre, sigma: 0, inventory: [q === "a" ? "C-05" : "C-01", "N-001"], tag: "[假設]",
      note: `T13-12/13 F2: library-v2 centre ${prior.centre} (range ${prior.lo} to ${prior.hi}, basis ${prior.basis}, row ${prior.rowId}); not fitted, point mass` });
  }
  return entries;
}

/** The T11 closed_loop.behaviour blocks that do not depend on the site. */
export function buildBlocks(stop, start) {
  const pooled = stop.pooled;
  return {
    signal_stop: { offset_m: { ...stop.site_offset_m.A03 }, setback_m: Math.max(0, pooled.median_m),
      _note: "offset_m is site geometry (marking file, G15 S3); setback_m is the pooled (car and motorcycle, n = " + pooled.n + ") median residual, F1-lite (T13-4)" },
    start_response: { mode: "lognormal-position-v1", cells: Object.fromEntries(Object.entries(start.cells).map(([cell, row]) => [cell, { quantiles_s: row.quantiles_s }])), step_s: start.step_s,
      _note: "distance_m and trigger.jitter_m are per site (G15 startOptions); use startResponseBlock(paramSet, clip, seed)" },
  };
}

export function buildParamSet() {
  const following = read("direct-following.json");
  const stop = read("direct-stop.json");
  const start = read("direct-start.json");
  const body = {
    schema: "v09-param-set-v1",
    modelVersion: MODEL_VERSION,
    entries: buildEntries(following),
    closed_loop_behaviour: buildBlocks(stop, start),
    site_overrides: {},
    not_written: [
      { quantity: "headway_s (N-002, N-003)", reason: "not identified from A03 under the registered selection (F2): car pairs 3, motorcycle pairs 27 (< 30); open-loop T at a grid bound or with a profile that is flat; the engine keeps the scenario's leader_headway_s", see: "direct-following.json classes.*.pooled_T, pair_T" },
      { quantity: "desired_speed_factor (N-009)", reason: "A03: the registered sample is signal-approach speed, not desired speed (T13-10a); Ankeng: the scenario's desired speed is the VD lane-minute speed itself, so the centre is 1 by construction, and the tunnel has no free-flow lane-minute on 2025-04-14", see: "direct-following.json speed_factor, direct-ankeng.json" },
      { quantity: "gap (s0), car", reason: "n = " + following.s0.car.n + " stop events from one clip (< 30, and no upper-level scale): F2; the engine keeps 1.7 m (library-v2 Chennai centre 1.464 is down-weighted, controller ruling)", see: "direct-following.json s0.car" },
      { quantity: "acceleration (N-001 a), motorcycle and others", reason: "no source on the engine's definition and T13-12 does not estimate a: the class table value stays (no source, to be overridden by the fit)" },
      { quantity: "max_decel_mps2 (N-001 b), motorcycle and others", reason: "library-v2 motorcycle range is rider-achieved, not v2s; articulated centre is steady-state; neither is mixed into the v2s basis (T13-13)" },
      { quantity: "comfort_decel_mps2 (N-004), cells with n < 10", reason: "separate from the braking capability (D14, D15); the capability sources (v2s, MFDD) are never its prior (T13-13, T13-18)" },
      { quantity: "yellow decision (N-022)", reason: "OFF for fitting: literature prior only, F2 (controller note, T12)" },
    ],
  };
  return { ...body, sha256: sha256Of(body) };
}

/**
 * The closed_loop.behaviour.start_response block (research/v09 T11) for one AMIT clip: the fitted cells with the clip's start window and the
 * site's standing jitter (parity/amit-run.mjs startOptions, as G15's R2 translation) at the fit's frame interval.
 */
export function startResponseBlock(paramSet, clip, seed, startRule = null) {
  // v0.9 T23: a holdout site has no per-site fixture, so the caller states { jitter_m, window_m } (absent: the fixtures, as before).
  const { jitter_m: jitter, window_m: window } = startRule ?? startOptions({ count: 1 }, clip);
  const { cells, step_s: interval } = paramSet.closed_loop_behaviour.start_response;
  return { mode: "lognormal-position-v1", seed, distance_m: window,
    trigger: { rule: "confirmed-onset-v1", min_step_m: START_RULE_CONSTANTS.min_step_m, min_intervals: START_RULE_CONSTANTS.min_intervals, interval_s: interval, jitter_m: jitter },
    cells: structuredClone(cells) };
}

export function signalStopBlock(paramSet) {
  const { offset_m: offset, setback_m: setback } = paramSet.closed_loop_behaviour.signal_stop;
  return { setback_m: setback, offset_m: { ...offset } };
}

export function loadParamSet(path = PARAM_SET_PATH) { return JSON.parse(readFileSync(path, "utf8")); }
export function verifyParamSet(paramSet) {
  const { sha256, ...body } = paramSet;
  return sha256 === sha256Of(body);
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const set = buildParamSet();
  if (process.argv.includes("--write")) { writeFileSync(PARAM_SET_PATH, `${JSON.stringify(set, null, 2)}\n`); console.log(JSON.stringify({ written: PARAM_SET_PATH, sha256: set.sha256, entries: set.entries.length })); }
  else if (process.argv.includes("--check")) {
    const stored = loadParamSet();
    const same = canonical(stored) === canonical(set);
    console.log(JSON.stringify({ equal: same, sha256: stored.sha256 }));
    process.exit(same ? 0 : 1);
  } else process.stdout.write(`${JSON.stringify(set, null, 2)}\n`);
}
