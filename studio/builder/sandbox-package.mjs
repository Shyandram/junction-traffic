// Sandbox scenario -> C++ core package (v0.6 T3, rule V6-08: an interface layer, no vehicle behaviour).
//
// sandboxPackage({ scenarioId, settings, durationS }) runs a built-in scenario's create() (studio/sandbox/scenarios.js) and
// writes what the core reads: manifest.json, map.json, arrivals.json and, as the scene needs them, signals.json, pedestrians.json
// and weather.json. Every setting the core cannot honour is listed in `unmapped` ({ key, value, level, reason }, register
// section 4) and never dropped silently. Pure and deterministic: the same scenario, settings and duration give the same bytes.
//
// Constants (docs/superpowers/research/2026-12-09-v06-rules-register.md): K-10 step 100 ms, K-11 duration 10 to 3600 s, K-14
// default duration 600 s, K-15 class weights, K-16 weather timelines (read from weatherOptions, not restated), K-40 1e-9.
// The arrival process copies the sandbox engine's: a gap of 1.2 s plus an exponential gap of mean 1 / rate (engine.js sampleHeadway,
// `min_headway_s ?? 1.2`); a pedestrian arrives after 1 s plus an exponential gap, walks 1.1 + 0.5 u m/s in a random direction
// (engine.js spawnPedestriansOff). Both are the engine's own values, not new constants.
import { crashPhysicsBlock } from "../../research/crash-physics-specs.mjs";
import { DRY_PEAK_MU, WeatherModel, tyreFriction } from "../../physics/weather.js";
import { COMMON_SETTINGS, SCENARIOS, settingsFor, weatherOptions } from "../sandbox/scenarios.js";
import { STEP_NS, canonicalJson, sha256 } from "./compile.mjs";
import { TICKS_PER_S } from "./controls.mjs";
import { hash32, stream } from "./demand.mjs";
import { liveBlock } from "./live-block.mjs";
import { BEHAVIOUR_SOURCE, applyBehaviourSource } from "./sandbox-behaviour.mjs";
import { VEHICLES } from "./vehicles.mjs";

export const OFFERED_SCENARIOS = Object.freeze(SCENARIOS.map(scenario => scenario.id));
export const UNMAPPED_LEVELS = Object.freeze(["ignored", "approximated", "blocked"]);
export const EXPORTER_VERSION = "v06-sandbox-1";
export const DEFAULT_DURATION_S = 600; // K-14
export const MIN_DURATION_S = 10; // K-11 (studio/lab/sandbox-run.mjs)
export const MAX_DURATION_S = 3600;
const MIN_HEADWAY_S = 1.2;
const RULE_SECTIONS = ["junctions", "movements", "lanes", "directors"];
const VEHICLE_TYPES = ["car", "motorcycle", "heavy_vehicle"];
const EPSILON = 1e-9;

export class SandboxExportError extends Error {
  constructor(message) {
    super(message);
    this.name = "SandboxExportError";
    this.code = "bad_request";
  }
}

const isPlain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const refuse = message => { throw new SandboxExportError(message); };

