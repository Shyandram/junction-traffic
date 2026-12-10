// v10 T2: the 40-minute simulated run of a motorcycle-heavy synthetic package: no deadlock, no stuck offset.
//
//   node research/v10/moto-long-run.mjs [--minutes 40] [--off] [--list contact,vehicle_disabled --first 12]
//
// --list prints the first `--first` events of those types on stderr with the state of the vehicles they name (this frame and the one before).
//
// Plays research/v10/moto-scenes.mjs flowStraight() (two 3.5 m lanes, 700 veh/h a lane, 40 percent motorcycles, a slow car every fifth car) on JUNCTION_CORE_CLI and prints one
// JSON line: the event counts, the trips that never finished, the longest time (s) a motorcycle kept a non-zero lateral offset, the longest time (s) any vehicle stood still and
// the largest number of vehicles in a frame. Exit 1 when a trip is unfinished or a motorcycle held an offset for more than 120 s.
import { parseArgs } from "node:util";

import { flowStraight, streamScene } from "./moto-scenes.mjs";

const { values } = parseArgs({ options: { minutes: { type: "string" }, off: { type: "boolean" }, list: { type: "string" }, first: { type: "string" } } });
const minutes = Number(values.minutes ?? 40);
const scene = flowStraight({ seconds: minutes * 60, perLaneVph: 700, motoShare: 0.4, slowEvery: 5, seed: 11 });
const offsetRun = new Map();  // id -> consecutive ticks with a non-zero offset
const standing = new Map();   // id -> consecutive ticks standing
let longestOffset = 0, longestStand = 0, peak = 0;
const riders = new Set();
const listed = new Set((values.list ?? "").split(",").filter(Boolean));
let printed = 0, previous = new Map();
const result = await streamScene(scene, (frame, events) => {
  const now = new Map(frame.observation.agents.map(agent => [agent.id, agent]));
  for (const event of events) {
    if (!listed.has(event.type) || printed >= Number(values.first ?? 12)) continue;
    printed += 1;
    const ids = [event.agent_id, event.other_id, event.filter_agent_id, ...(event.agent_ids ?? [])].filter(Boolean);
    const show = byId => ids.filter(id => byId.has(id)).map(id => { const a = byId.get(id); return `${id}:${a.type[0]} ${a.lane_id ?? "-"} s${(a.s_m ?? 0).toFixed(2)} v${Math.hypot(...(a.velocity_mps ?? [0, 0, 0])).toFixed(2)} o${(a.lateral_offset_m ?? 0).toFixed(2)} ${a.wait_reason ?? ""}`; }).join(" | ");
    console.error(`${frame.observation.tick} ${event.type} ${ids.join(",")}\n   before: ${show(previous)}\n   now:    ${show(now)}`);
  }
  previous = now;
  const here = new Set(), held = new Set();
  for (const agent of frame.observation.agents) {
    if (agent.type === "pedestrian") continue;
    if (agent.type === "motorcycle" && Math.abs(agent.lateral_offset_m ?? 0) > 1e-9) {
      riders.add(agent.id);
      held.add(agent.id);
      offsetRun.set(agent.id, (offsetRun.get(agent.id) ?? 0) + 1);
      longestOffset = Math.max(longestOffset, offsetRun.get(agent.id));
    }
    if (Math.hypot(...(agent.velocity_mps ?? [0, 0, 0])) < 0.05) {
      here.add(agent.id);
      standing.set(agent.id, (standing.get(agent.id) ?? 0) + 1);
      longestStand = Math.max(longestStand, standing.get(agent.id));
    }
  }
  for (const id of [...offsetRun.keys()]) if (!held.has(id)) offsetRun.delete(id);
  for (const id of [...standing.keys()]) if (!here.has(id)) standing.delete(id);
  peak = Math.max(peak, frame.observation.agents.length);
}, { off: values.off });
const out = { minutes, trips: scene.arrivals.length, unfinished: result.unfinished.length, unfinished_ids: result.unfinished.slice(0, 8), riders_with_offset: riders.size,
  longest_offset_hold_s: longestOffset / 10, longest_standstill_s: longestStand / 10, peak_agents: peak, counts: result.counts };
console.log(JSON.stringify(out));
process.exit(result.unfinished.length > 0 || out.longest_offset_hold_s > 120 ? 1 : 0);
