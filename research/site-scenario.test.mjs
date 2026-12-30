import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import { observedRefugeState } from "../studio/js/sources/common.js";
import { ReplaySource } from "../studio/js/sources/replay.js";
import { createMixedCorridor, createTunnelClosureScenario } from "./corridor-example.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint, loadCorridorScenario } from "./corridor-world.mjs";
import { compileWeather } from "./corridor-weather.mjs";
import { compileRangeSensors } from "./range-sensors.mjs";
import { createLaneNetwork } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { createApproximateSiteScenario, planSiteScenario, previewSiteScenario } from "./site-scenario.mjs";
import { selectSite } from "./site-selection.mjs";
import { expandSignalCycles } from "./signal-timeline.mjs";
import { readReplayFrames } from "./view-replay.mjs";

const cli = "research/site-scenario-cli.mjs";
const cases = [
  // The unrouted case takes the longest route. Since the signal nodes of the A05 junction are one junction (2026-12-23) the way through
  // it is a little shorter, and the flyover of 春日路 is the longest (316.1 m; through the junction it was 317.4 m).
  // Ways and class order of the default routes of A05 and Chicago changed 2026-12-24: lane ends moved back before the
  // crossings (site-crossings.mjs), and the default route is the one whose lanes come nearest the chosen point.
  { fixture: "place-a05", coords: "25.006206,121.312167", ways: [585342607, 585342608, 1383215139], classes: ["bridge", "road"], sourceRecord: true },
  { fixture: "place-a05-walk", coords: "25.006206,121.312167", ways: [], classes: ["bridge", "road"], sourceRecord: true,
    walking: ["osm-walk:1217041440:1:boundary:0", "osm-walk:9282349852"] },
  { fixture: "place-a05-walk", coords: "25.006206,121.312167", ways: [1292032199], classes: ["road"], sourceRecord: true,
    walking: ["osm-walk:11449390620", "osm-walk:11436955277"], walkCrossing: 953898188,
    route: ["osm:1292032199:0:0:forward:0", "osm:1292032199:1:0:forward:0"] },
  { fixture: "place-bridge-tunnel", coords: "24.2203678,121.689306", ways: [1238863925, 395300460, 762302547], classes: ["tunnel", "bridge", "road"] },
  { fixture: "place-bridge-tunnel", coords: "24.2203678,121.689306", ways: [1238863925, 395300460, 762302547],
    classes: ["tunnel", "bridge", "road"], verticalProfile: true },
  { fixture: "place-london-bloomsbury", coords: "51.5238,-0.1295", ways: [17513383, 1007519984],
    classes: ["road"], sourceRecord: true, drivingSide: "left", halfSize: 80, speedMps: 8.9408, giveWayNode: 185620618,
    route: ["osm:17513383:0:0:forward:0", "osm:3241842:0:0:forward:0"] },
  { fixture: "place-london-bloomsbury", coords: "51.5241,-0.1285", ways: [237413929, 306452416],
    classes: ["road"], sourceRecord: true, drivingSide: "left", halfSize: 90, speedMps: 8.9408, viaRelation: 3958081 },
  // Way 40286227, not 1043311799: all three lanes of Hammersmith Bridge Road now continue lane by lane through the merged
  // junction (two of them ended there), and the route from the third one scores highest.
  // And 1043311799 (King Street) again since the roads' bends are rounded (site-geometry.mjs smoothBends): the default route
  // is the best scored one, and the score reads the lanes' shapes (the scores of the two were not compared).
  { fixture: "place-london-hammersmith", coords: "51.4927889,-0.2248026", ways: [40286225, 1043311799],
    classes: ["road"], sourceRecord: true, drivingSide: "left", halfSize: 80, speedMps: 8.9408, turnLanes: true },
  { fixture: "place-chicago-pilsen", coords: "41.8560622,-87.6612638", ways: [56393514],
    classes: ["road"], sourceRecord: true, halfSize: 65, allWayNode: 261148970 },
  { fixture: "place-oxford-the-plain", coords: "51.7500,-1.2440", ways: [2898389, 1365811034, 89477744],
    classes: ["road"], sourceRecord: true, drivingSide: "left", halfSize: 100, speedMps: 8.9408,
    roundaboutNode: 12648261509, route: ["osm:2898389:0:0:forward:0", "osm:89477744:0:0:forward:0"] },
];

function run(location, args) {
  return spawnSync(process.execPath, [cli, location, ...args], { encoding: "utf8" });
}

