// Agent templates in a unit box (x forward [-0.5, 0.5], y left [-0.5, 0.5], z up [0, 1]).
// Scaled per instance by length/width/height. Two tiers: "minimal" (readable volumes, heading and
// lamps) and "detailed" (wheels, glazing, mirrors, rider and limbs). Add new tiers in TIERS below.
// Class templates (car, heavy_vehicle, ...) draw class-mode agents; variant templates (sedan, taxi, city_bus, ...)
// live in vehicle-templates.js and draw library variants, with a lookup that falls back to the class template.
import { legacyTable } from "../../../library/engine-tables.js";
import { addCarDoors, addCarGlazing } from "./car-details.js";
import { addCarShellWithWheelWells, carWheelWells, trimCarWheelWells } from "./car-wheel-wells.js";
import { DEFAULT_FIT } from "./mesh-assets.js";
import { MATERIAL } from "./geometry.js";
import { GUARDRAIL_PANEL_BOTTOM, GUARDRAIL_PANEL_FACE, GUARDRAIL_PANEL_THICKNESS } from "./guardrail-section.js";
import { splitPolygon, v3 } from "./math.js";
import { DARK, GLASS, SKIN, TRIM, TYRE, TemplateBuilder, lamps, roundedRectangle, wheels } from "./template-builder.js";
import { CLASS_CAR_TYRES, VARIANT_COLOR, VARIANT_GLOW, VARIANT_LABEL, VARIANT_TEMPLATE, addClassDistanceTyres, addCommercialCab,
  addPedalWheel, addRigidTruckLights, addTractorCab, addTrailerCargo, addTruckSideGuards,
  buildDistanceBuses, buildDistanceCombinations, buildDistanceVans, buildVariantTemplates, drawTyres, fitVariantWheelWells, hasVariantWheelWells,
  semiTrailer as semiCombination, variantLayout } from "./vehicle-templates.js";

export { TemplateBuilder, VARIANT_TEMPLATE, variantLayout };

// Keep a normal-sized passenger car sent to help in its own body.
export function displayVariant(agent) {
  if (agent.variant || agent.type !== "car" || agent.response_role !== "ambulance") return agent.variant;
  return Math.abs(variantLayout("car.ambulance").length / agent.length_m - 1) <= DEFAULT_FIT ? "car.ambulance" : undefined;
}

// Template lookup, per agent per frame: the variant's library template, else the type's, else generic. `names` is anything
// with `has` (the renderer's model Map, or a Set of names). A motorcycle whose rider came off takes the variant's
// riderless bike, else the class one. No allocation: the variant → template table is built once at load.
export function resolveTemplate(names, agent, riderless = false) {
  const entry = VARIANT_TEMPLATE.get(displayVariant(agent));
  if (riderless && agent.type === "motorcycle") return entry?.riderless && names.has(entry.riderless) ? entry.riderless : "motorcycle_riderless";
  if (entry && names.has(entry.name)) return entry.name;
  return names.has(agent.type) ? agent.type : "generic";
}

// Traditional Chinese library label of a variant, or null when the id is not a library variant (class mode).
export const variantLabel = id => VARIANT_LABEL.get(id) ?? null;
export const variantColor = id => VARIANT_COLOR.get(id) ?? null;

// Inspector text for an agent's variant: an agent that took the class body (a library gap, whole-body fallback) says so,
// so a 計程車 drawn at class size is not mistaken for a sourced taxi. Built per inspector refresh, not per frame.
export const FALLBACK_SUFFIX = "（類別車體）";
export function variantTitle(agent) {
  const label = variantLabel(agent.variant);
  return label && agent.variant_fallback === true ? `${label}${FALLBACK_SUFFIX}` : label;
}

export const hasCarWheelWells = name => name === "car" || hasVariantWheelWells(name);

export function fitCarWheelWells(name, variant, tier, layout) {
  const detailed = tier === "detailed";
  return name === "car" ? car(detailed, layout) : fitVariantWheelWells(name, variant, detailed, layout);
}

function car(detailed, nativeTyres) {
  const b = new TemplateBuilder();
  const ring = (rear, front, halfWidth, z, radius) => roundedRectangle(rear, -halfWidth, front, halfWidth, z, radius);
  const shell = [
    ring(-0.46, 0.46, 0.43, 0.13, 0.09),
    ring(-0.5, 0.5, 0.5, 0.25, 0.10),
    ring(-0.49, 0.49, 0.495, 0.40, 0.10),
    ring(-0.45, 0.46, 0.45, 0.53, 0.09).map(([x, y, z]) => [x, y, z - Math.max(0, x - 0.2) * 0.19]),
  ];
  const cabin = [
    ring(-0.34, 0.23, 0.423, 0.51, 0.07),
    ring(-0.29, 0.15, 0.407, 0.71, 0.09),
    ring(-0.23, 0.06, 0.372, 0.88, 0.085),
    ring(-0.21, 0.04, 0.354, 0.93, 0.08),
  ];
  const wells = carWheelWells(nativeTyres ?? CLASS_CAR_TYRES, detailed, shell.at(-1));
  addCarShellWithWheelWells(b, shell, wells);
  addCarGlazing(b, cabin);
  b.loft([ring(-0.22, 0.055, 0.366, 0.907, 0.085), ring(-0.20, 0.03, 0.335, 0.965, 0.07)], "#ffffff", 1);
  lamps(b, 0.49, -0.49, 0.33, 0.43, 0.35);
  if (!nativeTyres) drawTyres(b, CLASS_CAR_TYRES, detailed);
  if (detailed) {
    const doors = new TemplateBuilder();
    addCarDoors(doors, shell, cabin[0]);
    for (const value of trimCarWheelWells(doors.data, wells)) b.data.push(value);
    b.roundedBox([-0.508, -0.406, 0.15], [-0.44, 0.406, 0.245], TRIM, 0, { radius: 0.035 });
    b.roundedBox([0.44, -0.406, 0.15], [0.508, 0.406, 0.245], TRIM, 0, { radius: 0.035 });
    for (const side of [-1, 1]) {
      b.ellipsoid([0.145, side * 0.513, 0.557], [0.039, 0.042, 0.038], "#ffffff", 1, { sections: 8, rings: 4 });
    }
  }
  return b.result();
}

