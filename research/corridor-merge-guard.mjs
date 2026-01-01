import { nativeCore } from "../physics/native-core.js";
import { canStopBefore, stationarySafeSpeed } from "./corridor-longitudinal.mjs";
import { isRecord, requireValid } from "./road-map.mjs";

export const MERGE_OUTLET_CLEARANCE_M = 4;
const ZIPPER_LOOKAHEAD_S = 4;
const WAITING_RIVAL_DISTANCE_M = 3;
const WAITING_RIVAL_SPEED_MPS = 2;
const TURN_HISTORY_DISTANCE_M = 80;
const ZIPPER_ETA_TIE_S = 1e-6; // numerical tie tolerance, not a behavioural parameter; mirrored in native/core/traffic_control.cpp
// Assumes two-approach zones: "within the tolerance" is not transitive, so three or more near-tied approaches can sort inconsistently.
const nativePlanZipper = nativeCore?.planZipperMerges;
const ZIPPER_OBSERVATION_STRIDE = 7, ZIPPER_FORECAST_STRIDE = 3;
const CLEARED_REAR = 0, CLEARING_OWNER = 1, READY_CLAIM = 2;

function createNativeZipperForecast(predictiveTargets, lanes) {
  if (!nativeCore || !predictiveTargets.size) return null;
  if (typeof nativePlanZipper !== "function") throw new Error("JUNCTION_NATIVE_CORE must export planZipperMerges");
  const targets = [...predictiveTargets.keys()];
  const groupIndex = new Map(targets.map((target, index) => [target, index]));
  const approachIndex = new Map([...lanes.keys()].map((lane, index) => [lane, index]));
  const modes = Float64Array.from(predictiveTargets.values(), Number);
  const output = new Float64Array(targets.length * ZIPPER_FORECAST_STRIDE);
  let rows = new Float64Array(0), identities = new Float64Array(0);
  let count = 0, units = 0;
  const claimsByRow = [];
  const grow = (buffer, length) => {
    if (buffer.length >= length) return buffer;
    const next = new Float64Array(Math.max(length, buffer.length * 2));
    next.set(buffer);
    return next;
  };
  return {
    reset() {
      count = units = claimsByRow.length = 0;
    },
    record(target, kind, approach, measure, claim) {
      const offset = count * ZIPPER_OBSERVATION_STRIDE;
      rows = grow(rows, offset + ZIPPER_OBSERVATION_STRIDE);
      const size = claim?.id.length ?? 0;
      rows.set([groupIndex.get(target), kind, approach === undefined ? 0 : approachIndex.get(approach), measure,
        claim?.requested ?? 0, units, size], offset);
      if (claim) {
        claimsByRow[count] = claim;
        identities = grow(identities, units + size);
        for (let index = 0; index < size; index++) identities[units++] = claim.id.charCodeAt(index);
      }
      count++;
    },
    finish(entries, clearances) {
      if (!count) return;
      nativePlanZipper(rows.subarray(0, count * ZIPPER_OBSERVATION_STRIDE), modes, identities.subarray(0, units), output);
      // Retain first-seen group order while looking up the selected claim and clearance.
      for (let index = 0; index < count; index++) {
        const offset = index * ZIPPER_OBSERVATION_STRIDE;
        const group = rows[offset], kind = rows[offset + 1];
        const target = targets[group], result = group * ZIPPER_FORECAST_STRIDE;
        if (kind === READY_CLAIM && !entries.has(target)) entries.set(target, claimsByRow[output[result]]);
        if (kind === CLEARING_OWNER) clearances.set(target, output[result + 1]);
      }
    },
  };
}

