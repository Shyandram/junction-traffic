// Agent templates in a unit box (x forward [-0.5, 0.5], y left [-0.5, 0.5], z up [0, 1]).
// Scaled per instance by length/width/height. Two tiers: "minimal" (readable volumes, heading and
// lamps) and "detailed" (wheels, glazing, mirrors, rider and limbs). Add new tiers in TIERS below.
// Class templates (car, heavy_vehicle, ...) draw class-mode agents; variant templates (sedan, taxi, city_bus, ...)
// live in vehicle-templates.js and draw library variants, with a lookup that falls back to the class template.
import { legacyTable } from "../../../library/engine-tables.js";
import { DARK, GLASS, SKIN, TRIM, TYRE, TemplateBuilder, lamps, wheels } from "./template-builder.js";
import { VARIANT_COLOR, VARIANT_GLOW, VARIANT_LABEL, VARIANT_TEMPLATE, buildVariantTemplates, variantLayout } from "./vehicle-templates.js";

export { TemplateBuilder, VARIANT_TEMPLATE, variantLayout };

// Template lookup, per agent per frame: the variant's library template, else the type's, else generic. `names` is anything
// with `has` (the renderer's model Map, or a Set of names). A motorcycle whose rider came off takes the variant's
// riderless bike, else the class one. No allocation: the variant → template table is built once at load.
export function resolveTemplate(names, agent, riderless = false) {
  const entry = VARIANT_TEMPLATE.get(agent.variant);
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

function car(detailed) {
  const b = new TemplateBuilder();
  b.box([-0.5, -0.5, 0.14], [0.5, 0.5, 0.5], "#ffffff", 1, { taperX: [0.02, 0.05] });
  b.box([-0.33, -0.46, 0.5], [0.2, 0.46, 0.93], GLASS, 0, { taperX: [0.08, 0.13], taperY: 0.05 });
  b.box([-0.25, -0.41, 0.93], [0.07, 0.41, 0.97], "#ffffff", 1);
  lamps(b, 0.5, -0.5, 0.34, 0.43);
  wheels(b, [-0.31, 0.31], 0.3, 0.02);
  if (detailed) {
    b.box([-0.52, -0.49, 0.1], [-0.47, 0.49, 0.24], TRIM, 0);
    b.box([0.47, -0.49, 0.1], [0.52, 0.49, 0.24], TRIM, 0);
    b.box([0.12, -0.56, 0.52], [0.17, -0.5, 0.6], "#ffffff", 1);
    b.box([0.12, 0.5, 0.52], [0.17, 0.56, 0.6], "#ffffff", 1);
    b.box([-0.07, -0.465, 0.5], [-0.03, 0.465, 0.9], "#ffffff", 1, { taperY: 0.05 });
    for (const x of [-0.31, 0.31]) {
      for (const side of [-1, 1]) {
        const y = side * 0.505;
        b.box([x - 0.05, y - 0.006, 0.1], [x + 0.05, y + 0.006, 0.2], "#b9bdbf", 0);
      }
    }
  }
  return b.result();
}

// `rider` false: the motorcycle after its rider came off in a crash (bike, seat and handlebar only).
function motorcycle(detailed, rider = true) {
  const b = new TemplateBuilder();
  b.box([0.27, -0.09, 0], [0.47, 0.09, 0.38], TYRE, 0);
  b.box([-0.47, -0.1, 0], [-0.27, 0.1, 0.38], TYRE, 0);
  b.box([-0.32, -0.2, 0.22], [0.3, 0.2, 0.5], "#ffffff", 1, { taperX: [0.04, 0.08] });
  b.box([-0.32, -0.17, 0.5], [0.0, 0.17, 0.56], DARK, 0);
  if (rider) {
    b.box([-0.22, -0.34, 0.55], [0.06, 0.34, 0.86], "#3a4a52", 0, { taperX: [0.02, 0.05], taperY: 0.05 });
    b.box([-0.13, -0.22, 0.86], [0.08, 0.22, 1.0], "#e4e0d6", 0, { taperX: [0.02, 0.02], taperY: 0.02 });
  }
  b.box([0.46, -0.1, 0.4], [0.5, 0.1, 0.48], "#ffffff", 3);
  b.box([-0.5, -0.1, 0.42], [-0.46, 0.1, 0.48], "#ffffff", 2);
  b.box([-0.5, -0.2, 0.42], [-0.47, -0.13, 0.47], "#ffffff", 4);
  b.box([-0.5, 0.13, 0.42], [-0.47, 0.2, 0.47], "#ffffff", 4);
  if (detailed) {
    b.box([0.18, -0.5, 0.6], [0.24, 0.5, 0.64], DARK, 0);
  }
  if (detailed && rider) {
    b.box([0.0, -0.42, 0.62], [0.22, -0.32, 0.72], "#3a4a52", 0);
    b.box([0.0, 0.32, 0.62], [0.22, 0.42, 0.72], "#3a4a52", 0);
    b.box([-0.1, -0.34, 0.3], [0.12, -0.24, 0.55], "#2b3236", 0);
    b.box([-0.1, 0.24, 0.3], [0.12, 0.34, 0.55], "#2b3236", 0);
    b.box([0.06, -0.08, 0.95], [0.1, 0.08, 0.98], GLASS, 0);
  }
  return b.result();
}

function pedestrian(detailed) {
  const b = new TemplateBuilder();
  if (detailed) {
    b.box([-0.14, -0.3, 0], [0.14, -0.04, 0.48], DARK, 0);
    b.box([-0.14, 0.04, 0], [0.14, 0.3, 0.48], DARK, 0);
    b.box([-0.12, -0.5, 0.52], [0.12, -0.38, 0.82], "#ffffff", 1);
    b.box([-0.12, 0.38, 0.52], [0.12, 0.5, 0.82], "#ffffff", 1);
  } else {
    b.box([-0.16, -0.3, 0], [0.16, 0.3, 0.48], DARK, 0);
  }
  b.box([-0.22, -0.38, 0.47], [0.22, 0.38, 0.85], "#ffffff", 1, { taperY: 0.03 });
  b.box([-0.17, -0.2, 0.86], [0.2, 0.2, 1.0], SKIN, 0);
  b.box([0.19, -0.12, 0.9], [0.21, 0.12, 0.96], "#3a2f28", 0);
  return b.result();
}

function heavy(detailed) {
  const b = new TemplateBuilder();
  b.box([0.3, -0.5, 0.12], [0.5, 0.5, 0.78], "#ffffff", 1, { taperX: [0, 0.02] });
  b.box([0.47, -0.45, 0.48], [0.505, 0.45, 0.74], GLASS, 0);
  b.box([-0.5, -0.5, 0.16], [0.28, 0.5, 1.0], "#d9d6cc", 0);
  lamps(b, 0.5, -0.5, 0.22, 0.3, 0.36);
  wheels(b, [-0.36, -0.22, 0.38], 0.16, 0.02, 0.12);
  if (detailed) {
    b.box([-0.5, -0.505, 0.18], [0.28, -0.495, 0.25], "#c24c33", 0);
    b.box([-0.5, 0.495, 0.18], [0.28, 0.505, 0.25], "#c24c33", 0);
    b.box([0.42, -0.56, 0.5], [0.45, -0.5, 0.64], DARK, 0);
    b.box([0.42, 0.5, 0.5], [0.45, 0.56, 0.64], DARK, 0);
  }
  return b.result();
}

function articulated(detailed) {
  const b = new TemplateBuilder();
  b.box([0.34, -0.5, 0.1], [0.5, 0.5, 0.74], "#ffffff", 1, { taperX: [0, 0.015] });
  b.box([0.485, -0.44, 0.46], [0.505, 0.44, 0.7], GLASS, 0);
  b.box([-0.5, -0.5, 0.22], [0.31, 0.5, 1.0], "#cfd3d1", 0);
  b.box([0.29, -0.3, 0.12], [0.36, 0.3, 0.24], DARK, 0);
  lamps(b, 0.5, -0.5, 0.25, 0.32, 0.36);
  wheels(b, [-0.43, -0.35, 0.22, 0.42], 0.12, 0.02, 0.12);
  if (detailed) {
    for (const x of [-0.3, -0.1, 0.1]) b.box([x - 0.004, -0.505, 0.24], [x + 0.004, 0.505, 0.98], "#aab0ae", 0);
  }
  return b.result();
}

function obstacle() {
  const b = new TemplateBuilder();
  b.box([-0.5, -0.5, 0], [0.5, 0.5, 0.45], "#ffffff", 1);
  for (const z of [0.5, 0.72]) b.box([-0.5, -0.45, z], [0.5, 0.45, z + 0.14], "#f2efe6", 0);
  b.box([-0.45, -0.1, 0.45], [-0.38, 0.1, 1.0], DARK, 0);
  b.box([0.38, -0.1, 0.45], [0.45, 0.1, 1.0], DARK, 0);
  return b.result();
}

// Bicycle: two thin wheels, a frame bar and the rider, no fairing (unit box scaled to length × width × height).
function bicycle(detailed) {
  const b = new TemplateBuilder();
  for (const x of [0.3, -0.3]) b.box([x - 0.2, -0.03, 0], [x + 0.2, 0.03, 0.4], TYRE, 0);
  b.box([-0.32, -0.04, 0.3], [0.32, 0.04, 0.36], "#ffffff", 1);
  b.box([-0.12, -0.04, 0.32], [-0.06, 0.04, 0.5], "#ffffff", 1);
  b.box([0.22, -0.3, 0.5], [0.26, 0.3, 0.54], DARK, 0);
  b.box([-0.16, -0.24, 0.5], [0.08, 0.24, 0.84], "#3a4a52", 0, { taperX: [0.02, 0.05], taperY: 0.05 });
  b.box([-0.08, -0.16, 0.86], [0.1, 0.16, 1.0], "#e4e0d6", 0, { taperX: [0.02, 0.02], taperY: 0.02 });
  if (detailed) {
    b.box([-0.2, -0.22, 0.12], [-0.06, -0.14, 0.5], DARK, 0);
    b.box([-0.2, 0.14, 0.12], [-0.06, 0.22, 0.5], DARK, 0);
  }
  b.box([0.49, -0.03, 0.44], [0.51, 0.03, 0.48], "#ffffff", 3);
  return b.result();
}

// Detached wheel lying or rolling: tyre with a lighter hub on both faces.
function wheelObject() {
  const b = new TemplateBuilder();
  b.box([-0.5, -0.5, 0], [0.5, 0.5, 1], TYRE, 0);
  b.box([-0.22, -0.52, 0.28], [0.22, 0.52, 0.72], "#b9bdbf", 0);
  return b.result();
}

// Scattered debris: a few low irregular pieces within the footprint.
function debris() {
  const b = new TemplateBuilder();
  b.box([-0.5, -0.3, 0], [0.1, 0.4, 0.5], "#ffffff", 1);
  b.box([0.0, -0.5, 0], [0.5, 0.05, 0.8], "#ffffff", 1, { taperX: [0.1, 0.2] });
  b.box([-0.2, 0.2, 0], [0.35, 0.5, 0.35], DARK, 0);
  return b.result();
}

function generic() {
  const b = new TemplateBuilder();
  b.box([-0.5, -0.5, 0], [0.5, 0.5, 1], "#ffffff", 1, { taperX: [0, 0.15] });
  return b.result();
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

function metricBox(b, min, max, color, part = 0, taperY = 0) {
  const { length_m: L, width_m: W, height_m: H } = DIRECTOR_BOX;
  b.box([min[0] / L, min[1] / W, min[2] / H], [max[0] / L, max[1] / W, max[2] / H], color, part, { taperY: taperY / W });
}

// Gesture side: s = -1 is the right (canonical), +1 the left. Boxes are given for the right and flipped by `s`.
function sided(b, s, min, max, color, part = 0) {
  const y0 = min[1] * -s, y1 = max[1] * -s;
  metricBox(b, [min[0], Math.min(y0, y1), min[2]], [max[0], Math.max(y0, y1), max[2]], color, part);
}

// The body of pedestrian(detailed) in metres (its unit box scaled to 0.5 × 0.6 × 1.75 m), without arms.
function directorBody(b, detailed, police) {
  const legs = police ? UNIFORM : DARK;
  metricBox(b, [-0.07, -0.18, 0], [0.07, -0.024, 0.84], legs);
  metricBox(b, [-0.07, 0.024, 0], [0.07, 0.18, 0.84], legs);
  metricBox(b, [-0.11, -0.228, 0.8225], [0.11, 0.228, 1.4875], police ? UNIFORM : SHIRT, 0, 0.018);
  metricBox(b, [-0.12, -0.236, 0.86], [0.12, 0.236, 1.42], VEST, 0, 0.012);
  if (detailed) for (const z of [0.98, 1.16]) metricBox(b, [-0.125, -0.24, z], [0.125, 0.24, z + 0.04], STRIPE);
  metricBox(b, [-0.085, -0.12, 1.505], [0.1, 0.12, 1.75], SKIN);
  if (detailed) metricBox(b, [0.095, -0.072, 1.575], [0.105, 0.072, 1.68], "#3a2f28");
  if (police) {
    metricBox(b, [-0.1, -0.13, 1.7], [0.11, 0.13, 1.79], UNIFORM);       // cap
    if (detailed) metricBox(b, [0.1, -0.11, 1.7], [0.17, 0.11, 1.72], DARK); // peak
  } else if (detailed) {
    metricBox(b, [-0.11, -0.14, 1.69], [0.13, 0.14, 1.8], HELMET);
  }
}

// Arms, on side s (-1 right, +1 left). The y extents are given for the right side.
const ARMS = {
  down: (b, s, sleeve) => { sided(b, s, [-0.06, -0.3, 0.91], [0.06, -0.228, 1.435], sleeve); sided(b, s, [-0.05, -0.3, 0.84], [0.05, -0.24, 0.91], SKIN); },
  out: (b, s, sleeve) => { sided(b, s, [-0.045, -ARM_END_Y + 0.08, SHOULDER_Z - 0.04], [0.045, -0.228, SHOULDER_Z + 0.04], sleeve);
    sided(b, s, [-0.04, -ARM_END_Y, SHOULDER_Z - 0.05], [0.04, -ARM_END_Y + 0.08, SHOULDER_Z + 0.06], SKIN); },
  // Waving: upper arm out, forearm raised.
  wave: (b, s, sleeve) => { sided(b, s, [-0.045, -0.52, SHOULDER_Z], [0.045, -0.228, SHOULDER_Z + 0.08], sleeve);
    sided(b, s, [-0.04, -0.6, SHOULDER_Z + 0.04], [0.04, -0.52, 1.68], sleeve); sided(b, s, [-0.04, -0.61, 1.68], [0.04, -0.51, 1.78], SKIN); },
  // Pressing down (slow): the arm out and down, palm flat.
  pat: (b, s, sleeve) => { sided(b, s, [-0.045, -0.6, 1.06], [0.045, -0.228, 1.14], sleeve);
    sided(b, s, [-0.07, -0.7, 1.04], [0.07, -0.6, 1.08], SKIN); },
  // Palm raised toward the traffic in front (the free hand of a flagger's stop).
  palm: (b, s, sleeve) => { sided(b, s, [0, -0.24, 1.44], [0.42, -0.16, 1.52], sleeve); sided(b, s, [0.42, -0.25, 1.44], [0.46, -0.15, 1.66], SKIN); },
  // Arm straight forward, palm up toward the traffic (police stop).
  forward: (b, s, sleeve) => { sided(b, s, [0, -0.24, SHOULDER_Z - 0.04], [0.56, -0.16, SHOULDER_Z + 0.04], sleeve);
    sided(b, s, [0.56, -0.25, SHOULDER_Z - 0.04], [0.6, -0.15, SHOULDER_Z + 0.16], SKIN); },
  // Forearm across the waist, beckoning (police go, free hand).
  beckon: (b, s, sleeve) => { sided(b, s, [-0.05, -0.3, 1.16], [0.05, -0.228, 1.435], sleeve); sided(b, s, [0.05, -0.28, 1.12], [0.36, -0.2, 1.2], sleeve);
    sided(b, s, [0.36, -0.28, 1.12], [0.43, -0.2, 1.22], SKIN); },
};

const STAFF_LENGTH_M = 1.0, FLAG_M = 0.6, BATON_M = 0.5;

// Held items on side s.
function flagOut(b, s) { // staff level from the outstretched hand, flag hanging below its outer part
  const y0 = ARM_END_Y - 0.05;
  sided(b, s, [-0.015, -(y0 + STAFF_LENGTH_M), SHOULDER_Z - 0.01], [0.015, -y0, SHOULDER_Z + 0.03], STAFF);
  sided(b, s, [-0.006, -(y0 + STAFF_LENGTH_M), SHOULDER_Z - 0.01 - FLAG_M], [0.006, -(y0 + STAFF_LENGTH_M - FLAG_M), SHOULDER_Z - 0.01], FLAG_RED);
}
function flagLowered(b, s) { // staff down along the leg, the flag furled
  sided(b, s, [0.02, -0.29, 0.05], [0.05, -0.26, 0.9], STAFF);
  sided(b, s, [0.0, -0.31, 0.08], [0.07, -0.25, 0.5], FLAG_RED);
}
const baton = {
  out: (b, s) => sided(b, s, [-0.022, -(ARM_END_Y + BATON_M), SHOULDER_Z - 0.02], [0.022, -ARM_END_Y + 0.02, SHOULDER_Z + 0.03], "#ffffff", 2),
  wave: (b, s) => sided(b, s, [-0.022, -0.62, 1.74], [0.022, -0.56, 1.74 + 0.24], "#ffffff", 2),
  pat: (b, s) => sided(b, s, [-0.022, -0.7 - BATON_M, 1.04], [0.022, -0.68, 1.09], "#ffffff", 2),
};

// One figure: the gesture arm on side s (-1 right), the other arm on -s.
function directorFigure(detailed, role, gesture, night, s = -1) {
  const b = new TemplateBuilder();
  const police = role === "police";
  directorBody(b, detailed, police);
  const sleeve = police ? UNIFORM : SHIRT;
  if (police) {
    if (gesture === "go") { ARMS.wave(b, s, sleeve); ARMS.beckon(b, -s, sleeve); }
    else if (gesture === "all_stop") { ARMS.out(b, s, sleeve); ARMS.out(b, -s, sleeve); }
    else { ARMS.forward(b, s, sleeve); ARMS.down(b, -s, sleeve); }
    return b.result();
  }
  if (gesture === "go") {
    ARMS.wave(b, s, sleeve);
    if (night) { baton.wave(b, s); ARMS.down(b, -s, sleeve); } else { ARMS.down(b, -s, sleeve); flagLowered(b, -s); }
  } else if (gesture === "slow") {
    ARMS.pat(b, s, sleeve);
    if (night) baton.pat(b, s);
    ARMS.down(b, -s, sleeve);
    if (!night) flagLowered(b, -s);
  } else {
    ARMS.out(b, s, sleeve);
    if (night) baton.out(b, s); else flagOut(b, s);
    ARMS.palm(b, -s, sleeve);
  }
  return b.result();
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
    out[name] = directorFigure(detailed, role, gesture, night, -1);
    out[`${name}_mirror`] = directorFigure(detailed, role, gesture, night, 1);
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
  return {
    // Variant templates first: where a name is also a class key (bicycle) the class template wins, and it is identical.
    ...buildVariantTemplates(detailed),
    car: car(detailed),
    motorcycle: motorcycle(detailed),
    motorcycle_riderless: motorcycle(detailed, false),
    bicycle: bicycle(detailed),
    pedestrian: pedestrian(detailed),
    wheel_object: wheelObject(),
    debris: debris(),
    heavy_vehicle: heavy(detailed),
    bus: heavy(detailed),
    articulated_vehicle: articulated(detailed),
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
function pairGlow(front, rear, z, width) {
  return glowSprites([
    { p: [front + 0.02, -width, z], kind: 0, rgb: HEAD }, { p: [front + 0.02, width, z], kind: 0, rgb: HEAD },
    { p: [rear - 0.02, -width - 0.02, z], kind: 1, rgb: TAIL }, { p: [rear - 0.02, width + 0.02, z], kind: 1, rgb: TAIL },
  ]);
}

// Per agent type (unit-box anchors matching the lamp boxes above). Types without lamps get none.
export function buildGlowTemplates() {
  const car = pairGlow(0.5, -0.5, 0.385, 0.3);
  const heavy = pairGlow(0.5, -0.5, 0.26, 0.36);
  const articulated = pairGlow(0.5, -0.5, 0.285, 0.36);
  const motorcycle = glowSprites([{ p: [0.5, 0, 0.44], kind: 0, rgb: HEAD }, { p: [-0.5, 0, 0.45], kind: 1, rgb: TAIL }]);
  const bicycle = glowSprites([{ p: [0.52, 0, 0.46], kind: 0, rgb: HEAD }]);
  const glow = { car, motorcycle, motorcycle_riderless: motorcycle, bicycle, heavy_vehicle: heavy, bus: heavy, articulated_vehicle: articulated, generic: car };
  for (const [name, spec] of VARIANT_GLOW) {
    if (!glow[name]) glow[name] = spec.pair ? pairGlow(0.5, -0.5, spec.pair[0], spec.pair[1]) : glow[spec.bike];
  }
  return glow;
}