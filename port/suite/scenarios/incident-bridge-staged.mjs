// F8 incident: a bridge span is reported, closed and reopened in stages; the ego is an upper-deck car behind it.
import { defineTemplate } from "../template.mjs";

export const template = defineTemplate({
  id: "incident/bridge-staged", family: "F8", title: "Bridge closure with staged reopening",
  sourceId: "corridor-incident-recovery-demo",
  signalCycle: { ticks: null, source: "no signal groups (research/corridor-incident-recovery-demo.mjs)" },
}, import.meta.url);
export const provenance = template.provenance;
