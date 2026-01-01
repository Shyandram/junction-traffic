import { inSiteExtent, roadLength, trimRoad } from "./site-geometry.mjs";

const TAPER_M = 10;
const SETBACK_M = 14;
const EXIT_CLEARANCE_M = 12;
const MIN_APPROACH_M = 38;
const sameLevel = (a, b) => Math.abs(a[2] - b[2]) <= 0.05;
const taggedControl = tags => tags && (["traffic_signals", "stop", "give_way", "passing_place", "crossing"].includes(tags.highway) ||
  tags.railway || tags.barrier || tags.traffic_sign || tags.crossing || tags["traffic_signals:direction"]);

function portal(id, shared, connected, topology) {
  const approaches = topology.incoming.get(id) ?? [];
  const exits = topology.outgoing.get(id) ?? [];
  if (connected?.size !== 2 || approaches.length !== 1 || exits.length !== 1 || topology.arms.get(id)?.length !== 1) return null;
  const [entry] = approaches;
  const [exit] = exits;
  if (entry.segment !== exit.segment || !connected.has(entry.segment.road.way.id) || !connected.has(shared) ||
      entry.segment.road.crossSection || entry.segment.road.roadClass === "tunnel" ||
      entry.segment.road.layer !== 0 || entry.segment.road.tags.junction ||
      entry.lane.successors.length || Math.min(roadLength(entry.lane.centerline_m), roadLength(exit.lane.centerline_m)) < MIN_APPROACH_M) return null;
  return { entry: entry.lane, exit: exit.lane, segment: entry.segment };
}

function facing(a, b, c, d) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const ux = d[0] - c[0], uy = d[1] - c[1];
  return (dx * ux + dy * uy) >= 0.90 * Math.hypot(dx, dy) * Math.hypot(ux, uy);
}

function accessible(input, output, allowed) {
  const common = input.allowed_types.filter(type => output.allowed_types.includes(type));
  return common.includes("car") && common.every(type => allowed.includes(type));
}

