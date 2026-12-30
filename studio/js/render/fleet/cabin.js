// Window bands are open behind the glass so that hiding the windscreen for the driver's camera
// really opens a sight line. All cabin fittings and seating points are design assumptions in metres.
import { sides } from "./geometry.js";

const lerp = (a, b, t) => a + (b - a) * t;
const mix = (a, b, t) => a.map((v, i) => lerp(v, b[i], t));

// Pillars meet the rounded corners of the roof and waist. Each middle post is [base x, top x, width].
// 'blind' closes the rear part of a van or a cab with a solid back.
export function windows(b, bottom, top, posts, { blind = false, rearGlass = true, trim = "black", frontEntry = false } = {}) {
  const [lo, rear, front, half, r] = bottom, [hi, back, brow, shoulder, q] = top;
  const n = b.near ? 5 : b.far ? 1 : 2;
  b.waist = bottom;
  for (const s of sides) {
    const side = (x, z) => [x, s * lerp(half, shoulder, (z - lo) / (hi - lo)), z];
    // On a bus the last post belongs to the forward passenger door. The driver's
    // window extends to the A-pillar so the driver can see the whole mirror.
    const uprights = frontEntry && s > 0 ? posts.slice(0, -1) : posts;
    const boundaries = [[rear + r, back + q, 0], ...uprights, [front - r, brow - q, 0]];
    for (let i = 1; i < boundaries.length; i++) {
      const [a, c, w] = boundaries[i - 1], [d, f, h] = boundaries[i];
      const emit = (p, material) => b.face(s > 0 ? p.reverse() : p, material);
      const blank = blind && i === 1;
      emit([side(a + w / 2, lo), side(d - h / 2, lo), side(f - h / 2, hi), side(c + w / 2, hi)], blank ? "paint" : "glass");
      if (h) emit([side(d - h / 2, lo), side(d + h / 2, lo), side(f + h / 2, hi), side(f - h / 2, hi)], blind && i === 1 ? "paint" : trim);
      if (!b.far && !blank) {
        b.rod(side(a, lo), side(d, lo), 0.014, trim);
        b.rod(side(c, hi), side(f, hi), 0.012, trim);
      }
    }
    for (const dir of sides) {
      const corner = ([z, x0, x1, y, radius], i) => {
        const angle = i * Math.PI / (2 * n);
        return [(dir > 0 ? x1 : x0) + dir * radius * (Math.sin(angle) - 1), s * (y + radius * (Math.cos(angle) - 1)), z];
      };
      for (let i = 0; i < n; i++) {
        const p = [corner(bottom, i), corner(bottom, i + 1), corner(top, i + 1), corner(top, i)];
        b.face(s * dir > 0 ? p.reverse() : p, "paint");
      }
      if (!b.far && (dir > 0 || rearGlass)) for (const i of [0, n]) b.rod(corner(bottom, i), corner(top, i), 0.019, trim);
    }
  }
  for (const dir of sides) {
    const end = ([z, x0, x1, w, radius], s) => [dir > 0 ? x1 : x0, s * (w - radius), z];
    const a = end(bottom, -1), c = end(bottom, 1), d = end(top, 1), e = end(top, -1);
    const opaque = dir < 0 && !rearGlass;
    b.face(dir > 0 ? [a, c, d, e] : [c, a, e, d], opaque ? "paint" : "glass");
    if (!opaque && !b.far) {
      b.rod(a, c, 0.029, "black");
      b.rod(d, e, 0.022, "black");
      if (dir > 0 && b.near) {
        for (const s of [0.07, 0.5]) {
          const pivot = mix(a, c, s + 0.33), low = mix(mix(a, c, s), mix(e, d, s), 0.079);
          const high = mix(mix(a, c, s + 0.37), mix(e, d, s + 0.37), 0.105);
          for (const p of [pivot, low, high]) p[0] += 0.018;
          b.rod(pivot, mix(low, high, 0.5), 0.012, "black");
          b.rod(low, high, 0.009, "black");
        }
      }
    }
  }
}

