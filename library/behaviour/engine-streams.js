// Engine-owned random draws (D11; phase 1b plan Rulings R2, R3, R32). The engines' own draws (demand, routes, class picks,
// pedestrians, the existing per-step and Bernoulli forms) need raw uniforms, which the behaviour streams never hand out. They
// get their own registry of engine.<engine>.<name> purposes with free event keys, over the same counter hash:
// u = uniformFromDigest(SHA-256(canonical JSON of [ENGINE_STREAM_VERSION, seed, purpose, subjectId, eventKey])).
// A draw depends only on those five fields, never on call order or on any other draw. One purpose,
// engine.sandbox.perception_noise, is defined per (subject, tick) with a SplitMix64 mix of the observed uid (D11 amendment
// 2026-11-28; TICK_MIX below): still a function of those five fields alone.
import { buildPurposeRegistry } from "./purposes.js";
import { SHA256_INITIAL, sha256, sha256Compress, utf8Bytes } from "./sha256.js";
import { hashInputText, uniformFromDigest } from "./streams.js";

export const ENGINE_STREAM_VERSION = "g27-engine-streams-v1";

const ENGINES = Object.freeze(["sandbox", "corridor"]);

// [engine, name, use, existing.* records served]. Infrastructure draws (demand, routes, class, pedestrians, direct scripts)
// and the draws no v0 record describes (variant, reroute, rider outcome) serve no record.
const ROWS = [
  ["sandbox", "demand_headway", "arrival headway of the demand", []],
  ["sandbox", "route", "route choice at spawn", []],
  ["sandbox", "class", "vehicle class pick from the type mix", []],
  ["sandbox", "profile", "driver profile draws", ["existing.sandbox.driver_spread", "existing.sandbox.spacing_scale",
    "existing.sandbox.aggressive", "existing.sandbox.reaction", "existing.sandbox.red_runner"]],
  ["sandbox", "lane_preference", "lateral lane preference", ["existing.sandbox.lane_preference"]],
  ["sandbox", "variant", "catalogue variant pick in variant mode", []],
  ["sandbox", "length_variant", "catalogue variant whose length a class-mode vehicle takes (D59)", ["existing.sandbox.length_jitter"]],
  ["sandbox", "distraction_interval", "time to the next distraction", ["existing.sandbox.distraction"]],
  ["sandbox", "distraction_duration", "duration of a distraction", ["existing.sandbox.distraction"]],
  ["sandbox", "pedestrian_initial", "initial pedestrian demand", []],
  ["sandbox", "pedestrian_interval", "pedestrian arrival interval", []],
  ["sandbox", "pedestrian_direction", "pedestrian walking direction", []],
  ["sandbox", "pedestrian_offset", "pedestrian lateral offset", []],
  ["sandbox", "pedestrian_speed", "pedestrian walking speed", []],
  ["sandbox", "perception_noise", "per-step perception noise (S-44, R4); one hash per (vehicle, tick), a splitmix64 mix per observed object (D11 amendment 2026-11-28)",
    ["existing.sandbox.perception_noise"]],
  ["sandbox", "reroute", "reroute choice", []],
  ["sandbox", "rider_outcome", "rider crash outcome (R5)", []],
  ["sandbox", "direct", "direct draws of scenario scripts", []],
  ["corridor", "driver_profile", "driver_profiles trait within its range", ["existing.corridor.driver_profiles"]],
  ["corridor", "queue_start_uniform", "signal_head / signal_queue start delay", ["existing.corridor.queue_start_uniform"]],
  ["corridor", "queue_start_quantile", "lognormal-position-v1 start delay quantile", ["existing.corridor.queue_start_quantile"]],
  ["corridor", "red_entry_willing", "red entry willingness Bernoulli", ["existing.corridor.red_entry"]],
  ["corridor", "red_entry_attempt", "red entry attempt clock per red window", ["existing.corridor.red_entry"]],
  ["corridor", "stop_compliance", "STOP rolling willingness Bernoulli", ["existing.corridor.stop_compliance"]],
  ["corridor", "no_crossing_line", "prohibited marking crossing willingness per zone", ["existing.corridor.no_crossing_line"]],
  ["corridor", "signal_stop_setback", "signal stop setback quantile", ["existing.corridor.stop_setback"]],
  // v0.9 T2 (batch 3): the C++ core's reaction-trait and interaction draws move from their own key formats to this registry
  // (native/core/world/engine_streams.cpp). Subject: the vehicle id. They serve no v0 record (the core draws them; no JS engine does).
  ["corridor", "reaction_time", "reaction time of a driver: two uniforms (event keys [0], [1]) for the lognormal Box-Muller draw", []],
  ["corridor", "reaction_brake_jerk", "brake jerk trait of a driver", []],
  ["corridor", "reaction_intrusion_horizon", "intrusion prediction horizon trait of a driver", []],
  ["corridor", "reaction_intrusion_speed", "intrusion speed threshold trait of a driver", []],
  ["corridor", "reaction_sidestep_probability", "in-lane sidestep probability trait of a driver", []],
  ["corridor", "interaction_distraction", "distraction of an observer towards one actor (event key [actor id])", []],
  ["corridor", "interaction_edge_noise", "intrusion-edge perception noise of a distracted observer (event key [actor id])", []],
  ["corridor", "interaction_speed_noise", "intrusion-speed perception noise of a distracted observer (event key [actor id])", []],
  ["corridor", "interaction_sidestep", "in-lane sidestep draw of a follower against one leader (event key [leader id])", []],
  // v0.9 T12 (D24): the per-driver critical time to the stop line at a yellow onset (native/core/world/behaviour/yellow_decision.cpp). Subject: the vehicle id.
  ["corridor", "yellow_critical_time", "critical time to the stop line of a driver at a yellow onset (probit of one uniform, event key [])", []],
];

