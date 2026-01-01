// Pre-run validation report (design section 2.4). Everything here is derived from the compiled network, never from the C++ core;
// the core's own refusal is reported separately by the run step. Levels: block (cannot run), warn, info.
//
// Estimates are labelled: lane saturation flow is an assumption (1800 veh/h/lane, not sourced), the swept-path check is a
// kinematic bicycle model (wheelbase / tan(max steer) and the outer front-corner radius), not a full envelope sweep.
import { validateMap } from "../../research/road-map.mjs";
import { polylineLength } from "./geometry.mjs";
import { VEHICLES, minTurnRadiusM, outerSweepRadiusM } from "./vehicles.mjs";
import { TICKS_PER_S } from "./controls.mjs";

export const SATURATION_FLOW_VPH_PER_LANE = Object.freeze({ value: 1800, status: "假設", note: "每車道飽和流量，沒有出處" });
export const LANE_BUFFER_M = Object.freeze({ value: 2, status: "假設", note: "車道最短長度 = 最長車種車長加這個緩衝，沒有出處" });
export const UNSUPPORTED = Object.freeze({ controls: [], events: [], note: "C++ 核心能力探測（2026-12-07）：七種管制與四種事件都被接受，目前沒有需要灰掉的選項" });

const LEVEL_ORDER = { block: 0, warn: 1, info: 2 };

export function checkMap(map) {
  try { validateMap(map); return null; } catch (error) { return { level: "block", code: "map_invalid", path: "map", message: `路網檢查未通過：${error.message}` }; }
}

function typesPresent(scenario) {
  const types = new Set(["car"]);
  for (const entry of scenario.demand.entries) for (const [type, weight] of Object.entries(entry.mix)) if (weight > 0) types.add(type);
  if (scenario.ego) types.add(scenario.ego.type);
  return [...types].sort((a, b) => VEHICLES[b].length_m - VEHICLES[a].length_m);
}

