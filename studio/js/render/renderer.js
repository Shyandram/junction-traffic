// Draws one frame: static scene, instanced agents, signal lamps, overlays, trails and markers.
// Optional layers: weather (fog, wet/snow surfaces, rain/snow particles; both modes), real-world scenery
// (OSM buildings, land cover, water, rails, barriers, trees, lamps; both modes) and the realistic mode
// (sky, sun/moon, shadow map, procedural materials and roadside props, night lighting, tone mapping).
import { Camera } from "./camera.js";
import { indexDrivingMap, isDrivingView } from "./driving-view.js";
import { InstancedModel, LineMesh, MAX_HEADS, MAX_LAMPS, MAX_VOLUMES, Mesh, Programs, ShadowMap } from "./gl.js";
import { MATERIAL, MeshBuilder, color, emissive, nearestStation, offsetPolyline, poseAlong, slicePolyline } from "./geometry.js";
import { hexToRgb, invert, lookAt, multiply, ortho, projectPoint, v3 } from "./math.js";
import { DEFAULT_HEIGHT, DIRECTOR_BOX, buildGlowTemplates, buildTemplates, directorFigures, resolveTemplate, variantColor } from "./models.js";
import { buildScene } from "./scene-builder.js";
import { agentClipped, clipHeightZ, cutawayMax, deckOpacities, isTopDown, onDeck } from "./overlap-view.js";
import { pedestrianLamps } from "./signal-lamps.js";
import { weatherVolumeMarks } from "./weather-volume.js";
import { createEnvironment, updateEnvironment } from "./environment.js";
import { PropSystem, buildOccupancy, generateProps, sceneryProps } from "./props.js";
import { buildScenery } from "./scenery.js";
import { WeatherParticles } from "./weather.js";
import { EffectsLayer } from "./effects.js";

const LIMB_COLORS = { skin: [0.86, 0.68, 0.52, 1], legs: [0.2, 0.23, 0.3, 1] };

export const TYPE_COLORS = {
  car: "#9cc3d6", motorcycle: "#f0a35e", bicycle: "#e8c85a", pedestrian: "#c7e3a6", heavy_vehicle: "#7fcdb0",
  bus: "#7fcdb0", articulated_vehicle: "#dccb73", obstacle: "#e8743b", generic: "#d9cdb4",
};
export const STATE_COLORS = {
  moving: "#a7b4ba", stopped: "#e0b65a", swerve: "#4fc3d9", yield: "#b08ae0", pass: "#6fd08c",
  collided: "#e5533d", parked: "#7d8589", lane_change: "#4fc3d9", physics: "#ff8a5c", held: "#ea6a2a",
};
const OBJECT_COLORS = { detached_component: "#3b3d3f", debris: "#e8743b", obstruction: "#d8473a" };
const DRIVING_COLORS = {
  car: "#b2c1d1", heavy_vehicle: "#7b97ac", bus: "#90b7cb", articulated_vehicle: "#829eb9",
  motorcycle: "#f6b670", bicycle: "#e8cf85", pedestrian: "#e0c6f9",
};
const DRIVING_FOCUS = "#69e9cd";
const DRIVING_SKY = hexToRgb("#17222e");
// "meeting": the sandbox's narrow-road wait for oncoming traffic (display only, like single_lane_yield).
const YIELD_WAITS = new Set(["yield", "single_lane_yield", "single_lane_control", "rail_crossing", "meeting", "crosswalk_entry", "refuge_full"]);
const HELD_WAITS = new Set(["road_incident", "closure", "road_failure"]);
const NATURAL = ["#e9e6dc", "#2f3438", "#9aa3a8", "#b8443a", "#3e5f7d", "#d8d2c0", "#5b6b5a", "#c9a45c", "#7d8a93"];
const SIGNAL_RGB = { green: "#46e07a", yellow: "#ffcc4d", red: "#ff4b3a", off: "#3a3f3c", unknown: "#59605c" };
// Crush depth quantisation for agent.damage (4 bits per zone): 0..15 steps of 5 cm, i.e. up to 0.75 m.
export const DAMAGE_STEP = 0.05;
const VEHICLES = new Set(["car", "motorcycle", "heavy_vehicle", "bus", "articulated_vehicle", "generic"]);
const SHADOW = { high: { size: 2048, radius: 520 }, balanced: { size: 1536, radius: 360 }, auto: { size: 2048, radius: 420 } };
const LOD_SCALE = { high: 1.4, balanced: 1.0, auto: 1.0, fast: 0.6 };

// One precedence for every source: accident > physics takeover > parked > maneuvers > lane change > yielding
// waits > held by an incident or closure > stopped > moving.
export function agentState(agent) {
  if (agent.behavior === "collided" || agent.contact || agent.damage?.disabled || agent.physics_state === "settled") return "collided";
  if (agent.physics_state === "moving") return "physics";
  if (agent.roadside_stop_kind) return agent.roadside_stop_kind === "obstruction" ? "stopped" : "parked";
  const maneuver = agent.maneuver?.type;
  if (maneuver === "yield_oncoming" || maneuver === "pull_over") return "yield";
  if (maneuver === "pass_oncoming") return "pass";
  if (maneuver === "swerve" || maneuver === "filter" || maneuver === "return") return "swerve";
  if (agent.lane_change) return "lane_change";
  const slow = (agent.speed ?? 0) < 0.3;
  if (slow && YIELD_WAITS.has(agent.wait_reason)) return "yield";
  if (slow && HELD_WAITS.has(agent.wait_reason)) return "held";
  if (slow && agent.type !== "obstacle") return "stopped";
  return "moving";
}

function hash(text) {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
  return value >>> 0;
}

const MAX_CRUSH_M = { front: 0.9, rear: 0.8, left: 0.45, right: 0.45 };

