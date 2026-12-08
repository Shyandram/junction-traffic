// v0.8 T8 step 2: the ghost-world counterfactuals (pure analysis, no core).
//
// (1) speed counterfactual. For a forced or deferred entry it asks: if the real neighbour that makes the admission rule fail (the follower on the follow side, the leader on the
//     lead side) had been given, when it entered, the speed of the slowest member ahead of it in the SAME ghost lane (state the ghost field already has and no mesoscopic field
//     is needed), would that neighbour still be faster than the candidate? Reported as avoidable only when that closing speed becomes non-positive. What remains needs the
//     real car's feedback.
// (2) widening counterfactual. If the ghosts had become real cars at `front + margin` (the edge of the zone real cars live in) instead of `front`, would the same candidate have
//     passed the admission rule at the moment it first reached that wider edge? First order: the real cars are the ones of the recorded run at that earlier tick.

/** The speed an entry would carry when lowered to the slowest member ahead: min of the given speeds; a missing speed changes nothing. */
export function lowerToSlowestAhead(ownMps, ...others) {
  let value = ownMps;
  for (const other of others) if (Number.isFinite(other) && other < value) value = other;
  return value;
}

const neighbourFor = ({ row, follower_entry: follower, leader_entry: leader }) => {
  const side = row.side ?? null;
  if (side === "lead") return [{ role: "leader", entry: leader }];
  if (side === "follow") return [{ role: "follower", entry: follower }];
  if (side === "both") return [{ role: "leader", entry: leader }, { role: "follower", entry: follower }];
  return [{ role: follower ? "follower" : "leader", entry: follower ?? leader }];
};

/**
 * `row`: the trace row of the event with `side` ("lead", "follow", "both", "none"), entered_from, ghost_speed_mps, leader_speed_mps and ghost_ahead.
 * `follower_entry`, `leader_entry`: how the real follower and leader entered ({ entered_from, desired_mps, ghost_speed_mps, ghost_ahead }) or null.
 * verdict: "avoidable" | "needs_real_feedback" | "no_boundary_pair" (no real neighbour that came through the boundary or the opening window, or an edge with no ghost-only fix).
 */
export function counterfactualOfEvent({ row, follower_entry, leader_entry }) {
  if (row.entered_from === "front") {
    const parts = neighbourFor({ row, follower_entry, leader_entry }).map(({ role, entry }) => {
      if (!entry || !["front", "prefill"].includes(entry.entered_from)) return { role, verdict: "no_boundary_pair" };
      const lowered = lowerToSlowestAhead(entry.desired_mps, entry.ghost_speed_mps, entry.ghost_ahead?.speed_mps);
      const closing = lowered - row.ghost_speed_mps; // > 0: the neighbour is still faster than the candidate
      return { role, verdict: closing <= 0 ? "avoidable" : "needs_real_feedback", entered_from: entry.entered_from, desired_mps: entry.desired_mps, lowered_mps: lowered,
        closing_before_mps: entry.desired_mps - row.ghost_speed_mps, closing_after_mps: closing };
    });
    const verdict = parts.some(p => p.verdict === "no_boundary_pair") ? "no_boundary_pair" : parts.every(p => p.verdict === "avoidable") ? "avoidable" : "needs_real_feedback";
    return { verdict, basis: "neighbour entry speed lowered to the slowest member ahead in the ghost lane (own ghost speed at entry, nearest ghost ahead)", parts };
  }
  if (row.entered_from === "rear") {
    // A rear candidate is blocked by a real leader that is slower than the ghost world says: lowering the candidate to the slowest ghost ahead cannot go below a real car.
    const lowered = lowerToSlowestAhead(row.ghost_speed_mps, row.ghost_ahead?.speed_mps);
    const closing = Number.isFinite(row.leader_speed_mps) ? lowered - row.leader_speed_mps : null;
    return { verdict: closing !== null && closing <= 0 ? "avoidable" : "needs_real_feedback", basis: "rear candidate lowered to the nearest ghost ahead, closing on the real leader",
      candidate_lowered_mps: lowered, closing_before_mps: Number.isFinite(row.leader_speed_mps) ? row.ghost_speed_mps - row.leader_speed_mps : null, closing_after_mps: closing };
  }
  return { verdict: "no_boundary_pair", basis: `entry from the ${row.entered_from} edge` };
}

/**
 * The first tick at which the candidate's ghost reached the widened front edge. `history` is the recorded steps in ascending order ([{ tick1, ego_s_m }] where tick1 is
 * the tick the step produced), `ghostAt(tick1)` the candidate's ghost position then (or null), `frontM` the window's front distance and `marginM` the widening.
 * `startTick1` is the tick of the first step of the run. Returns { item, insufficient_history, at_opening }, or null when the candidate never reached the widened edge in the history.
 */
export function firstWidenedTick(history, ghostAt, { frontM, marginM, startTick1 }) {
  for (let i = 0; i < history.length; i++) {
    const item = history[i];
    const s = ghostAt(item.tick1);
    if (s === null || s === undefined) continue;
    if (s <= item.ego_s_m + frontM + marginM) // Reached at the first kept step: the candidate was already inside the widened edge at the start of the run (the opening window), unless the ring dropped older steps.
      return { item, insufficient_history: i === 0 && item.tick1 > startTick1, at_opening: i === 0 && item.tick1 === startTick1 };
  }
  return null;
}
