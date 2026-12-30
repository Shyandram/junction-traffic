// For the tests of the cameras: where a point of the world falls in a picture, written out from the definition in sensor-camera.js
// and independent of the code that draws; and how far the edges of paint in a picture lie from where they should.

const turnZ = a => [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
const turnY = a => [[Math.cos(a), 0, Math.sin(a)], [0, 1, 0], [-Math.sin(a), 0, Math.cos(a)]];
const turnX = a => [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
const times = (a, b) => a.map(row => b[0].map((_, k) => row.reduce((sum, value, i) => sum + value * b[i][k], 0)));
const rotation = ({ yaw_rad = 0, pitch_rad = 0, roll_rad = 0 }) => times(times(turnZ(yaw_rad), turnY(-pitch_rad)), turnX(roll_rad));
// The coordinates of a world direction in turned axes.
const into = (r, v) => [0, 1, 2].map(k => r[0][k] * v[0] + r[1][k] * v[1] + r[2][k] * v[2]);

// World point -> [u, v] in pixels from the upper left corner, or null behind the camera.
export function project(point, body, spec) {
  const inBody = into(rotation(body), point.map((value, k) => value - body.position_m[k]));
  const [forward, left, up] = into(rotation(spec), [inBody[0] - spec.forward_m, inBody[1] - spec.left_m, inBody[2] - spec.up_m]);
  return forward > 0 ? [spec.cx - spec.fx * left / forward, spec.cy - spec.fy * up / forward] : null;
}

// Runs in the page (it is sent there as text). For each line [from, to] in pixels, an edge of light paint on dark road: across it at
// many places, where the brightness passes the middle between its two sides. data: rows from the top, 4 bytes a pixel.
// -> [{ mean, largest, seen }]: the offsets in pixels across the line, their mean, the largest one, and at how many of 60 places.
export function edgeOffsets(data, width, height, lines) {
  const REACH = 5, STEP = 0.1;
  const light = (x, y) => {   // between pixel centres, which lie at .5
    const px = x - 0.5, py = y - 0.5, x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
    const at = (i, j) => { const o = (j * width + i) * 4; return data[o] + data[o + 1] + data[o + 2]; };
    return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
  };
  return lines.map(([from, to]) => {
    const long = Math.hypot(to[0] - from[0], to[1] - from[1]), nx = -(to[1] - from[1]) / long, ny = (to[0] - from[0]) / long;
    const offsets = [];
    for (let k = 0; k < 60; k++) {
      const t = 0.15 + 0.7 * k / 59, x = from[0] + (to[0] - from[0]) * t, y = from[1] + (to[1] - from[1]) * t;
      if (x < 8 || y < 8 || x > width - 9 || y > height - 9) continue;
      const profile = [];
      for (let d = -REACH; d <= REACH + 1e-9; d += STEP) profile.push(light(x + nx * d, y + ny * d));
      const near = profile.slice(0, 15).reduce((a, b) => a + b) / 15, far = profile.slice(-15).reduce((a, b) => a + b) / 15;
      if (Math.abs(near - far) < 60) continue;   // no paint here (worn, or something stands before it)
      const middle = (near + far) / 2, passed = [];
      for (let i = 1; i < profile.length; i++) if ((profile[i - 1] - middle) * (profile[i] - middle) <= 0 && profile[i] !== profile[i - 1])
        passed.push(-REACH + (i - 1 + (middle - profile[i - 1]) / (profile[i] - profile[i - 1])) * STEP);
      if (passed.length === 1) offsets.push(passed[0]);
    }
    const mean = offsets.reduce((a, b) => a + b, 0) / (offsets.length || 1);
    return { mean, largest: Math.max(0, ...offsets.map(Math.abs)), seen: offsets.length };
  });
}
