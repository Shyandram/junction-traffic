// v0.7 T8 (b): builds and measures the car-strikes-pedestrian world-v1 package of the G9 key case.
// Every constant is a register row (docs/superpowers/research/2026-12-10-v07-rules-register.md): K-165 and K-166 (the speed and front sets),
// K-167 and K-212 (pedestrian geometry), K-210 and K-211 (road, car, duration), K-213 (front kind), K-214 and K-215 (what is measured).
// Nothing here changes core behaviour: the package is data, the world is the unchanged traffic CLI.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readWorldRagdoll, ragdollFrontKind } from "../../physics/ragdoll.js";
import { canonicalJson } from "../../studio/lab/provenance.mjs";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { crashPhysicsBlock } from "../crash-physics-specs.mjs";
import { twoLaneScenario } from "../g32/scripted-actor.mjs";

export const THROW_SPEEDS_KMH = Object.freeze([30, 40, 50]); // K-165
export const THROW_FRONTS = Object.freeze(["car", "suv"]); // K-166
export const THROW_SCENE = Object.freeze({ // K-210 to K-212
  length_m: 400, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 160,
  front_start_m: 20, approach_gap_m: 3, run_up_s: 2, walk_mps: 1.2,
});
const STEP_S = THROW_SCENE.step_ns / 1e9;

/** The world-v1 block with the vehicle front of `car` set to the requested front (K-213). */
export function throwBlock(front) {
  const kind = ragdollFrontKind(front);
  if (!(kind >= 0)) throw new Error(`Unknown vehicle front: ${front}`);
  const block = crashPhysicsBlock();
  return { ...block, effect_kinds: { ...block.effect_kinds, car: kind } };
}

/** The scene: a car at constant speed, a pedestrian walking across its lane, side-on, 3 m ahead of the front when on the centre line. */
export function pedestrianThrowScene(kmh) {
  const { length_m, lane_width_m, step_ns, duration_ticks, front_start_m, approach_gap_m, run_up_s, walk_mps } = THROW_SCENE;
  const v = kmh / 3.6;
  const x = front_start_m + approach_gap_m + v * run_up_s;
  const scene = twoLaneScenario({ length_m, lane_width_m, step_ns, duration_ticks });
  scene.actions = Array.from({ length: duration_ticks }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [{ id: "striker", type: "car", start_lane_id: "main", end_lane_id: "main",
      entry_front_s_m: front_start_m, desired_mps: v, entry_speed_mps: v }] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "striker", acceleration_mps2: 0 }] }),
    physics: { pedestrians: [{ agent_id: "person", position_m: [x, walk_mps * (index * STEP_S - run_up_s), 0], yaw_rad: Math.PI / 2,
      physics_state: "moving", velocity_mps: [0, walk_mps, 0] }] },
  }));
  return scene;
}

function streamSha256(stdout) {
  const newline = stdout.indexOf("\n");
  const head = JSON.parse(stdout.slice(0, newline));
  delete head.manifest?.closed_loop?.behaviour_legacy;
  return createHash("sha256").update(canonicalJson(head)).update("\n").update(stdout.slice(newline + 1)).digest("hex");
}

/** Writes the package to a scratch directory, runs the traffic CLI once and returns the frame rows and the stream hash. */
export async function runPackage(scene, block, { cli = process.env.JUNCTION_CORE_CLI } = {}) {
  if (!cli) throw new Error("JUNCTION_CORE_CLI is not set");
  const temp = await mkdtemp(join(tmpdir(), "junction-keycase-"));
  try {
    const dir = join(temp, "scene");
    const path = await writeCorridorPackage(scene, dir);
    const manifest = JSON.parse(await readFile(path, "utf8"));
    manifest.closed_loop.crash_physics = block;
    await writeFile(path, JSON.stringify(manifest));
    const run = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 256 << 20 });
    if (run.status !== 0) throw new Error(`traffic CLI exited ${run.status}: ${run.stderr.slice(0, 500)}`);
    const frames = run.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
    return { frames, stream_sha256: streamSha256(run.stdout) };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

const agentAt = (frames, tick, id) => frames.find(frame => frame.observation.tick === tick)?.observation.agents.find(row => row.id === id);

/** K-214 and K-215: the throw distance, projection efficiency, rest time and lying height of the struck pedestrian. */
export function measureThrow(frames, { kmh }) {
  const contact = frames.flatMap(frame => frame.events).find(event => event.type === "contact" && event.agent_ids.includes("person"));
  if (!contact) return { struck: false };
  const before = agentAt(frames, contact.tick - 1, "person"), car = agentAt(frames, contact.tick - 1, "striker");
  const rows = frames.filter(frame => frame.observation.ragdolls?.length);
  const last = rows.at(-1)?.observation.ragdolls[0];
  if (!before || !car || !last) return { struck: true, contact_tick: contact.tick, settled: false };
  const hip = last.points_m[2], heading = car.yaw_rad;
  const throw_m = (hip[0] - before.position_m[0]) * Math.cos(heading) + (hip[1] - before.position_m[1]) * Math.sin(heading);
  const v = kmh / 3.6;
  const settledRow = rows.find(frame => frame.observation.ragdolls[0].physics_state === "settled");
  const pose = readWorldRagdoll(Float64Array.from([last.time_s, last.clock_s, last.start_time_s, +last.miss, +(last.physics_state === "settled"),
    last.contact_time_s ?? -1, last.peak_speed_mps, ...last.points_m.flat(), ...last.previous_points_m.flat()]), last.height_m, last.mass_kg,
    last.heading_rad, last.ground_z_m);
  return { struck: true, contact_tick: contact.tick, closing_speed_mps: contact.closing_speed_mps, throw_m,
    peak_speed_mps: last.peak_speed_mps, eta: last.peak_speed_mps / v,
    settled: Boolean(settledRow) && last.physics_state === "settled", settle_s: last.time_s,
    settle_ticks_after_contact: settledRow ? settledRow.observation.tick - contact.tick : null,
    lying_height_m: pose.body_bounds_m.max[2] };
}

/** One row of the key case: build, run through the traffic world, measure. */
export async function runThrowCase({ kmh, front }, options) {
  const { frames, stream_sha256 } = await runPackage(pedestrianThrowScene(kmh), throwBlock(front), options);
  return { kmh, front, ...measureThrow(frames, { kmh }), stream_sha256 };
}
