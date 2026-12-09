// library-v2 (v0.9 T8, G7): sourced prior values for the vehicle capability quantities, as a parameter-set version that is OFF by default.
//
// Absent = unchanged: nothing in library/index.js, library/data/index.js or the compiled LIBRARY imports this file, so the values
// the engines read (physics/library-presets.js, research/corridor-world.mjs, studio/sandbox/profiles.js) are exactly what they were.
// A consumer that wants the v2 priors imports this module explicitly. The N-001 `current` values stay in native/core/world/profile.h.
//
// What a v2 value is: a prior centre or range for the fit (T13, T15), with its source, locator, reading level, access date and the
// definition of the quantity (`basis`). Different bases are never combined. A spread that comes from repeats of one vehicle, from
// riders on one bike model, or from a handful of models is not a fleet distribution (only "multi-vehicle-observed" is).
import { FIELDS, validateLibrary } from "./schema.js";
import { N001_CELLS } from "./data/v2/n001.js";
import { SOURCES_V2 } from "./data/v2/sources.js";
import { ROWS_V2 } from "./data/v2/values.js";

export const LIBRARY_V2_ID = "library-v2";
export const LIBRARY_V2_ENABLED_BY_DEFAULT = false;
export const G = 9.80665;

// A search snippet is never a reading level: a number seen only in a search result is not entered.
export const READING_LEVELS = ["full-text-original", "full-text-summariser", "page-image", "secondary"];
export const ROLES = ["measured", "derived", "derived_range", "regulatory_floor", "reference_statement", "engine_current_unsourced", "unavailable"];
export const PRIOR_USES = ["centre_and_range", "range_only", "reference_only", "none"];
export const SPREAD_KINDS = ["none", "repeat-single-vehicle", "rider-to-rider", "group-means", "model-to-model", "site-mean-range", "multi-vehicle-observed"];
export const SCOPE_KINDS = ["class", "variant", "test_surface", "design_vehicle"];
export const SPECIAL_CLASS_IDS = ["all-vehicles"];
export const N001_CLASSES = ["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"];
export const N001_QUANTITY = { a: "acceleration_mps2", b: "max_decel_mps2", s0: "standstill_gap_m" };

// quantity -> basis -> unit. The basis is the definition of the quantity.
export const BASES = {
  max_decel_mps2: {
    v2s: "m/s²", // v²/2s from the stopping distance, includes the brake build-up time (lower than steady state)
    steady: "m/s²", // steady-state deceleration after the build-up, from an accelerometer
    mfdd: "m/s²", // mean fully developed deceleration of the regulation (0.8v to 0.1v), no build-up
    rider_achieved: "m/s²", // deceleration the rider reached (skill and machine mixed)
    curve_limited_steady: "m/s²",
    fleet_spread: "m/s²",
  },
  acceleration_mps2: {
    mean_0_to_v_full_throttle: "m/s²", // v / t over a full-throttle run from rest
    mean_accel_phase: "m/s²", // mean over the whole acceleration phase of ordinary riders
    mean_signal_approach: "m/s²", // mean over the acceleration part of a signal approach
    peak_from_rest: "m/s²",
    fleet_spread: "m/s²",
  },
  standstill_gap_m: { observed_stopped_pair_gap: "m", fleet_spread: "m" }, // bumper-to-bumper spacing of two stopped vehicles
  grip_utilisation: { decel_over_pfc: "1", floor_over_pbc: "1" },
  surface_friction_reference: { pfc_e1337_40mph: "1", pfc_f2493_e1337_19: "1", pbc_r78: "1", astm_peak_skid_pad: "1", astm_slide_skid_pad: "1", skid_number: "SN" },
  min_turn_radius_m: {
    maker_undefined: "m", maker_diameter_half: "m", design_envelope_outer_front_wheel: "m", reading_a_rear_axle: "m", reading_b_rear_axle: "m",
  },
  wheelbase_m: { dimension: "m" },
  overhang_front_m: { dimension: "m" },
  overhang_rear_m: { dimension: "m" },
};

