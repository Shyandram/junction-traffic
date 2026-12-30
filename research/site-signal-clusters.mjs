// One signalised junction mapped as several OSM nodes.
//
// OSM puts highway=traffic_signals (with traffic_signals:direction) at the stop line of each approach, and a divided road crosses
// in one node per carriageway. Taken node by node that is up to six junctions, each with its own setback, stop lines and phases:
// vehicles stop 5 m short of the mapped line and again between the carriageways. Here those nodes become one junction: approaches
// end at their mapped stop line, exits start behind the opposite one, and the short road pieces between the nodes are only used to
// find which exits an approach can reach.
import { roadLength } from "./site-geometry.mjs";

const STUB_MAX_M = 40;    // from a mapped stop line to the crossing (assumed; longer pieces are roads of their own)
const LINK_MAX_M = 30;    // between the carriageways of one divided road (assumed)
const STOP_SETBACK_M = 0.5; // the same as at mapped stop and give-way signs

const SHARP_RAD = 2.5; // no single turn is sharper (site-osm chooseExitLane)

const headingOf = (points, end) => { const [a, b] = end ? points.slice(-2) : points; return Math.atan2(b[1] - a[1], b[0] - a[0]); };
const travelPoints = (segment, direction) => direction === "forward" ? segment.points : segment.points.toReversed();
export const turnBetween = (from, to) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
// Two one-way roads are carriageways of one road: same name or ref; without either on both, the same class.
const sameRoad = ({ tags: a }, { tags: b }) => a.name || a.ref || b.name || b.ref
  ? Boolean(a.name && a.name === b.name || a.ref && a.ref === b.ref) : a.highway === b.highway;

// Travel direction ("forward"/"backward") a two-armed signal node controls on its road, or null when the map does not say.
export function signalDirection(node, road) {
  if (node?.tags?.highway !== "traffic_signals") return null;
  const tag = node.tags["traffic_signals:direction"];
  if (tag === "forward" || tag === "backward") return road[tag] > 0 ? tag : null;
  if (tag !== undefined && tag !== "both") return null;
  return tag === undefined && !road.bidirectional ? (road.forward ? "forward" : "backward") : null;
}

// The direction a signal node between two road pieces controls, or null. Roads are often split into two OSM ways at the stop line;
// "forward" then only has one meaning when both ways are drawn the same way through the node.
export function directedSignal(id, arms, nodes) {
  if (arms?.length !== 2) return null;
  const [a, b] = arms;
  if (!(a.last === id && b.first === id || a.first === id && b.last === id)) return null;
  const direction = signalDirection(nodes.get(id), a.road);
  return direction === signalDirection(nodes.get(id), b.road) ? direction : null;
}

const travels = (segment, direction) => segment.road[direction] > 0 && segment.road.allowed[direction].length > 0;
const endNode = (segment, direction) => direction === "forward" ? segment.last : segment.first;
const startNode = (segment, direction) => direction === "forward" ? segment.first : segment.last;

