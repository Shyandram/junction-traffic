// v0.7 T2: the three-way conclusion of the 2026-11-24 lockup investigation (register K-239, with the K-242 supplement).
//
// Input: one row per baseline run (new switches absent): `{ stalls: [{ scope, id, cause, root, length_s }], mutual_wait_pairs }` (the output of
// `lockupMetrics`). Output: `{ id, label, reason, other_mechanisms }`.
//   1 not_reproduced                         no stall that counts, no mutual wait
//   2 reproduced_keep_clear_missing          a countable stall whose cause is `exit_blocked` (K-236): the exit is blocked and vehicles still enter (G20)
//   3 reproduced_car_pedestrian_mutual_wait  no such stall, and a mutual-wait pair (K-234), or a `pedestrian_band_wait` stall in a run that has a pair
// K-242: a stall counts only when its `root` is not `wreck_blocked`; a `pedestrian_band_wait` stall in a run without a mutual-wait pair is
// `ped_starvation` (a vehicle waiting for a continuous pedestrian stream); both, with `queue` and `other` stalls, are `other_mechanisms`.
// `literalK203` applies the original K-239 text (cause only, no root, no pair requirement) and is stored next to the conclusion.
export const CONCLUSIONS = Object.freeze({ 1: "not_reproduced", 2: "reproduced_keep_clear_missing", 3: "reproduced_car_pedestrian_mutual_wait" });

const stallsOf = runs => runs.flatMap((run, index) => (run.stalls ?? []).map(stall => ({ ...stall, run: run.name ?? index, run_mutual_pairs: run.mutual_wait_pairs ?? 0 })));

/** The original K-239 text: cause only. */
export function literalK203(runs) {
  const stalls = stallsOf(runs);
  const mutual = runs.reduce((sum, run) => sum + (run.mutual_wait_pairs ?? 0), 0);
  if (stalls.some(stall => stall.cause === "exit_blocked")) return 2;
  if (stalls.some(stall => stall.cause === "pedestrian_band_wait") || mutual) return 3;
  return 1;
}

export function decideConclusion(runs) {
  const stalls = stallsOf(runs);
  const mutual = runs.reduce((sum, run) => sum + (run.mutual_wait_pairs ?? 0), 0);
  const rootOf = stall => stall.root ?? stall.cause;
  const countable = stalls.filter(stall => rootOf(stall) !== "wreck_blocked");
  const exitBlocked = countable.filter(stall => stall.cause === "exit_blocked");
  const bandWithPair = countable.filter(stall => stall.cause === "pedestrian_band_wait" && stall.run_mutual_pairs > 0);
  const kind = stall => (rootOf(stall) === "wreck_blocked" ? "wreck_blocked"
    : stall.cause === "pedestrian_band_wait" && !stall.run_mutual_pairs ? "ped_starvation" : stall.cause);
  const other = stalls.filter(stall => !exitBlocked.includes(stall) && !bandWithPair.includes(stall));
  const summary = { wreck_blocked: 0, ped_starvation: 0, queue: 0, other: 0, exit_blocked: 0, pedestrian_band_wait: 0 };
  for (const stall of other) summary[kind(stall)] += 1;
  let id;
  let reason;
  if (exitBlocked.length) { id = 2; reason = `${exitBlocked.length} countable stall(s) classified exit_blocked`; }
  else if (mutual || bandWithPair.length) { id = 3; reason = `${mutual} mutual-wait pair(s), ${bandWithPair.length} pedestrian_band_wait stall(s) in runs with a pair`; }
  else { id = 1; reason = `no countable stall and no mutual wait; ${other.length} stall(s) belong to other mechanisms`; }
  return { id, label: CONCLUSIONS[id], reason, literal_k203: literalK203(runs), other_mechanisms: summary,
    other_stalls: other.map(stall => ({ run: stall.run, scope: stall.scope, id: stall.id, length_s: stall.length_s, cause: stall.cause, root: rootOf(stall), kind: kind(stall) })) };
}