// `rider` false: the motorcycle after its rider came off in a crash (bike, seat and handlebar only).
function motorcycle(detailed, rider = true) {
  const b = new TemplateBuilder();
  b.wheel(0.37, 0, 0.1, 0.19, 0.18, TYRE);
  b.wheel(-0.37, 0, 0.1, 0.19, 0.20, TYRE);
  b.ellipsoid([-0.225, 0, 0.393], [0.215, 0.202, 0.174], "#ffffff", 1, { sections: 10, rings: 5 });
  b.ellipsoid([0.33, 0, 0.438], [0.14, 0.184, 0.234], "#ffffff", 1, { sections: 10, rings: 5 });
  b.roundedBox([-0.18, -0.145, 0.23], [0.27, 0.145, 0.31], DARK, 0, { radius: 0.055 });
  b.ellipsoid([-0.19, 0, 0.516], [0.171, 0.163, 0.066], DARK, 0, { sections: 10, rings: 4 });
  if (rider) {
    b.ellipsoid([-0.077, 0, 0.691], [0.157, 0.306, 0.179], "#3a4a52", 0, { sections: 10, rings: 5 });
    b.ellipsoid([-0.019, 0, 0.907], [0.108, 0.214, 0.093], "#e4e0d6", 0, { sections: 12, rings: 5 });
    b.ellipsoid([0.066, 0, 0.914], [0.039, 0.167, 0.045], GLASS, 0, { sections: 10, rings: 4 });
  }
  b.ellipsoid([0.459, 0, 0.456], [0.037, 0.103, 0.048], "#ffffff", 3, { sections: 8, rings: 4 });
  b.ellipsoid([-0.439, 0, 0.416], [0.037, 0.103, 0.039], "#ffffff", 2, { sections: 8, rings: 4 });
  for (const side of [-1, 1]) {
    b.tube([-0.379, side * 0.096, 0.442], [-0.477, side * 0.159, 0.445], 0.016, DARK, 0, { sections: 6 });
    b.ellipsoid([-0.48, side * 0.165, 0.445], [0.020, 0.035, 0.025], "#ffffff", 4, { sections: 8, rings: 4 });
  }
  if (detailed) {
    b.tube([0.24, -0.48, 0.62], [0.24, 0.48, 0.62], 0.025, DARK, 0, { sections: 8 });
  }
  if (detailed && rider) {
    for (const side of [-1, 1]) {
      b.tube([-0.07, side * 0.24, 0.781], [0.091, side * 0.36, 0.622], 0.05, "#3a4a52", 0, { endRadius: 0.037, sections: 8 });
      b.tube([0.091, side * 0.36, 0.622], [0.24, side * 0.40, 0.622], 0.037, "#3a4a52", 0, { sections: 8 });
      b.tube([-0.112, side * 0.19, 0.53], [0.116, side * 0.25, 0.425], 0.071, DARK, 0, { endRadius: 0.055, sections: 8 });
      b.tube([0.116, side * 0.25, 0.425], [0.01, side * 0.22, 0.29], 0.054, DARK, 0, { endRadius: 0.043, sections: 8 });
    }
  }
  return b.result();
}

function pedestrian(detailed) {
  const b = new TemplateBuilder();
  const sections = detailed ? 10 : 6;
  for (const side of [-1, 1]) {
    b.ellipsoid([0.085, side * 0.155, 0.043], [0.213, 0.103, 0.043], DARK, 0, { sections, rings: 4 });
    b.tube([0, side * 0.157, 0.05], [-0.015, side * 0.149, 0.505], 0.1, DARK, 0, { endRadius: 0.145, sections });
    b.tube([0, side * 0.265, 0.764], [0.014, side * 0.356, 0.55], 0.09, "#ffffff", 1, { endRadius: 0.06, sections });
    b.ellipsoid([0.022, side * 0.36, 0.51], [0.065, 0.058, 0.055], SKIN, 0, { sections, rings: 4 });
  }
  b.loft([
    roundedRectangle(-0.15, -0.235, 0.15, 0.235, 0.465, 0.11, 2),
    roundedRectangle(-0.184, -0.307, 0.184, 0.307, 0.72, 0.13, 2),
    roundedRectangle(-0.143, -0.254, 0.143, 0.254, 0.81, 0.126, 2),
    roundedRectangle(-0.052, -0.122, 0.052, 0.122, 0.839, 0.05, 2),
  ], "#ffffff", 1);
  b.tube([0, 0, 0.82], [0.006, 0, 0.886], 0.083, SKIN, 0, { sections });
  b.ellipsoid([0.018, 0, 0.922], [0.151, 0.182, 0.078], SKIN, 0, { sections, rings: 5 });
  b.ellipsoid([-0.024, 0, 0.953], [0.135, 0.183, 0.046], "#3a2f28", 0, { sections, rings: 4 });
  return b.result();
}

function heavy(detailed) {
  const b = new TemplateBuilder();
  addCommercialCab(b, 0.255, 0.80, detailed);
  b.loft([roundedRectangle(-0.45, -0.27, 0.45, 0.27, 0.115, 0.036, 1),
    roundedRectangle(-0.46, -0.31, 0.46, 0.31, 0.222, 0.042, 1)], DARK);
  addTrailerCargo(b, -0.481, 0.24, 0.16, 1.0, detailed, { verticalRibs: true });
  addRigidTruckLights(b);
  wheels(b, [-0.36, -0.22, 0.38], 0.16, 0.02, 0.12);
  if (detailed) addTruckSideGuards(b, -0.13, 0.28);
  return b.result();
}

export function fitTractorDriveAxles(tier, stations, aspect, section) {
  return tractorUnit(tier === "detailed", stations, aspect, section);
}

function tractorUnit(detailed, driveStations, aspect = 1, section) {
  const b = new TemplateBuilder();
  const drive = driveStations ?? [-0.35, -0.18];
  const tyreDiameter = Math.min(0.13, 0.26 / aspect);
  const addWheels = () => wheels(b, [...drive, 0.31], tyreDiameter, 0.02, 0.12, tyreDiameter * aspect / 2);
  if (section === "axles") {
    addWheels();
    return b.result();
  }
  addTractorCab(b, -0.07, detailed);
  b.roundedBox([-0.5, -0.33, 0.10], [0.5, 0.33, 0.23], DARK, 0, { radius: 0.042 });
  b.roundedBox([0.43, -0.447, 0.15], [0.5, 0.447, 0.221], DARK, 0, { radius: 0.03 });
  // The slotted saddle opens to the rear, where the trailer kingpin enters.
  b.ellipsoid([-0.31, 0, 0.228], [0.082, 0.205, 0.025], DARK, 0, { sections: 12, rings: 4 });
  const saddle = Array.from({ length: 15 }, (_, index) => {
    const angle = 2.54 * (index / 7 - 1);
    return [-0.32 + 0.137 * Math.cos(angle), 0.272 * Math.sin(angle)];
  });
  const outline = [...saddle.slice(7), [-0.32, 0.05], [-0.32, -0.05], ...saddle.slice(0, 7)];
  b.loft([outline.map(([x, y]) => [x, y, 0.249]), outline.map(([x, y]) => [x, y, 0.268])], "#555c60", 0);
  const driveCenter = driveStations ? (drive[0] + drive[1]) / 2 : -0.265;
  const driveFenderLength = driveStations ? (drive[1] - drive[0]) / 2 + 0.091 : 0.176;
  if (section !== "body") addWheels();
  for (const side of [-1, 1]) {
    // Roll the lip around the steer tyre and over the tandem pair.
    for (const [center, length, crest, color, part] of [[0.31, 0.11, 0.297, "#ffffff", 1], [driveCenter, driveFenderLength, 0.306, DARK, 0]]) {
      const stations = detailed ? 15 : 9;
      const rings = Array.from({ length: stations }, (_, index) => {
        const angle = Math.PI * index / (stations - 1);
        const x = center - length * Math.cos(angle);
        const z = 0.136 + (crest - 0.136) * Math.sin(angle);
        const lip = [[0.403, 0.01], [0.445, 0.023], [0.481, 0.014], [0.495, -0.003], [0.482, -0.017], [0.409, -0.013]];
        const section = lip.map(([y, height]) => [x, side * y, z + height]);
        return side > 0 ? section.reverse() : section;
      });
      b.loft(rings, color, part);
    }
    b.ellipsoid([0.494, side * 0.366, 0.256], [0.017, 0.077, 0.027], "#ffffff", 3, { sections: 8, rings: 4 });
    if (detailed) {
      b.roundedBox([-0.1, side * 0.352 - 0.071, 0.10], [0.12, side * 0.352 + 0.071, 0.24], DARK, 0, { radius: 0.042 });
    }
  }
  return b.result();
}

export const TRAILER_BODY_MESH_FLOOR = 0.132;
export const TRAILER_AXLE_MESH_HALF_TRACK = 0.42;
export const TRAILER_AXLE_MESH_STATION = -0.27;
export const TRAILER_AXLE_MESH_RADIUS = 0.47;

