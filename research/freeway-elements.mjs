// G12 F0, Task 4: station-layout elements of a freeway mainline (parallel entrance, parallel and direct exit, weave,
// lane drop, climbing lane, shoulder). Pure arithmetic over the 規範 lookups of freeway-design-code.mjs.
//
// Stations. Every station in and out of this module is an ENGINE station along the reference alignment, that is the
// cumulative 3D chord length of freeway-geometry.mjs `engineStations` (ruling F0-T3a), never the analytic `s_m`. This
// module only adds and subtracts table lengths from stations the caller supplies, so it needs no geometry.
//
// Lanes. Lane index 0 is the outermost (right) lane, as in SUMO. A lane exists on [from_m, to_m). A taper is the lateral
// transition at the lane's start or end and lies inside [from_m, to_m). Sections split wherever a lane begins or ends;
// each lane entry carries the lane's full extent. Shoulders are recorded as elements only, not as section lanes (F0-T4g;
// Task 7 builds shoulder lanes from the shoulder elements only if it needs them).
// `mainline.length_m` must be the ENGINE length of the reference alignment (the last value of `engineStations`), not the
// analytic arc length; it is the last section cut and the bound of every station check.
//
// Interpretations, all [選擇] (controller ruling F0-T4d; the brief does not settle them):
//   - ml_start_m equals nose_m (the 規範 puts the ML start where the ramp's inner edge is 0.6 m from the main edge). BL has no station.
//   - A two-lane entrance puts the added parallel length (Sd, table 3.3.1.3, R13) between ML and AT: the lane's parallel part is
//     ML + Sd and its taper AT follows; ml_end_m stays nose + ML.
//   - Nose Vr has no 規範 value, so speed_vr_kph and dz_m stay null until the caller gives nose.speed_vr_kph; no warning.
//   - Table lengths are tagged "minimum"; shoulder width, nose setback and taper ratios are tagged "recommended".
//   - A user length override replaces the final length and is not scaled by the grade factor.
//   - AT can only be overridden nested (`lengths: { at_m }`), because at_m is also the element's station (F0-T4a).
//   - Weaving section (F0-T4b and F0-T4e, F-19, 規範 table 4.3.9): when an entrance's acceleration lane and the deceleration
//     lane of a same-side exit whose nose is downstream of the entrance nose touch or overlap in station, one continuous
//     auxiliary lane from the entrance nose to the exit nose replaces the overlapped part. Every candidate exit is tried in
//     station order. A deceleration part upstream of the entrance nose stays a deceleration lane, and an acceleration part
//     downstream of the exit nose stays an acceleration lane (and may join the next exit). Lanes that do not touch stay
//     separate. Geometry only; the SUMO weave switch (R6) is separate. Joined entrance and exit records get `joined_auxiliary`.
//   - Two-lane exit (F0-T4f and F0-T4i, 規範 4.3.8 point 1 (5), R13): the added parallel length is Sd (table 3.3.1.3), the mirror
//     of the two-lane entrance. Going downstream: DT taper, Sd, DP, nose. taper_start_m = nose - DP - Sd - DT (R30's s_x moves
//     upstream by Sd), parallel_start_m = taper_start_m + DT, and stations.dp_start_m = nose - DP. The taper stays at the lane's
//     start. An untabulated Sd throws with code "not_tabulated" (unless the length is overridden).
//   - Required windows (R30): each exit's k -> k-1 chain is built from the through lanes live at its taper start, not from the
//     mainline lane count; windows are clipped to [0, length_m].
//
// Defaults. Each length is looked up, scaled by the grade factor where the 規範 says so (AL, BL, DL only, R11), and
// listed in `defaults` with its table and cell. A caller override (`lengths: { al_m: ... }`) replaces the final length,
// is tagged source "user" and is never scaled. A cell that is not tabulated leaves the length null and adds a warning.
import {
  acceleration,
  climbingLane,
  decelerationLength,
  decisionSightDistance,
  directExitLength,
  gradeFactor,
  noseTaperLength,
  parallelExit
} from './freeway-design-code.mjs';

const SHOULDER_RECOMMENDED_M = 1.8; // 規範 4.3.5: 路肩宜大於 1.8 m (R14: recommended, default 1.8)
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const KINDS = ['entrance_parallel', 'exit_parallel', 'exit_direct', 'weave', 'lane_drop', 'climbing_lane', 'shoulder'];
const LENGTH_KEYS = {
  entrance_parallel: ['at_m', 'ml_m', 'al_m', 'bl_m', 'added_parallel_m'],
  exit_parallel: ['dt_m', 'dp_m', 'dl_m', 'added_parallel_m'],
  exit_direct: ['ds_m']
};
// Section lane order, outermost first: ramp lanes, then auxiliary, then climbing lanes sit against the through lanes.
const EXTRA_RANK = { acceleration: 0, deceleration: 0, auxiliary: 1, climbing: 2 };

