// C-MZ1 MZ-2: envelopes (spec docs/superpowers/specs/2026-12-02-g27-1b-merge-zone-arbitration-design.md, sections 3, 4.1, 4.2; rev-4 firm points of the coordinator).
// REV 5 (spec 4.2, 19.6): RETIRED AS A GATE. The bracketed shadow (shadowBracket, the rest-snap branches, the possible-leader set, `corners`), Lemma L and mu no longer
// gate anything: tier 2 is the engine lookahead (corridor-merge-lookahead.mjs). The code and its tests stay as the record of why (A14 at 2cbb559). Tier 1 keeps the robust
// envelopes (robustEnvelope). A14 is now lookahead equality (corridor-merge-lookahead.mjs measureLookaheadCorpus).
// Pure and engine-independent, not wired into the engine.
//
// Conventions: a body's position is its CENTRE on its compiled route (corridor-world `agent.position`); fronts are centre + length / 2. Steps k = 0..K; index 0 is the
// snapshot. Every result is frozen. Arithmetic is IEEE basic operations and the JS reference solver (corridor-longitudinal `advanceLongitudinalReference`, rev-4 point:
// "use the JS reference solveLongitudinal in the shadow, not the native backend, unless a parity test is cited"; A4 already holds the backends equal frame by frame, but
// that is not cited here, so the reference is used).
//
// 1. Robust envelope [lo_k, hi_k] (spec 4.2, tier 1), `robustEnvelope`:
//    - lo: the capability-braking rollout, v <- max(0, min(cruise, v - b dt)), x <- x + v dt (semi-implicit, as the solver). The min with cruise is the solver's own floor:
//      freeSpeed >= min(cruise, v - b dt), so a body above its cruise can drop to cruise faster than b (spec 4.1 states the bound without it; the corpus never has v > cruise).
//      Guard b <= 0 (spec 3): the rollout coasts, v <- min(cruise, v) (no grip: no braking and no acceleration).
//    - hi: the free rollout v <- min(max(v, cruise), v + a dt), capped at k = 0 by the known caps (max(v - b dt, cap), the solver's own cap form); an action line Y(lambda)
//      bounds the front (hi_k <= max(lambda, lo_k)); Y_B and B have hi = lo (cap 0 at capability).
//    It bounds every behaviour the solver allows (4.1), except an I-5 contact stop (itself a contact) and the queue-start response (not in the arbitration's scope).
//
// 2. Shadow rollout (spec 4.2 rev 3, tier 2), `shadowRollout`: the engine's own per-agent longitudinal law (corridor-world `advance`, "off") evaluated step by step on a
//    cloned frozen state, for the feature set of the merge corpus:
//      freeSpeed = min(cruise, v + a dt, max(v - b dt, min(external cap, action cap))); horizon = freeSpeed dt + freeSpeed^2 / (2 b_pref);
//      followingHorizon = horizon + freeSpeed (headway - dt); spacing = the occupancy leader's interval.from - front - gap (corridor-world `roomAhead`, step-start rows);
//      a step-start row is a moving leader (speed, braking): leaderBrakingSpeed with the body's headway inside the solver; stoppingRoom = moving ? Infinity : room;
//      contactRoom = raw + the moving leader's one-step braking travel; REST_SNAP_MPS; kernel mode 1 (no teleport); limit = route end; despawn at the route end.
//    - Action caps: Y(line) is the closed-loop cap stationarySafeSpeed(line - front, b) while the centre is on the approach (the oracle's LINE control), Y_B / B cap 0,
//      released (sticky) at the first step start at which every predecessor has cleared (rear >= its seam + gap) or is gone; a `forever` hold is never released.
//    - External caps and gate lines are a zero-order hold of the snapshot's values (a change is a locked-input change, spec 4.2 "Input locks").
//    - BRACKET (rev-4 firm point): a leader OUTSIDE the component enters at its robust lo (capability braking) in the "lo" rollout and at its robust hi (free rollout) in
//      the "hi" rollout. lo^K = hi^K exactly when no outside body is ever the nearest leader of a component body in either rollout (`bracketed` reports which bodies
//      were). The bracket is a bound only if the law is monotone in its leader (`leaderMonotonicity` checks it empirically; it is NOT monotone at a leader at exact rest:
//      see that function).
//    - shadowRollout does not model (each reads state the snapshot does not lock; A14 measures them): signal / flashing-yellow / yield approach limits, crossing
//      preview (walkers), sight (visibility), gates, merge-guard rooms, lane changes, filtering, path conflicts, incidents, the queue-start response, opening factors.
//      shadowBracket (rev 4.1) takes the time-varying ones from its caller: `limits` (the signal plan stepped, sight at the predicted pose) and `gates` (a crosswalk a
//      walker may hold, bracketed per side), plus the queue-start response and opening factors via lawStep; the containment fixtures (corridor-merge-containment
//      LIMITER_FIXTURES) show each at 0 violations with a failing negative control. Merge-guard rooms, lane changes, filtering, path conflicts and incidents stay out:
//      a caller must not use the shadow where these act (tier-2 plans there are input-locked or not offered).
//    - The world appends each body's in-step row [old rear, new front] (no speed: a static obstacle to later bodies) as it moves (Gauss-Seidel). The shadow is Jacobi by
//      default (step-start rows only: spec 5.7 (4), "in-step rows of involved bodies are invisible to their component", an MZ-6 change). `order` replays the world's
//      Gauss-Seidel order instead; A14 uses it to attribute deviations.
// 3. H13 margin mu (rev 4, 4.2): `separationMargin` is MU = 1e-6 m (a numerical guard: bisection, the overlap boundary, backend floats) for pairs on DIFFERENT lanes and 0
//    on the same lane (on one lane rest-snap leaves exactly the standstill gap, on the overlap boundary; car-following keeps same-lane pairs apart).
import { advanceLongitudinalReference, asksStartResponse, stationarySafeSpeed } from "./corridor-longitudinal.mjs";
import { REST_SNAP_MPS, leaderBrakingSpeed, openingAccelerationFactor } from "./corridor-leader-braking.mjs";
import { routePartAt, visitRouteSections } from "./route-geometry.mjs";

