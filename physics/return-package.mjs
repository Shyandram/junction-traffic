import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { InvalidBoundaryAction } from "../research/corridor-boundary.mjs";
import { createCorridorFootprintAudit } from "../research/corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { compileReturnStationProjection } from "../research/corridor-physics-return.mjs";
import { createShoulderReentryScenario } from "../research/corridor-shoulder-reentry.mjs";
import { CorridorWorld } from "../research/corridor-world.mjs";
import { requireValid } from "../research/road-map.mjs";
import { compileRoutes, poseAt } from "../research/route-geometry.mjs";
import { VehicleBody, vehicleSpec } from "./vehicle.js";
import { resultJsonOption, writeResultJson } from "../research/result-json.mjs";

const cases = ["open", "busy", "closed"];
const recoveringId = "recovering";
const shoulderLaneId = "shoulder";
const takeoverTick = 20;
const substeps = 10;
const recoveryDwellS = 1;
const targetStopM = 37.75;
const surface = { mu: { peak: 1, slide: 0.8 } };
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

function advanceBody(body, projectPullOff, dt, target, summary) {
  for (let index = 0; index < substeps; index++) {
    const halfWheelbase = body.spec.wheelbase / 2;
    const [front, centre] = projectPullOff([
      [body.x + Math.cos(body.yaw) * halfWheelbase, body.y + Math.sin(body.yaw) * halfWheelbase], [body.x, body.y],
    ]);
    const remaining = target - centre.s_m;
    const speed = body.u;
    const desired = Math.max(0, Math.min(8, Math.sqrt(Math.max(0, 2 * 1.6 * remaining)), remaining > 0.5 ? 8 : 1.2 * remaining));
    const ax = remaining <= 0.01 && speed < 0.2 ? -2 : Math.max(-5, Math.min(2, 1.2 * (desired - speed)));
    const steer = wrap(front.yaw - body.yaw) + Math.atan2(-2 * front.lateral, Math.abs(speed) + 0.8);
    body.setControl({ ax, steer });
    body.step(dt / substeps, surface);
    summary.peak_decel_mps2 = Math.max(summary.peak_decel_mps2, -body.ax);
  }
}

