// The trees and street furniture the map records, as points to draw (render/street-furniture.js). Only mapped things: heights and
// row spacing the map does not give are typical (assumed), and what has no convincing model is counted, not drawn.
const ROW_SPACING_M = 7; // tree_row says where the row runs, not where each tree stands (assumed)
const DOUBLE_M = 3;      // a row does not repeat a tree that is also mapped by itself

const hash = value => {
  let h = 2166136261;
  for (const c of String(value)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0) / 4294967296;
};
export const compass = value => Number.isFinite(parseFloat(value)) ? (90 - parseFloat(value)) * Math.PI / 180 : null; // OSM direction: degrees from north
// One name per mapped thing, or [null, why] for what is recorded but not drawn.
function kindOf(tags) {
  if (tags.natural === "tree") return ["tree"];
  if (tags.amenity === "bench") return [tags.backrest === "no" ? "bench_backless" : "bench"];
  if (tags.amenity === "waste_basket") return ["bin"];
  if (tags.barrier === "bollard") return [tags.material === "wood" ? "bollard_wood" : "bollard"];
  if (tags.amenity === "post_box") return ["post_box", tags["post_box:type"]];
  if (tags.amenity === "telephone") return tags.booth === "K6" ? ["phone_k6"] : [null, `telephone (${tags.booth ?? "type unknown"})`];
  if (tags.highway === "bus_stop") return ["bus_stop"];
  if (tags.emergency === "fire_hydrant") return tags["fire_hydrant:type"] === "underground" ? [null, "underground hydrant (nothing above ground)"] : ["hydrant"];
  if (tags.amenity === "shelter") return [null, "shelter mapped as a point (form unknown)"];
  if (tags.advertising) return [null, `advertising ${tags.advertising}`];
  if (tags.amenity === "bicycle_parking") return [null, "bicycle stands"];
  if (tags.amenity === "recycling" || tags.amenity === "clock" || tags.man_made === "surveillance" || tags.man_made === "utility_pole") return [null, tags.amenity ?? tags.man_made];
  if (tags.barrier === "gate" || tags.barrier === "swing_gate" || tags.barrier === "lift_gate" || tags.barrier === "wicket_gate") return [null, "gate off a wall or fence"];
  return null;
}

const underground = tags => Number(tags.level) < 0 || Number(tags.layer) < 0;

// Cuts `half` metres either side of each gate node out of the barrier lines that hold it and returns the gates.
function gates(barriers, ways, nodes, point, half = 0.6) {
  const out = [], used = new Set();
  for (const barrier of [...barriers]) {
    const way = ways.get(barrier.id), ids = way?.nodes?.filter(id => point(id)) ?? [];
    const cuts = [];
    let along = 0;
    const at = ids.map((id, i) => along += i ? Math.hypot(point(id)[0] - point(ids[i - 1])[0], point(id)[1] - point(ids[i - 1])[1]) : 0);
    ids.forEach((id, i) => {
      if (nodes.get(id)?.tags?.barrier !== "gate" || used.has(id)) return;
      used.add(id);
      const a = point(ids[Math.max(0, i - 1)]), b = point(ids[Math.min(ids.length - 1, i + 1)]);
      out.push({ id, kind: "gate", position: point(id), yaw: Math.atan2(b[1] - a[1], b[0] - a[0]) + Math.PI / 2, height: barrier.kind === "wall" ? 1.9 : 1.2 });
      cuts.push([at[i] - half, at[i] + half]);
    });
    if (!cuts.length) continue;
    const spot = s => {
      const i = Math.max(1, at.findIndex(value => value >= s)), a = point(ids[i - 1]), b = point(ids[i]), t = (s - at[i - 1]) / (at[i] - at[i - 1] || 1);
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    };
    const pieces = [];
    let from = 0;
    for (const [start, end] of [...cuts, [along, along]]) {
      if (start - from > 0.05) pieces.push([spot(from), ...ids.filter((id, i) => at[i] > from && at[i] < start).map(point), spot(start)]);
      from = Math.max(from, end);
    }
    barriers.splice(barriers.indexOf(barrier), 1, ...pieces.map(line => ({ ...barrier, line })));
  }
  return { out, used };
}

