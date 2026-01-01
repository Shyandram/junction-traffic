import { createHash } from "node:crypto";

import { canonicalJson } from "../../studio/lab/provenance.mjs";
import { createRng, deriveSeed } from "../seeds.mjs";

export const LONG_TEMPLATES = new Map([
  ["long-corridor/10km", Object.freeze({ routeChunks: 25, timeLimitS: 1800 })],
  ["long-corridor/100km", Object.freeze({ routeChunks: 250, timeLimitS: 18_000 })],
]);

export function isLongScenario(id) {
  return LONG_TEMPLATES.has(id);
}

export function buildLongScenario(id, seed) {
  const template = LONG_TEMPLATES.get(id);
  if (!template) throw new Error(`Unknown long-corridor scenario: ${id}`);
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error(`seed must be a non-negative integer: ${seed}`);
  const { routeChunks, timeLimitS } = template;
  const entryTick = 800 + Math.floor(createRng(deriveSeed(seed, "ego_entry"))() * 701);
  // The procedural corridor takes 0.1 s steps.
  const durationTicks = timeLimitS * 10;
  const ego = { id: "ego", entryTick };
  const limits = { durationTicks, egoBlockedS: 180, entryCapTicks: 600 };
  const trialOptions = { seed: deriveSeed(seed, "demand"), ego: { ...ego, routeChunks, timeLimitTicks: durationTicks } };
  const scenarioSha256 = createHash("sha256").update(canonicalJson({ trialOptions, ego, limits })).digest("hex");
  return { backend: "hybrid", trialOptions, ego, limits, scenarioSha256 };
}
