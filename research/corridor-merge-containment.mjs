// C-MZ1 MZ-2 / A14: shadow containment MEASUREMENT (spec section 4.2 "MZ-2 containment test", 11 A14; rev-4 firm points). Offline analysis only: the engine is the plant
// REV 5 (spec 4.2, 19.6): RETIRED AS A GATE. The bracketed shadow (shadowBracket, the rest-snap branches, the possible-leader set, `corners`), Lemma L and mu no longer
// gate anything: tier 2 is the engine lookahead (corridor-merge-lookahead.mjs). The code and its tests stay as the record of why (A14 at 2cbb559). Tier 1 keeps the robust
// envelopes (robustEnvelope). A14 is now lookahead equality (corridor-merge-lookahead.mjs measureLookaheadCorpus).
// and is not changed or wired.
//
// Plant: the oracle's controlled world (corridor-merge-oracle: merge zones removed, uncontrolled seams, control only through external speed caps), played with a chosen
// processing order (the restoreFlow active order, which is the world's per-step processing order) and a family-A member (P free, Y = LINE closed-loop cap, Y_B / stand-off =
// cap 0, event release on the predecessor's clearance + gap). States are read exactly from `checkpointExactFlow` (route-coordinate centres, speeds, in processing order).
//
// At every step s (every `stride`-th) the bracketed shadow (corridor-merge-envelopes shadowRollout, "lo" and "hi") is computed from the realised state at s:
//  - the component: every body that has not cleared all its regions (rear < seam + gap of its last control, or never controlled and still on an approach); the outside:
//    the rest (bodies that have passed), entering at their robust lo / hi (rev-4 bracket);
//  - controls: the member's, with the release state realised at s; external caps: the scene's own actions at s, held (zero-order) over the horizon;
//  - horizon: K = min(K_max = 300 steps, the steps left in the play).
// A VIOLATION is a component body whose realised front at s + k lies outside [lo^K_k - eps, hi^K_k + eps] (eps = 1e-6 m), or whose presence (despawned or not) differs from
// both sides. One violation is recorded per (s, body): the first k.
//
// Cause attribution (per violation): a REPLAY shadow from s in which the outside bodies follow their realised motion (not the bracket) finds the root step r: the first
// step at which any component body's replayed state leaves the realised one. Then, one step from the realised state at r - 1:
//  - "external cap changed": the scene's own cap of some body at r - 1 differs from its zero-order hold at s (a locked-input change, spec 4.2; counted, never skipped);
//  - "control release": the replay released a control at a different step than the plant;
//  - "gauss-seidel": the Gauss-Seidel replay in the plant's processing order reproduces the realised step: the in-step row [old rear, new front] (no speed: a static wall)
//    of a body processed earlier was the nearest leader. The cause names that body (the open Codex Critical);
//  - "bracket": no replay deviation up to s + k: the realised motion is reproduced when the outside leaders move as they did, so the robust bracket itself failed to bound
//    the follower (non-monotone leader response; see envelopes `leaderMonotonicity`);
//  - "corner-clearance" (controller ruling after the f4bcc3c merge; F2 round 7 5a, corridor-world `cornerClearance`): the shadow's 1-D car-following does not model the
//    planar clearance a same-route follower takes to its leader's turned body. The engine exports a WITNESS per follower and step (corridor-world testCornerClearance:
//    the 5a term changed its room, with the planar clearance and the spacing bound it took). The cause is given only if ALL hold at r: (1) every component body the
//    one-step Gauss-Seidel replay does not reproduce has the witness at r - 1; (2) each such body's realised front is at or behind the replay's front (+ eps: the planar
//    term only makes the follower more conservative); (3) the same one-step replay with each witnessed body's spacing and raw distance replaced by the witnessed bound and
//    planar clearance (envelopes shadowRollout `cornerWitness`) reproduces every component body to eps. The shadow never models the planar geometry itself. A body
//    downstream of such a follower deviates later through the root step (the chain), not by its own witness;
//  - "unexplained": none of these (an unmodelled limiter).
import { CorridorWorld, corridorVehicleProfile, comfortTraitDrawer, preferredBrakingOf } from "./corridor-world.mjs";
import { actionsFor, corpusSceneJson, corpusScenes, initialRows } from "./corridor-merge-corpus.mjs";
import { oracleMembers, oracleSceneJson } from "./corridor-merge-oracle.mjs";
import { compileRoutes, poseAt, routePartAt } from "./route-geometry.mjs";
import { compileWeather } from "./corridor-weather.mjs";
import { capabilityOf as engineCapability } from "./corridor-capability.mjs";
import { stationarySafeSpeed } from "./corridor-longitudinal.mjs";
import { K_MAX_SECONDS, shadowBracket, shadowRollout } from "./corridor-merge-envelopes.mjs";

const DT = 0.1, EPS = 1e-6, K_MAX = Math.ceil(K_MAX_SECONDS / DT);
const byCodeUnit = (a, b) => a < b ? -1 : a > b ? 1 : 0;

// the route of a vehicle starting on `lane` (unique successors, as the oracle plays them)
function routeLanes(map, lane) {
  const lanes = new Map(map.lanes.map(row => [row.id, row]));
  const ids = [];
  for (let id = lane; id !== undefined; id = lanes.get(id).successors[0]) ids.push(id);
  return ids;
}

