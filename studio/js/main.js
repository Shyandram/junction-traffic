// Junction Studio: one screen to run sandbox scenes, replay core runs, drive the live core and tune the view.
import { bindCameraControls } from "./render/camera.js";
import { drivingFocus, drivingPath, isDrivingView } from "./render/driving-view.js";
import { Renderer, STATE_COLORS, TYPE_COLORS, agentState } from "./render/renderer.js";
import { walkLinkPath } from "./render/scene-builder.js";
import { COMPONENT_STATES, EFFECT_LABELS, EVENT_COLORS, INCIDENT_KINDS, OBJECT_KINDS, PATCH_KINDS, RAIL_PHASES, RIDER_ROLES, SENSOR_STATUS, SEVERITY,
  FAILURE_STATES, VISIBILITY_STATUS, WAIT_LABELS, measurementPoints, observedRefugeState, resolveEventFocus } from "./sources/common.js";
import { LiveSource } from "./sources/live.js";
import { RIDER_OUTCOMES } from "./sources/common.js";
// Behaviors of a separated rider (sandbox) shown in the inspector.
const RIDER_BEHAVIORS = { airborne: "空中", sliding: "倒地滑行", lying: "倒地" };
import { openReplayFile, openReplayUrl } from "./sources/replay.js";
import { openSandbox } from "./sources/sandbox.js";
import { mountCoreNotice, renderCoreSettingsNotice } from "./ui/core-notice.js";
import { variantLabel, variantTitle } from "./render/models.js";
import { COMMON_SETTINGS, SCENARIOS, settingsFor } from "../sandbox/scenarios.js";
import { CorePanel } from "./ui/core-panel.js";
import { ComparisonPanel } from "./ui/comparison-panel.js";
import { ExperimentPanel } from "./ui/experiment-panel.js";
import { LibraryPanel } from "./ui/library-panel.js";
import { DATA as LIBRARY_DATA, LIBRARY } from "../../library/index.js";
import { ExperimentResults } from "./ui/experiment-results.js";
import { MechanicsPanel } from "./ui/mechanics-panel.js";
import { EventTimeline } from "./ui/event-timeline.js";
import { ScenarioLibrary } from "./ui/scenario-library.js";
import { createRegionPanel } from "./ui/region-panel.js";
import { TimelineMarkers } from "./ui/timeline-markers.js";
import { TrafficTools } from "./ui/traffic-tools.js";
import { runDisplayTitle, runOptionLabel, runTime, runTitle } from "./ui/run-label.js";
import { readableCrossing, readableSignalGroup } from "./ui/readable-ids.js";
import { initWorkspaceLayout } from "./ui/workspace-layout.js";
import { buildForm, el } from "./ui/forms.js";
import { loadScenery, originOf } from "./scenery/osm-scenery.js";
import { createMapHome } from "./ui/map-home.js";
import { mountHowto } from "./ui/howto.js";
import { CONDITIONS } from "../../physics/weather.js";
import { blockServerRequests, isStaticSite } from "./static-mode.js";
import { RECORDING_ID_PREFIX, RECORDING_TAG, STATIC_HOWTO_STEPS, adjustStartPage, hideServerScreens, isRecordingId, loadRecordings, mountEngineNote, mountMechanicsButton,
  recordingEntry, recordingUrl } from "./ui/static-site.js";

const $ = selector => document.querySelector(selector);
// The static site (GitHub Pages): no server behind the page. Requests for server paths fail at once instead of leaving the page.
const staticSite = isStaticSite();
if (staticSite) blockServerRequests();
const staticUi = { engineNote: null, mechanics: null, recordings: new Map() };
const STORAGE = "junction-studio-display";
const STATE_LABELS = { moving: "行駛", stopped: "停等", swerve: "閃避", yield: "讓行", pass: "會車", collided: "事故", parked: "臨停", lane_change: "換道",
  physics: "物理接管", held: "事故管制等待" };
const TYPE_LABELS = { car: "汽車", motorcycle: "機車", bicycle: "自行車", pedestrian: "行人", heavy_vehicle: "大型車", bus: "公車",
  articulated_vehicle: "聯結車", obstacle: "障礙物", generic: "其他" };
// A library variant shows its own label (計程車, 市區公車, ...); class mode and non-sandbox sources keep the type label.
const typeLabel = (agent, fallback) => variantLabel(agent.variant) ?? TYPE_LABELS[agent.type] ?? fallback;
const CAMERA_KEYS = ["orbit", "top", "follow", "ego", "assist", "surround"];
const DRIVING_LABELS = { assist: "駕駛輔助", surround: "環景俯視" };
const PATH_LABELS = { route: "規劃路徑", lane: "車道引導", movement: "路口引導" };
const ROLE_LABELS = { tow_truck: "拖吊車", police: "警車", fire: "消防車", ambulance: "救護車" };
const ZONES = [["front", "前"], ["rear", "後"], ["left", "左"], ["right", "右"]];
const PROFILE_BASIS = { survey: "實測", design: "設計", synthetic: "合成" };
const SIGNAL_LABELS = { green: "綠", yellow: "黃", red: "紅", permissive_green: "需讓行綠", flashing_red: "閃紅", flashing_yellow: "閃黃", off: "熄燈" };
const CROSSING_ROLES = { motor: "車", pedestrian: "行人" };

// Refuge islands and the crosswalks that end on them, from map.pedestrian_network (a crosswalk end within 1.5 m of
// an island link end). Cached per map object.
const refugeTopology = new WeakMap();
function refugeLinks(map) {
  const network = map?.pedestrian_network;
  if (!network) return null;
  if (refugeTopology.has(network)) return refugeTopology.get(network);
  const ends = new Map();
  for (const link of network.links ?? []) {
    if (!link.refuge_id) continue;
    const path = walkLinkPath(network, link);
    if (path) ends.set(link.refuge_id, [...(ends.get(link.refuge_id) ?? []), path[0], path.at(-1)]);
  }
  const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1.5;
  const byCrosswalk = new Map();
  for (const crossing of map.crosswalks ?? []) {
    const path = crossing.path_m;
    if (!(path?.length >= 2)) continue;
    for (const [refuge, points] of ends) {
      for (const end of [path[0], path.at(-1)]) {
        if (points.some(point => near(point, end))) byCrosswalk.set(crossing.id, [...(byCrosswalk.get(crossing.id) ?? []), { refuge, end }]);
      }
    }
  }
  const value = { byCrosswalk, ids: new Set([...ends.keys(), ...(network.refuges ?? []).map(item => item.id)]) };
  refugeTopology.set(network, value);
  return value;
}

function refugeState(id, observation, map) {
  const recorded = observedRefugeState(id, observation);
  if (recorded) return recorded;
  // Approximate occupancy for recordings made before the core published reservations.
  const spec = map?.pedestrian_network?.refuges?.find(item => item.id === id);
  const topology = refugeLinks(map);
  const on = [], heading = [], waiting = [];
  for (const agent of observation?.agents ?? []) {
    if (agent.type !== "pedestrian") continue;
    const targets = (topology?.byCrosswalk.get(agent.crosswalk_id) ?? []).filter(item => item.refuge !== agent.refuge_id);
    if (agent.wait_reason === "refuge_full") {
      if (targets.some(item => item.refuge === id)) waiting.push(agent.id);
      if (agent.refuge_id === id) on.push(agent.id);
      continue;
    }
    if (agent.refuge_id === id) { on.push(agent.id); continue; }
    if (agent.wait_reason || !agent.crosswalk_id || !Array.isArray(agent.velocity_mps)) continue;
    const target = targets.find(item => item.refuge === id);
    if (target && (target.end[0] - agent.position_m[0]) * agent.velocity_mps[0] + (target.end[1] - agent.position_m[1]) * agent.velocity_mps[1] > 0) {
      heading.push(agent.id);
    }
  }
  return { id, capacity: spec?.capacity, count: on.length + heading.length, on, heading, waiting, ids: [...on, ...heading] };
}
// Event types that are impacts: counted as collisions and marked with the red pillar.
const IMPACT_TYPES = new Set(["contact", "rail_crossing_train_conflict"]);

// Agents plus loose physics bodies (detached wheels, debris), the latter under an "object:" key so they never
// share ids, trails or counts with agents.
function bodiesOf(observation) {
  const objects = observation?.objects ?? [];
  if (!objects.length) return observation?.agents ?? [];
  return [...(observation.agents ?? []), ...objects.map(object => ({
    ...object, id: `object:${object.id}`, objectId: object.id, objectKind: object.physics_object_kind ?? object.kind ?? "debris",
    type: object.physics_object_kind === "obstruction" ? "obstacle"
      : /wheel/i.test(object.source_component_id ?? "") ? "wheel_object" : "debris",
  }))];
}

const display = Object.assign({
  tier: "minimal", colorMode: "type", showShadows: true, showGuides: false, showGrid: false, showTrails: false,
  showMarkers: true, showEffects: true, tunnelCutaway: false, quality: "auto", displayHz: "30", recordEvery: "2",
  realism: false, showScenery: true, viewWeather: "auto", timeOfDay: 13, timeFromSim: true,
  overlapFade: true, selectionFade: false, showDebug: false,
}, JSON.parse(localStorage.getItem(STORAGE) ?? "{}"));
const saveDisplay = () => localStorage.setItem(STORAGE, JSON.stringify(display));

const canvas = $("#view");
let renderer;
try {
  renderer = new Renderer(canvas);
} catch (error) {
  // The start page lives in #emptyState: hide it and show the message next to it instead of wiping the markup.
  $("#homeStart").hidden = true;
  Object.assign($("#startError"), { hidden: false, innerHTML: `<h2>無法啟動 3D</h2><p>${error.message}</p>` });
  throw error;
}
renderer.setTier(display.tier);
renderer.setQuality(display.quality);
renderer.setRealism?.(display.realism);

const app = {
  cutawayM: null, // cut-away height above ground (m); null = off. Not saved: it belongs to the scene on screen.
  scenery: { path: null, pending: null, data: null, origin: null },
  source: null,
  sceneKey: null,
  sandboxScenario: null,
  selectedId: null,
  drivingId: null,
  trails: new Map(),
  markers: [],
  eventCursor: 0,
  eventPosition: null,
  eventMovement: null,
  lastSample: null,
  framedFor: null,
  serverAvailable: false,
  sampleTime: 0,
  frameTimes: [],
};

const timeline = new EventTimeline($("#eventPanel"), focusEvent);
const markers = new TimelineMarkers($("#timelineMarkers"), focusEvent);
const layout = initWorkspaceLayout();
const library = new ScenarioLibrary($("#scenarioList"), SCENARIOS, {
  onSandbox: startSandbox, onCustomizeSandbox: configureSandbox, onSite: openSiteForm,
  staticSite,
  onCore: id => (isRecordingId(id) ? openRecording(id) : isCustomScenario(id) ? openCustomInBuilder(customId(id)) : openCoreCase(id)),
  onCoreRun: id => {
    highlightScenario(id);
    if (isRecordingId(id)) openRecording(id);
    else if (isCustomScenario(id)) runCustomScenario(customId(id));
    else core.runEntry(id);
  },
});
const comparison = new ComparisonPanel($("#comparisonHost"), {
  currentSource: () => app.source,
  onView: (source, { osm, sameSite }) => {
    if (osm && osm !== app.scenery.path && (!sameSite || !app.scenery.data)) app.scenery.pending = osm;
    $("#rateSelect").value = String(source.rate);
    setSource(source, source.name, { preserveCamera: sameSite });
    library.highlight(null);
    layout.closeDrawer();
  },
});

// City-builder style traffic toolbar (sandbox only): signs, junction rules, lane connections, limits, timing.
const tools = new TrafficTools($("#viewport"), { renderer, toast: (text, error) => toast(text, error), onOpenSettings: () => layout.selectTab("settings", { focus: true }) });

// --- toast ---------------------------------------------------------------------------------------
let toastTimer = null;
function toast(text, error = false) {
  const node = $("#toast");
  node.textContent = text;
  node.className = `toast${error ? " error" : ""}`;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, error ? 6000 : 2800);
}

