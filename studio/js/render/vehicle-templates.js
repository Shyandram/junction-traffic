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
import { addCarDoors, addCarGlazing } from "./car-details.js";
import { addCarShellWithWheelWells, carWheelWells, trimCarWheelWells } from "./car-wheel-wells.js";
import { v3 } from "./math.js";
import { DARK, GLASS, TRIM, TYRE, UNTRACKED_WHEEL_PART, TemplateBuilder, lamps, roundedRectangle, wheelCornerPart } from "./template-builder.js";

const TWO_WHEELERS = new Set(["motorcycle", "bicycle"]);
const finite = Number.isFinite;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

// --- proportions -----------------------------------------------------------------------------------------------------
// Class legacy bodies: the engine snapshots the library already carries. Same source for all four numbers of a body.
const PHYSICS = DATA.legacy.physics_vehicle.types;
const LEGACY_BODY = {
  car: PHYSICS.car.values, motorcycle: PHYSICS.motorcycle.values, bicycle: PHYSICS.bicycle.values,
  bus: PHYSICS.bus.values, heavy_vehicle: PHYSICS.truck.values,
  // No engine snapshot has a combination wheelbase; keep the drawn axle layout below.
  articulated_vehicle: { ...DATA.legacy.sandbox.types.articulated_vehicle.values, wheelbase: null },
};
// Axle limits keep the wheel boxes inside the unit box: a bike wheel is 0.4 (bicycle) or 0.2 (motorcycle) long in it.
const AXLE_LIMIT = { bicycle: 0.3, motorcycle: 0.4 };
// Tractor axles used when the class legacy body has no wheelbase.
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
const STRIPE = 0.006; // offset for markings laid on a side face

function roadWheel(b, x, y, radiusX, radiusZ, width, detailed, part = 0) {
  if (detailed) {
    b.wheel(x, y, radiusX, radiusZ, width, TYRE, part, { sections: 16 });
    return;
  }
  const profile = [[-0.5, 0.84], [-0.28, 1], [0.28, 1], [0.5, 0.84]];
  const rings = profile.map(([offset, scale]) => Array.from({ length: 8 }, (_, i) => {
    const angle = i * Math.PI / 4;
    return [x + radiusX * scale * Math.cos(angle), y + offset * width, radiusZ * (1 - scale * Math.sin(angle))];
  }));
  b.loft(rings, TYRE, part);
}

// Tyres sized in metres (diameter and width), so a long bus and a short car both get believable wheels.
function tyreLayout(p, axles, cls) {
  const diameter = TYRE_DIAMETER_M[cls], tyreWidth = TYRE_WIDTH_M[cls];
  const dx = diameter / (2 * p.length), dz = Math.min(0.25, diameter / (2 * p.height)), w = tyreWidth / p.width;
  const centre = clamp(p.halfTrack ?? 0.5 - 0.03 - w / 2, 0.2, 0.5 - w / 2);
  return axles.flatMap(x => [-1, 1].map(side => ({
    x, y: side * centre, radiusX: Math.min(dx, 0.55 - Math.abs(x)), radiusZ: dz, width: w,
    part: axles.length === 2 ? wheelCornerPart(x === axles[1], side) : UNTRACKED_WHEEL_PART,
  })));
}

export function drawTyres(b, layout, detailed, distantSections) {
  for (const { x, y, radiusX, radiusZ, width, part } of layout) {
    if (distantSections) b.wheel(x, y, radiusX, radiusZ, width, TYRE, part, { sections: distantSections, beveled: false });
    else roadWheel(b, x, y, radiusX, radiusZ, width, detailed, part);
    if (detailed) b.ellipsoid([x, y + Math.sign(y) * (width / 2 - 0.009), radiusZ],
      [radiusX * 0.58, 0.014, radiusZ * 0.58], TRIM, part, { sections: 10, rings: 4 });
  }
}

function tyres(b, p, axles, cls, detailed, { distantSections = 0 } = {}) {
  drawTyres(b, tyreLayout(p, axles, cls), detailed, distantSections);
}

export const CLASS_CAR_TYRES = tyreLayout(LEGACY_BODY.car, [-0.31, 0.31], "car");

export function addClassDistanceTyres(b, cls, axles) {
  const layout = LEGACY_BODY[cls];
  tyres(b, layout, axles ?? [layout.axleRear, layout.axleFront], cls, false, { distantSections: 10 });
}

// Markings on both sides of the body, offset slightly to clear the outer panels.
function sideBand(b, x0, x1, z0, z1, color, half = 0.5, wells) {
  const target = wells ? new TemplateBuilder() : b;
  for (const side of [-1, 1]) {
    const y = side * (half + STRIPE);
    const face = [[x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0]];
    target.face(side > 0 ? face : face.reverse(), color, 0);
  }
  if (wells) for (const value of trimCarWheelWells(target.data, wells)) b.data.push(value);
}

// Roof light bar: two banks of lenses, right and left (the shader's parts 16 and 15 light them while the vehicle answers a
// call). Sizes are styling (a 1.2 m bar is about a quarter of a car).
function lightBar(b, x, z0, z1, length, width = 0.34, colors = [BAR_RED, BAR_BLUE]) {
  b.roundedBox([x - length / 2, -width, z0], [x + length / 2, 0, z1], colors[0], 16, { radius: 0.018 });
  b.roundedBox([x - length / 2, 0, z0], [x + length / 2, width, z1], colors[1], 15, { radius: 0.018 });
}

// CCW plan-view contour with rounded shoulders. The end drops produce a sloped bonnet or boot
// while the middle stays near the beltline. Each section uses the same corner order.
function contour(x0, x1, width, z, { radius = 0.12, rearDrop = 0, frontDrop = 0, sections = 2 } = {}) {
  const cornerX = Math.min(radius, (x1 - x0) * 0.44), cornerY = Math.min(width * 0.62, 1.7 * radius);
  const corners = [[x1 - cornerX, -width + cornerY], [x1 - cornerX, width - cornerY],
    [x0 + cornerX, width - cornerY], [x0 + cornerX, -width + cornerY]];
  const mid = (x0 + x1) / 2;
  return corners.flatMap(([cx, cy], corner) => Array.from({ length: sections + 1 }, (_, i) => {
    const angle = (corner + i / sections - 1) * Math.PI / 2;
    const x = cx + cornerX * Math.cos(angle), y = cy + cornerY * Math.sin(angle);
    const distance = (x - mid) / (x1 - mid);
    return [x, y, z - distance * distance * (x < mid ? rearDrop : frontDrop)];
  }));
}

function mirrors(b, x, y, z, { overhang = 0.06, color = DARK, part = 0 } = {}) {
  for (const side of [-1, 1]) {
    b.tube([x, side * y, z - 0.018], [x - 0.014, side * (y + overhang), z], 0.012, GLASS);
    b.ellipsoid([x - 0.014, side * (y + overhang), z], [0.038, 0.044, 0.033], color, part);
  }
}

