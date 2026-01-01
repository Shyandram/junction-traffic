// UI-2 task 1: capability probe. Hand-written minimal packages, one per control type and per event type, for a 4-arm
// crossing with one lane in and one lane out per arm (right-hand traffic). The geometry here is deliberately crude (turn
// paths are quadratic curves, conflicts come from sampled-point distance); it only has to give the C++ core something
// legal to accept or reject. Lane width 3.5 m and the 2 m conflict distance are assumptions for the probe only.
//
//   node studio/builder/capability-probe.mjs --out DIR            write every probe package under DIR/<name>/
//   node studio/builder/capability-probe.mjs --out DIR --run     also run $JUNCTION_CORE_CLI on each (via the thermal wrapper
//                                                                          in $JUNCTION_LAB_WRAPPER, if set) and write DIR/summary.json
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const STEP_NS = 100_000_000;
const TICKS = 600; // 60 s
const LANE_W = 3.5;
const OFF = LANE_W / 2;
const ARM_LEN = 60;
const BOX = 6;
const ARMS = { E: 0, N: 90, W: 180, S: 270 };
const dir = name => { const a = ARMS[name] * Math.PI / 180; return [Math.round(Math.cos(a) * 1e9) / 1e9, Math.round(Math.sin(a) * 1e9) / 1e9]; };

function lanes() {
  const out = [];
  for (const arm of Object.keys(ARMS)) {
    const [dx, dy] = dir(arm);
    const inOff = [-dy * OFF, dx * OFF], outOff = [dy * OFF, -dx * OFF];
    out.push({ id: `in-${arm}`, centerline_m: [[dx * ARM_LEN + inOff[0], dy * ARM_LEN + inOff[1], 0], [dx * BOX + inOff[0], dy * BOX + inOff[1], 0]],
      successors: [], width_m: LANE_W, allowed_types: ["car", "motorcycle"] });
    out.push({ id: `out-${arm}`, centerline_m: [[dx * BOX + outOff[0], dy * BOX + outOff[1], 0], [dx * ARM_LEN + outOff[0], dy * ARM_LEN + outOff[1], 0]],
      successors: [], width_m: LANE_W, allowed_types: ["car", "motorcycle"] });
  }
  return out;
}

function turnPath(a, ha, b, hb) {
  const cross = ha[0] * hb[1] - ha[1] * hb[0];
  if (Math.abs(cross) < 1e-9) return [a, b];
  // control point: intersection of a + t*ha and b - s*hb
  const t = ((b[0] - a[0]) * hb[1] - (b[1] - a[1]) * hb[0]) / cross;
  const c = [a[0] + t * ha[0], a[1] + t * ha[1], 0];
  const pts = [];
  for (let i = 0; i <= 10; i++) {
    const u = i / 10;
    pts.push([0, 1, 2].map(k => (1 - u) ** 2 * a[k] + 2 * (1 - u) * u * c[k] + u * u * b[k]));
  }
  return pts;
}

function dense(path, step = 0.25) {
  const out = [];
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 0; k < n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  out.push(path.at(-1));
  return out;
}

