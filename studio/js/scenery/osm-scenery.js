// Real-world surroundings from an OpenStreetMap snapshot: building footprints with heights, land use and
// natural areas, water, railways, barriers and individual trees, projected into the scene's ENU frame
// with the same WGS84 → ENU transform the core uses (origin = scene.map.coordinate_frame.origin).
// The result feeds renderer.setScenery(); roads still come from the scene map itself.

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
  residential: "residential", commercial: "commercial", retail: "commercial", industrial: "industrial", construction: "bare",
  grass: "grass", meadow: "grass", village_green: "grass", recreation_ground: "grass", farmland: "farmland", orchard: "farmland",
  forest: "forest", cemetery: "grass", railway: "bare", brownfield: "bare", greenfield: "grass",
};
const NATURAL_KIND = { wood: "forest", scrub: "scrub", grassland: "grass", heath: "scrub", water: "water", wetland: "wetland",
  sand: "sand", beach: "sand", bare_rock: "rock", scree: "rock" };
const LEISURE_KIND = { park: "grass", pitch: "pitch", playground: "grass", garden: "grass", golf_course: "grass", sports_centre: "pitch" };

function buildingHeight(tags) {
  const parse = value => {
    const number = parseFloat(String(value).replace(",", "."));
    return Number.isFinite(number) ? number : null;
  };
  const height = parse(tags.height) ?? parse(tags["building:height"]);
  if (height) return Math.min(400, height);
  const levels = parse(tags["building:levels"]);
  if (levels) return Math.min(400, levels * 3.2 + (tags.roof_levels ? parse(tags.roof_levels) * 2 : 0.6));
  const type = tags.building;
  if (["house", "detached", "garage", "garages", "shed", "hut", "kiosk", "roof"].includes(type)) return type === "roof" ? 4 : 5;
  if (["apartments", "residential"].includes(type)) return 14;
  if (["commercial", "office", "retail", "hotel"].includes(type)) return 16;
  if (["industrial", "warehouse"].includes(type)) return 9;
  return 9; // typical 3-storey Taiwanese street building
}

function area(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

// Hash for stable per-object variation (colors, roof styles).
function hash(value) {
  let h = 2166136261;
  const text = String(value);
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

export function buildScenery(osm, origin, { radius = Infinity } = {}) {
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
  const scenery = { origin, buildings: [], areas: [], water: [], railways: [], barriers: [], trees: [], lamps: [], attribution: "© OpenStreetMap contributors" };

  const addPolygon = (points, tags, id) => {
    if (points.length < 3 || !near(points)) return;
    const ccw = area(points) < 0 ? [...points].reverse() : points;
    if (tags.building || tags["building:part"]) {
      const height = buildingHeight(tags);
      const minHeight = parseFloat(tags.min_height ?? "") || (parseFloat(tags["building:min_level"] ?? "") * 3.2 || 0);
      scenery.buildings.push({ id, footprint: ccw, height, min_height: minHeight, kind: tags.building ?? "yes",
        levels: parseFloat(tags["building:levels"] ?? "") || Math.max(1, Math.round(height / 3.2)),
        roof: tags["roof:shape"] ?? (height < 7 && hash(id) < 0.4 ? "gabled" : "flat"),
        colour: tags["building:colour"] ?? null, variation: hash(id) });
      return;
    }
    const kind = (tags.natural === "water" || tags.waterway === "riverbank" || tags.water) ? "water"
      : LANDUSE_KIND[tags.landuse] ?? NATURAL_KIND[tags.natural] ?? LEISURE_KIND[tags.leisure] ?? (tags.amenity === "parking" ? "parking" : null);
    if (!kind) return;
    if (kind === "water") scenery.water.push({ id, polygon: ccw });
    else scenery.areas.push({ id, polygon: ccw, kind });
  };

  for (const way of ways.values()) {
    const tags = way.tags ?? {};
    const closed = way.nodes?.length > 3 && way.nodes[0] === way.nodes.at(-1);
    if (closed && (tags.building || tags["building:part"] || tags.landuse || tags.natural || tags.leisure || tags.amenity === "parking" || tags.water)) {
      addPolygon(ring(way), tags, way.id);
      continue;
    }
    const line = (way.nodes ?? []).map(point).filter(Boolean);
    if (line.length < 2 || !near(line)) continue;
    if (tags.railway && !["abandoned", "razed", "proposed"].includes(tags.railway)) {
      scenery.railways.push({ id: way.id, line, kind: tags.railway, bridge: tags.bridge === "yes", tunnel: tags.tunnel === "yes" });
    } else if (tags.waterway && ["river", "stream", "canal", "ditch", "drain"].includes(tags.waterway)) {
      scenery.water.push({ id: way.id, line, width: tags.waterway === "river" ? 12 : tags.waterway === "canal" ? 8 : 2.5 });
    } else if (tags.barrier && ["wall", "fence", "guard_rail", "hedge", "retaining_wall", "city_wall"].includes(tags.barrier)) {
      scenery.barriers.push({ id: way.id, line, kind: tags.barrier });
    } else if (tags.natural === "tree_row") {
      for (let i = 0; i < line.length - 1; i++) {
        const [a, b] = [line[i], line[i + 1]];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        for (let s = 0; s < length; s += 7) scenery.trees.push({ position: [a[0] + (b[0] - a[0]) * s / length, a[1] + (b[1] - a[1]) * s / length], height: 7 + hash(`${way.id}${s}`) * 4 });
      }
    }
  }
  // Multipolygon relations (outer rings only; inner courtyards are ignored in this approximation).
  for (const element of osm.elements ?? []) {
    if (element.type !== "relation" || element.tags?.type !== "multipolygon") continue;
    for (const member of element.members ?? []) {
      if (member.type !== "way" || member.role !== "outer") continue;
      const way = ways.get(member.ref);
      if (way?.nodes?.[0] === way?.nodes?.at(-1)) addPolygon(ring(way), element.tags, `${element.id}-${member.ref}`);
    }
  }
  for (const node of nodes.values()) {
    const tags = node.tags;
    if (!tags) continue;
    if (tags.natural === "tree") {
      const position = project(node.lat, node.lon);
      if (Math.hypot(...position) <= radius) scenery.trees.push({ position, height: parseFloat(tags.height ?? "") || 6 + hash(node.id) * 5 });
    } else if (tags.highway === "street_lamp") {
      const position = project(node.lat, node.lon);
      if (Math.hypot(...position) <= radius) scenery.lamps.push({ position });
    }
  }
  return scenery;
}

export async function loadScenery(url, scene) {
  const origin = originOf(scene);
  if (!origin) throw new Error("此場景沒有地理原點（coordinate_frame.origin），無法對位 OSM 實景。");
  const response = await fetch(url);
  if (!response.ok) throw new Error(`無法讀取 OSM 快照（${response.status}）`);
  return buildScenery(await response.json(), origin);
}
