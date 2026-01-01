import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { finished } from "node:stream/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PhysicsWorld } from "../physics/world.js";
import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { corridorPhysicsWorldFrame } from "../research/corridor-physics-world-frame.mjs";
import { createTowManeuver } from "../research/corridor-tow-dynamics.mjs";
import { CorridorWorld, loadCorridorScenario } from "../research/corridor-world.mjs";
import { footprint, footprintsOverlap } from "../research/planar-footprints.mjs";
import { frameMessage, initialFrame, sceneMessage } from "../research/world-stream.mjs";
import { OneWayBridge } from "./bridge.mjs";
import { SumoBoundaryInterrupted, SumoBoundarySession } from "./boundary-transport.mjs";
import { restoreJointVehicleCheckpoint, saveJointVehicleCheckpoint, SUMO_CHECKPOINT_OPTIONS } from "./joint-checkpoint.mjs";
import { indexCoreMap, laneTableJson, matchLanes } from "./lane-map.mjs";
import { planSumoReturn, SumoReturnQueue } from "./return-traffic.mjs";
import { parseNet } from "./sumo-net.mjs";
import { CMD, TraciClient, TraciConnectionError, VAR } from "./traci.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const verification = join(root, ".verification");
const sdk = join(verification, "sumo-1.28.0-native-sdk", "sumo-win64-1.28.0");
const stepS = 0.1;
const half = 60;
const ticks = 750;
const targetId = "sumo:target";
const capMps = 2;
const capStartM = 35;
const ids = ["reference", "target"];
const loadTicks = 6_000;
const vehiclesPerLane = 190;
const loadHeadwayS = 2.8;
const blocker = { id: "late-blocker", type: "car", lane: 0, depart: 460, stopDuration: 62 };
const cappedVehicle = "load-0-100";
const incidentIds = ["lead", "follower", "late-reference"];
const leadCoreId = "sumo:lead";
const followerCoreId = "sumo:follower";
const walkerId = "zebra-walker";
const brakingMps2 = 5;
const clearanceTick = 220;
const solverBarrierId = "fixed-test-barrier";
const solverSubstepS = 0.01;
const incidentLanes = [{ lead: "lead", follower: "follower", lane_id: "entry", clear_tick: clearanceTick }];
const stagedIncidentLanes = [
  { lead: "lead", follower: "follower", lane_id: "entry-0", clear_tick: 200 },
  { lead: "lead-adjacent", follower: "follower-adjacent", lane_id: "entry-1", clear_tick: 330 },
];
const towFixture = { first_tick: 195, next_tick: 325, offset_per_tick_m: 0.1, first_target_y_m: 2.4, final_y_m: 6, cleanup_tick: 385 };
const pileupTicks = 1_200;
const pileupClearanceTick = 520;
const liveSkip = process.env.TRAFSIM_LIVE_SUMO !== "1" && "Set TRAFSIM_LIVE_SUMO=1 to run against the local SUMO 1.28 SDK";
// TraCI variable IDs from the SUMO 1.28 SDK's libsumo/TraCIConstants.h.
const startingTeleportIds = 0x76;
const collidingVehicleIds = 0x81;
const getPersonVariable = 0xae;
const exec = promisify(execFile);
const jsonl = rows => rows.map(row => `${JSON.stringify(row)}\n`).join("");
const hash = content => createHash("sha256").update(content).digest("hex");
const edgeNames = ["approach", "corridor", "tail"];
const vTypes = [
  '<vType id="car" vClass="passenger" length="4.5" width="1.85" height="1.5" maxSpeed="20" speedFactor="0.9" speedDev="0" sigma="0"/>',
  '<vType id="bike" vClass="motorcycle" length="1.9" width="0.7" height="1.3" maxSpeed="20" speedFactor="1" speedDev="0" sigma="0"/>',
];

function binary(name) {
  const executable = process.platform === "win32" ? `${name}.exe` : name;
  return process.env.SUMO_HOME ? resolve(process.env.SUMO_HOME, "bin", executable) :
    existsSync(join(sdk, "bin", executable)) ? join(sdk, "bin", executable) : name;
}

const pileupIds = count => Array.from({ length: count }, (_, index) => `crash-${index}`);

async function fixture(directory, { load, incident = false, pedestrian = false, pileup, stagedIncident = false, towRecovery = false } = {}) {
  await mkdir(directory, { recursive: true });
  const recoveryLanes = towRecovery === "staged" ? stagedIncidentLanes : incidentLanes;
  const laneCount = load || stagedIncident || towRecovery === "staged" ? 2 : 1;
  const zoneHalf = pileup ? 120 : half;
  const nodes = (load ? [-110, -70, 61, 130] : [-zoneHalf - 50, -zoneHalf - 10, zoneHalf + 10, zoneHalf + 55])
    .map((x, i) => `  <node id="n${i}" x="${x}" y="0"/>`);
  const edges = edgeNames.map((name, i) =>
    `  <edge id="${name}" from="n${i}" to="n${i + 1}" speed="12" width="3.2" spreadType="center" numLanes="${laneCount}"/>`);
  const types = laneCount === 2 ? vTypes.map(type => type.replace("/>", ' lcStrategic="-1" lcCooperative="-1" lcSpeedGain="0" lcKeepRight="0"/>')) : vTypes;
  const vehicles = load ? [
    '  <route id="tail-only" edges="tail"/>',
    ...load.map(({ id, type, lane, depart, stopDuration }) => stopDuration ?
      `  <vehicle id="${id}" type="${type}" route="tail-only" depart="${depart}" departLane="${lane}" departPos="4.5" departSpeed="0"><stop lane="tail_${lane}" endPos="4.5" duration="${stopDuration}"/></vehicle>` :
      `  <vehicle id="${id}" type="${type}" route="through" depart="${depart}" departLane="${lane}" departSpeed="max"/>`),
  ] : pileup ? [
    ...pileupIds(pileup).map((id, index) => `  <vehicle id="${id}" type="car" route="through" depart="${(index * 2.2).toFixed(1)}" departSpeed="max"/>`),
    `  <vehicle id="follower" type="car" route="through" depart="${((pileup - 1) * 2.2 + 6).toFixed(1)}" departSpeed="max"/>`,
    '  <vehicle id="late-reference" type="bike" route="through" depart="75" departSpeed="max"/>',
  ] : towRecovery ? [
    ...recoveryLanes.map((_, lane) =>
      `<vehicle id="${lane === 0 ? "tow" : "tow-adjacent"}" type="tow-truck" route="through" depart="0" departLane="${lane}" departSpeed="max"/>`),
    ...recoveryLanes.map(({ lead }, lane) =>
      `<vehicle id="${lead}" type="car" route="through" depart="2" departLane="${lane}" departSpeed="max"/>`),
    ...recoveryLanes.map(({ follower }, lane) =>
      `<vehicle id="${follower}" type="car" route="through" depart="5.5" departLane="${lane}" departSpeed="max"/>`),
  ] : stagedIncident ? [
    '  <vehicle id="lead" type="car" route="through" depart="0" departLane="0" departSpeed="max"/>',
    ...(stagedIncident === "rotated" ? [] : ['  <vehicle id="lead-adjacent" type="car" route="through" depart="0.2" departLane="1" departSpeed="max"/>']),
    '  <vehicle id="follower" type="car" route="through" depart="3.5" departLane="0" departSpeed="max"/>',
    '  <vehicle id="follower-adjacent" type="car" route="through" depart="3.7" departLane="1" departSpeed="max"/>',
    '  <vehicle id="late-reference" type="bike" route="through" depart="40" departLane="1" departSpeed="max"/>',
  ] : incident ? [
    '  <vehicle id="lead" type="car" route="through" depart="0" departSpeed="max"/>',
    '  <vehicle id="follower" type="car" route="through" depart="3.5" departSpeed="max"/>',
    '  <vehicle id="late-reference" type="bike" route="through" depart="35" departSpeed="max"/>',
  ] : [
    '  <vehicle id="target" type="car" route="through" depart="0" departSpeed="max"/>',
    '  <vehicle id="reference" type="bike" route="through" depart="35" departSpeed="max"/>',
  ];
  const route = `<routes>
  ${types.join("\n  ")}
  ${towRecovery ? '<vType id="tow-truck" vClass="truck" length="7" width="2.35" height="3" maxSpeed="12" speedFactor="1" speedDev="0" sigma="0" lcStrategic="-1" lcCooperative="-1" lcSpeedGain="0" lcKeepRight="0"/>' : ""}
  <route id="through" edges="approach corridor tail"/>
${vehicles.join("\n")}
</routes>\n`;
  await Promise.all([
    writeFile(join(directory, "nodes.xml"), `<nodes>\n${nodes.join("\n")}\n</nodes>\n`),
    writeFile(join(directory, "edges.xml"), `<edges>\n${edges.join("\n")}\n</edges>\n`),
    writeFile(join(directory, "trips.rou.xml"), route),
  ]);
  await exec(binary("netconvert"), ["--node-files", "nodes.xml", "--edge-files", "edges.xml",
    "--output-file", "network.net.xml", "--no-internal-links", "true", "--offset.disable-normalization", "true"],
  { cwd: directory, windowsHide: true });
  const network = parseNet(await readFile(join(directory, "network.net.xml"), "utf8"));
  const lane = (id, from, to, y, successors) => ({ id, centerline_m: [[from, y, 0], [to, y, 0]], width_m: 3.2,
    speed_limit_mps: 12, road_class: "town", allowed_types: ["car", "motorcycle"], successors });
  const corridorLanes = Array.from({ length: laneCount }, (_, index) => {
    const id = `corridor_${index}`;
    const y = network.lanes.get(id).shape[0][1];
    const suffix = laneCount === 2 ? `-${index}` : "";
    const entry = `entry${suffix}`, outlet = `outlet${suffix}`;
    return { id, entry, outlet, lanes: [lane(entry, -zoneHalf, incident ? -4 : 0, y, [outlet]),
      lane(outlet, incident ? 4 : 0, zoneHalf, y, [])] };
  });
  const scenarioId = pileup ? `synthetic-live-sumo-pileup-${pileup}` : load ? "synthetic-live-sumo-load" :
    stagedIncident === "rotated" ? "synthetic-live-sumo-rotated-wreck" : stagedIncident ? "synthetic-live-sumo-staged-incident" :
      incident ? "synthetic-live-sumo-incident" : "synthetic-live-sumo";
  const movement = "zebra-through", walkSignal = "zebra-walk-signal";
  const crossing = incident ? {
    movements: [{ id: movement, incoming_lane_id: "entry", outgoing_lane_id: "outlet", path_m: [[-4, 0, 0], [4, 0, 0]] }],
    signal_groups: [{ id: walkSignal, movement_ids: [], stop_line_ids: [] }],
    crosswalks: [{ id: "zebra", path_m: [[0, -2, 0], [0, 2, 0]], signal_group_id: walkSignal, conflict_movement_ids: [movement] }],
  } : { movements: [], signal_groups: [] };
  const manifest = await writeCorridorPackage({
    manifest: { schema_version: "0.1", scenario_id: towRecovery ? "synthetic-live-sumo-tow-recovery" : scenarioId, site_id: scenarioId,
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: pileup ? pileupTicks : load ? loadTicks : ticks,
      closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1" },
      source: { dataset: "synthetic", recording_id: "live-sumo-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: corridorLanes.flatMap(row => row.lanes).map(row =>
      towRecovery ? { ...row, allowed_types: [...row.allowed_types, "heavy_vehicle"] } : row),
      movements: crossing.movements, stop_lines: [], signal_groups: crossing.signal_groups,
      ...(incident && { crosswalks: crossing.crosswalks }) },
    arrivals: [],
    ...(incident && { signalIntervals: [{ signal_group_id: walkSignal, state: "red", tick: 0, until_tick: 85, source: "synthetic" },
      { signal_group_id: walkSignal, state: "green", tick: 85, until_tick: ticks + 1, source: "synthetic" }] }),
    ...(pedestrian && { pedestrians: [{ id: walkerId, tick: 60, direction: 1, crosswalk_id: "zebra", speed_mps: 0.7 }] }),
  }, join(directory, "core"));
  const scenario = await loadCorridorScenario(manifest);
  const core = indexCoreMap(scenario.map, { half: zoneHalf });
  const table = matchLanes(core, network, { half: zoneHalf });
  assert.deepEqual([...table.entryBySumoLane], corridorLanes.map(({ id, entry }) => [id, [entry]]));
  assert.deepEqual([...table.exitBySumoEdge], [["corridor", corridorLanes.map(row => row.outlet)]]);
  await writeFile(join(directory, "lane-map.json"), `${JSON.stringify(laneTableJson(table), null, 2)}\n`);
  const vehicleResponses = towRecovery ? Object.fromEntries(recoveryLanes.map(({ lead }, index) => [
    index === 0 ? "tow" : "tow-adjacent", { response_role: "tow_truck", response_to: `sumo:${lead}` },
  ])) : {};
  return { manifest, scenario, network, core, table, zoneHalf, vehicleResponses };
}

