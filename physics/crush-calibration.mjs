// Frontal crush calibration against NHTSA NCAP full-width rigid-barrier tests (~56 km/h, 0°).
// Data: NHTSA Vehicle Crash Test Database API (VEHDB), read 2026-11-22:
//   https://nrd.api.nhtsa.dot.gov/nhtsa/vehicle/api/v1/vehicle-database-test-results/get-vehicle-detail-info/1/{testNo}
// Fields: vehicleTestWeight (kg), vehicleSpeed (km/h), vehicleWidth, totalLengthofIndentation (damage width L, mm),
// damageProfileDistancesOne..Six (C1–C6, mm), postTest/pretest length at centreline (mm). Units are not labelled in
// the API; kg and mm are read from the magnitudes. "opt" = optional NCAP test.
//
// Per test, Campbell's linear barrier model V = b0 + b1·C gives A = m·b0·b1/L and B = m·b1²/L, with C the
// six-point average crush (C1/2 + C2 + … + C5 + C6/2)/5 and b0 = 2.24 m/s (5 mph no-damage speed, an assumption).
// The model run is the same barrier test in PhysicsWorld at the test weight, length and width (class "car",
// "van" for the Transit), whose crush is uniform across the face for a full-width hit.
//
// Caveat: NCAP profiles are measured on the exterior (bumper cover / fascia); structural crush can differ
// (SAE 2024). Run: node physics/crush-calibration.mjs [--json]
import { PhysicsWorld } from "./world.js";
import { STIFFNESS } from "./damage.js";

export const NCAP_FRONTAL = [
  // testNo, vehicle, test weight kg, speed km/h, width mm, indentation L mm, C1..C6 mm, max crush mm, pre/post length mm, type
  [15623, "2026 Nissan Sentra", 1598, 56.46, 1824, 1320, [395, 481, 493, 499, 472, 396], 499, 4660, 4153, "car"],
  [15665, "2026 Nissan Leaf Plus", 2070, 56.45, 1804, 1491, [358, 472, 524, 541, 488, 380], 541, 4399, 3856, "car"],
  [15647, "2026 Ford Transit", 3022, 56.35, 2019, 1580, [315, 482, 496, 491, 464, 320], 496, 5981, 5465, "van"],
  [10555, "2019 Toyota C-HR", 1646, 56.71, 1800, 1219, [310, 356, 390, 393, 340, 266], 393, 4400, 4017, "car"],
  [10704, "2019 Toyota RAV4", 1790, 56.27, 1822, 1427, [307, 352, 350, 348, 338, 250], 352, 4591, 4309, "car"],
  [14048, "2022 Honda Civic (opt)", 1483, 56.09, 1796, 1180, [287, 366, 385, 373, 367, 261], 385, 4645, 4328, "car"], // API max 602 disagrees with its own profile; profile max used
  [10768, "2019 Honda CR-V AWD", 1730, 56.0, 1845, 1318, [230, 320, 330, 330, 350, 250], 350, 4580, 4252, "car"],
  [11149, "2020 Toyota Highlander", 2161, 56.25, 1907, 1541, [250, 371, 414, 434, 431, 351], 434, 4948, 4531, "car"],
  [11075, "2020 Toyota Tacoma", 2175, 56.33, 1808, 1559, [336, 654, 577, 584, 529, 267], 654, 5379, 4792, "car"],
  [14248, "2022 Toyota Tundra", 2853, 56.26, 2022, 1882, [208, 631, 617, 621, 614, 430], 631, 6226, 5602, "car"],
  [11288, "2020 Tesla Model Y (opt)", 2164, 56.63, 1920, 1390, [345, 420, 425, 415, 421, 380], 425, 4759, 4450, "car"],
  [11485, "2021 Toyota Sienna (opt)", 2352, 56.29, 1989, 1632, [384, 453, 492, 496, 476, 401], 496, 5174, 4683, "car"],
].map(([testNo, vehicle, mass, speed, width, indentation, profile, max, pre, post, type]) =>
  ({ testNo, vehicle, mass, speed_kmh: speed, width_m: width / 1000, indentation_m: indentation / 1000, profile_m: profile.map(v => v / 1000), max_m: max / 1000, pre_m: pre / 1000, post_m: post / 1000, type }));