/** The car's model constants for the shadow, as the engine has them ("off", grip 1): profile braking, capability, preferred braking (D15 trait), acceleration. */
export function carConstants() {
  const profile = corridorVehicleProfile("car");
  const capability = engineCapability({ profile }, 1, false); // corridor-capability: the engine's own value ("off", grip 1), bit for bit
  const trait = comfortTraitDrawer()("car", "any");
  return Object.freeze({ length: profile.length, gap: profile.gap, braking: profile.braking, capability, preferredBraking: preferredBrakingOf(profile, trait, capability, 1),
    acceleration: profile.acceleration });
}

/**
 * Plays a family-A member of a corpus scene in the processing order `order` (indices into row.vehicles) and records, per step t, the realised state at the step start
 * ({ id -> { position, speed } }, the processing order) and the caps applied at t (scene caps and control caps separately) and the released controls.
 * Mirrors corridor-merge-oracle playMember (same control law) with the order as a parameter. Returns { trace, routes, ended: "contact" | "end" | "thrown", steps }.
 */
export function playTraced(row, member, { order = row.vehicles.map((_, index) => index), steps = row.steps } = {}) {
  const json = oracleSceneJson(row), build = compileRoutes(json.map), braking = carConstants().capability;
  const rows = initialRows(row);
  const routes = new Map(row.vehicles.map(([id, lane]) => [id, build(routeLanes(json.map, lane))]));
  let corner = new Map(); // the corner-clearance witnesses of the step being played (see the header)
  const world = new CorridorWorld({ testUncontrolledSeams: true, testCornerClearance: witness => corner.set(witness.agent_id, Object.freeze({ ...witness })) });
  const last = routeLanes(json.map, row.vehicles[0][1]).at(-1);
  world.restoreFlow(json, { tick: 1, start_lane_id: row.vehicles[0][1], end_lane_id: last, active: order.map(index => rows[index]), pending: [] });
  const released = new Set(), completed = new Set(), trace = [];
  let previousAgents = null;
  const stateOf = () => {
    const { active } = world.checkpointExactFlow();
    return { order: active.map(agent => agent.id), bodies: new Map(active.map(agent => [agent.id, { position: agent.position, speed: agent.speed_mps }])) };
  };
  for (let step = 0; step < steps; step++) {
    const now = stateOf();
    const sceneCaps = new Map();
    for (const cap of actionsFor(row.actions, step, previousAgents).speed_caps ?? []) sceneCaps.set(cap.agent_id, Math.min(sceneCaps.get(cap.agent_id) ?? Infinity, cap.max_speed_mps));
    const controlCaps = new Map();
    for (const [id, list] of member.controls) for (const control of list) {
      if (completed.has(id) || !now.bodies.has(id)) continue;
      if (!released.has(control) && !control.forever) {
        const other = now.bodies.get(control.j);
        if (!other || other.position - HALF(control.j) >= control.jSeam + control.releaseGap) released.add(control);
      }
      if (released.has(control)) continue;
      const self = now.bodies.get(id);
      if (routePartAt(routes.get(id), self.position).offset >= control.seam) continue;
      const front = self.position + HALF(id);
      const cap = control.kind === "line" ? stationarySafeSpeed(Math.max(0, control.seam - control.d - front), braking, DT, 1e-9) : 0;
      controlCaps.set(id, Math.min(controlCaps.get(id) ?? Infinity, cap));
    }
    corner = new Map();
    trace.push({ ...now, sceneCaps, controlCaps, released: new Set([...released]), corner });
    const caps = new Map(sceneCaps);
    for (const [id, cap] of controlCaps) caps.set(id, Math.min(caps.get(id) ?? Infinity, cap));
    let frame;
    try { frame = world.step({ speed_caps: [...caps].map(([agent_id, max_speed_mps]) => ({ agent_id, max_speed_mps })) }); }
    catch (error) { return { trace, routes, ended: `thrown: ${error.message}`, steps: step }; }
    if (frame.events.some(event => event.type === "vehicle_contact")) return { trace, routes, ended: "contact", steps: step };
    for (const event of frame.events) if (event.type === "despawn") completed.add(event.agent_id);
    previousAgents = frame.observation.agents.toSorted((a, b) => byCodeUnit(a.id, b.id));
    if (frame.done || !frame.observation.agents.length) { trace.push({ ...stateOf(), sceneCaps: new Map(), controlCaps: new Map(), released: new Set([...released]), corner: new Map() }); break; }
  }
  return { trace, routes, ended: "end", steps: trace.length };
}
const HALF = () => corridorVehicleProfile("car").length / 2;

// the member's controls per body as shadow controls at step s (released = realised at s)
function controlsAt(member, trace, s, routes) {
  const controls = new Map();
  for (const [id, list] of member.controls) {
    // the oracle applies the minimum of every control's cap; family A gives a body one control per region. Use the first unreleased one (the active region).
    const open = list.filter(control => !trace[s].released.has(control));
    const control = open[0] ?? list.at(-1);
    controls.set(id, {
      kind: control.kind === "line" ? "line" : "brake", line: control.kind === "line" ? control.seam - control.d : undefined, seam: control.seam,
      predecessors: control.j === undefined ? [] : [{ id: control.j, seam: control.jSeam, gap: control.releaseGap }], forever: control.forever === true,
      released: open.length === 0, all: list,
    });
    if (open.length > 1) controls.get(id).multi = true;
    void routes;
  }
  return controls;
}

// whether body `id` has cleared every region it is controlled in (or was never controlled and is past its first seam + gap)
function hasPassed(id, state, routes, member, gap) {
  const route = routes.get(id), list = member.controls.get(id);
  const seam = list?.length ? Math.max(...list.map(control => control.seam)) : route.transitions.at(-1)?.entry ?? 0;
  return state.position - HALF(id) >= seam + gap;
}

