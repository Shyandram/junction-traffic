// Which type of house a mapped building most likely is. Maps give an outline and seldom more, so the type is INFERRED from
// the outline (size, front on a street, touching neighbours), the storeys, the kind and the town; it is typical of the town
// and NOT the real building. What the map does say (kind, storeys, height, material, colour, roof) always wins. The forms
// follow openly licensed photographs, listed in docs/superpowers/2026-12-26-house-types.md; every size and share is ASSUMED.
import { countryData } from "../countries/index.js";
import { footprintIndex, streetFinder } from "./building-front.js";

// storeys: where the map gives neither storeys nor height (storey: their height, metres).
// walls: [material, paint or null for the material's own, share]; paint fills the material, a mapped colour wins.
// side: paint of the walls that face no street. dress: what the wall shader adds (render/wall-looks.js DRESS).
// roof: along = eaves to the street with gables at the ends, gable = gable to the street, hip, flat; pitch: rise over run.
// opening: window shape (render/wall-looks.js OPENING). Parts: porch, bay (share), cross (front gables, share), rear (wooden back
// porches), rail (first-floor balcony), stoop (steps up to the door), cornice, chimneys, dormer (share).
const SLATE = ["#4d4e50", "#565450", "#45474b"], CLAY = ["#5b433a", "#503c35", "#63493d", "#554740"], SHINGLE = ["#4a4744", "#544c45", "#3f4245", "#4f443e", "#5d5a56"];
const RED = "#8a5748", STOCK = "#8f7a62", BUFF = "#a08e76", COMMON = "#8c7667";
const LAP = [["#d8d5cc", 0.24], ["#c9c2ab", 0.16], ["#9aa7ab", 0.14], ["#a9ad93", 0.12], ["#b9a88a", 0.12], ["#7c8a8c", 0.08], ["#8b7f6d", 0.08], ["#6f4f42", 0.06]].map(([paint, share]) => ["plaster", paint, share]);
export const TYPES = {
  // Chicago (Pilsen) and Oak Park
  us_flats: { country: "US", words: "二、三戶公寓", storeys: 2, storey: 3.2, unit: 7.6, opening: "sash", dress: "bands", side: COMMON, stoop: 1, bay: 0.7, cornice: true, rear: true,
    walls: [["brick", "#865346", 0.42], ["brick_dark", "#75433a", 0.2], ["brick", "#a2705b", 0.14], ["brick", "#a5957a", 0.14], ["brick_dark", "#6e5a4e", 0.1]], roof: { plan: "flat" } },
  us_cottage: { country: "US", words: "工人小屋", storeys: 1, storey: 3.4, unit: 7.6, opening: "sash", dress: "laps", walls: [...LAP.map(([m, c, s]) => [m, c, s * 0.7]), ["brick", "#8d5a4b", 0.3]],
    roof: { plan: "gable", pitch: 0.95, colours: SHINGLE }, attic: true },
  us_corner: { country: "US", words: "街角店面樓房", storeys: 3, storey: 3.4, unit: 7.6, opening: "sash", dress: "bands", side: COMMON, cornice: true, rear: true, shop: true,
    walls: [["brick", "#855244", 0.6], ["brick_dark", "#6d4238", 0.25], ["brick", "#a5855f", 0.15]], roof: { plan: "flat" } },
  us_block: { country: "US", words: "磚造商業樓", storeys: 2, storey: 4, unit: 12, opening: "wide", dress: "bands", side: COMMON, cornice: true,
    walls: [["brick", "#7d5242", 0.4], ["brick", "#9c8464", 0.35], ["brick_dark", "#6b5146", 0.25]], roof: { plan: "flat" } },
  us_court: { country: "US", words: "庭院式公寓", storeys: 3, storey: 3.1, unit: 11, opening: "sash", dress: "bands", side: COMMON, bay: 0.8,
    walls: [["brick", "#7c5645", 0.45], ["brick", "#96805f", 0.3], ["brick_dark", "#6a4a3e", 0.25]], roof: { plan: "flat" } },
  us_frame: { country: "US", words: "木造獨棟住宅（前門廊）", storeys: 2, storey: 2.9, unit: 40, opening: "sash", dress: "laps", porch: true, attic: true, chimneys: 1, dormer: 0.5, walls: [...LAP.map(([m, c, s]) => [m, c, s * 0.85]), ["plaster", "#cbbf9f", 0.1], ["brick", "#7f5b4a", 0.05]],
    roof: { plan: ["gable", "gable", "hip", "along"], pitch: 0.85, colours: SHINGLE } },
  us_garage: { country: "US", words: "後巷車庫", storeys: 1, storey: 2.7, opening: "blank", dress: "laps", walls: [...LAP.map(([m, c, s]) => [m, c, s * 0.7]), ["brick", COMMON, 0.3]], roof: { plan: ["gable", "gable", "flat"], pitch: 0.45, colours: SHINGLE } },
  // Britain
  gb_georgian: { country: "GB", words: "喬治式排屋", storeys: 4, storey: 3.2, unit: 6.5, opening: "graded", dress: "surrounds", stucco: true, rail: true, chimneys: 1,
    walls: [["brick", "#75604c", 0.5], ["brick", "#8a7257", 0.3], ["plaster", "#ddd6c5", 0.2]], roof: { plan: "along", pitch: 0.7, most: 2.4, colours: SLATE } },
  gb_victorian: { country: "GB", words: "維多利亞式磚造排屋", storeys: 2, storey: 3, unit: 5.4, opening: "sash", dress: "lintels", bay: 0.55, chimneys: 1,
    walls: [["brick", STOCK, 0.4], ["brick", RED, 0.45], ["plaster", "#d3ccbc", 0.15]], roof: { plan: "along", pitch: 0.8, colours: SLATE } },
  gb_gabled: { country: "GB", words: "臨街山牆排屋", storeys: 3, storey: 3, unit: 5.8, opening: "sash", dress: "lintels", bay: 0.75, cross: 0.85, chimneys: 1,
    walls: [["brick", RED, 0.55], ["brick", BUFF, 0.45]], roof: { plan: "along", pitch: 0.95, colours: [...SLATE, CLAY[1]] } },
  gb_painted: { country: "GB", words: "粉刷小排屋", storeys: 2, storey: 2.8, unit: 5, opening: "sash", chimneys: 1,
    walls: [["plaster", "#d9d5ca", 0.35], ["plaster", "#a9bccb", 0.15], ["plaster", "#d9cf9f", 0.15], ["plaster", "#b8c7a8", 0.1], ["plaster", "#d8b7a4", 0.1], ["brick", "#8e5c4b", 0.15]], roof: { plan: "along", pitch: 0.85, colours: SLATE } },
  gb_college: { country: "GB", words: "石灰岩學院", storeys: 3, storey: 3.4, unit: 12, opening: "casement", dress: "surrounds", chimneys: 1, cross: 0.25, quiet: true,
    walls: [["stone", "#c0b198", 0.6], ["stone", "#aca08a", 0.4]], roof: { plan: "along", pitch: 1, most: 5, colours: ["#6d675c", "#5b5a56"] } },
  gb_old: { country: "GB", words: "老鎮矮房（陡瓦頂）", storeys: 2, storey: 2.6, unit: 6, opening: "casement", chimneys: 1,
    walls: [["plaster", "#dcd8cd", 0.4], ["plaster", "#d9ccab", 0.2], ["brick", "#8b5b48", 0.4]], roof: { plan: "along", pitch: 1.1, colours: CLAY } },
  gb_timber: { country: "GB", words: "木構架老屋", storeys: 2, storey: 2.6, unit: 6, opening: "casement", dress: "timber", chimneys: 1,
    walls: [["plaster", "#ddd7c6", 1]], roof: { plan: "along", pitch: 1.15, colours: CLAY } },
  gb_brown: { country: "GB", words: "喬治式磚造街屋", storeys: 3, storey: 2.9, unit: 6.5, opening: "sash", dress: "arches", chimneys: 1,
    walls: [["brick", "#80604d", 0.45], ["brick", "#92624d", 0.3], ["plaster", "#dcd6c6", 0.25]], roof: { plan: "along", pitch: 0.75, colours: [...CLAY, SLATE[0]] } },
  gb_semi: { country: "GB", words: "雙拼或獨棟住宅", storeys: 2, storey: 2.7, unit: 7, opening: "wide", bay: 0.8, chimneys: 1,
    walls: [["brick", RED, 0.45], ["brick", "#9a7358", 0.25], ["plaster", "#dad4c5", 0.3]], roof: { plan: "hip", pitch: 0.85, colours: CLAY } },
  gb_mansion: { country: "GB", words: "紅磚公寓（mansion block）", storeys: 5, storey: 3.1, unit: 7.5, opening: "sash", dress: "stripes", bay: 0.85, cross: 0.7, chimneys: 1,
    walls: [["brick", "#885448", 0.75], ["brick", "#986453", 0.25]], roof: { plan: "along", pitch: 1.1, most: 3.6, colours: SLATE } },
  gb_garage: { country: "GB", words: "附屬小屋（樣子是假設的）", storeys: 1, storey: 2.5, opening: "blank", walls: [["brick", "#86604e", 0.6], ["brick", STOCK, 0.4]], roof: { plan: "along", pitch: 0.5, colours: [...CLAY, ...SLATE] } },
  // Taiwan
  tw_townhouse: { country: "TW", words: "透天厝", front: { balcony: 0.3, cage: 0.25, canopy: 0.2 } },
  tw_walkup: { country: "TW", words: "公寓", front: { balcony: 0.34, cage: 0.46, canopy: 0.14 } },
  tw_tower: { country: "TW", words: "電梯大樓", walls: [["tile", "#d2c6b2", 0.3], ["tile", "#b79f88", 0.25], ["tile", "#c9c8c3", 0.25], ["tile", "#8f7566", 0.12], ["tile", "#7a7672", 0.08]], opening: "wide", balconies: true },
  tw_sheet: { country: "TW", words: "鐵皮屋", storeys: 1, storey: 4, walls: [["corrugated", "#8f9598", 0.4], ["corrugated", "#7f9a90", 0.3], ["corrugated", "#a8aaa6", 0.3]], opening: "high", roof: { plan: ["gable", "along"], pitch: 0.22, colours: ["#5c7f6c", "#8a8d8e", "#6f3a30", "#4c6880"] } },
  tw_oldstreet: { country: "TW", words: "日治時期老街街屋（磚牆、山頭）", storeys: 2, storey: 3.8, walls: [["brick", "#8a5649", 0.6], ["plaster", "#b3a994", 0.4]], opening: "sash", dress: "surrounds", crown: true },
};