export const ENGINE_PURPOSES = buildPurposeRegistry(ROWS.map(([engine, name, use]) => ({ purpose: `engine.${engine}.${name}`, use, decision: "D11" })));

export const ENGINE_PURPOSE_RECORDS = Object.freeze(Object.fromEntries(ROWS.map(([engine, name, , records]) =>
  [`engine.${engine}.${name}`, Object.freeze([...records])])));

const isSeed = value => typeof value === "number" && Number.isSafeInteger(value) && !Object.is(value, -0);
const isName = value => typeof value === "string" && value !== "";
const isCount = value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);

const STATE = new WeakMap();

/** A frozen opaque stream. `seed` is any safe integer but -0: research seeds may be negative (R32). */
export function createEngineStream({ engine, seed } = {}) {
  if (!ENGINES.includes(engine)) throw new Error(`engine must be one of ${ENGINES.join(", ")}`);
  if (!isSeed(seed)) throw new Error("seed must be a safe integer and not -0");
  const stream = Object.freeze({});
  STATE.set(stream, Object.freeze({ engine, seed, caches: new Map() })); // caches: purpose -> engineDrawCache (a memo)
  return stream;
}

// hashInputText (1a) accepts only seeds >= 0, and its rejection of negative seeds is pinned (streams.test.mjs). For a seed
// >= 0 the text is hashInputText's; for a negative seed it is the same canonical JSON, with the same field checks.
function canonicalText(seed, purpose, subjectId, eventKey) {
  if (seed >= 0) return hashInputText(ENGINE_STREAM_VERSION, seed, purpose, subjectId, eventKey);
  if (!isName(subjectId)) throw new Error("subjectId must be a non-empty string");
  if (!Array.isArray(eventKey)) throw new Error("eventKey must be an array");
  eventKey.forEach((element, index) => {
    if (!(isName(element) || isCount(element))) throw new Error(`eventKey[${index}] must be a non-empty string or a safe integer >= 0 and not -0`);
  });
  return JSON.stringify([ENGINE_STREAM_VERSION, seed, purpose, subjectId, eventKey]);
}

// Only registered purposes of the stream's own engine are accepted.
function checkedStream(stream, purpose) {
  const state = STATE.get(stream);
  if (state === undefined) throw new Error("stream was not made by createEngineStream");
  if (typeof purpose !== "string" || !ENGINE_PURPOSES.has(purpose) || !purpose.startsWith(`engine.${state.engine}.`)) {
    throw new Error(`purpose "${String(purpose)}" is not a registered engine.${state.engine}. purpose`);
  }
  return state;
}

function checkedState(stream, purpose, subjectId) {
  const state = checkedStream(stream, purpose);
  if (!isName(subjectId)) throw new Error("subjectId must be a non-empty string");
  return state;
}

// The definition: SHA-256 of the whole canonical text. engineDrawCache below computes the same value faster.
function referenceUniform(stream, purpose, subjectId, eventKey) {
  const state = checkedState(stream, purpose, subjectId);
  return uniformFromDigest(sha256(utf8Bytes(canonicalText(state.seed, purpose, subjectId, eventKey))));
}

/** u in (0, 1) for one engine-owned draw: the definition's value, computed through the stream's memo (engineDrawCache). */
// The (stream, purpose) of the previous draw and its memo: engines draw long runs of one purpose (perception noise), so this
// skips the WeakMap and Map lookups. It holds the last stream strongly until another stream draws (memory only).
let lastStream = null, lastPurpose = null, lastCache = null;

