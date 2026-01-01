// Library schema: the field table (unit, plausible range, domains), the status and source vocabularies,
// and validateLibrary(). Validation never throws; it returns every problem so a data author sees them all at once.

export const STATUSES = ["measured", "derived", "calibrated", "assumed", "legacy", "unavailable"];
export const SOURCE_KINDS = ["standard", "paper", "dataset", "manufacturer", "regulation", "report", "abstract-only", "repo-document"];
export const MODEL_ROLES = ["dynamics", "contact", "crush", "behaviour", "friction", "visibility", "structure", "render"];
export const DOMAINS = ["vehicle", "person", "environment"];
export const FIDELITIES = ["light", "detailed"];
export const MODEL_STATUSES = ["implemented", "planned"];

// Behaviour layer: one block per engine. Units are fixed here so a calibrated value cannot silently change meaning.
export const BEHAVIOUR_FIELDS = {
  // D14: the sandbox's b is comfort_decel_mps2 (the preferred deceleration, a trait); the corridor's braking is max_decel_mps2
  // (the capability). The corridor trait comfort_decel_mps2 has no legacy value: its v0 entry points at max_decel_mps2 (D15).
  sandbox: { v0: "m/s", a: "m/s²", comfort_decel_mps2: "m/s²", T: "s", s0: "m", clearance: "m", maxLaneOffset: "m" },
  corridor: { acceleration: "m/s²", max_decel_mps2: "m/s²", comfort_decel_mps2: "m/s²", gap: "m" },
};

export const FIELDS = {};
function field(key, unit, min, max, domains, label) {
  FIELDS[key] = { unit, min, max, domains, label };
}
const V = ["vehicle"], P = ["person"], E = ["environment"];