export function buildReport({ scenario, network, controls, events, demand, map, route, durationTicks }) {
  const issues = [...network.diagnostics, ...controls.issues, ...events.issues, ...demand.issues];
  const add = (level, code, path, message, extra = {}) => issues.push({ level, code, path, message, ...extra });
  const mapProblem = checkMap(map);
  if (mapProblem) issues.push(mapProblem);
  const types = typesPresent(scenario);
  const longest = types[0];

  // reachability: every entry must reach some exit
  const exitLanes = scenario.nodes.filter(n => scenario.roads.filter(r => r.from === n.id || r.to === n.id).length === 1)
    .flatMap(n => network.lanes.filter(l => l.source_end_node === n.id && !l.successors.length).map(l => ({ node: n.id, lane: l })));
  for (const entry of scenario.demand.entries) {
    const starts = network.lanes.filter(l => l.source_start_node === entry.node);
    const reachable = starts.some(start => exitLanes.some(exit => exit.node !== entry.node &&
      start.allowed_types.some(type => exit.lane.allowed_types.includes(type) && route(start.id, exit.lane.id, type))));
    if (!reachable) add("block", "entry_no_exit", `demand.entries.${entry.id}`, `入口 ${entry.id} 到不了任何出口（路網不連通或單行方向不通）`, { entry: entry.id });
  }
  if (!scenario.demand.entries.length && !scenario.ego) add("warn", "no_demand", "demand", "沒有入口也沒有主車：模擬裡不會有車");

  // swept path: the largest vehicle types in the scenario against every arc and every fallback turn
  const lateral = [];
  for (const movement of network.movements) {
    const meta = movement._meta;
    if (meta.turn === "through" && meta.kind === "straight") continue;
    const radius = meta.kind === "arc" ? meta.radius : 0;
    const blocked = types.filter(type => VEHICLES[type].wheelbase_m && minTurnRadiusM(type) > radius + 1e-9);
    if (blocked.length) {
      const worst = blocked[0];
      add("warn", "corner_too_tight", `junctions.${meta.node}`,
        `路口 ${meta.node}：${meta.from_road} 到 ${meta.to_road} 的轉彎${meta.kind === "arc" ? `半徑 ${radius} m（假設值請自行確認）` : "沒有圓弧（退回直線）"}，` +
        `${worst}（需至少 ${minTurnRadiusM(worst).toFixed(1)} m，估算）轉不過去`, { node: meta.node, movement: movement.id, vehicle: worst, needed_m: minTurnRadiusM(worst), radius_m: radius, estimate: true });
    }
    if (meta.kind === "arc") lateral.push({ movement, radius });
  }
  if (lateral.length) {
    const tightest = lateral.reduce((a, b) => (a.radius <= b.radius ? a : b));
    const desired = Math.max(11.11, ...scenario.demand.entries.map(e => e.desired_mps ?? 0));
    add("info", "curve_speed_unlimited", `junctions.${tightest.movement._meta.node}`,
      `C++ 核心不依彎道曲率限速：車輛會以期望速度過彎。最緊的彎半徑 ${tightest.radius} m，期望速度 ${desired.toFixed(1)} m/s 時 v²/r 約 ${(desired * desired / tightest.radius).toFixed(1)} m/s²（計算值）；` +
      "可在動線填 speed_limit_mps，填多少沒有出處", { radius_m: tightest.radius, desired_mps: desired, lateral_mps2: desired * desired / tightest.radius });
  }

  // lanes shorter than the longest vehicle plus a buffer
  const needed = VEHICLES[longest].length_m + LANE_BUFFER_M.value;
  for (const lane of network.lanes) {
    const length = polylineLength(lane.centerline_m);
    if (length < needed) add("warn", "short_lane", `lanes.${lane.id}`, `車道 ${lane.id} 只有 ${length.toFixed(1)} m，短於最長車種 ${longest} 的車長加緩衝 ${needed.toFixed(1)} m（緩衝是假設）`, { lane: lane.id, length_m: length, needed_m: needed });
  }

  // demand against an estimated approach capacity
  const greenShare = new Map();
  for (const plan of controls.signal_plans) for (const group of plan.groups) for (const id of group.movement_ids) {
    greenShare.set(id, (group.green_until - group.green_from) / plan.cycle_ticks);
  }
  for (const entry of scenario.demand.entries) {
    const peak = entry.vehicles_per_hour * Math.max(1, ...(entry.profile ?? []).map(row => row.factor));
    const rows = demand.arrivals.filter(a => a.id.startsWith(`${entry.id}-`));
    const lanes = new Set(rows.map(a => a.start_lane_id));
    if (!lanes.size) continue;
    let share = 1;
    for (const row of rows) {
      const ids = row.route_lane_ids;
      for (let i = 1; i < ids.length; i++) {
        const g = greenShare.get(`mv:${ids[i - 1]}>${ids[i]}`);
        if (g !== undefined) { share = Math.min(share, g); break; }
      }
    }
    const capacity = lanes.size * SATURATION_FLOW_VPH_PER_LANE.value * share;
    if (peak > capacity) add("warn", "demand_over_capacity", `demand.entries.${entry.id}`,
      `入口 ${entry.id}：尖峰 ${Math.round(peak)} 輛/小時，超過估算容量 ${Math.round(capacity)}（${lanes.size} 條車道 × 飽和流量 ${SATURATION_FLOW_VPH_PER_LANE.value}（假設）× 綠燈比 ${share.toFixed(2)}）；只提示，不改需求`,
      { entry: entry.id, peak_vph: peak, capacity_vph: capacity, estimate: true });
  }

  // The approach roads and turns each signal group releases, in the form scenario.signal.phases uses (the builder seeds manual phases from it).
  const metaOf = new Map(network.movements.map(m => [m.id, m._meta]));
  const selectorsOf = ids => {
    const byRoad = new Map();
    for (const id of ids) {
      const meta = metaOf.get(id);
      if (meta) byRoad.set(meta.from_road, [...(byRoad.get(meta.from_road) ?? []), meta.turn]);
    }
    return [...byRoad].sort(([a], [b]) => (a < b ? -1 : 1)).map(([road, turns]) => ({ road, turns: ["left", "through", "right"].filter(turn => turns.includes(turn)) }));
  };

  const unique = [];
  const seen = new Set();
  for (const issue of issues) {
    const key = JSON.stringify([issue.level, issue.code, issue.path, issue.message]);
    if (!seen.has(key)) { seen.add(key); unique.push(issue); }
  }
  unique.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || (a.code < b.code ? -1 : a.code > b.code ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const count = level => unique.filter(row => row.level === level).length;
  return {
    ok: count("block") === 0,
    summary: { block: count("block"), warn: count("warn"), info: count("info") },
    issues: unique,
    unsupported: UNSUPPORTED,
    signals: controls.signal_plans.map(plan => ({ node: plan.node, cycle_s: plan.cycle_ticks / TICKS_PER_S, yellow_s: plan.yellow_s, all_red_s: plan.all_red_s,
      phases: plan.groups.map(g => ({ group: g.id, green_s: (g.green_until - g.green_from) / TICKS_PER_S, movements: g.movement_ids.length, selectors: selectorsOf(g.movement_ids) })) })),
    vehicle_types: types,
    // Per lane (stable ids `<road>:f<i>` / `<road>:b<i>`): its own length and how far behind the end of its road it starts, so the
    // drawing can turn a click on the road line into the lane station an ego or event needs (UI-4).
    lanes: network.lanes.map(lane => ({ id: lane.id, road: lane.source_road_id, direction: lane.source_direction, index: lane.source_lane_index,
      length_m: Math.round(polylineLength(lane.centerline_m) * 1000) / 1000,
      start_trim_m: Math.round((network.setbacks.get(`${lane.source_road_id}:${lane.source_direction === "forward" ? "from" : "to"}`) ?? 0) * 1000) / 1000 })),
  };
}
