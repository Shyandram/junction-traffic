import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";

export { footprint, footprintsOverlap };

/** Count positive-area planar overlaps between distinct paths near the Ankeng receiver. */
export function createAnkengConnectorAudit(map) {
  const center = map.lanes.find(lane => lane.id === "ankeng-before-3")?.centerline_m[0];
  requireValid(center, "Missing Ankeng connector receiver for footprint audit");
  return createPlanarFootprintAudit(center, [["ankeng-ramp-connector-0", "ankeng-ramp-connector-1"],
    ["ankeng-before-0", "ankeng-before-1", "ankeng-before-2"]]);
}

export function createPlanarFootprintAudit(center, laneGroups) {
  const radius = 50;
  const groupFor = new Map(laneGroups.flatMap((lanes, index) => lanes.map(lane => [lane, index])));
  const pairs = new Set();
  let frames = 0;
  let hits = 0;
  return {
    step(agents) {
      frames++;
      const groups = laneGroups.map(() => []);
      for (const agent of agents) {
        if (!agent.valid) continue;
        const group = groupFor.get(agent.lane_id);
        if (group === undefined) continue;
        const [x, y] = agent.position_m;
        if ((x - center[0]) ** 2 + (y - center[1]) ** 2 > radius ** 2) continue;
        groups[group].push(footprint(agent));
      }
      let overlap = false;
      for (let i = 0; i < groups.length; i++) {
        for (let j = i + 1; j < groups.length; j++) {
          for (const first of groups[i]) for (const second of groups[j]) {
            if (!footprintsOverlap(first, second)) continue;
            overlap = true;
            pairs.add(JSON.stringify(first.id < second.id ? [first.id, second.id] : [second.id, first.id]));
          }
        }
      }
      if (overlap) hits++;
    },
    result() {
      return { radius_m: radius, frames_checked: frames, overlapping_frames: hits, unique_vehicle_pairs: pairs.size };
    },
  };
}
