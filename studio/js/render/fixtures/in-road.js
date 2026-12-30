import { STRIDE, nearestStation, poseAlong } from "../geometry.js";
import { laneWidth } from "../scene-builder.js";

// The test's own carriageway check, independent of the builder's: inside half a width of any lane or movement.
export function inRoad(map, point) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const strips = [...map.lanes.map(lane => [lane.centerline_m, laneWidth(lane), lane.id]),
    ...(map.movements ?? []).map(movement => [movement.path_m, movement.width_m ?? Math.min(laneWidth(lanes.get(movement.incoming_lane_id) ?? {}), 4.2), movement.id])];
  return strips.find(([path, width]) => {
    if (!(path?.length >= 2)) return false;
    const { distance, s } = nearestStation(path, point);
    return distance < width / 2 && Math.abs((poseAlong(path, s).position[2] ?? 0) - (point[2] ?? 0)) < 3;
  })?.[2];
}

const paths = map => {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  return [...map.lanes.map(lane => [lane.centerline_m, laneWidth(lane), lane.id]),
    ...(map.movements ?? []).map(movement => [movement.path_m, movement.width_m ?? Math.min(laneWidth(lanes.get(movement.incoming_lane_id) ?? {}), 4.2), movement.id])].filter(([path]) => path?.length >= 2);
};

// Why a post at `base` could not stand there, or null. Either its shaft reaches the ground plane (it must, within 0.5 m of it), or it is raised beside a road at that
// height with something drawn under it; and no road surface or deck passes through the post above it. Checked on the drawn mesh.
export function unsupported(map, built, [x, y, z]) {
  const name = `post at ${[x, y, z].map(v => v.toFixed(1))}`, meshes = [built.opaque, ...built.decks.map(deck => deck.mesh)];
  for (const [path, width, id] of paths(map)) {
    const { distance, s } = nearestStation(path, [x, y]), up = (poseAlong(path, s).position[2] ?? 0) - z;
    if (distance < width / 2 && up > -0.5 && up < 7) return `${name} under or in ${id}`;
  }
  for (let i = 0; i < built.opaque.length; i += STRIDE) if (Math.hypot(built.opaque[i] - x, built.opaque[i + 1] - y) < 0.2 && built.opaque[i + 2] <= built.groundZ + 0.03) return null;
  if (z - built.groundZ <= 0.5) return `${name} stops short of the ground`;
  const edge = Math.min(...paths(map).map(([path, width]) => { const { distance, s } = nearestStation(path, [x, y]); return Math.abs((poseAlong(path, s).position[2] ?? 0) - z) < 0.6 ? distance - width / 2 : Infinity; }));
  if (!(edge <= 1.3)) return `${name} is ${edge.toFixed(1)} m from any road edge at its height`;
  const side = (a, b) => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
  for (const mesh of meshes) for (let i = 0; i + 3 * STRIDE <= mesh.length; i += 3 * STRIDE) {
    const p = [0, 1, 2].map(k => [mesh[i + k * STRIDE], mesh[i + k * STRIDE + 1], mesh[i + k * STRIDE + 2]]);
    if (mesh[i + 5] < 0.9 || p.some(v => Math.abs(v[2] - z) > 0.15)) continue;
    const turns = [side(p[0], p[1]), side(p[1], p[2]), side(p[2], p[0])];
    if (turns.every(v => v >= -1e-6) || turns.every(v => v <= 1e-6)) return null;
  }
  return `${name} has nothing under it`;
}
