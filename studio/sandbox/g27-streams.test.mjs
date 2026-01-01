// G27 phase 1b Task 3: the sandbox draw sites on the D11 engine streams, and D59 lengths (Rulings R4, R5, R15, Review
// Focus 1 and 4). Every world here states settings.behaviourLegacy explicitly, so the file passes with and without the
// JUNCTION_BEHAVIOUR_LEGACY switch. Expected stream values are recomputed with node:crypto over the canonical engine-stream
// text, outside the behaviour library (as research/corridor-g27-streams.test.mjs does).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { DT, SandboxWorld } from "./engine.js";
import { VEHICLE, buildVariantTable } from "./profiles.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

const scene = id => SCENARIOS.find(item => item.id === id);
const JUNCTION = scene("junction");
const make = (definition, settings, options) => new SandboxWorld(definition, settingsFor(definition, { maxFrames: 0, ...settings }), options);
const off = (definition, settings = {}, options) => make(definition, { behaviourLegacy: "off", ...settings }, options);
const pre = (definition, settings = {}, options) => make(definition, { behaviourLegacy: "pre-g27", ...settings }, options);
const run = (world, seconds) => { for (let i = 0; i < Math.round(seconds / DT); i++) world.step({ observe: false }); return world; };
const moving = world => [...world.agents.values()].filter(agent => !agent.static);
// The engine stream (library engine-streams.js) recomputed outside the library.
const engineDraw = (seed, purpose, subject, key = []) => {
  const digest = createHash("sha256").update(JSON.stringify(["g27-engine-streams-v1", seed, purpose, subject, key])).digest();
  return (Number(digest.readBigUInt64BE(0) >> 12n) + 0.5) / 2 ** 52;
};

test("sandbox stream seed is (seed ?? 1) >>> 0 for -1, 2.5, 2**32 + 7 and undefined", () => {
  for (const [seed, expected] of [[-1, 4294967295], [2.5, 2], [2 ** 32 + 7, 7], [undefined, 1]]) {
    const settings = settingsFor(JUNCTION, { maxFrames: 0, behaviourLegacy: "off" });
    if (seed === undefined) delete settings.seed; else settings.seed = seed;
    const world = new SandboxWorld(JUNCTION, settings);
    assert.equal(world.legacy, false);
    // The first headway of entry 0 is the stream's draw at seed `expected` (event [0]).
    const entry = world.demand[0];
    const rate = entry.rate_vph * world.settings.demandScale / 3600;
    assert.equal(entry.next, (entry.min_headway_s ?? 1.2) + -Math.log(1 - engineDraw(expected, "engine.sandbox.demand_headway", "e:0", [0])) / rate, `seed ${seed}`);
    assert.equal(world.rng(), engineDraw(expected, "engine.sandbox.direct", "world", [0]), `seed ${seed}`);
    run(world, 2); // a seed of -1 runs; it does not crash
  }
  assert.equal(pre(JUNCTION, { seed: 7 }).streams, null);
});

// The first vehicle an entry admits, with the ordinal its drawKey carries.
function firstAdmitted(world, prefix, after = 0, limitS = 120) {
  const seen = new Set(moving(world).map(agent => agent.id));
  for (let i = 0; i < Math.round(limitS / DT); i++) {
    world.step({ observe: false });
    for (const agent of moving(world)) {
      if (seen.has(agent.id)) continue;
      seen.add(agent.id);
      if (agent.id.startsWith(`${prefix}-`) && world.time > after) return agent;
    }
  }
  return null;
}

test("a held arrival keeps its class, route and profile across blocked attempts", () => {
  // The south entry: its first arrival at seed 7 comes at about 2.7 s.
  const south = JUNCTION.create(settingsFor(JUNCTION, {})).demand.findIndex(entry => entry.prefix === "south");
  const blocked = off(JUNCTION, { seed: 7 });
  // test fixture, not a model value: a 4 m block 1 m into the south entry lane, cleared after 10 s.
  blocked.addStatic({ id: "block", type: "obstacle", lane_id: "south-in", s_m: 3, length_m: 4, width_m: 3, clear_after_s: 10 });
  let heldAt = null, heldOrdinal = null;
  for (let i = 0; i < Math.round(10 / DT); i++) {
    blocked.step({ observe: false });
    if (heldAt === null && blocked.demand[south].queue.length) { heldAt = blocked.time; heldOrdinal = blocked.demand[south].queue[0]; }
    assert.ok(!moving(blocked).some(agent => agent.id.startsWith("south-")), "nothing enters while the entry is blocked");
  }
  assert.ok(heldAt !== null && heldAt < 8, `an arrival waited behind the block (queued at ${heldAt})`);
  const admitted = firstAdmitted(blocked, "south");
  assert.ok(admitted, "the held arrival is admitted once the block clears");
  assert.equal(admitted.drawKey, `a:${south}:${heldOrdinal}`, "the admitted vehicle is the arrival that was held");
  const reference = off(JUNCTION, { seed: 7 });
  let same = null;
  for (let i = 0; i < Math.round(120 / DT) && !same; i++) {
    reference.step({ observe: false });
    same = moving(reference).find(agent => agent.drawKey === admitted.drawKey) ?? null;
  }
  assert.ok(same, `the unblocked world admits ${admitted.drawKey}`);
  assert.equal(admitted.type, same.type);
  assert.equal(admitted.route.key, same.route.key);
  assert.deepEqual(admitted.profile, same.profile);
  assert.equal(admitted.length, same.length);
});

