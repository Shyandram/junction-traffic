// Experiment targets (core catalog entries and sandbox scenarios, one parameter schema for both) and expansion of an
// experiment design into design points and runs. The runner executes the runs; the HTTP layer validates through here.
import { CORE_CATALOG } from "../catalog.mjs";
import { buildArgs, effectiveParameters } from "../core-args.mjs";
import { SCENARIOS, COMMON_SETTINGS, settingsFor } from "../sandbox/scenarios.js";
import { compileRun, userScenarioTarget } from "./user-scenario.mjs";

export const MAX_RUNS = 2000;
// Option types that carry a path, a coordinate or free text: they can be set once but not swept.
export const UNSWEEPABLE = ["text", "manifest", "json-file", "osm-file", "coordinate", "site-data"];
// The lab runs on one core, one run after another (user decision 2026-12-07): the default and the limit are 1. Only
// JUNCTION_LAB_MAX_CONCURRENCY raises the limit, for other machines; the UI offers no such field unless it is raised.
export const DEFAULTS = {
  concurrency: 1,
  timeoutS: 600, durationS: 300, keepReplays: false, reproCheck: false,
};

const HARD_MAX_CONCURRENCY = 16;
const MAX_COOLDOWN_S = 3600;
// thermal-run (the local temperature monitor) ends with 4 when it killed the command; JUNCTION_LAB_WRAPPER_ABORT_CODE sets
// another code for a different wrapper. The same code from a command run without a wrapper is an ordinary failure.
const DEFAULT_WRAPPER_ABORT_CODE = 4;
const MAX_VALUES_PER_KEY = 200;
const MAX_SEEDS = 200;
const DURATION_RANGE = [10, 3600];
const NOTE_NO_SEED = "沒有種子選項，無法估計隨機變異；可勾選重現檢查確認結果可重現。";
const METRIC_SOURCES = { report: ["stdout-json"], stream: ["replay"], package: ["replay", "stdout-json", "export-json"] };

// Lab limits from the environment (read per call so tests and servers can pass their own env):
//  JUNCTION_LAB_MAX_CONCURRENCY  integer 1..16, default 1
//  JUNCTION_LAB_WRAPPER          command put in front of every child process; whitespace-separated, or a JSON array
//                                of strings when an argument contains spaces
//  JUNCTION_LAB_WRAPPER_ABORT_CODE exit code (1..255, default 4) by which the wrapper says it stopped the command
//  JUNCTION_LAB_COOLDOWN_S       seconds to wait between runs, 0..3600, default 0
export function maxConcurrency(env = process.env) {
  const max = Number(env.JUNCTION_LAB_MAX_CONCURRENCY);
  return Number.isInteger(max) && max >= 1 ? Math.min(max, HARD_MAX_CONCURRENCY) : 1;
}

export function labLimits(env = process.env) {
  const cooldown = env.JUNCTION_LAB_COOLDOWN_S?.trim() ? Number(env.JUNCTION_LAB_COOLDOWN_S) : 0;
  const cooldownS = Number.isFinite(cooldown) && cooldown >= 0 && cooldown <= MAX_COOLDOWN_S ? cooldown : 0;
  const wrapper = parseWrapper(env.JUNCTION_LAB_WRAPPER);
  const abort = Number(env.JUNCTION_LAB_WRAPPER_ABORT_CODE);
  const wrapperAbortCode = env.JUNCTION_LAB_WRAPPER_ABORT_CODE?.trim() && Number.isInteger(abort) && abort >= 1 && abort <= 255
    ? abort : DEFAULT_WRAPPER_ABORT_CODE;
  return { maxConcurrency: maxConcurrency(env), wrapper, wrapperAbortCode, cooldownS };
}

// What the browser may know: the limit and whether a wrapper is in use, not the wrapper's command line.
export function publicLimits(env = process.env) {
  let limits;
  try {
    limits = labLimits(env);
  } catch {
    return { maxConcurrency: maxConcurrency(env), wrapped: false, cooldownS: 0, error: "JUNCTION_LAB_WRAPPER 格式錯誤" };
  }
  return { maxConcurrency: limits.maxConcurrency, wrapped: Boolean(limits.wrapper), cooldownS: limits.cooldownS };
}

function parseWrapper(text) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    let list;
    try {
      list = JSON.parse(trimmed);
    } catch {
      throw new Error("JUNCTION_LAB_WRAPPER 以 [ 開頭時需為 JSON 字串陣列。");
    }
    if (!Array.isArray(list) || !list.length || list.some(item => typeof item !== "string" || !item)) {
      throw new Error("JUNCTION_LAB_WRAPPER 需為非空的 JSON 字串陣列。");
    }
    return list;
  }
  return trimmed.split(/\s+/);
}

