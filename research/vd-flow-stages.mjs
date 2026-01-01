import { requireValid } from "./road-map.mjs";

function counts() {
  return { requested: 0, pending: 0, active_without_merge_or_tunnel: 0, active_between_detectors: 0,
    active_past_tunnel: 0, completed: 0, observed_merge: 0, observed_tunnel: 0,
    tunnel_without_merge: 0, completed_without_tunnel: 0 };
}

export function summarizeVdFlowStages(arrivals, passages, activeIds, completedIds) {
  const stages = new Map([
    ["merge-section", new Set()],
    ["downstream", new Set()],
  ]);
  for (const { detector_id, agent_id } of passages) stages.get(detector_id)?.add(agent_id);
  const merge = stages.get("merge-section");
  const tunnel = stages.get("downstream");
  const active = new Set(activeIds), completed = new Set(completedIds);
  const total = counts();
  const byDetector = new Map(), byInletLane = new Map();
  let admitted = 0;
  for (const { id, vd_origin: { detector_id, lane_id } } of arrivals) {
    if (!byDetector.has(detector_id)) byDetector.set(detector_id, counts());
    const inlet = JSON.stringify([detector_id, lane_id]);
    if (!byInletLane.has(inlet)) byInletLane.set(inlet, counts());
    const seenMerge = merge.has(id), seenTunnel = tunnel.has(id);
    const isActive = active.has(id), isComplete = completed.has(id);
    requireValid(!(isActive && isComplete) && (isActive || isComplete || !(seenMerge || seenTunnel)),
      "Invalid VD stage participation for active, completed or pending request");
    if (isActive || isComplete) admitted++;
    const final = isComplete ? "completed" : !isActive ? "pending" :
      seenTunnel ? "active_past_tunnel" : seenMerge ? "active_between_detectors" : "active_without_merge_or_tunnel";
    for (const row of [total, byDetector.get(detector_id), byInletLane.get(inlet)]) {
      row.requested++;
      row[final]++;
      row.observed_merge += Number(seenMerge);
      row.observed_tunnel += Number(seenTunnel);
      row.tunnel_without_merge += Number(seenTunnel && !seenMerge);
      row.completed_without_tunnel += Number(isComplete && !seenTunnel);
    }
  }
  requireValid(admitted === active.size + completed.size && merge.size === total.observed_merge && tunnel.size === total.observed_tunnel,
    "VD stage audit includes unknown requests");
  return { total, by_detector: Object.fromEntries(byDetector), by_inlet_lane: Object.fromEntries(byInletLane) };
}
