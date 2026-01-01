// g26-residuals.mjs <root> <r2|r4|t1> [--settings <json>] [--arm <name>]
// G26 residual measurements (spec §5.4; plan Task 2), run against the tree at <root> so the same tool measures the
// "before" tree and the G26 tree. Prints one JSON document.
//   r2  R2 and R3: the T2 setting of directors.test.mjs ("T2 aggressive drivers stop"): obstacle scene,
//       { eastRate 900, westRate 900, fidelity "detailed" }, aggressiveShare 1, distractionRate 0; seeds 1 2 3 5 7 11
//       × 600 s and seed 2 × 3600 s, each under trafficControl "flagger" and "none". Per run: completions, stalled (no
//       completion in the last 300 s), approach and opposing contacts by severity (contactClass of the root's
//       regress/director-t1.mjs), maneuver_end events with outcome "stalled", wall seconds, and kinematicsReport() when
//       the root has it.
//   r4  R4: the moving-away exemption cases of directors.test.mjs (EAST_57/EAST_155, the seed-3 car beside the front
//       half, the review's braking cases, the seed-3 creep schedule, the pass's own schedule grid and the wider grid
//       with 40 seeded random schedules), with the old trailingClosing and the old swingActual (copied verbatim from
//       directors.test.mjs). The rear-axle values (kinSwing: new bound C_max, new swing under kinStep, P9 δ against the run-max
//       δ_step) are added when the root has studio/sandbox/kinematics.js (Task 11).
//   t1  The six T1 sets (T1_SETS): per run the hard gates of t1Check (reported, not asserted) and per set the contact
//       classes in the shape of fixtures/director-t1-contacts.json. --arm reaches t1Run's world when the root's t1Run takes a
//       fifth (constructor options) parameter; otherwise the output says "not applied".
// --settings <json> is merged into every world's settings; --arm <name> becomes the constructor option lateralArm (r2, t1).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const argv = process.argv.slice(2);
const take = name => {
  const at = argv.indexOf(name);
  return at >= 0 ? argv.splice(at, 2)[1] : undefined;
};
const settingsText = take("--settings"), arm = take("--arm") ?? null;
const extraSettings = settingsText === undefined ? {} : JSON.parse(settingsText);
const [root, mode] = argv;
if (!root || !["r2", "r4", "t1"].includes(mode)) {
  console.error("usage: g26-residuals.mjs <root> <r2|r4|t1> [--settings <json>] [--arm <name>]");
  process.exit(2);
}
const base = pathToFileURL(resolve(root, "studio/sandbox") + "/").href;
const engine = await import(base + "engine.js");
const { SCENARIOS, settingsFor } = await import(base + "scenarios.js");
const t1 = await import(base + "regress/director-t1.mjs");
const t1Source = readFileSync(resolve(root, "studio/sandbox/regress/director-t1.mjs"), "utf8");
const hasKinematics = existsSync(resolve(root, "studio/sandbox/kinematics.js"));
const { DT, LATERAL, SandboxWorld, trailingClosing } = engine;
const kinematics = hasKinematics ? await import(base + "kinematics.js") : null;
const pathModule = hasKinematics ? await import(base + "path.js") : null;

// --- r2 / r3 ------------------------------------------------------------------------------------------------------

const T1 = { eastRate: 900, westRate: 900, fidelity: "detailed", trafficControl: "flagger" };
const OBSTACLE = SCENARIOS.find(item => item.id === "obstacle");

function r2Run(seed, trafficControl, seconds) {
  const started = process.hrtime.bigint();
  const w = new SandboxWorld(OBSTACLE, settingsFor(OBSTACLE, { seed: 7, maxFrames: 0, ...T1, seed, aggressiveShare: 1, distractionRate: 0,
    trafficControl, ...extraSettings }), { allowPolice: true, ...(arm ? { lateralArm: arm } : {}) });
  const zone = t1.t1Zone(w, seed, trafficControl);
  const severities = () => ({ touch: 0, minor: 0, severe: 0 });
  const out = { seed, trafficControl, seconds, completed: 0, lastCompletion_s: null, stalled: false,
    approach: severities(), opposing: severities(), maneuverStalled: 0 };
  let last = 0, lastAt = 0;
  for (let i = 0; i < seconds / DT; i++) {
    const { events } = w.step({ observe: false });
    for (const e of events) {
      if (e.type === "maneuver_end" && e.outcome === "stalled") out.maneuverStalled++;
      if (e.type !== "contact") continue;
      const kind = t1.contactClass(w, zone, e);
      if (kind === "approach" || kind === "opposing") out[kind][e.severity]++;
    }
    if (w.stats.completed !== last) { last = w.stats.completed; lastAt = w.time; }
  }
  out.completed = w.stats.completed;
  out.lastCompletion_s = last ? +lastAt.toFixed(2) : null;
  // README (旗手 3600 s): stalled = no completion in the last 300 s.
  out.stalled = w.time - lastAt >= 300;
  out.wall_s = Number(process.hrtime.bigint() - started) / 1e9;
  if (typeof w.kinematicsReport === "function") out.kinematics = w.kinematicsReport();
  return out;
}

