import { requireValid } from "./road-map.mjs";
import { clipSiteRoad } from "./site-geometry.mjs";

const publicAccess = new Set(["yes", "designated", "permissive", "official"]);
const openKerbs = new Set(["flush", "lowered"]);

function blocksFootway(tags = {}) {
  if (tags.foot !== undefined) return !publicAccess.has(tags.foot);
  if (tags.access !== undefined && !publicAccess.has(tags.access)) return true;
  return tags.barrier !== undefined && !(tags.barrier === "kerb" && openKerbs.has(tags.kerb));
}

export function importSitePedestrianNetwork(ways, nodes, roadNodeIds, project, bound, diagnose, selectedCrossings = new Set()) {
  const graph = { nodes: [], links: [] };
  const recorded = new Set();
  for (const way of ways) {
    const tags = way.tags ?? {};
    const { highway, footway, foot, access, layer, level, bridge, tunnel } = tags;
    if (highway !== "footway" && highway !== "pedestrian") continue;
    requireValid(Array.isArray(way.nodes) && way.nodes.length >= 2 && way.nodes.every(id => nodes.has(id)),
      `Missing pedestrian geometry in OSM way ${way.id}`);
    const vertices = way.nodes.map(id => ({ id, point: [...project(nodes.get(id)).slice(0, 2), 0] }));
    if (!clipSiteRoad(vertices, bound).length) continue;
    if (footway === "crossing" || tags.crossing !== undefined && tags.crossing !== "no") {
      if (!selectedCrossings.has(way.id)) diagnose("approximation", "osm_pedestrian_crossing_unbound", { way_id: way.id });
      continue;
    }
    const direction = tags["oneway:foot"] ?? tags.oneway ?? "no";
    if (tags.area === "yes" || tags.construction !== undefined ||
        [layer, level].some(value => value !== undefined && value !== "0") ||
        [bridge, tunnel].some(value => value !== undefined && value !== "no") ||
        !["yes", "no", "-1"].includes(direction) || ["foot", "access", "oneway:foot"].some(key => tags[`${key}:conditional`] !== undefined)) {
      diagnose("approximation", "osm_pedestrian_way_unsupported", { way_id: way.id });
      continue;
    }
    if (foot !== undefined || access !== undefined) {
      if (!publicAccess.has(foot ?? access)) continue;
    }
    for (let index = 1; index < vertices.length; index++) {
      const [piece] = clipSiteRoad(vertices.slice(index - 1, index + 1), bound);
      if (!piece) continue;
      if (piece.some(({ id }) => id !== null && (roadNodeIds.has(id) || nodes.get(id).tags?.highway === "crossing"))) {
        diagnose("approximation", "osm_pedestrian_road_connection_unbound", { way_id: way.id, segment_index: index - 1 });
        continue;
      }
      if (piece.some(({ id }) => id !== null && blocksFootway(nodes.get(id).tags))) continue;
      const key = `osm-walk:${way.id}:${index - 1}`;
      const [from, to] = piece.map(({ id, point }, side) => {
        const nodeId = id === null ? `${key}:boundary:${side}` : `osm-walk:${id}`;
        if (!recorded.has(nodeId)) {
          recorded.add(nodeId);
          graph.nodes.push({ id: nodeId, position_m: point, ...(id !== null && { source_osm_node_id: id }) });
        }
        return nodeId;
      });
      const source = { source_osm_way_id: way.id, ...(footway === "traffic_island" && { refuge_id: `osm-refuge:${way.id}` }) };
      if (direction !== "-1") graph.links.push({ id: `${key}:forward`, from_node_id: from, to_node_id: to, ...source });
      if (direction !== "yes") graph.links.push({ id: `${key}:reverse`, from_node_id: to, to_node_id: from, ...source });
    }
  }
  return graph.links.length ? graph : undefined;
}