function createBridge({ scenario, network, core, table, zoneHalf = half, vehicleResponses }, world = new CorridorWorld()) {
  const observation = world.reset(scenario);
  const bridge = new OneWayBridge({ core, table, network, step_s: stepS, half: zoneHalf, vehicleResponses,
    planBoundaryArrival: row => world.planBoundaryArrival(row),
    planReturn: (vehicle, target) => planSumoReturn(network, vehicle.edges, target.edgeIndex,
      core.lanes.get(target.exit), vehicle.length, vehicle.vClass, vehicle.width) });
  return { world, observation, bridge };
}

function launchSumo(directory, options = []) {
  return TraciClient.launch(binary("sumo"), ["--net-file", "network.net.xml", "--route-files", "trips.rou.xml",
    "--step-length", String(stepS), "--seed", "42", "--no-step-log", "--time-to-teleport", "-1",
    "--collision.action", "warn", "--xml-validation", "never", ...options], { cwd: directory });
}

async function live(directory, name, inputs, controlled) {
  const { manifest, scenario } = inputs;
  const output = join(directory, name);
  await mkdir(output);
  const { world, bridge, observation: initialObservation } = createBridge(inputs);
  let observation = initialObservation;
  const actions = [], frames = [sceneMessage(scenario), initialFrame(observation)], trace = [];
  const appliedCaps = [], departure = {}, destination = {}, ingress = {}, returned = {}, externalAtEntry = {};
  const custody = new SumoReturnQueue(stepS);
  const control = controlled ? ({ observation: previous, target_tick, step_ns }) => {
    assert.equal(step_ns, 100_000_000);
    assert.equal(previous.tick, target_tick - 1);
    const target = previous.agents.find(agent => agent.id === targetId);
    if (target && target.position_m[0] >= capStartM) return { speed_caps: [{ agent_id: targetId, max_speed_mps: capMps }] };
  } : undefined;
  const traci = await launchSumo(directory);
  let version, expected;
  try {
    version = await traci.version();
    assert.deepEqual(version, { api: 22, name: "SUMO 1.28.0" });
    await traci.subscribeSimulation([VAR.DEPARTED_IDS, VAR.ARRIVED_IDS, VAR.MIN_EXPECTED, VAR.TIME,
      startingTeleportIds, collidingVehicleIds]);
    const session = new SumoBoundarySession({ traci, bridge, world, custody, control });
    for (let tick = 1; tick <= ticks; tick++) {
      const simulation = await session.advanceSumo(tick);
      expected = simulation[VAR.MIN_EXPECTED];
      assert.equal(Math.round(simulation[VAR.TIME] / stepS), tick);
      assert.deepEqual(simulation[startingTeleportIds], [], `SUMO teleport at tick ${tick}`);
      assert.deepEqual(simulation[collidingVehicleIds], [], `SUMO collision at tick ${tick}`);
      for (const id of simulation[VAR.DEPARTED_IDS]) {
        (departure[id] ??= []).push(tick);
        if (departure[id].length === 1) ingress[id] = { type_id: await traci.get(CMD.GET_VEHICLE, VAR.TYPE, id),
          speed_factor: await traci.get(CMD.GET_VEHICLE, VAR.SPEED_FACTOR, id),
          edges: await traci.get(CMD.GET_VEHICLE, VAR.EDGES, id) };
      }
      for (const id of simulation[VAR.ARRIVED_IDS]) {
        if (!custody.isCoreOwned(id) && !custody.isAwaitingSumo(id)) (destination[id] ??= []).push(tick);
      }
      for (const receipt of custody.completed.filter(row => row.inserted_tick === tick)) {
        const id = receipt.sumo_id;
        returned[id] = { ...receipt, type_id: await traci.get(CMD.GET_VEHICLE, VAR.TYPE, id),
          speed_factor: await traci.get(CMD.GET_VEHICLE, VAR.SPEED_FACTOR, id),
          edges: await traci.get(CMD.GET_VEHICLE, VAR.EDGES, id), lane_id: await traci.get(CMD.GET_VEHICLE, VAR.LANE_ID, id) };
      }
      const { action, frame, check } = await session.stepJunction(observation);
      assert.deepEqual(check.problems, [], `Conservation failure at tick ${tick}`);
      observation = frame.observation;
      const exterior = (await traci.get(CMD.GET_VEHICLE, VAR.ID_LIST)).sort();
      assert.deepEqual(exterior, [...bridge.vehicles.keys()].sort(), `SUMO active ID mismatch at tick ${tick}`);
      const junction = observation.agents.map(agent => agent.id).sort();
      const awaiting = custody.waiting.map(receipt => receipt.sumo_id).sort();
      const owners = [...exterior, ...junction.map(id => id.slice("sumo:".length)), ...awaiting];
      assert.equal(new Set(owners).size, owners.length, `Duplicate jurisdiction at tick ${tick}`);
      for (const { id } of frame.boundary.requested) externalAtEntry[id] = exterior.includes(bridge.trips.get(id).sumo_id);
      const applied = frame.applied_actions[targetId];
      if (applied?.requested_speed_cap_mps !== undefined) appliedCaps.push({ tick, ...applied });
      actions.push(action);
      frames.push(frameMessage(frame));
      trace.push({ tick, exterior, junction, awaiting, departed: simulation[VAR.DEPARTED_IDS], arrived: simulation[VAR.ARRIVED_IDS] });
    }
  } finally {
    await traci.close();
    await writeFile(join(output, "sumo.log"), traci.stderr);
  }
  assert.equal(expected, 0);
  assert.deepEqual({ ...bridge.totals }, { departed: 2, arrived: 2, crossed: 2, submitted: 2, rejected: 0,
    requested: 2, entered: 2, exited: 2, removed: 0 });
  assert.deepEqual({ core: custody.coreCount, pending: custody.waitingCount, exterior: bridge.vehicles.size,
    open_crossings: bridge.openCrossings(), unseen: bridge.unseen, skips: bridge.skips },
  { core: 0, pending: 0, exterior: 0, open_crossings: 0, unseen: [], skips: [] });
  assert.deepEqual(Object.keys(departure).sort(), ids);
  assert.deepEqual(Object.keys(destination).sort(), ids);
  assert.deepEqual(Object.keys(returned).sort(), ids);
  for (const [id, type, factor] of [["target", "car", 0.9], ["reference", "bike", 1]]) {
    const trip = bridge.trips.get(`sumo:${id}`);
    const receipt = returned[id];
    assert.deepEqual(departure[id], [departure[id][0], receipt.inserted_tick]);
    assert.equal(externalAtEntry[trip.core_id], false);
    assert.ok(departure[id][0] < trip.handoff_tick && trip.handoff_tick === trip.core_enter_tick);
    assert.ok(trip.core_enter_tick < trip.core_exit_tick && trip.core_exit_tick === receipt.queued_tick);
    assert.ok(receipt.queued_tick < receipt.inserted_tick && receipt.inserted_tick < destination[id][0]);
    assert.equal(destination[id].length, 1);
    assert.equal(trip.sumo_exit, "external_return");
    assert.equal(trip.sumo_exit_tick, receipt.inserted_tick);
    assert.equal(receipt.receiving_lane_id, "corridor_0");
    assert.equal(receipt.lane_id, "corridor_0");
    assert.equal(ingress[id].type_id, type);
    assert.equal(receipt.type_id, ingress[id].type_id);
    assert.ok(Math.abs(ingress[id].speed_factor - factor) < 1e-9, `${id} initial speed factor: ${ingress[id].speed_factor}`);
    assert.equal(receipt.speed_factor, ingress[id].speed_factor);
    assert.deepEqual(ingress[id].edges, ["approach", "corridor", "tail"]);
    assert.deepEqual(receipt.edges, ["corridor", "tail"]);
    assert.ok(receipt.inserted_speed_mps > 0 && receipt.inserted_speed_mps <= receipt.insertion_speed_cap_mps + 1e-6);
  }
  assert.equal(appliedCaps.length > 0, controlled);
  for (const row of appliedCaps) assert.equal(row.requested_speed_cap_mps, capMps);
  if (controlled) {
    assert.ok(appliedCaps.some(row => Math.abs(row.speed_mps - capMps) < 1e-6));
    assert.ok(returned.target.insertion_speed_cap_mps <= capMps + 1e-6);
  }
  const actionsPath = join(output, "actions.jsonl");
  const actionLog = jsonl(actions), replay = jsonl(frames), boundaryTrace = jsonl(trace);
  await Promise.all([writeFile(actionsPath, actionLog), writeFile(join(output, "replay.jsonl"), replay),
    writeFile(join(output, "transport.jsonl"), boundaryTrace)]);
  const offline = await exec(process.execPath, [join(root, "research", "corridor-cli.mjs"), manifest, "--actions", actionsPath],
    { cwd: root, windowsHide: true, maxBuffer: 16 * 1024 ** 2 });
  assert.equal(hash(offline.stdout), hash(replay), `Offline replay differs for ${name}`);
  const report = { version, departure, destination, ingress, returned, applied_caps: appliedCaps,
    trips: [...bridge.trips.values()], totals: bridge.totals,
    checks: { ticks, offline_replay_identical: true, conservation_violations: 0, collisions: 0, teleports: 0 },
    hashes: { actions: hash(actionLog), replay: hash(replay), transport: hash(boundaryTrace) } };
  await writeFile(join(output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

test("live SUMO returns the original vehicles after a deterministic Junction intervention", {
  skip: liveSkip,
  timeout: 90_000,
}, async t => {
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, "synthetic-live-sumo-"));
  t.diagnostic(`Artifacts: ${directory}`);
  const inputs = await fixture(directory);
  const baseline = await live(directory, "baseline", inputs, false);
  const controlled = await live(directory, "controlled", inputs, true);
  const repeat = await live(directory, "controlled-repeat", inputs, true);
  assert.deepEqual(repeat, controlled);
  const baseTarget = baseline.trips.find(trip => trip.core_id === targetId);
  const controlledTarget = controlled.trips.find(trip => trip.core_id === targetId);
  assert.equal(controlledTarget.handoff_tick, baseTarget.handoff_tick);
  assert.ok(controlledTarget.core_exit_tick > baseTarget.core_exit_tick);
  assert.ok(controlled.destination.target[0] > baseline.destination.target[0]);
  assert.deepEqual(controlled.destination.reference, baseline.destination.reference);
  assert.deepEqual(controlled.returned.reference, baseline.returned.reference);
  const result = { baseline_target_exit_tick: baseTarget.core_exit_tick, controlled_target_exit_tick: controlledTarget.core_exit_tick,
    baseline_target_destination_tick: baseline.destination.target[0], controlled_target_destination_tick: controlled.destination.target[0],
    reference_destination_tick: controlled.destination.reference[0], independent_controlled_repeat_identical: true };
  await writeFile(join(directory, "report.json"), `${JSON.stringify(result, null, 2)}\n`);
  t.diagnostic(JSON.stringify(result));
});

function scheduledDemand() {
  const demand = [blocker];
  for (let sequence = 0; sequence < vehiclesPerLane; sequence++) {
    for (const lane of [0, 1]) {
      demand.push({ id: `load-${lane}-${String(sequence).padStart(3, "0")}`, lane,
        type: sequence % 3 === 1 ? "bike" : "car", depart: Number((sequence * loadHeadwayS + lane * 0.2).toFixed(1)) });
    }
  }
  return demand.sort((a, b) => a.depart - b.depart || a.lane - b.lane);
}

async function hashStream(stream) {
  const digest = createHash("sha256");
  for await (const chunk of stream) digest.update(chunk);
  return digest.digest("hex");
}

async function offlineReplayHash(manifest, actionsPath) {
  const child = spawn(process.execPath, [join(root, "research", "corridor-cli.mjs"), manifest, "--actions", actionsPath],
    { cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const stderr = [];
  child.stderr.on("data", chunk => stderr.push(chunk));
  const [[exitCode], digest] = await Promise.all([once(child, "close"), hashStream(child.stdout)]);
  assert.equal(exitCode, 0, Buffer.concat(stderr).toString());
  return digest;
}

const sortedIds = values => [...values].sort();

async function loadRun(directory, name, inputs, demand, controlled) {
  const { manifest, scenario } = inputs;
  const output = join(directory, name);
  await mkdir(output);
  const { world, bridge, observation: initialObservation } = createBridge(inputs);
  let observation = initialObservation;
  const custody = new SumoReturnQueue(stepS);
  const schedule = new Map(demand.map(row => [row.id, row]));
  const trips = new Map();
  const exterior = new Set(), within = new Set(), awaiting = new Set(), finishedTrips = new Set();
  const target = `sumo:${cappedVehicle}`;
  const control = controlled ? ({ observation }) => {
    if (observation.agents.some(agent => agent.id === target && agent.position_m[0] >= capStartM)) {
      return { speed_caps: [{ agent_id: target, max_speed_mps: capMps }] };
    }
  } : undefined;
  const metrics = {
    peak_in_flight: 0, peak_core_active: 0, peak_core_entry_queue: 0, peak_return_waiting: 0,
    late_peak_stopped_by_lane: [0, 0], late_waiting_ticks: 0, late_other_lane_returns: 0, cap_ticks: 0,
  };
  const paths = Object.fromEntries(["actions", "replay", "transport"].map(key => [key, join(output, `${key}.jsonl`)]));
  const traci = await launchSumo(directory);
  const logs = Object.fromEntries(Object.entries(paths).map(([key, path]) => [key, createWriteStream(path)]));
  const logsClosed = Promise.all(Object.values(logs).map(stream => finished(stream)));
  // Closing the streams below also handles write errors after an assertion fails.
  logsClosed.catch(() => {});
  const log = async (key, row) => {
    if (!logs[key].write(`${JSON.stringify(row)}\n`)) await once(logs[key], "drain");
  };
  let expected, version;
  try {
    await log("replay", sceneMessage(scenario));
    await log("replay", initialFrame(observation));
    version = await traci.version();
    assert.deepEqual(version, { api: 22, name: "SUMO 1.28.0" });
    await traci.subscribeSimulation([VAR.DEPARTED_IDS, VAR.ARRIVED_IDS, VAR.MIN_EXPECTED, VAR.TIME,
      startingTeleportIds, collidingVehicleIds]);
    const session = new SumoBoundarySession({ traci, bridge, world, custody, control });
    for (let tick = 1; tick <= loadTicks; tick++) {
      const previousReceipts = custody.completed.length;
      const simulation = await session.advanceSumo(tick);
      assert.equal(Math.round(simulation[VAR.TIME] / stepS), tick);
      expected = simulation[VAR.MIN_EXPECTED];
      assert.deepEqual(simulation[startingTeleportIds], [], `SUMO teleport at tick ${tick}`);
      assert.deepEqual(simulation[collidingVehicleIds], [], `SUMO collision at tick ${tick}`);
      const receipts = custody.completed.slice(previousReceipts);
      const returning = new Map(receipts.map(row => [row.sumo_id, row]));
      const blockerDeparted = trips.get(blocker.id)?.depart_tick;
      const lateReturnWaiting = blockerDeparted !== undefined && custody.waiting.some(row => row.receiving_lane_id === "corridor_0" &&
        row.queued_tick >= blockerDeparted && tick - row.queued_tick >= 10);
      for (const id of simulation[VAR.DEPARTED_IDS]) {
        const planned = schedule.get(id);
        assert.ok(planned, `Unscheduled departure ${id} at ${tick}`);
        assert.ok(!exterior.has(id) && !within.has(id) && !finishedTrips.has(id), `Duplicate departure ${id} at ${tick}`);
        const type = await traci.get(CMD.GET_VEHICLE, VAR.TYPE, id);
        const factor = await traci.get(CMD.GET_VEHICLE, VAR.SPEED_FACTOR, id);
        const edges = await traci.get(CMD.GET_VEHICLE, VAR.EDGES, id);
        const lane = await traci.get(CMD.GET_VEHICLE, VAR.LANE_ID, id);
        const receipt = returning.get(id);
        assert.equal(type, planned.type);
        assert.ok(Math.abs(factor - (type === "car" ? 0.9 : 1)) < 1e-9);
        if (receipt) {
          assert.ok(awaiting.delete(id), `Unsolicited return ${id} at ${tick}`);
          const trip = trips.get(id);
          assert.equal(receipt.core_id, `sumo:${id}`);
          assert.equal(receipt.receiving_lane_id, `corridor_${planned.lane}`);
          assert.equal(lane, receipt.receiving_lane_id);
          assert.deepEqual(edges, trip.departure_edges.slice(1));
          assert.equal(type, trip.type);
          assert.equal(factor, trip.speed_factor);
          assert.equal(receipt.queued_tick, trip.exit_tick);
          assert.ok(receipt.queued_tick < receipt.inserted_tick && receipt.inserted_tick === tick);
          assert.ok(receipt.inserted_speed_mps >= 0 && receipt.inserted_speed_mps <= receipt.insertion_speed_cap_mps + 1e-6);
          trip.return = receipt;
          if (lateReturnWaiting && planned.lane === 1) metrics.late_other_lane_returns++;
        } else {
          assert.ok(!trips.has(id), `Repeat initial departure ${id} at ${tick}`);
          assert.equal(lane, `${id === blocker.id ? "tail" : "approach"}_${planned.lane}`);
          assert.deepEqual(edges, id === blocker.id ? ["tail"] : edgeNames);
          trips.set(id, { id, type, lane: planned.lane, departure_edges: edges, speed_factor: factor, depart_tick: tick });
        }
        exterior.add(id);
      }
      for (const id of simulation[VAR.ARRIVED_IDS]) {
        if (within.has(id) || awaiting.has(id)) continue;
        assert.ok(exterior.delete(id), `Arrival without exterior custody ${id} at ${tick}`);
        assert.ok(!finishedTrips.has(id), `Repeat arrival ${id} at ${tick}`);
        const trip = trips.get(id);
        assert.ok(id === blocker.id || trip.return?.inserted_tick < tick, `Arrival before return ${id}`);
        finishedTrips.add(id);
        trip.arrived_tick = tick;
      }
      const { action, frame, check } = await session.stepJunction(observation);
      observation = frame.observation;
      assert.deepEqual(check.problems, [], `Conservation failure at tick ${tick}`);
      assert.ok(!frame.events.some(event => event.type === "contact"), `Junction contact at tick ${tick}`);
      for (const { id } of frame.boundary.requested) {
        const record = bridge.trips.get(id);
        const trip = trips.get(record.sumo_id);
        assert.ok(exterior.delete(trip.id) && !trip.handoff_tick && trip.id !== blocker.id);
        assert.equal(record.start_lane_id, `entry-${trip.lane}`);
        assert.equal(record.end_lane_id, `outlet-${trip.lane}`);
        assert.ok(trip.depart_tick < tick);
        within.add(trip.id);
        trip.handoff_tick = tick;
      }
      for (const id of frame.boundary.entered) {
        const trip = trips.get(bridge.trips.get(id).sumo_id);
        assert.ok(within.has(trip.id) && !trip.enter_tick && trip.handoff_tick <= tick);
        trip.enter_tick = tick;
      }
      for (const { id, lane_id } of frame.boundary.exited) {
        const trip = trips.get(bridge.trips.get(id).sumo_id);
        assert.ok(within.delete(trip.id) && trip.enter_tick < tick && !trip.exit_tick);
        assert.equal(lane_id, `outlet-${trip.lane}`);
        awaiting.add(trip.id);
        trip.exit_tick = tick;
      }

      const actualExterior = sortedIds(await traci.get(CMD.GET_VEHICLE, VAR.ID_LIST));
      assert.deepEqual(actualExterior, sortedIds(exterior), `Exterior ownership at tick ${tick}`);
      assert.deepEqual(actualExterior, sortedIds(bridge.vehicles.keys()), `Bridge exterior list at tick ${tick}`);
      const active = sortedIds(observation.agents.map(agent => bridge.trips.get(agent.id).sumo_id));
      const junctionPending = sortedIds([...within].filter(id => !trips.get(id).enter_tick));
      assert.deepEqual(active, sortedIds([...within].filter(id => trips.get(id).enter_tick)), `Core active list at tick ${tick}`);
      assert.equal(junctionPending.length, check.pending);
      assert.equal(within.size, custody.coreCount);
      assert.ok([...within].every(id => custody.isCoreOwned(id)), `Core custody at tick ${tick}`);
      assert.deepEqual(sortedIds(custody.waiting.map(row => row.sumo_id)), sortedIds(awaiting), `Return custody at tick ${tick}`);
      const ownership = [...actualExterior, ...active, ...junctionPending, ...awaiting, ...finishedTrips];
      assert.deepEqual(ownership.sort(), sortedIds(trips.keys()), `Departed ID partition at tick ${tick}`);
      const pendingLanes = custody.waiting.map(row => row.receiving_lane_id);
      assert.equal(new Set(pendingLanes).size, pendingLanes.length, `Multiple pending returns on one lane at tick ${tick}`);
      const stopped = [0, 1].map(lane => {
        const agents = observation.agents.filter(agent => agent.lane_id === `entry-${lane}` || agent.lane_id === `outlet-${lane}`)
          .sort((a, b) => a.position_m[0] - b.position_m[0]);
        for (let index = 1; index < agents.length; index++) {
          const follower = agents[index - 1], leader = agents[index];
          const gap = leader.position_m[0] - follower.position_m[0] - (leader.length_m + follower.length_m) / 2;
          assert.ok(gap >= -1e-6, `Junction body overlap on lane ${lane} at tick ${tick}: ${follower.id}, ${leader.id}`);
        }
        return agents.filter(agent => Math.hypot(...agent.velocity_mps) < 0.5).length;
      });
      const obstruction = trips.get(blocker.id);
      if (obstruction && !obstruction.arrived_tick) {
        if (pendingLanes.includes("corridor_0")) metrics.late_waiting_ticks++;
        metrics.late_peak_stopped_by_lane = stopped.map((count, lane) => Math.max(count, metrics.late_peak_stopped_by_lane[lane]));
      }
      metrics.peak_in_flight = Math.max(metrics.peak_in_flight, exterior.size + within.size + awaiting.size);
      metrics.peak_core_active = Math.max(metrics.peak_core_active, active.length);
      metrics.peak_core_entry_queue = Math.max(metrics.peak_core_entry_queue, junctionPending.length);
      metrics.peak_return_waiting = Math.max(metrics.peak_return_waiting, pendingLanes.length);
      const cap = frame.applied_actions[target]?.requested_speed_cap_mps;
      if (cap !== undefined) {
        assert.equal(cap, capMps);
        metrics.cap_ticks++;
      }
      await log("actions", action);
      await log("replay", frameMessage(frame));
      await log("transport", { tick, exterior: actualExterior, junction_active: active, junction_pending: junctionPending,
        awaiting: custody.waiting, departed: simulation[VAR.DEPARTED_IDS], arrived: simulation[VAR.ARRIVED_IDS],
        requested: frame.boundary.requested.map(row => row.id), entered: frame.boundary.entered, returned: receipts, stopped_by_lane: stopped });
    }
  } finally {
    for (const stream of Object.values(logs)) stream.end();
    await traci.close();
    await writeFile(join(output, "sumo.log"), traci.stderr);
    await logsClosed;
  }

  assert.equal(expected, 0);
  assert.deepEqual([exterior.size, within.size, awaiting.size], [0, 0, 0], "Owners remaining after queue drain");
  assert.deepEqual(bridge.skips, []);
  assert.deepEqual(bridge.unseen, []);
  assert.equal(bridge.openCrossings(), 0);
  assert.equal(finishedTrips.size, demand.length);
  const exchanged = demand.length - 1;
  assert.deepEqual(bridge.totals, { departed: demand.length, arrived: demand.length, crossed: exchanged,
    submitted: exchanged, rejected: 0, requested: exchanged, entered: exchanged, exited: exchanged, removed: 0 });
  assert.equal(custody.completed.length, exchanged);
  assert.equal(metrics.cap_ticks > 0, controlled);
  for (const planned of demand) {
    const trip = trips.get(planned.id);
    assert.ok(trip.arrived_tick > trip.depart_tick);
    if (!planned.stopDuration) assert.ok(trip.return, `Missing receipt for ${trip.id}`);
  }
  const longestWait = Math.max(...custody.completed.filter(row => row.receiving_lane_id === "corridor_0" && row.queued_tick >= trips.get(blocker.id).depart_tick)
    .map(row => row.inserted_tick - row.queued_tick));
  assert.ok(metrics.peak_in_flight >= 30, JSON.stringify(metrics));
  assert.ok(metrics.peak_core_active >= 8, JSON.stringify(metrics));
  assert.ok(metrics.peak_core_entry_queue > 0, JSON.stringify(metrics));
  assert.equal(metrics.peak_return_waiting, 2, JSON.stringify(metrics));
  assert.ok(longestWait >= 50, `Expected a late SUMO return to wait at least 5 s: ${longestWait} ticks`);
  assert.ok(metrics.late_peak_stopped_by_lane[0] >= 2, JSON.stringify(metrics));
  assert.ok(metrics.late_other_lane_returns >= 1, JSON.stringify(metrics));
  const hashes = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, path]) => [key, await hashStream(createReadStream(path))])));
  assert.equal(await offlineReplayHash(manifest, paths.actions), hashes.replay, `Offline replay differs for ${name}`);
  const report = { version, ticks: loadTicks, metrics: { ...metrics, late_max_return_wait_ticks: longestWait },
    totals: bridge.totals, trips: [...trips.values()], hashes,
    checks: { offline_replay_identical: true, conservation_violations: 0, collisions: 0, teleports: 0 } };
  await writeFile(join(output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

test("live SUMO conserves ownership under a sustained two-lane load and late return blockage", {
  skip: liveSkip,
  timeout: 240_000,
}, async t => {
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, "synthetic-live-sumo-load-"));
  t.diagnostic(`Artifacts: ${directory}`);
  const demand = scheduledDemand();
  const inputs = await fixture(directory, { load: demand });
  const baseline = await loadRun(directory, "baseline", inputs, demand, false);
  const controlled = await loadRun(directory, "controlled", inputs, demand, true);
  const repeat = await loadRun(directory, "controlled-repeat", inputs, demand, true);
  assert.deepEqual(repeat, controlled);
  const baseTarget = baseline.trips.find(row => row.id === cappedVehicle);
  const controlledTarget = controlled.trips.find(row => row.id === cappedVehicle);
  assert.equal(controlledTarget.handoff_tick, baseTarget.handoff_tick);
  assert.ok(controlledTarget.exit_tick > baseTarget.exit_tick);
  assert.ok(controlledTarget.arrived_tick > baseTarget.arrived_tick);
  assert.ok(controlledTarget.return.insertion_speed_cap_mps <= capMps + 1e-6);
  assert.deepEqual(controlled.trips.filter(row => row.lane === 1), baseline.trips.filter(row => row.lane === 1));
  const result = { demand: demand.length, vehicles_per_lane: vehiclesPerLane, headway_s: loadHeadwayS, ticks_per_run: loadTicks,
    baseline: baseline.metrics, controlled: controlled.metrics, baseline_hashes: baseline.hashes, controlled_hashes: controlled.hashes,
    exchanged_per_run: baseline.totals.exited, arrived_per_run: baseline.totals.arrived,
    target_exit_ticks: [baseTarget.exit_tick, controlledTarget.exit_tick], target_arrival_ticks: [baseTarget.arrived_tick, controlledTarget.arrived_tick],
    unchanged_other_lane_trips: vehiclesPerLane, independent_controlled_repeat_identical: true };
  await writeFile(join(directory, "report.json"), `${JSON.stringify(result, null, 2)}\n`);
  t.diagnostic(JSON.stringify(result));
});

