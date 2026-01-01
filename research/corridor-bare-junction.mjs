import { canStopBefore, stationarySafeSpeed } from "./corridor-longitudinal.mjs";
import { leaderBrakingSpeed } from "./corridor-leader-braking.mjs";
import { footprintsOverlap, sweptPlanarFootprints } from "./planar-footprints.mjs";
import { poseAt } from "./route-geometry.mjs";

/**
 * G27 1b Task 7C, rulings 1b-AM, 1b-AP, 1b-AQ ("off" only): a bare junction is a lane (the exit) that two or more approach lanes feed directly, where nothing controls the seam: no
 * merge zone, no signal, sign, conflict or priority rule, no path conflict (a movement that carries none of these is only geometry). Everything is decided from the step-start
 * snapshot, one map for JS and C++ alike (both take it as an upper bound on the free speed), so the result does not depend on the order the vehicles are listed or processed in.
 *
 * Contenders: the vehicles whose next seam ahead is this exit and whose front is within their braking reach of it (two steps of travel, the capability stopping distance and the standstill gap that the hold line keeps before the seam, so a vehicle that
 * joins is still stoppable and stays so while it is capped). A vehicle that cannot enter (a failure that stops it short of the seam, a road incident, a
 * closed exit) is no contender: it holds nobody until it occupies the exit, and then its body holds them (R-4). A zero-speed vehicle that can start stays a contender.
 *
 * Who goes first (1b-AP). `canStopBefore` (capability braking, tau = 0) is asked of every contender of the seam:
 *  - exactly one cannot stop any more: it goes first, and every still-stoppable contender of another approach, the comparator winner included, brakes early;
 *  - several cannot stop: ruling 1b-AG's comparator (the earliest request tick, then the lower id) picks one priority among them;
 *  - none: the comparator picks the winner among all contenders (1b-AM).
 * Amended 2026-12-03 (user decision, option B, "judge by clearance"; bare seams outside U1's shared strips): the order is verified against each body's swept clearance, not the
 * seam line: an approach goes first only if every contender of the other approaches can stop clear of its bodies' swept path (corner poses included) or passes clear of them in
 * time while braking at capability; among the verified approaches the 1b-AG comparator picks; a yielder that would hit brakes at capability; if no order is verified, every
 * contender brakes at capability. The three cases above are the original ruling, kept for the record (see the plan below).
 * Contenders of the priority vehicle's approach follow their leader and are not capped. A contender of another approach that can still stop is capped at stationarySafeSpeed to the seam; one
 * that cannot gets no cap (the physical solver applies, and the overrun or contact is recorded as it happens).
 *
 * How long the hold lasts (1b-AQ). A vehicle of another approach that is already inside the exit (its front past the seam) is an occupant: it holds every contender of the other approaches
 * until its REAR has passed the seam by at least the contender's standstill gap (`profile.gap`, the gap car-following already keeps). No new number. A held contender stops where car-following
 * would stop it behind that body: the standstill gap before the occupant's rear, or before the seam while the priority vehicle has not entered yet (it falls back to the seam itself when it
 * can no longer stop in time for the gap line).
 *
 * The follower follows the priority vehicle's step-start predicted sweep (R-3): `sweeps` lists each priority vehicle that holds another approach, and the world writes its predicted swept
 * interval into the step's occupancy before anything moves, so a held vehicle sees the same leader whichever vehicle is processed first, in either backend.
 *
 * `agents` carry `route`, `position`, `speed`, `cruise`, `profile`, `tick`, `originalRequestTick`; `brakingFor(agent)` is the capability braking. `options.covered(target)` is true for a lane a merge
 * zone controls, `options.bare(transition)` whether the seam has no rule of its own (default: no movement), `options.cannotEnter(agent, transition)` the R-4 exclusion. `options.junction(transition)` whether the seam's next lane has two or more feeders (I4), `options.leaderOf(agent, horizon)` the step-start leader `{ raw, id, preferred }` within `horizon` of the agent's front, `preferred` the agent's preferred braking (I5). Returns `{ caps, sweeps }`: the speed caps by agent id and the priority vehicles `{ agent, entry }` whose predicted sweep the held vehicles follow.
 */
// F2 round 6 (M4), the thresholds: SHARED_STEP_M (the strip's search step; the boundary is then exact by bisection, so it only bounds how narrow a gap in a strip can be
// missed: behavioural numerics, inventory), PASS_STEPS (passesClear's computation horizon, 60 s at 0.1 s: past it the order is "unknown", not verified; inventory),
// PASS_SAMPLE_M (the instants between two step ends at which passesClear tests the bodies: a sampling of a continuous sweep, inventory)
const STATIC_BACKS = new WeakMap(), SHARED_STRIPS = new WeakMap(), SHARED_STEP_M = 0.25, PASS_STEPS = 600, PASS_SAMPLE_M = 0.25;
// F2 round 7: clearBack's step back from the seam (the sampling resolution of the strip and pass tests)
const CLEAR_STEP_M = 0.25;

