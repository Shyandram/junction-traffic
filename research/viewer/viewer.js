"use strict";

const ui = Object.fromEntries(Array.from(document.querySelectorAll("[id]"), element => [element.id, element]));
const context = ui.map.getContext("2d");
const signalNames = { green: "綠燈", yellow: "黃燈", red: "紅燈", off: "熄燈", unknown: "未知" };
const statusNames = { paused: "已暫停", running: "播放中", completed: "已完成", faulted: "模擬已停止" };
const capacitySignalNames = new Map([["ns", "南北向"], ["ew", "東西向"]]);
const layers = new Map([["tunnel", "隧道"], ["surface", "地表及匝道"], ["bridge", "橋面"]]);
const colors = getComputedStyle(document.documentElement);
const color = name => colors.getPropertyValue(`--${name}`).trim();
const roadColors = new Map([["bridge", color("bridge")], ["tunnel", color("tunnel")]]);
const agentColors = new Map([["car", color("car")], ["motorcycle", color("bike")], ["pedestrian", color("pedestrian")],
  ["heavy_vehicle", color("heavy")], ["articulated_vehicle", color("articulated")]]);
const closureColor = color("closure");
const layerFor = lane => roadColors.has(lane.road_class) ? lane.road_class : "surface";
let scene;
let state;
let bounds;
let lanesByLayer;
let laneLayers;
let movementLayers;
let elevationByLayer;
let signals;
let online = false;
let busy = false;

function text(element, value) {
  const next = String(value);
  if (element.textContent !== next) element.textContent = next;
}

function feedback(message) {
  text(ui.feedback, message);
  ui.feedback.hidden = !message;
}

async function request(path, options) {
  const response = await fetch(path, { ...options, signal: AbortSignal.timeout(4000) });
  const body = await response.json();
  if (response.ok) return body;
  throw Object.assign(new Error(body.error || "無法完成操作。"), { status: response.status, state: body.state });
}

function usesFixedScenario() {
  const mode = state?.settings.mode;
  return mode === "corridor" || mode === "exploration";
}

function windowAnchor() {
  const exploration = state?.frame.observation.exploration;
  return exploration?.requested_window_index ?? exploration?.window_indexes?.[0];
}

function updateControls() {
  const available = online && !busy && state;
  ui.play.disabled = !available || !["paused", "running"].includes(state.status);
  ui.step.disabled = !available || state.status !== "paused";
  ui.reset.disabled = !available;
  text(ui.play, state?.status === "running" ? "暫停" : "播放");
  const anchor = windowAnchor();
  const canMove = !ui.step.disabled && state.settings.mode === "exploration" && Number.isSafeInteger(anchor);
  ui["window-west"].disabled = !(canMove && anchor > state.settings.window_min);
  ui["window-east"].disabled = !(canMove && anchor < state.settings.window_max);
  ui["extend-east"].hidden = state?.settings.extend_available === undefined;
  ui["extend-east"].disabled = ui.step.disabled || state.settings.extend_available !== true;
}

function setScene(next) {
  scene = next;
  const map = scene.map;
  const attribution = typeof map.attribution === "string" ? map.attribution.trim() : "";
  text(ui["map-attribution"], attribution);
  ui["map-attribution"].hidden = !attribution;
  const points = [
    ...map.lanes.flatMap(lane => lane.centerline_m ?? []),
    ...map.movements.flatMap(movement => movement.path_m ?? []),
    ...map.stop_lines.flatMap(stop => stop.line_m),
    ...(map.exit_lines ?? []).flatMap(line => line.line_m),
  ];
  bounds = points.length ? points.reduce(([left, bottom, right, top], [x, y]) => [
    Math.min(left, x), Math.min(bottom, y), Math.max(right, x), Math.max(top, y),
  ], [Infinity, Infinity, -Infinity, -Infinity]) : [-1, -1, 1, 1];
  laneLayers = new Map(map.lanes.map(lane => [lane.id, layerFor(lane)]));
  movementLayers = new Map(map.movements.map(movement => [movement.id, [
    laneLayers.get(movement.incoming_lane_id) ?? "surface", laneLayers.get(movement.outgoing_lane_id) ?? "surface",
  ]]));
  lanesByLayer = new Map([...layers.keys()].map(layer => [layer, []]));
  elevationByLayer = new Map();
  for (const lane of map.lanes) {
    const layer = laneLayers.get(lane.id);
    lanesByLayer.get(layer).push(lane);
    const [bottom, top] = elevationByLayer.get(layer) ?? [Infinity, -Infinity];
    elevationByLayer.set(layer, (lane.centerline_m ?? []).reduce(([minimum, maximum], point) => [
      Math.min(minimum, point[2]), Math.max(maximum, point[2]),
    ], [bottom, top]));
  }
  const previousLayer = ui.layer.value;
  const activeLayers = [...layers].filter(([layer]) => lanesByLayer.get(layer).length > 0);
  ui.layer.replaceChildren(new Option("全部", "all"), ...activeLayers.map(([layer, label]) => new Option(label, layer)));
  ui["layer-field"].hidden = activeLayers.length < 2;
  ui.layer.value = activeLayers.some(([layer]) => layer === previousLayer) && activeLayers.length > 1 ? previousLayer : "all";
  ui["bridge-legend"].hidden = lanesByLayer.get("bridge").length === 0;
  ui["tunnel-legend"].hidden = lanesByLayer.get("tunnel").length === 0;
  ui["box-legend"].hidden = !map.waiting_areas?.length;
  ui["waiting-count"].hidden = !map.waiting_areas?.length;

  signals = new Map();
  ui.signals.replaceChildren(...map.signal_groups.map(group => {
    const row = document.createElement("div");
    const name = document.createElement("dt");
    const indication = document.createElement("dd");
    text(name, capacitySignalNames.get(group.id) ?? group.id);
    signals.set(group.id, indication);
    row.append(name, indication);
    return row;
  }));
  ui.signals.hidden = signals.size === 0;
}