const TOLERANCE = 1e-8; // corridor-world TOLERANCE
const LINE_CAP_TOLERANCE = 1e-9; // the oracle's LINE control (corridor-merge-oracle playMember)
const KERNEL_NO_TELEPORT = 1; // advanceLongitudinalVehicle mode 1 ("off", R22)
export const K_MAX_SECONDS = 30; // spec 3, heuristic H3
const byCodeUnit = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const freeze = values => Object.freeze(Array.from(values));

function checkDt(dt) {
  if (!(Number.isFinite(dt) && dt > 0)) throw new RangeError(`C-MZ1 envelope: invalid dt ${dt}`);
}
function checkSteps(K) {
  if (!Number.isSafeInteger(K) || K < 0) throw new RangeError(`C-MZ1 envelope: invalid horizon ${K}`);
}

/** One step of the capability-braking rollout (robust lo): v <- max(0, min(cruise, v - b dt)); b <= 0 coasts (min(cruise, v)). */
export function brakingStep(speed, capability, cruise, dt) {
  return Math.max(0, Math.min(cruise, capability > 0 ? speed - capability * dt : speed));
}
/** One step of the free rollout (robust hi): v <- min(max(v, cruise), v + a dt), and at k = 0 the known cap in the solver's form max(v - b dt, cap). */
export function freeStep(speed, acceleration, cruise, dt, cap = Infinity, capability = 0) {
  const free = Math.min(Math.max(speed, cruise), speed + Math.max(0, acceleration) * dt);
  return cap === Infinity ? free : Math.min(free, Math.max(speed - Math.max(0, capability) * dt, cap));
}

/**
 * Robust envelope [lo_k, hi_k] of FRONT positions, k = 0..K (spec 4.2, tier 1). `action` is { kind: "P" } (default), { kind: "Y", line } (a front position), { kind: "Y_B" }
 * or { kind: "B" }; `cap` the known external cap at k = 0. Returns { lo, hi, loSpeed, hiSpeed } (frozen arrays of length K + 1).
 */
export function robustEnvelope({ front, speed, capability, acceleration, cruise, cap = Infinity, action = { kind: "P" }, K, dt }) {
  checkDt(dt);
  checkSteps(K);
  if (![front, speed, cruise, acceleration].every(Number.isFinite) || Number.isNaN(capability) || speed < 0) throw new RangeError("C-MZ1 envelope: invalid body state");
  const kind = action?.kind ?? "P";
  if (!["P", "Y", "Y_B", "B"].includes(kind)) throw new TypeError(`C-MZ1 envelope: unknown action ${kind}`);
  if (kind === "Y" && Number.isNaN(action.line)) throw new RangeError("C-MZ1 envelope: Y needs a line");
  const lo = [front], hi = [front], loSpeed = [speed], hiSpeed = [speed];
  for (let k = 0; k < K; k++) {
    const vLo = brakingStep(loSpeed[k], capability, cruise, dt);
    loSpeed.push(vLo);
    lo.push(lo[k] + vLo * dt);
  }
  if (kind === "Y_B" || kind === "B") return Object.freeze({ lo: freeze(lo), hi: freeze(lo), loSpeed: freeze(loSpeed), hiSpeed: freeze(loSpeed) });
  for (let k = 0; k < K; k++) {
    const vHi = freeStep(hiSpeed[k], acceleration, cruise, dt, k === 0 ? cap : Infinity, capability);
    hiSpeed.push(vHi);
    hi.push(hi[k] + vHi * dt);
  }
  if (kind === "Y") for (let k = 0; k <= K; k++) hi[k] = Math.max(lo[k], Math.min(hi[k], Math.max(front, action.line)));
  return Object.freeze({ lo: freeze(lo), hi: freeze(hi), loSpeed: freeze(loSpeed), hiSpeed: freeze(hiSpeed) });
}

export const MU = 1e-6; // rev 4, H13

/**
 * H13 (rev 4.1, 4.3): the margin test's boxes: every box of a swept set inflated by the pair's margin on all four sides (length and width: the lateral pose error has the
 * same bound as the longitudinal one, < 1.2e-8 m). Boxes are planar-footprints boxes { x, y, ux, uy, halfLength, halfWidth, radius, ... }; other fields are kept.
 */
export function marginBoxes(boxes, sameLane) {
  const mu = separationMargin(sameLane);
  if (mu === 0) return boxes;
  return Object.freeze(boxes.map(box => Object.freeze({ ...box, halfLength: box.halfLength + mu, halfWidth: box.halfWidth + mu,
    radius: Math.hypot(box.halfLength + mu, box.halfWidth + mu) })));
}

/** H13 (rev 4): the tier-2 margin of a pair: MU on different lanes, 0 on the same lane. */
export function separationMargin(sameLane) {
  if (typeof sameLane !== "boolean") throw new TypeError("separationMargin needs sameLane");
  return sameLane ? 0 : MU;
}

// The occupancy rows of one body at centre x on its route: per route part, [max(start, offset), min(end, part end)] - offset (corridor-world `occupy`), skipping empty rows.
function appendRows(occupied, body, start, end, extra) {
  visitRouteSections(body.route, start, end, ({ offset, end: limit, segment }) => {
    const from = Math.max(start, offset) - offset;
    const until = Math.min(end, limit) - offset;
    if (until <= from) return;
    const row = { id: body.id, from, until, ...extra };
    const rows = occupied.get(segment);
    if (rows) rows.push(row);
    else occupied.set(segment, [row]);
  });
}

