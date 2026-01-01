// G12 F0, Task 7: the freeway template skeleton. It lowers the Task 3-6 modules into a `connected-3d-v1` road map and a
// CorridorWorld scenario. New-file module: no existing module imports it, and it changes no engine behaviour.
//
// Geometry. The reference alignment is lane 0's centerline, densified by freeway-geometry.mjs with `max_outward_offset_m` set
// to the outermost lane offset (F0-T3b). Lane k sits k x width to the left; added lanes (acceleration, deceleration) and the
// ramp stubs sit one width to the right. Every station here is an ENGINE station along the reference (cumulative 3D chord,
// `engineStations`, ruling F0-T3a): element stations, lane extents, zone spans, seams and holds. A station is written into a
// lane's `source_s_m`/`target_s_m` by reading that lane's own engine stations at the reference's fractional point index
// (R30 "Lane-local s"), so an offset lane downstream of a curve gets its own, shorter or longer, s.
// Points are inserted on the reference chords at every lane start, lane end, taper corner and seam, so cut lanes share an
// exact vertex. Inserting a point on a chord changes neither the polyline nor its engine stations.
//
// Lane ids (R30). A through lane is one id, `through-k`, from the mainline start to the end. Under the "end-merge" switch value
// lane 0 is cut at each entrance seam: `through-0`, `through-0.1`, ... Entrances: under "end-merge" a ramp stub `ramp-<id>`
// feeds `accel-<id>`, which tapers onto lane 0's centerline and joins it at a zero-length seam (a `merge_zones` row); under
// "dead-end" `ramp-<id>` is one lane from the ramp start to the dead end, with no successor. Exits: `decel-<id>` feeds the ramp
// stub `ramp-<id>`.
//
// F0 approximations and choices, all flagged:
//   - Ramp stubs run parallel to the reference, one lane width to the right, for the element's required `ramp_length_m`
//     ([選擇]: no spec or repo value gives a ramp length or a divergence angle, so the stub neither diverges nor curves away).
//     Right-side lanes that would overlap in station are rejected.
//   - [選擇], heuristic, ruling F0-T7d: an end-merge acceleration path converges onto lane 0 over the last min(AT, 35 m) before
//     the seam, inside the merge hold. The 35 m reuses CONFLUENCE_HOLD_M (research/ankeng-ramp-model.mjs:17; RECEIVER_TAPER_M
//     = 35 at :10 is the closer precedent, a 35 m taper into a join). It was adopted after a run output (222 overlapping
//     footprint frames with the full AT = 85 m at Vd 100, where car bodies meet about 43 m before the seam), not swept. Ankeng
//     sized its hold to its site's footprints; here the path is sized to the hold, the reverse direction. The Task 7 review
//     probe found no overlap for articulated, heavy or bus vehicles on one layout (Vd 100, ramp 60, AT 85).
//     So the value was chosen in response to a run output: no sweep, an existing repo value reused, but chosen after a run. It awaits
//     the user's decision (final-gate.md 「需使用者決定：兩個由執行結果選出的值」).
//   - Ruling F0-T7f: every required window a seam, a merge guard or the path margin cuts is recorded in
//     `lowering.window_clips` and passed to the checker; one kept shorter than its R30 length makes `check.buildable` false.
//     Nothing left still throws (R30).
//   - R30's normal projection for the single-id dead-end lane: that lane is built on the reference's point indices, so the
//     fractional-index mapping is the normal projection on straight elements, and zones are straight-only. No separate
//     projection (and so no "has no normal projection" throw) is needed.
//   - Tapers are linear in station. A parallel exit's taper starts at lane 0's edge (-w/2) and reaches -w at the parallel start;
//     a dead-end acceleration lane tapers from -w to -w/2. A direct exit is a parallel lane at -w over [taper start, nose]: zones
//     are straight-only and need a parallel target (research/corridor-lane-change-geometry.mjs:86-90), so DS has no lateral taper.
//   - The single-id dead-end lane carries one speed limit (lanes are capped per lane only, R4): the ramp's [選擇].
//   - Offset lanes copy z, grade and superelevation from the reference (Task 3). A taper lane's s_m adds the lateral change.
//   - F0-T7a (controller ruling, a deviation from the brief): the map has NO shoulder lanes. Shoulders stay element records and
//     reach the checker only (F0-T4g). The engine's `PATH_MARGIN_M = 2.75` (research/corridor-lane-change-geometry.mjs:5)
//     rejects any other lane centerline within 2.75 m of a zone lane: a 1.8 m shoulder beside a 3.5 m lane is 2.65 m away.
//     Spike: a 1.8 m right shoulder throws, 2.0 m passes, a 1.0 m left shoulder throws. Shoulder use waits on the wait list.
//   - Discretionary zones are also clipped where another lane comes within that 2.75 m margin (a converging taper, a merging
//     ramp); this is the same engine check, resolved like R30's overlap and merge-guard checks. A required zone keeps its
//     downstream piece after a seam cut (R30) and every remaining piece after a path-margin cut.
//   - v0.4 T11a (rules register V-11, plan 2026-12-08-v04-freeway-cpp.md; replaces the T5 end-merge lowering, controller 12-08 because the exclusive end-merge guard
//     caps the lane at about 600 veh/h, merge-probe X2): `lane_drop` of the right-hand lane (lane_index 0, the default) is lowered, alone in its template (no
//     entrance, exit or second drop), as a dead-end lane that works like a dead-end acceleration lane. The dropped lane is `through-0`; it runs from the start to the
//     seam at `at_m + taper_length_m` (taper Vd/2 : 1 times the lane width, freeway-elements.mjs layoutLaneDrop, 規範 4.3.5, spec §5.2) with no successor, its
//     path converging linearly over the full design taper (at_m to the seam) to the shared edge with lane 1 (the mirror of the acceleration lane's taper to the
//     edge of lane 0). Lane 1 is not cut (`through-1`, one id). One required zone `req-<id>` carries through-0 into through-1 over the Sd window upstream of the
//     taper start ([選擇], the exit window length; no spec value gives one). No merge_zones row. A car that does not complete the transfer stops at the zone hold point and waits
//     (freewayScenario `dropped_lane_continuation` "wait", the default); "own-lane" gives a counted missed_exit and runs on to the dead end instead.
//   - F0 limitations (controller ruling F0-T7b; they throw "F0 template skeleton does not lower ..." or "... lowers ... only"):
//     lane_drop of any other lane, climbing_lane, weave and joined auxiliary lanes (F0-T4b), two-lane ramps (entrance and exit_parallel),
//     two-lane exit_direct, and left-side elements. Lane drops and climbing lanes need their own exit mechanism (design work).
//     The checker still checks them; CorridorWorld cannot run them in F0.
//   - F0-T7c: freewayScenario takes `following` and `leader_headway_s` only from the caller's closed_loop; it adds `model` alone.
//
// G12 F1 Task 9 (F1-R5, C-181, 待簽核): under lowering "f1" a layout with a joined auxiliary lane (F0-T4b) lowers each pair as one lane id,
// `ramp-<entrance>`: the entrance ramp stub, then the auxiliary lane from the entrance nose to the exit nose (role `ramp_acceleration`,
// element_id the entrance), whose successor is `ramp-<exit>`. There is no `decel-<exit>`. Two required car zones run in opposite directions
// over [entrance nose, exit nose): `req-<entrance>` (weave lane to through-0) and `req-<exit>-0` (through-0 to weave lane). The exit's
// k -> k-1 windows are anchored at the entrance nose (s_x), so the exit-bound chain reaches lane 0 before the weave. A deceleration head
// upstream of the entrance nose (exit taper start before the entrance nose) is a layout lane and a checker input only [選擇], and so is
// an acceleration tail past the exit nose (F1-C10, as F0-T4b lays it out). A weave zone shorter than one transition length
// max(width x 8, mainline limit x 3) (research/corridor-lane-change.mjs:124, :273, C-172) makes `check.buildable` false.
//
// G12 F1 Task 13 (F1-R7, C-183, 待簽核): under lowering "f1" a required zone (or a piece of one) that touches an arc or clothoid is emitted with
// `station_pairs_m` instead of the F0 straight-only throw. The pairs are the two lanes' engine stations at the shared reference point indices
// inside the piece, plus the piece's two end stations read on their chords (inserting a point on a chord changes neither polyline nor stations);
// the pairs function throws, naming the zone, when a span's scale leaves the engine's 0.85 to 1.15 before `reset`. F1-C21 (P3): this F0 module
// imports no F1 module, so the F1 caller injects the function as the `zoneStationPairs` option; a curved required zone with none injected throws.
// A piece wholly on a straight keeps the straight form, so a straight carriageway lowers exactly as before. F1-C22: discretionary (dashed)
// pieces that touch an arc or clothoid get pairs the same way under f1 (a scale outside the bounds throws like a required zone); f0 clips dashed
// spans to the straight elements as before.
//
// G12 F1 Task 14 (F1-R9, C-185, U7, 待簽核): under lowering "f1" an `exit_parallel` or `entrance_parallel` with `ramp_lanes: 2` lowers (right side only).
// Two-lane exit: through-0 is cut at the nose into `through-0` and `through-0.x<id>` (cut kind "option-diverge" on the downstream piece); the upstream piece
// has two successors, the downstream piece and the inner ramp lane `ramp-<id>-1`. The added parallel lane `decel-<id>` feeds the outer ramp lane `ramp-<id>-0`.
// Both ramp lanes are translated copies of one shift curve over the stub (`ramp_length_m`): the committed reverseConnector (F1-R16, injected as the
// `reverseConnector` option, F1-C21) from the nose pose to the pose one lane width outward, `ramp_shift` { radius_m, spiral_length_m, emax? } with no default.
// A lane vertex sits on every reference vertex it needs (inserted at the curve's own vertices), so the lane is a run of reference vertices as the export and
// the measures require; the stub must lie on a straight mainline element. A `path_conflicts` row covers the through continuation and the inner branch from the
// nose to one lane width of separation (the end of the shift). Two-lane entrance: the inner ramp lane `ramp-<id>-1` continues as `add-<id>` (role
// "added_through", cut kind "lane-add") to the carriageway end; the outer ramp lane `ramp-<id>-0` is a dead-end acceleration lane (the F0 acceleration lane
// geometry, tapering to the edge of the added lane) with one required zone into `add-<id>` over [nose, ML end]. `lowering.shift_stubs` feeds the checker.
//
// The missed-exit continuation (R31) is set only where CorridorWorld accepts it: the start lane and every intermediate chain
// lane must reach the continuation by successors (research/corridor-lane-change.mjs:107-131). With one id per through lane
// that holds only for a lane-0 trip whose lane 0 is cut downstream of the exit (an end-merge seam).
import { DESIGN_CODE, decisionSightDistance, laneWidthRange } from './freeway-design-code.mjs';
import { densifyAlignment, engineStations, offsetAlignment, validateCenterlineProfile } from './freeway-geometry.mjs';
import { layoutFreewayElements, requiredWindowConflicts } from './freeway-elements.mjs';
import { resolveFreewayRules } from './freeway-rules.mjs';
import { legalDefaultPermissions, lowerAllowedTypes, resolveStaticPermissions } from './freeway-permissions.mjs';
import { checkFreewayDesign } from './freeway-checker.mjs';
import { createLaneNetwork, validateMap } from './road-map.mjs';
import { MERGE_OUTLET_CLEARANCE_M } from './corridor-merge-guard.mjs';
import { corridorVehicleFootprint } from './corridor-world.mjs';