function semiTrailer(detailed, section) {
  const b = new TemplateBuilder();
  if (section !== "axles") {
    addTrailerCargo(b, -0.5, 0.5, 0.26, 1, detailed);
    b.roundedBox([-0.47, -0.33, 0.18], [0.46, 0.33, 0.28], DARK, 0, { radius: 0.04 });
    b.roundedBox([-0.5, -0.42, TRAILER_BODY_MESH_FLOOR], [-0.457, 0.42, 0.195], DARK, 0, { radius: 0.016 });
    for (const side of [-1, 1]) {
      const y = side * 0.37;
      b.roundedBox([-0.11, y - 0.023, 0.158], [0.33, y + 0.023, 0.196], DARK, 0, { radius: 0.019 });
      b.ellipsoid([-0.499, side * 0.331, 0.228], [0.012, 0.073, 0.025], "#ffffff", 2, { sections: 8, rings: 4 });
    }
  }
  if (section !== "body") {
    for (const x of [-0.35, TRAILER_AXLE_MESH_STATION, -0.19]) {
      for (const side of [-1, 1]) {
        b.wheel(x, side * TRAILER_AXLE_MESH_HALF_TRACK, 0.041, 0.065, 0.12, TYRE);
        if (detailed) b.ellipsoid([x, side * 0.476, 0.065], [0.024, 0.011, 0.043], TRIM, 0, { sections: 8, rings: 4 });
      }
    }
  }
  return b.result();
}

function axleWheelHub(b, center, side, detailed) {
  const at = depth => [0, center + side * depth, TRAILER_AXLE_MESH_RADIUS];
  b.tube(at(0.045), at(0.075), 0.28, TRIM, 0, { endRadius: 0.245, sections: detailed ? 32 : 16 });
  if (detailed) b.tube(at(0.075), at(0.087), 0.11, DARK, 0, { endRadius: 0.094, sections: 24 });
}

function trailerAxle(detailed, beamOnly = false) {
  const b = new TemplateBuilder();
  b.tube([0, -TRAILER_AXLE_MESH_HALF_TRACK, TRAILER_AXLE_MESH_RADIUS],
    [0, TRAILER_AXLE_MESH_HALF_TRACK, TRAILER_AXLE_MESH_RADIUS], 0.055, DARK, 0);
  if (!beamOnly) for (const side of [-1, 1]) {
    const center = side * TRAILER_AXLE_MESH_HALF_TRACK;
    b.wheel(0, center, TRAILER_AXLE_MESH_RADIUS, TRAILER_AXLE_MESH_RADIUS, 0.12, TYRE, 0, { sections: detailed ? 32 : 16 });
    axleWheelHub(b, center, side, detailed);
  }
  return b.result();
}

function trailerAxleWheel(detailed) {
  const b = new TemplateBuilder();
  b.wheel(0, 0, TRAILER_AXLE_MESH_RADIUS, TRAILER_AXLE_MESH_RADIUS, 0.12, TYRE, 0, { sections: detailed ? 32 : 16 });
  for (const side of [-1, 1]) axleWheelHub(b, 0, side, detailed);
  return b.result();
}

function obstacle() {
  const b = new TemplateBuilder();
  b.loft([
    roundedRectangle(-0.5, -0.48, 0.5, 0.48, 0, 0.075),
    roundedRectangle(-0.49, -0.42, 0.49, 0.42, 0.22, 0.075),
    roundedRectangle(-0.48, -0.24, 0.48, 0.24, 0.49, 0.073),
  ], "#ffffff", 1);
  for (const z of [0.56, 0.76]) b.roundedBox([-0.5, -0.235, z], [0.5, 0.235, z + 0.12], "#f2efe6", 0, { radius: 0.064 });
  for (const x of [-0.413, 0.413]) b.tube([x, 0, 0.43], [x, 0, 0.96], 0.052, DARK, 0);
  return b.result();
}

// All wheels share the tyre profile. Part 14 lets the shader move the rim separately with suspension or axle spin.
function wheelObject({ mounted = false, spinning = false } = {}) {
  const b = new TemplateBuilder(), sections = 24;
  b.wheel(0, 0, 0.5, 0.5, 1, TYRE, 0, { sections });
  const hubPart = mounted || spinning ? 14 : 0;
  for (const side of [-1, 1]) {
    if (mounted) {
      b.ellipsoid([0, side * 0.5, 0.5], [0.31, 0.026, 0.31], TRIM, hubPart, { sections, rings: 4 });
      continue;
    }
    // A detached wheel no longer has the source car's hub mesh. Give both faces the same generic alloy rim,
    // keeping the dark tyre cap behind the spokes and the old outer diameter and face clearance.
    const point = (r, angle, depth) => [r * Math.cos(angle), side * depth, 0.5 - side * r * Math.sin(angle)];
    const circle = (r, depth, n = sections) => Array.from({ length: n }, (_, i) => point(r, i * 2 * Math.PI / n, depth));
    b.loft([circle(0.31, 0.5), circle(0.3, 0.521), circle(0.269, 0.521), circle(0.253, 0.501)],
      "#c2c7ca", hubPart, { capBottom: false, capTop: false });
    b.loft([circle(0.098, 0.5), circle(0.089, 0.523)], TRIM, hubPart, { capBottom: false });
    b.face(circle(0.033, 0.526, 12), "#464d53", hubPart);
    for (let i = 0; i < 5; i++) {
      const a = i * 2 * Math.PI / 5;
      const spoke = (edge, depth) => [
        point(0.077, a - 0.32 * edge, depth), point(0.267, a - 0.1 * edge, depth),
        point(0.267, a + 0.1 * edge, depth), point(0.077, a + 0.32 * edge, depth),
      ];
      b.loft([spoke(1.22, 0.501), spoke(1, 0.518)], "#bec5c9", hubPart, { capBottom: false });
      const [x,, z] = point(0.061, a, 0);
      b.face(circle(0.011, 0.526, 6).map(([u, y, v]) => [x + u, y, z + v - 0.5]), DARK, hubPart);
    }
    if (spinning) b.ellipsoid([0.281, side * 0.509, 0.5], [0.014, 0.016, 0.021], "#24272a", hubPart, { sections: 8, rings: 4 });
  }
  return b.result();
}

// Scattered debris: a few low irregular pieces within the footprint.
function debris() {
  const b = new TemplateBuilder();
  b.ellipsoid([-0.22, -0.023, 0.227], [0.28, 0.32, 0.227], "#ffffff", 1, { sections: 7, rings: 4 });
  b.ellipsoid([0.223, -0.218, 0.338], [0.277, 0.25, 0.338], "#ffffff", 1, { sections: 8, rings: 4 });
  b.ellipsoid([0.16, 0.348, 0.125], [0.21, 0.152, 0.125], DARK, 0, { sections: 7, rings: 4 });
  return b.result();
}

function poleRing(radius, z) {
  return Array.from({ length: 20 }, (_, i) => {
    const angle = i * Math.PI / 10;
    return [radius * Math.cos(angle), radius * Math.sin(angle), z];
  });
}

function roadsidePole() {
  const b = new TemplateBuilder();
  b.loft([poleRing(0.46, 0), poleRing(0.5, 0.006), poleRing(0.5, 0.009), poleRing(0.47, 0.012)], "#8c969a", 0);
  b.loft([poleRing(0.38, 0.01), poleRing(0.43, 0.08), poleRing(0.36, 0.20), poleRing(0.27, 0.988), poleRing(0.24, 1)], "#ffffff", 1);
  return b.result();
}

export function taperedPole(ratio) {
  const b = new TemplateBuilder();
  b.loft([poleRing(0.5, 0), poleRing(ratio * 0.5, 1)], "#ffffff", 1);
  return b.result();
}

export function bentPole(ratio, station, hinge, tip) {
  const b = new TemplateBuilder();
  const ring = (z, offset) => poleRing(0.5 * (1 - z + z * ratio), z)
    .map(([x, y, height]) => [x + offset[0], y + offset[1], height]);
  b.loft([ring(0, [0, 0]), ring(station, hinge), ring(1, tip)], "#ffffff", 1);
  return b.result();
}

