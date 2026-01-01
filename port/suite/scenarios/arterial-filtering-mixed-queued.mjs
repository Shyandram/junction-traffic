// F1 mixed-traffic arterial: a queued signalised approach where motorcycles filter past the queue; the ego is a through car.
import { defineTemplate } from "../template.mjs";

export const template = defineTemplate({
  id: "arterial-filtering/mixed-queued", family: "F1", title: "Mixed junction, queued receiving lane, motorcycle filtering",
  sourceId: "corridor-mixed-junction",
  signalCycle: { ticks: null, source: "a one-shot timeline, not a fixed cycle: approach-signal opens with a 220-tick red, " +
    "runs 240-tick cycles to 1420 and stays green after (research/corridor-mixed-junction.mjs:29-30); receiving-signal " +
    "releases the downstream queue once (research/corridor-mixed-junction.mjs:91-93)" },
}, import.meta.url);
export const provenance = template.provenance;
