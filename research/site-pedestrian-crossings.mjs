import { requireValid } from "./road-map.mjs";
import { inSiteExtent } from "./site-geometry.mjs";

const unrestricted = new Set([undefined, "yes", "designated", "permissive", "official"]);
const heightTolerance = 0.5;
const geometryTolerance = 1e-8;
const pedestrianHalfWidth = 0.25;

export function selectedSitePedestrianCrossings(ids, signalControllers, ways, nodes, roads, project, bound) {
  requireValid(Array.isArray(ids) && [...ids, ...signalControllers.keys()]
    .every(id => Number.isSafeInteger(id) && id > 0) && new Set([...ids, ...signalControllers.keys()]).size === ids.length + signalControllers.size,
    "Expected unique OSM pedestrian crossing way IDs");
  const selected = [];
  const byNode = new Map();
  if (!(ids.length || signalControllers.size)) return selected;
  for (const road of roads) for (const id of new Set(road.way.nodes)) {
    if (!byNode.has(id)) byNode.set(id, []);
    byNode.get(id).push(road);
  }
  const claimedNodes = new Set();
  for (const wayId of [...ids, ...signalControllers.keys()]) {
    const way = ways.get(wayId);
    const tags = way?.tags ?? {};
    const binding = signalControllers.get(wayId);
    const controllers = binding === undefined ? [] : [binding].flat().toSorted((a, b) => a - b);
    const hasSignal = binding !== undefined;
    const error = `Expected a connected ${hasSignal ? "signalized" : "unsignalized"} zebra for OSM way ${wayId}`;
    requireValid(!hasSignal || controllers.length > 0 && new Set(controllers).size === controllers.length &&
      controllers.every(id => Number.isSafeInteger(id) && id > 0), `Invalid signal controller list for OSM zebra ${wayId}`);
    requireValid(tags.highway === "footway" && tags.footway === "crossing" && Array.isArray(way.nodes) && way.nodes.length >= 3 &&
      way.nodes.every(id => nodes.has(id)) && unrestricted.has(tags.foot ?? tags.access) &&
      (tags["oneway:foot"] ?? tags.oneway ?? "no") === "no" &&
      [tags.layer, tags.level].every(value => value === undefined || value === "0") &&
      [tags.bridge, tags.tunnel, tags.area].every(value => value === undefined || value === "no") &&
      Object.keys(tags).every(key => !key.endsWith(":conditional")) &&
      tags.crossing !== "island" && tags["crossing:island"] !== "yes" &&
      (tags["crossing:signals"] === undefined || tags["crossing:signals"] === (hasSignal ? "yes" : "no")) &&
      (hasSignal || tags.crossing !== "traffic_signals"), error);
    const shared = way.nodes.filter(id => byNode.has(id));
    requireValid(shared.length > 0 && (hasSignal || shared.length === 1) && new Set(shared).size === shared.length &&
      shared[0] !== way.nodes[0] && shared.at(-1) !== way.nodes.at(-1), error);
    const parts = shared.map(node => {
      const roadsAtCenter = byNode.get(node);
      const control = nodes.get(node).tags ?? {};
      const signaled = control["crossing:signals"] ?? (control.crossing === "traffic_signals" ? "yes" : undefined);
      requireValid(roadsAtCenter.length === 1 && control.highway === "crossing" && signaled === (hasSignal ? "yes" : "no") &&
        (control.crossing === "zebra" || control["crossing:markings"] === "zebra") &&
        control.crossing !== "island" && control["crossing:island"] !== "yes" && !claimedNodes.has(node), error);
      const [road] = roadsAtCenter;
      requireValid(road.roadClass === "road" && road.layer === 0 && road.tags.junction === undefined &&
        road.way.nodes[0] !== node && road.way.nodes.at(-1) !== node &&
        road.way.nodes.filter(id => id === node).length === 1, error);
      return { node, roadId: road.way.id };
    });
    requireValid(new Set(parts.map(part => part.roadId)).size === parts.length, error);
    const path = way.nodes.map(id => [...project(nodes.get(id)).slice(0, 2), 0]);
    requireValid(path.every(point => inSiteExtent(point, bound)), error);
    for (const node of shared) claimedNodes.add(node);
    selected.push({ wayId, parts, controllers,
      from: `osm-walk:${way.nodes[0]}`, to: `osm-walk:${way.nodes.at(-1)}`, path });
  }
  return selected;
}

