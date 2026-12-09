// v0.9 Task 23: a CorridorWorld-shaped view of one `junction_core_cli` run, so the existing Seattle and Yingcai runners (which drive `world.reset(scenario)` and
// `world.step()` and read `{ observation, events, done }`) can run on the C++ core with the frozen behaviour set. The package is written, the core runs to a
// file (one protocol-1 record per line), and the file is replayed record by record with a synchronous line reader, so no run holds all frames in memory.
// Nothing here changes a model: it only moves the frames of the core to the runner.
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeCorridorPackage } from "../corridor-package.mjs";

/** Synchronous line reader over a file (UTF-8; a line is complete up to "\n"). */
export function createLineReader(path, chunkBytes = 1 << 22) {
  const fd = openSync(path, "r");
  const chunk = Buffer.allocUnsafe(chunkBytes);
  let pending = Buffer.alloc(0);
  let eof = false;
  return {
    next() {
      for (;;) {
        const at = pending.indexOf(10);
        if (at >= 0) { const line = pending.subarray(0, at).toString("utf8"); pending = pending.subarray(at + 1); return line; }
        if (eof) { const rest = pending.toString("utf8"); pending = Buffer.alloc(0); return rest.length ? rest : null; }
        const n = readSync(fd, chunk, 0, chunkBytes, null);
        if (n === 0) eof = true; else pending = Buffer.concat([pending, chunk.subarray(0, n)]);
      }
    },
    close() { closeSync(fd); },
  };
}

/**
 * Writes `scenario` as a package under `workDir/pkg`, runs the core CLI to `workDir/frames.jsonl`, and returns a world with `reset()` (the tick-0 observation)
 * and `step()` (the next frame as `{ observation, events, done }`). `close()` removes the work directory. `cli` defaults to JUNCTION_CORE_CLI.
 */
export async function createCoreWorld(scenario, workDir, { cli = process.env.JUNCTION_CORE_CLI, keep = false } = {}) {
  if (!cli) throw new Error("core world: set JUNCTION_CORE_CLI or pass cli");
  mkdirSync(workDir, { recursive: true });
  const folder = join(workDir, "pkg");
  const framesPath = join(workDir, "frames.jsonl");
  await writeCorridorPackage(scenario, folder);
  const out = openSync(framesPath, "w");
  let result;
  try { result = spawnSync(cli, [folder], { stdio: ["ignore", out, "pipe"], maxBuffer: 1 << 24 }); } finally { closeSync(out); }
  if (result.status !== 0) throw new Error(`core world: ${cli} exited ${result.status}${result.signal ? ` (${result.signal})` : ""}: ${String(result.stderr).trim().slice(0, 300)}`);
  const reader = createLineReader(framesPath);
  const nextFrame = () => {
    for (;;) {
      const line = reader.next();
      if (line === null) return null;
      if (!line) continue;
      const record = JSON.parse(line);
      if (record.type === "frame") return record;
    }
  };
  let first = nextFrame();
  return {
    reset() {
      if (!first) throw new Error("core world: the core wrote no frame");
      const { observation } = first;
      first = null;
      return observation;
    },
    step() {
      const record = nextFrame();
      if (!record) throw new Error("core world: the core stream ended before the done frame");
      return { observation: record.observation, events: record.events ?? [], done: record.done === true };
    },
    close() { reader.close(); if (!keep) rmSync(workDir, { recursive: true, force: true }); },
    framesPath,
    folder,
    dir: dirname(folder),
  };
}