export function compileMergeGuard(map, buildRoute, tolerance) {
  if (map.merge_zones === undefined) return null;
  requireValid(Array.isArray(map.merge_zones), "Expected merge zones array");
  if (!map.merge_zones.length) return null;

  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const byLane = new Map();
  const targets = new Set();
  const predictiveTargets = new Map();
  const steadyPacingTargets = new Set();
  const stopSafeTargets = new Set();
  const followingBrakeTargets = new Map();
  const fairFollowingTargets = new Map();
  const receivingSpaceTargets = new Set();
  const cache = new WeakMap();
  const cachesByType = new Map();
  let hasApproachFollowing = false;
  let hasCommittedHandoff = false;
  let hasTypedHolds = false;
  function addRegion(lane, region) {
    if (!byLane.has(lane)) byLane.set(lane, []);
    byLane.get(lane).push(region);
  }

  for (const row of map.merge_zones) {
    requireValid(isRecord(row), "Invalid merge zone");
    const { target_lane_id: target, approach_lane_ids: approaches, hold_distance_m: hold, approach_hold_by_type_m: typedHolds,
      outlet_clearance_m: clearance = MERGE_OUTLET_CLEARANCE_M, mode = "exclusive", zipper_turn_policy: zipperTurnPolicy,
      zipper_pacing: zipperPacing, zipper_approach_policy: zipperApproachPolicy, approach_following_brake_envelope: followingBrake,
      approach_following_batch_size: followingBatch = 1 } = row;
    requireValid(lanes.has(target), `Unknown merge zone target lane: ${target}`);
    requireValid(!targets.has(target), `Merge zone duplicate target lane: ${target}`);
    targets.add(target);
    requireValid(mode === "exclusive" || mode === "approach_following" || mode === "predictive_zipper",
      `Invalid merge zone mode for ${target}`);
    const following = mode === "approach_following";
    const predictive = mode === "predictive_zipper";
    requireValid(followingBrake === undefined || following &&
      ["stop_safe", "same_approach", "continue_if_committed", "alternate_when_waiting"].includes(followingBrake),
      `Invalid following merge brake envelope for ${target}`);
    requireValid(row.approach_following_batch_size === undefined || followingBrake === "alternate_when_waiting" &&
      Number.isSafeInteger(followingBatch) && followingBatch >= 1, `Invalid following merge batch size for ${target}`);
    if (followingBrake) {
      followingBrakeTargets.set(target, followingBrake);
      stopSafeTargets.add(target);
      if (followingBrake === "alternate_when_waiting") fairFollowingTargets.set(target, followingBatch);
      hasCommittedHandoff ||= followingBrake === "continue_if_committed" || followingBrake === "alternate_when_waiting";
    }
    requireValid(zipperTurnPolicy === undefined || predictive && zipperTurnPolicy === "prefer_ready_rival",
      `Invalid zipper turn policy for ${target}`);
    requireValid(zipperPacing === undefined || predictive && zipperPacing === "steady_approach",
      `Invalid zipper pacing for ${target}`);
    if (zipperPacing === "steady_approach") steadyPacingTargets.add(target);
    requireValid(zipperApproachPolicy === undefined || predictive &&
      (zipperApproachPolicy === "stop_safe" || zipperApproachPolicy === "receiving_space"),
    `Invalid zipper approach policy for ${target}`);
    if (zipperApproachPolicy !== undefined) stopSafeTargets.add(target);
    if (zipperApproachPolicy === "receiving_space") receivingSpaceTargets.add(target);
    hasApproachFollowing ||= following;
    if (predictive) predictiveTargets.set(target, zipperTurnPolicy === "prefer_ready_rival");
    requireValid(Array.isArray(approaches) && approaches.length >= 2 && new Set(approaches).size === approaches.length,
      `Expected distinct merge zone approach lanes for ${target}`);
    requireValid(Number.isFinite(hold) && hold > 0, `Invalid merge zone hold distance for ${target}`);
    requireValid(typedHolds === undefined || isRecord(typedHolds) && Object.entries(typedHolds).every(([lane, holds]) =>
      approaches.includes(lane) && lanes.has(lane) && isRecord(holds) && Object.entries(holds).every(([type, distance]) =>
        lanes.get(lane).allowed_types.includes(type) && Number.isFinite(distance) && distance > 0 && distance <= hold)),
    `Invalid merge zone approach hold by vehicle type for ${target}`);
    hasTypedHolds ||= typedHolds !== undefined;
    requireValid(Number.isFinite(clearance) && clearance > 0 && buildRoute([target]).length >= clearance,
      `Insufficient or invalid merge zone clearance on ${target}`);
    addRegion(target, { target, following, predictive, approaches, clearance });

    for (const approach of approaches) {
      requireValid(lanes.has(approach) && approach !== target, `Invalid merge zone approach lane: ${approach}`);
      requireValid(lanes.get(approach).successors.includes(target), `Missing directed merge seam: ${approach} -> ${target}`);
      const [transition] = buildRoute([approach, target]).transitions;
      requireValid(transition.entry === transition.exit, `Expected zero-length merge seam: ${approach} -> ${target}`);
      requireValid(transition.entry >= hold, `Merge zone hold distance exceeds approach ${approach}`);
      addRegion(approach, { target, approach, hold, holdByType: typedHolds?.[approach], following, predictive, clearance });
    }
  }

  function regionsFor(route, type) {
    if (hasTypedHolds && !cachesByType.has(type)) cachesByType.set(type, new WeakMap());
    const routeCache = hasTypedHolds ? cachesByType.get(type) : cache;
    if (!routeCache.has(route)) {
      const nextLanes = new Map(route.transitions.map(({ nextLane }, index) => [route.laneIds[index], nextLane]));
      const previousLanes = hasApproachFollowing || predictiveTargets.size ? new Map([...nextLanes].map(([from, to]) => [to, from])) : null;
      const regions = [];
      for (const { segment, offset, end } of route.parts) {
        const lane = segment.location.lane_id;
        for (const { target, approach, hold, holdByType, following, predictive, approaches, clearance } of byLane.get(lane) ?? []) {
          if (approach) {
            const directed = nextLanes.get(lane) === target ? approach : undefined;
            const source = following ? directed : undefined;
            // A matching directed route keeps its approach ownership across the zero-length seam.
            const distance = holdByType && Object.hasOwn(holdByType, type) ? holdByType[type] : hold;
            regions.push({ target, start: end - distance, end: source ? end + clearance : end,
              approach: directed, following, predictive, source, clearance });
          } else if (!following || !approaches.includes(previousLanes.get(lane))) {
            const previous = predictive ? previousLanes.get(lane) : undefined;
            regions.push({ target, start: offset, end: offset + clearance, following, predictive,
              incoming: approaches.includes(previous) ? previous : undefined, laneEnd: end });
          }
        }
      }
      regions.sort((first, second) => first.start - second.start);
      routeCache.set(route, regions);
    }
    return routeCache.get(route);
  }

  function overlaps({ start, end }, rear, front) {
    return front > start + tolerance && rear < end - tolerance;
  }

  function sharesApproach(region, owner) {
    return region.source !== undefined && region.source === owner.source;
  }

  // Ruling 1b-AF/1b-AG ("off"): `ranks` is the step-start ranking of the vehicles that can reach each region this tick (planRanks). An owner that took the region
  // this step (it has a finite `rank`) is ignored by a vehicle that ranks better: the better-ranked vehicle is not held by an owner that outranks it only
  // by processing order. Without a ranking (legacy, or no overrun owner) this is the original test.
  let ranks = null;
  // Ruling 1b-AF/1b-AG, order independence ("off"): the winner of the step-start ranking of each region (target -> owner-shaped record, rank 0). Before the winner has
  // entered (occupancy is registered only on actual entry) a lower-ranked vehicle is held by it exactly as it is by the in-step owner, whatever the processing order.
  let startWinners = null;
  const rankOf = (target, agent) => ranks?.get(target)?.get(agent.id) ?? Infinity;
  // C-AP3 (application of C-AP2, option a), "off" only: target -> contender row { agent, region, front, distance, braking } of the lone contender that can no longer
  // stop before its own entry line, at a region with no owner at the step start (planUnstoppable). planEntries and planZipper nominate it when it meets their existing
  // entry eligibility, so yieldCaps, planRanks, entryGap and C++ (the EntryDenied and MergeRank rows) read one decision. null in legacy: planUnstoppable is never called,
  // and a Map (possibly empty) in every "off" step, which also gates the C-AG3 tie-break.
  let lone = null;
  // C-AF2 (application of 1b-AF), "off" only: the region owners at the step start (planRanks), immutable for the step. A line that holds a vehicle against this snapshot
  // keeps holding it whatever is processed first, so an in-step handover to an overrunner cannot lift it; the reservation is then assigned by the existing order (reserve).
  let startOwners = null;
  // C-AQ2 (a 1b-AQ analogue), "off" only: target -> { id, source, past } for the step-start seam priority of an approach-following region (the owner, or the C-AQ3 body),
  // `past` how far its rear is past its own seam into the target (negative before the seam), from the step-start snapshot (planRanks)
  let seamPriority = null;
  // C-AQ4 ("off", approach_following) and C-AQ5 (exclusive, predictive_zipper): taker id -> { target, line, priority, following } for an overrunning owner that yields to another
  // body (the C-AQ3 trigger): `line` is the front position where its whole body stays clear of the priority body's remaining swept path through the merge, or undefined when no such
  // point is reachable this tick; `priority` the id of that body
  let clearLines = null;
  // whether planYields has already run for this step (the world calls it before the zipper planner; planRanks runs it otherwise)
  let yieldsPlanned = false;
  // the owner a vehicle is held by: the in-step owner, else the step-start winner for a vehicle that ranks behind it (a finite rank above 0). Either way the hold is the
  // owner's (merge_queue, the name an owner already gave it), so a vehicle that is also denied entry by the planner is named the same whether the winner was processed first or not.
  const heldBy = (owners, target, agent) => owners.get(target) ??
    (rankOf(target, agent) > 0 && rankOf(target, agent) < Infinity ? startWinners?.get(target) : undefined);
  // C-AF2/C-AF3: whether the step-start owner of the region holds `agent` (the same test as the in-step owner, against the snapshot); a region with no step-start owner
  // holds by the step-start winner for a vehicle that ranks behind it (a finite rank above 0), as heldBy does. In "off" this is the only hold of a driving vehicle at its
  // entry line: an in-step owner (a reservation taken this tick) is never read, so the hold does not depend on the processing order; `reserve` assigns the reservation.
  // C-AQ5 (exclusive, predictive_zipper): the step-start owner's hold on the priority body is lifted while that owner, an overrunning taker, has a reachable clearance point; the
  // taker yields at that point instead, so the two never wait for each other. Closures, entry denials, gates and the space downstream are separate holds and still apply.
  const lifted = (region, agent) => {
    const owner = startOwners?.get(region.target), clear = owner && clearLines?.get(owner.id);
    return clear?.target === region.target && !clear.following && clear.line !== undefined && !clear.fallback && clear.priority === agent.id;
  };
  const startHeld = (region, agent) => ranks !== null && !lifted(region, agent) && conflicts(region, startOwners?.get(region.target) ??
    (rankOf(region.target, agent) > 0 && rankOf(region.target, agent) < Infinity ? startWinners?.get(region.target) : undefined), agent);
  // C-AQ2: the seam a vehicle of another approach yields at. It applies to a non-owner that has crossed its own entry line of an approach-following region (an overrunner, or
  // one that lost the reservation) and whose front has not crossed its own seam (the region end less the outlet clearance), while the step-start owner of the region, from
  // another approach, has not put its rear past its seam by the yielding vehicle's standstill gap (profile.gap). The owner itself gets no new line. Returns the seam position
  // on the vehicle's route, or undefined. C-AQ3: the seam priority is the step-start owner unless that owner took the region by overrunning, has not crossed its own seam and
  // another approach's body occupies the region (planRanks); then that body has the priority and the owner, a different body, yields at its own seam like any other.
  function seamLine(region, agent, front) {
    if (seamPriority === null) return undefined;
    // C-AQ6: the fallback stop target (the contact boundary) binds in any region of the target the taker's front is still inside, past its seam too
    const fallback = clearLines.get(agent.id);
    if (fallback?.fallback && fallback.target === region.target && front >= region.start - tolerance && front < region.end - tolerance) return fallback.line;
    if (!region.approach) return undefined;
    if (!region.following) { // C-AQ5: an exclusive or predictive_zipper approach region ends at the seam; only a yielding taker gets a line (its clearance point)
      const clear = clearLines.get(agent.id);
      return clear?.target === region.target && front > region.start + tolerance && front < region.end - tolerance ? clear.line : undefined; // C++ skips a region the front has reached
    }
    if (region.source === undefined) return undefined;
    const seam = region.end - region.clearance;
    if (front <= region.start + tolerance || front > seam + tolerance) return undefined;
    const priority = seamPriority.get(region.target);
    if (!priority || priority.id === agent.id || priority.source === region.source || priority.past >= agent.profile.gap - tolerance) return undefined;
    const clear = clearLines?.get(agent.id);
    if (clear?.target === region.target) return clear.line; // C-AQ4: the clearance point, not the seam (none when it cannot be reached)
    return seam;
  }
  /**
   * C-AQ4 (a conflict-point clearance, as the C-AL1 walker boundary): the front position on the taker's route, at most its seam, at which its whole body stays clear of the
   * priority body's remaining swept path through the merge: the priority's poses from its step-start position until its rear is past its own seam by the taker's standstill gap
   * (the C-AQ2 release), sampled every half body and on each side of every route part boundary (a polyline corner turns the body). The taker's poses are sampled forward from its
   * step-start position every half body and the first touching one is bisected. Undefined when its body already touches that path or the point cannot be reached with this tick's
   * capability braking (canStopBefore, tau = 0): it then gets no new line.
   * C-AQ6b: `bodies` is every other-approach body of the region that is not yet cleared ({ agent, seam }: the priority and, e.g., a platoon follower behind it); the taker
   * stays clear of all their swept paths, so the most restrictive point binds. The extra bodies constrain only the taker; the priority stays the single body planYields names.
   */
  function clearancePoint(taker, seam, bodies, dt, braking, overlapAt) {
    const paths = bodies.map(({ agent: other, seam: otherSeam, from = other.position }) => {
      const otherHalf = other.profile.length / 2;
      const until = Math.min(other.route.length, otherSeam + taker.profile.gap + otherHalf), start = Math.min(other.position, from);
      const poses = [];
      for (let position = start; position < until; position += otherHalf) poses.push(position);
      poses.push(until);
      for (const { offset } of other.route.parts) if (offset > start && offset < until) poses.push(offset - tolerance, offset + tolerance);
      return { other, poses };
    });
    const line = firstTouch(taker, taker.position, seam - taker.profile.length / 2,
      position => paths.some(({ other, poses }) => poses.some(pose => overlapAt(taker, position, other, pose))))?.line;
    return line !== undefined && canStopBefore(line - (taker.position + taker.profile.length / 2), taker.speed, braking, dt, 0, tolerance) ? line : undefined;
  }
  /**
   * C-AQ6 (the fallback when the clearance point cannot be reached), C-AQ6b (time-consistent): the same-pair actual contact boundary, from the step-start snapshot, swept over
   * the taker's braking window. The taker brakes at capability from its step-start state (the solver's discrete form: speed max(0, v - b dt), then position + speed dt) until
   * it stops, step k = 0 .. K; each body of `bodies` keeps its step-start speed along its route (at step k its step-start position plus speed k dt). At step k the taker is
   * at or past its braking position: the boundary is the smallest front position, over the steps, at which the taker's body (searched forward from its braking position up
   * to the body's length past its seam) first touches a body at its step-k pose. A body at rest is its step-start pose throughout (the C-AQ6 boundary). Returns { line } when
   * the taker can stop before it this tick (canStopBefore, capability braking, tau = 0), { brake: true } when it cannot or when its braking position already touches
   * (contact cannot be ruled out), and null when its path meets none of the bodies within the window.
   */
  function contactBoundary(taker, seam, bodies, dt, braking, overlapAt) {
    if (!(braking > 0)) return { brake: true }; // C-AQ6c: no braking capability, the taker cannot stop before anything (and the braking loop below would not end)
    const half = taker.profile.length / 2;
    let position = taker.position, speed = taker.speed, line = Infinity;
    const last = new Map(); // body id -> { pose, touch } of the previous step: an unchanged pose with the braking position still clear of it gives the same first touch
    for (let step = 0; ; step++) {
      if (step > 0) {
        speed = Math.max(0, speed - braking * dt);
        position += speed * dt;
      }
      for (const { agent: other } of bodies) {
        const limit = Math.min(taker.route.length - half, seam + other.profile.length + half);
        if (position >= limit) continue;
        const pose = Math.min(other.route.length, other.position + other.speed * step * dt), previous = last.get(other.id);
        const touch = previous?.pose === pose && position <= previous.touch.line - half ? previous.touch :
          firstTouch(taker, position, limit, at => overlapAt(taker, at, other, pose));
        if (touch === null) return { brake: true };
        last.set(other.id, { pose, touch });
        if (touch.hit) line = Math.min(line, touch.line);
      }
      if (speed <= 0) break;
    }
    if (line === Infinity) return null;
    return canStopBefore(line - (taker.position + half), taker.speed, braking, dt, 0, tolerance) ? { line } : { brake: true };
  }
  /**
   * C-AQ6c (amends the C-AQ6 "neither reachable: brake"): when the taker can stop neither at its clearance point nor before the contact boundary, two taker profiles are swept in
   * lockstep from the step-start snapshot: `proceed` false, braking at capability (the solver's discrete form: speed max(0, v - b dt), then position + speed dt); `proceed` true,
   * driving on under its own limits (speed min(max(v, cruise), v + a dt) with its profile acceleration a, then position + speed dt). Each body of `bodies` is its legal envelope:
   * at step k every position between its capability-braking position (`lo`, speed max(0, v - b dt)) and its unconstrained-acceleration position (`hi`, speed min(max(v, cruise),
   * v + a dt)) along its route, sampled every half body, at both ends and on each side of every route part boundary (as clearancePoint). A body is out of the sweep once its
   * braking position has put its rear past its seam by the taker's standstill gap (the clearancePoint path end) or once the taker's rear is a body length past the taker's seam
   * (the contactBoundary limit). The sweep ends when no body is left (the taker's rear has cleared) or both are at rest (the taker at rest in its profile and every body's
   * braking position at rest). Returns { free, impact, closing }: `free` when no step touches; else `impact` the first touching step and `closing` the worst-case normal
   * closing speed over the touching poses: max(0, (v_taker u_taker - v_body u_body) . n), n the contact normal (contactNormal: the least-penetration face normal, from
   * the taker to the body), v_body at either end of the envelope's speed range (the touch is possible at any speed in it).
   */
  function profileSweep(taker, seam, bodies, dt, braking, brakingFor, overlapAt, poseAt, proceed) {
    const half = taker.profile.length / 2;
    const takerStep = state => {
      const speed = proceed ? Math.min(Math.max(state.speed, taker.cruise ?? 0), state.speed + Math.max(0, taker.profile.acceleration ?? 0) * dt) :
        braking > 0 ? Math.max(0, state.speed - braking * dt) : state.speed;
      return { speed, position: Math.min(taker.route.length - half, state.position + speed * dt) };
    };
    const atRest = state => state.speed <= 0 && (!proceed || !((taker.profile.acceleration ?? 0) > 0 && (taker.cruise ?? 0) > 0));
    const envelopes = bodies.map(({ agent: other, seam: otherSeam }) => {
      const otherHalf = other.profile.length / 2, brakes = brakingFor(other);
      return { other, otherHalf, brakes, accel: Math.max(0, other.profile.acceleration ?? 0), cruise: other.cruise ?? 0,
        until: Math.min(other.route.length, otherSeam + taker.profile.gap + otherHalf), limit: Math.min(taker.route.length - half, seam + other.profile.length + half),
        lo: other.position, slow: other.speed, hi: other.position, fast: other.speed };
    });
    let state = { position: taker.position, speed: taker.speed }, impact, closing = 0;
    for (let step = 0; ; step++) {
      if (step > 0) {
        state = takerStep(state);
        for (const env of envelopes) {
          env.slow = env.brakes > 0 ? Math.max(0, env.slow - env.brakes * dt) : env.slow;
          env.lo = Math.min(env.other.route.length, env.lo + env.slow * dt);
          env.fast = Math.min(Math.max(env.fast, env.cruise), env.fast + env.accel * dt);
          env.hi = Math.min(env.other.route.length, env.hi + env.fast * dt);
        }
      }
      const live = envelopes.filter(env => env.lo < env.until - tolerance && state.position < env.limit);
      if (!live.length) break;
      for (const env of live) {
        const top = Math.min(env.hi, env.until), poses = [];
        for (let position = env.lo; position < top; position += env.otherHalf) poses.push(position);
        poses.push(top);
        for (const { offset } of env.other.route.parts) if (offset > env.lo && offset < top) poses.push(offset - tolerance, offset + tolerance);
        for (const pose of poses) {
          if (!overlapAt(taker, state.position, env.other, pose)) continue;
          impact ??= step;
          const a = poseAt(taker, state.position), b = poseAt(env.other, pose), [nx, ny] = contactNormal(a, b);
          for (const speed of [env.slow, env.fast]) {
            closing = Math.max(closing, (state.speed * a.ux - speed * b.ux) * nx + (state.speed * a.uy - speed * b.uy) * ny);
          }
        }
      }
      if (atRest(state) && envelopes.every(env => env.slow <= 0)) break;
    }
    return impact === undefined ? { free: true } : { free: false, impact, closing };
  }
  // C-AQ6c: the contact normal of two overlapping planar bodies ({ x, y, ux, uy, halfLength, halfWidth }, as planar-footprints): of the four face normals, the axis of least
  // penetration (separating-axis depth), pointing from `a` to `b`
  function contactNormal(a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, extent = (body, nx, ny) => body.halfLength * Math.abs(nx * body.ux + ny * body.uy) + body.halfWidth * Math.abs(ny * body.ux - nx * body.uy);
    let best = null;
    for (const [nx, ny] of [[a.ux, a.uy], [-a.uy, a.ux], [b.ux, b.uy], [-b.uy, b.ux]]) {
      const along = dx * nx + dy * ny, depth = extent(a, nx, ny) + extent(b, nx, ny) - Math.abs(along);
      if (!best || depth < best.depth - tolerance) best = { depth, normal: along < 0 ? [-nx, -ny] : [nx, ny] };
    }
    return best.normal;
  }
  // C-AQ6c, the choice between the two profiles: exactly one provably contact-free is taken; both free, the region owner goes first (`owner`: it proceeds, any other brakes);
  // both may touch, the lower worst-case normal closing speed, then the later earliest possible impact, a tie brakes. Returns true to proceed.
  function proceeds(brake, go, owner) {
    if (brake.free !== go.free) return go.free;
    if (brake.free) return owner;
    if (Math.abs(brake.closing - go.closing) > tolerance) return go.closing < brake.closing;
    return go.impact > brake.impact;
  }
  // the taker's poses sampled forward from the centre `from` every half body up to the centre `last`, the first touching one bisected: { line, hit }, `line` the front
  // position of the last clear pose (`last` + half when none touches, `hit` false), or null when the pose at `from` already touches
  function firstTouch(taker, from, last, touches) {
    const half = taker.profile.length / 2;
    if (touches(from)) return null;
    let clear = from, hit;
    for (let position = from + half; ; position += half) {
      const at = Math.min(position, last);
      if (touches(at)) { hit = at; break; }
      clear = at;
      if (at >= last) break;
    }
    if (hit !== undefined) for (let iteration = 0; iteration < 40; iteration++) {
      const middle = (clear + hit) / 2;
      if (touches(middle)) hit = middle;
      else clear = middle;
    }
    return { line: clear + half, hit: hit !== undefined };
  }

  /**
   * C-AQ2/C-AQ3/C-AQ4 (approach_following) and C-AQ5 (exclusive, predictive_zipper), "off" only, from the step-start snapshot: the seam priority of each region and the clearance
   * point of an overrunning taker that yields to another body. Runs before the zipper planner (whose clearance forecast reads who goes first) and planRanks.
   */
  function planYields(owners, agents, dt, brakingFor, overlapAt, poseAt) {
    seamPriority = owners ? new Map() : null;
    clearLines = owners ? new Map() : null;
    yieldsPlanned = owners !== undefined && owners !== null;
    if (!owners?.size) return;
    const byId = new Map(agents.map(agent => [agent.id, agent]));
    for (const [target, owner] of owners) {
      const agent = byId.get(owner.id);
      if (!agent) continue;
      const index = agent.route.transitions.findIndex(transition => transition.nextLane === target);
      if (index < 0) continue;
      const seam = agent.route.transitions[index].entry, approach = agent.route.laneIds[index];
      const own = regionsFor(agent.route, agent.type).find(region => region.target === target && region.approach === approach);
      if (!own || own.following && owner.source === undefined) continue;
      const following = own.following;
      let priority = following ? { id: owner.id, source: owner.source, past: agent.position - agent.profile.length / 2 - seam } : undefined;
      // C-AQ3 (approach_following), C-AQ5 (exclusive, predictive_zipper): an owner that took the region by overrunning and whose front has not crossed its own seam yields to a
      // body of another approach that occupies the region at the step start (front past its entry line) and has not cleared its seam by the owner's standstill gap. Among
      // several, the body most advanced towards its own seam has the priority, then the lower id; it gets no line (it is the priority), every other approach yields to it, so
      // none deadlocks. An exclusive or predictive_zipper approach region ends at the seam (the path-to-target-lane boundary of each vehicle).
      // C-AQ6: the same trigger also covers a taker whose front has crossed its seam while its rear has not (the contact boundary can lie past the seam); it then has no
      // clearance point and only the fallback applies, without a change of priority
      const beyond = agent.position + agent.profile.length / 2 > seam + tolerance;
      if (owner.overran && agent.position - agent.profile.length / 2 < seam - tolerance) {
        let best = null;
        const bodies = new Map(); // C-AQ6b: every other-approach body of the region that is not yet cleared (id -> { agent, seam })
        for (const other of agents) {
          if (other === agent) continue;
          const otherFront = other.position + other.profile.length / 2, otherRear = other.position - other.profile.length / 2;
          for (const region of regionsFor(other.route, other.type)) {
            if (region.target !== target || !region.approach || region.following !== following) continue;
            if (following ? region.source === undefined || region.source === owner.source : region.approach === approach) continue;
            const otherSeam = following ? region.end - region.clearance : region.end;
            if (otherFront <= region.start + tolerance || following && otherRear >= region.end - tolerance || otherRear - otherSeam >= agent.profile.gap - tolerance) continue;
            const row = { id: other.id, source: region.source, past: otherRear - otherSeam, ahead: otherFront - otherSeam, agent: other, seam: otherSeam };
            if (!bodies.has(other.id)) bodies.set(other.id, row);
            if (!best || row.ahead > best.ahead + tolerance || Math.abs(row.ahead - best.ahead) <= tolerance && row.id < best.id) best = row;
          }
        }
        if (best && overlapAt && brakingFor) {
          // C-AQ6b: the single priority stays `best`; the clearance point and the contact boundary are taken against every body in `bodies` (the most restrictive binds)
          const plan = yieldPlan(agent, seam, [...bodies.values()], beyond, true, dt, brakingFor, overlapAt, poseAt);
          clearLines.set(owner.id, { target, priority: best.id, following, ...plan });
          // C-AQ5: in an exclusive or predictive_zipper region the body goes first (the C-OR1 sweep) only when the taker can stop at its clearance point; otherwise the taker,
          // which cannot yield clear of it, still goes first (the C-AQ6 fallback only stops it short of a contact). approach_following keeps the C-AQ3/C-AQ4 priority (a taker
          // that proceeds under C-AQ6c adds no hold on the body: the profile was chosen against the body's whole legal envelope).
          if (!beyond && (following || plan.line !== undefined && !plan.fallback)) priority = { id: best.id, source: best.source, past: best.past };
        } else if (best && !beyond && following) priority = { id: best.id, source: best.source, past: best.past }; // no geometry (a unit call): the C-AQ3 priority only
      }
      if (priority) seamPriority.set(target, priority);
      // C-AQ7 (controller ruling 2026-12-03, a geometric fix that keeps the C-AQ2/C-AQ3 priority): a non-owner of another approach that yields at its seam (seamLine)
      // stops at its whole-body clearance point against the priority body's swept path through the merge (clearancePoint, as C-AQ4), not at the seam itself, when that
      // point is reachable this tick; else at the seam as before. At a head-on convergence the seam is the convergence point, where a held nose lies inside the priority's
      // path onto the target lane: no motion of the priority could pass it without contact (#47). The path is taken from the priority's own region entry (its entry
      // line, or its position when that is further back), not from its current position, so the line does not move forward while the priority clears: it only moves
      // back (the seam until the point can be reached), and the release stays the C-AQ2 standstill-gap release
      if (priority && following && overlapAt && brakingFor) {
        const body = byId.get(priority.id);
        const bodyIndex = body?.route.transitions.findIndex(transition => transition.nextLane === target) ?? -1;
        const bodyRegion = bodyIndex >= 0 ? regionsFor(body.route, body.type).find(region => region.target === target && region.approach === body.route.laneIds[bodyIndex]) : undefined;
        if (bodyRegion) {
          const bodySeam = body.route.transitions[bodyIndex].entry, from = bodyRegion.start - body.profile.length / 2;
          for (const other of agents) {
            if (other === body || clearLines.has(other.id)) continue;
            const front = other.position + other.profile.length / 2;
            for (const region of regionsFor(other.route, other.type)) {
              if (region.target !== target || !region.approach || !region.following || region.source === undefined || region.source === priority.source) continue;
              const otherSeam = region.end - region.clearance;
              if (front <= region.start + tolerance || front > otherSeam + tolerance || priority.past >= other.profile.gap - tolerance) continue;
              const line = clearancePoint(other, otherSeam, [{ agent: body, seam: bodySeam, from }], dt, brakingFor(other), overlapAt);
              if (line !== undefined) clearLines.set(other.id, { target, priority: priority.id, following, line, fallback: false, brake: false, proceed: false });
              break;
            }
          }
        }
      }
    }
  }

  /**
   * C-AQ4/C-AQ6/C-AQ6b/C-AQ6c for one yielding vehicle, from the step-start snapshot: its whole-body clearance point against every body of `bodies`, reachable this tick
   * (none when `beyond`: its front has crossed its seam); else the contact boundary swept over its braking window, reachable this tick (`fallback`); else, when contact cannot
   * be ruled out, the C-AQ6c choice between braking at capability (`brake`, a speed cap 0) and proceeding (`proceed`, no line), `owns` whether it is the region owner.
   */
  function yieldPlan(agent, seam, bodies, beyond, owns, dt, brakingFor, overlapAt, poseAt) {
    const braking = brakingFor(agent);
    let line = beyond ? undefined : clearancePoint(agent, seam, bodies, dt, braking, overlapAt), fallback = false, brake = false, proceed = false;
    // C-AQ6: no reachable clearance point: the contact boundary (C-AQ6b: swept over the braking window) is the stop target. Re-evaluated every step, so the clearance
    // point takes over again as soon as it can be reached. C-AQ6c: when neither is reachable (or contact cannot be ruled out), the braking and the proceeding profiles
    // are swept against the bodies' legal envelopes and one is chosen: braking is a speed cap 0, proceeding adds nothing.
    if (line === undefined) {
      const boundary = contactBoundary(agent, seam, bodies, dt, braking, overlapAt);
      if (boundary?.line !== undefined) [line, fallback] = [boundary.line, true];
      if (boundary?.brake === true) {
        if (poseAt) {
          const sweep = go => profileSweep(agent, seam, bodies, dt, braking, brakingFor, overlapAt, poseAt, go);
          proceed = proceeds(sweep(false), sweep(true), owns);
        }
        brake = !proceed;
      }
    }
    return { line, fallback, brake, proceed };
  }

  function conflicts(region, owner, agent) {
    if (owner === undefined || sharesApproach(region, owner) || !(owner.shared || owner.id !== agent.id)) return false;
    return !(owner.overran && rankOf(region.target, agent) < owner.rank); // C-AF1: only an overrunning owner is ignored by a better rank
  }
  // Ruling 1b-AG: the nominated entry first (planEntries / planZipper), then the earliest request tick, then the lower id
  const compareContenders = (nominated, a, b) => Number(b.id === nominated) - Number(a.id === nominated) ||
    (a.originalRequestTick ?? a.tick) - (b.originalRequestTick ?? b.tick) || (a.id < b.id ? -1 : Number(a.id !== b.id));
  // C-AP2: whether a contender can still stop before its own entry line (`distance`) at this tick's capability, tau = 0
  const stoppableAt = (row, braking, dt) => canStopBefore(row.distance, row.agent.speed, braking, dt, 0, tolerance);
  // the rank an owner record keeps: finite only for a vehicle that was a contender of the step-start ranking
  const keptRank = mine => Number.isFinite(mine) ? { rank: mine } : {};

  function deniedEntry(entries, region, agent) {
    const preference = entries?.get(region.target);
    if (preference === undefined) return false;
    if (preference === null) return true;
    return !sharesApproach(region, preference) && preference.id !== agent.id && !preference.committedIds?.has(agent.id);
  }

  function holdsEntry(entries, region, agent) {
    return Boolean(entries && (region.approach && stopSafeTargets.has(region.target) && !entries.has(region.target) ||
      deniedEntry(entries, region, agent)));
  }

  function planEntries(owners, agents, queued, dt, canAdvance, canAdmit, brakingFor) {
    const entries = new Map();
    const fair = new Map();
    for (const [target, policy] of followingBrakeTargets) {
      const owner = owners.get(target);
      if (owner) entries.set(target, { id: owner.id, source: policy === "stop_safe" ? undefined : owner.source });
      if (fairFollowingTargets.has(target)) fair.set(target, { approaching: [], passed: [], cleared: null });
    }
    function nominate(region, agent, committed = false) {
      const current = owners.get(region.target);
      if (current !== undefined) {
        if (!followingBrakeTargets.has(region.target) && conflicts(region, current, agent)) entries.set(region.target, null);
        return;
      }
      const prior = entries.get(region.target);
      const yielded = agent.wait === "merge_yield";
      const requested = agent.originalRequestTick ?? agent.tick;
      if (!prior || (committed && !prior.committed) || (committed === Boolean(prior.committed) &&
          ((prior.yielded && !yielded) || (prior.yielded === yielded && (requested < prior.requested ||
            lone !== null && requested === prior.requested && agent.id < prior.id))))) { // C-AG3 ("off"): an equal request tick goes to the lower id, not to processing order
        const source = followingBrakeTargets.get(region.target) === "stop_safe" ? undefined : region.source;
        entries.set(region.target, { id: agent.id, source, yielded, requested, committed });
      }
    }
    for (const agent of agents) {
      const front = agent.position + agent.profile.length / 2;
      const travel = followingBrakeTargets.size ? Math.min(agent.cruise, agent.speed + agent.profile.acceleration * dt) * dt : 0;
      let stop = 0;
      if (hasCommittedHandoff && agent.speed > 0) {
        // Integrate full braking with the corridor's post-brake velocity per step.
        const brakePerStep = brakingFor(agent) * dt;
        const steps = Math.floor(agent.speed / brakePerStep);
        stop = Math.max(0, dt * steps * (agent.speed - brakePerStep * (steps + 1) / 2));
      }
      const limit = front + Math.max(travel, stop, fair.size ? WAITING_RIVAL_DISTANCE_M : 0) + tolerance;
      for (const region of regionsFor(agent.route, agent.type)) {
        if (region.start > limit) break;
        const policy = followingBrakeTargets.get(region.target);
        if (!region.following) continue;
        const distance = region.start - front;
        const group = fair.get(region.target);
        if (group && region.source !== undefined) {
          const clearedBy = front - agent.profile.length - region.end;
          if (clearedBy >= -tolerance && clearedBy < region.clearance &&
              (!group.cleared || clearedBy < group.cleared.distance)) group.cleared = { source: region.source, distance: clearedBy };
          if (distance < -tolerance && clearedBy < TURN_HISTORY_DISTANCE_M && fairFollowingTargets.get(region.target) > 1) {
            group.passed.push({ source: region.source, distance: front - (region.end - region.clearance) });
          }
          if (distance >= -tolerance) {
            const committed = distance < stop - tolerance;
            const imminent = distance < travel - tolerance;
            const ready = distance <= WAITING_RIVAL_DISTANCE_M && agent.speed <= WAITING_RIVAL_SPEED_MPS;
            if (committed || imminent || ready) group.approaching.push({ agent, source: region.source, front,
              distance: Math.max(0, distance), committed, imminent, ready });
          }
          continue;
        }
        const committed = policy === "continue_if_committed" && distance < stop - tolerance;
        const reachable = policy ?
          region.approach && !owners.has(region.target) && distance >= -tolerance && (committed || distance < travel - tolerance) :
          Math.abs(distance) <= tolerance;
        if (reachable && canAdvance(agent, front, policy ? Math.max(0, distance) : 0)) nominate(region, agent, committed);
      }
    }
    for (const [target, group] of fair) {
      const owner = owners.get(target);
      const candidates = group.approaching;
      const batch = fairFollowingTargets.get(target);
      let previous = group.cleared?.source, streak = 0;
      if (batch > 1 && group.passed.length) {
        group.passed.sort((a, b) => a.distance - b.distance);
        previous = group.passed[0].source;
        for (const row of group.passed) {
          if (row.source !== previous || streak === batch) break;
          streak++;
        }
      }
      const readyRivals = source => candidates.some(row => row.source !== source && row.ready &&
        canAdvance(row.agent, row.front, row.distance));
      const committedOn = source => new Set(candidates.filter(row => row.source === source && row.committed).map(row => row.agent.id));
      if (owner) {
        const shouldSwitch = batch === 1 || previous === owner.source && streak >= batch;
        if (shouldSwitch && owner.source !== undefined && readyRivals(owner.source)) {
          entries.set(target, { id: owner.id, committedIds: committedOn(owner.source) });
        }
        continue;
      }
      const preferred = row => Number(batch > 1 && streak > 0 && streak < batch ?
        row.source === previous : row.ready && row.source !== previous);
      const requested = row => row.agent.originalRequestTick ?? row.agent.tick;
      const viable = candidates.filter(row => (row.committed || row.imminent) && canAdvance(row.agent, row.front, row.distance));
      viable.sort((a, b) => Number(b.committed) - Number(a.committed) || preferred(b) - preferred(a) ||
        requested(a) - requested(b) || (a.agent.id < b.agent.id ? -1 : Number(a.agent.id !== b.agent.id)));
      const next = viable[0];
      if (next) {
        const shouldSwitch = batch === 1 || previous === next.source && streak >= batch;
        entries.set(target, shouldSwitch && readyRivals(next.source) ?
          { id: next.agent.id, committedIds: committedOn(next.source) } : { id: next.agent.id, source: next.source });
      }
    }
    // C-AP3: the lone contender that cannot stop is the nomination when it meets the planner's existing entry eligibility (canAdvance: room, gates, receiving slots).
    // A closure, an existing owner (no lone row then) and the downstream checks keep their effect. It counts as committed, so a queued admission does not displace it.
    for (const [target, row] of lone ?? []) {
      if (!row.region.following || !canAdvance(row.agent, row.front, row.distance)) continue;
      const policy = followingBrakeTargets.get(target);
      entries.set(target, { id: row.agent.id, source: policy === "stop_safe" ? undefined : row.region.source, yielded: row.agent.wait === "merge_yield",
        requested: row.agent.originalRequestTick ?? row.agent.tick, committed: true });
    }
    for (const request of queued) {
      const front = request.entryFront ?? request.profile.length;
      const rear = front - request.profile.length;
      for (const region of regionsFor(request.route, request.type)) {
        if (region.start > front) break;
        if (fair.has(region.target) && entries.has(region.target)) continue;
        if (region.following && overlaps(region, rear, front) && canAdmit(request, rear, front)) nominate(region, request);
      }
    }
    return entries;
  }

  // the contenders of each region with no owner that a vehicle can reach while it can still stop (yieldCaps, planUnstoppable): target -> rows in input order
  function contenderGroups(owners, agents, dt, brakingFor, cannotEnter) {
    const groups = new Map();
    for (const [order, agent] of agents.entries()) {
      const front = agent.position + agent.profile.length / 2;
      const next = Math.min(agent.cruise, agent.speed + agent.profile.acceleration * dt);
      const braking = brakingFor(agent);
      const reach = 2 * next * dt + next ** 2 / (2 * braking);
      for (const region of regionsFor(agent.route, agent.type)) {
        if (region.start > front + reach) break;
        if (!region.approach || owners.has(region.target) || front > region.start + tolerance || cannotEnter?.(agent, region.start, region.target)) continue;
        if (!groups.has(region.target)) groups.set(region.target, []);
        groups.get(region.target).push({ agent, order, region, front, distance: Math.max(0, region.start - front), braking });
      }
    }
    return groups;
  }

  const nativeForecast = createNativeZipperForecast(predictiveTargets, lanes);
  function planZipper(owners, agents, dt, canTravel, canUseTarget) {
    const entries = new Map();
    const clearances = new Map();
    const claims = new Map();
    const downstream = new Map();
    nativeForecast?.reset();
    for (const target of predictiveTargets.keys()) if (!canUseTarget(target)) entries.set(target, null);
    for (const agent of agents) {
      const front = agent.position + agent.profile.length / 2;
      const rear = front - agent.profile.length;
      const speed = Math.min(agent.cruise, agent.speed + agent.profile.acceleration * dt);
      const travel = speed * dt;
      for (const region of regionsFor(agent.route, agent.type)) {
        if (region.start > front + travel + tolerance) break;
        if (!region.predictive || entries.get(region.target) === null) continue;
        if (region.incoming && rear >= region.end - tolerance && rear < region.laneEnd) {
          const distance = rear - region.end;
          if (nativeForecast) nativeForecast.record(region.target, CLEARED_REAR, region.incoming, distance);
          else {
            const previous = downstream.get(region.target);
            if (!previous || distance < previous.distance) downstream.set(region.target, { distance, approach: region.incoming });
          }
        }
        const owner = owners.get(region.target);
        if (owner) {
          // C-AQ5: the release forecast follows the body that actually goes first; an overrunning taker that yields at its clearance point does not predict it
          const clear = clearLines?.get(owner.id);
          const first = clear?.target === region.target && clear.line !== undefined && !clear.fallback ? clear.priority : owner.id;
          if (first === agent.id && agent.speed > 0 && overlaps(region, rear, front)) {
            const clearAt = region.end + (region.approach ? region.clearance : 0);
            const distance = clearAt - rear;
            const time = distance / agent.speed;
            if (time <= ZIPPER_LOOKAHEAD_S && canTravel(agent, front, distance)) {
              if (nativeForecast) nativeForecast.record(region.target, CLEARING_OWNER, undefined, time);
              else clearances.set(region.target, time);
            }
          }
          continue;
        }
        const distance = Math.max(0, region.start - front);
        if (!region.approach || front > region.start + tolerance || travel <= distance + tolerance ||
            !canTravel(agent, front, distance + tolerance)) continue;
        // Separate pacing from entry: a forecast can guide approach speed, but
        // entry requires room for the entire body to clear the reserved outlet.
        if (receivingSpaceTargets.has(region.target)) {
          const clearDistance = region.end - front + agent.profile.length + region.clearance;
          if (!canTravel(agent, front, clearDistance)) continue;
        }
        const claim = { id: agent.id, approach: region.approach, eta: distance / speed, requested: agent.originalRequestTick ?? agent.tick };
        if (nativeForecast) nativeForecast.record(region.target, READY_CLAIM, region.approach, claim.eta, claim);
        else {
          if (!claims.has(region.target)) claims.set(region.target, []);
          claims.get(region.target).push(claim);
        }
      }
    }
    nativeForecast?.finish(entries, clearances);
    for (const [target, candidates] of claims) {
      // The latest cleared vehicle can give a ready rival the next turn without extra checkpoint state.
      const previous = downstream.get(target)?.approach;
      const repeats = candidate => Number(candidate.approach === previous);
      const preferRival = predictiveTargets.get(target);
      candidates.sort((a, b) => {
        const repeatOrder = repeats(a) - repeats(b);
        // ETAs within ZIPPER_ETA_TIE_S are the same arrival: two cars stopped at the hold line differ only by float
        // residue of their stop, and that must not decide whose turn it is.
        const etaOrder = Math.abs(a.eta - b.eta) < ZIPPER_ETA_TIE_S ? 0 : a.eta - b.eta;
        return (preferRival ? repeatOrder : 0) || etaOrder || repeatOrder ||
          a.requested - b.requested || (a.id < b.id ? -1 : 1);
      });
      entries.set(target, candidates[0]);
    }
    // C-AP3: the lone contender that cannot stop is the nomination when it meets the zipper's existing entry eligibility (canTravel to the line, and the whole-body
    // receiving space where the zone asks for it). A closed target (null) keeps its closure.
    for (const [target, row] of lone ?? []) {
      if (!row.region.predictive || entries.get(target) === null || !canTravel(row.agent, row.front, row.distance + tolerance)) continue;
      if (receivingSpaceTargets.has(target) && !canTravel(row.agent, row.front, row.region.end - row.front + row.agent.profile.length + row.region.clearance)) continue;
      const speed = Math.min(row.agent.cruise, row.agent.speed + row.agent.profile.acceleration * dt);
      entries.set(target, { id: row.agent.id, approach: row.region.approach, eta: speed > 0 ? row.distance / speed : Infinity,
        requested: row.agent.originalRequestTick ?? row.agent.tick });
    }
    return { entries, clearances };
  }

  function zipperSpeed(clearances, agent, front, dt, braking) {
    if (!clearances?.size) return Infinity;
    let speed = Infinity;
    for (const region of regionsFor(agent.route, agent.type)) {
      if (!region.predictive || !region.approach || front >= region.start || !clearances.has(region.target)) continue;
      const distance = region.start - front;
      const time = clearances.get(region.target) + dt;
      if (steadyPacingTargets.has(region.target)) {
        speed = Math.min(speed, Math.max(agent.speed - braking * dt, distance / time));
        continue;
      }
      if (distance >= agent.speed * time) continue;
      // Constant acceleration that delays the bumper until the forecast handoff.
      const acceleration = 2 * (distance - agent.speed * time) / time ** 2;
      speed = Math.min(speed, Math.max(0, agent.speed + Math.max(-braking, acceleration) * dt));
    }
    return speed;
  }

  return {
    /**
     * G27 1b C-MZ1 rev 5.1 D1 (the whole-world fork): an independent guard. Every mutable value of this closure is step-scoped (ranks, startWinners, lone,
     * startOwners, seamPriority, clearLines, yieldsPlanned: reset by clearRanks, which the world calls at each step start before any read; the native zipper
     * buffers: reset before each use); the rest is compiled geometry or a pure memo by route. So a freshly compiled guard is, between two steps, equal to
     * this one for every later step, and the two share no mutable object.
     */
    fork: () => compileMergeGuard(map, buildRoute, tolerance),
    planEntries: hasApproachFollowing ? planEntries : undefined,
    planZipper: predictiveTargets.size ? planZipper : undefined,
    zipperSpeed: predictiveTargets.size ? zipperSpeed : undefined,

    visitRegions(agent, entries, until, visit) {
      const rear = agent.position - agent.profile.length / 2;
      for (const region of regionsFor(agent.route, agent.type)) {
        if (region.start > until) break;
        // C-AF2 and C-AQ2: the step-start hold and the seam line, decided in JS from the step-start snapshot and packed for C++. The hold column is 0 (free), 1 (held) or
        // 2 (C-AQ5: the owner's hold is lifted for this priority body; its co-entry is tolerated)
        if (rear < region.end - tolerance) visit(region, holdsEntry(entries, region, agent), region.approach ? rankOf(region.target, agent) : Infinity,
          lifted(region, agent) ? 2 : Number(startHeld(region, agent)), seamLine(region, agent, agent.position + agent.profile.length / 2) ?? -1);
      }
    },

    /**
     * G27 1b Task 7C (Q1, "off" only): decides the existing yield at the start of the step. Where two approaches can reach the same
     * unowned region, the processing order the guard already uses lets the nearer vehicle (a nominated entry first, then the smaller distance,
     * then the earlier agent) take the reservation, and every rival that would then be held (roomAhead needs an owner on the other approach,
     * entryGap rejects the entry) is limited to stationarySafeSpeed to the same line while it can still stop (canStopBefore at capability
     * braking, tau = 0). A vehicle that can no longer stop gets no cap: it overruns, as before. One map for JS and C++ alike: both take it as an
     * upper bound on the free speed. Adds no reservation of the merge area: the decision stays the existing one, only earlier.
     */
    /**
     * Ruling 1b-AF (signed 2026-12-02, option b), "off" only: when two or more vehicles that cannot stop overrun the same merge region in one tick, ONE
     * reservation owner is the entry the mode's own planner nominated at the step start (planEntries, planZipper); when it nominated nobody
     * among them (ruling 1b-AG) the earliest request tick wins, then the lower id. One comparator serves yieldCaps, reserve, the tick-start rebuild
     * and this contest. A route or agent name grants nothing. Returns Map(target -> Map(agent id -> rank)), rank 0 the owner, and keeps it for
     * `reserve`, `roomAhead` and the native packer (the same numbers in JS and C++). The result no longer depends on the processing order.
     */
    planYields,

    /** C-AQ6: the takers of the last planYields that can reach neither their clearance point nor the contact boundary: id -> speed cap 0 (braking at capability, no line). */
    yieldBrakes: () => new Map([...clearLines ?? []].filter(([, clear]) => clear.brake).map(([id]) => [id, 0])),

    planRanks(entries, agents, dt, cannotEnter, brakingFor, owners, overlapAt) {
      // C-AF2 and C-AQ2: the step-start snapshot (the owners are rebuilt before this call and nothing has moved yet)
      startOwners = owners ? new Map([...owners].map(([target, owner]) => [target, { ...owner }])) : null;
      if (!yieldsPlanned) planYields(owners, agents, dt, brakingFor, overlapAt);
      yieldsPlanned = false;
      const groups = new Map();
      for (const agent of agents) {
        const front = agent.position + agent.profile.length / 2;
        const next = Math.min(agent.cruise, agent.speed + agent.profile.acceleration * dt);
        for (const region of regionsFor(agent.route, agent.type)) {
          if (region.start > front + next * dt + tolerance) break;
          if (!region.approach || front > region.start + tolerance || cannotEnter?.(agent, region.start, region.target)) continue; // R-4: a vehicle that cannot enter holds nobody
          if (!groups.has(region.target)) groups.set(region.target, []);
          groups.get(region.target).push({ agent, source: region.source, distance: Math.max(0, region.start - front) });
        }
      }
      ranks = new Map();
      startWinners = new Map();
      for (const [target, rows] of groups) {
        const nominated = entries?.get(target)?.id;
        // C-AP2: at a region with no occupant, a contender that can no longer stop before its own entry line ranks before every one that can (yieldCaps decides the same).
        // Review M-3: planRanks ranks only the contenders that can reach the region this step, yieldCaps and planUnstoppable those within their stopping reach. An unstoppable car
        // more than one step out can win yieldCaps (and be the C-AP3 nomination) while the start winner here is a nearer stoppable car. That car is still capped by yieldCaps and
        // denied entry by the nomination, so behaviour is the same; only the hold reason it reports differs (merge_yield from the entry denial instead of merge_queue).
        const stuck = brakingFor && !owners?.has(target) ? new Set(rows.filter(row => !stoppableAt(row, brakingFor(row.agent), dt)).map(row => row.agent.id)) : new Set();
        const sorted = rows.toSorted((a, b) => Number(stuck.has(b.agent.id)) - Number(stuck.has(a.agent.id)) || compareContenders(nominated, a.agent, b.agent));
        ranks.set(target, new Map(sorted.map(({ agent }, index) => [agent.id, index])));
        startWinners.set(target, { id: sorted[0].agent.id, source: sorted[0].source, shared: false, rank: 0 });
      }
      return ranks;
    },

    compareContenders,

    /** The step-start winner record of the region of `target` from the last planRanks (the native packer, C++), or undefined. */
    startWinnerOf: target => startWinners?.get(target),

    /** Whether a merge zone controls the lane `target` (a bare junction, ruling 1b-AM, is a seam that none does). */
    covers: target => targets.has(target),

    /** Clears the ranking (legacy, and a new tick before planRanks). */
    clearRanks() {
      ranks = null;
      startWinners = null;
      lone = null;
      startOwners = null;
      seamPriority = null;
      clearLines = null;
      yieldsPlanned = false;
    },

    /** The rank of `agent` for the region of `target` from the last planRanks: 0 is the owner; Infinity when it was not a contender (the packer, C++). */
    rankFor: (target, agent) => rankOf(target, agent),

    /**
     * C-AP3 ("off" only, before planEntries and planZipper): from the step-start snapshot, the lone contender of each region with no owner that can no longer stop
     * before its own entry line (canStopBefore, tau = 0, this tick's capability), among the contenders yieldCaps decides over. Two or more such contenders, or none:
     * no row (the planner's nomination and the comparator decide as before).
     */
    planUnstoppable(owners, agents, dt, brakingFor, cannotEnter) {
      lone = new Map();
      for (const [target, contenders] of contenderGroups(owners, agents, dt, brakingFor, cannotEnter)) {
        if (contenders.length < 2) continue;
        const stuck = contenders.filter(row => !stoppableAt(row, row.braking, dt));
        if (stuck.length === 1) lone.set(target, stuck[0]);
      }
      return lone;
    },

    yieldCaps(owners, entries, agents, dt, brakingFor, cannotEnter) {
      const caps = new Map();
      for (const [target, contenders] of contenderGroups(owners, agents, dt, brakingFor, cannotEnter)) {
        const preference = entries?.get(target);
        if (preference === null || contenders.length < 2) continue;
        // the winner is the vehicle the one comparator ranks first (ruling 1b-AG: nominated entry, request tick, id; never the nearer vehicle or the array index). C-AP2 (1b-AP at a
        // merge region with no occupant, step-start snapshot): exactly one contender that can no longer stop before its own entry line goes first; several: the comparator picks
        // among them. Every stoppable contender, the comparator winner included, is then capped below.
        contenders.sort((a, b) => compareContenders(preference?.id, a.agent, b.agent));
        const stuck = contenders.filter(row => !stoppableAt(row, row.braking, dt));
        const winner = stuck[0] ?? contenders[0];
        const holder = { id: winner.agent.id, source: winner.region.source, shared: false };
        for (const row of contenders) {
          if (row === winner || !conflicts(row.region, holder, row.agent)) continue;
          if (!canStopBefore(row.distance, row.agent.speed, row.braking, dt, 0, tolerance)) continue;
          const cap = stationarySafeSpeed(row.distance, row.braking, dt, tolerance);
          caps.set(row.agent.id, Math.min(caps.get(row.agent.id) ?? Infinity, cap));
        }
      }
      return caps;
    },

    /**
     * C-OR1 ("off" only; R-3 applied at a merge point): the priority vehicle of each merge region, its step-start owner, while its body has not wholly entered the target lane and a
     * vehicle of another approach heading for the same target has not entered it yet. The world writes the owner's step-start predicted sweep into the step's occupancy before anything
     * moves (as for a bare seam), so the held vehicle sees the same leader in the target lane whichever is processed first, in either backend. World occupancy is not otherwise changed.
     * Returns [{ agent, entry }], `entry` the owner's seam into the target on its route. C-AQ3: in an approach-following region whose seam priority is another body (an overrunning
     * owner yields its seam to it), that body is the priority vehicle swept here: it is the one that crosses the seam while the others wait.
     */
    convergenceSweeps(owners, agents) {
      if (!owners?.size) return [];
      const seamOf = (agent, target) => {
        const index = agent.route.transitions.findIndex(transition => transition.nextLane === target);
        return index < 0 ? undefined : { entry: agent.route.transitions[index].entry, approach: agent.route.laneIds[index] };
      };
      const waiting = new Map();
      for (const agent of agents) {
        const front = agent.position + agent.profile.length / 2;
        for (const region of regionsFor(agent.route, agent.type)) {
          if (!region.approach || !owners.has(region.target)) continue;
          const seam = seamOf(agent, region.target);
          if (seam && front <= seam.entry + tolerance) (waiting.get(region.target) ?? waiting.set(region.target, new Set()).get(region.target)).add(seam.approach);
        }
      }
      const byId = new Map(agents.map(agent => [agent.id, agent]));
      const sweeps = [];
      for (const [target, owner] of owners) {
        const agent = byId.get(seamPriority?.get(target)?.id ?? owner.id), seam = agent && seamOf(agent, target);
        if (!seam || agent.position - agent.profile.length / 2 >= seam.entry - tolerance) continue;
        if ([...waiting.get(target) ?? []].some(approach => approach !== seam.approach)) sweeps.push({ agent, entry: seam.entry });
      }
      return sweeps;
    },

    canReroute(agent, route) {
      if (!hasApproachFollowing) return true;
      const half = agent.profile.length / 2;
      const overlapping = candidate => regionsFor(candidate, agent.type).filter(region => region.following &&
        overlaps(region, agent.position - half, agent.position + half));
      const before = overlapping(agent.route);
      const after = overlapping(route);
      return before.length === after.length && before.every((region, index) => region.target === after[index].target &&
        region.source === after[index].source);
    },

    // `info`, when given, receives the id of the region that holds the vehicle (`info.target`): the contact operand's instance (Task 7C).
    // A front already past the region's start has no line ahead of it (G27 1b U9): in "off" (`ranks` is set) a handed-over reservation can leave a vehicle
    // inside a region that another vehicle owns, and that vehicle must not be held at a line behind it. pre-g27 keeps the original test. An admission request (`info.admission`) is not
    // a driving vehicle: it keeps the line.
    roomAhead(owners, agent, front, horizon, info) {
      for (const region of regionsFor(agent.route, agent.type)) {
        const { target, start, end } = region;
        if (start > front + horizon) break;
        // C-AF3 ("off"): a driving vehicle reads only the step-start owner (else the step-start winner by rank), never the live owner; legacy and an admission keep the live test
        if (front < end - tolerance && (ranks === null || front <= start + tolerance || info?.admission) &&
            (ranks === null || info?.admission ? conflicts(region, heldBy(owners, target, agent), agent) : startHeld(region, agent))) {
          if (info) info.target = target;
          return Math.max(0, start - front);
        }
        const seam = info?.admission ? undefined : seamLine(region, agent, front);
        if (seam !== undefined) {
          if (info) info.target = target;
          return Math.max(0, seam - front);
        }
      }
      return Infinity;
    },

    entryGap(entries, agent, front, horizon, info) {
      if (!entries || !entries.size && !stopSafeTargets.size) return Infinity;
      for (const region of regionsFor(agent.route, agent.type)) {
        const { start, end } = region;
        if (start > front + horizon) break;
        if (front < end - tolerance && front <= start + tolerance && holdsEntry(entries, region, agent)) {
          if (info) info.target = region.target;
          return Math.max(0, start - front);
        }
      }
      return Infinity;
    },

    canAdmit(owners, agent, rear, front, entries) {
      return !regionsFor(agent.route, agent.type).some(region => {
        if (!overlaps(region, rear, front)) return false;
        if (!region.following && !region.predictive) return owners.has(region.target);
        return conflicts(region, owners.get(region.target), agent) || deniedEntry(entries, region, agent);
      });
    },

    protectsPlacement(agent, rear, front) {
      return regionsFor(agent.route, agent.type).some(region => overlaps(region, rear, front));
    },

    /**
     * Reserves every region the swept body [rear, front] overlaps. Legacy (`off` omitted): a conflicting owner throws. G27 1b U9, in "off"
     * (`off = { overrun, rebuild, handovers }`):
     *  - a vehicle that was already inside the region at the start of the tick (`oldFront` past the start), or the tick-start rebuild, finds a
     *    co-occupant that an earlier overrun handed the region over from: the conflict is tolerated and the owner stays;
     *  - a vehicle whose step overran (`off.overrun`) takes the reservation, the old owner stays where it is and yields under its existing rule
     *    (it is inside, so it has no line ahead; every other approach is held by the new owner), and the target is pushed on `off.handovers`;
     *  - any other conflict is a model error, not an overrun: it still throws.
     */
    reserve(owners, agent, rear, front, oldFront, events, off) {
      for (const region of regionsFor(agent.route, agent.type)) {
        const { target, approach, start } = region;
        if (front <= start + tolerance) break;
        if (!overlaps(region, rear, front)) continue;
        const owner = owners.get(target);
        const enter = () => ({ type: "merge_zone_enter", agent_id: agent.id, approach_lane_id: approach, target_lane_id: target });
        // Ruling 1b-AF: an owner that took the region by overrunning is displaced by a better-ranked vehicle, overrunning or not. An overrunner takes
        // the region from another owner only if it outranks that owner's step-start rank. A vehicle that takes a region by overrunning leaves its enter
        // event pending until the end of the step (`off.pending`), so a vehicle displaced in the same step never reports one: the events no longer
        // depend on the processing order.
        const sharing = owner !== undefined && sharesApproach(region, owner);
        const rival = owner !== undefined && !sharing && (owner.shared || owner.id !== agent.id);
        const mine = rankOf(target, agent);
        const entering = approach && oldFront <= start + tolerance;
        // a displaced owner's enter event already in `events` is withdrawn: the owner of the step is the only one that reports an enter (order independence)
        const withdraw = () => {
          const index = events?.findLastIndex(row => row.type === "merge_zone_enter" && row.agent_id === owner.id && row.target_lane_id === target) ?? -1;
          if (index >= 0) events.splice(index, 1);
        };
        const report = overrun => {
          if (!entering) return;
          if (overrun && off.pending) off.pending.push({ target, event: enter() });
          else events?.push(enter());
        };
        // C-AF1 (review I-8): only an owner that took the region by overrunning is displaced by rank; a co-entry that no overrun explains throws below (Step 3e)
        if (rival && owner.overran && mine < owner.rank) {
          withdraw();
          owners.set(target, { id: agent.id, source: region.source, shared: false, ...keptRank(mine), overran: off?.overrun === true || off?.keep === true });
          off.handovers?.push(target);
          report(off.overrun);
          continue;
        }
        if (rival) {
          if (!off) requireValid(false, `Overlapping merge zone footprints for ${target}: ${owner?.id}, ${agent.id}`);
          if (off.rebuild || oldFront !== undefined && oldFront > start + tolerance) continue;
          // C-AQ5: the priority body the overrunning owner yields to enters the rest of the region with the owner's hold lifted; the owner keeps the reservation (U9)
          if (lifted(region, agent)) continue;
          if (!off.overrun) {
            // Review C1 ("off"): a vehicle the step-start snapshot did not hold enters a region an overrunner took in this step: the in-step owner keeps the reservation
            // and the entry is tolerated, whichever is processed first (from the next tick C-AQ5 makes that body the priority). Unheld entrants are the step-start owner
            // itself and, in approach_following, a same-approach follower of the step-start owner (sharesApproach); a vehicle the snapshot holds still throws.
            if (owner.overran && !startHeld(region, agent)) continue;
            requireValid(false, `Overlapping merge zone footprints for ${target}: ${owner?.id}, ${agent.id}`);
          }
          if (owner.rank !== undefined && mine >= owner.rank) continue; // outranked by the owner: it keeps the reservation
          withdraw();
          owners.set(target, { id: agent.id, source: region.source, shared: false, ...keptRank(mine), overran: true });
          off.handovers?.push(target);
          report(true);
          continue;
        }
        if (!owner) owners.set(target, { id: agent.id, source: region.source, shared: false, ...(off && keptRank(mine)), overran: off?.overrun === true || off?.keep === true });
        else if (sharing) owner.shared ||= owner.id !== agent.id;
        else owner.source = undefined;
        report(off?.overrun === true);
      }
    },
  };
}