// --- capability matrix -------------------------------------------------------------------------------
// One entry per setting the T4 panel shows. status: "core" the core has the field, "lossy" it maps with a loss, "none" the core has
// nothing, "deferred" postponed by decision (U5). `row(value, settings)` returns { level, reason } when the setting must be listed.
const NARROW_REASON = "窄路段以輪流通行近似會車；轎車可並行的情形被保守處理";
const DEFERRED = "延後：旗手與警察（G22 到 G25）核心沒有對應機制，重啟後才提供（U5）";
export const CAPABILITY = {
  seed: { status: "core", core: "arrivals.json 與 pedestrians.json 的抽樣種子", evidence: "studio/builder/sandbox-package.mjs" },
  fidelity: { status: "none", core: "沒有擬真程度分級", evidence: "native/core/world/README.md「Remaining Gaps」：driver response delays and profiles",
    row: () => ({ level: "ignored", reason: "核心沒有擬真程度分級；反應、分心與車距分布走核心固定設定" }) },
  demandScale: { status: "core", core: "arrivals.json 的到達率乘上倍率", evidence: "engine.js:531 sampleHeadway" },
  motorcycleShare: { status: "core", core: "arrivals.json 的車種權重（car、motorcycle、heavy_vehicle）", evidence: "engine.js:1010 typeMix",
    row: (value, settings) => value + settings.heavyShare > 1 + EPSILON
      ? { level: "approximated", reason: "機車加大型車比例超過 100%，三類權重已按比例縮放到總和 1" } : null },
  heavyShare: { status: "core", core: "arrivals.json 的車種權重（heavy_vehicle）", evidence: "engine.js:1010 typeMix" },
  vehicleDetail: { status: "lossy", core: "核心每個車種一組固定車體（長、寬、高、質量）", evidence: "native/core/world/profile.h:44-50",
    row: value => value === "variant" ? { level: "approximated", reason: "核心每個車種只有一組固定車體；依參數庫型號抽樣只在 JS 沙盒" } : null },
  pedestrianScale: { status: "core", core: "pedestrians.json 的行人到達率乘上倍率", evidence: "engine.js:1100" },
  trafficControl: { status: "deferred", core: "核心沒有旗手", evidence: "docs/realism-goals.md G22 到 G25（使用者 2026-12-01 延後）",
    row: value => value === "flagger" ? { level: "blocked", reason: DEFERRED } : null },
  clearTime: { status: "none", core: "核心沒有事故排除計時", evidence: "native/core/world/README.md「Incidents and emergency」",
    row: () => ({ level: "ignored", reason: "核心沒有事故排除計時；撞毀的車輛停在原處" }) },
  aggressiveShare: { status: "none", core: "沒有每車駕駛風格", evidence: "native/core/world/profile.h", row: () => ({ level: "ignored", reason: "核心沒有激進駕駛這個參數" }) },
  reaction: { status: "none", core: "沒有反應時間設定", evidence: "native/core/world/README.md「Remaining Gaps」", row: () => ({ level: "ignored", reason: "核心沒有反應時間設定" }) },
  distractionRate: { status: "none", core: "沒有分心", evidence: "native/core/world/README.md「Remaining Gaps」", row: () => ({ level: "ignored", reason: "核心沒有駕駛分心" }) },
  redRunner: { status: "none", core: "沒有隨機闖紅燈（red_entry 只用於重播）", evidence: "native/core/world/scenario.cpp:2568 一帶 red_entry",
    row: () => ({ level: "ignored", reason: "核心沒有隨機闖紅燈；red_entry 只用在重播已知的闖入" }) },
  physics: { status: "lossy", core: "碰撞後走核心的簡化路徑（單次衝量加固定拖曳）；完整物理等 T5a、T5b", evidence: "native/core/world/world.cpp:1354-1356,6818",
    row: (value, settings, options = {}) => {
      if (value !== "full") return null;
      if (!options.crashPhysics) return { level: "approximated", reason: "完整碰撞物理（輪胎滑移、壓潰、行人人體、騎士分離）尚未接進核心；碰撞後走簡化路徑" };
      // world-v1 (T5a, T5b) takes only a dry surface (native/core/world/crash_physics.cpp: "surface must be dry").
      return settings.weather !== "clear" ? { level: "approximated", reason: "碰撞後物理走核心的 PhysicsWorld（world-v1），路面固定乾燥：天氣只影響車流，不進碰撞後的輪胎滑移" } : null;
    } },
  weather: { status: "core", core: "weather.json 的 ambient 時段（grip_scale、visibility_m 等）", evidence: "native/core/world/weather.cpp:42-65",
    row: (value, settings) => value !== "clear" && settings.physics === "basic" ? { level: "ignored", reason: "簡化物理沒有天氣（與 JS 沙盒一致）" } : null },
  weatherChange: { status: "lossy", core: "ambient 時段在漸變開始的時刻換成目標天氣", evidence: "scenarios.js:43,46 weatherOptions",
    row: (value, settings) => value !== "steady" && settings.weather !== "clear" && settings.physics !== "basic"
      ? { level: "approximated", reason: "核心的天氣是階梯：在漸變開始的時刻直接換成目標天氣，沒有逐步轉變" } : null },
  windSpeed: { status: "none", core: "風只進 ambient 輸出，車輛動力不受風影響", evidence: "native/core/world/scenario.cpp:811",
    row: value => value > 0 ? { level: "ignored", reason: "核心車輛不受側風影響；風速只放在天氣輸出" } : null },
  timeOfDay: { status: "core", core: "ambient.time_of_day_h（只在有天氣時輸出）", evidence: "native/core/world/scenario.cpp:811" },
  // junction
  greenNS: { status: "core", core: "signals.json 的 ns 與 walk-ns 時段", evidence: "scenarios.js:316-327" },
  greenEW: { status: "core", core: "signals.json 的 ew 與 walk-ew 時段", evidence: "scenarios.js:316-327" },
  approachRate: { status: "core", core: "arrivals.json 的每向到達率", evidence: "scenarios.js:340" },
  turnShare: { status: "core", core: "arrivals.json 的路線抽樣", evidence: "scenarios.js:332-340" },
  lanesPerApproach: { status: "core", core: "map.json 的車道與 movements", evidence: "scenarios.js:206" },
  leftTurnLane: { status: "core", core: "map.json 的車道與 movements", evidence: "scenarios.js:206" },
  laneDivider: { status: "core", core: "map.json 的 lane_change_zones：虛線與不畫是開放換道區，實線是 prohibited_crossing（意願 0）的換道區", evidence: "studio/builder/sandbox-package.mjs addLaneChanges（K-100、K-101）" },
  solidBeforeStop: { status: "core", core: "map.json 的 lane_change_zones：停止線前這一段是 prohibited_crossing（意願 0）的換道區", evidence: "studio/builder/sandbox-package.mjs addLaneChanges（K-100、K-101）" },
  centreLine: { status: "core", core: "map.json 的車道標線（只繪製）；沒有任何換道區跨過分向線，所以沒有車越線", evidence: "studio/builder/sandbox-package.mjs addLaneChanges（K-100）" },
  stopLineMarking: { status: "core", core: "map.json 的停止線 painted（只繪製）", evidence: "scenarios.js:288" },
  crosswalkMarking: { status: "core", core: "map.json 的行人穿越道 painted（只繪製）", evidence: "scenarios.js:289" },
  // narrow
  // Two opposing lanes: the road is roadWidth - 0.4 (each lane roadWidth / 2 - 0.2), the bridge bridgeWidth - 0.2 (scenarios.js:378-379).
  roadWidth: { status: "lossy", core: "車道 width_m；寬度低於兩個大型車加間隙的路段成為 single_lane_sections", evidence: "native/core/world/scenario.cpp:1657-1700",
    row: value => value - 0.4 < NARROW_WIDTH_M ? { level: "approximated", reason: NARROW_REASON } : null },
  bridgeWidth: { status: "lossy", core: "橋面（低於門檻時）成為 single_lane_sections 的兩條動線", evidence: "native/core/world/scenario.cpp:1657-1700",
    row: value => value - 0.2 < NARROW_WIDTH_M ? { level: "approximated", reason: NARROW_REASON } : null },
  bays: { status: "none", core: "避車彎只留在地圖（繪製）", evidence: "scenarios.js:392-407",
    row: value => value > 0 ? { level: "ignored", reason: "避車彎只進地圖繪製；核心沒有避車規則" } : null },
  grade: { status: "lossy", core: "車道高程（車身姿態）；核心車流不算坡度阻力", evidence: "native/core/world/world.cpp:1624",
    row: value => value > 0 ? { level: "approximated", reason: "坡度只進車道高程與車身姿態；核心沒有坡度阻力" } : null },
  rate: { status: "core", core: "arrivals.json 的每向或總到達率", evidence: "scenarios.js:420-422,513-514" },
  // obstacle
  laneWidth: { status: "core", core: "車道 width_m", evidence: "scenarios.js:441" },
  intrusion: { status: "lossy", core: "roadside_stops 的 lateral_offset_m；核心沒有借對向車道", evidence: "docs/realism-goals.md G3",
    row: () => ({ level: "approximated", reason: "違停位置進核心的路邊停車；後車借對向車道繞行（G3）核心尚未支援" }) },
  eastRate: { status: "core", core: "arrivals.json 的東向到達率", evidence: "scenarios.js:481" },
  westRate: { status: "core", core: "arrivals.json 的西向到達率", evidence: "scenarios.js:482" },
  truckStay: { status: "core", core: "roadside_stops 的 clear_tick", evidence: "native/core/world/scenario.cpp:3153" },
  // crash
  brakeTime: { status: "lossy", core: "伺服端依畫面逐 tick 送核心的 accelerations 動作（前車急煞）", evidence: "native/core/world/stream.cpp:290-300；world.cpp:2942-2983；studio/builder/sandbox-script.mjs",
    row: () => ({ level: "approximated", reason: "前車急煞由工作階段經核心的動作通道送出（只在即時工作階段有，離線跑套件沒有）；核心把煞車夾在車種的煞車能力（轎車 4.0 m/s²），不是腳本的 7.5 m/s²" }) },
  distractFollower: { status: "lossy", core: "後車的 accelerations 鎖在分心起點的加速度，持續 distractFollower 秒", evidence: "同 brakeTime",
    row: () => ({ level: "approximated", reason: "後車分心由工作階段鎖住後車的加速度；沙盒會讓後車先貼近前車，核心不能逐車改駕駛參數，所以改成等到適合的一對車（最多 25 s）才動手" }) },
  rules: { status: "lossy", core: "lanes 的 speed_mps、types 與 movements 的移除進地圖；其餘交通工具見 unmapped", evidence: "studio/sandbox/rules.js:1-24" },
};

