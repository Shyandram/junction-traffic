import { isId, isRecord, requireValid } from "./road-map.mjs";

const METHOD = "rider-channel-choice-v1";
const BUCKETS = ["unconstrained", "close_after_primary", "close_after_secondary"];
const UINT32_RANGE = 0x100000000;

function validateSettings(riderLengthM, priorCount) {
  requireValid(Number.isFinite(riderLengthM) && riderLengthM > 0, "riderLengthM must be positive and finite");
  requireValid(Number.isFinite(priorCount) && priorCount >= 0 && priorCount <= Number.MAX_SAFE_INTEGER,
    "priorCount must be a nonnegative finite number within the safe integer range");
}

function validateRequests(requests, stepNs) {
  requireValid(Array.isArray(requests), "Expected a rider channel requests array");
  requireValid(Number.isSafeInteger(stepNs) && stepNs > 0, "step_ns must be a positive safe integer");
}

function readRequest(request, stepNs, previous) {
  requireValid(isRecord(request), "Expected a rider channel request object");
  const { tick, type, speed_mps } = request;
  requireValid(Number.isSafeInteger(tick) && tick >= (previous?.tick ?? 0) &&
    tick <= Math.floor(Number.MAX_SAFE_INTEGER / stepNs), "Expected nondecreasing, nonnegative, clock-safe request ticks");
  requireValid(isId(type), "Expected a nonempty request type");
  requireValid(Number.isFinite(speed_mps) && speed_mps >= 0, "Expected a nonnegative finite request speed_mps");
  return { tick, type, speed_mps };
}

function bucketFor(tick, previous, stepNs, riderLengthM) {
  if (previous?.type !== "motorcycle") return "unconstrained";
  const elapsedSeconds = ((tick - previous.tick) * stepNs) / 1e9;
  if (elapsedSeconds * previous.speed_mps > riderLengthM) return "unconstrained";
  return previous.rider_channel ? "close_after_secondary" : "close_after_primary";
}

function shrink(bucket, pooledProbability, priorCount) {
  return bucket.count === 0 ? pooledProbability :
    (bucket.secondary_count + priorCount * pooledProbability) / (bucket.count + priorCount);
}

/** Learn secondary-channel frequencies from chronologically ordered, single-lane clips. */
export function fitRiderChannelChoice(clips, options = {}) {
  requireValid(isRecord(options), "Expected rider channel fitting options");
  const { riderLengthM = 1.9, priorCount = 8 } = options;
  validateSettings(riderLengthM, priorCount);
  requireValid(Array.isArray(clips), "Expected rider channel training clips array");
  const buckets = Object.fromEntries(BUCKETS.map(key => [key, { count: 0, secondary_count: 0 }]));
  let riders = 0;
  let secondary = 0;
  for (const clip of clips) {
    requireValid(isRecord(clip), "Expected a rider channel training clip object");
    const { requests, step_ns: stepNs } = clip;
    validateRequests(requests, stepNs);
    let previous;
    for (const request of requests) {
      const current = readRequest(request, stepNs, previous);
      if (current.type === "motorcycle") {
        const { rider_channel: channel } = request;
        requireValid(typeof channel === "boolean", "Training motorcycles require a boolean rider_channel");
        const bucket = buckets[bucketFor(current.tick, previous, stepNs, riderLengthM)];
        bucket.count++;
        bucket.secondary_count += Number(channel);
        riders++;
        secondary += Number(channel);
        current.rider_channel = channel;
      }
      previous = current;
    }
  }
  requireValid(Number.isSafeInteger(riders) && riders > 0, "Expected at least one training motorcycle and a safe count");
  const pooledProbability = secondary / riders;
  for (const bucket of Object.values(buckets)) bucket.probability = shrink(bucket, pooledProbability, priorCount);
  return {
    method: METHOD,
    rider_length_m: riderLengthM,
    prior_count: priorCount,
    training_motorcycles: riders,
    pooled_probability: pooledProbability,
    buckets,
  };
}

function validateProfile(profile) {
  requireValid(isRecord(profile) && profile.method === METHOD && isRecord(profile.buckets), "Invalid rider channel profile");
  const { buckets, pooled_probability: pooled, training_motorcycles: riders, prior_count: prior } = profile;
  validateSettings(profile.rider_length_m, prior);
  requireValid(Number.isSafeInteger(riders) && riders > 0, "Invalid rider channel profile training count");
  let bucketTotal = 0;
  let secondaryTotal = 0;
  for (const key of BUCKETS) {
    const bucket = buckets[key];
    requireValid(isRecord(bucket) && Number.isSafeInteger(bucket.count) && bucket.count >= 0 &&
      Number.isSafeInteger(bucket.secondary_count) && bucket.secondary_count >= 0 && bucket.secondary_count <= bucket.count,
    `Invalid rider channel profile count for ${key}`);
    bucketTotal += bucket.count;
    secondaryTotal += bucket.secondary_count;
  }
  requireValid(bucketTotal === riders, "Rider channel profile counts do not sum to the training count");
  requireValid(pooled === secondaryTotal / riders, "Invalid rider channel profile pooled probability");
  for (const key of BUCKETS) {
    requireValid(buckets[key].probability === shrink(buckets[key], pooled, prior),
      `Invalid rider channel profile probability for ${key}`);
  }
}

/** Generate one boolean per request using only its clock, type, speed, and the preceding sampled state. */
export function sampleRiderChannels(requests, options) {
  requireValid(isRecord(options), "Expected rider channel sampling options");
  const { profile, seed, mode, step_ns: stepNs } = options;
  validateRequests(requests, stepNs);
  requireValid(Number.isInteger(seed) && seed >= 0 && seed < UINT32_RANGE, "Expected a uint32 seed");
  requireValid(mode === "independent" || mode === "contextual", "Expected independent or contextual rider channel mode");
  validateProfile(profile);

  let state = seed;
  let previous;
  const channels = [];
  for (const request of requests) {
    const current = readRequest(request, stepNs, previous);
    let channel = false;
    if (current.type === "motorcycle") {
      const probability = mode === "contextual" ?
        profile.buckets[bucketFor(current.tick, previous, stepNs, profile.rider_length_m)].probability : profile.pooled_probability;
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      channel = state / UINT32_RANGE < probability;
      current.rider_channel = channel;
    }
    channels.push(channel);
    previous = current;
  }
  return channels;
}