export const B0 = 2.24; // m/s, the no-damage barrier speed (5 mph): an assumption, not measured here
export const average = c => (c[0] / 2 + c[1] + c[2] + c[3] + c[4] + c[5] / 2) / 5;

export function campbell(test) {
  const v = test.speed_kmh / 3.6, C = average(test.profile_m), L = test.indentation_m;
  const b1 = (v - B0) / C;
  return { C, A: test.mass * B0 * b1 / L, B: test.mass * b1 * b1 / L };
}

export function modelCrush(test) {
  const world = new PhysicsWorld({ tyres: false });
  const length = test.pre_m, width = test.width_m;
  const car = world.add("car", { type: test.type, x: 0, y: 0, yaw: 0, vx: test.speed_kmh / 3.6, vy: 0, mass: test.mass, length, width });
  world.add("wall", { static: true, x: length / 2 + 0.5 + 0.01, y: 0, length: 1, width: width + 4, height: 2 });
  for (let i = 0; i < 120; i++) world.step(0.01);
  return Math.max(...car.structure.faces.front.crush);
}

export function calibrationRows() {
  return NCAP_FRONTAL.map(test => {
    const fit = campbell(test);
    const model = modelCrush(test);
    return { ...test, average_m: fit.C, A: fit.A, B: fit.B, model_m: model, ratio_average: model / fit.C, ratio_max: model / test.max_m,
      centreline_m: test.pre_m - test.post_m };
  });
}

const json = process.argv.includes("--json");
if (process.argv[1]?.replace(/\\/g, "/").endsWith("physics/crush-calibration.mjs")) {
  const rows = calibrationRows();
  if (json) console.log(JSON.stringify(rows, null, 1));
  else {
    const mm = v => (v * 1000).toFixed(0).padStart(4);
    console.log("test   vehicle                     mass  C avg  C max  centreline  model  model/avg  model/max   A (N/m)  B (N/m²)");
    for (const r of rows) console.log(`${String(r.testNo).padEnd(6)} ${r.vehicle.padEnd(26)} ${String(r.mass).padStart(5)}  ${mm(r.average_m)}   ${mm(r.max_m)}   ${mm(r.centreline_m)}       ${mm(r.model_m)}    ${r.ratio_average.toFixed(2)}       ${r.ratio_max.toFixed(2)}    ${r.A.toFixed(0).padStart(6)}  ${r.B.toFixed(0).padStart(8)}`);
    const cars = rows.filter(r => r.type === "car");
    const mean = list => list.reduce((a, b) => a + b, 0) / list.length;
    const median = list => { const s = [...list].sort((a, b) => a - b); return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
    console.log(`\nmodel car front A ${STIFFNESS.car.front[0]} N/m, B ${STIFFNESS.car.front[1]} N/m²; tests (cars, n=${cars.length}): median A ${median(cars.map(r => r.A)).toFixed(0)}, median B ${median(cars.map(r => r.B)).toFixed(0)}`);
    console.log(`model / measured average crush: mean ${mean(cars.map(r => r.ratio_average)).toFixed(2)}, range ${Math.min(...cars.map(r => r.ratio_average)).toFixed(2)}–${Math.max(...cars.map(r => r.ratio_average)).toFixed(2)}`);
    console.log(`model / measured max crush:     mean ${mean(cars.map(r => r.ratio_max)).toFixed(2)}, range ${Math.min(...cars.map(r => r.ratio_max)).toFixed(2)}–${Math.max(...cars.map(r => r.ratio_max)).toFixed(2)}`);
  }
}
