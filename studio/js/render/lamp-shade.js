// What buildings do to light at night. A street lamp's light stops at walls: for each lamp one row of a small texture holds,
// per direction, how far off the first wall is and how high it reaches, and the same for the first taller wall behind it; the
// shader (gl.js) compares the line from the lamp to the lit point with them. The light of shop fronts and lit signs is baked
// once into a top-down picture of the pavement, with the same walls in the way. Display only; pure except LightMaps.
import { drain } from "./deferred.js";

export const SHADE_ANGLES = 256, SHADE_ROWS = 512, LAMP_RANGE_M = 32; // range as props.js collectLamps gives it
export const SHADE_UNIT = 9, GLOW_UNIT = 10; // texture units: 1 shadow, 2-7 surfaces and walls, 8 noise
const SKIN_M = 0.35;      // a lit point this near behind a wall line is the wall itself
export const WALL_OUT_M = 0.5;
const RAISED_M = 2.5;     // a part starting higher than this lets light pass under it
// Shop fronts and sign boxes as light sources. Brightness against a street lamp's is ASSUMED, judged by eye against night
// photographs of Taipei lanes and streets.
const FRONT_STRENGTH = 0.3, SIGN_STRENGTH = 0.12, REACH_M = 7, FALL_M = 2.2;
const FRONT_LIGHT = [1, 0.9, 0.76]; // warm-white tubes, linear (assumed)
export const GLOW_SCALE = 0.6;      // the light a full byte stands for
const CELL_M = 0.5, GLOW_MAX = 2048;

const inside = (x, y, ring) => {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) within = !within;
  }
  return within;
};

// The stretches of the wall a-b that the ways through the house leave standing. A way is taken to be open to the top:
// little is lit above it anyway (approximation).
function openWall(a, b, ways) {
  if (!ways?.length) return [[a, b]];
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]), steps = Math.max(1, Math.ceil(length / 0.25));
  const at = k => [a[0] + (b[0] - a[0]) * k / steps, a[1] + (b[1] - a[1]) * k / steps];
  const open = ([x, y]) => ways.some(way => way.line.some((q, i) => {
    if (!i) return false;
    const p = way.line[i - 1], dx = q[0] - p[0], dy = q[1] - p[1];
    const s = Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - p[0] - dx * s, y - p[1] - dy * s) <= way.half;
  }));
  const out = [];
  let from = null;
  for (let k = 0; k < steps; k++) {
    const shut = !open(at(k + 0.5));
    if (shut && from === null) from = k;
    if (from !== null && (!shut || k === steps - 1)) { out.push([at(from), at(shut ? k + 1 : k)]); from = null; }
  }
  return out;
}

// Walls that stand on the ground, by 32 m cells. -> near(x, y): [{ ax, ay, bx, by, top, building }]
export function wallIndex(buildings, groundZ = 0) {
  const cells = new Map(), size = 32;
  for (const building of buildings) {
    if ((building.min_height ?? 0) > RAISED_M) continue;
    const ring = building.footprint, top = groundZ + (building.height > 0 ? building.height : building.levels ? building.levels * 3.1 + 1 : 8); // as scenery.js
    const pieces = [];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) pieces.push(...openWall(ring[j], ring[i], building.openings));
    for (const [[ax, ay], [bx, by]] of pieces) {
      const edge = { ax, ay, bx, by, top, building };
      for (let x = Math.floor(Math.min(ax, bx) / size); x <= Math.floor(Math.max(ax, bx) / size); x++)
        for (let y = Math.floor(Math.min(ay, by) / size); y <= Math.floor(Math.max(ay, by) / size); y++) {
          const key = `${x},${y}`;
          if (cells.has(key)) cells.get(key).push(edge); else cells.set(key, [edge]);
        }
    }
  }
  return (x, y, reach) => {
    const found = new Set();
    for (let i = Math.floor((x - reach) / size); i <= Math.floor((x + reach) / size); i++)
      for (let j = Math.floor((y - reach) / size); j <= Math.floor((y + reach) / size); j++)
        for (const edge of cells.get(`${i},${j}`) ?? []) found.add(edge);
    return [...found];
  };
}

