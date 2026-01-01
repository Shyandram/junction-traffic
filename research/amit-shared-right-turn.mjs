import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { inferredFront } from "./directed-line-observer.mjs";
import { hasSweptOverlap, sweptConflictWindow, sweptPlanarFootprints } from "./planar-footprints.mjs";
import { isVector, requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const cross = ([ax, ay], [bx, by]) => ax * by - ay * bx;
const relative = (from, to) => [to[0] - from[0], to[1] - from[1]];
const offset = ([x, y, z], [dx, dy], distance) => [x + dx * distance, y + dy * distance, z];
const midpoint = ([first, second]) => first.map((value, i) => (value + second[i]) / 2);

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = (sorted.length - 1) / 2;
  return sorted.length ? (sorted[Math.floor(middle)] + sorted[Math.ceil(middle)]) / 2 : null;
}

function orientedFraction(line, fraction) {
  if (!line || !Number.isFinite(fraction)) return null;
  return cross(line.direction_xy, relative(...line.line_m)) < 0 ? fraction : 1 - fraction;
}

function observedPath(samples, from, to) {
  const segments = [];
  let covered = from, distance = 0;
  for (let index = 1; index < samples.length; index++) {
    const previous = samples[index - 1], next = samples[index];
    const start = Math.max(from, previous.time), end = Math.min(to, next.time);
    if (end <= start) continue;
    if (start !== covered || next.tick !== previous.tick + 1 || !previous.position || !next.position) return null;
    const length = Math.hypot(...relative(previous.position, next.position)) * (end - start) / (next.time - previous.time);
    segments.push({ start, end, fromM: distance, toM: distance + length });
    distance += length;
    covered = end;
    if (covered === to) break;
  }
  if (covered !== to) return null;
  if (distance === 0) return { distance, thirds: [] };

  // Use the first arrival at each cut so a stop at the cut counts in the following third.
  const timeAt = target => {
    const { start, end, fromM, toM } = segments.find(segment => segment.toM >= target);
    return start + (end - start) * (target - fromM) / (toM - fromM);
  };
  const length = distance / 3;
  const cuts = [from, timeAt(length), timeAt(2 * length), to];
  const thirds = cuts.slice(1).map((end, index) => {
    const seconds = (end - cuts[index]) / 1e9;
    return { seconds, frontSpeed: length / seconds };
  });
  return { distance, thirds };
}

export function createAmitTurnSpeedObserver(include, { front = inferredFront, stop, exit } = {}) {
  const observations = new Map();
  return {
    observe({ time_ns: time, tick, agents }) {
      for (const agent of agents) {
        if (agent.valid !== true || !include(agent) || !isVector(agent.velocity_mps)) continue;
        if (!observations.has(agent.id)) observations.set(agent.id, []);
        const point = front(agent);
        const position = point?.length === 2 && point.every(Number.isFinite) ? point : null;
        observations.get(agent.id).push({ time, tick, position, speed: Math.hypot(...agent.velocity_mps) });
      }
    },
    result(records) {
      const stops = new Map(records.filter(row => row.line_id === "stop").map(row => [row.agent_id, row]));
      const trips = [];
      for (const { agent_id, type, time_ns: end, line_id, line_fraction, speed_mps } of records) {
        const entry = stops.get(agent_id), start = entry?.time_ns;
        if (line_id !== "exit" || !(start < end)) continue;
        const observed = observations.get(agent_id) ?? [];
        const values = observed.filter(({ time }) => time >= start && time <= end).map(({ speed }) => speed);
        if (values.length) trips.push({ type, samples: values.length, speed: median(values), duration: (end - start) / 1e9,
          path: observedPath(observed, start, end), stopSpeed: entry.speed_mps, exitSpeed: speed_mps,
          stopFraction: orientedFraction(stop, entry.line_fraction),
          exitFraction: orientedFraction(exit, line_fraction) });
      }
      const describe = rows => {
        const observedDistances = rows.map(row => row.path?.distance).filter(Number.isFinite);
        const gateSpeed = key => {
          const values = rows.map(row => row[key]).filter(Number.isFinite);
          return { trips: values.length, p50_mps: median(values) };
        };
        const path_thirds = [0, 1, 2].map(index => {
          const sections = rows.map(row => row.path?.thirds[index]).filter(section => section?.seconds > 0);
          return { trips: sections.length, duration_p50_s: median(sections.map(section => section.seconds)),
            front_speed_p50_mps: median(sections.map(section => section.frontSpeed)) };
        });
        return { trips: rows.length, samples: rows.reduce((sum, row) => sum + row.samples, 0),
          median_of_trip_medians_mps: median(rows.map(row => row.speed)), stop_to_exit_p50_s: median(rows.map(row => row.duration)),
          continuous_path_trips: observedDistances.length, stop_to_exit_path_p50_m: median(observedDistances),
          stop_fraction_p50: median(rows.map(row => row.stopFraction).filter(Number.isFinite)),
          exit_fraction_p50: median(rows.map(row => row.exitFraction).filter(Number.isFinite)),
          gate_speeds: { stop: gateSpeed("stopSpeed"), exit: gateSpeed("exitSpeed") }, path_thirds };
      };
      return { all: describe(trips), by_type: Object.fromEntries(["car", "motorcycle"].map(type => [type, describe(trips.filter(row => row.type === type))])) };
    },
  };
}