// --- cars ------------------------------------------------------------------------------------------------------------
// A formed shoulder shell and separate glazed cabin. Returns the cabin extent for markings.
function carShell(b, p, detailed, { top = 0.93, noseCut = 0.11, taper = [0.08, 0.13], belt = 0.56, bonnet = 0.09, nativeTyres } = {}) {
  const f = p.axleFront, r = p.axleRear;
  const x0 = Math.max(-0.46, r - 0.02), x1 = Math.min(0.42, f - noseCut);
  const shell = [
    contour(-0.462, 0.448, 0.434, 0.13),
    contour(-0.5, 0.5, 0.486, 0.22),
    contour(-0.493, 0.494, 0.5, 0.37, { rearDrop: 0.015, frontDrop: 0.03 }),
    contour(-0.476, 0.479, 0.484, belt - 0.075, { rearDrop: 0.025, frontDrop: bonnet * 0.7 }),
    contour(-0.462, 0.456, 0.451, belt, { rearDrop: 0.06, frontDrop: bonnet }),
  ];
  const stockTyres = tyreLayout(p, [r, f], "car");
  const wells = carWheelWells(nativeTyres ?? stockTyres, detailed, shell.at(-1));
  addCarShellWithWheelWells(b, shell, wells);
  const cabinBottom = contour(x0, x1, 0.449, belt - 0.035, { radius: 0.09 });
  const cabinTop = contour(x0 + taper[0], x1 - taper[1], 0.363, top - 0.025, { radius: 0.06 });
  addCarGlazing(b, [cabinBottom, contour(x0 + taper[0] * 0.56, x1 - taper[1] * 0.52, 0.415,
    belt + (top - belt) * 0.66, { radius: 0.08 }), cabinTop]);
  const roofBase = cabinTop.map(([x, y, z]) => [x, y, z - 0.004]);
  b.loft([roofBase, contour(x0 + taper[0] + 0.012, x1 - taper[1] - 0.012, 0.36, top + 0.016, { radius: 0.06 }),
    contour(x0 + taper[0] + 0.033, x1 - taper[1] - 0.026, 0.316, top + 0.04, { radius: 0.05 })], "#ffffff", 1);
  lamps(b, 0.5, -0.5, 0.34, 0.43);
  if (!nativeTyres) drawTyres(b, stockTyres, detailed);
  b.roundedBox([0.447, -0.229, 0.203], [0.498, 0.229, 0.285], "#292d2e", 0, { radius: 0.024 });
  if (detailed) {
    mirrors(b, x1 - 0.063, 0.422, belt + 0.066, { color: "#ffffff", part: 1 });
    const doors = new TemplateBuilder();
    addCarDoors(doors, shell, cabinBottom);
    for (const value of trimCarWheelWells(doors.data, wells)) b.data.push(value);
  }
  return { x0, x1, top, mid: (x0 + x1) / 2, wells };
}

function sedan(p, detailed, nativeTyres) {
  const b = new TemplateBuilder();
  carShell(b, p, detailed, { nativeTyres });
  return b.result();
}

// SUV: higher roofline carried further back, shorter bonnet, squarer glasshouse.
function suv(p, detailed, nativeTyres) {
  const b = new TemplateBuilder();
  const { x0, x1 } = carShell(b, p, detailed, { top: 0.95, noseCut: 0.043, taper: [0.043, 0.08], belt: 0.63, bonnet: 0.073, nativeTyres });
  if (detailed) {
    for (const side of [-1, 1]) b.tube([x0 + 0.1, side * 0.285, 0.989], [x1 - 0.12, side * 0.285, 0.989], 0.009, TRIM);
  }
  return b.result();
}

// Taxi: low roof so the roof sign sits inside the unit box, a yellow beltline on both sides.
function taxi(p, detailed, nativeTyres) {
  const b = new TemplateBuilder();
  const { mid, top, wells } = carShell(b, p, detailed, { top: 0.88, nativeTyres });
  sideBand(b, p.axleRear - 0.12, p.axleFront + 0.12, 0.3, 0.37, SIGN_YELLOW, 0.5, wells);
  b.roundedBox([mid - 0.07, -0.13, top + 0.04], [mid + 0.07, 0.13, 0.997], SIGN_YELLOW, 0, { radius: 0.03 });
  b.roundedBox([mid - 0.05, -0.15, top + 0.032], [mid + 0.05, 0.15, top + 0.049], DARK);
  return b.result();
}

function police(p, detailed, nativeTyres) {
  const b = new TemplateBuilder();
  const { mid, top, wells } = carShell(b, p, detailed, { top: 0.9, nativeTyres });
  sideBand(b, p.axleRear - 0.12, p.axleFront + 0.12, 0.27, 0.38, STRIPE_BLUE, 0.5, wells);
  lightBar(b, mid, top + 0.04, 0.99, 0.16);
  return b.result();
}

// Van trim follows the same tapered end planes as the painted shell.
function vanRearPanel(b, rows, right, left, low, high, color, depth) {
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], c = rows[i];
    const bottom = Math.max(low, a.z), top = Math.min(high, c.z);
    if (bottom >= top) continue;
    const edge = (y, z) => {
      const t = (z - a.z) / (c.z - a.z);
      return [a.rear + (c.rear - a.rear) * t - depth, y, z];
    };
    b.face([edge(right, bottom), edge(right, top), edge(left, top), edge(left, bottom)], color, 0);
  }
}

function buildVan(p, detailed, { rescue = false, distant = false, nativeTyres } = {}) {
  const b = new TemplateBuilder();
  const f = p.axleFront;
  const brow = Math.min(0.31, f - 0.022), roof = rescue ? 0.922 : 0.997;
  const belt = 0.552, header = roof - 0.105;
  const sections = distant ? 1 : 2;
  const rows = [
    [0.124, -0.471, 0.454, 0.436, 0.061],
    [distant && rescue ? 0.321 : 0.232, -0.494, 0.499, 0.483, 0.059],
    [0.365, -0.500, 0.500, 0.498, 0.066],
    ...(!distant ? [[0.454, -0.497, 0.477, 0.495, 0.065]] : []),
    [belt, -0.491, 0.411, 0.485, 0.064],
    [header, -0.466, brow + 0.022, 0.445, 0.064],
    [roof - 0.035, -0.436, brow - 0.004, 0.393, 0.059],
    [roof, -0.408, brow - 0.027, 0.308, 0.057],
  ].map(([z, rear, front, half, radius]) => ({ z, rear, front, half, radius }));
  const rings = rows.map(({ rear, front, half, z, radius }) => contour(rear, front, half, z, { radius, sections }));
  const wheels = nativeTyres ?? tyreLayout(p, [p.axleRear, f], "car");
  const wells = carWheelWells(wheels, detailed, rings[rows.findIndex(row => row.z === belt)], distant ? 5 : undefined);
  const sideMaterial = (band, edge) => {
    if (rows[band].z === belt && edge === sections) return [GLASS, 0];
    if (band === 0) return [DARK, 0];
    if (distant && rescue && band === 1) return [BAR_RED, 0];
  };
  if (distant) {
    b.loft(rings, "#ffffff", 1, { sideMaterial });
    b.data = trimCarWheelWells(b.data, wells);
  } else addCarShellWithWheelWells(b, rings, wells, sideMaterial);

  const cab = clamp(f - 0.18, 0.08, 0.16);
  const trim = new TemplateBuilder();
  for (const side of [-1, 1]) {
    const panel = (from, to, low, high, color, depth = 0.002) => bodySidePanel(b, rows, side, from, to, low, high, color, depth);
    for (const [rear, front] of [...(rescue ? [] : [[-0.397, -0.239]]), [-0.222, cab - 0.023], [cab + 0.006, 0.389]]) {
      if (!distant) panel(rear - 0.006, front + 0.006, belt + 0.007, header - 0.009, WINDOW_FRAME);
      panel(rear, front, belt + 0.019, header - 0.021, GLASS, 0.004);
    }
    if (rescue && !distant) bodySidePanel(trim, rows, side, -0.439, 0.448, 0.337, 0.398, BAR_RED, 0.004);
    if (detailed) {
      panel(-0.383, -0.244, 0.506, 0.521, DARK);
      panel(-0.373, -0.249, 0.509, 0.515, TRIM, 0.005);
      for (const x of [-0.226, cab - 0.006]) {
        bodySidePanel(trim, rows, side, x, x + 0.003, 0.249, header - 0.005, "#626c70");
      }
      for (const x of [cab - 0.054, cab + 0.026]) {
        b.ellipsoid([x, side * 0.495, 0.513], [0.020, 0.012, 0.009], DARK, 0, { sections: 8, rings: 4 });
      }
    }
    if (!distant) {
      const lens = { sections: 8, rings: 4 };
      b.ellipsoid([0.492, side * 0.308, 0.350], [0.019, 0.077, 0.041], DARK, 0, lens);
      b.ellipsoid([0.500, side * 0.308, 0.351], [0.015, 0.064, 0.032], "#ffffff", 3, lens);
      b.ellipsoid([0.455, side * 0.468, 0.348], [0.027, 0.015, 0.020], "#ffffff", 4, lens);
      b.ellipsoid([-0.493, side * 0.328, 0.408], [0.018, 0.037, 0.086], DARK, 0, lens);
      b.ellipsoid([-0.503, side * 0.328, 0.410], [0.015, 0.027, 0.076], "#ffffff", 2, lens);
    }
  }
  for (const value of trimCarWheelWells(trim.data, wells)) b.data.push(value);
  for (const [right, left] of [[-0.317, -0.019], [0.019, 0.317]]) {
    if (!distant) vanRearPanel(b, rows, right - 0.01, left + 0.01, 0.554, header - 0.003, WINDOW_FRAME, 0.002);
    vanRearPanel(b, rows, right, left, 0.568, header - 0.016, GLASS, 0.004);
  }
  if (rescue && !distant) vanRearPanel(b, rows, -0.344, 0.344, 0.337, 0.398, BAR_RED, 0.004);
  if (!distant) {
    b.roundedBox([0.479, -0.226, 0.283], [0.502, 0.226, 0.352], DARK, 0, { radius: 0.018 });
    b.roundedBox([0.464, -0.261, 0.193], [0.507, 0.261, 0.247], DARK, 0, { radius: 0.016 });
    vanRearPanel(b, rows, -0.002, 0.002, 0.245, header + 0.044, DARK, 0.006);
    if (detailed) mirrors(b, f - 0.071, 0.448, 0.625, { overhang: 0.059, color: "#ffffff", part: 1 });
  }
  if (rescue) {
    if (distant) {
      for (const [y, color] of [[-0.108, BAR_RED], [0.108, BAR_RED]]) {
        b.loft([[[0.071, y - 0.108, 0.915], [0.174, y - 0.108, 0.915], [0.174, y + 0.108, 0.915], [0.071, y + 0.108, 0.915]],
          [[0.080, y - 0.104, 0.986], [0.164, y - 0.104, 0.986], [0.164, y + 0.104, 0.986], [0.080, y + 0.104, 0.986]]],
        color, y > 0 ? 15 : 16, { capBottom: false });
      }
    } else lightBar(b, 0.122, 0.913, 0.99, 0.116, 0.226, [BAR_RED, BAR_RED]);
  }
  if (!nativeTyres) drawTyres(b, wheels, detailed, distant ? 8 : undefined);
  return b.result();
}

