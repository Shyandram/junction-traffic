// G26 rear-axle kinematics in the world (plan Tasks 5, 8, 9): settings.kinematics === "rear-axle".
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { DT, LATERAL, SandboxWorld } from "./engine.js";
import { bodyCorners, createKinState, DT as KIN_DT, headingReach, kinOf, kinStep, lateralBands, outlineRange, ownExtent, predictLateral, probeSweep,
  projectExtended, signedCurvature, stepToleranceMax, sweepAhead, trailingBound, turnOutward, vehicleGeometry } from "./kinematics.js";
import { driverProfile, VEHICLE, buildVariantTable } from "./profiles.js";
import { RoutePath } from "./path.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

const ON = { kinematics: "rear-axle" };
const scene = id => SCENARIOS.find(item => item.id === id);
const world = (id, extra = {}, options = {}) => new SandboxWorld(scene(id), settingsFor(scene(id), { seed: 7, maxFrames: 0, ...ON, ...extra }), options);
const empty = (id, extra = {}) => world(id, { demandScale: 0, pedestrianScale: 0, ...extra });
// regress/common.mjs place(): a vehicle of `type` on `laneIds` with its centre written to path position s.
function place(w, type, laneIds, s, speed = 0) {
  const route = w.route(laneIds);
  const before = new Set(w.agents.keys());
  w.spawnAgent(type, route, driverProfile(type, w.settings, w.rng), speed, null);
  const agent = [...w.agents.values()].find(item => !before.has(item.id));
  agent.s = s;
  const pose = route.path.offsetPose(s, agent.d);
  Object.assign(agent, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw });
  return agent;
}

test("the module step is the engine step", () => assert.equal(KIN_DT, DT));

test("rear-axle world run: centre = rear + ℓc·heading, yaw = θ, no re-seats", () => {
  const w = world("junction", { vehicleDetail: "variant" });
  let checked = 0;
  for (let i = 0; i < 120 / DT; i++) {
    w.step({ observe: false });
    for (const a of w.agents.values()) {
      if (a.static || a.state !== "driving") continue;
      const k = a.kin, c = a.geom.centre;
      assert.ok(Math.abs(a.x - (k.x + c * Math.cos(k.theta))) <= 1e-9 && Math.abs(a.y - (k.y + c * Math.sin(k.theta))) <= 1e-9, a.id);
      assert.equal(a.yaw, k.theta);
      checked++;
    }
  }
  assert.ok(checked > 1000);
  assert.equal(w.kinematicsReport().reseats, 0);
});

test("the contact rectangle is the outline used by the clearance checks", () => {
  const path = new RoutePath([[0, 0, 0], [400, 0, 0]], [{ kind: "lane", id: "t", s0: 0, s1: Infinity, lane: { width_m: 4.5 } }]);
  const table = buildVariantTable();
  const bodies = [];
  for (const type of ["car", "motorcycle", "heavy_vehicle", "articulated_vehicle"]) {
    bodies.push({ type, length: VEHICLE[type].length, width: VEHICLE[type].width });
    for (const body of table[type].bodies) bodies.push({ type, variant: body.id, fallback: body.fallback, length: body.length, width: body.width });
  }
  for (const body of bodies) {
    const kind = body.type === "motorcycle" ? "motorcycle" : "other";
    const geom = vehicleGeometry({ ...body, bodyLength: body.length }, { ratio: LATERAL.ratio[kind] });
    const kin = createKinState(geom, path, 50, 0);
    let out = null;
    for (let i = 0; i < 40; i++) out = kinStep(kin, geom, { path, lat: LATERAL, kind, vAvg: 2, vNew: 2, dTarget: 1, shuffle: false, mu: Infinity, dt: DT });
    const c = Math.cos(out.yaw), s = Math.sin(out.yaw), hl = body.length / 2, hw = body.width / 2;
    const rect = [[-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]].map(([u, v]) => [out.x + u * c - v * s, out.y + u * s + v * c]);
    bodyCorners(geom, kin).forEach(([x, y], i) => assert.ok(Math.abs(x - rect[i][0]) <= 1e-9 && Math.abs(y - rect[i][1]) <= 1e-9, `${body.type} ${body.variant ?? "class"} ${i}`));
  }
});

test("an external s/d write re-seats the rear axle before any reader (Review Focus 2, I1)", () => {
  const w = empty("junction");
  const car = place(w, "car", ["west-in", "west-out"], 100);
  car.d = -0.9;
  const path = car.route.path;
  assert.equal(w.trackD(car), -0.9);
  const range = outlineRange(car.geom, kinOf(w, car), path);
  assert.ok(Math.abs(range.lo - (-0.9 - car.width / 2)) <= 1e-9 && Math.abs(range.hi - (-0.9 + car.width / 2)) <= 1e-9, JSON.stringify(range));
  // probeClear, called directly (resolveDeadlocks reaches it only after stoppedFor > 5). Until Task 9 routes probeClear
  // through the kinematic sweep it reads agent.d, so this pair is not yet evidence for kinOf (review M3).
  const boxAt = (s, d) => { const p = path.offsetPose(s, d); return { x: p.x, y: p.y, yaw: p.yaw, length: 1, width: 1 }; };
  assert.equal(w.probeClear(car, boxAt(100 + car.length / 2 + 0.6, -0.9)), false, "a box just ahead of the written pose");
  assert.equal(w.probeClear(car, boxAt(car.length / 2 + 0.5 + car.length / 2 + 0.6, 0)), true, "a box just ahead of the spawn pose");
  let seen = null;
  const decide = w.decide.bind(w);
  w.decide = (agent, grid) => { if (agent === car && seen === null) seen = w.trackD(agent); decide(agent, grid); if (agent === car) { agent.acc = 0; agent.shuffle = false; } };
  w.step({ observe: false });
  assert.equal(seen, -0.9);
  const at = path.offsetPose(100, -0.9);
  assert.ok(Math.abs(car.x - at.x) <= 1e-9 && Math.abs(car.y - at.y) <= 1e-9);
  assert.equal(w.kinematicsReport().reseats, 1);
  assert.equal(car.kin.thetaE, 0);
});

