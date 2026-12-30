// St Paul's, Hammersmith (1883): brown stone with pale dressings, a high slate roof over a nave of six bays with lean-to aisles, a lower
// chancel with a pierced parapet, a tower with four stone pinnacles on its north side, and a pale low hall (2011) before the west front.
// The long side north is the front: s runs west. d: the numbers of landmarks.json.
import { arch, mix } from "./shape.js";

const STONE = "#7a6450", DRESS = "#a0957e", EDGE = "#8a7f6b", SLATE = "#3b3d40", LEAD = "#2a2c30", PALE = "#a9a392", TIMBER = "#6e4a2a";
const lancet = (s, w, z0, z1) => ({ s, w, z0, z1, rise: w * 1.05, point: true });
const pane = (m, hole, head, o) => m.glazing(hole, head, o, { frame: LEAD, bars: [0, Math.max(2, Math.round((hole.z1 - hole.z0) / 0.9))], wide: 0.04, night: 0.22, border: 0.05 });
const holes = { depth: 0.35, reveal: DRESS, fill: pane };

export function church(m, d, { long, deep }) {
  const mid = d.nave_middle, half = d.nave_width / 2, west = d.west_front, chancel = d.chancel_from, eaves = d.nave_eaves_height;
  const nave = m.turned(0, 0, mid), bay = (west - chancel) / 6;
  for (const turn of [0, 180]) {
    const way = turn ? -1 : 1, side = nave.turned(turn), run = (s0, s1) => way > 0 ? [s0, s1] : [-s1, -s0], out = turn ? deep + mid - 0.7 : deep - mid - 0.7;
    // the clerestory: three lancets to a bay, two in the westernmost
    const lights = Array.from({ length: 6 }, (_, k) => (k === 5 ? [-0.85, 0.85] : [-1.55, 0, 1.55]).map(e => lancet(way * (chancel + bay * (k + 0.5) + e), 0.95, d.aisle_top_height + 0.6, eaves - 1.35))).flat();
    const [a, b] = run(chancel, west);
    side.paint("stone", STONE).wall(a, b, d.aisle_top_height - 0.3, eaves, lights, { o: half, ...holes });
    side.paint("bare_concrete", DRESS);
    for (const hole of lights) side.moulding(hole, half, { wide: 0.17, out: 0.07 });
    side.block(a, b, half, half + 0.14, d.aisle_top_height + 0.35, d.aisle_top_height + 0.55, { caps: [true, true] }).block(a, b, half, half + 0.3, eaves - 0.35, eaves, { caps: [true, true] });
    for (let k = 0; k <= 6; k++) buttress(side, way * (chancel + bay * k), half, 0.75, 0.55, d.aisle_top_height, eaves - 1);
    // the aisle: pairs of lancets between buttresses, under a lean-to roof
    const [p, q] = run(turn ? chancel : -long + 2 * d.tower_half, west), low = [];
    for (let k = turn ? 0 : -1; k < 6; k++) for (const e of [-0.8, 0.8]) if (turn || Math.abs(chancel + bay * (k + 0.5) - d.porch_middle) > 2.5) low.push(lancet(way * (chancel + bay * (k + 0.5) + e), 0.8, 2.3, 5.2));
    side.paint("stone", STONE).wall(p, q, 0, d.aisle_eaves_height, low.filter(hole => hole.s - 0.5 > p && hole.s + 0.5 < q), { o: out, ...holes });
    side.paint("bare_concrete", DRESS);
    for (const hole of low) if (hole.s - 0.5 > p && hole.s + 0.5 < q) side.moulding(hole, out, { wide: 0.16, out: 0.06, foot: 2.3 });
    side.block(p, q, out, out + 0.16, 0, 0.6).block(p, q, out, out + 0.1, 1.85, 2.05, { caps: [true, true] }).block(p, q, out, out + 0.25, d.aisle_eaves_height - 0.3, d.aisle_eaves_height, { caps: [true, true] });
    for (let k = 0; k <= 6; k++) if (Math.abs(chancel + bay * k - d.porch_middle) > 2.2) buttress(side, way * (chancel + bay * k), out, 0.7, 0.75, 0, d.aisle_eaves_height - 1.2);
    side.paint("roof", SLATE).plate([[p, out + 0.35, d.aisle_eaves_height - 0.05], [q, out + 0.35, d.aisle_eaves_height - 0.05], [q, half, d.aisle_top_height], [p, half, d.aisle_top_height]], { out: [0, 1, 1] });
    // the aisle's ends, and the stone edge over them
    for (const s of [p, q]) {
      side.paint("stone", STONE).plate([[s, half, 0], [s, out, 0], [s, out, d.aisle_eaves_height], [s, half, d.aisle_top_height]], { out: [Math.sign(s - (p + q) / 2), 0, 0] });
      side.paint("bare_concrete", DRESS).bar([[s, out + 0.35, d.aisle_eaves_height - 0.05], [s, half, d.aisle_top_height + 0.05]], 0.5, 0.3);
    }
    // the chancel: small paired lights and a pierced parapet, set a little in
    const [e, f] = run(-long + 0.5, chancel), top = d.chancel_eaves_height, many = 9;
    const small = Array.from({ length: many }, (_, k) => lancet(mix(e, f, (k + 0.5) / many), 0.75, top - 3.6, top - 1.1));
    side.paint("stone", STONE).wall(e, f, 0, top - 4, [], { o: half - 0.2 }); side.wall(e, f, top - 4, top, small, { o: half - 0.2, ...holes });
    side.paint("bare_concrete", DRESS);
    for (const hole of small) side.moulding(hole, half - 0.2, { wide: 0.16, out: 0.06, foot: hole.z0 });
    parapet(side, e, f, half - 0.05, top);
  }
  roof(nave, chancel, west - 0.2, half + 0.35, eaves, d.nave_ridge_height); roof(nave, -long + 0.6, chancel, half - 0.5, d.chancel_eaves_height, d.nave_ridge_height - 0.6);
  // the gable between nave and chancel shows over the lower roof
  for (const s of [chancel, -long + 0.5, west]) coping(nave, s, half + (s === west ? 0.1 : 0), s === -long + 0.5 ? d.chancel_eaves_height : eaves, d.nave_ridge_height + 0.35);
  gable(nave.turned(90, west, 0), half, eaves, d.nave_ridge_height + 0.2, [[-3.6, 0.95, 8.4, 15], [-1.25, 1.1, 8.4, 18], [1.25, 1.1, 8.4, 18], [3.6, 0.95, 8.4, 15]]);
  gable(nave.turned(-90, -long + 0.5, 0), half, d.chancel_eaves_height, d.nave_ridge_height - 0.2, [[-2.7, 1.1, 5, 14], [0, 1.3, 5, 15.6], [2.7, 1.1, 5, 14]]);
  for (const o of [-1, 1]) {
    buttress(nave.turned(90, west, 0), o * (half - 0.5), 0, 1.1, 1.1, 0, eaves - 1.6);
    nave.paint("stone", STONE).turn([-long + 1, o * (half + 0.1)], [[1.1, 0], [1.1, d.chancel_eaves_height]], 8, { smooth: false, phase: Math.PI / 8 });
    pinnacle(nave, -long + 1, o * (half + 0.1), 1.05, d.chancel_eaves_height, d.chancel_eaves_height + 5, d.chancel_eaves_height + 11);
  }
  southChapel(nave, -long + 3, chancel, half, deep + mid - 0.7);
  porch(m.turned(0, d.porch_middle, deep - 0.7), 2.6);
  tower(m.turned(0, -long + d.tower_half, deep - d.tower_half), d);
  hall(m.turned(0, (d.hall_from + long) / 2, d.hall_middle), (long - d.hall_from) / 2, d.hall_width / 2, d, west);
}

