import { GLASS } from "./template-builder.js";

const PAINT = ["#ffffff", 1];
const WINDOW = [GLASS, 0];
const SIDE_WINDOW = ["#32434d", 0];
const WINDOW_FRAME = ["#1e272c", 0];
const DOOR_SEAM = "#809195";

const mix = (a, b, t) => a.map((value, i) => value + (b[i] - value) * t);

export function addCarGlazing(builder, rings) {
  // Give each original perimeter edge its own material spans. Shared positions
  // and loft normals carry across the glass, seals and pillars.
  const bottom = rings[0];
  const flat = [];
  for (let edge = 0; edge < bottom.length; edge++) {
    const point = bottom[edge], next = bottom[(edge + 1) % bottom.length];
    if (Math.abs(point[1] - next[1]) < 1e-8) {
      const center = next[0] > point[0] ? 0.55 : 0.45;
      flat.push({ edge, spans: [[0, SIDE_WINDOW], [center - 0.045, WINDOW_FRAME], [center + 0.045, SIDE_WINDOW]] });
    } else if (Math.abs(point[0] - next[0]) < 1e-8) {
      flat.push({ edge, spans: [[0, WINDOW]] });
    }
  }
  const perimeter = [];
  for (let i = 0; i < flat.length; i++) {
    const { edge, spans } = flat[i];
    const next = flat[(i + 1) % flat.length];
    perimeter.push(...spans.map(([start, material]) => [edge, start, material]));
    const count = (next.edge + bottom.length - edge) % bottom.length - 1;
    const corner = [[0, spans.at(-1)[1]], [0.27, WINDOW_FRAME], [0.34, PAINT],
      [0.66, WINDOW_FRAME], [0.73, next.spans[0][1]]];
    for (let j = 0; j < count; j++) {
      const index = (edge + j + 1) % bottom.length;
      const start = j / count, end = (j + 1) / count;
      perimeter.push([index, 0, corner.findLast(([t]) => t <= start)[1]]);
      for (const [t, material] of corner) {
        if (t > start && t < end) perimeter.push([index, (t - start) * count, material]);
      }
    }
  }
  const sections = rings.map(ring => perimeter.map(([i, t]) => mix(ring[i], ring[(i + 1) % ring.length], t)));
  sections.splice(1, 0, sections[0].map((point, i) => mix(point, sections[1][i], 0.055)));
  const rim = sections.length - 1;
  sections.splice(rim, 0, sections[rim].map((point, i) => mix(sections[rim - 1][i], point, 0.80)));
  builder.face(bottom.slice().reverse(), ...PAINT);
  builder.face(rings.at(-1), ...PAINT);
  builder.loft(sections, ...PAINT, { capBottom: false, capTop: false,
    sideMaterial: (row, edge) => row === 0 ? WINDOW_FRAME : row === rim ? PAINT : perimeter[edge][2] });
}

function outerSide(triangles, x, z) {
  let width = 0;
  // Intersect the existing skin from the side using the same triangles as the mesh.
  for (const [a, b, c] of triangles) {
    const bx = b[0] - a[0], bz = b[2] - a[2], cx = c[0] - a[0], cz = c[2] - a[2];
    const area = bx * cz - bz * cx, px = x - a[0], pz = z - a[2];
    if (Math.abs(area) < 1e-10) continue;
    const u = (px * cz - pz * cx) / area, v = (bx * pz - bz * px) / area;
    if (u >= 0 && v >= 0 && u + v <= 1) {
      width = Math.max(width, a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1]));
    }
  }
  return width;
}

export function addCarDoors(builder, shell, cabin) {
  const sides = [];
  for (let row = 1; row < shell.length; row++) {
    const lower = shell[row - 1], upper = shell[row];
    for (let edge = 0; edge < lower.length; edge++) {
      const next = (edge + 1) % lower.length;
      sides.push([lower[edge], lower[next], upper[next]], [lower[edge], upper[next], upper[edge]]);
    }
  }
  const min = Math.min(...cabin.map(point => point[0])), max = Math.max(...cabin.map(point => point[0]));
  const center = min + 0.55 * (max - min);
  const top = cabin[0][2] - 0.038;
  const sill = 0.226;
  const rear = min + 0.035, front = max - 0.016;
  const outer = [[rear, top], [rear + 0.008, top - 0.075], [rear + 0.053, sill + 0.025], [rear + 0.072, sill],
    [front - 0.025, sill], [front - 0.007, sill + 0.025], [front, top - 0.075], [front - 0.007, top]];
  const middle = [[center, top], [center - 0.006, top - 0.10], [center + 0.005, sill]];
  const sample = (x, z) => [x, outerSide(sides, x, z) + 0.0028, z];
  for (const side of [-1, 1]) {
    const project = (x, z) => {
      const point = sample(x, z);
      point[1] *= side;
      return point;
    };
    for (const line of [outer, middle]) {
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1], b = line[i], dx = b[0] - a[0], dz = b[1] - a[1];
        const steps = Math.ceil(Math.hypot(dx, dz) / 0.035);
        const scale = 0.0016 / Math.hypot(dx, dz), sx = -dz * scale, sz = dx * scale;
        const cross = t => {
          const [x, z] = mix(a, b, t);
          return [project(x + sx, z + sz), project(x - sx, z - sz)];
        };
        let first = cross(0);
        for (let j = 1; j <= steps; j++) {
          const next = cross(j / steps);
          const ribbon = [first[0], first[1], next[1], next[0]];
          builder.face(side > 0 ? ribbon.reverse() : ribbon, DOOR_SEAM, 1);
          first = next;
        }
      }
    }
    for (const x of [rear + 0.047, center + 0.041]) {
      const [px, y, z] = project(x, top - 0.037);
      builder.ellipsoid([px, y, z], [0.019, 0.008, 0.012], "#66757a", 1, { sections: 8, rings: 4 });
      builder.ellipsoid([px + 0.002, y + side * 0.004, z + 0.003], [0.017, 0.007, 0.005], "#ffffff", 1,
        { sections: 8, rings: 4 });
    }
  }
}
