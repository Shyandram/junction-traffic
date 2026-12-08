// Pedestrian variants: body size from the NAHSIT adult survey and the child growth percentiles, proportions (centre of
// gravity, hip height) from Snyder 1977, walking speed from Taiwanese crossing observations. A type keeps the engine's
// 0.5 m square footprint when its sourced mass and stature are both within 10% of the engine's 1.7 m, 75 kg person
// (adult male, pregnant woman); every other type scales that square by stature (the engine models a person as a square, not an anthropometric width).
// Why each choice was made: notes/two-wheelers.md.
import { CLASSES } from "../classes.js";
import { MODELS } from "../models.js";
import { FIELDS } from "../../schema.js";
import { LEGACY } from "../legacy.js";
import { fromLegacy, pick, unavailable } from "../legacy-entries.js";
import { CHILD_P50, PROPORTION_AGE, SNYDER, cgRatio, hipRatio, pooled, pooledN } from "./people-reference.js";

const modelById = new Map(MODELS.map(model => [model.id, model]));
const REQUIRED = [...new Set(CLASSES.find(cls => cls.id === "pedestrian").models.flatMap(ref => modelById.get(ref.model).requires))];
// Fields this task adds for every person type, whether or not a model reads them yet.
export const PERSON_EXTRA = ["cg_height_m", "hip_height_m"];

const NAHSIT = "nahsit-peng-2023";
const rec = (key, value, source, status, note) => ({ value, unit: FIELDS[key].unit, ...(source ? { source } : {}), status, note });
const round = (x, digits) => Number(x.toFixed(digits));
const fmt = (x, digits = 3) => x.toFixed(digits);

const ENGINE_PERSON = LEGACY.sandbox.types.pedestrian.values; // 0.5 x 0.5 x 1.7 m, 75 kg

// A sourced value replaces a legacy one: keep the old number and say which engine it came from.
function replaced(old, entry) {
  if (!old || old.status !== "legacy") return entry;
  return { ...entry, note: `${entry.note}；legacy: ${old.value}（${old.source}：${old.note}）` };
}

// Body types: stature (m), mass (kg), the Snyder proportions band, and how the numbers were obtained.
function adult(sex, band) {
  const h = pooled(sex, band, "h") / 100, w = pooled(sex, band, "w"), n = pooledN(sex, band);
  const label = `${band === "adult" ? "19 到未滿 65 歲" : "65 歲以上"}${sex === "male" ? "男" : "女"}`;
  return {
    stature: round(h, 3), mass: round(w, 1), age: PROPORTION_AGE[band], sex, source: NAHSIT,
    statureNote: `${label}四或五個年齡層的身高平均，依樣本數加權：Σ(n × 平均身高) ÷ Σn，N=${n}（nahsit-peng-2023 表二；調查是 2013-2016 年）`,
    massNote: `${label}體重同樣依樣本數加權平均，N=${n}（nahsit-peng-2023 表四）`,
  };
}
function even(a, b, label) {
  return {
    stature: round((a.stature + b.stature) / 2, 3), mass: round((a.mass + b.mass) / 2, 1), age: a.age, sex: "mix", source: NAHSIT,
    statureNote: `男女各占一半：(${a.stature} + ${b.stature}) ÷ 2 = ${fmt((a.stature + b.stature) / 2)} m；${label}沒有性別比例的出處，取各半是假設`,
    massNote: `男女各占一半：(${a.mass} + ${b.mass}) ÷ 2 = ${fmt((a.mass + b.mass) / 2, 1)} kg；${label}沒有性別比例的出處，取各半是假設`,
  };
}
function child(age) {
  const { boy, girl } = CHILD_P50[age];
  return {
    stature: round((boy.h + girl.h) / 200, 3), mass: round((boy.w + girl.w) / 2, 1), age: PROPORTION_AGE[age === 6 ? "child_young" : "child_older"], sex: "mix",
    source: "drgrowup-2026-child-height-weight",
    statureNote: `${age} 歲男女童第 50 百分位身高平均：(${boy.h} + ${girl.h}) ÷ 2 cm（兒童生長表，第二手轉載；男女各占一半是假設）`,
    massNote: `${age} 歲男女童第 50 百分位體重平均：(${boy.w} + ${girl.w}) ÷ 2 kg（同一頁表）`,
  };
}

