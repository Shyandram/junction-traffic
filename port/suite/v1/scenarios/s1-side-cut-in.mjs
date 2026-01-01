// S1, the tight version: a car in the adjacent lane cuts into the ego's lane 0.8 s (time gap) in front of the ego by the lateral
// command (lateral_targets, one lane width to the right, held). A main-lane car 25 m behind the ego is the second observer (it
// sees the cutter only through the ego). The probe `cut-in-policy-tight` shows the lane-change request cannot make this gap.
import { defineCell } from "../matrix.mjs";
import { CUT_DURATION_TICKS, CUT_TICK, CUT_TARGET_M, TIGHT_GAP_S, cutInParts, gapTag } from "../cutin.mjs";

export const make = (gapS = TIGHT_GAP_S) => defineCell({
  id: `v1/s1-side-cut-in${gapTag(gapS)}`, cell: "S1", title: `Side car cuts in ${gapS} s ahead of the ego`, probe: "cut-in-policy-tight",
  durationTicks: CUT_DURATION_TICKS, interaction: "lateral", params: { gap_time_s: gapS, target_offset_m: -CUT_TARGET_M, cut_tick: CUT_TICK },
  ...cutInParts({ follower: { id: "ego", lane: "main", front: 100 }, cutter: { id: "side", lane: "adjacent" }, cutterTarget: -CUT_TARGET_M, gapS,
    extra: [{ id: "rear", lane: "main", front: 100 - 4.63 - 25 }] }),
  roles: { nudger: "side", observer_a: "ego", observer_b: "rear" },
}, import.meta.url);
export const template = make();
export const provenance = template.provenance;
