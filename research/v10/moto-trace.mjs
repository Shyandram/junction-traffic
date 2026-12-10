// v10 fix: per-tick trace of named vehicles (wait reason, station, along speed, lateral offset) for the scenes of moto-start.mjs.
//   node research/v10/moto-trace.mjs --scene red|signal-mixed|junction-sN --ids a,b --from 450 --to 520 [--off] [--every 1]
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { sceneDir, withOff } from "./moto-start.mjs";

const { values } = parseArgs({ options: { scene: { type: "string" }, ids: { type: "string" }, from: { type: "string" }, to: { type: "string" }, off: { type: "boolean" }, every: { type: "string" } } });
const ids = new Set(values.ids.split(","));
const root = mkdtempSync(join(tmpdir(), "v10-trace-"));
try {
  const dir = await sceneDir(values.scene, root);
  if (values.off) withOff(dir);
  const run = spawnSync(process.env.JUNCTION_CORE_CLI, [dir], { encoding: "utf8", maxBuffer: 1 << 30 });
  for (const line of run.stdout.split("\n")) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (row.type !== "frame") continue;
    const tick = row.observation.tick;
    if (tick < Number(values.from) || tick > Number(values.to) || tick % Number(values.every ?? 1)) continue;
    for (const agent of row.observation.agents) {
      if (!ids.has(agent.id)) continue;
      const v = (agent.velocity_mps?.[0] ?? 0) * Math.cos(agent.yaw_rad ?? 0) + (agent.velocity_mps?.[1] ?? 0) * Math.sin(agent.yaw_rad ?? 0);
      if (process.env.TRACE_RAW) { console.log(JSON.stringify(agent)); continue; }
      console.log(tick, agent.id, agent.lane_id, agent.position_m?.slice(0, 2).map(x => x.toFixed(2)).join(","), `s${(agent.s_m ?? 0).toFixed(2)}`, `v${v.toFixed(2)}`, `o${(agent.lateral_offset_m ?? 0).toFixed(2)}`, agent.wait_reason ?? "-");
    }
    for (const event of row.events ?? []) if (event.agent_id && ids.has(event.agent_id)) console.log(tick, "EVENT", event.type, event.agent_id, event.reason ?? "");
  }
} finally { rmSync(root, { recursive: true, force: true }); }
