// Street lamps the map does not have. Real streets in these towns are lit, so a lit or urban street without mapped lamps gets
// assumed ones, each marked `assumed`. Display only. Docs opened 2026-12-23; every value not in them is ASSUMED:
//   TW  市區道路及附屬工程設計規範 19.2 (illuminance and uniformity only) https://www.nlma.gov.tw/uploads/files/f12fc14604b223b3a54ee077adab5e97.pdf
//       Taipei City lighting office: spacing 3 to 4.5 times the column height https://pkl.gov.taipei (路燈裝設原則)
//   GB  Lincolnshire Street Lighting Design Guide v6.0 (2022), after BS 5489-1:2020: 0.8 m from carriageway to column face at
//       30 mph or less, at the rear of the footway where possible; 5 to 8 m columns on residential classes, 8 to 10 m on traffic
//       routes; LEDs at most 3000 K. https://www.lincolnshire.gov.uk/downloads/file/6874/annex-3-street-lighting-design-guide
//       Essex Design Guide: 6 m mounting height on urban private streets.
//   US  IDOT District 1 lighting guidelines (2025): poles 3 ft behind a barrier curb at 45 mph or less; 2700 to 4000 K.
//       https://apps1.dot.illinois.gov/eplan/desenv/Standards/District%201/D1Electrical_Lighting/LightingGuide_2025_Nov-Final.pdf
import { COUNTRIES, countryData, keepsLeft } from "../countries/index.js";
// Each country's lamps (countries/); a place with no practice of its own is given Taiwan's.
export const LAMP_PRACTICE = Object.fromEntries(COUNTRIES.map(c => [c.code, c.lamps]));
const practiceFor = country => countryData(country).lamps;
// Linear RGB of a black body at the colour temperature. Eyes and cameras adapt to the light of a lit street, so the colour drawn is
// taken part of the way to white (ADAPTED assumed: a photograph of Zhonghua Road, Taipei, at night shows grey asphalt, not brown).
const COLOUR = { 3000: [1, 0.45, 0.16], 4000: [1, 0.63, 0.38] };
const ADAPTED = 0.55;
export const lampColour = country => COLOUR[practiceFor(country).kelvin].map(v => v + (1 - v) * ADAPTED);

const MAJOR = new Set(["motorway", "trunk", "primary", "secondary"]);
const LIT_ROADS = new Set([...MAJOR, "tertiary", "unclassified", "residential", "living_street", "pedestrian"]);
const NARROW_M = 6;      // assumed: an alley or lane
const BUILT_M = 30;      // assumed: a street with a building this near is urban; so is a residential street or a built-up landuse
const URBAN_ROADS = new Set(["residential", "living_street", "pedestrian"]);
const URBAN_AREAS = new Set(["residential", "commercial", "industrial"]); // scenery/osm-scenery.js kinds
const CLEAR = { crossing: 2.5, post: 3, tree: 2.5, door: 1.5, wall: 0.5 }; // metres a column keeps free (assumed)
// Taiwanese lanes (巷, 弄: highway=service with service=alley) are lit. Hsinchu's public-road lamp register (data.gov.tw datasets
// 67726, 164304, 164306; 政府資料開放授權條款-第1版; read 2026-12-24), lamps and OpenStreetMap ways both clipped to the station
// fixture's 800 x 600 m: 133 lamps within 12 m of the 4.9 km of lanes, 73 % of that length within 15 m of a lamp, mostly 70 W on
// 7 m poles (some 3 m wall brackets). The lane spacing is fitted to the 73 % (35 m; 91 lamps: the register bunches them). One
// area of one city, applied to all of Taiwan. 市區道路及附屬工程設計規範 table 19.2.3 gives service roads 4 to 6 lux. Poles stand
// against the walls (setback and clearance assumed).
// The same count does NOT justify changing the street classes: residential 72 lamps and 78 % in the register against 93 and 97 %
// from the rule, tertiary 65 and 65 % against 89 and 90 %; the register cannot be shown complete (whole main-road stretches have
// none) and there is no second area's map to hold out.
const lane = (tags, country) => countryData(country).litLanes && tags.highway === "service" && tags.service === "alley";
const LANE_SETBACKS = [null, 0.2, 0.05], LANE_WALL_M = 0.1;
const SHIFTS = [0, 3, -3, 6, -6]; // along the kerb, to find a free spot
const MODEL = 7.747 / 7.42; // the streetlight model's top over its lamp head (render/props.js)