const van = (p, detailed, nativeTyres) => buildVan(p, detailed, { nativeTyres });
const ambulance = (p, detailed, nativeTyres) => buildVan(p, detailed, { rescue: true, nativeTyres });

export function buildDistanceVans() {
  return { van: buildVan(variantLayout("car.van"), false, { distant: true }),
    ambulance: buildVan(variantLayout("car.ambulance"), false, { distant: true, rescue: true }) };
}

// Light truck: short cab ahead of an open bed with low side boards.
function lightTruck(p, detailed) {
  const b = new TemplateBuilder();
  const f = p.axleFront;
  const cab = Math.max(-0.1, f - 0.28);
  b.loft([contour(cab, 0.471, 0.448, 0.145, { radius: 0.077 }),
    contour(cab - 0.02, 0.5, 0.491, 0.38, { radius: 0.078 }),
    contour(cab - 0.014, 0.486, 0.467, 0.55, { radius: 0.066 }),
    contour(cab + 0.01, 0.432, 0.423, 0.865, { radius: 0.050 }),
    contour(cab + 0.042, 0.393, 0.382, 0.93, { radius: 0.048 })], "#ffffff", 1);
  b.face([[0.488, -0.382, 0.545], [0.488, 0.382, 0.545],
    [0.435, 0.341, 0.856], [0.435, -0.341, 0.856]], GLASS, 0);
  sideBand(b, cab + 0.06, 0.415, 0.58, 0.83, GLASS, 0.453);
  b.roundedBox([-0.5, -0.495, 0.26], [cab - 0.01, 0.495, 0.36], DARK, 0, { radius: 0.03 });
  for (const side of [-1, 1]) {
    b.roundedBox([-0.5, Math.min(side * 0.452, side * 0.5), 0.36],
      [cab - 0.01, Math.max(side * 0.452, side * 0.5), 0.6], "#cfd3d1", 0, { radius: 0.017 });
  }
  b.roundedBox([-0.5, -0.45, 0.36], [-0.45, 0.45, 0.6], "#cfd3d1", 0, { radius: 0.018 });
  lamps(b, 0.5, -0.5, 0.3, 0.4);
  tyres(b, p, [p.axleRear, f], "car", detailed);
  b.roundedBox([0.468, -0.21, 0.20], [0.501, 0.21, 0.27], DARK, 0, { radius: 0.016 });
  if (detailed) {
    mirrors(b, 0.4, 0.441, 0.635, { overhang: 0.083 });
    sideBand(b, -0.45, cab - 0.035, 0.44, 0.455, TRIM, 0.503);
  }
  return b.result();
}

// --- two-wheelers ----------------------------------------------------------------------------------------------------
// Curved mudguards sit over the lower wheel sets. The fork forks either side of each visible hub.
function fender(b, x, radius, z, half, color) {
  for (let i = 0; i < 8; i++) {
    const point = (index, side) => {
      const angle = (24 + index * 16.5) * Math.PI / 180;
      return [x + Math.cos(angle) * radius, side * half, z + Math.sin(angle) * z * 1.12];
    };
    const span = [point(i, -1), point(i + 1, -1), point(i + 1, 1), point(i, 1)];
    b.face(span.slice().reverse(), color, 1);
    b.face(span, color, 1);
  }
}

function seatedRider(b, x, handX, detailed, cycle, sport = false) {
  const jacket = cycle ? "#526267" : "#586a72", trousers = cycle ? "#9c8c70" : "#303943";
  const hips = [x, 0, cycle ? 0.57 : 0.563];
  const bodyLean = sport ? 0.133 : cycle ? 0.079 : 0.044;
  const shoulders = [x + bodyLean, 0, sport ? 0.766 : 0.785];
  b.ellipsoid([x + bodyLean * 0.48, 0, 0.675], [0.105 + bodyLean * 0.25, 0.254, 0.133], jacket, 0, { sections: 9, rings: 5 });
  const helmet = [x + bodyLean + 0.014, 0, 0.914];
  b.ellipsoid(helmet, [0.081, 0.191, 0.086], cycle ? "#676b54" : "#deded4", 0, { sections: 10, rings: 5 });
  b.ellipsoid([helmet[0] + 0.053, 0, 0.9], [0.04, 0.146, 0.045], cycle ? "#d4ad88" : "#343c3e", 0, { sections: 8, rings: 4 });
  const draw = (a, c, radius, color, endRadius) => b.tube(a, c, radius, color, 0, { endRadius, sections: 6 });
  for (const side of [-1, 1]) {
    const elbow = [x + bodyLean + 0.041, side * 0.289, 0.674];
    const wrist = [handX, side * (cycle ? 0.235 : 0.315), 0.635];
    const knee = [x + (sport ? 0.108 : 0.117), side * 0.241, cycle ? 0.328 : 0.433];
    const foot = [x + 0.086, side * 0.162, cycle ? 0.215 : 0.291];
    draw([shoulders[0], side * 0.20, shoulders[2]], elbow, 0.043, jacket, 0.036);
    draw(elbow, wrist, 0.036, jacket, 0.029);
    draw([hips[0], side * 0.156, hips[2]], knee, 0.056, trousers, 0.043);
    draw(knee, foot, 0.043, trousers, 0.028);
    if (detailed) b.ellipsoid([foot[0] + 0.023, foot[1], foot[2]], [0.041, 0.068, 0.022], DARK, 0, { sections: 8, rings: 4 });
  }
}

