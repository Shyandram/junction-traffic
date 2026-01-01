// Quantity registry and the names of the layered inputs (spec section 3.2, 3.6; D3b, D4b, D5b, D8c, D9b).
// The family assignments below are provisional [選擇] mappings of D16a, not signed-off decisions, and are revisited in S4.
// Corridor acceleration might instead belong to the physical layer under D12. None has a numeric effect at sigma = 0.
import { FAMILIES } from "./families.js";
import { FIELDS } from "../schema.js";

const q = (engine, quantity, kind, family, unit, boundsField, inventory) =>
  Object.freeze({ engine, quantity, kind, family, unit, boundsField, inventory: Object.freeze(inventory) });

// kind: "trait" (a per-vehicle disposition), "physical" (a capability) or "decision" (a threshold).
export const QUANTITIES = Object.freeze([
  q("corridor", "acceleration", "trait", "lognormal", "m/s²", null, ["C-05"]),
  q("corridor", "max_decel_mps2", "physical", "truncnormal", "m/s²", "max_decel_mps2", ["C-01", "C-02"]),
  q("corridor", "comfort_decel_mps2", "trait", "lognormal", "m/s²", null, ["C-02", "C-23", "C-38", "隱含第 3 條", "隱含第 14 條"]),
  q("corridor", "gap", "trait", "lognormal", "m", null, ["C-04"]),
  q("sandbox", "max_decel_mps2", "physical", "truncnormal", "m/s²", "max_decel_mps2", ["S-02", "S-03"]),
  q("sandbox", "comfort_decel_mps2", "trait", "lognormal", "m/s²", null, ["S-01"]),
]);

export function quantityOf(engine, quantity) {
  const found = QUANTITIES.find(entry => entry.engine === engine && entry.quantity === quantity);
  if (found === undefined) throw new Error(`unknown quantity ${engine}.${quantity}`);
  return found;
}

// [lo, hi]: the library field range when boundsField is set, else the family's natural bounds.
export function boundsOf(entry) {
  if (entry.boundsField !== null && entry.boundsField !== undefined) {
    if (!Object.hasOwn(FIELDS, entry.boundsField)) throw new Error(`unknown bounds field "${entry.boundsField}" for ${entry.engine}.${entry.quantity}`);
    return [FIELDS[entry.boundsField].min, FIELDS[entry.boundsField].max];
  }
  if (entry.family === "truncnormal") throw new Error(`truncnormal needs a boundsField for ${entry.engine}.${entry.quantity}`);
  if (!Object.hasOwn(FAMILIES, entry.family)) throw new Error(`unknown family "${entry.family}" for ${entry.engine}.${entry.quantity}`);
  return [...FAMILIES[entry.family].naturalBounds];
}

// Latent dimensions: z1 求快, z2 心力負擔, z3 往前鑽, z4 側向餘裕.
export const DIMENSIONS = Object.freeze(["z1", "z2", "z3", "z4"]);

export function dimensionsOf(classId) {
  if (classId === "motorcycle" || classId === "bicycle") return [...DIMENSIONS];
  if (classId === "car" || classId === "bus" || classId === "heavy_vehicle" || classId === "articulated_vehicle") return DIMENSIONS.slice(0, 2);
  throw new Error(`no latent dimensions for class "${classId}"`);
}

// Section 3.6 situations.
export const SITUATIONS = Object.freeze(["congestion", "rain", "low_visibility", "night", "site_tunnel", "site_work_zone", "site_school",
  "pedestrian_present", "enforcement", "neighbour_vehicle", "flashing_green"]);

// Dynamic features. All five are structural inputs only in 1a: cut_in and memory are off by D9b (V3); the other three wait for phase 3's form.
export const DYNAMIC_FEATURES = Object.freeze(["waiting_time_s", "rejected_gaps", "others_violations", "cut_in", "memory"]);
