// Proof only, wired into nothing (design 2026-12-25-drive-real-places-design.md §4): one car at a real place with no other traffic,
// driven by {acceleration_mps2 (negative brakes), steer_rad} through a kinematic bicycle model; each tick its pose goes to the core
// as physics.moving, which takes the car out of traffic control. A toy pure-pursuit driver follows the route through the junction.
//   JUNCTION_CORE_CLI=... node port/measure/steering-proof.mjs [PLACE_ID]
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

import { buildPlace } from "../place.mjs";

// All ASSUMED, a mid-size car; only this proof uses them.
export const CAR = Object.freeze({ wheelbase_m: 2.7, max_steer_rad: 0.6, max_steer_rate_rps: 0.5, max_accel_mps2: 3, max_brake_mps2: 8 });
const TARGET_MPS = 6, LOOKAHEAD_M = 5;
const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value));

// One step of the kinematic bicycle model about the rear axle; `state` holds the body centre, as the core does.
export function bicycleStep(state, action, dt) {
  const steer = state.steer + clamp(clamp(action.steer_rad, CAR.max_steer_rad) - state.steer, CAR.max_steer_rate_rps * dt);
  const accel = Math.max(-CAR.max_brake_mps2, Math.min(CAR.max_accel_mps2, action.acceleration_mps2));
  const speed = Math.max(0, state.speed + accel * dt);
  const mean = (state.speed + speed) / 2, half = CAR.wheelbase_m / 2;
  const rate = mean / CAR.wheelbase_m * Math.tan(steer);
  const rear = [state.x - half * Math.cos(state.yaw), state.y - half * Math.sin(state.yaw)];
  const middle = state.yaw + rate * dt / 2;
  const yaw = state.yaw + rate * dt;
  return { x: rear[0] + mean * Math.cos(middle) * dt + half * Math.cos(yaw), y: rear[1] + mean * Math.sin(middle) * dt + half * Math.sin(yaw),
    z: state.z, yaw, speed, steer, rate };
}

const distanceToPath = (path, [x, y]) => {
  let best = { distance: Infinity, at: 0 }, run = 0;
  for (let i = 1; i < path.length; i++) {
    const [ax, ay] = path[i - 1], dx = path[i][0] - ax, dy = path[i][1] - ay, length = Math.hypot(dx, dy);
    if (!length) continue;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (length * length)));
    const distance = Math.hypot(ax + t * dx - x, ay + t * dy - y);
    if (distance < best.distance) best = { distance, at: run + t * length };
    run += length;
  }
  return { ...best, length: run };
};
const pointAt = (path, at) => {
  let run = 0;
  for (let i = 1; i < path.length; i++) {
    const length = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    if (length && run + length >= at) {
      const t = (at - run) / length;
      return [0, 1].map(axis => path[i - 1][axis] + t * (path[i][axis] - path[i - 1][axis]));
    }
    run += length;
  }
  return path.at(-1);
};

export function pursue(state, path) {
  const target = pointAt(path, distanceToPath(path, [state.x, state.y]).at + LOOKAHEAD_M);
  const rear = [state.x - CAR.wheelbase_m / 2 * Math.cos(state.yaw), state.y - CAR.wheelbase_m / 2 * Math.sin(state.yaw)];
  const bearing = Math.atan2(target[1] - rear[1], target[0] - rear[0]) - state.yaw;
  return { steer_rad: Math.atan2(2 * CAR.wheelbase_m * Math.sin(bearing), Math.hypot(target[0] - rear[0], target[1] - rear[1])),
    acceleration_mps2: TARGET_MPS - state.speed };
}

export async function steeringProof(cli, id = "place-chicago-pilsen") {
  const build = buildPlace({ id, traffic: "none", duration_s: 120 });
  const map = JSON.parse(build.files[0][1]);
  const lanes = new Map(map.lanes.map(row => [row.id, row]));
  const movements = new Map(map.movements.map(row => [row.id, row]));
  const directory = await mkdtemp(join(tmpdir(), "junction-steer-"));
  for (const [name, text] of build.files) await writeFile(join(directory, name), text);
  const child = spawn(cli, [directory, "--stdin-actions", "--driven", "ego"], { stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  child.stdin.on("error", () => {});
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const read = async type => {
    const { value, done } = await lines.next();
    if (done) throw new Error(`core stopped: ${stderr}`);
    const row = JSON.parse(value);
    if (row.type !== type) throw new Error(`expected ${type}, got ${row.type}`);
    return row;
  };
  try {
    await read("scene");
    let frame = await read("frame"), driven = await read("driven"), state = null, path = null;
    let worst = 0, travelled = 0, taken = 0, junctions = 0;
    for (let tick = 1; tick < build.limits.durationTicks; tick++) {
      const input = { target_tick: tick };
      const ego = frame.observation.agents.find(row => row.id === "ego");
      // Take over once the car is on the road (the core accepts a takeover only of a vehicle of the last frame).
      if (!state && ego) {
        const rest = driven.lane_ids.flatMap((lane, i) => [...lanes.get(lane).centerline_m,
          ...(driven.transitions[i] ? movements.get(driven.transitions[i].movement_id)?.path_m ?? [] : [])]);
        path = rest;
        junctions = driven.transitions.filter(row => row.movement_id).length;
        state = { x: ego.position_m[0], y: ego.position_m[1], z: ego.position_m[2], yaw: ego.yaw_rad,
          speed: Math.hypot(...ego.velocity_mps), steer: 0, rate: 0 };
      }
      let arrived = false;
      if (state) {
        const before = state;
        state = bicycleStep(state, pursue(state, path), 0.1);
        travelled += Math.hypot(state.x - before.x, state.y - before.y);
        const along = distanceToPath(path, [state.x, state.y]);
        worst = Math.max(worst, along.distance);
        // The height follows the nearest road point; these places are all but flat (a proof, not a slope model).
        input.physics = { contact_time_basis: "prior-step", moving: [{ agent_id: "ego", position_m: [state.x, state.y, state.z],
          yaw_rad: state.yaw, velocity_mps: [state.speed * Math.cos(state.yaw), state.speed * Math.sin(state.yaw), 0],
          yaw_rate_rad_s: state.rate }] };
        taken++;
        arrived = along.at > along.length - 3;
      }
      child.stdin.write(`${JSON.stringify(input)}\n`);
      frame = await read("frame");
      driven = await read("driven");
      if (arrived) break;
    }
    const car = frame.observation.agents.find(row => row.id === "ego");
    return { ticks_driven: taken, travelled_m: travelled, worst_offset_m: worst, junction_joins: junctions,
      in_traffic_control: driven.on_road, physics_state: car?.physics_state ?? null,
      pose_gap_m: car && state ? Math.hypot(car.position_m[0] - state.x, car.position_m[1] - state.y) : null };
  } finally {
    child.kill("SIGKILL");
    await rm(directory, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  console.log(JSON.stringify(await steeringProof(process.env.JUNCTION_CORE_CLI, process.argv[2])));
}