export function snapshotAt(run, member, s, constants = carConstants(), { component: chosen } = {}) {
  const { trace, routes } = run, state = trace[s];
  const controls = controlsAt(member, trace, s, routes);
  const bodies = [], outside = [];
  for (const id of state.order) {
    const realised = state.bodies.get(id);
    const control = controls.get(id);
    const body = { id, route: routes.get(id), position: realised.position, speed: realised.speed, length: constants.length, gap: constants.gap, braking: constants.braking,
      capability: constants.capability, preferredBraking: constants.preferredBraking, acceleration: constants.acceleration, cruise: 10, cap: state.sceneCaps.get(id) ?? Infinity,
      ...(control && !control.released && { control }) };
    const passed = chosen ? !chosen.has(id) : hasPassed(id, realised, routes, member, constants.gap);
    (passed ? outside : bodies).push(body);
  }
  return { dt: DT, headway: 1, bodies, outside };
}

function frontOf(trace, t, id) {
  const body = trace[t]?.bodies.get(id);
  return body ? body.position + HALF(id) : null;
}

/**
 * The A14 measurement of one play. Returns { checks, violations: [{ s, id, k, front, lo, hi, cause, detail }], robust: { checks, violations } }.
 */
export function measureRun(run, member, { stride = 1, kMax = K_MAX, limits = null, corners = false } = {}) {
  const constants = carConstants();
  const { trace } = run;
  const violations = [];
  let checks = 0, robustChecks = 0;
  const robustViolations = [];
  const passed = { chained: 0, loOnlyExceeded: 0, maxAbove: 0 };
  const width = { w10: 0, w10n: 0, w10max: 0, w30: 0, w30n: 0, w30max: 0 };
  const last = trace.length - 1;
  for (let s = 0; s < last; s += stride) {
    const K = Math.min(kMax, last - s);
    const snapshot = snapshotAt(run, member, s, constants);
    if (!snapshot.bodies.length) continue;
    const { lo, hi } = shadowBracket(snapshot, { K, limits, corners }); // rev 4.1: the per-step S-based bracket
    for (const body of snapshot.bodies) {
      const half = body.length / 2;
      // bracket width (K11 / H16): hi^K - lo^K at k = 10 and 30
      for (const [k, key] of [[10, "w10"], [30, "w30"]]) {
        const w = hi.position.get(body.id)[k] - lo.position.get(body.id)[k];
        if (Number.isFinite(w)) { width[key] += w; width[`${key}n`]++; width[`${key}max`] = Math.max(width[`${key}max`], w); }
      }
      // robust envelope: lo (capability braking) and hi (free, the k = 0 caps)
      let vLo = body.speed, vHi = body.speed, xLo = body.position + half, xHi = xLo;
      for (let k = 1; k <= K; k++) {
        // the k = 0 caps: the scene's, and the control's while the centre is on its approach (the plant's own condition)
        const controlled = body.control && routePartAt(body.route, body.position).offset < body.control.seam;
        const capNow = k === 1 ? Math.min(body.cap, controlled ? (body.control.kind === "line" ?
          stationarySafeSpeed(Math.max(0, body.control.line - (body.position + half)), body.capability, DT, 1e-9) : 0) : Infinity) : Infinity;
        vLo = Math.max(0, Math.min(body.cruise, vLo - body.capability * DT));
        xLo += vLo * DT;
        vHi = Math.min(Math.max(vHi, body.cruise), vHi + body.acceleration * DT, capNow === Infinity ? Infinity : Math.max(vHi - body.capability * DT, capNow));
        xHi += vHi * DT;
        const front = frontOf(trace, s + k, body.id);
        if (front === null) break;
        robustChecks++;
        if (front < xLo - EPS || front > xHi + EPS) robustViolations.push({ s, id: body.id, k, front, lo: xLo, hi: xHi });
      }
      // the passed-leader case (rev-4 point): a body whose chain reaches an outside leader (lo^K != hi^K). Would ONE shadow with that leader at robust lo (rev 3's
      // "a leader outside the component enters with its robust lo") contain it? The follower runs faster than that shadow when the leader keeps going.
      const chained = lo.position.get(body.id).some((value, k) => !(value === hi.position.get(body.id)[k] || (Number.isNaN(value) && Number.isNaN(hi.position.get(body.id)[k]))));
      if (chained) {
        passed.chained++;
        for (let k = 1; k <= K; k++) {
          const front = frontOf(trace, s + k, body.id), pLo = lo.position.get(body.id)[k];
          if (front !== null && !Number.isNaN(pLo) && front > pLo + half + EPS) { passed.loOnlyExceeded++; passed.maxAbove = Math.max(passed.maxAbove, front - pLo - half); break; }
        }
      }
      for (let k = 1; k <= K; k++) {
        const front = frontOf(trace, s + k, body.id);
        const pLo = lo.position.get(body.id)[k], pHi = hi.position.get(body.id)[k];
        const shadowGone = Number.isNaN(pLo) && Number.isNaN(pHi);
        if (front === null && shadowGone) break;
        checks++;
        const fLo = pLo + half, fHi = pHi + half;
        const outsideBracket = front === null ? !Number.isNaN(pLo) && !Number.isNaN(pHi) :
          (Number.isNaN(pLo) || Number.isNaN(pHi)) ? false : front < Math.min(fLo, fHi) - EPS || front > Math.max(fLo, fHi) + EPS;
        if (!outsideBracket) continue;
        const { cause, sub, detail } = attribute(run, member, s, k, body.id, snapshot, constants);
        violations.push({ s, id: body.id, k, front, lo: fLo, hi: fHi, cause: sub ? `${cause} (${sub} row)` : cause, side: front === null ? "presence" : front < Math.min(fLo, fHi) ? "below lo" : "above hi", detail, bracketed: lo.bracketed.includes(body.id) || hi.bracketed.includes(body.id) });
        break;
      }
    }
  }
  return { checks, violations, robust: { checks: robustChecks, violations: robustViolations }, passed, width };
}

