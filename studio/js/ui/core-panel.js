// Launcher for the research core through studio/server.mjs: live sessions, streamed runs, packages and reports.
// The core itself is never modified; entry points come from studio/catalog.mjs.
import { laneChoices } from "./names.js";
import { openedText, sinceStart, stepText } from "./progress.js";
import { snapshotName } from "./run-label.js";
import { localField, unitLabel } from "./local-fields.js";
import { countryAt } from "../render/signal-styles.js";
import { toTyped, typedRange } from "../units.js";
import { el, enumOptionAttrs } from "./forms.js";
import { drivingSideNote, createSitePreview, savedSide, sideSelect, siteFormProfile } from "./site-preview.js";
import { demandDefault, demandNote } from "../places.js";
import { placeForSnapshot, resolveVehicleMix } from "../vehicle-mix.js";

const KIND_LABEL = { live: "即時", stream: "串流", package: "套件", report: "報告" };
const KIND_HELP = {
  live: "核心在背景即時運算，畫面可播放、暫停與單步。",
  stream: "核心先算完整段，完成後自動開啟重播。",
  package: "建立可重跑的場景套件，完成後自動開啟重播。",
  report: "只產生數據報告，完成後顯示在卡片內。",
};
const SOURCE_LABEL = { sandbox: "沙盒", replay: "重播", live: "核心即時", "place-live": "接續模擬" };
const DEFAULT_LIVE = "live-capacity";
const RECENT_JOBS = 3;
const STATUS_LABEL = { running: "執行中", done: "完成", failed: "失敗", cancelled: "已取消", starting: "啟動中", exited: "已結束", stopping: "停止中" };
const permitsClearance = profile => profile === "closure" || profile === "crash";

async function api(path, body) {
  const response = await fetch(`/studio-api${path}`, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `服務回應 ${response.status}`);
  return data;
}

// A snapshot is listed by what it is a map of; the full path stays in the tooltip and in the value.
const snapshotOption = path => el("option", { value: path, text: snapshotName(path), title: path });

export class CorePanel {
  constructor(host, { onConnectLive, onOpenRun, onRunsChanged, onOsmFiles, onConnection, onShowTemplates, toast }) {
    this.host = host;
    this.onOsmFiles = onOsmFiles;
    this.onConnectLive = onConnectLive;
    this.onOpenRun = onOpenRun;
    this.onRunsChanged = onRunsChanged;
    this.onConnection = onConnection;
    this.onShowTemplates = onShowTemplates;
    this.toast = toast;
    this.connected = null;
    this.source = null;
    this.showAllJobs = false;
    // Jobs started from this page: id -> { status, state, kind, label }. Finished ones open their replay or report.
    this.watched = new Map();
    this.catalog = [];
    this.manifests = [];
    this.checkpoints = [];
    this.status = null;
    this.available = false;
    this.openJob = null;
    this.pollTimer = null;
    this.pollActive = false;
    this.pollAgain = false;
  }

  async init() {
    try {
      const [{ catalog }, { manifests }, { files }, osm] = await Promise.all([api("/catalog"), api("/manifests"), api("/checkpoints"),
        api("/osm").catch(() => ({ files: [] }))]);
      this.catalog = catalog;
      this.manifests = manifests;
      this.checkpoints = files;
      this.osmFiles = osm.files;
      this.siteData = osm.siteData ?? { sources: [], cross_sections: [] };
      this.osmSelects = [];
      this.available = true;
      this.render();
      this.poll();
      return true;
    } catch {
      this.available = false;
      return false;
    }
  }

  async poll() {
    clearTimeout(this.pollTimer);
    if (this.pollActive) {
      this.pollAgain = true;
      return;
    }
    this.pollActive = true;
    try {
      let status;
      try {
        status = await api("/status");
      } catch {
        // Only a failed request means the service is unreachable; page errors below are reported separately.
        this.setConnection(false);
        return;
      }
      this.setConnection(true);
      try {
        const runKeys = runs => runs?.map(({ name, osm }) => [name, osm]);
        const runsChanged = JSON.stringify(runKeys(status.runs)) !== JSON.stringify(runKeys(this.status?.runs));
        this.status = status;
        this.renderStatus();
        this.renderSource();
        // Refresh the run list first so a replay opened for a finished job can show its readable title.
        if (runsChanged) this.onRunsChanged?.(status.runs);
        this.trackJobs(status.jobs ?? []);
        if (this.openJob) await this.refreshJob(this.openJob);
      } catch (error) {
        console.error("Studio core panel update failed", error);
      }
    } finally {
      this.pollActive = false;
      const busy = this.status?.jobs?.some(job => job.status === "running") || this.status?.live?.status === "starting";
      this.pollTimer = setTimeout(() => this.poll(), this.pollAgain ? 0 : busy ? 1000 : 3000);
      this.pollAgain = false;
    }
  }