export function engineUniform(stream, purpose, subjectId, eventKey = []) {
  if (stream !== lastStream || purpose !== lastPurpose) {
    lastCache = STATE.get(stream)?.caches.get(purpose) ?? engineDrawCache(stream, purpose); // throws before any assignment
    lastStream = stream;
    lastPurpose = purpose;
  }
  return lastCache.uniform(subjectId, eventKey);
}

/** () => u: the k-th call (k = 0, 1, ...) returns engineUniform(stream, purpose, subjectId, [k]). */
export function engineSequence(stream, purpose, subjectId) {
  checkedState(stream, purpose, subjectId); // fails now, not at the first call
  let k = 0;
  return () => engineUniform(stream, purpose, subjectId, [k++]);
}

// Fast path (ruling P1b-T3b): the hash dominated detailed-fidelity runs (perception noise, drawn per observer, tick and
// observed object). The canonical text of a draw is PREFIX + JSON(eventKey) + "]", where PREFIX =
// '["g27-engine-streams-v1",seed,purpose,subjectId,' depends only on (stream, purpose, subject). The cache keeps, per
// subject, the SHA-256 state after PREFIX's whole 64-byte blocks (the midstate) and PREFIX's remaining bytes; a draw with an
// integer event key then writes only the tail into a scratch block and compresses one or two blocks. No JSON, no
// TextEncoder and no registry check on that path. It is a memo, not a new stream: every value equals referenceUniform's, and
// any other input (a string key element, a key too long for the scratch, anything invalid) goes through referenceUniform,
// which returns the same value or throws the same error.
const SCRATCH = new Uint8Array(256); // buffer size, not a model value: a 63-byte prefix tail, a key of up to 200 bytes, padding
const DIGITS = new Uint8Array(16);
const H = new Int32Array(8);
const MAX_SUBJECTS = 4096; // memory bound only: when the memo is full it starts over, which changes no value

// A safe integer >= 0 and not -0: the key elements the fast path writes itself (isCount, without the Number.isSafeInteger call).
const fastCount = value => typeof value === "number" && value >= 0 && value <= 9007199254740991 && Math.floor(value) === value && (value !== 0 || 1 / value > 0);

// D11 amendment (user decision 3, 2026-11-28; census-task-3.md): purposes drawn once per (subject, tick) with a cheap
// per-object mix. Event key [tick, uid]. s = the top 64 bits (digest bytes 0-7, big-endian) of the SHA-256 of the canonical
// text with event key [tick], so one hash serves every object the subject observes in that tick; the draw for object `uid`
// is the uid-th output (counting from 0) of a SplitMix64 generator seeded with s: z = s + (uid + 1) * GAMMA mod 2^64, then
// mix64(z), and u = (top 52 bits of mix64(z) + 0.5) / 2^52 as uniformFromDigest. SplitMix64: G. L. Steele Jr., D. Lea and
// C. H. Flood, "Fast Splittable Pseudorandom Number Generators", OOPSLA 2014; GAMMA and the mix64 shifts and multipliers are
// those of S. Vigna's reference implementation, https://prng.di.unimi.it/splitmix64.c (public domain). Still a pure function
// of (seed, purpose, subject, tick, uid): order-independent, as D11 requires. The arithmetic below is exact 64-bit integer
// arithmetic on 32-bit halves (products split into 16-bit limbs stay below 2^53), so every engine gets the same bits.
const TICK_MIX = new Set(["engine.sandbox.perception_noise"]);
const GAMMA_HI = 0x9e3779b9, GAMMA_LO = 0x7f4a7c15; // splitmix64.c: 0x9e3779b97f4a7c15
const MIX1_HI = 0xbf58476d, MIX1_LO = 0x1ce4e5b9; // splitmix64.c: 0xbf58476d1ce4e5b9
const MIX2_HI = 0x94d049bb, MIX2_LO = 0x133111eb; // splitmix64.c: 0x94d049bb133111eb
const TWO32 = 4294967296;
// The low 32 bits of x * y, for x, y in [0, 2^32).
const mulLo32 = (x, y) => ((x & 0xffff) * y + (((x >>> 16) * y) & 0xffff) * 65536) >>> 0;

