import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { compileWeather } from "./corridor-weather.mjs";
import { compileRangeSensors } from "./range-sensors.mjs";
import { createLaneNetwork } from "./road-map.mjs";
import { frameMessage, initialFrame, sceneMessage } from "./world-stream.mjs";
import { measurementPoints, SensorWatch } from "../studio/js/sources/common.js";
import * as generator from "./scenario-generator.mjs";
import { expandSignalDeltas } from "./signal-delta-frames.mjs";

const { GENERATOR_VERSION, SCENARIO_FAMILIES, generateCorridorScenario } = generator;

test("a family, version, seed and variant reconstruct the same full scenario in any call order", () => {
  assert.deepEqual(SCENARIO_FAMILIES, ["mixed-corridor", "crosswalk-weather", "tunnel-closure", "parking-surge", "mountain-parking-surge"]);
  assert.equal(typeof GENERATOR_VERSION, "string");
  for (const family of SCENARIO_FAMILIES) {
    const settings = { family, seed: 9_007_199_254_740_991, variant: 7 };
    const first = generateCorridorScenario(settings);
    const differentVariant = generateCorridorScenario({ ...settings, variant: 8 });
    const differentSeed = generateCorridorScenario({ ...settings, seed: settings.seed - 0x1_0000_0000 });
    assert.notDeepEqual(first.arrivals, differentVariant.arrivals);
    assert.notDeepEqual(first.arrivals, differentSeed.arrivals);
    assert.notEqual(first.manifest.scenario_id, differentVariant.manifest.scenario_id);
    assert.deepEqual(generateCorridorScenario(settings), first);
    const { version, parameters, ...coordinates } = first.manifest.generation;
    assert.equal(version, GENERATOR_VERSION);
    assert.deepEqual(coordinates, settings);
    assert.equal(parameters.motorcycles, first.arrivals.filter(arrival => arrival.type === "motorcycle").length);
    assert.equal(parameters.cars, first.arrivals.filter(arrival => arrival.type === "car").length);
    assert(parameters.cars > 0 && parameters.motorcycles > 0);
    assert.deepEqual(generateCorridorScenario({ family, seed: 7 }), generateCorridorScenario({ family, seed: 7, variant: 0 }));
  }
});

test("mixed corridor geometry changes with the variant while seams, grades and distinct levels stay valid", () => {
  const scene = generateCorridorScenario({ family: "mixed-corridor", seed: 42, variant: 0 });
  const next = generateCorridorScenario({ family: "mixed-corridor", seed: 42, variant: 1 });
  const corridor = scene.map;
  assert.notDeepEqual(corridor.lanes.map(lane => lane.centerline_m), next.map.lanes.map(lane => lane.centerline_m));
  const classes = corridor.lanes.map(lane => lane.road_class);
  for (const roadClass of ["town", "ramp", "bridge", "rural", "tunnel", "mountain"]) assert(classes.includes(roadClass));
  const lane = id => corridor.lanes.find(candidate => candidate.id === id);
  const portal = corridor.movements.find(movement => movement.id === "tunnel-portal");
  assert.deepEqual(portal.path_m[0], lane("rural").centerline_m.at(-1));
  assert.deepEqual(portal.path_m.at(-1), lane("tunnel").centerline_m[0]);
  assert(lane("bridge").centerline_m[0][2] - lane("lower-road").centerline_m[0][2] > 8);
  const [[x0, , z0], [x1, , z1]] = lane("ramp").centerline_m;
  assert(Math.abs((z1 - z0) / (x1 - x0) - 0.1) < 1e-10);
  const roads = createLaneNetwork(corridor);
  assert.deepEqual(roads.findRoute("town", "mountain", "car"), ["town", "ramp", "bridge", "rural", "tunnel", "mountain"]);
  assert.equal(roads.findRoute("town", "lower-road", "motorcycle"), null);
});

test("all generated families execute through warm-down without leaving known demand unfinished", () => {
  const cases = SCENARIO_FAMILIES.map(family => ({ family, seed: 42, variant: 3 }));
  cases.push({ family: "tunnel-closure", seed: 3, variant: 128 });
  for (const settings of cases) {
    const { family } = settings;
    const scenario = generateCorridorScenario(settings);
    const world = new CorridorWorld();
    assert.equal(world.reset(scenario).tick, 0);
    const intended = new Set([...scenario.arrivals, ...(scenario.pedestrians ?? [])].map(request => request.id));
    const spawned = new Set();
    const completed = new Set();
    let result;
    do {
      result = world.step();
      for (const event of result.events) {
        if (event.type === "spawn") spawned.add(event.agent_id);
        if (event.type === "despawn") {
          assert(!completed.has(event.agent_id));
          completed.add(event.agent_id);
        }
      }
    } while (!result.done);
    assert.equal(result.observation.tick, scenario.manifest.duration_ticks);
    assert.deepEqual(spawned, intended, family);
    assert.deepEqual(completed, intended, family);
    assert.equal(result.observation.agents.length, 0, family);
    assert(Object.values(result.observation.pending).every(count => count === 0), family);
    if (family === "tunnel-closure") assert.equal(result.observation.signals.portal.state, "green");
  }
});