function fail(message) {
  throw new Error(`Invalid freeway elements: ${message}`);
}

function validateMainline(m) {
  if (m === null || typeof m !== 'object') fail('mainline is required');
  if (!finite(m.design_speed_kph) || !(m.design_speed_kph > 0)) fail('mainline.design_speed_kph must be positive');
  if (!Number.isInteger(m.lanes) || m.lanes < 1) fail('mainline.lanes must be an integer of at least 1');
  if (!finite(m.lane_width_m) || !(m.lane_width_m > 0)) fail('mainline.lane_width_m must be positive');
  if (!finite(m.length_m) || !(m.length_m > 0)) fail('mainline.length_m must be positive');
  if (m.grade_pct !== undefined && m.grade_pct !== null && !finite(m.grade_pct)) fail('mainline.grade_pct must be finite');
  if (m.setting !== 'rural' && m.setting !== 'urban') fail('mainline.setting must be "rural" or "urban"');
}

const entry = (param, value, source, table, cell) => ({ param, value, source, table, cell });

// Resolve one length: user override, else table value times the factor (null factor means untabulated).
function resolveLength(ctx, param, cv, factor, overrides) {
  const { id, defaults, warnings } = ctx;
  if (overrides[param] !== undefined) {
    const v = overrides[param];
    if (!finite(v) || v < 0) fail(`${id}: lengths.${param} must be a finite number of at least 0`);
    defaults.push(entry(param, v, 'user', cv.table, cv.cell));
    return v;
  }
  if (cv.status !== 'value') {
    warnings.push(`${id}: ${param} is not tabulated (table ${cv.table}, ${cv.cell}); the length is absent`);
    return null;
  }
  if (factor === null) return null; // the factor's own warning was already raised
  const v = factor === undefined ? cv.value : cv.value * factor;
  defaults.push(entry(param, v, 'minimum', cv.table, cv.cell));
  return v;
}

function gradeFactorFor(ctx, kind, grade, vd) {
  const cv = gradeFactor(kind, grade, vd);
  if (cv.status !== 'value') {
    ctx.warnings.push(`${ctx.id}: the grade factor is not tabulated (table ${cv.table}, ${cv.cell}); the scaled lengths are absent`);
    return null;
  }
  ctx.defaults.push(entry('grade_factor', cv.value, 'minimum', cv.table, cv.cell));
  return cv.value;
}

function gradeOf(el, main) {
  if (el.grade_pct !== undefined && el.grade_pct !== null && !finite(el.grade_pct)) fail(`${el.id}: grade_pct must be finite`);
  return finite(el.grade_pct) ? el.grade_pct : (main.grade_pct ?? 0);
}

// Reject misspelled keys on every element kind.
const ALLOWED_KEYS = {
  weave: ['kind', 'id', 'entrance_id', 'exit_id'],
  lane_drop: ['kind', 'id', 'at_m', 'lane_index', 'taper_ratio'],
  climbing_lane: ['kind', 'id', 'side', 'start_m', 'end_m', 'entry_taper_ratio', 'exit_taper_ratio'],
  shoulder: ['kind', 'side', 'width_m']
};
function checkKeys(el, id) {
  const allowed = ALLOWED_KEYS[el.kind];
  if (!allowed) return;
  for (const k of Object.keys(el)) if (!allowed.includes(k)) fail(`${id}: unknown key ${k} on ${el.kind}`);
}

const add = (a, b) => (a === null || b === null ? null : a + b);

// Overrides arrive flat (`{ kind, at_m, dl_m: 200 }`) or nested (`lengths: { dl_m: 200 }`). `at_m` is both the station of the
// element and the AT length of an entrance, so AT can only be given nested. Unknown keys are rejected, never ignored.
const COMMON_KEYS = ['kind', 'id', 'side', 'at_m', 'lengths', 'grade_pct'];
const KIND_KEYS = {
  entrance_parallel: ['ramp_lanes', 'ramp_design_speed_kph'],
  exit_parallel: ['ramp_lanes', 'ramp_design_speed_kph', 'nose'],
  exit_direct: []
};

