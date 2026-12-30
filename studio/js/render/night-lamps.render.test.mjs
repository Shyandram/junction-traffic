// Signal lamps on a real WebGL2: red, amber and green as a camera sees them by day (lamp-light.js), at night the same, near and
// far, whether or not cars shine at them, in Taiwan (horizontal heads), Japan, the United States and Britain; and a dipped beam lights the road but not what hangs over it.
// Needs a headless Chromium (CHROME or the Playwright cache); skipped without one. NIGHT_LAMPS_SHOTS=DIR also keeps the pictures.
import assert from "node:assert/strict";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { sensorSpec } from "./sensor-camera.js";
import { project } from "./sensor-geometry.mjs";
import { COUNTDOWN, PEDESTRIAN_LAMPS, equipmentFrame } from "./signal-lamps.js";
import { countryData } from "../countries/index.js";

const cache = join(homedir(), ".cache", "ms-playwright");
const chrome = (process.env.CHROME && existsSync(process.env.CHROME)) || (existsSync(cache) && readdirSync(cache).some(name => name.startsWith("chromium_headless_shell-")));
const skip = chrome ? false : "no headless Chromium";

const PLACES = { TW: [25.006, 121.312, "right"], JP: [35.68, 139.76, "left"], US: [41.856, -87.661, "right"], GB: [51.4928, -0.2248, "left"] };
// Two one-lane roads that cross under signals; the first comes from the west and climbs by `grade`.
function crossing([lat, lon, side], grade = 0) {
  const coordinate_frame = { axes: "ENU", origin: { lat, lon, elevation_m: 0 }, projection: "WGS84-ECEF-ENU-local-layout-height" };
  const y = side === "left" ? 1.75 : -1.75, at = (x, y) => [x, y, x * grade];
  const map = { topology_version: "1", coordinate_frame, import_metadata: { driving_side: side },
    lanes: [["in", at(-120, y), at(-12, y)], ["out", at(12, y), at(120, y)], ["south", [-y, -120, 0], [-y, -12, 0]], ["north", [-y, 12, 0], [-y, 120, 0]]]
      .map(([id, ...centerline_m]) => ({ id, width_m: 3.5, centerline_m })),
    movements: [["m", "in", "out", at(-12, y), at(12, y), "g"], ["n", "south", "north", [-y, -12, 0], [-y, 12, 0], "h"]]
      .map(([id, from_lane_id, to_lane_id, a, b, signal_group_id]) => ({ id, from_lane_id, to_lane_id, centerline_m: [a, b], width_m: 3.5, kind: "through", signal_group_id })),
    signal_groups: [{ id: "g", stop_line_ids: ["a"], movement_ids: ["m"] }, { id: "h", stop_line_ids: ["b"], movement_ids: ["n"] }],
    stop_lines: [{ id: "a", lane_id: "in", line_m: [at(-12, y + 1.6), at(-12, y - 1.6)] }, { id: "b", lane_id: "south", line_m: [[-y - 1.6, -12, 0], [-y + 1.6, -12, 0]] }] };
  return { lane: y, scene: { type: "scene", protocol_version: 1, manifest: { schema_version: "0.1", scenario_id: "night", site_id: "night", coordinate_frame, step_ns: 1e8, duration_ticks: 5 }, map } };
}
const car = (id, x, y, grade = 0) => ({ id, type: "car", position_m: [x, y, x * grade], yaw_rad: 0, pitch_rad: Math.atan(grade), length_m: 4.6, width_m: 1.8, height_m: 1.5, velocity_mps: [0, 0, 0] });