  setConnection(ok) {
    if (this.connHost) this.connHost.textContent = ok ? "" : "與 studio 服務的連線中斷，正在重試…";
    if (!ok) this.statusSignature = null;
    if (ok === this.connected) return;
    this.connected = ok;
    this.onConnection?.(ok);
  }

  // Called by the workspace whenever the viewport source changes (sandbox, replay or live core).
  setSource(kind, label) {
    this.source = { kind, label };
    this.renderSource();
  }

  renderSource() {
    if (!this.sourceHost) return;
    const { kind, label } = this.source ?? {};
    const live = this.status?.live;
    const signature = JSON.stringify([kind, label, live?.label, live?.status]);
    if (signature === this.sourceSignature) return;
    this.sourceSignature = signature;
    const current = el("span", { text: kind ? `目前畫面：${SOURCE_LABEL[kind] ?? kind}・${label ?? ""}` : "目前畫面：尚未載入" });
    const actions = [];
    if (kind === "live") {
      const back = el("button", { type: "button", text: "回到模板" });
      back.addEventListener("click", () => this.onShowTemplates?.());
      actions.push(back);
    } else if (live && live.status !== "stopping" && live.status !== "exited") {
      const connect = el("button", { type: "button", class: "primary", text: `切到核心即時（${live.label}）` });
      connect.addEventListener("click", () => this.connectLive(live.label, connect));
      actions.push(connect);
    } else {
      const entry = this.catalog.find(row => row.id === DEFAULT_LIVE);
      if (entry) {
        const start = el("button", { type: "button", class: "primary", text: `啟動核心即時（${entry.label}）` });
        start.addEventListener("click", () => this.startLive(entry, {}, start));
        actions.push(start);
      }
    }
    this.sourceHost.replaceChildren(current, ...actions);
  }

  async connectLive(label, button) {
    if (button) button.disabled = true;
    try {
      await this.onConnectLive(label);
    } catch (error) {
      this.toast(error.message, true);
    } finally {
      if (button) button.disabled = false;
    }
  }

  async startLive(entry, options, button, state = null) {
    if (button) button.disabled = true;
    if (state) state.textContent = "正在啟動核心即時服務…";
    try {
      this.toast("正在啟動核心即時服務…");
      await api("/live/start", { id: entry.id, options });
      await this.onConnectLive(entry.label);
      if (state) state.textContent = "已切到核心即時，正在播放。";
      this.toast("已切到核心即時。");
      this.poll();
    } catch (error) {
      if (state) state.textContent = error.message;
      this.toast(error.message, true);
    } finally {
      if (button) button.disabled = false;
    }
  }

  watch(job, state) {
    this.watched.set(job.id, { status: job.status, kind: job.kind, label: job.label, state });
    if (state) state.textContent = "執行中…可以繼續操作，完成後會自動開啟結果。";
  }

  trackJobs(jobs) {
    for (const job of jobs) {
      const watch = this.watched.get(job.id);
      // Which step a long one is at (no percentage: none is known).
      if (watch?.state && job.status === "running" && job.step) {
        watch.state.textContent = `${stepText(job.step)}…`;
      }
      if (!watch || watch.status === job.status) continue;
      watch.status = job.status;
      if (job.status === "running") continue;
      if (job.status === "done") this.finishJob(job, watch);
      else {
        if (watch.state) watch.state.textContent = `${STATUS_LABEL[job.status] ?? job.status}${job.error ? `：${job.error}` : ""}`;
        this.toast(`${job.label}${STATUS_LABEL[job.status] ?? job.status}${job.error ? `：${job.error}` : ""}`, true);
      }
    }
  }

  async finishJob(job, watch) {
    const { state } = watch;
    if (job.outputs?.length) {
      const [name] = job.outputs;
      // One message at a time: making the picture, then that it is done (with the button that opens it again).
      if (state) state.replaceChildren(el("span", { class: "job-opening", text: openedText(), title: name }));
      const opened = await this.openOutput(name, job, { autoplay: true });
      if (state) {
        const open = el("button", { type: "button", text: "再次開啟重播", dataset: { runName: name } });
        open.addEventListener("click", () => this.openOutput(name, job));
        state.replaceChildren(el("span", { text: openedText(opened), title: name }), open);
      } else if (opened) this.toast(`${job.label} 完成，正在播放重播。`);
      return;
    }
    if (state) state.textContent = "完成，正在讀取報告…";
    try {
      const detail = await api(`/jobs/${job.id}`);
      if (state) state.replaceChildren(el("span", { text: "完成。" }),
        el("pre", { class: "log", text: detail.report || detail.logs?.join("\n") || "（沒有輸出）" }));
      this.toast(`${job.label} 完成，結果顯示在卡片內。`);
    } catch (error) {
      if (state) state.textContent = `完成，但無法讀取報告：${error.message}`;
    }
  }

  async openOutput(name, job, options = {}) {
    try { return Boolean(await this.onOpenRun(name, job.options?.osm ?? null, options)); }
    catch (error) { this.toast(error.message, true); return false; }
  }

