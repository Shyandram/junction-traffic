// A signalised approach for the rest snap tests (G27 1b rule 1b-M): six cars queue at a red, then green at tick 300. The manifest
// has no `following` key, so "off" runs leader-braking-v1 and "pre-g27" runs the stationary wall (D58).
export function createRestSnapScene({ mode, behaviourLegacy, cars = 6, duration = 600 } = {}) {
  const map = { topology_version: "connected-3d-v1", coordinate_frame: { axes: "ENU", origin: null, registration: "unregistered_local" },
    lanes: [
      { id: "in", centerline_m: [[-100, 0, 0], [0, 0, 0]], successors: ["out"], allowed_types: ["car"] },
      { id: "out", centerline_m: [[20, 0, 0], [120, 0, 0]], successors: [], allowed_types: ["car"] }],
    movements: [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: [[0, 0, 0], [20, 0, 0]] }],
    stop_lines: [{ id: "stopline:in", line_m: [[0, -2, 0], [0, 2, 0]], lane_id: "in" }],
    signal_groups: [{ id: "T", movement_ids: ["through"], stop_line_ids: ["stopline:in"] }] };
  // test fixture, not a model value
  const arrivals = Array.from({ length: cars }, (_, i) => ({ id: `v${i + 1}`, type: "car", tick: 1 + 15 * i, start_lane_id: "in",
    end_lane_id: "out", desired_mps: 13, entry_front_s_m: 5, entry_speed_mps: 8 }));
  const queueStart = mode === undefined ? {} : { queue_start_response: { mode, seed: 7, distance_m: 50, by_type_s: { car: [0.5, 2.0] } } };
  const manifest = { schema_version: "0.1", scenario_id: "g27-rest-snap", site_id: "synthetic", coordinate_frame: map.coordinate_frame,
    step_ns: 100_100_100, duration_ticks: duration,
    closed_loop: { model: "lane-following-v1", ...queueStart, ...(behaviourLegacy !== undefined && { behaviour_legacy: behaviourLegacy }) } };
  return { manifest, map, arrivals, signalIntervals: [
    { signal_group_id: "T", tick: 0, until_tick: 300, state: "red", source: "fixture" },
    { signal_group_id: "T", tick: 300, until_tick: duration + 1, state: "green", source: "fixture" }] };
}