let page;
before(async () => {
  if (skip) return;
  const { launch } = await import("../../../scripts/demo-cdp.mjs");
  page = await launch({ cameraOnly: true, port: 0, width: 64, height: 64, angle: process.env.JUNCTION_CAMERA_ANGLE });
  await page.send("Page.navigate", { url: `${page.base}/camera.html` });
  await page.until(() => page.evaluate(() => Boolean(globalThis.cameraPage)), "camera page", 60_000);
  await page.evaluate(async () => {
    const [{ Renderer }, { loadStudioMeshes }] = await Promise.all([import("/js/render/renderer.js"), import("/js/render/mesh-assets.js")]);
    const r = globalThis.r = new Renderer(document.createElement("canvas"));
    r.setTier("detailed");
    if (!r.setRealism(true)) throw new Error(r.realismError);
    r.setMeshAssets(await loadStudioMeshes());
    globalThis.show = async scene => {
      r.setScene(scene, { showGuides: false, tunnelCutaway: false });
      while (["idle", "loading"].includes(r.surfaces.state)) await new Promise(done => setTimeout(done, 20));
      return r.built.signalHeads.filter(head => head.groupId === "g" && head.kind === "vehicle").map(({ base, yaw, face }) => ({ base, yaw, face }));
    };
    // The mean colour of the 3 x 3 pixels round each [u, v], and the picture itself where it is kept.
    globalThis.colours = async (view, spec, body, points, keep) => {
      const full = { colorMode: "natural", showShadows: true, timeNs: 0, ...view };
      while (!r.wantMeshes(r.scene, full.agents)) await new Promise(done => setTimeout(done, 5));
      for (r.renderSensor(full, spec, body); r.stats.awaited; r.renderSensor(full, spec, body)) await new Promise(done => setTimeout(done, 5));
      const png = keep ? r.canvas.toDataURL("image/png").split(",")[1] : null, d = new Uint8Array(36);
      return [points.map(([u, v]) => {
        r.gl.readPixels(Math.floor(u) - 1, spec.height - Math.floor(v) - 2, 3, 3, r.gl.RGBA, r.gl.UNSIGNED_BYTE, d);
        return [0, 1, 2].map(c => Math.round(d.reduce((sum, value, i) => i % 4 === c ? sum + value : sum, 0) / 9));
      }), png];
    };
  });
});
after(() => page?.close());

const shots = process.env.NIGHT_LAMPS_SHOTS;
async function colours(name, view, spec, body, points) {
  const [found, png] = await page.evaluate((...args) => colours(...args), view, spec, body, points, Boolean(shots));
  if (png) writeFileSync(join(shots, `${name}.png`), Buffer.from(png, "base64"));
  return found;
}
// By day: red with hardly any green or blue in it, amber well short of lemon, green on the blue side.
const BY_DAY = {
  red: ([r, g, b]) => r > 225 && g < 60 && b < 60,
  yellow: ([r, g, b]) => r > 215 && g > 0.6 * r && g < 0.88 * r && b < 60,
  green: ([r, g, b]) => g > 200 && r < 60 && b > 0.7 * g && b < 0.9 * g,
};
const apart = (a, b) => Math.max(...a.map((value, c) => Math.abs(value - b[c])));

