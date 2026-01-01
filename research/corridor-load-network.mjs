const vehicleTypes = ["car", "motorcycle"];

// Put each district on its own strip and combine district flows through a tree of guarded merges.
export function connectCorridorDistricts(map, count) {
  const zones = [];
  function addLane(id, centerline_m, road_class = "arterial") {
    const lane = { id, centerline_m, road_class, width_m: 3.5, allowed_types: [...vehicleTypes], successors: [] };
    map.lanes.push(lane);
    return lane;
  }
  function end(lane) { return lane.centerline_m.at(-1); }
  function connect(from, successors) { from.successors.push(...successors.map(lane => lane.id)); }
  function addMerge(first, second, target) {
    connect(first, [target]);
    connect(second, [target]);
    zones.push({ target_lane_id: target.id, approach_lane_ids: [first.id, second.id], hold_distance_m: 14,
      outlet_clearance_m: 5, mode: "approach_following" });
  }
  let tips = new Array(count);
  for (let index = 0; index < count; index++) tips[index] = map.lanes.find(lane => lane.id === `${index}:mountain`);
  for (let level = 0; tips.length > 1; level++) {
    const next = [];
    for (let index = 0; index < tips.length; index += 2) {
      const left = tips[index], right = tips[index + 1];
      const [x, y, z] = end(left);
      const id = `net:${level}:${index / 2}`;
      if (!right) {
        const lane = addLane(`${id}:through`, [end(left), [x + 180, y, z]]);
        connect(left, [lane]);
        next.push(lane);
        continue;
      }
      const mid = (y + end(right)[1]) / 2;
      const seam = [x + 140, mid, z];
      const first = addLane(`${id}:from-left`, [end(left), [x + 20, y, z], [x + 120, mid - 6, z], seam]);
      const second = addLane(`${id}:from-right`, [end(right), [x + 20, end(right)[1], z], [x + 120, mid + 6, z], seam]);
      const receiver = addLane(`${id}:receiver`, [seam, [x + 180, mid, z]]);
      connect(left, [first]);
      connect(right, [second]);
      addMerge(first, second, receiver);
      next.push(receiver);
    }
    tips = next;
  }
  const [root] = tips;
  const [x, y, z] = end(root);
  const fork = [x + 115, y, z], join = [x + 405, y, z];
  const approach = addLane("metro:approach", [end(root), fork]);
  const tunnel = addLane("metro:tunnel", [fork, join], "tunnel");
  const detour = addLane("metro:detour", [fork, [x + 155, y + 35, z + 3], [x + 335, y + 35, z + 3], [x + 385, y + 6, z], join], "rural");
  const exit = addLane("metro:exit", [join, [x + 540, y, z]]);
  connect(root, [approach]);
  connect(approach, [tunnel, detour]);
  addMerge(tunnel, detour, exit);
  map.merge_zones = zones;
}
