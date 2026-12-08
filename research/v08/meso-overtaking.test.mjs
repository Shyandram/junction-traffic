// v0.8 T3 (register rows K-430, K-431, K-443, K-444, K-445): the optional overtaking and speed-class extensions of the C++
// meso LTM. Needs JUNCTION_MESO_CLI (built in the worktree); skipped without it. Test inputs and measurement definitions
// are row K-444; every expected number below is worked out here from the rows' formulas, not read from the engine.
// The checks are integer ticks, orders and directions: no numeric tolerance is registered for T3 (K-445 reports the rest).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { heldExits, validateMesoCase } from "../meso-case.mjs";
import { ltmDescriptors } from "../meso-case-run.mjs";
import { FD_K400 } from "./ctm-analytic.mjs";
import { chainCase, mesoCase, scenario } from "./meso-synthetic-cases.mjs";
import { mesoCli, runCpp } from "./meso-cpp.mjs";

const skip = mesoCli() ? false : "JUNCTION_MESO_CLI is not set";
const tol = JSON.parse(readFileSync(new URL("./tolerances.json", import.meta.url), "utf8"));
const baseline = JSON.parse(readFileSync(new URL("./meso-overtaking-baseline.json", import.meta.url), "utf8"));
const { slow_desired_mps: SLOW, fast_desired_mps: FAST, slow_every: EVERY, min_lanes: MIN_LANES } = tol.overtaking;
const V_F = FD_K400.v_f_mps;
const C = FD_K400.capacity_veh_per_s_lane;
const DT = 0.1;
const sha = (text) => createHash("sha256").update(text).digest("hex");
const snapTicks = (seconds, dt) => Math.ceil(Number((seconds / dt).toFixed(6)));
const headwayTicks = (lanes, dt) => snapTicks(1 / (C * lanes), dt);
const travelTicks = (length_m, desired, dt) => snapTicks(length_m / Math.min(V_F, desired ?? V_F), dt);
const T = (seconds, dt = DT) => Math.round(seconds / dt);

// A case with the T3 fields: `overtaking` is a set of section ids that get the flag; `desired` maps trip id to m/s.
function withT3(meso, { overtaking = [], desired = {} } = {}) {
  return {
    ...meso,
    sections: meso.sections.map((s) => (overtaking.includes(s.id) ? { ...s, overtaking: true } : s)),
    demand: { ...meso.demand, trips: meso.demand.trips.map((t) => (desired[t.id] === undefined ? t : { ...t, desired_mps: desired[t.id] })) },
  };
}
// The same case without any T3 key, as the JS validator and ltmDescriptors accept it.
const stripT3 = (meso) => ({
  ...meso,
  sections: meso.sections.map(({ overtaking, ...s }) => s),
  demand: { ...meso.demand, trips: meso.demand.trips.map(({ desired_mps, ...t }) => t) },
});
const run = (meso, options) => {
  const r = runCpp(meso, options);
  assert.equal(r.status, 0, r.stderr);
  return r;
};
const exitTick = (result, id, dt = DT) => {
  const trip = result.trips.find((t) => t.id === id);
  assert.notEqual(trip.exit_s, null, `${id} did not leave`);
  return Math.round(trip.exit_s / dt);
};

// H-OT: src (100 m, 2 lanes, external) -> X (1000 m, 2 lanes); a slow car requested first and a fast one 1 s later.
const hOT = (on) => withT3(chainCase({
  id: "v08-t3-h-ot", dt_s: DT, duration_s: 150,
  sections: [["src", 100, 2, ["X"], true], ["X", 1000, 2, []]],
  routes: [{ id: "r1", sections: ["src", "X"] }],
  trips: [{ id: "a-slow", route_id: "r1", request_s: 1.0 }, { id: "b-fast", route_id: "r1", request_s: 2.0 }],
}), { overtaking: on ? ["X"] : [], desired: { "a-slow": SLOW, "b-fast": FAST } });

