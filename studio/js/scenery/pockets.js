// Where separately mapped ways meet, the pieces of carriageway laid for them leave slots and slivers of bare ground in the
// road mouths, which on the street are asphalt. A pocket is what closing the laid road by CLOSE_M adds to it: ground
// narrower than twice that with road on both sides. It is left alone where the map draws an edge or says what is there
// (kerbs, railings, islands, buildings, water, planting), and where it is larger than a sliver can be.
// [假設] CLOSE_M 1.5 m, so slots under 3 m; MAX_M2 40; KERBED 0.7.
import { drain } from "../render/deferred.js";

// BOUND_M: how far the real edge is looked for from the grid's corner. KERB_REACH_M: how far a corner where traffic cuts may
// move on to a kerb. NOSE_M: the radius of a rounded end; SHARP: a corner is rounded from this turn on. [假設] all five.
const BOUND_M = 0.55, KERB_REACH_M = 0.25, NEAR_M = 0.15, NOSE_M = 0.9, SHARP = 35 * Math.PI / 180;
const CELL_M = 0.35, CLOSE_M = 1.5, MAX_M2 = 40, EDGE_M = 0.6, KERBED = 0.7, SNAP_M = 0.6;

// A grid of CELL_M over the roads with `pad` cells to spare; paint sets the cells whose centre is inside a polygon.
function raster(roads, pad) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const ring of roads) for (const [x, y] of ring) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  x0 -= pad * CELL_M; y0 -= pad * CELL_M;
  const W = Math.ceil((x1 - x0) / CELL_M) + pad, H = Math.ceil((y1 - y0) / CELL_M) + pad;
  // Each edge is crossed once with each row it passes, not each row with every edge: a lake's outline has thousands of both.
  const spans = (ring, each) => {
    let low = Infinity, high = -Infinity;
    for (const p of ring) { low = Math.min(low, p[1]); high = Math.max(high, p[1]); }
    const first = Math.max(0, Math.floor((low - y0) / CELL_M) - 1), rows = [];
    for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
      const [ax, ay] = ring[k], [bx, by] = ring[i];
      for (let j = Math.max(0, Math.floor((Math.min(ay, by) - y0) / CELL_M) - 1); j < Math.min(H, Math.ceil((Math.max(ay, by) - y0) / CELL_M) + 1); j++) {
        const y = y0 + (j + 0.5) * CELL_M;
        if ((ay > y) === (by > y)) continue;
        const cut = ax + (bx - ax) * (y - ay) / (by - ay), cuts = rows[j - first];
        if (cuts) cuts.push(cut); else rows[j - first] = [cut];
      }
    }
    for (let r = 0; r < rows.length; r++) {
      const cuts = rows[r];
      if (!cuts) continue;
      if (cuts.length === 2) { if (cuts[0] > cuts[1]) { const t = cuts[0]; cuts[0] = cuts[1]; cuts[1] = t; } } else cuts.sort((a, b) => a - b);
      for (let c = 0; c + 1 < cuts.length; c += 2) {
        const from = Math.max(0, Math.ceil((cuts[c] - x0) / CELL_M - 0.5)), to = Math.min(W, Math.floor((cuts[c + 1] - x0) / CELL_M - 0.5) + 1);
        if (to > from) each(first + r, from, to);
      }
    }
  };
  const paint = (grid, ring) => spans(ring, (j, from, to) => grid.fill(1, j * W + from, j * W + to));
  return { x0, y0, W, H, spans, paint };
}

// The laid carriageway (scenery/carriageway.js) as polygons, without ways on foot and service ways (their mouths stay as the
// map draws them).
const NOT_ROAD = new Set(["footway", "path", "pedestrian", "cycleway", "steps", "bridleway", "track", "corridor", "service"]);
export function laidRoad({ roads, joins = [], discs = [] }) {
  const laid = [];
  for (const road of roads) if (!NOT_ROAD.has(road.highway)) for (let i = 1; i < road.left.length; i++) laid.push([road.right[i - 1], road.right[i], road.left[i], road.left[i - 1]]);
  for (const { points } of joins) laid.push(points);
  for (const { x, y, r } of discs) laid.push(Array.from({ length: 16 }, (_, i) => [x + r * Math.cos(i * Math.PI / 8), y + r * Math.sin(i * Math.PI / 8)]));
  return laid;
}

