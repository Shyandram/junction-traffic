// v0.5 Task 7, gate L2: the per-step checks of research/v04/interchange-gates.mjs (A5) computed one frame at a time, so a long run keeps no frames:
// a non-finite position or speed, and a car that moves more than TELEPORT_M between two frames (a car that is new in a frame, or gone, has no step).
export const TELEPORT_M = 5; // rules register K-39, K-60 (research/v04/interchange-gates.mjs:8)

const finite = value => typeof value === "number" && Number.isFinite(value);

export class StepWatch {
  #previous = new Map(); #maxStep = 0; #teleports = 0; #nonfinite = 0;

  // `agents` are the agent rows of one frame (position_m, velocity_mps).
  push(agents) {
    const next = new Map();
    for (const agent of agents) {
      const p = agent.position_m, v = agent.velocity_mps;
      if (!Array.isArray(p) || !p.every(finite) || !Array.isArray(v) || !v.every(finite)) { this.#nonfinite += 1; continue; }
      const before = this.#previous.get(agent.id);
      if (before) {
        const step = Math.hypot(p[0] - before[0], p[1] - before[1], (p[2] ?? 0) - (before[2] ?? 0));
        if (step > this.#maxStep) this.#maxStep = step;
        if (step > TELEPORT_M) this.#teleports += 1;
      }
      next.set(agent.id, p);
    }
    this.#previous = next;
  }

  result() { return { max_step_m: this.#maxStep, teleports: this.#teleports, nonfinite: this.#nonfinite, limit_m: TELEPORT_M }; }
}
