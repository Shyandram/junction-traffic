// Local structure and parts: permanent crush that changes later contacts, body_bounds_m in the same solver
// frame, part states, and a wheel torn off as a loose body (mass, momentum, trajectory, secondary contact).
// Each case runs the same initial state with crushed outlines on (deform) and off (rigid boxes).
// Run: node physics/structure-check.mjs [--json]
import { PhysicsWorld } from "./world.js";
import { VEHICLE_PRESETS, vehicleSpec } from "./vehicle.js";
import { splitWheel } from "./components.js";
import { createStructure, crushedOutline, depositCrush } from "./structure.js";
import { STIFFNESS } from "./damage.js";
import { overlap } from "./rigid.js";

// The default car's half length and half width. The checks place poles and barriers against this body, so they follow
// the preset (sub-project 2 replaced the 4.5 × 1.85 m legacy car with the sourced sedan).
const HL = VEHICLE_PRESETS.car.length / 2;
const HW = VEHICLE_PRESETS.car.width / 2;
// The side-impact truck starts with its nose 1.025 m from the car's side, as the 8.5 m legacy truck did at y = 6.2.
const TRUCK_Y = HW + 1.025 + VEHICLE_PRESETS.truck.length / 2;

const json = process.argv.includes("--json");
let failures = 0;
const results = {};
const check = (label, ok, detail) => {
  if (!ok) failures++;
  if (!json) console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};
const log = text => { if (!json) console.log(text); };
const DT = 0.01;
const kmh = value => value / 3.6;

function run(world, seconds, onStep) {
  const contacts = [], detached = [];
  for (let t = 0; t < seconds - 1e-9; t += DT) {
    const out = world.step(DT);
    contacts.push(...out.events);
    detached.push(...out.detached);
    onStep?.(world, out);
  }
  return { contacts, detached };
}

// 1. Full-width rigid barrier at the NCAP frontal speed (56.3 km/h), straight and slightly misaligned. A face a
//    fraction of a degree off the wall is still a full-width hit: crush stays (nearly) uniform and the car does
//    not spin. (Calibration against NCAP tests: crush-calibration.mjs.)
log("— Full-width rigid barrier, 56.3 km/h (NCAP frontal speed) —");
{
  const barrier = (mass, yaw) => {
    const world = new PhysicsWorld({ tyres: false });
    const car = world.add("car", { type: "car", x: 0, y: 0, yaw, vx: kmh(56.3), vy: 0, mass });
    world.add("wall", { static: true, x: 3.5, y: 0, length: 1, width: 6, height: 2 });
    run(world, 1.2);
    const crush = car.structure.faces.front.crush;
    return { mass, yaw, front_crush_m: Math.max(...crush), min_crush_m: Math.min(...crush), zone_crush_m: car.damage.crush_m.front,
      rebound_mps: -car.vx, r: car.r };
  };
  const rows = [1300, 1500, 1700, 1900, 2100].map(mass => barrier(mass, 0));
  for (const row of rows) log(`  ${row.mass} kg: residual crush ${(row.front_crush_m * 1000).toFixed(0)} mm (zone ${(row.zone_crush_m * 1000).toFixed(0)} mm), rebound ${row.rebound_mps.toFixed(2)} m/s`);
  const tilted = [1e-5, 1e-3, 0.0175].map(yaw => barrier(1500, yaw));
  for (const row of tilted) log(`  1500 kg, ${row.yaw} rad off: crush ${(row.min_crush_m * 1000).toFixed(0)}–${(row.front_crush_m * 1000).toFixed(0)} mm, yaw rate after ${row.r.toFixed(3)} rad/s`);
  results.barrier = { rows, tilted };
  check("station crush equals the zone crush for one full-width impact", rows.every(row => Math.abs(row.front_crush_m - row.zone_crush_m) < 1e-3 && row.min_crush_m === row.front_crush_m));
  const straight = rows.find(row => row.mass === 1500);
  // A one-corner contact would crush ~0.72 m at the corner and spin the car at ~1.6 rad/s; the small yaw rate
  // left at 1° comes from wall friction on the slightly oblique face.
  check("up to 1° off the wall: still a full-width hit (uniform crush within 5 %, no corner spin)",
    tilted.every(row => row.min_crush_m > 0.95 * straight.front_crush_m && row.front_crush_m < 1.05 * straight.front_crush_m && Math.abs(row.r) < 0.2));
}

// Body-frame crush profile helpers (independent of the outline geometry): the front face's x at lateral y, and
// the setback a narrow obstacle spanning [y0, y1] first meets (the least crush over its width).
const frontCrushAt = (structure, y) => {
  const { coords, crush } = structure.faces.front;
  for (let i = 0; i < coords.length - 1; i++) if (y >= coords[i] - 1e-9 && y <= coords[i + 1] + 1e-9) return crush[i] + (crush[i + 1] - crush[i]) * (y - coords[i]) / (coords[i + 1] - coords[i]);
  return y < coords[0] ? crush[0] : crush.at(-1);
};
const leastCrush = (structure, face, s0, s1) => {
  const { coords } = structure.faces[face];
  const at = face === "front" ? s => frontCrushAt(structure, s) : s => {
    const { crush } = structure.faces[face];
    for (let i = 0; i < coords.length - 1; i++) if (s >= coords[i] - 1e-9 && s <= coords[i + 1] + 1e-9) return crush[i] + (crush[i + 1] - crush[i]) * (s - coords[i]) / (coords[i + 1] - coords[i]);
    return 0;
  };
  return Math.min(at(s0), at(s1), ...coords.filter(s => s > s0 && s < s1).map(at));
};