// Ranges only have to reject obvious nonsense (a negative mass, a 300 m car); they are not typical values.
// Vehicle: dimensions.
// The floor matches width_m: a 0.1016 m trunk used as a box side is a real value, so 0.2 m was a range defect (R18).
field("length_m", "m", 0.05, 40, ["vehicle", "person", "environment"], "全長");
field("width_m", "m", 0.05, 20, ["vehicle", "person", "environment"], "全寬");
field("height_m", "m", 0.05, 60, ["vehicle", "person", "environment"], "全高");
field("wheelbase_m", "m", 0.3, 12, V, "軸距");
field("overhang_front_m", "m", 0, 4, V, "前懸");
field("overhang_rear_m", "m", 0, 8, V, "後懸");
field("track_m", "m", 0.2, 3, V, "輪距");
// Vehicle: mass, centre of gravity, inertia.
field("curb_mass_kg", "kg", 5, 60000, V, "空車重");
field("payload_kg", "kg", 0, 60000, V, "載重");
field("cg_from_front_axle_m", "m", 0, 10, V, "重心距前軸");
field("cg_height_m", "m", 0.1, 3.5, ["vehicle", "person"], "重心高度");
field("inertia_yaw_kgm2", "kg·m²", 0.1, 1e6, V, "偏航轉動慣量");
field("inertia_pitch_kgm2", "kg·m²", 0.1, 1e6, V, "俯仰轉動慣量");
field("inertia_roll_kgm2", "kg·m²", 0.1, 1e6, V, "側傾轉動慣量");
// Vehicle: front-end geometry (pedestrian impact).
field("bumper_top_m", "m", 0.1, 2.5, V, "保險桿上緣高");
field("bumper_bottom_m", "m", 0.05, 2, V, "保險桿下緣高");
field("bonnet_leading_edge_m", "m", 0.2, 2.5, V, "引擎蓋前緣高");
field("windscreen_wad_m", "m", 0.5, 6, V, "擋風玻璃底部包覆距離");
// Vehicle: crush stiffness per zone (force = a + b * crush, up to the maximum crush).
for (const [zone, name] of [["front", "前"], ["rear", "後"], ["left", "左"], ["right", "右"]]) {
  field(`crush_${zone}_a_npm`, "N/m", 1e3, 1e8, V, `${name}側壓潰剛度 A`);
  field(`crush_${zone}_b_npm2`, "N/m²", 0, 1e10, V, `${name}側壓潰剛度 B`);
  field(`crush_${zone}_max_m`, "m", 0.02, 3, V, `${name}側最大壓潰量`);
}
// Vehicle: tyres, steering, power, braking, drag.
field("cornering_front_npr", "N/rad", 1e3, 1e6, V, "前軸側偏剛度");
field("cornering_rear_npr", "N/rad", 1e3, 1e6, V, "後軸側偏剛度");
field("tyre_pressure_kpa", "kPa", 20, 1500, V, "胎壓");
field("max_steer_rad", "rad", 0.05, 1.2, V, "最大轉向角");
field("steer_rate_radps", "rad/s", 0.05, 10, V, "轉向速率上限");
field("brake_front_share", "1", 0.1, 0.95, V, "煞車力前軸分配比例");
field("rolling_resistance", "1", 0.001, 0.1, V, "滾動阻力係數");
field("power_w", "W", 100, 1e6, V, "最大功率");
field("max_decel_mps2", "m/s²", 0.5, 15, V, "最大減速度");
field("cda_m2", "m²", 0.05, 10, V, "風阻面積 CdA");
field("seat_height_m", "m", 0.3, 1.2, V, "座高");
// Vehicle: modal suspension (presentation and load transfer). Zero is legitimate (a lean vehicle has no roll spring).
field("pitch_stiffness_nmprad", "N·m/rad", 0, 1e8, V, "俯仰剛度");
field("pitch_damping_nmsprad", "N·m·s/rad", 0, 1e7, V, "俯仰阻尼");
field("roll_stiffness_nmprad", "N·m/rad", 0, 1e8, V, "側傾剛度");
field("roll_damping_nmsprad", "N·m·s/rad", 0, 1e7, V, "側傾阻尼");
// Vehicle: articulation, for the planned model.
field("hitch_from_rear_axle_m", "m", -3, 6, V, "接續點距後軸");
field("trailer_length_m", "m", 0.5, 25, V, "拖車全長");
field("trailer_wheelbase_m", "m", 0.5, 20, V, "拖車軸距");
field("trailer_mass_kg", "kg", 10, 40000, V, "拖車重");
// Person (pedestrians and riders). length_m, width_m and cg_height_m are shared with vehicles above.
field("stature_m", "m", 0.3, 2.3, P, "身高");
field("body_mass_kg", "kg", 3, 200, P, "體重");
field("hip_height_m", "m", 0.2, 1.3, P, "髖高");
field("walk_speed_mps", "m/s", 0.1, 3.5, P, "步行速度");
field("helmet_mass_kg", "kg", 0.1, 3, P, "安全帽重");
field("cargo_mass_kg", "kg", 0, 300, P, "隨身載物重");
// Environment: surface friction per state, texture, weather, roadside objects.
for (const [state, name] of [["dry", "乾"], ["damp", "潮濕"], ["wet", "濕"], ["flooded", "積水"], ["snow", "雪"], ["slush", "雪泥"], ["ice", "冰"], ["wet_ice", "濕冰"]]) {
  field(`mu_peak_${state}`, "1", 0, 1.5, E, `${name}路面峰值摩擦係數`);
  field(`mu_slide_${state}`, "1", 0, 1.5, E, `${name}路面滑動摩擦係數`);
}
field("texture_depth_mm", "mm", 0, 5, E, "路面紋理深度");
// Horne hydroplaning inputs: the tyre pressure is a vehicle property, the drainage factor a road-surface property.
field("drainage_factor", "1", 0.1, 10, E, "路面排水係數");
field("rain_mm_h", "mm/h", 0, 500, E, "降雨強度");
field("snow_mm_h", "mm/h", 0, 100, E, "降雪強度");
field("visibility_m", "m", 0, 1e5, E, "能見度");
field("cloud_cover", "1", 0, 1, E, "雲量");
field("mass_kg", "kg", 0.1, 1e5, E, "路側物質量");
field("lateral_stiffness_npm", "N/m", 1e2, 1e9, E, "側向剛度");
field("dynamic_deflection_m", "m", 0, 5, E, "動態變形量");
// Working width is a test result reported next to the dynamic deflection (the vehicle can lean over the barrier), so it is its own field.
field("working_width_m", "m", 0, 8, E, "工作寬度");
field("breakaway_energy_j", "J", 0, 1e6, E, "斷裂所需能量");
field("fracture_moment_nm", "N·m", 0, 1e6, E, "斷裂彎矩");
field("trunk_diameter_m", "m", 0.01, 3, E, "樹幹直徑");
for (const spec of Object.values(FIELDS)) Object.freeze(spec);
Object.freeze(FIELDS);

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const present = value => typeof value === "string" && value.trim() !== "";
const list = value => (Array.isArray(value) ? value : []);

