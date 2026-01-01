import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { CorridorWorld } from "../research/corridor-world.mjs";
import { requireValid } from "../research/road-map.mjs";
import { SumoBoundarySession } from "./boundary-transport.mjs";
import { OneWayBridge } from "./bridge.mjs";
import { setExternalSignals } from "./core-scenario.mjs";
import { restoreJointCheckpoint, saveJointCheckpoint, SUMO_PEDESTRIAN_CHECKPOINT_OPTIONS } from "./joint-checkpoint.mjs";
import { indexCoreMap, matchLanes } from "./lane-map.mjs";
import { SumoPedestrianExchange } from "./pedestrian-exchange.mjs";
import { readPedestrianPlan } from "./pedestrian-plan.mjs";
import { planSumoReturn, SumoReturnQueue } from "./return-traffic.mjs";
import { SignalFeed } from "./signals.mjs";
import { parseNet } from "./sumo-net.mjs";
import { TraciClient, VAR } from "./traci.mjs";

const verification = fileURLToPath(new URL("../.verification", import.meta.url));
const sdk = join(verification, "sumo-1.28.0-native-sdk", "sumo-win64-1.28.0");
const exec = promisify(execFile);
const hash = text => createHash("sha256").update(text).digest("hex");
const actionLog = actions => actions.map(row => JSON.stringify(row) + "\n").join("");
const step = 0.1, ticks = 600, half = 60;
const personId = "walker";
const signalId = "south-node-2";
const bindings = [
  { crosswalk_id: "south-zebra", direction: 1, crossing_edge_id: "walk-zebra-1", exit_edge_id: "walk-middle" },
  { crosswalk_id: "north-zebra", direction: 1, crossing_edge_id: "walk-zebra-2", exit_edge_id: "walk-out" },
];
const walkEdges = ["walk-in", "walk-zebra-1", "walk-middle", "walk-zebra-2", "walk-out", "walk-destination"];
const stages = [
  { kind: "walk", edges: walkEdges, departure_pos_m: 0, arrival_pos_m: 6, speed_mps: 1.2 },
  { kind: "wait", edges: ["walk-destination"], arrival_pos_m: 6, duration_s: 3, activity: "transfer-pause" },
  { kind: "walk", edges: ["walk-destination", "walk-final"], departure_pos_m: 6, arrival_pos_m: 5, duration_s: 7 },
];

function binary(name) {
  const executable = process.platform === "win32" ? `${name}.exe` : name;
  if (process.env.SUMO_HOME) return resolve(process.env.SUMO_HOME, "bin", executable);
  const bundled = join(sdk, "bin", executable);
  return existsSync(bundled) ? bundled : name;
}

