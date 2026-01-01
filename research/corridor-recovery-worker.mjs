import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createPileupReplay } from "./corridor-pileup-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { pick, resultJsonOption, writeResultJson } from "./result-json.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const modes = ["scheduled", "guarded", "interruptible"];
const workerId = "recovery-worker";
const workLane = "work-lane";
const overheadLane = "work-deck";
const laneY = -9.5;
const stagingY = laneY + 4.2;
const curbY = laneY + 2.35;
const workY = laneY + 0.4;
const laneWidth = 3.2;
const probeSpeed = 10;
const hardBrake = 3;
const probes = ["first-probe", "second-probe", "overhead-probe"];
const limits = { speed_mps: 1.4, acceleration_mps2: 1.5, gap_s: 4.5, work_ticks: 28 };
const epsilon = 1e-8;

function nearestTraffic(observation, workX, worker) {
  let closest;
  for (const { id, lane_id, position_m, length_m, velocity_mps } of observation.agents) {
    if (lane_id !== workLane) continue;
    const x = position_m[0], half = length_m / 2 + worker.width_m / 2;
    if (x - half > workX) continue;
    const gap_m = Math.max(0, workX - x - half);
    const seconds = gap_m <= 2 ? 0 : velocity_mps[0] > 0.05 ? gap_m / velocity_mps[0] : Infinity;
    if (seconds < limits.gap_s && (closest === undefined || seconds < closest.seconds)) closest = { vehicle_id: id, seconds, gap_m };
  }
  return closest;
}

function arrived(worker, y) {
  return Math.abs(worker.position_m[1] - y) < epsilon && Math.abs(worker.velocity_mps[1]) < epsilon;
}

function workerMotion(dt, id) {
  let leg;
  return (worker, targetY) => {
    const [x, y, z] = worker.position_m;
    const speed = worker.velocity_mps[1];
    if (leg?.target !== targetY) leg = undefined;
    let next = 0, nextY = targetY;
    if (!leg && Math.abs(speed) > epsilon) {
      // Bring the worker to rest before reversing an interrupted leg.
      const brake = Math.min(Math.abs(speed), limits.acceleration_mps2 * dt);
      next = speed - Math.sign(speed) * brake;
      const brakeTime = brake / limits.acceleration_mps2;
      nextY = y + (speed + next) * brakeTime / 2;
    } else if (!arrived(worker, targetY)) {
      if (!leg) {
        const distance = Math.abs(targetY - y);
        // The quintic profile peaks at 1.875 in speed and 10/sqrt(3) in acceleration.
        const duration = Math.max(1.875 * distance / limits.speed_mps,
          Math.sqrt(10 * distance / (Math.sqrt(3) * limits.acceleration_mps2)));
        leg = { from: y, target: targetY, steps: Math.ceil(duration / dt), elapsed: 0 };
      }
      const ratio = ++leg.elapsed / leg.steps;
      const distance = leg.target - leg.from;
      nextY = leg.from + distance * ratio ** 3 * (10 + ratio * (-15 + 6 * ratio));
      next = distance * 30 * ratio ** 2 * (1 - ratio) ** 2 / (leg.steps * dt);
      if (leg.elapsed === leg.steps) leg = undefined;
    }
    return { agent_id: id, position_m: [x, nextY, z], velocity_mps: [0, next, 0],
      yaw_rad: next === 0 ? worker.yaw_rad : Math.sign(next) * Math.PI / 2, physics_state: next === 0 ? "settled" : "moving" };
  };
}

export function createRecoveryWorkerController(mode, workX, dt, { id = workerId, staging = stagingY, workTicks = limits.work_ticks } = {}) {
  const state = { phase: "approach", work_ticks: 0, attempts: [], interruptions: [], gap_wait_ticks: 0 };
  const goal = { approach: curbY, ready: curbY, entering: workY, working: workY, retreating: curbY, returning: staging };
  const advanceWorker = workerMotion(dt, id);
  return { state, step(observation, enabled = true) {
    const worker = observation.agents.find(row => row.id === id);
    if (!worker) return undefined;
    if (!enabled) return { pedestrians: [advanceWorker(worker, staging)] };
    if ((state.phase === "approach" || state.phase === "retreating") && arrived(worker, curbY)) state.phase = "ready";
    if (state.phase === "entering" && arrived(worker, workY)) state.phase = "working";
    if (state.phase === "working" && state.work_ticks === workTicks) state.phase = "returning";
    if (state.phase === "returning" && arrived(worker, staging)) return { cleared_pedestrians: [id] };

    const tick = observation.tick + 1;
    if (state.phase === "ready") {
      const hazard = mode !== "scheduled" && nearestTraffic(observation, workX, worker);
      if (hazard) state.gap_wait_ticks++;
      else {
        state.phase = "entering";
        state.attempts.push(tick);
      }
    } else if (mode === "interruptible" && (state.phase === "entering" || state.phase === "working")) {
      const hazard = nearestTraffic(observation, workX, worker);
      if (hazard) {
        state.interruptions.push({ tick, observed_tick: observation.tick, phase: state.phase, work_ticks: state.work_ticks, ...hazard });
        state.phase = "retreating";
      }
    }
    if (state.phase === "working") state.work_ticks++;
    return { pedestrians: [advanceWorker(worker, goal[state.phase])] };
  } };
}