const TOWNS = [
  { id: "pilsen", country: "US", lat: 41.856, lon: -87.661, km: 4 },
  { id: "oakpark", country: "US", lat: 41.8885, lon: -87.7945, km: 5 },
  { id: "bloomsbury", country: "GB", lat: 51.5238, lon: -0.1295, km: 2 },
  { id: "hammersmith", country: "GB", lat: 51.4928, lon: -0.2248, km: 3 },
  { id: "oxford", country: "GB", lat: 51.752, lon: -1.2445, km: 5 },
  { id: "stalbans", country: "GB", lat: 51.7521, lon: -0.3399, km: 4 },
  { id: "cishan", country: "TW", lat: 22.8884, lon: 120.4813, km: 3, old: ["中山路"] }, // the Old Street is part of Zhongshan Road
];
export function townOf(origin, country) {
  if (!Number.isFinite(origin?.lat)) return null;
  const km = t => Math.hypot(t.lat - origin.lat, (t.lon - origin.lon) * Math.cos(t.lat * Math.PI / 180)) * 111.32;
  return TOWNS.filter(t => t.country === country && km(t) < t.km).sort((a, b) => km(a) - km(b))[0] ?? null;
}

const OUT = new Set(["garage", "garages", "shed", "carport", "hut"]);
const HOMES = new Set(["yes", "house", "terrace", "semidetached_house", "detached", "residential", "apartments", "dormitory", "hall_of_residence", "university accommodation"]);
const TRADE = new Set(["retail", "commercial", "supermarket", "pub", "kiosk"]);
const COLLEGE = new Set(["university", "college", "dormitory", "chapel"]);

