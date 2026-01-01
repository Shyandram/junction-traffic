"use strict";

const ui = Object.fromEntries(Array.from(document.querySelectorAll("[id]"), element => [element.id, element]));
const world = new TrafficWorld({
  density: Number(ui.density.value),
  green: Number(ui.green.value),
  seed: Number(ui.seed.value),
});
const renderer = new StreetRenderer(ui.street);
const viewButtons = Array.from(document.querySelectorAll("[data-view]"));
const driveButtons = Array.from(document.querySelectorAll("[data-drive]"));
const driveKeys = {
  KeyW: "forward", ArrowUp: "forward",
  KeyS: "reverse", ArrowDown: "reverse",
  KeyA: "left", ArrowLeft: "left",
  KeyD: "right", ArrowRight: "right",
  Space: "brake",
};
const keys = new Set();
const pointers = new Map();
let playing = !matchMedia("(prefers-reduced-motion: reduce)").matches;
let mode = "iso";
let zoom = 1;
let orbit = 0;
let accumulator = 0;
let previousFrame = 0;
let lastMetrics = -Infinity;
let dirty = true;
let sceneWidth = 0;
let sceneHeight = 0;

function setText(element, value) {
  const text = String(value);
  if (element.textContent !== text) element.textContent = text;
}

function setPlaying(value) {
  playing = value;
  accumulator = 0;
  setText(ui["toggle-play"], playing ? "暫停" : "繼續");
  setText(ui["run-state"], playing ? "模擬中" : "已暫停");
  ui["run-state"].parentElement.dataset.paused = String(!playing);
}

function updateView() {
  viewButtons.forEach(button => {
    button.setAttribute("aria-pressed", String(button.dataset.view === mode));
    if (button.dataset.view === "chase") button.disabled = !world.player;
  });
  ui["zoom-in"].disabled = zoom >= 1.7;
  ui["zoom-out"].disabled = zoom <= 0.65;
  dirty = true;
}

function setView(next) {
  mode = next;
  orbit = 0;
  zoom = 1;
  updateView();
}

function clearInput() {
  keys.clear();
  pointers.clear();
}

function updateDriver() {
  const driving = Boolean(world.player);
  ui.drive.setAttribute("aria-pressed", String(driving));
  setText(ui.drive, driving ? "離開駕駛" : "進入駕駛");
  ui["driver-hud"].hidden = !driving;
  ui["driver-controls"].hidden = !driving;
  setText(ui["drive-help"], driving ? "方向鍵或畫面按鈕也能控制車輛。" : "駕駛自車穿越路口，其他車輛會跟車和停等。");
  updateView();
}

function reset() {
  const driving = Boolean(world.player);
  world.reset();
  if (driving && !world.setDriving(true)) setView("iso");
  clearInput();
  accumulator = 0;
  ui["drive-message"].hidden = true;
  updateDriver();
  updatePanel();
}

function inputState() {
  const input = {};
  for (const key of keys) input[driveKeys[key]] = true;
  for (const command of pointers.values()) input[command] = true;
  return input;
}

function drawHistory() {
  const canvas = ui.history;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.strokeStyle = "#354138";
  for (const y of [height / 3, height * 2 / 3]) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  const values = world.speedHistory;
  if (!values.length) return;
  const points = values.map((speed, index) => [
    2 + (44 - values.length + 1 + index) * (width - 4) / 44,
    2 + (1 - clamp(speed / 50, 0, 1)) * (height - 4),
  ]);
  ctx.beginPath();
  ctx.moveTo(...points[0]);
  for (const point of points.slice(1)) ctx.lineTo(...point);
  if (points.length > 1) {
    ctx.lineTo(points.at(-1)[0], height);
    ctx.lineTo(points[0][0], height);
    ctx.fillStyle = "#adce9d25";
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points.slice(1)) ctx.lineTo(...point);
    ctx.strokeStyle = "#adce9d";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  ctx.fillStyle = "#adce9d";
  ctx.beginPath();
  ctx.arc(...points.at(-1), 2, 0, Math.PI * 2);
  ctx.fill();
}