function brakingFixture() {
  let pose;
  return ({ observation, target_tick: tick }) => {
    if (tick === clearanceTick) return { physics: { cleared: [leadCoreId] } };
    if (tick > clearanceTick) return;
    const agent = observation.agents.find(row => row.id === leadCoreId);
    if (!pose && agent && agent.position_m[0] >= -25) {
      pose = { tick: observation.tick, x: agent.position_m[0], speed: agent.velocity_mps[0], yaw: agent.yaw_rad };
    }
    if (!pose || agent?.physics_state === "settled") return;
    // The scripted trajectory enters from the last traffic pose and stops with constant deceleration.
    const time = Math.min((tick - pose.tick) * stepS, pose.speed / brakingMps2);
    const speed = pose.speed - brakingMps2 * time;
    const row = { agent_id: leadCoreId, position_m: [pose.x + (pose.speed - brakingMps2 * time / 2) * time, 0, 0],
      yaw_rad: pose.yaw, damage: { disabled: true } };
    return { physics: speed > 1e-8 ? { moving: [{ ...row, velocity_mps: [speed, 0, 0] }] } : { disabled: [row] } };
  };
}

function solverIncidentFixture(lanes = incidentLanes, rotated = false) {
  let impact, originNs, done = false, settledPose, restTick;
  const coreIds = [...new Set(lanes.map(row => `sumo:${row.lead}`))];
  const contacted = new Set();
  const rawContacts = [];
  const control = ({ observation, target_tick: tick }) => {
    const cleared = [...new Set(lanes.filter(row => row.clear_tick === tick).map(row => `sumo:${row.lead}`))];
    if (cleared.length) {
      assert.ok(done && cleared.every(id => observation.agents.find(row => row.id === id)?.physics_state === "settled"),
        "PhysicsWorld must settle each wreck before clearance");
      return { physics: { cleared } };
    }
    if (done) {
      if (!rotated) return;
      const wreck = observation.agents.find(row => row.id === leadCoreId);
      if (!wreck || wreck.physics_state === "settled") return;
      const previousY = wreck.position_m[1];
      const toward = tick < towFixture.first_tick ? previousY : tick < towFixture.next_tick ? towFixture.first_target_y_m : towFixture.final_y_m;
      const y = Math.min(toward, previousY + towFixture.offset_per_tick_m);
      const { position_m, yaw_rad, pitch_rad, roll_rad, body_bounds_m, damage } = settledPose;
      const row = { agent_id: leadCoreId, position_m: [position_m[0], y, position_m[2]], yaw_rad, pitch_rad, roll_rad,
        body_bounds_m, damage: { ...damage, disabled: true } };
      return { physics: previousY === towFixture.final_y_m ? { disabled: [row] } :
        { moving: [{ ...row, velocity_mps: [0, (y - previousY) / stepS, 0] }] } };
    }
    if (!impact) {
      const leads = coreIds.map(id => observation.agents.find(row => row.id === id));
      if (leads.some(lead => !lead || lead.position_m[0] < -25)) return;
      originNs = observation.time_ns;
      impact = PhysicsWorld.fromImpactScenario({ impact: { restitution: 0.15, bodies: [
        ...leads.map(lead => ({ ...lead, mass_kg: 1500 })),
        { id: solverBarrierId, type: "object", static: true, position_m: [-13, rotated ? -2.25 : 0, 0], yaw_rad: rotated ? 0.85 : 0,
          length_m: 2, width_m: rotated ? 0.6 : 3.2 * lanes.length, height_m: 1.5 },
      ] } }, { tyres: true, substep: solverSubstepS, detach: false });
    }
    const result = impact.step(stepS);
    for (const event of result.events) {
      const id = event.agent_ids.find(id => id !== solverBarrierId);
      assert.ok(coreIds.includes(id) && event.agent_ids.includes(solverBarrierId));
      rawContacts.push({ origin_ns: originNs, tick, solver_event: structuredClone(event) });
      contacted.add(id);
      impact.setControl(id, { brake: 0.7, steer: 0 });
    }
    const poses = impact.observation().filter(row => coreIds.includes(row.id));
    // Keep stepped body records until all lanes settle. Poses with no motion can still occupy the road.
    done = contacted.size === coreIds.length && poses.every(pose => pose.speed_mps <= 0.01 && Math.abs(pose.yaw_rate_rad_s) <= 0.01);
    if (rotated && done) {
      restTick = tick;
      settledPose = poses[0];
      // Retain the external motion lease so the stationary wreck can be repositioned later.
      return { physics: corridorPhysicsWorldFrame(result, [{ ...settledPose, velocity_mps: [0, 0, 0], yaw_rate_rad_s: 0 }], impact.objects(), originNs) };
    }
    return { physics: corridorPhysicsWorldFrame(result, poses, impact.objects(), originNs, { settled: done }) };
  };
  return { control, rawContacts, get restTick() { return restTick; } };
}

