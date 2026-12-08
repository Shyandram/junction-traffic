// Render templates for library vehicle variants (sedan, taxi, city_bus, garbage_truck, ...).
//
// The agent supplies the size (length, width, height scale the unit box), so a template supplies shape and markings only.
// Its proportions come from the variant's sourced dimensions: wheelbase and overhangs place the axles, track places the
// wheels. If any dimension the shape needs is unavailable (NaN after compile) the whole template falls back to the class's
// legacy body, never a mix of a sourced and a legacy value; this is the rule the sandbox applies to the agent's own size.
// Heuristic (R27, render only): when neither overhang is sourced, the wheelbase is centred on the body. That places the
// axles plausibly but is not a measured axle position; no value is borrowed from elsewhere, and the legacy-body fallback
// places its axles the same way. One sourced overhang places the axles exactly from that overhang.
// Styling that no source covers (cab length, roof sign and light bar sizes, glazing bands, tyre diameter) is a constant
// below, marked as such.
import { DATA, LIBRARY } from "../../../library/index.js";
import { DARK, GLASS, TRIM, TYRE, TemplateBuilder, lamps } from "./template-builder.js";

const TWO_WHEELERS = new Set(["motorcycle", "bicycle"]);
const finite = Number.isFinite;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// --- proportions -----------------------------------------------------------------------------------------------------
// Class legacy bodies: the engine snapshots the library already carries. Same source for all four numbers of a body.
const PHYSICS = DATA.legacy.physics_vehicle.types;
const LEGACY_BODY = {
  car: PHYSICS.car.values, motorcycle: PHYSICS.motorcycle.values, bicycle: PHYSICS.bicycle.values,
  bus: PHYSICS.bus.values, heavy_vehicle: PHYSICS.truck.values,
  // No engine snapshot has a combination wheelbase; the drawn axle layout of articulated() is kept (see AXLES below).
  articulated_vehicle: { ...DATA.legacy.sandbox.types.articulated_vehicle.values, wheelbase: null },
};
// Axle limits keep the wheel boxes inside the unit box: a bike wheel is 0.4 (bicycle) or 0.2 (motorcycle) long in it.
const AXLE_LIMIT = { bicycle: 0.3, motorcycle: 0.4 };
// Tractor axles of articulated(), used when the class legacy body has no wheelbase.
const COMBINATION_AXLES = { front: 0.42, rear: 0.22 };

const layouts = new Map();

// One variant's proportions, resolved once and cached. Axle x are unit-box positions (front positive).
export function variantLayout(id) {
  let layout = layouts.get(id);
  if (!layout) layouts.set(id, layout = computeLayout(id));
  return layout;
}

function computeLayout(id) {
  const index = LIBRARY.index.get(id);
  const cls = LIBRARY.entry(id).class;
  const limit = AXLE_LIMIT[cls] ?? 0.46;
  const read = key => LIBRARY.value(index, key);
  const length = read("length_m"), width = read("width_m"), height = read("height_m"), wheelbase = read("wheelbase_m");
  // A two-wheeler's drawn height is the occupied envelope, which the agent supplies, so its bike height is not needed.
  const needed = TWO_WHEELERS.has(cls) ? [length, width, wheelbase] : [length, width, height, wheelbase];
  if (needed.every(finite)) {
    const front = read("overhang_front_m"), rear = read("overhang_rear_m"), track = read("track_m");
    let axleFront;
    if (finite(front)) axleFront = 0.5 - front / length;
    else if (finite(rear)) axleFront = -0.5 + (rear + wheelbase) / length;
    else axleFront = wheelbase / length / 2; // neither overhang sourced: wheelbase centred on the body (flagged heuristic)
    axleFront = clamp(axleFront, -limit + wheelbase / length, limit);
    const axleRear = axleFront - wheelbase / length;
    return Object.freeze({ id, fallback: false, length, width, height: finite(height) ? height : LEGACY_BODY[cls].height,
      axleFront, axleRear: Math.max(axleRear, -limit), halfTrack: finite(track) ? track / width / 2 : null });
  }
  const body = LEGACY_BODY[cls];
  let axleFront, axleRear;
  if (finite(body.wheelbase)) {
    axleFront = clamp(body.wheelbase / body.length / 2, 0.1, limit);
    axleRear = -axleFront;
  } else {
    axleFront = COMBINATION_AXLES.front;
    axleRear = COMBINATION_AXLES.rear;
  }
  return Object.freeze({ id, fallback: true, length: body.length, width: body.width, height: body.height, axleFront, axleRear, halfTrack: null });
}

