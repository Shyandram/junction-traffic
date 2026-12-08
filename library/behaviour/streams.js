// Counter-hash random streams (D11, D19): u = H(modelVersion, seed, purpose, vehicleId, eventKey), H = SHA-256.
// A draw depends only on its own five fields, never on call order or on any other draw.
import { PURPOSES, isRegistry } from "./purposes.js";
import { sha256, utf8Bytes } from "./sha256.js";

export const EVENT_KINDS = Object.freeze(["yellow_onset", "red_wait", "gap_evaluated"]);

const isCount = value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
const isName = value => typeof value === "string" && value !== "";

function checkFields(modelVersion, seed, purpose, vehicleId, eventKey) {
  if (!isName(modelVersion)) throw new Error("modelVersion must be a non-empty string");
  if (!isCount(seed)) throw new Error("seed must be a safe integer >= 0 and not -0");
  if (typeof purpose !== "string") throw new Error("purpose must be a string");
  if (!isName(vehicleId)) throw new Error("vehicleId must be a non-empty string");
  if (!Array.isArray(eventKey)) throw new Error("eventKey must be an array");
  eventKey.forEach((element, index) => {
    if (!(isName(element) || isCount(element))) throw new Error(`eventKey[${index}] must be a non-empty string or a safe integer >= 0 and not -0`);
  });
}

// The exact text that is hashed: canonical JSON of the five fields, so no two distinct inputs share a text.
export function hashInputText(modelVersion, seed, purpose, vehicleId, eventKey) {
  checkFields(modelVersion, seed, purpose, vehicleId, eventKey);
  return JSON.stringify([modelVersion, seed, purpose, vehicleId, eventKey]);
}

// n = the top 52 bits of the digest; u = (n + 0.5) / 2^52 lies strictly inside (0, 1), exactly, and is symmetric about 0.5.
// (A 53-bit version rounds to exactly 1 at the top: (2^53 - 1 + 0.5) / 2^53 === 1.)
export function uniformFromDigest(digest) {
  if (!(digest instanceof Uint8Array) || digest.length !== 32) throw new Error("digest must be a 32-byte Uint8Array");
  const hi = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0;
  const lo = ((digest[4] << 24) | (digest[5] << 16) | (digest[6] << 8) | digest[7]) >>> 0;
  const n = hi * 1048576 + (lo >>> 12); // 1048576 = 2^20
  return (n + 0.5) / 4503599627370496; // 4503599627370496 = 2^52
}

const STATE = new WeakMap();

export function createStream({ modelVersion, seed, purposes = PURPOSES, zeroVariance = false } = {}) {
  if (!isName(modelVersion)) throw new Error("modelVersion must be a non-empty string");
  if (!isCount(seed)) throw new Error("seed must be a safe integer >= 0 and not -0");
  if (!isRegistry(purposes)) throw new Error("purposes must be a purpose registry");
  if (typeof zeroVariance !== "boolean") throw new Error("zeroVariance must be a boolean");
  const stream = Object.freeze({});
  STATE.set(stream, Object.freeze({ modelVersion, seed, purposes, zeroVariance }));
  return stream;
}

// Exported from this module only, never from index.js: callers outside the library get values through the families.
export function streamUniform(stream, purpose, vehicleId, eventKey) {
  const state = STATE.get(stream);
  if (state === undefined) throw new Error("stream was not made by createStream");
  const text = hashInputText(state.modelVersion, state.seed, purpose, vehicleId, eventKey);
  if (!state.purposes.has(purpose)) throw new Error(`unregistered purpose "${purpose}"`);
  if (purpose.startsWith("event.")) {
    if (eventKey.length === 0 || !EVENT_KINDS.includes(eventKey[0])) {
      throw new Error(`event key must start with one of ${EVENT_KINDS.join(", ")}`);
    }
  } else if (purpose.startsWith("latent.") || purpose.startsWith("trait.")) {
    if (eventKey.length !== 0) throw new Error(`purpose "${purpose}" is per vehicle: eventKey must be []`);
  } else {
    throw new Error(`purpose "${purpose}" must start with latent., trait. or event.`);
  }
  if (state.zeroVariance) return 0.5;
  return uniformFromDigest(sha256(utf8Bytes(text)));
}
