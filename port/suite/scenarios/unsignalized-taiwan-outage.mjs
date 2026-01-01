// F3 Taiwan junction during a signal outage: Article 102 priority between the major and the minor road; the ego is minor.
import { defineTemplate } from "../template.mjs";

export const template = defineTemplate({
  id: "unsignalized/taiwan-outage", family: "F3", title: "Signal outage at a Taiwan junction, ego on the minor road",
  sourceId: "corridor-taiwan-junction-demo",
  signalCycle: { ticks: null, source: "the outage timeline is the template's content, not a cycle: normal phases, then dark " +
    "180-600, then recovery (research/corridor-flashing-demo.mjs:83, flashing turned off by " +
    "research/corridor-taiwan-junction-demo.mjs:35)" },
}, import.meta.url);
export const provenance = template.provenance;