test("an extra arrival on one entry leaves every other entry's draws unchanged", () => {
  const busier = { ...JUNCTION, create: settings => {
    const built = JUNCTION.create(settings);
    built.demand[0] = { ...built.demand[0], rate_vph: built.demand[0].rate_vph * 2 }; // test fixture, not a model value
    return built;
  } };
  const draws = definition => {
    const world = off(definition, { seed: 7, fidelity: "detailed" });
    const out = new Map();
    for (let i = 0; i < Math.round(400 / DT); i++) {
      world.step({ observe: false });
      for (const agent of moving(world)) {
        const [, entry, ordinal] = agent.drawKey.split(":").map(Number);
        if (entry !== 0 && ordinal < 10 && !out.has(agent.drawKey)) {
          out.set(agent.drawKey, { type: agent.type, route: agent.route.key, profile: agent.profile, length: agent.length,
            variant: agent.variant, lanePreference: agent.lanePreference });
        }
      }
      if (out.size === 30) break;
    }
    return out;
  };
  const base = draws(JUNCTION), more = draws(busier);
  assert.equal(base.size, 30, "the first 10 arrivals of entries 1-3 are admitted");
  assert.deepEqual(new Map([...more].sort()), new Map([...base].sort()));
});

test("no draw goes through world.rng in a scenario run", () => {
  for (const id of ["junction", "narrow", "obstacle", "crash"]) {
    const world = off(scene(id), { seed: 7, fidelity: "detailed" });
    const rng = world.rng;
    let calls = 0;
    world.rng = () => { calls++; return rng(); };
    run(world, 120);
    assert.ok(world.stats.spawned > 0, id);
    assert.equal(calls, 0, id);
  }
  // The direct stream still serves tools and tests: engine.sandbox.direct, subject "world", k-th call [k].
  const world = off(JUNCTION, { seed: 7 });
  assert.equal(world.rng(), engineDraw(7, "engine.sandbox.direct", "world", [0]));
  assert.equal(world.rng(), engineDraw(7, "engine.sandbox.direct", "world", [1]));
});

test("scenario create() gets a draw that throws in off and the main stream under pre-g27", () => {
  const probe = { ...JUNCTION, create: (settings, rng) => { rng(); return JUNCTION.create(settings); } };
  assert.throws(() => off(probe, { seed: 7 }), /scenario create\(\) must not draw \(D11\)/);
  assert.doesNotThrow(() => pre(probe, { seed: 7 }));
});

test("D59: off-mode length comes from a catalogue model of the class in both modes; pre-g27 keeps the ±3% jitter", () => {
  const table = buildVariantTable();
  const lengths = type => new Set(table[type].bodies.map(body => body.length));
  const collect = world => { const out = new Map(); for (let i = 0; i < Math.round(240 / DT); i++) { world.step({ observe: false });
    for (const agent of moving(world)) out.set(agent.id, agent); } return [...out.values()]; };

  const classOff = collect(off(JUNCTION, { seed: 7, vehicleDetail: "class", heavyShare: 0.1 }));
  assert.ok(new Set(classOff.map(agent => agent.type)).size >= 3, "cars, motorcycles and heavy vehicles");
  for (const agent of classOff) {
    assert.ok(lengths(agent.type).has(agent.length), `${agent.id} ${agent.type} length ${agent.length} is a catalogue length`);
    assert.equal(agent.width, VEHICLE[agent.type].width, agent.id);
    assert.equal(agent.height, VEHICLE[agent.type].height, agent.id);
    assert.equal(agent.mass, VEHICLE[agent.type].mass, agent.id);
    assert.equal(agent.variant, null, "class mode keeps the class body");
  }
  assert.ok(new Set(classOff.filter(agent => agent.type === "car").map(agent => agent.length)).size > 1, "car lengths vary by model");

  const variantOff = collect(off(JUNCTION, { seed: 7, vehicleDetail: "variant" }));
  for (const agent of variantOff) {
    const body = table[agent.type].bodies.find(item => item.id === agent.variant);
    assert.ok(body, agent.id);
    // The whole-body fallback (unknown occupant mass) keeps the class body's length, as drawBody returns it.
    assert.equal(agent.length, agent.variantFallback ? VEHICLE[agent.type].length : body.length, agent.id);
  }

  const classPre = collect(pre(JUNCTION, { seed: 7, vehicleDetail: "class" }));
  for (const agent of classPre) {
    const ratio = agent.length / VEHICLE[agent.type].length;
    assert.ok(ratio >= 0.97 && ratio <= 1.03 && ratio !== 1, `${agent.id} jitter ${ratio}`);
  }
});

