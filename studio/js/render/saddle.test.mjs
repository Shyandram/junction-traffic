import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { cockpitOf, quadCorners, steered } from "./cockpit.js";
import { parseMeshAsset } from "./mesh-assets.js";
import { NEAR_STRIDE, partPoint } from "./mesh-v2.js";
import { cabinBounds, driverHead } from "./driver-eye.js";
import { riderEye, saddleNear, saddleSeat } from "./saddle.js";
import { Camera } from "./camera.js";

const close = (got, want, say) => want.forEach((value, i) => assert.ok(Math.abs(got[i] - value) < 1e-6, `${say}: ${got} is not ${want}`));

test("a part of the machine that turns with the bar turns as the shader turns the mesh", () => {
  const steer = { at: [0.427, 0, 0.768], axis: [-0.43837, 0, 0.89879] }, p = [0.305, 0.308, 1.212];
  close(steered(steer, 0.3, p), partPoint([], 0, p, 0, 0.3, steer, 1), "turned");
  close(steered(steer, 0, p), p, "straight");
  close(steered(undefined, 0.3, p), p, "no axis");
});

test("a dial lies flat on its pod with the top of its figures away from the rider, and a glass is canted", () => {
  const flat = quadCorners([0, 0, 1], 0.1, 0.06, true, Math.PI / 2);
  for (const corner of flat) assert.ok(Math.abs(corner[2] - 1) < 1e-9, "level");
  assert.ok(flat.find(c => c[4] === 1)[0] > flat.find(c => c[4] === 0)[0], "the top of the writing is ahead");
  const canted = quadCorners([0, 0, 1], 0.1, 0.06, false, 0, 0.4);
  assert.ok(canted.find(c => c[3] === 1 && c[4] === 0)[2] > canted.find(c => c[3] === 0 && c[4] === 0)[2], "the left end is up");
});

