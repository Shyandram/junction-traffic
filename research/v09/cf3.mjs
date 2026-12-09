// v0.9 Task 16a: CF3 negative control (K-518), class-label swap of one fitted distribution at a time. Registered before any run:
// docs/superpowers/research/2026-12-09-v09-rules-register.md, "T16a 登記" rows T16a-5a to T16a-5d.
//
// `swapOverride` is `candidateOverride` of closed-loop-fit.mjs with one family's two class values exchanged (the whole distribution: median and
// sigma; a start table with its truncation bound). With `swap` null the output equals candidateOverride exactly (test).
import { compileV09, exportBehaviourSet } from "./behaviour-quantities.mjs";
import { startTable } from "./closed-loop-fit.mjs";
import { signalStopBlock, startResponseBlock } from "./param-set-v1.mjs";

/** The swappable families, the primary measure each targets, and the T13 cell sizes that decide testability (T16a-5b, T16a-5d). */
export const SWAPS = Object.freeze([
  { id: "gap", target: "headway_w1_s", cells: { car: { n: 10, supported: false, note: "T13: 10 stop events, F2 (no entry)" }, motorcycle: { n: 70, supported: true, note: "T13: 70 events, two-parameter F1" } } },
  { id: "headway", target: "headway_w1_s", cells: { car: { n: 3, supported: false, note: "T13: 3 open-loop pairs, F2" }, motorcycle: { n: 27, supported: false, note: "T13: 27 open-loop pairs, F2" } } },
  { id: "acceleration", target: "exit_flow_wape_motorcycle", cells: { car: { n: 0, supported: false, note: "v1 entry 2.53 m/s2 is an assumption" }, motorcycle: { n: 0, supported: false, note: "no direct estimate (closed loop only)" } } },
  { id: "start_follower", target: "headway_w1_s", cells: { car: { n: 13, supported: true, note: "T13: 13 car followers, F1-lite" }, motorcycle: { n: 21, supported: true, note: "T13: 21 motorcycle followers, F1-lite" } } },
  { id: "comfort_decel", target: "travel_time_mae_s", cells: { car: { n: 13, supported: true, note: "T13: 13, F1-lite" }, motorcycle: { n: 11, supported: true, note: "T13: 11, F1-lite" } } },
]);
/** The head start table is one table for both classes: not swappable (T16a-5a). */
export const NOT_SWAPPABLE = Object.freeze([{ id: "start_head", reason: "one table for both classes (no class difference)" }]);

/** Pure. A swap is testable iff both exchanged cells are T13 F1 / F1-lite cells (T16a-5d). */
export const isTestable = swap => swap.cells.car.supported && swap.cells.motorcycle.supported;

const swapIds = SWAPS.map(s => s.id);

const upsert = (entries, entry) => {
  const at = entries.findIndex(e => e.quantity === entry.quantity && e.key === entry.key);
  if (at < 0) entries.push(entry); else entries[at] = { ...entries[at], ...entry };
};
const entryOf = (entries, quantity, key) => entries.find(e => e.quantity === quantity && e.key === key);

/** The closed_loop override of candidate x (closed-loop-fit.mjs PARAMS order) with the named family swapped between car and motorcycle (null = none). */
export function swapOverride(base, x, { clip, seed, r0, swap = null }) {
  if (swap !== null && !swapIds.includes(swap)) throw new Error(`unknown swap ${swap}`);
  const entries = structuredClone(base.entries);
  const tag = "fit:T15-closed-loop";
  const swapTag = "fit:T16a-cf3-swap";
  const motoGapSigma = entryOf(entries, "gap", "motorcycle").sigma;
  const fam = {
    gap: { motorcycle: { median: x[0], sigma: motoGapSigma }, car: { median: x[1], sigma: 0 } },
    headway: { motorcycle: { median: x[2], sigma: 0 }, car: { median: x[3], sigma: 0 } },
    acceleration: { motorcycle: { median: x[4], sigma: 0 }, car: { median: entryOf(entries, "acceleration", "car").median, sigma: entryOf(entries, "acceleration", "car").sigma } },
    comfort_decel: { motorcycle: { median: entryOf(entries, "comfort_decel_mps2", "motorcycle").median, sigma: entryOf(entries, "comfort_decel_mps2", "motorcycle").sigma },
      car: { median: entryOf(entries, "comfort_decel_mps2", "car").median, sigma: entryOf(entries, "comfort_decel_mps2", "car").sigma } },
  };
  if (swap && swap !== "start_follower") [fam[swap].car, fam[swap].motorcycle] = [fam[swap].motorcycle, fam[swap].car];
  const w = (family, quantity, key, inventory, defaultTag) => {
    const v = fam[family][key];
    upsert(entries, { engine: "corridor", quantity, level: "class", key, median: v.median, sigma: v.sigma, inventory, tag: swap === family ? swapTag : defaultTag });
  };
  // the entries candidateOverride writes (same order, same fields)
  w("gap", "gap", "motorcycle", ["C-04", "N-001"], tag);
  w("gap", "gap", "car", ["C-04", "N-001"], tag);
  w("headway", "headway_s", "motorcycle", ["N-002", "N-003"], tag);
  w("headway", "headway_s", "car", ["N-002", "N-003"], tag);
  w("acceleration", "acceleration", "motorcycle", ["C-05", "N-001"], tag);
  if (swap === "acceleration") upsert(entries, { quantity: "acceleration", key: "car", median: fam.acceleration.car.median, sigma: fam.acceleration.car.sigma, tag: swapTag });
  if (swap === "comfort_decel") for (const key of ["car", "motorcycle"]) upsert(entries, { quantity: "comfort_decel_mps2", key, median: fam.comfort_decel[key].median, sigma: fam.comfort_decel[key].sigma, tag: swapTag });
  const set = exportBehaviourSet(compileV09({ modelVersion: base.modelVersion, entries }), { seed });
  const stop = signalStopBlock(base);
  const start = startResponseBlock(base, clip, seed);
  stop.setback_m = x[5];
  const { head, car, moto } = base.diagnostic;
  const table = (median, role) => ({ quantiles_s: startTable(median, role.sigma, role.bound_s) });
  const headTable = table(x[6], head);
  let carTable = table(x[7], car);
  let motoTable = table(x[8], moto);
  if (swap === "start_follower") [carTable, motoTable] = [motoTable, carTable];
  start.cells = { "car:1": headTable, "motorcycle:1": headTable, "car:2-4": carTable, "car:5+": carTable, "motorcycle:2-4": motoTable, "motorcycle:5+": motoTable };
  return { ...r0, behaviour_set: set, behaviour: { signal_stop: stop, start_response: start } };
}

const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const sd = a => { const m = mean(a); return a.length > 1 ? Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1)) : 0; };

/**
 * Pure. The CF3 label of one swap (T16a-5c). `deltas` = per-seed Delta of the target measure (swapped - fit, mean over the clips); `delta` = the locked
 * delta of that measure. Not testable swaps carry the label whatever the numbers say.
 */
export function cf3Label(deltas, delta, testable) {
  const m = mean(deltas);
  const stats = { mean: m, sd: sd(deltas), min: Math.min(...deltas), max: Math.max(...deltas), seeds_above_delta: deltas.filter(d => d > delta).length, seeds: deltas.length, delta };
  if (!testable) return { label: "not_testable", ...stats };
  if (m > delta) return { label: "discriminating", ...stats };
  return { label: "non_discriminating", ...stats, swapped_is_better: m < 0 };
}
