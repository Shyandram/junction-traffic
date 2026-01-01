// The crash scene's scripted rear-end (v0.6 T3b), played through the core's own action channel (no new core rule).
//
// The sandbox engine scripts a `sudden_brake`: one car brakes hard, the car behind it is distracted and holds its throttle (engine.js
// runScripts, :832-883, :1730-1750). The core has no such script, but its stdin actions can set the acceleration of any active vehicle
// (`accelerations`, native/core/world/stream.cpp, advance_controlled_agent in world.cpp:2942-3017). The session manager calls
// `next(frame)` once per tick with the last frame the core wrote and sends what it returns, merged with the user's action. The choice of
// cars depends only on frames, so the same package and the same user actions give the same run. Constants: register K-88 to K-90.
//
// What differs from the sandbox (the unmapped rows say so): the core clamps a braking command to the vehicle's braking capability
// (K-89), not the script's 7.5 m/s2; and the sandbox also makes the follower tailgate (a tighter driver profile) until the pair is close
// enough, which the core cannot do per vehicle, so this script waits for a fitting pair (up to 25 s) instead.
import { STEP_NS } from "./compile.mjs";

export const BRAKING_MPS2 = Object.freeze({ car: 4.0, motorcycle: 3.5, heavy_vehicle: 4.0 }); // K-89, native/core/world/profile.h:44-48
const STEP_S = STEP_NS / 1e9;
const MIN_S_M = 30; // engine.js:837 `script.min_s ?? 30`
const TARGET_LATERAL_M = 0.6; // engine.js:855
const FOLLOWER_LATERAL_M = 1.2; // engine.js:841
const TARGET_MIN_SPEED_MPS = 6; // engine.js:855
const FOLLOWER_MAX_GAP_M = 90; // engine.js:856
const PAIR_WAIT_S = 25; // engine.js:870
const NO_PAIR_WAIT_S = 40; // engine.js:859
const SLACK_M = 1; // engine.js:850
const STOPPED_MPS = 0.1; // engine.js:1731
const speedOf = agent => Math.hypot(...(agent.velocity_mps ?? [0, 0, 0]));

export function createScripter(scripts = []) {
  const states = scripts.map(script => ({ script, phase: "waiting", since: null }));
  let speeds = new Map();

  function step(state, frame, agents, time) {
    const { script } = state;
    const inLane = agents.filter(agent => agent.type !== "pedestrian" && !agent.physics_state && agent.lane_id === script.lane_id && Number.isFinite(agent.s_m));
    if (state.phase === "waiting") {
      if (time < script.time) return null;
      const near = script.near_s ?? 120;
      const candidates = inLane.filter(agent => agent.s_m > MIN_S_M).sort((a, b) => Math.abs(a.s_m - near) - Math.abs(b.s_m - near));
      const decel = script.decel ?? 7;
      let lead = candidates[0];
      let follower = null;
      if (script.distract_follower) {
        const behind = target => inLane.filter(agent => agent.s_m < target.s_m && Math.abs((agent.lateral_offset_m ?? 0) - (target.lateral_offset_m ?? 0)) < FOLLOWER_LATERAL_M)
          .reduce((best, agent) => (!best || agent.s_m > best.s_m ? agent : best), null);
        const pairs = candidates.filter(agent => agent.type !== "motorcycle" && Math.abs(agent.lateral_offset_m ?? 0) < TARGET_LATERAL_M && speedOf(agent) > TARGET_MIN_SPEED_MPS)
          .map(target => ({ target, follower: behind(target) })).filter(item => item.follower && item.target.s_m - item.follower.s_m < FOLLOWER_MAX_GAP_M);
        if (!pairs.length) {
          if (time < script.time + NO_PAIR_WAIT_S) return null;
        } else {
          // The sandbox makes its one chosen follower tailgate until the pair is close enough. The core cannot change one driver, so every
          // pair on the lane is checked each tick instead and the first (nearest to near_s) that is already close enough goes; the
          // sandbox's own wait of 25 s from the first pair ends it with the nearest pair of a non-motorcycle follower.
          state.since ??= time;
          const fits = ({ target, follower: behindCar }) => {
            const gap = target.s_m - behindCar.s_m - (target.length_m + behindCar.length_m) / 2;
            const brake = Math.min(decel, BRAKING_MPS2[target.type] ?? decel);
            const reach = speedOf(behindCar) * script.distract_follower + speedOf(behindCar) ** 2 / (2 * (BRAKING_MPS2[behindCar.type] ?? 4));
            return gap + speedOf(target) ** 2 / (2 * brake) < reach - SLACK_M && accelerationOf(behindCar) > -0.5;
          };
          const pick = pairs.find(fits) ?? (time >= state.since + PAIR_WAIT_S ? pairs.find(item => item.follower.type !== "motorcycle") ?? pairs[0] : null);
          if (!pick) return null;
          lead = pick.target;
          follower = pick.follower;
        }
      }
      if (!lead) { state.phase = "done"; return null; }
      state.phase = "braking";
      state.lead = lead.id;
      state.holdUntil = null;
      if (follower) {
        state.follower = follower.id;
        state.distractUntil = time + script.distract_follower;
        state.frozen = Math.max(0, accelerationOf(follower)); // eyes off the road, foot still on the gas
      }
    }
    const rows = [];
    const lead = agents.find(agent => agent.id === state.lead);
    if (state.phase === "braking") {
      if (!lead || lead.physics_state) state.phase = "done";
      else if (speedOf(lead) > STOPPED_MPS && state.holdUntil === null) rows.push({ agent_id: lead.id, acceleration_mps2: -(script.decel ?? 7) });
      else {
        state.holdUntil ??= time + (script.hold ?? 4);
        if (time >= state.holdUntil) state.phase = "done";
        else rows.push({ agent_id: lead.id, acceleration_mps2: 0 });
      }
    }
    if (state.follower && time < state.distractUntil - 1e-9) {
      const follower = agents.find(agent => agent.id === state.follower);
      if (follower && !follower.physics_state) rows.push({ agent_id: follower.id, acceleration_mps2: state.frozen });
    }
    if (state.phase === "done" && !(state.follower && time < state.distractUntil - 1e-9)) return null;
    return rows.length ? rows : null;
  }

  // Acceleration of an agent from its speed in the previous frame; unknown (first sight) counts as steady.
  let dt = STEP_S;
  const accelerationOf = agent => (speeds.has(agent.id) ? (speedOf(agent) - speeds.get(agent.id)) / dt : 0);

  return {
    next(frame) {
      const agents = frame?.observation?.agents ?? [];
      const time = (frame?.observation?.tick ?? 0) * STEP_S;
      const rows = [];
      for (const state of states) {
        const result = step(state, frame, agents, time);
        if (result) rows.push(...result);
      }
      speeds = new Map(agents.map(agent => [agent.id, speedOf(agent)]));
      return rows.length ? { accelerations: rows } : null;
    },
  };
}
