// v0.9 T2 (batch 3): test vectors for native/core/world/engine_streams.cpp, produced by the JavaScript reference (library/behaviour/engine-streams.js).
// The C++ draw must equal every `u` exactly (tolerance 0). The traits are the reaction traits of reaction.cpp (DrawKeys::Engine) recomputed here from the JS
// draws; they are compared to 1e-12 (libm differences in exp/log/cos), the draws underneath are exact.
//
//   node research/v09/engine-stream-vectors.mjs [--write]     prints the vectors as JSON, or writes research/v09/engine-stream-vectors.json
import { writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createEngineStream, engineUniform } from "../../library/behaviour/engine-streams.js";

// Test fixture inputs, not model values: positive, negative and large seeds (R32), subjects with JSON escapes and non-ASCII text, subjects whose canonical text
// crosses the 64-byte SHA-256 block boundaries, and string and integer event-key elements.
export const SEEDS = Object.freeze([0, 1, 7, 4294967295, 2 ** 53 - 1, -1, -(2 ** 53 - 1)]);
export const SUBJECTS = Object.freeze(["car-0", "moto-7", "名前-1", 'a"b\\c', "tab\tnl\nx", "bus-with-a-very-long-identifier-0123456789-0123456789-0123456789-0123456789"]);

export const CORE_PURPOSES = Object.freeze([
  ["engine.corridor.reaction_time", [[0], [1]]],
  ["engine.corridor.reaction_brake_jerk", [[]]],
  ["engine.corridor.reaction_intrusion_horizon", [[]]],
  ["engine.corridor.reaction_intrusion_speed", [[]]],
  ["engine.corridor.reaction_sidestep_probability", [[]]],
  ["engine.corridor.interaction_distraction", [["actor-1"], ["名前-2"]]],
  ["engine.corridor.interaction_edge_noise", [["actor-1"]]],
  ["engine.corridor.interaction_speed_noise", [["actor-1"]]],
  ["engine.corridor.interaction_sidestep", [["leader-9"]]],
  ["engine.corridor.no_crossing_line", [["zone-1"], ["car-solid"]]],
  ["engine.corridor.stop_compliance", [[]]],
]);

// ReactionParams defaults (native/core/world/reaction.h:12-21).
const PARAMS = Object.freeze({ median: 0.4, logSigma: 0.25, jerk: [8, 2], horizon: [0.5, 0.1], speed: [0.2, 0.05], sidestep: [0.15, 0.1] });

export function reactionTraits(seed, id) {
  const stream = createEngineStream({ engine: "corridor", seed });
  const u = (purpose, key = []) => engineUniform(stream, `engine.corridor.${purpose}`, id, key);
  const normal = Math.sqrt(-2 * Math.log1p(-u("reaction_time", [0]))) * Math.cos(2 * Math.PI * u("reaction_time", [1]));
  const uniform = (purpose, [center, half]) => center + half * (2 * u(purpose) - 1);
  return { reactionTimeS: PARAMS.median * Math.exp(PARAMS.logSigma * normal), brakeJerkMps3: uniform("reaction_brake_jerk", PARAMS.jerk),
    predictionHorizonS: uniform("reaction_intrusion_horizon", PARAMS.horizon), intrusionSpeedThresholdMps: uniform("reaction_intrusion_speed", PARAMS.speed),
    sidestepProbability: uniform("reaction_sidestep_probability", PARAMS.sidestep) };
}

export function engineStreamVectors() {
  const draws = [];
  for (const seed of SEEDS) {
    const stream = createEngineStream({ engine: "corridor", seed });
    for (const subject of SUBJECTS) {
      for (const [purpose, keys] of CORE_PURPOSES) for (const key of keys) draws.push([seed, purpose, subject, key, engineUniform(stream, purpose, subject, key)]);
    }
  }
  const traits = [];
  for (const seed of SEEDS) for (const id of SUBJECTS) traits.push([seed, id, reactionTraits(seed, id)]);
  return { version: "g27-engine-streams-v1", draws, traits };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const text = `${JSON.stringify(engineStreamVectors())}\n`;
  if (process.argv.includes("--write")) writeFileSync(fileURLToPath(new URL("engine-stream-vectors.json", import.meta.url)), text);
  else process.stdout.write(text);
}
