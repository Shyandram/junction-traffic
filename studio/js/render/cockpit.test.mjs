import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { bodyMatrix, cabinFrame, cockpitOf, mirrorTurn, reflects, quadCorners, mirrorUV, mirrorView, softwareDrawing, speedReading, vehiclePoint } from "./cockpit.js";
import { driverHead } from "./driver-eye.js";
import { lookAt, multiply, perspective } from "./math.js";
import { parseMeshAsset } from "./mesh-assets.js";
import { NEAR_STRIDE, mirrorNear, nearVertexData } from "./mesh-v2.js";
import { cityMirrors } from "./city-mirrors.js";

test("cockpit fittings follow the rendered envelope, or the shader dents when no envelope exists", () => {
  const data = new Float32Array(32);
  data.set([10,-2,1,0, 4,2,1.5,0, 0,0,0,0, 0,0,0,1 << 16],16);
  const fitted = cabinFrame([5,2,2],data,1);
  assert.deepEqual(vehiclePoint(fitted.body,fitted.local([2.5,1,2])), [12,-1,2.5]);
  // Front 20 cm, rear 10 cm, left 15 cm, right 25 cm. Ignore the detached wheel flag.
  data[31] |= 4 | (2 << 4) | (3 << 8) | (5 << 12);
  const dent = cabinFrame([4,2,1.5],data,1);
  assert.deepEqual(dent.local([2,0,1]), [1.8,0,1]);
  assert.deepEqual(dent.local([-2,0,1]), [-1.9,0,1]);
  assert.deepEqual(dent.local([0,1,1]), [0,0.85,1]);
  assert.deepEqual(dent.local([0,-1,1]), [0,-0.75,1]);
  assert.deepEqual(dent.local([0,0,1]), [0,0,1]);
});

const car = { id: "a", position_m: [10, 20, 3], yaw_rad: Math.PI / 2 };
const close = (got, want, say) => want.forEach((value, i) => assert.ok(Math.abs(got[i] - value) < 1e-6, `${say}: ${got} is not ${want}`));
const clip = (vp, p) => [0, 1, 3].map(row => vp[row] * p[0] + vp[row + 4] * p[1] + vp[row + 8] * p[2] + vp[row + 12]);
const seen = (vp, p) => { const [x, y, w] = clip(vp, p); return w > 0 ? [x / w, y / w] : null; };

test("the speed is in the country's own unit", () => {
  assert.deepEqual(speedReading(10, "TW"), { value: 36, unit: "km/h" });
  assert.deepEqual(speedReading(13.4112, "GB"), { value: 30, unit: "mph" });
  assert.deepEqual(speedReading(13.4112, "US"), { value: 30, unit: "mph" });
  assert.deepEqual(speedReading(10, null), { value: 36, unit: "km/h" });
  assert.deepEqual(speedReading(-0.01, "TW"), { value: 0, unit: "km/h" });
  assert.equal(speedReading(undefined, "TW").value, null);
});

test("a point of the vehicle is where its body puts it", () => {
  close(vehiclePoint(car, [1, 0.5, 1.2]), [9.5, 21, 4.2], "level");
});

test("one matrix puts a whole set of model places on the vehicle, as point by point does", () => {
  const body = { position_m: [3, -4, 1], yaw_rad: 0.7, pitch_rad: 0.08, roll_rad: -0.05 }, place = p => vehiclePoint(body, p.map(v => v * 0.98));
  const m = bodyMatrix(place), p = [0.6, -0.4, 1.2];
  close([0, 1, 2].map(row => m[row] * p[0] + m[row + 4] * p[1] + m[row + 8] * p[2] + m[row + 12]), place(p), "placed");
});

