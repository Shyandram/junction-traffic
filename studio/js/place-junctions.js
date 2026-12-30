// The junctions of an imported place, read from the replay's own map, and what their floating card says. Display only: nothing here
// changes a run. Where the package or the map does not say, the card says so or says that the value is assumed.

const SIDES = ["東", "北", "西", "南"];
const MERGE_M = 18; // control points of one crossing that the map draws as separate nodes
const GROUP_STATE = { green: "綠燈", permissive_green: "綠燈（讓直行）", yellow: "黃燈", red: "紅燈", red_yellow: "紅黃燈",
  flashing_red: "閃紅燈", flashing_yellow: "閃黃燈", off: "熄燈", unknown: "燈色不明" };

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mean = points => [0, 1, 2].map(axis => points.reduce((sum, point) => sum + (point[axis] ?? 0), 0) / points.length);
const push = (map, key, ...values) => (map.get(key) ?? map.set(key, []).get(key)).push(...values);
const segmentOf = lane => lane.source_segment_id ?? lane.id;

// The side of the junction an approach comes from: the opposite of where its last stretch is heading. Four sides, or eight.
const EIGHT = ["東", "東北", "北", "西北", "西", "西南", "南", "東南"];
function sideOf(lane, names = SIDES) {
  const line = lane.centerline_m, b = line.at(-1), a = line.at(-2) ?? line[0];
  const from = Math.atan2(a[1] - b[1], a[0] - b[0]);
  const count = names.length;
  return names[((Math.round(from / (2 * Math.PI / count)) % count) + count) % count];
}

// The title of a junction: the roads that meet there, else its number.
export function junctionTitle(junction) {
  // 「松江路公車專用道」 is part of 「松江路」: a name that only extends another adds nothing to the title.
  const all = [...new Set(junction.approaches.map(row => row.name).filter(Boolean))];
  const names = all.filter(name => !all.some(other => other !== name && name.startsWith(other))).slice(0, 3);
  if (!names.length) return `路口 ${junction.id}`;
  const text = names.join("／");
  return /[路街道段巷弄]$/u.test(text) ? `${text}口` : `${text} 路口`;
}

// The approach names of one card. Where two would read the same, the unnamed one takes the direction to 45 degrees, and numbers
// are the last resort.
function approachLabels(approaches) {
  const plain = row => `${row.side}側進口${row.name ? ` ${row.name}` : ""}`;
  const count = list => list.reduce((map, label) => map.set(label, (map.get(label) ?? 0) + 1), new Map());
  const first = approaches.map(plain), seen = count(first);
  const second = approaches.map((row, index) => (seen.get(first[index]) > 1 ? `${row.side8}側進口${row.name ? ` ${row.name}` : ""}` : first[index]));
  const again = count(second), used = new Map();
  return second.map(label => {
    if (again.get(label) < 2) return label;
    used.set(label, (used.get(label) ?? 0) + 1);
    return `${label}（${used.get(label)}）`;
  });
}