function network({ speedLimit = {}, keep = () => true, conflicts: conflictsOn = true } = {}) {
  const laneList = lanes();
  const byId = new Map(laneList.map(l => [l.id, l]));
  const movements = [];
  for (const from of Object.keys(ARMS)) for (const to of Object.keys(ARMS)) {
    if (from === to) continue;
    const a = byId.get(`in-${from}`), b = byId.get(`out-${to}`);
    const [dx, dy] = dir(from);
    const ha = [-dx, -dy], hb = dir(to);
    const start = a.centerline_m.at(-1), end = b.centerline_m[0];
    const cross = ha[0] * hb[1] - ha[1] * hb[0], dot = ha[0] * hb[0] + ha[1] * hb[1];
    const turn = dot < -0.9 ? "uturn" : dot > 0.9 ? "through" : cross > 0 ? "left" : "right";
    const opposite = ARMS[from] === (ARMS[to] + 180) % 360;
    if (turn === "uturn" || (!opposite && turn === "through") || !keep(`${from}>${to}`)) continue;
    movements.push({ id: `mv:${from}>${to}`, incoming_lane_id: a.id, outgoing_lane_id: b.id,
      path_m: opposite ? [start, end] : turnPath(start, ha, end, hb), _turn: opposite ? "through" : turn, _from: from, _to: to,
      ...(speedLimit[`mv:${from}>${to}`] !== undefined && { speed_limit_mps: speedLimit[`mv:${from}>${to}`] }) });
    a.successors.push(b.id);
  }
  const samples = new Map(movements.map(m => [m.id, dense(m.path_m)]));
  for (const m of movements) {
    const conflicts = movements.filter(o => o !== m && o.incoming_lane_id !== m.incoming_lane_id).filter(o => {
      if (o.outgoing_lane_id === m.outgoing_lane_id) return true;
      return samples.get(m.id).some(p => samples.get(o.id).some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < 2));
    }).map(o => o.id);
    if (conflictsOn) m.conflict_movement_ids = conflicts;
  }
  const usedLanes = new Set(movements.flatMap(m => [m.incoming_lane_id, m.outgoing_lane_id]));
  laneList.splice(0, laneList.length, ...laneList.filter(l => usedLanes.has(l.id)));
  const stop_lines = Object.keys(ARMS).filter(arm => usedLanes.has(`in-${arm}`)).map(arm => {
    const lane = byId.get(`in-${arm}`);
    const [x, y, z] = lane.centerline_m.at(-1);
    const [dx, dy] = dir(arm);
    return { id: `stop:in-${arm}`, lane_id: lane.id, line_m: [[x + dy * LANE_W / 2, y - dx * LANE_W / 2, z], [x - dy * LANE_W / 2, y + dx * LANE_W / 2, z]] };
  });
  return { lanes: laneList, movements, stop_lines };
}

const clean = movements => movements.map(({ _turn, _from, _to, ...m }) => m);
const ids = (movements, test) => movements.filter(test).map(m => m.id);

function base(name, { arrivals, mapExtra = {}, closedLoop = {}, signals, sidecars = {}, actions, net = network(), signal_groups = [], duration = TICKS }) {
  // The core rejects a stop line nothing binds, so keep only the ones a signal group, stop control or junction rule uses.
  const used = new Set([...signal_groups.flatMap(g => g.stop_line_ids), ...(mapExtra.stop_controls ?? []).map(c => c.stop_line_id),
    ...(mapExtra.unsignalized_junctions ?? []).flatMap(j => j.approaches.flatMap(a => a.lane_ids.map(id => `stop:${id}`)))]);
  const map = { topology_version: "connected-3d-v1", lanes: net.lanes, movements: clean(net.movements),
    stop_lines: net.stop_lines.filter(line => used.has(line.id)), signal_groups, ...mapExtra };
  const manifest = { schema_version: "0.1", scenario_id: `probe/${name}`, site_id: "probe-crossing", coordinate_frame: { axes: "ENU", origin: null },
    step_ns: STEP_NS, duration_ticks: duration, closed_loop: { model: "lane-following-v1", ...closedLoop, ...(arrivals && { demand: "arrivals.json" }),
      ...(signals && { signals: "signals.json" }), ...Object.fromEntries(Object.keys(sidecars).map(k => [k, `${k}.json`])) },
    source: { dataset: "synthetic", recording_id: `capability-probe-${name}` }, map: "map.json" };
  const files = { "manifest.json": manifest, "map.json": map };
  if (arrivals) files["arrivals.json"] = arrivals;
  if (signals) files["signals.json"] = signals;
  for (const [key, value] of Object.entries(sidecars)) files[`${key}.json`] = value;
  if (actions) files["actions.jsonl"] = actions;
  return files;
}

const car = (id, from, to, tick, extra = {}) => ({ id, type: "car", tick, start_lane_id: `in-${from}`, end_lane_id: `out-${to}`, desired_mps: 8, ...extra });
const cycle = (group, from, until, total, source = "capability-probe") => ({ signal_group_id: group, cycle_ticks: total, green_from_tick: from, green_until_tick: until, source });
const approachGroups = (net, arms) => arms.map(arm => ({ id: `sg:${arm}`, stop_line_ids: [`stop:in-${arm}`],
  movement_ids: net.movements.filter(m => m._from === arm).map(m => m.id) }));
const ticksRows = n => Array.from({ length: n }, (_, i) => ({ target_tick: i + 1 }));

