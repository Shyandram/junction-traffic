import { indexIds, isId, isRecord, isVector, requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const distance = (a, b) => Math.hypot(...a.map((value, axis) => value - b[axis]));

export function compilePedestrianNetwork(graph, crosswalkSpecs = []) {
  requireValid(isRecord(graph), "Expected a pedestrian network");
  indexIds(graph.nodes, "pedestrian node");
  indexIds(graph.links, "pedestrian link");
  const nodes = new Map(graph.nodes.map(row => [row.id, row]));
  const links = new Map(graph.links.map(row => [row.id, row]));
  const outgoing = new Map([...nodes.keys()].map(id => [id, []]));
  const costs = new Map();
  const paths = new Map();
  const crossingSteps = new Map();
  const crossingRefuges = new Map();
  const crosswalks = new Map(crosswalkSpecs.map(row => [row.id, row]));
  const refugeRows = graph.refuges === undefined ? [] : graph.refuges;
  indexIds(refugeRows, "pedestrian refuge");
  const refugeCapacities = new Map();
  for (const { id, capacity } of refugeRows) {
    requireValid(Number.isSafeInteger(capacity) && capacity > 0, `Invalid pedestrian refuge capacity for ${id}`);
    refugeCapacities.set(id, capacity);
  }
  const finiteRefugeAtNode = new Map();
  const linkedRefuges = new Set();
  for (const link of links.values()) {
    if (!refugeCapacities.has(link.refuge_id)) continue;
    linkedRefuges.add(link.refuge_id);
    for (const node of [link.from_node_id, link.to_node_id]) {
      requireValid(!finiteRefugeAtNode.has(node) || finiteRefugeAtNode.get(node) === link.refuge_id,
        `Overlapping capacity-limited refuges at pedestrian node ${node}`);
      finiteRefugeAtNode.set(node, link.refuge_id);
    }
  }
  for (const id of refugeCapacities.keys()) requireValid(linkedRefuges.has(id), `Unknown pedestrian refuge ${id}`);
  for (const node of nodes.values()) requireValid(isVector(node.position_m), `Invalid pedestrian node position ${node.id}`);
  for (const link of links.values()) {
    const { id, from_node_id: from, to_node_id: to, refuge_id: refuge } = link;
    requireValid(nodes.has(from) && nodes.has(to) && from !== to, `Invalid pedestrian link endpoints for ${id}`);
    requireValid(refuge === undefined || isId(refuge) && link.crosswalk_id === undefined,
      `Invalid pedestrian link refuge for ${id}`);
    const begin = nodes.get(from).position_m, end = nodes.get(to).position_m;
    let path = link.path_m ?? [begin, end];
    if (link.crosswalk_id !== undefined) {
      const crossing = crosswalks.get(link.crosswalk_id);
      requireValid(crossing && Array.isArray(crossing.path_m) && crossing.path_m.length >= 2 &&
        crossing.path_m.every(isVector) && link.path_m === undefined, `Invalid pedestrian link crosswalk ${id}`);
      requireValid((crossing.pedestrian_flow?.columns ?? 1) === 1, `Routed crosswalk ${crossing.id} needs one centerline column`);
      const forward = crossing.path_m;
      const direction = distance(begin, forward[0]) === 0 && distance(end, forward.at(-1)) === 0 ? 1 : -1;
      path = direction === 1 ? forward : forward.toReversed();
      requireValid(distance(begin, path[0]) === 0 && distance(end, path.at(-1)) === 0,
        `Pedestrian link ${id} does not match crosswalk endpoints`);
      const entryRefuge = finiteRefugeAtNode.get(from), destinationRefuge = finiteRefugeAtNode.get(to);
      requireValid(!entryRefuge || !destinationRefuge || entryRefuge === destinationRefuge,
        `Crosswalk ${crossing.id} directly connects two capacity-limited refuges`);
      if (refugeCapacities.size) {
        const ordered = direction === 1 ? [entryRefuge, destinationRefuge] : [destinationRefuge, entryRefuge];
        const before = crossingRefuges.get(crossing.id);
        requireValid(!before || before[0] === ordered[0] && before[1] === ordered[1],
          `Inconsistent refuge endpoints on crosswalk ${crossing.id}`);
        crossingRefuges.set(crossing.id, ordered);
      }
      crossingSteps.set(id, { crosswalkId: crossing.id, direction, entryRefuge, destinationRefuge });
    }
    requireValid(Array.isArray(path) && path.length >= 2 && path.every(isVector) &&
      distance(begin, path[0]) === 0 && distance(end, path.at(-1)) === 0, `Invalid pedestrian link path for ${id}`);
    const length = path.slice(1).reduce((sum, point, index) => sum + distance(path[index], point), 0);
    requireValid(Number.isFinite(length) && length > 0, `Invalid pedestrian link length for ${id}`);
    costs.set(id, length);
    paths.set(id, path);
    outgoing.get(from).push(id);
  }
  for (const ids of outgoing.values()) ids.sort();
  const build = compileRoutes({ movements: [], lanes: [...links.values()].map(({ id, to_node_id }) => ({ id,
    centerline_m: paths.get(id), successors: outgoing.get(to_node_id) })) });
  const cache = new Map();

  function itinerary(ids) {
    const route = build(ids);
    if (!refugeCapacities.size && !ids.some(id => crossingSteps.has(id))) return { ...route, stages: [{ route }] };
    const stages = [];
    let sidewalk = [];
    let sidewalkRefuge;
    function finishSidewalk() {
      if (sidewalk.length) stages.push({ route: build(sidewalk), ...(sidewalkRefuge && { entryRefuge: sidewalkRefuge }) });
      sidewalk = [];
      sidewalkRefuge = undefined;
    }
    for (const [index, id] of ids.entries()) {
      const crossing = crossingSteps.get(id);
      if (!crossing) {
        const refuge = links.get(id).refuge_id;
        const finite = refugeCapacities.has(refuge) ? refuge : undefined;
        if (finite !== sidewalkRefuge) finishSidewalk();
        sidewalkRefuge = finite;
        sidewalk.push(id);
        continue;
      }
      finishSidewalk();
      const refugeId = crossing.entryRefuge ?? links.get(ids[index - 1])?.refuge_id;
      stages.push(refugeId ? { ...crossing, refugeId } : crossing);
    }
    finishSidewalk();
    return { ...route, stages };
  }

  function findRoute(from, to) {
    requireValid(nodes.has(from) && nodes.has(to) && from !== to, "Invalid pedestrian trip endpoints");
    const cacheKey = JSON.stringify([from, to]);
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    const frontier = new Map([[from, 0]]);
    const distances = new Map(frontier);
    const predecessors = new Map();
    while (frontier.size) {
      let node, best = Infinity;
      for (const [candidate, cost] of frontier) {
        if (cost < best || (cost === best && candidate < node)) [node, best] = [candidate, cost];
      }
      frontier.delete(node);
      if (node === to) {
        const ids = [];
        for (let cursor = to; cursor !== from;) {
          const id = predecessors.get(cursor);
          ids.push(id);
          cursor = links.get(id).from_node_id;
        }
        const route = itinerary(ids.reverse());
        cache.set(cacheKey, route);
        return route;
      }
      for (const id of outgoing.get(node)) {
        const next = links.get(id).to_node_id, cost = best + costs.get(id);
        if (cost >= (distances.get(next) ?? Infinity)) continue;
        distances.set(next, cost);
        frontier.set(next, cost);
        predecessors.set(next, id);
      }
    }
    cache.set(cacheKey, null);
    return null;
  }
  function refugesForCrosswalk(id, direction) {
    const pair = crossingRefuges.get(id);
    if (!pair) return {};
    const [entryRefuge, destinationRefuge] = direction === 1 ? pair : pair.toReversed();
    return { entryRefuge, destinationRefuge };
  }
  return { findRoute, refugeCapacities, refugesForCrosswalk, refugeForLink: id => links.get(id)?.refuge_id };
}
