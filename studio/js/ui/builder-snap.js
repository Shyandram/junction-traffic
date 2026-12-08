// Snapping and hit testing for the road builder (design section 4.2). Distances are measured in pixels on screen, so the caller
// passes the view scale (px per metre).
import { dist, polylineLength, projectOnPolyline } from "./builder-geom.js";
import { roadHalfWidth, roadPoints } from "./builder-model.js";

export const SNAP_PX = 8;

// Distance from a point to a road's edge. Past either end of the road there is no edge, only the end of the line.
function edgeDistance(road, points, world) {
  const found = projectOnPolyline(world, points);
  const clamped = found.s <= 1e-9 || found.s >= polylineLength(points) - 1e-9;
  return { found, edge: clamped ? found.distance : found.distance - roadHalfWidth(road) };
}

// Where a pointer at world point `world` lands.
//   node: within SNAP_PX of an existing node (a road end or junction)
//   road: within SNAP_PX of a road's edge -> the point on its centre line (the caller splits the road there)
//   grid: rounded to `gridM` metres (0 = off)
//   free: the point itself
// options: { scale, gridM, disabled (Alt held), ignoreNode, ignoreRoad }
export function snapPoint(doc, world, { scale, gridM = 0, disabled = false, tolerancePx = SNAP_PX, ignoreNode = null, ignoreRoad = null } = {}) {
  if (!disabled) {
    const tolerance = tolerancePx / scale;
    let best = null;
    for (const node of doc.nodes) {
      if (node.id === ignoreNode) continue;
      const d = dist(world, [node.x, node.y]);
      if (d <= tolerance && (!best || d < best.d)) best = { d, node };
    }
    if (best) return { x: best.node.x, y: best.node.y, kind: "node", nodeId: best.node.id };
    let hit = null;
    for (const road of doc.roads) {
      if (road.id === ignoreRoad) continue;
      const { found, edge } = edgeDistance(road, roadPoints(doc, road), world);
      if (edge <= tolerance && (!hit || edge < hit.edge)) hit = { edge, road, found };
    }
    if (hit) return { x: hit.found.point[0], y: hit.found.point[1], kind: "road", roadId: hit.road.id, s: hit.found.s };
    if (gridM > 0) return { x: Math.round(world[0] / gridM) * gridM, y: Math.round(world[1] / gridM) * gridM, kind: "grid" };
  }
  return { x: world[0], y: world[1], kind: "free" };
}

// What is under the pointer, for selecting and dragging: a node, a middle (via) point, or a road. Nodes beat via points beat roads.
export function hitTest(doc, world, { scale, tolerancePx = SNAP_PX } = {}) {
  const tolerance = tolerancePx / scale;
  let node = null;
  for (const row of doc.nodes) {
    const d = dist(world, [row.x, row.y]);
    if (d <= tolerance && (!node || d < node.d)) node = { d, id: row.id };
  }
  if (node) return { type: "node", id: node.id };
  let via = null;
  for (const road of doc.roads) for (const [index, point] of (road.via ?? []).entries()) {
    const d = dist(world, point);
    if (d <= tolerance && (!via || d < via.d)) via = { d, road: road.id, index };
  }
  if (via) return { type: "via", road: via.road, index: via.index };
  let best = null;
  for (const road of doc.roads) {
    const { found, edge } = edgeDistance(road, roadPoints(doc, road), world);
    if (edge <= tolerance && (!best || found.distance < best.distance)) best = { distance: found.distance, id: road.id, s: found.s, point: found.point };
  }
  return best ? { type: "road", id: best.id, s: best.s, point: best.point } : null;
}
