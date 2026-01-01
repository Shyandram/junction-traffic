// Synthetic, seeded SUMO demand that crosses the core's detail zone.
// Trips start on fringe edges outside the zone and end on fringe edges
// outside it; SUMO routes them itself at insertion (fromTo routing).
// This demand is not calibrated; it only exercises the boundary exchange.

import { corridorVehicleFootprint } from "../research/corridor-world.mjs";
import { clipSiteRoad } from "../research/site-geometry.mjs";
import { allowsVehicleClass } from "./sumo-net.mjs";

export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const inZone = ([x, y], half) => Math.abs(x) <= half && Math.abs(y) <= half;

/** Normal-edge graph for one vehicle class. */
function edgeGraph(network, vClass) {
  const usable = new Set([...network.edges.values()].filter(edge => edge.function === "normal" &&
    edge.lanes.some(id => allowsVehicleClass(network.lanes.get(id), vClass))).map(edge => edge.id));
  const next = new Map([...usable].map(id => [id, new Set()]));
  const incoming = new Map([...usable].map(id => [id, 0]));
  for (const { from, to, fromLane, toLane } of network.connections) {
    if (!usable.has(from) || !usable.has(to)) continue;
    const a = network.lanes.get(`${from}_${fromLane}`), b = network.lanes.get(`${to}_${toLane}`);
    if (!a || !b || !allowsVehicleClass(a, vClass) || !allowsVehicleClass(b, vClass)) continue;
    if (!next.get(from).has(to)) incoming.set(to, incoming.get(to) + 1);
    next.get(from).add(to);
  }
  return { usable, next, incoming };
}

function travelTime(network, edgeId) {
  const lane = network.lanes.get(network.edges.get(edgeId).lanes[0]);
  return lane.length / Math.max(lane.speed, 1);
}

function shortestPaths(network, graph, source) {
  const cost = new Map([[source, travelTime(network, source)]]);
  const previous = new Map([[source, null]]);
  const open = [source];
  while (open.length) {
    open.sort((a, b) => cost.get(a) - cost.get(b) || a.localeCompare(b));
    const edge = open.shift();
    for (const next of [...graph.next.get(edge)].sort()) {
      const value = cost.get(edge) + travelTime(network, next);
      if (value < (cost.get(next) ?? Infinity)) {
        if (!cost.has(next)) open.push(next);
        cost.set(next, value);
        previous.set(next, edge);
      }
    }
  }
  return previous;
}

const pathTo = (previous, target) => {
  if (!previous.has(target)) return null;
  const path = [];
  for (let edge = target; edge !== null; edge = previous.get(edge)) path.push(edge);
  return path.reverse();
};

/**
 * Candidate origin–destination pairs whose shortest path enters the zone from outside.
 * Weight favours multi-lane, higher-priority roads; parking aisles and alleys get little demand.
 */
export function zonePairs(network, { half, vClass = "passenger", explicitPaths = false }) {
  const graph = edgeGraph(network, vClass);
  const edge = id => network.edges.get(id);
  const shapeOf = id => network.lanes.get(edge(id).lanes[0]).shape;
  const intersects = new Set([...graph.usable].filter(id => explicitPaths
    ? clipSiteRoad(shapeOf(id).map(point => ({ point })), half).length > 0
    : shapeOf(id).some(point => inZone(point, half))));
  const sources = [...graph.usable].filter(id => graph.incoming.get(id) === 0 && !inZone(shapeOf(id)[0], half)).sort();
  const sinks = [...graph.usable].filter(id => graph.next.get(id).size === 0 && !inZone(shapeOf(id).at(-1), half)).sort();
  const weightOf = id => {
    const type = edge(id).type ?? "";
    const lanes = edge(id).lanes.length;
    const factor = type.includes("service") ? 0.1 : type.includes("primary") ? 3 : type.includes("residential") ? 0.5 : 1;
    return lanes * factor;
  };
  const pairs = [];
  for (const source of sources) {
    const previous = shortestPaths(network, graph, source);
    for (const sink of sinks) {
      const path = pathTo(previous, sink);
      if (!path || path.length < 2) continue;
      if (!path.some(id => intersects.has(id))) continue;
      pairs.push({ from: source, to: sink, path, weight: weightOf(source) * weightOf(sink) });
    }
  }
  return { sources, sinks, pairs };
}

export const VEHICLE_TYPES = {
  car: { vClass: "passenger", core: "car" },
  motorcycle: { vClass: "motorcycle", core: "motorcycle" },
};

/** Poisson departures over [0, duration_s) at `per_hour`, motorcycles at `motorcycle_share`. */
export function createTrips(network, { half, seed = 42, per_hour = 600, duration_s = 900, motorcycle_share = 0.35, explicitPaths = false }) {
  const random = mulberry32(seed);
  const byClass = {
    car: zonePairs(network, { half, vClass: "passenger", explicitPaths }),
    motorcycle: zonePairs(network, { half, vClass: "motorcycle", explicitPaths }),
  };
  if ((motorcycle_share < 1 && !byClass.car.pairs.length) || (motorcycle_share > 0 && !byClass.motorcycle.pairs.length)) {
    throw new Error("No through route for a requested vehicle type in the selected area");
  }
  const pick = pairs => {
    const total = pairs.reduce((sum, pair) => sum + pair.weight, 0);
    let target = random() * total;
    for (const pair of pairs) if ((target -= pair.weight) <= 0) return pair;
    return pairs.at(-1);
  };
  const trips = [];
  let time = 0;
  for (let index = 0; ; index++) {
    time += -Math.log(1 - random()) * 3600 / per_hour;
    if (time >= duration_s) break;
    const type = random() < motorcycle_share ? "motorcycle" : "car";
    const pair = pick(byClass[type].pairs);
    trips.push({ id: `t${index}`, type, depart: Math.round(time * 10) / 10, from: pair.from, to: pair.to,
      ...(explicitPaths && { path: pair.path }) });
  }
  return { trips, pairs: { car: byClass.car.pairs.length, motorcycle: byClass.motorcycle.pairs.length },
    sources: byClass.car.sources.length, sinks: byClass.car.sinks.length };
}

/**
 * SUMO vehicle types with the core's body footprint (SUMO's defaults are 5.0 × 1.8 m cars and 2.2 × 0.9 m
 * motorcycles; the core uses 4.5 × 1.85 m and 1.9 × 0.7 m, close to Taiwan's common sedans and scooters).
 * Heights and driving parameters stay at SUMO's defaults.
 */
export function vehicleTypesXml() {
  return ["car", "motorcycle"].map(type => {
    const { length_m, width_m } = corridorVehicleFootprint(type);
    return `  <vType id="${type}" vClass="${VEHICLE_TYPES[type].vClass}" length="${length_m}" width="${width_m}"/>`;
  });
}

export function tripsXml(trips) {
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', "<routes>", ...vehicleTypesXml()];
  for (const trip of trips) {
    const attributes = `id="${trip.id}" type="${trip.type}" depart="${trip.depart.toFixed(1)}"`;
    const insertion = 'departLane="best" departSpeed="max"';
    if (trip.path) lines.push(`  <vehicle ${attributes} ${insertion}><route edges="${trip.path.join(" ")}"/></vehicle>`);
    else lines.push(`  <trip ${attributes} from="${trip.from}" to="${trip.to}" ${insertion}/>`);
  }
  lines.push("</routes>", "");
  return lines.join("\n");
}