const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
const num = v => typeof v === "number" && Number.isFinite(v);
const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
const v2s = (v, s) => (v * v) / (2 * s);
const KMH = 1 / 3.6, MPH = 0.44704, FT = 0.3048;
const byId = rows => new Map(rows.map(row => [row.id, row]));
const radiusA = (R, l, t) => Math.sqrt(R * R - l * l) - t / 2;
const radiusB = (R, l, of, W) => Math.sqrt(R * R - (l + of) * (l + of)) - W / 2;

// Recompute value / lo / hi of a row from the raw numbers the source gives. Returns { value?, lo?, hi?, tol }.
export function evalCalc(calc, rows) {
  const row = id => { const r = rows.get(id); if (!r) throw new Error(`calc refers to unknown row ${id}`); return r; };
  const loOf = id => row(id).lo ?? row(id).value;
  const hiOf = id => row(id).hi ?? row(id).value;
  switch (calc.kind) {
    case "v2s_kmh_m": {
      const out = { value: v2s(calc.v_kmh * KMH, mean(calc.s_m)), tol: 0.006 };
      if (calc.lo_calc) out.lo = v2s(calc.lo_calc.v_kmh * KMH, mean(calc.lo_calc.s_m));
      return out;
    }
    case "v2s_kmh_m_weighted": {
      const n = calc.groups.reduce((a, g) => a + g.n, 0);
      const s = calc.groups.reduce((a, g) => a + g.n * g.s_m, 0) / n;
      return { value: v2s(calc.v_kmh * KMH, s), lo: loOf(calc.lo_from[0]), hi: hiOf(calc.hi_from[0]), tol: 0.006 };
    }
    case "v2s_mph_ft": {
      const at = c => v2s(c.v_mph * MPH, mean(c.s_ft) * FT);
      const out = { value: at(calc), tol: 0.006 };
      if (calc.lo_calc) out.lo = at(calc.lo_calc);
      if (calc.hi_calc) out.hi = at(calc.hi_calc);
      return out;
    }
    case "v2s_mph_ft_pool": {
      const per = calc.pools.map(p => v2s(p.v_mph * MPH, mean(p.s_ft) * FT));
      const stops = calc.pools.flatMap(p => p.s_ft.map(s => v2s(p.v_mph * MPH, s * FT)));
      return { value: mean(per), lo: Math.min(...stops), hi: Math.max(...stops), tol: 0.006 };
    }
    case "g_to_ms2": return { value: calc.g * G, tol: 0.006 };
    case "g_range_to_ms2": return { lo: calc.g_lo * G, hi: calc.g_hi * G, tol: 0.006 };
    case "g_list_mean_to_ms2": return { value: mean(calc.g) * G, tol: 0.006 };
    case "ratio_range_from_row": {
      const a = row(calc.row).value / G;
      return { lo: a / calc.den_hi, hi: a / calc.den_lo, tol: 0.011 };
    }
    case "ratio_ms2_over_mu": return { value: calc.a / (calc.mu * G), tol: 0.006 };
    case "ratio_g_over_pfc_pair": return { lo: calc.num_g_lo / calc.pfc, hi: calc.num_g_hi / calc.pfc, tol: 0.011 };
    case "mean_accel_kmh_s": return { value: (calc.v_kmh * KMH) / mean(calc.t_s), tol: 0.006 };
    case "mean_accel_mph_s": return { value: (calc.v_mph * MPH) / mean(calc.t_s), tol: 0.0006 };
    case "ftps2": return { value: calc.ftps2 * FT, tol: 0.006 };
    case "half": return { value: calc.x / 2, tol: 0.006 };
    case "radius_a": return { value: radiusA(calc.R, calc.l, calc.t), tol: 0.006 };
    case "radius_b": return { value: radiusB(calc.R, calc.l, calc.of, calc.W), tol: 0.006 };
    case "radius_a_range": return { lo: radiusA(calc.R, calc.l, calc.t_hi), hi: radiusA(calc.R, calc.l, calc.t_lo), tol: 0.011 };
    case "radius_a_range_R": return { lo: radiusA(calc.R_lo, calc.l, calc.t), hi: radiusA(calc.R_hi, calc.l, calc.t), tol: 0.011 };
    case "from_rows": {
      const out = { tol: 0.006 };
      if (calc.value_from) out.value = row(calc.value_from).value;
      if (calc.lo_from) out.lo = loOf(calc.lo_from);
      if (calc.hi_from) out.hi = hiOf(calc.hi_from);
      return out;
    }
    case "from_rows_mean": return { value: mean(calc.rows.map(id => row(id).value)), lo: loOf(calc.lo_from), hi: hiOf(calc.hi_from), tol: 0.011 };
    default: throw new Error(`unknown calc kind ${calc.kind}`);
  }
}

