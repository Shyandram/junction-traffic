// What a mapped building is drawn with, and how its storeys and bays are laid out. The map gives the footprint, height,
// storeys, kind and now and then a colour or material; it has no picture of the building. Everything chosen here (wall
// material, window shape, which photographed facade) is typical for the kind of building in that country, NOT the real one.
// One building keeps one look: every choice follows from its kind, its tags and its own variation number.

// Layer numbers shared with wall-textures.js. Photographed facades count on from FACADE_BASE; FLAT_ROOF uses the concrete
// of the ground materials.
export const WALL_MATERIALS = ["tile", "tile_square", "plaster", "bare_concrete", "shutter", "corrugated", "brick", "brick_dark", "stone", "roof_tile"];
export const WALL_FACADES = ["glass", "ribbon", "brick_grid", "grey_piers", "brown_piers", "fins"];
export const FACADE_BASE = 16, FLAT_ROOF = 31;
// graded: tall sashes on the first floor, lower ones above; casement: a low two-light window. (7: building-abroad.js.)
export const OPENING = { blank: 0, sliding: 1, sash: 2, wide: 3, high: 4, graded: 5, casement: 6 };
// What the wall shader adds to a house type's wall (scenery/house-types.js): lap boards, stone lintels, stone courses at sills and
// heads, the pale bands of a mansion block, a timber frame, pale window surrounds, brick arches. Rides over the storeys and tint.
export const DRESS = { none: 0, laps: 1, lintels: 2, bands: 3, stripes: 4, timber: 5, surrounds: 6, arches: 7 }, DRESS_STEP = 2048;
// house: one painted front door with a fanlight (British and American houses).
// open: a shop with its shutter rolled up, lit at night; door: a stair or house door (the inferred street fronts).
export const GROUND = { same: 0, shutter: 1, glazing: 2, blank: 3, open: 4, door: 5, lobby: 6, house: 7 };
// The openings the wall shader cuts (wall-textures.js), also read by whatever hangs beside them: width, height and sill of
// the window shapes, and the heads of a shop front and of a door.
export const WINDOWS = { [OPENING.sliding]: [2.1, 1.4, 0.9], [OPENING.sash]: [1.1, 1.55, 0.85], [OPENING.wide]: [2.5, 1.45, 0.9],
  [OPENING.graded]: [1.15, 1.9, 0.65], [OPENING.casement]: [1.4, 1.3, 0.85] }; // graded: its ground floor
export const highWindow = floorH => [1.6, 0.8, Math.max(floorH - 1.25, 1)];
export const SHOP_HEAD = { below: 0.5, most: 3 }, DOOR_HEAD = { below: 0.4, most: 2.4 };

const material = name => WALL_MATERIALS.indexOf(name);
const facade = name => FACADE_BASE + WALL_FACADES.indexOf(name);
// Nominal metres per bay (assumed): windows of walls, and one photographed cell of each facade.
export const BAY = { sliding: 3.0, sash: 2.4, wide: 3.6, high: 4.0, blank: 3.0, graded: 2.2, casement: 2.7 };
const FACADE_BAY = { glass: 2.0, ribbon: 2.0, brick_grid: 3.2, grey_piers: 3.2, brown_piers: 3.2, fins: 2.6 };

// Paint and tile colours of walls the map gives none for; brick and stone keep the photograph's own colour (the values here
// only stand in while there is no picture).
const COLOURS = {
  tile: ["#d9d5ca", "#c9bba5", "#b7a08b", "#a8735d", "#e3e1db", "#a7aaaa", "#c6aa8c", "#93705f"],
  tile_square: ["#dedbd2", "#cfc5b4", "#bcc3c1", "#c2ac96"],
  plaster: ["#d6d0c4", "#cbc3b0", "#c5c3bd", "#bfae96", "#e0ddd5"],
  bare_concrete: ["#98958e", "#8d8b85", "#a3a099"],
  corrugated: ["#8f9598", "#777f83", "#9a9d97", "#6f7d74", "#8c6a5c"],
  brick: ["#a5624b"], brick_dark: ["#825349"], stone: ["#b4a67f"],
};
const NATURAL = new Set(["brick", "brick_dark", "stone"]);
const FACADE_STAND_IN = { glass: "#5a6269", ribbon: "#9aa09f", brick_grid: "#8a746a", grey_piers: "#6e6c6a", brown_piers: "#74625a", fins: "#77705f" };
// building:material and building:facade:material values that say which wall it is.
const TAGGED = {
  brick: "brick", brick_dark: "brick_dark", brickwork: "brick", stone: "stone", sandstone: "stone", limestone: "stone", granite: "stone",
  concrete: "bare_concrete", cement_block: "bare_concrete", plaster: "plaster", stucco: "plaster", render: "plaster",
  tiles: "tile", tile: "tile", ceramic: "tile", metal: "corrugated", metal_sheet: "corrugated", steel: "corrugated",
};