// --- library lookups, built once -------------------------------------------------------------------------------------
const isVehicle = id => LIBRARY.entry(LIBRARY.entry(id).class)?.domain === "vehicle";
const vehicleVariants = LIBRARY.variants.filter(id => LIBRARY.entry(id).render?.template && isVehicle(id));

// variant id → { name, riderless }; riderless is the template of the bike after its rider came off (motorcycles only).
export const VARIANT_TEMPLATE = new Map(vehicleVariants.map(id => {
  const name = LIBRARY.entry(id).render.template;
  return [id, Object.freeze({ name, riderless: LIBRARY.entry(id).class === "motorcycle" ? `${name}_riderless` : null })];
}));

// Library labels in Traditional Chinese; the "（預設）" suffix marks the class default in the library, not the vehicle.
export const VARIANT_LABEL = new Map(LIBRARY.variants.map(id => [id, LIBRARY.entry(id).label.replace(/（預設）$/u, "")]));

// Natural colour mode: service vehicles keep their livery colour. The body part is tinted per instance, so this is the
// instance colour; type and state colour modes keep their data meaning.
export const VARIANT_COLOR = new Map([
  ["car.taxi", "#e8b30c"], ["car.police", "#e9ecee"], ["car.ambulance", "#f1f1ec"], ["heavy_vehicle.fire_engine", "#c4281f"],
].filter(([id]) => LIBRARY.index.has(id)));

// --- shared parts ----------------------------------------------------------------------------------------------------
const BAR_RED = "#e0262c", BAR_BLUE = "#2459d6", AMBER = "#f2a40c", SIGN_YELLOW = "#ffd02e", STRIPE_BLUE = "#1f4fa3";
const TYRE_DIAMETER_M = { car: 0.65, bus: 1.0, heavy_vehicle: 1.0, articulated_vehicle: 1.0 };
const TYRE_WIDTH_M = { car: 0.25, bus: 0.3, heavy_vehicle: 0.3, articulated_vehicle: 0.3 };
const STRIPE = 0.006; // slab thickness for markings laid on a side face

// Tyres sized in metres (diameter and width), so a long bus and a short car both get believable wheels.
function tyres(b, p, axles, cls) {
  const diameter = TYRE_DIAMETER_M[cls], tyreWidth = TYRE_WIDTH_M[cls];
  const dx = diameter / p.length, dz = Math.min(0.5, diameter / p.height), w = tyreWidth / p.width;
  const centre = clamp(p.halfTrack ?? 0.5 - 0.03 - w / 2, 0.2, 0.5 - w / 2);
  for (const x of axles) {
    for (const side of [-1, 1]) b.box([x - dx / 2, side * centre - w / 2, 0], [x + dx / 2, side * centre + w / 2, dz], TYRE, 0);
  }
}

// A marking slab on both sides of the body: x range, z range, colour (fixed colour, part 0).
function sideBand(b, x0, x1, z0, z1, color, half = 0.5) {
  b.box([x0, -half - STRIPE, z0], [x1, -half, z1], color, 0);
  b.box([x0, half, z0], [x1, half + STRIPE, z1], color, 0);
}

// Roof light bar: two halves, red and blue. Sizes are styling (a 1.2 m bar is about a quarter of a car).
function lightBar(b, x, z0, z1, length, width = 0.34, colors = [BAR_RED, BAR_BLUE]) {
  b.box([x - length / 2, -width, z0], [x + length / 2, 0, z1], colors[0], 0);
  b.box([x - length / 2, 0, z0], [x + length / 2, width, z1], colors[1], 0);
}

