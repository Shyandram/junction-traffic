// L1: the car ahead leaves the lane before a stopped obstruction and reveals it to the ego. Probe cut-out-policy. The probe's
// "policy" request never fired (its driver reads `lead.s`, the observation field is `s_m`), so the lane change in the probe is the
// core's own bypass of the roadside obstruction through the lane-change zone; this cell sends no request either.
import { defineCell, vehicle } from "../matrix.mjs";

export const template = defineCell({
  id: "v1/l1-lead-cut-out", cell: "L1", title: "Lead cuts out, reveals a stopped car", probe: "cut-out-policy", durationTicks: 450,
  vehicles: [vehicle("lead", 1, "main", 100, 15, { note: "probe cut-out-policy agent lead", destination_group_id: "corridor-exit", inScenario: true }),
    vehicle("ego", 2, "main", 70, 15, { note: "probe cut-out-policy agent rear", inScenario: true })],
  map: {
    destination_groups: [{ id: "corridor-exit", lane_ids: ["main", "adjacent"] }],
    roadside_stops: [{ id: "obstruction", lane_id: "main", type: "car", s_m: 300, lateral_offset_m: 0, kind: "illegal-stop" }],
    lane_change_zones: [{ id: "bypass", source_lane_id: "main", target_lane_id: "adjacent", source_s_m: [200, 305], target_s_m: [200, 305],
      allowed_types: ["car"], source: "synthetic dashed marking" }],
  },
  roles: { leaving: "lead", follower: "ego", obstruction_x_m: 300 },
}, import.meta.url);
export const provenance = template.provenance;
