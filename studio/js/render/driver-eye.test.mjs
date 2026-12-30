import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { Camera } from "./camera.js";
import { NEAR_STRIDE } from "./mesh-v2.js";
import { driverHead, liningFrom, ownHidden } from "./driver-eye.js";
import { parseMeshAsset } from "./mesh-assets.js";

const close = (got, want, say) => want.forEach((value, i) => assert.ok(Math.abs(got[i] - value) < 1e-6, `${say}: ${got} is not ${want}`));
const car = { id: "a", type: "car", length_m: 5, width_m: 2, position_m: [10, 20, 3], yaw_rad: Math.PI / 2 };

test("first person: the eye is where the seat is, and tilts with the body on a slope", () => {
  const camera = new Camera();
  camera.setMode("ego");
  camera.update(800, 600, car, 0.1, { eye: [1, 0.5, 1.2] });
  close(camera.eye, [9.5, 21, 4.2], "level");
  camera.update(800, 600, { ...car, pitch_rad: 0.1 }, 0.1, { eye: [1, 0, 1.2] });
  close(camera.eye, [10, 20 + Math.cos(0.1) - 1.2 * Math.sin(0.1), 3 + Math.sin(0.1) + 1.2 * Math.cos(0.1)], "uphill");
  camera.update(800, 600, { ...car, roll_rad: 0.3 }, 0.1, { eye: [0, 0, 1.5] });
  close(camera.eye, [10 + 1.5 * Math.sin(0.3), 20, 3 + 1.5 * Math.cos(0.3)], "leaning rider");
});

test("first person: without a mesh a bus or lorry is seen from its front, not from among the load", () => {
  const camera = new Camera();
  camera.setMode("ego");
  camera.update(800, 600, { ...car, type: "heavy_vehicle", length_m: 10.8, yaw_rad: 0 }, 0.1);
  assert.ok(camera.eye[0] - 10 > 3.5, `eye ${camera.eye[0] - 10} m ahead of the middle`);
});

test("first person: only the watched vehicle loses its windows and its seated driver", () => {
  assert.deepEqual(ownHidden({ id: "a", hidden_parts: ["wheel_fl"] }, "a"), ["wheel_fl", "glass", "driver"]);
  assert.deepEqual(ownHidden({ id: "a:tractor" }, "a"), ["glass", "driver"]);
  assert.equal(ownHidden({ id: "b" }, "a"), undefined);
  assert.equal(ownHidden({ id: "a" }, null), undefined);
});

const meshes = new URL("../../assets/meshes/", import.meta.url);
test("first person: every cab's eye point is inside its glazing", { skip: !existsSync(new URL("car_sedan.jmsh", meshes)) && "no meshes" }, () => {
  for (const key of ["car_sedan", "car_crossover", "van_nv200", "truck_isuzu", "bus_city_1"]) {
    const bytes = readFileSync(new URL(`${key}.jmsh`, meshes));
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const length = new DataView(buffer).getUint32(4, true);
    const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
    const asset = { ...head, buffer, start: (8 + length + 3) & ~3 };
    const eye = driverHead(asset);
    assert.ok(eye, `${key} has a seated driver`);
    const view = new DataView(buffer, asset.start + head.near.vertex_at, head.near.vertices * NEAR_STRIDE);
    const index = new DataView(buffer, asset.start + head.near.index_at, head.near.indices * head.near.index_bytes);
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    for (let i = head.near.indices - head.near.glass_indices; i < head.near.indices; i++) {
      const v = head.near.index_bytes === 2 ? index.getUint16(i * 2, true) : index.getUint32(i * 4, true);
      for (let a = 0; a < 3; a++) { const c = view.getFloat32(v * NEAR_STRIDE + a * 4, true); low[a] = Math.min(low[a], c); high[a] = Math.max(high[a], c); }
    }
    eye.forEach((value, a) => assert.ok(value > low[a] && value < high[a], `${key}: eye ${eye} outside the glazing ${low} ${high}`));
  }
});

// The vertical and horizontal angle of the picture the camera made.
const angles = (camera, aspect) => { const vertical = 2 * Math.atan(1 / camera.projection[5]); return [vertical, 2 * Math.atan(Math.tan(vertical / 2) * aspect)]; };

