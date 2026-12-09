// v0.9 Task 12: synthetic yellow-light and wiring scenarios on the C++ core. Synthetic only; no fixture, clip or field data is read.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cppClosedLoop, streamCore, writeCppPackage } from "../../parity/amit-run-cpp.mjs";
import { plan, queuePackage } from "./start-stop-support.mjs";

export { plan, queuePackage };

/** One car at 13 m/s on a 60 m approach (stop line at its end, 6 m in at tick 1) through green `green` ticks, yellow `yellow` ticks, then red. */
export const yellowSignals = (green, yellow, duration) => plan([["green", green], ["yellow", yellow], ["red", duration]], duration);

/**
 * Runs the C++ core on a derived copy of the package. `mutate(closedLoop)` edits the closed_loop block (the cppClosedLoop of the package, behaviour_legacy "off").
 * Returns the per-tick rows { tick, agents: Map id -> { s, v } }, every event with its tick, and the record lines.
 */
export async function runCppWith(manifest, mutate = () => {}, { cli = process.env.JUNCTION_CORE_CLI, keepLines = false, editMap } = {}) {
  const closedLoop = cppClosedLoop(JSON.parse(readFileSync(manifest, "utf8")).closed_loop, {}, "off");
  mutate(closedLoop);
  const folder = mkdtempSync(join(tmpdir(), "v09-t12-cpp-"));
  writeCppPackage(manifest, folder, closedLoop);
  if (editMap) {  // edits the derived copy of map.json (e.g. a posted lane limit)
    const file = join(folder, "map.json");
    const map = JSON.parse(readFileSync(file, "utf8"));
    editMap(map);
    writeFileSync(file, `${JSON.stringify(map)}\n`);
  }
  const rows = [];
  const events = [];
  const lines = [];
  await streamCore(cli, folder, (record, line) => {
    if (keepLines) lines.push(line);
    if (record.type !== "frame") return;
    rows.push({ tick: record.observation.tick, agents: new Map(record.observation.agents.map(agent => [agent.id, { position: agent.position_m, speed: Math.hypot(...agent.velocity_mps) }])) });
    for (const event of record.events) events.push({ tick: record.observation.tick, ...event });
  });
  return { rows, events, lines, folder };
}

/** The largest deceleration (m/s^2) of vehicle `id` over the run, from the speed series. */
export function maxDecel(rows, id, dt = 0.1) {
  const v = speeds(rows, id);
  let worst = 0;
  for (let i = 1; i < v.length; i++) if (v[i] !== undefined && v[i - 1] !== undefined) worst = Math.max(worst, (v[i - 1] - v[i]) / dt);
  return worst;
}

/** The per-tick x position of one vehicle (undefined once it left). */
export const track = (rows, id) => rows.map(row => row.agents.get(id)?.position[0]);
export const speeds = (rows, id) => rows.map(row => row.agents.get(id)?.speed);
export const eventsOf = (events, type) => events.filter(event => event.type === type);