function poleHousing(detailed) {
  const b = new TemplateBuilder();
  const finish = face => face.every(vertex => vertex[2] <= -0.49) ? "#e6e9df" : "#819095";
  b.ellipsoid([0, 0, 0.5], [0.5, 0.5, 0.5], finish, 0, { sections: detailed ? 24 : 12, rings: detailed ? 12 : 6 });
  return b.result();
}

function poleTube(detailed) {
  const b = new TemplateBuilder();
  b.tube([0, 0, 0], [0, 0, 1], 0.5, "#9fa9ae", 0, { sections: detailed ? 16 : 12 });
  return b.result();
}

function poleSlipbase() {
  const b = new TemplateBuilder();
  const ring = (z, half) => [[-half, -half, z], [half, -half, z], [half, half, z], [-half, half, z]];
  b.loft([ring(0, 0.40), ring(0.38, 0.46), ring(0.58, 0.46)], "#99958a");
  b.loft([ring(0.55, 0.42), ring(0.63, 0.50), ring(1, 0.50)], "#9fa9ae");
  return b.result();
}

export function slipbaseUpperMesh(rim, length, width) {
  const b = new TemplateBuilder();
  const ring = z => rim.map(([x, y]) => [x / length, y / width, z]);
  const bottom = ring(0), top = ring(1);
  for (let i = 0; i < rim.length; i++) {
    const next = (i + 1) % rim.length;
    b.face([[0, 0, 1], top[i], top[next]], "#aeb6b8", 0);
    b.face([[0, 0, 0], bottom[next], bottom[i]], "#8b969b", 0);
    b.face([bottom[i], bottom[next], top[next], top[i]], "#9aadb3", 0);
  }
  return b.result();
}

function slipbaseBoltHead() {
  const b = new TemplateBuilder();
  b.tube([0, 0, 0], [0, 0, 0.17], 0.50, "#c3caca", 0, { endRadius: 0.48, sections: 12 });
  b.tube([0, 0, 0.17], [0, 0, 0.74], 0.35, "#a4adaf", 0, { endRadius: 0.32, sections: 6 });
  b.tube([0, 0, 0.74], [0, 0, 1], 0.18, "#b8c1c3", 0, { endRadius: 0.15, sections: 12 });
  return b.result();
}

const GUARDRAIL_PAINT = [0.68, 0.71, 0.72, 1];
const PANEL_FACE_LENGTH = GUARDRAIL_PANEL_FACE.length;

function guardrailFaces(profile, height, emit) {
  const panelHeight = profile.panel_depth_m ?? height * (1 - GUARDRAIL_PANEL_BOTTOM);
  const panelUp = profile.panel_up_xyz ?? [0, 0, 1];
  const rings = profile.stations_m.map(([left, right], i) => {
    const end = i === 0 ? 0 : i === profile.stations_m.length - 1 ? 1 : -1;
    const up = profile.end_panel_up_xyz?.[end] ?? profile.station_panel_up_xyz?.[i] ?? panelUp;
    const lateral = v3.sub(left, right);
    const forward = profile.panel_up_xyz ? v3.cross(lateral, up) : [lateral[1], -lateral[0], 0];
    const point = (y, z) => v3.add(v3.add(right, v3.scale(lateral, y + 0.5)), v3.scale(up, height - panelHeight + panelHeight * z));
    const front = GUARDRAIL_PANEL_FACE.map(([y, z]) => point(y, z));
    const back = [...GUARDRAIL_PANEL_FACE].reverse().map(([y, z]) => point(y - GUARDRAIL_PANEL_THICKNESS, z));
    const normals = GUARDRAIL_PANEL_FACE.map(([, , slope]) =>
      v3.normalize(v3.cross(v3.add(v3.scale(lateral, slope), v3.scale(up, panelHeight)), forward)));
    return { points: front.concat(back), normals: normals.concat([...normals].reverse().map(n => v3.scale(n, -1))) };
  });
  for (let i = 1; i < rings.length; i++) {
    const start = rings[i - 1], end = rings[i];
    for (let j = 0; j < start.points.length; j++) {
      const next = (j + 1) % start.points.length;
      const normals = next === PANEL_FACE_LENGTH || next === 0 ? null
        : [end.normals[j], start.normals[j], start.normals[next], end.normals[next]];
      emit([end.points[j], start.points[j], start.points[next], end.points[next]], normals);
    }
  }
  if (!rings.length) return;
  const start = rings[0].points, end = rings.at(-1).points;
  for (let j = 1; j < PANEL_FACE_LENGTH; j++) {
    const back = start.length - j - 1;
    if (!profile.joined[0]) emit([start[j], start[j - 1], start[back + 1], start[back]]);
    if (!profile.joined[1]) emit([end[j - 1], end[j], end[back], end[back + 1]]);
  }
}

function guardrail() {
  const b = new TemplateBuilder();
  const stations_m = [-0.5, 0.5].map(x => [[x, 0.5, 0], [x, -0.5, 0]]);
  guardrailFaces({ stations_m, joined: [false, false] }, 1,
    (points, normals) => b.face(points, GUARDRAIL_PAINT, 0, normals));
  return b.result();
}

export function addCurvedGuardrail(mesh, profile, height) {
  const previousMaterial = mesh.material;
  mesh.material = MATERIAL.metal;
  guardrailFaces(profile, height, (points, normals) => {
    if (!normals) {
      mesh.quad(...points, GUARDRAIL_PAINT);
      return;
    }
    const mean = v3.normalize(normals.reduce((sum, n) => v3.add(sum, n), [0, 0, 0]));
    const minProjection = Math.min(...normals.map(n => v3.dot(n, mean)));
    // Keep interpolation inside the shader's metal material range.
    if (minProjection <= (1 + MATERIAL.metal) / (1.98 + MATERIAL.metal)) {
      mesh.quad(...points, GUARDRAIL_PAINT);
      return;
    }
    for (const i of [0, 1, 2, 0, 2, 3]) {
      mesh.vertex(points[i], v3.scale(normals[i], 1 / minProjection), GUARDRAIL_PAINT);
    }
  });
  mesh.material = previousMaterial;
}

