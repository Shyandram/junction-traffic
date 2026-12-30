// What stands on the flat roofs of Taiwanese street buildings: a stair house for each house, a stainless water tank on it,
// and on many a sheet-metal addition (鐵皮屋). Which follows from kind, storeys and a number of the building's own, so one
// building always looks the same; none of it is the real roof (inferred). Sizes and shares are ASSUMED.
import { MATERIAL } from "./geometry.js";

const HOUSE_M = 4.5;       // one house's width along the street (as scenery/shop-signs.js SLOT_M)
const EDGE_M = 0.3;        // kept clear of the parapet
const MOST = 4;            // stair houses on one mapped outline, however long (kept few for the frame's sake)
const WORK = new Set(["office", "commercial", "hotel", "civic", "public", "government", "supermarket"]); // one or two, no additions
const NONE = new Set(["industrial", "warehouse", "shed", "garage", "garages", "roof", "school", "university", "church", "temple",
  "cathedral", "hospital", "train_station", "stadium", "hangar", "greenhouse", "construction", "ruins", "service"]);
const hash = (seed, a, b = 0) => { const v = Math.sin(seed * 91.7 + a * 12.9898 + b * 78.233) * 43758.5453; return v - Math.floor(v); };

const inside = (ring, x, y) => {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) within = !within;
  }
  return within;
};

// The strips of roof that houses are laid out on: the whole rectangle where the outline nearly fills it, else one inward
// from each of its longest straight sides.
const STRIP_M = 9, SIDE_M = 9, SIDES = 3, FILL = 0.75;
function roofStrips(ring, u) {
  const v = [-u[1], u[0]];
  const along = ring.map(([x, y]) => x * u[0] + y * u[1]), across = ring.map(([x, y]) => x * v[0] + y * v[1]);
  const s0 = Math.min(...along), width = Math.max(...along) - s0, t0 = Math.min(...across), depth = Math.max(...across) - t0;
  const whole = { origin: [u[0] * s0 + v[0] * t0, u[1] * s0 + v[1] * t0], u, v, width, depth };
  const area = ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
  if (Math.abs(area) > FILL * width * depth) return [whole];
  const sides = ring.map((a, i) => [a, ring[(i + 1) % ring.length]])
    .map(([a, b]) => ({ a, b, length: Math.hypot(b[0] - a[0], b[1] - a[1]) }))
    .filter(side => side.length >= SIDE_M).sort((a, b) => b.length - a.length).slice(0, SIDES);
  return sides.length ? sides.map(({ a, b, length }) => {
    const t = [(b[0] - a[0]) / length, (b[1] - a[1]) / length], turn = area > 0 ? 1 : -1;
    return { origin: a, u: t, v: [-t[1] * turn, t[0] * turn], width: length, depth: STRIP_M };
  }) : [whole];
}