// A slow second contact after a crash: the same car (reset to the same pose) drives at 2 m/s into a narrow post.
// With deform on, the contact comes later by the station crush over the post's width / speed; with deform off
// (rigid box), at the original time.
function secondContact(crash, post, deform) {
  const world = new PhysicsWorld({ tyres: false, deform });
  const car = crash(world);
  for (const id of [...world.bodies.keys()]) if (id !== "car") world.remove(id);
  Object.assign(car, post.pose);
  world.add("post", { static: true, ...post.body, height: 2 });
  const { contacts } = run(world, post.seconds ?? 1.5);
  const first = contacts.find(contact => contact.agent_ids.includes("post"));
  return { car, world, time_s: first ? first.contact_time_ns / 1e9 : null };
}

// 2. Offset impact crushes only the struck part; a later contact in line with the crushed part comes later by
//    about the crush there / speed; one in line with the intact part is unchanged.
log("\n— 40 % offset rigid barrier at 40 km/h, then a slow second contact with a post —");
{
  const offsetCrash = world => {
    const car = world.add("car", { type: "car", x: 0, y: 0, yaw: 0, vx: kmh(40), vy: 0 });
    // Barrier edge at y = HW − 0.4·W: covers the left 40 % of the car's width.
    world.add("wall", { static: true, x: 3.5, y: HW - 0.8 * HW + 1, length: 1, width: 2, height: 2 });
    run(world, 0.6);
    return car;
  };
  const post = side => ({ pose: { x: 0, y: 0, yaw: 0, vx: 2, vy: 0, r: 0 }, body: { x: 3.0, y: side * 0.7, length: 0.2, width: 0.2 } });
  const rows = {};
  for (const deform of [false, true]) for (const side of [1, -1]) rows[`${deform ? "deform" : "rigid"}-${side > 0 ? "left" : "right"}`] = secondContact(offsetCrash, post(side), deform);
  const d = rows["deform-left"];
  const crush = d.car.structure.faces.front.crush;
  log(`  front crush by station (right → left, mm): ${crush.map(v => (v * 1000).toFixed(0)).join(" ")}`);
  log(`  ${d.car.pieces?.length ?? 0} convex pieces: ${JSON.stringify(d.car.pieces?.map(piece => piece.map(p => p.map(v => +v.toFixed(3)))))}`);
  for (const [key, row] of Object.entries(rows)) log(`  ${key.padEnd(13)} post contact at ${row.time_s?.toFixed(3) ?? "—"} s`);
  results.offset = Object.fromEntries(Object.entries(rows).map(([key, row]) => [key, { time_s: row.time_s, pieces: row.car.pieces }]));
  const delay = d.time_s - rows["rigid-left"].time_s;
  const setback = leastCrush(d.car.structure, "front", 0.6, 0.8);
  check("offset crush is local: struck 40 % crushed, the rest intact", crush.at(-1) > 0.1 && crush.filter((_, i) => d.car.structure.faces.front.coords[i] < 0.1).every(v => v === 0),
    `left end ${(crush.at(-1) * 1000).toFixed(0)} mm`);
  check("a second contact on the crushed part comes later by crush / speed", delay > 0.05 && Math.abs(delay - setback / 2) < 0.015,
    `delay ${(delay * 1000).toFixed(0)} ms; station crush over the post ${(setback * 1000).toFixed(0)} mm at 2 m/s → ${(setback / 2 * 1000).toFixed(0)} ms`);
  check("a second contact on the intact part is unchanged", Math.abs(rows["deform-right"].time_s - rows["rigid-right"].time_s) < 1e-6);
  const bounds = d.world.observation().find(row => row.id === "car").body_bounds_m;
  check("body_bounds_m keeps the envelope (intact corner still at full length)", bounds.max[0] === HL);
}

