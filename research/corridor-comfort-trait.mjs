// D15 (R30): the per-vehicle comfort deceleration trait, as read at a D15 site.
// `legacy` is the run's resolved behaviour-legacy flag (prepared scenario `legacy`, carried on `motion.legacy`): under "pre-g27"
// no agent carries the trait and the site keeps its old expression (returns undefined). In "off" every agent carries it
// (admission, parking departure, restore and flow import all attach it in prepareRequest), so a missing trait is a bug: throw.
export function comfortTraitAt(agent, legacy, site) {
  if (legacy) return undefined;
  const trait = agent.comfortDecelMps2;
  if (!Number.isFinite(trait)) throw new Error(`D15: agent ${agent.id} has no comfortDecelMps2 at ${site} (the trait is required unless behaviour_legacy is pre-g27)`);
  return trait;
}