// Whether a point is inside one of the rings or within `margin` of its edge.
export const nearIsland = (rings, [x, y], margin = 0) => rings.some(ring => {
  let within = false;
  for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
    const [ax, ay] = ring[k], [bx, by] = ring[i], dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(x - ax - t * dx, y - ay - t * dy) <= margin) return true;
    if ((ay > y) !== (by > y) && x < ax + dx * (y - ay) / dy) within = !within;
  }
  return within;
});

// Sorted spans [from, to) of a row made disjoint: those that overlap or touch are one.
const merged = spans => {
  spans.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [from, to] of spans) {
    const last = out.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to); else out.push([from, to]);
  }
  return out;
};
// What two disjoint sorted rows have in common, and what the first has that the second has not.
const both = (a, b) => {
  const out = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; a[i][1] < b[j][1] ? i++ : j++) {
    const from = Math.max(a[i][0], b[j][0]), to = Math.min(a[i][1], b[j][1]);
    if (from < to) out.push([from, to]);
  }
  return out;
};
const without = (a, b) => {
  const out = [];
  let j = 0;
  for (let [from, to] of a) {
    while (j < b.length && b[j][1] <= from) j++;
    for (let k = j; k < b.length && b[k][0] < to; k++) {
      if (b[k][0] > from) out.push([from, b[k][0]]);
      from = Math.max(from, b[k][1]);
    }
    if (from < to) out.push([from, to]);
  }
  return out;
};

// roads: polygons of road (corner lists). blocked: { lines, rings }. Returns quads [four corners, counter-clockwise] of
// the slots to surface as road; `.raised`: quads of narrow ground (the same under 3 m) with a kerb along at least KERBED of
// what borders the road, which is one raised strip (`kerbs`: kerb lines; onRoad: what traffic drives on).
// Rows of the grid are held as spans, not cells: a city's roads span millions of cells, nearly all of them empty.
export const pockets = (roads, options) => drain(pocketSteps(roads, options));

