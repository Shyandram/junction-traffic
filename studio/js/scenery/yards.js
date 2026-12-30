// Ground the map says nothing about: the plot round each home, grass or paving in the country's proportion, and the
// patches of weeds on brownfield. All assumed, and the same every time (from the element's id).
import { countryData } from "../countries/index.js";
import { SURFACE } from "../render/surface-textures.js";

const HOMES = new Set(["house", "detached", "semidetached_house", "terrace", "residential", "apartments", "bungalow", "yes"]);
const PLOT_M = 3.5;
const GRASS = ["#5c6b43", "#667246", "#536240"];
// Concrete, tile or asphalt, plot by plot.
const PAVING = [{ colour: "#9c988d" }, { colour: "#807d76" }, { colour: "#8d7c72", tile: true }, { colour: "#948b7d", tile: true }, { colour: "#55575a", asphalt: true }];

// A number from 0 to 1 out of a text (FNV-1a, then mixed).
function unit(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

// Convex hull, counter-clockwise, grown outwards by d.
export function plot(ring, d) {
  const points = [...ring].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = list => list.reduce((out, p) => { while (out.length > 1 && cross(out.at(-2), out.at(-1), p) <= 0) out.pop(); out.push(p); return out; }, []).slice(0, -1);
  const hull = [...half(points), ...half([...points].reverse())];
  return hull.flatMap((p, i) => {
    const before = hull.at(i - 1), after = hull[(i + 1) % hull.length];
    return [[before, p], [p, after]].map(([a, b]) => { const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [p[0] + (b[1] - a[1]) / length * d, p[1] - (b[0] - a[0]) / length * d]; });
  });
}

// street(x, y) is whether a road is a pavement's width away. Outside the US a plot that reaches one is paved: the ground
// between wall and kerb is not a lawn there (assumed).
export function homeYards(scenery, country, street = () => false) {
  const { grassShare: grassy, grassBesideStreet } = countryData(country);
  const commerce = (scenery.areas ?? []).filter(area => area.kind === "commercial" || area.kind === "industrial").map(area => area.polygon);
  const within = ([x, y], ring) => ring.reduce((w, [xi, yi], i) => { const [xj, yj] = ring.at(i - 1); return (yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi ? !w : w; }, false);
  return (scenery.buildings ?? []).filter(b => HOMES.has(b.kind) && !b.shop && b.footprint.length > 2 && !commerce.some(ring => within(b.footprint[0], ring))).map(b => {
    const polygon = plot(b.footprint, PLOT_M);
    const grass = unit(`${b.id}:ground`) < grassy && (grassBesideStreet || !polygon.some(([x, y]) => street(x, y))), pick = list => list[Math.floor(unit(`${b.id}:shade`) * list.length)];
    return grass ? { polygon, surface: SURFACE.grass, colour: pick(GRASS) } : { polygon, surface: SURFACE.toned, ...pick(PAVING) };
  });
}

// Small ragged tufts about one to a 25 m2, each inside the area.
export function weeds({ id, polygon }) {
  const xs = polygon.map(p => p[0]), ys = polygon.map(p => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys), step = 5, out = [];
  const within = ([x, y]) => polygon.reduce((w, [xi, yi], i) => { const [xj, yj] = polygon.at(i - 1); return (yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi ? !w : w; }, false);
  for (let i = 0; x0 + i * step < Math.max(...xs); i++) for (let j = 0; y0 + j * step < Math.max(...ys); j++) {
    const key = `${id}:${i}:${j}`, cx = x0 + (i + unit(`${key}:x`)) * step, cy = y0 + (j + unit(`${key}:y`)) * step;
    const size = 0.3 + 1.3 * unit(`${key}:size`);
    const patch = Array.from({ length: 9 }, (_, k) => { const r = size * (0.4 + 0.8 * unit(`${key}:${k}`)); return [cx + r * Math.cos(k * Math.PI / 4.5), cy + r * Math.sin(k * Math.PI / 4.5)]; });
    if (patch.every(within)) out.push(patch);
  }
  return out;
}
