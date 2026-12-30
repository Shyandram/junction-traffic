// Standalone test bench for the renderer's realism, weather, damage, skid and scenery features.
// Served at /js/render/realism-test.html. Sandbox scenes come from studio/sandbox (loaded defensively so
// engine changes do not break this page); "grid city" is a synthetic large map with free-running agents.
import { Renderer } from "./renderer.js";
import { bindCameraControls } from "./camera.js";
import { mulberry32 } from "./math.js";

const $ = id => document.getElementById(id);
const canvas = $("view");
const errorBox = $("error");
const showError = error => { errorBox.textContent = String(error?.stack ?? error); console.error(error); };

let renderer;
try {
  renderer = new Renderer(canvas);
} catch (error) {
  showError(error);
  throw error;
}
window.__test = { renderer };

let sandbox = null;
try {
  const [engine, scenarios] = await Promise.all([import("../../sandbox/engine.js"), import("../../sandbox/scenarios.js")]);
  sandbox = { engine, scenarios };
} catch (error) {
  console.warn("Sandbox engine unavailable; only the synthetic city is offered.", error);
}

const sceneSelect = $("scene");
const options = [["city", "Grid city (synthetic)"]];
for (const scenario of sandbox?.scenarios.SCENARIOS ?? []) options.push([`sandbox:${scenario.id}`, `Sandbox: ${scenario.label ?? scenario.id}`]);
for (const [value, label] of options) sceneSelect.add(new Option(label, value));

// --- synthetic grid city -----------------------------------------------------------------------------

const BLOCK = 110;
const JUNCTION = 9;
const HALF_LANE = 1.75;

function makeCity(n) {
  const map = { lanes: [], movements: [], stop_lines: [], crosswalks: [] };
  const corridors = [];
  const extent = n * BLOCK;
  const roadClass = (k, axis) => (k === 0 || k === n ? "rural" : (k + axis) % 4 === 0 ? "urban" : "town");
  for (let axis = 0; axis < 2; axis++) {
    for (let k = 0; k <= n; k++) {
      const c = k * BLOCK;
      for (const dir of [1, -1]) {
        const offset = -dir * HALF_LANE; // right-hand traffic
        const point = s => (axis === 0 ? [s, c + offset, 0] : [c - offset, s, 0]);
        const lanes = [];
        for (let i = 0; i < n; i++) {
          let a = i * BLOCK + JUNCTION, b = (i + 1) * BLOCK - JUNCTION;
          if (dir < 0) [a, b] = [b, a];
          const id = `${axis ? "v" : "h"}${k}-${i}-${dir > 0 ? "p" : "n"}`;
          map.lanes.push({ id, centerline_m: [point(a), point((a + b) / 2), point(b)], width_m: 3.5, road_class: roadClass(k, axis), successors: [] });
          lanes.push(id);
          if (i > 0 || dir < 0) {
            const stopAt = b;
            const across = axis === 0 ? [[stopAt, c + offset - 1.7, 0], [stopAt, c + offset + 1.7, 0]] : [[c - offset - 1.7, stopAt, 0], [c - offset + 1.7, stopAt, 0]];
            if ((dir > 0 && i < n - 1) || (dir < 0 && i > 0)) map.stop_lines.push({ id: `stop-${id}`, lane_id: id, line_m: across });
          }
        }
        // Straight movements through internal junctions.
        for (let i = 1; i < n; i++) {
          const x = i * BLOCK;
          const from = dir > 0 ? x - JUNCTION : x + JUNCTION;
          const to = dir > 0 ? x + JUNCTION : x - JUNCTION;
          const inLane = lanes[dir > 0 ? i - 1 : i];
          const outLane = lanes[dir > 0 ? i : i - 1];
          map.movements.push({ id: `${inLane}>${outLane}`, incoming_lane_id: inLane, outgoing_lane_id: outLane, path_m: [point(from), point(to)] });
        }
        const start = dir > 0 ? 0 : extent;
        corridors.push({ start: point(start), dir: axis === 0 ? [dir, 0] : [0, dir], length: extent });
      }
    }
  }
  // Crosswalks on the four approaches of some internal junctions.
  for (let i = 1; i < n; i++) {
    for (let j = 1; j < n; j++) {
      if ((i + j) % 3) continue;
      const x = i * BLOCK, y = j * BLOCK;
      const d = JUNCTION - 1.5, w = 3;
      map.crosswalks.push({ id: `cw-${i}-${j}-e`, polygon_m: [[x + d, y - 4, 0], [x + d + w, y - 4, 0], [x + d + w, y + 4, 0], [x + d, y + 4, 0]] });
      map.crosswalks.push({ id: `cw-${i}-${j}-w`, polygon_m: [[x - d - w, y - 4, 0], [x - d, y - 4, 0], [x - d, y + 4, 0], [x - d - w, y + 4, 0]] });
    }
  }
  return { scene: { type: "scene", protocol_version: 1, manifest: { scenario_id: `grid-city-${n}` }, map }, corridors };
}