export const BODIES = {
  adult_male: adult("male", "adult"),
  adult_female: adult("female", "adult"),
  elderly_male: adult("male", "elderly"),
  elderly_female: adult("female", "elderly"),
  child_young: child(6),
  child_older: child(10),
};
BODIES.adult_mix = even(BODIES.adult_male, BODIES.adult_female, "成年人");
BODIES.elderly_mix = even(BODIES.elderly_male, BODIES.elderly_female, "高齡者");

// Stature, mass, centre of gravity and hip height of one body type, as value records.
export function bodyRecords(body) {
  const cg = cgRatio(body.age, body.sex), hip = hipRatio(body.age), snyder = SNYDER[body.age];
  const sexLabel = { male: "男", female: "女", mix: "男女各半" }[body.sex];
  const cgRows = body.sex === "mix" ? `男 ${snyder.cgPct.male.pct}%（N=${snyder.cgPct.male.n}）與女 ${snyder.cgPct.female.pct}%（N=${snyder.cgPct.female.n}）的平均` : `${sexLabel} ${snyder.cgPct[body.sex].pct}%（N=${snyder.cgPct[body.sex].n}）`;
  return {
    stature_m: rec("stature_m", body.stature, body.source, "derived", body.statureNote),
    body_mass_kg: rec("body_mass_kg", body.mass, body.massSource ?? body.source, "derived", body.massNote),
    cg_height_m: rec("cg_height_m", round(body.stature * cg, 3), "snyder-1977-child-anthropometry", "derived",
      `站姿全身重心高 = 身高 × ${fmt(cg, 4)} = ${body.stature} × ${fmt(cg, 4)}；比值是 Snyder 1977 第 95 頁「Standing CG (% stature)」${snyder.band} 歲組 ${cgRows}（同一批受試者逐人算的比值，相對仰臥身高，套在站姿身高上假設兩者相等；樣本是 N 很小的子樣本，美國 1975 年）；ijrr-2019-child-com-path 稱站立兒童與成人重心約為身高的 57%，兩者一致`),
    hip_height_m: rec("hip_height_m", round(body.stature * hip, 3), "snyder-1977-child-anthropometry", "derived",
      `髖高（轉子高）= 身高 × ${fmt(hip, 4)} = ${body.stature} × ${fmt(hip, 4)}；比值是 Snyder 1977 ${snyder.band} 歲組平均轉子高 ${snyder.trochanteric} cm ÷ 全樣本平均身高 ${snyder.stature} cm（轉子高來自 N 較小的子樣本，與全樣本不是同一批人，比值有未量化的偏差；男女合計）`),
  };
}

const sandboxFootprint = () => ({
  length_m: pick("length_m", [["sandbox", "pedestrian", "length"]], "行人以 0.5 m 方形表示"),
  width_m: pick("width_m", [["sandbox", "pedestrian", "width"]], "行人以 0.5 m 方形表示"),
  height_m: pick("height_m", [["sandbox", "pedestrian", "height"], ["render_height", "pedestrian", "height"]]),
});

