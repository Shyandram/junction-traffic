// Test helpers shared by parity tests (G27 P1b Task 1): moved verbatim from parity/amit-run.test.mjs.
import { join } from "node:path";

import { buildAmitThroughGeometry } from "../research/amit-corridor-geometry.mjs";
import { writeCorridorPackage } from "../research/corridor-package.mjs";

// The marking fixture of research/amit-corridor-geometry.test.mjs:8-28: approach A runs east to the stop line at x = 0.
export function markings() {
  return {
    coordinate_frame: { axes: "ENU", origin: null, registration: "unregistered_local" },
    lanes: [], movements: [],
    stop_lines: [{ id: "stopline:A", line_m: [[0, -2, 0], [0, 2, 0]], source: { approach_id: "A" } },
      { id: "stopline:C", line_m: [[32, 1, 0], [32, -3, 0]], source: { approach_id: "C" } }],
    exit_lines: [{ id: "exitline:C", line_m: [[30, 2, 0], [30, -2, 0]], source: { approach_id: "C" } },
      { id: "exitline:A", line_m: [[-2, -3, 0], [-2, 1, 0]], source: { approach_id: "A" } }],
    signal_groups: [{ id: "AT", movement_ids: [], stop_line_ids: ["stopline:A"], source: { approach_id: "A", turn: "through" } }],
    import_metadata: { format: "amit-si", controls_resolved: false },
  };
}

/**
 * A synthetic single-through package (not an AMIT clip): red for 2 s, then green. `stopper` enters first at 1e-6 m/s
 * desired speed and stays on the entry for the whole run, so `blocked`, requested on the same entry, is never admitted.
 */
export async function syntheticPackage(dir, { clip = "X01-01", datasetId = null, synthetic = true, arrivals, insertion = "line12" } = {}) {
  const { map, observation } = buildAmitThroughGeometry(markings());
  const at = observation.entry_front_s_m;
  const request = (id, tick, type, speed, desired) => ({ id, type, tick, start_lane_id: "approach", end_lane_id: "departure",
    desired_mps: desired, entry_speed_mps: speed, entry_front_s_m: at });
  const rows = arrivals ?? [request("stopper", 1, "car", 0, 1e-6), request("blocked", 5, "car", 6, 13)];
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: `g15-${clip}`, site_id: clip.slice(0, 3), coordinate_frame: map.coordinate_frame,
      step_ns: 100_000_000, duration_ticks: 120, source: { recording_id: clip, derived: "single-through-boundary-demand-v1" },
      closed_loop: { model: "lane-following-v1", study: { fitted_on: clip, desired_mps: { car: 13, motorcycle: 14 }, monitoring: observation,
        g15: { schema: "g15-package-v1", clip, site: clip.slice(0, 3), dataset_id: datasetId, synthetic, insertion, entry_offset_m: 12,
          ...(synthetic && { start_rule: { jitter_m: 0.25, window_m: 30 } }),
          field_entry_mps: Object.fromEntries(rows.map(row => [row.id, row.entry_speed_mps])) } } } },
    map, arrivals: rows,
    signalIntervals: [{ signal_group_id: "AT", tick: 0, until_tick: 20, state: "red", source: "fixture" },
      { signal_group_id: "AT", tick: 20, until_tick: 121, state: "green", source: "fixture" }],
  };
  return writeCorridorPackage(scenario, join(dir, `${clip}-${insertion}`));
}

export const SYNTHETIC_RUN = { dataRole: "development", channels: { count: 1 }, variant: "I0", closedLoop: { following: "leader-braking-v1" } };
