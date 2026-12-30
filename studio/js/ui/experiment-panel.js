// The 「實驗」 tab: a design form (target, parameters, seeds, run options) and the list of experiments on the server.
// Design rules live in experiment-design.js; this file only builds the DOM and talks to /studio-api/experiments.
import { el } from "./forms.js";
import { localTarget, storedDesign, typedForm } from "./local-fields.js";
import { countryAt } from "../render/signal-styles.js";
import { placeAt, siteMissing } from "./site-snapshot.js";
import { PLACES } from "../places.js";
import { buildDesign, defaultForm, estimateSeconds, formatDuration, formFromDesign, isFileParam, latestAvgWall, needsLongConfirm, rangeValues, rowParameters }
  from "./experiment-design.js";

const POLL_MS = 2000;
const SITE_PLACES = PLACES.filter(place => place.snapshots?.length && place.halfSizeM);
const DEFAULT_OPTION = "__default__";
const STATUS_LABEL = { running: "執行中", done: "完成", cancelled: "已取消", interrupted: "中斷" };
const COUNT_LABEL = { done: "完成", failed: "失敗", timeout: "逾時", cancelled: "已取消", interrupted: "中斷" };
const GROUPS = ["自訂場景", "沙盒", "核心串流", "核心套件", "核心報告", "核心其他"];
const CONFIRM_MS = 3000;

async function api(path, body) {
  const response = await fetch(`/studio-api${path}`, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `服務回應 ${response.status}`);
  return data;
}

// The target list carries the core catalog group (走廊重播 ...), not the kind, so the kind comes from the entry id prefix.
function groupOf(target) {
  if (target.kind === "user-scenario") return "自訂場景";
  if (target.kind === "sandbox") return "沙盒";
  if (target.id.startsWith("stream-")) return "核心串流";
  if (target.id.startsWith("package-")) return "核心套件";
  if (target.id.startsWith("report-")) return "核心報告";
  return "核心其他";
}

const optionLabel = (param, value) => param.labels?.[value] ?? (value === "" ? "（空）" : value);

function describeParam(param) {
  const parts = [];
  if (Number.isFinite(param.min) || Number.isFinite(param.max)) parts.push(`${param.min ?? "…"}～${param.max ?? "…"}`);
  if (param.default !== null && param.default !== undefined && param.default !== "") {
    const shown = param.type === "enum" ? optionLabel(param, String(param.default)) : param.type === "flag" ? (param.default ? "是" : "否") : param.default;
    parts.push(`預設 ${shown}`);
  }
  return parts.join(" · ");
}

function formatCreated(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso ?? "");
  return date.toLocaleString("zh-TW", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}

export class ExperimentPanel {
  constructor(host, { onOpenResults, onOpenMechanics = null, toast }) {
    this.host = host;
    this.onOpenResults = onOpenResults;
    this.onOpenMechanics = onOpenMechanics;
    this.toast = toast;
    this.targets = [];
    this.defaults = {};
    this.maxRuns = 2000;
    this.limits = { maxConcurrency: 1, wrapped: false, cooldownS: 0 };
    this.presets = [];
    this.examples = [];
    this.preset = "";
    this.longArmed = null;
    this.experiments = [];
    this.target = null;
    this.form = null;
    this.timer = null;
    this.loading = null;
    this.signature = "";
    this.confirming = null;
    this.submitting = false;
    this.touched = false; // once somebody has set something, opening the tab leaves the form as it is
    this.filledFor = null; // the scene the form was last filled for: another scene fills it again
    this.rowErrors = new Map();
    this.fieldErrors = new Map();
  }