export const hex = text => [1, 3, 5].map(i => parseInt(text.slice(i, i + 2), 16) / 255);
export const random = (variation, k) => {
  const value = Math.sin((variation + 0.137) * (12.9898 + 7.77 * k) + k * 4.1414) * 43758.5453;
  return value - Math.floor(value);
};
const pick = (list, value) => list[Math.min(list.length - 1, Math.floor(value * list.length))];
// [["brick", 0.4], ...] -> one name, by weight.
const weighted = (list, value) => {
  let sum = 0;
  for (const [name, weight] of list) if (value < (sum += weight)) return name;
  return list.at(-1)[0];
};

const INDUSTRIAL = new Set(["industrial", "warehouse", "factory", "hangar", "manufacture"]);
const SHEDS = new Set(["garage", "garages", "shed", "roof", "greenhouse", "carport", "hut", "service"]);
const HOMES = new Set(["apartments", "residential", "dormitory", "house", "detached", "terrace", "semidetached_house"]);

// region: 0 Taiwan, 1 Britain, 2 United States, 3 a country without houses of its own here: plain walls and windows of no
// particular country.
// mapped: the building's mapped colour [r, g, b], or null.
export function wallLook(building, region, storeys, mapped = null) {
  const variation = Number.isFinite(building.variation) ? building.variation : 0.5;
  const r = k => random(variation, k);
  const kind = building.kind ?? "yes";
  const tagged = TAGGED[String(building.material ?? "").toLowerCase()];
  const shop = Boolean(building.shop) || kind === "retail" || kind === "commercial" || kind === "supermarket";
  let wall, opening = region === 0 ? "sliding" : region === 3 ? "casement" : "sash", ground = "same", photo = null;

  const usual = () => weighted(region === 1 ? [["brick", 0.45], ["brick_dark", 0.2], ["plaster", 0.2], ["stone", 0.15]]
    : region === 2 ? [["brick_dark", 0.35], ["brick", 0.3], ["bare_concrete", 0.2], ["plaster", 0.15]]
    : region === 3 ? [["plaster", 0.6], ["bare_concrete", 0.2], ["brick", 0.2]]
      : [["tile", 0.45], ["tile_square", 0.15], ["plaster", 0.25], ["bare_concrete", 0.15]], r(1));

  if (SHEDS.has(kind)) { wall = region === 1 ? "brick_dark" : "corrugated"; opening = "blank"; ground = "blank"; }
  else if (kind === "construction") { wall = "bare_concrete"; opening = "blank"; ground = "blank"; }
  else if (INDUSTRIAL.has(kind)) {
    wall = weighted(region === 0 ? [["corrugated", 0.6], ["bare_concrete", 0.4]] : [["corrugated", 0.4], ["brick", 0.35], ["bare_concrete", 0.25]], r(1));
    opening = "high";
  } else if (kind === "church" || kind === "temple" || kind === "cathedral") {
    wall = region === 1 ? "stone" : region === 2 ? "brick_dark" : "plaster";
    opening = "high";
  } else {
    wall = usual();
    const office = kind === "office" || kind === "commercial" && storeys >= 6 || kind === "hotel" && storeys >= 8;
    if (office) {
      photo = weighted(kind === "hotel" ? [["grey_piers", 0.5], ["brown_piers", 0.5]]
        : [["glass", 0.3], ["ribbon", 0.3], ["fins", 0.2], ["grey_piers", 0.2]], r(2));
      ground = "glazing";
    } else if (storeys >= 8) {
      if (r(3) < 0.6) photo = weighted([["brick_grid", 0.34], ["brown_piers", 0.33], ["grey_piers", 0.33]], r(2));
      else opening = "wide";
    } else if (kind === "apartments" && region === 0) opening = r(4) < 0.5 ? "wide" : "sliding";
    else if (kind === "school" || kind === "university" || kind === "hospital") opening = "wide";
    if (shop && !office) ground = region === 0 ? "shutter" : "glazing";
    else if (shop) ground = "glazing";
    else if (photo && HOMES.has(kind)) ground = "same";
  }
  if (tagged) { wall = tagged; photo = null; }
  if (String(building.material ?? "").toLowerCase() === "glass") { photo = "glass"; }
  // A building the map gives a colour keeps it: a photographed facade has its own, so such a building gets a plain wall.
  if (mapped && photo && photo !== "glass") photo = null;
  if (mapped && NATURAL.has(wall) && !tagged) wall = "plaster";

  const colour = mapped ?? hex(photo ? FACADE_STAND_IN[photo] : pick(COLOURS[wall], r(5)));
  return {
    layer: photo ? facade(photo) : material(wall),
    plain: photo ? material("bare_concrete") : material(wall), // parapet, roof band and walls too short for a bay
    opening: OPENING[photo ? "wide" : opening],
    ground: GROUND[ground],
    tint: Boolean(mapped) || !photo && !NATURAL.has(wall),
    colour,
    plainColour: photo ? hex(pick(COLOURS.bare_concrete, r(5))) : colour,
    bay: photo ? FACADE_BAY[photo] : BAY[opening],
    seed: r(6),
  };
}