// Where the ray (x, y) + t (dx, dy) meets the edge, or Infinity.
function hit(x, y, dx, dy, { ax, ay, bx, by }) {
  const ux = bx - ax, uy = by - ay, k = dx * uy - dy * ux;
  if (Math.abs(k) < 1e-9) return Infinity;
  const t = ((ax - x) * uy - (ay - y) * ux) / k, s = ((ax - x) * dy - (ay - y) * dx) / k;
  return t > 0 && s >= 0 && s <= 1 ? t : Infinity;
}

// One texture row for the lamp at [x, y, z]: per direction [distance, top] of the nearest wall and of the nearest taller one.
export function shadeRow([x, y], buildings, groundZ = 0, near = wallIndex(buildings, groundZ)) {
  const row = new Float32Array(SHADE_ANGLES * 4);
  // The building a lamp hangs on, or stands inside of, does not shut it in.
  const edges = near(x, y, LAMP_RANGE_M).filter(edge => !inside(x, y, edge.building.footprint));
  const span = edges.map(edge => {
    const a = Math.atan2(edge.ay - y, edge.ax - x), b = Math.atan2(edge.by - y, edge.bx - x);
    let width = Math.atan2(Math.sin(b - a), Math.cos(b - a));
    return { edge, from: width < 0 ? a + width : a, width: Math.abs(width) };
  });
  for (let i = 0; i < SHADE_ANGLES; i++) {
    const angle = (i + 0.5) / SHADE_ANGLES * 2 * Math.PI, dx = Math.cos(angle), dy = Math.sin(angle);
    const found = [];
    for (const { edge, from, width } of span) {
      let turn = (angle - from) % (2 * Math.PI);
      if (turn < 0) turn += 2 * Math.PI;
      if (turn > width + 1e-6) continue;
      const t = hit(x, y, dx, dy, edge);
      if (t < LAMP_RANGE_M) found.push([t, edge.top]);
    }
    found.sort((a, b) => a[0] - b[0]);
    const first = found[0] ?? [1e4, 0], second = found.find(wall => wall[1] > first[1] + 0.5) ?? [1e4, 0];
    row.set([first[0], first[1], second[0], second[1]], i * 4);
  }
  return row;
}

// The shader's test (gl.js unshaded()): is the point [x, y, z] seen from the lamp? Between two directions that meet walls of
// one height, 1 / distance is all but linear in angle for a straight wall, so the distance is taken from that; where the
// heights differ (a silhouette) each direction answers for itself and the two are blended.
// A wall (normal mostly level) is looked up WALL_OUT_M in front of itself: grazed, the two directions meet it metres apart,
// and where a taller house begins one of them alone would call the wall behind the other.
export function lit(row, lamp, [x, y, z], [nx, ny] = [0, 0]) {
  const dx = x + nx * WALL_OUT_M - lamp[0], dy = y + ny * WALL_OUT_M - lamp[1], away = Math.hypot(dx, dy);
  const at = (Math.atan2(dy, dx) / (2 * Math.PI) + 1) % 1 * SHADE_ANGLES - 0.5, i = Math.floor(at), mix = at - i;
  const a = (i + SHADE_ANGLES) % SHADE_ANGLES * 4, b = (i + 1) % SHADE_ANGLES * 4;
  const clears = (far, top) => away <= far + SKIN_M || lamp[2] + (z - lamp[2]) * far / away >= top ? 1 : 0;
  let seen = 1;
  for (const k of [0, 2]) {
    const [near, top, far, next] = [row[a + k], row[a + k + 1], row[b + k], row[b + k + 1]];
    seen *= top === next ? clears(1 / ((1 - mix) / near + mix / far), top) : (1 - mix) * clears(near, top) + mix * clears(far, next);
  }
  return seen >= 0.5;
}

