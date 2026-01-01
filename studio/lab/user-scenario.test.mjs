import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { compileScenario } from "../builder/compile.mjs";
import { applyParameters, compileRun, scenarioOf, userScenarioTarget } from "./user-scenario.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const crossing = JSON.parse(readFileSync(join(here, "..", "builder", "fixtures", "crossing.scenario.json"), "utf8"));
const param = (target, key) => target.parameters.find(item => item.key === key);

test("the target lists every sweepable parameter of the scenario with its current value as the default", () => {
  const target = userScenarioTarget(crossing);
  assert.equal(target.kind, "user-scenario");
  assert.equal(target.id, "crossing-demo");
  assert.equal(target.seedKey, "seed");
  assert.deepEqual(target.metricSources, ["traffic", "replay"]);
  assert.equal(param(target, "flow.from-w").default, 1);
  assert.equal(param(target, "flow.from-w").type, "number");
  assert.equal(param(target, "mix.from-s.motorcycle").default, 0.2);
  assert.equal(param(target, "mix.from-s.car").default, 0.8);
  assert.equal(param(target, "signal.c.green_s").default, 20);
  assert.equal(param(target, "signal.c.yellow_s").default, 3);
  assert.equal(param(target, "signal.c.all_red_s").default, 2);
  assert.equal(param(target, "corner.c").default, 10);
  assert.equal(param(target, "speed.rn").default, null);
  assert.equal(param(target, "lanes.rn.forward").default, 1);
  assert.equal(param(target, "lanes.rn.forward").type, "integer");
  assert.equal(param(target, "seed").default, 7);
  assert.equal(param(target, "durationS").default, 120);
  assert.equal(param(target, "durationS").sweepable, false);
  assert.equal(target.defaultDurationS, 120);
  assert.ok(target.parameters.every(item => item.sweepable !== undefined && item.label));
  // the scenario travels with the target but is not part of its JSON
  assert.equal(scenarioOf(target).id, "crossing-demo");
  assert.ok(!JSON.stringify(target).includes("nodes"));
});

test("a scenario that does not validate is refused with the compiler's first blocking message", () => {
  assert.throws(() => userScenarioTarget({ ...crossing, roads: [] }), error => error.status === 400 && /nodes|roads|道路|entries|入口/.test(error.message));
  assert.throws(() => userScenarioTarget(null), error => error.status === 400);
});

test("signal phases that are listed explicitly get one green parameter each instead of the common one", () => {
  const phased = structuredClone(crossing);
  phased.junctions[0].signal.phases = [
    { movements: [{ road: "rw" }, { road: "re" }], green_s: 18 },
    { movements: [{ road: "rn" }, { road: "rs" }] },
  ];
  const target = userScenarioTarget(phased);
  assert.equal(param(target, "signal.c.phase.0.green_s").default, 18);
  assert.equal(param(target, "signal.c.phase.1.green_s").default, 20);
  assert.equal(param(target, "signal.c.green_s"), undefined);
  const changed = applyParameters(phased, target, { "signal.c.phase.1.green_s": 33 });
  assert.equal(changed.junctions[0].signal.phases[1].green_s, 33);
  assert.equal(changed.junctions[0].signal.phases[0].green_s, 18);
});

test("applying the defaults gives back the scenario unchanged; the input is never modified", () => {
  const target = userScenarioTarget(crossing);
  const before = JSON.stringify(crossing);
  const defaults = Object.fromEntries(target.parameters.map(item => [item.key, item.default]));
  assert.deepEqual(applyParameters(crossing, target, defaults), crossing);
  applyParameters(crossing, target, { "corner.c": 4 });
  assert.equal(JSON.stringify(crossing), before);
});

test("each parameter changes the scenario field it names", () => {
  const target = userScenarioTarget(crossing);
  const out = applyParameters(crossing, target, {
    "flow.from-w": 2.5, "mix.from-s.motorcycle": 0.5, "signal.c.green_s": 35, "signal.c.yellow_s": 4, "signal.c.all_red_s": 1,
    "corner.c": 6, "speed.rn": 8.5, "lanes.re.forward": 2, seed: 99, durationS: 30,
  });
  assert.equal(out.demand.entries[0].vehicles_per_hour, 900);
  assert.deepEqual(out.demand.entries[1].mix, { car: 0.8, motorcycle: 0.5 });
  assert.deepEqual(out.junctions[0].signal, { green_s: 35, yellow_s: 4, all_red_s: 1 });
  assert.equal(out.junctions[0].corner_radius_m, 6);
  assert.equal(out.roads.find(road => road.id === "rn").speed_limit_mps, 8.5);
  assert.deepEqual(out.roads.find(road => road.id === "re").lanes, { forward: 2, backward: 1 });
  assert.equal(out.demand.seed, 99);
  assert.equal(out.run.duration_s, 30);
});

test("changing a lane count drops that direction's explicit turn lists, which would no longer match", () => {
  const raw = structuredClone(crossing);
  raw.roads[2].turns = { forward: [["through"]], backward: [["left", "through", "right"]] };
  const target = userScenarioTarget(raw);
  const out = applyParameters(raw, target, { "lanes.re.backward": 2 });
  assert.deepEqual(out.roads[2].turns, { forward: [["through"]] });
});

test("every design point compiles to its own scenario and package hash, and the same point compiles to the same hashes", () => {
  const target = userScenarioTarget(crossing);
  const point = values => compileRun(target, { ...Object.fromEntries(target.parameters.map(item => [item.key, item.default])), durationS: 20, ...values });
  const small = point({ "corner.c": 6 });
  const large = point({ "corner.c": 12 });
  assert.ok(small.ok && large.ok, JSON.stringify(small.report.issues));
  assert.notEqual(small.scenario_sha256, large.scenario_sha256);
  assert.notEqual(small.package_sha256, large.package_sha256);
  assert.notEqual(small.hashes["map.json"], large.hashes["map.json"]);
  assert.equal(point({ "corner.c": 6 }).package_sha256, small.package_sha256);
  assert.equal(point({ "corner.c": 6 }).scenario_sha256, small.scenario_sha256);
  // The base point is exactly the scenario file, shortened only by the run duration.
  const base = point({});
  const direct = compileScenario({ ...crossing, run: { ...crossing.run, duration_s: 20 } });
  assert.equal(base.package_sha256, direct.package_sha256);
  // A seed changes the arrivals, hence the package, but not the map.
  const other = point({ seed: 8 });
  assert.notEqual(other.package_sha256, base.package_sha256);
  assert.equal(other.hashes["map.json"], base.hashes["map.json"]);
});
