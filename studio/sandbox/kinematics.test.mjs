// G26 rear-axle kinematics: module tests (plan Tasks 3, 4, 6). Geometry (G26-D5, D6, D7, D11), the integrator and the
// envelopes, on synthetic paths and single vehicles.
import assert from "node:assert/strict";
import test from "node:test";
import { LIBRARY } from "../../library/index.js";
import { DT, LATERAL, SandboxWorld, SWING_HOLDS } from "./engine.js";
import { bodyCorners, createKinState, G, headingReach, kinStep, leadingBoundMax, minPathRadius, outlinePoints, outlineRange, predictLateral, projectExtended,
  naturalLog, recoveryLanding, settleKappaTol, settleVdTol, sweepAhead, staticSwing, steadyEnvelope, stepTolerance, trailingBound, trailingValid, turnOutward, vehicleGeometry } from "./kinematics.js";
import { RoutePath } from "./path.js";
import { buildVariantTable, VEHICLE } from "./profiles.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

const kindOf = type => type === "motorcycle" ? "motorcycle" : "other";
const libraryWidth = variant => LIBRARY.value(LIBRARY.resolve(variant), "width_m");
// The geometry of one body: bodyLength = length, not a fallback, ratio from LATERAL.
const geomOf = (type, variant, length, width = libraryWidth(variant), fallback = false) =>
  vehicleGeometry({ type, variant, fallback, length, bodyLength: length, width }, { ratio: LATERAL.ratio[kindOf(type)] });