const MODEL = 'lane-following-v1'; // research/corridor-world.mjs:133, required of every corridor scenario
// Today's end-merge hold: the Ankeng CONFLUENCE_HOLD_M (research/ankeng-ramp-model.mjs:17), as the brief states.
const MERGE_HOLD_M = 35;
export { MERGE_HOLD_M };
// F0-T7d: convergence shares today's hold value while its own distance awaits sign-off.
export const END_MERGE_CONVERGENCE_M = MERGE_HOLD_M;
// Mirrors of engine constants that are not exported (read-only use, so the template resolves the checks before reset does).
const PATH_MARGIN_M = 2.75; // research/corridor-lane-change-geometry.mjs:5
const ZONE_WIDTH_MIN_M = 3; // research/corridor-lane-change-geometry.mjs:96 (width >= 3 && width <= 5); the m-4 test reads the engine text
const ZONE_WIDTH_MAX_M = 5;
const MAX_REQUIRED_TRANSFERS = 4; // research/corridor-lane-change.mjs:18
const SNAP_M = 1e-6; // numerical: stations closer than this share a vertex
const DISCRETIONARY_CLASSES = ['car', 'motorcycle']; // research/corridor-lane-change.mjs:61-63 (R7, R30)
const ADDED_ROLES = new Set(['acceleration', 'deceleration', 'ramp_acceleration']);
const SUPPORTED = new Set(['entrance_parallel', 'exit_parallel', 'exit_direct', 'shoulder']);
// v0.4 T5: the closed_loop.freeway block (native/core/world, plan T4) and the classes a required zone gets one row for under class_lane_changes "on".
const FREEWAY_BLOCK_VERSION = 'g12-v1';
const CLASS_LANE_CHANGE_TYPES = ['bus', 'heavy_vehicle', 'articulated_vehicle']; // plan T4 Interfaces: car, bus, heavy_vehicle, articulated_vehicle
const RAMP_KINDS = new Set(['entrance_parallel', 'exit_parallel', 'exit_direct']);
const VD_ROWS = DESIGN_CODE['3.4'].rows.map((r) => r[0]); // F0-T2e: the spec rows
const SECTION_FD_REASON = 'reserved for F4; no fitted value'; // R22
const SHOULDER_NOTE = 'F0-T7a: no shoulder lanes in the map; shoulders are element records for the checker only. '
  + 'The engine PATH_MARGIN_M = 2.75 (research/corridor-lane-change-geometry.mjs:5) rejects a lane centerline within 2.75 m of a '
  + 'lane-change zone lane; spike: 1.8 m right shoulder throws, 2.0 m passes, 1.0 m left shoulder throws.';

// v0.4 T5: under class_lane_changes "on" a required zone also gets one row for each of these classes (the C++ core accepts them behind the switch).
const classLaneChange = (rules, type) => rules.class_lane_changes === 'on' && CLASS_LANE_CHANGE_TYPES.includes(type);
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const fmt = (s) => String(Math.round(s * 10) / 10);
function fail(message) {
  throw new Error(message);
}
const bad = (message) => fail(`Invalid freeway template: ${message}`);

// ---------------------------------------------------------------------------------------------------------------
// Intervals [a, b], a < b, sorted and disjoint.

function normalise(list) {
  const s = list.filter(([a, b]) => b - a > SNAP_M).map(([a, b]) => [a, b]).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const iv of s) {
    if (out.length > 0 && iv[0] <= out.at(-1)[1]) out.at(-1)[1] = Math.max(out.at(-1)[1], iv[1]);
    else out.push(iv);
  }
  return out;
}
function intersect(A, B) {
  const out = [];
  for (const [a, b] of A) for (const [c, d] of B) if (Math.min(b, d) > Math.max(a, c)) out.push([Math.max(a, c), Math.min(b, d)]);
  return normalise(out);
}
function subtract(A, F) {
  let cur = normalise(A);
  for (const [c, d] of F) {
    const next = [];
    for (const [a, b] of cur) {
      if (d <= a || c >= b) { next.push([a, b]); continue; }
      if (c > a) next.push([a, c]);
      if (d < b) next.push([d, b]);
    }
    cur = normalise(next);
  }
  return cur;
}

// ---------------------------------------------------------------------------------------------------------------
// Input

function readParams(params, equivalence, f1 = false) {
  if (!isObj(params)) bad('params must be an object');
  const m = params.mainline;
  if (!isObj(m)) bad('mainline is required');
  const vd = m.design_speed_kph;
  if (!VD_ROWS.includes(vd)) bad(`design speed ${vd} km/h has no row in the spec tables (F0-T2e; rows ${VD_ROWS.join(', ')})`);
  if (!Number.isInteger(m.lanes) || m.lanes < 1) bad('mainline.lanes must be an integer of at least 1');
  if (!finite(m.length_m) || !(m.length_m > 0)) bad('mainline.length_m must be positive');
  if (m.road_kind !== 'freeway' && m.road_kind !== 'expressway') bad('mainline.road_kind must be "freeway" or "expressway"');
  if (m.setting !== 'rural' && m.setting !== 'urban') bad('mainline.setting must be "rural" or "urban"');
  if (!finite(m.speed_limit_mps) || !(m.speed_limit_mps > 0)) bad('mainline.speed_limit_mps must be positive');
  if (m.grade_pct !== undefined && !finite(m.grade_pct)) bad('mainline.grade_pct must be finite');
  if (m.shoulder_width_m !== undefined && !(finite(m.shoulder_width_m) && m.shoulder_width_m > 0)) bad('mainline.shoulder_width_m must be positive');
  const defaults = [];
  let width;
  if (m.lane_width_m === undefined) {
    const cv = laneWidthRange(vd);
    if (cv.status !== 'value') bad(`mainline.lane_width_m is required: table ${cv.table} has no lane width at ${cv.cell}`);
    width = cv.min;
    defaults.push({ element_id: 'mainline', param: 'lane_width_m', value: width, source: 'minimum', table: cv.table, cell: `${cv.cell}: ${cv.min} to ${cv.max} m` });
  } else {
    if (!finite(m.lane_width_m) || !(m.lane_width_m > 0)) bad('mainline.lane_width_m must be positive');
    width = m.lane_width_m;
    defaults.push({ element_id: 'mainline', param: 'lane_width_m', value: width, source: 'user', table: '2.2.1', cell: 'lane width (user)' });
  }
  if (width < ZONE_WIDTH_MIN_M || width > ZONE_WIDTH_MAX_M) {
    bad(`lane_width_m ${width} is outside the corridor lane-change width 3 to 5 m (research/corridor-lane-change-geometry.mjs:89)`);
  }
  const alignment = m.alignment ?? [{ kind: 'line', length_m: m.length_m }];
  if (!Array.isArray(alignment) || alignment.length === 0) bad('mainline.alignment must be a non-empty element array');
  const total = alignment.reduce((s, e) => s + (e?.length_m ?? NaN), 0);
  if (!(Math.abs(total - m.length_m) <= 1e-6)) bad(`mainline.alignment lengths sum to ${total}, not length_m ${m.length_m}`);
  const hasArc = alignment.some((e) => e?.kind === 'arc');
  if (m.emax !== undefined && !(finite(m.emax) && m.emax > 0)) bad('mainline.emax must be a positive fraction');
  if (hasArc && m.emax === undefined) bad('mainline.emax is required when the alignment has an arc (table 3.4 column; no default)');
  const types = params.vehicle_types;
  if (!Array.isArray(types) || types.length === 0 || !types.every((t) => typeof t === 'string' && t !== '') || new Set(types).size !== types.length) {
    bad('vehicle_types must be a non-empty array of distinct type ids');
  }
  const spans = (key) => {
    const list = params.markings?.[key] ?? [];
    if (!Array.isArray(list) || !list.every((s) => Array.isArray(s) && s.length === 2 && s.every(finite) && s[0] < s[1] && s[0] >= 0)) {
      bad(`markings.${key} must be a list of [from_m, to_m] with 0 <= from_m < to_m`);
    }
    return list.map((s) => [...s]);
  };
  if (params.markings !== undefined && !isObj(params.markings)) bad('markings must be an object');
  const dashed = spans('dashed');
  const noChange = spans('no_change');
  const classLimits = params.class_speed_limits;
  if (classLimits !== undefined && !(Array.isArray(classLimits) && classLimits.every((c) => isObj(c) && types.includes(c.vehicle_class) && finite(c.speed_mps) && c.speed_mps > 0))) {
    bad('class_speed_limits must list { vehicle_class (one of vehicle_types), speed_mps > 0 }');
  }
  if (!Array.isArray(params.elements)) bad('elements must be an array');
  const layoutEls = [];
  const ramps = new Map();
  for (const el of params.elements) {
    if (!isObj(el)) bad('every element must be an object');
    if (f1 && el.kind === 'weave') { layoutEls.push({ ...el }); continue; } // a weave record is a checker input (spacing rows); the lane comes from the join
    if (el.kind === 'lane_drop') {
      // v0.4 T5: the right-hand lane only (lane_index 0, the default). The id and the station are checked by the layout.
      if ((el.lane_index ?? 0) !== 0) fail(`F0 template skeleton does not lower lane_drop yet: ${el.id ?? '(no id)'} (only lane_index 0, the right-hand lane)`);
      layoutEls.push({ ...el, lane_index: 0 });
      continue;
    }
    if (!SUPPORTED.has(el.kind)) fail(`F0 template skeleton does not lower ${el.kind} yet: ${el.id ?? '(no id)'}`);
    if (el.kind === 'shoulder') { layoutEls.push({ ...el }); continue; }
    if (typeof el.id !== 'string' || el.id === '') bad(`a ${el.kind} element needs an id`);
    if (el.side !== 'right' && !(f1 && el.side === 'left')) fail(`F0 template skeleton lowers right-side elements only: ${el.id}`); // F1-R6: left under f1
    if ((el.ramp_lanes ?? 1) !== 1) {
      if (!f1 || el.ramp_lanes !== 2) fail(`F0 template skeleton lowers one-lane ramps only: ${el.id}`);
      if (el.kind === 'exit_direct') fail(`exit_direct ${el.id}: the layout has no two-lane direct-exit form (F0 limitation)`);
      if (el.side !== 'right') fail(`two-lane ramp ${el.id}: F1 lowers right-side two-lane ramps only (F1-R9)`);
    }
    const { ramp_speed_limit_mps: limit, ramp_length_m: rampLength, ramp, ...rest } = el;
    let shift;
    if (f1 && rest.ramp_shift !== undefined) {
      shift = rest.ramp_shift;
      delete rest.ramp_shift;
      if (!(el.kind === 'exit_parallel' && el.ramp_lanes === 2)) bad(`ramp_shift applies to a two-lane exit only: ${el.id}`);
    }
    if (f1 && el.kind === 'exit_parallel' && el.ramp_lanes === 2) {
      if (!(isObj(shift) && finite(shift.radius_m) && shift.radius_m > 0 && finite(shift.spiral_length_m) && shift.spiral_length_m >= 0)) {
        bad(`two-lane exit ${el.id} needs ramp_shift { radius_m, spiral_length_m } (F1-R9, U7; no default)`);
      }
      const emax = shift.emax ?? m.emax;
      if (!(finite(emax) && emax > 0)) bad(`two-lane exit ${el.id} needs ramp_shift.emax or mainline.emax (table 3.4 column; no default)`);
      shift = { radius_m: shift.radius_m, spiral_length_m: shift.spiral_length_m, emax };
    }
    if (!equivalence && !(finite(limit) && limit > 0)) fail(`ramp speed limit is required: ${el.id}`);
    if (!(finite(rampLength) && rampLength > 0)) bad(`ramp_length_m is required: ${el.id} (no spec or repo value gives a ramp length)`);
    if (ramp !== undefined && !isObj(ramp)) bad(`${el.id}: ramp must be a ramp record object`);
    ramps.set(el.id, { limit, length: rampLength, record: ramp, shift });
    layoutEls.push(rest);
  }
  const drops = layoutEls.filter((e) => e.kind === 'lane_drop');
  if (drops.length > 1) fail(`F0 template skeleton lowers one lane_drop only: ${drops.map((d) => d.id).join(', ')}`);
  if (drops.length === 1 && layoutEls.some((e) => e.kind !== 'lane_drop' && e.kind !== 'shoulder')) {
    fail(`F0 template skeleton lowers lane_drop ${drops[0].id} alone: no entrance, exit or weave in the same template (v0.4 T5)`);
  }
  if (!layoutEls.some((e) => e.kind === 'shoulder' && e.side === 'right')) {
    // The checker needs a shoulder record (Task 6 obligation); the layout defaults its width to 1.8 m (R14) when none is given.
    layoutEls.unshift({ kind: 'shoulder', side: 'right', ...(m.shoulder_width_m !== undefined && { width_m: m.shoulder_width_m }) });
  }
  return { m, vd, width, alignment, types, dashed, noChange, classLimits, layoutEls, ramps, defaults };
}