function lengthOverrides(el, kind) {
  const nested = el.lengths ?? {};
  if (nested === null || typeof nested !== 'object') fail(`${el.id}: lengths must be an object`);
  const allowedFlat = LENGTH_KEYS[kind].filter((k) => k !== 'at_m');
  const o = { ...nested };
  for (const k of Object.keys(el)) {
    if (COMMON_KEYS.includes(k) || KIND_KEYS[kind].includes(k)) continue;
    if (!allowedFlat.includes(k)) fail(`${el.id}: unknown key ${k} on ${kind}`);
    if (nested[k] !== undefined) fail(`${el.id}: ${k} is given both flat and in lengths`);
    o[k] = el[k];
  }
  for (const k of Object.keys(o)) {
    if (!LENGTH_KEYS[kind].includes(k)) fail(`${el.id}: unknown length override ${k} (allowed: ${LENGTH_KEYS[kind].join(', ')})`);
  }
  return o;
}

function checkSide(el) {
  if (el.side !== 'right' && el.side !== 'left') fail(`${el.id}: side must be "right" or "left"`);
}

function checkStation(el, key, value, main) {
  if (value !== null && !(value >= 0 && value <= main.length_m)) {
    fail(`${el.id}: ${key} ${value} is outside the mainline [0, ${main.length_m}]`);
  }
}

function layoutEntrance(el, main, warnings, lanes) {
  checkSide(el);
  if (el.ramp_lanes !== 1 && el.ramp_lanes !== 2) fail(`${el.id}: ramp_lanes must be 1 or 2`);
  if (!finite(el.ramp_design_speed_kph) || !(el.ramp_design_speed_kph > 0)) fail(`${el.id}: ramp_design_speed_kph must be positive`);
  const vd = main.design_speed_kph;
  const grade = gradeOf(el, main);
  const over = lengthOverrides(el, 'entrance_parallel');
  const ctx = { id: el.id, defaults: [], warnings };
  const acc = acceleration(vd, el.ramp_design_speed_kph);
  const at_m = resolveLength(ctx, 'at_m', acc.at, undefined, over);
  const ml_m = resolveLength(ctx, 'ml_m', acc.ml, undefined, over);
  // The grade factor scales the 加減速長度 only, never AT or ML (R11).
  const factor = gradeFactorFor(ctx, 'accel', grade, vd);
  const al_m = resolveLength(ctx, 'al_m', acc.al, factor, over);
  const bl_m = resolveLength(ctx, 'bl_m', acc.bl, factor, over);
  // Two-lane entrance: the added parallel lane is one decision sight distance long (§4.3.8 point 2 (5), R13).
  let added_parallel_m = 0;
  if (el.ramp_lanes === 2) {
    added_parallel_m = resolveLength(ctx, 'added_parallel_m', decisionSightDistance(vd, main.setting), undefined, over);
  } else if (over.added_parallel_m !== undefined) {
    fail(`${el.id}: added_parallel_m applies to a two-lane entrance only`);
  }
  checkStation(el, 'at_m', el.at_m, main);
  const nose_m = el.at_m;
  const ml_end_m = add(nose_m, ml_m);
  const parallel_end_m = add(ml_end_m, added_parallel_m);
  const taper_end_m = add(parallel_end_m, at_m);
  checkStation(el, 'taper_end_m', taper_end_m, main);
  if (taper_end_m !== null) {
    lanes.push({
      role: 'acceleration', side: el.side, element_id: el.id, from_m: nose_m, to_m: taper_end_m,
      taper: taperOrNull(parallel_end_m, taper_end_m)
    });
  } else {
    warnings.push(`${el.id}: the acceleration lane is left out of the sections because a length is absent`);
  }
  return {
    kind: 'entrance_parallel',
    id: el.id,
    side: el.side,
    ramp_lanes: el.ramp_lanes,
    ramp_design_speed_kph: el.ramp_design_speed_kph,
    stations: { nose_m, ml_start_m: nose_m, ml_end_m, taper_end_m },
    lengths: { at_m, ml_m, al_m, bl_m, added_parallel_m },
    grade_pct: grade,
    joined_auxiliary: false,
    defaults: ctx.defaults
  };
}