test("rear-axle truck and semi-trailer exit the narrow scene's short last segment (Review Focus 1)", () => {
  const lanes = ["east-a", "east-b", "east-c"];
  // One world per vehicle: placed at the same s, the two would overlap and collide (contact, then wreck).
  for (const type of ["heavy_vehicle", "articulated_vehicle"]) {
    const w = empty("narrow");
    const path = w.route(lanes).path;
    assert.ok(path.length - path.cum.at(-2) < 4.5, "the last segment is short");
    const a = place(w, type, lanes, path.length - 20, 5);
    const decide = w.decide.bind(w);
    w.decide = (agent, grid) => { decide(agent, grid); if (agent === a) { agent.acc = 0; agent.v = 5; } };
    for (let i = 0; i < 30 / DT && w.agents.has(a.id); i++) w.step({ observe: false });
    assert.ok(!w.agents.has(a.id), `${a.type} still on the road at s ${a.s} of ${path.length}`);
    assert.equal(a.remove, "exit");
  }
});

test("D14: hold and completion use the tracking point", () => {
  const w = empty("junction");
  const car = place(w, "car", ["west-in", "west-out"], 60);
  car.d = -0.2;
  const k = kinOf(w, car), path = car.route.path, yaw = path.pose(60).yaw, theta = 25 * Math.PI / 180, c = car.geom.centre;
  // The rear axle ℓc behind the centre along a heading 25° to the left (moving left); s, d as written.
  const centre = path.offsetPose(60, -0.2);
  Object.assign(k, { x: centre.x - c * Math.cos(yaw + theta), y: centre.y - c * Math.sin(yaw + theta), theta: yaw + theta, thetaE: theta,
    sR: 60 - c * Math.cos(theta), eR: -0.2 - c * Math.sin(theta) });
  car.maneuver = { type: "return", target_offset_m: 0.5, reason_agent_id: null };
  const cont = w.continueManeuver.bind(w);
  w.continueManeuver = (agent, neighbors, cap) => { cont(agent, neighbors, cap); if (agent.maneuver) agent.maneuver.hold = true; };
  w.decide(car, w.grid);
  assert.ok(car.maneuver?.hold, "the return still holds");
  assert.equal(car.dTarget, k.eR);
  assert.notEqual(car.dTarget, car.d);
});

test("D17: road edges clamp dTarget, not the state; overrun recorded", () => {
  const w = empty("obstacle");
  const car = place(w, "car", ["east"], 60, 3);
  const e = w.edges(car, car.s);
  let previous = car.d;
  for (let i = 0; i < 40; i++) {
    car.dTarget = 50;
    w.integrate(car);
    assert.ok(car.dTarget <= e.leftBorrow - car.width / 2 + 0.1 + 1e-12);
    assert.ok(Math.abs(car.d - previous) <= Math.abs(car.kin.vR) * DT + 1e-12, `step ${i}`);
    previous = car.d;
  }
  // A body yawed at the left edge: a corner over it.
  const w2 = empty("obstacle");
  const edge = place(w2, "car", ["east"], 60, 3);
  const e2 = w2.edges(edge, edge.s);
  edge.d = e2.leftBorrow - edge.width / 2;
  const k = kinOf(w2, edge), path = edge.route.path, yaw = path.pose(60).yaw, theta = 20 * Math.PI / 180, c = edge.geom.centre;
  const centre = path.offsetPose(60, edge.d);
  Object.assign(k, { x: centre.x - c * Math.cos(yaw + theta), y: centre.y - c * Math.sin(yaw + theta), theta: yaw + theta, thetaE: theta,
    sR: 60 - c * Math.cos(theta), eR: edge.d - c * Math.sin(theta) });
  edge.dTarget = 50;
  w2.integrate(edge);
  assert.ok(w2.kinematicsReport().boundaryOverrun.steps >= 1);
  assert.ok(w2.kinematicsReport().boundaryOverrun.max_m > 0);
});

// Records every crossing integrate() itself sees: red lamps (red_light_violation) and an officer's lanes (noteCrossing).
test("boundaryOverrun reads each corner's edges at the corner's own projection, not at the centre's s (batch B review M3)", () => {
  // Edges that narrow ahead of the centre: wide up to s = 61, a left edge at +0.3 beyond. A car centred at s = 60 (spawn d),
  // straight: its front corners (s ≈ 62.3, d + w/2) are over the narrow edge; at the centre's s nothing is.
  const w = empty("obstacle");
  const car = place(w, "car", ["east"], 60, 0);
  const wide = w.edges(car, 60);
  w.edges = (agent, s) => (s <= 61 ? wide : { ...wide, leftBorrow: 0.3 });
  car.dTarget = 0;
  w.integrate(car);
  const report = w.kinematicsReport().boundaryOverrun;
  assert.ok(report.steps >= 1, JSON.stringify(report));
  assert.ok(Math.abs(report.max_m - (car.d + car.width / 2 - 0.4)) <= 0.05, JSON.stringify({ report, d: car.d, w: car.width, wide }));
});