function updatePanel() {
  const stats = world.stats();
  for (const id of ["count", "queued", "completed", "average"]) setText(ui[id], Math.round(stats[id]));
  const labels = { green: "綠燈", yellow: "黃燈", red: "紅燈" };
  for (const axis of ["ew", "ns"]) {
    const signal = ui["signal-" + axis];
    const state = world.signal(axis);
    signal.dataset.state = state;
    setText(signal, labels[state]);
  }
  const duration = { green: world.settings.green, yellow: 2.5, clear: 1.5 }[world.stage];
  setText(ui["phase-time"], world.stage === "clear" && world.remaining === 0 ? "等待路口淨空" : world.remaining.toFixed(1) + " s");
  ui["phase-progress"].style.transform = "scaleX(" + world.remaining / duration + ")";
  const hundredths = Math.floor(world.tick * 100 / 60);
  const pad = value => String(value).padStart(2, "0");
  setText(ui.clock, pad(Math.floor(hundredths / 6000)) + ":" + pad(Math.floor(hundredths / 100) % 60) + "." + pad(hundredths % 100));
  ui.clock.dateTime = "PT" + world.time.toFixed(3) + "S";
  if (world.player) {
    setText(ui["player-speed"], Math.round(Math.abs(world.player.speed) * 3.6));
    setText(ui["collision-count"], "碰撞 " + world.collisions);
  }
  const sample = Math.floor(world.time);
  if (sample !== updatePanel.sample || world.tick === 0) {
    updatePanel.sample = sample;
    drawHistory();
  }
}

viewButtons.forEach(button => button.addEventListener("click", () => setView(button.dataset.view)));
ui.rotate.addEventListener("click", () => {
  const turns = mode === "chase" ? 4 : 8;
  const step = Math.PI * 2 / turns;
  orbit = ((Math.round(orbit / step) + 1) % turns) * step;
  updateView();
});
for (const [id, amount] of [["zoom-in", 0.2], ["zoom-out", -0.2]]) {
  ui[id].addEventListener("click", () => {
    zoom = clamp(Math.round((zoom + amount) * 100) / 100, 0.65, 1.7);
    updateView();
  });
}
ui["toggle-play"].addEventListener("click", () => setPlaying(!playing));
ui.step.addEventListener("click", () => {
  setPlaying(false);
  world.step(inputState());
  updatePanel();
  dirty = true;
});
ui.reset.addEventListener("click", reset);
for (const [id, unit] of [["density", " 輛"], ["green", " 秒"]]) {
  ui[id].addEventListener("input", () => {
    world.settings[id] = Number(ui[id].value);
    setText(ui[id + "-value"], ui[id].value + unit);
    updatePanel();
  });
}
ui["seed-form"].addEventListener("submit", event => {
  event.preventDefault();
  world.settings.seed = Number(ui.seed.value);
  reset();
});
ui.drive.addEventListener("click", () => {
  const wantsDriving = !world.player;
  const driving = world.setDriving(wantsDriving);
  clearInput();
  ui["drive-message"].hidden = !wantsDriving || driving;
  if (wantsDriving && !driving) setText(ui["drive-message"], "自車附近沒有空位。請等車流移動後再試。");
  if (driving) {
    setView("chase");
    ui.street.focus({ preventScroll: true });
    if (ui.viewport.getBoundingClientRect().top < 0) ui.viewport.scrollIntoView({ block: "nearest" });
  } else {
    setView("iso");
  }
  updateDriver();
  updatePanel();
});

window.addEventListener("keydown", event => {
  const isControl = event.target.closest?.("input, select, textarea, button, [contenteditable]");
  if (!world.player || !driveKeys[event.code] || event.ctrlKey || event.altKey || event.metaKey) return;
  if (isControl && (event.target.tagName !== "BUTTON" || event.code === "Space")) return;
  event.preventDefault();
  keys.add(event.code);
});
window.addEventListener("keyup", event => keys.delete(event.code));
window.addEventListener("blur", clearInput);
document.addEventListener("visibilitychange", clearInput);
driveButtons.forEach(button => {
  button.addEventListener("pointerdown", event => {
    button.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, button.dataset.drive);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    button.addEventListener(type, event => pointers.delete(event.pointerId));
  }
});

new ResizeObserver(([entry]) => {
  sceneWidth = entry.contentRect.width;
  sceneHeight = entry.contentRect.height;
  dirty = true;
  drawHistory();
}).observe(ui.viewport);

function frame(now) {
  const realSeconds = previousFrame ? Math.min((now - previousFrame) / 1000, 0.1) : 0;
  previousFrame = now;
  if (playing) {
    accumulator += realSeconds * Number(ui.rate.value);
    const input = inputState();
    while (accumulator >= STEP) {
      world.step(input);
      accumulator -= STEP;
      dirty = true;
    }
  }
  if (dirty && sceneWidth > 0 && sceneHeight > 0) {
    renderer.draw(world, mode, orbit, zoom, sceneWidth, sceneHeight);
    dirty = false;
  }
  if (playing && now - lastMetrics > 100) {
    updatePanel();
    lastMetrics = now;
  }
  requestAnimationFrame(frame);
}

setPlaying(playing);
updatePanel();
requestAnimationFrame(frame);
