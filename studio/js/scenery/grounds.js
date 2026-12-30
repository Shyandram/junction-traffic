// The grounds the map outlines (school, temple, works, shops, station, car park): which they are, and the edge at their
// boundary. The boundary is mapped; that it has an edge, and which, is assumed.
export const GROUND_AMENITY = { school: "school", university: "school", college: "school", kindergarten: "school",
  hospital: "civic", clinic: "civic", fire_station: "civic", police: "civic", townhall: "civic", library: "civic", community_centre: "civic",
  place_of_worship: "religious", marketplace: "market", bus_station: "station" };
const EDGE = { school: "fence", civic: "fence", industrial: "fence", religious: "wall",
  commercial: "edging", market: "edging", station: "edging", parking: "edging" };
const STEP_M = 1, GATE_M = 1.5, MIN_M = 2;

const toSegment = ([x, y], [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
};
const inside = ([x, y], ring) => ring.reduce((w, [xi, yi], i) => { const [xj, yj] = ring.at(i - 1); return (yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi ? !w : w; }, false);

// A lookup of things by the 20 m cells their bounds (grown by pad) cover.
function grid(things, points, pad) {
  const cells = new Map(), cell = v => Math.floor(v / 20);
  for (const thing of things) {
    const xs = points(thing).map(p => p[0]), ys = points(thing).map(p => p[1]);
    for (let i = cell(Math.min(...xs) - pad); i <= cell(Math.max(...xs) + pad); i++)
      for (let j = cell(Math.min(...ys) - pad); j <= cell(Math.max(...ys) + pad); j++) (cells.get(`${i},${j}`) ?? cells.set(`${i},${j}`, []).get(`${i},${j}`)).push(thing);
  }
  return ([x, y]) => cells.get(`${cell(x)},${cell(y)}`) ?? [];
}

// ways: every mapped highway line (the edge is open where one crosses, as at a gate); barriers: what the map already has.
export function groundEdges(areas, { buildings = [], ways = [], barriers = [] }) {
  const segments = lines => lines.flatMap(line => line.slice(1).map((b, i) => [line[i], b]));
  const near = grid(segments([...ways, ...barriers]), s => s, GATE_M), built = grid(buildings, b => b.footprint, 0.3), laid = new Set();
  const open = p => near(p).some(([a, b]) => toSegment(p, a, b) < GATE_M)
    || built(p).some(b => inside(p, b.footprint) || b.footprint.some((a, i) => toSegment(p, a, b.footprint[(i + 1) % b.footprint.length]) < 0.3));
  const out = [];
  for (const area of areas) {
    const kind = EDGE[area.kind];
    if (!kind) continue;
    let run = [], length = 0, n = 0;
    const end = () => { if (length >= MIN_M) out.push({ id: `${area.id}-edge-${n++}`, line: run, kind }); run = []; length = 0; };
    area.polygon.forEach((a, i) => {
      const b = area.polygon[(i + 1) % area.polygon.length], span = Math.hypot(b[0] - a[0], b[1] - a[1]), pieces = Math.max(1, Math.ceil(span / STEP_M));
      for (let k = 0; k < pieces; k++) {
        const at = t => [a[0] + (b[0] - a[0]) * t / pieces, a[1] + (b[1] - a[1]) * t / pieces];
        const from = at(k), to = at(k + 1), mid = at(k + 0.5), cell = `${Math.round(mid[0])},${Math.round(mid[1])}`;
        // Two grounds side by side share one edge.
        if (laid.has(cell) || open(mid)) { end(); continue; }
        laid.add(cell);
        if (!run.length) run.push(from);
        else if (k && run.length > 1) run.pop(); // one straight piece per side of the boundary
        run.push(to);
        length += span / pieces;
      }
    });
    end();
  }
  return out;
}
