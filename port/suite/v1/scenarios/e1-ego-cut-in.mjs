// E1, the tight version: the ego, in the adjacent lane, cuts into the main lane 0.8 s (time gap) in front of a faster car, by the
// lateral command (B-EVENT action lateral_target_m, one lane width to the right, held). The probe `cut-in-policy-tight` shows the
// lane-change request is deferred at this gap, so the cut needs lateral control.
import { defineCell } from "../matrix.mjs";
import { CUT_DURATION_TICKS, CUT_TICK, CUT_TARGET_M, TIGHT_GAP_S, cutInParts, gapTag } from "../cutin.mjs";

export const make = (gapS = TIGHT_GAP_S) => defineCell({
  id: `v1/e1-ego-cut-in${gapTag(gapS)}`, cell: "E1", title: `Ego cuts in ${gapS} s ahead of the target-lane car`, probe: "cut-in-policy-tight",
  durationTicks: CUT_DURATION_TICKS, interaction: "lateral", params: { gap_time_s: gapS, target_offset_m: -CUT_TARGET_M, cut_tick: CUT_TICK },
  ...cutInParts({ follower: { id: "tgt-rear", lane: "main", front: 60 }, cutter: { id: "ego", lane: "adjacent" }, cutterTarget: -CUT_TARGET_M, gapS, commandByEgo: true }),
  roles: { nudger: "ego", observer_a: "tgt-rear" },
}, import.meta.url);
export const template = make();
export const provenance = template.provenance;