function observeParkingVisits(scenario) {
  const world = new CorridorWorld();
  const { id: facility, entry_lane_id: entry, exit_lane_id: exit, capacity } = scenario.parking.facilities[0];
  const accessLanes = new Set([entry, exit, "mountain", "mountain-through", "mountain-outlet"]);
  const footprint = createCorridorFootprintAudit({ includeMovements: true, includeSameSection: true,
    captureWitnesses: true, sweptActor: agent => accessLanes.has(agent.lane_id) });
  const expected = new Map(scenario.arrivals.map(({ id }) => [id, []]));
  let peakEntryQueue = 0;
  let entryQueueTicks = 0;
  let outstanding = 0;
  let result;
  world.reset(scenario);
  do {
    result = world.step();
    const { tick, agents, pending, parking: { [facility]: lot } } = result.observation;
    for (const { agent_id, type, lane_id } of result.events) {
      if (type === "arrival_requested") outstanding++;
      if (type === "despawn") outstanding--;
      if (type === "lane_enter" || type.startsWith("parking_") || ["spawn", "despawn"].includes(type)) {
        expected.get(agent_id).push(lane_id ?? type);
      }
    }
    assert.equal(agents.length + pending.car + pending.motorcycle + lot.entering + lot.parked + lot.exiting, outstanding, `tick ${tick}`);
    assert.equal(lot.free_spaces + lot.entering + lot.parked, capacity, `tick ${tick}`);
    const queuedAtEntry = agents.filter(agent => agent.lane_id === entry &&
      ["parking_gate", "queue"].includes(agent.wait_reason)).length;
    peakEntryQueue = Math.max(peakEntryQueue, queuedAtEntry);
    entryQueueTicks += queuedAtEntry;
    footprint.step(agents);
  } while (!result.done);
  assert.equal(outstanding, 0);
  const approach = ["spawn", "ramp", "bridge", "rural", "tunnel", "mountain"];
  for (const request of scenario.arrivals) {
    const journey = request.parking ? [...approach, entry, "parking_entry_start", "parking_parked", "parking_exit_start",
      "parking_exit_service_end", "parking_exit", "mountain-outlet", "despawn"] : request.start_lane_id === "town" ?
      [...approach, "mountain-through", "mountain-outlet", "despawn"] : ["spawn", "despawn"];
    assert.deepEqual(expected.get(request.id), journey, request.id);
  }
  const audit = footprint.result();
  assert.equal(audit.unique_vehicle_pairs, 0, JSON.stringify(audit.first_overlap_by_lane_pair));
  assert.equal(audit.swept_actors.overlapping_intervals, 0, JSON.stringify(audit.swept_actors.first_overlap));
  assert.equal(audit.swept_actors.inconclusive_intervals, 0);
  return { peakEntryQueue, entryQueueTicks };
}

test("the generated mountain parking burst builds an entrance queue above that of matched steady demand", () => {
  const burst = generateCorridorScenario({ family: "mountain-parking-surge", seed: 42, variant: 3 });
  const steady = structuredClone(burst);
  const visits = steady.arrivals.filter(request => request.parking);
  assert(visits.length > 15);
  visits.forEach((visit, index) => { visit.tick = 200 + index * 150; });
  steady.arrivals.sort((a, b) => a.tick - b.tick);
  const surge = observeParkingVisits(burst);
  const control = observeParkingVisits(steady);
  assert(surge.peakEntryQueue > control.peakEntryQueue && surge.peakEntryQueue > 1,
    JSON.stringify({ surge, control }));
  assert(surge.entryQueueTicks > control.entryQueueTicks, JSON.stringify({ surge, control }));
});

test("unsupported families and invalid sampling coordinates are rejected", () => {
  const settings = { family: "mixed-corridor", seed: 0, variant: 0 };
  for (const value of [-1, Infinity, 1.25, "3", Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => generateCorridorScenario({ ...settings, seed: value }), /seed/i);
    assert.throws(() => generateCorridorScenario({ ...settings, variant: value }), /variant/i);
  }
  assert.throws(() => generateCorridorScenario({ ...settings, family: "constructor" }), /family/i);
  assert.throws(() => generateCorridorScenario(), /settings/i);
  assert.deepEqual(generateCorridorScenario({ ...settings, seed: -0, variant: -0 }), generateCorridorScenario(settings));
});

const generatorCli = "research/generate-scenario-cli.mjs";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const runGenerator = (...args) => spawnSync(process.execPath, [generatorCli, ...args], { encoding: "utf8" });