  // Run a catalog entry with its current (default) settings, as if its own 執行 button had been pressed.
  runEntry(id) {
    const card = [...this.host.querySelectorAll("[data-core-entry]")].find(row => row.dataset.coreEntry === id);
    const button = card?.querySelector(":scope > .row > button.primary");
    if (!button) {
      this.toast("找不到這個核心案例，請重新整理頁面。", true);
      return;
    }
    if (button.disabled) return;
    button.click();
  }

  revealEntry(card) {
    const group = card?.closest("details.core-group");
    if (group) group.open = true;
  }

  optionInput(option) {
    if (option.type === "flag") {
      const box = el("input", { type: "checkbox" });
      box.checked = Boolean(option.default);
      Object.defineProperty(box, "value", { get: () => (box.checked ? "true" : "") });
      return box;
    }
    if (option.type === "coordinate") return this.siteInput(option.default ?? "");
    if (option.type === "number") return el("input", { type: "number", min: option.min, max: option.max, step: "any", value: option.default ?? "" });
    if (option.type === "osm-file") {
      const select = el("select", {}, this.osmFiles.map(snapshotOption));
      if (option.default && this.osmFiles.includes(option.default)) select.value = option.default;
      this.osmSelects.push(select);
      return select;
    }
    if (option.type === "site-data") {
      const list = this.siteData?.[option.data] ?? [];
      const select = el("select", {}, el("option", { value: "", text: "（不使用）" }), list.map(path => el("option", { value: path, text: path })));
      select.dataset.siteData = option.data;
      return select;
    }
    if (option.type === "text") {
      // No HTML pattern/maxlength: the server checks each space-separated item (repeatable fields hold up to 8).
      return el("input", { type: "text", value: option.default ?? "", placeholder: option.hint ?? "", title: option.hint ?? "", spellcheck: "false" });
    }
    if (option.type === "enum") {
      const select = el("select", {}, option.values.map(value => el("option", enumOptionAttrs(option, value))));
      if (option.default !== undefined) select.value = option.default;
      return select;
    }
    if (option.type === "manifest" || option.type === "json-file") {
      const list = option.type === "manifest" ? this.manifests : [...this.checkpoints, ...this.manifests];
      const select = el("select", {}, option.required ? null : el("option", { value: "", text: "（預設）" }),
        list.map(path => el("option", { value: path, text: path })));
      return select;
    }
    return el("input", { type: "number", min: option.min, max: option.max, step: 1, value: option.default ?? "", placeholder: option.default ?? "" });
  }

  render() {
    this.host.replaceChildren();
    this.statusSignature = null;
    this.sourceSignature = null;
    this.connHost = el("p", { class: "core-conn", role: "status", "aria-live": "polite" });
    this.sourceHost = el("div", { class: "core-source" });
    this.statusHost = el("div");
    this.jobsHost = el("div", { class: "core-jobs" });
    this.host.append(el("section", { class: "core-dock", "aria-label": "核心狀態" },
      el("h3", {}, "核心狀態", el("small", { text: "studio/server.mjs" })),
      this.connHost, this.sourceHost, this.statusHost, el("h4", { text: "最近的工作" }), this.jobsHost));
    const legend = el("dl", { class: "core-legend" },
      Object.entries(KIND_HELP).flatMap(([kind, text]) => [el("dt", { text: KIND_LABEL[kind] }), el("dd", { text })]));
    const search = el("input", { type: "search", class: "core-search", placeholder: "搜尋核心案例，例如：追撞、隧道、行人",
      "aria-label": "搜尋核心案例" });
    const empty = el("p", { class: "hint", text: "沒有符合的核心案例。", hidden: true });
    this.host.append(el("h3", { text: "核心案例" }), legend, search, empty);
    const groups = new Map();
    for (const entry of this.catalog) {
      if (!groups.has(entry.group)) groups.set(entry.group, []);
      groups.get(entry.group).push(entry);
    }
    const sections = [];
    for (const [index, [group, entries]] of [...groups].entries()) {
      const section = el("details", { class: "core-group" },
        el("summary", {}, el("span", { text: group }), el("small", { text: `${entries.length} 個` })));
      section.open = index === 0;
      if (group === "實地場景") section.append(this.osmDownloader(entries.find(entry => entry.id === "package-site")));
      for (const entry of entries) section.append(this.entryCard(entry));
      sections.push({ section, defaultOpen: section.open });
      this.host.append(section);
    }
    search.addEventListener("input", () => {
      const query = search.value.trim().toLowerCase();
      let shown = 0;
      for (const { section, defaultOpen } of sections) {
        let matches = 0;
        for (const card of section.querySelectorAll(":scope > .core-entry")) {
          const hit = !query || (card.dataset.search ?? "").includes(query);
          card.hidden = !hit;
          if (hit) matches++;
        }
        section.hidden = Boolean(query) && matches === 0;
        section.open = query ? matches > 0 : defaultOpen;
        shown += matches;
      }
      empty.hidden = !query || shown > 0;
    });
    this.renderStatus();
    this.renderSource();
  }