// Light sources of the shops (scenery/shop-signs.js): a shop is where its flat sign is. Each lit one gives the light of its
// front and, more weakly, of its sign box, spread over the frontage's width.
// fronts: the lit shop fronts as drawn (building-grounds.js), which then light from where they stand, under an arcade too,
// and the signs only as their boxes; null where no ground floors are inferred: a shop is then where its flat sign is.
export function shopSources(signs, fronts = null) {
  const boxes = signs.filter(sign => sign.kind === "fascia" && sign.lit).map(sign => {
    const bg = [1, 3, 5].map(i => (parseInt(sign.bg.slice(i, i + 2), 16) / 255) ** 2.2);
    return { x: sign.center[0] + sign.out[0] * 0.1, y: sign.center[1] + sign.out[1] * 0.1, out: sign.out, width: sign.w,
      // Half the box's own colour, half white (its lettering and rim): a red box tints the pavement, it does not paint it.
      colour: FRONT_LIGHT.map((v, k) => (fronts ? 0 : v * FRONT_STRENGTH) + (bg[k] + (bg[0] + bg[1] + bg[2]) / 3) / 2 * SIGN_STRENGTH) };
  });
  return [...(fronts ?? []).map(front => ({ ...front, colour: FRONT_LIGHT.map(v => v * FRONT_STRENGTH) })), ...boxes];
}

// The light the sources throw on the ground, on a grid: null without sources. -> { data (RGBA8), width, height, x0, y0, cell }
export const glowGrid = (sources, buildings) => drain(glowSteps(sources, buildings));

// The same a piece at a time (deferred.js): yields after each source.
export function* glowSteps(sources, buildings) {
  if (!sources.length) return null;
  const xs = sources.map(s => s.x), ys = sources.map(s => s.y), pad = REACH_M + 8;
  const x0 = Math.min(...xs) - pad, y0 = Math.min(...ys) - pad, spanX = Math.max(...xs) + pad - x0, spanY = Math.max(...ys) + pad - y0;
  const cell = Math.max(CELL_M, spanX / GLOW_MAX, spanY / GLOW_MAX);
  const width = Math.ceil(spanX / cell), height = Math.ceil(spanY / cell), sum = new Float32Array(width * height * 3);
  const near = wallIndex(buildings);
  for (const source of sources) {
    yield;
    const along = [-source.out[1], source.out[0]], half = source.width / 2, reach = half + REACH_M;
    // Only walls within reach and not wholly behind the front can stand between it and the ground it lights.
    const { x, y, out } = source, edges = near(x, y, reach).filter(({ ax, ay, bx, by }) =>
      Math.min(ax, bx) < x + reach && Math.max(ax, bx) > x - reach && Math.min(ay, by) < y + reach && Math.max(ay, by) > y - reach
      && Math.max((ax - x) * out[0] + (ay - y) * out[1], (bx - x) * out[0] + (by - y) * out[1]) > -0.2);
    for (let j = Math.max(0, Math.floor((source.y - reach - y0) / cell)); j < Math.min(height, (source.y + reach - y0) / cell); j++) {
      for (let i = Math.max(0, Math.floor((source.x - reach - x0) / cell)); i < Math.min(width, (source.x + reach - x0) / cell); i++) {
        const dx = x0 + (i + 0.5) * cell - source.x, dy = y0 + (j + 0.5) * cell - source.y;
        const front = dx * source.out[0] + dy * source.out[1], side = dx * along[0] + dy * along[1];
        if (front < 0 || front > REACH_M) continue;
        const nearest = Math.max(-half, Math.min(half, side)), away = Math.hypot(front, side - nearest);
        if (away > REACH_M) continue;
        // From the nearest point of the frontage to the cell: any wall between stops it.
        const sx = source.x + along[0] * nearest, sy = source.y + along[1] * nearest, tx = dx + source.x - sx, ty = dy + source.y - sy;
        if (edges.some(edge => hit(sx, sy, tx, ty, edge) < 1)) continue;
        const fall = Math.exp(-away / FALL_M) * (1 - away / REACH_M), o = (j * width + i) * 3;
        for (let k = 0; k < 3; k++) sum[o + k] += source.colour[k] * fall;
      }
    }
  }
  yield;
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    if (i % 100000 === 0) yield;
    for (let k = 0; k < 3; k++) data[i * 4 + k] = Math.min(255, Math.round(sum[i * 3 + k] / GLOW_SCALE * 255));
  }
  return { data, width, height, x0, y0, cell };
}