// -> { things: [{ id, kind, position, yaw?, height?, shelter? }], trees, canopies: [{ id, polygon }], undrawn: { why: count } }
// vending: draw mapped drink machines. tactile: also answer where the map says a crossing has no tactile paving (noTactile).
export function streetThings({ ways, nodes, point, barriers, radius = Infinity, vending = false, tactile = false }) {
  const things = [], trees = [], canopies = [], undrawn = {};
  const near = position => Math.hypot(...position) <= radius;
  const skip = why => undrawn[why] = (undrawn[why] ?? 0) + 1;
  // What the map says the tree is goes with it (render picks the model); `seed` varies trees by identity, not by list order.
  const tree = (id, position, tags) => {
    const taxon = ["species", "species:en", "species:zh", "species:zh-Hant", "genus", "genus:en", "genus:zh", "taxon"].map(key => tags[key]).filter(Boolean).join(" ");
    return { id, position, height: parseFloat(tags.height ?? "") || 6 + hash(id) * 5, seed: hash(`${id}:form`),
      ...(parseFloat(tags.height) > 0 && { mapped: true }),
      ...(taxon && { taxon }), ...(tags.leaf_type === "needleleaved" && { needles: true }) };
  };
  const gate = gates(barriers, ways, nodes, point);
  things.push(...gate.out);
  for (const node of nodes.values()) {
    const tags = node.tags;
    if (!tags || gate.used.has(node.id)) continue;
    const kind = vending && tags.amenity === "vending_machine" ? ["vending"] : kindOf(tags);
    if (!kind) continue;
    const position = point(node.id);
    if (!position || !near(position)) continue;
    if (underground(tags)) { skip("below ground"); continue; }
    const [name, why] = kind;
    if (!name) { skip(why); continue; }
    if (name === "tree") { trees.push(tree(node.id, position, tags)); continue; }
    if (name === "post_box" && why === "wall") { skip("wall post box (which wall is unknown)"); continue; }
    things.push({ id: node.id, kind: name, position, yaw: compass(tags.direction), ...(tags.shelter === "yes" && { shelter: true }), ...(why && { type: why }) });
  }
  for (const way of ways.values()) {
    const tags = way.tags ?? {};
    const line = (way.nodes ?? []).map(point).filter(Boolean);
    if (line.length < 2 || !line.some(near)) continue;
    if (tags.natural === "tree_row") {
      // Evenly along the whole row, not restarted at each vertex.
      let along = 0, next = 0;
      for (let i = 1; i < line.length; i++) {
        const [a, b] = [line[i - 1], line[i]], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        for (; next <= along + length; next += ROW_SPACING_M) {
          const t = length ? (next - along) / length : 0, position = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
          if (!trees.some(other => Math.hypot(other.position[0] - position[0], other.position[1] - position[1]) < DOUBLE_M)) trees.push(tree(`${way.id}:${next}`, position, tags));
        }
        along += length;
      }
    } else if (tags.amenity === "shelter") {
      if (underground(tags)) skip("below ground");
      else canopies.push({ id: way.id, polygon: line });
    } else if (tags.amenity === "bench") {
      const a = line[0], b = line.at(-1);
      things.push({ id: way.id, kind: tags.backrest === "no" ? "bench_backless" : "bench", position: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], yaw: compass(tags.direction),
        along: Math.atan2(b[1] - a[1], b[0] - a[0]) });
    } else if (tags.amenity === "bicycle_parking") skip("bicycle stands");
    else if (tags.barrier === "bollard") skip("bollard row (spacing unknown)");
  }
  const noTactile = tactile ? [...nodes.values()].filter(node => node.tags?.tactile_paving === "no" && point(node.id)).map(node => point(node.id)) : null;
  return { things, trees, canopies, undrawn, ...(noTactile && { noTactile }) };
}