// validateV2 never throws; it returns every problem. `base` is the library DATA (for class, variant and source ids).
export function validateV2(v2 = { sources: SOURCES_V2, rows: ROWS_V2, cells: N001_CELLS }, base) {
  const errors = [];
  const sources = v2.sources ?? [], rows = v2.rows ?? [], cells = v2.cells ?? [];
  const baseSources = new Set((base?.sources ?? []).map(s => s.id));
  const classIds = new Set((base?.classes ?? []).map(c => c.id));
  const variantIds = new Set((base?.variants ?? []).map(v => v.id));
  const v2Sources = new Set();
  for (const source of sources) {
    if (baseSources.has(source.id)) errors.push(`v2 source ${source.id} collides with a library source id`);
    if (v2Sources.has(source.id)) errors.push(`duplicate v2 source ${source.id}`);
    v2Sources.add(source.id);
  }
  // Source shape: reuse the library validator on base plus the v2 sources (it checks kind, title, publisher, url, retrieved...).
  const merged = validateLibrary({ ...base, sources: [...(base?.sources ?? []), ...sources] });
  for (const e of merged.errors) if (/^source /.test(e)) errors.push(`v2 ${e}`);
  const allSources = new Set([...baseSources, ...v2Sources]);

  const rowById = new Map();
  for (const row of rows) {
    const where = `row ${row?.id}`;
    if (typeof row?.id !== "string" || !row.id) { errors.push("row without an id"); continue; }
    if (rowById.has(row.id)) { errors.push(`${where}: duplicate id`); continue; }
    rowById.set(row.id, row);
  }
  for (const row of rows) {
    const where = `row ${row.id}`;
    const unavailable = row.role === "unavailable";
    const noSource = unavailable || row.role === "engine_current_unsourced";
    if (!ROLES.includes(row.role)) errors.push(`${where}: role "${row.role}" is not one of ${ROLES.join(", ")}`);
    if (!PRIOR_USES.includes(row.prior)) errors.push(`${where}: prior "${row.prior}" is not one of ${PRIOR_USES.join(", ")}`);
    // Scope
    if (!isObj(row.scope) || !SCOPE_KINDS.includes(row.scope.kind)) errors.push(`${where}: scope.kind must be one of ${SCOPE_KINDS.join(", ")}`);
    else if (row.scope.kind === "class" && base && !classIds.has(row.scope.id) && !SPECIAL_CLASS_IDS.includes(row.scope.id)) errors.push(`${where}: unknown class "${row.scope.id}"`);
    else if (row.scope.kind === "variant" && base && !variantIds.has(row.scope.id)) errors.push(`${where}: unknown variant "${row.scope.id}"`);
    // Quantity and basis fix the unit; a row with a basis its quantity does not define is a mixed-definition error.
    const bases = BASES[row.quantity];
    if (!bases) errors.push(`${where}: unknown quantity "${row.quantity}"`);
    else if (!Object.hasOwn(bases, row.basis)) errors.push(`${where}: basis "${row.basis}" is not defined for ${row.quantity} (${Object.keys(bases).join(", ")})`);
    else if (row.basis === "fleet_spread" && !unavailable) errors.push(`${where}: basis fleet_spread is only for unavailable rows`);
    // Source, reading, locator, date
    if (noSource) {
      if (row.source !== null) errors.push(`${where}: ${row.role} rows have source null`);
      if (row.reading !== null) errors.push(`${where}: ${row.role} rows have reading null`);
    } else {
      if (!allSources.has(row.source)) errors.push(`${where}: source "${row.source}" does not exist`);
      if (!READING_LEVELS.includes(row.reading)) errors.push(`${where}: reading "${row.reading}" is not one of ${READING_LEVELS.join(", ")}`);
      if (typeof row.locator !== "string" || !row.locator.trim()) errors.push(`${where}: locator (page, table or section) is required`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.accessed ?? "")) errors.push(`${where}: accessed must be YYYY-MM-DD`);
    else if (row.accessed > "2026-12-09") errors.push(`${where}: accessed ${row.accessed} is in the future`);
    if (typeof row.rechecked !== "boolean") errors.push(`${where}: rechecked must be a boolean`);
    if (typeof row.conditions !== "string" || !row.conditions.trim()) errors.push(`${where}: conditions (the quantity definition's test conditions) are required`);
    if (typeof row.note !== "string") errors.push(`${where}: note must be a string`);
    // Values
    if (unavailable) {
      if (row.value !== null) errors.push(`${where}: unavailable rows have value null`);
      if (typeof row.searched !== "string" || !row.searched.trim()) errors.push(`${where}: unavailable rows list what was searched`);
      if (!row.note.trim()) errors.push(`${where}: unavailable rows need a note`);
      if (row.prior !== "none") errors.push(`${where}: unavailable rows have prior none`);
    } else if (row.role === "derived_range") {
      if (row.value !== null) errors.push(`${where}: derived_range rows have value null (a range, no centre)`);
      if (!num(row.lo) || !num(row.hi) || row.lo > row.hi) errors.push(`${where}: derived_range needs lo <= hi`);
    } else {
      const rangeOnly = row.value === null && num(row.lo) && num(row.hi);
      if (!num(row.value) && !(rangeOnly && ["measured", "reference_statement"].includes(row.role))) errors.push(`${where}: value must be a finite number`);
      if (row.lo !== undefined && row.hi !== undefined && !(num(row.lo) && num(row.hi) && row.lo <= row.hi)) errors.push(`${where}: lo and hi must satisfy lo <= hi`);
      if (num(row.value) && row.lo !== undefined && num(row.lo) && (row.value < row.lo - 1e-9 || row.value > row.hi + 1e-9)) errors.push(`${where}: value is outside [lo, hi]`);
    }
    const spec = FIELDS[row.quantity];
    for (const key of ["value", "lo", "hi"]) {
      if (spec && num(row[key]) && (row[key] < spec.min || row[key] > spec.max)) errors.push(`${where}: ${key} ${row[key]} is outside the plausible range ${spec.min} to ${spec.max} ${spec.unit}`);
    }
    // Spread: only a multi-vehicle observation may be read as a fleet width.
    if (!isObj(row.spread) || !SPREAD_KINDS.includes(row.spread.kind)) errors.push(`${where}: spread.kind must be one of ${SPREAD_KINDS.join(", ")}`);
    else if (row.spread.kind === "multi-vehicle-observed" && !(num(row.spread.n) && row.spread.n >= 2 && num(row.spread.sd))) errors.push(`${where}: a multi-vehicle spread needs n >= 2 and an sd`);
    else if (row.spread.kind !== "multi-vehicle-observed" && row.spread.fleet === true) errors.push(`${where}: only a multi-vehicle-observed spread may be marked as a fleet width`);
    // Prior role
    if (row.prior === "centre_and_range") {
      if (!(num(row.value) && num(row.lo) && num(row.hi))) errors.push(`${where}: prior centre_and_range needs value, lo and hi`);
      if (!["measured", "derived"].includes(row.role)) errors.push(`${where}: only measured or derived rows may set a prior centre`);
      if (row.reading === "secondary") errors.push(`${where}: a secondary reading cannot set a prior centre`);
    }
    if (row.prior === "range_only" && !(num(row.lo) && num(row.hi))) errors.push(`${where}: prior range_only needs lo and hi`);
    if (row.role === "regulatory_floor" && !["reference_only", "none"].includes(row.prior)) errors.push(`${where}: a regulatory floor is not a prior`);
    // Calc: the raw numbers of the source reproduce the stored value.
    if (row.calc) {
      try {
        const got = evalCalc(row.calc, rowById);
        for (const key of ["value", "lo", "hi"]) {
          if (got[key] === undefined) continue;
          if (!num(row[key])) errors.push(`${where}: calc gives ${key} ${got[key].toFixed(3)} but the row has none`);
          else if (Math.abs(got[key] - row[key]) > got.tol) errors.push(`${where}: ${key} ${row[key]} differs from the recomputed ${got[key].toFixed(4)} (tol ${got.tol})`);
        }
      } catch (e) { errors.push(`${where}: calc failed: ${e.message}`); }
    }
  }

  // N-001 cells: 6 classes x 3 values, each tied to a row of the right quantity and an outcome that matches the row.
  const seen = new Set();
  for (const cell of cells) {
    const where = `cell ${cell.class}.${cell.q}`;
    if (!N001_CLASSES.includes(cell.class) || !Object.hasOwn(N001_QUANTITY, cell.q)) { errors.push(`${where}: unknown class or quantity`); continue; }
    if (seen.has(`${cell.class}.${cell.q}`)) errors.push(`${where}: duplicate cell`);
    seen.add(`${cell.class}.${cell.q}`);
    const row = rowById.get(cell.row);
    if (!row) { errors.push(`${where}: row "${cell.row}" does not exist`); continue; }
    if (!num(cell.current)) errors.push(`${where}: current must be a number`);
    if (row.quantity !== N001_QUANTITY[cell.q]) errors.push(`${where}: row ${row.id} is ${row.quantity}, the cell needs ${N001_QUANTITY[cell.q]}`);
    if (row.role !== "unavailable" && row.scope.kind === "class" && row.scope.id !== cell.class && !(cell.class === "car" && row.scope.id === "car")) errors.push(`${where}: row ${row.id} is about ${row.scope.id}`);
    if (cell.outcome === "sourced" && row.prior !== "centre_and_range") errors.push(`${where}: sourced needs a centre_and_range row`);
    if (cell.outcome === "partial" && !["range_only", "reference_only"].includes(row.prior)) errors.push(`${where}: partial needs a range_only or reference_only row`);
    if (cell.outcome === "no-source" && row.role !== "unavailable") errors.push(`${where}: no-source needs an unavailable row`);
    if (!["sourced", "partial", "no-source"].includes(cell.outcome)) errors.push(`${where}: unknown outcome`);
    if (cell.fleetSpread === "available" && !(row.spread?.kind === "multi-vehicle-observed" && row.spread.n >= 30)) errors.push(`${where}: fleetSpread available needs a multi-vehicle row with n >= 30`);
    if (cell.fleetSpread === "unavailable" && row.spread?.kind === "multi-vehicle-observed" && row.spread.n >= 30) errors.push(`${where}: the row has a multi-vehicle spread; mark the cell available`);
    if (cell.floor) {
      const floor = rowById.get(cell.floor);
      if (!floor) errors.push(`${where}: floor row "${cell.floor}" does not exist`);
      else if (floor.role !== "regulatory_floor" || floor.quantity !== row.quantity) errors.push(`${where}: floor row ${cell.floor} must be a regulatory_floor of ${row.quantity}`);
    }
  }
  for (const cls of N001_CLASSES) for (const q of Object.keys(N001_QUANTITY)) if (!seen.has(`${cls}.${q}`)) errors.push(`cell ${cls}.${q} is missing`);
  return { errors };
}

