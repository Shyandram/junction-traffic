// Physics presets with sourced values (sub-project 2, batch 1). Each physics type starts from its legacy snapshot row
// (library/data/legacy.js `physics_vehicle`) and takes every finite library value of the variant it stands for. A
// missing (NaN) library value keeps the engine's own legacy number, never another variant's (R13).
import { LIBRARY } from "../library/index.js";
import { legacyTable } from "../library/engine-tables.js";

const VARIANT = { car: "car.sedan", van: "car.van", bus: "bus.city", truck: "heavy_vehicle.rigid_truck", motorcycle: "motorcycle.scooter", bicycle: "bicycle.standard" };
const FIELDS = {
  length_m: "length", width_m: "width", height_m: "height", wheelbase_m: "wheelbase", track_m: "track", curb_mass_kg: "mass",
  cg_height_m: "cgHeight", cornering_front_npr: "corneringFront", cornering_rear_npr: "corneringRear", max_steer_rad: "maxSteer",
  steer_rate_radps: "steerRate", power_w: "power", brake_front_share: "brakeFront", cda_m2: "cda", rolling_resistance: "rolling",
  roll_stiffness_nmprad: "rollStiffness", roll_damping_nmsprad: "rollDamping", pitch_stiffness_nmprad: "pitchStiffness",
  pitch_damping_nmsprad: "pitchDamping",
};
// Two-wheelers: the engine's mass and height include the rider, so only the frame size comes from the library.
const TWO_WHEELER_FIELDS = ["length_m", "width_m", "wheelbase_m"];
// Not mapped: inertia_yaw_kgm2 (vehicleSpec derives it after the caller's size overrides; a preset inertia would survive
// them). driveFront and lean are flags and stay from legacy.

export function buildPhysicsPresets() {
  const presets = legacyTable("physics_vehicle");
  for (const [type, preset] of Object.entries(presets)) {
    const id = LIBRARY.resolve(VARIANT[type]);
    if (id < 0) continue;
    const take = field => {
      const value = LIBRARY.value(id, field);
      if (Number.isFinite(value)) preset[FIELDS[field]] = value;
    };
    if (preset.lean) { TWO_WHEELER_FIELDS.forEach(take); continue; }
    Object.keys(FIELDS).forEach(take);
    const cg = LIBRARY.value(id, "cg_from_front_axle_m");
    if (Number.isFinite(cg)) preset.front = 1 - cg / preset.wheelbase;
  }
  return presets;
}

// Crush coefficients (batch 2): each zone's legacy [A (N/m), B (N/m²), max (m)] takes the mapped variant's finite
// crush_<zone>_a_npm, crush_<zone>_b_npm2 and crush_<zone>_max_m. Bicycles share the motorcycle object, as the engine
// always did; physics/library-presets.test.mjs fails if bicycle.standard ever gets its own crush values.
const CRUSH = ["a_npm", "b_npm2", "max_m"];

export function buildStiffness() {
  const table = legacyTable("physics_damage");
  for (const [type, zones] of Object.entries(table)) {
    if (type === "bicycle") continue;
    const id = LIBRARY.resolve(VARIANT[type]);
    if (id < 0) continue;
    for (const [zone, entry] of Object.entries(zones)) {
      zones[zone] = entry.map((item, index) => {
        const value = LIBRARY.value(id, `crush_${zone}_${CRUSH[index]}`);
        return Number.isFinite(value) ? value : item;
      });
    }
  }
  table.bicycle = table.motorcycle;
  return table;
}