function crossingRun(extra, options, wrap) {
  const w = world("junction", extra, options);
  const recomputed = { red: 0, police: 0 }, seen = new Set();
  let events = 0, notes = 0;
  if (wrap) {
    const integrate = w.integrate.bind(w);
    w.integrate = agent => {
      if (agent.static || agent.state !== "driving") return integrate(agent);
      const before = agent.s + agent.length / 2;
      // Keyed by the entry's index: a turning route lists its stop line twice (route.stops, legacy), and integrate() visits both.
      const states = agent.route.stops.map((stop, index) => ({ index, ...(() => {
        const police = w.directors.policeFor(stop.lane);
        if (police?.directs(stop.lane)) return { stop, police: true };
        if (stop.control || !stop.group || (stop.movement && agent.redTurn === stop.movement)) return { stop, skip: true };
        return { stop, red: w.controlFor(stop.group, stop.lane ?? null)?.state === "red" };
      })() }));
      integrate(agent);
      const front = agent.s + agent.length / 2;
      for (const item of states) {
        if (item.skip || !(before < item.stop.s && front >= item.stop.s)) continue;
        const key = `${agent.id}|${item.index}:${item.stop.id}|${item.police ? "p" : "r"}`;
        if (item.police) recomputed.police++;
        else if (item.red) recomputed.red++;
        else continue;
        assert.ok(!seen.has(key), `${key} crossed twice`);
        seen.add(key);
      }
    };
    const director = w.directors.get?.("p1");
    if (director?.noteCrossing) { const note = director.noteCrossing.bind(director); director.noteCrossing = (...args) => { notes++; return note(...args); }; }
  }
  for (let i = 0; i < 300 / DT; i++) for (const e of w.step({ observe: false }).events) if (e.type === "red_light_violation") events++;
  return { recomputed, events, notes, violations: w.stats.violations };
}

test("stop-line crossings: neither missed nor double-counted with the flag on (M15)", t => {
  const police = { rules: { directors: { p1: { role: "police", kind: "junction", junction_id: "J1" } } } };
  // Red runners (review I1): the brief's seed-7 lamps produce no red crossing, so the red half needs detailed fidelity.
  const runners = { seed: 5, fidelity: "detailed", redRunner: 0.3, aggressiveShare: 0.5 };
  for (const [extra, options] of [[{}, {}], [runners, {}], [police, { allowPolice: true }]]) {
    const on = crossingRun(extra, options, true);
    if (extra === runners) assert.ok(on.recomputed.red > 0, `red crossings occur: ${JSON.stringify(on)}`);
    t.diagnostic(`${extra === runners ? "red runners" : extra.rules ? "police" : "lamps"}: ${JSON.stringify(on)}`);
    assert.equal(on.events, on.recomputed.red, JSON.stringify(on));
    if (extra.rules) assert.equal(on.notes, on.recomputed.police, JSON.stringify(on));
    const off = { kinematics: undefined };
    const wrapped = crossingRun({ ...extra, ...off }, options, true), plain = crossingRun({ ...extra, ...off }, options, false);
    assert.deepEqual([wrapped.events, wrapped.violations], [plain.events, plain.violations], "flag off: the wrapper changes nothing");
  }
});

// Review I1: a crossing in the step where the car stops. Δs = v_old·DT/2 there while agent.v is 0, so the legacy
// `front − agent.v·DT` equals the front after the step and would never see the crossing; frontBefore does.
test("stop-line crossings: a red crossing in a stopping step is counted once with the flag on (M15)", () => {
  const w = empty("junction", { fidelity: "detailed" });
  const car = place(w, "car", ["south-in", "north-out"], 50);
  const stop = car.route.stops[0];
  assert.equal(car.route.stops.length, 1, "a through route with one stop entry");
  const lamp = () => w.controlFor(stop.group, stop.lane ?? null)?.state;
  for (let i = 0; i < 2400 && lamp() !== "red"; i++) w.step({ observe: false });
  assert.equal(lamp(), "red");
  // The front 5 mm before the line, at 0.6 m/s, braking to a stop within the step (Δs ≈ 0.015 m).
  car.s = stop.s - 0.005 - car.length / 2;
  car.v = 0.6;
  car.acc = -12;
  car.profile.ignoresRed = true;
  const front = () => car.s + car.length / 2;
  const before = front();
  const events = [];
  const emit = w.emit.bind(w);
  w.emit = event => { if (event.type === "red_light_violation" && event.agent_id === car.id) events.push(event); return emit(event); };
  w.integrate(car);
  assert.equal(car.v, 0);
  assert.ok(before < stop.s && front() >= stop.s, `crossed: ${before} → ${front()} over ${stop.s}`);
  assert.equal(events.length, 1);
});

test("§3.10: velocity is the centre's ground velocity", () => {
  const w = empty("junction");
  const car = place(w, "car", ["north-in", "east-out"], 95, 3);
  let turned = 0;
  for (let i = 0; i < 12 / DT && w.agents.has(car.id); i++) {
    w.step({ observe: false });
    const k = car.kin, c = Math.cos(k.theta), s = Math.sin(k.theta), omega = k.vR * k.kappa, l = car.geom.centre;
    assert.ok(Math.abs(car.vx - (k.vR * c - omega * l * s)) <= 1e-12 && Math.abs(car.vy - (k.vR * s + omega * l * c)) <= 1e-12);
    if (Math.abs(k.kappa) > 0.01) turned++;
  }
  assert.ok(turned > 10, "the car turned");
});

test("metrics() keys and frame keys are the same on and off", () => {
  const keys = extra => {
    const w = new SandboxWorld(scene("junction"), settingsFor(scene("junction"), { seed: 7, ...extra }));
    while (w.time < 60 - 1e-9) w.step();
    const deep = value => value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, deep(value[key])])) : null;
    const frame = w.frames.at(-1);
    return { metrics: deep(w.metrics()), frame: Object.keys(frame).sort(), agent: Object.keys(frame.agents?.[0] ?? frame.objects?.[0] ?? {}).sort() };
  };
  assert.deepEqual(keys(ON), keys({}));
});

