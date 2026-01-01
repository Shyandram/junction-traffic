import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { nativeCore } from "../physics/native-core.js";
import { DT, LATERAL, SandboxWorld } from "../studio/sandbox/engine.js";
import {
  createKinState, leadingBoundMax, outlineRange, recoveryLanding, settleKappaTol, settleVdTol,
  signedCurvature, stepToleranceMax, trailingBound, vehicleGeometry,
} from "../studio/sandbox/kinematics.js";
import { RoutePath } from "../studio/sandbox/path.js";
import { SCENARIOS, settingsFor } from "../studio/sandbox/scenarios.js";

const tolerance = 1e-9;
const straight = new RoutePath([[0, 0, 0], [400, 0, 0]], []);
const packedPath = path => Float64Array.from(path.points.flatMap(([x, y]) => [x, y]));
const decode = hex => Buffer.from(hex, "hex").readDoubleBE();
const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));

function match(actual, expected, label) {
  const error = Math.abs(actual - expected);
  assert(error <= tolerance, `${label}: got ${actual}, expected ${expected} (error ${error})`);
  return error;
}

// The pinned trajectories used the sandbox's driver. Reproduce its curvature requests
// from the native state so each step feeds back the result of the native integration.
function sandboxDriver(body, path, target, speed, native) {
  const kind = body.type === "motorcycle" ? "motorcycle" : "other";
  const lat = LATERAL;
  const geom = vehicleGeometry(body, { ratio: lat.ratio[kind] });
  let vd = 0;
  return state => {
    const [, , , kappa, sR, eR, thetaE] = state;
    const speedAbs = Math.abs(speed);
    const maxLat = Math.min(lat.cap[kind], speedAbs * lat.ratio[kind]);
    const desired = clamp((target - eR) * lat.gain, maxLat);
    vd += clamp(desired - vd, lat.ramp * DT);
    const vdKin = clamp(vd, lat.ratio[kind] * speedAbs);
    const kappaP = signedCurvature(path, sR);
    const along = 1 - kappaP * eR;
    const kappaFF = along > 0 ? kappaP * Math.cos(thetaE) / along : Math.sign(kappaP) * geom.kappaMax;
    const thetaDes = Math.atan2(vdKin * Math.sign(speed), speedAbs);
    const toward = Math.sign(target - eR);
    const reach = Math.max(geom.front, geom.overhangRear);
    const settled = Math.abs(eR - target) + reach * Math.abs(Math.sin(thetaE)) + geom.width / 2 * (1 - Math.cos(thetaE))
      <= stepToleranceMax(geom, speedAbs, DT)
      && Math.abs(kappa - kappaFF) <= settleKappaTol(geom, DT) && Math.abs(vd) <= settleVdTol(lat, DT);
    // With no grip limit and these fixture speeds, steering sets the curvature limit.
    if (!settled && thetaE !== 0 && Math.sign(speed * thetaE) === toward) {
      const [landing] = native.recovery(eR, thetaE, kappa, kappaFF, geom.kappaMax, kappaP, speed);
      if (toward * (landing - target) >= 0) {
        return kappaFF - Math.sign(speed) * Math.sign(thetaE) * geom.kappaMax;
      }
    }
    return kappaFF + (2 * lat.gain / speed) * (thetaDes - thetaE);
  };
}

test("native rear-axle trajectories match all G26 golden samples", {
  skip: !nativeCore && "Set JUNCTION_NATIVE_CORE to the built addon",
}, t => {
  assert.equal(typeof nativeCore.createRearAxleKinematics, "function");
  const golden = JSON.parse(readFileSync(new URL("../studio/sandbox/fixtures-rear-axle/kinematics-trajectories.json", import.meta.url)));
  const junction = SCENARIOS.find(item => item.id === "junction");
  const world = new SandboxWorld(junction, settingsFor(junction, { seed: 1, maxFrames: 0, demandScale: 0, pedestrianScale: 0 }));
  const turn = world.movements.get("north-right");
  const turnPath = world.route([turn.incoming_lane_id, turn.outgoing_lane_id]).path;
  const bodies = {
    rigid_truck: { type: "heavy_vehicle", length: 11.105, width: 2.5 },
    bus_city: { type: "bus", length: 11.98, width: 2.49 },
    car_sedan: { type: "car", length: 4.63, width: 1.78 },
    scooter: { type: "motorcycle", length: 1.8, width: 0.7 },
  };
  const cases = { sidestep: [straight, 20, 1, 2], north_right: [turnPath, 95, 0, 3], reverse: [straight, 300, 0.5, -1] };
  assert.equal(Object.keys(golden).length, 12);
  let maxError = 0;
  const stepsPerSample = Math.round(1 / DT);
  const fields = ["x", "y", "theta", "kappa"];
  for (const [name, body] of Object.entries(bodies)) {
    const ratio = LATERAL.ratio[body.type === "motorcycle" ? "motorcycle" : "other"];
    for (const [label, [path, s, target, speed]] of Object.entries(cases)) {
      const key = `${name}/${label}`;
      const samples = golden[key];
      assert.equal(samples.length, 20, key);
      const native = nativeCore.createRearAxleKinematics(body.type, body.length, body.width, ratio, packedPath(path));
      const request = sandboxDriver(body, path, target, speed, native);
      let state = native.place(s, 0);
      for (const [sample, expected] of samples.entries()) {
        for (let step = 0; step < stepsPerSample; step++) {
          state = native.step(state, speed, request(state), Infinity, DT);
        }
        assert.equal(expected.length, fields.length);
        for (const [index, field] of fields.entries()) {
          maxError = Math.max(maxError, match(state[index], decode(expected[index]), `${key} at ${sample + 1}s, ${field}`));
        }
      }
    }
  }
  t.diagnostic(`12 trajectories × 20 samples × 4 values, max absolute error ${maxError}`);
});

