// F7 weather: a signalised crosswalk in fog with pulsed pedestrians; the ego is a crosswalk-approach car.
import { defineTemplate } from "../template.mjs";

export const template = defineTemplate({
  id: "weather/crosswalk-fog", family: "F7", title: "Signalised crosswalk in fog",
  sourceId: "corridor-weather-experiment",
  signalCycle: { ticks: 300, source: "CYCLE = 300 and the town/walk plan repeats from tick 0 " +
    "(research/corridor-weather-experiment.mjs:6, 37-44)" },
}, import.meta.url);
export const provenance = template.provenance;