function noseOf(el, shoulders, ctx) {
  const o = el.nose ?? {};
  for (const k of Object.keys(o)) if (k !== 'setback_c_m' && k !== 'speed_vr_kph') fail(`${el.id}: unknown nose override ${k}`);
  let setback_c_m;
  if (o.setback_c_m !== undefined) {
    if (!finite(o.setback_c_m) || !(o.setback_c_m > 0)) fail(`${el.id}: nose.setback_c_m must be positive`);
    setback_c_m = o.setback_c_m;
    ctx.defaults.push(entry('setback_c_m', setback_c_m, 'user', '4.3.8', '第 1 點 (4)：C 宜大於路肩寬'));
  } else {
    // C 宜大於路肩寬: recommended, default the shoulder width of that side (R14).
    setback_c_m = shoulders[el.side] ?? SHOULDER_RECOMMENDED_M;
    ctx.defaults.push(entry('setback_c_m', setback_c_m, 'recommended', '4.3.8', '第 1 點 (4)：C 宜大於路肩寬，預設取該側路肩寬 (R14)'));
  }
  let speed_vr_kph = null;
  if (o.speed_vr_kph !== undefined) {
    if (!finite(o.speed_vr_kph) || !(o.speed_vr_kph > 0)) fail(`${el.id}: nose.speed_vr_kph must be positive`);
    speed_vr_kph = o.speed_vr_kph;
    ctx.defaults.push(entry('speed_vr_kph', speed_vr_kph, 'user', '4.3.8', '第 1 點 (4)：Vr 鼻端平均行駛速率'));
  } else {
    // The 規範 gives no value for Vr (the nose-average speed), so none is invented: Vr and DZ stay null until the caller
    // supplies nose.speed_vr_kph. This is a missing input, not an untabulated cell, so it raises no warning.
  }
  const dz_m = speed_vr_kph === null ? null : noseTaperLength(setback_c_m, speed_vr_kph);
  return { setback_c_m, speed_vr_kph, dz_m };
}

function layoutExitParallel(el, main, shoulders, warnings, lanes) {
  checkSide(el);
  if (!finite(el.ramp_design_speed_kph) || !(el.ramp_design_speed_kph > 0)) fail(`${el.id}: ramp_design_speed_kph must be positive`);
  const vd = main.design_speed_kph;
  const grade = gradeOf(el, main);
  const ramp_lanes = el.ramp_lanes ?? 1;
  if (ramp_lanes !== 1 && ramp_lanes !== 2) fail(`${el.id}: ramp_lanes must be 1 or 2`);
  const over = lengthOverrides(el, 'exit_parallel');
  const ctx = { id: el.id, defaults: [], warnings };
  const pe = parallelExit(vd);
  const dt_m = resolveLength(ctx, 'dt_m', pe.dt, undefined, over);
  const dp_m = resolveLength(ctx, 'dp_m', pe.dp, undefined, over);
  const factor = gradeFactorFor(ctx, 'decel', grade, vd);
  const dl_m = resolveLength(ctx, 'dl_m', decelerationLength(vd, el.ramp_design_speed_kph), factor, over);
  // Two-lane exit: the added parallel length is one decision sight distance (§4.3.8 point 1 (5), R13). F0-T4i: it mirrors the
  // two-lane entrance, so going downstream the order is DT (taper) -> Sd -> DP -> nose.
  let added_parallel_m = 0;
  if (ramp_lanes === 2) {
    const sd = decisionSightDistance(vd, main.setting);
    if (sd.status !== 'value' && over.added_parallel_m === undefined) {
      const err = new Error(`${el.id}: the added parallel length of a two-lane exit needs the decision sight distance, which is not tabulated (table ${sd.table}, ${sd.cell})`);
      err.code = 'not_tabulated';
      throw err;
    }
    added_parallel_m = resolveLength(ctx, 'added_parallel_m', sd, undefined, over);
  } else if (over.added_parallel_m !== undefined) {
    fail(`${el.id}: added_parallel_m applies to a two-lane exit only`);
  }
  checkStation(el, 'at_m', el.at_m, main);
  const nose_m = el.at_m;
  const dp_start_m = dp_m === null ? null : nose_m - dp_m; // the DP segment starts here (the Sd segment ends)
  const parallel_start_m = add(dp_start_m, -added_parallel_m); // end of the DT taper, start of the Sd + DP parallel part
  const taper_start_m = add(parallel_start_m, dt_m === null ? null : -dt_m);
  checkStation(el, 'taper_start_m', taper_start_m, main);
  const nose = noseOf(el, shoulders, ctx);
  if (taper_start_m !== null) {
    lanes.push({
      role: 'deceleration', side: el.side, element_id: el.id, from_m: taper_start_m, to_m: nose_m,
      taper: taperOrNull(taper_start_m, parallel_start_m)
    });
  } else {
    warnings.push(`${el.id}: the deceleration lane is left out of the sections because a length is absent`);
  }
  return {
    kind: 'exit_parallel',
    id: el.id,
    side: el.side,
    ramp_lanes,
    ramp_design_speed_kph: el.ramp_design_speed_kph,
    stations: ramp_lanes === 2 ? { taper_start_m, parallel_start_m, dp_start_m, nose_m } : { taper_start_m, parallel_start_m, nose_m },
    lengths: ramp_lanes === 2 ? { dt_m, dp_m, dl_m, added_parallel_m } : { dt_m, dp_m, dl_m },
    nose,
    grade_pct: grade,
    joined_auxiliary: false,
    defaults: ctx.defaults
  };
}

