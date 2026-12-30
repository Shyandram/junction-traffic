// Live settings of one core sandbox session (v0.8). Interface layer: it turns what the Studio page asks for ("需求倍率 1.5", "天氣 雨",
// "把這條路速限改 30", "號誌時相…") into the `controls` rows the C++ core takes at a tick boundary (native/core/world/live_controls.h). It
// holds the session's current settings and rules so the next change is a difference, and it says in words what the core cannot do live.
// No vehicle behaviour is decided here.
import { TrafficRules, programsFromTiming } from "../sandbox/rules.js";
import { COMMON_SETTINGS, SCENARIOS, settingsFor, weatherOptions } from "../sandbox/scenarios.js";
import { ambientOf, classWeights } from "./sandbox-package.mjs";

// Settings the core takes while it runs, by what they change.
const DEMAND_KEYS = ["demandScale", "approachRate", "rate", "eastRate", "westRate"];
const MIX_KEYS = ["motorcycleShare", "heavyShare"];
const WEATHER_KEYS = ["weather", "timeOfDay", "windSpeed"];
const SIGNAL_KEYS = ["greenNS", "greenEW"];
export const LIVE_KEYS = Object.freeze([...DEMAND_KEYS, ...MIX_KEYS, ...WEATHER_KEYS, ...SIGNAL_KEYS]);

const RESTART_REASONS = {
  seed: "亂數種子只在開始時用一次",
  fidelity: "核心沒有擬真程度分級",
  vehicleDetail: "車體尺寸在車輛進場時固定",
  pedestrianScale: "行人的到達時間在開始時排好，核心還不能中途改",
  trafficControl: "核心沒有旗手",
  weatherChange: "天氣漸變要在開始時排好；執行中改天氣會立刻換成所選天氣",
  physics: "碰撞物理在開始時決定",
  turnShare: "各路線的抽樣權重在開始時排好，核心還不能中途改轉向比例",
  lanesPerApproach: "車道配置在開始時決定",
};
const TOOL_REASONS = {
  signals: "核心沒有執行中切換「號誌改標誌」的機制；關掉號誌後沒有標誌規則可接手。",
  signs: "核心沒有執行中的優先標誌（讓、停）規則。",
  restrict: "核心沒有執行中的路口規則（禁止入箱、紅燈右轉、行人通行）開關。",
  connect: "核心不能中途改變車道連接：已在路上的車早已排好路線。要移除轉向，請改設定後重新開始。",
  direct: "延後：旗手與警察（G22 到 G25）核心沒有對應機制。",
};

const isPlain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// What TrafficRules reads of a running world, built from the package's own map (the movements' conflicts and the crosswalk lines the
// exporter wrote), so the same junction detection that serves the JS sandbox serves the core one.
function rulesWorld(live) {
  const { map, signals } = live;
  const movements = new Map((map.movements ?? []).map(movement => [movement.id, movement]));
  const conflicts = new Map([...movements.keys()].map(id => [id, (movements.get(id).conflict_movement_ids ?? []).map(other => ({ other }))]));
  const crosswalks = new Map((map.crosswalks ?? []).filter(crossing => crossing.path_m?.length >= 2)
    .map(crossing => [crossing.id, { crossing, line: crossing.path_m }]));
  return { map, movements, conflicts, crosswalks, lanes: new Map(map.lanes.map(lane => [lane.id, lane])), signals: structuredClone(signals),
    baseSignals: structuredClone(signals), time: 0, restorePrograms() {}, onRulesChanged() {}, movementBetween: () => null, directors: null };
}