for (const [country, place] of Object.entries(PLACES)) test(`${country}: a lit lamp looks at night as it does by day, near and far, also with cars shining at it`, { skip, timeout: 600_000 }, async () => {
  const { scene, lane } = crossing(place), [head] = await page.evaluate(scene => show(scene), scene);
  const at = equipmentFrame(head.base, head.yaw), lens = ([, lateral, height]) => at(-head.face.depth - 0.012, lateral, height);
  const failures = [];
  for (const [far, fx] of [[18, 900], [70, 3500]]) {
    const body = car("ego", head.base[0] - far, lane);
    // The camera looks at the middle lamp.
    const [x, y, z] = lens(head.face.lamps[1]), dx = x - body.position_m[0] - 0.6, dy = y - lane;
    const spec = sensorSpec({ name: "at-lamp", width: 200, height: 200, fx, forward_m: 0.6, up_m: 1.25, yaw_rad: Math.atan2(dy, dx), pitch_rad: Math.atan2(z - 1.25, Math.hypot(dx, dy)) });
    const queue = [body, car("a", head.base[0] - 8, lane), car("b", head.base[0] - 14, lane)];
    for (const [index, lamp] of head.face.lamps.entries()) {
      // The lens, and the housing between two lamps.
      const beside = head.face.lamps[index === 1 ? 0 : 1], points = [lamp, lamp.map((value, i) => i ? (value + beside[i]) / 2 : value)].map(place => project(lens(place), body, spec));
      const seen = {};
      for (const [when, timeOfDay, agents] of [["day", 13, []], ["night", 23, []], ["cars", 23, queue]])
        seen[when] = await colours(`${country}-${far}m-${lamp[0]}-${when}`, { agents, timeOfDay, signals: { g: { state: lamp[0] } } }, spec, body, points);
      console.log(country, `${far} m`, lamp[0], JSON.stringify(seen));
      if (!BY_DAY[lamp[0]](seen.day[0])) failures.push(`${far} m ${lamp[0]} by day: ${seen.day[0]}`);
      for (const when of ["night", "cars"]) {
        if (apart(seen[when][0], seen.day[0]) > 12) failures.push(`${far} m ${lamp[0]} ${when}: ${seen[when][0]}, by day ${seen.day[0]}`);
        // The housing stays the darker: cars below do not light it up as the road.
        if (Math.max(...seen[when][1]) > Math.max(...seen.day[1]) + 12) failures.push(`${far} m housing ${when}: ${seen[when][1]}, by day ${seen.day[1]}`);
      }
    }
  }
  assert.deepEqual(failures, []);
});

test("near by a lit lens shows its LED points; from the road it is one even colour, and an unlit one is not black", { skip, timeout: 600_000 }, async () => {
  const { scene, lane } = crossing(PLACES.TW), [head] = await page.evaluate(scene => show(scene), scene), at = equipmentFrame(head.base, head.yaw);
  const [, lateral, height] = head.face.lamps[0], spread = async (far, fx, state) => {
    const body = car("ego", head.base[0] - far, lane), across = Array.from({ length: 25 }, (_, i) => at(-head.face.depth - 0.01, lateral + (i - 12) * 0.006, height));
    const dx = across[12][0] - body.position_m[0] - 0.6, dy = across[12][1] - lane;
    const spec = sensorSpec({ name: "at-lamp", width: 200, height: 200, fx, forward_m: 0.6, up_m: 1.25, yaw_rad: Math.atan2(dy, dx), pitch_rad: Math.atan2(height - 1.25, Math.hypot(dx, dy)) });
    const found = await colours(`TW-points-${far}m-${state}`, { agents: [], timeOfDay: 13, signals: { g: { state } } }, spec, body, across.map(point => project(point, body, spec)));
    const light = found.map(rgb => rgb[0] + rgb[1] + rgb[2]);
    return { from: Math.min(...light), to: Math.max(...light) };
  };
  const [near, road, dark] = [await spread(7, 2100, "red"), await spread(22, 900, "red"), await spread(7, 2100, "green")];
  console.log("TW points", JSON.stringify({ near, road, dark }));
  assert.ok(near.to - near.from > 60, `near by ${JSON.stringify(near)}`);
  assert.ok(road.to - road.from < 25, `at 22 m ${JSON.stringify(road)}`);
  assert.ok(dark.to > 150, `unlit ${JSON.stringify(dark)}`);
});