// cause attribution (see the header)
function attribute(run, member, s, k, id, snapshot, constants) {
  const { trace } = run;
  const outsideTrajectories = new Map(snapshot.outside.map(body => [body.id, Array.from({ length: k + 1 }, (_, j) => trace[s + j]?.bodies.get(body.id) ?? null)]));
  const replay = shadowRollout(snapshot, { K: k, outsideTrajectories });
  let root = null;
  for (let j = 1; j <= k && root === null; j++) {
    for (const body of snapshot.bodies) {
      const realised = trace[s + j]?.bodies.get(body.id);
      const predicted = replay.position.get(body.id)[j];
      const differs = realised ? Number.isNaN(predicted) || Math.abs(predicted - realised.position) > EPS : !Number.isNaN(predicted);
      if (differs) { root = { step: j, id: body.id }; break; }
    }
  }
  if (root === null) {
    return { cause: "bracket", detail: `replay with realised outside motion reproduces ${id} to s+${k}; the robust bracket did not bound it` };
  }
  const r = s + root.step;
  // the scene's caps at r - 1 against the zero-order hold at s
  for (const body of snapshot.bodies) {
    const held = trace[s].sceneCaps.get(body.id) ?? Infinity, now = trace[r - 1].sceneCaps.get(body.id) ?? Infinity;
    if (held !== now) return { cause: "external cap changed", detail: `${body.id}: cap ${held} at s, ${now} at s+${root.step - 1}` };
  }
  // release timing
  for (const body of snapshot.bodies) {
    if (!body.control) continue;
    const realisedRelease = body.control.all.every(control => trace[r - 1].released.has(control));
    const replayRelease = replay.releasedAt.get(body.id) !== null && replay.releasedAt.get(body.id) <= root.step - 1;
    if (realisedRelease !== replayRelease) return { cause: "control release", detail: `${body.id}: realised ${realisedRelease}, replay ${replayRelease} at s+${root.step - 1}` };
  }
  // Gauss-Seidel: one step from the realised state at r - 1, in the plant's processing order
  const all = new Set([...snapshot.bodies, ...snapshot.outside].map(body => body.id));
  const one = snapshotAt(run, member, r - 1, constants, { component: new Set(snapshot.bodies.map(body => body.id)) });
  one.bodies = one.bodies.filter(body => all.has(body.id));
  one.outside = one.outside.filter(body => all.has(body.id));
  const outsideOne = new Map(one.outside.map(body => [body.id, [trace[r - 1].bodies.get(body.id) ?? null, trace[r]?.bodies.get(body.id) ?? null]]));
  const gauss = shadowRollout(one, { K: 1, order: trace[r - 1].order, outsideTrajectories: outsideOne });
  const jacobi = shadowRollout(one, { K: 1, outsideTrajectories: outsideOne });
  const reproduces = run => one.bodies.every(body => {
    const realised = trace[r]?.bodies.get(body.id), predicted = run.position.get(body.id)[1];
    return realised ? Math.abs(predicted - realised.position) <= EPS : Number.isNaN(predicted) || predicted >= body.route.length;
  });
  if (reproduces(gauss) && !reproduces(jacobi)) {
    const victims = one.bodies.filter(body => {
      const realised = trace[r]?.bodies.get(body.id), predicted = jacobi.position.get(body.id)[1];
      return realised && Math.abs(predicted - realised.position) > EPS;
    });
    const detail = victims.map(body => {
      const leader = gauss.leaderOf.get(body.id)[0];
      const ahead = trace[r - 1].order.indexOf(leader) < trace[r - 1].order.indexOf(body.id);
      const where = snapshot.bodies.some(other => other.id === leader) ? "component" : "outside";
      return `${body.id} behind the in-step row of ${leader} [${where}]${ahead ? " (processed earlier)" : ""}, jacobi ${(jacobi.position.get(body.id)[1] - trace[r].bodies.get(body.id).position).toExponential(2)} m`;
    }).join("; ");
    const leaders = victims.map(body => gauss.leaderOf.get(body.id)[0]);
    const kind = leaders.every(leader => snapshot.bodies.some(other => other.id === leader)) ? "component" : "outside";
    return { cause: "gauss-seidel", sub: kind, detail: `at s+${root.step}: ${detail}` };
  }
  // corner clearance (see the header): the witness, the conservative side and the exact one-step replay with the witnessed bound
  const witnesses = trace[r - 1].corner ?? new Map();
  const front = (rollout, body) => rollout.position.get(body.id)[1] + body.length / 2;
  const deviating = one.bodies.filter(body => {
    const realised = trace[r]?.bodies.get(body.id), predicted = gauss.position.get(body.id)[1];
    return !(realised ? Math.abs(predicted - realised.position) <= EPS : Number.isNaN(predicted) || predicted >= body.route.length);
  });
  if (deviating.length && deviating.every(body => witnesses.has(body.id))) {
    const conservative = deviating.every(body => {
      const realised = trace[r]?.bodies.get(body.id);
      return realised !== undefined && realised.position + body.length / 2 <= front(gauss, body) + EPS;
    });
    const cornerWitness = new Map(one.bodies.filter(body => witnesses.has(body.id)).map(body => [body.id, [witnesses.get(body.id)]]));
    const witnessed = shadowRollout(one, { K: 1, order: trace[r - 1].order, outsideTrajectories: outsideOne, cornerWitness });
    if (conservative && reproduces(witnessed)) {
      const detail = deviating.map(body => {
        const witness = witnesses.get(body.id);
        return `${body.id} behind ${witness.leader_id}: spacing ${witness.spacing} -> bound ${witness.bound} (raw ${witness.raw} -> planar ${witness.planar}), ` +
          `${(front(gauss, body) - trace[r].bodies.get(body.id).position - body.length / 2).toExponential(2)} m behind the 1-D replay`;
      }).join("; ");
      return { cause: "corner-clearance", detail: `at s+${root.step}: ${detail}` };
    }
  }
  return { cause: "unexplained", detail: `root ${root.id} at s+${root.step}; gauss ${reproduces(gauss)}, jacobi ${reproduces(jacobi)}` };
}

