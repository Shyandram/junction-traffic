import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { deserialize, serialize } from "node:v8";
import { CorridorWorld } from "../research/corridor-world.mjs";
import { SumoBoundarySession } from "./boundary-transport.mjs";
import { isControllerActionField, VEHICLE_VARIABLES } from "./bridge.mjs";
import { laneTableJson } from "./lane-map.mjs";
import { SumoReturnQueue } from "./return-traffic.mjs";
import { SignalFeed } from "./signals.mjs";
import { CMD, TraciClient, VAR } from "./traci.mjs";

export const SUMO_CHECKPOINT_OPTIONS = Object.freeze(["--save-state.rng", "true", "--save-state.precision", "17"]);
export const SUMO_PEDESTRIAN_CHECKPOINT_OPTIONS = Object.freeze([...SUMO_CHECKPOINT_OPTIONS, "--save-state.transportables", "true"]);
const schema = "junction-sumo-joint-checkpoint-v1";
const manifestName = "checkpoint.json";
const sumoStateName = "sumo-state.xml";
const bridgeStateName = "bridge-state.bin";
const actionsName = "actions.jsonl";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const digest = value => hash(JSON.stringify(value));
const sorted = rows => [...rows].sort();

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

function nativeLaunch(traci, pedestrians) {
  const config = traci.launchConfig;
  const variables = traci.simulationVariables;
  ensure(config?.cwd && [VAR.TIME, VAR.DEPARTED_IDS, VAR.ARRIVED_IDS, VAR.MIN_EXPECTED].every(id => variables?.includes(id)),
    "Checkpoint requires a local SUMO launch with synchronous simulation subscriptions");
  const args = [...config.args];
  const loading = args.indexOf("--load-state");
  if (loading >= 0) args.splice(loading, 2);
  if (pedestrians) ensure([VAR.DEPARTED_PERSON_IDS, VAR.ARRIVED_PERSON_IDS].every(id => variables.includes(id)),
    "Pedestrian checkpoint requires person departure and arrival subscriptions");
  const required = pedestrians ? SUMO_PEDESTRIAN_CHECKPOINT_OPTIONS : SUMO_CHECKPOINT_OPTIONS;
  for (let i = 0; i < required.length; i += 2) {
    const flag = required[i];
    ensure(args.includes(flag) && args[args.indexOf(flag) + 1] === required[i + 1], `Checkpoint launch requires ${flag} ${required[i + 1]}`);
  }
  return { ...config, args, variables };
}

async function fingerprints(cwd, paths) {
  const unique = sorted(new Set(paths.map(path => resolve(cwd, path))));
  ensure(unique.length > 0, "Checkpoint requires the SUMO input files");
  return Promise.all(unique.map(async path => ({ path, sha256: hash(await readFile(path)) })));
}

function bridgeDigest(bridge) {
  return digest({ step_s: bridge.step_s, half: bridge.half, watched_edges: sorted(bridge.watchEdges), lane_map: laneTableJson(bridge.table),
    core_route_planner: Boolean(bridge.planBoundaryArrival), return_planner: Boolean(bridge.planReturn),
    ...(Object.keys(bridge.vehicleResponses ?? {}).length && { vehicle_responses: bridge.vehicleResponses }) });
}