// --- cars ------------------------------------------------------------------------------------------------------------
// Three-box body: lower body, glazed cabin between the axles, roof. Returns the cabin extent for markings.
function carShell(b, p, detailed, { top = 0.93, noseCut = 0.11, taper = [0.08, 0.13], roofRear = 0.08, roofFront = 0.13 } = {}) {
  const f = p.axleFront, r = p.axleRear;
  b.box([-0.5, -0.5, 0.14], [0.5, 0.5, 0.5], "#ffffff", 1, { taperX: [0.02, 0.05] });
  const x0 = Math.max(-0.46, r - 0.02), x1 = Math.min(0.42, f - noseCut);
  b.box([x0, -0.46, 0.5], [x1, 0.46, top], GLASS, 0, { taperX: taper, taperY: 0.05 });
  b.box([x0 + roofRear, -0.41, top], [x1 - roofFront, 0.41, top + 0.04], "#ffffff", 1);
  lamps(b, 0.5, -0.5, 0.34, 0.43);
  tyres(b, p, [r, f], "car");
  if (detailed) {
    b.box([-0.52, -0.49, 0.1], [-0.47, 0.49, 0.24], TRIM, 0);
    b.box([0.47, -0.49, 0.1], [0.52, 0.49, 0.24], TRIM, 0);
    b.box([x1 - 0.08, -0.56, 0.52], [x1 - 0.03, -0.5, 0.6], "#ffffff", 1);
    b.box([x1 - 0.08, 0.5, 0.52], [x1 - 0.03, 0.56, 0.6], "#ffffff", 1);
    const mid = (x0 + x1) / 2;
    b.box([mid - 0.02, -0.465, 0.5], [mid + 0.02, 0.465, top - 0.03], "#ffffff", 1, { taperY: 0.05 });
    for (const x of [r, f]) {
      for (const side of [-1, 1]) b.box([x - 0.05, side * 0.505 - 0.006, 0.1], [x + 0.05, side * 0.505 + 0.006, 0.2], "#b9bdbf", 0);
    }
  }
  return { x0, x1, top, mid: (x0 + x1) / 2 };
}

function sedan(p, detailed) {
  const b = new TemplateBuilder();
  carShell(b, p, detailed);
  return b.result();
}

// SUV: higher roofline carried further back, shorter bonnet, squarer glasshouse.
function suv(p, detailed) {
  const b = new TemplateBuilder();
  carShell(b, p, detailed, { top: 0.95, noseCut: 0.08, taper: [0.03, 0.05], roofRear: 0.04, roofFront: 0.07 });
  if (detailed) b.box([-0.5, -0.38, 0.95], [-0.2, -0.34, 0.99], TRIM, 0), b.box([-0.5, 0.34, 0.95], [-0.2, 0.38, 0.99], TRIM, 0);
  return b.result();
}

// Taxi: low roof so the roof sign sits inside the unit box, a yellow beltline on both sides.
function taxi(p, detailed) {
  const b = new TemplateBuilder();
  const { mid, top } = carShell(b, p, detailed, { top: 0.88 });
  sideBand(b, p.axleRear - 0.12, p.axleFront + 0.12, 0.3, 0.37, SIGN_YELLOW);
  b.box([mid - 0.07, -0.13, top + 0.04], [mid + 0.07, 0.13, 1.0], SIGN_YELLOW, 0);
  b.box([mid - 0.05, -0.15, top + 0.04], [mid + 0.05, 0.15, top + 0.06], DARK, 0);
  return b.result();
}

function police(p, detailed) {
  const b = new TemplateBuilder();
  const { mid, top } = carShell(b, p, detailed, { top: 0.9 });
  sideBand(b, p.axleRear - 0.12, p.axleFront + 0.12, 0.27, 0.38, STRIPE_BLUE);
  lightBar(b, mid, top + 0.04, 0.99, 0.16);
  return b.result();
}

// Van body: one tall box from the tail to the windscreen, short nose ahead of it.
function vanShell(b, p, detailed, { top = 0.95 } = {}) {
  const f = p.axleFront;
  b.box([-0.5, -0.5, 0.14], [0.5, 0.5, 0.46], "#ffffff", 1, { taperX: [0.01, 0.04] });
  b.box([-0.5, -0.5, 0.46], [f - 0.06, 0.5, top], "#ffffff", 1, { taperX: [0, 0.03] });
  b.box([f - 0.1, -0.44, 0.5], [Math.min(0.5, f + 0.14), 0.44, top - 0.1], GLASS, 0, { taperX: [0, 0.09] });
  sideBand(b, f - 0.3, f - 0.1, 0.62, top - 0.1, GLASS);
  lamps(b, 0.5, -0.5, 0.3, 0.4);
  tyres(b, p, [p.axleRear, f], "car");
  if (detailed) {
    b.box([-0.52, -0.49, 0.1], [-0.47, 0.49, 0.24], TRIM, 0);
    b.box([0.47, -0.49, 0.1], [0.52, 0.49, 0.24], TRIM, 0);
    b.box([f - 0.12, -0.56, 0.55], [f - 0.08, -0.5, 0.64], "#ffffff", 1);
    b.box([f - 0.12, 0.5, 0.55], [f - 0.08, 0.56, 0.64], "#ffffff", 1);
  }
}

function van(p, detailed) {
  const b = new TemplateBuilder();
  vanShell(b, p, detailed);
  return b.result();
}

