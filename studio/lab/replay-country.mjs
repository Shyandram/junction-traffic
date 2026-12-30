// The country a run took place in, from the map its replay begins with: an experiment's results are read in that country's
// units, whatever scene happens to be open. Null where there is no place (a sandbox or hand-built scene) or no replay.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

import { countryOf } from "../js/render/signal-styles.js";

export async function countryOfReplay(path) {
  const input = createReadStream(path);
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) return countryOf(JSON.parse(line.replace(/^\uFEFF/u, "")).map);
  } catch { /* no replay, or not one: no country */ } finally {
    input.destroy();
  }
  return null;
}
