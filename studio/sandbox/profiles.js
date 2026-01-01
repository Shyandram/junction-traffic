// Vehicle classes and driver profiles. Each driver shares one spacing preference across moving
// and stopped traffic. Detailed profiles also model reaction delay, distraction and violations.

import { DATA, LIBRARY } from "../../library/index.js";

// The class table is the library's legacy snapshot (library/data/legacy.js), so engine and library cannot drift apart.
// Rows are copies: the snapshot stays untouched if a caller mutates one.
export const VEHICLE = Object.fromEntries(Object.entries(DATA.legacy.sandbox.types).map(([type, row]) => [type, { ...row.values }]));

export const FIDELITY = {
  minimal: {
    label: "最小可信",
    spread: 0.05,
    spacingSpread: 0.30,
    reaction: () => 0,
    distraction: false,
    perceptionNoise: 0,
    violations: false,
    spin: false,
  },
  detailed: {
    label: "細緻",
    spread: 0.18,
    spacingSpread: 0.40,
    reaction: settings => settings.reaction,
    distraction: true,
    perceptionNoise: 0.05,
    violations: true,
    spin: true,
  },
};

export function driverProfile(type, settings, rng) {
  const base = VEHICLE[type] ?? VEHICLE.car;
  const tier = FIDELITY[settings.fidelity] ?? FIDELITY.minimal;
  const vary = value => value * (1 + (rng() * 2 - 1) * tier.spread);
  const aggressive = tier === FIDELITY.minimal ? false : rng() < settings.aggressiveShare;
  const reaction = tier.reaction(settings);
  const v0 = vary(base.v0) * (aggressive ? 1.12 : 1);
  const a = vary(base.a) * (aggressive ? 1.2 : 1);
  const b = vary(base.comfort_decel_mps2); // D14: b is comfort_decel_mps2
  // Adding two uniform draws centers the triangular distribution around the vehicle-class baseline.
  const spacingScale = 1 + (rng() + rng() - 1) * tier.spacingSpread;
  return {
    v0, a, b, // D14: b is comfort_decel_mps2
    // D14: bMax is max_decel_mps2 (the capability); the engine identifier keeps its name (R8)
    bMax: type === "motorcycle" ? 7.0 : type === "car" ? 8.0 : 6.0,
    T: base.T * spacingScale * (aggressive ? 0.65 : 1),
    s0: base.s0 * spacingScale * (aggressive ? 0.7 : 1),
    clearance: base.clearance * (aggressive ? 0.7 : 1),
    reaction: reaction > 0 ? reaction * (0.75 + rng() * 0.5) : 0,
    acceptMargin: aggressive ? 0.2 : 1.5,
    aggressive,
    ignoresRed: tier.violations && rng() < (settings.redRunner ?? 0),
    distractionRate: tier.distraction ? settings.distractionRate / 60 : 0,
    perceptionNoise: tier.perceptionNoise,
  };
}

export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pickType(mix, rng) {
  const entries = Object.entries(mix).filter(([, weight]) => weight > 0);
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = rng() * total;
  for (const [type, weight] of entries) {
    roll -= weight;
    if (roll <= 0) return type;
  }
  return entries.at(-1)?.[0] ?? "car";
}

// --- library variants -------------------------------------------------------------------------------------------------
// With vehicleDetail "variant" an agent is one library variant (car.sedan, motorcycle.scooter, ...) instead of the class
// body. Everything is resolved once here into plain arrays; spawning only draws an index, so no library object is read
// per step. Behaviour (IDM, lane offset) stays per class: the library's sandbox behaviour layer is not wired in yet.

const TWO_WHEELERS = new Set(["motorcycle", "bicycle"]);
const finite = Number.isFinite;
const orZero = value => (finite(value) ? value : 0); // optional additive masses: unknown contributes nothing

function sharesOf(library, classId, hostClassId) {
  const rows = library.composition(classId, hostClassId);
  if (!rows.length) return null;
  const total = rows.reduce((sum, row) => sum + row.share, 0);
  let running = 0;
  const cumulative = Float64Array.from(rows, row => (running += row.share) / total);
  cumulative[cumulative.length - 1] = 1; // guard against rounding so a draw below 1 always lands on a variant
  return { variants: Int32Array.from(rows, row => row.variant), cumulative };
}

export function pickIndex(cumulative, roll) {
  let i = 0;
  while (i < cumulative.length - 1 && roll >= cumulative[i]) i++;
  return i;
}

// One body per variant of a class. Whole-body fallback: when a field the sandbox needs is unknown, the variant takes the
// class legacy length, width, height and mass together, never a mix (a half-library, half-legacy vehicle is no vehicle).
function bodiesOf(library, type, list) {
  const legacy = VEHICLE[type];
  const person = type === "pedestrian";
  const twoWheeler = TWO_WHEELERS.has(type);
  return Array.from(list.variants, index => {
    const length = library.value(index, "length_m");
    const width = library.value(index, "width_m");
    // Library bike height excludes the rider while the sandbox height is the occupied envelope, so two-wheelers keep the
    // class height and take only length and width from the variant.
    const height = twoWheeler ? legacy.height : library.value(index, "height_m");
    // A person's mass is the body mass; curb mass is NaN for every pedestrian variant. R28: payload_kg is not added. Where
    // filled it is gross minus curb, the legal maximum, not a representative load, and none is sourced; every class runs
    // at curb mass plus its modelled occupants until one is.
    const mass = person ? library.value(index, "body_mass_kg") : library.value(index, "curb_mass_kg");
    const fallback = ![length, width, height, mass].every(finite);
    return { id: library.variants[index], index, fallback,
      length: fallback ? legacy.length : length, width: fallback ? legacy.width : width,
      height: fallback ? legacy.height : height, mass: fallback ? legacy.mass : mass };
  });
}