// ---------------------------------------------------------------------------------------------------------------
// Reference with inserted vertices

function augment(ref, refSt, stations) {
  const P = ref.centerline_m;
  const pr = ref.centerline_profile;
  const sorted = [...stations].sort((a, b) => a - b);
  const o = { pts: [], s: [], k: [], kin: [], src: [], hd: [], gr: pr.grade_pct ? [] : null, se: pr.superelevation ? [] : null };
  const push = (pt, s, k, kin, src, hd, gr, se) => {
    o.pts.push(pt); o.s.push(s); o.k.push(k); o.kin.push(kin); o.src.push(src); o.hd.push(hd);
    if (o.gr) o.gr.push(gr);
    if (o.se) o.se.push(se);
  };
  const lerp = (a, b, f) => a + (b - a) * f;
  let j = 0;
  for (let i = 0; i < P.length; i += 1) {
    push([...P[i]], pr.s_m[i], pr.curvature_per_m[i], pr.curvature_in_per_m[i], pr.source[i], pr.heading_rad[i], pr.grade_pct?.[i], pr.superelevation?.[i]);
    if (i + 1 === P.length) break;
    while (j < sorted.length && sorted[j] <= refSt[i] + SNAP_M) j += 1;
    while (j < sorted.length && sorted[j] < refSt[i + 1] - SNAP_M) {
      const f = (sorted[j] - refSt[i]) / (refSt[i + 1] - refSt[i]);
      const k = lerp(pr.curvature_per_m[i], pr.curvature_in_per_m[i + 1], f); // interior of the element that starts at i
      push(P[i].map((v, a) => lerp(v, P[i + 1][a], f)), lerp(pr.s_m[i], pr.s_m[i + 1], f), k, k, pr.source[i],
        lerp(pr.heading_rad[i], pr.heading_rad[i + 1], f), o.gr && lerp(pr.grade_pct[i], pr.grade_pct[i + 1], f),
        o.se && lerp(pr.superelevation[i], pr.superelevation[i + 1], f));
      j += 1;
    }
  }
  const geom = {
    centerline_m: o.pts,
    centerline_profile: {
      s_m: o.s, curvature_per_m: o.k, curvature_in_per_m: o.kin, source: o.src, superelevation: o.se, grade_pct: o.gr,
      heading_rad: o.hd, max_outward_offset_m: pr.max_outward_offset_m
    }
  };
  return { geom, st: engineStations(geom) };
}

function indexOf(st, S) {
  let lo = 0;
  let hi = st.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (st[mid] < S - SNAP_M) lo = mid + 1;
    else hi = mid;
  }
  if (!(Math.abs(st[lo] - S) <= SNAP_M * 10)) throw new Error(`internal: station ${S} has no vertex`);
  return lo;
}

const dAt = (knots, S) => {
  if (S <= knots[0][0]) return knots[0][1];
  for (let i = 1; i < knots.length; i += 1) {
    if (S <= knots[i][0]) return knots[i - 1][1] + ((knots[i][1] - knots[i - 1][1]) * (S - knots[i - 1][0])) / (knots[i][0] - knots[i - 1][0]);
  }
  return knots.at(-1)[1];
};

function shiftGeometry(aug, spec, ia, ib) {
  const { curve, nose, d0 } = spec.shift;
  const pr = aug.geom.centerline_profile;
  const out = { pts: [], s: [], k: [], kin: [], src: [], hd: [] };
  for (let i = ia; i <= ib; i += 1) {
    const q = shiftSample(curve, (aug.st[i] - nose) / curve.c);
    const th = pr.heading_rad[i];
    const d = d0 + q.y;
    const p = aug.geom.centerline_m[i];
    out.pts.push([p[0] - d * Math.sin(th), p[1] + d * Math.cos(th), p[2]]);
    out.s.push(q.s);
    out.k.push(q.kappa);
    out.kin.push(i === ia ? q.kappa : q.kappaIn);
    out.src.push(q.source);
    out.hd.push(th + q.heading);
  }
  const sl = (a) => (a === null ? null : a.slice(ia, ib + 1));
  return { ia, ib, centerline_m: out.pts, profile: { s_m: out.s, curvature_per_m: out.k, curvature_in_per_m: out.kin, source: out.src,
    superelevation: sl(pr.superelevation), grade_pct: sl(pr.grade_pct), heading_rad: out.hd, max_outward_offset_m: 0 } };
}

function laneGeometry(aug, spec, offsets) {
  const ia = indexOf(aug.st, spec.from);
  const ib = indexOf(aug.st, spec.to);
  if (spec.shift) return shiftGeometry(aug, spec, ia, ib);
  const pr = aug.geom.centerline_profile;
  const d0 = spec.knots[0][1];
  let centerline_m;
  let profile;
  if (spec.knots.every(([, d]) => d === d0)) {
    if (!offsets.has(d0)) offsets.set(d0, offsetAlignment(aug.geom, d0));
    const g = offsets.get(d0);
    const sl = (a) => (a === null ? null : a.slice(ia, ib + 1));
    centerline_m = sl(g.centerline_m).map((p) => [...p]);
    const s = sl(g.centerline_profile.s_m);
    profile = {
      s_m: s.map((v) => v - s[0]), curvature_per_m: sl(g.centerline_profile.curvature_per_m),
      curvature_in_per_m: sl(g.centerline_profile.curvature_in_per_m), source: sl(g.centerline_profile.source),
      superelevation: sl(g.centerline_profile.superelevation), grade_pct: sl(g.centerline_profile.grade_pct),
      heading_rad: sl(g.centerline_profile.heading_rad), max_outward_offset_m: g.centerline_profile.max_outward_offset_m
    };
  } else {
    // A taper: the offset varies linearly in station. s_m adds the lateral change to the Task 3 offset arc length.
    centerline_m = [];
    const s_m = [];
    const k = [];
    const kin = [];
    let maxD = 0;
    for (let i = ia; i <= ib; i += 1) {
      const d = dAt(spec.knots, aug.st[i]);
      maxD = Math.max(maxD, Math.abs(d));
      const p = aug.geom.centerline_m[i];
      const th = pr.heading_rad[i];
      for (const kk of [pr.curvature_per_m[i], pr.curvature_in_per_m[i]]) {
        if (!(1 - kk * d > 0)) bad(`lane ${spec.id} reaches the centre of curvature at station ${fmt(aug.st[i])}`);
      }
      centerline_m.push([p[0] - d * Math.sin(th), p[1] + d * Math.cos(th), p[2]]);
      k.push(pr.curvature_per_m[i] / (1 - pr.curvature_per_m[i] * d));
      kin.push(pr.curvature_in_per_m[i] / (1 - pr.curvature_in_per_m[i] * d));
      if (i === ia) s_m.push(0);
      else {
        const dPrev = dAt(spec.knots, aug.st[i - 1]);
        const along = pr.s_m[i] - pr.s_m[i - 1] - ((d + dPrev) / 2) * (th - pr.heading_rad[i - 1]);
        s_m.push(s_m.at(-1) + Math.hypot(along, d - dPrev));
      }
    }
    const sl = (a) => (a === null ? null : a.slice(ia, ib + 1));
    profile = {
      s_m, curvature_per_m: k, curvature_in_per_m: kin, source: sl(pr.source), superelevation: sl(pr.superelevation),
      grade_pct: sl(pr.grade_pct), heading_rad: sl(pr.heading_rad), max_outward_offset_m: Math.max(0, pr.max_outward_offset_m - maxD)
    };
  }
  return { ia, ib, centerline_m, profile };
}

// ---------------------------------------------------------------------------------------------------------------
// F1-R5: the joined (entrance, exit) pairs of a layout, from its auxiliary section lanes.

function weaveJoins(layout, rules) {
  const joins = [];
  const seen = new Set();
  for (const sec of layout.sections) {
    for (const l of sec.lanes) {
      if (l.role !== 'auxiliary' || seen.has(l.element_id)) continue;
      seen.add(l.element_id);
      const [entranceId, exitId] = l.element_ids;
      const entrance = layout.elements.find((e) => e.id === entranceId);
      const exit = layout.elements.find((e) => e.id === exitId);
      const join = { id: l.element_id, entrance_id: entranceId, exit_id: exitId, entrance, exit, from_m: entrance.stations.nose_m, to_m: exit.stations.nose_m };
      if (rules.acceleration_lane !== 'dead-end') fail(`f1 weave ${join.id} needs acceleration_lane dead-end (F1-R4)`);
      if (entrance.ramp_lanes === 2 || exit.ramp_lanes === 2) fail(`weave ${join.id}: a two-lane ramp does not join a weave lane (F1-R9)`);
      // F1-C10: a tail (the entrance's acceleration lane past the exit nose, F0-T4b) is laid out as a layout lane and checker input only, like a head.
      // A tail that joins a further exit would make a second weave lane of the same entrance, which F1 does not lower.
      const first = joins.find((j) => j.entrance_id === entranceId);
      if (first) fail(`weave ${join.id}: entrance ${entranceId} also joins ${exitId} through its acceleration tail; F1 lowers one exit per entrance (${first.id})`);
      joins.push(join);
    }
  }
  return joins;
}

// ---------------------------------------------------------------------------------------------------------------
// F1-R9: the shift curve of a two-lane exit's ramp stub (U7). The committed reverseConnector (injected, F1-C21) carries the nose pose one lane width outward
// (to the right) over the stub; its elements are densified in a local frame, x along the reference, y left positive. The stub station of the end is
// nose + ramp_length_m, so the horizontal run is the stub over the grade's chord factor.

const LOCAL_ORIGIN = Object.freeze({ x: 0, y: 0, z: 0, heading_rad: 0 });

// The engine pads a lane-change zone and a path conflict by the largest half-diagonal among the vehicle types each carries (corridor-path-conflicts.mjs:68-72;
// :92-98 for a zone's allowed_types, :129-136 for the types allowed on both lanes of a conflict) and rejects any overlap of the padded bounds. The clip is the sum of
// the two paddings plus one snap (F1-C27, amending F1-C23, which fixed it at one car diagonal). A station is a 3D chord and the padding a plan distance, so it is
// scaled by the grade's chord factor. With cars only the sum is exactly one car diagonal.
const halfDiagonalM = (type) => {
  const { length_m: length, width_m: width } = corridorVehicleFootprint(type);
  return Math.hypot(length, width) / 2;
};
function optionZoneClipM(grade, zoneTypes, conflictTypes) {
  if (conflictTypes.length === 0 || zoneTypes.length === 0) return 0; // no padded bounds on one side: the engine checks nothing
  return (Math.max(...zoneTypes.map(halfDiagonalM)) + Math.max(...conflictTypes.map(halfDiagonalM))) * Math.sqrt(1 + (grade / 100) ** 2) + SNAP_M;
}

function shiftCurve(exitRecord, ramp, w, grade, reverseConnector) {
  if (reverseConnector === null) fail(`two-lane exit ${exitRecord.id} needs the reverseConnector option (F1-C21)`);
  const c = Math.sqrt(1 + (grade / 100) ** 2);
  let solved;
  try {
    solved = reverseConnector(`two-lane exit ${exitRecord.id} shift`, LOCAL_ORIGIN, { x: ramp.length / c, y: -w, z: 0, heading_rad: 0 },
      { radius_m: ramp.shift.radius_m, spiral_length_m: ramp.shift.spiral_length_m });
  } catch (error) {
    const reason = /does not fit: ([\s\S]*)$/.exec(error.message);
    if (reason) fail(`two-lane exit ${exitRecord.id} shift does not fit: ${reason[1]}`);
    throw error;
  }
  const dense = densifyAlignment(LOCAL_ORIGIN, solved.elements);
  const profile = dense.centerline_profile;
  return {
    c, elements: solved.elements, T_m: solved.T_m, a_m: solved.a_m, delta_rad: solved.delta_rad, emax: ramp.shift.emax,
    x: dense.centerline_m.map((p) => p[0]), y: dense.centerline_m.map((p) => p[1]), s: profile.s_m, heading: profile.heading_rad,
    kappa: profile.curvature_per_m, kappaIn: profile.curvature_in_per_m, source: profile.source
  };
}