// determinism.test.mjs with the flag on.
function traceHash(seconds) {
  const w = new SandboxWorld(scene("obstacle"), settingsFor(scene("obstacle"), { seed: 1, maxFrames: 0, eastRate: 1200, westRate: 1200, fidelity: "detailed",
    trafficControl: "flagger", ...ON }));
  const hash = createHash("sha256");
  for (let i = 0; i < seconds / DT; i++) {
    const { events } = w.step({ observe: false });
    hash.update(JSON.stringify(events));
    for (const a of w.agents.values()) hash.update(JSON.stringify([a.id, a.s, a.v, a.d, a.x, a.y, a.yaw, a.vx, a.vy, a.state]));
  }
  return hash.digest("hex");
}
function ulpAway(x) {
  if (x === 0 || !Number.isFinite(x)) return x;
  const f = new Float64Array([x]), bits = new BigUint64Array(f.buffer);
  bits[0] += 1n;
  return f[0];
}

test("rear-axle trace does not depend on Math.pow rounding", () => {
  const reference = traceHash(60);
  const pow = Math.pow;
  Math.pow = (base, exponent) => ulpAway(pow(base, exponent));
  let perturbed;
  try { perturbed = traceHash(60); } finally { Math.pow = pow; }
  assert.equal(perturbed, reference);
});

test("two rear-axle runs are identical", () => assert.equal(traceHash(30), traceHash(30)));

// --- Task 8: lateral consumers on the kinematic outline (G26-D8, D9, D12, D14, D22) -----------------------------------

// directors.test.mjs:24-49: a vehicle held in a queue, and the front put at a path position.
function hold(agent) {
  agent.profile = { ...agent.profile, v0: 0.01 };
  agent.v = 0;
}
function setFront(agent, front) {
  agent.s = front - agent.length / 2;
  const pose = agent.route.path.offsetPose(agent.s, agent.d);
  Object.assign(agent, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw });
}
// directors.test.mjs:602-608: the agent's first passOption call in a step, and a re-run with a changed neighbour list.
function capturePass(w, agent, steps = 5) {
  let call = null;
  const original = w.passOption.bind(w);
  w.passOption = (a, blocking, neighbors, queueAtRed) => {
    if (a === agent && !call) call = { blocking, neighbors: neighbors.map(item => ({ ...item })), queueAtRed };
    return original(a, blocking, neighbors, queueAtRed);
  };
  for (let i = 0; i < steps && !call; i++) w.step({ observe: false });
  delete w.passOption;
  assert.ok(call, `${agent.id} considered a pass`);
  return { call, run: (extra = []) => original(agent, call.blocking, [...call.neighbors, ...extra], call.queueAtRed) };
}
// A stationary object beside the body (a neighbour item as observeNeighbors builds it), its near edge given.
const STILL = { id: "still", static: true, type: "obstacle", length: 1, width: 0.6, v: 0, state: "static" };
const sideItem = (agent, d, ds = 0, still = STILL) => ({ agent: still, s: agent.s + ds, d, ds, halfLat: 0.3, halfLon: 0.5, vAlong: 0, vLat: 0, direction: "same" });
const rightOf = (agent, edge, gap, ds = 0) => sideItem(agent, edge - gap - 0.3, ds);
const leftOf = (agent, edge, gap, ds = 0) => sideItem(agent, edge + gap + 0.3, ds);
// An item far outside any body reach (I5: the prefilter drops it; no consumer reads it).
const FAR = { id: "far", static: true, type: "obstacle", length: 1, width: 0.6, v: 0, state: "static" };
const farItem = agent => sideItem(agent, -30, 150, FAR);
const predictionCtx = (w, agent) => ({ path: agent.route.path, lat: LATERAL, kind: agent.type === "motorcycle" ? "motorcycle" : "other",
  shuffle: !!agent.shuffle, mu: w.physics ? w.physics.friction(agent, Math.abs(kinOf(w, agent).vR)).peak : Infinity, dt: DT });
const leaveBound = (w, agent, target) => {
  const kin = kinOf(w, agent), sigma = Math.sign(target - kin.eR) || 1;
  return trailingBound(agent.geom, sigma * kin.thetaE).cMax + stepToleranceMax(agent.geom, Math.max(Math.abs(agent.v), LATERAL.minV), DT);
};
// A yawed rear axle under the centre (s, d) as written (the D14 test's construction): s/d stay what the module wrote.
function yaw(w, agent, thetaDeg) {
  const k = kinOf(w, agent), path = agent.route.path, s = agent.s, d = agent.d, base = path.pose(s).yaw, theta = thetaDeg * Math.PI / 180, c = agent.geom.centre;
  const centre = path.offsetPose(s, d);
  Object.assign(k, { x: centre.x - c * Math.cos(base + theta), y: centre.y - c * Math.sin(base + theta), theta: base + theta, thetaE: theta,
    sR: s - c * Math.cos(theta), eR: d - c * Math.sin(theta) });
  return k;
}

