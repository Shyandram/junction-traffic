// G12 F0, Task 14: the co-sim boundary contract between a SUMO background freeway and Junction hotspot windows (spec §3.4).
// New-file module: no existing module imports it, and it changes no engine behaviour. The cosim/ files are imported read-only.
//
// Contract pieces:
//   - boundaryTransfer: the Lebacque demand/supply minimum at a boundary (meso spec §6.2).
//   - createCosimLedger: the repo's two-way identity, total only (R27), checked every step on the bidirectional path
//     (SumoReturnQueue custody), exactly the identity of cosim/boundary-transport.mjs:161-164 and the frame check's active + pending
//     (cosim/bridge.mjs:448-454). TraCI MIN_EXPECTED is recorded as a cross-check only.
//   - assertTeleportFree: teleports are an error in co-simulation (spec §3.4, §7.1).
//   - assertStepAlignment: both sides step 0.1 s (spec §3.4).
//   - cutFreewayWindow: the hotspot sub-map of a Task 7 template.
//
// TraCI constants come from the public "Simulation Value Retrieval" page at tag v1_28_0 (TraCI/Simulation_Value_Retrieval.md:29, :36;
// quoted in docs/superpowers/research/2026-11-27-g12-f0-results/provenance.md). No SUMO source is read.
//
// Window cut, choices flagged:
//   - [選擇] A lane that crosses both window bounds is split into an entry piece `<id>@in` and an exit piece `<id>@out`. The cosim lane
//     index counts a lane as an entry only with a successor and as an exit only with a predecessor (cosim/lane-map.mjs:25-28), so an
//     unsplit through lane would be isolated and never handed over. The exit piece is the last WINDOW_EXIT_PIECE_M = 25 m of the
//     window. Its length is a free [選擇]: it reuses MATCH.exit_window_m (cosim/lane-map.mjs:9), but matchLanes maps the last 25 m of
//     an exit lane of any length, so nothing requires it. What binds is that the split lies downstream of every required zone, so
//     to_m must be at least the last required zone's end + 25 m. The split sits at the downstream end because CorridorWorld plans a required transfer only from a zone on the arrival's own start
//     lane (research/corridor-lane-change.mjs requiredEntry, `zones.get(stage.lane)` with stage 0 the start lane), so an exit's
//     required zones must stay on the entry pieces. Zones on split lanes are split at the same station; a required zone that the
//     split cuts throws.
//   - Carry A-2 (Task 7 review). A boundary hand-in places the vehicle at its projected front on the entry lane (cosim/bridge.mjs
//     #arrival, entry_front_s_m >= the vehicle length), and boundary arrivals never pass freewayScenario's arrival ban
//     (research/freeway-template.mjs:772). So a window bound inside an acceleration, deceleration or dead-end ramp-acceleration lane
//     would hand vehicles in (or out) on an added lane's taper or parallel part. The cut throws instead: windows never cut added lanes.
//     A bound exactly on an added lane's start or end (a taper start, a nose, an end-merge seam) throws too (fix round 1, I3): at a
//     taper start the added lane would begin at the bound, and at a seam the merge zone would be dropped with the converging lane left
//     as an exit lane.
//     A deceleration lane wholly inside a window has no predecessor (it is entered by zones), so the cosim lane index lists it as a
//     source. It is classified as zone-entered before any bound test, `window.entry_lane_ids` excludes it, and restrictHandIn drops
//     it from the lane table, so the probe hands in only on the lanes at the upstream bound.
//   - Ruling F0-T14f: a window cannot contain or touch a dead-end entrance. Its single lane (`ramp_acceleration`, ramp stub plus
//     parallel lane) has no successor, and cosim/lane-map.mjs:25-28 never counts a lane with no successor as an entry, so SUMO could
//     never hand the ramp's traffic in. cosim/ is not edited; the cut throws for any window that meets the lane, including a bound on
//     the pre-nose ramp stub, which is not an added lane.
//   - Every other lane without a predecessor in the window must start at the upstream bound, and every lane without a successor must
//     end at the downstream bound. Otherwise SUMO would depart vehicles inside the window (a ramp start), or Junction would end trips
//     inside it where no SUMO lane can take them back (a ramp end: cosim/return-traffic.mjs:26 needs room on the receiving lane).
//   - A merge zone is kept when its seam and its whole hold lie inside the window; a seam inside the window whose hold the upstream
//     bound cuts throws. In templates the hold (35 m) lies inside the acceleration lane, so the A-2 bound rule fires first; the
//     throw is a guard for maps whose hold is longer than the acceleration lane (tested on a widened hold).
//   - The cut keeps the template's `check`, `layout` and `defaults` (they describe the full template) and adds `window`.
import { MATCH } from '../cosim/lane-map.mjs';
import { VAR } from '../cosim/traci.mjs';
import { engineStations, validateCenterlineProfile } from './freeway-geometry.mjs';
import { freewayScenario } from './freeway-template.mjs';
import { validateMap } from './road-map.mjs';

