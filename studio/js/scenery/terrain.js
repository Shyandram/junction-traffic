// The lie of the land round a real place, for the places whose fixture has a cut of an elevation model (elevation.json; the record
// beside it names the source). Drawing only: no importer or core reads it. The roads keep the heights the simulation gives them,
// so the land is drawn to meet the road: cut away above it, filled up under it, dug out for the river, and led over the tunnel.
import { densify, nearestStation, polylineLength } from "../render/geometry.js";

// All assumed: how steep the land is cut above a road and filled below it (rise over run), the verge kept level beside it, the walls and
// how a river's bank and the land beside a deck go.
const CUT = 1.7, FILL = 1, VERGE_M = 1, BANK = 1.6, WALL = 6, FACE = 8, CLEAR_M = 1, WALL_OUT_M = 2, UNDER_DECK_M = 1.6;
const WAY_VERGE_M = 2.5;    // a mapped road or track no lane runs on: wider than the land's triangles there
const RIVER_M = 6;          // from this width on, a mapped water line is a river with a bed of its own; narrower ones run over the land
const RIVER_DEEP_M = 2.4;   // assumed: from the water down to the bed
const LEVEL_M = 0.45;       // a road higher than this over the street is raised (scene-builder.js)
const NEAR_M = 700;         // roads and rivers farther off lie on the land as it is
const SMOOTH_M = 24;        // the heights along a mapped road are the land's, averaged this far each way: the model is 20 m apart
const EASE_M = 45;          // a mapped road's heights go over into those of a simulated road it meets within this distance
const COVER_M = 0.9;        // the least land over the arch of a tunnel
const ROCK_UP = 0.58, WOODED_UP = 0.25; // what is steeper than about 55 degrees is drawn as rock, where the canopy map shows a wood than about 70
export const MOUTH_M = 3.6; // how deep the head wall's block is, over which the land behind it climbs above the arch
const ROUGH = 0.004, STEP_M = 5, BETWEEN_M = 12;
const FINEST_M = 16000 / 2 ** 13;

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const ease = t => { const k = clamp(t, 0, 1); return k * k * (3 - 2 * k); };

// Heights in metres over the model's datum at (x, y) east and north of the origin: a smooth surface through the 20 m points,
// going over to the coarse grid at its edge; level beyond the last one.
export function readElevation({ grids, sea_floor_m: floor }) {
  const layers = grids.map(grid => {
    return { ...grid, heights: new Int16Array(bytesOf(grid.heights_int16_base64).buffer), half: -grid.x0_m };
  });
  const cubic = (a, b, c, d, t) => b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  const read = ({ heights, columns, rows, step_m, x0_m, y0_m, unit_m }, x, y) => {
    const u = clamp((x - x0_m) / step_m, 0, columns - 1), v = clamp((y - y0_m) / step_m, 0, rows - 1);
    const i = Math.min(columns - 2, Math.floor(u)), j = Math.min(rows - 2, Math.floor(v));
    const at = (a, b) => heights[clamp(j + b, 0, rows - 1) * columns + clamp(i + a, 0, columns - 1)];
    const row = b => cubic(at(-1, b), at(0, b), at(1, b), at(2, b), u - i);
    return cubic(row(-1), row(0), row(1), row(2), v - j) * unit_m;
  };
  const [near, far] = layers;
  const height = (x, y) => {
    const out = Math.max(Math.abs(x), Math.abs(y));
    const k = ease((out - near.half * 0.8) / (near.half * 0.17));
    return k <= 0 ? read(near, x, y) : k >= 1 ? read(far, x, y) : read(near, x, y) * (1 - k) + read(far, x, y) * k;
  };
  return { height, floor, half: far.half };
}