// --- sources -------------------------------------------------------------------------------------
function setSource(source, label, { preserveCamera = false } = {}) {
  if (app.source !== source) app.source?.dispose?.();
  $("#sitePreviewDock").dispatchEvent(new Event("site-preview-dismiss"));
  app.source = source;
  app.sceneKey = null;
  app.framedFor = null;
  app.preserveCamera = preserveCamera;
  app.selectedId = null;
  app.drivingId = null;
  app.lastSample = null;
  app.trails.clear();
  app.markers = [];
  app.eventCursor = 0;
  app.eventPosition = null;
  app.eventMovement = null;
  $("#sourceKind").textContent = { sandbox: staticSite ? "JS 沙盒" : "沙盒", replay: source.recording ? "C++ 預錄" : "重播", live: "核心即時" }[source.kind];
  $("#sourceKind").className = `badge ${source.kind}`;
  $("#sourceKind").title = SOURCE_KIND_HELP[source.kind] ?? "";
  $("#sourceName").textContent = label ?? source.name;
  $("#sourceName").title = source.kind === "sandbox" ? TIER_HELP : "";
  delete $("#sourceName").dataset.run;
  app.corePanel?.setSource(source.kind, label ?? source.name);
  $("#emptyState").hidden = true;
  $("#homeResume").hidden = true;
  if (!helpDismissed()) setHelp(true);
  $("#mergeFrameButton").hidden = true;
  $("#runBox").hidden = !source.capabilities.run;
  $("#exportButton").hidden = !source.capabilities.export;
  $("#rateSelect").disabled = !source.capabilities.rate;
  $("#scrubber").disabled = !source.capabilities.seek;
  if (source.kind === "sandbox") {
    source.setRate(rateValue());
    applyWorkerDisplay();
  }
  renderSettings();
  timeline.setSource(source);
  tools.setSource(source);
  staticUi.engineNote?.show(source.kind === "sandbox" ? "sandbox" : source.recording ? "recording" : "file");
  staticUi.mechanics?.update();
}

const SOURCE_KIND_HELP = {
  sandbox: "沙盒：Studio 正在即時模擬這個場景，可以隨時改號誌、標誌、速限與車流。",
  replay: "重播：播放已經錄好的結果，只能看、不能改規則。",
  live: "核心即時：連線到正在執行的模擬核心。",
};
const TIER_HELP = "擬真程度：「最小可信」只模擬必要的行為，跑得快；「細緻」加入更多車輛與路面細節，較慢。可在「調整」分頁切換。";

// First-run help: camera controls, picking a vehicle, space = play. Dismissed for good once 「知道了」 is pressed (the "?" button
// in the camera bar brings it back). Storage may be blocked, so every access is guarded.
const HELP_KEY = "junction-studio.help-dismissed";
function helpDismissed() {
  try { return localStorage.getItem(HELP_KEY) === "1"; } catch { return false; }
}
function setHelp(open, { remember = false } = {}) {
  $("#helpCard").hidden = !open;
  $("#helpButton").setAttribute("aria-expanded", String(open));
  if (!open && remember) {
    try { localStorage.setItem(HELP_KEY, "1"); } catch { /* blocked storage: it shows again next time */ }
  }
}
$("#helpButton").addEventListener("click", () => setHelp($("#helpCard").hidden));
$("#helpDismiss").addEventListener("click", () => setHelp(false, { remember: true }));

function rateValue() {
  const value = $("#rateSelect").value;
  return value === "max" ? "max" : Number(value);
}

function applyWorkerDisplay() {
  const source = app.source;
  if (source?.kind !== "sandbox") return;
  source.setDisplayInterval(1000 / Number(display.displayHz));
  source.setRecording(Number(display.recordEvery));
}

// The sandbox runs on the C++ core only (display only; v0.6 T13, decision U2): no JS engine, no engine switch, no fallback.
mountCoreNotice($("#viewport"), () => app.source, { onRetry: source => source.reset().then(() => source.play()) });

async function startSandbox(scenario, overrides = {}) {
  app.sandboxScenario = scenario;
  const settings = settingsFor(scenario, overrides);
  try {
    const source = await openSandbox(scenario.id, settings, { label: scenario.label });
    setSource(source, `${scenario.label}・${settings.fidelity === "detailed" ? "細緻" : "最小可信"}`);
    highlightScenario(scenario.id);
    source.play();
    layout.closeDrawer();
  } catch (error) {
    toast(`沙盒啟動失敗：${error.message}`, true);
  }
}

// Returns the opened source, or null when loading failed or a later open request superseded this one.
async function openReplay(promise, label) {
  const progress = $("#loadProgress");
  const request = app.replayRequest = (app.replayRequest ?? 0) + 1;
  try {
    const source = await promise((bytes, frames) => {
      if (request === app.replayRequest) progress.textContent = `讀取中 ${(bytes / 1048576).toFixed(1)} MB・${frames} 幀`;
    });
    if (request !== app.replayRequest) {
      source.dispose?.();
      return null;
    }
    progress.textContent = `${source.frames.length} 幀・${source.events.length} 事件`;
    setSource(source, label);
    highlightScenario(null);
    layout.closeDrawer();
    return source;
  } catch (error) {
    if (request !== app.replayRequest) return null;
    progress.textContent = `無法載入重播：${error.message}`;
    toast(`無法載入：${error.message}`, true);
    return null;
  }
}

async function connectLive(label = null) {
  const source = new LiveSource("/core");
  await source.connect();
  setSource(source, label ?? "核心即時服務");
  highlightScenario(null);
  layout.closeDrawer();
  // Starting the core from the panel means "show me it running": do not leave it parked at t = 0.
  await source.play().catch(error => toast(`核心已連線，但無法開始播放：${error.message}`, true));
}

// --- scenes tab ----------------------------------------------------------------------------------
function highlightScenario(id) {
  library.highlight(id);
}

// Scenarios drawn in 蓋路 are listed in the 情境 tab beside the core cases (UI-4): "直接開始" compiles and runs one on the C++ core,
// "先設定" opens it in the builder. The library only knows catalog entries, so each one gets the id `user-scenario:<scenario id>`.
const CUSTOM_PREFIX = "user-scenario:";
const isCustomScenario = id => typeof id === "string" && id.startsWith(CUSTOM_PREFIX);
const customId = id => id.slice(CUSTOM_PREFIX.length);

async function refreshCustomScenarios() {
  if (!app.serverAvailable) return;
  const rows = await fetch("/studio-api/scenarios").then(response => response.json()).then(body => body.scenarios ?? []).catch(() => []);
  library.setCore([...core.catalog, ...rows.map(row => ({ id: CUSTOM_PREFIX + row.id, label: row.name, group: "自訂場景", description: `自訂場景（蓋路）・${row.id}・只用 C++ 核心` }))]);
}

async function runCustomScenario(id) {
  toast("編譯並用 C++ 核心執行…");
  const answer = await fetch("/studio-api/scenarios/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) })
    .then(response => response.json()).catch(error => ({ ok: false, error: error.message }));
  if (!answer.run?.ok) {
    const { runFailureText } = await import("./ui/builder-validate.js");
    toast(answer.error ?? runFailureText(answer) ?? "執行失敗", true);
    return;
  }
  const status = await fetch("/studio-api/status").then(response => response.json()).catch(() => null);
  if (status?.runs) renderRuns(status.runs);
  layout.closeDrawer();
  await openRun(answer.run.replay, null, { autoplay: true, engine: "cpp" });
  core.poll();
}

async function openCustomInBuilder(id) {
  const panel = await app.ensureBuilder?.();
  if (panel) await panel.openScenario(id);
}

function openCoreCase(id) {
  layout.selectTab("core", { focus: true });
  const card = [...document.querySelectorAll("[data-core-entry]")].find(row => row.dataset.coreEntry === id);
  if (!card) return;
  core.revealEntry(card);
  card.open = true;
  card.querySelector("summary")?.focus();
  card.scrollIntoView({ block: "nearest" });
}

function openSiteForm(profile) {
  layout.selectTab("core", { focus: true });
  const form = $("[data-site-import]");
  if (!form) return;
  core.revealEntry(form);
  form.open = true;
  if (profile) core.selectSiteProfile(profile);
  form.querySelector("input")?.focus();
  form.scrollIntoView({ block: "nearest" });
}

function renderRuns(runs) {
  app.runs = runs ?? [];
  app.mapHome?.setRuns(app.runs);
  comparison.setRuns(runs ?? []);
  const host = $("#runList");
  host.replaceChildren();
  if (!runs?.length) {
    host.append(el("p", { class: "hint", text: app.serverAvailable ? "尚無執行結果。可在「進階」分頁產生。" : "需要啟動 studio 服務才能列出。" }));
    return;
  }
  for (const run of runs) {
    const meta = [runTime(run), `${(run.bytes / 1048576).toFixed(1)} MB`].filter(Boolean).join("・");
    const open = el("button", { title: run.osm ? `${run.name}\n實景：${run.osm}` : run.name, dataset: { runName: run.name } },
      el("span", { text: runTitle(run) }), el("small", { text: meta }));
    open.addEventListener("click", () => openRun(run.name, run.osm ?? null));
    const remove = el("button", { class: "danger", title: "刪除", text: "✕" });
    remove.addEventListener("click", async () => {
      if (!confirm(`刪除 ${run.name}？`)) return;
      const response = await fetch("/studio-api/runs/delete", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: run.name }) });
      if (response.ok) renderRuns((await response.json()).runs);
    });
    host.append(el("div", { class: "run-item" }, open, remove));
  }
}

async function openRun(name, osmPath = null, { autoplay = false, engine = null } = {}) {
  const run = app.runs?.find(item => item.name === name);
  const label = run?.title ? runOptionLabel(run) : engine ? `地圖框選・${engine === "cpp" ? "C++" : "JS"}` : name;
  const source = await openReplay(progress => openReplayUrl(`/studio-api/runs/${encodeURIComponent(name)}`, name, progress), label);
  // The header shows the readable title; keep the file name reachable for tooltips and automation.
  if (source && app.source === source) {
    if (osmPath) app.scenery.pending = osmPath;
    $("#sourceName").title = name;
    $("#sourceName").dataset.run = name;
    // A replay opened because the job the user just started has finished: show it running.
    if (autoplay) app.source.play();
  }
  return source;
}

// Static site: one pre-recorded C++ core replay of replays/index.json. The file is fetched from the page's own host.
async function openRecording(id) {
  const row = staticUi.recordings.get(id.slice(RECORDING_ID_PREFIX.length));
  if (!row) { toast("找不到這段預錄重播。", true); return null; }
  const label = `${row.title}・${RECORDING_TAG}`;
  const source = await openReplay(progress => openReplayUrl(recordingUrl(row), label, progress).then(opened => { opened.recording = row; return opened; }), label);
  if (source && app.source === source) source.play();
  return source;
}

// --- real-world scenery (OSM) --------------------------------------------------------------------
function sceneryStatus(text) {
  $("#sceneryStatus").textContent = text;
}

async function applyScenery(path) {
  const scene = app.lastSample?.scene;
  if (!path) {
    Object.assign(app.scenery, { path: null, pending: null, data: null, origin: null });
    renderer.setScenery?.(null);
    sceneryStatus("未載入實景。");
    return;
  }
  if (!scene) {
    app.scenery.pending = path;
    sceneryStatus("場景載入後會自動套用實景。");
    return;
  }
  app.scenery.pending = null;
  const origin = originOf(scene);
  if (!origin) {
    sceneryStatus("此場景沒有地理原點（不是由真實座標生成），無法對位實景。");
    return;
  }
  sceneryStatus("建立實景中…");
  try {
    const data = await loadScenery(`/studio-api/osm-file/${encodeURIComponent(path)}`, scene);
    Object.assign(app.scenery, { path, data, origin: `${origin.lat},${origin.lon}` });
    $("#sceneryFile").value = path;
    if (renderer.setScenery) renderer.setScenery(data);
    sceneryStatus(`${path}：建物 ${data.buildings.length}・區域 ${data.areas.length}・水域 ${data.water.length}・樹 ${data.trees.length}・鐵道 ${data.railways.length}。${data.attribution}`
      + (renderer.setScenery ? "" : "（渲染器尚未支援實景圖層）"));
  } catch (error) {
    sceneryStatus(error.message);
  }
}

function fillSceneryFiles(files) {
  const select = $("#sceneryFile");
  const current = select.value;
  select.replaceChildren(el("option", { value: "", text: "（無）" }), ...files.map(path => el("option", { value: path, text: path })));
  select.value = files.includes(current) ? current : "";
}
$("#sceneryLoad").addEventListener("click", () => applyScenery($("#sceneryFile").value || null));
$("#sceneryClear").addEventListener("click", () => applyScenery(null));

