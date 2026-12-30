// Real-world surroundings from an OpenStreetMap snapshot: building footprints with heights, land use and
// natural areas, water, railways, barriers and individual trees, projected into the scene's ENU frame
// with the same WGS84 → ENU transform the core uses (origin = scene.map.coordinate_frame.origin).
// The result feeds renderer.setScenery(); roads still come from the scene map itself.
import { countryData } from "../countries/index.js";
import { GROUND_AMENITY, groundEdges } from "./grounds.js";
import { countryOf } from "../render/signal-styles.js";
import { crossingStyle, roadMarks, stitchRings } from "./road-marks.js";
import { signSource } from "./street-signs.js";
import { ROAD_WIDTH_M } from "./carriageway.js";
import { compass, streetThings } from "./street-things.js";
import { assignHouses } from "./house-types.js";
import { addFootprints, ownBuildings } from "./footprints.js";
import { widthsFromKerbs } from "./footway-widths.js";
import { replaceBuildings, stationEntrances } from "./city-model.js";
import { readCanopy } from "./canopy.js";
import { mappedParking } from "./parked.js";
import { canopyFor, cityModelFor, elevationFor, footprintsFor, landFor, landmarksFor, mergeOsm, surroundingsFor } from "./surroundings.js";
import { attachLandmarks } from "./landmarks.js";

const A = 6378137;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
const RAD = Math.PI / 180;

function ecef(lat, lon, h) {
  const s = Math.sin(lat);
  const n = A / Math.sqrt(1 - E2 * s * s);
  const horizontal = (n + h) * Math.cos(lat);
  return [horizontal * Math.cos(lon), horizontal * Math.sin(lon), (n * (1 - E2) + h) * s];
}

export function enuProjector(origin) {
  const lat = origin.lat * RAD;
  const lon = origin.lon * RAD;
  const h0 = origin.elevation_m ?? 0;
  const o = ecef(lat, lon, h0);
  const sLat = Math.sin(lat), cLat = Math.cos(lat), sLon = Math.sin(lon), cLon = Math.cos(lon);
  return (pLat, pLon) => {
    const p = ecef(pLat * RAD, pLon * RAD, h0);
    const x = p[0] - o[0], y = p[1] - o[1], z = p[2] - o[2];
    return [-sLon * x + cLon * y, -sLat * cLon * x - sLat * sLon * y + cLat * z];
  };
}

// Accepts { lat, lon, elevation_m } or [lat, lon, elevation].
export function originOf(scene) {
  const origin = scene?.map?.coordinate_frame?.origin ?? scene?.manifest?.coordinate_frame?.origin;
  if (!origin) return null;
  if (Array.isArray(origin)) return { lat: origin[0], lon: origin[1], elevation_m: origin[2] ?? 0 };
  if (Number.isFinite(origin.lat) && Number.isFinite(origin.lon)) return origin;
  return null;
}

const LANDUSE_KIND = {
  residential: "residential", commercial: "commercial", retail: "commercial", industrial: "industrial", construction: "construction",
  grass: "grass", meadow: "grass", village_green: "grass", recreation_ground: "grass", farmland: "farmland", orchard: "farmland",
  forest: "forest", cemetery: "grass", flowerbed: "grass", railway: "bare", religious: "religious", education: "school", institutional: "civic", brownfield: "brownfield", greenfield: "grass",
};
const NATURAL_KIND = { wood: "forest", scrub: "scrub", grassland: "grass", heath: "scrub", water: "water", wetland: "wetland",
  sand: "sand", beach: "sand", bare_rock: "rock", scree: "rock" };
// A sports centre is a whole site (hall, yard, car park): its ground is left as the lots around it, not painted as a field.
const LEISURE_KIND = { park: "grass", pitch: "pitch", playground: "grass", garden: "grass", golf_course: "grass" };
// A pitch is turf unless the map says a hard surface, or a game that is played on one (assumed).
const HARD = /asphalt|concrete|acrylic|paved|paving|tartan|rubber|wood/, COURT = /basketball|tennis|volleyball|badminton|netball|handball|skate/;
const turf = tags => !HARD.test(tags.surface ?? "") && (/grass|turf/.test(tags.surface ?? "") || !COURT.test(tags.sport ?? ""));

// Where the map gives neither height nor storeys, outside Taiwan: a usual height for the kind in that country (assumed).
// GB: two-storey houses and terraces under a roof; US (Chicago): two- and three-flat houses on raised basements.