export function amitRightTurnExit(source, exit, origin) {
  const marking = source.exit_lines?.find(row => row.id === `exitline:${exit}`);
  const points = marking?.line_m;
  requireValid(points?.length === 2 && points.every(isVector) && points.every(row => row[2] === origin[2]),
    `Missing planar AMIT right turn exit marking ${exit}`);
  const [x, y] = relative(...points);
  const length = Math.hypot(x, y);
  const [outX, outY] = relative(origin, midpoint(points));
  const sign = Math.sign(x * outY - y * outX);
  requireValid(length > 1e-8 && sign !== 0, `Invalid AMIT right turn exit marking ${exit}`);
  return { ...marking, direction_xy: [(-y / length * sign) || 0, (x / length * sign) || 0] };
}

export function buildAmitSharedRightTurn(map, source, { approach, exit, outer, exitFraction = 0.5, conflictsByType = false }) {
  const shared = map.lanes.find(row => row.id === outer.approach_lane_id);
  const signal = source.signal_groups.find(row => row.id === `${approach}R`);
  requireValid(shared && signal?.stop_line_ids.includes(`stopline:${approach}`), `Missing AMIT right turn approach or signal ${approach}`);
  const [previous, start] = shared.centerline_m.slice(-2);
  const delta = relative(previous, start);
  const length = Math.hypot(...delta);
  requireValid(length > 1e-8, "Invalid shared right turn approach segment");
  const heading = delta.map(value => value / length);
  const exitLine = amitRightTurnExit(source, exit, start);
  requireValid(Number.isFinite(exitFraction) && exitFraction >= 0 && exitFraction <= 1, "Expected right turn exit fraction between zero and one");
  const ratio = orientedFraction(exitLine, exitFraction);
  const [first, second] = exitLine.line_m;
  const end = first.map((value, axis) => value * (1 - ratio) + second[axis] * ratio);
  const outward = exitLine.direction_xy;
  const turn = cross(heading, outward);
  const displacement = relative(start, end);
  requireValid(turn < -0.25, `AMIT ${approach}:${exit} must turn right`);
  const distanceFromStart = cross(displacement, outward) / turn;
  const distanceFromEnd = cross(heading, displacement) / turn;
  requireValid(distanceFromStart > 0 && distanceFromEnd > 0, `AMIT ${approach}:${exit} has no usable forward tangent intersection`);
  const control = offset(start, heading, distanceFromStart);
  const curve = Array.from({ length: 13 }, (_, index) => {
    const t = index / 12;
    return start.map((coordinate, i) => (1 - t) ** 2 * coordinate + 2 * (1 - t) * t * control[i] + t ** 2 * end[i]);
  });

  const result = structuredClone(map);
  const exitLaneId = `right:${approach}:${exit}:departure`;
  const movementId = `right:${approach}:${exit}`;
  result.lanes.find(row => row.id === shared.id).successors.push(exitLaneId);
  result.lanes.push({ id: exitLaneId, centerline_m: [end, offset(end, outward, 22)],
    allowed_types: [...shared.allowed_types], successors: [] });
  const movement = { id: movementId, incoming_lane_id: shared.id, outgoing_lane_id: exitLaneId, path_m: curve };
  result.movements.push(movement);
  result.signal_groups.push({ id: signal.id, stop_line_ids: [outer.stop_line_id], movement_ids: [movementId] });
  result.exit_lines = [...(result.exit_lines ?? []), { id: exitLine.id, lane_id: exitLaneId, line_m: exitLine.line_m }];
  result.import_metadata = { ...result.import_metadata, operational_scope: "through_with_shared_right_turn" };

  const routeFor = compileRoutes(result);
  const lanes = new Map(result.lanes.map(lane => [lane.id, lane]));
  const sweptMovement = row => {
    const route = routeFor([row.incoming_lane_id, row.outgoing_lane_id]);
    const part = route.parts.find(({ segment }) => segment.location.movement_id === row.id);
    const bounds = { start_s_m: part.offset, end_s_m: part.offset + part.segment.length, padding_m: 0.125 };
    const outgoingTypes = lanes.get(row.outgoing_lane_id).allowed_types;
    const types = conflictsByType ? lanes.get(row.incoming_lane_id).allowed_types.filter(type => outgoingTypes.includes(type)).toSorted() : ["car"];
    return types.map(type => {
      const shape = corridorVehicleFootprint(type);
      return { type, route, id: row.id, bounds, length: part.segment.length, shape, sweep: sweptPlanarFootprints(route, shape, bounds) };
    });
  };
  const section = (side, other) => {
    const [, last] = sweptConflictWindow(side.route, side.shape, other.sweep, side.bounds);
    return { movement_id: side.id, start_s_m: 0, end_s_m: Math.min(side.length, last - side.bounds.start_s_m) };
  };
  const turnSweeps = sweptMovement(movement);
  const protectedPaths = result.movements.filter(row => row !== movement).flatMap(row =>
    sweptMovement(row).flatMap(other => turnSweeps.filter(turn => hasSweptOverlap(turn.sweep, other.sweep)).map(turn => ({
      id: `${movementId}:${row.id}${conflictsByType ? `:${other.type}:${turn.type}` : ""}`,
      paths: [[section(other, turn)], [section(turn, other)]],
      ...(conflictsByType && { vehicle_types: [[other.type], [turn.type]] }),
    }))));
  result.path_conflicts = [...(result.path_conflicts ?? []), ...protectedPaths];
  return { map: result, movementId, exitLaneId, exitLine, signalGroupId: signal.id };
}