// ring: the roof outline; front: the direction of its street front (or longest wall).
// -> [{ type: "stair" | "tank" | "shed", x, y, u, w (along u), d, z (over the roof), h, tone (0..1), form, legs (tanks) }]
export function roofPlan(ring, { kind = "yes", storeys, seed, front }) {
  if (NONE.has(kind) || storeys < 2 || storeys > 12) return [];
  // The rectangle stands on the roof if its corners, sides' middles and centre all do, EDGE_M in from them.
  const fits = (x, y, u, w, d) => [-1, 0, 1].every(i => [-1, 0, 1].every(j => {
    const a = i * (w / 2 + EDGE_M), b = j * (d / 2 + EDGE_M);
    return inside(ring, x + u[0] * a - u[1] * b, y + u[1] * a + u[0] * b);
  }));
  const parts = [], tall = storeys > 5, work = WORK.has(kind), strips = roofStrips(ring, front);
  strips.forEach(({ origin, u, v, width, depth }, n) => {
    // A block of flats has a stair to every two or three houses' width, houses in a row one each.
    const most = strips.length > 1 ? 2 : work ? 2 : MOST;
    const count = Math.max(1, Math.min(most, Math.round(width / (tall || strips.length > 1 ? HOUSE_M * 3 : HOUSE_M)))), cell = width / count;
    const earlier = parts.length; // other strips' parts, which this one must not run into
    for (let k = 0; k < count; k++) {
      const r = j => hash(seed, k + 17 * n, j);
      const spot = (ds, dt) => [origin[0] + u[0] * (k * cell + ds) + v[0] * dt, origin[1] + u[1] * (k * cell + ds) + v[1] * dt];
      const put = (type, ds, dt, w, d, z, h, tone, more) => {
        const [x, y] = spot(ds, dt);
        const clear = parts.slice(0, earlier).every(q => Math.hypot(q.x - x, q.y - y) > (Math.max(q.w, q.d) + Math.max(w, d)) / 2);
        if (!clear || !fits(x, y, u, w, d)) return false;
        parts.push({ type, x, y, u, w, d, z, h, tone, ...more });
        return true;
      };
      // A shallow plot has no room beside a stair house: there an addition takes the whole house.
      if (!tall && !work && depth < 9 && r(5) < 0.45
        && put("shed", cell / 2, depth / 2, Math.min(cell - 0.7, 6), depth - 0.9, 0, 2.2 + 0.5 * r(15), r(16))) continue;
      const stairW = Math.min(2.1 + 0.8 * r(2), cell - 0.8), stairD = Math.min(2.5 + r(8), depth * 0.4);
      if (stairW < 1.4 || stairD < 1.4) continue;
      // Anywhere from the middle to the back of the plot, and anywhere across its width.
      const near = depth * 0.3 + stairD / 2, far = depth - stairD / 2 - 0.6;
      const dt = near + Math.max(0, far - near) * r(10), ds = stairW / 2 + 0.4 + Math.max(0, cell - stairW - 0.8) * r(9);
      const stairH = 2.2 + 0.8 * r(2);
      const stair = (work || r(1) > 0.15) && put("stair", ds, dt, stairW, stairD, 0, stairH, r(11));
      // Tanks: upright steel drums or lying ones, on the stair house where there is one, else on legs on the roof.
      const tanks = r(3) < 0.15 ? 0 : r(3) < 0.75 ? 1 : 2;
      for (let i = 0; i < tanks; i++) {
        const lying = r(4 + 20 * i) < 0.3, tone = r(12 + 20 * i);
        const w = lying ? 1.6 + 0.5 * tone : 1 + 0.3 * tone, d = lying ? 0.9 + 0.2 * tone : w, h = lying ? d : 1.1 + 0.8 * r(13 + 20 * i);
        const form = lying ? "flat" : "drum";
        if (stair && i === 0) put("tank", ds, dt + (tanks > 1 ? stairD / 4 : 0), w, d, stairH, h, tone, { form });
        else if (stair && stairD >= 2.4 && !lying) put("tank", ds, dt - stairD / 4, w, d, stairH, h, tone, { form });
        else put("tank", ds + (i ? 0.4 : 0), Math.max(d, dt - stairD / 2 - 0.4 - d / 2 - i * (d + 0.3)), w, d, 0.5 + 0.5 * r(14), h, tone, { form, legs: true });
      }
      // An addition takes the roof the stair house leaves, toward the street or the back, not at the parapet's very edge.
      // Most walk-ups carry one over much of the plot (seen from the air: Commons File:Taipei-rooftop-additions.jpg).
      if (!tall && !work && r(5) < 0.65) {
        const front_ = dt - stairD / 2 - 0.3, behind = depth - dt - stairD / 2 - 0.3, toBack = behind > front_;
        const d = Math.min((toBack ? behind : front_) - (tanks > (stair ? 1 : 0) ? 2.4 : 1), 4 + 6 * r(6));
        if (d > 2) put("shed", cell / 2, toBack ? dt + stairD / 2 + 0.3 + d / 2 : 0.8 + d / 2, Math.min(cell - 0.7, 3.6 + 2.4 * r(7)), d, 0, 2.2 + 0.5 * r(15), r(16));
      }
    }
  });
  return parts;
}

// Sheet colours as seen over Taipei: pale green most of all, then white and grey, red, blue (shares by eye, ASSUMED).
const METAL = [[0.35, 0.5, 0.42], [0.38, 0.52, 0.44], [0.27, 0.42, 0.33], [0.6, 0.61, 0.6], [0.46, 0.47, 0.48], [0.5, 0.22, 0.18], [0.25, 0.37, 0.52]];