// The van and cab-over mirrors lie almost directly to the side. With a rear-facing
// panel their image collapses to a sliver, even after the driver turns towards it.
test("both side panes bisect the horizontal rays to the seat and the reflected road", () => {
  const unit = (x,y) => [x/Math.hypot(x,y), y/Math.hypot(x,y)];
  for (const [key, x, y] of [
    ["truck_isuzu", 4.533, 0.551], ["truck_isuzu:rhd", 4.533, -0.551],
    ["chassis_isuzu", 3.534, 0.552], ["chassis_isuzu:rhd", 3.534, -0.552],
    ["ambulance_gb", 1.300, -0.348], ["ambulance_us_body", 0.970, 0.431],
  ]) for (const m of cockpitOf(key, y < 0).mirrors) {
    const [a, b] = quadCorners(m.centre, m.width, m.height, false, 0, 0, m.yaw);
    const [dx, dy] = unit(b[0]-a[0], b[1]-a[1]);
    const [ex, ey] = unit(x-m.centre[0], y-m.centre[1]);
    const { eye, target } = mirrorView(m);
    const [rx, ry] = unit(target[0]-eye[0], target[1]-eye[1]);
    // Increasing U still goes towards the vehicle's left. The face normal must
    // have a positive dot product with both rays and bisect them.
    assert.ok(dy > 0 && dx*ey-dy*ex > 0 && dx*ry-dy*rx > 0);
    close([-dy, dx], unit(ex+rx, ey+ry), key+" "+m.side);
    close([Math.hypot(b[0]-a[0],b[1]-a[1])], [m.width], key+" width");
  }
});

test("angled mirror rims join the existing housings without crossing the glass", () => {
  for (const key of ["truck_isuzu", "chassis_isuzu", "ambulance_us_body", "ambulance_gb"]) {
    for (const m of cockpitOf(key, key === "ambulance_gb").mirrors) {
      const [x,y] = m.centre, c = Math.cos(m.yaw), s = Math.sin(m.yaw);
      const rim = m.rim ?? [];
      assert.ok(rim.length > 6, key+" needs a solid rim");
      for (const [a,b,z,u,v] of rim) {
        assert.ok([a,b,z,u,v].every(Number.isFinite));
        assert.ok((a-x)*c + (b-y)*s > 0, "the glass must remain in front");
      }
      // Each quad of the skirt joins two neighbouring rim points to the old shell.
      const sides = rim.slice(6);
      assert.equal(sides.length % 6, 0);
      for (let i = 0; i < sides.length; i += 6) {
        const [a,b,d,aa,dd,e] = sides.slice(i,i+6);
        assert.deepEqual(aa,a);
        assert.deepEqual(dd,d);
        assert.deepEqual(b,sides[(i+6)%sides.length]);
        assert.deepEqual(d,sides[(i+11)%sides.length]);
        assert.ok(d[0] > x + 0.4*m.width && e[0] > x + 0.4*m.width, key+" housing");
        for (const corner of [a,b,d,e]) assert.deepEqual(corner.slice(3),[0.5,0.5]);
      }
    }
  }
  assert.ok(cockpitOf("car_sedan", false).mirrors.every(m=>m.rim.length === 6));
});

test("traffic on the left swaps the door mirrors over and moves the cluster and the inside mirror", () => {
  const left = cockpitOf("car_sedan", false), right = cockpitOf("car_sedan:rhd", true);
  const by = (cockpit, side) => cockpit.mirrors.find(mirror => mirror.side === side);
  assert.ok(by(left, "left").centre[1] > 0.8 && by(left, "right").centre[1] < -0.8);
  assert.ok(by(right, "left").centre[1] > 0.8 && by(right, "right").centre[1] < -0.8, "the names follow the sides");
  close(by(right, "left").centre, by(left, "left").centre, "a car is symmetric outside");
  assert.equal(right.cluster.centre[1], -left.cluster.centre[1]);
  assert.equal(by(right, "inside").centre[1], -by(left, "inside").centre[1]);
  const canter = cockpitOf("truck_canter", false), swapped = cockpitOf("truck_canter:rhd", true);
  for (const [side, opposite] of [["left", "right"], ["right", "left"]]) {
    const mirror = by(canter, side), other = by(swapped, opposite);
    const [x, y, z] = mirror.centre;
    close(other.centre, [x, -y, z], side);
    assert.equal(other.width, mirror.width);
    assert.equal(other.height, mirror.height);
  }
  assert.equal(cockpitOf("trailer_reefer", false), null);
  assert.equal(right.backing.length, left.backing.length);
  assert.ok(left.backing.length > 0 && right.backing.every(([x, y], i) => x === left.backing[i][0] && y === -left.backing[i][1]));
});

test("the passenger's side looks over a wider field, on either side of the road", () => {
  for (const rightHand of [false, true]) {
    const { mirrors } = cockpitOf("car_sedan", rightHand);
    const field = side => mirrors.find(mirror => mirror.side === side).across_deg;
    assert.ok(field(rightHand ? "left" : "right") > field(rightHand ? "right" : "left"), `right-hand ${rightHand}`);
  }
});

