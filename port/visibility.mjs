// Which objects the driver of one car could see: straight lines from the eye to points of each object, blocked by other vehicles
// (upright boxes of their footprint and height) and buildings (their OpenStreetMap footprint as a prism). Plain geometry: no
// mirrors, no field of view, no glass, flat ground (ASSUMED: buildings and the eye stand on the road height at the car). An object
// is visible if any one of its sample points is. It marks and never removes: ground truth stays.
import { buildScenery } from "../studio/js/scenery/osm-scenery.js";

export const EYE_HEIGHT_M = 1.2; // ASSUMED: a car driver's eye
export const ASSUMED_HEIGHT_M = 1.5; // ASSUMED for a row without a height (the core gives a walker none)
export const EYE_AHEAD_M = 0; // ASSUMED: at the middle of the car

// The buildings of a surroundings snapshot in the map's metres, or null without one.
export function visibilityScene(surroundings, origin, country, footprints = null) {
  if (!surroundings) return { buildings: null };
  const scenery = buildScenery(JSON.parse(surroundings.toString("utf8")), origin,
    { country, footprints: footprints && JSON.parse(footprints.toString("utf8")) });
  return { buildings: scenery.buildings.map(({ footprint, height, min_height: low = 0 }) => ({
    ring: footprint, low, high: height,
    box: [Math.min(...footprint.map(p => p[0])), Math.min(...footprint.map(p => p[1])),
      Math.max(...footprint.map(p => p[0])), Math.max(...footprint.map(p => p[1]))],
  })) };
}

function corners(agent) {
  const [x, y] = agent.position_m, cos = Math.cos(agent.yaw_rad), sin = Math.sin(agent.yaw_rad);
  // ASSUMED for a row without a size (a person): half a metre square.
  const half = (agent.length_m ?? 0.5) / 2, side = (agent.width_m ?? 0.5) / 2;
  return [[half, side], [-half, side], [-half, -side], [half, -side]].map(([f, l]) => [x + f * cos - l * sin, y + f * sin + l * cos]);
}

// Does the sight line from a to b (3D) pass through the prism over `ring` between heights low and high?
export function blocks(a, b, ring, low, high) {
  const cuts = [];
  let inside = false;
  const [px, py] = a, dx = b[0] - a[0], dy = b[1] - a[1];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i];
    if ((ay > py) !== (by > py) && px < ax + (py - ay) / (by - ay) * (bx - ax)) inside = !inside;
    const sx = bx - ax, sy = by - ay, denominator = dx * sy - dy * sx;
    if (!denominator) continue;
    const t = ((ax - px) * sy - (ay - py) * sx) / denominator;
    const u = ((ax - px) * dy - (ay - py) * dx) / denominator;
    if (t > 0 && t < 1 && u >= 0 && u <= 1) cuts.push(t);
  }
  cuts.sort((x, y) => x - y);
  let from = inside ? 0 : null;
  const spans = [];
  for (const t of cuts) {
    if (from === null) from = t;
    else { spans.push([from, t]); from = null; }
  }
  if (from !== null) spans.push([from, 1]);
  return spans.some(([start, end]) => {
    const first = a[2] + (b[2] - a[2]) * start, last = a[2] + (b[2] - a[2]) * end;
    return Math.max(first, last) > low && Math.min(first, last) < high;
  });
}

// Sets `visible` (and `hidden_by`: an object id or "building") on every entry of `objects`; `agents` are all who can stand in the way.
export function markVisibility(scene, ego, agents, objects) {
  const ground = ego.position_m[2];
  const eye = [ego.position_m[0] + EYE_AHEAD_M * Math.cos(ego.yaw_rad), ego.position_m[1] + EYE_AHEAD_M * Math.sin(ego.yaw_rad),
    ground + EYE_HEIGHT_M];
  const bodies = agents.filter(agent => agent.id !== ego.id && agent.length_m > 0 && agent.width_m > 0)
    .map(agent => ({ id: agent.id, ring: corners(agent), low: agent.position_m[2] - ground, high: agent.position_m[2] - ground + (agent.height_m ?? ASSUMED_HEIGHT_M) }));
  const raised = ([x, y, z]) => [x, y, z - ground];
  const from = raised(eye);
  for (const object of objects) {
    const base = object.position_m[2] - ground, top = base + (object.height_m ?? ASSUMED_HEIGHT_M);
    const points = [[object.position_m[0], object.position_m[1]], ...corners(object)]
      .flatMap(([x, y]) => [[x, y, (base + top) / 2], [x, y, top]]);
    let hiddenBy = null;
    const seen = points.some(point => {
      const body = bodies.find(row => row.id !== object.id && blocks(from, point, row.ring, row.low, row.high));
      if (body) { hiddenBy = body.id; return false; }
      const building = scene.buildings?.find(row => {
        if (Math.max(from[0], point[0]) < row.box[0] || Math.min(from[0], point[0]) > row.box[2] ||
          Math.max(from[1], point[1]) < row.box[1] || Math.min(from[1], point[1]) > row.box[3]) return false;
        return blocks(from, point, row.ring, row.low, row.high);
      });
      if (building) { hiddenBy = "building"; return false; }
      return true;
    });
    object.visible = seen;
    if (!seen) object.hidden_by = hiddenBy;
  }
  return { model: "line-of-sight-v1", buildings: scene.buildings === null ? "no_data" : scene.buildings.length };
}
