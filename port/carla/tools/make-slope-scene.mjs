// Builds a synthetic world-v1 package with a known 6 % grade for the CARLA pitch/roll sign check (port/carla/README.md section 7).
// Four straight 200 m lanes, each rising 6 % toward +x (z = 0.06 x): an uphill car heading east, a downhill car heading west, and two
// uphill cars with a roll of +8 and -8 degrees. The cars are driven by the same pose feed the physics side uses (`physics.moving`):
// position is the body bottom centre, pitch is nose-up positive (route.cpp: atan2(dz, horizontal)), roll is right-side-down positive
// (perception.cpp optical_basis: the body-left axis tilts up). Nothing here changes core behaviour.
// Usage: node port/carla/tools/make-slope-scene.mjs OUT_DIR   (OUT_DIR must not exist)
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { writeCorridorPackage } from "../../../research/corridor-package.mjs";
import { twoLaneScenario } from "../../../research/g32/scripted-actor.mjs";

export const GRADE = 0.06;
export const LENGTH_M = 200;
export const STEP_NS = 100_000_000;
export const TICKS = 50;
export const SPEED_MPS = 8;
export const ROLL_DEG = 8;

const lane = (id, y, east) => {
  const xs = Array.from({ length: LENGTH_M / 10 + 1 }, (_, i) => i * 10);
  const points = xs.map(x => [x, y, GRADE * x]);
  return { id, centerline_m: east ? points : points.reverse(), width_m: 3.5, successors: [], allowed_types: ["car"] };
};

export const CARS = [
  { id: "up", lane: "l_up", y: 0, east: true, roll_deg: 0 },
  { id: "down", lane: "l_down", y: 4, east: false, roll_deg: 0 },
  { id: "bank_right", lane: "l_bank_r", y: 8, east: true, roll_deg: ROLL_DEG },
  { id: "bank_left", lane: "l_bank_l", y: 12, east: true, roll_deg: -ROLL_DEG },
];

export function slopeScene() {
  const scene = twoLaneScenario({ length_m: LENGTH_M, lane_width_m: 3.5, step_ns: STEP_NS, duration_ticks: TICKS });
  scene.map.lanes = CARS.map(car => lane(car.lane, car.y, car.east));
  const slope = Math.atan(GRADE);
  const start = 40; // horizontal metres from the low end of the road at tick 0
  scene.actions = Array.from({ length: TICKS }, (_, index) => {
    const t = index * STEP_NS / 1e9;
    const action = { target_tick: index + 1 };
    if (index === 0) {
      action.arrivals = CARS.map(car => ({ id: car.id, type: "car", start_lane_id: car.lane, end_lane_id: car.lane,
        entry_front_s_m: 10, desired_mps: SPEED_MPS, entry_speed_mps: SPEED_MPS }));
    } else {
      action.physics = { moving: CARS.map(car => {
        const dir = car.east ? 1 : -1;
        const x = car.east ? start + SPEED_MPS * Math.cos(slope) * t : LENGTH_M - start - SPEED_MPS * Math.cos(slope) * t;
        return { agent_id: car.id, position_m: [x, car.y, GRADE * x], yaw_rad: car.east ? 0 : Math.PI,
          pitch_rad: dir * slope, roll_rad: car.roll_deg * Math.PI / 180,
          velocity_mps: [dir * SPEED_MPS * Math.cos(slope), 0, dir * SPEED_MPS * Math.sin(slope)], yaw_rate_rad_s: 0, damage: { disabled: false } };
      }) };
    }
    return action;
  });
  return scene;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) { console.error("usage: node make-slope-scene.mjs OUT_DIR"); process.exit(2); }
  const dir = resolve(out);
  await mkdir(dirname(dir), { recursive: true });
  const manifestPath = await writeCorridorPackage(slopeScene(), dir);
  console.log(manifestPath);
}