test("what is behind on the left shows in the left mirror, on its left as the driver sees it", () => {
  for (const rightHand of [false, true]) {
    const { mirrors } = cockpitOf("car_sedan", rightHand);
    for (const [side, sign] of [["left", 1], ["right", -1]]) {
      const mirror = mirrors.find(m => m.side === side);
      const view = mirrorView(mirror);
      const vp = multiply(perspective(view.fovY, view.aspect, view.near, 200), lookAt(view.eye, view.target, [0, 0, 1]));
      // 15 m back, one metre further out than the mirror and one metre nearer the car's middle.
      const out = [mirror.centre[0] - 15, mirror.centre[1] + sign * 2.5, 0.8], in_ = [mirror.centre[0] - 15, mirror.centre[1] + sign * 0.5, 0.8];
      for (const point of [out, in_]) assert.ok(seen(vp, point)?.every(v => Math.abs(v) < 1), `${side}: ${point} is in the mirror`);
      const at = point => {
        const [u] = mirrorUV(seen(vp, point));
        return mirror.centre[1] + (u - 0.5) * mirror.width;   // the glass corner carrying u = 1 is the one toward the car's left
      };
      assert.ok(at([mirror.centre[0] - 15, mirror.centre[1] + 0.7, 0.8]) > at([mirror.centre[0] - 15, mirror.centre[1] - 0.7, 0.8]),
        `${side}: what is further left behind is further left in the glass`);
      // Nothing ahead of the glass is in the picture.
      assert.equal(seen(vp, [mirror.centre[0] + 2, mirror.centre[1], 1]), null, `${side}: ahead`);
      // The near plane is the glass itself.
      assert.ok(Math.abs(mirror.centre[0] - (view.eye[0] - view.near)) < 1e-6, `${side}: near plane at the glass`);
    }
  }
});

test("one mirror is redrawn each frame, and only from the seat with a graphics card that keeps up", () => {
  const mirrors = [{ side: "left" }, { side: "inside" }, { side: "right" }];
  const state = { next: 0 };
  const ok = { mode: "ego", software: false, quality: "auto", scale: 1, visible: () => true };
  assert.deepEqual([1, 2, 3, 4].map(() => mirrorTurn(state, mirrors, ok)), [0, 1, 2, 0]);
  assert.equal(mirrorTurn(state, mirrors, { ...ok, mode: "follow" }), null);
  assert.equal(mirrorTurn(state, mirrors, { ...ok, software: true }), null);
  assert.equal(mirrorTurn(state, mirrors, { ...ok, quality: "fast" }), null);
  // A machine that is behind keeps its mirrors, a quarter as often: flat glass tells a driver nothing.
  const slow = { next: 0 }, busy = { ...ok, scale: 0.5 };
  assert.deepEqual(Array.from({ length: 12 }, () => mirrorTurn(slow, mirrors, busy)).map(turn => turn ?? "-").join(""), "0---1---2---");
  assert.equal(mirrorTurn({ next: 0 }, mirrors, { ...ok, visible: mirror => mirror.side === "right" }), 2);
  assert.equal(mirrorTurn({ next: 0 }, mirrors, { ...ok, visible: () => false }), null);
});

test("a mirror's picture runs toward the car's left, the dial's writing toward its right", () => {
  const u = (corners, side) => corners.find(([, y, , , v]) => Math.sign(y) === side && v === 0)[3];
  const mirror = quadCorners([1, 0, 1], 0.2, 0.1), dial = quadCorners([1, 0, 1], 0.2, 0.1, true);
  assert.equal(u(mirror, 1), 1);
  assert.equal(u(dial, 1), 0, "the driver's left is the start of a line");
  assert.equal(u(dial, -1), 1);
});

test("where nothing is reflected the glass is told so, and that is not the same as no mirror being in view", () => {
  const ok = { mode: "ego", software: false, quality: "auto", scale: 1 };
  assert.equal(reflects(ok), true);
  for (const off of [{ mode: "follow" }, { software: true }, { quality: "fast" }]) assert.equal(reflects({ ...ok, ...off }), false);
  assert.equal(reflects({ ...ok, scale: 0.5 }), true, "a slow machine redraws them less often; it does not blank them");
});

