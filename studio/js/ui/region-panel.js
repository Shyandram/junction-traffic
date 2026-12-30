import { hasGeographicBounds, REGION_WARNING_M, regionSize } from "../region-bounds.js";
import { regionRules } from "../region-rules.js";
import { resolveVehicleMix } from "../vehicle-mix.js";
import { el } from "./forms.js";
import { createRegionMap } from "./region-map.js";
import { diagnosticText, drivingSideNote } from "./site-preview.js";

// The width at which the region map turns its side panel into a bottom sheet (the CSS uses the same).
const NARROW_REGION = "(max-width: 1080px)";
import { trustBadge } from "./trust.js";

const STORAGE_KEY = "junction-studio.region-bounds";
const ENGINE = { cpp: "C++", js: "JS" };
const STEPS = ["下載", "產生場景", "模擬", "開啟"];
const TRAFFIC_KEYS = ["trafficProfile", "demand", "vehiclesPerHour", "motorcyclePercent", "pedestrians", "pedestrianRules", "durationSeconds", "drivingSide", "seed", "startTime", "timeZone"];
const metres = new Intl.NumberFormat("zh-Hant", { maximumFractionDigits: 0 });
const button = (text, attributes = {}) => el("button", { type: "button", text, "aria-label": text, ...attributes });

async function api(path, body) {
  const response = await fetch(`/studio-api${path}`, body === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `服務回應 ${response.status}`);
  return data;
}

function restoreBounds() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return hasGeographicBounds(saved) ? saved : null;
  } catch { return null; }
}

function nextWeekdayMorning() {
  const day = new Date();
  day.setHours(8, 0, 0, 0);
  do {
    day.setDate(day.getDate() + 1);
  } while (day.getDay() === 0 || day.getDay() === 6);
  const date = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(part => String(part).padStart(2, "0")).join("-");
  return `${date}T08:00`;
}

function trafficInput(option) {
  if (option.key === "startTime") {
    return el("input", { type: "datetime-local", required: true, value: nextWeekdayMorning() });
  }
  if (option.key === "timeZone") {
    return el("input", { type: "text", required: true, value: Intl.DateTimeFormat().resolvedOptions().timeZone,
      placeholder: option.hint, spellcheck: "false", maxlength: 80 });
  }
  if (option.type === "enum") {
    const select = el("select", {}, option.values.filter(Boolean).map(value =>
      el("option", { value, text: option.labels[value] })));
    select.value = { trafficProfile: "mixed", drivingSide: "right" }[option.key] ?? option.default;
    return select;
  }
  return el("input", { type: "number", min: option.min, max: option.max, step: 1, value: option.default ?? "",
    placeholder: option.key === "durationSeconds" ? "自動（車流量模式 600 秒）" : option.key === "motorcyclePercent" ? "依地點預設" : "案例預設" });
}

