// v0.8 T8 step 5: run one long-freeway case with or without the non-mesoscopic comparison arm `ghostFix` (V8-09) and write the record the gates need.
//
//   node --expose-gc research/v08/longghostfix-run.mjs --scenario long-freeway/10km --demand heavy --seed 1 --planner B-RULE --arm g1 --out record.json
//   ... --arm none        the v0.5 behaviour (the option is absent)
//   ... --repeat-of <record.json>   the second fresh process of the L3 check: the same case again, compared with the stream hash of the first
//   ... --confirm --verdict <verdict.json>   the one confirmation run on a reserved seed (6 to 8), honoured only for an adoption verdict with no rule round open
//
// One case per process. Run under the heavy lock and thermal-run (the callers do). Guards (rules register K-429, K-435): a seed at or above 1000001 is refused always, the
// reserved seeds 6 to 8 are refused without the confirmation flag, the scenario must be the 10 km or 100 km template, the planner B-RULE or B-CAP, the demand one of the three.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { evaluateLongGates } from "../v05/longrun-gates.mjs";
import { runLongCase } from "../v05/longrun-run.mjs";
import { confirmationAllowed, checkSeed, COUPLING } from "./seed-guard.mjs";
import { checkSeedR2, frozenCommitUnchanged } from "./seed-guard-r2.mjs";

// The arms by name. `g1` is the arm registered in K-480 before any run (its two switches on together); `g2` is rule round 1 (K-487): g1 plus the kept pin offset. The others are for the ablation report only.
export const ARMS = Object.freeze({
  none: null,
  g1: Object.freeze({ version: "g1", opening_cap: true, front_lookahead: true }),
  g2: Object.freeze({ version: "g2", opening_cap: true, front_lookahead: true }),
  "g1-opening": Object.freeze({ version: "g1", opening_cap: true, front_lookahead: false }),
  "g1-lookahead": Object.freeze({ version: "g1", opening_cap: false, front_lookahead: true }),
  // Rule round 2 (K-494): g2 plus ahead_cap and own_trajectory.
  g3: Object.freeze({ version: "g3", opening_cap: true, front_lookahead: true, ahead_cap: true, own_trajectory: true }),
});
export const SCENARIOS = Object.freeze(["long-freeway/10km", "long-freeway/100km"]);
export const PLANNER_NAMES = Object.freeze(["B-RULE", "B-CAP"]);
export const DEMAND_NAMES = Object.freeze(["light", "heavy", "congested"]);

/** The guard of the run script: returns the normalised arguments or throws. Pure. */
export function checkRun({ scenario, demand = "heavy", seed, planner = "B-RULE", arm = "none", confirm = false, verdict = null, confirmR2 = false, freeze = null }) {
  if (!SCENARIOS.includes(scenario)) throw new Error(`scenario must be one of ${SCENARIOS.join(", ")}: ${scenario} (the T8 matrix is the 10 km and 100 km templates)`);
  if (!PLANNER_NAMES.includes(planner)) throw new Error(`planner must be one of ${PLANNER_NAMES.join(", ")}: ${planner}`);
  if (!DEMAND_NAMES.includes(demand)) throw new Error(`demand must be one of ${DEMAND_NAMES.join(", ")}: ${demand}`);
  if (!Object.hasOwn(ARMS, arm)) throw new Error(`arm must be one of ${Object.keys(ARMS).join(", ")}: ${arm}`);
  let confirmed = false;
  if (confirm) {
    const verdictOk = confirmationAllowed(verdict);
    if (!verdictOk.allowed) throw new Error(`refusing the confirmation flag: ${verdictOk.reason}`);
    confirmed = true;
  }
  checkSeed(seed, { confirm: confirmed });
  checkSeedR2(seed, { confirmR2, freeze }); // the round 2 confirmation seeds 101 to 103 (K-490, K-491)
  if (confirmed && !COUPLING.confirm_seeds.includes(seed)) throw new Error(`the confirmation flag is for the reserved seeds ${COUPLING.confirm_seeds.join(", ")}, not ${seed}`);
  return { scenario, demand, seed, planner, arm, ghostFix: ARMS[arm] };
}

export function runCase(args, { repeatOf = null } = {}) {
  const checked = checkRun(args);
  const result = runLongCase({ scenario: checked.scenario, demand: checked.demand, seed: checked.seed, planner: checked.planner,
    ...(checked.ghostFix && { options: { ghostFix: { ...checked.ghostFix } } }) });
  const repeat = repeatOf ? { stream_sha256: repeatOf.long.stream_sha256 } : null;
  const record = { long: result.long, benchmark: { end_reason: result.end_reason } };
  const gates = evaluateLongGates(record, repeat ? { repeat } : {});
  return { ...result, gates, arm: checked.arm, confirmation: Boolean(args.confirm), tolerance_lock: JSON.parse(readFileSync(new URL("./tolerance-lock.json", import.meta.url), "utf8")).sha256 };
}

/** valid_strict of a non-mesoscopic arm (rules register K-481): the arm holds nothing in a field, so rear_held_ticks is 0 and valid_strict = valid. */
export function validStrictOf(long) {
  const held = long.meso_coupling?.rear_held_ticks ?? 0;
  return Boolean(long.valid) && held < COUPLING.rear_held_ticks_max;
}

async function main() {
  const { values } = parseArgs({ options: { scenario: { type: "string" }, demand: { type: "string" }, seed: { type: "string" }, planner: { type: "string" }, arm: { type: "string" },
    out: { type: "string" }, "repeat-of": { type: "string" }, confirm: { type: "boolean" }, verdict: { type: "string" }, "confirm-r2": { type: "boolean" }, freeze: { type: "string" } } });
  const verdict = values.verdict ? JSON.parse(readFileSync(values.verdict, "utf8")) : null;
  const freeze = values.freeze ? JSON.parse(readFileSync(values.freeze, "utf8")) : null;
  if (values["confirm-r2"]) {
    // Only documents and data may differ from the frozen commit (K-494 rule 4).
    const state = frozenCommitUnchanged(freeze?.commit ?? "");
    if (!state.unchanged) throw new Error(`port/, research/ or native/ changed since the frozen commit: ${state.changed.join(", ")}`);
  }
  const repeatOf = values["repeat-of"] ? JSON.parse(readFileSync(values["repeat-of"], "utf8")) : null;
  const result = runCase({ scenario: values.scenario, demand: values.demand ?? "heavy", seed: Number(values.seed), planner: values.planner ?? "B-RULE", arm: values.arm ?? "none",
    confirm: Boolean(values.confirm), verdict, confirmR2: Boolean(values["confirm-r2"]), freeze }, { repeatOf });
  const text = JSON.stringify({ ...result, valid_strict: validStrictOf(result.long) });
  if (values.out) writeFileSync(values.out, text); else console.log(text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
