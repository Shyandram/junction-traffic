// Measured reference data the car variants scale from. Nothing here is a Junction value: each row is copied from a
// fetched table, and car.js turns it into variant values with the formulas written in the notes.

// NHTSA Light Vehicle Inertial Parameter Database (Heydinger et al. 1999, SAE 1999-01-1336), driver-only condition.
// weightN includes the occupants listed (one driver, except the E150 row: none) and a full fuel tank (the paper's weight column is in newtons). 1998 rows were measured on
// S.E.A.'s VIMF; the 1992 Ford E150 (T319) on NHTSA's IPMD v5 (about 3% error).
export const NHTSA = {
  482: { name: "1998 Mazda Protégé（4 門房車）", occupants: 1, wb: 2.601, trackF: 1.453, trackR: 1.461, roof: 1.40, weightN: 11289, a: 1.005, h: 0.522, pitch: 1558, roll: 426, yaw: 1737 },
  453: { name: "1998 Nissan Sentra（4 門房車）", occupants: 1, wb: 2.532, trackF: 1.478, trackR: 1.435, roof: 1.38, weightN: 11808, a: 0.959, h: 0.520, pitch: 1682, roll: 401, yaw: 1848 },
  496: { name: "1998 Dodge Neon（4 門房車）", occupants: 1, wb: 2.642, trackF: 1.458, trackR: 1.455, roof: 1.38, weightN: 12199, a: 0.954, h: 0.507, pitch: 1748, roll: 441, yaw: 1945 },
  455: { name: "1998 Saturn SL（4 門房車）", occupants: 1, wb: 2.598, trackF: 1.450, trackR: 1.430, roof: 1.37, weightN: 11055, a: 1.044, h: 0.534, pitch: 1620, roll: 399, yaw: 1786 },
  454: { name: "1998 Mercury Tracer（4 門房車）", occupants: 1, wb: 2.494, trackF: 1.430, trackR: 1.435, roof: 1.39, weightN: 12007, a: 0.927, h: 0.521, pitch: 1705, roll: 375, yaw: 1886 },
  487: { name: "1998 Honda CR-V（休旅車）", occupants: 1, wb: 2.616, trackF: 1.534, trackR: 1.529, roof: 1.65, weightN: 15152, a: 1.180, h: 0.644, pitch: 2471, roll: 579, yaw: 2682 },
  466: { name: "1998 Chevrolet Lumina（4 門中型房車）", occupants: 1, wb: 2.736, trackF: 1.511, trackR: 1.501, roof: 1.39, weightN: 15534, a: 1.004, h: 0.561, pitch: 2699, roll: 588, yaw: 2952 },
  492: { name: "1998 Chevrolet Astro（後驅廂型車）", occupants: 1, wb: 2.821, trackF: 1.643, trackR: 1.659, roof: 1.86, weightN: 19921, a: 1.298, h: 0.736, pitch: 3741, roll: 963, yaw: 3973 },
  523: { name: "1998 Toyota Tacoma（小型皮卡）", occupants: 1, wb: 3.101, trackF: 1.425, trackR: 1.438, roof: 1.55, weightN: 14090, a: 1.356, h: 0.568, pitch: 2856, roll: 495, yaw: 3024 },
  489: { name: "1998 Nissan Frontier（小型皮卡）", occupants: 1, wb: 2.954, trackF: 1.405, trackR: 1.405, roof: 1.61, weightN: 15244, a: 1.291, h: 0.601, pitch: 2918, roll: 541, yaw: 3099 },
  457: { name: "1998 Chevrolet S10（小型皮卡）", occupants: 1, wb: 2.750, trackF: 1.379, trackR: 1.387, roof: 1.57, weightN: 14144, a: 1.169, h: 0.604, pitch: 2321, roll: 504, yaw: 2477 },
  479: { name: "1998 Ford Ranger（小型皮卡）", occupants: 1, wb: 2.985, trackF: 1.486, trackR: 1.458, roof: 1.68, weightN: 15185, a: 1.223, h: 0.666, pitch: 2815, roll: 514, yaw: 3002 },
  T319: { name: "1992 Ford E150 Econoline（全尺寸廂型車）", occupants: 0, wb: 3.515, trackF: 1.770, trackR: 1.699, roof: 2.02, weightN: 22139, a: 1.543, h: 0.765, pitch: 6477, roll: 1289, yaw: 6248 },
};

const G = 9.80665;

// Dimensionless ratios in the paper's own normalisation (its Figures 6-9): a/L, CG height over roof height, and the
// pitch, yaw and roll inertias over m(L/2)^2 and m(T/2)^2.
export function normalise(row) {
  const mass = row.weightN / G;
  const track = (row.trackF + row.trackR) / 2;
  return {
    mass,
    aOverL: row.a / row.wb,
    hOverRoof: row.h / row.roof,
    kPitch: row.pitch / (mass * (row.wb / 2) ** 2),
    kYaw: row.yaw / (mass * (row.wb / 2) ** 2),
    kRoll: row.roll / (mass * (track / 2) ** 2),
  };
}

// Mean of the normalised ratios over a set of reference rows.
export function meanNormalised(ids) {
  const rows = ids.map(id => normalise(NHTSA[id]));
  const out = {};
  for (const key of Object.keys(rows[0])) out[key] = rows.reduce((sum, row) => sum + row[key], 0) / rows.length;
  return out;
}

// CRASH default stiffness coefficients per unit width, by wheelbase class, as tabulated in Batista 2005 Table 2. The paper
// calls them "published CRASH coefficients recalculated to car class default width" and does not identify the original table
// or the impact direction (it discusses frontal barrier tests). Classes 5 and 6 are left out: their B·W does not equal the K
// the paper lists (class 5: 517.8 vs 413.3 kN/m; class 6: 1745 vs 149.4 kN/m); classes 1-4 are consistent.
export const CRASH_DEFAULT_FRONT = [
  { cls: 1, wbMin: 2.055, wbMax: 2.408, a: 52957, b: 324475, width: 1.544 },
  { cls: 2, wbMin: 2.408, wbMax: 2.581, a: 45417, b: 296860, width: 1.707 },
  { cls: 3, wbMin: 2.581, wbMax: 2.804, a: 55587, b: 386608, width: 1.844 },
  { cls: 4, wbMin: 2.804, wbMax: 2.985, a: 62426, b: 234726, width: 1.956 },
];

export function crashDefaultClass(wheelbase) {
  return CRASH_DEFAULT_FRONT.find(row => wheelbase >= row.wbMin && wheelbase < row.wbMax);
}
