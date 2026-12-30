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

function solidShell(list, rings, color) {
  face(list, rings.at(-1), shade(color, 1.11));
  const light = [-0.45, 0.78, -0.43];
  for (let ring = 1; ring < rings.length; ring++) {
    const bottom = rings[ring - 1];
    const top = rings[ring];
    for (let index = 0; index < bottom.length; index++) {
      const next = (index + 1) % bottom.length;
      const points = [bottom[index], bottom[next], top[next], top[index]];
      const normal = unit(cross(sub(points[1], points[0]), sub(points[2], points[0])));
      face(list, points, shade(color, 0.76 + dot(normal, light) * 0.31));
    }
  }
}

function roundColumn(list, x, z, profile, color) {
  const rings = profile.map(([elevation, radius]) =>
    CANOPY_ANGLES.map(angle => [x + radius * Math.cos(angle), elevation, z + radius * Math.sin(angle)]));
  solidShell(list, rings, color);
}

function streetLamp(list, x, z) {
  const direction = Math.abs(x) < Math.abs(z) ? [-Math.sign(x), 0, 0] : [0, 0, -Math.sign(z)];
  const side = cross(direction, [0, 1, 0]);
  const shoulder = [x, 5.3, z];
  const reach = 1.16;
  roundColumn(list, x, z, [[0.13, 0.20], [0.22, 0.20], [0.28, 0.112]], "#767870");
  roundColumn(list, x, z, [[0.27, 0.105], [5.3, 0.048]], "#686d68");
  const arm = Array.from({ length: 6 }, (_, i) => {
    const bend = i * Math.PI / 10;
    const center = add(add(shoulder, mult(direction, reach * (1 - Math.cos(bend)))), [0, 0.78 * Math.sin(bend), 0]);
    const tangent = unit(add(mult(direction, reach * Math.sin(bend)), [0, 0.78 * Math.cos(bend), 0]));
    const radial = cross(side, tangent);
    const radius = 0.048 - i * 0.0026;
    return TRUNK_ANGLES.map(angle => add(center,
      add(mult(side, radius * Math.cos(angle)), mult(radial, radius * Math.sin(angle)))));
  });
  solidShell(list, arm, "#686d68");
  const center = add(shoulder, add(mult(direction, reach + 0.21), [0, 0.74, 0]));
  const shell = (height, length, width) => CANOPY_ANGLES.map(angle => add(center,
    add(add(mult(direction, length * Math.sin(angle)), mult(side, -width * Math.cos(angle))), [0, height, 0])));
  const underside = shell(-0.068, 0.30, 0.127);
  face(list, underside.slice().reverse(), "#ddd8ba");
  solidShell(list, [underside, shell(-0.025, 0.35, 0.158), shell(0.044, 0.28, 0.122)], "#777d78");
}

function tree(list, x, z, size, color) {
  const phase = 0.11 * x + 0.19 * z;
  const lean = 0.09 * Math.sin(phase);
  const ring = (angles, radius, elevation, irregularity) => angles.map(angle => {
    const offset = angle + phase;
    const lobes = 1 + irregularity * Math.cos(3 * offset) + irregularity * 0.6 * Math.sin(5 * offset);
    return [x + Math.cos(offset) * radius * lobes + lean * elevation,
      elevation, z + Math.sin(offset) * radius * lobes];
  });
  solidShell(list, [ring(TRUNK_ANGLES, 0.2, 0.15, 0), ring(TRUNK_ANGLES, 0.13, size * 0.79, 0)], "#635848");
  const foliage = [ring(CANOPY_ANGLES, size * 0.28, size * 0.50, 0.09),
    ring(CANOPY_ANGLES, size * 0.60, size * 0.72, 0.10),
    ring(CANOPY_ANGLES, size * 0.61, size * 1.015, 0.10),
    ring(CANOPY_ANGLES, size * 0.22, size * 1.34, 0.11)];
  face(list, foliage[0].slice().reverse(), shade(color, 0.63));
  solidShell(list, foliage, color);
}