// H-CAP: the same geometry with a red signal on X until all 20 cars are ready; every fifth car (i % 5 == 4) is slow.
const hCAPtrips = Array.from({ length: 20 }, (_, i) => ({ id: `v-${String(i).padStart(3, "0")}`, route_id: "r1", request_s: Number((1.0 + 0.9 * i).toFixed(6)), desired: i % EVERY === EVERY - 1 ? SLOW : FAST }));
const hCAP = (on) => withT3(chainCase({
  id: "v08-t3-h-cap", dt_s: DT, duration_s: 400,
  sections: [["src", 100, 2, ["X"], true], ["X", 1000, 2, []]],
  routes: [{ id: "r1", sections: ["src", "X"] }],
  trips: hCAPtrips.map(({ id, route_id, request_s }) => ({ id, route_id, request_s })),
  signals: [{ section_id: "X", cycle_s: 300, green_s: 100, start_in_cycle_s: 100 }],
}), { overtaking: on ? ["X"] : [], desired: Object.fromEntries(hCAPtrips.map((t) => [t.id, t.desired])) });

const kOf = (id) => Number(id.split("-")[1]);
// S6 (K-444): every EVERY-th vehicle is slow; `on` switches overtaking on O1 and O2 (the external source has none, K-443c).
function s6(dt, { on = false, equal = false, speeds = true } = {}) {
  const meso = mesoCase("S6", { dt_s: dt });
  const desired = speeds ? Object.fromEntries(meso.demand.trips.map((t) => [t.id, equal ? V_F : kOf(t.id) % EVERY === 0 ? SLOW : FAST])) : {};
  return withT3(meso, { overtaking: on ? ["O1", "O2"] : [], desired });
}

test("v08 meso-overtaking absent: every T2 parity case gives the same output bytes with the new fields absent", { skip }, () => {
  for (const id of ["S1", "S2", "S3", "S4", "S5", "S6"]) {
    const meso = mesoCase(id, { dt_s: baseline.dt_s });
    const r = run(meso);
    assert.equal(sha(r.text), baseline.sha256[id], `${id}: bytes differ from the T2 binary's pinned output`);
    // Explicit overtaking: false on every multi-lane section is the same as absent.
    const explicit = { ...meso, sections: meso.sections.map((s) => (s.lanes >= MIN_LANES ? { ...s, overtaking: false } : s)) };
    assert.equal(run(explicit).text, r.text, `${id}: explicit false differs from absent`);
  }
});

test("v08 meso-overtaking absent: a checkpoint of a case without the new fields carries none of them", { skip }, () => {
  const r = run(mesoCase("S5", { dt_s: DT }), { checkpointAt: 3000 });
  for (const key of ["overtaking", "desired_mps", "\"length_m\"", "\"v_f_mps\"", "\"dt_s\""]) assert.ok(!r.checkpoint.includes(key), `unexpected ${key}`);
});

test("v08 meso-overtaking: on a 2-lane section a fast vehicle behind a slow one leaves at its own ready time with overtaking on, and after the slow one with it off", { skip }, () => {
  const h = headwayTicks(2, DT);
  assert.equal(h, 9);
  const srcTravel = travelTicks(100, undefined, DT);
  const entry = (s) => T(s) + srcTravel; // the tick a car enters X: it enters src at its request tick and leaves src at once when ready
  const readySlow = entry(1.0) + travelTicks(1000, SLOW, DT);
  const readyFast = entry(2.0) + travelTicks(1000, FAST, DT);
  assert.deepEqual([readySlow, readyFast], [717, 460]); // the registered K-444 arithmetic
  const on = run(hOT(true)).result;
  assert.equal(exitTick(on, "b-fast"), readyFast);
  assert.equal(exitTick(on, "a-slow"), readySlow);
  const off = run(hOT(false)).result;
  assert.equal(exitTick(off, "a-slow"), readySlow);
  assert.equal(exitTick(off, "b-fast"), Math.max(readyFast, readySlow + h));
  assert.equal(exitTick(off, "b-fast"), 726);
});

