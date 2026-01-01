import { createHash } from "node:crypto";

import { demoArrival } from "./corridor-disabled-vehicle-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { createPileupReplay } from "./corridor-pileup-demo.mjs";
import { createRecoveryWorkerController, createRecoveryWorkerScenario } from "./corridor-recovery-worker.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";

const workLane = "work-lane";
const jobs = [{ id: "recovery-worker", job: "marking", workTicks: 28 }, { id: "rig-checker", job: "rig-inspection", workTicks: 22 }];
const probes = ["first-probe", "second-probe", "third-probe", "overhead-probe", "third-overhead"];
const epsilon = 1e-8;

function scenarioFor(mode, source) {
  const { scenario, actions, actors, workX, stageTick } = createRecoveryWorkerScenario(source);
  scenario.manifest.scenario_id = `recovery-team-${mode}`;
  scenario.manifest.source = { dataset: "synthetic", recording_id: scenario.manifest.scenario_id };
  scenario.manifest.duration_ticks = 750;
  while (actions.length < scenario.manifest.duration_ticks) actions.push({ target_tick: actions.length + 1 });
  const firstBay = scenario.map.crosswalks[0].path_m[0][1];
  const secondBay = firstBay + 2.15;
  scenario.map.crosswalks.push({ id: "rig-staging", path_m: [[workX, secondBay, 0], [workX, secondBay - 1, 0]],
    conflict_movement_ids: [] });
  scenario.pedestrians.push({ id: jobs[1].id, crosswalk_id: "rig-staging", tick: stageTick, speed_mps: 0.08 });
  const third = actions[stageTick + 326 - 1];
  third.arrivals = [["third-probe", workLane], ["third-overhead", "work-deck"]].map(([id, lane]) => ({
    ...demoArrival(id, lane, 25), desired_mps: 10, entry_speed_mps: 10,
  }));
  return { scenario, actions, actors, workX, bays: [firstBay, secondBay] };
}

function recordWork(record, before, after, tick) {
  if (after === before) return;
  const last = record.work_segments.at(-1);
  if (last?.last_tick === tick - 1) {
    last.last_tick = tick;
    last.to_work_ticks = after;
  } else record.work_segments.push({ first_tick: tick, last_tick: tick, from_work_ticks: before, to_work_ticks: after });
}

