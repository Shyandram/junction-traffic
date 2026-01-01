import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";

import { SumoBoundarySession } from "../cosim/boundary-transport.mjs";
import { OneWayBridge } from "../cosim/bridge.mjs";
import { pointAt, polylineLength, project, sumoAngleToHeading } from "../cosim/geometry.mjs";
import { indexCoreMap } from "../cosim/lane-map.mjs";
import { planSumoReturn, SumoReturnQueue } from "../cosim/return-traffic.mjs";
import { parseNet } from "../cosim/sumo-net.mjs";
import { TraciClient, VAR } from "../cosim/traci.mjs";
import { nativeCore } from "../physics/native-core.js";
import { readVehicleDemand } from "./amit-crosswalk-traffic.mjs";
import { buildPedestrianDemand, observeRecordedPedestrians } from "./amit-pedestrian-study.mjs";
import { loadA05Crosswalk } from "./amit-a05-crosswalk.mjs";
import { SYNCHRONOUS_BOUNDARY } from "./corridor-boundary.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { corridorVehicleFootprint, CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";

const SUMO_STEP_S = 0.1;
const STARTING_TELEPORT_IDS = 0x76;
const COLLIDING_VEHICLE_IDS = 0x81;
const APPROACH_LENGTH_M = 20;
const EGRESS_LENGTH_M = 30;
const EGRESS_GAP_M = 1.7;
const EGRESS_BRAKING_MPS2 = 3;
const exec = promisify(execFile);
const sha256 = text => createHash("sha256").update(text).digest("hex");
const typeClass = { car: "passenger", motorcycle: "motorcycle" };
const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const seconds = (tick, step) => tick * step;

function rigidPose(registration) {
  const [[a, b], [c, d]] = registration.axes_to_enu;
  const angle = Math.atan2(c - b, a + d);
  const cosine = Math.cos(angle), sine = Math.sin(angle);
  const [tx, ty] = registration.origin_enu_m;
  // Anchor the pose at the C crossing. Preserve physical lane lengths and vehicle dimensions.
  const [[x0, y0], [x1, y1]] = registration.landmarks["crosswalk:C"].enu_m.map(gate =>
    gate[0].map((value, i) => (value + gate[1][i]) / 2));
  const e = (x0 + x1) / 2, n = (y0 + y1) / 2;
  const det = a * d - b * c;
  const lx = (d * (e - tx) - b * (n - ty)) / det;
  const ly = (a * (n - ty) - c * (e - tx)) / det;
  return ([x, y, z]) => [e + cosine * (x - lx) - sine * (y - ly), n + sine * (x - lx) + cosine * (y - ly), z];
}

function georeference(scenario, registration, origin) {
  const frame = { axes: "ENU", origin, projection: "AMIT A05 NLSC orthophoto rigid registration" };
  const transform = rigidPose(registration);
  const mapPoints = (rows, fields) => rows.map(row => {
    const projected = { ...row };
    for (const field of fields) if (row[field]) projected[field] = row[field].map(transform);
    return projected;
  });
  const map = { ...scenario.map, coordinate_frame: frame,
    lanes: mapPoints(scenario.map.lanes, ["centerline_m"]).map(row => ({
      ...row, width_m: row.width_m ?? (row.allowed_types.length === 1 && row.allowed_types[0] === "motorcycle" ? 1 : 2.6),
    })),
    movements: mapPoints(scenario.map.movements, ["path_m"]),
    stop_lines: mapPoints(scenario.map.stop_lines, ["line_m"]),
    crosswalks: mapPoints(scenario.map.crosswalks, ["path_m", "polygon_m"]).map((row, i) => {
      if (!row.conflict_bands) return row;
      const originalLength = polylineLength(scenario.map.crosswalks[i].path_m);
      const registeredLength = polylineLength(row.path_m);
      return { ...row, conflict_bands: row.conflict_bands.map(band => ({
        ...band, start_s_m: band.start_s_m / originalLength * registeredLength,
        end_s_m: band.end_s_m / originalLength * registeredLength,
      })) };
    }) };
  const lengths = new Map([...map.lanes.map(lane => [lane.id, polylineLength(lane.centerline_m)]),
    ...map.movements.map(row => [row.id, polylineLength(row.path_m)])]);
  map.path_conflicts = map.path_conflicts?.map(row => ({ ...row, paths: row.paths.map(path =>
    path.map(part => ({ ...part, end_s_m: Math.min(part.end_s_m, lengths.get(part.lane_id ?? part.movement_id)) }))) }));
  return { ...scenario, map, manifest: { ...scenario.manifest, coordinate_frame: frame } };
}