const DECLARED = scenario => [...COMMON_SETTINGS, ...scenario.settings];
const SCENE_OF = new Map(SCENARIOS.map(scenario => [scenario.id, scenario]));

// Keys the T4 panel shows that the matrix does not describe (the test keeps this empty).
export function uncoveredSettings() {
  return SCENARIOS.flatMap(scenario => DECLARED(scenario).filter(field => !CAPABILITY[field.key]).map(field => `${scenario.id}.${field.key}`));
}

// --- settings ----------------------------------------------------------------------------------------

function checkSettings(scenario, input) {
  if (!isPlain(input)) refuse("settings 必須是物件。");
  const fields = new Map(DECLARED(scenario).map(field => [field.key, field]));
  const known = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === "rules") { known.rules = value; continue; }
    const field = fields.get(key);
    if (!field) refuse(`情境 ${scenario.id} 沒有這個設定：${key}`);
    if (field.type === "select") {
      if (!field.options.some(([option]) => option === value)) refuse(`設定 ${key} 的值不在選項內。`);
    } else {
      if (typeof value !== "number" || !Number.isFinite(value) || value < field.min || value > field.max) refuse(`設定 ${key} 必須是 ${field.min} 到 ${field.max} 的數字。`);
      if (key === "seed" && !Number.isInteger(value)) refuse("設定 seed 必須是整數。");
    }
    known[key] = value;
  }
  return known;
}

// Class weights from the sandbox's global mix (engine.js:1010 typeMix); a pair above 1 is scaled so the weights sum to 1.
export function classWeights({ motorcycleShare, heavyShare }) {
  const car = Math.max(0, 1 - motorcycleShare - heavyShare);
  const total = car + motorcycleShare + heavyShare;
  return { car: car / total, motorcycle: motorcycleShare / total, heavy_vehicle: heavyShare / total };
}

// --- traffic tools (settings.rules) ---------------------------------------------------------------------

function applyRules(map, rules, unmapped) {
  if (!isPlain(rules)) refuse("rules 必須是物件。");
  for (const section of Object.keys(rules)) if (!RULE_SECTIONS.includes(section)) refuse(`rules 沒有這一區：${section}`);
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const removed = new Set();
  for (const [id, change] of Object.entries(rules.lanes ?? {})) {
    const lane = lanes.get(id);
    if (!lane || !isPlain(change)) refuse(`rules.lanes 找不到車道：${id}`);
    for (const key of Object.keys(change)) if (key !== "speed_mps" && key !== "types") refuse(`rules.lanes.${id} 不接受 ${key}`);
    if (change.speed_mps !== undefined) {
      if (!(Number.isFinite(change.speed_mps) && change.speed_mps > 0)) refuse(`rules.lanes.${id}.speed_mps 必須是正數。`);
      lane.speed_limit_mps = change.speed_mps;
    }
    if (change.types !== undefined) {
      if (!Array.isArray(change.types) || !change.types.length || change.types.some(type => !VEHICLE_TYPES.includes(type))) refuse(`rules.lanes.${id}.types 必須是車種清單。`);
      lane.allowed_types = [...change.types];
    }
  }
  for (const [id, keep] of Object.entries(rules.movements ?? {})) {
    const index = map.movements.findIndex(movement => movement.id === id);
    if (index < 0 || typeof keep !== "boolean") refuse(`rules.movements 找不到連接：${id}`);
    if (keep) continue;
    const [movement] = map.movements.splice(index, 1);
    removed.add(`${movement.incoming_lane_id}>${movement.outgoing_lane_id}`);
    const from = lanes.get(movement.incoming_lane_id);
    from.successors = from.successors.filter(next => next !== movement.outgoing_lane_id);
    for (const group of map.signal_groups ?? []) group.movement_ids = group.movement_ids.filter(next => next !== id);
  }
  for (const [id, junction] of Object.entries(rules.junctions ?? {})) {
    if (!isPlain(junction)) refuse(`rules.junctions.${id} 必須是物件。`);
    for (const [key, value] of Object.entries(junction)) {
      unmapped.push({ key: `rules.junctions.${id}.${key}`, value, level: "ignored", reason: "核心沒有執行時切換路口規則（號誌改標誌、禁止停車入箱、紅燈右轉、行人、時制）；要用就改套件的號誌檔" });
    }
  }
  for (const [id, director] of Object.entries(rules.directors ?? {})) {
    if (!isPlain(director)) refuse(`rules.directors.${id} 必須是物件。`);
    unmapped.push({ key: `rules.directors.${id}`, value: director, level: "blocked", reason: DEFERRED });
  }
  return removed;
}