// The cases below, each a function of a patch applied to its world (the I5 test runs them with the prefilter replaced).
const CASES = {
  truckLeaving(patch = () => {}, gaps = [0.40, 0.60]) {
    const w = world("obstacle", { eastRate: 0, westRate: 0 });
    patch(w);
    const truck = place(w, "heavy_vehicle", ["east"], 150); hold(truck); setFront(truck, 170 - 4.25 - 2);
    const { call, run } = capturePass(w, truck);
    const range = outlineRange(truck.geom, kinOf(w, truck), truck.route.path);
    const results = gaps.map(gap => {
      const before = { ...w.kinematicsReport().passRefusals };
      const result = run([rightOf(truck, range.lo, gap), farItem(truck)]);
      return { gap, maneuver: result.maneuver ?? null, blocked: result.blocked ?? false, refusals: w.kinematicsReport().passRefusals, before };
    });
    return { w, truck, call, results, bound: leaveBound(w, truck, results.find(r => r.maneuver)?.maneuver.target_offset_m ?? 3) };
  },
  carLeaving(patch = () => {}, options = {}) {
    const w = world("obstacle", { eastRate: 0, westRate: 0 }, options);
    patch(w);
    const car = place(w, "car", ["east"], 150); hold(car); setFront(car, 170 - 4.25 - 2);
    const { run } = capturePass(w, car);
    const range = outlineRange(car.geom, kinOf(w, car), car.route.path);
    const before = { ...w.kinematicsReport().passRefusals };
    const result = run([rightOf(car, range.lo, 0.20), farItem(car)]);
    return { w, car, before, maneuver: result.maneuver ?? null, refusals: w.kinematicsReport().passRefusals, bound: leaveBound(w, car, 3) };
  },
  exemption(patch = () => {}) {
    // directors.test.mjs "moving-away exemption: a stationary neighbour beside the rear half …", flag on, variant bodies.
    const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0, vehicleDetail: "variant" });
    patch(w);
    const c = w.directors.get("auto-east-166"); c.force("go", "A");
    const stop = c.stopS(w.route(["east"]), "A");
    const mover = place(w, "motorcycle", ["east"], 100, 0); hold(mover); mover.d = -0.9; setFront(mover, stop - 0.86);
    const side = place(w, "motorcycle", ["east"], 100, 0); hold(side); side.d = -1.83; setFront(side, stop - 0.86 - 0.31);
    const { call, run } = capturePass(w, mover);
    const beside = call.neighbors.find(item => item.agent === side);
    const others = call.neighbors.filter(item => item.agent !== side);
    const original = run([farItem(mover)]);
    const target = original.maneuver?.target_offset_m ?? 1.5;
    const range = outlineRange(mover.geom, kinOf(w, mover), mover.route.path);
    const bound = leaveBound(w, mover, target);
    const gapNow = range.lo - (beside.d + beside.halfLat);
    const closer = { ...beside, d: range.lo - bound / 2 - beside.halfLat };
    const refused = w.passOption(mover, call.blocking, [...others, closer, farItem(mover)], call.queueAtRed);
    const thetaE0 = kinOf(w, mover).thetaE;
    // The same with the rear axle yawed 4° toward the target (s, d as written): the gap is measured from the yawed outline.
    const k = yaw(w, mover, 4);
    const yawed = outlineRange(mover.geom, k, mover.route.path), yawedBound = leaveBound(w, mover, target);
    const at = gap => ({ ...beside, d: yawed.lo - gap - beside.halfLat });
    const pass = item => w.passOption(mover, call.blocking, [...others, item, farItem(mover)], call.queueAtRed).maneuver ?? null;
    const yawedRows = { r0: yawed.lo, legacyEdge: mover.d - mover.width / 2, bound: yawedBound,
      exempt: pass(at((yawedBound + 0.25) / 2)), inside: pass(at(yawedBound / 2)), thetaE: k.thetaE };
    return { w, mover, target, bound, gapNow, taken: original.maneuver ?? null, closer: refused.maneuver ?? null, thetaE: thetaE0, yawedRows };
  },
  clearTarget(patch = () => {}, extra = {}, offGeom = null) {
    const w = empty("obstacle", extra);
    patch(w);
    const truck = place(w, "heavy_vehicle", ["east"], 60, 1); truck.v = 1;
    const hw = truck.width / 2;
    let target = truck.d + 1, targetGeom = offGeom;
    if (offGeom === null) {
      const kin = kinOf(w, truck);
      target = kin.eR + 1;
      const prediction = predictLateral(kin, truck.geom, predictionCtx(w, truck), target, truck.v);
      targetGeom = prediction.targetExtent - target - truck.geom.width / 2 + prediction.deltaMax;
    }
    const item = leftOf(truck, target + hw, (0.2 + targetGeom) / 2);
    return { w, truck, targetGeom, clear: w.lateralClear(truck, [item, farItem(truck)], target), report: w.kinematicsReport() };
  },
  clearLeaving(patch = () => {}) {
    const w = empty("obstacle");
    patch(w);
    const truck = place(w, "heavy_vehicle", ["east"], 60, 1); truck.v = 1;
    const kin = kinOf(w, truck), target = kin.eR + 1;
    const range = outlineRange(truck.geom, kin, truck.route.path);
    const bound = leaveBound(w, truck, target);
    const before = w.kinematicsReport().lateralClearLeaving;
    const clear = w.lateralClear(truck, [rightOf(truck, range.lo, 0.30), farItem(truck)], target);
    return { w, bound, clear, before, after: w.kinematicsReport().lateralClearLeaving };
  },
  returnHold(patch = () => {}) {
    const w = empty("obstacle");
    patch(w);
    const car = place(w, "car", ["east"], 60, 2); car.v = 2;
    const home = w.homeOffset(car);
    car.d = home + 1.2;
    const k = yaw(w, car, -8); // heading back toward home (right)
    car.maneuver = { type: "return", target_offset_m: home, reason_agent_id: null };
    const reseats = w.kinematicsReport().reseats;
    const range = outlineRange(car.geom, k, car.route.path);
    const hw = car.geom.width / 2;
    const run = items => { w.continueManeuver(car, [...items, farItem(car)], () => {}); return car.maneuver ? { hold: car.maneuver.hold } : null; };
    const rows = {
      homeSide: run([rightOf(car, home - hw, 0.1)]),
      leavingSide: run([leftOf(car, range.hi, 0.1)]),
      clear: run([rightOf(car, home - hw, 3)]),
    };
    const thetaE = k.thetaE;
    // At |e_r − home| < 0.15 the return completes (D14, the tracking point).
    k.eR = home + 0.1;
    const done = run([]);
    return { w, rows, thetaE, done, reseats, reseatsAfter: w.kinematicsReport().reseats };
  },
};