function bike(p, detailed, rider, kind) {
  const b = new TemplateBuilder();
  const f = p.axleFront, r = p.axleRear, mid = (f + r) / 2;
  const stepThrough = kind === "scooter" || kind === "e_scooter", electric = kind === "e_scooter";
  const heavy = kind === "heavy";
  const wheelR = stepThrough ? 0.176 : 0.205, handX = f - (heavy ? 0.124 : 0.137);
  for (const x of [r, f]) {
    roadWheel(b, x, 0, stepThrough ? 0.102 : 0.116, wheelR, stepThrough ? 0.177 : 0.124, detailed);
    if (detailed) b.ellipsoid([x, 0, wheelR], [0.054, 0.096, 0.089], TRIM, 0, { sections: 10, rings: 4 });
  }
  fender(b, f, stepThrough ? 0.106 : 0.121, wheelR, 0.123, "#ffffff");
  b.tube([handX, 0, 0.596], [f, 0, wheelR], 0.033, TRIM, 0, { endRadius: 0.021, sections: 8 });
  b.tube([handX - 0.010, -0.35, 0.633], [handX - 0.010, 0.35, 0.633], 0.017, DARK, 0, { sections: 7 });
  if (stepThrough) {
    const batteryTrim = electric ? "#388778" : "#3b4445";
    b.ellipsoid([r + 0.074, 0, electric ? 0.407 : 0.383], [0.176, electric ? 0.225 : 0.203, 0.179], "#ffffff", 1);
    b.loft([contour(r - 0.007, f - 0.047, 0.105, 0.234, { radius: 0.07 }),
      contour(r - 0.027, f - 0.037, 0.169, 0.28, { radius: 0.08 }),
      contour(r + 0.037, f - 0.06, 0.16, 0.311, { radius: 0.07 })], DARK);
    b.ellipsoid([f - 0.105, 0, 0.438], [electric ? 0.126 : 0.107, 0.187, 0.208], "#ffffff", 1);
    b.ellipsoid([f - 0.058, 0, 0.593], [0.084, 0.174, 0.074], "#ffffff", 1);
    b.ellipsoid([r + 0.118, 0, 0.55], [0.162, 0.17, 0.048], DARK);
    b.ellipsoid([r + 0.04, 0, 0.297], [0.106, 0.204, 0.059], batteryTrim);
  } else if (heavy) {
    b.ellipsoid([f - 0.077, 0, 0.448], [0.164, 0.244, 0.191], "#ffffff", 1);
    b.ellipsoid([f - 0.108, 0, 0.659], [0.079, 0.172, 0.081], GLASS, 0);
    b.ellipsoid([mid + 0.02, 0, 0.538], [0.152, 0.207, 0.131], "#ffffff", 1);
    b.ellipsoid([r + 0.083, 0, 0.453], [0.173, 0.168, 0.08], "#ffffff", 1);
    b.ellipsoid([r + 0.136, 0, 0.536], [0.105, 0.157, 0.041], DARK);
    b.tube([mid - 0.015, 0.139, 0.222], [r - 0.05, 0.232, 0.195], 0.037, TRIM, 0, { endRadius: 0.042, sections: 8 });
  } else {
    b.ellipsoid([r + 0.087, 0, 0.447], [0.181, 0.162, 0.084], "#ffffff", 1);
    b.ellipsoid([r + 0.119, 0, 0.517], [0.158, 0.143, 0.035], DARK);
    b.ellipsoid([mid + 0.069, 0, 0.346], [0.129, 0.137, 0.114], TRIM);
    b.ellipsoid([f - 0.116, 0, 0.487], [0.107, 0.146, 0.137], "#ffffff", 1);
    b.tube([r + 0.068, -0.156, 0.222], [mid + 0.063, -0.156, 0.254], 0.026, TRIM, 0, { endRadius: 0.02, sections: 8 });
    b.tube([r + 0.09, 0, 0.437], [f - 0.12, 0, 0.484], 0.04, DARK);
  }
  if (rider) seatedRider(b, r + 0.142, handX, detailed, false, heavy);
  b.ellipsoid([0.475, 0, 0.44], [0.025, 0.095, 0.037], "#ffffff", 3, { sections: 8, rings: 4 });
  b.ellipsoid([-0.477, 0, 0.451], [0.027, 0.112, 0.025], "#ffffff", 2, { sections: 8, rings: 4 });
  for (const side of [-1, 1]) {
    b.ellipsoid([-0.469, side * 0.145, 0.442], [0.022, 0.037, 0.022], "#ffffff", 4, { sections: 8, rings: 4 });
    b.ellipsoid([0.462, side * 0.128, 0.44], [0.022, 0.042, 0.022], "#ffffff", 4, { sections: 8, rings: 4 });
  }
  if (detailed) {
    for (const side of [-1, 1]) {
      b.tube([handX, side * 0.263, 0.636], [handX - 0.028, side * 0.381, 0.746], 0.01, DARK);
      b.ellipsoid([handX - 0.028, side * 0.398, 0.751], [0.027, 0.054, 0.023], DARK, 0, { sections: 8, rings: 4 });
    }
  }
  return b.result();
}

export function addPedalWheel(b, x, height, { detailed = false, electric = false, distant = false } = {}) {
  const sections = distant ? 10 : detailed ? 20 : 12;
  const bead = electric ? 0.037 : 0.025;
  const radius = 0.194;
  const crossSection = [[0.79, -bead * 0.6], [0.89, -bead], [0.99, -bead * 0.55],
    [0.99, bead * 0.55], [0.89, bead], [0.79, bead * 0.6]];
  function at(angle, radial, y) {
    return [x + radius * Math.cos(angle) * radial, y, height * (1 + Math.sin(angle) * radial)];
  }
  for (let i = 0; i < sections; i++) {
    const theta = i * 2 * Math.PI / sections, nextTheta = (i + 1) * 2 * Math.PI / sections;
    for (let edge = 0; edge < crossSection.length; edge++) {
      const point = (angle, index) => at(angle, ...crossSection[index % crossSection.length]);
      b.face([point(theta, edge), point(theta, edge + 1), point(nextTheta, edge + 1), point(nextTheta, edge)],
        edge === crossSection.length - 1 ? TRIM : TYRE, 0);
    }
    if (!distant && (detailed || i % 3 === 0)) {
      const flange = (i % 2 === 0 ? -bead : bead) * 0.73;
      b.tube([x, flange, height], at(theta + Math.PI / 8, 0.79, flange * 0.32), detailed ? 0.003 : 0.0045,
        "#a4a9a9", 0, { sections: 4 });
    }
  }
  b.ellipsoid([x, 0, height], [0.024, bead * 1.4, 0.025], TRIM, 0, { sections: 7, rings: 3 });
}

function pedalCycle(p, detailed, electric) {
  const b = new TemplateBuilder();
  const f = p.axleFront, r = p.axleRear, mid = (f + r) / 2, wheelR = 0.201;
  const crank = [mid - 0.046, 0, 0.267], saddle = [mid - 0.12, 0, 0.564];
  const steering = [f - 0.084, 0, 0.526], bar = [f - 0.088, 0, 0.634];
  const colour = "#ffffff", accent = electric ? "#328b79" : "#68755a";
  const tube = (a, c, radius, color, part = 0) => b.tube(a, c, radius, color, part, { sections: 7 });
  for (const x of [f, r]) addPedalWheel(b, x, wheelR, { detailed, electric });
  fender(b, f, 0.201, wheelR, 0.055, accent);
  fender(b, r, 0.203, wheelR, 0.063, accent);
  tube([r, 0, wheelR], crank, 0.018, colour, 1);
  tube([r, 0, wheelR], saddle, 0.016, colour, 1);
  tube(crank, saddle, 0.026, colour, 1);
  tube(crank, steering, 0.026, colour, 1);
  if (!electric) tube([saddle[0], 0, 0.464], [steering[0], 0, 0.468], 0.021, colour, 1);
  tube(steering, [f, 0, wheelR], 0.025, colour, 1);
  tube(steering, bar, 0.026, TRIM);
  tube([bar[0] + 0.015, -0.3, bar[2]], [bar[0] + 0.015, 0.3, bar[2]], 0.015, DARK);
  b.ellipsoid([saddle[0], 0, saddle[2]], [0.072, 0.133, 0.023], DARK, 0, { sections: 10, rings: 4 });
  if (electric) {
    tube([crank[0] + 0.045, 0, crank[2] + 0.033], [steering[0] - 0.044, 0, steering[2] - 0.057], 0.048, accent);
    b.ellipsoid([r, 0, wheelR], [0.054, 0.077, 0.057], DARK);
  } else if (detailed) {
    const basketX = Math.min(f + 0.07, 0.424);
    const base = roundedRectangle(basketX - 0.054, -0.078, basketX + 0.054, 0.078, 0.527, 0.018, 2);
    const rim = roundedRectangle(basketX - 0.079, -0.114, basketX + 0.079, 0.114, 0.635, 0.028, 2);
    base.forEach((point, index) => {
      const next = (index + 1) % base.length;
      tube(point, base[next], 0.005, TRIM);
      tube(rim[index], rim[next], 0.006, TRIM);
      tube(point, rim[index], 0.0035, TRIM);
    });
    for (const y of [-0.047, 0, 0.047]) {
      tube([basketX - 0.054, y, 0.527], [basketX + 0.054, y, 0.527], 0.0035, TRIM);
    }
    tube(steering, [basketX - 0.018, 0, 0.520], 0.012, DARK);
  }
  seatedRider(b, saddle[0] + 0.005, bar[0] + 0.015, detailed, true);
  const lamp = pedalHeadlamp(f);
  tube([f - 0.065, 0, lamp[2]], lamp, 0.014, DARK);
  b.ellipsoid(lamp, [0.023, 0.046, 0.024], "#ffffff", 3, { sections: 8, rings: 4 });
  return b.result();
}