// --- geometry ------------------------------------------------------------------------------------------

const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, a[2] ?? 0];

function pointInPolygon(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if ((yi > point[1]) !== (yj > point[1]) && point[0] < (xj - xi) * (point[1] - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segmentsCross(a, b, c, d) {
  const side = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return side(a, b, c) !== side(a, b, d) && side(c, d, a) !== side(c, d, b);
}

function pathTouches(path, polygon) {
  if (path.some(point => pointInPolygon(point, polygon))) return true;
  for (let i = 1; i < path.length; i++) {
    for (let k = 0; k < polygon.length; k++) if (segmentsCross(path[i - 1], path[i], polygon[k], polygon[(k + 1) % polygon.length])) return true;
  }
  return false;
}

// The narrow scene's narrow stretches. The sandbox makes two opposing vehicles take turns where the road is narrower than the two
// bodies plus a clearance (engine.js narrowStretches). The core has the rule (single_lane_sections, scenario.cpp:1657-1700; demo
// research/corridor-narrow-road-demo.mjs): each direction is a movement from the lane before the stretch to the lane after it, the two
// movements take turns, the downhill one yielding. A stretch is a run of consecutive lane pieces whose usable width (this lane plus the
// oncoming lane) is below two heavy-vehicle widths plus the clearance (K-86). A section needs a lane on each side: where the stretch
// touches the end of the road, the entry lane is a run-up of a setback plus one heavy-vehicle length (K-87) laid straight beyond the road's
// start, so vehicles wait outside the road, not beside the opposite direction's leaving vehicles (two heavy vehicles do not fit side by
// side in 2.1 m lanes); the exit lane is the last polyline segment of the last piece, shorter than the setback.
// It is conservative: cars that could pass side by side take turns too, which is why roadWidth and bridgeWidth are `approximated`.
const NARROW_CLEARANCE_M = 0.9; // K-86, engine.js:1003
const NARROW_WIDTH_M = 2 * VEHICLES.heavy_vehicle.width_m + NARROW_CLEARANCE_M;
const arcLength = points => points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point[0] - points[i][0], point[1] - points[i][1], (point[2] ?? 0) - (points[i][2] ?? 0)), 0);

function convertNarrowStretches(map, notes) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const hasPredecessor = new Set(map.lanes.flatMap(lane => lane.successors ?? []));
  const usable = lane => lane.width_m + (lanes.get(lane.opposite_lane_id)?.width_m ?? Infinity);
  const chains = map.lanes.filter(lane => lane.opposite_lane_id && !hasPredecessor.has(lane.id)).map(first => {
    const chain = [first];
    while (lanes.get(chain.at(-1).successors?.[0])?.opposite_lane_id) chain.push(lanes.get(chain.at(-1).successors[0]));
    return chain;
  });
  const runs = [];
  for (const chain of chains) {
    let start = -1;
    chain.forEach((lane, index) => {
      const narrow = usable(lane) < NARROW_WIDTH_M;
      if (narrow && start < 0) start = index;
      if ((!narrow || index === chain.length - 1) && start >= 0) {
        runs.push({ chain, from: start, to: narrow ? index : index - 1 });
        start = -1;
      }
    });
  }
  const key = ids => [...ids].sort().join(",");
  const pairs = [];
  for (const run of runs) {
    const ids = run.chain.slice(run.from, run.to + 1).map(lane => lane.id);
    const opposite = runs.find(other => other !== run && key(other.chain.slice(other.from, other.to + 1).map(lane => lane.id)) === key(ids.map(id => lanes.get(id).opposite_lane_id)));
    if (opposite && !pairs.some(pair => pair.includes(run))) pairs.push([run, opposite]);
  }
  const movements = [];
  const sections = [];
  const removed = new Set();
  const heavy = VEHICLES.heavy_vehicle.length_m; // K-91: the setback; the in and out lanes hold the setback plus one vehicle (K-87)
  const stubLength = 2 * heavy;
  pairs.forEach(([first, second], index) => {
    const ids = [];
    for (const run of [first, second]) {
      const pieces = run.chain.slice(run.from, run.to + 1);
      const head = pieces[0];
      const tail = pieces.at(-1);
      const before = run.from > 0 ? run.chain[run.from - 1] : null;
      const after = run.to < run.chain.length - 1 ? run.chain[run.to + 1] : null;
      if (pieces.length === 1 && !before && !after) return;
      let path = pieces.flatMap((lane, i) => (i === 0 ? lane.centerline_m : lane.centerline_m.slice(1)));
      let incoming = before;
      let outgoing = after;
      if (!before) { // the stretch starts at the road's start: a run-up lane before it, outside the road (see above)
        const [first, second] = head.centerline_m;
        const reach = Math.hypot(...first.map((value, axis) => value - second[axis]));
        const behind = first.map((value, axis) => value + (value - second[axis]) / reach * stubLength);
        incoming = { ...head, centerline_m: [behind, first], passing_places: [] };
        head.successors = [];
        run.stub = { lane: head, replace: incoming };
      }
      if (!after) { // the stretch ends at the road's end: the last polyline segment stays as the exit lane (shorter than the setback, K-87)
        const m = tail.centerline_m.length - 2;
        outgoing = { ...tail, centerline_m: tail.centerline_m.slice(m), passing_places: [], successors: [] };
        path = path.slice(0, path.length - (tail.centerline_m.length - 1 - m));
        run.exit = { lane: tail, replace: outgoing };
      }
      const limits = pieces.map(lane => lane.speed_limit_mps).filter(Number.isFinite);
      const id = `${head.id.replace(/-[^-]+$/u, "")}-narrow-${index + 1}`;
      movements.push({ id, incoming_lane_id: incoming.id, outgoing_lane_id: outgoing.id, path_m: path, ...(limits.length && { speed_limit_mps: Math.min(...limits) }) });
      ids.push(id);
      for (const lane of pieces) removed.add(lane.id);
      if (before) before.successors = before.successors.map(id => id === head.id ? outgoing.id : id);
      if (run.stub) { run.stub.replace.successors = [outgoing.id]; removed.delete(head.id); }
      if (run.exit) removed.delete(tail.id);
    }
    sections.push({ id: `narrow-${index + 1}`, movement_ids: ids.sort(), control_source: "uncontrolled", priority_rule: "uphill", yield_setback_m: heavy });
  });
  if (!sections.length) return;
  for (const run of pairs.flat()) {
    for (const end of [run.stub, run.exit]) if (end) Object.assign(end.lane, end.replace);
  }
  map.lanes = map.lanes.filter(lane => !removed.has(lane.id));
  map.movements.push(...movements);
  map.single_lane_sections = sections;
  notes.push(`窄路段：${sections.length} 個路段的可用寬度低於 ${NARROW_WIDTH_M} m（兩個大型車車寬加 ${NARROW_CLEARANCE_M} m），改成核心的單線路段（single_lane_sections）：兩向輪流通行、下坡讓上坡，路段內取最低速限；道路起點外多接一段 ${stubLength.toFixed(2)} m 的入口車道供等待。`);
}

