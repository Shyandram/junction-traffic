// Which body type each vehicle of a package is, said in the package so that the core collides the shape the Studio draws (before, the
// viewer picked the body after the run). The arrival carries `variant`; closed_loop.crash_physics.vehicle_bodies carries the shapes
// (vehicle-body-shapes.json, measured from the meshes). Traffic reads neither field.
import { readFileSync } from "node:fs";

import { hash } from "../studio/js/render/mesh-assets.js";
import { countryData } from "../studio/js/countries/index.js";

// The shares by class are in the country files (countries/, `bodies`), all assumed; a scene with no country takes `other`'s.
// The body type of vehicle `id` of class `type` in `country` (countryOf(map)), or undefined for a class drawn one way only. The hash is
// salted: pickMesh hashes the bare id to choose among the meshes of one body type, which must not follow from this choice.
export function bodyVariant(type, id, country = null) {
  const fits = countryData(country).bodies[type];
  if (!fits) return undefined;
  let at = hash(`body:${id}`) % 1000 / 1000 * fits.reduce((sum, [, weight]) => sum + weight, 0);
  return (fits.find(([, weight]) => (at -= weight) < 0) ?? fits.at(-1))[0];
}

let catalogue;
// The vehicle_bodies block for the body types `arrivals` name.
export function vehicleBodies(arrivals) {
  catalogue ??= JSON.parse(readFileSync(new URL("vehicle-body-shapes.json", import.meta.url), "utf8"));
  // An explicit public catalogue uses the core's built-in shapes for every variant.
  if (catalogue.use_core_defaults === true) return {};
  const shapes = catalogue.bodies;
  const used = [...new Set(arrivals.map(row => row.variant).filter(Boolean))].sort();
  return Object.fromEntries(used.map(variant => {
    const { mesh, mesh_sha256, length_m, profile, spheres, boxes, rider } = shapes[variant];
    return [variant, { mesh, mesh_sha256, length_m, ...(profile ? { profile } : { spheres, boxes, rider }) }];
  }));
}

// Gives every car and motorcycle arrival its body type and returns the arrivals.
export const withBodyVariants = (arrivals, map, countryOf) => {
  const country = countryOf(map);
  for (const row of arrivals) {
    const variant = bodyVariant(row.type, row.id, country);
    if (variant) row.variant = variant;
  }
  return arrivals;
};
