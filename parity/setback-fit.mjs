// G15 Task 13: the stop-line setback sample of E2 S2 and S3 (spec §5.2, plan R15). S2 is the per-class empirical
// quantile function of field first-vehicle stop distances; n is too small for a parametric family. The fit may read
// calibration clips only (pre-flight F21: assertUsable(ledger, id, "fit")), so today it is A03 only.
import { validateAmitRun } from "./amit-run.mjs";
import { resolveRefs } from "./experiment.mjs";
import { assertUsable, loadLedger } from "./ledger.mjs";
import { loadLockedProtocol } from "./protocol.mjs";

export const SETBACK_FIT_SCHEMA = "g15-setback-fit-v1";
const TYPES = ["car", "motorcycle"];
const byType = make => Object.fromEntries(TYPES.map(type => [type, make(type)]));
const ascending = values => values.toSorted((a, b) => a - b);

/**
 * The per-site, per-class stop-position offsets of protocol.experiments.E2 group S3 (`site_offset_m`, resolved: A03 cars
 * take field-probes.json a03_marking.image_check.A03.box_depth_m). The S3 residual is the stop distance minus this.
 */
export function setbackSiteOffsets(protocol) {
  const s3 = protocol.experiments?.E2?.groups?.find(group => group.engine === "junction" && group.name === "S3");
  if (!s3?.site_offset_m) throw new Error("G15 setback fit: protocol.experiments.E2 has no S3 site_offset_m");
  return resolveRefs(s3.site_offset_m);
}

/**
 * fitSetbackSamples(fieldRuns, { ledger?, siteOffsetM? }) -> { by_type_m, n_by_type, n_censored_by_type, pooled_types,
 * site_offset_m, residual_by_type_m, n_residual_negative_by_type, cycles, basis }.
 * - Every run is gated before any is read: its clip must be usable for "fit" (calibration), its data_role the ledger's.
 * - Paired cycles only (the motion audit's status "paired"), with a finite stop_distance_m. The class is the cycle's
 *   first stop-line crossing: the motion audit's first vehicle (research/amit-signal-motion.mjs result(): the first green
 *   stop passage; a tie is never paired).
 * - A stop distance of exactly 0 is the audit's clamp (amit-signal-motion.mjs:109, max(0, ·)): the front was at or past
 *   the line. It is left-censored, counted in n_censored_by_type, and holds the support floor 0 of the sample.
 * - A class with no paired cycle takes the pooled sample of every class (R15), listed in pooled_types and basis.
 * - S3: residual = stop distance − site_offset_m[site][class], kept signed in residual_by_type_m. A negative residual is a
 *   vehicle that stopped past the offset line (a car inside the waiting box) and is counted in n_residual_negative_by_type.
 *   The core clamps only the total setback max(0, offset + residual) (Task 13 ruling, research/corridor-stop-setback.mjs).
 */
export function fitSetbackSamples(fieldRuns, { ledger = loadLedger(), siteOffsetM } = {}) {
  if (!Array.isArray(fieldRuns) || !fieldRuns.length) throw new Error("G15 setback fit: needs field runs");
  for (const run of fieldRuns) assertUsable(ledger, `amit-${run?.clip}`, "fit");
  for (const run of fieldRuns) {
    const errors = validateAmitRun(run);
    if (errors.length) throw new Error(`G15 setback fit: ${run.clip}: ${errors.join("; ")}`);
    if (run.engine !== "field") throw new Error(`G15 setback fit: field runs only, got a ${run.engine} run of ${run.clip}`);
    const role = ledger.datasets.find(d => d.id === `amit-${run.clip}`).role;
    if (run.data_role !== role) throw new Error(`G15 setback fit: ${run.clip} data_role ${run.data_role} differs from the ledger role ${role}`);
  }
  if (new Set(fieldRuns.map(run => run.clip)).size !== fieldRuns.length) throw new Error("G15 setback fit: a clip is listed twice");
  const offsets = siteOffsetM ?? setbackSiteOffsets(loadLockedProtocol());
  const cycles = [];
  for (const run of fieldRuns) {
    for (const cycle of run.cycles) {
      const { status, stop_distance_m: distance } = cycle.motion;
      if (status !== "paired" || distance === null) continue;
      const [first, second] = cycle.crossings;
      if (!first) throw new Error(`G15 setback fit: ${run.clip} cycle ${cycle.green_start_ns} is paired but has no stop-line crossing`);
      if (second && second.t_s === first.t_s) throw new Error(`G15 setback fit: ${run.clip} cycle ${cycle.green_start_ns} is paired with a tied first crossing`);
      if (!TYPES.includes(first.type)) throw new Error(`G15 setback fit: ${run.clip} cycle ${cycle.green_start_ns} first vehicle is a ${first.type}`);
      cycles.push({ clip: run.clip, site: run.site, green_start_ns: cycle.green_start_ns, type: first.type, stop_distance_m: distance, censored: distance === 0 });
    }
  }
  if (!cycles.length) throw new Error("G15 setback fit: no paired cycle with a stop distance");
  const sites = [...new Set(cycles.map(row => row.site))].sort();
  for (const site of sites) {
    if (!TYPES.every(type => Number.isFinite(offsets?.[site]?.[type]))) throw new Error(`G15 setback fit: no site offset for ${site} (protocol.experiments.E2 S3 site_offset_m)`);
  }
  const own = type => cycles.filter(row => row.type === type);
  const pooledTypes = TYPES.filter(type => !own(type).length);
  const sample = type => (pooledTypes.includes(type) ? cycles : own(type));
  const residuals = type => sample(type).map(row => row.stop_distance_m - offsets[row.site][type]);
  const basis = [
    "plan R15 / spec §5.2: per-class empirical quantile sample of field first-vehicle stop distances (front to the CSV stop line at pre-green, stopped vehicles), paired motion-audit cycles only; class from the cycle's first stop-line crossing",
    "a stop distance of 0 is the audit's clamp max(0, ·) (research/amit-signal-motion.mjs:109): left-censored at the stop line, counted in n_censored_by_type and kept at the support floor 0",
    ...TYPES.filter(type => pooledTypes.includes(type)).map(type => `${type}: no paired cycle; uses the pooled sample (R15)`),
    "S3 residual = stop distance − site_offset_m[site][class] (protocol.experiments.E2 S3), kept signed in residual_by_type_m (a negative residual stopped past the offset line) and counted in n_residual_negative_by_type; the core clamps only the total offset + residual at 0 (Task 13 ruling)",
    `fit clips: ${fieldRuns.map(run => run.clip).join(", ")} (ledger purpose fit)`,
  ].join("; ");
  return {
    by_type_m: byType(type => ascending(sample(type).map(row => row.stop_distance_m))),
    n_by_type: byType(type => own(type).length),
    n_censored_by_type: byType(type => own(type).filter(row => row.censored).length),
    pooled_types: pooledTypes,
    site_offset_m: Object.fromEntries(sites.map(site => [site, byType(type => offsets[site][type])])),
    residual_by_type_m: byType(type => ascending(residuals(type))),
    n_residual_negative_by_type: byType(type => residuals(type).filter(value => value < 0).length),
    cycles: cycles.map(({ site, ...row }) => row),
    basis,
  };
}
