// Builders for value records taken from the legacy snapshot, so a default variant never retypes an engine number:
// the value is read from LEGACY and the note says where it came from and what the other engines hold.
import { BEHAVIOUR_FIELDS, FIELDS } from "../schema.js";
import { LEGACY } from "./legacy.js";

export const TO_INVESTIGATE = "待出處調查";

export const legacyValue = (engine, type, key) => {
  const values = type === undefined ? undefined : LEGACY[engine]?.types[type]?.values;
  return values && Object.hasOwn(values, key) ? values[key] : undefined;
};

const record = (engine, unit, value, note) => ({ value, unit, source: `legacy-${engine}`, status: "legacy", note });

// A field the library needs but no engine has. `why` adds context after the standard marker.
export const unavailable = (key, why) => ({ value: null, unit: FIELDS[key].unit, status: "unavailable", note: why ? `${TO_INVESTIGATE}；${why}` : TO_INVESTIGATE });

export const unavailableAll = (keys, why) => Object.fromEntries(keys.map(key => [key, unavailable(key, why)]));

// A rigid roadside object: the engines have no per-object table (the sandbox `obstacle` is a generic box with infinite
// mass and is mapped to null), so every field the fixed-object model reads is unavailable until the environment batch.
export const FIXED_OBJECT_FIELDS = ["length_m", "width_m", "height_m"];

// First engine in `candidates` ([engine, engineType, key]) that has the value wins; the note names it and lists any
// other engine that has a different number (or says they agree), so the disagreement stays visible until a source replaces it.
export function pick(fieldKey, candidates, extra) {
  const found = candidates
    .map(([engine, type, key]) => ({ engine, type, key, value: legacyValue(engine, type, key) }))
    .filter(candidate => candidate.value !== undefined);
  if (found.length === 0) return unavailable(fieldKey);
  const [chosen, ...others] = found;
  const label = c => `${c.engine} ${c.type}.${c.key}`;
  const differing = others.filter(other => other.value !== chosen.value);
  let note = `取 ${label(chosen)}`;
  if (differing.length) note += `；其他引擎不同：${differing.map(other => `${label(other)} = ${other.value}`).join("、")}`;
  else if (others.length) note += `；${others.map(label).join("、")} 相同`;
  if (extra) note += `；${extra}`;
  return record(chosen.engine, FIELDS[fieldKey].unit, chosen.value, note);
}

// A value computed from legacy values with the engine's own formula.
export const fromLegacy = (engine, fieldKey, value, note) => record(engine, FIELDS[fieldKey].unit, value, note);

// Class behaviour block: every key the engine's row has, with the unit fixed by BEHAVIOUR_FIELDS.
export function legacyBehaviour(engine, type) {
  const block = {};
  for (const [key, unit] of Object.entries(BEHAVIOUR_FIELDS[engine])) {
    const value = legacyValue(engine, type, key);
    if (value !== undefined) block[key] = record(engine, unit, value, `${engine} ${type}.${key}`);
  }
  return block;
}

const ZONES = ["front", "rear", "left", "right"];
const CRUSH = ["a_npm", "b_npm2", "max_m"];