async function incidentRun(directory, name, inputs, { incident = false, solver = false, pedestrian = false, staged = false, rotated = false } = {}) {
  const output = join(directory, name);
  await mkdir(output);
  const { manifest, scenario } = inputs;
  const { world, bridge, observation: initialObservation } = createBridge(inputs);
  let observation = initialObservation;
  const custody = new SumoReturnQueue(stepS);
  const traci = await launchSumo(directory);
  const actions = [], replay = [sceneMessage(scenario), initialFrame(observation)], transport = [];
  const lanes = (staged ? stagedIncidentLanes : incidentLanes).map(row => ({ ...row,
    ...(rotated && { lead: "lead", clear_tick: towFixture.cleanup_tick }), physicalFrames: [], followerWait: [] }));
  const wrecks = [...new Map(lanes.map(row => [row.lead, row])).values()];
  const originalIds = staged ? [...new Set([...lanes.flatMap(row => [row.lead, row.follower]), "late-reference"])] : incidentIds;
  const departure = {}, destination = {}, returned = {}, removed = [];
  const { physicalFrames, followerWait } = lanes[0];
  const pedestrianWait = [], pedestrianFrames = [], walkerPresence = [];
  const solve = solver ? solverIncidentFixture(lanes, rotated) : undefined;
  const hasIncident = incident || solver;
  const contacts = [];
  let version, expected;
  try {
    version = await traci.version();
    assert.deepEqual(version, { api: 22, name: "SUMO 1.28.0" });
    await traci.subscribeSimulation([VAR.DEPARTED_IDS, VAR.ARRIVED_IDS, VAR.MIN_EXPECTED, VAR.TIME,
      startingTeleportIds, collidingVehicleIds]);
    const session = new SumoBoundarySession({ traci, bridge, world, custody, control: solve?.control ?? (incident ? brakingFixture() : undefined) });
    for (let tick = 1; tick <= ticks; tick++) {
      const previousReturns = custody.completed.length;
      const simulation = await session.advanceSumo(tick);
      expected = simulation[VAR.MIN_EXPECTED];
      assert.equal(Math.round(simulation[VAR.TIME] / stepS), tick);
      assert.deepEqual(simulation[startingTeleportIds], [], `SUMO teleport at tick ${tick}`);
      assert.deepEqual(simulation[collidingVehicleIds], [], `SUMO collision at tick ${tick}`);
      for (const id of simulation[VAR.DEPARTED_IDS]) (departure[id] ??= []).push(tick);
      for (const id of simulation[VAR.ARRIVED_IDS]) {
        if (custody.isCoreOwned(id) || custody.isAwaitingSumo(id)) continue;
        assert.ok(returned[id] && !destination[id], `Unexpected SUMO destination for ${id} at ${tick}`);
        destination[id] = tick;
      }
      for (const receipt of custody.completed.slice(previousReturns)) {
        assert.ok(!returned[receipt.sumo_id], `Duplicate SUMO return for ${receipt.sumo_id}`);
        returned[receipt.sumo_id] = receipt;
      }

      const { action, frame, check } = await session.stepJunction(observation);
      observation = frame.observation;
      const contactEvents = frame.events.filter(row => row.type === "contact");
      assert.deepEqual(contactEvents.map(({ tick: eventTick, decision_tick: decisionTick, source, ...row }) => {
        assert.equal(source, "external_physics");
        assert.equal(eventTick, tick);
        assert.equal(decisionTick, tick - 1);
        assert.ok(row.contact_time_ns >= observation.time_ns - scenario.manifest.step_ns && row.contact_time_ns <= observation.time_ns);
        return row;
      }), (action.physics?.contacts ?? []).map(row => ({ ...row, type: "contact" })));
      contacts.push(...contactEvents);
      removed.push(...(frame.boundary.removed ?? []));
      assert.deepEqual(check.problems, [], `Conservation failure at tick ${tick}`);
      const exterior = sortedIds(await traci.get(CMD.GET_VEHICLE, VAR.ID_LIST));
      assert.deepEqual(exterior, sortedIds(bridge.vehicles.keys()));
      const coreOwned = originalIds.filter(id => custody.isCoreOwned(id));
      const awaiting = sortedIds(custody.waiting.map(row => row.sumo_id));
      const cleared = removed.map(row => bridge.trips.get(row.id).sumo_id);
      assert.deepEqual(sortedIds([...exterior, ...coreOwned, ...awaiting, ...Object.keys(destination), ...cleared]),
        Object.keys(departure).sort(), `One owner or terminal outcome per original SUMO ID at tick ${tick}`);
      const actors = observation.agents.filter(row => row.type !== "pedestrian");
      const vehicleIds = actors.map(row => bridge.trips.get(row.id)?.sumo_id);
      assert.ok(vehicleIds.every(id => coreOwned.includes(id)), `Unexpected Junction vehicle at tick ${tick}`);
      assert.equal(coreOwned.length, vehicleIds.length + check.pending);
      const body = observation.agents.map(footprint);
      assert.ok(body.every((a, index) => body.slice(index + 1).every(b => !footprintsOverlap(a, b))),
        `Junction footprint overlap at tick ${tick}`);
      const lead = actors.find(row => row.id === leadCoreId);
      for (const lane of lanes) {
        const id = `sumo:${lane.lead}`;
        const wreck = actors.find(row => row.id === id);
        const follower = actors.find(row => row.id === `sumo:${lane.follower}`);
        if (wreck?.physics_state) {
          if (!solver || wreck.physics_state === "settled") assert.equal(wreck.damage.disabled, true);
          if (!rotated) assert.deepEqual(wreck.blocked_lane_ids, [lane.lane_id]);
          assert.equal(frame.applied_actions[id], undefined, `Traffic still controls ${id} at tick ${tick}`);
          assert.equal(departure[lane.lead].length, 1, `${id} re-added while physically held at tick ${tick}`);
          assert.ok(coreOwned.includes(lane.lead) && !exterior.includes(lane.lead) && !awaiting.includes(lane.lead));
          const motion = frame.events.find(row => row.type === "vehicle_physics_motion" && row.agent_id === id);
          if (wreck.physics_state === "moving") {
            assert.ok(motion && (staged || Math.hypot(...wreck.velocity_mps) > 0));
            if (!rotated) assert.deepEqual(motion.swept_blocked_lane_ids, [lane.lane_id]);
          } else {
            assert.equal(wreck.physics_state, "settled");
            assert.deepEqual(wreck.velocity_mps, [0, 0, 0]);
          }
          lane.physicalFrames.push({ tick, state: wreck.physics_state, x_m: wreck.position_m[0], speed_mps: wreck.velocity_mps[0],
            ...(solver && { disabled: wreck.damage.disabled }), ...(motion && { takeover: motion.takeover }),
            ...(rotated && { y_m: wreck.position_m[1], yaw_rad: wreck.yaw_rad, blocked_lane_ids: wreck.blocked_lane_ids,
              ...(motion && { swept_blocked_lane_ids: motion.swept_blocked_lane_ids }) }) });
        }
        if (follower?.wait_reason === "disabled_vehicle") {
          assert.ok(wreck?.physics_state);
          lane.followerWait.push({ tick, speed_mps: follower.velocity_mps[0], x_m: follower.position_m[0] });
        }
        if (hasIncident && tick === lane.clear_tick) {
          assert.equal(wreck, undefined);
          assert.ok(!coreOwned.includes(lane.lead) && !awaiting.includes(lane.lead) && !exterior.includes(lane.lead));
          assert.ok(frame.events.some(row => row.type === "vehicle_cleared" && row.agent_id === id));
        }
      }

      const walkPending = observation.pending.pedestrian ?? 0;
      if (walkPending) pedestrianWait.push(tick);
      const walker = observation.agents.find(row => row.id === walkerId);
      if (walker) walkerPresence.push(tick);
      if (lead?.wait_reason === "pedestrian_crossing") pedestrianFrames.push(tick);
      if (pedestrian) assert.deepEqual(await traci.get(getPersonVariable, VAR.ID_LIST), [], `Unexpected SUMO pedestrian at tick ${tick}`);
      actions.push(action);
      replay.push(frameMessage(frame));
      transport.push({ tick, exterior, core_owned: sortedIds(coreOwned), awaiting, cleared, physical_state: lead?.physics_state,
        departed: simulation[VAR.DEPARTED_IDS], arrived: simulation[VAR.ARRIVED_IDS], pedestrian_pending: walkPending,
        pedestrian_present: Boolean(walker) });
    }
  } finally {
    await traci.close();
    await writeFile(join(output, "sumo.log"), traci.stderr);
  }

  assert.equal(expected, 0);
  assert.deepEqual(sortedIds(Object.keys(departure)), sortedIds(originalIds));
  assert.deepEqual([custody.coreCount, custody.waitingCount, bridge.vehicles.size, bridge.openCrossings()], [0, 0, 0, 0]);
  assert.deepEqual(bridge.skips, []);
  assert.deepEqual(bridge.unseen, []);
  const finished = hasIncident ? originalIds.filter(id => lanes.every(lane => lane.lead !== id)) : originalIds;
  assert.deepEqual(sortedIds(Object.keys(returned)), sortedIds(finished));
  assert.deepEqual(sortedIds(Object.keys(destination)), sortedIds(finished));
  for (const id of finished) {
    const receipt = returned[id], trip = bridge.trips.get(receipt.core_id);
    assert.deepEqual(departure[id], [departure[id][0], receipt.inserted_tick]);
    assert.equal(receipt.core_id, `sumo:${id}`);
    assert.equal(receipt.receiving_lane_id, staged && ["lead-adjacent", "follower-adjacent", "late-reference"].includes(id) ? "corridor_1" : "corridor_0");
    assert.equal(trip.sumo_exit, "external_return");
    assert.ok(trip.handoff_tick <= trip.core_enter_tick && trip.core_enter_tick < receipt.queued_tick && receipt.inserted_tick < destination[id]);
  }
  assert.deepEqual(bridge.totals, { departed: originalIds.length, arrived: finished.length, crossed: originalIds.length, submitted: originalIds.length,
    rejected: 0, requested: originalIds.length, entered: originalIds.length, exited: finished.length, removed: hasIncident ? wrecks.length : 0 });
  assert.deepEqual(removed, hasIncident ? wrecks.map(row => ({ id: `sumo:${row.lead}`, tick: row.clear_tick, reason: "disabled_vehicle_cleared" })) : []);
  for (const lane of lanes) {
    const { physicalFrames: poses, followerWait: waits } = lane;
    assert.equal(poses.length > 0, hasIncident);
    assert.equal(waits.length > 0, hasIncident);
    if (hasIncident) {
      assert.equal(departure[lane.lead].length, 1);
      assert.equal(bridge.trips.get(`sumo:${lane.lead}`).core_removed, "disabled_vehicle_cleared");
      assert.ok(poses[0].takeover && poses[0].state === "moving");
      assert.equal(poses.filter(row => row.takeover).length, 1);
      assert.equal(poses.at(-1).state, "settled");
      assert.equal(poses.at(-1).tick + 1, lane.clear_tick);
      assert.ok(poses.at(-1).x_m - poses[0].x_m > (staged ? 3 : 5));
      assert.ok(waits.some(row => row.speed_mps === 0));
      if (!rotated) assert.ok(returned[lane.follower].inserted_tick > lane.clear_tick);
    }
  }
  if (solver) {
    const { rawContacts } = solve;
    assert.ok(rawContacts.length > 0, "Expected a collision from PhysicsWorld");
    assert.equal(contacts.length, rawContacts.length);
    for (const [index, { origin_ns, tick, solver_event }] of rawContacts.entries()) {
      const { tick: solverTick, contact_time_ns, ...raw } = JSON.parse(JSON.stringify(solver_event));
      const contact = contacts[index];
      assert.equal(tick, solverTick + physicalFrames[0].tick);
      assert.deepEqual(contact, { ...raw, source: "external_physics", tick, decision_tick: tick - 1,
        contact_time_ns: origin_ns + contact_time_ns });
      assert.equal(actions[tick - 1].physics.contact_time_basis, "target-step");
      assert.equal(contact.kind, "object");
      assert.ok(contact.normal_impulse_ns > 0 && contact.dissipated_energy_j > 0);
    }
    for (const lane of wrecks) {
      const id = `sumo:${lane.lead}`;
      const firstContact = contacts.find(row => row.agent_ids.includes(id));
      assert.equal(lane.physicalFrames[0].disabled, false);
      assert.equal(lane.physicalFrames.find(row => row.disabled).tick, firstContact.tick);
      assert.ok(firstContact.damage[firstContact.agent_ids.indexOf(id)].newly_disabled);
    }
  } else assert.deepEqual(contacts, []);
  assert.equal(pedestrianWait.length > 0, pedestrian);
  assert.equal(walkerPresence.length > 0, pedestrian);
  assert.equal(pedestrianFrames.length > 0, pedestrian);
  if (pedestrian) {
    assert.ok(pedestrianWait.at(-1) < walkerPresence[0]);
    assert.ok(pedestrianFrames[0] >= walkerPresence[0] && pedestrianFrames.at(-1) <= walkerPresence.at(-1) + 1);
    assert.ok(destination.lead > walkerPresence.at(-1));
  }

  const paths = { actions: join(output, "actions.jsonl"), replay: join(output, "replay.jsonl"), transport: join(output, "transport.jsonl") };
  const records = { actions, replay, transport };
  const hashes = Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([key, path]) => {
    const log = jsonl(records[key]);
    await writeFile(path, log);
    return [key, hash(log)];
  })));
  assert.equal(await offlineReplayHash(manifest, paths.actions), hashes.replay);
  const report = { version, ticks, departure, destination, returned, removed, physical_frames: physicalFrames,
    follower_wait: followerWait, pedestrian_pending_ticks: pedestrianWait, pedestrian_presence_ticks: walkerPresence,
    lead_pedestrian_wait_ticks: pedestrianFrames, totals: bridge.totals, hashes,
    ...(solver && { solver_substep_s: solverSubstepS, raw_solver_contacts: solve.rawContacts, junction_contacts: contacts }),
    ...(staged && { lane_observations: lanes }), ...(rotated && solver && { solver_rest_tick: solve.restTick }),
    checks: { offline_replay_identical: true, conservation_violations: 0, sumo_collisions: 0, sumo_teleports: 0,
      junction_overlapping_frames: 0, ...(pedestrian && { sumo_person_ids_empty: true }) } };
  await writeFile(join(output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

test("live SUMO keeps disabled vehicle ownership through moving, settled and cleared Junction states", {
  skip: liveSkip,
  timeout: 90_000,
}, async t => {
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, "synthetic-live-sumo-incident-"));
  t.diagnostic(`Artifacts: ${directory}`);
  const inputs = await fixture(directory, { incident: true });
  const baseline = await incidentRun(directory, "baseline", inputs);
  const disabled = await incidentRun(directory, "incident", inputs, { incident: true });
  const repeat = await incidentRun(directory, "incident-repeat", inputs, { incident: true });
  assert.deepEqual(repeat, disabled);
  assert.ok(disabled.destination.follower > baseline.destination.follower);
  assert.equal(disabled.destination["late-reference"], baseline.destination["late-reference"]);
  assert.deepEqual(disabled.returned["late-reference"], baseline.returned["late-reference"]);

  const pedestrianDirectory = join(directory, "zebra");
  const pedestrianInputs = await fixture(pedestrianDirectory, { incident: true, pedestrian: true });
  const walking = await incidentRun(pedestrianDirectory, "pedestrian", pedestrianInputs, { pedestrian: true });
  assert.ok(walking.destination.lead > baseline.destination.lead);
  assert.equal(walking.destination["late-reference"], baseline.destination["late-reference"]);
  const result = {
    ticks_per_run: ticks, takeover_tick: disabled.physical_frames[0].tick,
    settled_tick: disabled.physical_frames.find(row => row.state === "settled").tick, clearance_tick: clearanceTick,
    follower_arrival_ticks: [baseline.destination.follower, disabled.destination.follower],
    follower_obstruction_ticks: disabled.follower_wait.length, reference_arrival_tick: baseline.destination["late-reference"],
    incident_repeat_identical: true, pedestrian_pending_ticks: walking.pedestrian_pending_ticks.length,
    pedestrian_presence_ticks: [walking.pedestrian_presence_ticks[0], walking.pedestrian_presence_ticks.at(-1)],
    lead_pedestrian_wait_ticks: walking.lead_pedestrian_wait_ticks.length, lead_arrival_ticks: [baseline.destination.lead, walking.destination.lead],
    walker_exchanged_with_sumo: false,
  };
  await writeFile(join(directory, "report.json"), `${JSON.stringify(result, null, 2)}\n`);
  t.diagnostic(JSON.stringify(result));
});