function layoutExitDirect(el, main, warnings, lanes) {
  checkSide(el);
  const over = lengthOverrides(el, 'exit_direct');
  const ctx = { id: el.id, defaults: [], warnings };
  const ds_m = resolveLength(ctx, 'ds_m', directExitLength(main.design_speed_kph), undefined, over);
  checkStation(el, 'at_m', el.at_m, main);
  const nose_m = el.at_m;
  const taper_start_m = ds_m === null ? null : nose_m - ds_m;
  checkStation(el, 'taper_start_m', taper_start_m, main);
  if (taper_start_m !== null) {
    lanes.push({
      role: 'deceleration', side: el.side, element_id: el.id, from_m: taper_start_m, to_m: nose_m,
      taper: taperOrNull(taper_start_m, nose_m)
    });
  } else {
    warnings.push(`${el.id}: the deceleration lane is left out of the sections because DS is absent`);
  }
  // `side` is not in the briefed record, but the required-window check needs it.
  return { kind: 'exit_direct', id: el.id, side: el.side, stations: { taper_start_m, nose_m }, lengths: { ds_m }, joined_auxiliary: false, defaults: ctx.defaults };
}

function layoutLaneDrop(el, main, lanes, droppedIdx) {
  if (!Number.isInteger(el.lane_index) || el.lane_index < 0 || el.lane_index >= main.lanes) {
    fail(`${el.id}: lane_index must be an integer in [0, ${main.lanes - 1}]`);
  }
  if (droppedIdx.has(el.lane_index)) fail(`${el.id}: through lane ${el.lane_index} is already dropped`);
  if (droppedIdx.size + 1 >= main.lanes) fail(`${el.id}: a lane drop cannot remove the last through lane`);
  droppedIdx.add(el.lane_index);
  const defaults = [];
  let taper_ratio = main.design_speed_kph / 2; // 規範 4.3.5: 漸變率宜用 Vd/2 : 1
  if (el.taper_ratio !== undefined) {
    if (!finite(el.taper_ratio) || !(el.taper_ratio > 0)) fail(`${el.id}: taper_ratio must be positive`);
    taper_ratio = el.taper_ratio;
    defaults.push(entry('taper_ratio', taper_ratio, 'user', '4.3.5', '車道縮減漸變率 Vd/2 : 1'));
  } else {
    defaults.push(entry('taper_ratio', taper_ratio, 'recommended', '4.3.5', `車道縮減漸變率宜用 Vd/2 : 1, Vd=${main.design_speed_kph}`));
  }
  checkStation(el, 'at_m', el.at_m, main);
  const taper_length_m = taper_ratio * main.lane_width_m;
  const to_m = el.at_m + taper_length_m;
  checkStation(el, 'taper end', to_m, main);
  const lane = lanes.find((l) => l.role === 'through' && l.through_index === el.lane_index);
  lane.to_m = to_m;
  lane.taper = { start_m: el.at_m, end_m: to_m };
  return { kind: 'lane_drop', id: el.id, at_m: el.at_m, lane_index: el.lane_index, taper_ratio, taper_length_m, defaults };
}