function r2() {
  const runs = [];
  for (const seed of [1, 2, 3, 5, 7, 11]) for (const tc of ["flagger", "none"]) runs.push(r2Run(seed, tc, 600));
  for (const tc of ["flagger", "none"]) runs.push(r2Run(2, tc, 3600));
  return { mode: "r2", runs };
}

// --- r4 ---------------------------------------------------------------------------------------------------------

// Copied verbatim from directors.test.mjs (EAST_57, EAST_155, trailingGap, VEH, swingActual).
const EAST_57 = { type: "motorcycle", length: 1.804050275305286, width: 0.7, d: -0.9, v: 0, vd: 0, profile: { a: 2.139176398461685 } };
const EAST_155 = { d: -1.8276015214763393, halfLat: 0.35, halfLon: 0.9055355677166954, ds: -0.3097380691852831 };
const trailingGap = (mover, object) => mover.d - mover.width / 2 - (object.d + object.halfLat);
const VEH = { car: { length: 4.5, width: 1.85, a: 1.8, b: 2.4, bMax: 8 }, motorcycle: { length: 1.95, width: 0.75, a: 2.6, b: 3.2, bMax: 7 } };
function swingActual(mover, object, target, schedule, shuffle, seconds = 10) {
  const kind = mover.type === "motorcycle" ? "motorcycle" : "other";
  const halfL = mover.length / 2, halfW = mover.width / 2, toward = target > mover.d ? 1 : -1, range = Math.abs(target - mover.d);
  const lo = object.ds - object.halfLon, hi = object.ds + object.halfLon;
  let v = mover.v, vd = (mover.vd ?? 0) * toward, x = 0, moved = 0, worst = 0;
  const outline = [];
  for (let i = 0; i <= 40; i++) outline.push([-halfL + i * mover.length / 40, -halfW]);
  for (let i = 1; i <= 10; i++) outline.push([-halfL, -halfW + i * mover.width / 10], [halfL, -halfW + i * mover.width / 10]);
  for (let step = 0; step * DT < seconds; step++) {
    const a = schedule(step * DT, v);
    const next = Math.max(0, v + a * DT);
    x += (v + next) / 2 * DT;
    v = Math.abs(next) < 1e-3 ? 0 : next;
    let maxLat = v < LATERAL.minV ? 0 : Math.min(LATERAL.cap[kind], v * LATERAL.ratio[kind]);
    if (shuffle) maxLat = Math.max(maxLat, LATERAL.shuffle[kind]);
    const desired = Math.min(maxLat, Math.max(-maxLat, (range - moved) * LATERAL.gain));
    vd += Math.min(LATERAL.ramp * DT, Math.max(-LATERAL.ramp * DT, desired - vd));
    moved += vd * DT;
    const psi = Math.atan2(vd, Math.max(v, LATERAL.crabV)), c = Math.cos(psi), sn = Math.sin(psi);
    for (const [u, l] of outline) {
      const along = x + u * c - l * sn;
      if (along < lo || along > hi) continue;
      worst = Math.max(worst, -halfW - (moved + u * sn + l * c));
    }
    if (x - halfL - 0.5 > hi) break;
  }
  return worst;
}