/**
 * The A14 plays of a corpus scene: the family-A members "free" and the first passing member (the oracle's search order), and the full stand-off (every vehicle on an
 * approach lane brakes for good, built directly: the generator lists it after every passing member), each in the listed and the reversed processing order.
 */
export function a14Plays(row) {
  const members = [];
  for (const member of oracleMembers(row, "A")) {
    members.push(member);
    if (members.length === 2) break;
  }
  const json = oracleSceneJson(row), build = compileRoutes(json.map);
  const approachLanes = new Set(json.map.lanes.filter(lane => corpusApproach(row, lane.id)).map(lane => lane.id));
  const controls = new Map(row.vehicles.filter(([, lane]) => approachLanes.has(lane)).map(([id, lane]) =>
    [id, [{ kind: "brake", forever: true, seam: build(routeLanes(json.map, lane)).transitions[0]?.entry ?? Infinity }]]));
  members.push({ label: `stand-off ${[...controls.keys()].map(id => `${id}:brake`).join(" ")}`, controls });
  const listed = row.vehicles.map((_, index) => index);
  return members.flatMap(member => [["listed", listed], ["reversed", [...listed].reverse()]].map(([orderName, order]) => ({ member, orderName, order })));
}
// whether `lane` is an approach lane of one of the scene's merge zones (the corpus scene, before the oracle removes them)
function corpusApproach(row, lane) {
  return corpusSceneJson(row).map.merge_zones.some(zone => zone.approach_lane_ids.includes(lane));
}

/** Measures A14 over corpus scenes; returns rows { id, member, order, ended, checks, violations, robust } and the cause totals. */
export function measureCorpus({ tier = "core", families, ids, stride = 1, kMax = K_MAX, onRow, corners = false } = {}) {
  const rows = corpusScenes({ tier, families }).filter(row => !ids || ids.includes(row.id));
  const results = [];
  for (const row of rows) for (const { member, orderName, order } of a14Plays(row)) {
    let run;
    try { run = playTraced(row, member, { order }); }
    catch (error) { results.push({ id: row.id, member: member.label, order: orderName, ended: `restore: ${error.message}`, checks: 0, violations: [], robust: { checks: 0, violations: [] } }); continue; }
    const measured = measureRun(run, member, { stride, kMax, corners });
    const result = { id: row.id, family: row.family, member: member.label, order: orderName, ended: run.ended, steps: run.steps, ...measured };
    results.push(result);
    onRow?.(result);
  }
  const causes = {};
  for (const result of results) for (const violation of result.violations) causes[violation.cause] = (causes[violation.cause] ?? 0) + 1;
  return { results, causes };
}

// --- Unlocked time-varying limiters (rev-4 point): small fixtures; the corpus has none ------------------------------------------------------------------------------------
// Each fixture is a plain corridor scene in "off" with one limiter that reads state the snapshot does not lock: a signal turning to flashing yellow (flashingYellowLimit,
// the caution limit), a walker on a crosswalk (crossingPreviewLimit and the crossing gate), and sight in a local fog bank (visibilityLimit: ambient fog with a clear
// shelter volume upstream, so sight drops as the car drives in). The shadow models none of them (see corridor-merge-envelopes), so containment is measured, with the
// cause "unmodelled limiter: <name>" when one Gauss-Seidel shadow step from the realised state does not reproduce the engine's step.
function corridorScene(id, extra = {}) {
  return {
    manifest: { schema_version: "0.1", scenario_id: `c-mz1-a14-${id}`, site_id: "synthetic", coordinate_frame: { axes: "ENU" }, duration_ticks: 200, step_ns: 100_000_000,
      closed_loop: { model: "lane-following-v1", behaviour_legacy: "off" } },
    map: { topology_version: "connected-3d-v1",
      lanes: [{ id: "west", centerline_m: [[-60, 0, 0], [-5, 0, 0]], successors: ["east"], allowed_types: ["car"] },
        { id: "east", centerline_m: [[5, 0, 0], [80, 0, 0]], successors: [], allowed_types: ["car"] }],
      movements: [{ id: "through", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-5, 0, 0], [5, 0, 0]] }], stop_lines: [], signal_groups: [] },
    arrivals: [{ id: "car", tick: 1, type: "car", start_lane_id: "west", end_lane_id: "east", desired_mps: 9 }],
    ...extra,
  };
}
export const LIMITER_FIXTURES = Object.freeze({
  "signal: flashing yellow (flashingYellowLimit)": () => {
    const scene = corridorScene("flashing-yellow");
    scene.map.stop_lines = [{ id: "west-stop", lane_id: "west", line_m: [[-5, -1.5, 0], [-5, 1.5, 0]] }];
    scene.map.signal_groups = [{ id: "west-light", movement_ids: ["through"], stop_line_ids: ["west-stop"], flashing_yellow_speed_mps: 3 }];
    scene.signalIntervals = [{ signal_group_id: "west-light", tick: 0, until_tick: 30, state: "green", source: "synthetic" },
      { signal_group_id: "west-light", tick: 30, until_tick: 201, state: "flashing_yellow", source: "synthetic" }];
    return scene;
  },
  "walkers: crossing preview (crossingPreviewLimit, crosswalk gate)": () => {
    const scene = corridorScene("walker");
    scene.map.crosswalks = [{ id: "walk", path_m: [[0, -3, 0], [0, 3, 0]], conflict_movement_ids: ["through"], polygon_m: [[-1, -3, 0], [1, -3, 0], [1, 3, 0], [-1, 3, 0]] }];
    scene.pedestrians = [{ id: "walker", crosswalk_id: "walk", tick: 25, speed_mps: 1.2 }];
    return scene;
  },
  "sight: local fog bank (visibilityLimit)": () => corridorScene("fog", { weather: { ambient: { condition: "fog", visibility_m: 12 },
    volumes: [{ id: "clear", min_m: [-61, -3, -1], max_m: [-25, 3, 3], tick: 0, until_tick: 201, shelter_from_ambient: true }] } }),
});