async function batchDirectory(t) {
  const workspace = process.cwd();
  const root = await mkdtemp(join(workspace, ".junction-sweep-"));
  assert.equal(dirname(root), workspace);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("mountain parking rain and fog replay keeps delayed readings aligned with capture truth", async t => {
  const directory = await batchDirectory(t);
  const destination = join(directory, "sensor-case");
  const settings = { family: "mountain-parking-surge", seed: 42, variant: 3 };
  const exported = runGenerator(settings.family, destination, "--seed", "42", "--variant", "3", "--rain-fog-sensors");
  assert.equal(exported.status, 0, exported.stderr);
  const scenario = await loadCorridorScenario(exported.stdout.trim());
  const authored = generateCorridorScenario({ ...settings, rainFogSensors: true });
  assert.deepEqual(scenario.arrivals, generateCorridorScenario(settings).arrivals);
  assert.deepEqual(scenario.range_sensors, authored.range_sensors);
  assert.deepEqual(scenario.manifest.generation, authored.manifest.generation);
  const scene = sceneMessage(scenario);
  const weather = compileWeather(scenario.weather);
  const definitions = new Map(scene.range_sensors.sensors.map(row => [row.id, row]));
  const reference = compileRangeSensors({ ...scene.range_sensors,
    sensors: scene.range_sensors.sensors.map(row => ({ ...row, latency_ticks: 0 })) });
  const pending = new Map();
  const watch = new SensorWatch();
  const visited = new Set(), parked = new Set(), completed = new Set();
  let fog = 0, rain = 0, hard = 0, deliveries = 0, parkingGaps = 0, afterExit = 0, displayed = 0, timeline = 0;
  const host = scenario.manifest.generation.parameters.rain_fog_sensors.mount_agent_id;
  let leftParking = false;
  const duration = scenario.manifest.duration_ticks;
  const key = row => `${row.sensor_id}:${row.tick}`;
  function checkFrame({ observation, events }) {
    const { tick, agents } = observation;
    for (const event of events) {
      if (event.type === "despawn") completed.add(event.agent_id);
      if (event.type === "parking_parked") parked.add(event.agent_id);
      if (event.type === "parking_exit") {
        parked.delete(event.agent_id);
        if (event.agent_id === host) leftParking = true;
      }
    }
    const actor = agents.find(row => row.id === host);
    for (const { available_tick, available_time_ns, ...reading } of reference.sample(observation, weather)) {
      const delay = definitions.get(reading.sensor_id).latency_ticks;
      if (reading.tick + delay <= duration) pending.set(key(reading), reading);
      if (reading.mount_agent_id !== host) continue;
      if (actor) {
        assert(reading.pose);
        if (actor.lane_id) visited.add(actor.lane_id);
        if (leftParking) afterExit++;
      } else {
        assert.equal(reading.status, "mount_unavailable");
        if (parked.has(host)) parkingGaps++;
      }
    }
    for (const { available_tick, available_time_ns, ...reading } of observation.range_measurements ?? []) {
      assert.equal(available_tick, tick);
      assert.equal(available_time_ns, observation.time_ns);
      assert.equal(reading.tick + definitions.get(reading.sensor_id).latency_ticks, available_tick);
      assert.deepEqual(reading, pending.get(key(reading)));
      pending.delete(key(reading));
      deliveries++;
      for (const point of reading.points ?? []) if (point.return_kind === "fog_backscatter") fog++;
      for (const echo of reading.detections ?? []) {
        if (echo.return_kind === "rain_clutter") rain++;
        if (echo.return_kind === "hard_target") hard++;
      }
    }
    const points = measurementPoints(scene, observation);
    assert(points.every(row => row.position.every(Number.isFinite)));
    displayed += points.length;
    for (const item of watch.update(observation, tick)) if (item.raw?.sensor_id) {
      assert.equal(item.raw.available_tick, tick);
      assert.equal(item.tick, tick);
      assert(item.raw.capture_tick < item.tick);
      timeline++;
    }
  }
  const world = new CorridorWorld();
  checkFrame(initialFrame(world.reset(scenario)));
  for (let tick = 1; tick <= duration; tick++) checkFrame(frameMessage(world.step()));
  assert.equal(pending.size, 0);
  assert.equal(completed.size, scenario.arrivals.length);
  assert(["bridge", "rural", "tunnel", "mountain-parking-entry", "mountain-parking-exit"].every(lane => visited.has(lane)),
    JSON.stringify([...visited]));
  assert(fog > 0 && rain > 0 && hard > 0 && parkingGaps > 0 && afterExit > 0 && displayed > 0 && timeline > 0,
    JSON.stringify({ fog, rain, hard, parkingGaps, afterExit, displayed, timeline }));
  t.diagnostic(JSON.stringify({ trips: completed.size, deliveries, fog, rain, hard, parkingGaps, afterExit, timeline }));
});

test("batch export carries reproducible per-case replay provenance", async t => {
  const root = await batchDirectory(t);
  const args = ["--seed", "42", "--variant", "3", "--seed-count", "2", "--variant-count", "2"];
  const first = runGenerator("crosswalk-weather", join(root, "one"), ...args);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout.trim(), join(root, "one", "batch.json"));
  const second = runGenerator("crosswalk-weather", join(root, "two"), ...args);
  assert.equal(second.status, 0, second.stderr);
  const bytes = await readFile(first.stdout.trim());
  assert.deepEqual(await readFile(second.stdout.trim()), bytes);
  const report = JSON.parse(bytes);
  assert.deepEqual(report.cases.map(item => [item.generation.seed, item.generation.variant]), [[42, 3], [42, 4], [43, 3], [43, 4]]);
  assert.equal(report.version, GENERATOR_VERSION);
  assert.equal(new Set(report.cases.map(item => item.replay_sha256)).size, 4);
  for (const item of report.cases) {
    assert.equal(item.status, "accepted");
    assert.equal(item.expected_agents, item.completed_agents);
    const manifestPath = join(root, "one", item.manifest);
    const loaded = await loadCorridorScenario(manifestPath);
    assert.equal(item.final_tick, loaded.manifest.duration_ticks);
    assert.equal(item.scenario_id, loaded.manifest.scenario_id);
    assert.deepEqual(item.generation, loaded.manifest.generation);
    assert.equal(item.scenario_sha256, digest(JSON.stringify(loaded)));
  }
  const replay = spawnSync(process.execPath, ["research/corridor-cli.mjs", join(root, "one", report.cases[0].manifest)],
    { maxBuffer: 32 * 1024 * 1024 });
  assert.equal(replay.status, 0, replay.stderr?.toString());
  // The CLI stream carries protocol-1 signals_delta frames; the recorded hash covers the full per-frame signals, so expand before hashing.
  const expanded = expandSignalDeltas(replay.stdout.toString().trimEnd().split("\n").map(line => JSON.parse(line)));
  assert.equal(report.cases[0].replay_sha256, digest(expanded.map(record => JSON.stringify(record) + "\n").join("")));
});

