// Lanes on the drawing: where a lane sits across the road, which lane a click is on, and where a station on a lane is in the
// plane. The lane numbering is the compiler's (studio/builder/network.mjs): `<road>:f<i>` runs from the road's `from` node, `<road>:b<i>`
// from its `to` node, index 0 is the lane on the left of travel (next to the centre line on a two-way road), traffic keeps right.
// A lane's own station s_m starts where the lane starts, which is the setback of its first junction behind the road end;
// the compile report lists that trim per lane (`report.lanes[].start_trim_m`) and trimOf() reads it.
import { dist, offsetPolyline, pointAtS, polylineLength, projectOnPolyline } from "./builder-geom.js";
import { roadHalfWidth, roadPoints } from "./builder-model.js";

export const laneId = (road, direction, index) => `${road}:${direction === "forward" ? "f" : "b"}${index}`;

// Sideways offset of a lane centre from the road line, positive to the left of the line's direction (from -> to).
export function laneLateral(road, direction, index) {
  const width = road.lane_width_m ?? 3.25;
  const count = road.lanes[direction];
  const twoWay = road.lanes.forward > 0 && road.lanes.backward > 0;
  const inTravelFrame = twoWay ? -(index + 0.5) * width : ((count - 1) / 2 - index) * width;
  return direction === "forward" ? inTravelFrame : -inTravelFrame;
}

export function lanesOf(road) {
  return ["forward", "backward"].flatMap(direction => Array.from({ length: road.lanes[direction] }, (_, index) => ({ direction, index, lateral: laneLateral(road, direction, index) })));
}

// Distance the lane's start lies behind the end of the road it starts from (0 without a report).
export function trimOf(report, roadId, direction, index) {
  return report?.lanes?.find(row => row.id === laneId(roadId, direction, index))?.start_trim_m ?? 0;
}
export const laneLengthOf = (report, roadId, direction, index) => report?.lanes?.find(row => row.id === laneId(roadId, direction, index))?.length_m ?? null;

// The lane under world point `world`: { road, direction, lane_index, s_travel (metres from the start of that direction, along the
// road line), lateral, point }, or null when the point is not within the road's width plus the pixel tolerance.
export function locateLane(doc, world, { scale, tolerancePx = 8 } = {}) {
  const tolerance = tolerancePx / scale;
  let best = null;
  for (const road of doc.roads) {
    const points = roadPoints(doc, road);
    const found = projectOnPolyline(world, points);
    if (found.distance > roadHalfWidth(road) + tolerance) continue;
    const a = points[found.index], b = points[found.index + 1];
    const length = dist(a, b) || 1;
    const lateral = ((b[0] - a[0]) * (world[1] - found.point[1]) - (b[1] - a[1]) * (world[0] - found.point[0])) / length;
    for (const lane of lanesOf(road)) {
      const off = Math.abs(lateral - lane.lateral);
      if (off <= (road.lane_width_m ?? 3.25) / 2 + tolerance && (!best || off < best.off)) {
        const total = polylineLength(points);
        best = { off, road: road.id, direction: lane.direction, lane_index: lane.index, s_travel: lane.direction === "forward" ? found.s : total - found.s, lateral: lane.lateral, point: found.point };
      }
    }
  }
  if (!best) return null;
  const { off, ...hit } = best;
  return hit;
}

// Plane position and heading (radians counter-clockwise from east) of a station on a lane, `sTravel` metres along the road line in
// the lane's own direction of travel (so the lane's own station is sTravel minus its trim).
export function laneFrame(doc, road, direction, index, sTravel) {
  const line = roadPoints(doc, road);
  const travel = direction === "forward" ? line : line.toReversed();
  const shifted = offsetPolyline(travel, direction === "forward" ? laneLateral(road, direction, index) : -laneLateral(road, direction, index));
  const total = polylineLength(shifted);
  const s = Math.min(total, Math.max(0, sTravel));
  const { point, index: segment } = pointAtS(shifted, s);
  const a = shifted[segment], b = shifted[Math.min(segment + 1, shifted.length - 1)];
  return { point, heading: Math.atan2(b[1] - a[1], b[0] - a[0]) };
}

// The lane's centre line on the drawing, in its direction of travel, over the whole road line (the compile report's trims cut it
// back to where the lane really runs: see laneExtent).
export function lanePolyline(doc, road, direction, index) {
  const line = roadPoints(doc, road);
  const travel = direction === "forward" ? line : line.toReversed();
  return offsetPolyline(travel, direction === "forward" ? laneLateral(road, direction, index) : -laneLateral(road, direction, index));
}

// Where the lane runs along that polyline: [from, to] in metres from the start of the road in the lane's direction.
export function laneExtent(report, road, direction, index, total) {
  const row = report?.lanes?.find(lane => lane.id === laneId(road.id, direction, index));
  return row ? [row.start_trim_m, Math.min(total, row.start_trim_m + row.length_m)] : [0, total];
}
