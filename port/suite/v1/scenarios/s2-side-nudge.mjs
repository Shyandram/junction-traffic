// S2: a car in the adjacent lane nudges sideways toward the ego's lane by a small offset and back. The ego is in the main lane 20 m
// behind the side car's tail; a main-lane car behind the ego is the other neighbour. Geometry assumed (the probe has no side car
// nudging toward the ego): the probe's spacing, the ego 2 m/s faster than the side car so that an obstruction ahead is a closing one.
import { defineCell } from "../matrix.mjs";
import { DEFAULT_NUDGE_M, NUDGE_DURATION_TICKS, nudgeParts, offsetTag } from "../nudge.mjs";

const assumed = "S2 layout: the probe nudges one car and has no side car drifting toward a car behind it; the cars sit at the probe's 15 m/s (side car) and 17 m/s (ego, rear: the ego closes on the side car at 2 m/s), 25 m apart";
export const make = (offsetM = DEFAULT_NUDGE_M) => defineCell({
  id: `v1/s2-side-nudge${offsetTag(offsetM)}`, cell: "S2", title: `Side car nudges ${offsetM} m toward the ego lane`, probe: "intrusion-1",
  durationTicks: NUDGE_DURATION_TICKS, interaction: "lateral", params: { offset_m: offsetM },
  ...nudgeParts({ offsetM, nudger: "side", direction: -1, cars: [
    { id: "side", lane: "adjacent", front: 155, speed: 15, tick: 1, assumed },
    { id: "ego", lane: "main", front: 130, speed: 17, tick: 1, assumed },
    { id: "rear", lane: "main", front: 85, speed: 17, tick: 2, assumed }] }),
  roles: { nudger: "side", observer_a: "ego", observer_b: "rear", reacts: ["ego"], quiet: ["rear"] },
}, import.meta.url);
export const template = make();
export const provenance = template.provenance;
