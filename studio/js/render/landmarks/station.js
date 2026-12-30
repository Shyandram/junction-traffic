// 新竹車站 (1913): the old building between its two later wings. Laid out from the front, s to the right as one looks at it from
// the square; the proportions are read off photographs (landmarks.json beside the place says which numbers are mapped and which assumed).
import { random } from "../wall-looks.js";
import { drawRoof, sweptRoof } from "./shape.js";

const WALL = "#8b8375", TRIM = "#aca392", DARK = "#655f55", ROOF = "#706d52", LEAD = "#8b9296", RUST = "#5d5751", IRON = "#c9c8c0", FRAME = "#cfc9b6", BEIGE = "#a1977f";
// ROOF comes out in the picture as straw with a little green in it (hue about 54), as the two photographs named for it in landmarks.json show it (51, 53).

export function station(m, d, { long, deep }) {
  const porch = d.porch_from_centre, front = deep - d.canopy_depth, eaves = d.cornice_height, top = d.parapet_height, half = d.old_front_width / 2;
  const body = m.turned(0, porch, 0), left = -half, right = half, blind = right + d.blind_bay_width, end = blind + d.south_part_width;
  const o = front, back = d.platform_side - deep;

  // --- the later wings on either side: plain, two storeys, a flat roof
  for (const [s0, s1] of [[-long, porch + left], [porch + end, long]]) laterWing(m, s0, s1, o, back, d.wing_height);

  // --- walls of the old building
  const segment = s => ({ s, w: 1.5, z0: 4.85, z1: 5.8, rise: 0.75 }), tall = s => ({ s, w: 1.15, z0: 4.8, z1: 6.95, rise: 0.57 });
  const low = (s, w = 1.45) => ({ s, w, z0: 1.35, z1: 3.75 });
  const upper = [...[1, -1].flatMap(k => [tall(3.9 * k), tall(6.25 * k), segment(8.9 * k), segment(11.65 * k)])];
  const south = [1, 2, 3, 4, 5].map(k => segment(blind + d.south_part_width * (k - 0.5) / 5));
  const glass = (shape, hole, head, at) => shape.glazing(hole, head, at, { frame: FRAME, bars: hole.w > 1.45 ? [3, 0] : [2, 3], wide: 0.07, night: 0.55, border: 0.09 });
  const face = (holes, s0, s1, z0, z1, at) => { body.paint("plaster", WALL, d.flood); body.wall(s0, s1, z0, z1, holes, { o: at, depth: 0.28, reveal: DARK, fill: glass }); };
  face([...[1, -1].flatMap(k => [low(4.2 * k, 1.1), low(6.25 * k), low(8.9 * k), low(11.65 * k)]), { s: 0, w: 2.3, z0: 0.45, z1: 5.2, rise: 1.0 }], left, right, 0, 4.4, o);
  face(upper, left, right, 4.4, eaves, o);
  face([{ s: right + d.blind_bay_width / 2, w: 3.4, z0: 0.45, z1: 3.5 }], right, blind, 0, 4.4, o + 0.12);
  face([], right, blind, 4.4, eaves + 1.35, o + 0.12);
  face(south.map(hole => low(hole.s)), blind, end, 0, 4.4, o);
  face(south, blind, end, 4.4, eaves, o);
  const rear = body.turned(180);
  rear.paint("plaster", WALL);
  rear.wall(-end, -left, 0, eaves, [...upper, ...south].map(hole => ({ ...hole, s: -hole.s })), { o: -back, depth: 0.2, reveal: DARK, fill: glass });
  for (const [turn, at] of [[90, end], [-90, -left]]) {
    const side = body.turned(turn);
    side.paint("plaster", WALL);
    side.wall(turn > 0 ? -o : back, turn > 0 ? -back : o, 0, eaves, [], { o: at });
  }
  body.paint("bare_concrete", TRIM, d.flood);
  for (const hole of [...upper, ...south]) body.moulding(hole, o, { wide: 0.16, out: 0.05, key: 0.42 });
  body.oculus(right + d.blind_bay_width / 2, 7.95, 0.5, o + 0.12, { ring: TRIM, frame: FRAME });

  // --- piers with bands of cut stone, the cornice and the parapet over it
  const pier = (s, w, z1, at = o, z0 = 0) => {
    body.paint("bare_concrete", TRIM, d.flood).block(s - w / 2, s + w / 2, at - 0.1, at + 0.16, z0, eaves);
    for (let z = z0 + 0.5; z + 0.4 < eaves - 0.35; z += 0.46) body.block(s - w / 2 - 0.05, s + w / 2 + 0.05, at, at + 0.22, z, z + 0.38, { caps: [true, true] });
    body.block(s - w / 2 - 0.05, s + w / 2 + 0.05, at - 0.45, at + 0.24, eaves + 0.25, z1 - 0.22);
    body.block(s - w / 2 - 0.16, s + w / 2 + 0.16, at - 0.55, at + 0.36, z1 - 0.22, z1, { caps: [true, true] });
  };
  for (const s of [5.05, 7.5, 10.25, 13.05].flatMap(v => [v, -v])) pier(s, 0.82, top + 0.45);
  for (const s of [right + 0.45, blind - 0.45]) pier(s, 0.95, top + 1.75, o + 0.12);
  for (let k = 1; k <= 5; k++) pier(blind + d.south_part_width * k / 5 - (k === 5 ? 0.45 : 0), 0.82, top + 0.4);
  const cornice = (s0, s1, at, z) => {
    body.paint("bare_concrete", TRIM, d.flood);
    body.block(s0, s1, at - 0.4, at + 0.2, z, z + 0.14, { caps: [true, true] });
    body.block(s0, s1, at - 0.4, at + 0.34, z + 0.14, z + 0.3, { caps: [true, true] });
    body.paint("plaster", WALL).block(s0, s1, at - 0.35, at - 0.02, z + 0.3, top - 0.12);
    body.paint("bare_concrete", TRIM).block(s0, s1, at - 0.42, at + 0.08, top - 0.12, top + 0.04, { caps: [true, true] });
  };
  cornice(left, right, o, eaves);
  cornice(blind, end, o, eaves);
  body.paint("bare_concrete", TRIM, d.flood).block(right, blind, o - 0.3, o + 0.36, eaves + 1.2, eaves + 1.5, { caps: [true, true] });
  body.block(right + 1, blind - 1, o, o + 0.2, 6.2, 6.4, { caps: [true, true] });
  for (const [s0, s1, at] of [[left, end, back + 0.1]]) body.paint("bare_concrete", TRIM).block(s0, s1, at - 0.35, at + 0.3, eaves, top, { caps: [true, true] });

  // --- a stepped gablet with a bull's eye over the inner windows
  for (const k of [1, -1]) {
    const c = 3.75 * k, z = top;
    body.paint("bare_concrete", TRIM, d.flood);
    const step = (w, z0, z1) => body.block(c - w / 2, c + w / 2, o - 0.35, o + 0.08, z0, z1);
    step(3.3, eaves + 0.3, z + 0.1); step(2.5, z + 0.1, z + 0.75); step(1.75, z + 0.75, z + 1.3);
    body.oculus(c, z + 0.68, 0.42, o + 0.08, { ring: TRIM, frame: FRAME });
    body.paint("bare_concrete", DARK);
    body.skin([[c - 0.16, o, z + 1.05], [c + 0.16, o, z + 1.05], [c + 0.16, o + 0.25, z + 1.05], [c - 0.16, o + 0.25, z + 1.05]],
      [[c - 0.36, o - 0.3, z + 1.72], [c + 0.36, o - 0.3, z + 1.72], [c + 0.36, o + 0.3, z + 1.72], [c - 0.36, o + 0.3, z + 1.72]], { caps: [true, true] });
  }

  // --- roofs: a hipped one over the old front, a taller middle under the clock, a lower one to the south
  const mid = (o + back) / 2, depth = (o - back) / 2, sheet = { tile: ROOF, material: "roof", rib: 0.34, ribR: 0.035, across: 2, down: 1, thick: 0.05 };
  drawRoof(body.turned(0, 0, mid), sweptRoof({ long: half - 0.3, deep: depth - 0.3, gable: depth - 0.31, rise: d.ridge_height - top + 0.5, sag: 0, at: top - 0.5 }), sheet);
  const southMid = (right + end) / 2;
  drawRoof(body.turned(0, southMid, mid), sweptRoof({ long: (end - right) / 2 - 0.3, deep: depth - 0.3, gable: depth - 0.31, rise: d.south_ridge_height - top + 0.5, sag: 0, at: top - 0.5 }), sheet);
  const z = d.middle_roof_height, foot = [[-5.4, depth - 0.4], [5.4, depth - 0.4], [5.4, -depth + 0.4], [-5.4, -depth + 0.4]], crown = [[-1.75, 1.45], [1.75, 1.45], [1.75, -1.45], [-1.75, -1.45]];
  body.paint("roof", ROOF).skin(foot.map(([s, q]) => [s, q + mid, top - 0.5]), crown.map(([s, q]) => [s, q + mid, z]), { caps: [false, true] });
  for (const k of [1, -1]) for (let i = -15; i <= 15; i++) { // its seams, front and back
    const s = i * 0.34, up = Math.min(1, (5.4 - Math.abs(s)) / 3.65), q = depth - 0.4;
    if (up > 0.08) body.bar([[s, mid + k * q, top - 0.5], [s, mid + k * (q - (q - 1.45) * up), top - 0.5 + (z - top + 0.5) * up]], 0.06, 0.045);
  }

  clockTower(body.turned(0, 0, mid), z - 0.35, d);
  entrancePorch(body, d, o);

  // --- the lean-to along the front: sheet roof on iron posts, on a raised floor
  const edge = deep - 0.7, spans = [[left, -d.porch_width / 2], [d.porch_width / 2, end]];
  body.paint("concrete", "#8f8a80").block(left, end, o - 0.1, edge - 0.1, 0, 0.3);
  body.block(left, end, edge - 0.1, edge + 0.25, 0, 0.15);
  for (const [s0, s1] of spans) {
    body.paint("roof", RUST).plate([[s0, o, 4.55], [s1, o, 4.55], [s1, edge, 3.75], [s0, edge, 3.75]], { out: [0, 0.2, 1] });
    body.paint("plain", "#55504a", 0.12).plate([[s0, o, 4.47], [s1, o, 4.47], [s1, edge, 3.67], [s0, edge, 3.67]], { out: [0, 0, -1] });
    body.paint("roof", RUST);
    for (let s = s0 + 0.2; s < s1; s += 0.4) body.bar([[s, o, 4.55], [s, edge, 3.75]], 0.05, 0.04);
    body.paint("metal", "#6f6d68").block(s0, s1, edge - 0.06, edge + 0.06, 3.58, 3.78, { caps: [true, true] });
    const posts = Math.max(2, Math.round((s1 - s0) / 4.6));
    for (let k = 0; k <= posts; k++) {
      const s = s0 + 0.5 + (s1 - s0 - 1) * k / posts;
      body.paint("plain", IRON).turn([s, edge - 0.25], [[0.13, 0.3], [0.13, 0.75], [0.085, 0.8], [0.075, 3.3], [0.14, 3.45], [0.14, 3.6]], 8);
    }
  }
}

