import { indexIds, isId, isRecord, isVector, requireValid } from "./road-map.mjs";
import { actorBody, compileObstacle, firstSurface } from "./range-sensors.mjs";

const targetHeights = [0.2, 0.55, 0.85];
const EPS = 1e-8;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function compileObserver({ id, agent_id, target_ids, eye_offset_m, range_m, half_fov_rad = Math.PI / 2,
  half_vertical_fov_rad = Math.PI / 2, min_transmission = 0.05, period_ticks = 1 }) {
  const withinAngle = (angle, max) => Number.isFinite(angle) && angle >= 0 && angle <= max;
  requireValid(isId(agent_id) && Array.isArray(target_ids) && target_ids.length > 0 && new Set(target_ids).size === target_ids.length &&
    Array.from(target_ids).every(target => isId(target) && target !== agent_id) &&
    isVector(eye_offset_m) && eye_offset_m[2] > 0 && Number.isFinite(range_m) && range_m > 0 && withinAngle(half_fov_rad, Math.PI) &&
    withinAngle(half_vertical_fov_rad, Math.PI / 2) && Number.isFinite(min_transmission) && min_transmission >= 0 && min_transmission <= 1 &&
    Number.isSafeInteger(period_ticks) && period_ticks > 0, `Invalid driver visibility observer: ${id}`);
  return { id, agent_id, targets: [...target_ids], eyeOffset: [...eye_offset_m], range: range_m,
    halfFov: half_fov_rad, halfVerticalFov: half_vertical_fov_rad, minTransmission: min_transmission, period: period_ticks };
}

function sampleTarget(observer, carrier, eye, target, solids, tick, weather) {
  let inView = 0, clear = 0, visible = 0;
  const blockers = new Set();
  for (const height of targetHeights) {
    const vertical = (height - 0.5) * (target.max[2] - target.min[2]);
    const aim = target.center.map((value, axis) => value + target.basis[2][axis] * vertical);
    const delta = aim.map((value, axis) => value - eye[axis]);
    const distance = Math.hypot(...delta);
    if (distance <= EPS || distance > observer.range) continue;
    const [forward, left, up] = carrier.basis.map(axis => dot(axis, delta));
    if (Math.abs(Math.atan2(left, forward)) > observer.halfFov ||
        Math.abs(Math.atan2(up, Math.hypot(forward, left))) > observer.halfVerticalFov) continue;
    inView++;
    const direction = delta.map(value => value / distance);
    let nearest = distance - EPS, blocker;
    for (const body of solids) {
      if (body === carrier || body === target) continue;
      const hit = firstSurface(body, eye, direction, true);
      if (hit < nearest || (hit === nearest && blocker !== undefined && body.id < blocker)) {
        nearest = hit;
        blocker = body.id;
      }
    }
    if (blocker !== undefined) {
      blockers.add(blocker);
      continue;
    }
    clear++;
    const transmission = weather?.opticalTransmission(eye, aim, tick) ?? 1;
    if (transmission > 0 && transmission >= observer.minTransmission) visible++;
  }
  const status = visible ? "visible" : clear ? "attenuated" : inView ? "occluded" : "outside_view";
  return { target_id: target.id, status, clear_rays: clear, visible_rays: visible, blocker_ids: [...blockers].sort() };
}

export function compileDriverVisibility(config, sharedObstacles = []) {
  requireValid(isRecord(config), "Expected driver visibility configuration");
  const { observers: definitions, obstacles: ownObstacles = [] } = config;
  indexIds(definitions, "driver visibility observer");
  requireValid(Array.isArray(ownObstacles), "Expected driver visibility obstacles array");
  const allObstacles = [...sharedObstacles, ...ownObstacles];
  indexIds(allObstacles, "driver visibility obstacle");
  const obstacles = allObstacles.map(row => ({ id: row.id, ...compileObstacle(row) }));
  const observers = definitions.map(compileObserver);
  return {
    sample({ tick, time_ns, agents, physics_objects = [] }, weather) {
      const due = observers.filter(row => tick % row.period === 0);
      if (!due.length) return [];
      const actors = [...agents, ...physics_objects].filter(row => row.valid === true);
      const bodies = new Map(actors.map(row => [row.id, actorBody(row)]));
      const solids = [...obstacles, ...bodies.values()];
      return due.map(observer => {
        const { id: observer_id, agent_id } = observer;
        const envelope = { observer_id, agent_id, tick, time_ns };
        const carrier = bodies.get(agent_id);
        if (!carrier) return { ...envelope, status: "observer_unavailable", targets: [] };
        const eye_position_m = carrier.origin.map((coordinate, axis) => coordinate +
          carrier.basis.reduce((offset, direction, i) => offset + direction[axis] * observer.eyeOffset[i], 0));
        return { ...envelope, status: "ok", eye_position_m, targets: observer.targets.map(target_id => {
          const target = bodies.get(target_id);
          return target ? sampleTarget(observer, carrier, eye_position_m, target, solids, tick, weather) :
            { target_id, status: "target_unavailable" };
        }) };
      });
    },
  };
}
