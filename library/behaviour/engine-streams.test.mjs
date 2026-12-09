import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { ENGINE_PURPOSE_RECORDS, ENGINE_PURPOSES, ENGINE_STREAM_VERSION, createEngineStream, engineDrawCache, engineSequence, engineUniform } from "./engine-streams.js";
import { V0_PARAMETER_SET } from "./v0.js";

// The oracle is computed outside the library: node:crypto over the canonical JSON text, then the top 52 bits as (n + 0.5) / 2^52.
const oracle = (seed, purpose, subjectId, eventKey) => {
  const digest = createHash("sha256").update(JSON.stringify([ENGINE_STREAM_VERSION, seed, purpose, subjectId, eventKey])).digest();
  return (Number(digest.readBigUInt64BE(0) >> 12n) + 0.5) / 2 ** 52;
};

const SANDBOX = ["demand_headway", "route", "class", "profile", "lane_preference", "variant", "length_variant", "distraction_interval",
  "distraction_duration", "pedestrian_initial", "pedestrian_interval", "pedestrian_direction", "pedestrian_offset", "pedestrian_speed",
  "perception_noise", "reroute", "rider_outcome", "direct"].map(name => `engine.sandbox.${name}`);
const CORRIDOR_JS = ["driver_profile", "queue_start_uniform", "queue_start_quantile", "red_entry_willing", "red_entry_attempt",
  "stop_compliance", "no_crossing_line", "signal_stop_setback"].map(name => `engine.corridor.${name}`);
// v0.9 T2 (batch 3): drawn by the C++ core only (native/core/world/engine_streams.cpp); no JS engine and no v0 record uses them.
const CORRIDOR_CORE = ["reaction_time", "reaction_brake_jerk", "reaction_intrusion_horizon", "reaction_intrusion_speed",
  "reaction_sidestep_probability", "interaction_distraction", "interaction_edge_noise", "interaction_speed_noise",
  "interaction_sidestep", "yellow_critical_time"].map(name => `engine.corridor.${name}`); // yellow_critical_time: v0.9 T12 (D24), also C++ only
const CORRIDOR = [...CORRIDOR_JS, ...CORRIDOR_CORE];

test("engine draws equal node:crypto over the canonical text", () => {
  assert.equal(ENGINE_STREAM_VERSION, "g27-engine-streams-v1");
  // test fixture inputs, not model values: both engines, negative and large seeds (R32), string and integer event keys
  const inputs = [
    ["sandbox", 0, "engine.sandbox.demand_headway", "e:0", [0]],
    ["sandbox", 1, "engine.sandbox.route", "car-1", []],
    ["sandbox", 4294967295, "engine.sandbox.class", "n:3", [17]],
    ["sandbox", 2 ** 53 - 1, "engine.sandbox.profile", "v-9", []],
    ["sandbox", 3, "engine.sandbox.reroute", "car-2", [120, 44]], // perception_noise has its own definition (D11 amendment, below)
    ["sandbox", 3, "engine.sandbox.rider_outcome", "bike-1", [900, 0]],
    ["sandbox", 3, "engine.sandbox.rider_outcome", "bike-1", [900, 1]],
    ["sandbox", 12, "engine.sandbox.pedestrian_speed", "ped:x", ["crosswalk-1", 2]],
    ["sandbox", 12, "engine.sandbox.direct", "scene", ["script", 0]],
    ["sandbox", 5, "engine.sandbox.length_variant", "car-3", [0]],
    ["corridor", 0, "engine.corridor.driver_profile", "car-0", ["standstill_gap_m"]],
    ["corridor", 3, "engine.corridor.queue_start_uniform", "car-1", []],
    ["corridor", -1, "engine.corridor.queue_start_quantile", "car-1", []],
    ["corridor", -(2 ** 53 - 1), "engine.corridor.red_entry_willing", "moto-7", []],
    ["corridor", 42, "engine.corridor.red_entry_attempt", "moto-7", ["AT", "m:through", 3]],
    ["corridor", 42, "engine.corridor.red_entry_attempt", "moto-7", ["AT", "m:through", 4]],
    ["corridor", 9, "engine.corridor.stop_compliance", "car-5", []],
    ["corridor", 9, "engine.corridor.no_crossing_line", "car-5", ["zone-1"]],
    ["corridor", -40, "engine.corridor.signal_stop_setback", "car-5", []],
    ["corridor", 2 ** 31, "engine.corridor.signal_stop_setback", "名前-1", []],
  ];
  assert.equal(inputs.length, 20);
  const seen = new Set();
  for (const [engine, seed, purpose, subject, key] of inputs) {
    const u = engineUniform(createEngineStream({ engine, seed }), purpose, subject, key);
    assert.equal(u, oracle(seed, purpose, subject, key), `${purpose} ${seed} ${subject} ${JSON.stringify(key)}`);
    assert.ok(u > 0 && u < 1);
    seen.add(u);
  }
  assert.equal(seen.size, 20);
  // The event key defaults to [].
  assert.equal(engineUniform(createEngineStream({ engine: "corridor", seed: 3 }), "engine.corridor.stop_compliance", "car-1"),
    oracle(3, "engine.corridor.stop_compliance", "car-1", []));
});