/** Diagnostics only (never read by the plan): how often a short stop was accepted or rejected for a later body, and how often a passesClear run hit its horizon. */
export const BARE_JUNCTION_COUNTERS = { shortAccepted: 0, shortRejected: 0, passHorizon: 0, clearBackCalls: 0, clearBackSearches: 0, passRuns: 0, passSteps: 0, releaseSteps: 0, standoffSteps: 0 };

export function bareJunctionPlan(agents, dt, tolerance, brakingFor, { covered = () => false, bare = transition => transition.movementId === undefined,
  cannotEnter = () => false, junction = () => true, leaderOf = () => undefined } = {}) {
  const groups = new Map();
  const group = lane => groups.get(lane) ?? groups.set(lane, { contenders: [], occupants: [], approaching: [] }).get(lane);
  for (const agent of agents) {
    if (agent.laneChange || agent.waitingArea?.transfer) continue;
    const front = agent.position + agent.profile.length / 2, rear = agent.position - agent.profile.length / 2;
    const next = Math.min(agent.cruise, agent.speed + agent.profile.acceleration * dt);
    const braking = brakingFor(agent);
    const reach = 2 * next * dt + next ** 2 / (2 * braking); // two steps of travel and the capability stopping distance; the hold line's own distance is added per exit below
    const { transitions, laneIds, parts } = agent.route;
    for (const [index, transition] of transitions.entries()) {
      if (transition.movementId !== undefined && !bare(transition) || covered(transition.nextLane)) continue;
      // F2 round 6 (I4): a seam into a lane that only one lane feeds is a link, not a junction: the vehicle looks past it to its next junction seam, so the reach is measured
      // along the route (`options.junction(transition)`: two or more lanes feed the next lane)
      if (!junction(transition)) continue;
      // the approach lane that ends at this seam (how far back the hold line lies is known once the other approaches of the exit are)
      const lane = parts.find(part => part.segment.location.lane_id === laneIds[index] && part.end >= transition.entry - tolerance);
      const seam = seamOf(agent.route, transition, tolerance);
      if (front > seam + tolerance) { // inside the exit: an occupant while its rear is near the seam
        group(transition.nextLane).occupants.push({ agent, approach: laneIds[index], clearance: rear - seam, entry: seam,
          ...(lane && { segment: lane.segment, laneStart: lane.offset }) });
        continue;
      }
      if (cannotEnter(agent, transition)) break;
      // every body whose next seam this is (1b-AP amended: the bodies still to come), with its distance along its route
      group(transition.nextLane).approaching.push({ agent, approach: laneIds[index], distance: Math.max(0, seam - front), braking });
      // F2 round 6 (I4): the reach is measured along the route, not clipped to the approach lane: on a short final approach lane a vehicle becomes a contender while it can
      // still yield, wherever its front is (the hold line may then lie on a predecessor lane; clearBack searches there)
      if (!lane) break;
      group(transition.nextLane).contenders.push({ agent, approach: laneIds[index], distance: Math.max(0, seam - front), entry: seam, braking, reach,
        segment: lane.segment, laneStart: lane.offset });
      break; // only the next seam ahead is a contender
    }
  }
  const caps = new Map(), sweeps = [];
  const stoppable = (row, distance) => canStopBefore(distance, row.agent.speed, row.braking, dt, 0, tolerance);
  // F2 (round 3): the hold line also keeps the held body clear of the other body's swept path. The engine's pose is a polyline (a body lies along the span that holds its centre),
  // so at a perpendicular seam a body that has just turned into the exit reaches up to half its length back past the seam, into the end of the other approach; and two approaches
  // that meet at an acute angle are closer than a body width for some distance before the seam. `clearBack` is the least distance before the seam at which the held body's front
  // keeps its whole footprint (stopped there, on its approach lane) clear of every footprint the other body takes on its path from `from` until the hold ends (its rear a standstill
  // gap past the seam, 1b-AQ); swept per span as sweptPlanarFootprints does, corner poses included. The hold line is the larger of that distance and the 1-D one (the standstill gap,
  // 1b-AQ), and a contender joins at its braking reach of that line (the reach the ruling states: travel, stopping distance and the hold line's distance before the seam). Who goes
  // first and who yields is decided exactly as before (canStopBefore the seam, ruling 1b-AP and the 1b-AG comparator among the contenders).
  // F2 round 4: a held contender's line also clears the whole swept corridor of the approach it yields to (`staticBack`: that approach's lane from its start), not only the
  // body holding it now. The priority vehicle's same-approach followers follow their leader uncapped and go before the held contender as well; a line drawn against the
  // current body alone is passed by the time the follower becomes the priority, and the held contender then falls back to the seam inside the follower's swept corner.
  const shapeOf = agent => ({ length_m: agent.profile.length, width_m: agent.profile.width });
  // F2 round 6 (I4): the search runs back along the held body's route onto its predecessor lanes (to its route start), not only over the approach lane. `until` (default:
  // the other body's hold end) set equal to `from` gives the clearance from the other body standing still at `from`
  const holdEnd = (row, other) => Math.min(other.agent.route.length, other.entry + other.agent.profile.length / 2 + row.agent.profile.gap);
  // F2 round 6 (M5): memoised for the step (one plan call): the same pair and interval is asked by the hold lines, the verification and the caps
  const clearBacks = new Map();
  const clearBack = (row, other, from, until = holdEnd(row, other)) => {
    const key = `${row.agent.id}@${row.entry}|${other.agent.id}@${other.entry}|${from}|${until}`;
    BARE_JUNCTION_COUNTERS.clearBackCalls++;
    if (!clearBacks.has(key)) clearBacks.set(key, searchClearBack(row, other, from, until));
    return clearBacks.get(key);
  };
  const searchClearBack = (row, other, from, until) => {
    BARE_JUNCTION_COUNTERS.clearBackSearches++;
    if (from > until || from === until && until === holdEnd(row, other)) return 0; // the other body has already left the part of its path that matters
    const path = sweptPlanarFootprints(other.agent.route, shapeOf(other.agent), { start_s_m: Math.max(0, Math.min(from, until)), end_s_m: until });
    const own = row.agent.profile.length / 2;
    const hits = back => {
      const centre = row.entry - back - own;
      if (centre < 0) return false;
      const body = sweptPlanarFootprints(row.agent.route, shapeOf(row.agent), { start_s_m: centre, end_s_m: centre });
      return body.some(a => path.some(b => footprintsOverlap(a, b)));
    };
    if (!hits(0)) return 0;
    // F2 round 7 (I4 fix): the zone is the overlap that starts at the seam. The search first steps back from the seam (CLEAR_STEP_M) to the first clear sample `clear`;
    // a second, upstream overlap (two routes that split from one lane and meet again at this seam overlap where they split) lies beyond it and never sets the line: that
    // region is the diverge projection's. The boundary is then bisected as before (the approach lane first; only a zone that reaches the lane's start is searched further
    // back, onto the predecessor lanes, to the route start) on the seam's zone alone (samples at or beyond `clear` count as clear), so a zone with no upstream overlap gives
    // the same line, bit for bit. Resolution: a clear gap shorter than CLEAR_STEP_M between the seam's zone and an upstream one can be stepped over (the line then lies
    // behind the upstream one, the conservative side).
    const top = Math.max(0, row.entry - own);
    let clear = Infinity;
    for (let back = CLEAR_STEP_M; back < top + CLEAR_STEP_M; back += CLEAR_STEP_M) if (!hits(Math.min(back, top))) { clear = Math.min(back, top); break; }
    const zone = back => back < clear && hits(back);
    let low = 0, high = Math.max(0, row.entry - row.laneStart);
    if (zone(high)) [low, high] = [high, Math.max(high, top)];
    if (zone(high)) return high;
    for (let iteration = 0; iteration < 40; iteration++) {
      const middle = (low + high) / 2;
      if (zone(middle)) low = middle; else high = middle;
    }
    return high;
  };
  // the static part (the other approach's whole lane): a pure function of the two approach segments, the path the other body takes from its approach's start until the hold
  // ends (its lanes, connectors and movements, and that end, clamped to its route), and the two bodies; cached on the held body's approach segment. F2 round 6 (I1): the key
  // names that whole path. Two exits fed by the same approaches (a weave, or a junction of bare movements) give the other body different paths from the same approach lane,
  // and a key without them returned whichever value was computed first, so the hold line depended on the run's history (a fork or a restore diverged).
  const pathKey = (body, from, until) => {
    const { parts, transitions } = body.agent.route;
    return [...parts.filter(part => part.end > from && part.offset < until).map(part => part.segment.location.lane_id),
      ...transitions.filter(transition => transition.entry > from && transition.entry < until).map(transition => `@${transition.movementId ?? ""}`), until - from].join(">");
  };
  const staticBack = (row, other) => {
    const until = holdEnd(row, other);
    const key = `${pathKey(other, other.laneStart, until)}|${other.entry - other.laneStart}|${pathKey(row, 0, row.entry)}|` +
      `${row.agent.profile.length},${row.agent.profile.width},${row.agent.profile.gap}|${other.agent.profile.length},${other.agent.profile.width}`;
    const cache = STATIC_BACKS.get(row.segment) ?? STATIC_BACKS.set(row.segment, new Map()).get(row.segment);
    if (!cache.has(key)) cache.set(key, clearBack(row, other, other.laneStart));
    return cache.get(key);
  };
  for (const entry of groups.values()) { // a contender joins at its braking reach of its hold line
    const all = entry.contenders;
    // F2 round 7 (join-fix, found by the round-6 I5 probe): the hold line is also drawn against an occupant of another approach (1b-AQ: the static corridor of its approach, and its swept
    // path from where it is now). Drawn against the contenders alone, a slow contender whose rival had just entered the exit left the contender set (its reach, two steps
    // of creeping and a short stopping distance, fell below the 1-D gap), ran uncapped past its hold line and was hit by the occupant's turned body
    entry.contenders = all.filter(row => {
      const holders = entry.occupants.filter(other => other.segment && other.approach !== row.approach && other.clearance < row.agent.profile.gap - tolerance);
      const backs = [...all.filter(other => other.approach !== row.approach).map(other => staticBack(row, other)),
        ...holders.map(other => Math.max(staticBack(row, other), clearBack(row, other, other.agent.position)))];
      return row.distance <= row.reach + Math.max(row.agent.profile.gap, ...backs);
    });
  }
  // U1 (user ruling 2026-12-03, "order decides"; a supplement to 1b-AP): two approaches share a travel strip when the swept strips of their bodies overlap before the seam
  // over at least the shorter body's length. `sharedLength(row, other)` is how far back from the seam the centreline of row's approach stays closer to the centreline of
  // other's approach than half the sum of the two body widths (the two strips overlap there: bodies at those stations cannot be side by side), sampled every 0.25 m along
  // row's approach. On a shared strip the bodies are in line, not crossing: the actual longitudinal order decides (the body nearer the seam keeps priority, the other
  // follows it, and does not take priority because it cannot stop). Where the strips do not overlap that far (a perpendicular seam: half the width sum, under a body length)
  // 1b-AP applies as before. A pure function of the two approach segments and the two bodies, cached on the segment.
  // F2 round 6 (M4): the boundary is exact (the samples every SHARED_STEP_M find the first sample out of the strip; a bisection between it and the last sample in it then
  // finds the boundary to within the tolerance, where the sampled value alone fell short by up to SHARED_STEP_M), and the strip is not cut at the approach lane's start: row's
  // centreline is followed back along its route (its predecessor lanes, to the route start) and compared with other's whole centreline up to its seam (its approach lane and
  // the lanes before it). Cached on row's segment by both paths (pathKey) and the width sum.
  const sharedLength = (row, other) => {
    const reach = (row.agent.profile.width + other.agent.profile.width) / 2;
    const key = `${pathKey(other, 0, other.entry)}|${pathKey(row, 0, row.entry)}|${reach}`;
    const cache = SHARED_STRIPS.get(row.segment) ?? SHARED_STRIPS.set(row.segment, new Map()).get(row.segment);
    if (cache.has(key)) return cache.get(key);
    const pieces = other.agent.route.parts.filter(part => part.offset < other.entry - tolerance).flatMap(({ segment }) =>
      segment.spans.map(({ start, direction, offset, end }) => [start[0], start[1], start[0] + direction[0] * (end - offset), start[1] + direction[1] * (end - offset)]));
    const inside = back => {
      const [x, y] = poseAt(row.agent.route, Math.max(0, row.entry - back), 0).position_m;
      let nearest = Infinity;
      for (const [ax, ay, bx, by] of pieces) {
        const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
        const t = length > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
        nearest = Math.min(nearest, Math.hypot(x - ax - t * dx, y - ay - t * dy));
      }
      return nearest < reach;
    };
    let shared = 0, back = 0;
    if (inside(0)) {
      for (back = SHARED_STEP_M; back < row.entry && inside(back); back += SHARED_STEP_M) shared = back;
      if (back >= row.entry && inside(row.entry)) shared = row.entry; // the strip runs back to the route start
      else {
        let high = Math.min(back, row.entry);
        for (let iteration = 0; iteration < 40 && high - shared > tolerance; iteration++) {
          const middle = (shared + high) / 2;
          if (inside(middle)) shared = middle; else high = middle;
        }
      }
    }
    cache.set(key, shared);
    return shared;
  };
  const shares = (row, other) => Boolean(row.segment && other.segment) &&
    Math.min(sharedLength(row, other), sharedLength(other, row)) >= Math.min(row.agent.profile.length, other.agent.profile.length);
  const capAt = (row, back, follows = false) => { // `back`: how far before the seam the standstill gap to the holding body ends the hold line
    const line = Math.max(0, row.distance - back);
    if (!follows && !stoppable(row, row.distance)) return; // a vehicle that can no longer stop gets no cap (U1: one that follows on a shared strip is still capped)
    // F2 round 4: a line it can no longer reach is still its target. The cap is the stationary safe speed to the line, which the solver bounds by the capability-braking
    // speed (freeSpeed keeps max(speed - braking dt, cap)), so it brakes at capability and stops as short of the seam as it can, not on the seam (the old fallback, where the
    // swept corner of the body it yields to reaches it)
    caps.set(row.agent.id, Math.min(caps.get(row.agent.id) ?? Infinity, stationarySafeSpeed(line, row.braking, dt, tolerance)));
  };
  // U1: on a shared strip a body follows every body of another approach that is ahead of it there (an occupant, or a contender nearer the seam; a tie by the comparator),
  // on the strip's own axis (the distance to the seam; the strip is where the two approaches are within a body width, so it is nearly straight): while its front is a
  // standstill gap behind the leader's rear, it keeps the car-following room of leader-braking-v1 (the gap to the leader's rear plus the leader's capability stopping
  // distance); while it is not behind (the two bodies side by side on their own lanes, before the strip) it does not enter the strip: its line is the strip's start. It is
  // capped even when it can no longer stop before the seam (it brakes at capability behind the body), and it never takes priority for that.
  const follow = (row, ahead) => {
    const aheadDistance = ahead.distance ?? ahead.entry - ahead.agent.position - ahead.agent.profile.length / 2; // an occupant's front is past the seam (negative)
    const spacing = row.distance - (aheadDistance + ahead.agent.profile.length) - row.agent.profile.gap;
    const room = spacing >= -tolerance ? spacing + ahead.agent.speed ** 2 / (2 * brakingFor(ahead.agent)) : row.distance - sharedLength(row, ahead);
    caps.set(row.agent.id, Math.min(caps.get(row.agent.id) ?? Infinity, stationarySafeSpeed(Math.max(0, room), row.braking, dt, tolerance)));
  };
  const ahead = (a, b) => aheadOnStrip(a, b, tolerance);
  const standoffs = [];
  for (const [exit, { contenders, occupants, approaching }] of groups) {
    const free = [];
    for (const row of contenders) {
      for (const other of contenders) if (other.approach !== row.approach && shares(row, other) && ahead(other, row)) follow(row, other);
      for (const other of occupants) if (other.approach !== row.approach && other.segment && shares(row, other)) follow(row, other);
      // F2 round 6 (M2): the 1b-AQ release is swept as well. The occupant holds the contender while its rear is short of the standstill gap past the seam (1-D, as before) or
      // while its body, where it is now, still reaches the contender's body standing at the seam (clearBack against the occupant standing still: a turned or acute body that
      // lies back over the end of the contender's approach). Released only when both are clear
      const holding = occupants.filter(other => other.approach !== row.approach && (other.clearance < row.agent.profile.gap - tolerance ||
        clearBack(row, other, other.agent.position, other.agent.position) > tolerance));
      // 1b-AQ: held by the occupant, and clear of the occupant's approach (its followers go before this contender too); U1: on a shared strip it follows the occupant (above)
      const crossing = holding.filter(other => !(other.segment && shares(row, other)));
      if (crossing.length) capAt(row, Math.max(...crossing.map(other => Math.max(row.agent.profile.gap - Math.max(0, other.clearance), clearBack(row, other, other.agent.position),
        other.segment ? staticBack(row, other) : 0))));
      if (!holding.length) free.push(row);
    }
    if (new Set(free.map(row => row.approach)).size < 2) continue;
    const inLine = free.every(row => free.every(other => other.approach === row.approach || shares(row, other)));
    if (inLine) { // U1: the body ahead on the shared strip (its followers are capped above)
      const [priority] = free.toSorted((a, b) => ahead(a, b) ? -1 : ahead(b, a) ? 1 : 0);
      sweeps.push({ agent: priority.agent, entry: priority.entry });
      continue;
    }
    // 1b-AP amended 2026-12-03 (user decision, option B, "judge by clearance"; applies outside U1's shared strips). An order is verified before it is released, and whether a
    // body can stop (so whether it can yield) is judged against the other body's swept clearance, not the seam. Approach `a` may go first only if every free contender R of
    // another approach (U1 pairs excepted: they follow), against every free contender O of `a`, either
    //  - can stop (capability braking, tau 0) before its clearance line: the larger of clearBack (its stopped body clear of O's swept path, corner poses included, from where O
    //    is now until O's rear is a standstill gap past the seam) and staticBack (clear of the whole corridor of O's approach, so also of the bodies that follow O); or
    //  - passes clear in time (passesClear): R braking at capability and O (any run between free and following its leader braking at capability, I5) never overlap at
    //    the same instant until O has cleared, and R ends past the seam
    //    (an occupant, which 1b-AQ protects), cleared, or stopped clear of O's corridor; stopped short of the corridor (inside its swept corner) counts only when no other body
    //    of `a` is still to come, since one that is runs uncapped while R is held (1b-AQ) and would hit it.
    // Among the verified approaches 1b-AG's comparator picks the priority (the earliest request tick, then the lower id). Every yielder is capped toward its hold line as
    // before (the standstill gap, the clearance line and the static corridor), also one that can no longer stop before the seam: it brakes at capability when the line is
    // out of reach, as its verification assumed. If no order is verified, every free contender brakes at capability (a cap of 0, which the solver bounds by capability
    // braking) and nobody is released. 1b-AQ's occupancy hold above is unchanged.
    const backs = new Map(), passes = new Map();
    // passesClear: the yielder brakes at capability from this step (v - braking dt, s += v dt, the engine's integration); both bodies are compared at the same instants
    // (each step end, the engine's contact check, and between, every PASS_SAMPLE_M of travel). "clear", a short stop `{ stop, held }` (see above) or false (they touch, or
    // the run is longer than PASS_STEPS steps).
    // F2 round 6 (I5): the released body is not assumed to run free. Nothing caps it at this seam, but it follows its own leader (the body ahead on its route at the step
    // start, `options.leaderOf`, the leader the R-3 sweep prediction stops at). Its position is therefore a band: at most the free run (min(cruise, v + acceleration dt)),
    // at least the run behind that leader braking at capability from its step-start state (the least the leader can travel). The slow bound steps as the solver does
    // (solveLongitudinalReference: min(free, max(v - capability dt, stationarySafeSpeed(room, preferred braking)))), with the room to the leader's rear less the gap and
    // no credit for the leader's own motion: the driver's preferred (comfort) braking, not capability, sets how early it slows, so a bound built on capability braking
    // and leader-braking-v1's credit was faster than the solver (I5 follow-up). Every instant tests the yielder against the whole band,
    // so any trajectory between the bounds is covered, and the released body has cleared only when the slow bound has. With no leader within the distance that can bind
    // before the released body clears, the band is the free run alone (the result is unchanged).
    const passesClear = (row, other) => {
      const key = `${row.agent.id}|${other.agent.id}`;
      if (passes.has(key)) return passes.get(key);
      BARE_JUNCTION_COUNTERS.passRuns++;
      const clearOf = body => body.entry + body.agent.profile.length / 2 + row.agent.profile.gap;
      const sweep = (body, from, to) => sweptPlanarFootprints(body.agent.route, shapeOf(body.agent), { start_s_m: Math.min(from, body.agent.route.length),
        end_s_m: Math.min(to, body.agent.route.length) });
      const { cruise, profile: { gap, acceleration, length } } = other.agent;
      const horizon = clearOf(other) - other.agent.position + cruise ** 2 / (2 * other.braking) + 2 * cruise * dt + gap;
      const lead = leaderOf(other.agent, horizon);
      const leaderAgent = lead && agents.find(agent => agent.id === lead.id);
      const leaderBraking = leaderAgent ? brakingFor(leaderAgent) : Infinity; // a body that is no vehicle (a stop, an incident) stands
      let [leaderRear, leaderSpeed] = lead ? [other.agent.position + length / 2 + lead.raw, leaderAgent?.speed ?? 0] : [Infinity, 0];
      let [yielder, yielderSpeed, released, releasedSpeed, slow, slowSpeed, result] =
        [row.agent.position, row.agent.speed, other.agent.position, other.agent.speed, other.agent.position, other.agent.speed, false];
      for (let step = 0; step < PASS_STEPS; step++) {
        BARE_JUNCTION_COUNTERS.passSteps++;
        const nextYielderSpeed = Math.max(0, yielderSpeed - row.braking * dt);
        const nextReleasedSpeed = Math.min(cruise, releasedSpeed + acceleration * dt);
        let nextSlowSpeed = lead ? Math.min(cruise, slowSpeed + acceleration * dt) : nextReleasedSpeed;
        if (lead) {
          const room = leaderRear - gap - (slow + length / 2);
          // F2 round 7 (item 2): the solver's moving-leader term as well (leaderBrakingSpeed: the time headway plus the leader's braking credit, as leader-braking-v1
          // applies it to a moving leader). The bound takes the smaller of the two terms with the band's leader (braking at capability from its step-start state, so no
          // faster than the real one; leaderBrakingSpeed grows with the leader's speed and the room) and the body's largest headway: so it stays a lower bound of the
          // solver whether the leader moves or stands. Without it a body following a slowly moving leader ran slower than the bound (grid classes B and C)
          const preferred = lead.preferred ?? other.braking;
          const following = lead.headway > 0 ? leaderBrakingSpeed(Math.max(0, room), leaderSpeed, Math.max(Number.isFinite(leaderBraking) ? leaderBraking : 0,
            leaderAgent?.profile.braking ?? 0), preferred, dt, lead.headway) : Infinity;
          nextSlowSpeed = Math.min(nextSlowSpeed, Math.max(0, slowSpeed - other.braking * dt, Math.min(stationarySafeSpeed(Math.max(0, room), preferred, dt, tolerance), following)));
          leaderSpeed = Number.isFinite(leaderBraking) ? Math.max(0, leaderSpeed - leaderBraking * dt) : 0;
          leaderRear += leaderSpeed * dt;
        }
        const [nextYielder, nextReleased, nextSlow] = [yielder + nextYielderSpeed * dt, released + nextReleasedSpeed * dt, slow + nextSlowSpeed * dt];
        // the two bodies at the same instants: the step end (the engine's contact check) and between, so that no crossing slips through a step
        const parts = Math.max(1, Math.ceil(Math.max(nextYielder - yielder, nextReleased - released) / PASS_SAMPLE_M));
        let touched = false;
        for (let part = 1; part <= parts && !touched; part++) {
          const a = sweep(row, yielder + (nextYielder - yielder) * part / parts, yielder + (nextYielder - yielder) * part / parts);
          const b = sweep(other, slow + (nextSlow - slow) * part / parts, released + (nextReleased - released) * part / parts);
          touched = a.some(x => b.some(y => footprintsOverlap(x, y)));
        }
        if (touched) break;
        const frozen = nextYielderSpeed <= tolerance && nextSlowSpeed <= tolerance && leaderSpeed <= tolerance && nextSlow === slow;
        [yielder, yielderSpeed, released, releasedSpeed, slow, slowSpeed] = [nextYielder, nextYielderSpeed, nextReleased, nextReleasedSpeed, nextSlow, nextSlowSpeed];
        if (slow < clearOf(other)) {
          if (frozen) break; // the yielder, the released body's slow bound and its leader all stand: the released body never clears (not verified)
          continue;
        }
        if (yielder >= clearOf(row)) { result = "clear"; break; }
        if (yielderSpeed <= tolerance) { // stopped: inside the exit (an occupant: 1b-AQ holds the released approach's later bodies), clear of that approach's whole corridor,
          // or short of it ("short": safe against this body only; `stop` and `held`, the steps until the released body has cleared, decide whether a later body is safe)
          const front = yielder + row.agent.profile.length / 2;
          result = front > row.entry + tolerance || row.entry - front >= staticBack(row, other) - tolerance ? "clear" : { stop: yielder, held: step + 1 };
          break;
        }
        // F2 round 6 (M4): the horizon is a computation bound, not a rule. A run still undecided after PASS_STEPS steps (60 s at 0.1 s) is "unknown", which is not verified
        // (false), and it is counted
        if (step === PASS_STEPS - 1) BARE_JUNCTION_COUNTERS.passHorizon++;
      }
      passes.set(key, result);
      return result;
    };
    const lineVs = (row, other) => {
      const key = `${row.agent.id}|${other.agent.id}`;
      if (!backs.has(key)) backs.set(key, clearBack(row, other, other.agent.position));
      return backs.get(key);
    };
    // a yielder that would stop short of the released approach's corridor (inside its swept corner, before the seam) is safe only when no other body of that approach that
    // is still to come could reach it: one that could would go uncapped while the yielder is held (1b-AQ) and run into it
    // F2 round 6 (C1): a body whose front is already past its clearance line (a line distance below -tolerance) is inside the other body's swept zone; it cannot "stop
    // before" that line, however slowly it moves (canStopBefore would answer true for a negative distance at a speed under one step of capability braking). Only a body at
    // or behind the line (its stopped footprint wholly clear) is asked canStopBefore; one inside falls through to passesClear
    const stopsClear = (row, line) => line >= -tolerance && stoppable(row, Math.max(0, line));
    // F2 round 6 (I4): "still to come" is bounded by a derived horizon instead of any distance. A later body F of the released approach is safe when, running at its free
    // speed for the whole hold (until the released body has cleared, `held` steps), it can still stop (capability, tau 0) before the line at which a body on that approach
    // keeps clear of the yielder standing at its stop (clearBack against the stationary yielder); then, when the hold ends, the next decision holds F for the yielder
    const laterSafe = (other, row, { stop, held }) => approaching.every(body => body.approach !== other.approach || free.some(entry => entry.agent === body.agent) ||
      canStopBefore(body.distance - body.agent.cruise * held * dt - clearBack(other, row, stop, stop), body.agent.cruise, body.braking, dt, 0, tolerance));
    const verified = approach => free.every(row => row.approach === approach || free.every(other => {
      if (other.approach !== approach || shares(row, other) || stopsClear(row, row.distance - Math.max(lineVs(row, other), staticBack(row, other)))) return true;
      const pass = passesClear(row, other);
      if (typeof pass !== "object" || !pass) return pass === "clear";
      const safe = laterSafe(other, row, pass);
      BARE_JUNCTION_COUNTERS[safe ? "shortAccepted" : "shortRejected"]++;
      return safe;
    }));
    const candidates = free.filter(row => verified(row.approach));
    if (!candidates.length) { // neither order is safe: everyone brakes at capability
      // C1 supplement to 1b-AP amended (2026-12-03, user decision (a), "release one, others stationary"). Bodies inside each other's clearance zones first brake at
      // capability (the caps below). Once every other free contender stands, exactly one body is released, and only one whose continuous swept path (corner poses
      // included) from where it is to clearance (its rear a standstill gap past the seam, 1b-AQ's release) touches none of the other bodies of the group where they stand
      // now (the contenders, free or held, and the occupants); several: the 1b-AG comparator. The others stay capped (cap 0); its followers do not inherit the release
      // (they are contenders like any other and stay held). Stateless: while the released body moves the others stand, so it alone stays eligible until it is an occupant
      // (1b-AQ then holds the others, and the next decision re-verifies). If every free contender stands and none has a safe path, the group is a stand-off: nothing moves
      // and the world records one merge_standoff for the episode (`standoffs`, by exit lane and the ids).
      const still = row => row.agent.speed <= tolerance;
      const bodyAt = (agent, from, to) => sweptPlanarFootprints(agent.route, shapeOf(agent), { start_s_m: from, end_s_m: Math.min(agent.route.length, to) });
      const safePath = row => {
        const path = bodyAt(row.agent, row.agent.position, row.entry + row.agent.profile.length / 2 + row.agent.profile.gap);
        return [...contenders, ...occupants].every(other => other.agent === row.agent || (() => {
          const body = bodyAt(other.agent, other.agent.position, other.agent.position);
          return !path.some(a => body.some(b => footprintsOverlap(a, b)));
        })());
      };
      const releasable = free.filter(row => free.every(other => other === row || still(other)) && safePath(row));
      const [released] = releasable.toSorted((a, b) => compareRequestOrder(a.agent, b.agent));
      for (const row of free) if (row !== released) capAt(row, row.distance, true);
      if (released) {
        BARE_JUNCTION_COUNTERS.releaseSteps++;
        sweeps.push({ agent: released.agent, entry: released.entry });
      } else if (free.every(still)) {
        BARE_JUNCTION_COUNTERS.standoffSteps++;
        standoffs.push({ lane_id: exit, agent_ids: free.map(row => row.agent.id).sort() });
      }
      continue;
    }
    const [priority] = candidates.toSorted((a, b) => compareRequestOrder(a.agent, b.agent));
    // every yielder is capped, also one that can no longer stop before the seam: its verification assumed capability braking (rule 3, a body that would hit brakes).
    // F2 round 6 (M3): in a mixed group a contender that shares a strip with the priority (U1) is no yielder of it: it car-follows the body ahead on the strip (follow,
    // above), and is not capped at the clearance line or the static corridor
    for (const row of free) if (row.approach !== priority.approach && !shares(row, priority)) capAt(row, Math.max(row.agent.profile.gap, clearBack(row, priority, priority.agent.position),
      staticBack(row, priority)), true);
    sweeps.push({ agent: priority.agent, entry: priority.entry });
  }
  return { caps, sweeps, standoffs };
}