// A buttress against the wall plane o, its head sloped back to the wall.
function buttress(m, s, o, w, out, z0, z1) {
  m.paint("stone", STONE).block(s - w / 2, s + w / 2, o - 0.05, o + out, z0, z1, { caps: [false, false] });
  m.paint("bare_concrete", DRESS).skin([[s - w / 2 - 0.04, o - 0.05, z1], [s + w / 2 + 0.04, o - 0.05, z1], [s + w / 2 + 0.04, o + out + 0.05, z1], [s - w / 2 - 0.04, o + out + 0.05, z1]],
    [[s - w / 2 - 0.04, o - 0.05, z1 + out * 1.6], [s + w / 2 + 0.04, o - 0.05, z1 + out * 1.6], [s + w / 2 + 0.04, o, z1 + out * 1.6], [s - w / 2 - 0.04, o, z1 + out * 1.6]]);
  for (let z = z0 + 0.5, k = 0; z + 0.4 < z1; z += 0.8, k++) for (const e of [-1, 1]) m.plate([[s + e * (w / 2 + 0.01), o + out + 0.02, z], [s + e * (w / 2 - (k % 2 ? 0.26 : 0.16)), o + out + 0.02, z], [s + e * (w / 2 - (k % 2 ? 0.26 : 0.16)), o + out + 0.02, z + 0.4], [s + e * (w / 2 + 0.01), o + out + 0.02, z + 0.4]], { out: [0, 1, 0] });
}

