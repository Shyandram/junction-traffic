// The generic result of a generated corridor scene with no measurement of its own (research/site-scenario-cli.mjs,
// research/generate-scenario-cli.mjs): run the scenario, with its boundary actions when it has them, exactly as
// research/corridor-cli.mjs streams it, and measure it with streamCollector. A script with a per-run measure() uses
// that instead.
import { CorridorWorld } from "./corridor-world.mjs";
import { streamCollector } from "./result-json.mjs";

export function corridorRunReport({ scenario, actions = null }) {
  const world = new CorridorWorld();
  const collector = streamCollector();
  const observation = world.reset(scenario);
  collector.onFrame({ type: "frame", observation, events: [] });
  let done = world.done === true;
  for (let index = 0; !done; index++) {
    if (actions && index >= actions.length) break;
    const result = world.step(actions ? actions[index] : undefined);
    collector.onFrame(result);
    done = result.done;
  }
  return collector.report();
}