// segments: site-osm road pieces. heldNodes: nodes whose turn rules need their own lane ends. splitNodes: crossing nodes with their
// own walking phase. Returns { junctionOf: node -> junction id, inside: Set(segment), junctions: Map(id -> { nodes, stops, pieces }) }.
// viaRules: the node lists of each via-way turn rule's via ways. crossingFrom(segment, node): metres from that end of a
// piece to a painted crossing on it, Infinity without one. room: the shortest of those that a car can wait in.
export function signalClusters(segments, nodes, { heldNodes = new Set(), viaRules = [], crossingFrom = () => Infinity, room = 0, splitNodes = new Set(), diagnose = () => {} } = {}) {
  const arms = new Map();
  for (const segment of segments) for (const id of [segment.first, segment.last]) arms.set(id, [...(arms.get(id) ?? []), segment]);
  const flat = segment => segment.road.roadClass === "road" && segment.road.layer === 0;
  // A signal mapped on the crossing node itself, with no direction, says that junction is signalised, not where cars stop.
  // Two of them a short piece apart are one junction (Hsinchu station: 5 nodes, and cars waited for green in its middle).
  // A stop line separately mapped with its direction on a road inside (above) stays a stop of its own.
  const atCentre = id => nodes.get(id)?.tags?.highway === "traffic_signals" && nodes.get(id).tags["traffic_signals:direction"] === undefined &&
    arms.get(id).length >= 3;
  // The same tag on a road a short piece before such a junction is where that approach stops (Hsinchu 中華路: 14 m
  // before it, and cars stopped again between the two).
  const before = (id, pair) => {
    const tags = nodes.get(id)?.tags;
    if (tags?.highway !== "traffic_signals" || tags["traffic_signals:direction"] !== undefined || pair.length !== 2) return null;
    const near = pair.filter(segment => atCentre(segment.first === id ? segment.last : segment.first) && roadLength(segment.points) <= LINK_MAX_M);
    return near.length === 1 ? near[0].first === id ? "forward" : "backward" : null;
  };
  const stubs = [];
  for (const [id, pair] of arms) {
    const direction = directedSignal(id, pair, nodes) ?? before(id, pair);
    if (!direction) continue;
    // From the stop line to the crossing, on through nodes where the road only changes from one OSM way to the next.
    const stub = [];
    let centre = id, length = 0, from = null;
    do {
      const segment = arms.get(centre).find(arm => from ? arm !== from : startNode(arm, direction) === id);
      const way = segment && (segment.first === centre ? "forward" : "backward");
      if (!segment || !travels(segment, way) || !flat(segment) || centre !== id && nodes.get(centre)?.tags?.highway === "traffic_signals") { length = Infinity; break; }
      stub.push({ segment, direction: way });
      length += roadLength(segment.points);
      centre = endNode(segment, way);
      from = segment;
    } while (arms.get(centre).length === 2 && centre !== id && length <= STUB_MAX_M);
    if (length > STUB_MAX_M || centre === id || arms.get(centre).length < 3) continue;
    stubs.push({ stop: id, centre, stub });
  }
  const served = Map.groupBy(stubs, row => row.centre);
  // The same where the crossing of a tagged junction leaves no car room behind it after the next junction (place A05,
  // 民光東路: 7 m): a car cannot wait there, so that junction is part of this one.
  const plain = id => arms.get(id).length >= 3 && !["traffic_signals", "stop", "give_way"].includes(nodes.get(id)?.tags?.highway);
  const between = segments.filter(segment => segment.first !== segment.last && flat(segment) && roadLength(segment.points) <= LINK_MAX_M &&
    [[segment.first, segment.last], [segment.last, segment.first]].some(([signal, other]) =>
      atCentre(signal) && (atCentre(other) || plain(other) && crossingFrom(segment, other) < room)));
  for (const { first, last } of between) for (const id of [first, last]) if (!served.has(id)) served.set(id, []);
  const parent = new Map([...served.keys()].map(id => [id, id]));
  const root = id => { while (parent.get(id) !== id) id = parent.get(id); return id; };
  // One-way carriageways passing through a crossing node, with their headings there.
  const oneWay = id => arms.get(id).filter(segment => !segment.road.bidirectional).map(segment => {
    const direction = segment.road.forward ? "forward" : "backward";
    return { road: segment.road, heading: headingOf(travelPoints(segment, direction), endNode(segment, direction) === id) };
  });
  const links = [];
  for (const segment of segments) {
    const { first, last } = segment;
    if (first === last || !served.has(first) || !served.has(last) || !flat(segment) || roadLength(segment.points) > LINK_MAX_M) continue;
    if (!between.includes(segment) &&
      !oneWay(first).some(a => oneWay(last).some(b => Math.cos(a.heading - b.heading) < -0.82 && sameRoad(a.road, b.road)))) continue;
    links.push(segment);
    const [a, b] = [root(first), root(last)].sort((x, y) => x - y);
    parent.set(b, a);
  }
  const junctionOf = new Map(), inside = new Set(), junctions = new Map();
  for (const [id, centres] of Map.groupBy(served.keys(), root)) {
    const own = centres.flatMap(centre => served.get(centre));
    const tagged = centres.some(centre => nodes.get(centre)?.tags?.highway === "traffic_signals");
    if (own.length < 2 && !tagged) continue;
    const pieces = [...own.flatMap(row => row.stub.map(piece => piece.segment)), ...links.filter(segment => centres.includes(segment.first) && centres.includes(segment.last))];
    const members = new Set([...centres, ...own.map(row => row.stop), ...pieces.flatMap(piece => [piece.first, piece.last])]);
    // A via-way rule needs its via nodes as lane ends, except where its whole via way lies inside a junction of tagged
    // signals: there the rule holds between the lane in and the lane out (site-via-restrictions.mjs).
    const held = [...members].some(node => heldNodes.has(node)) ||
      viaRules.some(via => via.some(node => members.has(node)) && (own.length > 0 || !via.every(node => members.has(node) || !arms.has(node)))) ||
      pieces.some(segment => segment.road.way.nodes.some(node => splitNodes.has(node)));
    if (held) {
      diagnose("approximation", "signal_cluster_not_merged", { node_ids: [...members].sort((a, b) => a - b) });
      continue;
    }
    for (const node of members) junctionOf.set(node, id);
    for (const segment of pieces) inside.add(segment);
    junctions.set(id, { nodes: members, stops: new Map(own.map(row => [row.stop, row])), pieces });
  }
  return { junctionOf, inside, junctions, arms };
}