const fail = message => Object.assign(new Error(message), { status: 400 });
const isPlain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const blank = value => value === undefined || value === null || value === "";
const compact = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

// --- targets -----------------------------------------------------------------------------------------

function coreParam(option) {
  const fixedOnly = UNSWEEPABLE.includes(option.type);
  return compact({
    key: option.key, label: option.label, type: fixedOnly ? "fixed" : option.type,
    min: option.min, max: option.max, values: option.values, labels: option.labels,
    default: option.default ?? null, sweepable: !fixedOnly,
  });
}

// One core catalog entry as a target, or null when it cannot be an experiment (live sessions, the test report, entries
// that need a path or text value with no default).
export function coreTarget(entry) {
  if (!entry || !(entry.kind in METRIC_SOURCES) || !entry.script) return null;
  if (entry.options.some(option => option.required && UNSWEEPABLE.includes(option.type) && blank(option.default))) return null;
  const parameters = entry.options.map(coreParam);
  const seedKey = entry.options.some(option => option.key === "seed" && option.type === "integer") ? "seed" : null;
  const note = seedKey ? null : NOTE_NO_SEED;
  const metricSources = entry.resultSchema ? ["result-json", ...METRIC_SOURCES[entry.kind]] : [...METRIC_SOURCES[entry.kind]];
  return { kind: "core", id: entry.id, label: entry.label, group: entry.group, parameters, seedKey, metricSources, note };
}

function sandboxParam(field, defaults) {
  const base = { key: field.key, label: field.label, default: defaults[field.key], sweepable: true };
  if (field.type === "select") {
    return { ...base, type: "enum", values: field.options.map(([value]) => value), labels: Object.fromEntries(field.options) };
  }
  if (field.type === "checkbox") return { ...base, type: "flag" };
  return compact({ ...base, type: "number", min: field.min, max: field.max, step: field.step });
}

function sandboxTarget(scenario) {
  const defaults = settingsFor(scenario);
  const parameters = [...COMMON_SETTINGS, ...scenario.settings].map(field => sandboxParam(field, defaults));
  // The runner passes the duration to the sandbox command line instead of the settings; it is set by the design's
  // durationS field, not swept.
  parameters.push({ key: "durationS", label: "模擬時長（秒）", type: "number", min: DURATION_RANGE[0], max: DURATION_RANGE[1], step: 1,
    default: DEFAULTS.durationS, sweepable: false });
  return { kind: "sandbox", id: scenario.id, label: scenario.label, group: "沙盒", parameters, seedKey: "seed",
    metricSources: ["sandbox"], note: null };
}

let targetList = null;
export function listTargets() {
  targetList ??= [...CORE_CATALOG.map(coreTarget).filter(Boolean), ...SCENARIOS.map(sandboxTarget)];
  return targetList;
}

// Preset experiment groups: the existing mechanics, weather and sensing cases as ready-made target lists, run with each target's
// own default parameters. Members come from the catalog groups named here plus the listed ids; a listed id that is not an
// experiment target is a mistake in this table and throws.
const PRESETS = [
  { id: "mechanics", label: "力學", description: "碰撞與損壞、剛體撞擊、輪胎動力學與拖吊牽引的現成案例；量測值來自核心結果檔。",
    groups: ["碰撞與損壞", "碰撞物理基準"], ids: ["package-tyre-driven-shoulder-return", "package-tow-dynamics"] },
  { id: "weather", label: "天氣", description: "霧、雨與隧道遮蔽下的感測與行人視線案例。",
    groups: [], ids: ["stream-fog", "report-weather", "package-radar-rain", "package-radar-clutter", "package-sensor-continuity",
      "package-mounted-fog", "package-mounted-shelter", "package-vehicle-fire"] },
  { id: "sensing", label: "感測", description: "車載與路側感測器（光達、雷達）的案例。", groups: ["感測與天氣"], ids: [] },
];

export function listPresets() {
  const targets = listTargets().filter(target => target.kind === "core");
  return PRESETS.map(({ id, label, description, groups, ids }) => {
    for (const member of ids) {
      if (!targets.some(target => target.id === member)) throw new Error(`預設組 ${id} 的 ${member} 不是實驗目標。`);
    }
    const members = targets.filter(target => groups.includes(target.group) || ids.includes(target.id));
    return { id, label, description, targets: members.map(target => ({ kind: target.kind, id: target.id, label: target.label })) };
  });
}

export function findTarget(kind, id) {
  return listTargets().find(target => target.kind === kind && target.id === id) ?? null;
}

