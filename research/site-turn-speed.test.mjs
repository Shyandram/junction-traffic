// settings.turnSpeed: the scenario asks the core for turning speeds by side acceleration (site-turn-speed.mjs). Off unless asked for.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { PLACES } from "../studio/js/places.js";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";

test("turning speeds are asked for only where the setting is on, with the same traffic", async () => {
  const row = PLACES.find(item => item.id === "place-london-bloomsbury");
  const plan = planSiteScenario(await readFile(new URL(`../${row.snapshots[0].path}`, import.meta.url)),
    selectSite(`${row.lat},${row.lon}`, row.halfSizeM).area, { drivingSide: row.drivingSide, trafficProfile: "mixed", demand: "normal" });
  const build = settings => createApproximateSiteScenario(plan, { seed: 1, mixPlace: row, ...settings });
  const off = build({}), on = build({ turnSpeed: true });
  assert.equal(off.manifest.closed_loop.behaviour.turn_speed, undefined);
  assert.deepEqual(build({ turnSpeed: false }), off);
  const { turn_speed, ...rest } = on.manifest.closed_loop.behaviour;
  assert.equal(turn_speed.model, "side-acceleration-v1");
  // Cars and trucks have a measured figure; the bus takes the trucks'; no figure was found for two wheels.
  assert.deepEqual(Object.keys(turn_speed.side_mps2).sort(), ["articulated_vehicle", "bus", "car", "heavy_vehicle"]);
  assert.deepEqual({ ...on, manifest: { ...on.manifest, closed_loop: { ...on.manifest.closed_loop, behaviour: rest } } }, off);
});
