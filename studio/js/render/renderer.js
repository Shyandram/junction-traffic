// Draws one frame: static scene, instanced agents, signal lamps, overlays, trails and markers.
// Optional layers: weather (fog, wet/snow surfaces, rain/snow particles; both modes), real-world scenery
// (OSM buildings, land cover, water, rails, barriers, trees, lamps; both modes) and the realistic mode
// (sky, sun/moon, shadow map, procedural materials and roadside props, night lighting, tone mapping).
import { cameraObstacles } from "./camera-clear.js";
import { SurfaceTextures, surfaceRegion } from "./surface-textures.js";
import { driverHead } from "./driver-eye.js";
import { saddleNear, saddleSeat } from "./saddle.js";
import { cabinFrame, mirrorTurn, mirrorView, reflects, softwareDrawing, speedReading } from "./cockpit.js";
import { CockpitLayer, onScreen } from "./cockpit-gl.js";
import { attachWalls } from "./wall-textures.js";
import { uploadSteps } from "./upload-steps.js";
import { Camera } from "./camera.js";
import { SensorCamera } from "./sensor-camera.js";
import { suspensionWheelWellLayout } from "./car-wheel-wells.js";
import { indexDrivingMap, isDrivingView } from "./driving-view.js";
import { InstancedModel, LOC, LineMesh, MAX_BEACONS, MAX_HEADS, MAX_LAMPS, MAX_VOLUMES, Mesh, Programs, ShadowMap } from "./gl.js";
import { longitudinalCrushBounds, normalizedCrushContactSpans, normalizedHeightCrush, normalizedLocalizedCrush, permanentDeformationEnabled } from "../crush.js";
import { shapeFrontLoft, shapeFrontRecess, shapePermanentBody } from "./vehicle-body-shape.js";
import { bodyAsset, jointSegments, riderEntry, roadUnder } from "./body-pose.js";
import { MATERIAL, MeshBuilder, STRIDE, color, emissive, nearestStation, offsetPolyline, poseAlong, slicePolyline } from "./geometry.js";
import { globeLamp, lampLight, lampPaint, lampShown, roundLamp } from "./lamp-light.js";
import { hexToRgb, invert, lookAt, multiply, ortho, perspective, projectPoint, v3 } from "./math.js";
import { DEFAULT_HEIGHT, DIRECTOR_BOX, directorArms, TRAILER_BODY_MESH_FLOOR, TRAILER_AXLE_MESH_HALF_TRACK, TRAILER_AXLE_MESH_STATION, TRAILER_AXLE_MESH_RADIUS,
  addCurvedGuardrail, addGuardrailPost, buildDistanceTemplates, buildGlowTemplates, lampGlow, buildTemplates, directorFigures,
  bentPole, displayVariant, fitCarWheelWells, fitTractorDriveAxles, hasCarWheelWells, resolveTemplate, slipbaseUpperMesh, taperedPole, variantColor } from "./models.js";
import { seaMesh } from "./hillside.js";
import { belishaGlobe, buildSceneSteps } from "./scene-builder.js";
import { mappedPaint, roadOptions } from "./scene-options.js";
import { inTaiwan } from "./tw-signals.js";
import { agentClipped, clipHeightZ, cutawayMax, deckOpacities, isTopDown, onDeck } from "./overlap-view.js";
import { derivedWalkState } from "./derived-walks.js";
import { PEDESTRIAN_LAMPS, RAIL_LAMPS, addCountdown, addPedestrianFigure, addArrowLamp, addSignalLens, countdownSeconds, equipmentFrame, lampPoints, litLamps, pedestrianLamps, vehicleLamps } from "./signal-lamps.js";
import { weatherVolumeMarks } from "./weather-volume.js";
import { createEnvironment, updateEnvironment } from "./environment.js";
import { fitFootprints, ownBuildings } from "../scenery/footprints.js";
import { PropSystem, buildOccupancy, generateProps, sceneryProps } from "./props.js";
import { assumedLamps, lampColour } from "../scenery/assumed-lamps.js";
import { buildScenerySteps, NEAR_HOUSES_M, SEAT_HOUSES_M, VIEW_HOUSES } from "./scenery.js";
const HEAD_NEAR_M = 60;   // signal heads farther off are drawn in their simple version: a 30 cm lens is under 8 pixels across there
const DETAIL_FAR_M = 110, DETAIL_SHADOW_M = 60, DETAIL_BUDGET_MS = 6, DETAIL_AHEAD_M = 60; // how far the small parts of buildings are drawn, and cast shadows
import { StreetLayer, placeStreet, treeCrowns } from "./street-furniture.js";
import { sightlines } from "../scenery/canopy.js";
import { SignLayer } from "./signs.js";
import { ShopSignLayer } from "./shop-sign-layer.js";
import { LightMaps, glowSteps, shopSources } from "./lamp-shade.js";
import { Job, drain, frameBudget } from "./deferred.js";
import { shopSignSteps } from "../scenery/shop-signs.js";
import { createWalkerDisplay } from "./walker-display.js";
import { carPaint } from "./paint-mix.js";
import { meshBox, meshLamps, meshTemplate, selectedMesh, rigidPair, walkFrame, walkedDistance } from "./mesh-assets.js";
import { NearLevel } from "./near-level.js";
import { countryData } from "../countries/index.js";
import { countryOf } from "./signal-styles.js";
import { TWO_WHEELS, beaconBanks, blinkOn } from "../sources/vehicle-lights.js";
import { detachedWheelMask, segmentTargets } from "./mesh-v2.js";
import { WeatherParticles } from "./weather.js";
import { EffectsLayer } from "./effects.js";

// Light thrown by a warning lamp (linear): the lens colour, weak enough to colour only what is close.
const BEACON_LIGHT = { red: [0.9, 0.04, 0.02], blue: [0.03, 0.14, 0.95], amber: [0.85, 0.42, 0.02] };

const LIMB_COLORS = { skin: [0.86, 0.68, 0.52, 1], legs: [0.2, 0.23, 0.3, 1] };

export const TYPE_COLORS = {
  car: "#9cc3d6", motorcycle: "#f0a35e", bicycle: "#e8c85a", pedestrian: "#c7e3a6", heavy_vehicle: "#7fcdb0",
  bus: "#7fcdb0", articulated_vehicle: "#dccb73", obstacle: "#e8743b", generic: "#d9cdb4",
};
export const STATE_COLORS = {
  moving: "#a7b4ba", stopped: "#e0b65a", swerve: "#4fc3d9", yield: "#b08ae0", pass: "#6fd08c",
  collided: "#e5533d", parked: "#7d8589", lane_change: "#4fc3d9", physics: "#ff8a5c", held: "#ea6a2a",
};
const OBJECT_COLORS = { detached_component: "#3b3d3f", debris: "#e8743b", obstruction: "#d8473a", guardrail: "#aeb4b6", pole: "#a6a29a" };

function quaternionPose(q, center) {
  if (!Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite) ||
      !Array.isArray(center) || center.length !== 3 || !center.every(Number.isFinite)) return null;
  const length = Math.hypot(...q);
  return length > 0 ? { center, quaternion: q.map(value => value / length) } : null;
}

function releasedWheelPose(agent) {
  const motion = agent.type === "wheel_object" ? agent.wheel_motion : null;
  return motion ? quaternionPose(motion.orientation_wxyz, motion.center_m) : null;
}

function rotateByQuaternion([w, ...axis], vector) {
  const twice = v3.scale(v3.cross(axis, vector), 2);
  return v3.add(vector, v3.add(v3.scale(twice, w), v3.cross(axis, twice)));
}

function poleBendOffsets(pole, pose) {
  const fall = pole.pole_fall, bend = fall?.bend;
  const station = bend?.station_fraction;
  const vector = v => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  if (!pose || !(station > 0 && station < 1 && pole.height_m > 0) ||
      !vector(bend.position_m) || !vector(fall.tip_position_m)) return null;
  const [w, x, y, z] = pose.quaternion;
  const local = world => rotateByQuaternion([w, -x, -y, -z], v3.sub(world, pose.center)).slice(0, 2);
  return { station, hinge: local(bend.position_m), tip: local(fall.tip_position_m) };
}

function bentPoleOffset(pole, bend, local) {
  if (!bend) return local;
  const fraction = local[2] / pole.height_m;
  const upper = fraction > bend.station;
  const t = upper ? (fraction - bend.station) / (1 - bend.station) : fraction / bend.station;
  const start = upper ? bend.hinge : [0, 0];
  const end = upper ? bend.tip : bend.hinge;
  return [local[0] + start[0] + t * (end[0] - start[0]), local[1] + start[1] + t * (end[1] - start[1]), local[2]];
}

export function poleHousingInstances(pole) {
  if (!Array.isArray(pole.pole_housings)) return [];
  const pose = quaternionPose(pole.pole_orientation_wxyz, pole.position_m);
  if (!pose) return [];
  const bend = poleBendOffsets(pole, pose);
  return pole.pole_housings.flatMap(part => {
    const offset = part?.position_m, size = part?.size_m;
    if (!Array.isArray(offset) || offset.length !== 3 || !offset.every(Number.isFinite) ||
        !Array.isArray(size) || size.length !== 3 || !size.every(value => Number.isFinite(value) && value > 0)) return [];
    const center = v3.add(pose.center, rotateByQuaternion(pose.quaternion, bentPoleOffset(pole, bend, offset)));
    return [{ id: pole.id, type: "pole_housing", position_m: center, length_m: size[0], width_m: size[1], height_m: size[2],
      _fade: pole._fade, dimmed: pole.dimmed, rigidPose: { center, quaternion: pose.quaternion } }];
  });
}

export function poleTubeInstances(pole) {
  if (!Array.isArray(pole.pole_tubes)) return [];
  const pose = quaternionPose(pole.pole_orientation_wxyz, pole.position_m);
  if (!pose) return [];
  const bend = poleBendOffsets(pole, pose);
  const valid = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  return pole.pole_tubes.flatMap(part => {
    const { position_m: offset, axis_m: axis, diameter_m: diameter } = part ?? {};
    if (!valid(offset) || !valid(axis) || !(diameter > 0 && Number.isFinite(diameter))) return [];
    const state = bend ? v3.sub(bentPoleOffset(pole, bend, v3.add(offset, v3.scale(axis, 0.5))),
      bentPoleOffset(pole, bend, v3.add(offset, v3.scale(axis, -0.5)))) : axis;
    const worldAxis = rotateByQuaternion(pose.quaternion, state);
    const length = Math.hypot(...worldAxis);
    if (!(length > 0 && Number.isFinite(length))) return [];
    const [x, y, z] = worldAxis.map(value => value / length);
    const center = v3.add(pose.center, rotateByQuaternion(pose.quaternion, bentPoleOffset(pole, bend, offset)));
    const upright = [1 + z, -y, x, 0];
    const rigidPose = quaternionPose(Math.hypot(...upright) > 1e-10 ? upright : [0, 1, 0, 0], center);
    return [{ id: pole.id, type: "pole_tube", position_m: center, length_m: diameter, width_m: diameter, height_m: length,
      axis_m: worldAxis, _fade: pole._fade, dimmed: pole.dimmed, rigidPose }];
  });
}

export function poleSlipbaseInstance(pole) {
  const plate = pole.pole_slipbase;
  if (!plate) return null;
  const { top_center_m: top, size_m: size, ground_z_m: ground, yaw_rad: yaw } = plate;
  if (!Array.isArray(top) || top.length !== 3 || !top.every(Number.isFinite) ||
      !Array.isArray(size) || size.length !== 2 || !size.every(value => value > 0 && Number.isFinite(value)) ||
      !Number.isFinite(ground) || !Number.isFinite(yaw)) return null;
  const height = top[2] - ground;
  if (!(height > 0 && Number.isFinite(height))) return null;
  return { id: pole.id, type: "pole_slipbase", position_m: [top[0], top[1], ground], yaw_rad: yaw,
    length_m: size[0], width_m: size[1], height_m: height, dimmed: pole.dimmed };
}

export function poleSlipbaseUpperInstance(pole) {
  const plate = pole.pole_slipbase_upper_plate;
  if (!plate) return null;
  const pose = quaternionPose(pole.pole_orientation_wxyz, pole.position_m);
  const { rim_xy_m: rim, size_m: size } = plate;
  if (!pose || !Array.isArray(size) || size.length !== 3 || !size.every(value => value > 0 && Number.isFinite(value)) ||
      !Array.isArray(rim) || rim.length < 4 || !rim.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite))) return null;
  const [length_m, width_m, height_m] = size;
  const center = v3.add(pose.center, rotateByQuaternion(pose.quaternion,
    bentPoleOffset(pole, poleBendOffsets(pole, pose), [0, 0, height_m / 2])));
  return { id: pole.id, type: "pole_slipbase_upper_plate", position_m: center, length_m, width_m, height_m, rim_xy_m: rim,
    dimmed: pole.dimmed, rigidPose: { center, quaternion: pose.quaternion } };
}

export function slipbaseBoltInstances(pole, lower, upper) {
  const bolts = pole.pole_slipbase_clamps?.bolts;
  if (!lower || !upper || !Array.isArray(bolts)) return [];
  const q = upper.rigidPose.quaternion;
  const up = rotateByQuaternion(q, [0, 0, 1]);
  if (up[2] < 0.2) return [];
  const top = v3.add(upper.position_m, v3.scale(up, upper.height_m / 2));
  const c = Math.cos(lower.yaw_rad), s = Math.sin(lower.yaw_rad);
  const washer = 0.115 * Math.min(upper.length_m, upper.width_m);
  return bolts.flatMap(bolt => {
    const offset = bolt?.position_xy_m;
    if (Number.isFinite(bolt?.exit_s) || !Array.isArray(offset) || offset.length !== 2 || !offset.every(Number.isFinite)) return [];
    const [x, y] = offset;
    const horizontal = [lower.position_m[0] + c * x - s * y, lower.position_m[1] + s * x + c * y];
    const z = top[2] - (up[0] * (horizontal[0] - top[0]) + up[1] * (horizontal[1] - top[1])) / up[2];
    return [{ id: pole.id, type: "pole_slipbase_bolt", position_m: [...horizontal, z], yaw_rad: lower.yaw_rad,
      length_m: washer, width_m: washer, height_m: washer * 0.6, dimmed: pole.dimmed }];
  });
}

const wheelModel = wheel => wheel.spin_angle_rad === undefined ? "mounted_wheel" : "spinning_wheel";

export function suspensionWheelInstances(agent) {
  const geometry = agent.suspension_geometry;
  if (!geometry) return null;
  const positive = value => Number.isFinite(value) && value > 0;
  const vector = value => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  if (!positive(geometry.wheel_diameter_m) || !positive(geometry.wheel_width_m) ||
      !vector(geometry.body_pivot_m) || !Array.isArray(geometry.wheels) || geometry.wheels.length !== 4 ||
      !geometry.wheels.every(wheel => wheel === null || (vector(wheel?.offset_m) && Number.isFinite(wheel.yaw_offset_rad)))) return null;

  const [x, y, z] = agent.position_m;
  const yaw = agent.yaw_rad ?? 0;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const rim = geometry.wheel_rim_radius_m;
  const parts = [], detached = detachedWheelMask(agent);
  for (const [corner, wheel] of geometry.wheels.entries()) {
    if (!wheel || (detached & (1 << corner))) continue;
    const [forward, left, lift] = wheel.offset_m;
    const compression = wheel.tyre_compression_m;
    const patch = wheel.beam_tread_patch;
    parts.push({
      id: agent.id, type: "mounted_wheel", _fade: agent._fade, dimmed: agent.dimmed,
      position_m: [x + forward * c - left * s, y + forward * s + left * c, z + lift],
      yaw_rad: yaw + wheel.yaw_offset_rad, length_m: geometry.wheel_diameter_m,
      width_m: geometry.wheel_width_m, height_m: geometry.wheel_diameter_m,
      ...(positive(compression) && compression < geometry.wheel_diameter_m / 2 ? { tyre_compression_m: compression } : {}),
      ...(positive(rim) && rim < geometry.wheel_diameter_m / 2 ? { wheel_rim_radius_m: rim } : {}),
      ...(patch && vector(patch.normal) && Math.abs(Math.hypot(...patch.normal) - 1) < 1e-4 &&
        positive(patch.compression_m) && Number.isFinite(patch.plane_m) ? { beam_tread_patch: patch } : {}),
      ...(Number.isFinite(wheel.spin_angle_rad) ? { spin_angle_rad: wheel.spin_angle_rad } : {}),
    });
  }
  return parts;
}