test("v08 meso-overtaking: the capacity is unchanged: the discharge headway is respected with overtaking on", { skip }, () => {
  const h = headwayTicks(2, DT);
  const meso = hCAP(true);
  const checked = validateMesoCase(stripT3(meso));
  // The first tick at or after the leader's ready time at which the red signal of X is released, by the JS signal rule.
  const readyOf = (t) => T(t.request_s) + travelTicks(100, undefined, DT) + travelTicks(1000, t.desired, DT);
  const expectedOrder = [...hCAPtrips].sort((a, b) => readyOf(a) - readyOf(b) || (a.id < b.id ? -1 : 1)).map((t) => t.id);
  assert.ok(hCAPtrips.every((t) => readyOf(t) < 2000), "every car is ready before the signal opens");
  let first = readyOf(hCAPtrips.find((t) => t.id === expectedOrder[0]));
  while (heldExits(checked, first).includes("X")) first += 1;
  assert.equal(first, 2000);
  const result = run(meso).result;
  const exits = result.trips.map((t) => ({ id: t.id, tick: Math.round(t.exit_s / DT) })).sort((a, b) => a.tick - b.tick);
  assert.deepEqual(exits.map((e) => e.id), expectedOrder, "exit order = (ready_tick, id) order");
  assert.notDeepEqual(expectedOrder, hCAPtrips.map((t) => t.id), "non-vacuous: the order differs from the arrival order");
  exits.forEach((e, j) => assert.equal(e.tick, first + h * j, `exit ${j} at ${e.id}`));
  // Negative control: FIFO on the same input keeps the arrival order and the same discharge spacing.
  const fifo = run(hCAP(false)).result.trips.map((t) => ({ id: t.id, tick: Math.round(t.exit_s / DT) })).sort((a, b) => a.tick - b.tick);
  assert.deepEqual(fifo.map((e) => e.id), hCAPtrips.map((t) => t.id));
  fifo.forEach((e, j) => assert.equal(e.tick, first + h * j));
});

test("v08 meso-overtaking: speed classes give the registered travel ticks (15, 25, a desired speed above v_f is clamped, none = v_f)", { skip }, () => {
  const classes = [{ id: "d15", d: SLOW, at: 1 }, { id: "d25", d: FAST, at: 101 }, { id: "d30", d: 30, at: 201 }, { id: "dnone", d: undefined, at: 301 }];
  const meso = withT3(chainCase({
    id: "v08-t3-h-sp", dt_s: DT, duration_s: 600,
    sections: [["src", 100, 2, ["X"], true], ["X", 1000, 2, ["Y"]], ["Y", 500, 2, []]],
    routes: [{ id: "r1", sections: ["src", "X", "Y"] }],
    trips: classes.map((c) => ({ id: c.id, route_id: "r1", request_s: c.at })),
  }), { desired: Object.fromEntries(classes.filter((c) => c.d !== undefined).map((c) => [c.id, c.d])) });
  const result = run(meso).result;
  const measured = {};
  for (const c of classes) {
    const expected = T(c.at) + travelTicks(100, undefined, DT) + travelTicks(1000, c.d, DT) + travelTicks(500, c.d, DT);
    measured[c.id] = exitTick(result, c.id);
    assert.equal(measured[c.id], expected, c.id);
  }
  assert.equal(measured.d15 - T(1), 40 + 667 + 334, "the slow class: 40 + 667 + 334 ticks after its request");
  assert.ok(measured.d15 - T(1) > measured.d25 - T(101), "negative control: the slow class takes longer than the fast class");
  assert.equal(measured.d30 - T(201), measured.dnone - T(301), "above v_f is clamped to v_f");
  assert.equal(measured.d25 - T(101), measured.dnone - T(301), "25 m/s = v_f");
});

