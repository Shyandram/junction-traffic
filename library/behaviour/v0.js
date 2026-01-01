// The v0 parameter set (ruling 7): every number is one the engines already use. Nothing is fitted and no spread is invented.
// Entries are point masses (sigma 0): the corridor values are pointers into the legacy snapshot, the sandbox max_decel_mps2 values are literals
// copied from studio/sandbox/profiles.js and checked against that source text by v0.test.mjs.
// Records describe draws the engines make today; they are data only and cannot be sampled through this library.
// Every row carries the tag "[選擇]" (a retained code value without a source) and inventory IDs (docs/superpowers/research).

const TAG = "[選擇]";
const VEHICLE_CLASSES = ["car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"];

// legacyKey: the snapshot key the median points at (default: the quantity's own name). The corridor comfort trait (D15) has no
// snapshot value of its own: it points at max_decel_mps2, because today's main planner uses the capability as its preferred
// deceleration (C-02, implicit rule 3), and implicit rule 14's min(2, braking) is removed.
const pointMass = (engine, quantity, key, inventory, legacyKey = quantity) => ({
  engine, quantity, level: "class", key, legacy: { engine, type: key, key: legacyKey }, sigma: 0, inventory, tag: TAG,
});
const corridor = (quantity, inventory, legacyKey) => VEHICLE_CLASSES.map(key => pointMass("corridor", quantity, key, inventory, legacyKey));
const SANDBOX_CLASSES = ["car", "motorcycle", "heavy_vehicle", "articulated_vehicle"];
const sandboxComfort = key => pointMass("sandbox", "comfort_decel_mps2", key, ["S-01"]);

const BMAX_NEEDLE = 'bMax: type === "motorcycle" ? 7.0 : type === "car" ? 8.0 : 6.0';
const maxDecel = (key, median) => ({
  engine: "sandbox", quantity: "max_decel_mps2", level: "class", key, median, sigma: 0, inventory: ["S-02", "S-03"], tag: TAG,
  codeRef: { file: "studio/sandbox/profiles.js", needle: BMAX_NEEDLE },
  note: "D14: the engine identifier is bMax; the engine uses max(bMax, b) (studio/sandbox/engine.js: search `bMax = Math.max(p.bMax ?? 0, b)`)",
});

const PROFILES = "studio/sandbox/profiles.js";
const SCENARIOS = "studio/sandbox/scenarios.js";
const ENGINE = "studio/sandbox/engine.js";
const ref = (file, needle) => ({ file, needle });
const record = (id, engine, inventory, form, values, codeRefs, note, base) => ({
  id, engine, form, inventory, codeRefs, values, ...(base !== undefined && { base }), note, tag: TAG,
});
const SCENARIO_PRESET_NOTE = "a scenario preset (studio/sandbox/scenarios.js:491) overrides these defaults for its own run: reaction 1.0, distractionRate 0.4, aggressiveShare 0.3";

const entries = [
  ...corridor("acceleration", ["C-05"]),
  ...corridor("max_decel_mps2", ["C-01", "C-02"]),
  ...corridor("comfort_decel_mps2", ["C-02", "C-23", "C-38", "隱含第 3 條", "隱含第 14 條"], "max_decel_mps2"),
  ...corridor("gap", ["C-04"]),
  maxDecel("car", 8), maxDecel("motorcycle", 7), maxDecel("heavy_vehicle", 6), maxDecel("articulated_vehicle", 6),
  ...SANDBOX_CLASSES.map(sandboxComfort),
];

