// What the driven car is told at a real place, beyond the ground-truth observation of port/observation.mjs (design
// docs/superpowers/specs/2026-12-25-drive-real-places-design.md §3): its route as the core has it, the next stop line and signal,
// who the map says goes first at the next junction, speed limits, the lanes beside it, crossings and who is on them. It only reads
// the map and one frame; it describes rules and never says "go" (that is the core's junction gate).
//
// Unless groundTruth is set it hands out only what a driver could know (design §3): nothing about what others intend or why they
// stand, and the colour of no light but the one the car faces next.
//
// Distances called distance_m are along the route from the car's front bumper; 0 once the front is past the point.

import { CAR } from "../research/site-stop-clearance.mjs";
import { markVisibility } from "./visibility.mjs";

const TURN_STRAIGHT_RAD = Math.PI / 6; // ASSUMED: heading change below 30 degrees reads as straight on
const TURN_BACK_RAD = 5 * Math.PI / 6; // ASSUMED: above 150 degrees a U-turn
const AHEAD_M = 100; // ASSUMED: how far ahead crossings, speed limits and junction traffic are listed
export const ROUTE_POINT_STEP_M = 5; // ASSUMED: spacing of the route points, the first beside the car

// What the core's frame says of another road user that no driver can see.
const UNSEEN_KEYS = ["movement_id", "from_lane_id", "to_lane_id", "lane_change", "wait_reason", "required_lane_change_zone_id",
  "waiting_area_id", "physics_state", "damage", "vehicle_failure"];

const speedOf = agent => Math.hypot(...agent.velocity_mps);
const flat = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const lengthOf = points => points.slice(1).reduce((sum, point, i) => sum + flat(points[i], point), 0);
const heading = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

// Arc length of the point of a polyline nearest to p, and the signed offset (positive left).
function project(points, p) {
  let best = { distance: Infinity, at: 0, left: 0 }, run = 0;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1], dx = points[i][0] - ax, dy = points[i][1] - ay, length = Math.hypot(dx, dy);
    if (!length) continue;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / (length * length)));
    const distance = Math.hypot(ax + t * dx - p[0], ay + t * dy - p[1]);
    if (distance < best.distance) best = { distance, at: run + t * length, left: (dx * (p[1] - ay) - dy * (p[0] - ax)) / length };
    run += length;
  }
  return best;
}

// Where segment a-b crosses segment c-d, as the fraction along a-b, or null.
function crossing(a, b, c, d) {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1];
  const denominator = rx * sy - ry * sx;
  if (!denominator) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / denominator;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / denominator;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}