const boxOf = (points, pad) => {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); }
  return [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad];
};
function offBox(box, x, y) {
  const dx = x < box[0] ? box[0] - x : x > box[2] ? x - box[2] : 0, dy = y < box[1] ? box[1] - y : y > box[3] ? y - box[3] : 0;
  return dx && dy ? Math.hypot(dx, dy) : dx + dy;
}
// Where a simulated road runs so close beside a lower one that the fill under it would lie on the lower one, a retaining wall
// holds it [assumed: the usual thing there]: along the lower road's edge, `front` its foot (on the lower road's bed), and for
// each point of it `into`, the way into the fill, and `top(x, y)`, the height of the fill there.
export const WALL_FILL_M = 4.4;
const WALL_FRONT_M = 0.85, WALL_LEAST_M = 0.6;
function retainingWalls(beds) {
  const walls = [];
  for (const bed of beds) for (const side of [1, -1]) {
    let run = null;
    const line = densify(bed.points, 1);
    line.forEach((p, i) => {
      const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const into = [-(b[1] - a[1]) / long * side, (b[0] - a[0]) / long * side], x = p[0] + into[0] * (bed.half + WALL_FRONT_M), y = p[1] + into[1] * (bed.half + WALL_FRONT_M);
      const top = (u, v) => {
        let high = -Infinity, over = Infinity;
        for (const other of beds) if (other !== bed && offBox(other.box, u, v) <= 12) {
          const at = along(other.points, u, v);
          high = Math.max(high, at.z - FILL * Math.max(0, at.distance - other.half - other.verge));
          if (at.distance < other.half + 0.3) over = Math.min(over, at.z);
        }
        return Math.min(high, over);
      };
      const taken = beds.some(other => other !== bed && offBox(other.box, x, y) <= 0 && along(other.points, x, y).distance < other.half + 0.2);
      if (taken || !(top(x, y) - p[2] > WALL_LEAST_M)) { run = null; return; }
      if (!run) walls.push(run = { bed, front: [], into: [], top });
      run.front.push([x, y, p[2]]);
      run.into.push(into);
    });
  }
  const long = walls.filter(({ front }) => front.length > 2);
  for (const { front } of long) front.box = boxOf(front, 0);
  return long;
}
// How far (x, y) is behind a wall's face (in front of it: negative) and the height of its foot there; null beyond its reach or ends.
function besideWall({ front, bed }, x, y) {
  if (offBox(front.box, x, y) > WALL_FILL_M) return null;
  const { distance, z, px, py } = along(front, x, y);
  const past = ([ax, ay], [bx, by]) => px === ax && py === ay && (x - ax) * (ax - bx) + (y - ay) * (ay - by) > 1e-6;
  if (distance > WALL_FILL_M || past(front[0], front[1]) || past(front.at(-1), front.at(-2))) return null;
  return { back: along(bed.points, x, y).distance - bed.half - WALL_FRONT_M, z };
}
// Distance to a line, its height there and the point.
function along(points, x, y) {
  let best = Infinity, z = 0, px = 0, py = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    const t = l2 ? clamp(((x - a[0]) * dx + (y - a[1]) * dy) / l2, 0, 1) : 0;
    const qx = a[0] + dx * t, qy = a[1] + dy * t, d2 = (x - qx) ** 2 + (y - qy) ** 2;
    if (d2 < best) { best = d2; z = a[2] + (b[2] - a[2]) * t; px = qx; py = qy; }
  }
  return { distance: Math.sqrt(best), z, px, py };
}

