// What a real place asks OpenStreetMap for, in one definition: Studio's live download and the built-in places' second
// snapshot (research/fixtures/place-*/surroundings.record.json). The live download reaches past the chosen area so that the
// scenery does not stop at its edge; `bounds` of such a snapshot is still the area the traffic is built from, `drawn_bounds`
// what was fetched, and the importer is given only what a plain download of `bounds` would have held plus what its edge cuts off
// (simulationSource), so no scenery tag, and nothing of the margin away from the edge, can change the simulated package.

import { CROSSING_REACH_M } from "./site-crossings.mjs";

// What the importer and the walkers read. Also the whole query of a place too large for scenery detail (needsDetail).
const BASE = {
  way: ['["highway"]', '["building"]', '["building:part"]', '["landuse"]', '["natural"]', '["leisure"]', '["waterway"]', '["railway"]',
    '["barrier"]', '["amenity"="parking"]'],
  node: ['["natural"="tree"]', '["highway"~"traffic_signals|stop|give_way|crossing|street_lamp"]'], // "stop" matches bus_stop too
  relation: ['["building"]', '["landuse"]', '["natural"="water"]', '["type"="restriction"]'],
};
// What the display reads on top of that (scenery/osm-scenery.js, street-things.js, carriageway.js, road-marks.js).
const DETAIL = {
  way: ['["water"]', '["amenity"]', '["man_made"]', '["area:highway"]'],
  node: ['["natural"]', '["highway"]', '["amenity"]', '["barrier"]', '["emergency"]', '["traffic_sign"]', '["advertising"]',
    '["man_made"]', '["public_transport"]', '["railway"]', '["historic"]'],
  relation: ['["building:part"]', '["natural"]', '["leisure"]', '["water"]', '["waterway"]', '["amenity"]'],
};

// How far the download reaches past the chosen area (the built-in places reach 100 to 150 m past theirs).
export const MARGIN_M = 150;
// What a vehicle of the simulation drives on (site-osm.mjs).
export const DRIVE_ROADS = new Set(["motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link",
  "secondary", "secondary_link", "tertiary", "tertiary_link", "unclassified", "residential", "living_street", "service", "busway"]);
// Longest side of the drawn area that still gets scenery detail and the margin. In central Taipei (2026-12-23) a 1.8 km box held
// about 36,000 elements with the detail and a 3 km box about 100,000, against the importer's limit of 200,000.
export const DETAIL_LIMIT_M = 1800;

export function overpassQuery({ minlat, minlon, maxlat, maxlon }, { detail = true } = {}) {
  const selectors = ["way", "relation", "node"].flatMap(type =>
    [...BASE[type], ...detail ? DETAIL[type] : []].map(filter => `${type}${filter};`));
  return `[out:json][timeout:90][bbox:${minlat},${minlon},${maxlat},${maxlon}];(${selectors.join("")});(._;>;);out body;`;
}

// `bounds` grown to reach `metres` past `inner` (the chosen area) on every side.
export function marginBounds(bounds, inner = bounds, metres = MARGIN_M) {
  const dLat = metres / 111320, dLon = metres / (111320 * Math.cos((inner.minlat + inner.maxlat) / 2 * Math.PI / 180));
  const round = value => +value.toFixed(6);
  return { minlat: round(Math.max(-85, Math.min(bounds.minlat, inner.minlat - dLat))), minlon: round(Math.max(-180, Math.min(bounds.minlon, inner.minlon - dLon))),
    maxlat: round(Math.min(85, Math.max(bounds.maxlat, inner.maxlat + dLat))), maxlon: round(Math.min(180, Math.max(bounds.maxlon, inner.maxlon + dLon))) };
}

// Contact tags: nothing draws them and they name businesses and people. -> how many were removed.
const CONTACT = /^(contact:.*|email|phone|fax|mobile|website.*|url|operator:website|opening_hours:url)$/;
export function removeContactTags(elements) {
  let removed = 0;
  for (const { tags } of elements) for (const key of Object.keys(tags ?? {})) if (CONTACT.test(key)) { delete tags[key]; removed++; }
  return removed;
}