  // Resolves false when the server is unreachable (static export), so the caller can hide the tab.
  async init() {
    try {
      const [{ targets, defaults, maxRuns, limits, presets, examples }, { experiments }] = await Promise.all([api("/experiment-targets"), api("/experiments")]);
      this.targets = targets;
      this.defaults = defaults ?? {};
      this.maxRuns = maxRuns ?? 2000;
      this.limits = { ...this.limits, ...limits };
      this.presets = presets ?? [];
      this.examples = examples ?? [];
      this.experiments = experiments;
    } catch {
      return false;
    }
    if (!this.targets.length) return false;
    this.build();
    this.renderList();
    this.schedule();
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) this.refresh();
    });
    return true;
  }

  // Reload the list; keeps polling every 2 s while any experiment is running and the page is visible.
  refresh() {
    clearTimeout(this.timer);
    this.timer = null;
    this.loading ??= api("/experiments").then(({ experiments }) => {
      this.experiments = experiments;
      this.listNote.textContent = "";
    }).catch(error => {
      this.listNote.textContent = `無法更新清單：${error.message}`;
    }).finally(() => {
      this.loading = null;
      this.renderList();
      this.update();
      this.schedule();
    });
    return this.loading;
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = null;
    if (document.hidden || !this.experiments.some(item => item.status === "running")) return;
    this.timer = setTimeout(() => this.refresh(), POLL_MS);
  }

  // --- layout ----------------------------------------------------------------------------------------

  build() {
    this.targetSelect = el("select", { id: "experimentTarget", "aria-label": "實驗目標" });
    this.targetSelect.addEventListener("change", () => this.selectTarget(this.targetSelect.value));
    // Preset groups (mechanics, weather, sensing) only narrow the target list; each target keeps its own default parameters.
    this.presetSelect = el("select", { id: "experimentPreset", "aria-label": "預設實驗組", onchange: event => {
      this.preset = event.target.value;
      this.fillTargets();
      this.selectTarget(this.targetSelect.value);
    } }, el("option", { value: "", text: "全部目標" }), this.presets.map(item => el("option", { value: item.id, text: `預設組：${item.label}` })));
    this.presetNote = el("p", { class: "hint", hidden: true });
    // Ready-made designs (the custom-scenario demonstration): choosing one selects its target and fills the form; nothing starts.
    this.exampleSelect = el("select", { id: "experimentExample", "aria-label": "範例設計", onchange: event => {
      const chosen = event.target.value;
      event.target.value = "";
      if (chosen) this.loadExample(chosen);
    } }, el("option", { value: "", text: "（選一個範例設計填入表單）" }), this.examples.map(item => el("option", { value: item.id, text: item.label })));
    this.fillTargets();
    this.note = el("p", { class: "hint" });
    this.placeSelect = el("select", { id: "experimentPlace", "aria-label": "實驗地點", onchange: event =>
      this.usePlace(SITE_PLACES.find(item => item.id === event.target.value) ?? null) },
    el("option", { value: "", text: "（請選一個地點）" }), SITE_PLACES.map(place => el("option", { value: place.id, text: place.name })),
    el("option", { value: "own", text: "其他座標（在下面輸入）" }));
    this.placeField = el("label", { class: "field" }, el("span", {}, "地點"), this.placeSelect);
    this.paramHost = el("div", { class: "exp-params" });
    this.seedHost = el("div", { class: "exp-seeds" });
    this.optionHost = el("div", { class: "exp-options" });
    this.countLine = el("strong", { class: "exp-count", role: "status" });
    this.detailLine = el("small", { class: "hint exp-detail" });
    this.estimateLine = el("span", { class: "hint" });
    this.problem = el("p", { class: "exp-problem", role: "alert" });
    this.submit = el("button", { type: "button", class: "primary wide", text: "開始實驗", onclick: () => this.send() });
    this.listNote = el("p", { class: "hint exp-list-note", role: "status" });
    this.listHost = el("ul", { class: "exp-list", "aria-label": "實驗清單" });
    this.host.append(el("div", { class: "experiment-panel" },
      this.onOpenMechanics ? el("div", { class: "mech-entry" },
        el("h3", {}, "力學與感測圖"),
        el("p", { class: "hint", text: "看目前開啟的重播：單次碰撞的減速度與位移、行人與騎士受撞量測、感測器偵測距離對天氣。" }),
        el("button", { type: "button", id: "mechanicsOpen", class: "wide", text: "看目前重播的力學與感測圖", onclick: () => this.onOpenMechanics() })) : null,
      el("h3", {}, "設計實驗"),
      this.presets.length ? el("label", { class: "field" }, el("span", {}, "預設實驗組"), this.presetSelect) : null,
      this.presetNote,
      this.examples.length ? el("label", { class: "field" }, el("span", {}, "範例設計"), this.exampleSelect) : null,
      el("label", { class: "field" }, el("span", {}, "目標"), this.targetSelect),
      this.note,
      this.placeField,
      el("h3", {}, "參數", el("small", {}, "預設不填就用目標的預設值")), this.paramHost,
      el("h3", {}, "種子"), this.seedHost,
      el("h3", {}, "其他欄位"), this.optionHost,
      el("div", { class: "summary exp-summary" }, el("div", {}, this.countLine, " ", this.detailLine), el("div", {}, this.estimateLine), this.problem),
      this.submit,
      el("h3", {}, "實驗清單"), this.listNote, this.listHost));
    for (const type of ["input", "change"]) this.host.addEventListener(type, () => { this.touched = true; });
    if (this.targets.some(item => item.kind === "core" && item.id === "package-site")) this.targetSelect.value = "core:package-site";
    this.selectTarget(this.targetSelect.value);
  }

  // The site experiment at `origin` ({ lat, lon } of the scene that is open, or null): a shipped place brings its snapshot and size.
  openOn(origin, snapshot = null) {
    const scene = origin ? `${origin.lat},${origin.lon}` : null;
    if (!this.targetSelect || (this.touched && (scene === null || scene === this.filledFor))) return;
    this.filledFor = scene;
    this.touched = false;
    const place = origin ? placeAt(origin.lat, origin.lon) : null;
    this.usePlace(place, place ? null : origin);
    // A scene of its own place brings the snapshot it was cut from.
    if (!place && origin && snapshot && this.target.id === "package-site") {
      this.stateOf("osm").fixed = this.autoSnapshot = snapshot;
      this.renderParams();
      this.update();
    }
  }

  usePlace(place, origin = null) {
    const own = this.placeSelect.value === "own" && !place && !origin;
    this.targetSelect.value = "core:package-site";
    this.selectTarget("core:package-site");
    if (this.target.id !== "package-site") return;
    const at = place ?? origin;
    if (at) this.stateOf("site").fixed = `${at.lat},${at.lon}`;
    if (place) this.stateOf("half").fixed = String(place.halfSizeM);
    this.placeSelect.value = place?.id ?? (origin || own ? "own" : "");
    this.renderParams();
    this.update();
  }

  // The target list, narrowed to the chosen preset group.
  fillTargets() {
    const preset = this.presets.find(item => item.id === this.preset);
    const allowed = preset ? new Set(preset.targets.map(item => `${item.kind}:${item.id}`)) : null;
    this.targetSelect.replaceChildren();
    for (const name of GROUPS) {
      const members = this.targets.filter(target => groupOf(target) === name && (!allowed || allowed.has(`${target.kind}:${target.id}`)));
      if (!members.length) continue;
      this.targetSelect.append(el("optgroup", { label: name }, members.map(target =>
        el("option", { value: `${target.kind}:${target.id}`, text: target.kind === "sandbox" ? target.label : `${target.group}・${target.label}` }))));
    }
    if (this.presetNote) {
      this.presetNote.textContent = preset?.description ?? "";
      this.presetNote.hidden = !preset;
    }
  }

  selectTarget(key) {
    const target = this.targets.find(item => `${item.kind}:${item.id}` === key) ?? this.targets[0];
    const fresh = defaultForm(target, this.defaults);
    // Run options carry over between targets; parameters and seeds belong to the target.
    if (this.form) Object.assign(fresh, { reproCheck: this.form.reproCheck, concurrency: this.form.concurrency, timeoutS: this.form.timeoutS,
      keepReplays: this.form.keepReplays });
    this.target = target;
    this.form = fresh;
    this.unitCountry = null;
    this.note.textContent = target.note ?? "";
    this.note.hidden = !target.note;
    this.renderParams();
    this.renderSeeds();
    this.renderOptions();
    this.update();
  }

  loadExample(id) {
    const example = this.examples.find(item => item.id === id);
    const target = example && this.targets.find(item => item.kind === example.design.target.kind && item.id === example.design.target.id);
    if (!target) {
      this.toast("找不到這個範例設計的場景。", true);
      return;
    }
    this.preset = "";
    this.presetSelect.value = "";
    this.fillTargets();
    this.targetSelect.value = `${target.kind}:${target.id}`;
    this.selectTarget(this.targetSelect.value);
    this.form = formFromDesign(target, example.design, this.defaults);
    this.unitCountry = null; // a design is in SI; update() puts it in the units of its site
    this.note.textContent = `${example.description} ${target.note ?? ""}`.trim();
    this.note.hidden = !this.note.textContent;
    this.renderParams();
    this.renderSeeds();
    this.renderOptions();
    this.update();
  }

  // --- form fields -----------------------------------------------------------------------------------

  // A speed or distance is typed in the units of the site's country. When that changes, the numbers already typed are said again
  // in the new units, and only their rows are drawn again (the site is still being typed in its own).
  followSite() {
    if (this.target.id !== "package-site") return;
    const site = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/u.exec(this.form.params.site?.fixed ?? "");
    const held = site ? placeAt(Number(site[1]), Number(site[2])) : null;
    // A scene's own snapshot stays while its coordinate does.
    if (held || (site && `${Number(site[1])},${Number(site[2])}` !== this.filledFor)) this.followSnapshot(held?.snapshots[0].path ?? null);
    if (this.placeSelect && this.form.params.site?.fixed) this.placeSelect.value = held?.id ?? "own";
    const country = site ? countryAt(Number(site[1]), Number(site[2]), this.form.params.drivingSide?.fixed) : null;
    if (country === this.unitCountry) return;
    typedForm(this.form.params, this.unitCountry, country);
    this.unitCountry = country;
    for (const param of rowParameters(localTarget(this.target, country))) {
      const old = this.rows?.get(param.key);
      if (!old || !["half", "crashKmh"].includes(param.key)) continue;
      const row = this.paramRow(param);
      old.replaceWith(row);
      this.rows.set(param.key, row);
    }
  }

  // Only an empty snapshot field, or one this filled, is written over.
  followSnapshot(path) {
    const state = this.stateOf("osm");
    const mine = !state.fixed || state.fixed === this.autoSnapshot;
    if (!mine || (state.fixed || null) === path) return;
    state.fixed = this.autoSnapshot = path;
    const param = rowParameters(this.target).find(row => row.key === "osm"), old = this.rows?.get("osm");
    if (!param || !old) return;
    const row = this.paramRow(param);
    old.replaceWith(row);
    this.rows.set("osm", row);
  }

  stateOf(key) {
    return (this.form.params[key] ??= { sweep: false, fixed: null, list: "", checked: [] });
  }

  errorLine(map, key) {
    const line = el("p", { class: "exp-error", role: "alert" });
    map.set(key, line);
    return line;
  }

  renderParams() {
    this.rowErrors.clear();
    this.rows = new Map();
    const rows = rowParameters(localTarget(this.target, this.unitCountry)).map(param => {
      const row = this.paramRow(param);
      this.rows.set(param.key, row);
      return row;
    });
    const files = rowParameters(this.target).filter(isFileParam).map(param => this.rows.get(param.key));
    this.advanced = files.length ? el("details", { class: "exp-advanced" }, el("summary", { text: "進階（圖資檔案）" }), files) : null;
    this.paramHost.replaceChildren(...(rows.length ? [...rows.filter(row => !files.includes(row)), ...(this.advanced ? [this.advanced] : [])]
      : [el("p", { class: "hint", text: "此目標沒有可調整的參數。" })]));
    this.placeField.hidden = this.target.id !== "package-site";
  }

  paramRow(shown) {
    // The site's catalog default is never used from this form (an empty field is asked for), so it is not offered.
    const param = this.target.id === "package-site" && shown.key === "site" ? { ...shown, default: null } : shown;
    const state = this.stateOf(param.key);
    const body = el("div", { class: "exp-param-body" });
    const error = this.errorLine(this.rowErrors, param.key);
    const draw = () => body.replaceChildren(...this.paramBody(param, state, draw));
    const sweepable = param.sweepable && param.type !== "flag";
    const toggle = sweepable ? el("label", { class: "check exp-sweep" },
      el("input", { type: "checkbox", checked: state.sweep || undefined, onchange: event => {
        state.sweep = event.target.checked;
        // Start an enum sweep from the default so the list is never empty by accident.
        if (state.sweep && param.type === "enum" && !state.checked.length && param.default !== null) state.checked = [String(param.default)];
        draw();
        this.update();
      } }), "掃描") : null;
    draw();
    return el("div", { class: "exp-param" },
      el("div", { class: "exp-param-head" }, el("span", { class: "exp-param-label", text: param.label ?? param.key }), toggle),
      describeParam(param) && el("small", { class: "exp-param-hint", text: describeParam(param) }),
      body, error);
  }

  paramBody(param, state, draw) {
    const changed = () => this.update();
    if (param.type === "flag") {
      const select = el("select", { "aria-label": `${param.label}固定值`, disabled: state.sweep || undefined, onchange: event => {
        state.fixed = event.target.value === DEFAULT_OPTION ? null : event.target.value;
        changed();
      } }, el("option", { value: DEFAULT_OPTION, text: "預設" }), el("option", { value: "true", text: "是" }), el("option", { value: "false", text: "否" }));
      select.value = state.fixed ?? DEFAULT_OPTION;
      const both = el("label", { class: "check" }, el("input", { type: "checkbox", checked: state.sweep || undefined, onchange: event => {
        state.sweep = event.target.checked;
        draw();
        changed();
      } }), "兩者皆試");
      return [el("div", { class: "row" }, select, both)];
    }
    if (state.sweep && param.type === "enum") {
      const boxes = param.values.map(value => el("label", { class: "check exp-choice" },
        el("input", { type: "checkbox", checked: state.checked.includes(value) || undefined, onchange: event => {
          state.checked = event.target.checked ? [...state.checked, value] : state.checked.filter(item => item !== value);
          changed();
        } }), optionLabel(param, value)));
      return [el("div", { class: "exp-choices", role: "group", "aria-label": `${param.label}掃描值` }, boxes)];
    }
    if (state.sweep) return this.sweepEditor(param, state, changed);
    if (param.type === "enum") {
      const select = el("select", { "aria-label": `${param.label}固定值`, onchange: event => {
        state.fixed = event.target.value === DEFAULT_OPTION ? null : event.target.value;
        changed();
      } }, el("option", { value: DEFAULT_OPTION, text: `預設（${param.default === null ? "—" : optionLabel(param, String(param.default))}）` }),
      param.values.map(value => el("option", { value, text: optionLabel(param, value) })));
      select.value = state.fixed ?? DEFAULT_OPTION;
      return [select];
    }
    const input = el("input", { type: "text", inputmode: param.type === "fixed" ? undefined : "decimal", autocomplete: "off",
      "aria-label": `${param.label}固定值`, placeholder: param.default === null || param.default === undefined || param.default === "" ? "預設" : `預設 ${param.default}`,
      value: state.fixed ?? "", oninput: event => {
        state.fixed = event.target.value;
        changed();
      } });
    return [input];
  }

  sweepEditor(param, state, changed) {
    const list = el("input", { type: "text", autocomplete: "off", "aria-label": `${param.label}掃描值`, placeholder: "例：0.5, 1, 1.5",
      value: state.list, oninput: event => {
        state.list = event.target.value;
        changed();
      } });
    const bound = value => (Number.isFinite(value) ? String(value) : "");
    const start = el("input", { type: "text", inputmode: "decimal", "aria-label": "範圍起點", placeholder: "起點", value: bound(param.min) });
    const end = el("input", { type: "text", inputmode: "decimal", "aria-label": "範圍終點", placeholder: "終點", value: bound(param.max) });
    const steps = el("input", { type: "text", inputmode: "numeric", "aria-label": "範圍點數", placeholder: "點數", value: "5" });
    const fill = el("button", { type: "button", text: "填入", onclick: () => {
      try {
        state.list = rangeValues(Number(start.value), Number(end.value), Number(steps.value)).join(", ");
        list.value = state.list;
        changed();
      } catch (problem) {
        this.toast(problem.message, true);
      }
    } });
    const range = el("details", { class: "exp-range" }, el("summary", {}, "用範圍產生"),
      el("div", { class: "exp-range-row" }, start, end, steps, fill));
    return [list, range];
  }

  renderSeeds() {
    const seeded = Boolean(this.target.seedKey);
    const start = el("input", { type: "text", inputmode: "numeric", "aria-label": "起始種子", value: this.form.seedStart, disabled: !seeded || undefined,
      oninput: event => {
        this.form.seedStart = event.target.value;
        this.update();
      } });
    const count = el("input", { type: "text", inputmode: "numeric", "aria-label": "種子次數", value: this.form.seedCount, disabled: !seeded || undefined,
      oninput: event => {
        this.form.seedCount = event.target.value;
        this.update();
      } });
    this.fieldErrors.clear();
    this.seedHost.replaceChildren(
      el("div", { class: "exp-pair" }, el("label", { class: "field" }, el("span", {}, "起始值"), start),
        el("label", { class: "field" }, el("span", {}, "次數"), count)),
      el("p", { class: "hint", text: seeded ? "每個設計點用種子 起始值、起始值＋1… 各跑一次。" : "此目標沒有種子選項，每個設計點只執行一次。" }),
      this.errorLine(this.fieldErrors, "seedStart"), this.errorLine(this.fieldErrors, "seedCount"));
  }

  renderOptions() {
    const sandbox = this.target.kind === "sandbox";
    const custom = this.target.kind === "user-scenario";
    const text = (key, label, hint) => {
      const input = el("input", { type: "text", inputmode: "numeric", value: this.form[key], oninput: event => {
        this.form[key] = event.target.value;
        this.update();
      } });
      return el("div", {}, el("label", { class: "field" }, el("span", {}, label), input), hint && el("small", { class: "hint", text: hint }),
        this.errorLine(this.fieldErrors, key));
    };
    const check = (key, label, hint) => el("label", { class: "check", title: hint },
      el("input", { type: "checkbox", checked: this.form[key] || undefined, onchange: event => {
        this.form[key] = event.target.checked;
        this.update();
      } }), label);
    // replaceChildren turns a false into the text "false", so the absent fields are dropped first.
    this.optionHost.replaceChildren(...[
      check("reproCheck", "重現檢查（每個設計點多跑一次相同種子，確認結果可重現）"),
      // One core, one run after another: no concurrency field unless the server's environment raised the limit.
      this.limits.maxConcurrency > 1
        ? el("div", { class: "exp-pair" }, text("concurrency", `平行數（1～${this.limits.maxConcurrency}）`), text("timeoutS", "逾時（秒）"))
        : text("timeoutS", "逾時（秒）"),
      sandbox && text("durationS", "模擬時長（秒，10～3600）"),
      custom && text("durationS", `模擬時長（秒，${this.target.durationRange?.join("～") ?? "1～3600"}；預設為場景檔的 ${this.target.defaultDurationS}）`),
      check("keepReplays", "保留重播檔（佔用較多磁碟）")].filter(Boolean));
  }

  // --- live summary and submit -----------------------------------------------------------------------

  update() {
    if (!this.target) return;
    this.followSite();
    const built = buildDesign(localTarget(this.target, this.unitCountry), this.form, { maxRuns: this.maxRuns, maxConcurrency: this.limits.maxConcurrency });
    if (built.design) built.design = storedDesign(built.design, this.unitCountry);
    const unsaid = siteMissing(this.target.id, this.form.params);
    if (unsaid) Object.assign(built, { ok: false, design: null, runs: null, errors: { site: unsaid, ...built.errors } });
    if (unsaid && this.advanced && this.form.params.site?.fixed) this.advanced.open = true;
    this.built = built;
    this.seconds = null;
    for (const [key, line] of [...this.rowErrors, ...this.fieldErrors]) {
      line.textContent = built.errors[key] ?? "";
    }
    const first = Object.values(built.errors)[0];
    this.countLine.classList.toggle("over", built.tooMany);
    if (built.runs === null) {
      this.countLine.textContent = "共 — 次執行";
      this.detailLine.textContent = "";
      this.estimateLine.textContent = "";
      this.problem.textContent = first ? `請先修正：${first}` : "";
    } else {
      this.countLine.textContent = `共 ${built.runs} 次執行`;
      const unit = this.target.seedKey ? " 個種子" : " 次";
      this.detailLine.textContent = `${built.points} 個設計點 × ${built.replicates}${unit}${this.form.reproCheck ? "，含重現檢查" : ""}`;
      this.problem.textContent = built.tooMany ? `超過上限 ${this.maxRuns} 次，請減少掃描值或種子次數。` : "";
      const seconds = estimateSeconds(built.runs, latestAvgWall(this.experiments, this.target), built.design.concurrency);
      this.seconds = seconds;
      const mode = built.design.concurrency > 1 ? `${built.design.concurrency} 路平行` : "依序執行";
      this.estimateLine.textContent = seconds === null ? `${mode}，尚無耗時紀錄`
        : `${mode}，預估約 ${formatDuration(seconds)}（依同目標最近一次完成的實驗）`;
    }
    // Any change of the form disarms the second confirmation.
    const key = JSON.stringify(built.design);
    if (this.longArmed !== key) this.longArmed = null;
    this.submit.textContent = this.longArmed ? `預估超過 30 分鐘，再按一次確認開始（約 ${formatDuration(this.seconds)}）` : "開始實驗";
    this.submit.disabled = !built.ok || this.submitting;
  }

  async send() {
    this.update();
    if (!this.built?.ok || this.submitting) return;
    // An estimate over 30 minutes needs a second click on the same design.
    if (needsLongConfirm(this.seconds) && !this.longArmed) {
      this.longArmed = JSON.stringify(this.built.design);
      this.update();
      return;
    }
    this.longArmed = null;
    this.submitting = true;
    this.submit.disabled = true;
    try {
      const created = await api("/experiments", this.built.design);
      this.toast(`已建立實驗，共 ${created.total} 次執行。`);
      this.experiments = [created, ...this.experiments.filter(item => item.id !== created.id)];
      this.renderList();
      this.schedule();
      this.refresh();
    } catch (error) {
      this.toast(`無法建立實驗：${error.message}`, true);
    } finally {
      this.submitting = false;
      this.update();
    }
  }

  // --- experiment list -------------------------------------------------------------------------------

  renderList() {
    const signature = JSON.stringify([this.experiments, this.confirming]);
    if (signature === this.signature) return;
    this.signature = signature;
    if (!this.experiments.length) {
      this.listHost.replaceChildren(el("li", { class: "hint", text: "還沒有實驗。" }));
      return;
    }
    this.listHost.replaceChildren(...this.experiments.map(item => this.listItem(item)));
  }

  listItem(item) {
    const running = item.status === "running";
    const counts = Object.entries(COUNT_LABEL).filter(([key]) => item.counts?.[key]).map(([key, label]) => `${label} ${item.counts[key]}`);
    const warnings = [item.sourceChanged && "執行期間程式碼有變動，結果可能混合不同版本", item.writeError, item.csvError].filter(Boolean);
    return el("li", { class: `exp-item ${item.status}`, dataset: { id: item.id } },
      el("div", { class: "exp-head" },
        el("strong", { class: "exp-title", text: `${item.label ?? item.target?.id ?? item.id}・${formatCreated(item.created)}` }),
        el("span", { class: `exp-status ${item.status}`, text: STATUS_LABEL[item.status] ?? item.status })),
      el("div", { class: "exp-progress" },
        el("progress", { max: Math.max(1, item.total), value: item.finished, "aria-label": "進度" }),
        el("span", { class: "mono", text: `${item.finished}/${item.total}` })),
      counts.length ? el("small", { class: "exp-counts", text: counts.join(" · ") }) : null,
      warnings.map(text => el("small", { class: "exp-warning", text })),
      el("div", { class: "exp-actions" },
        el("button", { type: "button", text: "結果", onclick: () => this.onOpenResults(item.id) }),
        running ? el("button", { type: "button", text: "取消", onclick: () => this.act(item.id, "cancel") }) : null,
        !running ? el("button", { type: "button", class: "danger", text: this.confirming === item.id ? "確認刪除" : "刪除",
          onclick: () => this.remove(item.id) }) : null));
  }

  async act(id, action) {
    try {
      await api(`/experiments/${encodeURIComponent(id)}/${action}`, {});
      await this.refresh();
    } catch (error) {
      this.toast(`${action === "cancel" ? "無法取消" : "無法刪除"}：${error.message}`, true);
    }
  }

  // Deleting is permanent, so the first click arms the button and the second one deletes.
  async remove(id) {
    if (this.confirming !== id) {
      this.confirming = id;
      clearTimeout(this.confirmTimer);
      this.confirmTimer = setTimeout(() => {
        this.confirming = null;
        this.renderList();
      }, CONFIRM_MS);
      this.renderList();
      return;
    }
    clearTimeout(this.confirmTimer);
    this.confirming = null;
    await this.act(id, "delete");
  }
}