export function createRegionPanel(host, { entry, onToggle, onReplay, onComplete }) {
  const narrow = window.matchMedia(NARROW_REGION);
  const search = el("input", { type: "search", placeholder: "城市或地點…", "aria-label": "城市或地點", required: true,
    maxlength: 200, autocomplete: "off" });
  const submit = button("搜尋", { type: "submit" });
  const results = el("ul", { class: "region-results", "aria-label": "地點搜尋結果", hidden: true });
  const searchStatus = el("p", { class: "region-search-status hint", role: "status", hidden: true });
  const searchForm = el("form", { class: "region-search", "aria-label": "地點搜尋" },
    el("div", { class: "region-search-row" }, search, submit), searchStatus, results);
  const pan = button("平移", { "aria-pressed": "true" });
  const select = button("框選", { "aria-pressed": "false" });
  const clear = button("清除框選", { disabled: true });
  const back = button("回到模擬");
  const tools = el("div", { class: "region-tools" },
    el("div", { class: "segmented", role: "group", "aria-label": "地圖工具" }, pan, select), clear, back);
  const zoomIn = button("+", { "aria-label": "放大地圖" });
  const zoomOut = button("−", { "aria-label": "縮小地圖" });
  const credits = el("a", { href: "https://www.openstreetmap.org/copyright", target: "_blank", rel: "noopener",
    text: "© OpenStreetMap contributors" });
  const footer = el("div", { class: "region-map-footer" }, zoomIn, zoomOut, credits);
  const map = createRegionMap({ onSelection: changeSelection, onZoom: (zoom, max) => {
    zoomIn.disabled = zoom === max;
    zoomOut.disabled = zoom === 0;
  } });

  const grip = button("展開選取範圍", { class: "region-sheet-grip", "aria-expanded": "false", "aria-controls": "region-selection-detail" });
  const dimensions = el("div", { class: "region-dimensions", text: "尚未框選" });
  const area = el("div", { class: "region-area mono", hidden: true });
  const sizeWarning = el("p", { class: "region-size-warning hint", hidden: true });
  const announce = el("p", { class: "region-visually-hidden", role: "status" });
  // Plain next-step text: the drag instructions used to be visually hidden, so a first-time user did not know 框選 comes first.
  const howto = el("p", { class: "region-howto hint" });
  const restore = button("回到原框選", { hidden: true });
  const previewButton = button("預覽路網", { disabled: true });
  const start = button("開始模擬", { class: "primary region-start", disabled: true });
  const inputs = TRAFFIC_KEYS.map(key => {
    const option = entry.options.find(row => row.key === key);
    return [option, trafficInput(option)];
  });
  // The share a run will use and where it comes from, shown before the run (the box below stays empty = use this default).
  const mixHint = el("p", { class: "hint region-mix-hint", dataset: { motorcycleMix: "" } });
  const mixInput = inputs.find(([option]) => option.key === "motorcyclePercent")[1];
  // One line on where the vehicle volume comes from, known after a preview.
  const demandHint = el("p", { class: "hint", dataset: { demandSource: "" } });
  const fields = el("fieldset", {}, inputs.flatMap(([option, input]) => [
    el("label", { class: "field" }, el("span", { text: option.label }), input), ...(input === mixInput ? [mixHint] : []),
    ...(option.key === "demand" ? [demandHint] : [])]));
  const settingsForm = el("form", { onsubmit: event => event.preventDefault() }, fields);
  // Off by default. On: the 20 km limit, the C++ core only, and the server checks the region has a motorway or trunk.
  const freewayBox = el("input", { type: "checkbox" });
  const freewayRow = el("label", { class: "region-freeway" }, freewayBox, el("span", { text: regionRules(true).label }));
  const settings = el("details", { class: "region-settings" }, el("summary", { text: "交通設定（車流量、機車比例、時間長度）" }), settingsForm);
  const stepLabels = STEPS.map(text => el("li", { text }));
  const progress = el("ol", { class: "region-progress", "aria-label": "模擬進度", hidden: true }, stepLabels);
  const status = el("p", { class: "region-status hint", role: "status", hidden: true });
  const diagnoses = el("details", { class: "site-preview-diagnostics", hidden: true }, el("summary", { text: "診斷" }), el("ul"));
  const details = el("div", { class: "region-selection-detail", id: "region-selection-detail" },
    howto, sizeWarning, freewayRow, settings, previewButton, progress, status, diagnoses);
  const card = el("section", { class: "region-selection card", "aria-labelledby": "region-selection-heading" }, grip,
    el("h2", { text: "選取範圍", id: "region-selection-heading" }),
    el("div", { class: "region-measurement" }, dimensions, area, restore, trustBadge()), details, start, announce);
  host.append(map.element, searchForm, tools, card, footer,
    el("p", { class: "region-visually-hidden", id: "region-map-keys",
      text: "方向鍵平移，＋和－縮放。框選時可拖曳畫框，或按 Enter 定錨、用方向鍵移動、再按 Enter 完成。按 Escape 取消。四個角可用方向鍵調整。" }));

  let bounds = restoreBounds(), open = false, fitted = false, expanded = false;
  let snapshot = null, preview = null, busy = false, mode = "pan";
  let searchVersion = 0, previousBounds = null;

  function message(node, text, error = false) {
    if (node.textContent !== text) node.textContent = text;
    node.classList.toggle("region-error", error);
    node.hidden = !text;
  }

  function setExpanded(value) {
    expanded = value;
    if (!expanded && narrow.matches && details.contains(document.activeElement)) grip.focus();
    details.hidden = narrow.matches && !expanded;
    grip.setAttribute("aria-expanded", String(expanded));
    grip.setAttribute("aria-label", expanded ? "收合選取範圍" : "展開選取範圍");
  }

  function setMode(value) {
    mode = value;
    map.setMode(value);
    pan.setAttribute("aria-pressed", String(value === "pan"));
    select.setAttribute("aria-pressed", String(value === "select"));
  }

  function updateMix() {
    const origin = hasGeographicBounds(bounds) ? { lat: (bounds.minlat + bounds.maxlat) / 2, lon: (bounds.minlon + bounds.maxlon) / 2 } : null;
    const explicit = mixInput.value === "" || !Number.isFinite(mixInput.valueAsNumber) ? undefined : mixInput.valueAsNumber;
    const mix = resolveVehicleMix({ explicit, origin });
    mixHint.textContent = origin || explicit !== undefined ? mix.text : "機車比例：框選範圍後，這裡會顯示依地點的預設。";
    mixHint.title = mix.detail ?? "";
  }

  function updateSize() {
    updateMix();
    const valid = hasGeographicBounds(bounds);
    const size = valid ? regionSize(bounds) : null;
    const rules = regionRules(freewayBox.checked);
    const tooLarge = size && size.longest > rules.limit;
    const caution = size && size.longest > REGION_WARNING_M;
    const usable = size && !tooLarge;
    restore.hidden = !previousBounds;
    dimensions.textContent = size ? `${metres.format(size.width)} m × ${metres.format(size.height)} m` :
      bounds ? "範圍跨越日期變更線" : "尚未框選";
    if (previousBounds) dimensions.textContent = "請重新框選";
    area.hidden = !size;
    area.textContent = size ? `${size.area.toFixed(size.area < 0.01 ? 4 : 2)} km²${tooLarge ? rules.areaSuffix : caution ? "・單邊超過 1.5 km" : ""}` : "";
    area.classList.toggle("region-error", Boolean(tooLarge));
    area.classList.toggle("region-warn", Boolean(caution && !tooLarge));
    message(sizeWarning, tooLarge ? rules.sizeText :
      caution ? "單邊超過 1.5 公里，產生場景與模擬可能需要較長時間。" : "", Boolean(tooLarge));
    clear.disabled = busy || !bounds;
    select.disabled = busy;
    previewButton.disabled = busy || !usable;
    start.disabled = previewButton.disabled || preview?.canRun === false;
    howto.textContent = !bounds ? "怎麼開始：① 在上方搜尋地點，或拖曳、縮放地圖找到街區。② 按「框選」，在地圖上拖曳畫出範圍（寬高 3 公里內）。③ 按「開始模擬」。" :
      tooLarge ? "" : usable ? "範圍可以用。可先按「預覽路網」檢查道路，要改車流量請展開「交通設定」，然後按「開始模擬」。" : "";
    if (previousBounds) howto.textContent = "拖曳畫出新範圍，或回到原框選。";
    const reason = previousBounds ? howto.textContent : busy ? "正在處理，請稍候。" : !bounds ? "請先按「框選」，在地圖上畫出範圍。" : tooLarge ? "範圍太大，請縮小框選。" : "";
    previewButton.title = reason;
    start.title = reason || (preview?.canRun === false ? "預覽有阻塞診斷，請先處理。" : "");
  }

  function showDiagnostics(data) {
    const priority = issue => issue.level === "blocking" ? 2 : Number(issue.code === "turn_condition_always_active");
    const issues = (data?.diagnostics ?? []).toSorted((a, b) => priority(b) - priority(a));
    diagnoses.hidden = !issues.length;
    diagnoses.open = issues.some(issue => priority(issue) > 0);
    diagnoses.querySelector("summary").textContent = `診斷（${issues.length} 項）`;
    diagnoses.querySelector("ul").replaceChildren(...issues.map(issue =>
      el("li", { text: diagnosticText(issue), dataset: { level: issue.level } })));
  }

  function invalidate() {
    preview = null;
    map.showPreview(null);
    showDiagnostics(null);
    demandHint.textContent = "";
    progress.hidden = true;
    message(status, "");
    updateSize();
  }

  function changeSelection(value) {
    previousBounds = null;
    bounds = value;
    snapshot = null;
    try {
      if (hasGeographicBounds(value)) localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
      else localStorage.removeItem(STORAGE_KEY);
    } catch { /* The selection still works when storage is unavailable. */ }
    invalidate();
    announce.textContent = value ? `${dimensions.textContent} ${area.textContent}` : "已清除框選範圍。";
  }

  function padding() {
    const { width, height } = host.getBoundingClientRect();
    return narrow.matches ? { top: Math.min(120, height / 4), right: 24,
      bottom: Math.min(card.offsetHeight + 58, height * 0.45), left: 24 } :
      { top: Math.min(90, height / 4), right: Math.min(card.offsetWidth + 28, width * 0.4), bottom: 56, left: 30 };
  }

  function setOpen(value) {
    if (open === value) return;
    if (!value) resetSearch();
    open = value;
    onToggle(value);
    host.hidden = !value;
    map.setActive(value);
    if (value) {
      setMode(mode);
      if (!fitted && hasGeographicBounds(bounds)) map.focusPlace({ bounds }, padding());
      fitted = true;
      map.element.focus({ preventScroll: true });
    }
  }

  function resetSearch() {
    searchVersion++;
    submit.disabled = false;
    results.hidden = true;
    results.replaceChildren();
    message(searchStatus, "");
  }

  function focusPlace(place) {
    resetSearch();
    search.value = place.label;
    map.focusPlace(place, padding());
    announce.textContent = `已移到 ${place.label}`;
    map.element.focus({ preventScroll: true });
  }

  // A search result locates the view. Only drawing a new box replaces a saved selection.
  function openPlace(place) {
    if (busy) return "框選地圖正在處理上一個工作，完成後請再試。";
    setOpen(true);
    if (bounds) {
      previousBounds = bounds;
      bounds = null;
      map.setBounds(null);
      invalidate();
    }
    setMode("select");
    focusPlace(place);
    announce.textContent = `已移到 ${place.label}，請拖曳框選範圍。`;
  }
  restore.addEventListener("click", () => {
    bounds = previousBounds;
    previousBounds = null;
    resetSearch();
    search.value = "";
    map.setBounds(bounds);
    updateSize();
    if (hasGeographicBounds(bounds)) map.focusPlace({ bounds }, padding());
    map.element.focus({ preventScroll: true });
  });

  search.addEventListener("input", resetSearch);
  searchForm.addEventListener("submit", async event => {
    event.preventDefault();
    const q = search.value.trim();
    if (!q || submit.disabled) return;
    resetSearch();
    const version = searchVersion;
    submit.disabled = true;
    message(searchStatus, "搜尋中…");
    try {
      const data = await api("/geocode", { q });
      if (version !== searchVersion) return;
      results.replaceChildren(...data.results.map(place => el("li", {}, button(place.label, { onclick: () => focusPlace(place) }))));
      results.hidden = !data.results.length;
      message(searchStatus, data.results.length ? `找到 ${data.results.length} 個地點。` : "找不到符合的地點。");
    } catch (error) {
      if (version === searchVersion) message(searchStatus, error.message, true);
    } finally {
      if (version === searchVersion) submit.disabled = false;
    }
  });

  function trafficSettings() {
    return Object.fromEntries(inputs.filter(([, input]) => input.value !== "").map(([option, input]) =>
      [option.key, option.type === "integer" ? input.valueAsNumber : input.value]));
  }

  function showStep(step, engine) {
    progress.hidden = false;
    stepLabels.forEach((node, index) => {
      node.classList.toggle("done", index < step);
      if (index === step) node.setAttribute("aria-current", "step");
      else node.removeAttribute("aria-current");
    });
    stepLabels[2].textContent = ENGINE[engine] ? `模擬（${ENGINE[engine]}）` : STEPS[2];
    message(status, `${stepLabels[step].textContent}中…`);
  }

  async function execute(run) {
    if ((run ? start : previewButton).disabled) return;
    if (narrow.matches) setExpanded(true);
    const values = { ...trafficSettings(), bounds, ...regionRules(freewayBox.checked).request };
    // An input inside closed details cannot receive the browser's validation focus.
    if (!settingsForm.checkValidity()) {
      settings.open = true;
      settingsForm.reportValidity();
      return;
    }
    const restoreMode = mode;
    busy = fields.disabled = freewayBox.disabled = true;
    setMode("pan");
    updateSize();
    if (!run) progress.hidden = true;
    try {
      if (!snapshot) {
        if (run) showStep(0);
        else message(status, "下載 OpenStreetMap 快照中…");
        const download = await api("/osm/fetch", { bounds, ...(values.freeway && { freeway: true }) });
        snapshot = download.path;
      }
      if (!run || !preview) {
        message(status, "編譯道路與路線中…");
        preview = await api("/site/preview", { ...values, osm: snapshot });
        map.showPreview(preview);
        showDiagnostics(preview);
        demandHint.textContent = preview.traffic?.demand?.text ?? "";
      }
      if (!preview.canRun) {
        progress.hidden = true;
        message(status, "請查看診斷並調整範圍或交通設定。", true);
        return;
      }
      if (!run) {
        message(status, `預覽完成，找到 ${preview.routes.length} 條可通行路線，模擬 ${preview.traffic.durationSeconds} 秒。${preview.traffic.demand?.text ?? ""}${preview.traffic.motorcycleMix?.text ?? ""}${drivingSideNote(preview.diagnostics)}`);
        return;
      }
      showStep(1);
      let job = await api("/site/import", { previewToken: preview.previewToken });
      while (job.endedAt === null) {
        if (job.engine) showStep(2, job.engine);
        await new Promise(resolve => setTimeout(resolve, 600));
        job = await api(`/jobs/${encodeURIComponent(job.id)}`);
      }
      if (job.status !== "done" || !job.outputs.length) throw new Error(job.error ?? "模擬未完成。");
      showStep(3, job.engine);
      const source = await onReplay(job.outputs[0], job.options.osm, job.engine);
      if (!source) throw new Error("無法開啟重播。可在已存的執行結果中重試。");
      const approximated = preview.diagnostics.filter(issue => issue.code === "turn_condition_always_active").length;
      const warning = approximated ? `${approximated} 項轉向限制因時段無法解析，已全時段套用。` : "";
      const used = preview.traffic?.motorcycleMix?.text;
      const demand = preview.traffic?.demand;
      const complete = `匯入完成，使用 ${ENGINE[job.engine]} 核心。${used ? `${used}。` : ""}${demand ? `${demand.text}重播從第 ${demand.warmup_s} 秒（暖身後）開始。` : ""}${warning}${drivingSideNote(preview.diagnostics)}`;
      stepLabels.at(-1).classList.add("done");
      stepLabels.at(-1).removeAttribute("aria-current");
      message(status, complete);
      setOpen(false);
      onComplete(complete);
    } catch (error) {
      snapshot = null;
      preview = null;
      message(status, error.message, true);
      if (narrow.matches) setExpanded(true);
    } finally {
      busy = fields.disabled = freewayBox.disabled = false;
      setMode(restoreMode);
      updateSize();
    }
  }

  let swipe = null;
  let swiped = false;
  grip.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary) return;
    swiped = false;
    swipe = { id: event.pointerId, start: event.clientY };
  });
  document.addEventListener("pointerup", event => {
    if (event.pointerId !== swipe?.id) return;
    const distance = event.clientY - swipe.start;
    swipe = null;
    if (Math.abs(distance) < 20) return;
    swiped = true;
    setExpanded(distance < 0);
  }, true);
  document.addEventListener("pointercancel", event => { if (event.pointerId === swipe?.id) swipe = null; }, true);
  grip.addEventListener("click", event => { if (!swiped || event.detail === 0) setExpanded(!expanded); });
  narrow.addEventListener("change", () => setExpanded(expanded));
  zoomIn.addEventListener("click", () => map.setZoom(1));
  zoomOut.addEventListener("click", () => map.setZoom(-1));
  pan.addEventListener("click", () => { setMode("pan"); map.element.focus(); });
  select.addEventListener("click", () => { setMode("select"); map.element.focus(); });
  clear.addEventListener("click", () => { map.clear(); map.element.focus(); });
  back.addEventListener("click", () => setOpen(false));
  previewButton.addEventListener("click", () => execute(false));
  start.addEventListener("click", () => execute(true));
  settingsForm.addEventListener("input", invalidate);
  freewayBox.addEventListener("change", () => { snapshot = null; invalidate(); });
  map.setBounds(bounds);
  setExpanded(false);
  updateSize();

  return { isOpen: () => open, setOpen, openPlace };
}