const xml = (root, rows) => `<${root}>\n${rows.join("\n")}\n</${root}>\n`;
const shape = points => points.map(p => p.slice(0, 2).map(x => x.toFixed(8)).join(",")).join(" ");
const pos = (point, heading, delta) => [point[0] + delta * Math.cos(heading), point[1] + delta * Math.sin(heading)];
const sumoBinary = name => process.env.SUMO_HOME ? join(process.env.SUMO_HOME, "bin", name) : name;

function extendHandoffLanes(source, offset) {
  if (offset === 0) return source;
  const exits = new Set(source.arrivals.map(row => row.end_lane_id));
  const lanes = source.map.lanes.map(lane => {
    if (!exits.has(lane.id)) return lane;
    requireValid(lane.successors.length === 0, `Expected a terminal handoff lane: ${lane.id}`);
    const { point, heading } = pointAt(lane.centerline_m, polylineLength(lane.centerline_m));
    return { ...lane, centerline_m: [...lane.centerline_m.slice(0, -1),
      [...pos(point, heading, offset), lane.centerline_m.at(-1)[2]]] };
  });
  return { ...source, map: { ...source.map, lanes } };
}

function makeNetwork(scenario) {
  const { arrivals, map } = scenario;
  const routes = new Map();
  const nodes = [];
  const edges = [], connections = [];
  const inMap = new Map(), outMap = new Map();
  const geometry = new Map();
  const add = (lane, id, incoming) => {
    const points = lane.centerline_m;
    const length = polylineLength(points);
    const tip = pointAt(points, incoming ? 0 : length);
    const edgeEnd = pos(tip.point, tip.heading, incoming ? -APPROACH_LENGTH_M : EGRESS_LENGTH_M);
    const extended = incoming ? [edgeEnd, ...points] : [...points, edgeEnd];
    const remoteId = `n-${id}`;
    const inner = points.at(incoming ? -1 : 0);
    const seam = `seam-${id}`;
    nodes.push(`<node id="${seam}" x="${inner[0]}" y="${inner[1]}" type="unregulated"/>`);
    const allowed = lane.allowed_types.map(type => typeClass[type]).join(" ");
    nodes.push(`<node id="${remoteId}" x="${edgeEnd[0]}" y="${edgeEnd[1]}" type="dead_end"/>`);
    edges.push(`<edge id="${id}" from="${incoming ? remoteId : seam}" to="${incoming ? seam : remoteId}" speed="25" numLanes="1">` +
      `<lane index="0" width="${lane.width_m}" allow="${allowed}" shape="${shape(extended)}"/></edge>`);
    geometry.set(id, { lane, incoming });
  };
  for (const lane of map.lanes) {
    if (arrivals.some(row => row.start_lane_id === lane.id)) {
      const id = `in${inMap.size}`;
      inMap.set(lane.id, id);
      add(lane, id, true);
    }
    if (arrivals.some(row => row.end_lane_id === lane.id)) {
      const id = `out${outMap.size}`;
      outMap.set(lane.id, id);
      add(lane, id, false);
    }
  }
  for (const { start_lane_id, end_lane_id } of arrivals) {
    const key = `${start_lane_id}>${end_lane_id}`;
    if (routes.has(key)) continue;
    const source = inMap.get(start_lane_id), target = outMap.get(end_lane_id);
    const movement = map.movements.find(row => row.incoming_lane_id === start_lane_id && row.outgoing_lane_id === end_lane_id);
    requireValid(movement, `Expected a local crossing movement for ${key}`);
    const middle = `cross${routes.size}`;
    edges.push(`<edge id="${middle}" from="seam-${source}" to="seam-${target}" speed="25" numLanes="1" shape="${shape(movement.path_m)}"/>`);
    for (const [from, to] of [[source, middle], [middle, target]]) {
      connections.push(`<connection from="${from}" to="${to}" fromLane="0" toLane="0"/>`);
    }
    routes.set(key, { id: `r${routes.size}`, source, middle, target });
  }
  return { files: { "nodes.xml": xml("nodes", nodes), "edges.xml": xml("edges", edges),
    "connections.xml": xml("connections", connections) }, routes, geometry };
}

