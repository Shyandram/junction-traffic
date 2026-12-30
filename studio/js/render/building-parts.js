// Geometry of the inferred parts of buildings (scenery/building-front.js says what and where), written into scenery.js's
// Writer. All of it follows from kind, country, storeys and street; none of it is the real building.
import { MATERIAL } from "./geometry.js";
import { pavingParam } from "./surface-textures.js";
import { hexToRgb } from "./math.js";
import { ARCADE } from "../scenery/building-front.js";
import { OPENING, WINDOWS } from "./wall-looks.js";

// The floor, ceiling and columns of an arcade. face(origin, along): a wall face that draws no openings, from `origin`.
export function addArcade(w, ring, arcade, { floorZ, kerb, ceilingZ, colour, face, columnColour = () => colour }) {
  const floor = hexToRgb("#8d8880");
  for (let i = 0; i < ring.length; i++) {
    if (!arcade.edges[i]) continue;
    const j = (i + 1) % ring.length, a = ring[i], b = ring[j], c = arcade.inner[j], d = arcade.inner[i];
    const at = (p, z) => [p[0], p[1], z], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, out = [(b[1] - a[1]) / l, (a[0] - b[0]) / l, 0];
    w.face = null;
    w.material = MATERIAL.paver + pavingParam(Math.atan2(b[1] - a[1], b[0] - a[0]));
    w.quad(at(a, floorZ), at(b, floorZ), at(c, floorZ), at(d, floorZ), floor, [0, 0, 1]);
    w.material = MATERIAL.concrete;
    w.quad(at(a, floorZ - kerb), at(b, floorZ - kerb), at(b, floorZ), at(a, floorZ), floor, out);
    w.quad(at(d, ceilingZ), at(c, ceilingZ), at(b, ceilingZ), at(a, ceilingZ), colour, [0, 0, -1]);
  }
  const h = ARCADE.column / 2;
  w.material = MATERIAL.wall;
  for (const column of arcade.columns) {
    const { x, y, u } = column, tiles = columnColour(column);
    const corners = [[-h, -h], [h, -h], [h, h], [-h, h]].map(([s, t]) => [x + u[0] * s - u[1] * t, y + u[1] * s + u[0] * t]);
    for (let k = 0; k < 4; k++) {
      const p = corners[k], q = corners[(k + 1) % 4], t = [(q[0] - p[0]) / ARCADE.column, (q[1] - p[1]) / ARCADE.column, 0];
      w.face = face(p, t);
      w.quad([p[0], p[1], floorZ - kerb], [q[0], q[1], floorZ - kerb], [q[0], q[1], ceilingZ], [p[0], p[1], ceilingZ], tiles, [t[1], -t[0], 0]);
    }
  }
  w.face = null;
}

const hash = (seed, a, b = 0) => { const v = Math.sin(seed * 91.7 + a * 12.9898 + b * 78.233) * 43758.5453; return v - Math.floor(v); };
const PROJECT_M = 0.75; // the furthest a part stands out from its wall (assumed)

// A box `width` along the wall, from `out0` to `out1` metres out from it, z0..z1, centred `u` metres along the edge.
function box(w, at, u, width, out0, out1, z0, z1, colour, faces = null) {
  const corner = (s, o, z) => { const [x, y] = at(u + s * width / 2, o); return [x, y, z]; };
  const quad = (a, b, c, d) => { if (faces) w.face = faces(a, b); w.quad(a, b, c, d, colour); };
  quad(corner(-1, out1, z0), corner(1, out1, z0), corner(1, out1, z1), corner(-1, out1, z1));
  quad(corner(1, out1, z0), corner(1, out0, z0), corner(1, out0, z1), corner(1, out1, z1));
  quad(corner(-1, out0, z0), corner(-1, out1, z0), corner(-1, out1, z1), corner(-1, out0, z1));
  w.face = null;
  w.quad(corner(-1, out0, z1), corner(1, out0, z1), corner(1, out1, z1), corner(-1, out1, z1), colour);
  w.quad(corner(-1, out0, z0), corner(1, out0, z0), corner(1, out1, z0), corner(-1, out1, z0), colour, [0, 0, -1]);
}