test("engineUniform rejects latent, trait, event and other-engine purposes", () => {
  const corridor = createEngineStream({ engine: "corridor", seed: 3 });
  const sandbox = createEngineStream({ engine: "sandbox", seed: 3 });
  for (const purpose of ["latent.z1", "trait.corridor.max_decel_mps2", "event.corridor.max_decel_mps2", "trait.sandbox.comfort_decel_mps2", "engine.sandbox.route",
    "engine.corridor.nope", "engine.corridor", "", "engine.corridor.driver_profile.x"]) {
    assert.throws(() => engineUniform(corridor, purpose, "car-1", []), /purpose/, purpose);
  }
  assert.throws(() => engineUniform(sandbox, "engine.corridor.driver_profile", "car-1", []), /purpose/);
  assert.throws(() => engineUniform(corridor, 7, "car-1", []), /purpose/);
  assert.throws(() => engineUniform({}, "engine.corridor.driver_profile", "car-1", []), /createEngineStream/);
  assert.throws(() => engineUniform(corridor, "engine.corridor.driver_profile", "", []), /subject/);
  assert.throws(() => engineUniform(corridor, "engine.corridor.driver_profile", 3, []), /subject/);
  for (const key of [[-1], [1.5], [""], [-0], [null], "a"]) {
    assert.throws(() => engineUniform(corridor, "engine.corridor.driver_profile", "car-1", key), /eventKey/, JSON.stringify(key));
  }
  for (const seed of [-0, 1.5, NaN, 2 ** 53, "3", undefined]) assert.throws(() => createEngineStream({ engine: "corridor", seed }), /seed/, String(seed));
  for (const engine of ["Sandbox", "research", undefined]) assert.throws(() => createEngineStream({ engine, seed: 1 }), /engine/);
  const stream = createEngineStream({ engine: "sandbox", seed: -5 }); // R32: a negative seed is accepted
  assert.ok(Object.isFrozen(stream));
  assert.deepEqual(Object.getOwnPropertyNames(stream), []);
});

test("engineSequence k-th call equals engineUniform with [k]", () => {
  const stream = createEngineStream({ engine: "sandbox", seed: 11 }); // test fixture, not a model value
  const next = engineSequence(stream, "engine.sandbox.length_variant", "car-4");
  for (let k = 0; k < 6; k++) assert.equal(next(), engineUniform(stream, "engine.sandbox.length_variant", "car-4", [k]), String(k));
  const again = engineSequence(stream, "engine.sandbox.length_variant", "car-4");
  assert.equal(again(), engineUniform(stream, "engine.sandbox.length_variant", "car-4", [0])); // each sequence starts at 0
  assert.throws(() => engineSequence(stream, "trait.sandbox.bMax", "car-4"), /purpose/);
  assert.throws(() => engineSequence(stream, "engine.sandbox.length_variant", ""), /subject/);
});

