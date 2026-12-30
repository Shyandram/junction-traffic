// The v0 suite for those who may never need it (an episode at a real place): port/suite/index.mjs says here how to build a scenario
// when it is loaded, so that naming the suite does not load its scenarios and the field data one of them is made from.
export const SUITE_VERSION = "0.1.0";
let build = null;
export const provideScenarios = buildScenario => { build = buildScenario; };
export function buildScenario(id, seed) {
  if (!build) throw new Error("The scenarios of the suite are not loaded (import port/suite/index.mjs)");
  return build(id, seed);
}