const TYPES = [["car", 4.5, 1.8, 0.72], ["motorcycle", 2.0, 0.8, 0.14], ["bus", 11.5, 2.5, 0.07], ["heavy_vehicle", 8.5, 2.4, 0.07]];

function makeAgents(corridors, count, seed = 3) {
  const rng = mulberry32(seed);
  const agents = [];
  for (let i = 0; i < count; i++) {
    const corridor = corridors[Math.floor(rng() * corridors.length)];
    let pick = rng(), spec = TYPES[0];
    for (const type of TYPES) { if (pick < type[3]) { spec = type; break; } pick -= type[3]; }
    agents.push({
      id: `a${i}`, type: spec[0], length_m: spec[1], width_m: spec[2], position_m: [0, 0, 0], yaw_rad: 0,
      corridor, s: rng() * corridor.length, cruise: 7 + rng() * 7, speed: 0, phase: rng() * 100, brake: false,
    });
  }
  return agents;
}

function moveAgents(agents, t, dt) {
  for (const agent of agents) {
    const c = agent.corridor;
    // Stop-and-go waves so brake lamps and stopped vehicles appear.
    const wave = Math.sin(t * 0.25 + agent.phase);
    const target = wave > 0.75 ? 0 : agent.cruise;
    agent.brake = target < agent.speed - 0.5;
    agent.speed += Math.max(-4 * dt, Math.min(2 * dt, target - agent.speed));
    agent.s = (agent.s + agent.speed * dt) % c.length;
    agent.position_m[0] = c.start[0] + c.dir[0] * agent.s;
    agent.position_m[1] = c.start[1] + c.dir[1] * agent.s;
    agent.yaw_rad = Math.atan2(c.dir[1], c.dir[0]);
  }
}

// --- synthetic OSM-like scenery ---------------------------------------------------------------------

function cityScenery(n, density, seed = 11) {
  const rng = mulberry32(seed);
  const scenery = { origin: null, attribution: "synthetic", buildings: [], areas: [], water: [], railways: [], barriers: [], trees: [], lamps: [] };
  const margin = 9.5;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x0 = i * BLOCK + margin, y0 = j * BLOCK + margin, x1 = (i + 1) * BLOCK - margin, y1 = (j + 1) * BLOCK - margin;
      if ((i * 7 + j * 3) % 9 === 0) {
        scenery.areas.push({ id: `park-${i}-${j}`, kind: "grass", polygon: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] });
        for (let k = 0; k < 40; k++) scenery.trees.push({ position: [x0 + 4 + rng() * (x1 - x0 - 8), y0 + 4 + rng() * (y1 - y0 - 8)], height: 6 + rng() * 10 });
        scenery.barriers.push({ id: `hedge-${i}-${j}`, kind: "hedge", line: [[x0 + 1, y0 + 1], [x1 - 1, y0 + 1], [x1 - 1, y1 - 1]] });
        continue;
      }
      scenery.areas.push({ id: `land-${i}-${j}`, kind: (i + j) % 2 ? "residential" : "commercial", polygon: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] });
      const cells = Math.max(1, Math.round(Math.sqrt(density)));
      const cw = (x1 - x0) / cells, ch = (y1 - y0) / cells;
      for (let a = 0; a < cells; a++) {
        for (let b = 0; b < cells; b++) {
          const bx = x0 + a * cw + 1.5, by = y0 + b * ch + 1.5, bw = cw - 3 - rng() * cw * 0.3, bh = ch - 3 - rng() * ch * 0.3;
          if (bw < 4 || bh < 4) continue;
          const tall = (i + j) % 4 === 1;
          const levels = tall ? 6 + Math.floor(rng() * 18) : 2 + Math.floor(rng() * 4);
          let footprint = [[bx, by], [bx + bw, by], [bx + bw, by + bh], [bx, by + bh]];
          if (rng() < 0.3 && bw > 8 && bh > 8) {
            // Concave L shape.
            footprint = [[bx, by], [bx + bw, by], [bx + bw, by + bh * 0.45], [bx + bw * 0.5, by + bh * 0.45], [bx + bw * 0.5, by + bh], [bx, by + bh]];
          }
          scenery.buildings.push({
            id: `b-${i}-${j}-${a}-${b}`, footprint, height: levels * 3.1 + 1, min_height: 0, kind: tall ? "commercial" : "residential",
            levels, roof: !tall && footprint.length === 4 && rng() < 0.5 ? "gabled" : "flat", colour: rng() < 0.1 ? "brick" : null, variation: rng(),
          });
        }
      }
    }
  }
  const extent = n * BLOCK;
  scenery.water.push({ id: "river", line: [[-60, -40], [extent * 0.3, -70], [extent * 0.7, -50], [extent + 60, -80]], width: 24 });
  scenery.water.push({ id: "pond", polygon: [[-90, extent * 0.4], [-50, extent * 0.38], [-40, extent * 0.5], [-70, extent * 0.58], [-95, extent * 0.5]] });
  scenery.areas.push({ id: "farm", kind: "farmland", polygon: [[extent + 20, 0], [extent + 220, 0], [extent + 220, extent], [extent + 20, extent]] });
  scenery.areas.push({ id: "forest", kind: "forest", polygon: [[-260, 0], [-120, 0], [-120, extent], [-260, extent]] });
  for (let k = 0; k < 400; k++) scenery.trees.push({ position: [-255 + rng() * 130, rng() * extent], height: 10 + rng() * 12 });
  scenery.railways.push({ id: "rail", kind: "rail", line: [[-200, extent + 30], [extent * 0.5, extent + 40], [extent + 200, extent + 30]] });
  scenery.barriers.push({ id: "wall", kind: "wall", line: [[-100, extent + 22], [extent + 100, extent + 22]] });
  for (let k = 0; k <= n; k++) {
    for (let s = 20; s < extent; s += 32) {
      scenery.lamps.push({ position: [s, k * BLOCK + 6.8] });
      scenery.lamps.push({ position: [k * BLOCK - 6.8, s + 16] });
    }
  }
  return scenery;
}

