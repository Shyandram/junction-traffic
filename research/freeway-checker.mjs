// G12 F0, Task 6: the design-code checker. It reads a laid-out freeway (Task 4 `layoutFreewayElements` output), an optional
// alignment profile (Task 3 `centerline_profile`) and ramp records, and reports one row per code item. It never throws for
// non-compliance (spec J3): a violation is a `fail` row, a table cell the 規範 does not print is a `not_tabulated` row, and
// both are counted. It throws only on malformed input.
//
// Rows. `{ item, element_id, value, limit, comparison, table, cell, status }`. `value` is what the design has, `limit` is the
// number the 規範 requires, `comparison` is ">=" (value must be at least limit) or "<=". `status` is "pass", "fail" or
// "not_tabulated" (the limit, or the value, is missing; such a row carries `limit: null` when the cell is not printed).
// A 「宜」 or 「不宜」 clause is reported as `fail` when it is not met, and its item ends in `(宜)` or `(不宜)`. Comparisons allow
// 1e-9 for floating-point noise only. Limits come from freeway-design-code.mjs lookups; a table lookup returns a CodeValue
// {status, value, table, cell}, and `status !== "value"` makes the row not_tabulated. Grades are used as entered, never
// derived from elevation (F0-T2d). Nothing here is fitted, interpolated or tuned (R11).
//
// buildable (ruling F0-T6a, overriding the plan's boolean): `false` when `requiredWindowConflicts` (Task 4) lists a conflict;
// each reason is the R30 error text. `"unknown"` when the windows cannot be computed (it throws `not_tabulated`, F0-T4c) or a
// two-lane ramp's added parallel length (Sd) is not tabulated (F0-T4h); the reasons carry the text. Otherwise `true`.
// A conflict is definite, so a layout with both a conflict and an unknown reads `false`, with every reason listed.
// Ruling F0-T7f: `window_clips` (from the Task 7 template, optional) lists required windows that a seam, a merge guard or the
// engine's path margin cut; one whose `kept_m` is below its R30 `required_m` makes `buildable` false, with the reason text.
//
// G12 F1 Task 9 (ruling F1-C9): `weave_anchor: true` (the f1 template passes it) makes the conflict check anchor a joined exit's windows at its
// entrance nose, as the f1 lowering does (requiredWindowConflicts option). Absent or false, the F0 behaviour is unchanged.
//
// Input. `{ mainline, sections, elements, warnings?, alignment_profile?, ramps?, window_clips?, weave_anchor? }` (window_clips: see buildable above).
//   mainline: the Task 4 mainline plus `emax` (fraction; required when the profile has an arc), optional `runoff_b_m`, and
//     optional `tunnels: [{ id, start_m, end_m }]` in engine stations.
//   sections, elements: `layoutFreewayElements` output. `warnings` is its `warnings` array (optional).
//   alignment_profile: a `centerline_profile` of freeway-geometry.mjs (s_m, curvature_per_m, source, optional
//     curvature_in_per_m, superelevation, grade_pct). `engine_stations_m` (from `engineStations`) is optional; element stations
//     are engine stations, and when it is absent the analytic `s_m` locates them (a difference of under 0.2% at a 6% grade).
//   ramps: `[{ id, type, design_speed_kph, element_id?, max_grade_pct?, inner_radius_m?, layout?, design_vehicle?,
//     carriageway_width_m?, shoulder_left_m?, shoulder_right_m? }]`. `element_id` links a ramp to its entrance or exit record; the
//     ramp's `design_speed_kph` must then equal that record's `ramp_design_speed_kph` (a mismatch is malformed input).
//
// Obligations on Task 7 (a row is made only for an item whose inputs are given, so a missing input hides its rows, never fails):
//   - always supply shoulder elements, the full ramp records (radius, layout, vehicle, widths) and an alignment profile;
//   - `mainline.emax` must be a table 3.4 column (0.04, 0.06, 0.08 or 0.10), else the arc radius rows are not_tabulated;
//   - give `alignment_profile.grade_pct` consistent with `mainline.grade_pct` and the elements' `grade_pct` (ruling F0-T6c): the
//     AL, BL and DL limits take the grade from the profile, so layout lengths sized on another grade will fail or pass by that gap.
//   - `summary.fail` mixes strengths: required limits, recommended rows (item contains "recommended") and 「宜」 / 「不宜」 rows
//     (item ends in `(宜)` or `(不宜)`). A reader that needs the strength reads it from the item text.
//
// Interpretations, all [選擇] (flagged, not settled by the spec):
//   - The 4.3.2 merge or diverge area of an entrance is [nose, taper_end]; of an exit [taper_start, nose]. Profile points are
//     read from the last point at or before the area start to the first at or after its end (one point wider, never narrower).
//   - 4.3.2.1 is applied strictly. The 「得增加 1%」 relaxation for constrained terrain is not modelled (F0-T2f); the item text
//     says so, and some legal designs therefore report a grade fail.
//   - A clothoid joining curvatures k0 and k1 needs Ls >= Vd^3 |k1 - k0| / (47 J), which is Vd^3/(47 J R) for k0 = 0 and R = 1/k1.
//   - The §3.5.5 runoff compares the spiral length with Le at the table 3.5.4 rate: 容許最大 Gr with s = 2 s (minimum row) and
//     建議 Gr with s = 3 s (recommended row). B defaults to lanes x lane width (a one-direction carriageway turning about its inner
//     edge) unless `mainline.runoff_b_m` is given. No superelevation array, or a clothoid with no superelevation change, makes no
//     runoff row.
//   - Table 4.3.9 spacing applies to every pair of consecutive noses (cross-side pairs are judged as if on one roadway), to
//     consecutive noses on each side, and to every weave record's pair, deduplicated by pair.
//   - AL, BL and DL grade factor (ruling F0-T6c, R11 envelope): when the profile has grades, the factor uses the most adverse
//     signed grade over the element's span, read from the profile (accel: the maximum; decel: the minimum). The span is
//     [nose - BL, taper_end] for an entrance (BL has no station, so the BL length ahead of the nose stands in) and
//     [taper_start, nose] for an exit. `rec.grade_pct` is used only when the profile has no grade array.
//   - Lane balance counts through lanes. A two-lane ramp's added parallel lane counts as one more lane when its added length is
//     above 0 (§4.3.8 points 1 (5) and 2 (5): the added lane is what keeps a two-lane ramp in balance); this is a proxy for "the
//     added lane exists", and the separate Sd row judges its length. A one-lane ramp's
//     speed-change lane is not a counted lane. Merge: N_C (through lanes after the nose, plus the added lane) >= N_F (through
//     lanes before) + N_E - 1. Diverge: N_C (through lanes before, plus the added lane) = N_F (through lanes after) + N_E - 1,
//     as two rows (>= and <=).
//   - The type floor of a ramp design speed (不宜低於) is its own advisory row. When the floor exceeds the 50%-80% band's top
//     (ruling F0-T6d) the row is `not_tabulated` with `limit: null`: it is not judged and not counted as a pass, and `cell` says
//     the floor is above the band and §4.3.6 point 1 (2) calls for a collector-distributor road or speed-change lanes.
//   - Table 4.3.6.2 note (3) (total carriageway plus shoulders 不宜 above the minimum width plus 3.0 m) is applied to every layout.
//   - Tunnel overlap is measured on the merge or diverge area (above) or, for a weave, from the entrance nose to the exit nose.
//     With several tunnels, an element's overlap is the sum, and an exit's distance is from the nearest tunnel exit upstream.
//   - Ruling F0-T6e: a design speed is never malformed input here. Any Vd with no table row (below 30, above 120, between rows) gives
//     not_tabulated rows and no throw (spec J3). The F0-T2e rejection of such speeds belongs to Task 7 templates.
import {
  RUNOFF_S_MIN_S,
  RUNOFF_S_RECOMMENDED_S,
  acceleration,
  decelerationLength,
  decisionSightDistance,
  directExitLength,
  divergeMergeGrade,
  divergeMergeMaxSuperelevation,
  divergeMergeRadius,
  gradeFactor,
  jerk,
  laneWidthRange,
  maxGrade,
  maxRunoffRate,
  minimumRadius,
  parallelExit,
  rampDesignSpeedRange,
  rampGrade,
  rampMinimumWidth,
  rampSpacing,
  spiralMinimumLength,
  spiralOmissionRadius,
  superelevationRunoffLength
} from './freeway-design-code.mjs';
import { requiredWindowConflicts } from './freeway-elements.mjs';