// Physical block of a four-wheeler, two-wheeler or combination vehicle. Each argument names the engine's own type for
// that table (undefined when the engine has none, which makes the fields unavailable rather than borrowed).
//   dims order: corridor, then sandbox, then physics_vehicle, then render_height (the first that has the key wins).
//   mass order: physics_vehicle, then sandbox.
export function vehicleLegacy({ corridor, sandbox, physics, damage, render, lean = false, frontGeometry = false, articulation = false, fallbackNote }) {
  const dim = key => [["corridor", corridor, key], ["sandbox", sandbox, key], ["physics_vehicle", physics, key], ["render_height", render, key]];
  const chassis = (field, key) => (physics === undefined ? unavailable(field, fallbackNote) : pick(field, [["physics_vehicle", physics, key]]));
  const out = {
    length_m: pick("length_m", dim("length")),
    width_m: pick("width_m", dim("width")),
    height_m: pick("height_m", dim("height")),
    curb_mass_kg: pick("curb_mass_kg", [["physics_vehicle", physics, "mass"], ["sandbox", sandbox, "mass"]],
      lean ? "引擎只有一個 mass（二輪車含騎士），當作空車重；載重另列" : "引擎只有一個 mass，當作空車重；載重另列"),
    payload_kg: unavailable("payload_kg"),
    wheelbase_m: chassis("wheelbase_m", "wheelbase"),
    cg_height_m: chassis("cg_height_m", "cgHeight"),
    cornering_front_npr: chassis("cornering_front_npr", "corneringFront"),
    cornering_rear_npr: chassis("cornering_rear_npr", "corneringRear"),
    max_steer_rad: chassis("max_steer_rad", "maxSteer"),
    steer_rate_radps: chassis("steer_rate_radps", "steerRate"),
    power_w: chassis("power_w", "power"),
    cda_m2: chassis("cda_m2", "cda"),
    brake_front_share: chassis("brake_front_share", "brakeFront"),
    rolling_resistance: chassis("rolling_resistance", "rolling"),
    pitch_stiffness_nmprad: chassis("pitch_stiffness_nmprad", "pitchStiffness"),
    pitch_damping_nmsprad: chassis("pitch_damping_nmsprad", "pitchDamping"),
    // The friction function's default argument, applied to every vehicle regardless of the preset table (so also when `physics` is undefined).
    tyre_pressure_kpa: pick("tyre_pressure_kpa", [["weather_surface", "defaults", "tyre_pressure_kpa"]], "hydroplaningSpeed 與 tyreFriction 的預設引數，呼叫端（physics/traffic.js）不傳，所有車種共用"),
  };
  if (!lean) {
    out.track_m = chassis("track_m", "track");
    out.roll_stiffness_nmprad = chassis("roll_stiffness_nmprad", "rollStiffness");
    out.roll_damping_nmsprad = chassis("roll_damping_nmsprad", "rollDamping");
  }
  const row = legacyValue("physics_vehicle", physics, "mass") === undefined ? undefined : LEGACY.physics_vehicle.types[physics].values;
  if (row) {
    // The engine stores the front-axle load share; the library field is the CG distance from the front axle (spec.a in vehicleSpec).
    out.cg_from_front_axle_m = fromLegacy("physics_vehicle", "cg_from_front_axle_m", row.wheelbase * (1 - row.front),
      `physics_vehicle ${physics}：wheelbase × (1 − front) = ${row.wheelbase} × (1 − ${row.front})，即 vehicleSpec 的 a`);
    // Not a table value: vehicleSpec fills it with a homogeneous box when the caller gives none. Uses the preset's own mass and size.
    out.inertia_yaw_kgm2 = fromLegacy("physics_vehicle", "inertia_yaw_kgm2", row.mass * (row.length ** 2 + row.width ** 2) / 12,
      `physics_vehicle ${physics}：vehicleSpec 的預設均質長方體 mass × (length² + width²) / 12，用該預設表自己的質量與尺寸（${row.mass}、${row.length}、${row.width}）`);
  } else {
    out.cg_from_front_axle_m = unavailable("cg_from_front_axle_m", fallbackNote);
    out.inertia_yaw_kgm2 = unavailable("inertia_yaw_kgm2", fallbackNote);
  }
  const stiffness = damage === undefined ? undefined : LEGACY.physics_damage.types[damage]?.values;
  for (const zone of ZONES) {
    CRUSH.forEach((suffix, i) => {
      const field = `crush_${zone}_${suffix}`;
      out[field] = stiffness
        ? fromLegacy("physics_damage", field, stiffness[zone][i], `physics_damage ${damage}.${zone}[${i}]`)
        : unavailable(field, fallbackNote);
    });
  }
  if (frontGeometry) for (const field of ["bumper_top_m", "bumper_bottom_m", "bonnet_leading_edge_m", "windscreen_wad_m"]) out[field] = unavailable(field);
  if (articulation) for (const field of ["hitch_from_rear_axle_m", "trailer_length_m", "trailer_wheelbase_m", "trailer_mass_kg"]) out[field] = unavailable(field);
  return out;
}