test("ENGINE_PURPOSES has no duplicate and every record ID exists in V0_PARAMETER_SET.existing", () => {
  assert.deepEqual([...ENGINE_PURPOSES.list], [...SANDBOX, ...CORRIDOR]);
  assert.equal(new Set(ENGINE_PURPOSES.list).size, ENGINE_PURPOSES.list.length);
  for (const entry of ENGINE_PURPOSES.entries) assert.equal(entry.decision, "D11", entry.purpose);
  assert.ok(Object.isFrozen(ENGINE_PURPOSE_RECORDS));
  assert.deepEqual(Object.keys(ENGINE_PURPOSE_RECORDS), [...ENGINE_PURPOSES.list]);
  const existing = new Set(V0_PARAMETER_SET.existing.map(record => record.id));
  for (const [purpose, records] of Object.entries(ENGINE_PURPOSE_RECORDS)) {
    assert.ok(Object.isFrozen(records), purpose);
    for (const id of records) assert.ok(existing.has(id), `${purpose}: ${id}`);
  }
  for (const name of ["demand_headway", "route", "class", "pedestrian_initial", "pedestrian_interval", "pedestrian_direction",
    "pedestrian_offset", "pedestrian_speed", "direct"]) assert.deepEqual(ENGINE_PURPOSE_RECORDS[`engine.sandbox.${name}`], [], name);
  for (const purpose of CORRIDOR_JS) assert.ok(ENGINE_PURPOSE_RECORDS[purpose].length > 0, purpose);
  for (const purpose of CORRIDOR_CORE) assert.deepEqual(ENGINE_PURPOSE_RECORDS[purpose], [], purpose);
});

test("one engine draw is pinned as a hex literal", () => {
  // n = top 52 bits of sha256('["g27-engine-streams-v1",7,"engine.sandbox.demand_headway","e:0",[0]]'), computed with node:crypto
  const n = 0xe9174ffa71dd9;
  const u = engineUniform(createEngineStream({ engine: "sandbox", seed: 7 }), "engine.sandbox.demand_headway", "e:0", [0]);
  assert.equal(u, (n + 0.5) / 2 ** 52);
  assert.equal(u, oracle(7, "engine.sandbox.demand_headway", "e:0", [0]));
});

// P1b-T3b: a per-(stream, purpose) memo of each subject's canonical-JSON prefix and SHA-256 midstate, which engineUniform
// draws through (shown here on an ordinary purpose; perception_noise's own definition is tested below). It is a pure fast path: every value equals node:crypto's over the canonical text, and every input the
// definition rejects is rejected the same way, on the cached path too.
test("engineDrawCache equals engineUniform for every prefix and tail length, and keys on the subject", () => {
  // test fixture inputs, not model values: the subject lengths walk the prefix across the 64-byte block boundaries (prefix
  // lengths 63, 64, 65, 127, 128 among them) and the keys walk the tail across the 55/56-byte padding spill.
  const keys = [[], [0], [1], [9, 0], [120, 44], [12345, 678901], [2 ** 53 - 1], [2 ** 53 - 1, 2 ** 53 - 1, 2 ** 53 - 1], [7, 7, 7, 7, 7, 7, 7, 7, 7]];
  for (const seed of [0, 1, 7, 4294967295, 2 ** 53 - 1, -1, -(2 ** 53 - 1)]) {
    const stream = createEngineStream({ engine: "sandbox", seed });
    const cache = engineDrawCache(stream, "engine.sandbox.length_variant");
    let subjects = 0;
    for (let length = 1; length <= 90; length += seed === 7 ? 1 : 7) {
      const subject = `a:${"7".repeat(length)}`;
      subjects++;
      for (const key of keys) {
        const u = cache.uniform(subject, key);
        assert.equal(u, engineUniform(stream, "engine.sandbox.length_variant", subject, key), `${seed} ${subject} ${JSON.stringify(key)}`);
        assert.equal(u, oracle(seed, "engine.sandbox.length_variant", subject, key), `${seed} ${subject} ${JSON.stringify(key)}`);
      }
      assert.equal(cache.size, subjects); // one entry per subject, however many keys it drew
    }
  }
  // String keys and non-ASCII subjects take the same values (string keys go through engineUniform).
  const stream = createEngineStream({ engine: "corridor", seed: 42 });
  const cache = engineDrawCache(stream, "engine.corridor.red_entry_attempt");
  for (const [subject, key] of [["moto-7", ["AT", "m:through", 3]], ["名前-1", [3, 4]], ["名前-1", []], ["x".repeat(200), [5]]]) {
    assert.equal(cache.uniform(subject, key), oracle(42, "engine.corridor.red_entry_attempt", subject, key), `${subject} ${JSON.stringify(key)}`);
  }
  // The cache keys on the subject: one key under two subjects gives the two subjects' own values, in either order.
  const sandbox = createEngineStream({ engine: "sandbox", seed: 3 });
  const a = engineDrawCache(sandbox, "engine.sandbox.length_variant");
  assert.equal(engineDrawCache(sandbox, "engine.sandbox.length_variant"), a); // one memo per stream and purpose
  const b = engineDrawCache(createEngineStream({ engine: "sandbox", seed: 3 }), "engine.sandbox.length_variant");
  assert.notEqual(b, a);
  const first = [a.uniform("a:0:1", [120, 44]), a.uniform("a:0:2", [120, 44]), a.uniform("a:0:1", [120, 44])];
  const second = [b.uniform("a:0:2", [120, 44]), b.uniform("a:0:1", [120, 44])];
  assert.deepEqual(first, [oracle(3, "engine.sandbox.length_variant", "a:0:1", [120, 44]), oracle(3, "engine.sandbox.length_variant", "a:0:2", [120, 44]),
    oracle(3, "engine.sandbox.length_variant", "a:0:1", [120, 44])]);
  assert.deepEqual(second, [first[1], first[0]]);
  assert.notEqual(first[0], first[1]);
  assert.equal(a.size, 2);
  // The cache also keys on its stream and purpose: another seed or purpose gives that stream's own value.
  assert.equal(engineDrawCache(createEngineStream({ engine: "sandbox", seed: 4 }), "engine.sandbox.length_variant").uniform("a:0:1", [120, 44]),
    oracle(4, "engine.sandbox.length_variant", "a:0:1", [120, 44]));
  assert.equal(engineDrawCache(sandbox, "engine.sandbox.rider_outcome").uniform("a:0:1", [120, 44]), oracle(3, "engine.sandbox.rider_outcome", "a:0:1", [120, 44]));
  // The event key defaults to [].
  assert.equal(a.uniform("a:0:1"), oracle(3, "engine.sandbox.length_variant", "a:0:1", []));
});