// 2b. Dents in the middle of a face: a centre pole in the bumper and a pole in the door. Neither reaches a corner,
//     so the envelope is unchanged, but a later contact at the dent meets the crushed surface.
log("\n— Pole dents (bumper centre, front door), then a second contact at the dent —");
{
  const poleFront = world => {
    const car = world.add("car", { type: "car", x: 0, y: 0, yaw: 0, vx: kmh(30), vy: 0 });
    world.add("pole", { static: true, x: HL + 0.5 + 0.15, y: 0, length: 0.3, width: 0.3, height: 2 });
    run(world, 0.8);
    return car;
  };
  const front = deform => secondContact(poleFront, { pose: { x: 0, y: 0, yaw: 0, vx: 2, vy: 0, r: 0 }, body: { x: HL + 0.5 + 0.15, y: 0, length: 0.3, width: 0.3 } }, deform);
  const doorX = 2 * HL * 0.07;
  const poleDoor = world => {
    const car = world.add("car", { type: "car", x: 0, y: 0, yaw: 0, vx: 0, vy: -kmh(25) });
    world.add("pole", { static: true, x: doorX, y: -(HW + 0.5 + 0.15), length: 0.3, width: 0.3, height: 2 });
    run(world, 0.8);
    return car;
  };
  const door = deform => secondContact(poleDoor, { pose: { x: 0, y: 0, yaw: 0, vx: 0, vy: -2, r: 0 }, body: { x: doorX, y: -(HW + 0.5 + 0.15), length: 0.3, width: 0.3 } }, deform);
  const cases = { front: [front(false), front(true)], door: [door(false), door(true)] };
  for (const [name, [rigid, deformed]] of Object.entries(cases)) {
    const face = name === "front" ? "front" : "right";
    const [s0, s1] = name === "front" ? [-0.15, 0.15] : [doorX - 0.15, doorX + 0.15];
    const setback = leastCrush(deformed.car.structure, face, s0, s1);
    const delay = deformed.time_s - rigid.time_s;
    const row = deformed.world.observation().find(item => item.id === "car");
    log(`  ${name}: max crush ${(Math.max(...deformed.car.structure.faces[face].crush) * 1000).toFixed(0)} mm, ${deformed.car.pieces?.length ?? 0} convex pieces; second contact rigid ${rigid.time_s?.toFixed(3)} s, deform ${deformed.time_s?.toFixed(3)} s; body_bounds_m ${JSON.stringify(row.body_bounds_m)}`);
    results[`pole_${name}`] = { rigid: rigid.time_s, deform: deformed.time_s, setback, pieces: deformed.car.pieces, bounds: row.body_bounds_m };
    check(`${name} pole dent delays a second contact at the dent by crush / speed`, setback > 0.1 && Math.abs(delay - setback / 2) < 0.015,
      `delay ${(delay * 1000).toFixed(0)} ms; crush over the pole ${(setback * 1000).toFixed(0)} mm at 2 m/s → ${(setback / 2 * 1000).toFixed(0)} ms`);
    check(`${name} pole dent leaves the envelope at full size`, row.body_bounds_m.max[0] === HL && row.body_bounds_m.min[1] === -HW);
  }
}

// 2c. Shape bookkeeping under many dents: random crush on all faces (corners, overlapping dents, deep hits).
//     Every face keeps as many crush values as stations, all finite; pieces are convex and counter-clockwise;
//     and on a 2 cm grid the pieces cover exactly the points behind every face's crush profile.
log("\n— Random multi-face dents: pieces against the exact crushed region —");
{
  let seed = 11;
  const rand = (lo, hi) => { seed = (seed * 16807) % 2147483647; return lo + (hi - lo) * seed / 2147483647; };
  const profile = (face, s) => {
    const { coords, crush } = face;
    if (s <= coords[0]) return crush[0];
    if (s >= coords.at(-1)) return crush.at(-1);
    let i = 0;
    while (coords[i + 1] < s) i++;
    return crush[i] + (crush[i + 1] - crush[i]) * (s - coords[i]) / (coords[i + 1] - coords[i]);
  };
  const inPiece = (piece, [x, y], margin) => piece.every((p, i) => {
    const q = piece[(i + 1) % piece.length];
    return (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]) >= -margin * Math.hypot(q[0] - p[0], q[1] - p[1]);
  });
  let worst = { miss: 0, extra: 0, pieces: 0, bad: 0, trials: 0, collapsed: 0 };
  for (let trial = 0; trial < 240; trial++) {
    // Mostly cars and vans; every sixth a motorcycle or bicycle (side crush can pass the centreline); every third
    // trial has many small hits (more than MAX_PIECES pieces, so the bounded merge runs).
    const type = trial % 6 === 5 ? (trial % 12 === 5 ? "motorcycle" : "bicycle") : trial % 5 === 4 ? "van" : "car";
    const spec = vehicleSpec(type);
    const structure = createStructure(spec);
    const hx = spec.length / 2, hy = spec.width / 2;
    const many = trial % 3 === 2;
    for (let k = 0, n = many ? 10 + Math.floor(rand(0, 20)) : 1 + Math.floor(rand(0, 6)); k < n; k++) {
      const zone = ["front", "rear", "left", "right"][Math.floor(rand(0, 4))];
      const lx = zone === "front" ? hx : zone === "rear" ? -hx : rand(-hx, hx);
      const ly = zone === "left" ? hy : zone === "right" ? -hy : rand(-hy, hy);
      depositCrush(structure, zone, lx, ly, many ? rand(0.05, 0.6) : rand(0.2, 2), many ? rand(1e3, 4e4) : rand(5e3, 1.5e5));
    }
    worst.trials++;
    const faces = Object.values(structure.faces);
    if (faces.some(face => face.coords.length !== face.crush.length || face.coords.length !== face.energy.length || face.crush.some(v => !Number.isFinite(v)))) { worst.bad++; continue; }
    const shape = crushedOutline(structure);
    const pieces = shape?.pieces ?? [];
    worst.pieces = Math.max(worst.pieces, pieces.length);
    const convex = pieces.every(piece => piece.length >= 3 && piece.every((p, i) => {
      const a = piece[(i + piece.length - 1) % piece.length], b = piece[(i + 1) % piece.length];
      return (p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0]) >= -1e-9; // left turn (or straight) at every vertex
    }));
    if (!convex) { worst.bad++; continue; }
    let miss = 0, extra = 0;
    const { front, rear, left, right } = structure.faces;
    const insideAt = (x, y) => x <= hx - profile(front, y) && x >= -hx + profile(rear, y) && y <= hy - profile(left, x) && y >= -hy + profile(right, x);
    let any = false;
    for (let x = -hx + 0.01; x < hx; x += 0.02) for (let y = -hy + 0.01; y < hy; y += 0.02) {
      const margin = 1e-6;
      const inside = insideAt(x, y);
      any ||= inside;
      const clear = x < hx - profile(front, y) - 0.002 && x > -hx + profile(rear, y) + 0.002 && y < hy - profile(left, x) - 0.002 && y > -hy + profile(right, x) + 0.002;
      const covered = pieces.some(piece => inPiece(piece, [x, y], margin));
      if (clear && !covered) miss++;
      // Points just outside an edge (within 2 mm), or within the merge depth (2 cm) of the body along x after the
      // bounded merge (used whenever the exact pieces number more than 16), are not counted as added material.
      if (covered && !inside && !pieces.some(piece => inPiece(piece, [x, y], -0.002))) continue;
      if (covered && !inside && [-0.02, 0.02].some(dx => insideAt(x + dx, y))) continue;
      if (covered && !inside) { extra++; if (extra > worst.extra) worst.extraAt = { trial, type, pieces: pieces.length, x: +x.toFixed(3), y: +y.toFixed(3) }; }
    }
    // Crushed through (opposite faces met): the outline is the 1 cm residual, which is outside the empty region.
    if (!any && pieces.length === 1) { worst.collapsed++; continue; }
    worst.miss = Math.max(worst.miss, miss);
    worst.extra = Math.max(worst.extra, extra);
  }
  log(`  ${worst.trials} random structures (cars, vans, motorcycles, bicycles; a third with 10–29 small hits): inconsistent or non-convex ${worst.bad}, worst missing grid points ${worst.miss}, worst extra grid points ${worst.extra}, most pieces ${worst.pieces}, crushed through ${worst.collapsed}`);
  results.fuzz = worst;
  check("random dents: consistent stations, convex pieces, pieces cover the crushed region (no missing material)", worst.bad === 0 && worst.miss === 0);
  check("random dents: pieces add no material beyond the crushed region (bounded merge: within 2 cm)", worst.extra === 0,
    `worst ${worst.extra} grid points of 2 cm${worst.extraAt ? ` ${JSON.stringify(worst.extraAt)}` : ""}`);

  // A hit on one face, then on the opposite face: the first dent stays where it was.
  const structure = createStructure(vehicleSpec("car"));
  depositCrush(structure, "front", HL, 0.75, 0.4, 6e4);
  const before = JSON.stringify(structure.faces.front);
  depositCrush(structure, "rear", -HL, 0.6, 0.4, 4e4);
  const faces = Object.values(structure.faces);
  check("opposite-face hits keep each face's stations and crush aligned", JSON.stringify(structure.faces.front) === before
    && faces.every(face => face.coords.length === face.crush.length && face.crush.every(Number.isFinite)));
}