export function buildShoulderReturn(condition = "busy") {
  requireValid(cases.includes(condition), "Expected a shoulder return case: open, busy or closed");
  const { scenario, actions: schedule } = createShoulderReentryScenario(condition === "open" ? "physical-open" : "physical-busy",
    { scriptedReturn: false });
  const { step_ns } = scenario.manifest;
  const dt = step_ns / 1e9;
  scenario.manifest.scenario_id = `tyre-driven-shoulder-return-${condition}`;
  if (condition === "closed") scenario.closures = [{ lane_id: "acceleration", tick: 185, until_tick: 220 }];
  const build = compileRoutes(scenario.map);
  const pullOff = build(["approach", shoulderLaneId]);
  const shoulder = build([shoulderLaneId]);
  const projectPullOff = compileReturnStationProjection(pullOff);
  const projectShoulder = compileReturnStationProjection(shoulder);
  const target = pullOff.parts.at(-1).offset + targetStopM;
  const world = new CorridorWorld();
  const audit = createCorridorFootprintAudit({ includeMovements: true, sweptActor: row => row.id === recoveringId });
  let observation = world.reset(scenario);
  let body, stationaryTicks = 0, returnRow;
  const summary = { takeover_tick: null, settled_tick: null, return_tick: null, stop_dwell_tick: null, merge_tick: null,
    priority_merge_tick: null, exit_tick: null, peak_decel_mps2: 0, deferred_return_ticks: [] };
  const actions = [];
  let requested = 0, exited = 0;
  for (const action of schedule) {
    const tick = action.target_tick;
    if (tick === takeoverTick) {
      const actor = observation.agents.find(row => row.id === recoveringId);
      requireValid(actor?.physics_state === undefined && actor?.valid, "The recovering vehicle must be under traffic control");
      const [x, y, z] = actor.position_m, [vx, vy] = actor.velocity_mps;
      body = new VehicleBody(vehicleSpec(actor.type, { length: actor.length_m, width: actor.width_m }), { x, y, z, vx, vy, yaw: actor.yaw_rad });
    }

    let input = action;
    if (body && summary.settled_tick === null) {
      advanceBody(body, projectPullOff, dt, target, summary);
      const station = projectShoulder([[body.x, body.y]])[0].s_m;
      const lanePose = poseAt(shoulder, station, 0, true);
      const pose = { agent_id: recoveringId, position_m: [body.x, body.y, body.z], yaw_rad: body.yaw,
        pitch_rad: body.pitch, roll_rad: body.roll };
      const positionError = Math.hypot(...pose.position_m.map((value, axis) => value - lanePose.position_m[axis]));
      const yawError = Math.abs(wrap(pose.yaw_rad - lanePose.yaw_rad));
      const halfLength = body.spec.length / 2;
      const aligned = station >= halfLength && station + halfLength < shoulder.length && positionError < 0.015 &&
        yawError < 0.01 && Math.abs(body.pitch - lanePose.pitch_rad) < 0.004 && Math.abs(body.roll) < 0.01;
      const stationary = body.speed < 0.01 && Math.abs(body.r) < 0.001 && Math.abs(body.pitchRate) < 0.01;
      stationaryTicks = aligned && stationary ? stationaryTicks + 1 : 0;
      if (stationaryTicks === 3) {
        input = { ...action, physics: { disabled: [pose] } };
        returnRow = { agent_id: recoveringId, lane_id: shoulderLaneId, s_m: station };
        summary.stop_station_m = station;
        summary.position_error_m = positionError;
        summary.yaw_error_rad = yawError;
      } else {
        input = { ...action, physics: { moving: [{ ...pose, velocity_mps: [body.vx, body.vy, 0], yaw_rate_rad_s: body.r,
          damage: { disabled: false } }] } };
      }
    } else if (returnRow && summary.return_tick === null && tick >= summary.settled_tick + Math.ceil(recoveryDwellS / dt)) {
      input = { ...action, physics: { returned: [returnRow] } };
    }

    let frame;
    try {
      frame = world.step(input);
    } catch (error) {
      if (!input.physics?.returned || !(error instanceof InvalidBoundaryAction) ||
          !error.message.startsWith("Physics return requires an open continuation:")) throw error;
      summary.deferred_return_ticks.push(tick);
      input = action;
      frame = world.step(input);
    }
    actions.push(input);
    observation = frame.observation;
    audit.step(observation.agents);
    requested += frame.boundary.requested.length;
    exited += frame.boundary.exited.length;
    requireValid(requested === exited + observation.agents.length + observation.pending.car,
      `Unbalanced physical return demand at step ${tick}`);
    for (const event of frame.events) {
      if (event.agent_id === recoveringId) {
        if (event.type === "vehicle_physics_motion" && event.takeover) summary.takeover_tick = tick;
        if (event.type === "vehicle_disabled") summary.settled_tick = tick;
        if (event.type === "vehicle_physics_return") summary.return_tick = tick;
        if (event.type === "stop_sign_full_stop") summary.stop_dwell_tick = tick;
        if (event.type === "movement_enter" && event.movement_id === "shoulder-merge") summary.merge_tick = tick;
      } else if (event.type === "movement_enter" && event.movement_id === "mainline-merge") summary.priority_merge_tick = tick;
    }
    if (frame.boundary.exited.some(row => row.id === recoveringId)) summary.exit_tick = tick;
  }
  requireValid(summary.exit_tick !== null && summary.return_tick !== null, "The physical recovery did not finish within the scene");
  summary.footprints = audit.result().swept_actors;
  return { scenario, actions, summary };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ options: { case: { type: "string", default: "busy" }, export: { type: "string" }, ...resultJsonOption } });
    const { scenario, actions, summary } = buildShoulderReturn(values.case);
    if (!values.export) console.log(JSON.stringify(summary, null, 2));
    else {
      const manifest = await writeCorridorPackage(scenario, values.export);
      const actions_log = join(values.export, "actions.jsonl");
      await writeFile(actions_log, actions.map(row => JSON.stringify(row)).join("\n") + "\n", { flag: "wx" });
      console.log(JSON.stringify({ manifest, actions_log, summary }));
    }
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: () => summary });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
