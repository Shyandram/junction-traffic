// The 蓋路 screen: a 2D plan-view editor that replaces the 3D stage (the same way the map selection does), with an inspector, the
// pre-run check and the 模擬 button. The scenario file is the only state; compiling and running go through /studio-api/scenarios.
import { createAutosave, DRAFT_KEY, pickRestore, readDraft } from "./builder-autosave.js";
import { createController, EVENT_TOOL_KINDS, GRID_CHOICES, TOOLS } from "./builder-controller.js";
import { EVENT_LABELS } from "./builder-events.js";
import { markersOf } from "./builder-markers.js";
import { GRADES, laneGrades } from "./builder-speeds.js";
import { createTimeline } from "./builder-timeline.js";
import { drawBuilder, readColors } from "./builder-render.js";
import { createHistory } from "./builder-history.js";
import { createInspector } from "./builder-inspector.js";
import { canonical, newScenario } from "./builder-model.js";
import { actionButton, section } from "./builder-fields.js";
import { assumptionRows, createLatest, issueCounts, reportRows, runFailureText, simulateBlocker, summaryText } from "./builder-validate.js";
import { createView } from "./builder-view.js";
import { standardsRows } from "./builder-piece-inspector.js";
import { createPreviewCache, toolBlocker } from "./builder-pieces.js";
import { el } from "./forms.js";

const TOOL_LABELS = { select: "選取", draw: "畫路", junction: "路口", delete: "刪除", entry: "入口", ego: "主車", event: "事件", piece: "交流道" };
const STEPS = ["編譯", "模擬（C++）", "開啟"];
const COMPILE_DELAY_MS = 400;

async function api(path, { method = "GET", body } = {}) {
  const response = await fetch(`/studio-api${path}`, body === undefined ? { method } : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `服務回應 ${response.status}`);
  return data;
}

const newId = () => `builder-${Date.now().toString(36)}`;
const freshScenario = () => newScenario({ id: newId(), name: "未命名場景" });