function layoutClimbing(el, main, lanes) {
  const side = el.side ?? 'right';
  if (side !== 'right' && side !== 'left') fail(`${el.id}: side must be "right" or "left"`);
  if (!finite(el.start_m) || !finite(el.end_m) || !(el.end_m > el.start_m)) fail(`${el.id}: start_m and end_m must be finite with end_m > start_m`);
  checkStation(el, 'start_m', el.start_m, main);
  checkStation(el, 'end_m', el.end_m, main);
  const cl = climbingLane(main.design_speed_kph); // §3.11.2: Vd/5 : 1 in, Vd/2 : 1 out
  const defaults = [];
  const ratio = (key, code) => {
    if (el[key] !== undefined) {
      if (!finite(el[key]) || !(el[key] > 0)) fail(`${el.id}: ${key} must be positive`);
      defaults.push(entry(key, el[key], 'user', cl.table, cl.cell));
      return el[key];
    }
    defaults.push(entry(key, code, 'recommended', cl.table, cl.cell));
    return code;
  };
  const entry_taper_ratio = ratio('entry_taper_ratio', cl.entry_taper_ratio);
  const exit_taper_ratio = ratio('exit_taper_ratio', cl.exit_taper_ratio);
  const inLen = entry_taper_ratio * main.lane_width_m;
  const outLen = exit_taper_ratio * main.lane_width_m;
  if (el.start_m + inLen + outLen > el.end_m) fail(`${el.id}: the climbing lane is shorter than its two tapers (${inLen} + ${outLen} m)`);
  lanes.push({
    role: 'climbing', side, element_id: el.id, from_m: el.start_m, to_m: el.end_m,
    taper: { start_m: el.start_m, end_m: el.start_m + inLen },
    exit_taper: { start_m: el.end_m - outLen, end_m: el.end_m }
  });
  return { kind: 'climbing_lane', id: el.id, start_m: el.start_m, end_m: el.end_m, entry_taper_ratio, exit_taper_ratio, defaults };
}

// A zero-length taper is null everywhere, whether the lane is split or not (N4).
function taperOrNull(start_m, end_m) {
  return end_m > start_m ? { start_m, end_m } : null;
}

// A taper clipped to its piece of a split lane (null when no part of it is left).
function clipTaper(taper, lo, hi) {
  if (!taper) return null;
  const start_m = Math.max(taper.start_m, lo);
  const end_m = Math.min(taper.end_m, hi);
  return end_m > start_m ? { start_m, end_m } : null;
}

// F0-T4b and F0-T4e: join an entrance's acceleration lane and a same-side exit's deceleration lane into one auxiliary lane when
// they touch or overlap in station and the exit nose is downstream of the entrance nose. Candidates are tried in station order.
// The auxiliary lane runs from the entrance nose to the exit nose. A deceleration part upstream of the entrance nose stays a
// deceleration lane (head), and an acceleration part downstream of the exit nose stays an acceleration lane (tail) that may join
// the next exit. Returns the joined (entrance, exit) id pairs.
function joinWeavingLanes(lanes) {
  const joins = [];
  const queue = lanes.filter((l) => l.role === 'acceleration').sort((x, y) => x.from_m - y.from_m);
  while (queue.length > 0) {
    const a = queue.shift();
    const d = lanes
      .filter((l) => l.role === 'deceleration' && l.side === a.side && l.to_m > a.from_m && l.from_m <= a.to_m)
      .sort((x, y) => x.to_m - y.to_m)[0];
    if (!d) continue;
    lanes.splice(lanes.indexOf(a), 1);
    lanes.splice(lanes.indexOf(d), 1);
    lanes.push({
      role: 'auxiliary', side: a.side, element_id: `${a.element_id}->${d.element_id}`, element_ids: [a.element_id, d.element_id],
      from_m: a.from_m, to_m: d.to_m, taper: null
    });
    if (d.from_m < a.from_m) lanes.push({ ...d, to_m: a.from_m, taper: clipTaper(d.taper, d.from_m, a.from_m) });
    if (a.to_m > d.to_m) {
      const tail = { ...a, from_m: d.to_m, taper: clipTaper(a.taper, d.to_m, a.to_m) };
      lanes.push(tail);
      queue.push(tail);
      queue.sort((x, y) => x.from_m - y.from_m);
    }
    joins.push({ entrance_id: a.element_id, exit_id: d.element_id });
  }
  return joins;
}

function buildSections(main, lanes) {
  const cuts = new Set([0, main.length_m]);
  for (const l of lanes) {
    cuts.add(l.from_m);
    cuts.add(l.to_m);
  }
  const marks = [...cuts].filter((c) => c >= 0 && c <= main.length_m).sort((a, b) => a - b);
  const rank = (l) => EXTRA_RANK[l.role];
  const sections = [];
  for (let i = 0; i + 1 < marks.length; i += 1) {
    const a = marks[i];
    const b = marks[i + 1];
    const live = lanes.filter((l) => l.from_m <= a && b <= l.to_m);
    const right = live.filter((l) => l.role !== 'through' && l.side === 'right').sort((x, y) => rank(x) - rank(y));
    const through = live.filter((l) => l.role === 'through').sort((x, y) => x.through_index - y.through_index);
    const left = live.filter((l) => l.role !== 'through' && l.side === 'left').sort((x, y) => rank(y) - rank(x));
    const ordered = [...right, ...through, ...left];
    const out = ordered.map((l, index) => {
      const lane = {
        index, role: l.role, from_m: l.from_m, to_m: l.to_m, taper: l.taper ?? null,
        through_index: l.role === 'through' ? l.through_index : null, element_id: l.element_id ?? null, side: l.side ?? null
      };
      if (l.exit_taper) lane.exit_taper = l.exit_taper;
      if (l.element_ids) lane.element_ids = [...l.element_ids];
      return lane;
    });
    sections.push({ start_m: a, end_m: b, lane_count: out.length, lanes: out });
  }
  return sections;
}