const EPS = 1e-9; // floating-point noise only
const SHOULDER_MINIMUM_M = 0.5; // 規範 4.3.5 and table 4.3.6.2 note (2): 最小 / 每側不得小於 0.5 m
const SHOULDER_RECOMMENDED_M = 1.8; // R14: 「宜大於 1.8 m」 is read as at least 1.8
const RAMP_SHOULDER_EXTRA_M = 3.0; // table 4.3.6.2 note (3)
const TUNNEL_EXIT_MIN_M = 300; // §4.3.8 point 1 (6)
const SPACING_NAME = { same: 'Lr', exit_then_entrance: 'Lr/2', entrance_then_exit: '2Lr' };
const RAMP_TYPES = ['loop', 'semi_direct', 'direct', 'cd_road'];
const RAMP_LAYOUTS = ['single', 'single_shoulder', 'double'];
const RAMP_VEHICLES = ['passenger', 'medium_truck', 'semi_trailer'];

const finite = (x) => typeof x === 'number' && Number.isFinite(x);
function bad(message) {
  throw new Error(`Invalid freeway design: ${message}`);
}
const fmt = (s) => Math.round(s * 10) / 10;

// ---------------------------------------------------------------------------------------------------------------
// Row plumbing

function judge(value, limit, comparison) {
  if (limit === null || value === null) return 'not_tabulated';
  return (comparison === '>=' ? value >= limit - EPS : value <= limit + EPS) ? 'pass' : 'fail';
}

function makeRow(item, element_id, value, limit, comparison, table, cell, status = null) {
  return { item, element_id, value, limit, comparison, table, cell, status: status ?? judge(value, limit, comparison) };
}

const isValue = (cv) => cv !== null && cv !== undefined && cv.status === 'value';

/** A row whose limit is a CodeValue, optionally scaled by a grade-factor CodeValue (AL, BL, DL only, R11). */
function codeRow(item, id, value, cv, comparison, factor = undefined, note = '') {
  if (!isValue(cv)) return makeRow(item, id, value, null, comparison, cv.table, cv.cell);
  if (factor === undefined) return makeRow(item, id, value, cv.value, comparison, cv.table, cv.cell);
  if (!isValue(factor)) return makeRow(item, id, value, null, comparison, factor.table, `${cv.cell} × (${factor.cell})${note}`);
  return makeRow(item, id, value, cv.value * factor.value, comparison, cv.table, `${cv.cell} × 坡度係數 ${factor.value} (表 ${factor.table}: ${factor.cell})${note}`);
}

// ---------------------------------------------------------------------------------------------------------------
// Input validation

