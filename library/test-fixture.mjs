// Small inline library used by the schema and compile tests; the real data is never loaded here.
import { FIELDS } from "./schema.js";

// A sourced value in a field's own unit.
export const val = (key, value, extra = {}) => ({ value, unit: FIELDS[key].unit, status: "measured", source: "s1", ...extra });
export const missing = key => ({ value: null, unit: FIELDS[key].unit, status: "unavailable", note: "searched, not found" });

export function fixture() {
  return structuredClone({
    sources: [{ id: "s1", kind: "standard", title: "A spec", publisher: "P", url: "https://example.test/s1", retrieved: "2026-11-24", applies: "car", supports: ["length_m"] }],
    models: [{
      id: "m.dyn", role: "dynamics", label: "Dynamics", summary: "s", equations: "e", references: ["s1"], assumptions: [], validity: [],
      requires: ["length_m", "width_m", "height_m"], implementations: [{ engine: "physics", path: "physics/vehicle.js", symbol: "VehicleBody" }],
      fidelity: "light", status: "implemented",
    }],
    classes: [{
      id: "car", domain: "vehicle", label: "Car", defaultVariant: "car.sedan", models: [{ role: "dynamics", model: "m.dyn" }],
      behaviour: { sandbox: { v0: { value: 14, unit: "m/s", status: "calibrated", source: "s1" }, T: { value: 1.2, unit: "s", status: "calibrated", source: "s1" } } },
    }],
    variants: [
      {
        id: "car.sedan", class: "car", label: "Sedan",
        physical: {
          length_m: val("length_m", 4.6), width_m: val("width_m", 1.8), height_m: val("height_m", 1.45), cg_height_m: val("cg_height_m", 0.55),
          wheelbase_m: val("wheelbase_m", 2.7), overhang_front_m: val("overhang_front_m", 0.9), overhang_rear_m: val("overhang_rear_m", 1.0),
          bumper_bottom_m: val("bumper_bottom_m", 0.3), bumper_top_m: val("bumper_top_m", 0.6),
        },
        behaviour: { sandbox: { v0: { value: 16, unit: "m/s", status: "calibrated", source: "s1" } } },
      },
      {
        id: "car.suv", class: "car", label: "SUV",
        physical: { length_m: val("length_m", 4.8), width_m: val("width_m", 1.9), height_m: missing("height_m") },
      },
    ],
    composition: {
      car: {
        "car.sedan": { value: 0.7, unit: "1", status: "assumed", note: "placeholder" },
        "car.suv": { value: 0.3, unit: "1", status: "assumed", note: "placeholder" },
      },
    },
    legacy: {},
  });
}

// Adds a person class with two variants, usable as a composition member; mix(a, b) builds its shares.
export function withRiders(data) {
  data.classes.push({ id: "rider", domain: "person", label: "Rider", defaultVariant: "rider.adult", models: [] });
  data.variants.push(
    { id: "rider.adult", class: "rider", label: "Adult", physical: {} },
    { id: "rider.teen", class: "rider", label: "Teen", physical: {} },
  );
  const mix = (a, b) => ({
    "rider.adult": { value: a, unit: "1", status: "assumed", note: "n" },
    "rider.teen": { value: b, unit: "1", status: "assumed", note: "n" },
  });
  return { data, mix };
}