function segment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
}
function inside([x, y], ring) {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) within = !within;
  }
  return within;
}

// Things by the grid cells their box, grown by `reach`, covers: a large place has thousands, and every station of every street asks.
function grid(reach) {
  const cells = new Map(), cell = v => Math.floor(v / BUILT_M);
  return {
    add(points, item) {
      const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
      for (let x = cell(Math.min(...xs) - reach); x <= cell(Math.max(...xs) + reach); x++) for (let y = cell(Math.min(...ys) - reach); y <= cell(Math.max(...ys) + reach); y++) {
        const list = cells.get(`${x},${y}`);
        if (list) list.push(item); else cells.set(`${x},${y}`, [item]);
      }
    },
    at: p => cells.get(`${cell(p[0])},${cell(p[1])}`) ?? [],
  };
}

// roads, contains: of the drawn carriageway (carriageway.js); streets: the mapped ways with their tags; mapped: the map's own
// lamps. -> [{ position, yaw (towards the road), height (of the model), mounting_m, assumed: true }]
export function assumedLamps({ roads, contains, streets, buildings = [], crossings = [], trees = [], posts = [], doors = [], areas = [], mapped = [], country = null }) {
  const practice = practiceFor(country), leftHand = keepsLeft(country);
  const tagsOf = new Map(streets.map(street => [street.id, street.tags]));
  const builtUp = grid(0), houses = grid(BUILT_M), spots = grid(CLEAR.post), zebras = grid(CLEAR.crossing);
  for (const area of areas) if (URBAN_AREAS.has(area.kind)) builtUp.add(area.polygon, area.polygon);
  for (const { footprint, min_height } of buildings) if ((min_height ?? 0) < 2) houses.add(footprint, footprint);
  for (const [points, reach] of [[trees.map(t => t.position), CLEAR.tree], [posts, CLEAR.post], [doors, CLEAR.door]]) for (const p of points) spots.add([p], [p, reach]);
  for (const { line } of crossings) for (let i = 1; i < line.length; i++) zebras.add([line[i - 1], line[i]], [line[i - 1], line[i]]);
  const near = (p, reach) => houses.at(p).some(ring => inside(p, ring) || ring.some((b, i) => segment(p, ring.at(i - 1), b) <= reach));
  const free = (p, wall = CLEAR.wall, kerb = 0.2) => !contains(p, kerb) && !near(p, wall) && spots.at(p).every(([q, reach]) => Math.hypot(q[0] - p[0], q[1] - p[1]) >= reach)
    && !zebras.at(p).some(([a, b]) => segment(p, a, b) < CLEAR.crossing);
  // The lamps so far; a corner's neighbours count, so the reach is the longest spacing.
  const lit = grid(BUILT_M);
  for (const lamp of mapped) lit.add([lamp.position], lamp.position);
  const within = (p, reach) => lit.at(p).some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < reach);

  const out = [];
  // The wider roads first, so that a side street's lamps give way to theirs at the corner; lanes last.
  const lightable = road => LIT_ROADS.has(road.highway?.replace(/_link$/, "")) || road.highway === "service" && !["no", undefined].includes(tagsOf.get(road.id)?.lit)
    || lane(tagsOf.get(road.id) ?? {}, country);
  const order = [...roads].filter(lightable)
    .sort((a, b) => lane(tagsOf.get(a.id) ?? {}, country) - lane(tagsOf.get(b.id) ?? {}, country)
      || MAJOR.has(b.highway.replace(/_link$/, "")) - MAJOR.has(a.highway.replace(/_link$/, "")) || a.id - b.id);
  for (const road of order) {
    const tags = tagsOf.get(road.id) ?? {}, kind = road.highway.replace(/_link$/, "");
    if (tags.lit === "no" || kind === "motorway" && tags.lit !== "yes") continue;
    const stations = road.centre.reduce((sums, p, i) => (sums.push(i ? sums[i - 1] + Math.hypot(p[0] - road.centre[i - 1][0], p[1] - road.centre[i - 1][1]) : 0), sums), []);
    const total = stations.at(-1), widths = road.left.map((p, i) => Math.hypot(p[0] - road.right[i][0], p[1] - road.right[i][1]));
    const width = [...widths].sort((a, b) => a - b)[widths.length >> 1];
    const { height_m, spacing_m } = practice[lane(tags, country) ? "lane" : MAJOR.has(kind) ? "major" : width < NARROW_M ? "narrow" : "minor"];
    // Arrangement by width over height (assumed): one side, then staggered, then opposite. One-way: the kerb traffic keeps to.
    const oneway = tags.oneway === "yes" || tags.junction === "roundabout" ? 1 : tags.oneway === "-1" ? -1 : 0;
    const arrangement = oneway || width <= height_m ? "single" : width <= 1.5 * height_m ? "staggered" : "opposite";
    const run = [road.centre.at(-1)[0] - road.centre[0][0], road.centre.at(-1)[1] - road.centre[0][1]];
    // The same side whichever way the way was drawn: the one facing north, or east for a north-south street.
    const usual = oneway ? (leftHand ? "left" : "right") === "left" === oneway > 0 ? "left" : "right" : (run[0] - run[1] >= 0 ? "left" : "right");
    const at = s => {
      let i = 1;
      while (i < stations.length - 1 && stations[i] < s) i++;
      const t = (s - stations[i - 1]) / (stations[i] - stations[i - 1] || 1), mix = list => [0, 1].map(k => list[i - 1][k] + (list[i][k] - list[i - 1][k]) * t);
      return { left: mix(road.left), right: mix(road.right), centre: mix(road.centre) };
    };
    for (let k = 0, s = Math.min(spacing_m / 2, total / 2); s < total; k++, s += spacing_m) {
      const sides = arrangement === "opposite" ? ["left", "right"] : arrangement === "single" ? [usual] : [k % 2 ? (usual === "left" ? "right" : "left") : usual];
      for (const side of sides) for (const shift of SHIFTS) {
        if (s + shift < 0 || s + shift > total) continue;
        const here = at(s + shift), edge = here[side], half = Math.hypot(edge[0] - here.centre[0], edge[1] - here.centre[1]) || 1;
        const n = [(edge[0] - here.centre[0]) / half, (edge[1] - here.centre[1]) / half];
        const behind = setback => [edge[0] + n[0] * setback, edge[1] + n[1] * setback];
        let position = behind(practice.setback_m), room = free(position);
        if (!room && lane(tags, country)) for (const setback of LANE_SETBACKS.slice(1)) if ((room = free(behind(setback), LANE_WALL_M, 0))) { position = behind(setback); break; }
        // Unlit unless the map says it is lit or the street is urban here.
        if (tags.lit === undefined && !URBAN_ROADS.has(kind) && !lane(tags, country) && !near(here.centre, BUILT_M) && !builtUp.at(here.centre).some(ring => inside(here.centre, ring))) continue;
        if (within(position, spacing_m * (arrangement === "opposite" ? 0.3 : 0.6))) break;
        if (!room) continue;
        lit.add([position], position);
        out.push({ position, yaw: Math.atan2(-n[1], -n[0]), height: height_m * MODEL, mounting_m: height_m, assumed: true });
        break;
      }
    }
  }
  return out;
}
