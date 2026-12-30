// Junction Studio: one screen to run sandbox scenes, replay core runs, drive the live core and tune the view.
import { speedFactor, speedNumber, speedText, speedUnit, lengthText, localMeasures, sizeText } from "./units.js";
import { bindCameraControls } from "./render/camera.js";
import { drivingFocus, drivingPath, isDrivingView } from "./render/driving-view.js";
import { loadStudioMeshes } from "./render/mesh-assets.js";
import { Renderer, STATE_COLORS, TYPE_COLORS, agentState } from "./render/renderer.js";
import { walkLinkPath } from "./render/scene-builder.js";
import { COMPONENT_STATES, EFFECT_LABELS, EVENT_COLORS, INCIDENT_KINDS, OBJECT_KINDS, PATCH_KINDS, RAIL_PHASES, RIDER_ROLES, SENSOR_STATUS, SEVERITY,
  FAILURE_STATES, VISIBILITY_STATUS, WAIT_LABELS, measurementPoints, observedRefugeState, resolveEventFocus, bodiesOf, towLinks } from "./sources/common.js";
import { LiveSource } from "./sources/live.js";
import { RIDER_OUTCOMES } from "./sources/common.js";
// Behaviors of a separated rider (sandbox) shown in the selection card.
const RIDER_BEHAVIORS = { airborne: "Airborne", sliding: "Sliding", lying: "Down" };
import { openReplayFile, openReplayUrl } from "./sources/replay.js";
import { openSandbox } from "./sources/sandbox.js";
import { openPlaceLive } from "./sources/place-live.js";
import { createDriveUi } from "./ui/drive-ui.js";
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
import { runDisplayTitle, runOptionLabel, runTime, runTitle, snapshotName } from "./ui/run-label.js";
import { readableCrossing, readableSignalGroup } from "./ui/readable-ids.js";
import { makeNames } from "./ui/names.js";
import { houseWords } from "./scenery/house-types.js";
import { landmarkWords } from "./scenery/landmarks.js";
import { countryOf } from "./render/signal-styles.js";
import { countryData } from "./countries/index.js";
import { shareText } from "./ui/progress.js";
import { PHONE_WORKSPACE, initShell } from "./ui/shell.js";
import { createSelectionCard } from "./ui/selection-card.js";
import { incidentTracker } from "./accident-accounting.js";
import { junctionCard, junctionOfAgent, junctionTitle, laneName, placeJunctions, signalPlan } from "./place-junctions.js";
import { pickScene, sceneTargets } from "./ui/scene-pick.js";
import { iconSvg } from "./ui/icons.js";
import { buildForm, el } from "./ui/forms.js";
import { loadScenery, originOf } from "./scenery/osm-scenery.js";
import { readAhead, readStep } from "./scenery/ahead.js";
import { warmRealLook } from "./ui/warm-look.js";
import { createMapHome } from "./ui/map-home.js";
import { mountHowto } from "./ui/howto.js";
import { CONDITIONS } from "../../physics/weather.js";
import { blockServerRequests, isStaticSite } from "./static-mode.js";
import { freeTop, clearTarget } from "./ui/card-place.js";
import { BASE_LOOK, LOOK_KEYS, LOOK_REASONS, REAL_LOOK, chosenLook, lookFor, paintMode, pictureNote } from "./ui/view-look.js";
import { RECORDING_ID_PREFIX, RECORDING_TAG, STATIC_HOWTO_STEPS, adjustStartPage, hideServerScreens, isRecordingId, loadRecordings, mountEngineNote, mountMechanicsButton,
  recordingEntry, recordingUrl } from "./ui/static-site.js";

const $ = selector => document.querySelector(selector);
// The static site (GitHub Pages): no server behind the page. Requests for server paths fail at once instead of leaving the page.
const staticSite = isStaticSite();
if (staticSite) blockServerRequests();
let driveUi = null; // made below; stays null in the static export
const staticUi = { engineNote: null, mechanics: null, recordings: new Map() };
const STORAGE = "junction-studio-display";
const STATE_LABELS = { moving: "Moving", stopped: "Stopped", swerve: "Avoiding", yield: "Yielding", pass: "Passing", collided: "Crash", parked: "Parked", lane_change: "Lane change",
  physics: "Physics", held: "Waiting at incident" };
const TYPE_LABELS = { car: "Car", motorcycle: "Motorcycle", bicycle: "Bicycle", pedestrian: "Pedestrian", heavy_vehicle: "Heavy vehicle", bus: "Bus",
  articulated_vehicle: "Articulated truck", obstacle: "Obstacle", generic: "Other" };
// A library variant shows its own label (計程車, 市區公車, ...); class mode and non-sandbox sources keep the type label.
const typeLabel = (agent, fallback) => variantLabel(agent.variant) ?? TYPE_LABELS[agent.type] ?? fallback;
const CAMERA_KEYS = ["orbit", "top", "follow", "ego", "assist", "surround"];
const DRIVING_LABELS = { assist: "Assist", surround: "Surround" };
const PATH_LABELS = { route: "Planned route", lane: "Lane guidance", movement: "Junction guidance" };
const ROLE_LABELS = { tow_truck: "Tow truck", police: "Police", fire: "Fire engine", ambulance: "Ambulance" };
const ZONES = [["front", "Front"], ["rear", "Rear"], ["left", "Left"], ["right", "Right"]];
const PROFILE_BASIS = { survey: "Measured", design: "Designed", "terrain-model": "Terrain estimate", synthetic: "Synthetic" };
const SIGNAL_LABELS = { green: "Green", yellow: "Amber", red: "Red", red_yellow: "Red and amber", permissive_green: "Permissive green", flashing_red: "Flashing red", flashing_yellow: "Flashing amber", off: "Off" };
const CROSSING_ROLES = { motor: "Vehicle", pedestrian: "Pedestrian" };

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
// The naming of the scene that is open: rebuilt with its map, and fed what has been seen of its road users.
function names() {
  const scene = app.lastSample?.scene;
  if (!app.names || app.namesOf !== scene?.map || app.namesSource !== app.source) {
    app.namesSource = app.source;
    app.namesOf = scene?.map;
    app.names = makeNames({ map: scene?.map, colorOf: agent => (paintMode(display) === "natural" && agent.type ? renderer.agentColor(agent, "natural") : null) });
    app.namesEvents = 0;
    // Of a replay, a hundred of its frames: enough to have met nearly every road user, so that the event list can say what it was.
    const source = app.source, frames = source?.kind === "replay" ? source.frames?.length ?? 0 : 0;
    for (let i = 0; i < frames; i += Math.ceil(frames / 100)) app.names.see(source.frame(i).agents);
  }
  const events = app.source?.events ?? [];
  // A replay's events name road users who are not in the frame looked at.
  if (app.namesEvents < events.length) {
    app.names.see(events.slice(app.namesEvents).map(event => event.raw).filter(raw => raw?.agent_type).map(raw => ({ id: raw.agent_id, type: raw.agent_type })));
    app.namesEvents = events.length;
  }
  app.names.see(bodiesOf(app.lastSample?.observation));
  return app.names;
}

// The four look settings (view-look.js) are effective values here; storage keeps only what was chosen by hand.
const savedDisplay = JSON.parse(localStorage.getItem(STORAGE) ?? "{}");
const display = Object.assign({
  showShadows: true, showGuides: false, showGrid: false, showTrails: false,
  showMarkers: true, showEffects: true, tunnelCutaway: false, buildingDetails: true, quality: "auto", displayHz: "30", recordEvery: "2",
  viewWeather: "auto", timeOfDay: 13, timeFromSim: true,
  overlapFade: true, selectionFade: false, showDebug: false, shopSigns: true,
}, savedDisplay, { chosen: chosenLook(savedDisplay) });
Object.assign(display, BASE_LOOK, display.chosen);
const saveDisplay = () => localStorage.setItem(STORAGE, JSON.stringify({ ...display, ...BASE_LOOK, ...display.chosen }));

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
const gpuName = (() => {
  const gl = renderer.gl, info = gl?.getExtension("WEBGL_debug_renderer_info");
  return gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "") : "";
})();
let realismFailed = false;
let pictureSaid = "";
// Until the mesh index is in, the realistic view would draw the built-in stand-ins for a moment: vehicles wait instead.
let meshesSettled = false;
loadStudioMeshes().then(assets => renderer.setMeshAssets(assets)).finally(() => { meshesSettled = true; });
setTimeout(() => { meshesSettled = true; }, 10_000);

const app = {
  cutawayM: null, // cut-away height above ground (m); null = off. Not saved: it belongs to the scene on screen.
  scenery: { path: null, pending: null, data: null, origin: null },
  source: null,
  sceneKey: null,
  sandboxScenario: null,
  selectedId: null, // an agent or a loose object; follow, trails and the source use it
  picked: null, // a signal, lane or junction: { kind, id, point }
  drivingId: null,
  trails: new Map(),
  markers: [],
  eventCursor: 0,
  eventPosition: null,
  reveal: null, // a place just jumped to, to be brought clear of the open tray
  eventMovement: null,
  lastSample: null,
  framedFor: null,
  serverAvailable: false,
  sampleTime: 0,
  frameTimes: [],
};

const timeline = new EventTimeline($("#eventPanel"), focusEvent, text => names().plain(text), text => localMeasures(text, renderer.country));
const markers = new TimelineMarkers($("#timelineMarkers"), focusEvent);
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
    source.osm = osm ?? (sameSite ? app.source?.osm : null);
    setSource(source, source.name, { preserveCamera: sameSite });
    library.highlight(null);
    layout.closeDrawer();
  },
});

// City-builder traffic tools (sandbox only): signs, junction rules, lane connections, limits, timing. Their buttons live in the trays.
const tools = new TrafficTools($("#viewport"), { renderer, toast: (text, error) => toast(text, error), say: (id, word) => names().call(id, word), onOpenSettings: () => layout.selectTab("settings", { focus: true }),
  mounts: { roads: $("#roadTools"), traffic: $("#trafficTools"), events: $("#eventTools"), layers: $("#layerTools") } });
// A tray that opens puts the first-run help away (「?」 brings it back): the two would lie on each other.
const layout = initShell({ source: () => app.source, onTray: (tray, tab) => { if (tray) setHelp(false); tools.showTray(tab); } });
const selectionCard = createSelectionCard($("#selectionCard"), { onClose: () => select(null), names: () => names(),
  laneName: id => (app.lastSample?.scene?.map?.import_metadata ? laneName(app.lastSample.scene.map, id) : null) });
// A window that narrows to phone width with a card open: the card becomes a sheet, and the help gives way as on opening one.
window.matchMedia(PHONE_WORKSPACE).addEventListener("change", event => { if (event.matches && !$("#selectionCard").hidden) setHelp(false); });

// --- toast ---------------------------------------------------------------------------------------
let toastTimer = null;
function toast(text, error = false) {
  const node = $("#toast");
  node.textContent = names().plain(text);
  node.className = `toast${error ? " error" : ""}`;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, error ? 6000 : 2800);
  placeToast();
}
// A message never lies on an open tray or card: it would hide their buttons.
function placeToast() {
  const node = $("#toast");
  if (node.hidden) return;
  node.style.top = node.style.bottom = "";
  const rect = element => { const box = element.getBoundingClientRect(); return { x: box.x, y: box.y, w: box.width, h: box.height }; };
  const sheets = [...document.querySelectorAll("#workspacePanel:not([hidden]), #selectionCard:not([hidden]), .map-sheet:not([hidden]), .region-selection:not([hidden])")].map(rect);
  const box = rect(node);
  const y = freeTop(box, sheets, { top: $("#workspaceHeader").offsetHeight, bottom: window.innerHeight });
  if (y !== box.y) Object.assign(node.style, { top: `${y - node.offsetParent.getBoundingClientRect().y}px`, bottom: "auto" });
}

// --- sources -------------------------------------------------------------------------------------
function setSource(source, label, { preserveCamera = false } = {}) {
  if (app.source !== source) app.source?.dispose?.();
  ahead.drop();
  $("#sitePreviewDock").dispatchEvent(new Event("site-preview-dismiss"));
  app.source = source;
  app.sceneKey = app.building = null;
  app.framedFor = null;
  app.preserveCamera = preserveCamera;
  app.selectedId = null;
  app.picked = null;
  app.drivingId = null;
  app.lastSample = null;
  selectionCard.hide();
  layout.closePage({ sceneReplaced: true });
  $("#statusStrip").hidden = false;
  app.trails.clear();
  app.markers = [];
  app.eventCursor = 0;
  app.eventPosition = null;
  app.eventMovement = null;
  $("#sourceKind").textContent = { sandbox: staticSite ? "JS sandbox" : "Sandbox", replay: source.recording ? "C++ replay" : "Replay", live: "Live core", "place-live": "Continue run", "place-drive": "Driving" }[source.kind];
  $("#sourceKind").className = `badge ${source.kind}`;
  $("#sourceKind").title = SOURCE_KIND_HELP[source.kind] ?? "";
  $("#sourceName").textContent = label ?? source.name;
  $("#sourceName").title = source.kind !== "sandbox" ? "" : source.engine === "core" ? CORE_TIER_HELP : TIER_HELP;
  delete $("#sourceName").dataset.run;
  app.corePanel?.setSource(source.kind, label ?? source.name);
  $(".layout").classList.remove("no-source");
  $("#emptyState").hidden = true;
  $("#homeResume").hidden = true;
  // On a narrow window the card would cover the scene, so it starts closed there; 「?」 opens it.
  // Not over a drive: the driver is at the controls, and 「?」 is there.
  if (!helpDismissed() && !window.matchMedia(PHONE_WORKSPACE).matches && !["place-drive", "place-live"].includes(source.kind)) setHelp(true);
  else if (source.kind === "place-drive") setHelp(false);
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
  applyLook();
  staticUi.engineNote?.show(source.kind === "sandbox" ? "sandbox" : source.recording ? "recording" : "file");
  staticUi.mechanics?.update();
}

const SOURCE_KIND_HELP = {
  "place-drive": "Driving with C++",
  "place-live": "Continue from a recording",
  sandbox: "Interactive sandbox",
  replay: "Recorded run",
  live: "Connected to the C++ core",
};
const TIER_HELP = "Select Basic or Detailed in Display.";
const CORE_TIER_HELP = "C++ core unavailable.";
// The C++ core has one behaviour model, so only the JavaScript sandbox's scene name says which of its two tiers is running.
const sandboxLabel = (scenario, settings, source) => source.engine === "core" ? scenario.label
  : `${scenario.label}・${settings.fidelity === "detailed" ? "Detailed" : "Basic"}`;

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
    setSource(source, sandboxLabel(scenario, settings, source));
    highlightScenario(scenario.id);
    source.play();
    layout.closeDrawer();
  } catch (error) {
    toast(`沙盒啟動失敗：${error.message}`, true);
  }
}

