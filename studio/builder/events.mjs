// Ego vehicle and scheduled events -> the per-tick boundary rows (actions.jsonl) and the sidecar files the core reads.
//
//   ego         arrives through the boundary with entry_front_s_m at tick 1; its script becomes target_speeds / speed_caps /
//               accelerations / lateral_targets rows, exactly as port/suite/v1/studio-package.mjs does for its E2 cell.
//   breakdown   a car enters at rest through the boundary, is handed to the external physics feed as "moving" for five ticks and
//               then "disabled" (the order the core accepts; any other order is refused), and is "cleared" at until_s.
//   closure     closures.json rows { lane_id, tick, until_tick }.
//   pedestrian  one crosswalk across the road at s_m plus one pedestrian row.
//   weather     weather.json with an `ambient` block for the whole run.
// Script rows are matched first-match-wins, like studio-package.mjs.
import { TICKS_PER_S } from "./controls.mjs";
import { VEHICLES } from "./vehicles.mjs";
import { polylineLength } from "./geometry.mjs";

export const laneId = (road, direction, index) => `${road}:${direction === "forward" ? "f" : "b"}${index}`;
export const secondsToTick = seconds => Math.round(seconds * TICKS_PER_S);

// The ego's scripted action as the C++ boundary rows it becomes (same mapping as studio-package.mjs egoControls).
export function egoControls(action, id) {
  const rows = {};
  if (Object.hasOwn(action, "max_speed_mps")) rows.speed_caps = [{ agent_id: id, max_speed_mps: action.max_speed_mps }];
  if (Object.hasOwn(action, "target_speed_mps")) rows.target_speeds = [{ agent_id: id, speed_mps: action.target_speed_mps }];
  if (Object.hasOwn(action, "acceleration_mps2")) rows.accelerations = [{ agent_id: id, acceleration_mps2: action.acceleration_mps2 }];
  if (Object.hasOwn(action, "lateral_target_m")) rows.lateral_targets = [{ agent_id: id, offset_m: action.lateral_target_m }];
  return rows;
}

// One row per tick 1..durationTicks: the scheduled boundary input (if any) plus the ego's scripted controls.
export function buildActionRows({ durationTicks, schedule = new Map(), egoId, script = [] }) {
  return Array.from({ length: durationTicks }, (_, index) => {
    const tick = index + 1;
    const row = structuredClone(schedule.get(tick) ?? { target_tick: tick });
    const item = script.find(entry => tick >= entry.from_tick && (entry.to_tick === null || tick <= entry.to_tick));
    if (item) for (const [key, rows] of Object.entries(egoControls(item.action, egoId))) row[key] = [...(row[key] ?? []), ...rows];
    return row;
  });
}

function pointAtStation(points, station) {
  let run = 0;
  for (let i = 1; i < points.length; i++) {
    const length = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
    if (run + length >= station || i === points.length - 1) {
      const u = length > 0 ? Math.min(1, Math.max(0, (station - run) / length)) : 0;
      const [a, b] = [points[i - 1], points[i]];
      return { point: [0, 1, 2].map(k => a[k] + (b[k] - a[k]) * u), yaw: Math.atan2(b[1] - a[1], b[0] - a[0]) };
    }
    run += length;
  }
  return { point: points.at(-1), yaw: 0 };
}

