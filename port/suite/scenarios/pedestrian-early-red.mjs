// F5 pedestrians: an early red at a signalised crosswalk with a late runner; the ego is the ground-level car.
import { defineTemplate } from "../template.mjs";

export const template = defineTemplate({
  id: "pedestrian/early-red", family: "F5", title: "Crosswalk early red with a late pedestrian",
  sourceId: "corridor-red-pedestrian-demo",
  signalCycle: { ticks: null, source: "a one-shot timeline timed to the two scheduled pedestrians at tick 201 and the runner's " +
    "red entry until 211 (research/corridor-red-pedestrian-demo.mjs:35-37); shifting it would detach the plan from them" },
}, import.meta.url);
export const provenance = template.provenance;