test("engineDrawCache reset clears it and changes no value", () => {
  const stream = createEngineStream({ engine: "sandbox", seed: 11 }); // test fixture, not a model value
  const cache = engineDrawCache(stream, "engine.sandbox.length_variant");
  const before = ["a:1:0", "a:1:1", "d:9"].map(subject => cache.uniform(subject, [5, 6]));
  assert.equal(cache.size, 3);
  cache.reset();
  assert.equal(cache.size, 0);
  const after = ["a:1:0", "a:1:1", "d:9"].map(subject => cache.uniform(subject, [5, 6]));
  assert.deepEqual(after, before);
  assert.equal(cache.size, 3);
  assert.ok(Object.isFrozen(cache));
});

test("engineDrawCache rejects what engineUniform rejects; -0 still throws", () => {
  const stream = createEngineStream({ engine: "sandbox", seed: 3 });
  const cache = engineDrawCache(stream, "engine.sandbox.length_variant");
  cache.uniform("car-1", [1, 2]); // the subject is cached first, so the checks below run on the cached path too
  for (const key of [[-0], [1, -0], [-0, 1], [-1], [1.5], [""], [null], [NaN], [Infinity], [2 ** 53], "a", 7]) {
    for (const subject of ["car-1", "car-2"]) {
      assert.throws(() => cache.uniform(subject, key), /eventKey/, `${subject} ${String(key)}`);
      assert.throws(() => engineUniform(stream, "engine.sandbox.length_variant", subject, key), /eventKey/, `${subject} ${String(key)}`);
    }
  }
  for (const subject of ["", 3, undefined, null]) assert.throws(() => cache.uniform(subject, [1]), /subject/, String(subject));
  assert.throws(() => engineDrawCache(stream, "engine.corridor.driver_profile"), /purpose/);
  assert.throws(() => engineDrawCache(stream, "trait.sandbox.bMax"), /purpose/);
  assert.throws(() => engineDrawCache({}, "engine.sandbox.length_variant"), /createEngineStream/);
  assert.throws(() => createEngineStream({ engine: "sandbox", seed: -0 }), /seed/);
});