const existing = [
  record("existing.sandbox.driver_spread", "sandbox", ["S-40"], "uniform-multiplicative",
    { spreadMinimal: 0.05, spreadDetailed: 0.18 },
    [ref(PROFILES, "spread: 0.05"), ref(PROFILES, "spread: 0.18"), ref(PROFILES, "const vary = value => value * (1 + (rng() * 2 - 1) * tier.spread);")],
    "v0, a and the comfort deceleration (engine identifier b, D14) are each multiplied by 1 + U(-1, 1) * spread, one draw each; base values are legacy.sandbox.types.<type>.values v0, a, comfort_decel_mps2 (car shown as the checked pointer)",
    { engine: "sandbox", type: "car", keys: ["v0", "a", "comfort_decel_mps2"] }),
  record("existing.sandbox.spacing_scale", "sandbox", ["S-40"], "triangular-shared",
    { spacingSpreadMinimal: 0.3, spacingSpreadDetailed: 0.4 },
    [ref(PROFILES, "spacingSpread: 0.30"), ref(PROFILES, "spacingSpread: 0.40"), ref(PROFILES, "1 + (rng() + rng() - 1) * tier.spacingSpread")],
    "T and s0 are both multiplied by 1 + (U + U - 1) * spacingSpread, one draw shared by both"),
  record("existing.sandbox.aggressive", "sandbox", ["S-40", "S-04", "S-06", "S-30"], "bernoulli-bundle",
    { shareDefault: 0.15, v0: 1.12, a: 1.2, T: 0.65, s0: 0.7, clearance: 0.7, acceptMarginAggressive: 0.2, acceptMarginNormal: 1.5,
      laneLimit: 1.15, yellowAggressive: 0.9, yellowNormal: 1.3, filterAggressive: 6, filterNormal: 4 },
    [ref(PROFILES, "(aggressive ? 1.12 : 1)"), ref(PROFILES, "(aggressive ? 1.2 : 1)"), ref(PROFILES, "(aggressive ? 0.65 : 1)"),
      ref(PROFILES, "s0: base.s0 * spacingScale * (aggressive ? 0.7 : 1)"), ref(PROFILES, "clearance: base.clearance * (aggressive ? 0.7 : 1)"),
      ref(PROFILES, "acceptMargin: aggressive ? 0.2 : 1.5"),
      ref(SCENARIOS, 'key: "aggressiveShare", label: "激進駕駛比例", type: "range", min: 0, max: 1, step: 0.05, default: 0.15'),
      ref(ENGINE, "laneLimit * (p.aggressive ? 1.15 : 1)"), ref(ENGINE, "p.b * (p.aggressive ? 0.9 : 1.3)"),
      ref(ENGINE, "(agent.profile.aggressive ? 6 : 4)")],
    `detailed tier only; one Bernoulli per vehicle bundles speed, acceleration, headway, gap, clearance, accept margin, lane-limit, yellow and filter changes; ${SCENARIO_PRESET_NOTE}`),
  record("existing.sandbox.reaction", "sandbox", ["S-45"], "uniform-multiplicative",
    { defaultS: 0.9, low: 0.75, width: 0.5 },
    [ref(PROFILES, "reaction * (0.75 + rng() * 0.5)"),
      ref(SCENARIOS, 'key: "reaction", label: "反應時間", type: "range", min: 0, max: 1.6, step: 0.1, default: 0.9')],
    `reaction is multiplied by 0.75 + 0.5 * U in the detailed tier; the minimal tier uses 0; ${SCENARIO_PRESET_NOTE}`),
  record("existing.sandbox.red_runner", "sandbox", ["S-25"], "bernoulli",
    { shareDefault: 0.02 },
    [ref(PROFILES, "rng() < (settings.redRunner ?? 0)"),
      ref(SCENARIOS, 'key: "redRunner", label: "闖紅燈比例", type: "range", min: 0, max: 0.3, step: 0.01, default: 0.02')],
    "one Bernoulli per trip, detailed tier only"),
  record("existing.sandbox.distraction", "sandbox", ["S-43"], "exponential-interval",
    { ratePerMinDefault: 0.3, durationLowS: 1.2, durationWidthS: 1.8 },
    [ref(SCENARIOS, 'key: "distractionRate", label: "分心頻率", type: "range", min: 0, max: 3, step: 0.1, default: 0.3'),
      ref(PROFILES, "settings.distractionRate / 60"), ref(ENGINE, "-Math.log(1 - this.rng()) / p.distractionRate"),
      ref(ENGINE, "agent.distractedUntil = this.time + 1.2 + this.rng() * 1.8;")],
    `intervals between distractions are exponential with rate distractionRate / 60 per second; duration is 1.2 + 1.8 * U seconds; ${SCENARIO_PRESET_NOTE}`),
  record("existing.sandbox.perception_noise", "sandbox", ["S-44"], "per-step-uniform",
    { amplitude: 0.05 },
    [ref(PROFILES, "perceptionNoise: 0.05")],
    "distance times 1 + 0.05 * U(-1, 1) each step for each pair; a per-step draw, which D10 forbids in this library"),
  record("existing.sandbox.length_jitter", "sandbox", ["隱含第 6 條"], "uniform-multiplicative",
    { width: 0.06 },
    [ref(ENGINE, "body.length * (1 + (this.rng() - 0.5) * 0.06)")],
    "vehicle length is multiplied by 1 + 0.06 * (U - 0.5), that is plus or minus 3 percent"),
  record("existing.sandbox.lane_preference", "sandbox", ["S-27"], "triangular", null,
    [ref(ENGINE, "(this.lateralRng() + this.lateralRng() - 1) * base.maxLaneOffset")],
    "lateral lane preference is (U + U - 1) * maxLaneOffset"),
  record("existing.corridor.queue_start_uniform", "corridor", ["C-15a"], "uniform", null,
    [ref("research/corridor-queue-start.mjs", "const delay = Math.ceil((minimum + fraction * (maximum - minimum)) / dt);")],
    "release delay is uniform between a scenario-given minimum and maximum, rounded up to whole steps; the range has no default in the code"),
  record("existing.corridor.queue_start_quantile", "corridor", ["C-15b"], "quantile-table", null,
    [ref("research/corridor-queue-start.mjs", "lognormal-position-v1")],
    "release delay by class and queue position from a scenario-given table"),
  record("existing.corridor.driver_profiles", "corridor", ["C-41"], "uniform", null,
    [ref("research/corridor-driver-profiles.mjs", '"corridor-driver-profiles-v1"')],
    "each trait is drawn uniformly within a scenario-given range from a SHA-256 of seed, agent and trait"),
  record("existing.corridor.red_entry", "corridor", ["C-34"], "bernoulli-or-exponential-attempt", null,
    [ref("research/corridor-red-behavior.mjs", "state.attemptAfter = -Math.log1p(-fraction) / coefficient;"),
      ref("research/corridor-red-behavior.mjs", "state.willing = coefficient === 1 || randomWord([seed, agent.id]) / 2 ** 32 < coefficient;")],
    "per red window, either one Bernoulli per vehicle or an exponential attempt time, by the scenario's coefficient"),
  record("existing.corridor.stop_compliance", "corridor", ["C-35"], "bernoulli", null,
    [ref("research/corridor-stop-controls.mjs", '"corridor-stop-compliance-v1"')],
    "one Bernoulli per vehicle against a scenario-given compliance probability"),
  record("existing.corridor.no_crossing_line", "corridor", ["C-36"], "bernoulli-per-zone", null,
    [ref("research/corridor-lane-change.mjs", 'const draw = createHash("sha256").update(JSON.stringify([crossing.seed, id, agentId])).digest().readUIntBE(0, 6) / 2 ** 48;')],
    "one Bernoulli per vehicle and no-crossing zone against a scenario-given willingness probability"),
  record("existing.corridor.stop_setback", "corridor", ["C-13"], "constant-or-quantile-table", null,
    [ref("research/corridor-stop-setback.mjs", "empirical-quantile-v1")],
    "a constant, an empirical quantile table (S2) or an offset residual (S3), by the scenario"),
  record("existing.corridor.comfort_decel_default", "corridor", ["C-02", "隱含第 14 條"], "formula",
    { capMps2: 2 },
    [ref("research/corridor-world.mjs", "Math.min(2, agent.profile.braking)")],
    "pre-g27 formula (kept under the legacy flag): the comfort deceleration packed into a leader's occupancy record for its followers (reserveOccupancy) when the profile gives none is min(2, max_decel_mps2); a vehicle's own planning deceleration without a driver profile is max_decel_mps2 (C-02). In off the D15 trait comfort_decel_mps2 replaces both (implicit rule 14 removed)"),
];

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

export const V0_PARAMETER_SET = deepFreeze({ modelVersion: "g27-behaviour-v0", entries, existing });