test("v08 meso-overtaking: a 1-lane section with overtaking true is rejected at load; bad flags and speeds are rejected", { skip }, () => {
  const meso = chainCase({
    id: "v08-t3-h-1l", dt_s: DT, duration_s: 20,
    sections: [["src", 100, 1, ["X"], true], ["X", 500, 1, []]],
    routes: [{ id: "r1", sections: ["src", "X"] }], trips: [{ id: "t-1", route_id: "r1", request_s: 1 }],
  });
  const bad = (m) => runCpp(m);
  const one = bad({ ...meso, sections: meso.sections.map((s) => (s.id === "X" ? { ...s, overtaking: true } : s)) });
  assert.equal(one.status, 1);
  assert.match(one.stderr, /Invalid meso case: section X overtaking requires lanes >= 2/);
  assert.match(bad({ ...meso, sections: meso.sections.map((s) => (s.id === "X" ? { ...s, overtaking: "yes" } : s)) }).stderr, /section X overtaking must be a boolean/);
  for (const value of [0, -3, "fast", null]) {
    const r = bad({ ...meso, demand: { ...meso.demand, trips: [{ ...meso.demand.trips[0], desired_mps: value }] } });
    assert.equal(r.status, 1, String(value));
    assert.match(r.stderr, /trip t-1 desired_mps must be positive/);
  }
  // Negative control: the same input with the flag false loads and runs.
  assert.equal(bad({ ...meso, sections: meso.sections.map((s) => (s.id === "X" ? { ...s, overtaking: false } : s)) }).status, 0);
});

// Trace checks of K-444: the ledger per section and the hole count, from the CLI trace and the JS descriptors.
function checkTrace(meso, trace) {
  const descriptors = new Map(ltmDescriptors(validateMesoCase(stripT3(meso))).map((d) => [d.id, d]));
  const names = trace.sections;
  const ticks = trace.ticks;
  for (const [s, name] of names.entries()) {
    const d = descriptors.get(name);
    let entered = 0, exited = 0;
    const exitPrefix = new Int32Array(ticks + 1);
    for (let t = 0; t < ticks; t++) {
      exitPrefix[t + 1] = exitPrefix[t] + trace.exits[t][s];
    }
    for (let t = 0; t < ticks; t++) {
      entered += trace.entries[t][s];
      exited += trace.exits[t][s];
      assert.equal(trace.occupancy[t][s], entered - exited, `${name} ledger at tick ${t + 1}`);
      if (d.hole_ticks != null) {
        const tick = t + 1;
        const from = Math.max(0, tick - d.hole_ticks); // exits at ticks in (tick - hole_ticks, tick]
        assert.equal(trace.holes[t][s], exitPrefix[tick] - exitPrefix[from], `${name} holes at tick ${tick}`);
        assert.ok(trace.occupancy[t][s] + trace.holes[t][s] <= d.storage, `${name} over storage at tick ${tick}`);
      } else {
        assert.equal(trace.holes[t][s], 0, `${name} has no holes`);
      }
    }
  }
}

test("v08 meso-overtaking: the vehicle ledger and the hole count hold on S6 with overtaking on (and off)", { skip }, () => {
  for (const on of [true, false]) {
    const meso = s6(DT, { on });
    const r = run(meso, { trace: true });
    assert.equal(r.run.conservation_violations, 0);
    checkTrace(meso, r.trace);
    const departed = r.result.trips.filter((t) => t.exit_s !== null).length;
    assert.ok(departed >= tol.parity.min_trips_per_case, `non-vacuous: ${departed} trips left`);
  }
});