// corridor-world `roomAhead` without lateral filtering or credits: the nearest row ahead of `front` on the body's route within `horizon` + gap.
function roomAhead(occupied, body, front, horizon) {
  let room = Infinity, leader = null, raw;
  visitRouteSections(body.route, front, front + horizon + body.gap, ({ offset, segment }) => {
    const rows = occupied.get(segment);
    if (!rows) return;
    for (const row of rows) {
      if (row.id === body.id || offset + row.until < front - TOLERANCE) continue;
      const gap = offset + row.from - front - body.gap;
      if (gap < room) {
        room = gap;
        leader = row;
        raw = offset + row.from - front;
      }
    }
  });
  return { spacing: Math.max(0, room), leader, raw };
}

const BODY_FIELDS = ["position", "speed", "length", "gap", "braking", "capability", "preferredBraking", "acceleration", "cruise"];
function checkBody(body, where) {
  if (typeof body?.id !== "string" || body.id === "") throw new TypeError(`C-MZ1 shadow: ${where} body without an id`);
  if (!body.route?.parts) throw new TypeError(`C-MZ1 shadow: ${body.id} has no compiled route`);
  for (const field of BODY_FIELDS) if (!Number.isFinite(body[field])) throw new RangeError(`C-MZ1 shadow: ${body.id}.${field} is not finite`);
  if (body.speed < 0 || body.length <= 0 || body.preferredBraking <= 0) throw new RangeError(`C-MZ1 shadow: invalid ${body.id}`);
}

/**
 * The shadow rollout of the component `snapshot.bodies` over K steps (see the header), with the leaders in `snapshot.outside` at their robust lo ("lo") or hi ("hi").
 * snapshot = { dt, headway (s, or null: no moving leader), restSnap (default REST_SNAP_MPS), bodies, outside }; a body is { id, route, position (centre), speed, length, gap,
 * braking (its occupancy row's braking_mps2: profile.braking), capability, preferredBraking, acceleration (a * grip), cruise, cap (known external cap, zero-order hold),
 * control?: { kind: "line" | "brake", line (front position, for "line"), seam (route position of its approach end), predecessors: [{ id, seam, gap }], forever?, released? } }.
 * Options: `bracket` "lo" | "hi"; `order` (ids) for the Gauss-Seidel replay; `outsideTrajectories` (Map id -> [{ position, speed } | null per k]) replaces the robust
 * bracket of outside bodies by given (realised) motion (A14 attribution); `cornerWitness` (Map id -> [{ planar, bound } | undefined per k], A14 attribution only) replaces a
 * component body's spacing by the witnessed `bound` and its raw distance by `planar` at the steps the engine's corner clearance (F2 round 7 5a, corridor-world
 * `cornerClearance`) changed them; there, as in the engine since F2 #16, the bound is also a stationary room and the contact room takes no leader travel. The shadow
 * does not model the planar geometry: the witness is the engine's own exported value (corridor-world testCornerClearance).
 * Returns { position, speed (Maps id -> frozen arrays K + 1; NaN from the step it despawns at), releasedAt (Map id -> step or null), leaderOf (Map id -> frozen arrays K of the nearest
 * row's id or null), bracketed (ids of component bodies whose nearest leader was an outside body at some step), steps }.
 */