// The rear-axle columns (Task 11, spec §5.4 R4): the mover as a rear-axle body (class geometry of its type at its
// length and width), started per §3.6 (θe0 = atan2(vd0, max(v0, minV)), κ0 = 0, kin.vd = vd0) at d 0 on a straight
// path, moving toward +range under kinStep with the same schedule. Returned: the new bound C_max(ψ0) (trailingBound),
// whether it applies (ψ0 ≥ 0), the new swing (how far the lowest of the swingActual outline points drops below its start
// value, up to the first reversal ψ < 0, and over the whole run; the run stops when the rear is past the object, as
// swingActual does), the engine-margin δ at the
// start speed (P9: stepToleranceMax at max(v0, minV)) and the run-max δ_step up to the reversal (M4).
function kinSwing(mover, object, target, schedule, shuffle, seconds = 10) {
  const { kinStep, createKinState, trailingBound, stepTolerance, stepToleranceMax, vehicleGeometry } = kinematics;
  const kind = mover.type === "motorcycle" ? "motorcycle" : "other";
  const geom = vehicleGeometry({ type: mover.type, length: mover.length, bodyLength: mover.length, width: mover.width }, { ratio: LATERAL.ratio[kind] });
  const path = new pathModule.RoutePath([[0, 0, 0], [400, 0, 0]], [{ kind: "lane", id: "t", s0: 0, s1: Infinity, lane: { width_m: 4.5 } }]);
  const toward = target > mover.d ? 1 : -1, range = Math.abs(target - mover.d), vd0 = (mover.vd ?? 0) * toward;
  const kin = createKinState(geom, path, 20, 0);
  const psi0 = Math.atan2(vd0, Math.max(Math.abs(mover.v), LATERAL.minV));
  kin.theta = psi0; kin.thetaE = psi0; kin.vd = vd0;
  const halfL = mover.length / 2, halfW = mover.width / 2, hi = object.ds + object.halfLon;
  const outline = [];
  for (let i = 0; i <= 40; i++) outline.push([-halfL + i * mover.length / 40, -halfW]);
  for (let i = 1; i <= 10; i++) outline.push([-halfL, -halfW + i * mover.width / 10], [halfL, -halfW + i * mover.width / 10]);
  // The lowest leaving-side point (the body centre is kin + ℓc·heading; the outline is about the centre). The swing is
  // its drop below the start's lowest point, as the R4 module test (kinematics.test.mjs) measures it.
  const lowest = () => {
    const c = Math.cos(kin.theta), sn = Math.sin(kin.theta), cy = kin.y + geom.centre * sn;
    let low = Infinity;
    for (const [u, l] of outline) low = Math.min(low, cy + u * sn + l * c);
    return low;
  };
  const r0 = lowest(), excursion = () => r0 - lowest();
  let v = mover.v, actual = 0, whole = 0, runDelta = 0, reversed = psi0 < 0;
  for (let step = 0; step * DT < seconds; step++) {
    const next = Math.max(0, v + schedule(step * DT, v) * DT), vAvg = (v + next) / 2;
    v = Math.abs(next) < 1e-3 ? 0 : next;
    kinStep(kin, geom, { path, lat: LATERAL, kind, vAvg, vNew: v, dTarget: range, shuffle, mu: Infinity, dt: DT });
    const e = excursion();
    whole = Math.max(whole, e);
    if (kin.thetaE < 0) reversed = true;
    if (!reversed) { actual = Math.max(actual, e); runDelta = Math.max(runDelta, stepTolerance(geom, kin.vR, kin.thetaE, kin.kappa, DT)); }
    if (kin.x + geom.centre - 20 - halfL - 0.5 > hi) break;
  }
  return { psi0, applies: psi0 >= 0, cMax: trailingBound(geom, Math.max(0, psi0)).cMax, actual, whole, deltaP9: stepToleranceMax(geom, Math.max(mover.v, LATERAL.minV), DT), runDelta };
}

