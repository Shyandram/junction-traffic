// Pure helpers for the experiment design form: value lists, ranges, run counts and the design body the server expects.
// No DOM here, so the rules are testable without a browser. The server validates everything again.

const SEPARATORS = /[,，、;；\s]+/;
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const MAX_VALUES = 200;
const MAX_SEEDS = 200;
const SEED_MAX = 4294967295;
const DURATION_RANGE = [10, 3600];
const TRUE_WORDS = ["true", "1", "是", "有"];
const FALSE_WORDS = ["false", "0", "否", "無"];

const nameOf = param => param.label ?? param.key ?? "參數";

// Values come out of range sweeps as 0.1 + 0.2 * k, which drifts by an ulp; the server rejects 0.30000000000000004 > 0.3.
// Whole numbers are left alone so large seeds keep every digit.
function round(value) {
  return Number.isInteger(value) ? value : Math.round(value * 1e9) / 1e9;
}

// Sandbox sliders with step 1 and a whole-number minimum accept fractions on the server and then truncate them.
export function isWholeNumber(param) {
  return param.type === "integer" || (param.type === "number" && param.step === 1 && Number.isInteger(param.min ?? 0));
}

function rangeText(param) {
  const { min, max } = param;
  if (Number.isFinite(min) && Number.isFinite(max)) return `${min}～${max}`;
  return Number.isFinite(min) ? `不小於 ${min}` : `不大於 ${max}`;
}

function parseNumber(token, param) {
  const name = nameOf(param);
  if (!NUMBER.test(token)) throw new Error(`「${name}」的「${token}」不是數字。`);
  const value = round(Number(token));
  if (isWholeNumber(param) && !Number.isInteger(value)) throw new Error(`「${name}」的 ${token} 需為整數。`);
  if ((Number.isFinite(param.min) && value < param.min) || (Number.isFinite(param.max) && value > param.max)) {
    throw new Error(`「${name}」的 ${token} 超出範圍（${rangeText(param)}）。`);
  }
  return value;
}

function parseToken(token, param) {
  switch (param.type) {
    case "number":
    case "integer":
      return parseNumber(token, param);
    case "enum":
      if (!param.values.includes(token)) throw new Error(`「${nameOf(param)}」的「${token}」不在可選範圍（${param.values.join("、")}）。`);
      return token;
    case "flag":
      if (TRUE_WORDS.includes(token.toLowerCase())) return true;
      if (FALSE_WORDS.includes(token.toLowerCase())) return false;
      throw new Error(`「${nameOf(param)}」的「${token}」需為 true 或 false。`);
    default:
      throw new Error(`「${nameOf(param)}」只能設固定值，不能掃描。`);
  }
}

// Split a typed list on commas, ideographic commas or whitespace and validate each value against the parameter.
export function parseValueList(text, param) {
  const tokens = String(text ?? "").split(SEPARATORS).filter(Boolean);
  const name = nameOf(param);
  if (!tokens.length) throw new Error(`「${name}」請至少輸入一個值。`);
  if (tokens.length > MAX_VALUES) throw new Error(`「${name}」最多 ${MAX_VALUES} 個值。`);
  const values = tokens.map(token => parseToken(token, param));
  if (new Set(values).size !== values.length) throw new Error(`「${name}」的值不可重複。`);
  return values;
}

// `steps` points from start to end, both included.
export function rangeValues(start, end, steps) {
  if (![start, end, steps].every(Number.isFinite)) throw new Error("範圍的起點、終點與點數都需為數字。");
  if (!Number.isInteger(steps)) throw new Error("範圍的點數需為整數。");
  if (steps < 2) throw new Error("範圍的點數至少為 2。");
  if (steps > MAX_VALUES) throw new Error(`範圍的點數最多 ${MAX_VALUES}。`);
  const values = Array.from({ length: steps }, (_, i) => (i === steps - 1 ? end : round(start + ((end - start) * i) / (steps - 1))));
  return values.map(round);
}

// Every design point runs once per seed, plus one extra rerun of the first seed when the reproducibility check is on.
export function countRuns({ points, replicates, reproCheck }) {
  return points * (replicates + (reproCheck ? 1 : 0));
}