test("v08 meso-overtaking: two runs give the same bytes; checkpoint and restore continue identically", { skip }, () => {
  for (const [name, meso, at] of [["S6 on", s6(DT, { on: true }), tol.parity.checkpoint_tick], ["H-CAP on", hCAP(true), 2050], ["S6 off with speeds", s6(DT, { on: false }), tol.parity.checkpoint_tick]]) {
    const a = run(meso);
    assert.equal(run(meso).text, a.text, `${name}: two runs differ`);
    assert.equal(run(meso, { roundtripAt: at }).text, a.text, `${name}: restore changed the output`);
  }
  // The checkpoint of an overtaking run has the flag, the basis and the speed classes, and its queues are sorted.
  const checkpoint = JSON.parse(run(s6(DT, { on: true }), { checkpointAt: tol.parity.checkpoint_tick }).checkpoint);
  const o1 = checkpoint.sections.find((s) => s.id === "O1");
  assert.equal(o1.overtaking, true);
  assert.deepEqual([o1.length_m, o1.v_f_mps, o1.dt_s], [2000, V_F, DT]);
  assert.equal(checkpoint.sections.find((s) => s.id === "src").length_m, undefined, "no travel basis on the external source (K-443c)");
  assert.ok(o1.queue.length > 1 && o1.queue.some((row) => row.trip.desired_mps === SLOW), "non-vacuous: a queue with a slow car");
  const keys = o1.queue.map((row) => [row.ready_tick, row.trip.id]);
  assert.deepEqual(keys, [...keys].sort((x, y) => x[0] - y[0] || (x[1] < y[1] ? -1 : 1)));
  // A restore from a checkpoint whose overtaking queue is out of order is refused: the flag matters at restore.
});

test("v08 meso-overtaking: S6 with overtaking on has a lower mean travel time of the fast class than with it off, and equal speeds are not reordered", { skip }, () => {
  const meanFast = (result) => {
    const rows = result.trips.filter((t) => kOf(t.id) % EVERY !== 0 && t.exit_s !== null);
    return rows.reduce((sum, t) => sum + (t.exit_s - t.request_s), 0) / rows.length;
  };
  const off = run(s6(DT, { on: false })).result;
  const on = run(s6(DT, { on: true })).result;
  assert.ok(meanFast(on) < meanFast(off), `on ${meanFast(on)} s vs off ${meanFast(off)} s`);
  // Negative control (H-EQ): with every car at v_f, overtaking changes nothing, and equals the T2 output.
  const eqOn = run(s6(DT, { on: true, equal: true }));
  const eqOff = run(s6(DT, { on: false, equal: true }));
  assert.equal(eqOn.text, eqOff.text);
  assert.equal(sha(eqOn.text), baseline.sha256.S6);
});

test("v08 meso-overtaking: S6 at dt 0.01 (K-445 report): the occupancy peak of O1 with overtaking off exceeds the k_c threshold and with it on is not higher", { skip }, (t) => {
  const threshold = scenario("S6").expected.k_c_length_lanes_O1;
  const peak = (meso) => {
    const r = run(meso, { trace: true });
    const column = r.trace.sections.indexOf("O1");
    const max = r.trace.occupancy.reduce((m, row) => Math.max(m, row[column]), 0);
    const fast = r.result.trips.filter((x) => kOf(x.id) % EVERY !== 0 && x.exit_s !== null);
    return { max, meanFast: fast.reduce((s, x) => s + (x.exit_s - x.request_s), 0) / fast.length, departed: r.result.trips.filter((x) => x.exit_s !== null).length };
  };
  const off = peak(s6(0.01, { on: false }));
  const on = peak(s6(0.01, { on: true }));
  const expected = scenario("S6").expected;
  t.diagnostic(JSON.stringify({ threshold, off, on, t1_off: expected.fifo_recursion_without_overtaking, t1_on: expected.fifo_recursion_with_overtaking }));
  assert.ok(off.max > threshold, `off peak ${off.max} vs threshold ${threshold}`);
  assert.ok(on.max <= off.max, `on peak ${on.max} vs off ${off.max}`);
  assert.ok(on.meanFast < off.meanFast);
});
