// Where Taiwan's left-turn waiting boxes go (左彎待轉區線). No map records them; 設置規則 K0040014 §230 wants one wherever a
// left-turn phase is not a leading one, so it is assumed at a left-turn lane whose arrow follows its through green, and said so.
// Geometry by §184: at the front of the left-turn lane, into the junction, no nearer than 3 m to its centre.
export const LEFT_WAIT_BASIS = "依 §230 推定，圖資沒有標示";
export const CENTRE_WAIT_BASIS = "道路交通安全規則 §102 路口中心左轉；等候位置為推定";
const CENTRE_M = 3;
const BODIES_M = 2.1;     // between the paths of two cars side by side: two half widths and 0.3 m (assumed)
const CROSSWALK_M = 2.3;  // from a car's path to the middle of a crossing it must keep out of: half a §185 bar and a bumper (assumed)
const CAR_M = 5;          // no box that does not take one car (assumed)
const CHANGE_TICKS = 150; // the arrow of the same cycle: green within this after the through green, as the core has it
const STEP_M = 0.25;

const heading = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const between = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const distance = (p, path) => Math.min(...path.slice(1).map((b, i) => {
  const a = path[i], dx = b[0] - a[0], dy = b[1] - a[1];
  const k = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - k * dx, p[1] - a[1] - k * dy);
}));
const samples = path => path.slice(1).reduce((list, b, i) => {
  const a = path[i], length = Math.hypot(b[0] - a[0], b[1] - a[1]), s = list.at(-1).s;
  for (let k = 1, n = Math.ceil(length / STEP_M); k <= n; k++) list.push({ s: s + length * k / n, p: [a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n] });
  return list;
}, [{ s: 0, p: path[0] }]);

// The path metres a turner can wait in: past the crossing it comes over, to no nearer than 3 m to the middle of the junction,
// clear of the opposing paths, of the other lanes of its own approach, and of any further crossing.
function waitingRoom(map, movement, rows, centre, inward) {
  const same = row => Math.abs(between(inward(movement), inward(row))) < Math.PI / 6;
  const clear = rows.filter(row => row !== movement && (Math.abs(between(inward(movement), inward(row))) > Math.PI * 5 / 6 ||
    (same(row) && row.incoming_lane_id !== movement.incoming_lane_id))).map(row => row.path_m);
  const walks = (map.crosswalks ?? []).map(row => row.path_m);
  let from = 0, line = 0;
  for (const { s, p } of samples(movement.path_m)) {
    if (walks.some(path => distance(p, path) < CROSSWALK_M)) {
      if (line - from >= CAR_M) break;
      from = line = s + STEP_M;
      continue;
    }
    if (s < from) continue;
    if (Math.hypot(p[0] - centre[0], p[1] - centre[1]) < CENTRE_M || clear.some(path => distance(p, path) < BODIES_M)) break;
    line = s;
  }
  return { from, line };
}

/** Where a left turn without a phase of its own (one that gives way under a signal) may wait short of the centre (道路交通安全規則
 *  §102; mirrored where traffic keeps left). off: source node ids without. Rows of closed_loop.behaviour.centre_wait.boxes. */
export function centreWaitBoxes(map, { off = [] } = {}) {
  const { turn, approach, inward } = measures(map);
  const signalled = new Set((map.signal_groups ?? []).flatMap(group => group.movement_ids));
  const yields = new Set((map.yield_rules ?? []).map(rule => rule.movement_id));
  return map.movements.filter(movement => signalled.has(movement.id) && yields.has(movement.id) && turn(movement) > Math.PI / 4 &&
    !off.includes(movement.source_node_id)).flatMap(movement => {
    const rows = map.movements.filter(row => row.source_node_id === movement.source_node_id && signalled.has(row.id));
    const { from, line } = waitingRoom(map, movement, rows, middle(rows.map(row => approach(row).at(-1))), inward);
    return line - from >= CAR_M ? [{ movement_id: movement.id, from_s_m: Math.round(from * 100) / 100, line_s_m: Math.round(line * 100) / 100 }] : [];
  });
}

// the middle of what the stop lines enclose
const middle = ends => [0, 1].map(k => (Math.min(...ends.map(p => p[k])) + Math.max(...ends.map(p => p[k]))) / 2);

// turn: to the side of the opposing traffic is positive.
function measures(map) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const left = map.import_metadata?.driving_side === "left" ? -1 : 1;
  const approach = movement => lanes.get(movement.incoming_lane_id).centerline_m;
  const inward = movement => heading(...approach(movement).slice(-2));
  const turn = movement => {
    const out = lanes.get(movement.outgoing_lane_id).centerline_m;
    return left * between(inward(movement), heading(out[0], out[1]));
  };
  return { turn, approach, inward };
}

/** map: the package map; plans: [{ cycle, phases: [{ group, start, end }] }] in ticks; off: source node ids without boxes.
 *  Returns rows of closed_loop.behaviour.left_wait.boxes. */
export function leftWaitBoxes(map, plans, { off = [] } = {}) {
  const movements = new Map(map.movements.map(movement => [movement.id, movement]));
  const { turn, approach, inward } = measures(map);
  const boxes = [];
  for (const { cycle, phases } of plans) {
    const own = phases.map(phase => ({ ...phase, rows: phase.group.movement_ids.map(id => movements.get(id)) })).filter(phase => phase.rows.length);
    if (!own.length) continue;
    const centre = middle(own.flatMap(phase => phase.rows.map(movement => approach(movement).at(-1))));
    for (const arrow of own) {
      if (off.includes(arrow.group.source_node_id)) continue;
      for (const movement of arrow.rows.filter(row => turn(row) > Math.PI / 4)) {
        // a lane of its own: everything that leaves it goes by this arrow
        if (map.movements.some(row => row.incoming_lane_id === movement.incoming_lane_id && !arrow.rows.includes(row))) continue;
        const same = row => Math.abs(between(inward(movement), inward(row))) < Math.PI / 6;
        const through = own.find(phase => phase !== arrow && phase.rows.some(row => same(row) && Math.abs(turn(row)) <= Math.PI / 4) &&
          (arrow.start - phase.end + cycle) % cycle <= CHANGE_TICKS);
        if (!through) continue;
        const { from, line } = waitingRoom(map, movement, own.flatMap(phase => phase.rows), centre, inward);
        if (line - from >= CAR_M) boxes.push({ movement_id: movement.id, through_signal_group_id: through.group.id,
          from_s_m: Math.round(from * 100) / 100, line_s_m: Math.round(line * 100) / 100 });
      }
    }
  }
  return boxes;
}