export function placeJunctions(map) {
  const lanes = new Map((map?.lanes ?? []).filter(lane => lane.centerline_m?.length >= 2).map(lane => [lane.id, lane]));
  const movements = (map?.movements ?? []).filter(row => lanes.has(row.incoming_lane_id) && lanes.has(row.outgoing_lane_id));
  const parent = new Map();
  const find = key => {
    while (parent.has(key)) key = parent.get(key);
    return key;
  };
  const union = (a, b) => { const x = find(a), y = find(b); if (x !== y) parent.set(x, y); };
  const node = movement => `node ${movement.source_node_id ?? movement.id}`;
  const byLane = new Map();
  for (const movement of movements) {
    for (const key of [`in ${movement.incoming_lane_id}`, `out ${movement.outgoing_lane_id}`]) {
      if (byLane.has(key)) union(node(movement), byLane.get(key)); else byLane.set(key, node(movement));
    }
  }
  // Nodes the importer found to be one crossing but kept apart for their lane ends (site-signal-clusters.mjs): one card.
  const nodes = new Set(movements.map(node));
  for (const row of map?.import_metadata?.diagnostics ?? []) {
    if (row.code !== "signal_cluster_not_merged") continue;
    const own = (row.node_ids ?? []).map(id => `node ${id}`).filter(key => nodes.has(key));
    for (const key of own.slice(1)) union(own[0], key);
  }
  const byMovement = new Map(movements.map(movement => [movement.id, movement]));
  const groups = map?.signal_groups ?? [];
  const clusters = new Map();
  for (const movement of movements) push(clusters, find(node(movement)), movement);
  // A crossing has three road pieces or more, or it has a signal; a place where a way is only split in two is no junction.
  const signalledMovements = new Set(groups.flatMap(group => group.movement_ids ?? []));
  const found = [];
  for (const rows of clusters.values()) {
    const arms = new Set(rows.flatMap(row => [segmentOf(lanes.get(row.incoming_lane_id)), segmentOf(lanes.get(row.outgoing_lane_id))]));
    const signalized = rows.some(row => signalledMovements.has(row.id));
    if (arms.size < 3 && !signalized) continue;
    const ends = rows.flatMap(row => [lanes.get(row.incoming_lane_id).centerline_m.at(-1), lanes.get(row.outgoing_lane_id).centerline_m[0]]);
    found.push({ rows, signalized, center: mean(ends) });
  }
  const merged = [];
  for (const item of found) {
    const near = merged.find(other => other.signalized === item.signalized && distance(other.center, item.center) < MERGE_M);
    if (!near) { merged.push(item); continue; }
    near.center = mean([near.center, item.center]);
    near.rows.push(...item.rows);
  }
  const stops = new Set((map?.stop_controls ?? []).map(row => row.movement_id));
  for (const row of map?.all_way_stops ?? []) for (const id of row.movement_ids ?? []) stops.add(id);
  const yields = new Set((map?.yield_rules ?? []).map(row => row.movement_id));
  // Where nothing is signed the importer assumes a right of way from the road classes (unsignalized_junctions).
  const ranked = new Map();
  for (const row of map?.unsignalized_junctions ?? []) {
    const ranks = (row.approaches ?? []).map(approach => approach.road_rank);
    const top = Math.max(...ranks), equal = ranks.every(rank => rank === top);
    for (const approach of row.approaches ?? []) {
      for (const id of approach.lane_ids ?? []) ranked.set(id, equal ? "同級道路依路權規則" : approach.road_rank === top ? "幹道優先" : "支道讓幹道");
    }
  }
  return merged.map((item, index) => {
    const inside = new Set(item.rows.map(row => row.outgoing_lane_id));
    const byApproach = new Map();
    // A lane that only leads from one part of the junction to the next is not a way into it.
    for (const movement of item.rows) {
      const lane = lanes.get(movement.incoming_lane_id);
      if (inside.has(lane.id)) continue;
      push(byApproach, `${segmentOf(lane)} ${lane.source_direction ?? ""}`, movement);
    }
    // Pieces of one named road that come from the same side are one approach (a turn pocket, a second carriageway piece).
    const byRoad = new Map();
    for (const [key, rows] of byApproach) {
      const lane = lanes.get(rows[0].incoming_lane_id);
      push(byRoad, lane.source_name ? `${lane.source_name} ${sideOf(lane)}` : key, ...rows);
    }
    const approaches = [...byRoad.values()].map(rows => {
      const laneIds = [...new Set(rows.map(row => row.incoming_lane_id))];
      const ids = new Set(rows.map(row => row.id));
      const stopLines = (map?.stop_lines ?? []).filter(line => laneIds.includes(line.lane_id)).map(line => line.id);
      const own = groups.filter(group => (group.movement_ids ?? []).some(id => ids.has(id)) ||
        (group.stop_line_ids ?? []).some(id => stopLines.includes(id)));
      const lane = lanes.get(laneIds[0]);
      const control = own.length ? "號誌" : rows.some(row => stops.has(row.id)) ? "停車再開" : rows.some(row => yields.has(row.id)) ? "讓路" :
        laneIds.map(id => ranked.get(id)).find(Boolean) ?? "無標誌";
      return { side: sideOf(lane), side8: sideOf(lane, EIGHT), name: laneIds.map(id => lanes.get(id).source_name).find(Boolean) ?? null, laneIds, control,
        stopLineIds: stopLines, groupIds: own.map(group => group.id) };
    }).sort((a, b) => SIDES.indexOf(a.side) - SIDES.indexOf(b.side));
    const nodes = new Set(item.rows.map(row => byMovement.get(row.id)?.source_node_id));
    const incoming = new Set(item.rows.map(row => row.incoming_lane_id));
    return { id: `J${index + 1}`, center: item.center, signalized: item.signalized, approaches, nodeIds: [...nodes],
      links: [...inside].filter(id => incoming.has(id)), paths: item.rows.map(row => ({ id: row.id, from: row.incoming_lane_id, to: row.outgoing_lane_id, path: row.path_m ?? [] })) };
  }).filter(junction => junction.approaches.length);
}

