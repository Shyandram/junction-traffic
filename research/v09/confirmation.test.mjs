// v0.9 Task 16b: confirmation round 1 on synthetic inputs (no field clip, no day): the K-520 label, the K-507 reasons, the pooled single-engine error,
// the 2 delta trigger, the frozen parameter file, the site geometry of A02, and the data guard of the runner source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { loadLockedProtocol } from "../../parity/protocol.mjs";
import { CYCLE_METRICS, PRIMARY, k520Label, insufficiencyReasons, pooledErrors, twoDeltaTrigger } from "./confirmation.mjs";
import { A02_OFFSET, CONFIRMATION_CLIPS, IN_SAMPLE_CLIPS, assertA02Geometry, junctionOverride } from "./confirmation-run.mjs";
import { FREEZE_KEYS, buildFrozen, loadFrozen } from "./frozen-params.mjs";
import { loadBase } from "./closed-loop-fit.mjs";
import { loadParamSet, sha256Of } from "./param-set-v1.mjs";

const read = name => JSON.parse(readFileSync(new URL(`./results/${name}`, import.meta.url), "utf8"));

test("v09 t16b K-520 labels: the four cases, theta = 0 counts as <= 0, reasons force insufficient_data", () => {
  assert.equal(k520Label({ theta: -0.1, upper: 0.05, delta: 0.1 }).label, "pass");
  assert.equal(k520Label({ theta: 0, upper: 0.1, delta: 0.1 }).label, "pass"); // U <= delta, theta <= 0
  assert.equal(k520Label({ theta: 0.02, upper: 0.08, delta: 0.1 }).label, "equivalent-within-δ");
  assert.equal(k520Label({ theta: 0.02, upper: 0.3, delta: 0.1 }).label, "worse");
  const wide = k520Label({ theta: -0.05, upper: 0.3, delta: 0.1 });
  assert.equal(wide.label, "insufficient_data");
  assert.match(wide.sublabel, /區間過寬/);
  assert.equal(k520Label({ theta: -1, upper: 0, delta: 1, reasons: ["usable blocks < 2 (A02-01:1)"] }).label, "insufficient_data");
  assert.equal(k520Label({ theta: null, upper: 0, delta: 1 }).label, "insufficient_data");
  assert.equal(k520Label({ theta: 1, upper: 2, delta: null }).label, "insufficient_data");
});

test("v09 t16b K-507 reasons: blocks, null draws, missing numbers, cycles, events", () => {
  const row = { metric: "headway_w1_s", usable_by_clip: { a: 5, b: 5 }, draws: 10000, null_draws: 0, point: 0.1, interval: [0, 0.2], delta: 0.16 };
  const counts = { cycles_by_clip: { a: 6, b: 8 }, events: 90 };
  assert.deepEqual(insufficiencyReasons(row, counts), []);
  assert.match(insufficiencyReasons({ ...row, usable_by_clip: { a: 1, b: 5 } }, counts).join(";"), /usable blocks < 2 \(a:1\)/);
  assert.match(insufficiencyReasons({ ...row, null_draws: 501 }, counts).join(";"), /null draws 501\/10000/);
  assert.deepEqual(insufficiencyReasons({ ...row, null_draws: 500 }, counts), []); // exactly 5% is allowed
  assert.match(insufficiencyReasons({ ...row, delta: null }, counts).join(";"), /missing/);
  assert.match(insufficiencyReasons(row, { cycles_by_clip: { a: 4, b: 8 }, events: 90 }).join(";"), /complete cycles < 5 \(a:4\)/);
  assert.match(insufficiencyReasons(row, { ...counts, events: 29 }).join(";"), /field events 29 < 30/);
  // A non-cycle metric ignores the cycle floor; lead has no event floor (events null).
  const trip = { ...row, metric: "travel_time_mae_s" };
  assert.deepEqual(insufficiencyReasons(trip, { cycles_by_clip: { a: 1, b: 1 }, events: 60 }), []);
  assert.deepEqual(insufficiencyReasons({ ...row, metric: "lead_mae_s" }, { cycles_by_clip: { a: 5, b: 5 }, events: null }), []);
  assert.deepEqual(CYCLE_METRICS.toSorted(), ["headway_w1_s", "lead_mae_s", "sub_half_second_share"]);
  assert.equal(PRIMARY.length, 6);
});