// The SplitMix64 output for the 64-bit seed sHi:sLo and k = uid + 1 = kHi:kLo, as u in (0, 1). Exact 64-bit arithmetic on
// 32-bit halves, written out in local variables (no calls but mulLo32, no shared state). Each product (aHi:aLo) * (bHi:bLo)
// mod 2^64: t0 = (aLo & 0xffff) * bLo and t1 = (aLo >>> 16) * bLo are below 2^48, so exact; aLo * bLo = t1 * 2^16 + t0 =
// floor(t1 / 2^16) * 2^32 + low with low = t0 + (t1 mod 2^16) * 2^16 < 2^49; the high word adds the two cross products mod
// 2^32. Divisions by 2^16 and 2^32 are exact in doubles, and `>>> 0` of a non-negative value below 2^32 is its floor;
// `x & 0xffff` of an integer below 2^53 is x mod 2^16 (ToInt32 keeps x mod 2^32).
function splitmixUniform(sHi, sLo, kHi, kLo) {
  // z = s + k * GAMMA mod 2^64
  let t0 = (kLo & 0xffff) * GAMMA_LO;
  let t1 = (kLo >>> 16) * GAMMA_LO;
  let low = t0 + (t1 & 0xffff) * 65536;
  let lo = low >>> 0;
  let hi = ((t1 / 65536) >>> 0) + ((low / TWO32) >>> 0) + mulLo32(kHi, GAMMA_LO) + mulLo32(kLo, GAMMA_HI);
  lo += sLo;
  hi = (hi + sHi + (lo >= TWO32 ? 1 : 0)) >>> 0;
  lo >>>= 0;
  // z ^= z >>> 30; z *= MIX1
  lo = (lo ^ ((lo >>> 30) | (hi << 2))) >>> 0;
  hi = (hi ^ (hi >>> 30)) >>> 0;
  t0 = (lo & 0xffff) * MIX1_LO;
  t1 = (lo >>> 16) * MIX1_LO;
  low = t0 + (t1 & 0xffff) * 65536;
  hi = (((t1 / 65536) >>> 0) + ((low / TWO32) >>> 0) + mulLo32(hi, MIX1_LO) + mulLo32(lo, MIX1_HI)) >>> 0;
  lo = low >>> 0;
  // z ^= z >>> 27; z *= MIX2
  lo = (lo ^ ((lo >>> 27) | (hi << 5))) >>> 0;
  hi = (hi ^ (hi >>> 27)) >>> 0;
  t0 = (lo & 0xffff) * MIX2_LO;
  t1 = (lo >>> 16) * MIX2_LO;
  low = t0 + (t1 & 0xffff) * 65536;
  hi = (((t1 / 65536) >>> 0) + ((low / TWO32) >>> 0) + mulLo32(hi, MIX2_LO) + mulLo32(lo, MIX2_HI)) >>> 0;
  lo = low >>> 0;
  // z ^= z >>> 31; u from the top 52 bits
  lo = (lo ^ ((lo >>> 31) | (hi << 1))) >>> 0;
  hi = (hi ^ (hi >>> 31)) >>> 0;
  return (hi * 1048576 + (lo >>> 12) + 0.5) / 4503599627370496;
}

const TICK_KEY = [0];
const NONE = Object.freeze({}); // no subject yet: equal to no subject id

/**
 * The stream's per-subject memo of one purpose's hash prefix, made on first use; engineUniform draws through it. Not part of
 * the public API (index.js): engines get it through engineUniform. `uniform(subjectId, eventKey)` is the purpose's draw:
 * the SHA-256 definition exactly, or for a per-(subject, tick) purpose the SplitMix64 mix above, keeping the last tick's
 * seed per subject. `reset()` empties the memo; `size` counts cached subjects; `digests` counts the SHA-256s it ran.
 */