const near = (actual, expected, tolerance = 5e-4) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} vs ${expected}`);

const R = g => 1 / g.kappaMax;
test("legacy turning radius of the rear axle (§3.7 table, G26-D6 c′)", () => {
  near(R(geomOf("heavy_vehicle", "heavy_vehicle.rigid_truck", 11.105)), 9.399);
  near(R(geomOf("bus", "bus.city", 11.98, 2.49)), 8.545);
  near(R(geomOf("car", "car.sedan", 4.63)), 3.947);
  near(R(geomOf("motorcycle", "motorcycle.scooter", 1.8)), 2.288);
  assert.equal(geomOf("car", "car.sedan", 4.63).kappaMax, Math.sin(0.6) / (Math.cos(0.6) * 2.7));
});

test("steering presets by physicsType (P16)", () => {
  const steer = g => [g.maxSteer, g.steerRate];
  assert.deepEqual(steer(geomOf("car", "car.sedan", 4.63)), [0.6, 0.9]);
  assert.deepEqual(steer(geomOf("car", "car.van", 4.165)), [0.6, 0.9], "car.van runs on the car preset, not the physics van preset");
  assert.deepEqual(steer(geomOf("motorcycle", "motorcycle.scooter", 1.8)), [0.5, 1.4]);
  assert.deepEqual(steer(geomOf("heavy_vehicle", "heavy_vehicle.rigid_truck", 11.105)), [0.6, 0.6]);
  assert.deepEqual(steer(vehicleGeometry({ type: "articulated_vehicle", variant: "articulated_vehicle.semi_trailer", length: 16.5, bodyLength: 16.5, width: 2.55 },
    { ratio: LATERAL.ratio.other })), [0.6, 0.6]);
  assert.deepEqual(steer(geomOf("bus", "bus.city", 11.98, 2.49)), [0.62, 0.6]);
  assert.equal(geomOf("car", "car.van", 4.165).steeringSource, "preset:car");
});

test("D5 (a): symmetric overhangs where the library has none; library values where it has them", () => {
  const sedan = geomOf("car", "car.sedan", 4.63);
  near(sedan.overhangFront, 0.965); near(sedan.overhangRear, 0.965);
  assert.equal(sedan.overhangSource, "symmetric-assumed");
  const scooter = geomOf("motorcycle", "motorcycle.scooter", 1.8);
  near(scooter.overhangFront, 0.275); near(scooter.overhangRear, 0.275);
  const truck = geomOf("heavy_vehicle", "heavy_vehicle.rigid_truck", 11.105);
  near(truck.overhangFront, 1.28); near(truck.overhangRear, 3.395);
  assert.equal(truck.overhangSource, "library");
  const ambulance = geomOf("car", "car.ambulance", 5.304);
  near(ambulance.overhangFront, 0.906); near(ambulance.overhangRear, 0.998);
  assert.equal(ambulance.overhangSource, "library");
});

test("D7 (a): class mode and length jitter scale the donor's geometry", () => {
  const heavy = vehicleGeometry({ type: "heavy_vehicle", length: 10.5, bodyLength: 10.5, width: 2.5 }, { ratio: LATERAL.ratio.other });
  near(heavy.wheelbase, 6.080); near(heavy.overhangFront, 1.210); near(heavy.overhangRear, 3.210);
  assert.equal(heavy.donor, "heavy_vehicle.rigid_truck");
  near(vehicleGeometry({ type: "car", length: 4.5, bodyLength: 4.5, width: 1.85 }, { ratio: LATERAL.ratio.other }).wheelbase, 2.624);
  near(vehicleGeometry({ type: "motorcycle", length: 1.95, bodyLength: 1.95, width: 0.75 }, { ratio: LATERAL.ratio.motorcycle }).wheelbase, 1.354);
  near(vehicleGeometry({ type: "heavy_vehicle", variant: "heavy_vehicle.rigid_truck", length: 11.105 * 1.03, bodyLength: 11.105, width: 2.5 },
    { ratio: LATERAL.ratio.other }).wheelbase, 6.623);
  const garbage = vehicleGeometry({ type: "heavy_vehicle", variant: "heavy_vehicle.garbage_truck", fallback: true, length: 10.5, bodyLength: 10.5, width: 2.5 },
    { ratio: LATERAL.ratio.other });
  assert.equal(garbage.donor, "heavy_vehicle.rigid_truck");
  near(garbage.wheelbase, 6.080);
});

test("D11 (a): the semi-trailer borrows rigid_truck scaled to 16.5 m", () => {
  const semi = vehicleGeometry({ type: "articulated_vehicle", variant: "articulated_vehicle.semi_trailer", length: 16.5, bodyLength: 16.5, width: 2.55 },
    { ratio: LATERAL.ratio.other });
  near(semi.wheelbase, 9.554); near(semi.overhangFront, 1.902); near(semi.overhangRear, 5.044); near(R(semi), 13.965);
  assert.equal(semi.donor, "heavy_vehicle.rigid_truck");
});

test("every sandbox body has consistent geometry", () => {
  const bodies = [];
  for (const [type, row] of Object.entries(VEHICLE)) if (type !== "pedestrian" && type !== "obstacle") bodies.push({ type, length: row.length, width: row.width });
  const table = buildVariantTable();
  for (const type of ["car", "motorcycle", "heavy_vehicle", "articulated_vehicle"]) {
    for (const body of table[type].bodies) bodies.push({ type, variant: body.id, fallback: body.fallback, length: body.length, width: body.width });
  }
  assert.ok(bodies.length >= 18, `${bodies.length} bodies`);
  for (const body of bodies) {
    const g = vehicleGeometry({ ...body, bodyLength: body.length }, { ratio: LATERAL.ratio[kindOf(body.type)] });
    const tag = `${body.type} ${body.variant ?? "class"}`;
    assert.ok(Math.abs(g.wheelbase + g.overhangFront + g.overhangRear - g.length) <= 0.05 * g.length, tag); // library/schema.js:313-316
    assert.ok(g.overhangFront >= 0 && g.overhangRear >= 0, tag);
    assert.ok(g.centre > 0 && g.kappaMax > 0, tag);
  }
});

test("flag off: no kin/geom keys and no report; flag on: every spawned vehicle has both, static obstacles and pedestrians none (P22)", () => {
  const run = (id, extra) => {
    const scene = SCENARIOS.find(item => item.id === id);
    const w = new SandboxWorld(scene, settingsFor(scene, { seed: 7, maxFrames: 0, ...extra }));
    const seen = { vehicles: 0, statics: 0, pedestrians: 0 };
    for (let i = 0; i < 30 / DT; i++) {
      w.step({ observe: false });
      for (const a of w.agents.values()) {
        if (a.static) { seen.statics++; assert.ok(!("kin" in a) && !("geom" in a), a.id); continue; }
        seen.vehicles++;
        if (extra.kinematics === "rear-axle") assert.ok(a.kin && a.geom, a.id); else assert.ok(!("kin" in a) && !("geom" in a), a.id);
      }
      for (const p of w.pedestrians.values()) { seen.pedestrians++; assert.ok(!("kin" in p) && !("geom" in p), p.id); }
    }
    return { w, seen };
  };
  const off = run("junction", {});
  assert.equal(off.w.kinematicsReport(), null);
  assert.equal(off.w.rearAxle, false);
  const on = run("junction", { kinematics: "rear-axle" });
  assert.ok(on.seen.vehicles > 0 && on.seen.pedestrians > 0);
  assert.equal(on.w.rearAxle, true);
  assert.equal(typeof on.w.kinematicsReport(), "object");
  const obstacle = run("obstacle", { kinematics: "rear-axle" });
  assert.ok(obstacle.seen.statics > 0 && obstacle.seen.vehicles > 0);
  assert.equal(run("junction", { kinematics: "other" }).w.rearAxle, false, "any other value means off");
});

// --- Task 4: the integrator (G26-D1, D3, D4, D15, D16, D18, D19) ------------------------------------------------

const STRAIGHT = new RoutePath([[0, 0, 0], [400, 0, 0]], [{ kind: "lane", id: "t", s0: 0, s1: Infinity, lane: { width_m: 4.5 } }]);
const junctionWorld = () => {
  const scene = SCENARIOS.find(item => item.id === "junction");
  return new SandboxWorld(scene, settingsFor(scene, { seed: 1, maxFrames: 0, demandScale: 0, pedestrianScale: 0 }));
};
const NORTH_RIGHT = (() => { const w = junctionWorld(), m = w.movements.get("north-right"); return w.route([m.incoming_lane_id, m.outgoing_lane_id]).path; })();
const NR_START = 95; // 11.8 m before the movement (north-in ends at 106.8 m), so the runs cover the turn
const FOUR = {
  truck: geomOf("heavy_vehicle", "heavy_vehicle.rigid_truck", 11.105),
  bus: geomOf("bus", "bus.city", 11.98, 2.49),
  car: geomOf("car", "car.sedan", 4.63),
  scooter: geomOf("motorcycle", "motorcycle.scooter", 1.8),
};
// One run of kinStep at a constant speed: returns the per-step records { kin (a copy), out, before (a copy) }.
function drive(geom, path, { s = 20, d = 0, dTarget, v, steps, shuffle = false, mu = Infinity, each }) {
  const kin = createKinState(geom, path, s, d);
  const kind = kindOf(geom.type);
  for (let i = 0; i < steps; i++) {
    const before = { ...kin };
    const out = kinStep(kin, geom, { path, lat: LATERAL, kind, vAvg: v, vNew: v, dTarget, shuffle, mu, dt: DT });
    each?.(kin, out, before, i);
  }
  return kin;
}
const dSteps = seconds => Math.round(seconds / DT);

// Whether the rear axle at (x, y) lies in the outside fan of an interior vertex of `path` (P26): beyond the end of the
// segment before the vertex and before the start of the one after it, i.e. outside both segments' normal strips, near it.
function inVertexFan(path, x, y) {
  const pts = path.points;
  for (let i = 0; i + 2 < pts.length; i++) {
    const [a, b, c] = [pts[i], pts[i + 1], pts[i + 2]];
    const t1 = ((x - a[0]) * (b[0] - a[0]) + (y - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) * (b[0] - a[0]) + (b[1] - a[1]) * (b[1] - a[1]));
    const t2 = ((x - b[0]) * (c[0] - b[0]) + (y - b[1]) * (c[1] - b[1])) / ((c[0] - b[0]) * (c[0] - b[0]) + (c[1] - b[1]) * (c[1] - b[1]));
    if (t1 > 1 && t2 < 0) return true;
  }
  return false;
}

test("no slip: the rear axle moves only along its heading (shuffle off)", t => {
  // The rear axle rebuilt from the re-projected state (M17): p = offsetPose(sR, eR), heading θe + segment yaw. Ruling P26:
  // asserted at 1e-9 on every step except those with the rear in a vertex's outside fan (and the step after one), where
  // no (s, d) maps back to the point; those steps are counted, and the counts are asserted so the exclusion cannot grow.
  const fans = {};
  for (const [name, path, dTarget] of [["straight", STRAIGHT, 1], ["north-right +1", NORTH_RIGHT, 1], ["north-right −1", NORTH_RIGHT, -1]]) {
    let fanSteps = 0, worst = 0, worstFan = 0, previousFan = false;
    const rebuild = kin => { const p = path.offsetPose(kin.sR, kin.eR); return [p.x, p.y, kin.thetaE + p.yaw]; };
    drive(FOUR.car, path, { s: path === STRAIGHT ? 20 : NR_START, dTarget, v: 2, steps: 400, each: (kin, out, before) => {
      const [x0, y0] = rebuild(before), [x1, y1, heading] = rebuild(kin);
      const slip = Math.abs((x1 - x0) * -Math.sin(heading) + (y1 - y0) * Math.cos(heading));
      // The integrator's own property (review M1), on every step, fan steps included: the stored world-frame rear axle.
      const worldSlip = Math.abs((kin.x - before.x) * -Math.sin(kin.theta) + (kin.y - before.y) * Math.cos(kin.theta));
      assert.ok(worldSlip <= 1e-12, `${name}: world-frame slip ${worldSlip}`);
      const fan = inVertexFan(path, kin.x, kin.y);
      if (fan || previousFan) { fanSteps++; worstFan = Math.max(worstFan, slip); } else worst = Math.max(worst, slip);
      previousFan = fan;
    } });
    fans[name] = { fanSteps, worstFan, worst };
    assert.ok(worst <= 1e-9, `${name}: slip ${worst}`);
  }
  t.diagnostic(`fan steps (excluded, P26) ${JSON.stringify(fans)}`);
  assert.ok(fans["north-right +1"].fanSteps > 0, "the outside of the turn crosses vertex fans");
  assert.equal(fans["north-right −1"].fanSteps, 0);
  assert.equal(fans.straight.fanSteps, 0);
});

test("standing still: no motion, no turning, without shuffle", () => {
  const kin = createKinState(FOUR.car, STRAIGHT, 20, 0);
  const start = { x: kin.x, y: kin.y, theta: kin.theta };
  for (let i = 0; i < 100; i++) kinStep(kin, FOUR.car, { path: STRAIGHT, lat: LATERAL, kind: "other", vAvg: 0, vNew: 0, dTarget: 1, shuffle: false, mu: Infinity, dt: DT });
  assert.ok(Object.is(kin.x, start.x) && Object.is(kin.y, start.y) && Object.is(kin.theta, start.theta));
});

test("curvature and curvature-rate limits (§3.3)", () => {
  for (const geom of Object.values(FOUR)) for (const v of [2, 4]) for (const [path, s, dTarget] of [[STRAIGHT, 20, 1.5], [NORTH_RIGHT, NR_START, 0]]) {
    drive(geom, path, { s, dTarget, v, steps: dSteps(20), each: (kin, out, before) => {
      const l = geom.wheelbase;
      assert.ok(Math.abs(kin.kappa) <= geom.kappaMax, `${geom.type} ${v}`);
      assert.ok(Math.abs(kin.kappa - before.kappa) <= DT * geom.steerRate * (1 + l * l * before.kappa * before.kappa) / l + 1e-15, `${geom.type} ${v} rate`);
    } });
  }
});

test("grip and lean limits (G26-D18)", () => {
  for (const [path, s, dTarget] of [[STRAIGHT, 20, 2], [NORTH_RIGHT, NR_START, 0]]) {
    drive(FOUR.car, path, { s, dTarget, v: 8, mu: 0.3, steps: dSteps(10), each: kin => assert.ok(kin.vR * kin.vR * Math.abs(kin.kappa) <= 0.3 * G + 1e-9) });
    drive(FOUR.scooter, path, { s, dTarget, v: 6, steps: dSteps(10),
      each: kin => assert.ok(kin.vR * kin.vR * Math.abs(kin.kappa) <= G * Math.sin(0.6) / Math.cos(0.6) + 1e-9) });
  }
});

test("D4: the shuffle exception is translation toward the target only, recorded", () => {
  for (const geom of [FOUR.car, FOUR.scooter]) {
    const kind = kindOf(geom.type);
    let total = 0;
    const kin = drive(geom, STRAIGHT, { dTarget: 0.5, v: 0, shuffle: true, steps: 200, each: (k, out, before) => {
      assert.ok(out.shift >= 0 && out.shift <= LATERAL.shuffle[kind] * DT + 1e-15, `${out.shift}`);
      assert.ok(Object.is(k.theta, before.theta));
      total += out.shift;
    } });
    assert.ok(total > 0.4);
    assert.ok(Math.abs(total - kin.eR) < 1e-12, `${total} vs ${kin.eR}`);
    drive(geom, STRAIGHT, { dTarget: 0.5, v: 1, shuffle: true, steps: 200, each: (k, out, before) => {
      const excess = Math.max(0, Math.abs(k.vd) - LATERAL.ratio[kind] * 1);
      const expected = Math.sign(0.5 - before.eR) === Math.sign(k.vd) ? Math.sign(k.vd) * excess * DT : 0;
      assert.ok(Math.abs(out.shift - expected) <= 1e-15, `${geom.type} ${out.shift} vs ${expected}`);
    } });
  }
});

test("D19: overshoot within the step tolerance (pre-registered gate)", t => {
  const rows = [], failures = [];
  const cell = (name, geom, delta, v) => {
    let overshoot = 0, tolerance = 0, reversal = 0;
    drive(geom, STRAIGHT, { dTarget: delta, v, steps: dSteps(30), each: kin => {
      overshoot = Math.max(overshoot, kin.eR - delta);
      tolerance = Math.max(tolerance, stepTolerance(geom, kin.vR, kin.thetaE, kin.kappa, DT));
      reversal = Math.max(reversal, -kin.thetaE * 180 / Math.PI);
    } });
    return { name, delta, v, overshoot: +overshoot.toFixed(4), tolerance: +tolerance.toFixed(4), reversal_deg: +reversal.toFixed(2) };
  };
  for (const [name, geom] of Object.entries(FOUR)) for (const delta of [0.5, 1, 2]) for (const v of [1, 2, 4, 6]) {
    const row = cell(name, geom, delta, v);
    rows.push(row);
    if (row.overshoot > row.tolerance) failures.push(row);
  }
  const worst = rows.reduce((a, b) => b.overshoot > a.overshoot ? b : a);
  t.diagnostic(`D19 cells ${rows.length}, failing ${failures.length}; worst ${JSON.stringify(worst)} (spec §3.3: ≤ 0.12 m, bus.city 4 m/s 1 m; θe reversal ≤ 3.7°)`);
  t.diagnostic(`D19 rows ${JSON.stringify(rows)}`);
  // Outside the spec's 1–6 m/s grid (M6): reported, never asserted.
  const low = [];
  for (const [name, geom] of Object.entries(FOUR)) for (const delta of [0.5, 1, 2]) for (const v of [0.2, 0.3, 0.5]) low.push(cell(name, geom, delta, v));
  t.diagnostic(`D19 low speed (not asserted) exceeding ${low.filter(r => r.overshoot > r.tolerance).length}/${low.length}: ${JSON.stringify(low)}`);
  assert.deepEqual(failures, []);
});

test("reverse sidestep converges with the front swinging out (Review Focus 3)", () => {
  for (const geom of [FOUR.car, FOUR.truck]) {
    let tolerance = 0, frontOut = 0, rearIn = 0;
    const start = bodyCorners(geom, createKinState(geom, STRAIGHT, 300, 0));
    const kin = drive(geom, STRAIGHT, { s: 300, dTarget: 0.5, v: -1, steps: dSteps(30), each: k => {
      tolerance = Math.max(tolerance, stepTolerance(geom, k.vR, k.thetaE, k.kappa, DT));
      const [rearRight, frontRight] = bodyCorners(geom, k);
      frontOut = Math.max(frontOut, start[1][1] - frontRight[1]);
      rearIn = Math.max(rearIn, start[0][1] - rearRight[1]);
    } });
    assert.ok(Math.abs(kin.eR - 0.5) <= tolerance, `${geom.type} eR ${kin.eR}`);
    assert.ok(frontOut > 1e-3, `${geom.type} front out-swing ${frontOut}`);
    assert.ok(rearIn <= 1e-12, `${geom.type} rear ${rearIn}`);
  }
});

test("D16 rollout: h = 0.5 m agrees with h = 0.005 m within δ_step (P6)", t => {
  let worst = 0, pieces = 0, piecesLow = 0, cells = 0;
  const check = (geom, thetaE, kappa, v, kappaLim, low = false) => {
    const state = { eR: 0, thetaE, kappa, kappaFF: 0, kappaLim, kappaP: 0, vBar: v };
    const coarse = recoveryLanding(state, geom, 0.5), fine = recoveryLanding(state, geom, 0.005);
    const vR = Math.min(v / Math.cos(thetaE), v * Math.sqrt(1 + geom.ratio * geom.ratio));
    const tolerance = stepTolerance(geom, vR, thetaE, kappa, DT);
    const tag = `${geom.type} θe ${thetaE} κ ${kappa} v ${v}`;
    assert.equal(coarse.capped, false, tag); assert.equal(fine.capped, false, tag);
    assert.ok(Math.abs(coarse.landing - fine.landing) <= tolerance, `${tag}: ${coarse.landing} vs ${fine.landing} (${tolerance})`);
    worst = Math.max(worst, Math.abs(coarse.landing - fine.landing) / tolerance);
    if (low) piecesLow = Math.max(piecesLow, coarse.pieces); else pieces = Math.max(pieces, coarse.pieces);
    cells++;
  };
  for (const geom of Object.values(FOUR)) for (const deg of [5, 15, 25]) for (const k of [0, 0.5, -0.5]) for (const v of [0.5, 1, 2, 4]) {
    check(geom, deg * Math.PI / 180, k * geom.kappaMax, v, geom.kappaMax);
  }
  assert.equal(cells, 144);
  // Low grip (N2): κ_lim = μG/v_r².
  for (const geom of [FOUR.car, FOUR.truck]) for (const deg of [5, 15]) {
    const thetaE = deg * Math.PI / 180, v = 8.3, vR = Math.min(v / Math.cos(thetaE), v * Math.sqrt(1 + geom.ratio * geom.ratio));
    check(geom, thetaE, 0, v, Math.min(geom.kappaMax, 0.05 * G / (vR * vR)), true);
  }
  t.diagnostic(`worst |error|/tolerance ${worst.toFixed(3)} (review reference 0.74); max pieces per rollout ${pieces} over the 144 cells (reference ≤ 20), ${piecesLow} in the low-grip cells (no reference)`);
});

test("outlineRange skips side points on a straight window without changing the result (N3)", () => {
  for (const geom of Object.values(FOUR)) for (const deg of [0, 10, 25]) for (const eR of [0, 0.7]) {
    const thetaE = deg * Math.PI / 180;
    const kin = { ...createKinState(geom, STRAIGHT, 100, 0), x: 100 - geom.centre, y: eR, theta: thetaE, sR: 100 - geom.centre, eR, thetaE };
    const fast = outlineRange(geom, kin, STRAIGHT);
    let lo = Infinity, hi = -Infinity, sLo = Infinity, sHi = -Infinity;
    for (const [x, y] of outlinePoints(geom, kin)) {
      const p = projectExtended(STRAIGHT, x, y, kin.sR - geom.length, kin.sR + geom.length);
      lo = Math.min(lo, p.d); hi = Math.max(hi, p.d); sLo = Math.min(sLo, p.s); sHi = Math.max(sHi, p.s);
    }
    for (const [a, b] of [[fast.lo, lo], [fast.hi, hi], [fast.sLo, sLo], [fast.sHi, sHi]]) assert.ok(Math.abs(a - b) <= 1e-12, `${geom.type} ${deg} ${eR}`);
  }
});

test("projectExtended runs past a short last segment (P13)", () => {
  const path = new RoutePath([[0, 0, 0], [9, 0, 0], [10, 0, 0]], [{ kind: "lane", id: "t", s0: 0, s1: Infinity, lane: { width_m: 3.5 } }]);
  const ahead = projectExtended(path, 15, 0.5), behind = projectExtended(path, -4, -0.2);
  assert.ok(Math.abs(ahead.s - 15) < 1e-12 && Math.abs(ahead.d - 0.5) < 1e-12);
  assert.ok(Math.abs(behind.s + 4) < 1e-12 && Math.abs(behind.d + 0.2) < 1e-12);
});

// --- Task 6: envelopes and predictions (G26-D8, D21; §3.6, §3.7) ---------------------------------------------------

const deg = radians => radians * 180 / Math.PI;
const nearDeg = (radians, expected) => assert.ok(Math.abs(deg(radians) - expected) <= 0.01, `${deg(radians)}° vs ${expected}°`);
const CLASS = {
  car: vehicleGeometry({ type: "car", length: 4.5, bodyLength: 4.5, width: 1.85 }, { ratio: LATERAL.ratio.other }),
  heavy: vehicleGeometry({ type: "heavy_vehicle", length: 10.5, bodyLength: 10.5, width: 2.5 }, { ratio: LATERAL.ratio.other }),
  motorcycle: vehicleGeometry({ type: "motorcycle", length: 1.95, bodyLength: 1.95, width: 0.75 }, { ratio: LATERAL.ratio.motorcycle }),
};
const truckJitter = factor => vehicleGeometry({ type: "heavy_vehicle", variant: "heavy_vehicle.rigid_truck", length: 11.105 * factor, bodyLength: 11.105,
  width: libraryWidth("heavy_vehicle.rigid_truck") }, { ratio: LATERAL.ratio.other });
const SEMI = vehicleGeometry({ type: "articulated_vehicle", variant: "articulated_vehicle.semi_trailer", length: 16.5, bodyLength: 16.5, width: 2.55 },
  { ratio: LATERAL.ratio.other });
const PREDICT = (geom, shuffle = false) => ({ path: STRAIGHT, lat: LATERAL, kind: kindOf(geom.type), shuffle, mu: Infinity, dt: DT });

test("§3.6 closed-form trailing bound (ψ0 = 0)", () => {
  for (const [geom, cMax, psi] of [[FOUR.truck, 0.5281, 17.68], [FOUR.bus, 0.5412, 18.63], [FOUR.car, 0.0953, 11.28], [FOUR.scooter, 0.0143, 5.95]]) {
    const bound = trailingBound(geom, 0);
    near(bound.cMax, cMax); nearDeg(bound.psiStar, psi);
  }
  near(trailingBound(CLASS.car, 0).cMax, 0.0915); near(trailingBound(CLASS.heavy, 0).cMax, 0.4961); near(trailingBound(CLASS.motorcycle, 0).cMax, 0.0155);
  near(trailingBound(truckJitter(0.97), 0).cMax, 0.5105); near(trailingBound(truckJitter(1.03), 0).cMax, 0.5457);
  near(trailingBound(SEMI, 0).cMax, 0.8131);
  for (const geom of Object.values(FOUR)) {
    const { psiStar } = trailingBound(geom, 0);
    assert.equal(trailingBound(geom, psiStar).cMax, 0);
    assert.equal(trailingBound(geom, psiStar * 1.5).cMax, 0);
    const psi0 = psiStar / 2, A = geom.width / 2 + 1 / geom.kappaMax, o = geom.overhangRear;
    assert.ok(Math.abs(trailingBound(geom, psi0).cMax - (Math.sqrt(o * o + A * A) - (o * Math.sin(psi0) + A * Math.cos(psi0)))) <= 1e-12);
  }
});

test("§3.6 leading bound and centre-pivot static swing (report values)", () => {
  for (const [geom, oMax, psi, swing] of [[FOUR.truck, 2.268, 25.2, 2.243], [FOUR.bus, 2.826, 25.2, 2.430], [FOUR.car, 1.100, 25.2, 0.900],
    [FOUR.scooter, 0.409, 30.0, 0.453]]) {
    const lead = leadingBoundMax(geom);
    near(lead.oMax, oMax); assert.ok(Math.abs(deg(lead.psi) - psi) <= 0.05, `${geom.type} ${deg(lead.psi)}`);
    near(staticSwing(geom), swing);
  }
});

test("§3.7 steady envelopes and minimum path radii", () => {
  const near2 = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 0.005, `${actual} vs ${expected}`);
  const check = (geom, R, rows) => {
    for (const [point, [inner, outer]] of Object.entries(rows)) {
      const [a, b] = steadyEnvelope(geom, R, point);
      near2(a, inner); near2(b, outer);
    }
  };
  check(FOUR.truck, 12, { rear: [10.75, 15.33], front: [8.88, 13.75], "centre-tangent": [10.75, 14.37], "centre-kinematic": [10.55, 15.16] });
  check(FOUR.truck, 20, { rear: [18.75, 22.61], front: [17.69, 21.61], "centre-tangent": [18.75, 21.96], "centre-kinematic": [18.63, 22.50] });
  check(FOUR.bus, 12, { rear: [10.75, 15.92], front: [9.09, 14.56], "centre-tangent": [10.75, 14.54], "centre-kinematic": [10.45, 15.67] });
  check(FOUR.car, 12, { rear: [11.11, 13.40], front: [10.80, 13.11], "centre-tangent": [11.11, 13.10], "centre-kinematic": [11.03, 13.33] });
  for (const [geom, rear, centre, front] of [[FOUR.truck, 9.40, 9.64, 11.39], [FOUR.bus, 8.54, 8.96, 10.50], [FOUR.car, 3.95, 4.17, 4.78],
    [FOUR.scooter, 2.29, 2.37, 2.61]]) {
    const radius = minPathRadius(geom);
    near2(radius.rear, rear); near2(radius.centre, centre); near2(radius.front, front);
  }
  assert.equal(turnOutward(FOUR.truck, 0), 0);
  assert.ok(Math.abs(turnOutward(FOUR.truck, 1 / 12) - (steadyEnvelope(FOUR.truck, 12, "rear")[1] - 12 - FOUR.truck.width / 2)) <= 1e-9);
});

// R4 schedules (P15): directors.test.mjs:656-713, the same holds, brakes, review cases, seeded random pieces and creep.
const R4_SIZE = { truck: { a: 0.9, b: 1.9, bMax: 6 }, car: { a: 1.8, b: 2.4, bMax: 8 }, scooter: { a: 2.6, b: 3.2, bMax: 7 } }; // profiles.js VEHICLE, :46
function r4Schedules(size) {
  const list = [];
  const add = (label, make) => list.push({ label, make });
  for (const accel of [0, 0.5, 1.3 * size.a]) for (const hold of SWING_HOLDS) for (const brake of Number.isFinite(hold) ? [size.b, size.bMax] : [0])
    add(`a ${accel} for ${hold} s then −${brake}`, () => (time, v) => time < hold ? accel : v > 0 ? -brake : 0);
  for (const brake of [-2, -3, -4]) add(`review ${brake}`, () => (time, v) => time < 0.3 ? 0 : v > 0 ? brake : 0);
  for (const until of [0.5, 1, 1.5, 2, 2.4]) add(`creep ${until}`, () => {
    let gone = 0;
    return (time, v) => {
      const a = gone < until ? (gone += v * DT, v < 0.19 ? 0.5 : 0) : 2.6;
      return gone < until ? Math.min(a, (0.19 - v) / DT) : a;
    };
  });
  return list;
}
function r4Random(sizes) {
  let seed = 12345;
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const out = {};
  for (const [name, size] of Object.entries(sizes)) {
    const top = 1.3 * size.a;
    out[name] = Array.from({ length: 40 }, (_, i) => {
      const pieces = Array.from({ length: 40 }, () => -size.bMax + random() * (size.bMax + top));
      return { label: `random ${i}`, make: () => time => pieces[Math.min(39, Math.floor(time / 0.25))] };
    });
  }
  return out;
}
// The R4 start state: θe0 = atan2(vd0, max(|v0|, minV)), κ0 = 0, kin.vd = vd0 (spec §3.6 「由舊狀態換算起始狀態」).
function r4Start(geom, v0, vd0) {
  const kin = createKinState(geom, STRAIGHT, 20, 0);
  const thetaE = Math.atan2(vd0, Math.max(Math.abs(v0), LATERAL.minV));
  kin.theta = thetaE; kin.thetaE = thetaE; kin.vd = vd0;
  return kin;
}
// The leaving side (target 2.0 > 0: right, −y): 41 points along the long side and 10 across each end (swingActual).
function leavingOutline(geom) {
  const points = [], hw = geom.width / 2, span = geom.front + geom.overhangRear;
  for (let i = 0; i <= 40; i++) points.push([-geom.overhangRear + i * span / 40, -hw]);
  for (let i = 1; i <= 10; i++) points.push([-geom.overhangRear, -hw + i * geom.width / 10], [geom.front, -hw + i * geom.width / 10]);
  return points;
}
const lowest = (points, kin) => Math.min(...points.map(([u, w]) => kin.y + u * Math.sin(kin.theta) + w * Math.cos(kin.theta)));
const R4_GEOM = { truck: FOUR.truck, car: FOUR.car, scooter: FOUR.scooter };
const R4_VD = kind => [0, LATERAL.cap[kind], -0.3];

test("R4: no schedule exceeds the trailing bound where it applies (P15)", t => {
  const random = r4Random(R4_SIZE);
  let cases = 0, asserted = 0, worst = { margin: -Infinity }, worstRaw = { raw: -Infinity };
  const perVehicle = {}, unasserted = { cases: 0, maxExcursion: 0, worst: null }, postReversal = { maxExcursion: 0, worst: null };
  for (const [name, geom] of Object.entries(R4_GEOM)) {
    const kind = kindOf(geom.type), outline = leavingOutline(geom);
    const mine = perVehicle[name] = { maxActual: 0, maxRatio: 0, worst: null };
    for (const schedule of [...r4Schedules(R4_SIZE[name]), ...random[name]]) for (const v0 of [0, 1, 2, 3, 4, 5, 6]) for (const vd0 of R4_VD(kind))
      for (const shuffle of [false, true]) {
        const kin = r4Start(geom, v0, vd0), fn = schedule.make();
        const psi0 = kin.thetaE, r0 = lowest(outline, kin);
        // actual: up to the first step with ψ < 0 (§3.6 condition 2); whole: over the whole run (the prediction's range).
        let v = v0, actual = 0, whole = 0, tolerance = 0, reversed = psi0 < 0;
        const seconds = schedule.label.startsWith("creep") ? 20 : 10;
        for (let step = 0; step * DT < seconds; step++) {
          const next = Math.max(0, v + fn(step * DT, v) * DT);
          const vAvg = (v + next) / 2;
          v = Math.abs(next) < 1e-3 ? 0 : next;
          kinStep(kin, geom, { path: STRAIGHT, lat: LATERAL, kind, vAvg, vNew: v, dTarget: 2.0, shuffle, mu: Infinity, dt: DT });
          const excursion = r0 - lowest(outline, kin);
          whole = Math.max(whole, excursion);
          if (kin.thetaE < 0) reversed = true;
          if (reversed) continue;
          tolerance = Math.max(tolerance, stepTolerance(geom, kin.vR, kin.thetaE, kin.kappa, DT));
          actual = Math.max(actual, excursion);
        }
        cases++;
        const cell = { name, schedule: schedule.label, v0, vd0, shuffle, psi0_deg: +deg(psi0).toFixed(3), actual, whole, tolerance };
        if (psi0 < 0) {
          unasserted.cases++;
          if (whole > unasserted.maxExcursion) { unasserted.maxExcursion = whole; unasserted.worst = cell; }
          continue;
        }
        if (whole - actual > postReversal.maxExcursion) { postReversal.maxExcursion = whole - actual; postReversal.worst = cell; }
        asserted++;
        const { cMax } = trailingBound(geom, psi0);
        const margin = actual - (cMax + tolerance);
        if (margin > worst.margin) worst = { ...cell, cMax, margin };
        if (actual - cMax > worstRaw.raw) worstRaw = { ...cell, cMax, raw: actual - cMax };
        if (actual > mine.maxActual) mine.maxActual = actual;
        if (cMax > 0 && actual / cMax > mine.maxRatio) { mine.maxRatio = actual / cMax; mine.worst = { ...cell, cMax }; }
      }
  }
  t.diagnostic(`R4 cases ${cases}, asserted ${asserted}; worst margin ${JSON.stringify(worst)}`);
  t.diagnostic(`R4 raw actual − C_max (P15 report) ${JSON.stringify(worstRaw)}`);
  t.diagnostic(`R4 per vehicle (largest actual, actual/C_max) ${JSON.stringify(perVehicle)}`);
  t.diagnostic(`R4 ψ0 < 0 cells, whole run (not asserted) ${JSON.stringify(unasserted)}`);
  t.diagnostic(`R4 ψ0 ≥ 0 cells, excursion added after the reversal (not asserted) ${JSON.stringify(postReversal)}`);
  for (const [name, row] of Object.entries(perVehicle)) assert.ok(row.maxActual > 0, `${name}: the grid moves the leaving corner (not vacuous)`);
  assert.ok(worst.margin <= 0, `actual exceeds C_max + δ_step: ${JSON.stringify(worst)}`);
});

test("closed form refused after reversal; prediction used (Review Focus 4)", () => {
  const geom = FOUR.car, kind = kindOf(geom.type);
  const kin = createKinState(geom, STRAIGHT, 20, 0);
  let switched = false, refusedAfterReversal = false;
  for (let i = 0; i < dSteps(8); i++) {
    const dTarget = i < dSteps(1.5) ? 1 : -1;
    kinStep(kin, geom, { path: STRAIGHT, lat: LATERAL, kind, vAvg: 1, vNew: 1, dTarget, shuffle: false, mu: Infinity, dt: DT });
    if (dTarget === -1 && !switched) {
      switched = true;
      assert.ok(kin.thetaE > 0, "still heading left when the target switches");
    }
    if (switched) {
      const psiToward = Math.sign(-1 - kin.eR) * kin.thetaE;
      if (psiToward < 0) {
        assert.equal(trailingValid(kin, geom, 1, STRAIGHT, -1), false);
        refusedAfterReversal = true;
        const prediction = predictLateral(kin, geom, PREDICT(geom), -1, 1);
        assert.equal(prediction.settled, true);
        assert.ok(Number.isFinite(prediction.leaveExtent) && Number.isFinite(prediction.targetExtent));
        break;
      }
    }
  }
  assert.ok(refusedAfterReversal, "ψ toward the new target went negative");
  // Before the switch, heading toward the target on a straight road at v ≥ 0: valid.
  const fresh = createKinState(geom, STRAIGHT, 20, 0);
  assert.equal(trailingValid(fresh, geom, 1, STRAIGHT, 1), true);
  assert.equal(trailingValid(fresh, geom, -1, STRAIGHT, 1), false, "reversing");
  assert.equal(trailingValid(createKinState(geom, NORTH_RIGHT, 112, 0), geom, 1, NORTH_RIGHT, 1), false, "curved path");
});

test("predictLateral reproduces direct stepping exactly", () => {
  for (const geom of Object.values(FOUR)) for (const v of [0.5, 2]) for (const target of [1, -0.7]) {
    const start = createKinState(geom, STRAIGHT, 20, 0);
    const prediction = predictLateral(start, geom, PREDICT(geom), target, v);
    const kin = structuredClone(start), sigma = Math.sign(target - kin.eR);
    let range = outlineRange(geom, kin, STRAIGHT);
    let leave = sigma > 0 ? range.lo : range.hi, far = sigma > 0 ? range.hi : range.lo;
    for (let i = 0; i < prediction.steps; i++) {
      kinStep(kin, geom, { path: STRAIGHT, lat: LATERAL, kind: kindOf(geom.type), vAvg: v, vNew: v, dTarget: target, shuffle: false, mu: Infinity, dt: DT });
      range = outlineRange(geom, kin, STRAIGHT);
      leave = sigma > 0 ? Math.min(leave, range.lo) : Math.max(leave, range.hi);
      far = sigma > 0 ? Math.max(far, range.hi) : Math.min(far, range.lo);
    }
    assert.equal(prediction.leaveExtent, leave);
    assert.equal(prediction.targetExtent, far);
    assert.equal(prediction.advance, kin.sR - start.sR);
  }
});

test("predictLateral stops at its derived cap and says so (I5)", () => {
  const car = predictLateral(createKinState(FOUR.car, STRAIGHT, 20, 0), FOUR.car, PREDICT(FOUR.car), 1, 0.2);
  assert.ok(car.steps <= car.stepsMax, `${car.steps} of ${car.stepsMax}`);
  const diag = { predictionCaps: 0 };
  const truck = predictLateral(createKinState(FOUR.truck, STRAIGHT, 20, 0), FOUR.truck, { ...PREDICT(FOUR.truck), stepsMax: 3, diag }, 1, 1);
  assert.equal(truck.settled, false);
  assert.equal(truck.steps, 3);
  assert.ok(Number.isFinite(truck.leaveExtent) && Number.isFinite(truck.targetExtent));
  assert.equal(diag.predictionCaps, 1);
});

// The D19 grid's start states (Task 4): every vehicle × Δ {0.5, 1, 2}, from e = 0 at θe = 0.
const D19_STARTS = (speeds) => Object.values(FOUR).flatMap(geom => [0.5, 1, 2].flatMap(delta => speeds.map(v => ({ geom, delta, v }))));

test("headingReach bounds every prediction's extents (I5, N1)", () => {
  for (const { geom, delta, v } of D19_STARTS([0.2, 1, 4])) for (const shuffle of [false, true]) for (const target of [delta, -delta]) {
    const kin = createKinState(geom, STRAIGHT, 20, 0);
    const { lo, hi } = outlineRange(geom, kin, STRAIGHT);
    const prediction = predictLateral(kin, geom, PREDICT(geom, shuffle), target, v);
    const S = headingReach(geom, prediction.stepsMax, v, LATERAL, kindOf(geom.type), shuffle);
    const tag = `${geom.type} Δ ${target} v ${v} shuffle ${shuffle}`;
    for (const extent of [prediction.leaveExtent, prediction.targetExtent]) assert.ok(extent >= lo - S && extent <= hi + S, `${tag}: ${extent} vs [${lo - S}, ${hi + S}]`);
  }
});

test("headingReach's shuffle term takes max(shuffle cap, |vd0|) (batch B review M1)", () => {
  const geom = FOUR.car, kind = kindOf(geom.type), steps = 100;
  const base = headingReach(geom, steps, 0.2, LATERAL, kind, false);
  assert.equal(headingReach(geom, steps, 0.2, LATERAL, kind, true, 0.1), base + steps * DT * LATERAL.shuffle[kind]);
  assert.equal(headingReach(geom, steps, 0.2, LATERAL, kind, true, -1.2), base + steps * DT * 1.2);
  assert.equal(headingReach(geom, steps, 0.2, LATERAL, kind, false, -1.2), base);
});

test("no prediction caps over the D19 and R4 grids (P25 part 1, rulings P27, P27a)", t => {
  // Asserted: the D19 main grid (v ≥ 1 m/s) and the R4 starts with ψ0 ≥ 0 and |θe0| ≤ ψ_cap (inside the heading loop's
  // clamp, P27a). Reported only: the D19 rows below 1 m/s (M6), the R4 starts with ψ0 < 0 and those with |θe0| > ψ_cap.
  const groups = {};
  const run = (group, geom, kin, target, v, shuffle) => {
    const prediction = predictLateral(kin, geom, PREDICT(geom, shuffle), target, v);
    const row = groups[group] ??= { cells: 0, capped: [], maxRatio: 0, stepsMax: [Infinity, 0] };
    row.cells++;
    row.stepsMax = [Math.min(row.stepsMax[0], prediction.stepsMax), Math.max(row.stepsMax[1], prediction.stepsMax)];
    const settlesAt = prediction.settled ? prediction.steps : predictLateral(kin, geom, { ...PREDICT(geom, shuffle), stepsMax: 1e6 }, target, v).steps;
    row.maxRatio = Math.max(row.maxRatio, settlesAt / prediction.stepsMax);
    if (!prediction.settled) row.capped.push({ type: geom.type, target, v, thetaE_deg: +deg(kin.thetaE).toFixed(2), shuffle, stepsMax: prediction.stepsMax, settlesAt });
  };
  for (const { geom, delta, v } of D19_STARTS([0.2, 0.3, 0.5, 1, 2, 4, 6])) run(v >= 1 ? "d19" : "d19 below 1 m/s", geom, createKinState(geom, STRAIGHT, 20, 0), delta, v, false);
  for (const geom of Object.values(R4_GEOM)) for (const v0 of [0, 1, 2, 3, 4, 5, 6]) for (const vd0 of R4_VD(kindOf(geom.type))) for (const shuffle of [false, true]) {
    const kin = r4Start(geom, v0, vd0);
    const group = kin.thetaE < 0 ? "r4 ψ0 < 0" : Math.abs(kin.thetaE) > geom.psiCap ? "r4 |θe0| > ψ_cap" : "r4";
    run(group, geom, kin, 2.0, v0, shuffle);
  }
  t.diagnostic(`caps by group ${JSON.stringify(Object.fromEntries(Object.entries(groups).map(([k, r]) => [k, { cells: r.cells, capped: r.capped.length,
    maxSettleOverCap: +r.maxRatio.toFixed(3), stepsMax: r.stepsMax }])))}`);
  t.diagnostic(`reported caps ${JSON.stringify([...groups["d19 below 1 m/s"].capped, ...groups["r4 ψ0 < 0"].capped, ...groups["r4 |θe0| > ψ_cap"].capped])}`);
  assert.deepEqual(groups.d19.capped, []);
  assert.deepEqual(groups.r4.capped, []);
  assert.ok(groups.d19.cells === 48 && groups.r4.cells > 0);
});

test("naturalLog: arithmetic-only ln against known values (P27)", () => {
  for (const [x, ln] of [[1, 0], [1.5, 0.4054651081081644], [2, 0.6931471805599453], [Math.E, 1], [10, 2.302585092994046],
    [1 / (LATERAL.gain * DT), 2.900422093749666], [1e6, 13.815510557964274]]) assert.ok(Math.abs(naturalLog(x) - ln) <= 1e-12, `ln ${x}: ${naturalLog(x)} vs ${ln}`);
});

test("P28: a prediction starting at the exact steady state (θe 0, κ 0, δ_step 0) converges without a cap", () => {
  for (const geom of [CLASS.car, CLASS.heavy, CLASS.motorcycle]) {
    const kin = createKinState(geom, STRAIGHT, 20, 0.5);
    assert.ok(kin.thetaE === 0 && kin.kappa === 0);
    const prediction = predictLateral(kin, geom, PREDICT(geom, false), kin.eR, 0);
    assert.equal(prediction.settled, true, geom.type);
    assert.equal(prediction.deltaMax, 0);
    assert.ok(prediction.steps < prediction.stepsMax, `${geom.type}: ${prediction.steps} of ${prediction.stepsMax}`);
  }
});

test("P30: sweepAhead keeps consecutive bodies within 0.5 m at about 20 m/s, and reaches ahead", () => {
  for (const v of [20, 2]) {
    const geom = CLASS.car, kin = createKinState(geom, STRAIGHT, 20, 0);
    const ctx = { path: STRAIGHT, lat: LATERAL, kind: "other", dTarget: 1, shuffle: false, mu: Infinity, dt: DT };
    const rects = sweepAhead(kin, geom, ctx, 12, v);
    // Rear-axle spacing (chord ≤ the travelled arc ≤ 0.5): the rear axle is ℓc behind each recorded centre body.
    const rear = r => [r.x - geom.centre * Math.cos(r.yaw), r.y - geom.centre * Math.sin(r.yaw)];
    let previous = [kin.x, kin.y], worst = 0;
    for (const r of rects) { const [x, y] = rear(r); worst = Math.max(worst, Math.sqrt((x - previous[0]) * (x - previous[0]) + (y - previous[1]) * (y - previous[1]))); previous = [x, y]; }
    assert.ok(worst <= 0.5 + 1e-9, `v ${v}: worst spacing ${worst}`);
    assert.ok(rects.length >= 24, `v ${v}: ${rects.length} bodies over 12 m`);
    assert.ok(rear(rects.at(-1))[0] - kin.x >= 12 - 1e-6, `v ${v}: reaches ahead`);
  }
});

test("P31: a rigid_truck in post-hold drift at 0.5 m/s (a reviewer M9 mid-move start) no longer under-reports its extent", t => {
  const geom = truckJitter(1), path = new RoutePath([[0, 0, 0], [4000, 0, 0]], [{ kind: "lane", id: "t", s0: 0, s1: Infinity, lane: { width_m: 4.5 } }]);
  const move = { path, lat: LATERAL, kind: "other", vAvg: 0.5, vNew: 0.5, dTarget: 0.5, shuffle: false, mu: Infinity, dt: DT };
  const kin = createKinState(geom, path, 30, 0);
  for (let i = 0; i < 10; i++) kinStep(kin, geom, move);
  assert.ok(Math.abs(kin.kappa) > 0, "mid-move: still turning");
  // The D14 drift: target = the current e_r.
  const prediction = predictLateral(kin, geom, { path, lat: LATERAL, kind: "other", shuffle: false, mu: Infinity, dt: DT }, kin.eR, 0.5);
  assert.equal(prediction.settled, true);
  const truth = { ...kin };
  let { lo, hi } = outlineRange(geom, truth, path);
  for (let i = 0; i < 4000; i++) {
    kinStep(truth, geom, { ...move, dTarget: kin.eR });
    const r = outlineRange(geom, truth, path);
    lo = Math.min(lo, r.lo); hi = Math.max(hi, r.hi);
  }
  const [low, high] = [Math.min(prediction.leaveExtent, prediction.targetExtent), Math.max(prediction.leaveExtent, prediction.targetExtent)];
  t.diagnostic(`stops at ${prediction.steps}; truth [${lo.toFixed(4)}, ${hi.toFixed(4)}], predicted ± δ [${(low - prediction.deltaMax).toFixed(4)}, ${(high + prediction.deltaMax).toFixed(4)}]`);
  assert.ok(lo >= low - prediction.deltaMax - 1e-12 && hi <= high + prediction.deltaMax + 1e-12);
});

test("P34: a converged body gets no D16 kick (scooter drift at 6 m/s, the M9 case)", () => {
  const variant = "motorcycle.scooter", length = LIBRARY.value(LIBRARY.resolve(variant), "length_m");
  const geom = vehicleGeometry({ type: "motorcycle", variant, length, bodyLength: length, width: LIBRARY.value(LIBRARY.resolve(variant), "width_m") },
    { ratio: LATERAL.ratio.motorcycle });
  const path = new RoutePath([[0, 0, 0], [4000, 0, 0]], [{ kind: "lane", id: "t", s0: 0, s1: Infinity, lane: { width_m: 4.5 } }]);
  const move = { path, lat: LATERAL, kind: "motorcycle", vAvg: 6, vNew: 6, dTarget: 0.5, shuffle: false, mu: Infinity, dt: DT };
  const kin = createKinState(geom, path, 30, 0);
  for (let i = 0; i < 5; i++) kinStep(kin, geom, move);
  const hold = { ...move, dTarget: kin.eR };
  // Step until the state is within the P31 settle tolerances; from there no step may turn the heading by 1 mrad
  // (the guard's kick was 16.8 mrad, κ −0.056).
  let i = 0;
  for (; i < 400; i++) {
    kinStep(kin, geom, hold);
    if (i > 20 && Math.abs(kin.kappa) <= settleKappaTol(geom, DT) && Math.abs(kin.vd) <= settleVdTol(LATERAL, DT)
      && Math.abs(kin.eR - hold.dTarget) + Math.max(geom.front, geom.overhangRear) * Math.abs(Math.sin(kin.thetaE)) <= 1e-4) break;
  }
  assert.ok(i < 400, "converges");
  for (let k = 0; k < 400; k++) {
    const before = kin.thetaE, out = kinStep(kin, geom, hold);
    assert.equal(out.overshootGuard, false, `step ${k}`);
    assert.ok(Math.abs(kin.thetaE - before) <= 1e-3, `step ${k}: Δθe ${kin.thetaE - before}`);
  }
});