// The curve at a horizontal run x: exact at its own vertices, a chord interpolation between them (a vertex another lane inserted).
function shiftSample(curve, x) {
  const n = curve.x.length;
  let j = 0;
  while (j + 2 < n && curve.x[j + 1] <= x + SNAP_M) j += 1;
  const f = Math.abs(x - curve.x[j]) <= SNAP_M ? 0 : Math.abs(x - curve.x[j + 1]) <= SNAP_M ? 1 : (x - curve.x[j]) / (curve.x[j + 1] - curve.x[j]);
  const at = f === 1 ? j + 1 : j;
  const lerp = (a) => (f === 0 || f === 1 ? a[at] : a[j] + (a[j + 1] - a[j]) * f);
  return { y: lerp(curve.y), s: lerp(curve.s), heading: lerp(curve.heading), kappa: curve.kappa[at], kappaIn: f === 0 || f === 1 ? curve.kappaIn[at] : curve.kappa[j], source: curve.source[at] };
}

// ---------------------------------------------------------------------------------------------------------------
// Lane specs

function laneSpecs(input, layout, rules, L, joins, { f1, reverseConnector, grade, straight }) {
  const { m, width: w, ramps } = input;
  const N = m.lanes;
  const deadEnd = rules.acceleration_lane === 'dead-end';
  const entrances = layout.elements.filter((r) => r.kind === 'entrance_parallel');
  const exits = layout.elements.filter((r) => r.kind === 'exit_parallel' || r.kind === 'exit_direct');
  const specs = [];
  const add = (s) => { specs.push({ successors: [], adjacent: [], ...s }); return specs.at(-1); };
  const rampLimit = (id) => ramps.get(id).limit;
  // F1-R6: an added lane sits one width outside the outermost through lane of its side. Offsets are signed, left positive: a right lane at
  // -w (its taper edge at -w/2), a left lane at N x w (its taper edge at (N - 0.5) x w, the edge of through-(N-1)).
  const lateral = (side) => (side === 'left' ? { at: N * w, edge: (N - 0.5) * w } : { at: -w, edge: -w / 2 });
  const joinOfEntrance = new Map(joins.map((j) => [j.entrance_id, j]));
  const joinOfExit = new Map(joins.map((j) => [j.exit_id, j]));
  const drop = layout.elements.find((r) => r.kind === 'lane_drop'); // v0.4 T11a: lane 0 is a dead-end lane next to lane 1, which is a single piece (one id)
  const cutIdx = drop ? 1 : 0;
  const dropSeam = drop ? drop.at_m + drop.taper_length_m : null;
  for (let k = 1; k < N; k += 1) {
    if (k === cutIdx) continue;
    add({ id: `through-${k}`, role: 'through', road_class: 'freeway', element_id: null, through_index: k, from: 0, to: L,
      knots: [[0, k * w], [L, k * w]], adjacent: [[0, L]], limit: m.speed_limit_mps });
  }
  const seams = drop || deadEnd ? [] : entrances.map((r) => r.stations.taper_end_m).sort((a, b) => a - b);
  // F1-R9: a two-lane exit cuts lane 0 at its nose; the downstream piece is `through-0.x<id>`.
  const optionCuts = f1 ? exits.filter((x) => x.ramp_lanes === 2).map((x) => ({ at: x.stations.nose_m, id: x.id })) : [];
  const cuts = [{ at: 0 }, ...seams.map((at) => ({ at })), ...optionCuts, { at: L }].sort((a, b) => a.at - b.at);
  const pieces = [];
  for (let i = 0; i + 1 < cuts.length; i += 1) {
    if (!(cuts[i + 1].at - cuts[i].at > SNAP_M)) bad(`two entrance seams coincide at ${fmt(cuts[i].at)}`);
    const id = i === 0 ? `through-${cutIdx}` : cuts[i].id !== undefined ? `through-0.x${cuts[i].id}` : `through-${cutIdx}.${i}`;
    pieces.push(add({ id, role: 'through', road_class: 'freeway', element_id: null, through_index: cutIdx,
      from: cuts[i].at, to: cuts[i + 1].at, knots: [[cuts[i].at, cutIdx * w], [cuts[i + 1].at, cutIdx * w]], adjacent: [[cuts[i].at, cuts[i + 1].at]], limit: m.speed_limit_mps }));
  }
  for (let i = 0; i + 1 < pieces.length; i += 1) pieces[i].successors.push(pieces[i + 1].id);
  const pieceAt = (from, to) => pieces.find((p) => p.from <= from + SNAP_M && to <= p.to + SNAP_M);
  const knots = (list) => list.filter((kn, i) => i === 0 || kn[0] - list[i - 1][0] > SNAP_M);
  const merges = [];
  const stubs = [];
  const shifts = [];
  const pieceAtNose = (nose) => pieces.find((p) => Math.abs(p.to - nose) <= SNAP_M);
  if (drop) {
    // v0.4 T11a: the dropped lane is a dead-end lane, as a dead-end acceleration lane is (the `deadEnd` entrance branch below, knots [[start, off], [parallelEnd, off],
    // [end, edge]]): it keeps its own centerline over the parallel part, then converges linearly over the full design taper (at_m to the seam, Vd/2 : 1, 規範 4.3.5)
    // to the shared edge with lane 1, half a lane width over (the mirror of the acceleration lane's `edge`, which is the edge it shares with lane 0). It has no
    // successor and no merge zone; the required zone `req-<id>` below carries traffic into lane 1.
    add({ id: 'through-0', role: 'through', road_class: 'freeway', element_id: null, through_index: 0, from: 0, to: dropSeam,
      knots: knots([[0, 0], [drop.at_m, 0], [dropSeam, w / 2]]), adjacent: [[0, drop.at_m]], limit: m.speed_limit_mps });
  }
  for (const e of entrances) {
    const { at: off, edge } = lateral(e.side);
    if (e.ramp_lanes === 2 && !deadEnd) fail(`two-lane entrance ${e.id} needs acceleration_lane dead-end (F1-R9)`);
    if (e.side === 'left' && !deadEnd) fail(`left entrance ${e.id} needs acceleration_lane dead-end (F1-R6)`); // the end-merge seam cuts lane 0 only
    const { nose_m: nose, ml_end_m: mlEnd, taper_end_m: end } = e.stations;
    if (nose === null || mlEnd === null || end === null) bad(`${e.id}: a station is absent because a length is not tabulated (${layout.warnings.join('; ')})`);
    const parallelEnd = end - e.lengths.at_m;
    const start = nose - ramps.get(e.id).length;
    stubs.push({ id: e.id, start, end: nose });
    const join = joinOfEntrance.get(e.id);
    if (e.ramp_lanes === 2) {
      // F1-R9: the inner ramp lane continues as `add-<id>` to the carriageway end; the outer lane is the dead-end acceleration lane (the F0 acceleration
      // lane geometry one width further out, its taper reaching the edge of the added lane).
      const group = e.id;
      add({ id: `ramp-${e.id}-1`, role: 'ramp', perm: 'ramp', road_class: 'ramp', element_id: e.id, from: start, to: nose, side: e.side, group,
        knots: [[start, -w], [nose, -w]], successors: [`add-${e.id}`], limit: rampLimit(e.id) });
      add({ id: `add-${e.id}`, role: 'added_through', perm: 'acceleration', road_class: 'freeway', element_id: e.id, from: nose, to: L, side: e.side, group,
        knots: [[nose, -w], [L, -w]], adjacent: [[nose, L]], limit: m.speed_limit_mps });
      add({ id: `ramp-${e.id}-0`, role: 'ramp_acceleration', perm: 'ramp', road_class: 'ramp', element_id: e.id, from: start, to: end, side: e.side, group,
        knots: knots([[start, -2 * w], [parallelEnd, -2 * w], [end, -1.5 * w]]), adjacent: [[nose, parallelEnd]], partner: `add-${e.id}`, limit: rampLimit(e.id) });
    } else if (join) {
      // F1-R5: one lane id from the entrance ramp start to the exit nose, parallel at one lane width to the right; the exit ramp follows.
      add({ id: `ramp-${e.id}`, role: 'ramp_acceleration', perm: 'ramp', road_class: 'ramp', element_id: e.id, from: start, to: join.to_m, side: e.side,
        knots: [[start, off], [join.to_m, off]], adjacent: [[nose, join.to_m]], successors: [`ramp-${join.exit_id}`], limit: rampLimit(e.id) });
    } else if (deadEnd) {
      add({ id: `ramp-${e.id}`, role: 'ramp_acceleration', perm: 'ramp', road_class: 'ramp', element_id: e.id, from: start, to: end, side: e.side,
        knots: knots([[start, off], [parallelEnd, off], [end, edge]]), adjacent: [[nose, parallelEnd]], limit: rampLimit(e.id) });
    } else {
      if (!(e.lengths.at_m > 0)) bad(`${e.id}: an end-merge acceleration lane needs a positive AT to reach lane 0`);
      add({ id: `ramp-${e.id}`, role: 'ramp', perm: 'ramp', road_class: 'ramp', element_id: e.id, from: start, to: nose,
        knots: [[start, -w], [nose, -w]], successors: [`accel-${e.id}`], limit: rampLimit(e.id) });
      const target = pieces.find((p) => Math.abs(p.from - end) <= SNAP_M);
      const upstream = pieces.find((p) => Math.abs(p.to - end) <= SNAP_M);
      // The vehicle path converges onto lane 0 over the last min(AT, hold) metres, not over the whole AT taper: with AT = 85 m
      // (Vd 100) a car body 1.78 m wide meets lane 0's about 43 m before the seam, outside the 35 m hold, and the corridor then
      // overlaps footprints. Converging inside the hold keeps the overlap inside the guarded region, as the Ankeng hold
      // intends (research/ankeng-ramp-model.mjs:15-17). [選擇]; the pavement taper AT stays in the layout and the checker.
      const converge = Math.max(parallelEnd, end - END_MERGE_CONVERGENCE_M);
      add({ id: `accel-${e.id}`, role: 'acceleration', perm: 'acceleration', road_class: 'freeway', element_id: e.id, from: nose, to: end,
        knots: knots([[nose, -w], [converge, -w], [end, 0]]), adjacent: [[nose, parallelEnd]], successors: [target.id], limit: m.speed_limit_mps });
      merges.push({ station: end, target: target.id, approaches: [upstream.id, `accel-${e.id}`] });
    }
  }
  for (const x of exits) {
    const { at: off, edge } = lateral(x.side);
    const { taper_start_m: ts, nose_m: nose } = x.stations;
    if (ts === null) bad(`${x.id}: the taper start is absent because a length is not tabulated (${layout.warnings.join('; ')})`);
    if (!joinOfExit.has(x.id)) { // a weave exit has no deceleration lane: the weave lane feeds its ramp (F1-R5)
      const ps = x.kind === 'exit_parallel' ? x.stations.parallel_start_m : ts;
      const kn = x.kind === 'exit_parallel' ? knots([[ts, edge], [ps, off], [nose, off]]) : [[ts, off], [nose, off]];
      add({ id: `decel-${x.id}`, role: 'deceleration', perm: 'deceleration', road_class: 'freeway', element_id: x.id, from: ts, to: nose, side: x.side,
        knots: kn, adjacent: [[ps, nose]], successors: [x.ramp_lanes === 2 ? `ramp-${x.id}-0` : `ramp-${x.id}`], limit: m.speed_limit_mps, zoneFrom: ps });
    }
    const end = nose + ramps.get(x.id).length;
    stubs.push({ id: x.id, start: nose, end });
    if (x.ramp_lanes === 2) {
      if (!straight(nose, end)) fail(`two-lane exit ${x.id}: its ${fmt(end - nose)} m stub from ${fmt(nose)} is not on a straight mainline element; F1 lowers the shift stub on a line only (F1-R9)`);
      const curve = shiftCurve(x, ramps.get(x.id), w, grade, reverseConnector);
      shifts.push({ element: x, curve });
      const knotsOf = (d0) => curve.x.map((run, i) => [i === curve.x.length - 1 ? end : nose + run * curve.c, d0 + curve.y[i]]);
      for (const [id, d0] of [[`ramp-${x.id}-0`, -w], [`ramp-${x.id}-1`, 0]]) {
        add({ id, role: 'ramp', perm: 'ramp', road_class: 'ramp', element_id: x.id, from: nose, to: end, side: x.side, group: x.id,
          knots: knotsOf(d0), shift: { curve, nose, d0 }, limit: rampLimit(x.id) });
      }
      pieceAtNose(nose).successors.push(`ramp-${x.id}-1`);
    } else {
      add({ id: `ramp-${x.id}`, role: 'ramp', perm: 'ramp', road_class: 'ramp', element_id: x.id, from: nose, to: end, knots: [[nose, off], [end, off]],
        side: x.side, limit: rampLimit(x.id) });
    }
  }
  for (const s of stubs) {
    if (s.start < -SNAP_M || s.end > L + SNAP_M) {
      bad(`the ramp of ${s.id} runs outside the mainline [0, ${fmt(L)}]; F0 ramp stubs run parallel to the reference alignment`);
    }
  }
  for (const side of ['right', 'left']) {
    const lanes = specs.filter((s) => s.role !== 'through' && (s.side ?? 'right') === side).sort((a, b) => a.from - b.from || a.to - b.to);
    for (let i = 0; i < lanes.length; i += 1) {
      for (let j = i + 1; j < lanes.length; j += 1) {
        const a = lanes[i];
        const b = lanes[j];
        if (a.group !== undefined && a.group === b.group) continue; // F1-R9: the lanes of one two-lane ramp lie side by side
        if (b.from < a.to - SNAP_M) {
          bad(`lanes ${a.id} and ${b.id} overlap on the ${side} side over [${fmt(b.from)}, ${fmt(Math.min(a.to, b.to))}]; F0 ramp stubs run parallel to the mainline`);
        }
      }
    }
  }
  return { specs, pieces, pieceAt, merges, entrances, exits, shifts, cutIdx, drop };
}