async function build(directory, accident, recover, exteriorAccident, checkpoint) {
  const roads = [["south", 0], ["north", 12]];
  const walkY = [-12, -2, 2, 10, 14, 21, 29, 37];
  const nodes = walkY.map((y, index) => [`curb-${index}`, 0, y]);
  const edges = [...walkEdges, "walk-final"].map((edge, index) => [edge, `curb-${index}`, `curb-${index + 1}`]);
  const lanes = [], movements = [], crosswalks = [];
  for (const [name, y] of roads) {
    nodes.push(...[-110, -70, 70, 115].map((x, index) => [`${name}-node-${index}`, x, y]));
    edges.push(...["approach", "corridor", "tail"].map((part, index) =>
      [`${name}-${part}`, `${name}-node-${index}`, `${name}-node-${index + 1}`]));
    const lane = (id, from, to, successors) => ({ id, centerline_m: [[from, y, 0], [to, y, 0]], successors,
      speed_limit_mps: 12, width_m: 3.2, allowed_types: ["car"] });
    lanes.push(lane(`${name}-entry`, -half, -4, [`${name}-outlet`]), lane(`${name}-outlet`, 4, half, []));
    movements.push({ id: `${name}-through`, incoming_lane_id: `${name}-entry`, outgoing_lane_id: `${name}-outlet`,
      path_m: [[-4, y, 0], [4, y, 0]] });
    crosswalks.push({ id: `${name}-zebra`, path_m: [[0, y - 2, 0], [0, y + 2, 0]],
      conflict_movement_ids: [`${name}-through`], ...(name === "south" && { signal_group_id: "walk" }) });
  }
  const nodeXml = nodes.map(([id, x, y]) => `  <node id="${id}" x="${x}" y="${y}"${checkpoint && id === signalId ? ' type="traffic_light"' : ""}/>`).join("\n");
  const edgeXml = edges.map(([id, from, to]) => `  <edge id="${id}" from="${from}" to="${to}" spreadType="center"` +
    (id.startsWith("walk-") ? ' speed="1.2" width="1.8" allow="pedestrian"/>' : ' speed="12" width="3.2" allow="passenger"/>')).join("\n");
  const routeXml = `<routes>
  <vType id="car" vClass="passenger" length="4.5" width="1.85" speedFactor="0.9" speedDev="0" sigma="0"/>
  <vType id="walker-type" vClass="pedestrian" length="0.5" width="0.5" maxSpeed="1.2" speedFactor="1" speedDev="0"/>
  <person id="${personId}" type="walker-type" depart="0" departPos="0">
    <walk edges="${walkEdges.join(" ")}" arrivalPos="6" speed="1.2"/>
    <stop duration="3" actType="transfer-pause"/>
    <walk edges="walk-destination walk-final" arrivalPos="5" duration="7"/>
  </person>
  <vehicle id="south-car" type="car" depart="1" departSpeed="max"><route edges="south-approach south-corridor south-tail"/></vehicle>
  <vehicle id="north-car" type="car" depart="${exteriorAccident ? 13 : accident ? 14.5 : 7}" departSpeed="max"><route edges="north-approach north-corridor north-tail"/></vehicle>
</routes>\n`;
  const routePlan = JSON.stringify({ schema: "sumo-pedestrian-plan-v1", route_sha256: hash(routeXml), persons: [{ id: personId, stages }] }, null, 2);
  const planPath = join(directory, "pedestrian-plan.json");
  await Promise.all([
    writeFile(join(directory, "nodes.xml"), `<nodes>\n${nodeXml}\n</nodes>\n`),
    writeFile(join(directory, "edges.xml"), `<edges>\n${edgeXml}\n</edges>\n`),
    writeFile(join(directory, "trips.rou.xml"), routeXml),
    writeFile(planPath, routePlan),
    ...(checkpoint ? [writeFile(join(directory, "signals.tll.xml"), `<additional>
  <tlLogic id="${signalId}" type="static" programID="0" offset="0">
    <phase duration="11" state="r"/>
    <phase duration="12" state="G"/>
    <phase duration="0.3" state="y"/>
    <phase duration="2.7" state="r"/>
    <phase duration="90" state="G"/>
  </tlLogic>
</additional>\n`)] : []),
  ]);
  await exec(binary("netconvert"), ["--node-files", "nodes.xml", "--edge-files", "edges.xml", "--output-file", "network.net.xml",
    "--no-internal-links", "true", "--offset.disable-normalization", "true",
    ...(checkpoint ? ["--tllogic-files", "signals.tll.xml"] : [])], { cwd: directory, windowsHide: true });
  const network = parseNet(await readFile(join(directory, "network.net.xml"), "utf8"));
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: exteriorAccident ? "sumo-exterior-pedestrian-incident" :
      recover ? "sumo-crosswalk-recovery" :
      accident ? "sumo-crosswalk-fall" : "sumo-multiple-crosswalks",
      site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: ticks, closed_loop: { model: "lane-following-v1", external_flow: true,
        boundary_exchange: "synchronous-v1" } },
    map: { topology_version: "connected-3d-v1", lanes, movements, crosswalks, stop_lines: [],
      signal_groups: [{ id: "walk", stop_line_ids: [], movement_ids: [] }] },
    signalIntervals: [{ signal_group_id: "walk", tick: 0, until_tick: 110, state: "red", source: "synthetic" },
      { signal_group_id: "walk", tick: 110, until_tick: ticks + 1, state: "green", source: "synthetic" }],
    arrivals: [],
  };
  const pedestrianPlan = await readPedestrianPlan({ manifestPath: planPath, sha256: hash(routePlan) });
  const feed = checkpoint ? new SignalFeed([{ id: "walk", mapped: true, movements: [{ links: [{ tl: signalId, index: 0 }] }] }]) : undefined;
  if (feed) setExternalSignals(scenario, feed.ids);
  return { network, scenario, pedestrianPlan, feed };
}