// Seconds of each state in the fixed-time programme of every group, from a package's signal document: the cyclic plan
// (red-green-cycle-v1 and -v2) or interval rows. A group whose rows do not show a full period twice has no known cycle.
export function signalPlan(document, stepS) {
  const seconds = ticks => Math.round(ticks * stepS * 10) / 10;
  const plan = {};
  if (Array.isArray(document?.groups)) {
    for (const row of document.groups) {
      const green = row.green_until_tick - row.green_from_tick, yellow = row.yellow_ticks ?? 0;
      plan[row.signal_group_id] = { cycle_s: seconds(row.cycle_ticks), green_s: seconds(green), yellow_s: seconds(yellow),
        red_s: seconds(row.cycle_ticks - green - yellow), source: row.source };
    }
    return plan;
  }
  if (!Array.isArray(document)) return plan;
  const groups = new Map();
  for (const row of document) push(groups, row.signal_group_id, row);
  for (const [id, rows] of groups) {
    rows.sort((a, b) => a.tick - b.tick);
    const starts = rows.flatMap((row, index) => row.state === "green" && index > 0 && rows[index - 1].state !== "green" ? [index] : []);
    if (starts.length < 2) continue;
    const [from, until] = starts.slice(-2);
    const lasting = state => rows.slice(from, until).filter(row => row.state === state).reduce((sum, row) => sum + row.until_tick - row.tick, 0);
    const cycle = rows[until].tick - rows[from].tick;
    const green = lasting("green"), yellow = lasting("yellow");
    plan[id] = { cycle_s: seconds(cycle), green_s: seconds(green), yellow_s: seconds(yellow), red_s: seconds(cycle - green - yellow),
      source: rows[from].source };
  }
  return plan;
}

// Where the timing comes from. Only a source named published-* is a real plan; every other name is the importer's assumption.
export function timingBasis(sources) {
  const parts = [...new Set(sources.filter(Boolean).flatMap(source => String(source).split("+")))];
  const published = parts.filter(part => part.startsWith("published-"));
  const assumed = !published.length || published.length < parts.length;
  // A plan of splits (site-signal-published.mjs) has no yellow and no all-red of its own.
  const splits = !assumed && published.every(part => part.endsWith("-splits"));
  const note = splits ? "週期與時相比例取自警察公開的資料（平日該小時的中位數）；黃燈與全紅秒數是推定的。" :
    !assumed ? "時相取自政府公開的時制計畫（平日；不含時差與行人閃燈）。" : published.length ?
    "部分時相取自政府公開的時制計畫，其餘是匯入時推定的，不是現地號誌資料。" : "時相是匯入時推定的，不是現地號誌資料。";
  return { assumed, note };
}

