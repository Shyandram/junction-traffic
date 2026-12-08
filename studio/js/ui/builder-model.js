// The road builder edits one plain object: the junction-user-scenario-v1 file (studio/builder/scenario.mjs). Everything here is
// a pure function over that object; edits (builder-edit.js) copy it, change the copy and call normalize() so that references
// between nodes, roads, junctions, demand entries and events stay consistent.
import { DEFAULT_LANE_TYPES } from "../../builder/vehicles.mjs";
import { bearing, boundsOf, polylineLength } from "./builder-geom.js";

export const SCENARIO_FORMAT = "junction-user-scenario-v1";
export const DEFAULT_ROAD = Object.freeze({ lanes: { forward: 1, backward: 1 }, allowed_types: [...DEFAULT_LANE_TYPES] });
export const MIN_ROAD_M = 1; // scenario validation rejects roads shorter than this

export function newScenario({ id = "scenario-1", name = "未命名場景" } = {}) {
  return { format: SCENARIO_FORMAT, id, name, nodes: [], roads: [], junctions: [],
    demand: { seed: 0, arrival: "poisson", entries: [] }, events: [], run: { duration_s: 120, engine: "cpp" } };
}

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}

export const clone = value => structuredClone(value);
export const nodeById = (doc, id) => doc.nodes.find(node => node.id === id);
export const roadById = (doc, id) => doc.roads.find(road => road.id === id);
export const junctionAt = (doc, node) => doc.junctions.find(junction => junction.node === node);

// Next unused id with a prefix: n1, n2, ... (ids are never reused within one document state, but undo may bring one back).
export function nextId(doc, prefix) {
  const used = new Set([...doc.nodes, ...doc.roads].map(row => row.id));
  for (let i = 1; ; i++) if (!used.has(`${prefix}${i}`)) return `${prefix}${i}`;
}

// Same rule as studio/builder/network.mjs: a two-way road is centred on its line, a one-way road is centred on its single lane band.
export function roadHalfWidth(road) {
  const { forward, backward } = road.lanes;
  const width = road.lane_width_m ?? 3.25;
  return forward && backward ? Math.max(forward, backward) * width : (forward || backward) * width / 2;
}

export function roadPoints(doc, road) {
  const a = nodeById(doc, road.from), b = nodeById(doc, road.to);
  return [[a.x, a.y], ...(road.via ?? []).map(p => [p[0], p[1]]), [b.x, b.y]];
}
export const roadLength = (doc, road) => polylineLength(roadPoints(doc, road));

// Arms at a node, ordered counter-clockwise by the bearing of the road's first segment leaving the node.
export function nodeArms(doc, nodeId) {
  const arms = [];
  for (const road of doc.roads) {
    const points = roadPoints(doc, road);
    if (road.from === nodeId) arms.push({ road: road.id, end: "from", bearing: bearing(points[0], points[1]), points });
    if (road.to === nodeId) arms.push({ road: road.id, end: "to", bearing: bearing(points.at(-1), points.at(-2)), points: points.toReversed() });
  }
  return arms.sort((a, b) => a.bearing - b.bearing || (a.road < b.road ? -1 : 1));
}
export const nodeDegree = (doc, nodeId) => doc.roads.reduce((n, road) => n + (road.from === nodeId) + (road.to === nodeId), 0);

export function drawingBounds(doc) {
  const points = doc.nodes.map(node => [node.x, node.y]);
  for (const road of doc.roads) points.push(...(road.via ?? []));
  return boundsOf(points);
}

export const defaultTurns = (index, count) => count === 1 ? ["left", "through", "right"] : index === 0 ? ["left", "through"] : index === count - 1 ? ["through", "right"] : ["through"];
// Turns of each lane in one direction (index 0 is next to the centre line), taken from the road or the compiler's default rule.
export function laneTurns(road, direction) {
  const count = road.lanes[direction];
  return road.turns?.[direction] ?? Array.from({ length: count }, (_, i) => defaultTurns(i, count));
}
// Turn options of the traffic that arrives at `node` on `roadId`: the lanes that end there.
export function approachTurns(doc, nodeId, roadId) {
  const road = roadById(doc, roadId);
  if (!road) return [];
  const direction = road.to === nodeId ? "forward" : road.from === nodeId ? "backward" : null;
  if (!direction) return [];
  const turns = new Set(laneTurns(road, direction).flat());
  return ["left", "through", "right"].filter(turn => turns.has(turn));
}

