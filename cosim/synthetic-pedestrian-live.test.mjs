import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { InvalidBoundaryAction } from "../research/corridor-boundary.mjs";
import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { CorridorWorld, loadCorridorScenario } from "../research/corridor-world.mjs";
import { footprint, footprintsOverlap } from "../research/planar-footprints.mjs";
import { frameMessage, initialFrame, sceneMessage } from "../research/world-stream.mjs";
import { SumoBoundaryInterrupted, SumoBoundarySession } from "./boundary-transport.mjs";
import { OneWayBridge } from "./bridge.mjs";
import { restoreJointCheckpoint, saveJointCheckpoint, SUMO_PEDESTRIAN_CHECKPOINT_OPTIONS } from "./joint-checkpoint.mjs";
import { indexCoreMap, matchLanes } from "./lane-map.mjs";
import { SumoPedestrianExchange } from "./pedestrian-exchange.mjs";
import { readPedestrianPlan } from "./pedestrian-plan.mjs";
import { planSumoReturn, SumoReturnQueue } from "./return-traffic.mjs";
import { parseNet } from "./sumo-net.mjs";
import { CMD, TraciClient, VAR } from "./traci.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const verification = join(root, ".verification");
const sdk = join(verification, "sumo-1.28.0-native-sdk", "sumo-win64-1.28.0");
const exec = promisify(execFile);
const hash = data => createHash("sha256").update(data).digest("hex");
const jsonl = rows => rows.map(row => `${JSON.stringify(row)}\n`).join("");
const ticks = 600, half = 60, step = 0.1;
const personId = "walker";
const corePersonId = `sumo-person:${personId}`;
const walkEdges = ["walk-in", "walk-crossing", "walk-out", "walk-destination"];
const personType = "walker-type";
const binding = { crosswalk_id: "zebra", direction: 1, crossing_edge_id: "walk-crossing", exit_edge_id: "walk-out" };
const continuationStages = [
  { kind: "walk", edges: walkEdges, departure_pos_m: 0, arrival_pos_m: 6, speed_mps: 1.2 },
  { kind: "wait", edges: ["walk-destination"], arrival_pos_m: 6, duration_s: 3, activity: "transfer-pause" },
  { kind: "walk", edges: ["walk-destination", "walk-final"], departure_pos_m: 6, arrival_pos_m: 5, duration_s: 7 },
];

function binary(name) {
  const executable = process.platform === "win32" ? `${name}.exe` : name;
  return process.env.SUMO_HOME ? resolve(process.env.SUMO_HOME, "bin", executable) :
    existsSync(join(sdk, "bin", executable)) ? join(sdk, "bin", executable) : name;
}

