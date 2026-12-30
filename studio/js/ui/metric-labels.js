// Plain names for the experiment results' metric and parameter codes. Display only: values, CSV columns and file names keep the
// codes, the codes stay available as tooltips, and anything not listed here is shown as it is.
import { COMMON_SETTINGS, SCENARIOS } from "../../sandbox/scenarios.js";
import { MANEUVER_LABELS, RIDER_OUTCOMES } from "../sources/common.js";

const METRICS = {
  // sandbox totals
  agents: "Final vehicles", pedestrians: "Final pedestrians", averageSpeed: "Mean speed", stopped: "Stopped at end",
  completed: "Completed trips", meanTravel: "Mean travel time", "contacts.touch": "Scrapes", "contacts.minor": "Minor crashes",
  "contacts.severe": "Severe crashes", nearMisses: "Near misses", meetings: "Passing events", activeMeetings: "Passing at end",
  violations: "Violations", pending: "Waiting to enter", duration_s: "Duration", "agents.seen": "Objects seen",
  "agents.final": "Objects at end",
  "flow.finished": "Completed", "flow.not_entered": "Unable to enter", "flow.stuck_at_end": "Stopped over 3 min", "flow.incidents": "Crashes",
  // measures computed from a replay (lab/traffic-measures.mjs)
  "traffic.throughput_veh_h": "Throughput", "traffic.completed_count": "Completed trips", "traffic.travel_time_mean_s": "Mean travel time",
  "traffic.delay_mean_s": "Mean delay", "traffic.mean_speed_kmh": "Mean speed", "traffic.queue_max_m": "Longest queue",
  "traffic.stops_per_vehicle": "Stops per vehicle", "traffic.contact_count": "Contact records", "traffic.incident_count": "Crashes", "traffic.tolerated_touch_count": "Allowed touches",
  "traffic.red_light_violation_count": "Red light violations", "traffic.stop_line_violation_count": "Stop violations",
  "traffic.ego.min_ttc_s": "Minimum ego TTC", "traffic.ego.max_decel_mps2": "Peak ego deceleration",
  "traffic.ego.max_lat_accel_mps2": "Peak lateral acceleration",
};

const EVENTS = {
  contact: "Contact", spawn: "Arrival", despawn: "Departure", near_miss: "Near miss", maneuver_start: "Avoidance start",
  maneuver_end: "Avoidance end", rider_separated: "Rider separation", rider_landed: "Rider landed", rider_at_rest: "Rider stopped",
  rider_outcome: "Rider outcome", wreck_cleared: "Vehicle cleared",
};

// Names with an id or a type in them.
const FAMILIES = [
  [/^traffic\.lane\.(.+)\.mean_speed_kmh$/, id => `Lane ${id} mean speed`],
  [/^traffic\.exit\.(.+)\.throughput_veh_h$/, id => `Exit ${id} throughput`],
  [/^traffic\.queue\.(.+)\.max_m$/, id => `Lane ${id} longest queue`],
  [/^events\.(.+)$/, type => `Events · ${EVENTS[type] ?? type}`],
  [/^rider\.(.+)$/, id => `Rider · ${RIDER_OUTCOMES[id] ?? (id === "other" ? "Other" : id)}`],
  [/^maneuvers\.(.+)$/, id => `Avoidance · ${MANEUVER_LABELS[id] ?? id}`],
  [/^agents\.seen\.(.+)$/, type => `Objects · ${type}`],
];

export function metricLabel(name) {
  if (name === null || name === undefined) return "";
  if (Object.hasOwn(METRICS, name)) return METRICS[name];
  for (const [pattern, text] of FAMILIES) {
    const match = pattern.exec(name);
    if (match) return text(match[1]);
  }
  return String(name);
}

// A sandbox experiment's setting, named as in that scene's own form. One key can mean different things in different scenes
// and in core cases, so nothing is borrowed from another one: any other target keeps the raw key.
export function paramLabel(key, target = null) {
  if (target?.kind !== "sandbox") return String(key);
  const own = SCENARIOS.find(scene => scene.id === target.id)?.settings ?? [];
  return [...own, ...COMMON_SETTINGS].find(item => item.key === key)?.label ?? String(key);
}