test("cyclic signals and sampled protocol-1 replays preserve signal bounds and event frames", async t => {
  const root = await mkdtemp(join(process.cwd(), ".junction-site-replay-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scene = createTunnelClosureScenario(false);
  scene.manifest.duration_ticks = 23;
  delete scene.manifest.closed_loop.experiment;
  delete scene.closures;
  scene.arrivals = scene.arrivals.slice(0, 1);
  const signalCycles = { format: "red-green-cycle-v1", groups: [
    { signal_group_id: "portal", cycle_ticks: 10, green_from_tick: 2, green_until_tick: 4, source: "synthetic" },
  ] };
  scene.signalIntervals = expandSignalCycles(signalCycles, scene.manifest.duration_ticks);
  const legacy = await writeCorridorPackage(scene, join(root, "intervals"));
  const compact = await writeCorridorPackage({ ...scene, signalCycles }, join(root, "cycles"));
  assert.deepEqual(JSON.parse(await readFile(join(root, "cycles", "signals.json"), "utf8")), signalCycles);

  const readFrames = async (executable, args) => {
    const result = spawnSync(executable, args, { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return Array.fromAsync(readReplayFrames(Readable.from([result.stdout])), ({ frame }) => frame);
  };
  const launchers = [[process.execPath, ["research/corridor-cli.mjs"]]];
  if (process.env.JUNCTION_CORE_CLI) launchers.push([process.env.JUNCTION_CORE_CLI, []]);
  for (const [executable, args] of launchers) {
    const full = await readFrames(executable, [...args, legacy]);
    assert.deepEqual(await readFrames(executable, [...args, compact]), full);
    const sampled = await readFrames(executable, [...args, compact, "--record-stride", "7"]);
    assert.ok(sampled.length < full.length && sampled.at(-1).done);
    assert.deepEqual(sampled, full.filter(frame => frame.observation.tick % 7 === 0 || frame.events.length || frame.done));
  }
});

test("evaluated turn windows honor via lanes and vehicle exceptions in package replays", async t => {
  const root = await mkdtemp(join(process.cwd(), ".junction-site-turn-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scene = createMixedCorridor();
  scene.manifest.duration_ticks = 900;
  scene.manifest.turn_calendar = { start_time: "2026-12-07T08:59:20+08:00", time_zone: "Asia/Taipei" };
  const { map } = scene;
  const ramp = map.lanes.find(lane => lane.id === "ramp");
  ramp.successors.push("alternate");
  map.lanes.push({ id: "alternate", allowed_types: ["car", "motorcycle"], successors: [],
    centerline_m: [ramp.centerline_m.at(-1), [210, 30, 9]] });
  scene.arrivals = [
    { id: "excepted", tick: 1, type: "car", start_lane_id: "town", end_lane_id: "bridge", desired_mps: 12 },
    { id: "other-origin", tick: 1, type: "motorcycle", start_lane_id: "ramp", end_lane_id: "bridge", desired_mps: 12 },
    { id: "restricted", tick: 31, type: "motorcycle", start_lane_id: "town", end_lane_id: "bridge", desired_mps: 12 },
  ];
  const launchers = [[process.execPath, ["research/corridor-cli.mjs"]]];
  if (process.env.JUNCTION_CORE_CLI) launchers.push([process.env.JUNCTION_CORE_CLI, []]);
  for (const kind of ["no", "only"]) {
    map.route_restrictions = [{ id: "posted", kind, except_types: ["car"],
      lane_groups: [["town"], ["ramp"], [kind === "no" ? "bridge" : "alternate"]],
      calendar: [{ weekdays: 1, from_minute: 420, until_minute: 540 }] }];
    const manifest = await writeCorridorPackage(scene, join(root, kind));
    const loaded = await loadCorridorScenario(manifest);
    const [rule] = loaded.map.route_restrictions;
    assert.deepEqual(rule.active_ticks, [{ tick: 0, until_tick: 400 }]);
    assert.equal(rule.calendar, undefined);
    for (const [executable, args] of launchers) {
      const result = spawnSync(executable, [...args, manifest], { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
      assert.equal(result.status, 0, result.stderr);
      const frames = result.stdout.trim().split("\n").slice(1).map(line => JSON.parse(line));
      const events = frames.flatMap(frame => frame.events);
      const entered = Object.fromEntries(events.filter(event => event.type === "lane_enter" && event.lane_id === "bridge")
        .map(event => [event.agent_id, event.decision_tick]));
      assert.ok(entered.excepted < 400 && entered["other-origin"] < 400 && entered.restricted >= 400,
        JSON.stringify(entered));
      assert.ok(frames.some(({ observation }) => observation.agents.some(agent =>
        agent.id === "restricted" && agent.wait_reason === "turn_restriction")));
      assert.equal(events.filter(event => event.type === "despawn" && event.reason === "route_completed").length, 3);
    }
  }
});

test("site traffic profiles use distinct legal routes and replay a matched temporary closure", async () => {
  const bytes = await readFile("research/fixtures/place-a05/osm.json");
  const { area } = selectSite("25.006206,121.312167", 150);
  const generate = trafficProfile => createApproximateSiteScenario(planSiteScenario(bytes, area, { trafficProfile }),
    { seed: 42, trips: 12 });
  const mixed = generate("mixed");
  const peak = generate("peak");
  const closure = generate("closure");
  assert.deepEqual(mixed, generate("mixed"));
  assert.equal(mixed.manifest.generation.traffic_profile, "mixed");
  assert(new Set(mixed.arrivals.map(row => row.start_lane_id)).size > 1);
  const network = createLaneNetwork(mixed.map);
  for (const { route_lane_ids, type } of mixed.arrivals) assert(network.allowsRoute(route_lane_ids, type));
  assert(peak.arrivals.at(-1).tick < mixed.arrivals.at(-1).tick);
  assert.deepEqual(closure.arrivals, mixed.arrivals);
  assert.notEqual(closure.manifest.scenario_id, mixed.manifest.scenario_id);
  const [event] = closure.closures;
  const world = new CorridorWorld();
  world.reset(closure);
  const seen = new Set();
  const completed = new Set();
  for (let tick = 1; tick <= closure.manifest.duration_ticks && completed.size < 12; tick++) {
    const frame = world.step({});
    for (const row of frame.events) {
      if (row.lane_id === event.lane_id) seen.add(row.type);
      if (row.type === "despawn" && row.reason === "route_completed") completed.add(row.agent_id);
    }
  }
  assert(seen.has("lane_closed"));
  assert(seen.has("lane_reopened"));
  assert.equal(completed.size, 12);
});

test("custom controls set the demand and replay actual collision, occupancy and clearance", async () => {
  const bytes = await readFile("research/fixtures/place-a05/osm.json");
  const { area } = selectSite("25.006206,121.312167", 150);
  const options = { seed: 42, trips: 8, vehiclesPerHour: 1200, motorcyclePercent: 0 };
  const make = (trafficProfile, extra) => createApproximateSiteScenario(planSiteScenario(bytes, area, { trafficProfile }),
    { ...options, ...extra });
  const normal = make("mixed");
  const crashPlan = planSiteScenario(bytes, area, { trafficProfile: "crash" });
  const preview = previewSiteScenario(crashPlan, options);
  const alternate = preview.crash_lanes.find(lane => lane !== preview.crash.lane_id);
  assert.ok(alternate);
  const controls = { clearanceSeconds: 20, crashLaneId: alternate, crashKmh: 18 };
  const selected = previewSiteScenario(crashPlan, { ...options, ...controls });
  assert.equal(selected.crash.lane_id, alternate);
  assert.equal(selected.crash.rear_initial_kmh, 18);
  const unavailable = previewSiteScenario(crashPlan, { ...options, crashLaneId: "missing" });
  assert(unavailable.diagnostics.some(row => row.code === "crash_lane_unavailable" && row.level === "blocking"));
  const crash = make("crash", controls);
  assert.deepEqual(crash, make("crash", controls));
  assert.equal(crash.manifest.generation.crash.lane_id, alternate);
  assert.equal(crash.manifest.generation.crash.rear_initial_kmh, 18);
  assert.deepEqual(crash.arrivals, normal.arrivals);
  assert.deepEqual(normal.arrivals.map(row => row.tick), [40, 70, 100, 130, 160, 190, 220, 250]);
  assert(normal.arrivals.every(row => row.type === "car"));
  assert(make("mixed", { motorcyclePercent: 100 }).arrivals.some(row => row.type === "motorcycle"));
  assert.throws(() => make("mixed", { clearanceSeconds: 20 }), /clearance time requires/i);
  const world = new CorridorWorld();
  world.reset(crash);
  const { lane_id, contact_tick, clearance_tick } = crash.manifest.generation.crash;
  const contacts = [], occupancies = [], clearances = [], completed = [];
  for (const action of crash.actions) {
    for (const event of world.step(action).events) {
      if (event.type === "contact") contacts.push(action.target_tick);
      if (event.type === "vehicle_disabled" && event.blocked_lane_ids.includes(lane_id)) occupancies.push(event.agent_id);
      if (event.type === "vehicle_cleared") clearances.push(action.target_tick);
      if (event.type === "despawn" && event.agent_id.startsWith("site-trip-")) completed.push(event.agent_id);
    }
  }
  assert.deepEqual(contacts, [contact_tick]);
  assert.equal(occupancies.length, 2);
  assert.deepEqual(clearances, [clearance_tick, clearance_tick]);
  assert.equal(clearance_tick - contact_tick, 200);
  assert.equal(completed.length, options.trips);
});

test("Suhua packages carry ambient rain through the bridge and shelter the tunnel through its portal", async t => {
  const root = await mkdtemp(join(process.cwd(), ".junction-site-weather-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const coordinate = "24.2203678,121.689306";
  const pin = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(coordinate)}`;
  const rainfall = { condition: "rain", rain_mm_h: 45, grip_scale: 0.65, visibility_m: 70 };
  const input = join(root, "rain.json");
  await writeFile(input, JSON.stringify(rainfall));
  const options = ["--osm", "research/fixtures/place-bridge-tunnel/osm.json", "--approximate", "--ambient-weather", input];
  const scenarios = [];
  for (const [name, selection, clearance] of [["outside", coordinate], ["geometry", coordinate, "5"], ["pin", pin, "5"]]) {
    const result = run(selection, [...options, ...(clearance ? ["--tunnel-clearance", clearance] : []), "--output", join(root, name)]);
    assert.equal(result.status, 0, result.stderr);
    scenarios.push(await loadCorridorScenario(JSON.parse(result.stdout).manifest));
  }
  const [alwaysRain, sheltered, byPin] = scenarios;
  assert.deepEqual(sheltered, byPin);
  assert.deepEqual(alwaysRain.arrivals, sheltered.arrivals);
  assert.notEqual(alwaysRain.manifest.scenario_id, sheltered.manifest.scenario_id);
  assert.deepEqual(sheltered.weather.ambient, rainfall);
  assert.deepEqual(alwaysRain.weather.volumes, []);
  assert.equal(sheltered.manifest.generation.tunnel_weather.clearance_m, 5);
  const lanes = new Map(sheltered.map.lanes.map(lane => [lane.id, lane]));
  const [tunnel, bridge, openRoad] = sheltered.manifest.generation.route.lane_ids.slice(0, 3).map(id => lanes.get(id));
  const model = compileWeather(sheltered.weather);
  for (const point of tunnel.centerline_m) {
    assert.equal(model.conditionsAt(point, 10).rain_mm_h, 0);
    assert.equal(model.gripAt(point, 10), 1);
  }
  const tunnelSideOfPortal = [0, 0.5, 0.5];
  assert.equal(model.conditionsAt(tunnelSideOfPortal, 10).rain_mm_h, 0);
  assert.equal(model.conditionsAt([0, -0.5, 0.5], 10).rain_mm_h, 45);
  for (const lane of [bridge, openRoad]) for (const point of lane.centerline_m) {
    assert.equal(model.conditionsAt(point, 10).rain_mm_h, 45);
    assert.equal(model.gripAt(point, 10), 0.65);
  }
  const path = [tunnel.centerline_m.at(-1), bridge.centerline_m[0]].map(([x, y, z]) => [x, y, z + 1.5]);
  const rainModel = compileWeather(alwaysRain.weather);
  const dryRay = model.opticalTransmission(...path, 10);
  const wetRay = rainModel.opticalTransmission(...path, 10);
  assert(wetRay < dryRay && dryRay < 1);
  assert(model.rainExposure(...path, 10)[0].distance_m < rainModel.rainExposure(...path, 10)[0].distance_m);
  const [[x, y, z], [tx, ty, tz]] = path;
  const yaw_rad = Math.atan2(ty - y, tx - x);
  const pitch_rad = Math.atan2(tz - z, Math.hypot(tx - x, ty - y));
  const pose = { position_m: path[0], yaw_rad, pitch_rad, period_ticks: 1, range_m: 20 };
  const sensors = compileRangeSensors({ sensors: [
    { id: "lidar", type: "lidar", ...pose, azimuths_rad: [0] },
    { id: "radar", type: "radar", ...pose, rain_attenuation: { frequency_ghz: 77 } },
  ] });
  const probe = { tick: 10, time_ns: 1_000_000_000, agents: [{ id: "bridge-target", type: "car", valid: true,
    position_m: [tx, ty, tz - 0.8], yaw_rad, velocity_mps: [0, 0, 0], length_m: 2, width_m: 1.5, height_m: 1.6 }] };
  const [[dryLidar, dryRadar], [wetLidar, wetRadar], [clearLidar, clearRadar]] =
    [model, rainModel, compileWeather()].map(environment => sensors.sample(probe, environment));
  assert(wetLidar.points[0].intensity < dryLidar.points[0].intensity && dryLidar.points[0].intensity < clearLidar.points[0].intensity);
  assert(clearRadar.detections[0].rain_attenuation_db < dryRadar.detections[0].rain_attenuation_db &&
    dryRadar.detections[0].rain_attenuation_db < wetRadar.detections[0].rain_attenuation_db);
  const invalid = run("25.006206,121.312167", ["--osm", "research/fixtures/place-a05/osm.json", "--approximate",
    "--tunnel-clearance", "5", "--output", join(root, "unsupported")]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /no drivable tunnel/);
});

for (const { fixture, coords, ways, classes, sourceRecord, drivingSide, halfSize, speedMps, viaRelation, turnLanes,
  route, walking, walkCrossing, giveWayNode, allWayNode, roundaboutNode, verticalProfile } of cases) {
  const label = viaRelation ? `${fixture} with a via-way restriction` : walkCrossing ? `${fixture} with a zebra` :
    verticalProfile ? `${fixture} with vertical profiles` : fixture;
  test(`coordinate and Google Maps imports build the same driveable offline package for ${label}`, async t => {
    const root = await mkdtemp(join(process.cwd(), ".junction-site-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const data = `research/fixtures/${fixture}`;
    const inputs = ["--osm", `${data}/osm.json`, ...(sourceRecord ? ["--source-record", `${data}/sources.json`] : []),
      ...(drivingSide ? ["--driving-side", drivingSide] : []), ...(halfSize ? ["--half-size", String(halfSize)] : []),
      ...(route ? ["--route-from", route[0], "--route-to", route[1]] : []),
      ...(verticalProfile ? ["--vertical-profiles", `${data}/vertical-profiles-synthetic.json`] : []),
      ...(walkCrossing ? ["--walk-crossing", String(walkCrossing)] : []),
      ...(walking ? ["--walk-from", walking[0], "--walk-to", walking[1]] : [])];
    const endpoint = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(coords)}`;
    const coordinate = run(coords, [...inputs, "--approximate", "--output", join(root, "coords")]);
    const mapsLink = run(endpoint, [...inputs, "--approximate", "--output", join(root, "pin")]);
    for (const process of [coordinate, mapsLink]) assert.equal(process.status, 0, process.stderr);
    const info = JSON.parse(coordinate.stdout);
    assert.deepEqual(info.selection.area, JSON.parse(mapsLink.stdout).selection.area);
    assert(info.source.snapshot_time);
    assert(info.source.source_url.startsWith("https://api.openstreetmap.org/"));
    assert.deepEqual(info.route.road_classes, classes);
    if (speedMps !== undefined) assert(Math.abs(info.route.desired_mps - speedMps) < 1e-9);
    for (const way of ways) assert(info.route.source_way_ids.includes(way), String(way));
    const files = await readdir(join(root, "coords"));
    assert.deepEqual(files, await readdir(join(root, "pin")));
    for (const file of files) assert.deepEqual(await readFile(join(root, "coords", file)), await readFile(join(root, "pin", file)));
    const scene = await loadCorridorScenario(info.manifest);
    if (walking) {
      assert.equal(scene.map.pedestrian_network.links.length, walkCrossing ? 292 : 290);
      assert.equal(info.walking.link_ids.length, walkCrossing ? 3 : 6);
      assert.deepEqual(scene.manifest.generation.walking, info.walking);
      assert(info.diagnostics.some(row => row.code === "osm_pedestrian_crossing_unbound"));
    }
    if (walkCrossing) {
      const [crossing] = scene.map.crosswalks;
      assert.equal(crossing.source_osm_way_id, walkCrossing);
      const conflicting = new Set(crossing.conflict_movement_ids);
      assert.equal(conflicting.size, 2);
      const world = new CorridorWorld();
      const timings = [false, true].map(withWalker => {
        world.reset(withWalker ? scene : { ...scene, pedestrians: [] });
        let step, firstCar, entered, exited;
        do {
          step = world.step();
          for (const event of step.events) {
            if (event.type === "pedestrian_crosswalk_enter") entered = event.tick;
            if (event.type === "pedestrian_crosswalk_exit") exited = event.tick;
            if (event.type === "movement_enter" && conflicting.has(event.movement_id)) firstCar ??= event.tick;
          }
        } while (!step.done);
        return { firstCar, entered, exited };
      });
      assert(timings[1].entered < timings[0].firstCar && timings[0].firstCar < timings[1].exited);
      assert(timings[1].exited < timings[1].firstCar);
      const noBinding = run(coords, ["--osm", `${data}/osm.json`, "--walk-from", walking[0], "--walk-to", walking[1]]);
      assert.notEqual(noBinding.status, 0);
      assert.match(noBinding.stderr, /No connected pedestrian route/);
    }
    assert.equal(scene.manifest.generation.driving_side, drivingSide ?? "right");
    assert.equal(scene.map.import_metadata.driving_side, drivingSide ?? "right");
    if (viaRelation) {
      const rule = scene.map.route_restrictions.find(row => row.source_relation_id === viaRelation);
      const ids = rule.lane_groups.map(group => group[0]);
      const network = createLaneNetwork(scene.map);
      assert(network.allowsRoute(ids.slice(0, 2), "car"));
      assert(network.allowsRoute(ids.slice(1), "car"));
      assert(!network.allowsRoute(ids, "car"));
    }
    if (turnLanes) {
      const roads = new Map(scene.map.lanes.map(lane => [lane.id, lane]));
      const marked = scene.map.lanes.filter(lane => lane.source_way_id === 40286225 && lane.source_osm_turn);
      assert.deepEqual(marked.map(lane => [lane.source_lane_index, lane.source_osm_turn.indications,
        lane.successors.map(id => [roads.get(id).source_name, roads.get(id).source_lane_index])]), [
        [0, ["left"], [["King Street", 0]]], [1, ["left"], [["King Street", 0]]],
        [2, ["slight_right"], [["Hammersmith Broadway", 0]]], [3, ["slight_right"], [["Hammersmith Broadway", 1]]],
      ]);
    }
    const allWayMovements = new Set();
    if (allWayNode !== undefined) {
      const group = scene.map.all_way_stops.find(row => row.source_osm_sign.node_id === allWayNode);
      for (const id of group.movement_ids) allWayMovements.add(id);
      assert.equal(new Set(scene.map.movements.filter(row => allWayMovements.has(row.id)).map(row => row.incoming_lane_id)).size, 4);
      assert(!scene.map.signal_groups.some(row => row.source_node_id === allWayNode));
    }
    const ringControl = roundaboutNode === undefined ? undefined : scene.map.yield_rules.find(row =>
      row.source_osm_roundabout?.node_id === roundaboutNode);
    if (roundaboutNode !== undefined) {
      assert(ringControl);
      assert(!scene.map.signal_groups.some(row => row.source_node_id === roundaboutNode));
      assert.deepEqual(info.diagnostics.filter(row => row.code === "osm_roundabout_entry_unresolved"), []);
      const movements = new Map(scene.map.movements.map(row => [row.id, row]));
      const entering = movements.get(ringControl.movement_id);
      const circulating = movements.get(ringControl.priority_movement_ids[0]);
      assert.equal(entering.outgoing_lane_id, circulating.outgoing_lane_id);
      const build = compileRoutes(scene.map);
      // As far short of the end of an approach as asked, or as far as the lane lets a whole car stand: a roundabout's approaches can be short.
      const carLength = corridorVehicleFootprint("car").length_m;
      const room = (move, distance) => Math.min(distance, build([move.incoming_lane_id]).length - carLength);
      // the same distance for both, so that with no rule they reach the join together
      const short = Math.min(room(entering, 2.5), room(circulating, 2.5));
      const arrivals = [["entering", entering], ["circulating", circulating]].map(([id, move]) => ({
        id, tick: 1, type: "car", start_lane_id: move.incoming_lane_id, end_lane_id: route[1],
        entry_front_s_m: build([move.incoming_lane_id]).length - short, entry_speed_mps: 6, desired_mps: 6,
      }));
      const movementIds = new Set([entering.id, circulating.id]);
      // The two end in one lane and are declared conflicting. Without the ring rule neither is a controlled movement any more, so
      // the replays without it take that declaration away too.
      assert(entering.conflict_movement_ids?.includes(circulating.id) && circulating.conflict_movement_ids?.includes(entering.id));
      const unpaired = scene.map.movements.map(row => !movementIds.has(row.id) || !row.conflict_movement_ids ? row :
        { ...row, conflict_movement_ids: row.conflict_movement_ids.filter(id => !movementIds.has(id)) });
      function replayPair(yieldRules, requests = arrivals, behaviour) {
        const world = new CorridorWorld();
        const replayed = { ...scene, arrivals: requests, map: { ...scene.map, yield_rules: yieldRules,
          ...(!yieldRules.includes(ringControl) && { movements: unpaired }) } };
        if (behaviour) replayed.manifest = { ...scene.manifest, closed_loop: { ...scene.manifest.closed_loop, behaviour_legacy: behaviour } };
        world.reset(replayed);
        const passes = new Map();
        const completed = new Set();
        const events = [];
        let step;
        do {
          step = world.step();
          events.push(...step.events);
          for (const event of step.events) {
            if (event.type === "movement_enter" && movementIds.has(event.movement_id)) passes.set(event.agent_id, event.tick);
            if (event.type === "despawn" && event.reason === "route_completed") completed.add(event.agent_id);
          }
        } while (!step.done);
        assert.deepEqual(completed, new Set(["circulating", "entering"]));
        assert.equal(passes.size, 2);
        passes.events = events;
        return passes;
      }
      const controlled = replayPair(scene.map.yield_rules);
      assert(controlled.get("circulating") < controlled.get("entering"));
      const noRule = scene.map.yield_rules.filter(row => row !== ringControl);
      // pre-g27: with no ring rule both pass the join in the same tick (the legacy engine does not detect the body overlap)
      const uncontrolled = replayPair(noRule, arrivals, "pre-g27");
      assert.equal(uncontrolled.get("circulating"), uncontrolled.get("entering"));
      // (g27-1b), rulings 1b-AM, 1b-AP, 1b-AQ and 1b-AR: an entry into a shared segment with no yield or priority rule is a bare seam, so the two enter one after the other, first come first
      // served and the lower id first (the cars come in at 3 m/s, from where each can still stop before the join: at 6 m/s and 2.5 m from it neither can, and a model collision is then
      // unavoidable), with no contact, no incident and no model overrun
      const slow = arrivals.map(row => ({ ...row, entry_speed_mps: 3,
        entry_front_s_m: Math.max(corridorVehicleFootprint("car").length_m, build([row.start_lane_id]).length - 6) }));
      const serialized = replayPair(noRule, slow, "off");
      assert(serialized.get("circulating") < serialized.get("entering"), JSON.stringify([...serialized]));
      for (const type of ["vehicle_contact", "road_incident_applied", "queue_overrun", "conflict_overrun", "path_overrun", "merge_overrun", "safety_brake"]) {
        assert.equal(serialized.events.filter(event => event.type === type).length, 0, type);
      }
      const priorRingLane = "osm:112664000:0:0:forward:0";
      const upstream = [
        { ...arrivals[0], entry_front_s_m: build([entering.incoming_lane_id]).length - 1 },
        { ...arrivals[1], start_lane_id: priorRingLane, entry_front_s_m: build([priorRingLane]).length - 3 },
      ];
      const forecast = replayPair(scene.map.yield_rules, upstream);
      assert(forecast.get("circulating") < forecast.get("entering"));
      const nextOnly = scene.map.yield_rules.map(({ priority_lookahead_mode, ...row }) => row);
      const immediate = replayPair(nextOnly, upstream);
      assert(immediate.get("entering") < immediate.get("circulating"));

      const narrowingNode = 1049868519;
      const splitNode = 213405;
      assert(!scene.map.signal_groups.some(row => [narrowingNode, splitNode].includes(row.source_node_id)));
      const narrowing = scene.map.yield_rules.find(row => row.source_osm_roundabout?.node_id === narrowingNode);
      assert(narrowing);
      const priority = narrowing.priority_movement_ids.map(id => movements.get(id));
      assert.deepEqual(priority.map(move => move.incoming_lane_id).sort(),
        ["osm:31118435:0:0:forward:0", "osm:31118435:0:0:forward:1"]);
      assert.equal(new Set([...priority, movements.get(narrowing.movement_id)].map(move => move.outgoing_lane_id)).size, 1);
      assert(priority.every(move => priority.filter(other => other !== move).every(other => move.conflict_movement_ids.includes(other.id))));
      // G27 1b Task 7C (the roundabout fixture precedent, ruling 1b-AO controller decision Q2): the cars are admitted further upstream, so each can still stop before the seam it shares
      // (at 5 m/s with 4 m/s^2 braking that is 3.1 m; they stood 2 m before it, so no braking could resolve the merge, and the two ring cars overran each other's path region in "off").
      // The ring cars stand 10 m (ring-left) and 5 m (ring-right) before the seam, the entering car 6 m, at the same 5 m/s; every assertion below is unchanged.
      const upstream_m = { entry: 6, "ring-left": 10, "ring-right": 5 };
      const traffic = [["entry", movements.get(narrowing.movement_id)], ["ring-left", priority[0]], ["ring-right", priority[1]]]
        .map(([id, move]) => {
          // on a lane too short for that, nearer the seam and slow enough to still stop before it at 4 m/s^2
          const before = room(move, upstream_m[id]), speed = before < upstream_m[id] ? Math.min(5, Math.floor(Math.sqrt(8 * before))) : 5;
          return { id, tick: 1, type: "car", start_lane_id: move.incoming_lane_id, end_lane_id: route[1],
            entry_front_s_m: build([move.incoming_lane_id]).length - before, entry_speed_mps: speed, desired_mps: speed };
        });
      const world = new CorridorWorld();
      world.reset({ ...scene, arrivals: traffic });
      const joins = [];
      const finished = new Set();
      let step;
      do {
        step = world.step();
        for (const event of step.events) {
          if (event.type === "movement_enter" && movements.get(event.movement_id)?.source_node_id === narrowingNode) joins.push(event);
          if (event.type === "despawn" && event.reason === "route_completed") finished.add(event.agent_id);
        }
      } while (!step.done);
      assert.deepEqual(new Set(joins.slice(0, 2).map(event => event.agent_id)), new Set(["ring-left", "ring-right"]));
      assert.equal(joins[2]?.agent_id, "entry");
      assert(joins.every((event, index) => index === 0 || event.tick > joins[index - 1].tick));
      assert.deepEqual(finished, new Set(traffic.map(row => row.id)));
    }
    assert.equal(scene.map.import_metadata.field_controls_verified, false);
    if (fixture === "place-a05") assert(info.diagnostics.some(row => row.code === "traffic_signals_without_timing"));
    if (fixture === "place-bridge-tunnel") {
      // The place's own record (place-heights.test.mjs), unless another is given.
      assert(!info.diagnostics.some(row => row.code === "estimated_vertical_profile"));
      assert.equal(info.vertical_profiles.of_place, verticalProfile ? undefined : true);
      const bridges = scene.map.lanes.filter(lane => lane.source_way_id === 395300460);
      const underpass = scene.map.lanes.find(lane => lane.source_way_id === 1026971790);
      assert(bridges.length > 0 && underpass);
      for (const bridge of bridges) {
        assert(!bridge.successors.includes(underpass.id) && !underpass.successors.includes(bridge.id));
      }
      if (verticalProfile) {
        const sha = createHash("sha256").update(await readFile(`${data}/vertical-profiles-synthetic.json`)).digest("hex");
        assert.equal(scene.manifest.generation.vertical_profile_sha256, sha);
        assert.equal(info.vertical_profiles.sha256, sha);
        assert.equal(info.vertical_profiles.sources[0].basis, "synthetic");
        assert.deepEqual(info.vertical_profiles.applied_way_ids.toSorted(), ways.toSorted());
        const lanes = new Map(scene.map.lanes.map(lane => [lane.id, lane]));
        const [tunnel, bridge, openRoad] = info.route.lane_ids.slice(0, 3).map(id => lanes.get(id));
        assert(tunnel.centerline_m[0][2] > 9 && tunnel.centerline_m[0][2] < 10);
        assert(tunnel.centerline_m.some(point => point[2] === 9));
        assert(tunnel.centerline_m.some(point => point[2] > 8 && point[2] < 9));
        assert(Math.abs(tunnel.centerline_m.at(-1)[2] - bridge.centerline_m[0][2]) < 0.2);
        assert(Math.abs(bridge.centerline_m.at(-1)[2] - openRoad.centerline_m[0][2]) < 0.3);
        assert(bridge.centerline_m.every(point => point[2] > 7 && point[2] < 8));
        assert(underpass.centerline_m.every(point => point[2] === 0));
        const [[ax, ay, az], [bx, by, bz]] = bridge.centerline_m;
        const ux = bx - ax, uy = by - ay;
        const gaps = underpass.centerline_m.slice(1).flatMap(([dx, dy], i) => {
          const [cx, cy] = underpass.centerline_m[i];
          const vx = dx - cx, vy = dy - cy;
          const determinant = ux * vy - uy * vx;
          const t = ((cx - ax) * vy - (cy - ay) * vx) / determinant;
          const s = ((cx - ax) * uy - (cy - ay) * ux) / determinant;
          return t > 0 && t < 1 && s > 0 && s < 1 ? [az + t * (bz - az)] : [];
        });
        assert.equal(gaps.length, 1);
        assert(gaps[0] > 7 && gaps[0] < 8);
        assert.deepEqual(bridge.vertical_profile_source_ids, ["suhua-test"]);
        assert(info.diagnostics.some(row => row.code === "unprofiled_road_tied_to_vertical_profile" && row.way_id === 925515147));
        const fallback = run(coords, ["--osm", `${data}/osm.json`, "--map"]);
        assert.equal(fallback.status, 0, fallback.stderr);
        assert.deepEqual(info.route.lane_ids, JSON.parse(fallback.stdout).route.lane_ids);
      }
    }
    function replay(scene) {
      const world = new CorridorWorld();
      world.reset(scene);
      const digest = createHash("sha256");
      const tracks = new Set();
      const walkedLinks = new Set();
      const signedPasses = new Set();
      const firstTripWays = new Set();
      const firstTripHeights = [];
      const stopped = new Set();
      const signedMoves = new Set(scene.map.yield_rules?.filter(row =>
        (giveWayNode !== undefined && row.source_osm_sign?.node_id === giveWayNode) || row.movement_id === ringControl?.movement_id)
        .map(row => row.movement_id));
      let step;
      do {
        step = world.step();
        digest.update(JSON.stringify(step) + "\n");
        if (verticalProfile) {
          const actor = step.observation.agents.find(row => row.id === "site-trip-1");
          if (actor) {
            firstTripWays.add(scene.map.lanes.find(lane => lane.id === actor.lane_id)?.source_way_id);
            firstTripHeights.push(actor.position_m[2]);
          }
        }
        if (walking) for (const actor of step.observation.agents) {
          if (actor.id === "site-walk-1" && actor.walk_link_id !== undefined) {
            assert(info.walking.link_ids.includes(actor.walk_link_id));
            walkedLinks.add(actor.walk_link_id);
          }
        }
        for (const event of step.events) {
          if (event.type === "despawn") tracks.add(event.agent_id);
          if (event.type === "yield_pass" && signedMoves.has(event.movement_id)) signedPasses.add(event.agent_id);
          if (event.type === "stop_sign_full_stop" && allWayMovements.has(event.movement_id)) stopped.add(event.agent_id);
        }
      } while (!step.done);
      assert.equal(step.observation.agents.length, 0);
      assert.equal(Object.values(step.observation.pending).reduce((sum, count) => sum + count, 0), 0);
      assert.deepEqual(tracks, new Set([...scene.arrivals, ...(scene.pedestrians ?? [])].map(trip => trip.id)));
      if (walking) assert.equal(walkedLinks.size, info.walking.link_ids.length - Number(Boolean(walkCrossing)));
      if (giveWayNode !== undefined || ringControl) assert.deepEqual(signedPasses, tracks);
      if (allWayNode !== undefined) assert.deepEqual(stopped, tracks);
      if (verticalProfile) {
        assert(ways.every(id => firstTripWays.has(id)));
        assert(firstTripHeights.at(0) > 9 && firstTripHeights.at(-1) < 5);
        assert(firstTripHeights.slice(1).every((z, i) => Math.abs(z - firstTripHeights[i]) < 0.3));
      }
      return digest.digest("hex");
    }
    assert.equal(replay(scene), replay(await loadCorridorScenario(JSON.parse(mapsLink.stdout).manifest)));
  });
}

test("refuses stale or inconsistent site vertical profiles", async t => {
  const root = await mkdtemp(join(process.cwd(), ".junction-site-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = "research/fixtures/place-bridge-tunnel";
  const path = join(root, "vertical.json");
  const original = JSON.parse(await readFile(`${data}/vertical-profiles-synthetic.json`, "utf8"));
  for (const [modify, message] of [
    [record => record.snapshot_sha256 = "0".repeat(64), /does not match the OSM snapshot/],
    [record => record.origin.elevation_m = 1, /does not match the selection origin/],
    [record => record.ways[0].anchors.reverse(), /ordered anchors/],
    [record => record.ways[1].anchors[0].up_m = 9, /Conflicting elevations at OSM node 3049754842/],
  ]) {
    const record = structuredClone(original);
    modify(record);
    await writeFile(path, JSON.stringify(record));
    const result = run("24.2203678,121.689306", ["--osm", `${data}/osm.json`, "--vertical-profiles", path]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  }
});

test("allows preview of an uncovered selection but refuses to export it", () => {
  const inputs = ["--osm", "research/fixtures/place-a05/osm.json", "--half-size", "350"];
  const preview = run(cases[0].coords, inputs);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).can_export_approximate, false);
  assert(JSON.parse(preview.stdout).diagnostics.some(row => row.code === "snapshot_does_not_cover_selection"));
  const rejected = run(cases[0].coords, [...inputs, "--output", "site-output-must-not-be-created", "--approximate"]);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /blocking diagnostics/);
});

test("coordinates a selected A05 signalized zebra with its controlling junction", async t => {
  const root = await mkdtemp(join(process.cwd(), ".junction-site-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const coords = "25.006206,121.312167";
  const data = "research/fixtures/place-a05-walk/osm.json";
  const args = ["--osm", data, "--walk-signal", "953095691:6936369387",
    "--walk-from", "osm-walk:8821710982", "--walk-to", "osm-walk:8821475526",
    "--route-from", "osm:1296958153:1:0:forward:1", "--route-to", "osm:1296958151:1:0:forward:0", "--approximate"];
  const selections = [coords, `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(coords)}`];
  const manifests = selections.map((selection, i) => {
    const out = run(selection, [...args, "--output", join(root, String(i))]);
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout).manifest;
  });
  const files = await readdir(join(root, "0"));
  assert.deepEqual(files, await readdir(join(root, "1")));
  for (const file of files) assert.deepEqual(await readFile(join(root, "0", file)), await readFile(join(root, "1", file)));
  const scene = await loadCorridorScenario(manifests[0]);
  const [crossing] = scene.map.crosswalks;
  assert.equal(crossing.source_osm_way_id, 953095691);
  assert.equal(crossing.source_signal_controller_node_id, 6936369387);
  assert.equal(crossing.conflict_movement_ids.length, 2);
  const controlled = scene.map.signal_groups.filter(group => group.source_node_id === 6936369387);
  const motorGate = controlled.find(group => crossing.conflict_movement_ids.every(id => group.movement_ids.includes(id)));
  assert(motorGate);
  const walk = scene.signalIntervals.find(row => row.signal_group_id === crossing.signal_group_id && row.state === "green");
  assert(walk.tick > 0);
  const motorIds = new Set(controlled.filter(group => group.id !== crossing.signal_group_id).map(group => group.id));
  assert(scene.signalIntervals.filter(row => motorIds.has(row.signal_group_id) && row.state !== "red")
    .every(row => row.until_tick <= walk.tick || row.tick >= walk.until_tick));
  const world = new CorridorWorld();
  const passage = [];
  const completedTrips = new Set();
  world.reset(scene);
  let step;
  do {
    step = world.step();
    for (const event of step.events) {
      if (event.type === "signal_pass" && event.signal_group_id === motorGate.id) passage.push(event.tick);
      if (event.type === "despawn" && event.reason === "route_completed") completedTrips.add(event.agent_id);
    }
  } while (!step.done);
  assert.deepEqual(completedTrips, new Set([...scene.arrivals, ...scene.pedestrians].map(row => row.id)));
  assert.equal(passage.length, scene.arrivals.length);
  assert(passage[0] < walk.tick && passage.at(-1) > walk.until_tick);
  assert(passage.every(tick => tick < walk.tick || tick >= walk.until_tick));

  const lanes = new Map(scene.map.lanes.map(lane => [lane.id, lane]));
  const probe = scene.map.movements.filter(movement => crossing.conflict_movement_ids.includes(movement.id))
    .find(movement => lanes.get(movement.outgoing_lane_id).source_end_node === 6936369387);
  assert(probe);
  const build = compileRoutes(scene.map);
  world.reset({ ...scene, arrivals: [{ id: "probe", type: "car", tick: walk.tick + 1,
    start_lane_id: probe.incoming_lane_id, end_lane_id: probe.outgoing_lane_id,
    entry_front_s_m: build([probe.incoming_lane_id]).length - 3, desired_mps: 5 }] });
  let waiting, entered, exited, passed;
  const completed = new Set();
  do {
    step = world.step();
    if (step.observation.agents.some(actor => actor.id === "site-walk-1" && actor.wait_reason === "crosswalk_entry")) {
      waiting ??= step.observation.tick;
    }
    for (const event of step.events) {
      if (event.type === "pedestrian_crosswalk_enter") entered = event.tick;
      if (event.type === "pedestrian_crosswalk_exit") exited = event.tick;
      if (event.type === "signal_pass" && event.movement_id === probe.id) passed = event.tick;
      if (event.type === "despawn" && event.reason === "route_completed") completed.add(event.agent_id);
    }
  } while (!step.done);
  assert(waiting < walk.tick && entered >= walk.tick && entered <= walk.tick + 1 && exited > walk.until_tick && passed > exited,
    JSON.stringify({ waiting, entered, exited, passed, walk }));
  assert.deepEqual(completed, new Set(["site-walk-1", "probe"]));
  const invalid = run(coords, ["--osm", data, "--walk-signal", "953095691:6936369393"]);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /directly connected signalized junction/);
});

test("imports an OSM refuge and holds a walker there until the second roadway is released", async () => {
  const bytes = await readFile(new URL("./fixtures/site-refuge-synthetic.json", import.meta.url));
  const { area } = selectSite("0,0", 100);
  const settings = {
    walkCrossings: [91], walkSignals: new Map([[93, 5]]),
    walkingEndpoints: { start: "osm-walk:11", end: "osm-walk:17" },
    endpoints: { start: "osm:81:0:0:forward:0", end: "osm:81:2:0:forward:0" },
  };
  const plan = planSiteScenario(bytes, area, settings);
  const refuge = "osm-refuge:92";
  const links = plan.map.pedestrian_network.links.filter(link => link.refuge_id === refuge);
  assert.equal(links.length, 4);
  assert.deepEqual(plan.walking.link_ids.filter(id => links.some(link => link.id === id)),
    ["osm-walk:92:0:forward", "osm-walk:92:1:forward"]);
  const scene = createApproximateSiteScenario(plan);
  const [first, second] = scene.map.crosswalks;
  assert.deepEqual(first.conflict_movement_ids, ["join:osm:80:0:0:forward:0>osm:80:1:0:forward:0"]);
  assert.deepEqual(second.conflict_movement_ids, ["join:osm:81:1:0:forward:0>osm:81:2:0:forward:0"]);
  const world = new CorridorWorld();
  const { incoming_lane_id: approach, outgoing_lane_id: departure } = scene.map.movements.find(
    move => move.id === first.conflict_movement_ids[0]);
  world.reset({ ...scene, arrivals: [...scene.arrivals, { id: "other-road", type: "car", tick: 120,
    start_lane_id: approach, end_lane_id: departure,
    entry_front_s_m: compileRoutes(scene.map)([approach]).length - 3, desired_mps: 5 }] });
  let step, waiting, walkingOnIsland, vehicleDuringWait;
  const events = [];
  const completed = new Set();
  do {
    step = world.step();
    const walker = step.observation.agents.find(row => row.id === "site-walk-1");
    if (walker?.refuge_id === refuge) {
      if (walker.wait_reason === "crosswalk_entry" && walker.crosswalk_id === second.id) waiting ??= step.observation.tick;
      else if (links.some(link => link.id === walker.walk_link_id)) walkingOnIsland = true;
    }
    for (const event of step.events) {
      if (event.agent_id === "site-walk-1" && event.type.startsWith("pedestrian_crosswalk_")) events.push([event.type, event.crosswalk_id, event.tick]);
      if (event.agent_id === "other-road" && event.type === "movement_enter") vehicleDuringWait = event.tick;
      if (event.type === "despawn" && event.reason === "route_completed") completed.add(event.agent_id);
    }
  } while (!step.done);
  assert.deepEqual(events.map(([type, id]) => [type, id]), [["pedestrian_crosswalk_enter", first.id],
    ["pedestrian_crosswalk_exit", first.id], ["pedestrian_crosswalk_enter", second.id], ["pedestrian_crosswalk_exit", second.id]]);
  assert(walkingOnIsland && events[1][2] < waiting && waiting < vehicleDuringWait && vehicleDuringWait < events[2][2]);
  assert.deepEqual(completed, new Set([...scene.arrivals.map(row => row.id), "other-road", "site-walk-1"]));

  const limited = createApproximateSiteScenario(planSiteScenario(bytes, area, { ...settings, refugeCapacities: new Map([[92, 1]]) }));
  limited.pedestrians.push({ ...limited.pedestrians[0], id: "site-walk-2", tick: 2 });
  Object.assign(limited.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const initial = world.reset(limited);
  const studio = new ReplaySource("capacity");
  studio.ingest(JSON.stringify({ type: "scene", protocol_version: 1, manifest: limited.manifest, map: limited.map }));
  studio.ingest(JSON.stringify({ type: "frame", observation: initial }));
  let still;
  for (let target_tick = 1; target_tick <= 45; target_tick++) {
    const result = world.stepWithTrafficPolicy({ target_tick }, ({ pedestrians }) => pedestrians
      .filter(row => row.agent_id === "site-walk-1" && row.stage === "crossing" && target_tick >= 25)
      .map(({ agent_id }) => ({ agent_id, max_speed_mps: 0 })));
    studio.ingest(JSON.stringify({ type: "frame", ...result.frame }));
    still = result.frame.observation;
  }
  assert.deepEqual(still.agents.find(row => row.id === "site-walk-1").velocity_mps, [0, 0, 0]);
  const waitingWalker = still.agents.find(row => row.id === "site-walk-2");
  assert.equal(waitingWalker.wait_reason, "refuge_full");
  assert.equal(waitingWalker.waiting_refuge_id, refuge);
  studio.time = still.time_ns / 1e9;
  const recorded = observedRefugeState(refuge, studio.sample().observation);
  assert.deepEqual(recorded, { id: refuge, count: 1, capacity: 1, on: [], heading: ["site-walk-1"],
    waiting: ["site-walk-2"], ids: ["site-walk-1"] });

  const unsafe = JSON.parse(bytes);
  unsafe.elements.find(row => row.type === "node" && row.id === 14).lat = -0.00004;
  const unsafeBytes = Buffer.from(JSON.stringify(unsafe));
  const preview = planSiteScenario(unsafeBytes, area);
  assert(preview.diagnostics.some(row => row.code === "osm_pedestrian_refuge_in_motor_envelope" && row.way_id === 92));
  assert(!preview.map.pedestrian_network.links.some(link => link.refuge_id === refuge));
  assert.throws(() => planSiteScenario(unsafeBytes, area, settings), /Missing sidewalk endpoints|No connected pedestrian route/);

  const overlap = JSON.parse(bytes);
  const extraRoad = { type: "way", id: 95, nodes: [18, 19], tags: { highway: "secondary", oneway: "yes", lanes: "1" } };
  // Both refuge endpoints are outside the extra road's envelope, but the segment crosses its centerline.
  overlap.elements.find(row => row.type === "way" && row.id === 92).nodes = [13, 15];
  overlap.elements.push({ type: "node", id: 18, lat: 0, lon: -0.000002 },
    { type: "node", id: 19, lat: 0, lon: 0.000009 }, extraRoad);
  const encoded = () => Buffer.from(JSON.stringify(overlap));
  const atGrade = planSiteScenario(encoded(), area);
  assert(atGrade.diagnostics.some(row => row.code === "osm_pedestrian_refuge_in_motor_envelope" && row.way_id === 92));
  // The layer says the bridge is above the path: an untagged one over nothing but a path is at street level
  // (research/site-road-heights.mjs).
  Object.assign(extraRoad.tags, { bridge: "yes", layer: "1" });
  const separated = planSiteScenario(encoded(), area, settings);
  assert.deepEqual(separated.walking.link_ids, plan.walking.link_ids.filter(id => id !== "osm-walk:92:1:forward"));
});

test("exports an explicit OSM refuge capacity with the same site identity", async t => {
  const root = await mkdtemp(join(process.cwd(), ".junction-site-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const args = ["--half-size", "100", "--osm", "research/fixtures/site-refuge-synthetic.json",
    "--walk-crossing", "91", "--walk-signal", "93:5", "--walk-from", "osm-walk:11", "--walk-to", "osm-walk:17"];
  const preview = run("0,0", [...args, "--refuge-capacity", "92:2", "--approximate", "--output", join(root, "finite")]);
  const baseline = run("0,0", [...args, "--approximate", "--output", join(root, "unbounded")]);
  for (const commands of [preview, baseline]) assert.equal(commands.status, 0, commands.stderr);
  const finite = await loadCorridorScenario(JSON.parse(preview.stdout).manifest);
  const uncapped = await loadCorridorScenario(JSON.parse(baseline.stdout).manifest);
  const expected = [{ id: "osm-refuge:92", capacity: 2 }];
  assert.deepEqual(finite.map.pedestrian_network.refuges, expected);
  assert.deepEqual(finite.manifest.generation.refuges, expected);
  assert.equal(finite.manifest.site_id, uncapped.manifest.site_id);
  assert.notEqual(finite.manifest.scenario_id, uncapped.manifest.scenario_id);
  assert.equal(uncapped.map.pedestrian_network.refuges, undefined);
  for (const [extra, pattern] of [
    [["--refuge-capacity", "92:0"], /--refuge-capacity/],
    [["--refuge-capacity", "999:2"], /Unknown pedestrian refuge osm-refuge:999/],
    [["--refuge-capacity", "92:1", "--refuge-capacity", "92:2"], /unique OSM refuge way IDs/],
  ]) {
    const result = run("0,0", [...args, ...extra]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, pattern);
  }
});

test("A05 divided zebra clears both carriageways in one coordinated pedestrian phase", async t => {
  const root = await mkdtemp(join(process.cwd(), ".junction-site-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const coords = "25.006206,121.312167";
  const input = ["--osm", "research/fixtures/place-a05-walk/osm.json", "--walk-from", "osm-walk:8821858009",
    "--walk-to", "osm-walk:8821710996", "--route-from", "osm:585342608:2:0:forward:1",
    "--route-to", "osm:1383215139:0:0:forward:1"];
  const controls = "953106036:31365445,13084074740";
  const paths = [join(root, "coordinates"), join(root, "link")];
  const manifests = [coords, `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(coords)}`].map((selection, i) => {
    const runResult = run(selection, [...input, "--walk-signal",
      i === 0 ? controls : "953106036:13084074740,31365445", "--approximate", "--output", paths[i]]);
    assert.equal(runResult.status, 0, runResult.stderr);
    return JSON.parse(runResult.stdout).manifest;
  });
  for (const name of await readdir(paths[0])) assert.deepEqual(await readFile(join(paths[0], name)), await readFile(join(paths[1], name)));
  const scene = await loadCorridorScenario(manifests[0]);
  const [crossing] = scene.map.crosswalks;
  const crossingNodes = [8821858719, 12017295257];
  assert.deepEqual(crossing.source_osm_node_ids, crossingNodes);
  assert.deepEqual(crossing.source_signal_controller_node_ids, [31365445, 13084074740]);
  assert(!scene.map.pedestrian_network.links.some(link => link.refuge_id));
  const moves = scene.map.movements.filter(move => crossing.conflict_movement_ids.includes(move.id));
  for (const center of crossingNodes) assert.equal(moves.filter(movement => movement.source_node_id === center).length, 3);
  assert.deepEqual(scene.map.signal_groups.filter(group => group.crossing_role === "motor")
    .map(group => group.source_crossing_node_id).sort((a, b) => a - b), crossingNodes);
  const walk = scene.signalIntervals.find(row => row.signal_group_id === crossing.signal_group_id && row.state === "green");
  const coordinated = new Set(scene.map.signal_groups
    .filter(group => crossing.source_signal_controller_node_ids.includes(group.source_node_id) && group.id !== crossing.signal_group_id)
    .map(group => group.id));
  assert(scene.signalIntervals.filter(row => coordinated.has(row.signal_group_id) && row.state === "green")
    .every(row => row.until_tick <= walk.tick || row.tick >= walk.until_tick));

  const world = new CorridorWorld();
  world.reset(scene);
  let step;
  const completed = new Set();
  do {
    step = world.step();
    for (const event of step.events) if (event.type === "despawn" && event.reason === "route_completed") completed.add(event.agent_id);
  } while (!step.done);
  assert.deepEqual(completed, new Set([...scene.arrivals, ...scene.pedestrians].map(row => row.id)));

  const build = compileRoutes(scene.map);
  const arrivals = crossingNodes.map((center, i) => {
    const { incoming_lane_id: start, outgoing_lane_id: end } = moves.find(move => move.source_node_id === center);
    return { id: `car-${i}`, tick: walk.tick + 1, type: "car", start_lane_id: start, end_lane_id: end,
      // 0.2 m before the end of the incoming lane, but at least one body length in (that lane is short).
      entry_front_s_m: Math.max(build([start]).length - 0.2, corridorVehicleFootprint("car").length_m), desired_mps: 4 };
  });
  world.reset({ ...scene, arrivals });
  const entered = new Map();
  const probeCompletions = new Set();
  let walkEnter, walkExit;
  do {
    step = world.step();
    for (const event of step.events) {
      if (event.type === "pedestrian_crosswalk_enter") walkEnter = event.tick;
      if (event.type === "pedestrian_crosswalk_exit") walkExit = event.tick;
      if (event.type === "movement_enter" && crossing.conflict_movement_ids.includes(event.movement_id)) entered.set(event.agent_id, event.tick);
      if (event.type === "despawn" && event.reason === "route_completed") probeCompletions.add(event.agent_id);
    }
  } while (!step.done);
  assert(walkEnter < walkExit && arrivals.every(car => entered.get(car.id) > walkExit));
  assert.deepEqual(probeCompletions, new Set([...arrivals, ...scene.pedestrians].map(row => row.id)));
  const unbound = run(coords, [...input, "--walk-signal", "953106036:13084074740"]);
  assert.notEqual(unbound.status, 0);
  assert.match(unbound.stderr, /directly connected signalized junction/);
  const duplicate = run(coords, [...input, "--walk-signal", "953106036:31365445,13084074740,31365445"]);
  assert.notEqual(duplicate.status, 0);
  assert.match(duplicate.stderr, /Invalid signal controller list/);
});

// Sources of the numbers: studio/js/country-coarse.js SIGNAL_TIMING.
test("imported signals carry each country's amber, all-red, red with amber and walk clearance, with greens unchanged", async () => {
  // walkIn / walkOut: ticks of red on both sides between traffic and a walk, and between a walk and traffic.
  const taiwan = { redYellow: 0, allRed: 10, yellow: 30, tail: 0, walkIn: 10, walkOut: 0 };
  // Britain: at least 5 s intergreen to a crossing (TSM ch. 6, 6.6.7 with table 6-1), so 2 s of red after the 3 s amber;
  // 1 s all-red after the black-out before red with amber (table 11-1).
  const britain = { redYellow: 20, allRed: 0, yellow: 30, tail: 30, walkIn: 20, walkOut: 10 };
  const usa = { redYellow: 0, allRed: 10, tail: 0, walkIn: 10, walkOut: 0 };
  // The synthetic refuge site has walk and crossing-road signals; moving its origin gives it each country's timing.
  const crossings = { file: "site-refuge-synthetic.json", coords: "0,0", half: 100,
    settings: { walkCrossings: [91], walkSignals: new Map([[93, 5]]) }, walks: true };
  const cases = [
    { file: "place-a05/osm.json", coords: "25.006206,121.312167", ...taiwan },
    { file: "place-london-hammersmith/osm.json", coords: "51.4927889,-0.2248026", settings: { drivingSide: "left" }, ...britain },
    // Centred on the mapped signals 200 m north of the place: the place itself has none, and none is invented there.
    { file: "place-chicago-pilsen/osm.json", coords: "41.8578200,-87.6612638", ...usa },
    { file: "place-a05-walk/osm.json", coords: "25.006206,121.312167", half: 150,
      settings: { walkSignals: new Map([[953095691, 6936369387]]) }, walks: true, ...taiwan },
    { file: "place-a05-walk/osm.json", coords: "25.006206,121.312167", half: 150,
      settings: { walkSignals: new Map([[953106036, [31365445, 13084074740]]]) }, walks: true, ...taiwan },
    { ...crossings, origin: { lat: 25, lon: 121.3 }, ...taiwan },
    { ...crossings, origin: { lat: 51.5, lon: -0.2 }, ...britain },
    { ...crossings, origin: { lat: 41.85, lon: -87.66 }, ...usa },
  ];
  for (const row of cases) {
    const bytes = await readFile(new URL(`./fixtures/${row.file}`, import.meta.url));
    const plan = planSiteScenario(bytes, selectSite(row.coords, row.half ?? 80).area, row.settings ?? {});
    if (row.origin) plan.map.import_metadata.area.origin = { ...plan.map.import_metadata.area.origin, ...row.origin };
    const label = `${row.file} ${row.origin?.lat ?? ""}`;
    const scene = createApproximateSiteScenario(plan);
    const cycles = scene.signalCycles;
    assert.equal(cycles.format, "red-green-cycle-v2", label);
    const walkIds = new Set(scene.map.signal_groups.filter(group => group.crossing_role === "pedestrian").map(group => group.id));
    const roadIds = new Set(scene.map.signal_groups.filter(group => group.crossing_role === "motor").map(group => group.id));
    if (row.walks) assert(walkIds.size > 0 && roadIds.size > 0, `${label}: walk and crossing-road groups`);
    for (const group of cycles.groups) {
      const walk = walkIds.has(group.signal_group_id);
      assert.equal(group.walk_clearance_ticks !== undefined, walk, group.signal_group_id);
      if (walk) { assert.equal(group.green_until_tick - group.green_from_tick, 70); continue; }
      if (!roadIds.has(group.signal_group_id)) assert.equal(group.green_until_tick - group.green_from_tick, 180);
      if (row.yellow) assert.equal(group.yellow_ticks, row.yellow, group.signal_group_id);
      else assert(group.yellow_ticks >= 30 && group.yellow_ticks <= 60, `${group.yellow_ticks}`);
      assert.equal(group.red_yellow_ticks ?? 0, row.redYellow);
    }
    // Over two cycles of each controller (so the wrap too), two groups with different greens are never both off red, and each change
    // leaves the country's all-red (between vehicle groups nothing for Britain: amber then red with amber fill its 5 s).
    for (const same of Map.groupBy(cycles.groups, group => `${group.cycle_ticks} ${group.source}`).values()) {
      const length = same[0].cycle_ticks;
      const rows = expandSignalCycles({ format: cycles.format, groups: same }, 2 * length);
      const states = new Map(same.map(group => [group.signal_group_id, []]));
      for (const r of rows) for (let tick = r.tick; tick < r.until_tick; tick++) states.get(r.signal_group_id)[tick] = r.state;
      for (const a of same) for (const b of same) {
        if (a.green_from_tick < b.green_until_tick && b.green_from_tick < a.green_until_tick) continue;
        const gap = walkIds.has(a.signal_group_id) ? row.walkOut : walkIds.has(b.signal_group_id) ? row.walkIn
          : row.redYellow ? 0 : row.allRed;
        for (let tick = 0; tick <= 2 * length; tick++) {
          if (states.get(b.signal_group_id)[tick] === "red") continue;
          for (let back = 0; back <= gap && tick - back >= 0; back++) assert.equal(states.get(a.signal_group_id)[tick - back], "red",
            `${label} ${a.signal_group_id} at ${tick - back} while ${b.signal_group_id} is not red at ${tick}`);
        }
      }
      // A crossing road's green still outlasts the junction's last one.
      const junctionLast = Math.max(0, ...same.filter(g => !walkIds.has(g.signal_group_id) && !roadIds.has(g.signal_group_id))
        .map(g => g.green_until_tick));
      for (const road of same.filter(g => roadIds.has(g.signal_group_id))) assert(road.green_until_tick >= junctionLast + 30, label);
      for (const walk of same.filter(g => walkIds.has(g.signal_group_id))) {
        const after = walk.cycle_ticks - walk.green_until_tick - walk.walk_clearance_ticks;
        assert(after >= row.tail, `${label}: ${after} after the clearance`);
      }
    }
  }
});