// ---------------------------------------------------------------------------------------------------------------

export function buildFreewayTemplate(params, rules = undefined, { equivalence = false, lowering = 'f0', zoneStationPairs = null, reverseConnector = null } = {}) {
  if (lowering !== 'f0' && lowering !== 'f1') fail(`Invalid lowering: ${String(lowering)}; expected f0 or f1`);
  if (zoneStationPairs !== null && typeof zoneStationPairs !== 'function') fail('the zoneStationPairs option must be a function');
  if (reverseConnector !== null && typeof reverseConnector !== 'function') fail('the reverseConnector option must be a function');
  const f1 = lowering === 'f1';
  const resolved = resolveFreewayRules(rules);
  const input = readParams(params, equivalence, f1);
  const { m, vd, width: w, types } = input;
  const N = m.lanes;
  if (!f1 && resolved.acceleration_lane === 'dead-end' && types.some((t) => t !== 'car' && !classLaneChange(resolved, t))) {
    fail('dead-end acceleration lanes are car-only until F-01 (D42, phase 4)'); // R7
  }
  if (!types.includes('car') && input.layoutEls.some((e) => e.kind === 'exit_parallel' || e.kind === 'exit_direct')) {
    bad('exits need car in vehicle_types (R7 required zones are car-only)');
  }
  const grade = m.grade_pct ?? 0;
  const hasLeft = input.layoutEls.some((e) => e.side === 'left' && e.kind !== 'shoulder'); // F1-R6: a left added lane is the outermost lane
  const hasTwoLane = f1 && input.layoutEls.some((e) => e.ramp_lanes === 2); // F1-R9: the outer lane of a two-lane entrance sits two widths out
  const maxOff = Math.max(hasLeft ? N * w : Math.max((N - 1) * w, w), hasTwoLane ? 2 * w : 0);
  const ref = densifyAlignment({ x: 0, y: 0, z: 0, heading_rad: 0 }, input.alignment, { grade_pct: () => grade, max_outward_offset_m: maxOff });
  const refSt = engineStations(ref);
  const L = refSt.at(-1);
  const layoutMain = { design_speed_kph: vd, lanes: N, lane_width_m: w, length_m: L, grade_pct: grade, setting: m.setting };
  const layout = layoutFreewayElements(layoutMain, input.layoutEls);
  if (!f1 && layout.elements.some((r) => r.joined_auxiliary)) fail('F0 template skeleton does not lower weaving auxiliary lanes yet');
  const joins = f1 ? weaveJoins(layout, resolved) : [];
  const joinOfExit = new Map(joins.map((j) => [j.exit_id, j]));

  // R30 limits, before any geometry.
  const exitsRaw = layout.elements.filter((r) => r.kind === 'exit_parallel' || r.kind === 'exit_direct');
  let sd = null;
  for (const x of exitsRaw) {
    if (N > MAX_REQUIRED_TRANSFERS) fail(`exit ${x.id} needs ${N} required transfers; the corridor allows ${MAX_REQUIRED_TRANSFERS}`);
    if (N >= 2) {
      const cv = decisionSightDistance(vd, m.setting);
      if (cv.status !== 'value') bad(`decision sight distance is not tabulated (table ${cv.table}, ${cv.cell})`);
      sd = cv.value;
      const sx = joinOfExit.get(x.id)?.from_m ?? x.stations.taper_start_m; // F1-R5: a weave exit's s_x is its entrance nose
      if (sx !== null && sx < (N - 1) * sd - SNAP_M) {
        fail(`exit ${x.id} needs ${fmt((N - 1) * sd)} m of mainline upstream`);
      }
    }
  }
  for (const c of requiredWindowConflicts(layout, layoutMain, { weave_anchor: f1 })) {
    fail(`exits ${c.exit_a} and ${c.exit_b} need overlapping required windows on ${c.pair[0]}→${c.pair[1]}; F0 supports one exit per preparation window`);
  }

  // F1-R9: a two-lane exit's shift stub is built on a straight reference only, because the shift curve is a straight-frame construction.
  const straightRef = (lo, hi) => {
    const source = ref.centerline_profile.source;
    for (let i = 0; i + 1 < refSt.length; i += 1) if (refSt[i + 1] > lo + SNAP_M && refSt[i] < hi - SNAP_M && source[i] !== 'line') return false;
    return true;
  };
  const { specs, pieces, pieceAt, merges, entrances, exits, shifts, cutIdx, drop } = laneSpecs(input, layout, resolved, L, joins,
    { f1, reverseConnector, grade, straight: straightRef });
  const keys = new Set([0, L]);
  for (const s of specs) for (const [S] of s.knots) keys.add(S);
  const aug = augment(ref, refSt, keys);
  const offsets = new Map();
  const byId = new Map();
  for (const s of specs) {
    const g = laneGeometry(aug, s, offsets);
    s.from = aug.st[g.ia];
    s.to = aug.st[g.ib];
    Object.assign(s, g);
    byId.set(s.id, s);
  }
  // Seams: the successor's first point is copied into the predecessor's last point, so every seam is exact.
  for (const s of specs) {
    for (const id of s.successors) {
      const t = byId.get(id);
      const [a, b] = [s.centerline_m.at(-1), t.centerline_m[0]];
      if (!(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= 1e-6)) throw new Error(`internal: seam ${s.id} -> ${id} is open`);
      s.centerline_m[s.centerline_m.length - 1] = [...b];
    }
  }
  for (const s of specs) s.st = engineStations(s.centerline_m);

  // Station mappings between the reference and a lane's own engine stations (R30 "Lane-local s", F0-T3a).
  const seg = (S, lo, hi) => {
    let a = lo;
    let b = hi;
    while (b - a > 1) {
      const mid = (a + b) >>> 1;
      if (aug.st[mid] <= S) a = mid;
      else b = mid;
    }
    return a;
  };
  const localAt = (s, S) => {
    if (S <= aug.st[s.ia]) return 0;
    if (S >= aug.st[s.ib]) return s.st.at(-1);
    const i = seg(S, s.ia, s.ib);
    const f = (S - aug.st[i]) / (aug.st[i + 1] - aug.st[i]);
    return s.st[i - s.ia] + f * (s.st[i + 1 - s.ia] - s.st[i - s.ia]);
  };
  const refAt = (s, x) => {
    if (x <= 0) return s.from;
    if (x >= s.st.at(-1)) return s.to;
    let j = 0;
    while (s.st[j + 1] < x) j += 1;
    const f = (x - s.st[j]) / (s.st[j + 1] - s.st[j]);
    return aug.st[s.ia + j] + f * (aug.st[s.ia + j + 1] - aug.st[s.ia + j]);
  };
  const lines = [];
  for (let i = 0; i + 1 < aug.st.length; i += 1) {
    if (aug.geom.centerline_profile.source[i] === 'line') lines.push([aug.st[i], aug.st[i + 1]]);
  }
  const straight = normalise(lines);
  const curvedIn = (lo, hi) => {
    let at = null;
    for (let i = 0; i + 1 < aug.st.length; i += 1) {
      if (aug.geom.centerline_profile.source[i] !== 'line' && aug.st[i] < hi && aug.st[i + 1] > lo) {
        at = Math.max(lo, aug.st[i]);
        break;
      }
    }
    return at;
  };

  // allowed_types (R1, R2): the static layer, or every run type. No shoulder lanes exist (F0-T7a).
  const permissionLanes = specs.map((s) => ({ id: s.id, index: s.through_index ?? 0, role: s.role === 'through' ? 'through' : s.perm, ...(s.through_index !== undefined && { through_index: s.through_index }) }));
  const permissions = legalDefaultPermissions({ lanes: permissionLanes, road_kind: m.road_kind });
  const staticLayer = resolved.lane_permissions === 'static' ? resolveStaticPermissions(permissions) : null;
  for (const s of specs) s.allowed = staticLayer ? lowerAllowedTypes(staticLayer, s.id, types) : [...types];

  const dOf = (s) => s.knots[0][1]; // constant over a lane's adjacent span
  // Merge guards (research/corridor-lane-change.mjs:84-90), as reference-station intervals.
  const guard = (s) => {
    const out = [];
    for (const mz of merges) {
      if (mz.approaches.includes(s.id)) out.push({ iv: [refAt(s, s.st.at(-1) - MERGE_HOLD_M), s.to + 1], station: mz.station });
      if (mz.target === s.id) out.push({ iv: [s.from - 1, refAt(s, MERGE_OUTLET_CLEARANCE_M)], station: mz.station });
    }
    return out;
  };
  // Path clearance (research/corridor-lane-change-geometry.mjs:5, :55-67): another lane's centerline inside the strip.
  const clearance = (src, tgt) => {
    const dS = dOf(src);
    const dT = dOf(tgt);
    const sgn = Math.sign(dT - dS);
    const lo = -PATH_MARGIN_M;
    const hi = Math.abs(dT - dS) + PATH_MARGIN_M;
    const out = [];
    for (const o of specs) {
      if (o.id === src.id || o.id === tgt.id) continue;
      for (let i = 0; i + 1 < o.knots.length; i += 1) {
        const [S1, d1] = o.knots[i];
        const [S2, d2] = o.knots[i + 1];
        const r1 = (d1 - dS) * sgn;
        const r2 = (d2 - dS) * sgn;
        let t0;
        let t1;
        if (Math.abs(r2 - r1) < 1e-12) {
          if (!(r1 > lo && r1 < hi)) continue;
          [t0, t1] = [0, 1];
        } else {
          const ta = (lo - r1) / (r2 - r1);
          const tb = (hi - r1) / (r2 - r1);
          t0 = Math.max(0, Math.min(ta, tb));
          t1 = Math.min(1, Math.max(ta, tb));
          if (!(t1 > t0)) continue;
        }
        out.push({ iv: [S1 + t0 * (S2 - S1), S1 + t1 * (S2 - S1)], lane: o.id });
      }
    }
    return out;
  };
  const zones = [];
  const requiredSpans = new Map(); // `${src}>${tgt}` -> reference intervals of emitted car required zones
  // F1-R7: the pairs of a zone piece [a, b] that touches a curve, from the shared reference point indices inside it.
  const pairsOf = (id, src, tgt, [a, b]) => {
    if (zoneStationPairs === null) fail(`required zone ${id} touches a curve and lowering "f1" needs the zoneStationPairs option (F1-C21)`);
    const source = [localAt(src, a)];
    const target = [localAt(tgt, a)];
    for (let i = Math.max(src.ia, tgt.ia); i <= Math.min(src.ib, tgt.ib); i += 1) {
      if (aug.st[i] > a + SNAP_M && aug.st[i] < b - SNAP_M) {
        source.push(src.st[i - src.ia]);
        target.push(tgt.st[i - tgt.ia]);
      }
    }
    source.push(localAt(src, b));
    target.push(localAt(tgt, b));
    return zoneStationPairs({ id, source_s_m: source, target_s_m: target, from_index: 0, to_index: source.length - 1 });
  };
  const emit = (id, src, tgt, [a, b], cls, trigger, curved = false, gapPolicy = undefined, role = undefined) => {
    const pairs = curved ? pairsOf(id, src, tgt, [a, b]) : null;
    zones.push({
      id, source_lane_id: src.id, target_lane_id: tgt.id,
      source_s_m: pairs ? [pairs[0][0], pairs.at(-1)[0]] : [localAt(src, a), localAt(src, b)],
      target_s_m: pairs ? [pairs[0][1], pairs.at(-1)[1]] : [localAt(tgt, a), localAt(tgt, b)],
      ...(pairs && { station_pairs_m: pairs }), allowed_types: [cls],
      source: trigger ? 'template dashed marking' : 'template required transfer (R30)', ...(trigger && { trigger }), ...(gapPolicy && { gap_policy: gapPolicy }), ...(role && { required_role: role })
    });
  };
  const windowClips = []; // ruling F0-T7f
  const len = (list) => list.reduce((t, [a, b]) => t + (b - a), 0);
  const required = (id, src, tgt, lo, hi, owner, requiredLength) => {
    const at = curvedIn(lo, hi);
    if (at !== null && !f1) fail(`required zone ${id} falls on a curved element at ${fmt(at)}; F0 lane-change zones are straight-only`);
    const a = Math.max(lo, src.from, tgt.from);
    const b = Math.min(hi, src.to, tgt.to);
    if (!(b - a > SNAP_M)) fail(`required zone ${id} has no span left after the seam at ${fmt(a > lo ? a : b)}`);
    const causes = [];
    const cutName = (station) => (merges.some((mz) => Math.abs(mz.station - station) <= SNAP_M) ? `the end-merge seam at ${fmt(station)}` : `a lane end at ${fmt(station)}`);
    if (a > lo + SNAP_M) causes.push(cutName(a));
    if (b < hi - SNAP_M) causes.push(cutName(b));
    // A lane-id cut keeps one downstream piece (R30); merge guards sit at the seam ends, so they leave one piece too.
    let span = [[a, b]];
    const guards = [...guard(src), ...guard(tgt)];
    span = subtract(span, guards.map((g) => g.iv));
    if (span.length === 0) fail(`required zone ${id} has no span left outside the merge guard at ${fmt(guards[0].station)}`);
    span = [span.at(-1)];
    // Name only the guards whose span meets this window (N-2): another seam's guard on the same lane pair did not cut it.
    for (const g of guards) if (intersect([[a, b]], [g.iv]).length > 0) causes.push(cutName(g.station)); // outlet clearance or hold
    // The engine's path margin can cut a hole: every remaining piece is emitted (requiredEntry tries every zone on a lane).
    for (const c of clearance(src, tgt)) {
      const before = len(span);
      span = subtract(span, [c.iv]);
      // Unreachable (M-10): a lane that encroaches on the strip is a right-side taper whose tail ends at or before the exit taper
      // start, because right-side lanes cannot overlap (the check in laneSpecs), so some piece of the window always remains.
      if (span.length === 0) fail(`required zone ${id} has no span left clear of lane ${c.lane} at ${fmt(c.iv[0])}`);
      if (len(span) < before - SNAP_M) causes.push(`lane ${c.lane} within the ${PATH_MARGIN_M} m path margin at ${fmt(c.iv[0])}`);
    }
    span.forEach((iv, n) => {
      const zoneId = n === 0 ? id : `${id}.${n}`;
      const curved = f1 && curvedIn(iv[0], iv[1]) !== null;
      // v0.4 T15 (rules register V-15): the exit rule `exit_gap_policy` puts the core's existing per-zone gap policy on the required zones of an exit.
      // v0.5 T5 (register W-09): the rule `entrance_gap_policy` does the same for the required zones whose owner is an entrance (a dead-end acceleration lane or a weave join).
      const gapPolicy = (resolved.exit_gap_policy === 'relative-braking-v1' && exits.some((e) => e.id === owner))
        || (resolved.entrance_gap_policy === 'relative-braking-v1' && entrances.some((e) => e.id === owner)) ? 'relative-braking-v1' : undefined;
      // v0.4 T16 (rules register V-17): the rule `missed_exit_scope` marks the required zones of an exit, the only zones where the core applies the missed-exit continuation.
      const role = resolved.missed_exit_scope === 'exit-zones' && exits.some((e) => e.id === owner) ? 'exit' : undefined;
      emit(zoneId, src, tgt, iv, 'car', undefined, curved, gapPolicy, role);
      // v0.4 T5: one row per class behind class_lane_changes "on" (a zone row names exactly one type, plan T4 Interfaces).
      for (const cls of CLASS_LANE_CHANGE_TYPES) {
        if (classLaneChange(resolved, cls) && types.includes(cls) && src.allowed.includes(cls) && tgt.allowed.includes(cls)) emit(`${zoneId}-${cls}`, src, tgt, iv, cls, undefined, curved, gapPolicy, role);
      }
    });
    const key = `${src.id}>${tgt.id}`;
    requiredSpans.set(key, [...(requiredSpans.get(key) ?? []), ...span]);
    if (causes.length > 0) {
      windowClips.push({ element_id: owner, zone_id: id, lane_pair: [src.id, tgt.id], required_m: requiredLength, kept_m: len(span),
        clipped_by: [...new Set(causes)].join(' and ') });
    }
    return span;
  };

  const through = (k, from, to) => (k === cutIdx ? pieceAt(from, to) : byId.get(`through-${k}`));
  // F1-R6: the through lane next to an added lane: the lane-0 piece covering [from, to] on the right, through-(N-1) on the left.
  const nearLane = (side, from, to) => (side === 'left' ? through(N - 1, from, to) : pieceAt(from, to));
  // The lane-0 piece that holds the start of a left chain's first window (a seam may cut the window; `required` clips it, F0-T7f).
  const firstPiece = (lo, hi) => pieces.find((p) => p.to > lo + SNAP_M && p.from < hi - SNAP_M) ?? pieces[0];
  const exitInfo = [];
  const optionClips = [];
  // The option conflict covers the through continuation and the inner ramp lane (below). The engine pads each conflict section by the types its own lane allows
  // (corridor-path-conflicts.mjs:129-136), so the worst padding is that of the types allowed on either lane (F1-C27; it equals the types allowed on both lanes
  // whenever the two lanes carry the same types, as they do under the default permissions).
  const optionConflictTypes = (id) => {
    const nose = exits.find((e) => e.id === id).stations.nose_m;
    const lanesOf = [pieces.find((p) => Math.abs(p.from - nose) <= SNAP_M), byId.get(`ramp-${id}-1`)];
    return types.filter((type) => lanesOf.some((lane) => lane.allowed.includes(type)));
  };
  const weaveSpans = new Map(); // zone id -> kept reference intervals, for the transition-length check below
  for (const x of exits) {
    const join = joinOfExit.get(x.id);
    const decel = join ? null : byId.get(`decel-${x.id}`);
    const zoneFrom = join ? join.from_m : decel.zoneFrom;
    const isLeft = x.side === 'left';
    const host = nearLane(x.side, zoneFrom, x.stations.nose_m);
    if (!host) fail(`required zone req-${x.id}-0 has no span left after the seam at ${fmt(zoneFrom)}`);
    const sx = join ? join.from_m : x.stations.taper_start_m; // F1-R5: a weave exit's chain ends at the entrance nose
    const leftChain = [];
    for (let k = N - 1; k >= 1; k -= 1) {
      const lo = sx - k * sd;
      const hi = sx - (k - 1) * sd;
      if (isLeft) {
        // F1-R6: window k moves a car from lane N-1-k to lane N-k, to the left, so the chain climbs from lane 0 to through-(N-1).
        const source = N - 1 - k === 0 ? firstPiece(lo, hi) : byId.get(`through-${N - 1 - k}`);
        leftChain.push(source.id);
        required(`req-${x.id}-${k}`, source, k === 1 ? host : byId.get(`through-${N - k}`), lo, hi, x.id, sd);
      } else {
        required(`req-${x.id}-${k}`, byId.get(`through-${k}`), k - 1 === 0 ? host : through(k - 1), lo, hi, x.id, sd);
      }
    }
    if (join) {
      weaveSpans.set(`req-${x.id}-0`, required(`req-${x.id}-0`, host, byId.get(`ramp-${join.entrance_id}`), join.from_m, join.to_m, x.id, join.to_m - join.from_m));
    } else {
      // F1-R9: the engine rejects a path conflict whose padded bounds meet the padded bounds of any lane-change zone (corridor-path-conflicts.mjs:131-136,
      // padding = half the vehicle diagonal). The option-lane conflict starts at the nose, so the last required zone of a two-lane exit ends two car radii
      // plus a snap before it [選擇, 待簽核]; the transfer into the added lane must complete before then.
      const conflictTypes = x.ramp_lanes === 2 ? optionConflictTypes(x.id) : [];
      const clip = x.ramp_lanes === 2 ? optionZoneClipM(grade, ['car'], conflictTypes) : 0; // a required zone is car only
      required(`req-${x.id}-0`, host, decel, decel.zoneFrom, x.stations.nose_m - clip, x.id, x.stations.nose_m - decel.zoneFrom);
      if (clip > 0) optionClips.push({ element_id: x.id, zone_id: `req-${x.id}-0`, clip_m: clip, zone_types: ['car'], conflict_types: conflictTypes,
        clipped_by: 'the option-lane path conflict at the nose (F1-R9)' });
    }
    // `lane0_lane_id` is the lane next to the added lane: lane 0 on the right, through-(N-1) on the left (F1-R6).
    const two = x.ramp_lanes === 2;
    exitInfo.push({ id: x.id, ramp_lane_id: two ? `ramp-${x.id}-0` : `ramp-${x.id}`, ...(two && { ramp_lane_ids: [`ramp-${x.id}-0`, `ramp-${x.id}-1`], option_ramp_lane_id: `ramp-${x.id}-1` }), lane0_lane_id: host.id,
      chain_lane_ids: isLeft ? [...leftChain, host.id] : [...Array.from({ length: N - 1 }, (_, i) => `through-${N - 1 - i}`), host.id] });
  }
  for (const join of joins) {
    // The weave lane's merge zone, opposite to the exit zone above on the same lane pair (F1-R5; C-170: a car that cannot merge waits at the hold).
    weaveSpans.set(`req-${join.entrance_id}`, required(`req-${join.entrance_id}`, byId.get(`ramp-${join.entrance_id}`), nearLane(join.entrance.side, join.from_m, join.to_m),
      join.from_m, join.to_m, join.entrance_id, join.to_m - join.from_m));
  }
  if (resolved.acceleration_lane === 'dead-end') {
    for (const e of entrances) {
      if (joins.some((j) => j.entrance_id === e.id)) continue;
      const ramp = byId.get(e.ramp_lanes === 2 ? `ramp-${e.id}-0` : `ramp-${e.id}`);
      const target = e.ramp_lanes === 2 ? byId.get(`add-${e.id}`) : e.side === 'left' ? through(N - 1, e.stations.ml_start_m, e.stations.ml_end_m) : through(0, e.stations.ml_start_m, e.stations.ml_end_m);
      if (!target) fail(`required zone req-${e.id} has no span left across an option cut or seam of through-0`);
      required(`req-${e.id}`, ramp, target, e.stations.ml_start_m, e.stations.ml_end_m, e.id, e.stations.ml_end_m - e.stations.ml_start_m);
    }
  }

  // v0.4 T11a: the lane drop's required transfer, built like the dead-end entrance's `req-<id>` above (same `required` clip rules: merge guards, path margin) and
  // ending at the start of the taper, where the lanes stop being parallel (a zone needs a parallel target, corridor-lane-change-geometry.mjs:86-90). Its length is the
  // exit window length Sd (規範 table 3.4 decision sight distance, `decisionSightDistance`, as the exit chain's `sd` above): [選擇] assumption, no spec or design-code
  // value gives a drop window; the spec leaves the merge position to the F-02 preparation distance (spec section 6.5 F-20). Recorded in the rules register (V-11).
  if (drop) {
    const cv = decisionSightDistance(vd, m.setting);
    if (cv.status !== 'value') bad(`decision sight distance is not tabulated (table ${cv.table}, ${cv.cell})`);
    if (drop.at_m < cv.value - SNAP_M) fail(`lane_drop ${drop.id} needs ${fmt(cv.value)} m of mainline upstream of the taper start`);
    required(`req-${drop.id}`, byId.get('through-0'), pieces[0], drop.at_m - cv.value, drop.at_m, drop.id, cv.value);
  }

  // Discretionary zones (R30) on dashed spans.
  const prohibit = resolved.lane_change_prohibitions === 'static';
  const pairs = [];
  for (let k = 0; k + 1 < N; k += 1) {
    for (const p of k === cutIdx ? pieces : [byId.get(`through-${k}`)]) {
      for (const q of k + 1 === cutIdx ? pieces : [byId.get(`through-${k + 1}`)]) pairs.push([p, q]);
    }
  }
  for (const s of specs) {
    if (!ADDED_ROLES.has(s.role)) continue;
    for (const p of s.partner ? [byId.get(s.partner)] : s.side === 'left' ? [through(N - 1, s.from, s.to)] : pieces) pairs.push([s, p]); // F1-R6: a left added lane borders through-(N-1)
  }
  for (const s of specs) if (s.role === 'added_through') for (const p of pieces) pairs.push([s, p]); // F1-R9: the added lane borders lane 0
  const dashedSpans = normalise(input.dashed.map(([a, b]) => [Math.max(0, a), Math.min(L, b)]));
  const noChange = normalise(input.noChange);
  // F1-C26 (clip per F1-C27): the engine rejects a path conflict whose padded bounds meet those of any zone, so a dashed zone near a two-lane exit's option conflict is
  // cut back to the option-zone clip of its class: no zone within one clip upstream of the nose or one clip past the end of the stub, for a lane pair whose padded
  // lateral extent meets the conflict's.
  const optionWindows = shifts.map(({ element }) => ({ id: element.id, nose: element.stations.nose_m, end: element.stations.nose_m + input.ramps.get(element.id).length,
    conflictTypes: optionConflictTypes(element.id) }));
  for (const [lower, upper] of pairs) {
    // F1-C22: under f1 a dashed span on an arc or clothoid is kept and emitted with station pairs; f0 clips it to the straight elements.
    const joint = intersect(intersect(lower.adjacent, upper.adjacent), dashedSpans);
    const base = f1 ? joint : intersect(joint, straight);
    if (base.length === 0) continue;
    for (const [src, tgt] of [[lower, upper], [upper, lower]]) {
      if (prohibit && (ADDED_ROLES.has(src.role) || ADDED_ROLES.has(tgt.role))) continue; // F-09
      let spans = prohibit ? subtract(base, noChange) : base;
      spans = subtract(spans, [...guard(src), ...guard(tgt)].map((g) => g.iv));
      spans = subtract(spans, clearance(src, tgt).map((c) => c.iv));
      for (const cls of DISCRETIONARY_CLASSES) {
        if (!types.includes(cls) || !src.allowed.includes(cls) || !tgt.allowed.includes(cls)) continue;
        let mine = spans;
        for (const window of optionWindows) {
          const clip = optionZoneClipM(grade, [cls], window.conflictTypes);
          const [dLow, dHigh] = [Math.min(dOf(src), dOf(tgt)) - clip / 2, Math.max(dOf(src), dOf(tgt)) + clip / 2];
          if (dHigh < -w - clip / 2 || dLow > clip / 2) continue;
          const kept = subtract(mine, [[window.nose - clip, window.end + clip]]);
          if (len(kept) < len(mine) - SNAP_M) {
            optionClips.push({ element_id: window.id, zone_id: `dash-${src.id}-${tgt.id}-${cls}`, clip_m: clip, zone_types: [cls], conflict_types: window.conflictTypes,
              clipped_by: 'the option-lane path conflict (F1-C26)' });
          }
          mine = kept;
        }
        const own = cls === 'car' ? subtract(mine, requiredSpans.get(`${src.id}>${tgt.id}`) ?? []) : mine;
        own.forEach((iv, n) => emit(`dash-${src.id}-${tgt.id}-${cls}-${n}`, src, tgt, iv, cls, 'slower-leader', f1 && curvedIn(iv[0], iv[1]) !== null));
      }
    }
  }

  // Layers: the class speed limits (also written per lane below, v0.4 T5).
  let classSpeedLimits = [];
  if (resolved.class_speed_limits === 'map') {
    if (!input.classLimits || input.classLimits.length === 0) bad('class_speed_limits "map" needs params.class_speed_limits (no spec value is assumed)');
    classSpeedLimits = input.classLimits.map((c) => ({ vehicle_class: c.vehicle_class, speed_mps: c.speed_mps,
      lane_ids: specs.filter((s) => s.allowed.includes(c.vehicle_class)).map((s) => s.id) }));
  }
  // v0.4 T5 (V-09): the same limits as a lane field, `speed_limit_by_type_mps`, for the C++ core (closed_loop.freeway.class_speed_limits).
  // Not written in equivalence runs, where the SUMO runner owns the cap (R4, R10).
  const byType = new Map();
  if (!equivalence) {
    for (const c of classSpeedLimits) for (const id of c.lane_ids) byType.set(id, { ...byType.get(id), [c.vehicle_class]: c.speed_mps });
  }

  // Map.
  const lanes = specs.map((s) => {
    validateCenterlineProfile({ id: s.id, centerline_m: s.centerline_m, centerline_profile: s.profile });
    return {
      id: s.id, centerline_m: s.centerline_m, centerline_profile: s.profile, width_m: w, road_class: s.road_class,
      element_role: s.role, element_id: s.element_id, ...(s.through_index !== undefined && { through_index: s.through_index }),
      reference_s_m: [s.from, s.to], allowed_types: s.allowed, successors: [...s.successors],
      ...(!equivalence && { speed_limit_mps: s.limit }),
      ...(byType.has(s.id) && { speed_limit_by_type_mps: byType.get(s.id) })
    };
  });
  const laneOf = (l, a, b) => {
    if (l.role === 'through') return through(l.through_index, a, b).id;
    if (l.role === 'auxiliary') return `ramp-${l.element_ids[0]}`; // F1-R5: the weave lane
    if (l.role === 'deceleration' && joinOfExit.has(l.element_id)) return null; // the head upstream of the entrance nose is a layout lane only
    if (l.role === 'acceleration' && joins.some((j) => j.entrance_id === l.element_id)) return null; // the tail past the exit nose is a layout lane only (F1-C10)
    if (l.role === 'acceleration') {
      if (layout.elements.find((e) => e.id === l.element_id)?.ramp_lanes === 2) return `ramp-${l.element_id}-0`; // F1-R9: the outer lane of a two-lane entrance
      return resolved.acceleration_lane === 'dead-end' ? `ramp-${l.element_id}` : `accel-${l.element_id}`;
    }
    return `decel-${l.element_id}`;
  };
  const addLanes = specs.filter((s) => s.role === 'added_through'); // F1-R9: lane adds run from their nose to the carriageway end
  const sections = layout.sections.map((sec) => ({
    start_m: sec.start_m, end_m: sec.end_m,
    lane_ids: [...sec.lanes.map((l) => laneOf(l, sec.start_m, sec.end_m)).filter((id) => id !== null),
      ...addLanes.filter((a) => a.from <= sec.start_m + SNAP_M).map((a) => a.id)],
    section_fd: null, section_fd_reason: SECTION_FD_REASON
  }));
  // F1-R9 (F1-R8 pattern): the through continuation and the inner branch of a two-lane exit share the nose, so each is covered from there to one lane width
  // of separation, which the translated shift curve reaches at the end of the stub.
  const pathConflicts = shifts.map(({ element }) => {
    const nose = element.stations.nose_m;
    const end = nose + input.ramps.get(element.id).length;
    const down = pieces.find((p) => Math.abs(p.from - nose) <= SNAP_M);
    const inner = byId.get(`ramp-${element.id}-1`);
    return { id: `option-${element.id}`, paths: [[{ lane_id: down.id, start_s_m: 0, end_s_m: localAt(down, end) }],
      [{ lane_id: inner.id, start_s_m: 0, end_s_m: inner.st.at(-1) }]] };
  });
  const map = {
    topology_version: 'connected-3d-v1', lanes, movements: [], signal_groups: [], stop_lines: [], lane_change_zones: zones,
    ...(pathConflicts.length > 0 && { path_conflicts: pathConflicts }),
    ...(merges.length > 0 && { merge_zones: merges.map((mz) => ({ target_lane_id: mz.target, approach_lane_ids: [...mz.approaches], hold_distance_m: MERGE_HOLD_M })) }),
    sections
  };
  validateMap(map);

  // Checker (Task 6), with the inputs its header lists.
  const rampRecords = [];
  for (const r of layout.elements.filter((e) => RAMP_KINDS.has(e.kind))) {
    const rec = input.ramps.get(r.id).record;
    if (rec) rampRecords.push({ ...rec, id: rec.id ?? `ramp-${r.id}`, element_id: r.id, design_speed_kph: rec.design_speed_kph ?? r.ramp_design_speed_kph });
  }
  const checked = checkFreewayDesign({
    mainline: { ...layoutMain, ...(m.emax !== undefined && { emax: m.emax }), ...(m.tunnels !== undefined && { tunnels: m.tunnels }),
      ...(m.runoff_b_m !== undefined && { runoff_b_m: m.runoff_b_m }) },
    sections: layout.sections, elements: layout.elements, warnings: layout.warnings,
    alignment_profile: { ...ref.centerline_profile, engine_stations_m: refSt }, ramps: rampRecords, window_clips: windowClips,
    ...(f1 && { weave_anchor: true }) // F1-C9
  });
  // F1-R5: a weave zone shorter than one transition length (C-172, at the mainline limit) makes the template unbuildable.
  const transitionM = Math.max(w * 8, m.speed_limit_mps * 3);
  const weaveReasons = joins.flatMap((join) => [`req-${join.entrance_id}`, `req-${join.exit_id}-0`].flatMap((zone) => {
    const kept = len(weaveSpans.get(zone));
    return kept < transitionM - SNAP_M ? [`weave ${join.id}: ${zone} is ${fmt(kept)} m, shorter than one transition length`] : [];
  }));
  const check = weaveReasons.length === 0 ? checked
    : { ...checked, buildable: false, unbuildable_reasons: [...checked.unbuildable_reasons, ...weaveReasons] };
  const defaults = [
    ...input.defaults,
    ...layout.elements.flatMap((r) => (r.defaults ?? []).map((d) => ({ element_id: r.id ?? `shoulder_${r.side}`, ...d })))
  ];
  const rampEnds = f1 ? [...entrances, ...exits].flatMap((element) => {
    const far = element.kind === 'entrance_parallel' ? 0 : -1;
    const ids = element.ramp_lanes === 2 ? [`ramp-${element.id}-0`, `ramp-${element.id}-1`] : [`ramp-${element.id}`];
    return ids.map((id, index) => {
      const spec = byId.get(id);
      return {
        element_id: element.id, ...(element.ramp_lanes === 2 && { lane_index: index }), lane_id: spec.id, end: 'far',
        point_m: [...spec.centerline_m.at(far)], heading_rad: spec.profile.heading_rad.at(far)
      };
    });
  }) : undefined;
  return {
    map,
    ...(f1 && { ramp_ends: rampEnds }),
    layers: { permissions, class_speed_limits: classSpeedLimits },
    layout: { ...layout, notes: [SHOULDER_NOTE] },
    check,
    defaults,
    rules: resolved,
    lowering: {
      equivalence,
      exits: exitInfo,
      entrances: entrances.map((e) => (e.ramp_lanes === 2
        ? { id: e.id, ramp_lane_id: `ramp-${e.id}-0`, ramp_lane_ids: [`ramp-${e.id}-0`, `ramp-${e.id}-1`], add_lane_id: `add-${e.id}` }
        : { id: e.id, ramp_lane_id: `ramp-${e.id}` })),
      ...(drop && { lane_drops: [{ id: drop.id, lane_id: 'through-0', station_m: drop.at_m + drop.taper_length_m, taper_start_m: drop.at_m,
        taper_length_m: drop.taper_length_m, target_lane_id: pieces[0].id, zone_id: `req-${drop.id}` }] }),
      merge_seams: merges.map((mz) => ({ station_m: mz.station, target_lane_id: mz.target, approach_lane_ids: [...mz.approaches] })),
      ...(joins.length > 0 && { weaves: joins.map((join) => ({ id: join.id, entrance_id: join.entrance_id, exit_id: join.exit_id,
        lane_id: `ramp-${join.entrance_id}`, entrance_nose_m: join.from_m, exit_nose_m: join.to_m })) }),
      ...(f1 && { cuts: [
        ...merges.map((merge) => ({ lane_id: merge.target, station_m: merge.station, kind: 'end-merge' })),
        // F1-C25: `owner_zone_ids` lists the required zones of the cut's own element that transfer into the cut lane; a cut does not block those.
        ...shifts.map(({ element }) => ({ lane_id: pieces.find((p) => Math.abs(p.from - element.stations.nose_m) <= SNAP_M).id, station_m: element.stations.nose_m, kind: 'option-diverge', owner_zone_ids: [] })),
        ...addLanes.map((lane) => ({ lane_id: lane.id, station_m: lane.from, kind: 'lane-add',
          owner_zone_ids: zones.filter((z) => z.trigger === undefined && z.target_lane_id === lane.id && z.id.startsWith(`req-${lane.element_id}`)).map((z) => z.id) }))
      ] }),
      ...(shifts.length > 0 && { shift_stubs: shifts.map(({ element, curve }) => ({ element_id: element.id, lane_ids: [`ramp-${element.id}-0`, `ramp-${element.id}-1`],
        design_speed_kph: element.ramp_design_speed_kph, emax: curve.emax, elements: curve.elements, T_m: curve.T_m, a_m: curve.a_m, delta_rad: curve.delta_rad })) }),
      window_clips: windowClips,
      ...(optionClips.length > 0 && { option_zone_clips: optionClips })
    }
  };
}