test("the change from the near heads to the simple ones does not show: same camera, 60 m off, both versions", { skip, timeout: 600_000 }, async () => {
  const failures = [];
  for (const [country, place] of Object.entries(PLACES)) {
    const { scene, lane } = crossing(place), [head] = await page.evaluate(scene => show(scene), scene), [, lateral, height] = head.face.lamps[1];
    const lens = ([, side, up]) => equipmentFrame(head.base, head.yaw)(-head.face.depth - 0.012, side, up), body = car("ego", head.base[0] - 60, lane), [x, y] = lens([0, lateral, height]);
    // The lens of the views people use: the distance is not stretched.
    const spec = sensorSpec({ name: "at-lamp", width: 64, height: 64, fx: 1434, forward_m: 0.6, up_m: 1.25, yaw_rad: Math.atan2(y - lane, x - body.position_m[0] - 0.6), pitch_rad: Math.atan2(height - 1.25, 59) });
    for (const timeOfDay of [13, 23]) for (const [lamp] of head.face.lamps) {
      const both = [];
      for (const away of [0, 1e6]) {
        both.push(await page.evaluate(async (away, view, spec, body) => {
          const eye = [body.position_m[0], body.position_m[1], 1.25];
          for (const part of r.built.headParts) part.at = eye.map(v => v + away);
          await colours(view, spec, body, []);
          const d = new Uint8Array(4 * spec.width * spec.height);
          r.gl.readPixels(0, 0, spec.width, spec.height, r.gl.RGBA, r.gl.UNSIGNED_BYTE, d);
          return [...d];
        }, away, { agents: [], timeOfDay, signals: { g: { state: lamp } } }, spec, body));
      }
      const [near, far] = both, change = near.map((value, i) => Math.abs(value - far[i])).filter((_, i) => i % 4 < 3);
      const mean = change.reduce((sum, value) => sum + value, 0) / change.length, most = Math.max(...change);
      const [u, v] = project(lens(head.face.lamps.find(item => item[0] === lamp)), body, spec), lit = data => [0, 1, 2].map(c => {
        let sum = 0;
        for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) sum += data[4 * ((spec.height - 1 - Math.floor(v) + j) * spec.width + Math.floor(u) + i) + c];
        return Math.round(sum / 9);
      });
      console.log("switch", country, timeOfDay, lamp, JSON.stringify({ mean: +mean.toFixed(2), most, near: lit(near), far: lit(far) }));
      if (mean > 1.5 || most > 75) failures.push(`${country} ${timeOfDay} h ${lamp}: mean ${mean.toFixed(2)}, most ${most}`);
      if (apart(lit(near), lit(far)) > 3) failures.push(`${country} ${timeOfDay} h ${lamp} lamp: ${lit(near)} and ${lit(far)}`);
      if (!most) failures.push(`${country}: both versions the same picture`);
    }
  }
  assert.deepEqual(failures, []);
});

test("the US hand, walking person and countdown and a zebra's globe look at night as they do by day", { skip, timeout: 600_000 }, async () => {
  const { scene, lane } = crossing(PLACES.US), style = countryData("US").signal.pedestrian, base = [-20, lane, 0], at = equipmentFrame(base, 0);
  await page.evaluate(scene => show(scene), scene);
  await page.evaluate((base, style) => { r.built.signalHeads.push({ kind: "pedestrian", base, yaw: 0, faces: [0], groupId: "w", style }); r.built.belisha = [[-20, base[1], 4]]; }, base, style);
  const figure = Object.fromEntries(PEDESTRIAN_LAMPS.positions), front = -PEDESTRIAN_LAMPS.depth - 0.014;
  // A finger's middle, the head, the middle bar of an 8, and the globe.
  const parts = { hand: ["red", at(front, -0.009 * 1.35, figure.red + 0.025 * 1.35)], person: ["green", at(front, 0.023 * 1.2, figure.green + 0.059 * 1.2)],
    countdown: ["yellow", at(-COUNTDOWN.depth, COUNTDOWN.lateral, COUNTDOWN.height)], globe: ["red", [-20.153, lane, 4]] };
  const right = { hand: ([r, g, b]) => r > 200 && g > 60 && g < 0.45 * r && b < 60, person: rgb => Math.min(...rgb) > 160 && Math.max(...rgb) < 215 && apart(rgb, rgb.toReversed()) < 12,
    globe: ([r, g, b]) => r > g && g > 0.75 * r && g < 0.91 * r && b < 60 };
  right.countdown = right.hand;
  for (const [name, [state, point]] of Object.entries(parts)) {
    const body = car("ego", -26, lane), dx = point[0] + 25.4, dy = point[1] - lane;
    const spec = sensorSpec({ name: "at-lamp", width: 200, height: 200, fx: 2400, forward_m: 0.6, up_m: 1.25, yaw_rad: Math.atan2(dy, dx), pitch_rad: Math.atan2(point[2] - 1.25, Math.hypot(dx, dy)) });
    const [[day], [night]] = [await colours(`US-${name}-day`, { agents: [], timeOfDay: 13, stepNs: 1e8, signals: { w: { state, until_tick: 80 } } }, spec, body, [project(point, body, spec)]),
      await colours(`US-${name}-night`, { agents: [], timeOfDay: 23, stepNs: 1e8, signals: { w: { state, until_tick: 80 } } }, spec, body, [project(point, body, spec)])];
    console.log("US", name, JSON.stringify({ day, night }));
    assert.ok(right[name](day), `${name} by day: ${day}`);
    assert.ok(apart(day, night) <= 12, `${name} at night: ${night}, by day ${day}`);
  }
});

