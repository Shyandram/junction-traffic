// For each entry of a place that has volume and no route out (demand.roads_without_exit), what lies downstream of it.
//   node research/site-demand-entries.mjs CASE...   (cases as in site-demand-measure.mjs; saved snapshots from SNAPSHOTS=DIR)
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { placeArea, selectSite, selectSiteBounds } from "./site-selection.mjs";
import { PLACES } from "../studio/js/places.js";
import { CASE_CENTRES } from "./site-demand-case.mjs";
const ids = process.argv.slice(2);
const tree = fileURLToPath(new URL("../", import.meta.url));

const read = path => readFile(path.startsWith("/") ? path : `${tree}/${path}`);
for (const id of ids) {
  const place = PLACES.find(row => row.id === id);
  const [path, area] = place ? [place.snapshots[0].path, placeArea(place)] :
    id === "hsinchu" ? ["studio/fixtures/hsinchu-station-800x600.json", selectSiteBounds(JSON.parse(await read("studio/fixtures/hsinchu-bounds.json"))).area] :
    [`${process.env.SNAPSHOTS}/${id}-150.json`, selectSite(CASE_CENTRES[id].join(","), 150).area];
  const bytes = await read(path);
  const plan = planSiteScenario(bytes, area, { trafficProfile: "mixed", demand: "normal", drivingSide: place?.drivingSide,
    ...(place?.surroundings && { walkSource: await read(place.surroundings).catch(() => undefined) }) });
  const { demand } = createApproximateSiteScenario(plan, { seed: 1, mixPlace: place }).manifest.generation;
  const map = plan.map, byId = new Map(map.lanes.map(l => [l.id, l]));
  const length = l => l.centerline_m.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - l.centerline_m[i][0], p[1] - l.centerline_m[i][1]), 0);
  const show = l => { const t = plan.ways.get(l.source_way_id) ?? {}; const [a, b] = [l.centerline_m[0], l.centerline_m.at(-1)];
    return `${l.id.slice(4)} ${t.name ?? t.highway} oneway=${t.oneway ?? "-"} ${Math.round(length(l))}m (${Math.round(a[0])},${Math.round(a[1])})>(${Math.round(b[0])},${Math.round(b[1])}) succ=${l.successors.length} ${l.allowed_types.join("/")}`; };
  console.log(`== ${id} half=${area.half_size_m ?? JSON.stringify(area.bounds)} total=${demand.vehicles_per_hour}`);
  const names = new Set((demand.roads_without_exit ?? []).filter(r => r.vehicles_per_hour >= 20).map(r => r.road));
  const hasPred = new Set(map.lanes.flatMap(l => l.successors));
  const entries = map.lanes.filter(l => !hasPred.has(l.id) && l.allowed_types.includes("car") &&
    names.has((t => t.name ?? t.ref ?? t.highway)(plan.ways.get(l.source_way_id) ?? {})));
  for (const e of entries) {
    const seen = new Set([e.id]), queue = [e.id];
    while (queue.length) for (const n of byId.get(queue.shift()).successors) if (byId.get(n)?.allowed_types.includes("car") && !seen.has(n)) { seen.add(n); queue.push(n); }
    const dead = [...seen].map(i => byId.get(i)).filter(l => !l.successors.some(n => byId.get(n)?.allowed_types.includes("car")));
    console.log(` entry ${show(e)} reaches ${seen.size} lanes`);
    for (const d of dead.slice(0, 6)) console.log(`    ends at ${show(d)}`);
  }
}