function person({ id, label, note, body, footprint = "auto", extra = {} }) {
  const old = sandboxFootprint();
  const records = bodyRecords(body);
  const physical = { ...records };
  physical.height_m = replaced(old.height_m, rec("height_m", body.stature, body.source, "derived", `人的高度取身高：${body.statureNote}`));
  // R13: the engine's square stays only where the sourced mass and stature are both within 10% of the engine person.
  const massOff = Math.abs(body.mass - ENGINE_PERSON.mass) / ENGINE_PERSON.mass;
  const statureOff = Math.abs(body.stature - ENGINE_PERSON.height) / ENGINE_PERSON.height;
  if (footprint === "auto" && massOff <= 0.1 && statureOff <= 0.1) {
    physical.length_m = old.length_m;
    physical.width_m = old.width_m;
  } else if (footprint === "auto") {
    // R15: scaling the square by the stature ratio is allowed as `derived`, with the formula in the note.
    const side = round(ENGINE_PERSON.length * body.stature / ENGINE_PERSON.height, 3);
    const trigger = [];
    if (massOff > 0.1) trigger.push(`質量 ${body.mass} kg 與引擎的 ${ENGINE_PERSON.mass} kg 相差 ${(massOff * 100).toFixed(1)}%，超過 10%`);
    if (statureOff > 0.1) trigger.push(`身高 ${body.stature} m 與引擎的 ${ENGINE_PERSON.height} m 相差 ${(statureOff * 100).toFixed(1)}%，超過 10%`);
    const why = `引擎以 ${ENGINE_PERSON.length} m 方形代表人（studio/sandbox/profiles.js），不是人體寬度；${trigger.join("、")}，所以引擎值不沿用，改按身高比縮放：${ENGINE_PERSON.length} × ${body.stature} ÷ ${ENGINE_PERSON.height} = ${fmt(side)}`;
    for (const key of ["length_m", "width_m"]) {
      physical[key] = { ...rec(key, side, "legacy-sandbox", "derived", `legacy: ${ENGINE_PERSON.length}（legacy-sandbox：沙盒行人 ${key === "length_m" ? "length" : "width"}）；${why}；仍是引擎表示法的縮放，不是量測的肩寬或胸厚`) };
    }
  }
  Object.assign(physical, extra);
  const out = {};
  for (const key of [...REQUIRED, ...PERSON_EXTRA]) out[key] = physical[key] ?? unavailable(key, "沒有取得出處");
  // The default's stature and mass replace legacy engine numbers; keep the old ones in the note.
  if (id === "pedestrian.adult_male") {
    const legacyStature = pick("stature_m", [["sandbox", "pedestrian", "height"]], "physics/ragdoll.js 沒給身高時的預設為 1.75 m（未入快照）");
    const legacyMass = pick("body_mass_kg", [["sandbox", "pedestrian", "mass"]], "physics/ragdoll.js 沒給質量時的預設同為 75 kg（未入快照）");
    out.stature_m = replaced(legacyStature, out.stature_m);
    out.body_mass_kg = replaced(legacyMass, out.body_mass_kg);
    out.walk_speed_mps = replaced(fromLegacy("sandbox", "walk_speed_mps", 1.1 + 0.5 / 2,
      "studio/sandbox/engine.js spawnPedestrians：speed = 1.1 + 0.5·U(0,1)（字面常數，未入快照），取期望值 1.1 + 0.5/2"), out.walk_speed_mps);
  }
  return { id, class: "pedestrian", label, note, physical: out };
}

const OBSERVED = "cpu-2009-adult-walking-speed";
const ELDER = "cpu-2009-elder-child-walking-speed";
const walk = (value, source, status, note) => ({ walk_speed_mps: rec("walk_speed_mps", value, source, status, note) });
const childSpeed = round((1.17 * 168 + 1.15 * 215) / (168 + 215), 2);

const PREGNANT_GAIN = round(67.0 - 56.1, 1);
const pregnantBody = (() => {
  const base = BODIES.adult_female;
  // Height stays the NAHSIT adult-female value (source unchanged); only the mass cites the pilot study as well.
  return { ...base, mass: round(base.mass + PREGNANT_GAIN, 1), massSource: "frontiers-2023-pregnancy-gait",
    massNote: `成年女性平均體重 ${base.mass} kg（nahsit-peng-2023 表四，加權）+ 孕婦與對照組的體重差 ${PREGNANT_GAIN} kg（67.0 − 56.1，frontiers-2023-pregnancy-gait 表一，20 人對 20 人，孕週 32.25 ± 5.36；試驗性研究）；體重差來自後者，身高仍取 nahsit-peng-2023 的成年女性平均（該研究的孕婦樣本身高 1.66 m 不用）` };
})();

