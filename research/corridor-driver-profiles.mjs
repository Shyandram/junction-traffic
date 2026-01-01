import { createHash } from "node:crypto";

import { createEngineStream, engineUniform } from "../library/behaviour/index.js";
import { requireLegacyFlag } from "../physics/behaviour-legacy.js";
import { isId, isRecord, requireValid } from "./road-map.mjs";

const MAX_SEED = 0xffff_ffff;
const traitDefinitions = [
  ["standstill_gap_m", "gap", minimum => minimum >= 0],
  ["following_headway_s", "driverHeadwaySeconds", (minimum, _maximum, dt) => minimum >= dt],
  ["comfortable_braking_mps2", "driverComfortBrakingMps2", (minimum, maximum, _dt, hardware) => minimum > 0 && maximum <= hardware.braking],
];
const traitNames = new Set(traitDefinitions.map(([name]) => name));

// "pre-g27": the legacy SHA-256 read; "off" (stream given): engineUniform of engine.corridor.driver_profile, key [trait] (D11).
function sampleTrait(seed, agentId, trait, minimum, maximum, stream) {
  if (minimum === maximum) return minimum;
  let fraction;
  if (stream === null) {
    const digest = createHash("sha256").update(JSON.stringify(["corridor-driver-profiles-v1", seed, agentId, trait])).digest();
    fraction = digest.readUInt32BE(0) / (MAX_SEED + 1);
  } else fraction = engineUniform(stream, "engine.corridor.driver_profile", agentId, [trait]);
  return minimum + (maximum - minimum) * fraction;
}

export function compileCorridorDriverProfiles(config, vehicleProfiles, dt, { legacy } = {}) {
  requireLegacyFlag(legacy); // G27 1b: resolved by the world (P1b-T2e)
  if (config === undefined) return null;
  requireValid(isRecord(config) && Object.keys(config).every(name => name === "seed" || name === "vehicle_types"),
    "Invalid corridor driver_profiles configuration");
  const { seed, vehicle_types } = config;
  requireValid(Number.isInteger(seed) && seed >= 0 && seed <= MAX_SEED && isRecord(vehicle_types) && Number.isFinite(dt) && dt > 0,
    "Expected a uint32 seed, vehicle_types and a positive time step for driver_profiles");
  const byType = new Map();
  for (const [type, row] of Object.entries(vehicle_types)) {
    const hardware = vehicleProfiles.get(type);
    requireValid(hardware && isRecord(row) && Object.keys(row).every(name => traitNames.has(name)),
      `Invalid driver_profiles vehicle type or traits: ${type}`);
    const ranges = [];
    for (const [name, field, withinLimits] of traitDefinitions) {
      const range = row[name];
      if (range === undefined) continue;
      requireValid(Array.isArray(range) && range.length === 2, `Expected a driver_profiles range for ${type}.${name}`);
      const [minimum, maximum] = range;
      requireValid(Number.isFinite(minimum) && Number.isFinite(maximum) && minimum <= maximum &&
        withinLimits(minimum, maximum, dt, hardware), `Invalid driver_profiles range for ${type}.${name}`);
      ranges.push({ name, field, minimum, maximum });
    }
    if (ranges.length) byType.set(type, ranges);
  }
  const stream = legacy ? null : createEngineStream({ engine: "corridor", seed });

  return function driverProfile(agentId, type, base) {
    const ranges = byType.get(type);
    if (!ranges) return base;
    requireValid(isId(agentId), "Expected an agent ID for driver_profiles sampling");
    const profile = { ...base };
    for (const { name, field, minimum, maximum } of ranges) {
      const sample = sampleTrait(seed, agentId, name, minimum, maximum, stream);
      profile[field] = field === "driverComfortBrakingMps2" ? Math.min(sample, base.braking) : sample;
    }
    return profile;
  };
}
