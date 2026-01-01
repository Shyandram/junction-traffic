import { nativeCore } from "../physics/native-core.js";
import { indexIds, isRecord, requireValid } from "./road-map.mjs";
import { earliestArrival } from "./corridor-yield.mjs";
import { canStopBefore } from "./corridor-longitudinal.mjs";
import { poseAt } from "./route-geometry.mjs";

const LOOKAHEAD_S = 4;
const CANDIDATE_STRIDE = 11, DECISION_STRIDE = 4;
const EXIT_GAP = 4, STATUS = 10, CHECK_CLEARANCE = 2, BLOCKED = 3, READY = 4;

function createNativePathForecast(conflicts) {
  if (!nativeCore) return null;
  const { preparePathConflictForecast, selectPathConflictEntries } = nativeCore;
  if (typeof preparePathConflictForecast !== "function" || typeof selectPathConflictEntries !== "function") {
    throw new Error("JUNCTION_NATIVE_CORE must export path conflict forecasting and selection");
  }
  const ids = conflicts.map(({ id }) => id);
  const groups = new Map(ids.map((id, index) => [id, index]));
  const output = new Float64Array(ids.length * DECISION_STRIDE);
  const agents = [];
  let buffer = new Float64Array(0);
  return {
    reset() {
      agents.length = 0;
    },
    add(agent, id, side, owner, distance, exitGap) {
      const offset = agents.length * CANDIDATE_STRIDE;
      if (offset >= buffer.length) {
        const expanded = new Float64Array(Math.max(offset + CANDIDATE_STRIDE, buffer.length * 2));
        expanded.set(buffer);
        buffer = expanded;
      }
      buffer.set([groups.get(id), side, owner ?? -1, distance, exitGap, agent.speed, agent.cruise,
        agent.profile.acceleration, 0, 0, 0], offset);
      agents.push(agent);
    },
    finish(dt, canClear) {
      const preferred = new Map(), blocked = new Map();
      if (!agents.length) return { preferred, blocked };
      const rows = buffer.subarray(0, agents.length * CANDIDATE_STRIDE);
      preparePathConflictForecast(rows, Math.max(dt, LOOKAHEAD_S));
      for (const [index, agent] of agents.entries()) {
        const offset = index * CANDIDATE_STRIDE;
        // Use the same live occupancy and traffic-control checks as the JS planner.
        if (rows[offset + STATUS] === CHECK_CLEARANCE) {
          rows[offset + STATUS] = canClear(agent, rows[offset + EXIT_GAP]) ? READY : BLOCKED;
        }
      }
      selectPathConflictEntries(rows, dt, output);
      for (const [index, agent] of agents.entries()) {
        const offset = index * CANDIDATE_STRIDE;
        const group = rows[offset], result = group * DECISION_STRIDE;
        if (output[result + 1] >= 0) preferred.set(ids[group], output[result + 1]);
        if (rows[offset + STATUS] !== BLOCKED || output[result] !== 3) continue;
        if (!blocked.has(agent.id)) blocked.set(agent.id, new Set());
        blocked.get(agent.id).add(ids[group]);
      }
      agents.length = 0;
      return { preferred, blocked };
    },
  };
}

function intervalPoints(route, start, end, { offset, segment } = route.parts[0]) {
  const last = segment.spans.findLast(span => span.offset < end);
  return [poseAt(route, offset + start, 0).position_m,
    ...segment.spans.filter(span => span.offset > start && span.offset < end).map(span => span.start),
    last.start.map((value, axis) => value + (end - last.offset) * last.direction[axis])];
}

function paddedBounds(points, profiles) {
  const radius = Math.max(...profiles.map(({ length, width }) => Math.hypot(length, width) / 2));
  const height = Math.max(...profiles.map(profile => profile.height ?? 1.5));
  const bounds = [[Infinity, -Infinity], [Infinity, -Infinity], [Infinity, -Infinity]];
  for (const point of points) for (const [axis, limit] of bounds.entries()) {
    limit[0] = Math.min(limit[0], point[axis]);
    limit[1] = Math.max(limit[1], point[axis]);
  }
  return bounds.map(([low, high], axis) => [low - (axis === 2 ? 0 : radius), high + (axis === 2 ? height : radius)]);
}