export function validateLibrary(data) {
  const errors = [];
  const warnings = [];
  if (!isObject(data)) return { errors: ["library data must be an object"], warnings };
  const sources = list(data.sources), models = list(data.models), classes = list(data.classes), variants = list(data.variants);
  const sourceIds = new Set(), modelById = new Map(), classById = new Map(), variantById = new Map();

  // One id namespace: entry(id) must be unambiguous across sources, models, classes and variants.
  const seen = new Set();
  const claim = (kind, id) => {
    if (!present(id)) { errors.push(`${kind} without an id`); return false; }
    if (seen.has(id)) { errors.push(`duplicate id "${id}" (${kind})`); return false; }
    seen.add(id);
    return true;
  };

  for (const source of sources) {
    if (!isObject(source)) { errors.push("source must be an object"); continue; }
    if (claim("source", source.id)) sourceIds.add(source.id);
    const where = `source ${source.id}`;
    if (!SOURCE_KINDS.includes(source.kind)) errors.push(`${where}: kind "${source.kind}" is not one of ${SOURCE_KINDS.join(", ")}`);
    for (const key of ["title", "publisher", "url", "retrieved"]) if (!present(source[key])) errors.push(`${where}: ${key} is required`);
    for (const key of ["applies", "supports"]) if (source[key] === undefined) errors.push(`${where}: ${key} is required`);
  }

  // A value record: status, unit, source and value must agree with each other and with the field spec.
  function checkEntry(where, entry, spec) {
    if (!isObject(entry)) { errors.push(`${where}: entry must be an object`); return; }
    if (!STATUSES.includes(entry.status)) errors.push(`${where}: status "${entry.status}" is not one of ${STATUSES.join(", ")}`);
    if (entry.unit !== spec.unit) errors.push(`${where}: unit "${entry.unit}" must be "${spec.unit}"`);
    const sourceOptional = entry.status === "assumed" || entry.status === "unavailable";
    if (entry.source === undefined || entry.source === null) {
      if (!sourceOptional) errors.push(`${where}: source is required for status "${entry.status}"`);
    } else if (!sourceIds.has(entry.source)) errors.push(`${where}: source "${entry.source}" does not exist`);
    if (sourceOptional && !present(entry.note)) errors.push(`${where}: status "${entry.status}" needs a note giving the reason`);
    const unavailable = entry.status === "unavailable";
    if (unavailable !== (entry.value === null)) {
      errors.push(`${where}: value must be null exactly when the status is "unavailable"`);
    } else if (!unavailable) {
      if (typeof entry.value !== "number" || !Number.isFinite(entry.value)) errors.push(`${where}: value must be a finite number`);
      else if (entry.value < spec.min || entry.value > spec.max) {
        errors.push(`${where}: value ${entry.value} is outside the plausible range ${spec.min} to ${spec.max} ${spec.unit}`);
      }
    }
  }

  function checkBehaviour(where, behaviour) {
    if (behaviour === undefined) return;
    if (!isObject(behaviour)) { errors.push(`${where}: behaviour must be an object`); return; }
    for (const [engine, block] of Object.entries(behaviour)) {
      const units = Object.hasOwn(BEHAVIOUR_FIELDS, engine) ? BEHAVIOUR_FIELDS[engine] : undefined;
      if (!units) { errors.push(`${where}: unknown behaviour engine "${engine}"`); continue; }
      if (!isObject(block)) { errors.push(`${where}.behaviour.${engine}: must be an object`); continue; }
      for (const [key, entry] of Object.entries(block)) {
        if (!Object.hasOwn(units, key)) errors.push(`${where}.behaviour.${engine}: unknown key "${key}"`);
        else checkEntry(`${where}.behaviour.${engine}.${key}`, entry, { unit: units[key], min: 0, max: 1000 });
      }
    }
  }

  for (const model of models) {
    if (!isObject(model)) { errors.push("model must be an object"); continue; }
    if (claim("model", model.id)) modelById.set(model.id, model);
    const where = `model ${model.id}`;
    if (!MODEL_ROLES.includes(model.role)) errors.push(`${where}: role "${model.role}" is not one of ${MODEL_ROLES.join(", ")}`);
    if (!FIDELITIES.includes(model.fidelity)) errors.push(`${where}: fidelity "${model.fidelity}" must be light or detailed`);
    if (!MODEL_STATUSES.includes(model.status)) errors.push(`${where}: status "${model.status}" must be implemented or planned`);
    checkModelShape(where, model, errors);
    for (const ref of list(model.references)) if (!sourceIds.has(ref)) errors.push(`${where}: reference "${ref}" does not exist`);
    for (const key of list(model.requires)) if (!Object.hasOwn(FIELDS, key)) errors.push(`${where}: requires unknown field "${key}"`);
  }

  for (const cls of classes) {
    if (!isObject(cls)) { errors.push("class must be an object"); continue; }
    if (claim("class", cls.id)) classById.set(cls.id, cls);
  }
  for (const variant of variants) {
    if (!isObject(variant)) { errors.push("variant must be an object"); continue; }
    if (claim("variant", variant.id)) variantById.set(variant.id, variant);
  }
  const variantsOf = new Map([...classById.keys()].map(id => [id, []]));
  for (const variant of variantById.values()) variantsOf.get(variant.class)?.push(variant);

  for (const cls of classById.values()) {
    const where = `class ${cls.id}`;
    if (!DOMAINS.includes(cls.domain)) errors.push(`${where}: domain "${cls.domain}" is not one of ${DOMAINS.join(", ")}`);
    const named = variantById.get(cls.defaultVariant);
    if (named && named.class !== cls.id) {
      errors.push(`${where}: defaultVariant "${cls.defaultVariant}" belongs to class "${named.class}"`);
    } else if (!named) {
      // A class with no variants yet (data still being filled in) is only a warning.
      (variantsOf.get(cls.id).length === 0 ? warnings : errors).push(`${where}: defaultVariant "${cls.defaultVariant}" is missing`);
    }
    for (const ref of list(cls.models)) {
      const model = modelById.get(ref?.model);
      if (!model) errors.push(`${where}: model "${ref?.model}" does not exist`);
      else if (model.role !== ref.role) errors.push(`${where}: model "${ref.model}" has role "${model.role}", not "${ref.role}"`);
    }
    checkBehaviour(where, cls.behaviour);
  }

  for (const variant of variantById.values()) {
    const where = `variant ${variant.id}`;
    const cls = classById.get(variant.class);
    if (!cls) { errors.push(`${where}: class "${variant.class}" does not exist`); continue; }
    if (variant.physical !== undefined && !isObject(variant.physical)) errors.push(`${where}: physical must be an object`);
    const physical = isObject(variant.physical) ? variant.physical : {};
    for (const [key, entry] of Object.entries(physical)) {
      const spec = Object.hasOwn(FIELDS, key) ? FIELDS[key] : undefined;
      if (!spec) { errors.push(`${where}: unknown field "${key}"`); continue; }
      if (!spec.domains.includes(cls.domain)) errors.push(`${where}: field "${key}" does not apply to domain "${cls.domain}"`);
      checkEntry(`${where}.physical.${key}`, entry, spec);
    }
    checkBehaviour(where, variant.behaviour);
    for (const ref of list(cls.models)) {
      for (const key of list(modelById.get(ref?.model)?.requires)) {
        if (!Object.hasOwn(physical, key)) errors.push(`${where}: no entry for "${key}", required by model "${ref.model}"`);
      }
    }
    crossChecks(where, physical, errors);
  }

  const composition = isObject(data.composition) ? data.composition : {};
  for (const [key, shares] of Object.entries(composition)) {
    // "<classId>" or "<classId>@<hostClassId>": riders differ by the vehicle they ride.
    const where = `composition ${key}`;
    const parts = key.split("@");
    const [classId, hostId] = parts;
    if (parts.length > 2) { errors.push(`${where}: key must be <class> or <class>@<host>`); continue; }
    if (!classById.has(classId)) { errors.push(`${where}: class does not exist`); continue; }
    if (hostId !== undefined) {
      const host = classById.get(hostId);
      if (!host) { errors.push(`${where}: host class "${hostId}" does not exist`); continue; }
      if (host.domain !== "vehicle") { errors.push(`${where}: host class "${hostId}" is not a vehicle class`); continue; }
    }
    let sum = 0;
    for (const [variantId, entry] of Object.entries(shares ?? {})) {
      if (variantById.get(variantId)?.class !== classId) { errors.push(`${where}: variant "${variantId}" does not belong to the class`); continue; }
      checkEntry(`${where}.${variantId}`, entry, { unit: "1", min: 0, max: 1 });
      if (typeof entry?.value === "number") sum += entry.value;
    }
    if (Math.abs(sum - 1) > 0.01) errors.push(`${where}: shares sum to ${sum}, not 1`);
  }

  // occupancy: host class -> passenger count -> share (persons on the vehicle besides its operator).
  for (const [hostId, counts] of Object.entries(isObject(data.occupancy) ? data.occupancy : {})) {
    const where = `occupancy ${hostId}`;
    if (classById.get(hostId)?.domain !== "vehicle") { errors.push(`${where}: host must be an existing vehicle class`); continue; }
    let sum = 0;
    for (const [count, entry] of Object.entries(counts ?? {})) {
      if (!/^(0|[1-9]\d{0,1})$/.test(count)) { errors.push(`${where}: passenger count "${count}" must be a whole number`); continue; }
      checkEntry(`${where}.${count}`, entry, { unit: "1", min: 0, max: 1 });
      if (typeof entry?.value === "number") sum += entry.value;
    }
    if (Math.abs(sum - 1) > 0.01) errors.push(`${where}: shares sum to ${sum}, not 1`);
  }

  for (const [engine, table] of Object.entries(isObject(data.legacy) ? data.legacy : {})) {
    if (!isObject(table?.types)) { errors.push(`legacy ${engine}: types must be an object`); continue; }
    if (table.source !== undefined && !sourceIds.has(table.source)) errors.push(`legacy ${engine}: source "${table.source}" does not exist`);
    for (const [type, row] of Object.entries(table.types)) {
      // A null variant marks an engine entry with no library counterpart (an obstacle, debris, a road-class factor).
    if (row?.variant !== null && !variantById.has(row?.variant) && !classById.has(row?.variant)) errors.push(`legacy ${engine}.${type}: "${row?.variant}" is not a variant or class`);
      if (!isObject(row?.values)) errors.push(`legacy ${engine}.${type}: values must be an object`);
    }
  }
  return { errors, warnings };
}

