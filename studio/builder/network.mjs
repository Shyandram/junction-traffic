// Scenario roads and junctions -> lanes and junction movements (the lane graph half of map.json).
//
// Lanes: each road direction has `lanes.<direction>` lanes. Index 0 is the lane on the left of travel. On a two-way road
// the centre line is the median and lane i of a direction sits (i + 0.5) widths to the right of it (right-hand traffic); on a
// one-way road the lane group is centred on the road line. Lane ids are `<road>:f<i>` (forward) and `<road>:b<i>` (backward),
// stable across edits so a result can be coloured back onto the drawing lane by lane.
//
// Junctions: every node with two or more roads. Each road end is cut back by a setback S so that the corner arc of every
// turn fits between the two lane ends: an arc tangent to both lane centre lines needs a tangent length R*tan(|deflection|/2)
// on each side of the point where the lines meet. A turn movement is the lane end, a straight piece, the arc, a straight piece
// and the next lane start, so its end points are exactly the lane end points. If the arc does not fit (a bend inside the
// setback, say) the movement falls back to a straight line and a diagnostic says so.
import { dedupe, deflection, distance2, fillet, heading, lineMeeting, offsetPolyline, polylineLength, trimPolyline, withLinearZ } from "./geometry.mjs";

const THROUGH_LIMIT_RAD = 0.6; // |deflection| up to this is "through" (the OSM importer uses the same bound); beyond 2.5 rad is a U-turn
const U_TURN_RAD = 2.5;
const STRAIGHT_RAD = 0.0175; // below this the movement is a straight line
const TAPER_SETBACK_M = 5; // at a two-road node whose roads differ in lane layout (assumption)
const MIN_LANE_M = 2;
const MAX_GROWN_SETBACK_FRACTION = 0.4; // a corner may push a road end back by at most this share of the road length (assumption)

const fwdId = (road, i) => `${road}:f${i}`;
const bwdId = (road, i) => `${road}:b${i}`;

function roadPoints(road, nodes) {
  const a = nodes.get(road.from), b = nodes.get(road.to);
  const raw = dedupe([[a.x, a.y], ...road.via.map(p => [p[0], p[1]]), [b.x, b.y]]);
  return withLinearZ(raw, a.z, b.z);
}

function defaultTurns(index, count) {
  if (count === 1) return ["left", "through", "right"];
  if (index === 0) return ["left", "through"];
  if (index === count - 1) return ["through", "right"];
  return ["through"];
}

const halfWidth = road => road.lanes.forward && road.lanes.backward ? Math.max(road.lanes.forward, road.lanes.backward) * road.lane_width_m
  : (road.lanes.forward || road.lanes.backward) * road.lane_width_m / 2;

function laneOffset(road, direction, index) {
  const count = road.lanes[direction];
  const twoWay = road.lanes.forward > 0 && road.lanes.backward > 0;
  return twoWay ? -(index + 0.5) * road.lane_width_m : ((count - 1) / 2 - index) * road.lane_width_m;
}

