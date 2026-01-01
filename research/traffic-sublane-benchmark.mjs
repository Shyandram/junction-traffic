import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { promisify } from "node:util";

import { nativeCore } from "../physics/native-core.js";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { createFilteringObserver } from "./filtering-observer.mjs";
import { CorridorWorld, corridorVehicleAcceleration, corridorVehicleBraking, corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { loadYingcaiSumoTools } from "./yingcai-sumo.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const exec = promisify(execFile);
const LENGTH = 140;
const FINISH = 140;
const FIRST = 2;
const STRIP = [8, 102];
const timeTick = (time, step) => Math.round(time / step) + 1;
const xml = (kind, rows) => `<${kind}>\n${rows.join("\n")}\n</${kind}>\n`;
const attrs = row => Object.fromEntries([...row.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
const isBike = agent => agent.type === "motorcycle";
const frontOf = ({ position_m: [x, y], yaw_rad: yaw, length_m: length }) => [x + Math.cos(yaw) * length / 2, y + Math.sin(yaw) * length / 2];

function extent(agent, axis) {
  const angle = agent.yaw_rad - axis * Math.PI / 2;
  return (Math.abs(Math.cos(angle)) * agent.length_m + Math.abs(Math.sin(angle)) * agent.width_m) / 2;
}

function demand(spec, step) {
  const cars = [0, 1, 2].flatMap((index) => [0, 1].map(lane => {
    const truck = spec.pinch && lane === 1 && index === 0;
    const type = truck ? "heavy_vehicle" : "car";
    // Placed by the rear (the gaps a rider filters through and returns into), so the scene keeps its geometry when the body
    // length changes. With the 4.5 m car and 10 m truck these are the original fronts 56 − spacing·index (+ 8 for the truck).
    const rear = 51.5 - (spec.carSpacing ?? 10) * index + lane * spec.stagger + (truck ? 2.5 : 0);
    return { id: `car-${lane}-${index}`, lane, type, tick: index + 1, speed: spec.speed, front: rear + corridorVehicleFootprint(type).length_m };
  }));
  const rider = { id: "rider", lane: 0, type: "motorcycle", tick: timeTick(FIRST, step), speed: 4,
    entrySpeed: spec.speed, front: 15 };
  const riders = [rider];
  if (spec.stopGo) {
    riders.push({ ...rider, id: "rider-2", tick: timeTick(2.6, step), front: 9 });
    if (spec.stopGo.riders === 3) riders.push({ ...rider, id: "rider-3", lane: 1, tick: timeTick(2.8, step) });
  }
  if (spec.rearPinch) cars.push({ id: "rear-truck", lane: 1, type: "heavy_vehicle", tick: timeTick(9, step),
    speed: spec.rearPinch, front: 16 });
  return [...cars, ...riders];
}

function stopWindows(spec, step) {
  if (!spec.stopGo) return [];
  return [6, 6 + spec.stopGo.phase_s].map((start, lane) => ({
    id: `car-${lane}-0`, start_tick: timeTick(start, step), release_tick: timeTick(start + 5, step),
  }));
}

function createRiderTrack(step) {
  const inSeam = new Set(), alongsideInLane = new Set(), events = [];
  let straddle = 0, straddleAlongside = 0, laneChanges = 0, fullTransfers = 0, lastStraddle, lastLane, lastFullSide;
  let betweenQueues = 0, minimumLateralRoom = Infinity;
  let streak = 0, longest = 0;
  function stepRider(rider, agents, tick) {
    if (lastLane !== undefined && rider.lane_id !== lastLane) laneChanges++;
    lastLane = rider.lane_id;
    const [x, y] = rider.position_m;
    const lateralHalfWidth = extent(rider, 1);
    if (Math.abs(y) >= lateralHalfWidth - 1e-8) {
      const side = Math.sign(y);
      if (lastFullSide !== undefined && lastFullSide !== side) fullTransfers++;
      lastFullSide = side;
    }
    const adjacent = agents.filter(agent => (agent.type === "car" || agent.type === "heavy_vehicle") &&
      Math.abs(agent.position_m[0] - x) < extent(agent, 0) + extent(rider, 0));
    for (const car of adjacent) if (car.lane_id === rider.lane_id) alongsideInLane.add(car.id);
    if (x < STRIP[0] || x > STRIP[1] || Math.abs(y) >= lateralHalfWidth - 1e-8) {
      streak = 0;
      return;
    }
    straddle++;
    lastStraddle = tick;
    if (!adjacent.length) {
      streak = 0;
      return;
    }
    longest = Math.max(longest, ++streak);
    straddleAlongside++;
    if (new Set(adjacent.map(car => car.lane_id)).size > 1) betweenQueues++;
    for (const car of adjacent) {
      inSeam.add(car.id);
      const gap = Math.abs(car.position_m[1] - y) - extent(car, 1) - lateralHalfWidth;
      minimumLateralRoom = Math.min(minimumLateralRoom, gap);
    }
    events.push({ tick, rider_center_m: [x, y], alongside_ids: adjacent.map(car => car.id) });
  }
  return { stepRider, result(passIds) {
    return { straddling_s: straddle * step, straddling_while_alongside_s: straddleAlongside * step, last_straddle_tick: lastStraddle,
      longest_contiguous_straddle_alongside_s: longest * step, lane_id_changes: laneChanges, full_body_lane_transfers: fullTransfers,
      between_queues_s: betweenQueues * step, minimum_projected_seam_clearance_m: Number.isFinite(minimumLateralRoom) ? minimumLateralRoom : null,
      observed_passes: passIds, seam_passes: passIds.filter(id => inSeam.has(id)),
      same_lane_passes: passIds.filter(id => alongsideInLane.has(id)),
      seam_events: events };
  } };
}

export function createSublaneMonitor(spec, step) {
  const observer = createFilteringObserver({ width_m: spec.width * 2, centerline_m: STRIP.map(x => [x, 0, 0]) }, { includeKinematics: true });
  const audit = createCorridorFootprintAudit({ includeSameSection: true, sweptActor: isBike, captureWitnesses: true });
  const tracks = new Map(), firstByAgent = {};
  const leadStops = Object.fromEntries(stopWindows(spec, step).map(window => [window.id, { ...window,
    stopped_tick: null, restarted_tick: null }]));
  let first = null;
  return { stepFrame(observation) {
    const { agents, tick } = observation;
    observer.observe(observation);
    audit.step(agents);
    for (const agent of agents) {
      const speed = Math.hypot(...agent.velocity_mps);
      firstByAgent[agent.id] ??= [tick, ...frontOf(agent), speed];
      const stop = leadStops[agent.id];
      if (stop && tick >= stop.start_tick) {
        if (speed < 1e-6) stop.stopped_tick ??= tick;
        else if (stop.stopped_tick !== null) stop.restarted_tick ??= tick;
      }
      if (!isBike(agent)) continue;
      first ??= { tick, agents: Object.fromEntries(agents.map(row => [row.id, [...frontOf(row), Math.hypot(...row.velocity_mps)]])) };
      if (!tracks.has(agent.id)) tracks.set(agent.id, createRiderTrack(step));
      tracks.get(agent.id).stepRider(agent, agents, tick);
    }
  }, result() {
    const passes = new Map();
    for (const event of observer.result().events) {
      if (event.outcome !== "pass") continue;
      if (!passes.has(event.motorcycle_id)) passes.set(event.motorcycle_id, []);
      passes.get(event.motorcycle_id).push(event.car_id);
    }
    const riders = Object.fromEntries([...tracks].map(([id, track]) => [id, track.result(passes.get(id) ?? [])]));
    return { first_rider_frame: first, first_by_agent: firstByAgent, ...Object.values(riders)[0], riders,
      ...(spec.stopGo && { lead_stops: leadStops }), footprint: audit.result() };
  } };
}

const speedOf = agent => Math.hypot(...agent.velocity_mps);

function returnSpeedCap(rider, agents, step, policy) {
  const [x, y] = rider.position_m;
  const half = extent(rider, 0);
  if (Math.abs(y) >= extent(rider, 1)) return null;
  const cars = agents.filter(car => car.type === "car" && car.lane_id === rider.lane_id)
    .map(car => ({ car, rear: car.position_m[0] - extent(car, 0), front: car.position_m[0] + extent(car, 0) }))
    .sort((a, b) => a.rear - b.rear);
  const index = cars.findIndex(row => row.front > x - half && row.rear < x + half + 9 &&
    Math.abs(row.car.position_m[1] - y) >= extent(row.car, 1) + extent(rider, 1) + 0.15);
  if (index === -1) return null;
  const blocker = cars[index], trailing = cars[index - 1];
  const carSpeed = speedOf(blocker.car), cap = carSpeed / 2;
  const speed = speedOf(rider);
  if (cap <= 0) return null;
  if (policy === "gap") {
    // Estimate the first space behind the obstructing car at the slower pace.
    // The corridor still checks actual front and rear clearance at every step.
    const brake = corridorVehicleBraking("motorcycle"), timeToCap = Math.max(0, speed - cap) / brake;
    const minGap = (type, v) => corridorVehicleSpacing(type).gap_m + v +
      v ** 2 / (2 * corridorVehicleBraking(type));
    const travelWhileBraking = (speed + cap) / 2 * timeToCap;
    const gapAfterBrake = blocker.rear + carSpeed * timeToCap - (x + half + travelWhileBraking);
    const time = Math.max(step, timeToCap + Math.max(0, minGap("motorcycle", cap) - gapAfterBrake) / (carSpeed - cap));
    const trailingSpeed = trailing ? speedOf(trailing.car) : 0;
    if (time > 6 || trailing && blocker.rear + carSpeed * time - trailing.front - trailingSpeed * time <
        2 * half + minGap("car", trailingSpeed) + minGap("motorcycle", cap)) return null;
  }
  return { agent_id: rider.id, max_speed_mps: cap };
}

export function junction(spec, step, filtering, returnPolicy) {
  const requests = demand(spec, step);
  const crossMarking = filtering === "seam" || filtering === "shared";
  const lane = index => ({ id: `lane-${index}`, centerline_m: [[0, (index - 0.5) * spec.width, 0], [LENGTH, (index - 0.5) * spec.width, 0]],
    width_m: spec.width, allowed_types: ["car", "motorcycle", ...(spec.pinch || spec.rearPinch ? ["heavy_vehicle"] : [])], successors: [],
    ...(filtering && (index === 0 || filtering === "shared") && { filtering: { width_m: spec.width,
      side: index === 0 ? "left" : "right", start_s_m: STRIP[0], end_s_m: STRIP[1],
      ...(crossMarking && { seam_lane_id: `lane-${1 - index}` }) } }) });
  const world = new CorridorWorld(), observe = createSublaneMonitor(spec, step);
  const duration = Math.round(FINISH / step);
  const windows = stopWindows(spec, step);
  const external = spec.stopGo || spec.returnStudy || returnPolicy;
  world.reset({ manifest: { schema_version: "0.1", scenario_id: "sublane", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
    step_ns: Math.round(step * 1e9), duration_ticks: duration, closed_loop: { model: "lane-following-v1", following: "leader-braking-v1",
      ...(external && { external_flow: true, boundary_exchange: "synchronous-v1" }) } },
  map: { topology_version: "connected-3d-v1", lanes: [lane(0), lane(1)], movements: [], signal_groups: [], stop_lines: [] },
  arrivals: requests.map(row => ({ id: row.id, type: row.type, tick: row.tick, desired_mps: row.speed, entry_speed_mps: row.entrySpeed ?? row.speed,
    entry_front_s_m: row.front, start_lane_id: `lane-${row.lane}`, end_lane_id: `lane-${row.lane}` })) });
  const completed = {};
  const seamDecisions = [];
  const retreating = new Set();
  let agents = [];
  let controlled = 0;
  let brakes = 0;
  for (let tick = 1; tick <= duration && Object.keys(completed).length < requests.length; tick++) {
    const speed_caps = windows.filter(window => tick >= window.start_tick && tick < window.release_tick)
      .map(window => ({ agent_id: window.id, max_speed_mps: 0 }));
    if (returnPolicy) for (const rider of agents) {
      if (!retreating.has(rider.id)) continue;
      const cap = returnSpeedCap(rider, agents, step, returnPolicy);
      if (!cap) continue;
      speed_caps.push(cap);
      controlled++;
    }
    const frame = external ? world.step({ target_tick: tick, speed_caps }) : world.step();
    agents = frame.observation.agents;
    observe.stepFrame(frame.observation);
    for (const event of frame.events) {
      if (event.type === "despawn" && ["route_completed", "boundary_transfer"].includes(event.reason)) completed[event.agent_id] = tick * step;
      if (isCannotStopEvent(event)) brakes++;
      if (event.type.startsWith("seam_filter_") || event.type === "filter_end") seamDecisions.push({ tick, ...event });
      if (returnPolicy && event.type === "seam_filter_retreat" && event.reason === "pinched") retreating.add(event.agent_id);
      if (event.type === "filter_end") retreating.delete(event.agent_id);
    }
  }
  return { completed, safety_brakes: brakes, seam_decisions: seamDecisions,
    ...(returnPolicy && { capped_steps: controlled }), ...observe.result() };
}

async function sumo(directory, specs, step, resolution, binaries) {
  const nodes = specs.flatMap((spec, index) => [`<node id="${spec.id}-0" x="0" y="${index * 20}"/>`,
    `<node id="${spec.id}-1" x="${LENGTH}" y="${index * 20}"/>`]);
  const edges = specs.map(spec => `<edge id="${spec.id}" from="${spec.id}-0" to="${spec.id}-1" numLanes="2" width="${spec.width}" spreadType="center" speed="10"/>`);
  const requests = specs.flatMap(spec => demand(spec, step).map(row => ({ ...row, caseId: spec.id })));
  const typesByVehicle = new Map(requests.map(row => [`${row.caseId}/${row.id}`, row.type]));
  const types = new Map();
  for (const { type, speed } of requests) {
    const { length_m, width_m } = corridorVehicleFootprint(type);
    const { gap_m } = corridorVehicleSpacing(type);
    const brake = corridorVehicleBraking(type), bike = type === "motorcycle";
    const id = `${type}-${speed}`;
    const vehicleClass = { motorcycle: "motorcycle", car: "passenger", heavy_vehicle: "truck" }[type];
    types.set(id, `<vType id="${id}" vClass="${vehicleClass}" length="${length_m}" width="${width_m}" minGap="${gap_m}" ` +
      `maxSpeed="${speed}" accel="${corridorVehicleAcceleration(type)}" decel="${brake}" emergencyDecel="${brake}" apparentDecel="${brake}" ` +
      `tau="1" sigma="0" speedFactor="1" speedDev="0" laneChangeModel="SL2015" latAlignment="center" minGapLat="0.15" maxSpeedLat="0.8" ` +
      `lcStrategic="-1" lcCooperative="-1" lcKeepRight="0" lcSpeedGain="${bike ? 1 : 0}" lcSublane="${bike ? 1 : 0}"/>`);
  }
  const routes = [...types.values(), ...specs.map(spec => `<route id="${spec.id}" edges="${spec.id}"/>`), ...requests.sort((a, b) => a.tick - b.tick)
    .map(row => `<vehicle id="${row.caseId}/${row.id}" type="${row.type}-${row.speed}" route="${row.caseId}" depart="${((row.tick - 1) * step).toFixed(3)}" ` +
      `departLane="${row.lane}" departPos="${row.front}" departSpeed="${row.entrySpeed ?? row.speed}" departPosLat="center"/>`)];
  await Promise.all([["nodes", nodes], ["edges", edges], ["routes", routes]].map(([kind, rows]) => writeFile(resolve(directory, `${kind}.xml`), xml(kind, rows))));
  await exec(binaries.netconvert, ["-n", "nodes.xml", "-e", "edges.xml", "-o", "net.xml", "--offset.disable-normalization"], { cwd: directory });
  const net = await readFile(resolve(directory, "net.xml"), "utf8");
  const geometry = new Map([...net.matchAll(/<lane\s[^>]+/g)].map(([line]) => {
    const lane = attrs(line);
    return [lane.id, lane];
  }));
  for (const [index, spec] of specs.entries()) for (const side of [0, 1]) {
    const lane = geometry.get(`${spec.id}_${side}`);
    const y = index * 20 + (side - 0.5) * spec.width;
    const points = lane?.shape.split(" ").map(vertex => vertex.split(",").map(Number));
    requireValid(Number(lane?.length) === LENGTH && Number(lane?.width) === spec.width && points?.length === 2 &&
      points[0][0] === 0 && points[1][0] === LENGTH && points.every(point => Math.abs(point[1] - y) < 1e-6),
    `SUMO net geometry differs for ${spec.id} lane ${side}`);
  }
  const args = ["-n", "net.xml", "-r", "routes.xml", "--step-length", String(step), "--end", String(FINISH),
    "--lateral-resolution", String(resolution), "--seed", "42", "--time-to-teleport", "-1", "--collision.action", "warn", "--collision.mingap-factor", "0",
    "--fcd-output", "fcd.xml", "--tripinfo-output", "trips.xml", "--collision-output", "collisions.xml", "--precision", "8", "--no-step-log"];
  const windows = specs.flatMap(spec => stopWindows(spec, step).map(window => ({ ...window, id: `${spec.id}/${window.id}` })));
  if (windows.length) await writeFile(resolve(directory, "stop-windows.json"), JSON.stringify(windows, null, 2) + "\n");
  const log = windows.length
    ? await exec(process.env.SUMO_PYTHON ?? "python3", [fileURLToPath(new URL("./traffic-sublane-traci.py", import.meta.url)),
      "stop-windows.json", String(Math.round(FINISH / step)), binaries.sumo, ...args], { cwd: directory })
    : await exec(binaries.sumo, args, { cwd: directory });
  await writeFile(resolve(directory, "sumo.log"), log.stdout + log.stderr);
  requireValid(!/teleport/i.test(log.stderr), "SUMO teleported a vehicle");
  const rows = new Map(specs.map((spec, index) => [spec.id, { monitor: createSublaneMonitor(spec, step), y: index * 20, completed: {}, collisions: 0 }]));
  const fcd = await readFile(resolve(directory, "fcd.xml"), "utf8");
  for (const [, time, data] of fcd.matchAll(/<timestep time="([^"]+)">([\s\S]*?)<\/timestep>/g)) {
    const groups = new Map();
    for (const [line] of data.matchAll(/<vehicle\s[^>]+/g)) {
      const record = attrs(line), [caseId, id] = record.id.split("/");
      const type = typesByVehicle.get(record.id);
      const { length_m, width_m } = corridorVehicleFootprint(type);
      const yaw = (90 - Number(record.angle)) * Math.PI / 180;
      const dx = Math.cos(yaw), dy = Math.sin(yaw), speed = Number(record.speed);
      if (!groups.has(caseId)) groups.set(caseId, []);
      groups.get(caseId).push({ id, valid: true, type, length_m, width_m, yaw_rad: yaw, velocity_mps: [speed * dx, speed * dy, 0],
        lane_id: record.lane, position_m: [Number(record.x) - dx * length_m / 2, Number(record.y) - rows.get(caseId).y - dy * length_m / 2, 0] });
    }
    const tick = Math.round(Number(time) / step) + 1;
    for (const [caseId, agents] of groups) rows.get(caseId).monitor.stepFrame({ agents, tick, time_ns: Math.round(tick * step * 1e9) });
  }
  const trips = await readFile(resolve(directory, "trips.xml"), "utf8");
  for (const [line] of trips.matchAll(/<tripinfo\s[^>]+/g)) {
    const { id, arrival } = attrs(line), [caseId, role] = id.split("/");
    rows.get(caseId).completed[role] = Number(arrival) + step;
  }
  const collisions = await readFile(resolve(directory, "collisions.xml"), "utf8");
  for (const [line] of collisions.matchAll(/<collision\s[^>]+/g)) rows.get(attrs(line).collider.split("/")[0]).collisions++;
  return new Map([...rows].map(([id, { monitor: observer, completed, collisions: count }]) => [id, { completed, collisions: count, ...observer.result() }]));
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { "step-ms": { type: "string", default: "100" },
    "resolution-m": { type: "string", default: "0.2" }, "junction-seam": { type: "boolean" },
    "pinch": { type: "boolean" }, "rear-pinch": { type: "boolean" }, "stop-go": { type: "boolean" },
    "return-study": { type: "boolean" } } });
  const step = Number(values["step-ms"]) / 1000, resolution = Number(values["resolution-m"]);
  requireValid(nativeCore && positionals.length === 1 && [0.05, 0.1, 0.2].includes(step) && [0.2, 0.4].includes(resolution),
    "Activate Junction C++ and supply a new output directory, step and lateral resolution");
  const directory = resolve(positionals[0]);
  await mkdir(directory);
  const { binaries, versions } = await loadYingcaiSumoTools({});
  let specs = values["stop-go"]
    ? [3.2, 3.8].flatMap(width => [2, 3].flatMap(riders => [2, 4].flatMap(phase_s => [0, 4].map(stagger =>
      ({ id: `w${width}-n${riders}-p${phase_s}-g${stagger}`, width, speed: 1.2, stagger, stopGo: { riders, phase_s } })))))
    : [2.8, 3.2, 3.8].flatMap(width => [1.2, 1.7].flatMap(speed => [0, 4].map(stagger =>
      ({ id: `w${width}-v${speed}-g${stagger}`, width, speed, stagger }))));
  if (values.pinch) specs.push(...specs.filter(spec => spec.width === 3.2).map(spec => ({
    ...spec, id: `${spec.id}-pinch`, pinch: true,
  })));
  if (values["rear-pinch"]) specs.push(...[4, 6, 8].map(rearPinch =>
    ({ id: `rear-truck-${rearPinch}`, width: 3.2, speed: 1.2, stagger: 0, rearPinch })));
  if (values["return-study"] && !values["stop-go"]) specs = [
    ...[10, 12, 15].flatMap(carSpacing => [1.2, 1.7].flatMap(speed => [0, 4].map(stagger => ({
      id: `return-q${carSpacing}-v${speed}-g${stagger}`, width: 3.2, speed, stagger, pinch: true, carSpacing,
    })))),
    ...specs.filter(spec => spec.rearPinch),
  ];
  if (values["return-study"]) for (const spec of specs) spec.returnStudy = true;
  const reference = await sumo(directory, specs, step, resolution, binaries);
  const cases = specs.map(spec => {
    const centered = junction(spec, step, false), filtering = junction(spec, step, true), solo = reference.get(spec.id);
    const seam = values["junction-seam"] || spec.stopGo || spec.returnStudy ? junction(spec, step, "seam") : undefined;
    const shared = spec.stopGo ? junction(spec, step, "shared") : undefined;
    const paced = spec.returnStudy ? junction(spec, step, spec.stopGo ? "shared" : "seam", "pace") : undefined;
    const gapPaced = spec.returnStudy ? junction(spec, step, spec.stopGo ? "shared" : "seam", "gap") : undefined;
    const requested = demand(spec, step);
    const sources = [centered, filtering, solo, ...[seam, shared, paced, gapPaced].filter(Boolean)];
    const truth = centered.first_rider_frame;
    const delta = Math.max(...sources.flatMap(({ first_rider_frame: initial, first_by_agent: admissions, completed }) => {
      requireValid(initial?.tick === truth.tick && requested.every(({ id }) => Object.hasOwn(admissions, id) && Object.hasOwn(completed, id)),
        `Unmatched admission or incomplete demand in ${spec.id}`);
      return requested.flatMap(({ id, tick }) => {
        const unit = tick <= truth.tick ? initial.agents[id] : admissions[id];
        const expected = tick <= truth.tick ? truth.agents[id] : centered.first_by_agent[id];
        requireValid(unit && expected, `Unmatched timing for ${id} in ${spec.id}`);
        return unit.map((value, axis) => Math.abs(value - expected[axis]));
      });
    }));
    requireValid(delta < 1e-6, `Unmatched starting positions or speeds in ${spec.id} (${delta})`);
    if (spec.stopGo) for (const arm of sources) for (const stop of Object.values(arm.lead_stops)) {
      requireValid(stop.stopped_tick >= stop.start_tick && stop.stopped_tick < stop.release_tick &&
        stop.restarted_tick >= stop.release_tick, `Unobserved stop or restart in ${spec.id}/${stop.id}`);
    }
    return { spec, initial_max_delta: delta, centered, filtering, seam, shared, paced, gap_paced: gapPaced, sumo: solo };
  });
  await writeFile(resolve(directory, "report.json"), JSON.stringify({ step_s: step, lateral_resolution_m: resolution, versions, cases }, null, 2) + "\n");
}

if (import.meta.main) await main();
