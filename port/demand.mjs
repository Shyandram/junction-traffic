// Seeded vehicle demand for the port suite: Poisson arrivals per entrance, in the `arrivals` format of
// docs/synchronous-boundary.md, keyed by the tick on which the core should receive them.
import { COMPOSITION } from "../library/data/composition.js";
import { LIBRARY } from "../library/index.js";
import { corridorVehicleProfile, CORRIDOR_VEHICLE_TYPES } from "../research/corridor-world.mjs";
import { createRng, deriveSeed } from "./seeds.mjs";

// Footprints are read the way research/corridor-world.mjs buildCorridorProfiles reads them: the library variant's finite
// length_m, width_m and height_m; two-wheelers take no height (the scooter's height excludes the rider).
const FOOTPRINT_FIELDS = { length_m: "length_m", width_m: "width_m", height_m: "height_m" };
const TWO_WHEELERS = new Set(["motorcycle", "bicycle"]);

// Weighted draw over entries in their given order; shares need not sum to exactly 1 (COMPOSITION rounds to 4 decimals), so
// the draw is scaled by the actual total.
export function drawWeighted(entries, u) {
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let edge = u * total;
  for (const [key, weight] of entries) {
    edge -= weight;
    if (edge < 0) return key;
  }
  return entries[entries.length - 1][0];
}

export function footprint(type, variant) {
  const out = {};
  if (variant === null) return out;
  const id = LIBRARY.resolve(variant);
  if (id < 0) return out;
  for (const [field, key] of Object.entries(FOOTPRINT_FIELDS)) {
    if (field === "height_m" && TWO_WHEELERS.has(type)) continue;
    const value = LIBRARY.value(id, field);
    if (Number.isFinite(value)) out[key] = value;
  }
  return out;
}

export function checkEntrance(entrance, seen) {
  const where = `entrance ${entrance?.id}`;
  if (typeof entrance?.id !== "string" || !entrance.id) throw new Error("entrance needs a string id");
  if (seen.has(entrance.id)) throw new Error(`duplicate entrance id ${entrance.id}`);
  seen.add(entrance.id);
  if (typeof entrance.start_lane_id !== "string") throw new Error(`${where}: start_lane_id must be a string`);
  if (!Array.isArray(entrance.end_lane_ids) || entrance.end_lane_ids.length === 0) throw new Error(`${where}: end_lane_ids must be a non-empty array`);
  if (!(Number.isFinite(entrance.rate_veh_per_h) && entrance.rate_veh_per_h > 0)) throw new Error(`${where}: rate_veh_per_h must be positive`);
  // No default: the scenario supplies it from its source (docs/synchronous-boundary.md: desired_mps is positive).
  if (!(Number.isFinite(entrance.desired_mps) && entrance.desired_mps > 0)) throw new Error(`${where}: desired_mps must be positive`);
  const shares = Object.entries(entrance.class_shares ?? {});
  if (shares.length === 0) throw new Error(`${where}: class_shares is empty`);
  for (const [type, share] of shares) {
    if (!CORRIDOR_VEHICLE_TYPES.includes(type)) throw new Error(`${where}: unknown vehicle class ${type}`);
    if (!(Number.isFinite(share) && share >= 0)) throw new Error(`${where}: class share for ${type} must be >= 0`);
  }
  if (!shares.some(([, share]) => share > 0)) throw new Error(`${where}: class shares are all zero`);
}

// Per class, the variant entries left after `exclude_variants` (ruling P8: emergency variants are kept out of ordinary demand
// and appear only where a template scripts them). The draw renormalises over what is left; drawWeighted scales by the total.
export function variantEntries(entrance, composition) {
  const excluded = entrance.exclude_variants ?? [];
  const where = `entrance ${entrance.id}`;
  if (!Array.isArray(excluded) || !excluded.every(key => typeof key === "string")) {
    throw new Error(`${where}: exclude_variants must be an array of variant ids`);
  }
  const known = new Set(Object.values(composition).flatMap(shares => Object.keys(shares)));
  for (const key of excluded) if (!known.has(key)) throw new Error(`${where}: exclude_variants names unknown variant ${key}`);
  const skip = new Set(excluded);
  const out = new Map();
  for (const [type, share] of Object.entries(entrance.class_shares)) {
    const shares = composition[type];
    if (!shares) continue;
    const entries = Object.entries(shares).filter(([key]) => !skip.has(key)).map(([key, entry]) => [key, entry.value]);
    if (share > 0 && !entries.some(([, weight]) => weight > 0)) throw new Error(`${where}: exclude_variants removes every ${type} variant`);
    out.set(type, entries);
  }
  return out;
}

// createDemand({ entrances, seed, stepNs, durationTicks }) -> Map<tick, Arrival[]>. An entrance may add `exclude_variants`, a
// list of COMPOSITION variant ids never drawn for it.
// `seed` is the master seed. Each entrance owns one RNG stream seeded with deriveSeed(seed, `demand:${entrance.id}`), so
// adding, removing or reordering entrances leaves every other entrance's arrivals unchanged. Per arrival the stream is
// consumed in a fixed order (gap, class, variant, end lane), whatever the shares are.
// Arrival times: exponential gaps at rate_veh_per_h, a Poisson process. An arrival at time t lands on tick ceil(t / step), so
// ticks run 1..durationTicks (tick 0 is the initial state). Several arrivals can share a tick; the core queues what does not fit.
// `composition` is a test seam; production callers leave it at the library's COMPOSITION.
export function createDemand({ entrances, seed, stepNs, durationTicks, composition = COMPOSITION }) {
  if (!(Number.isFinite(stepNs) && stepNs > 0)) throw new Error("stepNs must be positive");
  if (!Number.isSafeInteger(durationTicks) || durationTicks < 0) throw new Error("durationTicks must be a non-negative integer");
  const stepS = stepNs / 1e9;
  const seen = new Set();
  const byTick = new Map();
  for (const entrance of entrances) {
    checkEntrance(entrance, seen);
    const rng = createRng(deriveSeed(seed, `demand:${entrance.id}`));
    const ratePerS = entrance.rate_veh_per_h / 3600;
    const classes = Object.entries(entrance.class_shares);
    const variants = variantEntries(entrance, composition);
    let timeS = 0;
    for (let n = 1; ; n += 1) {
      timeS += -Math.log(1 - rng()) / ratePerS; // 1 - u is in (0, 1], so the log is finite
      const tick = Math.ceil(timeS / stepS);
      if (tick > durationTicks) break;
      const type = drawWeighted(classes, rng());
      const entries = variants.get(type);
      const variant = entries ? drawWeighted(entries, rng()) : null;
      if (!entries) rng(); // keep the stream layout fixed
      const end = entrance.end_lane_ids[Math.min(entrance.end_lane_ids.length - 1, Math.floor(rng() * entrance.end_lane_ids.length))];
      const dims = footprint(type, variant);
      // The core's own default is `request.entryFront ?? length` (research/corridor-world.mjs:2127), so the whole body is on
      // the lane. Without a library length the core uses its profile length, which is the same default.
      const length = dims.length_m ?? corridorVehicleProfile(type).length;
      const arrival = {
        id: `${entrance.id}-${n}`, type, start_lane_id: entrance.start_lane_id, end_lane_id: end,
        entry_front_s_m: length, desired_mps: entrance.desired_mps, ...dims, variant,
      };
      if (!byTick.has(tick)) byTick.set(tick, []);
      byTick.get(tick).push(arrival);
    }
  }
  return new Map([...byTick.entries()].sort((x, y) => x[0] - y[0]));
}