// TraCI "Simulation Value Retrieval" (v1_28_0) :29: "number of vehicles that start to teleport (id 0x75) | int | The number of
// vehicles which started to teleport in this time step."
export const STARTING_TELEPORT_NUMBER = 0x75;
// :36: "minimum number of vehicles that are still expected to leave the net (id 0x7d)"; the repo constant (cosim/traci.mjs:23).
export const MIN_EXPECTED = VAR.MIN_EXPECTED;
// :49: "delta T (id 0x7b) | double | Returns the length of one simulation step in seconds."
export const DELTA_T = 0x7b;
export const SUMO_STEP_S = 0.1; // spec §3.4: both sides step 0.1 s
export const JUNCTION_STEP_NS = 100_000_000; // spec §3.4; freewayScenario step_ns default
export const WINDOW_EXIT_PIECE_M = MATCH.exit_window_m; // cosim/lane-map.mjs:9
// The boundary keys of cosim/synthetic-live.test.mjs:157.
export const BOUNDARY_CLOSED_LOOP = Object.freeze({ model: 'lane-following-v1', external_flow: true, boundary_exchange: 'synchronous-v1' });

const COUNT_TERMS_LIST = ['departed', 'arrived', 'removed', 'sumo_tracked', 'junction_held', 'in_handover', 'junction_active', 'junction_pending'];
const ADDED_ROLES = new Set(['acceleration', 'deceleration', 'ramp_acceleration']); // research/freeway-template.mjs:75
const ZONE_ENTERED_ROLES = new Set(['deceleration']); // research/freeway-template.mjs:373-374: decel lanes have no predecessor
const SNAP_M = 1e-6; // numerical, as research/freeway-template.mjs:73
const FRAME_TOL_M = 1e-4; // numerical, as research/freeway-equivalence.mjs referenceFrame

const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const isCount = (x) => Number.isSafeInteger(x) && x >= 0;
const fmt = (s) => String(Math.round(s * 10) / 10);
const fail = (message) => { throw new Error(message); };

// ---------------------------------------------------------------------------------------------------------------
// Transfer, ledger, teleports, steps.

/** Meso spec §6.2: the boundary flow is the smaller of the upstream demand and the downstream supply; the rest waits upstream. */
export function boundaryTransfer({ demand_veh, supply_veh } = {}) {
  if (!isCount(demand_veh) || !isCount(supply_veh)) fail('boundaryTransfer: demand_veh and supply_veh must be non-negative integers');
  const transfer_veh = Math.min(demand_veh, supply_veh);
  return { transfer_veh, held_upstream_veh: demand_veh - transfer_veh };
}

const termLine = (t) => `[terms: ${[...COUNT_TERMS_LIST, 'min_expected'].map((k) => `${k}=${t?.[k]}`).join(' ')}]`;

export class CosimConservationError extends Error {
  constructor(step, terms, problem) {
    super(`Co-simulation conservation failed at step ${step}: ${problem} ${termLine(terms)}`);
    this.name = 'CosimConservationError';
    this.step = step;
    this.terms = terms;
    this.problem = problem;
  }
}

