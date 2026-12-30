// The ridges and gables of a swept roof (shape.js sweptRoof), as Taiwanese gates and temples and Japanese halls have them.
import { mix } from "./shape.js";

// The gables' walls, under the tiles of a hip-and-gable or gabled roof.
export function gableWalls(shape, roof, { material = "plaster", colour, lit = 0, set = 0.05, steps = 6 }) {
  const { deep, gable, end, at } = roof, low = at + roof.up(gable) - 0.05;
  shape.paint(material, colour, lit);
  for (const side of [1, -1]) for (const half of [1, -1]) for (let i = 0; i < steps; i++) {
    const [a, b] = [mix(gable, deep, i / steps), mix(gable, deep, (i + 1) / steps)], s = side * (end - set);
    shape.plate([[s, half * (deep - a), low], [s, half * (deep - b), low], [s, half * (deep - b), at + roof.up(b) - 0.04], [s, half * (deep - a), at + roof.up(a) - 0.04]], { out: [side, 0, 0] });
  }
}

// The ridges down the gables' edges and out along the hips. flick: how far their feet curl up.
export function slopeRidges(shape, roof, { material = "plain", colour, cap = null, wide = 0.2, tall = 0.22, flick = 0, verge = 0, inner = roof.deep, steps = 6, lit = 0 }) {
  const { long, deep, end } = roof, gable = Math.min(roof.gable, inner);
  for (const s of [1, -1]) for (const o of [1, -1]) {
    const lines = [];
    if (deep > roof.gable && inner > gable) lines.push(Array.from({ length: steps + 1 }, (_, i) => { const p = roof.slope(end + verge - wide / 2, mix(deep, roof.gable, i / steps)); return [p[0] * s, p[1] * o, p[2]]; }));
    if (gable) lines.push(Array.from({ length: steps + 2 }, (_, i) => {
      const x = i <= steps ? mix(gable, 0, i / steps) : -flick * 0.9, z = i <= steps ? roof.slope(long - x, x)[2] : roof.slope(long, 0)[2] + flick;
      return [(long - x) * s, (deep - x) * o, z];
    }));
    for (const line of lines) {
      const thin = t => Math.min(1, 0.35 + (1 - t) * 3); // to a point at the foot
      shape.paint(material, colour, lit).bar(line, t => wide * thin(t), t => tall * thin(t));
      if (cap) shape.paint("plain", cap, lit).bar(line.map((p, i) => [p[0], p[1], p[2] + tall * thin(i / (line.length - 1))]), t => wide * 1.35 * thin(t), 0.06);
    }
  }
}

// A main ridge from -half to half, hollow in the middle, its ends drawn up and out into two points (a swallowtail) by `horn`.
export function swallowRidge(shape, { half, z, sag, tall, wide = 0.34, horn = 0.9, body, band = null, cap, s = 0, lit = 0 }) {
  const steps = 14, line = Array.from({ length: steps + 1 }, (_, i) => { const t = 2 * i / steps - 1; return [s + t * half, 0, z + sag * t * t]; });
  shape.paint("plain", body, lit).bar(line.map(p => [p[0], p[1], z]), wide, t => tall + sag * (2 * t - 1) ** 2); // its foot level on the tiles
  if (band) for (const o of [1, -1]) {
    shape.paint("plain", band, lit);
    for (let i = 1; i < line.length; i++) shape.plate([[line[i - 1][0], o * (wide / 2 + 0.02), line[i - 1][2] + tall * 0.25], [line[i][0], o * (wide / 2 + 0.02), line[i][2] + tall * 0.25], [line[i][0], o * (wide / 2 + 0.02), line[i][2] + tall * 0.75], [line[i - 1][0], o * (wide / 2 + 0.02), line[i - 1][2] + tall * 0.75]], { out: [0, o, 0] });
  }
  shape.paint("plain", cap, lit).bar(line.map(p => [p[0], p[1], p[2] + tall]), wide * 1.4, 0.08);
  for (const side of [1, -1]) for (const o of [1, -1]) {
    const [, , from] = line.at(-1), curl = Array.from({ length: 6 }, (_, i) => { const t = i / 5; return [s + side * (half - 0.25 + horn * 0.95 * t), o * wide * 0.28 * (1 + t * 0.7), from + horn * t ** 1.8]; });
    shape.paint("plain", body, lit).bar(curl, t => wide * 0.45 * (1 - 0.75 * t), t => tall * (1 - 0.9 * t));
    shape.paint("plain", cap, lit).bar(curl.map((p, i) => [p[0], p[1], p[2] + tall * (1 - 0.9 * i / 5)]), t => wide * 0.6 * (1 - 0.75 * t), 0.06);
  }
}