// facts of one building -> [[type, share], ...] or null where the building keeps the plain look of its kind.
const RULES = {
  US(f, town) {
    if (OUT.has(f.kind) || !f.front && !f.known && f.area < 130 && f.kind === "yes") return [["us_garage", 1]];
    if (f.shop && f.area < 420) return [["us_corner", 1]];
    if (f.shop || f.kind === "office" && f.levels <= 5) return [["us_block", 1]];
    if (!HOMES.has(f.kind)) return null;
    if (town?.id === "oakpark") {
      if (f.area > 420 || f.kind === "apartments" && f.area > 250) return [["us_court", 1]];
      if (f.attached) return [["us_flats", 1]];
      return f.known && f.levels >= 3 ? [["us_flats", 1]] : [["us_frame", 1]];
    }
    if (f.area > 420) return [[f.levels >= 3 ? "us_court" : "us_block", 1]];
    if (f.kind === "house" || f.kind === "detached") return [[town ? "us_cottage" : "us_frame", 1]];
    if (!f.known) return f.area < 170 ? [["us_flats", 0.65], ["us_cottage", 0.35]] : [["us_flats", 1]];
    return f.levels <= 1 ? [["us_cottage", 1]] : f.levels === 2 && f.area < 170 ? [["us_flats", 0.7], ["us_cottage", 0.3]] : [["us_flats", 1]];
  },
  GB(f, town) {
    if (OUT.has(f.kind) || !f.known && !f.shop && (f.area < 28 || f.area < 60 && !f.attached && f.kind === "yes")) return [["gb_garage", 1]];
    if (!f.known && f.area < 28) return null; // a kiosk
    if (f.kind === "semidetached_house" || f.kind === "detached" || f.kind === "house" && !f.attached) return f.known && f.levels > 3 ? [["gb_gabled", 1]] : [["gb_semi", 1]];
    if (town?.id === "oxford" && COLLEGE.has(f.kind)) return f.area > 160 || f.levels > 3 ? [["gb_college", 1]] : [["gb_gabled", 0.5], ["gb_painted", 0.5]];
    const home = HOMES.has(f.kind) || f.kind === "university" && f.area <= 450, trade = TRADE.has(f.kind) || f.shop;
    if (!home && !trade || f.known && f.levels > 7 || f.area > (f.kind === "terrace" ? 3000 : f.known ? 700 : 450)) return null;
    switch (town?.id) {
      case "bloomsbury": return f.known && f.levels <= 2 ? [["gb_victorian", 1]] : [["gb_georgian", 1]];
      case "hammersmith": return trade && f.levels >= 5 ? null : f.known && f.levels >= 4 ? [["gb_mansion", 1]] : f.kind === "apartments" ? [["gb_mansion", 1]] : [["gb_victorian", 0.8], ["gb_gabled", 0.2]];
      case "oxford": return f.known && f.levels >= 4 ? [["gb_gabled", 1]] : [["gb_gabled", 0.35], ["gb_victorian", 0.3], ["gb_painted", 0.35]];
      case "stalbans": return f.known && f.levels >= 4 ? [["gb_brown", 1]] : trade ? [["gb_brown", 0.58], ["gb_old", 0.37], ["gb_timber", 0.05]]
        : [["gb_brown", 0.35], ["gb_old", 0.35], ["gb_victorian", 0.27], ["gb_timber", 0.03]];
      default: return f.known && f.levels >= 4 ? [["gb_mansion", 0.5], ["gb_brown", 0.5]] : [["gb_victorian", 0.6], ["gb_brown", 0.25], ["gb_painted", 0.15]];
    }
  },
  TW(f, town) {
    if (town?.old && f.streets.some(name => town.old.includes(name)) && !(f.known && f.levels > 3) && f.area < 500) return [["tw_oldstreet", 1]];
    if (["industrial", "warehouse"].includes(f.kind) && f.levels <= 2 || f.kind === "yes" && f.levels <= 1 && !f.measured) return [["tw_sheet", 1]];
    if (!HOMES.has(f.kind)) return null;
    if (f.levels >= 8) return [["tw_tower", 1]];
    return f.kind === "apartments" || f.area > 220 ? [["tw_walkup", 1]] : [["tw_townhouse", 1]];
  },
};