export function compilePathConflicts(map, buildRoute, filtering, profiles, tolerance) {
  const rows = map.path_conflicts;
  if (rows === undefined) return null;
  indexIds(rows, "path conflict");
  if (!rows.length) return null;
  const bySection = new Map();
  const cache = new WeakMap();
  const brakingPriority = new Set();
  const receivingGuard = new Set();
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const movements = new Map(map.movements.map(movement => [movement.id, movement]));
  const changeBounds = (map.lane_change_zones ?? []).map(zone => ({ id: zone.id,
    // Every lateral position is a convex combination of the two rail positions.
    bounds: paddedBounds([
      ...intervalPoints(buildRoute([zone.source_lane_id]), ...zone.source_s_m),
      ...intervalPoints(buildRoute([zone.target_lane_id]), ...zone.target_s_m),
    ], zone.allowed_types.map(type => profiles.get(type))) }));
  for (const { id, paths, vehicle_types: vehicleTypes, braking_approach_priority: priority, receiving_approach_guard: guard } of rows) {
    requireValid(Array.isArray(paths) && paths.length === 2, `Expected two paths for path conflict ${id}`);
    requireValid(priority === undefined || typeof priority === "boolean", `Invalid braking approach priority: ${id}`);
    if (priority) brakingPriority.add(id);
    requireValid(guard === undefined || typeof guard === "boolean", `Invalid receiving approach guard: ${id}`);
    if (guard) receivingGuard.add(id);
    requireValid(vehicleTypes === undefined || Array.isArray(vehicleTypes) && vehicleTypes.length === paths.length,
      `Expected vehicle types for both path conflict paths: ${id}`);
    const seen = new Set();
    paths.forEach((sections, side) => {
      requireValid(Array.isArray(sections) && sections.length, `Empty path conflict path: ${id}`);
      const pathTypes = vehicleTypes?.[side];
      requireValid(vehicleTypes === undefined || Array.isArray(pathTypes) && pathTypes.length > 0 &&
        new Set(pathTypes).size === pathTypes.length, `Invalid path conflict vehicle types: ${id}`);
      const types = pathTypes ? new Set(pathTypes) : null;
      const supportedTypes = new Set();
      for (const section of sections) {
        const { lane_id: lane, movement_id: movement, start_s_m: start, end_s_m: end } = section ?? {};
        const key = lane === undefined ? `movement:${movement}` : `lane:${lane}`;
        requireValid(isRecord(section) && !seen.has(key) && (lane === undefined ? movements.has(movement) :
          movement === undefined && lanes.has(lane)), `Invalid or duplicated path conflict section: ${id}`);
        const link = movements.get(movement);
        const incoming = lanes.get(link?.incoming_lane_id ?? lane);
        const outgoing = link ? lanes.get(link.outgoing_lane_id) : incoming;
        requireValid(!filtering.has(incoming.id) && !filtering.has(outgoing.id), `Path conflict requires centered traffic on ${key}`);
        const route = buildRoute(link ? [incoming.id, outgoing.id] : [lane]);
        const part = link ? route.parts.find(({ segment }) => segment.location.movement_id === movement) : route.parts[0];
        requireValid(Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start &&
          part && end <= part.segment.length, `Invalid path conflict interval on ${key}`);
        const allowedTypes = incoming.allowed_types.filter(type => outgoing.allowed_types.includes(type));
        for (const type of allowedTypes) supportedTypes.add(type);
        if (changeBounds.length) {
          const participating = allowedTypes.filter(type => !types || types.has(type))
            .map(type => profiles.get(type)).filter(Boolean);
          if (participating.length) {
            const bounds = paddedBounds(intervalPoints(route, start, end, part), participating);
            const intersection = changeBounds.find(({ bounds: other }) => bounds.every(([low, high], axis) =>
              low <= other[axis][1] + tolerance && high >= other[axis][0] - tolerance));
            requireValid(!intersection, `Lane-change envelope ${intersection?.id} intersects path conflict ${id}`);
          }
        }
        seen.add(key);
        if (!bySection.has(key)) bySection.set(key, []);
        bySection.get(key).push({ id, side, start, end, types });
      }
      requireValid(!pathTypes || pathTypes.every(type => supportedTypes.has(type)), `Invalid path conflict vehicle types: ${id}`);
    });
  }

  function regionsFor(route) {
    if (cache.has(route)) return cache.get(route);
    const regions = [];
    const previous = new Map();
    for (const { segment, offset } of route.parts) {
      const { lane_id: lane, movement_id: movement } = segment.location;
      if (lane === undefined && movement === undefined) continue;
      const key = lane === undefined ? `movement:${movement}` : `lane:${lane}`;
      for (const section of bySection.get(key) ?? []) {
        const { id, side, types } = section;
        const start = offset + section.start;
        const end = offset + section.end;
        const prior = previous.get(id);
        if (prior?.side === side && Math.abs(prior.end - start) <= tolerance) prior.end = end;
        else {
          const region = { id, side, start, end, types };
          previous.set(id, region);
          regions.push(region);
        }
      }
    }
    regions.sort((a, b) => a.start - b.start);
    cache.set(route, regions);
    return regions;
  }

  const nativeForecast = createNativePathForecast(rows);
  // Ruling 1b-AF ("off"): the step-start ranking of the vehicles that can reach each region this tick (planRanks), by region id and agent id.
  let ranks = null;
  const rankOf = (id, agent) => ranks?.get(id)?.get(agent.id) ?? Infinity;
  // owner records of the step: rank (finite only for a contender of the step-start ranking) and whether the owner took the region by overrunning
  const ownerRankOf = (owners, id) => owners.rank?.get(id);
  const ownerOverran = (owners, id) => owners.overran?.get(id) === true;
  // whether the existing path rules hold `agent` at the start of region `id` on `side` (room() below): an opposing owner (1b-AF: unless it overran and ranks behind),
  // the preferred side of the other approach, an approach plan() found blocked, or a C-PC1 hysteresis hold (`entries.held`, never part of the ranking)
  function holdsAt(owners, entries, agent, id, side) {
    const ignored = ownerOverran(owners, id) && rankOf(id, agent) < ownerRankOf(owners, id); // C-AF1: only an overrunning owner
    const other = (ignored ? undefined : owners.get(id)) ?? entries?.preferred.get(id);
    return (other !== undefined && other !== side) || entries?.blocked.get(agent.id)?.has(id) === true || entries?.held?.get(agent.id)?.has(id) === true;
  }
  function setOwner(owners, id, side, mine, overran, agentId) {
    owners.set(id, side);
    (owners.agent ??= new Map()).set(id, agentId);
    (owners.rank ??= new Map())[Number.isFinite(mine) ? "set" : "delete"](id, mine);
    (owners.overran ??= new Map()).set(id, overran);
  }
  return {
    /**
     * G27 1b C-MZ1 rev 5.1 D1 (the whole-world fork): an independent instance. The only mutable values of this closure are `ranks` (step-scoped: reset by
     * clearRanks at each step start before any read) and the native scratch buffers; the C-PC1 hysteresis memory lives in the world. So a fresh compile
     * equals this instance for every later step, and the two share no mutable object.
     */
    fork: () => compilePathConflicts(map, buildRoute, filtering, profiles, tolerance),
    /** Whether a path region names the movement `id` (a movement no rule and no region names is only geometry: a bare seam, ruling 1b-AM). */
    controlsMovement: id => bySection.has(`movement:${id}`),

    visitRegions(agent, visit) {
      for (const region of regionsFor(agent.route)) {
        if (!region.types || region.types.has(agent.type)) visit(region, rankOf(region.id, agent));
      }
    },

    /**
     * Ruling 1b-AF (signed 2026-12-02, option b), "off" only: when vehicles that cannot stop overrun the same path region in one tick, ONE vehicle's
     * side keeps the reservation: plan()'s own outputs first (not blocked, preferred side), then, ruling 1b-AG, the earliest request tick and the lower id.
     * A route or agent name grants nothing. Returns Map(region id -> Map(agent id -> rank)), rank 0 the owner; the same numbers go to the native batch.
     */
    planRanks(entries, agents, dt) {
      const groups = new Map();
      for (const agent of agents) {
        const { route, type, position, speed, cruise, profile } = agent;
        const next = Math.min(cruise, speed + profile.acceleration * dt);
        for (const { id, side, start, types } of regionsFor(route)) {
          if (start > position + next * dt + tolerance) break;
          if (position > start + tolerance || (types && !types.has(type))) continue;
          if (!groups.has(id)) groups.set(id, []);
          groups.get(id).push({ agent, side });
        }
      }
      ranks = new Map();
      for (const [id, rows] of groups) {
        // plan()'s own outputs first: an approach it found blocked (no room to clear) ranks behind every approach that is not, and the preferred side (its nomination)
        // ranks first; then, ruling 1b-AG, the earliest request tick and the lower id
        const key = ({ agent, side }) => [entries?.blocked.get(agent.id)?.has(id) === true ? 1 : 0, entries?.preferred.get(id) === side ? 0 : 1];
        rows.sort((a, b) => key(a)[0] - key(b)[0] || key(a)[1] - key(b)[1] || (a.agent.originalRequestTick ?? a.agent.tick) - (b.agent.originalRequestTick ?? b.agent.tick) ||
          (a.agent.id < b.agent.id ? -1 : Number(a.agent.id !== b.agent.id)));
        ranks.set(id, new Map(rows.map(({ agent }, index) => [agent.id, index])));
      }
      return ranks;
    },

    clearRanks() {
      ranks = null;
    },

    rankFor: (id, agent) => rankOf(id, agent),

    /**
     * C-PC1 (delegated ruling, 2026-12-02; test 2300), "off" only, restricted hysteresis, decided once from the step-start snapshot after plan() and planRanks (JS and the C++
     * batch read the same result: a held region is packed like a blocked one). `previous` maps an agent id to the regions that constrained it at the previous step start
     * (the existing hold, or this hysteresis). For such a region still ahead whose existing hold has lapsed, the vehicle keeps a separate stopping constraint at the region
     * start when a free step (min(cruise, speed + acceleration dt) for one dt) would cost it the ability to stop there (canStopBefore, tau = 0, this tick's capability
     * `brakingFor(agent)`) and safe passage is not confirmed. Safe passage is confirmed when its passage window (plan()'s earliest arrival at the region start and at
     * its end) does not overlap the window of any vehicle on the other side that is not yet past the region, with plan()'s overlap test; a vehicle the existing rules
     * hold behind this side (its side owns the region, or plan() prefers it) is no opposing traffic. C-PC1a (ruling, 2026-12-02): nor is a vehicle behind this one on its
     * route path, one whose route reaches this vehicle's current position before reaching the region start (the same lane behind it, or a predecessor lane that leads to
     * it): in centred traffic it cannot reach the region start before this vehicle (`follows`). Released as soon as safe passage is confirmed. blocked, preferred,
     * the 1b-AF/AG ranking and U9 are not changed. Returns { held, memory }: held Map(agent id -> Set(region id)) for this step, memory for the next step start.
     * Only the nearest section ahead of each region id is decided (review M-1): room() and the packer hold at that section, so a hold decided on a later section of the
     * same id can never land on a nearer line it cannot meet.
     * Review M-2, intended and conservative: the opposing set is wider than plan()'s candidates. It has no LOOKAHEAD, it counts a vehicle on the other side that `blocked`
     * already holds, and its windows use free acceleration (earliestArrival). So a vehicle can keep waiting on a rival that is itself held, provided that rival is on another
     * approach: C-PC1a removes the one rival that waits on this vehicle itself, its own follower on a shared route path (at a diverge, the vehicle bound for the other branch
     * queued behind it). Before C-PC1a that follower's free window (which ignores its leader) overlapped for ever while it queued behind the held vehicle: a stall (the
     * mountain parking diverge in the rain, where one free step from rest costs a motorcycle its stop at the line). The memory has no horizon of its own: a region stays in it
     * while a hold or this hysteresis constrains the vehicle and is dropped once passage is confirmed or the vehicle is past its start. No other deadlock was found (the 2300
     * matrix, 144 runs); aligning it with plan()'s candidate set would be a new rule.
     */
    hysteresis(previous, owners, entries, agents, dt, brakingFor) {
      const held = new Map(), memory = new Map();
      const add = (map, agentId, id) => { if (!map.has(agentId)) map.set(agentId, new Set()); map.get(agentId).add(id); };
      const windowOf = (agent, start, end) => ({ eta: earliestArrival(Math.max(0, start - agent.position), agent.speed, agent.cruise, agent.profile.acceleration),
        clear: earliestArrival(Math.max(0, end - agent.position), agent.speed, agent.cruise, agent.profile.acceleration) });
      // C-PC1a: whether `other` follows `agent` on a shared route path before `other`'s region start `regionStart`. `agent`'s current position is matched by lane or
      // movement in every part of its route that holds it (both parts at a seam), and `other` follows when its route holds the same place behind its own position, at or
      // before the region start (its route reaches this vehicle's current position first)
      const placesOf = agent => agent.route.parts.filter(({ offset, end }) => agent.position >= offset - tolerance && agent.position <= end + tolerance).map(({ segment, offset }) =>
        ({ key: segment.location.lane_id !== undefined ? `lane:${segment.location.lane_id}` : segment.location.movement_id !== undefined ? `movement:${segment.location.movement_id}` : null,
          along: agent.position - offset })).filter(({ key }) => key !== null);
      const follows = (places, other, regionStart) => other.route.parts.some(({ segment: { location }, offset }) => places.some(({ key, along }) => {
        if (key !== (location.lane_id !== undefined ? `lane:${location.lane_id}` : `movement:${location.movement_id}`)) return false;
        const at = offset + along;
        return other.position < at && at <= regionStart + tolerance;
      }));
      for (const agent of agents) {
        const before = previous?.get(agent.id);
        const nearest = new Set(); // review M-1: only the nearest section ahead of each region id is decided, the one room() holds at (`held` is keyed by id)
        for (const { id, side, start, end, types } of regionsFor(agent.route)) {
          if (agent.position > start + tolerance || (types && !types.has(agent.type))) continue; // inside or past: no line ahead
          if (nearest.has(id)) continue;
          nearest.add(id);
          if (holdsAt(owners, entries, agent, id, side)) { // the existing rules hold it: it is constrained by this region
            add(memory, agent.id, id);
            continue;
          }
          if (!before?.has(id)) continue;
          const own = windowOf(agent, start, end);
          const favoured = owners.get(id) === side || entries?.preferred.get(id) === side;
          let places; // C-PC1a: this vehicle's place on its route, computed once when a rival is found
          const opposed = !favoured && agents.some(other => other !== agent && regionsFor(other.route).some(region => region.id === id && region.side !== side &&
            (!region.types || region.types.has(other.type)) && other.position < region.end - tolerance && (({ eta, clear }) =>
              own.eta < clear + dt && eta < own.clear + dt)(windowOf(other, region.start, region.end)) && !follows(places ??= placesOf(agent), other, region.start)));
          if (!opposed) continue; // safe passage confirmed: released
          add(memory, agent.id, id);
          const capability = brakingFor(agent);
          const next = Math.min(agent.cruise, agent.speed + agent.profile.acceleration * dt);
          const distance = start - agent.position;
          if (canStopBefore(distance, agent.speed, capability, dt, 0, tolerance) && !canStopBefore(distance - next * dt, next, capability, dt, 0, tolerance)) add(held, agent.id, id);
        }
      }
      return { held, memory };
    },

    protectsPlacement(agent, rear, front) {
      return regionsFor(agent.route).some(({ start, end, types }) =>
        (!types || types.has(agent.type)) && front > start + tolerance && rear < end - tolerance);
    },

    plan(owners, agents, dt, canClear, brakingFor) {
      nativeForecast?.reset();
      const candidates = new Map();
      const blocked = new Map();
      const committed = brakingPriority.size ? new Map() : null;
      const receivingStops = [];
      for (const agent of agents) {
        const { route, type, position, speed, cruise, profile } = agent;
        for (const { id, side, start, end, types } of regionsFor(route)) {
          if (position > start + tolerance || (types && !types.has(type))) continue;
          const distance = Math.max(0, start - position);
          if (receivingGuard.has(id)) {
            const nextSpeed = Math.max(speed, Math.min(cruise, speed + profile.acceleration * dt));
            const braking = brakingFor(agent, true);
            const stoppingHorizon = nextSpeed * dt + nextSpeed ** 2 / (2 * braking);
            if (distance <= stoppingHorizon + tolerance && !canClear(agent, end - position)) receivingStops.push({ id, agent });
          }
          if (committed && brakingPriority.has(id) && !owners.has(id) && speed > tolerance) {
            const braking = brakingFor(agent);
            // The opposing path already yielding may brake at the next step.
            // Its residual room must be compared to stopping distance without adding a reaction step.
            if (distance < speed ** 2 / (2 * braking) - tolerance) {
              if (!committed.has(id)) committed.set(id, []);
              const entries = committed.get(id);
              if (!entries[side] || distance < entries[side].distance) entries[side] = { agent, distance, exit: end - position };
            }
          }
          if (nativeForecast) {
            nativeForecast.add(agent, id, side, owners.get(id), distance, end - position);
            continue;
          }
          const eta = earliestArrival(distance, speed, cruise, profile.acceleration);
          if (eta > Math.max(dt, LOOKAHEAD_S)) continue;
          if (!candidates.has(id)) candidates.set(id, []);
          const paths = candidates.get(id);
          const candidate = paths[side] ??= { waiting: [] };
          const owner = owners.get(id);
          // An opponent held by current occupancy still counts as approaching demand.
          if (owner !== undefined && owner !== side) continue;
          if (!canClear(agent, end - position)) {
            candidate.waiting.push(agent.id);
            continue;
          }
          const clear = earliestArrival(end - position, speed, cruise, profile.acceleration);
          if (!candidate.ready || eta < candidate.ready.eta) candidate.ready = { eta, clear };
        }
      }
      const result = nativeForecast?.finish(dt, canClear) ?? { preferred: new Map(), blocked };
      const { preferred } = result;
      for (const [id, [firstSide, secondSide]] of candidates) {
        if (!firstSide || !secondSide) continue;
        for (const side of [firstSide, secondSide]) {
          for (const agentId of side.waiting) {
            if (!blocked.has(agentId)) blocked.set(agentId, new Set());
            blocked.get(agentId).add(id);
          }
        }
        const { ready: first } = firstSide;
        const { ready: second } = secondSide;
        if (!owners.has(id) && first && second && first.eta < second.clear + dt && second.eta < first.clear + dt) {
          preferred.set(id, first.eta <= second.eta + dt ? 0 : 1);
        }
      }
      if (committed) for (const [id, entries] of committed) {
        const side = preferred.get(id);
        if (side === undefined || entries[side]) continue;
        const rival = entries[1 - side];
        if (rival && canClear(rival.agent, rival.exit)) preferred.set(id, 1 - side);
      }
      for (const { id, agent } of receivingStops) {
        if (!result.blocked.has(agent.id)) result.blocked.set(agent.id, new Set());
        result.blocked.get(agent.id).add(id);
      }
      return result;
    },

    // `info`, when given, receives the id of the region that holds the vehicle (`info.id`): the contact operand's instance (Task 7C). A centre
    // already past the region's start has no line ahead of it (G27 1b U9; see the merge guard's roomAhead): in every state the legacy model can
    // reach it owns the region, so this changes nothing there. That holds for a vehicle already driving, not for an admission request (`info.admission`): it is not an owner yet,
    // and a centre inside a region that an opposing side owns still has the region's start as its line (room 0 blocks the admission instead of reserve throwing).
    room(owners, entries, agent, position, horizon, info) {
      for (const { id, side, start, end, types } of regionsFor(agent.route)) {
        if (start > position + horizon) break;
        if (position >= end - tolerance || (ranks !== null && !info?.admission && position > start + tolerance) || (types && !types.has(agent.type))) continue; // off: a centre already inside has no line ahead
        // 1b-AF: an owner that took the region by overrunning does not hold a vehicle that ranks better than it
        if (holdsAt(owners, entries, agent, id, side)) {
          if (info) info.id = id;
          return Math.max(0, start - position);
        }
      }
      return Infinity;
    },

    /**
     * Keeps every crossed region occupied for the whole tick. Legacy (`off` omitted): an opposing owner throws. G27 1b U9 / Ruling 1b-AF in "off"
     * (`off = { overrun, rebuild, handovers }`): the tick-start rebuild, and a vehicle already inside at the start of the tick (`before` past the
     * start), tolerate the opposing owner; an opposing owner that took the region by overrunning is displaced by a better-ranked vehicle, and a worse
     * ranked overrunner does not take it; a vehicle whose step overran takes the path side from an ordinary owner (the id goes on `off.handovers`) and
     * the other approach yields under its existing rule; any other conflict still throws.
     */
    reserve(owners, agent, before, after, off) {
      for (const { id, side, start, end, types } of regionsFor(agent.route)) {
        if (after <= start + tolerance) break;
        if (before >= end - tolerance || (types && !types.has(agent.type))) continue;
        const mine = rankOf(id, agent);
        if (owners.has(id) && owners.get(id) !== side) {
          const ownerRank = ownerRankOf(owners, id);
          // C-AF1 (review I-8): only an owner that took the region by overrunning is displaced by rank; any other co-entry throws below (Step 3e)
          if (ownerOverran(owners, id) && mine < ownerRank) {
            setOwner(owners, id, side, mine, off?.overrun === true, agent.id);
            off.handovers?.push(id);
            continue;
          }
          if (off && (off.rebuild || before > start + tolerance)) continue;
          requireValid(off?.overrun === true, `Opposing paths inside path conflict ${id}`);
          if (ownerRank !== undefined && mine >= ownerRank) continue; // outranked by the owner
          setOwner(owners, id, side, mine, true, agent.id);
          off.handovers?.push(id);
          continue;
        }
        if (!owners.has(id)) setOwner(owners, id, side, off ? mine : Infinity, off?.overrun === true || off?.keep === true, agent.id);
        else owners.set(id, side);
      }
    },
  };
}