export function shadowRollout(snapshot, { K, bracket = "lo", order = null, outsideTrajectories = null, cornerWitness = null } = {}) {
  const { dt, headway = null, restSnap = REST_SNAP_MPS } = snapshot;
  checkDt(dt);
  checkSteps(K);
  if (bracket !== "lo" && bracket !== "hi") throw new TypeError(`C-MZ1 shadow: unknown bracket ${bracket}`);
  if (headway !== null && !(headway >= 0)) throw new RangeError(`C-MZ1 shadow: invalid headway ${headway}`);
  const bodies = [...snapshot.bodies].sort((a, b) => byCodeUnit(a.id, b.id));
  const outside = [...(snapshot.outside ?? [])].sort((a, b) => byCodeUnit(a.id, b.id));
  const ids = new Set();
  for (const body of [...bodies, ...outside]) {
    checkBody(body, bodies.includes(body) ? "component" : "outside");
    if (ids.has(body.id)) throw new RangeError(`C-MZ1 shadow: duplicate body ${body.id}`);
    ids.add(body.id);
  }
  const processing = order ? order.filter(id => ids.has(id)) : [...bodies, ...outside].map(body => body.id);
  if (order && new Set(processing).size !== processing.length) throw new RangeError("C-MZ1 shadow: duplicate id in order");
  const byId = new Map([...bodies, ...outside].map(body => [body.id, body]));
  const component = new Set(bodies.map(body => body.id));
  // outside motion: the robust bracket (or the given trajectories), centres per k
  const outsideAt = new Map();
  for (const body of outside) {
    const given = outsideTrajectories?.get(body.id);
    if (given) {
      outsideAt.set(body.id, Array.from({ length: K + 1 }, (_, k) => given[k] ?? null));
      continue;
    }
    const envelope = robustEnvelope({ front: body.position + body.length / 2, speed: body.speed, capability: body.capability, acceleration: body.acceleration,
      cruise: body.cruise, cap: body.cap ?? Infinity, K, dt });
    const fronts = bracket === "lo" ? envelope.lo : envelope.hi, speeds = bracket === "lo" ? envelope.loSpeed : envelope.hiSpeed;
    // an outside body leaves at its route end, as a despawn
    let gone = false;
    outsideAt.set(body.id, fronts.map((front, k) => {
      const position = front - body.length / 2;
      if (gone || (k > 0 && position >= body.route.length)) { gone = true; return null; }
      return { position, speed: speeds[k] };
    }));
  }
  const position = new Map(), speed = new Map(), leaderOf = new Map(), releasedAt = new Map();
  const state = new Map();
  for (const body of bodies) {
    position.set(body.id, [body.position]);
    speed.set(body.id, [body.speed]);
    leaderOf.set(body.id, []);
    state.set(body.id, { position: body.position, speed: body.speed, present: true });
    releasedAt.set(body.id, body.control ? (body.control.released ? 0 : null) : null);
  }
  const bracketed = new Set();
  const where = (id, k) => {
    if (component.has(id)) {
      const current = state.get(id);
      return current.present ? current : null;
    }
    return outsideAt.get(id)?.[k] ?? null;
  };
  for (let k = 0; k < K; k++) {
    // releases at the step start (the oracle's event release, sticky)
    for (const body of bodies) {
      const control = body.control;
      if (!control || releasedAt.get(body.id) !== null || control.forever || !state.get(body.id).present) continue;
      const cleared = control.predecessors.every(({ id, seam, gap }) => {
        const other = where(id, k);
        return other === null || other.position - byId.get(id).length / 2 >= seam + gap;
      });
      if (cleared) releasedAt.set(body.id, k);
    }
    // step-start rows (with leader data), in processing order
    const occupied = new Map();
    for (const id of processing) {
      const current = where(id, k), body = byId.get(id);
      if (!current) continue;
      const half = body.length / 2;
      appendRows(occupied, body, current.position - half, current.position + half, { speed_mps: current.speed, braking_mps2: body.braking });
    }
    const next = new Map();
    for (const id of processing) {
      const body = byId.get(id), half = body.length / 2;
      if (!component.has(id)) {
        // Gauss-Seidel replay: an outside body's in-step row at its processing slot
        const now = where(id, k), then = where(id, k + 1);
        if (order && now) appendRows(occupied, body, now.position - half, (then?.position ?? body.route.length) + half, {});
        continue;
      }
      const current = state.get(id);
      if (!current.present) continue;
      const { speed: v, position: x } = current, b = body.capability, pb = body.preferredBraking;
      let actionCap = Infinity;
      const control = body.control;
      if (control && releasedAt.get(id) === null && routePartAt(body.route, x).offset < control.seam) {
        actionCap = control.kind === "line" ? stationarySafeSpeed(Math.max(0, control.line - (x + half)), b, dt, LINE_CAP_TOLERANCE) : 0;
      }
      const cap = Math.min(body.cap ?? Infinity, actionCap);
      const freeSpeed = Math.min(body.cruise, v + body.acceleration * dt, Math.max(v - b * dt, cap));
      const horizon = freeSpeed * dt + freeSpeed ** 2 / (2 * pb);
      const followingHorizon = headway === null ? horizon : horizon + freeSpeed * (headway - dt);
      const near = roomAhead(occupied, body, x + half, followingHorizon), { leader } = near;
      const witnessed = cornerWitness?.get(id)?.[k];
      const spacing = witnessed ? witnessed.bound : near.spacing, raw = witnessed ? witnessed.planar : near.raw;
      leaderOf.get(id).push(leader?.id ?? null);
      if (leader && !component.has(leader.id)) bracketed.add(id);
      const movingLeader = headway !== null && leader?.braking_mps2 !== undefined ? leader : null;
      const room = spacing;
      // F2 #16 (b798f64): a witnessed (binding) planar clearance is a stationary room with no leader travel, as in corridor-world (cornerRoom = the witnessed bound)
      const stoppingRoom = movingLeader ? (witnessed ? witnessed.bound : Infinity) : room;
      const travel = movingLeader && !witnessed ? Math.max(0, movingLeader.speed_mps - movingLeader.braking_mps2 * dt) * dt : 0;
      const contactRoom = leader && raw !== undefined ? Math.max(0, raw + travel) : Infinity;
      const step = advanceLongitudinalReference(v, freeSpeed, room, stoppingRoom, b, pb, dt, TOLERANCE, Infinity, spacing,
        movingLeader ? movingLeader.speed_mps : 0, movingLeader?.braking_mps2 ?? 0, movingLeader ? headway : 0, x, body.route.length, restSnap, KERNEL_NO_TELEPORT,
        contactRoom);
      next.set(id, { position: step.nextPosition, speed: step.nextSpeed });
      if (order) appendRows(occupied, body, x - half, step.nextPosition + half, {});
    }
    for (const body of bodies) {
      const current = state.get(body.id);
      if (!current.present) {
        position.get(body.id).push(Number.NaN);
        speed.get(body.id).push(Number.NaN);
        continue;
      }
      const moved = next.get(body.id);
      current.position = moved.position;
      current.speed = moved.speed;
      // corridor-world: despawn at the route end (no receiving slots); the body is absent from the next step start on
      if (moved.position >= body.route.length) current.present = false;
      position.get(body.id).push(current.present ? moved.position : Number.NaN);
      speed.get(body.id).push(current.present ? moved.speed : Number.NaN);
    }
  }
  const frozenMap = map => new Map([...map].map(([id, values]) => [id, freeze(values)]));
  return Object.freeze({ position: frozenMap(position), speed: frozenMap(speed), leaderOf: frozenMap(leaderOf), releasedAt, bracketed: freeze([...bracketed].sort(byCodeUnit)),
    steps: K });
}

/**
 * One step of the shadow law (corridor-world `advance` for the merge feature set, "off") for `body` from `state` { position, speed, queue } with ONE candidate leader:
 * `rows` (that body's occupancy rows on segments, { from, until, speed_mps?, braking_mps2? }, or null: no leader), the action cap and the extra free-speed terms `limits`.
 * Optional law terms (the engine's, used by the rollout-level property test and wherever the scene sets them):
 *  - `headwayForSpeed` (corridor-leader-braking compileLowSpeedHeadway), else `headway` (null: no moving leader);
 *  - `opening` (compileOpeningAcceleration policy): acceleration * openingAccelerationFactor(speed, leader speed, gap) when the candidate is within the lookahead and the
 *    body is slower than the policy's full speed (corridor-world openingAccelerationFactors, read at step start);
 *  - `queueStart` ({ delay }: the response plan of the signal-queue mode with eligibility given): a body at exact rest that asks its start response
 *    (corridor-longitudinal asksStartResponse) is held at 0 until `delay` steps after its first ask (the engine's pending readyTick); not asking clears the pending state.
 * Returns { position, speed, queue, leader (id or null) }.
 */