// --- the limiters in the shadow (rev 4.1, 4.2 "time-varying limiters"): each a function of model state the shadow steps, or bracketed per side ----------------------
const WEATHER_REACTION_S = 1.2; // corridor-world
function approachSpeedLimit(distance, target, braking, dt) { // corridor-world
  const brakingStep = braking * dt;
  return Math.max(target, Math.sqrt(brakingStep ** 2 + target ** 2 + 2 * braking * distance) - brakingStep);
}
function visibilitySpeed(distance, braking) { // corridor-world
  const noReactionSpeed = Math.SQRT2 * Math.sqrt(distance) * Math.sqrt(braking);
  const reactionSpeed = braking * WEATHER_REACTION_S;
  return noReactionSpeed * (noReactionSpeed / (Math.hypot(noReactionSpeed, reactionSpeed) + reactionSpeed));
}
// the signal plan of the scene (its interval table), stepped: the state of `group` at `tick`
function signalStateAt(scene, group, tick) {
  return scene.signalIntervals.find(row => row.signal_group_id === group && row.tick <= tick && tick < row.until_tick)?.state ?? null;
}
// the motion tick of the step from states[s] (after s + 1 world steps) to states[s + 1]: corridor-world steps its motion at tick + 1 of the observation
const motionTick = (s, k) => s + k + 1 + MOTION_TICK_OFFSET;
const MOTION_TICK_OFFSET = 0;

/**
 * The fixture's limiter model for the shadow: { limits(s) -> (body, state, k, side) => free-speed term, gates(s) -> (body, state, k, side) => gated entry }.
 *  - flashing yellow: the signal plan stepped to the motion tick (model state); corridor-world flashingYellowLimit / cautionLimit with the capability;
 *  - fog: the weather is a locked input (constant); the sight at the predicted pose and tick (corridor-weather driverConditionsAt), corridor-world visibilityLimit;
 *  - walker: the crosswalk gate bracketed: lo^K takes the gate closed from the walker's scheduled request on until its exit has been observed (a walker may stop on the
 *    crosswalk), hi^K never closed (a walker may wait at the curb); the realised gate lies in between.
 */
function limiterModel(name, scene, route, observed) {
  const dt = DT;
  if (name.startsWith("signal")) {
    const group = scene.map.signal_groups[0], caution = group.flashing_yellow_speed_mps, movements = new Set(group.movement_ids);
    return { limits: s => (body, state, k) => {
      const front = state.position + body.length / 2, b = body.capability;
      let limit = Infinity;
      if (signalStateAt(scene, group.id, motionTick(s, k)) === "flashing_yellow") {
        for (const { entry, exit, movementId } of route.transitions) {
          if (!movements.has(movementId) || front - body.length >= exit - 1e-8) continue;
          limit = Math.min(limit, approachSpeedLimit(Math.max(0, entry - front), caution, b, dt));
        }
      }
      return Math.max(state.speed - b * dt, limit);
    }, gates: () => null };
  }
  if (name.startsWith("sight")) {
    const weather = compileWeather(scene.weather);
    return { limits: s => (body, state, k) => {
      const sight = weather.driverConditionsAt(poseAt(route, state.position, state.speed).position_m, motionTick(s, k) - 1)?.sight_distance_m ?? Infinity;
      return sight === Infinity ? Infinity : Math.max(state.speed - body.capability * dt, visibilitySpeed(sight, body.capability));
    }, gates: () => null };
  }
  if (name.startsWith("walkers")) {
    const walker = scene.pedestrians[0], entry = route.transitions.find(row => row.movementId === "through").entry;
    return { limits: () => null, gates: s => (body, state, k, side) => {
      if (side === "hi") return Infinity;
      const exited = observed.walkerExit !== null && observed.walkerExit <= s;
      return !exited && motionTick(s, k) >= walker.tick ? entry : Infinity;
    } };
  }
  throw new RangeError(`no limiter model for ${name}`);
}

/**
 * Plays a fixture and measures the containment of the lone car in the shadow bracket with the fixture's limiter in the shadow (`modelled`, rev 4.1) or left out (the
 * negative control, rev 4 12.6), K = the steps left. Returns { name, steps, checks, violations: [{ s, k, error, side }], lockedInputChanges: 0 }.
 */