const pedalHeadlamp = axleFront => [axleFront - 0.019, 0, 0.493];

// --- buses and trucks ------------------------------------------------------------------------------------------------
const CAB_M = 2.2; // styling: cab length of a rigid truck

function cabLength(p) {
  return clamp(CAB_M / p.length, 0.12, 0.3);
}

// The curved windscreen wraps into the side glass at the nose.
function frontGlazing(b, lower, upper, width, wrap = 0.039, color = GLASS) {
  const edge = (row, fraction) => [row[0] - wrap * fraction * fraction, width * fraction, row[1]];
  for (let i = 0; i < 6; i++) {
    const left = -1 + i / 3, right = left + 1 / 3;
    b.face([edge(lower, left), edge(lower, right), edge(upper, right), edge(upper, left)], color, 0);
  }
}

export function addCommercialCab(b, x0, height, detailed) {
  b.loft([contour(x0 + 0.012, 0.468, 0.454, 0.115, { radius: 0.034 }),
    contour(x0, 0.5, 0.491, 0.286, { radius: 0.042 }),
    contour(x0, 0.492, 0.475, 0.493, { radius: 0.044 }),
    contour(x0 + 0.007, 0.469, 0.449, height - 0.057, { radius: 0.044 }),
    contour(x0 + 0.025, 0.443, 0.402, height, { radius: 0.042 })], "#ffffff", 1);
  frontGlazing(b, [0.498, 0.479], [0.475, height - 0.058], 0.408, 0.003);
  const rearGlass = x0 + (0.5 - x0) * 0.17;
  for (const side of [-1, 1]) {
    const window = [[rearGlass, side * 0.477, 0.522], [0.443, side * 0.481, 0.50],
      [0.429, side * 0.457, height - 0.092], [rearGlass + 0.003, side * 0.457, height - 0.092]];
    b.face(side > 0 ? window.reverse() : window, GLASS, 0);
  }
  b.roundedBox([0.465, -0.265, 0.231], [0.502, 0.265, 0.365], DARK, 0, { radius: 0.018 });
  if (detailed) {
    mirrors(b, 0.432, 0.461, 0.606, { overhang: 0.067 });
    b.roundedBox([0.49, -0.217, 0.312], [0.504, 0.217, 0.324], TRIM, 0, { radius: 0.006 });
    b.roundedBox([0.49, -0.217, 0.267], [0.504, 0.217, 0.279], TRIM, 0, { radius: 0.006 });
  }
}

export function addRigidTruckLights(b) {
  const lens = { sections: 10, rings: 4 };
  b.roundedBox([-0.499, -0.43, 0.208], [-0.464, 0.43, 0.286], DARK, 0, { radius: 0.013 });
  for (const side of [-1, 1]) {
    b.ellipsoid([0.493, side * 0.367, 0.26], [0.014, 0.061, 0.032], "#ffffff", 3, lens);
    b.ellipsoid([-0.499, side * 0.371, 0.26], [0.009, 0.05, 0.023], "#ffffff", 2, lens);
    b.ellipsoid([0.461, side * 0.485, 0.307], [0.017, 0.012, 0.016], "#ffffff", 4, lens);
    b.ellipsoid([-0.478, side * 0.431, 0.26], [0.015, 0.008, 0.016], "#ffffff", 4, lens);
  }
}

function cargoShell(b, x0, x1, z0, top, color, { cap = 0.049, half = 0.5, ribs = 0 } = {}) {
  const wall = [contour(x0 + 0.012, x1 - 0.012, half - 0.023, z0, { radius: 0.022 }),
    contour(x0, x1, half, z0 + 0.046, { radius: 0.032 })];
  const pitch = (top - z0 - cap - 0.15) / (ribs + 1);
  for (let rib = 1; rib <= ribs; rib++) {
    const height = z0 + 0.08 + pitch * rib;
    for (const [rise, depth] of [[-0.022, 0], [-0.009, 0.006], [0.004, 0.010], [0.020, 0]]) {
      wall.push(contour(x0, x1, half + depth, height + rise, { radius: 0.032 + depth }));
    }
  }
  wall.push(contour(x0, x1, half, top - cap, { radius: 0.034 }),
    contour(x0 + 0.034, x1 - 0.032, half - 0.05, top, { radius: 0.053 }));
  b.loft(wall, color);
}

export function addTruckSideGuards(b, rear, front) {
  if (front - rear < 0.085) return;
  for (const side of [-1, 1]) {
    const y = side * 0.483;
    for (const z of [0.189, 0.236]) {
      b.tube([rear + 0.011, y, z], [front - 0.011, y, z], 0.013, "#c24c33", 0, { sections: 8 });
      for (const x of [rear + 0.011, front - 0.011]) {
        b.ellipsoid([x, y, z], [0.011, 0.013, 0.013], "#c24c33", 0, { sections: 8, rings: 4 });
      }
    }
    for (const x of [rear + 0.026, front - 0.026]) {
      b.tube([x, side * 0.472, 0.183], [x, side * 0.472, 0.247], 0.012, DARK, 0, { sections: 6 });
    }
  }
}

function rigidTruck(p, detailed) {
  const b = new TemplateBuilder();
  const x0 = 0.5 - cabLength(p);
  addCommercialCab(b, x0, 0.78, detailed);
  addRigidTruckLights(b);
  addTrailerCargo(b, -0.481, x0 - 0.02, 0.16, 1.0, detailed, { verticalRibs: true });
  tyres(b, p, [p.axleRear, p.axleFront], "heavy_vehicle", detailed);
  if (detailed) {
    const clearance = TYRE_DIAMETER_M.heavy_vehicle / (2 * p.length) + 0.018;
    addTruckSideGuards(b, p.axleRear + clearance, Math.min(x0 - 0.02, p.axleFront - clearance));
  }
  return b.result();
}

// Shared cab for other vocational bodies with their existing lamp positions.
function truckCab(b, p, detailed) {
  const x0 = 0.5 - cabLength(p);
  addCommercialCab(b, x0, 0.78, detailed);
  lamps(b, 0.5, -0.5, 0.22, 0.3, 0.36);
  return x0;
}

// Garbage truck: compactor body with a rounded top and a rear hopper, in its own fixed colour.
function garbageTruck(p, detailed) {
  const b = new TemplateBuilder();
  const x0 = truckCab(b, p, detailed);
  b.loft([contour(-0.492, x0 - 0.014, 0.375, 0.192, { radius: 0.055 }),
    contour(-0.475, x0 - 0.016, 0.463, 0.31, { radius: 0.075 }),
    contour(-0.443, x0 - 0.023, 0.496, 0.611, { radius: 0.069 }),
    contour(-0.426, x0 - 0.036, 0.429, 0.815, { radius: 0.064 }),
    contour(-0.385, x0 - 0.064, 0.305, 0.927, { radius: 0.05 })], "#c89a38");
  b.roundedBox([-0.5, -0.404, 0.208], [-0.363, 0.404, 0.462], DARK, 0, { radius: 0.045 });
  b.ellipsoid([x0 - 0.065, 0, 0.913], [0.028, 0.074, 0.033], AMBER, 15);
  tyres(b, p, [p.axleRear, p.axleFront], "heavy_vehicle", detailed);
  if (detailed) {
    for (const side of [-1, 1]) {
      b.tube([-0.481, side * 0.409, 0.359], [-0.392, side * 0.369, 0.797], 0.019, "#71582f", 0, { endRadius: 0.016 });
      b.tube([-0.362, side * 0.491, 0.55], [x0 - 0.083, side * 0.491, 0.55], 0.013, "#e2b34f");
    }
  }
  return b.result();
}