// The mirror glass and live instrument display are placed by cockpit-gl.js from these same coordinates.
export function fittings(b, spec, wells) {
  if (b.far) return;
  const { door: [x, y, z, w, h], cluster: [cx, cy, cz, cw, ch] } = spec.cockpit;
  const half = spec.size_m[1] / 2;
  for (const s of sides) {
    const long = h > 0.3;
    b.block([x + 0.042, s * y, z], [0.078, w + 0.032, h + 0.032], "black", 0, 0.035);
    b.block([x + 0.077, s * y, z], [0.062, w, h * 0.90], long ? "trim" : "paint", 0, 0.028);
    for (const offset of long ? [-h / 2, h / 2] : [-h * 0.4]) {
      const base = [x - 0.025, s * (half - 0.129), z + offset - (spec.hail ? 0.246 : long ? 0 : 0.065)];
      b.rod(base, [x + 0.045, s * y, z + offset], long ? 0.023 : 0.028, "black");
    }
  }
  if (!b.near) return;
  const [ex, ey, ez] = spec.eye;
  const cab = h > 0.3, radius = cab ? 0.222 : 0.183, lean = cab ? 0.83 : 0.43;
  const wx = cx - (cab ? 0.26 : 0.21), wz = cz - (cab ? 0.174 : 0.207);
  const rim = t => [wx + radius * Math.sin(t) * Math.sin(lean), cy + radius * Math.cos(t), wz + radius * Math.sin(t) * Math.cos(lean)];
  const level = spec.sill, reach = spec.screen - cx;
  // Recess the cabin below the belt instead of painting across the driver's lap.
  const back = spec.cabRear ?? -spec.size_m[0] / 2;
  const depth = spec.screen - back - 0.12;
  b.interior(wells, () => {
    b.block([spec.screen - depth / 2, 0, level - 0.375], [depth, 2 * half - 0.178, 0.031], "dash");
    for (const s of sides) {
      if (spec.frontEntry && s < 0) continue;
      const inner = s * (half - 0.097);
      b.block([spec.screen - depth / 2 - 0.034, inner, level - 0.194], [depth - 0.105, 0.063, 0.392], "trim", 0, 0.024);
      b.block([ex + 0.211, inner - s * 0.048, level - 0.128], [0.451, 0.131, 0.076], "dash", 0, 0.033);
      b.block([ex + 0.32, inner - s * 0.075, level - 0.066], [0.12, 0.037, 0.024], "alloy");
    }
  });
  // Cowl, instrument binnacle, console, air vents and wheel.
  // The cowl keeps the rounded corners of the waist, 14 mm inside it, and stays under the base of the screen.
  const [, , nose, flank, corner] = b.waist, inset = 0.014;
  const cowl = [cx - 0.0915, nose - inset, Math.min(half - 0.102, flank - inset), corner - inset];
  b.shell([[level - 0.25, ...cowl], [level - 0.012, ...cowl], [level + 0.01, cowl[0] + 0.012, cowl[1] - 0.016, cowl[2] - 0.012, cowl[3]]], "dash");
  const hoodEnd = Math.min(cx + 0.1925, nose - inset), hood = hoodEnd - cx - 0.0115;
  b.block([hoodEnd - hood / 2, cy, (cz + level) / 2], [hood, cw + 0.079, cz - level + 0.021], "dash", 0, 0.034);
  b.block([cx + 0.066, cy, cz], [0.124, cw + 0.057, ch + 0.04], "black", 0, 0.028);
  b.block([cx + 0.065, cy, cz + ch / 2 + 0.027], [0.206, cw + 0.075, 0.026], "trim", 0, 0.025);
  b.block([cx - 0.013, 0, level - 0.138], [0.081, 0.306, 0.25], "black", 0, 0.016);
  b.block([cx - 0.059, 0, level - 0.092], [0.015, 0.225, 0.119], "tint");
  for (const s of sides) {
    b.block([cx - 0.036, s * (half - 0.178), level - 0.09], [0.026, 0.12, 0.075], "black");
    for (let i = -1; i <= 1; i++) b.block([cx - 0.051, s * (half - 0.178), level - 0.09 + i * 0.019], [0.009, 0.114, 0.006], "steel");
    b.rod([cx - 0.048, s * 0.084, level - 0.2], [cx - 0.069, s * 0.084, level - 0.2], 0.021, "alloy", 0, 12);
  }
  const hub = [wx, cy, wz];
  b.rod([cx, cy, wz - 0.12], hub, 0.046, "black");
  for (let i = 0; i < 40; i++) b.rod(rim((i - 0.075) * Math.PI / 20), rim((i + 1.075) * Math.PI / 20), 0.018, "black", 0, 8);
  for (const t of [0, Math.PI, -Math.PI / 2]) b.rod(hub, rim(t), 0.022, "dash");
  b.block(hub, [0.081, 0.148, 0.105], "trim", 0, 0.038);
  // The backs and head restraints stay when ownHidden removes the driver.
  for (const s of sides) {
    if (spec.frontEntry && s < 0) continue;
    b.block([ex - 0.244, s * ey, ez - 0.34], [0.16, 0.486, 0.61], "seat", 0, 0.069);
    b.block([ex - 0.226, s * ey, ez + 0.063], [0.135, 0.272, 0.204], "seat", 0, 0.055);
  }
  b.node = 8;
  const ball = (p, r, m) => b.ellipsoid(p, r, m, 0, { sections: 12, rings: 7 });
  ball([ex - 0.061, ey, ez - 0.357], [0.137, 0.223, 0.303], "shirt");
  b.rod([ex - 0.071, ey, ez - 0.222], [ex - 0.067, ey, ez - 0.03], 0.061, "skin");
  ball([ex - 0.068, ey, ez - 0.006], [0.097, 0.083, 0.123], "skin");
  ball([ex - 0.083, ey, ez + 0.066], [0.102, 0.089, 0.069], "hair");
  ball([ex + 0.021, ey, ez - 0.018], [0.018, 0.013, 0.021], "skin");
  for (const s of sides) {
    const hand = rim(s > 0 ? 0.31 : Math.PI - 0.31), elbow = [ex + 0.108, ey + s * 0.234, ez - 0.437];
    b.rod([ex - 0.059, ey + s * 0.165, ez - 0.209], elbow, 0.058, "shirt");
    b.rod(elbow, hand, 0.039, "skin");
    ball(hand, [0.044, 0.031, 0.057], "skin");
    ball([ex + 0.021, ey + s * 0.033, ez + 0.013], [0.007, 0.012, 0.005], "hair");
  }
  b.node = 0;
}
