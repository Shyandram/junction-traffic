import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { RESPONSE, TraciClient, VAR } from "../cosim/traci.mjs";
import { pointAt } from "../cosim/geometry.mjs";
import { parseNet } from "../cosim/sumo-net.mjs";
import { SYNCHRONOUS_BOUNDARY } from "./corridor-boundary.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";

const startingTeleportIds = 0x76;
const collidingVehicleIds = 0x81;
const vehicleVariables = [VAR.LANE_ID, VAR.LANEPOSITION, VAR.SPEED];
const attributes = text => Object.fromEntries([...text.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
const sha256 = content => createHash("sha256").update(content).digest("hex");
const vehicleClasses = { car: "passenger", heavy_vehicle: "truck", articulated_vehicle: "trailer" };
const boundaryGapM = 2;
const feedbackBrakingMps2 = 3;

function paceToRear(front, rear, step) {
  const room = Math.max(0, rear - front - boundaryGapM);
  const brakingStep = feedbackBrakingMps2 * step;
  return Math.sqrt(brakingStep ** 2 + 2 * feedbackBrakingMps2 * room) - brakingStep;
}

function leadingAtGates(live, byLane) {
  const leaders = new Map();
  for (const [id, values] of live) {
    const gate = byLane.get(values[VAR.LANE_ID]);
    if (gate && values[VAR.LANEPOSITION] > (leaders.get(gate)?.values[VAR.LANEPOSITION] ?? -Infinity)) {
      leaders.set(gate, { id, values });
    }
  }
  return leaders;
}

export async function runAnkengLiveHandoff({ world, scenario, sourceArrivals, report, sumoDirectory, directory, observe, rollingM,
  stopBufferM = 0, handoffId = "post-drop-handoff", speedCaps }) {
  const output = resolve(directory);
  await mkdir(output);
  const stepSeconds = scenario.manifest.step_ns / 1e9;
  const finalTick = scenario.manifest.duration_ticks;
  const gates = report.detectors.filter(row => row.detector_id === handoffId)
    .map(gate => ({ ...gate, stop_position_m: gate.position_m + stopBufferM }));
  const maxLength = Math.max(...sourceArrivals.map(row => corridorVehicleFootprint(row.type).length_m));
  requireValid(gates.every(gate => gate.source_station_m - rollingM - maxLength > 9),
    "Rolling handoff must keep the entire vehicle beyond the preceding seam clearance");
  const byLane = new Map(gates.map(gate => [gate.sumo_lane_id, gate]));
  const auditCrossing = handoffId !== "post-drop-handoff";
  const byEdge = new Map(gates.map(gate => [gate.source_lane_id, gate]));
  const originals = new Map(sourceArrivals.toSorted((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : Number(a.id > b.id)))
    .map((row, i) => [`v${i}`, row]));
  const networkPath = resolve(sumoDirectory, "network.net.xml");
  const [routeXml, network] = await Promise.all([readFile(join(sumoDirectory, "demand.rou.xml"), "utf8"), readFile(networkPath)]);
  const sumoLanes = parseNet(network.toString("utf8")).lanes;
  const buildRoute = compileRoutes(scenario.map);
  let maximumProjectionError = 0;
  for (const gate of gates) {
    const sumoLane = sumoLanes.get(gate.sumo_lane_id);
    const coreRoute = buildRoute([gate.source_lane_id]);
    requireValid(gate.position_m - rollingM >= 0 && gate.stop_position_m < sumoLane?.length &&
      gate.source_station_m + stopBufferM < coreRoute.length, "Expected the entire handoff band on its matched downstream lane");
    const steps = Math.max(1, Math.ceil(rollingM + stopBufferM));
    for (let index = 0; index <= steps; index++) {
      const delta = -rollingM + index * (rollingM + stopBufferM) / steps;
      const { point: [x, y] } = pointAt(sumoLane.shape, (gate.position_m + delta) * sumoLane.shapeLength / sumoLane.length);
      const [a, b] = poseAt(coreRoute, gate.source_station_m + delta, 0).position_m;
      maximumProjectionError = Math.max(maximumProjectionError, Math.hypot(x - a, y - b));
    }
  }
  requireValid(maximumProjectionError < 0.01, "SUMO and Junction handoff positions do not agree within 1 cm");
  const vehicleTypes = new Map([...routeXml.matchAll(/<vType\b([^>]*?)\/>/g)].map(([, fields]) => {
    const type = attributes(fields);
    return [type.id, type];
  }));
  const routes = new Map();
  const stopped = routeXml.replace(/<route\b([^>]*?)\/>/g, (_, fields) => {
    const { id, edges } = attributes(fields);
    const route = edges.split(" ");
    const matches = route.filter(edge => byEdge.has(edge));
    requireValid(matches.length === 1, `Missing or ambiguous SUMO gate for ${id}`);
    const gate = byEdge.get(matches[0]);
    routes.set(id, { route, gate });
    const { sumo_lane_id, stop_position_m } = gate;
    return `<route${fields.trimEnd()}><stop lane="${sumo_lane_id}" endPos="${stop_position_m}" duration="${finalTick * stepSeconds + 60}"/></route>`;
  });
  const assigned = new Map();
  for (const [, fields] of stopped.matchAll(/<vehicle\b([^>]*?)\/>/g)) {
    const row = attributes(fields);
    const original = originals.get(row.id);
    const choice = routes.get(row.route);
    const type = vehicleTypes.get(row.type);
    const body = original && corridorVehicleFootprint(original.type);
    requireValid(original && !assigned.has(row.id) && choice?.route[0] === original.start_lane_id &&
      choice.route.at(-1) === original.end_lane_id && Math.round(Number(row.depart) / stepSeconds) === original.tick &&
      Math.abs(Number(row.departSpeed) - original.entry_speed_mps) < 1e-6 &&
      Math.abs(Number(row.departPos) - original.entry_front_s_m) < 1e-6 &&
      Math.abs(Number(type?.maxSpeed) - original.desired_mps) < 1e-6 && type.vClass === vehicleClasses[original.type] &&
      Number(type.length) === body.length_m && Number(type.width) === body.width_m,
    `Live SUMO route changed measured request ${row.id}`);
    assigned.set(row.id, choice.gate);
  }
  requireValid(assigned.size === originals.size, "Live SUMO did not receive every measured request");
  const routePath = join(output, "gated.rou.xml");
  await writeFile(routePath, stopped);
  const scenarioId = `${scenario.manifest.scenario_id}-live-rolling-${rollingM}-buffer-${stopBufferM}`;
  const core = { ...scenario, arrivals: [], manifest: { ...scenario.manifest,
    scenario_id: scenarioId, closed_loop: { ...scenario.manifest.closed_loop,
      external_flow: true, boundary_exchange: SYNCHRONOUS_BOUNDARY } } };
  const manifestPath = await writeCorridorPackage(core, join(output, "core"));
  const observation = world.reset(core);
  observe({ observation, events: [] });
  const live = new Map(), transferred = new Set(), completed = new Set(), offered = new Map();
  const limited = new Set();
  const actions = [], receipts = [];
  let departed = 0, peakWaiting = 0, waitingTicks = 0, rollingTransfers = 0;
  let minimumSeparation = Infinity, feedbackVehicleSteps = 0, frame;
  let crossEngineComparedFrames = 0, crossEngineOverlappingFrames = 0, firstCrossEngineOverlap = null;
  const sumo = process.env.SUMO_HOME ? join(process.env.SUMO_HOME, "bin", process.platform === "win32" ? "sumo.exe" : "sumo") : "sumo";
  const traci = await TraciClient.launch(sumo, ["--net-file", networkPath, "--route-files", routePath,
    "--step-length", String(stepSeconds), "--seed", String(report.seed), "--route-steps", "0", "--no-step-log",
    "--time-to-teleport", "-1", "--collision.action", "warn", "--xml-validation", "never"], { cwd: output });
  try {
    const version = await traci.version();
    requireValid(version.name === "SUMO 1.28.0", `Unexpected SUMO version ${version.name}`);
    await traci.subscribeSimulation([VAR.TIME, VAR.DEPARTED_IDS, VAR.ARRIVED_IDS, startingTeleportIds, collidingVehicleIds]);
    for (let tick = 1; tick <= finalTick; tick++) {
      const previous = frame?.observation ?? observation;
      const coreRear = new Map();
      for (const agent of previous.agents) {
        const rear = agent.s_m - agent.length_m / 2;
        coreRear.set(agent.lane_id, Math.min(coreRear.get(agent.lane_id) ?? Infinity, rear));
      }
      const capped = new Set();
      for (const [gate, { id, values }] of leadingAtGates(live, byLane)) {
        const rear = coreRear.get(gate.source_lane_id);
        if (rear === undefined || rear >= gate.source_station_m + stopBufferM + boundaryGapM) continue;
        const front = gate.source_station_m + values[VAR.LANEPOSITION] - gate.position_m;
        const cap = paceToRear(front, rear, stepSeconds);
        if (cap >= values[VAR.SPEED] + 3 * stepSeconds) continue;
        await traci.setVehicleSpeed(id, cap);
        capped.add(id);
      }
      for (const id of limited) if (live.has(id) && !capped.has(id)) await traci.setVehicleSpeed(id, -1);
      limited.clear();
      for (const id of capped) limited.add(id);
      feedbackVehicleSteps += capped.size;
      const replies = await traci.step(tick * stepSeconds);
      const simulation = replies.find(row => row.response === RESPONSE.SIM)?.values;
      requireValid(Math.abs(simulation?.[VAR.TIME] - tick * stepSeconds) < 1e-6 &&
        !simulation[startingTeleportIds].length && !simulation[collidingVehicleIds].length,
      `Unexpected SUMO clock, teleport or collision at tick ${tick}`);
      const sampled = new Set(simulation[VAR.DEPARTED_IDS]);
      for (const id of sampled) {
        requireValid(originals.has(id) && !live.has(id) && !offered.has(id), `Unexpected SUMO departure ${id}`);
        live.set(id, await traci.subscribeVehicle(id, vehicleVariables));
        departed++;
      }
      for (const reply of replies) {
        if (reply.response !== RESPONSE.VEHICLE || !live.has(reply.id)) continue;
        live.set(reply.id, reply.values);
        sampled.add(reply.id);
      }
      requireValid(simulation[VAR.ARRIVED_IDS].every(id => offered.has(id) && transferred.has(originals.get(id).id)),
        `SUMO vehicle bypassed its gate at tick ${tick}`);
      requireValid([...live.keys()].every(id => sampled.has(id)), `Missing SUMO vehicle pose at tick ${tick}`);
      const arrivals = [];
      const rolling = new Set();
      const waitingLanes = new Set([...offered].filter(([id]) => live.has(id)).map(([, hold]) => hold.lane_id));
      const leaders = new Set([...leadingAtGates(live, byLane).values()].map(({ id }) => id));
      for (const [id, values] of live) {
        const gate = byLane.get(values[VAR.LANE_ID]);
        if (!gate) continue;
        const delta = values[VAR.LANEPOSITION] - gate.position_m;
        requireValid(delta < stopBufferM + 0.05 && gate === assigned.get(id), `SUMO vehicle crossed or missed its gate: ${id}`);
        if (!leaders.has(id) || offered.has(id)) continue;
        const original = originals.get(id);
        const front = gate.source_station_m + delta;
        const speed = values[VAR.SPEED];
        const rear = front - corridorVehicleFootprint(original.type).length_m;
        const followersCanStop = () => [...live].every(([other, sample]) => {
          if (other === id || sample[VAR.LANE_ID] !== gate.sumo_lane_id || sample[VAR.LANEPOSITION] >= values[VAR.LANEPOSITION]) return true;
          const followerFront = gate.source_station_m + sample[VAR.LANEPOSITION] - gate.position_m;
          return sample[VAR.SPEED] <= paceToRear(followerFront, rear, stepSeconds) + 1e-6;
        });
        const rollingNow = rollingM > 0 && delta >= -rollingM && speed > 1e-6 && !waitingLanes.has(gate.source_lane_id) &&
          (coreRear.get(gate.source_lane_id) ?? Infinity) >= front + 3.2 && followersCanStop();
        if (!rollingNow && (delta < stopBufferM - 0.25 || speed > 1e-6)) continue;
        if (rollingNow) rolling.add(original.id);
        waitingLanes.add(gate.source_lane_id);
        arrivals.push({ id: original.id, type: original.type, start_lane_id: gate.source_lane_id, end_lane_id: original.end_lane_id,
          original_request_tick: original.tick, desired_mps: original.desired_mps,
          entry_front_s_m: front, entry_speed_mps: rollingNow ? Math.min(speed, original.desired_mps) : 0 });
        offered.set(id, { tick, lane_id: gate.source_lane_id, entry_speed_mps: arrivals.at(-1).entry_speed_mps });
      }
      const caps = speedCaps?.(previous);
      const action = { target_tick: tick, arrivals, ...(caps?.length && { speed_caps: caps }) };
      actions.push(JSON.stringify(action));
      frame = world.step(action);
      const entered = new Set(frame.boundary.entered);
      requireValid([...rolling].every(id => entered.has(id)), `A rolling entry could not commit at tick ${tick}`);
      rollingTransfers += rolling.size;
      for (const [id] of live) {
        const request = originals.get(id).id;
        if (!entered.delete(request)) continue;
        await traci.removeVehicle(id);
        live.delete(id);
        transferred.add(request);
        const hold = offered.get(id);
        receipts.push({ id: request, sumo_id: id, ...hold, admitted_tick: tick, wait_ticks: tick - hold.tick });
      }
      for (const { id } of frame.boundary.exited) completed.add(id);
      const pending = Object.values(frame.observation.pending).reduce((sum, count) => sum + count, 0);
      requireValid(entered.size === 0 && departed === live.size + transferred.size &&
        offered.size === transferred.size + pending && transferred.size === frame.observation.agents.length + completed.size &&
        frame.observation.agents.every(({ id }) => transferred.has(id) && !completed.has(id)),
      `SUMO and Junction custody disagree at tick ${tick}`);
      const frontByLane = new Map();
      for (const [id, values] of live) {
        const gate = byLane.get(values[VAR.LANE_ID]);
        if (!gate) continue;
        const front = gate.source_station_m + values[VAR.LANEPOSITION] - gate.position_m;
        if (front > (frontByLane.get(gate.source_lane_id)?.front ?? -Infinity)) {
          frontByLane.set(gate.source_lane_id, { id, front });
        }
      }
      for (const agent of frame.observation.agents) {
        const upstream = frontByLane.get(agent.lane_id);
        if (!upstream) continue;
        const separation = agent.s_m - agent.length_m / 2 - upstream.front;
        requireValid(separation >= -0.01,
          `SUMO ${upstream.id} and Junction ${agent.id} overlap at tick ${tick} on ${agent.lane_id} (${separation.toFixed(3)} m)`);
        minimumSeparation = Math.min(minimumSeparation, separation);
      }
      if (auditCrossing) {
        // Both engines have committed ownership for this tick. Use the same
        // rigid 2D footprint convention as the SUMO source at each gate.
        const downstream = frame.observation.agents.map(agent => footprint(agent));
        let compared = false, overlapping = false;
        for (const [id, values] of live) {
          const gate = byLane.get(values[VAR.LANE_ID]);
          if (!gate || values[VAR.LANEPOSITION] < gate.position_m - rollingM - 25) continue;
          const lane = sumoLanes.get(gate.sumo_lane_id);
          const frontStation = values[VAR.LANEPOSITION] * lane.shapeLength / lane.length;
          const { point: [x, y], heading } = pointAt(lane.shape, frontStation);
          const body = corridorVehicleFootprint(originals.get(id).type);
          const upstream = footprint({ id, ...body, yaw_rad: heading, position_m: [
            x - Math.cos(heading) * body.length_m / 2, y - Math.sin(heading) * body.length_m / 2,
          ] });
          for (const target of downstream) {
            if (Math.abs(target.x - upstream.x) > target.radius + upstream.radius) continue;
            compared = true;
            if (!footprintsOverlap(upstream, target)) continue;
            overlapping = true;
            firstCrossEngineOverlap ??= { tick, source_lane_id: gate.source_lane_id, sumo_id: id, junction_id: target.id };
          }
        }
        if (compared) crossEngineComparedFrames++;
        if (overlapping) crossEngineOverlappingFrames++;
      }
      waitingTicks += pending;
      peakWaiting = Math.max(peakWaiting, pending);
      observe(frame);
    }
  } finally {
    await traci.close();
    await writeFile(join(output, "sumo.log"), traci.stderr);
  }
  const actionsText = `${actions.join("\n")}\n`;
  await writeFile(join(output, "actions.jsonl"), actionsText);
  await writeFile(join(output, "transfers.json"), `${JSON.stringify(receipts, null, 2)}\n`);
  const byEntryLane = Object.fromEntries([...Map.groupBy(originals, ([, row]) => row.start_lane_id)]
    .map(([lane, rows]) => {
      const active = rows.filter(([id]) => live.has(id)).length;
      const handedOff = rows.filter(([, { id }]) => transferred.has(id)).length;
      return [lane, { requested: rows.length, not_yet_departed: rows.length - active - handedOff,
        sumo_active: active, transferred: handedOff }];
    }));
  return { manifestPath, scenarioId, frame, offered: [...offered].map(([id, hold]) =>
    ({ id: originals.get(id).id, start_lane_id: hold.lane_id, entry_speed_mps: hold.entry_speed_mps })),
    audit: { requested: originals.size, sumo_departed: departed, not_yet_departed: originals.size - departed, sumo_active: live.size,
      offered: offered.size, transferred: transferred.size, completed: completed.size, by_entry_lane: byEntryLane,
      peak_waiting_at_gate: peakWaiting,
      waiting_vehicle_seconds: waitingTicks * stepSeconds, rolling_distance_m: rollingM, stop_buffer_m: stopBufferM,
      rolling_transfers: rollingTransfers,
      minimum_boundary_separation_m: Number.isFinite(minimumSeparation) ? minimumSeparation : null,
      maximum_boundary_projection_error_m: maximumProjectionError, feedback_vehicle_steps: feedbackVehicleSteps, verified_ticks: finalTick,
      ...(auditCrossing && { cross_engine_footprints: { compared_frames: crossEngineComparedFrames,
        overlapping_frames: crossEngineOverlappingFrames, first_overlap: firstCrossEngineOverlap } }),
      actions_sha256: sha256(actionsText), gated_route_sha256: sha256(stopped), sumo_network_sha256: sha256(network) } };
}
