// Replay JSONL (junction_core_cli / Studio protocol 1: one `scene` row, then `frame` rows) -> per-tick actor poses.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

const KNOWN_TYPES = new Set(["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle", "pedestrian"]);

export async function readReplay(path) {
  const hash = createHash("sha256");
  const stream = createReadStream(path);
  stream.on("data", chunk => hash.update(chunk));
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let scene = null, sceneCount = 0;
  const frames = [];
  for await (const line of rl) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (row.type === "scene") { scene = row; sceneCount++; } else if (row.type === "frame") frames.push(row);
  }
  if (!scene) throw new Error("replay has no scene row");
  return { scene, sceneCount, frames, sha256: hash.digest("hex") };
}

/** conformYaw(agent, x, y, yaw) may return a replacement yaw (yaw-conform.mjs) or null to keep it
 * @returns {{ dt_s:number, actors:Object, ticks:Array, skipped:Object }} compact trajectories in the replay (= .xodr) frame */
export function extractTrajectories({ scene, frames }, { conformYaw } = {}) {
  const stepNs = scene.manifest?.step_ns;
  if (!Number.isFinite(stepNs) || stepNs <= 0) throw new Error("scene.manifest.step_ns missing");
  const actors = {};
  const ticks = [];
  const skipped = { invalid: 0, unknown_type: {} };
  for (const f of frames) {
    const obs = f.observation;
    if (!obs) continue;
    const rows = [];
    for (const a of obs.agents ?? []) {
      if (a.valid === false) { skipped.invalid++; continue; }
      if (!KNOWN_TYPES.has(a.type)) skipped.unknown_type[a.type] = (skipped.unknown_type[a.type] ?? 0) + 1;
      const [x, y, z = 0] = a.position_m;
      const yaw = conformYaw ? conformYaw(a, x, y, a.yaw_rad ?? 0) ?? a.yaw_rad ?? 0 : a.yaw_rad ?? 0;
      const v = a.velocity_mps ?? [0, 0, 0];
      rows.push([a.id, +x.toFixed(4), +y.toFixed(4), +z.toFixed(4), +yaw.toFixed(5), +Math.hypot(v[0], v[1], v[2] ?? 0).toFixed(4),
        +(a.pitch_rad ?? 0).toFixed(5), +(a.roll_rad ?? 0).toFixed(5)]);
      if (!actors[a.id]) actors[a.id] = { type: a.type, length_m: a.length_m ?? null, width_m: a.width_m ?? null, height_m: a.height_m ?? null, first_tick: obs.tick, last_tick: obs.tick };
      actors[a.id].last_tick = obs.tick;
    }
    ticks.push({ tick: obs.tick, time_s: obs.time_ns / 1e9, a: rows });
  }
  return { dt_s: stepNs / 1e9, actors, ticks, skipped };
}

export function trajectoriesToCsv(traj) {
  const lines = ["tick,time_s,id,type,x_m,y_m,z_m,yaw_rad,speed_mps,pitch_rad,roll_rad"];
  for (const t of traj.ticks) for (const r of t.a) lines.push([t.tick, t.time_s, r[0], traj.actors[r[0]].type, ...r.slice(1)].join(","));
  return `${lines.join("\n")}\n`;
}