/**
 * The seam of a bare junction on a route: where the approaches become one lane, the exit lane's start. For a seam with no movement that is the transition itself. A bare
 * movement (geometry only, ruling 1b-AM) is a path from the approach lane's end to the exit lane's start, and two movements into one exit may start laterally apart and
 * converge along their length (a freeway lane drop, three lanes into one): their bodies first meet inside the movements, at the geometric conflict point, and they are in
 * one lane, where car-following links them, only at the exit's start. User decision 2026-12-05 (option A): converging bare movements that overlap before the exit's
 * start form a U1 shared strip, where the order on the strip decides, and the seam is the exit's start; 1b-AG still decides wherever there is no shared strip. So the
 * plan measures the seam at the exit lane's start: the hold lines (clearBack, staticBack) and U1's shared strip are then searched back from it over the movement, so
 * they begin at the conflict point, where the two swept envelopes first overlap; the verification (passesClear) and 1b-AQ's release run until the released body's
 * rear is a standstill gap into the exit lane, where the leader link takes over. Before, the seam was the movement's start, where such paths are still apart: every
 * line was 0, the hold ended on the movement's first metres, and the bodies met further on with no rule and no leader between them (freeway/exit-queued: model
 * contacts at x 627-648, 27-48 m into the 60 m movements).
 */