export function lawStep(body, state, rows, { dt, k, headway = null, headwayForSpeed = null, opening = null, queueStart = null, restSnap = REST_SNAP_MPS, actionCap = Infinity,
  limits = Infinity, gateEntry = Infinity, leaderSpeedOverride } = {}) {
  const { speed: v, position: x } = state, b = body.capability, pb = body.preferredBraking, half = body.length / 2;
  const leaderHeadway = body.driverHeadwaySeconds ?? (headwayForSpeed ? headwayForSpeed(v) : headway);
  const occupied = new Map();
  if (rows) for (const row of rows) occupied.set(row.segment, [...(occupied.get(row.segment) ?? []), row]);
  let factor = 1;
  if (opening && v < opening.fullSpeed) {
    const near = roomAhead(occupied, body, x + half, opening.lookahead);
    if (near.leader && near.spacing <= opening.lookahead && Number.isFinite(leaderSpeedOf(near.leader, leaderSpeedOverride))) {
      factor = openingAccelerationFactor(v, leaderSpeedOf(near.leader, leaderSpeedOverride), near.spacing, opening);
    }
  }
  const cap = Math.min(body.cap ?? Infinity, actionCap);
  const freeSpeed = Math.min(body.cruise, v + body.acceleration * factor * dt, limits, Math.max(v - b * dt, cap));
  const horizon = freeSpeed * dt + freeSpeed ** 2 / (2 * pb);
  const followingHorizon = leaderHeadway === null ? horizon : horizon + freeSpeed * (leaderHeadway - dt);
  const { spacing, leader, raw } = roomAhead(occupied, body, x + half, followingHorizon);
  // a closed gate (`gateEntry`: the entry of the gated movement, a front position): corridor-world gateAhead's gap, only within the plain horizon
  const front = x + half;
  const gate = gateEntry + TOLERANCE >= front && gateEntry <= front + horizon ? Math.max(0, gateEntry - front) : Infinity;
  const room = Math.min(spacing, gate);
  const movingLeader = leaderHeadway !== null && leader?.braking_mps2 !== undefined ? leader : null;
  const leaderSpeed = movingLeader ? leaderSpeedOf(movingLeader, leaderSpeedOverride) : 0;
  const stoppingRoom = movingLeader ? gate : room;
  const travel = movingLeader ? Math.max(0, leaderSpeed - movingLeader.braking_mps2 * dt) * dt : 0;
  const contactRoom = Math.min(leader && raw !== undefined ? Math.max(0, raw + travel) : Infinity, gate);
  const step = advanceLongitudinalReference(v, freeSpeed, room, stoppingRoom, b, pb, dt, TOLERANCE, Infinity, spacing, leaderSpeed, movingLeader?.braking_mps2 ?? 0,
    movingLeader ? leaderHeadway : 0, x, body.route.length, restSnap, KERNEL_NO_TELEPORT, contactRoom);
  let queue = null, nextSpeed = step.nextSpeed, nextPosition = step.nextPosition;
  const asked = queueStart !== null && v === 0 && asksStartResponse(step, TOLERANCE);
  if (asked) {
    const ready = state.queue ?? k + queueStart.delay;
    if (k < ready) { queue = ready; nextSpeed = 0; nextPosition = step.heldPosition; }
  }
  return { position: nextPosition, speed: nextSpeed, queue, asked, leader: leader?.id ?? null };
}
const leaderSpeedOf = (row, override) => override === undefined ? row.speed_mps : override;

/** The step-start occupancy rows of one body (a state { position, speed }) on its own route, tagged with the segment (lawStep's `rows`; the possible-leader set). */
export function occupancyRows(body, state, { moving = true } = {}) {
  const rows = [];
  const half = body.length / 2;
  visitRouteSections(body.route, state.position - half, state.position + half, ({ offset, end: limit, segment }) => {
    const from = Math.max(state.position - half, offset) - offset, until = Math.min(state.position + half, limit) - offset;
    if (until <= from) return;
    rows.push({ id: body.id, segment, from, until, ...(moving && { speed_mps: state.speed, braking_mps2: body.braking }) });
  });
  return rows;
}

// the extent [rear, front] of `rows` along `route` (route coordinates), the first route part holding one of them at or after `from`; null when none lies on the route there
function extentOn(route, rows, from) {
  let found = null;
  visitRouteSections(route, from, route.length, ({ offset, segment }) => {
    if (found) return;
    for (const row of rows) if (row.segment === segment && offset + row.until >= from - TOLERANCE) {
      found = { rear: offset + row.from, front: offset + row.until };
      return;
    }
  });
  return found;
}