async function readNative(traci, bridge, subscribe, pedestrians, observation) {
  const ids = sorted(await traci.get(CMD.GET_VEHICLE, VAR.ID_LIST));
  ensure(isDeepStrictEqual(ids, sorted(bridge.vehicles.keys())), "Checkpoint SUMO exterior IDs disagree with the bridge");
  const personIds = sorted(await traci.get(CMD.GET_PERSON, VAR.ID_LIST));
  ensure(pedestrians || !personIds.length, "Checkpoint requires an exchange for active SUMO pedestrians");
  if (pedestrians) pedestrians.validateOwnership(observation, personIds);
  const time = await traci.get(CMD.GET_SIM, VAR.TIME);
  const minimumExpected = await traci.get(CMD.GET_SIM, VAR.MIN_EXPECTED);
  const vehicles = [];
  for (const id of ids) {
    if (subscribe) await traci.subscribeVehicle(id, VEHICLE_VARIABLES);
    const values = {};
    for (const variable of [...VEHICLE_VARIABLES, VAR.LANEPOSITION, VAR.TYPE, VAR.SPEED_FACTOR]) {
      values[variable] = await traci.get(CMD.GET_VEHICLE, variable, id);
    }
    vehicles.push({ id, values });
  }
  const personStates = [];
  for (const id of personIds) {
    const values = {};
    for (const variable of [VAR.POSITION, VAR.ROAD_ID, VAR.LANEPOSITION, VAR.ANGLE, VAR.SPEED, VAR.TYPE]) {
      values[variable] = await traci.get(CMD.GET_PERSON, variable, id);
    }
    const count = await traci.get(CMD.GET_PERSON, VAR.PERSON_STAGES_REMAINING, id);
    ensure(Number.isSafeInteger(count) && count > 0, `Checkpoint pedestrian has no readable stages: ${id}`);
    const stages = [];
    for (let index = 0; index < count; index++) stages.push(await traci.getPersonStage(id, index, { details: true }));
    personStates.push({ id, values, stages });
  }
  return { time, minimumExpected, vehicles, ...(pedestrians && { persons: personIds }),
    ...(personStates.length && { person_states: personStates }) };
}

function validateOwners(observation, bridge, custody, pedestrians) {
  const coreOwners = [...custody.core.values()];
  const returning = [...(custody.pending?.values() ?? [])];
  const active = coreOwners.filter(row => bridge.trips.get(row.core_id)?.core_enter_tick !== null);
  const pending = Object.entries(observation.pending).reduce((sum, [type, count]) => type === "pedestrian" ? sum : sum + count, 0);
  const { totals, vehicles } = bridge;
  ensure((observation.pending.pedestrian ?? 0) === (pedestrians?.state().queued.length ?? 0) &&
    (pedestrians || observation.agents.every(actor => actor.type !== "pedestrian" || !actor.boundary_external)),
  "Checkpoint requires an exchange record for every external Junction pedestrian");
  ensure(coreOwners.every(row => {
      const trip = bridge.trips.get(row.core_id), state = bridge.states.get(row.sumo_id);
      return trip?.sumo_id === row.sumo_id && trip.core_exit_tick === null && !trip.core_removed && !vehicles.has(row.sumo_id) &&
        state?.phase === "handed" && state.coreId === row.core_id;
    }) && returning.every(({ receipt }) => {
      const { sumo_id, core_id, queued_tick } = receipt;
      const trip = bridge.trips.get(core_id), state = bridge.states.get(sumo_id);
      return trip?.sumo_id === sumo_id && trip.core_exit_tick === queued_tick && !custody.core.has(core_id) &&
        !vehicles.has(sumo_id) && state?.phase === "handed" && state.coreId === core_id;
    }) &&
    isDeepStrictEqual(sorted(active.map(row => row.core_id)), sorted(observation.agents.filter(row => bridge.trips.has(row.id)).map(row => row.id))) &&
    coreOwners.length === active.length + pending && totals.submitted === totals.requested && totals.requested === totals.entered + pending &&
    totals.entered === totals.exited + totals.removed + active.length &&
    totals.departed === totals.arrived + totals.removed + vehicles.size + coreOwners.length + returning.length,
  "Checkpoint vehicle ownership disagrees across Junction, SUMO and the return queue");
}