test("drawKey and the streams stay out of the scene, the frames and the metrics", () => {
  const world = make(JUNCTION, { seed: 7, behaviourLegacy: "off", maxFrames: 400 });
  run(world, 20);
  const text = world.toJsonl() + JSON.stringify(world.metrics());
  assert.ok(moving(world).every(agent => typeof agent.drawKey === "string"));
  assert.ok(!/drawKey|"streams"|behaviourLegacy|engine\.sandbox/.test(text));
  const legacy = make(JUNCTION, { seed: 7, behaviourLegacy: "pre-g27", maxFrames: 400 });
  run(legacy, 20);
  assert.ok(moving(legacy).every(agent => !("drawKey" in agent)));
});

test("useEnvLegacy: false ignores the switch; an unknown value is rejected", () => {
  const settings = settingsFor(JUNCTION, { seed: 7, maxFrames: 0 });
  const saved = process.env.JUNCTION_BEHAVIOUR_LEGACY;
  try {
    process.env.JUNCTION_BEHAVIOUR_LEGACY = "pre-g27";
    assert.equal(new SandboxWorld(JUNCTION, settings).legacy, true);
    assert.equal(new SandboxWorld(JUNCTION, settings, { useEnvLegacy: false }).legacy, false);
    delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
    assert.equal(new SandboxWorld(JUNCTION, settings).legacy, false);
  } finally {
    if (saved === undefined) delete process.env.JUNCTION_BEHAVIOUR_LEGACY; else process.env.JUNCTION_BEHAVIOUR_LEGACY = saved;
  }
  assert.throws(() => new SandboxWorld(JUNCTION, { ...settings, behaviourLegacy: "pre-G27" }), /behaviour legacy must be "pre-g27" or "off"/);
});

// D11 amendment (user decision 3, 2026-11-28): perception noise is one SHA-256 per (observer, tick) and a splitmix64 mix of
// the observed uid (library engine-streams.js). The reference world runs the noise expression with the draw recomputed
// outside the library (node:crypto and BigInt); the fast world's every noise factor, for every agent, tick and observed
// object, is checked against the same expression, and the two traces must agree exactly at every tick.
const M64 = (1n << 64n) - 1n;
const perceptionDraw = (seed, subject, tick, uid) => {
  const s = createHash("sha256").update(JSON.stringify(["g27-engine-streams-v1", seed, "engine.sandbox.perception_noise", subject, [tick]])).digest().readBigUInt64BE(0);
  let z = (s + (BigInt(uid) + 1n) * 0x9E3779B97F4A7C15n) & M64;
  z = ((z ^ (z >> 30n)) * 0xBF58476D1CE4E5B9n) & M64;
  z = ((z ^ (z >> 27n)) * 0x94D049BB133111EBn) & M64;
  z ^= z >> 31n;
  return (Number(z >> 12n) + 0.5) / 2 ** 52;
};

test("perception noise: one SHA-256 per (vehicle, tick) and a splitmix64 mix per observed object, at every draw of a 120 s obstacle trace", () => {
  const OBSTACLE = scene("obstacle");
  // test fixture, not model values: the Step 8 perf-gate case (detailed fidelity, 1200/1200 veh/h, seed 7), run for 120 s
  const settings = { seed: 7, fidelity: "detailed", eastRate: 1200, westRate: 1200 };
  const expected = (world, agent, raw) => agent.profile.perceptionNoise
    ? 1 + (perceptionDraw(7, agent.drawKey, world.tick, raw.uid) * 2 - 1) * agent.profile.perceptionNoise : 1;
  const reference = off(OBSTACLE, settings);
  reference.perceptionNoise = (agent, raw) => expected(reference, agent, raw);
  const fast = off(OBSTACLE, settings);
  const perceptionNoise = fast.perceptionNoise.bind(fast);
  let draws = 0;
  const subjects = new Set();
  const ticks = new Set();
  fast.perceptionNoise = (agent, raw) => {
    const noise = perceptionNoise(agent, raw);
    if (noise !== expected(fast, agent, raw)) assert.fail(`noise ${agent.drawKey} [${fast.tick}, ${raw.uid}]: ${noise}`);
    if (agent.profile.perceptionNoise) {
      draws++;
      subjects.add(agent.drawKey);
      ticks.add(fast.tick);
    }
    return noise;
  };
  const state = world => [...world.agents.values()].map(agent => `${agent.id},${agent.s},${agent.d},${agent.v},${agent.x},${agent.y}`).join(";");
  for (let i = 0; i < Math.round(120 / DT); i++) {
    reference.step({ observe: false });
    fast.step({ observe: false });
    if (state(fast) !== state(reference)) assert.fail(`traces differ at tick ${fast.tick}`);
  }
  assert.deepEqual(fast.metrics(), reference.metrics());
  // Coverage: the draws span the whole run and every observer.
  assert.ok(draws > 100000, `draws ${draws}`);
  assert.ok(subjects.size >= 30, `subjects ${subjects.size}`);
  assert.ok(ticks.size > 0.95 * Math.round(120 / DT), `ticks ${ticks.size}`);
});
