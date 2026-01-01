// L2: the car ahead nudges sideways toward the adjacent lane by a small offset and back (probe intrusion). The ego is the main-lane
// car behind it; the adjacent-lane car beside the ego is the other neighbour.
import { defineCell } from "../matrix.mjs";
import { DEFAULT_NUDGE_M, NUDGE_DURATION_TICKS, nudgeParts, offsetTag } from "../nudge.mjs";

const placed = "the main-lane follower starts 45 m behind the car ahead (the probe has 25 m): at 25 m the core admits it with a reduced entry speed (12.2 m/s) and it recovers, which would show up as a reaction to the nudge";
export const make = (offsetM = DEFAULT_NUDGE_M) => defineCell({
  id: `v1/l2-lead-nudge${offsetTag(offsetM)}`, cell: "L2", title: `Lead nudges ${offsetM} m toward the adjacent lane`, probe: "intrusion-1",
  durationTicks: NUDGE_DURATION_TICKS, interaction: "lateral", params: { offset_m: offsetM },
  ...nudgeParts({ offsetM, nudger: "lead", direction: 1, cars: [
    { id: "lead", lane: "main", front: 130, speed: 15, tick: 1, probeRole: "agent nudger" },
    { id: "ego", lane: "main", front: 85, speed: 17, tick: 2, assumed: placed },
    { id: "adj", lane: "adjacent", front: 105, speed: 17, tick: 2, probeRole: "agent adj" }] }),
  roles: { nudger: "lead", observer_a: "ego", observer_b: "adj", reacts: ["adj"], quiet: ["ego"] },
}, import.meta.url);
export const template = make();
export const provenance = template.provenance;
