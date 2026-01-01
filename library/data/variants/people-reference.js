// Measured reference tables the person variants are computed from. Nothing here is a Junction value: each row is copied
// from a fetched table (sources/two-wheelers.js), and the pedestrian and rider files turn it into variant values with the
// formulas written in their notes.

// Taiwan adults, NAHSIT 2013-2016 (nahsit-peng-2023, Tables 1, 2 and 4): sample size, mean height (cm), mean weight (kg).
export const NAHSIT = {
  male: {
    adult: [
      { age: "19-30", n: 411, h: 172.8, w: 71.16 },
      { age: "30-45", n: 519, h: 171.0, w: 73.08 },
      { age: "45-55", n: 431, h: 167.8, w: 70.96 },
      { age: "55-65", n: 496, h: 165.7, w: 69.68 },
    ],
    elderly: [
      { age: "65-70", n: 310, h: 163.9, w: 68.27 },
      { age: "70-75", n: 244, h: 163.3, w: 65.10 },
      { age: "75-80", n: 185, h: 162.6, w: 64.02 },
      { age: "80-85", n: 115, h: 161.2, w: 60.63 },
      { age: "85+", n: 78, h: 159.6, w: 58.04 },
    ],
  },
  female: {
    adult: [
      { age: "19-30", n: 414, h: 159.67, w: 58.44 },
      { age: "30-45", n: 518, h: 158.84, w: 58.17 },
      { age: "45-55", n: 427, h: 156.80, w: 59.50 },
      { age: "55-65", n: 504, h: 154.57, w: 58.88 },
    ],
    elderly: [
      { age: "65-70", n: 311, h: 152.46, w: 57.63 },
      { age: "70-75", n: 251, h: 151.42, w: 57.08 },
      { age: "75-80", n: 186, h: 149.14, w: 55.85 },
      { age: "80-85", n: 128, h: 148.68, w: 55.13 },
      { age: "85+", n: 53, h: 148.08, w: 52.92 },
    ],
  },
};

// Sample-size-weighted mean over the age groups of one sex and band; `key` is "h" (cm) or "w" (kg).
export function pooled(sex, band, key) {
  const rows = NAHSIT[sex][band];
  const n = rows.reduce((total, row) => total + row.n, 0);
  return rows.reduce((total, row) => total + row.n * row[key], 0) / n;
}
export const pooledN = (sex, band) => NAHSIT[sex][band].reduce((total, row) => total + row.n, 0);

// Children, 50th percentile (drgrowup-2026-child-height-weight): height cm, weight kg.
export const CHILD_P50 = {
  6: { boy: { h: 115.6, w: 20.9 }, girl: { h: 114.8, w: 20.5 } },
  10: { boy: { h: 136.5, w: 31.5 }, girl: { h: 137.5, w: 31.8 } },
};

// Snyder 1977 (snyder-1977-child-anthropometry). `stature` is the full-sample mean (report p. 65, males and females together,
// cm); `trochanteric` the mean trochanteric height of the torso-and-limb subsample (pp. 501, 503, 507); `cgPct` the standing
// centre of gravity as a percent of (supine) stature, computed per subject on the same people (p. 95, "Standing CG (% stature)"),
// by sex with its sample size. The CG rows are subsamples too (N = 67, 43 and 33 against stature N = 242, 258 and 156).
export const SNYDER = {
  6: { band: "5.5-6.5", stature: 114.6, trochanteric: 56.3, cgPct: { male: { pct: 57.4, n: 35 }, female: { pct: 56.7, n: 32 } } },
  10: { band: "9.5-10.5", stature: 137.7, trochanteric: 71.3, cgPct: { male: { pct: 56.7, n: 21 }, female: { pct: 56.0, n: 22 } } },
  18: { band: "17.5-19.0", stature: 170.9, trochanteric: 86.7, cgPct: { male: { pct: 56.1, n: 20 }, female: { pct: 55.5, n: 13 } } },
};
// CG height over stature for one sex, or "mix" = the two sexes weighted equally (as the stature of a mixed type is).
export const cgRatio = (age, sex) => {
  const row = SNYDER[age].cgPct;
  return (sex === "male" || sex === "female" ? row[sex].pct : (row.male.pct + row.female.pct) / 2) / 100;
};
export const hipRatio = age => SNYDER[age].trochanteric / SNYDER[age].stature;

// Which Snyder age band stands for each body type's proportions.
export const PROPORTION_AGE = { child_young: 6, child_older: 10, adult: 18, elderly: 18 };

// Helmet masses (g) read from published tables.
// Annals of Biomedical Engineering 2024, Table 4: 30 popular UK helmets (the unavailable Btwin 100 City was replaced by the Tactic).
export const BICYCLE_HELMET_G = [280, 240, 280, 325, 400, 240, 230, 450, 560, 325, 280, 230, 275, 310, 355, 255, 295, 273, 245, 340, 440, 300, 351, 360, 239, 284, 268, 265, 230, 380];
// Annals of Biomedical Engineering 2025, Table 3: 21 youth helmets; the two full-face models (524, 420 g) are left out.
export const YOUTH_HELMET_G_ALL = [251, 283, 248, 585, 303, 250, 399, 262, 235, 250, 228, 249, 233, 524, 247, 421, 319, 328, 420, 238, 349];
export const YOUTH_HELMET_G = YOUTH_HELMET_G_ALL.filter(g => g !== 524 && g !== 420);
// webBikeWorld open-face table: 31 helmets, mean of the weight column (computed from the downloaded page).
export const OPEN_FACE_HELMET_MEAN_G = 1314;
export const OPEN_FACE_HELMET_N = 31;
export const mean = values => values.reduce((total, value) => total + value, 0) / values.length;
