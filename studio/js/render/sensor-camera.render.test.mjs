// A camera fixed to a vehicle (sensor-camera.js) on a real WebGL2. Where the paint lies is worked out here from the map with the
// pinhole formula alone, and looked for in the pixels; nothing of the renderer's matrices is used. Also: no reading aids, the
// own car is not in its own picture, and a camera's picture does not depend on the others.
// Needs a headless Chromium (CHROME or the Playwright cache); skipped without one. JUNCTION_CAMERA_ANGLE=vulkan draws on the graphics card.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { sensorSpec } from "./sensor-camera.js";
import { edgeOffsets, project } from "./sensor-geometry.mjs";

const cache = join(homedir(), ".cache", "ms-playwright");
const chrome = (process.env.CHROME && existsSync(process.env.CHROME)) || (existsSync(cache) && readdirSync(cache).some(name => name.startsWith("chromium_headless_shell-")));
const skip = chrome ? false : "no headless Chromium";

// A road that climbs 7 in 100 and does not run along an axis, with a stop line across it.
const GRADE = 0.07, HEADING = 0.6, STOP_LINE_M = 0.4, PAINT_M = 0.04; // the width of a Taiwanese stop line, and how high paint is drawn
const along = (s, left = 0) => [s * Math.cos(HEADING) - left * Math.sin(HEADING), s * Math.sin(HEADING) + left * Math.cos(HEADING), 5 + s * GRADE];
const coordinate_frame = { axes: "ENU", origin: { lat: 25, lon: 121, elevation_m: 0 }, projection: "WGS84-ECEF-ENU-local-layout-height" };
const scene = { type: "scene", protocol_version: 1, manifest: { schema_version: "0.1", scenario_id: "camera", site_id: "camera", coordinate_frame, step_ns: 1e8, duration_ticks: 5 },
  map: { topology_version: "1", coordinate_frame,
    lanes: [{ id: "up", width_m: 3.5, centerline_m: [along(-60), along(0), along(60)] }], movements: [], signal_groups: [{ id: "g", stop_line_ids: ["stop"] }],
    stop_lines: [{ id: "stop", lane_id: "up", line_m: [along(20, 1.6), along(20, -1.6)] }] } };
// The car stands askew on the slope and leans.
const body = { id: "ego", type: "car", position_m: along(10, 0.3), yaw_rad: HEADING + 0.12, pitch_rad: Math.atan(GRADE), roll_rad: 0.04, length_m: 4.6, width_m: 1.8, height_m: 1.5, velocity_mps: [0, 0, 0] };
const [LONG, WIDE, ASKEW] = [
  { name: "long", width: 1928, height: 1208, fx: 2648, forward_m: 0.6, up_m: 1.25 },
  { name: "wide", width: 1928, height: 1208, fx: 567, forward_m: 2.2, up_m: 1.25 },
  { name: "askew", width: 960, height: 640, fx: 900, fy: 820, cx: 431.5, cy: 350.25, forward_m: 1.1, left_m: -0.7, up_m: 1.6, yaw_rad: -0.1, pitch_rad: -0.1, roll_rad: 0.1 },
].map(sensorSpec);
// The two front cameras a driving model is given (port/README.md).
const PAIR = [["road", 1141.5], ["wide", 425.25]].map(([name, fx]) => sensorSpec({ name, width: 1344, height: 760, fx, forward_m: 0.6, up_m: 1.22 }));

let page;
before(async () => {
  if (skip) return;
  const { launch } = await import("../../../scripts/demo-cdp.mjs");
  page = await launch({ cameraOnly: true, port: 0, width: 64, height: 64, angle: process.env.JUNCTION_CAMERA_ANGLE });
  await page.send("Page.navigate", { url: `${page.base}/camera.html` });
  await page.until(() => page.evaluate(() => Boolean(globalThis.cameraPage)), "camera page", 60_000);
  await page.evaluate(async scene => {
    const [{ Renderer }, { loadStudioMeshes }] = await Promise.all([import("/js/render/renderer.js"), import("/js/render/mesh-assets.js")]);
    const r = globalThis.r = new Renderer(document.createElement("canvas"));
    r.setTier("detailed");
    if (!r.setRealism(true)) throw new Error(r.realismError);
    r.setMeshAssets(await loadStudioMeshes());
    r.setScene(scene, { showGuides: false, tunnelCutaway: false });
    while (["idle", "loading"].includes(r.surfaces.state)) await new Promise(done => setTimeout(done, 20));
    // The picture of one camera: rows from the top, 4 bytes a pixel.
    globalThis.take = async (view, spec, body) => {
      const full = { signals: {}, timeNs: 0, timeOfDay: 13, colorMode: "natural", showShadows: true, ...view };
      while (!r.wantMeshes(r.scene, full.agents)) await new Promise(done => setTimeout(done, 5));
      for (r.renderSensor(full, spec, body); r.stats.awaited; r.renderSensor(full, spec, body)) await new Promise(done => setTimeout(done, 5));
      const { width, height } = spec, raw = new Uint8Array(width * height * 4), data = new Uint8Array(raw.length);
      r.gl.readPixels(0, 0, width, height, r.gl.RGBA, r.gl.UNSIGNED_BYTE, raw);
      for (let y = 0; y < height; y++) data.set(raw.subarray(y * width * 4, (y + 1) * width * 4), (height - 1 - y) * width * 4);
      return data;
    };
    globalThis.differing = (a, b, from = 0, to = a.length) => { let n = 0; for (let i = from; i < to; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) n++; return n; };
  }, scene);
});
after(() => page?.close());