function addExposure(record, tick) {
  const last = record.exposure.at(-1);
  if (last?.last_tick === tick - 1) last.last_tick = tick;
  else record.exposure.push({ first_tick: tick, last_tick: tick });
  record.exposure_ticks++;
  record.first_entry_tick ??= tick;
}

export function createRecoveryWorkerScenario(source = createPileupReplay(2)) {
  const { scenario, actions, actors, settled_tick } = structuredClone(source);
  const workX = actors.at(-1).final_position_m[0] - 20;
  const stageTick = settled_tick + 53;
  delete scenario.range_sensors;
  for (const [id, z] of [[workLane, 0], [overheadLane, 8]]) {
    scenario.map.lanes.push({ id, centerline_m: [[workX - 60, laneY, z], [workX + 48, laneY, z]],
      width_m: laneWidth, successors: [], allowed_types: ["car"] });
  }
  scenario.map.crosswalks = [{ id: "off-road-staging",
    path_m: [[workX, stagingY, 0], [workX, stagingY - 1, 0]], conflict_movement_ids: [] }];
  scenario.pedestrians = [{ id: workerId, crosswalk_id: "off-road-staging", tick: stageTick, speed_mps: 0.08 }];
  for (const [tick, id, lane, front] of [
    [stageTick + 1, "first-probe", workLane, 6],
    [stageTick + 94, "second-probe", workLane, 25],
    [stageTick + 94, "overhead-probe", overheadLane, 25],
  ]) {
    const action = actions[tick - 1];
    action.arrivals = [...(action.arrivals ?? []), { ...demoArrival(id, lane, front), desired_mps: probeSpeed, entry_speed_mps: probeSpeed }];
  }
  return { scenario, actions, actors, workX, stageTick };
}

