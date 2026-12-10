// v10 T2: list the events of one synthetic package run with the state of the agents they name (the "remaining issues by cause" tool).
//
//   node research/v10/moto-events.mjs --package <baseline-name | dir | scene:red|flow|seam|long|scripted> [--types contact,stalled_vehicle_overrun] [--off] [--before 3]
//
// Runs the core (JUNCTION_CORE_CLI) on a named baseline package (research/v07/baseline-packages.mjs) or on a package directory, and prints one JSON line per event of the
// requested types: the event, then the agents it names (type, lane, position, speed, lateral offset) in the frame of the event and in the `--before` frames before it.
// Synthetic packages only; nothing is written outside a temp directory.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { baselinePackages } from "../v07/baseline-packages.mjs";
import { SCENES, writeScene } from "./moto-scenes.mjs";

const { values } = parseArgs({ options: { package: { type: "string" }, types: { type: "string" }, off: { type: "boolean" }, before: { type: "string" }, near: { type: "string" }, pretty: { type: "boolean" } } });
const sceneNames = Object.keys(SCENES);
const cli = process.env.JUNCTION_CORE_CLI;
if (!cli || !values.package) { console.error("usage: moto-events.mjs --package <name|dir> [--types a,b] [--off] [--before n] [--near metres] [--pretty]; JUNCTION_CORE_CLI must be set"); process.exit(2); }
const types = new Set((values.types ?? "contact,stalled_vehicle_overrun,tolerated_touch,queue_overrun,red_overrun,conflict_overrun").split(","));
const before = Number(values.before ?? 2);
const near = Number(values.near ?? 0);
const root = mkdtempSync(join(tmpdir(), "v10-events-"));
try {
  const sceneName = values.package.startsWith("scene:") ? values.package.slice(6) : null;
  if (sceneName && !SCENES[sceneName]) throw new Error(`unknown scene ${sceneName}; one of ${sceneNames.join(", ")}`);
  const dir = sceneName ? (() => { const made = join(root, sceneName); mkdirSync(made); writeScene(SCENES[sceneName](), made, { off: values.off }); return made; })()
    : existsSync(values.package) ? values.package : (await baselinePackages({ root, only: [values.package] }))[0].dir;
  if (values.off && !sceneName) {
    const file = join(dir, "manifest.json");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    manifest.closed_loop = { ...manifest.closed_loop, motorcycle_lateral: "off" };
    writeFileSync(file, `${JSON.stringify(manifest)}\n`);
  }
  const actions = join(dir, "actions.jsonl");
  const run = spawnSync(cli, [dir, ...(existsSync(actions) ? ["--actions", actions] : [])], { encoding: "utf8", maxBuffer: 1 << 30 });
  if (run.status !== 0) { console.error(`core exit ${run.status}: ${run.stderr.slice(0, 300)}`); process.exit(1); }
  const history = [];
  for (const line of run.stdout.split("\n")) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (row.type !== "frame") continue;
    const tick = row.observation?.tick ?? 0;
    const agents = new Map((row.observation?.agents ?? []).map(agent => [agent.id, agent]));
    history.push({ tick, agents });
    if (history.length > before + 1) history.shift();
    for (const event of row.events ?? []) {
      if (!types.has(event.type)) continue;
      const ids = [event.agent_id, event.other_id, event.filter_agent_id, ...(event.agent_ids ?? [])].filter(Boolean);
      const state = history.map(({ tick: at, agents: byId }) => ({
        tick: at,
        agents: [...new Set([...ids, ...(near > 0 ? [...byId.keys()].filter(id => {
          const anchor = byId.get(ids.find(first => byId.has(first)));
          const other = byId.get(id);
          return anchor && other.lane_id === anchor.lane_id && Math.abs(other.position_m[0] - anchor.position_m[0]) <= near;
        }) : [])])].filter(id => byId.has(id)).map(id => {
          const a = byId.get(id);
          return { id, type: a.type, lane: a.lane_id ?? a.segment_id, pos: a.position_m ?? a.s_m, speed: Math.hypot(...(a.velocity_mps ?? [0, 0, 0])), s: a.s_m, off: a.lateral_offset_m ?? 0, wait: a.wait_reason };
        }),
      }));
      if (!values.pretty) { console.log(JSON.stringify({ tick, event, state })); continue; }
      console.log(tick, event.type, event.agent_id ?? "", JSON.stringify(event.agent_ids ?? ""), event.reason ?? "", event.other_id ?? "", event.speed_before_mps?.toFixed(2) ?? "", event.contact_room_m?.toFixed(3) ?? "", event.light ?? "", event.physical ?? "", event.constraint_id ?? "");
      for (const frame of state) console.log("  ", frame.tick, frame.agents.map(a => `${a.id}:${a.type[0]} ${a.lane ?? "-"} s${(a.s ?? 0).toFixed(2)} v${(a.speed ?? 0).toFixed(1)} o${(+a.off).toFixed(2)} ${a.wait ?? ""}`).join(" | "));
    }
  }
} finally { rmSync(root, { recursive: true, force: true }); }