test("first person: a wide window does not push the road away into a slit between cabin parts", () => {
  const camera = new Camera();
  camera.setMode("ego");
  for (const [width, height] of [[1280, 610], [1920, 900], [1440, 900]]) {
    camera.update(width, height, car, 0.1);
    const [vertical, across] = angles(camera, width / height);
    assert.ok(across <= 1.46, `${width}x${height}: ${across} rad across`);
    assert.ok(across >= 1.2 && vertical >= 0.7, `${width}x${height}: the mirrors and the dashboard stay in view (${across}, ${vertical})`);
  }
  camera.update(390, 600, car, 0.1);
  assert.ok(Math.abs(angles(camera, 0.65)[0] - 1.15) < 1e-6, "a tall window keeps the angle up and down");
});

test("follow: from the start the camera is under the signal arms, so none can stand across the car", () => {
  const camera = new Camera();
  camera.setMode("follow");
  camera.update(1280, 610, car, 0.1);
  assert.ok(camera.eye[2] - car.position_m[2] <= 4.6, `eye ${camera.eye[2] - car.position_m[2]} m above the road`);
  // An arm 5.5 m up, anywhere between the eye and the car, is seen well above the car's roof.
  const heading = car.yaw_rad;
  const high = p => { const m = camera.viewProj, at = row => m[row] * p[0] + m[row + 4] * p[1] + m[row + 8] * p[2] + m[row + 12]; return at(1) / at(3); };
  const roof = high([car.position_m[0], car.position_m[1], car.position_m[2] + 1.5]);
  for (let ahead = 1; ahead <= 14; ahead++)
    assert.ok(high([camera.eye[0] + Math.cos(heading) * ahead, camera.eye[1] + Math.sin(heading) * ahead, car.position_m[2] + 5.5]) > roof + 0.35, `${ahead} m ahead of the eye`);
  // The whole car is still in the picture.
  for (const [dx, up] of [[-2.5, 0], [2.5, 1.5]]) {
    const p = [car.position_m[0] + Math.cos(heading) * dx, car.position_m[1] + Math.sin(heading) * dx, car.position_m[2] + up];
    const m = camera.viewProj, at = row => m[row] * p[0] + m[row + 4] * p[1] + m[row + 8] * p[2] + m[row + 12];
    assert.ok(Math.abs(at(1) / at(3)) < 1, "the car is in the picture");
  }
});

test("follow: a signal pole between the camera and the car brings the camera in front of it", () => {
  const level = { ...car, position_m: [0, 0, 0], yaw_rad: 0 };
  const back = posts => {
    const camera = new Camera();
    camera.posts = posts;
    camera.setMode("follow");
    for (let i = 0; i < 60; i++) camera.update(1280, 610, level, 0.05);
    return -camera.eye[0];
  };
  const free = back([]);
  assert.ok(back([[-(free - 1), 0.4, 0]]) <= free - 2, "in front of a pole by the camera");
  assert.ok(back([[-9, -0.5, 0]]) <= 8, "in front of a pole half way");
  assert.equal(back([[-9, 3, 0]]), free, "a pole well to the side leaves it where it was");
  assert.equal(back([[-(free + 4), 0, 0]]), free, "so does one behind the camera");
  assert.ok(back([[-4, 0, 0]]) >= 5.9, "it never comes into the car");
});

test("follow: a pole the view passes well over leaves a zoomed out or tilted camera alone", () => {
  const level = { ...car, position_m: [0, 0, 0], yaw_rad: 0 };
  for (const [distance, pitch] of [[80, 0.2], [13, 1.0]]) {
    const camera = new Camera();
    camera.setMode("follow");
    camera.followDistance = distance;
    camera.followPitch = pitch;
    const full = distance + level.length_m * 0.5;
    camera.posts = [[-(full - 2), 0, 0], [-full * 0.8, 0, 0]];
    for (let i = 0; i < 60; i++) camera.update(1280, 610, level, 0.05);
    assert.ok(Math.abs(-camera.eye[0] - full) < 1e-6, `${distance} m, ${pitch} rad: ${-camera.eye[0]} of ${full}`);
  }
});

test("a car's lining above the belt line is light; a lorry's, a bus's and a motorcycle's stays as it was", { skip: !existsSync(new URL("car_sedan.jmsh", meshes)) }, () => {
  const load = key => {
    const raw = readFileSync(new URL(`${key}.jmsh`, meshes));
    return parseMeshAsset(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
  };
  for (const key of ["car_sedan", "car_crossover", "van_nv200"]) {
    const asset = load(key), eye = driverHead(asset), belt = liningFrom(asset);
    assert.ok(belt > eye[2] - 0.25 && belt < eye[2] - 0.02, `${key}: from ${belt}, the eye at ${eye[2]}`);
  }
  for (const key of ["truck_isuzu", "bus_city_1", "cvt_1"]) assert.equal(liningFrom(load(key)), 1e9, key);
});