// Brings the document back to a state the scenario validator can accept, and says what it had to remove.
//   - roads whose nodes are gone are dropped; nodes with no road are dropped; node kind follows the degree
//   - junction settings stay only at nodes with two or more roads; road lists drop roads that no longer meet there
//   - demand entries stay only on end nodes; events and the ego stay only on roads that exist
export function normalize(doc) {
  const removed = { roads: [], nodes: [], junctions: [], entries: [], events: [], ego: false };
  const nodeIds = new Set(doc.nodes.map(node => node.id));
  const keptRoads = [];
  for (const road of doc.roads) (nodeIds.has(road.from) && nodeIds.has(road.to) && road.from !== road.to ? keptRoads : removed.roads).push(road);
  removed.roads = removed.roads.map(road => road.id);
  doc.roads = keptRoads;
  const degree = new Map();
  for (const road of doc.roads) for (const end of [road.from, road.to]) degree.set(end, (degree.get(end) ?? 0) + 1);
  for (const node of doc.nodes) if (!degree.get(node.id)) removed.nodes.push(node.id);
  doc.nodes = doc.nodes.filter(node => degree.get(node.id));
  for (const node of doc.nodes) node.kind = degree.get(node.id) === 1 ? "end" : "junction";

  const roadIds = new Set(doc.roads.map(road => road.id));
  const hasRoad = (nodeId, roadId) => doc.roads.some(road => road.id === roadId && (road.from === nodeId || road.to === nodeId));
  const keptJunctions = [];
  for (const junction of doc.junctions) {
    if ((degree.get(junction.node) ?? 0) < 2) { removed.junctions.push(junction.node); continue; }
    const control = junction.control;
    for (const key of ["major_roads", "yield_roads", "stop_roads"]) if (control[key]) {
      control[key] = control[key].filter(id => hasRoad(junction.node, id));
      if (!control[key].length) delete control[key];
    }
    const roleKey = { priority: "major_roads", yield: "yield_roads", stop: "stop_roads" }[control.type];
    if (roleKey && !control[roleKey]?.length) {
      // A control that names roads needs at least one; fall back to no control rather than leave an invalid file.
      junction.control = { type: "none" };
    }
    if (junction.corner_radii) {
      for (const key of Object.keys(junction.corner_radii)) if (!key.split("|").every(id => hasRoad(junction.node, id))) delete junction.corner_radii[key];
      if (!Object.keys(junction.corner_radii).length) delete junction.corner_radii;
    }
    if (junction.signal?.phases) {
      junction.signal.phases = junction.signal.phases.map(phase => ({ ...phase, movements: phase.movements.filter(sel => hasRoad(junction.node, sel.road)) }));
      if (!junction.signal.phases.length) delete junction.signal.phases;
    }
    keptJunctions.push(junction);
  }
  doc.junctions = keptJunctions;

  const ends = new Set(doc.nodes.filter(node => degree.get(node.id) === 1).map(node => node.id));
  const keepEntry = entry => ends.has(entry.node);
  removed.entries = doc.demand.entries.filter(entry => !keepEntry(entry)).map(entry => entry.id);
  doc.demand.entries = doc.demand.entries.filter(keepEntry);
  for (const entry of doc.demand.entries) if (entry.destinations) {
    const rest = Object.fromEntries(Object.entries(entry.destinations).filter(([id]) => nodeIds.has(id) && degree.get(id)));
    if (Object.keys(rest).length) entry.destinations = rest; else delete entry.destinations;
  }
  const eventOk = event => event.kind === "weather" || roadIds.has(event.road);
  removed.events = doc.events.filter(event => !eventOk(event)).map(event => event.id);
  doc.events = doc.events.filter(eventOk);
  if (doc.ego && (!roadIds.has(doc.ego.road) || !degree.get(doc.ego.destination))) { delete doc.ego; removed.ego = true; }
  return { doc, removed };
}