  // Coordinates or a Google Maps link, checked by the core's own parser (via the studio service) with a preview of
  // what was understood: a pin, the viewport centre or plain coordinates. Short links are expanded only on request.
  siteInput(initial = "") {
    const input = el("input", { type: "text", value: initial, placeholder: "緯度,經度 或 Google Maps 連結" });
    const preview = el("small", { class: "hint site-preview" });
    const expand = el("button", { type: "button", text: "展開短網址" });
    expand.hidden = true;
    const wrapper = el("div", { class: "site-input" }, input, el("div", { class: "row" }, preview, expand));
    const KINDS = { coordinates: "座標", "google-pin": "Google 圖釘", "google-viewport": "Google 檢視中心（畫面中央，非圖釘）",
      "google-place-pin": "Google 地點圖釘" };
    let serial = 0;
    const check = async (expandShort = false) => {
      const value = input.value.trim();
      const mine = ++serial;
      expand.hidden = true;
      if (!value) { preview.textContent = ""; return; }
      try {
        const result = await api("/site/parse", { value, expand: expandShort });
        if (mine !== serial) return;
        if (result.short) {
          preview.textContent = "展開短網址或預覽場景時，會向 Google 取得完整網址。";
          expand.hidden = false;
          return;
        }
        if (expandShort) {
          input.value = result.value;
          wrapper.dispatchEvent(new Event("change", { bubbles: true }));
        }
        preview.textContent = `${KINDS[result.input] ?? result.input}：${result.origin.lat.toFixed(6)}, ${result.origin.lon.toFixed(6)}`;
      } catch (error) {
        if (mine === serial) preview.textContent = error.message;
      }
    };
    let timer = null;
    input.addEventListener("input", () => { serial++; clearTimeout(timer); timer = setTimeout(() => check(), 350); });
    expand.addEventListener("click", () => check(true));
    Object.defineProperty(wrapper, "value", { get: () => input.value, set: text => { input.value = text; check(); } });
    if (initial) check();
    return wrapper;
  }

  editSite(options) {
    return this.loadSiteOptions?.(options) ?? null;
  }

  selectSiteProfile(profile) {
    this.chooseSiteProfile?.(profile);
  }