// D11 amendment (user decision 3, 2026-11-28): engine.sandbox.perception_noise takes one SHA-256 per (vehicle, tick) and a
// splitmix64 mix per observed object. Its event key is [tick, uid]. With s = the top 64 bits of
// SHA-256('["g27-engine-streams-v1",seed,"engine.sandbox.perception_noise",subject,[tick]]') and gamma = 0x9E3779B97F4A7C15,
// u = (top 52 bits of mix64(s + (uid + 1) * gamma mod 2^64) + 0.5) / 2^52: the uid-th output of a SplitMix64 generator seeded
// with s (Steele, Lea and Flood 2014; constants of https://prng.di.unimi.it/splitmix64.c). The oracle below is outside the
// library: node:crypto and BigInt.
const PERCEPTION = "engine.sandbox.perception_noise";
const M64 = (1n << 64n) - 1n;
const perceptionOracle = (seed, subject, tick, uid) => {
  const s = createHash("sha256").update(JSON.stringify([ENGINE_STREAM_VERSION, seed, PERCEPTION, subject, [tick]])).digest().readBigUInt64BE(0);
  let z = (s + (BigInt(uid) + 1n) * 0x9E3779B97F4A7C15n) & M64;
  z = ((z ^ (z >> 30n)) * 0xBF58476D1CE4E5B9n) & M64;
  z = ((z ^ (z >> 27n)) * 0x94D049BB133111EBn) & M64;
  z ^= z >> 31n;
  return (Number(z >> 12n) + 0.5) / 2 ** 52;
};

test("perception_noise draws one SHA-256 per (vehicle, tick) and mixes the observed uid with splitmix64 (D11 amendment 2026-11-28)", () => {
  // test fixture inputs, not model values: seeds, subjects, ticks and uids at their edges
  const cases = [];
  for (const seed of [0, 1, 7, 4294967295, 2 ** 53 - 1, -1]) {
    for (const subject of ["a:0:1", "a:12:345", "d:9", "p:x:0", "名前-1"]) {
      for (const tick of [0, 1, 2399, 1e9, 2 ** 53 - 1]) for (const uid of [0, 1, 2, 44, 65535, 65536, 2 ** 32 - 1, 2 ** 32, 2 ** 53 - 2, 2 ** 53 - 1]) cases.push([seed, subject, tick, uid]);
    }
  }
  for (const [seed, subject, tick, uid] of cases) {
    const u = engineUniform(createEngineStream({ engine: "sandbox", seed }), PERCEPTION, subject, [tick, uid]);
    assert.equal(u, perceptionOracle(seed, subject, tick, uid), `${seed} ${subject} [${tick}, ${uid}]`);
    assert.ok(u > 0 && u < 1);
  }
  // Determinism: the same inputs give the same draw in any call order, on one stream or a fresh one; going back to an
  // earlier tick gives that tick's draws again.
  const stream = createEngineStream({ engine: "sandbox", seed: 7 });
  const forward = [];
  for (let tick = 0; tick < 5; tick++) for (const uid of [3, 1, 2]) forward.push(engineUniform(stream, PERCEPTION, "a:0:1", [tick, uid]));
  const backward = [];
  for (let tick = 4; tick >= 0; tick--) for (const uid of [2, 3, 1]) backward.push([tick, uid, engineUniform(stream, PERCEPTION, "a:0:1", [tick, uid])]);
  for (const [tick, uid, u] of backward) {
    assert.equal(u, forward[tick * 3 + [3, 1, 2].indexOf(uid)]);
    assert.equal(u, engineUniform(createEngineStream({ engine: "sandbox", seed: 7 }), PERCEPTION, "a:0:1", [tick, uid]));
  }
  // One SHA-256 per (vehicle, tick): the memo counts its digests.
  const fresh = createEngineStream({ engine: "sandbox", seed: 11 });
  const cache = engineDrawCache(fresh, PERCEPTION);
  for (let tick = 0; tick < 10; tick++) for (const subject of ["a:0:1", "a:0:2"]) for (let uid = 0; uid < 20; uid++) engineUniform(fresh, PERCEPTION, subject, [tick, uid]);
  assert.equal(cache.digests, 10 * 2);
});

