// F1 straight street with a filtering strip: the source's slow car leads, the ego follows it, motorcycles filter past both.
import { defineTemplate } from "../template.mjs";

const SOURCE = "research/corridor-filtering-experiment.mjs";
export const template = defineTemplate({
  id: "arterial-filtering/straight-street", family: "F1", title: "Straight street, slow leader, motorcycles filter past the ego",
  sourceId: "corridor-filtering-experiment",
  // Reverses Task 1's stripping of slow-car (its ruling's cost-if-wrong: "Task 3 has to add a slow leader back"). A free ego
  // at the riders' own 6 m/s is never anyone's slower leader, so no rider could filter past it.
  restoreActors: { "slow-car": `the source's 1.7 m/s leader (${SOURCE}:37), scripted at its source tick so that the ego ` +
    "behind it is slower than the riders and is filtered past; with it stripped no rider passed the ego at any seed tried" },
  rateOverrides: {
    "bg:street>exit:motorcycle:6": { rate_veh_per_h: 2 * 3600 / 10, assumed: "the source's 2 riders over its 10 s arrival " +
      `window (ticks 1-100, ${SOURCE}:37-39) rather than over the 110 s duration: the source places all its arrivals in the ` +
      "first 10 s, so the rate over the duration (65.5 veh/h) does not describe its intensity" },
  },
  egoWindow: { anchorTick: 64, anchorReason: `anchor: tick 64, where the source's first follower of the slow car ` +
    `(motorcycle-1) enters (${SOURCE}:38); the ego takes that place behind the slow car` },
  signalCycle: { ticks: null, source: `one green interval for the whole run (${SOURCE}:35)` },
}, import.meta.url);
export const provenance = template.provenance;
