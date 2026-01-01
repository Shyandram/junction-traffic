function lane(id, centerline_m, successors, road_class) {
  return { id, centerline_m, successors, road_class, allowed_types: ["car", "motorcycle"] };
}

export function createMixedCorridor() {
  const map = {
    topology_version: "connected-3d-v1",
    lanes: [
      lane("town", [[0, 0, 0], [120, 0, 2]], ["ramp"], "town"),
      lane("ramp", [[120, 0, 2], [160, 0, 6], [210, 0, 9]], ["bridge"], "ramp"),
      lane("bridge", [[210, 0, 9], [360, 0, 9]], ["rural"], "bridge"),
      lane("rural", [[360, 0, 9], [440, 20, 12], [515, 35, 19]], ["tunnel"], "rural"),
      lane("tunnel", [[530, 38, 20], [660, 52, 25], [790, 52, 28]], ["mountain"], "tunnel"),
      lane("mountain", [[790, 52, 28], [860, 52, 31], [910, 34, 33]], [], "mountain"),
      lane("lower-road", [[270, -150, 0], [270, 150, 0]], [], "rural"),
    ],
    movements: [{
      id: "tunnel-portal", incoming_lane_id: "rural", outgoing_lane_id: "tunnel",
      path_m: [[515, 35, 19], [530, 38, 20]],
    }],
    signal_groups: [],
    stop_lines: [],
  };
  const arrivals = [];
  for (let wave = 0; wave < 14; wave++) {
    for (let index = 0; index < 12; index++) {
      const motorcycle = index % 3 === 1;
      arrivals.push({
        id: `upper-${wave}-${index}`, type: motorcycle ? "motorcycle" : "car",
        tick: 1 + wave * 750 + index * 15, start_lane_id: "town", end_lane_id: "mountain",
        desired_mps: index === 0 ? 12 : motorcycle ? 15 : 18,
      });
    }
    for (let index = 0; index < 4; index++) {
      arrivals.push({
        id: `lower-${wave}-${index}`, type: index % 2 === 0 ? "car" : "motorcycle",
        tick: 40 + wave * 750 + index * 80, start_lane_id: "lower-road", end_lane_id: "lower-road",
        desired_mps: 12,
      });
    }
  }
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "synthetic-mixed-corridor", site_id: "synthetic-valley",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: 100_000_000, duration_ticks: 12_600,
      source: { dataset: "synthetic", release: "corridor-1", recording_id: "fixed-waves" },
      closed_loop: { model: "lane-following-v1" },
    },
    map,
    arrivals,
  };
}

export function createTunnelClosureScenario(detourAvailable) {
  const scenario = createMixedCorridor();
  const { map, manifest } = scenario;
  const rural = map.lanes.find(lane => lane.id === "rural");
  rural.successors.push("ridge");
  map.lanes.push(lane("ridge", [[515, 35, 19], [635, 110, 29], [770, 90, 34], [790, 52, 28]],
    ["mountain"], "mountain"));
  map.stop_lines.push({ id: "portal-stop", lane_id: "rural", line_m: [[515, 33, 19], [515, 37, 19]] });
  map.signal_groups.push({ id: "portal", stop_line_ids: ["portal-stop"], movement_ids: ["tunnel-portal"] });
  scenario.signalIntervals = [{
    signal_group_id: "portal", tick: 0, until_tick: manifest.duration_ticks + 1, state: "green", source: "synthetic",
  }];
  const interval = { tick: 3_100, until_tick: 6_700 };
  scenario.closures = [{ lane_id: "tunnel", ...interval }];
  if (!detourAvailable) scenario.closures.push({ lane_id: "ridge", ...interval });
  manifest.scenario_id = "synthetic-tunnel-closure";
  manifest.source.release = "corridor-closure-1";
  manifest.closed_loop.experiment = { lane_id: "tunnel", ...interval, detour_available: detourAvailable };
  return scenario;
}