/**
 * The bracketed shadow, rev 4.1 (spec 4.2 rules 1-2; the coordinator's corrected possible-leader rule): lo^K and hi^K stepped TOGETHER, per step and per body.
 *  - Every other body b has a lo row and a hi row: a component body its own lo^K / hi^K state at the step start (component Jacobi, 5.7 (4)); an outside body its robust lo
 *    and its robust hi, both read at the STEP START. Deviation from rev 4.1's "hi^K read at the step end" (reported): under component Jacobi members read outside bodies'
 *    step-start rows, which the step-start hi bounds; a step-end read is not an upper bound because a row's speed can drop within the step (robust hi under a k = 0 cap;
 *    any leader that brakes): the property test measured up to 3.5 m below the realised follower with the step-end read and none with the step-start read.
 *  - Queue start (the coordinator's widening; not in rev 4.1): the hold depends on when the body first asked, so hi^K also takes the branch without the hold, and lo^K
 *    carries the latest possible pending state. This is NOT enough: a lo^K body that keeps creeping never reaches the exact rest at which the hold starts, while the
 *    realised body snaps to rest and is held (corridor-merge-lemma-l.test.mjs measures the remaining violations; K10: back to the design).
 *  - The possible leaders S_k(i) (corrected rule, rev 4.2 wording pending): every body b whose rows can reach ahead of i (hi rows' front >= i's lo front), EXCEPT b for which
 *    some b' is certainly ahead of i AND certainly behind b: hi(rear_b') < lo(rear_b) and lo(rear_b') > hi(front_i). Bodies whose order relative to i is not fixed stay in.
 *  - lo^K_{k+1}(i) = min over b in S of the law step from lo^K_k(i) with b at its lo; hi^K_{k+1}(i) = max over S (plus no leader when no body is certainly ahead) from
 *    hi^K_k(i) with b at its hi (by next position, then speed). "b at its lo" is b's lowest position at which it is ahead of i on i's route (implementer's reading,
 *    reported): when b's lo is still on its own approach but its hi has entered the shared lane, b at the lane entry (its row starts at the lane's start for every
 *    position in between, so the lo row alone would miss the leader).
 *  - Rule 1 (both rest-snap branches): when b's lo speed is exactly 0 and its hi speed is positive, the step with b is evaluated with b's speed 0 (snap) and > 0
 *    (Number.MIN_VALUE: no snap); lo^K takes the lower, hi^K the higher.
 *  - Controls (release at the step start on each side's own predecessor states), caps, `limits(body, state, k, side)` (time-varying free-speed limiters: the signal
 *    plan stepped, sight bracketed by the caller per side), `gates(body, state, k, side)` (the entry of a closed gated movement, e.g. a crosswalk a walker may hold,
 *    bracketed per side by the caller), and the optional law terms of `lawStep` (snapshot.headwayForSpeed, opening, queueStart).
 *  - `corners` (default false = the literal rev 4.1 rule; true: the implementer's proposal, see the comment at its use): each side's next speed bounded over the box.
 * Returns { lo, hi } each { position, speed (Maps id -> frozen arrays K + 1, NaN once despawned), leaderOf (the chosen candidate per step), releasedAt, bracketed (bodies
 * whose chosen leader was ever outside the component) }, and possibleLeaders (Map id -> per step the sorted ids of S).
 */