export function compileEvents({ scenario, network, durationTicks, route }) {
  const issues = [];
  const block = (code, path, message, extra = {}) => issues.push({ level: "block", code, path, message, ...extra });
  const warn = (code, path, message, extra = {}) => issues.push({ level: "warn", code, path, message, ...extra });
  const lanes = new Map(network.lanes.map(lane => [lane.id, lane]));
  const out = { closures: [], crosswalks: [], pedestrians: [], weather: null, schedule: new Map(), script: [], egoId: null, needsBoundary: false, lateral: false,
    vehicles: [] };
  const row = tick => {
    if (!out.schedule.has(tick)) out.schedule.set(tick, { target_tick: tick });
    return out.schedule.get(tick);
  };

  const place = (spec, path, length) => {
    const id = laneId(spec.road, spec.direction, spec.lane_index);
    const lane = lanes.get(id);
    if (!lane) { block("position_not_on_lane", path, `${path}：道路 ${spec.road} 沒有 ${spec.direction} 方向第 ${spec.lane_index} 號車道`, { lane: id }); return null; }
    const laneLength = polylineLength(lane.centerline_m);
    if (spec.s_m > laneLength + 1e-9 || spec.s_m - length < -1e-9) {
      block("position_not_on_lane", path, `${path}：車頭位置 ${spec.s_m} m 讓車身落在車道（長 ${laneLength.toFixed(1)} m）之外，車頭必須在 ${length.toFixed(2)} 至 ${laneLength.toFixed(1)} m 之間`, { lane: id });
      return null;
    }
    return { lane, id, laneLength };
  };

  if (scenario.ego) {
    const ego = scenario.ego;
    const length = VEHICLES[ego.type].length_m;
    const spot = place(ego, "ego", length);
    const exits = network.lanes.filter(l => l.source_end_node === ego.destination && !l.successors.length).sort((a, b) => a.id < b.id ? -1 : 1);
    const target = spot && exits.find(l => l.allowed_types.includes(ego.type) && route(spot.id, l.id, ego.type));
    if (spot && !target) block("ego_no_route", "ego.destination", `主車從 ${spot.id} 到不了節點 ${ego.destination}`, { lane: spot?.id });
    if (spot && target) {
      out.egoId = ego.id;
      out.needsBoundary = true;
      row(1).arrivals = [...(row(1).arrivals ?? []), { id: ego.id, type: ego.type, start_lane_id: spot.id, end_lane_id: target.id,
        entry_front_s_m: ego.s_m, desired_mps: ego.desired_mps ?? Math.max(ego.speed_mps, 1), entry_speed_mps: ego.speed_mps }];
      out.script = (ego.script ?? []).map(item => {
        const { from_s, until_s, ...action } = item;
        return { from_tick: Math.max(1, secondsToTick(from_s)), to_tick: until_s === undefined ? null : secondsToTick(until_s), action };
      });
      out.lateral = out.script.some(item => Object.hasOwn(item.action, "lateral_target_m"));
      for (const [i, a] of out.script.entries()) for (const b of out.script.slice(i + 1)) {
        if (a.from_tick <= (b.to_tick ?? Infinity) && b.from_tick <= (a.to_tick ?? Infinity)) {
          warn("script_overlap", "ego.script", "主車腳本有重疊的時段，核心只採用先出現的那一列", { rows: [a.from_tick, b.from_tick] });
        }
      }
    }
  }

  let weatherSeen = false;
  for (const event of scenario.events) {
    const path = `events.${event.id}`;
    const from = Math.min(durationTicks, secondsToTick(event.from_s ?? 0));
    const until = event.until_s === undefined ? null : Math.min(durationTicks, secondsToTick(event.until_s));
    if (event.from_s !== undefined && secondsToTick(event.from_s) >= durationTicks) warn("event_after_end", path, `事件 ${event.id} 的開始時間在模擬結束之後，不會發生`, { event: event.id });
    if (event.kind === "closure") {
      const id = laneId(event.road, event.direction, event.lane_index);
      if (!lanes.has(id)) { block("position_not_on_lane", path, `${path}：找不到車道 ${id}`, { lane: id }); continue; }
      out.closures.push({ lane_id: id, tick: from, until_tick: Math.max(until, from + 1) });
    } else if (event.kind === "breakdown") {
      const length = VEHICLES.car.length_m;
      const spot = place(event, path, length);
      if (!spot) continue;
      const tick = Math.max(1, from);
      if (tick + 6 > durationTicks) { warn("event_after_end", path, `事件 ${event.id} 太靠近模擬結束，來不及停下`, { event: event.id }); continue; }
      out.needsBoundary = true;
      out.vehicles.push(event.id);
      row(tick).arrivals = [...(row(tick).arrivals ?? []), { id: event.id, type: "car", start_lane_id: spot.id, end_lane_id: spot.id, desired_mps: 5,
        entry_front_s_m: event.s_m, entry_speed_mps: 0 }];
      const { point, yaw } = pointAtStation(spot.lane.centerline_m, event.s_m - length / 2);
      for (let t = tick + 1; t <= tick + 5; t++) row(t).physics = { moving: [{ agent_id: event.id, position_m: point, yaw_rad: yaw, velocity_mps: [0, 0, 0] }] };
      row(tick + 6).physics = { disabled: [{ agent_id: event.id, position_m: point, yaw_rad: yaw, damage: { disabled: true } }] };
      if (until !== null && until > tick + 6) row(until).physics = { ...(row(until).physics ?? {}), cleared: [event.id] };
    } else if (event.kind === "pedestrian") {
      const road = network.roads.get(event.road);
      const half = Math.max(road.lanes.forward, road.lanes.backward) * road.lane_width_m + 0.5;
      const reference = network.roadLine(event.road); // s_m is measured along the road line from its `from` node
      const laneLength = polylineLength(reference);
      if (event.s_m > laneLength) { block("position_not_on_lane", path, `${path}：位置 ${event.s_m} m 超出道路`); continue; }
      const { point, yaw } = pointAtStation(reference, event.s_m);
      const nx = -Math.sin(yaw), ny = Math.cos(yaw);
      const id = `cw:${event.id}`;
      out.crosswalks.push({ id, path_m: [[point[0] + nx * half, point[1] + ny * half, point[2]], [point[0] - nx * half, point[1] - ny * half, point[2]]], conflict_movement_ids: [] });
      out.pedestrians.push({ id: event.id, crosswalk_id: id, tick: Math.max(1, from), speed_mps: event.speed_mps ?? 1.4 });
    } else if (event.kind === "weather") {
      if (weatherSeen) { warn("weather_multiple", path, "只採用第一個天氣事件，天氣在全域設定一次", { event: event.id }); continue; }
      weatherSeen = true;
      const ambient = {};
      for (const key of ["condition", "rain_mm_h", "grip_scale", "visibility_m"]) if (event[key] !== undefined) ambient[key] = event[key];
      if (!Object.keys(ambient).length) { warn("weather_empty", path, "天氣事件沒有任何設定", { event: event.id }); continue; }
      out.weather = { ambient };
    }
  }
  out.issues = issues;
  return out;
}