test("passOption leaving side: a truck's tail swing refuses a neighbour inside C_max + δ, not one outside", t => {
  const { results, bound } = CASES.truckLeaving();
  t.diagnostic(`truck C_max + δ ${bound.toFixed(4)}`);
  assert.ok(bound > 0.40 && bound < 0.60, `precondition: C_max + δ ${bound} between the two gaps`);
  const [inside, outside] = results;
  assert.equal(inside.maneuver, null, "gap 0.40 < C_max + δ: refused");
  assert.equal(inside.refusals.geometric, inside.before.geometric + 1);
  assert.equal(inside.refusals.margin, inside.before.margin);
  assert.ok(outside.maneuver, "gap 0.60: the 0.25 m constant no longer binds and the geometry clears: taken");
  // Off, the 0.40 gap is outside the legacy 0.25 m band: taken.
  const off = world("obstacle", { eastRate: 0, westRate: 0, kinematics: "off" });
  const truck = place(off, "heavy_vehicle", ["east"], 150); hold(truck); setFront(truck, 170 - 4.25 - 2);
  const { run } = capturePass(off, truck);
  assert.ok(run([rightOf(truck, truck.d - truck.width / 2, 0.40)]).maneuver);
});

test("passOption leaving side: for a car the 0.25 m constant still binds (D9 b); the diagnostic arm drops it (D12)", t => {
  const main = CASES.carLeaving();
  t.diagnostic(`car C_max + δ ${main.bound.toFixed(4)}`);
  assert.ok(main.bound < 0.20, `precondition: C_max + δ ${main.bound} < 0.20`);
  assert.equal(main.maneuver, null, "main arm: refused by the constant");
  assert.equal(main.refusals.margin, main.before.margin + 1);
  assert.equal(main.refusals.geometric, main.before.geometric);
  const diagnostic = CASES.carLeaving(() => {}, { lateralArm: "diagnostic" });
  assert.ok(diagnostic.maneuver, "diagnostic arm: the leaving side uses C_max + δ only, taken");
});

test("moving-away exemption uses C_max + δ from the yawed outline", t => {
  const r = CASES.exemption();
  t.diagnostic(`gap ${r.gapNow.toFixed(4)}, C_max + δ ${r.bound.toFixed(4)}, θe ${r.thetaE}`);
  assert.ok(r.target > kinOf(r.w, r.mover).eR, "the move is to the left; the neighbour is on the leaving side");
  assert.ok(r.gapNow > r.bound && r.gapNow < 0.25, `precondition: gap ${r.gapNow} beyond C_max + δ ${r.bound}, inside 0.25`);
  assert.ok(r.taken, "exempt: the pass is taken");
  assert.equal(r.closer, null, "a neighbour at r0 − (C_max + δ)/2 is not exempt: refused");
  // Yawed: r0 is the yawed outline's leaving edge, not d − w/2.
  const y = r.yawedRows;
  t.diagnostic(`yawed θe ${y.thetaE.toFixed(4)}: r0 ${y.r0.toFixed(4)} vs d − w/2 ${y.legacyEdge.toFixed(4)}, C_max + δ ${y.bound.toFixed(4)}`);
  assert.ok(y.thetaE > 0 && y.legacyEdge - y.r0 > 0.01, "the yawed outline's leaving edge lies beyond d − w/2");
  assert.ok(y.exempt, "yawed: a neighbour between C_max + δ and 0.25 from r0 is exempt");
  assert.equal(y.inside, null, "yawed: one at (C_max + δ)/2 from r0 is refused");
});

test("lateralClear target side: the front overhang's predicted swing beyond 0.2 refuses (D9 b, D21 a)", t => {
  const on = CASES.clearTarget();
  t.diagnostic(`truck targetGeom ${on.targetGeom.toFixed(4)} at 1 m/s, 1 m left`);
  assert.ok(on.targetGeom > 0.2, `precondition: targetGeom ${on.targetGeom} > 0.2`);
  assert.equal(on.clear, false, "on: refused");
  const off = CASES.clearTarget(() => {}, { kinematics: "off" }, on.targetGeom);
  assert.equal(off.clear, true, "off: the 0.2 m band does not reach it");
});

test("lateralClear leaving side is logged, never refused (D22 b)", t => {
  const r = CASES.clearLeaving();
  t.diagnostic(`truck C_max + δ ${r.bound.toFixed(4)}`);
  assert.ok(r.bound > 0.30, `precondition: C_max + δ ${r.bound} > 0.30`);
  assert.equal(r.clear, true);
  assert.equal(r.after, r.before + 1);
});

test("return manoeuvre: bands use the outline and complete on the tracking point", () => {
  const r = CASES.returnHold();
  assert.ok(r.thetaE !== 0, "the state is yawed");
  assert.deepEqual(r.rows, { homeSide: { hold: true }, leavingSide: { hold: true }, clear: { hold: false } });
  assert.equal(r.done, null, "|e_r − home| < 0.15: the return completes");
  assert.equal(r.reseatsAfter, r.reseats, "no re-seat: the yawed state was read as built");
});

