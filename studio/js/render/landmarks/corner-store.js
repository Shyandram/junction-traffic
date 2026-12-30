// The Wako building (和光本館, 1932) at Ginza 4-chome: pale stone round a curved corner, tall show windows, a balcony storey under a
// deep cornice, four storeys of narrow windows in groups, an attic with arches over the corner, and the clock tower. d: the
// numbers of landmarks.json. Only the two street fronts and the tower: the walls behind and the roofs are the city model's.
// Left out: the maker's name on the tower, the carved crests and friezes (plain fields here).
import { random } from "../wall-looks.js";
import { rounded } from "./along.js";

const STONE = "#d8ccb6", PALE = "#e2d8c5", SHADE = "#c4b69d", IRON = "#23211f", FRAME = "#3a3631", BRONZE = "#2b241c";
const WARM = "#ffd9a0", FLOOD = 0.11; // lit from below by night [assumed: how strongly]

const front = (ring, d) => rounded(d.front_corners.map(i => ring[i]));

export function cornerStore(m, d, { ring }) {
  m.flood = FLOOD;
  const line = front(ring, d), total = line.length, z = d, corner = [d.straight_left, total - d.straight_right], middle = (corner[0] + corner[1]) / 2;
  // Windows by groups, from the corner's middle outward: the broad piers between are plain stone.
  const groups = [];
  const lay = (from, to, count, wide) => groups.push({ from, to, count, wide, centre: false });
  const half = d.middle_width / 2, flank = d.flank_width;
  groups.push({ from: middle - half, to: middle + half, count: 6, centre: true });
  for (const way of [-1, 1]) {
    const a = middle + way * (half + d.pier_width), b = a + way * flank;
    lay(Math.min(a, b), Math.max(a, b), 4);
    const start = b + way * d.pier_width, end = way < 0 ? d.entrance_width : total - 0.9, n = Math.max(1, Math.round(Math.abs(end - start) / 5));
    const each = (Math.abs(end - start) - d.pier_width * (n - 1)) / n;
    for (let k = 0; k < n; k++) { const s = start + way * k * (each + d.pier_width), e = s + way * each; lay(Math.min(s, e), Math.max(s, e), Math.max(2, Math.round(each / 1.45))); }
  }
  groups.sort((a, b) => a.from - b.from);

  // Each pane its own seed, by which the wall shader lights some rooms and not others.
  let pane = 0;
  const glazed = (shape, hole, head, o, { own = 200 + pane++, ...look }) => { const { seed } = shape; shape.seed = random(seed, own); shape.glazing(hole, head, o, { frame: FRAME, room: WARM, night: 0, ...look }); shape.seed = seed; };
  const glass = (bars = [0, 1]) => (shape, hole, head, o) => glazed(shape, hole, head, o, { bars, wide: 0.05, border: 0.06 });
  // A plain stretch of wall, in pieces short enough to follow the curve.
  const plain = (s0, s1, z0, z1, o = 0, colour = STONE) => {
    const n = Math.max(1, Math.ceil((s1 - s0) / 1.3));
    for (let k = 0; k < n; k++) { const { m: f, half: h } = line.frame(m, s0 + (s1 - s0) * k / n, s0 + (s1 - s0) * (k + 1) / n); f.paint("plaster", colour).wall(-h, h, z0, z1, [], { o }); }
  };
  const windows = (g, z0, z1, hole, { o = 0, depth = 0.3, colour = STONE, extra = null, bars } = {}) => {
    for (let k = 0; k < g.count; k++) {
      const { m: f, half: h } = line.frame(m, g.from + (g.to - g.from) * k / g.count, g.from + (g.to - g.from) * (k + 1) / g.count), own = hole(h);
      f.paint("plaster", colour).wall(-h, h, z0, z1, [own], { o, depth, reveal: SHADE, fill: glass(bars) });
      extra?.(f, h, own, k, g);
    }
  };

  // Street level: broad piers, and dark-framed show windows between them; at the far end of the left front an arched entrance.
  const shows = [], bays = Math.round((total - d.entrance_width) / d.show_bay), bay = (total - d.entrance_width) / bays;
  for (let k = 0; k < bays; k++) shows.push([d.entrance_width + bay * k + 0.6, d.entrance_width + bay * (k + 1) - 0.6]);
  let done = d.entrance_width;
  for (const [bayAt, [a, b]] of shows.entries()) {
    plain(done, a, 0, z.band_1);
    const n = Math.ceil((b - a) / 1.7);
    for (let k = 0; k < n; k++) {
      const { m: f, half: h } = line.frame(m, a + (b - a) * k / n, a + (b - a) * (k + 1) / n);
      f.paint("plaster", STONE).wall(-h, h, 0, z.band_1, [{ s: 0, w: 2 * h - 1e-4, z0: 0.45, z1: z.show_top }], { depth: 0.35, reveal: BRONZE, fill: (shape, hole, head, o) => glazed(shape, hole, head, o, { own: 100 + bayAt, frame: BRONZE, bars: [0, 0], night: 0.3, border: 0.05 }) });
      f.paint("plain", "#2f2c29").block(-h, h, -0.2, 0.02, 0, 0.45);
    }
    done = b;
  }
  plain(done, total, 0, z.band_1);
  {
    const { m: f, half: h } = line.frame(m, 0, d.entrance_width), hole = { s: 0.1, w: 2.5, z0: 0, z1: 7.2, rise: 1.25 };
    f.paint("plaster", STONE).wall(-h, h, 0, z.cornice_1, [hole], { depth: 0.7, reveal: SHADE, fill: (shape, own, head, o) => glazed(shape, own, head, o, { frame: BRONZE, bars: [3, 3], wide: 0.07, night: 0.3 }) });
    f.paint("bare_concrete", PALE).moulding(hole, 0, { wide: 0.35, out: 0.14, foot: 0, key: 0.5 });
  }
  // The second storey: windows with iron balconies, broad piers.
  let at = d.entrance_width;
  for (const g of groups) {
    plain(at, g.from, z.band_1, z.cornice_1);
    windows(g, z.band_1, z.cornice_1, h => ({ s: 0, w: 2 * h - 0.34, z0: z.band_1 + 0.35, z1: z.cornice_1 - 0.25 }), { depth: 0.4, extra: (f, h) => {
      const low = z.band_1 + 0.3, tall = 0.95, l = h - 0.1;
      f.paint("plain", IRON);
      for (const up of [low, low + 0.16, low + tall - 0.05]) f.block(-l, l, 0.24, 0.28, up, up + 0.05, { caps: [true, true] });
      for (let k = 0; k <= 8; k++) { const s = -l + 2 * l * k / 8; f.plate([[s - 0.018, 0.26, low], [s + 0.018, 0.26, low], [s + 0.018, 0.26, low + tall], [s - 0.018, 0.26, low + tall]], { out: [0, 1, 0] }); }
      for (let k = 0; k < 4; k++) { const s = -l + 2 * l * (k + 0.5) / 4, r = 0.15; // a ring in each quarter
        for (let i = 0; i < 8; i++) { const p = q => [s + Math.cos(q * Math.PI / 4) * r, 0.262, low + 0.52 + Math.sin(q * Math.PI / 4) * r], q = j => [s + Math.cos(j * Math.PI / 4) * (r - 0.03), 0.262, low + 0.52 + Math.sin(j * Math.PI / 4) * (r - 0.03)]; f.plate([p(i), p(i + 1), q(i + 1), q(i)], { out: [0, 1, 0] }); } }
    } });
    at = g.to;
  }
  plain(at, total, z.band_1, z.cornice_1);
  // Four storeys of narrow windows, a slim rib between one and the next, broad piers with a tablet under the string course.
  const storey = (z.string - z.cornice_1_top) / 4;
  at = 0;
  for (const g of groups) {
    plain(at, g.from, z.cornice_1_top, z.string);
    const { m: pier, half: h } = line.frame(m, at, g.from);
    if (g.from - at < 2.2) pier.paint("bare_concrete", PALE).block(-h * 0.6, h * 0.6, 0, 0.09, z.string - 1.75, z.string - 0.55, { caps: [true, true] });
    for (let k = 0; k < 4; k++) {
      const z0 = z.cornice_1_top + storey * k;
      windows(g, z0, z0 + storey, w => ({ s: 0, w: 2 * w - (g.centre ? 0.55 : 0.62), z0: z0 + 0.55, z1: z0 + 0.55 + d.window_height }),
        { extra: (f, w, own) => f.paint("bare_concrete", PALE).block(own.s - own.w / 2 - 0.08, own.s + own.w / 2 + 0.08, 0, 0.1, own.z0 - 0.14, own.z0, { caps: [true, true] }) });
    }
    const n = g.count;
    for (let k = 0; k <= n; k++) { const s = g.from + (g.to - g.from) * k / n, { m: f } = line.frame(m, s - 0.1, s + 0.1); f.paint("bare_concrete", PALE).block(-0.11, 0.11, 0, 0.1, z.cornice_1_top, z.string, { caps: [false, true] }); }
    at = g.to;
  }
  plain(at, total, z.cornice_1_top, z.string);
  // The attic: small square windows, arched ones over the corner.
  at = 0;
  for (const g of groups) {
    plain(at, g.from, z.string, z.cornice_2);
    windows(g, z.string, z.cornice_2, w => { const wide = 2 * w - 0.6; return { s: 0, w: wide, z0: z.string + 0.6, z1: z.cornice_2 - (g.centre ? 0.55 : 0.75), rise: g.centre ? wide / 2 : 0 }; }, {
      extra: (f, w, own) => { if (g.centre) f.paint("bare_concrete", PALE).moulding(own, 0, { wide: 0.12, out: 0.08, foot: own.z0 }); } });
    at = g.to;
  }
  plain(at, total, z.string, z.cornice_2);

  // Mouldings along the whole front.
  m.paint("bare_concrete", PALE);
  line.sweep(m, [[0, 0], [0.12, 0], [0.12, 0.42], [0, 0.5]], d.entrance_width, total);
  line.sweep(m, [[0, z.band_1 - 0.45], [0.16, z.band_1 - 0.3], [0.16, z.band_1], [0.3, z.band_1 + 0.08], [0.3, z.band_1 + 0.26], [0, z.band_1 + 0.3]], d.entrance_width, total);
  const c1 = z.cornice_1, c1t = z.cornice_1_top;
  line.sweep(m, [[0, c1 - 0.15], [0.15, c1 - 0.1], [0.55, c1 + 0.2], [0.55, c1 + 0.42], [0.22, c1 + 0.5], [0.22, c1t - 0.35], [0.38, c1t - 0.25], [0.38, c1t - 0.08], [0, c1t]]);
  line.sweep(m, [[0, z.string - 0.12], [0.22, z.string + 0.04], [0.22, z.string + 0.2], [0, z.string + 0.28]]);
  const c2 = z.cornice_2, top = z.flank_top;
  line.sweep(m, [[0, c2 - 0.05], [0.12, c2], [0.12, c2 + 0.32], [0.62, c2 + 0.45], [0.7, c2 + 0.78], [0.1, c2 + 0.85], [0.1, top], [-0.35, top], [-0.35, top - 1]]);
  // The little blocks under the cornices.
  for (let s = 0.3; s < total; s += 0.55) { const { m: f } = line.frame(m, s - 0.1, s + 0.1); f.paint("bare_concrete", SHADE).block(-0.12, 0.12, 0.1, 0.5, c2 + 0.12, c2 + 0.38, { caps: [true, false] }); }
  // The raised parapet over the corner, stepped down at its ends.
  const wide = half + d.pier_width;
  m.paint("bare_concrete", STONE);
  for (const [more, high] of [[1.1, 0.55], [0, 1]]) line.sweep(m, [[0.05, top - 0.1], [0.05, top + (z.corner_top - top) * high - 0.25], [0.2, top + (z.corner_top - top) * high - 0.2], [0.2, top + (z.corner_top - top) * high], [-0.5, top + (z.corner_top - top) * high], [-0.5, top - 0.6]], middle - wide - more, middle + wide + more);

  tower(m, d, line, middle);
}