function buildingHeight(tags, country) {
  const parse = value => {
    const number = parseFloat(String(value).replace(",", "."));
    return Number.isFinite(number) ? number : null;
  };
  const height = parse(tags.height) ?? parse(tags["building:height"]);
  if (height) return Math.min(400, height);
  const levels = parse(tags["building:levels"]);
  if (levels) return Math.min(400, levels * 3.2 + (tags.roof_levels ? parse(tags.roof_levels) * 2 : 0.6));
  const type = tags.building;
  const usual = countryData(country).usualHeight_m;
  if (usual?.[type]) return usual[type];
  if (["house", "detached", "garage", "garages", "shed", "hut", "kiosk", "roof"].includes(type)) return type === "roof" ? 4 : 5;
  if (["apartments", "residential"].includes(type)) return 14;
  if (["commercial", "office", "retail", "hotel"].includes(type)) return 16;
  if (["industrial", "warehouse"].includes(type)) return 9;
  return usual?.other ?? 9; // typical 3-storey Taiwanese street building
}

// level=1,2,3 (or 1;2, 1-3): the storeys a building or part occupies, ground = 0. Empty when not given.
const storeysOf = tags => String(tags.level ?? "").split(/[;,]|(?<=\d)-/).map(Number).filter(n => Number.isFinite(n) && tags.level !== "");

