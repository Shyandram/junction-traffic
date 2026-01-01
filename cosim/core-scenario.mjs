// The core side of the A05 co-simulation: the same site package the Studio and
// `site-scenario-cli.mjs` produce, switched to synchronous external flow.
// Only research/ exports are called; nothing in research/ is changed.

import { readFile } from "node:fs/promises";

import { SYNCHRONOUS_BOUNDARY } from "../research/corridor-boundary.mjs";
import { readJson } from "../research/scene-input.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "../research/site-scenario.mjs";
import { selectSite } from "../research/site-selection.mjs";

export const A05 = {
  site: "25.006206,121.312167",
  half_m: 150,
  snapshot: new URL("../research/fixtures/place-a05/osm.json", import.meta.url),
  sourceRecord: new URL("../research/fixtures/place-a05/sources.json", import.meta.url),
};

/** Mark these signal groups as externally driven (the rest keep the core's own plan). */
export function setExternalSignals(scenario, ids) {
  const loop = scenario.manifest.closed_loop;
  if (ids.length) loop.external_signal_group_ids = [...ids];
  else delete loop.external_signal_group_ids;
  return scenario;
}

/**
 * Build the boundary scenario. `signals: "core"` keeps the core's own signal plan
 * (no external groups); `signals: "external"` lists every group as externally driven.
 */
export async function createBoundaryScenario({ site = A05.site, half = A05.half_m, snapshot = A05.snapshot,
  sourceRecord = A05.sourceRecord, seed = 42, trips = 12, signals = "core" } = {}) {
  const { area } = selectSite(site, half);
  const [bytes, record] = await Promise.all([readFile(snapshot), sourceRecord ? readJson(sourceRecord) : undefined]);
  const plan = planSiteScenario(bytes, area, record ? { sourceRecord: record } : {});
  const baseline = createApproximateSiteScenario(plan, { seed, trips });
  const scenario = structuredClone(baseline);
  scenario.manifest.scenario_id += "-sumo-oneway";
  const external_signal_group_ids = signals === "external" ? baseline.map.signal_groups.map(({ id }) => id) : [];
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: SYNCHRONOUS_BOUNDARY,
    ...(external_signal_group_ids.length && { external_signal_group_ids }) });
  scenario.arrivals = [];
  return { scenario, area, origin: scenario.manifest.coordinate_frame.origin };
}