function poleMidpoint(pole) {
  if (pole.pole_fall?.bend) {
    const pose = quaternionPose(pole.pole_orientation_wxyz, pole.position_m);
    const bend = poleBendOffsets(pole, pose);
    if (bend) return v3.add(pose.center, rotateByQuaternion(pose.quaternion, bentPoleOffset(pole, bend, [0, 0, pole.height_m / 2])));
  }
  const [x, y, z] = pole.position_m;
  const half = (pole.height_m ?? 1.5) / 2;
  const tilt = -(pole.pitch_rad ?? 0), yaw = pole.yaw_rad ?? 0;
  const run = half * Math.sin(tilt);
  return [x + run * Math.cos(yaw), y + run * Math.sin(yaw), z + half * Math.cos(tilt)];
}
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
const LAMP_MIN_PX = 5;   // [假設] a lit signal lamp is at least this many CSS pixels across on screen
const SIGNAL_RGB = { green: "#46e07a", yellow: "#ffcc4d", red: "#ff4b3a", off: "#3a3f3c", unknown: "#59605c" };
// Crush depth quantisation for agent.damage (4 bits per zone): 0..15 steps of 5 cm, i.e. up to 0.75 m.
export const DAMAGE_STEP = 0.05;
const TOWN_GLOW = 0.022;
const VEHICLES = new Set(["car", "motorcycle", "heavy_vehicle", "bus", "articulated_vehicle", "generic"]);
const SHADOW = { high: { size: 2048, radius: 520 }, balanced: { size: 1536, radius: 360 }, auto: { size: 2048, radius: 420 } };
const LOD_SCALE = { high: 1.4, balanced: 1.0, auto: 1.0, fast: 0.6 };

// Where a jointed body's contact shadow and rings lie: on the road under it (the core's row says where), as
// long and wide as the joints reach.
export function bodyFootprint(agent) {
  // While it is still going over from the seat or the step (handover), the shadow goes over with it.
  const { prior, alpha } = agent.handover ?? {};
  const points = agent.joints.map(joint => prior ? joint.position_m.map((value, axis) => prior.position_m[axis] + (value - prior.position_m[axis]) * alpha) : joint.position_m);
  const along = axis => points.map(point => point[axis]), x = along(0), y = along(1);
  return { ...agent, position_m: [(Math.min(...x) + Math.max(...x)) / 2, (Math.min(...y) + Math.max(...y)) / 2, roadUnder(agent) ?? Math.max(0, Math.min(...along(2)) - 0.1)], yaw_rad: 0, pitch_rad: 0, roll_rad: 0,
    body_bounds_m: undefined, length_m: Math.max(...x) - Math.min(...x) + 0.2, width_m: Math.max(...y) - Math.min(...y) + 0.2 };
}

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

// Projected length above which a mesh shows its finest level.
const MESH_DETAIL_PIXELS = 90;
// Projected length above which a version 2 mesh shows its textured near level (about 20 m for a car, 10 m for a person).
const NEAR_PIXELS = { vehicle: 200, scooter: 90, pedestrian: 22 };
// The height the built-in director figure is drawn to, so that its flag stays in the posed hand.
const DIRECTOR_HEIGHT_M = 1.75;

const MAX_CRUSH_M = { front: 0.9, rear: 0.8, left: 0.45, right: 0.45 };

function packDamage(damage) {
  if (!damage) return 0;
  const q = value => Math.max(0, Math.min(15, Math.round((Number.isFinite(value) ? value : 0) / DAMAGE_STEP)));
  // Dents are drawn from crush_m (metres; the sandbox fills it too). Core records without crush_m only carry
  // zone ratios (0–1); those are scaled by a passenger car's maximum crush (physics/damage.js), never read as metres.
  const depth = zone => damage.crush_m ? damage.crush_m[zone] ?? 0 : (damage[zone] ?? 0) * MAX_CRUSH_M[zone];
  return q(depth("front")) | q(depth("rear")) << 4 | q(depth("left")) << 8 | q(depth("right")) << 12;
}