export function shadowBracket(snapshot, { K, limits = null, gates = null, outsideTrajectories = null, corners = false } = {}) {
  const { dt, headway = null, restSnap = REST_SNAP_MPS, headwayForSpeed = null, opening = null, queueStart = null } = snapshot;
  checkDt(dt);
  checkSteps(K);
  const bodies = [...snapshot.bodies].sort((a, b) => byCodeUnit(a.id, b.id));
  const outside = [...(snapshot.outside ?? [])].sort((a, b) => byCodeUnit(a.id, b.id));
  const ids = new Set();
  for (const body of [...bodies, ...outside]) {
    checkBody(body, bodies.includes(body) ? "component" : "outside");
    if (ids.has(body.id)) throw new RangeError(`C-MZ1 shadow: duplicate body ${body.id}`);
    ids.add(body.id);
  }
  const byId = new Map([...bodies, ...outside].map(body => [body.id, body]));
  const component = new Set(bodies.map(body => body.id));
  const outsideAt = new Map();
  for (const body of outside) {
    // `outsideTrajectories` (Map id -> { lo, hi }: arrays K + 1 of { position, speed } | null) replaces the robust envelope (the Lemma L property test's leader brackets)
    const given = outsideTrajectories?.get(body.id);
    if (given) {
      outsideAt.set(body.id, { lo: Array.from({ length: K + 1 }, (_, k) => given.lo[k] ?? null), hi: Array.from({ length: K + 1 }, (_, k) => given.hi[k] ?? null) });
      continue;
    }
    const envelope = robustEnvelope({ front: body.position + body.length / 2, speed: body.speed, capability: body.capability, acceleration: body.acceleration,
      cruise: body.cruise, cap: body.cap ?? Infinity, K, dt });
    const side = (fronts, speeds) => {
      let gone = false;
      return fronts.map((front, k) => {
        const position = front - body.length / 2;
        if (gone || (k > 0 && position >= body.route.length)) { gone = true; return null; }
        return { position, speed: speeds[k] };
      });
    };
    outsideAt.set(body.id, { lo: side(envelope.lo, envelope.loSpeed), hi: side(envelope.hi, envelope.hiSpeed) });
  }
  const sides = ["lo", "hi"];
  const result = Object.fromEntries(sides.map(name => [name, { position: new Map(), speed: new Map(), leaderOf: new Map(), releasedAt: new Map(), bracketed: new Set() }]));
  const state = { lo: new Map(), hi: new Map() };
  const possibleLeaders = new Map(bodies.map(body => [body.id, []]));
  for (const body of bodies) for (const name of sides) {
    result[name].position.set(body.id, [body.position]);
    result[name].speed.set(body.id, [body.speed]);
    result[name].leaderOf.set(body.id, []);
    result[name].releasedAt.set(body.id, body.control ? (body.control.released ? 0 : null) : null);
    state[name].set(body.id, { position: body.position, speed: body.speed, present: true, queue: body.queue ?? null });
  }
  // a body's state on a side for reads at step k: component -> its side state at the step start; outside -> robust lo at k, robust hi at k + 1
  const read = (id, name, k) => {
    if (component.has(id)) { const current = state[name].get(id); return current.present ? current : null; }
    return outsideAt.get(id)[name][k] ?? null;
  };
  for (let k = 0; k < K; k++) {
    for (const name of sides) for (const body of bodies) {
      const control = body.control, current = state[name].get(body.id);
      if (!control || result[name].releasedAt.get(body.id) !== null || control.forever || !current.present) continue;
      const startRead = id => component.has(id) ? read(id, name, k) : outsideAt.get(id)[name][k] ?? null;
      if (control.predecessors.every(({ id, seam, gap }) => { const other = startRead(id); return other === null || other.position - byId.get(id).length / 2 >= seam + gap; })) {
        result[name].releasedAt.set(body.id, k);
      }
    }
    // the rows of every body on both sides at this step
    const rows = new Map();
    for (const id of ids) {
      const body = byId.get(id), lo = read(id, "lo", k), hi = read(id, "hi", k);
      rows.set(id, { lo: lo ? occupancyRows(body, lo) : null, hi: hi ? occupancyRows(body, hi) : null, loSpeed: lo?.speed, hiSpeed: hi?.speed, loState: lo, hiState: hi });
    }
    const next = { lo: new Map(), hi: new Map() };
    for (const body of bodies) {
      const half = body.length / 2;
      const lo = state.lo.get(body.id), hi = state.hi.get(body.id);
      if (!lo.present && !hi.present) continue;
      // the possible leaders, along i's route from its lo front
      const frontLo = lo.present ? lo.position + half : hi.position + half, frontHi = hi.present ? hi.position + half : frontLo;
      const extents = [];
      for (const [id, row] of rows) {
        if (id === body.id) continue;
        const eLo = row.lo ? extentOn(body.route, row.lo, frontLo) : null, eHi = row.hi ? extentOn(body.route, row.hi, frontLo) : null;
        if (!eLo && !eHi) continue;
        extents.push({ id, eLo, eHi, certain: eLo !== null && eHi !== null && eLo.rear > frontHi + TOLERANCE });
      }
      const set = extents.filter(candidate => !extents.some(other => other !== candidate && other.certain && other.eHi.rear < (candidate.eLo?.rear ?? -Infinity)))
        .map(candidate => candidate.id).sort(byCodeUnit);
      possibleLeaders.get(body.id).push(Object.freeze(set));
      const anyCertain = extents.some(candidate => candidate.certain);
      for (const name of sides) {
        const current = state[name].get(body.id);
        if (!current.present) continue;
        let actionCap = Infinity;
        const control = body.control;
        if (control && result[name].releasedAt.get(body.id) === null && routePartAt(body.route, current.position).offset < control.seam) {
          actionCap = control.kind === "line" ? stationarySafeSpeed(Math.max(0, control.line - (current.position + half)), body.capability, dt, LINE_CAP_TOLERANCE) : 0;
        }
        const options = { dt, k, headway, headwayForSpeed, opening, queueStart, restSnap, actionCap, limits: limits ? limits(body, current, k, name) : Infinity,
          gateEntry: gates ? gates(body, current, k, name) : Infinity };
        const candidates = [];
        // b at its lo for lo^K: the LOWEST position of b's interval at which it lies ahead of i on i's route. When b's lo is not yet on i's route (still on its own
        // approach) but its hi is, that is the position at which b's front has just entered the shared lane (bisection; b's lo speed): a real b in between already
        // occupies the target lane from its start, which b at its lo would not
        const lowestAhead = id => {
          const row = rows.get(id);
          if (!row.lo || !row.hi) return row.lo;
          const front = current.position + half, other = byId.get(id);
          if (extentOn(body.route, row.lo, front)) return row.lo;
          if (!extentOn(body.route, row.hi, front)) return row.lo;
          let a = row.loState.position, b = row.hiState.position;
          for (let iteration = 0; iteration < 60; iteration++) {
            const m = (a + b) / 2;
            if (extentOn(body.route, occupancyRows(other, { position: m, speed: row.loSpeed }), front)) b = m; else a = m;
          }
          return occupancyRows(other, { position: b, speed: row.loSpeed });
        };
        // `corners` (implementer's PROPOSAL, default off = the literal rev 4.1 rule; K10 finding, reported): the bracket's state is a box [lo, hi] x [v_lo, v_hi], and
        // the law's next speed is non-INCREASING in the own position (less room, a nearer line), so hi^K's speed is taken from lo^K's position with hi^K's speed and
        // lo^K's from hi^K's position with lo^K's speed; the position bound stays at this side's corner. Measured: it removes A14 core's 12 bracket violations (`many`
        // 6+4@8: hi^K ahead but held slower close behind its leader; the real follower, further back with more room, overtakes it by up to 0.0174 m), but the Lemma L
        // property test then fails (low-speed headway / opening: the law is not monotone in the own speed either, up to 4.8e-3 m). Neither reading is a sound bound:
        // the law is not order-preserving on the (position, speed) box, which is a design question (K10)
        const other = state[name === "lo" ? "hi" : "lo"].get(body.id);
        const cornerState = corners && other.present ? { position: other.position, speed: current.speed, queue: current.queue } : null;
        const capAt = position => control && result[name].releasedAt.get(body.id) === null && routePartAt(body.route, position).offset < control.seam ?
          (control.kind === "line" ? stationarySafeSpeed(Math.max(0, control.line - (position + half)), body.capability, dt, LINE_CAP_TOLERANCE) : 0) : Infinity;
        const evaluate = (id, override) => {
          const leaderRows = id === null ? null : name === "lo" ? lowestAhead(id) : rows.get(id)[name];
          const step = lawStep(body, current, leaderRows, { ...options, leaderSpeedOverride: override });
          if (cornerState) {
            const corner = lawStep(body, cornerState, leaderRows, { ...options, actionCap: capAt(cornerState.position), leaderSpeedOverride: override });
            step.cornerSpeed = corner.speed;
          }
          candidates.push({ ...step, via: id });
          // the queue-start hold depends on WHEN the body first asked (stateful): hi^K also takes the branch without the hold (see the header, "queue start")
          if (name === "hi" && queueStart) candidates.push({ ...lawStep(body, current, id === null ? null : rows.get(id).hi, { ...options, queueStart: null,
            leaderSpeedOverride: override }), via: id });
        };
        for (const id of set) {
          const row = rows.get(id);
          if (!row[name]) { evaluate(null); continue; }
          evaluate(id);
          // rule 1: the leader may be at rest or creeping
          if (row.loSpeed === 0 && row.hiSpeed > 0) evaluate(id, name === "lo" ? Number.MIN_VALUE : 0);
        }
        if (!set.length || (name === "hi" && !anyCertain)) evaluate(null);
        let pick = candidates.reduce((best, candidate) => {
          const order = candidate.position - best.position || candidate.speed - best.speed;
          return (name === "lo" ? order < 0 : order > 0) ? candidate : best;
        });
        if (cornerState) {
          const speeds = candidates.flatMap(candidate => [candidate.speed, candidate.cornerSpeed ?? candidate.speed]);
          pick = { ...pick, speed: name === "lo" ? Math.min(...speeds) : Math.max(...speeds) };
        }
        // the queue-start state: lo^K carries the LATEST possible hold (no pending if some branch did not ask: the realised body may ask only later; else the latest
        // ready step); hi^K the chosen branch's (it already includes the branch without the hold)
        if (name === "lo" && queueStart) {
          const pending = candidates.some(candidate => !candidate.asked) ? null : Math.max(...candidates.map(candidate => candidate.queue ?? current.queue ?? -Infinity));
          next[name].set(body.id, { ...pick, queue: pending === -Infinity ? null : pending });
        } else next[name].set(body.id, pick);
        result[name].leaderOf.get(body.id).push(pick.leader);
        if (pick.leader && !component.has(pick.leader)) result[name].bracketed.add(body.id);
      }
    }
    for (const name of sides) for (const body of bodies) {
      const current = state[name].get(body.id);
      if (!current.present) {
        result[name].position.get(body.id).push(Number.NaN);
        result[name].speed.get(body.id).push(Number.NaN);
        if (!result[name].leaderOf.get(body.id)[k]) result[name].leaderOf.get(body.id)[k] = null;
        continue;
      }
      const moved = next[name].get(body.id);
      current.position = moved.position;
      current.speed = moved.speed;
      current.queue = moved.queue;
      if (moved.position >= body.route.length) current.present = false;
      result[name].position.get(body.id).push(current.present ? moved.position : Number.NaN);
      result[name].speed.get(body.id).push(current.present ? moved.speed : Number.NaN);
    }
  }
  const frozenMap = map => new Map([...map].map(([id, values]) => [id, freeze(values)]));
  const finish = side => Object.freeze({ position: frozenMap(side.position), speed: frozenMap(side.speed), leaderOf: frozenMap(side.leaderOf), releasedAt: side.releasedAt,
    bracketed: freeze([...side.bracketed].sort(byCodeUnit)), steps: K });
  return Object.freeze({ lo: finish(result.lo), hi: finish(result.hi), possibleLeaders: frozenMap(possibleLeaders) });
}