export const PROBES = {};
const add = (name, group, label, build, notes = "") => { PROBES[name] = { name, group, label, build, notes }; };

// ---- controls ---------------------------------------------------------------------------------------------------------
add("control-none", "control", "無管制", () => {
  const net = network({ keep: id => id === "W>E" || id === "S>N" });
  return base("control-none", { net, arrivals: [car("w", "W", "E", 1), car("s", "S", "N", 1)] });
}, "W 直行與 S 直行同時到達，路徑交叉，只有衝突清單，沒有任何管制");

add("control-none-no-conflicts", "control", "無管制（不寫衝突清單）", () => {
  const net = network({ keep: id => id === "W>E" || id === "S>N", conflicts: false });
  return base("control-none-no-conflicts", { net, arrivals: [car("w", "W", "E", 1), car("s", "S", "N", 1)] });
}, "同上但 conflict_movement_ids 全部省略；兩車路徑交叉卻沒有任何管制");

add("control-stop-alone", "control", "停（只有 S 一條動線，無衝突）", () => {
  const net = network({ keep: id => id === "S>N", conflicts: false });
  const stop_controls = net.movements.map(m => ({ id: `stop:${m.id}`, movement_id: m.id, stop_line_id: "stop:in-S", min_stop_s: 0.6 }));
  return base("control-stop-alone", { net, mapExtra: { stop_controls }, arrivals: [car("s", "S", "N", 1)] });
}, "單一動線，確認停止管制本身：是否停在停止線、停 0.6 s 以上、再起步","");

add("control-yield", "control", "讓（yield_rules）", () => {
  const net = network({ keep: id => id === "W>E" || id === "S>N" });
  const minor = net.movements.filter(m => m._from === "S");
  const major = ids(net.movements, m => m._from === "W" || m._from === "E");
  const map = { yield_rules: minor.map(m => ({ id: `yield:${m.id}`, movement_id: m.id, priority_movement_ids: major, min_gap_s: 3, priority_lookahead_m: 30 })) };
  return base("control-yield", { net, mapExtra: map, arrivals: [car("w", "W", "E", 1), car("s", "S", "N", 1)] });
}, "S 讓 W、E；兩車同時到達");

add("control-priority", "control", "優先道路（tw_article_102 無號誌路口規則）", () => {
  const net = network();
  const map = { unsignalized_junctions: [{ id: "junction-tw", rule: "tw_article_102", priority_lookahead_m: 35, min_gap_s: 3,
    approaches: [{ lane_ids: ["in-W"], road_priority: "major" }, { lane_ids: ["in-E"], road_priority: "major" },
      { lane_ids: ["in-N"], road_priority: "minor" }, { lane_ids: ["in-S"], road_priority: "minor" }],
    movements: net.movements.map(m => ({ movement_id: m.id, turn: m._turn })) }] };
  return base("control-priority", { net, mapExtra: map, arrivals: [car("w", "W", "E", 1), car("s", "S", "N", 1)] });
}, "幹道 W、E 對支道 N、S；兩車同時到達");

add("control-stop", "control", "停（stop_controls）", () => {
  const net = network({ keep: id => id === "W>E" || id === "S>N" });
  const stop_controls = net.movements.filter(m => m._from === "S").map(m => ({ id: `stop:${m.id}`, movement_id: m.id, stop_line_id: "stop:in-S", min_stop_s: 0.6 }));
  return base("control-stop", { net, mapExtra: { stop_controls }, arrivals: [car("s", "S", "N", 1), car("w", "W", "E", 1)] });
}, "S 進口設停，W 直行同時到達，只有停止管制沒有讓行規則");

add("control-stop-yield", "control", "停＋讓", () => {
  const net = network({ keep: id => id === "W>E" || id === "S>N" });
  const minor = net.movements.filter(m => m._from === "S");
  const major = ids(net.movements, m => m._from === "W" || m._from === "E");
  const stop_controls = minor.map(m => ({ id: `stop:${m.id}`, movement_id: m.id, stop_line_id: "stop:in-S", min_stop_s: 0.6 }));
  const yield_rules = minor.map(m => ({ id: `yield:${m.id}`, movement_id: m.id, priority_movement_ids: major, min_gap_s: 3, priority_lookahead_m: 30 }));
  return base("control-stop-yield", { net, mapExtra: { stop_controls, yield_rules }, arrivals: [car("s", "S", "N", 1), car("w", "W", "E", 1)] });
}, "S 進口停，並讓 W、E");

