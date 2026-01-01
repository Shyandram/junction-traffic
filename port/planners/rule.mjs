// B-RULE (spec §6.4): the core's rule driver, the empty L0 action every tick. It is also the progress reference (spec §6.3(a))
// and takes no part in rankings.
export const NAME = "B-RULE";
export const VERSION = "0.1.0";

export function createPlanner() {
  return { name: NAME, version: VERSION, act: () => null };
}
