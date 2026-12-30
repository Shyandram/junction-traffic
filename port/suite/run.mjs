// Runs a built v0 scenario to its full duration with the scheduled boundary input and a traffic policy (empty by default),
// and records how the ego's trip ended. A non-exit is an outcome, not an error: `reason` says where the ego was and why.
// The ego tracking lives in createEgoTracker (port/ego-tracker.mjs) so that port/episode.mjs reports the same outcome and reason.
import { CorridorWorld } from "../../research/corridor-world.mjs";
import { createEgoTracker } from "../ego-tracker.mjs";

export { createEgoTracker } from "../ego-tracker.mjs";

export function runBuild(built, { policy = () => [], onFrame = () => {} } = {}) {
  const world = new CorridorWorld();
  world.reset(structuredClone(built.scenario));
  const tracker = createEgoTracker(built);
  for (let tick = 1; tick <= built.limits.durationTicks; tick++) {
    const { frame } = world.stepWithTrafficPolicy(built.schedule.get(tick) ?? { target_tick: tick }, policy);
    tracker.observe(frame, tick);
    onFrame(frame, tick);
  }
  return tracker.summary(built.limits.durationTicks);
}