add("control-all-way-stop", "control", "四向停（all_way_stops）", () => {
  const net = network();
  const stop_controls = net.movements.map(m => ({ id: `stop:${m.id}`, movement_id: m.id, stop_line_id: `stop:${m.incoming_lane_id}`, min_stop_s: 0.6 }));
  const all_way_stops = [{ id: "awsc", movement_ids: net.movements.map(m => m.id) }];
  return base("control-all-way-stop", { net, mapExtra: { stop_controls, all_way_stops },
    arrivals: [car("w", "W", "E", 1), car("s", "S", "N", 1), car("e", "E", "W", 1), car("n", "N", "S", 1)] });
}, "四向各一車同時到達");

add("control-signal", "control", "號誌（red-green-cycle-v1）", () => {
  const net = network();
  const signal_groups = [...approachGroups(net, ["W", "E"]).map(g => ({ ...g, id: `sg:${g.id.slice(3)}` })), ...approachGroups(net, ["N", "S"])];
  // W,E green in [0,200) of a 400 tick cycle; N,S green in [220,380)
  const signals = { format: "red-green-cycle-v1", groups: [cycle("sg:W", 100, 200, 400), cycle("sg:E", 100, 200, 400), cycle("sg:N", 300, 380, 400), cycle("sg:S", 300, 380, 400)] };
  return base("control-signal", { net, signal_groups, signals, arrivals: [car("w", "W", "E", 1), car("s", "S", "N", 1), car("w2", "W", "E", 150)] });
}, "W 在紅燈到達（第 100 刻轉綠）、S 在紅燈到達（第 300 刻轉綠）");

add("control-signal-intervals", "control", "號誌（逐段時間表 red/yellow/green）", () => {
  const net = network();
  const signal_groups = approachGroups(net, ["W", "E", "N", "S"]);
  const rows = [];
  const phase = (g, red1, green, yellow, red2) => { rows.push({ signal_group_id: g, tick: 0, until_tick: red1, state: "red", source: "capability-probe" },
    { signal_group_id: g, tick: red1, until_tick: red1 + green, state: "green", source: "capability-probe" },
    { signal_group_id: g, tick: red1 + green, until_tick: red1 + green + yellow, state: "yellow", source: "capability-probe" },
    { signal_group_id: g, tick: red1 + green + yellow, until_tick: TICKS + 1, state: "red", source: "capability-probe" }); };
  for (const g of ["sg:W", "sg:E"]) phase(g, 100, 100, 30, 0);
  for (const g of ["sg:N", "sg:S"]) phase(g, 250, 100, 30, 0);
  return base("control-signal-intervals", { net, signal_groups, signals: rows, arrivals: [car("w", "W", "E", 1), car("s", "S", "N", 1)] });
}, "同上，改用逐段時間表，含黃燈");

add("control-rtor", "control", "紅燈右轉（right_turn_on_red）", () => {
  const net = network({ keep: id => id.startsWith("S>") || id.startsWith("W>") || id.startsWith("E>") || id.startsWith("N>") });
  const signal_groups = approachGroups(net, ["W", "E", "N", "S"]).map(g => ({ ...g, red_display: "circular" }));
  const signals = { format: "red-green-cycle-v1", groups: [cycle("sg:W", 400, 500, 600), cycle("sg:E", 400, 500, 600), cycle("sg:N", 400, 500, 600), cycle("sg:S", 400, 500, 600)] };
  const right = net.movements.find(m => m._from === "S" && m._turn === "right");
  const right_turn_on_red = [{ id: "rtor:S", movement_id: right.id, min_gap_s: 3, priority_lookahead_m: 30,
    priority_movement_ids: right.conflict_movement_ids }];
  return base("control-rtor", { net, signal_groups, signals, mapExtra: { right_turn_on_red }, arrivals: [car("s", "S", right._to, 1)] });
}, "全紅，S 右轉車到達；有 right_turn_on_red 規則時是否停後再右轉");

