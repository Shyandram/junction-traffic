// What stands at the foot of a mapped building's walls, and how its ground floor is set out. The map says nothing of it: all of
// this is INFERRED from the building's kind, the country, its storeys and the street it faces, and can be switched off.
// Taiwan here; Britain and America are in render/building-abroad.js.
//
// The arcade (騎樓) follows 建築技術規則建築設計施工編 art. 57 (text read 2026-12-24,
// https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=D0070115): at least 3.5 m from the road line to the ground floor's wall,
// floor level with the footway, at least 3 m clear, column faces at least 0.15 m back from the road line and at least 2.5 m
// clear beside them. The article holds for streets the city designates; which streets those are is inferred here, and the
// building's mapped outline is taken as the road line (assumed). Nothing is added outside the outline.
//
// Storey heights and plot width: a Taiwanese street front building with an arcade, typically 4 m on the ground floor, 3 m
// above, 4.5 by 10 m in plan (World Housing Encyclopedia report 62, https://wheki-dev.globalquakemodel.org/reports/report_62);
// which side of the plan faces the street it does not say, so 4.5 m of frontage is assumed.
import { SLOT_M as PLOT_M } from "./shop-signs.js"; // one shop, one plot: the same 4.5 m of frontage

export const ARCADE = { depth: 3.5, setback: 0.15, column: 0.5, clear: 3, beam: 0.55, minRun: 4 };
const GROUND_M = 4, STOREY_M = 3, PARAPET_M = 0.9;

export const taiwanHeight = storeys => GROUND_M + STOREY_M * (Math.max(1, Math.round(storeys)) - 1) + PARAPET_M;

const STREETS = new Set(["trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "pedestrian"]);
const MAIN = new Set(["trunk", "primary", "secondary", "tertiary", "pedestrian"]);
const SHOPS = new Set(["retail", "commercial", "supermarket", "hotel", "office"]);
const NO_FRONT = new Set(["school", "university", "kindergarten", "church", "temple", "cathedral", "shrine", "hospital", "garage", "garages",
  "shed", "roof", "greenhouse", "carport", "hut", "service", "construction", "industrial", "warehouse", "factory", "hangar", "manufacture",
  "government", "public", "train_station", "transportation", "parking"]);

const inside = ([x, y], ring) => {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) within = !within;
  }
  return within;
};
// Items by the cells their box covers.
function grid(size) {
  const cells = new Map(), cell = v => Math.floor(v / size);
  const span = (points, reach, visit) => {
    const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    for (let x = cell(Math.min(...xs) - reach); x <= cell(Math.max(...xs) + reach); x++)
      for (let y = cell(Math.min(...ys) - reach); y <= cell(Math.max(...ys) + reach); y++) visit(`${x},${y}`);
  };
  return {
    add(points, item) { span(points, 0, key => cells.get(key)?.push(item) ?? cells.set(key, [item])); },
    near(points, reach = 0) { const found = new Set(); span(points, reach, key => cells.get(key)?.forEach(item => found.add(item))); return found; },
  };
}

// (x, y) -> whether a building stands there; asked for every part, so by cells.
export function footprintIndex(footprints) {
  const walls = grid(20);
  for (const ring of footprints) walls.add(ring, ring);
  return (x, y) => [...walls.near([[x, y]])].some(ring => inside([x, y], ring));
}

// streets: the map's ({ line, tags }); footprints: all buildings' rings. Returns (a, b, own) -> the street the wall a-b of a
// counter-clockwise ring looks on to, { kind, name, distance }, or null.
export function streetFinder(streets = [], footprints = []) {
  const roads = grid(30), walls = grid(20);
  for (const { line, tags = {} } of streets) {
    const kind = tags.highway?.replace(/_link$/, "");
    if (!STREETS.has(kind) || tags.tunnel && tags.tunnel !== "no" || tags.bridge && tags.bridge !== "no") continue;
    for (let i = 1; i < line.length; i++) roads.add([line[i - 1], line[i]], { a: line[i - 1], b: line[i], kind, name: tags.name });
  }
  for (const ring of footprints) walls.add(ring, ring);
  return (a, b, own) => {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 0.5) return null;
    const along = [(b[0] - a[0]) / length, (b[1] - a[1]) / length], out = [along[1], -along[0]];
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    let best = null;
    for (const road of roads.near([mid], 25)) {
      const dx = road.b[0] - road.a[0], dy = road.b[1] - road.a[1], l = Math.hypot(dx, dy) || 1;
      if (Math.abs(along[0] * dx + along[1] * dy) / l < 0.7) continue;
      const t = Math.max(0, Math.min(1, ((mid[0] - road.a[0]) * dx + (mid[1] - road.a[1]) * dy) / (l * l)));
      const q = [road.a[0] + dx * t, road.a[1] + dy * t], distance = Math.hypot(q[0] - mid[0], q[1] - mid[1]);
      if (distance > 25 || (q[0] - mid[0]) * out[0] + (q[1] - mid[1]) * out[1] < 0.6 * distance) continue;
      const main = MAIN.has(road.kind);
      if (!best || main && !best.main || main === best.main && distance < best.distance) best = { kind: road.kind, name: road.name, main, distance };
    }
    if (!best) return null;
    for (let d = 0.8; d < best.distance - 4; d += 1.5) {
      const p = [mid[0] + out[0] * d, mid[1] + out[1] * d];
      for (const ring of walls.near([p])) if (ring !== own && inside(p, ring)) return null;
    }
    return best;
  };
}