export const VARIANTS = [
  person({
    id: "pedestrian.adult_male", label: "成年男性（預設）", body: BODIES.adult_male,
    note: "預設型號。身高體重取 2013-2016 年國民營養調查 19 到未滿 65 歲男性（加權平均），與引擎的 1.7 m、75 kg 差距在 10% 內，所以沙盒的 0.5 m 方形足跡沿用（legacy）。步行速度取台灣路口實測的單獨男性 1.23 m/s，取代引擎的期望值 1.35 m/s。重心高是 Snyder 比值，並與「站立兒童與成人重心約為身高 57%」的陳述交叉檢查（ijrr-2019-child-com-path）。",
    extra: walk(1.23, OBSERVED, "measured", "台灣 8 個路口攝影觀測，13 到 64 歲單獨步行男性 1,794 人平均（標準差 0.20，第 15 百分位 1.02）；穿越路口實測，不是實驗室舒適速度；表 4"),
  }),
  person({
    id: "pedestrian.adult_female", label: "成年女性", body: BODIES.adult_female,
    note: "19 到未滿 65 歲女性，國民營養調查加權平均。",
    extra: walk(1.18, OBSERVED, "measured", "台灣 8 個路口攝影觀測，單獨步行女性 1,697 人平均（標準差 0.20，第 15 百分位 0.98）；表 4"),
  }),
  person({
    id: "pedestrian.elderly_male", label: "高齡男性", body: BODIES.elderly_male,
    note: "65 歲以上男性，國民營養調查五個年齡層加權平均（身高與體重隨年齡下降，85 歲以上最低）。",
    extra: walk(0.89, ELDER, "measured", "新竹市路口，65 歲以上單獨步行男性 126 人平均（標準差 0.16，第 15 百分位 0.73）；表 5；穿越路口實測，只有新竹一個城市"),
  }),
  person({
    id: "pedestrian.elderly_female", label: "高齡女性", body: BODIES.elderly_female,
    note: "65 歲以上女性，國民營養調查五個年齡層加權平均。",
    extra: walk(0.89, ELDER, "measured", "新竹市路口，65 歲以上單獨步行女性 151 人平均（標準差 0.15，第 15 百分位 0.73）；表 5"),
  }),
  person({
    id: "pedestrian.child_young", label: "幼童（約 6 歲）", body: BODIES.child_young,
    note: "6 歲男女童第 50 百分位身高體重；重心與髖高比值取 Snyder 的 5.5-6.5 歲組。步行速度沒有 6 歲的實測，沿用 7 到 12 歲孩童的值（假設）。",
    extra: walk(childSpeed, ELDER, "assumed", `台灣只有 7 到 12 歲孩童的實測（單獨步行女 168 人 1.17、男 215 人 1.15 m/s，依人數加權 ${childSpeed}），沒有 6 歲；這裡把 7 到 12 歲的值套到 6 歲，6 歲兒童的速度可能較低`),
  }),
  person({
    id: "pedestrian.child_older", label: "兒童（約 10 歲）", body: BODIES.child_older,
    note: "10 歲男女童第 50 百分位身高體重；比值取 Snyder 的 9.5-10.5 歲組。",
    extra: walk(childSpeed, ELDER, "derived", `7 到 12 歲孩童單獨步行速度依人數加權：(1.17 × 168 + 1.15 × 215) ÷ (168 + 215) = ${childSpeed} m/s（新竹市路口，表 6）；10 歲落在其中`),
  }),
  person({
    id: "pedestrian.pregnant", label: "孕婦", body: pregnantBody,
    note: "孕晚期（孕週約 32）孕婦：身高取成年女性平均，體重加上試驗性研究的孕婦與對照組體重差。重心與髖高沿用成年比值，孕期重心前移與髖高變化沒有找到資料。",
    extra: walk(round(1.18 * 0.83 / 1.17, 2), "frontiers-2023-pregnancy-gait", "derived",
      `台灣成年女性實測 1.18 m/s（cpu-2009-adult-walking-speed）× 孕婦與對照組的速度比 0.83 ÷ 1.17（frontiers-2023-pregnancy-gait 表二，自選舒適速度，各 20 人）= ${fmt(1.18 * 0.83 / 1.17, 2)}；比值取自實驗室、基數取自路口，兩者條件不同`),
  }),
  person({
    id: "pedestrian.stroller", label: "推嬰兒車的成人", body: BODIES.adult_mix, footprint: "none",
    note: "成人推嬰兒車：身高與體重是推車成人本人（男女各半，假設），不含嬰兒車與車內嬰幼兒。嬰兒車的尺寸與質量沒有取得可靠出處（搜尋結果只看到原廠規格表的片段，沒有打開），所以足跡與步行速度是 unavailable；寬長不用成人的 0.5 m 方形替代。",
    extra: {
      length_m: unavailable("length_m", "含嬰兒車的足跡沒有統計樣本；搜尋摘要提到原廠規格約寬 0.46 到 0.60 m、展開長約 0.87 到 1.05 m，但那些頁面沒有打開，不採用"),
      width_m: unavailable("width_m", "同 length_m"),
      walk_speed_mps: unavailable("walk_speed_mps", "沒有找到推嬰兒車的步行速度研究（只有成人本人的速度，且群體人數多會變慢）"),
      height_m: rec("height_m", BODIES.adult_mix.stature, NAHSIT, "derived", `取推車成人的身高：${BODIES.adult_mix.statureNote}；推車把手與車篷的高度未計`),
    },
  }),
  person({
    id: "pedestrian.wheelchair", label: "手動輪椅使用者", body: BODIES.adult_mix, footprint: "none",
    note: "手動輪椅使用者連同輪椅：質量是英國 2005 年調查的自推輪椅加使用者總重，高度是占用高度，寬度與長度是占用尺寸；站姿身高、重心與髖高不適用，都是 unavailable（占用高度放在 height_m）。",
    extra: {
      stature_m: unavailable("stature_m", "調查量的是輪椅加使用者的占用高度 1,271 mm（見 height_m），不是站姿身高；ragdoll 讀 stature_m 當站立的人，餵占用高度會得到錯的身體，所以不填"),
      body_mass_kg: rec("body_mass_kg", 99.7, "ceds-2005-occupied-wheelchairs", "measured", "英國 2005 年調查，成人自推輪椅、使用者與攜帶物的總重平均 99.7 kg（表 16；5 百分位 65.6、95 百分位 145.2）；含輪椅，磅秤準確度 ±0.5 kg"),
      height_m: rec("height_m", 1.271, "ceds-2005-occupied-wheelchairs", "measured", "英國 2005 年調查，成人自推輪椅與使用者的占用高度平均 1,271 mm（表 10，458 人）；坐姿加輪椅的總高"),
      length_m: rec("length_m", 1.068, "ceds-2005-occupied-wheelchairs", "measured", "英國 2005 年調查，成人自推輪椅與使用者的占用長度平均 1,068 mm（表 12）；美國 IDeA 2010 的手動輪椅 276 人平均 1,150 mm，相差 7%"),
      width_m: rec("width_m", 0.685, "idea-2010-wheeled-mobility", "measured", "美國 IDeA 2010，手動輪椅 276 人占用寬度平均 685 mm；英國的裝置寬度（不含使用者）平均 635 mm（ceds 表 14）"),
      walk_speed_mps: rec("walk_speed_mps", 1.04, "slowik-2015-wheelchair-propulsion", "measured", "170 位有經驗的手動輪椅使用者在測功儀上的水平自選速度平均 1.04 m/s（標準差 0.30）；測功儀不是路面，速度在路面可能不同"),
      cg_height_m: unavailable("cg_height_m", "輪椅加使用者的重心高沒有取得出處（Snyder 的比值是站姿）"),
      hip_height_m: unavailable("hip_height_m", "占用座高平均 496 mm（idea-2010-wheeled-mobility）是坐墊下量到臀部的高度，不等於髖關節高，不直接當髖高"),
    },
  }),
];