// What a file of worked-out land was made from: the elevation and the roads, to the millimetre. The file is used only where this agrees.
export function landKey(elevation, made) {
  const text = JSON.stringify(made, (_, v) => typeof v === "number" ? Math.round(v * 1000) / 1000 : v) + elevation.grids.map(grid => grid.heights_int16_base64).join();
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  return [a, b].map(v => (v >>> 0).toString(16).padStart(8, "0")).join("");
}
const VERGE_UNIT_M = 0.02; // of a verge in the file, one byte: up to 5 m, from where on it makes no difference (render/hillside.js)
const bytesOf = base64 => {
  const text = atob(base64), bytes = new Uint8Array(text.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
};
// The squares and heights of land.json (research/land-cut.mjs), in the order buildTerrain asks for them.
function readLand({ splits_base64, heights_float32_base64, verges_uint8_base64 }) {
  const splits = bytesOf(splits_base64), heights = new Float32Array(bytesOf(heights_float32_base64).buffer), verges = bytesOf(verges_uint8_base64);
  let square = 0, point = 0;
  return { split: () => (splits[square >> 3] >> (square++ & 7) & 1) === 1, point: () => ({ z: heights[point], verge: verges[point++] * VERGE_UNIT_M }) };
}

// elevation: elevation.json. land: land.json, the slow part worked out ahead. roads: [{ path, half }] the simulated roads on the ground or on a bank; decks: the same for
// bridges; tunnels: [{ points, width }] as they are lined, from their mouths in; mouths: [{ at, out: unit vector, half, top }].
// ways: [{ path, half }] mapped roads no lane runs on. rivers: [{ line, width }]. rails: [{ line, bridge }].
// groundZ: the drawing's street level. All in scene metres.
export function buildTerrain(elevation, made = {}, land = null) {
  const { groundZ = 0, roads = [], decks = [], tunnels = [], mouths = [], ways = [], rivers = [], rails = [] } = made;
  const key = landKey(elevation, made), told = land?.made_from === key ? readLand(land) : null, asked = { splits: [], points: [] };
  if (land && !told) console.info("land.json was made for other roads or heights: the land is worked out here.");
  const model = readElevation(elevation);
  // The model's heights are over the sea, the map's over its own street level. The difference is the middle one of those between
  // the land and the simulated roads that lie on the ground [assumed: the map gives no height].
  const gaps = roads.flatMap(({ path }) => densify(path, 4).filter(p => (p[2] ?? 0) - groundZ < LEVEL_M).map(p => model.height(p[0], p[1]) - (p[2] ?? 0))).sort((a, b) => a - b);
  const datum = gaps.length ? gaps[gaps.length >> 1] : model.height(0, 0) - groundZ;
  const seaZ = -datum;
  const natural = (x, y) => model.height(x, y) - datum;

  const near = points => points.some(([x, y]) => Math.hypot(x, y) < NEAR_M);
  const smoothed = line => {
    const points = densify(line, 4), stations = [0];
    for (let i = 1; i < points.length; i++) stations.push(stations[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]));
    const own = points.map(([x, y]) => natural(x, y));
    return points.map(([x, y], i) => {
      let sum = 0, weight = 0;
      for (let k = i; k >= 0 && stations[i] - stations[k] <= SMOOTH_M; k--) { sum += own[k]; weight++; }
      for (let k = i + 1; k < own.length && stations[k] - stations[i] <= SMOOTH_M; k++) { sum += own[k]; weight++; }
      return [x, y, sum / weight];
    });
  };

  // What the land must keep to. A bed: the land is level with it to its verge, then no steeper than CUT up, FILL down.
  // Just under the drawn surface: the ground plane's 0.02 m on the level, more where the road is raised or on a slope, because
  // the land's own triangles do not bend where the road does.
  const beds = roads.map(({ path, half }) => {
    const points = densify(path, 2), z = points.map(p => p[2] ?? 0);
    return { half, verge: VERGE_M, simulated: true, points: points.map(([x, y], i) => {
      const level = Math.abs(z[i] - groundZ) < 0.03;
      return [x, y, level ? Math.min(groundZ, z[i] - 0.02) : z[i] - 0.02 - Math.min(0.2, 0.05 + Math.max(0, z[i] - groundZ) * 0.5)];
    }) };
  });
  const simulated = beds.slice();
  const eased = points => points.map(([x, y, z]) => {
    let best = null;
    for (const bed of simulated) { const at = along(bed.points, x, y), d = at.distance - bed.half; if (!best || d < best.d) best = { d, z: at.z }; }
    return best && best.d < EASE_M ? [x, y, best.z + (z - best.z) * ease(best.d / EASE_M)] : [x, y, z];
  });
  for (const { path, half } of ways) if (near(path)) beds.push({ half, verge: WAY_VERGE_M, points: eased(smoothed(path)) });
  // Tracks lie like the mapped roads.
  for (const { line, bridge } of rails) if (!bridge && near(line)) {
    beds.push({ half: 2.4, verge: WAY_VERGE_M, points: eased(smoothed(line)) });
  }
  // The heights of a mapped bridge at its two ends: those of what goes on from there; where that is not known, the other end's.
  const spanLevels = line => {
    const ends = [line[0], line.at(-1)].map(([x, y]) => beds.flatMap(({ points }) => [points[0], points.at(-1)]).find(p => Math.hypot(p[0] - x, p[1] - y) < 4)?.[2]);
    const fallback = [line[0], line.at(-1)].map(([x, y]) => natural(x, y));
    return ends.map((z, i) => z ?? ends[1 - i] ?? Math.min(...fallback));
  };
  for (const bed of beds) bed.box = boxOf(bed.points, bed.half + bed.verge);

  // The water of a river falls along it and is never above the land beside it.
  const streams = rivers.filter(({ line, width }) => line?.length >= 2 && width >= RIVER_M && near(line)).map(({ line, width }) => {
    const points = densify(line, 6), half = width / 2;
    const low = points.map(([x, y]) => Math.min(...[[0, 0], [half, 0], [-half, 0], [0, half], [0, -half]].map(([a, b]) => natural(x + a, y + b))));
    const down = low[0] >= low.at(-1) ? low : low.slice().reverse();
    for (let i = 1; i < down.length; i++) down[i] = Math.min(down[i], down[i - 1]);
    if (down !== low) low.splice(0, low.length, ...down.reverse());
    const level = points.map(([x, y], i) => [x, y, Math.max(seaZ, low[i])]);
    const pieces = []; // stretches of it, each with its own box
    for (let i = 0; i < level.length - 1; i += 8) { const part = level.slice(i, i + 9); pieces.push({ points: part, box: boxOf(part, half) }); }
    return { line, half, points: level, pieces, box: boxOf(level, half) };
  });
  const under = decks.map(({ path, half }) => {
    // Short of its ends, where the road beside it is on the ground.
    const points = densify(path, 2), length = polylineLength(path);
    const inner = points.filter(p => { const { s } = nearestStation(path, p); return s > 1.4 && s < length - 1.4; });
    const ends = inner.length < 2 ? [] : [[inner[0], inner[1]], [inner.at(-1), inner.at(-2)]].map(([p, q]) => [p[0], p[1], p[0] - q[0], p[1] - q[1]]);
    return { half: half + 0.6, points: inner, ends, box: boxOf(inner, half + 0.6) };
  }).filter(deck => deck.points.length > 1);
  const bores = tunnels.map(({ points, width }) => {
    const radius = width / 2 + 1.3;
    return { points: densify(points, 4), half: radius + 0.6, rise: radius * 0.85 + 0.45 + COVER_M, box: boxOf(points, radius + 0.6) };
  });
  const walls = retainingWalls(simulated);
  // How far (x, y) is into the hill behind a mouth's plane, and to its side.
  const behind = ({ at, out }, x, y) => ({ deep: -((x - at[0]) * out[0] + (y - at[1]) * out[1]), aside: Math.abs((x - at[0]) * out[1] - (y - at[1]) * out[0]) });

  // What is near each 64 m square, so that a point need not try every road of the map.
  const NEAR = 160, SQUARE = 64, squares = new Map();
  const lists = { beds, streams, bores, under, walls: walls.map(wall => Object.assign(wall, { box: wall.front.box })) };
  for (const bed of beds) { bed.low = Math.min(...bed.points.map(p => p[2])); bed.high = Math.max(...bed.points.map(p => p[2])); }
  const around = (x, y) => {
    const i = Math.floor(x / SQUARE), j = Math.floor(y / SQUARE), key = i * 65536 + j;
    let found = squares.get(key);
    if (!found) {
      const by = ([x0, y0, x1, y1]) => Math.hypot(Math.max(x0 - (i + 1) * SQUARE, 0, i * SQUARE - x1), Math.max(y0 - (j + 1) * SQUARE, 0, j * SQUARE - y1)) <= NEAR;
      squares.set(key, found = Object.fromEntries(Object.entries(lists).map(([name, list]) => [name, list.filter(item => by(item.box))])));
    }
    return found;
  };

  const ruled = (x, y) => {
    let land = natural(x, y);
    const { beds, streams, bores, under, walls } = around(x, y);
    let low = -Infinity, high = Infinity, clear = Infinity, verge = 1e3, wall = -Infinity, held = -Infinity;
    const beside = [];
    for (const bed of beds) {
      const off = offBox(bed.box, x, y);
      // Also when it is some way off and the land there is neither above the cut from it nor below its fill.
      if (off > NEAR || off > 30 && bed.low + CUT * off > land && bed.high - FILL * off < land) continue;
      const { distance, z, px, py } = along(bed.points, x, y), d = Math.max(0, distance - bed.half - bed.verge);
      verge = Math.min(verge, distance - bed.half);
      if (bed.simulated && distance < bed.half + BETWEEN_M) beside.push({ bed, distance, z, px, py });
      let climb = 0;
      for (const mouth of mouths) {
        const { deep, aside } = behind(mouth, x, y);
        // Behind the head wall the land climbs at once: there it is the block of the mouth that holds it.
        if (deep > 1.2 && behind(mouth, px, py).deep < 0.5 && Math.hypot(px - mouth.at[0], py - mouth.at[1]) < 30) climb += 9 * Math.max(0, deep - 1.2) * (1 - ease((aside - mouth.half - 1) / 5));
      }
      high = Math.min(high, z + climb + CUT * d);
      clear = Math.min(clear, z + climb + FACE * Math.max(0, distance - bed.half - CLEAR_M));
      low = Math.max(low, z - FILL * d);
      // Against a river a wall holds the road's edge; away from one it lies on its bank.
      const edge = z - WALL * Math.max(0, distance - bed.half - WALL_OUT_M);
      held = Math.max(held, edge);
      wall = Math.max(wall, bed.simulated ? Math.min(edge, z - FILL * d) : edge);
    }
    // Between a raised road and a lower one close beside it lies the bank of the upper one, whatever the model has there.
    for (const up of beside) for (const down of beside) if (up.z - down.z > 0.5) {
      const gap = along(up.bed.points, down.px, down.py).distance;
      if (gap < up.bed.half + down.bed.half + BETWEEN_M && up.distance + down.distance < gap * 1.05 + 0.3) land = Math.min(land, up.z - FILL * Math.max(0, up.distance - up.bed.half - VERGE_M));
    }
    for (const bore of bores) {
      if (offBox(bore.box, x, y) > 60) continue;
      const { distance, z } = along(bore.points, x, y);
      if (mouths.some(mouth => { const { deep, aside } = behind(mouth, x, y); return deep < MOUTH_M * 0.55 && deep > -40 && aside < 40; })) continue;
      low = Math.max(low, z + bore.rise - FILL * Math.max(0, distance - bore.half));
      wall = Math.max(wall, z + bore.rise - WALL * Math.max(0, distance - bore.half));
      verge = 1e3; // over a tunnel no road is near
    }
    for (const deck of under) {
      if (!deck.points.length || offBox(deck.box, x, y) > 30) continue;
      const { distance, z, px, py } = along(deck.points, x, y);
      if (deck.ends.some(([ex, ey, dx, dy]) => px === ex && py === ey && (x - ex) * dx + (y - ey) * dy > 1e-6)) continue; // beyond its end
      clear = Math.min(clear, z - UNDER_DECK_M + 3 * Math.max(0, distance - deck.half));
    }
    // Behind a retaining wall the drawn land starts a square and a half back, so that none of it comes through the wall; the
    // earth between is the wall's own (render/hillside.js).
    for (const wall of walls) {
      const at = besideWall(wall, x, y);
      if (at) clear = Math.min(clear, at.z + FACE * Math.max(0, at.back - 1.45));
    }
    // A river cuts the land and the fill beside a road, not the road or a tunnel: they stand behind a wall there.
    let bed = Infinity;
    for (const river of streams) {
      if (offBox(river.box, x, y) > 125) continue;
      const { distance, z } = along(river.points, x, y);
      bed = Math.min(bed, z + Math.max(-RIVER_DEEP_M, (distance - river.half) * BANK));
    }
    return { z: Math.min(Math.max(Math.min(Math.max(land, low), bed, high), bed < Math.max(land, low) ? Math.max(wall, held) : wall), clear), verge };
  };

  const rule = (x, y) => {
    if (told) return told.point();
    const point = ruled(x, y);
    asked.points.push(point);
    return point;
  };

  // Where a simulated road runs close beside a lower one the wall between them needs the finest squares.
  const steps = told ? [] : simulated.flatMap(bed => bed.points.filter(([x, y, z]) => simulated.some(other => offBox(other.box, x, y) < bed.half + STEP_M
    && (at => at.distance < bed.half + other.half + STEP_M && z - at.z > 1)(along(other.points, x, y)))));

  // --- the drawn surface: squares halved until they are fine enough for where they are ---------------------------------------
  const centre = [0, 0], half = model.half, size0 = 2 * half;
  const wanted = (x, y, reach) => {
    const away = Math.max(0, Math.hypot(x - centre[0], y - centre[1]) - reach), finest = away > 220 ? 2 * FINEST_M : FINEST_M;
    let fine = away > 3000 ? 125 : away > 1200 ? 62.5 : away > 500 ? 31.25 : 15.625;
    if (away < NEAR_M) {
      // Out to 98 m past the square: that far the lines tell how fine it is to be.
      const { beds, streams, bores } = reach < 60 ? around(x, y) : lists;
      for (const list of [beds, streams, bores]) for (const item of list) fine = Math.min(fine, Math.max(finest, 0.16 * (offBox(item.box, x, y) - reach)));
      if (fine < 15) {
        fine = 15.625;
        for (const list of [beds, streams]) for (const item of list) if (offBox(item.box, x, y) - reach < 100) fine = Math.min(fine, Math.max(finest, 0.16 * (along(item.points, x, y).distance - item.half - reach - 2)));
        for (const step of steps) if (Math.hypot(x - step[0], y - step[1]) - reach < STEP_M) { fine = FINEST_M / 2; break; }
        for (const mouth of mouths) if (Math.hypot(x - mouth.at[0], y - mouth.at[1]) - reach < 14) fine = FINEST_M / 2;
      }
    }
    return fine;
  };
  const cells = new Map();                       // leaf by level and place
  const corners = new Map();                     // drawn height by place, in units of the finest half cell
  const UNIT = FINEST_M / 2, keyOf = (i, j) => i * 65536 + j, cellOf = (span, i, j) => span * 2 ** 30 + keyOf(i, j);
  const corner = (i, j) => {
    const key = keyOf(i, j);
    let found = corners.get(key);
    if (!found) {
      const x = -half + i * UNIT, y = -half + j * UNIT, { z, verge } = rule(x, y);
      corners.set(key, found = { x, y, z, verge, n: [0, 0, 0] });
    }
    return found;
  };
  const leaves = [];
  const split = (i, j, span) => {
    const size = span * UNIT, x = -half + (i + span / 2) * UNIT, y = -half + (j + span / 2) * UNIT;
    // Also where a ridge or a gully would be cut off by a pixel or two (at 1 radian to about 1000 pixels), down to 31 m.
    const cutOff = () => size > 32 && Math.abs(natural(x, y) - [[i, j], [i + span, j], [i, j + span], [i + span, j + span]]
      .reduce((sum, [a, b]) => sum + natural(-half + a * UNIT, -half + b * UNIT) / 4, 0)) > ROUGH * Math.hypot(x, y);
    const halved = span > 1 && (told ? told.split() : size > wanted(x, y, size * 0.71) * 1.01 || cutOff());
    if (span > 1 && !told) asked.splits.push(halved);
    if (halved) {
      const s = span / 2;
      for (const [a, b] of [[0, 0], [s, 0], [0, s], [s, s]]) split(i + a, j + b, s);
      return;
    }
    const leaf = { i, j, span };
    leaves.push(leaf);
    cells.set(cellOf(span, i, j), leaf);
  };
  split(0, 0, 2 ** 14);
  for (const { i, j, span } of leaves) for (const [a, b] of [[0, 0], [span, 0], [span, span], [0, span]]) corner(i + a, j + b);
  // A square with finer neighbours takes their corners into its edges, so that no crack is left between them.
  const ringOf = leaf => {
    if (leaf.ring) return leaf.ring;
    const { i, j, span } = leaf, ring = [];
    const edge = (a, b, di, dj) => {
      const between = (from, length) => {
        if (length < 2) return;
        const middle = from + length / 2;
        if (!corners.has(keyOf(a + di * middle, b + dj * middle))) return;
        between(from, length / 2);
        ring.push(corners.get(keyOf(a + di * middle, b + dj * middle)));
        between(middle, length / 2);
      };
      ring.push(corner(a, b));
      between(0, span);
    };
    edge(i, j, 1, 0);
    edge(i + span, j, 0, 1);
    edge(i + span, j + span, -1, 0);
    edge(i, j + span, 0, -1);
    return leaf.ring = ring;
  };
  const trianglesOf = leaf => {
    if (leaf.triangles) return leaf.triangles;
    const ring = ringOf(leaf);
    if (ring.length === 4) return leaf.triangles = [[ring[0], ring[1], ring[2]], [ring[0], ring[2], ring[3]]];
    const { i, j, span } = leaf, x = -half + (i + span / 2) * UNIT, y = -half + (j + span / 2) * UNIT;
    const middle = { x, y, ...rule(x, y), n: [0, 0, 0] };
    return leaf.triangles = ring.map((a, k) => [middle, a, ring[(k + 1) % ring.length]]);
  };
  const triangles = leaves.flatMap(trianglesOf);
  let last = leaves[0]; // what is asked for next is mostly in the same square
  const leafAt = (x, y) => {
    const u = Math.floor((x + half) / UNIT), v = Math.floor((y + half) / UNIT);
    if (u >= last.i && v >= last.j && u < last.i + last.span && v < last.j + last.span) return last;
    if (u < 0 || v < 0 || u >= 2 ** 14 || v >= 2 ** 14) return null;
    for (let span = 1; span <= 2 ** 14; span *= 2) {
      const found = cells.get(cellOf(span, u - u % span, v - v % span));
      if (found) return last = found;
    }
    return null;
  };
  const weights = ([a, b, c], x, y) => {
    const det = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
    const u = ((b.y - c.y) * (x - c.x) + (c.x - b.x) * (y - c.y)) / det, v = ((c.y - a.y) * (x - c.x) + (a.x - c.x) * (y - c.y)) / det;
    return [u, v, 1 - u - v];
  };
  const triangleAt = (x, y) => {
    let best = null;
    for (const triangle of trianglesOf(leafAt(x, y))) {
      const w = weights(triangle, x, y), least = Math.min(...w);
      if (!best || least > best.least) best = { least, w, triangle };
    }
    return best;
  };
  // The height of the drawn land at (x, y), scene metres: exactly the surface on the screen.
  function groundHeightAt(x, y) {
    if (!leafAt(x, y)) return Math.max(seaZ, natural(x, y));
    const { w, triangle: [a, b, c] } = triangleAt(x, y);
    let z = Math.max(seaZ, w[0] * a.z + w[1] * b.z + w[2] * c.z);
    for (const wall of walls) if (besideWall(wall, x, y)?.back > 0) z = Math.max(z, wall.top(x, y));
    return z;
  }
  // Where no tree is drawn: on rock, by and in the river, at the water's edge, and before and on a tunnel's mouth [distances assumed].
  // grown: what the land shows there (render/hillside.js grownBy).
  function treeless(x, y, grown = 0.8) {
    if (!leafAt(x, y) || riverAt(x, y, 3) !== null || groundHeightAt(x, y) < seaZ + 3) return true;
    const [a, b, c] = triangleAt(x, y).triangle, ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z, vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    if (Math.abs(n[2]) / Math.hypot(...n) < ROCK_UP - WOODED_UP * ease((grown - 0.82) / 0.14)) return true;
    if (walls.some(({ front }) => offBox(front.box, x, y) < WALL_FILL_M && along(front, x, y).distance < WALL_FILL_M)) return true;
    return mouths.some(mouth => { const { deep, aside } = behind(mouth, x, y); return deep < MOUTH_M + 2.5 && deep > -14 && aside < mouth.half + 4; });
  }

  // The triangles of the drawn land over a box, for what lies on it.
  function trianglesIn(x0, y0, x1, y1) {
    const found = [];
    const walk = (i, j, span) => {
      const ax = -half + i * UNIT, ay = -half + j * UNIT, size = span * UNIT;
      if (ax > x1 || ay > y1 || ax + size < x0 || ay + size < y0) return;
      const leaf = cells.get(cellOf(span, i, j));
      if (leaf) { found.push(...trianglesOf(leaf)); return; }
      const s = span / 2;
      if (s >= 1) for (const [a, b] of [[0, 0], [s, 0], [0, s], [s, s]]) walk(i + a, j + b, s);
    };
    walk(0, 0, 2 ** 14);
    return found;
  }

  const riverAt = (x, y, margin = 0) => {
    for (const river of around(x, y).streams) {
      if (offBox(river.box, x, y) > margin + 1) continue;
      let near = null;
      for (const { points, box } of river.pieces) if (offBox(box, x, y) <= margin + 1) { const at = along(points, x, y); if (!near || at.distance < near.distance) near = at; }
      if (near && near.distance <= river.half + margin) return near.z;
    }
    return null;
  };
  const inTunnel = (x, y) => bores.some(bore => offBox(bore.box, x, y) <= 0 && along(bore.points, x, y).distance < bore.half);

  return { groundHeightAt, trianglesIn, triangles: () => triangles, asked, key, natural, riverAt, treeless, walls, rivers: streams, inTunnel, spanLevels, datum, seaZ, half, cells: leaves.length };
}