// What a node turn rule that only holds sometimes (or for some) takes away from a merged junction, lane in to lane out: for each
// approach the exits reachable without the rule and not with it. Empty when it takes away nothing that can be said this way.
export function ruleAcross(rule, junction, { arms, inside }, restrictions) {
  const banned = new Map(restrictions);
  banned.set(rule.node, [...restrictions.get(rule.node) ?? [], { from: rule.from, to: rule.to, only: rule.kind === "only" }]);
  const approaches = new Set([...junction.nodes].flatMap(node => (arms.get(node) ?? []).filter(segment => !inside.has(segment))));
  return [...approaches].flatMap(segment => ["forward", "backward"].flatMap(direction => {
    if (!junction.nodes.has(endNode(segment, direction)) || !travels(segment, direction)) return [];
    const after = reachableExits(segment, direction, junction, { arms }, banned);
    const exits = [...reachableExits(segment, direction, junction, { arms }, restrictions)].filter(([key]) => !after.has(key));
    return exits.length ? [{ segment, direction, exits: exits.map(([, exit]) => exit) }] : [];
  }));
}

// Exits [{ segment, direction, gentle }] an approach can reach through the junction, honouring one-way pieces and node turn rules
// (a rule from a way onto itself too). gentle: some way there needs no turn over SHARP_RAD at any node.
export function reachableExits(segment, direction, junction, { arms }, restrictions) {
  const allowed = (node, from, to) => (restrictions.get(node) ?? []).filter(rule => rule.from === from)
    .every(rule => rule.only ? rule.to === to : rule.to !== to);
  const exits = new Map(), seen = new Set();
  const visit = (from, travel, gentle) => {
    const node = endNode(from, travel), key = `${from.key}>${node}>${gentle}`;
    if (seen.has(key)) return;
    seen.add(key);
    const arrival = headingOf(travelPoints(from, travel), true);
    for (const next of arms.get(node)) {
      if (next === from) continue;
      for (const way of ["forward", "backward"]) {
        if (startNode(next, way) !== node || !travels(next, way) || !allowed(node, from.road.way.id, next.road.way.id)) continue;
        const still = gentle && Math.abs(turnBetween(arrival, headingOf(travelPoints(next, way), false))) <= SHARP_RAD;
        if (junction.pieces.includes(next)) visit(next, way, still);
        else exits.set(`${next.key}:${way}`, { segment: next, direction: way, gentle: still || exits.get(`${next.key}:${way}`)?.gentle === true });
      }
    }
  };
  visit(segment, direction, true);
  return exits;
}
