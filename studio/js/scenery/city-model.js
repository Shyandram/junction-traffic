// Buildings of a measured city model (PLATEAU, cut by research/plateau-cut.py) in place of the map's: outline, height, storeys and use
// are the model's, and where the cut has them the real roof and wall surfaces (render/city-shapes.js). The map keeps its buildings
// where the model has none. Nothing of a model building is cut back for a road: where the two disagree it is counted and said.
import { boxOf, inside, meet, samples } from "./footprints.js";

const TAKEN = 0.3; // [假設] this much of a mapped building's ground inside the model's: it is one the model has
// Building_usage.xml of the model -> the map's word, for the look of the walls. 413, 414: homes over shops.
const KIND = { 401: "office", 402: "commercial", 403: "hotel", 404: "commercial", 411: "house", 412: "apartments", 413: "apartments", 414: "apartments",
  415: "house", 421: "government", 422: "public", 431: "warehouse", 441: "industrial" };

const area = ring => ring.reduce((sum, a, i) => { const b = ring[(i + 1) % ring.length]; return sum + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

/** model: { credit, words, buildings: [{ id, use, height_m, floors?, ring: [[lon, lat]] }], shapes?: { id: { o, v, roof, wall } } } */
export function replaceBuildings(scenery, model, project, near = () => true) {
  const made = [];
  for (const row of model.buildings) {
    const footprint = row.ring.map(([lon, lat]) => project(lat, lon));
    if (footprint.length < 3 || !near(footprint)) continue;
    if (area(footprint) < 0) footprint.reverse();
    const cut = model.shapes?.[row.id], shape = cut && metres(cut, project);
    // The block's height is the usual one of its roof: a tower on a wide foot stands far over it, and has its windows to the top.
    const top = shape ? Math.max(0, ...shape.wall.flat().map(i => shape.points[i][2])) : 0, height = top > 1.4 * row.height_m ? top : row.height_m;
    made.push({ id: row.id, footprint, height, min_height: 0, kind: KIND[row.use] ?? "yes", measured: true, ...(row.floors && { levels_mapped: true }),
      levels: row.floors ?? Math.max(1, Math.round(height / 3.5)), roof: "flat", roof_colour: null, colour: null, material: null,
      shop: ["402", "404", "413", "414"].includes(row.use), variation: hash(row.id), ...(shape && { shape }) });
  }
  const boxes = made.map(b => boxOf(b.footprint));
  const taken = building => {
    const box = boxOf(building.footprint), by = made.filter((_, i) => meet(boxes[i], box)), ground = by.length ? samples(building.footprint) : [];
    return ground.filter(p => by.some(b => inside(p, b.footprint))).length > TAKEN * ground.length;
  };
  const kept = scenery.buildings.filter(building => !taken(building));
  scenery.city_model = { placed: made.length, shaped: made.filter(b => b.shape).length, replaced: scenery.buildings.length - kept.length, kept: kept.length };
  scenery.city_model.words = `${made.length} 棟建物的輪廓、高度與樓層取自${model.credit}，取代地圖上的 ${scenery.city_model.replaced} 棟；${
    scenery.city_model.shaped ? `其中 ${scenery.city_model.shaped} 棟連屋頂與外牆的形狀也是模型的（航測）。` : "畫成平頂的方塊。"}外牆的窗戶、材質與顏色不是實物；範圍外的 ${kept.length} 棟仍是地圖的。`;
  scenery.buildings = [...kept, ...made];
  scenery.attribution += `；${model.credit}`;
}

// The map's small "building" (or "roof") over a mapped subway stair is its entrance: one low storey of glass, not a house of three.
// [assumed] how small, how near and how high; it stays where the model has nothing.
const ENTRANCE = { most_m2: 75, near_m: 4, height_m: 3.1 };
export function stationEntrances(buildings, stairs) {
  for (const building of buildings) {
    if (building.measured || building.levels_mapped || !["yes", "roof"].includes(building.kind) || Math.abs(area(building.footprint)) > ENTRANCE.most_m2) continue;
    if (stairs.some(p => inside(p, building.footprint) || building.footprint.some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < ENTRANCE.near_m)))
      Object.assign(building, { kind: "station_entrance", height: ENTRANCE.height_m, levels: 1 });
  }
}

// A shape's vertices in the map's metres, heights over the ground.
function metres({ o: [lon, lat], v, roof, wall }, project) {
  const points = [];
  for (let i = 0; i < v.length; i += 3) points.push([...project((lat + v[i + 1]) / 1e7, (lon + v[i]) / 1e7), v[i + 2] / 100]);
  return { points, roof, wall };
}
