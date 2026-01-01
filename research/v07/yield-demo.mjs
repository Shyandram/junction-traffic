// v0.7 T4 (register K-290, report only): the unsignalised crossing with eight walkers and eight cars, yield off or on, crowd off or on.
//   node research/v07/yield-demo.mjs   (needs JUNCTION_CORE_CLI)
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { writeCorridorPackage } from "../corridor-package.mjs";
import { createRedPedestrianScenario } from "../corridor-red-pedestrian-demo.mjs";
import { CROWD_BLOCK, YIELD_BLOCK } from "./yield-scene.mjs";

const cli = process.env.JUNCTION_CORE_CLI;

export function demoScene() {
  const scene = createRedPedestrianScenario("compliant");
  scene.manifest.duration_ticks = 600;
  delete scene.map.crosswalks[0].signal_group_id;
  scene.map.signal_groups = scene.map.signal_groups.filter(group => group.id !== "walk");
  scene.signalIntervals = [{ signal_group_id: "town", state: "green", tick: 0, until_tick: 601, source: "synthetic" }];
  scene.pedestrians = Array.from({ length: 8 }, (_, k) => ({ id: `p${k}`, crosswalk_id: "town-crosswalk", tick: 10 + 70 * k, speed_mps: 1.35, direction: 1 }));
  scene.arrivals = Array.from({ length: 8 }, (_, k) => ({ id: `c${k}`, type: "car", tick: 5 + 70 * k, start_lane_id: "west", end_lane_id: "east",
    entry_front_s_m: 37, entry_speed_mps: 10, desired_mps: 10 }));
  return scene;
}

async function run(yieldOn, crowd) {
  const root = mkdtempSync(join(tmpdir(), "v07-demo-"));
  const path = await writeCorridorPackage(demoScene(), join(root, "s"));
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  if (yieldOn) manifest.closed_loop.pedestrian_yield = { ...YIELD_BLOCK };
  if (crowd) manifest.closed_loop.pedestrian_crowd = { ...CROWD_BLOCK };
  writeFileSync(path, JSON.stringify(manifest));
  const out = spawnSync(cli, [join(root, "s")], { encoding: "utf8", maxBuffer: 1 << 28 });
  rmSync(root, { recursive: true, force: true });
  if (out.status !== 0) throw new Error(out.stderr);
  const rows = out.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
  const events = rows.flatMap(row => row.events);
  const requested = new Map(events.filter(e => e.type === "pedestrian_requested").map(e => [e.agent_id, e.tick]));
  const stepped = new Map(events.filter(e => e.type === "spawn" && e.agent_type === "pedestrian").map(e => [e.agent_id, e.tick]));
  const last = rows.at(-1).observation.tick;
  const ages = [...requested].map(([id, tick]) => ((stepped.get(id) ?? last) - tick) / 10);
  return { yield: yieldOn, crowd, crossings: events.filter(e => e.type === "despawn" && e.agent_type === "pedestrian").length,
    cars_completed: events.filter(e => e.type === "despawn" && e.agent_type !== "pedestrian").length, max_pending_age_s: Math.max(...ages),
    wait_gap: events.filter(e => e.type === "pedestrian_wait_gap").length, vehicle_yields: events.filter(e => e.type === "driver_yield_to_pedestrian").length,
    overruns: events.filter(e => /_overrun$/.test(e.type)).length, contacts: events.filter(e => e.type === "contact").length };
}

for (const crowd of [false, true]) for (const yieldOn of [false, true]) console.log(JSON.stringify(await run(yieldOn, crowd)));
