import assert from "node:assert/strict";
import test from "node:test";
import { DT, SandboxWorld } from "./engine.js";
import { driverProfile, mulberry32, VEHICLE } from "./profiles.js";
import { SCENARIOS, settingsFor } from "./scenarios.js";

function sample(type, settings, seed = 56) {
  const rng = mulberry32(seed);
  return Array.from({ length: 512 }, () => driverProfile(type, settings, rng));
}

function percentile(profiles, key, fraction) {
  const values = profiles.map(profile => profile[key]).sort((a, b) => a - b);
  return values[Math.floor((values.length - 1) * fraction)];
}

test("a seeded population has bounded, correlated following and standstill preferences by vehicle class", () => {
  const settings = { fidelity: "minimal" };
  for (const type of ["motorcycle", "car", "heavy_vehicle"]) {
    const profiles = sample(type, settings);
    assert.deepEqual(profiles, sample(type, settings));
    assert.notDeepEqual(profiles, sample(type, settings, 57));
    const base = VEHICLE[type];
    for (const key of ["T", "s0"]) {
      const low = percentile(profiles, key, 0.10);
      const high = percentile(profiles, key, 0.90);
      assert(low > base[key] * 0.65 && high < base[key] * 1.35);
      assert(high - low > base[key] * 0.20, `${type} ${key} has visible dispersion`);
      assert(Math.abs(percentile(profiles, key, 0.50) / base[key] - 1) < 0.035);
    }
    const firstQuartile = percentile(profiles, "T", 0.25);
    const thirdQuartile = percentile(profiles, "T", 0.75);
    const short = profiles.filter(profile => profile.T < firstQuartile);
    const long = profiles.filter(profile => profile.T > thirdQuartile);
    assert(percentile(short, "s0", 0.50) < percentile(long, "s0", 0.50) * 0.80);
  }
});

test("aggressive profiles shift both distances down without changing the sampled driver ranking", () => {
  const settings = { fidelity: "detailed", reaction: 0.9, distractionRate: 0 };
  const minimal = sample("car", { fidelity: "minimal" });
  const normal = sample("car", { ...settings, aggressiveShare: 0 });
  const aggressive = sample("car", { ...settings, aggressiveShare: 1 });
  for (let i = 0; i < normal.length; i++) {
    assert(aggressive[i].T > 0 && aggressive[i].T < normal[i].T);
    assert(aggressive[i].s0 > 0 && aggressive[i].s0 < normal[i].s0);
  }
  assert(percentile(normal, "T", 0.90) - percentile(normal, "T", 0.10) >
    percentile(minimal, "T", 0.90) - percentile(minimal, "T", 0.10));
});

function followAndBrake(preference) {
  const definition = {
    id: "driver-spacing",
    create() {
      return { map: { lanes: [{ id: "street", centerline_m: [[0, 0, 0], [600, 0, 0]], width_m: 4 }], movements: [] } };
    },
  };
  const world = new SandboxWorld(definition, { fidelity: "minimal", physics: "basic", seed: 7, maxFrames: 0 });
  const route = world.route(["street"]);
  const reference = driverProfile("car", world.settings, world.rng);

  function addCar(s, profile) {
    world.spawnAgent("car", route, profile, 8);
    const car = [...world.agents.values()].at(-1);
    car.s = s;
    Object.assign(car, route.path.offsetPose(s, car.d));
    return car;
  }

  const leader = addCar(60, { ...reference, v0: 8 });
  const follower = addCar(36, { ...reference, T: preference.T, s0: preference.s0 });
  const gap = () => leader.s - follower.s - (leader.length + follower.length) / 2;
  for (let tick = 0; tick < 28 / DT; tick++) world.step({ observe: false });
  const cruiseGap = gap();
  leader.script = { type: "sudden_brake", decel: 5, holdUntil: null, hold: 20 };
  let smallestGap = cruiseGap;
  for (let tick = 0; tick < 12 / DT; tick++) {
    world.step({ observe: false });
    smallestGap = Math.min(smallestGap, gap());
  }
  assert(leader.v < 0.15 && follower.v < 0.15, "both vehicles reach a stop");
  assert(smallestGap > 0, "vehicles maintain positive body clearance when the leader brakes");
  assert.deepEqual(world.stats.contacts, { touch: 0, minor: 0, severe: 0 });
  return { cruiseGap, stoppedGap: gap() };
}

test("sampled driver spacing changes bumper gaps both while following and after braking", () => {
  const drivers = sample("car", { fidelity: "minimal" }).sort((a, b) => a.T - b.T);
  const close = followAndBrake(drivers[32]);
  const cautious = followAndBrake(drivers[drivers.length - 33]);
  assert(cautious.cruiseGap > close.cruiseGap + 2);
  assert(cautious.stoppedGap > close.stoppedGap + 0.5);
});

test("the rear-end demonstration still shows a scripted brake followed by a crash", () => {
  const scenario = SCENARIOS.find(item => item.id === "crash");
  const world = new SandboxWorld(scenario, settingsFor(scenario, { maxFrames: 0 }));
  let brake = null;
  let impact = null;
  for (let tick = 0; tick < 65 / DT; tick++) {
    const { events } = world.step({ observe: false });
    brake ??= events.find(event => event.type === "scripted_brake");
    if (brake) impact ??= events.find(event => event.type === "contact" && event.agent_ids.includes(brake.agent_id));
    if (impact) break;
  }
  assert(brake && impact && impact.tick > brake.tick);
});