function laterWing(m, s0, s1, o, back, top) {
  const bays = Math.max(1, Math.round((s1 - s0) / 3.7)), bay = (s1 - s0) / bays, front = m;
  const holes = (z0, z1, w) => Array.from({ length: bays }, (_, k) => ({ s: s0 + bay * (k + 0.5), w: Math.min(w, bay - 0.8), z0, z1 }));
  const pane = (shape, hole, head, at) => shape.glazing(hole, head, at, { frame: "#8d8d88", bars: [2, 1], wide: 0.06, night: random(hole.s, Math.round(hole.z0)) < 0.4 ? 0.3 : 0, room: "#eef0e4" });
  const wall = (shape, list, z0, z1, at) => { shape.paint("plaster", BEIGE); shape.wall(list.from ?? s0, list.to ?? s1, z0, z1, list, { o: at, depth: 0.2, reveal: "#7c6d52", fill: pane }); };
  wall(front, holes(0.9, 3, 2.7), 0, 3.6, o); wall(front, holes(4.7, 6.5, 2.7), 3.6, top, o);
  const rear = m.turned(180), turned = list => Object.assign(list.map(hole => ({ ...hole, s: -hole.s })), { from: -s1, to: -s0 });
  wall(rear, turned(holes(0.9, 3, 2.7)), 0, 3.6, -back); wall(rear, turned(holes(4.7, 6.5, 2.7)), 3.6, top, -back);
  m.paint("plaster", BEIGE);
  for (const s of [s0, s1]) m.plate([[s, o, 0], [s, back, 0], [s, back, top], [s, o, top]], { out: [s === s0 ? -1 : 1, 0, 0] });
  for (let k = 0; k <= bays; k++) { const s = Math.min(s1 - 0.2, Math.max(s0 + 0.2, s0 + bay * k)); m.block(s - 0.2, s + 0.2, o, o + 0.28, 0, top); }
  m.paint("plaster", "#ada28b").block(s0, s1, o, o + 0.4, top - 0.5, top, { caps: [true, true] });
  m.paint("concrete", "#85837d").plate([[s0, o, top - 0.05], [s1, o, top - 0.05], [s1, back, top - 0.05], [s0, back, top - 0.05]], { out: [0, 0, 1] });
  m.paint("roof", "#643a35").plate([[s0, o + 0.28, 3.85], [s1, o + 0.28, 3.85], [s1, o + 3.6, 3.35], [s0, o + 3.6, 3.35]], { out: [0, 0.2, 1] });
  m.paint("plain", "#6d6860").plate([[s0, o + 0.28, 3.78], [s1, o + 0.28, 3.78], [s1, o + 3.6, 3.28], [s0, o + 3.6, 3.28]], { out: [0, 0, -1] });
  for (let k = 0; k <= bays; k += 2) m.paint("metal", "#8c8c88").turn([Math.min(s1 - 0.2, Math.max(s0 + 0.2, s0 + bay * k)), o + 3.4], [[0.06, 0], [0.06, 3.3]], 6);
}