// A model record is shown in the library panel, so its descriptive parts must exist and have the right shape.
function checkModelShape(where, model, errors) {
  for (const key of ["label", "summary", "equations"]) {
    if (!present(model[key])) errors.push(`${where}: ${key} must be a non-empty string`);
  }
  for (const key of ["assumptions", "validity"]) {
    if (!Array.isArray(model[key]) || !model[key].every(present)) errors.push(`${where}: ${key} must be an array of non-empty strings`);
  }
  // hardcoded: the part of `requires` the implementation still takes from code constants, not from parameters.
  if (model.hardcoded !== undefined) {
    if (model.status === "planned") errors.push(`${where}: a planned model must not list hardcoded`);
    else if (!Array.isArray(model.hardcoded) || !model.hardcoded.every(present)) errors.push(`${where}: hardcoded must be an array of non-empty strings`);
    else for (const key of model.hardcoded) if (!list(model.requires).includes(key)) errors.push(`${where}: hardcoded "${key}" is not in requires`);
  }
  if (!Array.isArray(model.implementations)) {
    errors.push(`${where}: implementations must be an array`);
    return;
  }
  model.implementations.forEach((impl, i) => {
    if (!isObject(impl)) { errors.push(`${where}: implementations[${i}] must be an object`); return; }
    for (const key of ["engine", "path", "symbol"]) {
      if (!present(impl[key])) errors.push(`${where}: implementations[${i}].${key} must be a non-empty string`);
    }
  });
  if (model.status === "implemented" && model.implementations.length === 0) {
    errors.push(`${where}: status "implemented" needs at least one implementation`);
  }
}