// The same as a generator that yields between small pieces (render/deferred.js): a town centre takes hundreds of milliseconds.
export function* pocketSteps(roads, { lines = [], rings = [], kerbs = [], backs = [], onRoad = () => false } = {}) {
  if (!roads.length) return Object.assign([], { raised: [], faces: [] });
  const R = Math.round(CLOSE_M / CELL_M), { x0, y0, W, H, spans } = raster(roads, R + 2);
  const rows = function* (polygons) {
    const out = Array.from({ length: H }, () => []);
    let n = 0;
    for (const ring of polygons) {
      spans(ring, (j, from, to) => out[j].push([from, to]));
      if (++n % 25 === 0) yield;
    }
    yield;
    return yield* each(out, merged);
  };
  // As `list.map(change)`, with a break every few hundred rows.
  const each = function* (list, change) {
    const out = new Array(list.length);
    for (let j = 0; j < list.length; j++) {
      out[j] = change(list[j], j);
      if (j % 100 === 99) yield;
    }
    yield;
    return out;
  };
  // Closing: every span grown by R along its row and over the R rows either side, then shrunk again the same way.
  const road = yield* rows(roads), wide = yield* each(road, row => row.map(([from, to]) => [from - R, to + R]));
  const grown = yield* each(road, (_, j) => merged(wide.slice(Math.max(0, j - R), j + R + 1).flat().map(([from, to]) => [from, to])));
  const narrow = yield* each(grown, row => row.flatMap(([from, to]) => to - from > 2 * R ? [[from + R, to - R]] : []));
  const closed = yield* each(narrow, (row, j) => {
    if (j < R || j + R >= H) return [];
    let out = row;
    for (let k = j - R; out.length && k <= j + R; k++) if (k !== j) out = both(out, narrow[k]);
    return out;
  });
  const strips = (list, half) => list.flatMap(line => line.slice(1).flatMap((b, i) => {
    const a = line[i], dx = b[0] - a[0], dy = b[1] - a[1], long = Math.hypot(dx, dy);
    if (!long) return [];
    const ux = dx / long * half, uy = dy / long * half;
    return [[[a[0] - ux + uy, a[1] - uy - ux], [b[0] + ux + uy, b[1] + uy - ux], [b[0] + ux - uy, b[1] + uy + ux], [a[0] - ux - uy, a[1] - uy + ux]]];
  }));
  const drawn = yield* rows([...rings.filter(ring => ring?.length >= 3), ...strips(lines, EDGE_M / 2)]);
  const kerbed = yield* rows(strips(kerbs, CELL_M)), edged = yield* rows(strips(kerbs, EDGE_M / 2)), stop = yield* each(drawn, (row, j) => merged([...row, ...edged[j]]));
  const pieces = new Map(), CELL = 4, key = (i, j) => i * 100003 + j;
  for (const line of backs) for (let k = 1; k < line.length; k++) {
    const [a, b] = [line[k - 1], line[k]];
    if (k % 50 === 0) yield;
    for (let i = Math.floor((Math.min(a[0], b[0]) - SNAP_M) / CELL); i <= Math.floor((Math.max(a[0], b[0]) + SNAP_M) / CELL); i++)
      for (let j = Math.floor((Math.min(a[1], b[1]) - SNAP_M) / CELL); j <= Math.floor((Math.max(a[1], b[1]) + SNAP_M) / CELL); j++)
        (pieces.get(key(i, j)) ?? pieces.set(key(i, j), []).get(key(i, j))).push([a, b]);
  }
  const toBack = (p, reach = SNAP_M) => {
    let best = p, near = reach;
    for (const [a, b] of pieces.get(key(Math.floor(p[0] / CELL), Math.floor(p[1] / CELL))) ?? []) {
      const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      const at = [a[0] + dx * t, a[1] + dy * t], d = Math.hypot(at[0] - p[0], at[1] - p[1]);
      if (d < near) { near = d; best = at; }
    }
    return best;
  };
  // Each connected pocket (spans of neighbouring rows that share a column): kept if small and nothing the map draws touches it.
  const runs = yield* each(closed, (row, j) => without(row, road[j]).map(([from, to]) => ({ from, to, row: j, head: null })));
  const head = run => { while (run.head) { if (run.head.head) run.head = run.head.head; run = run.head; } return run; };
  for (let j = 1; j < H; j++) {
    if (j % 100 === 0) yield;
    for (let i = 0, k = 0; i < runs[j - 1].length && k < runs[j].length; runs[j - 1][i].to < runs[j][k].to ? i++ : k++) {
      const a = runs[j - 1][i], b = runs[j][k];
      if (a.from < b.to && b.from < a.to) { const one = head(a), other = head(b); if (one !== other) other.head = one; }
    }
  }
  let done = 0; // runs since the last break
  yield;
  for (const row of runs) for (const run of row) {
    if (++done % 100 === 0) yield;
    const whole = head(run);
    whole.cells = (whole.cells ?? 0) + run.to - run.from;
    whole.held ||= stop[run.row].some(([from, to]) => from < run.to && run.from < to);
    // What borders the road: its ends, and its cells with road in the row above or below.
    const border = merged([[run.from, run.from + 1], [run.to - 1, run.to], ...both([[run.from, run.to]], road[run.row - 1] ?? []), ...both([[run.from, run.to]], road[run.row + 1] ?? [])]);
    whole.border = (whole.border ?? 0) + border.reduce((sum, [from, to]) => sum + to - from, 0);
    whole.kerbed = (whole.kerbed ?? 0) + both(border, kerbed[run.row]).reduce((sum, [from, to]) => sum + to - from, 0);
    whole.other ||= drawn[run.row].some(([from, to]) => from < run.to && run.from < to);
  }
  // Runs of cells along each row, a cell into the road at both ends so that no crack shows between.
  const quads = [], up = new Set(), gone = new Set(); // cells of the narrow ground that is raised, and that traffic cuts out of it
  const surface = (from, to, row) => {
    const a = x0 + (from - 1) * CELL_M, b = x0 + (to + 1) * CELL_M, low = y0 + (row - 0.5) * CELL_M, high = low + 2 * CELL_M;
    quads.push([[a, low], [b, low], [b, high], [a, high]]);
  };
  yield;
  for (const row of runs) for (const run of row) {
    if (++done % 40 === 0) yield;
    const whole = head(run);
    if (!whole.other && whole.kerbed >= KERBED * whole.border && whole.cells * CELL_M * CELL_M >= 1) {
      // Cell by cell: what traffic drives on is not raised but surfaced as road (an opening in the strip).
      for (let i = run.from; i < run.to; i++) if (onRoad(x0 + (i + 0.5) * CELL_M, y0 + (run.row + 0.5) * CELL_M)) { surface(i, i + 1, run.row); gone.add(run.row * W + i); } else up.add(run.row * W + i);
      continue;
    }
    if (whole.held || whole.cells * CELL_M * CELL_M > MAX_M2) continue;
    surface(run.from, run.to, run.row);
  }
  // Each piece of the raised ground as one outline. The grid only finds the piece: each corner of its outline is moved to the
  // line that really bounds it (the back of the kerb, the edge of the road, or where traffic drives), and the ends rounded.
  const inRoad = yield* insideAny(roads), free = p => !inRoad(p) && !onRoad(p[0], p[1]);
  const raised = [], faces = [];
  while (up.size) {
    yield;
    const piece = new Set([up.values().next().value]);
    let walked = 0;
    for (const c of piece) {
      if (++walked % 1000 === 0) yield;
      for (const n of [c - 1, c + 1, c - W, c + W]) if (up.has(n)) piece.add(n);
    }
    for (const c of piece) up.delete(c);
    if (piece.size * CELL_M * CELL_M < 1) { for (const c of piece) surface(c % W, c % W + 1, Math.floor(c / W)); continue; }
    const cut = new Set(), corners = outline(piece, W), ring = [];
    let done = 0;
    for (const [u, v] of corners) {
      if (++done % 50 === 0) yield;
      const at = [x0 + u * CELL_M, y0 + v * CELL_M], crossed = [-W - 1, -W, -1, 0].some(d => gone.has(v * W + u + d));
      let p = crossed ? at : toBack(at);
      if (p === at) {
        // Outwards: away from the piece's cells round this corner.
        let dx = 0, dy = 0;
        for (const [d, sx, sy] of [[-W - 1, -1, -1], [-W, 1, -1], [-1, -1, 1], [0, 1, 1]]) {
          const side = piece.has(v * W + u + d) ? -1 : 1;
          dx += side * sx; dy += side * sy;
        }
        const long = Math.hypot(dx, dy);
        if (!long) continue;
        let inner = [at[0] - dx / long * BOUND_M, at[1] - dy / long * BOUND_M], outer = [at[0] + dx / long * BOUND_M, at[1] + dy / long * BOUND_M];
        // Nothing bounds it here (open ground goes on, past the width that counts): the corner is left out.
        if (!free(inner) || free(outer)) continue;
        for (let i = 0; i < 9; i++) {
          const middle = [(inner[0] + outer[0]) / 2, (inner[1] + outer[1]) / 2];
          if (free(middle)) inner = middle; else outer = middle;
        }
        p = toBack(inner, crossed ? KERB_REACH_M : SNAP_M);
        if (p !== inner && !free(p)) p = inner;
      }
      if (ring.length && Math.hypot(p[0] - ring.at(-1)[0], p[1] - ring.at(-1)[1]) < NEAR_M) continue;
      if (crossed) cut.add(p);
      ring.push(p);
    }
    yield;
    if (ring.length < 3) continue;
    const kept = rounded(tidied(straight(ring, 0.05), free), cut);
    if (kept.length < 3) continue;
    raised.push(kept);
    kept.forEach((b, i) => { const a = kept.at(i - 1); if (cut.has(a) || cut.has(b)) faces.push([a, b]); });
  }
  return Object.assign(quads, { raised, faces });
}

