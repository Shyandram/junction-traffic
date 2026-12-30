// Asphalt between the paths of an imported junction. The simulated map has a strip per movement, not a paved area, so the gaps that
// the strips enclose showed the ground. Display only.
import { densify, polylineLength } from "./geometry.js";

const CELL_M = 0.4;
const HOLE_MAX_M2 = 80;      // a larger enclosed area is taken as ground or an island, not as road (assumed)
const SPAN_MAX_M = 120;

// strips: [{ path, width }] of one junction. Returns [[x0, y0], [x1, y1]] rectangles under the strips and the gaps they enclose.
export function junctionFill(strips) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { path, width } of strips) for (const [x, y] of path) { x0 = Math.min(x0, x - width); y0 = Math.min(y0, y - width); x1 = Math.max(x1, x + width); y1 = Math.max(y1, y + width); }
  if (!(x1 - x0 < SPAN_MAX_M && y1 - y0 < SPAN_MAX_M)) return [];
  const nx = Math.ceil((x1 - x0) / CELL_M) + 2, ny = Math.ceil((y1 - y0) / CELL_M) + 2, state = new Uint8Array(nx * ny); // 1 road, 2 open ground
  const column = x => Math.floor((x - x0) / CELL_M) + 1, row = y => Math.floor((y - y0) / CELL_M) + 1;
  for (const { path, width } of strips) {
    const length = polylineLength(path), steps = Math.max(1, Math.ceil(length / (CELL_M / 2))), across = Math.ceil(width / (CELL_M / 2));
    // The stations come in order, so the segment holding one is walked on to from the last one's (as poseAlong finds it).
    const last = path.length - 1;
    let end = 1, travelled = 0, a = path[0], b = path[1], run = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let i = 0; i <= steps; i++) {
      const s = length * i / steps;
      while (travelled + run < s && end < last) { travelled += run; a = b; b = path[++end]; run = Math.hypot(b[0] - a[0], b[1] - a[1]); }
      const t = run ? Math.min(1, Math.max(0, (s - travelled) / run)) : 0;
      const x = a[0] + (b[0] - a[0]) * t, y = a[1] + (b[1] - a[1]) * t, yaw = Math.atan2(b[1] - a[1], b[0] - a[0]), dx = -Math.sin(yaw), dy = Math.cos(yaw);
      for (let k = 0; k <= across; k++) { const l = width * (k / across - 0.5); state[row(y + dy * l) * nx + column(x + dx * l)] = 1; }
    }
  }
  const stack = new Int32Array(state.length);
  const flood = (start, value) => {
    const cells = [];
    let top = 1;
    stack[0] = start;
    state[start] = value;
    const reach = next => { if (next >= 0 && next < state.length && !state[next]) { state[next] = value; stack[top++] = next; } };
    while (top) {
      const at = stack[--top], cx = at % nx;
      cells.push(at);
      if (cx > 0) reach(at - 1);
      if (cx < nx - 1) reach(at + 1);
      reach(at - nx);
      reach(at + nx);
    }
    return cells;
  };
  flood(0, 2);
  for (let at = 0; at < state.length; at++) {
    if (state[at]) continue;
    const cells = flood(at, 1);
    if (cells.length * CELL_M ** 2 > HOLE_MAX_M2) for (const cell of cells) state[cell] = 2;
  }
  // Road and small gaps alike, except next to open ground: gaps narrower than a cell are covered too and nothing shows past a kerb.
  const inner = at => state[at] === 1 && state[at - 1] === 1 && state[at + 1] === 1 && state[at - nx + 1] === 1 && state[at + nx - 1] === 1
    && state[at - nx] === 1 && state[at + nx] === 1 && state[at - nx - 1] === 1 && state[at + nx + 1] === 1;
  const out = [];
  for (let cy = 1; cy < ny - 1; cy++) for (let cx = 1; cx < nx - 1; cx++) {
    if (!inner(cy * nx + cx)) continue;
    const from = cx;
    while (cx + 1 < nx - 1 && inner(cy * nx + cx + 1)) cx++;
    out.push([[x0 + (from - 1) * CELL_M, y0 + (cy - 1) * CELL_M], [x0 + cx * CELL_M, y0 + cy * CELL_M]]);
  }
  return out;
}

// Strips of each imported junction at ground level: node id -> { strips, z }.
export function junctionStrips(map, laneWidth) {
  const lanes = new Map((map.lanes ?? []).map(lane => [lane.id, lane])), junctions = new Map();
  for (const movement of map.movements ?? []) {
    const incoming = lanes.get(movement.incoming_lane_id);
    if (movement.source_node_id === undefined || !(movement.path_m?.length >= 2) || !incoming) continue;
    const outgoing = lanes.get(movement.outgoing_lane_id);
    if ([incoming, outgoing].some(lane => lane?.road_class === "tunnel" || lane?.road_class === "bridge")) continue;
    if (!junctions.has(movement.source_node_id)) junctions.set(movement.source_node_id, { strips: [], z: movement.path_m[0][2] ?? 0 });
    junctions.get(movement.source_node_id).strips.push({ path: densify(movement.path_m, 2), width: movement.width_m ?? Math.min(laneWidth(incoming), 4.2) });
  }
  return junctions;
}
