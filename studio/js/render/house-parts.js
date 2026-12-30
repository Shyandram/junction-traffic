// What stands on or before the walls of a type of house (scenery/house-types.js): porches, back porches, gables and dormers
// over the street, a balcony rail, the balconies of a tower, the crown of an old shop row. All INFERRED, none of it the real
// building; sizes are ASSUMED after the photographs listed in docs/superpowers/2026-12-26-house-types.md.
import { MATERIAL } from "./geometry.js";
import { GROUND, OPENING, random } from "./wall-looks.js";

const WHITE = [0.8, 0.79, 0.75], TIMBER = [0.36, 0.3, 0.24], IRON = [0.05, 0.05, 0.055], STONE = [0.62, 0.58, 0.49];

// A point s metres along the wall a-t and `out` metres before it (to the right of t).
export const along = (a, t) => (s, out = 0) => [a[0] + t[0] * s + t[1] * out, a[1] + t[1] * s - t[0] * out];

// A box from s0 to s1 along the wall, o0 to o1 out from it, z0 to z1: its front, sides, top and, where asked, its underside.
function box(w, at, s0, s1, o0, o1, z0, z1, colour, under = false) {
  const p = (s, o, z) => [...at(s, o), z], [ax, ay] = at(0), [bx, by] = at(1), n = [by - ay, ax - bx, 0], t = [bx - ax, by - ay, 0], back = t.map(v => -v);
  w.quad(p(s0, o1, z0), p(s1, o1, z0), p(s1, o1, z1), p(s0, o1, z1), colour, n);
  w.quad(p(s1, o1, z0), p(s1, o0, z0), p(s1, o0, z1), p(s1, o1, z1), colour, t);
  w.quad(p(s0, o0, z0), p(s0, o1, z0), p(s0, o1, z1), p(s0, o0, z1), colour, back);
  w.quad(p(s0, o1, z1), p(s1, o1, z1), p(s1, o0, z1), p(s0, o0, z1), colour, [0, 0, 1]);
  if (under) w.quad(p(s0, o0, z0), p(s1, o0, z0), p(s1, o1, z0), p(s0, o1, z0), colour, [0, 0, -1]);
}
// Whether the ground from s0 to s1, up to `out` before the wall, is free all over.
export function free(over, at, s0, s1, out) {
  const n = Math.max(1, Math.ceil((s1 - s0) / 1.2)), m = Math.max(1, Math.ceil(out / 0.6));
  for (let i = 0; i <= n; i++) for (let j = 1; j <= m; j++) if (over(...at(s0 + (s1 - s0) * i / n, out * j / m))) return false;
  return true;
}

// A small window with its own wall round it, `width` by `height`, centred on s, a hair before the wall.
function pane(w, at, t, s, out, z, width, height, wall) {
  const [ox, oy] = at(s - width / 2, out), [px, py] = at(s + width / 2, out);
  w.material = MATERIAL.wall;
  w.face = { o: [ox, oy, z - 0.45], t: [t[0], t[1], 0], b: [0, 0, 1], bayW: width, floorH: height + 0.75, look: [wall.layer, OPENING.sash + 8 * GROUND.same, random(wall.seed, 90 + s), 1 + 1024] };
  w.quad([ox, oy, z], [px, py, z], [px, py, z + height], [ox, oy, z + height], wall.colour, [t[1], -t[0], 0]);
  w.face = null;
}
export const atticWindow = (w, a, t, s, z, wall) => pane(w, along(a, t), t, s, 0.03, z, 1.5, 1.75, wall);

