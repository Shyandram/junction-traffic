// closed_loop.vehicle_variants of a package, written from the vehicle library (design 2026-12-26-extension-protocols section 3). Only
// the core reads the block; no imported place writes it. A model gets in only with its length, width and height all from a source.
import { DATA } from "../library/index.js";

const SOURCED = new Set(["measured", "derived", "calibrated"]);
// Whether a model counts as long (the clearance check at merges) goes by its class, as in the core's profile.h, never by its length.
const LONG_CLASS = { car: false, motorcycle: false, bicycle: false, bus: true, heavy_vehicle: true };

export function vehicleVariantsBlock(ids, data = DATA) {
  const byId = new Map(data.variants.map(row => [row.id, row]));
  return { version: "v1", variants: Object.fromEntries(ids.map(id => {
    const model = byId.get(id);
    if (!model) throw new Error(`vehicle_variants: ${id} is not in the library`);
    if (!Object.hasOwn(LONG_CLASS, model.class)) throw new Error(`vehicle_variants: ${id}: class ${model.class} has no variants in v1`);
    const size = key => {
      const row = model.physical[key];
      if (!row || !SOURCED.has(row.status) || !(row.value > 0)) throw new Error(`vehicle_variants: ${id}: ${key} has no source`);
      return row.value;
    };
    return [id, { class: model.class, length_m: size("length_m"), width_m: size("width_m"), height_m: size("height_m"),
      long_vehicle: LONG_CLASS[model.class], axles: null }]; // axles: the class's, scaled by length
  })) };
}

// The largest length and width of the block's models of a class, for the importer's checks of what a stopped vehicle blocks
// (site-stop-clearance, site-priority-controls, site-buses): undefined without the block or without a model of the class.
export function largestOfClass(block, cls) {
  const rows = Object.values(block?.variants ?? {}).filter(row => row.class === cls);
  return rows.length ? { length: Math.max(...rows.map(row => row.length_m)), width: Math.max(...rows.map(row => row.width_m)) } : undefined;
}