function roof(m, s0, s1, half, z0, z1) {
  for (const o of [-1, 1]) m.paint("roof", SLATE).plate([[s0, o * half, z0], [s1, o * half, z0], [s1, 0, z1], [s0, 0, z1]], { out: [0, o, 1] });
  m.paint("bare_concrete", EDGE).bar([[s0, 0, z1 - 0.05], [s1, 0, z1 - 0.05]], 0.3, 0.2);
}

// The stone edge of a gable at s, with a cross at its top.
function coping(m, s, half, z0, z1) {
  for (const o of [-1, 1]) m.paint("bare_concrete", DRESS).skin([[s - 0.3, o * (half + 0.45), z0 - 0.35], [s + 0.3, o * (half + 0.45), z0 - 0.35], [s + 0.3, o * (half + 0.45), z0 + 0.15], [s - 0.3, o * (half + 0.45), z0 + 0.15]],
    [[s - 0.3, 0, z1 - 0.5], [s + 0.3, 0, z1 - 0.5], [s + 0.3, 0, z1], [s - 0.3, 0, z1]], { caps: [true, false] });
  m.paint("bare_concrete", DRESS).block(s - 0.2, s + 0.2, -0.2, 0.2, z1 - 0.2, z1 + 0.5, { taper: 0.08 }).block(s - 0.07, s + 0.07, -0.07, 0.07, z1 + 0.5, z1 + 1.6).block(s - 0.07, s + 0.07, -0.42, 0.42, z1 + 1.05, z1 + 1.2, { caps: [true, true] });
}

// A gable wall in the plane o = 0 with tall lancets: [s, width, foot, head].
function gable(m, half, eaves, ridge, lights) {
  m.paint("stone", STONE).plate([[-half, 0, 0], [half, 0, 0], [half, 0, eaves], [0, 0, ridge], [-half, 0, eaves]], { out: [0, 1, 0] });
  for (const [s, w, z0, z1] of lights) {
    const hole = lancet(s, w, z0, z1);
    pane(m, hole, arch(hole), 0.03);
    m.paint("bare_concrete", DRESS).moulding(hole, 0, { wide: 0.3, out: 0.2, foot: z0 });
  }
  const [a, b] = [lights[0][0] - 1, lights.at(-1)[0] + 1], z = lights[0][2];
  m.paint("bare_concrete", DRESS).block(a, b, 0, 0.3, z - 0.35, z, { caps: [true, true] }).block(-half, half, 0, 0.12, 6.8, 7.05, { caps: [true, true] });
  // the pale top of the gable with its small lights
  const t = 0.72, h = half * (1 - t), low = mix(eaves, ridge, t);
  m.plate([[-h, 0.06, low], [h, 0.06, low], [0, 0.06, ridge]], { out: [0, 1, 0] });
  m.paint("plain", LEAD);
  for (const k of [-2, -1, 0, 1, 2]) m.plate([[k * 0.42 - 0.1, 0.09, low + 0.35], [k * 0.42 + 0.1, 0.09, low + 0.35], [k * 0.42 + 0.1, 0.09, low + 1.5 - Math.abs(k) * 0.42], [k * 0.42 - 0.1, 0.09, low + 1.5 - Math.abs(k) * 0.42]], { out: [0, 1, 0] });
}

// A pierced parapet: a rail on small piers.
function parapet(m, a, b, o, z) {
  m.paint("bare_concrete", DRESS).block(a, b, o - 0.3, o + 0.12, z - 0.1, z + 0.25, { caps: [true, true] }).block(a, b, o - 0.25, o + 0.05, z + 0.95, z + 1.15, { caps: [true, true] });
  const n = Math.round((b - a) / 0.62);
  for (let k = 0; k <= n; k++) m.block(mix(a, b, k / n) - 0.12, mix(a, b, k / n) + 0.12, o - 0.2, o, z + 0.25, z + 0.95, { caps: [false, false] });
}