function area(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

// Track types drawn as rails; platforms, stations, switches and signals share the railway key but are not track.
const TRACK = new Set(["rail", "subway", "light_rail", "tram", "narrow_gauge", "monorail", "funicular", "preserved"]);
// OSM gives a bridge's order (layer), not its height. Assumed (needs source): 7 m from ground to
// rail level per layer, which leaves 5.8 m below the drawn deck.
const RAIL_LAYER_HEIGHT_M = 7;
// Sidewalk width where the map gives none. Assumed (display only).
const SIDEWALK_WIDTH_M = 2.5;
const tagged = value => value !== undefined && value !== "no";

// Half the width of a mapped vehicle road as tagged, or a typical one: keeps street things off it until the drawn carriageway is
// measured (carriageway.js), and sizes a crossing mapped only as a node.
function roadHalfWidth(tags) {
  const kind = tags.highway?.replace(/_link$/, ""), usual = !["pedestrian", "track", "cycleway"].includes(kind) && ROAD_WIDTH_M[kind];
  if (!usual || tags.area === "yes" || tagged(tags.tunnel) || Number(tags.layer) < 0) return null;
  return Math.min(30, parseFloat(tags.width ?? "") || parseFloat(tags.lanes ?? "") * 3 || usual) / 2;
}

// Hash for stable per-object variation (colors, roof styles).
function hash(value) {
  let h = 2166136261;
  const text = String(value);
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

// country: a code of countries/, which says by which tags and typical sizes crossings and road marks are read.
export function buildScenery(osm, origin, { radius = Infinity, country = null, footprints = null, cityModel = null, footwaysToKerb = true } = {}) {
  const data = countryData(country), abroad = data.crossingTags !== null;
  const project = enuProjector(origin);
  const nodes = new Map();
  const ways = new Map();
  for (const element of osm.elements ?? []) {
    if (element.type === "node") nodes.set(element.id, element);
    else if (element.type === "way") ways.set(element.id, element);
  }
  const projected = new Map();
  const point = id => {
    let value = projected.get(id);
    if (!value) {
      const node = nodes.get(id);
      if (!node) return null;
      value = project(node.lat, node.lon);
      projected.set(id, value);
    }
    return value;
  };
  const ring = way => {
    const points = (way.nodes ?? []).map(point).filter(Boolean);
    if (points.length > 2 && points[0][0] === points.at(-1)[0] && points[0][1] === points.at(-1)[1]) points.pop();
    return points;
  };
  const near = points => points.some(([x, y]) => Math.hypot(x, y) <= radius);
  const scenery = { origin, buildings: [], areas: [], water: [], railways: [], barriers: [], trees: [], lamps: [],
    sidewalks: [], crossings: [], cycle_crossings: [], unmarked_ways: [], roads: [], passages: [], attribution: "© OpenStreetMap contributors" };

  const addPolygon = (points, tags, id, holes = []) => {
    // indoor=corridor, room, area: floor plan inside a building, not an outline of one.
    if (points.length < 3 || !near(points) || tags.indoor && tags.indoor !== "yes") return;
    const ccw = area(points) < 0 ? [...points].reverse() : points;
    // A hole is joined to the outer ring by a slit of no width, so walls, roof and ground leave the courtyard open.
    for (const hole of holes) slit(ccw, area(hole) > 0 ? [...hole].reverse() : hole);
    if (tags.building || tags["building:part"]) {
      let height = buildingHeight(tags, country);
      let minHeight = parseFloat(tags.min_height ?? "") || (parseFloat(tags["building:min_level"] ?? "") * 3.2 || 0);
      // Occupying only storeys above the ground, it starts up there (over a way through, say), not on the road.
      const storeys = storeysOf(tags);
      if (!minHeight && tags.min_height === undefined && storeys.length && Math.min(...storeys) > 0) {
        minHeight = Math.min(...storeys) * 3.2;
        if (!tags.height && !tags["building:levels"]) height = (Math.max(...storeys) + 1) * 3.2 + 0.6;
      }
      scenery.buildings.push({ id, footprint: ccw, height, min_height: minHeight, kind: tags.building ?? "yes",
        ...((parseFloat(tags["building:levels"]) > 0) && { levels_mapped: true }),
        ...((parseFloat(tags.height ?? tags["building:height"]) > 0) && { measured: true }),
        levels: parseFloat(tags["building:levels"] ?? "") || Math.max(1, Math.round(height / 3.2)),
        roof: tags["roof:shape"] ?? "flat", ...(tags["roof:shape"] && { roof_mapped: true }), roof_colour: tags["roof:colour"] ?? null,
        colour: tags["building:colour"] ?? null, material: tags["building:material"] ?? tags["building:facade:material"] ?? null,
        shop: Boolean(tags.shop), variation: hash(id), ...(tags.building ? {} : { part: tags["building:part"] }) });
      return;
    }
    const kind = (tags.natural === "water" || tags.waterway === "riverbank" || tags.water) ? "water"
      : GROUND_AMENITY[tags.amenity] ?? (tags.public_transport === "station" ? "station" : null) ?? LANDUSE_KIND[tags.landuse] ?? NATURAL_KIND[tags.natural] ?? LEISURE_KIND[tags.leisure] ?? (tags.amenity === "parking" ? "parking" : null);
    if (!kind) return;
    if (kind === "water") scenery.water.push({ id, polygon: ccw });
    else scenery.areas.push({ id, polygon: ccw, kind: kind === "pitch" && !turf(tags) ? "court" : kind });
  };

  const drives = [];   // ground-level vehicle ways, for the passages the map implies
  for (const way of ways.values()) {
    const tags = way.tags ?? {};
    const closed = way.nodes?.length > 3 && way.nodes[0] === way.nodes.at(-1);
    if (closed && (tags.building || tags["building:part"] || tags.landuse || tags.natural || tags.leisure || tags.amenity === "parking" || tags.water)) {
      addPolygon(ring(way), tags, way.id);
      continue;
    }
    // A ground that is only an amenity; one that is also a wall or a way still goes on to be read as that.
    if (closed && (GROUND_AMENITY[tags.amenity] || tags.public_transport === "station")) addPolygon(ring(way), tags, way.id);
    const line = (way.nodes ?? []).map(point).filter(Boolean);
    if (line.length < 2 || !near(line)) continue;
    if (tags.highway && tags.lane_markings === "no") scenery.unmarked_ways.push(way.id);
    const half = tags.highway && roadHalfWidth(tags);
    if (half) scenery.roads.push({ line, half });
    const drive = tags.highway && !tagged(tags.tunnel) && !tagged(tags.bridge) && roadHalfWidth({ ...tags, layer: 0 }); // layer alone: level
    if (drive) drives.push({ line, half: drive });
    // tunnel=building_passage: the way goes through the building at street level; maxheight where mapped, else 4.5 m (assumed).
    if (tags.highway && tags.tunnel === "building_passage") scenery.passages.push({ line, half: half || 1.5, height: parseFloat(tags.maxheight ?? "") || 4.5 });
    if (TRACK.has(tags.railway)) {
      const layer = parseInt(tags.layer ?? "", 10) || 0;
      const bridge = tagged(tags.bridge);
      const gauge = parseFloat(tags.gauge) / 1000 || data.railGauge_m;
      scenery.railways.push({ id: way.id, line, kind: tags.railway, ...(gauge && { gauge_m: gauge }), bridge, tunnel: tagged(tags.tunnel) || layer < 0,
        height_m: bridge ? Math.max(1, layer) * RAIL_LAYER_HEIGHT_M : 0, height_assumed: bridge });
    } else if (tags.waterway && ["river", "stream", "canal", "ditch", "drain"].includes(tags.waterway)
      && !tagged(tags.tunnel) && !tagged(tags.covered) && !(parseInt(tags.layer, 10) < 0)) { // under the ground: nothing to see
      scenery.water.push({ id: way.id, line, width: tags.waterway === "river" ? 12 : tags.waterway === "canal" ? 8 : 2.5 });
    } else if (tags.barrier && ["wall", "fence", "guard_rail", "hedge", "retaining_wall", "city_wall"].includes(tags.barrier)) {
      scenery.barriers.push({ id: way.id, line, kind: tags.barrier });
    } else if (tags.footway === "traffic_island") {
      (scenery.islands ??= []).push(line); // the walk over an island: what it stands on is not road (scenery/pockets.js)
    } else if (tags.footway === "crossing" || tags.path === "crossing") {
      // Painted unless the map says otherwise; "surface" means other markings than a zebra.
      const markings = tags["crossing:markings"] ?? (tags.crossing === "unmarked" ? "no" : "zebra");
      scenery.crossings.push({ id: way.id, line, ...(abroad ? crossingStyle(way, nodes, country) : { zebra: markings !== "no" && markings !== "surface" }), ...(underSignals(way, nodes) && { signals: true }) });
    } else if (tags.cycleway === "crossing") {
      cycleCrossing(scenery, way, line, nodes, country);
    } else if (tags.footway === "sidewalk" && !tagged(tags.tunnel) && !tagged(tags.bridge)) {
      const width = parseFloat(tags.width ?? "");
      scenery.sidewalks.push({ id: way.id, line, width: width > 0.5 && width < 12 ? width : SIDEWALK_WIDTH_M, width_assumed: !(width > 0.5 && width < 12),
        asphalt: tags.surface === "asphalt" });
    }
  }
  if (footwaysToKerb && data.footwayToKerb) {
    const ends = [...ways.values()].filter(way => way.tags?.footway === "crossing" && way.nodes?.length >= 2).flatMap(({ nodes: ids }) => [[ids[0], ids[1]], [ids.at(-1), ids.at(-2)]])
      .filter(([end]) => nodes.get(end)?.tags?.barrier === "kerb").map(pair => pair.map(point)).filter(([a, b]) => a && b);
    scenery.sidewalks = widthsFromKerbs(scenery.sidewalks, ends);
  }
  crossingArms(scenery, ways, point);
  if (abroad) crossingNodes(scenery, ways, nodes, point, country);
  // Multipolygon relations: outer and inner rings stitched from their member ways. Rings cut by the extract's edge are left out.
  for (const element of osm.elements ?? []) {
    if (element.type !== "relation" || element.tags?.type !== "multipolygon") continue;
    const rings = role => stitchRings((element.members ?? []).filter(m => m.type === "way" && (m.role || "outer") === role).map(m => ways.get(m.ref)?.nodes).filter(Boolean))
      .map(ids => ring({ nodes: ids })).filter(points => points.length > 2);
    const holes = rings("inner");
    rings("outer").forEach((outer, i) => addPolygon(outer, element.tags, `${element.id}-${i}`, holes.filter(hole => inside(hole[0], outer))));
  }
  for (const node of nodes.values()) {
    const tags = node.tags;
    if (!tags) continue;
    if (tags.highway === "street_lamp") {
      const position = project(node.lat, node.lon);
      const height = parseFloat(tags.height ?? "");
      if (Math.hypot(...position) <= radius) scenery.lamps.push({ position, yaw: compass(tags.direction), ...(height > 1 && height < 30 && { height }) });
    }
  }
  scenery.buildings = joinParts(scenery.buildings);
  if (cityModel) {
    replaceBuildings(scenery, cityModel, project, near);
    stationEntrances(scenery.buildings, [...nodes.values()].filter(node => node.tags?.railway === "subway_entrance").map(node => project(node.lat, node.lon)));
  }
  impliedPassages(scenery, drives);
  if (footprints) addFootprints(scenery, footprints, project, { near });
  scenery.marks = roadMarks({ ways, nodes, point, country });
  const { trees, ...street } = streetThings({ ways, nodes, point, barriers: scenery.barriers, radius, vending: data.vending, tactile: data.tactile });
  scenery.trees = trees;
  scenery.barriers.push(...hoardings(scenery.areas));
  scenery.barriers.push(...groundEdges(scenery.areas, { buildings: scenery.buildings, barriers: scenery.barriers.map(barrier => barrier.line),
    ways: [...ways.values()].filter(way => way.tags?.highway).map(way => (way.nodes ?? []).map(point).filter(Boolean)) }));
  scenery.parking = mappedParking({ ways, nodes, point, ring, country });
  scenery.street = { ...street, country };
  scenery.signs = signSource({ ways, nodes, point, named: data.signs?.streetNames === "intersection", relations: (osm.elements ?? []).filter(element => element.type === "relation") });
  scenery.road_data = roadData(scenery, ways, nodes, point, near);
  assignHouses(scenery, country);
  const trading = shops(osm, ring, point, near);
  scenery.shops = trading.filter(shop => shop.trade !== "vacant");
  scenery.vacant = trading.filter(shop => shop.trade === "vacant"); // shuttered, no sign
  // Buildings the map gives some other use (police, temple, parking, hotel ...): no shop sign is inferred on them.
  scenery.unsigned = new Set((osm.elements ?? []).filter(e => e.type !== "node" && e.tags?.building
    && ["amenity", "office", "tourism", "historic", "religion", "leisure", "government", "public_transport"].some(key => e.tags[key])).map(e => e.id));
  return scenery;
}

// A building site is fenced round (the fence is not mapped: assumed); an edge two sites share is inside the site.
function hoardings(areas) {
  const sites = areas.filter(area => area.kind === "construction");
  const key = (a, b) => [a, b].map(p => p.map(v => v.toFixed(1)).join()).sort().join(" ");
  const edges = new Map();
  for (const { polygon } of sites) polygon.forEach((a, i) => { const k = key(a, polygon[(i + 1) % polygon.length]); edges.set(k, (edges.get(k) ?? 0) + 1); });
  return sites.flatMap(({ id, polygon }) => {
    const lines = [];
    let line = [];
    polygon.forEach((a, i) => {
      const b = polygon[(i + 1) % polygon.length];
      if (edges.get(key(a, b)) === 1) { if (!line.length) line.push(a); line.push(b); }
      else if (line.length) { lines.push(line); line = []; }
    });
    if (line.length) lines.push(line);
    return lines.map(line => ({ id: `${id}-hoarding`, line, kind: "hoarding" }));
  });
}

// Shops and the amenities that hang a sign (shop-signs.js). id is the element's, so a shop that is a building finds its walls.
const SIGNED_AMENITY = new Set(["restaurant", "cafe", "fast_food", "bar", "pub", "ice_cream", "bank", "pharmacy", "dentist", "clinic", "doctors",
  "veterinary", "post_office", "cinema", "karaoke_box"]);
function shops(osm, ring, point, near) {
  const out = [];
  for (const element of osm.elements ?? []) {
    const tags = element.tags ?? {};
    const trade = tags.shop && tags.shop !== "no" ? tags.shop : SIGNED_AMENITY.has(tags.amenity) ? tags.amenity : null;
    if (!trade) continue;
    const points = element.type === "node" ? [point(element.id)].filter(Boolean) : element.type === "way" ? ring(element) : [];
    if (!points.length || !near(points)) continue;
    const position = points.reduce((sum, p) => [sum[0] + p[0] / points.length, sum[1] + p[1] / points.length], [0, 0]);
    out.push({ id: element.id, position, name: tags["name:zh"] ?? tags.name ?? null, trade, level: tags.level ?? null });
  }
  return out;
}

// What the drawn carriageway is measured from (carriageway.js). A closed kerb or a mapped traffic island is paved over the asphalt.
function roadData(scenery, ways, nodes, point, near) {
  const data = { water: scenery.water, streets: [], rails: [], kerbs: [], kerbNodes: [], areas: [], turning: [], minis: [], doors: [], footways: scenery.sidewalks, buildings: ownBuildings(scenery.buildings), bridges: [],
    obstacles: [...scenery.trees.map(t => t.position), ...scenery.lamps.map(l => l.position),
      // [x, y, how far it reaches]: a shelter, or a stop with one, needs its own depth; over 0.5 it counts even alone, as a stop's post does.
      ...scenery.street.things.filter(t => t.kind !== "gate").map(t => t.kind === "shelter" || t.shelter ? [...t.position, 1.2] : t.kind === "bus_stop" ? [...t.position, 0.55] : t.position)] };
  for (const way of ways.values()) {
    const tags = way.tags ?? {}, ids = (way.nodes ?? []).filter(id => point(id)), line = ids.map(point);
    if (line.length < 2 || !near(line)) continue;
    const closed = ids.length > 3 && ids[0] === ids.at(-1);
    if (tags.man_made === "bridge") { if (closed) data.bridges.push(line.slice(0, -1)); }
    else if (tags["area:highway"] === "traffic_island" || tags.barrier === "kerb" && closed) data.areas.push({ polygon: line.slice(0, -1), surface: "paving", island: true });
    else if (tags.barrier === "kerb") data.kerbs.push(line);
    else if (closed && tags.highway === "pedestrian" && tags.area === "yes") data.areas.push({ polygon: line.slice(0, -1), surface: "paving" });
    else if (closed && ROAD_WIDTH_M[tags["area:highway"]]) { data.areas.push({ polygon: line.slice(0, -1), surface: "asphalt" }); data.kerbs.push(line); }
    else if (tags.highway) data.streets.push({ id: way.id, line, nodes: ids, tags });
    else if (TRACK.has(tags.railway)) data.rails.push({ id: way.id, line, nodes: ids, tags });
  }
  for (const node of nodes.values()) {
    if (node.tags?.entrance && point(node.id)) data.doors.push(point(node.id));
    if (node.tags?.barrier === "kerb" && point(node.id)) data.kerbNodes.push(point(node.id));
    if (node.tags?.highway === "turning_circle" && point(node.id)) data.turning.push({ id: node.id, position: point(node.id) });
    if (node.tags?.highway === "mini_roundabout" && point(node.id)) data.minis.push(point(node.id));
  }
  return data;
}

// Whether the map puts a crossing under signals: on its way, on a node of it, or by a road signal standing on it (research/site-crossings.mjs).
function underSignals(way, nodes) {
  const own = [way.tags, ...(way.nodes ?? []).map(id => nodes.get(id)?.tags)].filter(Boolean);
  return own.some(tags => tags.crossing === "traffic_signals" || tags["crossing:signals"] === "yes" || tags.highway === "traffic_signals") && !own.some(tags => tags.crossing === "uncontrolled");
}

// Where a line first crosses the segment a-b, or null.
function meeting(line, [ax, ay], [bx, by]) {
  for (let i = 1; i < line.length; i++) {
    const [cx, cy] = line[i - 1], ux = line[i][0] - cx, uy = line[i][1] - cy, k = ux * (by - ay) - uy * (bx - ax);
    const t = ((ax - cx) * (by - ay) - (ay - cy) * (bx - ax)) / k, s = ((ax - cx) * uy - (ay - cy) * ux) / k;
    if (k && t >= 0 && t <= 1 && s >= 0 && s <= 1) return [cx + t * ux, cy + t * uy];
  }
  return null;
}

// A mapped cycle crossing, where the map says something is painted. Britain marks one at signals only: a shared one as a
// Toucan, with studs (TSM ch.6), a cycle-only one with squares (diagram 1055.3); a track that gives way has nothing across the
// road (TSM ch.3 11.12). The United States paints a shared-use path's crossing as a crosswalk (MUTCD 9E.13). Elsewhere Taiwan's.
function cycleCrossing(scenery, way, line, nodes, country) {
  const node = way.nodes.map(id => nodes.get(id)?.tags).find(tags => tags?.highway === "crossing"), tags = { ...node, ...way.tags };
  const markings = tags["crossing:markings"], width = parseFloat(tags.width ?? "") || 0;
  if (markings === "no" || markings === "surface" || tags.crossing === "unmarked" || !markings && !["marked", "traffic_signals"].includes(tags.crossing)) return;
  const shared = ["yes", "designated", "permissive"].includes(tags.foot), signalled = tags.crossing === "traffic_signals" || tags["crossing:signals"] === "yes";
  const { asWalk, onlySignalled, rule } = countryData(country).cycleCrossing;
  if (asWalk === "always" || asWalk === "signalled-shared" && signalled && shared) scenery.crossings.push({ id: way.id, line, ...crossingStyle(way, nodes, country) });
  else if (!onlySignalled || signalled) scenery.cycle_crossings.push({ id: way.id, line, rule, ...(width && { width }) });
}

// Which roads a crossing way goes over, where its painting needs to know: round a corner over three arms or more (the plain
// painting runs them together; two it follows road by road); and on
// the mouth of a bridge, whose lanes a road across the junction would otherwise paint for. arms: [{ at, yaw, bridge }].
function crossingArms(scenery, ways, point) {
  const roads = [...ways.values()].filter(way => way.tags?.highway && roadHalfWidth({ ...way.tags, layer: 0 }) && !tagged(way.tags.tunnel));
  const heading = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
  for (const crossing of scenery.crossings) {
    const walk = ways.get(crossing.id);
    if (!walk || walk.tags.layer && walk.tags.layer !== "0") continue;
    let arms = roads.flatMap(road => road.nodes.flatMap((id, i) => {
      if (!walk.nodes.includes(id)) return [];
      const at = point(id), from = point(road.nodes[i - 1]) ?? at, to = point(road.nodes[i + 1]) ?? at;
      return at && (from !== at || to !== at) ? [{ at: at.slice(0, 2), yaw: heading(from, to), bridge: tagged(road.tags.bridge) }] : [];
    }));
    // Through the middle of a junction: no arm to tell apart, painted as any other.
    if (walk.nodes.some(id => roads.filter(road => road.nodes.includes(id)).length > 1)) continue;
    if (!arms.length) {
      // No shared node: the road segments the line goes through.
      arms = roads.flatMap(road => road.nodes.slice(1).flatMap((id, i) => {
        const [a, b] = [point(road.nodes[i]), point(id)], on = a && b && meeting(crossing.line, a, b);
        return on ? [{ at: on, yaw: heading(a, b), bridge: tagged(road.tags.bridge) }] : [];
      }));
      if (!arms.every(arm => arm.bridge)) continue;
    } else if (!arms.every(arm => arm.bridge) && arms.length < 3) continue;
    if (arms.length) crossing.arms = arms;
  }
}

// A crossing recorded only on its node is painted across the road it sits on, when the node says how it is marked.
function crossingNodes(scenery, ways, nodes, point, country) {
  const walks = [...ways.values()].filter(way => way.tags?.footway === "crossing" || way.tags?.path === "crossing" || way.tags?.cycleway === "crossing");
  const covered = new Set(walks.flatMap(way => way.nodes ?? []));
  for (const node of nodes.values()) {
    const tags = node.tags;
    if (tags?.highway !== "crossing" || covered.has(node.id) || !(tags["crossing:markings"] || tags.crossing_ref || ["marked", "zebra", "traffic_signals"].includes(tags.crossing))) continue;
    const road = [...ways.values()].find(way => way.nodes?.includes(node.id) && roadHalfWidth(way.tags ?? {}));
    const style = road && crossingStyle({ nodes: [node.id], tags: {} }, nodes, country);
    if (!style?.zebra) continue;
    const i = road.nodes.indexOf(node.id), at = point(node.id);
    const a = point(road.nodes[Math.max(0, i - 1)]) ?? at, b = point(road.nodes[Math.min(road.nodes.length - 1, i + 1)]) ?? at;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // A crossing way drawn here without sharing the node has painted it already.
    if (!length || scenery.crossings.some(c => Math.hypot((c.line[0][0] + c.line.at(-1)[0]) / 2 - at[0], (c.line[0][1] + c.line.at(-1)[1]) / 2 - at[1]) < 8)) continue;
    const half = roadHalfWidth(road.tags) + 0.75, n = [-(b[1] - a[1]) / length * half, (b[0] - a[0]) / length * half];
    scenery.crossings.push({ id: node.id, line: [[at[0] - n[0], at[1] - n[1]], [at[0] + n[0], at[1] + n[1]]], ...style, ...(underSignals({ nodes: [node.id] }, nodes) && { signals: true }) });
  }
}

// A vehicle way drawn clean through a building, in at one wall and out at another, is a way through it even where no tag says so.
// Clean: somewhere at least its own half width from the walls, so a corner the line only clips is not one. Marked inferred.
function impliedPassages(scenery, drives) {
  const fromWall = ([x, y], ring) => Math.min(...ring.map(([ax, ay], i) => {
    const [bx, by] = ring.at(i - 1), dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - ax - t * dx, y - ay - t * dy);
  }));
  for (const building of scenery.buildings) {
    if (building.min_height >= 0.5) continue;
    const ring = building.footprint;
    const [x0, y0, x1, y1] = ring.reduce(([x0, y0, x1, y1], [x, y]) => [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)], [Infinity, Infinity, -Infinity, -Infinity]);
    for (const { line, half } of drives) {
      let entered = false, deep = false;
      for (let i = 1, was = inside(line[0], ring); i < line.length; i++) {
        const a = line[i - 1], b = line[i];
        // A stretch clear of the outline's bounding box is outside it throughout.
        if (!was && (Math.max(a[0], b[0]) < x0 || Math.min(a[0], b[0]) > x1 || Math.max(a[1], b[1]) < y0 || Math.min(a[1], b[1]) > y1)) continue;
        const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.25));
        for (let k = 1; k <= n; k++) {
          const p = [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n], now = inside(p, ring);
          if (now && !was) { entered = true; deep = false; }
          if (now && entered && fromWall(p, ring) >= half) deep = true;
          if (!now && was && entered && deep) { scenery.passages.push({ line, half, height: 4.5, building: building.id, inferred: true }); entered = deep = false; i = line.length; k = n; }
          was = now;
        }
      }
    }
  }
}