// Ambulance: van body, red beltline and a roof light bar.
function ambulance(p, detailed) {
  const b = new TemplateBuilder();
  vanShell(b, p, detailed, { top: 0.92 });
  sideBand(b, -0.46, p.axleFront - 0.12, 0.3, 0.4, BAR_RED);
  lightBar(b, (p.axleFront - 0.5) / 2, 0.92, 0.99, 0.12, 0.3);
  if (detailed) b.box([-0.505, -0.2, 0.55], [-0.5, 0.2, 0.6], BAR_RED, 0);
  return b.result();
}

// Light truck: short cab ahead of an open bed with low side boards.
function lightTruck(p, detailed) {
  const b = new TemplateBuilder();
  const f = p.axleFront;
  const cab = Math.max(-0.1, f - 0.28);
  b.box([cab, -0.5, 0.14], [0.5, 0.5, 0.46], "#ffffff", 1, { taperX: [0, 0.04] });
  b.box([cab, -0.46, 0.46], [f + 0.02, 0.46, 0.92], "#ffffff", 1, { taperX: [0.02, 0.1], taperY: 0.03 });
  b.box([f - 0.12, -0.42, 0.5], [f + 0.1, 0.42, 0.84], GLASS, 0, { taperX: [0, 0.1] });
  b.box([-0.5, -0.5, 0.26], [cab - 0.01, 0.5, 0.36], DARK, 0);
  b.box([-0.5, -0.5, 0.36], [cab - 0.01, -0.45, 0.6], "#cfd3d1", 0);
  b.box([-0.5, 0.45, 0.36], [cab - 0.01, 0.5, 0.6], "#cfd3d1", 0);
  b.box([-0.5, -0.45, 0.36], [-0.45, 0.45, 0.6], "#cfd3d1", 0);
  lamps(b, 0.5, -0.5, 0.3, 0.4);
  tyres(b, p, [p.axleRear, f], "car");
  if (detailed) {
    b.box([-0.52, -0.49, 0.1], [-0.47, 0.49, 0.24], TRIM, 0);
    b.box([0.47, -0.49, 0.1], [0.52, 0.49, 0.24], TRIM, 0);
  }
  return b.result();
}

