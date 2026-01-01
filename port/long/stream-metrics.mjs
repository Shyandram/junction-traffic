// v0.5 Task 6: the v1 metric panel (port/metrics/v1.mjs computeV1Metrics) computed one frame at a time, so a 500 km run keeps no frames. It uses the
// same definitions and the same exported helpers (classifyCollision, leadOf) and must give the same values as the batch version on the same frames
// (port/long/long.test.mjs). State: the previous frame, the open contact runs, the best headway and TTC so far and two brake-run counters.
import { HARD_BRAKE_MPS2, EMERGENCY_BRAKE_MPS2, METRIC_DEFINITIONS, MIN_CLOSING_MPS, MIN_EGO_SPEED_MPS, classifyCollision, leadOf } from "../metrics/v1.mjs";

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const tickOf = frame => frame.observation.tick;

export class StreamMetrics {
  #egoId; #dt = null; #dtGiven; #first = null; #previous = null; #open = new Map(); #incidents = [];
  #tolerated = 0; #thw = null; #ttc = null; #last = null;
  #runs = [{ threshold: HARD_BRAKE_MPS2, count: 0, inRun: false, previousTick: null }, { threshold: EMERGENCY_BRAKE_MPS2, count: 0, inRun: false, previousTick: null }];
  #samples = 0; #frames = 0;

  // `dt_s` is the step; without it the step is read from the first frames as computeV1Metrics reads it.
  constructor({ egoId = "ego", dt_s = null } = {}) {
    this.#egoId = egoId;
    this.#dtGiven = dt_s;
    this.#dt = dt_s;
  }

  get frames() { return this.#frames; }

  push(frame) {
    const egoId = this.#egoId, tick = tickOf(frame);
    this.#frames += 1;
    if (this.#first === null) {
      this.#first = frame;
      if (this.#dt === null && tick > 0) this.#dt = frame.observation.time_ns / tick / 1e9;
    } else if (this.#dt === null && this.#frames === 2) {
      this.#dt = (frame.observation.time_ns - this.#first.observation.time_ns) / (tick - tickOf(this.#first)) / 1e9;
    }
    // Collisions: one incident per maximal run of consecutive-tick contacts of the same ego/other pair, classified at its first tick.
    const seen = new Set();
    for (const event of frame.events ?? []) {
      if (event.type === "tolerated_touch" && event.agent_ids?.includes(egoId)) this.#tolerated += 1;
      if (event.type !== "contact" || !Array.isArray(event.agent_ids) || !event.agent_ids.includes(egoId)) continue;
      const otherId = event.agent_ids.find(id => id !== egoId);
      if (otherId === undefined || seen.has(otherId)) continue;
      seen.add(otherId);
      const run = this.#open.get(otherId);
      if (run && run.last_tick === tick - 1) { run.last_tick = tick; run.ticks += 1; continue; }
      const source = this.#previous ?? frame;
      const ego = source.observation.agents.find(agent => agent.id === egoId) ?? frame.observation.agents.find(agent => agent.id === egoId);
      const other = source.observation.agents.find(agent => agent.id === otherId) ?? frame.observation.agents.find(agent => agent.id === otherId);
      const kind = ego && other ? classifyCollision(ego, other, event.position_m) : { type: "UNCLASSIFIED", zone: null, at_fault: false };
      const incident = { other_id: otherId, first_tick: tick, last_tick: tick, ticks: 1, ...kind, severity: event.severity ?? null };
      this.#open.set(otherId, incident);
      this.#incidents.push(incident);
    }
    const ego = frame.observation.agents.find(agent => agent.id === egoId);
    if (ego && !ego.physics_state) {
      const lead = leadOf(ego, frame.observation.agents);
      if (lead) {
        if (lead.ego_speed_mps >= MIN_EGO_SPEED_MPS) {
          const value = lead.gap_m / lead.ego_speed_mps;
          if (this.#thw === null || value < this.#thw.value) this.#thw = { value, tick, lead_id: lead.id };
        }
        if (lead.closing_mps >= MIN_CLOSING_MPS) {
          const value = lead.gap_m / lead.closing_mps;
          if (this.#ttc === null || value < this.#ttc.value) this.#ttc = { value, tick, lead_id: lead.id };
        }
      }
      const along = Math.cos(ego.yaw_rad) * ego.velocity_mps[0] + Math.sin(ego.yaw_rad) * ego.velocity_mps[1];
      if (this.#last && tick === this.#last.tick + 1 && this.#dt !== null && this.#dt > 0) {
        const a = (along - this.#last.along) / this.#dt;
        this.#samples += 1;
        for (const run of this.#runs) {
          const hit = a <= run.threshold;
          if (hit && !(run.inRun && run.previousTick === tick - 1)) run.count += 1;
          run.inRun = hit;
          run.previousTick = tick;
        }
      }
      this.#last = { tick, along };
    } else this.#last = null;
    this.#previous = frame;
  }

  // The nine metrics of METRIC_DEFINITIONS in order (same shape as computeV1Metrics), plus the distance and time numbers.
  result({ endReason = null, progressM = null, routeLengthM = null, travelTimeS = null } = {}) {
    const values = new Map(), details = new Map();
    const incidents = [...this.#incidents].sort((a, b) => a.first_tick - b.first_tick || byCodeUnit(a.other_id, b.other_id));
    values.set("collisions", incidents.length);
    values.set("at_fault_collisions", incidents.filter(incident => incident.at_fault).length);
    details.set("collisions", { incidents });
    values.set("tolerated_touches", this.#tolerated);
    values.set("min_thw_s", this.#thw?.value ?? null);
    values.set("min_ttc_s", this.#ttc?.value ?? null);
    if (this.#thw) details.set("min_thw_s", { tick: this.#thw.tick, lead_id: this.#thw.lead_id });
    if (this.#ttc) details.set("min_ttc_s", { tick: this.#ttc.tick, lead_id: this.#ttc.lead_id });
    if (this.#dt !== null && this.#dt > 0) {
      values.set("hard_brake_count", this.#runs[0].count);
      values.set("emergency_brake_count", this.#runs[1].count);
      details.set("hard_brake_count", { threshold_mps2: HARD_BRAKE_MPS2, samples: this.#samples });
      details.set("emergency_brake_count", { threshold_mps2: EMERGENCY_BRAKE_MPS2 });
    }
    const completed = endReason === null ? null : endReason === "goal_reached" ? 1 : 0;
    values.set("completed", completed);
    if (completed === 1) values.set("completion_ratio", 1);
    else if (Number.isFinite(progressM) && Number.isFinite(routeLengthM) && routeLengthM > 0) {
      values.set("completion_ratio", Math.min(1, Math.max(0, progressM / routeLengthM)));
    }
    if (endReason !== null) details.set("completed", { end_reason: endReason });
    const panel = METRIC_DEFINITIONS.map(({ name, unit, calibration }) => ({ name, value: values.get(name) ?? null, unit, calibration,
      ...(details.has(name) && { detail: details.get(name) }) }));
    const travel = Number.isFinite(travelTimeS) ? travelTimeS : null;
    return { panel, progress_m: Number.isFinite(progressM) ? progressM : null, travel_time_s: travel,
      mean_speed_mps: travel !== null && travel > 0 && Number.isFinite(progressM) ? progressM / travel : null };
  }
}