add("control-rtor-baseline", "control", "紅燈右轉對照（無規則）", () => {
  const net = network();
  const signal_groups = approachGroups(net, ["W", "E", "N", "S"]).map(g => ({ ...g, red_display: "circular" }));
  const signals = { format: "red-green-cycle-v1", groups: [cycle("sg:W", 400, 500, 600), cycle("sg:E", 400, 500, 600), cycle("sg:N", 400, 500, 600), cycle("sg:S", 400, 500, 600)] };
  return base("control-rtor-baseline", { net, signal_groups, signals, arrivals: [car("s", "S", "W", 1)] });
}, "同上但沒有規則，車應該停在紅燈直到轉綠");

// ---- events -----------------------------------------------------------------------------------------------------------
add("event-closure", "event", "封道（closures.json）", () => {
  const net = network({ keep: id => id === "W>E", conflicts: false });
  return base("event-closure", { net, arrivals: [car("w", "W", "E", 20)],
    sidecars: { closures: [{ lane_id: "in-W", tick: 10, until_tick: 300 }] } });
}, "in-W 在第 10 至 300 刻封閉；W 車第 20 刻要進場");

add("event-closure-downstream", "event", "封道（下游車道）", () => {
  const net = network({ keep: id => id === "W>E", conflicts: false });
  return base("event-closure-downstream", { net, arrivals: [car("w", "W", "E", 1)],
    sidecars: { closures: [{ lane_id: "out-E", tick: 5, until_tick: 300 }] } });
}, "out-E 在第 5 至 300 刻封閉；W 直行車能否在路口前等候而不是衝進去");

add("event-breakdown-physics", "event", "故障車（外部物理 disabled）", () => {
  const net = network({ keep: id => id === "W>E", conflicts: false });
  const lane = net.lanes.find(l => l.id === "in-W");
  const x = -30, y = lane.centerline_m[0][1];
  const rows = ticksRows(TICKS);
  rows[4].arrivals = [{ id: "broken", type: "car", start_lane_id: "in-W", end_lane_id: "out-E", desired_mps: 8, entry_front_s_m: 30, entry_speed_mps: 0 }];
  // the core takes a vehicle into the external physics feed as "moving" first, then "disabled" (the order site-crash.mjs uses)
  // and sends "disabled" once, on the tick the body settles; afterwards the core keeps it as a stopped obstacle
  for (let i = 5; i < 10; i++) rows[i].physics = { moving: [{ agent_id: "broken", position_m: [x, y, 0], yaw_rad: 0, velocity_mps: [0, 0, 0] }] };
  rows[10].physics = { disabled: [{ agent_id: "broken", position_m: [x, y, 0], yaw_rad: 0, damage: { disabled: true } }] };
  rows[9].arrivals = [{ id: "follower", type: "car", start_lane_id: "in-W", end_lane_id: "out-E", desired_mps: 8, entry_front_s_m: 5, entry_speed_mps: 8 }];
  return base("event-breakdown-physics", { net, closedLoop: { external_flow: true, boundary_exchange: "synchronous-v1" }, actions: rows });
}, "第 5 刻在 in-W 放一輛停止的車，先 moving 五刻再宣告 disabled，之後第 10 刻放一輛跟車");

add("event-breakdown-roadside", "event", "故障車（map.roadside_stops obstruction）", () => {
  const net = network({ keep: id => id === "W>E", conflicts: false });
  return base("event-breakdown-roadside", { net, arrivals: [car("w", "W", "E", 1)],
    mapExtra: { roadside_stops: [{ id: "stalled", type: "car", kind: "obstruction", lane_id: "in-W", s_m: 30, lateral_offset_m: 0 }] } });
}, "在 in-W 上放一輛靜止障礙車（lateral_offset 0），後面一輛車來");

add("event-road-incident", "event", "事故封閉（物理輸入 road_incidents closed）", () => {
  const net = network({ keep: id => id === "W>E", conflicts: false });
  const rows = ticksRows(TICKS);
  rows[0].arrivals = [{ id: "w", type: "car", start_lane_id: "in-W", end_lane_id: "out-E", desired_mps: 8, entry_front_s_m: 5, entry_speed_mps: 8 }];
  rows[49].physics = { road_incidents: [{ id: "incident", kind: "obstruction", lane_ids: ["in-W"], effect: "closed" }] };
  rows[299].physics = { cleared_road_incidents: ["incident"] };
  return base("event-road-incident", { net, closedLoop: { external_flow: true, boundary_exchange: "synchronous-v1" }, actions: rows,
    }); // external flow: arrivals come through actions
}, "第 50 刻 in-W 事故封閉、第 300 刻解除；跟車在封閉時是否等候");

