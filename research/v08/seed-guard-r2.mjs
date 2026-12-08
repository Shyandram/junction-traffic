// v0.8 rule round 2 (rules register K-490, K-491): the guard of the new confirmation seeds. Pure, apart from `frozenCommitUnchanged` that asks git.
//   - seeds 101, 102 and 103 (dev split) are refused unless the run says `--confirm-r2` AND a freeze file names the commit the arm was frozen at;
//   - the freeze file must say `round: 2` and `frozen: true` and carry a commit hash of at least 12 hex digits;
//   - `frozenCommitUnchanged` then checks that port/, research/ and native/ are the same at HEAD as at that commit (K-494 rule 4: only documents may change after the freeze).
// Seeds at or above 1000001 stay refused by seed-guard.mjs, as for every run.
import { execFileSync } from "node:child_process";

export const CONFIRM_R2_SEEDS = Object.freeze([101, 102, 103]);

/** Returns { allowed, reason } for a freeze object (the parsed freeze file). */
export function confirmationR2Allowed(freeze) {
  if (!freeze || typeof freeze !== "object") return { allowed: false, reason: "no freeze file" };
  if (freeze.round !== 2 || freeze.frozen !== true) return { allowed: false, reason: "the freeze file does not say round 2 and frozen" };
  if (typeof freeze.commit !== "string" || !/^[0-9a-f]{12,40}$/.test(freeze.commit)) return { allowed: false, reason: "the freeze file has no commit hash" };
  return { allowed: true, reason: null };
}

/** The seed rule: a round-2 confirmation seed needs the flag and an allowed freeze; no other seed may use the flag. */
export function checkSeedR2(seed, { confirmR2 = false, freeze = null } = {}) {
  const reserved = CONFIRM_R2_SEEDS.includes(seed);
  if (reserved && !confirmR2) throw new Error(`refusing seed ${seed}: seeds ${CONFIRM_R2_SEEDS.join(", ")} are the round 2 confirmation seeds (K-490); they need --confirm-r2 and a freeze file`);
  if (confirmR2 && !reserved) throw new Error(`the round 2 confirmation flag is for the seeds ${CONFIRM_R2_SEEDS.join(", ")}, not ${seed}`);
  if (reserved) {
    const ok = confirmationR2Allowed(freeze);
    if (!ok.allowed) throw new Error(`refusing the round 2 confirmation flag: ${ok.reason}`);
  }
  return seed;
}

/** True when port/, research/ and native/ have no change between the frozen commit and the working tree (a document-only difference is allowed). */
export function frozenCommitUnchanged(commit, { cwd = process.cwd() } = {}) {
  const changed = execFileSync("git", ["diff", "--name-only", commit, "--", "port", "research", "native"], { cwd, encoding: "utf8" }).trim();
  // The freeze file and the result records live under research/ and are written after the freeze: they are data, not code.
  const code = changed.split("\n").filter(line => line && !line.startsWith("research/v08/ghost-r2-results/") && line !== "research/v08/ghost-r2-freeze.json");
  return { unchanged: code.length === 0, changed: code };
}