// --- two-wheelers ----------------------------------------------------------------------------------------------------
// Bike with the rider drawn in the template, as the class template does. `rider` false: the bike after the rider came off.
function bike(p, detailed, rider, kind) {
  const b = new TemplateBuilder();
  const f = p.axleFront, r = p.axleRear, mid = (f + r) / 2;
  b.box([f - 0.1, -0.09, 0], [f + 0.1, 0.09, 0.38], TYRE, 0);
  b.box([r - 0.1, -0.1, 0], [r + 0.1, 0.1, 0.38], TYRE, 0);
  if (kind === "scooter" || kind === "e_scooter") {
    // Step-through: rear cowl under the seat, leg shield ahead of the knees, low floorboard between them.
    b.box([r - 0.05, -0.2, 0.22], [mid + 0.08, 0.2, 0.5], "#ffffff", 1, { taperX: [0.04, 0.08] });
    b.box([mid + 0.08, -0.15, 0.2], [f - 0.17, 0.15, 0.26], DARK, 0);
    b.box([f - 0.17, -0.17, 0.22], [f - 0.05, 0.17, 0.66], "#ffffff", 1, { taperX: [0, 0.03] });
    b.box([r - 0.05, -0.17, 0.5], [mid + 0.05, 0.17, 0.56], DARK, 0);
    if (kind === "e_scooter") b.box([f - 0.17, -0.18, 0.4], [f - 0.05, 0.18, 0.46], "#2fb89a", 0);
  } else if (kind === "underbone") {
    // Exposed frame: tank over the engine block, no floorboard.
    b.box([r + 0.1, -0.13, 0.2], [f - 0.12, 0.13, 0.42], DARK, 0);
    b.box([mid - 0.02, -0.15, 0.42], [f - 0.12, 0.15, 0.58], "#ffffff", 1, { taperX: [0.02, 0.06] });
    b.box([r - 0.02, -0.17, 0.46], [mid - 0.04, 0.17, 0.52], DARK, 0);
    b.box([r - 0.06, -0.14, 0.28], [r + 0.12, 0.14, 0.48], "#ffffff", 1, { taperX: [0, 0.05] });
  } else {
    // Heavy motorcycle: fairing and screen over the front wheel, fat tank, side pipes.
    b.box([f - 0.3, -0.19, 0.3], [f + 0.04, 0.19, 0.64], "#ffffff", 1, { taperX: [0.02, 0.1] });
    b.box([f - 0.12, -0.14, 0.64], [f - 0.02, 0.14, 0.74], GLASS, 0, { taperX: [0, 0.06] });
    b.box([mid - 0.12, -0.18, 0.4], [f - 0.3, 0.18, 0.6], "#ffffff", 1, { taperX: [0.03, 0.04] });
    b.box([r - 0.06, -0.18, 0.28], [mid - 0.1, 0.18, 0.52], "#ffffff", 1, { taperX: [0, 0.06] });
    b.box([r - 0.02, -0.17, 0.5], [mid - 0.1, 0.17, 0.56], DARK, 0);
    b.box([r - 0.05, -0.27, 0.12], [mid, -0.2, 0.2], TRIM, 0);
    b.box([r - 0.05, 0.2, 0.12], [mid, 0.27, 0.2], TRIM, 0);
  }
  if (rider) {
    b.box([mid - 0.22, -0.34, 0.55], [mid + 0.06, 0.34, 0.86], "#3a4a52", 0, { taperX: [0.02, 0.05], taperY: 0.05 });
    b.box([mid - 0.13, -0.22, 0.86], [mid + 0.08, 0.22, 1.0], "#e4e0d6", 0, { taperX: [0.02, 0.02], taperY: 0.02 });
  }
  b.box([0.46, -0.1, 0.4], [0.5, 0.1, 0.48], "#ffffff", 3);
  b.box([-0.5, -0.1, 0.42], [-0.46, 0.1, 0.48], "#ffffff", 2);
  b.box([-0.5, -0.2, 0.42], [-0.47, -0.13, 0.47], "#ffffff", 4);
  b.box([-0.5, 0.13, 0.42], [-0.47, 0.2, 0.47], "#ffffff", 4);
  if (detailed) b.box([f - 0.19, -0.5, 0.6], [f - 0.13, 0.5, 0.64], DARK, 0);
  if (detailed && rider) {
    b.box([mid - 0.22, -0.42, 0.62], [mid, -0.32, 0.72], "#3a4a52", 0);
    b.box([mid - 0.22, 0.32, 0.62], [mid, 0.42, 0.72], "#3a4a52", 0);
    b.box([mid - 0.32, -0.34, 0.3], [mid - 0.1, -0.24, 0.55], "#2b3236", 0);
    b.box([mid - 0.32, 0.24, 0.3], [mid - 0.1, 0.34, 0.55], "#2b3236", 0);
    b.box([mid - 0.16, -0.08, 0.95], [mid - 0.12, 0.08, 0.98], GLASS, 0);
  }
  return b.result();
}

// Bicycle with its rider, as the class template; the e-bike adds a battery on the down tube and a hub motor.
function pedalCycle(p, detailed, electric) {
  const b = new TemplateBuilder();
  const f = p.axleFront, r = p.axleRear;
  for (const x of [f, r]) b.box([x - 0.2, -0.03, 0], [x + 0.2, 0.03, 0.4], TYRE, 0);
  b.box([r - 0.02, -0.04, 0.3], [f + 0.02, 0.04, 0.36], "#ffffff", 1);
  b.box([r + 0.18, -0.04, 0.32], [r + 0.24, 0.04, 0.5], "#ffffff", 1);
  b.box([f - 0.08, -0.3, 0.5], [f - 0.04, 0.3, 0.54], DARK, 0);
  b.box([r + 0.14, -0.24, 0.5], [r + 0.38, 0.24, 0.84], "#3a4a52", 0, { taperX: [0.02, 0.05], taperY: 0.05 });
  b.box([r + 0.22, -0.16, 0.86], [r + 0.4, 0.16, 1.0], "#e4e0d6", 0, { taperX: [0.02, 0.02], taperY: 0.02 });
  if (detailed) {
    b.box([r + 0.1, -0.22, 0.12], [r + 0.24, -0.14, 0.5], DARK, 0);
    b.box([r + 0.1, 0.14, 0.12], [r + 0.24, 0.22, 0.5], DARK, 0);
  }
  if (electric) {
    b.box([r + 0.3, -0.07, 0.34], [f - 0.2, 0.07, 0.46], "#2fb89a", 0);
    b.box([r - 0.06, -0.07, 0.1], [r + 0.06, 0.07, 0.24], DARK, 0);
  }
  b.box([0.49, -0.03, 0.44], [0.51, 0.03, 0.48], "#ffffff", 3);
  return b.result();
}