// Fire engine: red body behind a tinted cab, roof light bar, ladder on top, white side stripe.
function fireEngine(p, detailed) {
  const b = new TemplateBuilder();
  const x0 = truckCab(b, p, detailed);
  cargoShell(b, -0.5, x0 - 0.02, 0.16, 0.8, "#c4281f");
  const ladderRear = -0.451, ladderFront = x0 - 0.065, ladderHeight = 0.842;
  for (const y of [-0.16, 0.16]) {
    b.tube([ladderRear, y, ladderHeight], [ladderFront, y, ladderHeight], 0.020, "#c9ccce", 0, { sections: 8 });
    for (const x of [ladderRear + 0.06, ladderFront - 0.06]) {
      b.tube([x, y, 0.79], [x, y, ladderHeight], 0.016, TRIM, 0, { sections: 6 });
    }
  }
  const rungs = detailed ? 9 : 6;
  for (let i = 1; i <= rungs; ++i) {
    const x = ladderRear + (ladderFront - ladderRear) * i / (rungs + 1);
    b.tube([x, -0.16, ladderHeight], [x, 0.16, ladderHeight], 0.010, "#c9ccce", 0, { sections: 6 });
  }
  lightBar(b, x0 + 0.04, 0.78, 0.84, 0.05, 0.3, [BAR_RED, BAR_RED]);
  sideBand(b, -0.468, x0 - 0.052, 0.5, 0.56, "#f1f1ec");
  tyres(b, p, [p.axleRear, p.axleFront], "heavy_vehicle", detailed);
  if (detailed) {
    const lockerRear = -0.446, lockerPitch = (x0 - 0.073 - lockerRear) / 3;
    for (const side of [-1, 1]) {
      for (let i = 0; i < 3; ++i) {
        const rear = lockerRear + i * lockerPitch, front = rear + lockerPitch - 0.011;
        const panel = roundedRectangle(rear, 0.287, front, 0.464, 0, 0.013, 2)
          .map(([x, z]) => [x, side * 0.503, z]);
        b.face(side < 0 ? panel : panel.reverse(), DARK, 0);
        for (const z of [0.335, 0.374, 0.413]) {
          b.tube([rear + 0.014, side * 0.504, z], [front - 0.014, side * 0.504, z], 0.004, TRIM, 0, { sections: 6 });
        }
      }
    }
  }
  return b.result();
}

// Tow truck: low flatbed behind the cab, an amber beacon and a boom leaning back over the bed.
function towTruck(p, detailed) {
  const b = new TemplateBuilder();
  const x0 = truckCab(b, p, detailed);
  b.roundedBox([-0.5, -0.5, 0.2], [x0 - 0.02, 0.5, 0.32], DARK, 0, { radius: 0.042 });
  b.roundedBox([x0 - 0.16, -0.486, 0.32], [x0 - 0.02, 0.486, 0.48], "#e0a31a", 0);
  b.tube([x0 - 0.089, 0, 0.39], [x0 - 0.197, 0, 0.828], 0.086, "#e0a31a", 0, { endRadius: 0.049, sections: 8 });
  b.tube([x0 - 0.198, 0, 0.81], [-0.379, 0, 0.694], 0.047, "#e0a31a", 0, { endRadius: 0.028, sections: 8 });
  b.ellipsoid([x0 + 0.074, 0, 0.803], [0.044, 0.156, 0.037], AMBER, 15);
  tyres(b, p, [p.axleRear, p.axleFront], "heavy_vehicle", detailed);
  if (detailed) {
    for (const y of [-0.37, 0.37]) {
      b.tube([-0.492, y, 0.192], [-0.404, y, 0.222], 0.030, TRIM, 0, { endRadius: 0.025, sections: 8 });
    }
  }
  return b.result();
}

const WINDOW_FRAME = "#202a2e";
const DOOR_GLASS = "#344950";

// End positions and widths at the sill, shoulders, glazing and roof crown.
function busProfile(coach, glassBottom, belt, header, distant) {
  const rows = [
    [0.108, -0.471, 0.462, 0.438, 0.053],
    [0.178, -0.498, 0.492, 0.489, 0.055],
    [0.270, -0.5, 0.5, 0.500, 0.048],
    [glassBottom, -0.496, coach ? 0.489 : 0.498, 0.499, 0.049],
    [belt, -0.490, coach ? 0.480 : 0.493, 0.493, 0.050],
    [header, -0.473, coach ? 0.420 : 0.463, 0.462, 0.062],
    [0.946, -0.439, coach ? 0.384 : 0.413, 0.395, 0.073],
    [0.982, -0.390, coach ? 0.343 : 0.356, 0.273, 0.067],
    [1.000, -0.330, coach ? 0.290 : 0.301, 0.130, 0.047],
  ];
  return (distant ? rows.filter((_, i) => i !== 1 && i !== 7) : rows)
    .map(([z, rear, front, half, radius]) => ({ z, rear, front, half, radius }));
}

// Follow every body shoulder crossed by a door, window or hatch.
function bodySidePanel(b, rows, side, rear, front, low, high, color, depth, part = 0) {
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], c = rows[i];
    const bottom = Math.max(low, a.z), top = Math.min(high, c.z);
    if (bottom >= top) continue;
    const edge = (x, z) => {
      const t = (z - a.z) / (c.z - a.z);
      const aft = a.rear + a.radius + (c.rear + c.radius - a.rear - a.radius) * t;
      const fore = a.front - a.radius + (c.front - c.radius - a.front + a.radius) * t;
      return [clamp(x, aft, fore), side * (a.half + (c.half - a.half) * t + depth), z];
    };
    const face = [edge(rear, bottom), edge(front, bottom), edge(front, top), edge(rear, top)];
    if (face[0][0] === face[1][0] && face[2][0] === face[3][0]) continue;
    const normal = v3.normalize([0, side, (a.half - c.half) / (c.z - a.z)]);
    b.face(side > 0 ? face.reverse() : face, color, part, [normal, normal, normal, normal]);
  }
}

function addBusSideDetails(b, rows, layout, belt, header, coach, detailed) {
  const frontDoorRear = layout.axleFront + 0.056;
  const doors = coach ? [[frontDoorRear, 0.419]] : [[0.016, 0.137], [frontDoorRear, 0.421]];
  const panel = (side, rear, front, low, high, color, depth = 0.002, part = 0) =>
    bodySidePanel(b, rows, side, rear, front, low, high, color, depth, part);
  for (const side of [-1, 1]) {
    const edges = side < 0 ? [-0.412, ...doors.flat(), 0.423] : [-0.412, 0.423];
    for (let i = 0; i + 1 < edges.length; i += 2) {
      const rear = edges[i], width = edges[i + 1] - rear;
      if (width < 0.016) continue;
      const panes = Math.max(1, Math.round(width / (coach ? 0.15 : 0.125)));
      for (let j = 0; j < panes; j++) {
        panel(side, rear + j * width / panes + 0.004, rear + (j + 1) * width / panes - 0.004,
          belt + 0.013, header - 0.016, GLASS);
      }
    }
  }
  for (const [rear, front] of doors) {
    const foot = coach ? 0.246 : 0.143;
    const lowerGlass = coach ? 0.459 : 0.388;
    const mid = (rear + front) / 2;
    panel(-1, rear, front, foot, header - 0.008, WINDOW_FRAME, 0.003);
    for (const [start, end] of coach ? [[rear, front]] : [[rear, mid], [mid, front]]) {
      panel(-1, start + 0.004, end - 0.004, lowerGlass, header - 0.022, DOOR_GLASS, 0.005);
      panel(-1, start + 0.004, end - 0.004, foot + 0.014, lowerGlass - 0.009, "#e1e4e2", 0.005, 1);
    }
  }
  if (coach && detailed) {
    // Luggage compartment seams sit above the wheel crowns.
    for (const side of [-1, 1]) {
      panel(side, -0.337, 0.197, 0.357, 0.364, WINDOW_FRAME);
      panel(side, -0.337, 0.197, 0.509, 0.515, WINDOW_FRAME);
      for (const x of [-0.337, -0.161, 0.015, 0.193]) panel(side, x, x + 0.003, 0.357, 0.515, WINDOW_FRAME);
    }
  }
}