// Relations between fields of one variant; each applies only when every value it needs is a real number.
function crossChecks(where, physical, errors) {
  const get = key => (typeof physical[key]?.value === "number" ? physical[key].value : undefined);
  const height = get("height_m"), cg = get("cg_height_m"), top = get("bumper_top_m"), bottom = get("bumper_bottom_m");
  if (cg !== undefined && height !== undefined && !(cg < height)) errors.push(`${where}: cg_height_m ${cg} must be below height_m ${height}`);
  if (bottom !== undefined && top !== undefined && !(bottom < top)) errors.push(`${where}: bumper_bottom_m ${bottom} must be below bumper_top_m ${top}`);
  if (top !== undefined && height !== undefined && !(top < height)) errors.push(`${where}: bumper_top_m ${top} must be below height_m ${height}`);
  const length = get("length_m"), wheelbase = get("wheelbase_m"), front = get("overhang_front_m"), rear = get("overhang_rear_m");
  if (length !== undefined && wheelbase !== undefined && front !== undefined && rear !== undefined) {
    const sum = wheelbase + front + rear;
    if (Math.abs(sum - length) > 0.05 * length) errors.push(`${where}: wheelbase + overhangs ${sum.toFixed(3)} m is not within 5% of length_m ${length}`);
  }
}