export async function saveJointCheckpoint(directory, { session, scenario, actions, inputFiles }) {
  return session.withJointCheckpoint(async committed => {
    ensure(typeof actions === "string" && hash(actions) === committed.actionHash,
      "Checkpoint actions must match the exact committed journal");
    const native = nativeLaunch(session.traci, session.pedestrians);
    const inputs = await fingerprints(native.cwd, inputFiles);
    validateOwners(committed.observation, committed.bridge, committed.custody, session.pedestrians);
    const exterior = await readNative(session.traci, committed.bridge, false, session.pedestrians, committed.observation);
    ensure(Math.abs(exterior.time - committed.tick * session.bridge.step_s) <= 1e-6, "Checkpoint SUMO clock is not at the committed step");
    const version = await session.traci.version();
    const { bridge, custody, pedestrians } = committed;
    ensure(!session.feed || session.feed instanceof SignalFeed, "Checkpoint requires a SUMO SignalFeed for external signals");
    const signalFeed = session.feed?.checkpointState();
    const controller = session.control;
    const captureController = typeof controller?.checkpointState === "function";
    const controllerState = captureController ? await controller.checkpointState() : undefined;
    const bridgeBytes = serialize({ bridge, custody, ...(pedestrians && { pedestrians }), ...(signalFeed && { signalFeed }),
      ...(captureController && { controllerState }) });
    const bundle = resolve(directory);
    await mkdir(bundle);
    const files = { sumo: join(bundle, sumoStateName), bridge: join(bundle, bridgeStateName), actions: join(bundle, actionsName) };
    // Replay also reissues queued writes exactly once in the new SUMO process.
    const replay = Boolean(exterior.persons?.length || custody.pending?.size || pedestrians?.pending?.size || signalFeed);
    let sumoHash;
    if (!replay) {
      await session.traci.saveState(files.sumo);
      sumoHash = hash(await readFile(files.sumo));
    }
    await Promise.all([writeFile(files.bridge, bridgeBytes, { flag: "wx" }), writeFile(files.actions, actions, { flag: "wx" })]);
    const manifest = { schema, tick: committed.tick, node_version: process.version, sumo_version: version, launch: native, inputs,
      step_s: session.bridge.step_s, scenario_sha256: digest(scenario), bridge_config_sha256: bridgeDigest(session.bridge),
      observation_sha256: digest(committed.observation),
      ...(replay && { restore_mode: "journal" }), ...(controller && { controller: true }), exterior,
      hashes: { ...(sumoHash && { sumo: sumoHash }), bridge: hash(bridgeBytes), actions: committed.actionHash } };
    const manifestPath = join(bundle, manifestName);
    const bytes = `${JSON.stringify(manifest, null, 2)}\n`;
    await writeFile(`${manifestPath}.tmp`, bytes, { flag: "wx" });
    await rename(`${manifestPath}.tmp`, manifestPath);
    return { manifestPath, manifestSha256: hash(bytes) };
  });
}