function buildDemand(source, fixture, network, clockFactor, adaptiveDeparture, sumoDefaultVehicles) {
  const vehicleTypes = [], vehicles = [], positions = [];
  for (const request of source.arrivals.toSorted((a, b) => a.tick - b.tick || a.id.localeCompare(b.id))) {
    const route = fixture.routes.get(`${request.start_lane_id}>${request.end_lane_id}`);
    const lane = network.lanes.get(`${route.source}_0`);
    const sourceLane = fixture.geometry.get(route.source).lane.centerline_m;
    const { point } = pointAt(sourceLane, request.entry_front_s_m);
    const hit = project(lane.shape, point);
    requireValid(hit.distance < 0.01 && hit.s > 0 && hit.s < lane.shapeLength, `SUMO approach does not cover measured gate ${route.source}`);
    const station = hit.s * lane.length / lane.shapeLength;
    const { length_m, width_m } = corridorVehicleFootprint(request.type);
    const type = `t-${request.id}`;
    const expected = request.desired_mps * clockFactor;
    const driving = sumoDefaultVehicles ? "" : ' sigma="0" minGap="1.7" accel="2.4" decel="4"';
    vehicleTypes.push(`<vType id="${type}" vClass="${typeClass[request.type]}" length="${length_m}" width="${width_m}" ` +
      `maxSpeed="${expected}" speedFactor="1" speedDev="0"${driving}/>`);
    const departureSpeed = adaptiveDeparture || !sumoDefaultVehicles && request.entry_speed_mps === request.desired_mps ?
      "max" : request.entry_speed_mps * clockFactor;
    vehicles.push(`<vehicle id="${request.id}" route="${route.id}" type="${type}" depart="${((request.tick - 1) * SUMO_STEP_S).toFixed(1)}" ` +
      `departPos="${station.toFixed(7)}" departSpeed="${departureSpeed}"/>`);
    positions.push(hit.distance);
  }
  const routes = [...fixture.routes.values()].map(({ id, source, middle, target }) => `<route id="${id}" edges="${source} ${middle} ${target}"/>`);
  return { content: xml("routes", [...vehicleTypes, ...routes, ...vehicles]), maximum_entry_projection_error_m: Math.max(...positions) };
}

class FieldBridge extends OneWayBridge {
  constructor(options, requests, clockFactor) {
    super(options);
    this.requests = requests;
    this.clockFactor = clockFactor;
  }

  arrivals(tick) {
    return super.arrivals(tick).map(row => {
      const trip = this.trips.get(row.id);
      const original = this.requests.get(trip.sumo_id);
      requireValid(original && original.start_lane_id === row.start_lane_id && original.end_lane_id === row.end_lane_id,
        `Unexpected field route at handoff for ${trip.sumo_id}`);
      const speed = this.vehicles.get(trip.sumo_id).speed / this.clockFactor;
      const entry_speed_mps = Math.min(speed, original.desired_mps);
      return { ...row, desired_mps: original.desired_mps, entry_speed_mps, original_request_tick: original.tick };
    });
  }
}

class FieldReturns extends SumoReturnQueue {
  constructor(factor, receivingClearance) {
    super(SUMO_STEP_S);
    this.factor = factor;
    this.receivingClearance = receivingClearance;
  }

  receivingGroups(arrivals) {
    return super.receivingGroups(arrivals).map(group => this.receivingClearance?.has(group.id) ?
      { ...group, slots: 0 } : group);
  }

  offer(client, exit) {
    return super.offer(client, { ...exit, speed_mps: exit.speed_mps * this.factor });
  }
}

