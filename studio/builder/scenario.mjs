// User scenario file, junction-user-scenario-v1: what a person draws (nodes, roads, junction controls, demand, ego, events)
// before the compiler (compile.mjs) turns it into the package the C++ core reads. This module only checks shape and fills
// defaults; reachability, geometry and signal checks live in report.mjs because they need the compiled network.
//
//   nodes     [{ id, x, y, z?, kind? }]                       metres, local east/north plane, z defaults to 0
//   roads     [{ id, from, to, via?, lanes:{forward,backward}, lane_width_m?, speed_limit_mps?, allowed_types?, turns? }]
//             forward is from -> to. Lane index 0 is the one next to the road centre line (the median side, on the left of travel).
//             turns: { forward:[["left","through"],["through","right"]], backward:[...] } by lane index; default: lane 0 left+through,
//             last lane through+right, a single lane all three.
//   junctions [{ node, control:{type, major_roads|yield_roads|stop_roads}, corner_radius_m?, corner_radii?, signal?, right_on_red? }]
//   demand    { seed, arrival:"poisson"|"fixed", min_headway_s?, entries:[{ id, node, vehicles_per_hour, mix?, destinations?, profile?, desired_mps? }] }
//   ego       { id?, type?, road, direction, lane_index, s_m, speed_mps, destination, desired_mps?, script? }
//   events    [{ id, kind: breakdown | closure | pedestrian | weather, ... }]
//   run       { duration_s, engine:"cpp" }
//   pieces    [{ id, template, params?, anchor?, demand_scale? }]  (UI-7) one interchange from research/freeway-template-registry.mjs:
//             params is { "<dotted parameter key>": number } over the template's defaults, anchor { x, y, z?, heading_rad? }. Only the
//             shape is checked here (this module is shared with the browser); template names and parameter keys are checked by pieces.mjs.
//
// Every default with no cited source is returned in `assumptions` with status 假設 so the interface can label it.
import { DEFAULT_LANE_TYPES, VEHICLE_TYPES } from "./vehicles.mjs";

export const SCENARIO_FORMAT = "junction-user-scenario-v1";
export const CONTROL_TYPES = Object.freeze(["none", "priority", "yield", "stop", "all_way_stop", "signal"]);
export const EVENT_KINDS = Object.freeze(["breakdown", "closure", "pedestrian", "weather"]);
export const TURNS = Object.freeze(["left", "through", "right"]);
export const LIMITS = Object.freeze({ lanes: 6, duration_s: 3600, coordinate_m: 100_000, vehicles_per_hour: 20_000 });

export const DEFAULTS = Object.freeze({
  lane_width_m: { value: 3.25, note: "與 research/site-osm.mjs 匯入器的常數相同；參數庫沒有車道寬，未查到規範值" },
  corner_radius_m: { value: 8, note: "圓角半徑（車道中心線）的預設值，沒有查到可引用的設計規範數字" },
  signal_green_s: { value: 30, note: "每相綠燈秒數預設值，沒有出處" },
  signal_yellow_s: { value: 3, note: "黃燈秒數預設值，沒有出處" },
  signal_all_red_s: { value: 2, note: "全紅秒數預設值，沒有出處" },
  min_headway_s: { value: 2, note: "泊松到達的最小車頭時距，沒有出處" },
  arrival: { value: "poisson", note: "到達過程（泊松）是假設，不是校準結果" },
  desired_mps: { value: 11.11, note: "期望速度預設值（40 km/h），沿用匯入器預設，沒有出處" },
  duration_s: { value: 120, note: "模擬時長預設值" },
});

const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const finite = value => typeof value === "number" && Number.isFinite(value);