const COUNT_TERMS = COUNT_TERMS_LIST;

/**
 * The ledger's terms from the live objects of one bidirectional step (R27):
 *   departed/arrived/removed = bridge.totals; sumo_tracked = bridge.vehicles.size; junction_held = custody.coreCount;
 *   in_handover = custody.waitingCount; junction_active/pending = the session check; min_expected = TraCI 0x7d.
 * `departed` counts first departures only: a vehicle re-inserted after Junction custody is resumed (bridge.resume), not departed
 * again (cosim/boundary-transport.mjs:94-97).
 */
export function cosimLedgerTerms({ bridge, custody, check, simulation }) {
  return {
    departed: bridge.totals.departed, arrived: bridge.totals.arrived, removed: bridge.totals.removed, sumo_tracked: bridge.vehicles.size,
    junction_held: custody.coreCount, in_handover: custody.waitingCount, junction_active: check.active, junction_pending: check.pending,
    session_problems: [...check.problems], min_expected: simulation?.[MIN_EXPECTED]
  };
}

/** R27: the two-way identity, checked every step, total only. A violation throws CosimConservationError at once. */
export function createCosimLedger() {
  const records = [];
  const found = [];
  const raise = (step, terms, problem) => {
    const error = new CosimConservationError(step, terms, problem);
    found.push({ step, problem, terms });
    throw error;
  };
  return {
    record(step, terms) {
      const expected = records.length === 0 ? null : records.at(-1).step + 1;
      if (!Number.isSafeInteger(step) || step < 1 || (expected !== null && step !== expected)) {
        fail(`cosim ledger: expected step ${expected ?? 'a positive integer'}, got ${step}`);
      }
      if (!isObj(terms)) fail('cosim ledger: terms must be an object');
      for (const key of COUNT_TERMS) if (!isCount(terms[key])) fail(`cosim ledger: ${key} must be a non-negative integer at step ${step}`);
      if (!Array.isArray(terms.session_problems)) fail(`cosim ledger: session_problems must be an array at step ${step}`);
      const t = terms;
      const row = { step, ...Object.fromEntries(COUNT_TERMS.map((k) => [k, t[k]])), min_expected: t.min_expected,
        ...(t.by_class !== undefined && { by_class: { ...t.by_class } }) };
      records.push(row);
      // The ledger's own numbers first: a live loss also trips the session's identity (cosim/boundary-transport.mjs:161-164), whose
      // problem string carries no counts.
      const problems = [];
      const right = t.arrived + t.removed + t.sumo_tracked + t.junction_held + t.in_handover;
      if (t.departed !== right) {
        problems.push(`departed ${t.departed} != arrived ${t.arrived} + removed ${t.removed} + sumo_tracked ${t.sumo_tracked} + `
          + `junction_held ${t.junction_held} + in_handover ${t.in_handover}`);
      }
      if (t.junction_held !== t.junction_active + t.junction_pending) {
        problems.push(`junction_held ${t.junction_held} != junction_active ${t.junction_active} + junction_pending ${t.junction_pending}`);
      }
      if (t.session_problems.length > 0) problems.push(`session problems: ${t.session_problems.join('; ')}`);
      if (problems.length > 0) raise(step, t, problems.join('; '));
      if (t.by_class !== undefined) {
        // A Junction-side report from the custody records; never compared with a SUMO class count.
        if (!isObj(t.by_class) || !Object.values(t.by_class).every(isCount)) fail(`cosim ledger: by_class must map classes to counts at step ${step}`);
        const sum = Object.values(t.by_class).reduce((n, v) => n + v, 0);
        if (sum !== t.junction_held) raise(step, t, `by_class sums to ${sum} != junction_held ${t.junction_held}`);
      }
    },
    violations: () => found.map((v) => ({ ...v })),
    get steps() { return records.length; },
    get records() { return records; }
  };
}

