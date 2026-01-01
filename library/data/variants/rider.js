// Rider variants (motorcycle riders and passengers, cyclists): the same body tables as the pedestrians, plus the helmet
// worn and the cargo carried. The rider-separation model only reads stature and mass; the other fields are what a later
// model (head impact, cargo) will need. cg_height_m is the standing centre of gravity: the seated posture on a bike was
// not found. Why each choice was made: notes/two-wheelers.md.
import { CLASSES } from "../classes.js";
import { MODELS } from "../models.js";
import { FIELDS } from "../../schema.js";
import { pick, unavailable } from "../legacy-entries.js";
import { BODIES, PERSON_EXTRA, bodyRecords } from "./pedestrian.js";
import { BICYCLE_HELMET_G, OPEN_FACE_HELMET_MEAN_G, OPEN_FACE_HELMET_N, YOUTH_HELMET_G, mean } from "./people-reference.js";

const modelById = new Map(MODELS.map(model => [model.id, model]));
const REQUIRED = [...new Set(CLASSES.find(cls => cls.id === "rider").models.flatMap(ref => modelById.get(ref.model).requires))];
export const RIDER_FIELDS = [...REQUIRED, ...PERSON_EXTRA, "helmet_mass_kg", "cargo_mass_kg"];

const rec = (key, value, source, status, note) => ({ value, unit: FIELDS[key].unit, ...(source ? { source } : {}), status, note });
const kg = grams => Number((grams / 1000).toFixed(3));

const WEAR_MOTO = "騎乘機車每次都戴安全帽 96.4%（12 歲以上，2021 年國民健康訪問調查自陳，cna-2025-helmet-wearing）";
const WEAR_BIKE = "騎自行車每次都戴 11.7%、從來沒有或幾乎從來沒有戴 80.4%（12 歲以上，2021 年國民健康訪問調查自陳，cna-2025-helmet-wearing）";

// Mass of the helmet when worn (a value of 0 is outside the field's range, so "no helmet" is not stored here).
const motorcycleHelmet = () => rec("helmet_mass_kg", kg(OPEN_FACE_HELMET_MEAN_G), "webbikeworld-helmet-weights", "derived",
  `開放式（open-face）安全帽 ${OPEN_FACE_HELMET_N} 款的重量欄平均 ${OPEN_FACE_HELMET_MEAN_G} g ÷ 1000（多為 L 尺寸、西方品牌；台灣常見的半罩式與 3/4 罩的質量沒有找到出處，CNS 2396 的質量限值也沒有取得，見 bsmi-cns2396-intro）。這是戴著時的質量；戴帽率：${WEAR_MOTO}`);
const adultBicycleHelmet = () => rec("helmet_mass_kg", kg(mean(BICYCLE_HELMET_G)), "annbiomed-2024-bicycle-helmets", "derived",
  `英國暢銷的 ${BICYCLE_HELMET_G.length} 款自行車安全帽表列質量的平均：Σ質量 ÷ ${BICYCLE_HELMET_G.length} = ${mean(BICYCLE_HELMET_G).toFixed(1)} g（230 到 560 g；英國市場，不是台灣）。這是戴著時的質量；戴帽率：${WEAR_BIKE}`);
const youthBicycleHelmet = () => rec("helmet_mass_kg", kg(mean(YOUTH_HELMET_G)), "annbiomed-2025-youth-helmets", "derived",
  `${YOUTH_HELMET_G.length} 款兒童自行車安全帽表列質量的平均（去掉 2 款全罩式）：Σ質量 ÷ ${YOUTH_HELMET_G.length} = ${mean(YOUTH_HELMET_G).toFixed(1)} g（美國市場，不是台灣）。這是戴著時的質量；戴帽率：${WEAR_BIKE}（12 歲以上，兒童沒有數字）`);
const noCargo = why => rec("cargo_mass_kg", 0, undefined, "assumed", `${why}：本型號定義為不帶貨（0 是定義，不是量測）`);

function rider({ id, label, note, body, helmet, cargo, bodyOverride = {} }) {
  const physical = { ...bodyRecords(body), ...bodyOverride, helmet_mass_kg: helmet, cargo_mass_kg: cargo };
  const out = {};
  for (const key of RIDER_FIELDS) out[key] = physical[key] ?? unavailable(key, "沒有取得出處");
  if (id === "rider.adult_male") {
    // The sourced body replaces the engine's 1.7 m, 75 kg person; keep the old numbers in the notes.
    for (const [key, source] of [["stature_m", "height"], ["body_mass_kg", "mass"]]) {
      const old = pick(key, [["sandbox", "pedestrian", source]]);
      out[key] = { ...out[key], note: `${out[key].note}；legacy: ${old.value}（${old.source}：${old.note}；engine.js 內分離後的人是字面常數 0.5 × 0.5 × 1.7 m、75 kg，未入快照，只比對相同）` };
    }
  }
  return { id, class: "rider", label, note, physical: out };
}