// Does the segment a-b (lon, lat) touch the box?
function touches(a, b, { minlat, minlon, maxlat, maxlon }) {
  let start = 0, end = 1;
  for (const [key, low, high] of [["lon", minlon, maxlon], ["lat", minlat, maxlat]]) {
    const delta = b[key] - a[key];
    if (!delta) { if (a[key] < low || a[key] > high) return false; continue; }
    const s = (low - a[key]) / delta, t = (high - a[key]) / delta;
    start = Math.max(start, Math.min(s, t));
    end = Math.min(end, Math.max(s, t));
  }
  return start <= end;
}

const matches = (tags, filter) => {
  const [, key, operator, value] = /^\["([^"]+)"(?:(=|~)"([^"]+)")?\]$/.exec(filter);
  const found = tags?.[key];
  return found !== undefined && (!operator || (operator === "=" ? found === value : new RegExp(value).test(found)));
};
const wanted = element => BASE[element.type]?.some(filter => matches(element.tags, filter));

// The snapshot as a plain download of its `bounds` with the base query would have returned it. A snapshot without
// `drawn_bounds` (the fixtures, older downloads) is returned as it is.
export function simulationSource(source) {
  if (!source?.drawn_bounds || !source.bounds || !Array.isArray(source.elements)) return source;
  const box = source.bounds;
  const of = type => new Map(source.elements.filter(row => row.type === type).map(row => [row.id, row]));
  const nodes = of("node"), ways = of("way");
  const inBox = node => node && node.lat >= box.minlat && node.lat <= box.maxlat && node.lon >= box.minlon && node.lon <= box.maxlon;
  const wayInBox = way => way?.nodes?.some((id, i) => {
    const node = nodes.get(id), before = nodes.get(way.nodes[i - 1]);
    return inBox(node) || node && before && touches(before, node, box);
  });
  const kept = { node: new Set(), way: new Set(), relation: new Set() };
  const keepWay = id => { const way = ways.get(id); if (way) { kept.way.add(id); for (const node of way.nodes ?? []) kept.node.add(node); } };
  for (const element of source.elements) {
    if (!wanted(element)) continue;
    if (element.type === "node") { if (inBox(element)) kept.node.add(element.id); }
    else if (element.type === "way") { if (wayInBox(element)) keepWay(element.id); }
    else if (element.members?.some(m => m.type === "node" ? inBox(nodes.get(m.ref)) : m.type === "way" && wayInBox(ways.get(m.ref)))) {
      kept.relation.add(element.id);
      for (const member of element.members) {
        if (member.type === "node") kept.node.add(member.ref);
        else if (member.type === "way") keepWay(member.ref);
      }
    }
  }
  // The edge of the chosen area may run between a junction and its crossing, or just short of where a road goes on by another
  // way: the importer takes such a road a little past the edge (site-osm.mjs reachPast), so the crossings near the edge and the
  // drivable ways that carry on from a road of the area are kept too. Only those of a way in the area, so that trimming twice is as once.
  const near = marginBounds(box, box, CROSSING_REACH_M);
  const all = [...ways.values()], drive = way => DRIVE_ROADS.has(way.tags?.highway);
  for (const way of all) {
    if ((way.tags?.footway === "crossing" || way.tags?.cycleway === "crossing") && way.nodes?.some(id => {
      const node = nodes.get(id);
      return node && node.lat >= near.minlat && node.lat <= near.maxlat && node.lon >= near.minlon && node.lon <= near.maxlon;
    })) keepWay(way.id);
  }
  const ends = new Set(all.filter(way => drive(way) && wayInBox(way)).flatMap(way => [way.nodes[0], way.nodes.at(-1)]).filter(id => !inBox(nodes.get(id))));
  for (const way of all) if (drive(way) && (ends.has(way.nodes?.[0]) || ends.has(way.nodes?.at(-1)))) keepWay(way.id);
  const { drawn_bounds: _, ...plain } = source;
  return { ...plain, elements: source.elements.filter(row => kept[row.type]?.has(row.id)) };
}
