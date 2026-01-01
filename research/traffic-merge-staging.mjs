import { sweptAnkengFootprints, hasSweptOverlap } from "./ankeng-drop-hold.mjs";
import { ARTICULATED_TYPE, screenArticulatedEnvelope } from "./articulated-merge-geometry.mjs";
import { leaderBrakingSpeed } from "./corridor-leader-braking.mjs";
import { corridorVehicleAcceleration, corridorVehicleBraking, corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const BIN_M = 0.25;
const ACTIVATION_M = 50;
const CRUISE_MPS = 12;
const ARRIVAL_WINDOW_S = 45;
const STAGING_FORECAST_S = 6;
const SHARE_DEBT_THRESHOLD = 0.75;

export function screenStaging(map, { approach_lane_ids: approaches, target_lane_id: target }, clearance, types, drawbars) {
  requireValid(approaches.length === 2, "Expected a two-approach merge");
  const routeFor = compileRoutes(map);
  const routes = approaches.map(lane => routeFor([lane, target]));
  const seams = routes.map(route => route.transitions[0].entry);
  const modeledTypes = types ?? ["car"];
  const shapes = modeledTypes.map(corridorVehicleFootprint);
  const maxHalf = Math.max(...shapes.map(({ length_m }) => length_m / 2));
  const firstBin = Math.floor((-ACTIVATION_M - maxHalf) / BIN_M);
  const lastBin = Math.ceil((maxHalf + clearance) / BIN_M);
  const screenPair = (waiting, waitingShape, ownerShape) => {
    const owner = 1 - waiting;
    const waitingRoute = routes[waiting], ownerRoute = routes[owner];
    const waitingSeam = seams[waiting], ownerSeam = seams[owner];
    let holdBins = Math.ceil(ACTIVATION_M / BIN_M);
    return Array.from({ length: lastBin - firstBin + 1 }, (_, i) => {
      const ownerCenter = ownerSeam + (firstBin + i) * BIN_M;
      const forwardSweep = sweptAnkengFootprints(ownerRoute, ownerShape, ownerCenter);
      const clear = bins => !hasSweptOverlap(forwardSweep,
        sweptAnkengFootprints(waitingRoute, waitingShape, 0, waitingSeam - bins * BIN_M - waitingShape.length_m / 2));
      requireValid(clear(holdBins), `Nonmonotonic staging envelope on ${approaches[waiting]}`);
      while (holdBins > 1 && clear(holdBins - 1)) holdBins--;
      return holdBins * BIN_M;
    });
  };
  const pairs = approaches.map((_, side) => shapes.map((waitingShape, waitingIndex) => shapes.map((ownerShape, ownerIndex) => {
    const rigid = screenPair(side, waitingShape, ownerShape);
    const waitingType = modeledTypes[waitingIndex], ownerType = modeledTypes[ownerIndex];
    if (!drawbars || waitingType !== ARTICULATED_TYPE && ownerType !== ARTICULATED_TYPE) return rigid;
    const ownerPositions = rigid.map((_, index) => seams[1 - side] + (firstBin + index) * BIN_M);
    const articulated = screenArticulatedEnvelope(routes[side], routes[1 - side], waitingType, ownerType,
      [null, ...drawbars], ownerPositions);
    return rigid.map((hold, index) => Math.max(hold, articulated[index]));
  })));
  const table = pairs.map(side => side.flat().reduce((maximum, row) => row.map((value, i) => Math.max(value, maximum[i]))));
  return { approaches, target, clearance, seams, firstBin, lastBin, table, bin_m: BIN_M, activation_m: ACTIVATION_M,
    ...(types && { types, pairs }) };
}

export function createMergeStaging(screen, step, mode,
  { paceCrossApproach = false, recordHandoffs = false, typedEnvelope = false, guardOutletGap = false, forecastStage = false,
    cruiseSpeed = CRUISE_MPS, fixedEnvelope = false } = {}) {
  requireValid(Number.isFinite(cruiseSpeed) && cruiseSpeed > 0, "Expected a positive staging speed bound");
  const { approaches, target, clearance, seams, firstBin, lastBin, table, types, pairs } = screen;
  const profiles = new Map((types ?? ["car"]).map((type, index) => [type, {
    index, half: corridorVehicleFootprint(type).length_m / 2, braking: corridorVehicleBraking(type),
    acceleration: corridorVehicleAcceleration(type), gap: corridorVehicleSpacing(type).gap_m,
  }]));
  const fixedHolds = typedEnvelope ? pairs.map(side => side.map(ownerWidths => Math.max(...ownerWidths.map(row => row[0])))) : null;
  const fixedHold = (side, profile) => fixedHolds?.[side][profile.index] ?? table[side][0];
  const balancing = mode === "moving-oldest" || mode === "moving-pressure";
  const measuredShare = mode === "moving-ready-measured-share";
  const sharePolicy = measuredShare || mode === "moving-ready-equal-share";
  const readiness = sharePolicy || ["moving-ready", "moving-ready-bounded", "moving-ready-grant", "moving-ready-stage"].includes(mode);
  const readyGrant = readiness && mode !== "moving-ready-stage";
  const readyStage = readiness && mode !== "moving-ready-grant";
  const bounded = sharePolicy || mode === "moving-ready-bounded";
  const canFollow = balancing || readiness || mode === "moving-with-following";
  const bypasses = [0, 0];
  const seenArrivals = new Set();
  const arrivalTicks = [[], []];
  let shareDebt = 0;
  let owner, lastSide;
  let maxAdvance = 0, capsIssued = 0, pacedSteps = 0;
  const ownerChanges = [], waiting = new Map();
  const speed = agent => Math.hypot(...agent.velocity_mps);
  const stopSpeed = (gap, b) => leaderBrakingSpeed(Math.max(0, gap), 0, b, b, step, step);

  const crossHold = (side, profile, leadProfile, leadCenter) => {
    const bin = Math.min(lastBin, Math.max(firstBin, Math.floor(leadCenter / BIN_M)));
    const envelope = (typedEnvelope ? pairs[side][profile.index][leadProfile.index] : table[side])[bin - firstBin];
    const rearOnOutlet = Math.max(0, leadCenter - leadProfile.half);
    return guardOutletGap ? Math.max(envelope, profile.gap - rearOnOutlet) : envelope;
  };
  const readyTime = (distance, v, acceleration) => {
    distance = Math.max(0, distance);
    v = Math.min(cruiseSpeed, v);
    const timeToCruise = (cruiseSpeed - v) / acceleration;
    const distanceToCruise = (v + cruiseSpeed) * timeToCruise / 2;
    if (distance >= distanceToCruise) return timeToCruise + (distance - distanceToCruise) / cruiseSpeed;
    return distance === 0 ? 0 : 2 * distance / (v + Math.sqrt(v ** 2 + 2 * acceleration * distance));
  };
  const arrivalTime = row => readyTime(-row.center - row.profile.half, speed(row.agent), row.profile.acceleration);
  const stagedArrivalTime = (row, leader) => {
    let front = row.center + row.profile.half;
    let velocity = speed(row.agent);
    let leadCenter = leader.center;
    let leadSpeed = speed(leader.agent);
    const release = leader.profile.half + clearance;
    // The forecast ranks stages. The real controller still uses the observed
    // owner position, braking reach and the screened footprint on every tick.
    for (let i = 0; i * step < STAGING_FORECAST_S && leadCenter < release; i++) {
      let cap;
      if (row.side === leader.side) {
        const gap = Math.max(0, leadCenter - leader.profile.half - front - row.profile.gap);
        cap = Math.min(stopSpeed(-BIN_M - front, row.profile.braking),
          leaderBrakingSpeed(gap, leadSpeed, row.profile.braking, leader.profile.braking, step, step));
      } else {
        cap = stopSpeed(-crossHold(row.side, row.profile, leader.profile, leadCenter) - front, row.profile.braking);
      }
      velocity = Math.min(cruiseSpeed, velocity + row.profile.acceleration * step, cap);
      front += velocity * step;
      leadSpeed = Math.min(cruiseSpeed, leadSpeed + leader.profile.acceleration * step);
      leadCenter += leadSpeed * step;
    }
    return leadCenter < release ? arrivalTime(row) : readyTime(-front, velocity, row.profile.acceleration);
  };

  return {
    actions(agents, tick) {
      const bySide = approaches.map((lane, side) => agents.filter(agent => agent.lane_id === lane)
        .map(agent => ({ agent, side, center: agent.s_m - seams[side], profile: profiles.get(agent.type) }))
        .sort((a, b) => b.center - a.center));
      const near = row => row !== undefined && row.center + row.profile.half >= -ACTIVATION_M;
      for (const rows of bySide) for (const row of rows) {
        const { agent, side } = row;
        if (measuredShare && !seenArrivals.has(agent.id)) {
          seenArrivals.add(agent.id);
          arrivalTicks[side].push(tick);
        }
        if (agent.id !== owner?.id && near(row) && !waiting.has(agent.id)) {
          waiting.set(agent.id, { tick, approach: agent.lane_id });
        }
      }
      if (owner) {
        const active = agents.find(agent => agent.id === owner.id);
        if (!active || (active.lane_id === target && active.s_m >= owner.profile.half + clearance) ||
            ![...approaches, target].includes(active.lane_id)) {
          lastSide = owner.side;
          owner = undefined;
        } else {
          owner.center = active.lane_id === target ? active.s_m : active.s_m - seams[owner.side];
          owner.speed = speed(active);
        }
      }
      if (!owner) {
        const candidates = bySide.flatMap(rows => near(rows[0]) ? [rows[0]] : []);
        const committed = ({ agent, side, center, profile }) => {
          const staticGap = -fixedHold(side, profile) - center - profile.half;
          // A staged car can need the turn before it crosses the static line.
          return staticGap < -1e-7 || stopSpeed(staticGap, profile.braking) < speed(agent) - profile.braking * step - 1e-7;
        };
        const eta = ({ agent, center, profile }) => -(center + profile.half) / Math.max(2, speed(agent));
        const wait = ({ agent }) => (tick - (waiting.get(agent.id)?.tick ?? tick)) * step;
        const pressure = ({ side, center }) => bySide[side].reduce((sum, row) =>
          row.center < center && waiting.has(row.agent.id) ? sum + wait(row) : sum, 0);
        const score = row => wait(row) - eta(row) + (mode === "moving-pressure" ? pressure(row) : 0);
        const owed = row => {
          if (bounded && bypasses[row.side] >= 2) return 2;
          const debt = row.side === 0 ? shareDebt : -shareDebt;
          return Number(sharePolicy && debt >= SHARE_DEBT_THRESHOLD);
        };
        const compareReady = (a, b) => owed(b) - owed(a) || arrivalTime(a) - arrivalTime(b);
        const compare = (a, b) => (readyGrant ? compareReady(a, b) : balancing ? score(b) - score(a) : 0) ||
          Number(a.side === lastSide) - Number(b.side === lastSide) || eta(a) - eta(b) || a.side - b.side;
        candidates.sort((a, b) => Number(committed(b)) - Number(committed(a)) || compare(a, b));
        const next = candidates[0];
        if (next) {
          const rival = bySide[1 - next.side][0];
          const follower = bySide[next.side][1];
          const rivalNear = near(rival);
          const followerNear = near(follower);
          bypasses[next.side] = 0;
          bypasses[1 - next.side] = rivalNear ? bypasses[1 - next.side] + 1 : 0;
          let mainShare = 0.5;
          if (measuredShare) {
            const [mainArrivals, rampArrivals] = arrivalTicks.map(ticks =>
              ticks.filter(arrival => (tick - arrival) * step <= ARRIVAL_WINDOW_S).length);
            const total = mainArrivals + rampArrivals;
            if (total >= 4) mainShare = Math.min(0.75, Math.max(0.25, mainArrivals / total));
          }
          // Only charge grants that had a competing lead inside the decision zone.
          if (sharePolicy && rivalNear) shareDebt += mainShare - Number(next.side === 0);
          let following = canFollow && (!rivalNear ||
            followerNear && (readyStage ? compareReady(follower, rival) < 0 : balancing && score(follower) > score(rival)));
          if (forecastStage && canFollow && readyStage && rivalNear && followerNear) {
            const stageOrder = owed(rival) - owed(follower) || stagedArrivalTime(follower, next) - stagedArrivalTime(rival, next);
            if (stageOrder) following = stageOrder < 0;
          }
          owner = { id: next.agent.id, side: next.side, center: next.center, following, speed: speed(next.agent), profile: next.profile };
          ownerChanges.push({ id: owner.id, approach: approaches[owner.side], tick,
            wait_to_grant_s: wait(next), ...(balancing && { stage_approach: approaches[following ? owner.side : 1 - owner.side] }),
            ...(readiness && { stage_approach: approaches[following ? owner.side : 1 - owner.side],
              rival_bypasses: bypasses[1 - owner.side], committed: committed(next), free_eta_s: arrivalTime(next) }),
            ...(sharePolicy && { competing: rivalNear, target_main_share: mainShare, main_share_debt: shareDebt }),
            ...(recordHandoffs && { front_to_seam_m: -next.center - next.profile.half, speed_mps: owner.speed }),
            ...(types && { type: next.agent.type }) });
          waiting.delete(owner.id);
        }
      }
      const caps = [];
      const stagingSide = !owner || fixedEnvelope || mode === "static" ? -1 : owner.following ? owner.side : 1 - owner.side;
      const stagingLead = bySide[stagingSide]?.find(({ agent }) => agent.id !== owner.id)?.agent;
      for (const rows of bySide) for (const { agent, side, center, profile } of rows) {
        if (agent.id === owner?.id) continue;
        // On the same approach, longitudinal following controls spacing. Keep
        // its staged vehicle before the seam until it takes sole ownership.
        const initialHold = fixedHold(side, profile);
        const hold = agent !== stagingLead ? initialHold : owner.following ? BIN_M :
          crossHold(side, profile, owner.profile, owner.center);
        const gap = -hold - center - profile.half;
        requireValid(gap >= -1e-7, `Staging envelope retreated behind ${agent.id} by ${-gap} m at tick ${tick}, owner ${owner?.id}`);
        const currentSpeed = speed(agent);
        const minimumSpeed = Math.max(0, currentSpeed - profile.braking * step);
        let cap = stopSpeed(gap, profile.braking);
        requireValid(cap >= minimumSpeed - 1e-7, `Staging cap exceeded braking reach for ${agent.id} at tick ${tick}`);
        if (paceCrossApproach && agent === stagingLead && !owner.following && owner.speed >= 1) {
          const timeToRelease = (owner.profile.half + clearance - owner.center) / owner.speed;
          if (timeToRelease > step && timeToRelease <= 4) {
            const remaining = -center - profile.half - BIN_M;
            const timed = Math.max(minimumSpeed, remaining / timeToRelease);
            if (timed < cap && timed < currentSpeed + 0.25) {
              cap = timed;
              pacedSteps++;
            }
          }
        }
        if (cap < cruiseSpeed) {
          capsIssued++;
          caps.push({ agent_id: agent.id, max_speed_mps: cap });
        }
        maxAdvance = Math.max(maxAdvance, center + profile.half + initialHold);
      }
      return caps;
    },
    result: tick => ({ caps_issued: capsIssued, max_advance_past_static_m: maxAdvance, grants: ownerChanges,
      ...(recordHandoffs && { paced_steps: pacedSteps }),
      ungranted: Array.from(waiting, ([id, row]) => ({ id, approach: row.approach, observed_wait_s: (tick - row.tick) * step })) }),
  };
}