test("the prefilter never changes a decision (I5)", () => {
  let dropped = 0;
  const counting = w => {
    const real = w.kinPrefilter.bind(w);
    w.kinPrefilter = (agent, target, items) => { const kept = real(agent, target, items); dropped += items.length - kept.length; return kept; };
  };
  const identity = w => { w.kinPrefilter = (agent, target, items) => items; };
  const strip = value => JSON.parse(JSON.stringify(value, (key, item) => ["w", "truck", "car", "mover", "call"].includes(key) ? undefined : item));
  for (const [name, run] of Object.entries(CASES)) {
    const filtered = run(counting), plain = run(identity);
    assert.deepEqual(strip(filtered), strip(plain), name);
    assert.deepEqual(filtered.w.kinematicsReport(), plain.w.kinematicsReport(), `${name}: kinDiag`);
  }
  for (const options of [{ lateralArm: "diagnostic" }]) {
    const filtered = CASES.carLeaving(counting, options), plain = CASES.carLeaving(identity, options);
    assert.deepEqual(strip(filtered), strip(plain));
    assert.deepEqual(filtered.w.kinematicsReport(), plain.w.kinematicsReport());
  }
  assert.ok(dropped > 0, "the prefilter dropped items");
});

test("capped prediction: on a straight path the proven band decides; on a curve the move is refused (P25 parts 2–3)", () => {
  const straight = empty("obstacle");
  const truck = place(straight, "heavy_vehicle", ["east"], 60, 1); truck.v = 1;
  const kin = kinOf(straight, truck), target = kin.eR + 1, hw = truck.geom.width / 2;
  const bands = lateralBands(straight, truck, target, 0.2, 0.2, { stepsMax: 3 });
  assert.equal(bands.settled, false);
  assert.equal(bands.refuse, false);
  const range = outlineRange(truck.geom, kin, truck.route.path);
  const S = headingReach(truck.geom, 3, truck.v, LATERAL, "other", false);
  // The target side from the proven band hi + S; the leaving side from the closed form (trailingValid holds).
  assert.ok(Math.abs(bands.targetGeom - (range.hi + S - target - hw + bands.prediction.deltaMax)) <= 1e-12);
  assert.ok(Math.abs(bands.leaveGeom - leaveBound(straight, truck, target)) <= 1e-12);
  assert.equal(straight.kinematicsReport().capRefusals, 0);
  // On a turn (junction north-right) the capped prediction refuses for that step and is counted.
  const curve = empty("junction");
  const car = place(curve, "car", ["north-in", "east-out"], 20, 2); car.v = 2;
  const turn = car.route.path.pieces.find(piece => piece.kind === "movement");
  car.s = turn.s0 + 3;
  const pose = car.route.path.offsetPose(car.s, car.d);
  Object.assign(car, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw });
  const capped = lateralBands(curve, car, kinOf(curve, car).eR + 0.8, 0.2, 0.2, { stepsMax: 3 });
  assert.equal(capped.settled, false);
  assert.equal(capped.refuse, true);
  assert.equal(curve.kinematicsReport().capRefusals, 1);
});
// --- Task 9: ahead geometry (G26-D10, D20) --------------------------------------------------------------------------

// engine.js satOverlap (not exported): separating axes of two oriented boxes.
function boxesOverlap(a, b) {
  const ac = Math.cos(a.yaw), as = Math.sin(a.yaw), bc = Math.cos(b.yaw), bs = Math.sin(b.yaw);
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [ux, uy] of [[ac, as], [-as, ac], [bc, bs], [-bs, bc]]) {
    const ra = a.length / 2 * Math.abs(ac * ux + as * uy) + a.width / 2 * Math.abs(-as * ux + ac * uy);
    const rb = b.length / 2 * Math.abs(bc * ux + bs * uy) + b.width / 2 * Math.abs(-bs * ux + bc * uy);
    if (ra + rb - Math.abs(dx * ux + dy * uy) <= 0) return false;
  }
  return true;
}
// A truck on junction north-right (north-in → east-out) with its centre `into` metres past the movement start.
function turningTruck(extra = {}, into = 0, v = 3) {
  const w = empty("junction", extra);
  const truck = place(w, "heavy_vehicle", ["north-in", "east-out"], 20, v); truck.v = v;
  const turn = truck.route.path.pieces.find(piece => piece.kind === "movement");
  truck.s = turn.s0 + into;
  const pose = truck.route.path.offsetPose(truck.s, truck.d);
  Object.assign(truck, { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw });
  return { w, truck, turn };
}
// P20: v_hi = max(v_lo, min(v0, √(lateralAccel/κ))), κ the largest unsigned path.curvature over the probed stretch.
function speedsOf(agent, ahead) {
  const vLo = Math.max(Math.abs(agent.v), LATERAL.minV);
  let kappa = 0;
  for (let step = 0; step <= ahead + 1e-9; step += 0.5) kappa = Math.max(kappa, agent.route.path.curvature(agent.s + step));
  return { vLo, vHi: Math.max(vLo, Math.min(agent.profile.v0, Math.sqrt((agent.limits?.lateralAccel ?? 2.6) / kappa))) };
}