/** Teleports are an error in co-simulation (spec §3.4); `count` is TraCI 0x75 for the step. */
export function assertTeleportFree(count, step) {
  if (!Number.isSafeInteger(count) || count < 0) fail(`step ${step}: the SUMO teleport count (TraCI 0x75) must be a non-negative integer, got ${count}`);
  if (count !== 0) fail(`SUMO teleport at step ${step}: ${count} SUMO vehicle(s) started to teleport (TraCI 0x75); teleports are an error in co-simulation (spec §3.4)`);
}

/** Spec §3.4: one 0.1 s step on both sides, exchanged once per step. The sumo default --step-length is 1 s (spec §7.1). */
export function assertStepAlignment({ sumo_step_s, junction_step_ns } = {}) {
  if (sumo_step_s !== SUMO_STEP_S) {
    fail(`step alignment: SUMO step ${sumo_step_s} s must be ${SUMO_STEP_S} s (spec §3.4); the sumo default --step-length is 1 s, so pass it (spec §7.1)`);
  }
  if (junction_step_ns !== JUNCTION_STEP_NS) fail(`step alignment: Junction step ${junction_step_ns} ns must be ${JUNCTION_STEP_NS} ns (spec §3.4)`);
}

// ---------------------------------------------------------------------------------------------------------------
// Window cut.

/** Reference stations of every lane vertex, from lane 0's chain (the reference alignment, research/freeway-template.mjs:4-5). */
function referenceStations(map) {
  const lanes = new Map(map.lanes.map((l) => [l.id, l]));
  const R = [];
  for (let l = lanes.get('through-0'); l; ) {
    const st = engineStations(l.centerline_m).map((x) => l.reference_s_m[0] + x);
    R.push(...(R.length === 0 ? st : st.slice(1)));
    const next = l.successors.map((id) => lanes.get(id)).filter((n) => n.element_role === 'through' && n.through_index === 0);
    l = next[0];
  }
  if (R.length === 0) fail('Invalid freeway window: the template has no through-0 lane');
  const out = new Map();
  for (const l of map.lanes) {
    let ia = -1;
    for (let i = 0; i < R.length; i += 1) if (Math.abs(R[i] - l.reference_s_m[0]) <= FRAME_TOL_M) { ia = i; break; }
    const n = l.centerline_m.length;
    if (ia < 0 || ia + n - 1 >= R.length || Math.abs(R[ia + n - 1] - l.reference_s_m[1]) > FRAME_TOL_M) {
      fail(`internal: lane ${l.id} is not a run of reference vertices`);
    }
    out.set(l.id, R.slice(ia, ia + n));
  }
  return out;
}

const lerp = (a, b, f) => a + (b - a) * f;

/** A copy of `lane` between reference stations a < b. Points inserted on a chord keep the polyline and its engine stations. */
function clipLane(lane, RS, a, b, id) {
  const P = lane.centerline_m;
  const pr = lane.centerline_profile;
  const keys = ['s_m', 'curvature_per_m', 'curvature_in_per_m', 'superelevation', 'grade_pct', 'heading_rad'];
  const out = { pts: [], rs: [], src: [], ...Object.fromEntries(keys.map((k) => [k, pr[k] == null ? null : []])) };
  const pushVertex = (i) => {
    out.pts.push([...P[i]]); out.rs.push(RS[i]); out.src.push(pr.source[i]);
    for (const k of keys) if (out[k]) out[k].push(pr[k][i]);
  };
  const pushAt = (S) => {
    let i = 0;
    while (i + 2 < RS.length && RS[i + 1] <= S) i += 1;
    if (Math.abs(RS[i] - S) <= SNAP_M) return pushVertex(i);
    if (Math.abs(RS[i + 1] - S) <= SNAP_M) return pushVertex(i + 1);
    const f = (S - RS[i]) / (RS[i + 1] - RS[i]);
    out.pts.push(P[i].map((v, n) => lerp(v, P[i + 1][n], f))); out.rs.push(S); out.src.push(pr.source[i]);
    const k = lerp(pr.curvature_per_m[i], pr.curvature_in_per_m[i + 1], f); // interior of the chord, as freeway-template.mjs augment
    for (const key of keys) {
      if (!out[key]) continue;
      out[key].push(key === 'curvature_per_m' || key === 'curvature_in_per_m' ? k : lerp(pr[key][i], pr[key][i + 1], f));
    }
  };
  pushAt(a);
  for (let i = 0; i < RS.length; i += 1) if (RS[i] > a + SNAP_M && RS[i] < b - SNAP_M) pushVertex(i);
  pushAt(b);
  const s0 = out.s_m[0];
  const profile = { s_m: out.s_m.map((s) => s - s0), curvature_per_m: out.curvature_per_m, curvature_in_per_m: out.curvature_in_per_m,
    source: out.src, superelevation: out.superelevation, grade_pct: out.grade_pct, heading_rad: out.heading_rad,
    ...(pr.max_outward_offset_m !== undefined && { max_outward_offset_m: pr.max_outward_offset_m }) };
  const next = { ...structuredClone(lane), id, centerline_m: out.pts, centerline_profile: profile, reference_s_m: [a, b] };
  validateCenterlineProfile(next);
  return { lane: next, rs: out.rs, st: engineStations(out.pts) };
}

