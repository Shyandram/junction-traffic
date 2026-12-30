// Per-step pose invariants of junction movements (interaction-1 and gap-2 part (a)).
// Physics only: no pass threshold of this project's own. The tolerances are numerical (rounding of the stream and of the step).
//
// Invariants, per agent and per step:
//  ground speed   speed * dt - |change of offset| <= |dp| <= top speed * dt + |change of offset|: a body covers its own speed
//                 over the ground, offset from the path or not
//  heading        |dyaw| <= speed * dt / R, with R the smaller of the class's minimum radius and the movement's path radius,
//                 less an inward (plus an outward) lateral offset
//  lateral_accel  speed * |dyaw| / dt <= mu * g (dry tyre peak, the value of the core's dry braking limit)
// A movement whose path is tighter than the class can steer is not hidden: its steps are counted under `tighterThanClass`
// (the importer lists these movements); the heading invariant then only asks the pose to follow the path.
// Bodies the crash solver has taken over (physics_state) are not path followers: their steps are only counted.

export const TYRE_ACCEL_MPS2 = 0.92 * 9.81;

// Rear-axle minimum turning radius L / tan(max steer) of the G26 donors in native/core/world/profile.h, and the distance from
// the rear axle to the body centre (length / 2 - rear overhang). The body centre is the point that follows the path, so its
// minimum radius is hypot(rear radius, that distance). bicycle has no donor wheelbase: not assessed.
const DONORS = {
  car: { length: 4.63, wheelbase: 2.7, rear: (4.63 - 2.7) / 2, steer: 0.6 },
  motorcycle: { length: 1.8, wheelbase: 1.25, rear: (1.8 - 1.25) / 2, steer: 0.5 },
  bus: { length: 11.98, wheelbase: 6.1, rear: 3.3, steer: 0.62 },
  heavy_vehicle: { length: 11.105, wheelbase: 6.43, rear: 3.395, steer: 0.6 },
  articulated_vehicle: { length: 11.105, wheelbase: 6.43, rear: 3.395, steer: 0.6 }, // the rigid-truck donor, as profile.h
};

export const CLASS_MIN_RADIUS_M = Object.freeze(Object.fromEntries(Object.entries(DONORS).map(([type, d]) =>
  [type, Math.hypot(d.wheelbase / Math.tan(d.steer), d.length / 2 - d.rear)])));

export const wrapAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

// frames: core CLI stream rows ({ observation: { tick, agents } }) recorded with stride 1. movementRadius: id -> path minimum radius (m).
export function observePoses(frames, { dt, movementRadius = new Map(), tolerance = { m: 2e-3, rad: 2e-3, accel: 0.05 } }) {
  const last = new Map();
  const violations = [];
  const peak = { lateral_accel_mps2: 0, heading_step_rad: 0 };
  let steps = 0, tighterThanClass = 0, physicsSteps = 0;
  for (const { observation: frame } of frames) {
    for (const agent of frame?.agents ?? []) {
      const before = last.get(agent.id);
      const speed = Math.hypot(agent.velocity_mps[0], agent.velocity_mps[1]);
      const movement = agent.movement_id ?? before?.movement_id;
      const now = { tick: frame.tick, position: agent.position_m, yaw: agent.yaw_rad, speed, movement_id: agent.movement_id,
        offset: agent.lateral_offset_m ?? 0, physics: agent.physics_state !== undefined };
      last.set(agent.id, now);
      if (!before || frame.tick !== before.tick + 1) continue;
      if (now.physics || before.physics) {
        physicsSteps++;
        continue;
      }
      steps++;
      const top = Math.max(speed, before.speed);
      const moved = Math.hypot(agent.position_m[0] - before.position[0], agent.position_m[1] - before.position[1]);
      const signedTurn = wrapAngle(agent.yaw_rad - before.yaw), turned = Math.abs(signedTurn);
      const row = { agent_id: agent.id, type: agent.type, tick: frame.tick, movement_id: movement ?? null,
        lateral_offset_m: now.offset };
      const displacementBound = top * dt + Math.abs(now.offset - before.offset) + tolerance.m;
      if (moved > displacementBound) violations.push({ ...row, kind: "displacement", value: moved, bound: displacementBound });
      const floor = speed * dt - Math.abs(now.offset - before.offset) - tolerance.m;
      if (moved < floor) violations.push({ ...row, kind: "slow", value: moved, bound: floor });
      const classRadius = CLASS_MIN_RADIUS_M[agent.type] ?? Infinity;
      const pathRadius = movementRadius.get(movement) ?? Infinity;
      if (pathRadius < classRadius && turned > 0) tighterThanClass++;
      const radius = Math.min(classRadius, pathRadius);
      // An offset body turns about the path's centre: its own radius is the path radius less the inward offset.
      const own = Math.max(radius - now.offset * Math.sign(signedTurn), radius / 4);
      const headingBound = top * dt / own + tolerance.rad;
      if (turned > headingBound) violations.push({ ...row, kind: "heading", value: turned, bound: headingBound });
      const accel = top * turned / dt;
      if (accel > TYRE_ACCEL_MPS2 + tolerance.accel) {
        violations.push({ ...row, kind: "lateral_accel", value: accel, bound: TYRE_ACCEL_MPS2 });
      }
      peak.lateral_accel_mps2 = Math.max(peak.lateral_accel_mps2, accel);
      peak.heading_step_rad = Math.max(peak.heading_step_rad, turned);
    }
  }
  return { steps, violations, peak, tighterThanClass, physicsSteps };
}