const crosses = (a, b, c, d) => {
  const side = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
};

// The ring with the edges marked in `set` moved `depth` metres inward, or null where that does not leave a simple outline
// (too shallow a plot, a sharp bend, a courtyard slit).
export function recess(ring, set, depth) {
  const n = ring.length;
  if (new Set(ring.map(p => `${p[0].toFixed(2)},${p[1].toFixed(2)}`)).size < n) return null;
  const line = i => {
    const a = ring[i], b = ring[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const u = [(b[0] - a[0]) / l, (b[1] - a[1]) / l], d = set[i] ? depth : 0;
    return { p: [a[0] - u[1] * d, a[1] + u[0] * d], u, d };
  };
  const inner = [];
  for (let i = 0; i < n; i++) {
    const before = line((i + n - 1) % n), after = line(i), turn = before.u[0] * after.u[1] - before.u[1] * after.u[0];
    let point;
    if (!before.d && !after.d) point = ring[i];
    else if (Math.abs(turn) < 0.05) {
      if (before.d !== after.d) return null;
      point = [ring[i][0] - after.u[1] * after.d, ring[i][1] + after.u[0] * after.d];
    } else {
      const k = ((after.p[0] - before.p[0]) * after.u[1] - (after.p[1] - before.p[1]) * after.u[0]) / turn;
      point = [before.p[0] + before.u[0] * k, before.p[1] + before.u[1] * k];
    }
    if (Math.hypot(point[0] - ring[i][0], point[1] - ring[i][1]) > 2.5 * depth) return null;
    inner.push(point);
  }
  for (let i = 0; i < n; i++) {
    const a = inner[i], b = inner[(i + 1) % n], p = ring[i], q = ring[(i + 1) % n];
    // An edge must keep its direction: one that turned over was shorter than the recess.
    if ((b[0] - a[0]) * (q[0] - p[0]) + (b[1] - a[1]) * (q[1] - p[1]) <= 0) return null;
    for (let j = i + 2; j < n; j++) if ((j + 1) % n !== i && crosses(a, b, inner[j], inner[(j + 1) % n])) return null;
  }
  const area = inner.reduce((sum, p, i) => { const q = inner[(i + 1) % n]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
  return area >= 12 ? inner : null;
}

// ring: counter-clockwise; runs: wallRuns(ring). Returns { edges: per edge "shops" | "homes" | null, arcade: null or
// { depth, clear, inner: the recessed ring, edges: per edge whether it is set back, columns: [{ x, y, u }] } }.
// commercial: the building stands in mapped commercial land. blocked(x, y): no column may stand there.
export function groundPlan(ring, runs, building, { storeys, floorH, street, commercial = false, minHeight = 0, passage = false, blocked = () => false }) {
  const none = { edges: ring.map(() => null), arcade: null };
  const kind = building.kind ?? "yes";
  if (NO_FRONT.has(kind) || minHeight > 0) return none;
  const found = ring.map((a, i) => street(a, ring[(i + 1) % ring.length], ring));
  const trading = Boolean(building.shop) || SHOPS.has(kind) || commercial;
  const edges = found.map(s => !s ? null : trading || s.main ? "shops" : "homes");
  if (passage || storeys < 2 || storeys > 12 || floorH < ARCADE.clear + 0.05) return { edges, arcade: null };
  const set = edges.map((use, i) => use === "shops" && runs[i].total >= ARCADE.minRun);
  if (!set.some(Boolean)) return { edges, arcade: null };
  const inner = recess(ring, set, ARCADE.depth);
  if (!inner) return { edges, arcade: null };
  const columns = [], placed = new Set(), half = ARCADE.column / 2, inset = ARCADE.setback + half;
  for (let i = 0; i < ring.length; i++) {
    if (!set[i]) continue;
    const a = ring[i], b = ring[(i + 1) % ring.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const u = [(b[0] - a[0]) / length, (b[1] - a[1]) / length], { from, total } = runs[i];
    const plots = Math.max(1, Math.round(total / PLOT_M));
    for (let k = 0; k <= plots; k++) {
      const s = Math.max(half, Math.min(total - half, total * k / plots)) - from;
      if (s < -1e-6 || s > length + 1e-6) continue;
      const x = a[0] + u[0] * s - u[1] * inset, y = a[1] + u[1] * s + u[0] * inset, key = `${Math.round(x)},${Math.round(y)}`;
      if (placed.has(key) || blocked(x, y) || !inside([x, y], ring)) continue;
      placed.add(key);
      columns.push({ x, y, u, edge: i, s });
    }
  }
  return { edges, arcade: { depth: ARCADE.depth, clear: Math.max(ARCADE.clear, floorH - ARCADE.beam), inner, edges: set, columns } };
}