  osmDownloader(entry) {
    const panel = this.host.closest('[role="tabpanel"]');
    const option = key => entry.options.find(row => row.key === key);
    const coordinate = this.siteInput();
    const { min, max } = option("half");
    const half = el("input", { type: "number", min, max, step: "any" });
    const side = sideSelect();
    const profile = this.optionInput({ ...option("trafficProfile"), default: siteFormProfile() });
    const seed = this.optionInput(option("seed"));
    const demand = this.optionInput(option("demand"));
    const demandHint = el("p", { class: "hint", dataset: { demandSource: "" } });
    const placeDemandHint = el("p", { class: "hint", dataset: { placeDemand: "" } });
    const controls = new Map(["trips", "vehiclesPerHour", "motorcyclePercent", "clearanceSeconds"].map(key => {
      const input = this.optionInput(option(key));
      input.placeholder = key === "motorcyclePercent" ? "依地點預設" : "案例預設";
      return [key, input];
    }));
    const clearance = controls.get("clearanceSeconds");
    // Which motorcycle share the run will use and where it comes from, shown next to the box before the run (box empty = this default).
    const mixInput = controls.get("motorcyclePercent");
    const mixHint = el("p", { class: "hint", dataset: { motorcycleMix: "" } });
    const crashSpeed = this.optionInput(option("crashKmh"));
    // The half width and the rear car's speed are typed in the units of the place's country, and held in SI.
    const halfField = localField(half, "distance", { range: [min, max] });
    halfField.set(300);
    const crashField = localField(crashSpeed, "speed", { whole: true, range: [option("crashKmh").min, option("crashKmh").max] });
    const halfLabel = el("span"), crashLabel = el("span");
    let lastOrigin = null;
    const showUnits = () => {
      const typed = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/u.exec(coordinate.value);
      const origin = typed ? { lat: Number(typed[1]), lon: Number(typed[2]) } : lastOrigin;
      const country = origin ? countryAt(origin.lat, origin.lon, side.value) : null;
      halfField.country(country);
      crashField.country(country);
      const [low, high] = typedRange([min, max], "distance", country);
      halfLabel.textContent = `半寬（${low}～${high} ${halfField.unit}）`;
      crashLabel.textContent = unitLabel(option("crashKmh").label, "speed", country);
      crashSpeed.placeholder = String(Math.round(toTyped(28.8, "speed", country) * 10) / 10);
    };
    const crashLane = el("select", { name: "crashLaneId" }, el("option", { value: "", text: "自動選擇" }));
    const crashControls = el("fieldset", { class: "site-crash-controls" }, el("legend", { text: "追撞設定" }),
      el("label", { class: "field" }, el("span", { text: "事故車道" }), crashLane),
      el("label", { class: "field" }, crashLabel, crashSpeed),
      el("p", { class: "hint", text: "預覽後可選擇適合追撞的車道。清場時間由碰撞發生時起算。" }));
    const updateEventControls = () => {
      clearance.disabled = !permitsClearance(profile.value);
      crashControls.hidden = crashLane.disabled = crashSpeed.disabled = profile.value !== "crash";
    };
    profile.addEventListener("change", updateEventControls);
    updateEventControls();
    const snapshot = this.optionInput({ type: "osm-file" });
    snapshot.prepend(el("option", { value: "", text: "下載 OpenStreetMap 快照" }));
    snapshot.value = "";
    const refreshMix = preview => {
      const typed = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/u.exec(coordinate.value);
      const origin = preview?.area?.origin ?? (typed ? { lat: Number(typed[1]), lon: Number(typed[2]) } : null);
      const place = placeForSnapshot(snapshot.value);
      const explicit = mixInput.value === "" || !Number.isFinite(mixInput.valueAsNumber) ? undefined : mixInput.valueAsNumber;
      const mix = resolveVehicleMix({ explicit, place, origin });
      mixHint.textContent = origin || place || explicit !== undefined ? mix.text : "機車比例：輸入座標或預覽後，這裡會顯示依地點的預設。";
      mixHint.title = mix.detail ?? "";
    };
    const previewButton = el("button", { type: "button", text: "預覽場景", dataset: { sitePreview: "" } });
    const importButton = el("button", { type: "button", class: "primary", text: "執行場景", disabled: true, dataset: { siteRun: "" } });
    const button = el("button", { type: "button", text: "下載 OSM 快照" });
    const jobsButton = el("button", { type: "button", text: "查看工作", hidden: true });
    const status = el("p", { class: "hint", role: "status", "aria-live": "polite" });
    let revision = 0;
    let timer;
    let readyToken;
    let readyValues;
    let submitting = false;
    let downloading = false;
    const view = createSitePreview({ dock: document.getElementById("sitePreviewDock"), onPick: ({ lat, lon }) => {
      setRegion(null);
      coordinate.value = `${lat.toFixed(6)},${lon.toFixed(6)}`;
      showUnits();
      invalidate();
    }, onRun: () => importButton.click() });
    // The preview's 執行場景 mirrors the form's button (enabled exactly when the form's is).
    new MutationObserver(() => view.setRunnable(!importButton.disabled)).observe(importButton, { attributes: true, attributeFilter: ["disabled"] });
    // The status line sits far down the drawer, so the preview shows the same sentence next to its own 執行場景.
    new MutationObserver(() => view.setStatus(status.textContent)).observe(status, { childList: true, characterData: true, subtree: true });
    const rememberSnapshot = (path, selectAll = false) => {
      if (!this.osmFiles.includes(path)) {
        this.osmFiles = [path, ...this.osmFiles];
        for (const select of this.osmSelects) {
          select.prepend(snapshotOption(path));
          if (select !== snapshot && selectAll) {
            select.value = path;
            select.dispatchEvent(new Event("change"));
          }
        }
        this.onOsmFiles?.(this.osmFiles);
      }
      snapshot.value = path;
    };
    // A place that is a stated rectangle keeps it until the coordinate or the half width is edited by hand.
    let region = null;
    showUnits();
    const setRegion = bounds => {
      region = bounds ?? null;
      half.disabled = Boolean(region);
      half.placeholder = region ? "固定範圍" : "";
      if (region) half.value = "";
      else if (!half.value) halfField.set(option("half").default);
      half.title = region ? "這個地點使用固定的矩形範圍；改座標後改回方形範圍。" : "";
    };
    const values = () => ({ site: coordinate.value, ...(region ? { bounds: region } : { half: halfField.get() ?? 0 }), ...(side.value && { drivingSide: side.value }), osm: snapshot.value,
      trafficProfile: profile.value, seed: seed.valueAsNumber, demand: demand.value,
      ...Object.fromEntries([...controls].filter(([, input]) => !input.disabled && input.value !== "")
        .map(([key, input]) => [key, input.valueAsNumber])),
      ...(!crashLane.disabled && crashLane.value && { crashLaneId: crashLane.value }),
      ...(!crashSpeed.disabled && crashSpeed.value !== "" && { crashKmh: crashField.get() }),
    });
    let laneNames = {};
    const setCrashLanes = (lanes, selected = "", names = laneNames) => {
      laneNames = names;
      crashLane.replaceChildren(el("option", { value: "", text: "自動選擇" }),
        ...laneChoices(lanes, laneNames).map(row => el("option", row)));
      if (selected && !lanes.includes(selected)) crashLane.append(el("option", { value: selected, title: selected, text: `目前選取：${laneNames[selected] ?? "原先的車道"}` }));
      crashLane.value = selected;
    };
    const invalidate = ({ schedule = true } = {}) => {
      clearTimeout(timer);
      revision++;
      readyToken = null;
      demandHint.textContent = "";
      importButton.disabled = true;
      previewButton.disabled = submitting || downloading;
      view.setPending();
      if (schedule && snapshot.value) {
        status.textContent = "正在更新選址預覽…";
        timer = setTimeout(refreshPreview, 250);
      } else if (schedule) {
        view.show(null);
        status.textContent = "請預覽目前設定。";
      }
    };
    async function refreshPreview() {
      if (submitting || downloading) return;
      invalidate({ schedule: false });
      const mine = revision;
      const input = values();
      previewButton.disabled = true;
      const doing = input.osm ? "正在讀地圖、編譯道路與路線" : "正在下載地圖快照並編譯道路";
      status.textContent = `${doing}…`;
      // One request with nothing to count: the time gone by, not a made-up share.
      const stop = sinceStart(seconds => { if (mine === revision) status.textContent = `${doing}…已 ${seconds} 秒`; });
      try {
        const result = await api("/site/preview", input).finally(stop);
        if (mine !== revision) return;
        rememberSnapshot(result.snapshot.path, !input.osm);
        if (!coordinate.value.trim()) coordinate.value = result.site;
        lastOrigin = result.area?.origin ?? null;
        showUnits();
        setCrashLanes(result.crash_lanes ?? [], input.crashLaneId, { ...laneNames, ...result.crash_lane_names });
        refreshMix(result);
        readyToken = result.previewToken;
        readyValues = JSON.stringify(values());
        if (!details.open || panel?.hidden) view.dismiss();
        view.show(result);
        demandHint.textContent = result.traffic?.demand?.text ?? "";
        importButton.disabled = !readyToken;
        status.textContent = `${result.canRun ? "預覽已更新，可以執行場景。" : "請先處理選址預覽的阻塞診斷。"}${drivingSideNote(result.diagnostics)}`;
      } catch (error) {
        if (mine !== revision) return;
        view.fail();
        status.textContent = error.message;
      } finally {
        if (mine === revision) previewButton.disabled = false;
      }
    }
    previewButton.addEventListener("click", () => { view.reveal(); refreshPreview(); });
    coordinate.addEventListener("input", () => { setRegion(null); lastOrigin = null; showUnits(); invalidate(); });
    side.addEventListener("change", showUnits);
    coordinate.addEventListener("change", () => invalidate());
    for (const input of [half, seed, crashSpeed, ...controls.values()]) input.addEventListener("input", () => invalidate());
    for (const select of [snapshot, side, profile, demand, crashLane]) select.addEventListener("change", () => invalidate());
    for (const input of [mixInput, coordinate]) input.addEventListener("input", () => refreshMix());
    snapshot.addEventListener("change", () => refreshMix());
    const placeDemand = () => {
      const place = placeForSnapshot(snapshot.value);
      demand.value = demandDefault(place);
      placeDemandHint.textContent = demandNote(place);
    };
    snapshot.addEventListener("change", placeDemand);
    refreshMix();
    importButton.addEventListener("click", async () => {
      if (!readyToken || submitting || downloading) return;
      if (JSON.stringify(values()) !== readyValues) { invalidate(); return; }
      const token = readyToken, mine = revision;
      submitting = true;
      previewButton.disabled = importButton.disabled = button.disabled = true;
      status.textContent = "正在建立場景工作…";
      try {
        const job = await api("/site/import", { previewToken: token });
        jobsButton.hidden = false;
        // watch() writes the running and finished text into the status line; the preview dock mirrors it.
        if (mine === revision) this.watch(job, status); else this.watch(job, null);
        this.poll();
      } catch (error) {
        if (mine === revision) {
          readyToken = null;
          view.setPending();
          status.textContent = error.message;
        }
      } finally {
        submitting = false;
        previewButton.disabled = button.disabled = false;
        if (mine !== revision) invalidate();
        else importButton.disabled = !readyToken;
      }
    });
    jobsButton.addEventListener("click", () => {
      this.jobsHost.scrollIntoView({ block: "nearest" });
      this.jobsHost.querySelector("button")?.focus({ preventScroll: true });
    });
    button.addEventListener("click", async () => {
      if (submitting || downloading) return;
      downloading = true;
      invalidate({ schedule: false });
      const mine = revision;
      button.disabled = true;
      status.textContent = "下載中（可能需要數十秒）…";
      try {
        const input = values();
        const site = await api("/site/parse", { value: input.site, expand: true });
        const result = await api("/osm/fetch", input.bounds ? { bounds: input.bounds } : { lat: site.origin.lat, lon: site.origin.lon, half_size_m: input.half });
        if (mine === revision) {
          rememberSnapshot(result.path, true);
          view.reveal();
        }
      } catch (error) {
        if (mine === revision) { view.show(null); status.textContent = error.message; }
        return;
      } finally {
        downloading = false;
        previewButton.disabled = button.disabled = false;
        if (mine !== revision) invalidate();
      }
      if (mine === revision) refreshPreview();
    });
    const details = el("details", { class: "core-entry", dataset: { siteImport: "", search: "從地圖匯入場景 座標 google maps osm 選址 實地 自訂地點 追撞 封道" } },
      el("summary", {}, el("span", { text: "進階・座標選址" })),
      el("label", { class: "field" }, el("span", { text: "座標或 Google Maps 連結" }), coordinate),
      el("label", { class: "field" }, halfLabel, half),
      el("label", { class: "field" }, el("span", { text: "通行側" }), side),
      el("label", { class: "field" }, el("span", { text: "交通案例" }), profile),
      el("label", { class: "field" }, el("span", { text: "需求種子" }), seed),
      el("label", { class: "field" }, el("span", { text: option("demand").label }), demand), placeDemandHint, demandHint,
      ...[...controls].flatMap(([key, input]) => [el("label", { class: "field" }, el("span", { text: option(key).label }), input),
        ...(input === mixInput ? [mixHint] : [])]),
      el("label", { class: "field" }, el("span", { text: "圖資來源" }), snapshot),
      crashControls,
      el("div", { class: "row site-preview-actions" }, previewButton, importButton, button, jobsButton), status, view.element);
    details.addEventListener("toggle", () => { if (!details.open) view.dismiss(); });
    this.loadSiteOptions = options => {
      if (!options?.site || !options.osm) return null;
      rememberSnapshot(options.osm);
      coordinate.value = options.site;
      halfField.set(options.half ?? option("half").default);
      setRegion(options.bounds);
      side.value = savedSide(options);
      lastOrigin = null;
      showUnits();
      profile.value = siteFormProfile(options);
      seed.value = options.seed ?? option("seed").default;
      // A saved run states its seed: without a level in it, it had none. A place opened from the map starts with the place's own.
      placeDemand();
      if (options.demand ?? options.seed !== undefined) demand.value = options.demand ?? "none";
      for (const [key, input] of controls) input.value = options[key] ?? "";
      refreshMix();
      crashField.set(options.crashKmh ?? "");
      setCrashLanes([], options.crashLaneId);
      updateEventControls();
      details.open = true;
      this.revealEntry(details); // the form sits in a collapsed group; without this 返回設定 had nothing to show
      view.reveal();
      invalidate();
      return details;
    };
    this.chooseSiteProfile = value => {
      if (![...profile.options].some(row => row.value === value)) return;
      profile.value = value;
      details.open = true;
      this.revealEntry(details);
      view.reveal();
      updateEventControls();
      invalidate();
    };
    return details;
  }