// T8 (register K-100 to K-104): lane changes on a multi-lane approach. The sandbox engine has no lane-change model (a vehicle keeps the
// lane it spawned in); the core has one, so the exporter gives it the zones. Per ordered pair of adjacent through lanes of an approach
// (the left-turn lane is not part of any pair: a bay stays left-turn only) and per vehicle class the core lets change (car, motorcycle;
// lane_change.cpp:1018-1024 refuses the others), one zone per stretch of the divider's paint: a stretch drawn solid is a zone with
// `prohibited_crossing` and willingness 0 (nobody crosses it, K-101); any other stretch is an open zone. The paint is read from the map
// (`left_marking` of the right-hand lane of the pair, which is what the renderer draws), so the zones follow `laneDivider` and
// `solidBeforeStop` without restating them. A through arrival gets the outgoing arm as its destination group: with one fixed outgoing
// lane only its own lane reaches it, and the core finds no route from the next lane (K-102).
const LANE_CHANGE_TYPES = ["car", "motorcycle"];
const polylineLength = points => points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point[0] - points[i][0], point[1] - points[i][1]), 0);

function markingRuns(lane, total) {
  const marking = lane.left_marking;
  if (Array.isArray(marking)) return marking.map(run => ({ from: run.from_m, to: Math.min(run.to_m, total), solid: /solid/u.test(run.style) }));
  return [{ from: 0, to: total, solid: typeof marking === "string" && /solid/u.test(marking) }];
}

function addLaneChanges(map, seed, notes) {
  const approaches = new Map();
  for (const lane of map.lanes) {
    const match = /^(.+)-in-(\d+)$/u.exec(lane.id);
    if (match) approaches.set(match[1], [...(approaches.get(match[1]) ?? []), { lane, index: Number(match[2]) }]);
  }
  const zones = [];
  for (const [, entries] of approaches) {
    const through = entries.sort((a, b) => a.index - b.index).map(entry => entry.lane);
    for (let k = 0; k + 1 < through.length; k++) {
      const [left, right] = [through[k], through[k + 1]];
      if (left.adjacent_right_id !== right.id) continue;
      const total = polylineLength(left.centerline_m);
      const runs = [];
      for (const run of markingRuns(right, total).filter(item => item.to - item.from > EPSILON).sort((a, b) => a.from - b.from)) {
        const last = runs.at(-1);
        if (last && last.solid === run.solid && Math.abs(last.to - run.from) < EPSILON) last.to = run.to;
        else runs.push({ ...run });
      }
      for (const [source, target] of [[left, right], [right, left]]) {
        for (const type of LANE_CHANGE_TYPES) {
          runs.forEach((run, index) => zones.push({ id: `lc-${source.id}>${target.id}-${type}-${index + 1}`, source_lane_id: source.id, target_lane_id: target.id,
            source_s_m: [run.from, run.to], target_s_m: [run.from, run.to], allowed_types: [type], trigger: "slower-leader",
            source: run.solid ? `studio sandbox ${right.id} divider, solid` : `studio sandbox ${right.id} divider, open`,
            ...(run.solid && { prohibited_crossing: { seed, willingness_probability: 0 } }) }));
        }
      }
    }
  }
  if (!zones.length) return;
  map.lane_change_zones = zones;
  map.destination_groups = [...new Set(map.lanes.map(lane => /^(.+)-out-\d+$/u.exec(lane.id)?.[1]).filter(Boolean))].sort()
    .map(name => ({ id: `${name}-out`, lane_ids: map.lanes.filter(lane => lane.id.startsWith(`${name}-out-`)).map(lane => lane.id) })).filter(group => group.lane_ids.length > 1);
  notes.push("換道：每個同向相鄰車道對（不含左轉專用道）依標線輸出換道區；實線段的 prohibited_crossing 意願為 0，沒有車越線。大型車在核心不換道（核心只讓轎車與機車換道），保持出生車道。");
}

function addDestinationGroups(map, arrivals) {
  const groups = new Set((map.destination_groups ?? []).map(group => group.id));
  if (!groups.size) return;
  const movements = new Map(map.movements.map(movement => [`${movement.incoming_lane_id}>${movement.outgoing_lane_id}`, movement.id]));
  for (const arrival of arrivals) {
    const arm = arrival.end_lane_id.replace(/-\d+$/u, "");
    if (groups.has(arm) && /-through-/u.test(movements.get(`${arrival.start_lane_id}>${arrival.end_lane_id}`) ?? "")) arrival.destination_group_id = arm;
  }
}

