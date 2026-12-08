// Shared builders for the bus, heavy-vehicle and articulated-vehicle variants. A variant is one consistent body: an engine
// preset is kept only where its mass and length are both within 10% of the sourced values (R13); otherwise the value is
// scaled by mass (derived) or dropped (unavailable), and the old number stays in the note as `legacy: <value>`.
import { CLASSES } from "../classes.js";
import { unavailable } from "../legacy-entries.js";
import { MODELS } from "../models.js";
import { FIELDS } from "../../schema.js";
import { LEGACY } from "../legacy.js";

const modelById = new Map(MODELS.map(model => [model.id, model]));
export const requiredFor = classId => [...new Set(CLASSES.find(cls => cls.id === classId).models.flatMap(ref => modelById.get(ref.model).requires))];

export const PS_TO_W = 735.49875; // one metric horsepower in watts
const rec = (key, value, source, status, note) => ({ value, unit: FIELDS[key].unit, source, status, note });
export const measured = (key, value, source, note) => rec(key, value, source, "measured", note);
export const derived = (key, value, source, note) => rec(key, value, source, "derived", note);
export const watts = ps => Math.round(ps * PS_TO_W);

// A sourced value replaces a legacy one: keep the old number and say which engine it came from.
export function replaced(old, entry) {
  if (!old || old.status !== "legacy") return entry;
  return { ...entry, note: `${entry.note}；legacy: ${old.value}（${old.source}：${old.note}）` };
}

// Engine values that scale with vehicle mass: vehicleSpec scales the cornering stiffness this way when a caller
// overrides the mass; scaling the pitch and roll spring and damper the same way is this library's assumption.
const MASS_SCALED = new Set(["cornering_front_npr", "cornering_rear_npr", "pitch_stiffness_nmprad", "pitch_damping_nmsprad", "roll_stiffness_nmprad", "roll_damping_nmsprad"]);

// An engine entry whose preset is more than 10% off the variant in mass or length: scale by mass (CdA by frontal area) as
// `derived`, or drop it as `unavailable`. Tyre pressure is the friction functions' default argument, not a preset value.
function retire(key, old, preset, own) {
  if (old.source === "legacy-weather_surface") return old;
  const mass = own.curb_mass_kg.value, length = own.length_m.value;
  const from = `legacy: ${old.value}（${old.source}：${old.note}）`;
  const off = `引擎預設 ${preset.type}（質量 ${preset.mass} kg、全長 ${preset.length} m）與本型號（${mass} kg、${length} m）的質量或全長相差超過 10%`;
  if (MASS_SCALED.has(key)) {
    const ratio = mass / preset.mass;
    const why = key.startsWith("cornering") ? "vehicleSpec 在呼叫端改質量時也這樣縮放側偏剛度" : "俯仰與側傾的剛度與阻尼比照質量縮放，是本庫的假設，引擎沒有這樣做";
    return derived(key, Math.round(old.value * ratio), old.source, `${from}；${off}，所以 × 質量比 ${mass} ÷ ${preset.mass} = ${ratio.toFixed(3)}（${why}）；仍是引擎預設值縮放，不是實測`);
  }
  if (key === "cda_m2") {
    const ratio = (own.width_m.value * own.height_m.value) / (preset.width * preset.height);
    return derived(key, Number((old.value * ratio).toFixed(3)), old.source, `${from}；${off}，所以 × 迎風面積比（寬 × 高）${own.width_m.value} × ${own.height_m.value} ÷ (${preset.width} × ${preset.height}) = ${ratio.toFixed(3)}，假設阻力係數不變；仍是引擎預設值縮放，不是實測`);
  }
  return unavailable(key, `${from}；${off}，且這個量不隨質量縮放，所以不沿用`);
}

// legacy: the vehicleLegacy() block (or undefined when the engines have no entry); preset: the physics_vehicle row name.
// `fill` is the unavailable reason for fields nothing sources. `values` are the sourced entries.
export function makeVariant({ id, cls, label, template, note, legacy, preset, values, fill, required, keepLegacy = [] }) {
  const physical = {};
  for (const key of required) physical[key] = legacy?.[key] ?? unavailable(key, fill);
  // The friction functions' default tyre pressure sits on every default variant (R14), even where no model of the class requires it.
  if (legacy?.tyre_pressure_kpa && !physical.tyre_pressure_kpa) physical.tyre_pressure_kpa = legacy.tyre_pressure_kpa;
  for (const [key, entry] of Object.entries(values)) physical[key] = replaced(legacy?.[key], entry);
  if (legacy && preset) {
    const row = LEGACY.physics_vehicle.types[preset].values;
    const info = { type: preset, mass: row.mass, length: row.length, width: row.width, height: row.height };
    const within = (a, b) => Math.abs(a - b) / b <= 0.10;
    const keep = within(row.mass, physical.curb_mass_kg.value) && within(row.length, physical.length_m.value);
    for (const [key, entry] of Object.entries(physical)) {
      if (entry.status !== "legacy") continue;
      // Engine values from a preset that is close enough in mass and length are the same body: kept, still labelled legacy.
      if (!keep) physical[key] = retire(key, entry, info, physical);
    }
  } else if (legacy) {
    // No engine preset exists for this variant: a legacy entry survives only when it is the friction default tyre pressure,
    // or a field the variant explicitly keeps because no sourced value of the same quantity exists (keepLegacy).
    for (const [key, entry] of Object.entries(physical)) {
      if (entry.status === "legacy" && entry.source !== "legacy-weather_surface" && !keepLegacy.includes(key)) physical[key] = unavailable(key, `legacy: ${entry.value}（${entry.source}：${entry.note}）；沒有對應的引擎預設表可比較質量與全長，不沿用`);
    }
  }
  return { id, class: cls, label, render: { template }, note, physical };
}

// Front-end geometry for cab-over trucks and buses: see notes/heavy.md.
export const FRONT_WHY = "UN R127（見出處 unece-wp29-2010-127-pedestrian）只定義小客車與輕型貨車（M1、N1）的量法，不涵蓋大型車；大客車與貨車前方近乎垂直，引擎蓋前緣沒有意義；保險桿上下緣與前方防撞（under-run）高度沒有取得任何一份大型車車款的實測或規範頁面（道路交通安全規則第 39 條只提到防止捲入與後方安全防護裝置，數值在車輛安全檢測基準，未打開）。此模型（front-geometry-contact）尚未實作，沒有引擎需要這個值";
export const FRONT_KEYS = ["bumper_top_m", "bumper_bottom_m", "bonnet_leading_edge_m", "windscreen_wad_m"];
export const frontGeometryUnavailable = () => Object.fromEntries(FRONT_KEYS.map(key => [key, unavailable(key, FRONT_WHY)]));

export const CG_WHY = "查過的重型車慣量與重心文獻都沒有可用的實測表：UMTRI-83-10 卷 I（umtri-83-10-vol1，Ervin 等 1983）只給模擬採用的約定（載貨拖車的組合重心高 80 英寸 = 203 cm），不是實測；UMTRI-83-17 Vol. 2（Winkler，Inertial properties of commercial vehicles）、NHTSA 與 NTIS 的 PDF 被伺服器拒絕下載（HTTP 403 或 Access Denied），沒有取得；NHTSA DOT HS 811 099 是事故問題定義報告，沒有車輛參數表。以小客車實測比（Heydinger 1999）套到大型車或駕駛室前置的車身不合適，所以不推算";