function packDamage(damage) {
  if (!damage) return 0;
  const q = value => Math.max(0, Math.min(15, Math.round((Number.isFinite(value) ? value : 0) / DAMAGE_STEP)));
  // Dents are drawn from crush_m (metres; the sandbox fills it too). Core records without crush_m only carry
  // zone ratios (0–1); those are scaled by a passenger car's maximum crush (physics/damage.js), never read as metres.
  const depth = zone => damage.crush_m ? damage.crush_m[zone] ?? 0 : (damage[zone] ?? 0) * MAX_CRUSH_M[zone];
  return q(depth("front")) | q(depth("rear")) << 4 | q(depth("left")) << 8 | q(depth("right")) << 12;
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error("此瀏覽器不支援 WebGL2，無法顯示 3D 畫面。");
    this.gl = gl;
    this.programs = new Programs(gl);
    this.camera = new Camera();
    this.groundMesh = new Mesh(gl, this.programs);
    this.staticMesh = new Mesh(gl, this.programs);
    this.transparentMesh = new Mesh(gl, this.programs);
    this.guideMesh = new Mesh(gl, this.programs);
    this.overlayOpaque = new Mesh(gl, this.programs, true);
    this.overlayTransparent = new Mesh(gl, this.programs, true);
    this.dynamicOpaque = new Mesh(gl, this.programs, true);
    this.dynamicTransparent = new Mesh(gl, this.programs, true);
    this.skidMesh = new Mesh(gl, this.programs, true);
    this.realStatic = new Mesh(gl, this.programs);
    this.farGround = new Mesh(gl, this.programs);
    this.sceneryGround = new Mesh(gl, this.programs);
    this.sceneryFlat = new Mesh(gl, this.programs);
    this.scenerySolids = new Mesh(gl, this.programs);
    this.sceneryChunks = [];
    this.sceneryRanges = new Int32Array(0);
    this.sceneryRangeCount = 0;
    this.lastSignature = null;
    this.skidSignature = null;
    this.gridLines = new LineMesh(gl, this.programs);
    this.trailLines = new LineMesh(gl, this.programs);
    this.instanceData = new Map();
    this.models = new Map();
    this.glowViews = new Map();
    this.shadowModel = null;
    this.proxyModel = null;
    this.proxyGlow = null;
    this.rgbCache = new Map();
    this.quality = "auto";
    this.resolutionScale = 1;
    this.frameMs = 0;
    this.stats = { agents: 0, drawn: 0, proxies: 0, culled: 0, scale: 1 };
    this.tier = null;
    this.glowTemplates = buildGlowTemplates();
    this.setTier("minimal");
    this.built = null;
    this.sky = hexToRgb("#b9c4c4");
    this.lastProjected = [];
    // Realism and weather state.
    this.realism = false;
    this.realismError = null;
    this.env = createEnvironment();
    this.particles = new WeatherParticles(gl, this.programs);
    this.effects = new EffectsLayer(gl);
    this.shadowMap = null;
    this.shadowActive = false;
    this.shadowMatrix = new Float32Array(16);
    this.shadowParams = new Float32Array(4);
    this.shadowFocus = new Float32Array(4);
    this.invViewProj = new Float32Array(16);
    this.props = new PropSystem(gl, this.programs);
    this.propsKey = null;
    this.propsMs = 0;
    this.sceneryProps = new PropSystem(gl, this.programs);
    this.scenery = null;
    this.scenerySerial = 0;
    this.sceneryBuiltKey = null;
    this.sceneryCounts = null;
    this.occupancy = null;
    this.lampData = new Float32Array(MAX_LAMPS * 4);
    this.lampDistance = new Float64Array(MAX_LAMPS);
    this.lampCount = 0;
    this.headData = new Float32Array(MAX_HEADS * 4);
    this.headDistance = new Float64Array(MAX_HEADS);
    this.headCount = 0;
    this.focus = [0, 0, 0];
    this.forward = [0, 0, -1];
    this.wind = new Float32Array(3);
    this.cloud = new Float32Array(4);
    this.viewport = new Float32Array(2);
  }

  setTier(tier) {
    if (tier === this.tier) return;
    this.tier = tier;
    const templates = buildTemplates(tier);
    this.templates = templates;
    for (const model of this.fadeModels?.values() ?? []) model.dispose?.();
    this.fadeModels = new Map();
    this.fadeGlowViews = new Map();
    for (const model of this.models.values()) model.dispose?.();
    this.shadowModel?.dispose?.();
    this.proxyModel?.dispose?.();
    this.models = new Map(Object.entries(templates).filter(([key]) => key !== "shadow")
      .map(([key, data]) => [key, new InstancedModel(this.gl, this.programs, data)]));
    this.glowViews = new Map();
    for (const [type, model] of this.models) {
      const glow = this.glowTemplates[type];
      if (glow) this.glowViews.set(type, model.shareInstances(glow));
    }
    this.shadowModel = new InstancedModel(this.gl, this.programs, templates.shadow);
    // Far-away agents are drawn with a single tapered box (level of detail).
    this.proxyModel = new InstancedModel(this.gl, this.programs, buildTemplates("minimal").generic);
    this.proxyGlow = this.proxyModel.shareInstances(this.glowTemplates.car);
  }

  // Quality: "auto" adapts resolution and detail to the measured frame time; "high", "balanced", "fast" are fixed.
  setQuality(quality) {
    this.quality = quality;
    if (quality === "high") this.resolutionScale = 1;
    else if (quality === "balanced") this.resolutionScale = 0.85;
    else if (quality === "fast") this.resolutionScale = 0.6;
  }

  adapt(frameMs) {
    this.frameMs = this.frameMs ? this.frameMs * 0.92 + frameMs * 0.08 : frameMs;
    if (this.quality !== "auto") return;
    const now = performance.now();
    if (now - (this.lastAdapt ?? 0) < 700) return;
    this.lastAdapt = now;
    if (this.frameMs > 24 && this.resolutionScale > 0.5) this.resolutionScale = Math.max(0.5, this.resolutionScale - 0.1);
    else if (this.frameMs < 13 && this.resolutionScale < 1) this.resolutionScale = Math.min(1, this.resolutionScale + 0.05);
  }

  // Realistic rendering on/off (default off). Returns the effective state (false if the GPU rejected the shaders).
  setRealism(enabled) {
    if (!enabled) {
      this.realism = false;
      return false;
    }
    try {
      this.programs.ensureRealism();
      if (!this.shadowMap) this.shadowMap = new ShadowMap(this.gl);
    } catch (error) {
      this.realismError = String(error?.message ?? error);
      console.error("Realistic rendering unavailable:", error);
      this.realism = false;
      return false;
    }
    this.realism = true;
    if (this.built) this.ensureProps();
    return true;
  }

  // Real-world surroundings (studio/js/scenery/osm-scenery.js buildScenery() output) or null to clear.
  setScenery(scenery) {
    this.scenery = scenery ?? null;
    this.scenerySerial++;
    if (this.built) this.buildSceneryLayer();
    if (this.built && this.realism) this.ensureProps();
    return this.sceneryCounts;
  }

  rgb(hex) {
    let value = this.rgbCache.get(hex);
    if (!value) {
      value = hexToRgb(hex);
      this.rgbCache.set(hex, value);
    }
    return value;
  }

  // Second instance set per template for vehicles drawn at reduced opacity (on a faded upper deck); created on first use.
  fadeModel(type) {
    let model = this.fadeModels.get(type);
    if (!model) {
      model = new InstancedModel(this.gl, this.programs, this.templates[type]);
      this.fadeModels.set(type, model);
      const glow = this.glowTemplates[type];
      if (glow) this.fadeGlowViews.set(type, model.shareInstances(glow));
    }
    return model;
  }

  // Highest upper deck above ground (whole metres): the cut-away slider's range; 0 when the scene has no overlap.
  cutawayMax() {
    return this.built ? cutawayMax(this.built.decks, this.built.groundZ) : 0;
  }

  setScene(scene, options = {}) {
    this.scene = scene;
    this.built = buildScene(scene, options);
    for (const deck of this.deckList ?? []) deck.gpu.dispose();
    this.deckList = this.built.decks.map(deck => {
      const gpu = new Mesh(this.gl, this.programs);
      gpu.upload(deck.mesh);
      return { ...deck, gpu };
    });
    this.drivingMap = null;
    this.laneLines = null;
    this.groundMesh.upload(this.built.ground);
    this.staticMesh.upload(this.built.opaque);
    this.transparentMesh.upload(this.built.transparent);
    this.guideMesh.upload(this.built.guides);
    const { x0, y0, x1, y1, z } = this.built.grid;
    const span = Math.max(x1 - x0, y1 - y0);
    const step = span > 1500 ? 100 : span > 400 ? 50 : 10;
    const lines = [];
    const rgba = [0.86, 0.9, 0.82, 0.12];
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) lines.push(x, y0, z, ...rgba, x, y1, z, ...rgba);
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) lines.push(x0, y, z, ...rgba, x1, y, z, ...rgba);
    this.gridLines.upload(new Float32Array(lines));
    this.gridStep = step;
    this.staticKey = JSON.stringify(options);
    this.sceneSerial = (this.sceneSerial ?? 0) + 1;
    this.occupancy = null;
    this.propsKey = null;
    this.sceneryBuiltKey = null;
    if (this.scenery) this.buildSceneryLayer();
    if (this.realism) this.ensureProps();
    return this.built.bounds;
  }

  getDrivingMap() {
    if (!this.built) return null;
    this.drivingMap ??= indexDrivingMap(this.scene.map, this.built.geometries);
    return this.drivingMap;
  }

  // Road surface height at (x, y): the lane centre within its width whose height is closest to zHint (so a patch
  // under a bridge stays on the lower road), or zHint when no lane is there.
  roadHeightAt(x, y, zHint = 0) {
    let best = null;
    for (const geometry of this.built?.geometries?.values() ?? []) {
      if (!(geometry.center?.length >= 2)) continue;
      const near = nearestStation(geometry.center, [x, y]);
      if (near.distance > geometry.width / 2 + 0.5) continue;
      const z = poseAlong(geometry.center, near.s).position[2];
      if (best === null || Math.abs(z - zHint) < Math.abs(best - zHint)) best = z;
    }
    return best ?? zHint;
  }

  occupancyIndex() {
    if (!this.occupancy && this.built) this.occupancy = buildOccupancy(this.scene.map ?? {}, this.built.geometries);
    return this.occupancy;
  }

  buildSceneryLayer() {
    const key = `${this.sceneSerial}|${this.scenerySerial}`;
    if (this.sceneryBuiltKey === key) return;
    this.sceneryBuiltKey = key;
    if (!this.scenery) {
      for (const mesh of [this.sceneryGround, this.sceneryFlat, this.scenerySolids]) mesh.upload(new Float32Array(0));
      this.sceneryChunks = [];
      this.sceneryProps.dispose();
      this.sceneryCounts = null;
      return;
    }
    const started = performance.now();
    const data = buildScenery(this.scenery, { groundZ: this.built.groundZ, groundRect: this.built.grid });
    this.sceneryGround.upload(data.ground);
    this.sceneryFlat.upload(data.flat);
    this.scenerySolids.upload(data.solids);
    this.sceneryChunks = data.chunks;
    this.sceneryRanges = new Int32Array(data.chunks.length * 2);
    this.sceneryBounds = data.bounds;
    this.sceneryProps.setData(sceneryProps(this.scenery, this.occupancyIndex(), this.built.groundZ));
    this.sceneryCounts = { ...data.counts, trees: this.scenery.trees?.length ?? 0, lamps: this.scenery.lamps?.length ?? 0,
      chunks: data.chunks.length, buildMs: Math.round(performance.now() - started) };
  }

  // Procedural roadside props for the realistic mode (cached per scene and scenery).
  ensureProps() {
    const key = `${this.sceneSerial}|${this.scenerySerial}`;
    if (this.propsKey === key || !this.built) return;
    this.propsKey = key;
    const started = performance.now();
    const real = this.scenery;
    const generated = generateProps(this.scene, this.built, {
      buildings: !real, poles: !real, shrubs: !real,
      trees: !(real?.trees?.length), streetlights: !(real?.lamps?.length),
    });
    if (!this.occupancy) this.occupancy = generated.occupancy;
    this.props.setData(generated);
    this.realStatic.upload(generated.staticMesh);
    // Ground out to the horizon around the scene ground (fog and haze hide the edge).
    const { x0, y0, x1, y1, z } = this.built.grid;
    const extent = Math.max(4000, this.built.bounds.size * 8);
    const g = new MeshBuilder();
    g.material = MATERIAL.ground;
    const col = color("#6c7764");
    const gz = z - 0.01;
    const [cx, cy] = this.built.bounds.center;
    const X0 = cx - extent, X1 = cx + extent, Y0 = cy - extent, Y1 = cy + extent;
    g.quad([X0, Y0, gz], [X1, Y0, gz], [X1, y0, gz], [X0, y0, gz], col, [0, 0, 1]);
    g.quad([X0, y1, gz], [X1, y1, gz], [X1, Y1, gz], [X0, Y1, gz], col, [0, 0, 1]);
    g.quad([X0, y0, gz], [x0, y0, gz], [x0, y1, gz], [X0, y1, gz], col, [0, 0, 1]);
    g.quad([x1, y0, gz], [X1, y0, gz], [X1, y1, gz], [x1, y1, gz], col, [0, 0, 1]);
    this.farGround.upload(g.toArray());
    this.propsMs = Math.round(performance.now() - started);
  }

  resize() {
    const ratio = Math.min(window.devicePixelRatio || 1, 2) * this.resolutionScale;
    const { clientWidth: width, clientHeight: height } = this.canvas;
    const pixelWidth = Math.max(1, Math.round(width * ratio));
    const pixelHeight = Math.max(1, Math.round(height * ratio));
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }
    return { width, height };
  }

  agentColor(agent, mode, focusId) {
    if (agent.id === focusId) return DRIVING_FOCUS;
    // Vehicles simulated only by the outer co-simulator (SUMO) are drawn muted.
    if (agent.external) return "#7d8796";
    // Loose physics bodies keep their kind colour in every mode (rubber wheel, debris orange, obstruction red).
    if (agent.objectKind) return OBJECT_COLORS[agent.objectKind] ?? TYPE_COLORS.obstacle;
    if (mode === "driving") return DRIVING_COLORS[agent.type] ?? "#b2c1d1";
    if (mode === "state") return STATE_COLORS[agentState(agent)];
    // Service variants keep their livery in the natural mode (taxi yellow, ambulance white, fire engine red).
    if (mode === "natural") {
      const livery = variantColor(agent.variant);
      if (livery) return livery;
    }
    if (mode === "natural" && (agent.type === "car" || agent.type === "motorcycle")) return NATURAL[hash(agent.id) % NATURAL.length];
    return TYPE_COLORS[agent.type] ?? TYPE_COLORS.generic;
  }

  // Shared uniforms for every lit program (absent uniforms are skipped).
  applyUniforms(info, viewProj, realism) {
    const { gl, env } = this;
    gl.useProgram(info.handle);
    const u = info.uniforms;
    gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
    if (u.uEye) gl.uniform3fv(u.uEye, this.camera.eye);
    if (u.uLight) gl.uniform3fv(u.uLight, env.lightDir);
    if (u.uSky) gl.uniform3fv(u.uSky, this.sky);
    if (u.uGround) gl.uniform3f(u.uGround, 0.36, 0.38, 0.32);
    if (u.uFog) gl.uniform1f(u.uFog, env.legacyFog);
    if (u.uDrivingView) gl.uniform1i(u.uDrivingView, Number(this.drivingView));
    if (u.uFogColor) gl.uniform3fv(u.uFogColor, env.fogColor);
    if (u.uExtinction) gl.uniform1f(u.uExtinction, env.extinction);
    if (u.uVolumeCount) gl.uniform1i(u.uVolumeCount, env.volumeCount);
    // First-person and driving views see the physical fog; the others are observers (weather-volume.js).
    if (u.uObserverView) gl.uniform1f(u.uObserverView, this.drivingView || this.camera.mode === "ego" ? 0 : 1);
    if (env.volumeCount && u.uVolMin) {
      gl.uniform4fv(u.uVolMin, env.volMin, 0, MAX_VOLUMES * 4);
      gl.uniform4fv(u.uVolMax, env.volMax, 0, MAX_VOLUMES * 4);
    }
    if (u.uSurface) gl.uniform4fv(u.uSurface, env.surface);
    if (u.uTime) gl.uniform1f(u.uTime, this.time);
    if (u.uWind) gl.uniform3fv(u.uWind, this.wind);
    if (u.uNightV) gl.uniform1f(u.uNightV, realism ? env.night : 0);
    if (u.uHeadOn) gl.uniform1f(u.uHeadOn, realism ? env.headOn : 0);
    if (u.uShadow) gl.uniform1f(u.uShadow, 0);
    if (u.uOpacity) gl.uniform1f(u.uOpacity, 1);
    if (u.uClipZ) gl.uniform1f(u.uClipZ, 1e9);
    if (u.uFadeAlpha) gl.uniform1f(u.uFadeAlpha, 1);
    if (!realism) return u;
    if (u.uLightColor) gl.uniform3fv(u.uLightColor, env.lightColor);
    if (u.uAmbSky) gl.uniform3fv(u.uAmbSky, env.ambSky);
    if (u.uAmbGround) gl.uniform3fv(u.uAmbGround, env.ambGround);
    if (u.uEmissive) gl.uniform1f(u.uEmissive, env.emissive);
    if (u.uNight) gl.uniform1f(u.uNight, env.night);
    if (u.uZenith) gl.uniform3fv(u.uZenith, env.zenith);
    if (u.uHorizon) gl.uniform3fv(u.uHorizon, env.horizon);
    if (u.uSunDir) gl.uniform3fv(u.uSunDir, env.sunDir);
    if (u.uSunGlow) gl.uniform3fv(u.uSunGlow, env.sunGlow);
    if (u.uGroundHaze) gl.uniform3fv(u.uGroundHaze, env.groundHaze);
    if (u.uExposure) gl.uniform1f(u.uExposure, env.exposure);
    if (u.uShadowMap) gl.uniform1i(u.uShadowMap, 1);
    if (u.uShadowMatrix) gl.uniformMatrix4fv(u.uShadowMatrix, false, this.shadowMatrix);
    if (u.uShadowParams) gl.uniform4fv(u.uShadowParams, this.shadowParams);
    if (u.uShadowFocus) gl.uniform4fv(u.uShadowFocus, this.shadowFocus);
    if (u.uLampCount) gl.uniform1i(u.uLampCount, this.lampCount);
    if (this.lampCount && u.uLamps) gl.uniform4fv(u.uLamps, this.lampData, 0, MAX_LAMPS * 4);
    if (u.uLampColor) gl.uniform3fv(u.uLampColor, env.lampColor);
    if (u.uHeadCount) gl.uniform1i(u.uHeadCount, this.headCount);
    if (this.headCount && u.uHeads) gl.uniform4fv(u.uHeads, this.headData, 0, MAX_HEADS * 4);
    return u;
  }

  render(view, dt = 0.016) {
    const { gl } = this;
    const { width, height } = this.resize();
    const selected = view.agents.find(agent => agent.id === view.selectedId);
    const driving = this.drivingView = isDrivingView(this.camera.mode);
    const tracking = driving ? view.drivingFocus : selected;
    if (driving) view = { ...view, colorMode: "driving", showGrid: false, trails: null,
      effects: null, skids: null, weather: null };
    const viewProj = this.camera.update(width, height, tracking, dt);
    const realism = !driving && this.realism && !!this.programs.realism;
    const legacyFog = this.built ? 0.9 / Math.max(300, this.built.bounds.size * 2.4) : 0;
    const env = updateEnvironment(this.env, view, realism, driving ? DRIVING_SKY : this.sky, legacyFog);
    this.time = (performance.now() / 1000) % 1000;
    this.wind[0] = env.wind[0];
    this.wind[1] = env.wind[1];
    this.wind[2] = env.windSpeed;
    const cv = this.camera.view;
    this.forward[0] = -cv[2]; this.forward[1] = -cv[6]; this.forward[2] = -cv[10];
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(env.clear[0], env.clear[1], env.clear[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    if (!this.built) return;
    if (realism) this.ensureProps();
    const layers = view.layers ?? {};
    const showScenery = !driving && !!this.scenery && layers.scenery !== false;
    // Overlapping roads (overlap-view.js): upper decks fade in a top-down view, can be cut away above a height, and fade
    // over a selected vehicle or lane. Driving views show the road as it is.
    const decks = driving ? [] : this.deckList ?? [];
    const opacities = decks.length ? deckOpacities(decks, {
      topDown: isTopDown({ mode: this.camera.mode, pitch: this.camera.pitch }), auto: layers.overlapFade !== false,
      selectionFade: !!layers.selectionFade, selectedPoint: selected?.position_m ?? null, selectedLaneId: layers.selectedLaneId ?? null,
    }) : null;
    const clipZ = decks.length ? clipHeightZ(this.built.groundZ, layers.cutawayM) : Infinity;
    const fadedDecks = decks.filter(deck => opacities.get(deck.id) < 1);
    const fadeGroups = new Map();
    const eye = this.camera.eye;
    const lodScale = (LOD_SCALE[this.quality] ?? 1) * (this.quality === "auto" ? Math.min(1, 0.4 + this.resolutionScale * 0.6) : 1);

    // Visibility and level of detail: frustum test on the clip-space center and projected size in pixels.
    const m = viewProj;
    const focal = height / 2 / Math.tan((this.camera.fov ?? 0.72) / 2);
    const detailPixels = this.quality === "high" ? 3 : this.quality === "fast" ? 14 : 7 / Math.max(0.5, this.resolutionScale);
    const groups = new Map();
    const proxies = [];
    const near = [];
    const articulated = [];
    let culled = 0;
    const blink = (performance.now() % 800) < 420 ? 1 : 0;
    // Motorcycles whose rider has come off (flagged on the bike, or a rider in this frame names it) are
    // drawn without the seated figure, so the rider is not shown twice.
    const riderless = new Set();
    for (const agent of view.agents) {
      if (agent.rider_separated) riderless.add(agent.id);
      if (agent.source_vehicle_id && (agent.rider_role ?? "operator") === "operator") riderless.add(agent.source_vehicle_id);
    }
    for (const agent of view.agents) {
      const [x, y, z] = agent.position_m;
      if (clipZ < Infinity && agent.id !== view.selectedId && agentClipped(z, clipZ)) { culled++; continue; }
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      const radius = Math.max(agent.length_m, 1) * 0.6 + 1;
      if (cw < -radius) { culled++; continue; }
      const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
      const margin = Math.max(cw, 0.1) + radius * 2.5;
      if (Math.abs(cx) > margin || Math.abs(cy) > margin) { culled++; continue; }
      const pixels = agent.length_m * focal / Math.max(cw, 0.1);
      agent._pixels = pixels;
      // Struck pedestrians with body segments (physics sidecar or sandbox) are drawn limb by limb.
      if (agent.segments?.length) { articulated.push(agent); continue; }
      // Vehicles on a faded deck are drawn after it, at the deck's opacity.
      agent._fade = 1;
      for (const deck of fadedDecks) if (onDeck(agent.position_m, deck)) { agent._fade = opacities.get(deck.id); break; }
      if (agent._fade < 1) {
        const faded = resolveTemplate(this.models, agent, riderless.has(agent.id));
        let list = fadeGroups.get(faded);
        if (!list) fadeGroups.set(faded, list = []);
        list.push(agent);
        near.push(agent);
        continue;
      }
      if (pixels < detailPixels && agent.id !== view.selectedId && agent !== tracking) { proxies.push(agent); continue; }
      const type = resolveTemplate(this.models, agent, riderless.has(agent.id));
      let list = groups.get(type);
      if (!list) groups.set(type, list = []);
      list.push(agent);
      near.push(agent);
    }
    // Traffic directors (G19): pseudo-instances per stand, outside view.agents (not picked, not counted, no contact shadow).
    if (view.directors?.length) this.addDirectors(groups, view, env);
    // Instance buffers first: they feed the shadow pass, the main pass and the lamp glow pass.
    for (const [type, agents] of groups) {
      const data = this.instanceBuffer(type, agents.length);
      for (let i = 0; i < agents.length; i++) this.writeInstance(data, i, agents[i], view, blink);
      this.models.get(type).upload(data, agents.length);
    }
    for (const [type, model] of this.models) if (!groups.has(type)) model.instances = 0;
    for (const [type, agents] of fadeGroups) {
      const data = this.instanceBuffer(`fade:${type}`, agents.length);
      for (let i = 0; i < agents.length; i++) this.writeInstance(data, i, agents[i], view, blink);
      this.fadeModel(type).upload(data, agents.length);
    }
    for (const [type, model] of this.fadeModels) if (!fadeGroups.has(type)) model.instances = 0;
    {
      const data = this.instanceBuffer("proxy", proxies.length);
      for (let i = 0; i < proxies.length; i++) this.writeInstance(data, i, proxies[i], view, 0);
      this.proxyModel.upload(data, proxies.length);
    }
    if (realism) this.props.update(viewProj, eye, lodScale);
    if (showScenery) this.sceneryProps.update(viewProj, eye, lodScale * 1.2);
    if (showScenery) this.cullScenery(viewProj, eye);

    // Focus point for shadows and night lights: the orbit target, or ahead of a following camera.
    const orbiting = this.camera.mode === "orbit" || this.camera.mode === "top";
    let shadowRadius = 70;
    if (orbiting) {
      this.focus[0] = this.camera.target[0]; this.focus[1] = this.camera.target[1]; this.focus[2] = this.camera.target[2];
      shadowRadius = this.camera.distance * 0.95;
    } else {
      const f = Math.hypot(this.forward[0], this.forward[1]) || 1;
      this.focus[0] = eye[0] + this.forward[0] / f * 40; this.focus[1] = eye[1] + this.forward[1] / f * 40; this.focus[2] = eye[2];
    }
    this.lampCount = 0;
    this.headCount = 0;
    this.shadowActive = false;
    this.shadowParams[0] = 0;
    this.clipZ = clipZ;
    if (realism) {
      if (env.night > 0.01) {
        const max = this.quality === "fast" ? 8 : this.quality === "high" ? MAX_LAMPS : 16;
        let count = this.props.collectLamps(this.focus, 220, this.lampData, max, this.lampDistance, 0);
        if (showScenery) count = this.sceneryProps.collectLamps(this.focus, 220, this.lampData, max, this.lampDistance, count);
        this.lampCount = count;
      }
      if (env.headOn > 0.05) this.collectHeadlights(near);
      const spec = SHADOW[this.quality];
      if (spec && env.shadowStrength > 0.04) {
        const size = this.quality === "auto" && this.resolutionScale < 0.75 ? 1024 : spec.size;
        this.renderShadows(groups, Math.max(30, Math.min(spec.radius, shadowRadius)), size, showScenery);
      }
      this.shadowMap.bind(1, this.shadowActive);
    }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);

    const staticProgram = realism ? this.programs.realism.static : this.programs.static;
    const agentProgram = realism ? this.programs.realism.agent : this.programs.agent;

    // Sky (realistic mode).
    if (realism) {
      this.drawSky(viewProj);
    }

    // Ground first, then land-cover layers without depth writes, then the opaque scene.
    this.applyUniforms(staticProgram, viewProj, realism);
    // The grade plane would occlude the entire tunnel floor in a vehicle-centered cutaway.
    if (!driving || !tracking || tracking.position_m[2] >= this.built.groundZ - 0.3) this.groundMesh.draw();
    if (realism) this.farGround.draw();
    if (showScenery) {
      this.sceneryGround.draw();
      gl.depthMask(false);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-2, -4);
      this.sceneryFlat.draw();
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.depthMask(true);
    }
    this.staticMesh.draw();
    if (realism) this.realStatic.draw();
    this.drawDecks(staticProgram, decks, opacities, clipZ, false);
    if (view.showGuides) this.guideMesh.draw();
    if (showScenery) this.drawSceneryRanges();

    this.stats = { agents: view.agents.length, drawn: view.agents.length - culled, proxies: proxies.length, culled,
      scale: this.resolutionScale, frameMs: this.frameMs, realism };
    this.applyUniforms(agentProgram, viewProj, realism);
    for (const type of groups.keys()) this.models.get(type).draw();
    this.proxyModel.draw();
    if (realism) this.props.draw();
    if (showScenery) this.sceneryProps.draw();
    view = { ...view, nearAgents: near, articulated, realismActive: realism };

    // Overlays. Signal lamps, closures and weather only change with state, so they are rebuilt on change;
    // rings, markers and measurement points are rebuilt every frame.
    const signature = this.overlaySignature(view);
    if (signature !== this.lastSignature) {
      this.lastSignature = signature;
      const opaque = new MeshBuilder();
      const transparent = new MeshBuilder();
      this.buildStateOverlays(view, opaque, transparent);
      this.overlayOpaque.upload(opaque.toArray());
      this.overlayTransparent.upload(transparent.toArray());
    }
    const dynamicOpaque = new MeshBuilder();
    const dynamicTransparent = new MeshBuilder();
    this.buildOverlays(view, dynamicOpaque, dynamicTransparent, tracking);
    this.dynamicOpaque.upload(dynamicOpaque.toArray());
    this.dynamicTransparent.upload(dynamicTransparent.toArray());
    this.applyUniforms(staticProgram, viewProj, realism);
    this.overlayOpaque.draw();
    this.dynamicOpaque.draw();

    // Lines.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const lineInfo = this.programs.line;
    gl.useProgram(lineInfo.handle);
    gl.uniformMatrix4fv(lineInfo.uniforms.uViewProj, false, viewProj);
    gl.depthMask(false);
    if (view.showGrid) this.gridLines.draw();
    if (view.trails?.size) {
      const lines = [];
      const byId = new Map(view.agents.map(agent => [agent.id, agent]));
      for (const [id, points] of view.trails) {
        const agent = byId.get(id);
        const rgb = this.rgb(agent ? this.agentColor(agent, view.colorMode) : "#ffffff");
        for (let i = 1; i < points.length; i++) {
          const alpha = 0.15 + 0.75 * i / points.length;
          lines.push(...points[i - 1], ...rgb, alpha, ...points[i], ...rgb, alpha);
        }
      }
      this.trailLines.upload(new Float32Array(lines));
      this.trailLines.draw();
    }

    // Contact shadows under agents (the shadow map replaces them when the sun is strong).
    if (view.showShadows && !(this.shadowActive && env.shadowStrength > 0.45)) {
      const shadowUniforms = this.applyUniforms(this.programs.agent, viewProj, false);
      gl.uniform1f(shadowUniforms.uShadow, 1);
      // Shadows only for agents drawn with full detail.
      const data = this.instanceBuffer("shadow", view.nearAgents.length);
      let count = 0;
      for (const agent of view.nearAgents) this.writeInstance(data, count++, agent, view, 0, true);
      this.shadowModel.upload(data, count);
      this.shadowModel.draw();
    }
    this.applyUniforms(staticProgram, viewProj, realism);
    this.updateSkids(view.skids);
    this.skidMesh.draw();
    this.transparentMesh.draw();
    this.overlayTransparent.draw();
    this.dynamicTransparent.draw();
    // Faded upper decks over the finished lower scene, then the vehicles on them.
    if (fadedDecks.length) {
      this.drawDecks(staticProgram, decks, opacities, clipZ, true);
      this.applyUniforms(agentProgram, viewProj, realism);
      gl.uniform1f(agentProgram.uniforms.uFadeAlpha, Math.min(...fadedDecks.map(deck => opacities.get(deck.id))));
      gl.depthMask(true);
      for (const type of fadeGroups.keys()) this.fadeModels.get(type).draw();
      gl.depthMask(false);
    }
    // Particle effects (dust, debris, smoke, fire, sparks) from simulation time; see effects.js.
    const light = realism ? Math.min(1, 0.25 + env.day * 0.75) : 1;
    const effectCount = view.effects ? this.effects.build({ ...view.effects, wind: [env.wind[0] * env.windSpeed, env.wind[1] * env.windSpeed] },
      [...near, ...proxies], light, this.quality) : 0;
    if (effectCount) this.effects.draw(viewProj, this.camera.view);

    // Lamp glow (additive) and weather particles.
    if (realism) {
      gl.blendFunc(gl.ONE, gl.ONE);
      const glow = this.programs.realism.glow;
      gl.useProgram(glow.handle);
      const u = glow.uniforms;
      gl.uniformMatrix4fv(u.uViewProj, false, viewProj);
      gl.uniform3fv(u.uEye, eye);
      gl.uniform2f(u.uViewport, this.canvas.width, this.canvas.height);
      gl.uniform1f(u.uFocal, focal * this.canvas.height / Math.max(1, height));
      gl.uniform1f(u.uHeadOn, env.headOn);
      gl.uniform1f(u.uNightV, env.night);
      for (const type of groups.keys()) this.glowViews.get(type)?.draw();
      for (const type of fadeGroups.keys()) this.fadeGlowViews.get(type)?.draw();
      this.proxyGlow.draw();
      if (env.night > 0.05) {
        this.props.drawGlow();
        if (showScenery) this.sceneryProps.drawGlow();
      }
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }
    this.viewport[0] = this.canvas.width;
    this.viewport[1] = this.canvas.height;
    const particles = this.particles.draw(env, viewProj, eye, this.forward, this.viewport, focal * this.canvas.height / Math.max(1, height),
      this.built.groundZ, this.quality, this.resolutionScale);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    Object.assign(this.stats, {
      props: realism ? this.props.drawn : 0, propsTotal: this.props.total, propsMs: this.propsMs,
      sceneryProps: showScenery ? this.sceneryProps.drawn : 0, sceneryChunks: showScenery ? this.sceneryVisible ?? 0 : 0,
      sceneryChunksTotal: this.sceneryChunks.length, particles, effects: effectCount, shadow: this.shadowActive ? this.shadowMap.size : 0,
      lamps: this.lampCount, headlights: this.headCount,
    });
    this.viewProj = viewProj;
    this.viewSize = { width, height };
  }

  // Upper decks: opaque ones with the static scene, faded ones (translucent = true) after the lower scene. The cut-away
  // plane clips both in the shader.
  drawDecks(program, decks, opacities, clipZ, translucent) {
    if (!decks.length) return;
    const { gl } = this;
    const u = program.uniforms;
    if (u.uClipZ) gl.uniform1f(u.uClipZ, Number.isFinite(clipZ) ? clipZ : 1e9);
    for (const deck of decks) {
      const opacity = opacities.get(deck.id);
      if ((opacity < 1) !== translucent) continue;
      if (u.uOpacity) gl.uniform1f(u.uOpacity, opacity);
      deck.gpu.draw();
    }
    if (u.uOpacity) gl.uniform1f(u.uOpacity, 1);
    if (u.uClipZ) gl.uniform1f(u.uClipZ, 1e9);
  }

  drawSky(viewProj) {
    const { gl, env } = this;
    const sky = this.programs.realism.sky;
    if (!invert(viewProj, this.invViewProj)) return;
    gl.useProgram(sky.handle);
    const u = sky.uniforms;
    gl.uniformMatrix4fv(u.uInvViewProj, false, this.invViewProj);
    gl.uniform3fv(u.uEye, this.camera.eye);
    gl.uniform3fv(u.uFogColor, env.fogColor);
    gl.uniform1f(u.uSkyFog, env.skyFog);
    gl.uniform3fv(u.uSunDisc, env.sunDisc);
    gl.uniform3fv(u.uMoonDir, env.moonDir);
    gl.uniform3fv(u.uMoonColor, env.moonColor);
    gl.uniform1f(u.uStars, env.stars);
    this.cloud[0] = env.cloud;
    this.cloud[1] = env.cloudBrightness;
    this.cloud[2] = this.time * (0.004 + env.wind[0] * env.windSpeed * 0.0012);
    this.cloud[3] = this.time * env.wind[1] * env.windSpeed * 0.0012;
    gl.uniform4fv(u.uCloud, this.cloud);
    gl.uniform3fv(u.uCloudLight, env.cloudLight);
    gl.uniform3fv(u.uZenith, env.zenith);
    gl.uniform3fv(u.uHorizon, env.horizon);
    gl.uniform3fv(u.uSunDir, env.sunDir);
    gl.uniform3fv(u.uSunGlow, env.sunGlow);
    gl.uniform3fv(u.uGroundHaze, env.groundHaze);
    gl.uniform1f(u.uExposure, env.exposure);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.bindVertexArray(this.particles.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
  }

  // Sun shadow map: orthographic, texel-snapped around the focus point.
  renderShadows(groups, radius, size, showScenery) {
    const { gl, env } = this;
    const sm = this.shadowMap;
    sm.ensure(size);
    const L = env.lightDir;
    const up = Math.abs(L[2]) > 0.98 ? [0, 1, 0] : [0, 0, 1];
    const lightView = lookAt(L, [0, 0, 0], up);
    const f = this.focus;
    const fx = lightView[0] * f[0] + lightView[4] * f[1] + lightView[8] * f[2] + lightView[12];
    const fy = lightView[1] * f[0] + lightView[5] * f[1] + lightView[9] * f[2] + lightView[13];
    const fz = lightView[2] * f[0] + lightView[6] * f[1] + lightView[10] * f[2] + lightView[14];
    const texel = radius * 2 / size;
    const sx = Math.round(fx / texel) * texel;
    const sy = Math.round(fy / texel) * texel;
    const depth = radius * 1.5 + 300;
    const projection = ortho(sx - radius, sx + radius, sy - radius, sy + radius, -fz - depth, -fz + depth);
    const shadowViewProj = multiply(projection, lightView);
    this.shadowMatrix.set(shadowViewProj);
    sm.bind(1, false); // never sample the map while rendering into it
    sm.begin();
    const depthStatic = this.programs.realism.depthStatic;
    gl.useProgram(depthStatic.handle);
    gl.uniformMatrix4fv(depthStatic.uniforms.uViewProj, false, shadowViewProj);
    this.staticMesh.draw();
    this.realStatic.draw();
    if (!(this.clipZ < Infinity)) for (const deck of this.deckList ?? []) deck.gpu.draw();
    if (showScenery) {
      // Shadow casters near the focus, independent of the camera frustum.
      const r = radius * 1.3;
      for (const chunk of this.sceneryChunks) {
        if (Math.hypot(chunk.cx - f[0], chunk.cy - f[1]) - chunk.radius < r) this.scenerySolids.drawRange(chunk.first, chunk.count);
      }
    }
    const depthAgent = this.programs.realism.depthAgent;
    gl.useProgram(depthAgent.handle);
    const u = depthAgent.uniforms;
    gl.uniformMatrix4fv(u.uViewProj, false, shadowViewProj);
    if (u.uShadow) gl.uniform1f(u.uShadow, 0);
    if (u.uTime) gl.uniform1f(u.uTime, this.time);
    if (u.uWind) gl.uniform3fv(u.uWind, this.wind);
    if (u.uEye) gl.uniform3fv(u.uEye, this.camera.eye);
    for (const type of groups.keys()) this.models.get(type).draw();
    this.proxyModel.draw();
    this.props.draw();
    if (showScenery) this.sceneryProps.draw();
    sm.end();
    this.shadowActive = true;
    this.shadowParams[0] = 1;
    this.shadowParams[1] = env.shadowStrength;
    this.shadowParams[2] = texel * 1.5;
    this.shadowParams[3] = 1 / size;
    this.shadowFocus[0] = f[0];
    this.shadowFocus[1] = f[1];
    this.shadowFocus[2] = radius;
    this.shadowFocus[3] = 0.04 / (2 * depth);
  }

  // Frustum culling for scenery chunks; contiguous visible chunks merge into single draw ranges.
  cullScenery(viewProj, eye) {
    const m = viewProj;
    const ranges = this.sceneryRanges;
    let count = 0;
    let visible = 0;
    let start = -1, end = -1;
    for (const chunk of this.sceneryChunks) {
      const { cx, cy, cz, radius } = chunk;
      const cw = m[3] * cx + m[7] * cy + m[11] * cz + m[15];
      let show = cw >= -radius;
      if (show) {
        const px = m[0] * cx + m[4] * cy + m[8] * cz + m[12];
        const py = m[1] * cx + m[5] * cy + m[9] * cz + m[13];
        const margin = Math.max(cw, 0) * 1.1 + radius * 2.2;
        show = Math.abs(px) <= margin && Math.abs(py) <= margin;
      }
      if (!show) continue;
      visible++;
      if (chunk.first === end) end += chunk.count;
      else {
        if (start >= 0) { ranges[count * 2] = start; ranges[count * 2 + 1] = end - start; count++; }
        start = chunk.first;
        end = chunk.first + chunk.count;
      }
    }
    if (start >= 0) { ranges[count * 2] = start; ranges[count * 2 + 1] = end - start; count++; }
    this.sceneryRangeCount = count;
    this.sceneryVisible = visible;
    void eye;
  }

  drawSceneryRanges() {
    const ranges = this.sceneryRanges;
    for (let i = 0; i < this.sceneryRangeCount; i++) this.scenerySolids.drawRange(ranges[i * 2], ranges[i * 2 + 1]);
  }

  collectHeadlights(near) {
    const max = this.quality === "fast" ? 3 : this.quality === "high" ? MAX_HEADS : 7;
    const f = this.focus;
    const out = this.headData;
    const distances = this.headDistance;
    let count = 0;
    for (let k = 0; k < near.length; k++) {
      const agent = near[k];
      if (!VEHICLES.has(agent.type) || agent.dimmed || agent.damage?.disabled) continue;
      const p = agent.position_m;
      const dx = p[0] - f[0], dy = p[1] - f[1];
      const d = dx * dx + dy * dy;
      if (d > 160 * 160) continue;
      if (count === max && d >= distances[max - 1]) continue;
      let i = count < max ? count++ : max - 1;
      while (i > 0 && distances[i - 1] > d) {
        distances[i] = distances[i - 1];
        out[i * 4] = out[i * 4 - 4]; out[i * 4 + 1] = out[i * 4 - 3]; out[i * 4 + 2] = out[i * 4 - 2]; out[i * 4 + 3] = out[i * 4 - 1];
        i--;
      }
      const yaw = agent.yaw_rad ?? 0;
      const half = (agent.length_m ?? 4.5) / 2;
      distances[i] = d;
      out[i * 4] = p[0] + Math.cos(yaw) * half;
      out[i * 4 + 1] = p[1] + Math.sin(yaw) * half;
      out[i * 4 + 2] = (p[2] ?? 0) + 0.65;
      out[i * 4 + 3] = yaw;
    }
    this.headCount = count;
  }

  // Tyre marks: dark translucent bands on the road, rebuilt only when the set changes.
  updateSkids(skids) {
    if (!skids?.length) {
      if (this.skidSignature !== 0) { this.skidMesh.upload(new Float32Array(0)); this.skidSignature = 0; }
      return;
    }
    let points = 0;
    let age = 0;
    for (const skid of skids) { points += skid.points?.length ?? 0; age += skid.age ?? 0; }
    const signature = skids.length * 1e6 + points * 7 + Math.floor(age / 8);
    if (signature === this.skidSignature) return;
    this.skidSignature = signature;
    const mesh = new MeshBuilder();
    const limit = Math.min(skids.length, 800);
    for (let i = skids.length - limit; i < skids.length; i++) {
      const skid = skids[i];
      if (!(skid.points?.length >= 2)) continue;
      const alpha = 0.6 * Math.max(0.22, Math.exp(-(skid.age ?? 0) / 400));
      mesh.band(skid.points, Math.max(0.08, skid.width ?? 0.22), [0.04, 0.04, 0.035, alpha], 0.034);
    }
    this.skidMesh.upload(mesh.toArray());
  }

  // Flagger and police figures (models.js directorFigures) into the template groups. The night baton is part 2 and glows
  // through the brake flag, flashing at 1 Hz on simulation time like the lamps (resolveSignal), so a pause holds it.
  // Night for the baton: env.night > 0.5 [選擇].
  addDirectors(groups, view, env) {
    this.laneLines ??= new Map((this.scene?.map?.lanes ?? []).filter(lane => lane.centerline_m?.length >= 2).map(lane => [lane.id, lane.centerline_m]));
    const flashOn = ((view.timeNs ?? 0) / 1e9) % 1 < 0.5;
    for (const figure of directorFigures(view.directors, { night: env.night > 0.5, lanes: this.laneLines })) {
      if (!this.models.has(figure.template)) continue;
      let list = groups.get(figure.template);
      if (!list) groups.set(figure.template, list = []);
      list.push({ id: `director:${figure.id}`, type: "director", position_m: figure.position_m, yaw_rad: figure.yaw_rad,
        length_m: DIRECTOR_BOX.length_m, width_m: DIRECTOR_BOX.width_m, height_m: DIRECTOR_BOX.height_m, brake: figure.baton && flashOn });
    }
  }

  instanceBuffer(type, count) {
    let data = this.instanceData.get(type);
    if (!data || data.length < count * 16) {
      data = new Float32Array(Math.max(64, count * 2) * 16);
      this.instanceData.set(type, data);
    }
    return data;
  }

  writeInstance(data, index, agent, view, blink, shadow = false) {
    const o = index * 16;
    const position = agent.position_m;
    const rgb = this.rgb(this.agentColor(agent, view.colorMode, view.drivingFocus?.id));
    let flags = 0;
    if (agent.brake) flags |= 1;
    if (agent.id === view.selectedId) flags |= 2;
    if (agent.behavior === "collided" || agent.contact) flags |= 4;
    if (agent.dimmed) flags |= 8;
    if (agent._fade < 1) flags |= 16;
    const yaw = agent.yaw_rad ?? 0;
    let [x, y, z] = position;
    let length = agent.length_m, width = agent.width_m, height = agent.height_m ?? DEFAULT_HEIGHT[agent.type] ?? 1.5;
    let pitch = agent.pitch_rad ?? 0;
    // body_bounds_m (body frame: forward, left, up) replaces the nominal box: a deformed envelope, or a
    // struck pedestrian lying on the road. The envelope already includes crush, so no dent is applied on top.
    const bounds = agent.body_bounds_m;
    let envelope = false;
    if (bounds?.min && bounds?.max) {
      const size = bounds.max.map((value, axis) => value - bounds.min[axis]);
      const mid = bounds.max.map((value, axis) => (value + bounds.min[axis]) / 2);
      const c = Math.cos(yaw), s = Math.sin(yaw);
      if (agent.type === "pedestrian" && size[2] < 0.6 * height) {
        // Lying: rotate the upright figure nose-down so its height runs along the body's forward axis.
        x += c * (mid[0] - size[0] / 2) - s * mid[1];
        y += s * (mid[0] - size[0] / 2) + c * mid[1];
        z += mid[2];
        length = size[2]; width = size[1]; height = size[0]; pitch = -Math.PI / 2;
      } else if (agent.type !== "pedestrian") {
        x += c * mid[0] - s * mid[1];
        y += s * mid[0] + c * mid[1];
        z += bounds.min[2];
        [length, width, height] = size;
        envelope = true;
      }
    }
    data[o] = x;
    data[o + 1] = y;
    data[o + 2] = z + (shadow ? 0.05 : 0);
    data[o + 3] = yaw;
    data[o + 4] = shadow ? length * 1.02 : length;
    data[o + 5] = shadow ? width * 1.08 : width;
    data[o + 6] = height;
    data[o + 7] = pitch;
    data[o + 8] = rgb[0];
    data[o + 9] = rgb[1];
    data[o + 10] = rgb[2];
    data[o + 11] = flags;
    data[o + 12] = agent.roll_rad ?? 0;
    // Disabled vehicles show hazard lights (2 = both sides).
    data[o + 13] = agent.damage?.disabled ? 2 : agent.indicator === "left" ? -1 : agent.indicator === "right" ? 1 : 0;
    data[o + 14] = blink;
    data[o + 15] = shadow || envelope ? 0 : packDamage(agent.damage);
  }

  // Flashing states blink once per second from simulation time so replays and pauses stay consistent.
  // permissive_green lights the green lamp; its stop-line band is drawn dashed (go, but yield).
  resolveSignal(state, timeNs) {
    if (state !== "flashing_red" && state !== "flashing_yellow") return state;
    const on = ((timeNs ?? performance.now() * 1e6) / 1e9) % 1 < 0.5;
    return on ? (state === "flashing_red" ? "red" : "yellow") : "off";
  }

  // Rail crossing lamps: warning flashes red, occupied is steady red, recovery amber, open dark.
  resolveRail(phase, timeNs) {
    if (phase === "warning") return this.resolveSignal("flashing_red", timeNs);
    return { occupied: "red", recovery: "yellow" }[phase] ?? "off";
  }

  // One key for everything the state overlay draws; the overlay is rebuilt only when it changes.
  overlaySignature(view) {
    let text = `${this.sceneSerial}|`;
    for (const key in view.signals ?? {}) text += `${key}:${this.resolveSignal(view.signals[key]?.state, view.timeNs)};`;
    // A walk group in clearance flashes its green figure: rebuild on each flash.
    if (Object.values(view.signals ?? {}).some(signal => signal?.state === "yellow")) text += `f${pedestrianLamps("yellow", view.timeNs ?? performance.now() * 1e6).green ? 1 : 0}`;
    text += `|${(view.closedLaneIds ?? []).join(",")}|${(view.weather?.volumes ?? []).length}|${view.realismActive ? 1 : 0}`;
    for (const crossing of view.railCrossings ?? []) text += `|r${crossing.id}:${crossing.phase}:${this.resolveRail(crossing.phase, view.timeNs)}`;
    for (const section of view.singleLane ?? []) text += `|s${section.id}:${section.permitted_movement_id ?? ""}`;
    for (const state of view.laneStates ?? []) text += `|l${state.laneId}:${state.kind}:${state.center ? state.center.map(v => Math.round(v * 2)).join(",") : ""}`;
    for (const patch of view.surfacePatches ?? []) text += `|p${patch.id}:${patch.kind}:${patch.min_m}:${patch.max_m}`;
    text += `|z${(view.restrictionIds ?? []).join(",")}`;
    return text;
  }

  buildStateOverlays(view, opaque, transparent) {
    const signals = view.signals ?? {};
    for (const head of this.built.signalHeads) {
      const state = this.resolveSignal(signals[head.groupId]?.state ?? "unknown", view.timeNs);
      const forward = [Math.cos(head.yaw), Math.sin(head.yaw)];
      if (head.kind === "vehicle") {
        const face = [head.base[0] - forward[0] * 0.23, head.base[1] - forward[1] * 0.23];
        const permissive = state === "permissive_green";
        [["red", 5.35], ["yellow", 4.95], ["green", 4.55]].forEach(([lamp, z]) => {
          const on = state === lamp || (permissive && lamp === "green");
          opaque.box([face[0], face[1], head.base[2] + z], [0.06, 0.3, 0.3], head.yaw, on ? emissive(SIGNAL_RGB[lamp]) : color("#3a3f3c"));
        });
        if (head.line?.length >= 2 && state !== "unknown") {
          const rgb = SIGNAL_RGB[permissive ? "green" : state] ?? SIGNAL_RGB.unknown;
          transparent.band(head.line, 0.6, [...hexToRgb(rgb), 0.55], 0.06, permissive ? [0.5, 0.4] : null);
        }
      } else {
        // §231: the clearance interval ("yellow" for a walk group) is a flashing green figure (signal-lamps.js).
        const lamps = pedestrianLamps(state, view.timeNs ?? performance.now() * 1e6);
        [["red", 2.9], ["green", 2.62]].forEach(([lamp, z]) => {
          const on = lamps[lamp];
          for (const yaw of [0, Math.PI / 2]) {
            opaque.box([head.base[0], head.base[1], head.base[2] + z], [0.32, 0.32, 0.22], yaw,
              on ? emissive(SIGNAL_RGB[lamp]) : color("#3a3f3c"));
          }
        });
      }
    }

    for (const id of view.closedLaneIds ?? []) {
      const geometry = this.built.geometries.get(id);
      if (!geometry) continue;
      const { left, right } = offsetPolyline(geometry.center, geometry.width * 0.45, -geometry.width * 0.45);
      transparent.strip(left, right, [0.9, 0.3, 0.22, 0.35], 0.07);
      let travelled = 0;
      for (let i = 1; i < geometry.center.length && travelled < 48; i++) {
        const a = geometry.center[i - 1];
        const b = geometry.center[i];
        travelled += Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (i % 2) continue;
        opaque.box([b[0], b[1], b[2] + 0.38], [0.36, 0.36, 0.76], 0, color("#ea6a2a"));
        opaque.box([b[0], b[1], b[2] + 0.5], [0.38, 0.38, 0.12], 0, emissive("#f4f1e8"));
      }
    }

    // Rail crossings: arm raised when open, lowered across the lane otherwise; lamps by phase; the crossing
    // movement is tinted red while a train occupies it (trains carry no geometry, so the strip is their proxy).
    const railPhase = new Map((view.railCrossings ?? []).map(crossing => [crossing.id, crossing.phase]));
    for (const head of this.built.railHeads ?? []) {
      const phase = railPhase.get(head.crossingId) ?? "open";
      const lamp = this.resolveRail(phase, view.timeNs);
      const forward = [Math.cos(head.yaw), Math.sin(head.yaw)];
      const left = [-forward[1], forward[0]];
      for (const side of [-0.16, 0.16]) {
        const p = [head.base[0] + left[0] * side - forward[0] * 0.2, head.base[1] + left[1] * side - forward[1] * 0.2, head.base[2] + 2.45];
        opaque.box(p, [0.08, 0.22, 0.22], head.yaw, lamp === "off" ? color("#3a3f3c") : emissive(SIGNAL_RGB[lamp]));
      }
      const armLength = head.width + 0.4;
      if (phase === "open") {
        opaque.box([head.base[0], head.base[1], head.base[2] + 1.05 + armLength / 2], [0.1, 0.1, armLength], head.yaw, color("#e7e3d3"));
      } else {
        const mid = [head.base[0] + left[0] * armLength / 2, head.base[1] + left[1] * armLength / 2, head.base[2] + 1.05];
        opaque.box(mid, [0.1, armLength, 0.1], head.yaw, color("#e7e3d3"));
        for (let k = 1; k < 4; k++) {
          const t = k / 4;
          opaque.box([head.base[0] + left[0] * armLength * t, head.base[1] + left[1] * armLength * t, head.base[2] + 1.05],
            [0.11, armLength / 8, 0.11], head.yaw, color("#c8322a"));
        }
      }
      if (phase === "occupied") {
        const { left: l, right: r } = offsetPolyline(head.path, head.width * 0.5, -head.width * 0.5);
        transparent.strip(l, r, [0.9, 0.3, 0.22, 0.35], 0.07);
      }
    }

    // Single-lane yield bars: green for the movement allowed in, red for the one that must wait, amber when
    // nobody holds the permission (the neck may still be occupied).
    const permitted = new Map((view.singleLane ?? []).map(section => [section.id, section.permitted_movement_id]));
    for (const head of this.built.singleLaneHeads ?? []) {
      if (!permitted.has(head.sectionId)) continue;
      const allowed = permitted.get(head.sectionId);
      const rgb = allowed === head.movementId ? SIGNAL_RGB.green : allowed ? SIGNAL_RGB.red : "#e0b65a";
      transparent.band(head.line, 0.45, [...hexToRgb(rgb), 0.75], 0.07);
    }

    // Lane states: incident restrictions (amber), incident reports (dashed amber) and local blockages around
    // a wreck or loose object (amber, never red, so "blocked by a body" is not read as "closed by control").
    for (const state of view.laneStates ?? []) {
      const geometry = this.built.geometries.get(state.laneId);
      if (!geometry) continue;
      if (state.kind === "incident_restricted") {
        const { left, right } = offsetPolyline(geometry.center, geometry.width * 0.45, -geometry.width * 0.45);
        transparent.strip(left, right, [0.95, 0.7, 0.25, 0.33], 0.07);
      } else if (state.kind === "incident_reported") {
        transparent.band(geometry.center, geometry.width * 0.8, [0.95, 0.7, 0.25, 0.3], 0.07, [3, 3]);
      } else if (state.kind === "blocked" && state.center) {
        const s = nearestStation(geometry.center, state.center).s;
        const piece = slicePolyline(geometry.center, s - state.half, s + state.half);
        if (piece.length < 2) continue;
        const { left, right } = offsetPolyline(piece, geometry.width * 0.46, -geometry.width * 0.46);
        transparent.strip(left, right, [0.95, 0.6, 0.2, 0.34], 0.075);
        transparent.band(left, 0.14, [0.95, 0.6, 0.2, 0.9], 0.08, [1, 1]);
        transparent.band(right, 0.14, [0.95, 0.6, 0.2, 0.9], 0.08, [1, 1]);
      }
    }

    // Active work-zone markings: solid orange over the zone's shared edge.
    for (const id of view.restrictionIds ?? []) {
      const restriction = this.scene?.map?.lane_change_restrictions?.find(item => item.id === id);
      const edge = this.built.zoneEdges?.get(restriction?.zone_id ?? id);
      if (edge?.length >= 2) opaque.band(edge, 0.18, color("#f29a26"), 0.05);
    }

    // Surface contamination patches: a flat tinted footprint by kind with a dashed outline.
    for (const patch of view.surfacePatches ?? []) {
      const { min_m: min, max_m: max } = patch;
      if (!min || !max) continue;
      // On the road surface under the patch (bridges, ramps, hills), kept inside the patch's height range.
      const z = Math.max(min[2], Math.min(max[2], this.roadHeightAt((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2)));
      const corners = [[min[0], min[1], z], [max[0], min[1], z], [max[0], max[1], z], [min[0], max[1], z]];
      const rgba = patch.kind === "water" ? [0.3, 0.55, 0.85, 0.4] : patch.kind === "oil" ? [0.25, 0.18, 0.1, 0.6] : [0.6, 0.55, 0.45, 0.4];
      transparent.polygon(corners, rgba, 0.06);
      transparent.band([...corners, corners[0]], 0.14, [0.95, 0.7, 0.25, 0.85], 0.07, [1, 0.6]);
    }

    // In the realistic mode weather volumes show as actual fog and wet road, not as boxes.
    if (view.realismActive) return;
    // Footprint and outline only (weather-volume.js); shelters (tunnels, covered portals) are blue-grey.
    for (const volume of view.weather?.volumes ?? []) {
      const marks = weatherVolumeMarks(volume);
      if (!marks) continue;
      for (const fill of marks.fills) transparent.polygon(fill.points, fill.rgba, 0.05);
      for (const ring of marks.rings) transparent.band(ring.points, 0.12, ring.rgba, 0.06);
      for (const [from, to] of marks.posts) {
        transparent.box([from[0], from[1], (from[2] + to[2]) / 2], [0.12, 0.12, to[2] - from[2]], 0, marks.postRgba);
      }
    }
  }

  buildOverlays(view, opaque, transparent, selected) {
    if (view.drivingPath) {
      const { points, kind } = view.drivingPath;
      const dash = kind === "route" ? null : [2.1, 1.25];
      transparent.band(points, 0.9, emissive("#5bd8bd", 0.30), 0.077, dash);
      transparent.band(points, 0.23, emissive("#a2f7df", 0.94), 0.085, dash);
    }
    // Traffic-tool and info-view bands (lane colours, lane connections): [{ points, width, rgba, lift?, dash? }].
    for (const band of view.toolBands ?? []) transparent.band(band.points, band.width, band.rgba, band.lift ?? 0.14, band.dash ?? null);
    // Tow bars between a tow truck and the wreck it pulls (both move every frame).
    for (const [from, to] of view.tows ?? []) transparent.band([[from[0], from[1], from[2] + 0.55], [to[0], to[1], to[2] + 0.55]], 0.12, [0.85, 0.7, 0.2, 0.95], 0);
    // Driver lines of sight (observation.driver_visibility), shown with the guides: green visible, amber attenuated, red occluded.
    if (view.showGuides) for (const line of view.sightLines ?? []) transparent.band([line.from, line.to], 0.06, line.rgba, 0);
    for (const point of view.measurementPoints ?? []) {
      opaque.box(point.position, [0.22, 0.22, 0.22], 0, emissive(point.type === "lidar" ? "#3fe0d0" : "#b28cff"));
    }
    // Articulated pedestrians: shank and thigh (both legs as one), trunk with arms in the clothing colour, head.
    for (const agent of view.articulated ?? []) {
      const clothing = [...this.rgb(this.agentColor(agent, view.colorMode)), 1];
      for (const { name, from_m: from, to_m: to, radius_m: radius } of agent.segments) {
        if (name === "head") {
          opaque.limb(from, v3.lerp(from, to, 0.25), radius * 0.45, LIMB_COLORS.skin, radius * 0.45);
          opaque.limb(v3.lerp(from, to, 0.2), to, radius, LIMB_COLORS.skin, radius * 0.8);
        } else if (name === "trunk") opaque.limb(from, to, radius * 0.85, clothing, radius);
        else opaque.limb(from, to, radius * 1.15, LIMB_COLORS.legs, radius * (name === "shank" ? 1.1 : 1.2));
      }
    }

    const ring = (center, radius, rgba, width = 0.25, lift = 0.08) => {
      const points = Array.from({ length: 33 }, (_, k) => {
        const angle = k / 32 * Math.PI * 2;
        return [center[0] + Math.cos(angle) * radius, center[1] + Math.sin(angle) * radius, center[2] + lift];
      });
      transparent.band(points, width, rgba, 0);
    };

    // Maneuver rings only for nearby, fully drawn agents (bounded for very large scenes).
    const ringAgents = view.nearAgents ?? view.agents;
    for (let i = 0; i < ringAgents.length && i < 600; i++) {
      const agent = ringAgents[i];
      const state = agentState(agent);
      if (state === "swerve" || state === "yield" || state === "pass" || state === "lane_change") {
        ring(agent.position_m, Math.max(agent.length_m, agent.width_m) * 0.62 + 0.3, [...hexToRgb(STATE_COLORS[state]), 0.65], 0.18);
      }
    }
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 160);
    for (const marker of view.markers ?? []) {
      const fade = Math.max(0, 1 - marker.age / marker.life);
      const rgb = hexToRgb(marker.color ?? "#ff4b3a");
      ring(marker.position, 1.6 + marker.age * 1.2 + pulse * 0.4, [...rgb, 0.8 * fade], 0.32);
      if (marker.kind === "contact") {
        transparent.box([marker.position[0], marker.position[1], marker.position[2] + 3.2], [0.18, 0.18, 6], 0, [...rgb, 0.55 * fade]);
      }
    }
    if (selected && view.drivingFocus) {
      const [x, y, z] = selected.position_m;
      const length = selected.length_m / 2 + 0.38, width = selected.width_m / 2 + 0.34;
      const c = Math.cos(selected.yaw_rad), s = Math.sin(selected.yaw_rad);
      const outline = [[-length, -width], [length, -width], [length, width], [-length, width], [-length, -width]]
        .map(([forward, side]) => [x + forward * c - side * s, y + forward * s + side * c, z]);
      transparent.band(outline, 0.13, emissive(DRIVING_FOCUS, 0.95), 0.095);
    } else if (selected) {
      ring(selected.position_m, Math.max(selected.length_m, selected.width_m) * 0.7 + 0.6, [1, 0.74, 0.42, 0.9], 0.22, 0.1);
    }
  }

  pick(x, y, agents) {
    if (!this.viewProj) return null;
    let best = null;
    let bestDistance = 22;
    for (const agent of agents) {
      const height = (agent.height_m ?? DEFAULT_HEIGHT[agent.type] ?? 1.5) / 2;
      const point = projectPoint(this.viewProj, [agent.position_m[0], agent.position_m[1], agent.position_m[2] + height],
        this.viewSize.width, this.viewSize.height);
      if (!point) continue;
      const distance = Math.hypot(point[0] - x, point[1] - y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = agent.id;
      }
    }
    return best;
  }

  project(point) {
    if (!this.viewProj) return null;
    return projectPoint(this.viewProj, point, this.viewSize.width, this.viewSize.height);
  }

  // Meters per CSS pixel at the camera target (for the scale bar).
  metersPerPixel() {
    if (!this.viewProj) return null;
    const target = this.camera.mode === "orbit" || this.camera.mode === "top" ? this.camera.target : null;
    if (!target) return null;
    const a = this.project(target);
    const b = this.project([target[0] + 10, target[1], target[2]]);
    const c = this.project([target[0], target[1] + 10, target[2]]);
    if (!a || !b || !c) return null;
    const pixels = Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - a[0], c[1] - a[1]));
    return pixels > 0 ? 10 / pixels : null;
  }
}