function measure(mode, source) {
  const { scenario, actions, actors, workX, bays } = scenarioFor(mode, source);
  const dt = scenario.manifest.step_ns / 1e9;
  const workers = jobs.map(({ id, job, workTicks }, index) => ({
    id, job, workTicks, controller: createRecoveryWorkerController(mode, workX, dt, { id, staging: bays[index], workTicks }),
    approach_tick: null, clear_tick: null, exposure_ticks: 0, work_segments: [], peak_speed_mps: 0, peak_acceleration_mps2: 0,
  }));
  const crewIds = new Set(workers.map(row => row.id));
  const audited = new Set([...crewIds, ...probes]);
  const wrecks = new Set(actors.map(row => row.id));
  const braking = Object.fromEntries(probes.map(id => [id, { hard_brake_ticks: 0, exit_tick: null }]));
  const vehicles = { requested: 0, exited: 0, removed: 0 };
  const primary_contacts = [], secondary_contacts = [];
  const audit = createCorridorFootprintAudit({ includeCrosswalks: true, includeSameSection: true, sweptActor: row => crewIds.has(row.id) });
  const world = new CorridorWorld();
  let observation = world.reset(scenario), crewRequested = 0, crewCompleted = 0;
  let peak_workers_in_aisle = 0, peak_workers_on_road = 0;
  const insideAisle = row => crewIds.has(row.id) && row.position_m[1] - Math.hypot(row.length_m, row.width_m) / 2 <= bays[0] + 0.25;

  for (const action of actions) {
    const tick = action.target_tick, previous = observation;
    const owner = workers.find(row => row.clear_tick === null);
    const updates = [], clear = [];
    for (const worker of workers) {
      const before = worker.controller.state.work_ticks;
      const update = worker.controller.step(previous, worker === owner);
      if (!update) continue;
      if (worker === owner) worker.approach_tick ??= tick;
      updates.push(...update.pedestrians ?? []);
      clear.push(...update.cleared_pedestrians ?? []);
      recordWork(worker, before, worker.controller.state.work_ticks, tick);
    }
    if (updates.length || clear.length) action.physics = { ...action.physics, ...(updates.length && { pedestrians: updates }),
      ...(clear.length && { cleared_pedestrians: clear }) };
    const frame = world.step(action);
    ({ observation } = frame);
    const exposed = new Set(observation.agents.filter(row => crewIds.has(row.id) && row.blocked_lane_ids?.includes(workLane)).map(row => row.id));
    const aisle = new Set([...previous.agents, ...observation.agents].filter(insideAisle).map(row => row.id));
    requireValid(aisle.size <= 1 && [...aisle].every(id => owner?.id === id), `Workers shared the protected aisle at tick ${tick}`);
    peak_workers_in_aisle = Math.max(peak_workers_in_aisle, aisle.size);
    for (const event of frame.events) {
      if (event.type === "contact") {
        (event.agent_ids.every(id => wrecks.has(id)) ? primary_contacts : secondary_contacts).push(event);
      }
      if (!crewIds.has(event.agent_id)) continue;
      if (event.type === "pedestrian_requested") crewRequested++;
      if (event.swept_blocked_lane_ids?.includes(workLane)) exposed.add(event.agent_id);
      if (event.type === "pedestrian_physics_cleared") {
        requireValid(owner?.id === event.agent_id, "Only the worker returning the aisle reservation can clear");
        owner.clear_tick = tick;
        crewCompleted++;
      }
    }
    peak_workers_on_road = Math.max(peak_workers_on_road, exposed.size);
    for (const worker of workers) {
      if (exposed.has(worker.id)) worker.exposure_ticks++;
      const prior = previous.agents.find(row => row.id === worker.id);
      const current = observation.agents.find(row => row.id === worker.id);
      if (!current) continue;
      worker.peak_speed_mps = Math.max(worker.peak_speed_mps, Math.hypot(...current.velocity_mps));
      if (prior) worker.peak_acceleration_mps2 = Math.max(worker.peak_acceleration_mps2,
        Math.hypot(...current.velocity_mps.map((value, axis) => value - prior.velocity_mps[axis])) / dt);
    }
    audit.step(observation.agents.filter(row => audited.has(row.id)));
    const { boundary, applied_actions } = frame;
    vehicles.requested += boundary.requested.length;
    vehicles.exited += boundary.exited.length;
    vehicles.removed += boundary.removed?.length ?? 0;
    for (const { id, tick: exit } of boundary.exited) if (braking[id]) braking[id].exit_tick = exit;
    for (const id of probes) if (applied_actions[id]?.acceleration_mps2 <= -3 + epsilon) braking[id].hard_brake_ticks++;
    const activeVehicles = observation.agents.filter(row => row.type !== "pedestrian").length;
    const pendingCrew = observation.pending.pedestrian ?? 0;
    const pendingVehicles = Object.values(observation.pending).reduce((sum, value) => sum + value, 0) - pendingCrew;
    requireValid(vehicles.requested === activeVehicles + pendingVehicles + vehicles.exited + vehicles.removed &&
      crewRequested === observation.agents.length - activeVehicles + pendingCrew + crewCompleted, `Unbalanced recovery demand at tick ${tick}`);
  }
  requireValid(crewRequested === workers.length && crewCompleted === workers.length && vehicles.requested === vehicles.exited + vehicles.removed &&
    workers.every(row => row.controller.state.work_ticks === row.workTicks && row.peak_speed_mps <= 1.4 + epsilon &&
      row.peak_acceleration_mps2 <= 1.5 + epsilon), "Recovery crew did not complete within the motion and accounting limits");
  const demand_sha256 = createHash("sha256").update(JSON.stringify([scenario.pedestrians,
    actions.filter(row => row.arrivals).map(row => [row.target_tick, row.arrivals])])).digest("hex");
  return { demand_sha256, vehicles, braking, primary_contacts, secondary_contacts, peak_workers_in_aisle, peak_workers_on_road: peak_workers_on_road,
    workers: workers.map(({ controller, workTicks, ...record }) => ({ ...record, ...controller.state })), worker_audit: audit.result() };
}

export function compareRecoveryTeam() {
  const source = createPileupReplay(2);
  return { step_ns: source.scenario.manifest.step_ns, guarded: measure("guarded", source), interruptible: measure("interruptible", source) };
}

if (import.meta.main) console.log(JSON.stringify(compareRecoveryTeam(), null, 2));