// The ground the road closes in around each mapped walk over a traffic island (`lines`), as one outline each. Nothing where it
// runs out into the open or is larger than ISLAND_M2. What onRoad says traffic drives on is road.
// [假設] ISLAND_M2 800; the outline is straightened to within a cell.
const ISLAND_M2 = 800;
export function islandGrounds(roads, lines, { onRoad = () => false } = {}) {
  if (!roads.length || !lines.length) return [];
  const { x0, y0, W, H, paint } = raster(roads, 2), road = new Uint8Array(W * H);
  for (const ring of roads) paint(road, ring);
  const most = ISLAND_M2 / (CELL_M * CELL_M), seen = new Set(), out = [];
  const free = i => !road[i] && !onRoad(x0 + (i % W + 0.5) * CELL_M, y0 + (Math.floor(i / W) + 0.5) * CELL_M);
  for (const line of lines) for (let k = 1; k < line.length; k++) {
    const [a, b] = [line[k - 1], line[k]], steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / CELL_M) || 1;
    for (let t = 0; t <= steps; t++) {
      const i = Math.floor((a[0] + (b[0] - a[0]) * t / steps - x0) / CELL_M), j = Math.floor((a[1] + (b[1] - a[1]) * t / steps - y0) / CELL_M);
      const start = j * W + i;
      if (i < 0 || j < 0 || i >= W || j >= H || seen.has(start) || !free(start)) continue;
      const cells = new Set([start]);
      let open = false;
      for (const c of cells) { // a Set is walked through what is added to it
        const column = c % W, row = Math.floor(c / W);
        if (!column || !row || column === W - 1 || row === H - 1 || cells.size > most) { open = true; break; }
        for (const n of [c - 1, c + 1, c - W, c + W]) if (!cells.has(n) && free(n)) cells.add(n);
      }
      for (const c of cells) seen.add(c);
      // Under a square metre is a crack between two roads, not an island.
      if (!open && cells.size * CELL_M * CELL_M >= 1) out.push(straight(outline(cells, W)).map(([u, v]) => [x0 + u * CELL_M, y0 + v * CELL_M]));
    }
  }
  return out;
}