// The engine's conflict rule (engine.js prepareControls): movements of different approaches conflict where their paths cross or
// where they enter the same outgoing lane. The core yields on `conflict_movement_ids`; without them crossing vehicles collide.
function addMovementConflicts(map) {
  const conflicts = new Map(map.movements.map(movement => [movement.id, new Set()]));
  const crossing = (a, b) => a.path_m.slice(1).some((end, p) => b.path_m.slice(1).some((other, q) => segmentsCross(a.path_m[p], end, b.path_m[q], other)));
  for (let i = 0; i < map.movements.length; i++) {
    for (let j = i + 1; j < map.movements.length; j++) {
      const [a, b] = [map.movements[i], map.movements[j]];
      if (a.incoming_lane_id === b.incoming_lane_id) continue;
      if (a.outgoing_lane_id === b.outgoing_lane_id || crossing(a, b)) { conflicts.get(a.id).add(b.id); conflicts.get(b.id).add(a.id); }
    }
  }
  for (const movement of map.movements) if (conflicts.get(movement.id).size) movement.conflict_movement_ids = [...conflicts.get(movement.id)].sort();
}

// A sandbox crosswalk is a polygon; the core wants the line a pedestrian walks (along the polygon's long side's normal) and the
// movements that cross it. Without conflict bands the whole movement waits for the walker, the core's own conservative form.
function convertCrosswalks(map) {
  for (const crossing of map.crosswalks ?? []) {
    const [p0, p1, p2, p3] = crossing.polygon_m;
    const long = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) >= Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    crossing.path_m = long ? [mid(p0, p3), mid(p1, p2)] : [mid(p0, p1), mid(p3, p2)];
    crossing.conflict_movement_ids = map.movements.filter(movement => pathTouches(movement.path_m, crossing.polygon_m)).map(movement => movement.id).sort();
  }
}

// Lane successors with no movement between them are direct seams the core checks to 0.05 m; the sandbox builds those from
// per-piece tangents and may miss by a little. The successor starts exactly where its predecessor ends.
function joinSeams(map, notes) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const moved = new Set(map.movements.map(movement => `${movement.incoming_lane_id}>${movement.outgoing_lane_id}`));
  let count = 0;
  let largest = 0;
  for (const lane of map.lanes) {
    for (const id of lane.successors ?? []) {
      const next = lanes.get(id);
      if (!next || moved.has(`${lane.id}>${id}`)) continue;
      const end = lane.centerline_m.at(-1);
      const gap = Math.hypot(...end.map((value, axis) => value - next.centerline_m[0][axis]));
      if (gap === 0) continue;
      next.centerline_m[0] = [...end];
      count += 1;
      largest = Math.max(largest, gap);
    }
  }
  if (count) notes.push(`車道接縫：${count} 處接縫對齊到前一段的終點，最大位移 ${largest.toFixed(4)} m（核心的接縫容差 0.05 m）。`);
}

function convertRoadsideStops(map, statics, notes, durationTicks) {
  const byId = new Map((statics ?? []).map(item => [item.id, item]));
  const written = new Set();
  for (const stop of map.roadside_stops ?? []) {
    const source = byId.get(stop.id);
    if (!source) continue;
    written.add(stop.id);
    stop.type = source.type;
    if (source.clear_after_s != null) {
      const tick = Math.round(source.clear_after_s * TICKS_PER_S);
      if (tick >= 1 && tick <= durationTicks) stop.clear_tick = tick;
    }
  }
  const skipped = (statics ?? []).filter(item => !written.has(item.id));
  if (skipped.length) notes.push(`施工錐與護欄（${skipped.length} 件：${skipped.map(item => item.id).join("、")}）沒有輸出：核心沒有非車輛的路邊障礙類型，也沒有借道繞行規則。`);
}

// --- arrivals, pedestrians, signals, weather ---------------------------------------------------------

function pick(weights, random) {
  const entries = Object.entries(weights).filter(([, weight]) => weight > 0).sort(([a], [b]) => a < b ? -1 : 1);
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let x = random() * total;
  for (const [key, weight] of entries) { if (x < weight) return key; x -= weight; }
  return entries.at(-1)[0];
}

function buildArrivals({ demand, map, removed, settings, weights, durationTicks, notes }) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const allowed = (ids, type) => ids.every((id, index) => lanes.get(id).allowed_types.includes(type) && !removed.has(`${id}>${ids[index + 1]}`));
  const arrivals = [];
  let skipped = 0;
  for (const entry of demand) {
    const rate = entry.rate_vph * settings.demandScale / 3600;
    if (!(rate > 0)) continue;
    const random = stream(hash32(`${settings.seed}:${entry.prefix}`));
    const options = (Array.isArray(entry.route[0]) ? entry.route : [entry.route]).map(option => option.filter(id => lanes.has(id)));
    let t = 0;
    let serial = 0;
    while (true) {
      t += (entry.min_headway_s ?? MIN_HEADWAY_S) - Math.log(1 - random()) / rate;
      const tick = Math.max(1, Math.round(t * TICKS_PER_S));
      if (tick > durationTicks) break;
      const type = pick(weights, random);
      const usable = options.filter(option => allowed(option, type));
      const chosen = usable.length ? usable[Math.min(usable.length - 1, Math.floor(random() * usable.length))] : null;
      if (!chosen) { skipped += 1; continue; }
      const limits = chosen.map(id => lanes.get(id).speed_limit_mps).filter(Number.isFinite);
      if (!limits.length) refuse(`路線 ${chosen.join(">")} 的車道都沒有速限。`);
      serial += 1;
      arrivals.push({ id: `${entry.prefix}-${String(serial).padStart(4, "0")}`, type, tick, start_lane_id: chosen[0], end_lane_id: chosen.at(-1), desired_mps: Math.min(...limits) });
    }
  }
  if (skipped) notes.push(`${skipped} 輛到達因為沒有該車種可走的路線而略過。`);
  return arrivals.sort((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : 1));
}