export function createPlaceInformer({ map, egoId, stepS, signalTiming = false, visibility = null, groundTruth = false, routePoints = false }) {
  const stops = mustStop(map);
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const movements = new Map((map.movements ?? []).map(row => [row.id, row]));
  const rules = map.yield_rules ?? [];
  // node -> the other ends of the road pieces that meet there: two arms is one road going on, three or more a junction.
  const arms = new Map();
  for (const lane of map.lanes) {
    for (const [node, far] of [[lane.source_end_node, lane.source_start_node], [lane.source_start_node, lane.source_end_node]]) {
      if (node === undefined) continue;
      if (!arms.has(node)) arms.set(node, new Set());
      arms.get(node).add(far);
    }
  }
  const controlOf = id => {
    const group = (map.signal_groups ?? []).find(row => row.movement_ids.includes(id));
    if (group) return { control: "signal", signal_group_id: group.id };
    if ((map.all_way_stops ?? []).some(row => row.movement_ids.includes(id))) return { control: "all_way_stop" };
    if ((map.stop_controls ?? []).some(row => row.movement_id === id)) return { control: "stop" };
    if (rules.some(row => row.movement_id === id)) return { control: "yield" };
    const unmarked = (map.unsignalized_junctions ?? []).find(row => row.movements.some(item => item.movement_id === id));
    if (unmarked) return { control: "unsignalized", rule: unmarked.rule };
    return { control: "none" };
  };
  // A join of one road with no rule is not a junction to a driver.
  const isJunction = id => {
    const row = movements.get(id);
    return Boolean(row) && (controlOf(id).control !== "none" || (arms.get(lanes.get(row.incoming_lane_id).source_end_node)?.size ?? 0) > 2);
  };
  const turnOf = id => {
    const row = movements.get(id), from = lanes.get(row.incoming_lane_id).centerline_m, to = lanes.get(row.outgoing_lane_id).centerline_m;
    const angle = wrap(heading(to[0], to[1]) - heading(from.at(-2), from.at(-1)));
    return Math.abs(angle) < TURN_STRAIGHT_RAD ? "straight" : Math.abs(angle) > TURN_BACK_RAD ? "u_turn" : angle > 0 ? "left" : "right";
  };

  // Whether the car gives way at a movement, from the core's own lists (the driven report's permits), and what that rests on.
  // null: the core has no rule there. "unknown": it has the movement but puts nobody before or after it (they take turns).
  function priorityOf(permit) {
    if (!permit) return { priority: null, basis: null };
    const id = permit.movement_id, { control } = controlOf(id);
    const stops = control === "stop" || control === "all_way_stop";
    const priority = stops || permit.yields_to.length ? "yields" : control === "signal" || permit.yielded_to_by.length ? "has" : "unknown";
    if (control === "signal") return { priority, basis: "signal" };
    // The basis is that of the list that decided the answer: whom he gives way to, or who gives way to him.
    const deciding = priority === "yields" ? permit.yields_to : permit.yielded_to_by;
    const posted = rules.some(row => row.source_osm_sign && (priority === "yields" ?
      row.movement_id === id : priority === "has" && row.priority_movement_ids.includes(id) && deciding.includes(row.movement_id)));
    if (stops || posted) return { priority, basis: "sign" };
    const unmarked = (map.unsignalized_junctions ?? []).find(row => row.movements.some(item => item.movement_id === id));
    const rankOf = movement => unmarked?.approaches.find(row => row.lane_ids.includes(movements.get(movement)?.incoming_lane_id))?.road_rank;
    const ranked = deciding.some(other => rankOf(other) !== undefined && rankOf(other) !== rankOf(id));
    return { priority, basis: ranked ? "road_rank" : "core_rule" };
  }

  // The speed limit of a lane and whether it is the map's own. Only an import with a freeway says one per lane; elsewhere it is
  // the importer's rule (site-osm.mjs: the mapped maxspeed, else 40 km/h). "map" only for a mapped value used unchanged; a
  // freeway at exactly 50 km/h may be the importer's value for an unsigned one, so that is "assumed" too.
  function limitOf(lane) {
    if (!lane) return { speed: null, basis: null };
    const mapped = lane.source_speed_mps ?? null;
    const speed = lane.speed_limit_mps ?? (mapped === null ? 11.11 : Math.min(13.89, mapped));
    const unsigned = /^(motorway|trunk)/.test(lane.source_highway ?? "") && Math.abs(speed - 50 / 3.6) < 0.01;
    return { speed, basis: mapped !== null && Math.abs(speed - mapped) < 0.01 && !unsigned ? "map" : "assumed" };
  }

  // The route as pieces in station order: the core's lanes and joins with where each starts and ends.
  function piecesOf(driven) {
    const pieces = [];
    let start = 0;
    driven.lane_ids.forEach((laneId, index) => {
      const step = driven.transitions[index];
      const end = step ? step.entry_m : driven.route_length_m;
      pieces.push({ lane_id: laneId, start, end, points: lanes.get(laneId)?.centerline_m, ...limitOf(lanes.get(laneId)) });
      if (!step) return;
      const movement = movements.get(step.movement_id);
      pieces.push({ movement_id: step.movement_id, from_lane_id: laneId, start: step.entry_m, end: step.exit_m, points: movement?.path_m,
        ...(movement?.speed_limit_mps === undefined ? limitOf(lanes.get(step.next_lane_id)) : { speed: movement.speed_limit_mps, basis: "map" }) });
      start = step.exit_m;
    });
    return pieces;
  }

  function signalRow(row, tick) {
    if (!row) return null;
    const { tick: from, until_tick: until, source, ...seen } = row;
    if (!signalTiming) return seen;
    return { ...seen, ...(until !== undefined && { tick: from, until_tick: until, remaining_s: (until - tick) * stepS, source }) };
  }

  function junctionAt(pieces, front, station, agents, permits) {
    const piece = pieces.find(row => row.movement_id && row.end > station && isJunction(row.movement_id));
    if (!piece) return null;
    const id = piece.movement_id, movement = movements.get(id);
    // A car held where the lane beyond is shorter than itself (a stop sign a few metres short of the junction) waits for that
    // junction too: what it gives way to there and whose traffic comes into it are listed with this one.
    const after = pieces.slice(pieces.indexOf(piece) + 1), next = after.find(row => row.movement_id && isJunction(row.movement_id));
    const near = next && next.start - piece.end < CAR.length ? next.movement_id : null;
    const both = near ? [id, near] : [id];
    const listed = [...new Set(rules.filter(row => both.includes(row.movement_id)).flatMap(row => row.priority_movement_ids))].sort();
    const listing = [...new Set(rules.filter(row => row.priority_movement_ids.includes(id)).map(row => row.movement_id))].sort();
    const { control, rule } = controlOf(id);
    // The map lists who goes first only in its yield rules. Elsewhere there is no list (null), which is not the same as nobody:
    // basis says what decides instead.
    const giveWay = listed.length ? listed : null;
    const basis = listed.length ? "yield_rules" : control === "all_way_stop" ? "arrival_order" : control === "unsignalized" ? rule : control;
    // Whose traffic is listed: the movements to give way to and all that come into this junction from another lane.
    const watched = [...new Set([...listed, ...both.flatMap(mine => [...movements.values()].filter(other =>
      other.source_node_id === movements.get(mine).source_node_id && other.incoming_lane_id !== movements.get(mine).incoming_lane_id)
      .map(other => other.id))])].sort();
    const vehiclesOn = other => {
      const path = movements.get(other);
      if (!path) return [];
      const incoming = lanes.get(path.incoming_lane_id);
      // A driver knows the lane the other came by, not where it goes: it has priority if everything from that lane has.
      const fromThere = groundTruth ? [other] : watched.filter(item => movements.get(item)?.incoming_lane_id === path.incoming_lane_id);
      const before = fromThere.filter(item => listed.includes(item)).length;
      const giveWayTo = !listed.length ? null : before === fromThere.length ? true : before ? null : false;
      return agents.filter(agent => agent.id !== egoId && agent.type !== "pedestrian").flatMap(agent => {
        const on = agent.movement_id === other, waiting = !agent.movement_id && agent.lane_id === path.incoming_lane_id;
        const left = waiting ? Math.max(0, lengthOf(incoming.centerline_m) - agent.s_m - agent.length_m / 2) : 0;
        // A vehicle still on the approach may take another movement: movement_known false.
        return (on || waiting) && left <= AHEAD_M ? [{ id: agent.id, lane_id: path.incoming_lane_id, distance_m: left,
          speed_mps: speedOf(agent), movement_known: on && groundTruth, give_way: giveWayTo }] : [];
      });
    };
    const unmarked = (map.unsignalized_junctions ?? []).find(row => row.movements.some(item => item.movement_id === id));
    return { movement_id: id, node_id: movement.source_node_id, turn: turnOf(id), distance_m: Math.max(0, piece.start - front),
      inside: front > piece.start, control, ...(rule && { rule }),
      // A stop sign, or a junction law that makes this road stop (no sign need stand there).
      must_stop: stops.has(id),
      ...(unmarked && { approaches: structuredClone(unmarked.approaches) }),
      give_way_to: giveWay, given_way_by: listing.length ? listing : null, priority_basis: basis,
      ...priorityOf(permits.find(row => row.movement_id === id)),
      // One row per vehicle: one still on its approach is listed once, whichever of the lane's movements it may take.
      traffic: [...new Map(watched.flatMap(other => vehiclesOn(other).map(row => ({ movement_id: row.movement_known ? other : null, ...row })))
        .sort((a, b) => Number(a.give_way === true) - Number(b.give_way === true)).map(row => [row.id, row])).values()]
        .sort((a, b) => a.distance_m - b.distance_m || (a.id < b.id ? -1 : 1)) };
  }

  function neighbours(lane, ego, agents) {
    if (!lane || lane.source_way_id === undefined) return [];
    const line = lane.centerline_m, at = lengthOf(line) / 2;
    const middle = pointAt(line, at);
    return map.lanes.filter(other => other.id !== lane.id && other.source_way_id === lane.source_way_id &&
      other.source_direction === lane.source_direction && other.source_start_node === lane.source_start_node &&
      other.source_end_node === lane.source_end_node).map(other => {
      const offset = -project(other.centerline_m, middle).left; // of my lane seen from the other: the other is on the far side
      const zone = (map.lane_change_zones ?? []).find(row => row.source_lane_id === lane.id && row.target_lane_id === other.id);
      const near = agents.filter(agent => agent.lane_id === other.id && agent.id !== egoId);
      // ASSUMED: lanes of one road section share their station, so the gap is the difference of s_m less the half lengths.
      const gap = agent => Math.abs(agent.s_m - ego.s_m) - (agent.length_m + ego.length_m) / 2;
      const nearest = list => list.sort((a, b) => gap(a) - gap(b))[0];
      const row = agent => (agent ? { id: agent.id, gap_m: gap(agent), speed_mps: speedOf(agent) } : null);
      return { lane_id: other.id, side: offset > 0 ? "left" : "right", offset_m: Math.abs(offset),
        ...(zone && { zone_id: zone.id, change_from_s_m: [...zone.source_s_m] }),
        leader: row(nearest(near.filter(agent => agent.s_m >= ego.s_m))), follower: row(nearest(near.filter(agent => agent.s_m < ego.s_m))) };
    }).sort((a, b) => a.offset_m - b.offset_m);
  }

  function leader(pieces, ego, front, station, agents) {
    let best = null;
    for (const agent of agents) {
      if (agent.id === egoId || agent.type === "pedestrian") continue;
      const piece = pieces.find(row => (agent.movement_id ? row.movement_id === agent.movement_id : row.lane_id === agent.lane_id));
      if (!piece || !Number.isFinite(agent.s_m)) continue;
      const at = piece.start + agent.s_m;
      const gap = at - agent.length_m / 2 - front;
      if (at > station && (!best || gap < best.gap_m)) best = { id: agent.id, gap_m: gap, speed_mps: speedOf(agent) };
    }
    return best;
  }

  // The route ahead in the car's frame (x forward, y left), every ROUTE_POINT_STEP_M from beside its middle; fewer at the route's end.
  function pointsAhead(pieces, ego, station, routeLength) {
    const cos = Math.cos(ego.yaw_rad), sin = Math.sin(ego.yaw_rad), points = [];
    for (let at = station; at <= Math.min(routeLength, station + AHEAD_M) + 1e-9; at += ROUTE_POINT_STEP_M) {
      const piece = pieces.find(row => row.end >= at - 1e-9 && row.points) ?? pieces.findLast(row => row.points);
      if (!piece) break;
      const [x, y] = pointAt(piece.points, Math.max(0, at - piece.start));
      const dx = x - ego.position_m[0], dy = y - ego.position_m[1];
      points.push([cos * dx + sin * dy, -sin * dx + cos * dy]);
    }
    return points;
  }

  // faced: the signal group whose head the car faces, or undefined for all (ground truth).
  function crossingsAhead(pieces, front, agents, signals, tick, faced) {
    const rows = [];
    for (const walk of map.crosswalks ?? []) {
      let first = null;
      for (const piece of pieces) {
        if (!piece.points || piece.end < front || piece.start > front + AHEAD_M || first !== null) continue;
        let run = 0;
        for (let i = 1; i < piece.points.length && first === null; i++) {
          const length = flat(piece.points[i - 1], piece.points[i]);
          for (let j = 1; j < walk.path_m.length && first === null; j++) {
            const t = crossing(piece.points[i - 1], piece.points[i], walk.path_m[j - 1], walk.path_m[j]);
            if (t !== null) first = piece.start + run + t * length;
          }
          run += length;
        }
      }
      if (first === null || first < front - 2 || first > front + AHEAD_M) continue;
      rows.push({ id: walk.id, distance_m: Math.max(0, first - front),
        ...(walk.signal_group_id !== undefined && { signal_group_id: walk.signal_group_id,
          signal: faced === undefined || walk.signal_group_id === faced ? signalRow(signals[walk.signal_group_id], tick) : null }),
        pedestrians: peopleOn(walk.id, agents) });
    }
    return rows.sort((a, b) => a.distance_m - b.distance_m);
  }

  // The people on one crossing, with the visibility mark the objects carry where that is asked for.
  function peopleOn(crossingId, agents) {
    const people = agents.filter(agent => agent.crosswalk_id === crossingId);
    const ego = visibility && agents.find(agent => agent.id === egoId);
    const marked = people.map(agent => ({ ...agent }));
    if (ego) markVisibility(visibility, ego, agents, marked);
    return marked.map(({ id, position_m, velocity_mps, visible, hidden_by }) => ({ id, position_m: [...position_m],
      velocity_mps: [...velocity_mps], ...(visible !== undefined && { visible }), ...(hidden_by !== undefined && { hidden_by }) }));
  }

  // Takes out of the port's observation what a driver could not know; faced: the signal group of the next light, or null.
  function honest(observation, faced) {
    for (const object of observation.objects) {
      for (const key of UNSEEN_KEYS) delete object[key];
      if (object.lane_id === undefined) delete object.s_m; // a station along a join names no road without the join
    }
    const only = rows => (rows && faced && faced in rows ? { [faced]: rows[faced] } : {});
    observation.signals = only(observation.signals);
    if (observation.signal_faults) { // a list, one row per fault; how long it lasts is not on the head
      observation.signal_faults = observation.signal_faults.filter(row => row.signal_group_id === faced)
        .map(({ tick, until_tick: until, ...row }) => (signalTiming ? { ...row, tick, until_tick: until } : row));
    }
  }

  // observation: the port observation of this frame (changed in place and returned); driven: the core's line for the same tick.
  return function inform(observation, frame, driven, extra) {
    const core = frame.observation;
    const tick = core.tick;
    observation.signals = Object.fromEntries(Object.entries(core.signals ?? {}).map(([id, row]) => [id, signalRow(row, tick)]));
    if (core.range_measurements) {
      observation.range_measurements = structuredClone(core.range_measurements.filter(row => row.mount_agent_id === egoId));
    }
    const ego = core.agents.find(agent => agent.id === egoId);
    if (ego && visibility) Object.assign(observation, { visibility: markVisibility(visibility, ego, core.agents, observation.objects) });
    if (!ego || !driven?.on_road) {
      if (!groundTruth) honest(observation, null);
      observation.route = null;
      return observation;
    }
    const pieces = piecesOf(driven);
    const station = driven.station_m, front = station + driven.length_m / 2;
    const current = Math.max(0, pieces.findIndex(row => row.end >= station));
    const rest = pieces.slice(current);
    const junction = driven.on_route === false ? null : junctionAt(rest, front, station, core.agents, driven.permits ?? []);
    let stopLine = null;
    for (const piece of rest) {
      const line = piece.lane_id && (map.stop_lines ?? []).find(row => row.lane_id === piece.lane_id);
      if (!line) continue;
      const middle = [(line.line_m[0][0] + line.line_m[1][0]) / 2, (line.line_m[0][1] + line.line_m[1][1]) / 2];
      const at = piece.start + project(lanes.get(piece.lane_id).centerline_m, middle).at;
      if (at < front - 0.5) continue;
      stopLine = { stop_line_id: line.id, lane_id: piece.lane_id, distance_m: Math.max(0, at - front) };
      break;
    }
    // The next light of the route, found from its own movement and not from `junction`, which may be a nearer unlit one.
    const lit = rest.find(row => row.movement_id && row.end > station && controlOf(row.movement_id).control === "signal");
    const group = lit ? controlOf(lit.movement_id).signal_group_id : null;
    const lightAt = lit ? Math.max(0, lit.start - front) : null;
    const limits = [];
    let limit = pieces[current].speed;
    for (const piece of rest.slice(1)) {
      if (piece.start - front > AHEAD_M) break;
      if (piece.speed === null || piece.speed === limit) continue;
      limit = piece.speed;
      limits.push({ distance_m: Math.max(0, piece.start - front), speed_limit_mps: limit });
    }
    observation.ego.route_s_m = station;
    observation.ego.remaining_route_m = Math.max(0, driven.route_length_m - station);
    observation.route = {
      ...observation.route,
      route_lane_ids: rest.filter(row => row.lane_id).map(row => row.lane_id),
      destination_lane_id: driven.lane_ids.at(-1),
      route_s_m: station, remaining_route_m: observation.ego.remaining_route_m,
      next_movement_id: junction?.movement_id ?? null, distance_to_movement_m: junction?.distance_m ?? null,
      next_signal_group_id: group,
      stop_line: stopLine,
      signal: group ? { movement_id: lit.movement_id, distance_m: lightAt, ...signalRow(core.signals?.[group], tick) } : null,
      // No data says which signals show a countdown to drivers, so none is given (assumed).
      countdown_shown_s: null,
      junction,
      speed_limit_mps: pieces[current].speed, speed_limit_basis: pieces[current].basis,
      speed_limits_ahead: limits,
      lanes_beside: neighbours(lanes.get(ego.lane_id), ego, core.agents),
      leader: leader(rest, ego, front, station, core.agents),
      around_m: AHEAD_M,
      // Without pedestrians the importer does not load the crossings, so null: not "there are none".
      crosswalks: map.crosswalks ? crossingsAhead(rest, front, core.agents, core.signals ?? {}, tick, groundTruth ? undefined : group) : null,
      wait_reason: ego.wait_reason ?? null,
      ...(routePoints && { points_ahead_m: pointsAhead(rest, ego, station, driven.route_length_m) }),
      ...extra,
    };
    if (!groundTruth) honest(observation, group);
    return observation;
  };
}