function tower(m, d, line, middle) {
  const [a, b] = [line.at(middle - 0.5), line.at(middle + 0.5)], l = Math.hypot(b[0] - a[0], b[1] - a[1]), u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l], mid = line.at(middle);
  const h = d.tower_width / 2, back = d.tower_back + h, base = d.corner_top - 0.3, top = d.tower_top;
  const { m: f } = { m: Object.assign(Object.create(Object.getPrototypeOf(m)), m, { origin: [mid[0] - u[1] * back, mid[1] + u[0] * back], u, n: [u[1], -u[0]] }) };
  for (const turn of [0, 90, 180, -90]) {
    const s = f.turned(turn), crown = top - 1.5, hole = { s: 0, w: d.dial_diameter + 0.9, z0: base + 0.5, z1: crown - 0.35, rise: (d.dial_diameter + 0.9) / 2 }, r = d.dial_diameter / 2;
    s.paint("plaster", STONE).wall(-h, h, base, crown, [hole], { o: h, depth: 0.4, reveal: SHADE, fill: (shape, own, head, o) => {
      const spring = head[0][1], w = own.w / 2;
      shape.paint("plaster", STONE).plate([[-w, o, own.z0], [w, o, own.z0], [w, o, spring], [-w, o, spring]], { out: [0, 1, 0] });
      for (let i = 1; i < head.length; i++) shape.plate([[head[i - 1][0], o, spring], [head[i][0], o, spring], [head[i][0], o, head[i][1]], [head[i - 1][0], o, head[i - 1][1]]], { out: [0, 1, 0] });
      // The bronze grille under the clock.
      const low = own.z0, high = spring - r - 0.25, g = w - 0.35;
      shape.paint("plain", BRONZE).plate([[-g, o + 0.02, low], [g, o + 0.02, low], [g, o + 0.02, high], [-g, o + 0.02, high]], { out: [0, 1, 0] });
      shape.paint("plain", "#6b5d48");
      for (let k = 0; k <= 6; k++) { const x = -g + 2 * g * k / 6; shape.block(x - 0.04, x + 0.04, o + 0.02, o + 0.1, low, high); }
      for (const up of [0, 0.33, 0.66, 1]) shape.block(-g, g, o + 0.02, o + 0.1, low + (high - low) * up - 0.04, low + (high - low) * up + 0.04, { caps: [true, true] });
      shape.dial(0, spring, r, o + 0.02, { face: "#f1efe8", ink: "#23282c", rim: "#8d8574", night: 0.9 });
    } });
    s.paint("bare_concrete", PALE).moulding(hole, h, { wide: 0.26, out: 0.12, foot: hole.z0, key: 0.4 });
    // Two round columns beside the arch, on blocks.
    for (const k of [-1, 1]) {
      const x = k * (h - 0.42), low = base + 0.9, high = crown - 1;
      s.paint("bare_concrete", PALE).block(x - 0.34, x + 0.34, h, h + 0.4, base, low, { caps: [false, true] });
      s.turn([x, h + 0.16], [[0.24, low], [0.21, low + 0.2], [0.18, high - 0.25], [0.26, high]], 10, { smooth: false });
      s.block(x - 0.34, x + 0.34, h, h + 0.4, high, high + 0.3, { caps: [true, true] });
    }
  }
  f.paint("bare_concrete", PALE);
  const crown = top - 1.5, slab = (out, z0, z1) => f.block(-h - out, h + out, -h - out, h + out, z0, z1, { caps: [true, true] });
  slab(0.25, crown - 0.3, crown); slab(0.42, crown, crown + 0.2);
  f.paint("plaster", STONE).block(-h, h, -h, h, crown + 0.2, top - 0.25);
  f.paint("bare_concrete", PALE); slab(0.14, top - 0.25, top);
  // The lantern's foot and the lightning rod.
  f.turn([0, 0], [[1.1, top], [1.1, top + 0.35], [0.75, top + 0.45], [0.6, top + 1.15], [0.75, top + 1.25], [0.4, top + 1.55], [0.14, top + 2]], 12, { smooth: false });
  f.paint("plain", "#a89d88").turn([0, 0], [[0.09, top + 1.9], [0.06, d.spire_top - 0.9], [0.13, d.spire_top - 0.75], [0.02, d.spire_top]], 6);
}

// Whether a face of the city model's shape is what this model stands for: the two street fronts, and the clock tower.
cornerStore.covers = (points, d, { ring }) => {
  const low = Math.min(...points.map(p => p[2])), corners = d.front_corners.map(i => ring[i]);
  const foot = ring[d.front_corners[3]]; // the tower stands behind the corner's middle
  if (Math.max(...points.map(p => p[2])) > d.corner_top + 3 && low > d.flank_top) return points.every(p => Math.hypot(p[0] - foot[0], p[1] - foot[1]) < 9);
  const near = p => corners.slice(1).some((b, i) => {
    const a = corners[i], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t) < 0.4;
  });
  return points.every(near) && Math.max(...points.map(p => p[2])) - low > 1; // an upright one along the front
};