test("probeClear sees the kinematic front-corner sweep that the tangent body misses (D20 a′)", t => {
  const ahead = 6, pad = 0.4;
  const { w, truck } = turningTruck();
  const rects = probeSweep(w, truck, ahead);
  const tangent = [];
  for (let step = 0.5; step <= ahead + 1e-9; step += 0.5) {
    const pose = truck.route.path.offsetPose(truck.s + step, truck.d);
    tangent.push({ x: pose.x, y: pose.y, yaw: pose.yaw, length: truck.length + pad, width: truck.width + pad });
  }
  // A 0.5 m box at a corner of the kinematic sweep (moved 0.3 m inside it) that no padded tangent sample reaches.
  let box = null;
  for (const r of rects) {
    const c = Math.cos(r.yaw), sn = Math.sin(r.yaw);
    for (const [u, l] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const along = u * (r.length / 2 - 0.3), side = l * (r.width / 2 - 0.3);
      const candidate = { x: r.x + along * c - side * sn, y: r.y + along * sn + side * c, yaw: r.yaw, length: 0.5, width: 0.5 };
      if (!tangent.some(item => boxesOverlap(item, candidate))) { box = candidate; break; }
    }
    if (box) break;
  }
  assert.ok(box, "a point of the kinematic sweep outside every tangent sample");
  t.diagnostic(`box at (${box.x.toFixed(2)}, ${box.y.toFixed(2)}) among ${rects.length} sweep rects`);
  assert.equal(w.probeClear(truck, box, ahead, pad), false, "on: the kinematic sweep reaches it");
  const off = turningTruck({ kinematics: "off" });
  assert.equal(off.w.probeClear(off.truck, box, ahead, pad), true, "off: the tangent body misses it");
});

test("probeSweep contains both speed envelopes and is cached per tick", () => {
  const ahead = 10;
  const { w, truck } = turningTruck({}, 0, 1);
  const kin = kinOf(w, truck), { vLo, vHi } = speedsOf(truck, ahead);
  assert.ok(vHi > vLo, `v_hi ${vHi} > v_lo ${vLo}`);
  const ctx = { path: truck.route.path, lat: LATERAL, kind: "other", dTarget: truck.dTarget ?? kin.eR, shuffle: !!truck.shuffle,
    mu: w.physics ? w.physics.friction(truck, Math.abs(kin.vR)).peak : Infinity, dt: DT };
  const expected = [...sweepAhead({ ...kin }, truck.geom, ctx, ahead, vLo), ...sweepAhead({ ...kin }, truck.geom, ctx, ahead, vHi)];
  const first = probeSweep(w, truck, ahead);
  assert.deepEqual(first, expected);
  assert.equal(probeSweep(w, truck, ahead), first, "same tick: the cached array");
  w.step({ observe: false });
  assert.notEqual(probeSweep(w, truck, ahead), first, "after step(): a new one");
});

test("D10: own extent equals d ± w/2 on a straight road at θe 0, and widens outward in a turn by X", () => {
  const w = empty("obstacle");
  const car = place(w, "car", ["east"], 60, 2);
  const own = ownExtent(w, car);
  assert.ok(Math.abs(own.lo - (car.d - car.width / 2)) <= 1e-12 && Math.abs(own.hi - (car.d + car.width / 2)) <= 1e-12);
  // Front-car decisions equal off for the same state: a leader just inside the corridor and one just outside.
  const edge = [];
  for (const nudge of [-0.01, 0.01]) {
    const decision = extra => {
      const v = empty("obstacle", extra);
      const me = place(v, "car", ["east"], 60, 2);
      const other = place(v, "car", ["east"], 75, 0); hold(other);
      // At the corridor's edge: |Δd| = halfLat + corridor ± 0.01 (halfLat = W/2 for an aligned leader).
      other.d = me.d + other.width / 2 + me.width / 2 + 0.2 + 0.015 * me.v + nudge;
      const pose = other.route.path.offsetPose(other.s, other.d);
      Object.assign(other, { x: pose.x, y: pose.y, yaw: pose.yaw });
      v.step({ observe: false });
      return { acc: me.acc, wait: me.waitReason ?? null };
    };
    const on = decision({});
    assert.deepEqual(on, decision({ kinematics: "off" }), `leader nudge ${nudge}`);
    edge.push(on);
  }
  assert.notDeepEqual(edge[0], edge[1], "the corridor edge is exercised: inside and outside decide differently");
  // Mid-turn on north-right (κp < 0): the outer side is +d.
  const { w: tw, truck } = turningTruck({}, 0, 3);
  for (let i = 0; i < 60; i++) { truck.dTarget = 0; tw.integrate(truck); }
  const kin = kinOf(tw, truck), kappa = signedCurvature(truck.route.path, truck.s);
  assert.ok(kappa < 0, `right turn: κp ${kappa}`);
  const ext = ownExtent(tw, truck), hw = truck.geom.width / 2;
  assert.ok(ext.hi - (kin.eR + hw) >= turnOutward(truck.geom, Math.abs(kappa)) - 1e-12);
  // Inner side (I2): the inner-side u = 0 point (the inner rear wheel) is inside the extent.
  const inner = projectExtended(truck.route.path, kin.x + hw * Math.sin(kin.theta), kin.y - hw * Math.cos(kin.theta), kin.sR - truck.geom.length, kin.sR + truck.geom.length);
  assert.ok(ext.lo <= inner.d + 1e-9);
  assert.ok(ext.lo <= kin.eR - hw + 1e-12);
});

test("P29: probeSweep results do not depend on the call order of two agents' probes in a tick", () => {
  const run = order => {
    const w = empty("obstacle");
    const a = place(w, "car", ["east"], 60, 3); a.v = 3;
    const b = place(w, "heavy_vehicle", ["east"], 90, 3); b.v = 3;
    const out = {};
    const probe = agent => { out[agent.id] = probeSweep(w, agent, 6).map(r => ({ ...r })); };
    // b's own decide (here: its dTarget and shuffle set) runs between the probes in one order and before both in the other.
    const decideB = () => { b.dTarget = kinOf(w, b).eR + 1; b.shuffle = true; };
    if (order === "early") { probe(b); probe(a); decideB(); probe(b); }
    else { decideB(); probe(a); probe(b); }
    return out;
  };
  assert.deepEqual(run("early"), run("late"));
});