function r4() {
  const { SWING_HOLDS } = engine;
  const out = { mode: "r4", kinematics: hasKinematics ? "present: each case adds kin (kinSwing)" : null };
  const withKin = (row, mover, object, target, schedule, shuffle = false, seconds = 10) =>
    hasKinematics ? { ...row, kin: kinSwing(mover, object, target, schedule, shuffle, seconds) } : row;
  // EAST_57 / EAST_155 (directors.test.mjs:577-584).
  out.east57 = withKin({ gap: trailingGap(EAST_57, EAST_155), closing: trailingClosing(EAST_57, EAST_155, 1.5),
    staticBound: EAST_57.length / 2 * Math.sin(Math.atan(0.7)),
    behind: trailingClosing(EAST_57, { ...EAST_155, ds: -EAST_57.length / 2 - EAST_155.halfLon - 0.01 }, 1.5) },
  EAST_57, EAST_155, 1.5, () => EAST_57.profile.a);
  // The seed-3 car west-26 and rider west-53 beside the front half (:588-592).
  const car = { type: "car", length: 4.62, width: 1.78, d: 0.242, v: 0, vd: 0, profile: { a: 2, b: 2.4, bMax: 8 } };
  const rider = { d: -1.241, halfLat: 0.35, halfLon: 0.93, ds: 1.04 };
  out.west26 = withKin({ gap: 0.243, closing: trailingClosing(car, rider, 1.54) }, car, rider, 1.54, () => car.profile.a);
  // The review's braking cases (:681-686).
  const review = [];
  const object = { ds: -1.5, halfLon: 1.0 };
  for (const v0 of [3, 4]) for (const brake of [-2, -3, -4]) {
    const mover = { type: "car", length: 4.5, width: 1.8, d: 0, v: v0, vd: 0, profile: { a: 2, b: 2.4, bMax: 8 } };
    const schedule = (time, v) => time < 0.3 ? 0 : v > 0 ? brake : 0;
    review.push(withKin({ v0, brake, bound: trailingClosing(mover, object, 2.5), actual: swingActual(mover, object, 2.5, schedule, false) }, mover, object, 2.5, schedule));
  }
  out.review = review;
  // The seed-3 creep schedule (:687-695).
  let creep = 0, creepKin = null;
  const creepSchedule = until => {
    let gone = 0;
    const schedule = (time, v) => gone < until ? (gone += v * DT, v < 0.19 ? 0.5 : 0) : 2.6;
    return (time, v) => { const a = schedule(time, v); return gone < until ? Math.min(a, (0.19 - v) / DT) : a; };
  };
  for (const until of [0.5, 1, 1.5, 2, 2.4]) {
    creep = Math.max(creep, swingActual(car, rider, 1.54, creepSchedule(until), false, 20));
    if (hasKinematics) {
      const k = kinSwing(car, rider, 1.54, creepSchedule(until), false, 20);
      if (creepKin === null || k.actual > creepKin.actual) creepKin = { until, ...k };
    }
  }
  out.seed3CarCreep = { gap: 0.243, bound: trailingClosing(car, rider, 1.54), actual: creep, ...(hasKinematics ? { kin: creepKin } : {}) };
  // The pass's own schedules (the asserted grid of directors.test.mjs) and the wider grid with the 40 random schedules (:697-713).
  const grid = own => {
    let seed = 12345;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let excess = -Infinity, worstCase = null, cases = 0;
    const kin = { asserted: 0, maxMargin: -Infinity, worst: null, unasserted: 0, maxUnasserted: 0, worstUnasserted: null, maxGapP9: -Infinity };
    for (const type of ["car", "motorcycle"]) {
      const size = VEH[type], kind = type === "motorcycle" ? "motorcycle" : "other";
      const profile = { a: size.a, b: size.b, bMax: size.bMax }, top = 1.3 * size.a;
      const schedules = [];
      const add = (label, fn) => { fn.label = label; schedules.push(fn); };
      if (own) {
        for (const accel of [0, 0.5, 1.3 * size.a]) for (const hold of SWING_HOLDS) for (const brake of Number.isFinite(hold) ? [size.b, size.bMax] : [0])
          add(`a ${accel} hold ${hold} brake ${brake}`, (time, v) => time < hold ? accel : v > 0 ? -brake : 0);
      } else {
        for (const accel of [0, 0.5, top]) {
          add(`a ${accel}`, () => accel);
          for (const hold of [0, 0.05, 0.25, 0.33, 0.5, 0.77, 1]) for (const brake of [-size.b, -size.bMax, -size.b / 2])
            add(`a ${accel} for ${hold} s then ${brake}`, (time, v) => time < hold ? accel : v > 0 ? brake : 0);
          add(`a ${accel}, -bMax 0.6-0.9 s, then max`, (time, v) => time < 0.6 ? accel : time < 0.9 ? -size.bMax : top);
        }
        for (let i = 0; i < 40; i++) {
          const pieces = Array.from({ length: 40 }, () => -size.bMax + random() * (size.bMax + top));
          add(`random ${i}`, time => pieces[Math.min(39, Math.floor(time / 0.25))]);
        }
      }
      for (const v0 of [0, 1, 2, 3, 4, 5, 6]) for (const vd0 of [0, LATERAL.cap[kind], -0.3]) for (const shuffle of [false, true])
        for (const ds of [-size.length / 2 - 0.4, -size.length / 4, 0, size.length / 4]) for (const schedule of schedules) {
          const mover = { type, length: size.length, width: size.width, d: 0, v: v0, vd: vd0, profile };
          const obj = { ds, halfLon: 0.9 };
          const actual = swingActual(mover, obj, 2.0, schedule, shuffle);
          const bound = trailingClosing(mover, obj, 2.0);
          cases++;
          if (actual - bound > excess) { excess = actual - bound; worstCase = { type, v0, vd0, shuffle, ds, schedule: schedule.label, bound, actual }; }
          if (hasKinematics) {
            const k = kinSwing(mover, obj, 2.0, schedule, shuffle);
            const cell = { type, v0, vd0, shuffle, ds, schedule: schedule.label, ...k };
            if (k.applies) {
              kin.asserted++;
              const margin = k.actual - (k.cMax + k.runDelta);
              if (margin > kin.maxMargin) { kin.maxMargin = margin; kin.worst = cell; }
              kin.maxGapP9 = Math.max(kin.maxGapP9, k.runDelta - k.deltaP9);
            } else {
              kin.unasserted++;
              if (k.whole > kin.maxUnasserted) { kin.maxUnasserted = k.whole; kin.worstUnasserted = cell; }
            }
          }
        }
    }
    return { cases, maxExcess: excess, worstCase, ...(hasKinematics ? { kin } : {}) };
  };
  out.ownSchedules = grid(true);
  out.grid = grid(false);
  return out;
}