// A triangle (a, b, c: [x, y, z]) laid on the land: the pieces of it over the land's triangles, each keeping its height over
// `level`. -> [[[x, y, z], ...], ...], convex.
export function drape(terrain, a, b, c, level) {
  const xs = [a[0], b[0], c[0]], ys = [a[1], b[1], c[1]], pieces = [];
  const turn = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(turn) < 1e-9) return pieces;
  const own = turn > 0 ? [a, b, c] : [a, c, b], lift = (a[2] + b[2] + c[2]) / 3 - level;
  for (const triangle of terrain.trianglesIn(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys))) {
    let piece = own.map(p => [p[0], p[1]]);
    for (let k = 0; k < 3 && piece.length > 2; k++) {
      const p = triangle[k], q = triangle[(k + 1) % 3], side = ([x, y]) => (q.x - p.x) * (y - p.y) - (q.y - p.y) * (x - p.x);
      const out = [];
      for (let i = 0; i < piece.length; i++) {
        const u = piece[i], v = piece[(i + 1) % piece.length], s = side(u), t = side(v);
        if (s >= 0) out.push(u);
        if (s * t < 0) out.push([u[0] + (v[0] - u[0]) * s / (s - t), u[1] + (v[1] - u[1]) * s / (s - t)]);
      }
      piece = out;
    }
    if (piece.length < 3) continue;
    const [p, q, r] = triangle, det = (q.y - r.y) * (p.x - r.x) + (r.x - q.x) * (p.y - r.y);
    pieces.push(piece.map(([x, y]) => {
      const u = ((q.y - r.y) * (x - r.x) + (r.x - q.x) * (y - r.y)) / det, v = ((r.y - p.y) * (x - r.x) + (p.x - r.x) * (y - r.y)) / det;
      return [x, y, u * p.z + v * q.z + (1 - u - v) * r.z + lift];
    }));
  }
  return pieces;
}

// land.json of a terrain that was worked out here.
export function landFile({ key, asked: { splits, points } }) {
  const base64 = bytes => { let text = ""; for (const byte of new Uint8Array(bytes.buffer)) text += String.fromCharCode(byte); return btoa(text); };
  const bits = new Uint8Array(Math.ceil(splits.length / 8));
  splits.forEach((halved, i) => { if (halved) bits[i >> 3] |= 1 << (i & 7); });
  return { made_from: key, splits_base64: base64(bits), heights_float32_base64: base64(Float32Array.from(points, p => p.z)),
    verges_uint8_base64: base64(Uint8Array.from(points, p => Math.round(clamp(p.verge, 0, 5.1) / VERGE_UNIT_M))) };
}