export const PORCH = { deep: 2.2, floor: 0.6, clear: 2.45 };
// A timber front porch across a house: deck, posts, rails, a sloping roof and steps at the door. door: its middle.
export function addPorch(w, a, t, from, to, door, base, roofColour, seed) {
  const at = along(a, t), { deep, floor, clear } = PORCH, paint = random(seed, 61) < 0.75 ? WHITE : TIMBER, z = base + floor, head = z + clear;
  w.face = null;
  w.material = MATERIAL.concrete;
  box(w, at, from, to, 0, deep, base, z, [0.5, 0.48, 0.44]);
  for (let k = 0; k < 3; k++) box(w, at, door - 0.75, door + 0.75, deep, deep + 0.3 * (3 - k), base + floor * k / 4, base + floor * (k + 1) / 4, [0.58, 0.56, 0.52]);
  const count = Math.max(2, Math.round((to - from) / 2.3)), post = k => from + 0.12 + (to - from - 0.24) * k / count;
  for (let k = 0; k <= count; k++) box(w, at, post(k) - 0.08, post(k) + 0.08, deep - 0.26, deep - 0.1, z, head, paint);
  for (let k = 0; k < count; k++) {
    const p = post(k), q = post(k + 1);
    if (door > p - 0.3 && door < q + 0.3) continue;
    box(w, at, p, q, deep - 0.2, deep - 0.14, z + 0.75, z + 0.83, paint);
    for (let s = p + 0.2; s < q - 0.1; s += 0.2) { const [x, y] = at(s, deep - 0.17), [x1, y1] = at(s + 0.05, deep - 0.17); w.quad([x, y, z], [x1, y1, z], [x1, y1, z + 0.75], [x, y, z + 0.75], paint, [t[1], -t[0], 0]); }
  }
  box(w, at, from - 0.05, to + 0.05, deep - 0.3, deep, head, head + 0.22, paint, true);
  // The roof falls to the street; its ends are closed.
  const p = (s, o, h) => [...at(s, o), h], up = head + 0.22, top = up + 0.55;
  w.material = MATERIAL.roof;
  w.quad(p(from - 0.2, deep + 0.2, up), p(to + 0.2, deep + 0.2, up), p(to + 0.2, 0, top), p(from - 0.2, 0, top), roofColour);
  w.material = MATERIAL.concrete;
  for (const [s, side] of [[from, -1], [to, 1]]) w.tri(p(s, 0, up), p(s, deep, up), p(s, 0, top), paint, [t[0] * side, t[1] * side, 0]);
  w.quad(p(from, 0, head), p(to, 0, head), p(to, deep, head), p(from, deep, head), paint.map(v => v * 0.8), [0, 0, -1]);
}

// The wooden back porches and stairs of a Chicago flat: a deck to each storey on posts, a flight between them, a lid.
export function addBackPorches(w, a, t, l, base, floorH, storeys, first, seed) {
  const width = Math.min(l - 0.6, 5.2), deep = 2.3, from = random(seed, 63) < 0.5 ? 0.3 : l - width - 0.3, at = along(a, t);
  const wood = [0.42, 0.37, 0.31].map(v => v * (0.75 + 0.5 * random(seed, 64))), n = [t[1], -t[0], 0], top = base + first + (storeys - 1) * floorH;
  w.face = null;
  w.material = MATERIAL.concrete;
  const post = (s, o) => box(w, at, s - 0.07, s + 0.07, o - 0.07, o + 0.07, base, top + 2.4, wood);
  for (const s of [from + 0.07, from + width / 2, from + width - 0.07]) post(s, deep - 0.07);
  const p = (s, o, z) => [...at(s, o), z];
  for (let k = 0; k < storeys; k++) {
    const z = base + first + k * floorH;
    box(w, at, from, from + width, 0, deep, z - 0.18, z, wood, true);
    w.quad(p(from, deep, z + 0.9), p(from + width, deep, z + 0.9), p(from + width, deep, z + 1), p(from, deep, z + 1), wood, n);
    for (let s = from + 0.25; s < from + width; s += 0.3) w.quad(p(s, deep, z), p(s + 0.06, deep, z), p(s + 0.06, deep, z + 0.9), p(s, deep, z + 0.9), wood, n);
    if (!k) continue;
    const down = base + first + (k - 1) * floorH, s0 = from + 0.3, s1 = from + width / 2 - 0.2, flip = k % 2; // one flight, seen from the side
    const [lo, hi] = flip ? [s0, s1] : [s1, s0];
    w.quad(p(lo, deep - 1.1, down), p(lo, deep - 0.25, down), p(hi, deep - 0.25, z), p(hi, deep - 1.1, z), wood.map(v => v * 0.8), [0, 0, 1]);
    w.quad(p(lo, deep - 0.25, down), p(hi, deep - 0.25, z), p(hi, deep - 0.25, z + 0.25), p(lo, deep - 0.25, down + 0.25), wood, n);
  }
  w.quad(p(from - 0.1, deep + 0.15, top + 2.35), p(from + width + 0.1, deep + 0.15, top + 2.35), p(from + width + 0.1, 0, top + 2.75), p(from - 0.1, 0, top + 2.75), [0.3, 0.29, 0.28], [0, 0, 1]);
}