function draw() {
  const { width, height } = ui.map.getBoundingClientRect();
  if (!width || !height) return;
  const ratio = Math.min(window.devicePixelRatio, 2);
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (ui.map.width !== pixelWidth || ui.map.height !== pixelHeight) {
    ui.map.width = pixelWidth;
    ui.map.height = pixelHeight;
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  if (!scene || !state) return;
  const map = scene.map;
  const observation = state.frame.observation;
  const selectedLayer = ui.layer.value;
  const visible = layer => selectedLayer === "all" || layer === selectedLayer;
  const displayLanes = [...lanesByLayer].filter(([layer]) => visible(layer)).flatMap(([, lanes]) => lanes);
  const closed = new Set(observation.closed_lane_ids ?? []);
  const [left, bottom, right, top] = bounds;
  const scale = Math.min((width - 28) / (right - left + 8), (height - 28) / (top - bottom + 8));
  const project = ([x, y]) => [width / 2 + (x - (left + right) / 2) * scale, height / 2 - (y - (bottom + top) / 2) * scale];
  function path(points, close = false) {
    if (!points?.length) return false;
    context.beginPath();
    context.moveTo(...project(points[0]));
    for (const point of points.slice(1)) context.lineTo(...project(point));
    if (close) context.closePath();
    return true;
  }
  for (const lane of displayLanes) {
    if (lane.left_boundary_m && lane.right_boundary_m &&
        path([...lane.left_boundary_m, ...lane.right_boundary_m.slice().reverse()], true)) {
      context.fillStyle = "#2d3733";
      context.fill();
      context.strokeStyle = "#53615a";
      context.lineWidth = 1;
      context.stroke();
    }
  }
  const elevation = elevationByLayer.get(selectedLayer);
  context.fillStyle = "#94b8c830";
  for (const { min_m, max_m } of observation.weather?.volumes ?? []) {
    if (elevation && (max_m[2] <= elevation[0] || min_m[2] > elevation[1])) continue;
    const [x, y] = project([min_m[0], max_m[1]]);
    const [toX, toY] = project([max_m[0], min_m[1]]);
    context.fillRect(x, y, toX - x, toY - y);
  }
  for (const lane of displayLanes) {
    if (!path(lane.centerline_m)) continue;
    const layer = laneLayers.get(lane.id);
    context.strokeStyle = closed.has(lane.id) ? closureColor : roadColors.get(layer) ?? "#74827b";
    context.lineWidth = layer === "surface" ? 1 : 2;
    context.setLineDash(layer === "bridge" && !closed.has(lane.id) ? [] : [5, 5]);
    context.stroke();
  }
  context.strokeStyle = "#74827b";
  context.lineWidth = 1;
  context.setLineDash([5, 5]);
  for (const movement of map.movements) {
    if (movementLayers.get(movement.id).some(visible) && path(movement.path_m)) context.stroke();
  }
  context.setLineDash([]);
  if (visible("surface")) {
    context.fillStyle = "#66756a";
    context.strokeStyle = "#95a999";
    for (const crossing of map.crosswalks ?? []) {
      if (path(crossing.polygon_m, true)) context.fill();
      else if (path(crossing.path_m)) context.stroke();
    }
    context.fillStyle = "#664c30";
    context.strokeStyle = color("accent");
    for (const box of map.waiting_areas ?? []) {
      if (path(box.polygon_m, true)) {
        context.fill();
        context.stroke();
      }
    }
  }
  context.lineWidth = 2;
  context.strokeStyle = "#cbd8ce";
  for (const line of [...map.stop_lines, ...(map.exit_lines ?? [])]) {
    if (visible(laneLayers.get(line.lane_id) ?? "surface") && path(line.line_m)) context.stroke();
  }
  for (const agent of [...observation.agents, ...(observation.physics_objects ?? [])]) {
    if (!agent.valid) continue;
    const movement = movementLayers.get(agent.movement_id);
    if (!(movement ? movement.some(visible) : visible(laneLayers.get(agent.lane_id ?? agent.blocked_lane_ids?.[0]) ?? "surface"))) continue;
    const [x, y] = project(agent.position_m);
    context.save();
    context.translate(x, y);
    context.rotate(-agent.yaw_rad);
    context.fillStyle = agent.type === "object" ? "#985729" : agentColors.get(agent.type) ?? "#e7d7b8";
    const length = Math.max(2, agent.length_m * scale);
    const width = Math.max(2, agent.width_m * scale);
    context.fillRect(-length / 2, -width / 2, length, width);
    context.restore();
  }
  context.fillStyle = "#d5ddd4";
  context.font = "12px system-ui";
  const local = scene.manifest.coordinate_frame?.registration === "unregistered_local";
  context.fillText(local ? "Y ↑" : "北 ↑", 16, 24);
  context.fillText("10 m", 16, height - 22);
  context.fillRect(16, height - 16, 10 * scale, 2);
}

function showEnvironment({ weather, range_measurements: measurements }) {
  ui.environment.hidden = weather === undefined && measurements === undefined;
  ui["weather-row"].hidden = weather === undefined;
  ui["measurements-row"].hidden = measurements === undefined;
  if (weather !== undefined) {
    const { ambient, volumes } = weather;
    const labels = [ambient?.condition, Number.isFinite(ambient?.visibility_m) ? `能見度 ${ambient.visibility_m} m` : "",
      volumes.length ? `${volumes.length} 個作用區` : ""].filter(Boolean);
    text(ui.weather, labels.join(" · ") || "無作用區");
  }
  if (measurements !== undefined) {
    const available = measurements.filter(item => item.status !== "mount_unavailable" && item.status !== "mount_damaged");
    const lidar = available.filter(item => item.type === "lidar");
    const radar = available.filter(item => item.type === "radar");
    const unavailable = measurements.filter(item => item.status === "mount_unavailable").length;
    const damaged = measurements.filter(item => item.status === "mount_damaged").length;
    const readings = [];
    if (lidar.length) readings.push(`光達 ${lidar.reduce((sum, item) => sum + item.points.length, 0)} 點`);
    if (radar.length) readings.push(`雷達 ${radar.reduce((sum, item) => sum + item.detections.length, 0)} 筆`);
    if (unavailable) readings.push(`${unavailable} 組感測器的掛載對象未出現`);
    if (damaged) readings.push(`${damaged} 組車載感測器損壞`);
    text(ui.measurements, readings.join(" · ") || "本步無取樣");
  }
}

function present(next, sceneChanged = false) {
  if (next.protocol_version !== 1) throw new Error("無法辨識模擬服務協定。");
  const observation = next.frame.observation;
  const scenarioChanged = !state || next.session_id !== state.session_id || next.generation !== state.generation;
  const changed = sceneChanged || observation.tick !== state.frame.observation.tick;
  state = next;
  const exploration = state.settings.mode === "exploration";
  if (scenarioChanged) {
    const corridor = usesFixedScenario();
    ui["window-panel"].hidden = !exploration;
    ui["capacity-field"].hidden = corridor;
    ui["seed-field"].hidden = corridor;
    ui.capacity.disabled = corridor;
    ui.seed.disabled = corridor;
    if (!corridor) {
      ui.capacity.value = String(state.settings.capacity);
      ui.seed.value = String(state.settings.seed);
    }
    text(ui.title, corridor ? "走廊觀測台" : "路口觀測台");
    text(ui.scenario, corridor ? scene.manifest.scenario_id : "待轉區容量實驗");
    text(ui.reset, corridor ? "重設" : "套用並重設");
    ui.scenario.hidden = false;
  }
  text(ui.connection, statusNames[state.status] ?? "已連線");
  if (state.fault) feedback(state.fault);
  updateControls();
  if (!changed) return;
  const seconds = observation.time_ns / 1e9;
  const mins = String(Math.floor(seconds / 60)).padStart(2, "0");
  text(ui.clock, mins + ":" + (seconds % 60).toFixed(1).padStart(4, "0"));
  for (const [id, element] of signals) {
    const signal = observation.signals[id]?.state ?? "unknown";
    element.dataset.state = signal;
    text(element, signalNames[signal] ?? signalNames.unknown);
  }
  const pedestrians = observation.agents.filter(agent => agent.valid && agent.type === "pedestrian").length;
  const pedestrianVisible = pedestrians > 0 || Boolean(scene.map.crosswalks?.length);
  ui["pedestrian-count"].hidden = !pedestrianVisible;
  ui["pedestrian-legend"].hidden = !pedestrianVisible;
  ui["heavy-legend"].hidden = !Object.hasOwn(observation.pending, "heavy_vehicle") &&
    !observation.agents.some(agent => agent.valid && agent.type === "heavy_vehicle");
  ui["articulated-legend"].hidden = !Object.hasOwn(observation.pending, "articulated_vehicle") &&
    !observation.agents.some(agent => agent.valid && agent.type === "articulated_vehicle");
  ui["closure-legend"].hidden = !observation.closed_lane_ids?.length;
  text(ui.agents, observation.agents.filter(agent => agent.valid && agent.type !== "pedestrian").length);
  text(ui.pedestrians, pedestrians);
  text(ui.waiting, observation.agents.filter(agent => agent.behavior === "box_waiting").length);
  text(ui.pending, Object.values(observation.pending).reduce((sum, count) => sum + count, 0));
  text(ui.tick, observation.tick);
  if (exploration) {
    const { window_indexes: indexes = [], requested_window_index: pending } = observation.exploration ?? {};
    text(ui["window-range"], indexes.length > 1 ? `${indexes[0]}–${indexes.at(-1)}` : indexes[0] ?? "—");
    text(ui["window-pending"], pending ?? "—");
  }
  showEnvironment(observation);
  draw();
}

function isOlder(next) {
  return next.session_id === state?.session_id && (next.revision < state.revision ||
    (next.revision === state.revision && next.frame.observation.tick < state.frame.observation.tick));
}

function hasSceneFor(next) {
  return next.session_id === state?.session_id && next.generation === state.generation &&
    next.scene_revision === state.scene_revision;
}

async function synchronize(next) {
  if (next && isOlder(next)) return;
  if (next && hasSceneFor(next)) {
    present(next);
    return;
  }
  const sessionAtStart = state?.session_id;
  const snapshot = await request("/api/session");
  if (isOlder(snapshot.state) || (state?.session_id !== sessionAtStart && snapshot.state.session_id !== state?.session_id)) return;
  if (snapshot.scene.protocol_version !== 1) throw new Error("無法辨識場景協定。");
  const sceneChanged = !hasSceneFor(snapshot.state);
  if (sceneChanged) setScene(snapshot.scene);
  online = true;
  feedback("");
  present(snapshot.state, sceneChanged);
}

async function refresh() {
  if (busy) {
    setTimeout(refresh, 150);
    return;
  }
  try {
    await synchronize(online ? await request("/api/state") : null);
  } catch {
    online = false;
    text(ui.connection, "等待服務連線");
    feedback("請確認 Junction 本機服務正在執行。");
    updateControls();
  } finally {
    setTimeout(refresh, state?.status === "running" && online ? 100 : 450);
  }
}

async function command(action, options = {}) {
  if (!online || busy || !state) return;
  const { session_id, revision } = state;
  busy = true;
  feedback("");
  updateControls();
  try {
    await synchronize(await request("/api/command", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, session_id, revision, ...options }),
    }));
  } catch (error) {
    if (state?.session_id !== session_id) return;
    if (error.status === 409 && error.state) {
      if (error.state.session_id === session_id) {
        try {
          await synchronize(error.state);
          feedback("其他介面已變更控制。畫面已同步，請再試一次。");
        } catch {
          online = false;
          feedback("正在重新連線。");
        }
      } else {
        online = false;
        feedback("模擬服務已重啟，正在重新連線。");
      }
    } else {
      feedback(error.message);
    }
  } finally {
    busy = false;
    updateControls();
  }
}

ui.play.addEventListener("click", () => command(state.status === "running" ? "pause" : "play"));
ui.step.addEventListener("click", () => command("step"));
ui["window-west"].addEventListener("click", () => command("step", { window_index: windowAnchor() - 1 }));
ui["window-east"].addEventListener("click", () => command("step", { window_index: windowAnchor() + 1 }));
ui["extend-east"].addEventListener("click", () => command("step", { extend_chunks: 1 }));
ui.settings.addEventListener("submit", event => {
  event.preventDefault();
  if (usesFixedScenario()) command("reset");
  else if (ui.settings.reportValidity()) command("reset", { capacity: Number(ui.capacity.value), seed: Number(ui.seed.value) });
});
ui.layer.addEventListener("change", draw);
new ResizeObserver(draw).observe(ui.map);
refresh();