// The rider mix of a host class covers the operator and its passengers (rider@motorcycle holds both), so it is split: the
// operator comes from the non-passenger rows, passengers from the passenger rows, each renormalised. How many passengers a
// vehicle carries comes from the host class's occupancy table. Passenger rows are told apart by id (rider.passenger_*).
const isPassenger = id => /^rider\.passenger_/.test(id);

function occupantOf(library, index) {
  const body = library.value(index, "body_mass_kg");
  const helmet = orZero(library.value(index, "helmet_mass_kg"));
  const stature = library.value(index, "stature_m");
  return { id: library.variants[index], index,
    // An unknown body mass makes the two-wheeler fall back; a separated rider of unknown mass keeps the old 75 kg.
    carried: body + helmet + orZero(library.value(index, "cargo_mass_kg")),
    personMass: finite(body) ? body + helmet : null, stature: finite(stature) ? stature : null };
}

function renormalised(rows) {
  const total = rows.reduce((sum, row) => sum + row.share, 0);
  let running = 0;
  const cumulative = Float64Array.from(rows, row => (running += row.share) / total);
  if (cumulative.length) cumulative[cumulative.length - 1] = 1;
  return cumulative;
}

function ridersOf(library, hostType) {
  const rows = library.composition("rider", hostType);
  if (!rows.length) return null;
  let operators = rows.filter(row => !isPassenger(library.variants[row.variant]));
  const passengers = operators.length ? rows.filter(row => isPassenger(library.variants[row.variant])) : [];
  if (!operators.length) operators = rows; // a mix of passengers only: nobody is carried, the operator is drawn from all
  const occupancy = passengers.length ? library.occupancy(hostType) : [];
  return {
    operators: operators.map(row => occupantOf(library, row.variant)), operatorCumulative: renormalised(operators),
    passengers: passengers.map(row => occupantOf(library, row.variant)), passengerCumulative: renormalised(passengers),
    passengerCounts: Int32Array.from(occupancy, row => row.passengers), countCumulative: renormalised(occupancy),
  };
}

const tables = new WeakMap();

// Per sandbox class: cumulative shares and precomputed bodies (and, for two-wheelers, the rider mix). Classes without a
// composition table are absent and keep their class body.
export function buildVariantTable(library = LIBRARY) {
  let table = tables.get(library);
  if (table) return table;
  table = {};
  for (const type of Object.keys(VEHICLE)) {
    const list = type === "obstacle" ? null : sharesOf(library, type);
    if (!list) continue;
    table[type] = { cumulative: list.cumulative, bodies: bodiesOf(library, type, list),
      riders: TWO_WHEELERS.has(type) ? ridersOf(library, type) : null };
  }
  tables.set(library, table);
  return table;
}

// D59 ("off", Ruling R15): the length of one catalogue variant of `type`, picked with the class's cumulative shares (one draw;
// no rider or occupant draws, no fallback rule beyond the variant's own). A class without a catalogue entry keeps its class length.
export function drawLength(table, type, rng) {
  const entry = table[type];
  return entry ? entry.bodies[pickIndex(entry.cumulative, rng())].length : VEHICLE[type].length;
}

// Shared by every agent without passengers, so snapshots allocate nothing for them.
export const NO_PASSENGERS = Object.freeze([]);

// One body for `type` in variant mode, drawn from the dedicated variant stream: the bike, then its operator, then the
// passenger count and each passenger.
export function drawBody(table, type, rng) {
  const entry = table[type];
  if (!entry) return VEHICLE[type];
  const bike = entry.bodies[pickIndex(entry.cumulative, rng())];
  const body = { variant: bike.id, variantIndex: bike.index, variantFallback: bike.fallback,
    length: bike.length, width: bike.width, height: bike.height, mass: bike.mass };
  const riders = entry.riders;
  if (!riders) return body;
  const operator = riders.operators[pickIndex(riders.operatorCumulative, rng())];
  body.riderVariant = operator.id;
  body.riderVariantIndex = operator.index;
  body.riderStature = operator.stature;
  body.riderMass = operator.personMass;
  let carried = operator.carried;
  body.passengerVariants = NO_PASSENGERS;
  if (riders.passengerCounts.length) {
    const count = riders.passengerCounts[pickIndex(riders.countCumulative, rng())];
    if (count > 0) {
      body.passengerVariants = [];
      for (let k = 0; k < count; k++) {
        const passenger = riders.passengers[pickIndex(riders.passengerCumulative, rng())];
        body.passengerVariants.push(passenger.id);
        carried += passenger.carried;
      }
    }
  }
  if (!body.variantFallback && !finite(carried)) {
    // Whole-body fallback for an unknown occupant body mass.
    body.variantFallback = true;
    const legacy = VEHICLE[type];
    Object.assign(body, { length: legacy.length, width: legacy.width, height: legacy.height, mass: legacy.mass });
  } else if (!body.variantFallback) {
    body.mass += carried;
  }
  // On a fallback the legacy mass already includes one rider, so no occupant mass is added on top of it.
  return body;
}