// What the floating card shows: rows of [name, value] and notes. `focus` is the signal group (or lane) that was clicked; `heads` are
// the scene's signal heads.
export function junctionCard(junction, { plan = null, signals = {}, focus = null, closed = [], heads = [] } = {}) {
  const planned = junction.approaches.flatMap(row => row.groupIds).map(id => plan?.[id]).filter(Boolean);
  const basis = planned.length ? timingBasis(planned.map(row => row.source)) : null;
  const mark = basis?.assumed ? "（推定）" : "";
  const controls = [...new Set(junction.approaches.map(row => row.control))];
  const signed = controls.some(value => value === "停車再開" || value === "讓路");
  const rows = [["控制", junction.signalized ? "號誌" : signed ? "優先標誌" : controls.every(value => value === "無標誌") ? "無標誌" : "依道路等級讓行"]];
  if (junction.signalized) {
    const cycles = [...new Set(planned.map(row => row.cycle_s))];
    rows[0][1] += cycles.length ? `・週期 ${cycles.join("／")} 秒${mark}` : "・時制未提供";
  }
  const labels = approachLabels(junction.approaches);
  for (const [index, approach] of junction.approaches.entries()) {
    const picked = approach.groupIds.includes(focus) || approach.laneIds.includes(focus);
    const shut = approach.laneIds.filter(id => closed.includes(id)).length;
    const name = `${picked ? "▶ " : ""}${labels[index]}${shut ? `（封閉 ${shut} 道）` : ""}`;
    if (!approach.groupIds.length) {
      rows.push([name, junction.signalized ? "不受號誌管制" : `${approach.control}${approach.control === "無標誌" ? "" : "（圖資推定）"}`]);
      continue;
    }
    // Two stages can serve one approach (a protected left turn): each is listed with its own state.
    rows.push([name, approach.groupIds.map(id => {
      const state = signals[id]?.state, row = plan?.[id];
      const now = GROUP_STATE[state] ?? state ?? "燈色不明";
      return row ? `${now}・綠 ${row.green_s}／黃 ${row.yellow_s}／紅 ${row.red_s} 秒` : now;
    }).join("；")]);
  }
  const notes = [];
  if (basis) notes.push(basis.note);
  else if (junction.signalized) notes.push("這份重播沒有附時制資料，只顯示當下燈色。");
  if (!junction.signalized) notes.push("讓行方式依圖資的標誌與道路等級推定。");
  const own = new Set(junction.approaches.flatMap(row => row.groupIds));
  if (heads.some(({ derived }) => derived && [...derived.blocks, ...derived.beside].some(id => own.has(id)))) {
    notes.push("行人號誌只供顯示，燈色由車輛號誌推定，不是現地時相。");
  }
  return { rows, notes };
}

const ON_PATH_M = 3; // a body centre this near a path through the junction is on it

// The junction a vehicle is inside: on one of its link lanes or on one of its paths (not on an approach to it).
export function junctionOfAgent(junctions, agent) {
  const point = agent?.position_m;
  return junctions.find(junction => junction.links.includes(agent.lane_id) || junction.paths.some(row => row.id === agent.movement_id
    || row.from === agent.from_lane_id && row.to === agent.to_lane_id
    || !agent.lane_id && point && row.path.some((b, i) => i && toSegment(point, row.path[i - 1], b) <= ON_PATH_M))) ?? null;
}

function toSegment(point, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy;
  const t = length ? Math.min(1, Math.max(0, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length)) : 0;
  return Math.hypot(point[0] - a[0] - dx * t, point[1] - a[1] - dy * t);
}

// 「松江路 北向 第 2 車道」: the road, the way traffic on it heads, and the lane counted from the kerb (the right where traffic keeps
// right, the left where it keeps left) among the lanes of the same road piece and direction. Null where the road has no name.
export function laneName(map, laneId) {
  const lane = map?.lanes?.find(row => row.id === laneId);
  const line = lane?.centerline_m;
  if (!lane?.source_name || !(line?.length >= 2)) return null;
  const at = Math.floor((line.length - 1) / 2), a = line[at], b = line[at + 1];
  const heading = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const middle = points => points.length === 2 ? [(points[0][0] + points[1][0]) / 2, (points[0][1] + points[1][1]) / 2] : points[Math.floor(points.length / 2)];
  const rightOf = row => { const p = middle(row.centerline_m); return p[0] * Math.sin(heading) - p[1] * Math.cos(heading); };
  const siblings = map.lanes.filter(row => row.centerline_m?.length >= 2 && segmentOf(row) === segmentOf(lane) && row.source_direction === lane.source_direction);
  const left = map.import_metadata?.driving_side === "left";
  const own = rightOf(lane);
  const number = 1 + siblings.filter(row => row !== lane && (left ? rightOf(row) < own : rightOf(row) > own)).length;
  const direction = EIGHT[((Math.round(heading / (Math.PI / 4)) % 8) + 8) % 8];
  return `${lane.source_name} ${direction}向 第 ${number} 車道`;
}