async function fixture(directory, multiple = false) {
  const nodes = [
    ["west", -110, 0], ["west-core", -70, 0], ["east-core", 70, 0], ["east", 115, 0],
    ["walk-start", 0, -12], ["south-curb", 0, -2], ["north-curb", 0, 2], ["walk-exit", 0, 9], ["walk-end", 0, 16],
  ];
  const edges = [["approach", "west", "west-core"], ["corridor", "west-core", "east-core"], ["tail", "east-core", "east"],
    [walkEdges[0], "walk-start", "south-curb"], [walkEdges[1], "south-curb", "north-curb"],
    [walkEdges[2], "north-curb", "walk-exit"], [walkEdges[3], "walk-exit", "walk-end"]];
  if (multiple) {
    nodes.push(["walk-final-node", 0, 24]);
    edges.push(["walk-final", "walk-end", "walk-final-node"]);
  }
  const nodeXml = nodes.map(([id, x, y]) => `  <node id="${id}" x="${x}" y="${y}"/>`).join("\n");
  const edgeXml = edges.map(([id, from, to]) => `  <edge id="${id}" from="${from}" to="${to}" spreadType="center"` +
    (id.startsWith("walk-") ? ' speed="1.2" width="1.8" allow="pedestrian"/>' : ' speed="12" width="3.2" allow="passenger"/>')).join("\n");
  const stageXML = (multiple ? continuationStages : continuationStages.slice(0, 1)).map(stage => stage.kind === "wait" ?
    `    <stop duration="${stage.duration_s}" actType="${stage.activity}"/>` :
    `    <walk edges="${stage.edges.join(" ")}" arrivalPos="${stage.arrival_pos_m}" ${stage.speed_mps === undefined ?
      `duration="${stage.duration_s}"` : `speed="${stage.speed_mps}"`}/>`).join("\n");
  const routeXML = `<routes>
  <vType id="car" vClass="passenger" length="4.5" width="1.85" height="1.5" speedFactor="0.9" speedDev="0" sigma="0"/>
  <vType id="${personType}" vClass="pedestrian" length="0.5" width="0.5" maxSpeed="1.2" speedFactor="1" speedDev="0"/>
  <route id="through" edges="approach corridor tail"/>
  <person id="${personId}" type="${personType}" depart="0" departPos="0">
${stageXML}
  </person>
  <vehicle id="car" type="car" route="through" depart="1" departSpeed="max"/>
</routes>\n`;
  await Promise.all([
    writeFile(join(directory, "nodes.xml"), `<nodes>\n${nodeXml}\n</nodes>\n`),
    writeFile(join(directory, "edges.xml"), `<edges>\n${edgeXml}\n</edges>\n`),
    writeFile(join(directory, "trips.rou.xml"), routeXML),
  ]);
  await exec(binary("netconvert"), ["--node-files", "nodes.xml", "--edge-files", "edges.xml", "--output-file", "network.net.xml",
    "--no-internal-links", "true", "--offset.disable-normalization", "true"], { cwd: directory, windowsHide: true });
  const network = parseNet(await readFile(join(directory, "network.net.xml"), "utf8"));
  const lane = (id, from, to, successors) => ({ id, centerline_m: [[from, 0, 0], [to, 0, 0]], successors,
    speed_limit_mps: 12, width_m: 3.2, allowed_types: ["car"] });
  const manifest = await writeCorridorPackage({
    manifest: { schema_version: "0.1", scenario_id: "synthetic-live-sumo-pedestrian", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: ticks, closed_loop: { model: "lane-following-v1", external_flow: true,
        boundary_exchange: "synchronous-v1" } },
    map: { topology_version: "connected-3d-v1", lanes: [lane("entry", -half, -4, ["outlet"]), lane("outlet", 4, half, [])],
      movements: [{ id: "through", incoming_lane_id: "entry", outgoing_lane_id: "outlet", path_m: [[-4, 0, 0], [4, 0, 0]] }],
      stop_lines: [], signal_groups: [{ id: "walk", stop_line_ids: [], movement_ids: [] }],
      crosswalks: [{ id: "zebra", path_m: [[0, -2, 0], [0, 2, 0]], signal_group_id: "walk", conflict_movement_ids: ["through"] }] },
    signalIntervals: [{ signal_group_id: "walk", tick: 0, until_tick: 95, state: "red", source: "synthetic" },
      { signal_group_id: "walk", tick: 95, until_tick: ticks + 1, state: "green", source: "synthetic" }],
    arrivals: [],
  }, join(directory, "core"));
  const scenario = await loadCorridorScenario(manifest);
  const core = indexCoreMap(scenario.map, { half });
  const table = matchLanes(core, network, { half });
  return { network, scenario, manifest, core, table, multiple, routeHash: hash(routeXML) };
}