/** Lane-local engine station of reference station S on a piece (linear within a chord, F0-T3a). */
function localOn(piece, S) {
  const { rs, st } = piece;
  if (S <= rs[0]) return 0;
  if (S >= rs.at(-1)) return st.at(-1);
  let i = 0;
  while (i + 2 < rs.length && rs[i + 1] < S) i += 1;
  return st[i] + ((S - rs[i]) / (rs[i + 1] - rs[i])) * (st[i + 1] - st[i]);
}
/** Reference station of lane-local station x on a lane with reference stations RS. */
function referenceOn(lane, RS, x) {
  const st = engineStations(lane.centerline_m);
  if (x <= 0) return RS[0];
  if (x >= st.at(-1)) return RS.at(-1);
  let i = 0;
  while (i + 2 < st.length && st[i + 1] < x) i += 1;
  return RS[i] + ((x - st[i]) / (st[i + 1] - st[i])) * (RS[i + 1] - RS[i]);
}

/**
 * The hotspot sub-map of a Task 7 template between reference stations from_m < to_m (spec §3.4). Lanes are clipped at the bounds; a
 * lane crossing the upstream bound is an entry lane and one crossing the downstream bound an exit lane. Zones are clipped with the
 * lanes; a required zone the cut splits throws "window cuts required zone <id>". Returns a template that freewayScenario accepts.
 */