export function measureFixture(name, { modelled = true } = {}) {
  const scene = LIMITER_FIXTURES[name]();
  const world = new CorridorWorld();
  world.reset(scene);
  const build = compileRoutes(scene.map), route = build(["west", "east"]);
  const profile = corridorVehicleProfile("car"), constants = carConstants();
  const states = [], observed = { walkerExit: null };
  const locate = agent => {
    const part = route.parts.find(entry => Object.entries(entry.segment.location).every(([key, value]) => agent[key] === value));
    return part.offset + agent.s_m;
  };
  for (let step = 0; step < 200; step++) {
    const frame = world.step();
    const agent = frame.observation.agents.find(row => row.id === "car");
    states.push(agent ? { position: locate(agent), speed: Math.hypot(...agent.velocity_mps) } : null);
    if (frame.events.some(event => event.type === "pedestrian_crosswalk_exit") && observed.walkerExit === null) observed.walkerExit = step;
    if (frame.done) break;
  }
  const model = modelled ? limiterModel(name, scene, route, observed) : null;
  const violations = [];
  let checks = 0;
  for (let s = 0; s < states.length - 1; s++) {
    if (!states[s]) continue;
    const body = { id: "car", route, ...states[s], length: profile.length, gap: profile.gap, braking: profile.braking, capability: constants.capability,
      preferredBraking: constants.preferredBraking, acceleration: profile.acceleration, cruise: 9, cap: Infinity };
    const K = Math.min(K_MAX, states.length - 1 - s);
    const { lo, hi } = shadowBracket({ dt: DT, headway: 1, bodies: [body] }, { K, limits: model?.limits(s) ?? null, gates: model?.gates(s) ?? null });
    for (let k = 1; k <= K; k++) {
      const realised = states[s + k], pLo = lo.position.get("car")[k], pHi = hi.position.get("car")[k];
      if (!realised && Number.isNaN(pLo) && Number.isNaN(pHi)) break;
      checks++;
      // a side that has left the route (NaN) is past its end: hi^K gone bounds a present car from above by +inf; a gone car needs hi^K gone too, and lo^K gone needs it gone
      const top = Number.isNaN(pHi) ? Infinity : pHi;
      const inside = realised ? !Number.isNaN(pLo) && pLo - EPS <= realised.position && realised.position <= top + EPS : Number.isNaN(pHi);
      if (inside) continue;
      const error = realised ? (realised.position < pLo ? realised.position - pLo : realised.position - pHi) : Number.NaN;
      violations.push({ s, k, error, side: realised ? (realised.position < pLo ? "below lo" : "above hi") : "presence", cause: `limiter: ${name}` });
      break;
    }
  }
  return { name, modelled, steps: states.length, checks, violations, lockedInputChanges: 0 };
}

// --- GS fixtures (rev 4.1, 12.6; MZ-2 and MZ-6): each in both processing orders; pass (after MZ-6): identical frames in both orders and A14 containment ------------------
// Built here: `gs-static-row` on the corpus scene throughput/exclusive/6+6@10 (free play): a member behind a leader whose in-step row is static where its snapshot row
// is moving (the 373 measured cases came from this mechanism). Until the engine is component-Jacobi (MZ-6) the two orders differ and the in-step component rows are
// reported under their own cause. NOT built in MZ-2 (reported): gs-lane-change, gs-waiting-area, gs-cut-in need an outside body whose snapshot rows span two lanes (an
// occupyLaneChange row, a waitingAreaExtent row, a first row on the member's lane); snapshotAt reads one route position per body, so the containment harness cannot
// bracket them yet. They belong with MZ-6's component-Jacobi change, which adds those rows to the snapshot.
export const GS_FIXTURES = Object.freeze({
  "gs-static-row": { scene: "throughput/exclusive/6+6@10", member: "free" },
});

/** Plays a GS fixture in both orders: { name, orders: [{ orderName, checks, violations by cause }], frames: steps compared, differing: steps whose states differ, maxDiff m,
 *  minDiff m (the smallest per-frame maximum difference of a differing frame) }. */
