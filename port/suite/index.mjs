// junction-bench v0 suite (AV port P1, Task 3; spec §6.1–6.2). Ten templates, one module each under ./scenarios/.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { template as allWayStop } from "./scenarios/unsignalized-all-way-stop.mjs";
import { template as crossTraffic } from "./scenarios/two-stage-left-cross-traffic.mjs";
import { template as crosswalkFog } from "./scenarios/weather-crosswalk-fog.mjs";
import { template as bridgeStaged } from "./scenarios/incident-bridge-staged.mjs";
import { template as earlyRed } from "./scenarios/pedestrian-early-red.mjs";
import { missing as exitMissing, template as exitQueued } from "./scenarios/freeway-exit-queued.mjs";
import { template as meeting } from "./scenarios/narrow-road-meeting.mjs";
import { template as mixedQueued } from "./scenarios/arterial-filtering-mixed-queued.mjs";
import { template as straightStreet } from "./scenarios/arterial-filtering-straight-street.mjs";
import { template as taiwanOutage } from "./scenarios/unsignalized-taiwan-outage.mjs";
import { provideScenarios } from "./on-demand.mjs";
import { buildFromTemplate } from "./template.mjs";

export { buildFromTemplate } from "./template.mjs";
export { SUITE_VERSION } from "./on-demand.mjs";

// Spec §6.1 order (Task 1's V0_SELECTION).
export const TEMPLATES = new Map([mixedQueued, straightStreet, crossTraffic, taiwanOutage, allWayStop, meeting, earlyRed, crosswalkFog,
  bridgeStaged, exitQueued].filter(Boolean).map(template => [template.id, template]));

export function listScenarios() {
  return [...TEMPLATES.values()].map(({ id, family, title, sources }) => ({ id, family, title, sources: [...sources] }));
}

export function buildScenario(id, seed) {
  const template = TEMPLATES.get(id);
  if (!template) throw new Error(id === "freeway/exit-queued" && exitMissing ? exitMissing : `Unknown v0 scenario: ${id}`);
  return buildFromTemplate(template, seed);
}
provideScenarios(buildScenario);

const SPLITS_URL = new URL("./splits.json", import.meta.url);
// Spec §6.2: dev and test use the same templates with disjoint seeds (inclusive ranges); the split file's hash goes in reports.
export const SPLITS = Object.freeze(JSON.parse(readFileSync(SPLITS_URL, "utf8")));
export function splitsSha256() {
  return createHash("sha256").update(readFileSync(SPLITS_URL)).digest("hex");
}
