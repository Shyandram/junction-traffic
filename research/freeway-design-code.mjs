// G12 F0, Task 2: the 公路路線設計規範 (2026) tables as data, with exact-key lookups.
//
// Sources, in order of authority:
//   - spec section 4 (docs/superpowers/specs/2026-11-27-g12-freeway-interchange-design.md), reading level 全文;
//   - Appendix A (research/g12-equivalence/design-code-appendix-a.md), reading level "text layer", where the
//     spec has only part of a table: 3.3.1.3, 3.5.4, 3.10.2, 4.3.6.2.
// Every number below is copied from one of those two files. Nothing is fitted, interpolated or tuned (R11).
//
// Row arrays are stored as printed. `null` is a "—" cell or an empty cell. Lookups match keys with `===` on the
// printed numbers. A key that is not a printed row or column, and every "—" or empty cell, gives
// `{ status: "not_tabulated", table, cell }`. The checker never turns such a cell into pass or fail.
//
// Units: lengths in m, speeds in km/h, grades in percent (tables 3.10.2, 4.3.2.1, 4.3.6.1), superelevation as a
// fraction (0.06 = 6%, as in the column heads of table 3.4), runoff rates Gr as a fraction (1/250).

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

export const DESIGN_CODE = deepFreeze({
  "1.4.1": {
    title: "公路等級與最低設計速率",
    source: "§4.1",
    reading: "全文",
    columns: ["等級","交通功能","鄉區平原","鄉區丘陵","鄉區山嶺","市區"],
    rows: [
      ["一級路","高速公路",120,100,80,80],
      ["二級路","高速公路、快速公路",100,80,60,60],
      ["三級路","快速公路、主要公路",80,60,50,60],
    ],
  },
  "2.2.1": {
    title: "車道寬 (m)；規範表 2.2.1 只有設計速率 80 km/h 以上的範圍進入規格",
    source: "§4.1",
    reading: "全文",
    columns: ["設計速率 Vd (km/h)", "車道寬 最小 (m)", "車道寬 最大 (m)"],
    rows: [
      ["≧80", 3.5, 3.75],
    ],
  },
  "3.2": {
    title: "橫向摩擦係數 fs",
    source: "§4.1",
    reading: "全文",
    columns: ["Vd", "fs"],
    rows: [
      [120, 0.1],
      [110, 0.11],
      [100, 0.12],
      [90, 0.13],
      [80, 0.14],
      [70, 0.146],
      [60, 0.152],
      [50, 0.158],
      [40, 0.164],
    ],
  },
  "3.3.1.3": {
    title: "最短應變視距 Sd (m)",
    source: "規範 text layer",
    reading: "text layer",
    columns: ["Vd","一","二","三","四"],
    rows: [
      [120,265,470,360,470],
      [110,235,420,330,430],
      [100,200,370,315,400],
      [90,170,325,270,360],
      [80,140,280,230,315],
      [70,115,235,200,275],
      [60,95,195,170,235],
      [50,70,155,145,195],
    ],
  },
  "3.4": {
    title: "表 3.4 最小平曲線半徑 (m)，欄為 emax",
    source: "§4.1",
    reading: "全文",
    columns: ["Vd",0.04,0.06,0.08,0.1],
    rows: [
      [120,null,700,620,560],
      [110,null,560,500,450],
      [100,null,440,390,360],
      [90,380,340,300,280],
      [80,280,250,230,210],
      [70,210,190,170,160],
      [60,150,140,120,110],
      [50,100,90,80,75],
      [40,60,55,50,45],
      [30,35,30,30,25],
    ],
  },
  "3.5.1": {
    title: "最大超高率 emax 的範圍",
    source: "§4.1",
    reading: "全文",
    columns: ["地區", "emax 下限", "emax 上限"],
    rows: [
      ["鄉區一般地區", 0.06, 0.1],
      ["冰雪地區", 0.06, 0.08],
      ["市區", 0.04, 0.08],
    ],
  },
  "3.5.4": {
    title: "最大超高漸變率 Gr",
    source: "規範 text layer",
    reading: "text layer",
    columns: ["Vd","容許最大","建議"],
    rows: [
      [120,1/250,1/300],
      [110,1/230,1/280],
      [100,1/210,1/260],
      [90,1/190,1/240],
      [80,1/170,1/220],
      [70,1/150,1/200],
      [60,1/130,1/180],
      [50,1/110,1/160],
      [40,1/90,1/140],
      [30,1/70,1/120],
      [25,1/60,1/110],
      [20,1/50,1/100],
    ],
  },
  "3.6.2": {
    title: "可不設緩和曲線的半徑 (m)，容許最小／建議",
    source: "§4.2",
    reading: "全文",
    columns: ["Vd", "容許最小", "建議"],
    rows: [
      [120, 2100, 4200],
      [110, 1750, 3500],
      [100, 1450, 2900],
      [90, 1200, 2400],
      [80, 950, 1900],
      [70, 700, 1400],
      [60, 500, 1000],
      [50, 360, 720],
      [40, 230, 460],
    ],
  },
  "3.10.2": {
    title: "最大縱坡度 (%)",
    source: "規範 text layer",
    reading: "text layer",
    columns: ["Vd","容許最大","建議"],
    rows: [
      [120,4,3],
      [110,4.5,3.5],
      [100,5,4],
      [90,5.5,4.5],
      [80,6,5],
      [70,7,6],
      [60,8,7],
      [50,9,8],
      [40,10,9],
      [30,11,10],
      [25,12,11],
      [20,12,11],
    ],
  },
  "4.3.2.1": {
    title: "分匯流區主線的最大縱坡度 (%)；地形受限或特殊情況得增加 1%",
    source: "§4.3",
    reading: "全文",
    columns: ["Vd", "最大縱坡度"],
    rows: [
      [120, 2],
      [110, 2],
      [100, 2],
      [90, 3],
      [80, 3],
      [70, 4],
      [60, 5],
      [50, 6],
    ],
  },
  "4.3.2.2": {
    title: "分匯流區主線的最小半徑 (m)，建議／容許最小，與最大超高率 (小數)",
    source: "§4.3",
    reading: "全文",
    columns: ["Vd", "建議", "容許最小", "最大超高"],
    rows: [
      [120, 2300, 1500, 0.03],
      [110, 2000, 1250, 0.03],
      [100, 1700, 1000, 0.03],
      [90, 1450, 800, 0.03],
      [80, 1150, 600, 0.03],
      [70, 900, 450, 0.03],
      [60, 500, 300, 0.04],
      [50, 250, 180, 0.05],
    ],
  },
  "4.3.6.1": {
    title: "匝道縱坡度 (%)",
    source: "§4.3",
    reading: "全文",
    columns: ["匝道 Vd",25,30,40,50,60,70,80],
    rows: [
      ["建議",7.5,7,6,5.5,5,4.5,4],
      ["容許最大",10,9.5,9,8.5,8,7,6],
    ],
  },
  "4.3.6.2": {
    title: "匝道行車道最小寬度 (m)",
    source: "規範 text layer",
    reading: "text layer",
    columns: ["R","s-P","s-M","s-S","ss-P","ss-M","ss-S","d-P","d-M","d-S"],
    rows: [
      ["≧200",3.7,4.2,4.3,5.2,5.7,6.2,7.3,7.8,8],
      [150,3.8,4.3,4.4,5.3,5.8,6.3,7.4,7.9,8.1],
      [135,3.8,4.3,4.4,5.4,5.9,6.4,7.5,8,8.2],
      [120,3.8,4.3,4.4,5.4,5.9,6.4,7.5,8,8.3],
      [100,3.8,4.4,4.5,5.4,5.9,6.5,7.5,8.1,8.4],
      [80,3.8,4.4,4.6,5.5,6,6.6,7.6,8.2,8.6],
      [70,3.9,4.5,4.7,5.6,6.1,6.7,7.7,8.3,8.7],
      [60,4,4.5,4.7,5.6,6.1,6.8,7.7,8.4,8.9],
      [50,4.1,4.6,4.9,5.7,6.2,7,7.8,8.5,9.1],
      [45,4.2,4.6,4.9,5.8,6.3,7,7.9,8.6,9.2],
      [40,4.3,4.7,5,5.9,6.4,7.2,8,8.7,9.4],
      [35,4.4,4.8,5.2,6,6.5,7.3,8,8.9,9.6],
      [30,4.5,4.9,5.3,6.1,6.6,7.5,8.2,9,9.9],
      [25,4.7,5,5.5,6.3,6.8,7.7,8.5,9.3,10.2],
      [20,5,5.2,5.8,6.5,7.1,8.1,8.9,9.6,10.8],
      [15,5.5,5.5,6.4,6.8,7.5,8.7,9.5,10.2,11.8],
    ],
  },
  "4.3.8.1": {
    title: "減速長度 DL (m)，列為主線 Vd，欄為匝道 V′",
    source: "§4.4",
    reading: "全文",
    columns: ["主線 Vd ＼ 匝道 V′",80,70,60,50,40,30,20,0],
    rows: [
      [120,125,140,155,170,180,190,195,200],
      [110,110,125,140,150,160,170,180,185],
      [100,100,110,120,135,145,155,160,165],
      [90,null,95,105,115,125,135,145,150],
      [80,null,null,80,95,105,115,125,130],
      [70,null,null,null,70,85,95,105,110],
      [60,null,null,null,null,65,75,85,90],
      [50,null,null,null,null,null,55,65,75],
    ],
  },
  "4.3.8.2": {
    title: "平行式減速車道 DT、DP (m)",
    source: "§4.4",
    reading: "全文",
    columns: ["主線 Vd",120,110,100,90,80,70,60,50],
    rows: [
      ["平行式漸變段 DT",80,75,70,65,55,50,45,40],
      ["平行式平行段 DP（漸變段終點到鼻端）",120,110,100,90,80,70,60,50],
    ],
  },
  "4.3.8.3": {
    title: "直接式出口岔出長度 DS (m)",
    source: "§4.4",
    reading: "全文",
    columns: ["主線 Vd",120,110,100,90,80,70,60,50],
    rows: [
      ["直接式岔出長度 DS（漸變段起點到鼻端）",180,170,160,145,125,110,90,75],
    ],
  },
  "4.3.8.4": {
    title: "加速車道 AT、ML (m) 與 AL／BL (m)；格內為 [AL, BL]",
    source: "§4.5",
    reading: "全文",
    columns: ["主線 Vd","AT","ML",90,80,70,60,50,40,30,20,0],
    rows: [
      [120,95,165,[240,null],[285,65],[370,130],[425,190],[475,235],[505,265],[530,290],[550,305],[560,315]],
      [110,90,145,[null,null],[190,null],[275,65],[330,120],[375,170],[410,200],[440,225],[450,240],[465,250]],
      [100,85,130,[null,null],[null,null],[190,10],[250,70],[300,120],[330,150],[350,170],[370,190],[380,200]],
      [90,75,115,[null,null],[null,null],[null,null],[165,15],[210,60],[245,95],[270,120],[285,135],[295,145]],
      [80,70,100,[null,null],[null,null],[null,null],[null,null],[130,10],[165,45],[190,65],[205,85],[215,95]],
      [70,60,85,[null,null],[null,null],[null,null],[null,null],[null,null],[110,10],[130,30],[150,50],[160,60]],
      [60,55,70,[null,null],[null,null],[null,null],[null,null],[null,null],[75,null],[100,null],[115,20],[125,30]],
      [50,45,60,[null,null],[null,null],[null,null],[null,null],[null,null],[null,null],[75,null],[90,null],[105,null]],
    ],
  },
  "4.3.8.5": {
    title: "加減速長度的縱坡修正係數",
    source: "§4.5",
    reading: "全文",
    columns: ["縱坡 (%)","減速",120,100,80,60],
    rows: [
      [6,0.79,3,2.5,2.1,2],
      [5,0.82,2.2,2,1.8,1.7],
      [4,0.85,1.8,1.7,1.6,1.5],
      [3,0.88,1.5,1.5,1.4,1.3],
      [2,0.92,1.3,1.3,1.2,1.2],
      [-2,1.1,0.85,0.85,0.9,0.9],
      [-3,1.15,0.75,0.8,0.8,0.85],
      [-4,1.21,0.7,0.75,0.75,0.8],
      [-5,1.28,0.65,0.7,0.7,0.75],
      [-6,1.35,0.6,0.65,0.65,0.7],
    ],
  },
  "4.3.9": {
    title: "連續匝道鼻端最小距離的 Lr (m)",
    source: "§4.6",
    reading: "全文",
    columns: ["路段 Vd",50,60,70,80,90,100,110,120],
    rows: [
      ["Lr 建議值",140,170,200,225,250,280,310,335],
      ["Lr 容許最小",75,90,105,120,135,150,165,180],
    ],
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Lookup plumbing

function notTabulated(table, cell) {
  return Object.freeze({ status: 'not_tabulated', table, cell });
}
function found(table, cell, value) {
  return Object.freeze({ status: 'value', value, table, cell, reading: DESIGN_CODE[table].reading });
}
function rowOf(table, key) {
  return DESIGN_CODE[table].rows.find((r) => r[0] === key);
}
function colOf(table, key) {
  return DESIGN_CODE[table].columns.indexOf(key);
}
/** The cell at (row key, column key), or not_tabulated. `pick` selects one number of a pair cell. */
function cell(table, rowKey, colKey, label, pick = null) {
  const row = rowOf(table, rowKey);
  const col = colOf(table, colKey);
  if (row === undefined || col < 1) return notTabulated(table, label);
  let v = row[col];
  if (pick !== null && Array.isArray(v)) v = v[pick];
  if (v === null || v === undefined) return notTabulated(table, label);
  return found(table, label, v);
}
/** The cell of a row addressed by Vd in column `col` (index), for tables whose first column is Vd. */
function byVd(table, vd, col, label) {
  const row = rowOf(table, vd);
  if (row === undefined) return notTabulated(table, label);
  const v = row[col];
  return v === null || v === undefined ? notTabulated(table, label) : found(table, label, v);
}
function requireFinite(name, x) {
  if (typeof x !== 'number' || !Number.isFinite(x)) throw new TypeError(`${name} must be a finite number`);
}
function requirePositive(name, x) {
  if (typeof x !== 'number' || !Number.isFinite(x) || x <= 0) throw new TypeError(`${name} must be a positive finite number`);
}

// ---------------------------------------------------------------------------------------------------------------
// Chapter 3: alignment

/** Table 3.4 minimum radius (m) for a design speed and a maximum superelevation (fraction). */
export function minimumRadius(vd_kph, emax) {
  return cell('3.4', vd_kph, emax, `Vd=${vd_kph}, emax=${emax}`);
}

/** Table 3.2 lateral friction coefficient fs. */
export function frictionCoefficient(vd_kph) {
  return byVd('3.2', vd_kph, 1, `Vd=${vd_kph}`);
}

/** Section 3.6.1: recommended J = 0.7 - Vd/400, maximum J = 1.1 - Vd/200 (m/s^3). */
export function jerk(vd_kph) {
  requirePositive('vd_kph', vd_kph);
  return Object.freeze({
    recommended: 0.7 - vd_kph / 400,
    maximum: 1.1 - vd_kph / 200,
    table: '3.6.1',
    cell: `Vd=${vd_kph}`,
  });
}

/** Section 3.6.1: Ls = Vd^3 / (47 J R) (m), with Vd in km/h, J in m/s^3 and R in m. */
export function spiralMinimumLength({ vd_kph, radius_m, jerk: j }) {
  requirePositive('vd_kph', vd_kph);
  requirePositive('radius_m', radius_m);
  requirePositive('jerk', j);
  return vd_kph ** 3 / (47 * j * radius_m);
}

/** Table 3.6.2: a radius above this may omit the spiral (容許最小 and 建議). */
export function spiralOmissionRadius(vd_kph) {
  const label = `Vd=${vd_kph}`;
  return Object.freeze({
    allowed: byVd('3.6.2', vd_kph, 1, `${label}, 容許最小`),
    recommended: byVd('3.6.2', vd_kph, 2, `${label}, 建議`),
  });
}

export const RUNOFF_S_MIN_S = 2; // section 3.5.5: s minimum 2 s
export const RUNOFF_S_RECOMMENDED_S = 3; // section 3.5.5: s recommended 3 s

/**
 * Section 3.5.5, Le is not less than the larger of
 *   formula 1: (B + W) * |de| / (2 Gr)   (checked against the page image, PDF p. 39, printed 3-12), and
 *   formula 2: Vd * s / 3.6.
 * s below 2 throws: a runoff length computed with it would sit under the 規範 minimum.
 * B: width from the profile grade line to the outermost lane edge (m); W: lane width (m); de: superelevation
 * difference (fraction); Gr: runoff rate (fraction, e.g. 1/260); s: seconds, at least 2, recommended 3.
 */
export function superelevationRunoffLength({ vd_kph, b_m, w_m, delta_e, gr, s_s }) {
  requirePositive('vd_kph', vd_kph);
  requirePositive('b_m', b_m);
  requirePositive('w_m', w_m);
  requireFinite('delta_e', delta_e);
  requirePositive('gr', gr);
  requirePositive('s_s', s_s);
  if (s_s < RUNOFF_S_MIN_S) throw new RangeError(`s_s must be at least ${RUNOFF_S_MIN_S} s (section 3.5.5), got ${s_s}`);
  const formula_1 = ((b_m + w_m) * Math.abs(delta_e)) / (2 * gr);
  const formula_2 = (vd_kph * s_s) / 3.6;
  return Object.freeze({
    value: Math.max(formula_1, formula_2),
    formula_1,
    formula_2,
    table: '3.5.5',
    cell: '式 1 (B+W)△e/(2Gr)；式 2 Vd·s/3.6；取較大值',
  });
}

/** Table 3.5.4: maximum (容許最大) and recommended (建議) runoff rate Gr, as fractions. */
export function maxRunoffRate(vd_kph) {
  const label = `Vd=${vd_kph}`;
  return Object.freeze({
    maximum: byVd('3.5.4', vd_kph, 1, `${label}, 容許最大`),
    recommended: byVd('3.5.4', vd_kph, 2, `${label}, 建議`),
  });
}

/** Table 3.3.1.3: 狀況三 when `setting` is "rural", 狀況四 when it is "urban" (R13). */
export function decisionSightDistance(vd_kph, setting) {
  if (setting !== 'rural' && setting !== 'urban') throw new TypeError('setting must be "rural" or "urban"');
  const col = setting === 'rural' ? 3 : 4;
  return byVd('3.3.1.3', vd_kph, col, `Vd=${vd_kph}, 狀況${setting === 'rural' ? '三' : '四'} (${setting})`);
}

/** Table 3.10.2: maximum (容許最大) and recommended (建議) grade, in percent. */
export function maxGrade(vd_kph) {
  const label = `Vd=${vd_kph}`;
  return Object.freeze({
    maximum: byVd('3.10.2', vd_kph, 1, `${label}, 容許最大`),
    recommended: byVd('3.10.2', vd_kph, 2, `${label}, 建議`),
  });
}

/** Table 2.2.1: 3.50 to 3.75 m. Only Vd of 80 km/h and above is in the spec. */
export function laneWidthRange(vd_kph) {
  const label = `Vd=${vd_kph}`;
  if (typeof vd_kph !== 'number' || !(vd_kph >= 80)) return notTabulated('2.2.1', label);
  const row = DESIGN_CODE['2.2.1'].rows[0];
  return Object.freeze({ status: 'value', min: row[1], max: row[2], table: '2.2.1', cell: `${label} (≧80)`, reading: DESIGN_CODE['2.2.1'].reading });
}

/** Section 3.11.2: climbing-lane tapers (Vd/5 : 1 in, Vd/2 : 1 out), minimum length and speed differences. */
export function climbingLane(vd_kph) {
  requirePositive('vd_kph', vd_kph);
  return Object.freeze({
    entry_taper_ratio: vd_kph / 5,
    exit_taper_ratio: vd_kph / 2,
    min_length_m: 200,
    max_speed_difference_kph: 25,
    start_speed_difference_kph: 15,
    table: '3.11.2',
    cell: `Vd=${vd_kph}`,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Chapter 4: interchanges

/** Table 4.3.2.1: maximum grade (%) of the main line in a diverge or merge area. +1% is allowed on constrained terrain. */
export function divergeMergeGrade(vd_kph) {
  return byVd('4.3.2.1', vd_kph, 1, `Vd=${vd_kph}`);
}

/** Table 4.3.2.2: main-line radius (m) in a diverge or merge area. */
export function divergeMergeRadius(vd_kph) {
  const label = `Vd=${vd_kph}`;
  return Object.freeze({
    minimum: byVd('4.3.2.2', vd_kph, 2, `${label}, 容許最小`),
    recommended: byVd('4.3.2.2', vd_kph, 1, `${label}, 建議`),
  });
}

/** Table 4.3.2.2: maximum superelevation (fraction) of the main line in a diverge or merge area. */
export function divergeMergeMaxSuperelevation(vd_kph) {
  return byVd('4.3.2.2', vd_kph, 3, `Vd=${vd_kph}, 最大超高`);
}

/** Table 4.3.6.1: ramp grade (%), recommended and maximum, by ramp design speed. */
export function rampGrade(v_ramp_kph) {
  const label = `V=${v_ramp_kph}`;
  return Object.freeze({
    maximum: cell('4.3.6.1', '容許最大', v_ramp_kph, `${label}, 容許最大`),
    recommended: cell('4.3.6.1', '建議', v_ramp_kph, `${label}, 建議`),
  });
}

const WIDTH_LAYOUT = { single: 's', single_shoulder: 'ss', double: 'd' };
const WIDTH_VEHICLE = { passenger: 'P', medium_truck: 'M', semi_trailer: 'S' };
const WIDTH_LAYOUT_NAME = { single: '單車道', single_shoulder: '單車道加路肩', double: '雙車道' };
const WIDTH_VEHICLE_NAME = { passenger: '小客車', medium_truck: '中型貨車', semi_trailer: '半聯結車' };

/** Table 4.3.6.2: minimum ramp carriageway width (m). R of 200 or more is the ≧200 row; other radii need an exact row. */
export function rampMinimumWidth(radius_m, layout, vehicle) {
  if (!Object.hasOwn(WIDTH_LAYOUT, layout)) throw new TypeError(`layout must be one of ${Object.keys(WIDTH_LAYOUT).join(', ')}`);
  if (!Object.hasOwn(WIDTH_VEHICLE, vehicle)) throw new TypeError(`vehicle must be one of ${Object.keys(WIDTH_VEHICLE).join(', ')}`);
  const rowKey = typeof radius_m === 'number' && radius_m >= 200 ? '≧200' : radius_m;
  const label = `R=${radius_m}, ${WIDTH_LAYOUT_NAME[layout]}, ${WIDTH_VEHICLE_NAME[vehicle]}`;
  return cell('4.3.6.2', rowKey, `${WIDTH_LAYOUT[layout]}-${WIDTH_VEHICLE[vehicle]}`, label);
}

/** Table 4.3.8.1: deceleration length DL (m), main-line Vd by ramp V'. "—" and empty cells are not_tabulated. */
export function decelerationLength(vd_kph, v_prime_kph) {
  return cell('4.3.8.1', vd_kph, v_prime_kph, `Vd=${vd_kph}, V′=${v_prime_kph}`);
}

/** Table 4.3.8.2: parallel-type exit taper DT and parallel section DP (m). */
export function parallelExit(vd_kph) {
  const label = `Vd=${vd_kph}`;
  return Object.freeze({
    dt: cell('4.3.8.2', '平行式漸變段 DT', vd_kph, `${label}, DT`),
    dp: cell('4.3.8.2', DESIGN_CODE['4.3.8.2'].rows[1][0], vd_kph, `${label}, DP`),
  });
}

/** Table 4.3.8.3: direct-type exit length DS (m). */
export function directExitLength(vd_kph) {
  return cell('4.3.8.3', DESIGN_CODE['4.3.8.3'].rows[0][0], vd_kph, `Vd=${vd_kph}, DS`);
}

/**
 * Table 4.3.8.4: AT and ML depend on the main-line Vd only. AL and BL (m) also depend on the ramp V'. A "—" or empty
 * cell is not_tabulated.
 */
export function acceleration(vd_kph, v_prime_kph) {
  const label = `Vd=${vd_kph}, V′=${v_prime_kph}`;
  return Object.freeze({
    at: byVd('4.3.8.4', vd_kph, 1, `Vd=${vd_kph}, AT`),
    ml: byVd('4.3.8.4', vd_kph, 2, `Vd=${vd_kph}, ML`),
    al: cell('4.3.8.4', vd_kph, v_prime_kph, `${label}, AL`, 0),
    bl: cell('4.3.8.4', vd_kph, v_prime_kph, `${label}, BL`, 1),
  });
}

/**
 * Table 4.3.8.5 grade factor (R11). The 規範 applies the table only when the grade is 大於 2%, so |G| <= 2 gives 1.
 * For 2 < |G| <= 6, take the larger factor of the two bracketing integer rows (same sign as G) and, for an untabulated
 * accel Vd between 60 and 120, of the two bracketing columns: the largest of up to four cells, which is the longer
 * required length. |G| > 6, and an accel Vd below 60 or above 120, are not_tabulated. The factor scales AL, BL and DL only.
 */
export function gradeFactor(kind, grade_pct, vd_kph) {
  if (kind !== 'decel' && kind !== 'accel') throw new TypeError('kind must be "decel" or "accel"');
  requireFinite('grade_pct', grade_pct);
  const T = '4.3.8.5';
  const g = Math.abs(grade_pct);
  const gLabel = `G=${grade_pct}%`;
  if (g <= 2) return found(T, `${gLabel}: 規範只在縱坡大於 2% 時修正，係數 1`, 1);
  if (g > 6) return notTabulated(T, `${gLabel}: 超出表列 ±6%`);
  const sign = grade_pct < 0 ? -1 : 1;
  const rowKeys = [...new Set([Math.floor(g), Math.ceil(g)])].map((k) => sign * k);
  const { columns } = DESIGN_CODE[T];
  let colIdx;
  let colLabel;
  if (kind === 'decel') {
    colIdx = [1];
    colLabel = '減速';
  } else {
    const accelCols = columns.slice(2); // 120, 100, 80, 60
    const exact = accelCols.indexOf(vd_kph);
    if (exact >= 0) {
      colIdx = [exact + 2];
    } else {
      const above = accelCols.filter((c) => c > vd_kph).at(-1);
      const below = accelCols.find((c) => c < vd_kph);
      if (typeof vd_kph !== 'number' || above === undefined || below === undefined) {
        return notTabulated(T, `${gLabel}, Vd=${vd_kph}: 加速欄只有 60 至 120`);
      }
      colIdx = [accelCols.indexOf(above) + 2, accelCols.indexOf(below) + 2];
    }
    colLabel = `加速 Vd=${colIdx.map((k) => columns[k]).join('/')}`;
  }
  const cells = [];
  for (const rk of rowKeys) {
    const row = rowOf(T, rk);
    for (const k of colIdx) {
      if (row === undefined || row[k] === null || row[k] === undefined) {
        return notTabulated(T, `${gLabel}: 列 ${rk} 欄 ${columns[k]} 無值`);
      }
      cells.push(row[k]);
    }
  }
  const label = `${gLabel}, 列 ${rowKeys.join('/')}, ${colLabel}, 取最大 ${cells.length} 格`;
  return found(T, label, Math.max(...cells));
}

const SPACING_FACTOR = { same: 1, exit_then_entrance: 0.5, entrance_then_exit: 2 };
const SPACING_NAME = { same: 'Lr', exit_then_entrance: 'Lr/2', entrance_then_exit: '2Lr' };

/** Table 4.3.9: minimum nose-to-nose distance (m): Lr (same kind), Lr/2 (exit then entrance), 2Lr (entrance then exit). */
export function rampSpacing(vd_kph, pattern) {
  if (!Object.hasOwn(SPACING_FACTOR, pattern)) throw new TypeError(`pattern must be one of ${Object.keys(SPACING_FACTOR).join(', ')}`);
  const f = SPACING_FACTOR[pattern];
  const scaled = (rowKey, name) => {
    const lr = cell('4.3.9', rowKey, vd_kph, `Vd=${vd_kph}, ${name}`);
    if (lr.status !== 'value') return lr;
    return found('4.3.9', `Vd=${vd_kph}, ${name}, ${SPACING_NAME[pattern]}`, lr.value * f);
  };
  return Object.freeze({
    minimum: scaled('Lr 容許最小', 'Lr 容許最小'),
    recommended: scaled('Lr 建議值', 'Lr 建議值'),
  });
}

/** Section 4.3.8 point 1 (4): nose pavement taper DZ = 0.3 * C * Vr (m), C in m, Vr in km/h. */
export function noseTaperLength(c_m, vr_kph) {
  requirePositive('c_m', c_m);
  requirePositive('vr_kph', vr_kph);
  return 0.3 * c_m * vr_kph;
}

const RAMP_SPEED_FLOOR = { loop: 40, semi_direct: 50, direct: 60 };

/**
 * Section 4.3.6 point 1 (1): the ramp design speed is 50% to 80% of the main line, "但視匝道型式，一般採用" a floor of
 * 40 (loop), 50 (semi-direct) or 60 (direct), each worded 「不宜低於」, so the floor is of recommended strength. Section
 * 4.3.7: a collector-distributor road is 60 to 80.
 *
 * `min_kph` and `max_kph` are the 50%-80% band only. The type's floor is reported beside it as `type_floor_kph` with
 * `floor_strength: "不宜"`, and `floor_exceeds_band` is true when the floor is above the band's top. That is not a
 * design-speed violation: point (2) says when the standard cannot be met, a collector-distributor road or speed-change
 * lanes must be laid out (ruling F0-T2c: Task 6 reports an advisory, never a fail).
 *
 * `max_kph` is not capped at 80. The 規範 text of section 4.3.6 states no ceiling; the spec's "匝道的設計速率是
 * 40–80 km/h" (spec section 4.2) is not in that text, and table 4.3.6.1 stops at 80, so rampGrade(v > 80) is not_tabulated.
 */
export function rampDesignSpeedRange(type, v_main_kph) {
  if (type === 'cd_road') {
    return Object.freeze({
      min_kph: 60,
      max_kph: 80,
      type_floor_kph: null,
      floor_strength: null,
      floor_exceeds_band: false,
      table: '4.3.7',
      cell: '集散道路 60–80',
    });
  }
  if (!Object.hasOwn(RAMP_SPEED_FLOOR, type)) throw new TypeError('type must be one of loop, semi_direct, direct, cd_road');
  requirePositive('v_main_kph', v_main_kph);
  const max_kph = (8 * v_main_kph) / 10;
  const type_floor_kph = RAMP_SPEED_FLOOR[type];
  return Object.freeze({
    min_kph: v_main_kph / 2,
    max_kph,
    type_floor_kph,
    floor_strength: '不宜',
    floor_exceeds_band: type_floor_kph > max_kph,
    table: '4.3.6',
    cell: `第 1 點 (1)：主線 ${v_main_kph} 的 50%–80%；${type} 不宜低於 ${type_floor_kph}；(2) 達不到時須佈設集散道路或加減速車道`,
  });
}