function pedestrianFallController(recover) {
  const id = `sumo-person:${personId}`;
  let initial, firstTick;
  return ({ target_tick: tick, observation }) => {
    if (!initial) {
      initial = observation.agents.find(actor => actor.id === id && actor.crosswalk_id === "north-zebra" &&
        actor.position_m[1] >= 11.3 && !actor.physics_state);
      if (!initial) return;
      firstTick = tick;
    }
    const age = tick - firstTick;
    if (!recover && age === 26) return { physics: { cleared_pedestrians: [id] } };
    if (age > 5) {
      if (!recover || age < 21) return;
      const actor = observation.agents.find(row => row.id === id && row.physics_state);
      if (!actor) return;
      if (age > 26) return { physics: { returned_pedestrians: [{ agent_id: id }] } };
      const fraction = (age - 20) / 6;
      const pitch_rad = 1.35 * (1 - fraction ** 2 * (3 - 2 * fraction));
      return { physics: { pedestrians: [{ agent_id: id, physics_state: age === 26 ? "settled" : "moving",
        position_m: actor.position_m, yaw_rad: actor.yaw_rad, pitch_rad, velocity_mps: [0, 0, 0] }] } };
    }
    const duration = 6 * step;
    const fraction = (age + 1) / 6;
    const advance = duration * fraction * (1 - fraction / 2);
    const state = age === 5 ? "settled" : "moving";
    const velocity = initial.velocity_mps.map(value => value * (1 - fraction));
    const position = initial.position_m.map((value, axis) => value + advance * initial.velocity_mps[axis]);
    const pitch_rad = 1.35 * fraction ** 2 * (3 - 2 * fraction);
    return { physics: { pedestrians: [{ agent_id: id, physics_state: state, position_m: position,
      ...(state === "moving" && { velocity_mps: velocity }), yaw_rad: initial.yaw_rad, pitch_rad }] } };
  };
}

function exteriorFallController(recover) {
  const id = `sumo-person:${personId}`;
  const travel_m = 2.5;
  let initial, firstTick;
  const control = ({ target_tick: tick, observation }) => {
    if (!initial) {
      initial = observation.agents.find(actor => actor.id === id && actor.source_edge_id === "walk-middle" && actor.physics_state);
      if (!initial) return;
      firstTick = tick;
    }
    const age = tick - firstTick;
    if (!recover && age === 36) return { physics: { cleared_pedestrians: [id] } };
    if (recover && age === 38) return { physics: { returned_pedestrians: [{ agent_id: id }] } };
    const retreat = recover && age >= 30 && age < 38;
    if (age >= 8 && !retreat) return;
    const fraction = retreat ? (37 - age) / 8 : (age + 1) / 8;
    const eased = fraction ** 2 * (3 - 2 * fraction);
    const displacement = travel_m * eased;
    const speed = (retreat ? -1 : 1) * travel_m * 6 * fraction * (1 - fraction) / (8 * step);
    const [x, y, z] = initial.position_m;
    const dx = Math.cos(initial.yaw_rad), dy = Math.sin(initial.yaw_rad);
    return { physics: { pedestrians: [{ agent_id: id, physics_state: age === 7 || age === 37 ? "settled" : "moving",
      position_m: [x + displacement * dx, y + displacement * dy, z],
      velocity_mps: [speed * dx, speed * dy, 0], yaw_rad: initial.yaw_rad, pitch_rad: 1.35 * eased }] } };
  };
  control.checkpointState = () => ({ initial, firstTick });
  control.restoreCheckpointState = state => { ({ initial, firstTick } = state); };
  return control;
}