export function createBuilderPanel(host, { onToggle, onReplay, onComplete, storage = globalThis.localStorage } = {}) {
  let notifyDoc = () => {};
  const history = createHistory(freshScenario(), { onChange: doc => notifyDoc(doc) });
  // interchange pieces (UI-7): previews from the server, the catalog of types, and the parameter forms (loaded once per type)
  let catalog = [];
  const forms = new Map();
  const pieceCache = createPreviewCache({ fetchPreview: body => api("/scenarios/pieces/preview", { method: "POST", body }), onChange: () => afterChange() });
  const getForm = type => {
    if (forms.has(type)) return forms.get(type);
    forms.set(type, null);
    api(`/scenarios/pieces/form/${encodeURIComponent(type)}`).then(answer => { forms.set(type, answer.form); afterChange(); }, () => forms.delete(type));
    return null;
  };
  const controller = createController({ history, view: createView({ scale: 4 }), onChange: () => afterChange(), getReport: () => report, getPieces: () => pieceCache.shapes(history.doc) });
  let open = false, loaded = false, report = null, pending = false, running = false, lastReplay = null, runMessage = "", runError = false, step = -1;
  let compileTimer = null, translucent = true;
  let speeds = null, showSpeeds = true; // lane mean speeds of the newest run (UI-4 colouring): { lanes, doc_hash }
  const latest = createLatest();
  const autosave = createAutosave({ save: doc => api(`/scenarios/${encodeURIComponent(doc.id)}`, { method: "PUT", body: { scenario: doc } }), storage,
    onStatus: status => { saveLabel.textContent = { saved: "已存檔", dirty: "未存檔…", saving: "存檔中…", error: "存檔失敗（草稿留在瀏覽器）" }[status]; saveLabel.dataset.status = status; } });

  // ---- layout ----------------------------------------------------------------------------------------------------
  const toolButtons = new Map(TOOLS.map(tool => [tool, el("button", { type: "button", text: TOOL_LABELS[tool], "aria-label": TOOL_LABELS[tool], "aria-pressed": "false", dataset: { tool },
    onclick: () => { controller.setTool(tool); canvas.focus(); } })]));
  const gridSelect = el("select", { "aria-label": "格線吸附", onchange: () => controller.setGrid(Number(gridSelect.value)) },
    GRID_CHOICES.map(value => el("option", { value, text: value ? `${value} m 格線吸附` : "不吸附格線" })));
  const pieceSelect = el("select", { "aria-label": "交流道型式", hidden: true, onchange: () => controller.setPieceType(pieceSelect.value) });
  const kindSelect = el("select", { "aria-label": "事件種類", hidden: true, onchange: () => controller.setEventKind(kindSelect.value) },
    EVENT_TOOL_KINDS.map(kind => el("option", { value: kind, text: EVENT_LABELS[kind] })));
  const undoButton = actionButton("復原", () => { controller.key({ key: "z", ctrl: true }); canvas.focus(); }, { title: "復原（Ctrl+Z）" });
  const redoButton = actionButton("重做", () => { controller.key({ key: "z", ctrl: true, shift: true }); canvas.focus(); }, { title: "重做（Ctrl+Shift+Z）" });
  const fitButton = actionButton("取景", () => { controller.fit(); canvas.focus(); }, { title: "顯示整個場景" });
  const zoomIn = actionButton("+", () => { controller.key({ key: "+" }); }, { "aria-label": "放大" });
  const zoomOut = actionButton("−", () => { controller.key({ key: "-" }); }, { "aria-label": "縮小" });
  const finishButton = actionButton("完成這條路", () => { controller.finishDrawing(); canvas.focus(); }, { class: "primary", hidden: true });
  const cancelButton = actionButton("取消", () => { controller.key({ key: "Escape" }); canvas.focus(); }, { hidden: true });
  const savedSelect = el("select", { "aria-label": "開啟已存的場景", onchange: () => { if (savedSelect.value) openSaved(savedSelect.value); } });
  const newButton = actionButton("新場景", () => switchTo(freshScenario(), "新場景"));
  const saveLabel = el("span", { class: "bld-save pill muted", role: "status", text: "已存檔" });
  const back = actionButton("回到 3D 重播", () => setOpen(false), { disabled: true });
  const toolbar = el("div", { class: "bld-toolbar", role: "toolbar", "aria-label": "道路建造器工具" },
    el("div", { class: "segmented", role: "group", "aria-label": "工具" }, [...toolButtons.values()]), kindSelect, pieceSelect, gridSelect,
    el("div", { class: "bld-group" }, undoButton, redoButton, fitButton, zoomOut, zoomIn), finishButton, cancelButton,
    el("div", { class: "bld-group bld-right" }, savedSelect, newButton, saveLabel, back));

  const canvas = el("canvas", { class: "bld-canvas", tabindex: "0", role: "application", "aria-label": "道路編輯畫布。畫路工具：點擊加點，雙擊或按 Enter 結束，Esc 取消。方向鍵平移，加減號縮放，Tab 切換選取。" });
  // always takes its row (text or a blank), so the canvas below never moves when a tool greys out mid-drawing
  const toolReasons = el("p", { class: "hint bld-tool-reasons", role: "status", text: "\u00a0" });
  const fadeButton = actionButton("上層半透明", () => { translucent = !translucent; afterChange(); canvas.focus(); }, { class: "bld-fade", "aria-pressed": "true", hidden: true,
    title: "疊層處（例如橫向道路在主線上方）把上層畫成半透明，看得到下面的車道。3D 重播裡用「圖層」的剖開高度。" });
  const message = el("p", { class: "bld-message", role: "status" });
  const confirmText = el("span");
  const confirmBar = el("div", { class: "bld-confirm", role: "alertdialog", "aria-label": "確認刪除", hidden: true }, confirmText,
    actionButton("確定刪除", () => controller.confirmDelete(), { class: "danger" }), actionButton("取消", () => controller.cancelDelete()));
  const legend = el("div", { class: "bld-legend", role: "group", "aria-label": "速度著色圖例", hidden: true });
  const stageWrap = el("div", { class: "bld-stage" }, canvas, message, fadeButton, confirmBar, legend);
  const timelineHost = el("section", { class: "bld-timeline", "aria-label": "時間表" });
  const timeline = createTimeline(timelineHost, { history, controller });
  const inspectorHost = el("div", { class: "bld-inspector", "aria-label": "檢查器", role: "region" });
  const inspector = createInspector(inspectorHost, { history, controller, getReport: () => report, pieces: { cache: pieceCache, catalog: () => catalog, form: getForm } });

  const standardsHost = el("div", { class: "bld-standards-host", dataset: { role: "standards" } });
  const standardsPanel = section("規範檢查", standardsHost);
  standardsPanel.hidden = true;
  const summary = el("p", { class: "bld-summary", role: "status" });
  const issueList = el("ul", { class: "bld-issues", "aria-label": "驗證結果" });
  const assumptionBox = el("details", { class: "bld-assumptions" }, el("summary", { text: "假設值" }), el("ul"));
  const simulate = el("button", { type: "button", class: "primary bld-simulate", text: "模擬", "aria-label": "模擬", onclick: () => runSimulation() });
  const reason = el("p", { class: "hint bld-reason" });
  const steps = el("ol", { class: "region-progress", "aria-label": "模擬進度", hidden: true }, STEPS.map(text => el("li", { text })));
  const runStatus = el("p", { class: "bld-run-status", role: "status" });
  const exportButton = actionButton("匯出套件（zip）", () => exportPackage(), { class: "bld-export", title: "把編譯好的核心套件打成 zip，可用 junction_core_cli 直接執行" });
  const speedButton = actionButton("速度著色", () => { showSpeeds = !showSpeeds; afterChange(); }, { class: "bld-speed-toggle", "aria-pressed": "true", hidden: true,
    title: "依上次執行的每車道平均速度對速限比著色（延用沙盒壅塞圖的配色）" });
  const speedNote = el("p", { class: "hint bld-speed-note", hidden: true });
  const validation = section("檢查與模擬", summary, issueList, assumptionBox, exportButton, speedButton, speedNote);
  // 模擬 stays at the foot of the panel however long the inspector above it is.
  const runBar = el("div", { class: "bld-run" }, simulate, reason, steps, runStatus);
  const side = el("aside", { class: "bld-side", "aria-label": "檢查器與驗證" }, el("h2", { class: "bld-heading", text: "檢查器" }), inspectorHost, standardsPanel, validation, runBar);
  host.append(toolbar, toolReasons, el("div", { class: "bld-body" }, el("div", { class: "bld-main" }, stageWrap, timelineHost), side));

  // ---- canvas ----------------------------------------------------------------------------------------------------
  const ctx = canvas.getContext("2d");
  let colors = null, dirty = true, frame = 0;
  const requestRender = () => { if (!dirty) return; dirty = false; frame = requestAnimationFrame(paint); };
  function paint() {
    frame = 0;
    if (!open) return;
    colors ??= readColors(canvas);
    const { view } = controller.state;
    canvas.dataset.view = JSON.stringify({ cx: view.cx, cy: view.cy, scale: view.scale, width: view.width, height: view.height });
    const ratio = window.devicePixelRatio || 1;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const state = controller.state;
    const grades = speeds && showSpeeds ? laneGrades(history.doc, speeds.lanes) : null;
    if (grades) canvas.dataset.grades = JSON.stringify(grades.map(row => [row.id, row.grade])); else delete canvas.dataset.grades;
    drawBuilder(ctx, { doc: history.doc, view: state.view, colors, selection: state.selection, hover: state.hover, drawing: state.drawing, cursor: state.cursor, tool: state.tool,
      drawingInfo: controller.drawingInfo, report, markers: markersOf(history.doc, report), grades, translucent,
      pieces: pieceCache.shapes(history.doc).map(row => ({ ...row, label: `${catalog.find(c => c.type === pieceOf(row.id)?.template)?.name_zh ?? pieceOf(row.id)?.template} ${row.id}`, fail: pieceCache.preview(row.id)?.standards?.summary?.fail ?? 0 })) });
  }
  const pieceOf = id => history.doc.pieces?.find(piece => piece.id === id);
  const invalidate = () => { dirty = true; requestRender(); };

  const resizeObserver = new ResizeObserver(() => {
    const box = stageWrap.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(box.width * ratio);
    canvas.height = Math.round(box.height * ratio);
    canvas.style.width = `${box.width}px`;
    canvas.style.height = `${box.height}px`;
    controller.resize(box.width, box.height);
    sized = true;
    if (needFit) { needFit = false; controller.fit(); }
  });
  let sized = false, needFit = false;
  resizeObserver.observe(stageWrap);

  const local = event => { const box = canvas.getBoundingClientRect(); return { x: event.clientX - box.left, y: event.clientY - box.top, button: event.button, alt: event.altKey }; };
  canvas.addEventListener("pointerdown", event => {
    if (!event.isPrimary) return;
    canvas.focus();
    canvas.setPointerCapture?.(event.pointerId);
    controller.pointerDown(local(event));
    event.preventDefault();
  });
  canvas.addEventListener("pointermove", event => { if (event.isPrimary) controller.pointerMove(local(event)); });
  canvas.addEventListener("pointerup", event => { if (event.isPrimary) controller.pointerUp(local(event)); });
  canvas.addEventListener("pointercancel", event => { if (event.isPrimary) controller.pointerUp(local(event)); });
  canvas.addEventListener("dblclick", event => controller.doubleClick(local(event)));
  canvas.addEventListener("contextmenu", event => event.preventDefault());
  canvas.addEventListener("wheel", event => { event.preventDefault(); controller.wheel({ ...local(event), deltaY: event.deltaY }); }, { passive: false });
  const keyEvent = event => ({ key: event.key, ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey, alt: event.altKey });
  canvas.addEventListener("keydown", event => { if (controller.key(keyEvent(event))) event.preventDefault(); });
  // Undo, redo, delete and Escape also work when a button next to the canvas has the focus (not while typing in a field).
  host.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.target === canvas || event.target.closest("input, select, textarea")) return;
    if (!(event.ctrlKey || event.metaKey) && !["Delete", "Escape"].includes(event.key)) return;
    if (controller.key(keyEvent(event))) event.preventDefault();
  });

  // ---- document changes ------------------------------------------------------------------------------------------
  function afterChange() {
    for (const [tool, button] of toolButtons) button.setAttribute("aria-pressed", String(controller.state.tool === tool));
    gridSelect.value = String(controller.state.gridM);
    undoButton.disabled = !history.canUndo;
    redoButton.disabled = !history.canRedo;
    undoButton.title = history.undoLabel ? `復原：${history.undoLabel}（Ctrl+Z）` : "復原（Ctrl+Z）";
    redoButton.title = history.redoLabel ? `重做：${history.redoLabel}（Ctrl+Shift+Z）` : "重做（Ctrl+Shift+Z）";
    const drawing = Boolean(controller.state.drawing);
    finishButton.hidden = cancelButton.hidden = !drawing;
    const pendingDelete = controller.state.pendingDelete;
    confirmBar.hidden = !pendingDelete;
    if (pendingDelete) {
      const { extras } = pendingDelete;
      confirmText.textContent = `刪除會連帶移除：${[extras.entries.length && `${extras.entries.length} 個入口`, extras.events.length && `${extras.events.length} 個事件`, extras.ego && "主車"].filter(Boolean).join("、")}。`;
    }
    message.textContent = controller.state.message;
    message.hidden = !controller.state.message;
    kindSelect.hidden = controller.state.tool !== "event";
    kindSelect.value = controller.state.eventKind;
    renderPieceChrome();
    inspector.render();
    timeline.render();
    renderSpeeds();
    renderValidation();
    invalidate();
  }

  // UI-7: tools that do not fit the scene are greyed out with the reason, the type picker, the fade toggle and the standards panel
  function renderPieceChrome() {
    const reasons = [];
    for (const [tool, button] of toolButtons) {
      const blocked = tool === "select" || tool === "delete" ? null : toolBlocker(history.doc, tool);
      button.disabled = blocked !== null;
      button.setAttribute("aria-disabled", String(blocked !== null));
      button.title = blocked ?? "";
      if (blocked && !reasons.includes(blocked)) reasons.push(blocked);
    }
    toolReasons.textContent = reasons.length ? reasons.map(text => `灰掉的工具：${text}`).join(" ") : "\u00a0";
    toolReasons.dataset.empty = String(!reasons.length);
    pieceSelect.hidden = controller.state.tool !== "piece";
    if (!pieceSelect.childElementCount && catalog.length) pieceSelect.replaceChildren(...catalog.map(row => el("option", { value: row.type, text: row.name_zh })));
    pieceSelect.value = controller.state.pieceType;
    const pieces = history.doc.pieces ?? [];
    fadeButton.hidden = !pieces.length;
    fadeButton.setAttribute("aria-pressed", String(translucent));
    standardsPanel.hidden = !pieces.length;
    if (pieces.length) {
      const row = pieceCache.get(pieces[0].id);
      const key = JSON.stringify([pieces[0].id, row?.good?.standards?.summary, row?.good?.standards?.rows?.length, row?.loading, row?.error]);
      if (standardsHost.dataset.key !== key) {
        standardsHost.dataset.key = key;
        const title = el("p", { class: "mono" }, `${catalog.find(c => c.type === pieces[0].template)?.name_zh ?? pieces[0].template}（${pieces[0].id}）`);
        standardsRows(standardsHost, row?.good?.standards ?? null);
        if (!row?.good && row?.loading) standardsHost.replaceChildren(el("p", { class: "hint", text: "正在檢查規範…" }));
        if (row?.error) standardsHost.prepend(el("p", { class: "bld-standards-red", text: row.error }));
        standardsHost.prepend(title);
      }
    }
  }

  let lastDoc = history.doc;

  function onDocChanged(doc) {
    if (doc === lastDoc) return;
    lastDoc = doc;
    // A fresh empty canvas is not worth a file: it would only add an empty scenario to the list.
    if (!doc.nodes.length && !history.canUndo) { try { storage?.removeItem(DRAFT_KEY); } catch { /* storage may be blocked */ } } else autosave.schedule(doc);
    pieceCache.sync(doc.pieces ?? []);
    controller.refresh();
    scheduleCompile();
  }
  notifyDoc = onDocChanged;

  // ---- validation ------------------------------------------------------------------------------------------------
  const isEmpty = () => history.doc.roads.length === 0 && !history.doc.pieces?.length;
  function scheduleCompile() {
    pending = true;
    if (compileTimer !== null) clearTimeout(compileTimer);
    compileTimer = setTimeout(runCompile, COMPILE_DELAY_MS);
    renderValidation();
  }
  async function runCompile() {
    compileTimer = null;
    const token = latest.next();
    if (isEmpty()) { report = null; pending = false; afterChange(); return; }
    try {
      const answer = await api("/scenarios/compile", { method: "POST", body: { scenario: history.doc } });
      if (!latest.isLatest(token)) return;
      report = answer.report;
    } catch (error) {
      if (!latest.isLatest(token)) return;
      report = null;
      runMessage = `檢查失敗：${error.message}`;
      runError = true;
    }
    pending = false;
    afterChange();
  }

  function renderValidation() {
    const blocker = simulateBlocker({ report, pending, running, serverOk: true, empty: isEmpty() });
    summary.textContent = summaryText(report, { pending, empty: isEmpty() });
    simulate.disabled = blocker !== null;
    exportButton.disabled = isEmpty() || pending || !report || report.summary?.block > 0;
    simulate.setAttribute("aria-disabled", String(blocker !== null));
    reason.textContent = blocker ?? "";
    reason.hidden = blocker === null;
    const rows = reportRows(report);
    issueList.replaceChildren(...rows.map(row => {
      const item = el("li", { class: `bld-issue-${row.level}` }, el("strong", { text: `${row.label} ` }), row.text);
      if (row.node) item.append(" ", actionButton("看節點", () => { controller.select({ type: "node", id: row.node }); }, { "aria-label": `選取節點 ${row.node}` }));
      return item;
    }));
    issueList.hidden = !rows.length;
    const assumptions = assumptionRows(report);
    assumptionBox.hidden = !assumptions.length;
    assumptionBox.querySelector("summary").textContent = `假設值（${assumptions.length}）`;
    assumptionBox.querySelector("ul").replaceChildren(...assumptions.map(row => el("li", {}, el("span", { class: "bld-badge", text: row.status }), ` ${row.text}`)));
    runStatus.textContent = runMessage;
    runStatus.classList.toggle("bld-run-error", runError);
    steps.hidden = step < 0;
    [...steps.children].forEach((item, i) => { item.classList.toggle("done", i < step); if (i === step) item.setAttribute("aria-current", "step"); else item.removeAttribute("aria-current"); });
    back.disabled = !lastReplay;
    const counts = issueCounts(report);
    summary.dataset.block = String(counts.block);
  }

  // ---- speed colouring (UI-4) ------------------------------------------------------------------------------------
  async function loadSpeeds() {
    const id = history.doc.id;
    try {
      const answer = await api(`/scenarios/${encodeURIComponent(id)}/speeds`);
      if (history.doc.id !== id) return;
      speeds = { lanes: answer.lanes, replay: answer.replay, doc_hash: canonical(history.doc) };
    } catch { if (history.doc.id === id) speeds = null; }
    afterChange();
  }
  function renderSpeeds() {
    const has = Boolean(speeds);
    speedButton.hidden = !has;
    speedButton.setAttribute("aria-pressed", String(showSpeeds));
    const stale = has && speeds.doc_hash !== canonical(history.doc);
    speedNote.hidden = !has || !showSpeeds;
    speedNote.textContent = has ? `著色來自上次執行：每車道平均速度 ÷ 速限。未設速限的道路用 13.89 m/s（假設）。灰色＝沒有車。${stale ? "場景改過之後沒有重跑，顏色可能對不上。" : ""}` : "";
    legend.hidden = !(has && showSpeeds);
    if (!legend.hidden && !legend.childElementCount) {
      legend.append(...["free", "slow", "jam", "none"].map(grade => el("span", { class: "bld-legend-item" }, el("i", { style: `background:rgba(${GRADES[grade].rgba.slice(0, 3).map(v => Math.round(v * 255)).join(",")},${GRADES[grade].rgba[3]})` }), GRADES[grade].label)));
    }
  }

  async function exportPackage() {
    runError = false;
    try {
      await autosave.flush();
      const response = await fetch("/studio-api/scenarios/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ scenario: history.doc }) });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error ?? `服務回應 ${response.status}`);
      }
      const blob = await response.blob();
      const link = el("a", { href: URL.createObjectURL(blob), download: `${history.doc.id}-package.zip`, hidden: true });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
      runMessage = `已匯出 ${history.doc.id}-package.zip（核心套件；用 junction_core_cli 解壓縮後直接執行）。`;
    } catch (error) { runError = true; runMessage = `匯出失敗：${error.message}`; }
    afterChange();
  }

  // ---- run -------------------------------------------------------------------------------------------------------
  async function runSimulation() {
    if (simulateBlocker({ report, pending, running, serverOk: true, empty: isEmpty() })) return;
    running = true; runError = false; runMessage = ""; step = 0;
    renderValidation();
    try {
      await autosave.flush();
      step = 1;
      renderValidation();
      const answer = await api("/scenarios/run", { method: "POST", body: { scenario: history.doc } });
      if (answer.report) report = answer.report;
      const failure = runFailureText(answer);
      if (failure) { runError = true; runMessage = failure; step = -1; return; }
      step = 2;
      renderValidation();
      lastReplay = answer.run.replay;
      await loadSpeeds();
      const source = await onReplay(answer.run.replay);
      if (!source) { runError = true; runMessage = "模擬完成，但無法開啟重播。可在「已存的執行結果」中開啟。"; return; }
      runMessage = `模擬完成（C++ 核心，${answer.run.seconds?.toFixed?.(1) ?? "?"} s）。「回到編輯」可繼續修改。`;
      setOpen(false);
      onComplete?.(runMessage);
    } catch (error) {
      runError = true; runMessage = `模擬失敗：${error.message}`; step = -1;
    } finally {
      running = false;
      afterChange();
    }
  }

  // ---- loading and saving ----------------------------------------------------------------------------------------
  function switchTo(doc, text) {
    history.reset(doc);
    lastDoc = history.doc;
    controller.select(null);
    controller.setTool("select");
    report = null; pending = false; runMessage = text ? `已開啟：${text}` : ""; runError = false; step = -1; speeds = null;
    if (doc.nodes.length) { if (sized) controller.fit(); else needFit = true; }
    afterChange();
  }

  async function refreshSaved() {
    try {
      const { scenarios } = await api("/scenarios");
      savedSelect.replaceChildren(el("option", { value: "", text: "開啟已存的場景…" }), ...scenarios.map(row => el("option", { value: row.id, text: `${row.name}（${row.id}）` })));
      return scenarios;
    } catch { return []; }
  }

  async function openSaved(id) {
    try {
      const { scenario, last_run: lastRun } = await api(`/scenarios/${encodeURIComponent(id)}`);
      switchTo(scenario, scenario.name ?? id);
      if (lastRun?.replay) { lastReplay = lastRun.replay; loadSpeeds(); }
    } catch (error) { runError = true; runMessage = `無法開啟：${error.message}`; afterChange(); }
    savedSelect.value = "";
  }

  // On first open: an unsent draft wins, then the newest saved scenario, otherwise an empty canvas.
  async function restore() {
    const scenarios = await refreshSaved();
    const draft = readDraft(storage);
    let saved = null, savedRun = null;
    if (!draft && scenarios.length) saved = await api(`/scenarios/${encodeURIComponent(scenarios[0].id)}`).then(row => { savedRun = row.last_run; return row.scenario; }, () => null);
    const pick = pickRestore({ draft, saved });
    if (pick.doc && pick.doc.format === history.doc.format) {
      switchTo(pick.doc, pick.source === "draft" ? "尚未存檔的草稿" : pick.doc.name);
      if (pick.source !== "draft" && savedRun?.replay) { lastReplay = savedRun.replay; loadSpeeds(); }
    } else afterChange();
  }

  // Opens a saved scenario in the editor (the 情境 tab's 先設定). The first open must not also run the usual restore, which would
  // replace what was asked for.
  async function openScenario(id) {
    if (!loaded) { loaded = true; await refreshSaved(); }
    setOpen(true);
    await openSaved(id);
  }

  function setOpen(value) {
    if (value === open) return;
    open = value;
    host.hidden = !open;
    onToggle?.(open);
    if (open) {
      if (!catalog.length) api("/scenarios/pieces").then(answer => { catalog = answer.pieces; afterChange(); }, () => {});
      if (!loaded) { loaded = true; restore(); }
      afterChange();
      canvas.focus();
    } else {
      autosave.flush();
      controller.finishDrawing?.();
    }
  }
  host.hidden = true;
  document.addEventListener("visibilitychange", () => { if (document.hidden && open) autosave.flush(); });

  return { isOpen: () => open, setOpen, openScenario, hasContent: () => !isEmpty(), get doc() { return history.doc; }, get controller() { return controller; }, get history() { return history; },
    DRAFT_KEY, refreshSaved };
}
