import { compileLaneChangeGeometry } from "./corridor-lane-change-geometry.mjs";
import { compileRoutes } from "./route-geometry.mjs";

function pathBounds(points) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const point of points) for (const [axis, value] of point.entries()) {
    min[axis] = Math.min(min[axis], value);
    max[axis] = Math.max(max[axis], value);
  }
  return { min, max };
}

const byId = (a, b) => a < b ? -1 : Number(a > b);

export function compareMarkingZones(a, b) {
  return byId(a.source_lane_id, b.source_lane_id) || a.source_s_m[0] - b.source_s_m[0] || byId(a.target_lane_id, b.target_lane_id);
}

export function createMarkingZoneCompiler(map) {
  const buildRoute = compileRoutes(map);
  const paths = map.lanes.map(lane => ({ id: lane.id, points: lane.centerline_m, ...pathBounds(lane.centerline_m) }));
  const pathsById = new Map(paths.map(path => [path.id, path]));
  let lastPair, nearby;

  return {
    arcLengths(id) {
      return [0, ...buildRoute([id]).parts[0].segment.spans.map(span => span.end)];
    },
    validate(row, pairs) {
      const a = pathsById.get(row.source_lane_id), b = pathsById.get(row.target_lane_id);
      const pair = JSON.stringify([a.id, b.id].sort());
      if (pair !== lastPair) {
        // Keep every path that can enter the core's enlarged transfer corridor.
        nearby = paths.filter(path => path !== a && path !== b && path.min.every((value, axis) =>
          value <= Math.max(a.max[axis], b.max[axis]) + 6 && path.max[axis] >= Math.min(a.min[axis], b.min[axis]) - 6));
        lastPair = pair;
      }
      try {
        compileLaneChangeGeometry(row, buildRoute, nearby);
        return null;
      } catch (error) {
        if (error.constructor !== Error) throw error;
      }
      row.station_pairs_m = pairs;
      try {
        compileLaneChangeGeometry(row, buildRoute, nearby);
        return null;
      } catch (error) {
        if (error.constructor !== Error) throw error;
        return error.message;
      }
    },
  };
}