  entryCard(entry) {
    const inputs = new Map();
    const body = el("div");
    for (const option of entry.options) {
      if (option.internal) continue;
      const input = this.optionInput(option);
      inputs.set(option.key, input);
      body.append(el("label", { class: "field" }, el("span", {}, option.label, option.required ? el("output", { text: "必填" }) : null), input));
    }
    const clearance = inputs.get("clearanceSeconds");
    const profile = inputs.get("trafficProfile");
    if (clearance && profile) {
      const crashControls = [inputs.get("crashLaneId"), inputs.get("crashKmh")].filter(Boolean);
      const update = () => {
        clearance.disabled = !permitsClearance(profile.value);
        for (const input of crashControls) input.disabled = profile.value !== "crash";
      };
      profile.addEventListener("change", update);
      update();
    }
    // A provenance record kept next to the chosen snapshot goes with it (the core checks that the hashes match).
    const osmKey = entry.options.find(option => option.type === "osm-file")?.key;
    const recordKey = entry.options.find(option => option.type === "site-data" && option.data === "sources")?.key;
    if (osmKey && recordKey) {
      const osm = inputs.get(osmKey), record = inputs.get(recordKey);
      const sync = () => {
        const folder = String(osm.value).split("/").slice(0, -1).join("/");
        record.value = (this.siteData?.sources ?? []).find(path => path.split("/").slice(0, -1).join("/") === folder && folder.startsWith("research/")) ?? "";
      };
      osm.addEventListener("change", sync);
      sync();
    }
    const values = () => {
      const result = {};
      for (const [key, input] of inputs) if (!input.disabled && input.value !== "") result[key] = input.value;
      return result;
    };
    const run = el("button", { class: "primary", text: entry.kind === "live" ? "啟動並切到核心" : "執行" });
    const state = el("div", { class: "core-entry-state", role: "status", "aria-live": "polite" });
    run.addEventListener("click", async () => {
      if (entry.kind === "live") {
        await this.startLive(entry, values(), run, state);
        return;
      }
      run.disabled = true;
      try {
        const job = await api("/jobs", { id: entry.id, options: values() });
        this.watch(job, state);
        this.toast(`已開始：${entry.label}。完成後會自動開啟結果。`);
        this.poll();
      } catch (error) {
        state.textContent = error.message;
        this.toast(error.message, true);
      } finally {
        run.disabled = false;
      }
    });
    const search = [entry.label, entry.description, entry.group, KIND_LABEL[entry.kind]].filter(Boolean).join(" ").toLowerCase();
    return el("details", { class: "core-entry", dataset: { coreEntry: entry.id, search } },
      el("summary", {}, el("span", { text: entry.label }), el("small", { text: KIND_LABEL[entry.kind] ?? entry.kind }),
        entry.description ? el("em", { class: "core-desc", text: entry.description }) : null),
      body, el("div", { class: "row" }, run), state);
  }