// Splices `hole` (clockwise) into `ring` (counter-clockwise) at their closest pair of corners.
function slit(ring, hole) {
  let best = [Infinity, 0, 0];
  ring.forEach((a, i) => hole.forEach((b, j) => {
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (d < best[0]) best = [d, i, j];
  }));
  const [, i, j] = best;
  ring.splice(i + 1, 0, ...hole.slice(j), ...hole.slice(0, j + 1), ring[i]);
}

function inside([x, y], ring) {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) within = !within;
  }
  return within;
}

// How much of an outline its parts cover: the share of its area, and the square metres left over (grid of sample points).
function coverage(outline, parts) {
  const xs = outline.map(p => p[0]), ys = outline.map(p => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys);
  const n = 80, dx = (Math.max(...xs) - x0) / n, dy = (Math.max(...ys) - y0) / n;
  let all = 0, covered = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const p = [x0 + (i + 0.5) * dx, y0 + (j + 0.5) * dy];
    if (!inside(p, outline)) continue;
    all++;
    if (parts.some(part => inside(p, part.footprint))) covered++;
  }
  return { share: all ? covered / all : 0, left: (all - covered) * dx * dy };
}

// Do two footprints share ground (more than a shared edge)?
function overlaps(a, b) {
  const xs = a.map(p => p[0]), ys = a.map(p => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys);
  const dx = (Math.max(...xs) - x0) / 30, dy = (Math.max(...ys) - y0) / 30;
  let shared = 0;
  for (let i = 0; i < 30 && shared < 3; i++) for (let j = 0; j < 30 && shared < 3; j++) {
    const p = [x0 + (i + 0.5) * dx, y0 + (j + 0.5) * dy];
    if (inside(p, a) && inside(p, b)) shared++;
  }
  return shared >= 3;
}