async function run(directory, name, { network, scenario, manifest, core, table, multiple }, exchange,
  { checkpointTicks = [], rejectFirst = true, pedestrianPlan, refusal, afterLaunch } = {}) {
  const output = join(directory, name);
  await mkdir(output);
  const world = new CorridorWorld();
  let observation = world.reset(scenario);
  const createBridge = world => new OneWayBridge({ core, table, network, half, step_s: step,
    planBoundaryArrival: row => world.planBoundaryArrival(row),
    planReturn: (vehicle, target) => planSumoReturn(network, vehicle.edges, target.edgeIndex, core.lanes.get(target.exit),
      vehicle.length, vehicle.vClass, vehicle.width) });
  const createPedestrians = () => new SumoPedestrianExchange({ map: scenario.map, network, bindings: [binding], pedestrianPlan });
  let bridge = createBridge(world), custody = new SumoReturnQueue(step), pedestrians = exchange ? createPedestrians() : undefined;
  const checkpointOptions = checkpointTicks.length ? SUMO_PEDESTRIAN_CHECKPOINT_OPTIONS : [];
  const walkingOptions = multiple ? ["--pedestrian.model", "nonInteracting"] : [];
  let traci = await TraciClient.launch(binary("sumo"), ["--net-file", "network.net.xml", "--route-files", "trips.rou.xml", "--step-length",
    String(step), "--seed", "42", "--time-to-teleport", "-1", "--collision.action", "warn", "--no-step-log", "--xml-validation", "never",
    ...checkpointOptions, ...walkingOptions],
  { cwd: directory, pinRoute: Boolean(pedestrianPlan) });
  const actions = [], frames = [sceneMessage(scenario), initialFrame(observation)], transport = [];
  const departures = [], destinations = [], coreEntries = [], coreExits = [], requests = [], vehicleWaits = [];
  const checkpoints = [], inputFiles = ["network.net.xml", "trips.rou.xml"];
  const stageTimeline = [];
  let vehicleDestination, originalStage, returnSample, version, remaining, rejectedTick, nativeProbe;
  let priorStageCount;
  try {
    await afterLaunch?.(traci);
    version = await traci.version();
    assert.deepEqual(version, { api: 22, name: "SUMO 1.28.0" });
    const teleported = 0x76, collisions = 0x81;
    await traci.subscribeSimulation([VAR.TIME, VAR.MIN_EXPECTED, VAR.DEPARTED_IDS, VAR.ARRIVED_IDS, VAR.DEPARTED_PERSON_IDS,
      VAR.ARRIVED_PERSON_IDS, teleported, collisions]);
    const control = exchange && rejectFirst ? ({ target_tick }) => {
      if (rejectedTick === undefined && pedestrians.arrivals.length) {
        rejectedTick = target_tick;
        return { pedestrian_speed_caps: [{ agent_id: corePersonId, max_speed_mps: 1 }] };
      }
    } : undefined;
    let session = new SumoBoundarySession({ traci, bridge, world, custody, pedestrians, control, checkpointing: checkpointTicks.length > 0 });
    for (let tick = 1; tick <= ticks; tick++) {
      let sim;
      try {
        sim = await session.advanceSumo(tick);
      } catch (error) {
        if (!refusal) throw error;
        assert.ok(error instanceof SumoBoundaryInterrupted);
        assert.match(error.cause.message, refusal);
        assert.deepEqual(await traci.get(CMD.GET_PERSON, VAR.ID_LIST), [personId]);
        assert.ok(!observation.agents.some(row => row.id === corePersonId));
        assert.equal(pedestrians.receipts.length, 0);
        return { rejected_tick: tick, reason: error.cause.message, person_remained_sumo_owned: true };
      }
      remaining = sim[VAR.MIN_EXPECTED];
      assert.deepEqual(sim[teleported], []);
      assert.deepEqual(sim[collisions], []);
      for (const id of sim[VAR.DEPARTED_PERSON_IDS]) {
        assert.equal(id, personId);
        departures.push(tick);
        if (!originalStage) originalStage = await traci.getPersonStage(id);
        else returnSample = { position_m: await traci.get(CMD.GET_PERSON, VAR.POSITION, id),
          road_id: await traci.get(CMD.GET_PERSON, VAR.ROAD_ID, id), speed_mps: await traci.get(CMD.GET_PERSON, VAR.SPEED, id) };
      }
      if (sim[VAR.ARRIVED_PERSON_IDS].includes(personId) && (!pedestrians || pedestrians.state().arrived.includes(personId))) destinations.push(tick);
      if (sim[VAR.ARRIVED_IDS].includes("car") && custody.completed.length === 1) vehicleDestination = tick;
      let result;
      try {
        result = await session.stepJunction(observation);
      } catch (error) {
        assert.ok(error instanceof InvalidBoundaryAction && rejectedTick === tick);
        assert.match(error.message, /requires an active walking agent/i);
        assert.deepEqual(await traci.get(CMD.GET_PERSON, VAR.ID_LIST), [personId]);
        assert.deepEqual(pedestrians.state(), { exterior: [personId], queued: [], crossing: [], returning: [], arrived: [] });
        await assert.rejects(session.advanceSumo(tick), /already advanced/i);
        result = await session.stepJunction(observation);
      }
      const { action, frame, check } = result;
      assert.deepEqual(check.problems, [], `Vehicle conservation at tick ${tick}`);
      assert.deepEqual(await traci.get(CMD.GET_VEHICLE, VAR.ID_LIST), [...bridge.vehicles.keys()]);
      observation = frame.observation;
      const { requested = [], entered = [], exited = [] } = frame.boundary.pedestrians ?? {};
      requests.push(...requested.map(row => ({ ...row, tick })));
      coreEntries.push(...entered.map(id => ({ id, tick })));
      coreExits.push(...exited);
      const car = observation.agents.find(row => row.id === "sumo:car");
      const person = observation.agents.find(row => row.id === corePersonId);
      if (car?.wait_reason === "pedestrian_crossing") vehicleWaits.push(tick);
      if (person && car) assert.ok(!footprintsOverlap(footprint(person), footprint(car)), `Crosswalk overlap at tick ${tick}`);
      if (person) {
        assert.equal(person.boundary_external, true);
        assert.equal(person.crosswalk_id, "zebra");
        assert.ok(person.position_m[1] >= -2 && person.position_m[1] <= 2);
      }
      const owner = pedestrians?.state();
      if (owner) {
        assert.equal(owner.queued.length, observation.pending.pedestrian);
        assert.equal(owner.crossing.length, Number(Boolean(person)));
      }
      if (multiple) {
        const active = (await traci.get(CMD.GET_PERSON, VAR.ID_LIST)).includes(personId);
        const stageCount = active ? await traci.get(CMD.GET_PERSON, VAR.PERSON_STAGES_REMAINING, personId) : undefined;
        if (active && stageCount !== priorStageCount) {
          stageTimeline.push({ tick, stages_remaining: stageCount, stage: await traci.getPersonStage(personId, 0, { details: true }) });
        }
        priorStageCount = stageCount;
      }
      actions.push(action);
      frames.push(frameMessage(frame));
      transport.push({ tick, ...(owner && { owners: owner }), pedestrian_departures: sim[VAR.DEPARTED_PERSON_IDS],
        pedestrian_arrivals: sim[VAR.ARRIVED_PERSON_IDS], wait_reason: car?.wait_reason });
      if (checkpointTicks.includes(tick)) {
        if (owner.exterior.length) nativeProbe = await probeWalkingState(traci, output, tick);
        const reference = await saveJointCheckpoint(join(output, `checkpoint-${tick}`), { session, scenario, actions: jsonl(actions), inputFiles });
        const { restore_mode } = JSON.parse(await readFile(reference.manifestPath, "utf8"));
        assert.equal(restore_mode, owner.exterior.length || owner.returning.length || custody.waitingCount ? "journal" : undefined);
        if (!checkpoints.length) {
          await assert.rejects(restoreJointCheckpoint(reference, { scenario, createBridge }), /pedestrian exchange configuration/i);
          await assert.rejects(restoreJointCheckpoint(reference, { scenario, createBridge, createPedestrians: () => undefined }),
            /requires a restored pedestrian exchange/i);
          await assert.rejects(restoreJointCheckpoint(reference, { scenario, createBridge, createPedestrians() {
            return new SumoPedestrianExchange({ map: scenario.map, network, bindings: [binding], entryToleranceM: 0.2 });
          } }), /curb bindings differ/i);
        }
        await session.advanceSumo(tick + 1);
        const ended = once(traci.process, "exit");
        assert.equal(traci.process.kill(), true);
        await ended;
        await assert.rejects(session.stepJunction(observation), SumoBoundaryInterrupted);
        await traci.close();
        await writeFile(join(output, `interrupted-sumo-${tick}.log`), traci.stderr);
        const restored = await restoreJointCheckpoint(reference, { scenario, createBridge, createPedestrians });
        ({ traci, bridge, custody, pedestrians, session } = restored);
        assert.deepEqual(restored.observation, observation);
        assert.deepEqual(pedestrians.state(), owner);
        checkpoints.push({ tick, owner, restore_mode: restore_mode ?? "native", discarded_sumo_tick: tick + 1,
          manifest_sha256: reference.manifestSha256 });
      }
    }
  } finally {
    await traci.close();
    await writeFile(join(output, "sumo.log"), traci.stderr);
  }
  assert.equal(remaining, 0);
  assert.equal(refusal, undefined, "Expected the unsupported plan to be rejected before taking ownership");
  assert.ok(vehicleDestination > custody.completed[0]?.inserted_tick);
  assert.equal(destinations.length, 1);
  assert.deepEqual(originalStage.edges, walkEdges);
  assert.equal(originalStage.arrival_pos_m, 6);
  if (exchange) {
    assert.equal(departures.length, 2);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0], { id: corePersonId, status: "queued", tick: requests[0].tick });
    if (rejectFirst) assert.equal(rejectedTick, requests[0].tick);
    assert.equal(coreEntries.length, 1);
    assert.equal(coreExits.length, 1);
    assert.equal(coreEntries[0].id, corePersonId);
    assert.ok(departures[0] < requests[0].tick && requests[0].tick < coreEntries[0].tick && coreEntries[0].tick < coreExits[0].tick);
    assert.deepEqual(coreExits[0], { id: corePersonId, tick: coreExits[0].tick, crosswalk_id: "zebra", direction: 1, position_m: [0, 2, 0] });
    assert.ok(coreExits[0].tick < departures[1] && departures[1] < destinations[0]);
    assert.equal(returnSample.road_id, "walk-out");
    assert.ok(Math.hypot(returnSample.position_m[0], returnSample.position_m[1] - 2) <= 0.13);
    assert.deepEqual(pedestrians.state(), { exterior: [], queued: [], crossing: [], returning: [], arrived: [personId] });
    assert.ok(vehicleWaits.length > 0);
  } else assert.deepEqual([departures.length, coreEntries.length, coreExits.length, vehicleWaits.length], [1, 0, 0, 0]);
  const logs = { actions: jsonl(actions), replay: jsonl(frames), transport: jsonl(transport) };
  await Promise.all(Object.entries(logs).map(([key, log]) => writeFile(join(output, `${key}.jsonl`), log)));
  const offline = await exec(process.execPath, [join(root, "research", "corridor-cli.mjs"), manifest, "--actions", join(output, "actions.jsonl")],
    { cwd: root, maxBuffer: 8 * 1024 ** 2, windowsHide: true });
  assert.equal(hash(offline.stdout), hash(logs.replay));
  const report = { version, departures, destinations, requests, core_entries: coreEntries, core_exits: coreExits, vehicle_destination: vehicleDestination,
    vehicle_wait_ticks: vehicleWaits, original_stage: originalStage, return_sample: returnSample, receipts: pedestrians?.receipts,
    ...(exchange && rejectFirst && { rejected_attempt_tick: rejectedTick, recovered_without_more_sumo_steps: true }),
    ...(checkpointTicks.length && { checkpoints, native_walking_stage_probe: nativeProbe }),
    ...(multiple && { native_stage_timeline: stageTimeline }),
    hashes: Object.fromEntries(Object.entries(logs).map(([key, log]) => [key, hash(log)])) };
  await writeFile(join(output, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

async function probeWalkingState(traci, directory, tick) {
  const path = join(directory, "native-active-person-state.xml");
  const state = async client => ({ ids: await client.get(CMD.GET_PERSON, VAR.ID_LIST), stage: await client.getPersonStage(personId),
    lane_position_m: await client.get(CMD.GET_PERSON, VAR.LANEPOSITION, personId) });
  const saved = await state(traci);
  await traci.saveState(path);
  const { sumo, args, ...options } = traci.launchConfig;
  const loadIndex = args.indexOf("--load-state");
  if (loadIndex >= 0) args.splice(loadIndex, 2);
  const probe = await TraciClient.launch(sumo, [...args, "--load-state", path], options);
  try {
    const loaded = await state(probe);
    assert.deepEqual(loaded.ids, saved.ids);
    assert.deepEqual(loaded.stage.edges, saved.stage.edges);
    assert.equal(saved.stage.arrival_pos_m, 6);
    assert.equal(loaded.stage.arrival_pos_m, 3.5);
    return { tick, saved, loaded };
  } finally {
    await probe.close();
    await writeFile(join(directory, "native-active-person-probe.log"), probe.stderr);
  }
}

test("real SUMO transfers a walking stage through Junction and resumes the same person and route", {
  skip: process.env.TRAFSIM_LIVE_SUMO !== "1" && "Set TRAFSIM_LIVE_SUMO=1 to test with local SUMO 1.28",
  timeout: 90_000,
}, async t => {
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, "synthetic-live-sumo-pedestrian-exchange-"));
  t.diagnostic(`Artifacts: ${directory}`);
  const inputs = await fixture(directory);
  const baseline = await run(directory, "baseline", inputs, false);
  const exchanged = await run(directory, "exchanged", inputs, true);
  const repeat = await run(directory, "exchanged-repeat", inputs, true);
  assert.deepEqual(exchanged, repeat);
  assert.ok(exchanged.vehicle_destination > baseline.vehicle_destination);
  assert.ok(exchanged.destinations[0] > baseline.destinations[0]);
  const [receipt] = exchanged.receipts;
  assert.equal(exchanged.receipts.length, 1);
  assert.equal(receipt.sumo_id, personId);
  assert.equal(receipt.type_id, personType);
  assert.deepEqual(receipt.stage.edges, baseline.original_stage.edges.slice(2));
  assert.equal(receipt.stage.arrival_pos_m, baseline.original_stage.arrival_pos_m);
  const result = { step_s: step, ticks, handoff_tick: receipt.handoff_tick, crosswalk_enter_tick: receipt.entered_tick,
    crosswalk_exit_tick: receipt.queued_tick, sumo_reinsert_tick: receipt.inserted_tick, curb_wait_ticks: receipt.entered_tick - receipt.handoff_tick,
    walking_speed_mps: receipt.speed_mps, person_arrival_ticks: [baseline.destinations[0], exchanged.destinations[0]],
    vehicle_arrival_ticks: [baseline.vehicle_destination, exchanged.vehicle_destination], vehicle_yield_ticks: exchanged.vehicle_wait_ticks.length,
    original_route: exchanged.original_stage.edges, returned_route: receipt.stage.edges, rejected_attempt_tick: exchanged.rejected_attempt_tick,
    recovered_without_more_sumo_steps: true, repeat_identical: true, hashes: exchanged.hashes };
  await writeFile(join(directory, "report.json"), `${JSON.stringify(result, null, 2)}\n`);
  t.diagnostic(JSON.stringify(result));
});