// An eight-sided stone turret from z0, its shaft up to z1 and its spire to z2.
function pinnacle(m, s, o, r, z0, z1, z2) {
  m.paint("bare_concrete", DRESS).turn([s, o], [[r + 0.12, z0 - 0.15], [r + 0.12, z0 + 0.15], [r * 0.9, z0 + 0.3], [r * 0.82, z1 - 0.25], [r, z1 - 0.1], [r, z1 + 0.1], [r * 0.72, z1 + 0.25], [0.12, z2 - 0.5], [0.24, z2 - 0.35], [0.05, z2]], 8, { smooth: false, phase: Math.PI / 8 });
  m.paint("plain", EDGE);
  for (let k = 0; k < 8; k++) { const a = k * Math.PI / 4, c = Math.cos(a), q = Math.sin(a), e = r * 0.8, at = (x, z) => [s + c * e - q * x, o + q * e + c * x, z]; m.plate([at(-0.12, z0 + 0.6), at(0.12, z0 + 0.6), at(0.12, z1 - 0.7), at(-0.12, z1 - 0.7)], { out: [c, q, 0] }); }
  m.paint("bare_concrete", DRESS).block(s - 0.05, s + 0.05, o - 0.05, o + 0.05, z2 - 0.1, z2 + 0.55).block(s - 0.22, s + 0.22, o - 0.05, o + 0.05, z2 + 0.2, z2 + 0.32, { caps: [true, true] });
}

function tower(m, d) {
  const r = d.tower_half - 0.75, [clock, belfry, top] = [d.clock_stage_from, d.belfry_from, d.tower_parapet_height], low = clock - 6.6;
  for (const turn of [0, 90, 180, -90]) {
    const f = m.turned(turn), louvres = [-1.05, 1.05].map(s => lancet(s, 1.3, belfry + 0.9, top - 3.2));
    f.paint("stone", STONE).wall(-r, r, 0, low, turn ? [] : [lancet(0, 1.7, 0, 3.4)], { o: r, ...holes });
    f.wall(-r, r, low, clock, [lancet(0, 0.7, low + 1.6, low + 4.8)], { o: r, ...holes });
    f.wall(-r, r, clock, belfry, [-0.6, 0, 0.6].map(s => lancet(s, 0.36, clock + 0.8, clock + 2.4)), { o: r, ...holes });
    f.wall(-r, r, belfry, top - 1.9, louvres, { o: r, depth: 0.5, reveal: DRESS, fill: (q, hole, head, o) => {
      q.paint("plain", "#241d17").plate([[hole.s - 0.65, o, hole.z0], [hole.s + 0.65, o, hole.z0], [hole.s + 0.65, o, hole.z1], [hole.s - 0.65, o, hole.z1]], { out: [0, 1, 0] });
      q.paint("plain", "#7a5a35");
      for (let z = hole.z0 + 0.1; z < head[0][1]; z += 0.85) q.plate([[hole.s - 0.65, o + 0.05, z + 0.6], [hole.s + 0.65, o + 0.05, z + 0.6], [hole.s + 0.65, o + 0.42, z], [hole.s - 0.65, o + 0.42, z]], { out: [0, 1, 0.7] });
    } });
    f.paint("bare_concrete", DRESS);
    for (const hole of louvres) f.moulding(hole, r, { wide: 0.3, out: 0.15, foot: hole.z0 });
    for (const s of [-0.6, 0, 0.6]) f.moulding(lancet(s, 0.36, clock + 0.8, clock + 2.4), r, { wide: 0.12, out: 0.06, foot: clock + 0.8 });
    f.moulding(lancet(0, 0.7, low + 1.6, low + 4.8), r, { wide: 0.22, out: 0.1, foot: low + 1.6 });
    for (const z of [low, clock, belfry]) f.paint("bare_concrete", DRESS).block(-r, r, r, r + 0.18, z - 0.25, z + 0.15, { caps: [true, true] });
    f.block(-r, r, r - 0.1, r + 0.1, top - 1.95, top - 1.15, { caps: [true, true] });
    parapet(f, -r, r, r + 0.05, top - 1.15);
    f.paint("bare_concrete", DRESS).block(-1.75, 1.75, r, r + 0.05, d.dial_height - 1.75, d.dial_height + 1.75);
    f.dial(0, d.dial_height, d.dial_diameter / 2, r + 0.05, { face: "#c9c1a8", ink: "#6b5a34", rim: "#6f6653", night: 0.35 });
  }
  m.paint("concrete", "#6f6c66").plate([[-r, -r, top - 1.2], [r, -r, top - 1.2], [r, r, top - 1.2], [-r, r, top - 1.2]], { out: [0, 0, 1] });
  for (const s of [-1, 1]) for (const o of [-1, 1]) {
    const c = [s * (r - 0.05), o * (r - 0.05)], ring = { smooth: false, phase: Math.PI / 8 };
    m.paint("stone", STONE).turn(c, [[1.25, 0], [1.25, low], [1.1, low + 0.4], [1.1, clock], [1, clock + 0.4], [1, top - 1.2]], 8, ring);
    m.paint("bare_concrete", EDGE);
    for (const z of [low, clock, belfry, (belfry + top) / 2]) m.turn(c, [[1.05, z - 0.3], [1.33, z - 0.15], [1.33, z + 0.02], [1.02, z + 0.35]], 8, ring);
    for (let z = 0.8, k = 0; z < top - 2; z += 0.55, k++) for (let e = k % 2; e < 8; e += 2) { // long and short stones at its corners
      const q = (z < low ? 1.27 : z < clock ? 1.12 : 1.02), a = Math.PI / 8 + e * Math.PI / 4, at = (turn, r, up) => [c[0] + Math.cos(a + turn) * r, c[1] + Math.sin(a + turn) * r, up];
      for (const t of [-0.3, 0.3]) m.plate([at(0, q, z), at(t, q * 0.95, z), at(t, q * 0.95, z + 0.4), at(0, q, z + 0.4)], { out: [Math.cos(a + t), Math.sin(a + t), 0] });
    }
    pinnacle(m, ...c, 0.95, top - 1.1, top + 2.6, d.pinnacle_height - 0.5);
  }
  m.paint("plain", "#b8b8b4").turn([0, 0], [[0.07, top - 1.2], [0.05, d.pinnacle_height + 1]], 6);
}

