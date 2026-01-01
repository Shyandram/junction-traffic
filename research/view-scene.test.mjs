import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import { createMixedCorridor } from "./corridor-example.mjs";
import { createCrosswalkWeatherScenario } from "./corridor-weather-experiment.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { renderSceneSvg } from "./view-scene.mjs";
import { initialFrame, frameMessage, sceneMessage } from "./world-stream.mjs";

const VIEWER = "research/view-scene.mjs";

function atTick(scenario, tick) {
  const world = new CorridorWorld();
  let frame = initialFrame(world.reset(scenario));
  for (let index = 0; index < tick; index++) frame = frameMessage(world.step());
  return { scene: sceneMessage(scenario), frame };
}

function projectedActor(svg, id) {
  const [, cx, cy] = new RegExp(`<circle data-agent="${id}" cx="([^\"]+)" cy="([^\"]+)"`).exec(svg);
  return [Number(cx), Number(cy)];
}

test("profiles and oblique drawings separate elevated roads from coincident ground actors", () => {
  const { scene, frame } = atTick(createMixedCorridor(), 750);
  const make = (id, z) => ({ id, type: "car", valid: true, position_m: [270, 0, z], yaw_rad: 0 });
  const observation = { ...frame.observation, agents: [make("deck-car", 9), make("ground-car", 0)] };
  const previous = JSON.stringify({ scene, observation });
  const top = renderSceneSvg(scene, observation, { view: "top" });
  const oblique = renderSceneSvg(scene, observation, { view: "oblique" });
  const profile = renderSceneSvg(scene, observation, { view: "profile" });

  assert.deepEqual(projectedActor(top, "deck-car"), projectedActor(top, "ground-car"));
  for (const svg of [oblique, profile]) {
    const [deckX, deckY] = projectedActor(svg, "deck-car");
    const [groundX, groundY] = projectedActor(svg, "ground-car");
    assert.equal(deckX, groundX);
    assert(deckY < groundY);
    assert.match(svg, /data-road-class="bridge"/);
    assert.match(svg, /data-road-class="tunnel"/);
  }
  assert.match(profile, /East–Up/);
  assert.equal(JSON.stringify({ scene, observation }), previous);
});

test("ego projects forward with near-plane clipping while follow keeps its target visible", () => {
  const { scene, frame } = atTick(createMixedCorridor(), 750);
  const make = (id, east, type = "car", valid = true) => ({ id, type, valid, position_m: [east, 0, 1.75], yaw_rad: 0 });
  const observation = { ...frame.observation, agents: [
    make("focus", 105), make("behind", 40), make("ahead", 125, "motorcycle"), make("missing", 110, "car", false),
  ] };
  const ego = renderSceneSvg(scene, observation, { view: "ego", agent: "focus" });
  const follow = renderSceneSvg(scene, observation, { view: "follow", agent: "focus" });

  assert.doesNotMatch(ego, /data-agent="(?:focus|behind|missing)"/);
  assert.match(ego, /data-agent="ahead"/);
  assert.match(follow, /data-agent="focus"/);
  assert.match(ego, /data-road-class="town"/);
  assert.doesNotMatch(ego + follow, /\b(?:NaN|Infinity)\b/);
  assert.throws(() => renderSceneSvg(scene, observation, { view: "ego", agent: "missing" }), /valid.*missing/i);
});

test("the SVG uses weather and local sensor readings from the exact selected tick", () => {
  const { scene, frame } = atTick(createCrosswalkWeatherScenario({ fog: true }), 180);
  const svg = renderSceneSvg(scene, frame.observation, { view: "top" });
  assert.match(svg, /data-tick="180"/);
  assert.match(svg, /data-weather="ground-fog"/);
  assert.match(svg, /data-measurement="crosswalk-lidar"/);
  assert.match(svg, /data-measurement="crosswalk-radar"/);
  assert.match(svg, /crosswalk-lidar · 1 returns/);

  const stale = { ...frame.observation, tick: 181 };
  const staleSvg = renderSceneSvg(scene, stale, { view: "top" });
  assert.doesNotMatch(staleSvg, /data-measurement=/);
  const ambient = { ...stale, weather: { volumes: [], ambient: { condition: "fog", visibility_m: 12 } } };
  assert.match(renderSceneSvg(scene, ambient, { view: "top" }), /Weather · fog, 12 m visibility/);
});

