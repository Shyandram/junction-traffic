import { createLaneNetwork, requireValid } from "./road-map.mjs";

const FEEDER_OFFSET_M = 24;
const FEEDER_SPANS = 6;
const HOLD_DISTANCE_M = 15;

function describeLane(lane) {
  const { id, road_class, successors, centerline_m } = lane;
  const length_m = centerline_m.slice(1).reduce((length, point, at) =>
    length + Math.hypot(...point.map((component, axis) => component - centerline_m[at][axis])), 0);
  return { id, length_m, successor_id: successors[0], road_class };
}

export function addCorridorMerge(map, chunk) {
  const mergedMap = structuredClone(map);
  const trunkId = chunk.main.entry_lane_id;
  const laneIndex = mergedMap.lanes.findIndex(lane => lane.id === trunkId);
  requireValid(laneIndex >= 0, `Missing main lane for merge in chunk ${chunk.index}`);
  const original = mergedMap.lanes[laneIndex];
  const outletId = `${trunkId}:merge-out`;
  const trunk = { ...original, successors: [outletId] };
  const outlet = { ...original, id: outletId, allowed_types: [...original.allowed_types] };
  const split = Math.floor(original.centerline_m.length / 2);
  for (const field of ["centerline_m", "left_boundary_m", "right_boundary_m"]) {
    if (!original[field]) continue;
    trunk[field] = original[field].slice(0, split + 1);
    outlet[field] = original[field].slice(split).map(point => [...point]);
  }

  const [start, tip] = trunk.centerline_m.slice(-2);
  // The generated 150 m span curves inward by 0.293 m per longitudinal meter on the
  // final segment. The 15 m hold keeps a waiting vehicle upstream of the shared tip.
  const centerline_m = Array.from({ length: FEEDER_SPANS }, (_, at) => {
    const fraction = at / FEEDER_SPANS;
    const [x, y, z] = start.map((value, axis) => value + fraction * (tip[axis] - value));
    return [x, y + FEEDER_OFFSET_M * (1 - fraction ** 2), z];
  });
  centerline_m.push([...tip]);
  const width_m = original.width_m;
  const feeder = { id: `${trunkId}:feeder`, road_class: "ramp", width_m, centerline_m,
    successors: [outletId], allowed_types: [...original.allowed_types],
    left_boundary_m: centerline_m.map(([x, y, z]) => [x, y + width_m / 2, z]),
    right_boundary_m: centerline_m.map(([x, y, z]) => [x, y - width_m / 2, z]),
  };

  mergedMap.lanes.splice(laneIndex, 1, trunk, feeder, outlet);
  createLaneNetwork(mergedMap);
  return { map: mergedMap, lanes: [trunk, feeder, outlet].map(describeLane),
    merge: { target_lane_id: outletId, approach_lane_ids: [trunkId, feeder.id], hold_distance_m: HOLD_DISTANCE_M } };
}