function quadrantScenery(bounds, density, seed = 5) {
  const rng = mulberry32(seed);
  const scenery = { buildings: [], areas: [], water: [], railways: [], barriers: [], trees: [], lamps: [] };
  const [cx, cy] = bounds.center;
  const r = Math.min(260, bounds.size * 0.7);
  for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    for (let k = 0; k < density * 2; k++) {
      const x = cx + sx * (18 + rng() * r), y = cy + sy * (18 + rng() * r);
      const w = 8 + rng() * 14, d = 8 + rng() * 12;
      scenery.buildings.push({ id: `q${k}${sx}${sy}`, footprint: [[x, y], [x + w, y], [x + w, y + d], [x, y + d]], height: 6 + rng() * 25, kind: "residential", variation: rng() });
    }
  }
  return scenery;
}

// --- state ------------------------------------------------------------------------------------------

const state = { kind: null, world: null, city: null, agents: [], time: 0, crash: [], skids: [] };

function normalize(agent) {
  const velocity = agent.velocity_mps ?? [0, 0, 0];
  agent.speed = Number.isFinite(agent.speed_mps) ? agent.speed_mps : Math.hypot(velocity[0] ?? 0, velocity[1] ?? 0);
  agent.length_m ??= 4.5;
  agent.width_m ??= 1.8;
  return agent;
}

function sandboxObservation() {
  const world = state.world;
  if (!world) return null;
  try {
    if (typeof world.currentObservation === "function") return world.currentObservation();
    return world.frames?.at(-1)?.observation ?? null;
  } catch (error) {
    console.warn(error);
    return null;
  }
}

function stepSandbox(count) {
  const world = state.world;
  for (let i = 0; i < count; i++) {
    if (typeof world.currentObservation === "function") world.step({ observe: false });
    else world.step();
  }
}

function makeCrash(center) {
  const [x, y] = center;
  state.crash = [
    { id: "crash-a", type: "car", length_m: 4.6, width_m: 1.85, position_m: [x + 2.4, y - HALF_LANE, 0], yaw_rad: 0.35, speed: 0,
      damage: { front: 0.62, rear: 0, left: 0.1, right: 0.45, disabled: true }, behavior: "collided" },
    { id: "crash-b", type: "car", length_m: 4.4, width_m: 1.8, position_m: [x + 6.2, y - HALF_LANE - 1.6, 0], yaw_rad: -0.9, speed: 0,
      damage: { front: 0.15, rear: 0.05, left: 0.55, right: 0, disabled: true }, behavior: "collided" },
  ];
  const skids = [];
  for (let k = 0; k < 2; k++) {
    const points = [];
    for (let s = 0; s <= 24; s++) points.push([x - 22 + s, y - HALF_LANE + (k ? 0.75 : -0.75) + Math.pow(s / 24, 2) * 0.9, 0]);
    skids.push({ points, width: 0.22, age: 4 });
  }
  const swerve = [];
  for (let s = 0; s <= 30; s++) swerve.push([x - 40 + s, y + HALF_LANE + Math.sin(s / 30 * Math.PI) * 1.4, 0]);
  skids.push({ points: swerve, width: 0.2, age: 600 });
  state.skids = skids;
}

