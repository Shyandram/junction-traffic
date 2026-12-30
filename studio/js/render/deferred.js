// Work spread over frames: a generator that yields between small pieces is run for a few milliseconds each frame.

// Runs a generator to its end at once and returns its value.
// Yielded by a step that hands the graphics card work: nothing more goes to it in the same frame, unless frames are slow (frameBudget).
export const NEXT_FRAME = Symbol("next frame");

// What a frame may spend on such work, ms: a set share while frames are quick; where the drawing itself is slow, as long again as it
// takes, or the work would last as many slow frames as there are pieces. `frameMs` holds the share too, so half of it is the drawing's time.
export const JOB_BUDGET_MS = 16;
const SLOW_BUDGET_MS = 250; // ASSUMED: the page still answers
export const frameBudget = frameMs => Math.min(SLOW_BUDGET_MS, Math.max(JOB_BUDGET_MS, (frameMs || 0) / 2));

export function drain(steps) {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

export class Job {
  constructor(steps, done, now = () => performance.now()) {
    this.steps = steps;
    this.done = done; // called once with the generator's value
    this.now = now;
    this.frames = 0;
    this.longestMs = 0; // the longest single frame's share so far
  }

  // Works until `budget` milliseconds have passed (at least one piece). -> true once finished.
  step(budget) {
    const start = this.now();
    let step;
    do step = this.steps.next(); while (!step.done && this.now() - start < budget && !(step.value === NEXT_FRAME && budget <= JOB_BUDGET_MS));
    if (step.done) this.done(step.value);
    this.frames++;
    this.longestMs = Math.max(this.longestMs, this.now() - start);
    return step.done;
  }
}