function egressFeedback(source, bridge, custody, geometry, step, restricted) {
  const outbound = new Map([...geometry].filter(([, spec]) => !spec.incoming)
    .map(([edge, { lane }]) => [`${edge}_0`, { lane, end: polylineLength(lane.centerline_m) }]));
  const lanes = new Map(source.map.lanes.map(lane => [lane.id, polylineLength(lane.centerline_m)]));
  const movements = new Map(source.map.movements.map(row => [row.id, {
    incoming: row.incoming_lane_id, outgoing: row.outgoing_lane_id, length: polylineLength(row.path_m),
  }]));
  const routes = new Map([...movements.entries()].map(([id, row]) => [`${row.incoming}>${row.outgoing}`, { ...row, id }]));
  const requests = new Map(source.arrivals.map(row => [row.id, row]));
  let limitedSteps = 0, stepsWithRear = 0;

  function control({ observation }) {
    restricted.clear();
    const rearByLane = new Map();
    function record(sumoLane, seam, rear) {
      if (rear >= seam.end + EGRESS_GAP_M) return;
      restricted.add(sumoLane);
      rearByLane.set(seam.lane.id, Math.min(rear, rearByLane.get(seam.lane.id) ?? Infinity));
    }
    for (const vehicle of bridge.vehicles.values()) {
      const seam = outbound.get(vehicle.lane);
      if (!seam || !vehicle.position) continue;
      const front = project(seam.lane.centerline_m, vehicle.position).s;
      record(vehicle.lane, seam, front - vehicle.length);
    }
    for (const receipt of custody.waiting) {
      const seam = outbound.get(receipt.receiving_lane_id);
      const length = corridorVehicleFootprint(requests.get(receipt.sumo_id).type).length_m;
      record(receipt.receiving_lane_id, seam, seam.end - length);
    }
    if (!rearByLane.size) return undefined;
    stepsWithRear++;
    const speed_caps = [];
    for (const agent of observation.agents) {
      const trip = bridge.trips.get(agent.id);
      const end = trip?.end_lane_id;
      const rear = rearByLane.get(end);
      if (rear === undefined) continue;
      const route = routes.get(`${trip.start_lane_id}>${end}`);
      const position = agent.lane_id === end ? agent.s_m :
        agent.movement_id === route.id ? agent.s_m - route.length :
          agent.lane_id === trip.start_lane_id ? agent.s_m - lanes.get(trip.start_lane_id) - route.length : null;
      if (position === null) continue;
      const front = position + agent.length_m / 2;
      const room = Math.max(0, rear - front - EGRESS_GAP_M);
      const brakingStep = EGRESS_BRAKING_MPS2 * step;
      const cap = Math.sqrt(brakingStep ** 2 + 2 * EGRESS_BRAKING_MPS2 * room) - brakingStep;
      if (cap >= requests.get(trip.sumo_id).desired_mps) continue;
      speed_caps.push({ agent_id: agent.id, max_speed_mps: cap });
    }
    limitedSteps += speed_caps.length;
    return speed_caps.length ? { speed_caps } : undefined;
  }

  return { control, audit: () => ({ rear_present_steps: stepsWithRear, limited_agent_steps: limitedSteps }) };
}

export function measureA05Crossing(crosswalk, step, validTicks, onOccupancy) {
  const [a, b] = crosswalk.path_m;
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const length = Math.hypot(dx, dy), ux = dx / length, uy = dy / length;
  const halfWidth = Math.abs((crosswalk.polygon_m[0][0] - a[0]) * uy - (crosswalk.polygon_m[0][1] - a[1]) * ux);
  const first = new Map();
  let shared = 0, seen = 0, conflicts = 0, motorOverlaps = 0;
  const inside = ({ position_m: [x, y] }) => {
    const along = (x - a[0]) * ux + (y - a[1]) * uy;
    return along >= 0 && along <= length && Math.abs((x - a[0]) * uy - (y - a[1]) * ux) <= halfWidth;
  };
  return { first, observe({ agents, tick }) {
    if (!validTicks.has(tick)) return;
    seen++;
    const motors = [], people = [];
    for (const agent of agents) {
      if (!agent.valid || !inside(agent)) continue;
      if (agent.type === "pedestrian") people.push(footprint(agent));
      else if (Object.hasOwn(typeClass, agent.type)) {
        if (!first.has(agent.id)) first.set(agent.id, tick);
        motors.push(footprint(agent));
      }
    }
    onOccupancy?.(tick, motors, people);
    if (people.length && motors.length) shared++;
    if (people.some(person => motors.some(motor => footprintsOverlap(person, motor)))) conflicts++;
    if (motors.some((motor, i) => motors.slice(i + 1).some(other => footprintsOverlap(motor, other)))) motorOverlaps++;
  }, result: () => ({ observed_frames: seen, shared_center_frames: shared, shared_center_s: seconds(shared, step),
    body_overlap_frames_in_crosswalk: conflicts, motor_overlap_frames_in_crosswalk: motorOverlaps, vehicle_center_entries: first.size }) };
}

