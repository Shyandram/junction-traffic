// G27 phase 1b, Task 7C (Rulings 1b-Y, 1b-AB, 1b-AC, 1b-AD, 1b-AE): two corridor vehicles whose bodies touch become a road incident.
//
// A predicted overrun (R22) is only an event. A contact is the swept body of the follower reaching the rear of the leader's body at the end of
// the tick, measured in the follower's own route coordinate (the leader's rear point mapped onto the lane it lies on): the same geometry in the
// JavaScript and the C++ batch, because both end the tick with the same poses. On contact the follower stops at the leader's rear with no
// overlap, and one road incident (kind obstruction, effect closed) closes each lane range the two bodies occupy at that moment.
//
// The incident id is deterministic: the unordered pair of stable vehicle ids, the tick of the first contact and the world namespace. No random
// number is drawn. Several contacts in one tick are resolved in the stable key order (the unordered pair), so the input order of the agents
// never changes the result.
import { poseAt, routePartAt } from "./route-geometry.mjs";

/** The unordered pair key of two vehicle ids. */
export const contactPairKey = (first, second) => first < second ? `${first}|${second}` : `${second}|${first}`;

/** The deterministic incident id of the first contact of a pair: namespace, unordered pair, tick. */
export const contactIncidentId = (namespace, first, second, tick) => `contact:${namespace}:${contactPairKey(first, second)}@${tick}`;

/** Where the rear of `leader`'s body lies in `follower`'s route coordinate, or null when the leader's rear is on a lane the follower does not drive. */
export function leaderRearInRoute(follower, leader) {
  const rear = leader.position - leader.profile.length / 2;
  if (!(rear >= 0)) return null;
  const part = routePartAt(leader.route, Math.min(rear, leader.route.length - 1e-9));
  // I-6: a movement box (no lane id) is matched by its movement id; which lane ranges close for a contact inside a box is an open rule question (R-2)
  const { lane_id: lane, movement_id: movement } = part.segment.location;
  if (lane === undefined && movement === undefined) return null;
  const mine = follower.route.parts.find(row => lane !== undefined ? row.segment.location.lane_id === lane : row.segment.location.movement_id === movement);
  return mine ? mine.offset + (rear - part.offset) : null;
}

/**
 * The contacts of a tick. `candidates` is a Map(follower id -> leader id) of the pairs the world saw bind (a physical overrun whose operand is a corridor
 * vehicle's body). A contact is the follower's front passing the leader's rear by more than the tolerance. Returns the contacts in the stable key order
 * and the follower poses after the resolution (the follower stops at the leader's rear, speed 0). A chain (the leader itself pushed back by its own
 * leader) settles in the same pass: contacts are resolved front to back in repeated passes.
 */
export function resolveContacts(agents, candidates, tolerance) {
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const keyed = [...candidates].filter(([follower, leader]) => byId.has(follower) && byId.has(leader))
    .map(([follower, leader]) => ({ follower, leader, key: contactPairKey(follower, leader) })).sort((a, b) => a.key < b.key ? -1 : Number(a.key > b.key));
  const contacts = new Map();
  for (let pass = 0; pass <= keyed.length; pass++) {
    let changed = false;
    for (const { follower: followerId, leader: leaderId, key } of keyed) {
      const follower = byId.get(followerId), leader = byId.get(leaderId);
      const rear = leaderRearInRoute(follower, leader);
      if (rear === null) continue;
      const half = follower.profile.length / 2;
      if (!(follower.position + half > rear + tolerance)) continue;
      const stopped = { ...follower, position: rear - half, speed: 0 };
      byId.set(followerId, stopped);
      contacts.set(key, { follower: followerId, leader: leaderId, key });
      changed = true;
    }
    if (!changed) break;
  }
  return { contacts: [...contacts.values()].sort((a, b) => a.key < b.key ? -1 : Number(a.key > b.key)), agents: agents.map(agent => byId.get(agent.id)) };
}

/**
 * The incident of one contact, from the poses after the resolution: one positive-length range per lane the two bodies occupy (their union on that
 * lane, Ruling 1b-AC), the lanes in id order, and the exact contact point (the follower's front centre).
 */