function facadeRing(x, z, width, depth, elevation, bevel) {
  const left = x - width / 2, right = x + width / 2;
  const near = z - depth / 2, far = z + depth / 2;
  return [[left + bevel, elevation, near], [left, elevation, near + bevel],
    [left, elevation, far - bevel], [left + bevel, elevation, far],
    [right - bevel, elevation, far], [right, elevation, far - bevel],
    [right, elevation, near + bevel], [right - bevel, elevation, near]];
}

function curvedFacadeRing(x, z, width, depth, elevation, radius) {
  const u = width / 2 - radius, v = depth / 2 - radius;
  return [[-u, -v], [-u, v], [u, v], [u, -v]].flatMap(([dx, dz], corner) =>
    [0, 1, 2, 3].map(step => {
      const angle = -(1 + corner + step / 3) * Math.PI / 2;
      return [x + dx + radius * Math.cos(angle), elevation, z + dz + radius * Math.sin(angle)];
    }));
}

function facadeWindow(list, origin, across, outward, width, height, frame) {
  const reverse = dot(cross(across, [0, 1, 0]), outward) > 0;
  const rim = (w, h, bevel, depth) => {
    const outline = facadeRing(0, height / 2, w, h, depth, bevel);
    return (reverse ? outline.reverse() : outline)
      .map(([u, normal, up]) => add(origin, add(mult(across, u), add(mult(outward, normal), [0, up, 0]))));
  };
  const outside = rim(width, height, 0.075, 0.015);
  const bezel = rim(width - 0.09, height - 0.09, 0.048, 0.105);
  const pane = bezel.map(point => add(point, mult(outward, -0.07)));
  const reveal = shade(frame, 0.77);
  for (let i = 0; i < outside.length; i++) {
    const j = (i + 1) % outside.length;
    face(list, [outside[i], outside[j], bezel[j], bezel[i]], frame);
    face(list, [bezel[i], bezel[j], pane[j], pane[i]], reveal);
  }
  face(list, pane, "#4e6465");
}