test("live SUMO transports a PhysicsWorld collision and deterministically clears the lead vehicle", {
  skip: liveSkip,
  timeout: 90_000,
}, async t => {
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, "synthetic-live-sumo-physics-world-"));
  t.diagnostic(`Artifacts: ${directory}`);
  const inputs = await fixture(directory, { incident: true });
  const baseline = await incidentRun(directory, "baseline", inputs);
  const collision = await incidentRun(directory, "collision", inputs, { solver: true });
  const repeat = await incidentRun(directory, "collision-repeat", inputs, { solver: true });
  assert.deepEqual(repeat, collision);
  assert.ok(collision.destination.follower > baseline.destination.follower);
  assert.equal(collision.destination["late-reference"], baseline.destination["late-reference"]);
  assert.deepEqual(collision.returned["late-reference"], baseline.returned["late-reference"]);
  const firstContact = collision.junction_contacts[0];
  assert.ok(collision.follower_wait.some(row => row.tick > firstContact.tick && row.speed_mps === 0));
  const result = {
    ticks_per_run: ticks, solver_substep_s: solverSubstepS, takeover_tick: collision.physical_frames[0].tick,
    solver_contacts: collision.junction_contacts.length, first_contact_tick: firstContact.tick,
    first_contact_time_ns: firstContact.contact_time_ns, first_contact_speed_mps: firstContact.relative_speed_mps,
    first_contact_dissipated_energy_j: firstContact.dissipated_energy_j,
    settled_tick: collision.physical_frames.find(row => row.state === "settled").tick, clearance_tick: clearanceTick,
    follower_arrival_ticks: [baseline.destination.follower, collision.destination.follower],
    follower_obstruction_ticks: collision.follower_wait.length, reference_arrival_tick: baseline.destination["late-reference"],
    independent_collision_repeat_identical: true, hashes: collision.hashes,
  };
  await writeFile(join(directory, "report.json"), `${JSON.stringify(result, null, 2)}\n`);
  t.diagnostic(JSON.stringify(result));
});