export const PARAMETER_SET_V2 = Object.freeze({
  id: LIBRARY_V2_ID,
  enabledByDefault: LIBRARY_V2_ENABLED_BY_DEFAULT,
  note: "有出處的車種先驗值；缺席時引擎值不變；每個值附出處、位置、閱讀等級、日期與量的定義",
  sources: SOURCES_V2,
  rows: ROWS_V2,
  cells: N001_CELLS,
});

// The library data with the v2 sources appended (still a valid library). Does not touch classes, variants or values.
export function withV2(base) {
  return { ...base, sources: [...base.sources, ...SOURCES_V2] };
}

// The prior of one N-001 cell: the centre is the sourced value, or `current` marked unsourced when the outcome is partial or no-source.
export function priorFor(cls, q) {
  const cell = N001_CELLS.find(c => c.class === cls && c.q === q);
  if (!cell) return null;
  const row = ROWS_V2.find(r => r.id === cell.row);
  const sourced = cell.outcome === "sourced";
  return {
    class: cls, q, outcome: cell.outcome, current: cell.current,
    centre: sourced ? row.value : cell.current,
    centreSource: sourced ? row.source : null,
    centreLabel: sourced ? "sourced" : "no source, to be overridden by the fit",
    lo: row.prior === "none" || row.prior === "reference_only" ? null : row.lo ?? null,
    hi: row.prior === "none" || row.prior === "reference_only" ? null : row.hi ?? null,
    basis: row.basis, quantity: row.quantity, rowId: row.id, floorRowId: cell.floor, fleetSpread: cell.fleetSpread,
  };
}

