// G32 phase A scripted physics.moving pose helpers and two-lane CorridorWorld runner (Task 16 brief).
import { CorridorWorld } from "../corridor-world.mjs";

const isFiniteNum = (x) => typeof x === "number" && Number.isFinite(x);

/** Cubic Hermite smoothstep clamped to [0, 1]. */
export function smoothstep(s) {
  const u = Math.max(0, Math.min(1, s));
  return u * u * (3 - 2 * u);
}

function validateExcursion({ offset_m, ramp_s, hold_s, back_s }) {
  if (!isFiniteNum(offset_m)) throw new Error("excursionProfile: offset_m must be finite");
  for (const [name, value] of [["ramp_s", ramp_s], ["hold_s", hold_s], ["back_s", back_s]]) {
    if (!isFiniteNum(value) || value < 0) throw new Error(`excursionProfile: ${name} must be finite and non-negative`);
  }
  return { offset_m, ramp_s, hold_s, back_s, holdEnd: ramp_s + hold_s, total: ramp_s + hold_s + back_s };
}

/** Lateral offset y_m(t_s): smoothstep ramp out, constant hold, smoothstep return to 0. */
export function excursionProfile(spec) {
  const { offset_m, ramp_s, holdEnd, total, back_s } = validateExcursion(spec);
  return (t_s) => {
    if (t_s <= 0) return 0;
    if (t_s < ramp_s) return offset_m * smoothstep(t_s / ramp_s);
    if (t_s <= holdEnd) return offset_m;
    if (t_s < total) return offset_m * (1 - smoothstep((t_s - holdEnd) / back_s));
    return 0;
  };
}

/** Analytic lateral velocity dy/dt (m/s) matching excursionProfile (d/ds smoothstep(s) = 6s(1-s)). */
export function excursionVelocity(spec) {
  const { offset_m, ramp_s, holdEnd, total, back_s } = validateExcursion(spec);
  return (t_s) => {
    if (t_s <= 0 || t_s >= total) return 0;
    if (t_s < ramp_s) {
      const s = t_s / ramp_s;
      return (offset_m / ramp_s) * 6 * s * (1 - s);
    }
    if (t_s <= holdEnd) return 0;
    const s = (t_s - holdEnd) / back_s;
    return -(offset_m / back_s) * 6 * s * (1 - s);
  };
}

/** Analytic lateral acceleration d²y/dt² (m/s²) matching excursionVelocity (d/ds [6s(1-s)] = 6(1-2s)). */
export function excursionAccel(spec) {
  const { offset_m, ramp_s, holdEnd, total, back_s } = validateExcursion(spec);
  return (t_s) => {
    if (t_s <= 0 || t_s >= total) return 0;
    if (t_s < ramp_s) return (offset_m / (ramp_s * ramp_s)) * 6 * (1 - 2 * (t_s / ramp_s));
    if (t_s <= holdEnd) return 0;
    return -(offset_m / (back_s * back_s)) * 6 * (1 - 2 * ((t_s - holdEnd) / back_s));
  };
}

/** Build one physics.moving row (same fields as corridor-moving-crash-demo.mjs, without damage). */
export function movingRow({ id, x_m, y_m, speed_mps, vy_mps = 0, yaw_rate_rad_s = 0 }) {
  return {
    agent_id: id,
    position_m: [x_m, y_m, 0],
    yaw_rad: Math.atan2(vy_mps, speed_mps),
    velocity_mps: [speed_mps, vy_mps, 0],
    yaw_rate_rad_s,
  };
}

/** Build a two-lane CorridorWorld scenario matching corridor-ego-braking-demo.mjs (main at y=0, adjacent at y=+lane_width_m). */
export function twoLaneScenario({
  length_m,
  lane_width_m,
  step_ns,
  duration_ticks,
  roadside_stops,
  lane_change_zones,
  destination_groups,
  arrivals = [],
}) {
  if (!isFiniteNum(length_m) || !(length_m > 0)) throw new Error("twoLaneScenario: positive length_m is required");
  if (!isFiniteNum(lane_width_m) || !(lane_width_m > 0)) throw new Error("twoLaneScenario: positive lane_width_m is required");
  if (!Number.isSafeInteger(step_ns) || !(step_ns > 0)) throw new Error("twoLaneScenario: positive integer step_ns is required");
  if (!Number.isSafeInteger(duration_ticks) || !(duration_ticks > 0)) throw new Error("twoLaneScenario: positive integer duration_ticks is required");
  return {
    manifest: {
      schema_version: "0.1",
      scenario_id: "g32-two-lane",
      site_id: "synthetic-two-lane",
      coordinate_frame: { axes: "ENU" },
      step_ns,
      duration_ticks,
      closed_loop: {
        model: "lane-following-v1",
        following: "leader-braking-v1",
        external_flow: true,
        boundary_exchange: "synchronous-v1",
      },
      source: { dataset: "synthetic", recording_id: "g32-two-lane" },
    },
    map: {
      topology_version: "connected-3d-v1",
      lanes: ["main", "adjacent"].map((id, index) => ({
        id,
        centerline_m: [[0, index * lane_width_m, 0], [length_m, index * lane_width_m, 0]],
        width_m: lane_width_m,
        successors: [],
        allowed_types: ["car"],
      })),
      movements: [],
      stop_lines: [],
      signal_groups: [],
      ...(roadside_stops !== undefined && { roadside_stops }),
      ...(lane_change_zones !== undefined && { lane_change_zones }),
      ...(destination_groups !== undefined && { destination_groups }),
    },
    arrivals,
  };
}

/** Reset CorridorWorld on scenario and step through every tick with driver(tick, lastFrame) => action. */
export function runScripted(scenario, driver) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const duration = scenario.manifest.duration_ticks;
  const synchronous = scenario.manifest.closed_loop?.boundary_exchange === "synchronous-v1";
  const frames = [];
  let lastFrame = null;
  for (let tick = 1; tick <= duration; tick++) {
    const action = driver ? driver(tick, lastFrame) : undefined;
    const stepArg = synchronous && (!action || action.target_tick === undefined)
      ? { target_tick: tick, ...action }
      : action;
    const frame = world.step(stepArg);
    frames.push(frame);
    lastFrame = frame;
  }
  return frames;
}