/**
 * Empirical leader monotonicity of the solver (rev-4 point: "a faster leader never gives a slower follower"): over a grid of follower speeds, spacings and leader speeds,
 * the next speed of the reference kernel behind a moving leader (`leaderBrakingSpeed` inside it), compared for every pair of leader speeds (and spacings) where the leader is
 * faster (or farther). Returns { checked, violations: [{ speed, spacing, slower, faster, followerSlow, followerFast, kind }] } (frozen). Also compares a moving leader with
 * the same body as a static row (an in-step row has no speed: the follower treats it as a wall), which is the Gauss-Seidel case.
 */
export function leaderMonotonicity({ speeds, spacings, leaderSpeeds, capability = 4, preferredBraking = 4, acceleration, cruise, headway = 1, dt = 0.1,
  restSnap = REST_SNAP_MPS, gap = 1.7 }) {
  const violations = [];
  let checked = 0;
  const next = (v, spacing, leaderSpeed, moving) => {
    const freeSpeed = Math.min(cruise, v + acceleration * dt);
    const room = spacing, stoppingRoom = moving ? Infinity : room;
    const raw = spacing + gap, travel = moving ? Math.max(0, leaderSpeed - capability * dt) * dt : 0;
    return advanceLongitudinalReference(v, freeSpeed, room, stoppingRoom, capability, preferredBraking, dt, TOLERANCE, Infinity, spacing,
      moving ? leaderSpeed : 0, moving ? capability : 0, moving ? headway : 0, 0, Infinity, restSnap, KERNEL_NO_TELEPORT, Math.max(0, raw + travel)).nextSpeed;
  };
  for (const v of speeds) for (const spacing of spacings) {
    const results = leaderSpeeds.map(leaderSpeed => next(v, spacing, leaderSpeed, true));
    for (let a = 0; a < leaderSpeeds.length; a++) for (let b = 0; b < leaderSpeeds.length; b++) {
      if (!(leaderSpeeds[b] > leaderSpeeds[a])) continue;
      checked++;
      if (results[b] < results[a] - TOLERANCE) {
        violations.push(Object.freeze({ kind: "leader speed", speed: v, spacing, slower: leaderSpeeds[a], faster: leaderSpeeds[b], followerSlow: results[a], followerFast: results[b] }));
      }
    }
    // a moving leader (any speed) against the same leader as a static row (the in-step row): the static row must not be the faster one
    const wall = next(v, spacing, 0, false);
    for (let a = 0; a < leaderSpeeds.length; a++) {
      checked++;
      if (results[a] < wall - TOLERANCE) {
        violations.push(Object.freeze({ kind: "moving vs static row", speed: v, spacing, slower: 0, faster: leaderSpeeds[a], followerSlow: wall, followerFast: results[a] }));
      }
    }
  }
  for (const v of speeds) for (const leaderSpeed of leaderSpeeds) {
    const results = spacings.map(spacing => next(v, spacing, leaderSpeed, true));
    for (let a = 0; a < spacings.length; a++) for (let b = 0; b < spacings.length; b++) {
      if (!(spacings[b] > spacings[a])) continue;
      checked++;
      if (results[b] < results[a] - TOLERANCE) {
        violations.push(Object.freeze({ kind: "spacing", speed: v, spacing: spacings[a], farther: spacings[b], slower: leaderSpeed, faster: leaderSpeed,
          followerSlow: results[a], followerFast: results[b] }));
      }
    }
  }
  return Object.freeze({ checked, violations: Object.freeze(violations) });
}

export { leaderBrakingSpeed };