// The core's own words for a full stop before a line (native/core/world/world.cpp advance_driven_agent, assumed there).
const STOP_REACH_M = 3, STANDING_MPS = 0.1;
const CORE_VIOLATIONS = { vehicle_signal_violation: "red_light", stop_sign_violation: "stop_sign", right_of_way_violation: "right_of_way" };

// The movements a car must stop before, as the core has them: stop signs, and at a junction of a rule that makes the lower road
// stop (tw_article_102, stop_by_class) the lower road's movements that meet a higher one's (native/core/world/scenario.cpp).
function mustStop(map) {
  const stops = new Map((map.stop_controls ?? []).map(row => [row.movement_id, row.min_stop_s ?? 0]));
  const movements = new Map((map.movements ?? []).map(row => [row.id, row]));
  const meet = (a, b) => a.outgoing_lane_id === b.outgoing_lane_id || a.conflict_movement_ids?.includes(b.id) ||
    b.conflict_movement_ids?.includes(a.id);
  for (const junction of map.unsignalized_junctions ?? []) {
    const taiwan = junction.rule === "tw_article_102";
    if (!taiwan && junction.rule !== "stop_by_class") continue;
    const rankOf = lane => {
      const at = junction.approaches.findIndex(row => row.lane_ids.includes(lane)), row = junction.approaches[at];
      if (!row) return null;
      const rank = row.road_rank !== undefined ? (taiwan ? row.road_rank * 100 + row.lane_ids.length : row.road_rank) :
        row.road_priority === undefined ? row.lane_ids.length : Number(row.road_priority === "major");
      return { at, rank };
    };
    const members = junction.movements.map(row => movements.get(row.movement_id)).filter(Boolean);
    for (const a of members) {
      const mine = rankOf(a.incoming_lane_id);
      if (members.some(b => {
        const other = rankOf(b.incoming_lane_id);
        return mine && other && other.at !== mine.at && mine.rank < other.rank && meet(a, b);
      })) stops.set(a.id, stops.get(a.id) ?? 0);
    }
  }
  return stops;
}