// building:part elements belong to the building outline around them: they take its kind, colour, material and look. No
// mapped area is lost: the outline is left out only when parts that stand on the ground fill it (the OSM Simple 3D Buildings
// convention). Where they fill most of it, the rest is drawn no higher than the lowest piece around it (assumed: the
// outline's own height is that of the whole building and would swallow the parts); where they fill less, it stays as mapped.
// Where two pieces overlap and share a wall, `rank` says which is drawn in front: a lower part before a higher one, and every part
// before what is left of the outline (or the outline's parapet band would cut across the parts' windows). Pieces that only abut
// keep rank 0 and meet without a gap.
const FILLED = { share: 0.98, left_m2: 8 }, MOSTLY = 0.6;
function joinParts(buildings) {
  const outlines = buildings.filter(b => b.part === undefined), groups = new Map();
  for (const part of buildings) {
    if (part.part === undefined) continue;
    const centre = part.footprint.reduce((a, p) => [a[0] + p[0] / part.footprint.length, a[1] + p[1] / part.footprint.length], [0, 0]);
    const outline = outlines.filter(b => inside(centre, b.footprint)).sort((a, b) => Math.abs(area(a.footprint)) - Math.abs(area(b.footprint)))[0];
    if (part.part !== "yes") part.kind = part.part;
    else if (outline) part.kind = outline.kind;
    if (outline) (groups.get(outline) ?? groups.set(outline, []).get(outline)).push(part);
  }
  const dropped = new Set();
  for (const [outline, parts] of groups) {
    const standing = parts.filter(part => part.min_height <= outline.min_height + 0.5);
    const { share, left } = coverage(outline.footprint, standing);
    if (share >= FILLED.share && left <= FILLED.left_m2) dropped.add(outline);
    else if (share >= MOSTLY) {
      // Where the rest ends: the lowest roof of a standing part, or the underside of a raised one.
      const cap = Math.min(...parts.map(part => standing.includes(part) ? part.height : part.min_height));
      if (cap < outline.height) {
        const low = cap - 0.05; // a little under the part roof it meets, or the two would flicker
        outline.levels = Math.max(1, Math.round((low - outline.min_height) / 3.2));
        outline.height = low;
      }
    }
    const storeys = Math.max(...parts.map(part => part.levels));
    const pieces = [...parts].sort((a, b) => a.height - b.height);
    if (!dropped.has(outline)) pieces.push(outline); // last: behind every part it overlaps
    pieces.forEach((piece, k) => Object.assign(piece, {
      rank: Math.max(0, ...pieces.slice(0, k).filter(low => overlaps(piece.footprint, low.footprint)).map(low => low.rank + 1)),
      colour: piece.colour ?? outline.colour, material: piece.material ?? outline.material, variation: outline.variation,
      shop: piece.shop || outline.shop || outline.kind === "retail" || outline.kind === "commercial", look_storeys: storeys }));
  }
  return buildings.filter(b => !dropped.has(b));
}