test("joint checkpoint restores pedestrian ownership at the curb, crossing and SUMO walking stage", {
  skip: process.env.TRAFSIM_LIVE_SUMO !== "1" && "Set TRAFSIM_LIVE_SUMO=1 to test with local SUMO 1.28",
  timeout: 90_000,
}, async t => {
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, "synthetic-live-sumo-pedestrian-checkpoint-"));
  t.diagnostic(`Artifacts: ${directory}`);
  const inputs = await fixture(directory);
  const continuous = await run(directory, "continuous", inputs, true, { rejectFirst: false });
  const { checkpoints, native_walking_stage_probe, ...resumed } = await run(directory, "resumed", inputs, true,
    { rejectFirst: false, checkpointTicks: [93, 110, 136, 150] });
  assert.deepEqual(resumed, continuous);
  assert.deepEqual(checkpoints.map(({ tick, owner }) => [tick, owner.queued, owner.crossing, owner.returning, owner.exterior]),
    [[93, [personId], [], [], []], [110, [], [personId], [], []], [136, [], [], [personId], []], [150, [], [], [], [personId]]]);
  assert.ok(native_walking_stage_probe);
  const report = { checkpoints, same_execution_as_continuous: true, native_walking_stage_probe,
    person_arrival_tick: resumed.destinations[0], car_arrival_tick: resumed.vehicle_destination, receipt: resumed.receipts[0], hashes: resumed.hashes };
  await writeFile(join(directory, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  t.diagnostic(JSON.stringify(report));
});

