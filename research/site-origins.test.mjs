// Trips of an imported place start where a road comes in, not on a lane added along a road inside the map.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";

test("Oxford: no trip starts on the ring lane that is added beside the through lane", async () => {
  const plan = planSiteScenario(await readFile("research/fixtures/place-oxford-the-plain/osm.json"), selectSite("51.7500,-1.2440", 100).area,
    { drivingSide: "left", trafficProfile: "peak" });
  const starts = new Set([42, 1, 2].flatMap(seed => createApproximateSiteScenario(plan, { seed }).arrivals.map(row => row.start_lane_id)));
  assert.ok(starts.size > 2);
  assert.ok(!starts.has("osm:31118435:0:0:forward:0"), [...starts].join(" "));
});
