// F2 two-stage left turn: motorcycles turn in two stages through a waiting area; the ego is the cross-street car.
import { defineTemplate } from "../template.mjs";

export const template = defineTemplate({
  id: "two-stage-left/cross-traffic", family: "F2", title: "Two-stage left-turn waiting area, ego as cross traffic",
  sourceId: "corridor-waiting-area-demo",
  // The waiting box is sized from the corridor motorcycle profile, 1.8 x 0.7 m (research/corridor-waiting-areas.mjs:78), and
  // the core rejects a longer or wider rider on that route (research/corridor-world.mjs:319). Of the COMPOSITION variants
  // only motorcycle.scooter (1.8 x 0.7 m) fits, so the draw is renormalised over it.
  excludeVariants: { motorcycle: { variants: ["motorcycle.e_scooter", "motorcycle.heavy", "motorcycle.underbone"],
    reason: "these variants do not fit the waiting box, which is sized from the corridor motorcycle profile 1.8 x 0.7 m " +
      "(research/corridor-waiting-areas.mjs:78); the core rejects them on this route (research/corridor-world.mjs:319)" } },
  signalCycle: { ticks: 200, source: "the ns/ew plan repeats every 200 ticks from tick 0 " +
    "(research/corridor-waiting-area-demo.mjs:51-54)" },
}, import.meta.url);
export const provenance = template.provenance;