function load() {
  const value = sceneSelect.value;
  errorBox.textContent = "";
  try {
    let scene;
    if (value === "city") {
      const n = Math.max(2, Math.min(24, Number($("gridSize").value) || 10));
      const city = makeCity(n);
      state.kind = "city";
      state.city = city;
      state.n = n;
      state.world = null;
      state.agents = makeAgents(city.corridors, Math.max(0, Number($("agentCount").value) || 0));
      scene = city.scene;
      makeCrash([BLOCK * Math.floor(n / 2) + 40, BLOCK * Math.floor(n / 2)]);
    } else {
      const id = value.slice("sandbox:".length);
      const definition = sandbox.scenarios.SCENARIOS.find(item => item.id === id);
      const settings = { ...sandbox.scenarios.settingsFor(definition, {}), maxFrames: 0 };
      state.world = new sandbox.engine.SandboxWorld(definition, settings);
      stepSandbox(400);
      state.kind = "sandbox";
      scene = state.world.scene;
      makeCrash([30, 0]);
    }
    const bounds = renderer.setScene(scene, { showGuides: false, tunnelCutaway: true });
    renderer.camera.frame(bounds);
    renderer.camera.setMode($("camera").value === "top" ? "top" : "orbit");
    state.bounds = bounds;
    applyScenery();
  } catch (error) {
    showError(error);
  }
}

function applyScenery() {
  if (!$("scenery").checked) {
    renderer.setScenery(null);
    return;
  }
  const density = Number($("sceneryDensity").value) || 12;
  const started = performance.now();
  const scenery = state.kind === "city" ? cityScenery(state.n, density) : quadrantScenery(state.bounds, density);
  const counts = renderer.setScenery(scenery);
  renderer.finishScenery();
  console.log("scenery", counts, `${Math.round(performance.now() - started)} ms total`);
}

function weather() {
  const condition = $("condition").value;
  const volumes = [];
  if ($("volume").checked && state.bounds) {
    const [cx, cy] = state.bounds.center;
    volumes.push({ id: "fog-bank", min_m: [cx - 80, cy - 80, -2], max_m: [cx + 80, cy + 80, 6], optical_extinction_per_m: 0.03, grip_scale: 0.7, rain_mm_h: 8 });
  }
  if (condition === "none") return { volumes };
  const ambient = { condition, cloud_cover: Number($("cloud").value), wind_mps: Number($("wind").value), wind_from_rad: 2.4, temperature_c: condition === "snow" || condition === "ice" ? -3 : 14 };
  const rain = Number($("rain").value);
  const snow = Number($("snow").value);
  const visibility = Number($("visibility").value);
  if (rain > 0) ambient.rain_mm_h = rain;
  if (snow > 0) ambient.snow_mm_h = snow;
  if (visibility < 20000) ambient.visibility_m = visibility;
  if ($("surface").value) ambient.surface = $("surface").value;
  return { volumes, ambient };
}

// --- UI -------------------------------------------------------------------------------------------

sceneSelect.addEventListener("change", load);
$("gridSize").addEventListener("change", () => sceneSelect.value === "city" && load());
$("agentCount").addEventListener("change", () => { if (state.kind === "city") state.agents = makeAgents(state.city.corridors, Number($("agentCount").value) || 0); });
$("realism").addEventListener("change", () => {
  const ok = renderer.setRealism($("realism").checked);
  if ($("realism").checked && !ok) showError(renderer.realismError ?? "realism unavailable");
});
$("quality").addEventListener("change", () => renderer.setQuality($("quality").value));
$("tier").addEventListener("change", () => renderer.setTier($("tier").value));
$("scenery").addEventListener("change", applyScenery);
$("sceneryDensity").addEventListener("change", applyScenery);
$("camera").addEventListener("change", () => {
  const mode = $("camera").value;
  if ((mode === "follow" || mode === "ego") && !state.selectedId) state.selectedId = currentAgents()[0]?.id ?? null;
  renderer.camera.setMode(mode);
});
bindCameraControls(canvas, renderer.camera, { onPick: (x, y) => { state.selectedId = renderer.pick(x, y, currentAgents()); } });