export async function restoreJointCheckpoint({ manifestPath, manifestSha256 }, { scenario, createBridge, createPedestrians, control }) {
  const manifestBytes = await readFile(manifestPath);
  ensure(hash(manifestBytes) === manifestSha256, "Checkpoint manifest digest does not match the trusted reference");
  const manifest = JSON.parse(manifestBytes);
  ensure(manifest.schema === schema && manifest.node_version === process.version && Number.isSafeInteger(manifest.tick) && manifest.tick > 0,
    "Unsupported joint checkpoint format or runtime");
  const replay = manifest.restore_mode === "journal";
  ensure(manifest.restore_mode === undefined || replay, "Unsupported joint checkpoint restore mode");
  ensure(manifest.controller === true ? typeof control === "function" : control === undefined,
    "Checkpoint controller configuration is missing or unexpected");
  ensure(digest(scenario) === manifest.scenario_sha256, "Checkpoint Junction scenario differs from the verified inputs");
  const directory = dirname(manifestPath);
  const stateFile = join(directory, sumoStateName);
  const [native, bridgeBytes, actions] = await Promise.all([replay ? undefined : readFile(stateFile), readFile(join(directory, bridgeStateName)),
    readFile(join(directory, actionsName), "utf8")]);
  for (const [key, bytes] of Object.entries({ ...(native && { sumo: native }), bridge: bridgeBytes, actions })) {
    ensure(hash(bytes) === manifest.hashes[key], `Checkpoint ${key} content digest differs`);
  }
  const { sumo, args, variables, ...options } = manifest.launch;
  ensure(isDeepStrictEqual(await fingerprints(options.cwd, manifest.inputs.map(row => row.path)), manifest.inputs), "Checkpoint SUMO inputs differ");
  const world = new CorridorWorld();
  const bridge = createBridge(world);
  ensure(bridge.step_s === manifest.step_s && bridgeDigest(bridge) === manifest.bridge_config_sha256, "Checkpoint bridge configuration differs");
  let observation = world.reset(scenario);
  const journal = actions.trimEnd().split("\n");
  ensure(journal.length === manifest.tick, "Checkpoint action journal does not cover the committed steps");
  const data = deserialize(bridgeBytes);
  ensure(replay || !data.custody.pending?.size && !data.pedestrians?.pending?.size && !data.signalFeed,
    "Pending checkpoint returns and external signals require journal restoration");
  const restoreController = Object.hasOwn(data, "controllerState");
  ensure(!restoreController || typeof control?.restoreCheckpointState === "function", "Checkpoint requires a controller state restore hook");
  const feed = data.signalFeed && new SignalFeed(data.signalFeed.groups, { permissive: data.signalFeed.permissive });
  ensure(Boolean(createPedestrians) === Boolean(data.pedestrians), "Checkpoint pedestrian exchange configuration is missing or unexpected");
  const pedestrians = createPedestrians?.();
  ensure(Boolean(pedestrians) === Boolean(data.pedestrians), "Checkpoint requires a restored pedestrian exchange");
  const custody = new SumoReturnQueue(manifest.step_s);
  if (!replay) {
    for (const line of journal) ({ observation } = world.step(JSON.parse(line)));
    pedestrians?.restoreCheckpointState(data.pedestrians);
    validateOwners(observation, data.bridge, data.custody, pedestrians);
    bridge.restoreCheckpointState(data.bridge);
    custody.restoreCheckpointState(data.custody);
  }
  const traci = await TraciClient.launch(sumo, replay ? args : [...args, "--load-state", stateFile], options);
  try {
    ensure(isDeepStrictEqual(await traci.version(), manifest.sumo_version), "Checkpoint SUMO version differs");
    await traci.subscribeSimulation(variables);
    await feed?.subscribe(traci);
    let recordedControl;
    const session = new SumoBoundarySession({ traci, bridge, world, custody, pedestrians, feed, checkpointing: true,
      ...(replay ? (control && { control: () => recordedControl }) : { control, restored: { observation, actions } }) });
    if (replay) {
      for (const [index, line] of journal.entries()) {
        if (control) recordedControl = Object.fromEntries(Object.entries(JSON.parse(line)).filter(([key]) => isControllerActionField(key)));
        await session.advanceSumo(index + 1);
        const { action, frame, check } = await session.stepJunction(observation);
        ensure(!check.problems.length, `Checkpoint ownership replay differs at tick ${index + 1}`);
        ensure(JSON.stringify(action) === line, `Checkpoint action replay differs at tick ${index + 1}`);
        ({ observation } = frame);
      }
      await session.withJointCheckpoint(committed => {
        validateOwners(observation, committed.bridge, committed.custody, pedestrians);
        ensure(isDeepStrictEqual(committed.bridge, data.bridge) && isDeepStrictEqual(committed.custody, data.custody) &&
          isDeepStrictEqual(committed.pedestrians, data.pedestrians), "Checkpoint exchange state differs after replay");
      });
    }
    ensure(observation.tick === manifest.tick && digest(observation) === manifest.observation_sha256,
      "Checkpoint Junction reconstruction differs from the committed observation");
    const exterior = await readNative(traci, bridge, !replay, pedestrians, observation);
    ensure(isDeepStrictEqual(exterior, manifest.exterior), "Checkpoint SUMO native state differs after reconstruction");
    feed?.restoreCheckpointStatistics(data.signalFeed);
    if (restoreController) await control.restoreCheckpointState(data.controllerState);
    session.control = control;
    return { session, traci, observation, bridge, custody, pedestrians, actions, ...(feed && { feed }) };
  } catch (error) {
    await traci.close().catch(() => {});
    throw error;
  }
}

export { saveJointCheckpoint as saveJointVehicleCheckpoint, restoreJointCheckpoint as restoreJointVehicleCheckpoint };
