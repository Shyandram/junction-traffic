// R2: the car behind the ego nudges sideways toward the adjacent lane by a small offset and back. The ego is the main-lane car ahead
// of it; an adjacent-lane car 25 m behind the nudger is the other neighbour. Same spacing as the probe's nudge, nudger and observers
// reassigned: assumed layout.
import { defineCell } from "../matrix.mjs";
import { DEFAULT_NUDGE_M, NUDGE_DURATION_TICKS, nudgeParts, offsetTag } from "../nudge.mjs";

const assumed = "R2 layout: the probe's spacing (cars 20-45 m apart (a main-lane follower under 40 m behind its leader is admitted at a reduced entry speed, which would read as a reaction), 15 and 17 m/s) with the nudger the car behind the ego and the observer in the other lane behind it";
export const make = (offsetM = DEFAULT_NUDGE_M) => defineCell({
  id: `v1/r2-rear-nudge${offsetTag(offsetM)}`, cell: "R2", title: `Rear car nudges ${offsetM} m toward the adjacent lane`, probe: "intrusion-1",
  durationTicks: NUDGE_DURATION_TICKS, interaction: "lateral", params: { offset_m: offsetM },
  ...nudgeParts({ offsetM, nudger: "rear", direction: 1, cars: [
    { id: "ego", lane: "main", front: 150, speed: 15, tick: 1, assumed },
    { id: "rear", lane: "main", front: 105, speed: 17, tick: 2, assumed },
    { id: "adj", lane: "adjacent", front: 70, speed: 19, tick: 2, assumed }] }),
  roles: { nudger: "rear", observer_a: "ego", observer_b: "adj", reacts: ["adj"], quiet: ["ego"] },
}, import.meta.url);
export const template = make();
export const provenance = template.provenance;