export async function loadScenery(url, scene) {
  const origin = originOf(scene);
  if (!origin) throw new Error("此場景沒有地理原點（coordinate_frame.origin），無法對位 OSM 實景。");
  const read = async from => {
    const response = await fetch(from);
    if (!response.ok) throw new Error(`無法讀取 OSM 快照（${response.status}）`);
    return response.json();
  };
  const around = surroundingsFor(origin), second = footprintsFor(origin), heights = canopyFor(origin);
  const file = path => path && read(`/studio-api/osm-file/${encodeURIComponent(path)}`);
  // A copy of the project without these files (they are not in every export) shows the place without them: flat, with the mapped trees.
  const optional = path => path && file(path).catch(error => { console.info(`Drawn without ${path}:`, error); return null; });
  const model = cityModelFor(origin);
  const [roads, extra, footprints, canopy, elevation, laid, landmarks, city, shapes] = await Promise.all([read(url), file(around), file(second), optional(heights), optional(elevationFor(origin)), optional(landFor(origin)),
    optional(landmarksFor(origin)), optional(model.buildings), optional(model.shapes)]);
  const scenery = buildScenery(extra ? mergeOsm(roads, extra) : roads, origin, { country: countryOf(scene.map), footprints, cityModel: city && { ...city, ...shapes } });
  attachLandmarks(scenery.buildings, landmarks);
  // Kept apart from the mapped trees: those shape the drawn road (roadData), estimated positions must not.
  return { ...scenery, surroundings: around, ...(canopy && { canopy: readCanopy(canopy, enuProjector(origin)) }), ...(elevation && { elevation, laid }) };
}