// A gable over the street, flush with the wall, whose ridge runs back into the roof behind. pitch: the main roof's.
// lip: how far its edge stands out.
export function addCrossGable(w, a, t, s, width, eave, pitch, wall, roofFace, roofColour, lip) {
  const at = along(a, t), rise = width / 2 * 1.15, p = (x, o, z) => [...at(x, o), z], back = rise / pitch, n = [t[1], -t[0], 0];
  const [l, r] = [s - width / 2, s + width / 2], apex = p(s, 0.02, eave + rise);
  w.material = MATERIAL.wall;
  w.face = wall.plain(at(l, 0.02), t);
  w.tri(p(l, 0.02, eave), p(r, 0.02, eave), apex, wall.colour, n);
  w.face = null;
  if (width > 2.4) pane(w, at, t, s, 0.05, eave + 0.05, 1.3, Math.min(1.5, rise - 0.65), wall);
  w.material = MATERIAL.roof;
  const ridge = p(s, -back, eave + rise + 0.06), front = p(s, lip, eave + rise + 0.06);
  for (const side of [-1, 1]) {
    const foot = p(s + side * (width / 2 + 0.12), lip, eave - 0.08), hip = p(s + side * (width / 2 + 0.12), 0, eave - 0.08);
    const len = Math.hypot(width / 2, rise), up = [-side * t[0] * width / 2 / len, -side * t[1] * width / 2 / len, rise / len];
    w.face = roofFace(foot, [-t[1] * side, t[0] * side, 0], up);
    const normal = [side * t[0] * rise / len, side * t[1] * rise / len, width / 2 / len];
    w.tri(foot, front, ridge, roofColour, normal);
    w.tri(foot, ridge, hip, roofColour, normal);
    w.face = null;
    // A pale barge board along the gable.
    w.material = MATERIAL.concrete;
    const drop = v => [v[0], v[1], v[2] - 0.2];
    w.quad(drop(foot), foot, front, drop(front), WHITE, n);
    w.material = MATERIAL.roof;
  }
}

// A dormer standing in a roof slope, its face `set` metres behind the eave.
export function addDormer(w, a, t, s, eave, pitch, set, wall, roofFace, roofColour) {
  const at = along(a, t), width = 1.7, high = 1.55, foot = eave + set * pitch, p = (x, o, z) => [...at(x, o), z], back = -set - high / pitch;
  pane(w, at, t, s, -set, foot, width, high, wall);
  w.material = MATERIAL.concrete;
  for (const side of [-1, 1]) w.tri(p(s + side * width / 2, -set, foot), p(s + side * width / 2, -set, foot + high), p(s + side * width / 2, back, foot + high), wall.colour, [t[0] * side, t[1] * side, 0]);
  w.material = MATERIAL.roof;
  const rise = 0.55, ridge = -set - (high + rise) / pitch, len = Math.hypot(width / 2, rise);
  for (const side of [-1, 1]) {
    const normal = [side * t[0] * rise / len, side * t[1] * rise / len, width / 2 / len], x = s + side * (width / 2 + 0.12);
    w.face = roofFace(p(x, -set + 0.15, foot + high), [-t[1] * side, t[0] * side, 0], [-side * t[0] * width / 2 / len, -side * t[1] * width / 2 / len, rise / len]);
    w.tri(p(x, -set + 0.15, foot + high), p(s, -set + 0.15, foot + high + rise), p(s, ridge, foot + high + rise), roofColour, normal);
    w.tri(p(x, -set + 0.15, foot + high), p(s, ridge, foot + high + rise), p(x, back, foot + high), roofColour, normal);
    w.face = null;
  }
  w.material = MATERIAL.concrete;
  w.tri(p(s - width / 2, -set + 0.01, foot + high), p(s + width / 2, -set + 0.01, foot + high), p(s, -set + 0.01, foot + high + rise), WHITE, [t[1], -t[0], 0]);
}