// 2d. A wall meeting both shoulders of a centre notch squarely: one contact across both, no spin.
{
  const world = new PhysicsWorld({ tyres: false });
  const car = world.add("car", { type: "car", x: 0, y: 0, yaw: 0, vx: kmh(30), vy: 0 });
  world.add("pole", { static: true, x: HL + 0.5 + 0.15, y: 0, length: 0.3, width: 0.3, height: 2 });
  run(world, 0.8);
  world.remove("pole");
  Object.assign(car, { x: 0, y: 0, yaw: 0, vx: 4, vy: 0, r: 0 });
  world.add("wall", { static: true, x: 3.5, y: 0, length: 1, width: 6, height: 2 });
  run(world, 1.2);
  check("a wall squarely on both shoulders of a notch does not spin the car", Math.abs(car.r) < 0.01 && Math.abs(car.vy) < 0.01, `r ${car.r.toFixed(4)} rad/s, vy ${car.vy.toFixed(4)} m/s`);
}

// 2e. Cases from the adversarial review of the pieces.
log("\n— Review cases: deep notch among many dents, narrow bodies, stepped faces, seams —");
{
  const coveredBy = (pieces, [x, y]) => pieces.some(piece => piece.every((p, i) => {
    const q = piece[(i + 1) % piece.length];
    return (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]) >= -1e-9;
  }));
  // A 0.6 m pole notch in the bumper plus many narrow door dents (more than MAX_PIECES pieces): the bounded merge
  // must not fill the notch back in.
  const notch = [];
  for (const n of [6, 8, 10, 20]) {
    const structure = createStructure(vehicleSpec("car"));
    depositCrush(structure, "front", HL, 0, 0.3, 6e4);
    for (let k = 0; k < n; k++) depositCrush(structure, "left", -2 + k * 4 / n, HW, 0.05, 3e3 * (1 + k % 3));
    const { pieces } = crushedOutline(structure);
    notch.push({ n, pieces: pieces.length, filled: coveredBy(pieces, [2.0, 0]) });
  }
  log(`  pole notch + n door dents: ${notch.map(row => `n ${row.n}: ${row.pieces} pieces${row.filled ? " NOTCH FILLED" : ""}`).join(", ")}`);
  check("a deep notch stays open however many other dents there are", notch.every(row => !row.filled));

  // Narrow bodies: a side crush past the centreline removes material up to the crushed line; crushed through
  // from both sides, the body keeps a small residual instead of reading as undamaged.
  // (A 0.8 m wide car: its 0.45 m side crush passes the centreline; a bicycle's 0.3 m reaches it.)
  // The synthetic narrow car keeps the 4.5 m length the dent spacing below was laid out for.
  const narrow = [["car", { width: 0.8, length: 4.5 }], ["bicycle", {}]].map(([type, size]) => {
    const spec = vehicleSpec(type, size), hy = spec.width / 2;
    const structure = createStructure(spec);
    for (let x = -spec.length / 2; x <= spec.length / 2; x += 0.3) depositCrush(structure, "left", x, hy, 0.4, 5e4);
    // Crushed reach at mid-length (x = 0), where the hits overlap.
    const { coords, crush } = structure.faces.left;
    const i = coords.findIndex((c, k) => c <= 0 && coords[k + 1] >= 0);
    const deepest = crush[i] + (crush[i + 1] - crush[i]) * (0 - coords[i]) / (coords[i + 1] - coords[i]);
    const pieces = crushedOutline(structure).pieces;
    const reach = Math.max(...pieces.map(piece => {
      // Highest y of this piece at x = 0 (its section there), if it spans x = 0.
      let top = -Infinity;
      piece.forEach((p, k) => {
        const q = piece[(k + 1) % piece.length];
        if ((p[0] - 0) * (q[0] - 0) <= 0 && p[0] !== q[0]) top = Math.max(top, p[1] + (q[1] - p[1]) * (0 - p[0]) / (q[0] - p[0]));
      });
      return top;
    }));
    const maxY = reach;
    for (let x = -spec.length / 2; x <= spec.length / 2; x += 0.3) depositCrush(structure, "right", x, -hy, 0.4, 5e4);
    const through = crushedOutline(structure);
    return { type, hy, deepest, maxY, centreGone: !coveredBy(through.pieces, [0, 0]), through: Math.max(...through.pieces.flat().map(p => Math.abs(p[1]))) };
  });
  log(`  ${narrow.map(row => `${row.type}: half width ${row.hy} m, left crush ${row.deepest.toFixed(2)} m → body reaches y ${row.maxY.toFixed(3)}; both sides → residual half width ${row.through?.toFixed(3)}`).join("; ")}`);
  check("narrow bodies: a side crush past the centreline is applied", narrow.every(row => Math.abs(row.maxY - (row.hy - row.deepest)) < 1e-6));
  check("crushed from both sides past the centre, the middle is gone; a body crushed through keeps a 1 cm residual (not the undamaged rectangle)",
    narrow[0].centreGone && narrow[1].through < 0.01);

  // A full-width frontal after a shallow earlier dent on one half (a stepped face): still a full-width hit. The dent is
  // given as a depth; its energy over the 0.9 m contact inverts the Campbell deposit, E = span·(A + B·C)²/(2B), with the
  // car's front coefficients (the 1200 J and 2000 J it replaces gave 8.8 mm and 24.2 mm with the pre-library ones).
  const [frontA, frontB] = STIFFNESS.car.front;
  const dentEnergy = depth => 0.9 * (frontA + frontB * depth) ** 2 / (2 * frontB);
  const stepped = depth => {
    const world = new PhysicsWorld({ tyres: false });
    const car = world.add("car", { type: "car", x: 0, y: 0, yaw: 0, vx: kmh(56), vy: 0 });
    if (depth) { depositCrush(car.structure, "front", HL, 0.5, 0.9, dentEnergy(depth)); car.pieces = crushedOutline(car.structure).pieces; }
    world.add("wall", { static: true, x: 3.5, y: 0, length: 1, width: 6, height: 2 });
    run(world, 0.6);
    const f = car.structure.faces.front;
    const side = pred => Math.max(...f.crush.filter((_, i) => pred(f.coords[i])));
    return { r: car.r, left: side(c => c > 0.1), right: side(c => c < -0.1) };
  };
  const steps = [0, 0.009, 0.024].map(stepped);
  log(`  56 km/h full-width wall after a shallow left-half dent: ${steps.map((row, i) => `${["none", "9 mm", "24 mm"][i]}: r ${row.r.toFixed(3)} rad/s, crush left ${(row.left * 1000).toFixed(0)} right ${(row.right * 1000).toFixed(0)} mm`).join("; ")}`);
  check("a face stepped by a shallow dent still takes a full-width hit (no spin, both halves crushed)",
    steps.every(row => Math.abs(row.r) < 0.01 && row.right > 0.3 && row.left > 0.3));

  // A pole overlapping a door-dented car right at the internal seam between two pieces: pushed out of the front,
  // not sideways through the seam.
  const seamCase = () => {
    const world = new PhysicsWorld({ tyres: false, damage: false });
    const car = world.add("car", { type: "car", x: 0, y: 0, yaw: 0, vx: 0, vy: 0 });
    depositCrush(car.structure, "left", 0, HW, 0.8, 3e4);
    car.pieces = crushedOutline(car.structure).pieces;
    const seam = Math.max(...car.pieces.flat().filter(p => p[0] > HL - 0.05 && p[1] < HW - 0.025).map(p => p[1]));
    const pole = world.add("pole", { static: true, x: HL + 0.15 - 0.2, y: seam, length: 0.3, width: 0.3, height: 2 });
    return overlap(car, pole);
  };
  const seamHit = seamCase();
  check("overlap at a seam between pieces pushes out of the real face", seamHit && Math.abs(seamHit.normal[0] - 1) < 1e-9 && Math.abs(seamHit.depth - 0.2) < 1e-6,
    JSON.stringify(seamHit));
}

