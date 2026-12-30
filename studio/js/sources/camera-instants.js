// The instants a driving program's cameras see: every core frame, and the one halfway since the last, so that a core that steps
// 0.1 s gives 20 pictures a second. A picture shows nothing that comes after it: between two frames only places and postures are
// blended; lamps, signals and who is there are the earlier frame's.
import { nearestStation, poseAlong } from "../render/geometry.js";
import { adaptCoreFrame } from "./core-frame-adapter.js";
import { interpolateObservation } from "./common.js";
import { replaySignals } from "./replay-signals.js";
import { signalVehicles } from "./vehicle-lights.js";

// Just under a half, for which interpolateObservation takes everything that is not a place or a posture from the earlier frame.
const HALFWAY = 0.5 - 1e-9;
const JUMP_M = 10;   // [assumption] nobody goes this far in half a step: placed anew, not driven there

export class CameraInstants {
  constructor(scene) {
    this.scene = scene;
    this.stepS = (scene.manifest?.step_ns ?? 1e8) / 1e9;
    this.lanes = new Map((scene.map?.lanes ?? []).map(lane => [lane.id, lane.centerline_m]));
    this.last = null;           // the last frame's observation
    this.shown = null;          // and as it was drawn
    this.pitches = new Map();   // id -> the last known pitch of those the core gives none
  }

  // The instants a new core frame completes, oldest first: the frame alone at the start, else halfway and the frame.
  add(frame) {
    const { signals_delta: delta, ...rest } = frame.observation;
    void delta;
    const signals = replaySignals(frame.observation, this.last?.signals) ?? {};
    const next = { ...rest, signals, agents: adaptCoreFrame(frame.observation, { scene: this.scene, events: frame.events,
      riders: frame.riders ?? frame.observation.riders, ragdolls: frame.ragdolls ?? frame.observation.ragdolls }) };
    const { last, shown } = this;
    const now = this.levelled(interpolateObservation(last, next, 1, this.stepS), next);
    const half = last && this.halfway(last, next, shown, now);
    this.last = next;
    this.shown = now;
    signalVehicles(now, this.scene.map);
    return half ? [half, now] : [now];
  }

  halfway(last, next, shown, now) {
    const before = new Map(shown.agents.map(agent => [agent.id, agent])), after = new Map(now.agents.map(agent => [agent.id, agent]));
    const blend = interpolateObservation(last, next, HALFWAY, this.stepS);
    const agents = [];
    for (const agent of blend.agents) {
      const prior = before.get(agent.id);
      before.delete(agent.id);
      if (!prior) continue;   // comes only with the next frame
      const moved = Math.hypot(agent.position_m[0] - prior.position_m[0], agent.position_m[1] - prior.position_m[1]);
      if (moved > JUMP_M) { agents.push(this.onward(prior)); continue; }
      const { brake, indicator, beacon } = prior;
      agents.push({ ...agent, brake, indicator, beacon, ...(!agent.bike_body && { pitch_rad: (prior.pitch_rad + after.get(agent.id).pitch_rad) / 2 }) });
    }
    for (const gone of before.values()) agents.push(this.onward(gone));
    return { ...blend, agents, time_ns: Math.round((last.time_ns + next.time_ns) / 2) };
  }

  // One that is not in the next frame drives on for the half step.
  onward(agent) {
    const [vx = 0, vy = 0, vz = 0] = agent.velocity_mps ?? [], [x, y, z] = agent.position_m, t = this.stepS / 2;
    return { ...agent, position_m: [x + vx * t, y + vy * t, z + vz * t] };
  }

  // A vehicle the core gives no pitch has that of its climb since the last frame (common.js). Standing it has none: it keeps the last
  // one, or takes the slope of its lane, else a camera on it would tip level at every stop on a hill.
  levelled(observation, { agents: raw }) {
    const given = new Set(raw.filter(agent => Number.isFinite(agent.pitch_rad)).map(agent => agent.id));
    const pitches = new Map();
    for (const agent of observation.agents) {
      if (!given.has(agent.id)) {
        agent.pitch_rad ??= this.pitches.get(agent.id) ?? this.slope(agent);
        pitches.set(agent.id, agent.pitch_rad);
      }
    }
    this.pitches = pitches;
    return observation;
  }

  slope(agent) {
    const line = this.lanes.get(agent.lane_id);
    if (!(line?.length >= 2)) return 0;
    const { s } = nearestStation(line, agent.position_m);
    const [a, b] = [poseAlong(line, s - 1).position, poseAlong(line, s + 1).position];
    const run = (b[0] - a[0]) * Math.cos(agent.yaw_rad) + (b[1] - a[1]) * Math.sin(agent.yaw_rad);
    return Math.abs(run) < 0.1 ? 0 : Math.atan2((b[2] - a[2]) * Math.sign(run), Math.abs(run));
  }
}
