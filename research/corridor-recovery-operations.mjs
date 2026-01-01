import { compilePlanarSweep } from "./planar-footprints.mjs";
import { isId, isVector, indexIds, requireValid } from "./road-map.mjs";
import { roadsideBody } from "./corridor-roadside-stops.mjs";

const EPS = 1e-8;
const intersects = (a, b) => a.min_m.every((min, axis) => min < b.max_m[axis] && b.min_m[axis] < a.max_m[axis]);

function footprintPose(actor) {
  const { body, base, top } = roadsideBody(actor);
  return { ...actor, position_m: [body.x, body.y, base], length_m: 2 * body.halfLength,
    width_m: 2 * body.halfWidth, height_m: top - base };
}

function requireWorkspace(operation, actor, proposed) {
  const sweep = compilePlanarSweep(footprintPose(actor), footprintPose({ ...actor, ...proposed }));
  const min = [sweep.minX, sweep.minY, Math.min(sweep.z, sweep.z + sweep.vz)];
  const max = [sweep.maxX, sweep.maxY, Math.max(sweep.top, sweep.top + sweep.vTop)];
  requireValid(operation.workspace.min_m.every((bound, axis) => min[axis] >= bound - EPS &&
    max[axis] <= operation.workspace.max_m[axis] + EPS),
  `Recovery operation ${operation.id} exceeds its workspace with actor ${actor.id}`);
}

// The workspace stays reserved through stalled and stationary phases, including the clearance tick.
export function createRecoveryOperations(specs, stepSeconds) {
  indexIds(specs, "recovery operation");
  const ids = new Set();
  const operations = specs.map(spec => {
    const { id, load_id, truck_id, start_tick, workspace, begin } = spec;
    requireValid(Number.isSafeInteger(start_tick) && start_tick > 0 && typeof begin === "function" &&
      isId(load_id) && isId(truck_id) && load_id !== truck_id &&
      !ids.has(load_id) && !ids.has(truck_id) && isVector(workspace?.min_m) && isVector(workspace?.max_m) &&
      workspace.min_m.every((value, axis) => value < workspace.max_m[axis]), `Invalid recovery operation ${id}`);
    ids.add(load_id);
    ids.add(truck_id);
    return { ...spec, state: "pending", started_tick: null, cleared_tick: null };
  }).sort((a, b) => a.start_tick - b.start_tick || (a.id < b.id ? -1 : 1));
  requireValid(Number.isFinite(stepSeconds) && stepSeconds > 0, "Invalid recovery operation step");

  function step(world, input, observation) {
    const tick = input.target_tick;
    const poses = new Map(observation.agents.map(actor => [actor.id, actor]));
    const leased = operations.filter(operation => operation.state === "active" || operation.state === "clearable");
    const accepted = [];
    const moving = [...(input.physics?.moving ?? [])], cleared = [...(input.physics?.cleared ?? [])];
    for (const operation of operations) {
      if (operation.state === "cleared") continue;
      if (operation.state === "clearable") {
        cleared.push(operation.load_id, operation.truck_id);
        accepted.push({ operation, removing: true });
        continue;
      }
      const load = poses.get(operation.load_id), truck = poses.get(operation.truck_id);
      const attaching = operation.state === "pending";
      if (attaching && (tick < operation.start_tick || load?.physics_state !== "settled" || !truck ||
          leased.some(other => intersects(operation.workspace, other.workspace)))) continue;
      requireValid(load && truck, `Recovery operation ${operation.id} lost an actor`);
      const trajectory = attaching ? operation.begin({ load, truck, tick, stepSeconds }) : operation.trajectory;
      const started = attaching ? tick : operation.started_tick;
      const sample = trajectory((tick - started) * stepSeconds);
      const loadPose = { ...sample.load, agent_id: operation.load_id, ...(attaching && { tow_vehicle_id: operation.truck_id }) };
      const truckPose = { ...sample.truck, agent_id: operation.truck_id };
      requireWorkspace(operation, load, loadPose);
      requireWorkspace(operation, truck, truckPose);
      moving.push(loadPose, truckPose);
      accepted.push({ operation, trajectory, started, sample });
      if (attaching) leased.push(operation);
    }
    const action = moving.length || cleared.length ? { ...input, physics: { ...input.physics, moving, cleared } } : input;
    const frame = world.step(action);
    const motion = new Map(frame.events.filter(event => event.type === "vehicle_physics_motion").map(event => [event.agent_id, event]));
    const published = new Map(frame.observation.agents.map(actor => [actor.id, actor]));
    const reports = [];
    for (const { operation, removing, started, trajectory, sample } of accepted) {
      const { id, load_id, truck_id } = operation;
      if (removing) {
        operation.state = "cleared";
        operation.cleared_tick = tick;
        reports.push({ operation_id: id, tick, state: "cleared" });
        continue;
      }
      const pair = [load_id, truck_id];
      const lanes = new Set(pair.flatMap(id => [
        ...published.get(id).blocked_lane_ids, ...motion.get(id).swept_blocked_lane_ids,
      ]));
      operation.state = sample.stopped && !lanes.size ? "clearable" : "active";
      operation.trajectory = trajectory;
      operation.started_tick = started;
      reports.push({ operation_id: id, tick, state: operation.state, occupied_lane_ids: [...lanes].sort(), ...sample.diagnostics });
    }
    return { action, frame, reports };
  }
  return { step, observe: () => operations.map(({ id, load_id, truck_id, state, start_tick, started_tick, cleared_tick }) =>
    ({ id, load_id, truck_id, state, start_tick, started_tick, cleared_tick })) };
}
