// node research/land-cut.mjs <place id>: works out the drawn land of a place that has an elevation cut and writes its land.json, so
// that the page need not (studio/js/scenery/terrain.js). To be run again when the place's roads, elevation or the land's rules
// change; terrain.test.mjs fails until it is.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { PLACES } from "../studio/js/places.js";
import { buildScene } from "../studio/js/render/scene-builder.js";
import { roadOptions } from "../studio/js/render/scene-options.js";
import { buildScenery, originOf } from "../studio/js/scenery/osm-scenery.js";
import { mergeOsm } from "../studio/js/scenery/surroundings.js";
import { landFile } from "../studio/js/scenery/terrain.js";
import { readSiteSnapshot, planSiteScenario } from "./site-scenario.mjs";
import { placeArea } from "./site-selection.mjs";

const fileOf = path => new URL(`../${path}`, import.meta.url), json = path => JSON.parse(readFileSync(fileOf(path)));

export async function landOf(place) {
  const map = planSiteScenario(await readSiteSnapshot(fileOf(place.snapshots[0].path)), placeArea(place), { drivingSide: place.drivingSide }).map;
  const scenery = { ...buildScenery(mergeOsm(json(place.snapshots[0].path), json(place.surroundings)), originOf({ map }), { country: place.country }), elevation: json(place.elevation) };
  return buildScene({ map }, roadOptions(scenery)).terrain;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const place = PLACES.find(row => row.id === process.argv[2] && row.land);
  if (!place) throw new Error("usage: node research/land-cut.mjs <id of a place with `land` in studio/js/places.js>");
  const terrain = await landOf(place);
  writeFileSync(fileOf(place.land), `${JSON.stringify(landFile(terrain), null, 1)}\n`);
  console.log(place.land, "squares", terrain.cells);
}