function validate(input) {
  if (input === null || typeof input !== 'object') bad('input must be an object');
  const { mainline: m, sections, elements, warnings, alignment_profile: prof, ramps, window_clips: clips } = input;
  if (m === null || typeof m !== 'object') bad('mainline is required');
  if (!finite(m.design_speed_kph) || !(m.design_speed_kph > 0)) bad('mainline.design_speed_kph must be positive');
  if (!Number.isInteger(m.lanes) || m.lanes < 1) bad('mainline.lanes must be an integer of at least 1');
  if (!finite(m.lane_width_m) || !(m.lane_width_m > 0)) bad('mainline.lane_width_m must be positive');
  if (!finite(m.length_m) || !(m.length_m > 0)) bad('mainline.length_m must be positive');
  if (m.grade_pct !== undefined && m.grade_pct !== null && !finite(m.grade_pct)) bad('mainline.grade_pct must be finite');
  if (m.setting !== 'rural' && m.setting !== 'urban') bad('mainline.setting must be "rural" or "urban"');
  if (m.emax !== undefined && !(finite(m.emax) && m.emax > 0)) bad('mainline.emax must be a positive fraction');
  if (m.runoff_b_m !== undefined && !(finite(m.runoff_b_m) && m.runoff_b_m > 0)) bad('mainline.runoff_b_m must be positive');
  if (m.tunnels !== undefined) {
    if (!Array.isArray(m.tunnels)) bad('mainline.tunnels must be an array');
    for (const t of m.tunnels) {
      if (t === null || typeof t !== 'object' || !finite(t.start_m) || !finite(t.end_m) || !(t.end_m > t.start_m)) {
        bad(`tunnel ${t?.id}: start_m and end_m must be finite with end_m > start_m`);
      }
    }
  }
  if (!Array.isArray(sections)) bad('sections must be an array');
  if (!Array.isArray(elements)) bad('elements must be an array');
  if (warnings !== undefined && !(Array.isArray(warnings) && warnings.every((w) => typeof w === 'string'))) bad('warnings must be an array of strings');
  if (prof !== null && prof !== undefined) {
    const arr = (key, optional = false) => {
      const a = prof[key];
      if (a === undefined || a === null) {
        if (optional) return;
        bad(`alignment_profile.${key} is required`);
      }
      if (!Array.isArray(a) || a.length !== prof.s_m?.length || !a.every(finite)) {
        bad(`alignment_profile.${key} must be a finite-number array as long as s_m`);
      }
    };
    if (!Array.isArray(prof.s_m) || prof.s_m.length < 2) bad('alignment_profile.s_m must be an array of at least 2 numbers');
    arr('s_m');
    arr('curvature_per_m');
    arr('curvature_in_per_m', true);
    arr('superelevation', true);
    arr('grade_pct', true);
    arr('engine_stations_m', true);
    if (!Array.isArray(prof.source) || prof.source.length !== prof.s_m.length || !prof.source.every((s) => s === 'line' || s === 'arc' || s === 'clothoid')) {
      bad('alignment_profile.source must hold line, arc or clothoid for every point');
    }
    for (let i = 1; i < prof.s_m.length; i += 1) if (!(prof.s_m[i] > prof.s_m[i - 1])) bad('alignment_profile.s_m must increase');
  }
  for (const r of elements) {
    if (r === null || typeof r !== 'object' || typeof r.kind !== 'string') bad('every element record needs a kind');
    if (r.kind === 'entrance_parallel' || r.kind === 'exit_parallel' || r.kind === 'exit_direct') {
      if (typeof r.id !== 'string') bad(`${r.kind} record needs an id`);
      if (r.stations === null || typeof r.stations !== 'object' || !finite(r.stations.nose_m)) bad(`${r.id}: stations.nose_m must be finite`);
      if (r.lengths === null || typeof r.lengths !== 'object') bad(`${r.id}: lengths is required`);
      if (r.kind !== 'exit_direct' && !(finite(r.grade_pct) && finite(r.ramp_design_speed_kph))) bad(`${r.id}: grade_pct and ramp_design_speed_kph must be finite`);
      if (r.kind === 'exit_direct' && !finite(r.grade_pct ?? 0)) bad(`${r.id}: grade_pct must be finite`);
    } else if (r.kind === 'lane_drop') {
      if (typeof r.id !== 'string' || !finite(r.at_m) || !finite(r.taper_length_m)) bad(`lane_drop ${r.id}: id, at_m and taper_length_m are required`);
    } else if (r.kind === 'weave') {
      if (typeof r.id !== 'string' || typeof r.entrance_id !== 'string' || typeof r.exit_id !== 'string') bad(`weave ${r.id}: id, entrance_id and exit_id are required`);
    } else if (r.kind === 'shoulder') {
      if ((r.side !== 'right' && r.side !== 'left') || !finite(r.width_m)) bad('shoulder record needs side and width_m');
    }
  }
  if (ramps !== undefined && !Array.isArray(ramps)) bad('ramps must be an array');
  if (clips !== undefined && !(Array.isArray(clips) && clips.every((c) => c !== null && typeof c === 'object' && typeof c.element_id === 'string'
    && finite(c.required_m) && finite(c.kept_m) && typeof c.clipped_by === 'string'))) {
    bad('window_clips must list { element_id, required_m, kept_m, clipped_by }');
  }
  for (const r of ramps ?? []) {
    if (r === null || typeof r !== 'object' || typeof r.id !== 'string' || r.id === '') bad('every ramp needs an id');
    if (!RAMP_TYPES.includes(r.type)) bad(`ramp ${r.id}: type must be one of ${RAMP_TYPES.join(', ')}`);
    if (!finite(r.design_speed_kph) || !(r.design_speed_kph > 0)) bad(`ramp ${r.id}: design_speed_kph must be positive`);
    for (const k of ['max_grade_pct', 'inner_radius_m', 'carriageway_width_m', 'shoulder_left_m', 'shoulder_right_m']) {
      if (r[k] !== undefined && !finite(r[k])) bad(`ramp ${r.id}: ${k} must be finite`);
    }
    if (r.element_id !== undefined) {
      const rec = elements.find((e) => e.id === r.element_id && (e.kind === 'entrance_parallel' || e.kind === 'exit_parallel' || e.kind === 'exit_direct'));
      if (!rec) bad(`ramp ${r.id}: element_id ${r.element_id} is not an entrance or exit record`);
      if (rec.ramp_design_speed_kph !== undefined && rec.ramp_design_speed_kph !== r.design_speed_kph) {
        bad(`ramp ${r.id}: design_speed_kph ${r.design_speed_kph} differs from ${rec.id} ramp_design_speed_kph ${rec.ramp_design_speed_kph}`);
      }
    }
    if (r.layout !== undefined && !RAMP_LAYOUTS.includes(r.layout)) bad(`ramp ${r.id}: layout must be one of ${RAMP_LAYOUTS.join(', ')}`);
    if (r.design_vehicle !== undefined && !RAMP_VEHICLES.includes(r.design_vehicle)) bad(`ramp ${r.id}: design_vehicle must be one of ${RAMP_VEHICLES.join(', ')}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Alignment: runs of line, arc and clothoid read from the per-point profile

function alignmentRuns(prof) {
  const n = prof.s_m.length;
  const kin = prof.curvature_in_per_m ?? prof.curvature_per_m;
  const runs = [];
  let cur = null;
  for (let i = 0; i + 1 < n; i += 1) {
    const kind = prof.source[i];
    const k0 = prof.curvature_per_m[i];
    const k1 = kin[i + 1]; // the curvature this interval ends with
    const slope = (k1 - k0) / (prof.s_m[i + 1] - prof.s_m[i]);
    let continues = false;
    if (cur !== null && cur.kind === kind) {
      if (kind === 'line') continues = true;
      else if (kind === 'arc') continues = Math.abs(k0 - cur.k0) <= 1e-12 + 1e-9 * Math.abs(cur.k0);
      else continues = Math.abs(k0 - cur.k1) <= 1e-12 && Math.abs(slope - cur.slope) <= 1e-6 * Math.max(Math.abs(cur.slope), 1e-12);
    }
    if (continues) {
      cur.i1 = i + 1;
      cur.k1 = k1;
    } else {
      cur = { kind, i0: i, i1: i + 1, k0, k1, slope };
      runs.push(cur);
    }
  }
  return runs.map((r) => ({ ...r, s_from: prof.s_m[r.i0], s_to: prof.s_m[r.i1], length_m: prof.s_m[r.i1] - prof.s_m[r.i0] }));
}

// Point index range covering [from, to] in station (one point wider than the window, never narrower).
function windowOf(prof, from, to) {
  const pos = prof.engine_stations_m ?? prof.s_m;
  let i0 = 0;
  for (let i = 0; i < pos.length; i += 1) if (pos[i] <= from) i0 = i;
  let i1 = pos.length - 1;
  for (let i = pos.length - 1; i >= 0; i -= 1) if (pos[i] >= to) i1 = i;
  return [i0, Math.max(i0, i1)];
}

function maxAbs(arr, i0, i1) {
  let m = 0;
  for (let i = i0; i <= i1; i += 1) m = Math.max(m, Math.abs(arr[i]));
  return m;
}

function mainlineAlignmentRows(rows, m, prof) {
  const vd = m.design_speed_kph;
  const runs = alignmentRuns(prof);
  const arcs = runs.filter((r) => r.kind === 'arc' && Math.abs(r.k0) > 1e-12);
  if (arcs.length > 0 && m.emax === undefined) bad('mainline.emax is required when the alignment profile has an arc');
  const j = jerk(vd);
  const minRadius = arcs.length > 0 ? minimumRadius(vd, m.emax) : null;
  const omission = spiralOmissionRadius(vd);
  const runoffRate = maxRunoffRate(vd);
  runs.forEach((run, idx) => {
    if (run.kind === 'arc' && Math.abs(run.k0) > 1e-12) {
      const id = `arc@${fmt(run.s_from)}`;
      const radius = 1 / Math.abs(run.k0);
      rows.push(codeRow('arc minimum radius', id, radius, minRadius, '>='));
      if (prof.superelevation) {
        // Spec §5.1 「e ≤ emax」 (ruling F0-T6f): the largest |e| on the arc's points against the design emax, the column
        // that table 3.4 is read with.
        const e = maxAbs(prof.superelevation, run.i0, run.i1);
        rows.push(makeRow('arc superelevation, e <= emax', id, e, m.emax, '<=', '3.4', `emax = ${m.emax} (design maximum superelevation; spec §5.1 e ≤ emax)`));
      }
      const noIn = runs[idx - 1]?.kind !== 'clothoid';
      const noOut = runs[idx + 1]?.kind !== 'clothoid';
      if (noIn || noOut) {
        const where = noIn && noOut ? 'no spiral at either end' : noIn ? 'no spiral at the start' : 'no spiral at the end';
        const tag = (cv) => (isValue(cv) ? { ...cv, cell: `${cv.cell}; ${where}` } : cv);
        rows.push(codeRow('spiral omission radius, minimum', id, radius, tag(omission.allowed), '>='));
        rows.push(codeRow('spiral omission radius, recommended', id, radius, tag(omission.recommended), '>='));
      }
    } else if (run.kind === 'clothoid' && Math.abs(run.k1 - run.k0) > 1e-12) {
      const id = `clothoid@${fmt(run.s_from)}`;
      const dk = Math.abs(run.k1 - run.k0);
      const radius = 1 / dk; // k0 = 0: R of the arc it joins
      const rText = Math.abs(run.k0) < 1e-12 ? `R = ${Math.round(radius * 100) / 100}` : `|Δk| = ${dk.toPrecision(6)} per m (compound: no single R)`;
      const r3 = (x) => Math.round(x * 1000) / 1000;
      const lsRow = (item, jValue, name, formula) => {
        if (!(jValue > 0)) return makeRow(item, id, run.length_m, null, '>=', '3.6.1', `${name}: J = ${jValue} is not positive at Vd=${vd}`);
        const limit = spiralMinimumLength({ vd_kph: vd, radius_m: radius, jerk: jValue });
        return makeRow(item, id, run.length_m, limit, '>=', j.table, `${j.cell}, ${name} J = ${formula} = ${r3(jValue)}; Ls >= Vd^3 |Δk| / (47 J), ${rText}`);
      };
      rows.push(lsRow('spiral length, recommended', j.recommended, '建議', '0.7 − Vd/400'));
      rows.push(lsRow('spiral length, minimum', j.maximum, '容許', '1.1 − Vd/200'));
      if (prof.superelevation) {
        const de = prof.superelevation[run.i1] - prof.superelevation[run.i0];
        if (Math.abs(de) > 1e-12) {
          const base = { vd_kph: vd, b_m: m.runoff_b_m ?? m.lanes * m.lane_width_m, w_m: m.lane_width_m, delta_e: de };
          const runoffRow = (item, cv, s_s) => {
            if (!isValue(cv)) return makeRow(item, id, run.length_m, null, '>=', cv.table, cv.cell);
            const le = superelevationRunoffLength({ ...base, gr: cv.value, s_s });
            return makeRow(item, id, run.length_m, le.value, '>=', le.table, `${le.cell}; Gr = ${cv.value} (表 ${cv.table}: ${cv.cell}), s = ${s_s} s, de = ${de}`);
          };
          rows.push(runoffRow('spiral length vs runoff, minimum', runoffRate.maximum, RUNOFF_S_MIN_S));
          rows.push(runoffRow('spiral length vs runoff, recommended', runoffRate.recommended, RUNOFF_S_RECOMMENDED_S));
        }
      }
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Mainline cross-section and grade

function mainlineRows(rows, m, records, prof) {
  const vd = m.design_speed_kph;
  const lw = laneWidthRange(vd);
  if (lw.status === 'value') {
    rows.push(makeRow('mainline lane width, minimum', null, m.lane_width_m, lw.min, '>=', lw.table, lw.cell));
    rows.push(makeRow('mainline lane width, maximum', null, m.lane_width_m, lw.max, '<=', lw.table, lw.cell));
  } else {
    rows.push(makeRow('mainline lane width, minimum', null, m.lane_width_m, null, '>=', lw.table, lw.cell));
    rows.push(makeRow('mainline lane width, maximum', null, m.lane_width_m, null, '<=', lw.table, lw.cell));
  }
  for (const s of records.filter((r) => r.kind === 'shoulder')) {
    const id = `shoulder_${s.side}`;
    rows.push(makeRow('shoulder width, minimum', id, s.width_m, SHOULDER_MINIMUM_M, '>=', '4.3.5', '路肩最小 0.5 m'));
    rows.push(makeRow('shoulder width, recommended (宜)', id, s.width_m, SHOULDER_RECOMMENDED_M, '>=', '4.3.5', '路肩宜大於 1.8 m，讀作至少 1.8 m (R14)'));
  }
  // Grade as entered: the mainline value and every profile grade (a magnitude, so a descent counts too).
  const grades = [];
  if (finite(m.grade_pct)) grades.push(Math.abs(m.grade_pct));
  if (prof?.grade_pct) grades.push(maxAbs(prof.grade_pct, 0, prof.grade_pct.length - 1));
  if (grades.length > 0) {
    const g = Math.max(...grades);
    const mg = maxGrade(vd);
    rows.push(codeRow('mainline grade, maximum', null, g, mg.maximum, '<='));
    rows.push(codeRow('mainline grade, recommended', null, g, mg.recommended, '<='));
  }
  if (prof) mainlineAlignmentRows(rows, m, prof);
}

// ---------------------------------------------------------------------------------------------------------------
// Merge and diverge areas, and per-element lengths

const isRamp = (r) => r.kind === 'entrance_parallel' || r.kind === 'exit_parallel' || r.kind === 'exit_direct';

function areaOf(rec) {
  if (rec.kind === 'entrance_parallel') {
    const s = rec.stations;
    return [s.nose_m, s.taper_end_m ?? s.ml_end_m ?? s.nose_m];
  }
  const s = rec.stations;
  return [s.taper_start_m ?? s.nose_m, s.nose_m];
}

function areaRows(rows, m, rec, prof) {
  const vd = m.design_speed_kph;
  const kind = rec.kind === 'entrance_parallel' ? 'merge' : 'diverge';
  const [from, to] = areaOf(rec);
  let i0 = 0;
  let i1 = 0;
  if (prof) [i0, i1] = windowOf(prof, from, to);
  const grades = [Math.abs(rec.grade_pct ?? m.grade_pct ?? 0)];
  if (prof?.grade_pct) grades.push(maxAbs(prof.grade_pct, i0, i1));
  rows.push(codeRow(`${kind} area grade (strict; the +1% relaxation is not modelled)`, rec.id, Math.max(...grades), divergeMergeGrade(vd), '<='));
  if (!prof) return;
  const kmax = Math.max(maxAbs(prof.curvature_per_m, i0, i1), maxAbs(prof.curvature_in_per_m ?? prof.curvature_per_m, i0, i1));
  if (kmax > 1e-12) {
    const radius = 1 / kmax;
    const dr = divergeMergeRadius(vd);
    rows.push(codeRow(`${kind} area radius, minimum`, rec.id, radius, dr.minimum, '>='));
    rows.push(codeRow(`${kind} area radius, recommended`, rec.id, radius, dr.recommended, '>='));
  }
  if (prof.superelevation) {
    rows.push(codeRow(`${kind} area superelevation`, rec.id, maxAbs(prof.superelevation, i0, i1), divergeMergeMaxSuperelevation(vd), '<='));
  }
}

// F0-T6c: the grade for a table 4.3.8.5 factor. With a profile grade array: the most adverse signed grade over [from, to]
// (accel: the maximum, a climb lengthens the lane; decel: the minimum, a descent does). Otherwise the element's own grade.
function factorGrade(prof, rec, kind, from, to) {
  if (!prof?.grade_pct) return { grade: rec.grade_pct, note: `; 坡度 ${rec.grade_pct}% 取自元件 grade_pct` };
  const [i0, i1] = windowOf(prof, from, to);
  let g = prof.grade_pct[i0];
  for (let i = i0; i <= i1; i += 1) g = kind === 'accel' ? Math.max(g, prof.grade_pct[i]) : Math.min(g, prof.grade_pct[i]);
  return { grade: g, note: `; 坡度 ${g}% 取自 alignment_profile 在 ${fmt(from)}–${fmt(to)} m 的最不利值 (R11, F0-T6c)` };
}

function elementRows(rows, m, rec, prof) {
  const vd = m.design_speed_kph;
  const id = rec.id;
  if (rec.kind === 'entrance_parallel') {
    const acc = acceleration(vd, rec.ramp_design_speed_kph);
    const [, to] = areaOf(rec);
    const fg = factorGrade(prof, rec, 'accel', rec.stations.nose_m - Math.max(0, rec.lengths.bl_m ?? 0), to);
    const f = gradeFactor('accel', fg.grade, vd);
    rows.push(codeRow('AT length, minimum', id, rec.lengths.at_m, acc.at, '>='));
    rows.push(codeRow('ML length, minimum', id, rec.lengths.ml_m, acc.ml, '>='));
    rows.push(codeRow('AL length, minimum', id, rec.lengths.al_m, acc.al, '>=', f, fg.note));
    rows.push(codeRow('BL length, minimum', id, rec.lengths.bl_m, acc.bl, '>=', f, fg.note));
  } else if (rec.kind === 'exit_parallel') {
    const pe = parallelExit(vd);
    const [from, to] = areaOf(rec);
    const fg = factorGrade(prof, rec, 'decel', from, to);
    const f = gradeFactor('decel', fg.grade, vd);
    rows.push(codeRow('DT length, minimum', id, rec.lengths.dt_m, pe.dt, '>='));
    rows.push(codeRow('DP length, minimum', id, rec.lengths.dp_m, pe.dp, '>='));
    rows.push(codeRow('DL length, minimum', id, rec.lengths.dl_m, decelerationLength(vd, rec.ramp_design_speed_kph), '>=', f, fg.note));
  } else if (rec.kind === 'exit_direct') {
    rows.push(codeRow('DS length, minimum', id, rec.lengths.ds_m, directExitLength(vd), '>='));
  }
  if ((rec.ramp_lanes ?? 1) === 2) {
    rows.push(codeRow('added parallel lane (Sd)', id, rec.lengths.added_parallel_m, decisionSightDistance(vd, m.setting), '>='));
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Spacing, lane balance and lane drops

function noseOf(rec) {
  return rec.stations.nose_m;
}

function spacingRows(rows, m, records) {
  const vd = m.design_speed_kph;
  const noses = records.filter(isRamp).map((r) => ({ id: r.id, side: r.side, entrance: r.kind === 'entrance_parallel', nose: noseOf(r) })).sort((a, b) => a.nose - b.nose);
  const byId = new Map(noses.map((n) => [n.id, n]));
  const pairs = new Map();
  const consecutive = (list) => {
    for (let i = 0; i + 1 < list.length; i += 1) pairs.set(`${list[i].id}->${list[i + 1].id}`, [list[i], list[i + 1]]);
  };
  consecutive(noses);
  for (const side of ['right', 'left']) consecutive(noses.filter((n) => n.side === side));
  for (const w of records.filter((r) => r.kind === 'weave')) {
    const a = byId.get(w.entrance_id);
    const b = byId.get(w.exit_id);
    if (a && b) pairs.set(`${a.id}->${b.id}`, [a, b]);
  }
  for (const [key, [a, b]] of pairs) {
    const pattern = a.entrance === b.entrance ? 'same' : a.entrance ? 'entrance_then_exit' : 'exit_then_entrance';
    const sp = rampSpacing(vd, pattern);
    const name = SPACING_NAME[pattern];
    const d = b.nose - a.nose;
    rows.push(codeRow(`nose distance, minimum (${name})`, key, d, sp.minimum, '>='));
    rows.push(codeRow(`nose distance, recommended (${name})`, key, d, sp.recommended, '>='));
  }
}

const throughCount = (sec) => (sec ? sec.lanes.filter((l) => l.role === 'through').length : 0);
const isAddedLaneOf = (l, id) => (l.role === 'acceleration' || l.role === 'deceleration' || l.role === 'auxiliary')
  && (l.element_id === id || (l.element_ids?.includes(id) ?? false));

function balanceRows(rows, sections, rec) {
  const nose = noseOf(rec);
  const before = sections.find((s) => s.start_m < nose && nose <= s.end_m) ?? sections.find((s) => s.start_m <= nose && nose < s.end_m);
  const after = sections.find((s) => s.start_m <= nose && nose < s.end_m) ?? before;
  const nE = rec.ramp_lanes ?? 1;
  const added = nE === 2 && (rec.lengths.added_parallel_m ?? 0) > 0;
  // An untabulated Sd leaves the added lane's length null: its balance is not judged (never a fail from a missing cell).
  const unjudged = nE === 2 && rec.lengths.added_parallel_m === null;
  if (unjudged) {
    const cell = '雙車道匝道的加設平行車道長度（應變視距，表 3.3.1.3）未列，車道平衡無法判定';
    const items = rec.kind === 'entrance_parallel'
      ? [['lane balance at merge (N_C >= N_F + N_E - 1)', '>=']]
      : [['lane balance at diverge (N_C >= N_F + N_E - 1)', '>='], ['lane balance at diverge (N_C <= N_F + N_E - 1)', '<=']];
    for (const [item, cmp] of items) rows.push(makeRow(item, rec.id, null, null, cmp, '4.3.5', cell));
    return;
  }
  if (rec.kind === 'entrance_parallel') {
    const nF = throughCount(before);
    const extra = added && after && after.lanes.some((l) => isAddedLaneOf(l, rec.id)) ? 1 : 0;
    const nC = throughCount(after) + extra;
    rows.push(makeRow('lane balance at merge (N_C >= N_F + N_E - 1)', rec.id, nC, nF + nE - 1, '>=', '4.3.5', '匯流：N_C ≥ N_E + N_F − 1'));
  } else {
    const nF = throughCount(after);
    const extra = added && before && before.lanes.some((l) => isAddedLaneOf(l, rec.id)) ? 1 : 0;
    const nC = throughCount(before) + extra;
    rows.push(makeRow('lane balance at diverge (N_C >= N_F + N_E - 1)', rec.id, nC, nF + nE - 1, '>=', '4.3.5', '分流：N_C = N_E + N_F − 1'));
    rows.push(makeRow('lane balance at diverge (N_C <= N_F + N_E - 1)', rec.id, nC, nF + nE - 1, '<=', '4.3.5', '分流：N_C = N_E + N_F − 1'));
  }
}

function laneDropRows(rows, records) {
  const drops = records.filter((r) => r.kind === 'lane_drop').sort((a, b) => a.at_m - b.at_m);
  for (let i = 0; i + 1 < drops.length; i += 1) {
    const a = drops[i];
    const b = drops[i + 1];
    rows.push(makeRow('one lane dropped at a time', `${a.id}->${b.id}`, b.at_m - (a.at_m + a.taper_length_m), 0, '>=', '4.3.5', '車道必須逐次縮減，不可同時縮減兩車道'));
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Ramps

function rampRows(rows, m, ramp) {
  const vd = m.design_speed_kph;
  const id = ramp.id;
  const v = ramp.design_speed_kph;
  const range = rampDesignSpeedRange(ramp.type, vd);
  const cd = ramp.type === 'cd_road';
  const sfx = cd ? ' (宜)' : '';
  rows.push(makeRow(`ramp design speed, minimum${sfx}`, id, v, range.min_kph, '>=', range.table, range.cell));
  rows.push(makeRow(`ramp design speed, maximum${sfx}`, id, v, range.max_kph, '<=', range.table, range.cell));
  if (!cd) {
    if (range.floor_exceeds_band) {
      // F0-T6d: not judged, so not a pass. §4.3.6 point 1 (2) asks for a collector-distributor road or speed-change lanes.
      rows.push(makeRow('ramp design speed, type floor (不宜)', id, v, null, '>=', range.table,
        `類型下限 ${range.type_floor_kph} 高於 50%–80% 帶的上限 ${range.max_kph}，不適用；§4.3.6 第 1 點 (2) 須佈設集散道路或加減速車道。${range.cell}`, 'not_tabulated'));
    } else {
      rows.push(makeRow('ramp design speed, type floor (不宜)', id, v, range.type_floor_kph, '>=', range.table, range.cell));
    }
  }
  if (finite(ramp.max_grade_pct)) {
    const g = rampGrade(v);
    rows.push(codeRow('ramp grade, maximum', id, ramp.max_grade_pct, g.maximum, '<='));
    rows.push(codeRow('ramp grade, recommended', id, ramp.max_grade_pct, g.recommended, '<='));
  }
  const widthCv = finite(ramp.inner_radius_m) && ramp.layout !== undefined && ramp.design_vehicle !== undefined
    ? rampMinimumWidth(ramp.inner_radius_m, ramp.layout, ramp.design_vehicle)
    : null;
  if (widthCv !== null && finite(ramp.carriageway_width_m)) {
    rows.push(codeRow('ramp carriageway width, minimum', id, ramp.carriageway_width_m, widthCv, '>='));
  }
  for (const side of ['left', 'right']) {
    const w = ramp[`shoulder_${side}_m`];
    if (finite(w)) rows.push(makeRow(`ramp shoulder, minimum (${side})`, id, w, SHOULDER_MINIMUM_M, '>=', '4.3.6.2', '附註 (2)：每側不得小於 0.5 m'));
  }
  if (finite(ramp.shoulder_right_m)) {
    rows.push(makeRow('ramp right shoulder, recommended (宜)', id, ramp.shoulder_right_m, SHOULDER_RECOMMENDED_M, '>=', '4.3.6.2', '附註 (2)：右側宜大於 1.8 m，讀作至少 1.8 m (R14)'));
  }
  if (widthCv !== null && finite(ramp.carriageway_width_m) && finite(ramp.shoulder_left_m) && finite(ramp.shoulder_right_m)) {
    const total = ramp.carriageway_width_m + ramp.shoulder_left_m + ramp.shoulder_right_m;
    const item = 'ramp carriageway plus shoulders, upper bound (不宜)';
    if (isValue(widthCv)) {
      rows.push(makeRow(item, id, total, widthCv.value + RAMP_SHOULDER_EXTRA_M, '<=', '4.3.6.2', `附註 (3)：行車道加兩側路肩不宜大於最小行車道寬度 (${widthCv.cell}) 加 3.0 m`));
    } else {
      rows.push(makeRow(item, id, total, null, '<=', widthCv.table, `附註 (3)：${widthCv.cell}`));
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Tunnels

const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

function tunnelRows(rows, m, records) {
  const tunnels = m.tunnels ?? [];
  if (tunnels.length === 0) return;
  const extents = [];
  for (const r of records.filter(isRamp)) {
    const [from, to] = areaOf(r);
    extents.push({ id: r.id, from, to, exit: r.kind !== 'entrance_parallel', nose: noseOf(r) });
  }
  const nose = new Map(extents.map((e) => [e.id, e.nose]));
  for (const w of records.filter((r) => r.kind === 'weave')) {
    if (nose.has(w.entrance_id) && nose.has(w.exit_id)) extents.push({ id: w.id, from: nose.get(w.entrance_id), to: nose.get(w.exit_id), exit: false, nose: null });
  }
  for (const e of extents) {
    const inside = tunnels.reduce((sum, t) => sum + overlap(e.from, e.to, t.start_m, t.end_m), 0);
    rows.push(makeRow('no merge, diverge or weave inside a tunnel (宜)', e.id, inside, 0, '<=', '2.15', '§2.15 第 5 點：公路設計宜避免在隧道內匯入、岔出及交織；值為與隧道重疊的長度 (m)'));
    if (e.exit) {
      const upstream = tunnels.filter((t) => t.end_m <= e.nose).map((t) => e.nose - t.end_m);
      if (upstream.length > 0) {
        rows.push(makeRow('exit nose after tunnel exit (宜)', e.id, Math.min(...upstream), TUNNEL_EXIT_MIN_M, '>=', '4.3.8', '§4.3.8 第 1 點 (6)：出口匝道鼻端距離主線隧道出口宜 300 m 以上'));
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Buildability (R30, F0-T6a)

function buildability(input, records) {
  const { mainline, sections, warnings } = input;
  const conflictReasons = [];
  const unknownReasons = [];
  try {
    for (const c of requiredWindowConflicts({ sections, elements: records }, mainline, { weave_anchor: input.weave_anchor === true })) {
      conflictReasons.push(`exits ${c.exit_a} and ${c.exit_b} need overlapping required windows on ${c.pair[0]}→${c.pair[1]}; F0 supports one exit per preparation window`);
    }
  } catch (e) {
    if (e?.code !== 'not_tabulated') throw e;
    unknownReasons.push(e.message);
  }
  for (const c of input.window_clips ?? []) {
    if (c.kept_m < c.required_m - EPS) {
      conflictReasons.push(`required window for ${c.element_id} clipped to ${fmt(c.kept_m)} m by ${c.clipped_by}; R30 needs ${fmt(c.required_m)} m`);
    }
  }
  const covered = new Set();
  for (const r of records) {
    if (isRamp(r) && (r.ramp_lanes ?? 1) === 2 && r.lengths.added_parallel_m === null) {
      covered.add(r.id);
      unknownReasons.push(`${r.id}: added_parallel_m is not tabulated (the decision sight distance, table 3.3.1.3, is missing at Vd=${mainline.design_speed_kph}), so the two-lane ramp's parallel lane cannot be laid out`);
    }
  }
  for (const w of warnings ?? []) {
    if (/added_parallel_m is not tabulated/.test(w) && !covered.has(w.split(':')[0])) unknownReasons.push(w);
  }
  const buildable = conflictReasons.length > 0 ? false : unknownReasons.length > 0 ? 'unknown' : true;
  return { buildable, unbuildable_reasons: [...conflictReasons, ...unknownReasons] };
}

// ---------------------------------------------------------------------------------------------------------------

export function checkFreewayDesign(input) {
  validate(input);
  const { mainline: m, sections, elements: records } = input;
  const prof = input.alignment_profile ?? null;
  const rows = [];
  mainlineRows(rows, m, records, prof);
  const ramps = records.filter(isRamp);
  for (const rec of ramps) areaRows(rows, m, rec, prof);
  for (const rec of ramps) elementRows(rows, m, rec, prof);
  spacingRows(rows, m, records);
  for (const rec of ramps) balanceRows(rows, sections, rec);
  laneDropRows(rows, records);
  for (const ramp of input.ramps ?? []) rampRows(rows, m, ramp);
  tunnelRows(rows, m, records);
  const summary = { pass: 0, fail: 0, not_tabulated: 0 };
  for (const r of rows) summary[r.status] += 1;
  return { rows, summary, ...buildability(input, records) };
}