export function addGuardrailPost(mesh, post, section, height) {
  if (post.stump_failed) return;
  const shape = post.collision_geometry;
  if (shape) {
    if (shape.height_m <= 0) return;
    const [x, y, z] = shape.base_m;
    const hx = shape.length_m / 2, hy = shape.width_m / 2;
    const radius = Math.min(hx / 4, hy / 4, 0.008);
    const bevel = Math.min(radius / 2, shape.height_m * 0.04);
    const fractureDepth = Math.min(hx / 6, hy / 6, shape.height_m * 0.08, 0.012);
    const c = Math.cos(shape.yaw_rad), s = Math.sin(shape.yaw_rad);
    const lean = shape.lean_xy_per_m;
    const soilDepth = shape.soil_pivot_depth_m;
    const pivot = soilDepth > 0 && lean ? [x, y, z - soilDepth] : null;
    const up = pivot ? v3.normalize([lean[0], lean[1], 1]) : null;
    const correction = up ? [up[0] / (1 + up[2]), up[1] / (1 + up[2]), 1] : null;
    const forward = up ? v3.sub([c, s, 0], v3.scale(correction, c * up[0] + s * up[1])) : null;
    const left = up ? v3.sub([-s, c, 0], v3.scale(correction, -s * up[0] + c * up[1])) : null;
    const ring = (elevation, inset = 0) => roundedRectangle(
      -hx + inset, -hy + inset, hx - inset, hy - inset, elevation, radius - inset, 2,
    ).map(([u, v, pz]) => {
      if (pivot) return v3.add(pivot, v3.add(v3.scale(up, pz - pivot[2]),
        v3.add(v3.scale(forward, u), v3.scale(left, v))));
      const point = [x + u * c - v * s, y + u * s + v * c, pz];
      if (lean) {
        point[0] += (pz - z) * lean[0];
        point[1] += (pz - z) * lean[1];
      }
      return point;
    });
    const topZ = z + shape.height_m;
    const fracture = [0, 0.7, 0.25, 0.72, 0.63, 0.32, 0.87, 0.42, 0.62, 1, 0.29, 0.53];
    const base = ring(pivot ? pivot[2] : z);
    const shoulder = ring(topZ - (post.failed ? fractureDepth : bevel));
    const top = post.failed
      ? ring(topZ).map(([px, py, pz], i) => [px, py, pz - fractureDepth * fracture[i]])
      : ring(topZ, bevel);
    const side = [0.42, 0.44, 0.42, 1];
    const cap = post.failed ? [0.52, 0.49, 0.42, 1] : [0.46, 0.48, 0.46, 1];
    const face = (points, color) => {
      const clipped = splitPolygon(points, point => point[2] - z).inside;
      for (let i = 1; i + 1 < clipped.length; ++i) mesh.triangle(clipped[0], clipped[i], clipped[i + 1], color);
    };
    for (let i = 0; i < base.length; i++) {
      const j = (i + 1) % base.length;
      if (pivot) {
        face([base[i], base[j], shoulder[j], shoulder[i]], side);
        face([shoulder[i], shoulder[j], top[j], top[i]], side);
      } else {
        mesh.quad(base[i], base[j], shoulder[j], shoulder[i], side);
        mesh.quad(shoulder[i], shoulder[j], top[j], top[i], side);
      }
    }
    if (pivot) face(top, cap);
    else mesh.polygon(top, cap);
    return;
  }
  const base = post.anchor_m;
  let top = [section[0], section[1], section[2] + height * 0.65];
  if (post.failed || post.connector_failed) {
    const fraction = post.failed ? 0.22 : 0.65;
    top = [base[0], base[1], base[2] + height * fraction];
  }
  mesh.limb(base, top, 0.046, [0.40, 0.45, 0.46, 1], 0.044, 10);
}

function generic() {
  const b = new TemplateBuilder();
  b.ellipsoid([0, 0, 0.5], [0.5, 0.5, 0.5], "#ffffff", 1, { sections: 16, rings: 8 });
  return b.result();
}

export function buildDistanceTemplates() {
  const ring = (rear, front, width, z, radius, sections = 2) => roundedRectangle(rear, -width, front, width, z, radius, sections);
  const car = new TemplateBuilder();
  car.loft([ring(-0.46, 0.46, 0.43, 0.14, 0.09), ring(-0.5, 0.5, 0.5, 0.28, 0.1),
    ring(-0.46, 0.46, 0.46, 0.50, 0.09)], "#ffffff", 1);
  car.loft([ring(-0.33, 0.24, 0.41, 0.48, 0.07), ring(-0.22, 0.08, 0.35, 0.90, 0.07)], GLASS);
  car.loft([ring(-0.22, 0.08, 0.35, 0.90, 0.07), ring(-0.20, 0.06, 0.32, 0.955, 0.05)], "#ffffff", 1);
  addClassDistanceTyres(car, "car", [-0.31, 0.31]);
  const truck = new TemplateBuilder();
  const truckRing = (rear, front, width, z, radius) => ring(rear, front, width, z, radius, 1);
  truck.loft([truckRing(-0.43, 0.45, 0.28, 0.13, 0.033), truckRing(-0.45, 0.45, 0.31, 0.26, 0.038)], DARK);
  truck.loft([truckRing(0.25, 0.49, 0.44, 0.15, 0.04), truckRing(0.23, 0.50, 0.47, 0.32, 0.05),
    truckRing(0.24, 0.47, 0.43, 0.57, 0.05)], "#ffffff", 1);
  truck.loft([truckRing(0.24, 0.47, 0.43, 0.57, 0.05), truckRing(0.27, 0.43, 0.38, 0.79, 0.05)], GLASS);
  truck.loft([truckRing(-0.49, 0.18, 0.44, 0.25, 0.043), truckRing(-0.5, 0.20, 0.49, 0.41, 0.055),
    truckRing(-0.49, 0.19, 0.48, 0.84, 0.052), truckRing(-0.45, 0.15, 0.43, 0.99, 0.052)], "#cad1d4");
  addClassDistanceTyres(truck, "heavy_vehicle", [-0.36, -0.22, 0.38]);
  const cycle = (bike, rider) => {
    const b = new TemplateBuilder();
    const axle = bike ? 0.3 : 0.34;
    const tyreHeight = bike ? 0.22 : 0.17;
    for (const x of [-axle, axle]) {
      if (bike) addPedalWheel(b, x, tyreHeight, { distant: true });
      else b.wheel(x, 0, 0.152, tyreHeight, 0.20, TYRE, 0, { sections: 7 });
    }
    b.tube([-axle, 0, tyreHeight], [0.08, 0, 0.38], bike ? 0.031 : 0.07, "#ffffff", 1, { sections: 5 });
    b.tube([0.08, 0, 0.38], [axle, 0, tyreHeight], bike ? 0.029 : 0.058, "#ffffff", 1, { sections: 5 });
    if (rider) {
      b.tube([-0.09, 0, 0.40], [0.02, 0, 0.72], 0.111, DARK, 0, { endRadius: 0.18, sections: 6 });
      b.ellipsoid([0.055, 0, 0.886], [0.10, 0.14, 0.092], "#dcdedb", 0, { sections: 6, rings: 3 });
    }
    return b.result();
  };
  const truckMesh = truck.result();
  return {
    car: car.result(), ...buildDistanceVans(), ...buildDistanceBuses(), heavy_vehicle: truckMesh, ...buildDistanceCombinations(),
    motorcycle: cycle(false, true), motorcycle_riderless: cycle(false, false), bicycle: cycle(true, true),
  };
}

function shadow() {
  const b = new TemplateBuilder();
  b.face([[-0.56, -0.56, 0], [0.56, -0.56, 0], [0.56, 0.56, 0], [-0.56, 0.56, 0]], "#000000", 0);
  return b.result();
}

// --- traffic directors (G19, spec §4.5): flagger and police figures -------------------------------------------
//
// Drawn from observation.directors as pseudo-instances (renderer.js), one per stand, never agents: they are not
// picked, not counted and cast no contact shadow. The gestures are illustrative only (spec §2.2), not Taiwan's
// official definitions:
//  - stop: arm and flag held out level toward the side being stopped (MUTCD 2009 6E.07 [US]: staff across the lane,
//    flag hanging below it; the free palm raised toward the traffic);
//  - go: the arm waves toward the side being released, the flag lowered;
//  - slow: the arm pressed down (公路局 施工交通維持手冊 「輕拍狀」).
// The flag is 60 × 60 cm on a 1.0 m staff (手冊 p.10: 60 × 60 cm, staff 80–120 cm, middle taken); at night the
// flag becomes a red baton (spec §4.5), drawn as part 2 so it glows red when the instance's brake flag is set
// (renderer: flashing on simulation time). A police officer wears a dark blue uniform under the vest.
//
// The templates are drawn in metres inside DIRECTOR_BOX (the figure's envelope, gesture included), which is also the
// pseudo-instance's size: the outstretched staff reaches 1.8 m to the side, so a person-sized box (0.5 × 0.6 m)
// would put the template far outside the unit box. The canonical gesture arm is the figure's right (−y); each
// template has a `_mirror` copy with the gesture on the left, chosen per stand by directorFigures().
// DIRECTOR_BOX is a template scale, not a footprint: it must not be used for picking, culling or any spatial test
// (the figures are display-only and are kept out of view.agents for that reason).
export const DIRECTOR_BOX = Object.freeze({ length_m: 1.4, width_m: 3.6, height_m: 2.0 });
const VEST = "#c8e62e";         // [選擇] fluorescent yellow-green
const STRIPE = "#dfe3e0";       // [選擇] retroreflective band
const FLAG_RED = "#d42a1e";
const STAFF = "#b8925a";        // [選擇] wooden staff
const UNIFORM = "#3b4d7a";      // [選擇] police dark blue, kept above the shader's glazing test (part 0, b − r > 0.06 and luminance < 0.3 shade as glass, gl.js)
const SHIRT = "#4a5560";        // [選擇] flagger long sleeves
const HELMET = "#f1efe6";       // [選擇] white safety helmet
const SHOULDER_Z = 1.4;         // m, shoulder height of the 1.75 m figure (pedestrian template's arm top 1.435 m)
const ARM_END_Y = 0.85;         // m from the centre line to the hand of an outstretched arm