// The gabled porch: a pointed door under a steep roof.
function porch(m, out) {
  const half = 2.3, eaves = 3.6, ridge = 7, door = { ...lancet(0, 2.3, 0, 3.9), rise: 1.7 };
  m.paint("stone", STONE).wall(-half, half, 0, eaves + 0.35, [door], { o: out, depth: 0.7, reveal: DRESS, fill: (q, hole, head, o) => { q.paint("plain", "#33261c", 0.15); for (let i = 1; i < head.length; i++) q.plate([[head[i - 1][0], o, 0], [head[i][0], o, 0], [head[i][0], o, head[i][1]], [head[i - 1][0], o, head[i - 1][1]]], { out: [0, 1, 0] }); } });
  m.plate([[-half, out, eaves + 0.35], [half, out, eaves + 0.35], [0, out, ridge]], { out: [0, 1, 0] });
  m.paint("bare_concrete", DRESS).moulding(door, out, { wide: 0.4, out: 0.15, foot: 0 });
  for (const s of [-1, 1]) {
    m.paint("stone", STONE).plate([[s * half, -0.2, 0], [s * half, out, 0], [s * half, out, eaves], [s * half, -0.2, eaves]], { out: [s, 0, 0] });
    m.paint("roof", SLATE).plate([[s * (half + 0.3), -0.6, eaves - 0.1], [s * (half + 0.3), out, eaves - 0.1], [0, out, ridge], [0, -3.2, ridge]], { out: [s, 0, 1] });
    m.paint("bare_concrete", DRESS).skin([[s * (half + 0.4), out - 0.15, eaves - 0.35], [s * (half + 0.4), out + 0.2, eaves - 0.35], [s * (half + 0.4), out + 0.2, eaves + 0.1], [s * (half + 0.4), out - 0.15, eaves + 0.1]], [[0, out - 0.15, ridge - 0.15], [0, out + 0.2, ridge - 0.15], [0, out + 0.2, ridge + 0.3], [0, out - 0.15, ridge + 0.3]], { caps: [true, false] });
  }
  m.block(-0.08, 0.08, out - 0.05, out + 0.11, ridge + 0.2, ridge + 1.2).block(-0.35, 0.35, out - 0.05, out + 0.11, ridge + 0.7, ridge + 0.85, { caps: [true, true] });
}