export function buildNetwork(scenario) {
  const nodes = new Map(scenario.nodes.map(node => [node.id, node]));
  const roads = new Map(scenario.roads.map(road => [road.id, road]));
  const points = new Map(scenario.roads.map(road => [road.id, roadPoints(road, nodes)]));
  const junctionOf = new Map(scenario.junctions.map(junction => [junction.node, junction]));
  const diagnostics = [];
  const note = (level, code, path, message, extra = {}) => diagnostics.push({ level, code, path, message, ...extra });

  const armsAt = new Map();
  for (const road of scenario.roads) for (const end of ["from", "to"]) {
    if (!armsAt.has(road[end])) armsAt.set(road[end], []);
    armsAt.get(road[end]).push({ road: road.id, end, node: road[end] });
  }
  for (const arms of armsAt.values()) arms.sort((a, b) => a.road < b.road ? -1 : a.road > b.road ? 1 : a.end < b.end ? -1 : 1);

  const armKey = arm => `${arm.road}:${arm.end}`;
  const setbacks = new Map();
  for (const [node, arms] of armsAt) for (const arm of arms) {
    let value = 0;
    if (arms.length >= 3) value = Math.max(...arms.filter(other => other !== arm).map(other => halfWidth(roads.get(other.road)))) + roads.get(arm.road).lane_width_m / 2;
    else if (arms.length === 2) {
      const [a, b] = arms.map(row => roads.get(row.road));
      const same = a.lanes.forward + a.lanes.backward === b.lanes.forward + b.lanes.backward && a.lane_width_m === b.lane_width_m;
      value = same ? 0 : TAPER_SETBACK_M;
    }
    setbacks.set(armKey(arm), value);
  }

  const radiusFor = (node, roadA, roadB) => {
    const junction = junctionOf.get(node);
    return junction?.corner_radii?.[`${roadA}|${roadB}`] ?? junction?.corner_radii?.[`${roadB}|${roadA}`] ?? junction?.corner_radius_m ?? 8;
  };

  function build() {
    const lanes = [];
    const laneMap = new Map();
    for (const road of scenario.roads) {
      const ref = points.get(road.id);
      const trimFrom = setbacks.get(`${road.id}:from`), trimTo = setbacks.get(`${road.id}:to`);
      for (const direction of ["forward", "backward"]) {
        const count = road.lanes[direction];
        for (let index = 0; index < count; index++) {
          const forward = direction === "forward";
          const centre = trimPolyline(ref, trimFrom, trimTo);
          if (centre.length < 2 || polylineLength(centre) < MIN_LANE_M) {
            note("block", "road_too_short", `roads.${road.id}`, `道路 ${road.id} 太短，路口退縮之後車道不到 ${MIN_LANE_M} m`, { road: road.id });
            continue;
          }
          const travel = forward ? centre : centre.toReversed();
          const line = offsetPolyline(travel, laneOffset(road, direction, index)) ;
          const id = forward ? fwdId(road.id, index) : bwdId(road.id, index);
          const lane = { id, centerline_m: line.map(p => [p[0], p[1], p[2]]), successors: [], allowed_types: [...road.allowed_types], width_m: road.lane_width_m,
            ...(road.speed_limit_mps !== undefined && { speed_limit_mps: road.speed_limit_mps }),
            source_road_id: road.id, source_direction: direction, source_lane_index: index, source_lane_count: count,
            source_start_node: forward ? road.from : road.to, source_end_node: forward ? road.to : road.from };
          lanes.push(lane);
          laneMap.set(id, lane);
        }
      }
    }
    return { lanes, laneMap };
  }

  const turnsOf = (lane, road) => {
    const given = road.turns?.[lane.source_direction]?.[lane.source_lane_index];
    return given ?? defaultTurns(lane.source_lane_index, lane.source_lane_count);
  };

  let built, movements, growth;
  for (let pass = 0; pass < 4; pass++) {
    diagnostics.length = 0;
    built = build();
    movements = [];
    growth = new Map();
    for (const road of scenario.roads) if (road.lanes.forward + road.lanes.backward === 0) continue;
    const grow = (arm, needed) => {
      const key = armKey(arm);
      const cap = Math.max(setbacks.get(key) ?? 0, MAX_GROWN_SETBACK_FRACTION * polylineLength(points.get(arm.road)));
      growth.set(key, Math.min(cap, Math.max(growth.get(key) ?? 0, needed)));
    };
    for (const [node, arms] of armsAt) {
      if (arms.length < 2) continue;
      // lanes entering and leaving this node, grouped by arm
      const entering = new Map(), leaving = new Map();
      for (const arm of arms) {
        const road = roads.get(arm.road);
        const inDir = arm.end === "to" ? "forward" : "backward", outDir = arm.end === "to" ? "backward" : "forward";
        entering.set(armKey(arm), [...built.laneMap.values()].filter(l => l.source_road_id === road.id && l.source_direction === inDir).sort((a, b) => a.source_lane_index - b.source_lane_index));
        leaving.set(armKey(arm), [...built.laneMap.values()].filter(l => l.source_road_id === road.id && l.source_direction === outDir).sort((a, b) => a.source_lane_index - b.source_lane_index));
      }
      for (const from of arms) {
        const incoming = entering.get(armKey(from));
        for (const to of arms) {
          if (to === from) continue;
          const outgoing = leaving.get(armKey(to));
          if (!incoming.length || !outgoing.length) continue;
          const roadFrom = roads.get(from.road);
          const sampleIn = incoming[0].centerline_m, sampleOut = outgoing[0].centerline_m;
          const h0 = heading(...sampleIn.slice(-2)), h1 = heading(sampleOut[0], sampleOut[1]);
          const theta = deflection(h0, h1);
          if (Math.abs(theta) > U_TURN_RAD) continue;
          const turn = Math.abs(theta) <= THROUGH_LIMIT_RAD ? "through" : theta > 0 ? "left" : "right";
          const wanting = incoming.filter(lane => turnsOf(lane, roadFrom).includes(turn));
          wanting.forEach((lane, rank) => {
            let exit;
            if (turn === "through") exit = Math.min(lane.source_lane_index, outgoing.length - 1);
            else if (turn === "left") exit = Math.min(rank, outgoing.length - 1);
            else exit = Math.max(0, outgoing.length - 1 - rank);
            const target = outgoing[exit];
            if (!lane.allowed_types.some(type => target.allowed_types.includes(type))) return;
            const a = lane.centerline_m.at(-1), b = target.centerline_m[0];
            const ha = unit(lane.centerline_m.at(-2), a), hb = unit(b, target.centerline_m[1]);
            const radius = radiusFor(node, from.road, to.road);
            const straight = Math.abs(deflection(Math.atan2(ha[1], ha[0]), Math.atan2(hb[1], hb[0]))) < STRAIGHT_RAD;
            let path, kind = "straight", fit = null;
            if (!straight) {
              fit = fillet(a, ha, b, hb, radius);
              if (fit.ok) {
                path = withLinearZ(fit.path, a[2], b[2]);
                kind = "arc";
              } else {
                kind = fit.reason === "does_not_fit" ? "fallback" : "straight";
                const meeting = lineMeeting(a, ha, b, hb);
                if (meeting && fit.tangent !== undefined) {
                  grow(from, (setbacks.get(armKey(from)) ?? 0) + Math.max(0, fit.tangent - meeting.p));
                  grow(to, (setbacks.get(armKey(to)) ?? 0) + Math.max(0, fit.tangent - meeting.q));
                }
              }
            }
            if (!path) path = [a, b];
            const joint = distance2(a, b) < 1e-4 && arms.length === 2;
            lane.successors.push(target.id);
            if (joint) return;
            movements.push({ id: `mv:${lane.id}>${target.id}`, incoming_lane_id: lane.id, outgoing_lane_id: target.id,
              path_m: path.map(p => [p[0], p[1], p[2]]), source_node_id: node,
              _meta: { node, turn, from_road: from.road, to_road: to.road, radius, kind, deflection_rad: theta, ...(fit?.ok && { arc: { radius, centre: fit.centre, tangent: fit.tangent, arc_length: fit.arcLength } }) } });
            if (kind === "fallback") note("warn", "corner_fallback_straight", `junctions.${node}`,
              `路口 ${node}：${lane.id} 到 ${target.id} 的圓角（半徑 ${radius} m）放不下，改用直線`, { node, movement: `mv:${lane.id}>${target.id}`, flag: "red" });
          });
        }
      }
    }
    const changed = [...growth].filter(([key, value]) => value > (setbacks.get(key) ?? 0) + 1e-6);
    if (!changed.length) break;
    for (const [key, value] of changed) setbacks.set(key, value);
    if (pass === 3) note("warn", "setback_not_converged", "", "路口退縮距離沒有收斂，部分圓角改用直線", { flag: "red" });
  }
  return { lanes: built.lanes, movements, diagnostics, arms: armsAt, setbacks, roads, nodes, roadLine: id => points.get(id) };
}

function unit(a, b) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
}