// 3. Full frontal: bounds and parts after the crash, in the same frame as the pose.
log("\n— Frontal crash: body_bounds_m and parts —");
{
  const world = new PhysicsWorld({ tyres: false });
  const car = world.add("car", { type: "car", x: 0, y: 0, yaw: 0.3, vx: kmh(56.3) * Math.cos(0.3), vy: kmh(56.3) * Math.sin(0.3) });
  world.add("wall", { static: true, x: 3.5 * Math.cos(0.3), y: 3.5 * Math.sin(0.3), yaw: 0.3, length: 1, width: 6, height: 2 });
  run(world, 1.0);
  const row = world.observation().find(item => item.id === "car");
  const crush = Math.max(...car.structure.faces.front.crush);
  log(`  crush ${(crush * 1000).toFixed(0)} mm, body_bounds_m ${JSON.stringify(row.body_bounds_m)}`);
  log(`  components ${row.components.map(part => `${part.id}:${part.state}`).join(", ")}`);
  results.frontal = { crush, bounds: row.body_bounds_m, components: row.components };
  check("body_bounds_m front = half length − crush (body frame, rotated pose)", Math.abs(row.body_bounds_m.max[0] - (HL - crush)) < 2e-3
    && row.body_bounds_m.min[0] === -HL && row.body_bounds_m.max[1] === HW);
  const state = id => row.components.find(part => part.id === id)?.state ?? "intact";
  check("frontal parts: radar, lamps and radiator failed, powertrain hit; rear and doors intact",
    state("radar-front") === "failed" && state("lamp-front-left") === "failed" && state("radiator") === "failed"
    && state("powertrain") !== "intact" && state("lamp-rear-left") === "intact" && state("door-front-left") === "intact");
}