// --- buses and trucks ------------------------------------------------------------------------------------------------
const CAB_M = 2.2; // styling: cab length of a rigid truck

function cabLength(p) {
  return clamp(CAB_M / p.length, 0.12, 0.3);
}

// Cab at the nose with its windscreen and lamps; returns the cab's rear edge. `cabColor` 1 tints it with the instance.
function truckCab(b, p, detailed, { cabColor = 1 } = {}) {
  const x0 = 0.5 - cabLength(p);
  b.box([x0, -0.5, 0.12], [0.5, 0.5, 0.78], "#ffffff", cabColor, { taperX: [0, 0.02] });
  b.box([0.47, -0.45, 0.48], [0.505, 0.45, 0.74], GLASS, 0);
  lamps(b, 0.5, -0.5, 0.22, 0.3, 0.36);
  if (detailed) {
    b.box([x0 + 0.02, -0.56, 0.5], [x0 + 0.05, -0.5, 0.64], DARK, 0);
    b.box([x0 + 0.02, 0.5, 0.5], [x0 + 0.05, 0.56, 0.64], DARK, 0);
  }
  return x0;
}

function rigidTruck(p, detailed) {
  const b = new TemplateBuilder();
  const x0 = truckCab(b, p, detailed);
  b.box([-0.5, -0.5, 0.16], [x0 - 0.02, 0.5, 1.0], "#d9d6cc", 0);
  tyres(b, p, [p.axleRear, p.axleFront], "heavy_vehicle");
  if (detailed) {
    b.box([-0.5, -0.505, 0.18], [x0 - 0.02, -0.495, 0.25], "#c24c33", 0);
    b.box([-0.5, 0.495, 0.18], [x0 - 0.02, 0.505, 0.25], "#c24c33", 0);
  }
  return b.result();
}

// Garbage truck: compactor body with a rounded top and a rear hopper, in its own fixed colour.
function garbageTruck(p, detailed) {
  const b = new TemplateBuilder();
  const x0 = truckCab(b, p, detailed);
  b.box([-0.5, -0.5, 0.2], [x0 - 0.02, 0.5, 0.9], "#5f8a6c", 0, { taperY: 0.08 });
  b.box([-0.5, -0.4, 0.16], [-0.36, 0.4, 0.55], DARK, 0);
  b.box([-0.34, -0.1, 0.9], [x0 - 0.08, 0.1, 0.96], DARK, 0);
  b.box([x0 - 0.1, -0.06, 0.78], [x0 - 0.04, 0.06, 0.84], AMBER, 0);
  tyres(b, p, [p.axleRear, p.axleFront], "heavy_vehicle");
  if (detailed) {
    b.box([-0.36, -0.505, 0.5], [x0 - 0.1, -0.495, 0.56], "#e8e8e0", 0);
    b.box([-0.36, 0.495, 0.5], [x0 - 0.1, 0.505, 0.56], "#e8e8e0", 0);
  }
  return b.result();
}

// Fire engine: red body behind a tinted cab, roof light bar, ladder on top, white side stripe.
function fireEngine(p, detailed) {
  const b = new TemplateBuilder();
  const x0 = truckCab(b, p, detailed);
  b.box([-0.5, -0.5, 0.16], [x0 - 0.02, 0.5, 0.8], "#c4281f", 0);
  b.box([-0.46, -0.2, 0.8], [x0 - 0.06, -0.14, 0.88], "#c9ccce", 0);
  b.box([-0.46, 0.14, 0.8], [x0 - 0.06, 0.2, 0.88], "#c9ccce", 0);
  lightBar(b, x0 + 0.04, 0.78, 0.84, 0.05, 0.3);
  sideBand(b, -0.5, x0 - 0.02, 0.5, 0.56, "#f1f1ec");
  tyres(b, p, [p.axleRear, p.axleFront], "heavy_vehicle");
  if (detailed) {
    for (const x of [-0.38, -0.2, -0.02]) b.box([x - 0.05, -0.506, 0.2], [x + 0.05, -0.5, 0.46], DARK, 0);
    for (const x of [-0.38, -0.2, -0.02]) b.box([x - 0.05, 0.5, 0.2], [x + 0.05, 0.506, 0.46], DARK, 0);
    for (const x of [-0.4, -0.3, -0.2, -0.1, 0]) b.box([x - 0.005, -0.2, 0.88], [x + 0.005, 0.2, 0.9], "#c9ccce", 0);
  }
  return b.result();
}