test("the stop line is drawn where the pinhole formula puts it, on a slope, from a car askew", { skip, timeout: 600_000 }, async () => {
  // Its corners: the ends of the line of the map, half the paint's width before and behind, at the height of the line.
  const corner = (ahead, left) => [...along(20 + ahead, left).slice(0, 2), along(20)[2] + PAINT_M], half = STOP_LINE_M / 2;
  const [nl, nr, fr, fl] = [corner(-half, 1.6), corner(-half, -1.6), corner(half, -1.6), corner(half, 1.6)];
  let worst = 0, sample = 0;
  // As near as the line is more than 10 pixels deep in the picture: its two edges are then looked for apart.
  for (const [spec, s] of [[LONG, 10], [WIDE, 15.5], [ASKEW, 13.5], [PAIR[0], 13.5], [PAIR[1], 16]]) {
    const at = { ...body, position_m: along(s, 0.3) };
    const lines = [[nl, nr], [nr, fr], [fr, fl], [fl, nl]].map(ends => ends.map(point => project(point, at, spec)));
    const found = await page.evaluate(`(async () => { const edgeOffsets = ${edgeOffsets.toString()};
      const spec = ${JSON.stringify(spec)}, body = ${JSON.stringify(at)};
      return edgeOffsets(await take({ agents: [body] }, spec, body), spec.width, spec.height, ${JSON.stringify(lines)}); })()`);
    console.log(spec.name, JSON.stringify(found));
    const seen = found.filter(edge => edge.seen >= 10);
    for (const edge of seen) sample = Math.max(sample, edge.largest);
    assert.ok(seen.length >= 2, `${spec.name}: too few edges found`);
    for (const { mean } of seen) worst = Math.max(worst, Math.abs(mean));
  }
  console.log("largest error of an edge (px)", worst, "of a single place on one", sample);
  assert.ok(worst < 0.5, `an edge is ${worst} px off`);
});

test("the page asks for the road as it is: no guides, no open tunnels, no tint under merge lines", { skip, timeout: 600_000 }, async () => {
  const [options, renderer] = await page.evaluate(async (scene, cameras) => {
    const { Renderer } = await import("/js/render/renderer.js"), real = Renderer.prototype.setScene;
    let seen;
    Renderer.prototype.setScene = function (made, asked, ...rest) { seen = asked; return real.call(this, made, asked, ...rest); };
    try { const { renderer } = await cameraPage.open({ scene, cameras }); return [seen, renderer]; }
    finally { Renderer.prototype.setScene = real; }
  }, scene, PAIR);
  assert.deepEqual(options, { showGuides: false, tunnelCutaway: false, mergeTint: false });
  assert.ok(renderer);
});

test("no aid in the picture: neither state nor choice changes the road or a car", { skip, timeout: 600_000 }, async () => {
  const counts = await page.evaluate(async (body, spec) => {
    const c = Math.cos(body.yaw_rad), s = Math.sin(body.yaw_rad), [x, y, z] = body.position_m;
    const car = { id: "other", type: "car", position_m: [x + 14 * c, y + 14 * s, z + 1], yaw_rad: body.yaw_rad, length_m: 4.6, width_m: 1.8, height_m: 1.5, velocity_mps: [0, 0, 0] };
    let points = 0;
    const draw = r.lampMesh.drawPoints;
    r.lampMesh.drawPoints = function () { points++; return draw.call(this); };
    const plain = await take({ agents: [body, car] }, spec, body);
    const aided = await take({ agents: [body, { ...car, behavior: "collided", contact: true, dimmed: true, maneuver: "swerve" }],
      laneStates: [{ laneId: "up", kind: "incident_restricted" }], railCrossings: [], singleLane: [{ id: "neck", permitted_movement_id: null }] }, spec, body);
    const inSensor = points;
    r.render({ agents: [], signals: {}, timeNs: 0, timeOfDay: 13, colorMode: "natural" });
    delete r.lampMesh.drawPoints;
    return { differing: differing(plain, aided), drawn: differing(plain, await take({ agents: [body] }, spec, body)), inSensor, outside: points - inSensor };
  }, body, ASKEW);
  assert.ok(counts.drawn > 500, `the other car covers ${counts.drawn} pixels`);
  assert.equal(counts.differing, 0);
  assert.equal(counts.inSensor, 0, "lit lamps are not made larger");
  assert.equal(counts.outside, 1, "in the views people use they still are");
});