// Pearson correlation of two equal-length arrays.
const correlation = (x, y) => {
  const n = x.length;
  const mx = x.reduce((a, b) => a + b, 0) / n, my = y.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return sxy / Math.sqrt(sxx * syy);
};

test("perception_noise: draws of different observed uids are uncorrelated", () => {
  // Pre-stated: n = 100000 pairs per check; under independence r ~ N(0, 1/n), so |r| < 4 / sqrt(n) ~ 0.0126 (4 sigma).
  // test fixture, not a model value
  const n = 100000;
  const bound = 4 / Math.sqrt(n);
  const stream = createEngineStream({ engine: "sandbox", seed: 27 });
  // (a) Neighbouring uids seen by one vehicle in one tick (uid and uid + 1: the splitmix64 sequence's consecutive outputs).
  const a = [], b = [];
  for (let i = 0; a.length < n; i++) {
    const tick = Math.floor(i / 50), uid = 2 * (i % 50);
    a.push(engineUniform(stream, PERCEPTION, `a:${i % 7}:${tick}`, [tick, uid]));
    b.push(engineUniform(stream, PERCEPTION, `a:${i % 7}:${tick}`, [tick, uid + 1]));
  }
  const rNeighbour = correlation(a, b);
  assert.ok(Math.abs(rNeighbour) < bound, `neighbouring uids: r = ${rNeighbour}`);
  // (b) Two fixed uids (5 and 1000) across ticks and vehicles.
  const c = [], d = [];
  for (let i = 0; c.length < n; i++) {
    const tick = Math.floor(i / 10), subject = `a:${i % 10}:0`;
    c.push(engineUniform(stream, PERCEPTION, subject, [tick, 5]));
    d.push(engineUniform(stream, PERCEPTION, subject, [tick, 1000]));
  }
  const rFixed = correlation(c, d);
  assert.ok(Math.abs(rFixed) < bound, `uids 5 and 1000: r = ${rFixed}`);
  // (c) One uid across consecutive ticks of one vehicle (lag 1 in time).
  const e = [];
  for (let tick = 0; e.length < n + 1; tick++) e.push(engineUniform(stream, PERCEPTION, "a:3:3", [tick, 17]));
  const rTime = correlation(e.slice(0, n), e.slice(1));
  assert.ok(Math.abs(rTime) < bound, `consecutive ticks: r = ${rTime}`);
});

test("perception_noise: draws are uniform (Kolmogorov-Smirnov)", () => {
  // Pre-stated: n = 100000 draws (1000 ticks x 100 uids over 5 vehicles), alpha = 0.01: reject when
  // D_n > 1.628 / sqrt(n) ~ 0.00515 (the asymptotic critical value, Massey 1951). test fixture, not a model value
  const n = 100000;
  const stream = createEngineStream({ engine: "sandbox", seed: 7 });
  const u = [];
  for (let tick = 0; tick < 1000; tick++) for (let uid = 0; uid < 100; uid++) u.push(engineUniform(stream, PERCEPTION, `a:0:${tick % 5}`, [tick, uid]));
  assert.equal(u.length, n);
  u.sort((x, y) => x - y);
  let dn = 0;
  for (let i = 0; i < n; i++) dn = Math.max(dn, (i + 1) / n - u[i], u[i] - i / n);
  assert.ok(dn < 1.628 / Math.sqrt(n), `D_n = ${dn}`);
});

test("perception_noise: the key must be [tick, uid]; -0 still throws; reset keeps every value", () => {
  const stream = createEngineStream({ engine: "sandbox", seed: 3 });
  const cache = engineDrawCache(stream, PERCEPTION);
  const before = engineUniform(stream, PERCEPTION, "car-1", [120, 44]); // the subject and tick are cached first
  for (const key of [[-0, 44], [120, -0], [-1, 44], [120, 1.5], [120], [120, 44, 1], [], ["120", 44], [120, "x"], [120, null], [NaN, 1], [2 ** 53, 1], "a", 7]) {
    assert.throws(() => engineUniform(stream, PERCEPTION, "car-1", key), /eventKey/, String(key));
    assert.throws(() => engineUniform(stream, PERCEPTION, "car-2", key), /eventKey/, String(key));
  }
  assert.throws(() => engineUniform(stream, PERCEPTION, "", [1, 2]), /subject/);
  assert.equal(cache.size, 2);
  cache.reset();
  assert.equal(cache.size, 0);
  assert.equal(engineUniform(stream, PERCEPTION, "car-1", [120, 44]), before);
  assert.equal(before, perceptionOracle(3, "car-1", 120, 44));
});