export async function runFieldBoundary(registered, directory, {
  createObserver, drainS = 30, drainSignalGroups = [], offset = 0, feedbackEnabled = true,
  adaptiveDeparture = false, sumoDefaultVehicles = false, seed = 42,
}) {
  const source = extendHandoffLanes(registered, offset);
  const output = resolve(directory);
  await mkdir(output);
  const fixture = makeNetwork(source);
  for (const [name, content] of Object.entries(fixture.files)) await writeFile(join(output, name), content);
  await exec(sumoBinary("netconvert"), ["--node-files", "nodes.xml", "--edge-files", "edges.xml",
    "--connection-files", "connections.xml", "--output-file", "site.net.xml", "--no-internal-links",
    "--offset.disable-normalization", "--no-turnarounds", "--precision", "8", "--junctions.minimal-shape"], { cwd: output });
  const network = parseNet(await readFile(join(output, "site.net.xml"), "utf8"));
  const step = source.manifest.step_ns / 1e9;
  const clockFactor = step / SUMO_STEP_S;
  const demand = buildDemand(source, fixture, network, clockFactor, adaptiveDeparture, sumoDefaultVehicles);
  await writeFile(join(output, "trips.rou.xml"), demand.content);
  const duration = source.manifest.duration_ticks + Math.ceil(drainS / step);
  const scenario = { ...source, arrivals: [], manifest: { ...source.manifest,
    scenario_id: `${source.manifest.scenario_id}-live-transfer`, duration_ticks: duration,
    closed_loop: { ...source.manifest.closed_loop, external_flow: true, boundary_exchange: SYNCHRONOUS_BOUNDARY } } };
  if (drainSignalGroups.length) {
    const tick = source.manifest.duration_ticks + 1;
    requireValid(source.signalIntervals.every(row => row.until_tick <= tick), "Drain signals must begin outside the field window");
    scenario.signalIntervals = [...source.signalIntervals, ...drainSignalGroups.map(signal_group_id =>
      ({ signal_group_id, tick, until_tick: duration + 1, state: "green", source: "post-observation-drain" }))];
  }
  const manifest = await writeCorridorPackage(scenario, join(output, "core"));
  const core = indexCoreMap(scenario.map);
  const table = { entryBySumoLane: new Map(), exitBySumoEdge: new Map() };
  for (const [edge, { lane, incoming }] of fixture.geometry) {
    if (incoming) table.entryBySumoLane.set(`${edge}_0`, [lane.id]);
    else table.exitBySumoEdge.set(edge, [lane.id]);
  }
  const admissionBlocks = new Map();
  const world = new CorridorWorld({ onAdmissionBlocked({ lane_id, reason }) {
    if (!admissionBlocks.has(lane_id)) admissionBlocks.set(lane_id, new Map());
    const lane = admissionBlocks.get(lane_id);
    lane.set(reason, (lane.get(reason) ?? 0) + 1);
  } });
  let observation = world.reset(scenario);
  const requests = new Map(source.arrivals.map(row => [row.id, row]));
  const bridge = new FieldBridge({ core, table, network, step_s: SUMO_STEP_S,
    planBoundaryArrival: row => world.planBoundaryArrival(row),
    planReturn: (vehicle, target) => planSumoReturn(network, vehicle.edges, target.edgeIndex,
      core.lanes.get(target.exit), vehicle.length, vehicle.vClass, vehicle.width) }, requests, clockFactor);
  const restricted = feedbackEnabled ? new Set() : undefined;
  const custody = new FieldReturns(clockFactor, restricted);
  const feedback = feedbackEnabled && egressFeedback(source, bridge, custody, fixture.geometry, step, restricted);
  const traci = await TraciClient.launch(sumoBinary("sumo"), ["-n", "site.net.xml", "-r", "trips.rou.xml",
    "--step-length", String(SUMO_STEP_S), "--seed", String(seed), "--no-step-log", "--time-to-teleport", "-1",
    "--collision.action", "warn", ...(sumoDefaultVehicles ? ["--eager-insert", "--max-depart-delay", "-1",
      "--collision.check-junctions", "--collision.mingap-factor", "0"] : [])], { cwd: output });
  const observer = createObserver(source, step);
  const actions = [];
  const firstDepartures = new Map();
  const trace = createHash("sha256");
  let version, overlapFrames = 0, pendingOverlapFrames = 0;
  const overlapExamples = [];
  try {
    version = await traci.version();
    await traci.subscribeSimulation([VAR.TIME, VAR.DEPARTED_IDS, VAR.ARRIVED_IDS, VAR.MIN_EXPECTED, STARTING_TELEPORT_IDS, COLLIDING_VEHICLE_IDS]);
    const session = new SumoBoundarySession({ traci, bridge, world, custody, control: feedback ? feedback.control : undefined });
    observer.observe(observation);
    for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
      const simulation = await session.advanceSumo(tick);
      for (const id of simulation[VAR.DEPARTED_IDS]) {
        if (!requests.has(id) || firstDepartures.has(id)) continue;
        const vehicle = bridge.vehicles.get(id);
        requireValid(vehicle && Number.isFinite(vehicle.speed), `Missing SUMO departure state for ${id}`);
        firstDepartures.set(id, { tick, speed_mps: vehicle.speed / clockFactor });
      }
      requireValid(!simulation[STARTING_TELEPORT_IDS].length && !simulation[COLLIDING_VEHICLE_IDS].length, `SUMO teleport or collision at tick ${tick}`);
      const { action, frame, check } = await session.stepJunction(observation);
      requireValid(check.problems.length === 0, `Vehicle accounting failed at tick ${tick}: ${check.problems.join(", ")}`);
      observation = frame.observation;
      trace.update(JSON.stringify(frame));
      observer.observe({ ...observation, agents: observation.agents.map(agent => agent.id.startsWith("sumo:") ?
        { ...agent, id: bridge.trips.get(agent.id).sumo_id } : agent) });
      const coreBodies = observation.agents.filter(agent => agent.valid && Object.hasOwn(typeClass, agent.type)).map(footprint);
      const sumoBodies = [...bridge.vehicles.entries()].flatMap(([id, vehicle]) => {
        if (!vehicle.position) return [];
        const yaw_rad = sumoAngleToHeading(vehicle.angle);
        const position_m = pos(vehicle.position, yaw_rad, -vehicle.length / 2);
        return [footprint({ id: `sumo-only:${id}`, position_m, yaw_rad, length_m: vehicle.length, width_m: vehicle.width })];
      });
      const pendingBodies = custody.waiting.map(receipt => {
        const edge = network.lanes.get(receipt.receiving_lane_id).edge;
        const lane = fixture.geometry.get(edge).lane.centerline_m;
        const { point, heading } = pointAt(lane, polylineLength(lane));
        const body = corridorVehicleFootprint(requests.get(receipt.sumo_id).type);
        return footprint({ id: receipt.sumo_id, yaw_rad: heading, ...body, position_m: pos(point, heading, -body.length_m / 2) });
      });
      if (coreBodies.some(first => pendingBodies.some(second => footprintsOverlap(first, second)))) pendingOverlapFrames++;
      const pairs = coreBodies.flatMap(first => sumoBodies.filter(second => footprintsOverlap(first, second))
        .map(second => [first.id, second.id]));
      if (pairs.length > 0) {
        overlapFrames++;
        if (overlapExamples.length < 10) overlapExamples.push({ tick, pairs });
      }
      actions.push(JSON.stringify(action));
    }
  } finally {
    await traci.close();
    await writeFile(join(output, "sumo.log"), traci.stderr);
  }
  const actionText = `${actions.join("\n")}\n`;
  const trips = [...bridge.trips.values()];
  const byVehicle = new Map(trips.map(trip => [trip.sumo_id, trip]));
  const entryTiming = source.arrivals.map(request => {
    const departure = firstDepartures.get(request.id);
    const trip = byVehicle.get(request.id);
    requireValid(!trip || departure && request.tick <= departure.tick && departure.tick <= trip.handoff_tick &&
      (trip.core_enter_tick === null || trip.handoff_tick <= trip.core_enter_tick),
    `Unexpected boundary time sequence for ${request.id}`);
    return { id: request.id, source_lane_id: request.start_lane_id, type: request.type,
      request_tick: request.tick, requested_speed_mps: request.entry_speed_mps,
      departure_tick: departure?.tick ?? null, departure_speed_mps: departure?.speed_mps ?? null,
      proposal_tick: trip?.handoff_tick ?? null, core_entry_tick: trip?.core_enter_tick ?? null };
  });
  await writeFile(join(output, "entry-timing.json"), JSON.stringify(entryTiming, null, 2));
  await writeFile(join(output, "actions.jsonl"), actionText);
  await writeFile(join(output, "transfers.json"), JSON.stringify({ trips, returns: custody.completed, skips: bridge.skips }, null, 2));
  const traceSha = trace.digest("hex");
  const replay = new CorridorWorld();
  const replayTrace = createHash("sha256");
  replay.reset(await loadCorridorScenario(manifest));
  for (const action of actions) replayTrace.update(JSON.stringify(replay.step(JSON.parse(action))));
  requireValid(replayTrace.digest("hex") === traceSha, "Recorded boundary actions did not replay identically");
  return { observer, manifest, version, transfer: {
    requested: requests.size, scoring_end_tick: source.manifest.duration_ticks, drain_end_tick: duration,
    ...bridge.totals, returned: custody.completed.length, still_in_junction: custody.coreCount,
    awaiting_sumo: custody.waitingCount, still_in_sumo: bridge.vehicles.size, skipped: bridge.skips.length,
    maximum_entry_projection_error_m: demand.maximum_entry_projection_error_m, actions_sha256: sha256(actionText),
    junction_trace_sha256: traceSha, junction_replay_identical: true,
    exit_handoff_offset_m: offset, egress_feedback: feedback ? feedback.audit() : null, cross_engine_overlap_frames: overlapFrames, cross_engine_overlap_examples: overlapExamples,
    pending_return_overlap_frames: pendingOverlapFrames,
    blocked_head_admission_steps: Object.fromEntries([...admissionBlocks].map(([lane, reasons]) => [lane, Object.fromEntries(reasons)])),
    mean_handoff_delay_s: mean(trips.map(trip => seconds(trip.handoff_tick - requests.get(trip.sumo_id).tick, step))) } };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true, options: { "exit-handoff-offset-m": { type: "string", default: "0" },
      "no-egress-feedback": { type: "boolean" }, "adaptive-departure": { type: "boolean" }, "endpoint-admission": { type: "boolean" },
      "yield-approach": { type: "string", multiple: true } },
  });
  const [manifest, registration, amitPrefix, directory] = positionals;
  const offset = Number(values["exit-handoff-offset-m"]);
  requireValid(positionals.length === 4 && values["exit-handoff-offset-m"].trim() !== "" &&
    Number.isFinite(offset) && offset >= 0 && offset <= 10,
    "Usage: node engine-field-a05-live.mjs SOURCE_MANIFEST REGISTRATION.json AMIT_PREFIX OUT_DIRECTORY [--exit-handoff-offset-m 0..10] [--no-egress-feedback] [--adaptive-departure] [--endpoint-admission] [--yield-approach MOVEMENT=METRES]");
  const [{ recording, geometry, labels, stations }, source, geo] = await Promise.all([loadA05Crosswalk(amitPrefix), loadCorridorScenario(manifest),
    readFile(registration, "utf8").then(JSON.parse)]);
  const clip = basename(amitPrefix);
  requireValid(source.manifest.source.recording_id === clip && source.map.crosswalks.length === 1, "Expected matched A05 scene and recording");
  const registered = georeference(source, geo.recordings[clip], geo.enu_origin);
  const configuredBands = new Map((registered.map.crosswalks[0].conflict_bands ?? []).map(band => [band.movement_id, band]));
  const approachOverrides = new Map();
  for (const value of values["yield-approach"] ?? []) {
    const [movement, distance, extra] = value.split("=");
    const meters = Number(distance);
    requireValid(extra === undefined && distance?.trim() && Number.isFinite(meters) && meters >= 0 &&
      configuredBands.has(movement) && !approachOverrides.has(movement),
      `Expected a unique known conflict band and nonnegative distance in --yield-approach: ${value}`);
    approachOverrides.set(movement, meters);
    configuredBands.get(movement).yield_approach_m = meters;
  }
  if (values["endpoint-admission"]) registered.manifest = { ...registered.manifest,
    closed_loop: { ...registered.manifest.closed_loop, admission_occupancy: "end-of-step" } };
  const [traffic, pedestrianRecords] = await Promise.all([readVehicleDemand(recording, geometry, stations),
    observeRecordedPedestrians(recording, geometry, labels)]);
  const walkers = buildPedestrianDemand(recording, geometry, pedestrianRecords);
  requireValid(traffic.vehicles.length === source.arrivals.length &&
    source.arrivals.every(({ id, type, tick }, i) => id === `vehicle-${i + 1}` &&
      tick === traffic.vehicles[i].tick && type === traffic.vehicles[i].type) &&
    source.pedestrians.every((row, i) => JSON.stringify(row) === JSON.stringify(walkers.case.requests[i])) &&
    source.pedestrians.length === walkers.case.requests.length,
    "The source package does not match the raw field requests");
  const ids = new Map([...traffic.vehicles.map(({ source_id }, i) => [source_id, source.arrivals[i].id]),
    ...walkers.sourcePedestrianIds.map((id, i) => [id, walkers.case.requests[i].id])]);
  const valid = new Set();
  const step = source.manifest.step_ns / 1e9;
  const field = measureA05Crossing(source.map.crosswalks[0], step, valid);
  for await (const frame of recording.frames()) {
    if (!frame.agents.length) continue;
    valid.add(frame.tick);
    field.observe({ ...frame, agents: frame.agents.flatMap(agent => {
      const id = ids.get(agent.id);
      return id === undefined ? [] : [{ ...agent, id }];
    }) });
  }

  const core = measureA05Crossing(registered.map.crosswalks[0], step, valid);
  const world = new CorridorWorld();
  core.observe(world.reset(registered));
  for (let tick = 1; tick <= source.manifest.duration_ticks; tick++) core.observe(world.step().observation);
  const adaptiveDeparture = values["adaptive-departure"] === true;
  const mixed = await runFieldBoundary(registered, directory, {
    createObserver: (scenario, step) => measureA05Crossing(scenario.map.crosswalks[0], step, valid),
    offset, feedbackEnabled: values["no-egress-feedback"] !== true, adaptiveDeparture,
  });
  await writeFile(join(directory, "observed-signal-intervals.json"), JSON.stringify(recording.signalIntervals, null, 2));
  const paired = [...field.first].filter(([id]) => core.first.has(id) && mixed.observer.first.has(id));
  const timings = paired.map(([id, fieldTick]) => ({ id, field_tick: fieldTick, junction_tick: core.first.get(id),
    hybrid_tick: mixed.observer.first.get(id) }));
  await writeFile(join(directory, "paired-entries.json"), JSON.stringify(timings, null, 2));
  console.log(JSON.stringify({ recording_id: clip, junction_backend: nativeCore ? "cpp" : "js", sumo: mixed.version.name,
    demand_sha256: sha256(JSON.stringify([source.arrivals, source.pedestrians])),
    sumo_departure: adaptiveDeparture ? "maximum-safe" : "measured-speed-when-fixed",
    admission_occupancy: values["endpoint-admission"] ? "end-of-step" : "swept-step",
    ...(approachOverrides.size && { yield_approach_overrides_m: Object.fromEntries(approachOverrides) }),
    field_scope: "observed arrivals downstream of stop lines; signal history preserved separately",
    observed_vehicle_signal_intervals: recording.signalIntervals.length,
    field: field.result(), junction: core.result(), hybrid: mixed.observer.result(), transfer: mixed.transfer, manifest: mixed.manifest,
    paired_vehicle_center_entries: paired.length,
    center_entry_mae_s: {
      junction: mean(timings.map(row => Math.abs(row.field_tick - row.junction_tick) * step)),
      hybrid: mean(timings.map(row => Math.abs(row.field_tick - row.hybrid_tick) * step)),
      hybrid_relative_to_junction: mean(timings.map(row => Math.abs(row.junction_tick - row.hybrid_tick) * step)),
    } }, null, 2));
}

if (import.meta.main) await main();