add("event-pedestrian", "event", "行人（crosswalks + pedestrians.json）", () => {
  const net = network({ keep: id => id === "W>E", conflicts: false });
  const crosswalks = [{ id: "cw-W", path_m: [[-30, -6, 0], [-30, 6, 0]], conflict_movement_ids: ids(net.movements, m => m._from === "W") }];
  return base("event-pedestrian", { net, mapExtra: { crosswalks }, arrivals: [car("w", "W", "E", 1)],
    sidecars: { pedestrians: [{ id: "ped", crosswalk_id: "cw-W", tick: 20, speed_mps: 1.4, direction: 1 }] } });
}, "行人在第 20 刻自 y=-6 走向 y=+6，穿過 in-W 的 x=-30");

add("event-pedestrian-baseline", "event", "行人對照（無行人）", () => {
  const net = network({ keep: id => id === "W>E", conflicts: false });
  const crosswalks = [{ id: "cw-W", path_m: [[-30, -6, 0], [-30, 6, 0]], conflict_movement_ids: ids(net.movements, m => m._from === "W") }];
  return base("event-pedestrian-baseline", { net, mapExtra: { crosswalks }, arrivals: [car("w", "W", "E", 1)] });
}, "同上但沒有行人");

const stoppingCase = (name, weather) => () => {
  const net = network({ keep: id => id === "W>E", conflicts: false });
  const signal_groups = approachGroups(net, ["W"]);
  const signals = { format: "red-green-cycle-v1", groups: [cycle("sg:W", 500, 600, 700)] };
  return base(name, { net, signal_groups, signals, arrivals: [car("w", "W", "E", 1, { desired_mps: 12 })], ...(weather && { sidecars: { weather } }) });
};
add("event-weather-baseline", "event", "天氣對照（晴）", stoppingCase("event-weather-baseline"), "W 車以 12 m/s 接近紅燈停止線，量停止距離與剎車強度");
add("event-weather-rain", "event", "天氣（雨：ambient grip 0.5、能見度 80 m）", stoppingCase("event-weather-rain",
  { ambient: { condition: "rain", rain_mm_h: 30, grip_scale: 0.5, visibility_m: 80 } }), "同上但加雨");

// ---- curvature --------------------------------------------------------------------------------------------------------
add("curvature-free", "curvature", "轉彎速度（無 speed_limit_mps）", () => {
  const net = network({ keep: id => id === "W>S", conflicts: false });
  return base("curvature-free", { net, arrivals: [car("w", "W", "S", 1, { desired_mps: 12 })] });
}, "W 右轉（半徑約 4 m），期望速度 12 m/s，看車速是否依曲率下降");

add("curvature-limited", "curvature", "轉彎速度（movement 設 speed_limit_mps 3）", () => {
  const net = network({ speedLimit: { "mv:W>S": 3 }, keep: id => id === "W>S", conflicts: false });
  return base("curvature-limited", { net, arrivals: [car("w", "W", "S", 1, { desired_mps: 12 })] });
}, "同上，右轉動線標 3 m/s，確認欄位真的限制車速");

// ---- output -----------------------------------------------------------------------------------------------------------
export function buildProbe(name) {
  const probe = PROBES[name];
  if (!probe) throw new Error(`Unknown probe ${name}`);
  return probe.build();
}

export function writeProbe(directory, name) {
  const files = buildProbe(name);
  const target = join(resolve(directory), name);
  mkdirSync(target, { recursive: true });
  for (const [file, value] of Object.entries(files)) {
    const text = file.endsWith(".jsonl") ? value.map(row => JSON.stringify(row)).join("\n") + "\n" : `${JSON.stringify(value, null, 2)}\n`;
    writeFileSync(join(target, file), text);
  }
  return target;
}

