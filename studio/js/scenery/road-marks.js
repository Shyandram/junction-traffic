// What the map records about paint on the road, beyond lanes and stop lines: how a crossing is marked (Britain and the
// United States), give-way lines, advanced stop lines for cycles, shared-lane symbols and mapped turn lanes. Drawn by
// render/street-markings.js. Display only.

import { countryData } from "../countries/index.js";
const NONE = { zebra: false, style: "none" };
const paint = style => ({ zebra: true, style });
const GB_SIGNAL_REF = new Set(["pelican", "puffin", "toucan", "pegasus"]);

// A crossing way's tags, completed by the crossing node where it meets the road. Britain: zebra (stripes) or signal
// crossing (two rows of studs, no stripes; TSM ch.6 15.9). Its only marked crossing without signals is the zebra, so "marked"
// without signals is one — unless the markings are recorded as "lines", which records neither: not painted. United States:
// MUTCD 3C transverse lines, longitudinal bars or ladder. Nothing recorded, nothing painted.
export function crossingStyle(way, nodes, country) {
  const node = (way.nodes ?? []).map(id => nodes.get(id)?.tags).find(tags => tags?.highway === "crossing");
  const tags = { ...node, ...way.tags };
  const markings = tags["crossing:markings"], kind = tags.crossing, ref = tags.crossing_ref;
  if (markings === "no" || markings === "surface" || kind === "unmarked" || kind === "informal" || kind === "no") return NONE;
  if (countryData(country).crossingTags === "gb") {
    if (kind === "traffic_signals" || tags["crossing:signals"] === "yes" || GB_SIGNAL_REF.has(ref) || markings === "dots") return paint("studs");
    if (ref === "zebra" || kind === "zebra" || kind === "marked" && markings !== "lines" || markings?.includes("zebra")) return paint("zebra");
    return NONE;
  }
  if (markings) return paint(markings.startsWith("ladder") ? "ladder" : markings.startsWith("zebra") ? "bars" : "lines");
  return kind ? paint("lines") : NONE; // marked, form unknown: the typical two transverse lines
}

// Joins member ways (lists of node ids) end to end into closed rings; a chain that does not close is dropped.
export function stitchRings(lines) {
  const left = lines.map(ids => [...ids]), rings = [];
  while (left.length) {
    const ring = left.shift();
    while (ring[0] !== ring.at(-1)) {
      const i = left.findIndex(ids => ids[0] === ring.at(-1) || ids.at(-1) === ring.at(-1));
      if (i < 0) break;
      const [next] = left.splice(i, 1);
      if (next[0] !== ring.at(-1)) next.reverse();
      ring.push(...next.slice(1));
    }
    if (ring.length > 3 && ring[0] === ring.at(-1)) rings.push(ring);
  }
  return rings;
}

// Road marks of the mapped ways and nodes, in the scene frame.
export function roadMarks({ ways, nodes, point, country }) {
  const marks = { give_way: [], asl: [], shared_ways: [], turn_lanes: [], belisha: [] };
  const roads = [...ways.values()].filter(way => way.tags?.highway);
  for (const way of roads) {
    const tags = way.tags, keys = Object.keys(tags).filter(key => /^cycleway(:left|:right|:both)?$/.test(key));
    // Taiwan: a shared lane is painted only where the map says there is a pictogram. Elsewhere shared_lane means the symbol.
    const shared = keys.some(key => tags[key] === "shared_lane");
    if (shared && (countryData(country).cycleLane.sharedSymbol || Object.keys(tags).some(key => key.endsWith(":lane") && tags[key] === "pictogram"))) marks.shared_ways.push(way.id);
    const turns = Object.entries(tags).filter(([key]) => key.startsWith("turn:lanes"));
    if (turns.length) marks.turn_lanes.push({ id: way.id, tags: Object.fromEntries(turns) });
  }
  if (!countryData(country).gbMarks) return marks;
  marks.mini_roundabout = [...nodes.values()].filter(node => node.tags?.highway === "mini_roundabout").map(node => point(node.id));
  for (const node of nodes.values()) {
    const tags = node.tags ?? {};
    if (tags.traffic_sign === "yellow_globe" && point(node.id)) marks.belisha.push(point(node.id)); // a Belisha beacon, often on a lamp
    if (tags.cycleway === "asl") marks.asl.push({ id: node.id, position: point(node.id) });
    if (tags.highway !== "give_way") continue;
    const way = roads.find(item => item.nodes.includes(node.id) && item.tags.highway !== "cycleway" && item.tags.highway !== "footway");
    if (!way) continue;
    const i = way.nodes.indexOf(node.id);
    // The way traffic that gives way is heading: tagged, else the one-way direction, else toward the nearer end (the junction).
    const forward = tags.direction ? tags.direction !== "backward" : way.tags.oneway === "yes" || way.tags.junction === "roundabout" || i >= (way.nodes.length - 1) / 2;
    const a = point(way.nodes[Math.max(0, i - 1)]), b = point(way.nodes[Math.min(way.nodes.length - 1, i + 1)]);
    if (a && b) marks.give_way.push({ id: node.id, position: point(node.id), yaw: Math.atan2(b[1] - a[1], b[0] - a[0]) + (forward ? 0 : Math.PI) });
  }
  return marks;
}
