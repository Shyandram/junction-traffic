// Independent OpenDRIVE reader for the exporter's self check and the tests: parses the .xodr text (research/map-xml.mjs, a bounded
// XML 1.0 parser, so well-formedness is checked too) and samples every lane centreline in the file's own frame. It supports exactly
// what the writer emits (line / arc / paramPoly3, one polynomial laneOffset, constant or linear lane widths) and is separate from
// research/import-opendrive.mjs, which supports neither paramPoly3 nor junctions.
import { parseMapXml } from "../../research/map-xml.mjs";
import { evalElevation, evalPlan } from "./geometry-fit.mjs";

const kids = (n, name) => n.children.filter(c => c.name === name);
const num = (n, k, d = 0) => (n.attributes[k] === undefined ? d : Number(n.attributes[k]));

export function parseXodr(text) {
  const root = parseMapXml(text);
  if (root.name !== "OpenDRIVE") throw new Error("root element is not OpenDRIVE");
  const header = kids(root, "header")[0];
  if (!header || header.attributes.revMajor !== "1") throw new Error("missing OpenDRIVE header revMajor");
  const roads = kids(root, "road").map(r => {
    const geometries = kids(kids(r, "planView")[0], "geometry").map(g => {
      const shape = g.children[0];
      const row = { s: num(g, "s"), x: num(g, "x"), y: num(g, "y"), hdg: num(g, "hdg"), length: num(g, "length"), type: shape.name === "paramPoly3" ? "paramPoly3" : shape.name };
      if (shape.name === "arc") row.curvature = num(shape, "curvature");
      if (shape.name === "paramPoly3") for (const k of ["aU", "bU", "cU", "dU", "aV", "bV", "cV", "dV"]) row[k] = num(shape, k);
      return row;
    });
    const elevation = kids(kids(r, "elevationProfile")[0], "elevation").map(e => ({ s: num(e, "s"), a: num(e, "a"), b: num(e, "b") }));
    const lanesNode = kids(r, "lanes")[0];
    const offsetNode = kids(lanesNode, "laneOffset")[0];
    const offset = offsetNode ? { a: num(offsetNode, "a"), b: num(offsetNode, "b") } : { a: 0, b: 0 };
    const section = kids(lanesNode, "laneSection")[0];
    const lanes = [];
    for (const side of ["left", "right"]) {
      const sideNode = kids(section, side)[0];
      if (!sideNode) continue;
      for (const l of kids(sideNode, "lane")) {
        const w = kids(l, "width")[0];
        const link = kids(l, "link")[0];
        lanes.push({ id: num(l, "id"), type: l.attributes.type, width: { a: num(w, "a"), b: num(w, "b") },
          predecessor: link && kids(link, "predecessor")[0] ? num(kids(link, "predecessor")[0], "id") : undefined,
          successor: link && kids(link, "successor")[0] ? num(kids(link, "successor")[0], "id") : undefined });
      }
    }
    const linkNode = kids(r, "link")[0];
    const link = {};
    for (const which of ["predecessor", "successor"]) {
      const n = linkNode && kids(linkNode, which)[0];
      if (n) link[which] = { elementType: n.attributes.elementType, elementId: n.attributes.elementId, contactPoint: n.attributes.contactPoint };
    }
    return { id: r.attributes.id, name: r.attributes.name, length: num(r, "length"), junction: r.attributes.junction, geometries, elevation, offset, lanes, link };
  });
  const junctions = kids(root, "junction").map(j => ({ id: j.attributes.id, connections: kids(j, "connection").map(c => ({
    id: c.attributes.id, incomingRoad: c.attributes.incomingRoad, connectingRoad: c.attributes.connectingRoad, contactPoint: c.attributes.contactPoint,
    laneLinks: kids(c, "laneLink").map(l => ({ from: num(l, "from"), to: num(l, "to") })) })) }));
  return { header: header.attributes, roads, junctions };
}

// lane centre point at station s: { x, y, z, hdg }
export function laneCentreAt(road, lane, s) {
  const pose = evalPlan(road.geometries, s);
  const z = evalElevation(road.elevation, s);
  const tc = road.offset.a + road.offset.b * s; // t of the centre lane
  const sign = Math.sign(lane.id);
  let t = tc;
  for (const l of road.lanes.filter(x => Math.sign(x.id) === sign && Math.abs(x.id) < Math.abs(lane.id))) t += sign * (l.width.a + l.width.b * s);
  const w = lane.width.a + lane.width.b * s;
  t += sign * w / 2;
  return { x: pose.x - t * Math.sin(pose.hdg), y: pose.y + t * Math.cos(pose.hdg), z, hdg: pose.hdg, width: w };
}

export function sampleLanes(parsed, step = 1) {
  const out = [];
  for (const road of parsed.roads) {
    const n = Math.max(2, Math.ceil(road.length / step) + 1);
    const stations = Array.from({ length: n }, (_, k) => road.length * k / (n - 1));
    for (const lane of road.lanes) {
      out.push({ road: road.id, lane: lane.id, junction: road.junction, centre: stations.map(s => laneCentreAt(road, lane, s)) });
    }
  }
  return out;
}

export function nearestOnPolyline(points, p) {
  let best = { d: Infinity, width: 0 };
  for (let k = 0; k + 1 < points.length; k++) {
    const a = points[k], b = points[k + 1];
    const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
    const u = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((p[0] - a.x) * dx + (p[1] - a.y) * dy) / len2));
    const d = Math.hypot(p[0] - (a.x + u * dx), p[1] - (a.y + u * dy));
    if (d < best.d) best = { d, width: a.width + u * (b.width - a.width) };
  }
  return best;
}