function intersectsAtGrade(first, second) {
  for (let i = 1; i < first.length; i++) {
    const [ax, ay, az] = first[i - 1], [bx, by, bz] = first[i];
    for (let j = 1; j < second.length; j++) {
      const [cx, cy, cz] = second[j - 1], [dx, dy, dz] = second[j];
      const ux = bx - ax, uy = by - ay, vx = dx - cx, vy = dy - cy;
      const determinant = ux * vy - uy * vx;
      if (Math.abs(determinant) <= geometryTolerance) continue;
      const sx = cx - ax, sy = cy - ay;
      const t = (sx * vy - sy * vx) / determinant;
      const s = (sx * uy - sy * ux) / determinant;
      if (t >= -geometryTolerance && t <= 1 + geometryTolerance && s >= -geometryTolerance && s <= 1 + geometryTolerance &&
          Math.abs(az + t * (bz - az) - cz - s * (dz - cz)) <= heightTolerance) return true;
    }
  }
  return false;
}

function insideRoadEnvelope([x, y, z], path, halfWidth) {
  return path.slice(1).some(([bx, by, bz], index) => {
    const [ax, ay, az] = path[index];
    const ux = bx - ax, uy = by - ay;
    const lengthSquared = ux * ux + uy * uy;
    if (lengthSquared === 0) return false;
    const t = Math.min(1, Math.max(0, ((x - ax) * ux + (y - ay) * uy) / lengthSquared));
    return Math.abs(z - az - t * (bz - az)) <= heightTolerance &&
      Math.hypot(x - ax - t * ux, y - ay - t * uy) <= halfWidth + pedestrianHalfWidth;
  });
}

function atRefugeHeight(a, b, z) {
  const dz = b[2] - a[2];
  if (dz === 0) return Math.abs(a[2] - z) <= heightTolerance
    ? [[a[0], a[1], z], [b[0], b[1], z]] : null;
  const low = (z - heightTolerance - a[2]) / dz, high = (z + heightTolerance - a[2]) / dz;
  const first = Math.max(0, Math.min(low, high)), last = Math.min(1, Math.max(low, high));
  return first <= last ? [first, last].map(t => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), z]) : null;
}

function pointToXYSegment([x, y], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / lengthSquared));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

export function retainSafeSiteRefuges(graph, lanes, movements, diagnose) {
  const refuges = graph?.links.filter(link => link.refuge_id !== undefined);
  if (!refuges?.length) return graph;
  const nodes = new Map(graph.nodes.map(row => [row.id, row.position_m]));
  const widths = new Map(lanes.map(row => [row.id, row.width_m]));
  const envelopes = [...lanes.map(row => ({ path: row.centerline_m, width: row.width_m })),
    ...movements.map(row => ({ path: row.path_m, width: Math.max(widths.get(row.incoming_lane_id), widths.get(row.outgoing_lane_id)) }))];
  const unsafe = new Set();
  const checked = new Set();
  for (const { from_node_id, to_node_id, refuge_id, source_osm_way_id } of refuges) {
    const key = JSON.stringify([refuge_id, ...[from_node_id, to_node_id].sort()]);
    if (checked.has(key) || unsafe.has(refuge_id)) continue;
    checked.add(key);
    const from = nodes.get(from_node_id), to = nodes.get(to_node_id);
    const hit = envelopes.some(({ path, width }) => path.slice(1).some((point, i) => {
      const segment = atRefugeHeight(path[i], point, from[2]);
      if (!segment) return false;
      const clearance = width / 2 + pedestrianHalfWidth;
      return intersectsAtGrade([from, to], segment) ||
        Math.min(pointToXYSegment(from, ...segment), pointToXYSegment(to, ...segment),
          pointToXYSegment(segment[0], from, to), pointToXYSegment(segment[1], from, to)) <= clearance;
    }));
    if (hit) {
      unsafe.add(refuge_id);
      diagnose("approximation", "osm_pedestrian_refuge_in_motor_envelope", { way_id: source_osm_way_id });
    }
  }
  if (!unsafe.size) return graph;
  graph.links = graph.links.filter(link => !unsafe.has(link.refuge_id));
  const used = new Set(graph.links.flatMap(link => [link.from_node_id, link.to_node_id]));
  graph.nodes = graph.nodes.filter(node => used.has(node.id));
  return graph.links.length ? graph : undefined;
}