function buildPedestrians({ demand, map, settings, durationTicks }) {
  const crossings = new Set((map.crosswalks ?? []).map(crossing => crossing.id));
  const rows = [];
  for (const entry of demand ?? []) {
    const rate = (entry.rate_ph ?? 200) * settings.pedestrianScale / 3600;
    if (!(rate > 0) || !crossings.has(entry.crosswalk_id)) continue;
    const random = stream(hash32(`${settings.seed}:ped:${entry.crosswalk_id}`));
    let t = 0;
    for (let serial = 1; ; serial++) {
      t += 1 - Math.log(1 - random()) / rate;
      const tick = Math.max(1, Math.round(t * TICKS_PER_S));
      if (tick > durationTicks) break;
      rows.push({ id: `ped-${entry.crosswalk_id}-${String(serial).padStart(4, "0")}`, crosswalk_id: entry.crosswalk_id, tick,
        direction: random() < 0.5 ? 1 : -1, speed_mps: 1.1 + random() * 0.5 });
    }
  }
  return rows.sort((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : 1));
}

function signalRows(signals, groupIds, durationTicks) {
  const rows = [];
  for (const id of groupIds) {
    const program = signals[id];
    if (!program) continue;
    const total = program.cycle.reduce((sum, [, length]) => sum + length, 0);
    const stateAt = tick => {
      let u = (((tick / TICKS_PER_S + (program.offset ?? 0) + EPSILON) % total) + total) % total;
      for (const [state, length] of program.cycle) { if (u < length) return state; u -= length; }
      return program.cycle.at(-1)[0];
    };
    let from = 0;
    let state = stateAt(0);
    for (let tick = 1; tick <= durationTicks + 1; tick++) {
      const next = tick === durationTicks + 1 ? null : stateAt(tick);
      if (next !== state) { rows.push({ signal_group_id: id, tick: from, until_tick: tick, state, source: "studio-sandbox" }); from = tick; state = next; }
    }
  }
  return rows;
}

export function ambientOf(base, condition) {
  const model = new WeatherModel({ ...base, condition, time_of_day_h: (base.time_of_day_h ?? 13) % 24 });
  const state = model.ambient();
  const grip = tyreFriction(state.surface, 0, { waterFilmMm: state.water_film_mm }).peak / DRY_PEAK_MU;
  return { ...state, grip_scale: Math.min(1, grip) };
}

export function buildWeather(settings, durationTicks) {
  const { timeline, ...base } = weatherOptions(settings);
  if (!timeline) return { ambient: ambientOf(base, settings.weather) };
  const first = timeline[0].condition;
  const last = timeline.at(-1).condition;
  const change = Math.round(timeline.findLast(key => key.condition === first).t * TICKS_PER_S);
  const periods = [{ tick: 0, until_tick: Math.min(change, durationTicks + 1), ...ambientOf(base, first) }];
  if (change <= durationTicks) periods.push({ tick: change, until_tick: durationTicks + 1, ...ambientOf(base, last) });
  return { ambient: periods };
}

// --- the package --------------------------------------------------------------------------------------

const compact = value => `${JSON.stringify(value)}\n`;

// v0.7 T10 (V7-07, D5, D6; register K-300 to K-303): two top-level arguments, not settings. Absent, the package is the v0.6 one byte for byte
// (except D6: a package with lanesPerApproach >= 2 gets touch_separation "moving-only"). Neither enters `settings` or `settings_sha256`.
export const PEDESTRIAN_MODELS = Object.freeze(["legacy", "crowd"]);
export const TOUCH_SEPARATIONS = Object.freeze(["moving-only", "off"]);
// K-124 to K-129 and K-135 (V7-01) and K-270 (V7-02): the registered values, copied into every package that asks for `crowd`.
const PEDESTRIAN_CROWD_BLOCK = Object.freeze({ version: "social-force-v1", tau_s: 0.5, ped_a: 25, ped_b: 0.08, wall_a: 10, wall_b: 0.1, veh_a: 0.93, veh_b: 1.54, body_radius_m: 0.3 });
const PEDESTRIAN_YIELD_BLOCK = Object.freeze({ version: "gap-v1", critical_gap_margin_s: 2.0, yielded_speed_mps: 0.5, step_off_latency_s: 3.0 });

