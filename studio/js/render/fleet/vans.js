// A short delivery van and a long-wheelbase Taiwanese rescue conversion. Both use the library
// wheelbase, overall dimensions and overhangs where known. Fit-out, markings and cut lines are
// original design assumptions, with no copied badge, agency crest or identifiable plate.
import { COUNTRIES } from "../../countries/index.js";
import { variantLayout } from "../vehicle-templates.js";
import { fittings, windows } from "./cabin.js";
import { sides } from "./geometry.js";

// Small segmented numerals on the opaque rear quarter and rear doors. Each side reads outwards.
function number119(b, at, width) {
  const segments = [[0, 2, 1, 2], [1, 2, 1, 1], [1, 1, 1, 0], [0, 0, 1, 0], [0, 1, 0, 0], [0, 2, 0, 1], [0, 1, 1, 1]];
  for (const [i, digit] of ["12", "12", "012356"].entries()) for (const code of digit) {
    const [x, y, u, v] = segments[code];
    const point = (a, h) => at((i * 1.46 + a - 2.35) * width, (h - 1) * width);
    b.rod(point(x, y), point(u, v), width * 0.153, "red");
  }
}

function rescueKit(b, spec, rear, belt, top) {
  const [length, width, height] = spec.size_m, half = width / 2;
  const bar = spec.screen - 0.709;
  b.block([bar, 0, height + 0.022], [0.345, 1.281, 0.058], "black", 0, 0.108);
  b.block([bar, 0, height + 0.08], [0.26, 0.353, 0.089], "white", 0, 0.022);
  b.block([rear + 0.82, 0, height + 0.029], [0.624, 0.674, 0.087], "white", 0, 0.075);
  for (const s of sides) {
    const bank = s > 0 ? 15 : 16;
    b.block([bar, s * 0.41, height + 0.086], [0.284, 0.467, 0.09], "signal", bank, 0.089);
    b.block([rear + 0.168, s * 0.517, height - 0.139], [0.092, 0.357, 0.109], "signal", bank, 0.034);
    b.block([length / 2 - 0.064, s * 0.309, 0.665], [0.072, 0.159, 0.043], "signal", bank, 0.012);
    if (b.far) continue;
    for (const x of [rear + 0.55, -0.068, bar]) {
      b.block([x, s * (half - 0.113), height - 0.139], [0.319, 0.066, 0.101], "black", 0, 0.022);
      b.block([x, s * (half - 0.084), height - 0.139], [0.269, 0.036, 0.071], "signal", bank, 0.017);
    }
    for (let i = 1; i < 6; i++) b.block([bar, s * (0.175 + i * 0.078), height + 0.092], [0.287, 0.007, 0.092], "red");
    const quarter = rear + 0.839;
    const onSide = (x, z) => [quarter - x * s, s * (belt[3] + (top[3] - belt[3]) * (z + 0.292) / (top[0] - belt[0]) + 0.006), belt[0] + 0.292 + z];
    number119(b, onSide, 0.158);
    // Reflective side stripes follow the changing width of the lower shell.
    const tail = rear + 0.128, nose = spec.screen + 0.204;
    for (const [lo, hi] of [[0.807, 0.926], [0.946, 0.964]]) {
      const y = z => s * (half - (z - 0.792) * 0.021 / (belt[0] - 0.792) + 0.004);
      const stripe = [[tail, y(lo), lo], [nose, y(lo), lo], [nose, y(hi), hi], [tail, y(hi), hi]];
      b.face(s > 0 ? stripe.reverse() : stripe, "red");
      b.face([[rear - 0.005, 0, lo], [rear - 0.005, s * 0.814, lo], [rear - 0.005, s * 0.814, hi], [rear - 0.005, 0, hi]], "red");
    }
    for (let i = 0; i < 5; i++) {
      const a = i * 0.15, c = a + 0.073;
      const point = (y, z) => [rear - 0.009, s * y, z];
      b.face([point(a, 0.43), point(c, 0.43), point(c + 0.121, 0.66), point(a + 0.121, 0.66)], "red");
    }
  }
  if (b.near) {
    for (let i = -2; i <= 2; i++) b.block([rear + 0.503, i * 0.104, height + 0.043], [0.02, 0.067, 0.024], "steel");
    b.rod([bar - 0.263, 0.009, height - 0.016], [bar - 0.345, 0.009, height + 0.148], 0.008, "black");
  }
}