export function cutFreewayWindow(template, { from_m, to_m } = {}) {
  if (!isObj(template) || !isObj(template.map) || !isObj(template.lowering) || !isObj(template.rules)) {
    fail('Invalid freeway window: template must come from buildFreewayTemplate');
  }
  // Final-review m-5: as the runner does, only a buildable template (check.buildable === true) is cut; false and "unknown" are refused.
  if (template.check?.buildable !== true) {
    fail(`Invalid freeway window: the template is not buildable (check.buildable is ${JSON.stringify(template.check?.buildable)})`);
  }
  const { map } = template;
  const L = Math.max(...map.lanes.map((l) => l.reference_s_m[1]));
  if (!finite(from_m) || !finite(to_m) || from_m < 0 || to_m > L + SNAP_M || !(from_m < to_m)) {
    fail(`Invalid freeway window: [${from_m}, ${to_m}] must lie inside the mainline [0, ${fmt(L)}] with from_m < to_m`);
  }
  const split = to_m - WINDOW_EXIT_PIECE_M;
  if (!(split - from_m > SNAP_M)) fail(`Invalid freeway window: [${from_m}, ${to_m}] must be longer than the ${WINDOW_EXIT_PIECE_M} m exit piece`);
  const RS = referenceStations(map);

  // Ruling F0-T14f: no window meets a dead-end entrance.
  for (const l of map.lanes) {
    if (l.element_role !== 'ramp_acceleration') continue;
    const [a, b] = l.reference_s_m;
    if (b >= from_m - SNAP_M && a <= to_m + SNAP_M) {
      fail(`window [${fmt(from_m)}, ${fmt(to_m)}] touches dead-end entrance lane ${l.id} [${fmt(a)}, ${fmt(b)}]; F0 windows cannot contain or touch `
        + 'a dead-end entrance: a lane with no successor is never a boundary entry (cosim/lane-map.mjs:25-28)');
    }
  }
  // Carry A-2: no bound inside an added lane, or on its start or end (a taper start, a nose, a merge seam). Task 14 r-m1: only an
  // added lane that lies (even partly) inside the window counts; one wholly outside is dropped by the cut, so a bound on its start
  // or end is harmless (from_m at its end, or to_m at its start).
  for (const l of map.lanes) {
    if (!ADDED_ROLES.has(l.element_role)) continue;
    const [a, b] = l.reference_s_m;
    if (!(b > from_m + SNAP_M && a < to_m - SNAP_M)) continue;
    for (const S of [from_m, to_m]) {
      if (S > a + SNAP_M && S < b - SNAP_M) {
        fail(`window bound at ${fmt(S)} cuts ${l.element_role} lane ${l.id}; a boundary hand-in cannot start on an added lane (freeway-template.mjs:772)`);
      }
      if (Math.abs(S - a) <= SNAP_M || Math.abs(S - b) <= SNAP_M) {
        fail(`window bound at ${fmt(S)} is on the ${Math.abs(S - a) <= SNAP_M ? 'start' : 'end'} of ${l.element_role} lane ${l.id} `
          + '(an element station: a taper start, a nose or a merge seam); window bounds must lie clear of added lanes');
      }
    }
  }

  // Lanes.
  const kept = map.lanes.filter((l) => l.reference_s_m[1] > from_m + SNAP_M && l.reference_s_m[0] < to_m - SNAP_M);
  const keptIds = new Set(kept.map((l) => l.id));
  const pieces = new Map(); // original id -> [{ lane, rs, st }] in station order
  for (const l of kept) {
    const a = Math.max(l.reference_s_m[0], from_m);
    const b = Math.min(l.reference_s_m[1], to_m);
    const both = l.reference_s_m[0] < from_m + SNAP_M && l.reference_s_m[1] > to_m - SNAP_M;
    pieces.set(l.id, both
      ? [clipLane(l, RS.get(l.id), a, split, `${l.id}@in`), clipLane(l, RS.get(l.id), split, b, `${l.id}@out`)]
      : [clipLane(l, RS.get(l.id), a, b, l.id)]);
  }
  const first = (id) => pieces.get(id)[0].lane.id;
  const last = (id) => pieces.get(id).at(-1).lane.id;
  for (const [id, list] of pieces) {
    if (list.length === 2) list[0].lane.successors = [list[1].lane.id];
    const own = map.lanes.find((l) => l.id === id);
    list.at(-1).lane.successors = own.successors.filter((s) => keptIds.has(s)).map(first);
  }
  const lanes = [...pieces.values()].flatMap((list) => list.map((p) => p.lane));
  const predecessors = new Set(lanes.flatMap((l) => l.successors));
  const entry_lane_ids = [];
  const exit_lane_ids = [];
  for (const l of lanes) {
    const [a, b] = l.reference_s_m;
    if (!predecessors.has(l.id) && !ZONE_ENTERED_ROLES.has(l.element_role)) { // zone-entered lanes are never entries (I3)
      if (Math.abs(a - from_m) <= SNAP_M) entry_lane_ids.push(l.id);
      else {
        fail(`window lane ${l.id} starts at ${fmt(a)} inside the window with no predecessor; entry lanes must start at the window bound`);
      }
    }
    if (l.successors.length === 0) {
      if (Math.abs(b - to_m) <= SNAP_M) exit_lane_ids.push(l.id);
      else fail(`window lane ${l.id} ends at ${fmt(b)} inside the window with no successor; exit lanes must end at the window bound`);
    }
  }

  // Zones, by reference span. A zone is split at the exit-piece station when its lanes are.
  const pieceAt = (id, a, b) => pieces.get(id).find((p) => p.rs[0] <= a + SNAP_M && b <= p.rs.at(-1) + SNAP_M);
  const zones = [];
  for (const z of map.lane_change_zones) {
    if (!keptIds.has(z.source_lane_id) || !keptIds.has(z.target_lane_id)) continue; // a dropped lane lies wholly outside the window
    const src = map.lanes.find((l) => l.id === z.source_lane_id);
    const [za, zb] = z.source_s_m.map((x) => referenceOn(src, RS.get(src.id), x));
    if (zb <= from_m + SNAP_M || za >= to_m - SNAP_M) continue;
    const a = Math.max(za, from_m);
    const b = Math.min(zb, to_m);
    const cuts = [a, ...(pieces.get(z.source_lane_id).length + pieces.get(z.target_lane_id).length > 2 && split > a + SNAP_M && split < b - SNAP_M ? [split] : []), b];
    const required = z.trigger === undefined;
    if (required && (a > za + SNAP_M || b < zb - SNAP_M || cuts.length > 2)) fail(`window cuts required zone ${z.id}`);
    for (let i = 0; i + 1 < cuts.length; i += 1) {
      const [p, q] = [cuts[i], cuts[i + 1]];
      if (!(q - p > SNAP_M)) continue;
      const s = pieceAt(z.source_lane_id, p, q);
      const t = pieceAt(z.target_lane_id, p, q);
      if (!s || !t) fail(`internal: zone ${z.id} has no lane piece over [${fmt(p)}, ${fmt(q)}]`);
      const suffix = cuts.length > 2 ? (p < split ? '@in' : '@out') : '';
      zones.push({ ...structuredClone(z), id: `${z.id}${suffix}`, source_lane_id: s.lane.id, target_lane_id: t.lane.id,
        source_s_m: [localOn(s, p), localOn(s, q)], target_s_m: [localOn(t, p), localOn(t, q)] });
    }
  }

  // Merge zones: the seam and its hold inside the window.
  const seams = new Map(template.lowering.merge_seams.map((m) => [m.target_lane_id, m.station_m]));
  const mergeZones = [];
  for (const mz of map.merge_zones ?? []) {
    const station = seams.get(mz.target_lane_id);
    if (!finite(station) || station <= from_m + SNAP_M || station >= to_m - SNAP_M) continue;
    if (station - mz.hold_distance_m < from_m - SNAP_M) fail(`window cuts the merge hold of the seam at ${fmt(station)}`);
    mergeZones.push({ ...structuredClone(mz), target_lane_id: first(mz.target_lane_id), approach_lane_ids: mz.approach_lane_ids.map(last) });
  }

  // Sections: clipped, split at the exit piece, naming the pieces present.
  const sections = [];
  for (const sec of map.sections ?? []) {
    const a = Math.max(sec.start_m, from_m);
    const b = Math.min(sec.end_m, to_m);
    if (!(b - a > SNAP_M)) continue;
    for (const [p, q] of split > a + SNAP_M && split < b - SNAP_M ? [[a, split], [split, b]] : [[a, b]]) {
      const ids = sec.lane_ids.filter((id) => keptIds.has(id)).map((id) => pieceAt(id, p, q)?.lane.id).filter((id) => id !== undefined);
      sections.push({ ...structuredClone(sec), start_m: p, end_m: q, lane_ids: ids });
    }
  }

  const windowMap = { ...structuredClone(map), lanes, lane_change_zones: zones, sections };
  delete windowMap.merge_zones;
  if (mergeZones.length > 0) windowMap.merge_zones = mergeZones;
  validateMap(windowMap);

  const present = (id) => pieces.has(id);
  const lowering = {
    ...structuredClone(template.lowering),
    // An exit's required zones lie on the entry pieces, so its chain names those.
    exits: template.lowering.exits.filter((x) => present(x.ramp_lane_id)).map((x) => ({ ...x, ramp_lane_id: first(x.ramp_lane_id),
      lane0_lane_id: first(x.lane0_lane_id), chain_lane_ids: x.chain_lane_ids.filter(present).map(first) })),
    entrances: template.lowering.entrances.filter((e) => present(e.ramp_lane_id)).map((e) => ({ ...e, ramp_lane_id: first(e.ramp_lane_id) })),
    merge_seams: template.lowering.merge_seams.filter((m) => present(m.target_lane_id) && mergeZones.some((z) => z.target_lane_id === first(m.target_lane_id)))
      .map((m) => ({ ...m, target_lane_id: first(m.target_lane_id), approach_lane_ids: m.approach_lane_ids.map(last) }))
  };
  const layers = structuredClone(template.layers ?? {});
  for (const c of layers.class_speed_limits ?? []) c.lane_ids = c.lane_ids.filter(present).flatMap((id) => pieces.get(id).map((p) => p.lane.id));
  return {
    ...template, map: windowMap, layers, lowering,
    window: { from_m, to_m, exit_piece_m: WINDOW_EXIT_PIECE_M, split_m: split, entry_lane_ids: entry_lane_ids.sort(), exit_lane_ids: exit_lane_ids.sort(),
      template_length_m: L }
  };
}