test("the beam climbs with the car: uphill it lights the road ahead as on the level", { skip, timeout: 600_000 }, async () => {
  const gain = [];
  for (const grade of [0, 0.07]) {
    const { scene, lane } = crossing(PLACES.US, grade), body = car("ego", -100, lane, grade);
    await page.evaluate(scene => show(scene), scene);
    const spec = sensorSpec({ name: "ahead", width: 320, height: 200, fx: 300, forward_m: 0.6, up_m: 1.25 });
    const points = [12, 16, 20].map(ahead => project([-100 + ahead, lane + 0.8, (-100 + ahead) * grade], body, spec));
    const [lit, dark] = [await colours(`beam-${grade}`, { agents: [body], timeOfDay: 23, signals: {} }, spec, body, points), await colours(`dark-${grade}`, { agents: [], timeOfDay: 23, signals: {} }, spec, body, points)];
    gain.push(lit.map((value, i) => value[0] - dark[i][0]));
  }
  console.log("own beam at 12, 16 and 20 m", JSON.stringify(gain));
  gain[0].forEach((level, i) => assert.ok(level > 2 && gain[1][i] > 0.7 * level, `level ${gain[0]}, uphill ${gain[1]}`));
});

test("lamp glows follow the lens through pitch, roll and body damage", { skip, timeout: 60_000 }, async () => {
  const samples = await page.evaluate(async () => {
    const { InstancedModel, Programs } = await import("/js/render/gl.js");
    const { lampGlow } = await import("/js/render/models.js");
    const { cabinFrame, vehiclePoint } = await import("/js/render/cockpit.js");
    const { lookAt, multiply, perspective } = await import("/js/render/math.js");
    // Look directly at the expected lens centre. Draw just that sprite without other lights or scenery.
    const n = 129, gl = new OffscreenCanvas(n, n).getContext("webgl2", { antialias: false });
    const programs = new Programs(gl), { handle, uniforms: u } = programs.ensureRealism().glow;
    gl.useProgram(handle);
    gl.uniform2f(u.uViewport, n, n);
    gl.uniform1f(u.uFocal, n / 2);
    gl.uniform1f(u.uHeadOn, 0.5);
    const pixels = new Uint8Array(n*n*4), results = [];
    for (const kind of [0, 1]) {
      const dir = kind ? -1 : 1, p = [0.5*dir, 0.4*dir, 0.51];
      const model = new InstancedModel(gl, programs, lampGlow([{ p, kind }]));
      for (const [pitch, roll, damage] of [[0,0,0], [0.18,0,0], [0,-0.37,0], [0,0,0x66aa], [-0.16,0.28,0xf66aa]]) {
        const data = new Float32Array([1,2,3,0.19, 4,2,1.5,pitch, 1,1,1,0, roll,0,0,damage]);
        const { body, local } = cabinFrame([1,1,1], data);
        const centre = vehiclePoint(body, local(p));
        const eye = [centre[0] + 3*dir, centre[1] - 2, centre[2] + 1];
        gl.uniform3fv(u.uEye, eye);
        gl.uniformMatrix4fv(u.uViewProj, false, multiply(perspective(Math.PI/2, 1, 0.1, 50), lookAt(eye, centre)));
        gl.clear(gl.COLOR_BUFFER_BIT);
        model.upload(data, 1);
        model.draw();
        gl.readPixels(0, 0, n, n, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        let peak = 0;
        for (let i = 0; i < pixels.length; i += 4) peak = Math.max(peak, pixels[i]);
        results.push({ kind, pitch, roll, damage, peak, centre: pixels[4 * Math.floor(n*n/2)] });
      }
      model.dispose();
    }
    if (gl.getError() !== gl.NO_ERROR) throw new Error("lamp draw failed");
    return results;
  });
  assert.deepEqual(samples.filter(s => !s.peak || s.centre !== s.peak), []);
});

test("opaque surfaces hide lamp glows at both street and overview distances", { skip, timeout: 60_000 }, async () => {
  const samples = await page.evaluate(async () => {
    const { InstancedModel, Programs } = await import("/js/render/gl.js");
    const { glowSprites } = await import("/js/render/models.js");
    const { lookAt, multiply, perspective } = await import("/js/render/math.js");
    // A constant depth buffer is an opaque plane perpendicular to the line of sight. Place it behind the lamp,
    // just over the bulb (its own lens), then in front of it, as on the back of another vehicle.
    const n = 65, gl = new OffscreenCanvas(n, n).getContext("webgl2", { antialias: false, depth: true });
    const programs = new Programs(gl), { handle, uniforms: u } = programs.ensureRealism().glow;
    gl.useProgram(handle);
    gl.enable(gl.DEPTH_TEST);
    gl.uniform2f(u.uViewport, n, n);
    gl.uniform1f(u.uFocal, n / 2);
    gl.uniform1f(u.uHeadOn, 1);
    gl.uniform1f(u.uNightV, 1);
    const pixel = new Uint8Array(4), far = 600, results = [];
    const draw = (model, near, surface) => {
      gl.clearDepth(far / (far - near) * (1 - near / surface));
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      model.draw();
      gl.readPixels(n >> 1, n >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return pixel[0];
    };
    for (const kind of [0, 1, 2]) {
      const model = new InstancedModel(gl, programs, glowSprites([{ p: [0,0,0], kind, rgb: [1,1,1] }]));
      model.upload(new Float32Array([0,0,0,0, 1,1,1,0, 1,1,1,0, 0,0,0,0]), 1);
      for (const [near, distance] of [[0.08, 4], [0.08, 30], [0.12, 45], [0.48, 120]]) {
        const eye = [kind === 1 ? -distance : distance, 0, 0];
        gl.uniform3fv(u.uEye, eye);
        gl.uniformMatrix4fv(u.uViewProj, false, multiply(perspective(Math.PI/2, 1, near, far), lookAt(eye, [0,0,0])));
        results.push({ kind, near, distance, clear: draw(model, near, distance + 2), lens: draw(model, near, distance - 0.1),
          cover: draw(model, near, distance - 0.8), vehicle: draw(model, near, distance - 3) });
      }
      model.dispose();
    }
    if (gl.getError() !== gl.NO_ERROR) throw new Error("lamp depth check failed");
    return results;
  });
  assert.equal(samples.length, 12);
  assert.deepEqual(samples.filter(s => !s.clear || s.lens !== s.clear), []);
  assert.deepEqual(samples.filter(s => s.cover || s.vehicle), []);
});