// The target of a design or of a stored experiment: a catalog or sandbox target by id, or, for a custom scenario, the target built
// from the scenario the design carries (`design.scenario`). null when the id is unknown or a custom design has no scenario.
export function targetOfDesign(design) {
  const { kind, id } = design?.target ?? {};
  if (kind === "user-scenario") return isPlain(design.scenario) ? userScenarioTarget(design.scenario) : null;
  return findTarget(kind, id);
}

// --- validation --------------------------------------------------------------------------------------

function number(label, value, [min, max], integer = false) {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n) || (integer && !Number.isSafeInteger(n)) || n < min || n > max) {
    const range = Number.isFinite(min) && Number.isFinite(max) ? `${min}～${max} 的` : "";
    throw fail(`「${label}」需為 ${range}${integer ? "整數" : "數值"}（收到 ${JSON.stringify(value)}）。`);
  }
  return n;
}

// Check one value against its parameter and return it in the form the run records.
function checkValue(param, value, seedKey) {
  const range = [param.min ?? -Infinity, param.max ?? Infinity];
  switch (param.type) {
    case "integer": return number(param.label, value, range, true);
    case "number": return number(param.label, value, range, param.key === seedKey);
    case "enum": {
      if (!param.values.includes(String(value))) throw fail(`「${param.label}」的值 ${JSON.stringify(value)} 不在可選範圍（${param.values.join("、")}）。`);
      return String(value);
    }
    case "flag":
      if (typeof value !== "boolean") throw fail(`「${param.label}」需為 true 或 false。`);
      return value;
    default:
      if (typeof value !== "string" || value === "") throw fail(`「${param.label}」需為文字。`);
      return value;
  }
}

function checkSettings(design, target, maxConcurrencyLimit) {
  const pick = (key, check) => (blank(design[key]) ? DEFAULTS[key] : check(design[key]));
  const bool = key => pick(key, value => {
    if (typeof value !== "boolean") throw fail(`「${key}」需為 true 或 false。`);
    return value;
  });
  const settings = {
    concurrency: pick("concurrency", value => {
      const n = number("同時執行數", value, [1, HARD_MAX_CONCURRENCY], true);
      if (n > maxConcurrencyLimit) {
        throw fail(`同時執行數上限為 ${maxConcurrencyLimit}（本機單核心依序執行；其他機器可設環境變數 JUNCTION_LAB_MAX_CONCURRENCY）。`);
      }
      return n;
    }),
    timeoutS: pick("timeoutS", value => number("單次逾時（秒）", value, [10, 7200])),
    keepReplays: bool("keepReplays"),
    reproCheck: bool("reproCheck"),
  };
  if (target.kind === "sandbox") settings.durationS = pick("durationS", value => number("模擬時長（秒）", value, DURATION_RANGE));
  // A custom scenario runs as long as its file says unless the design gives another length.
  if (target.kind === "user-scenario") {
    settings.durationS = blank(design.durationS) ? target.defaultDurationS : number("模擬時長（秒）", design.durationS, target.durationRange);
  }
  return settings;
}

function checkSeeds(seeds, target) {
  if (blank(seeds)) return null;
  if (!target.seedKey) throw fail("此目標沒有種子選項，不能指定種子。");
  const param = target.parameters.find(item => item.key === target.seedKey);
  const range = [param.min ?? 0, param.max ?? 4294967295];
  if (!isPlain(seeds)) throw fail("「種子」需為 { start, count } 或 { list }。");
  let list;
  if (Array.isArray(seeds.list)) {
    if (seeds.list.length < 1 || seeds.list.length > MAX_SEEDS) throw fail(`「種子」清單需有 1～${MAX_SEEDS} 個。`);
    list = seeds.list.map(value => number("種子", value, range, true));
    if (new Set(list).size !== list.length) throw fail("「種子」清單不可重複。");
  } else {
    const count = number("種子數", seeds.count, [1, MAX_SEEDS], true);
    const start = number("起始種子", seeds.start, range, true);
    if (start + count - 1 > range[1]) throw fail(`「種子」超出上限 ${range[1]}。`);
    list = Array.from({ length: count }, (_, i) => start + i);
  }
  return list;
}

// --- expansion ---------------------------------------------------------------------------------------