function directorMesh(builder) {
  const mesh = builder.result();
  const scale = [DIRECTOR_BOX.length_m, DIRECTOR_BOX.width_m, DIRECTOR_BOX.height_m];
  for (let i = 0; i < mesh.length; i += 11) {
    const normal = v3.normalize(scale.map((size, axis) => size * mesh[i + 3 + axis]));
    for (let axis = 0; axis < 3; axis++) {
      mesh[i + axis] /= scale[axis];
      mesh[i + 3 + axis] = normal[axis];
    }
  }
  return mesh;
}

function directorProfile(stations, sections) {
  return stations.map(([height, radiusX, radiusY, x = 0, y = 0]) =>
    Array.from({ length: sections }, (_, index) => {
      const angle = 2 * Math.PI * index / sections;
      return [x + radiusX * Math.cos(angle), y + radiusY * Math.sin(angle), height];
    }));
}

function directorBody(b, detailed, police) {
  const legs = police ? UNIFORM : DARK;
  const sections = detailed ? 12 : 8;
  const profile = (stations, color, options) => b.loft(directorProfile(stations, sections), color, 0, options);
  const soft = { sections, rings: detailed ? 6 : 4 };
  for (const side of [-1, 1]) {
    const foot = side * 0.111;
    profile([[0, 0.105, 0.063, 0.049, foot], [0.027, 0.119, 0.067, 0.055, foot],
      [0.065, 0.108, 0.063, 0.049, foot], [0.16, 0.068, 0.061, 0, foot]], DARK);
    profile([[0.125, 0.069, 0.065, 0, foot], [0.45, 0.081, 0.075, 0.018, foot],
      [0.69, 0.099, 0.089, 0, side * 0.102], [0.875, 0.106, 0.093, 0, side * 0.091]], legs);
  }
  const jacket = [[0.825, 0.114, 0.196], [0.88, 0.123, 0.206], [0.99, 0.121, 0.182], [1.03, 0.12, 0.179],
    [1.15, 0.126, 0.19], [1.19, 0.131, 0.195], [1.33, 0.133, 0.218], [1.431, 0.112, 0.201],
    [1.482, 0.075, 0.111], [1.497, 0.06, 0.068]];
  const jacketRings = directorProfile(jacket, sections);
  jacketRings[6][0][2] = 1.27;
  jacketRings[7][0] = [0.132, 0, 1.32];
  b.loft(jacketRings, VEST, 0, { sideMaterial: (layer, sector) => {
    const front = sector === 0 || sector === sections - 1;
    if (layer === 0 || layer === 8 || (front && layer === 7)) return [police ? UNIFORM : SHIRT, 0];
    if (layer === 2 || layer === 4) return [STRIPE, 0];
  } });
  b.tube([0, 0, 1.446], [0.012, 0, 1.566], 0.059, SKIN, 0, { sections });
  b.ellipsoid([0.016, 0, 1.624], [0.104, 0.088, 0.122], SKIN, 0, soft);
  if (detailed) {
    b.ellipsoid([0.108, 0, 1.603], [0.027, 0.024, 0.037], SKIN, 0, soft);
    for (const side of [-1, 1]) b.ellipsoid([0, side * 0.082, 1.61], [0.023, 0.018, 0.033], SKIN, 0, soft);
  }
  if (police) {
    b.ellipsoid([-0.015, 0, 1.747], [0.111, 0.108, 0.044], UNIFORM, 0, soft);
    b.ellipsoid([0.099, 0, 1.721], [0.072, 0.1, 0.014], DARK, 0, soft);
  } else {
    b.ellipsoid([0.033, 0, 1.706], [0.133, 0.11, 0.019], HELMET, 0, soft);
    b.ellipsoid([0.004, 0, 1.744], [0.12, 0.101, 0.062], HELMET, 0, soft);
  }
}

// Shoulder, elbow, cuff, palm center and palm radii, in metres on the right side.
const ARMS = {
  down: [[0, -0.184, 1.407], [-0.009, -0.255, 1.19], [0.022, -0.27, 0.95], [0.029, -0.273, 0.905], [0.039, 0.036, 0.061]],
  out: [[0, -0.185, SHOULDER_Z], [-0.022, -0.49, 1.389], [0.002, -0.744, 1.397], [0, -0.794, 1.406], [0.041, 0.062, 0.043]],
  wave: [[0, -0.184, 1.407], [-0.02, -0.459, 1.44], [0.013, -0.558, 1.657], [0.02, -0.579, 1.721], [0.044, 0.042, 0.075]],
  pat: [[0, -0.184, 1.407], [0.02, -0.363, 1.215], [0.02, -0.587, 1.084], [0.03, -0.641, 1.071], [0.062, 0.065, 0.027]],
  palm: [[0, -0.184, 1.407], [0.142, -0.296, 1.26], [0.359, -0.251, 1.433], [0.379, -0.245, 1.51], [0.029, 0.048, 0.095]],
  forward: [[0, -0.184, 1.407], [0.256, -0.229, 1.361], [0.525, -0.214, 1.399], [0.567, -0.214, 1.476], [0.033, 0.047, 0.097]],
  beckon: [[0, -0.184, 1.407], [-0.033, -0.283, 1.153], [0.242, -0.206, 1.143], [0.298, -0.173, 1.169], [0.075, 0.052, 0.041]],
};

const directorSide = ([x, y, z], side) => [x, -side * y, z];

function directorArm(b, gesture, side, sleeve, detailed) {
  const [shoulder, elbow, cuff, palm, radii] = ARMS[gesture];
  const sections = detailed ? 10 : 7;
  const stations = [[shoulder, 0.061], [v3.lerp(shoulder, elbow, 0.20), 0.078],
    [v3.lerp(shoulder, elbow, 0.8), 0.057], [elbow, 0.052],
    [v3.lerp(elbow, cuff, 0.24), 0.054], [cuff, 0.036]];
  const guide = ["palm", "forward", "beckon"].includes(gesture) ? [0, 1, 0] : [1, 0, 0];
  const centers = stations.map(([center]) => directorSide(center, side));
  const rings = stations.map(([, radius], i) => {
    const axis = v3.normalize(v3.sub(centers[Math.min(i + 1, centers.length - 1)], centers[Math.max(i - 1, 0)]));
    const u = v3.normalize(v3.cross(axis, guide)), v = v3.cross(axis, u);
    return Array.from({ length: sections }, (_, j) => {
      const angle = j * 2 * Math.PI / sections;
      return v3.add(centers[i], v3.add(v3.scale(u, radius * Math.cos(angle)), v3.scale(v, radius * Math.sin(angle))));
    });
  });
  b.loft(rings, sleeve);
  b.tube(directorSide(cuff, side), directorSide(palm, side), 0.03, SKIN, 0, { sections });
  b.ellipsoid(directorSide(palm, side), radii, SKIN, 0, { sections, rings: detailed ? 5 : 3 });
}