test("real SUMO exchanges a pinned pedestrian route with a waiting stage and subsequent timed walk", {
  skip: process.env.TRAFSIM_LIVE_SUMO !== "1" && "Set TRAFSIM_LIVE_SUMO=1 to test with local SUMO 1.28",
  timeout: 90_000,
}, async t => {
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, "synthetic-live-sumo-pedestrian-continuation-"));
  t.diagnostic(`Artifacts: ${directory}`);
  const inputs = await fixture(directory, true);
  async function trusted(name, stages, route_hash = inputs.routeHash) {
    const manifestPath = join(directory, name);
    const text = `${JSON.stringify({ schema: "sumo-pedestrian-plan-v1", route_sha256: route_hash, persons: [{ id: personId, stages }] }, null, 2)}\n`;
    await writeFile(manifestPath, text);
    return { manifestPath, sha256: hash(text) };
  }
  const reference = await trusted("pedestrian-plan.json", continuationStages);
  await assert.rejects(readPedestrianPlan({ ...reference, sha256: "0".repeat(64) }), /digest does not match/i);
  const plan = await readPedestrianPlan(reference);
  const wrongStages = structuredClone(continuationStages);
  wrongStages[1].duration_s = 2;
  const wrong = await readPedestrianPlan(await trusted("wrong-pedestrian-plan.json", wrongStages));
  const wrongRoute = await readPedestrianPlan(await trusted("wrong-route-input.json", continuationStages, "0".repeat(64)));
  const missing = await run(directory, "untrusted", inputs, true, { rejectFirst: false, refusal: /without a matching trusted plan/i });
  const mismatched = await run(directory, "mismatched", inputs, true,
    { rejectFirst: false, pedestrianPlan: wrong, refusal: /stage 1 differs from the trusted plan/i });
  const alteredRoute = await run(directory, "wrong-route", inputs, true,
    { rejectFirst: false, pedestrianPlan: wrongRoute, refusal: /route file differs from the trusted plan/i });
  assert.equal(missing.rejected_tick, mismatched.rejected_tick);
  assert.ok(missing.person_remained_sumo_owned && mismatched.person_remained_sumo_owned && alteredRoute.person_remained_sumo_owned);
  const routeFile = join(directory, "trips.rou.xml");
  const expectedRoute = await readFile(routeFile, "utf8");
  const changedRoute = expectedRoute.replace('duration="7"', 'duration="8"');
  assert.notEqual(changedRoute, expectedRoute);
  await writeFile(routeFile, changedRoute);
  let rotated;
  try {
    rotated = await run(directory, "rotated-after-launch", inputs, true, { rejectFirst: false, pedestrianPlan: plan,
      refusal: /differs from the trusted plan at SUMO launch/i,
      async afterLaunch(traci) {
        assert.equal(traci.launchConfig.routeSha256, hash(changedRoute));
        await writeFile(routeFile, expectedRoute);
      },
    });
  } finally {
    await writeFile(routeFile, expectedRoute);
  }
  assert.ok(rotated.person_remained_sumo_owned);
  const baseline = await run(directory, "baseline", inputs, false);
  const exchanged = await run(directory, "exchanged", inputs, true, { rejectFirst: false, pedestrianPlan: plan });
  const repeat = await run(directory, "exchanged-repeat", inputs, true, { rejectFirst: false, pedestrianPlan: plan });
  assert.deepEqual(repeat, exchanged);
  const [receipt] = exchanged.receipts;
  assert.equal(receipt.sumo_id, personId);
  assert.equal(receipt.type_id, personType);
  assert.equal(receipt.plan_sha256, reference.sha256);
  assert.deepEqual(receipt.continuation, continuationStages.slice(1));
  assert.deepEqual(exchanged.native_stage_timeline.map(row => row.stages_remaining), [3, 3, 2, 1]);
  const stageTimes = report => {
    const [waiting, final] = report.native_stage_timeline.slice(-2);
    assert.equal(waiting.stage.description, "waiting (transfer-pause)");
    assert.equal(waiting.stage.arrival_pos_m, continuationStages[1].arrival_pos_m);
    assert.deepEqual(final.stage.edges, continuationStages[2].edges);
    assert.equal(final.stage.departure_pos_m, continuationStages[2].departure_pos_m);
    assert.equal(final.stage.arrival_pos_m, continuationStages[2].arrival_pos_m);
    return { wait_start_tick: waiting.tick, wait_ticks: final.tick - waiting.tick, final_walk_ticks: report.destinations[0] - final.tick };
  };
  const baseTiming = stageTimes(baseline), exchangeTiming = stageTimes(exchanged);
  assert.equal(baseTiming.wait_ticks, 30);
  assert.equal(exchangeTiming.wait_ticks, baseTiming.wait_ticks);
  assert.equal(exchangeTiming.final_walk_ticks, baseTiming.final_walk_ticks);
  assert.ok(exchanged.vehicle_destination > baseline.vehicle_destination);
  const result = { original_person_id: personId, plan_sha256: reference.sha256, route_sha256: inputs.routeHash, receipt,
    rejected_without_plan: missing, rejected_mismatched_metadata: mismatched, rejected_route_hash: alteredRoute, rejected_rotated_route: rotated,
    baseline: baseTiming, exchanged: exchangeTiming,
    person_arrival_ticks: [baseline.destinations[0], exchanged.destinations[0]], vehicle_yield_ticks: exchanged.vehicle_wait_ticks.length,
    hashes: exchanged.hashes, independent_repeat_identical: true };
  await writeFile(join(directory, "report.json"), `${JSON.stringify(result, null, 2)}\n`);
  t.diagnostic(JSON.stringify(result));
});