// Tow truck: low flatbed behind the cab, an amber beacon and a boom leaning back over the bed.
function towTruck(p, detailed) {
  const b = new TemplateBuilder();
  const x0 = truckCab(b, p, detailed);
  b.box([-0.5, -0.5, 0.2], [x0 - 0.02, 0.5, 0.32], DARK, 0);
  b.box([-0.3, -0.1, 0.32], [x0 - 0.1, 0.1, 0.92], "#e0a31a", 0, { taperX: [0, 0.28] });
  b.box([x0 - 0.16, -0.5, 0.32], [x0 - 0.02, 0.5, 0.48], "#e0a31a", 0);
  b.box([x0 + 0.04, -0.14, 0.78], [x0 + 0.1, 0.14, 0.84], AMBER, 0);
  tyres(b, p, [p.axleRear, p.axleFront], "heavy_vehicle");
  if (detailed) {
    b.box([-0.5, -0.4, 0.14], [-0.4, -0.34, 0.24], TRIM, 0);
    b.box([-0.5, 0.34, 0.14], [-0.4, 0.4, 0.24], TRIM, 0);
  }
  return b.result();
}

// City bus: one long box, door slabs on the kerb (right) side, a continuous window band and a destination sign.
function busShell(b, p, detailed, { windowLow, windowHigh, top }) {
  b.box([-0.5, -0.5, 0.12], [0.5, 0.5, top], "#ffffff", 1, { taperX: [0.01, 0.02] });
  sideBand(b, -0.46, 0.44, windowLow, windowHigh, GLASS);
  b.box([0.497, -0.46, windowLow - 0.04], [0.506, 0.46, windowHigh + 0.02], GLASS, 0);
  lamps(b, 0.5, -0.5, 0.2, 0.28, 0.36);
  tyres(b, p, [p.axleRear, p.axleFront], "bus");
  if (detailed) {
    b.box([0.47, -0.52, 0.5], [0.5, -0.5, 0.62], DARK, 0);
    b.box([0.47, 0.5, 0.5], [0.5, 0.52, 0.62], DARK, 0);
  }
}

function cityBus(p, detailed) {
  const b = new TemplateBuilder();
  busShell(b, p, detailed, { windowLow: 0.52, windowHigh: 0.84, top: 0.95 });
  // Doors: front and middle on the right (-y) side.
  const f = p.axleFront, r = p.axleRear;
  for (const x of [f - 0.1, (f + r) / 2 + 0.08]) b.box([x - 0.05, -0.508, 0.14], [x + 0.05, -0.5, 0.82], "#46606c", 0);
  b.box([0.494, -0.3, 0.86], [0.506, 0.3, 0.92], AMBER, 0);
  b.box([-0.3, -0.25, 0.95], [0.1, 0.25, 1.0], DARK, 0);
  return b.result();
}

// Coach: higher floor, a taller tinted window band, a single entrance door and luggage-bay lines.
function coach(p, detailed) {
  const b = new TemplateBuilder();
  busShell(b, p, detailed, { windowLow: 0.6, windowHigh: 0.9, top: 0.98 });
  b.box([p.axleFront - 0.14, -0.508, 0.3], [p.axleFront - 0.04, -0.5, 0.88], "#46606c", 0);
  sideBand(b, -0.42, p.axleFront - 0.2, 0.3, 0.5, DARK);
  b.box([0.494, -0.3, 0.92], [0.506, 0.3, 0.97], AMBER, 0);
  return b.result();
}

// Combination vehicles: tractor and trailer share one body length; the axle layout is the drawn one in articulated().
function tractor(b, p, detailed, x0, x1) {
  b.box([x0, -0.5, 0.1], [x1, 0.5, 0.74], "#ffffff", 1, { taperX: [0, 0.015] });
  b.box([x1 - 0.015, -0.44, 0.46], [x1 + 0.005, 0.44, 0.7], GLASS, 0);
  lamps(b, x1, -0.5, 0.25, 0.32, 0.36);
  if (detailed) {
    b.box([x0 + 0.02, -0.56, 0.48], [x0 + 0.05, -0.5, 0.6], DARK, 0);
    b.box([x0 + 0.02, 0.5, 0.48], [x0 + 0.05, 0.56, 0.6], DARK, 0);
  }
}