// 4. Side impact at the front-left wheel by a heavy striker: suspension, tyre, steering and doors change; the
//    wheel is torn off and continues as a loose body; a following car runs into it.
log("\n— Side impact at the front-left wheel: wheel torn off —");
{
  const build = parkedPose => {
    const world = new PhysicsWorld({ tyres: true });
    const car = world.add("car", { type: "car", x: 0, y: 0, yaw: 0, vx: 8, vy: 0 });
    car.setControl({ ax: 0, steer: 0 });
    const truck = world.add("truck", { type: "truck", x: car.spec.a + 0.6, y: TRUCK_Y, yaw: -Math.PI / 2, vx: 0, vy: -14 });
    truck.setControl({ ax: 0, steer: 0 });
    if (parkedPose) world.add("parked", { type: "car", ...parkedPose, vx: 0, vy: 0 }).setControl({ ax: 0, steer: 0 });
    return { world, car };
  };
  // The wheel's path depends on its contacts with the car and truck, so trace it once without the parked car,
  // then park a car broadside across where the wheel is 8 s in (far past where the car and truck stop). The run is
  // deterministic and the parked car is out of reach until then, so the wheel follows the same path up to it.
  const probe = build(null).world, probeTrace = [];
  run(probe, 8, w => { const item = w.objects()[0]; if (item) probeTrace.push([...item.position_m, ...item.velocity_mps]); });
  const [px, py, , pvx, pvy] = probeTrace.at(-1);
  const { world, car } = build({ x: px, y: py, yaw: Math.atan2(pvy, pvx) + Math.PI / 2 });
  const massBefore = car.spec.mass;
  let split = null;
  const trace = [], badRows = [];
  const { contacts, detached } = run(world, 60, (w, out) => {
    for (const event of out.detached) {
      const wheel = w.get(event.object_id);
      split = { event, car_mass: car.spec.mass, wheel_mass: wheel.mass_kg };
    }
    const row = w.objects()[0];
    if (row) {
      trace.push([w.time, row.position_m[0], row.position_m[1], Math.hypot(row.velocity_mps[0], row.velocity_mps[1]), row.physics_state]);
      // physics.objects contract: a settled part has zero velocity.
      if (row.physics_state === "settled" && row.velocity_mps.some(v => v !== 0)) badRows.push(row);
    }
  });
  const objects = world.objects();
  const row = world.observation().find(item => item.id === "car");
  const wheelHits = contacts.filter(contact => contact.agent_ids.some(id => id.includes(":wheel-")));
  log(`  detached ${detached.map(event => `${event.component_id} → ${event.object_id} (${event.mass_kg} kg) at ${event.time_s.toFixed(3)} s`).join(", ") || "none"}`);
  if (trace.length) {
    const sample = trace.filter((_, i) => i % 500 === 0 || i === trace.length - 1 || (trace[i - 1] && trace[i - 1][4] !== trace[i][4]));
    log(`  wheel path ${sample.map(([t, x, y, v, s]) => `${t.toFixed(1)}s (${x.toFixed(1)}, ${y.toFixed(1)}) ${v.toFixed(1)} m/s ${s}`).join(" → ")}`);
  }
  log(`  contacts with the loose wheel: ${wheelHits.map(contact => `${contact.agent_ids.join("×")} ${contact.kind} ${contact.closing_speed_mps.toFixed(1)} m/s`).join(", ") || "none"}`);
  log(`  components ${row.components.map(part => `${part.id}:${part.state}`).join(", ")}`);
  log(`  object row ${JSON.stringify(objects[0] && { ...objects[0], position_m: objects[0].position_m.map(v => +v.toFixed(2)), velocity_mps: objects[0].velocity_mps.map(v => +v.toFixed(2)) })}`);
  results.detach = { detached, trace, objects, components: row.components, wheel_contacts: wheelHits };
  check("the struck front-left wheel is torn off as a loose body", detached.length === 1 && detached[0].component_id === "wheel-front-left"
    && objects.length === 1 && objects[0].kind === "detached_component" && objects[0].source_agent_id === "car" && objects[0].source_component_id === "wheel-front-left");
  check("mass is transferred, not duplicated", split && Math.abs(split.car_mass + split.wheel_mass - massBefore) < 1e-9,
    split && `${massBefore} kg = ${split.car_mass} + ${split.wheel_mass}`);
  const wheelRecord = row.components.find(part => part.id === "wheel-front-left");
  check("the wheel record is detached and keeps the tyre fault id", wheelRecord?.state === "detached" && wheelRecord.fault_ids?.includes("car:wheel-front-left:tyre"));
  const state = id => row.components.find(part => part.id === id)?.state ?? "intact";
  check("suspension failed, steering limited, front door hit, rear right intact",
    state("suspension-front-left") === "failed" && state("steering") !== "intact" && state("door-front-left") !== "intact" && state("suspension-rear-right") === "intact");
  check("the loose wheel moves and later settles; settled rows have zero velocity", trace.some(item => item[3] > 1) && trace.at(-1)[4] === "settled" && !badRows.length);
  const parkedHit = wheelHits.find(contact => contact.agent_ids.includes("parked"));
  check("the loose wheel hits the parked car (secondary contact, damage on the parked car)", parkedHit && world.get("parked").damage.impacts > 0,
    parkedHit && `${parkedHit.closing_speed_mps.toFixed(1)} m/s at ${(parkedHit.contact_time_ns / 1e9).toFixed(2)} s, parked car ${JSON.stringify(world.get("parked").damage.crush_m)}`);
  check("vehicle observation leaves the loose wheel out", !world.observation().some(item => item.id.includes(":wheel-")));

  // A settled wheel struck again is "moving" in the same step's row.
  const wheel = world.get("car:wheel-front-left");
  const striker = world.add("striker", { type: "car", x: wheel.x, y: wheel.y + 8, yaw: -Math.PI / 2, vx: 0, vy: -10 });
  striker.setControl({ ax: 0, steer: 0 });
  let restruck = null;
  for (let i = 0; i < 200 && !restruck; i++) {
    const out = world.step(DT);
    if (out.events.some(event => event.agent_ids.includes("striker") && event.agent_ids.includes(wheel.id))) restruck = world.objects()[0];
  }
  check("a settled wheel struck again reports moving with its new velocity", restruck?.physics_state === "moving" && restruck.velocity_mps.some(v => v !== 0),
    restruck && `${restruck.physics_state} ${restruck.velocity_mps.map(v => v.toFixed(2)).join(", ")}`);
}

