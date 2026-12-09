// v0.9 T15b: the travel-time decomposition on synthetic run records (no clip, no day).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { STAGES, aggregate, averageTree, classify, contributions, decomposeCell, delayCascade, speedDeficit, stopCrossings } from "./travel-time-diagnosis.mjs";

const trip = (id, type, entry, exit) => ({ agent_id: id, type, entry_s: entry, exit_s: exit });
const cycle = (start, crossings) => ({ green_start_ns: start * 1e9, coverage: "complete", crossings: crossings.map(([agent_id, t_s]) => ({ agent_id, type: "car", t_s, channel: 0 })) });
const adm = (id, request, spawn, admitted, field) => ({ agent_id: id, type: "car", request_s: request, spawn_s: spawn, requested_mps: 10, admitted_mps: admitted, field_entry_mps: field });

function fixture() {
  const fieldRun = { trips: [trip("a", "car", 10, 20), trip("b", "motorcycle", 30, 40), trip("c", "car", 50, 62), trip("d", "car", 70, null)],
    cycles: [cycle(100, [["a", -85], ["b", -75], ["c", -53]])] };
  // a: stop at 15 (field), sim stop at 25 -> sim S1 = 12 vs field 5; b and c in the model
  const run = { trips: [trip("a", "car", 11, 31), trip("b", "motorcycle", 31, 43), trip("c", "car", 50, null)],
    admissions: [adm("a", 10, 11, 2, 10), adm("b", 30, 30, 10, 10), adm("c", 50, 50, 10, 10), adm("d", 70, null, null, 10)],
    cycles: [cycle(100, [["a", -75], ["b", -71]])] };
  return { fieldRun, run };
}

test("v09 t15b stop crossings are absolute times and the first crossing wins", () => {
  const { run } = fixture();
  assert.equal(stopCrossings(run).get("a"), 25);
  assert.equal(stopCrossings({ cycles: [cycle(0, [["x", 1]]), cycle(10, [["x", 1]])] }).get("x"), 1);
});

test("v09 t15b the matched set follows travelError and unmatched trips are counted by reason", () => {
  const { fieldRun, run } = fixture();
  const cell = decomposeCell({ run, fieldRun, stepS: 0.1 });
  assert.equal(cell.field_trips, 3); // d has no finite field time
  assert.equal(cell.matched, 2); // c did not exit
  assert.deepEqual(cell.unmatched, { not_admitted: 0, no_entry_crossing: 0, not_exited: 1 });
  assert.equal(cell.total.mae, 6);
  assert.equal(cell.total.bias, 6);
});

test("v09 t15b the components add up to the trip error and the shares to one", () => {
  const { fieldRun, run } = fixture();
  const cell = decomposeCell({ run, fieldRun, stepS: 0.1 });
  const d = cell.decomposition.floor_1;
  assert.equal(d.n, 2);
  const abs = d.abs.b + d.abs.c + d.abs.d;
  const sq = d.sq.b + d.sq.c + d.sq.d;
  assert.ok(Math.abs(abs - d.mae) < 1e-12, "abs contributions sum to MAE");
  assert.ok(Math.abs(sq - d.mean_sq) < 1e-12, "squared contributions sum to the mean square");
  // trip a: speed deficit 12 * (1/2 - 1/10) = 4.8 s
  assert.ok(Math.abs(speedDeficit(2, 10) - 4.8) < 1e-12);
  assert.equal(speedDeficit(0, 10, 12, 1), 12 * (1 - 0.1));
});

test("v09 t15b the strata split by admission and type", () => {
  const { fieldRun, run } = fixture();
  const cell = decomposeCell({ run, fieldRun, stepS: 0.1 });
  assert.equal(cell.by_admission.delayed.n, 1);
  assert.equal(cell.by_admission.on_time.n, 1);
  assert.equal(cell.by_type.car.n, 1);
  assert.equal(cell.by_type.motorcycle.n, 1);
  assert.equal(cell.by_admission.delayed.mean_admitted_mps, 2);
});