// The chapel on the chancel's south side: lower, under a roof of its own.
function southChapel(m, s0, s1, half, out) {
  const f = m.turned(180), [a, b] = [-s1 + 0.3, -s0], c = (half + out) / 2, lights = Array.from({ length: 5 }, (_, k) => lancet(mix(a, b, (k + 0.5) / 5), 0.85, 2.3, 5));
  f.paint("stone", STONE).wall(a, b, 0, 6, lights, { o: out, ...holes });
  for (const s of [a, b]) f.plate([[s, half, 0], [s, out, 0], [s, out, 6], [s, c, 10.2], [s, half, 6]], { out: [Math.sign(s - (a + b) / 2), 0, 0] });
  f.paint("roof", SLATE).plate([[a, out + 0.3, 5.8], [b, out + 0.3, 5.8], [b, c, 10.2], [a, c, 10.2]], { out: [0, 1, 1] }); f.plate([[a, half - 0.5, 5.8], [b, half - 0.5, 5.8], [b, c, 10.2], [a, c, 10.2]], { out: [0, -1, 1] });
  f.paint("bare_concrete", DRESS).block(a, b, out, out + 0.22, 5.7, 6, { caps: [true, true] });
}

// The hall of 2011: pale stone boxes with narrow windows, a tall timber entrance between them under a flat roof that stands out.
function hall(m, l, q, d, west) {
  const h = d.hall_height, dark = (f, hole, head, o) => f.glazing(hole, head, o, { frame: "#3b352c", bars: [0, 1], night: 0.4 });
  const slots = (a, b, n) => Array.from({ length: n }, (_, k) => [[0.7, 0.3, 2.4]].map(([w, z0, z1]) => ({ s: mix(a, b, (k + 0.5) / n), w, z0, z1: z1 + 3 * (k % 2) }))).flat();
  for (const [turn, w, o] of [[0, l, q], [180, l, q]]) m.turned(turn).paint("bare_concrete", PALE).wall(-w, w, 0, h, slots(-w, w, 4), { o, depth: 0.3, reveal: PALE, fill: dark });
  const front = m.turned(90);
  for (const [a, b] of [[-q, -2.6], [2.6, q]]) front.paint("bare_concrete", PALE).wall(a, b, 0, h, [{ s: a < 0 ? -4.6 : 4.4, w: 0.6, z0: 0.3, z1: 2.2 }, { s: a < 0 ? -7.6 : 7.6, w: 1.5, z0: 3.3, z1: h - 0.7 }], { o: l, depth: 0.3, reveal: PALE, fill: dark });
  front.wall(-2.6, 2.6, 0, h, [{ s: 0, w: 5, z0: 0, z1: h - 0.1 }], { o: l - 1.2, depth: 0.1, reveal: TIMBER, fill: (f, hole, head, o) => f.glazing(hole, head, o, { frame: TIMBER, bars: [3, 1], wide: 0.22, night: 0.5, border: 0.2 }) });
  for (const s of [-1, 1]) front.paint("bare_concrete", PALE).plate([[s * 2.6, l - 1.3, 0], [s * 2.6, l, 0], [s * 2.6, l, h], [s * 2.6, l - 1.3, h]], { out: [-s, 0, 0] });
  m.turned(-90).paint("bare_concrete", PALE).wall(-q, q, 0, h, [], { o: l });
  m.paint("concrete", "#77756d").plate([[-l, -q, h - 0.02], [l, -q, h - 0.02], [l, q, h - 0.02], [-l, q, h - 0.02]], { out: [0, 0, 1] });
  m.paint("plain", LEAD).block(-l + 2, l + 1.1, -4.6, 4.6, h + 0.55, h + 0.85, { caps: [true, true] });
  // the glass link to the old west front
  const gap = d.hall_from - west;
  for (const o of [-1, 1]) m.paint("glass", "#ffc98a", 0.3).plate([[-l - gap, o * (q - 4), 0], [-l, o * (q - 4), 0], [-l, o * (q - 4), 2.8], [-l - gap, o * (q - 4), 2.8]], { out: [0, o, 0] });
  m.paint("bare_concrete", PALE).block(-l - gap, -l, -q + 3.8, q - 3.8, 2.8, h - 0.6, { caps: [true, true] });
}