// 4b. Telemetry loss on the wheel that is torn off: the wheel's data are hidden, but the missing wheel is still
//     reported as detached (its loose body is in physics.objects).
{
  const world = new PhysicsWorld({ tyres: true });
  const car = world.add("car", { type: "car", x: 0, y: 0, yaw: 0, vx: 8, vy: 0 });
  car.setControl({ ax: 0, steer: 0 });
  car.setFaults([{ id: "tl", kind: "telemetry_loss", component_id: "wheel-front-left", start_s: 0 }]);
  const truck = world.add("truck", { type: "truck", x: car.spec.a + 0.6, y: TRUCK_Y, yaw: -Math.PI / 2, vx: 0, vy: -14 });
  truck.setControl({ ax: 0, steer: 0 });
  run(world, 1);
  const record = world.observation().find(item => item.id === "car").components.find(part => part.id === "wheel-front-left");
  check("under wheel telemetry loss a torn-off wheel still reads detached", world.objects().length === 1 && record?.state === "detached" && record.observed !== false,
    JSON.stringify(record));
  const wheelRow = world.observation().find(item => item.id === "car").wheels.find(item => item.id === "front-left");
  check("…and its wheel telemetry stays hidden", wheelRow && wheelRow.observed === false && wheelRow.detached === true && wheelRow.load_n === undefined, JSON.stringify(wheelRow));
}

// 4c. A pedestrian struck by a car gets no vehicle parts (no doors, suspension or tyre faults).
{
  const world = new PhysicsWorld({ tyres: false });
  world.add("car", { type: "car", x: 0, y: 0, yaw: 0, vx: 15, vy: 0 });
  world.add("ped", { type: "pedestrian", x: 3.0, y: 0, yaw: Math.PI / 2, vx: 0, vy: 0, length: 0.5, width: 0.5, height: 1.7, mass: 75 });
  const { contacts } = run(world, 0.5);
  const ped = world.observation().find(item => item.id === "ped");
  check("a struck pedestrian has no vehicle part records", !(ped.components ?? []).length && !world.get("ped").faults, JSON.stringify(ped.components ?? []));
  // Codex 2026-11-22: the pedestrian's slot in the contact's damage is null (no car crush data on a pedestrian).
  const hit = contacts.find(contact => contact.agent_ids.includes("ped"));
  const slot = hit && hit.damage?.[hit.agent_ids.indexOf("ped")];
  const carSlot = hit && hit.damage?.[hit.agent_ids.indexOf("car")];
  check("pedestrian contact: the pedestrian's damage entry is null, the car's is reported; no crush record on the pedestrian",
    hit?.kind === "pedestrian" && slot === null && carSlot && !ped.damage, hit && JSON.stringify({ kind: hit.kind, damage: hit.damage, ped_damage: ped.damage ?? null }));
}

