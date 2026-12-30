// The Clock Tower of St Albans (1405): flint with dressed stone corners, four stages each a little narrower, a clock on the front,
// louvred openings at the top and a battlemented parapet. d: the numbers of landmarks.json.
import { arch, mix } from "./shape.js";

const FLINT = "#8f897d", DRESS = "#a8977a", DARK = "#6f6555", LEAD = "#2c2f33";

export function clockTower(m, d, { long, deep }) {
  const top = d.parapet_height, heights = [0, d.stage_1, d.stage_2, d.stage_3, d.stage_4], inset = k => d.stage_inset * k;
  const sides = [[0, long, deep], [90, deep, long], [180, long, deep], [-90, deep, long]];
  sides.forEach(([turn, l, out], side) => {
    const face = m.turned(turn), l1 = l - inset(1), o = k => out - inset(k);
    const at = 0.02 * l; // the openings stand a little off the middle
    const light = (s, w, z0, z1) => ({ s, w, z0, z1, rise: w * 0.72 });
    const holes = [
      [{ s: at, w: 1.75, z0: 0.35, z1: 2.55, rise: 0.75 }],
      [light(at - 0.1, 0.62, heights[1] + 0.35, heights[1] + 2.05)],
      [], [],
    ];
    const upper = light(at, 0.6, heights[2] - 1.75, heights[2] - 0.35);
    const dark = (shape, hole, head, z) => shape.glazing(hole, head, z, { frame: LEAD, bars: [2, 4], wide: 0.03, night: side === 0 && hole.w > 1 ? 0.12 : 0, border: 0.03 });
    for (let k = 0; k < 4; k++) {
      const w = l - inset(k), [z0, z1] = [heights[k], heights[k + 1]];
      face.paint("stone", FLINT);
      if (k === 1) { // two windows one over the other: the stage in two halves
        const half = heights[2] - 2.2;
        face.wall(-w, w, z0, half, holes[1], { o: o(1), depth: 0.4, reveal: DRESS, fill: dark });
        face.wall(-w, w, half, z1, [upper], { o: o(1), depth: 0.4, reveal: DRESS, fill: dark });
      } else if (k === 3) belfry(face, w, o(3), z0, z1, at);
      else face.wall(-w, w, z0, z1, holes[k], { o: o(k), depth: 0.4, reveal: DRESS, fill: dark });
      // the set-off between the stages, with its string course
      face.paint("bare_concrete", DARK).skin([[-w - 0.07, o(k) - 0.3, z1 - 0.13], [w + 0.07, o(k) - 0.3, z1 - 0.13], [w + 0.07, o(k) + 0.07, z1 - 0.13], [-w - 0.07, o(k) + 0.07, z1 - 0.13]],
        [[-w, o(k) - 0.3, z1 + 0.06], [w, o(k) - 0.3, z1 + 0.06], [w, o(k), z1 + 0.06], [-w, o(k), z1 + 0.06]], { caps: [true, true] });
      // long and short stones up both corners
      face.paint("bare_concrete", DRESS);
      for (let z = z0 + 0.05, n = k; z + 0.36 < z1 - 0.12; z += 0.38, n++) for (const s of [-1, 1]) {
        const wide = (n + (s > 0 ? side + 1 : side)) % 2 ? 0.52 : 0.3;
        face.plate([[s * (w + 0.02), o(k) + 0.025, z], [s * (w - wide), o(k) + 0.025, z], [s * (w - wide), o(k) + 0.025, z + 0.35], [s * (w + 0.02), o(k) + 0.025, z + 0.35]], { out: [0, 1, 0] });
      }
    }
    face.paint("bare_concrete", DRESS).moulding(holes[0][0], out, { wide: 0.3, out: 0.05, foot: 0.35 });
    for (const [hole, frame] of [[holes[1][0], 0.3], [upper, 0.22]]) { // a square stone surround with a hood
      const { s, w, z0, z1 } = hole, a = w / 2 + frame, head = arch(hole), q = o(1) + 0.03;
      face.paint("bare_concrete", DRESS);
      for (const k of [-1, 1]) face.plate([[s + k * w / 2, q, z0 - 0.1], [s + k * a, q, z0 - 0.1], [s + k * a, q, z1 + 0.2], [s + k * w / 2, q, z1 + 0.2]], { out: [0, 1, 0] });
      for (let i = 1; i < head.length; i++) face.plate([[head[i - 1][0], q, head[i - 1][1]], [head[i][0], q, head[i][1]], [head[i][0], q, z1 + 0.2], [head[i - 1][0], q, z1 + 0.2]], { out: [0, 1, 0] });
      face.paint("bare_concrete", DARK).block(s - a - 0.08, s + a + 0.08, o(1), o(1) + 0.12, z1 + 0.2, z1 + 0.32, { caps: [true, true] });
    }
    if (side === 0) {
      face.dial(at, mix(heights[2], heights[3], 0.52), d.dial_diameter / 2, o(2), { face: "#20262f", ink: "#b89a4c", rim: "#8b7d60", night: 0 });
      face.paint("plain", "#d9d6cb").block(at - 0.55, at + 0.45, o(0), o(0) + 0.04, 3.3, 3.85);
    }
    if (side === 1) face.paint("plain", LEAD).block(l1 - 1.05, l1 - 0.93, o(0) - 0.5, o(0) + 0.1, 0.2, d.stage_4 - 0.2); // a rainwater pipe
    // the parapet: a band, then battlements
    const w = l - inset(4) + 0.12, q = out - inset(4) + 0.12, bay = 2 * w / 7;
    face.paint("bare_concrete", DARK).block(-w, w, q - 0.4, q, d.stage_4, top - 0.62, { caps: [true, true] });
    for (let k = 0; k < 7; k += 2) face.block(-w + bay * k, -w + bay * (k + 1), q - 0.4, q, top - 0.62, top);
  });
  const a = long - inset(4), b = deep - inset(4);
  m.paint("concrete", "#77746d").plate([[-a, -b, top - 1], [a, -b, top - 1], [a, b, top - 1], [-a, b, top - 1]], { out: [0, 0, 1] });
  m.paint("plain", "#c9c7bf").turn([0, 0], [[0.55, top - 1], [0.55, top + 0.35], [0.68, top + 0.42], [0.3, top + 0.8], [0.06, top + 1]], 8, { smooth: false });
  m.paint("plain", LEAD).turn([0, 0], [[0.03, top + 0.95], [0.02, d.vane_height]], 6);
  m.bar([[-0.35, 0, d.vane_height - 0.25], [0.35, 0, d.vane_height - 0.25]], 0.025, 0.16);
}