export const VARIANTS = [
  rider({
    id: "rider.adult_male", label: "成年男性騎士（預設）", body: BODIES.adult_male, helmet: motorcycleHelmet(), cargo: noCargo("成年男性騎士"),
    note: "預設型號，機車騎士。身高體重取國民營養調查 19 到未滿 65 歲男性；機車駕駛 52.8% 是男性、年齡 30 到未滿 50 歲占 44.3%（motc-2025-motorcycle-survey-113），本型號用成年人整體的平均，不依細分年齡。安全帽取開放式平均質量；騎機車每次都戴安全帽的比例 96.4%（cna-2025-helmet-wearing）。",
  }),
  rider({
    id: "rider.adult_female", label: "成年女性騎士", body: BODIES.adult_female, helmet: motorcycleHelmet(), cargo: noCargo("成年女性騎士"),
    note: "機車騎士，19 到未滿 65 歲女性（機車駕駛 47.2% 是女性）。安全帽質量沒有可用的 CNS 2396 數值：標準檢驗局的介紹只說有「質量」檢驗項目、沒有給限值（bsmi-cns2396-intro）。",
  }),
  rider({
    id: "rider.elderly_male", label: "高齡男性騎士", body: BODIES.elderly_male, helmet: motorcycleHelmet(), cargo: noCargo("高齡男性騎士"),
    note: "機車騎士，65 歲以上男性（機車駕駛 13.4% 為 65 歲以上，7.5% 為 70 歲以上）。",
  }),
  rider({
    id: "rider.elderly_female", label: "高齡女性騎士", body: BODIES.elderly_female, helmet: motorcycleHelmet(), cargo: noCargo("高齡女性騎士"),
    note: "機車騎士，65 歲以上女性。",
  }),
  rider({
    id: "rider.delivery", label: "外送員（含外送箱）", body: BODIES.adult_male, helmet: motorcycleHelmet(),
    cargo: unavailable("cargo_mass_kg", "外送箱與餐點的質量沒有取得出處（搜尋只找到保溫袋與箱的商品頁，沒有外送員實際載重）"),
    note: "食物外送員。身高體重以成年男性代表：外送員的性別與年齡沒有取得統計（勞動部人數 14.5 萬人是第二手轉述，沒有性別年齡分項），這個選擇是假設。外送箱與餐點的質量是 unavailable。",
  }),
  rider({
    id: "rider.passenger_adult", label: "成人乘客（後座）", body: BODIES.adult_mix, helmet: motorcycleHelmet(), cargo: noCargo("成人乘客"),
    note: "機車後座成人乘客，男女各半（乘客的性別年齡沒有統計，假設）。機車最常乘載人數（含駕駛）2 人占 25.4%（motc-2025-motorcycle-survey-113）。",
  }),
  rider({
    id: "rider.passenger_child", label: "兒童乘客（後座）", body: BODIES.child_young,
    helmet: unavailable("helmet_mass_kg", "兒童機車安全帽的質量與兒童乘坐機車的戴帽率都沒有取得出處"),
    cargo: noCargo("兒童乘客"),
    note: "機車後座兒童乘客，以 6 歲身高體重代表（乘載兒童的年齡分布沒有統計，假設）。",
  }),
  rider({
    id: "rider.cyclist_commuter", label: "通勤與公共自行車騎士", body: BODIES.adult_mix, helmet: adultBicycleHelmet(), cargo: noCargo("通勤騎士"),
    note: "日常與 YouBike 騎士，成人男女各半（性別沒有統計，假設）。多數人不戴安全帽：騎自行車每次都戴只有 11.7%，所以安全帽質量只在戴帽時才存在。",
  }),
  rider({
    id: "rider.cyclist_sport", label: "運動型公路車騎士", body: BODIES.adult_male, helmet: adultBicycleHelmet(), cargo: noCargo("運動騎士"),
    bodyOverride: { body_mass_kg: unavailable("body_mass_kg", "運動型騎士的體重沒有取得出處：國民營養調查是一般成人，運動員較瘦，不能直接套用；身高取成年男性（性別假設）") },
    note: "公路車運動騎士。身高以成年男性代表（假設），體重 unavailable。",
  }),
  rider({
    id: "rider.cyclist_child", label: "兒童自行車騎士", body: BODIES.child_older, helmet: youthBicycleHelmet(), cargo: noCargo("兒童騎士"),
    note: "騎自行車的兒童，以 10 歲身高體重代表（年齡分布沒有統計，假設）。",
  }),
  rider({
    id: "rider.cyclist_elderly", label: "高齡自行車騎士", body: BODIES.elderly_mix, helmet: adultBicycleHelmet(), cargo: noCargo("高齡騎士"),
    note: "65 歲以上的自行車騎士，男女各半（假設）。",
  }),
];
