// v0.8 T8 and T11: the seed guard of the coupling run scripts (rules register K-429, K-435; plan Review Focus 10). Pure.
//   - a seed at or above `coupling.test_seed_min` (the frozen test split, 1000001 and up) is always refused;
//   - a seed above `coupling.dev_seed_max` is refused;
//   - the reserved confirmation seeds (`coupling.confirm_seeds`, 6 to 8) are refused unless `confirm` is true, and the caller sets it only after
//     `confirmationAllowed` accepted a verdict file that says the sample verdict is in and no rule round is open.
import { readFileSync } from "node:fs";

const TOLERANCES = JSON.parse(readFileSync(new URL("./tolerances.json", import.meta.url), "utf8"));
export const COUPLING = TOLERANCES.coupling;

export function checkSeed(seed, { confirm = false } = {}) {
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error(`seed must be a non-negative integer: ${seed}`);
  if (seed >= COUPLING.test_seed_min) throw new Error(`refusing seed ${seed}: seeds at or above ${COUPLING.test_seed_min} are the test split (K-435)`);
  if (seed > COUPLING.dev_seed_max) throw new Error(`refusing seed ${seed}: above the dev range`);
  if (COUPLING.confirm_seeds.includes(seed) && !confirm) throw new Error(`refusing seed ${seed}: seeds ${COUPLING.confirm_seeds.join(", ")} are the reserved confirmation seeds (K-429, D17)`);
  return seed;
}

/** The confirmation flag is honoured only for a verdict object that says the arm was adopted on the sample and no rule round is open. */
export function confirmationAllowed(verdict) {
  if (!verdict || typeof verdict !== "object") return { allowed: false, reason: "no verdict" };
  if (verdict.rounds_open !== false) return { allowed: false, reason: "a rule round is open (or the verdict does not say it is closed)" };
  if (verdict.adopt !== true) return { allowed: false, reason: "the sample verdict is not an adoption" };
  return { allowed: true, reason: null };
}