// The front of one street wall (a to b) of a Taiwanese building above its ground floor: balconies with a solid parapet, iron
// window cages (鐵窗), rain canopies (雨遮), air-conditioning units and a downpipe between plots. Which plot has which is picked,
// not known. writerAt(x, y): where to write; clear(x, y): nothing may stand out over that point.
// run: { from, total } of the edge; bay: the drawn bay width; face(o, t): a textured wall face without openings.
// Shares of a front's bays with a balcony, a window cage, a rain canopy (house-types.js gives a type's own).
const USUAL = { balcony: 0.38, cage: 0.3, canopy: 0.18 };
export function addFacade(writerAt, { a, b, run, bay, plot, floorH, storeys, base, opening, seed, colour, colourAt, face, clear, shops = false, front = USUAL }) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]), size = opening === OPENING.sash ? null : WINDOWS[opening]; // sliding and wide windows only
  if (!size || length < 1 || storeys < 2) return;
  const t = [(b[0] - a[0]) / length, (b[1] - a[1]) / length], n = [t[1], -t[0]];
  const at = (s, o) => [a[0] + t[0] * s + n[0] * o, a[1] + t[1] * s + n[1] * o];
  const bays = run.total < 1.5 ? 0 : Math.max(1, Math.round(run.total / bay)), bayW = run.total / bays;
  const plots = Math.max(1, Math.round(run.total / plot));
  const free = (u, half) => [-half, 0, half].every(s => u + s >= 0.02 && u + s <= length - 0.02 && !clear(...at(u + s, PROJECT_M)));
  const writer = u => writerAt(...at(Math.max(0, Math.min(length, u)), 0));
  for (let k = 0; k < bays; k++) {
    const u = (k + 0.5) * bayW - run.from;
    if (u < 0 || u > length) continue;
    const p = Math.floor((k + 0.5) * bayW / (run.total / plots));
    const style = hash(seed, p, 1), width = Math.min(size[0], bayW - 0.5);
    const tiles = colourAt?.(u) ?? colour;
    if (width < 0.8) continue;
    // Over a shop front the first storey above carries the signboards: no balcony or unit there.
    for (let f = 1; f < storeys; f++) {
      const signed = shops && f === 1;
      const w = writer(u), floor = base + f * floorH, sill = floor + size[2], head = floor + Math.min(size[2] + size[1], floorH - 0.3);
      const own = hash(seed, k, f);
      if (style < front.balcony && !signed && free(u, bayW / 2 - 0.15)) { // balcony
        const span = bayW - 0.3;
        w.material = MATERIAL.concrete;
        box(w, at, u, span, 0, PROJECT_M, floor - 0.12, floor + 0.04, [0.62, 0.61, 0.58]);
        w.material = MATERIAL.wall;
        const panel = (p0, p1) => { const l = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1; return face(p0, [(p1[0] - p0[0]) / l, (p1[1] - p0[1]) / l, 0]); };
        box(w, at, u, span, PROJECT_M - 0.12, PROJECT_M, floor + 0.04, floor + 1.0, tiles, panel);
        for (const side of [-1, 1]) box(w, at, u + side * (span / 2 - 0.06), 0.12, 0, PROJECT_M - 0.12, floor + 0.04, floor + 1.0, tiles, panel);
        // The window behind a balcony is a sliding door down to its floor: two dark panes in an aluminium frame.
        const half = width / 2, pane = (s0, s1, o, z0, z1, tone) => w.quad([...at(u + s0, o), z0], [...at(u + s1, o), z0], [...at(u + s1, o), z1], [...at(u + s0, o), z1], tone, [n[0], n[1], 0]);
        w.material = MATERIAL.metal;
        pane(-half, half, 0.012, floor + 0.04, head, [0.55, 0.56, 0.57]);
        for (const [s0, s1] of [[-half + 0.06, -0.03], [0.03, half - 0.06]]) pane(s0, s1, 0.02, floor + 0.12, head - 0.07, [0.07, 0.09, 0.11]);
      } else if (style < front.balcony + front.cage && own < 0.85 && free(u, width / 2 + 0.1)) { // iron cage over the window
        w.material = MATERIAL.metal;
        const iron = hash(seed, p, 7) < 0.6 ? [0.55, 0.56, 0.57] : [0.2, 0.22, 0.2], half = width / 2 + 0.08, out = 0.32;
        const bar = (s0, s1, o, z0, z1) => w.quad([...at(u + s0, o), z0], [...at(u + s1, o), z0], [...at(u + s1, o), z1], [...at(u + s0, o), z1], iron, [n[0], n[1], 0]);
        for (let s = -half; s <= half + 1e-6; s += half * 2 / Math.round(half * 2 / 0.24)) bar(s - 0.012, s + 0.012, out, sill - 0.12, head + 0.08);
        for (const z of [sill - 0.12, (sill + head) / 2, head + 0.05]) bar(-half, half, out + 0.002, z, z + 0.035);
        for (const s of [-half, half]) for (const z of [sill - 0.12, head + 0.05]) w.quad([...at(u + s, 0), z], [...at(u + s, out), z], [...at(u + s, out), z + 0.035], [...at(u + s, 0), z + 0.035], iron);
        w.quad([...at(u - half, 0), sill - 0.13], [...at(u + half, 0), sill - 0.13], [...at(u + half, out), sill - 0.13], [...at(u - half, out), sill - 0.13], iron);
      } else if (style < front.balcony + front.cage + front.canopy && free(u, width / 2 + 0.15)) { // rain canopy over the window
        w.material = MATERIAL.metal;
        const tone = hash(seed, p, 9) < 0.5 ? [0.36, 0.45, 0.4] : [0.6, 0.6, 0.58];
        const [l, r] = [u - width / 2 - 0.15, u + width / 2 + 0.15];
        w.quad([...at(l, 0), head + 0.28], [...at(r, 0), head + 0.28], [...at(r, 0.5), head + 0.1], [...at(l, 0.5), head + 0.1], tone);
        w.quad([...at(l, 0.5), head + 0.1], [...at(r, 0.5), head + 0.1], [...at(r, 0.5), head + 0.04], [...at(l, 0.5), head + 0.04], tone, [n[0], n[1], 0]);
      }
      const side = hash(seed, k + 40, f) < 0.5 ? -1 : 1, unit = u + side * Math.max(0, width / 2 - 0.4);
      // An outdoor unit on its brackets under the window (not behind a balcony's parapet).
      if (style >= front.balcony && !signed && hash(seed, k + 17, f) < 0.4 && free(unit, 0.45)) {
        const z = sill - 0.62;
        w.material = MATERIAL.metal;
        box(w, at, unit, 0.8, 0.06, 0.36, z, z + 0.45, [0.82, 0.82, 0.79]);
        const fan = (x, r, angle) => [...at(x + Math.cos(angle) * r, 0.362), z + 0.22 + Math.sin(angle) * r];
        for (let i = 0; i < 8; i++) w.tri(fan(unit - 0.15, 0, 0), fan(unit - 0.15, 0.17, i * Math.PI / 4), fan(unit - 0.15, 0.17, (i + 1) * Math.PI / 4), [0.22, 0.23, 0.24], [n[0], n[1], 0]);
      }
    }
  }
  // A downpipe where one plot ends and the next begins.
  for (let p = 1; p < plots; p++) {
    const u = p * run.total / plots - run.from;
    if (u <= 0.1 || u >= length - 0.1 || clear(...at(u, 0.12))) continue;
    const w = writer(u);
    w.material = MATERIAL.metal;
    box(w, at, u, 0.055, 0.015, 0.07, base + floorH + (shops ? 0.75 : 0), base + storeys * floorH, [0.62, 0.63, 0.62]);
  }
}