// Writes the parts at roofZ. wallColour: the building's; face(o, t): a wall face without openings.
export function addRoofParts(w, parts, roofZ, { wallColour, face }) {
  for (const part of parts) {
    const { x, y, u, w: width, d, h } = part, v = [-u[1], u[0]], z0 = roofZ + part.z;
    const at = (s, t, z) => [x + u[0] * s + v[0] * t, y + u[1] * s + v[1] * t, z];
    const ring = [[-width / 2, -d / 2], [width / 2, -d / 2], [width / 2, d / 2], [-width / 2, d / 2]];
    const walls = (top, colour, faced) => {
      for (let i = 0; i < 4; i++) {
        const a = ring[i], b = ring[(i + 1) % 4], p = at(...a, z0), q = at(...b, z0), l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
        const t = [(q[0] - p[0]) / l, (q[1] - p[1]) / l, 0];
        if (faced) w.face = face(p, t);
        w.quad(p, q, at(...b, top(b[1])), at(...a, top(a[1])), colour, [t[1], -t[0], 0]);
        w.face = null;
      }
    };
    if (part.type === "tank") { // a steel drum, upright or lying
      w.material = MATERIAL.metal;
      const steel = [0.72, 0.74, 0.76], frame = [0.3, 0.31, 0.32], sides = 6;
      if (part.legs) for (const [s, t] of ring) // four posts under it
        w.quad(at(s * 0.7 - 0.05, t * 0.7, roofZ), at(s * 0.7 + 0.05, t * 0.7, roofZ), at(s * 0.7 + 0.05, t * 0.7, z0), at(s * 0.7 - 0.05, t * 0.7, z0), frame);
      const lying = part.form === "flat", radius = lying ? h / 2 : width / 2;
      // rim(i, e): the i-th corner of the end e (0 or 1).
      const rim = lying
        ? (i, e) => at((e - 0.5) * width, radius * Math.cos(i / sides * 2 * Math.PI), z0 + radius * (1 + Math.sin(i / sides * 2 * Math.PI)))
        : (i, e) => at(radius * Math.cos(i / sides * 2 * Math.PI), radius * Math.sin(i / sides * 2 * Math.PI), z0 + e * h);
      for (let i = 0; i < sides; i++) w.quad(rim(i, 0), rim(i + 1, 0), rim(i + 1, 1), rim(i, 1), steel);
      for (const e of lying ? [0, 1] : [1]) {
        const hub = lying ? at((e - 0.5) * (width + 0.2), 0, z0 + radius) : at(0, 0, z0 + h + 0.18);
        for (let i = 0; i < sides; i++) w.tri(hub, rim(i, e), rim(i + 1, e), steel);
      }
      continue;
    }
    if (part.type === "stair") {
      w.material = MATERIAL.wall;
      walls(() => z0 + h, wallColour, true);
      w.material = MATERIAL.concrete;
      w.quad(...ring.map(p => at(...p, z0 + h)), [0.55, 0.54, 0.52], [0, 0, 1]);
      // Its door onto the roof.
      w.material = MATERIAL.metal;
      w.quad(at(-0.45, -d / 2 - 0.02, z0), at(0.45, -d / 2 - 0.02, z0), at(0.45, -d / 2 - 0.02, z0 + 2), at(-0.45, -d / 2 - 0.02, z0 + 2), [0.3, 0.31, 0.32], [-v[0], -v[1], 0]);
      continue;
    }
    // A sheet-metal shed: walls and a roof that falls one way, a little over them.
    const metal = METAL[Math.floor(part.tone * METAL.length)], wall = METAL[part.tone < 0.5 ? 3 : 4]; // its walls are white or grey sheet
    const top = t => z0 + h + (t < 0 ? 0 : 0.45);
    w.material = MATERIAL.metal;
    walls(top, wall, false);
    const eave = [[-width / 2 - 0.12, -d / 2 - 0.2], [width / 2 + 0.12, -d / 2 - 0.2], [width / 2 + 0.12, d / 2 + 0.2], [-width / 2 - 0.12, d / 2 + 0.2]];
    w.quad(...eave.map(([s, t]) => at(s, t, top(t) + 0.04)), metal);
    for (let s = -width / 2; s <= width / 2; s += 1.2) // the ribs of the sheets
      w.quad(at(s, -d / 2 - 0.2, top(-1) + 0.07), at(s + 0.08, -d / 2 - 0.2, top(-1) + 0.07), at(s + 0.08, d / 2 + 0.2, top(1) + 0.07), at(s, d / 2 + 0.2, top(1) + 0.07), metal.map(c => c * 0.8));
    // A strip of windows on the side that looks out.
    w.quad(at(-width / 2 + 0.3, -d / 2 - 0.02, z0 + 0.9), at(width / 2 - 0.3, -d / 2 - 0.02, z0 + 0.9), at(width / 2 - 0.3, -d / 2 - 0.02, z0 + 1.8), at(-width / 2 + 0.3, -d / 2 - 0.02, z0 + 1.8), [0.1, 0.12, 0.14], [-v[0], -v[1], 0]);
  }
}