export function measureGsFixture(name) {
  const fixture = GS_FIXTURES[name];
  const row = corpusScenes().find(scene => scene.id === fixture.scene);
  const plays = a14Plays(row).filter(entry => entry.member.label === fixture.member);
  const traces = [], orders = [];
  for (const play of plays) {
    const run = playTraced(row, play.member, { order: play.order });
    traces.push(run.trace);
    const measured = measureRun(run, play.member);
    const causes = {};
    for (const violation of measured.violations) causes[violation.cause] = (causes[violation.cause] ?? 0) + 1;
    orders.push({ orderName: play.orderName, checks: measured.checks, causes, robust: measured.robust.violations.length });
  }
  let frames = 0, differing = 0, maxDiff = 0, minDiff = Infinity; // minDiff: the smallest per-frame maximum difference among the differing frames
  for (let step = 0; step < Math.min(...traces.map(trace => trace.length)); step++) {
    frames++;
    const [a, b] = traces.map(trace => trace[step].bodies);
    let differs = a.size !== b.size, frameMax = 0;
    for (const [id, state] of a) {
      const other = b.get(id);
      if (!other) { differs = true; continue; }
      const diff = Math.max(Math.abs(state.position - other.position), Math.abs(state.speed - other.speed));
      if (diff > 0) { differs = true; maxDiff = Math.max(maxDiff, diff); frameMax = Math.max(frameMax, diff); }
    }
    if (differs) { differing++; if (frameMax > 0) minDiff = Math.min(minDiff, frameMax); }
  }
  return { name, orders, frames, differing, maxDiff, minDiff };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const flag = name => { const index = process.argv.indexOf(name); return index < 0 ? undefined : process.argv[index + 1] ?? true; };
  const started = Date.now();
  const { results, causes } = measureCorpus({ tier: flag("--tier") ?? "core", families: flag("--family")?.split(","), stride: Number(flag("--stride") ?? 1),
    kMax: Number(flag("--k-max") ?? K_MAX), corners: flag("--corners") !== undefined, onRow: result => {
      const byCause = {};
      for (const violation of result.violations) byCause[violation.cause] = (byCause[violation.cause] ?? 0) + 1;
      console.log(`${result.id}\t${result.member.slice(0, 60)}\t${result.order}\t${result.ended}\tchecks ${result.checks}\tviol ${result.violations.length} ${JSON.stringify(byCause)}\trobust ${result.robust.violations.length}/${result.robust.checks}`);
      if (flag("--verbose")) for (const violation of result.violations.slice(0, Number(flag("--verbose")) || 3)) console.log(`   s=${violation.s} ${violation.id} k=${violation.k} front ${violation.front} [${violation.lo}, ${violation.hi}] ${violation.cause}: ${violation.detail}`);
    } });
  const table = new Map();
  for (const result of results) for (const violation of result.violations) {
    const key = `${violation.cause} | ${violation.side} | ${result.family}`;
    const entry = table.get(key) ?? { count: 0, maxError: 0, example: null };
    entry.count++;
    const error = violation.front === null ? Infinity : Math.max(Math.min(violation.lo, violation.hi) - violation.front, violation.front - Math.max(violation.lo, violation.hi));
    if (error > entry.maxError) { entry.maxError = error; entry.example = `${result.id} ${result.member.slice(0, 40)} ${result.order} s=${violation.s} ${violation.id} k=${violation.k}: ${violation.detail}`; }
    table.set(key, entry);
  }
  console.log("\ncause | side | family\tviolations\tmax error (m)\texample");
  for (const [key, entry] of [...table].sort()) console.log(`${key}\t${entry.count}\t${entry.maxError === Infinity ? "presence" : entry.maxError.toFixed(4)}\t${entry.example}`);
  const robustTable = new Map();
  for (const result of results) for (const violation of result.robust.violations) {
    const key = `${result.family} ${result.member.split(" ")[0]}`;
    robustTable.set(key, (robustTable.get(key) ?? 0) + 1);
  }
  if (robustTable.size) console.log("robust envelope violations:", JSON.stringify(Object.fromEntries(robustTable)));
  const passedRows = new Map();
  for (const result of results) {
    const entry = passedRows.get(result.family) ?? { chained: 0, loOnlyExceeded: 0, maxAbove: 0 };
    entry.chained += result.passed?.chained ?? 0;
    entry.loOnlyExceeded += result.passed?.loOnlyExceeded ?? 0;
    entry.maxAbove = Math.max(entry.maxAbove, result.passed?.maxAbove ?? 0);
    passedRows.set(result.family, entry);
  }
  console.log("\npassed-leader chains (family: (s, body) with an outside leader in the chain; of those, exceeding a single robust-lo shadow; max excess m)");
  for (const [family, entry] of [...passedRows].filter(([, entry]) => entry.chained).sort()) console.log(`${family}\t${entry.chained}\t${entry.loOnlyExceeded}\t${entry.maxAbove.toFixed(3)}`);
  console.log("\nlimiter fixtures (fixture: modelled in the shadow / negative control: checks, violations, max |error| m)");
  for (const name of Object.keys(LIMITER_FIXTURES)) {
    const row = [true, false].map(modelled => {
      const fixture = measureFixture(name, { modelled });
      return `${fixture.checks} ${fixture.violations.length} ${Math.max(0, ...fixture.violations.map(violation => Math.abs(violation.error) || 0)).toFixed(3)}`;
    });
    console.log(`${name}\tmodelled ${row[0]}\tleft out ${row[1]}`);
  }
  console.log("\nGS fixtures (fixture: per order checks and causes; steps whose states differ between the orders, max difference)");
  for (const name of Object.keys(GS_FIXTURES)) {
    const fixture = measureGsFixture(name);
    console.log(`${name}\t${fixture.orders.map(order => `${order.orderName} ${order.checks} ${JSON.stringify(order.causes)}`).join("\t")}\tdiffering ${fixture.differing}/${fixture.frames} max ${fixture.maxDiff.toFixed(3)}`);
  }
  const total = key => results.reduce((sum, row) => sum + key(row), 0);
  const w = key => total(row => row.width?.[key] ?? 0);
  console.log(`bracket width hi^K - lo^K: k=10 mean ${(w("w10") / w("w10n")).toFixed(3)} m max ${Math.max(...results.map(row => row.width?.w10max ?? 0)).toFixed(2)}; ` +
    `k=30 mean ${(w("w30") / w("w30n")).toFixed(3)} m max ${Math.max(...results.map(row => row.width?.w30max ?? 0)).toFixed(2)}`);
  console.log(`\n${results.length} plays; checks ${total(row => row.checks)}; violations ${total(row => row.violations.length)} ${JSON.stringify(causes)}; robust ${total(row => row.robust.violations.length)}/${total(row => row.robust.checks)}; ${((Date.now() - started) / 1000).toFixed(1)} s`);
  if (flag("--json")) (await import("node:fs")).writeFileSync(flag("--json"), JSON.stringify({ causes, results: results.map(row => ({ ...row, violations: row.violations.slice(0, 50) })) }, null, 1));
}