test("live SUMO preserves lane-specific recovery during staged clearance of a two-lane accident", {
  skip: liveSkip,
  timeout: 90_000,
}, async t => {
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, "synthetic-live-sumo-staged-incident-"));
  t.diagnostic(`Artifacts: ${directory}`);
  const inputs = await fixture(directory, { stagedIncident: true });
  const baseline = await incidentRun(directory, "baseline", inputs, { staged: true });
  const crash = await incidentRun(directory, "staged-clearance", inputs, { staged: true, solver: true });
  assert.equal(crash.junction_contacts.length, 2);
  const [first, second] = crash.lane_observations;
  const return0 = crash.returned[first.follower].inserted_tick;
  assert.ok(first.clear_tick < return0 && return0 < second.clear_tick);
  assert.ok(second.followerWait.some(row => row.tick === return0 && row.speed_mps === 0));
  assert.ok(second.physicalFrames.some(row => row.tick === return0 && row.state === "settled"));
  assert.equal(crash.destination["late-reference"], baseline.destination["late-reference"]);
  assert.deepEqual(crash.returned["late-reference"], baseline.returned["late-reference"]);
  const lanes = crash.lane_observations.map(row => {
    assert.ok(crash.destination[row.follower] > baseline.destination[row.follower]);
    return { lane_id: row.lane_id, first_contact_time_ns: crash.junction_contacts.find(event => event.agent_ids.includes(`sumo:${row.lead}`)).contact_time_ns,
      settled_tick: row.physicalFrames.find(pose => pose.state === "settled").tick, clearance_tick: row.clear_tick,
      follower_wait_ticks: row.followerWait.length, follower_sumo_return_tick: crash.returned[row.follower].inserted_tick,
      follower_destination_ticks: [baseline.destination[row.follower], crash.destination[row.follower]] };
  });
  const result = { ticks_per_run: ticks, lanes, late_reference_destination_tick: crash.destination["late-reference"],
    second_lane_still_stopped_at_first_lane_return: true, baseline_hashes: baseline.hashes, incident_hashes: crash.hashes };
  await writeFile(join(directory, "report.json"), `${JSON.stringify(result, null, 2)}\n`);
  t.diagnostic(JSON.stringify(result));
});

async function runForceLimitedRecovery(t, staged) {
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, "synthetic-live-sumo-force-limited-tow-"));
  const inputs = await fixture(directory, { incident: !staged, towRecovery: staged ? "staged" : true });
  const { world, bridge, observation: initial } = createBridge(inputs);
  const lanes = staged ? stagedIncidentLanes : incidentLanes;
  const crash = solverIncidentFixture(lanes.map(row => ({ ...row, clear_tick: null })));
  const phases = lanes.map(({ lead, follower, lane_id }, index) => ({
    follower, lane_id, loadId: `sumo:${lead}`, towId: index === 0 ? "sumo:tow" : "sumo:tow-adjacent",
    turn: index === 0 ? -0.95 : 0.95, grip: index === 0 ? 0.45 : 0.2, responseDelay: index === 0 ? 0 : 115,
    receivingLane: `corridor_${index}`,
  }));
  const custody = new SumoReturnQueue(stepS);
  let observation = initial;
  const actions = [];
  const control = context => {
    const { target_tick: tick, observation } = context;
    const physics = { ...crash.control(context)?.physics };
    const speedCaps = [];
    for (const phase of phases) {
      const { loadId, towId, turn, grip, responseDelay } = phase;
      if (phase.cleanupTick) continue;
      if (phase.stopTick && phase.roadClearTick) {
        (physics.cleared ??= []).push(loadId, towId);
        continue;
      }
      const tow = observation.agents.find(row => row.id === towId);
      const load = observation.agents.find(row => row.id === loadId);
      phase.holdTow ||= tow?.position_m[0] >= -27;
      let attaching = false;
      if (!phase.maneuver && load?.physics_state === "settled" && phase.followerStopped &&
          tick > phase.followerStopped + responseDelay && tow && phase.holdTow && Math.hypot(...tow.velocity_mps) < 1e-8) {
        const rearOffset = tow.length_m / 2;
        const [tx, ty, tz] = tow.position_m;
        const drawbar = tx - rearOffset - load.position_m[0];
        assert.ok(drawbar > load.length_m / 2 && drawbar < 28 && Math.abs(tow.yaw_rad) < 1e-8 &&
          Math.abs(load.yaw_rad) < 1e-8 && Math.abs(ty - load.position_m[1]) < 1e-8,
        JSON.stringify({ loadId, drawbar, tow: tow.position_m, load: load.position_m, load_yaw: load.yaw_rad }));
        phase.maneuver = createTowManeuver({ hitch_origin_m: [tx - rearOffset, ty, tz], radius_m: 28, turn_rad: turn,
          tow_rear_offset_m: rearOffset, load_hitch_offset_m: drawbar, tow_mass_kg: 6500, load_mass_kg: 1500,
          grip, braked_mass_fraction: 0.6, tow_rolling_coefficient: 0.012, load_rolling_coefficient: 0.03,
          max_speed_mps: 3.2, max_drive_force_n: 9000, max_brake_force_n: 6800 });
        phase.attachTick = tick;
        attaching = true;
      }
      if (!phase.maneuver) {
        if (phase.holdTow) speedCaps.push({ agent_id: towId, max_speed_mps: 0 });
        continue;
      }
      const sample = phase.maneuver.sample((tick - phase.attachTick) * stepS);
      phase.sample = sample;
      (physics.moving ??= []).push(
        { ...sample.load, agent_id: loadId, pitch_rad: load.pitch_rad, roll_rad: load.roll_rad,
          ...(attaching && { tow_vehicle_id: towId }) },
        { ...sample.tow, agent_id: towId, ...(attaching && { damage: { disabled: false } }) },
      );
    }
    return { ...(Object.keys(physics).length && { physics }), ...(speedCaps.length && { speed_caps: speedCaps }) };
  };
  const traci = await launchSumo(directory);
  try {
    await traci.subscribeSimulation([VAR.DEPARTED_IDS, VAR.ARRIVED_IDS, VAR.MIN_EXPECTED, VAR.TIME]);
    const session = new SumoBoundarySession({ traci, bridge, world, custody, control });
    for (let tick = 1; tick <= ticks; tick++) {
      const sim = await session.advanceSumo(tick);
      const { action, frame, check } = await session.stepJunction(observation);
      assert.deepEqual(check.problems, [], `Ownership mismatch at tick ${tick}`);
      observation = frame.observation;
      actions.push(action);
      for (const phase of phases) {
        const { loadId, towId, sample } = phase;
        if (sim[VAR.ARRIVED_IDS].includes(phase.follower)) phase.followerArrival = tick;
        const follower = observation.agents.find(row => row.id === `sumo:${phase.follower}`);
        if (follower?.wait_reason === "disabled_vehicle" && Math.hypot(...follower.velocity_mps) < 1e-8) {
          phase.followerStopped ??= tick;
        }
        const ids = [loadId, towId];
        if (action.physics?.moving?.some(row => row.agent_id === towId)) {
          const pair = observation.agents.filter(row => ids.includes(row.id));
          const sweeps = frame.events.filter(row => row.type === "vehicle_physics_motion" && ids.includes(row.agent_id));
          assert.equal(pair.length, 2);
          assert.equal(sweeps.length, 2);
          if (pair.every(row => !row.blocked_lane_ids.length) && sweeps.every(row => !row.swept_blocked_lane_ids.length)) {
            phase.roadClearTick ??= tick;
          }
          if (sample.distance_m > 0 && sample.speed_mps === 0) phase.stopTick ??= tick;
        }
        const removed = (frame.boundary.removed ?? []).filter(row => ids.includes(row.id));
        if (removed.length) {
          assert.deepEqual(sortedIds(removed.map(row => row.id)), sortedIds(ids));
          assert.ok(frame.events.some(row => row.type === "vehicle_tow_released" && row.agent_id === loadId && row.reason === "cleared"));
          phase.cleanupTick = tick;
        }
      }
    }
  } finally {
    await traci.close();
  }
  assert.equal(bridge.totals.removed, phases.length * 2);
  assert.equal(bridge.totals.arrived, phases.length);
  assert.equal(custody.completed.length, phases.length);
  const recovery = phases.map(phase => {
    const { lane_id, follower, attachTick, followerStopped, roadClearTick, stopTick, cleanupTick, followerArrival, maneuver } = phase;
    assert.ok(followerStopped < attachTick && attachTick < roadClearTick &&
      cleanupTick === Math.max(roadClearTick, stopTick) + 1 && followerArrival > roadClearTick);
    const receipt = custody.completed.find(row => row.sumo_id === follower);
    assert.equal(receipt.receiving_lane_id, phase.receivingLane);
    return { lane_id, follower_stopped_tick: followerStopped, attach_tick: attachTick, road_clear_tick: roadClearTick,
      stop_tick: stopTick, cleanup_tick: cleanupTick, follower_return_tick: receipt.inserted_tick, follower_arrival_tick: followerArrival,
      traction_limit_n: maneuver.traction_limit_n };
  });
  assert.ok(crash.rawContacts.length >= phases.length);
  if (staged) {
    const [first, second] = recovery;
    assert.ok(first.road_clear_tick < first.follower_return_tick && first.follower_return_tick < second.road_clear_tick,
      JSON.stringify(recovery));
  }
  const report = { steps: ticks, ...(staged ? { lanes: recovery } : recovery[0]), collision_events: crash.rawContacts.length,
    corridor_manifest: inputs.manifest };
  await Promise.all([
    writeFile(join(directory, "actions.jsonl"), jsonl(actions)),
    writeFile(join(directory, "report.json"), `${JSON.stringify(report, null, 2)}\n`),
  ]);
  t.diagnostic(`Artifacts: ${directory}\n${JSON.stringify(report)}`);
}

test("live SUMO resumes traffic after a force-limited tow clears a wreck", { skip: liveSkip, timeout: 90_000 },
  t => runForceLimitedRecovery(t, false));

test("live SUMO resumes lanes independently during staged force-limited towing", { skip: liveSkip, timeout: 90_000 },
  t => runForceLimitedRecovery(t, true));

test("live SUMO recovers each lane as one rotated PhysicsWorld wreck is towed across its footprint", {
  skip: liveSkip,
  timeout: 90_000,
}, async t => {
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, "synthetic-live-sumo-rotated-wreck-"));
  t.diagnostic(`Artifacts: ${directory}`);
  const inputs = await fixture(directory, { stagedIncident: "rotated" });
  const baseline = await incidentRun(directory, "baseline", inputs, { staged: true, rotated: true });
  const crash = await incidentRun(directory, "footprint-clearance", inputs, { staged: true, rotated: true, solver: true });
  assert.equal(crash.junction_contacts.length, 1);
  assert.equal(crash.totals.removed, 1);
  const initialWreck = crash.physical_frames.find(row => row.tick === crash.solver_rest_tick);
  assert.ok(Math.abs(initialWreck.yaw_rad) > 0.3 && initialWreck.tick < towFixture.first_tick && initialWreck.speed_mps === 0);
  assert.deepEqual(sortedIds(initialWreck.blocked_lane_ids), ["entry-0", "entry-1"]);
  const release0 = crash.physical_frames.find(row => row.tick >= towFixture.first_tick &&
    !row.blocked_lane_ids.includes("entry-0") && !row.swept_blocked_lane_ids?.includes("entry-0"));
  const release1 = crash.physical_frames.find(row => row.tick >= towFixture.next_tick &&
    !row.blocked_lane_ids.length && !row.swept_blocked_lane_ids?.length);
  assert.ok(release0 && release1);
  assert.deepEqual(release0.blocked_lane_ids, ["entry-1"]);
  assert.ok(release0.tick < release1.tick && release1.tick < towFixture.cleanup_tick);
  assert.ok(release0.y_m > initialWreck.y_m && release1.y_m > release0.y_m);
  assert.equal(release0.yaw_rad, initialWreck.yaw_rad);
  assert.equal(release1.yaw_rad, initialWreck.yaw_rad);
  const returned0 = crash.returned.follower.inserted_tick;
  assert.ok(release0.tick < returned0 && returned0 < release1.tick);
  assert.ok(crash.lane_observations[1].followerWait.some(row => row.tick === returned0 && row.speed_mps === 0));
  assert.ok(crash.physical_frames.some(row => row.tick === returned0 && row.blocked_lane_ids.includes("entry-1")));
  assert.ok(crash.returned["follower-adjacent"].inserted_tick > release1.tick);
  assert.equal(crash.destination["late-reference"], baseline.destination["late-reference"]);
  const lanes = crash.lane_observations.map((row, index) => {
    assert.ok(crash.destination[row.follower] > baseline.destination[row.follower]);
    return { lane_id: row.lane_id, released_footprint: [release0, release1][index],
      follower_wait_ticks: row.followerWait.length, follower_sumo_return_tick: crash.returned[row.follower].inserted_tick,
      follower_destination_ticks: [baseline.destination[row.follower], crash.destination[row.follower]] };
  });
  const result = { ticks_per_run: ticks, contact_time_ns: crash.junction_contacts[0].contact_time_ns, solver_settled: initialWreck,
    lanes, cleanup_tick: towFixture.cleanup_tick, late_reference_destination_tick: crash.destination["late-reference"],
    baseline_hashes: baseline.hashes, incident_hashes: crash.hashes };
  await writeFile(join(directory, "report.json"), `${JSON.stringify(result, null, 2)}\n`);
  t.diagnostic(JSON.stringify(result));
});

