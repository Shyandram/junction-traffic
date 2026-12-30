// Trees the map does not record, found in a canopy height map estimated from satellite imagery (the place's trees.json and
// its trees.record.json). Derived, not surveyed: position to a metre or two, species unknown. `fill`: plants spread where the map
// shows growth and no single top (their places are assumed).

export const readCanopy = (json, project) => ({ credit: json.credit, date: json.imagery_date ?? [], ...(json.cover && { cover: json.cover }),
  ...(json.fill && { filled: json.fill.length }),
  trees: [...json.trees, ...json.fill ?? []].map(([lat, lon, height, crown]) => ({ position: project(lat, lon), height, crown, seed: hash(`${lat},${lon}`) })) });

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

const STEP_M = 0.5, BUILDING_MOVE_M = 2; // a top further into a roof than this is not a street tree's (assumed)

// blocked(tree, [x, y]) -> why a trunk cannot stand there, or null. A crown top is not a trunk: a blocked one goes to the
// nearest free spot within its crown radius (where a pavement or verge is that near), else it is left out.
export function placeCanopy(trees, { mapped = [], blocked }) {
  const placed = [], counts = { found: trees.length, mapped: 0, moved: 0, movedFor: {}, dropped: {} };
  for (const tree of trees) {
    const [x, y] = tree.position;
    if (mapped.some(([mx, my]) => Math.hypot(mx - x, my - y) < Math.max(tree.crown, 2))) { counts.mapped++; continue; }
    const why = blocked(tree, tree.position);
    let at = why ? null : tree.position;
    const reach = why === "building" ? Math.min(tree.crown, BUILDING_MOVE_M) : tree.crown;
    for (let d = STEP_M; !at && d <= reach; d += STEP_M) {
      for (let k = 0; k < 16 && !at; k++) {
        const p = [x + d * Math.cos(k * Math.PI / 8), y + d * Math.sin(k * Math.PI / 8)];
        if (!blocked(tree, p)) at = p;
      }
    }
    if (!at) { counts.dropped[why] = (counts.dropped[why] ?? 0) + 1; continue; }
    if (why) { counts.moved++; counts.movedFor[why] = (counts.movedFor[why] ?? 0) + 1; }
    placed.push({ ...tree, position: at });
  }
  return { placed, counts };
}

// Where drivers look at each vehicle signal head from: points along the lanes that come towards its face, 8 to 50 m back
// (assumed, as is the 1.2 m eye height). heads: [{ position: [x, y, z], yaw }], yaw the heading of the traffic reading it.
export function sightlines(heads, lanes, eyeM = 1.2) {
  const lines = [];
  for (const { position: [hx, hy, hz], yaw } of heads) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (const lane of lanes) {
      const line = lane.centerline_m ?? [];
      let next = 0;
      for (let i = 1; i < line.length; i++) {
        const [ax, ay, az = 0] = line[i - 1], [bx, by, bz = 0] = line[i], length = Math.hypot(bx - ax, by - ay);
        if (!length || ((bx - ax) * c + (by - ay) * s) / length < 0.9) { next = 0; continue; }
        for (; next <= length; next += 6) {
          const t = next / length, x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
          const back = (hx - x) * c + (hy - y) * s, side = Math.abs((hx - x) * s - (hy - y) * c);
          if (back >= 8 && back <= 50 && side <= 12) lines.push([[x, y, az + (bz - az) * t + eyeM], [hx, hy, hz]]);
        }
        next -= length;
      }
    }
  }
  return lines;
}

// Whether a crown (a cylinder of radius r from height foot to top, standing at x, y) cuts any of the sightlines.
export function hides(lines, { x, y, r, foot, top }) {
  return lines.some(([[ax, ay, az], [bx, by, bz]]) => {
    const dx = bx - ax, dy = by - ay, fx = ax - x, fy = ay - y;
    const A = dx * dx + dy * dy, B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - r * r, disc = B * B - 4 * A * C;
    if (!A || disc <= 0) return false;
    const root = Math.sqrt(disc), t0 = Math.max(0, (-B - root) / (2 * A)), t1 = Math.min(1, (-B + root) / (2 * A));
    if (t0 >= t1) return false;
    const z0 = az + (bz - az) * t0, z1 = az + (bz - az) * t1;
    return Math.max(z0, z1) >= foot && Math.min(z0, z1) <= top;
  });
}