test("v09 t15b the registered classification and averaging", () => {
  const pooled = { abs: { b: 0.6, c: 0.3, d: 0.1 }, sq: { b: 0.7, c: 0.2, d: 0.1 } };
  const clips = [{ abs: { b: 0.5, c: 0.4, d: 0.1 } }, { abs: { b: 0.6, c: 0.3, d: 0.1 } }];
  assert.equal(classify("b", pooled, clips), "main cause");
  assert.equal(classify("c", pooled, clips), "important");
  assert.equal(classify("d", pooled, clips), "minor");
  assert.equal(classify("b", pooled, [{ abs: { b: 0.4, c: 0.5, d: 0.1 } }]), "largest but not main cause");
  assert.deepEqual(averageTree([{ a: 1, n: { x: 2 } }, { a: 3, n: { x: null } }]), { a: 2, n: { x: 2 } });
  const { fieldRun, run } = fixture();
  const out = aggregate([{ clip: "X", seed: 1, cell: decomposeCell({ run, fieldRun, stepS: 0.1 }) }]);
  assert.ok(Math.abs(Object.values(out.pooled.shares.floor_1.abs).reduce((s, v) => s + v, 0) - 1) < 1e-12);
  assert.ok(["main cause", "important", "minor", "largest but not main cause", "largest but minor"].includes(out.verdict_by_component.b));
});

test("v09 t15b registered stages use only the existing admission switches and no data names beyond the calibration clips", () => {
  assert.deepEqual(STAGES.decomposition, [["P0", null], ["P1", null]]);
  assert.deepEqual(STAGES.upstream.map(([, , set]) => set), ["upstream", "upstream", "upstream", "upstream"]);
  assert.deepEqual(STAGES.contrast.map(([, m]) => m).sort(), ["demand-speed-v1", "demand-speed-v1", "field-replay-oracle-v1"]);
  const source = readFileSync(new URL("./travel-time-diagnosis.mjs", import.meta.url), "utf8");
  for (const name of ["A01", "A02", "A04", "A05", "A06", "ankeng", "holdout", "external"]) assert.ok(!source.includes(name), `source names ${name}`);
});

test("v09 t15b the lag identity e = e_req - a holds trip by trip and its shares sum to one", () => {
  const { fieldRun, run } = fixture();
  const cell = decomposeCell({ run, fieldRun, stepS: 0.1 });
  const id = cell.lag_identity;
  assert.equal(id.n, 2);
  assert.ok(Math.abs(id.abs.a + id.abs.req - id.mae) < 1e-12);
  assert.ok(Math.abs(id.sq.a + id.sq.req - id.mean_sq) < 1e-12);
  assert.equal(cell.by_field_time.le_10s.n + cell.by_field_time.gt_10s.n, 2);
  // trip a: requested at 10, entered at 11 -> a = 1; T_sim 20 vs T_field 10 -> e = 10, e_req = 11
  assert.equal(cell.by_admission.delayed.mean_a_s, 1);
  assert.equal(cell.by_admission.delayed.mean_e_req_s, 11);
});

test("v09 t15b the delay cascade counts the share delayed after a delayed and after an on-time request", () => {
  const rows = [adm("p", 0, 0, 10, 10), adm("q", 10, 15, 3, 10), adm("r", 20, 28, 3, 10), adm("s", 30, 30, 10, 10), adm("t", 40, null, null, 10)];
  const c = delayCascade(rows, 0.1);
  // pairs (prev -> next): p on-time -> q delayed; q delayed -> r delayed; r delayed -> s on-time; s on-time -> t delayed
  assert.deepEqual([c.n_after_on_time, c.n_after_delayed], [2, 2]);
  assert.equal(c.p_delayed_after_on_time, 1);
  assert.equal(c.p_delayed_after_delayed, 0.5);
});