// P1b-T3 call-overhead pass (user decision 2026-11-28): the last-(stream, purpose) and last-subject shortcuts, the uint32 uid
// path and the inlined SplitMix64 must give the reference definition's value at every call. The draws below interleave
// streams, purposes, subjects and ticks so that every shortcut is entered and left; the oracle is node:crypto plus BigInt.
test("perception_noise fast paths equal the reference definition in any interleaving", () => {
  // test fixture inputs, not model values
  const a = createEngineStream({ engine: "sandbox", seed: 7 });
  const b = createEngineStream({ engine: "sandbox", seed: 4294967295 });
  const seedOf = new Map([[a, 7], [b, 4294967295]]);
  const uids = [0, 1, 2, 65535, 65536, 2 ** 31 - 1, 2 ** 31, 2 ** 32 - 2, 2 ** 32 - 1, 2 ** 32, 2 ** 32 + 1, 2 ** 52, 2 ** 53 - 2, 2 ** 53 - 1];
  const subjects = ["a:0:1", "a:0:2", "d:9"];
  let checked = 0;
  for (let round = 0; round < 3; round++) {
    for (let tick = 0; tick < 4; tick++) {
      for (const subject of subjects) {
        for (const uid of uids) {
          for (const stream of round === 1 ? [b, a] : [a, b]) {
            const u = engineUniform(stream, PERCEPTION, subject, [tick, uid]);
            assert.equal(u, perceptionOracle(seedOf.get(stream), subject, tick, uid), `${seedOf.get(stream)} ${subject} [${tick}, ${uid}]`);
            checked++;
            // Another purpose of the same stream in between leaves and re-enters the last-(stream, purpose) shortcut.
            if (uid === 2 ** 31) assert.equal(engineUniform(stream, "engine.sandbox.reroute", subject, [tick]), oracle(seedOf.get(stream), "engine.sandbox.reroute", subject, [tick]));
          }
        }
      }
    }
  }
  assert.equal(checked, 3 * 4 * 3 * uids.length * 2);
  // The same array object refilled per call (as engine.js does) gives the same values.
  const key = [0, 0];
  for (const [tick, uid] of [[5, 3], [5, 4], [6, 3], [5, 3]]) {
    key[0] = tick; key[1] = uid;
    assert.equal(engineUniform(a, PERCEPTION, "a:0:1", key), perceptionOracle(7, "a:0:1", tick, uid));
  }
  // -0 is refused as a tick even when tick 0 is the subject's cached tick, and as a uid on the fast path.
  assert.equal(engineUniform(a, PERCEPTION, "a:0:1", [0, 1]), perceptionOracle(7, "a:0:1", 0, 1));
  assert.throws(() => engineUniform(a, PERCEPTION, "a:0:1", [-0, 1]), /eventKey/);
  assert.throws(() => engineUniform(a, PERCEPTION, "a:0:1", [0, -0]), /eventKey/);
  assert.throws(() => engineUniform(a, PERCEPTION, "a:0:1", [0, "1"]), /eventKey/);
  assert.throws(() => engineUniform(a, PERCEPTION, "a:0:1", [0, 2 ** 53]), /eventKey/);
  // After a refused key the next draws are still the definition's.
  assert.equal(engineUniform(a, PERCEPTION, "a:0:1", [0, 2]), perceptionOracle(7, "a:0:1", 0, 2));
  // reset() clears the last-subject shortcut too: the subject is entered again (size 1) and keeps its values.
  const cache = engineDrawCache(a, PERCEPTION);
  cache.reset();
  assert.equal(engineUniform(a, PERCEPTION, "a:0:1", [0, 2]), perceptionOracle(7, "a:0:1", 0, 2));
  assert.equal(cache.size, 1);
});