// --- t1 ---------------------------------------------------------------------------------------------------------

function t1All() {
  const { T1_SETS, LIVENESS_S, t1Run, CONTACT_CLASSES } = t1;
  // A root whose t1Run has no options parameter ignores it (read from the source: Function.length stops at the first default).
  const armApplied = arm !== null && /^\s*(export\s+)?function\s+t1Run\s*\([^)]*options/m.test(t1Source);
  const armOptions = arm ? { lateralArm: arm } : {};
  const sets = {};
  for (const [id, [seeds, extra, seconds]] of Object.entries(T1_SETS)) {
    const sum = { flagger: Object.fromEntries(CONTACT_CLASSES.map(key => [key, 0])), none: Object.fromEntries(CONTACT_CLASSES.map(key => [key, 0])) };
    const runs = [];
    for (const seed of seeds) {
      const started = process.hrtime.bigint();
      const f = t1Run(seed, "flagger", { ...extra, ...extraSettings }, seconds, armOptions),
        n = t1Run(seed, "none", { ...extra, ...extraSettings }, seconds, armOptions);
      const gates = {
        opposing: f.opposing, attentiveViolations: f.violations - f.distractedViolations, badReleases: f.badReleases, bothInZone: f.bothInZone,
        simultaneousGoSteps: f.metrics.simultaneous_go_steps, servedBoth: f.metrics.throughput_A > 0 && f.metrics.throughput_B > 0,
        longest: f.longest, longestWait: Math.max(f.longestWait.A, f.longestWait.B),
        longestBetweenEntries: Math.max(f.longestBetweenEntries.A, f.longestBetweenEntries.B), deadGo: f.deadGo, shortGo: f.shortGo,
        releasedClosing: f.releasedClosing,
      };
      gates.pass = gates.opposing === 0 && gates.attentiveViolations === 0 && gates.badReleases === 0 && gates.bothInZone === 0 &&
        gates.simultaneousGoSteps === 0 && gates.servedBoth && gates.longest <= LIVENESS_S && gates.longestWait <= LIVENESS_S &&
        gates.longestBetweenEntries <= LIVENESS_S && gates.deadGo === 0 && gates.shortGo === 0 && gates.releasedClosing === 0;
      for (const key of CONTACT_CLASSES) { sum.flagger[key] += f[key]; sum.none[key] += n[key]; }
      runs.push({ seed, gates, through: { flagger: f.through, none: n.through }, violations: f.violations, distractedViolations: f.distractedViolations,
        contacts: { flagger: Object.fromEntries(CONTACT_CLASSES.map(key => [key, f[key]])), none: Object.fromEntries(CONTACT_CLASSES.map(key => [key, n[key]])) },
        wall_s: Number(process.hrtime.bigint() - started) / 1e9 });
    }
    sets[id] = { contacts: sum, runs };
  }
  return { mode: "t1", arm: arm === null ? null : armApplied ? `applied (lateralArm ${arm})` : "not applied (the root's t1Run takes no options)", sets };
}

const result = mode === "r2" ? r2() : mode === "r4" ? r4() : t1All();
console.log(JSON.stringify({ settings: extraSettings, arm, ...result }, null, 2));
