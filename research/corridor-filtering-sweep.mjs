import { createHash } from "node:crypto";
import { parseArgs } from "node:util";

import { nativeCore } from "../physics/native-core.js";
import { createFilteringScenario } from "./corridor-filtering-experiment.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createFilteringObserver } from "./filtering-observer.mjs";
import { requireValid } from "./road-map.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

function run({ width, leaderSpeed, stepMs, enabled, grip, returnObservation, queueSpacing, durationSeconds }) {
  const model = createFilteringScenario({ enabled });
  if (grip !== 1) model.weather = { ambient: { grip_scale: grip } };
  const step = stepMs / 1000;
  model.manifest.step_ns = stepMs * 1e6;
  model.manifest.duration_ticks = Math.round(durationSeconds / step);
  model.signalIntervals[0].until_tick = model.manifest.duration_ticks + 1;
  const lane = model.map.lanes[0];
  const start = 9, end = 77;
  lane.left_boundary_m = [[0, width / 2, 0], [120, width / 2, 0]];
  lane.right_boundary_m = [[0, -width / 2, 0], [120, -width / 2, 0]];
  model.map.stop_lines[0].line_m = [[120, -width / 2, 0], [120, width / 2, 0]];
  if (lane.filtering) lane.filtering.width_m = width;
  model.arrivals[0].desired_mps = leaderSpeed;
  for (const [index, request] of model.arrivals.entries()) {
    request.tick = Math.round([0, 6.4, 10][index] / step) + 1;
  }
  if (queueSpacing) {
    const [car, ...riders] = model.arrivals;
    const hint = Math.min(leaderSpeed, 1.7);
    const cars = Array.from({ length: 6 }, (_, index) => ({ ...car, id: `car-${index + 1}`, tick: index + 1,
      entry_front_s_m: 24 + (5 - index) * queueSpacing, entry_speed_mps: hint }));
    model.arrivals = [...cars, ...riders];
  }
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, captureWitnesses: true,
    sweptActor: agent => agent.type === "motorcycle" });
  const observer = createFilteringObserver({ width_m: width, centerline_m: [[start, 0, 0], [end, 0, 0]] }, { includeKinematics: true, returnObservation });
  const world = new CorridorWorld();
  const initial = world.reset(model);
  observer.observe(initial);
  audit.step(initial.agents);
  const completed = new Map(), passEvents = [], safetyEvents = [];
  let shifted = 0, frame;
  const trace = createHash("sha256");
  do {
    frame = world.step();
    trace.update(JSON.stringify(frame));
    const { agents, tick } = frame.observation;
    audit.step(agents);
    observer.observe(frame.observation);
    for (const event of frame.events) {
      if (event.type === "despawn" && event.reason === "route_completed") completed.set(event.agent_id, tick);
      if (event.type === "filter_pass") passEvents.push({ rider: event.agent_id, leader: event.passed_agent_id, time_s: tick * step });
      if (isCannotStopEvent(event)) safetyEvents.push({ ...event, time_s: tick * step });
    }
    shifted += agents.filter(agent => Math.abs(agent.lateral_offset_m ?? 0) > 1e-8).length;
    requireValid(agents.every(agent => !(agent.lateral_offset_m) || agent.lane_id === "street" &&
      agent.s_m - agent.length_m / 2 >= start - 1e-8 && agent.s_m + agent.length_m / 2 <= end + 1e-8 &&
      Math.abs(agent.lateral_offset_m) + agent.width_m / 2 <= width / 2 + 1e-8),
    `Rider moved out of the declared filtering area at step ${tick}`);
  } while (!frame.done);
  const pending = Object.values(frame.observation.pending).reduce((sum, count) => sum + count, 0);
  requireValid(completed.size + pending + frame.observation.agents.length === model.arrivals.length, "Motorcycle trial did not balance");
  const trips = model.arrivals.filter(row => row.type === "motorcycle").map(({ id, tick }) => ({
    id, request_to_finish_s: completed.has(id) ? (completed.get(id) - tick) * step : null,
  }));
  return { enabled, completed: completed.size, pending, lateral_motion_vehicle_s: shifted * step,
    ...(queueSpacing && { still_on_route: frame.observation.agents.map(({ id, lane_id, s_m, speed_mps, lateral_offset_m }) =>
      ({ id, lane_id, s_m, speed_mps, lateral_offset_m })) }),
    core_passes: passEvents, safety_brakes: safetyEvents.length, safety_events: safetyEvents, trips, observation: observer.result(),
    clearance_audit: audit.result(), trace_sha256: trace.digest("hex") };
}

function main() {
  requireValid(nativeCore, "Activate Junction C++ before running the motorcycle filtering sweep");
  const { values } = parseArgs({ options: { "grip-scale": { type: "string", default: "1" }, "observe-return": { type: "boolean" },
    queue: { type: "boolean" } } });
  const grip = Number(values["grip-scale"]);
  requireValid(grip > 0 && grip <= 1, "Expected --grip-scale between 0 (exclusive) and 1");
  const returnObservation = values["observe-return"] ? { window_s: 3, lateral_clearance_m: 0.15 } : undefined;
  const durationSeconds = values.queue ? 200 : 120;
  const cases = [];
  for (const stepMs of [50, 100, 200]) {
    for (const width of [3.2, 3.8, 4.5]) {
      for (const leaderSpeed of (values.queue ? [1.2, 1.7] : [1.7, 3.5, 5])) {
        for (const queueSpacing of (values.queue ? [7, 9] : [null])) {
          cases.push({ step_ms: stepMs, width_m: width, leader_speed_mps: leaderSpeed,
            ...(queueSpacing && { queue_initial_front_spacing_m: queueSpacing }),
            runs: [false, true].map(enabled => run({ width, leaderSpeed, stepMs, enabled, grip, returnObservation, queueSpacing, durationSeconds })) });
        }
      }
    }
  }
  console.log(JSON.stringify({ backend: "cpp", ...(values.queue && { cars: 6, motorcycles: 2, duration_s: durationSeconds }),
    ...(grip !== 1 && { grip_scale: grip }),
    ...(returnObservation && { return_observation: returnObservation }), cases }, null, 2));
}

if (import.meta.main) main();