// Lead-grey, square, a clock on each side, under a helmet with a spike.
function clockTower(m, foot, d) {
  const w = d.clock_tower_width / 2, top = d.clock_tower_height, eaves = top - 2.55;
  m.paint("plain", LEAD);
  m.block(-w - 0.12, w + 0.12, -w - 0.12, w + 0.12, foot - 0.8, foot + 0.9, { taper: 0.1 });
  m.block(-w + 0.1, w - 0.1, -w + 0.1, w - 0.1, foot + 0.9, eaves);
  for (const s of [-1, 1]) for (const o of [-1, 1]) { // corner posts
    m.block(...[s * (w - 0.24) - 0.2, s * (w - 0.24) + 0.2], ...[o * (w - 0.24) - 0.2, o * (w - 0.24) + 0.2], foot + 0.9, eaves);
  }
  m.block(-w - 0.08, w + 0.08, -w - 0.08, w + 0.08, eaves - 0.18, eaves, { caps: [true, true] });
  m.block(-w - 0.28, w + 0.28, -w - 0.28, w + 0.28, eaves, eaves + 0.16, { caps: [true, true] });
  for (let k = 0; k < 4; k++) {
    const side = m.turned(90 * k);
    side.paint("plain", LEAD);
    side.moulding({ s: 0, w: 1.12, z0: eaves - 1.7, z1: eaves - 0.38, rise: 0.56 }, w - 0.1, { wide: 0.12, out: 0.13, foot: eaves - 1.6, key: 0.2 });
    side.dial(0, eaves - 0.98, 0.46, w - 0.1, { face: "#e6e3d6" });
  }
  const r = (w + 0.12) / Math.cos(Math.PI / 8), ogee = [[1, 0.16], [0.99, 0.45], [0.93, 0.8], [0.78, 1.12], [0.55, 1.36], [0.28, 1.5], [0.12, 1.6]];
  m.paint("plain", "#8f979b").turn([0, 0], ogee.map(([k, z]) => [r * k, eaves + z]), 8, { smooth: false, phase: Math.PI / 8 });
  m.turn([0, 0], [[0.16, eaves + 1.6], [0.22, eaves + 1.7], [0.08, eaves + 1.95], [0.02, top]], 6);
}