test("native rear-axle geometry, outline, and bounds match the G26 donors", { skip: !nativeCore }, () => {
  // A resized articulated vehicle uses the rigid truck's donor. The bus's
  // sourced overhangs do not sum to its nominal length.
  const bend = new RoutePath([[0, 0, 0], [30, 0, 0], [60, 3, 0]], []);
  for (const [body, path] of [
    [{ type: "articulated_vehicle", length: 17, width: 2.55 }, straight],
    [{ type: "bus", length: 11.98, width: 2.49 }, bend],
  ]) {
    const ratio = LATERAL.ratio.other;
    const geom = vehicleGeometry(body, { ratio });
    const native = nativeCore.createRearAxleKinematics(body.type, body.length, body.width, ratio, packedPath(path));
    const s = 30, d = -0.2;
    const state = native.place(s, d);
    const kin = createKinState(geom, path, s, d);
    for (const [index, key] of ["x", "y", "theta", "kappa", "sR", "eR", "thetaE"].entries()) {
      match(state[index], kin[key], `${body.type} ${key}`);
    }
    // Yaw a seated body so the corner projections also exercise both overhangs.
    state[2] = kin.theta = 0.05;
    const { lo, hi, sLo, sHi } = outlineRange(geom, kin, path);
    const { cMax, psiStar } = trailingBound(geom, 0.04);
    const { oMax, psi } = leadingBoundMax(geom);
    const expected = [lo, hi, sLo, sHi, cMax, psiStar, oMax, psi];
    const bounds = native.bounds(state, 0.04);
    assert.equal(bounds.length, expected.length);
    for (const [index, actual] of bounds.entries()) {
      match(actual, expected[index], `${body.type} bound ${index}`);
    }
  }
  assert.throws(() => nativeCore.createRearAxleKinematics("bicycle", 1.8, 0.65, 0.47, packedPath(straight)), TypeError);
});

test("native rear-axle steering respects rate, grip and lean limits", { skip: !nativeCore }, () => {
  const native = nativeCore.createRearAxleKinematics("motorcycle", 1.8, 0.7, 0.7, packedPath(straight));
  const geom = vehicleGeometry({ type: "motorcycle", length: 1.8, width: 0.7 }, { ratio: 0.7 });
  const state = native.place(20, 0);
  match(native.step(state, 2, -10, Infinity, DT)[3], -DT * geom.steerRate / geom.wheelbase, "steering rate");
  match(native.step(state, 20, 10, 0.4, DT)[3], 0.4 * 9.81 / 400, "grip limit");
  match(native.step(state, 20, 10, Infinity, DT)[3], 9.81 * Math.tan(0.6) / 400, "lean limit");
  match(native.step(state, 2, 10, Infinity, 1)[3], geom.kappaMax, "mechanical limit");

  const rollout = { eR: 0.2, thetaE: -0.12, kappa: 0.08, kappaFF: -0.01, kappaLim: 0.06, kappaP: -0.01, vBar: -4 };
  const expected = recoveryLanding(rollout, geom);
  const [landing, capped, pieces] = native.recovery(...Object.values(rollout));
  match(landing, expected.landing, "reverse recovery landing");
  assert.equal(capped, Number(expected.capped));
  assert.equal(pieces, expected.pieces);
});

test("native rear-axle recovery caps work when steering authority is nearly zero", { skip: !nativeCore }, () => {
  const native = nativeCore.createRearAxleKinematics("car", 4.63, 1.78, 0.47, packedPath(straight));
  const [landing, capped] = native.recovery(0, 0.12, 0, 0, 1e-5, 0, 4);
  assert.equal(capped, 1);
  assert(Number.isFinite(landing));
});