renderer.setTier($("tier").value);
renderer.setQuality($("quality").value);
if (!renderer.setRealism($("realism").checked)) showError(renderer.realismError ?? "realism unavailable");

function currentAgents() {
  let agents;
  if (state.kind === "city") agents = state.agents;
  else agents = (sandboxObservation()?.agents ?? []).map(normalize);
  return [...agents, ...state.crash];
}

function applyDamage(agents) {
  if (!$("damage").checked) {
    for (const agent of agents) if (!agent.id.startsWith("crash")) delete agent.damage;
    return;
  }
  for (let i = 0; i < agents.length; i++) {
    const agent = agents[i];
    if (agent.id.startsWith("crash") || agent.type !== "car") continue;
    const h = (i * 2654435761) >>> 0;
    if (h % 9 === 0) agent.damage = { front: (h >>> 8) % 10 * 0.05, rear: (h >>> 12) % 4 * 0.05, left: (h >>> 16) % 6 * 0.05, right: 0 };
  }
}

let last = performance.now();
const frameTimes = [];
let bench = null;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  renderer.adapt(now - last);
  last = now;
  frameTimes.push(now);
  while (frameTimes.length && now - frameTimes[0] > 1000) frameTimes.shift();
  try {
    if ($("play").checked) {
      state.time += dt;
      if (state.kind === "city") moveAgents(state.agents, state.time, dt);
      else if (state.world) stepSandbox(Math.max(1, Math.round(dt / (sandbox.engine.DT ?? 0.05))));
    }
    const agents = currentAgents();
    applyDamage(agents);
    const hours = Number($("time").value);
    $("timeLabel").textContent = `${String(Math.floor(hours)).padStart(2, "0")}:${String(Math.round((hours % 1) * 60)).padStart(2, "0")}`;
    for (const [id, label] of [["rain", "rainLabel"], ["snow", "snowLabel"], ["visibility", "visLabel"], ["cloud", "cloudLabel"], ["wind", "windLabel"]]) $(label).textContent = $(id).value;
    const observation = state.kind === "sandbox" ? sandboxObservation() : null;
    renderer.render({
      agents, signals: observation?.signals ?? {}, timeNs: observation?.time_ns ?? state.time * 1e9, closedLaneIds: observation?.closed_lane_ids ?? [],
      weather: weather(), timeOfDay: hours, skids: $("skids").checked ? state.skids : null, layers: { scenery: true },
      selectedId: state.selectedId, markers: [], trails: null, colorMode: $("colorMode").value, showShadows: $("shadows").checked,
      showGuides: false, showGrid: false,
    }, dt);
    if (bench) bench.samples.push(now);
  } catch (error) {
    showError(error);
    return;
  }
  const stats = renderer.stats;
  $("hud").textContent = `${frameTimes.length} fps  ${renderer.frameMs.toFixed(1)} ms\n` + Object.entries(stats)
    .map(([key, value]) => `${key}: ${typeof value === "number" ? Math.round(value * 100) / 100 : value}`).join("\n") + (bench?.report ? `\n${bench.report}` : "");
  requestAnimationFrame(frame);
}

// Measures frames per second for 3 s with realism off, then on.
$("bench").addEventListener("click", async () => {
  const measure = async enabled => {
    renderer.setRealism(enabled);
    await new Promise(resolve => setTimeout(resolve, 600));
    bench = { samples: [] };
    await new Promise(resolve => setTimeout(resolve, 3000));
    const fps = bench.samples.length / 3;
    bench = null;
    return fps;
  };
  const previous = $("realism").checked;
  const off = await measure(false);
  const on = await measure(true);
  renderer.setRealism(previous);
  const report = `bench: realism off ${off.toFixed(1)} fps, on ${on.toFixed(1)} fps`;
  console.log(report, renderer.stats);
  window.__test.lastBench = { off, on };
  bench = { samples: [], report };
});
window.__test.measure = async (enabled, seconds = 3) => {
  renderer.setRealism(enabled);
  await new Promise(resolve => setTimeout(resolve, 500));
  const start = performance.now();
  let frames = 0;
  await new Promise(resolve => {
    const tick = () => { frames++; if (performance.now() - start < seconds * 1000) requestAnimationFrame(tick); else resolve(); };
    requestAnimationFrame(tick);
  });
  return { fps: frames / seconds, frameMs: renderer.frameMs, stats: { ...renderer.stats } };
};
window.__test.state = state;
window.__test.load = load;

load();
requestAnimationFrame(frame);