/** The hotspot scenario: freewayScenario with the boundary keys and no scheduled arrivals (all traffic comes from SUMO). */
export function hotspotScenario(window, { duration_ticks, seed } = {}) {
  return freewayScenario(window, { arrivals: [], duration_ticks, seed, closed_loop: { ...BOUNDARY_CLOSED_LOOP } });
}

/**
 * Carry A-2 in the lane table: keep only the window's entry lanes at the upstream bound as hand-in targets. The cosim lane index lists
 * a zone-entered deceleration lane as a source (cosim/lane-map.mjs:25-27); this drops it. Mutates and returns `table`.
 */
export function restrictHandIn(table, window) {
  const allowed = new Set(window.window.entry_lane_ids);
  for (const [sumoLane, ids] of [...table.entryBySumoLane]) {
    const keep = ids.filter((id) => allowed.has(id));
    if (keep.length) table.entryBySumoLane.set(sumoLane, keep);
    else table.entryBySumoLane.delete(sumoLane);
  }
  return table;
}

/**
 * Re-entry guard (F0-T14d). OneWayBridge names a SUMO vehicle's n-th hand-in "sumo:<id>~<n>" (cosim/bridge.mjs tripId). On a road
 * where a returned vehicle never meets another window, a second hand-in is a re-entry: the bridge would place the vehicle at the end
 * of the entry piece, a silent backward jump. `requested` is a frame's boundary.requested.
 */