export function packageSha256(directory) {
  const hash = createHash("sha256");
  for (const file of readdirSync(directory).sort()) {
    if (file.endsWith(".jsonl") && file !== "actions.jsonl") continue;
    hash.update(file).update("\0").update(readFileSync(join(directory, file))).update("\0");
  }
  return hash.digest("hex");
}

export function summarizeReplay(path) {
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
  const agents = new Map();
  const events = {};
  let ticks = 0;
  for (const row of lines) {
    if (row.type !== "frame") continue;
    ticks = Math.max(ticks, row.observation.tick);
    for (const e of row.events ?? []) events[e.type] = (events[e.type] ?? 0) + 1;
    for (const a of row.observation.agents) {
      const speed = Math.hypot(...a.velocity_mps);
      const entry = agents.get(a.id) ?? { first_tick: row.observation.tick, last_tick: row.observation.tick, max_speed: 0, stopped_ticks: 0, lanes: [], waits: {}, min_speed_after_start: Infinity, trace: [] };
      entry.last_tick = row.observation.tick;
      entry.max_speed = Math.max(entry.max_speed, speed);
      if (speed < 0.05) entry.stopped_ticks++;
      if (entry.lanes.at(-1) !== a.lane_id) entry.lanes.push(a.lane_id);
      if (a.wait_reason) entry.waits[a.wait_reason] = (entry.waits[a.wait_reason] ?? 0) + 1;
      if (row.observation.tick % 20 === 0) entry.trace.push([row.observation.tick, a.lane_id, Math.round(speed * 100) / 100, a.position_m.slice(0, 2).map(v => Math.round(v * 10) / 10)]);
      entry.position_last = a.position_m;
      agents.set(a.id, entry);
    }
  }
  const last = lines.at(-1);
  return { frames: lines.length - 1, ticks, end_reason: last?.end_reason ?? null, events,
    agents: Object.fromEntries([...agents].map(([id, a]) => [id, { ...a, max_speed: Math.round(a.max_speed * 100) / 100 }])) };
}

function run(directory, name, outDir) {
  const cli = process.env.JUNCTION_CORE_CLI;
  if (!cli) throw new Error("JUNCTION_CORE_CLI is not set");
  const target = join(resolve(directory), name);
  const replay = join(resolve(outDir), `${name}.jsonl`), err = join(resolve(outDir), `${name}.stderr`);
  const hasActions = readdirSync(target).includes("actions.jsonl");
  const command = `${JSON.stringify(cli)} ${JSON.stringify(target)}${hasActions ? ` --actions ${JSON.stringify(join(target, "actions.jsonl"))}` : ""} > ${JSON.stringify(replay)} 2> ${JSON.stringify(err)}`;
  const wrapper = process.env.JUNCTION_LAB_WRAPPER ? process.env.JUNCTION_LAB_WRAPPER.split(" ") : [];
  let code = 0;
  try {
    execFileSync(wrapper[0] ?? "bash", wrapper.length ? [...wrapper.slice(1), "bash", "-c", command] : ["-c", command], { stdio: "ignore" });
  } catch (error) { code = error.status ?? 1; }
  return { code, replay, err };
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { out: { type: "string" }, run: { type: "boolean", default: false }, only: { type: "string" } } });
  if (!values.out) throw new Error("--out DIR is required");
  const names = values.only ? values.only.split(",") : Object.keys(PROBES);
  const summary = {};
  for (const name of names) {
    const target = writeProbe(values.out, name);
    const row = { group: PROBES[name].group, label: PROBES[name].label, notes: PROBES[name].notes, package_sha256: packageSha256(target) };
    if (values.run) {
      const { code, replay, err } = run(values.out, name, values.out);
      row.exit_code = code;
      row.stderr = readFileSync(err, "utf8").trim().slice(0, 400);
      if (code === 0) {
        row.replay_sha256 = createHash("sha256").update(readFileSync(replay)).digest("hex");
        row.replay = summarizeReplay(replay);
      }
    }
    summary[name] = row;
  }
  if (values.run) writeFileSync(join(resolve(values.out), "summary.json"), JSON.stringify(summary, null, 1));
  console.log(JSON.stringify(Object.fromEntries(Object.entries(summary).map(([k, v]) => [k, { exit: v.exit_code, sha: v.package_sha256.slice(0, 12), err: v.stderr }])), null, 1));
}