test("software drawing is known by its name", () => {
  assert.equal(softwareDrawing("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)"), true);
  assert.equal(softwareDrawing("llvmpipe (LLVM 15.0.7, 256 bits)"), true);
  assert.equal(softwareDrawing("ANGLE (NVIDIA, Vulkan 1.3 (NVIDIA GeForce RTX 2080 Ti))"), false);
});

test("the cockpit shaders leave the version line to the compiler's caller", () => {
  assert.ok(!readFileSync(new URL("./cockpit-gl.js", import.meta.url), "utf8").includes("#version"));
});

// Test the uploaded close-up including the adjusted mirror arms. From a seated driver both
// A-pillars must leave the road straight ahead and the centre of each door glass clear.
function checkSight(key, asset, cockpit) {
  const { buffer, start, near } = asset;
  const uploaded = nearVertexData(asset);
  const view = new DataView(uploaded.buffer, uploaded.byteOffset, uploaded.byteLength);
  const indices = new DataView(buffer, start + near.index_at, near.indices * near.index_bytes);
  const index = n => near.index_bytes === 2 ? indices.getUint16(n*2, true) : indices.getUint32(n*4, true);
  const point = n => [0,4,8].map(k => view.getFloat32(index(n)*NEAR_STRIDE + k, true));
  const eye = driverHead(asset);
  const sub = (a,b) => [a[0]-b[0],a[1]-b[1],a[2]-b[2]];
  const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
  const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const targets = cockpit.mirrors.map(m => m.centre);
  if (cityMirrors(key)) for (const { centre:[x,y,z], width } of cockpit.mirrors) {
    for (const u of [-0.36,0.36]) targets.push([x,y+width*u,z]);
  }
  for (const m of cockpit.mirrors) if (m.yaw) {
    // Check all four corners as well as the centre against opaque triangles.
    const corners = quadCorners(m.centre, m.width, m.height, false, 0, 0, m.yaw);
    for (const i of [0, 1, 2, 5]) targets.push(corners[i].slice(0, 3));
  }
  const rays = [...targets.map(p => sub(p,eye)), [asset.size_m[0],0,0]];
  for (let i = 0; i < near.indices - (near.glass_indices ?? 0); i += 3) {
    if (asset.parts[view.getUint8(index(i)*NEAR_STRIDE + 26)]?.name === "driver") continue;
    const a = point(i), b = point(i+1), c = point(i+2);
    if (Math.max(a[0],b[0],c[0]) < eye[0]) continue;
    const e = sub(b,a), f = sub(c,a), s = sub(eye,a), q = cross(s,e);
    for (const ray of rays) {
      const h = cross(ray,f), det = dot(e,h);
      if (Math.abs(det) < 1e-12) continue;
      const u = dot(s,h)/det, v = dot(ray,q)/det, t = dot(f,q)/det;
      if (u >= 0 && v >= 0 && u+v <= 1 && t > 0 && t < 1)
        assert.fail(`${asset.key} blocked ${ray} at ${t}`);
    }
  }
}