// Returns the opened source, or null when loading failed or a later open request superseded this one.
// quiet: a step line on screen is already saying that the picture is being made ready, so the stage says nothing over it.
async function openReplay(promise, label, { quiet = false } = {}) {
  const progress = $("#loadProgress");
  const request = app.replayRequest = (app.replayRequest ?? 0) + 1;
  try {
    if (!quiet) {
      $("#stageNote").textContent = "Opening replay…";
      $("#stageNote").hidden = false;
    }
    const source = await promise((bytes, frames, total) => {
      if (request !== app.replayRequest) return;
      progress.textContent = `Reading ${(bytes / 1048576).toFixed(1)} MB・${frames} frames`;
      if (quiet) return;
      // The length of the file is known from the server (not for a file opened by hand): only then a share.
      $("#stageNote").textContent = ["Loading recording", total ? shareText(bytes / total) : `${(bytes / 1048576).toFixed(0)} MB`].join(" ");
    });
    if (request !== app.replayRequest) {
      source.dispose?.();
      return null;
    }
    $("#stageNote").hidden = true;
    progress.textContent = `${source.frames.length} frames・${source.events.length} events`;
    setSource(source, label);
    highlightScenario(null);
    layout.closeDrawer();
    return source;
  } catch (error) {
    if (request !== app.replayRequest) return null;
    $("#stageNote").hidden = true;
    progress.textContent = `Replay failed · ${error.message}`;
    toast(`Load failed · ${error.message}`, true);
    return null;
  }
}

async function connectLive(label = null) {
  const source = new LiveSource("/core");
  await source.connect();
  setSource(source, label ?? "Live core");
  highlightScenario(null);
  layout.closeDrawer();
  // Starting the core from the panel means "show me it running": do not leave it parked at t = 0.
  await source.play().catch(error => toast(`核心已連線，但無法開始播放：${error.message}`, true));
}

// --- scenes tab ----------------------------------------------------------------------------------
function highlightScenario(id) {
  library.highlight(id);
}

// Scenarios drawn in 蓋路 are listed in the 情境 tab beside the core cases (UI-4): "Start now" compiles and runs one on the C++ core,
// "Configure" opens it in the builder. The library only knows catalog entries, so each one gets the id `user-scenario:<scenario id>`.
const CUSTOM_PREFIX = "user-scenario:";
const isCustomScenario = id => typeof id === "string" && id.startsWith(CUSTOM_PREFIX);
const customId = id => id.slice(CUSTOM_PREFIX.length);

async function refreshCustomScenarios() {
  if (!app.serverAvailable) return;
  const rows = await fetch("/studio-api/scenarios").then(response => response.json()).then(body => body.scenarios ?? []).catch(() => []);
  library.setCore([...core.catalog, ...rows.map(row => ({ id: CUSTOM_PREFIX + row.id, label: row.name, group: "Custom scene", description: `自訂場景（蓋路）・${row.id}・只用 C++ 核心` }))]);
}

async function runCustomScenario(id) {
  toast("Build and run in C++");
  const answer = await fetch("/studio-api/scenarios/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) })
    .then(response => response.json()).catch(error => ({ ok: false, error: error.message }));
  if (!answer.run?.ok) {
    const { runFailureText } = await import("./ui/builder-validate.js");
    toast(answer.error ?? runFailureText(answer) ?? "Run failed", true);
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

// A saved run by its title, not its file name.
const runName = name => { const run = app.runs?.find(item => item.name === name); return run ? runDisplayTitle(run) : runDisplayTitle({ name }); };

function renderRuns(runs) {
  app.runs = runs ?? [];
  app.mapHome?.setRuns(app.runs);
  comparison.setRuns(runs ?? []);
  const host = $("#runList");
  host.replaceChildren();
  if (!runs?.length) {
    host.append(el("p", { class: "hint", text: app.serverAvailable ? "No runs yet." : "Start the Studio server." }));
    return;
  }
  for (const run of runs) {
    const meta = [runTime(run), `${(run.bytes / 1048576).toFixed(1)} MB`].filter(Boolean).join("・");
    const open = el("button", { title: [run.name, run.osm && `實景：${run.osm}`, run.engine === "cpp" && "C++ traffic engine"].filter(Boolean).join("\n"), dataset: { runName: run.name } },
      el("span", { text: runTitle(run) }), el("small", { text: meta }));
    open.addEventListener("click", () => openRun(run.name, run.osm ?? null));
    const remove = el("button", { class: "danger", title: "Delete", "aria-label": `刪除重播 ${runDisplayTitle(run)}`, text: "✕" });
    const failure = el("p", { class: "run-error", role: "alert", hidden: true });
    remove.addEventListener("click", async () => {
      if (!confirm(`刪除「${runDisplayTitle(run)}」？`)) return;
      failure.hidden = true;
      remove.disabled = true;
      try {
        const response = await fetch("/studio-api/runs/delete", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: run.name }) });
        const body = await response.json().catch(() => ({}));
        if (!response.ok || !Array.isArray(body.runs)) throw new Error(body.error || `服務回應異常（${response.status}）`);
        renderRuns(body.runs);
      } catch (error) {
        const reason = error instanceof TypeError ? "Server unavailable." : error.message;
        failure.textContent = `無法刪除重播：${reason}`;
        failure.hidden = false;
        failure.scrollIntoView({ block: "nearest" });
      } finally {
        remove.disabled = false;
      }
    });
    host.append(el("div", { class: "run-item" }, open, remove, failure));
  }
}

async function openRun(name, osmPath = null, { autoplay = false, engine = null, label: given = null, follow = null } = {}) {
  const run = app.runs?.find(item => item.name === name);
  const label = given ?? (run?.title ? runOptionLabel(run) : engine ? `地圖框選・${engine === "cpp" ? "C++" : "JS"}` : name);
  // Its map came from OpenStreetMap: a real place, and known as one before it is shown, so it never appears simple first.
  const source = await openReplay(progress => openReplayUrl(`/studio-api/runs/${encodeURIComponent(name)}`, name, progress).then(opened => { opened.osm = osmPath; opened.runName = name; return opened; }), label,
    { quiet: autoplay && Boolean(document.querySelector(".job-opening")?.getClientRects().length) });
  // The header shows the readable title; keep the file name reachable for tooltips and automation.
  if (source && app.source === source) {
    if (osmPath) app.scenery.pending = osmPath;
    // Which program computed it is on hover only, beside the file name.
    $("#sourceName").title = (engine ?? run?.engine) === "cpp" ? `${name}\nC++ 交通核心計算` : name;
    $("#sourceName").dataset.run = name;
    // A replay opened because the job the user just started has finished: show it running.
    if (autoplay) app.source.play();
    source.follow = source.own = follow; // followed after the first frame has framed the scene
  }
  return source;
}

// Static site: one pre-recorded C++ core replay of replays/index.json. The file is fetched from the page's own host.
async function openRecording(id) {
  const row = staticUi.recordings.get(id.slice(RECORDING_ID_PREFIX.length));
  if (!row) { toast("Recording unavailable.", true); return null; }
  const label = `${row.title}・${RECORDING_TAG}`;
  const source = await openReplay(progress => openReplayUrl(recordingUrl(row), label, progress).then(opened => { opened.recording = row; return opened; }), label);
  if (source && app.source === source) {
    // Open on an active cycle. The first 45 seconds remain available on the timeline.
    if (row.id === "signal-junction-mixed" && source.duration.end > 45) source.seek(45);
    source.play();
  }
  return source;
}

// --- real-world scenery (OSM) --------------------------------------------------------------------
function sceneryStatus(text) {
  $("#sceneryStatus").textContent = text;
}

const sceneryUrl = path => `/studio-api/osm-file/${encodeURIComponent(path)}`;
const ahead = readAhead((path, scene) => loadScenery(sceneryUrl(path), scene));

// The trees that come from the height map and not from the map itself, and what was done to them.
function canopyWords({ credit, date, cover, filled }, { found, mapped, moved, movedFor, dropped }) {
  const lost = Object.values(dropped).reduce((a, b) => a + b, 0), signal = dropped["hides a signal head"] ?? 0;
  return `地圖沒有的樹另畫 ${found - mapped - lost} 棵：由衛星影像推估的樹冠高度圖推得，不是實測的樹（位置可能差一兩公尺，高度與樹冠是估計值，樹種依國家假設）${date.length ? `，影像日期 ${date.join("、")}` : ""}。${cover ? "只有道路附近逐棵畫，較遠的樹林畫在地表上，範圍取自同一張圖，圖外依坡度推定。" : ""}圖上找到 ${found - (filled ?? 0)} 棵${filled ? `，圖上有植被但分不出單棵樹的地方依圖上高度另補 ${filled} 株灌木與小樹（株位與寬度推定）；兩者之中` : "，"}離地圖已有的樹太近的 ${mapped} 棵、落在車道、路面、建物（或樹冠會穿牆）、水面、岩壁、鐵道或會擋住號誌的 ${lost} 棵（其中擋號誌 ${signal} 棵）不畫，另有 ${moved} 棵移到路邊空地（其中為了不擋號誌 ${movedFor["hides a signal head"] ?? 0} 棵）。資料：${credit}，CC BY 4.0。`;
}

// Where the lie of the land comes from, and what of it is assumed (scenery/terrain.js, render/land-surface.js).
function landWords({ credit }, rivers) {
  return `地形取自${credit}；道路維持模擬的高度，山坡配合道路來畫，因此路旁的削坡與填土、隧道上方的覆蓋、洞口的混凝土面牆、緊鄰低路處的擋土牆與模型高程對齊路面的基準都是推定的。${rivers ? "河床深度與水位是推定的。" : ""}海岸線不是圖資，是由高程資料在海上沒有點推得的，海面取高程零公尺。岩壁取自地圖標註的裸岩與坡度（約 53 度以上，樹冠高度圖有樹的陡坡除外，推定），地表紋理是示意，不是實景。`;
}

function parkingWords({ lot, kerb, motorcycle }) {
  const cars = lot[0] + kerb[0], scooters = motorcycle[0];
  if (!cars && !scooters) return "";
  return `停放的車只放在地圖標有停車的地方（停車場 ${lot[0]} 輛、路邊 ${kerb[0]} 輛、機車停車格 ${scooters} 輛），車位排法、哪幾格有車與車款是推定的；只是畫面上的景物，交通模擬與自駕資訊（含自駕介面）都不知道它們的存在。`;
}

// The surroundings are on the screen (`draw` puts them there and answers what it drew): held, and told about.
function sceneryShown(path, data, origin, draw) {
  Object.assign(app.scenery, { path, data, origin: `${origin.lat},${origin.lon}` });
  $("#sceneryFile").value = path;
  const drawn = draw();
  // Said again once the pieces that follow the first picture are made: only then is it known what was inferred.
  const tell = drawn => sceneryStatus(`${path}：建物 ${data.buildings.length}・區域 ${data.areas.length}・水域 ${data.water.length}・樹 ${data.trees.length}（地圖）・鐵道 ${data.railways.length}。${data.attribution}`
    + (data.buildings.length ? "建物輪廓取自地圖，地圖未標註的樓高與樓層是推定值；外牆、窗戶與屋頂是依建物類型挑選的常見樣式，不是實際外觀。" : "")
    + (data.city_model?.words ?? "")
    + (data.footprints?.added ? `地圖沒畫的 ${data.footprints.added} 棟建物，輪廓取自 Overture 建物資料（多由衛星影像推得，位置與形狀可能有誤）；沒有樓層資料的依大小與鄰近建物推定。東亞部分出自 Shi 等人（2023，CC BY 4.0，https://zenodo.org/records/8174931），已依本圖裁切調整。壓到車道或路緣的 ${data.footprints.cut} 棟內縮，另有 ${Object.values(data.footprints.left_out).reduce((a, b) => a + b, 0)} 棟因壓到車道、斑馬線、鐵道、水面或過小而不畫。` : "")
    + (data.buildings.length && countryData(data.street?.country).inferredDetails ? "沒有路緣石或人行道圖資的路側加蓋邊溝與臨路鋪面、騎樓、店面、住家大門、陽台、鐵窗、雨遮、冷氣機、落水管、各戶牆色、店內陳設、屋頂樓梯間、水塔與鐵皮加蓋是依建物類型、樓層與臨路等級推定的（不是實物），未標註高度的建物按一樓 4 公尺、以上每層 3 公尺；可在「圖層」關閉。" : "")
    + (data.buildings.length && countryData(data.street?.country).abroad ? "斜屋頂、煙囪、前門與台階、凸窗、店面、簷口、屋頂設備與接縫、長立面的分段壁柱與色調、成排建物的牆材是依類型、樓層與臨街面推定的（不是實物；地圖有標的屋頂形狀、材質與顏色照地圖），招牌只寫地圖上的店名；店內陳設（地圖有店家種類的照種類，其餘任選）、打烊的鐵捲門、店招樣式、遮陽篷與牆面的分段方式也是推定的；可在「圖層」關閉。" : "")
    + houseWords(data)
    + (countryData(data.street?.country).note ?? "")
    + landmarkWords(data.buildings)
    + (drawn?.medianStrips ? "路緣石之間的窄地（寬 3 公尺以內）畫成鋪面凸起的分隔帶，是依兩側路緣石推定的。" : "")
    + (data.sidewalks?.length ? "分開繪製的人行道旁的路緣石是依人行道與車道位置推定的。" : "")
    + (data.islands?.length ? "車道圍出的交通島，外形與鋪面是依周圍車道推定的。" : "")
    + (data.trees.length || data.street?.things.length ? "樹木與街道設施的位置取自地圖；樹種、未標註的樹高與樹列間距、設施造型與未標註的朝向是當地常見的典型值，不是實物。" : "")
    + (drawn?.canopy ? canopyWords(data.canopy, drawn.canopy) : "")
    + (data.elevation && renderer.built?.terrain ? landWords(data.elevation, renderer.built.terrain.rivers.length) : "")
    + (drawn?.parking ? parkingWords(drawn.parking) : "")
    + (data.areas.some(area => area.kind === "construction") ? "工地的圍籬地圖沒有畫，是依當地常見形式推定的（高約 2.4 公尺）。" : "")
    + (data.buildings.length ? "住家周圍地塊的鋪面（混凝土、磁磚色或瀝青）與地塊接縫、英美地塊的草地、荒地上的雜草是依國家常見情形推定的（台灣只在地圖標示處畫草地）；學校、宗教、公共設施、市場、車站、商業、工業與停車場用地的範圍依地圖，地面顏色與邊界上的圍籬、圍牆或緣石是推定的。" : "")
    + (drawn?.assumedLamps ? `地圖沒有路燈資料的亮燈街道補上 ${drawn.assumedLamps} 盞推定路燈（位置、高度與色溫是依當地做法的假設，不是實物）。` : "")
    + (drawn?.shopSigns?.mapped + drawn?.shopSigns?.inferred ? `招牌：${drawn.shopSigns.mapped} 面依地圖店名，${drawn.shopSigns.inferred} 面是推定（地圖沒有店家資料的主要街道與商業區立面，只寫行業名，不是實際店家）。` : "")
    + (renderer.setScenery ? "" : " (scenery unavailable)"));
  tell(drawn);
  renderer.onGround = () => { if (app.scenery.data === data) tell(renderer.sceneryCounts); };
}