const sizeOf = ring => Math.abs(ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2);
// Another number from a building's own, for each choice about it.
const roll = (variation, k) => { const v = Math.sin((variation + 0.137) * (12.9898 + 7.77 * k) + k * 4.1414) * 43758.5453; return v - Math.floor(v); };
export const choose = (list, value) => { // by share; the shares need not add up to 1
  const all = list.reduce((sum, row) => sum + row.at(-1), 0);
  let sum = 0;
  for (const row of list) if (value * all < (sum += row.at(-1))) return row;
  return list.at(-1);
};

// Gives every building its type (building.house), the number its row shares (building.row: neighbours that touch and are
// about as large were most likely built together; its own number otherwise) and, where the map has neither storeys nor height, the type's.
export function assignHouses(scenery, country) {
  if (!RULES[country]) return;
  const town = townOf(scenery.origin, country), rules = RULES[country];
  const all = scenery.buildings.filter(b => b.rank === undefined && !(b.min_height >= 2) && b.footprint.length > 2);
  const footprints = scenery.buildings.filter(b => !(b.min_height >= 2)).map(b => b.footprint), built = footprintIndex(footprints);
  const street = streetFinder(scenery.road_data?.streets ?? [], footprints);
  const parent = all.map((_, i) => i), root = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const size = all.map(b => sizeOf(b.footprint)), corners = new Map(), touching = new Set();
  all.forEach((building, i) => { for (const [x, y] of building.footprint) {
    const key = `${Math.round(x * 2)},${Math.round(y * 2)}`, other = corners.get(key);
    if (other === undefined) { corners.set(key, i); continue; }
    if (other === i) continue;
    touching.add(i).add(other);
    if (Math.max(size[i], size[other]) < 1.4 * Math.min(size[i], size[other])) parent[root(i)] = root(other);
  } });
  all.forEach((building, i) => {
    const ring = building.footprint, sides = ring.map((a, k) => street(a, ring[(k + 1) % ring.length], ring));
    if (root(i) !== i) building.row = all[root(i)].variation;
    const facts = { kind: building.kind, area: size[i], levels: building.levels, known: Boolean(building.levels_mapped || building.measured), measured: Boolean(building.measured),
      front: sides.some(Boolean), streets: [...new Set(sides.map(s => s?.name).filter(Boolean))], shop: Boolean(building.shop) || TRADE.has(building.kind),
      attached: touching.has(i) || ring.some((a, k) => { const b = ring[(k + 1) % ring.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return l > 3 && built((a[0] + b[0]) / 2 + (b[1] - a[1]) / l * 0.6, (a[1] + b[1]) / 2 - (b[0] - a[0]) / l * 0.6); }) };
    const mix = rules(facts, town);
    if (!mix) return;
    building.house = choose(mix, roll(building.row ?? building.variation, 3))[0];
    const type = TYPES[building.house];
    if (type.storeys && !facts.known && !building.footprint_source) {
      building.levels = type.storeys;
      building.height = building.levels * type.storey + 0.6;
      building.levels_typical = true; // the roof stands on the storeys, as with mapped ones
    }
  });
}

// What the page says of it: which types stand here and on how many buildings, or that there are none for this country.
export function houseWords({ buildings = [], street } = {}) {
  if (!buildings.length || !street?.country) return "";
  if (!countryData(street.country).houseTypes) return "這個國家還沒有自己的房屋類型：牆、窗和屋頂畫成不屬於任何國家的樸素樣子，不是當地房屋的樣子。";
  const count = new Map();
  for (const { house } of buildings) if (house) count.set(house, (count.get(house) ?? 0) + 1);
  if (!count.size) return "";
  return `房屋類型是依輪廓大小、臨街面、相鄰與樓層，按這個城鎮常見的房子推定的，不是實物：${[...count].sort((a, b) => b[1] - a[1]).map(([id, n]) => `${TYPES[id].words} ${n} 棟`).join("、")}。`;
}
