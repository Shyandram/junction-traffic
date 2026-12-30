// Closing lanes during a run of an imported place (interface layer: no behaviour here). The run is computed again from the same
// package with a recorded list of changes, each { tick, close?: [lane ids], open?: [lane ids] }, applied by the core before the step
// that makes that tick's frame (native/core/world/live_controls.h, "lane_closures"). Everything before the first tick is unchanged.
import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

// The block that lets a package take recorded changes. It has no arrival stream, so the package's own arrivals are never redrawn.
export const PLACE_LIVE_BLOCK = Object.freeze({ version: "v08-live-1", seed: 0, weights: { car: 1 }, streams: [] });

// A copy of the package with that block; the original is not touched.
export async function derivePackage(source, destination) {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".json") && entry.name !== "studio-run.json") await copyFile(join(source, entry.name), join(destination, entry.name));
  }
  const manifest = JSON.parse(await readFile(join(destination, "manifest.json"), "utf8"));
  manifest.closed_loop.live_controls = PLACE_LIVE_BLOCK;
  await writeFile(join(destination, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

// The action stream of a whole run: one line per tick, empty but for the recorded changes.
export function closureActions(changes, ticks) {
  const at = new Map();
  for (const { tick, close = [], open = [] } of changes) {
    const row = at.get(tick) ?? { kind: "lane_closures", close: [], open: [] };
    row.close.push(...close);
    row.open.push(...open);
    at.set(tick, row);
  }
  let text = "";
  for (let tick = 1; tick <= ticks; tick++) text += at.has(tick) ? `${JSON.stringify({ controls: [at.get(tick)] })}\n` : "{}\n";
  return text;
}