// The iron balcony along the first floor of a Georgian front.
export function addRail(w, a, t, from, to, z) {
  const at = along(a, t), n = [t[1], -t[0], 0], p = (s, h) => [...at(s, 0.5), h];
  w.face = null;
  w.material = MATERIAL.concrete;
  box(w, at, from, to, 0, 0.55, z - 0.1, z + 0.04, STONE, true);
  w.material = MATERIAL.metal;
  for (const h of [z + 0.12, z + 0.88]) w.quad(p(from, h), p(to, h), p(to, h + 0.05), p(from, h + 0.05), IRON, n);
  for (let s = from + 0.06; s < to; s += 0.17) w.quad(p(s, z + 0.04), p(s + 0.03, z + 0.04), p(s + 0.03, z + 0.9), p(s, z + 0.9), IRON, n);
}

// The balconies of a residential tower: stacks of slabs with solid or glazed parapets, every other bay or so of a wall.
export function addBalconies(w, a, t, l, { base, floorH, storeys, seed, colour, over }) {
  const at = along(a, t), out = 1.25, count = Math.max(1, Math.round(l / 7.5)), cell = l / count, width = Math.min(3.6, cell - 1.4);
  if (l < 5 || width < 2) return 0;
  const n = [t[1], -t[0], 0], glazed = random(seed, 71) < 0.35, front = glazed ? [0.3, 0.38, 0.4] : colour.map(v => Math.min(1, v * 1.08));
  const p = (s, o, z) => [...at(s, o), z];
  let made = 0;
  for (let k = 0; k < count; k++) {
    const s0 = (k + 0.5) * cell - width / 2, s1 = s0 + width;
    if (!free(over, at, s0, s1, out)) continue;
    made++;
    for (let f = 1; f < storeys; f++) {
      const z = base + f * floorH;
      w.material = MATERIAL.concrete;
      w.quad(p(s0, 0, z), p(s1, 0, z), p(s1, out, z), p(s0, out, z), [0.55, 0.54, 0.52], [0, 0, -1]);
      w.quad(p(s0, out, z), p(s1, out, z), p(s1, out, z + 0.14), p(s0, out, z + 0.14), [0.72, 0.71, 0.68], n);
      w.material = glazed ? MATERIAL.metal : MATERIAL.concrete;
      w.quad(p(s0, out - 0.02, z + 0.14), p(s1, out - 0.02, z + 0.14), p(s1, out - 0.02, z + 1.1), p(s0, out - 0.02, z + 1.1), front, n);
      w.quad(p(s1, out, z), p(s1, 0, z), p(s1, 0, z + 1.1), p(s1, out, z + 1.1), front, [t[0], t[1], 0]);
      w.quad(p(s0, 0, z), p(s0, out, z), p(s0, out, z + 1.1), p(s0, 0, z + 1.1), front, [-t[0], -t[1], 0]);
      // The doors behind it, dark.
      w.material = MATERIAL.metal;
      w.quad(p(s0 + 0.3, 0.02, z + 0.1), p(s1 - 0.3, 0.02, z + 0.1), p(s1 - 0.3, 0.02, z + 2.35), p(s0 + 0.3, 0.02, z + 2.35), [0.09, 0.11, 0.13], n);
    }
  }
  return made;
}

// The crown (山頭) over an old shop row: piers between the shops and an arched gable over each.
export function addCrown(w, a, t, l, plot, top, seed) {
  const at = along(a, t), n = [t[1], -t[0], 0], shops = Math.max(1, Math.round(l / plot)), cell = l / shops, thick = 0.22;
  const paint = [0.6, 0.56, 0.47].map(v => v * (0.85 + 0.25 * random(seed, 66))), p = (s, o, z) => [...at(s, o), z];
  w.face = null;
  w.material = MATERIAL.concrete;
  box(w, at, 0, l, 0, 0.18, top - 0.95, top - 0.8, paint, true); // the string course under it
  for (let k = 0; k <= shops; k++) {
    const s = Math.max(0.18, Math.min(l - 0.18, k * cell));
    box(w, at, s - 0.18, s + 0.18, -thick, 0.1, top - 0.8, top + 0.55, paint);
    const cap = p(s, -0.06, top + 0.95), foot = [[-0.18, 0.1], [0.18, 0.1], [0.18, -thick], [-0.18, -thick]].map(([x, o]) => p(s + x, o, top + 0.55));
    foot.forEach((q, i) => w.tri(q, foot[(i + 1) % 4], cap, paint));
  }
  for (let k = 0; k < shops; k++) {
    const middle = (k + 0.5) * cell, wide = Math.min(cell - 0.6, 3.2) / 2, high = 0.95 + 0.4 * random(seed, 67 + k), steps = 10;
    const arch = Array.from({ length: steps + 1 }, (_, i) => { const u = -1 + 2 * i / steps; return [middle + u * wide, top + high * Math.sqrt(1 - u * u * 0.96)]; });
    for (let i = 0; i < steps; i++) {
      const [s0, z0] = arch[i], [s1, z1] = arch[i + 1];
      for (const [o, side] of [[0.04, 1], [-thick, -1]]) w.quad(p(s0, o, top - 0.05), p(s1, o, top - 0.05), p(s1, o, z1), p(s0, o, z0), paint, n.map(v => v * side));
      w.quad(p(s0, 0.1, z0), p(s1, 0.1, z1), p(s1, -thick, z1), p(s0, -thick, z0), paint.map(v => v * 1.1), [0, 0, 1]);
    }
    // A round medallion in the middle, in low relief.
    for (let i = 0; i < 8; i++) { const c = (j, r) => { const g = j * Math.PI / 4; return p(middle + Math.cos(g) * r, 0.06, top + high * 0.45 + Math.sin(g) * r); }; w.tri(c(0, 0), c(i, 0.28), c(i + 1, 0.28), [0.45, 0.2, 0.15], n); }
  }
}

