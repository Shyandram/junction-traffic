import { createHash } from "node:crypto";

import { createEngineStream, engineUniform } from "../library/behaviour/index.js";
import { requireLegacyFlag } from "../physics/behaviour-legacy.js";
import { requireValid } from "./road-map.mjs";

/** The engine purpose of each trait salt in use (G27 1b D11): "off" draws only these. */
const SALT_PURPOSES = new Map([["queue_start", "engine.corridor.queue_start_quantile"], ["signal_stop_setback", "engine.corridor.signal_stop_setback"]]);
/**
 * One engine stream per seed (streams are frozen and immutable, so sharing them changes no draw). A Map key treats -0 as 0,
 * so -0 always goes to createEngineStream, which rejects it, whatever seeds ran before (review N2).
 */
const STREAMS = new Map();
const streamFor = seed => {
  if (Object.is(seed, -0)) return createEngineStream({ engine: "corridor", seed });
  if (!STREAMS.has(seed)) STREAMS.set(seed, createEngineStream({ engine: "corridor", seed }));
  return STREAMS.get(seed);
};

/**
 * A stable per-vehicle trait, never dependent on the order in which agents are advanced (plan Global Constraints:
 * determinism).
 * - "pre-g27" (legacy true): u in [0, 1), the first four bytes (little-endian) of SHA-256 over JSON.stringify([seed,
 *   agentId, salt]), divided by 2^32. It is the driver-trait draw of corridor-queue-start.mjs:36 plus a salt.
 * - "off": u in (0, 1), engineUniform of the salt's engine.corridor.* purpose (SALT_PURPOSES) with event key []; any other
 *   salt throws.
 * `legacy` is required (true for "pre-g27"); the caller resolved it from the scenario (Ruling P1b-T2e).
 */
export function traitFraction(seed, agentId, salt, { legacy } = {}) {
  requireLegacyFlag(legacy);
  requireValid(Number.isSafeInteger(seed) && typeof agentId === "string" && agentId.length > 0 && typeof salt === "string" && salt.length > 0,
    "A trait draw needs an integer seed, an agent id and a salt");
  if (legacy) return createHash("sha256").update(JSON.stringify([seed, agentId, salt])).digest().readUInt32LE() / 2 ** 32;
  const purpose = SALT_PURPOSES.get(salt);
  requireValid(purpose !== undefined, `A trait draw has no engine purpose for salt ${salt}`);
  return engineUniform(streamFor(seed), purpose, agentId, []);
}