// Whether a point is inside any of the polygons, asked through cells of 4 m: a town has tens of thousands.
function* insideAny(polygons) {
  const CELL = 4, cells = new Map(), key = (i, j) => i * 100003 + j;
  let n = 0;
  for (const ring of polygons) {
    if (++n % 200 === 0) yield;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of ring) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    for (let i = Math.floor(x0 / CELL); i <= Math.floor(x1 / CELL); i++) for (let j = Math.floor(y0 / CELL); j <= Math.floor(y1 / CELL); j++)
      (cells.get(key(i, j)) ?? cells.set(key(i, j), []).get(key(i, j))).push(ring);
  }
  return ([x, y]) => (cells.get(key(Math.floor(x / CELL), Math.floor(y / CELL))) ?? []).some(ring => {
    let within = false;
    for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
      const [ax, ay] = ring[k], [bx, by] = ring[i];
      if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) within = !within;
    }
    return within;
  });
}

// Without what the snapping leaves behind: points on top of one another, spikes that double back, and sharp notches whose
// mouth lies on free ground.
function tidied(ring, free) {
  const out = [...ring];
  for (let i = 0; out.length > 3 && i < out.length;) {
    const a = out.at(i - 1), b = out[i], c = out[(i + 1) % out.length];
    const into = [b[0] - a[0], b[1] - a[1]], on = [c[0] - b[0], c[1] - b[1]];
    const turn = Math.atan2(into[0] * on[1] - into[1] * on[0], into[0] * on[0] + into[1] * on[1]);
    if (Math.hypot(...into) < NEAR_M || Math.abs(turn) > 2.6 || turn < -SHARP && free([(a[0] + c[0]) / 2, (a[1] + c[1]) / 2])) {
      out.splice(i, 1);
      i = Math.max(0, i - 1);
    } else i++;
  }
  return out;
}

