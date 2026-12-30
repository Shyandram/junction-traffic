// The places the demand tools run: a place id of studio/js/places.js, "hsinchu", or a name with DIR/<name>-150.json and its centre in CASE_CENTRES.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { placeArea, selectSite, selectSiteBounds } from "./site-selection.mjs";
import { PLACES } from "../studio/js/places.js";

export const CASE_CENTRES = { taipei: [25.058, 121.5332], cishan: [22.8884, 120.4813], stalbans: [51.7521, -0.3399], oakpark: [41.8885, -87.7945] };
const root = new URL("../", import.meta.url);
const json = async path => JSON.parse(await readFile(new URL(path, root), "utf8"));

export async function caseInput(id, level, snapshots) {
  const settings = { trafficProfile: "mixed", demand: level };
  const place = PLACES.find(row => row.id === id);
  // As the Studio does (studio/server.mjs): a known place's footways and crossings are read too, they are where cars stop.
  if (place) return { bytes: await readFile(new URL(place.snapshots[0].path, root)), place, settings: { ...settings, drivingSide: place.drivingSide,
    ...(place.surroundings && { walkSource: await readFile(new URL(place.surroundings, root)) }) },
    area: placeArea(place) };
  if (id === "hsinchu") return { bytes: await readFile(new URL("studio/fixtures/hsinchu-station-800x600.json", root)), settings,
    area: selectSiteBounds(await json("studio/fixtures/hsinchu-bounds.json")).area };
  return { bytes: await readFile(join(snapshots, `${id}-150.json`)), settings, area: selectSite(CASE_CENTRES[id].join(","), 150).area };
}