// Coverage: (1) the library's vehicle physical fields (variant x vehicle-domain field), before and after the v2 variant rows;
// (2) the N-001 cells by outcome; (3) row counts. `base` is the library DATA.
export function coverageV2(base) {
  const classDomain = new Map(base.classes.map(c => [c.id, c.domain]));
  const vehicleFields = Object.keys(FIELDS).filter(k => FIELDS[k].domains.includes("vehicle"));
  const vehicleVariants = base.variants.filter(v => classDomain.get(v.class) === "vehicle");
  let covered = 0;
  const gained = [];
  for (const variant of vehicleVariants) {
    for (const field of vehicleFields) {
      const entry = variant.physical?.[field];
      if (entry && entry.status !== "unavailable") { covered++; continue; }
      if (ROWS_V2.some(r => r.scope.kind === "variant" && r.scope.id === variant.id && r.quantity === field && num(r.value))) gained.push(`${variant.id}.${field}`);
    }
  }
  const total = vehicleVariants.length * vehicleFields.length;
  const cellCounts = { sourced: 0, partial: 0, "no-source": 0 };
  for (const cell of N001_CELLS) cellCounts[cell.outcome]++;
  const valueRows = ROWS_V2.filter(r => r.role !== "unavailable" && r.role !== "engine_current_unsourced");
  return {
    physical: { variants: vehicleVariants.length, fields: vehicleFields.length, total, coveredBefore: covered, coveredAfter: covered + gained.length, gained },
    n001: cellCounts,
    rows: {
      total: ROWS_V2.length, valueRows: valueRows.length, unavailable: ROWS_V2.filter(r => r.role === "unavailable").length,
      recheckedInT8: valueRows.filter(r => r.rechecked).length,
    },
  };
}