test("live SUMO process loss during the first ownership transfer leaves a reproducible committed prefix", {
  skip: liveSkip,
  timeout: 90_000,
}, async t => {
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, "synthetic-live-sumo-interruption-"));
  t.diagnostic(`Artifacts: ${directory}`);
  const inputs = await fixture(directory);
  const { world, bridge, observation: initial } = createBridge(inputs);
  let observation = initial, interruption;
  const custody = new SumoReturnQueue(stepS);
  const traci = await launchSumo(directory);
  const actions = [], frames = [sceneMessage(inputs.scenario), initialFrame(initial)];
  const removedIds = [];
  try {
    await traci.subscribeSimulation([VAR.DEPARTED_IDS, VAR.ARRIVED_IDS, VAR.MIN_EXPECTED, VAR.TIME]);
    const removeVehicle = traci.removeVehicle.bind(traci);
    traci.removeVehicle = async id => {
      await removeVehicle(id);
      assert.ok(!(await traci.get(CMD.GET_VEHICLE, VAR.ID_LIST)).includes(id), "Real SUMO must remove the vehicle before fault injection");
      removedIds.push(id);
      const terminated = once(traci.process, "exit");
      assert.equal(traci.process.kill("SIGKILL"), true);
      await terminated;
      traci.assertConnected();
    };
    const session = new SumoBoundarySession({ traci, bridge, world, custody });
    for (let tick = 1; tick < 120; tick++) {
      await session.advanceSumo(tick);
      try {
        const { action, frame, check } = await session.stepJunction(observation);
        assert.deepEqual(check.problems, []);
        observation = frame.observation;
        actions.push(action);
        frames.push(frameMessage(frame));
      } catch (error) {
        assert.ok(error instanceof SumoBoundaryInterrupted);
        assert.equal(error.stage, "ownership exchange");
        assert.equal(error.tick, tick);
        assert.equal(error.lastCommittedTick, tick - 1);
        assert.ok(error.cause instanceof TraciConnectionError);
        interruption = error;
        break;
      }
    }
    assert.ok(interruption);
    assert.deepEqual(removedIds, ["target"]);
    const totals = { ...bridge.totals };
    await assert.rejects(session.stepJunction(observation), error => error === interruption);
    await assert.rejects(session.advanceSumo(interruption.tick), error => error === interruption);
    await assert.rejects(session.advanceSumo(interruption.tick + 1), error => error === interruption);
    assert.deepEqual(removedIds, ["target"]);
    assert.deepEqual(bridge.totals, totals);
    assert.equal(custody.completed.length, 0);
  } finally {
    await traci.close();
    await writeFile(join(directory, "interrupted-sumo.log"), traci.stderr);
  }
  const prefix = { actions: jsonl(actions), replay: jsonl(frames) };
  await Promise.all(Object.entries(prefix).map(([name, log]) => writeFile(join(directory, `interrupted-${name}.jsonl`), log)));
  const fresh = await live(directory, "fresh-run", inputs, false);
  for (const [name, log] of Object.entries(prefix)) {
    const restarted = await readFile(join(directory, "fresh-run", `${name}.jsonl`), "utf8");
    assert.ok(restarted.startsWith(log), `Fresh ${name} must reproduce every committed step before interruption`);
  }
  const report = { interrupted_tick: interruption.tick, stage: interruption.stage, last_committed_tick: interruption.lastCommittedTick,
    removed_before_interruption: removedIds, no_duplicate_commands_after_failure: true,
    fresh_run_reproduced_committed_prefix: true, fresh_run_arrival_ticks: fresh.destination,
    prefix_hashes: Object.fromEntries(Object.entries(prefix).map(([name, log]) => [name, hash(log)])) };
  await writeFile(join(directory, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  t.diagnostic(JSON.stringify(report));
});

test("joint checkpoint resumes a new SUMO process and reconstructs Junction at the same committed tick", {
  skip: liveSkip,
  timeout: 90_000,
}, async t => {
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, "synthetic-live-sumo-checkpoint-"));
  t.diagnostic(`Artifacts: ${directory}`);
  const inputs = await fixture(directory, { incident: true });
  const { scenario } = inputs;
  const continuous = await incidentRun(directory, "continuous", inputs);
  const { world, bridge, observation: initial } = createBridge(inputs);
  const custody = new SumoReturnQueue(stepS);
  const traci = await launchSumo(directory, SUMO_CHECKPOINT_OPTIONS);
  const actionRows = [], frames = [sceneMessage(scenario), initialFrame(initial)];
  const checkpointTick = 65, inputFiles = ["network.net.xml", "trips.rou.xml"];
  let observation = initial, reference;
  try {
    await traci.subscribeSimulation([VAR.DEPARTED_IDS, VAR.ARRIVED_IDS, VAR.MIN_EXPECTED, VAR.TIME]);
    const session = new SumoBoundarySession({ traci, bridge, world, custody, checkpointing: true });
    for (let tick = 1; tick <= checkpointTick; tick++) {
      await session.advanceSumo(tick);
      const { action, frame, check } = await session.stepJunction(observation);
      assert.deepEqual(check.problems, []);
      observation = frame.observation;
      actionRows.push(action);
      frames.push(frameMessage(frame));
    }
    assert.deepEqual([...bridge.vehicles.keys()], ["follower"]);
    assert.equal(custody.isCoreOwned("lead"), true);
    assert.equal(custody.waitingCount, 0);
    assert.ok(observation.agents.some(row => row.id === leadCoreId));
    const actions = jsonl(actionRows);
    await assert.rejects(saveJointVehicleCheckpoint(join(directory, "bad-journal"), { session, scenario, actions: actions + "{}\n", inputFiles }),
      /exact committed journal/i);
    reference = await saveJointVehicleCheckpoint(join(directory, "checkpoint"), { session, scenario, actions, inputFiles });

    // The failed process moves one native step past the saved point without publishing a Junction commit.
    await session.advanceSumo(checkpointTick + 1);
    await assert.rejects(saveJointVehicleCheckpoint(join(directory, "partial"), { session, scenario, actions, inputFiles }), /without a matching Junction step/i);
    const ended = once(traci.process, "exit");
    assert.equal(traci.process.kill("SIGKILL"), true);
    await ended;
    await assert.rejects(session.stepJunction(observation), SumoBoundaryInterrupted);
  } finally {
    await traci.close();
    await writeFile(join(directory, "interrupted-sumo.log"), traci.stderr);
  }

  const resumeInputs = { scenario, createBridge: coreWorld => createBridge(inputs, coreWorld).bridge };
  await assert.rejects(restoreJointVehicleCheckpoint({ ...reference, manifestSha256: "0".repeat(64) }, resumeInputs), /trusted reference/i);
  await assert.rejects(restoreJointVehicleCheckpoint(reference, { ...resumeInputs, createBridge(coreWorld) {
    const wrong = resumeInputs.createBridge(coreWorld);
    wrong.half -= 1;
    return wrong;
  } }), /bridge configuration differs/i);
  let restored = await restoreJointVehicleCheckpoint(reference, resumeInputs);
  const destinations = {};
  const secondCheckpointTick = 170;
  let pendingReturnCheckpointTick;
  try {
    assert.deepEqual(restored.observation, observation);
    assert.equal(restored.observation.tick, checkpointTick);
    assert.deepEqual([...restored.bridge.vehicles.keys()], ["follower"]);
    assert.equal(restored.custody.isCoreOwned("lead"), true);
    for (let tick = checkpointTick + 1; tick <= ticks; tick++) {
      const sim = await restored.session.advanceSumo(tick);
      for (const id of sim[VAR.ARRIVED_IDS]) {
        if (!restored.custody.isCoreOwned(id) && !restored.custody.isAwaitingSumo(id)) destinations[id] = tick;
      }
      const { action, frame, check } = await restored.session.stepJunction(observation);
      assert.deepEqual(check.problems, []);
      assert.deepEqual(sortedIds(await restored.traci.get(CMD.GET_VEHICLE, VAR.ID_LIST)), sortedIds(restored.bridge.vehicles.keys()));
      observation = frame.observation;
      actionRows.push(action);
      frames.push(frameMessage(frame));
      if (!pendingReturnCheckpointTick && restored.custody.waitingCount > 0) {
        const pendingIds = restored.custody.waiting.map(row => row.sumo_id);
        const pendingReference = await saveJointVehicleCheckpoint(join(directory, "pending-return"),
          { session: restored.session, scenario, actions: jsonl(actionRows), inputFiles });
        await restored.traci.close();
        restored = await restoreJointVehicleCheckpoint(pendingReference, resumeInputs);
        assert.deepEqual(restored.observation, observation);
        assert.deepEqual(restored.custody.waiting.map(row => row.sumo_id), pendingIds);
        pendingReturnCheckpointTick = tick;
      }
      if (tick === secondCheckpointTick) {
        assert.deepEqual([...restored.bridge.vehicles.keys()], ["lead"]);
        assert.equal(restored.custody.isCoreOwned("follower"), true);
        assert.equal(restored.custody.completed.length, 1);
        const secondReference = await saveJointVehicleCheckpoint(join(directory, "after-return-checkpoint"),
          { session: restored.session, scenario, actions: jsonl(actionRows), inputFiles });
        await restored.traci.close();
        await writeFile(join(directory, "first-resumed-sumo.log"), restored.traci.stderr);
        restored = await restoreJointVehicleCheckpoint(secondReference, resumeInputs);
        assert.deepEqual(restored.observation, observation);
        assert.deepEqual(restored.custody.completed, [continuous.returned.lead]);
      }
    }
  } finally {
    await restored.traci.close();
    await writeFile(join(directory, "resumed-sumo.log"), restored.traci.stderr);
  }
  assert.ok(pendingReturnCheckpointTick);
  const logs = { actions: jsonl(actionRows), replay: jsonl(frames) };
  for (const [key, data] of Object.entries(logs)) {
    await writeFile(join(directory, `resumed-${key}.jsonl`), data);
    assert.equal(hash(data), continuous.hashes[key], `Resumed ${key} differs from continuous execution`);
  }
  assert.deepEqual(destinations, continuous.destination);
  assert.deepEqual(restored.bridge.totals, continuous.totals);
  assert.deepEqual(restored.custody.completed, Object.values(continuous.returned));
  const report = { checkpoint_tick: checkpointTick, interrupted_sumo_tick: checkpointTick + 1, core_owner_at_checkpoint: "lead",
    exterior_at_checkpoint: "follower", after_return_checkpoint_tick: secondCheckpointTick, after_return_sumo_owner: "lead",
    pending_return_checkpoint_tick: pendingReturnCheckpointTick, resumed_destination_ticks: destinations,
    same_native_return_receipts: true, same_execution_as_continuous: true, action_sha256: hash(logs.actions), replay_sha256: hash(logs.replay),
    checkpoint_manifest_sha256: reference.manifestSha256 };
  await writeFile(join(directory, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  t.diagnostic(JSON.stringify(report));
});