// Weather / time-of-day view: the simulated ambient by default, or a presentation override.
function viewWeather(weather) {
  const ambient = weather?.ambient ?? null;
  let result = weather ?? { volumes: [] };
  if (display.viewWeather !== "auto") {
    const preset = CONDITIONS[display.viewWeather] ?? CONDITIONS.clear;
    const wet = preset.rain_mm_h > 0;
    result = { ...result, ambient: { condition: display.viewWeather, rain_mm_h: preset.rain_mm_h, snow_mm_h: preset.snow_mm_h,
      visibility_m: preset.visibility_m, cloud_cover: preset.cloud_cover, temperature_c: preset.temperature_c ?? 18,
      wind_mps: 0, wind_from_rad: 0, surface: preset.snow_mm_h ? "snow" : wet ? (preset.rain_mm_h > 20 ? "flooded" : "wet") : "dry",
      water_film_mm: wet ? Math.min(3, preset.rain_mm_h / 12) : 0, snow_mm: preset.snow_mm_h ? 20 : 0 } };
  }
  const simHour = ambient?.time_of_day_h;
  const hour = display.timeFromSim && Number.isFinite(simHour) ? simHour : Number(display.timeOfDay);
  return { weather: result, timeOfDay: hour };
}
// Cut-away slider (G11): the top of its range is "off"; the range is the scene's highest upper deck, 0 without overlap.
const cutawaySlider = $("#cutawayHeight");
function syncCutaway() {
  const max = renderer.cutawayMax?.() ?? 0;
  if (Number(cutawaySlider.max) !== max) {
    cutawaySlider.max = max;
    cutawaySlider.value = max;
    app.cutawayM = null;
  }
  cutawaySlider.disabled = max === 0;
  $("#cutawayLabel").textContent = max === 0 ? "（目前場景沒有上下疊層）" : app.cutawayM === null ? "關" : `${app.cutawayM} m`;
}
// Read-only hook for studio/browser-smoke.mjs: where a world point lands on screen (CSS pixels of the canvas).
globalThis.junctionStudioProbe = { project: point => renderer?.project(point) ?? null };
cutawaySlider.addEventListener("input", () => {
  const value = Number(cutawaySlider.value);
  app.cutawayM = value >= Number(cutawaySlider.max) ? null : value;
  syncCutaway();
});
const timeSlider = $("#timeOfDay");
const syncTimeLabel = () => { $("#timeOfDayLabel").textContent = `${String(Math.floor(display.timeOfDay)).padStart(2, "0")}:${String(Math.round((display.timeOfDay % 1) * 60)).padStart(2, "0")}`; };
timeSlider.value = display.timeOfDay;
syncTimeLabel();
timeSlider.addEventListener("input", () => {
  display.timeOfDay = Number(timeSlider.value);
  display.timeFromSim = false;
  syncTimeLabel();
  syncDisplayControls();
  saveDisplay();
});

$("#fileInput").addEventListener("change", event => {
  const file = event.target.files[0];
  if (file) openReplay(progress => openReplayFile(file, progress), file.name);
  event.target.value = "";
});
const drop = $("#fileDrop");
drop.addEventListener("dragover", event => { event.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", event => {
  event.preventDefault();
  drop.classList.remove("over");
  const file = event.dataTransfer.files[0];
  if (file) openReplay(progress => openReplayFile(file, progress), file.name);
});

// --- settings tab --------------------------------------------------------------------------------
function sandboxSettings(host, scenario, initial, { label, onApply, onBack, live = null }) {
  host.replaceChildren(el("h3", { text: scenario.label }), el("p", { class: "summary", text: scenario.summary }));
  const values = { ...initial };
  const common = el("div"), specific = el("div");
  const update = (key, value) => { values[key] = value; };
  host.append(el("h3", { text: "車流與模擬設定" }), common);
  buildForm(common, COMMON_SETTINGS, values, { showDetailed: current => current.fidelity === "detailed", onChange: update });
  if (scenario.settings.length) {
    host.append(el("h3", { text: "模板參數" }), specific);
    buildForm(specific, scenario.settings, values, { onChange: update });
  }
  const status = el("p", { class: "hint", role: "status" });
  // v0.8: a core session that takes changes while it runs. The settings it cannot change live are marked; 「即時套用」 sends the rest now.
  let liveButton = null;
  if (live?.live) {
    for (const [key, reason] of Object.entries(live.restartKeys)) {
      const row = host.querySelector(`#field-${key}`)?.closest("label");
      if (row) row.append(el("small", { class: "restart-note", text: `需重新開始：${reason}` }));
    }
    liveButton = el("button", { type: "button", class: "primary", text: "即時套用到執行中的模擬", onclick: async () => {
      const changed = Object.fromEntries(live.liveKeys.filter(key => values[key] !== undefined && values[key] !== live.settings?.[key]).map(key => [key, values[key]]));
      if (!Object.keys(changed).length) { status.textContent = "沒有可即時套用的變更。"; return; }
      liveButton.disabled = true;
      try { await live.setLive(changed); status.textContent = ""; }
      catch (error) { status.textContent = error.message; }
      finally { liveButton.disabled = false; }
    } });
  }
  const apply = el("button", { type: "button", class: liveButton ? "" : "primary", text: label, onclick: async () => {
    apply.disabled = true;
    try { await onApply({ ...values }); }
    catch (error) { status.textContent = error.message; }
    finally { apply.disabled = false; }
  } });
  const defaults = el("button", { type: "button", text: "恢復預設",
    onclick: () => sandboxSettings(host, scenario, settingsFor(scenario), { label, onApply, onBack }) });
  host.append(el("div", { class: "form-actions" }, liveButton, apply, defaults,
    onBack && el("button", { type: "button", text: "返回模板", onclick: onBack })), status);
}

function configureSandbox(scenario) {
  layout.selectTab("settings", { focus: true });
  sandboxSettings($("#settingsHost"), scenario, settingsFor(scenario), {
    label: "開始模擬",
    onApply: values => startSandbox(scenario, values),
    onBack: () => { renderSettings(); layout.selectTab("scenes", { focus: true }); },
  });
}

function renderSettings() {
  const host = $("#settingsHost");
  host.replaceChildren();
  const source = app.source;
  if (!source) {
    host.append(el("p", { class: "hint", text: "先選擇一個情境。" }));
    return;
  }
  if (source.kind === "sandbox") {
    const scenario = app.sandboxScenario;
    sandboxSettings(host, scenario, source.settings, { live: source.engine === "core" ? source : null, label: "套用並重新開始", onApply: async merged => {
      await source.reset(merged);
      app.trails.clear();
      app.markers = [];
      app.eventCursor = 0;
      app.eventPosition = null;
      app.eventMovement = null;
      timeline.update();
      $("#sourceName").textContent = `${scenario.label}・${merged.fidelity === "detailed" ? "細緻" : "最小可信"}`;
      source.play();
      toast("已套用設定。");
    } });
    renderCoreSettingsNotice(host, source);
    return;
  }
  if (source.kind === "live") {
    const settings = source.settings;
    host.append(el("h3", { text: "核心即時設定" }));
    if ("capacity" in settings) {
      const values = { capacity: settings.capacity, seed: settings.seed };
      const form = buildForm(host, [
        { key: "capacity", label: "容量（輛）", type: "number", min: 1, max: 1000, step: 1 },
        { key: "seed", label: "亂數種子", type: "number", min: 0, max: 4294967295, step: 1 },
      ], values);
      const apply = el("button", { class: "primary", text: "以此設定重設" });
      apply.addEventListener("click", () => source.reset(form.values()));
      host.append(el("div", { class: "form-actions" }, apply));
    } else if (settings.mode === "exploration") {
      const values = { window_index: settings.window_min, extend_chunks: false };
      const fields = [{ key: "window_index", label: `觀察視窗（${settings.window_min}～${settings.window_max}）`, type: "number",
        min: settings.window_min, max: settings.window_max, step: 1 }];
      if (settings.extend_available) fields.push({ key: "extend_chunks", label: "延伸路段", type: "checkbox" });
      const form = buildForm(host, fields, values);
      const step = el("button", { class: "primary", text: "前進一步並切換視窗" });
      step.addEventListener("click", () => {
        const value = form.values();
        source.command("step", { window_index: Number(value.window_index), ...(value.extend_chunks ? { extend_chunks: 1 } : {}) });
      });
      host.append(el("div", { class: "form-actions" }, step));
    } else {
      host.append(el("p", { class: "hint", text: "此核心模式沒有可調整的設定。" }));
    }
    host.append(el("p", { class: "hint", text: "核心的啟動參數（場景、manifest、檢查點）在「進階」分頁設定。" }));
    return;
  }
  const manifest = app.lastSample?.scene?.manifest ?? source.scene?.manifest ?? {};
  host.append(el("h3", { text: "重播資訊" }), el("dl", { class: "kv" },
    ...[["檔案", source.name], ["情境", manifest.scenario_id], ["場域", manifest.site_id], ["幀數", source.frames?.length],
      ["時間", `${source.duration.start.toFixed(1)}～${source.duration.end.toFixed(1)} s`], ["場景版本", source.scenes?.length]]
      .filter(([, value]) => value !== undefined).flatMap(([key, value]) => [el("dt", { text: key }), el("dd", { text: String(value) })])),
    el("p", { class: "hint", text: "重播是錄好的結果，不能改設定。想換車流量：到「找場景」重新開啟這個地點，按「調整車流與設定」改好再「執行場景」；或選標示「沙盒」的範例場景，可以即時改號誌與車流。" }));
}

// --- display tab ---------------------------------------------------------------------------------
function syncDisplayControls() {
  for (const group of document.querySelectorAll(".segmented[data-setting]")) {
    for (const button of group.querySelectorAll("button")) button.classList.toggle("active", button.dataset.value === String(display[group.dataset.setting]));
  }
  for (const input of document.querySelectorAll("[data-toggle]")) input.checked = Boolean(display[input.dataset.toggle]);
  document.body.classList.toggle("show-debug", Boolean(display.showDebug));
}
for (const group of document.querySelectorAll(".segmented[data-setting]")) {
  group.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    const key = group.dataset.setting;
    display[key] = button.dataset.value;
    if (key === "tier") renderer.setTier(display.tier);
    if (key === "quality") renderer.setQuality(display.quality);
    if (key === "displayHz" || key === "recordEvery") applyWorkerDisplay();
    saveDisplay();
    syncDisplayControls();
  });
}
for (const input of document.querySelectorAll("[data-toggle]")) {
  input.addEventListener("change", () => {
    display[input.dataset.toggle] = input.checked;
    if (input.dataset.toggle === "tunnelCutaway" || input.dataset.toggle === "showGuides") app.sceneKey = null; // rebuild static scene
    if (input.dataset.toggle === "showTrails" && !input.checked) app.trails.clear();
    if (input.dataset.toggle === "realism") renderer.setRealism?.(input.checked);
    if (input.dataset.toggle === "showDebug") document.body.classList.toggle("show-debug", input.checked);
    saveDisplay();
  });
}

for (const control of document.querySelectorAll("[data-workspace-action]")) {
  control.addEventListener("click", () => {
    const action = control.dataset.workspaceAction;
    if (action === "site") {
      openSiteForm();
    } else {
      layout.selectTab("scenes", { focus: true });
      if (action === "replay") $("#fileInput").click();
      else library.search.focus();
    }
  });
}

