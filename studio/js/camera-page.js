// The page behind the cameras of driving programs (studio/camera.html, opened by port/camera/service.mjs in a headless browser):
// no window, no buttons. It draws the core's frames as fixed cameras see them and hands over the bare pixels.
import { PLACES } from "./places.js";
import { loadStudioMeshes } from "./render/mesh-assets.js";
import { Renderer } from "./render/renderer.js";
import { sensorSpec } from "./render/sensor-camera.js";
import { loadScenery } from "./scenery/osm-scenery.js";
import { CameraInstants } from "./sources/camera-instants.js";
import { bodiesOf, towLinks } from "./sources/common.js";

const pause = ms => new Promise(done => setTimeout(done, ms));
let renderer = null, shown = null, drive = null, pixels = new Uint8Array(0);

// Everything a picture needs is there before the first one: a tree or a wall that came later would be a change nobody drove past.
async function settled(what, ready) {
  for (const started = performance.now(); !ready(); await pause(5)) if (performance.now() - started > 240_000) throw new Error(`${what} did not load`);
}

async function start() {
  const made = new Renderer(document.createElement("canvas"));
  made.setTier("detailed");
  made.setQuality("high");
  if (!made.setRealism(true)) throw new Error(`the realistic view cannot be drawn here: ${made.realismError}`);
  made.setMeshAssets(await loadStudioMeshes());
  renderer = made;
}

// options: { scene, place: { id } | { area: { snapshot } }, cameras, time_of_day_h, vehicle }
async function open({ scene, place = {}, cameras, time_of_day_h: hour = null, vehicle = "ego" }) {
  const started = performance.now();
  const specs = cameras.map(sensorSpec);
  if (new Set(specs.map(spec => spec.name)).size !== specs.length) throw new Error("two cameras have the same name");
  if (!renderer) await start();
  const snapshot = place.area?.snapshot ?? PLACES.find(row => row.id === place.id)?.snapshots[0]?.path ?? null;
  const key = JSON.stringify([scene.map, snapshot]);
  if (shown !== key) {
    shown = null;
    const scenery = snapshot && await loadScenery(`/studio-api/osm-file/${encodeURIComponent(snapshot)}`, scene);
    // The road as it is: tunnels with their roofs, no guides, no tint that explains.
    renderer.setScene(scene, { showGuides: false, tunnelCutaway: false, mergeTint: false }, { scenery });
    renderer.finishScenery();
    shown = key;
  }
  renderer.forgetMotion();
  const loading = part => part.state === "idle" || part.state === "loading";
  if (snapshot) renderer.street.load();
  await settled("the textures", () => ![renderer.surfaces, renderer.surfaces.walls, ...(snapshot ? [renderer.street] : [])].filter(Boolean).some(loading));
  await settled("the parked vehicles", () => renderer.wantMeshes(scene, renderer.street.data?.parked ?? []));
  drive = { scene, specs, hour, vehicle, instants: new CameraInstants(scene) };
  // What this copy of the project has not got is drawn plainly: a driving program should know.
  const missing = [["textures", renderer.surfaces.state], ["walls", renderer.surfaces.walls?.state], ["vehicles", renderer.meshAssets ? "ready" : "absent"],
    ["surroundings", snapshot ? "ready" : "absent"],
    ["street", snapshot ? renderer.street.state : "ready"]].filter(([, state]) => state !== "ready").map(([name]) => name);
  return { renderer: renderer.rendererName(), missing, open_ms: Math.round(performance.now() - started) };
}

const viewOf = (observation, { scene, hour }) => ({
  agents: bodiesOf(observation), signals: observation.signals, timeNs: observation.time_ns, stepNs: scene.manifest?.step_ns,
  closedLaneIds: observation.closed_lane_ids, railCrossings: observation.rail_crossings ?? null, directors: observation.directors ?? null,
  surfacePatches: observation.surface_patches ?? null, restrictionIds: observation.active_lane_change_restriction_ids ?? null,
  tows: towLinks(observation), skids: observation.skids ?? null, weather: observation.weather ?? null,
  timeOfDay: hour ?? observation.weather?.ambient?.time_of_day_h ?? 13, colorMode: "natural", showShadows: true,
  layers: { overlapFade: false },
});

// The pictures of one core frame, posted to `to` as they lie in the graphics memory: RGBA, lowest row first, one after the other.
// Without the vehicle (it has left) there is no picture of that instant.
async function draw(text, to) {
  const { gl } = renderer, started = performance.now();
  const shots = drive.instants.add(JSON.parse(text)).flatMap(observation => {
    const view = viewOf(observation, drive), body = view.agents.find(agent => agent.id === drive.vehicle);
    return body ? drive.specs.map(spec => ({ view, body, spec })) : [];
  });
  const bytes = shots.reduce((sum, { spec }) => sum + spec.width * spec.height * 4, 0);
  if (pixels.length < bytes) pixels = new Uint8Array(bytes);
  let at = 0;
  for (const { view, body, spec } of shots) {
    await settled("a vehicle's shape", () => renderer.wantMeshes(drive.scene, view.agents));
    // Drawn and read in one go: the canvas is empty again afterwards. Some shapes are only asked for while drawing.
    for (renderer.renderSensor(view, spec, body); renderer.stats.awaited; renderer.renderSensor(view, spec, body)) await pause(5);
    gl.readPixels(0, 0, spec.width, spec.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels, at);
    at += spec.width * spec.height * 4;
  }
  if (gl.isContextLost()) throw new Error("the graphics card was lost");
  const about = { pictures: shots.map(({ view, spec }) => ({ camera: spec.name, time_ns: view.timeNs, width: spec.width, height: spec.height })),
    draw_ms: performance.now() - started };
  await fetch(`${to}?${encodeURIComponent(JSON.stringify(about))}`, { method: "POST", mode: "no-cors", body: pixels.subarray(0, bytes) });
}

globalThis.cameraPage = { open, draw, renderer: () => renderer };