function chainedCollision(coreIds) {
  const telemetry = { raw_contacts: [], initial: [], settled: null };
  const contacted = new Set();
  const brake = { brake: 0.7, steer: 0 };
  let solver, originNs;
  const control = ({ observation, target_tick: tick }) => {
    if (tick === pileupClearanceTick) {
      assert.ok(telemetry.settled, "All crashed vehicles must settle before clearance");
      return { physics: { cleared: coreIds } };
    }
    if (telemetry.settled) return;
    if (!solver) {
      const actors = coreIds.map(id => observation.agents.find(row => row.id === id));
      if (actors.some(row => row === undefined)) return;
      assert.ok(actors.every(row => row.velocity_mps[0] > 0 && row.physics_state === undefined));
      for (let i = 1; i < actors.length; i++) {
        assert.ok(actors[i - 1].position_m[0] - actors[i].position_m[0] > (actors[i - 1].length_m + actors[i].length_m) / 2);
      }
      telemetry.initial = actors;
      originNs = observation.time_ns;
      solver = PhysicsWorld.fromImpactScenario({ impact: { restitution: 0.15,
        bodies: actors.map(row => ({ ...row, mass_kg: 1500 })) } }, { tyres: true, substep: solverSubstepS, detach: false });
      solver.setControl(coreIds[0], brake);
    }
    const result = solver.step(stepS);
    for (const event of result.events) {
      assert.equal(event.kind, "rear_end");
      assert.ok(event.normal_impulse_ns > 0 && event.dissipated_energy_j >= 0);
      telemetry.raw_contacts.push({ tick, origin_ns: originNs, event: structuredClone(event) });
      for (const id of event.agent_ids) {
        assert.ok(coreIds.includes(id));
        contacted.add(id);
        solver.setControl(id, brake);
      }
    }
    const states = solver.observation({ wheelTelemetry: true });
    const settled = contacted.size === coreIds.length && states.every(row => row.speed_mps <= 0.01 && Math.abs(row.yaw_rate_rad_s) <= 0.01);
    if (settled) telemetry.settled = { tick, states };
    return { physics: corridorPhysicsWorldFrame(result, states, solver.objects(), originNs, { settled, wheelTelemetry: true }) };
  };
  return { control, telemetry };
}

async function pileupRun(directory, inputs, name, count, takeOver) {
  const output = join(directory, name);
  await mkdir(output);
  const crashIds = pileupIds(count), coreIds = crashIds.map(id => `sumo:${id}`);
  const originalIds = [...crashIds, "follower", "late-reference"];
  const { world, bridge, observation: initial } = createBridge(inputs);
  const custody = new SumoReturnQueue(stepS);
  const physics = takeOver ? chainedCollision(coreIds) : undefined;
  const traci = await launchSumo(directory);
  const actions = [], frames = [sceneMessage(inputs.scenario), initialFrame(initial)], trace = [];
  const departures = {}, destinations = {}, contacts = [], sustained = [], removed = [], waits = [];
  let observation = initial, takeoverTick, expected;
  try {
    assert.deepEqual(await traci.version(), { api: 22, name: "SUMO 1.28.0" });
    await traci.subscribeSimulation([VAR.DEPARTED_IDS, VAR.ARRIVED_IDS, VAR.MIN_EXPECTED, VAR.TIME, startingTeleportIds, collidingVehicleIds]);
    const session = new SumoBoundarySession({ traci, bridge, world, custody, control: physics?.control });
    for (let tick = 1; tick <= pileupTicks; tick++) {
      const simulation = await session.advanceSumo(tick);
      expected = simulation[VAR.MIN_EXPECTED];
      assert.deepEqual(simulation[startingTeleportIds], [], `Unexpected SUMO teleport at tick ${tick}`);
      assert.deepEqual(simulation[collidingVehicleIds], [], `Unexpected SUMO collision at tick ${tick}`);
      for (const id of simulation[VAR.DEPARTED_IDS]) (departures[id] ??= []).push(tick);
      for (const id of simulation[VAR.ARRIVED_IDS]) {
        if (custody.isCoreOwned(id) || custody.isAwaitingSumo(id)) continue;
        assert.ok(!destinations[id] && custody.completed.some(row => row.sumo_id === id));
        destinations[id] = tick;
      }
      const { action, frame, check } = await session.stepJunction(observation);
      assert.deepEqual(check.problems, [], `Vehicle conservation at tick ${tick}`);
      observation = frame.observation;
      const exterior = sortedIds(await traci.get(CMD.GET_VEHICLE, VAR.ID_LIST));
      assert.deepEqual(exterior, sortedIds(bridge.vehicles.keys()));
      const owned = originalIds.filter(id => custody.isCoreOwned(id));
      const awaiting = custody.waiting.map(row => row.sumo_id);
      removed.push(...(frame.boundary.removed ?? []));
      const cleared = removed.map(row => bridge.trips.get(row.id).sumo_id);
      assert.deepEqual(sortedIds([...exterior, ...owned, ...awaiting, ...cleared, ...Object.keys(destinations)]),
        sortedIds(Object.keys(departures)), `Exact ID partition at tick ${tick}`);
      const physical = observation.agents.filter(row => row.physics_state);
      const bodies = observation.agents.map(actor => ({ physics: Boolean(actor.physics_state), body: footprint(actor) }));
      assert.ok(bodies.every((a, i) => bodies.slice(i + 1).every(b => (a.physics && b.physics) || !footprintsOverlap(a.body, b.body))),
        `A traffic-controlled vehicle overlaps another body at tick ${tick}`);
      if (physical.length) {
        takeoverTick ??= tick;
        assert.deepEqual(sortedIds(physical.map(row => row.id)), sortedIds(coreIds));
        for (const actor of physical) {
          const id = bridge.trips.get(actor.id).sumo_id;
          assert.ok(owned.includes(id) && !exterior.includes(id) && !awaiting.includes(id));
          assert.equal(frame.applied_actions[actor.id], undefined);
          assert.deepEqual(departures[id], [departures[id][0]]);
          assert.ok(actor.blocked_lane_ids.length > 0);
          assert.equal(actor.wheels.length, 4);
          assert.ok(actor.wheels.some(wheel => wheel.load_n > 0));
          if (actor.physics_state === "moving") assert.equal(actor.wheel_telemetry_tick, tick);
        }
      }
      const frameContacts = frame.events.filter(row => row.type === "contact");
      assert.deepEqual(frameContacts.map(({ tick: eventTick, decision_tick, source, type, ...row }) => {
        assert.equal(eventTick, tick);
        assert.equal(decision_tick, tick - 1);
        assert.equal(source, "external_physics");
        assert.ok((tick - 1) * 100_000_000 <= row.contact_time_ns && row.contact_time_ns <= tick * 100_000_000);
        return row;
      }), action.physics?.contacts ?? []);
      contacts.push(...frameContacts);
      const frameSustained = frame.events.filter(row => row.type === "contact_sustained");
      assert.deepEqual(frameSustained.map(({ tick: eventTick, decision_tick, source, type, start_time_ns, end_time_ns, ...row }) => {
        assert.equal(eventTick, tick);
        assert.equal(decision_tick, tick - 1);
        assert.equal(source, "external_physics");
        assert.equal(start_time_ns, (tick - 1) * 100_000_000);
        assert.equal(end_time_ns, tick * 100_000_000);
        return row;
      }), action.physics?.sustained_contacts ?? []);
      sustained.push(...frameSustained);
      const follower = observation.agents.find(row => row.id === followerCoreId);
      if (follower?.wait_reason === "disabled_vehicle") waits.push({ tick, speed_mps: follower.velocity_mps[0] });
      actions.push(action);
      frames.push(frameMessage(frame));
      trace.push({ tick, exterior, owned, awaiting, cleared, physical: physical.map(row => ({ id: row.id, state: row.physics_state })),
        departed: simulation[VAR.DEPARTED_IDS], arrived: simulation[VAR.ARRIVED_IDS] });
    }
  } finally {
    await traci.close();
    await writeFile(join(output, "sumo.log"), traci.stderr);
  }
  assert.equal(expected, 0);
  assert.deepEqual([custody.coreCount, custody.waitingCount, bridge.vehicles.size, bridge.openCrossings()], [0, 0, 0, 0]);
  assert.deepEqual(bridge.unseen, []);
  assert.deepEqual(bridge.skips, []);
  assert.deepEqual(sortedIds(Object.keys(departures)), sortedIds(originalIds));
  const finished = takeOver ? ["follower", "late-reference"] : originalIds;
  assert.deepEqual(sortedIds(Object.keys(destinations)), sortedIds(finished));
  for (const id of finished) {
    const receipt = custody.completed.find(row => row.sumo_id === id);
    assert.equal(receipt?.core_id, `sumo:${id}`);
    assert.deepEqual(departures[id], [departures[id][0], receipt.inserted_tick]);
    assert.ok(departures[id][0] < receipt.queued_tick && receipt.queued_tick < receipt.inserted_tick && receipt.inserted_tick < destinations[id]);
  }
  assert.deepEqual(bridge.totals, { departed: originalIds.length, arrived: finished.length, crossed: originalIds.length, submitted: originalIds.length,
    rejected: 0, requested: originalIds.length, entered: originalIds.length, exited: finished.length, removed: takeOver ? count : 0 });
  if (physics) {
    const { telemetry } = physics;
    assert.equal(contacts.length, telemetry.raw_contacts.length);
    const neighbours = new Set();
    const contacted = new Set();
    const firstContacts = [];
    const raw = JSON.parse(JSON.stringify(telemetry.raw_contacts));
    for (const contact of contacts) {
      const original = raw.find(({ tick, origin_ns, event }) => tick === contact.tick &&
        origin_ns + event.contact_time_ns === contact.contact_time_ns && event.agent_ids.join("|") === contact.agent_ids.join("|"));
      assert.ok(original, `Published contact lacks matching PhysicsWorld event at ${contact.contact_time_ns}`);
      const { tick: solverTick, ...event } = original.event;
      assert.equal(contact.tick, takeoverTick + solverTick);
      assert.deepEqual(contact, { ...event, source: "external_physics", tick: original.tick, decision_tick: original.tick - 1,
        contact_time_ns: original.origin_ns + event.contact_time_ns });
      raw.splice(raw.indexOf(original), 1);
      neighbours.add(sortedIds(contact.agent_ids).join("|"));
      if (contact.agent_ids.some(id => !contacted.has(id))) firstContacts.push(contact);
      for (const id of contact.agent_ids) contacted.add(id);
    }
    assert.deepEqual(sortedIds(neighbours), coreIds.slice(1).map((id, index) => sortedIds([coreIds[index], id]).join("|")));
    assert.equal(firstContacts.length, count - 1);
    assert.deepEqual(removed, coreIds.map(id => ({ id, tick: pileupClearanceTick, reason: "disabled_vehicle_cleared" })));
    for (const id of crashIds) assert.equal(departures[id].length, 1);
    assert.ok(telemetry.settled.tick < pileupClearanceTick);
    assert.ok(waits.some(row => row.speed_mps === 0));
    assert.ok(custody.completed.find(row => row.sumo_id === "follower").inserted_tick > pileupClearanceTick);
  } else assert.deepEqual([removed.length, contacts.length, sustained.length, waits.length], [0, 0, 0, 0]);
  const logs = { actions: jsonl(actions), replay: jsonl(frames), transport: jsonl(trace) };
  await Promise.all(Object.entries(logs).map(([key, bytes]) => writeFile(join(output, `${key}.jsonl`), bytes)));
  const hashes = Object.fromEntries(Object.entries(logs).map(([key, bytes]) => [key, hash(bytes)]));
  assert.equal(await offlineReplayHash(inputs.manifest, join(output, "actions.jsonl")), hashes.replay);
  const report = { departures, destinations, contacts, sustained, removed, waits, takeover_tick: takeoverTick,
    ...(physics && { solver: physics.telemetry }), receipts: custody.completed, hashes, totals: bridge.totals };
  await writeFile(join(output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

test("live SUMO transfers 2, 5 and 7 coexisting vehicles into a PhysicsWorld chain collision", {
  skip: liveSkip,
  timeout: 90_000,
}, async t => {
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, "synthetic-live-sumo-pileup-"));
  t.diagnostic(`Artifacts: ${directory}`);
  const cases = [];
  for (const count of [2, 5, 7]) {
    const folder = join(directory, `vehicles-${count}`);
    const inputs = await fixture(folder, { pileup: count });
    const baseline = await pileupRun(folder, inputs, "baseline", count, false);
    const collision = await pileupRun(folder, inputs, "collision", count, true);
    assert.ok(collision.destinations.follower > baseline.destinations.follower);
    assert.equal(collision.destinations["late-reference"], baseline.destinations["late-reference"]);
    assert.deepEqual(collision.receipts.find(row => row.sumo_id === "late-reference"), baseline.receipts.find(row => row.sumo_id === "late-reference"));
    if (count === 7) assert.deepEqual(await pileupRun(folder, inputs, "collision-repeat", count, true), collision);
    cases.push({ vehicles: count, takeover_tick: collision.takeover_tick, contacts: collision.contacts.length, sustained_contacts: collision.sustained.length,
      first_contact_time_ns: collision.contacts[0].contact_time_ns, settled_tick: collision.solver.settled.tick, cleared_tick: pileupClearanceTick,
      follower_arrival_ticks: [baseline.destinations.follower, collision.destinations.follower], follower_obstruction_ticks: collision.waits.length,
      reference_arrival_tick: collision.destinations["late-reference"], hashes: collision.hashes });
  }
  const result = { ticks_per_run: pileupTicks, solver_substep_s: solverSubstepS, cases, seven_vehicle_repeat_identical: true };
  await writeFile(join(directory, "report.json"), `${JSON.stringify(result, null, 2)}\n`);
  t.diagnostic(JSON.stringify(result));
});