// Everything above, as far as the house's type asks for it, for one house. front: the edge of its street front; sides:
// house-look.js wallsOf; roof: roofOver's with its slopes and pitch, or null; wall: { colour, layer, seed, plain }.
export function addHouseParts(w, type, { ring, front, sides, roof, base, eave, floorH, storeys, wall, roofFace, roofColour, over, seed }) {
  const a = ring[front], b = ring[(front + 1) % ring.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]), t = [(b[0] - a[0]) / l, (b[1] - a[1]) / l], at = along(a, t);
  if (roof && !roof.slopes[front] && type.attic && roof.rise > 2 && l > 3.6) atticWindow(w, a, t, l / 2, eave + 0.1, wall);
  if (roof?.slopes[front] && sides[front].street) {
    const units = Math.max(1, Math.round(l / type.unit)), cell = l / units;
    const cross = type.cross && random(seed, 72) < type.cross, width = Math.min(cell * 0.62, 3.8, 1.7 * roof.rise);
    for (let k = 0; k < units; k++) {
      const s = (k + (cross ? 0.5 : 0.32 + 0.36 * random(seed, 73))) * cell;
      if (cross && width > 1.8) addCrossGable(w, a, t, s, width, eave, roof.pitch, wall, roofFace, roofColour, free(over, at, s - width / 2, s + width / 2, 0.3) ? 0.22 : 0.04);
      else if (!cross && type.dormer && random(seed, 74) < type.dormer && roof.rise > 2.6 && l > 5) addDormer(w, a, t, s, eave, roof.pitch, 0.7, wall, roofFace, roofColour);
    }
  }
  if (type.rail && storeys >= 3) for (let i = 0; i < ring.length; i++) if (sides[i].front && sides[i].l > 3) {
    const p = ring[i], q = ring[(i + 1) % ring.length], u = [(q[0] - p[0]) / sides[i].l, (q[1] - p[1]) / sides[i].l];
    if (free(over, along(p, u), 0.2, sides[i].l - 0.2, 0.6)) addRail(w, p, u, 0.2, sides[i].l - 0.2, base + floorH + 0.22);
  }
  if (type.rear && storeys >= 2) {
    // The wall behind: it runs the other way and lies farthest back.
    const back = ring.map((p, i) => i).filter(i => !sides[i].street && !sides[i].party && sides[i].l > 3.6).map(i => {
      const p = ring[i], q = ring[(i + 1) % ring.length], u = [(q[0] - p[0]) / sides[i].l, (q[1] - p[1]) / sides[i].l];
      return { p, u, l: sides[i].l, opposite: u[0] * t[0] + u[1] * t[1], depth: (a[0] - p[0]) * t[1] - (a[1] - p[1]) * t[0] };
    }).filter(e => e.opposite < -0.8).sort((x, y) => y.depth - x.depth)[0];
    if (back && free(over, along(back.p, back.u), 0.2, back.l - 0.2, 2.5)) addBackPorches(w, back.p, back.u, back.l, base, floorH, storeys, 0.75, seed);
  }
}