// What a mirror's picture reaches, and how much of the main view's level of detail its trees are drawn with. [assumption]
const SEA_M = 60000, MIRROR_LAND_M = 4000, SEA_DEPTH = 1 - 1e-6; // how far the sea is drawn, and hills in a mirror
const MIRROR_FAR_M = 120, MIRROR_LOD = 0.5, MIRROR_CLEAR_M = 0.07;
const speedOf = agent => agent.speed ?? (agent.velocity_mps ? Math.hypot(agent.velocity_mps[0], agent.velocity_mps[1]) : undefined);

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error("此瀏覽器不支援 WebGL2，無法顯示 3D 畫面。");
    this.gl = gl;
    this.programs = new Programs(gl);
    this.camera = new Camera();
    this.groundMesh = new Mesh(gl, this.programs);
    this.sea = new Mesh(gl, this.programs);     // of a place whose land is drawn
    this.staticMesh = new Mesh(gl, this.programs);
    this.farHeads = new Mesh(gl, this.programs);
    this.transparentMesh = new Mesh(gl, this.programs);
    this.guideMesh = new Mesh(gl, this.programs);
    this.plainMesh = new Mesh(gl, this.programs);
    this.overlayOpaque = new Mesh(gl, this.programs, true);
    this.lampMesh = new Mesh(gl, this.programs, true);
    this.overlayTransparent = new Mesh(gl, this.programs, true);
    this.dynamicOpaque = new Mesh(gl, this.programs, true);
    this.dynamicTransparent = new Mesh(gl, this.programs, true);
    this.skidMesh = new Mesh(gl, this.programs, true);
    this.realStatic = new Mesh(gl, this.programs);
    this.farGround = new Mesh(gl, this.programs);
    this.sceneryGround = new Mesh(gl, this.programs);
    this.sceneryFlat = new Mesh(gl, this.programs);
    this.scenerySolids = new Mesh(gl, this.programs);
    this.sceneryStreet = new Mesh(gl, this.programs); // inferred ground floors, made once the shop signs are placed
    this.detailChunks = [];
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
    this.proxyModels = new Map();
    this.proxyGlowViews = new Map();
    this.bodyTemplates = new Map();
    this.carWheelLayouts = new Map();
    this.bodyGlows = new Map();
    this.rgbCache = new Map();
    this.quality = "auto";
    this.resolutionScale = 1;
    this.frameMs = 0;
    this.stats = { agents: 0, drawn: 0, proxies: 0, culled: 0, awaited: 0, scale: 1 };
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
    this.street = new StreetLayer(gl, this.programs); // mapped trees and furniture
    this.signs = new SignLayer(gl); // traffic signs of real places
    this.shopSigns = new ShopSignLayer(gl); // shop signs of Taiwanese streets
    this.lightMaps = new LightMaps(gl); // walls in the way of lamps, and the light of shops
    this.scenery = null;
    this.scenerySerial = 0;
    this.sceneryBuiltKey = null;
    this.buildingDetails = true; // inferred parts of buildings (scenery/building-front.js), the layer switch
    this.sceneryCounts = null;
    this.occupancy = null;
    this.lampData = new Float32Array(MAX_LAMPS * 4);
    this.lampDistance = new Float64Array(MAX_LAMPS);
    this.lampCount = 0;
    this.beaconData = new Float32Array(MAX_BEACONS * 4);
    this.beaconColors = new Float32Array(MAX_BEACONS * 3);
    this.beaconCount = 0;
    this.headData = new Float32Array(MAX_HEADS * 4);
    this.headRise = new Float32Array(MAX_HEADS);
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
    for (const key of this.bodyTemplates.keys()) {
      this.instanceData.delete(key);
      this.instanceData.delete(`fade:${key}`);
    }
    this.bodyTemplates.clear();
    this.bodyGlows.clear();
    for (const model of this.models.values()) model.dispose?.();
    this.shadowModel?.dispose?.();
    this.models = new Map(Object.entries(templates).filter(([key]) => key !== "shadow")
      .map(([key, data]) => [key, new InstancedModel(this.gl, this.programs, data)]));
    this.glowViews = new Map();
    for (const [type, model] of this.models) {
      const glow = this.glowTemplates[type];
      if (glow) this.glowViews.set(type, model.shareInstances(glow));
    }
    this.shadowModel = new InstancedModel(this.gl, this.programs, templates.shadow);
    if (!this.proxyModels.size) {
      for (const [type, data] of Object.entries(buildDistanceTemplates())) {
        const model = new InstancedModel(this.gl, this.programs, data);
        this.proxyModels.set(type, model);
        const glow = this.glowTemplates[type];
        if (glow) this.proxyGlowViews.set(type, model.shareInstances(glow));
      }
    }
  }

  // Quality: "auto" adapts resolution and detail to the measured frame time; "high", "balanced", "fast" are fixed.
  setQuality(quality) {
    this.quality = quality;
    if (quality === "high") this.resolutionScale = 1;
    else if (quality === "balanced") this.resolutionScale = 0.85;
    else if (quality === "fast") this.resolutionScale = 0.6;
  }

  adapt(frameMs) {
    // One very long frame is a stall (a place loading, a hidden window), not what drawing costs; two in a row are.
    const lone = frameMs > 500 && !this.stalled;
    this.stalled = frameMs > 500;
    if (lone) return;
    this.frameMs = this.frameMs ? this.frameMs * 0.92 + frameMs * 0.08 : frameMs;
    if (this.quality !== "auto") return;
    const now = performance.now();
    if (now - (this.lastAdapt ?? 0) < 700) return;
    this.lastAdapt = now;
    if (this.frameMs > 24 && this.resolutionScale > 0.5) {
      // A step up that had to be taken back: wait twice as long before the next one.
      if (now - (this.raisedAt ?? -Infinity) < 5000) this.holdMs = Math.min(160_000, (this.holdMs ?? 5000) * 2);
      this.loweredAt = now;
      this.resolutionScale = Math.max(0.5, this.resolutionScale - 0.1);
    }
    else if (this.frameMs < 18 && this.resolutionScale < 1 && now - (this.loweredAt ?? -Infinity) > (this.holdMs ?? 0)) {
      this.raisedAt = now;
      this.resolutionScale = Math.min(1, this.resolutionScale + 0.05);
    }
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
      this.surfaces ??= new SurfaceTextures(this.gl);
      this.surfaces.region = surfaceRegion(this.scene?.map);
      this.surfaces.load();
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
    this.look = undefined;
    this.scenery = scenery ?? null;
    this.scenerySerial++;
    // Mapped crossings and roads mapped without lane lines decide what is painted on the road: the roads are built again with them.
    // Taiwanese signal posts stand clear of the buildings too.
    if (this.making || this.built && ((this.scenery?.elevation ? this.scenery : null) !== (this.builtOn ?? null) || mappedPaint(this.scenery).some((list, i) => list !== this.mappedPaint[i])
      || ownBuildings(this.scenery?.buildings ?? null) !== this.builtAround && inTaiwan(this.scene.map)
      // Piers stand clear of the tracks, and the ground stays closed under them.
      || this.scenery?.railways?.length && this.scene.map?.lanes?.some(lane => lane.road_class === "bridge" || lane.road_class === "tunnel")
      // and a way through a building is not lined as a tunnel.
      || this.scenery?.passages?.length && this.scene.map?.lanes?.some(lane => lane.road_class === "tunnel"))) this.setScene(this.scene, this.sceneOptions);
    if (this.built) this.buildSceneryLayer();
    if (this.built) this.updateSigns();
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
      const glow = this.bodyGlows.get(type) ?? this.glowTemplates[type];
      if (glow) this.fadeGlowViews.set(type, model.shareInstances(glow));
    }
    return model;
  }

  // Compiled third-party meshes (mesh-assets.js) for the realistic view; null keeps the built-in templates.
  setMeshAssets(store) {
    this.meshAssets = store?.entries?.length ? store : null;
    this.near?.dispose();
    this.near = new NearLevel(this.gl, LOC, lampGlow, InstancedModel.prototype.shareInstances, this.walked ??= new Map(), this.meshAssets);
  }

  // The loaded mesh standing for an agent, or null (still loading: meshAwaited; could not be had: the template draws it).
  // Both halves of an articulated vehicle as [{ mesh, part }], or null while either is missing.
  meshPair(agent) {
    const rigid = agent.articulation;
    // A tandem axle or sprung body has its own geometry. Keep the recorded stations in that case.
    if (rigid && (rigid.tractor.drive_axles?.length > 1 || rigid.trailer.tandem_axles?.length ||
      [rigid.tractor.roll_axis_height_m, rigid.trailer.roll_axis_height_m].some(Number.isFinite))) return null;
    const parts = rigidPair(agent);
    if (!parts) return null;
    const meshes = parts.map(part => this.meshFor(part));   // both asked for, so that both load
    return meshes.every(Boolean) ? parts.map((part, i) => ({ mesh: meshes[i], part })) : null;
  }

  // Where the first-person view looks from: the head of the seated driver of the vehicle's own mesh (the tractor's, for a
  // semi-trailer). Null without one, and the camera places the eye by type.
  driverSeat(agent) {
    if (!this.meshReplay || !this.meshAssets || !(this.realism && this.programs.realism) || agent.suspension_geometry) return null;
    const pair = this.meshPair(agent);
    const { mesh, part } = pair?.[0] ?? { mesh: this.meshFor(agent), part: agent };
    // A motorcycle's rider is part of its mesh: the eye is where his were, and the picture taller than from a car seat.
    const saddle = (agent.type === "motorcycle" || mesh?.saddleEye) && mesh?.near ? saddleSeat(mesh) : null;
    const head = saddle?.eye ?? (mesh?.near && driverHead(mesh));
    if (!head) return null;
    const [x, y, z] = head;
    // NearLevel reflects the cabin before applying damage in road coordinates.
    const eye = [x, !saddle && this.leftTraffic && !mesh.rightHand ? -Math.abs(y) : y, z];
    const seat = saddle ?? (mesh.driverEye ? { gaze: -0.13 } : {});
    const box = meshBox(mesh, part);
    if (part.body_bounds_m || part.damage) {
      // Camera setup precedes the near pass. Pack this single driver's pose with
      // the same code as its later GPU instance. Lamp and colour lanes are unused.
      const data = new Float32Array(16);
      this.writeInstance(data, 0, { ...part, ...box }, { colorMode:"natural", timeNs:0 });
      const frame = cabinFrame(mesh.size_m, data);
      return { ...seat, body:{ ...part, ...frame.body }, eye:frame.local(eye) };
    }
    const scale = box.length_m / mesh.size_m[0];
    return { ...seat, body:part, eye:eye.map(v => v * scale) };
  }

  // Whether the watched vehicle's own mesh is drawn from its near level, where its windows and driver can be left out.
  hasCab(agent) {
    if (!(this.realism && this.programs.realism) || !this.meshReplay || agent.suspension_geometry) return false;
    return Boolean(this.meshPair(agent) ?? this.meshFor(agent)?.near);
  }

  // One mesh instance: its textured near level close by, else a far level in the ordinary batches.
  addMesh(mesh, agent, pixels, groups) {
    if (mesh.extra) this.addMesh(mesh.extra, agent, pixels, groups);
    const placed = { ...agent, ...meshBox(mesh, agent) };
    if (mesh.near && pixels > NEAR_PIXELS[mesh.kind]) { this.near.add(mesh, placed); return; }
    const name = this.meshModel(mesh, pixels > MESH_DETAIL_PIXELS ? 0 : 1, mesh.frames - 1);
    let list = groups.get(name);
    if (!list) groups.set(name, list = []);
    list.push(placed);
  }

  meshFor(agent, riderless = false) {
    if (!this.meshAssets) return null;
    const entry = selectedMesh(this.meshAssets, agent, riderless, this.country), rider = riderEntry(this.meshAssets.entries, entry);
    // A ridden motorcycle's rider and bare machine load with it, to be there the moment he is thrown.
    if (rider) { this.meshAssets.ready(rider); this.meshAssets.ready(selectedMesh(this.meshAssets, agent, true, this.country)); }
    return this.meshAssets.ready(entry);
  }

  // Asks for the meshes of the vehicles about to be shown, before their scene is set. -> whether none is still on its way
  wantMeshes(scene, agents) {
    const store = this.meshAssets;
    if (!(this.realism && store)) return true;
    const country = countryOf(scene?.map);
    let waiting = false;
    for (const part of agents.flatMap(agent => rigidPair(agent) ?? [agent])) {
      const entry = selectedMesh(store, part, !!(part.parked || part.rider_separated), country);
      const ridden = part.rider_separated ? selectedMesh(store, part, false, country) : entry;
      const rider = riderEntry(store.entries, ridden);
      const needed = rider ? [entry, rider, selectedMesh(store, part, true, country)] : [entry];
      for (const mesh of needed) if (mesh && !store.ready(mesh) && store.awaited(mesh)) waiting = true;
    }
    return !waiting;
  }

  // The mesh that will stand for an agent is still loading: nothing is drawn for a moment rather than a plain template.
  meshAwaited(agent, riderless = false) {
    const store = this.meshAssets;
    if (!store) return false;
    return (rigidPair(agent) ?? [agent]).some(part => store.awaited(selectedMesh(store, part, riderless, this.country)));
  }

  // Template name of one mesh level and frame; its GPU model is made on first use (setTier drops it with the others).
  meshModel(asset, level, frame) {
    const name = `mesh:${asset.key}:${level}:${frame}`;
    if (!this.models.has(name)) {
      this.templates[name] = meshTemplate(asset, level, frame);
      const model = new InstancedModel(this.gl, this.programs, this.templates[name]);
      this.models.set(name, model);
      if (asset.kind !== "pedestrian" && asset.kind !== "rider") {
        this.glowTemplates[name] ??= lampGlow(meshLamps(asset));
        this.glowViews.set(name, model.shareInstances(this.glowTemplates[name]));
      }
    }
    return name;
  }

  taperedPoleTemplate(agent) {
    const ratio = agent.tip_diameter_m / agent.width_m;
    if (!(ratio > 0 && ratio <= 1)) return null;
    // Keep the number of cached meshes bounded while preserving the USBLM diameter ratio exactly.
    const percent = Math.max(1, Math.round(ratio * 100));
    const name = `pole:${percent}`;
    if (!this.models.has(name)) {
      const geometry = taperedPole(percent / 100);
      this.templates[name] = geometry;
      this.models.set(name, new InstancedModel(this.gl, this.programs, geometry));
    }
    return name;
  }

  bentPoleTemplate(pole) {
    const pose = quaternionPose(pole.pole_orientation_wxyz, pole.position_m);
    const bend = poleBendOffsets(pole, pose);
    if (!bend || !(pole.length_m > 0 && pole.width_m > 0)) return null;
    const ratio = pole.tip_diameter_m > 0 ? pole.tip_diameter_m / pole.width_m : 1;
    const normalized = p => [p[0] / pole.length_m, p[1] / pole.width_m].map(value => Math.round(value * 1000) / 1000);
    const hinge = normalized(bend.hinge), tip = normalized(bend.tip);
    const key = `pole-bend:${[ratio, bend.station, ...hinge, ...tip].join(",")}`;
    if (!this.models.has(key)) {
      const mesh = bentPole(ratio, bend.station, hinge, tip);
      this.templates[key] = mesh;
      this.models.set(key, new InstancedModel(this.gl, this.programs, mesh));
      this.bodyTemplates.set(key, { name: key, permanent: false });
    }
    const center = v3.add(pose.center, rotateByQuaternion(pose.quaternion, [0, 0, pole.height_m / 2]));
    return { key, rigidPose: { center, quaternion: pose.quaternion } };
  }

  slipbaseUpperTemplate(plate) {
    const key = `upper-plate:${JSON.stringify([plate.length_m, plate.width_m, plate.rim_xy_m])}`;
    if (!this.models.has(key)) {
      const mesh = slipbaseUpperMesh(plate.rim_xy_m, plate.length_m, plate.width_m);
      this.templates[key] = mesh;
      this.models.set(key, new InstancedModel(this.gl, this.programs, mesh));
      this.bodyTemplates.set(key, { name: key });
    }
    return key;
  }

  // Both passes must agree on the poses, including physics replays with separately moving axles.
  articulatedInstances(agent) {
    const { tractor, trailer } = agent.articulation;
    const tractorPart = Number.isFinite(tractor.suspension_heave_m)
      ? { ...tractor, pitch_axis_height_m: trailer.roll_axis_height_m } : tractor;
    const sprungRoll = Number.isFinite(tractor.roll_axis_height_m) && tractor.height_m > 0 && tractor.length_m > 0;
    const tractorTemplate = this.tractorTemplate(tractor, sprungRoll ? "body" : undefined);
    const parts = [[tractorTemplate, tractorPart]];
    if (sprungRoll) {
      const [dx, dy] = agent.articulation.road_plane?.gradient_xy ?? [0, 0];
      const pitch = Math.atan(dx * Math.cos(tractor.yaw_rad) + dy * Math.sin(tractor.yaw_rad));
      const axles = { ...tractor, roll_rad: tractor.road_bank_rad ?? 0, pitch_rad: pitch,
        roll_axis_height_m: undefined, suspension_heave_m: undefined };
      parts.push([this.tractorTemplate(tractor, "axles"), axles]);
    }
    if (Number.isFinite(trailer.roll_axis_height_m)) {
      const bodyPart = { ...trailer };
      const axles = { ...trailer, roll_rad: trailer.axle_roll_rad ?? 0,
          roll_axis_height_m: Number.isFinite(trailer.axle_roll_rad) ? 0 : undefined,
          roll_axis_offset_m: trailer.axle_roll_offset_m };
      if (trailer.pitch_pivot_m) {
        axles.axle_mesh_offset_m = trailer.pitch_pivot_m[0] - TRAILER_AXLE_MESH_STATION * trailer.length_m;
      }
      if (Number.isFinite(trailer.axle_track_m)) {
        axles.width_m = trailer.axle_track_m / (2 * TRAILER_AXLE_MESH_HALF_TRACK);
      }
      if (Number.isFinite(trailer.axle_track_m) && Number.isFinite(trailer.collision_floor_m) && trailer.roll_axis_offset_m?.length === 2) {
        bodyPart.height_m = (trailer.height_m - trailer.collision_floor_m) / (1 - TRAILER_BODY_MESH_FLOOR);
        const base = trailer.collision_floor_m - bodyPart.height_m * TRAILER_BODY_MESH_FLOOR;
        const [lateral, vertical] = trailer.roll_axis_offset_m;
        bodyPart.roll_axis_offset_m = [lateral - base * Math.sin(trailer.roll_rad), vertical + base * Math.cos(trailer.roll_rad)];
      }
      parts.push(["trailer_body", bodyPart]);
      if (trailer.tandem_axles?.length === 2) {
        for (const axle of trailer.tandem_axles) {
          const radiusScale = axle.tyre_loaded_radius_m > 0 ? axle.tyre_loaded_radius_m / TRAILER_AXLE_MESH_RADIUS : 1;
          const placement = { ...axles, length_m: 1, height_m: radiusScale, axle_mesh_offset_m: axle.offset_m,
            roll_rad: axle.axle_roll_rad ?? axles.roll_rad,
            suspension_heave_m: axle.suspension_offset_m, axle_elevation_m: axle.axle_elevation_m };
          if (axle.tread_offsets_m?.length === 2 && Number.isFinite(axle.axle_elevation_m)) {
            parts.push(["trailer_axle_beam", placement]);
            for (const [i, side] of [1, -1].entries()) {
              parts.push(["trailer_axle_wheel", { ...placement, length_m: radiusScale, axle_wheel_side: side, tread_offset_m: axle.tread_offsets_m[i] }]);
            }
          } else parts.push(["trailer_axle", placement]);
        }
      } else {
        parts.push(["trailer_axles", axles]);
      }
    } else {
      parts.push(["trailer_unit", trailer]);
    }
    return parts.map(([type, part]) => [type, { ...agent, ...part, lampSourceId: agent.id, damage: type === tractorTemplate ? agent.damage : undefined }]);
  }

  tractorTemplate(tractor, section) {
    const aspect = tractor.length_m / tractor.height_m;
    if (!(aspect > 0 && Number.isFinite(aspect))) return "tractor_unit";
    const [front, rear] = tractor.drive_axles?.map(axle => axle.offset_m / tractor.length_m) ?? [];
    const stations = rear >= -0.5 && rear < front && front <= 0.5 ? [rear, front] : undefined;
    if (!stations && !section) return "tractor_unit";
    const key = `tractor:${stations?.join(":") ?? "standard"}:${aspect}:${section ?? "whole"}`;
    if (!this.bodyTemplates.has(key)) {
      const mesh = fitTractorDriveAxles(this.tier, stations, aspect, section);
      this.templates[key] = mesh;
      this.models.set(key, new InstancedModel(this.gl, this.programs, mesh));
      this.bodyTemplates.set(key, { name: key, permanent: false });
    }
    return key;
  }

  // Reuse the recorded geometry in rear views, even when the main camera culls the vehicle.
  bodyInstances(agent, base, mesh) {
    const pole = agent.type === "pole";
    const wheels = suspensionWheelInstances(agent);
    const shaped = pole ? null : this.bodyShapeTemplate(agent, base, wheels !== null);
    const bent = pole ? this.bentPoleTemplate(agent) : null;
    const custom = pole ? bent?.key ?? this.taperedPoleTemplate(agent) : shaped?.name;
    let instance = bent ? { ...agent, rigidPose: bent.rigidPose } : shaped?.permanent ? { ...agent, nativeBodyMesh: true }
      : mesh ? { ...agent, ...meshBox(mesh, agent) } : agent;
    if (wheels !== null) {
      instance = { ...instance, nativeSuspensionPivot: agent.suspension_geometry.body_pivot_m };
    }
    return { custom, instance, wheels };
  }

  bodyShapeTemplate(agent, base, mountedWheels) {
    if (agent.external) return null;
    const profile = this.frontPlanforms && Object.hasOwn(this.frontPlanforms, agent.id) ? this.frontPlanforms[agent.id] : null;
    const recess = Array.isArray(profile?.height_bands) && profile.height_bands.some(band => band?.center_recess);
    const loft = profile?.spatial_hull;
    const deformation = this.permanentBodyDeformation && VEHICLES.has(agent.type);
    const local = deformation ? normalizedLocalizedCrush(agent) : null;
    const layers = deformation ? normalizedHeightCrush(agent) : null;
    const bounds = deformation ? longitudinalCrushBounds(agent) ?? ((local || layers) && { front: agent.length_m / 2, rear: -agent.length_m / 2 }) : null;
    let wells;
    if (mountedWheels && hasCarWheelWells(base)) {
      const limits = this.guardrailVehicles?.[agent.id]?.chassis_axle_suspension?.travel_limits;
      wells = suspensionWheelWellLayout(agent, limits);
      if (wells) this.carWheelLayouts.set(agent.id, wells);
      else wells = this.carWheelLayouts.get(agent.id);
    }
    if (!recess && !loft && !bounds && !wells) return null;
    const spans = bounds ? normalizedCrushContactSpans(agent) : null;
    const key = `body:${JSON.stringify([profile ? agent.id : null, base, agent.length_m, agent.width_m, agent.height_m, bounds, spans, local, wells, layers])}`;
    if (!this.bodyTemplates.has(key)) {
      const mesh = wells ? fitCarWheelWells(base, displayVariant(agent), this.tier, wells) : this.templates[base];
      const glow = this.glowTemplates[base];
      let shaped = recess ? shapeFrontRecess(mesh, glow, profile, agent) : null;
      if (loft) shaped = shapeFrontLoft(mesh, glow, profile, agent);
      if (bounds) shaped = shapePermanentBody(shaped?.mesh ?? mesh, shaped?.glow ?? glow, profile, agent.length_m, bounds, spans, local, layers, wells);
      if (!shaped && wells) shaped = { mesh, glow };
      this.bodyTemplates.set(key, shaped ? { name: key, permanent: Boolean(bounds) } : null);
      if (shaped) {
        const model = new InstancedModel(this.gl, this.programs, shaped.mesh);
        this.models.set(key, model);
        this.templates[key] = shaped.mesh;
        if (shaped.glow) {
          this.bodyGlows.set(key, shaped.glow);
          this.glowViews.set(key, model.shareInstances(shaped.glow));
        }
      }
    }
    return this.bodyTemplates.get(key);
  }

  disposeBodyTemplate(key) {
    this.models.get(key)?.dispose();
    this.fadeModels.get(key)?.dispose();
    this.models.delete(key);
    this.fadeModels.delete(key);
    this.glowViews.delete(key);
    this.fadeGlowViews.delete(key);
    this.bodyGlows.delete(key);
    this.bodyTemplates.delete(key);
    delete this.templates[key];
    this.instanceData.delete(key);
    this.instanceData.delete(`fade:${key}`);
  }

  // Highest upper deck above ground (whole metres): the cut-away slider's range; 0 when the scene has no overlap.
  cutawayMax() {
    return this.built ? cutawayMax(this.built.decks, this.built.groundZ) : 0;
  }

  // `around.scenery`: the place's surroundings (or null: none) coming with the scene; without it the ones held stay.
  // `around.look`: [x, y] the camera will look at (null: the middle of the scene, to be framed whole); without it, where it looks
  // now. `around.seat`: it will look from a car.
  setScene(scene, options = {}, around = null) {
    drain(this.sceneSteps(scene, options, around));
    return this.built.bounds;
  }

  // The same in pieces, a frame of the page between them (main.js); nothing is to be drawn before the last.
  *sceneSteps(scene, options = {}, around = null) {
    const mine = this.making = {};
    this.look = around && "look" in around ? { at: around.look, seat: around.seat } : undefined;
    if (around && "scenery" in around) {
      this.scenery = around.scenery ?? null;
      this.scenerySerial++;
    }
    const frontPlanforms = scene?.manifest?.closed_loop?.crash_physics?.front_planform;
    const guardrailVehicles = scene?.manifest?.closed_loop?.crash_physics?.guardrail_vehicle_geometry;
    const permanentBodyDeformation = permanentDeformationEnabled(scene);
    if (scene !== this.scene || frontPlanforms !== this.frontPlanforms || guardrailVehicles !== this.guardrailVehicles ||
        permanentBodyDeformation !== this.permanentBodyDeformation) {
      for (const key of this.bodyTemplates.keys()) this.disposeBodyTemplate(key);
      this.carWheelLayouts.clear();
    }
    this.frontPlanforms = frontPlanforms;
    this.guardrailVehicles = guardrailVehicles;
    this.permanentBodyDeformation = permanentBodyDeformation;
    // Crash replays that reshape the body or mount its wheels keep the built-in models from start to end: no car changes its look
    // at the moment of impact.
    const crash = scene?.manifest?.closed_loop?.crash_physics;
    // Ground covered per walking figure (walkedDistance); the near level reads the same map.
    (this.walked ??= new Map()).clear();
    this.meshReplay = !permanentBodyDeformation && !frontPlanforms && !guardrailVehicles && !crash?.chassis_axle_suspension;
    this.scene = scene;
    this.sceneOptions = options;
    this.country = countryOf(scene?.map);
    this.leftTraffic = scene?.map?.import_metadata?.driving_side === "left";
    if (this.surfaces) this.surfaces.region = surfaceRegion(scene?.map);
    this.mappedPaint = mappedPaint(this.scenery);
    this.builtAround = ownBuildings(this.scenery?.buildings ?? null);
    this.builtOn = this.scenery?.elevation ? this.scenery : null;
    const built = yield* buildSceneSteps(scene, { ...options, ...roadOptions(this.scenery) });
    if (this.making !== mine) return; // another scene or other surroundings were asked for meanwhile
    this.built = built;
    if (this.built.carriageway && this.scenery?.footprints) fitFootprints(this.scenery, p => this.built.carriageway.contains(p, 0.3), [...this.built.signalPosts ?? [], ...this.built.twPosts ?? []]);
    this.camera.posts = [...this.built.signalPosts ?? [], ...this.built.twPosts ?? [], ...(this.built.signalHeads ?? []).map(head => head.base)];
    this.camera.obstacles = cameraObstacles({ buildings: this.scenery?.buildings, covered: this.built.lined, roofs: this.built.roofs, decks: this.built.decks, passages: this.scenery?.passages, groundZ: this.built.groundZ });
    for (const deck of this.deckList ?? []) deck.gpu.dispose();
    this.deckList = this.built.decks.map(deck => {
      const gpu = new Mesh(this.gl, this.programs);
      gpu.upload(deck.mesh);
      return { ...deck, gpu };
    });
    this.drivingMap = null;
    this.laneLines = null;
    this.groundMesh.upload(this.built.ground);
    const { terrain } = this.built;
    if (terrain) {
      const sea = new MeshBuilder();
      seaMesh(sea, terrain.seaZ, SEA_M, color("#1f5a78"));
      this.sea.upload(sea.toArray());
    }
    this.camera.land = terrain && { ground: terrain.groundHeightAt, inTunnel: terrain.inTunnel };
    this.camera.farthest = terrain ? SEA_M : 0;
    this.staticMesh.upload(this.built.opaque);
    this.farHeads.upload(this.built.farHeads);
    this.transparentMesh.upload(this.built.transparent);
    this.guideMesh.upload(this.built.guides);
    this.plainMesh.upload(this.built.plain);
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
    yield;
    if (this.scenery && this.making === mine) yield* this.sceneryLayerSteps();
    yield;
    if (this.making !== mine) return;
    this.making = null;
    this.updateSigns();
    if (this.realism) this.ensureProps();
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
    if (!this.occupancy && this.built) this.occupancy = buildOccupancy(this.scene.map ?? {}, this.built.geometries, this.built.holes, this.built.terrain ? null : this.built.groundZ);
    return this.occupancy;
  }

  // Where the first picture's houses are and how far they reach: what is in view (NEAR_HOUSES_M in scenery.js).
  nearHouses() {
    const look = this.look, seat = look?.seat ?? ["follow", "ego"].includes(this.camera.mode);
    const framed = look && look.at === null; // Camera.frame, which comes after this build
    const near = framed ? this.built.bounds?.center : look?.at ?? this.camera.target;
    const distance = framed ? Math.min(1600, Math.max(40, (this.built.bounds?.size ?? 0) * 0.85)) : this.camera.distance ?? 0;
    return { near, reach: seat ? SEAT_HOUSES_M : Math.max(NEAR_HOUSES_M, distance * VIEW_HOUSES) };
  }

  buildSceneryLayer() {
    drain(this.sceneryLayerSteps());
  }

  *sceneryLayerSteps() {
    const key = `${this.sceneSerial}|${this.scenerySerial}|${this.buildingDetails}`;
    if (this.sceneryBuiltKey === key) return;
    this.sceneryBuiltKey = key;
    if (!this.scenery) {
      for (const mesh of [this.sceneryGround, this.sceneryFlat, this.scenerySolids, this.sceneryStreet]) mesh.upload(new Float32Array(0));
      this.dropDetail();
      this.dropGround();
      this.sceneryFinish = this.sceneryFronts = this.sceneryJob = this.signJob = null;
      this.sceneryChunks = [];
      this.sceneryProps.dispose();
      this.street.dispose();
      this.lightMaps?.setBuildings(null, 0);
      this.lightBuildings = null;
      this.sceneryCounts = null;
      return;
    }
    const started = performance.now();
    const occupancy = this.occupancyIndex();
    const data = yield* buildScenerySteps(this.scenery, { groundZ: this.built.groundZ, groundRect: this.built.grid, trenches: this.built.holes,
      region: surfaceRegion(this.scene?.map), details: this.buildingDetails, later: true,
      ...this.nearHouses(), posts: [...this.built.signalPosts ?? [], ...this.built.twPosts ?? []], carriageway: this.built.carriageway, terrain: this.built.terrain, onRoad: (x, y, radius) => occupancy?.blocked(x, y, radius) ?? false });
    if (this.sceneryBuiltKey !== key) return;
    this.sceneryGround.upload(data.ground);
    this.dropGround();
    this.uploadBeside(data);
    // The houses far from where the camera looks, then the pavements' cut, the slots and strips and the forecourts, follow
    // over the frames after this picture (render).
    this.groundStage = data.housesSteps ? "houses" : "ground";
    this.groundJob = data.housesSteps ? new Job(this.stageHouses(data.housesSteps()), made => this.showHouses(made, data)) : this.groundAfter(data);
    this.sceneryFinish = data.finishSteps;
    this.sceneryJob = null;
    this.dropDetail();
    this.sceneryStreet.upload(data.holding.solids); // closed shutters until the job of updateShopSigns is done
    attachWalls(this.sceneryStreet, data.holding.walls);
    this.sceneryBounds = data.bounds;
    this.sceneryFronts = data.fronts;
    this.lightBuildings = data.lightBuildings;
    this.lightMaps?.setBuildings(data.lightBuildings, this.built.groundZ);
    yield;
    if (this.sceneryBuiltKey !== key) return;
    // Street things keep off the carriageway as drawn.
    const beside = this.built.carriageway ? { ...this.scenery, roads: this.built.carriageway.strips.map(({ path, width }) => ({ line: path, half: width / 2 })) } : this.scenery;
    // Lit streets the map gives no lamps get assumed ones (scenery/assumed-lamps.js).
    const { road_data: data_, lamps: mapped = [], street: { country } = {} } = this.scenery, drawn = this.built.carriageway;
    const assumed = drawn && data_ ? assumedLamps({ ...data_, ...this.scenery, roads: drawn.roads, contains: drawn.contains, mapped, country,
      posts: [...this.built.signalPosts ?? [], ...this.built.twPosts ?? []] }) : [];
    this.lampTint = assumed.length || mapped.length ? lampColour(country) : null;
    this.assumedLamps = assumed;
    this.sceneryProps.setData(sceneryProps({ ...beside, lamps: [...mapped, ...assumed] }, this.occupancyIndex(), this.built.groundHeightAt));
    const sight = beside.canopy ? sightlines((this.built.signalHeads ?? []).filter(head => head.kind === "vehicle")
      .map(head => ({ position: [head.base[0], head.base[1], (head.base[2] ?? 0) + (head.face?.lamps[0][2] ?? 4)], yaw: head.yaw })), this.scene.map.lanes ?? []) : [];
    this.street.setData(placeStreet(beside, this.occupancyIndex(), this.built.groundHeightAt, { contains: drawn?.contains, sight, land: this.built.terrain }), this.scenery.street?.country);
    this.street.load();
    this.sceneryCounts = { ...data.counts, trees: this.scenery.trees?.length ?? 0, lamps: this.scenery.lamps?.length ?? 0, canopy: this.street.data?.canopy ?? null, parking: this.street.data?.parking ?? null, assumedLamps: assumed.length,
      chunks: data.chunks.length, buildMs: Math.round(performance.now() - started) };
  }

  // What buildScenery lays in the flat layer and the solid chunks.
  uploadBeside({ flat, solids, walls, chunks }) {
    this.sceneryFlat.upload(flat);
    this.scenerySolids.upload(solids);
    attachWalls(this.scenerySolids, walls);
    this.sceneryChunks = chunks;
    this.sceneryRanges = new Int32Array(chunks.length * 2);
  }

  groundAfter(data) {
    return data.laterSteps ? new Job(this.stageGround(data.laterSteps()), made => this.showGround(made)) : null;
  }

  // What is still to come after the first picture: "houses", "ground", "signs", or nothing.
  get finishingWhat() {
    return this.signJob ? "signs" : this.groundJob ? this.groundStage : this.sceneryJob ? "signs" : null;
  }

  // Sends solids and their walls to a mesh of their own, a piece at a time.
  *stageSolids(mesh, { solids, walls }) {
    const { gl } = this;
    yield* uploadSteps(gl, mesh.buffer, solids);
    mesh.count = solids.length / STRIDE;
    attachWalls(mesh, walls.byteLength);
    yield* uploadSteps(gl, mesh.wallBuffer, walls);
  }

  // The far houses, made and sent over while the near ones are drawn; with them the closed shutters that stand until the shop
  // signs are up.
  *stageHouses(steps) {
    const { gl, programs } = this, made = yield* steps, solids = new Mesh(gl, programs), holding = new Mesh(gl, programs);
    this.staged = [solids, holding];
    yield* this.stageSolids(solids, made);
    yield* this.stageSolids(holding, made.holding);
    return { solids, holding, chunks: made.chunks };
  }

  showHouses({ solids, holding, chunks }, data) {
    this.scenerySolids.dispose();
    this.sceneryStreet.dispose();
    this.scenerySolids = solids;
    this.sceneryStreet = holding;
    this.sceneryChunks = chunks;
    this.sceneryRanges = new Int32Array(chunks.length * 2);
    this.staged = null;
    this.lightMaps?.setBuildings(data.lightBuildings, this.built.groundZ);
    this.groundStage = "ground";
    this.groundJob = this.groundAfter(data);
  }

  // The later pieces, made and then sent to the graphics card while the first ones are still drawn.
  *stageGround(steps) {
    const { gl, programs } = this, made = yield* steps, solids = new Mesh(gl, programs), pieces = new Mesh(gl, programs);
    this.staged = [solids, pieces];
    yield* this.stageSolids(solids, made);
    pieces.upload(made.splice.pieces);
    return { solids, chunks: made.chunks, medianStrips: made.medianStrips, splice: { ...made.splice, pieces } };
  }

  showGround({ solids, chunks, splice, medianStrips }) {
    this.scenerySolids.dispose();
    this.scenerySolids = solids;
    this.sceneryChunks = chunks;
    this.sceneryRanges = new Int32Array(chunks.length * 2);
    this.sceneryFlatSplice = splice;
    this.staged = null;
    if (this.sceneryCounts) this.sceneryCounts.medianStrips = medianStrips;
    this.groundStats = { frames: this.groundJob.frames + 1, longestMs: Math.round(this.groundJob.longestMs) };
    this.groundJob = null;
    this.onGround?.(); // the page says what was inferred, once it is known
  }

  // Nothing of the later pieces is left behind, shown or on the way (a change of place, or of the layer switch).
  dropGround() {
    for (const mesh of this.staged ?? []) mesh.dispose();
    this.sceneryFlatSplice?.pieces.dispose();
    this.staged = this.sceneryFlatSplice = this.groundJob = null;
  }

  // The sea first and as far off as can be told from the sky, so that it never flickers through the shore; then the land over it.
  drawLand({ uniforms }) {
    const { gl } = this, kind = value => { if (uniforms.uLand) gl.uniform1i(uniforms.uLand, value); };
    gl.depthRange(SEA_DEPTH, SEA_DEPTH);
    kind(2);
    this.sea.draw();
    gl.depthRange(0, 1);
    kind(1);
    this.groundMesh.draw();
    kind(0);
  }

  // The flat layer in the painter's order; where later pieces have come, they take the place of what stood in for them.
  drawSceneryFlat() {
    const splice = this.sceneryFlatSplice;
    if (!splice) return this.sceneryFlat.draw();
    const at = splice.at / STRIDE, after = at + splice.skip / STRIDE;
    this.sceneryFlat.drawRange(0, at);
    splice.pieces.draw();
    this.sceneryFlat.drawRange(after, this.sceneryFlat.count - after);
  }

  // Whether part of the scenery is still to come: a picture taken now would not be the finished scene.
  get finishing() {
    return Boolean(this.signJob || this.groundJob || this.sceneryJob);
  }

  // Makes the rest at once, for a caller that reads the picture straight after setScenery.
  finishScenery() {
    for (const job of ["signJob", "groundJob", "sceneryJob"]) while (this[job]) this[job].step(Infinity);
  }

  // Signs stand from the simulated control at once, and from the map once the surroundings are loaded.
  updateSigns() {
    if (!this.signs) return; // no GPU layers to fill (a renderer stood up without one)
    const street = this.scenery ? this.street.data?.placed ?? {} : {};
    const blockers = Object.entries(street).filter(([kind]) => !kind.startsWith("tree")).flatMap(([, list]) => list.map(item => [item.x, item.y]));
    const lamps = this.scenery ? [...this.scenery.lamps ?? [], ...this.assumedLamps ?? []].map(lamp => lamp.position) : [];
    const key = `${this.sceneSerial}|${this.scenerySerial}`, input = { map: this.scene.map, scenery: this.scenery,
      country: countryOf(this.scene.map), built: this.built,
      blockers, lamps, trees: treeCrowns(street), doors: this.scenery?.road_data?.doors };
    // At a real place they are placed after the first picture, in the job that goes on to the shops' signs.
    this.signJob = null;
    if (!this.scenery || !this.shopSigns) this.signs.setData(key, input);
    else if (this.signs.key !== key) {
      this.signs.clear();
      this.signJob = new Job(this.signs.setDataSteps(key, input), () => { this.signJob = null; });
    }
    this.updateShopSigns();
  }

  // The signs, the ground floors under them and the light of the shops are made over the frames after the walls
  // (deferred.js), and shown together in one frame: no sign ever hangs over the windows of a house.
  updateShopSigns() {
    if (!this.shopSigns) return;
    const key = `${this.sceneSerial}|${this.scenerySerial}|${this.buildingDetails}`;
    if (this.shopKey !== key) {
      this.shopKey = key;
      this.shops = { signs: [], counts: { mapped: 0, inferred: 0 }, omitted: {}, left: {} };
      this.shopSigns.setSigns([]);
      this.shopGlow = null;
      this.glowShown = undefined;
      this.dropDetail();
      this.sceneryJob = this.scenery ? new Job(this.signedShopSteps(), made => this.showShops(made)) : null;
    }
    if (this.sceneryCounts) this.sceneryCounts.shopSigns = this.shops.counts;
  }

  // Shop signs keep clear of the road signs' posts and faces: their part is started once those stand (signJob comes first).
  *signedShopSteps() {
    yield;
    return yield* this.shopSteps(this.shopInput());
  }

  *shopSteps(input) {
    const found = yield* shopSignSteps(input);
    yield;
    const done = this.sceneryFinish ? yield* this.sceneryFinish(found.signs) : null;
    yield;
    const glow = yield* glowSteps(shopSources(found.signs, done?.lights), this.lightBuildings ?? []);
    // Last, and with no break after it: the signs appear in the frame their ground floors do.
    yield* this.shopSigns.setSignsSteps(found.signs);
    return { found, done, glow };
  }

  showShops({ found, done, glow }) {
    this.shops = found;
    this.sceneryStreet.upload(done?.front.solids ?? new Float32Array(0));
    if (done) attachWalls(this.sceneryStreet, done.front.walls);
    this.detailChunks = done?.detail ?? [];
    this.shopGlow = glow;
    this.glowShown = undefined;
    if (this.sceneryCounts) this.sceneryCounts.shopSigns = found.counts;
    this.sceneryJobStats = { frames: this.sceneryJob.frames + 1, longestMs: Math.round(this.sceneryJob.longestMs) };
    this.sceneryJob = null;
  }

  dropDetail() {
    for (const chunk of this.detailChunks) chunk.mesh?.dispose();
    this.detailChunks = [];
    this.detailJob = null;
  }

  // The static scene, each signal head in its near or its far version (scene-builder.js HeadParts); neighbours of one kind in one draw.
  drawStatic(lodScale) {
    const { headsFrom, headParts } = this.built, [x, y, z] = this.camera.eye, far = HEAD_NEAR_M * lodScale;
    let mesh = this.staticMesh, first = 0, end = headsFrom;
    for (const part of headParts) {
      const off = Math.hypot(part.at[0] - x, part.at[1] - y, part.at[2] - z) > far, next = off ? this.farHeads : this.staticMesh, range = off ? part.far : part.near;
      if (next !== mesh || range.first !== end) {
        mesh.drawRange(first, end - first);
        mesh = next;
        first = range.first;
      }
      end = range.first + range.count;
    }
    mesh.drawRange(first, end - first);
  }

  // Makes the small building parts the view has come near, and those a little further off ahead of time, nearest first:
  // a wall at a time, a few milliseconds a frame. -> those made and in range
  nearDetail() {
    // A sensor's picture may not depend on how long the last ones took: everything in its range is made at once.
    const sensor = this.camera.mode === "sensor", far = DETAIL_FAR_M * (sensor ? this.camera.reach : 1), budget = sensor ? Infinity : DETAIL_BUDGET_MS;
    const [x, y, z] = this.camera.eye, near = [], waiting = [];
    for (const chunk of this.detailChunks) {
      const away = Math.hypot(chunk.cx - x, chunk.cy - y, chunk.cz - z) - chunk.radius;
      if (!chunk.mesh && away < far + DETAIL_AHEAD_M) waiting.push([away, chunk]);
      if (away < far) near.push(chunk);
    }
    waiting.sort((a, b) => a[0] - b[0]);
    const started = performance.now();
    for (let left = budget; left > 0; left = budget - (performance.now() - started)) {
      if (!this.detailJob) {
        const chunk = waiting.find(([, c]) => !c.mesh)?.[1];
        if (!chunk) break;
        this.detailJob = new Job(chunk.steps(), data => {
          chunk.mesh = new Mesh(this.gl, this.programs);
          chunk.mesh.upload(data.solids);
          attachWalls(chunk.mesh, data.walls);
        });
      }
      if (!this.detailJob.step(left)) break;
      this.detailJob = null;
    }
    return near.filter(chunk => chunk.mesh);
  }

  // What shop signs keep clear of: walls, lamp and sign posts, signal heads, the carriageway.
  shopInput() {
    const { road_data: data, shops, unsigned: taken, areas, buildings, lamps = [] } = this.scenery, built = this.built;
    const posts = [...lamps, ...this.assumedLamps ?? []].map(lamp => ({ position: lamp.position, top: built.groundZ + (lamp.mounting_m ?? 8) + 0.5 }));
    for (const post of this.signs.placed.posts) posts.push({ position: post.base, top: post.base[2] + 4 });
    for (const base of [...built.signalPosts ?? [], ...built.twPosts ?? []]) posts.push({ position: base, top: (base[2] ?? built.groundZ) + 7 });
    const heads = (built.signalHeads ?? []).filter(head => head.kind === "vehicle")
      .map(head => ({ position: [head.base[0], head.base[1], (head.base[2] ?? 0) + (head.face?.lamps[0][2] ?? 4)], yaw: head.yaw }));
    // Walkers read a pedestrian signal from across the crossing (distances assumed); its case is 2.75 m over its base.
    for (const head of built.signalHeads ?? []) if (head.kind === "pedestrian") for (const yaw of head.faces)
      heads.push({ position: [head.base[0], head.base[1], (head.base[2] ?? 0) + 2.75], yaw, back: [3, 6, 10, 15, 20], side: [-2, 0, 2], eye: 1.5, what: "a pedestrian signal" });
    // Road signs' faces, each read by traffic heading its yaw.
    for (const post of this.signs.placed.posts) for (const plate of post.plates) for (const turn of plate.double ? [0, Math.PI] : [0])
      heads.push({ position: [post.base[0], post.base[1], post.base[2] + plate.z], yaw: plate.yaw + turn, what: "a road sign" });
    for (const wall of this.signs.placed.walls) heads.push({ position: wall.position, yaw: wall.yaw, what: "a road sign" });
    return { country: countryOf(this.scene.map), fronts: this.sceneryFronts, shops, taken, areas, buildings, posts, heads, streets: data?.streets,
      onRoad: (x, y) => built.carriageway?.contains([x, y], 0) ?? false };
  }

  // Procedural roadside props for the realistic mode (cached per scene and scenery).
  ensureProps() {
    const key = `${this.sceneSerial}|${this.scenerySerial}`;
    if (this.propsKey === key || !this.built) return;
    this.propsKey = key;
    const started = performance.now();
    const real = this.scenery;
    // A real place shows the lamps and barriers its map has, never made-up ones.
    const generated = generateProps(this.scene, this.built, { streetlights: !real, guardrails: !real });
    if (!this.occupancy) this.occupancy = generated.occupancy;
    this.props.setData(generated);
    this.realStatic.upload(generated.staticMesh);
    // Ground out to the horizon around the scene ground (fog and haze hide the edge).
    const { x0, y0, x1, y1, z } = this.built.grid;
    const extent = Math.max(4000, this.built.bounds.size * 8);
    const g = new MeshBuilder();
    if (this.built.terrain) { this.farGround.upload(new Float32Array(0)); this.propsMs = Math.round(performance.now() - started); return; }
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
    if (this.camera.mode === "sensor") {
      const { width, height } = this.camera.spec;
      if (this.canvas.width !== width || this.canvas.height !== height) Object.assign(this.canvas, { width, height });
      return { width, height };
    }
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
      const livery = agent.paint ?? variantColor(displayVariant(agent));
      if (livery) return livery;
    }
    if (mode === "natural" && agent.type === "car") return carPaint(this.country, hash(`paint:${agent.id}`));
    if (mode === "natural" && agent.type === "motorcycle") return NATURAL[hash(agent.id) % NATURAL.length];
    return TYPE_COLORS[agent.type] ?? TYPE_COLORS.generic;
  }

  // The frame's instanced batches. Lamps of a compiled mesh are drawn as unlit lenses when off (in the realistic view), as
  // its near level draws them; the built-in templates keep their own look.
  drawAgentGroups(groups, uniforms) {
    for (const type of groups.keys()) {
      if (uniforms.uLensLamps) this.gl.uniform1f(uniforms.uLensLamps, type.startsWith("mesh:") ? 1 : 0);
      this.models.get(type).draw();
    }
    if (uniforms.uLensLamps) this.gl.uniform1f(uniforms.uLensLamps, 0);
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
    if (u.uObserverView) gl.uniform1f(u.uObserverView, this.drivingView || this.camera.mode === "ego" || this.camera.mode === "sensor" ? 0 : 1);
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
    if (u.uLand) gl.uniform1i(u.uLand, 0);
    if (u.uFadeAlpha) gl.uniform1f(u.uFadeAlpha, 1);
    if (!realism) return u;
    if (u.uLightColor) gl.uniform3fv(u.uLightColor, env.lightColor);
    // A lit town at night also has the light its streets and walls scatter back (level assumed, judged from pictures).
    if (u.uAmbSky) gl.uniform3fv(u.uAmbSky, this.scenery && this.lampTint ? env.ambSky.map((v, i) => v + TOWN_GLOW * env.night * this.lampTint[i]) : env.ambSky);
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
    this.surfaces?.apply(u);
    if (u.uShadowMatrix) gl.uniformMatrix4fv(u.uShadowMatrix, false, this.shadowMatrix);
    if (u.uShadowParams) gl.uniform4fv(u.uShadowParams, this.shadowParams);
    if (u.uShadowFocus) gl.uniform4fv(u.uShadowFocus, this.shadowFocus);
    this.lightMaps?.apply(u, this.built?.groundZ ?? 0);
    if (u.uLampCount) gl.uniform1i(u.uLampCount, this.lampCount);
    if (this.lampCount && u.uLamps) gl.uniform4fv(u.uLamps, this.lampData, 0, MAX_LAMPS * 4);
    if (u.uLampColor) gl.uniform3fv(u.uLampColor, this.scenery && this.lampTint || env.lampColor);
    if (u.uHeadCount) gl.uniform1i(u.uHeadCount, this.headCount);
    if (this.headCount && u.uHeads) gl.uniform4fv(u.uHeads, this.headData, 0, MAX_HEADS * 4);
    if (this.headCount && u.uHeadRise) gl.uniform1fv(u.uHeadRise, this.headRise);
    if (u.uBeaconCount) gl.uniform1i(u.uBeaconCount, this.beaconCount);
    if (this.beaconCount && u.uBeacons) {
      gl.uniform4fv(u.uBeacons, this.beaconData);
      gl.uniform3fv(u.uBeaconColors, this.beaconColors);
    }
    return u;
  }

  // One picture of a camera fixed to a vehicle (sensor-camera.js), for a driving program: the realistic view without any reading
  // aid, at full quality, and the same picture for the same view however often and in whatever order cameras are drawn. The vehicle
  // itself is not drawn, but its shadow falls and its headlights shine. The canvas is the picture: read it before this task ends.
  renderSensor(view, spec, body) {
    if (!this.realism) throw new Error("A camera needs the realistic view.");
    const own = this.camera, quality = this.quality, scale = this.resolutionScale;
    this.setQuality("high");
    this.camera = new SensorCamera(spec, body, { sceneSize: own.sceneSize, farthest: own.farthest });
    try { this.render({ ...view, sensor: true }, 0); }
    finally { Object.assign(this, { camera: own, quality, resolutionScale: scale }); }
  }

  // A new drive in the same scene starts as the first one did.
  forgetMotion() {
    this.walked?.clear();
    this.near?.motion.clear();
    this.walkerDisplay = null;
  }

  // Everybody's steps and wheels go on by the ground covered, seen or not: otherwise a walker's legs would depend on which cameras
  // had them in the picture.
  moveAll(agents) {
    for (const agent of agents) {
      walkedDistance(this.walked, agent);
      for (const { mesh, part } of this.meshPair(agent) ?? [{ mesh: this.meshFor(agent), part: agent }])
        if (mesh?.near && !mesh.joints && !agent.bike_body) this.near.turnWheels(mesh, { ...part, ...meshBox(mesh, part) });
    }
  }

  render(view, dt = 0.016) {
    // Beside the road first, then signs, ground floors and shop light: a little each frame.
    (this.signJob ?? this.groundJob ?? this.sceneryJob)?.step(frameBudget(this.frameMs));
    this.walkerDisplay ??= createWalkerDisplay();
    const walkers = this.walkerDisplay(view.agents, view.timeNs ?? 0, this.scene?.map?.crosswalks);
    if (walkers !== view.agents) view = { ...view, agents: walkers };
    const { gl } = this;
    const { width, height } = this.resize();
    const selected = view.agents.find(agent => agent.id === view.selectedId);
    const driving = this.drivingView = isDrivingView(this.camera.mode);
    const tracking = driving ? view.drivingFocus : selected;
    if (driving) view = { ...view, colorMode: "driving", showGrid: false, trails: null,
      effects: null, skids: null, weather: null };
    const ego = this.camera.mode === "ego" && tracking ? tracking.id : null;
    const sensor = this.camera.mode === "sensor" ? this.camera : null;
    const viewProj = this.camera.update(width, height, tracking, dt, ego === null ? null : this.driverSeat(tracking));
    const realism = !driving && this.realism && !!this.programs.realism;
    const legacyFog = this.built ? 0.9 / Math.max(300, this.built.bounds.size * 2.4) : 0;
    const env = updateEnvironment(this.env, view, realism, driving ? DRIVING_SKY : this.sky, legacyFog);
    this.time = (sensor ? (view.timeNs ?? 0) / 1e9 : performance.now() / 1000) % 1000;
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
    const details = layers.buildingDetails !== false;
    if (details !== this.buildingDetails) {
      this.buildingDetails = details;
      if (this.scenery) { this.buildSceneryLayer(); this.updateSigns(); }
    }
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
    const lodScale = (sensor?.reach ?? 1) * (LOD_SCALE[this.quality] ?? 1) * (this.quality === "auto" ? Math.min(1, 0.4 + this.resolutionScale * 0.6) : 1);

    // Visibility and level of detail: frustum test on the clip-space center and projected size in pixels.
    const m = viewProj;
    const focal = height / 2 / Math.tan((this.camera.fov ?? 0.72) / 2);
    const detailPixels = this.quality === "high" ? 3 : this.quality === "fast" ? 14 : 7 / Math.max(0.5, this.resolutionScale);
    const groups = new Map();
    const proxies = new Map();
    let proxyCount = 0, awaited = 0;
    const near = [];
    const articulated = [];
    const curvedRails = [];
    const postedRails = [];
    let culled = 0;
    // Motorcycles whose rider has come off (flagged on the bike, or a rider in this frame names it) are
    // drawn without the seated figure, so the rider is not shown twice.
    const riderless = new Set();
    for (const agent of view.agents) {
      if (agent.rider_separated) riderless.add(agent.id);
      if (agent.source_vehicle_id && (agent.rider_role ?? "operator") === "operator") riderless.add(agent.source_vehicle_id);
    }
    // Without skinned people nothing can be drawn between a seat or a step and the core's first joints: until that frame the
    // rider stays in the seat and the walker on their feet.
    const skinned = realism && this.meshReplay && this.meshAssets;
    if (!skinned) for (const agent of view.agents) if (agent.handover && agent.source_vehicle_id) riderless.delete(agent.source_vehicle_id);
    // NearLevel.add chooses the driving side while gathering instances, even on the first frame.
    if (this.near) Object.assign(this.near, { leftTraffic: this.leftTraffic === true, country: this.country });
    this.near?.begin();
    if (sensor && this.near) this.moveAll(view.agents);
    // How much farther out than in the views people use something can stand and still reach into the picture (a long lens).
    const spread = sensor?.spread ?? 1;
    // Parked vehicles are scenery: drawn with the traffic's meshes, but no part of view.agents (not picked, counted or lit).
    const parked = realism && this.meshReplay && this.meshAssets && this.scenery ? this.street.data?.parked ?? [] : [];
    for (let agent of parked.length ? [...view.agents, ...parked] : view.agents) {
      if (!skinned && agent.handover) {
        if (agent.source_vehicle_id) continue;
        agent = agent.handover.prior;
      }
      // The camera's own vehicle: only its shadow (taken out again below) and its lamps' light.
      if (sensor && agent.id === sensor.body.id) {
        for (const { mesh, part } of this.meshPair(agent) ?? [{ mesh: this.meshFor(agent), part: agent }])
          if (mesh?.near) this.near.add(mesh, { ...part, ...meshBox(mesh, part) });
        near.push(agent);
        continue;
      }
      const pole = agent.type === "pole";
      const [x, y, z] = pole ? poleMidpoint(agent) : agent.position_m;
      if (clipZ < Infinity && agent.id !== view.selectedId && agentClipped(z, clipZ)) { culled++; continue; }
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      const articulatedLength = agent.articulation ? agent.articulation.tractor.length_m + agent.articulation.trailer.length_m : 0;
      const visualLength = pole ? agent.height_m ?? 1.5 : agent.length_m;
      const attachments = pole ? [...poleHousingInstances(agent), ...poleTubeInstances(agent)] : [];
      const plate = pole ? poleSlipbaseInstance(agent) : null;
      if (plate) attachments.push(plate);
      const upperPlate = pole ? poleSlipbaseUpperInstance(agent) : null;
      if (upperPlate) attachments.push(upperPlate);
      if (plate && upperPlate) attachments.push(...slipbaseBoltInstances(agent, plate, upperPlate));
      const radius = attachments.reduce((r, part) => Math.max(r, Math.hypot(part.position_m[0] - x, part.position_m[1] - y,
        part.position_m[2] - z) + Math.hypot(part.length_m, part.width_m, part.height_m) / 2),
      Math.max(visualLength, articulatedLength, 1) * 0.6 + 1);
      if (cw < -radius) { if (!agent.parked) culled++; continue; }
      const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
      const margin = Math.max(cw, 0.1) + radius * 2.5 * spread;
      if (Math.abs(cx) > margin || Math.abs(cy) > margin) { if (!agent.parked) culled++; continue; }
      const pixels = visualLength * focal / Math.max(cw, 0.1);
      agent._pixels = pixels;
      // Seen from its own seat, a vehicle without such a mesh would be a closed box round the eye: not drawn.
      if (agent.id === ego && agent.type !== "pedestrian" && !this.hasCab(agent)) { near.push(agent); continue; }
      // Whole bodies from the core (articulated-v1: thrown riders, struck pedestrians) are posed joint by joint at any distance;
      // no upright figure stands in for them.
      if (agent.joints) {
        const figure = realism && this.meshReplay ? bodyAsset(this.meshAssets, agent, view.agents, this.country) : null;
        if (figure?.near && figure.joints) {
          this.near.add(figure, agent);
          near.push(bodyFootprint(agent));
        } else articulated.push({ ...agent, segments: jointSegments(agent.joints) });
        continue;
      }
      // Struck pedestrians with body segments (physics sidecar or sandbox) are drawn limb by limb.
      if (agent.segments?.length) {
        // A person with a near level is posed on it from the segments the physics computed, at any distance.
        const figure = realism && this.meshReplay ? this.meshFor(agent) : null;
        if (figure?.near && figure.joints && segmentTargets(figure.joints, agent.segments, agent.position_m, agent.yaw_rad ?? 0)) {
          this.near.add(figure, agent);
          near.push(agent);
        } else articulated.push(agent);
        continue;
      }
      if (agent.type === "guardrail" && agent.guardrail_post?.anchor_m) postedRails.push(agent);
      if (agent.type === "guardrail" && agent.guardrail_profile?.stations_m?.length >= 2) {
        curvedRails.push(agent);
        continue;
      }
      // Vehicles on a faded deck are drawn after it, at the deck's opacity.
      agent._fade = 1;
      for (const deck of fadedDecks) if (onDeck(agent.position_m, deck)) { agent._fade = opacities.get(deck.id); break; }
      if (attachments.length) {
        for (const part of attachments) {
          const plateDeck = part === plate ? fadedDecks.find(deck => onDeck(part.position_m, deck)) : null;
          const fade = part === plate ? (plateDeck ? opacities.get(plateDeck.id) : 1) : agent._fade;
          const batch = fade < 1 ? fadeGroups : groups;
          const template = part === upperPlate ? this.slipbaseUpperTemplate(part) : part.type;
          if (!batch.has(template)) batch.set(template, []);
          batch.get(template).push({ ...part, _fade: fade });
        }
      }
      // A tractor and its semi-trailer are two meshes, placed where the simulation has them (or, without articulation in the
      // record, nose to tail inside the one simulated length). Not for the physics sidecar's sprung and axle parts.
      const pair = realism && this.meshReplay && agent._fade === 1 ? this.meshPair(agent) : null;
      if (pair) {
        for (const { mesh, part } of pair) this.addMesh(mesh, part, pixels * part.length_m / visualLength, groups);
        near.push(agent);
        continue;
      }
      if (agent.parked) {
        const mesh = this.meshFor(agent, true);
        if (!mesh) {
          if (this.meshAwaited(agent, true)) awaited++;
          continue;
        }
        // Parked meshes use opaque windows at both distances, with lamps off and no occupants.
        this.addMesh(mesh, agent, Math.min(pixels, NEAR_PIXELS[mesh.kind]), groups);
        continue;
      }
      if (realism && this.meshReplay && this.meshAwaited(agent, riderless.has(agent.id))) { awaited++; continue; }
      if (agent.articulation) {
        const batch = agent._fade < 1 ? fadeGroups : groups;
        for (const [type, part] of this.articulatedInstances(agent)) {
          if (!batch.has(type)) batch.set(type, []);
          batch.get(type).push(part);
        }
        near.push(agent);
        continue;
      }
      const mesh = realism && this.meshReplay && !agent.suspension_geometry ? this.meshFor(agent, riderless.has(agent.id)) : null;
      if (!mesh && realism && this.meshReplay && !agent.suspension_geometry && this.meshAwaited(agent, riderless.has(agent.id))) { awaited++; continue; }
      if (mesh?.extra && !releasedWheelPose(agent)) this.addMesh(mesh.extra, agent, pixels, groups);
      // Close by, a version 2 mesh is drawn from its textured near level, outside the ordinary batches.
      if (mesh?.near && agent._fade === 1 && pixels > NEAR_PIXELS[mesh.kind] && !releasedWheelPose(agent)) {
        // The motorcycle one sits on is drawn without its rider (saddle.js); its shadow keeps him.
        const own = agent.id === ego && (agent.type === "motorcycle" || mesh.saddleEye) ? saddleNear(mesh) : null;
        this.near.add(own ?? mesh, { ...agent, ...meshBox(mesh, agent) });
        near.push(agent);
        continue;
      }
      const base = releasedWheelPose(agent) ? "spinning_wheel"
        : mesh ? this.meshModel(mesh, pixels > MESH_DETAIL_PIXELS ? 0 : 1, walkFrame(mesh, agent, mesh.frames > 1 ? walkedDistance(this.walked, agent) : 0))
        : resolveTemplate(this.models, agent, riderless.has(agent.id));
      const { custom, instance, wheels } = this.bodyInstances(agent, base, mesh);
      if (wheels?.length) {
        const batch = agent._fade < 1 ? fadeGroups : groups;
        for (const wheel of wheels) {
          const name = wheelModel(wheel);
          let list = batch.get(name);
          if (!list) batch.set(name, list = []);
          list.push(wheel);
        }
      }
      if (agent._fade < 1) {
        const faded = custom ?? base;
        let list = fadeGroups.get(faded);
        if (!list) fadeGroups.set(faded, list = []);
        list.push(instance);
        near.push(agent);
        continue;
      }
      const distant = resolveTemplate(this.proxyModels, agent, riderless.has(agent.id));
      if (!custom && this.proxyModels.has(distant) && pixels < detailPixels && agent.id !== view.selectedId && agent !== tracking) {
        let list = proxies.get(distant);
        if (!list) proxies.set(distant, list = []);
        list.push(instance);
        proxyCount++;
        continue;
      }
      const type = custom ?? base;
      let list = groups.get(type);
      if (!list) groups.set(type, list = []);
      list.push(instance);
      near.push(agent);
    }
    if (this.bodyTemplates.size > 128) {
      for (const key of this.bodyTemplates.keys()) {
        if (!groups.has(key) && !fadeGroups.has(key)) this.disposeBodyTemplate(key);
        if (this.bodyTemplates.size <= 128) break;
      }
    }
    // Traffic directors (G19): pseudo-instances per stand, outside view.agents (not picked, not counted, no contact shadow).
    if (view.directors?.length) this.addDirectors(groups, view, env, realism && this.meshReplay);
    // Instance buffers first: they feed the shadow pass, the main pass and the lamp glow pass.
    for (const [type, agents] of groups) {
      const data = this.instanceBuffer(type, agents.length);
      for (let i = 0; i < agents.length; i++) this.writeInstance(data, i, agents[i], view);
      this.models.get(type).upload(data, agents.length);
    }
    for (const [type, model] of this.models) if (!groups.has(type)) model.instances = 0;
    if (this.near) this.near.ego = ego;
    const write = (data, i, agent) => this.writeInstance(data, i, agent, view);
    this.near?.upload(write);
    for (const [type, agents] of fadeGroups) {
      const data = this.instanceBuffer(`fade:${type}`, agents.length);
      for (let i = 0; i < agents.length; i++) this.writeInstance(data, i, agents[i], view);
      this.fadeModel(type).upload(data, agents.length);
    }
    for (const [type, model] of this.fadeModels) if (!fadeGroups.has(type)) model.instances = 0;
    for (const [type, model] of this.proxyModels) {
      const list = proxies.get(type);
      if (!list) {
        model.instances = 0;
        continue;
      }
      const data = this.instanceBuffer(`proxy:${type}`, list.length);
      for (let i = 0; i < list.length; i++) this.writeInstance(data, i, list[i], view);
      model.upload(data, list.length);
    }
    if (realism) this.props.update(viewProj, eye, lodScale, spread);
    if (showScenery) this.sceneryProps.update(viewProj, eye, lodScale * 1.2, spread);
    if (showScenery) this.cullScenery(viewProj, eye, spread);
    if (showScenery) this.street.update(eye, lodScale);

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
    this.beaconCount = 0;
    this.shadowActive = false;
    this.shadowParams[0] = 0;
    this.clipZ = clipZ;
    this.shopShown = showScenery && layers.shopSigns !== false; // before the shadow pass, so the switch acts at once
    if (this.lightMaps && this.glowShown !== this.shopShown) {
      this.glowShown = this.shopShown;
      this.lightMaps.setGlow(this.shopShown ? this.shopGlow : null);
    }
    if (realism) {
      if (env.night > 0.01) {
        const max = this.quality === "fast" ? 8 : this.quality === "high" ? MAX_LAMPS : 32; // the nearest to the view
        let count = this.props.collectLamps(this.focus, 220, this.lampData, max, this.lampDistance, 0);
        if (showScenery) count = this.sceneryProps.collectLamps(this.focus, 220, this.lampData, max, this.lampDistance, count);
        this.lampCount = count;
        this.lightMaps?.assign(this.lampData, count, showScenery); // hidden buildings stop no light
      }
      if (env.headOn > 0.05) this.collectHeadlights(near);
      if (env.night > 0.05) this.collectBeacons(near, view.timeNs);
      const spec = SHADOW[this.quality];
      if (spec && env.shadowStrength > 0.04) {
        const size = this.quality === "auto" && this.resolutionScale < 0.75 ? 1024 : spec.size;
        this.renderShadows(groups, Math.max(30, Math.min(spec.radius, shadowRadius)), size, showScenery, lodScale);
      }
      this.shadowMap.bind(1, this.shadowActive);
      if (sensor) this.near?.remove([sensor.body.id, `${sensor.body.id}:tractor`, `${sensor.body.id}:trailer`], write);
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
    if (this.built.terrain) this.drawLand(staticProgram);
    else if (!driving || !tracking || tracking.position_m[2] >= this.built.groundZ - 0.3) this.groundMesh.draw();
    if (realism) this.farGround.draw();
    if (showScenery) {
      this.sceneryGround.draw();
      gl.depthMask(false);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-2, -4);
      this.drawSceneryFlat();
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.depthMask(true);
    }
    this.drawStatic(lodScale);
    if (realism) this.realStatic.draw();
    this.drawDecks(staticProgram, decks, opacities, clipZ, false);
    if (!realism) this.plainMesh.draw();
    if (view.showGuides) this.guideMesh.draw();
    if (showScenery) this.drawSceneryRanges();

    this.stats = { agents: view.agents.length, drawn: view.agents.length - culled, proxies: proxyCount, culled, awaited,
      scale: this.resolutionScale, frameMs: this.frameMs, realism };
    this.applyUniforms(agentProgram, viewProj, realism);
    this.drawAgentGroups(groups, this.applyUniforms(agentProgram, viewProj, realism));
    for (const model of this.proxyModels.values()) model.draw();
    if (this.near?.count) {
      const near_uniforms = this.applyUniforms(this.programs.realism.mesh2, viewProj, realism);
      gl.uniform1f(near_uniforms.uLensLamps, 1);
      this.near.draw(near_uniforms, "opaque", null);
      this.applyUniforms(agentProgram, viewProj, realism);
    }
    if (realism) this.props.draw();
    if (showScenery) this.sceneryProps.draw();
    this.signs.drawLit(program => this.applyUniforms(program, viewProj, true), showScenery, !realism);
    this.shopSigns?.drawLit(program => this.applyUniforms(program, viewProj, true), this.shopShown, !realism);
    this.applyUniforms(agentProgram, viewProj, realism);
    if (showScenery) this.street.drawSolid();
    if (showScenery && realism) {
      this.street.drawTextured(program => this.applyUniforms(program, viewProj, true), viewProj);
      this.applyUniforms(agentProgram, viewProj, realism);
    }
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
      this.lampMesh.upload(new Float32Array(this.lampDots));
    }
    const dynamicOpaque = new MeshBuilder();
    const dynamicTransparent = new MeshBuilder();
    for (const rail of curvedRails) addCurvedGuardrail(dynamicOpaque, rail.guardrail_profile, rail.height_m);
    for (const rail of postedRails) addGuardrailPost(dynamicOpaque, rail.guardrail_post, rail.position_m, rail.height_m);
    this.buildOverlays(view, dynamicOpaque, dynamicTransparent, tracking);
    this.dynamicOpaque.upload(dynamicOpaque.toArray());
    this.dynamicTransparent.upload(dynamicTransparent.toArray());
    const lit = this.applyUniforms(staticProgram, viewProj, realism);
    if (lit.uEmissive) gl.uniform1f(lit.uEmissive, env.signal);
    this.overlayOpaque.draw();
    if (lit.uEmissive) gl.uniform1f(lit.uEmissive, env.emissive);
    this.dynamicOpaque.draw();

    // Mirror glass and the speed on the cluster, on the near level's bodies.
    const cockpits = realism && this.near?.count ? (this.cockpit ??= new CockpitLayer(gl)).vehicles(this.near, this.leftTraffic === true) : [];
    const own = ego === null ? null : cockpits.find(({ agent }) => agent.id === ego || agent.id === `${ego}:tractor`);
    // Before drawing: where nothing is reflected now, last time's picture must not stay on the glass.
    this.software ??= softwareDrawing(this.rendererName());
    const keptUp = { mode: this.camera.mode, software: this.software, quality: this.quality, scale: this.resolutionScale };
    if (!reflects(keptUp)) this.cockpit?.forget();
    this.cockpit?.draw(viewProj, eye, env, cockpits, ego, own ? speedReading(speedOf(tracking), this.country) : null);

    // Windows of the near level, over everything opaque behind them.
    if (this.near?.count) {
      // Premultiplied by hand: the reflection on the pane keeps its full strength, only what is behind it is dimmed.
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      // Depth is written: several panes have an inner face, which must not be painted over the outer one in whatever order it comes.
      const glass = this.applyUniforms(this.programs.realism.mesh2, viewProj, realism);
      gl.uniform1f(glass.uLensLamps, 1);
      this.near.draw(glass, "glass", asset => focal / NEAR_PIXELS[asset.kind]);
      gl.disable(gl.BLEND);
    }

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
      for (const agent of view.nearAgents) this.writeInstance(data, count++, agent, view, true);
      this.shadowModel.upload(data, count);
      this.shadowModel.draw();
    }
    this.applyUniforms(staticProgram, viewProj, realism);
    this.updateSkids(view.skids);
    this.skidMesh.draw();
    this.transparentMesh.draw();
    this.overlayTransparent.draw();
    // Lit signal lamps too small to see at their true size: a help to the reader, not in a sensor's picture.
    if (!sensor) {
      const lamp = this.programs.signal;
      gl.useProgram(lamp.handle);
      gl.uniformMatrix4fv(lamp.uniforms.uViewProj, false, viewProj);
      gl.uniform3fv(lamp.uniforms.uEye, eye);
      gl.uniform1f(lamp.uniforms.uFocal, focal * this.canvas.height / Math.max(1, height));
      gl.uniform1f(lamp.uniforms.uMin, LAMP_MIN_PX * this.canvas.height / Math.max(1, height));
      this.lampMesh.drawPoints();
    }
    // What follows (the faded upper decks) is drawn with the static program again.
    this.applyUniforms(staticProgram, viewProj, realism);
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
      near.concat(...proxies.values()), light, this.quality) : 0;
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
      this.near?.drawGlow();
      for (const type of fadeGroups.keys()) this.fadeGlowViews.get(type)?.draw();
      for (const model of this.proxyGlowViews.values()) model.draw();
      if (env.night > 0.05) {
        this.props.drawGlow();
        if (showScenery) this.sceneryProps.drawGlow();
      }
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }
    this.viewport[0] = this.canvas.width;
    this.viewport[1] = this.canvas.height;
    const particles = this.particles.draw(env, viewProj, eye, this.forward, this.viewport, focal * this.canvas.height / Math.max(1, height),
      this.built.groundZ, this.quality, this.resolutionScale, sensor ? this.time : undefined);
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
    // For the next frame, one of the watched vehicle's mirrors: it uploads its own instances, so it comes after everything.
    if (own) this.drawMirror(own, ego, viewProj, view, { showScenery, realism, lodScale });
  }

  // Redraws what is behind into one mirror's picture: sky, ground, buildings, trees and vehicles. No overlays, lamps' glow or
  // weather; the shadows are the main view's.
  drawMirror({ cockpit, scale, place }, ego, viewProj, view, { showScenery, realism, lodScale }) {
    const { gl } = this;
    this.mirrorState ??= { next: 0 };
    const index = mirrorTurn(this.mirrorState, cockpit.mirrors, { mode: this.camera.mode, software: this.software, quality: this.quality,
      scale: this.resolutionScale, visible: mirror => onScreen(viewProj, place(mirror.centre)) });
    if (index === null) return;
    const mirror = cockpit.mirrors[index], seen = mirrorView(mirror);
    const eye = place(seen.eye), target = place(seen.target);
    // The near plane a little past the glass: the rim of the vehicle's own housing stood in the picture as a dark blade. The field
    // is unchanged.
    const vp = multiply(perspective(seen.fovY, seen.aspect, (seen.near + MIRROR_CLEAR_M) * scale, this.built.terrain ? MIRROR_LAND_M : MIRROR_FAR_M), lookAt(eye, target, [0, 0, 1]));
    const own = this.camera.eye;
    this.camera.eye = eye;
    this.cockpit.begin(ego, mirror);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    this.drawSky(vp);
    const staticProgram = this.programs.realism.static, agentProgram = this.programs.realism.agent;
    this.applyUniforms(staticProgram, vp, realism);
    if (this.built.terrain) this.drawLand(staticProgram);
    else this.groundMesh.draw();
    this.farGround.draw();
    if (showScenery) {
      this.cullScenery(vp, eye);
      this.sceneryGround.draw();
      gl.depthMask(false);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-2, -4);
      this.drawSceneryFlat();
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.depthMask(true);
    }
    this.drawStatic(lodScale * MIRROR_LOD);
    this.realStatic.draw();
    for (const deck of this.deckList ?? []) deck.gpu.draw();
    if (showScenery) this.drawSceneryRanges();
    this.drawMirrorTraffic(vp, eye, view);
    this.props.update(vp, eye, lodScale * MIRROR_LOD);
    if (showScenery) this.sceneryProps.update(vp, eye, lodScale * MIRROR_LOD);
    this.applyUniforms(agentProgram, vp, realism);
    this.props.draw();
    if (showScenery) {
      this.sceneryProps.draw();
      this.street.drawSolid();
      this.street.drawTextured(program => this.applyUniforms(program, vp, true), vp);
    }
    this.camera.eye = own;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  // The vehicles and people a mirror sees: those the main view draws close by as they are, the others behind from far levels.
  drawMirrorTraffic(viewProj, eye, view) {
    const { gl } = this;
    // A near body may carry a far-level plate, light bar or battery. Only skip the specific
    // meshes already uploaded in the main pass, including the reflected/saddle variants.
    const close = new Map();
    for (const { asset, agents } of this.near.models.values()) {
      for (const { id } of agents) {
        if (!close.has(id)) close.set(id, new Set());
        close.get(id).add(asset.key.split(":")[0]);
      }
    }
    const groups = new Map();
    const add = (name, instance) => { if (!groups.has(name)) groups.set(name, []); groups.get(name).push(instance); };
    const parked = this.meshReplay && this.meshAssets && this.scenery ? this.street.data?.parked ?? [] : [];
    const released = new Set(view.agents.filter(a => a.source_vehicle_id && (a.rider_role ?? "operator") === "operator")
      .map(a => a.source_vehicle_id));
    const include = (mesh, agent) => {
      if (mesh.extra) include(mesh.extra, agent);
      if (close.get(agent.id)?.has(mesh.key)) return;
      add(this.meshModel(mesh, 1, mesh.frames - 1), { ...agent, ...meshBox(mesh, agent) });
    };
    for (const agent of parked.length ? [...view.agents, ...parked] : view.agents) {
      if (agent.type === "pole" || agent.joints || agent.segments?.length || !agent.position_m) continue;
      const [x, y, z] = agent.position_m;
      const radius = (agent.length_m ?? 2) * 0.6 + 1;
      if (Math.hypot(x - eye[0], y - eye[1]) > MIRROR_FAR_M) continue;
      const at = row => viewProj[row] * x + viewProj[row + 4] * y + viewProj[row + 8] * z + viewProj[row + 12];
      const w = at(3), margin = Math.max(w, 0.1) + radius * 2.5;
      if (w < -radius || Math.abs(at(0)) > margin || Math.abs(at(1)) > margin) continue;
      // The near pass can contain just the longer half. Check by part id so its partner still appears.
      const pair = this.meshReplay && this.meshPair(agent);
      if (pair) {
        for (const { mesh, part } of pair) include(mesh, part);
        continue;
      }
      if (agent.articulation) {
        for (const [name, part] of this.articulatedInstances(agent)) add(name, part);
        continue;
      }
      const bare = !!(agent.parked || agent.rider_separated || released.has(agent.id));
      const looseWheel = releasedWheelPose(agent);
      const mesh = this.meshReplay && !agent.suspension_geometry && !looseWheel ? this.meshFor(agent, bare) : null;
      if (mesh) { include(mesh, agent); continue; }
      if (agent.parked || close.has(agent.id)) continue;
      const base = looseWheel ? "spinning_wheel" : resolveTemplate(this.models, agent, bare);
      const { custom, instance, wheels } = this.bodyInstances(agent, base, null);
      add(custom ?? base, instance);
      if (wheels) for (const wheel of wheels) add(wheelModel(wheel), wheel);
    }
    for (const [name, agents] of groups) {
      const data = this.instanceBuffer(name, agents.length);
      for (let i = 0; i < agents.length; i++) this.writeInstance(data, i, agents[i], view);
      this.models.get(name).upload(data, agents.length);
    }
    this.applyUniforms(this.programs.realism.agent, viewProj, true);
    for (const name of groups.keys()) this.models.get(name).draw();
    const uniforms = this.applyUniforms(this.programs.realism.mesh2, viewProj, true);
    gl.uniform1f(uniforms.uLensLamps, 1);
    this.near.draw(uniforms, "opaque", null);
  }

  rendererName() {
    const info = this.gl.getExtension("WEBGL_debug_renderer_info");
    return String(this.gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : this.gl.RENDERER) ?? "");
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
  renderShadows(groups, radius, size, showScenery, lodScale) {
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
    this.drawStatic(lodScale);
    this.realStatic.draw();
    if (!(this.clipZ < Infinity)) for (const deck of this.deckList ?? []) deck.gpu.draw();
    if (showScenery) {
      // Shadow casters near the focus, independent of the camera frustum.
      const r = radius * 1.3;
      for (const chunk of this.sceneryChunks) {
        if (Math.hypot(chunk.cx - f[0], chunk.cy - f[1]) - chunk.radius < r) this.scenerySolids.drawRange(chunk.first, chunk.count);
      }
      this.sceneryStreet.draw();
      for (const chunk of this.detailChunks) {
        if (chunk.mesh && Math.hypot(chunk.cx - f[0], chunk.cy - f[1]) - chunk.radius < Math.min(r, DETAIL_SHADOW_M)) chunk.mesh.draw();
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
    for (const model of this.proxyModels.values()) model.draw();
    if (this.near?.count) {
      const depthMesh2 = this.programs.realism.depthMesh2, m2 = depthMesh2.uniforms;
      gl.useProgram(depthMesh2.handle);
      gl.uniformMatrix4fv(m2.uViewProj, false, shadowViewProj);
      if (m2.uShadow) gl.uniform1f(m2.uShadow, 0);
      this.near.draw(m2);
      gl.useProgram(depthAgent.handle);
    }
    this.props.draw();
    if (showScenery) this.sceneryProps.draw();
    if (showScenery) this.street.drawSolid();
    if (showScenery) this.street.drawDepth(shadowViewProj);
    this.signs.drawDepth(shadowViewProj, showScenery);
    this.shopSigns?.drawDepth(shadowViewProj, showScenery && this.shopShown);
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
  cullScenery(viewProj, eye, spread = 1) {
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
        const margin = Math.max(cw, 0) * 1.1 + radius * 2.2 * spread;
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
    this.sceneryStreet.draw();
    // Small building parts only near the eye: farther off they are under a pixel wide.
    for (const chunk of this.nearDetail()) chunk.mesh.draw();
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
      // The car a sensor is on lights its own way whatever queue stands ahead: it comes first.
      const d = this.camera.mode === "sensor" && agent.id === this.camera.body.id ? 0 : dx * dx + dy * dy;
      if (d > 160 * 160) continue;
      if (count === max && d >= distances[max - 1]) continue;
      let i = count < max ? count++ : max - 1;
      while (i > 0 && distances[i - 1] > d) {
        distances[i] = distances[i - 1]; this.headRise[i] = this.headRise[i - 1];
        out[i * 4] = out[i * 4 - 4]; out[i * 4 + 1] = out[i * 4 - 3]; out[i * 4 + 2] = out[i * 4 - 2]; out[i * 4 + 3] = out[i * 4 - 1];
        i--;
      }
      const yaw = agent.yaw_rad ?? 0;
      const bounds = this.permanentBodyDeformation ? longitudinalCrushBounds(agent) : null;
      const half = bounds?.front ?? (agent.length_m ?? 4.5) / 2;
      distances[i] = d;
      this.headRise[i] = Math.tan(agent.pitch_rad ?? 0);
      out[i * 4] = p[0] + Math.cos(yaw) * half;
      out[i * 4 + 1] = p[1] + Math.sin(yaw) * half;
      out[i * 4 + 2] = (p[2] ?? 0) + 0.65;
      out[i * 4 + 3] = yaw;
    }
    this.headCount = count;
  }

  // The nearest vehicles with warning lamps light the road and what stands round them, in the colour of the bank that is on.
  collectBeacons(near, timeNs) {
    const f = this.focus, lit = near.filter(agent => agent.beacon && !agent.dimmed)
      .map(agent => [Math.hypot(agent.position_m[0] - f[0], agent.position_m[1] - f[1]), agent])
      .filter(([d]) => d < 160).sort((a, b) => a[0] - b[0]).slice(0, MAX_BEACONS);
    lit.forEach(([, agent], i) => {
      const [left] = beaconBanks(agent.lampSourceId ?? agent.id, timeNs), p = agent.position_m;
      this.beaconData.set([p[0], p[1], (p[2] ?? 0) + (agent.height_m ?? 2) + 0.15, 16], i * 4);
      this.beaconColors.set(BEACON_LIGHT[agent.beacon === "blue" || agent.beacon === "police" && !left ? "blue" : agent.beacon === "amber" ? "amber" : "red"], i * 3);
    });
    this.beaconCount = lit.length;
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
  addDirectors(groups, view, env, compiled) {
    this.laneLines ??= new Map((this.scene?.map?.lanes ?? []).filter(lane => lane.centerline_m?.length >= 2).map(lane => [lane.id, lane.centerline_m]));
    const flashOn = ((view.timeNs ?? 0) / 1e9) % 1 < 0.5;
    for (const figure of directorFigures(view.directors, { night: env.night > 0.5, lanes: this.laneLines })) {
      if (!this.models.has(figure.template)) continue;
      const id = `director:${figure.id}`, { role, arms } = directorArms(figure.template);
      const person = { id, type: `director.${role}`, position_m: figure.position_m, yaw_rad: figure.yaw_rad, height_m: DIRECTOR_HEIGHT_M };
      // A compiled person posed to the gesture, with the flag or baton of the template; else the whole template figure.
      const mesh = compiled ? this.meshFor(person) : null;
      let template = figure.template;
      if (mesh?.near && mesh.joints) {
        this.near.add(mesh, { ...person, ...meshBox(mesh, person), arms });
        template = `prop_${figure.template}`;
        if (!this.models.has(template)) continue;
      }
      let list = groups.get(template);
      if (!list) groups.set(template, list = []);
      list.push({ id, type: "director", position_m: figure.position_m, yaw_rad: figure.yaw_rad,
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

  writeInstance(data, index, agent, view, shadow = false) {
    const o = index * 16;
    const position = agent.position_m;
    const rigid = agent.rigidPose ?? releasedWheelPose(agent);
    const patch = agent.type === "mounted_wheel" ? agent.beam_tread_patch : null;
    const axleSpin = agent.type === "mounted_wheel" && Number.isFinite(agent.spin_angle_rad) ? agent.spin_angle_rad : null;
    // The realistic view paints vehicles in street colours; the type colours stay for the plain view and the other colour modes.
    const colours = this.realism && view.colorMode === "type" ? "natural" : view.colorMode;
    const rgb = rigid ? rigid.quaternion.slice(1) :
      patch ? patch.normal : this.rgb(agent.cloth ?? this.agentColor(agent, colours, view.drivingFocus?.id));
    let flags = 0;
    if (agent.brake) flags |= 1;
    if (agent.id === view.selectedId) flags |= 2;
    if (!view.sensor && (agent.behavior === "collided" || agent.contact)) flags |= 4;
    if (!view.sensor && agent.dimmed) flags |= 8;
    if (agent._fade < 1) flags |= 16;
    if (agent.nativeSuspensionPivot) flags |= 32;
    if (agent.cloth) flags |= 4096;
    if (agent.parked) flags |= 8192;
    const lampId = agent.lampSourceId ?? agent.id;
    if (agent.beacon) {
      const [left, right] = beaconBanks(lampId, view.timeNs);
      flags |= (left ? 1024 : 0) | (right ? 2048 : 0);
    }
    const yaw = agent.yaw_rad ?? 0;
    const roll = agent.roll_rad ?? 0;
    let [x, y, z] = position;
    let length = agent.length_m, width = agent.width_m, height = agent.height_m ?? DEFAULT_HEIGHT[agent.type] ?? 1.5;
    const compression = agent.tyre_compression_m ?? 0;
    const rim = agent.wheel_rim_radius_m ?? 0;
    if (agent.type === "mounted_wheel" && (compression > 0 || rim > 0)) flags |= 64;
    if (patch) flags |= 128;
    if (axleSpin !== null) flags |= 256;
    if (rigid) flags |= 512;
    let pitch = agent.pitch_rad ?? 0;
    // body_bounds_m (body frame: forward, left, up) replaces the nominal box: a deformed envelope, or a
    // struck pedestrian lying on the road. Suppress the generic shader dent when the mesh already uses the native envelope.
    const bounds = agent.body_bounds_m;
    let envelope = agent.nativeBodyMesh === true;
    if (!envelope && bounds?.min && bounds?.max) {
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
    if (!shadow && agent.nativeSuspensionPivot) {
      // Match the mesh's yaw–pitch–roll order around the solver's sprung mass center.
      const [px, py, pz] = agent.nativeSuspensionPivot;
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      const cr = Math.cos(roll), sr = Math.sin(roll);
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      const dx = x - position[0], dy = y - position[1];
      const forward = cy * dx + sy * dy - px;
      const left = cy * dy - sy * dx - py;
      const up = z - position[2] - pz;
      const rolledUp = sr * left + cr * up;
      const rx = px + cp * forward - sp * rolledUp;
      const ry = py + cr * left - sr * up;
      x = position[0] + cy * rx - sy * ry;
      y = position[1] + sy * rx + cy * ry;
      z = position[2] + pz + sp * forward + cp * rolledUp;
    }
    if (!shadow && Number.isFinite(agent.roll_axis_height_m)) {
      const arm = agent.roll_axis_height_m;
      const shift = arm * Math.sin(roll) + (agent.roll_axis_offset_m?.[0] ?? 0);
      x -= Math.sin(yaw) * shift;
      y += Math.cos(yaw) * shift;
      z += arm * (1 - Math.cos(roll)) + (agent.roll_axis_offset_m?.[1] ?? 0);
    }
    if (!shadow && agent.pitch_pivot_m?.length === 3) {
      const [pivotX, , pivotZ] = agent.pitch_pivot_m;
      const along = (agent.axle_mesh_offset_m ?? 0) - pivotX;
      const vertical = z - position[2] - pivotZ;
      const c = Math.cos(pitch), s = Math.sin(pitch);
      const shift = pivotX + along * c - vertical * s;
      x += Math.cos(yaw) * shift;
      y += Math.sin(yaw) * shift;
      z = position[2] + pivotZ + along * s + vertical * c;
    } else if (!shadow && Number.isFinite(agent.axle_mesh_offset_m)) {
      x += Math.cos(yaw) * agent.axle_mesh_offset_m;
      y += Math.sin(yaw) * agent.axle_mesh_offset_m;
    }
    if (!shadow && Number.isFinite(agent.pitch_axis_height_m)) {
      const arm = agent.pitch_axis_height_m;
      const shift = arm * Math.sin(pitch);
      x += Math.cos(yaw) * shift;
      y += Math.sin(yaw) * shift;
      z += arm * (1 - Math.cos(pitch)) + agent.suspension_heave_m;
    } else if (!shadow && Number.isFinite(agent.suspension_heave_m)) {
      z += agent.suspension_heave_m;
    }
    if (!shadow && Number.isFinite(agent.axle_elevation_m)) z = agent.axle_elevation_m;
    if (!shadow && agent.axle_wheel_side) {
      // Place the hub on the rigid axle. Scale the tyre about that hub using the
      // native tread deflection so a supported tyre reaches the road surface.
      const radius = TRAILER_AXLE_MESH_RADIUS;
      const side = agent.axle_wheel_side * width * TRAILER_AXLE_MESH_HALF_TRACK;
      const cr = Math.cos(roll), sr = Math.sin(roll), cp = Math.cos(pitch);
      const unloaded = height;
      height = Math.max(0.65 * unloaded, Math.min(1.35 * unloaded, unloaded - agent.tread_offset_m / (radius * Math.max(0.35, cr * cp))));
      const bottom = radius * (unloaded - height);
      const lateral = side * cr - bottom * sr, vertical = side * sr + bottom * cr;
      const along = -vertical * Math.sin(pitch);
      x += Math.cos(yaw) * along - Math.sin(yaw) * lateral;
      y += Math.sin(yaw) * along + Math.cos(yaw) * lateral;
      z += vertical * cp;
    }
    if (rigid) [x, y, z] = rigid.center;
    data[o] = x;
    data[o + 1] = y;
    data[o + 2] = z + (shadow ? 0.05 : 0);
    data[o + 3] = yaw;
    data[o + 4] = shadow ? length * 1.02 : length;
    data[o + 5] = shadow ? width * 1.08 : width;
    data[o + 6] = height;
    data[o + 7] = rigid ? rigid.quaternion[0] : patch ? patch.plane_m : pitch;
    data[o + 8] = rgb[0];
    data[o + 9] = rgb[1];
    data[o + 10] = rgb[2];
    data[o + 11] = flags;
    data[o + 12] = roll;
    // Wheels use the two lamp slots for contact-patch compression and hub face scale.
    data[o + 13] = (flags & 64) ? compression :
      agent.indicator === "hazard" || agent.damage?.disabled && !TWO_WHEELS.has(agent.type) ? 2 : agent.indicator === "left" ? -1 : agent.indicator === "right" ? 1 : 0;
    data[o + 14] = (flags & 64) ? (rim > 0 ? Math.min(1, rim / (0.31 * height)) : 1) : blinkOn(lampId, view.timeNs) ? 1 : 0;
    const wheelMask = detachedWheelMask(agent);
    data[o + 15] = axleSpin !== null ? axleSpin % (2 * Math.PI) :
      (shadow || envelope ? 0 : packDamage(agent.damage)) | (wheelMask << 16);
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

  // A zebra's globes flash (TSRGD S14 13(1)), neither it nor TSM ch.6 giving a rate or a phase between the two: once a second,
  // half of it lit, all together (assumed). On simulation time like the lamps; a paused picture has them lit.
  belishaLit(view) {
    return !!view.paused || ((view.timeNs ?? performance.now() * 1e6) / 1e9) % 1 < 0.5;
  }

  // One key for everything the state overlay draws; the overlay is rebuilt only when it changes.
  overlaySignature(view) {
    let text = `${this.sceneSerial}|${view.sensor ? "sensor" : ""}`;
    if (this.built?.belisha?.length) text += `b${this.belishaLit(view) ? 1 : 0}|`;
    for (const key in view.signals ?? {}) text += `${key}:${this.resolveSignal(view.signals[key]?.state, view.timeNs)};`;
    // A walk group in clearance flashes its green figure or orange hand (same period): rebuild on each flash.
    if (Object.values(view.signals ?? {}).some(signal => signal?.state === "yellow")) text += `f${pedestrianLamps("yellow", view.timeNs ?? performance.now() * 1e6).green ? 1 : 0}`;
    for (const head of this.built?.signalHeads ?? []) if (head.style?.clearance === "flash-red") text += `c${countdownSeconds(view.signals?.[head.groupId], view.timeNs, view.stepNs) ?? ""}`;
    text += `|${(view.closedLaneIds ?? []).join(",")}|${(view.weather?.volumes ?? []).length}|${view.realismActive ? 1 : 0}`;
    for (const crossing of view.railCrossings ?? []) text += `|r${crossing.id}:${crossing.phase}:${this.resolveRail(crossing.phase, view.timeNs)}`;
    for (const section of view.singleLane ?? []) text += `|s${section.id}:${section.permitted_movement_id ?? ""}`;
    for (const state of view.laneStates ?? []) text += `|l${state.laneId}:${state.kind}:${state.center ? state.center.map(v => Math.round(v * 2)).join(",") : ""}`;
    for (const patch of view.surfacePatches ?? []) text += `|p${patch.id}:${patch.kind}:${patch.min_m}:${patch.max_m}`;
    text += `|z${(view.restrictionIds ?? []).join(",")}`;
    return text;
  }

  // In a sensor's picture (view.sensor) only what stands or lies on the road: no tint, bar or outline that tells the state.
  buildStateOverlays(view, opaque, transparent) {
    const signals = view.signals ?? {};
    this.lampDots = [];
    // Lit lamps: in the realistic picture what a camera would see of them, else the plain colours.
    const real = view.realismActive, candela = countryData(this.country).lampIntensity_cd, paint = light => [...lampPaint(light), 3];
    const lampOf = (colors, lamp) => real ? paint(roundLamp(lamp, candela[lamp])) : emissive(colors[lamp]);
    const dotOf = (colors, lamp) => real ? lampShown(roundLamp(lamp, candela[lamp])) : hexToRgb(colors[lamp]);
    const handOf = ({ colors, luminance_cd_m2: bright }, lamp) => real ? paint(lampLight(lamp === "red" ? "orange" : "white", bright[lamp])) : emissive(colors[lamp]);
    // Just over the painted globe.
    if (this.built.belisha && this.belishaLit(view)) for (const at of this.built.belisha) belishaGlobe(opaque, at, 0.153, real ? paint(globeLamp()) : emissive("#ffb41a"));
    const stateOf = groupId => this.resolveSignal(signals[groupId]?.state ?? "unknown", view.timeNs);
    for (const head of this.built.signalHeads) {
      const state = head.derived ? derivedWalkState(head.derived, id => signals[id]?.state) : stateOf(head.groupId);
      const at = equipmentFrame(head.base, head.yaw);
      if (head.kind === "vehicle") {
        const permissive = state === "permissive_green";
        const lit = litLamps(head, stateOf);
        for (const [lamp, lateral, z] of head.face.lamps) {
          const on = lit.includes(lamp), tone = on && lampOf(head.colors ?? SIGNAL_RGB, lamp);
          // An arrow lamp is a dark glass with a lit arrow on it.
          addSignalLens(opaque, at, head.face, lateral, z, on && !head.face.arrow ? tone : color(SIGNAL_RGB.off));
          if (on && head.face.arrow) addArrowLamp(opaque, at, head.face, lateral, z, head.face.arrow, tone);
        }
        for (const point of lampPoints(head, lit)) this.lampDots.push(...point.position, ...point.normal, ...dotOf(head.colors ?? SIGNAL_RGB, point.lamp), point.diameter);
        // The coloured stop-line band is a reading aid, not a road marking: left out of the realistic view.
        if (head.line?.length >= 2 && state !== "unknown" && !view.realismActive) {
          const rgb = SIGNAL_RGB[state === "red_yellow" ? "red" : vehicleLamps(state)[0]] ?? SIGNAL_RGB.unknown;
          transparent.band(head.line, 0.6, [...hexToRgb(rgb), 0.55], 0.06, permissive ? [0.5, 0.4] : null);
        }
      } else {
        // The clearance interval ("yellow" for a walk group) is shown the country's way (signal-styles.js).
        const lamps = pedestrianLamps(state, view.timeNs ?? performance.now() * 1e6, head.style?.clearance);
        const left = head.style?.clearance === "flash-red" ? countdownSeconds(signals[head.groupId], view.timeNs, view.stepNs) : null;
        for (const face of (head.faces ?? [head.yaw, head.yaw + Math.PI]).map(yaw => equipmentFrame(head.base, yaw))) {
          if (left !== null) addCountdown(opaque, face, left, handOf(head.style, "red"));
          for (const [lamp, z] of PEDESTRIAN_LAMPS.positions) {
            if (!head.style?.square) addSignalLens(opaque, face, PEDESTRIAN_LAMPS, 0, z, color(SIGNAL_RGB.off));
            if (lamps[lamp]) addPedestrianFigure(opaque, face, lamp, z, head.style?.symbol === "hand" ? handOf(head.style, lamp) : lampOf(head.style?.colors ?? SIGNAL_RGB, lamp), head.style?.symbol);
          }
        }
      }
    }

    for (const id of view.closedLaneIds ?? []) {
      const geometry = this.built.geometries.get(id);
      if (!geometry) continue;
      const { left, right } = offsetPolyline(geometry.center, geometry.width * 0.45, -geometry.width * 0.45);
      if (!view.sensor) transparent.strip(left, right, [0.9, 0.3, 0.22, 0.35], 0.07);
      let travelled = 0;
      for (let i = 1; i < geometry.center.length && travelled < 48; i++) {
        const a = geometry.center[i - 1];
        const b = geometry.center[i];
        travelled += Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (i % 2) continue;
        const base = [b[0], b[1], b[2] + 0.037];
        const at = dz => [b[0], b[1], b[2] + dz];
        const orange = color("#ea6a2a");
        opaque.limb(b, at(0.04), 0.20, color("#3d3c39"), 0.20, 10);
        opaque.limb(base, at(0.41), 0.162, orange, 0.09, 12);
        opaque.limb(at(0.41), at(0.55), 0.09, emissive("#f4f1e8"), 0.063, 12);
        opaque.limb(at(0.55), at(0.73), 0.063, orange, 0.028, 12);
      }
    }

    // Rail crossings: arm raised when open, lowered across the lane otherwise; lamps by phase; the crossing
    // movement is tinted red while a train occupies it (trains carry no geometry, so the strip is their proxy).
    const railPhase = new Map((view.railCrossings ?? []).map(crossing => [crossing.id, crossing.phase]));
    for (const head of this.built.railHeads ?? []) {
      const phase = railPhase.get(head.crossingId) ?? "open";
      const lamp = this.resolveRail(phase, view.timeNs);
      const at = equipmentFrame(head.base, head.yaw);
      for (const lateral of RAIL_LAMPS.offsets) {
        addSignalLens(opaque, at, RAIL_LAMPS, lateral, RAIL_LAMPS.height, lamp === "off" ? color(SIGNAL_RGB.off) : lampOf(SIGNAL_RGB, lamp));
      }
      const armLength = head.width + 0.4;
      const station = t => phase === "open" ? at(0, 0, 1.05 + armLength * t) : at(0, armLength * t, 1.05);
      const boundaries = [0, 3 / 16, 5 / 16, 7 / 16, 9 / 16, 11 / 16, 13 / 16, 1];
      for (let k = 1; k < boundaries.length; k++) {
        opaque.limb(station(boundaries[k - 1]), station(boundaries[k]), 0.05, color(k % 2 ? "#e7e3d3" : "#c8322a"), 0.05, 10);
      }
      if (phase === "occupied" && !view.sensor) {
        const { left: l, right: r } = offsetPolyline(head.path, head.width * 0.5, -head.width * 0.5);
        transparent.strip(l, r, [0.9, 0.3, 0.22, 0.35], 0.07);
      }
    }

    // Single-lane yield bars: green for the movement allowed in, red for the one that must wait, amber when
    // nobody holds the permission (the neck may still be occupied).
    const permitted = new Map((view.singleLane ?? []).map(section => [section.id, section.permitted_movement_id]));
    for (const head of view.sensor ? [] : this.built.singleLaneHeads ?? []) {
      if (!permitted.has(head.sectionId)) continue;
      const allowed = permitted.get(head.sectionId);
      const rgb = allowed === head.movementId ? SIGNAL_RGB.green : allowed ? SIGNAL_RGB.red : "#e0b65a";
      transparent.band(head.line, 0.45, [...hexToRgb(rgb), 0.75], 0.07);
    }

    // Lane states: incident restrictions (amber), incident reports (dashed amber) and local blockages around
    // a wreck or loose object (amber, never red, so "blocked by a body" is not read as "closed by control").
    // Not in the realistic view: the tint reads there as paint (§173 yellow box) that is not on the road.
    for (const state of view.realismActive ? [] : view.laneStates ?? []) {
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
      if (!view.sensor) transparent.band([...corners, corners[0]], 0.14, [0.95, 0.7, 0.25, 0.85], 0.07, [1, 0.6]);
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
        transparent.limb(from, to, 0.06, marks.postRgba, 0.06, 12);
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
      const [x, y, z] = point.position;
      const paint = emissive(point.type === "lidar" ? "#3fe0d0" : "#b28cff");
      opaque.limb([x, y, z - 0.055], [x, y, z + 0.055], 0.11, paint, 0.11, 16);
    }
    // Articulated pedestrians: shank and thigh (both legs as one), trunk with arms in the clothing colour, head.
    for (const agent of view.articulated ?? []) {
      const clothing = [...this.rgb(this.agentColor(agent, view.colorMode)), 1];
      for (const { name, from_m: from, to_m: to, radius_m: radius } of agent.segments) {
        if (name === "head") {
          opaque.limb(from, v3.lerp(from, to, 0.25), radius * 0.45, LIMB_COLORS.skin, radius * 0.45);
          opaque.limb(v3.lerp(from, to, 0.2), to, radius, LIMB_COLORS.skin, radius * 0.8);
        } else if (name === "trunk") opaque.limb(from, to, radius * 0.85, clothing, radius);
        else if (name === "arm") opaque.limb(from, to, radius * 1.1, clothing, radius);
        else if (name === "hand") opaque.limb(from, to, radius, LIMB_COLORS.skin, radius * 0.7);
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

    // Maneuver rings only for nearby, fully drawn agents (bounded for very large scenes), and only in the plain view: nothing in the
    // street looks like that. The realistic view keeps one thin ring where a contact happened.
    const ringAgents = view.nearAgents ?? view.agents;
    for (let i = 0; i < ringAgents.length && i < 600 && !view.realismActive; i++) {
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
      if (view.realismActive) { if (marker.kind === "contact") ring(marker.position, 1.2, [...rgb, 0.6 * fade], 0.06); continue; }
      ring(marker.position, 1.6 + marker.age * 1.2 + pulse * 0.4, [...rgb, 0.8 * fade], 0.32);
      if (marker.kind === "contact") {
        const [x, y, z] = marker.position;
        transparent.limb([x, y, z + 0.2], [x, y, z + 6.2], 0.09, [...rgb, 0.55 * fade], 0.09, 12);
      }
    }
    if (selected && view.drivingFocus) {
      const [x, y, z] = selected.position_m;
      const length = selected.length_m / 2 + 0.38, width = selected.width_m / 2 + 0.34;
      const c = Math.cos(selected.yaw_rad), s = Math.sin(selected.yaw_rad);
      const outline = [[-length, -width], [length, -width], [length, width], [-length, width], [-length, -width]]
        .map(([forward, side]) => [x + forward * c - side * s, y + forward * s + side * c, z]);
      transparent.band(outline, 0.13, emissive(DRIVING_FOCUS, 0.95), 0.095);
    } else if (selected && this.camera.mode !== "ego") {   // from the seat the ring would read as paint on the road
      ring(selected.position_m, Math.max(selected.length_m, selected.width_m) * 0.7 + 0.6, [1, 0.74, 0.42, 0.9], 0.22, 0.1);
    }
  }

  pick(x, y, agents) {
    if (!this.viewProj) return null;
    let best = null;
    let bestDistance = 22;
    for (const agent of agents) {
      const height = (agent.height_m ?? DEFAULT_HEIGHT[agent.type] ?? 1.5) / 2;
      const world = agent.type === "pole" ? poleMidpoint(agent) :
        [agent.position_m[0], agent.position_m[1], agent.position_m[2] + height];
      const points = [world];
      if (agent.type === "pole") {
        points.push(...poleHousingInstances(agent).map(part => part.position_m));
        const plate = poleSlipbaseInstance(agent);
        if (plate) points.push(v3.add(plate.position_m, [0, 0, plate.height_m]));
        const upper = poleSlipbaseUpperInstance(agent);
        if (upper) for (const [forward, side] of upper.rim_xy_m) {
          points.push(v3.add(upper.position_m, rotateByQuaternion(upper.rigidPose.quaternion, [forward, side, 0])));
        }
        for (const tube of poleTubeInstances(agent)) {
          for (const fraction of [-0.5, -0.25, 0, 0.25, 0.5]) points.push(v3.add(tube.position_m, v3.scale(tube.axis_m, fraction)));
        }
      }
      for (const target of points) {
        const point = this.project(target);
        if (!point) continue;
        const distance = Math.hypot(point[0] - x, point[1] - y);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = agent.id;
        }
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
