// Pose heading across polyline kinks.
//
// A Junction lane is a polyline and a lane-following agent's yaw is the heading of the chord it is on, so the yaw steps by the whole
// kink angle when the agent passes a vertex. The exported OpenDRIVE road must be G1 continuous, so geometry-fit.mjs replaces every
// kink by a tangent fillet arc whose heading turns smoothly over the arc (the arc is 2 * T long, T = R * tan(kink / 2)). Inside that
// arc the replay yaw (a chord heading) and the CARLA lane heading therefore differ by up to half the kink angle (46 deg for an OSM
// corner of 92 deg), although the vehicle is exactly where Junction put it.
//
// makeYawConformer() gives export.mjs a function that replaces such a yaw by the exported lane's own heading at the nearest point
// of the fillet. It only acts when ALL of these hold, so it cannot hide real behaviour:
//   - the agent names its lane (lane_id) or movement (movement_id) and that road has fillets (map-index.json `fillets`);
//   - the position is within half a lane width + LANE_FIT_TOL_M + the fillet's own deviation (how far the arc cuts inside the vertex) of
//     that lane's centre inside a fillet zone;
//   - the replay yaw equals one of the two chord headings that the fillet joins (within YAW_MATCH_RAD). A vehicle that is changing
//     lanes, spinning after a collision or otherwise rotating on its own has a different yaw and is left untouched.
// Positions are never changed. The number of changed samples and the largest change are reported in manifest.yaw_conform.
import { evalPlan } from "./geometry-fit.mjs";
import { LANE_FIT_TOL_M } from "./verify.mjs";
import { laneCentreAt, parseXodr } from "./xodr-sample.mjs";

export const YAW_MATCH_RAD = 0.02; // [assumption] ~1.1 deg: "yaw equals the chord heading" (replay yaw is stored with 5 decimals, chord headings are exact)
export const CONFORM_STEP_M = 0.05; // [assumption] station spacing of the fillet sampling; at R >= 1 m the heading changes < 3 deg per step, the error is half of that

const TWO_PI = 2 * Math.PI;
const wrap = a => { let x = a % TWO_PI; if (x > Math.PI) x -= TWO_PI; else if (x <= -Math.PI) x += TWO_PI; return x; };

export function makeYawConformer(od) {
  const parsed = parseXodr(od.xml);
  const roadById = new Map(parsed.roads.map(r => [r.id, r]));
  const zones = new Map(); // road id string -> [{ ta, tb, lanes: Map(lane id -> [{x, y, hdg, width}]) }]
  const zonesOf = id => {
    if (zones.has(id)) return zones.get(id);
    const road = roadById.get(id);
    const spec = od.index.roads[id] ?? Object.values(od.index.movements).find(m => String(m.road) === id);
    const list = [];
    for (const f of spec?.fillets ?? []) {
      const n = Math.max(2, Math.ceil((f.s1 - f.s0) / CONFORM_STEP_M));
      const lanes = new Map();
      for (const lane of road.lanes) {
        const pts = [];
        for (let k = 0; k <= n; k++) pts.push(laneCentreAt(road, lane, f.s0 + (f.s1 - f.s0) * k / n));
        lanes.set(lane.id, pts);
      }
      const ta = evalPlan(road.geometries, f.s0).hdg, tb = evalPlan(road.geometries, f.s1 - 1e-9).hdg;
      const kink = Math.abs(wrap(tb - ta)), radius = (f.s1 - f.s0) / kink; // deviation of the vertex from the arc: R (1 / cos(kink / 2) - 1)
      list.push({ ta, tb, lanes, deviation: radius * (1 / Math.cos(kink / 2) - 1) });
    }
    zones.set(id, list);
    return list;
  };
  const stats = { samples_changed: 0, max_change_deg: 0, tolerance_rad: YAW_MATCH_RAD };
  // returns the conformed yaw, or null when the sample is left as it is
  function conform(agent, x, y, yaw) {
    let road, laneId;
    if (agent.movement_id && od.index.movements[agent.movement_id]) { road = od.index.movements[agent.movement_id].road; laneId = -1; }
    else if (agent.lane_id && od.index.lanes[agent.lane_id]) ({ road, lane: laneId } = od.index.lanes[agent.lane_id]);
    else return null;
    for (const zone of zonesOf(String(road))) {
      const pts = zone.lanes.get(laneId);
      if (!pts) continue;
      const dir = laneId > 0 ? Math.PI : 0;
      if (Math.abs(wrap(yaw - zone.ta - dir)) > YAW_MATCH_RAD && Math.abs(wrap(yaw - zone.tb - dir)) > YAW_MATCH_RAD) continue;
      let best = null, bestD = Infinity;
      for (const p of pts) { const d = Math.hypot(p.x - x, p.y - y); if (d < bestD) { bestD = d; best = p; } }
      if (bestD > best.width / 2 + LANE_FIT_TOL_M + zone.deviation) continue;
      const next = wrap(best.hdg + dir);
      const change = Math.abs(wrap(next - yaw));
      if (change > 1e-6) { stats.samples_changed++; stats.max_change_deg = Math.max(stats.max_change_deg, change * 180 / Math.PI); }
      return next;
    }
    return null;
  }
  return { conform, stats: () => ({ ...stats, max_change_deg: +stats.max_change_deg.toFixed(2) }) };
}