// The two textures: lamp rows filled as lamps are first drawn, and the shop glow rebuilt with the signs.
export class LightMaps {
  constructor(gl) {
    this.gl = gl;
    this.shade = this.texture(SHADE_UNIT, gl.NEAREST);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, SHADE_ANGLES, SHADE_ROWS);
    this.glow = this.texture(GLOW_UNIT, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.activeTexture(gl.TEXTURE0);
    this.rect = [0, 0, 0, 0];
    this.ground = 0;
    this.setBuildings(null, 0);
  }

  texture(unit, filter) {
    const { gl } = this, texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const [name, value] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, name, value);
    return texture;
  }

  setBuildings(buildings, groundZ) {
    this.buildings = buildings?.length ? buildings : null;
    this.near = this.buildings && wallIndex(buildings, groundZ);
    this.ground = groundZ;
    this.rows = new Map();
  }

  // Writes each lamp's row number into the w of its vec4 (-1: nothing in the way), baking the rows seen for the first time.
  assign(lamps, count, walls = true) {
    const { gl } = this;
    if (this.rows.size + count > SHADE_ROWS) this.rows.clear(); // never inside the loop: this frame's rows are in use
    for (let i = 0; i < count; i++) {
      let row = -1;
      if (walls && this.buildings) {
        const key = `${lamps[i * 4].toFixed(1)},${lamps[i * 4 + 1].toFixed(1)}`;
        row = this.rows.get(key);
        if (row === undefined) {
          row = this.rows.size;
          this.rows.set(key, row);
          gl.activeTexture(gl.TEXTURE0 + SHADE_UNIT);
          gl.bindTexture(gl.TEXTURE_2D, this.shade);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row, SHADE_ANGLES, 1, gl.RGBA, gl.FLOAT,
            shadeRow([lamps[i * 4], lamps[i * 4 + 1]], this.buildings, this.ground, this.near));
          gl.activeTexture(gl.TEXTURE0);
        }
      }
      lamps[i * 4 + 3] = row;
    }
  }

  setGlow(grid) {
    const { gl } = this;
    this.rect = grid ? [grid.x0, grid.y0, 1 / (grid.width * grid.cell), 1 / (grid.height * grid.cell)] : [0, 0, 0, 0];
    gl.activeTexture(gl.TEXTURE0 + GLOW_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.glow);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, grid?.width ?? 1, grid?.height ?? 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, grid?.data ?? new Uint8Array(4));
    gl.activeTexture(gl.TEXTURE0);
  }

  apply(uniforms, groundZ) {
    const { gl } = this;
    if (uniforms.uShade) gl.uniform1i(uniforms.uShade, SHADE_UNIT);
    if (uniforms.uGlow) gl.uniform1i(uniforms.uGlow, GLOW_UNIT);
    if (uniforms.uGlowRect) gl.uniform4f(uniforms.uGlowRect, ...this.rect);
    if (uniforms.uGlowZ) gl.uniform1f(uniforms.uGlowZ, groundZ);
    for (const [unit, texture] of [[SHADE_UNIT, this.shade], [GLOW_UNIT, this.glow]]) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    }
    gl.activeTexture(gl.TEXTURE0);
  }
}