// Two pointed lights with louvres in one square stone frame.
function belfry(face, w, o, z0, z1, at) {
  const lights = [-0.42, 0.42].map(k => ({ s: at + k, w: 0.62, z0: z0 + 0.45, z1: z1 - 0.65, rise: 0.45 }));
  face.wall(-w, w, z0, z1, lights, { o, depth: 0.35, reveal: DRESS, fill: (shape, hole, head, q) => {
    shape.paint("plain", "#23211e").plate([[hole.s - 0.31, q, hole.z0], [hole.s + 0.31, q, hole.z0], [hole.s + 0.31, q, hole.z1], [hole.s - 0.31, q, hole.z1]], { out: [0, 1, 0] });
    shape.paint("plain", "#6b665c");
    for (let z = hole.z0 + 0.05; z < head[0][1] + 0.2; z += 0.24) shape.plate([[hole.s - 0.31, q + 0.02, z + 0.16], [hole.s + 0.31, q + 0.02, z + 0.16], [hole.s + 0.31, q + 0.16, z], [hole.s - 0.31, q + 0.16, z]], { out: [0, 1, 0.6] });
  } });
  face.paint("bare_concrete", DRESS);
  const a = 1.05, q = o + 0.04, low = z0 + 0.35, high = z1 - 0.45;
  for (const k of [-1, 1]) face.block(at + k * 0.9 - 0.17, at + k * 0.9 + 0.17, o, q, low, high);
  face.block(at - 0.1, at + 0.1, o, q, low, high); face.block(at - a, at + a, o, q, high - 0.2, high);
  face.paint("bare_concrete", DARK).block(at - a - 0.08, at + a + 0.08, o, o + 0.12, high, high + 0.12, { caps: [true, true] });
}