export function bindSitePedestrianCrossings(selected, graph, lanes, network, diagnose) {
  const { movements, signal_groups: groups } = network;
  const nodes = new Set((graph?.nodes ?? []).map(row => row.id));
  const lanesById = new Map(lanes.map(row => [row.id, row]));
  return selected.map(({ wayId, parts, controllers, from, to, path }) => {
    requireValid(nodes.has(from) && nodes.has(to), `Missing sidewalk endpoints for OSM zebra ${wayId}`);
    const roadsAtCrossing = new Map(parts.map(({ node, roadId }) => [node, roadId]));
    const continuations = movements.filter(row => roadsAtCrossing.has(row.source_node_id));
    const conflicts = movements.filter(row => intersectsAtGrade(path, row.path_m));
    requireValid(new Set(continuations.map(row => row.source_node_id)).size === parts.length && conflicts.length === continuations.length &&
      conflicts.every(row => {
        const road = roadsAtCrossing.get(row.source_node_id);
        return road !== undefined && lanesById.get(row.incoming_lane_id).source_way_id === road &&
          lanesById.get(row.outgoing_lane_id).source_way_id === road;
      }) &&
      !lanes.some(row => intersectsAtGrade(path, row.centerline_m)), `Unresolved motor movement geometry for OSM zebra ${wayId}`);
    for (const end of [path[0], path.at(-1)]) {
      requireValid(!lanes.some(row => insideRoadEnvelope(end, row.centerline_m, row.width_m / 2)) &&
        !movements.some(row => insideRoadEnvelope(end, row.path_m,
          Math.max(lanesById.get(row.incoming_lane_id).width_m, lanesById.get(row.outgoing_lane_id).width_m) / 2)),
      `OSM zebra curb within motor lanes for way ${wayId}`);
    }
    const id = `osm-crosswalk:${wayId}`;
    const [controller] = controllers;
    let signal;
    if (controller !== undefined) {
      const covered = new Set();
      for (const control of controllers) {
        const controlled = new Set(groups.filter(group => group.source_node_id === control && !group.crossing_role)
          .flatMap(group => group.movement_ids));
        const adjacentLanes = new Set(movements.filter(move => controlled.has(move.id))
          .flatMap(move => [move.incoming_lane_id, move.outgoing_lane_id]));
        const adjacent = continuations.filter(move => adjacentLanes.has(move.incoming_lane_id) || adjacentLanes.has(move.outgoing_lane_id));
        requireValid(adjacent.length > 0, `Expected a directly connected signalized junction ${control} for OSM zebra ${wayId}`);
        for (const move of adjacent) covered.add(move.source_node_id);
      }
      requireValid(covered.size === parts.length, `Expected a directly connected signalized junction for every roadway at OSM zebra ${wayId}`);
      signal = `phase:walk:${wayId}`;
      groups.push({ id: signal, source_node_id: controller, movement_ids: [], stop_line_ids: [],
        crossing_role: "pedestrian" });
      diagnose("approximation", "osm_pedestrian_signal_timing_unverified", { way_id: wayId,
        ...(controllers.length === 1 ? { controller_node_id: controller } : { controller_node_ids: controllers }) });
    }
    graph.links.push({ id: `${id}:forward`, from_node_id: from, to_node_id: to, crosswalk_id: id, source_osm_way_id: wayId },
      { id: `${id}:reverse`, from_node_id: to, to_node_id: from, crosswalk_id: id, source_osm_way_id: wayId });
    const nodeIds = parts.map(part => part.node);
    diagnose("approximation", "osm_pedestrian_crossing_bound", { way_id: wayId,
      ...(nodeIds.length === 1 ? { node_id: nodeIds[0] } : { node_ids: nodeIds }) });
    return { id, path_m: path, conflict_movement_ids: conflicts.map(row => row.id), source_osm_way_id: wayId,
      ...(nodeIds.length === 1 ? { source_osm_node_id: nodeIds[0] } : { source_osm_node_ids: nodeIds }),
      ...(signal && { signal_group_id: signal, ...(controllers.length === 1 ? { source_signal_controller_node_id: controller } :
        { source_signal_controller_node_ids: controllers }) }) };
  });
}