// --- camera --------------------------------------------------------------------------------------
function setCamera(mode, { manual = false } = {}) {
  if ((mode === "follow" || mode === "ego") && !app.selectedId) {
    if (isDrivingView(renderer.camera.mode) && app.drivingId) select(app.drivingId);
    else {
      toast("請先點選一台車。");
      return;
    }
  }
  if (manual) app.eventPosition = null;
  renderer.camera.setMode(mode);
  for (const button of document.querySelectorAll("[data-camera]")) {
    const active = button.dataset.camera === mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  $("#viewport").classList.toggle("is-driving", isDrivingView(mode));
  if (!isDrivingView(mode) || !app.source) updateDrivingHud(null, null);
}
for (const button of document.querySelectorAll("[data-camera]")) {
  button.addEventListener("click", () => setCamera(button.dataset.camera, { manual: true }));
}
$("#frameButton").addEventListener("click", () => {
  if (renderer.built) {
    renderer.camera.frame(renderer.built.bounds);
    setCamera("orbit", { manual: true });
  }
});
function frameMerge() {
  const bounds = renderer.built?.mergeBounds;
  if (!bounds) return false;
  renderer.camera.frame(bounds);
  setCamera("top", { manual: true });
  return true;
}
$("#mergeFrameButton").addEventListener("click", frameMerge);
bindCameraControls(canvas, renderer.camera, {
  onPick: (x, y) => {
    select(renderer.pick(x, y, bodiesOf(app.lastSample?.observation)));
  },
});

function select(id) {
  app.selectedId = id;
  app.eventMovement = null;
  app.eventPosition = null;
  app.source?.select?.(id);
  if (!id && (renderer.camera.mode === "follow" || renderer.camera.mode === "ego")) setCamera("orbit");
  renderSelected();
}

// --- transport -----------------------------------------------------------------------------------
$("#playButton").addEventListener("click", togglePlay);
$("#stepForward").addEventListener("click", () => stepSource(1));
$("#stepBack").addEventListener("click", () => stepSource(-1));
$("#resetButton").addEventListener("click", resetSource);
$("#rateSelect").addEventListener("change", () => app.source?.setRate(rateValue()));
$("#liveButton").addEventListener("click", () => app.source?.live?.());
$("#runButton").addEventListener("click", () => {
  const seconds = Number($("#runSeconds").value);
  if (!(seconds > 0)) return;
  app.source?.run?.(seconds);
  toast(`以全速在背景運算 ${seconds} 秒，畫面僅定期更新。`);
});
$("#exportButton").addEventListener("click", async () => {
  if (!app.source?.exportJsonl) return;
  toast("正在產生 JSONL…");
  const text = await app.source.exportJsonl();
  const blob = new Blob([text], { type: "application/x-ndjson" });
  const link = el("a", { href: URL.createObjectURL(blob), download: `sandbox-${app.sandboxScenario?.id ?? "run"}-${Date.now()}.jsonl` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
});
const scrubber = $("#scrubber");
let scrubbing = false;
scrubber.addEventListener("input", () => {
  scrubbing = true;
  app.source?.seek(Number(scrubber.value));
  limitComparison(app.source);
});
scrubber.addEventListener("change", () => { scrubbing = false; });

function togglePlay() {
  const source = app.source;
  if (!source) return;
  if (source.status === "playing") source.pause();
  else {
    const bounds = comparison.viewBounds(source);
    if (bounds && source.time >= bounds.end) source.seek(bounds.start);
    source.play();
  }
}

function limitComparison(source) {
  const bounds = comparison.viewBounds(source);
  if (!bounds || source.time < bounds.end) return;
  source.pause();
  if (source.time > bounds.end) source.seek(bounds.end);
}

function stepSource(direction) {
  const source = app.source;
  source?.step(direction);
  limitComparison(source);
}

async function resetSource() {
  const source = app.source;
  if (!source) return;
  app.trails.clear();
  app.markers = [];
  app.eventCursor = 0;
  app.eventPosition = null;
  app.eventMovement = null;
  if (source.kind === "sandbox") {
    await source.reset(source.settings);
    timeline.update();
    source.play();
  } else if (source.kind === "live") {
    source.reset(source.settings && "capacity" in source.settings ? { capacity: source.settings.capacity, seed: source.settings.seed } : {});
  } else source.reset();
}

document.addEventListener("keydown", event => {
  if (app.modalSurface?.() || app.regionPanel?.isOpen() || app.builderPanel?.isOpen() || event.defaultPrevented || event.target.closest("input, select, textarea, button, summary, a[href], [contenteditable]")) return;
  const key = event.key.toLowerCase();
  if (key === " ") { event.preventDefault(); togglePlay(); }
  else if (key === "arrowright") stepSource(1);
  else if (key === "arrowleft") stepSource(-1);
  else if (key === "r") resetSource();
  else if (key === "f") $("#frameButton").click();
  else if (key === "escape") { if (tools.tool !== "select") tools.setTool("select"); else select(null); }
  else if (/^[1-6]$/.test(key)) setCamera(CAMERA_KEYS[Number(key) - 1], { manual: true });
});

// --- inspector -----------------------------------------------------------------------------------
function renderSelected() {
  const host = $("#selectedBody");
  const agent = bodiesOf(app.lastSample?.observation).find(item => item.id === app.selectedId);
  if (!agent) {
    host.className = "hint";
    host.textContent = app.selectedId ? `${app.selectedId} 已離開畫面（駛出或被移除）。點另一台車繼續。` : "尚未選取。點 3D 畫面中的一台車。";
    return;
  }
  const rows = agent.objectId ? objectRows(agent) : agentRows(agent);
  host.className = "";
  host.replaceChildren(el("dl", { class: "kv" }, rows.flatMap(([key, value, alert]) => [el("dt", { text: key }),
    el("dd", { text: String(value), class: alert ? "alert" : "" })])),
    el("div", { style: "display:flex;gap:4px;margin-top:6px" },
      el("button", { text: "跟隨", title: "鏡頭跟著這台車移動", onclick: () => setCamera("follow", { manual: true }) }),
      el("button", { text: "第一人稱", title: "從這台車的駕駛視角看", onclick: () => setCamera("ego", { manual: true }) }),
      el("button", { text: "取消選取", title: "不再選取任何物件", onclick: () => select(null) })));
}

const present = rows => rows.filter(([, value]) => value !== null && value !== undefined && value !== "");

function objectRows(object) {
  return present([
    ["編號", object.objectId], ["種類", OBJECT_KINDS[object.objectKind] ?? object.objectKind],
    ["狀態", object.physics_state === "settled" ? "已停穩" : object.physics_state === "moving" ? "移動中" : object.physics_state],
    ["速度", `${(object.speed * 3.6).toFixed(1)} km/h`], ["位置", object.position_m.map(value => value.toFixed(1)).join(", ")],
    ["質量", Number.isFinite(object.mass_kg) ? `${object.mass_kg} kg` : null],
    ["來源", object.source_agent_id ? `${object.source_agent_id}${object.source_component_id ? ` / ${object.source_component_id}` : ""}` : null],
    ["阻塞車道", (object.blocked_lane_ids ?? []).join("、")],
    ["尺寸", `${object.length_m.toFixed(2)} × ${object.width_m.toFixed(2)} × ${object.height_m.toFixed(2)} m`],
  ]);
}

function agentRows(agent) {
  const detail = app.source?.details?.(agent.id) ?? agent;
  const state = agentState(agent);
  const map = app.lastSample?.scene?.map;
  const lane = detail.lane_id ? map?.lanes?.find(item => item.id === detail.lane_id) : null;
  const limit = lane?.speed_limit_mps;
  const section = detail.movement_id ? map?.single_lane_sections?.find(item => item.movement_ids?.includes(detail.movement_id)) : null;
  const damage = agent.damage;
  const crush = damage?.crush_m ? ZONES.filter(([zone]) => damage.crush_m[zone] > 0.005)
    .map(([zone, label]) => `${label} ${(damage.crush_m[zone] * 100).toFixed(0)} cm`).join("、") : null;
  const parts = (damage?.components ?? []).filter(item => item.state && item.state !== "intact")
    .map(item => `${item.id} ${COMPONENT_STATES[item.state] ?? item.state}${Number.isFinite(item.remaining_function) ? ` ${Math.round(item.remaining_function * 100)}%` : ""}`);
  const change = detail.lane_change;
  // Pedestrian itinerary: walking link, crosswalk (with its source and signal) and refuge island (occupancy).
  const network = map?.pedestrian_network;
  const walkLink = detail.walk_link_id ? network?.links?.find(item => item.id === detail.walk_link_id) : null;
  const crosswalkId = detail.crosswalk_id ?? walkLink?.crosswalk_id;
  const crossing = crosswalkId ? map?.crosswalks?.find(item => item.id === crosswalkId) : null;
  const crossingSignal = crossing?.signal_group_id ? app.lastSample?.observation?.signals?.[crossing.signal_group_id]?.state : null;
  const refugeId = detail.waiting_refuge_id ?? detail.reserved_refuge_id ?? detail.refuge_id ?? walkLink?.refuge_id ??
    (detail.wait_reason === "refuge_full"
    ? refugeLinks(map)?.byCrosswalk.get(detail.crosswalk_id)?.[0]?.refuge : undefined);
  const refuge = refugeId ? refugeState(refugeId, app.lastSample?.observation, map) : null;
  const profiles = lane?.vertical_profile_source_ids?.length ? lane.vertical_profile_source_ids.map(id => {
    const source = map?.import_metadata?.vertical_profiles?.sources?.find(item => item.id === id);
    return source?.basis ? `${id}（${PROFILE_BASIS[source.basis] ?? source.basis}）` : id;
  }).join("、") : null;
  return present([
    ["編號", agent.id], ["種類", variantTitle(agent) ?? typeLabel(agent, agent.type)], ["狀態", agent.type === "pedestrian" && state === "moving" ? "步行" : STATE_LABELS[state] ?? state],
    ["速度", `${(agent.speed * 3.6).toFixed(1)} km/h`, Number.isFinite(limit) && agent.speed > limit * 1.05],
    ["速限", Number.isFinite(limit) ? `${Math.round(limit * 3.6)} km/h` : null],
    ["位置", agent.position_m.map(value => value.toFixed(1)).join(", ")],
    ["橫向偏移", Number.isFinite(detail.lateral_offset_m) ? `${detail.lateral_offset_m.toFixed(2)} m` : null],
    ["車道", detail.lane_id], ["縱斷面", profiles], ["動線", detail.movement_id], ["單線路段", section?.id],
    ["步行路段", detail.walk_link_id],
    ["行穿線", crosswalkId ? `${crosswalkId}${crossing?.source_osm_way_id ? `（OSM ${crossing.source_osm_way_id}）` : ""}`
      + (crossing?.signal_group_id ? `・${crossing.signal_group_id}${crossingSignal ? ` ${SIGNAL_LABELS[crossingSignal] ?? crossingSignal}` : ""}` : crossing ? "・無號誌" : "") : null],
    ["庇護島", refuge ? `${refugeId}　${refuge.count}${Number.isFinite(refuge.capacity) ? ` / ${refuge.capacity}` : ""} 人（含穿越中前往者）` : refugeId ?? null,
      !!refuge && Number.isFinite(refuge.capacity) && refuge.count >= refuge.capacity],
    ["行駛故障", detail.vehicle_failure ? [FAILURE_STATES[detail.vehicle_failure.state] ?? detail.vehicle_failure.state,
      Number.isFinite(detail.vehicle_failure.max_speed_mps) && detail.vehicle_failure.max_speed_mps > 0 ? `上限 ${(detail.vehicle_failure.max_speed_mps * 3.6).toFixed(0)} km/h` : null,
      detail.vehicle_failure.pullover_id ? `避車處 ${detail.vehicle_failure.pullover_id}` : null].filter(Boolean).join("・") : null, !!detail.vehicle_failure],
    ["騎士", detail.rider_outcome ? `${RIDER_OUTCOMES[detail.rider_outcome] ?? detail.rider_outcome}` +
      `${detail.source_vehicle_id ? "" : detail.rider_separated ? "（已分離）" : ""}` : null, !!detail.rider_outcome && detail.rider_outcome !== "stayed"],
    ["來源車輛", detail.source_vehicle_id ? `${detail.source_vehicle_id}${detail.rider_role ? `（${RIDER_ROLES[detail.rider_role] ?? detail.rider_role}）` : ""}` : null],
    ["換道", change ? `→ ${change.target_lane_id ?? ""}${Number.isFinite(change.progress) ? ` ${Math.round(change.progress * 100)}%` : ""}` : null],
    ["目的", detail.destination_group_id ? `${detail.destination_group_id}: ${detail.assigned_end_lane_id ?? ""}`
      + (detail.preferred_end_lane_id && detail.preferred_end_lane_id !== detail.assigned_end_lane_id ? `（原 ${detail.preferred_end_lane_id}）` : "") : null],
    ["行為", RIDER_BEHAVIORS[detail.behavior] ?? detail.behavior], ["等待原因", detail.wait_reason ? (WAIT_LABELS[detail.wait_reason] ?? detail.wait_reason) : null],
    ["公車站", detail.transit_stop ? `${detail.transit_stop.stop_id}・${detail.transit_stop.phase === "dwelling" ? "停站服務" : "可離站"}` : null],
    ["操作", detail.maneuver ? `${detail.maneuver.type}${detail.maneuver.reason_agent_id ? ` ← ${detail.maneuver.reason_agent_id}` : ""}` : null],
    ["物理狀態", agent.physics_state === "moving" ? "物理接管中" : agent.physics_state === "settled" ? "已停穩待清除" : null],
    ["損傷", damage && (damage.severity || damage.disabled) ? [SEVERITY[damage.severity] ?? damage.severity, damage.disabled ? "失能" : null].filter(Boolean).join("・") : null, !!damage?.disabled],
    ["壓潰", crush], ["最大 Δv", Number.isFinite(damage?.max_delta_v_mps) ? `${damage.max_delta_v_mps.toFixed(1)} m/s` : null],
    ["零件", parts.join("、")], ["阻塞車道", (detail.blocked_lane_ids ?? []).join("、")],
    ["救援", detail.response_role ? `${ROLE_LABELS[detail.response_role] ?? detail.response_role}${detail.response_to ? ` → ${detail.response_to}` : ""}` : null],
    ["拖吊中", detail.tow_vehicle_id ? `由 ${detail.tow_vehicle_id}` : null],
    ["橫擺率", Number.isFinite(detail.yaw_rate_rad_s) && Math.abs(detail.yaw_rate_rad_s) > 0.005 ? `${(detail.yaw_rate_rad_s * 180 / Math.PI).toFixed(1)} °/s` : null],
    ["尺寸", `${agent.length_m.toFixed(1)} × ${agent.width_m.toFixed(1)}${agent.height_m ? ` × ${agent.height_m.toFixed(1)}` : ""} m`],
    ["駕駛", [detail.aggressive ? "激進" : null, detail.distracted ? "分心中" : null].filter(Boolean).join("、") || null],
  ]);
}

// Scene data: where the map came from and how much of it is modelled (import_metadata), vertical profiles, the
// pedestrian network and each crosswalk's binding (source way, signal group, controller nodes).
const MODEL_STATUS = { "approximate-synthetic-controls": "近似（號誌時制為合成）", approximate: "近似", verified: "已核對" };
const DIAGNOSTIC_LABELS = {
  inferred_lane_counts: "車道數推定", estimated_vertical_profile: "高程推定", shared_single_lane_omitted: "共用單線省略",
  shared_single_lane_controls_unverified: "共用單線停讓未經實測",
  traffic_signals_without_timing: "號誌無時制", osm_pedestrian_crossing_bound: "行穿線已綁定", osm_pedestrian_signal_timing_unverified: "行人號誌時制未核對",
  osm_pedestrian_refuge_in_motor_envelope: "庇護島步道與車流重疊（已移除）", unprofiled_road_tied_to_vertical_profile: "未補錄道路沿用剖面高度",
  osm_pedestrian_crossing_unbound: "行穿線未綁定", osm_pedestrian_road_connection_unbound: "步道與道路未接上", osm_pedestrian_way_unsupported: "不支援的步行路段",
  junction_priority_unverified: "路口優先權未核對", unverified_widths_lane_connections_and_road_elevation: "車道寬、連接與高程未核對",
  conditional_access_unresolved: "條件通行未解析", cross_section_transition_unverified: "斷面漸變未核對", degenerate_controlled_movement: "受控動線退化",
  busway_mode_override_unresolved: "公車專用道的其他車種例外未解析",
  lane_change_with_route_restriction_omitted: "受路線限制的換道已省略", no_routable_roads_in_selection: "選取範圍內無可行駛道路",
  osm_lane_change_tag_unresolved: "換道標籤未解析", osm_lane_change_window_unresolved: "換道區段未解析", osm_priority_junction_unresolved: "優先路口未解析",
  osm_priority_sign_unresolved: "優先標誌未解析", osm_roundabout_entry_unresolved: "圓環入口未解析", osm_turn_lanes_branch_unresolved: "轉向車道分岔未解析",
  osm_turn_lanes_exit_not_found: "轉向車道出口未找到", osm_turn_lanes_unresolved: "轉向車道未解析", snapshot_coverage_unverified: "快照涵蓋範圍未核對",
  snapshot_does_not_cover_selection: "快照未涵蓋選取範圍", turn_restriction_unresolved: "轉向限制未解析", variable_oneway: "可變單行道",
  cross_sections_outside_network: "斷面補錄不在路網內", vertical_profiles_outside_network: "縱斷面紀錄不在路網內", no_driveable_preview_route: "無可行駛的預覽路線",
};
function renderSceneInfo(scene) {
  const host = $("#sceneInfoBody");
  const map = scene?.map ?? {};
  const meta = map.import_metadata;
  const network = map.pedestrian_network;
  const crossings = map.crosswalks ?? [];
  if (!meta && !network && !crossings.length) {
    host.className = "hint";
    host.textContent = "這個場景沒有地圖來源或行人網路資料（自己畫的或內建範例通常如此），不影響模擬。";
    return;
  }
  const diagnostics = meta?.diagnostics ?? [];
  const counts = new Map();
  for (const item of diagnostics) counts.set(item.code, (counts.get(item.code) ?? 0) + 1);
  const profiles = meta?.vertical_profiles;
  const rows = present([
    ["來源", meta?.source ? `${meta.source.provider ?? ""}${meta.source.snapshot_time ? `　${meta.source.snapshot_time.slice(0, 10)}` : ""}${meta.source.license ? `　${meta.source.license}` : ""}` : null],
    ["模型狀態", meta?.model_status ? MODEL_STATUS[meta.model_status] ?? meta.model_status : null],
    ["現地號誌", meta ? (meta.field_controls_verified ? "已核對" : "未核對") : null, meta && !meta.field_controls_verified],
    ["縱斷面", profiles ? `${(profiles.sources ?? []).map(source => `${source.id}（${PROFILE_BASIS[source.basis] ?? source.basis}）`).join("、")}　套用 ${(profiles.applied_way_ids ?? []).length} 條道路` : null],
    ["步行網", network ? `${network.nodes?.length ?? 0} 節點・${network.links?.length ?? 0} 連接`
      + `・行穿線 ${new Set((network.links ?? []).map(link => link.crosswalk_id).filter(Boolean)).size}・庇護島 ${refugeLinks(map)?.ids.size ?? 0}` : null],
    ["庇護島容量", (network?.refuges ?? []).filter(item => Number.isFinite(item.capacity)).map(item => `${item.id} ${item.capacity} 人`).join("、")],
    ["診斷", diagnostics.length ? [...counts].map(([code, count]) => `${DIAGNOSTIC_LABELS[code] ?? code} ${count}`).join("、") : null],
  ]);
  const crossingRows = crossings.map(crossing => {
    const group = crossing.signal_group_id;
    const controllers = crossing.source_signal_controller_node_ids ?? (crossing.source_signal_controller_node_id ? [crossing.source_signal_controller_node_id] : []);
    const nodes = crossing.source_osm_node_ids ?? (crossing.source_osm_node_id ? [crossing.source_osm_node_id] : []);
    return el("li", { title: `編號 ${crossing.id}${group ? `\n號誌群組 ${group}` : ""}`, text: `${readableCrossing(crossing.id)}${crossing.source_osm_way_id ? `　OSM ${crossing.source_osm_way_id}` : ""}`
      + `　${group ? `號誌 ${readableSignalGroup(group)}` : "無號誌"}${controllers.length ? `　控制 ${controllers.join("、")}` : ""}`
      + `${nodes.length ? `　穿越節點 ${nodes.join("、")}` : ""}　衝突動線 ${(crossing.conflict_movement_ids ?? []).length}` });
  });
  host.className = "";
  host.replaceChildren(el("dl", { class: "kv" }, rows.flatMap(([key, value, alert]) => [el("dt", { text: key }), el("dd", { text: String(value), class: alert ? "alert" : "" })])),
    ...(crossingRows.length ? [el("div", { class: "hint", text: `行穿線 ${crossingRows.length} 處` }), el("ul", { class: "scene-list" }, crossingRows.slice(0, 40))] : []));
}

function metric(label, value, alert = false) {
  return el("div", { class: `metric${alert ? " alert" : ""}` }, el("b", { text: value }), el("span", { text: label }));
}

function renderMetrics() {
  const host = $("#metricsBody");
  const sample = app.lastSample;
  const agents = sample?.observation?.agents ?? [];
  const moving = agents.filter(agent => agent.type !== "obstacle" && agent.type !== "pedestrian");
  const average = moving.length ? moving.reduce((sum, agent) => sum + agent.speed, 0) / moving.length : 0;
  const stopped = moving.filter(agent => agent.speed < 0.3).length;
  const m = app.source?.metrics;
  const counts = { collision: 0, swerve: 0, meeting: 0 };
  // Collisions are impacts only (contacts and train conflicts), not their follow-ups (disabled, cleared).
  for (const event of app.source?.events ?? []) {
    if (!event.important || !(event.category in counts)) continue;
    if (event.category === "collision" && !IMPACT_TYPES.has(event.raw?.type)) continue;
    counts[event.category]++;
  }
  const nearMiss = (app.source?.events ?? []).filter(event => event.raw?.type === "near_miss").length;
  const wrecks = agents.filter(agent => agent.damage?.disabled).length;
  const closed = sample?.observation?.closed_lane_ids?.length ?? 0;
  host.replaceChildren(
    metric("車輛", String(moving.length)), metric("平均速度", `${(average * 3.6).toFixed(1)}`), metric("停等", String(stopped)),
    metric("碰撞", String(m ? m.contacts.touch + m.contacts.minor + m.contacts.severe : counts.collision), (m ? m.contacts.severe : 0) > 0),
    metric("險撞", String(m?.nearMisses ?? nearMiss)), metric("閃車", String(counts.swerve)),
    metric("會車", String(m?.meetings ?? counts.meeting)), metric("完成", String(m?.completed ?? "—")),
    metric("違規", String(m?.violations ?? "—")),
    ...(wrecks ? [metric("事故車", String(wrecks), true)] : []),
    ...(closed ? [metric("封閉車道", String(closed), true)] : []),
  );
}

// Control and road state chips. Each provider returns [{ cls, text, title? }] for one kind of state.
const RAIL_CLASS = { open: "green", warning: "flashing_red", occupied: "red", recovery: "yellow" };
const EFFECT_CLASS = { reported: "off", restricted: "yellow", closed: "red" };
const kmh = mps => `${Math.round(mps * 3.6)} km/h`;
const tickSeconds = tick => `${(tick * (app.source?.stepSeconds ?? 0.1)).toFixed(1)}s`;
const STATUS_PROVIDERS = [
  ["號誌", (observation, map) => Object.entries(observation.signals ?? {}).map(([id, signal]) => {
    // Crossing groups name their role (vehicle or pedestrian head) and the source controller / crossing nodes.
    const spec = map?.signal_groups?.find(item => item.id === id);
    const role = CROSSING_ROLES[spec?.crossing_role];
    const crossings = (map?.crosswalks ?? []).filter(item => item.signal_group_id === id).map(item => item.id);
    const redDisplay = signal?.red_display === "arrow" ? "紅箭頭" : signal?.red_display === "circular" ? "圓形紅燈" : null;
    const name = readableSignalGroup(id);
    const label = [role, name, redDisplay].filter(Boolean).join("・");
    return { cls: signal?.state ?? "", text: label,
      title: [name === id ? null : `號誌群組 ${id}`, signal?.state === "permissive_green" ? "需讓行綠燈：可通行，但須讓幹道車" : SIGNAL_LABELS[signal?.state] ?? signal?.state,
        spec?.source_node_id ? `控制節點 ${spec.source_node_id}` : null, spec?.source_crossing_node_id ? `穿越節點 ${spec.source_crossing_node_id}` : null,
        crossings.length ? `行穿線 ${crossings.join("、")}` : null].filter(Boolean).join("\n") };
  })],
  ["待轉區", observation => Object.entries(observation.waiting_areas ?? {}).map(([id, area]) => {
    const occupied = area.slots.filter(slot => slot.agent_id !== null).length;
    return { cls: occupied === area.capacity ? "red" : occupied ? "amber" : "off", text: `${id} ${occupied}/${area.capacity}`,
      title: area.slots.filter(slot => slot.agent_id !== null).map(slot =>
        [slot.channel_id, `第 ${slot.slot + 1} 格`, slot.agent_id].filter(Boolean).join("・")).join("\n") };
  })],
  ["庇護島", (observation, map) => (map?.pedestrian_network?.refuges ?? []).map(spec => {
    const state = refugeState(spec.id, observation, map);
    const full = Number.isFinite(state.capacity) && state.count >= state.capacity;
    return { cls: full ? "red" : state.count ? "amber" : "off",
      text: `${spec.id} ${state.count}${Number.isFinite(state.capacity) ? `/${state.capacity}` : ""} 人${state.waiting.length ? `・${state.waiting.length} 人等名額` : ""}`,
      title: [state.on.length ? `島上：${state.on.join("、")}` : null, state.heading.length ? `穿越中前往：${state.heading.join("、")}` : null,
        state.waiting.length ? `等名額：${state.waiting.join("、")}` : null].filter(Boolean).join("\n") };
  })],
  ["平交道", (observation, map) => (observation.rail_crossings ?? []).map(crossing => {
    const spec = map?.rail_crossings?.find(item => item.id === crossing.id);
    return { cls: RAIL_CLASS[crossing.phase] ?? "", text: `${crossing.id}・${RAIL_PHASES[crossing.phase] ?? crossing.phase}`
      + (crossing.train_ids?.length ? `・${crossing.train_ids.join("、")}` : ""),
      title: (spec?.trains ?? []).map(train => `${train.id} 警報 ${tickSeconds(train.warning_tick)}・進入 ${tickSeconds(train.enter_tick)}`
        + `・離開 ${tickSeconds(train.exit_tick)}・開放 ${tickSeconds(train.reopen_tick)}`).join("\n")
        + (spec?.approach_speed_mps ? `\n接近速度 ${kmh(spec.approach_speed_mps)}` : "") };
  })],
  ["單線路段", (observation, map) => (observation.single_lane_sections ?? []).map(state => {
    const spec = map?.single_lane_sections?.find(item => item.id === state.id);
    const inside = (observation.agents ?? []).filter(agent => agent.movement_id && spec?.movement_ids?.includes(agent.movement_id)).map(agent => agent.id);
    return { cls: state.permitted_movement_id ? "green" : inside.length ? "yellow" : "off",
      text: `${state.id} ${state.permitted_movement_id ? `▶ ${state.permitted_movement_id}` : inside.length ? `占用 ${inside.join("、")}` : "空"}`
        + (state.priority_movement_id ? `・上坡優先 ${state.priority_movement_id}` : ""),
      title: spec ? [`退讓 ${spec.yield_setback_m} m`, `接近 ${spec.approach_distance_m} m`, `出口淨空 ${spec.exit_clearance_m} m`,
        `清空 ${spec.clearance_ticks} 步`, spec.max_convoy_vehicles ? `車隊上限 ${spec.max_convoy_vehicles}` : null, `管制 ${spec.control_source}`]
        .filter(Boolean).join("\n") : "" };
  })],
  ["道路事故", observation => (observation.road_incidents ?? []).map(incident => {
    const m = incident.measurements ?? {};
    const notes = [m.remaining_width_m !== undefined ? `淨寬 ${m.remaining_width_m} m` : null,
      m.debris_depth_m !== undefined ? `堆積 ${Math.round(m.debris_depth_m * 100)} cm` : null,
      m.slope_displacement_m !== undefined ? `位移 ${Math.round(m.slope_displacement_m * 100)} cm` : null,
      m.debris_volume_m3 !== undefined ? `體積 ${m.debris_volume_m3} m³` : null,
      m.surface_offset_m !== undefined ? `錯位 ${Math.round(m.surface_offset_m * 100)} cm` : null].filter(Boolean);
    return { cls: EFFECT_CLASS[incident.effect] ?? "", text: `${INCIDENT_KINDS[incident.kind] ?? incident.kind} ${incident.id}・${EFFECT_LABELS[incident.effect] ?? incident.effect}`
      + (Number.isFinite(incident.speed_limit_mps) ? ` ${kmh(incident.speed_limit_mps)}` : "") + `・${(incident.lane_ids ?? []).join("、")}`,
      title: notes.join("・") };
  })],
  ["路面", observation => (observation.surface_patches ?? []).map(patch => ({ cls: patch.kind === "water" ? "blue" : "amber",
    text: `${PATCH_KINDS[patch.kind] ?? patch.kind} ${patch.id}・抓地 ${Math.round((patch.grip_scale ?? 1) * 100)}%`,
    title: patch.source_agent_id ? `來源 ${patch.source_agent_id}` : "" }))],
  ["施工標線", observation => {
    const active = observation.active_lane_change_restriction_ids ?? [];
    return active.length ? [{ cls: "amber", text: `施工標線 ${active.length} 段`, title: active.join("\n") }] : [];
  }],
  // Mount status for any sensor type; detection counts for radar only (lidar returns change with every vehicle).
  ["感測器", observation => (observation.range_measurements ?? []).filter(item => item.type === "radar" || SENSOR_STATUS[item.status]).map(item => {
    if (SENSOR_STATUS[item.status]) {
      return { cls: item.status === "mount_damaged" ? "red" : "off", text: `${item.sensor_id} ${SENSOR_STATUS[item.status]}`,
        title: item.status === "mount_damaged" ? "安裝零件受損，量測不可用" : "載具不在場或不能取樣" };
    }
    const count = item.detections?.length ?? 0;
    const attenuation = Math.max(0, ...(item.detections ?? []).map(d => d.rain_attenuation_db ?? 0));
    return { cls: count ? "violet" : "red", text: `${item.sensor_id} ${count ? `${count} 目標` : "0 回波"}`,
      title: count ? `雨衰 ${attenuation.toFixed(2)} dB` : (observation.weather?.ambient?.condition ?? "") };
  })],
  ["視線", observation => (observation.driver_visibility ?? []).flatMap(view => {
    if (view.status !== "ok") return [{ cls: "off", text: `${view.agent_id ?? view.observer_id} ${VISIBILITY_STATUS[view.status] ?? view.status}` }];
    return (view.targets ?? []).map(target => ({
      cls: { visible: "green", attenuated: "amber", occluded: "red" }[target.status] ?? "off",
      text: `${view.agent_id ?? view.observer_id} → ${target.target_id} ${VISIBILITY_STATUS[target.status] ?? target.status}`,
      title: [Number.isFinite(target.clear_rays) ? `無遮蔽射線 ${target.clear_rays}／3，可見 ${target.visible_rays ?? 0}／3` : null,
        target.blocker_ids?.length ? `遮蔽物 ${target.blocker_ids.join("、")}` : null].filter(Boolean).join("\n"),
    }));
  })],
];

function renderSignals() {
  const host = $("#signalsBody");
  const observation = app.lastSample?.observation ?? {};
  const map = app.lastSample?.scene?.map;
  const nodes = [];
  for (const [group, provider] of STATUS_PROVIDERS) {
    const chips = provider(observation, map);
    if (!chips.length) continue;
    if (nodes.length || group !== "號誌") nodes.push(el("span", { class: "group", text: group }));
    for (const chip of chips.slice(0, 120)) nodes.push(el("span", { class: `signal ${chip.cls}`, title: chip.title || "" }, el("i"), chip.text));
    if (chips.length > 120) nodes.push(el("span", { class: "hint", text: `另有 ${chips.length - 120} 組` }));
  }
  host.replaceChildren(...(nodes.length ? nodes : [el("span", { class: "hint", text: "這個場景沒有號誌或管制設施。" })]));
}

function focusEvent(event, target = {}) {
  const source = app.source;
  if (!source) return;
  const preferredActor = target.movementId ? null : target.actorId ?? event.ids?.[0];
  const recorded = source.eventFrame?.(event, preferredActor);
  const comparisonBounds = comparison.viewBounds(source);
  const duration = comparisonBounds ?? source.duration;
  const inRecording = duration && Number.isFinite(event.time) && event.time >= duration.start - 1e-6 && event.time <= duration.end + 1e-6;
  const seek = source.capabilities.seek && (inRecording || !comparisonBounds && recorded);
  if (seek) {
    source.pause();
    source.seek(recorded?.time ?? event.time);
    limitComparison(source);
  }

  // The sandbox seek returns on its worker's next packet. Its current pose may belong to another time.
  const waitingForSandbox = seek && source.kind === "sandbox";
  const observation = recorded?.observation ?? (waitingForSandbox ? null : app.lastSample?.observation);
  const scene = recorded?.scene ?? app.lastSample?.scene ?? source.scene;
  const focus = resolveEventFocus(event, scene, observation, target);
  select(focus.actorId);
  app.eventPosition = focus.position;
  app.eventMovement = focus.movementPath?.length > 1 ? { scene, path: focus.movementPath } : null;
  timeline.showDetails(event, { ...focus, scene, sampleTime: recorded?.time, movementId: target.movementId,
    actorPresent: waitingForSandbox ? undefined : focus.actorPresent, isLive: source.kind === "live",
    outsideRecording: source.capabilities.seek && !seek });
}

// --- frame loop ----------------------------------------------------------------------------------
function updateTrails(observation, time) {
  if (!display.showTrails) return;
  const agents = observation.agents;
  if (time - (app.lastTrailTime ?? -1) < 0.25 && time >= (app.lastTrailTime ?? 0)) return;
  app.lastTrailTime = time;
  const limit = agents.length > 400 ? 0 : 400;
  const keep = new Set();
  for (const agent of agents) {
    if (agent.type === "obstacle") continue;
    if (agent.id !== app.selectedId && keep.size >= limit) continue;
    keep.add(agent.id);
    let points = app.trails.get(agent.id);
    if (!points) app.trails.set(agent.id, points = []);
    points.push([agent.position_m[0], agent.position_m[1], agent.position_m[2] + 0.15]);
    if (points.length > 48) points.shift();
  }
  for (const id of app.trails.keys()) if (!keep.has(id)) app.trails.delete(id);
}

function collectMarkers() {
  const events = app.source?.events ?? [];
  if (app.eventCursor > events.length) app.eventCursor = 0;
  for (let i = app.eventCursor; i < events.length; i++) {
    const event = events[i];
    if (!event.important || !event.position) continue;
    if (event.category !== "collision" && event.raw?.type !== "near_miss" && event.category !== "meeting") continue;
    // Pillars mark impacts only; disabled vehicles get an amber ring, clearances a short green one.
    if (event.marker === "cleared") {
      app.markers.push({ position: event.position, age: 0, life: 2.5, color: "#6fd08c", kind: "cleared" });
      continue;
    }
    if (event.marker === "disabled") {
      app.markers.push({ position: event.position, age: 0, life: 5, color: "#f0a35e", kind: "disabled" });
      continue;
    }
    // The red pillar is for actual impacts (the same types the collision count uses); other collision-category
    // events (part states, debris, settling) get no marker.
    if (event.category === "collision" && !IMPACT_TYPES.has(event.raw?.type)) continue;
    app.markers.push({ position: event.position, age: 0, life: event.category === "collision" ? 8 : 3,
      color: EVENT_COLORS[event.category], kind: event.category === "collision" ? "contact" : event.category });
  }
  for (let i = app.eventCursor; i < events.length; i++) {
    const event = events[i];
    if (event.raw?.type === "near_miss" && event.position) {
      app.markers.push({ position: event.position, age: 0, life: 2.5, color: "#ffcc4d", kind: "near_miss" });
    }
  }
  app.eventCursor = events.length;
  if (app.markers.length > 200) app.markers.splice(0, app.markers.length - 200);
}

// Lane state overlay input: incident effects other than closure (closed lanes come from closed_lane_ids), and
// local blockages from physics-owned bodies (wrecks, struck pedestrians, loose objects) around their position.
function laneStates(observation) {
  const states = [];
  for (const incident of observation.road_incidents ?? []) {
    if (incident.effect === "closed") continue;
    for (const laneId of incident.lane_ids ?? []) states.push({ laneId, kind: `incident_${incident.effect}` });
  }
  const blockers = [...(observation.agents ?? []).filter(agent => agent.physics_state || agent.damage?.disabled), ...(observation.objects ?? [])];
  for (const body of blockers) {
    for (const laneId of body.blocked_lane_ids ?? []) {
      states.push({ laneId, kind: "blocked", center: body.position_m, half: (body.length_m ?? 1) / 2 + 2 });
    }
  }
  return states;
}

// Tow bar ends: rear of the tow truck to the front of the wreck it pulls.
function towLinks(observation) {
  const agents = observation.agents ?? [];
  const links = [];
  for (const wreck of agents) {
    if (!wreck.tow_vehicle_id) continue;
    const tow = agents.find(agent => agent.id === wreck.tow_vehicle_id);
    if (!tow) continue;
    const end = (agent, sign) => [agent.position_m[0] + Math.cos(agent.yaw_rad) * agent.length_m / 2 * sign,
      agent.position_m[1] + Math.sin(agent.yaw_rad) * agent.length_m / 2 * sign, agent.position_m[2]];
    const towRear = end(tow, -1);
    // Pick the wreck end nearer the truck (it may be pulled backwards).
    const front = end(wreck, 1), rear = end(wreck, -1);
    const near = Math.hypot(front[0] - towRear[0], front[1] - towRear[1]) <= Math.hypot(rear[0] - towRear[0], rear[1] - towRear[1]) ? front : rear;
    links.push([towRear, near]);
  }
  return links;
}

// Driver lines of sight: from the reported eye position to the middle sample height (55 %) of each target body.
const SIGHT_COLORS = { visible: [0.35, 0.82, 0.48, 0.9], attenuated: [0.9, 0.72, 0.3, 0.9], occluded: [1, 0.3, 0.23, 0.9], outside_view: [0.6, 0.62, 0.6, 0.5] };
function sightLines(observation) {
  const views = observation.driver_visibility;
  if (!views?.length) return null;
  const byId = new Map((observation.agents ?? []).map(agent => [agent.id, agent]));
  const lines = [];
  for (const view of views) {
    if (view.status !== "ok" || !Array.isArray(view.eye_position_m)) continue;
    for (const target of view.targets ?? []) {
      const agent = byId.get(target.target_id);
      const rgba = SIGHT_COLORS[target.status];
      if (!agent?.position_m || !rgba) continue;
      const height = agent.height_m ?? (agent.type === "pedestrian" ? 1.7 : 1.5);
      lines.push({ from: view.eye_position_m, to: [agent.position_m[0], agent.position_m[1], (agent.position_m[2] ?? 0) + height * 0.55], rgba });
    }
  }
  return lines;
}

// Co-simulation context:the outer simulator's roads outside the core zone, and the zone outline.
let externalCache = { source: null, bands: [] };
function externalBands(external) {
  if (!external) return [];
  if (externalCache.source === external) return externalCache.bands;
  const bands = (external.lanes ?? []).map(lane => ({ points: lane.points, width: lane.width_m ?? 3.2,
    rgba: [0.24, 0.26, 0.29, 0.85], lift: 0.02 }));
  if (external.zone?.polygon_m?.length) {
    const ring = [...external.zone.polygon_m, external.zone.polygon_m[0]];
    bands.push({ points: ring, width: 1.6, rgba: [0.95, 0.7, 0.25, 0.9], lift: 0.06, dash: [6, 4] });
  }
  externalCache = { source: external, bands };
  return bands;
}

// Particle emitters for the renderer (effects.js): crash bursts from the contact events, vehicle fires from a
// package's physics sidecar. Agent-driven effects (tyre smoke, damaged parts, sparks) come from the agents.
let burstCache = { source: null, events: null, count: 0, bursts: [] };
function effectEmitters(source, observation) {
  const events = source.events ?? [];
  // Keyed on the event array too: a live reset replaces it, and the catch-up can refill it past the old count.
  if (burstCache.source !== source || burstCache.events !== events || burstCache.count > events.length) {
    burstCache = { source, events, count: 0, bursts: [] };
  }
  for (let i = burstCache.count; i < events.length; i++) {
    const item = events[i], raw = item.raw;
    if (raw?.type !== "contact" || !item.position) continue;
    const time = Number.isFinite(raw.contact_time_ns) ? raw.contact_time_ns / 1e9 : item.time;
    if (!Number.isFinite(time)) continue;
    burstCache.bursts.push({ id: `${time.toFixed(3)}:${(raw.agent_ids ?? []).join("-")}`, position: item.position, time,
      speed: raw.relative_speed_mps ?? raw.closing_speed_mps, kind: raw.kind, ids: raw.agent_ids ?? [] });
  }
  burstCache.count = events.length;
  const t = observation.time_ns / 1e9;
  const bursts = burstCache.bursts.filter(burst => burst.time <= t + 1e-6 && t - burst.time < 40);
  for (const burst of bursts) {
    if (burst.ground !== undefined) continue;
    const agent = observation.agents?.find(row => burst.ids.includes(row.id) && row.type !== "pedestrian" && Array.isArray(row.position_m));
    burst.ground = agent ? agent.position_m[2] ?? 0 : burst.position[2] - 0.5;
  }
  return { time: t, bursts, fires: (source.effects ?? []).filter(effect => effect.kind === "vehicle_fire" && Array.isArray(effect.position_m)) };
}
let lastFrame = performance.now();
let lastUi = 0;
function frame(now) {
  if (app.modalSurface?.() || app.regionPanel?.isOpen() || app.builderPanel?.isOpen()) {
    lastFrame = now;
    requestAnimationFrame(frame);
    return;
  }
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  renderer.adapt(now - lastFrame);
  lastFrame = now;
  app.frameTimes.push(now);
  while (app.frameTimes.length && now - app.frameTimes[0] > 1000) app.frameTimes.shift();
  const source = app.source;
  if (source) {
    source.advance?.(dt);
    limitComparison(source);
    const sample = source.sample();
    if (sample) {
      app.lastSample = sample;
      const driving = !app.eventPosition && isDrivingView(renderer.camera.mode);
      const tunnelCutaway = display.tunnelCutaway || (driving && sample.scene.map.lanes?.some(lane => lane.road_class === "tunnel"));
      const key = `${sample.sceneKey}|${!!tunnelCutaway}|${display.showGuides}`;
      if (key !== app.sceneKey) {
        app.sceneKey = key;
        const bounds = renderer.setScene(sample.scene, { showGuides: display.showGuides, tunnelCutaway });
        renderSceneInfo(sample.scene);
        syncCutaway();
        $("#mergeFrameButton").hidden = !renderer.built?.mergeBounds;
        if (app.framedFor !== sample.sceneKey.split(":").slice(0, 2).join(":")) {
          app.framedFor = sample.sceneKey.split(":").slice(0, 2).join(":");
          if (!app.preserveCamera && !(app.focusMerge && frameMerge())) {
            renderer.camera.frame(bounds);
            if (!driving) setCamera("orbit");
          }
          app.focusMerge = false;
          app.preserveCamera = false;
        }
        // Keep (or attach) real scenery for geo-registered scenes; drop it when the origin changes.
        const origin = originOf(sample.scene);
        const originKey = origin ? `${origin.lat},${origin.lon}` : null;
        if (app.scenery.pending) applyScenery(app.scenery.pending);
        else if (app.scenery.data && originKey !== app.scenery.origin) {
          if (originKey && app.scenery.path) applyScenery(app.scenery.path);
          else { renderer.setScenery?.(null); app.scenery.data = null; app.scenery.origin = null; sceneryStatus("場景已變更，實景已移除。"); }
        }
      }
      if (app.eventPosition) {
        setCamera("orbit");
        renderer.camera.target = app.eventPosition;
        renderer.camera.distance = Math.min(renderer.camera.distance, 60);
        app.eventPosition = null;
      }
      const observation = sample.observation;
      const agents = bodiesOf(observation);
      const focus = driving ? drivingFocus(agents, app.selectedId, app.drivingId) : null;
      if (driving) app.drivingId = focus?.id ?? null;
      const path = focus ? drivingPath(renderer.getDrivingMap(), focus, observation.closed_lane_ids) : null;
      const look = viewWeather(observation.weather);
      updateTrails(observation, observation.time_ns / 1e9);
      collectMarkers();
      for (const marker of app.markers) marker.age += dt;
      app.markers = app.markers.filter(marker => marker.age < marker.life);
      renderer.render({
        agents,
        drivingFocus: focus,
        drivingPath: path,
        signals: observation.signals,
        timeNs: observation.time_ns,
        closedLaneIds: observation.closed_lane_ids,
        laneStates: laneStates(observation),
        railCrossings: observation.rail_crossings ?? null,
        singleLane: observation.single_lane_sections ?? null,
        directors: observation.directors ?? null,
        surfacePatches: observation.surface_patches ?? null,
        restrictionIds: observation.active_lane_change_restriction_ids ?? null,
        tows: towLinks(observation),
        sightLines: sightLines(observation),
        effects: display.showEffects ? effectEmitters(source, observation) : null,
        weather: look.weather,
        timeOfDay: look.timeOfDay,
        skids: observation.skids ?? null,
        layers: { scenery: display.showScenery, overlapFade: display.overlapFade, selectionFade: display.selectionFade, cutawayM: app.cutawayM },
        measurementPoints: measurementPoints(sample.scene, observation),
        toolBands: [...externalBands(sample.external), ...(tools.update(sample) ?? []),
          ...(app.eventMovement?.scene === sample.scene ? [{ points: app.eventMovement.path, width: 1.15, rgba: [0.56, 0.83, 0.87, 0.9] }] : [])],
        selectedId: app.selectedId,
        markers: display.showMarkers ? app.markers : [],
        trails: display.showTrails ? app.trails : null,
        colorMode: display.colorMode,
        showShadows: display.showShadows,
        showGuides: display.showGuides,
        showGrid: display.showGrid,
      }, dt);
      updateOverlay(agents);
      updateDrivingHud(focus, path);
    } else {
      renderer.render({ agents: [] }, dt);
      updateDrivingHud(null, null);
    }
  } else {
    renderer.render({ agents: [] }, dt);
  }
  if (now - lastUi > 200) {
    lastUi = now;
    updateUi();
  }
  requestAnimationFrame(frame);
}

function updateDrivingHud(focus, path) {
  const mode = DRIVING_LABELS[renderer.camera.mode];
  $("#drivingHud").hidden = !mode;
  if (!mode) return;
  const speed = focus?.speed ?? focus?.speed_mps;
  const label = path ? PATH_LABELS[path.kind] : focus ? "目前沒有引導線" : "";
  const fields = [
    ["#drivingMode", mode],
    ["#drivingSpeed", Number.isFinite(speed) ? String(Math.round(speed * 3.6)) : "—"],
    ["#drivingTarget", focus ? `${typeLabel(focus, "車輛")} · ${focus.id}` : "等待車輛進入場景"],
    ["#drivingPath", label],
  ];
  for (const [selector, value] of fields) {
    const node = $(selector);
    if (node.textContent !== value) node.textContent = value;
  }
  const badge = $("#drivingPath");
  const kind = path?.kind ?? "";
  if (badge.dataset.kind !== kind) badge.dataset.kind = kind;
  badge.hidden = !label;
}

function updateOverlay(agents) {
  const label = $("#agentLabel");
  const agent = app.selectedId ? agents.find(item => item.id === app.selectedId) : null;
  const point = agent && renderer.camera.mode !== "ego" && !isDrivingView(renderer.camera.mode)
    ? renderer.project([agent.position_m[0], agent.position_m[1], agent.position_m[2] + (agent.height_m ?? 1.5) + 0.6]) : null;
  if (point) {
    label.hidden = false;
    label.style.left = `${point[0]}px`;
    label.style.top = `${point[1]}px`;
    label.textContent = `${agent.objectId ?? agent.id}・${(agent.speed * 3.6).toFixed(0)} km/h`;
  } else label.hidden = true;
  const metersPerPixel = renderer.metersPerPixel();
  const bar = $("#scaleBar");
  if (metersPerPixel) {
    const target = metersPerPixel * 120;
    const nice = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find(value => value >= target * 0.6) ?? 5000;
    bar.hidden = false;
    bar.querySelector("span").style.width = `${nice / metersPerPixel}px`;
    bar.querySelector("em").textContent = nice >= 1000 ? `${nice / 1000} km` : `${nice} m`;
  } else bar.hidden = true;
}

function updateUi() {
  comparison.update();
  const source = app.source;
  const fps = app.frameTimes.length;
  const stats = renderer.stats;
  const playing = source?.status === "playing";
  const play = $("#playButton");
  if (play.dataset.state !== String(playing)) {
    play.dataset.state = String(playing);
    play.textContent = playing ? "⏸" : "▶";
    play.title = playing ? "暫停（空白鍵）" : "播放（空白鍵）";
    play.setAttribute("aria-label", playing ? "暫停" : "播放");
  }
  if (!source) {
    $("#hud").replaceChildren(el("div", { class: "hud-debug", text: `${fps} fps` }));
    return;
  }
  const time = source.time ?? 0;
  const comparisonBounds = comparison.viewBounds(source);
  const { start, end } = comparisonBounds ?? source.duration ?? { start: 0, end: 0 };
  markers.update(source, { start, end }, Boolean(comparisonBounds));
  if (!scrubbing && source.capabilities.seek) {
    scrubber.min = start;
    scrubber.max = Math.max(end, start + 0.01);
    scrubber.step = 0.05;
    scrubber.value = time;
  }
  const offset = comparisonBounds ? start : 0;
  $("#timeLabel").textContent = `${(time - offset).toFixed(1)} s${source.capabilities.seek ? ` / ${(end - offset).toFixed(1)} s` : ""}`;
  const review = source.kind === "sandbox" && source.review;
  $("#liveButton").hidden = !review;
  $("#reviewLabel").textContent = review ? "回看錄製內容（按「回到即時」繼續）"
    : source.kind === "sandbox" ? (source.perf?.runUntil ? `快轉至 ${source.perf.runUntil.toFixed(0)} s` : playing ? "即時模擬中" : "已暫停")
      : source.kind === "replay" ? "重播檔（可拖曳時間軸）" : "核心即時";
  const perf = source.perf;
  const lines = [`${fps} fps・解析度 ${(stats.scale * 100).toFixed(0)}%`,
    `物件 ${stats.agents}（細 ${stats.drawn - stats.proxies}・簡 ${stats.proxies}・略 ${stats.culled}）`];
  let summary = "";
  let behindNote = null;
  if (!perf) {
    $("#perfDetail").replaceChildren(...[
      ["畫面", `${fps} fps・解析度 ${(stats.scale * 100).toFixed(0)}%`], ["繪製", `細 ${stats.drawn - stats.proxies}・簡 ${stats.proxies}・略 ${stats.culled}`],
    ].flatMap(([key, value]) => [el("span", { text: key }), el("b", { text: value })]));
  }
  if (perf) {
    const target = perf.rate === "max" || perf.runUntil ? "全速" : `×${perf.rate}`;
    const achieved = `×${perf.achieved.toFixed(perf.achieved < 10 ? 1 : 0)}`;
    lines.unshift(`模擬 ${target}・實際 ${achieved}・每步 ${perf.stepMs.toFixed(2)} ms`);
    if (perf.behind) behindNote = "⚠ 電腦算不過來，模擬比設定的速度慢";
    summary = perf.rate === "max" || perf.runUntil ? "速度 全速" : `速度 ${perf.rate}×`;
    if (perf.behind) summary += `（實際 ${perf.achieved.toFixed(perf.achieved < 10 ? 1 : 0)}×）`;
    $("#perfDetail").replaceChildren(...[
      ["模擬時間", `${perf.simTime.toFixed(1)} s`], ["目標速率", target], ["實際速率", achieved], ["每步運算", `${perf.stepMs.toFixed(2)} ms`],
      ["錄製", `${perf.recordFrames} 幀・${perf.recordMB.toFixed(1)} MB`], ["錄製範圍", `${perf.recordedFrom.toFixed(1)}～${perf.recordedTo.toFixed(1)} s`],
      ["畫面", `${fps} fps・解析度 ${(stats.scale * 100).toFixed(0)}%`], ["繪製", `細 ${stats.drawn - stats.proxies}・簡 ${stats.proxies}・略 ${stats.culled}`],
    ].flatMap(([key, value]) => [el("span", { text: key }), el("b", { text: value })]));
  }
  // The numbers (fps, step time, object counts) stay in the page but are only shown with the 「顯示效能與除錯資訊」 option; a
  // slow-machine warning is always visible. Tests and the 顯示 tab read the same text.
  $("#hud").replaceChildren(...lines.map(line => el("div", { class: "hud-debug", text: line })), ...(behindNote ? [el("div", { class: "warn", text: behindNote })] : []));
  if (display.showDebug) summary = summary ? `${summary}・${fps} fps` : `${fps} fps`;
  const pill = $("#perfSummary");
  pill.textContent = summary;
  pill.hidden = !summary;
  pill.className = `pill mono${perf?.behind ? " warn" : ""}`;
  if (source.message) toast(source.message, true), source.message = "";
  if (source.notice) toast(source.notice), source.notice = "";
  renderMetrics();
  renderSignals();
  timeline.update();
  renderSelected();
}

// --- startup -------------------------------------------------------------------------------------
syncDisplayControls();
requestAnimationFrame(frame);

const core = new CorePanel($("#coreHost"), {
  onConnectLive: connectLive,
  onOpenRun: openRun,
  onRunsChanged: runs => renderRuns(runs),
  onOsmFiles: fillSceneryFiles,
  onConnection: ok => {
    if (!app.serverAvailable) return;
    const status = $("#serverStatus");
    status.textContent = ok ? "服務：已連線" : "服務：連線中斷（重試中）";
    status.className = `pill ${ok ? "ok" : "warn"}`;
  },
  onShowTemplates: () => layout.selectTab("scenes", { focus: true }),
  toast,
});
app.corePanel = core;

// Start page and full-screen map. While it is open the WebGL loop and the global shortcuts stand down (app.modalSurface).
app.mapHome = createMapHome({
  root: $("#mapHome"), start: $("#emptyState"), layout: $(".layout"), hide: [$("#viewport"), $("#workspaceTransport")],
  beforeOpen() {
    app.regionPanel?.setOpen(false);
    app.builderPanel?.setOpen(false);
    layout.closeDrawer({ restoreFocus: false });
  },
  onOpenRun: (name, osm) => openRun(name, osm),
  onOpenSite(options) {
    layout.selectTab("core", { focus: true });
    // Bring the filled-in form (with 預覽場景 and 執行場景) into view; it sits below the core status and recent jobs.
    const details = core.editSite(options);
    details?.scrollIntoView?.({ block: "start" });
    // The map page is still closing at this point; scroll again once the drawer has its final layout.
    requestAnimationFrame(() => details?.scrollIntoView?.({ block: "start" }));
    return details;
  },
  examples: () => library.items(),
  onOpenExample: (id, options) => { layout.selectTab("scenes"); if (!library.launch(id, options)) toast("找不到這個範例。", true); },
  runLabel: runDisplayTitle, toast, staticSite,
});
app.modalSurface = () => app.mapHome.isOpen();

// 怎麼用 on the start page: text steps plus the optional clips in media/. The open state is remembered; the help card links here.
const HOWTO_KEY = "junction-studio.howto-closed";
const howtoBox = $("#homeHowtoBox");
try { howtoBox.open = localStorage.getItem(HOWTO_KEY) !== "1"; } catch { /* storage blocked: stays open */ }
howtoBox.addEventListener("toggle", () => { try { localStorage.setItem(HOWTO_KEY, howtoBox.open ? "0" : "1"); } catch { /* not remembered */ } });
mountHowto($("#homeHowto"), staticSite ? { steps: STATIC_HOWTO_STEPS } : {}).catch(error => console.warn("how-to clips unavailable", error));
$("#helpHowto").addEventListener("click", () => {
  $("#homeButton").click();
  howtoBox.open = true;
  howtoBox.scrollIntoView({ block: "start" });
});

// 首頁: closes the map, the builder, the region map and any drawer, pauses the scene and shows the start page. A loaded scene
// stays loaded: 回到目前場景 on the start page brings it back (playing again if it was playing).
let resumePlaying = false;
$("#homeButton").addEventListener("click", () => {
  app.regionPanel?.setOpen(false);
  app.builderPanel?.setOpen(false);
  layout.closeDrawer({ restoreFocus: false });
  resumePlaying = app.source?.status === "playing";
  if (resumePlaying) app.source.pause();
  $("#homeResume").hidden = !app.source;
  $("#resumeName").textContent = app.source ? $("#sourceName").textContent : "";
  app.mapHome.goHome();
  $("#homeStart").querySelector(app.source ? "#resumeScene" : "#openAtlas")?.focus();
});
$("#resumeScene").addEventListener("click", () => {
  app.mapHome.resume();
  $("#homeResume").hidden = true;
  if (resumePlaying && app.source?.status !== "playing") app.source?.play();
  resumePlaying = false;
});
app.mapHome.setRuns(app.runs);

function enableRegionMap(entry) {
  const toggle = $("#regionMode"), card = $("#regionFromScenes");
  const panel = createRegionPanel($("#regionPanel"), {
    entry,
    onToggle(open) {
      if (open) app.mapHome?.setOpen(false); // before this panel hides #viewport
      layout.closeDrawer({ restoreFocus: false });
      $(".layout").classList.toggle("is-region-map", open);
      $("#viewport").hidden = $("#workspaceTransport").hidden = open;
      toggle.setAttribute("aria-pressed", String(open));
      toggle.textContent = open ? "框選地圖" : "回到框選地圖";
      toggle.setAttribute("aria-label", toggle.textContent);
      if (!open) toggle.focus();
    },
    onReplay: (name, osm, engine) => openRun(name, osm, { autoplay: true, engine }),
    onComplete(message) {
      toast(message);
      core.poll();
    },
  });
  app.regionPanel = panel;
  toggle.addEventListener("click", () => { app.builderPanel?.setOpen(false); panel.setOpen(!panel.isOpen()); });
  card.addEventListener("click", () => { app.builderPanel?.setOpen(false); panel.setOpen(true); });
  toggle.hidden = card.hidden = false;
}

// The 蓋路 screen (design section 4): loaded the first time it is opened, so a page without the service never fetches it.
function enableBuilder() {
  const toggle = $("#builderMode");
  let panel = null;
  const label = text => { toggle.textContent = text; toggle.setAttribute("aria-label", text); };
  async function ensure() {
    if (!panel) {
      const { createBuilderPanel } = await import("./ui/builder-panel.js");
      panel = createBuilderPanel($("#builderPanel"), {
        onToggle(open) {
          if (open) { app.regionPanel?.setOpen(false); app.mapHome?.setOpen(false); }
          layout.closeDrawer({ restoreFocus: false });
          $(".layout").classList.toggle("is-builder", open);
          $("#viewport").hidden = $("#workspaceTransport").hidden = open;
          toggle.setAttribute("aria-pressed", String(open));
          label(open || !panel?.hasContent() ? "自己畫路" : "回到編輯");
          if (!open) { toggle.focus(); refreshCustomScenarios(); }
        },
        // The run just finished: refresh the run list first so the replay opens with its readable title (the C++ tag).
        async onReplay(name) {
          const status = await fetch("/studio-api/status").then(response => response.json()).catch(() => null);
          if (status?.runs) renderRuns(status.runs);
          return openRun(name, null, { autoplay: true, engine: "cpp" });
        },
        onComplete(message) {
          toast(message);
          core.poll();
        },
      });
      app.builderPanel = panel;
    }
    return panel;
  }
  app.ensureBuilder = ensure;
  toggle.addEventListener("click", async () => {
    await ensure();
    if (app.regionPanel?.isOpen()) app.regionPanel.setOpen(false);
    panel.setOpen(!panel.isOpen());
  });
  toggle.hidden = false;
  $("#homeBuilder").hidden = false;
}

// The header's two drawer buttons also work from the full-screen screens (builder, region map), whose layout hides the sidebars:
// the screen closes first, so the drawer that opens is the one on screen. (The map page does the same in map-home.js.)
for (const button of document.querySelectorAll("[data-open-drawer]")) {
  button.addEventListener("click", () => {
    if (app.regionPanel?.isOpen()) app.regionPanel.setOpen(false);
    if (app.builderPanel?.isOpen()) app.builderPanel.setOpen(false);
  }, true);
}

// The parameter library tab is static data, so it works offline too. The tree is built once here; a variant's table
// is built only when it is selected. (Not on first click: arrow keys also switch tabs.)
new LibraryPanel($("#libraryHost"), { library: LIBRARY, data: LIBRARY_DATA });

// The experiment tab needs the Studio server; its button stays hidden (see index.html) until the server answers.
// The mechanics and sensor charts (UI-8) read the replay that is open now.
const mechanicsPanel = new MechanicsPanel($("#mechanicsCharts"), { getSource: () => app.source, toast });
app.mechanicsPanel = mechanicsPanel;
const experimentResults = new ExperimentResults($("#experimentResults"), {
  // A replay from the results replaces the 3D view, so the overlay gets out of the way first.
  onOpenReplay: async (url, label, { mechanics = false } = {}) => {
    experimentResults.hide();
    const opened = await openReplay(progress => openReplayUrl(url, label, progress), label);
    if (mechanics && opened) mechanicsPanel.show();
  },
  toast,
});
const experiments = new ExperimentPanel($("#experimentHost"), {
  onOpenResults: id => experimentResults.show(id),
  onOpenMechanics: () => mechanicsPanel.show(),
  toast,
});
app.experimentPanel = experiments;
$("#tab-experiment").addEventListener("click", () => experiments.refresh());
if (app.source) core.setSource(app.source.kind, $("#sourceName").textContent);
(staticSite ? Promise.resolve(false) : core.init()).then(available => {
  app.serverAvailable = available;
  const status = $("#serverStatus");
  status.textContent = staticSite ? "靜態版（沙盒與本機重播）" : available ? "服務：已連線" : "服務：未啟動（沙盒需要服務；只能開啟本機檔案）";
  status.className = `pill ${available ? "ok" : "muted"}`;
  // A static export has no server, so the tab stays hidden; init() also answers false when the server is down.
  (staticSite || !available ? Promise.resolve(false) : experiments.init()).then(shown => {
    $("#tab-experiment").hidden = !shown;
  });
  if (!available) {
    renderRuns([]);
    library.setCoreUnavailable(staticSite);
    if (staticSite) startStaticSite();
  }
  else {
    library.setCore(core.catalog);
    const siteEntry = core.catalog.find(entry => entry.id === "package-site");
    if (siteEntry) enableRegionMap(siteEntry);
    enableBuilder();
    refreshCustomScenarios();
    fillSceneryFiles(core.osmFiles ?? []);
    const params = new URLSearchParams(location.search);
    const run = params.get("run");
    if (run) {
      app.focusMerge = params.get("focus") === "merge";
      openRun(run);
    }
    else if (params.get("live") === "1") connectLive().catch(error => toast(error.message, true));
  }
});

// The static site's own start-up: hide what needs the server, list the recordings, show the engine strip and the charts button.
async function startStaticSite() {
  hideServerScreens();
  // The toolbar's own note points at 「找場景」 and 「調整車流與設定」, which the static site does not have.
  tools.note.textContent = "重播不能改規則。可以改規則的是標示「JavaScript 沙盒」的場景（早期引擎，結果和 C++ 核心不同）。";
  staticUi.engineNote = mountEngineNote($("#viewport"));
  staticUi.mechanics = mountMechanicsButton($(".transport-tools"), { getSource: () => app.source, onOpen: () => mechanicsPanel.show() });
  const rows = await loadRecordings();
  staticUi.recordings = new Map(rows.map(row => [row.id, row]));
  library.setCore(rows.map(recordingEntry));
  library.setCoreUnavailable(true);
  adjustStartPage($("#homeStart"), rows, { onOpenRecording: row => openRecording(`${RECORDING_ID_PREFIX}${row.id}`) });
  staticUi.engineNote.show(app.source ? (app.source.kind === "sandbox" ? "sandbox" : "file") : null);
  staticUi.mechanics.update();
}

// Legend colors exposed for the display tab (state colors double as the maneuver ring colors).
void TYPE_COLORS;
void STATE_COLORS;
