// v0.9 T10: golden vectors for the C++ behaviour sampler (native/core/world/behaviour/), produced by the JavaScript reference (library/behaviour/).
//
//   node research/v09/behaviour-vectors.mjs [--write]     prints the vectors as JSON, or writes research/v09/behaviour-vectors.json
//
// Two kinds of value, two tolerances (K-527):
//   uniforms   SHA-256 derived: the 52-bit integer n and u = (n + 0.5) / 2^52. The C++ draw must equal them exactly (tolerance 0).
//   traits     through ppnd16, log, exp and the truncated normal: the C++ value must equal them within 1e-12 relative; the test reports how many are bit-exact.
// Every double is written as 16 hex digits (big-endian IEEE-754 bytes), so a vector survives JSON exactly.
// All inputs are synthetic fixtures (not model values): ids, seeds and the parameter sets below.
import { writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { hexOfDouble } from "../../library/behaviour/golden-grid.mjs";
import { RESAMPLING, drawLatents, drawValue } from "../../library/behaviour/sampler.js";
import { sha256, utf8Bytes } from "../../library/behaviour/sha256.js";
import { createStream, hashInputText, uniformFromDigest } from "../../library/behaviour/streams.js";
import { V0_PARAMETER_SET } from "../../library/behaviour/v0.js";
import { DATA } from "../../library/data/index.js";
import { compileV09, exportBehaviourSet, v09Purposes } from "./behaviour-quantities.mjs";

export const CLASSES = Object.freeze(["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"]);
export const QUANTITY_NAMES = Object.freeze(["acceleration", "max_decel_mps2", "comfort_decel_mps2", "gap", "headway_s", "desired_speed_factor"]);
export const PROFILE_FIELD = Object.freeze({ acceleration: "acceleration_mps2", max_decel_mps2: "braking_mps2", gap: "gap_m", headway_s: "leader_headway_s",
  comfort_decel_mps2: "comfort_decel_mps2", desired_speed_factor: "desired_speed_factor" });
export const DT = 0.1; // the step the profile vectors assume (the headway is not below one step)

// --- SHA-256 uniforms and integers ------------------------------------------------------------------------------------------------

// Test fixtures: versions with escapes and non-ASCII text, positive, large and negative seeds, subjects that cross the 64-byte block boundary.
const VERSIONS = ["g27-behaviour-v0", "v09-test-spread", "名前-v1", 'v"x\\y'];
const SEEDS = [0, 42, 4294967295, 2 ** 53 - 1, -1, -(2 ** 53 - 1)];
const SUBJECTS = ["car-0", "名前-1", "bus-with-a-very-long-identifier-0123456789-0123456789-0123456789-0123456789", "tab\tnl\nx"];
const PURPOSES = [...QUANTITY_NAMES.map(name => `trait.corridor.${name}`), "latent.z1", "latent.z2", "latent.z3", "latent.z4"];
const KEYS = [[], [0], ["yellow_onset", 3]];

function canonicalText(version, seed, purpose, subject, key) {
  return seed >= 0 ? hashInputText(version, seed, purpose, subject, key) : JSON.stringify([version, seed, purpose, subject, key]); // the library accepts only seeds >= 0
}

function bits52(digest) {
  const hi = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0;
  const lo = ((digest[4] << 24) | (digest[5] << 16) | (digest[6] << 8) | digest[7]) >>> 0;
  return hi * 1048576 + (lo >>> 12);
}

function uniformVectors() {
  const rows = [];
  for (const version of VERSIONS) for (const seed of SEEDS) for (const purpose of PURPOSES) for (const subject of SUBJECTS) {
    for (const key of (purpose.startsWith("trait.") || purpose.startsWith("latent.") ? KEYS.slice(0, 1) : KEYS)) {
      const digest = sha256(utf8Bytes(canonicalText(version, seed, purpose, subject, key)));
      const n = bits52(digest);
      const u = uniformFromDigest(digest);
      if (u !== (n + 0.5) / 4503599627370496) throw new Error("uniformFromDigest and n disagree");
      rows.push([version, seed, purpose, subject, key, n, hexOfDouble(u)]);
    }
  }
  // Event keys on a few purposes (the canonical text only; the library streams accept them for event.* purposes, the hash itself does not care).
  for (const version of VERSIONS.slice(0, 2)) for (const seed of [42, -1]) for (const key of KEYS.slice(1)) {
    const digest = sha256(utf8Bytes(canonicalText(version, seed, "event.corridor.headway_s", "car-0", key)));
    rows.push([version, seed, "event.corridor.headway_s", "car-0", key, bits52(digest), hexOfDouble(uniformFromDigest(digest))]);
  }
  return rows;
}

// --- parameter sets ---------------------------------------------------------------------------------------------------------------

const TABLE = DATA.legacy.corridor.types; // the class profile table the C++ core holds (profile.h), as the library snapshot states it
const median = (cls, name) => (name === "max_decel_mps2" ? TABLE[cls].values.max_decel_mps2 : TABLE[cls].values[name === "acceleration" ? "acceleration" : "gap"]);

const entry = (quantity, level, key, medianValue, sigma, extra = {}) => ({
  engine: "corridor", quantity, level, key, median: medianValue, sigma, inventory: ["T10-fixture"], tag: "[假設]", ...extra,
});
const prov = (...names) => Object.fromEntries(names.map(name => [name, "[假設]"]));

// The spread set: every class has class-level acceleration, max braking and comfort deceleration; pooling answers for the gap (group), the headway (all) and the
// desired-speed factor (prior); loadings reach z1 to z4 and push two truncated-normal medians over their bounds (the one-sided tails of the quantile).
function spreadSet(modelVersion) {
  const entries = [];
  for (const cls of CLASSES) {
    entries.push(entry("acceleration", "class", cls, median(cls, "acceleration"), 0.15,
      cls === "car" ? { loadings: { z1: 0.3, z2: -0.2 }, provenance: prov("loadings.z1", "loadings.z2") }
        : cls === "motorcycle" ? { loadings: { z1: 0.4, z3: 0.2, z4: -0.1 }, provenance: prov("loadings.z1", "loadings.z3", "loadings.z4") } : {}));
    entries.push(entry("max_decel_mps2", "class", cls, cls === "motorcycle" ? 14 : (cls === "bicycle" ? 1 : median(cls, "max_decel_mps2")),
      cls === "heavy_vehicle" ? 6 : 0.8,
      cls === "motorcycle" ? { loadings: { z1: 9 }, provenance: prov("loadings.z1") } : (cls === "bicycle" ? { loadings: { z1: -9 }, provenance: prov("loadings.z1") } : {})));
    entries.push(entry("comfort_decel_mps2", "class", cls, 0.5 * median(cls, "max_decel_mps2"), 0.2));
  }
  entries.push(entry("gap", "group", "light_four_wheel", 1.7, 0.2, { loadings: { z2: 0.1 }, provenance: prov("loadings.z2") }));
  entries.push(entry("gap", "group", "two_wheel", 0.75, 0.25, { loadings: { z3: 0.15, z4: 0.1 }, provenance: prov("loadings.z3", "loadings.z4") }));
  entries.push(entry("gap", "group", "heavy", 2.6, 0.2));
  entries.push(entry("headway_s", "all", "all", 1.2, 0.15, { loadings: { z2: 0.25 }, provenance: prov("loadings.z2") }));
  entries.push(entry("headway_s", "class", "bus", 1.6, 0.1));
  entries.push(entry("desired_speed_factor", "prior", "prior", 1, 0.1, { tag: "[cited]", citation: "T10 fixture citation", provenance: {} }));
  entries.push(entry("desired_speed_factor", "class", "motorcycle", 1.1, 0.05));
  return { modelVersion, entries };
}

const vehicleIds = cls => [...Array.from({ length: 24 }, (_, i) => `${cls}-${i}`), "名前-" + cls, `${cls}-with-a-long-identifier-0123456789-0123456789-0123456789-01`];

function vehicleVectors(compiled, seed, zeroVariance) {
  const stream = createStream({ modelVersion: compiled.modelVersion, seed, purposes: compiled.purposes, zeroVariance });
  const rows = [];
  for (const cls of CLASSES) {
    for (const id of vehicleIds(cls)) {
      const latents = drawLatents(stream, id, cls);
      const traits = {};
      const profile = {};
      for (const name of QUANTITY_NAMES) {
        let param;
        try { param = compiled.lookup("corridor", name, cls); } catch { param = undefined; } // the library throws when no level answers; the C++ keeps the table value
        if (param === undefined) { profile[PROFILE_FIELD[name]] = null; continue; }
        const value = drawValue(stream, param, id, { resampling: RESAMPLING.PER_VEHICLE, latents });
        traits[name] = hexOfDouble(value);
        profile[PROFILE_FIELD[name]] = hexOfDouble(name === "headway_s" ? Math.max(value, DT) : value);
      }
      rows.push({ id, class: cls, latents: Object.fromEntries(Object.entries(latents).map(([k, z]) => [k, hexOfDouble(z)])), traits, profile });
    }
  }
  return rows;
}

function setVector(name, set, seed, zeroVariance = false) {
  const compiled = compileV09(set);
  compiled.purposes.has("trait.corridor.headway_s"); // (the registry is built for the six quantities in compileV09 through V09_QUANTITIES)
  const manifest = exportBehaviourSet(compiled, { seed, zeroVariance });
  // compileV09 builds its registry from V09_QUANTITIES, so the stream below covers the two extra purposes.
  return { name, manifest, vehicles: vehicleVectors(compiled, seed, zeroVariance) };
}

/** The corridor entries of the v0 parameter set (every sigma 0, the medians the legacy snapshot holds): the neutral set of K-506. */
export const neutralSet = () => ({ modelVersion: V0_PARAMETER_SET.modelVersion, entries: V0_PARAMETER_SET.entries.filter(row => row.engine === "corridor") });

export function behaviourVectors() {
  const spread = spreadSet("v09-test-spread");
  return {
    generator: "research/v09/behaviour-vectors.mjs",
    node: process.version,
    dt: DT,
    classes: CLASSES,
    table: Object.fromEntries(CLASSES.map(cls => [cls, { acceleration_mps2: TABLE[cls].values.acceleration, braking_mps2: TABLE[cls].values.max_decel_mps2, gap_m: TABLE[cls].values.gap }])),
    uniforms: uniformVectors(),
    sets: [
      setVector("spread", spread, 42),
      setVector("spread-large-seed", spread, 2 ** 53 - 1),
      setVector("spread-zero-variance", spread, 42, true),
      setVector("neutral-v0", neutralSet(), 7),
    ],
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const text = `${JSON.stringify(behaviourVectors())}\n`;
  if (process.argv.includes("--write")) writeFileSync(fileURLToPath(new URL("behaviour-vectors.json", import.meta.url)), text);
  else process.stdout.write(text);
}