// v0.8: `liveControls: true` adds closed_loop.live_controls (studio/builder/live-block.mjs) and returns `live`, what the session needs to
// translate a settings change into core controls. Absent, the package is unchanged.
export function sandboxPackage({ scenarioId, settings = {}, durationS, behaviourSource, crashPhysics, pedestrianModel, touchSeparation, liveControls } = {}) {
  const scenario = typeof scenarioId === "string" ? SCENE_OF.get(scenarioId) : undefined;
  if (!scenario) refuse(`沒有這個沙盒情境：${String(scenarioId)}；可用的是 ${OFFERED_SCENARIOS.join("、")}。`);
  const notes = [];
  const known = checkSettings(scenario, settings);
  const { rules, ...given } = known;
  const full = settingsFor(scenario, given);
  if (durationS !== undefined && !(typeof durationS === "number" && Number.isFinite(durationS))) refuse("durationS 必須是數字。");
  const wanted = durationS ?? DEFAULT_DURATION_S;
  const duration = Math.min(MAX_DURATION_S, Math.max(MIN_DURATION_S, wanted));
  if (duration !== wanted) notes.push(`時長 ${wanted} s 已夾到 ${duration} s（${MIN_DURATION_S} 到 ${MAX_DURATION_S} s）。`);
  const durationTicks = Math.round(duration * TICKS_PER_S);

  if (crashPhysics !== undefined && typeof crashPhysics !== "boolean") refuse("crashPhysics 必須是 true 或 false。");
  if (pedestrianModel !== undefined && !PEDESTRIAN_MODELS.includes(pedestrianModel)) refuse(`pedestrianModel 只能是 ${PEDESTRIAN_MODELS.map(item => `"${item}"`).join(" 或 ")}。`);
  if (touchSeparation !== undefined && !TOUCH_SEPARATIONS.includes(touchSeparation)) refuse(`touchSeparation 只能是 ${TOUCH_SEPARATIONS.map(item => `"${item}"`).join(" 或 ")}。`);
  const unmapped = [];
  for (const field of DECLARED(scenario)) {
    const result = CAPABILITY[field.key].row?.(full[field.key], full, { crashPhysics: crashPhysics === true });
    if (result) unmapped.push({ key: field.key, value: full[field.key], ...result });
  }

  const created = scenario.create(full);
  const map = { topology_version: "connected-3d-v1", coordinate_frame: { axes: "ENU", origin: null }, ...structuredClone(created.map) };
  const removed = rules === undefined ? new Set() : applyRules(map, rules, unmapped);
  joinSeams(map, notes);
  if (scenario.id === "narrow") convertNarrowStretches(map, notes);
  addMovementConflicts(map);
  convertCrosswalks(map);
  convertRoadsideStops(map, created.statics, notes, durationTicks);
  if (scenario.id === "junction") addLaneChanges(map, full.seed, notes);
  if (scenario.id === "crash") notes.push("沒有輸出換道區（lane_change_zones）：T8 只輸出路口的換道區；撞毀後同向雙車道的繞行換道不在 T8 範圍。");

  const weights = classWeights(full);
  const arrivals = buildArrivals({ demand: created.demand, map, removed, settings: full, weights, durationTicks, notes });
  addDestinationGroups(map, arrivals);
  const documents = { "map.json": map, "arrivals.json": arrivals };
  const closedLoop = { model: "lane-following-v1", demand: "arrivals.json" };
  if (behaviourSource !== undefined) { // T11, V6-06: optional G5 wiring, off by default
    if (behaviourSource !== BEHAVIOUR_SOURCE) refuse(`behaviourSource 只能是 "${BEHAVIOUR_SOURCE}"。`);
    applyBehaviourSource({ arrivals: documents["arrivals.json"], closedLoop, unmapped, notes });
  }
  // T13 D-A: world-v1 crash physics (T5a, T5b) when the session asks for it and the physics setting is "full"; absent, the package is as before.
  if (crashPhysics === true && full.physics === "full") closedLoop.crash_physics = crashPhysicsBlock();
  // T10: pedestrianModel "crowd" = both pedestrian blocks (K-300); D6: a multi-lane package turns the touch fix on unless the caller says "off" (K-301).
  if (pedestrianModel === "crowd") {
    closedLoop.pedestrian_crowd = { ...PEDESTRIAN_CROWD_BLOCK };
    closedLoop.pedestrian_yield = { ...PEDESTRIAN_YIELD_BLOCK };
  }
  if (liveControls !== undefined && typeof liveControls !== "boolean") refuse("liveControls 必須是 true 或 false。");
  if (liveControls === true) {
    const groups = new Set((map.destination_groups ?? []).map(group => group.id));
    const through = new Map(map.movements.map(movement => [`${movement.incoming_lane_id}>${movement.outgoing_lane_id}`, movement.id]));
    const destinationGroupOf = (start, end) => {
      const arm = end.replace(/-\d+$/u, "");
      return groups.has(arm) && /-through-/u.test(through.get(`${start}>${end}`) ?? "") ? arm : null;
    };
    closedLoop.live_controls = liveBlock({ demand: created.demand, map, seed: full.seed, weights, scale: full.demandScale, destinationGroupOf });
  }
  const touch = touchSeparation ?? (Math.round(Number(full.lanesPerApproach ?? 1)) >= 2 ? "moving-only" : undefined);
  if (touch === "moving-only") closedLoop.touch_separation = "moving-only";
  const signals = signalRows(created.signals ?? {}, (map.signal_groups ?? []).map(group => group.id), durationTicks);
  if (signals.length) { closedLoop.signals = "signals.json"; documents["signals.json"] = signals; }
  const pedestrians = buildPedestrians({ demand: created.pedestrians, map, settings: full, durationTicks });
  if (pedestrians.length) { closedLoop.pedestrians = "pedestrians.json"; documents["pedestrians.json"] = pedestrians; }
  if (full.weather !== "clear" && full.physics !== "basic") { closedLoop.weather = "weather.json"; documents["weather.json"] = buildWeather(full, durationTicks); }

  const files = Object.fromEntries(Object.entries(documents).map(([name, value]) => [name, compact(value)]));
  const manifest = { schema_version: "0.1", scenario_id: `sandbox/${scenario.id}`, site_id: "studio-synthetic", coordinate_frame: { axes: "ENU", origin: null },
    step_ns: STEP_NS, duration_ticks: durationTicks, closed_loop: closedLoop, source: { dataset: "studio-sandbox", recording_id: `sandbox-${scenario.id}` },
    generation: { exporter: EXPORTER_VERSION, seed: full.seed, class_weights: weights,
      settings_sha256: sha256(canonicalJson({ ...full, ...(rules === undefined ? {} : { rules }) })),
      files_sha256: Object.fromEntries(Object.keys(files).sort().map(name => [name, sha256(files[name])])),
      ...(pedestrianModel === undefined ? {} : { pedestrian_model: pedestrianModel }), // K-302: additive, present only when the argument was passed
      ...(touch === undefined ? {} : { touch_separation: touch }) },
    map: "map.json" };
  files["manifest.json"] = compact(manifest);
  return { files, manifest_sha256: sha256(files["manifest.json"]), unmapped, notes, scripts: structuredClone(created.scripts ?? []),
    ...(liveControls === true ? { live: { scenarioId: scenario.id, settings: full, rules, durationTicks, map: structuredClone(map), signals: structuredClone(created.signals ?? {}), removed: [...removed] } } : {}) };
}