export function connectSharedSiteRoads(sharedRoads, { ways, nodes, relations, projected, bound, topology, network, vertical, diagnose }) {
  if (!sharedRoads.length) return [];
  const incidence = new Map(sharedRoads.flatMap(road => road.way.nodes).map(id => [id, new Set()]));
  for (const way of ways.values()) {
    for (const id of Array.isArray(way.nodes) ? way.nodes : []) incidence.get(id)?.add(way.id);
  }
  const restrictedWays = new Set(), restrictedNodes = new Set();
  for (const relation of relations.values()) {
    if (!relation.tags?.type?.startsWith("restriction")) continue;
    for (const member of Array.isArray(relation.members) ? relation.members : []) {
      if (member?.type === "way") restrictedWays.add(member.ref);
      if (member?.type === "node") restrictedNodes.add(member.ref);
    }
  }
  const sections = [];
  for (const road of sharedRoads) {
    const result = connect(road);
    if (typeof result === "string") {
      diagnose("approximation", "shared_single_lane_omitted", { way_id: road.way.id, cause: result });
      if (road.alternating) diagnose("blocking", "variable_oneway", { way_id: road.way.id });
    } else {
      sections.push(result);
      diagnose("approximation", "shared_single_lane_controls_unverified", { way_id: road.way.id, section_id: result.id });
    }
  }
  return sections;

  function connect(road) {
    const { way, tags } = road;
    const ids = way.nodes;
    const [first, last] = [ids[0], ids.at(-1)];
    const width = /^(\d+(?:\.\d+)?)\s*m?$/.exec(tags.width ?? "");
    const widthM = width ? Number(width[1]) : 0;
    if (widthM < 2.65 || widthM > 4.2) return "unresolved_width";
    if (road.roadClass === "tunnel" || tags.junction || tags["lanes:both_ways"] ||
        Object.keys(tags).some(key => key.includes("conditional") ||
          /^(?:turn:|change:|traffic_sign|priority|maxspeed:|maxweight|maxwidth|maxheight)/.test(key))) return "unresolved_controls";
    if (restrictedWays.has(way.id) || ids.some(id => restrictedNodes.has(id) || taggedControl(nodes.get(id).tags))) return "unresolved_controls";
    if (new Set(ids).size !== ids.length || ids.slice(1, -1).some(id => incidence.get(id).size > 1)) return "branch_or_repeated_node";
    const points = ids.map(id => projected.get(id));
    if (points.some(point => !inSiteExtent(point, bound))) return "cropped_section";
    const a = portal(first, way.id, incidence.get(first), topology);
    const b = portal(last, way.id, incidence.get(last), topology);
    if (!a || !b || a.segment === b.segment || restrictedWays.has(a.entry.source_way_id) || restrictedWays.has(b.entry.source_way_id)) {
      return "unsupported_portal";
    }
    if (!accessible(a.entry, b.exit, road.allowed.forward) || !accessible(b.entry, a.exit, road.allowed.backward)) return "incompatible_access";
    const taper = ({ entry, exit }) => ({ approach: trimRoad(entry.centerline_m, 0, TAPER_M), departure: trimRoad(exit.centerline_m, TAPER_M, 0) });
    const from = taper(a), to = taper(b);
    if (!facing(from.approach.at(-2), from.approach.at(-1), points[0], points[1]) ||
        !facing(points.at(-2), points.at(-1), to.departure[0], to.departure[1])) return "sharp_portal";
    const length = roadLength(points);
    if (length < 3 || length > 180 || points.slice(1).some((p, i) => roadLength([points[i], p]) < 0.02)) return "unsupported_length";
    if (points.slice(1).some((point, i) => !facing(points[i], point, points[0], points.at(-1)))) return "unsupported_alignment";

    const startZ = a.entry.centerline_m.at(-1)[2], endZ = b.entry.centerline_m.at(-1)[2];
    if (!sameLevel(a.entry.centerline_m.at(-1), a.exit.centerline_m[0]) || !sameLevel(b.entry.centerline_m.at(-1), b.exit.centerline_m[0])) {
      return "grade_seam";
    }
    const profile = vertical.profiles.get(way.id);
    if (profile && (Math.abs(profile.heights.get(first) - startZ) > 0.05 || Math.abs(profile.heights.get(last) - endZ) > 0.05)) return "grade_seam";
    let station = 0;
    const path = points.map(([x, y], i) => {
      if (i > 0) station += roadLength([points[i - 1], points[i]]);
      const z = i === 0 ? startZ : i === points.length - 1 ? endZ : profile?.heights.get(ids[i]) ?? (startZ + (endZ - startZ) * station / length);
      return [x, y, z];
    });
    if (path.slice(1).some((p, i) => Math.abs(p[2] - path[i][2]) > 0.20 * roadLength([path[i], p]))) return "unsupported_grade";

    a.entry.centerline_m = [...from.approach, path[0]];
    a.exit.centerline_m = [path[0], ...from.departure];
    b.entry.centerline_m = [...to.approach, path.at(-1)];
    b.exit.centerline_m = [path.at(-1), ...to.departure];
    const id = `osm-shared:${way.id}`;
    const movements = [[a.entry, b.exit, path, "forward"], [b.entry, a.exit, path.toReversed(), "backward"]]
      .map(([input, output, path_m, direction]) => {
        input.successors.push(output.id);
        return { id: `${id}:${direction}`, incoming_lane_id: input.id, outgoing_lane_id: output.id, path_m, width_m: widthM,
          road_class: road.roadClass, speed_limit_mps: Math.min(road.speed_mps ?? 6, 8),
          source_osm_way_id: way.id, ...(profile && { vertical_profile_source_ids: profile.source_ids }) };
      });
    network.movements.push(...movements);
    return { id, movement_ids: movements.map(move => move.id), control_source: "uncontrolled",
      approach_distance_m: 25, yield_setback_m: SETBACK_M, exit_clearance_m: EXIT_CLEARANCE_M, clearance_ticks: 2 };
  }
}