export function seamOf(route, transition, tolerance) {
  if (transition.movementId === undefined) return transition.entry;
  const exit = route.parts.find(part => part.segment.location.lane_id === transition.nextLane && part.offset >= transition.entry - tolerance);
  return exit ? exit.offset : transition.entry;
}

/**
 * U1's longitudinal order on a shared strip: whether contender `a` is ahead of `b` (nearer the seam). F2 round 6 (M1): a strict weak order. The old tie (|a - b| <=
 * tolerance, then the request order) was not transitive (a ~ b and b ~ c with a and c apart made a cycle with the ids); the distance is rounded to the tolerance first,
 * then the request order breaks a tie.
 */
export function aheadOnStrip(a, b, tolerance) {
  const rankA = Math.round(a.distance / tolerance), rankB = Math.round(b.distance / tolerance);
  return rankA < rankB || rankA === rankB && compareRequestOrder(a.agent, b.agent) < 0;
}

/** Ruling 1b-AG with no nomination: the earliest request tick, then the lower id (the comparator of the merge guard and the tick-start rebuild, never the processing order). */
export function compareRequestOrder(a, b) {
  return (a.originalRequestTick ?? a.tick) - (b.originalRequestTick ?? b.tick) || (a.id < b.id ? -1 : Number(a.id !== b.id));
}
