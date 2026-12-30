// How far the car's middle is beyond the edge of the mapped road, for a car that steers itself. The map knows lanes and the
// paths through junctions, not kerbs, shoulders or a junction's whole paved area: both count as off here.
const MOVEMENT_WIDTH_M = 3.5; // ASSUMED, where the lane leading in has no width of its own
const LANE_WIDTH_M = 3.2; // ASSUMED

export function offRoadMeter(map) {
  const widths = new Map(map.lanes.map(lane => [lane.id, lane.width_m]));
  const strips = [
    ...map.lanes.map(lane => [lane.centerline_m, lane.width_m ?? LANE_WIDTH_M]),
    ...(map.movements ?? []).map(row => [row.path_m, widths.get(row.incoming_lane_id) ?? MOVEMENT_WIDTH_M]),
  ];
  return ([x, y]) => {
    let beyond = Infinity;
    for (const [line, width] of strips) {
      for (let index = 1; index < line.length; index++) {
        const [ax, ay] = line[index - 1], dx = line[index][0] - ax, dy = line[index][1] - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
        beyond = Math.min(beyond, Math.hypot(x - ax - t * dx, y - ay - t * dy) - width / 2);
        if (beyond <= 0) return 0;
      }
    }
    return beyond;
  };
}