const MACHINES = ["cvt_1", "cvt_2", "cvt_3", "cvt_4", "e_scooter", "heavy_naked", "scooter_1", "scooter_2"];
for (const key of MACHINES) {
  const file = new URL(`../../assets/meshes/${key}.jmsh`, import.meta.url);
  test(`${key}: from the saddle the machine is there and the rider is not, but for the hands`, { skip: !existsSync(file) }, () => {
    const raw = readFileSync(file), asset = parseMeshAsset(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    const eye = riderEye(asset);
    assert.ok(eye[0] < 0.1 && eye[0] > -0.6 && eye[1] === 0 && eye[2] > 1.5 && eye[2] < 1.78, `eye ${eye}`);
    const saddle = saddleNear(asset);
    assert.equal(saddle.key, `${key}:saddle`);
    assert.ok(saddle.near.indices > 0 && saddle.near.indices < asset.near.indices && saddle.near.indices % 3 === 0);
    const { vertex_at, vertices, index_at, indices, index_bytes } = saddle.near;
    const view = new DataView(saddle.buffer, saddle.start + vertex_at, vertices * NEAR_STRIDE), index = new DataView(saddle.buffer, saddle.start + index_at, indices * index_bytes);
    let high = 0, left = 0, right = 0;
    for (let i = 0; i < indices; i++) {
      const o = (index_bytes === 2 ? index.getUint16(i * 2, true) : index.getUint32(i * 4, true)) * NEAR_STRIDE;
      const [y, z] = [view.getFloat32(o + 4, true), view.getFloat32(o + 8, true)];
      high = Math.max(high, z);
      if (z > 1.1 && y > 0.25) left++;
      if (z > 1.1 && y < -0.25) right++;
    }
    assert.ok(high < 1.3, `nothing stands before the eye: ${high} m`);
    assert.ok(left > 0 && right > 0, "both mirrors are kept");
    assert.equal(saddleNear(asset), saddle, "made once");
    const cockpit = cockpitOf(saddle.key, false);
    assert.ok(cockpit?.mirrors.length === 2 && cockpit.cluster && cockpit.steers, "it has mirrors, a dial and a bar that turns");
  });
}

// Paint the driver sees above the sill and inside the door mirrors is a lining that the mesh has in the body's colour.
for (const key of ["car_sedan", "car_crossover", "van_nv200", "truck_isuzu", "bus_city_1", "cvt_1"]) {
  const file = new URL(`../../assets/meshes/${key}.jmsh`, import.meta.url);
  test(`${key}: where its own paint is a lining`, { skip: !existsSync(file) }, () => {
    const raw = readFileSync(file), asset = parseMeshAsset(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    const [sill, half] = cabinBounds(asset);
    if (key === "cvt_1") return assert.ok(sill > 1e6 && half === 0, "a motorcycle is all outside");
    const eye = driverHead(asset);
    assert.ok(sill < eye[2] - 0.1 && sill > eye[2] - 0.4, `${sill} under the eye at ${eye[2]}`);
    assert.ok(half > Math.abs(eye[1]) + 0.2 && half < cockpitOf(key, false).mirrors[0].centre[1], `${half}: past the driver, short of the door mirror`);
  });
}

test("the crossover's door glasses fill their housings where the mesh's own glass is", () => {
  // The mesh's own mirror glass, a slanted pane: x 0.431 to 0.573, |y| 0.852 to 1.063, z 1.036 to 1.193.
  for (const mirror of cockpitOf("car_crossover", false).mirrors.slice(0, 2)) {
    const [x, side, z] = mirror.centre, y = Math.abs(side);
    assert.ok(x >= 0.43 && x <= 0.46, `just at the rear of the pane: ${x}`);
    assert.ok(y - mirror.width / 2 >= 0.852 && y + mirror.width / 2 <= 1.065 && mirror.width >= 0.19, `${y} ${mirror.width}`);
    assert.ok(z - mirror.height / 2 >= 1.036 && z + mirror.height / 2 <= 1.193 && mirror.height >= 0.135);
  }
});

test("the light lorry has its speed on its own dashboard, before the driver", () => {
  const { cluster } = cockpitOf("truck_canter", false);
  const [x, y, z] = cluster.centre;
  assert.ok(x > 1.42 + 0.45 && x < 2.2 && Math.abs(y - 0.406) < 0.02 && z < 1.565 - 0.2 && z > 1.2, `${cluster.centre}`);
  assert.ok((1.565 - z) / (x - 1.421) < Math.tan(27 * Math.PI / 180), "within the picture");
  assert.ok(cluster.plain && cockpitOf("truck_canter", true).cluster.centre[1] < 0);
});

// What a rider must see at once: the signal heads 5 m up by a stop line 5 m or 30 m before the machine's front and the far
// head 12 m past it, below the buttons' row; the two mirrors and the dial at the picture's lower edge.
for (const key of ["cvt_1", "e_scooter", "scooter_1", "heavy_naked"]) {
  const file = new URL(`../../assets/meshes/${key}.jmsh`, import.meta.url);
  test(`${key}: from the saddle the signals, the mirrors and the dial are in one picture`, { skip: !existsSync(file) }, () => {
    const raw = readFileSync(file), asset = parseMeshAsset(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    const seat = saddleSeat(asset), agent = { id: "a", type: "motorcycle", position_m: [0, 0, 0], yaw_rad: 0, length_m: asset.size_m[0] };
    assert.equal(seat.gaze, -0.06, "the gaze is the car's: the road and the lights, not the bar");
    const camera = new Camera();
    camera.setMode("ego");
    // Canvas sizes on a desktop and a phone, and how far down the buttons over the top reach (a phone's wrap into three rows).
    for (const [width, height, bar] of [[1280, 610, 95], [390, 636, 170]]) {
      camera.update(width, height, agent, 0.1, { ...seat, body: agent });
      const pixel = p => {
        const m = camera.viewProj, at = row => m[row] * p[0] + m[4 + row] * p[1] + m[8 + row] * p[2] + m[12 + row];
        assert.ok(at(3) > 0, `${p} behind the eye`);
        return [(at(0) / at(3) + 1) / 2 * width, (1 - at(1) / at(3)) / 2 * height];
      };
      const see = (p, what, top) => {
        const [x, y] = pixel(p);
        assert.ok(x >= 0 && x <= width && y >= top && y <= height - 4, `${width}x${height} ${what}: ${x.toFixed(0)}, ${y.toFixed(0)}`);
      };
      const front = asset.size_m[0] / 2;
      for (const line of [5, 30]) for (const side of [3, -3]) {
        see([front + line, side, 5], `near head, stop line ${line} m`, bar);
        see([front + line + 12, side, 5], `far head, stop line ${line} m`, bar);
      }
      const { mirrors, cluster } = cockpitOf(key, false);
      for (const mirror of mirrors) see(mirror.centre, `${mirror.side} mirror`, height / 2);
      see(cluster.centre, "dial", height / 2);
      const across = pixel([cluster.centre[0], cluster.centre[1] - cluster.width / 2, cluster.centre[2]])[0]
        - pixel([cluster.centre[0], cluster.centre[1] + cluster.width / 2, cluster.centre[2]])[0];
      assert.ok(across >= 28, `the dial is ${across.toFixed(0)} px across`);
    }
  });
}