function buildBus(p, detailed, coach, distant = false) {
  const b = new TemplateBuilder();
  const glassBottom = coach ? 0.507 : 0.434;
  const belt = coach ? 0.592 : 0.515;
  const header = coach ? 0.898 : 0.855;
  const rows = busProfile(coach, glassBottom, belt, header, distant);
  const sections = distant ? 1 : 2;
  const rings = rows.map(({ rear, front, half, z, radius }) => contour(rear, front, half, z, { radius, sections }));
  const sideMaterial = (band, edge) => {
    // Each straight flank follows the second or fourth corner.
    const onSide = edge === 2 * (sections + 1) - 1 || edge === 4 * (sections + 1) - 1;
    const low = rows[band].z, high = rows[band + 1].z;
    if (high <= header && low >= (onSide ? belt : glassBottom)) {
      return [onSide && !distant ? WINDOW_FRAME : GLASS, 0];
    }
    if (band === 0 && !onSide) return [DARK, 0];
  };
  const wheels = tyreLayout(p, [p.axleRear, p.axleFront], "bus");
  if (distant) {
    b.loft(rings, "#ffffff", 1, { sideMaterial });
    b.data = trimCarWheelWells(b.data, carWheelWells(wheels, false, rings[4], 5));
    drawTyres(b, wheels, false, 8);
  } else {
    const wells = carWheelWells(wheels, detailed, rings[5]);
    addCarShellWithWheelWells(b, rings, wells, sideMaterial);
    addBusSideDetails(b, rows, p, belt, header, coach, detailed);
    const nose = rows[3].front;
    // The route display sits within the glass header, whose front span is planar between rings.
    if (!coach) frontGlazing(b, [0.473, 0.776], [0.467, 0.826], 0.316, 0.001, WINDOW_FRAME);
    const lens = { sections: 10, rings: 4 };
    for (const side of [-1, 1]) {
      b.ellipsoid([0.493, side * 0.353, 0.244], [0.009, 0.067, 0.022], DARK, 0, lens);
      b.ellipsoid([0.499, side * 0.353, 0.246], [0.005, 0.058, 0.013], "#ffffff", 3, lens);
      b.ellipsoid([-0.495, side * 0.355, 0.247], [0.009, 0.055, 0.030], DARK, 0, lens);
      b.ellipsoid([-0.501, side * 0.355, 0.248], [0.005, 0.043, 0.023], "#ffffff", 2, lens);
      b.ellipsoid([0.463, side * 0.487, 0.246], [0.013, 0.010, 0.010], "#ffffff", 4, lens);
    }
    if (detailed) mirrors(b, nose - 0.044, 0.446, belt + 0.040, { overhang: 0.074 });
    drawTyres(b, wheels, detailed);
  }
  return b.result();
}

const cityBus = (p, detailed) => buildBus(p, detailed, false);
const coach = (p, detailed) => buildBus(p, detailed, true);

export function buildDistanceBuses() {
  return { bus: buildBus(variantLayout("bus.city"), false, false, true),
    coach: buildBus(variantLayout("bus.coach"), false, true, true) };
}

export function addTractorCab(b, x0, detailed) {
  const length = 0.5 - x0;
  const cabFront = x0 + length * 0.68;
  const cowl = x0 + length * 0.46;
  b.loft([contour(cowl, 0.474, 0.421, 0.17, { radius: 0.043 }),
    contour(cowl, 0.5, 0.453, 0.281, { radius: 0.054 }),
    contour(cowl, 0.484, 0.357, 0.410, { radius: 0.064, frontDrop: 0.035 }),
    contour(cowl + length * 0.025, 0.453, 0.284, 0.491, { radius: 0.056, frontDrop: 0.095 })], "#ffffff", 1);
  b.loft([contour(x0 + length * 0.02, cabFront - length * 0.03, 0.431, 0.22, { radius: 0.047 }),
    contour(x0, cabFront, 0.464, 0.473, { radius: 0.050 }),
    contour(x0 + length * 0.02, cabFront - length * 0.08, 0.429, 0.681, { radius: 0.048 }),
    contour(x0 + length * 0.055, cabFront - length * 0.18, 0.359, 0.810, { radius: 0.055, frontDrop: 0.018 }),
    contour(x0 + length * 0.14, cabFront - length * 0.34, 0.289, 0.875, { radius: 0.054, frontDrop: 0.031 })], "#ffffff", 1);
  frontGlazing(b, [cabFront - length * 0.005, 0.492], [cabFront - length * 0.073, 0.664], 0.391, 0.021);
  b.roundedBox([0.459, -0.23, 0.246], [0.502, 0.23, 0.366], DARK, 0, { radius: 0.020 });
  for (const side of [-1, 1]) {
    const window = [[x0 + length * 0.23, side * 0.453, 0.52], [cabFront - length * 0.12, side * 0.464, 0.514],
      [cabFront - length * 0.17, side * 0.445, 0.655], [x0 + length * 0.25, side * 0.448, 0.665]];
    b.face(side > 0 ? window.reverse() : window, GLASS, 0);
  }
  if (detailed) {
    mirrors(b, cabFront - length * 0.07, 0.435, 0.584, { overhang: 0.083 });
    for (const z of [0.274, 0.310, 0.346]) {
      b.roundedBox([0.49, -0.192, z], [0.504, 0.192, z + 0.009], TRIM, 0, { radius: 0.005 });
    }
  }
}

export function addTrailerCargo(b, x0, x1, z0, top, detailed, { verticalRibs = false } = {}) {
  const color = "#cdd4d6";
  cargoShell(b, x0, x1, z0, top, color, { cap: 0.072, half: 0.493, ribs: verticalRibs ? 0 : detailed ? 9 : 4 });
  for (const side of [-1, 1]) {
    const y = side * 0.491;
    if (verticalRibs) {
      const count = detailed ? 24 : 12;
      const margin = 0.061;
      const pitch = (x1 - x0 - 2 * margin) / count;
      const profile = [[-0.33, 0.493], [-0.20, 0.499], [0.20, 0.499], [0.33, 0.493]];
      for (let rib = 0; rib < count; rib++) {
        const x = x0 + margin + (rib + 0.5) * pitch;
        const section = z => profile.map(([offset, width]) => [x + offset * pitch, side * width, z]);
        const lower = section(z0 + 0.068), upper = section(top - 0.083);
        for (let i = 0; i + 1 < profile.length; i++) {
          const face = [lower[i], lower[i + 1], upper[i + 1], upper[i]];
          b.face(side > 0 ? face.reverse() : face, color, 0);
        }
      }
    }
    for (const z of [z0 + 0.068, top - 0.083]) {
      b.roundedBox([x0 + 0.026, y - 0.007, z - 0.018], [x1 - 0.025, y + 0.007, z + 0.018], "#a8b3b8", 0, { radius: 0.006 });
    }
    for (const station of [0.18, 0.50, 0.82]) {
      const x = x0 + (x1 - x0) * station;
      b.ellipsoid([x, side * 0.499, z0 + 0.068], [0.013, 0.008, 0.011], AMBER, 0, { sections: 6, rings: 3 });
    }
  }
  b.roundedBox([x0 - 0.008, -0.42, z0 + 0.072], [x0 + 0.012, 0.42, top - 0.085], "#515d62", 0, { radius: 0.008 });
  for (const [left, right] of [[-0.404, -0.009], [0.009, 0.404]]) {
    b.roundedBox([x0 - 0.012, left, z0 + 0.092], [x0 + 0.009, right, top - 0.106], "#bec8cb", 0, { radius: 0.008 });
  }
  if (detailed) {
    for (const side of [-1, 1]) {
      b.tube([x0 - 0.014, side * 0.075, z0 + 0.11], [x0 - 0.014, side * 0.075, top - 0.12], 0.006, TRIM, 0, { sections: 6 });
      for (const z of [z0 + 0.19, top - 0.17]) {
        b.roundedBox([x0 - 0.019, side * 0.373 - 0.029, z - 0.016], [x0 - 0.01, side * 0.373 + 0.029, z + 0.016], DARK, 0, { radius: 0.004 });
      }
    }
  }
}

