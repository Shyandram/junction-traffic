// Crush damage from impact energy with the Campbell stiffness model: energy absorbed per unit crush width
// E/w = A·C + B·C²/2 + G, with G = A²/(2B) (no permanent crush below the elastic threshold). Solving for C
// gives C = (sqrt(2·B·E/w) − A) / B. The car front A and B are the library's car.sedan values, fitted to the repo's NHTSA NCAP
// barrier tests (physics/crush-fit.mjs); the other zones and classes are the engine's legacy representative values.
// Energy is shared between the two bodies like springs in series (the softer structure absorbs more).

import { buildStiffness } from "./library-presets.js";
import { physicsType } from "./vehicle.js";

const ZONES = ["front", "rear", "left", "right"];
// A (N/m), B (N/m²), maximum crush depth (m) per zone and vehicle class.
// The library's legacy snapshot (`physics_damage`, pinned in physics/library-tables.test.mjs) with the mapped variants'
// sourced coefficients on top (physics/library-presets.js; today only the car front A and B). Bicycles share the
// motorcycle coefficients (the same object, as before).
export const STIFFNESS = buildStiffness();

export function emptyDamage() {
  const zero = () => ({ front: 0, rear: 0, left: 0, right: 0 });
  // energy_j / width_energy: cumulative absorbed energy per zone and its energy-weighted crush width, so crush
  // depends on the total energy a zone took, not on how one collision was split into contacts or substeps.
  return { front: 0, rear: 0, left: 0, right: 0, crush_m: zero(), energy_j: zero(), width_energy: zero(), delta_v_mps: 0,
    max_delta_v_mps: 0, impacts: 0, disabled: false, severity: "none" };
}

// Zone of a body hit at world point `point` (by the outline direction from its center).
export function impactZone(body, point) {
  const dx = point[0] - body.x;
  const dy = point[1] - body.y;
  const c = Math.cos(body.yaw), s = Math.sin(body.yaw);
  const lx = (dx * c + dy * s) / (body.length / 2);
  const ly = (-dx * s + dy * c) / (body.width / 2);
  if (Math.abs(lx) >= Math.abs(ly)) return lx >= 0 ? "front" : "rear";
  return ly >= 0 ? "left" : "right";
}

function crushDepth(energy, width, [A, B]) {
  if (energy <= 0 || width <= 0) return 0;
  return Math.max(0, (Math.sqrt(2 * B * energy / width) - A) / B);
}

export const severityOf = deltaV => deltaV < 2.8 ? "minor" : deltaV < 7 ? "moderate" : deltaV < 11 ? "severe" : "critical";

// Apply one impact. `hit` = { point, width, dissipated (J), impulse (N·s, normal+tangent magnitude), sustained? }.
// Each participant: { body, damage, static? }. Returns the per-body zone and crush added.
// Crush follows the zone's cumulative energy (Campbell curve evaluated once on the total), so the elastic
// threshold is not subtracted again for every contact of the same collision. `sustained` energy (resting and
// overlap-correction impulses) adds crush but does not count as a separate impact or change the delta-v.
export function applyImpactDamage(first, second, hit) {
  const parts = [first, second].map(part => {
    // Static bodies and parts without a damage record (loose wheels) are treated as rigid: they take no crush energy.
    if (part.static || !part.body.invMass || !part.damage) return { ...part, zone: null, coefficients: null };
    const table = STIFFNESS[physicsType(part.body.type)] ?? STIFFNESS.car;
    const zone = impactZone(part.body, hit.point);
    // A pedestrian still takes its share of the energy (so the other body's crush is unchanged) but has no crush
    // zones: its damage entry is null and its record stays empty (injury is not a crush model).
    return { ...part, zone, coefficients: table[zone], recordless: part.body.type === "pedestrian" };
  });
  const width = Math.max(0.3, Math.min(hit.width || 0.6, 1.8));
  const softness = parts.map(part => part.coefficients ? 1 / part.coefficients[1] : 0);
  const total = softness[0] + softness[1];
  const results = [];
  parts.forEach((part, index) => {
    if (!part.coefficients || !part.damage || part.recordless) return results.push(null);
    const share = total > 0 ? softness[index] / total : 1;
    const energy = Math.max(0, hit.dissipated * share);
    const damage = part.damage;
    damage.energy_j ??= { front: 0, rear: 0, left: 0, right: 0 };
    damage.width_energy ??= { front: 0, rear: 0, left: 0, right: 0 };
    const zone = part.zone;
    const before = damage.crush_m[zone];
    damage.energy_j[zone] += energy;
    damage.width_energy[zone] += energy * width;
    const zoneEnergy = damage.energy_j[zone];
    const effectiveWidth = zoneEnergy > 0 ? damage.width_energy[zone] / zoneEnergy : width;
    const crush = Math.min(part.coefficients[2], Math.max(before, crushDepth(zoneEnergy, effectiveWidth, part.coefficients)));
    const depth = crush - before;
    damage.crush_m[zone] = crush;
    damage[zone] = Math.min(1, crush / part.coefficients[2]);
    const deltaV = hit.sustained ? 0 : hit.impulse * part.body.invMass;
    if (!hit.sustained) {
      damage.delta_v_mps = deltaV;
      damage.max_delta_v_mps = Math.max(damage.max_delta_v_mps, deltaV);
      damage.impacts += 1;
    }
    damage.severity = severityOf(damage.max_delta_v_mps);
    const wasDisabled = damage.disabled;
    // Disabled: structural crush into the engine bay or wheel zone, or a high-severity pulse.
    // Front crush past ~15 % reaches the radiator/engine bay on most cars.
    damage.disabled = wasDisabled || damage.front > 0.15 || damage.rear > 0.45 || damage.left > 0.4 || damage.right > 0.4
      || damage.max_delta_v_mps > 8.5;
    results.push({ zone: part.zone, crush_m: depth, energy_j: energy, delta_v_mps: deltaV, disabled: damage.disabled,
      newly_disabled: damage.disabled && !wasDisabled });
  });
  return results;
}

// Compact record for observation.agents[].damage (fractions 0–1 per zone).
export function damageRecord(damage) {
  if (!damage || !damage.impacts) return null;
  const record = {};
  for (const zone of ZONES) record[zone] = Math.round(damage[zone] * 1000) / 1000;
  record.crush_m = Object.fromEntries(ZONES.map(zone => [zone, Math.round(damage.crush_m[zone] * 1000) / 1000]));
  record.disabled = damage.disabled;
  record.severity = damage.severity;
  record.max_delta_v_mps = Math.round(damage.max_delta_v_mps * 100) / 100;
  return record;
}
