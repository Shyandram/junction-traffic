// Mean speed per lane of a finished run, for colouring the drawing (design 4.6 step 4). The numbers come from the traffic measures
// of the replay (lab/traffic-measures.mjs, `lane.<id>.mean_speed_kmh`: time-mean over the vehicle-frames on the lane); this module
// only picks the lane measures out and converts them to m/s. Lane ids are the compiler's `<road>:f<i>` / `<road>:b<i>`, so a result
// goes back onto the drawing lane by lane. Lanes with no vehicle in the replay are absent (the drawing shows them grey).
import { analyzeReplayFile } from "../lab/traffic-measures.mjs";

const PREFIX = "traffic.lane.";
const SUFFIX = ".mean_speed_kmh";

export function laneSpeedsFromMeasures(measures) {
  const lanes = {};
  for (const { name, value } of measures) {
    if (name.startsWith(PREFIX) && name.endsWith(SUFFIX) && Number.isFinite(value)) lanes[name.slice(PREFIX.length, name.length - SUFFIX.length)] = value / 3.6;
  }
  return lanes;
}

export async function laneSpeedsFromReplay(path) {
  const { measures } = await analyzeReplayFile(path);
  return laneSpeedsFromMeasures(measures);
}
