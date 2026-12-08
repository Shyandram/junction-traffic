"use strict";

const add = (a, b) => a.map((value, index) => value + b[index]);
const sub = (a, b) => a.map((value, index) => value - b[index]);
const mult = (a, scalar) => a.map(value => value * scalar);
const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);
const cross = ([ax, ay, az], [bx, by, bz]) => [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
const unit = vector => mult(vector, 1 / Math.hypot(...vector));

function shade(hex, ratio) {
  const color = parseInt(hex.slice(1), 16);
  return "#" + [16, 8, 0].map(shift => Math.round(clamp((color >> shift & 255) * ratio, 0, 255)).toString(16).padStart(2, "0")).join("");
}

function face(list, points, color, twoSided = false) {
  list.push({ points, color, normal: twoSided ? null : cross(sub(points[1], points[0]), sub(points[2], points[0])) });
}

function surface(list, x, z, width, depth, color, y = 0) {
  const left = x - width / 2;
  const right = x + width / 2;
  const near = z - depth / 2;
  const far = z + depth / 2;
  face(list, [[left, y, near], [left, y, far], [right, y, far], [right, y, near]], color, true);
}

function prism(list, bottom, top, color) {
  face(list, top, shade(color, 1.11));
  const light = [-0.45, 0.78, -0.43];
  for (let index = 0; index < bottom.length; index++) {
    const next = (index + 1) % bottom.length;
    const points = [bottom[index], bottom[next], top[next], top[index]];
    const normal = unit(cross(sub(points[1], points[0]), sub(points[2], points[0])));
    face(list, points, shade(color, 0.76 + dot(normal, light) * 0.31));
  }
}

function box(list, x, z, width, depth, height, color, y = 0) {
  const ring = elevation => [
    [x - width / 2, elevation, z - depth / 2],
    [x - width / 2, elevation, z + depth / 2],
    [x + width / 2, elevation, z + depth / 2],
    [x + width / 2, elevation, z - depth / 2],
  ];
  prism(list, ring(y), ring(y + height), color);
}

function tree(list, x, z, size, color) {
  box(list, x, z, 0.38, 0.38, size * 0.75, "#635848", 0.15);
  const ring = (radius, y) => Array.from({ length: 6 }, (_, index) => {
    const angle = -index * Math.PI / 3;
    return [x + Math.cos(angle) * radius, y, z + Math.sin(angle) * radius];
  });
  prism(list, ring(size * 0.37, size * 0.48), ring(size * 0.66, size * 0.86), shade(color, 0.87));
  prism(list, ring(size * 0.66, size * 0.86), ring(size * 0.33, size * 1.33), color);
}

function building(list, x, z, w, d, floors, color) {
  const height = floors * 2.8;
  box(list, x, z, w, d, height, color, 0.18);
  box(list, x, z, w + 0.35, d + 0.35, 0.28, shade(color, 0.91), height + 0.18);
  box(list, x - w * 0.19, z + d * 0.17, w * 0.21, d * 0.22, 0.85, "#81817a", height + 0.46);
  for (let floor = 0; floor < floors; floor++) {
    const land = floor * 2.8;
    const windowHeight = floor === 0 ? 1.65 : 1.16;
    const y = land + 0.83;
    const frame = shade(color, 0.87);
    for (const side of [-1, 1]) {
      const front = z + side * d / 2;
      for (let i = 0; i < Math.floor(w / 3); i++) {
        const at = x - w / 2 + 1.5 + i * 3;
        box(list, at, front, 1.66, 0.12, windowHeight + 0.15, frame, y - 0.075);
        box(list, at, front + side * 0.07, 1.39, 0.12, windowHeight, "#4e6465", y);
      }
      const edge = x + side * w / 2;
      for (let i = 0; i < Math.floor(d / 3); i++) {
        const at = z - d / 2 + 1.5 + i * 3;
        box(list, edge, at, 0.16, 1.35, windowHeight, "#4b5d5e", y);
      }
    }
  }
}

function intersection() {
  const ground = [];
  const solid = [];
  surface(ground, 0, 0, 420, 420, "#5d6359");
  surface(ground, 0, 0, 166, 10, "#383f42", 0.01);
  surface(ground, 0, 0, 10, 166, "#383f42", 0.01);
  for (const side of [-1, 1]) {
    for (let segment = 13; segment < 81; segment += 5.7) {
      for (const line of [-0.17, 0.17]) {
        surface(ground, segment * side, line, 3, 0.095, "#c0a061", 0.025);
        surface(ground, line, segment * side, 0.095, 3, "#c0a061", 0.025);
      }
    }
    for (let stripe = -4.4; stripe <= 4.5; stripe += 0.97) {
      surface(ground, stripe, side * 6.8, 0.58, 1.7, "#c4c2b0", 0.025);
      surface(ground, side * 6.8, stripe, 1.7, 0.58, "#c4c2b0", 0.025);
    }
    surface(ground, side * 8.85, -side * LANE, 0.23, 4.7, "#e6dfc6", 0.03);
    surface(ground, side * LANE, side * 8.85, 4.7, 0.23, "#e6dfc6", 0.03);
    for (const other of [-1, 1]) {
      surface(ground, side * 44.4, other * 44.4, 78.7, 78.7, "#aaa693", 0.134);
      surface(ground, side * 45.35, other * 45.35, 76.5, 76.5, "#838d73", 0.14);
    }
  }
  // Leave the near blocks open to expose approaching traffic.
  building(solid, -19, -16, 14, 13, 3, "#b57558");
  building(solid, -36, -17, 16, 13, 2, "#c3b6a1");
  building(solid, -19, -35, 14, 15, 2, "#b5a991");
  building(solid, 17, -22, 13, 20, 3, "#bab59d");
  building(solid, 34, -20, 14, 17, 4, "#a88e78");
  building(solid, 53, -19, 15, 15, 2, "#b6a69a");
  building(solid, -41, 20, 16, 17, 2, "#a68d71");
  building(solid, 48, 46, 17, 14, 2, "#af8671");
  surface(ground, 23, 20, 26, 20, "#747a73", 0.15);
  surface(ground, 23, 20, 24, 4.2, "#686f6b", 0.155);
  for (let x = 12; x <= 34; x += 2.75) {
    for (const z of [14, 26]) surface(ground, x, z, 0.12, 6, "#c4c0a9", 0.16);
  }
  surface(ground, -21, 21, 21, 23, "#78885e", 0.15);
  surface(ground, -21, 21, 2.3, 23, "#b2aa8e", 0.16);
  surface(ground, -21, 21, 21, 2.3, "#b2aa8e", 0.16);
  surface(ground, -21, 21, 6, 6, "#b2aa8e", 0.17);
  box(solid, -21, 21, 3.5, 3.5, 0.48, "#aaad9f", 0.17);
  box(solid, -21, 21, 2.85, 2.85, 0.045, "#749b92", 0.66);
  for (const [x, z] of [
    [-10, 15], [-11, 28], [-15, 15], [-26, 15], [-28, 27], [-15, 27], [-34, 11], [-43, 10], [-56, 10],
    [10, 35], [24, 35], [36, 34], [44, 13], [53, 12], [11, -10], [25, -10], [38, -10], [-10, -28],
    [-10, -48], [-11, -61], [9, -41], [10, -55], [-10, 43], [-10, 57], [12, 57], [30, 44], [30, 57],
    [63, -13], [63, 12], [-56, -11], [-61, 33], [51, 29], [-34, 40], [-24, 47], [28, -43], [40, -41],
  ]) {
    const variation = Math.abs(x * 17 + z * 31) % 7;
    surface(ground, x + 1, z + 1.15, 3.2, 2.3, "#667253", 0.18);
    tree(solid, x, z, 2 + variation * 0.22, ["#61794d", "#788750", "#879359"][variation % 3]);
  }
  for (const [x, z] of [[-6.1, -10], [6.1, 10], [-10, 6.1], [10, -6.1], [6.1, 33], [-6.1, -33], [-33, 6.1], [33, -6.1]]) {
    box(solid, x, z, 0.13, 0.13, 4.3, "#686b61", 0.13);
    box(solid, x, z, 0.6, 0.35, 0.15, "#bdb9a1", 4.42);
  }
  return { ground, solid };
}

function lights(list, world) {
  for (let route = 0; route < 4; route++) {
    const { x: dx, z: dz, axis } = APPROACHES[route];
    const x = -dx * 8.7 - dz * 5.7;
    const z = -dz * 8.7 + dx * 5.7;
    box(list, x, z, 0.53, 0.53, 0.22, "#686a5e", 0.13);
    box(list, x, z, 0.19, 0.19, 3.74, "#666b63", 0.35);
    box(list, x, z, 0.61, 0.61, 1.23, "#303639", 3.77);
    const state = world.signal(axis);
    for (const [index, color, active] of [
      [0, "#76ef96", state === "green"], [1, "#ffd66b", state === "yellow"], [2, "#ff6353", state === "red"],
    ]) {
      box(list, x, z, 0.65, 0.65, 0.22, active ? color : "#3c4340", 3.91 + index * 0.36);
    }
  }
}

function vehicle(list, car, player) {
  const side = Math.cos(car.angle);
  const forward = Math.sin(car.angle);
  const point = (x, y, z) => [car.x + x * side + z * forward, y, car.z - x * forward + z * side];
  const ring = (width, rear, front, y) => [
    point(-width / 2, y, rear), point(-width / 2, y, front),
    point(width / 2, y, front), point(width / 2, y, rear),
  ];
  face(list, ring(2.12, -2.3, 2.18, 0.045), player ? "#d89252" : "#2d3335", true);
  prism(list, ring(1.87, -2.12, 2.12, 0.16), ring(1.9, -2.15, 2.15, 0.79), car.color);
  prism(list, ring(1.64, -1.33, 1.16, 0.78), ring(1.39, -0.92, 0.56, 1.43), "#43585d");
  prism(list, ring(1.4, -0.92, 0.56, 1.42), ring(1.39, -0.90, 0.54, 1.47), car.color);
  for (const wheel of [-1, 1]) {
    for (const axle of [-1.32, 1.32]) {
      const lower = [
        point(wheel * 0.86 - 0.12, 0.065, axle - 0.37), point(wheel * 0.86 - 0.12, 0.065, axle + 0.37),
        point(wheel * 0.86 + 0.12, 0.065, axle + 0.37), point(wheel * 0.86 + 0.12, 0.065, axle - 0.37),
      ];
      prism(list, lower, lower.map(([x, , z]) => [x, 0.59, z]), "#24292a");
    }
    for (const [end, color] of [[-2.156, "#ea6050"], [2.156, "#fff3c6"]]) {
      const x = wheel * 0.58;
      face(list, [point(x - 0.29, 0.53, end), point(x + 0.29, 0.53, end),
        point(x + 0.29, 0.69, end), point(x - 0.29, 0.69, end)], color, true);
    }
  }
}

function clipNear(points) {
  const clipped = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (a[2] >= 1) clipped.push(a);
    if ((a[2] >= 1) !== (b[2] >= 1)) {
      clipped.push(add(a, mult(sub(b, a), (1 - a[2]) / (b[2] - a[2]))));
    }
  }
  return clipped;
}

class StreetRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.groundCache = document.createElement("canvas");
    const { ground, solid } = intersection();
    this.ground = ground;
    this.solid = solid;
  }

  draw(world, mode, orbit, zoom, width, height) {
    const ctx = this.context;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }
    const player = world.player;
    const perspective = mode === "chase" && player;
    const bearing = 0.61 + orbit;
    const top = mode === "top";
    let camera = [Math.sin(bearing) * 120, top ? 1400 : 123, Math.cos(bearing) * 120];
    let target = [0, 0, 0];
    if (top) camera = [Math.sin(orbit) * 0.1, 1400, Math.cos(orbit) * 0.1];
    if (perspective) {
      const heading = player.angle + orbit;
      camera = [player.x - Math.sin(heading) * 9.4 / zoom, 4.65, player.z - Math.cos(heading) * 9.4 / zoom];
      target = [player.x + Math.sin(player.angle) * 11, 0.35, player.z + Math.cos(player.angle) * 11];
    }
    const forward = unit(sub(target, camera));
    const right = unit(cross(forward, [0, 1, 0]));
    const up = cross(right, forward);
    const scale = Math.min(width / (top ? 116 : 112), height / (top ? 102 : 71)) * zoom;
    const focal = Math.min(width * 0.87, height * 1.17);
    const centerY = height * (perspective ? 0.56 : 0.48);
    function cameraPoint(point) {
      const relative = sub(point, camera);
      return [dot(relative, right), dot(relative, up), dot(relative, forward)];
    }
    function drawFace(context, points, color) {
      context.beginPath();
      for (let index = 0; index < points.length; index++) {
        const [x, y, depth] = points[index];
        const ratio = perspective ? focal / depth : scale;
        const sx = width / 2 + x * ratio;
        const sy = centerY - y * ratio;
        if (index === 0) context.moveTo(sx, sy);
        else context.lineTo(sx, sy);
      }
      context.closePath();
      context.fillStyle = color;
      context.fill();
    }
    const project = points => perspective ? clipNear(points.map(cameraPoint)) : points.map(cameraPoint);
    const viewKey = [mode, orbit, zoom, pixelWidth, pixelHeight].join("/");
    if (perspective || this.groundKey !== viewKey) {
      const ground = this.groundCache;
      if (ground.width !== pixelWidth || ground.height !== pixelHeight) {
        ground.width = pixelWidth;
        ground.height = pixelHeight;
      }
      const base = ground.getContext("2d");
      base.setTransform(ratio, 0, 0, ratio, 0, 0);
      const sky = base.createLinearGradient(0, 0, 0, height);
      sky.addColorStop(0, "#758b92");
      sky.addColorStop(0.65, "#c4b6a0");
      base.fillStyle = sky;
      base.fillRect(0, 0, width, height);
      for (const tile of this.ground) {
        const points = project(tile.points);
        if (points.length >= 3) drawFace(base, points, tile.color);
      }
      this.groundKey = perspective ? null : viewKey;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.drawImage(this.groundCache, 0, 0, width, height);
    const actors = [];
    lights(actors, world);
    world.cars.forEach(car => vehicle(actors, car, false));
    if (player) vehicle(actors, player, true);
    const fixedFacing = mult(forward, -1);
    function projected(shape) {
      const facing = perspective ? sub(camera, shape.points[0]) : fixedFacing;
      if (shape.normal && dot(shape.normal, facing) <= 0) return null;
      const points = project(shape.points);
      if (points.length < 3) return null;
      const depth = points.reduce((sum, point) => sum + point[2], 0) / points.length;
      return { points, depth, color: shape.color };
    }
    if (perspective || this.solidKey !== viewKey) {
      this.projectedSolid = this.solid.map(projected).filter(Boolean);
      this.solidKey = perspective ? null : viewKey;
    }
    const visible = this.projectedSolid.concat(actors.map(projected).filter(Boolean));
    visible.sort((a, b) => b.depth - a.depth);
    for (const shape of visible) drawFace(ctx, shape.points, shape.color);
    const vignette = ctx.createRadialGradient(width / 2, height * 0.45, height * 0.21, width / 2, height * 0.48, width * 0.68);
    vignette.addColorStop(0, "transparent");
    vignette.addColorStop(1, "rgba(18, 24, 23, 0.26)");
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, width, height);
  }
}