export function createLiveSession(live) {
  const scenario = SCENARIOS.find(item => item.id === live.scenarioId);
  let settings = { ...live.settings };
  const world = rulesWorld(live);
  const rules = new TrafficRules(world);
  const baseLanes = new Map(live.map.lanes.map(lane => [lane.id, { speed_mps: lane.speed_limit_mps ?? null, types: [...(lane.allowed_types ?? [])] }]));
  const created = values => scenario.create(settingsFor(scenario, values));
  const baseline = created(settings);
  const streams = baseline.demand.map(entry => ({ id: entry.prefix, rate_vph: entry.rate_vph * settings.demandScale }));
  const groupIds = new Set((live.map.signal_groups ?? []).map(group => group.id));

  const info = () => {
    const described = rules.describe();
    return { ...described, directors: [], obstructions: [] };
  };

  function describe() {
    const known = new Set(COMMON_SETTINGS.concat(scenario.settings).map(field => field.key));
    return {
      live_keys: LIVE_KEYS.filter(key => known.has(key)),
      restart_keys: Object.fromEntries(Object.entries(RESTART_REASONS).filter(([key]) => known.has(key))),
      disabled_tools: { ...TOOL_REASONS },
      streams: streams.map(item => ({ ...item })),
      settings: { ...settings },
      rules_info: info(),
    };
  }

  // Settings -> controls. Rejected keys are listed with the reason; nothing is half applied.
  function settingsControls(wanted, rejected) {
    const controls = [];
    const next = { ...settings };
    const known = new Set(COMMON_SETTINGS.concat(scenario.settings).map(field => field.key));
    for (const [key, value] of Object.entries(wanted)) {
      if (!known.has(key)) { rejected.push({ key, reason: "這個情境沒有這項設定" }); continue; }
      if (!LIVE_KEYS.includes(key)) { rejected.push({ key, reason: `需要重新開始：${RESTART_REASONS[key] ?? "這項設定在開始時決定"}` }); continue; }
      const field = COMMON_SETTINGS.concat(scenario.settings).find(item => item.key === key);
      if (field.type === "select" ? !field.options.some(([option]) => option === value) : !(typeof value === "number" && Number.isFinite(value) && value >= field.min && value <= field.max)) {
        rejected.push({ key, reason: "值不在允許範圍內" });
        continue;
      }
      next[key] = value;
    }
    const full = settingsFor(scenario, next);
    const changed = key => !same(full[key], settings[key]);
    if (DEMAND_KEYS.some(changed)) {
      const rates = Object.fromEntries(created(full).demand.map(entry => [entry.prefix, entry.rate_vph * full.demandScale]));
      controls.push({ kind: "demand", rates });
    }
    if (MIX_KEYS.some(changed)) {
      const mix = classWeights(full);
      const row = controls.find(item => item.kind === "demand");
      if (row) row.weights = mix; else controls.push({ kind: "demand", weights: mix });
    }
    if (WEATHER_KEYS.some(changed)) {
      if (full.physics === "basic") {
        rejected.push({ key: "weather", reason: "簡化物理沒有天氣；要天氣請用完整物理重新開始" });
        for (const key of WEATHER_KEYS) full[key] = settings[key];
      } else {
        const { timeline, ...base } = weatherOptions({ ...full, weatherChange: "steady" });
        void timeline;
        controls.push({ kind: "weather", ambient: ambientOf(base, full.weather) });
      }
    }
    if (SIGNAL_KEYS.some(changed)) {
      const programs = {};
      for (const [id, program] of Object.entries(created(full).signals ?? {})) {
        if (groupIds.has(id)) programs[id] = { cycle: program.cycle.map(([state, seconds]) => [state, seconds]), offset_s: program.offset ?? 0 };
      }
      if (Object.keys(programs).length) controls.push({ kind: "signals", programs });
    }
    return { controls, next: full };
  }

  const SUPPORTED_JUNCTION = ["timing"];
  // Rules patch -> controls. Only the parts the core can honour at a tick boundary are applied; the rest comes back as `rejected`.
  function rulesControls(patch, rejected) {
    const kept = { junctions: {}, lanes: {} };
    for (const [section, body] of Object.entries(patch ?? {})) {
      if (section === "lanes") {
        for (const [id, change] of Object.entries(body ?? {})) {
          if (change === null) { kept.lanes[id] = null; continue; }
          if (!baseLanes.has(id) || !isPlain(change)) { rejected.push({ key: `lanes.${id}`, reason: "找不到這條車道" }); continue; }
          const part = {};
          for (const [key, value] of Object.entries(change)) {
            if (key === "speed_mps" || key === "types") part[key] = value;
            else rejected.push({ key: `lanes.${id}.${key}`, reason: "核心不接受這項車道規則" });
          }
          if (Object.keys(part).length) kept.lanes[id] = part;
        }
      } else if (section === "junctions") {
        for (const [id, change] of Object.entries(body ?? {})) {
          if (change === null) { kept.junctions[id] = null; continue; }
          if (!isPlain(change)) continue;
          const part = {};
          for (const [key, value] of Object.entries(change)) {
            if (SUPPORTED_JUNCTION.includes(key)) part[key] = value;
            else rejected.push({ key: `junctions.${id}.${key}`, reason: TOOL_REASONS[key === "signals" ? "signals" : key === "signs" ? "signs" : "restrict"] });
          }
          if (Object.keys(part).length) kept.junctions[id] = part;
        }
      } else if (section === "movements") {
        if (Object.keys(body ?? {}).length) rejected.push({ key: "movements", reason: TOOL_REASONS.connect });
      } else if (section === "directors") {
        if (Object.keys(body ?? {}).length) rejected.push({ key: "directors", reason: TOOL_REASONS.direct });
      } else {
        rejected.push({ key: section, reason: "核心不接受這一類規則" });
      }
    }
    const before = structuredClone(rules.rules);
    rules.apply(kept);
    const after = rules.rules;
    const controls = [];
    const limits = {};
    const types = {};
    for (const id of new Set([...Object.keys(before.lanes), ...Object.keys(after.lanes)])) {
      const now = after.lanes[id] ?? {};
      const was = before.lanes[id] ?? {};
      if (!same(now.speed_mps, was.speed_mps)) limits[id] = Number.isFinite(now.speed_mps) ? now.speed_mps : baseLanes.get(id).speed_mps;
      if (!same(now.types, was.types)) types[id] = now.types ? [...now.types] : baseLanes.get(id).types;
    }
    for (const id of Object.keys(limits)) if (!(limits[id] > 0)) delete limits[id];
    if (Object.keys(limits).length) controls.push({ kind: "speed_limits", limits });
    if (Object.keys(types).length) controls.push({ kind: "lane_types", types });
    const programs = {};
    for (const junction of rules.junctions) {
      const now = after.junctions[junction.id]?.timing ?? null;
      const was = before.junctions[junction.id]?.timing ?? null;
      if (same(now, was)) continue;
      const set = now?.steps?.length
        ? programsFromTiming(now, junction.vehicleGroups, junction.walkGroups, 0)
        : Object.fromEntries([...junction.vehicleGroups, ...junction.walkGroups].map(group => [group, world.baseSignals[group]]).filter(([, program]) => program));
      for (const [group, program] of Object.entries(set)) {
        if (groupIds.has(group)) programs[group] = { cycle: program.cycle.map(([state, seconds]) => [state, seconds]), offset_s: program.offset ?? 0 };
      }
    }
    if (Object.keys(programs).length) controls.push({ kind: "signals", programs });
    return controls;
  }

  const LABELS = { demand: "車流", weather: "天氣", signals: "號誌時相", speed_limits: "速限", lane_types: "車種限制", clear_traffic: "清除車流", lane_closures: "車道封閉" };

  // One request from the page: { settings?, rules?, replaceRules?, clearTraffic? } -> { controls, label, rejected, ... } for the core.
  function change(request = {}) {
    if (!isPlain(request)) throw new TypeError("request must be an object");
    const rejected = [];
    const controls = [];
    if (isPlain(request.settings) && Object.keys(request.settings).length) {
      const result = settingsControls(request.settings, rejected);
      controls.push(...result.controls);
      settings = result.next;
    }
    let patch = request.rules;
    if (isPlain(request.replaceRules)) {
      // Back to the package's own rules, then the new ones: every rule set now and absent from the new set is reset by a null.
      patch = { lanes: {}, junctions: {} };
      for (const id of Object.keys(rules.rules.lanes)) patch.lanes[id] = null;
      for (const id of Object.keys(rules.rules.junctions)) patch.junctions[id] = null;
      for (const [section, body] of Object.entries(request.replaceRules)) {
        if (section === "lanes" || section === "junctions") Object.assign(patch[section], body);
        else patch[section] = body;
      }
    }
    if (isPlain(patch)) controls.push(...rulesControls(patch, rejected));
    if (request.clearTraffic === true) controls.push({ kind: "clear_traffic" });
    const kinds = [...new Set(controls.map(item => item.kind))];
    return { controls, label: kinds.map(kind => LABELS[kind]).join("、"), kinds, rejected, settings: { ...settings }, rules_info: info() };
  }

  return { describe, change };
}
