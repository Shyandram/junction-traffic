// F3 all-way STOP: one car per approach in staggered pulses; the ego is the north approach car.
import { defineTemplate } from "../template.mjs";

export const template = defineTemplate({
  id: "unsignalized/all-way-stop", family: "F3", title: "All-way STOP, staggered approaches",
  sourceId: "corridor-all-way-demo",
  // Fix round 1: background cars enter where and as fast as the source's cars do (18 m in at 8 m/s,
  // research/corridor-all-way-demo.mjs:49). Entering at the lane start from rest, they never reached the junction in time to
  // meet the ego, whose trip was then 114 ticks at every seed.
  carrySourceEntry: true,
  // The run is only 240 ticks; entries late in the ±50 window ran out of time before the exit (seeds 17 and 21 of 1-50 with
  // the unbounded window [1, 61]).
  egoWindow: { lastTick: 31, lastReason: "last tick capped at 31, the source's last staggered pulse (d-west-1, " +
    "research/corridor-all-way-demo.mjs:49), so that the ego can still clear the junction within the 240-tick run" },
  signalCycle: { ticks: null, source: "no signal groups (research/corridor-all-way-demo.mjs)" },
}, import.meta.url);
export const provenance = template.provenance;