// The glass is placed by hand on each mesh: a rebuilt mesh that no longer has anything there fails here.
for (const key of ["car_sedan", "car_crossover", "van_nv200", "truck_canter", "truck_isuzu", "chassis_isuzu", "tractor_daf", "cab_jp", "ambulance_gb", "ambulance_us_body", "bus_city_1", "bus_city_2", "bus_coach", "bus_us", "bus_gb_red", "bus_gb_green", "cvt_1", "cvt_2", "cvt_3", "cvt_4", "e_scooter", "heavy_naked", "scooter_1", "scooter_2"]) {
  const file = new URL(`../../assets/meshes/${key}.jmsh`, import.meta.url);
  test(`${key}: its mirrors and cluster lie on the mesh`, { skip: !existsSync(file) }, () => {
    const raw = readFileSync(file), asset = parseMeshAsset(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    const { vertices } = asset.near, data = nearVertexData(asset);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const cockpit = cockpitOf(key, key === "ambulance_gb");
    if (driverHead(asset)) {
      checkSight(key, asset, cockpit);
      if (cityMirrors(key) || ["truck_canter", "truck_isuzu", "chassis_isuzu"].includes(key)) {
        const reversed = mirrorNear(asset);
        checkSight(key, reversed, cockpitOf(reversed.key, true));
      }
    }
    for (const item of [...cockpit.mirrors.filter(mirror => mirror.side !== "inside"), ...cockpit.cluster ? [cockpit.cluster] : []]) {
      let nearest = Infinity;
      for (let i = 0; i < vertices; i++) {
        const p = [0, 4, 8].map(k => view.getFloat32(i * NEAR_STRIDE + k, true));
        nearest = Math.min(nearest, Math.hypot(...p.map((v, k) => v - item.centre[k])));
      }
      assert.ok(nearest < Math.hypot(item.width, item.height) / 2 + 0.02, `${item.side ?? "cluster"} at ${item.centre}: nearest vertex ${nearest.toFixed(3)} m`);
    }
  });
}

// The inside mirror shows the road through the rear window, not the backs of one's own seats and shelf: of rays through its
// picture, most leave the car (its glass aside).
for (const key of ["car_sedan", "car_crossover"]) {
  const file = new URL(`../../assets/meshes/${key}.jmsh`, import.meta.url);
  test(`${key}: the inside mirror looks out of the rear window`, { skip: !existsSync(file) }, () => {
    const raw = readFileSync(file), asset = parseMeshAsset(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    const { vertex_at, vertices, index_at, indices, index_bytes, glass_indices = 0 } = asset.near;
    const view = new DataView(asset.buffer, asset.start + vertex_at, vertices * NEAR_STRIDE);
    const index = new DataView(asset.buffer, asset.start + index_at, indices * index_bytes);
    const driver = asset.parts.findIndex(part => part.name === "driver");
    const faces = [];
    for (let i = 0; i < indices - glass_indices; i += 3) {
      const v = [0, 1, 2].map(k => index_bytes === 2 ? index.getUint16((i + k) * 2, true) : index.getUint32((i + k) * 4, true));
      if (view.getUint8(v[0] * NEAR_STRIDE + 26) !== driver) faces.push(v.map(n => [0, 4, 8].map(o => view.getFloat32(n * NEAR_STRIDE + o, true))));
    }
    const sub = (p, q) => p.map((c, i) => c - q[i]), dot = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    const cross = (p, q) => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
    const unit = p => p.map(c => c / Math.hypot(...p));
    const hit = (from, d, start) => faces.some(([a, b, c]) => {
      const e1 = sub(b, a), e2 = sub(c, a), h = cross(d, e2), det = dot(e1, h);
      if (Math.abs(det) < 1e-12) return false;
      const s = sub(from, a), u = dot(s, h) / det, q = cross(s, e1), w = dot(d, q) / det;
      return u >= 0 && w >= 0 && u + w <= 1 && dot(e2, q) / det > start;
    });
    const seen = mirrorView(cockpitOf(key, false).mirrors[2]);
    const ahead = unit(sub(seen.target, seen.eye)), right = unit(cross(ahead, [0, 0, 1])), up = cross(right, ahead);
    const tall = Math.tan(seen.fovY / 2), wide = tall * seen.aspect;
    let out = 0, all = 0;
    for (let u = -0.9; u <= 0.91; u += 0.15) for (let w = -0.9; w <= 0.91; w += 0.15, all++) {
      const d = unit(ahead.map((c, i) => c + right[i] * wide * u + up[i] * tall * w));
      if (!hit(seen.eye, d, seen.near + 0.07)) out++;
    }
    assert.ok(out / all >= 0.7, `${(100 * out / all).toFixed(0)} % of the mirror is the world outside`);
  });
}

// From the seat the picture is 83 degrees across (camera.js): a car's inside mirror is wholly in it, on a desktop.
for (const key of ["car_sedan", "car_crossover"]) {
  const file = new URL(`../../assets/meshes/${key}.jmsh`, import.meta.url);
  test(`${key}: the inside mirror is not cut by the picture's edge`, { skip: !existsSync(file) }, () => {
    const raw = readFileSync(file), eye = driverHead(parseMeshAsset(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)));
    const { centre, width } = cockpitOf(key, false).mirrors[2];
    const ahead = centre[0] - eye[0], aside = Math.abs(centre[1] + Math.sign(centre[1] - eye[1]) * width * 0.56 - eye[1]);
    const out = Math.atan2(aside, ahead);
    assert.ok(out < 1.45 / 2 - 0.01, `its far edge ${(out * 57.3).toFixed(1)} degrees out`);
  });
}