test("the red light is not painted on the road", { skip, timeout: 600_000 }, async () => {
  // The signal's head stands high: only pixels of the upper half may change with it.
  const n = await page.evaluate(async (body, spec) => {
    const [red, green] = [await take({ agents: [body], signals: { g: { state: "red" } } }, spec, body), await take({ agents: [body], signals: { g: { state: "green" } } }, spec, body)];
    return { road: differing(red, green, spec.width * 4 * Math.ceil(spec.height * 0.52)), all: differing(red, green) };
  }, body, WIDE);
  assert.equal(n.road, 0);
  assert.ok(n.all > 0, "the lamps themselves change");
});

test("the car the camera is on is not in the picture, nor its bonnet, but its shadow falls", { skip, timeout: 600_000 }, async t => {
  const n = await page.evaluate(async (body, spec) => {
    const upper = spec.width * 4 * (spec.height >> 1), behind = { ...spec, forward_m: -9, up_m: 2 };   // the second looks at its place from behind
    return { above: differing(await take({ agents: [body] }, spec, body), await take({ agents: [] }, spec, body), 0, upper),
      shadow: differing(await take({ agents: [body] }, behind, body), await take({ agents: [] }, behind, body)), mesh: r.meshFor(body)?.key };
  }, { ...body, pitch_rad: 0, roll_rad: 0 }, WIDE);
  t.diagnostic(`own vehicle ${n.mesh}, upper half ${n.above} px, shadow ${n.shadow} px`);
  assert.ok(n.mesh, "a vehicle mesh must be present even without an asset index");
  assert.equal(n.above, 0);
  assert.ok(n.shadow > 200, `${n.shadow} pixels of shadow`);
});

test("the own headlights light the road at night, also behind a queue of cars", { skip, timeout: 600_000 }, async () => {
  const gain = await page.evaluate(async (body, spec) => {
    const c = Math.cos(body.yaw_rad), s = Math.sin(body.yaw_rad), [x, y, z] = body.position_m;
    const queue = Array.from({ length: 14 }, (_, k) => ({ id: `q${k}`, type: "car", length_m: 4.6, width_m: 1.8, height_m: 1.5, yaw_rad: body.yaw_rad, velocity_mps: [0, 0, 0],
      position_m: [x + (30 + k) * c - 20 * s, y + (30 + k) * s + 20 * c, z] }));
    // Mean brightness of the road just ahead: the middle of the lowest quarter.
    const road = async agents => {
      const d = await take({ agents, timeOfDay: 23 }, spec, body), w = spec.width, h = spec.height;
      let sum = 0, n = 0;
      for (let y = h * 3 >> 2; y < h; y++) for (let x = w * 3 >> 3; x < w * 5 >> 3; x++) { sum += d[(y * w + x) * 4]; n++; }
      return sum / n;
    };
    return { alone: await road([body]) - await road([]), queue: await road([body, ...queue]) - await road(queue) };
  }, body, WIDE);
  console.log("own headlights add", gain);
  assert.ok(gain.alone > 5 && gain.queue > 0.9 * gain.alone, JSON.stringify(gain));
});

test("a second camera changes nothing in the first one's pictures, walkers' legs and wheels included; the same drive gives the same pictures", { skip, timeout: 600_000 }, async () => {
  const result = await page.evaluate(async (body, front, back) => {
    const c = Math.cos(body.yaw_rad), s = Math.sin(body.yaw_rad), at = (f, l) => [body.position_m[0] + f * c - l * s, body.position_m[1] + f * s + l * c, body.position_m[2] + f * 0.07];
    // Both come from behind the first camera, where only the second sees them, to before it.
    const drive = async cameras => {
      r.forgetMotion();
      const pictures = [];
      for (let k = 0; k < 6; k++) {
        const agents = [body, { id: "walker", type: "pedestrian", position_m: at(k < 3 ? -8 + 0.13 * k : 7 + 0.13 * k, 1), yaw_rad: body.yaw_rad, length_m: 0.5, width_m: 0.5, height_m: 1.7, velocity_mps: [1.3 * c, 1.3 * s, 0] },
          { id: "van", type: "car", position_m: at(k < 3 ? -9 + 0.6 * k : 9 + 0.6 * k, -2.5), yaw_rad: body.yaw_rad, length_m: 4.6, width_m: 1.8, height_m: 1.5, velocity_mps: [6 * c, 6 * s, 0] }];
        for (const spec of cameras) {
          const data = await take({ agents, timeNs: k * 5e7 }, spec, body);
          if (spec === front) pictures.push(data);
        }
      }
      return pictures;
    };
    const alone = await drive([front]), both = await drive([back, front]), again = await drive([front]);
    const empty = await take({ agents: [body] }, front, body);
    return { second: alone.map((data, k) => differing(data, both[k])), repeat: alone.map((data, k) => differing(data, again[k])), seen: differing(alone[5], empty) };
  }, body, sensorSpec({ name: "front", width: 640, height: 400, fx: 500, forward_m: 0.6, up_m: 1.25 }),
  sensorSpec({ name: "back", width: 320, height: 200, fx: 150, forward_m: -0.6, up_m: 1.25, yaw_rad: Math.PI }));
  assert.ok(result.seen > 500, "walker and car are in the picture");
  assert.deepEqual(result.second, [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(result.repeat, [0, 0, 0, 0, 0, 0]);
});