// An estimate above this asks for a second confirmation before the experiment starts.
export const LONG_RUN_SECONDS = 1800;
export const needsLongConfirm = seconds => Number.isFinite(seconds) && seconds > LONG_RUN_SECONDS;

// Runs go in waves of `concurrency`; a partial last wave still takes a full run.
export function estimateSeconds(total, avgWallS, concurrency) {
  if (!Number.isFinite(avgWallS) || avgWallS < 0 || !(total > 0)) return null;
  return Math.ceil(total / Math.max(1, concurrency || 1)) * avgWallS;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return "—";
  if (seconds < 1) return "不到 1 秒";
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole} 秒`;
  if (whole < 3600) {
    const rest = whole % 60;
    return `${Math.floor(whole / 60)} 分${rest ? ` ${rest} 秒` : ""}`;
  }
  const minutes = Math.round((whole % 3600) / 60);
  return `${Math.floor(whole / 3600)} 小時${minutes ? ` ${minutes} 分` : ""}`;
}

// The average wall time per finished run of the newest finished experiment for this target, or null.
export function latestAvgWall(experiments, target) {
  const usable = experiments.filter(item => item.status === "done" && Number.isFinite(item.avgWallS) &&
    item.target?.kind === target.kind && item.target?.id === target.id);
  usable.sort((a, b) => (a.created < b.created ? 1 : a.created > b.created ? -1 : 0));
  return usable[0]?.avgWallS ?? null;
}

// --- the design form ---------------------------------------------------------------------------------

// Parameters that get their own row. The seed comes from the seed fields; the sandbox duration is a top-level field.
const hasDurationField = target => target.kind === "sandbox" || target.kind === "user-scenario";

export function rowParameters(target) {
  return target.parameters.filter(param => param.key !== target.seedKey && !(hasDurationField(target) && param.key === "durationS"));
}

// Snapshot and record paths, kept under 進階. The server sends every path option as "fixed", so they are told by name.
const FILE_KEYS = new Set(["osm", "sourceRecord", "crossSections", "verticalProfiles", "walkSource", "manifest"]);
export const isFileParam = param => FILE_KEYS.has(param.key);

// Form state is plain data: params[key] = { sweep, fixed, list, checked }; fixed is null/"" for "use the default" except for
// enums, where null is the default and "" is a real value.
export function defaultForm(target, defaults) {
  const seed = target.parameters.find(param => param.key === target.seedKey);
  return {
    params: {}, seedStart: String(seed?.default ?? 1), seedCount: "3", reproCheck: Boolean(defaults.reproCheck),
    concurrency: String(defaults.concurrency ?? 1), timeoutS: String(defaults.timeoutS ?? 600),
    keepReplays: Boolean(defaults.keepReplays), durationS: String(target.defaultDurationS ?? defaults.durationS ?? 300),
  };
}

// The form state that builds `design` (the reverse of buildDesign): swept parameters as value lists, fixed ones as text.
export function formFromDesign(target, design, defaults = {}) {
  const form = defaultForm(target, defaults);
  for (const item of design.vary ?? []) form.params[item.key] = { sweep: true, fixed: null, list: item.values.map(String).join(", "), checked: item.values.map(String) };
  for (const [key, value] of Object.entries(design.fixed ?? {})) form.params[key] = { sweep: false, fixed: String(value), list: "", checked: [] };
  if (design.seeds?.start !== undefined) form.seedStart = String(design.seeds.start);
  if (design.seeds?.count !== undefined) form.seedCount = String(design.seeds.count);
  if (design.durationS !== undefined) form.durationS = String(design.durationS);
  for (const key of ["reproCheck", "keepReplays"]) if (design[key] !== undefined) form[key] = Boolean(design[key]);
  return form;
}

function numberField(text, label, [min, max], whole) {
  const token = String(text ?? "").trim();
  if (!NUMBER.test(token)) throw new Error(`「${label}」需為數字。`);
  const value = Number(token);
  if (whole && !Number.isInteger(value)) throw new Error(`「${label}」需為整數。`);
  if (value < min || value > max) throw new Error(`「${label}」需為 ${min}～${max}。`);
  return value;
}

function fixedValue(param, state) {
  const raw = state.fixed;
  if (param.type === "enum") {
    if (raw === null || raw === undefined) return undefined;
    if (!param.values.includes(raw)) throw new Error(`「${nameOf(param)}」的「${raw}」不在可選範圍。`);
    return raw;
  }
  const text = String(raw ?? "").trim();
  if (!text) return undefined;
  if (param.type === "flag") return parseToken(text, param);
  if (param.type === "number" || param.type === "integer") {
    const values = parseValueList(text, param);
    if (values.length !== 1) throw new Error(`「${nameOf(param)}」的固定值只能填一個，多個值請改用掃描。`);
    return values[0];
  }
  return text;
}

function sweepValues(param, state) {
  if (param.type === "flag") return [false, true];
  if (param.type === "enum") {
    const picked = new Set(state.checked ?? []);
    const values = param.values.filter(value => picked.has(value));
    if (!values.length) throw new Error(`「${nameOf(param)}」請至少勾選一個值。`);
    return values;
  }
  return parseValueList(state.list, param);
}

// Turn the form into the design body for POST /experiments. `errors` maps a field key to its message; `design` and `runs` are
// null while any field is invalid. `tooMany` marks a valid design that exceeds the run limit.
export function buildDesign(target, form, { maxRuns = 2000, maxConcurrency = 1 } = {}) {
  const errors = {};
  const attempt = (key, work) => {
    try {
      return work();
    } catch (error) {
      errors[key] = error.message;
      return undefined;
    }
  };
  const fixed = {};
  const vary = [];
  for (const param of rowParameters(target)) {
    const state = form.params[param.key] ?? {};
    const sweeping = state.sweep && (param.sweepable || param.type === "flag");
    if (sweeping) {
      const values = attempt(param.key, () => sweepValues(param, state));
      if (values) vary.push({ key: param.key, values });
      continue;
    }
    const value = attempt(param.key, () => fixedValue(param, state));
    if (value === undefined) continue;
    // The server drops empty fixed values as "unset", so a deliberate empty enum choice goes in as a one-value sweep.
    if (value === "") vary.push({ key: param.key, values: [""] });
    else fixed[param.key] = value;
  }

  let seeds;
  let replicates = 1;
  if (target.seedKey) {
    const param = target.parameters.find(item => item.key === target.seedKey);
    const range = [param.min ?? 0, param.max ?? SEED_MAX];
    const count = attempt("seedCount", () => numberField(form.seedCount, "種子次數", [1, MAX_SEEDS], true));
    const start = attempt("seedStart", () => numberField(form.seedStart, "起始種子", range, true));
    if (count !== undefined && start !== undefined) {
      if (start + count - 1 > range[1]) errors.seedStart = `「起始種子」加上次數超出上限 ${range[1]}。`;
      else {
        seeds = { start, count };
        replicates = count;
      }
    }
  }

  const concurrency = attempt("concurrency", () => numberField(form.concurrency, "同時執行數", [1, maxConcurrency], true));
  const timeoutS = attempt("timeoutS", () => numberField(form.timeoutS, "單次逾時（秒）", [10, 7200], false));
  const durationS = hasDurationField(target)
    ? attempt("durationS", () => numberField(form.durationS, "模擬時長（秒）", target.durationRange ?? DURATION_RANGE, false)) : undefined;

  if (Object.keys(errors).length) return { ok: false, tooMany: false, errors, design: null, points: null, replicates, runs: null };
  const points = vary.reduce((product, entry) => product * entry.values.length, 1);
  const runs = countRuns({ points, replicates, reproCheck: form.reproCheck });
  const design = { target: { kind: target.kind, id: target.id }, fixed, vary, reproCheck: Boolean(form.reproCheck), concurrency, timeoutS,
    keepReplays: Boolean(form.keepReplays) };
  if (seeds) design.seeds = seeds;
  if (durationS !== undefined) design.durationS = durationS;
  const tooMany = runs > maxRuns;
  return { ok: !tooMany, tooMany, errors, design, points, replicates, runs };
}