export function assertNoReentry(requested, step) {
  for (const { id } of requested) {
    const at = id.lastIndexOf('~');
    if (at >= 0) fail(`step ${step}: SUMO vehicle ${id.slice('sumo:'.length, at)} was handed to Junction a second time (${id})`);
  }
}

const SERIES_COLUMNS = ['step', ...COUNT_TERMS_LIST, 'min_expected'];

/**
 * The per-step ledger rows as columns, for the probe JSON (fix round 1, m5), with the identity recounted and the min_expected
 * cross-check residual min_expected - (sumo_tracked + in_handover + trips_scheduled - departed).
 */
export function ledgerSeries(records, { trips_scheduled }) {
  const rows = records.map((r) => SERIES_COLUMNS.map((k) => r[k] ?? null));
  let identity_failures = 0;
  let min = null;
  let max = null;
  for (const r of records) {
    if (r.departed !== r.arrived + r.removed + r.sumo_tracked + r.junction_held + r.in_handover || r.junction_held !== r.junction_active + r.junction_pending) {
      identity_failures += 1;
    }
    if (finite(r.min_expected)) {
      const d = r.min_expected - (r.sumo_tracked + r.in_handover + trips_scheduled - r.departed);
      min = min === null ? d : Math.min(min, d);
      max = max === null ? d : Math.max(max, d);
    }
  }
  return { columns: SERIES_COLUMNS, rows, identity_failures,
    min_expected_residual: { min, max, note: 'min_expected - (sumo_tracked + in_handover + trips_scheduled - departed); recorded, never checked (R27)' } };
}