test("mounted lidar and radar markers use the sampled 3D sensor basis in both projections", () => {
  const { scene, frame } = atTick(createMixedCorridor(), 0);
  const mountedScene = { ...scene, range_sensors: { sensors: [
    { id: "moving-lidar", type: "lidar", position_m: [10, 10, 10], yaw_rad: 0 },
  ] } };
  const pose = { position_m: [260, -5, 6], basis_enu: [[0, 0, 1], [0, 1, 0], [-1, 0, 0]] };
  const sensorReading = { mount_agent_id: "host", tick: frame.observation.tick, time_ns: frame.observation.time_ns, pose };
  const mark = (id, position_m) => ({ id, position_m, type: "car", valid: true });
  const observation = { ...frame.observation, agents: [
    mark("host", [80, 5, 0]), mark("lidar-target", [256, -3, 9]), mark("radar-target", [257, -3, 7]),
  ], range_measurements: [
    { ...sensorReading, type: "lidar", sensor_id: "moving-lidar", points: [{ position_m: [3, 2, 4] }] },
    { ...sensorReading, type: "radar", sensor_id: "moving-radar", detections: [
      { range_m: Math.sqrt(14), azimuth_rad: Math.atan2(2, 1), elevation_rad: Math.atan2(3, Math.sqrt(5)) },
    ] },
  ] };
  for (const view of ["top", "profile"]) {
    const svg = renderSceneSvg(mountedScene, observation, { view });
    const [lidar, radar] = [...svg.matchAll(/<circle data-measurement="moving-(?:lidar|radar)" cx="([^"]+)" cy="([^"]+)"/g)]
      .map(([, x, y]) => [Number(x), Number(y)]);
    assert.deepEqual(lidar, projectedActor(svg, "lidar-target"));
    assert.deepEqual(radar, projectedActor(svg, "radar-target"));
  }
});

test("unavailable or poseless samples cannot fall back to a mounted or tilted sensor definition", () => {
  const { scene, frame } = atTick(createMixedCorridor(), 0);
  const makeSensor = (id, extra = {}) => ({ id, type: "lidar", position_m: [256, 0, 0], yaw_rad: 0, ...extra });
  const mountedScene = { ...scene, range_sensors: { sensors: [
    makeSensor("missing-host"), makeSensor("pose-missing"), makeSensor("mounted-definition", { mount: { agent_id: "host" } }),
    makeSensor("tilted-definition", { pitch_rad: 0.25 }), makeSensor("stale"),
  ] } };
  const sample = { type: "lidar", time_ns: 0, points: [{ position_m: [2, 1, 0] }] };
  const observation = { ...frame.observation, agents: [
    { id: "host", type: "car", valid: true, position_m: [130, 0, 0], yaw_rad: 0 },
  ], range_measurements: [
    { ...sample, sensor_id: "missing-host", mount_agent_id: "host", tick: 0, status: "mount_unavailable", points: [] },
    { ...sample, sensor_id: "broken", mount_agent_id: "host", tick: 0, status: "mount_damaged", points: [] },
    { ...sample, sensor_id: "pose-missing", mount_agent_id: "host", tick: 0 },
    { ...sample, sensor_id: "mounted-definition", tick: 0 },
    { ...sample, sensor_id: "tilted-definition", tick: 0 },
    { ...sample, sensor_id: "stale", mount_agent_id: "host", tick: 1, pose: { position_m: [256, 0, 0],
      basis_enu: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] } },
  ] };
  const svg = renderSceneSvg(mountedScene, observation);
  assert.match(svg, /missing-host · mount unavailable/);
  assert.match(svg, /broken · mount damaged/);
  assert.doesNotMatch(svg, /data-measurement=|stale ·/);
});

test("the SVG displays optional map attribution as plain text", () => {
  const { scene, frame } = atTick(createMixedCorridor(), 0);
  const draw = attribution => renderSceneSvg({ ...scene, map: { ...scene.map, attribution } }, frame.observation);
  const svg = draw("© Map & <source>");

  assert.match(svg, /<text\b[^>]*>© Map &amp; &lt;source&gt;<\/text>/);
  assert.doesNotMatch(svg, /<source>/);
  assert.equal(draw("  \t"), renderSceneSvg(scene, frame.observation));
});

test("the standalone command renders the requested protocol frame and escapes source labels", () => {
  const scenario = createMixedCorridor();
  scenario.manifest.scenario_id = `special & <script> " ' name`;
  const { scene, frame } = atTick(scenario, 750);
  const input = [scene, frame].map(message => JSON.stringify(message)).join("\r\n");
  const run = args => spawnSync(process.execPath, [VIEWER, ...args], { input, encoding: "utf8" });
  const actual = run(["--tick", "750", "--view", "oblique"]);

  assert.equal(actual.status, 0, actual.stderr);
  assert.match(actual.stdout, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  assert.match(actual.stdout, /data-view="oblique" data-tick="750"/);
  assert.match(actual.stdout, /special &amp; &lt;script&gt; &quot; &apos; name/);
  assert.doesNotMatch(actual.stdout, /<script>/);
  const absent = run(["--tick", "751", "--view", "top"]);
  assert.equal(absent.status, 1);
  assert.match(absent.stderr, /Tick 751 was not found/);
  assert.equal(absent.stdout, "");
});