test("v09 t16b the 2 delta trigger compares the gap with twice the locked delta per metric", () => {
  const deltas = { a: 0.1, b: 0.2, c: null };
  const result = twoDeltaTrigger({ a: 1, b: 1, c: 1 }, { a: 1.19, b: 1.5, c: 2 }, deltas, ["a", "b", "c"]);
  assert.equal(result.rows[0].exceeds_two_delta, false); // 0.19 < 0.2
  assert.equal(result.rows[1].exceeds_two_delta, true); // 0.5 > 0.4
  assert.equal(result.rows[2].exceeds_two_delta, null); // no delta: undecidable, reported
  assert.equal(result.triggered, true);
  assert.deepEqual(result.undecidable, ["c"]);
  assert.equal(twoDeltaTrigger({ a: 1 }, { a: 0.5 }, { a: 0.1 }, ["a"]).triggered, false); // better than in-sample is not a trigger
});

const trip = (id, entry, exit) => ({ agent_id: id, type: "car", entry_s: entry, exit_s: exit });
const window = (start, car) => ({ start_s: start, car, motorcycle: 0 });
const runOf = (clip, seed, trips, windows) => ({ engine: "x", clip, site: "A03", seed, cycles: [], exit_windows: windows, trips, admissions: [] });

test("v09 t16b pooled single-engine error equals the hand computation on two synthetic clips and two seeds", () => {
  const field = clip => runOf(clip, null, [trip("t1", 0, 10), trip("t2", 0, 20)], [window(0, 4), window(120, 6)]);
  const fields = [field("A03-01"), field("A03-02")];
  const model = (clip, seed, offset, flow) => runOf(clip, seed, [trip("t1", 0, 10 + offset), trip("t2", 0, 20 + 2 * offset)], [window(0, flow), window(120, flow)]);
  const runs = [model("A03-01", 42, 1, 4), model("A03-01", 43, 3, 6), model("A03-02", 42, 1, 4), model("A03-02", 43, 3, 6)];
  const units = { travel_time_mae_s: { unit: "trip" }, exit_flow_wape_car: { unit: "cycle_super_block" } };
  const errors = pooledErrors(fields, runs, units, ["travel_time_mae_s", "exit_flow_wape_car"]);
  // travel: per clip per seed |1| and |2| (seed 42), |3| and |6| (seed 43): mean over 2 clips x 2 seeds x 2 trips = (1+2+3+6)/4 = 3
  assert.ok(Math.abs(errors.travel_time_mae_s - 3) < 1e-12);
  // flow: field windows 4 and 6 per clip (sum 20 over two clips); seed 42 model 4,4: |0|+|2| per clip; seed 43 model 6,6: |2|+|0| per clip
  // absolute = 2 seeds x 2 clips x 2 = 8; WAPE = 8 / (2 seeds x 20) = 0.2
  assert.ok(Math.abs(errors.exit_flow_wape_car - 0.2) < 1e-12);
  // The seeds must agree between clips.
  assert.throws(() => pooledErrors(fields, runs.slice(0, 3), units, ["travel_time_mae_s"]), /seeds differ/);
});

