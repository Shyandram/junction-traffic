import { requireValid } from "./road-map.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";

const extensionM = 10;

export function alignAnkengDetectorEntry(model) {
  const inletIds = new Set(model.routes.map(row => row.detector_id));
  const bindingByLane = new Map(model.detectorBindings.filter(row => inletIds.has(row.id))
    .flatMap(row => row.lanes.map(lane => [lane.lane_id, lane])));
  const starts = new Set(model.routes.map(row => row.start_lane_id));
  const reachable = new Set(model.map.lanes.flatMap(lane => lane.successors));
  requireValid(starts.size === bindingByLane.size && [...starts].every(lane => bindingByLane.has(lane) && !reachable.has(lane)),
    "Expected independent Ankeng inlet lane origins with detector bindings");

  const before = compileRoutes(model.map);
  const shifts = new Map();
  const lanes = model.map.lanes.map(lane => {
    if (!starts.has(lane.id)) return lane;
    const [first] = lane.centerline_m;
    const direction = poseAt(before([lane.id]), 0, 1).velocity_mps;
    const prefix = first.map((component, axis) => component - direction[axis] * extensionM);
    shifts.set(lane.id, Math.hypot(...prefix.map((component, axis) => component - first[axis])));
    return { ...lane, centerline_m: [prefix, ...lane.centerline_m] };
  });
  const map = { ...model.map, lanes };
  const after = compileRoutes(map);
  const lengths = new Map([...starts].map(lane => [lane, after([lane]).length]));
  const shift = (lane, value) => {
    const offset = shifts.get(lane);
    return offset === undefined ? value : Math.min(value + offset, lengths.get(lane));
  };
  map.path_conflicts = model.map.path_conflicts.map(zone => ({ ...zone,
    paths: zone.paths.map(path => path.map(section => ({ ...section,
      start_s_m: shift(section.lane_id, section.start_s_m), end_s_m: shift(section.lane_id, section.end_s_m),
    }))),
  }));
  map.lane_change_zones = model.map.lane_change_zones.map(zone => {
    const source = s => shift(zone.source_lane_id, s);
    const target = s => shift(zone.target_lane_id, s);
    return { ...zone, source_s_m: zone.source_s_m.map(source), target_s_m: zone.target_s_m.map(target),
      station_pairs_m: zone.station_pairs_m.map(([s, t]) => [source(s), target(t)]) };
  });
  const diagnostics = [...bindingByLane].map(([lane_id, { line_m: [[x, y]], direction_xy: [dx, dy] }]) => {
    const fromLine = build => {
      const [px, py] = poseAt(build([lane_id]), model.entry_front_s_m, 0).position_m;
      return ((px - x) * dx + (py - y) * dy) / Math.hypot(dx, dy);
    };
    const original_front_from_line_m = fromLine(before);
    const aligned_front_from_line_m = fromLine(after);
    requireValid(original_front_from_line_m > 0 && aligned_front_from_line_m >= -1 && aligned_front_from_line_m < -0.25,
      `Ankeng entrance extension does not place ${lane_id} just upstream of its detector`);
    return { lane_id, original_front_from_line_m, aligned_front_from_line_m };
  });
  return { ...model, map, detector_entry: { extension_m: extensionM, lanes: diagnostics } };
}