// ---------------------------------------------------------------------------------------------------------------

export function freewayScenario(template, { arrivals, duration_ticks, step_ns = 100_000_000, seed, closed_loop = {}, dropped_lane_continuation = 'wait' } = {}) {
  if (dropped_lane_continuation !== 'wait' && dropped_lane_continuation !== 'own-lane') bad(`dropped_lane_continuation must be "wait" or "own-lane": ${String(dropped_lane_continuation)}`);
  if (!isObj(template) || !isObj(template.map) || !isObj(template.lowering)) bad('template must come from buildFreewayTemplate');
  if (!Array.isArray(arrivals)) bad('arrivals must be an array');
  if (!isObj(closed_loop)) bad('closed_loop must be an object');
  if (closed_loop.freeway !== undefined && !isObj(closed_loop.freeway)) bad('closed_loop.freeway must be an object');
  if (closed_loop.model !== undefined && closed_loop.model !== MODEL) bad(`closed_loop.model must be ${MODEL}`);
  const { map, lowering, rules, layers } = template;
  // v0.4 T15 (V-15): like the native freeway keys, the exit gap policy is refused outside a closed_loop.freeway block (the equivalence runner owns its own rules).
  if (rules.exit_gap_policy !== undefined && rules.exit_gap_policy !== 'off' && !lowering.equivalence && closed_loop.freeway === undefined) {
    bad(`rules.exit_gap_policy ${rules.exit_gap_policy} needs a closed_loop.freeway block`);
  }
  // v0.5 T5 (W-09): the same refusal for the entrance gap policy.
  if (rules.entrance_gap_policy !== undefined && rules.entrance_gap_policy !== 'off' && !lowering.equivalence && closed_loop.freeway === undefined) {
    bad(`rules.entrance_gap_policy ${rules.entrance_gap_policy} needs a closed_loop.freeway block`);
  }
  // v0.4 T16 (V-17): the exit-zone marks (zone field required_role) are read by the core only with the block key of the same value, and only inside a closed_loop.freeway block.
  if (rules.missed_exit_scope !== undefined && rules.missed_exit_scope !== 'off' && !lowering.equivalence) {
    if (closed_loop.freeway === undefined) bad(`rules.missed_exit_scope ${rules.missed_exit_scope} needs a closed_loop.freeway block`);
    if (closed_loop.freeway.missed_exit_scope !== rules.missed_exit_scope) bad(`rules.missed_exit_scope ${rules.missed_exit_scope} needs closed_loop.freeway.missed_exit_scope with the same value`);
  }
  const net = createLaneNetwork(map);
  const lanes = new Map(map.lanes.map((l) => [l.id, l]));
  const pathTo = (start, goal) => {
    const prev = new Map([[start, null]]);
    const queue = [start];
    for (let i = 0; i < queue.length; i += 1) {
      const id = queue[i];
      if (id === goal) {
        const path = [];
        for (let c = goal; c !== null; c = prev.get(c)) path.push(c);
        return path.reverse();
      }
      for (const n of lanes.get(id).successors) if (!prev.has(n)) { prev.set(n, id); queue.push(n); }
    }
    return null;
  };
  const seamOn = (path) => {
    for (let i = 0; i + 1 < path.length; i += 1) {
      const s = lowering.merge_seams.find((z) => z.target_lane_id === path[i + 1] && z.approach_lane_ids.includes(path[i]));
      if (s) return s.station_m;
    }
    return null;
  };
  // R31: a continuation CorridorWorld accepts (start and every intermediate chain lane reach it by successors). `type` is the arrival's class (V-08).
  const continuation = (start, end, x, type) => {
    let terminal = null;
    const seen = new Set([start]);
    const queue = [start];
    for (let i = 0; i < queue.length && terminal === null; i += 1) {
      const l = lanes.get(queue[i]);
      if (l.successors.length === 0 && l.element_role === 'through') terminal = l.id;
      for (const n of l.successors) if (!seen.has(n)) { seen.add(n); queue.push(n); }
    }
    if (terminal === null || terminal === start || terminal === end || !net.findRoute(start, terminal, type)) return null;
    const at = x.chain_lane_ids.indexOf(start);
    const intermediates = at >= 0 ? x.chain_lane_ids.slice(at + 1) : [x.lane0_lane_id];
    const visited = new Set([start]);
    for (const t of intermediates) {
      if (!net.findRoute(t, terminal, type, { excludedLanes: visited })) return null;
      visited.add(t);
    }
    return terminal;
  };
  // v0.4 T5: the closed_loop.freeway block (plan T4) from the rule values. Absent when no rule asks for it, so default output is unchanged.
  // Not written for equivalence templates: the SUMO runner owns the cap, and no C++ run is made. Built before the arrivals: X3 reads it.
  const asked = lowering.equivalence ? {} : {
    ...(rules.class_speed_limits === 'map' && { class_speed_limits: true }),
    ...(rules.class_lane_changes === 'on' && { class_lane_changes: true })
  };
  let freeway = closed_loop.freeway;
  if (Object.keys(asked).length > 0) {
    for (const key of Object.keys(asked)) if (freeway?.[key] === false) bad(`closed_loop.freeway.${key} is false but the rules turn it on`);
    freeway = { version: FREEWAY_BLOCK_VERSION, ...freeway, ...asked };
  }
  const rows = arrivals.map((row) => {
    if (!isObj(row)) bad('every arrival must be an object');
    if (Object.hasOwn(row, 'missed_exit_end_lane_id')) bad(`arrival ${row.id}: missed_exit_end_lane_id is set by freewayScenario (R31)`);
    const { id, type, start_lane_id: start, end_lane_id: end } = row;
    for (const lane of [start, end]) {
      if (!lanes.has(lane)) bad(`arrival ${id}: unknown lane ${lane}`);
      if (!lanes.get(lane).allowed_types.includes(type)) bad(`arrival ${id}: ${type} is not allowed on ${lane}`);
    }
    const role = lanes.get(start).element_role;
    // A taper tail lies 1.75 m from lane 0, so a body placed there can overlap lane-0 traffic; added lanes are entered by zones.
    if (role === 'acceleration' || role === 'deceleration') bad(`arrival ${id} cannot start on ${role} lane ${start}`);
    const out = { ...row };
    // v0.4 T11a: an arrival in a dropped lane must go on to another lane (the zone is its way out). What a car does that cannot change lanes is the caller's
    // choice. "wait" (default): no continuation, so it stops at the zone's hold point before the taper and waits (wait reason required_lane_change), the dead-end
    // acceleration lane's behaviour. "own-lane": inside a freeway block it carries its own lane as the missed-exit continuation (T5b, V-08, X3), gives a counted
    // missed_exit at the hold point and runs on through the taper to the dead end, where its route ends (despawn, route_completed); the taper ends half a lane width
    // over, so it brushes the continuing lane's traffic on the way (T11a probe: tolerated_touch at 500 veh/h, contact at 1,500 veh/h in the target lane).
    const dropped = lowering.lane_drops?.find((d) => d.lane_id === start);
    if (dropped) {
      if (end === start) bad(`arrival ${id}: lane ${start} is dropped by ${dropped.id} and ends at its dead end; its route must end on another lane (${dropped.target_lane_id})`);
      if (dropped_lane_continuation === 'own-lane' && !lowering.equivalence && freeway !== undefined) out.missed_exit_end_lane_id = start;
    }
    if (!net.findRoute(start, end, type)) {
      if (type !== 'car' && !classLaneChange(rules, type)) fail(`required lane changes are car-only until F-01 (D42, phase 4): ${id}`); // R7
      const x = lowering.exits.find((e) => (e.ramp_lane_ids ?? [e.ramp_lane_id]).includes(end));
      if (x) {
        if (rules.acceleration_lane === 'end-merge' && !x.chain_lane_ids.includes(start)) {
          const path = pathTo(start, x.lane0_lane_id);
          const seam = path && seamOn(path);
          if (seam !== null && seam !== undefined) {
            fail(`exit ${x.id} is unreachable from ${start} across the end-merge seam at ${fmt(seam)}; use acceleration_lane dead-end`);
          }
        }
        if (!lowering.equivalence) {
          const c = continuation(start, end, x, type);
          // X3 (probe 2026-12-08-v04-cpp-probe.md 3.3): with one id per through lane a start lane is its own downstream lane, so no other lane
          // satisfies R31 and the loader refuses a continuation equal to the start lane, but only the C++ loader accepts that, and only inside a
          // closed_loop.freeway block (scenario.cpp, V-08). A package without the block keeps its arrivals (the F0 pins carry such arrivals).
          if (c !== null) out.missed_exit_end_lane_id = c;
          else if (freeway !== undefined && lanes.get(start).element_role === 'through') out.missed_exit_end_lane_id = start;
        }
      }
    }
    if (rules.class_speed_limits === 'map' && !lowering.equivalence) {
      // In equivalence nothing truncates a drawn factor (R10); the runner owns the R4 cap. Otherwise R2: a per-arrival desired_mps cap; each layer entry is one speed over every lane of its class, so it is uniform.
      const limit = layers.class_speed_limits.find((c) => c.vehicle_class === type);
      if (limit && out.desired_mps > limit.speed_mps) {
        out.desired_mps = limit.speed_mps;
        if (out.entry_speed_mps > limit.speed_mps) out.entry_speed_mps = limit.speed_mps;
      }
    }
    return out;
  });
  return {
    manifest: {
      schema_version: '0.1', scenario_id: seed === undefined ? 'freeway-template' : `freeway-template-seed-${seed}`,
      site_id: 'synthetic-freeway-template', coordinate_frame: { axes: 'ENU' }, step_ns, duration_ticks,
      closed_loop: { ...closed_loop, ...(freeway !== undefined && { freeway }), model: MODEL }, source: { dataset: 'synthetic', recording_id: `seed-${seed ?? 'none'}` }
    },
    map: structuredClone(map),
    arrivals: rows
  };
}