// Where several houses stand under one mapped outline, each has its own tiles: the colour of plot `k` (picked, not known).
export const plotColour = (seed, k) => hex(pick([...COLOURS.tile, ...COLOURS.tile_square], random(seed, k + 11)));

// What a shop's traced room holds (wall-textures.js shopRoom): 0 shelves of goods, 1 tables, 2 a counter, 3 rails of clothes.
export const SHOP_LOOKS = 4;
// The room's seed also carries a sixteenth that all bays of one shop share (building-abroad.js): paint, depth and lights follow
// from it. The first DARK_KEYS of the sixteen are shops with their lights off at night (share assumed).
export const DARK_KEYS = 5;
// Roller blinds behind some shop windows: off-white, grey and beige cloth only, and their share of shops. Both ASSUMED.
export const BLINDS = [[0.45, 0.43, 0.37], [0.2, 0.21, 0.21], [0.33, 0.27, 0.18]], BLIND_SHARE = 0.14;
// The rendered or stone ground storey of a large wall (wall-scheme.js): a warm buff, linear colour, ASSUMED.
export const STONE_BASE = [0.23, 0.165, 0.095];
export const roomSeed = (look, own) => (look + 0.02 + 0.96 * own) / SHOP_LOOKS; // the look rides on the face's seed

// Storeys that fit between the building's base and the top of its top storey, as many as the map says unless that would
// make them lower than 2.2 m.
export function storeyLayout(levels, usable) {
  const wanted = Number.isFinite(levels) && levels >= 1 ? Math.round(levels) : Math.max(1, Math.round(usable / 3.2));
  const storeys = Math.min(wanted, Math.max(1, Math.floor(usable / 2.2)));
  return { storeys, floorH: usable / storeys };
}

// Runs of nearly straight wall of a counter-clockwise ring (a curved wall is many short edges): bays are laid out over a
// whole run, so a run starts and ends with a whole bay. Returns per edge { from, total }: metres of its run before it, and
// the run's length.
export function wallRuns(ring) {
  const n = ring.length;
  const edges = ring.map((a, i) => {
    const b = ring[(i + 1) % n];
    return { length: Math.hypot(b[0] - a[0], b[1] - a[1]), angle: Math.atan2(b[1] - a[1], b[0] - a[0]) };
  });
  const corner = i => {
    const turn = edges[i].angle - edges[(i + n - 1) % n].angle;
    return Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) > 0.21; // 12 degrees
  };
  let start = 0;
  while (start < n && !corner(start)) start++;
  if (start === n) start = 0;
  const out = new Array(n);
  for (let k = 0; k < n;) {
    const run = [(start + k) % n];
    for (k++; k < n && !corner((start + k) % n); k++) run.push((start + k) % n);
    const total = run.reduce((sum, i) => sum + edges[i].length, 0);
    let from = 0;
    for (const i of run) { out[i] = { from, total }; from += edges[i].length; }
  }
  return out;
}
