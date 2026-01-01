import { basename, join } from "node:path";
import { parseArgs } from "node:util";

import { measureAmitFilteringWindows } from "./amit-filtering.mjs";
import { loadAmitReplay } from "./amit-replay.mjs";
import { requireValid } from "./road-map.mjs";

async function main() {
  const { positionals: [directory, ...clips], values } = parseArgs({ allowPositionals: true,
    options: { "return-strip": { type: "string" } } });
  const returnStrip = values["return-strip"] === undefined ? null : Number(values["return-strip"]);
  requireValid(directory && clips.length && (returnStrip === null || Number.isFinite(returnStrip) && returnStrip > 0),
    "Usage: amit-filtering-coverage.mjs DIRECTORY CLIP [CLIP ...] [--return-strip METRES]");
  const settings = ["A", "C"].flatMap(approach => returnStrip === null
    ? [15, 30, 45].map(length_m => ({ approach, length_m, includeKinematics: true }))
    : [0, 0.15, 0.30].map(lateral_clearance_m => ({ approach, length_m: returnStrip, includeKinematics: true,
      returnObservation: { window_s: 3, lateral_clearance_m } })));
  const recordings = [];
  for (const clip of clips) {
    requireValid(basename(clip) === clip, "Expected recording prefixes within the provided directory");
    const source = await loadAmitReplay(join(directory, clip), { release: "4.3" });
    recordings.push({ clip, windows: await measureAmitFilteringWindows(source, settings) });
  }
  console.log(JSON.stringify({ settings, recordings }, null, 2));
}

if (import.meta.main) await main();