function van(b, spec) {
  const [length, width, height] = spec.size_m, front = length / 2, rear = -front, half = width / 2;
  const rescue = spec.draws.includes("car.ambulance"), door = spec.eye[0] - 0.313;
  const belt = [spec.sill, rear, spec.screen, half - 0.021, 0.118];
  const top = [height - 0.223, rear + 0.093, spec.screen - 0.504, half - 0.089, 0.129];
  const mid = rescue ? rear + 1.539 : rear + 0.928;
  // Raised bonnet joins the foot of the windscreen. Plate and bumper lips project only a few mm.
  b.shell([[0.191, rear + 0.045, front - 0.052, half - 0.082, 0.134],
    [0.245, rear, front, half - 0.026, 0.147], [0.471, rear, front, half - 0.005, 0.141],
    [0.792, rear, front - 0.098, half, 0.114], [0.858, rear, front - 0.179, half - 0.005, 0.119], belt],
  "paint", { top: !b.near, axles: spec.axles, band: i => i === 0 ? "frame" : b.far && rescue && i === 3 ? "red" : undefined,
    decals: (s, patch) => {
      if (!b.near) return;
      for (const x of [mid, door, spec.screen - 0.129]) {
        const bottom = x < 0 ? 0.769 : x === door ? 0.337 : 0.781;
        // Above the 4 mm reflective stripes of the rescue version.
        patch(x - 0.007, x + 0.007, bottom, belt[0], "frame", 0.008);
      }
    } });
  windows(b, belt, top, [[mid, mid + 0.005, 0.093], [door, door + 0.009, 0.089]], { blind: true });
  b.shell([top, [height - 0.129, rear + 0.131, spec.screen - 0.533, half - 0.093, 0.14],
    [height - 0.043, rear + 0.19, spec.screen - 0.578, half - 0.147, 0.15],
    [height, rear + 0.288, spec.screen - 0.68, half - 0.252, 0.196]], "paint");
  const grille = (x, z, w, h, material) => b.block([front - x, 0, z], [0.103, w, h], material, 0, 0.036);
  grille(0.093, 0.671, 0.921, 0.207, "black");
  grille(0.035, 0.369, 1.027, 0.147, "black");
  b.block([rear + 0.006, 0, 0.303], [0.119, width - 0.118, 0.129], "trim", 0, 0.052);
  for (const s of sides) {
    const lamp = (x, y, z, w, h, m, id = 0) => b.block([x, s * y, z], [0.059, w, h], m, id, 0.022);
    lamp(front - 0.066, 0.608, 0.692, 0.371, 0.16, "frame");
    lamp(front - 0.046, 0.577, 0.714, 0.239, 0.079, "lamp", 3);
    lamp(front - 0.049, 0.748, 0.71, 0.089, 0.084, "amber", 4);
    lamp(rear + 0.017, half - 0.149, 0.991, 0.116, 0.468, "red", 2);
    lamp(rear - 0.004, half - 0.149, 1.071, 0.109, 0.087, "amber", 4);
    if (b.far) continue;
    lamp(front - 0.035, 0.652, 0.391, 0.219, 0.077, "black");
    lamp(front - 0.019, 0.659, 0.39, 0.16, 0.036, "bright");
    lamp(rear - 0.002, half - 0.149, 0.893, 0.111, 0.045, "bright");
    b.rod([rear, s * (belt[3] - belt[4] - 0.034), belt[0]], [top[1], s * (top[3] - top[4] - 0.034), top[0]], 0.038, "paint");
    b.rod([mid, s * belt[3], 1.117], [mid + 0.005, s * top[3], top[0]], 0.017, "black");
    // Privacy inserts sit inside the window plane, leaving a clear opening above.
    const sideGlass = (x, z) => [x, s * (belt[3] + (top[3] - belt[3]) * (z - belt[0]) / (top[0] - belt[0]) - 0.024), z];
    const pane = [sideGlass(mid, belt[0]), sideGlass(door, belt[0]), sideGlass(door, top[0] - 0.123), sideGlass(mid, top[0] - 0.123)];
    b.face(s > 0 ? pane.reverse() : pane, "tint");
    b.block([rear + 0.586, s * half, 0.756], [0.893, 0.016, 0.038], "trim");
    b.block([0.014, s * (half - 0.012), 0.327], [spec.axles[0][0] - spec.axles[1][0] - 0.869, 0.047, 0.062], "trim");
    if (b.near) {
      for (const x of [door - 0.169, door + 0.168]) {
        b.block([x, s * (half - 0.002), 1.018], [0.174, 0.048, 0.044], "black", 0, 0.018);
        b.block([x, s * (half + 0.022), 1.026], [0.142, 0.015, 0.017], "alloy");
      }
      for (const z of [0.524, 1.562]) b.block([rear + 0.018, s * (half - 0.219), z], [0.062, 0.075, 0.053], "trim");
      b.rod([rear + 0.004, s * 0.053, 1.261], [rear + 0.009, s * 0.58, 1.292], 0.011, "black");
    }
  }
  if (!b.far) {
    for (let j = 0; j < 3; j++) grille(0.066 + j * 0.008, 0.613 + j * 0.061, 0.864, 0.012, "alloy");
    grille(0.028, 0.511, 0.369, 0.139, "white");
    b.block([rear - 0.021, 0.336, 0.563], [0.028, 0.426, 0.165], "trim");
    b.block([rear - 0.042, 0.336, 0.563], [0.02, 0.369, 0.136], "white");
    b.block([rear - 0.013, -0.132, 1.042], [0.047, 0.187, 0.048], "black");
    b.rod([rear - 0.01, 0, 0.357], [rear - 0.01, 0, belt[0]], 0.008, "black");
    b.rod([rear - 0.006, 0, belt[0]], [top[1], 0, top[0]], 0.031, "paint");
  }
  if (rescue) rescueKit(b, spec, rear, belt, top);
  if (b.near) {
    // Opaque partition isolates the cab from the patient/cargo space.
    b.block([door - 0.122, 0, (belt[0] + top[0]) / 2], [0.046, 2 * top[3], top[0] - belt[0]], "seat");
    b.block([door - 0.096, 0, 1.443], [0.018, 0.437, 0.241], "tint");
  }
  fittings(b, spec);
  spec.axles.forEach((axle, i) => b.axle(i, axle));
}

function makeVan(rescue) {
  const id = rescue ? "car.ambulance" : "car.van";
  const { length, width, height, axleFront, axleRear } = variantLayout(id);
  const eye = [length / 2 - 1.613, width * 0.236, 1.483];
  const screen = length / 2 - 0.639;
  return {
    key: rescue ? "studio_rescue_tw" : "studio_panel", kind: "vehicle", size_m: [length, width, height], draws: [id],
    countries: rescue ? COUNTRIES.filter(c => c.fleet?.rescue === "panel").map(c => c.code) : undefined, paint: rescue ? "#f6f6f1" : undefined,
    screen, sill: 1.117, eye, rhd: !rescue,
    axles: [axleFront, axleRear].map(x => [x * length, width - 0.295, 0.331, 0.217]),
    cockpit: { door: [screen - 0.246, width / 2 + 0.113, 1.276, 0.162, 0.231], cluster: [screen - 0.231, eye[1], 1.209, 0.263, 0.095], plain: true },
    draw: van, layout: id,
  };
}

export const vans = [makeVan(true), makeVan(false)];
