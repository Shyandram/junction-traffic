// Scan for a lane fed at a junction by more lanes than it can take: two or more lanes of one approach whose movements end on it.
//   node research/site-lane-feed.mjs CASE... (SNAPSHOTS=DIR for the saved snapshots of site-demand-measure.mjs)
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { placeArea, selectSite, selectSiteBounds } from "./site-selection.mjs";
import { PLACES } from "../studio/js/places.js";
import { CASE_CENTRES } from "./site-demand-case.mjs";

const root = new URL("../", import.meta.url);
const read = path => readFile(new URL(path, root));

async function input(id) {
  const place = PLACES.find(row => row.id === id);
  if (place) return { bytes: await read(place.snapshots[0].path), area: placeArea(place),
    settings: { drivingSide: place.drivingSide, ...(place.surroundings && { walkSource: await read(place.surroundings).catch(() => undefined) }) } };
  if (id === "hsinchu") return { bytes: await read("studio/fixtures/hsinchu-station-800x600.json"), settings: {},
    area: selectSiteBounds(JSON.parse(await read("studio/fixtures/hsinchu-bounds.json"))).area };
  return { bytes: await readFile(join(process.env.SNAPSHOTS, `${id}-150.json`)), settings: {}, area: selectSite(CASE_CENTRES[id].join(","), 150).area };
}

for (const id of process.argv.slice(2)) {
  const { bytes, area, settings } = await input(id);
  const rows = {};
  for (const demand of ["none", "normal"]) {
    const { map } = createApproximateSiteScenario(planSiteScenario(bytes, area, { trafficProfile: "mixed", ...settings, demand }));
    const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
    const fed = Map.groupBy(map.movements, row => `${row.outgoing_lane_id}|${lanes.get(row.incoming_lane_id).source_segment_id}:${lanes.get(row.incoming_lane_id).source_direction}`);
    rows[demand] = [...fed].map(([key, list]) => [key.split("|")[0], new Set(list.map(row => row.incoming_lane_id)).size]).filter(([, count]) => count > 1);
  }
  const text = list => `${list.length} lanes (worst ${Math.max(0, ...list.map(row => row[1]))}): ${list.sort((a, b) => b[1] - a[1]).slice(0, 4)
    .map(([lane, count]) => `${lane}<${count}`).join(" ")}`;
  console.log(`== ${id}\n  as tagged ${text(rows.none)}\n  inferred  ${text(rows.normal)}`);
}