export function validateScenario(raw) {
  const issues = [];
  const assumptions = [];
  const block = (code, path, message) => issues.push({ level: "block", code, path, message });
  const warn = (code, path, message) => issues.push({ level: "warn", code, path, message });
  const assume = (field, key, value) => assumptions.push({ field, status: "假設", value, note: DEFAULTS[key].note });

  if (!isObject(raw)) {
    block("not_object", "", "場景檔必須是一個 JSON 物件");
    return { ok: false, scenario: null, issues, assumptions };
  }
  const input = structuredClone(raw);
  const out = { format: SCENARIO_FORMAT };
  if (input.format !== SCENARIO_FORMAT) block("bad_format", "format", `format 必須是 ${SCENARIO_FORMAT}`);
  if (typeof input.id !== "string" || !ID.test(input.id)) block("bad_id", "id", "id 只能用英數字與 _ . : -，最長 64 字，不能以符號開頭");
  out.id = input.id;
  if (input.name !== undefined) out.name = String(input.name).slice(0, 200);

  const number = (value, path, { min = -Infinity, max = Infinity, integer = false, exclusiveMin = false } = {}) => {
    const good = finite(value) && (!integer || Number.isInteger(value)) && (exclusiveMin ? value > min : value >= min) && value <= max;
    if (!good) block("bad_number", path, `${path} 必須是${integer ? "整數" : "數字"}，範圍 ${exclusiveMin ? "大於" : "不小於"} ${min} 且不大於 ${max}`);
    return good;
  };
  const unique = (rows, path) => {
    const seen = new Set();
    for (const [index, row] of rows.entries()) {
      if (!isObject(row) || typeof row.id !== "string" || !ID.test(row.id)) { block("bad_id", `${path}[${index}].id`, "缺少或不合法的 id"); continue; }
      if (seen.has(row.id)) block("duplicate_id", `${path}[${index}].id`, `id 重複：${row.id}`);
      seen.add(row.id);
    }
    return seen;
  };

  // nodes
  const nodes = Array.isArray(input.nodes) ? input.nodes : (block("missing_field", "nodes", "需要 nodes 陣列"), []);
  const nodeIds = unique(nodes, "nodes");
  out.nodes = nodes.filter(isObject).map((node, index) => {
    const path = `nodes[${index}]`;
    number(node.x, `${path}.x`, { min: -LIMITS.coordinate_m, max: LIMITS.coordinate_m });
    number(node.y, `${path}.y`, { min: -LIMITS.coordinate_m, max: LIMITS.coordinate_m });
    if (node.z !== undefined) number(node.z, `${path}.z`, { min: -1000, max: 10000 });
    return { id: node.id, x: node.x, y: node.y, z: node.z ?? 0, ...(node.kind !== undefined && { kind: node.kind }) };
  });
  const nodeById = new Map(out.nodes.map(node => [node.id, node]));

  // roads
  const roads = Array.isArray(input.roads) ? input.roads : (block("missing_field", "roads", "需要 roads 陣列"), []);
  const roadIds = unique(roads, "roads");
  out.roads = roads.filter(isObject).map((road, index) => {
    const path = `roads[${index}]`;
    for (const key of ["from", "to"]) if (!nodeIds.has(road[key])) block("unknown_node", `${path}.${key}`, `找不到節點：${road[key]}`);
    if (road.from === road.to && nodeIds.has(road.from)) block("road_loop", path, "道路起點與終點不能是同一個節點");
    const via = road.via ?? [];
    if (!Array.isArray(via) || !via.every(point => Array.isArray(point) && point.length >= 2 && point.every(finite))) {
      block("bad_number", `${path}.via`, "via 必須是 [[x, y], ...]");
    }
    const lanes = { forward: road.lanes?.forward ?? 1, backward: road.lanes?.backward ?? 1 };
    for (const key of ["forward", "backward"]) {
      if (!Number.isInteger(lanes[key]) || lanes[key] < 0 || lanes[key] > LIMITS.lanes) {
        block("bad_lane_count", `${path}.lanes.${key}`, `車道數必須是 0 至 ${LIMITS.lanes} 的整數`);
      }
    }
    if (lanes.forward === 0 && lanes.backward === 0) block("no_lanes", `${path}.lanes`, "至少要有一條車道");
    let width = road.lane_width_m;
    if (width === undefined) { width = DEFAULTS.lane_width_m.value; assume("lane_width_m", "lane_width_m", width); }
    else number(width, `${path}.lane_width_m`, { min: 2, max: 6 });
    if (road.speed_limit_mps !== undefined) number(road.speed_limit_mps, `${path}.speed_limit_mps`, { min: 0, max: 50, exclusiveMin: true });
    const types = road.allowed_types ?? [...DEFAULT_LANE_TYPES];
    if (!Array.isArray(types) || !types.length || !types.every(type => VEHICLE_TYPES.includes(type))) {
      block("bad_vehicle_type", `${path}.allowed_types`, `可通行車種必須是 ${VEHICLE_TYPES.join("、")} 的子集`);
    }
    for (const direction of ["forward", "backward"]) {
      const lists = road.turns?.[direction];
      if (lists === undefined) continue;
      if (!Array.isArray(lists) || !lists.every(list => Array.isArray(list) && list.length && list.every(turn => TURNS.includes(turn)))) {
        block("bad_turn", `${path}.turns.${direction}`, "轉向必須是 left、through、right 的清單，每條車道一組");
      } else if (lists.length !== lanes[direction]) block("bad_turn", `${path}.turns.${direction}`, "轉向清單的長度必須等於該向車道數");
    }
    const a = nodeById.get(road.from), b = nodeById.get(road.to);
    if (a && b && road.from !== road.to) {
      const points = [[a.x, a.y], ...(Array.isArray(via) ? via : []), [b.x, b.y]];
      const length = points.slice(1).reduce((sum, point, i) => sum + Math.hypot(point[0] - points[i][0], point[1] - points[i][1]), 0);
      if (length < 1) block("zero_length_road", path, "道路長度必須至少 1 m");
    }
    return { id: road.id, from: road.from, to: road.to, via, lanes, lane_width_m: width, ...(road.speed_limit_mps !== undefined && { speed_limit_mps: road.speed_limit_mps }),
      allowed_types: types, ...(road.turns !== undefined && { turns: road.turns }) };
  });
  const roadsAt = node => out.roads.filter(road => road.from === node || road.to === node).map(road => road.id);
  const checkRoads = (list, path, node) => {
    if (!Array.isArray(list) || !list.length) { block("missing_roads", path, "需要至少一條道路"); return; }
    for (const id of list) {
      if (!roadIds.has(id)) block("unknown_road", path, `找不到道路：${id}`);
      else if (node && !roadsAt(node).includes(id)) block("unknown_road", path, `道路 ${id} 不接在這個路口`);
    }
  };

  // junctions
  const junctions = input.junctions === undefined ? [] : Array.isArray(input.junctions) ? input.junctions : (block("missing_field", "junctions", "junctions 必須是陣列"), []);
  const seenNodes = new Set();
  out.junctions = junctions.filter(isObject).map((junction, index) => {
    const path = `junctions[${index}]`;
    if (!nodeIds.has(junction.node)) block("unknown_node", `${path}.node`, `找不到節點：${junction.node}`);
    if (seenNodes.has(junction.node)) block("duplicate_id", `${path}.node`, `同一個節點有兩份路口設定：${junction.node}`);
    seenNodes.add(junction.node);
    const control = isObject(junction.control) ? junction.control : { type: "none" };
    if (!CONTROL_TYPES.includes(control.type)) block("bad_control", `${path}.control.type`, `管制必須是 ${CONTROL_TYPES.join("、")} 其中之一`);
    const roleKey = { priority: "major_roads", yield: "yield_roads", stop: "stop_roads" }[control.type];
    if (roleKey) checkRoads(control[roleKey], `${path}.control.${roleKey}`, junction.node);
    let radius = junction.corner_radius_m;
    if (radius === undefined) { radius = DEFAULTS.corner_radius_m.value; assume(`junctions.${junction.node}.corner_radius_m`, "corner_radius_m", radius); }
    else number(radius, `${path}.corner_radius_m`, { min: 0, exclusiveMin: true, max: 200 });
    const radii = junction.corner_radii ?? {};
    for (const [key, value] of Object.entries(radii)) {
      const parts = key.split("|");
      if (parts.length !== 2) block("bad_number", `${path}.corner_radii`, "鍵必須是 道路甲|道路乙");
      else checkRoads(parts, `${path}.corner_radii.${key}`, junction.node);
      number(value, `${path}.corner_radii.${key}`, { min: 0, exclusiveMin: true, max: 200 });
    }
    let signal;
    if (control.type === "signal" || junction.signal !== undefined) {
      const given = junction.signal ?? {};
      const pick = (key, name) => {
        if (given[key] === undefined) { assume(`junctions.${junction.node}.signal.${key}`, name, DEFAULTS[name].value); return DEFAULTS[name].value; }
        number(given[key], `${path}.signal.${key}`, { min: key === "all_red_s" ? 0 : 0, exclusiveMin: key !== "all_red_s", max: 300 });
        return given[key];
      };
      signal = { green_s: pick("green_s", "signal_green_s"), yellow_s: pick("yellow_s", "signal_yellow_s"), all_red_s: pick("all_red_s", "signal_all_red_s"),
        offset_s: given.offset_s ?? 0 };
      number(signal.offset_s, `${path}.signal.offset_s`, { min: 0, max: 3600 });
      if (given.phases !== undefined) {
        if (!Array.isArray(given.phases) || !given.phases.length) block("missing_roads", `${path}.signal.phases`, "phases 必須是非空陣列");
        else signal.phases = given.phases.map((phase, p) => {
          const selectors = Array.isArray(phase?.movements) ? phase.movements : [];
          if (!selectors.length) block("missing_roads", `${path}.signal.phases[${p}].movements`, "每一相需要至少一個放行的進口");
          for (const [m, selector] of selectors.entries()) {
            checkRoads([selector?.road], `${path}.signal.phases[${p}].movements[${m}].road`, junction.node);
            if (selector?.turns !== undefined && !(Array.isArray(selector.turns) && selector.turns.every(turn => TURNS.includes(turn)))) {
              block("bad_turn", `${path}.signal.phases[${p}].movements[${m}].turns`, "turns 必須是 left、through、right 的清單");
            }
          }
          const green = phase?.green_s ?? signal.green_s;
          number(green, `${path}.signal.phases[${p}].green_s`, { min: 0, exclusiveMin: true, max: 300 });
          return { movements: selectors, green_s: green, ...(phase?.permissive === true && { permissive: true }) };
        });
      }
    }
    return { node: junction.node, control, corner_radius_m: radius, ...(Object.keys(radii).length && { corner_radii: radii }),
      ...(signal && { signal }), ...(junction.right_on_red === true && { right_on_red: true }) };
  });

  // demand
  const demand = isObject(input.demand) ? input.demand : { entries: [] };
  const arrival = demand.arrival ?? DEFAULTS.arrival.value;
  if (demand.arrival === undefined) assume("demand.arrival", "arrival", arrival);
  if (!["poisson", "fixed"].includes(arrival)) block("bad_arrival", "demand.arrival", "arrival 必須是 poisson 或 fixed");
  const seed = demand.seed ?? 0;
  number(seed, "demand.seed", { min: 0, max: 2 ** 32 - 1, integer: true });
  const headway = demand.min_headway_s ?? DEFAULTS.min_headway_s.value;
  if (demand.min_headway_s === undefined && arrival === "poisson") assume("demand.min_headway_s", "min_headway_s", headway);
  number(headway, "demand.min_headway_s", { min: 0, max: 60 });
  const entries = Array.isArray(demand.entries) ? demand.entries : (block("missing_field", "demand.entries", "entries 必須是陣列"), []);
  unique(entries, "demand.entries");
  const endNodes = new Set(out.nodes.filter(node => roadsAt(node.id).length === 1).map(node => node.id));
  out.demand = { seed, arrival, min_headway_s: headway, entries: entries.filter(isObject).map((entry, index) => {
    const path = `demand.entries[${index}]`;
    if (!nodeIds.has(entry.node)) block("unknown_node", `${path}.node`, `找不到節點：${entry.node}`);
    else if (!endNodes.has(entry.node)) block("entry_not_end", `${path}.node`, "入口必須設在只接一條道路的端點");
    number(entry.vehicles_per_hour, `${path}.vehicles_per_hour`, { min: 0, max: LIMITS.vehicles_per_hour });
    const mix = entry.mix ?? { car: 1 };
    const total = Object.values(mix).reduce((sum, weight) => sum + (finite(weight) && weight >= 0 ? weight : NaN), 0);
    if (!isObject(mix) || !Object.keys(mix).every(type => VEHICLE_TYPES.includes(type)) || !(total > 0)) {
      block("bad_mix", `${path}.mix`, "車種比例必須是 {車種: 非負權重}，總和大於 0");
    }
    const destinations = entry.destinations;
    if (destinations !== undefined) {
      if (!isObject(destinations) || !Object.values(destinations).every(weight => finite(weight) && weight >= 0) || !(Object.values(destinations).reduce((a, b) => a + b, 0) > 0)) {
        block("bad_mix", `${path}.destinations`, "去向比例必須是 {節點: 非負權重}，總和大於 0");
      } else for (const id of Object.keys(destinations)) if (!nodeIds.has(id)) block("unknown_node", `${path}.destinations`, `找不到節點：${id}`);
    }
    if (entry.profile !== undefined) {
      const ok = Array.isArray(entry.profile) && entry.profile.every(row => isObject(row) && finite(row.from_s) && finite(row.until_s) && row.until_s > row.from_s && finite(row.factor) && row.factor >= 0);
      if (!ok) block("bad_number", `${path}.profile`, "profile 必須是 [{from_s, until_s, factor}]，factor 不小於 0");
    }
    if (entry.desired_mps !== undefined) number(entry.desired_mps, `${path}.desired_mps`, { min: 0, exclusiveMin: true, max: 50 });
    return { id: entry.id, node: entry.node, vehicles_per_hour: entry.vehicles_per_hour, mix, ...(destinations && { destinations }),
      ...(entry.profile && { profile: entry.profile }), ...(entry.desired_mps !== undefined && { desired_mps: entry.desired_mps }) };
  }) };

  // lane position shared by ego and events
  const lanePosition = (row, path, { needS = true } = {}) => {
    if (!roadIds.has(row.road)) block("unknown_road", `${path}.road`, `找不到道路：${row.road}`);
    if (!["forward", "backward"].includes(row.direction)) block("missing_field", `${path}.direction`, "direction 必須是 forward 或 backward");
    number(row.lane_index, `${path}.lane_index`, { min: 0, max: LIMITS.lanes, integer: true });
    if (needS) number(row.s_m, `${path}.s_m`, { min: 0, max: 100_000 });
  };

  if (input.ego !== undefined) {
    const ego = input.ego;
    if (!isObject(ego)) block("not_object", "ego", "ego 必須是物件");
    else {
      for (const key of ["road", "direction", "lane_index", "s_m", "speed_mps", "destination"]) {
        if (ego[key] === undefined) block("missing_field", `ego.${key}`, `ego 需要 ${key}`);
      }
      if (ego.road !== undefined && ego.direction !== undefined && ego.lane_index !== undefined && ego.s_m !== undefined) lanePosition(ego, "ego");
      if (ego.speed_mps !== undefined) number(ego.speed_mps, "ego.speed_mps", { min: 0, max: 60 });
      if (ego.destination !== undefined && !nodeIds.has(ego.destination)) block("unknown_node", "ego.destination", `找不到節點：${ego.destination}`);
      if (ego.type !== undefined && !VEHICLE_TYPES.includes(ego.type)) block("bad_vehicle_type", "ego.type", "不認得的車種");
      if (ego.desired_mps !== undefined) number(ego.desired_mps, "ego.desired_mps", { min: 0, exclusiveMin: true, max: 50 });
      const script = ego.script ?? [];
      if (!Array.isArray(script)) block("not_object", "ego.script", "script 必須是陣列");
      else for (const [index, row] of script.entries()) {
        const path = `ego.script[${index}]`;
        if (!isObject(row) || !finite(row.from_s) || row.from_s < 0) { block("bad_number", `${path}.from_s`, "from_s 必須是不小於 0 的數字"); continue; }
        if (row.until_s !== undefined && !(finite(row.until_s) && row.until_s > row.from_s)) block("bad_number", `${path}.until_s`, "until_s 必須大於 from_s");
        const keys = ["target_speed_mps", "max_speed_mps", "acceleration_mps2", "lateral_target_m"].filter(key => row[key] !== undefined);
        if (!keys.length) block("missing_field", path, "腳本列至少要有 target_speed_mps、max_speed_mps、acceleration_mps2 或 lateral_target_m 其中一個");
        for (const key of keys) number(row[key], `${path}.${key}`, { min: key === "acceleration_mps2" || key === "lateral_target_m" ? -50 : 0, max: 100 });
      }
      out.ego = { id: ego.id ?? "ego", type: ego.type ?? "car", ...ego, ...(ego.script === undefined && { script: [] }) };
      out.ego.id = ego.id ?? "ego";
      out.ego.type = ego.type ?? "car";
    }
  }

  // events
  const events = input.events === undefined ? [] : Array.isArray(input.events) ? input.events : (block("missing_field", "events", "events 必須是陣列"), []);
  unique(events, "events");
  out.events = events.filter(isObject).map((event, index) => {
    const path = `events[${index}]`;
    if (!EVENT_KINDS.includes(event.kind)) { block("bad_event_kind", `${path}.kind`, `事件種類必須是 ${EVENT_KINDS.join("、")}`); return event; }
    const times = () => {
      number(event.from_s, `${path}.from_s`, { min: 0, max: LIMITS.duration_s });
      if (event.until_s !== undefined) number(event.until_s, `${path}.until_s`, { min: event.from_s ?? 0, exclusiveMin: true, max: LIMITS.duration_s });
    };
    if (event.kind === "breakdown") { lanePosition(event, path); times(); }
    if (event.kind === "closure") { lanePosition(event, path, { needS: false }); times(); if (event.until_s === undefined) block("missing_field", `${path}.until_s`, "封道需要 until_s"); }
    if (event.kind === "pedestrian") {
      if (!roadIds.has(event.road)) block("unknown_road", `${path}.road`, `找不到道路：${event.road}`);
      number(event.s_m, `${path}.s_m`, { min: 0, max: 100_000 }); number(event.from_s, `${path}.from_s`, { min: 0, max: LIMITS.duration_s });
      number(event.speed_mps ?? 1.4, `${path}.speed_mps`, { min: 0, exclusiveMin: true, max: 5 });
      if (event.speed_mps === undefined) assumptions.push({ field: `${path}.speed_mps`, status: "假設", value: 1.4, note: "行人步行速度預設值，沿用核心套件範例，沒有出處" });
    }
    if (event.kind === "weather") {
      for (const key of ["rain_mm_h", "grip_scale", "visibility_m"]) if (event[key] !== undefined) {
        number(event[key], `${path}.${key}`, key === "grip_scale" ? { min: 0, exclusiveMin: true, max: 1 } : { min: 0, exclusiveMin: key === "visibility_m", max: 100_000 });
      }
      if (!["rain", "fog", "clear"].includes(event.condition ?? "clear")) block("bad_number", `${path}.condition`, "condition 必須是 clear、rain 或 fog");
    }
    return event;
  });

  // run
  const run = isObject(input.run) ? input.run : {};
  const engine = run.engine ?? "cpp";
  if (engine !== "cpp") block("engine_cpp_only", "run.engine", "自訂場景只用 C++ 核心執行，不退回 JS");
  let duration = run.duration_s;
  if (duration === undefined) { duration = DEFAULTS.duration_s.value; assume("run.duration_s", "duration_s", duration); }
  else number(duration, "run.duration_s", { min: 1, max: LIMITS.duration_s });
  out.run = { duration_s: duration, engine: "cpp" };

  // pieces (UI-7)
  if (input.pieces !== undefined) {
    const pieces = Array.isArray(input.pieces) ? input.pieces : (block("missing_field", "pieces", "pieces 必須是陣列"), []);
    unique(pieces, "pieces");
    if (pieces.length > 1) block("too_many_pieces", "pieces", "一個場景目前只能放一個交流道（兩個交流道的車道編號會重複）");
    if (pieces.length && (out.nodes.length || out.roads.length)) block("pieces_with_roads", "pieces", "交流道目前要單獨使用，不能和一般道路畫在同一個場景（兩邊的車道編號與車流規則不同，還不能接在一起）");
    if (pieces.length && (out.ego || out.events.length)) block("pieces_with_events", "pieces", "交流道場景目前還不能放主車或事件");
    out.pieces = pieces.filter(isObject).map((piece, index) => {
      const path = `pieces[${index}]`;
      if (typeof piece.template !== "string" || !piece.template) block("missing_field", `${path}.template`, "需要交流道型式 template");
      const params = piece.params ?? {};
      if (!isObject(params) || !Object.values(params).every(finite)) block("bad_number", `${path}.params`, "params 必須是 {參數: 數字}");
      const anchor = piece.anchor ?? { x: 0, y: 0 };
      if (!isObject(anchor)) block("not_object", `${path}.anchor`, "anchor 必須是物件");
      else {
        number(anchor.x, `${path}.anchor.x`, { min: -LIMITS.coordinate_m, max: LIMITS.coordinate_m });
        number(anchor.y, `${path}.anchor.y`, { min: -LIMITS.coordinate_m, max: LIMITS.coordinate_m });
        if (anchor.z !== undefined) number(anchor.z, `${path}.anchor.z`, { min: -1000, max: 10000 });
        if (anchor.heading_rad !== undefined) number(anchor.heading_rad, `${path}.anchor.heading_rad`, { min: -100, max: 100 });
      }
      if (piece.demand_scale !== undefined) number(piece.demand_scale, `${path}.demand_scale`, { min: 0, max: 10 });
      return { id: piece.id, template: piece.template, params: isObject(params) ? params : {}, anchor: { x: anchor.x, y: anchor.y, z: anchor.z ?? 0, heading_rad: anchor.heading_rad ?? 0 },
        ...(piece.demand_scale !== undefined && { demand_scale: piece.demand_scale }) };
    });
    if (!out.pieces.length) delete out.pieces;
  }

  return { ok: !issues.some(row => row.level === "block"), scenario: out, issues, assumptions };
}