export function engineDrawCache(stream, purpose) {
  const state = checkedStream(stream, purpose);
  const existing = state.caches.get(purpose);
  if (existing !== undefined) return existing;
  const seed = state.seed;
  const subjects = new Map();
  let digests = 0;
  const entryFor = subjectId => {
    checkedState(stream, purpose, subjectId);
    const prefix = utf8Bytes(JSON.stringify([ENGINE_STREAM_VERSION, seed, purpose, subjectId]).slice(0, -1) + ",");
    const whole = prefix.length - (prefix.length % 64);
    const midstate = new Int32Array(SHA256_INITIAL);
    for (let offset = 0; offset < whole; offset += 64) sha256Compress(midstate, prefix, offset);
    if (subjects.size >= MAX_SUBJECTS) subjects.clear();
    const entry = { midstate, tail: prefix.slice(whole), whole, tick: NaN, seedHi: 0, seedLo: 0 };
    subjects.set(subjectId, entry);
    return entry;
  };
  // The digest of the subject's text with `eventKey` into H; false when the key is not one the fast path writes.
  const hashInto = (entry, eventKey) => {
    const tail = entry.tail;
    let n = tail.length;
    SCRATCH.set(tail);
    SCRATCH[n++] = 91; // [
    for (let i = 0; i < eventKey.length; i++) {
      let value = eventKey[i];
      if (!fastCount(value) || n > 200) return false;
      if (i > 0) SCRATCH[n++] = 44; // ,
      let count = 0;
      do {
        const quotient = Math.floor(value / 10);
        DIGITS[count++] = 48 + (value - quotient * 10); // the digit first: 48 + value can pass 2^53
        value = quotient;
      } while (value > 0);
      while (count > 0) SCRATCH[n++] = DIGITS[--count];
    }
    SCRATCH[n++] = 93; // ]
    SCRATCH[n++] = 93; // ]
    const length = entry.whole + n; // the message length in bytes
    SCRATCH[n++] = 0x80;
    const end = ((n + 71) >> 6) << 6; // n + 8 rounded up to whole blocks; at most 256 (n <= 200 before the last element, so n <= 220 here)
    while (n < end - 8) SCRATCH[n++] = 0;
    const high = Math.floor(length / 536870912); // bit length = length * 8, split into two 32-bit words
    const low = (length * 8) >>> 0;
    SCRATCH[end - 8] = high >>> 24; SCRATCH[end - 7] = (high >>> 16) & 255; SCRATCH[end - 6] = (high >>> 8) & 255; SCRATCH[end - 5] = high & 255;
    SCRATCH[end - 4] = low >>> 24; SCRATCH[end - 3] = (low >>> 16) & 255; SCRATCH[end - 2] = (low >>> 8) & 255; SCRATCH[end - 1] = low & 255;
    H.set(entry.midstate);
    for (let offset = 0; offset < end; offset += 64) sha256Compress(H, SCRATCH, offset);
    digests++;
    return true;
  };
  const plain = (subjectId, eventKey = []) => {
    const entry = subjects.get(subjectId) ?? entryFor(subjectId);
    if (!Array.isArray(eventKey) || !hashInto(entry, eventKey)) return referenceUniform(stream, purpose, subjectId, eventKey);
    // uniformFromDigest on the digest's words 0 and 1 (streams.js): n = top 52 bits, u = (n + 0.5) / 2^52.
    return ((H[0] >>> 0) * 1048576 + ((H[1] >>> 0) >>> 12) + 0.5) / 4503599627370496;
  };
  // The previous draw's subject and its entry (an observer draws every object it sees in a row), and the key error.
  let lastSubject = NONE, lastEntry = null;
  const keyError = () => new Error(`eventKey must be [tick, uid], each a safe integer >= 0 and not -0, for ${purpose}`);
  const tickMix = (subjectId, eventKey) => {
    let entry = lastEntry;
    if (subjectId !== lastSubject) {
      entry = subjects.get(subjectId) ?? entryFor(subjectId); // entryFor checks the subject
      lastSubject = subjectId;
      lastEntry = entry;
    }
    if (!Array.isArray(eventKey) || eventKey.length !== 2) throw keyError();
    const tick = eventKey[0], uid = eventKey[1];
    // k = uid + 1 as 32-bit halves. Fast path: uid an integer in [0, 2^32 - 1) and not -0, so k fits in the low word.
    let kHi = 0, kLo;
    if (typeof uid === "number" && (uid >>> 0) === uid && uid !== 4294967295 && (uid !== 0 || 1 / uid > 0)) kLo = uid + 1;
    else if (fastCount(uid)) { const k = uid + 1; kHi = Math.floor(k / TWO32); kLo = k - kHi * TWO32; }
    else throw keyError();
    // entry.tick only ever holds a checked tick (NaN at first), so an equal tick is a checked one, unless it is -0.
    if (tick !== entry.tick || (tick === 0 && 1 / tick < 0)) {
      if (!fastCount(tick)) throw keyError();
      TICK_KEY[0] = tick;
      hashInto(entry, TICK_KEY);
      entry.seedHi = H[0] >>> 0;
      entry.seedLo = H[1] >>> 0;
      entry.tick = tick;
    }
    return splitmixUniform(entry.seedHi, entry.seedLo, kHi, kLo);
  };
  const cache = Object.freeze({
    uniform: TICK_MIX.has(purpose) ? tickMix : plain,
    reset() { subjects.clear(); lastSubject = NONE; lastEntry = null; },
    get size() { return subjects.size; },
    get digests() { return digests; },
  });
  state.caches.set(purpose, cache);
  return cache;
}