// Every sharp outward corner of a counter-clockwise ring as an arc: a strip ends in a rounded nose, as kerbs are laid.
// Points made from a corner in `marked` are marked too.
function rounded(ring, marked) {
  return ring.flatMap((b, i) => {
    const a = ring.at(i - 1), c = ring[(i + 1) % ring.length];
    const into = [b[0] - a[0], b[1] - a[1]], out = [c[0] - b[0], c[1] - b[1]], l = Math.hypot(...into), m = Math.hypot(...out);
    const turn = Math.atan2(into[0] * out[1] - into[1] * out[0], into[0] * out[0] + into[1] * out[1]);
    if (turn < SHARP) return [b];
    const r = Math.min(NOSE_M, l / 2, m / 2), from = [b[0] - into[0] / l * r, b[1] - into[1] / l * r], to = [b[0] + out[0] / m * r, b[1] + out[1] / m * r];
    const steps = Math.ceil(turn / SHARP) + 1;
    return Array.from({ length: steps + 1 }, (_, k) => {
      const t = k / steps, p = [0, 1].map(d => (1 - t) ** 2 * from[d] + 2 * t * (1 - t) * b[d] + t ** 2 * to[d]);
      if (marked.has(b)) marked.add(p);
      return p;
    });
  });
}

// The boundary of a set of cells as its longest loop of grid corners, the cells on its left.
function outline(cells, W) {
  const next = new Map(), at = (u, v) => v * (W + 1) + u;
  const edge = (u0, v0, u1, v1) => { const from = at(u0, v0); if (!next.has(from)) next.set(from, []); next.get(from).push(at(u1, v1)); };
  for (const c of cells) {
    const u = c % W, v = Math.floor(c / W);
    if (!cells.has(c - W)) edge(u, v, u + 1, v);
    if (!cells.has(c + 1)) edge(u + 1, v, u + 1, v + 1);
    if (!cells.has(c + W)) edge(u + 1, v + 1, u, v + 1);
    if (!cells.has(c - 1)) edge(u, v + 1, u, v);
  }
  let best = [];
  for (const [start, ends] of next) while (ends.length) {
    const loop = [start];
    for (let p = ends.pop(); p !== start && next.get(p)?.length; p = next.get(p).pop()) loop.push(p);
    if (loop.length > best.length) best = loop;
  }
  return best.map(p => [p % (W + 1), Math.floor(p / (W + 1))]);
}

// Douglas-Peucker on a closed ring (in cells), cut at the point farthest from the first. 1.5 cells takes the staircase out.
function straight(ring, tolerance = 1.5) {
  const far = ring.reduce((best, p, i) => Math.hypot(p[0] - ring[0][0], p[1] - ring[0][1]) > Math.hypot(ring[best][0] - ring[0][0], ring[best][1] - ring[0][1]) ? i : best, 0);
  const thin = line => {
    const [a, b] = [line[0], line[line.length - 1]], long = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    let worst = 0, at = 0;
    for (let i = 1; i + 1 < line.length; i++) {
      const off = Math.abs((b[0] - a[0]) * (a[1] - line[i][1]) - (a[0] - line[i][0]) * (b[1] - a[1])) / long;
      if (off > worst) { worst = off; at = i; }
    }
    return worst > tolerance ? [...thin(line.slice(0, at + 1)), ...thin(line.slice(at)).slice(1)] : [a, b];
  };
  return [...thin(ring.slice(0, far + 1)), ...thin([...ring.slice(far), ring[0]]).slice(1, -1)];
}