export function createRecoveryWorkerReplay(mode = "interruptible", source = createPileupReplay(2)) {
  requireValid(modes.includes(mode), `Unknown recovery worker mode: ${mode}`);
  const { scenario, actions, actors, workX } = createRecoveryWorkerScenario(source);
  const dt = scenario.manifest.step_ns / 1e9;
  scenario.manifest.scenario_id = `recovery-worker-${mode}`;
  scenario.manifest.source = { dataset: "synthetic", recording_id: scenario.manifest.scenario_id };
  const demand_sha256 = createHash("sha256").update(JSON.stringify([scenario.pedestrians,
    actions.filter(row => row.arrivals).map(row => [row.target_tick, row.arrivals])])).digest("hex");

  const controller = createRecoveryWorkerController(mode, workX, dt);
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeCrosswalks: true, includeSameSection: true, sweptActor: row => row.id === workerId });
  const audited = new Set([workerId, ...probes]);
  const wrecks = new Set(actors.map(row => row.id));
  const primary_contacts = [], secondary_contacts = [];
  const vehicles = { requested: 0, exited: 0, removed: 0 };
  const worker = { exposure: [], exposure_ticks: 0, first_entry_tick: null, takeover_tick: null, clear_tick: null,
    peak_speed_mps: 0, peak_acceleration_mps2: 0, completed: false };
  const braking = Object.fromEntries(probes.map(id => [id, { hard_brake_ticks: 0, safety_brake_ticks: 0, minimum_speed_mps: probeSpeed,
    peak_deceleration_mps2: 0, exit_tick: null }]));
  let observation = world.reset(scenario), workerRequested = 0;
  audit.step([]);
  for (const input of actions) {
    const tick = input.target_tick;
    const previous = observation.agents.find(row => row.id === workerId);
    const physics = controller.step(observation);
    if (physics) input.physics = { ...input.physics, ...physics };
    const result = world.step(input);
    observation = result.observation;
    const current = observation.agents.find(row => row.id === workerId);
    let exposed = current?.blocked_lane_ids?.includes(workLane);
    if (current) {
      worker.peak_speed_mps = Math.max(worker.peak_speed_mps, Math.hypot(...current.velocity_mps));
      if (previous) worker.peak_acceleration_mps2 = Math.max(worker.peak_acceleration_mps2,
        Math.hypot(...current.velocity_mps.map((value, axis) => value - previous.velocity_mps[axis])) / dt);
    }
    audit.step(observation.agents.filter(row => audited.has(row.id)));
    vehicles.requested += result.boundary.requested.length;
    vehicles.exited += result.boundary.exited.length;
    vehicles.removed += result.boundary.removed?.length ?? 0;
    for (const { id, tick: exitTick } of result.boundary.exited) if (braking[id]) braking[id].exit_tick = exitTick;
    for (const row of result.events) {
      if (row.type === "contact") {
        const event = { tick, agent_ids: row.agent_ids, contact_time_ns: row.contact_time_ns };
        (row.agent_ids.every(id => wrecks.has(id)) ? primary_contacts : secondary_contacts).push(event);
      }
      if (isCannotStopEvent(row) && braking[row.agent_id]) braking[row.agent_id].safety_brake_ticks++;
      if (row.agent_id !== workerId) continue;
      if (row.type === "pedestrian_requested") workerRequested++;
      if (row.takeover) worker.takeover_tick = tick;
      if (row.type === "pedestrian_physics_cleared") {
        worker.clear_tick = tick;
        worker.completed = true;
      }
      exposed ||= row.swept_blocked_lane_ids?.includes(workLane);
    }
    if (exposed) addExposure(worker, tick);
    for (const id of probes) {
      const action = result.applied_actions[id];
      if (!action) continue;
      const data = braking[id], deceleration = -action.acceleration_mps2;
      data.minimum_speed_mps = Math.min(data.minimum_speed_mps, action.speed_mps);
      data.peak_deceleration_mps2 = Math.max(data.peak_deceleration_mps2, deceleration);
      if (deceleration >= hardBrake - epsilon) data.hard_brake_ticks++;
    }
    const activeVehicles = observation.agents.filter(row => row.type !== "pedestrian").length;
    const pendingVehicles = Object.entries(observation.pending)
      .filter(([type]) => type !== "pedestrian").reduce((sum, [, value]) => sum + value, 0);
    requireValid(vehicles.requested === activeVehicles + pendingVehicles + vehicles.exited + vehicles.removed &&
      workerRequested === observation.agents.length - activeVehicles + (observation.pending.pedestrian ?? 0) + Number(worker.completed),
    `Unbalanced worker scenario demand at tick ${tick}`);
  }
  const { work_ticks, attempts, gap_wait_ticks, interruptions } = controller.state;
  requireValid(worker.completed && work_ticks === limits.work_ticks && worker.peak_speed_mps <= limits.speed_mps + epsilon &&
    worker.peak_acceleration_mps2 <= limits.acceleration_mps2 + epsilon &&
    vehicles.requested === vehicles.exited + vehicles.removed, "The worker plan did not complete within the motion and accounting limits");
  const auditResult = audit.result();
  return { scenario, actions, result: { demand_sha256, vehicles, primary_contacts, secondary_contacts, braking,
    worker: { ...worker, work_ticks, attempts, gap_wait_ticks, interruptions },
    worker_overlap_frames: auditResult.overlapping_frames, worker_sweeps: auditResult.swept_actors } };
}

export function compareRecoveryWorkers() {
  const source = createPileupReplay(2);
  return { study: "synthetic-recovery-worker-v1", step_ns: source.scenario.manifest.step_ns,
    limits: { ...limits }, hard_brake_threshold_mps2: hardBrake,
    cases: Object.fromEntries(modes.map(mode => [mode, createRecoveryWorkerReplay(mode, source).result])) };
}

if (import.meta.main) {
  try {
    let report;
    const { values } = parseArgs({ options: { ...resultJsonOption, case: { type: "string" }, export: { type: "string" } } });
    requireValid(values.export !== undefined || values.case === undefined, "Use --case with --export");
    if (values.export === undefined) console.log(JSON.stringify(report = compareRecoveryWorkers(), null, 2));
    else {
      const { scenario, actions } = createRecoveryWorkerReplay(values.case);
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(action => JSON.stringify(action)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log }));
    }
    // An export is one case: its result is that case's measurement (research/result-json.mjs pick).
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => (values.export === undefined ? report : pick(compareRecoveryWorkers(), "cases", values.case ?? "interruptible")),
      // state.attempts.push(tick): the tick of each work attempt.
      units: { attempts: "tick" } });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