async function applyScenery(path, read = null) {
  const scene = app.lastSample?.scene;
  if (!path) {
    Object.assign(app.scenery, { path: null, pending: null, data: null, origin: null });
    renderer.setScenery?.(null);
    sceneryStatus("No scenery loaded.");
    return;
  }
  if (!scene) {
    app.scenery.pending = path;
    sceneryStatus("Matching scenery loads with the scene.");
    return;
  }
  app.scenery.pending = null;
  // A read the frame was still waiting for is for what was asked before this.
  if (!read) ahead.drop();
  const source = app.source;
  const origin = originOf(scene);
  if (!origin) {
    sceneryStatus("No geographic reference for this scene.");
    return;
  }
  sceneryStatus("Building scenery…");
  app.scenery.loading = true;
  try {
    const data = await (read ?? loadScenery(sceneryUrl(path), scene));
    // It may end long after: another replay or other surroundings asked for meanwhile are left alone.
    if (read && (app.source !== source || app.scenery.pending)) return;
    sceneryShown(path, data, origin, () => renderer.setScenery?.(data));
  } catch (error) {
    if (read && app.source !== source) return;
    // Surroundings of another origin must not stay: their crossings would be painted on this map.
    if (app.scenery.origin !== `${origin.lat},${origin.lon}`) {
      Object.assign(app.scenery, { data: null, origin: null });
      renderer.setScenery?.(null);
    }
    sceneryStatus(error.message);
  } finally {
    app.scenery.loading = false;
  }
}