test("invalid sweeps and existing destinations preserve the output area", async t => {
  const root = await batchDirectory(t);
  const output = join(root, "sweep");
  for (const args of [["--seed", "42", "--seed-count", "0"],
    ["--seed", "9007199254740991", "--seed-count", "2"],
    ["--seed", "42", "--variant", "9007199254740991", "--variant-count", "2"],
    ["--seed", "42", "--variant-count", "2", "--variant-count", "3"]]) {
    const invalid = runGenerator("crosswalk-weather", output, ...args);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /seed-count|variant-count/i);
  }
  assert.deepEqual(await readdir(root), []);
  await mkdir(output);
  await writeFile(join(output, "existing.txt"), "keep");
  const duplicate = runGenerator("crosswalk-weather", output, "--seed", "42", "--variant-count", "1");
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /already exists/i);
  assert.deepEqual(await readdir(output), ["existing.txt"]);
  assert.equal(await readFile(join(output, "existing.txt"), "utf8"), "keep");
});

test("the generated mountain scenario can export through the Studio package convention", async t => {
  const root = await batchDirectory(t);
  const args = ["mountain-parking-surge", "--seed", "42", "--variant", "3"];
  const positionally = runGenerator(...args, join(root, "standard"));
  const withFlag = runGenerator(...args, "--export", join(root, "studio"));
  assert.equal(positionally.status, 0, positionally.stderr);
  assert.equal(withFlag.status, 0, withFlag.stderr);
  assert.deepEqual(await loadCorridorScenario(positionally.stdout.trim()), await loadCorridorScenario(withFlag.stdout.trim()));
  const ambiguous = runGenerator(...args, join(root, "ambiguous"), "--export", join(root, "also-ambiguous"));
  assert.notEqual(ambiguous.status, 0);
  assert.deepEqual((await readdir(root)).sort(), ["standard", "studio"]);
});

test("batch acceptance rejects a structurally valid case with unfinished demand", () => {
  const scenario = generateCorridorScenario({ family: "crosswalk-weather", seed: 42, variant: 3 });
  const late = { ...scenario.arrivals.at(-1), tick: scenario.manifest.duration_ticks };
  scenario.arrivals = [late];
  scenario.pedestrians = [];
  const result = generator.auditGeneratedCorridor(scenario);
  assert.equal(result.status, "rejected");
  assert.equal(result.expected_agents, 1);
  assert.equal(result.completed_agents, 0);
  assert.deepEqual(result.missing_completion_ids, [late.id]);
  assert.match(result.replay_sha256, /^[0-9a-f]{64}$/);
});
