// v10 T4: group the raw contact events of synthetic baseline packages into incidents (one incident = one unordered agent pair, events at most --gap ticks apart).
//
//   node research/v10/moto-incidents.mjs --only a,b [--off] [--gap 30] [--detail]
//
// Runs the core (JUNCTION_CORE_CLI) on each named baseline package (research/v07/baseline-packages.mjs; synthetic only) and prints one JSON row per package:
// raw contact events, incidents, incidents that name a motorcycle, and a count by pair of vehicle types. --detail adds one line per incident: first tick, the two
// agents (type, lane, station, speed, lateral offset) in the frame of the first event, the kind of the first event and its closing speed.
// --off sets closed_loop.motorcycle_lateral "off" first. Nothing is written outside a temp directory.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { baselinePackages } from "../v07/baseline-packages.mjs";

const { values } = parseArgs({ options: { only: { type: "string" }, off: { type: "boolean" }, gap: { type: "string" }, detail: { type: "boolean" } } });
const cli = process.env.JUNCTION_CORE_CLI;
if (!cli || !values.only) { console.error("usage: moto-incidents.mjs --only a,b [--off] [--gap ticks] [--detail]; JUNCTION_CORE_CLI must be set"); process.exit(2); }
const gap = Number(values.gap ?? 30);
const root = mkdtempSync(join(tmpdir(), "v10-incidents-"));
try {
  for (const entry of await baselinePackages({ root, only: values.only.split(",") })) {
    if (values.off) {
      const file = join(entry.dir, "manifest.json");
      const manifest = JSON.parse(readFileSync(file, "utf8"));
      manifest.closed_loop = { ...manifest.closed_loop, motorcycle_lateral: "off" };
      writeFileSync(file, `${JSON.stringify(manifest)}\n`);
    }
    const actions = join(entry.dir, "actions.jsonl");
    const run = spawnSync(cli, [entry.dir, ...(existsSync(actions) ? ["--actions", actions] : [])], { encoding: "utf8", maxBuffer: 1 << 30 });
    if (run.status !== 0) { console.error(`core exit ${run.status}`); process.exit(1); }
    const open = new Map();
    const incidents = [];
    let raw = 0;
    for (const line of run.stdout.split("\n")) {
      if (!line) continue;
      const row = JSON.parse(line);
      if (row.type !== "frame") continue;
      const tick = row.observation?.tick ?? 0;
      const byId = new Map((row.observation?.agents ?? []).map(agent => [agent.id, agent]));
      for (const event of row.events ?? []) {
        if (event.type !== "contact") continue;
        raw += 1;
        const ids = [...event.agent_ids].sort();
        const key = ids.join("|");
        const last = open.get(key);
        if (last && tick - last.last <= gap) { last.last = tick; last.events += 1; continue; }
        const describe = id => { const a = byId.get(id); return a ? { id, type: a.type, lane: a.lane_id ?? a.segment_id, s: +(a.s_m ?? 0).toFixed(2), v: +Math.hypot(...(a.velocity_mps ?? [0, 0, 0])).toFixed(2), off: +(a.lateral_offset_m ?? 0).toFixed(2) } : { id }; };
        const incident = { tick, last: tick, events: 1, ids, agents: ids.map(describe), kind: event.kind, closing: +(event.closing_speed_mps ?? 0).toFixed(2) };
        incidents.push(incident);
        open.set(key, incident);
      }
    }
    const byPair = {};
    for (const incident of incidents) {
      const pair = incident.agents.map(a => a.type ?? "?").sort().join("+");
      byPair[pair] = (byPair[pair] ?? 0) + 1;
    }
    const withMoto = incidents.filter(incident => incident.agents.some(a => a.type === "motorcycle")).length;
    console.log(JSON.stringify({ name: entry.name, raw_events: raw, incidents: incidents.length, incidents_with_motorcycle: withMoto, by_pair: byPair }));
    if (values.detail) for (const incident of incidents) console.log("  ", incident.tick, incident.kind, `closing ${incident.closing}`, `x${incident.events}`, incident.agents.map(a => `${a.id}:${(a.type ?? "?")[0]} ${a.lane ?? "-"} s${a.s} v${a.v} o${a.off}`).join(" | "));
  }
} finally { rmSync(root, { recursive: true, force: true }); }