test("v09 t16b the frozen parameter file equals the T16a candidate table rows, ranked by AMIT f only, and is marked fitted-but-not-identified", () => {
  const frozen = loadFrozen();
  assert.equal(frozen.status, "frozen");
  const candidates = read("frozen-candidates-v1.json");
  const identifiability = read("identifiability.json");
  const paramSet = loadParamSet();
  const rebuilt = buildFrozen({ candidates, identifiability, paramSet, paramSetFileSha256: frozen.junction.parameter_set.file_sha256 });
  assert.deepEqual(rebuilt, frozen);
  for (const engine of ["junction", "sumo"]) {
    const row = candidates[engine].table.find(r => r.key === FREEZE_KEYS[engine]);
    assert.deepEqual(frozen[engine].x, row.x);
    assert.equal(frozen[engine].x_sha256, sha256Of(row.x));
    assert.equal(frozen[engine].amit_f_in_sample, Math.min(...candidates[engine].table.map(r => r.amit_f)));
    assert.equal(frozen[engine].identifiability.label, "fitted but not identified");
    assert.equal(Object.keys(frozen[engine].values).length, frozen[engine].columns.length);
  }
  assert.equal(frozen.junction.candidate_key, "restart-1-rank-1");
  assert.equal(frozen.sumo.candidate_key, "restart-2-rank-1");
  assert.equal(frozen.not_identified.label, "fitted but not identified");
  assert.match(frozen.decision.ankeng, /report-only/);
  assert.match(candidates.status, /frozen-params-v1/);
  // The freeze rule refuses a point that is not the AMIT-only minimum.
  const swapped = structuredClone(candidates);
  swapped.junction.table.find(r => r.key === "restart-1-rank-1").amit_f = 99;
  assert.throws(() => buildFrozen({ candidates: swapped, identifiability, paramSet, paramSetFileSha256: "x" }), /not the smallest AMIT f/);
});

test("v09 t16b A02 carries the protocol's site geometry (no stop-line offset); A03 keeps the parameter set's offset; the fitted setback is the frozen value", () => {
  const protocol = loadLockedProtocol();
  assertA02Geometry(protocol); // throws when E2 S3 site_offset_m.A02 differs from the registered { car: 0, motorcycle: 0 }
  const frozen = loadFrozen();
  const base = loadBase(read("direct-start.json"));
  const a02 = junctionOverride(base, frozen.junction.x, { clip: "A02-01", seed: 42, r0: { following: "leader-braking-v1" } });
  const a03 = junctionOverride(base, frozen.junction.x, { clip: "A03-01", seed: 42, r0: { following: "leader-braking-v1" } });
  assert.deepEqual(a02.behaviour.signal_stop.offset_m, A02_OFFSET);
  assert.deepEqual(a03.behaviour.signal_stop.offset_m, base.closed_loop_behaviour.signal_stop.offset_m);
  assert.notDeepEqual(a03.behaviour.signal_stop.offset_m, A02_OFFSET);
  assert.equal(a02.behaviour.signal_stop.setback_m, frozen.junction.values.setback_m);
  assert.equal(a03.behaviour.signal_stop.setback_m, frozen.junction.values.setback_m);
  assert.notDeepEqual(a02.behaviour.start_response.distance_m, undefined);
  assert.deepEqual(a02.behaviour_set, junctionOverride(base, frozen.junction.x, { clip: "A02-02", seed: 42, r0: {} }).behaviour_set); // the behaviour set depends on the seed, not the clip
});

test("v09 t16b the runner names only the registered clips and days (A02 confirmation, A03 in-sample, two development Ankeng days)", () => {
  assert.deepEqual(CONFIRMATION_CLIPS, ["A02-01", "A02-02", "A02-03"]);
  assert.deepEqual(IN_SAMPLE_CLIPS, ["A03-01", "A03-02", "A03-03"]);
  const forbidden = /A0[146]-\d|NGSIM|I-80|US-101|2025-05|202505|zhubei|external_check|ankeng-2025-0[1-3]/i;
  for (const file of ["confirmation-run.mjs", "confirmation.mjs", "frozen-params.mjs"]) {
    const text = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    assert.equal(forbidden.test(text), false, `${file} names data it must not read: ${text.match(forbidden)?.[0]}`);
  }
});