const anchorOf = (r) => {
  if (r.kind === 'shoulder') return -Infinity;
  if (r.kind === 'weave') return Infinity;
  if (r.kind === 'lane_drop') return r.at_m;
  if (r.kind === 'climbing_lane') return r.start_m;
  return r.stations.nose_m;
};

export function layoutFreewayElements(mainline, elements) {
  validateMainline(mainline);
  if (!Array.isArray(elements)) fail('elements must be an array');
  const warnings = [];
  const lanes = [];
  for (let i = 0; i < mainline.lanes; i += 1) {
    lanes.push({ role: 'through', through_index: i, side: null, element_id: null, from_m: 0, to_m: mainline.length_m, taper: null });
  }
  const seen = new Set();
  const named = elements.map((el, i) => {
    if (el === null || typeof el !== 'object') fail(`element ${i} must be an object`);
    if (!KINDS.includes(el.kind)) fail(`element ${i}: unknown kind ${JSON.stringify(el.kind)} (expected one of ${KINDS.join(', ')})`);
    const id = el.kind === 'shoulder' ? `shoulder_${el.side}` : (el.id ?? `${el.kind}_${i}`);
    if (seen.has(id)) fail(`duplicate element id ${id}`);
    seen.add(id);
    checkKeys(el, id);
    return { ...el, id };
  });
  // Shoulders first: the nose setback of an exit defaults to its side's shoulder width.
  const shoulderWidth = {};
  const records = [];
  for (const el of named.filter((e) => e.kind === 'shoulder')) {
    if (el.side !== 'right' && el.side !== 'left') fail(`${el.id}: side must be "right" or "left"`);
    const user = el.width_m !== undefined;
    if (user && (!finite(el.width_m) || !(el.width_m > 0))) fail(`${el.id}: width_m must be positive`);
    const width_m = user ? el.width_m : SHOULDER_RECOMMENDED_M;
    shoulderWidth[el.side] = width_m;
    records.push({
      kind: 'shoulder', side: el.side, width_m,
      defaults: [entry('width_m', width_m, user ? 'user' : 'recommended', '4.3.5', user ? '路肩寬（使用者）' : '路肩宜大於 1.8 m，預設取 1.8 (R14)')]
    });
  }
  const dropped = new Set();
  for (const el of named) {
    if (el.kind === 'entrance_parallel') records.push(layoutEntrance(el, mainline, warnings, lanes));
    else if (el.kind === 'exit_parallel') records.push(layoutExitParallel(el, mainline, shoulderWidth, warnings, lanes));
    else if (el.kind === 'exit_direct') records.push(layoutExitDirect(el, mainline, warnings, lanes));
    else if (el.kind === 'lane_drop') records.push(layoutLaneDrop(el, mainline, lanes, dropped));
    else if (el.kind === 'climbing_lane') records.push(layoutClimbing(el, mainline, lanes));
  }
  for (const el of named.filter((e) => e.kind === 'weave')) {
    const ent = records.find((r) => r.kind === 'entrance_parallel' && r.id === el.entrance_id);
    const ext = records.find((r) => (r.kind === 'exit_parallel' || r.kind === 'exit_direct') && r.id === el.exit_id);
    if (!ent) fail(`${el.id}: entrance_id ${el.entrance_id} is not an entrance_parallel element`);
    if (!ext) fail(`${el.id}: exit_id ${el.exit_id} is not an exit element`);
    const nose_distance_m = ext.stations.nose_m - ent.stations.nose_m;
    if (!(nose_distance_m > 0)) fail(`${el.id}: the exit nose must be downstream of the entrance nose`);
    // Whether the distance meets 2Lr is Task 6's check; no warning here.
    records.push({ kind: 'weave', id: el.id, entrance_id: el.entrance_id, exit_id: el.exit_id, nose_distance_m });
  }
  // Stable sort by station (shoulders first, weaves last).
  const order = records.map((r, i) => [r, i]).sort((a, b) => (anchorOf(a[0]) - anchorOf(b[0])) || (a[1] - b[1]));
  const sorted = order.map((x) => x[0]);
  for (const j of joinWeavingLanes(lanes)) {
    for (const r of sorted) if (r.id === j.entrance_id || r.id === j.exit_id) r.joined_auxiliary = true;
  }
  return { sections: buildSections(mainline, lanes), elements: sorted, warnings };
}

