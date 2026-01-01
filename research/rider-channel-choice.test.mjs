import assert from "node:assert/strict";
import test from "node:test";
import { fitRiderChannelChoice, sampleRiderChannels } from "./rider-channel-choice.mjs";

const NS = 1e9;
const rider = (tick, speed_mps, rider_channel) => ({ tick, type: "motorcycle", speed_mps, rider_channel });
const car = tick => ({ tick, type: "car", speed_mps: 5 });

const alternating = { step_ns: NS, requests: [rider(1, 4, false), rider(1, 4, true), rider(1, 4, false), rider(1, 4, true)] };

test("fits pooled and shrunk contextual probabilities in input order and resets for each clip", () => {
  const profile = fitRiderChannelChoice([
    { step_ns: NS, requests: [
      rider(0, 1, true), rider(0, 1.9, false), rider(1, 2, true), rider(2, 3, true), car(2), rider(2, 1, false),
    ] },
    { step_ns: NS / 2, requests: [rider(0, 0, false), rider(2, 2, false), rider(2, 1, true)] },
  ]);
  assert.equal(profile.training_motorcycles, 8);
  assert.equal(profile.pooled_probability, 0.5);
  assert.deepEqual(profile.buckets, {
    unconstrained: { count: 4, secondary_count: 2, probability: 0.5 },
    close_after_primary: { count: 3, secondary_count: 2, probability: 6 / 11 },
    close_after_secondary: { count: 1, secondary_count: 0, probability: 4 / 9 },
  });
});

test("sampling substitutes generated predecessor state and never reads measured channels or lateral fields", () => {
  const profile = JSON.parse(JSON.stringify(fitRiderChannelChoice([alternating], { priorCount: 0 })));
  const forbidden = () => { throw new Error("Observed lane information is inaccessible to the sampler"); };
  const hidden = (tick, speed_mps) => Object.defineProperties({ tick, type: "motorcycle", speed_mps }, {
    rider_channel: { get: forbidden, enumerable: true },
    lateral_m: { get: forbidden, enumerable: true },
  });
  const requests = [hidden(0, 0), hidden(1, 1.9), hidden(2, 2), hidden(3, 2), car(3), hidden(3, 1), hidden(3, 1)];
  const options = { step_ns: NS, profile, seed: 0, mode: "contextual" };
  assert.deepEqual(sampleRiderChannels(requests, options), [false, true, false, false, false, false, true]);
  const independent = sampleRiderChannels(requests, { ...options, mode: "independent" });
  assert.deepEqual(independent, [true, true, false, false, false, true, false]);
  assert.deepEqual(sampleRiderChannels(requests.slice(0, 3), options),
    sampleRiderChannels(requests, options).slice(0, 3));
});

test("unseen buckets revert to the pooled probability with or without a prior", () => {
  const clips = [{ step_ns: NS, requests: [rider(0, 5, true), rider(1, 5, false)] }];
  for (const priorCount of [0, 8]) {
    const profile = fitRiderChannelChoice(clips, { priorCount });
    assert.deepEqual(profile.buckets.close_after_primary, { count: 0, secondary_count: 0, probability: 0.5 });
    assert.deepEqual(profile.buckets.close_after_secondary, { count: 0, secondary_count: 0, probability: 0.5 });
    assert.deepEqual(sampleRiderChannels([], { step_ns: NS, profile, seed: 0xffffffff, mode: "contextual" }), []);
  }
});

test("rejects unusable clocks, rider samples, unsupported modes and malformed profiles", () => {
  assert.throws(() => fitRiderChannelChoice([{ step_ns: NS, requests: [car(1)] }]), /motorcycle/i);
  assert.throws(() => fitRiderChannelChoice([{ step_ns: NS, requests: [rider(1, 3)] }]), /rider_channel/i);
  assert.throws(() => fitRiderChannelChoice([alternating], { priorCount: -1 }), /priorCount/i);
  assert.throws(() => fitRiderChannelChoice([alternating], { riderLengthM: Infinity }), /riderLengthM/i);
  const profile = fitRiderChannelChoice([alternating]);
  const options = { step_ns: NS, profile, seed: 0, mode: "independent" };
  assert.throws(() => sampleRiderChannels([car(2), car(1)], options), /tick/i);
  assert.throws(() => sampleRiderChannels([rider(1, -1)], options), /speed/i);
  assert.throws(() => sampleRiderChannels([car(Number.MAX_SAFE_INTEGER)], options), /tick/i);
  assert.throws(() => sampleRiderChannels([], { ...options, step_ns: 0 }), /step_ns/i);
  assert.throws(() => sampleRiderChannels([], { ...options, mode: "random" }), /mode/i);
  assert.throws(() => sampleRiderChannels([], { ...options, seed: 0x100000000 }), /uint32/i);
  assert.throws(() => sampleRiderChannels([], { ...options, profile: { ...profile, pooled_probability: 1 } }), /profile.*probab/i);
  const malformed = structuredClone(profile);
  malformed.buckets.close_after_primary.count++;
  assert.throws(() => sampleRiderChannels([], { ...options, profile: malformed }), /profile/i);
});