const STAFF_LENGTH_M = 1.0, FLAG_M = 0.6, BATON_M = 0.5;

function directorProp(b, side, from, to, radius, color, part = 0) {
  b.tube(directorSide(from, side), directorSide(to, side), radius, color, part, { sections: 8 });
}

function flagOut(b, side) {
  const y = -ARM_END_Y - STAFF_LENGTH_M + 0.05;
  const z = SHOULDER_Z + 0.012;
  directorProp(b, side, [0, y + STAFF_LENGTH_M, z], [0, y, z], 0.014, STAFF);
  // Cloth, not a board: folds that deepen away from the staff, and a free corner that hangs.
  const point = (across, drop) => directorSide([
    0.045 * Math.sin(across * 2.6 * Math.PI + drop * 2.2) * drop, y + across * FLAG_M + 0.05 * drop * drop * (1 - across),
    z - drop * FLAG_M * (1 - 0.1 * (1 - across) * drop) - 0.03 * Math.sin(across * Math.PI) * drop,
  ], side);
  const columns = 12, rows = 6, d = 1e-3;
  const normal = (across, drop) => {
    const n = v3.normalize(v3.cross(v3.sub(point(across + d, drop), point(across - d, drop)), v3.sub(point(across, drop + d), point(across, Math.max(0, drop - d)))));
    return n[0] * -side < 0 ? v3.scale(n, -1) : n;
  };
  for (let i = 0; i < columns; i++) for (let j = 0; j < rows; j++) {
    const corners = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(([c, r]) => [c / columns, r / rows]);
    const panel = corners.map(([across, drop]) => point(across, drop));
    const normals = corners.map(([across, drop]) => normal(across, drop));
    // Each side stands 2 mm off the middle: two faces in one place flicker into stripes.
    const off = turn => panel.map((p, k) => v3.add(p, v3.scale(normals[k], 0.002 * turn)));
    b.face(off(1), FLAG_RED, 0, normals);
    b.face(off(-1).reverse(), FLAG_RED, 0, normals.slice().reverse().map(n => v3.scale(n, -1)));
  }
}

// The lowered flag: the staff points down and the cloth hangs round its end in folds.
function flagLowered(b, side) {
  directorProp(b, side, [0.039, -0.285, 0.056], [0.039, -0.285, 1.056], 0.013, STAFF);
  const stations = [[0.075, 0.030, 0.052], [0.17, 0.052, 0.105], [0.30, 0.046, 0.088], [0.43, 0.035, 0.064], [0.56, 0.022, 0.034], [0.66, 0.014, 0.015]];
  const sections = 18;
  b.loft(stations.map(([height, rx, ry], row) => Array.from({ length: sections }, (_, j) => {
    const a = 2 * Math.PI * j / sections, fold = 1 + 0.38 * Math.cos(6 * a + row * 0.55);
    const hem = row === 0 ? 0.035 * Math.cos(3 * a) : 0;
    return directorSide([0.039 + rx * fold * Math.cos(a), -0.285 + ry * fold * Math.sin(a), height + hem], side);
  })), FLAG_RED);
}
const baton = {
  out: [[0, -ARM_END_Y + 0.03, 1.409], [0, -ARM_END_Y + 0.03 - BATON_M, 1.409]],
  wave: [[0.02, -0.585, 1.729], [0.027, -0.714, 1.96]],
  pat: [[0.03, -0.672, 1.073], [0.03, -0.672 - BATON_M, 1.063]],
};

// One figure: the gesture arm on side s (-1 right), the other arm on -s.
// What each arm does for a gesture, by side (-1 right, +1 left).
function directorGestures(role, gesture, s) {
  if (role === "police") {
    const [active, free] = gesture === "go" ? ["wave", "beckon"] :
      gesture === "all_stop" ? ["out", "out"] : ["forward", "down"];
    return { [s]: active, [-s]: free };
  }
  const active = gesture === "go" ? "wave" : gesture === "slow" ? "pat" : "out";
  return { [s]: active, [-s]: active === "out" ? "palm" : "down" };
}

// `propsOnly`: just the flag or baton, to go with a compiled person posed by directorArms().
function directorFigure(detailed, role, gesture, night, s = -1, propsOnly = false) {
  const b = new TemplateBuilder();
  const police = role === "police";
  const gestures = directorGestures(role, gesture, s);
  if (!propsOnly) {
    directorBody(b, detailed, police);
    for (const side of [s, -s]) directorArm(b, gestures[side], side, police ? UNIFORM : SHIRT, detailed);
  }
  if (!police) {
    const active = gestures[s];
    if (night) directorProp(b, s, ...baton[active], 0.022, "#ffffff", 2);
    else if (active === "out") flagOut(b, s);
    else flagLowered(b, -s);
  }
  return directorMesh(b);
}

const DIRECTOR_TEMPLATES = [
  ["director_flagger_stop", "flagger", "stop", false], ["director_flagger_go", "flagger", "go", false],
  ["director_flagger_slow", "flagger", "slow", false], ["director_flagger_stop_night", "flagger", "stop", true],
  ["director_flagger_go_night", "flagger", "go", true], ["director_flagger_slow_night", "flagger", "slow", true],
  ["director_police_stop", "police", "stop", false], ["director_police_go", "police", "go", false],
  ["director_police_all_stop", "police", "all_stop", false],
];

function directorTemplates(detailed) {
  const out = {};
  for (const [name, role, gesture, night] of DIRECTOR_TEMPLATES) {
    for (const [suffix, side] of [["", -1], ["_mirror", 1]]) {
      out[`${name}${suffix}`] = directorFigure(detailed, role, gesture, night, side);
      if (role === "flagger") out[`prop_${name}${suffix}`] = directorFigure(detailed, role, gesture, night, side, true);
    }
  }
  return out;
}

// Template of an observed director's gesture: flagger stop | go | slow (all_stop, the state at placement and between
// batches, shows stop), with _night after dark; police stop | go | all_stop (no night variant: no flag to swap). An
// unknown gesture shows stop. Nothing in the engine emits "slow" yet (directors.js observe: go, stop, all_stop).
export function directorTemplate(director, night) {
  const gesture = director?.gesture;
  if (director?.role === "police") return `director_police_${gesture === "go" || gesture === "all_stop" ? gesture : "stop"}`;
  return `director_flagger_${gesture === "go" || gesture === "slow" ? gesture : "stop"}${night ? "_night" : ""}`;
}

// The role of a director template and the directions of its two arms (upper, fore), for a person with a skeleton.
export function directorArms(template) {
  const [, role, gesture] = /^director_(police|flagger)_(all_stop|[a-z]+)/.exec(template);
  const gestures = directorGestures(role, gesture, template.endsWith("_mirror") ? 1 : -1);
  const arms = {};
  for (const [side, name] of Object.entries(gestures)) {
    const [shoulder, elbow, cuff] = ARMS[name].slice(0, 3).map(point => directorSide(point, Number(side)));
    arms[Number(side) < 0 ? "R" : "L"] = [v3.sub(elbow, shoulder), v3.sub(cuff, elbow)];
  }
  return { role, arms };
}

const midpoint = line => [(line[0][0] + line[1][0]) / 2, (line[0][1] + line[1][1]) / 2];

