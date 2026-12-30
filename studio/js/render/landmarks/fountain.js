// The Victoria Fountain on The Plain, Oxford (1899): a basin under an eight-sided roof of stone slates on eight stone columns, with a
// clock turret on top. d: the numbers of landmarks.json; its size does not come from the mapped outline, which is too small for it.
const STONE = "#9d927c", PALE = "#aaa494", SLATE = "#5b5548", DARK = "#33363a", WHITE = "#d8d6cd", LEAD = "#75705a";

export function fountain(frame, d) {
  const m = frame.turned(0, d.moved_along, d.moved_out);
  const r = d.column_ring_diameter / 2, eaves = d.eaves_height, roof = d.roof_top_height, turn = Math.PI / 8, step = d.step_height, cs = 1 / Math.cos(turn);
  const eight = { smooth: false, phase: turn };
  m.paint("bare_concrete", PALE).turn([0, 0], [[(r + 0.32) * cs, 0], [(r + 0.32) * cs, step / 2]], 8, eight);
  m.turn([0, 0], [[(r + 0.14) * cs, step / 2], [(r + 0.14) * cs, step]], 8, eight);
  for (let k = 0; k < 8; k++) {
    const a = turn + k * Math.PI / 4, at = [Math.cos(a) * (r - 0.18), Math.sin(a) * (r - 0.18)], top = eaves + 0.1;
    m.paint("concrete", STONE).turn(at, [[0.27, step], [0.27, step + 0.32], [0.21, step + 0.36], [0.24, step + 0.45], [0.185, step + 0.52], [0.18, step + 1.1], [0.15, top - 0.2], [0.19, top - 0.17], [0.19, top - 0.1], [0.23, top - 0.08], [0.23, top]], 12);
  }
  // the basins round a pedestal that goes up to the roof
  m.paint("concrete", PALE).turn([0, 0], [[0.55, step], [0.5, step + 0.35], [0.36, step + 0.45], [0.4, step + 0.62], [0.82, step + 0.82], [0.88, step + 0.98], [0.78, step + 1], [0.7, step + 0.9], [0.4, step + 0.9], [0.42, step + 1.3], [0.33, step + 1.75], [0.24, step + 1.95], [0.3, step + 2.05], [0.3, eaves + 0.4]], 16);
  // the roof: a bell, course by course, each a little proud of the next; dark boards beneath
  const R = d.roof_diameter / 2, bell = t => R + (0.62 - R) * (1 - (1 - t) ** 1.75), courses = 15;
  m.paint("plain", "#3a342b", 0.05).turn([0, 0], [[(r - 0.3) * cs, eaves + 0.32], [R * cs * 0.99, eaves - 0.02]], 8, { ...eight, caps: false });
  for (let k = 0; k < courses; k++) {
    const [a, b] = [k / courses, (k + 1) / courses], z = t => eaves + (roof - eaves) * t, shade = 1 - 0.09 * ((k * 7) % 4) / 3;
    m.paint("roof", SLATE);
    m.rgb = m.rgb.map(v => v * shade);
    m.turn([0, 0], [[(bell(a) + 0.02) * cs, z(a) - 0.05], [(bell(a) + 0.02) * cs, z(a)], [bell(b) * cs, z(b)]], 8, { ...eight, caps: false });
  }
  // the turret: dark collar, white box with the corners cut off and a clock on each side, moulded cap, weathervane
  const w = d.turret_width / 2, cut = 0.24, ring = (h, c, z) => [[-h + c, h, z], [h - c, h, z], [h, h - c, z], [h, -h + c, z], [h - c, -h, z], [-h + c, -h, z], [-h, -h + c, z], [-h, h - c, z]];
  const foot = roof - 0.06, body = foot + 0.42, head = d.turret_top_height, stage = (a, b, z0, z1, caps) => m.skin(ring(a, cut * a / w, z0), ring(b, cut * b / w, z1), { caps: caps ?? [true, true] });
  m.paint("plain", DARK); stage(w + 0.05, w - 0.04, foot, foot + 0.24);
  m.paint("plain", WHITE); stage(w + 0.1, w + 0.02, foot + 0.24, body); stage(w - 0.04, w - 0.04, body, head - 0.16);
  stage(w + 0.05, w + 0.1, head - 0.16, head - 0.1); stage(w + 0.13, w + 0.13, head - 0.1, head);
  for (let k = 0; k < 4; k++) m.turned(90 * k).dial(0, (body + head - 0.16) / 2, Math.min(0.36, w * 0.56), w - 0.04, { rim: "#40403c", face: "#e8e6dc", night: 0.6 });
  m.paint("plain", LEAD).turn([0, 0], [[w * 1.12, head], [w * 1.02, head + 0.12], [w * 0.92, head + 0.3], [w * 0.6, head + 0.48], [w * 0.26, head + 0.58], [0.08, head + 0.66]], 12, { caps: false });
  const top = head + 0.66, vane = d.vane_height;
  m.paint("plain", DARK).turn([0, 0], [[0.11, top], [0.12, top + 0.08], [0.03, top + 0.18], [0.02, vane]], 6);
  for (const [a, b] of [[1, 0], [0, 1]]) m.bar([[-0.3 * a, -0.3 * b, top + (vane - top) * 0.5], [0.3 * a, 0.3 * b, top + (vane - top) * 0.5]], 0.025, 0.025);
  m.bar([[-0.34, 0.1, vane - 0.12], [0.3, -0.1, vane - 0.12]], 0.02, 0.14);
}