// What the driven car did wrong in one step, for every way of driving it. The core judges lights, stop signs and giving way only
// for a car on its own pedals. For one that follows its route they are judged here: the light from the core's pass event and what
// the car saw, a stop from where its front was before and after the step, both by the core's own rule for the pedals. Giving way
// is not judged (the core's gate is not handed out).
export function createIncidentJudge({ map, egoId, stepS, pedals = false }) {
  const stopped = new Map(); // movement id -> ticks stood before its line
  const stops = mustStop(map);
  const hasStopped = id => stopped.has(id) && stopped.get(id) * stepS + 1e-9 >= (stops.get(id) ?? 0);
  const onRed = (id, tick) => (map.right_turn_on_red ?? []).some(row => row.movement_id === id && !row.regional_prohibition &&
    (map.signal_groups ?? []).some(group => group.red_display === "circular" && group.movement_ids.includes(id)) &&
    !(row.prohibited_intervals ?? []).some(span => span.tick <= tick && tick < span.until_tick));
  let touching = new Set(), off = false;

  // before: the frame the step started from, drivenBefore its driven report; offRoadM: metres beyond the road, pedals only.
  return function judge({ events, before, frame, drivenBefore, driven, offRoadM = 0 }) {
    const found = [];
    const contacts = new Set();
    for (const event of events) {
      if (event.type === "contact" && (event.agent_ids ?? []).includes(egoId)) {
        const others = event.agent_ids.filter(id => id !== egoId), key = others.join(",");
        contacts.add(key);
        // The core says contact on every step the bodies touch: one collision, at its first step.
        if (!touching.has(key)) {
          found.push({ type: "collision", other_ids: others, ...(event.kind && { kind: event.kind }),
            ...(event.severity && { severity: event.severity }), relative_speed_mps: event.relative_speed_mps ?? null });
        }
      } else if (event.agent_id === egoId && CORE_VIOLATIONS[event.type]) {
        found.push({ type: CORE_VIOLATIONS[event.type], movement_id: event.movement_id ?? null, speed_mps: event.speed_mps ?? null,
          ...(event.reason && { reason: event.reason }) });
      }
    }
    touching = contacts;
    if (offRoadM > 0 && !off) found.push({ type: "off_road", beyond_edge_m: offRoadM });
    off = offRoadM > 0;
    if (pedals) return found;

    const ego = frame.observation.agents.find(row => row.id === egoId);
    const speed = ego ? speedOf(ego) : null;
    const tell = (type, id) => {
      if (!found.some(row => row.type === type && row.movement_id === id)) found.push({ type, movement_id: id, speed_mps: speed });
    };
    if (drivenBefore?.on_road) {
      const half = drivenBefore.length_m / 2, front = drivenBefore.station_m + half;
      const ahead = drivenBefore.transitions.filter(row => row.entry_m - front >= -1e-6);
      if (ego && speed <= STANDING_MPS && ahead.length && ahead[0].entry_m - front <= STOP_REACH_M) {
        stopped.set(ahead[0].movement_id, (stopped.get(ahead[0].movement_id) ?? 0) + 1);
      }
      for (const row of ahead) {
        if (driven?.on_road && driven.station_m + half > row.entry_m + 1e-6 && stops.has(row.movement_id) &&
          !hasStopped(row.movement_id)) tell("stop_sign", row.movement_id);
      }
    }
    for (const event of events) {
      if (event.agent_id !== egoId || event.type !== "signal_pass") continue;
      const id = event.movement_id;
      const state = before.observation.signals?.[event.signal_group_id]?.state?.replace("red_yellow", "red");
      if (state === "red" && !(onRed(id, before.observation.tick) && hasStopped(id))) tell("red_light", id);
      else if (state === "flashing_red" && !hasStopped(id)) tell("stop_sign", id);
    }
    return found;
  };
}

// Which of the incident types a step could have reported: off its route (pedals) the core watches no line.
export const judgedTypes = ({ pedals, onRoute }) => ["collision", "off_road",
  ...(onRoute ? ["red_light", "stop_sign", ...(pedals ? ["right_of_way"] : [])] : [])];

function pointAt(points, at) {
  let run = 0;
  for (let i = 1; i < points.length; i++) {
    const length = flat(points[i - 1], points[i]);
    if (run + length >= at && length) {
      const t = (at - run) / length;
      return [points[i - 1][0] + t * (points[i][0] - points[i - 1][0]), points[i - 1][1] + t * (points[i][1] - points[i - 1][1])];
    }
    run += length;
  }
  return points.at(-1);
}