// Four stone piers, an arch on stout columns in front, a gable over it, an oculus over the opening at each side, a small green roof.
function entrancePorch(body, d, o) {
  const w = d.porch_width / 2, out = o + d.porch_depth, pw = 1.2, eaves = 6.75, peak = d.porch_height;
  const m = body;
  const bands = (s, q) => {
    m.paint("stone", "#857f74").block(s - pw / 2 - 0.12, s + pw / 2 + 0.12, q - pw / 2 - 0.12, q + pw / 2 + 0.12, 0, 0.95);
    m.paint("bare_concrete", TRIM, d.flood * 0.7).block(s - pw / 2 - 0.05, s + pw / 2 + 0.05, q - pw / 2 - 0.05, q + pw / 2 + 0.05, 0.95, 1.75);
    m.block(s - pw / 2 + 0.05, s + pw / 2 - 0.05, q - pw / 2 + 0.05, q + pw / 2 - 0.05, 1.75, eaves);
    for (let z = 1.85; z + 0.4 < eaves; z += 0.49) m.block(s - pw / 2, s + pw / 2, q - pw / 2, q + pw / 2, z, z + 0.42, { caps: [true, true] });
    m.block(s - pw / 2 - 0.2, s + pw / 2 + 0.2, q - pw / 2 - 0.2, q + pw / 2 + 0.2, eaves, eaves + 0.28, { caps: [true, true] });
    m.block(s - pw / 2 + 0.05, s + pw / 2 - 0.05, q - pw / 2 + 0.05, q + pw / 2 - 0.05, eaves + 0.28, eaves + 0.9);
    m.block(s - pw / 2 - 0.08, s + pw / 2 + 0.08, q - pw / 2 - 0.08, q + pw / 2 + 0.08, eaves + 0.9, eaves + 1.05, { caps: [true, true] });
    m.paint("concrete", "#6f685e").turn([s, q], [[0.12, eaves + 1.05], [0.27, eaves + 1.18], [0.32, eaves + 1.37], [0.24, eaves + 1.57], [0.05, eaves + 1.67]], 10);
  };
  for (const s of [-1, 1]) { bands(s * (w - pw / 2), out - pw / 2); }
  const inner = w - pw, arc = { s: 0, w: 2 * inner - 0.75, z0: 0, z1: 6.15, rise: inner - 0.375 }, spring = arc.z1 - arc.rise;
  const gable = (shape, half, plane, hole, night) => {
    shape.paint("plaster", WALL, night);
    shape.wall(-half, half, spring, eaves + 0.2, [{ ...hole, z0: spring }], { o: plane, depth: 0.55, reveal: TRIM });
    shape.plate([[-half, plane, eaves + 0.2], [half, plane, eaves + 0.2], [0, plane, peak - 0.2]], { out: [0, 1, 0] });
    shape.paint("bare_concrete", TRIM, night);
    for (const k of [1, -1]) shape.bar([[k * (half + 0.1), plane - 0.1, eaves + 0.25], [0, plane - 0.1, peak - 0.12]], 0.75, 0.22);
  };
  gable(m, inner, out - 0.2, arc, d.flood);
  m.paint("bare_concrete", TRIM, d.flood).moulding({ ...arc }, out - 0.2, { wide: 0.4, out: 0.1 });
  m.paint("bare_concrete", DARK).skin([[-0.2, out - 0.2, 5.95], [0.2, out - 0.2, 5.95], [0.2, out + 0.12, 5.95], [-0.2, out + 0.12, 5.95]], [[-0.36, out - 0.2, 7.25], [0.36, out - 0.2, 7.25], [0.36, out + 0.16, 7.25], [-0.36, out + 0.16, 7.25]], { caps: [true, true] });
  m.block(-0.5, 0.5, out - 0.2, out + 0.2, 7.25, 7.42, { caps: [true, true] });
  // The bottle-shaped columns that carry the arch, on high bases.
  for (const s of [-1, 1]) for (const q of [out - 0.65, out - 1.5]) {
    const x = s * (inner - 0.22);
    m.paint("bare_concrete", TRIM).block(x - 0.36, x + 0.36, q - 0.36, q + 0.36, 0, 1.85);
    m.paint("concrete", "#8d8577").turn([x, q], [[0.34, 1.85], [0.36, 1.95], [0.3, 2.05], [0.33, 2.5], [0.29, 3.1], [0.24, 3.6], [0.32, 3.7], [0.32, 3.8]], 14);
    m.paint("bare_concrete", TRIM).block(x - 0.38, x + 0.38, q - 0.38, q + 0.38, 3.8, spring - 0.14);
    m.block(x - 0.48, x + 0.48, q - 0.48, q + 0.48, spring - 0.14, spring, { caps: [true, true] });
  }
  // Its sides: an opening under a beam, a wall with an oculus, a low gable.
  const long = (out - o) / 2, centre = o + long;
  for (const turn of [90, -90]) {
    const side = m.turned(turn, 0, centre);
    side.paint("plaster", WALL, d.flood * 0.5).wall(-long, long, 4.1, eaves + 0.2, [], { o: w - 0.25 });
    side.plate([[-long, w - 0.25, eaves + 0.2], [long, w - 0.25, eaves + 0.2], [0, w - 0.25, peak - 0.5]], { out: [0, 1, 0] });
    side.paint("bare_concrete", TRIM);
    side.block(-long, long, w - 0.75, w - 0.2, 3.85, 4.1, { caps: [true, true] });
    for (const k of [1, -1]) side.bar([[k * long, w - 0.35, eaves + 0.2], [0, w - 0.35, peak - 0.45]], 0.55, 0.18);
    side.oculus(0, 5.6, 0.47, w - 0.25, { ring: TRIM, frame: FRAME });
  }
  // Two crossing roofs behind the gables, and the ceiling.
  m.paint("roof", ROOF);
  for (const k of [1, -1]) {
    m.plate([[k * (w - 0.3), o, eaves + 0.15], [k * (w - 0.3), out - 0.3, eaves + 0.15], [0, out - 0.3, peak - 0.3], [0, o, peak - 0.3]], { out: [k, 0, 1] });
    m.plate([[-(w - 0.3), centre + k * long, eaves + 0.15], [w - 0.3, centre + k * long, eaves + 0.15], [w - 0.3, centre, peak - 0.6], [-(w - 0.3), centre, peak - 0.6]], { out: [0, k, 1] });
  }
  m.paint("plain", "#5b544b", 0.35).plate([[-w + 0.3, o, 6.3], [w - 0.3, o, 6.3], [w - 0.3, out - 0.75, 6.3], [-w + 0.3, out - 0.75, 6.3]], { out: [0, 0, -1] });
  m.paint("concrete", "#8f8a80").block(-w + pw + 0.1, w - pw - 0.1, o, out - 0.4, 0, 0.42);
  m.block(-w + pw + 0.1, w - pw - 0.1, out - 0.4, out - 0.1, 0, 0.21);
}