function semiTrailer(p, detailed) {
  const b = new TemplateBuilder();
  const x0 = 0.5 - clamp(2.6 / p.length, 0.12, 0.2);
  tractor(b, p, detailed, x0, 0.5);
  b.box([-0.5, -0.5, 0.22], [x0 - 0.03, 0.5, 1.0], "#cfd3d1", 0);
  b.box([x0 - 0.08, -0.3, 0.12], [x0 + 0.02, 0.3, 0.24], DARK, 0); // fifth wheel and coupling
  b.box([-0.5, -0.45, 0.14], [-0.47, 0.45, 0.22], DARK, 0); // rear underride bar
  tyres(b, p, [-0.43, -0.35, p.axleRear, p.axleFront], "articulated_vehicle");
  if (detailed) for (const x of [-0.3, -0.1, 0.1]) b.box([x - 0.004, -0.505, 0.24], [x + 0.004, 0.505, 0.98], "#aab0ae", 0);
  return b.result();
}

// Full trailer: a rigid truck with a drawbar to a separate trailer, so the gap between the two units shows.
function fullTrailer(p, detailed) {
  const b = new TemplateBuilder();
  const x0 = 0.5 - clamp(2.4 / p.length, 0.1, 0.16);
  tractor(b, p, detailed, x0, 0.5);
  b.box([0.1, -0.5, 0.2], [x0 - 0.02, 0.5, 0.92], "#cfd3d1", 0);
  b.box([-0.02, -0.04, 0.2], [0.12, 0.04, 0.26], DARK, 0); // drawbar
  b.box([-0.5, -0.5, 0.2], [-0.06, 0.5, 0.96], "#d9d6cc", 0);
  b.box([-0.5, -0.45, 0.14], [-0.47, 0.45, 0.2], DARK, 0);
  tyres(b, p, [-0.4, -0.3, -0.1, 0.22, 0.42], "articulated_vehicle");
  if (detailed) for (const x of [-0.38, -0.26, -0.14]) b.box([x - 0.004, -0.505, 0.22], [x + 0.004, 0.505, 0.94], "#aab0ae", 0);
  return b.result();
}

// --- registry --------------------------------------------------------------------------------------------------------
// template name → builder(layout, detailed). A library template without a builder is skipped here and caught by the test.
const BUILDERS = {
  sedan, suv, taxi, van, light_truck: lightTruck, police, ambulance,
  scooter: (p, d, rider = true) => bike(p, d, rider, "scooter"),
  e_scooter: (p, d, rider = true) => bike(p, d, rider, "e_scooter"),
  underbone: (p, d, rider = true) => bike(p, d, rider, "underbone"),
  heavy_motorcycle: (p, d, rider = true) => bike(p, d, rider, "heavy"),
  bicycle: (p, d) => pedalCycle(p, d, false), e_bike: (p, d) => pedalCycle(p, d, true),
  city_bus: cityBus, coach, rigid_truck: rigidTruck, garbage_truck: garbageTruck, fire_engine: fireEngine, tow_truck: towTruck,
  semi_trailer: semiTrailer, full_trailer: fullTrailer,
};

// Lamp glow anchors per template, in the same unit-box positions as the lamp boxes above.
const LAMP_PAIR = { car: [0.385, 0.3], van: [0.35, 0.3], bus: [0.24, 0.36], truck: [0.26, 0.36], combination: [0.285, 0.36] };
const GLOW_KIND = {
  sedan: "car", suv: "car", taxi: "car", police: "car", van: "van", ambulance: "van", light_truck: "van",
  city_bus: "bus", coach: "bus", rigid_truck: "truck", garbage_truck: "truck", fire_engine: "truck", tow_truck: "truck",
  semi_trailer: "combination", full_trailer: "combination",
};
// name → { pair: [z, halfWidth] } for two-lamp vehicles, { bike: "motorcycle" | "bicycle" } for the rest.
export const VARIANT_GLOW = new Map();
for (const { name, riderless } of VARIANT_TEMPLATE.values()) {
  const kind = GLOW_KIND[name];
  const glow = kind ? { pair: LAMP_PAIR[kind] } : { bike: riderless ? "motorcycle" : "bicycle" };
  VARIANT_GLOW.set(name, glow);
  if (riderless) VARIANT_GLOW.set(riderless, glow);
}

// Build every library vehicle template once per tier (called from buildTemplates, never per frame).
export function buildVariantTemplates(detailed) {
  const out = {};
  for (const id of vehicleVariants) {
    const { name, riderless } = VARIANT_TEMPLATE.get(id);
    const build = BUILDERS[name];
    if (!build || out[name]) continue;
    const layout = variantLayout(id);
    out[name] = build(layout, detailed);
    if (riderless) out[riderless] = build(layout, detailed, false);
  }
  return out;
}