export async function runMultiCrosswalkDemo({ accident = false, recover = false, "exterior-accident": exteriorAccident = false,
  "exterior-recovery": exteriorRecovery = false, checkpoint = false } = {}) {
  requireValid(!exteriorAccident && !exteriorRecovery || !accident && !recover && !(exteriorAccident && exteriorRecovery),
    "Choose one pedestrian incident mode");
  requireValid(!checkpoint || exteriorRecovery, "The return checkpoint demo requires --exterior-recovery");
  exteriorAccident ||= exteriorRecovery;
  recover ||= exteriorRecovery;
  accident ||= recover || exteriorAccident;
  await mkdir(verification, { recursive: true });
  const directory = await mkdtemp(join(verification, exteriorRecovery ? "synthetic-sumo-exterior-pedestrian-recovery-" :
    exteriorAccident ? "synthetic-sumo-exterior-pedestrian-incident-" :
    recover ? "synthetic-sumo-crosswalk-recovery-" :
    accident ? "synthetic-sumo-crosswalk-fall-" : "synthetic-sumo-multi-crosswalk-"));
  const { network, scenario, pedestrianPlan, feed } = await build(directory, accident, recover, exteriorAccident, checkpoint);
  const world = new CorridorWorld();
  let observation = world.reset(scenario);
  const core = indexCoreMap(scenario.map, { half });
  const table = matchLanes(core, network, { half });
  const createBridge = current => new OneWayBridge({ core, table, network, half, step_s: step, planBoundaryArrival: row => current.planBoundaryArrival(row),
    planReturn: (vehicle, target) => planSumoReturn(network, vehicle.edges, target.edgeIndex, core.lanes.get(target.exit),
      vehicle.length, vehicle.vClass, vehicle.width) });
  const createPedestrians = () => new SumoPedestrianExchange({ map: scenario.map, network, bindings, pedestrianPlan, ...(exteriorAccident && {
    incidentEdges: ["walk-middle"], decideIncident: ({ sumo_id, position_m, tick }) =>
      sumo_id === personId && position_m[1] >= 9.3 && (!exteriorRecovery || tick < 230),
  }) });
  let bridge = createBridge(world), custody = new SumoReturnQueue(step), pedestrians = createPedestrians();
  let traci = await TraciClient.launch(binary("sumo"), ["--net-file", "network.net.xml", "--route-files", "trips.rou.xml",
    "--step-length", String(step), "--seed", "42", "--time-to-teleport", "-1", "--collision.action", "warn",
    "--no-step-log", "--xml-validation", "never", "--pedestrian.model", "nonInteracting",
    ...(checkpoint ? SUMO_PEDESTRIAN_CHECKPOINT_OPTIONS : [])], { cwd: directory, pinRoute: true });
  const actions = [];
  const restarts = [];
  const createControl = resumeAfter => {
    if (!accident) return;
    const decide = exteriorAccident ? exteriorFallController(exteriorRecovery) : pedestrianFallController(recover);
    return Object.assign(context => {
      requireValid(context.target_tick > resumeAfter, "Journal restore called the live controller for a past step");
      return decide(context);
    }, decide);
  };
  const signalChanges = [];
  let arrivalTick = null, waits = 0, physicsSteps = 0, northPassed = null, northStoppedDuringPhysics = 0;
  try {
    await traci.subscribeSimulation([VAR.TIME, VAR.MIN_EXPECTED, VAR.DEPARTED_IDS, VAR.ARRIVED_IDS,
      VAR.DEPARTED_PERSON_IDS, VAR.ARRIVED_PERSON_IDS]);
    await feed?.subscribe(traci);
    let session = new SumoBoundarySession({ traci, bridge, world, custody, pedestrians, feed,
      control: createControl(0), checkpointing: checkpoint });
    for (let tick = 1; tick <= ticks; tick++) {
      const sim = await session.advanceSumo(tick);
      const { action, frame, check } = await session.stepJunction(observation);
      requireValid(!check.problems.length, `Vehicle ownership disagrees at step ${tick}: ${check.problems.join(", ")}`);
      if (sim[VAR.ARRIVED_PERSON_IDS].includes(personId) && pedestrians.state().arrived.includes(personId)) arrivalTick = tick;
      observation = frame.observation;
      const north = observation.agents.find(actor => actor.id === "sumo:north-car");
      if (north?.position_m[0] >= 4) northPassed ??= tick;
      if (pedestrians.state().physics?.includes(personId)) {
        physicsSteps++;
        if (north && Math.hypot(...north.velocity_mps) < 0.01 && north.position_m[0] > -15) northStoppedDuringPhysics++;
      }
      waits += observation.agents.filter(actor => actor.wait_reason === "pedestrian_crossing").length;
      actions.push(action);
      if (!checkpoint) continue;
      if (action.signals.walk !== signalChanges.at(-1)?.state) signalChanges.push({ tick, state: action.signals.walk });
      const pendingVehicle = custody.waiting.length > 0 && !restarts.some(row => row.pending_vehicles.length);
      const pendingPedestrian = (frame.boundary.pedestrians?.resumed ?? []).some(row => row.source_edge_id) &&
        !restarts.some(row => row.pending_pedestrians.length);
      const incidentInProgress = tick === 230 && pedestrians.state().physics?.includes(personId);
      if (!pendingVehicle && !pendingPedestrian && !incidentInProgress) continue;
      const pending_vehicles = custody.waiting.map(row => row.sumo_id);
      const pending_pedestrians = pedestrians.state().returning;
      const reference = await saveJointCheckpoint(join(directory, `checkpoint-${tick}`), { session, scenario,
        actions: actionLog(actions), inputFiles: ["network.net.xml", "trips.rou.xml", "pedestrian-plan.json"] });
      await traci.close();
      ({ traci, bridge, custody, pedestrians, session, observation } = await restoreJointCheckpoint(reference,
        { scenario, createBridge, createPedestrians, control: createControl(tick) }));
      restarts.push({ tick, pending_vehicles, pending_pedestrians, incident_in_progress: Boolean(incidentInProgress), ...reference });
    }
  } finally {
    await traci.close();
  }
  const receipts = pedestrians.receipts;
  const removals = pedestrians.removals;
  const incidentReturns = exteriorRecovery ? pedestrians.incidentReturns : [];
  requireValid(!checkpoint || restarts.some(row => row.pending_vehicles.length) && restarts.some(row => row.pending_pedestrians.length) &&
    restarts.some(row => row.incident_in_progress) && signalChanges.some(row => row.tick > 230 && row.state === "yellow"),
  "Expected checkpoints during the incident, pending returns and a live SUMO signal transition");
  requireValid(receipts.length === (accident && !recover ? 1 : 2) && receipts.every((receipt, index) => receipt.sumo_id === personId &&
    receipt.core_id === `sumo-person:${personId}` && receipt.crossing_visit === index + 1 &&
    receipt.crosswalk_id === bindings[index].crosswalk_id) && bridge.totals.arrived === 2,
  "Expected the transferred pedestrian and both completed vehicles");
  const expectedOwnership = accident && !recover ?
    arrivalTick === null && removals.length === 1 && northPassed > removals[0].cleared_tick &&
      (exteriorAccident ? removals[0].source_edge_id === "walk-middle" && removals[0].last_crossing_visit === 1 :
        removals[0].crossing_visit === 2 && removals[0].crosswalk_id === bindings[1].crosswalk_id) :
    Number.isSafeInteger(arrivalTick) && removals.length === 0;
  requireValid(expectedOwnership && (!accident || physicsSteps > 0 && northStoppedDuringPhysics > 0) &&
    (!recover || (exteriorRecovery ? incidentReturns.length === 1 &&
      incidentReturns[0].source_edge_id === "walk-middle" && incidentReturns[0].last_crossing_visit === 1 &&
      incidentReturns[0].takeover_tick < incidentReturns[0].release_tick &&
      incidentReturns[0].release_tick < incidentReturns[0].inserted_tick && incidentReturns[0].inserted_tick < receipts[1].handoff_tick :
      receipts[1].physics_takeover_tick < receipts[1].physics_resume_tick &&
      receipts[1].physics_resume_tick < receipts[1].queued_tick && northPassed > receipts[1].queued_tick)),
  `Unexpected terminal pedestrian ownership: ${JSON.stringify({ arrivalTick, northPassed, northStoppedDuringPhysics, physicsSteps, removals })}`);
  const manifest = await writeCorridorPackage(scenario, join(directory, "core"));
  const actions_log = join(directory, "actions.jsonl");
  await writeFile(actions_log, actionLog(actions), { flag: "wx" });
  const report = { steps: ticks, pedestrian_arrival_tick: arrivalTick, vehicle_arrivals: bridge.totals.arrived,
    vehicle_wait_steps: waits, receipts, ...(accident && { pedestrian_physics_steps: physicsSteps,
      north_vehicle_passed_tick: northPassed, north_vehicle_stopped_during_physics_steps: northStoppedDuringPhysics, removals }),
    ...(exteriorRecovery && { incident_returns: incidentReturns }), ...(checkpoint && { restarts, signal_changes: signalChanges }), manifest, actions_log };
  const report_path = join(directory, "report.json");
  await writeFile(report_path, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  return { ...report, report_path };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { accident: { type: "boolean" }, recover: { type: "boolean" },
      "exterior-accident": { type: "boolean" }, "exterior-recovery": { type: "boolean" }, checkpoint: { type: "boolean" } } });
    console.log(JSON.stringify(await runMultiCrosswalkDemo(values), null, 2));
  } catch (error) {
    console.error(error.message, error.cause?.message ?? "");
    process.exitCode = 1;
  }
}
