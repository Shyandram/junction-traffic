import { readFile } from "node:fs/promises";
import { basename } from "node:path";

import { pedestrianGeometry } from "./amit-pedestrian-study.mjs";
import { loadAmitReplay } from "./amit-replay.mjs";
import { requireValid } from "./road-map.mjs";

export async function loadA05Crosswalk(prefix) {
  const binding = JSON.parse(await readFile(new URL("./fixtures/amit-a05-crosswalk-c.json", import.meta.url), "utf8"));
  return loadAmitCrosswalk(prefix, binding);
}

export async function loadAmitCrosswalk(prefix, binding) {
  const id = basename(prefix);
  const gates = binding.painted_endpoint_pixels?.[id];
  const scale = binding.image_to_local_m_by_recording?.[id] ?? binding.image_to_local_m;
  requireValid(id.split("-")[0] === binding.site_id && Array.isArray(gates) && gates.length === 2 &&
    gates.every(gate => Array.isArray(gate) && gate.length === 2 && gate.every(point =>
      Array.isArray(point) && point.length === 2 && point.every(Number.isFinite))) &&
    Array.isArray(scale) && scale.length === 2 && scale.every(value => Number.isFinite(value) && value !== 0),
  `Invalid or missing painted crosswalk geometry for ${id}`);
  const [scaleX, scaleY] = scale;
  const path_m = gates.map(([[x0, y0], [x1, y1]]) => [(x0 + x1) / 2 * scaleX, (y0 + y1) / 2 * scaleY, 0]);
  const widths = gates.map(([[x0, y0], [x1, y1]]) => Math.hypot((x1 - x0) * scaleX, (y1 - y0) * scaleY));
  const geometry = pedestrianGeometry(path_m, (widths[0] + widths[1]) / 2, binding.measurement_inset_m, binding.measurement_side_tolerance_m);
  const recording = await loadAmitReplay(prefix, { release: binding.release });
  return { recording, geometry, labels: binding.labels, stations: binding.straight_motor_lane_stations_m?.[id],
    outerRoadMarginM: binding.outer_road_edge_past_crosswalk_end_m?.[id] };
}