function building(list, x, z, w, d, floors, color) {
  const floorHeight = 2.8;
  const base = 0.18, height = base + floors * floorHeight;
  const setback = floors > 2 ? 0.83 : 0.38;
  const store = (width, depth, bottom, top, radius, paint) => solidShell(list,
    [curvedFacadeRing(x, z, width, depth, bottom, radius),
      curvedFacadeRing(x, z, width, depth, top, radius)], paint);
  const entry = base + floorHeight;
  store(w - 2.12, d - 2.12, base, entry, 0.88, shade(color, 0.83));
  for (const side of [-1, 1]) {
    for (const fraction of [-0.40, -0.13, 0.13, 0.40]) {
      roundColumn(list, x + fraction * w, z + side * (d / 2 - 0.36),
        [[base, 0.25], [base + 0.13, 0.25], [base + 0.20, 0.19], [entry, 0.19]], shade(color, 0.92));
    }
  }
  store(w + 0.20, d + 0.20, entry - 0.05, entry + 0.17, 1.13, shade(color, 1.07));
  if (floors > 2) store(w, d, entry + 0.17, height - floorHeight, 1.05, color);
  const upperW = w - setback * 2, upperD = d - setback * 2;
  store(upperW, upperD, Math.max(entry + 0.17, height - floorHeight), height, 0.96, color);
  solidShell(list, [curvedFacadeRing(x, z, upperW + 0.24, upperD + 0.24, height, 1.04),
    curvedFacadeRing(x, z, upperW + 0.24, upperD + 0.24, height + 0.19, 1.04),
    curvedFacadeRing(x, z, upperW + 0.08, upperD + 0.08, height + 0.29, 0.96)], shade(color, 0.91));
  const roofX = x - w * 0.13, roofZ = z + d * 0.12;
  solidShell(list, [curvedFacadeRing(roofX, roofZ, w * 0.24, d * 0.25, height + 0.29, 0.49),
    curvedFacadeRing(roofX, roofZ, w * 0.22, d * 0.23, height + 0.96, 0.46),
    curvedFacadeRing(roofX, roofZ, w * 0.18, d * 0.19, height + 1.09, 0.41)], "#81817a");
  for (let floor = 0; floor < floors; floor++) {
    const ground = floor === 0;
    const indoorInset = ground ? 1.06 : floor === floors - 1 ? setback : 0;
    const width = w - 2 * indoorInset, depth = d - 2 * indoorInset;
    const windowHeight = ground ? 1.78 : 1.16;
    const y = base + floor * floorHeight + (ground ? 0.49 : 0.83);
    const frame = shade(color, 0.87);
    for (const side of [-1, 1]) {
      const front = z + side * depth / 2;
      const n = Math.floor((width - 1.4) / 3);
      for (let i = 0; i < n; i++) {
        const at = x + (i - (n - 1) / 2) * 3;
        facadeWindow(list, [at, y - 0.075, front], [1, 0, 0], [0, 0, side],
          1.62, windowHeight + 0.15, frame);
      }
      const edge = x + side * width / 2;
      const m = Math.floor((depth - 1.4) / 3);
      for (let i = 0; i < m; i++) {
        const at = z + (i - (m - 1) / 2) * 3;
        facadeWindow(list, [edge, y - 0.075, at], [0, 0, 1], [side, 0, 0],
          1.46, windowHeight + 0.15, frame);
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
  roundColumn(solid, -21, 21, [[0.17, 1.67], [0.22, 1.80], [0.56, 1.80], [0.65, 1.72]], "#aaad9f");
  roundColumn(solid, -21, 21, [[0.65, 1.55], [0.666, 1.55]], "#749b92");
  for (const [x, z] of [
    [-10, 15], [-11, 28], [-15, 15], [-26, 15], [-28, 27], [-15, 27], [-34, 11], [-43, 10], [-56, 10],
    [10, 35], [24, 35], [36, 34], [44, 13], [53, 12], [11, -10], [25, -10], [38, -10], [-10, -28],
    [-10, -48], [-11, -61], [9, -41], [10, -55], [-10, 43], [-10, 57], [12, 57], [30, 44], [30, 57],
    [63, -13], [63, 12], [-56, -11], [-61, 33], [51, 29], [-34, 40], [-24, 47], [28, -43], [40, -41],
  ]) {
    const variation = Math.abs(x * 17 + z * 31) % 7;
    face(ground, CANOPY_ANGLES.map(angle => [x + 1 + 1.6 * Math.cos(angle), 0.18,
      z + 1.15 + 1.15 * Math.sin(angle)]), "#667253", true);
    tree(solid, x, z, 2 + variation * 0.22, ["#61794d", "#788750", "#879359"][variation % 3]);
  }
  for (const [x, z] of [[-6.1, -10], [6.1, 10], [-10, 6.1], [10, -6.1], [6.1, 33], [-6.1, -33], [-33, 6.1], [33, -6.1]]) {
    streetLamp(solid, x, z);
  }
  return { ground, solid };
}

function lights(list, world) {
  for (let route = 0; route < 4; route++) {
    const { x: dx, z: dz, axis } = APPROACHES[route];
    const x = -dx * 8.7 - dz * 5.7;
    const z = -dz * 8.7 + dx * 5.7;
    roundColumn(list, x, z, [[0.13, 0.265], [0.29, 0.265], [0.35, 0.15]], "#686a5e");
    roundColumn(list, x, z, [[0.34, 0.098], [3.91, 0.066]], "#666b63");
    solidShell(list, [facadeRing(x, z, 0.54, 0.54, 3.77, 0.11), facadeRing(x, z, 0.61, 0.61, 3.88, 0.105),
      facadeRing(x, z, 0.61, 0.61, 4.87, 0.105), facadeRing(x, z, 0.50, 0.50, 5, 0.115)], "#303639");
    const state = world.signal(axis);
    for (const [index, color, active] of [
      [0, "#76ef96", state === "green"], [1, "#ffd66b", state === "yellow"], [2, "#ff6353", state === "red"],
    ]) {
      const elevation = 4.02 + index * 0.36;
      const lens = active ? color : "#435049";
      for (const side of [-1, 1]) {
        const across = angles => angles.map(angle => [x + Math.cos(angle) * 0.12, elevation + Math.sin(angle) * 0.12, z + side * 0.312]);
        const along = angles => angles.map(angle => [x + side * 0.312, elevation + Math.sin(angle) * 0.12, z - Math.cos(angle) * 0.12]);
        const angles = side > 0 ? LENS_ANGLES : REVERSED_LENS_ANGLES;
        face(list, across(angles), lens);
        face(list, along(angles), lens);
      }
    }
  }
}

const circleAngles = segments => Array.from({ length: segments }, (_, index) => index * Math.PI * 2 / segments);
const LENS_ANGLES = circleAngles(10);
const REVERSED_LENS_ANGLES = LENS_ANGLES.slice().reverse();
const CANOPY_ANGLES = circleAngles(12).reverse();
const TRUNK_ANGLES = circleAngles(6).reverse();
const LOW_TYRE_ANGLES = circleAngles(8);
const VEHICLE_MODELS = new Map();

// Each contour follows the same rounded plan-view outline. Lower the ends of the highest
// body rings to form the hood and deck without changing the established length and width.
function vehicleContour(width, rear, front, y, radius, detail, frontSlope = 0, rearSlope = 0) {
  const half = width / 2;
  const mid = (rear + front) / 2;
  const roundedX = Math.min(radius, half * 0.5);
  const roundedZ = Math.min(radius * 1.35, (front - rear) * 0.28);
  const corners = [[half - roundedX, front - roundedZ], [half - roundedX, rear + roundedZ],
    [-half + roundedX, rear + roundedZ], [-half + roundedX, front - roundedZ]];
  return corners.flatMap(([x, z], index) => (detail ? [0, 0.5, 1] : [0, 1]).map(fraction => {
    const angle = (1 - index - fraction) * Math.PI / 2;
    const offset = z + Math.sin(angle) * roundedZ;
    const slope = offset >= mid ? frontSlope : rearSlope;
    const height = y - slope * ((offset - mid) / (front - mid)) ** 2;
    return [x + Math.cos(angle) * roundedX, height, offset];
  }));
}

function vehicleWheel(mesh, centerX, axle, detail) {
  const outward = Math.sign(centerX);
  const angles = detail ? LENS_ANGLES : LOW_TYRE_ANGLES;
  const tire = (width, scale) => angles.map(angle => [
    centerX + width * outward, 0.326 + 0.282 * scale * Math.cos(angle), axle + 0.332 * scale * Math.sin(angle),
  ]);
  const inner = tire(-0.105, 0.92);
  const border = tire(0.094, 1);
  const edge = tire(0.122, 0.87);
  const direction = points => outward > 0 ? points : points.reverse();
  for (let index = 0; index < angles.length; index++) {
    const next = (index + 1) % angles.length;
    face(mesh, direction([inner[index], inner[next], border[next], border[index]]),
      Math.cos(angles[index]) > 0 ? "#333a3c" : "#1d2426");
    if (detail) face(mesh, direction([border[index], border[next], edge[next], edge[index]]), "#242a2b");
  }
  face(mesh, direction((detail ? edge : border).slice()), "#272d2f");
  face(mesh, direction(tire(0.126, 0.49)), detail ? "#9a9fa0" : "#666e6e");
  if (detail) face(mesh, direction(tire(0.13, 0.20)), "#515a60");
}

function vehicleModel(color, player, detail) {
  const key = [color, player, detail].join("/");
  if (VEHICLE_MODELS.has(key)) return VEHICLE_MODELS.get(key);
  const mesh = [];
  const ring = (width, rear, front, y, radius, frontSlope, rearSlope) => (
    vehicleContour(width, rear, front, y, radius, detail, frontSlope, rearSlope)
  );
  face(mesh, ring(2.12, -2.3, 2.18, 0.045, 0.28), player ? "#d89252" : "#2d3335", true);
  solidShell(mesh, [
    ring(1.66, -2.00, 2.03, 0.169, 0.20),
    ring(1.90, -2.15, 2.15, 0.43, 0.27),
    ring(1.89, -2.128, 2.135, 0.649, 0.30, 0.061, 0.024),
    ring(1.62, -1.99, 1.99, 0.795, 0.31, 0.151, 0.072),
  ], color);
  const glassTop = ring(1.30, -0.86, 0.62, 1.405, 0.255, 0.035, 0.02);
  solidShell(mesh, [
    ring(1.65, -1.36, 1.24, 0.768, 0.31, 0.018, 0.016),
    ring(1.48, -1.14, 0.89, 1.168, 0.28, 0.026, 0.023),
    glassTop,
  ], "#364b53");
  solidShell(mesh, [
    glassTop.map(([x, y, z]) => [x, y - 0.008, z]),
    ring(1.24, -0.82, 0.54, 1.46, 0.23, 0.025, 0.017),
    ring(1.07, -0.723, 0.458, 1.47, 0.20),
  ], color);

  for (const side of [-1, 1]) {
    for (const axle of [-1.32, 1.32]) vehicleWheel(mesh, side * 0.86, axle, detail);
    for (const [end, tint] of [[-1, "#ef6457"], [1, "#fff1c5"]]) {
      const lens = [[0.38, 0.535, 2.146], [0.78, 0.595, 2.048], [0.75, 0.662, 2.013], [0.39, 0.619, 2.136]]
        .map(([x, y, z]) => [x * side, y, z * end]);
      face(mesh, lens, tint, true);
    }
    if (detail) {
      // Slim glazing pillars and door handles stay flush with the curved sides.
      face(mesh, [[side * 0.824, 0.783, -0.194], [side * 0.827, 0.783, -0.255],
        [side * 0.691, 1.273, -0.343], [side * 0.688, 1.273, -0.283]], "#263238", true);
      face(mesh, [[side * 0.895, 0.721, 0.30], [side * 0.895, 0.721, 0.453],
        [side * 0.895, 0.75, 0.453], [side * 0.895, 0.75, 0.30]], "#a2a7a7", true);
      const mirror = (x, z, width, depth, y, radius) =>
        curvedFacadeRing(side * x, z, width, depth, y, radius);
      solidShell(mesh, [mirror(0.865, 0.949, 0.103, 0.086, 0.838, 0.027),
        mirror(0.917, 0.935, 0.115, 0.079, 0.877, 0.031)], "#333c3d");
      const lower = mirror(0.947, 0.932, 0.149, 0.138, 0.855, 0.044);
      face(mesh, lower.slice().reverse(), shade(color, 0.85));
      solidShell(mesh, [lower, mirror(0.95, 0.929, 0.216, 0.177, 0.9, 0.058),
        mirror(0.945, 0.942, 0.182, 0.134, 0.949, 0.049)], color);
    }
  }
  if (detail) face(mesh, [[-0.33, 0.457, 2.151], [0.33, 0.457, 2.151],
    [0.266, 0.521, 2.15], [-0.266, 0.521, 2.15]], "#26343a", true);
  VEHICLE_MODELS.set(key, mesh);
  return mesh;
}

function vehicle(list, car, player, detail) {
  const side = Math.cos(car.angle);
  const forward = Math.sin(car.angle);
  for (const shape of vehicleModel(car.color, player, detail)) {
    const points = shape.points.map(([x, y, z]) => [car.x + x * side + z * forward, y, car.z - x * forward + z * side]);
    const normal = shape.normal && [
      shape.normal[0] * side + shape.normal[2] * forward,
      shape.normal[1],
      -shape.normal[0] * forward + shape.normal[2] * side,
    ];
    list.push({ points, normal, color: shape.color });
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
    world.cars.forEach(car => vehicle(actors, car, false, perspective &&
      (car.x - camera[0]) ** 2 + (car.z - camera[2]) ** 2 < 25 ** 2));
    if (player) vehicle(actors, player, true, Boolean(perspective));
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