// R30 required windows. For an exit with taper start s_x, the car must be able to change from the k-th through lane to the
// (k-1)-th inside [s_x - k*Sd, s_x - (k-1)*Sd), k = 1 .. L-1, where the L through lanes live at s_x are read from
// `layout.sections` (a dropped lane is not counted) and Sd is the decision sight distance (table 3.3.1.3, R13). A right exit
// counts lanes from the right, a left exit from the left. Each window is clipped to [0, length_m].
// Two exits on the same side whose windows overlap on the same (source, target) lane pair are reported, never merged (R30,
// "Two exits' required windows"). The result lists each overlap with exit_a upstream of exit_b. `pair` is [source, target] in
// through-lane indices (0 is the rightmost). Exits on opposite sides use different lane pairs and never conflict.
// When Sd or an exit's taper start is not tabulated the windows are unknown, so this throws with `code === "not_tabulated"`
// instead of returning an empty list that could read as no conflict.
// G12 F1 Task 9 (F1-R5, C-181): with `{ weave_anchor: true }` a joined exit's s_x is its entrance nose (the start of the auxiliary
// lane in `layout.sections`) instead of its own taper start. The default `false` is the F0 behaviour.
export function requiredWindowConflicts(layout, mainline, { weave_anchor = false } = {}) {
  validateMainline(mainline);
  const allExits = (layout?.elements ?? []).filter((e) => e.kind === 'exit_parallel' || e.kind === 'exit_direct');
  if (allExits.length < 2) return [];
  const unknown = allExits.filter((e) => e.stations.taper_start_m === null);
  if (unknown.length > 0) {
    const err = new Error(`Cannot compute required windows: the taper start of ${unknown.map((e) => e.id).join(', ')} is unknown because a length is not tabulated`);
    err.code = 'not_tabulated';
    throw err;
  }
  const cv = decisionSightDistance(mainline.design_speed_kph, mainline.setting);
  if (cv.status !== 'value') {
    const err = new Error(`Cannot compute required windows: decision sight distance is not tabulated (table ${cv.table}, ${cv.cell})`);
    err.code = 'not_tabulated';
    throw err;
  }
  const sd = cv.value;
  const windowAnchor = (e) => {
    if (!weave_anchor || e.joined_auxiliary !== true) return e.stations.taper_start_m;
    for (const sec of layout.sections) {
      const aux = sec.lanes.find((l) => l.role === 'auxiliary' && l.element_ids?.[1] === e.id);
      if (aux) return aux.from_m;
    }
    return e.stations.taper_start_m;
  };
  const windowsOf = (e) => {
    const sx = windowAnchor(e);
    const sec = layout.sections.find((x) => x.start_m <= sx && sx < x.end_m) ?? layout.sections.at(-1);
    const live = sec.lanes.filter((l) => l.role === 'through').map((l) => l.through_index).sort((x, y) => x - y);
    const L = live.length;
    const out = [];
    for (let k = 1; k <= L - 1; k += 1) {
      const pair = e.side === 'right' ? [live[k], live[k - 1]] : [live[L - 1 - k], live[L - k]];
      const lo = Math.max(0, sx - k * sd);
      const hi = Math.min(mainline.length_m, sx - (k - 1) * sd);
      if (hi > lo) out.push({ pair, lo, hi });
    }
    return out;
  };
  const exits = allExits
    .map((e) => ({ id: e.id, side: e.side, sx: windowAnchor(e), windows: windowsOf(e) }))
    .sort((x, y) => x.sx - y.sx);
  const out = [];
  for (let i = 0; i < exits.length; i += 1) {
    for (let j = i + 1; j < exits.length; j += 1) {
      const a = exits[i];
      const b = exits[j];
      if (a.side !== b.side) continue;
      for (const wa of a.windows) {
        for (const wb of b.windows) {
          if (wa.pair[0] !== wb.pair[0] || wa.pair[1] !== wb.pair[1]) continue;
          const overlap = Math.min(wa.hi, wb.hi) - Math.max(wa.lo, wb.lo);
          if (overlap > 0) out.push({ exit_a: a.id, exit_b: b.id, pair: [...wa.pair], overlap_m: overlap });
        }
      }
    }
  }
  return out;
}