// Which side of a segment zone a lane is: A runs from zone_m[0] (A's entry line) toward zone_m[1].
function sideOfLane(director, laneId, lanes) {
  const line = lanes?.get(laneId);
  if (!line || line.length < 2 || !director.zone_m) return null;
  const a = midpoint(director.zone_m[0]), bMid = midpoint(director.zone_m[1]);
  let best = Infinity, heading = null;
  for (let i = 1; i < line.length; i++) {
    const p = line[i - 1], q = line[i];
    const d = Math.hypot((p[0] + q[0]) / 2 - a[0], (p[1] + q[1]) / 2 - a[1]);
    if (d < best) { best = d; heading = [q[0] - p[0], q[1] - p[1]]; }
  }
  return heading[0] * (bMid[0] - a[0]) + heading[1] * (bMid[1] - a[1]) >= 0 ? "A" : "B";
}

// Canonical template (gesture arm on the right, −y) unless the target lies to the figure's left.
function aimed(name, position, yaw, target) {
  if (!target) return name;
  const left = -Math.sin(yaw) * (target[0] - position[0]) + Math.cos(yaw) * (target[1] - position[1]);
  return left > 0 ? `${name}_mirror` : name;
}

// Figures for observation.directors: [{ id, template, position_m, yaw_rad, baton }], one per stand where observe()
// puts it (no offset invented: an officer stands at policeStand(), the junction centre in every layout, R13).
//  - Segment with two stands: the stand of the side being released waves (go), the other stops; while a side closes
//    and under all_stop both stop. Each stand's arm points to its own entry line (across its lane).
//  - Segment with one stand: the director's gesture (all_stop shows stop), the arm toward the entry line of the side
//    it faces (released or being stopped).
//  - Police: go turns the officer side-on with the arm toward the released approach (its lane end); stop faces it;
//    all_stop (changeover) keeps observe()'s yaw.
// `lanes`: Map laneId -> centreline [[x, y, z]…] (scene map), used to tell the facing lane's side and the approaches.
export function directorFigures(directors, { night = false, lanes = null } = {}) {
  const figures = [];
  for (const director of directors ?? []) {
    const baton = !!night && director.role !== "police";
    if (director.kind === "junction") {
      const position = director.position_m;
      const end = director.facing ? lanes?.get(director.facing)?.at(-1) : null;
      let yaw = director.yaw_rad ?? 0;
      if (end && director.gesture !== "all_stop") {
        const toward = Math.atan2(end[1] - position[1], end[0] - position[0]);
        yaw = director.gesture === "go" ? toward + Math.PI / 2 : toward;
      }
      figures.push({ id: `${director.id}:0`, template: directorTemplate(director, night), position_m: position, yaw_rad: yaw, baton: false });
      continue;
    }
    const stands = director.stands?.length ? director.stands : [{ side: "A", position_m: director.position_m, yaw_rad: director.yaw_rad }];
    const entries = director.zone_m ? { A: midpoint(director.zone_m[0]), B: midpoint(director.zone_m[1]) } : {};
    const facingSide = director.facing ? sideOfLane(director, director.facing, lanes) : null;
    stands.forEach((stand, k) => {
      let gesture, target;
      if (stands.length > 1) {
        gesture = director.gesture === "go" && stand.side === facingSide ? "go" : "stop";
        target = entries[stand.side] ?? null;
      } else {
        gesture = director.gesture === "all_stop" ? "stop" : director.gesture;
        target = facingSide ? entries[facingSide] : null;
      }
      const name = directorTemplate({ role: director.role, gesture }, night);
      figures.push({ id: `${director.id}:${k}`, template: aimed(name, stand.position_m, stand.yaw_rad ?? 0, target), position_m: stand.position_m,
        yaw_rad: stand.yaw_rad ?? 0, baton });
    });
  }
  return figures;
}

export const TIERS = ["minimal", "detailed"];

export function buildTemplates(tier) {
  const detailed = tier === "detailed";
  const variants = buildVariantTemplates(detailed);
  return {
    // Keep a class silhouette available for records without a vehicle variant.
    ...variants,
    car: car(detailed),
    motorcycle: motorcycle(detailed),
    motorcycle_riderless: motorcycle(detailed, false),
    pedestrian: pedestrian(detailed),
    wheel_object: wheelObject(),
    mounted_wheel: wheelObject({ mounted: true }),
    spinning_wheel: wheelObject({ spinning: true }),
    debris: debris(),
    pole: roadsidePole(),
    pole_housing: poleHousing(detailed),
    pole_tube: poleTube(detailed),
    pole_slipbase: poleSlipbase(),
    pole_slipbase_bolt: slipbaseBoltHead(),
    guardrail: guardrail(),
    heavy_vehicle: heavy(detailed),
    bus: variants.city_bus,
    articulated_vehicle: semiCombination(null, detailed),
    tractor_unit: tractorUnit(detailed),
    trailer_unit: semiTrailer(detailed),
    trailer_body: semiTrailer(detailed, "body"),
    trailer_axles: semiTrailer(detailed, "axles"),
    trailer_axle: trailerAxle(detailed),
    trailer_axle_beam: trailerAxle(detailed, true),
    trailer_axle_wheel: trailerAxleWheel(detailed),
    obstacle: obstacle(),
    ...directorTemplates(detailed),
    generic: generic(),
    shadow: shadow(),
  };
}

// Height for an entity that carries none, from the library's legacy snapshot (`render_height`).
export const DEFAULT_HEIGHT = Object.fromEntries(Object.entries(legacyTable("render_height")).map(([type, row]) => [type, row.height]));

// Glow sprite templates: one camera-facing quad per lamp. Vertex layout matches templates (11 floats):
// anchor xyz, corner x/y and kind in the normal slot (0 head, 1 tail/brake, 2 street lamp), rgb tint.
export function glowSprites(anchors) {
  const data = [];
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
  for (const { p, kind, rgb } of anchors) {
    for (const [cx, cy] of corners) data.push(p[0], p[1], p[2], cx, cy, kind, rgb[0], rgb[1], rgb[2], 1, 0);
  }
  return new Float32Array(data);
}

const HEAD = [1.0, 0.93, 0.78];
const TAIL = [1.0, 0.12, 0.06];
// Glow sprites from lamp anchors [{ p, kind }] (mesh-assets.js).
export const lampGlow = lamps => glowSprites(lamps.map(({ p, kind }) => ({ p, kind, rgb: kind ? TAIL : HEAD })));
function pairGlow(front, rear, z, width) {
  return glowSprites([
    { p: [front + 0.02, -width, z], kind: 0, rgb: HEAD }, { p: [front + 0.02, width, z], kind: 0, rgb: HEAD },
    { p: [rear - 0.02, -width - 0.02, z], kind: 1, rgb: TAIL }, { p: [rear - 0.02, width + 0.02, z], kind: 1, rgb: TAIL },
  ]);
}

// Per agent type (unit-box anchors matching the lamp meshes above). Types without lamps get none.
export function buildGlowTemplates() {
  const car = pairGlow(0.5, -0.5, 0.385, 0.3);
  const heavy = pairGlow(0.5, -0.5, 0.26, 0.36);
  const articulated = pairGlow(0.5, -0.5, 0.285, 0.36);
  const motorcycle = glowSprites([{ p: [0.5, 0, 0.44], kind: 0, rgb: HEAD }, { p: [-0.5, 0, 0.45], kind: 1, rgb: TAIL }]);
  const glow = { car, motorcycle, motorcycle_riderless: motorcycle, heavy_vehicle: heavy, bus: heavy, articulated_vehicle: articulated, generic: car };
  for (const [name, spec] of VARIANT_GLOW) {
    if (glow[name]) continue;
    if (spec.pair) glow[name] = pairGlow(0.5, -0.5, spec.pair[0], spec.pair[1]);
    else if (spec.head) glow[name] = glowSprites([{ p: spec.head, kind: 0, rgb: HEAD }]);
    else glow[name] = glow[spec.bike];
  }
  return glow;
}