  renderStatus() {
    if (!this.statusHost || !this.status) return;
    const { live, jobs } = this.status;
    const signature = JSON.stringify([live, jobs, this.openJob, this.showAllJobs]);
    if (signature === this.statusSignature) return;
    this.statusSignature = signature;
    this.statusHost.replaceChildren();
    if (live) {
      const stop = el("button", { class: "danger", text: "停止" });
      stop.addEventListener("click", async () => {
        await api("/live/stop", {}).catch(error => this.toast(error.message, true));
        this.poll();
      });
      const connect = el("button", { text: "連線" });
      connect.addEventListener("click", () => this.connectLive(live.label, connect));
      this.statusHost.append(
        el("div", { class: "summary" }, `${live.label}：${STATUS_LABEL[live.status] ?? live.status}（連接埠 ${live.port}）`),
        el("div", { class: "row", style: "display:flex;gap:6px;margin-top:6px" }, connect, stop),
        live.logs?.length ? el("pre", { class: "log", text: live.logs.join("\n") }) : null);
    } else {
      this.statusHost.append(el("p", { class: "hint", text: `Node ${this.status.node}・沒有執行中的即時服務。` }));
    }
    if (!this.jobsHost) return;
    this.jobsHost.replaceChildren();
    if (!jobs.length) this.jobsHost.append(el("p", { class: "hint", text: "尚無工作。按下案例的「執行」後，進度會顯示在這裡。" }));
    const shown = this.showAllJobs ? jobs.slice(0, 30) : jobs.slice(0, RECENT_JOBS);
    for (const job of shown) {
      const item = el("div", { class: `job ${job.status}` },
        el("div", {}, el("b", { text: job.label }), `　${STATUS_LABEL[job.status] ?? job.status}`,
          job.engine ? `・${job.engine === "cpp" ? "C++" : "JS"}` : "",
          job.bytes ? `・${(job.bytes / 1048576).toFixed(1)} MB` : ""));
      for (const [index, output] of (job.outputs ?? []).entries()) {
        const open = el("button", { text: "開啟重播", title: output, dataset: { runName: output },
          "aria-label": job.outputs.length > 1 ? `開啟重播 ${index + 1}` : null });
        open.addEventListener("click", async () => {
          try { await this.onOpenRun(output, job.options?.osm ?? null); }
          catch (error) { this.toast(error.message, true); }
        });
        item.append(el("div", {}, open));
      }
      if (job.error) item.append(el("p", { class: "hint", text: job.error }));
      const actions = el("div", { style: "display:flex;gap:4px;margin-top:4px" });
      const toggle = el("button", { text: this.openJob === job.id ? "隱藏紀錄" : "紀錄" });
      toggle.addEventListener("click", () => {
        this.openJob = this.openJob === job.id ? null : job.id;
        this.renderStatus();
        if (this.openJob) this.refreshJob(job.id);
      });
      actions.append(toggle);
      if (job.status === "running") {
        const cancel = el("button", { class: "danger", text: "取消" });
        cancel.addEventListener("click", async () => {
          cancel.disabled = true;
          try { await api(`/jobs/${job.id}/cancel`, {}); await this.poll(); }
          catch (error) { cancel.disabled = false; this.toast(error.message, true); }
        });
        actions.append(cancel);
      }
      if (job.status === "done" && job.options?.originalOsm && !job.options.bounds) {
        const compare = el("button", { text: "沿用位置與需求" });
        compare.addEventListener("click", () => {
          const details = this.editSite(job.options);
          details?.scrollIntoView({ block: "start" });
          details?.querySelector("summary")?.focus({ preventScroll: true });
        });
        actions.append(compare);
      }
      item.append(actions);
      if (this.openJob === job.id) item.append(this.jobDetail = el("pre", { class: "log", text: "讀取中…" }));
      this.jobsHost.append(item);
    }
    if (jobs.length > RECENT_JOBS) {
      const more = el("button", { type: "button", class: "wide", text: this.showAllJobs ? "只顯示最近 3 個" : `顯示全部 ${Math.min(jobs.length, 30)} 個工作` });
      more.addEventListener("click", () => { this.showAllJobs = !this.showAllJobs; this.renderStatus(); });
      this.jobsHost.append(more);
    }
  }

  async refreshJob(id) {
    try {
      const job = await api(`/jobs/${id}`);
      if (this.openJob !== id || !this.jobDetail) return;
      const text = [job.logs?.join("\n"), job.report ? `── 報告 ──\n${job.report}` : ""].filter(Boolean).join("\n");
      const content = text || "（尚無輸出）";
      if (this.jobDetail.textContent !== content) this.jobDetail.textContent = content;
    } catch { /* ignore */ }
  }
}