export async function expandDesign(design, target, { env = process.env } = {}) {
  if (!isPlain(design)) throw fail("實驗設計需為物件。");
  if (!target) throw fail("找不到實驗目標。");
  if (design.target?.kind !== target.kind || design.target?.id !== target.id) throw fail("設計中的目標與所選目標不一致。");
  const settings = checkSettings(design, target, maxConcurrency(env));
  const params = new Map(target.parameters.map(param => [param.key, param]));
  const known = key => {
    const param = params.get(key);
    if (!param) throw fail(`「${key}」不是此目標的參數。`);
    if (key === "durationS") throw fail(`「${param.label}」請用 durationS 欄位設定，不能放進固定值或掃描。`);
    return param;
  };

  const fixedInput = design.fixed ?? {};
  if (!isPlain(fixedInput)) throw fail("「固定值」需為物件。");
  const fixed = {};
  for (const [key, value] of Object.entries(fixedInput)) {
    if (blank(value)) continue;
    fixed[key] = checkValue(known(key), value, target.seedKey);
  }

  const varyInput = design.vary ?? [];
  if (!Array.isArray(varyInput)) throw fail("「掃描」需為陣列。");
  const vary = [];
  for (const item of varyInput) {
    if (!isPlain(item) || typeof item.key !== "string") throw fail("「掃描」每一項需有 key 與 values。");
    const param = known(item.key);
    if (!param.sweepable) throw fail(`「${param.label}」只能設固定值，不能掃描。`);
    if (vary.some(entry => entry.key === item.key)) throw fail(`「${param.label}」重複出現在掃描中。`);
    if (item.key in fixed) throw fail(`「${param.label}」不能同時設為固定值與掃描。`);
    if (!Array.isArray(item.values) || item.values.length < 1 || item.values.length > MAX_VALUES_PER_KEY) {
      throw fail(`「${param.label}」的掃描值需有 1～${MAX_VALUES_PER_KEY} 個。`);
    }
    const values = item.values.map(value => checkValue(param, value, target.seedKey));
    if (new Set(values).size !== values.length) throw fail(`「${param.label}」的掃描值不可重複。`);
    vary.push({ key: item.key, values });
  }

  const seeds = checkSeeds(design.seeds, target);
  if (seeds && (target.seedKey in fixed || vary.some(entry => entry.key === target.seedKey))) {
    throw fail(`「${params.get(target.seedKey).label}」已由種子設定指定，不能同時固定或掃描。`);
  }

  // The control design point for paired differences: optional, an index into the grid.
  if (!blank(design.baseline)) number("基準設計點", design.baseline, [0, vary.reduce((product, entry) => product * entry.values.length, 1) - 1], true);

  // Count before expanding so an oversized grid never gets built.
  const pointCount = vary.reduce((product, entry) => product * entry.values.length, 1);
  const total = pointCount * ((seeds?.length ?? 1) + (settings.reproCheck ? 1 : 0));
  if (total > MAX_RUNS) throw fail(`共 ${total} 次執行，超過上限 ${MAX_RUNS}。`);

  // Grid in row-major order: the first varied key changes slowest.
  let combos = [{}];
  for (const { key, values } of vary) combos = combos.flatMap(combo => values.map(value => ({ ...combo, [key]: value })));
  const points = combos.map((values, design_point) => ({ design_point, values }));

  const entry = target.kind === "core" ? CORE_CATALOG.find(item => item.id === target.id) : null;
  const scenario = target.kind === "sandbox" ? SCENARIOS.find(item => item.id === target.id) : null;
  const custom = target.kind === "user-scenario" ? Object.fromEntries(target.parameters.map(param => [param.key, param.default])) : null;
  const seedList = seeds ?? [null];
  const runs = [];
  for (const point of points) {
    const options = { ...fixed, ...point.values };
    // The catalog's own checks apply to every design point (the first seed stands in for the range-checked rest).
    if (entry) await buildArgs(entry, seeds ? { ...options, [target.seedKey]: seeds[0] } : options);
    // Every design point must compile (the first seed stands in); a point the compiler blocks is the design's mistake, not a failed run.
    if (custom) {
      const compiled = compileRun(target, { ...custom, ...options, ...(seeds && { [target.seedKey]: seeds[0] }), durationS: settings.durationS });
      if (!compiled.ok) {
        const issue = compiled.report.issues.find(row => row.level === "block");
        throw fail(`設計點 ${point.design_point}（${JSON.stringify(point.values)}）編譯不過：${issue?.message ?? "未知原因"}`);
      }
    }
    const planned = seedList.map((seed, replicate) => ({ replicate, rerun: 0, seed }));
    if (settings.reproCheck) planned.push({ replicate: 0, rerun: 1, seed: seedList[0] });
    for (const { replicate, rerun, seed } of planned) {
      const given = seed === null ? options : { ...options, [target.seedKey]: seed };
      const parameters = entry
        ? effectiveParameters(entry, given)
        : custom ? { ...custom, ...given, durationS: settings.durationS }
          : { ...settingsFor(scenario), ...given, durationS: settings.durationS };
      runs.push({ run_id: `r${String(runs.length).padStart(4, "0")}`, design_point: point.design_point, replicate, rerun,
        seed: target.seedKey ? parameters[target.seedKey] ?? null : null, parameters });
    }
  }
  return { points, runs, settings };
}