// 5. Momentum bookkeeping of the split itself (the function world.js uses), over moving, spinning poses with
//    each wheel, and in a world: the same crash with and without detachment ends the detaching step with the
//    same total linear momentum (the split moves momentum between bodies, it does not create any).
log("\n— Momentum at detachment —");
{
  const spec = vehicleSpec("car");
  const momentum = parts => parts.reduce((sum, { m, I, x, y, vx, vy, r }) =>
    ({ px: sum.px + m * vx, py: sum.py + m * vy, L: sum.L + I * r + m * (x * vy - y * vx) }), { px: 0, py: 0, L: 0 });
  let worst = { p: 0, L: 0, mass: 0, inertia: 0 };
  let seed = 7;
  const rand = (lo, hi) => { seed = (seed * 16807) % 2147483647; return lo + (hi - lo) * seed / 2147483647; };
  for (let i = 0; i < 200; i++) {
    const body = { x: rand(-50, 50), y: rand(-50, 50), yaw: rand(-Math.PI, Math.PI), vx: rand(-20, 20), vy: rand(-20, 20), r: rand(-3, 3) };
    const wheel = ["front-left", "front-right", "rear-left", "rear-right"][i % 4];
    const { vehicle, wheel: w } = splitWheel(body, spec, wheel, [18, 0.65, 0.22]);
    const before = momentum([{ m: spec.mass, I: spec.inertia, ...body }]);
    // Exact bookkeeping: the rest at its own centre of mass.
    const [cx, cy] = vehicle.rest_centre;
    const after = momentum([{ m: vehicle.mass, I: vehicle.inertia, ...vehicle, x: cx, y: cy }, { m: w.mass, I: w.inertia, ...w }]);
    // As integrated: the rest keeps the old reference point.
    const asRun = momentum([{ m: vehicle.mass, I: vehicle.inertia, ...vehicle, x: body.x, y: body.y }, { m: w.mass, I: w.inertia, ...w }]);
    const kinetic = parts => parts.reduce((sum, { m, I, vx, vy, r }) => sum + 0.5 * m * (vx * vx + vy * vy) + 0.5 * I * r * r, 0);
    const keBefore = kinetic([{ m: spec.mass, I: spec.inertia, ...body }]);
    const keAfter = kinetic([{ m: vehicle.mass, I: vehicle.inertia, ...vehicle }, { m: w.mass, I: w.inertia, ...w }]);
    const scale = Math.hypot(before.px, before.py) || 1;
    worst.p = Math.max(worst.p, Math.hypot(after.px - before.px, after.py - before.py) / scale);
    worst.L = Math.max(worst.L, Math.abs(after.L - before.L) / Math.max(1, Math.abs(before.L)));
    worst.asRunL = Math.max(worst.asRunL ?? 0, Math.abs(asRun.L - before.L) / Math.max(1, Math.abs(before.L)));
    worst.ke = Math.max(worst.ke ?? 0, Math.abs(keAfter - keBefore) / Math.max(1, keBefore));
    worst.r = Math.max(worst.r ?? 0, Math.abs(vehicle.r - body.r));
    worst.mass = Math.max(worst.mass, Math.abs(vehicle.mass + w.mass - spec.mass));
    worst.inertia = Math.min(worst.inertia || Infinity, vehicle.inertia / spec.inertia);
  }
  log(`  200 random poses: worst relative error linear ${worst.p.toExponential(1)}, angular ${worst.L.toExponential(1)} (${worst.asRunL.toExponential(1)} with the rest kept at the old reference point), kinetic energy ${worst.ke.toExponential(1)}, mass ${worst.mass.toExponential(1)} kg; yaw rate change ${worst.r}; rest inertia ≥ ${(worst.inertia * 100).toFixed(1)} % of the whole`);
  check("the split conserves mass, linear and angular momentum and kinetic energy, and keeps the yaw rate",
    worst.p < 1e-12 && worst.L < 1e-12 && worst.ke < 1e-12 && worst.mass < 1e-9 && worst.r === 0 && worst.inertia > 0.9 && worst.inertia < 1);

  const total = w => [...w.bodies.values()].filter(body => !body.static)
    .reduce((sum, body) => [sum[0] + body.vx / body.invMass, sum[1] + body.vy / body.invMass], [0, 0]);
  const crash = detach => {
    const world = new PhysicsWorld({ tyres: false, detach });
    world.add("car", { type: "car", x: 0, y: 0, yaw: 0, vx: 0, vy: 0 });
    world.add("truck", { type: "truck", x: spec.a + 0.6, y: TRUCK_Y, yaw: -Math.PI / 2, vx: 0, vy: -14 });
    return world;
  };
  const split = crash(true), whole = crash(false);
  let compared = null;
  for (let i = 0; i < 200 && !compared; i++) {
    const out = split.step(DT);
    whole.step(DT);
    if (out.detached.length) compared = { split: total(split), whole: total(whole) };
  }
  const dp = compared ? Math.hypot(compared.split[0] - compared.whole[0], compared.split[1] - compared.whole[1]) : NaN;
  log(`  in the world, detaching step: total momentum ${compared ? compared.whole.map(v => v.toFixed(1)).join(", ") : "—"} kg·m/s, split vs not split differ by ${dp.toExponential(1)}`);
  results.momentum = { worst, world_dp: dp };
  check("in the world the split changes no total momentum in the detaching step", compared && dp < 1e-6 * Math.hypot(...compared.whole));
}

if (json) console.log(JSON.stringify({ results, failures }, null, 1));
else console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exitCode = failures ? 1 : 0;