function fillSceneryFiles(files) {
  const select = $("#sceneryFile");
  const current = select.value;
  select.replaceChildren(el("option", { value: "", text: "None" }), ...files.map(path => el("option", { value: path, text: snapshotName(path), title: path })));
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
  $("#cutawayLabel").textContent = max === 0 ? "No geographic reference" : app.cutawayM === null ? "Off" : `${app.cutawayM} m`;
}
// Hook for studio/browser-smoke.mjs and scripts/g8-render-replay.mjs: where a world point lands on screen (CSS pixels of the canvas),
// and the live camera so a capture script can place it. Nothing in the page reads either.
globalThis.junctionStudioProbe = { project: point => renderer?.project(point) ?? null, camera: () => renderer?.camera ?? null, agents: () => bodiesOf(app.lastSample?.observation), lanes: () => (app.lastSample?.scene?.map.lanes ?? []).map(lane => lane.centerline_m),
  junctions: () => sceneJunctions(), drive: () => app.source?.information ?? null,
  // A capture script's way to pick the car it is to sit in, as a click on it would.
  select: id => select(id),
  // What the picture is made of, so that a test can hold a drive against the replay it was started from.
  look: () => ({ realism: Boolean(renderer.realism), tier: display.tier, colorMode: display.colorMode, quality: renderer.quality, scale: renderer.resolutionScale,
    scenery: app.scenery.data && !app.scenery.loading && !app.scenery.pending && !renderer.finishing ? { buildings: app.scenery.data.buildings.length, trees: app.scenery.data.trees.length,
      things: app.scenery.data.street?.things.length ?? 0 } : null,
    surfaces: renderer.surfaces?.state ?? null, awaited: renderer.stats?.awaited ?? 0, time: app.source?.time ?? null }) };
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
  host.append(el("h3", { text: "Traffic and simulation" }), common);
  buildForm(common, COMMON_SETTINGS, values, { showDetailed: current => current.fidelity === "detailed", onChange: update });
  if (scenario.settings.length) {
    host.append(el("h3", { text: "Scenario settings" }), specific);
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
    liveButton = el("button", { type: "button", class: "primary", text: "Apply to live run", onclick: async () => {
      const changed = Object.fromEntries(live.liveKeys.filter(key => values[key] !== undefined && values[key] !== live.settings?.[key]).map(key => [key, values[key]]));
      if (!Object.keys(changed).length) { status.textContent = "No live controls for this scene."; return; }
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
  const defaults = el("button", { type: "button", text: "Restore defaults",
    onclick: () => sandboxSettings(host, scenario, settingsFor(scenario), { label, onApply, onBack }) });
  host.append(el("div", { class: "form-actions" }, liveButton, apply, defaults,
    onBack && el("button", { type: "button", text: "Back to scenario", onclick: onBack })), status);
}

function configureSandbox(scenario) {
  layout.selectTab("settings", { focus: true });
  sandboxSettings($("#settingsHost"), scenario, settingsFor(scenario), {
    label: "Start simulation",
    onApply: values => startSandbox(scenario, values),
    onBack: () => { renderSettings(); layout.selectTab("scenes", { focus: true }); },
  });
}

function renderSettings() {
  const host = $("#settingsHost");
  host.replaceChildren();
  const source = app.source;
  if (!source) {
    host.append(el("p", { class: "hint", text: "Choose a scenario first." }));
    return;
  }
  if (source.kind === "sandbox") {
    const scenario = app.sandboxScenario;
    sandboxSettings(host, scenario, source.settings, { live: source.engine === "core" ? source : null, label: "Apply and restart", onApply: async merged => {
      await source.reset(merged);
      app.trails.clear();
      app.markers = [];
      app.eventCursor = 0;
      app.eventPosition = null;
      app.eventMovement = null;
      timeline.update();
      $("#sourceName").textContent = sandboxLabel(scenario, merged, source);
      source.play();
      toast("Settings applied.");
    } });
    renderCoreSettingsNotice(host, source);
    return;
  }
  if (source.kind === "live") {
    const settings = source.settings;
    host.append(el("h3", { text: "Live core settings" }));
    if ("capacity" in settings) {
      const values = { capacity: settings.capacity, seed: settings.seed };
      const form = buildForm(host, [
        { key: "capacity", label: "Vehicle limit", type: "number", min: 1, max: 1000, step: 1 },
        { key: "seed", label: "Seed", type: "number", min: 0, max: 4294967295, step: 1 },
      ], values);
      const apply = el("button", { class: "primary", text: "Reset with settings" });
      apply.addEventListener("click", () => source.reset(form.values()));
      host.append(el("div", { class: "form-actions" }, apply));
    } else if (settings.mode === "exploration") {
      const values = { window_index: settings.window_min, extend_chunks: false };
      const fields = [{ key: "window_index", label: `觀察視窗（${settings.window_min}～${settings.window_max}）`, type: "number",
        min: settings.window_min, max: settings.window_max, step: 1 }];
      if (settings.extend_available) fields.push({ key: "extend_chunks", label: "Extend road", type: "checkbox" });
      const form = buildForm(host, fields, values);
      const step = el("button", { class: "primary", text: "Step and switch mode" });
      step.addEventListener("click", () => {
        const value = form.values();
        source.command("step", { window_index: Number(value.window_index), ...(value.extend_chunks ? { extend_chunks: 1 } : {}) });
      });
      host.append(el("div", { class: "form-actions" }, step));
    } else {
      host.append(el("p", { class: "hint", text: "No controls for this mode." }));
    }
    host.append(el("p", { class: "hint", text: "Core startup options" }));
    return;
  }
  if (source.kind === "place-live") {
    host.append(el("h3", { text: "Continue run" }), el("p", { class: "hint", text: `從重播「${runName(source.origin.run)}」的 ${source.startTime.toFixed(1)} s 接續。這裡只能封閉或重新開放車道（點車道）；車流、號誌和天氣照原本的場景。要改車流量，到「地點」重新開啟這個地點。` }));
    return;
  }
  const manifest = app.lastSample?.scene?.manifest ?? source.scene?.manifest ?? {};
  // The file and the program's own names of the scene are for looking up: on hover.
  const lookup = [["File", source.name], ["Scenario", manifest.scenario_id], ["Site", manifest.site_id]].filter(([, value]) => value !== undefined);
  host.append(el("h3", { text: "Replay details" }), el("dl", { class: "kv", title: lookup.map(([key, value]) => `${key} ${value}`).join("\n") },
    ...[["Name", $("#sourceName").textContent], ["Frames", source.frames?.length],
      ["Time", `${source.duration.start.toFixed(1)}～${source.duration.end.toFixed(1)} s`], ["Scene version", source.scenes?.length]]
      .filter(([, value]) => value !== undefined).flatMap(([key, value]) => [el("dt", { text: key }), el("dd", { text: String(value) })])),
    el("p", { class: "hint", text: "Recordings have fixed inputs." }));
}

// --- display tab ---------------------------------------------------------------------------------
// Puts the look of the open source on screen. Called for every source and after every choice.
function applyLook() {
  const { look, reason } = lookFor({ chosen: display.chosen, place: staticSite ? Boolean(app.source?.recording) : Boolean(app.source?.osm), renderer: gpuName, failed: realismFailed });
  renderer.setTier(look.tier);
  if (look.realism !== Boolean(renderer.realism) && renderer.setRealism(look.realism) !== look.realism) {
    realismFailed = true;
    return applyLook();
  }
  Object.assign(display, look);
  pictureSaid = pictureNote({ look, reason });
  Object.assign($("#lookReason"), { hidden: !reason, textContent: LOOK_REASONS[reason] ?? "" });
  syncDisplayControls();
}
function chooseLook(values) {
  Object.assign(display.chosen, values);
  applyLook();
  saveDisplay();
}
for (const button of document.querySelectorAll("[data-look] button")) {
  button.addEventListener("click", () => chooseLook(button.dataset.value === "real" ? REAL_LOOK : BASE_LOOK));
}
function syncDisplayControls() {
  for (const group of document.querySelectorAll(".segmented[data-setting]")) {
    for (const button of group.querySelectorAll("button")) button.classList.toggle("active", button.dataset.value === String(display[group.dataset.setting]));
  }
  for (const input of document.querySelectorAll("[data-toggle]")) input.checked = Boolean(display[input.dataset.toggle]);
  for (const button of document.querySelectorAll("[data-look] button")) button.classList.toggle("active", (button.dataset.value === "real") === display.realism);
  document.body.classList.toggle("show-debug", Boolean(display.showDebug));
}
for (const group of document.querySelectorAll(".segmented[data-setting]")) {
  group.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    const key = group.dataset.setting;
    if (LOOK_KEYS.includes(key)) return chooseLook({ [key]: button.dataset.value });
    display[key] = button.dataset.value;
    if (key === "quality") renderer.setQuality(display.quality);
    if (key === "displayHz" || key === "recordEvery") applyWorkerDisplay();
    saveDisplay();
    syncDisplayControls();
  });
}
for (const input of document.querySelectorAll("[data-toggle]")) {
  input.addEventListener("change", () => {
    if (LOOK_KEYS.includes(input.dataset.toggle)) return chooseLook({ [input.dataset.toggle]: input.checked });
    display[input.dataset.toggle] = input.checked;
    if (input.dataset.toggle === "tunnelCutaway" || input.dataset.toggle === "showGuides") app.sceneKey = null; // rebuild static scene
    if (input.dataset.toggle === "showTrails" && !input.checked) app.trails.clear();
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
      toast("Select a vehicle first.");
      return;
    }
  }
  if (manual) app.eventPosition = null;
  renderer.camera.setMode(mode);
  for (const button of document.querySelectorAll("[data-camera]")) {
    const active = button.dataset.camera === mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
    if (active) $("#cameraMenu").textContent = `View · ${button.textContent}`;
  }
  $("#viewport").classList.toggle("is-driving", isDrivingView(mode));
  if (!isDrivingView(mode) || !app.source) updateDrivingHud(null, null);
}
for (const button of document.querySelectorAll("[data-camera]")) {
  button.addEventListener("click", () => { openCameraMenu(false); setCamera(button.dataset.camera, { manual: true }); });
}
// On a narrow window the views are behind one button.
function openCameraMenu(open) {
  $(".camera-bar").classList.toggle("is-open", open);
  $("#cameraMenu").setAttribute("aria-expanded", String(open));
}
$("#cameraMenu").addEventListener("click", () => openCameraMenu(!$(".camera-bar").classList.contains("is-open")));
$(".camera-bar").addEventListener("keydown", event => { if (event.key === "Escape") openCameraMenu(false); });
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
// A vehicle first; otherwise the signal, junction or lane under the pointer.
bindCameraControls(canvas, renderer.camera, {
  onPick: (x, y) => {
    if (driveUi?.pick(x, y)) return;
    const id = renderer.pick(x, y, bodiesOf(app.lastSample?.observation));
    const scene = app.lastSample?.scene;
    select(id, id || !scene ? null : pickScene(x, y, sceneTargets(scene.map, sceneJunctions()), point => renderer.project(point)));
  },
});

function select(id, picked = null) {
  // On a phone the selection sheet would lie over the first-run help: the help gives way.
  if ((id || picked) && window.matchMedia(PHONE_WORKSPACE).matches) setHelp(false);
  app.selectedId = id;
  app.picked = picked;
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
  toast("Generating JSONL…");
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
  if (source.kind === "place-live" || source.kind === "place-drive") return backToReplay(source);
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

// --- selection card ------------------------------------------------------------------------------
const cardButton = (text, title, onclick) => el("button", { type: "button", text, title, onclick });

function renderSelected() {
  if (app.picked) return renderPicked();
  // Driving, the own car is the panel's (ui/drive-ui.js): no second card about it; nor over the picture while watching it again.
  const own = app.source?.kind === "place-drive" ? "ego" : app.source?.own;
  if (!app.selectedId || app.selectedId === own) return selectionCard.hide();
  const agent = bodiesOf(app.lastSample?.observation).find(item => item.id === app.selectedId);
  if (!agent) return selectionCard.show({ key: `${app.selectedId}|gone`, title: names().call(app.selectedId, String(app.selectedId)), rows: [], note: "No longer in view" });
  const actions = () => [cardButton("Follow", "Follow this vehicle", () => setCamera("follow", { manual: true })),
    cardButton("First person", "View from the driver seat", () => setCamera("ego", { manual: true })),
    Object.assign(cardButton("Deselect", "Clear selection", () => select(null)), { className: "deselect" })];
  const place = tools.info || agent.objectId ? null : placeInfo();
  const inside = place ? junctionOfAgent(place.junctions, agent) : null;
  const vehicleActions = () => [...actions(), ...(inside ? [cardButton("View junction", "Open the nearest junction",
    () => select(null, { kind: "junction", id: inside.id, point: inside.center }))] : [])];
  selectionCard.show({ key: `${agent.id}|${inside?.id ?? ""}`, title: agent.objectId ? OBJECT_KINDS[agent.objectKind] ?? "Object" : names().call(agent.id, typeLabel(agent, "Vehicles")),
    rows: [...(agent.objectId ? objectRows(agent) : agentRows(agent)), ["ID", agent.objectId ?? agent.id]], actions: vehicleActions });
}

// A replay of an imported place has no rule tools, so its junctions are read from its own map, and its signal programme (when the
// server still has the package) from the package. Read-only: nothing in this can change the run.
function placeInfo() {
  const scene = app.lastSample?.scene, source = app.source;
  if ((source?.kind !== "replay" && source?.kind !== "place-live") || !scene?.map?.import_metadata) return null;
  if (app.place?.scene !== scene) {
    const stops = new Map((scene.map.stop_lines ?? []).map(line => [line.id, line.line_m]));
    const junctions = placeJunctions(scene.map).map(junction => ({ ...junction,
      lines: junction.approaches.flatMap(approach => approach.stopLineIds.map(id => stops.get(id))) }));
    const place = app.place = { scene, junctions, plan: null, carryOn: null };
    if (source.runName) {
      if (source.kind === "replay") {
        fetch(`/studio-api/runs/${encodeURIComponent(source.runName)}/place`).then(response => (response.ok ? response.json() : null))
          .then(body => { place.carryOn = body; if (app.picked) renderSelected(); }).catch(() => {});
      }
      fetch(`/studio-api/runs/${encodeURIComponent(source.runName)}/signals`).then(response => (response.ok ? response.json() : null))
        .then(body => { if (body?.document) place.plan = signalPlan(body.document, body.step_s); if (app.picked) renderSelected(); })
        .catch(() => {});
    }
  }
  return app.place;
}
const sceneJunctions = () => tools.info?.junctions ?? placeInfo()?.junctions ?? [];

// The junction card of a place: what is shown when its junction, a stop line or a signal is clicked.
function renderPlaceJunction(place, junction, focus) {
  const closed = app.lastSample?.observation?.closed_lane_ids ?? [];
  const card = junctionCard(junction, { plan: place.plan, signals: app.lastSample?.observation?.signals ?? {}, focus, closed, heads: renderer.built?.signalHeads });
  selectionCard.show({ key: `junction ${junction.id}|${focus}|${place.plan ? "plan" : "bare"}|${closed.join()}`, title: junctionTitle(junction), rows: card.rows,
    stacked: true, footnotes: [...card.notes, app.source.kind === "place-live" ? "Continue this simulation"
      : "Read-only replay"] });
}

// Which traffic tools this source can use right now.
const toolUsable = id => Boolean(tools.info) && tools.buttons.get(id)?.disabled === false;
function openTool(id, junctionId = null) {
  layout.selectTab("roads", { focus: true });
  if (junctionId) tools.junctionId = junctionId;
  tools.setTool(id);
}

function renderPicked() {
  const { kind, id } = app.picked;
  const map = app.lastSample?.scene?.map;
  const version = `${tools.info?.version ?? ""}`;
  if (kind === "lane") {
    const lane = map?.lanes?.find(item => item.id === id);
    if (!lane) return select(null);
    const rule = tools.rules.lanes?.[id] ?? {};
    const limit = rule.speed_mps ?? lane.speed_limit_mps;
    const types = rule.types ?? lane.allowed_types;
    const length = (lane.centerline_m ?? []).reduce((sum, point, i, all) => (i ? sum + Math.hypot(point[0] - all[i - 1][0], point[1] - all[i - 1][1]) : 0), 0);
    const place = tools.info ? null : placeInfo();
    const state = `${app.source.kind}|${app.lastSample?.observation?.closed_lane_ids?.includes(id) ? "closed" : "open"}|${place?.carryOn?.ok ? "can" : place?.carryOn?.reason ?? ""}|${app.carrying?.text ?? ""}`;
    const named = map.import_metadata ? laneName(map, id) : null;
    selectionCard.show({ key: `lane ${id}|${toolUsable("speed")}|${toolUsable("vehicles")}|${state}`, title: named ?? names().call(id, "Lane"), rows: present([
      ["Length", lengthText(length, renderer.country, 0)], ["Speed limit", limit ? speedText(limit, renderer.country) : null],
      ["Allowed", types ? types.map(type => TYPE_LABELS[type] ?? type).join("、") || "Closed to all" : null],
      ["Closed", app.lastSample?.observation?.closed_lane_ids?.includes(id) ? "Currently closed" : null, true],
      ["Vehicles in lane", tools.info ? null : `${bodiesOf(app.lastSample?.observation).filter(agent => agent.lane_id === id).length} 輛`, true],
    ]), actions: () => laneActions(id), footnotes: [...placeLaneNotes(id),
      ...(named ? [`第 1 車道最靠路緣（${map.import_metadata.driving_side === "left" ? "Keep left" : "Keep right"}）。車道編號 ${id}`] : [])] });
    return syncLane(id, version);
  }
  const place = tools.info ? null : placeInfo();
  if (place && (kind === "junction" || kind === "signal")) {
    const junction = place.junctions.find(item => (kind === "junction" ? item.id === id : item.approaches.some(row => row.groupIds.includes(id))));
    if (junction) return renderPlaceJunction(place, junction, kind === "signal" ? id : null);
  }
  if (kind === "junction") {
    const junction = tools.info?.junctions.find(item => item.id === id);
    if (!junction) return select(null);
    return selectionCard.show({ key: `junction ${id}|${toolUsable("timing")}`, title: names().call(id, "Junction"), rows: [["Signals", junction.signalized ? "Yes" : "No"], ["Approach", `${junction.approaches.length} 個`]],
      actions: () => [["timing", "Signal phase", junction.signalized], ["signals", "Signal control", junction.signalized], ["restrict", "Junction rules", true], ["signs", "Priority signs", true]]
        .filter(([tool, , fits]) => fits && toolUsable(tool)).map(([tool, label]) => cardButton(label, `在工具盤編輯${label}`, () => openTool(tool, id))) });
  }
  const group = map?.signal_groups?.find(item => item.id === id);
  if (!group) return select(null);
  const state = app.lastSample?.observation?.signals?.[id]?.state;
  const signalized = tools.info?.junctions.filter(item => item.signalized) ?? [];
  return selectionCard.show({ key: `signal ${id}|${toolUsable("timing")}`, title: readableSignalGroup(id) === id ? names().call(id, "Signals") : `號誌 ${readableSignalGroup(id)}`, rows: present([
    ["Signal colour", SIGNAL_LABELS[state] ?? state ?? "—"], ["Stop line", `${group.stop_line_ids?.length ?? 0} 條`], ["Group", id]]),
    actions: () => signalized.length && toolUsable("timing") ? [cardButton("Edit phases", "Change phases in the tool panel", () => openTool("timing", signalized.length === 1 ? signalized[0].id : null))] : [] });
}

// New rules change the card's values where they are: replacing the controls would drop the keyboard focus.
function syncLane(id, version) {
  const host = $("#selectionActions"), tag = `${id}|${version}`;
  if (host.dataset.rules === tag) return;
  host.dataset.rules = tag;
  const rule = tools.rules.lanes?.[id] ?? {};
  const speed = host.querySelector("select");
  if (speed) speed.value = rule.speed_mps ? String(Math.round(rule.speed_mps * 3.6)) : "";
  for (const input of host.querySelectorAll("input")) input.checked = !rule.types || rule.types.includes(input.value);
}

// Speed limit and vehicle types of the picked lane, applied to the running sandbox at once.
function laneActions(id) {
  const rule = () => tools.rules.lanes?.[id] ?? {};
  const out = [];
  if (toolUsable("speed")) {
    const speed = el("select", { "aria-label": "Lane speed limit", onchange: () => tools.apply({ lanes: { [id]: { speed_mps: speed.value ? Number(speed.value) / 3.6 : null } } },
      `${id} 速限${speed.value ? ` ${speed.value} km/h` : "Restore defaults"}`) }, el("option", { value: "", text: "Default limit" }),
      [20, 30, 40, 50, 60, 70, 80, 90, 100, 110].map(value => el("option", { value: String(value), text: `速限：${value} km/h` })));
    speed.value = rule().speed_mps ? String(Math.round(rule().speed_mps * 3.6)) : "";
    out.push(speed);
  }
  if (toolUsable("vehicles")) {
    const all = ["car", "motorcycle", "heavy_vehicle"];
    const inputs = all.map(type => {
      const input = el("input", { type: "checkbox", value: type, onchange: () => {
        const list = all.filter((_, i) => inputs[i].checked);
        // The C++ core refuses a lane that nothing may use.
        if (!list.length && app.source?.engine === "core") {
          input.checked = true;
          toast("Speed cannot be edited here.", true);
          return;
        }
        tools.apply({ lanes: { [id]: { types: list.length === all.length ? null : list } } }, list.length ? `${id} 可通行車種已更新` : `${id} 已禁止所有車種`);
      } });
      input.checked = (rule().types ?? all).includes(type);
      return input;
    });
    out.push(el("div", { class: "card-types", role: "group", "aria-label": "Allowed types" },
      inputs.map((input, i) => el("label", { class: "check" }, input, TYPE_LABELS[all[i]]))));
  }
  if (!out.length) out.push(...placeLaneActions(id));
  if (!out.length) out.push(el("p", { class: "hint", text: app.source?.kind === "sandbox" ? "Access cannot be edited here." : "Recordings are read-only." }));
  return out;
}

// --- closing a lane at a real place ---------------------------------------------------------------
// A replay is carried on by the core from the moment on screen (studio/place-live.mjs), then lanes can be closed and reopened.
function placeLaneActions(id) {
  const source = app.source, closed = app.lastSample?.observation?.closed_lane_ids?.includes(id);
  if (source?.kind === "place-live") {
    return [cardButton(closed ? "Reopen lane" : "Close lane", closed ? "Allow vehicles to enter" : "Prevent new entries", () => changeLane(id, !closed)),
      cardButton("Return to recording", "Discard the continued run", () => backToReplay(source))];
  }
  const place = tools.info ? null : placeInfo();
  if (!place?.carryOn) return [];
  if (!place.carryOn.ok) return [el("p", { class: "hint", text: `重播不能改車道。${place.carryOn.reason ?? ""}` })];
  if (app.carrying) return [el("p", { class: "hint", role: "status", text: app.carrying.text }), cardButton("Cancel", "Stay in replay", () => app.carrying.abort.abort())];
  return [cardButton("Close from here", "Continue the same scene", () => carryOn(id))];
}

function placeLaneNotes(id) {
  if (tools.info || (app.source?.kind !== "place-live" && !placeInfo()?.carryOn?.ok)) return [];
  const notes = app.lastSample?.observation?.closed_lane_ids?.includes(id)
    ? ["Vehicles already on the lane may leave."]
    : ["Vehicles already on the lane can exit."];
  if (app.source.kind === "replay") notes.push("New traffic will reroute.");
  if (app.source.message) notes.push(app.source.message);
  return notes;
}

async function carryOn(lane) {
  const replay = app.source, tick = app.lastSample?.tick;
  const point = app.picked?.point; // where the lane was clicked: the card of the session is placed there too
  if (replay?.kind !== "replay" || !replay.runName || !Number.isInteger(tick) || app.carrying) return;
  replay.pause();
  const abort = new AbortController(), step = replay.stepSeconds ?? 0.1;
  const carrying = app.carrying = { abort, text: "Continuing…" };
  renderSelected();
  try {
    const source = await openPlaceLive({ run: replay.runName, tick, osm: replay.osm }, { signal: abort.signal, label: $("#sourceName").textContent,
      onProgress: (done, target) => { carrying.text = `正在接續模擬：${(done * step).toFixed(0)} / ${(target * step).toFixed(0)} 秒`; if (app.picked) renderSelected(); } });
    if (!source) return;
    if (app.source !== replay) { source.dispose(); return; }
    app.carrying = null;
    source.seed(replay.events);
    setSource(source, $("#sourceName").textContent, { preserveCamera: true });
    app.eventCursor = source.events.length; // marks of the past are not drawn again
    if (source.osm) app.scenery.pending = source.osm;
    await source.setLane(lane, true);
    app.lastSample = source.sample(); // the lane card reads the scene before the next drawn frame
    select(null, { kind: "lane", id: lane, point });
    toast("Lane closed.");
  } catch (error) {
    toast(`不能接續模擬：${error.message}`, true);
  } finally {
    if (app.carrying === carrying) app.carrying = null;
    if (app.picked) renderSelected();
  }
}

async function changeLane(id, closed) {
  const source = app.source;
  if (!await source.setLane(id, closed)) toast(source.message, true);
  if (app.source === source && app.picked) renderSelected();
}

const backToReplay = source => openRun(source.origin.run, source.origin.osm);

// Driving a car at a real place needs the Studio server, so the static export has none of it.
driveUi = staticSite ? null : createDriveUi({ app, renderer, host: $("#viewport"), toast: (text, error) => toast(text, error), setSource, setCamera, setHelp,
  backToReplay, openRun, label: () => $("#sourceName").textContent,
  picture: () => ({ real: display.realism, note: pictureSaid, failed: realismFailed }), setPicture: real => chooseLook(real ? REAL_LOOK : BASE_LOOK) });

// The picked thing in the scene: a band along the lane or stop line, a ring at the junction.
function pickedBands(map) {
  const picked = app.picked;
  if (!picked) return [];
  const rgba = [0.6, 0.95, 0.86, 0.85];
  if (picked.kind === "junction") {
    const [x, y, z = 0] = picked.point;
    return [{ points: Array.from({ length: 33 }, (_, i) => [x + 3 * Math.cos(i * Math.PI / 16), y + 3 * Math.sin(i * Math.PI / 16), z + 0.2]), width: 0.5, rgba, lift: 0.1 }];
  }
  const ids = picked.kind === "lane" ? null : new Set(map.signal_groups?.find(item => item.id === picked.id)?.stop_line_ids);
  const lines = picked.kind === "lane" ? map.lanes?.filter(lane => lane.id === picked.id).map(lane => lane.centerline_m)
    : map.stop_lines?.filter(stop => ids.has(stop.id)).map(stop => stop.line_m);
  return (lines ?? []).filter(line => line?.length >= 2).map(points => ({ points, width: 0.7, rgba, lift: 0.1 }));
}

// The circle on screen that holds a body: its box's corners projected, so it is right in every camera (the follow view too).
function screenCircle(agent) {
  const [x, y, z] = agent.position_m, height = agent.height_m ?? 1.5, cos = Math.cos(agent.yaw_rad ?? 0), sin = Math.sin(agent.yaw_rad ?? 0);
  const point = renderer.project([x, y, z + height / 2]);
  let radius = 28;
  for (const a of [-0.5, 0.5]) for (const b of [-0.5, 0.5]) for (const c of [0, 1]) {
    const along = a * (agent.length_m ?? 4), across = b * (agent.width_m ?? 2);
    const corner = point && renderer.project([x + along * cos - across * sin, y + along * sin + across * cos, z + c * height]);
    if (corner) radius = Math.max(radius, Math.hypot(corner[0] - point[0], corner[1] - point[1]));
  }
  return { point, radius };
}

// The card's place each frame: beside the object, clear of the header, the toolbar, the open tray and the camera buttons.
function placeSelection() {
  if ($("#selectionCard").hidden) return;
  const view = canvas.getBoundingClientRect();
  let point = null, radius = 28;
  if (app.picked) point = renderer.project(app.picked.point);
  else if (!isDrivingView(renderer.camera.mode) && renderer.camera.mode !== "ego") {
    const agent = bodiesOf(app.lastSample?.observation).find(item => item.id === app.selectedId);
    if (agent) ({ point, radius } = screenCircle(agent));
  }
  const boxes = [...document.querySelectorAll("#workspacePanel:not([hidden]), .camera-bar, #statusStrip, #agentLabel:not([hidden])")].map(node => node.getBoundingClientRect())
    .map(box => ({ x: box.x, y: box.y, w: box.width, h: box.height }));
  // On a phone a sheet at the top goes under the view buttons, not over them.
  const views = document.querySelector(".camera-bar").getBoundingClientRect();
  const phone = window.matchMedia(PHONE_WORKSPACE).matches;
  const top = phone && views.height ? views.bottom + 4 : $("#workspaceHeader").offsetHeight;
  const bottom = window.innerHeight - $("#workspaceTransport").offsetHeight;
  $("#selectionCard").style.setProperty("--card-top", `${top}px`);
  selectionCard.place(point && { x: point[0] + view.x, y: point[1] + view.y, r: radius }, { left: 0, top, right: window.innerWidth, bottom }, boxes);
}

// What an event points at must not lie under the open tray: the map is slid so that it stands in the clear part of the view.
function revealClear() {
  const at = renderer.project(app.reveal);
  app.reveal = null;
  const tray = $("#workspacePanel");
  if (!at || tray.hidden || isDrivingView(renderer.camera.mode)) return;
  const view = canvas.getBoundingClientRect(), box = tray.getBoundingClientRect();
  const views = document.querySelector(".camera-bar").getBoundingClientRect();
  const top = window.matchMedia(PHONE_WORKSPACE).matches && views.height ? views.bottom + 4 : $("#workspaceHeader").offsetHeight;
  const from = [at[0] + view.x, at[1] + view.y];
  const to = clearTarget(from, { left: 0, top, right: window.innerWidth, bottom: window.innerHeight - $("#workspaceTransport").offsetHeight }, box);
  if (to) renderer.camera.moveMap([at[0], at[1]], [to[0] - view.x, to[1] - view.y], { width: view.width, height: view.height });
}

const present = rows => rows.filter(([, value]) => value !== null && value !== undefined && value !== "");

function objectRows(object) {
  const post = object.guardrail_post;
  const pole = object.pole_fall;
  const poleContact = object.pole_released_contact;
  const clamps = object.pole_slipbase_clamps;
  const bolts = clamps?.bolts ?? [];
  const groundContacts = [["Base", pole?.base_ground_contact_s], ["Shaft", pole?.shaft_ground_contact_s],
    ["Tip", pole?.tip_ground_contact_s], ["Attachment", pole?.attachment_ground_contact_s]].filter(([, seconds]) => Number.isFinite(seconds))
    .map(([part, seconds]) => `${part} ${(seconds * 1000).toFixed(1)} ms`).join("、");
  const spatialJoint = object.guardrail_profile?.next_joint_spatial;
  const joint = spatialJoint ?? object.guardrail_profile?.next_joint;
  const permanent = spatialJoint?.material_permanent_rotation_xyz_rad;
  const permanentRad = permanent ? Math.hypot(...permanent) : joint?.permanent_rotation_rad;
  const folds = object.guardrail_profile?.panel_folds ?? [];
  let postStatus = null;
  if (post?.stump_failed) postStatus = "Failed stump";
  else if (post?.retains_support) postStatus = "Fractured but attached";
  else if (post?.failed) postStatus = "Failed";
  else if (post) postStatus = post.connector_failed ? "Disconnected" : "Supporting";
  const crackAxes = [post?.weak_axis_cracked && "Weak axis", post?.strong_axis_cracked && "Strong axis"].filter(Boolean);
  const soilDepth = post?.collision_geometry?.soil_pivot_depth_m;
  const soilTilt = soilDepth > 0 && post.collision_geometry.lean_xy_per_m
    ? Math.atan(Math.hypot(...post.collision_geometry.lean_xy_per_m)) * 180 / Math.PI : null;
  return present([
    ["ID", object.objectId], ["Type", OBJECT_KINDS[object.objectKind] ?? object.objectKind],
    ["State", object.physics_state === "settled" ? "At rest" : object.physics_state === "moving" ? "Moving" : object.physics_state],
    ["Speed", speedText(object.speed, renderer.country)], ["Position", object.position_m.map(value => value.toFixed(1)).join(", ")],
    ["Mass", Number.isFinite(object.mass_kg) ? `${object.mass_kg} kg` : null],
    ["Lateral deflection", Number.isFinite(object.guardrail_deflection_m) ? `${object.guardrail_deflection_m.toFixed(3)} m` : null],
    [Number.isFinite(post?.reference_height_m) ? "Peak joint displacement" : "Peak post displacement",
      Number.isFinite(post?.peak_deflection_m) ? `${post.peak_deflection_m.toFixed(3)} m` : null],
    ["Weak axis displacement", Number.isFinite(post?.weak_axis_deflection_m) ? `${post.weak_axis_deflection_m.toFixed(3)} m` : null],
    ["Strong axis displacement", Number.isFinite(post?.strong_axis_deflection_m) ? `${post.strong_axis_deflection_m.toFixed(3)} m` : null],
    ["Post fracture", crackAxes.length ? crackAxes.join("、") : null, crackAxes.length > 0],
    ["Post tilt", Number.isFinite(soilTilt) ? `${soilTilt.toFixed(1)}°` : null],
    ["Pivot depth", soilDepth > 0 ? `${soilDepth.toFixed(3)} m` : null],
    ["Reference height", Number.isFinite(post?.reference_height_m) ? `${post.reference_height_m.toFixed(3)} m` : null],
    ["Plastic offset", Number.isFinite(object.guardrail_plastic_offset_m) ? `${object.guardrail_plastic_offset_m.toFixed(3)} m` : null],
    ["Permanent offset", Number.isFinite(object.guardrail_next_joint_plastic?.permanent_offset_m)
      ? `${(object.guardrail_next_joint_plastic.permanent_offset_m * 100).toFixed(1)} cm` : null],
    ["Joint plastic energy", Number.isFinite(object.guardrail_next_joint_plastic?.plastic_work_j)
      ? `${(object.guardrail_next_joint_plastic.plastic_work_j / 1000).toFixed(2)} kJ` : null],
    ["Joint tension", Number.isFinite(object.guardrail_next_joint_tension?.tension_n)
      ? `${(object.guardrail_next_joint_tension.tension_n / 1000).toFixed(2)} kN` : null],
    ["Joint bend angle", spatialJoint ? `${(Math.hypot(...spatialJoint.rotation_xyz_rad) * 180 / Math.PI).toFixed(2)}°` : null],
    ["Permanent rotation", Number.isFinite(permanentRad) ? `${(permanentRad * 180 / Math.PI).toFixed(2)}°` : null],
    ["Plastic energy", Number.isFinite(joint?.plastic_work_j) ? `${joint.plastic_work_j.toFixed(1)} J` : null],
    ["Peak buckle", folds.length ? `${(100 * Math.max(...folds.map(fold =>
      Math.max(Math.abs(fold.lower_offset_m), Math.abs(fold.upper_offset_m))))).toFixed(1)} cm` : null],
    ["Post", postStatus, post?.failed || post?.connector_failed],
    ["Rail", object.guardrail_released ? "Unsupported" : null],
    ["Roll", object.guardrail_roll ? `${(object.roll_rad * 180 / Math.PI).toFixed(1)}°` : null],
    ["Time to ground", Number.isFinite(object.guardrail_roll?.first_ground_contact_s)
      ? `${(object.guardrail_roll.first_ground_contact_s * 1000).toFixed(1)} ms` : null],
    ["Tilt", pole ? `${(-object.pitch_rad * 180 / Math.PI).toFixed(1)}°` : null],
    ["Bend", pole?.bend ? `${(pole.bend.angle_rad * 180 / Math.PI).toFixed(2)}°` : null],
    ["Permanent bend", pole?.bend ? `${(pole.bend.permanent_angle_rad * 180 / Math.PI).toFixed(2)}°` : null],
    ["Centre of mass", pole?.center_of_mass_m?.map(value => value.toFixed(2)).join(", ")],
    ["First ground contact", groundContacts],
    ["Compression", pole?.ground_compression ? `${(pole.ground_compression.compression_m * 1000).toFixed(1)} mm` : null],
    ["Peak compression", pole?.ground_compression ? `${(pole.ground_compression.peak_compression_m * 1000).toFixed(1)} mm` : null],
    ["Damping loss", pole?.ground_compression ? `${pole.ground_compression.damping_work_j.toFixed(1)} J` : null],
    ["Last base load", Number.isFinite(pole?.last_slipbase_contact_s)
      ? `${(pole.last_slipbase_contact_s * 1000).toFixed(1)} ms` : null],
    ["Normal impulse", Number.isFinite(pole?.slipbase_normal_impulse_ns) ? `${pole.slipbase_normal_impulse_ns.toFixed(1)} N·s` : null],
    [poleContact?.subsequent_impact ? "Pole contact force" : "Sliding contact force",
      poleContact ? `${(Math.hypot(...poleContact.normal_force_on_pole_n) / 1000).toFixed(2)} kN` : null],
    ["Contacts", poleContact?.active_patches > 1 ? poleContact.active_patches : null],
    ["Compression", poleContact && !poleContact.crush ? `${(100 * poleContact.compression_m).toFixed(1)} cm` : null],
    ["Elastic compression", poleContact?.crush ? `${(100 * poleContact.crush.elastic_compression_m).toFixed(1)} cm` : null],
    ["Permanent shortening", poleContact?.crush ? `${(100 * poleContact.crush.permanent_shortening_m).toFixed(1)} cm` : null],
    ["Crush energy", poleContact?.crush ? `${(poleContact.crush.plastic_work_j / 1000).toFixed(2)} kJ` : null],
    ["Plate mass", Number.isFinite(object.pole_slipbase_upper_plate?.mass_kg)
      ? `${object.pole_slipbase_upper_plate.mass_kg.toFixed(1)} kg` : null],
    ["Clamped bolts", bolts.length ? `${bolts.filter(bolt => !Number.isFinite(bolt.exit_s)).length} / ${bolts.length}` : null],
    ["Bolt release time", bolts.flatMap((bolt, i) => Number.isFinite(bolt.exit_s)
      ? [`${i + 1} 號 ${(1000 * bolt.exit_s).toFixed(1)} ms`] : []).join("、")],
    ["Slip energy", Number.isFinite(clamps?.friction_work_j) ? `${clamps.friction_work_j.toFixed(1)} J` : null],
    ["Remaining fracture energy", object.pole_support ? `${(object.pole_support.remaining_work_j / 1000).toFixed(2)} kJ` : null],
    ["Source", object.source_agent_id ? `${object.source_agent_id}${object.source_component_id ? ` / ${object.source_component_id}` : ""}` : null],
    ["Blocked lane", (object.blocked_lane_ids ?? []).join("、")],
    ["Dimensions", sizeText([object.length_m, object.width_m, object.height_m], renderer.country)],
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
  const wheelSupport = agent.suspension_geometry?.wheels?.map(wheel => wheel?.road_support);
  const wheelLabels = ["Front left", "Front right", "Rear left", "Rear right"];
  const airborneWheels = wheelSupport?.flatMap((wheel, i) => wheel?.airborne ? [wheelLabels[i]] : []);
  const tractor = agent.articulation?.tractor;
  const driveAxles = tractor?.drive_axles;
  const hitchRollMoment = agent.articulation?.hitch?.roll_moment_nm;
  const hitchRollCoupling = agent.articulation?.hitch?.roll_coupling;
  const trailer = agent.articulation?.trailer;
  const tandemAxleLoads = trailer?.tandem_axles?.every(axle => axle.wheel_loads_n?.length === 2)
    ? trailer.tandem_axles.map(axle => axle.wheel_loads_n[0] + axle.wheel_loads_n[1]) : null;
  const tyreEdgeLoads = trailer?.tandem_axles?.map(axle => (axle.tyre_edge_contacts ?? [])
    .reduce((sum, contact) => sum + (contact?.normal_force_n ?? 0), 0));
  const sprungTandem = typeof trailer?.tandem_unloaded === "boolean";
  const tandemUnloaded = sprungTandem && (tandemAxleLoads?.every(load => load === 0) ?? trailer.tandem_unloaded);
  const trailerSupport = trailer?.road_contact || trailer?.roll_phase === "grounded" ? "Body contact" :
    tandemUnloaded ? "Both axles unsupported" : trailer?.roll_phase === "rocking" ? "One-sided support" : null;
  const hitchStop = agent.articulation?.hitch_stop;
  const hitchCushion = hitchStop?.cushion;
  const hitch = agent.articulation?.hitch;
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
    ["ID", agent.id], ["Type", variantTitle(agent) ?? typeLabel(agent, agent.type)], ["State", agent.type === "pedestrian" && state === "moving" ? "Walking" : STATE_LABELS[state] ?? state],
    ["Speed", speedText(agent.speed, renderer.country), Number.isFinite(limit) && agent.speed > limit * 1.05],
    ["Speed limit", Number.isFinite(limit) ? speedText(limit, renderer.country) : null],
    ["Position", agent.position_m.map(value => value.toFixed(1)).join(", ")],
    ["Lateral offset", Number.isFinite(detail.lateral_offset_m) ? lengthText(detail.lateral_offset_m, renderer.country, 2) : null],
    ["Lane", detail.lane_id], ["Profile", profiles], ["Movement", detail.movement_id], ["Single lane", section?.id],
    ["Footpath", detail.walk_link_id],
    ["Crosswalk", crosswalkId ? `${crosswalkId}${crossing?.source_osm_way_id ? `（OSM ${crossing.source_osm_way_id}）` : ""}`
      + (crossing?.signal_group_id ? `・${crossing.signal_group_id}${crossingSignal ? ` ${SIGNAL_LABELS[crossingSignal] ?? crossingSignal}` : ""}` : crossing ? " · Unsignalised" : "") : null],
    ["Refuge", refuge ? `${refugeId}　${refuge.count}${Number.isFinite(refuge.capacity) ? ` / ${refuge.capacity}` : ""} 人（含穿越中前往者）` : refugeId ?? null,
      !!refuge && Number.isFinite(refuge.capacity) && refuge.count >= refuge.capacity],
    ["Failure", detail.vehicle_failure ? [FAILURE_STATES[detail.vehicle_failure.state] ?? detail.vehicle_failure.state,
      Number.isFinite(detail.vehicle_failure.max_speed_mps) && detail.vehicle_failure.max_speed_mps > 0 ? `上限 ${speedText(detail.vehicle_failure.max_speed_mps, renderer.country)}` : null,
      detail.vehicle_failure.pullover_id ? `避車處 ${detail.vehicle_failure.pullover_id}` : null].filter(Boolean).join("・") : null, !!detail.vehicle_failure],
    ["Rider", detail.rider_outcome ? `${RIDER_OUTCOMES[detail.rider_outcome] ?? detail.rider_outcome}` +
      `${detail.source_vehicle_id ? "" : detail.rider_separated ? " (separated)" : ""}` : null, !!detail.rider_outcome && detail.rider_outcome !== "stayed"],
    ["Source vehicle", detail.source_vehicle_id ? `${detail.source_vehicle_id}${detail.rider_role ? `（${RIDER_ROLES[detail.rider_role] ?? detail.rider_role}）` : ""}` : null],
    ["Lane change", change ? `→ ${change.target_lane_id ?? ""}${Number.isFinite(change.progress) ? ` ${Math.round(change.progress * 100)}%` : ""}` : null],
    ["Destination", detail.destination_group_id ? `${detail.destination_group_id}: ${detail.assigned_end_lane_id ?? ""}`
      + (detail.preferred_end_lane_id && detail.preferred_end_lane_id !== detail.assigned_end_lane_id ? `（原 ${detail.preferred_end_lane_id}）` : "") : null],
    ["Behaviour", RIDER_BEHAVIORS[detail.behavior] ?? detail.behavior], ["Waiting for", detail.wait_reason ? (WAIT_LABELS[detail.wait_reason] ?? detail.wait_reason) : null],
    ["Bus stop", detail.transit_stop ? `${detail.transit_stop.stop_id}・${detail.transit_stop.phase === "dwelling" ? "Boarding" : "Ready"}` : null],
    ["Action", detail.maneuver ? `${detail.maneuver.type}${detail.maneuver.reason_agent_id ? ` ← ${detail.maneuver.reason_agent_id}` : ""}` : null],
    ["Physics", agent.physics_state === "moving" ? "Active" : agent.physics_state === "settled" ? "At rest" : null],
    ["Airborne wheels", wheelSupport?.some(Boolean) ? airborneWheels.join("、") || "Grounded wheels" : null],
    ["Damage", damage && (damage.severity || damage.disabled) ? [SEVERITY[damage.severity] ?? damage.severity, damage.disabled ? "Disabled" : null].filter(Boolean).join("・") : null, !!damage?.disabled],
    ["Crush", localMeasures(crush, renderer.country)], ["Impact delta-v", Number.isFinite(damage?.max_delta_v_mps) ? speedText(damage.max_delta_v_mps, renderer.country) : null],
    ["Parts", parts.join("、")], ["Blocked lane", (detail.blocked_lane_ids ?? []).join("、")],
    ["Rescue", detail.response_role ? `${ROLE_LABELS[detail.response_role] ?? detail.response_role}${detail.response_to ? ` → ${detail.response_to}` : ""}` : null],
    ["Under tow", detail.tow_vehicle_id ? `由 ${detail.tow_vehicle_id}` : null],
    ["Yaw rate", Number.isFinite(detail.yaw_rate_rad_s) && Math.abs(detail.yaw_rate_rad_s) > 0.005 ? `${(detail.yaw_rate_rad_s * 180 / Math.PI).toFixed(1)} °/s` : null],
    ["Drive axle load", driveAxles?.map((axle, i) => `${i ? "Rear axle" : "Front axle"} ${(axle.load_n / 1000).toFixed(1)} kN`).join("／"),
      driveAxles?.some(axle => axle.load_n === 0)],
    ["Tractor roll", Number.isFinite(tractor?.roll_rad) ? `${(tractor.roll_rad * 180 / Math.PI).toFixed(1)}°` : null],
    ["Fifth wheel torque", Number.isFinite(hitchRollMoment) ? `${(hitchRollMoment / 1000).toFixed(2)} kN·m` : null],
    ["Coupling compression", hitchRollCoupling
      ? hitchRollCoupling.compression_rad > 0 ? `${(hitchRollCoupling.compression_rad * 180 / Math.PI).toFixed(2)}°` : "Free travel"
      : null],
    ["Trailer roll", Number.isFinite(trailer?.roll_rad) ? `${(trailer.roll_rad * 180 / Math.PI).toFixed(1)}°` : null],
    ["Trailer pitch", sprungTandem && Number.isFinite(trailer.pitch_rad) ? `${(trailer.pitch_rad * 180 / Math.PI).toFixed(1)}°` : null],
    ["Vertical speed", sprungTandem && Number.isFinite(trailer.velocity_mps?.[2]) ? `${trailer.velocity_mps[2].toFixed(2)} m/s` : null],
    ["Wheel load", trailer?.axle_wheel_loads_n?.map((load, side) => `${side ? "Right" : "Left"} ${(load / 1000).toFixed(1)} kN`).join("／"),
      trailer?.axle_wheel_loads_n?.some(load => load === 0)],
    ["Axle load", tandemAxleLoads?.map((load, i) => `${i ? "Rear axle" : "Front axle"} ${(load / 1000).toFixed(1)} kN`).join("／"),
      tandemAxleLoads?.some(load => load === 0)],
    ["Axle roll", trailer?.tandem_axles?.every(axle => Number.isFinite(axle.axle_roll_rad))
      ? trailer.tandem_axles.map((axle, i) => `${i ? "Rear axle" : "Front axle"} ${(axle.axle_roll_rad * 180 / Math.PI).toFixed(1)}°`).join("／") : null],
    ["Step contact", tyreEdgeLoads?.some(load => load > 0)
      ? tyreEdgeLoads.map((load, i) => `${i ? "Rear axle" : "Front axle"} ${(load / 1000).toFixed(1)} kN`).join("／") : null],
    ["Trailer support", trailerSupport, tandemUnloaded || trailer?.roll_over_center],
    ["Joint angle", hitchStop ? `${(hitchStop.angle_rad * 180 / Math.PI).toFixed(1)}°（限位 ±${(hitchStop.limit_rad * 180 / Math.PI).toFixed(1)}°）` : null,
      hitchStop?.engaged],
    ["Buffer torque", hitchCushion ? `${(hitchCushion.resisting_moment_nm / 1000).toFixed(2)} kN·m` : null],
    ["Vertical travel", hitch ? `${(hitch.trailer_point_m[2] - hitch.tractor_point_m[2]).toFixed(3)} m` : null],
    ["Dimensions", sizeText([agent.length_m, agent.width_m, ...(agent.height_m ? [agent.height_m] : [])], renderer.country)],
    ["Driver", [detail.aggressive ? "Aggressive" : null, detail.distracted ? "Distracted" : null].filter(Boolean).join("、") || null],
  ]);
}

// Scene data: where the map came from and how much of it is modelled (import_metadata), vertical profiles, the
// pedestrian network and each crosswalk's binding (source way, signal group, controller nodes).
const MODEL_STATUS = { "approximate-synthetic-controls": "近似（號誌時制為合成）", approximate: "近似", verified: "已核對" };
const DIAGNOSTIC_LABELS = {
  inferred_lane_counts: "車道數推定", bus_lane_unplaced: "公車專用車道未定位", turn_across_bus_lane: "跨公車道轉向推定", turn_only_from_bus_lane: "公車道限定箭頭推定", estimated_vertical_profile: "高程推定", shared_single_lane_omitted: "共用單線省略",
  shared_single_lane_controls_unverified: "共用單線停讓未經實測",
  traffic_signals_without_timing: "號誌無時制", osm_pedestrian_crossing_bound: "行穿線已綁定", osm_pedestrian_signal_timing_unverified: "行人號誌時制未核對",
  osm_pedestrian_refuge_in_motor_envelope: "庇護島步道與車流重疊（已移除）", unprofiled_road_tied_to_vertical_profile: "未補錄道路沿用剖面高度",
  osm_pedestrian_crossing_unbound: "行穿線未綁定", osm_pedestrian_road_connection_unbound: "步道與道路未接上", osm_pedestrian_way_unsupported: "不支援的步行路段",
  junction_priority_unverified: "無號誌路口（依道路等級與各國讓行規則推定）", unverified_widths_lane_connections_and_road_elevation: "車道寬、連接與高程未核對",
  conditional_access_unresolved: "條件通行未解析", cross_section_transition_unverified: "斷面漸變未核對", degenerate_controlled_movement: "受控動線退化",
  busway_mode_override_unresolved: "公車專用道的其他車種例外未解析",
  lane_change_with_route_restriction_omitted: "受路線限制的換道已省略", no_routable_roads_in_selection: "選取範圍內無可行駛道路",
  osm_lane_change_tag_unresolved: "換道標籤未解析", osm_lane_change_window_unresolved: "換道區段未解析", osm_priority_junction_unresolved: "優先路口未解析",
  osm_priority_sign_unresolved: "優先標誌未解析", osm_roundabout_entry_unresolved: "圓環入口未解析", osm_turn_lanes_branch_unresolved: "轉向車道分岔未解析",
  osm_turn_lanes_exit_not_found: "轉向車道出口未找到", osm_turn_lanes_unresolved: "轉向車道未解析", snapshot_coverage_unverified: "快照涵蓋範圍未核對",
  snapshot_does_not_cover_selection: "快照未涵蓋選取範圍", turn_restriction_unresolved: "轉向限制未解析", variable_oneway: "可變單行道",
  junction_path_radius_below_vehicle_minimum: "部分轉向半徑小於車種最小迴轉半徑", junction_path_not_tangent: "部分轉向路徑未與車道相切",
  signal_cluster_not_merged: "號誌路口的多個節點未合併",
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
    host.textContent = "No geodata for this scenario.";
    return;
  }
  const diagnostics = meta?.diagnostics ?? [];
  const counts = new Map();
  for (const item of diagnostics) counts.set(item.code, (counts.get(item.code) ?? 0) + 1);
  const profiles = meta?.vertical_profiles;
  const rows = present([
    ["Source", meta?.source ? `${meta.source.provider ?? ""}${meta.source.snapshot_time ? `　${meta.source.snapshot_time.slice(0, 10)}` : ""}${meta.source.license ? `　${meta.source.license}` : ""}` : null],
    ["Model status", meta?.model_status ? MODEL_STATUS[meta.model_status] ?? meta.model_status : null],
    ["Local signals", meta ? (meta.field_controls_verified ? "已核對" : "Unchecked") : null, meta && !meta.field_controls_verified],
    ["Profile", profiles ? `${(profiles.sources ?? []).map(source => `${source.id}（${PROFILE_BASIS[source.basis] ?? source.basis}）`).join("、")}　套用 ${(profiles.applied_way_ids ?? []).length} 條道路` : null],
    ["Walking network", network ? `${network.nodes?.length ?? 0} 節點・${network.links?.length ?? 0} 連接`
      + `・行穿線 ${new Set((network.links ?? []).map(link => link.crosswalk_id).filter(Boolean)).size}・庇護島 ${refugeLinks(map)?.ids.size ?? 0}` : null],
    ["Refuge capacity", (network?.refuges ?? []).filter(item => Number.isFinite(item.capacity)).map(item => `${item.id} ${item.capacity} 人`).join("、")],
    ["Diagnostics", diagnostics.length ? [...counts].map(([code, count]) => `${DIAGNOSTIC_LABELS[code] ?? code} ${count}`).join("、") : null],
  ]);
  const crossingRows = crossings.map(crossing => {
    const group = crossing.signal_group_id;
    const controllers = crossing.source_signal_controller_node_ids ?? (crossing.source_signal_controller_node_id ? [crossing.source_signal_controller_node_id] : []);
    const nodes = crossing.source_osm_node_ids ?? (crossing.source_osm_node_id ? [crossing.source_osm_node_id] : []);
    return el("li", { title: `編號 ${crossing.id}${group ? `\n號誌群組 ${group}` : ""}`, text: `${readableCrossing(crossing.id)}${crossing.source_osm_way_id ? `　OSM ${crossing.source_osm_way_id}` : ""}`
      + `　${group ? `號誌 ${readableSignalGroup(group)}` : "Unsignalised"}${controllers.length ? `　控制 ${controllers.join("、")}` : ""}`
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
  const counts = { swerve: 0, meeting: 0 };
  // Everything here is "so far": a replay holds the events of its whole run, so only those up to the time shown are counted.
  // Accidents are chains of contact (accident-accounting.js), not the raw contact rows.
  const events = app.source?.events ?? [], now = app.source?.time ?? Infinity, shown = event => !(event.time > now + 1e-6);
  const tracker = incidentTracker(events);
  for (const event of events) {
    if (event.important && event.category !== "collision" && event.category in counts && shown(event)) counts[event.category]++;
  }
  const nearMiss = events.filter(event => event.raw?.type === "near_miss" && shown(event)).length;
  const wrecks = agents.filter(agent => agent.damage?.disabled).length;
  const closed = sample?.observation?.closed_lane_ids?.length ?? 0;
  const accidents = tracker.count(now), touches = tracker.touches(now);
  $("#statusText").textContent = `Vehicles ${moving.length} · Mean ${speedText(average, renderer.country)} · Stopped ${stopped} · Crashes ${accidents}`;
  $("#metricsUnit").textContent = `Speed in ${speedUnit(renderer.country)}`;
  host.replaceChildren(
    metric("Vehicles", String(moving.length)), metric("Mean speed", `${(average * speedFactor("m/s", renderer.country)).toFixed(1)}`), metric("Stopped", String(stopped)),
    metric("Crashes", String(accidents), (m ? m.contacts.severe : 0) > 0), metric("Contacts", String(touches)),
    metric("Near misses", String(m?.nearMisses ?? nearMiss)), metric("Avoidance", String(counts.swerve)),
    metric("Passing", String(m?.meetings ?? counts.meeting)), metric("Completed", String(m?.completed ?? "—")),
    metric("Violations", String(m?.violations ?? "—")),
    ...(wrecks ? [metric("Crashed vehicles", String(wrecks), true)] : []),
    ...(closed ? [metric("Close lane", String(closed), true)] : []),
  );
}

// Control and road state chips. Each provider returns [{ cls, text, title? }] for one kind of state.
const RAIL_CLASS = { open: "green", warning: "flashing_red", occupied: "red", recovery: "yellow" };
const EFFECT_CLASS = { reported: "off", restricted: "yellow", closed: "red" };
const kmh = mps => `${Math.round(mps * 3.6)} km/h`;
const tickSeconds = tick => `${(tick * (app.source?.stepSeconds ?? 0.1)).toFixed(1)}s`;
const STATUS_PROVIDERS = [
  ["Signals", (observation, map) => Object.entries(observation.signals ?? {}).map(([id, signal]) => {
    // Crossing groups name their role (vehicle or pedestrian head) and the source controller / crossing nodes.
    const spec = map?.signal_groups?.find(item => item.id === id);
    const role = CROSSING_ROLES[spec?.crossing_role];
    const crossings = (map?.crosswalks ?? []).filter(item => item.signal_group_id === id).map(item => item.id);
    const redDisplay = signal?.red_display === "arrow" ? "Red arrow" : signal?.red_display === "circular" ? "Red light" : null;
    const name = readableSignalGroup(id);
    const label = [role, name, redDisplay].filter(Boolean).join("・");
    return { cls: signal?.state ?? "", text: label,
      title: [name === id ? null : `號誌群組 ${id}`, signal?.state === "permissive_green" ? "Yield before turning" : SIGNAL_LABELS[signal?.state] ?? signal?.state,
        spec?.source_node_id ? `控制節點 ${spec.source_node_id}` : null, spec?.source_crossing_node_id ? `穿越節點 ${spec.source_crossing_node_id}` : null,
        crossings.length ? `行穿線 ${crossings.join("、")}` : null].filter(Boolean).join("\n") };
  })],
  ["Turn box", observation => Object.entries(observation.waiting_areas ?? {}).map(([id, area]) => {
    const occupied = area.slots.filter(slot => slot.agent_id !== null).length;
    return { cls: occupied === area.capacity ? "red" : occupied ? "amber" : "off", text: `${id} ${occupied}/${area.capacity}`,
      title: area.slots.filter(slot => slot.agent_id !== null).map(slot =>
        [slot.channel_id, `第 ${slot.slot + 1} 格`, slot.agent_id].filter(Boolean).join("・")).join("\n") };
  })],
  ["Refuge", (observation, map) => (map?.pedestrian_network?.refuges ?? []).map(spec => {
    const state = refugeState(spec.id, observation, map);
    const full = Number.isFinite(state.capacity) && state.count >= state.capacity;
    return { cls: full ? "red" : state.count ? "amber" : "off",
      text: `${spec.id} ${state.count}${Number.isFinite(state.capacity) ? `/${state.capacity}` : ""} 人${state.waiting.length ? `・${state.waiting.length} 人等名額` : ""}`,
      title: [state.on.length ? `島上：${state.on.join("、")}` : null, state.heading.length ? `穿越中前往：${state.heading.join("、")}` : null,
        state.waiting.length ? `等名額：${state.waiting.join("、")}` : null].filter(Boolean).join("\n") };
  })],
  ["Rail crossing", (observation, map) => (observation.rail_crossings ?? []).map(crossing => {
    const spec = map?.rail_crossings?.find(item => item.id === crossing.id);
    return { cls: RAIL_CLASS[crossing.phase] ?? "", text: `${crossing.id}・${RAIL_PHASES[crossing.phase] ?? crossing.phase}`
      + (crossing.train_ids?.length ? `・${crossing.train_ids.join("、")}` : ""),
      title: (spec?.trains ?? []).map(train => `${train.id} 警報 ${tickSeconds(train.warning_tick)}・進入 ${tickSeconds(train.enter_tick)}`
        + `・離開 ${tickSeconds(train.exit_tick)}・開放 ${tickSeconds(train.reopen_tick)}`).join("\n")
        + (spec?.approach_speed_mps ? `\n接近速度 ${kmh(spec.approach_speed_mps)}` : "") };
  })],
  ["Single lane", (observation, map) => (observation.single_lane_sections ?? []).map(state => {
    const spec = map?.single_lane_sections?.find(item => item.id === state.id);
    const inside = (observation.agents ?? []).filter(agent => agent.movement_id && spec?.movement_ids?.includes(agent.movement_id)).map(agent => agent.id);
    return { cls: state.permitted_movement_id ? "green" : inside.length ? "yellow" : "off",
      text: `${state.id} ${state.permitted_movement_id ? `▶ ${state.permitted_movement_id}` : inside.length ? `占用 ${inside.join("、")}` : "Empty"}`
        + (state.priority_movement_id ? `・上坡優先 ${state.priority_movement_id}` : ""),
      title: spec ? [`退讓 ${spec.yield_setback_m} m`, `接近 ${spec.approach_distance_m} m`, `出口淨空 ${spec.exit_clearance_m} m`,
        `清空 ${spec.clearance_ticks} 步`, spec.max_convoy_vehicles ? `車隊上限 ${spec.max_convoy_vehicles}` : null, `管制 ${spec.control_source}`]
        .filter(Boolean).join("\n") : "" };
  })],
  ["Road incident", observation => (observation.road_incidents ?? []).map(incident => {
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
  ["Surface", observation => (observation.surface_patches ?? []).map(patch => ({ cls: patch.kind === "water" ? "blue" : "amber",
    text: `${PATCH_KINDS[patch.kind] ?? patch.kind} ${patch.id}・抓地 ${Math.round((patch.grip_scale ?? 1) * 100)}%`,
    title: patch.source_agent_id ? `來源 ${patch.source_agent_id}` : "" }))],
  ["Work zone", observation => {
    const active = observation.active_lane_change_restriction_ids ?? [];
    return active.length ? [{ cls: "amber", text: `施工標線 ${active.length} 段`, title: active.join("\n") }] : [];
  }],
  // Mount status for any sensor type; detection counts for radar only (lidar returns change with every vehicle).
  ["Sensor", observation => (observation.range_measurements ?? []).filter(item => item.type === "radar" || SENSOR_STATUS[item.status]).map(item => {
    if (SENSOR_STATUS[item.status]) {
      return { cls: item.status === "mount_damaged" ? "red" : "off", text: `${item.sensor_id} ${SENSOR_STATUS[item.status]}`,
        title: item.status === "mount_damaged" ? "Damaged mount" : "Vehicle unavailable" };
    }
    const count = item.detections?.length ?? 0;
    const attenuation = Math.max(0, ...(item.detections ?? []).map(d => d.rain_attenuation_db ?? 0));
    return { cls: count ? "violet" : "red", text: `${item.sensor_id} ${count ? `${count} 目標` : "No echoes"}`,
      title: count ? `雨衰 ${attenuation.toFixed(2)} dB` : (observation.weather?.ambient?.condition ?? "") };
  })],
  ["Line of sight", observation => (observation.driver_visibility ?? []).flatMap(view => {
    if (view.status !== "ok") return [{ cls: "off", text: `${who(view.agent_id ?? view.observer_id)} ${VISIBILITY_STATUS[view.status] ?? view.status}` }];
    return (view.targets ?? []).map(target => ({
      cls: { visible: "green", attenuated: "amber", occluded: "red" }[target.status] ?? "off",
      text: `${who(view.agent_id ?? view.observer_id)} → ${who(target.target_id)} ${VISIBILITY_STATUS[target.status] ?? target.status}`,
      title: [Number.isFinite(target.clear_rays) ? `無遮蔽射線 ${target.clear_rays}／3，可見 ${target.visible_rays ?? 0}／3` : null,
        target.blocker_ids?.length ? `遮蔽物 ${target.blocker_ids.join("、")}` : null].filter(Boolean).join("\n"),
    }));
  })],
];

// What a person is told for an id, wherever it is shown (ui/names.js).
function who(id) { return names().call(id, id); }

function renderSignals() {
  const host = $("#signalsBody");
  const observation = app.lastSample?.observation ?? {};
  const map = app.lastSample?.scene?.map;
  const nodes = [];
  for (const [group, provider] of STATUS_PROVIDERS) {
    const chips = provider(observation, map);
    if (!chips.length) continue;
    if (nodes.length || group !== "Signals") nodes.push(el("span", { class: "group", text: group }));
    const said = names();
    for (const chip of chips.slice(0, 120)) {
      const text = said.plain(chip.text);
      nodes.push(el("span", { class: `signal ${chip.cls}`, title: [text === chip.text ? "" : chip.text, chip.title].filter(Boolean).join("\n") }, el("i"), text));
    }
    if (chips.length > 120) nodes.push(el("span", { class: "hint", text: `另有 ${chips.length - 120} 組` }));
  }
  host.replaceChildren(...(nodes.length ? nodes : [el("span", { class: "hint", text: "No signals in this scene." })]));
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
  app.eventPosition = app.reveal = focus.position;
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

// Particle emitters for the renderer (effects.js): vehicle fires from a package's physics sidecar. Agent-driven effects (tyre smoke,
// damaged parts) come from the agents.
const effectEmitters = (source, observation) => ({ time: observation.time_ns / 1e9,
  fires: (source.effects ?? []).filter(effect => effect.kind === "vehicle_fire" && Array.isArray(effect.position_m)) });
let lastFrame = performance.now();
let lastUi = 0;
function frame(now) {
  if (app.modalSurface?.() || app.regionPanel?.isOpen() || app.builderPanel?.isOpen()) {
    lastFrame = now;
    // A full page covers the scene: nothing to draw, but the comparison and the status text still follow their sources.
    if (layout.covered && now - lastUi > 500) { lastUi = now; updateUi(); }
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
        if (app.building?.key !== key) {
          const origin = originOf(sample.scene);
          const originKey = origin ? `${origin.lat},${origin.lon}` : null;
          // A real place's surroundings are read first: its roads are then built once, not bare and again with them.
          const coming = app.scenery.pending && origin ? ahead(app.scenery.pending, sample.scene, originKey) : null;
          // Its vehicles' meshes are fetched meanwhile, so that the first picture has them.
          const step = coming && readStep(coming, renderer.wantMeshes?.(sample.scene, bodiesOf(sample.observation)) !== false, performance.now());
          if (step === "wait") {
            sceneryStatus("Building scenery…");
            $("#lookLoading").textContent = "Reading scene…";
            $("#lookLoading").hidden = !display.realism;
            requestAnimationFrame(frame);
            return;
          }
          // Another place's surroundings never come into this one's build.
          // The houses of the first picture are those near where the camera will look.
          const watched = source.kind === "place-drive" ? "ego" : source.follow;
          const followed = watched && bodiesOf(sample.observation).find(agent => agent.id === watched)?.position_m;
          const fresh = app.framedFor !== sample.sceneKey.split(":").slice(0, 2).join(":") && !app.preserveCamera;
          const around = { look: followed ? followed.slice(0, 2) : fresh ? null : renderer.camera.target, ...(followed && { seat: true }),
            ...(coming && { scenery: coming.data ?? (app.scenery.origin === originKey ? app.scenery.data : null) }) };
          app.sceneKey = null; // what is on the screen goes with none from here on
          app.building = { key, coming, step, origin, originKey, steps: renderer.sceneSteps(sample.scene, { showGuides: display.showGuides, tunnelCutaway }, around) };
        }
        // Made in pieces with a frame between them: the page stays alive, and the last picture stands until this one is whole.
        if (!app.building.steps.next().done) { requestAnimationFrame(frame); return; }
        const { coming, step, origin, originKey } = app.building, { bounds } = renderer.built;
        app.building = null;
        app.sceneKey = key;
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
        if (coming) {
          const path = app.scenery.pending;
          app.scenery.pending = null;
          ahead.drop();
          // Given up on for now: the bare roads are on the screen, and the surroundings go in when the same read ends.
          if (step === "bare") applyScenery(path, coming.read);
          else if (coming.data) sceneryShown(path, coming.data, origin, () => renderer.sceneryCounts);
          else {
            if (app.scenery.origin !== originKey) Object.assign(app.scenery, { data: null, origin: null });
            sceneryStatus(coming.error.message);
          }
        } else if (app.scenery.pending) applyScenery(app.scenery.pending);
        else if (app.scenery.data && originKey !== app.scenery.origin) {
          if (originKey && app.scenery.path) applyScenery(app.scenery.path);
          else { renderer.setScenery?.(null); app.scenery.data = null; app.scenery.origin = null; sceneryStatus("Scene changed. Scenery removed."); }
        }
      }
      if (source.follow) {
        app.selectedId = source.follow;
        source.follow = null;
        setCamera("follow", { manual: true });
      }
      if (app.eventPosition) {
        setCamera("orbit");
        renderer.camera.target = app.eventPosition;
        renderer.camera.distance = Math.min(renderer.camera.distance, 60);
        renderer.camera.pitch = Math.max(renderer.camera.pitch, 1.15); // steeply, so that what happened is not behind a house
        app.eventPosition = null;
      }
      const observation = sample.observation;
      const agents = bodiesOf(observation);
      // Driving a car yourself, the driving views stay with it whatever else is clicked.
      const own = source.kind === "place-drive";
      const focus = driving ? drivingFocus(own ? agents.filter(agent => agent.id === "ego") : agents, own ? "ego" : app.selectedId, app.drivingId) : null;
      if (driving) app.drivingId = focus?.id ?? null;
      const path = focus ? drivingPath(renderer.getDrivingMap(), focus, observation.closed_lane_ids) : null;
      const look = viewWeather(observation.weather);
      updateTrails(observation, observation.time_ns / 1e9);
      collectMarkers();
      for (const marker of app.markers) marker.age += dt;
      app.markers = app.markers.filter(marker => marker.age < marker.life);
      renderer.render({
        agents: display.realism && !meshesSettled && !driving ? [] : agents,
        drivingFocus: focus,
        drivingPath: path,
        signals: observation.signals,
        timeNs: observation.time_ns,
        paused: app.source?.status !== "playing",
        stepNs: sample.scene?.manifest?.step_ns,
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
        layers: { scenery: display.showScenery, buildingDetails: display.buildingDetails, shopSigns: display.shopSigns, overlapFade: display.overlapFade, selectionFade: display.selectionFade, cutawayM: app.cutawayM },
        measurementPoints: measurementPoints(sample.scene, observation),
        toolBands: [...externalBands(sample.external), ...(tools.update(sample) ?? []), ...pickedBands(sample.scene.map), ...(driveUi?.bands() ?? []),
          ...(app.eventMovement?.scene === sample.scene ? [{ points: app.eventMovement.path, width: 1.15, rgba: [0.56, 0.83, 0.87, 0.9] }] : [])],
        selectedId: app.selectedId,
        markers: display.showMarkers ? app.markers : [],
        trails: display.showTrails ? app.trails : null,
        colorMode: paintMode(display),
        showShadows: display.showShadows,
        showGuides: display.showGuides,
        showGrid: display.showGrid,
      }, dt);
      updateOverlay(agents);
      placeSelection();
      updateDrivingHud(focus, path);
    } else {
      renderer.render({ agents: [] }, dt);
      updateDrivingHud(null, null);
    }
  } else {
    renderer.render({ agents: [] }, dt);
  }
  if (app.reveal && !app.eventPosition) revealClear();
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
  const label = path ? PATH_LABELS[path.kind] : focus ? "No guidance" : "";
  const fields = [
    ["#drivingMode", mode],
    ["#drivingSpeed", String(speedNumber(speed, renderer.country) ?? "—")],
    ["#drivingUnit", speedUnit(renderer.country)],
    ["#drivingTarget", !focus ? "Waiting for vehicles" : names().call(focus.id, typeLabel(focus, "Vehicles"))],
    ["#drivingPath", label],
  ];
  for (const [selector, value] of fields) {
    const node = $(selector);
    if (node.textContent !== value) node.textContent = value;
  }
  $("#drivingTarget").title = focus?.id ?? "";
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
    label.textContent = `${agent.objectId ? OBJECT_KINDS[agent.objectKind] ?? "Object" : names().call(agent.id, typeLabel(agent, "Vehicles"))}・${speedText(agent.speed, renderer.country)}`;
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
  driveUi?.update();
  const fps = app.frameTimes.length;
  const stats = renderer.stats;
  const playing = source?.status === "playing";
  const play = $("#playButton");
  if (play.dataset.state !== String(playing)) {
    play.dataset.state = String(playing);
    play.innerHTML = iconSvg(playing ? "pause" : "play");
    play.title = playing ? "Pause (Space)" : "Play (Space)";
    play.setAttribute("aria-label", playing ? "Pause" : "Play");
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
  $("#reviewLabel").textContent = review ? "Reviewing recorded frames"
    : source.kind === "sandbox" ? (source.perf?.runUntil ? `快轉至 ${source.perf.runUntil.toFixed(0)} s` : playing ? "Live simulation" : "Paused")
      : source.kind === "replay" ? "Replay · Drag to seek"
      : source.kind === "place-live" ? (playing ? "Continuing" : "Continuation paused")
      : source.kind === "place-drive" ? (source.status === "done" ? "Drive ended" : playing ? "Driving" : "Driving paused") : "Live core";
  const perf = source.perf;
  const lines = [`${fps} fps・解析度 ${(stats.scale * 100).toFixed(0)}%`,
    `物件 ${stats.agents}（細 ${stats.drawn - stats.proxies}・簡 ${stats.proxies}・略 ${stats.culled}）`];
  let summary = "";
  let behindNote = null;
  if (!perf) {
    $("#perfDetail").replaceChildren(...[
      ["Display", `${fps} fps・解析度 ${(stats.scale * 100).toFixed(0)}%`], ["Render", `細 ${stats.drawn - stats.proxies}・簡 ${stats.proxies}・略 ${stats.culled}`],
    ].flatMap(([key, value]) => [el("span", { text: key }), el("b", { text: value })]));
  }
  if (perf) {
    const target = perf.rate === "max" || perf.runUntil ? "Max" : `×${perf.rate}`;
    const achieved = `×${perf.achieved.toFixed(perf.achieved < 10 ? 1 : 0)}`;
    lines.unshift(`Target ${target} · Actual ${achieved} · Step ${perf.stepMs.toFixed(2)} ms`);
    if (perf.behind) behindNote = "Below target";
    summary = perf.rate === "max" || perf.runUntil ? "Maximum speed" : `Speed ${perf.rate}×`;
    if (perf.behind) summary += `（實際 ${perf.achieved.toFixed(perf.achieved < 10 ? 1 : 0)}×）`;
    $("#perfDetail").replaceChildren(...[
      ["Simulation time", `${perf.simTime.toFixed(1)} s`], ["Target rate", target], ["Actual rate", achieved], ["Step time", `${perf.stepMs.toFixed(2)} ms`],
      ["Recording", `${perf.recordFrames} frames・${perf.recordMB.toFixed(1)} MB`], ["Recorded range", `${perf.recordedFrom.toFixed(1)}～${perf.recordedTo.toFixed(1)} s`],
      ["Display", `${fps} fps・解析度 ${(stats.scale * 100).toFixed(0)}%`], ["Render", `細 ${stats.drawn - stats.proxies}・簡 ${stats.proxies}・略 ${stats.culled}`],
    ].flatMap(([key, value]) => [el("span", { text: key }), el("b", { text: value })]));
  }
  // The numbers (fps, step time, object counts) stay in the page but are only shown with the 「顯示效能與除錯資訊」 option; a
  // slow-machine warning is always visible. Tests and the 顯示 tab read the same text.
  $("#hud").replaceChildren(...lines.map(line => el("div", { class: "hud-debug", text: line })), ...(behindNote ? [el("div", { class: "warn", text: behindNote })] : []));
  // Meshes, textures and surroundings arrive after the scene: say so while the realistic view is still filling in.
  const coming = { houses: "Building skyline…", ground: "Preparing ground…", signs: "Adding signs…" }[renderer.finishingWhat];
  $("#lookLoading").textContent = app.scenery.loading || app.scenery.pending ? "Building scene…" : coming ?? "Loading assets…";
  $("#lookLoading").hidden = !display.realism || (meshesSettled && !app.scenery.loading && !app.scenery.pending && !renderer.finishing && renderer.surfaces?.state !== "loading" && !stats.awaited);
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
  if (app.lastSample?.scene?.map !== app.relabelled) { app.relabelled = app.lastSample?.scene?.map; timeline.relabel(); }
  renderSelected();
  placeToast();
  $("#mechanicsEntry").hidden = !(source.kind === "replay" && source.frames?.length);
}

// --- startup -------------------------------------------------------------------------------------
applyLook();
requestAnimationFrame(frame);
// A server's places are real ones: what their view takes to set up is done before one is clicked.
if (!staticSite) (globalThis.requestIdleCallback ?? (make => setTimeout(make, 200)))(() => warmRealLook(renderer,
  { look: lookFor({ chosen: display.chosen, place: true, renderer: gpuName, failed: realismFailed }).look, busy: Boolean(app.source) }));

const core = new CorePanel($("#coreHost"), {
  onConnectLive: connectLive,
  onOpenRun: openRun,
  onRunsChanged: runs => renderRuns(runs),
  onOsmFiles: fillSceneryFiles,
  onConnection: ok => {
    if (!app.serverAvailable) return;
    const status = $("#serverStatus");
    status.textContent = ok ? "Connected" : "Disconnected";
    status.className = `pill ${ok ? "ok" : "warn"}`; // on a phone only the warning is shown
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
  onFramePlace(place) {
    if (!app.regionPanel) return "Map selection requires the local server.";
    return app.regionPanel.openPlace(place);
  },
  onOpenSite(options) {
    // The form is filled in but stays shut: the preview comes first, and 調整車流與設定 on it opens the form.
    layout.closeDrawer({ restoreFocus: false });
    $("#sitePreviewDock").dataset.formAway = "1";
    layout.selectTab("core", { focus: false });
    // Bring the filled-in form (with 預覽場景 and 執行場景) into view; it sits below the core status and recent jobs.
    const details = core.editSite(options);
    requestAnimationFrame(() => $("#sitePreviewDock").focus());
    details?.scrollIntoView?.({ block: "start" });
    // The map page is still closing at this point; scroll again once the tray has its final layout.
    requestAnimationFrame(() => details?.scrollIntoView?.({ block: "start" }));
    return details;
  },
  examples: () => library.items(),
  onOpenExample: (id, options) => { layout.selectTab("scenes"); if (!library.launch(id, options)) toast("Example unavailable.", true); },
  runLabel: runDisplayTitle, toast, staticSite,
});
app.modalSurface = () => app.mapHome.isOpen() || layout.covered;

// 怎麼用 on the start page: text steps plus the optional clips in media/. The open state is remembered; the help card links here.
const HOWTO_KEY = "junction-studio.howto-closed";
const howtoBox = $("#homeHowtoBox");
try { howtoBox.open = localStorage.getItem(HOWTO_KEY) === "0"; } catch { /* storage blocked: stays open */ }
howtoBox.addEventListener("toggle", () => { try { localStorage.setItem(HOWTO_KEY, howtoBox.open ? "0" : "1"); } catch { /* not remembered */ } });
mountHowto($("#homeHowto"), staticSite ? { steps: STATIC_HOWTO_STEPS } : {}).catch(error => console.warn("how-to clips unavailable", error));
$("#helpHowto").addEventListener("click", () => {
  $("#homeButton").click();
  howtoBox.open = true;
  howtoBox.scrollIntoView({ block: "start" });
});

// 首頁: closes the map, the builder, the region map and any tray, pauses the scene and shows the start page. A loaded scene
// stays loaded: 回到目前場景 on the start page brings it back (playing again if it was playing).
let resumePlaying = false;
$("#homeButton").addEventListener("click", () => {
  app.regionPanel?.setOpen(false);
  app.builderPanel?.setOpen(false);
  layout.closeDrawer({ restoreFocus: false });
  if ($("#homeResume").hidden) resumePlaying = app.source?.status === "playing";
  if (app.source?.status === "playing") app.source.pause();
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

// Back from a full screen: to the button that opened it, or to its tool when the tray is shut.
const focusEntry = (button, tool) => (button.getClientRects().length ? button : document.querySelector(`[data-tool="${tool}"]`)).focus();

function enableRegionMap(entry) {
  const toggle = $("#regionMode");
  const panel = createRegionPanel($("#regionPanel"), {
    entry,
    onToggle(open) {
      if (open) app.mapHome?.setOpen(false); // before this panel hides #viewport
      layout.closeDrawer({ restoreFocus: false });
      $(".layout").classList.toggle("is-region-map", open);
      $("#viewport").hidden = $("#workspaceTransport").hidden = open;
      toggle.setAttribute("aria-pressed", String(open));
      toggle.textContent = open ? "Select region" : "Back to region";
      toggle.setAttribute("aria-label", toggle.textContent);
      if (!open) {
        if (document.body.classList.contains("is-start")) $("#openWorld").focus();
        else focusEntry(toggle, "place");
      }
    },
    onReplay: (name, osm, engine) => openRun(name, osm, { autoplay: true, engine }),
    onComplete(message) {
      toast(message);
      core.poll();
    },
  });
  app.regionPanel = panel;
  toggle.addEventListener("click", () => { app.builderPanel?.setOpen(false); panel.setOpen(!panel.isOpen()); });
  toggle.hidden = false;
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
          label(open || !panel?.hasContent() ? "Draw roads" : "Back to editor");
          if (!open) { focusEntry(toggle, "roads"); refreshCustomScenarios(); }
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

// The toolbar and 「返回」 leave the full-screen screens (builder, region map). (The map page does the same in map-home.js.)
for (const button of document.querySelectorAll("[data-open-drawer], #backToScene")) {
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
const mechanicsPanel = new MechanicsPanel($("#mechanicsCharts"), { getSource: () => app.source,
  // Of the replay itself: the panel can be shown before the renderer has drawn its first frame and knows its country.
  getCountry: () => countryOf(app.source?.scenes?.[0]?.map) ?? renderer.country, plain: text => names().plain(text),
  title: () => $("#sourceName").textContent, toast });
app.mechanicsPanel = mechanicsPanel;
// Results and charts are full pages; an open tray closes under them.
const overStage = show => { layout.closeDrawer({ restoreFocus: false }); show(); };
const experimentResults = new ExperimentResults($("#experimentResults"), {
  // A replay from the results replaces the 3D view, so the overlay gets out of the way first.
  onOpenReplay: async (url, label, { mechanics = false } = {}) => {
    experimentResults.hide();
    const opened = await openReplay(progress => openReplayUrl(url, label, progress), label);
    if (mechanics && opened) mechanicsPanel.show();
  },
  getCountry: () => renderer.country,
  toast,
});
const experiments = new ExperimentPanel($("#experimentHost"), {
  onOpenResults: id => overStage(() => experimentResults.show(id)),
  onOpenMechanics: () => overStage(() => mechanicsPanel.show()),
  toast,
});
app.experimentPanel = experiments;
$("#tab-experiment").addEventListener("click", () => {
  experiments.openOn(app.source?.scene?.map?.import_metadata?.area?.origin ?? null, app.source?.osm ?? null);
  experiments.refresh();
});
$("#mechanicsEntry").addEventListener("click", () => mechanicsPanel.show());
if (app.source) core.setSource(app.source.kind, $("#sourceName").textContent);
(staticSite ? Promise.resolve(false) : core.init()).then(available => {
  app.serverAvailable = available;
  const status = $("#serverStatus");
  status.textContent = staticSite ? "Web Studio · v0.12" : available ? "Connected" : "Server offline";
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
  // The trays' own note points at 「找場景」, which the static site does not have.
  tools.replayNote = "Replay · Rules locked";
  staticUi.engineNote = mountEngineNote($("#viewport"));
  staticUi.mechanics = mountMechanicsButton($(".transport-tools"), { getSource: () => app.source, onOpen: () => mechanicsPanel.show() });
  const rows = await loadRecordings();
  staticUi.recordings = new Map(rows.map(row => [row.id, row]));
  library.setCore(rows.map(recordingEntry));
  library.setCoreUnavailable(true);
  adjustStartPage($("#homeStart"), rows, { onOpenRecording: row => openRecording(`${RECORDING_ID_PREFIX}${row.id}`) });
  staticUi.engineNote.show(app.source ? (app.source.kind === "sandbox" ? "sandbox" : "file") : null);
  staticUi.mechanics.update();
  const entry = new URLSearchParams(location.search).get("recording");
  if (staticUi.recordings.has(entry)) await openRecording(RECORDING_ID_PREFIX + entry);
}

// Legend colors exposed for the display tab (state colors double as the maneuver ring colors).
void TYPE_COLORS;
void STATE_COLORS;