function combinationLayout(p, full) {
  const cabRear = full ? 0.5 - clamp(2.4 / p.length, 0.10, 0.16)
    : p ? 0.5 - clamp(2.6 / p.length, 0.12, 0.20) : 0.325;
  const axles = full ? [-0.4, -0.3, -0.1, 0.22, 0.42]
    : [-0.43, -0.35, p?.axleRear ?? COMBINATION_AXLES.rear, p?.axleFront ?? COMBINATION_AXLES.front];
  return { cabRear, axles };
}

function addSemiFifthWheel(b, cabRear) {
  b.roundedBox([cabRear - 0.116, -0.24, 0.105], [cabRear + 0.075, 0.24, 0.182], DARK, 0,
    { radius: 0.04, sections: 1 });
  b.roundedBox([cabRear - 0.102, -0.27, 0.182], [cabRear - 0.018, 0.27, 0.225], "#586168", 0,
    { radius: 0.031, sections: 1 });
}

function addFullDrawbar(b) {
  b.tube([-0.088, 0, 0.205], [0.124, 0, 0.205], 0.043, DARK, 0, { sections: 6 });
}

function addCombinationFrame(b, full, axles) {
  // The truck and trailer each have their own underframe, with room for the coupling to turn between them.
  for (const [rear, front, bottom, top] of [
    [-0.469, full ? -0.061 : axles[2] - 0.056, 0.169, 0.225],
    [full ? 0.101 : axles[2] - 0.036, 0.474, 0.159, 0.221],
  ]) {
    for (const side of [-1, 1]) {
      const y = side * 0.297, flange = side * 0.324, bevel = 0.012;
      const panel = [[rear, y, bottom + bevel], [rear + bevel, y, bottom], [front - bevel, y, bottom],
        [front, y, bottom + bevel], [front, y, top], [rear, y, top]];
      const lip = [[rear + bevel, y, bottom], [front - bevel, y, bottom],
        [front - bevel, flange, bottom], [rear + bevel, flange, bottom]];
      b.face(side < 0 ? panel : panel.reverse(), DARK, 0);
      b.face(side < 0 ? lip : lip.reverse(), DARK, 0);
    }
  }
}

export function semiTrailer(p, detailed) {
  const b = new TemplateBuilder();
  const { cabRear: x0, axles } = combinationLayout(p, false);
  addTractorCab(b, x0, detailed);
  addTrailerCargo(b, -0.5, x0 - 0.03, 0.22, 1.0, detailed);
  lamps(b, 0.5, -0.5, 0.25, 0.32, 0.36);
  addCombinationFrame(b, false, axles);
  addSemiFifthWheel(b, x0);
  b.roundedBox([-0.5, -0.45, 0.14], [-0.47, 0.45, 0.22], DARK, 0, { radius: 0.012 }); // rear underride bar
  tyres(b, p ?? LEGACY_BODY.articulated_vehicle, axles, "articulated_vehicle", detailed);
  return b.result();
}

// Full trailer: a rigid truck with a drawbar to a separate trailer, so the gap between the two units shows.
function fullTrailer(p, detailed) {
  const b = new TemplateBuilder();
  const { cabRear: x0, axles } = combinationLayout(p, true);
  addTractorCab(b, x0, detailed);
  lamps(b, 0.5, -0.5, 0.25, 0.32, 0.36);
  cargoShell(b, 0.1, x0 - 0.02, 0.2, 0.92, "#cfd3d1");
  addCombinationFrame(b, true, axles);
  addFullDrawbar(b);
  addTrailerCargo(b, -0.5, -0.06, 0.2, 0.96, detailed);
  b.roundedBox([-0.5, -0.45, 0.14], [-0.47, 0.45, 0.2], DARK, 0, { radius: 0.012 });
  tyres(b, p, axles, "articulated_vehicle", detailed);
  return b.result();
}

function distanceCombination(p, full) {
  const b = new TemplateBuilder();
  const { cabRear, axles } = combinationLayout(p, full);
  const ring = (rear, front, half, z, radius) => roundedRectangle(rear, -half, front, half, z, Math.min(radius, (front - rear) * 0.45), 1);
  const cabFront = cabRear + (0.5 - cabRear) * 0.68;
  const belt = ring(cabRear, cabFront, 0.462, 0.481, 0.031);
  const windshieldTop = ring(cabRear + 0.007, cabFront - 0.011, 0.432, 0.671, 0.029);
  b.loft([ring(cabRear, 0.48, 0.414, 0.165, 0.029), ring(cabRear, 0.50, 0.463, 0.277, 0.038), belt], "#ffffff", 1, { capTop: false });
  b.loft([belt, windshieldTop], GLASS, 0, { capBottom: false, capTop: false });
  b.loft([windshieldTop, ring(cabRear + 0.014, cabFront - 0.027, 0.321, 0.867, 0.026)], "#ffffff", 1, { capBottom: false });
  const cargo = (rear, front, floor, top) => b.loft([
    ring(rear, front, 0.481, floor, 0.032), ring(rear, front, 0.492, top - 0.046, 0.038),
    ring(rear + 0.016, front - 0.016, 0.458, top, 0.03),
  ], "#cdd4d6");
  if (full) {
    cargo(-0.50, -0.06, 0.20, 0.96);
    cargo(0.10, cabRear - 0.02, 0.20, 0.92);
    addFullDrawbar(b);
  } else {
    cargo(-0.50, cabRear - 0.03, 0.22, 1.00);
    addSemiFifthWheel(b, cabRear);
  }
  addCombinationFrame(b, full, axles);
  tyres(b, p ?? LEGACY_BODY.articulated_vehicle, axles, "articulated_vehicle", false, { distantSections: 6 });
  return b.result();
}

export function buildDistanceCombinations() {
  return {
    articulated_vehicle: distanceCombination(null, false),
    semi_trailer: distanceCombination(variantLayout("articulated_vehicle.semi_trailer"), false),
    full_trailer: distanceCombination(variantLayout("articulated_vehicle.full_trailer"), true),
  };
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

const FITTED_CARS = { sedan, suv, taxi, police, van, ambulance };

export function hasVariantWheelWells(name) {
  return Object.hasOwn(FITTED_CARS, name);
}

export function fitVariantWheelWells(name, id, detailed, layout) {
  return FITTED_CARS[name](variantLayout(id), detailed, layout);
}

// Lamp glow anchors per template, in the same unit-box positions as the lamp meshes above.
const LAMP_PAIR = { car: [0.385, 0.3], van: [0.35, 0.3], bus: [0.24, 0.36], truck: [0.26, 0.36], combination: [0.285, 0.36] };
const GLOW_KIND = {
  sedan: "car", suv: "car", taxi: "car", police: "car", van: "van", ambulance: "van", light_truck: "van",
  city_bus: "bus", coach: "bus", rigid_truck: "truck", garbage_truck: "truck", fire_engine: "truck", tow_truck: "truck",
  semi_trailer: "combination", full_trailer: "combination",
};
// name → paired anchors, a single headlamp anchor, or a class bike's anchors.
export const VARIANT_GLOW = new Map();
for (const [id, { name, riderless }] of VARIANT_TEMPLATE) {
  const kind = GLOW_KIND[name];
  let glow;
  if (kind) glow = { pair: LAMP_PAIR[kind] };
  else if (!riderless) {
    const [x, y, z] = pedalHeadlamp(variantLayout(id).axleFront);
    glow = { head: [x + 0.024, y, z] };
  } else glow = { bike: "motorcycle" };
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