export function contactIncident(follower, leader, namespace, tick) {
  const ranges = new Map();
  for (const agent of [follower, leader]) {
    const half = agent.profile.length / 2;
    const rear = Math.max(0, agent.position - half), front = Math.min(agent.route.length, agent.position + half);
    for (const part of agent.route.parts) {
      const lane = part.segment.location.lane_id;
      if (lane === undefined || part.offset >= front || part.end <= rear) continue;
      const from = Math.max(0, rear - part.offset), to = Math.min(part.segment.length, front - part.offset);
      if (!(to > from)) continue;
      const now = ranges.get(lane);
      ranges.set(lane, now ? { lane_id: lane, from_s_m: Math.min(now.from_s_m, from), to_s_m: Math.max(now.to_s_m, to) } : { lane_id: lane, from_s_m: from, to_s_m: to });
    }
  }
  const lane_ranges = [...ranges.values()].sort((a, b) => a.lane_id < b.lane_id ? -1 : Number(a.lane_id > b.lane_id));
  // a contact whose bodies occupy no lane (both inside movement boxes) has no lane range to close: the event is made and the incident is a todo (R-2)
  const contactFront = Math.min(follower.route.length, follower.position + follower.profile.length / 2);
  const point = poseAt(follower.route, contactFront, 0);
  const vehicle_ids = [follower.id, leader.id].sort();
  const id = contactIncidentId(namespace, follower.id, leader.id, tick);
  return { row: !lane_ranges.length ? null : { id, kind: "obstruction", lane_ids: lane_ranges.map(range => range.lane_id), lane_ranges, effect: "closed" },
    record: { incident_id: id, vehicle_ids, tick, contact_point_m: [...point.position_m], lane_ranges: structuredClone(lane_ranges) } };
}

/**
 * Ruling 1b-AK: the incident of a car-pedestrian contact. The ranges are the car's body on each lane it occupies at the stop plus the lanes the person's body occupies (`personRanges`,
 * [{ lane_id, from_s_m, to_s_m }]), one positive-length range per lane (1b-AC). The record keeps the incident id, the car id and the person id (1b-AE adapter).
 */
export function pedestrianContactIncident(car, personId, personRanges, namespace, tick, contactPoint) {
  const ranges = new Map();
  const add = (lane, from, to) => {
    if (!(to > from) || lane === undefined) return;
    const now = ranges.get(lane);
    ranges.set(lane, now ? { lane_id: lane, from_s_m: Math.min(now.from_s_m, from), to_s_m: Math.max(now.to_s_m, to) } : { lane_id: lane, from_s_m: from, to_s_m: to });
  };
  const half = car.profile.length / 2;
  const rear = Math.max(0, car.position - half), front = Math.min(car.route.length, car.position + half);
  for (const part of car.route.parts) {
    const lane = part.segment.location.lane_id;
    if (lane === undefined || part.offset >= front || part.end <= rear) continue;
    add(lane, Math.max(0, rear - part.offset), Math.min(part.segment.length, front - part.offset));
  }
  for (const { lane_id, from_s_m, to_s_m } of personRanges) add(lane_id, from_s_m, to_s_m);
  const lane_ranges = [...ranges.values()].sort((a, b) => a.lane_id < b.lane_id ? -1 : Number(a.lane_id > b.lane_id));
  // M-5: the exact contact point when the world measured it (the point of the car's body nearest to the walker at contact), else the car's front centre
  const point = contactPoint ? { position_m: contactPoint } : poseAt(car.route, Math.min(car.route.length, car.position + half), 0);
  const id = contactIncidentId(namespace, car.id, personId, tick);
  return { row: !lane_ranges.length ? null : { id, kind: "obstruction", lane_ids: lane_ranges.map(range => range.lane_id), lane_ranges, effect: "closed" },
    record: { incident_id: id, vehicle_ids: [car.id, personId].sort(), tick, contact_point_m: [...point.position_m], lane_ranges: structuredClone(lane_ranges) } };
}
