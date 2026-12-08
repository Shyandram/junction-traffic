// Helpers shared by every data source: agent normalization, interpolation and event labels.
import { angleLerp } from "../render/math.js";
import { poseAlong, polylineLength } from "../render/geometry.js";

export function speedOf(agent) {
  if (Number.isFinite(agent.speed_mps)) return Math.abs(agent.speed_mps);
  const v = agent.velocity_mps;
  return Array.isArray(v) ? Math.hypot(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0) : 0;
}

function indicatorOf(agent) {
  if (agent.indicator !== undefined) return agent.indicator;
  const target = agent.maneuver?.target_offset_m;
  if (Number.isFinite(target) && agent.maneuver.type !== "return") {
    const current = agent.lateral_offset_m ?? 0;
    if (Math.abs(target - current) > 0.2) return target > current ? "left" : "right";
  }
  const change = agent.lane_change;
  if (change?.direction) return change.direction;
  return null;
}

// Core lane changes name only the target lane: blink toward the side its centerline lies on, measured
// against the target lane's own direction (the vehicle heading already turns into the change).
export function signalLaneChanges(agents, map) {
  if (!map?.lanes) return agents;
  for (const agent of agents) {
    if (agent.indicator || !agent.lane_change?.target_lane_id) continue;
    const line = map.lanes.find(lane => lane.id === agent.lane_change.target_lane_id)?.centerline_m;
    if (!line || line.length < 2) continue;
    const [x, y] = agent.position_m;
    let best = Infinity, side = 0;
    for (let i = 0; i + 1 < line.length; i++) {
      const [ax, ay] = line[i], [bx, by] = line[i + 1];
      const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
      const px = ax + dx * t, py = ay + dy * t, d = Math.hypot(x - px, y - py);
      if (d < best) { best = d; side = dx * (py - y) - dy * (px - x); }
    }
    // side = lane direction × (vehicle → lane): positive when the lane lies to the vehicle's left.
    if (best > 0.15) agent.indicator = side > 0 ? "left" : "right";
  }
  return agents;
}

// Nose-up pitch from the climb between two frames, for replays that move bodies along sloped paths without pitch_rad.
function climbPitch(prior, after) {
  if (!prior || !after || Number.isFinite(after.pitch_rad) || Number.isFinite(prior.pitch_rad)) return null;
  const yaw = after.yaw_rad ?? 0;
  const run = (after.position_m[0] - prior.position_m[0]) * Math.cos(yaw) + (after.position_m[1] - prior.position_m[1]) * Math.sin(yaw);
  const rise = after.position_m[2] - prior.position_m[2];
  if (Math.abs(run) < 0.05 || Math.abs(rise) > Math.abs(run)) return null;
  // Moving against the heading (reversing, or a feed whose yaw lags): climbing backwards means nose down.
  return Math.atan2(rise * Math.sign(run), Math.abs(run));
}

// Loose physics bodies (detached wheels, debris): kept apart from agents so ids, trails and counts never mix.
function normalizeObject(object) {
  if (!object || object.valid === false || !Array.isArray(object.position_m)) return null;
  return { ...object, position_m: [object.position_m[0], object.position_m[1], object.position_m[2] ?? 0], yaw_rad: object.yaw_rad ?? 0,
    length_m: object.length_m ?? 0.6, width_m: object.width_m ?? 0.6, height_m: object.height_m ?? 0.4, speed: speedOf(object) };
}

function blendObjects(previous, next, alpha) {
  const before = new Map((previous ?? []).map(item => [item.id, item]));
  const out = [];
  for (const raw of next ?? []) {
    const after = normalizeObject(raw);
    if (!after) continue;
    const prior = normalizeObject(before.get(after.id));
    if (!prior) { out.push(after); continue; }
    out.push({ ...(alpha < 0.5 ? prior : after),
      position_m: prior.position_m.map((value, axis) => value + (after.position_m[axis] - value) * alpha),
      yaw_rad: angleLerp(prior.yaw_rad, after.yaw_rad, alpha),
      pitch_rad: (prior.pitch_rad ?? 0) + ((after.pitch_rad ?? 0) - (prior.pitch_rad ?? 0)) * alpha,
      roll_rad: (prior.roll_rad ?? 0) + ((after.roll_rad ?? 0) - (prior.roll_rad ?? 0)) * alpha });
  }
  return out;
}

export function normalizeAgent(agent) {
  if (!agent || agent.valid === false || !Array.isArray(agent.position_m)) return null;
  return {
    ...agent,
    position_m: [agent.position_m[0], agent.position_m[1], agent.position_m[2] ?? 0],
    yaw_rad: agent.yaw_rad ?? 0,
    length_m: agent.length_m ?? (agent.type === "pedestrian" ? 0.5 : 4.5),
    width_m: agent.width_m ?? (agent.type === "pedestrian" ? 0.5 : 1.8),
    speed: speedOf(agent),
    indicator: indicatorOf(agent),
  };
}

export function observedRefugeState(id, observation) {
  const row = observation?.refuge_occupancy?.find(item => item.refuge_id === id);
  if (!row) return null;
  const heading = row.approaching_agent_ids ?? [];
  const ids = row.reserved_agent_ids ?? [];
  const approaching = new Set(heading);
  return { id, capacity: row.capacity, count: row.reserved,
    on: ids.filter(agent => !approaching.has(agent)), heading, waiting: row.waiting_agent_ids ?? [], ids };
}

// Blend two observations. Agents present in only one frame are shown from that frame.
export function interpolateObservation(previous, next, alpha, stepSeconds = 0.1) {
  if (!previous || alpha >= 1) return finalize(next, previous, stepSeconds);
  if (!next || alpha <= 0) return finalize(previous, null, stepSeconds, next);
  const before = new Map();
  for (const raw of previous.agents ?? []) {
    const agent = normalizeAgent(raw);
    if (agent) before.set(agent.id, agent);
  }
  const agents = [];
  for (const raw of next.agents ?? []) {
    const after = normalizeAgent(raw);
    if (!after) continue;
    const prior = before.get(after.id);
    if (!prior || Math.hypot(after.position_m[0] - prior.position_m[0], after.position_m[1] - prior.position_m[1]) > 30) {
      agents.push(after);
      continue;
    }
    const pick = alpha < 0.5 ? prior : after;
    const speed = prior.speed + (after.speed - prior.speed) * alpha;
    const climb = climbPitch(prior, after);
    agents.push({
      ...pick,
      position_m: prior.position_m.map((value, axis) => value + (after.position_m[axis] - value) * alpha),
      yaw_rad: angleLerp(prior.yaw_rad, after.yaw_rad, alpha),
      pitch_rad: climb ?? (prior.pitch_rad ?? 0) + ((after.pitch_rad ?? 0) - (prior.pitch_rad ?? 0)) * alpha,
      roll_rad: (prior.roll_rad ?? 0) + ((after.roll_rad ?? 0) - (prior.roll_rad ?? 0)) * alpha,
      speed,
      brake: after.brake ?? (prior.speed - after.speed > 0.08 * stepSeconds * 10),
    });
  }
  const base = alpha < 0.5 ? previous : next;
  return { ...base, agents, objects: blendObjects(previous.physics_objects, next.physics_objects, alpha),
    tick: next.tick, time_ns: lerpTime(previous, next, alpha) };
}

function lerpTime(previous, next, alpha) {
  return previous.time_ns + (next.time_ns - previous.time_ns) * alpha;
}

function finalize(observation, previous, stepSeconds, following = null) {
  if (!observation) return null;
  const before = new Map((previous?.agents ?? []).map(agent => [agent.id, agent]));
  const after = new Map((following?.agents ?? []).map(agent => [agent.id, agent]));
  const agents = [];
  for (const raw of observation.agents ?? []) {
    const agent = normalizeAgent(raw);
    if (!agent) continue;
    const prior = before.get(agent.id);
    if (agent.brake === undefined && prior) agent.brake = speedOf(prior) - agent.speed > 0.08 * stepSeconds * 10;
    const ahead = after.get(agent.id);
    const priorAgent = normalizeAgent(prior), aheadAgent = normalizeAgent(ahead);
    const climb = priorAgent ? climbPitch(priorAgent, agent) : aheadAgent ? climbPitch(agent, aheadAgent) : null;
    if (climb !== null) agent.pitch_rad = climb;
    agents.push(agent);
  }
  return { ...observation, agents, objects: blendObjects(null, observation.physics_objects, 1) };
}

const MANEUVER_LABELS = {
  swerve: "閃車", filter: "側向通過", pass_oncoming: "會車通過", yield_oncoming: "會車讓行", pull_over: "靠邊避讓", return: "回到車道",
};
const CONTACT_KINDS = { rear_end: "追撞", head_on: "對撞", side: "側撞", pedestrian: "撞及行人", object: "撞及障礙" };
// Body segments of physics-driven pedestrians (`physics_poses` lines of a package's physics sidecar, or the
// sandbox): samples per agent by time. Between samples the segments are interpolated; after the last one the
// pose is held, since the body is at rest until it is cleared.
export class PoseTrack {
  constructor() {
    this.byAgent = new Map();
  }

  add(message) {
    const time = message.time_ns / 1e9;
    for (const row of message.agents ?? []) {
      if (!Array.isArray(row.segments) || !row.segments.length) continue;
      let list = this.byAgent.get(row.agent_id);
      if (!list) this.byAgent.set(row.agent_id, list = []);
      list.push({ time, segments: row.segments });
    }
  }

  attach(agents, time) {
    if (!this.byAgent.size) return;
    for (const agent of agents) {
      const list = this.byAgent.get(agent.id);
      if (!list || time < list[0].time - 1e-6) continue;
      let low = 0, high = list.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (list[mid].time <= time + 1e-9) low = mid;
        else high = mid - 1;
      }
      const a = list[low], b = list[low + 1];
      if (!b || b.time - a.time > 0.5) {
        agent.segments = a.segments;
        continue;
      }
      const t = Math.min(1, Math.max(0, (time - a.time) / (b.time - a.time)));
      const mix = (p, q) => p.map((value, axis) => value + (q[axis] - value) * t);
      agent.segments = a.segments.map((segment, i) => {
        const other = b.segments[i];
        return other ? { ...segment, from_m: mix(segment.from_m, other.from_m), to_m: mix(segment.to_m, other.to_m) } : segment;
      });
    }
  }
}
export const SEVERITY = { touch: "擦撞", minor: "輕度", moderate: "中度", severe: "嚴重", critical: "危急" };
export const RAIL_PHASES = { open: "開放", warning: "警報", occupied: "列車通過", recovery: "清空等待" };
export const INCIDENT_KINDS = { landslide: "地滑", debris: "落石", collapse: "路基流失", flood: "淹水", subsidence: "下陷",
  bridge_failure: "橋面損壞", other: "其他" };
export const PATCH_KINDS = { oil: "油污", water: "積水", other: "其他" };
export const OBJECT_KINDS = { detached_component: "脫落零件", debris: "散落物", obstruction: "障礙物" };
export const COMPONENT_STATES = { detached: "脫落", failed: "失效", impaired: "受損", intact: "正常" };
export const EFFECT_LABELS = { reported: "通報", restricted: "限速", closed: "封閉" };
export const WAIT_LABELS = {
  signal: "號誌", waiting_area_next_green: "等待下一次綠燈", queue: "跟車", yield: "讓行", stop_sign: "STOP", crosswalk: "行人", meeting: "會車", blocked: "受阻",
  oncoming: "對向", pedestrian: "行人", junction_alternation: "交互放行等待",
  rail_crossing: "平交道", downstream_queue: "下游回堵", road_incident: "道路事故", closure: "封路", turn_restriction: "時段轉向管制",
  road_failure: "道路損壞暫留",
  single_lane_yield: "窄路讓行", single_lane_control: "單線管制等待", police: "員警指揮", vehicle_disabled: "已失能", disabled_vehicle: "事故車阻擋",
  road_object: "路面物體阻擋", pedestrian_crossing: "行人穿越", roadside_stop: "路邊停車", conflict: "衝突區佔用", path_conflict: "分岔路徑讓行",
  crosswalk_entry: "路緣等候穿越", refuge_full: "庇護島已滿", vehicle_failure: "故障減速停靠",
  waiting_area_full: "待轉區已滿", waiting_area_stop: "前往待轉位置", waiting_area_blocked: "待轉區受阻", waiting_area_transfer_blocked: "待轉區內跨列受阻",
  right_turn_on_red_stop: "紅燈右轉前停妥",
  transit_stop: "公車到站服務",
};
export const RIDER_ROLES = { operator: "騎士", passenger: "乘客" };
// rider_outcome events and agents[].rider_outcome: what happened to a motorcycle rider in a crash.
export const RIDER_OUTCOMES = { stayed: "留在車上", fell_with_bike: "連車倒地滑行", thrown_over: "拋飛越過", thrown_aside: "彈出落在路側" };
const IMPACT_SIDES = { front: "正面", side: "側面", rear: "後方" };
export const SENSOR_STATUS = { mount_damaged: "支架受損", mount_unavailable: "無法取樣" };
// agents[].vehicle_failure.state (research/corridor-emergency-pullovers.mjs, corridor-world.mjs).
export const FAILURE_STATES = { seeking_refuge: "前往避車處", braking_in_lane: "就地煞停", awaiting_recovery: "停妥待救援", awaiting_route: "修復待重新上路" };
// observation.driver_visibility[].targets[].status (docs/weather-visibility-validation.md).
export const VISIBILITY_STATUS = { visible: "可見", attenuated: "光學衰減", occluded: "遮蔽", outside_view: "視野外",
  target_unavailable: "目標不在", observer_unavailable: "觀察者不在" };
const lanes = list => (list ?? []).join("、");
const CLEARANCE_REASONS = { source_clearance: "原車道間距不足", target_clearance: "目標車道間距不足", target_leader: "目標車道前車過近", target_follower: "目標車道後車過近" };
const EMERGENCY_EVENT_LABELS = {
  emergency_signal_changed: "緊急車輛警示變更", emergency_warning_noticed: "駕駛察覺緊急車輛",
  emergency_driver_ready: "駕駛準備讓行", emergency_warning_cleared: "駕駛的緊急警示解除",
  emergency_signal_priority_phase: "緊急號誌優先時相", emergency_junction_request: "緊急車輛請求通過",
  emergency_junction_released: "緊急車輛通過請求解除", emergency_yield_lane_change: "讓緊急車輛換道",
};
const WAITING_AREA_EVENT_LABELS = {
  box_reserved: "保留待轉車位", box_enter: "抵達待轉車位", box_release: "開始第二段轉向",
  box_clear: "清空待轉車位", box_interrupted: "待轉車輛由物理端接管",
  box_transfer_start: "開始待轉區內跨列", box_transfer_end: "完成待轉區內跨列",
};
const uniqueIds = ids => [...new Set(ids.filter(id => typeof id === "string" && id))];

// Map core and sandbox events to a short, typed record for the event panel and 3D markers.
export function describeEvent(event) {
  // Everyone the event names, so clicking it can select any of them (first is the subject).
  const ids = uniqueIds([...(event.agent_ids ?? []), event.agent_id,
    event.object_id ? `object:${event.object_id}` : null, event.tow_vehicle_id, event.priority_agent_id,
    event.emergency_agent_id, event.responder_id, event.blocker_id, event.lead_vehicle_id, event.following_agent_id,
    event.through_agent_id, event.train_id, ...(event.yielding_agent_ids ?? []), event.other_id]);
  const movementIds = uniqueIds([event.movement_id, ...(event.movement_ids ?? []), event.priority_movement_id,
    event.permitted_movement_id]);
  const base = { tick: event.tick, ids, movementIds, raw: event, position: event.position_m ?? null };
  if (event.type === "waiting_area_channel_choice") return { ...base, category: "control", label: "依等候狀況選擇待轉列",
    detail: [...ids, event.waiting_area_id, event.previous_channel_id === event.channel_id ? event.channel_id :
      `${event.previous_channel_id} → ${event.channel_id}`].filter(Boolean).join("・"), important: true };
  const emergencyLabel = Object.hasOwn(EMERGENCY_EVENT_LABELS, event.type) ? EMERGENCY_EVENT_LABELS[event.type] : null;
  if (emergencyLabel) {
    return { ...base, category: "control", label: emergencyLabel,
      detail: [...ids, ...movementIds, event.phase].filter(Boolean).join("・"), important: true };
  }
  if (Object.hasOwn(WAITING_AREA_EVENT_LABELS, event.type)) {
    const slot = Number.isInteger(event.slot) ? `第 ${event.slot + 1} 格` : null;
    const target = Number.isInteger(event.target_slot) ? `→ ${event.target_channel_id} 第 ${event.target_slot + 1} 格` : null;
    return { ...base, category: "control", label: WAITING_AREA_EVENT_LABELS[event.type],
      detail: [...ids, event.waiting_area_id, event.channel_id, slot, target, ...movementIds].filter(Boolean).join("・"), important: true };
  }
  if (event.type === "live_control") {
    const names = { demand: "車流", weather: "天氣", signals: "號誌時相", speed_limits: "速限", lane_types: "車種限制", clear_traffic: "清除車流" };
    return { ...base, category: "control", label: `你改了${names[event.reason] ?? "設定"}`, detail: "", important: false };
  }
  switch (event.type) {
    case "contact": {
      // Physics contacts carry crush per participant; show the deepest one.
      const damage = (event.damage ?? []).filter(Boolean);
      const crush = damage.reduce((worst, item) => item.crush_m > (worst?.crush_m ?? 0) ? item : worst, null);
      const zone = { front: "車頭", rear: "車尾", left: "左側", right: "右側" }[crush?.zone];
      const deltaV = damage.reduce((max, item) => Math.max(max, item.delta_v_mps ?? 0), 0);
      const severity = SEVERITY[event.severity];
      return { ...base, category: "collision", label: `${CONTACT_KINDS[event.kind] ?? "碰撞"}${severity ? `・${severity}` : ""}`
        + (damage.some(item => item.newly_disabled) ? "・致失能" : ""),
        detail: `${ids.join(" × ")}　相對速度 ${(event.relative_speed_mps ?? 0).toFixed(1)} m/s`
          + (crush ? `　${zone}凹陷 ${(crush.crush_m * 100).toFixed(0)} cm` : "")
          + (deltaV ? `　Δv ${deltaV.toFixed(1)} m/s` : "")
          + (event.dissipated_energy_j ? `　${(event.dissipated_energy_j / 1000).toFixed(1)} kJ` : ""), important: true };
    }
    case "rail_crossing_train_conflict":
      return { ...base, category: "collision", label: "平交道列車衝突",
        detail: `${event.train_id ?? ""} ↔ ${ids.join("、")}　${event.crossing_id ?? ""}`, important: true };
    case "rail_crossing_phase":
      return { ...base, category: "control", label: `平交道${RAIL_PHASES[event.phase] ?? event.phase ?? ""}`, detail: event.crossing_id ?? "",
        important: event.phase === "warning" || event.phase === "occupied" };
    case "rail_crossing_train_enter":
      return { ...base, category: "control", label: "列車進入平交道", detail: `${event.train_id ?? ""}　${event.crossing_id ?? ""}`, important: true };
    case "rail_crossing_enter":
      return { ...base, category: "control", label: "車輛通過平交道", detail: `${ids[0] ?? ""}　${event.crossing_id ?? ""}`, important: false };
    case "single_lane_phase":
      return { ...base, category: "control", label: event.movement_id ? "窄路放行" : "窄路放行結束",
        detail: `${event.section_id ?? ""}${event.movement_id ? `　${event.movement_id}` : ""}`, important: false };
    case "single_lane_response_priority":
      return { ...base, category: "control", label: !event.agent_id ? "窄路救援優先解除" :
        event.priority_basis === "driver_yield" ? "窄路駕駛讓救援車優先" : "窄路管制給予救援優先",
        detail: [...ids, event.section_id, ...movementIds].filter(Boolean).join("・"), important: Boolean(event.agent_id) };
    case "single_lane_enter":
      // Only the convoy leader counts as a meeting, so the metric is one per release, not one per vehicle.
      return { ...base, category: "meeting", label: "進入單線路段",
        detail: `${ids[0] ?? ""}　${event.section_id ?? ""}${event.convoy_index ? `・第 ${event.convoy_index} 輛` : ""}`, important: (event.convoy_index ?? 1) === 1 };
    case "safety_brake":
      return { ...base, category: "control", label: `安全煞停${WAIT_LABELS[event.reason] ? `（${WAIT_LABELS[event.reason]}）` : ""}`,
        detail: `${ids[0] ?? ""}${event.reason && !WAIT_LABELS[event.reason] ? `　${event.reason}` : ""}`, important: true };
    case "missed_exit":
      return { ...base, category: "swerve", label: "錯過出口",
        detail: `${ids[0] ?? ""}${event.requested_exit_lane_id ? `　原 ${event.requested_exit_lane_id}` : ""}${event.continuation_lane_id ? ` → 續行 ${event.continuation_lane_id}` : ""}`,
        important: true };
    case "yield_wait":
      return { ...base, category: "control", label: "讓行等待",
        detail: `${ids[0] ?? ""}　讓 ${event.priority_agent_id ?? event.priority_movement_id ?? ""}`
          + (Number.isFinite(event.predicted_arrival_s) ? `（${event.predicted_arrival_s.toFixed(1)} s 到達）` : ""), important: true };
    case "yield_pass":
      return { ...base, category: "control", label: "讓行後通過", detail: `${ids[0] ?? ""}${event.rule_id ? `　${event.rule_id}` : ""}`, important: false };
    case "road_incident_applied":
    case "road_incident_cleared": {
      const cleared = event.type.endsWith("cleared");
      return { ...base, category: "control", label: cleared ? "道路事故解除" : `道路事故${EFFECT_LABELS[event.effect] ?? ""}`,
        detail: `${event.incident_id ?? ""}　${INCIDENT_KINDS[event.kind] ?? event.kind ?? ""}　${lanes(event.lane_ids)}${event.updated ? "　更新" : ""}`,
        important: !cleared && (event.effect === "closed" || event.effect === "restricted"), laneIds: event.lane_ids ?? [] };
    }
    case "lane_closed":
    case "lane_reopened":
      return { ...base, category: "control", label: event.type === "lane_closed" ? "車道封閉" : "車道恢復", detail: event.lane_id ?? "",
        important: event.type === "lane_closed", laneIds: event.lane_id ? [event.lane_id] : [] };
    case "signal_fault_started":
    case "signal_fault_cleared":
      return { ...base, category: "control", label: event.type === "signal_fault_started" ? "號誌故障" : "號誌恢復",
        detail: [event.signal_group_id, event.fault_id].filter(Boolean).join("・"), important: true };
    case "surface_patch_applied":
    case "surface_patch_cleared": {
      const cleared = event.type.endsWith("cleared");
      return { ...base, category: "control", label: cleared ? "路面污染清除" : `路面污染（${PATCH_KINDS[event.kind] ?? event.kind ?? ""}）`,
        detail: `${event.patch_id ?? ""}${event.updated ? "　更新" : ""}`, important: !cleared, patchId: event.patch_id };
    }
    case "vehicle_cleared":
      return { ...base, category: "collision", label: "事故車清除", marker: "cleared",
        detail: `${ids[0] ?? ""}${event.blocked_lane_ids?.length ? `　恢復 ${lanes(event.blocked_lane_ids)}` : ""}`, important: true };
    case "physics_object_spawned":
      return { ...base, category: "collision",
        label: { detached_component: "脫落零件飛出", debris: "散落物", obstruction: "障礙物闖入" }[event.kind] ?? "物體出現",
        detail: `${event.object_id ?? ""}${event.source_agent_id ? ` ← ${event.source_agent_id}${event.source_component_id ? `/${event.source_component_id}` : ""}` : ""}`
          + (event.blocked_lane_ids?.length ? `　阻塞 ${lanes(event.blocked_lane_ids)}` : ""), important: true };
    case "physics_object_motion":
      return { ...base, category: "other", label: event.physics_state === "settled" ? "物體停穩" : "物體移動",
        detail: event.object_id ?? "", important: false };
    case "physics_object_cleared":
      return { ...base, category: "collision", label: "物體清除", detail: event.object_id ?? "", important: true };
    case "vehicle_component_state":
      return { ...base, category: "collision", label: `零件${COMPONENT_STATES[event.state] ?? event.state ?? ""}`,
        detail: `${ids[0] ?? ""}　${event.component_id ?? event.kind ?? ""}`, important: event.state !== "intact" };
    case "vehicle_tow_attached":
    case "vehicle_tow_released":
      return { ...base, category: "control",
        label: event.type.endsWith("attached") ? "拖吊掛上" : "拖吊放開", detail: `${ids[0] ?? ""}${event.tow_vehicle_id ? ` ← ${event.tow_vehicle_id}` : ""}`,
        important: true };
    case "vehicle_physics_motion":
    case "pedestrian_physics_motion":
      return { ...base, category: "other", label: event.takeover ? "物理接管" : "物理運動", detail: ids[0] ?? "", important: !!event.takeover };
    case "pedestrian_physics_settled":
      return { ...base, category: "collision", label: "行人倒地", detail: ids[0] ?? "", important: true };
    case "pedestrian_physics_cleared":
      return { ...base, category: "collision", label: "行人移除", detail: ids[0] ?? "", important: false };
    case "lane_enter":
      return { ...base, category: "flow", label: "進入車道", detail: `${ids[0] ?? ""} → ${event.lane_id ?? ""}`, important: false };
    case "transit_stop_arrive":
    case "transit_stop_depart":
      return { ...base, category: "control", label: event.type.endsWith("arrive") ? "公車到站" : "公車離站",
        detail: `${ids[0] ?? ""}　${event.stop_id}`, important: true };
    case "transit_service_interrupted":
      return { ...base, category: "control", label: "公車服務中斷",
        detail: `${ids[0] ?? ""}　${event.remaining_stop_ids?.join("、") ?? ""}`, important: true };
    case "movement_enter":
      return { ...base, category: "flow", label: "進入路口", detail: `${ids[0] ?? ""} → ${event.movement_id ?? ""}`, important: false };
    case "merge_zone_enter":
      return { ...base, category: "flow", label: "進入匯流區", detail: `${ids[0] ?? ""}${event.zone_id ? `　${event.zone_id}` : ""}`, important: false };
    case "pedestrian_requested":
      return { ...base, category: "flow", label: "行人需求", detail: ids[0] ?? "", important: false };
    case "pedestrian_crosswalk_enter":
    case "pedestrian_crosswalk_exit":
      return { ...base, category: "flow", label: event.type.endsWith("enter") ? "行人進入行穿線" : "行人離開行穿線",
        detail: `${ids[0] ?? ""}${event.crosswalk_id ? `　${event.crosswalk_id}` : ""}`, important: event.type.endsWith("enter") };
    case "rider_separated":
      return { ...base, category: "collision", label: `${RIDER_ROLES[event.rider_role] ?? "騎士"}分離`,
        detail: `${ids[0] ?? ""}${event.source_vehicle_id ? ` ← ${event.source_vehicle_id}` : ""}`, important: true };
    case "rider_outcome":
      return { ...base, category: "collision", label: `騎士${RIDER_OUTCOMES[event.outcome] ?? event.outcome ?? ""}`,
        detail: `${ids[0] ?? ""}${event.impact ? `　${IMPACT_SIDES[event.impact] ?? event.impact}受撞` : ""}` +
          `${Number.isFinite(event.closing_speed_mps) ? `　${(event.closing_speed_mps * 3.6).toFixed(0)} km/h` : ""}`,
        important: event.outcome !== "stayed" };
    case "rider_landed":
      return { ...base, category: "collision", label: "騎士落地",
        detail: `${ids[0] ?? ""}${Number.isFinite(event.throw_distance_m) ? `　拋出 ${event.throw_distance_m.toFixed(1)} m` : ""}` +
          `${Number.isFinite(event.airtime_s) ? `・滯空 ${event.airtime_s.toFixed(2)} s` : ""}`, important: false };
    case "rider_at_rest":
      return { ...base, category: "collision", label: "騎士停止",
        detail: `${ids[0] ?? ""}${Number.isFinite(event.travel_m) ? `　距撞擊點 ${event.travel_m.toFixed(1)} m` : ""}`, important: false };
    case "contact_sustained":
      return { ...base, category: "other", label: "持續接觸", detail: ids.join(" × "), important: false };
    case "vehicle_failure":
      return { ...base, category: "control", label: event.state === "braking_in_lane" ? "行駛故障・就地煞停" : "行駛故障・前往避車處",
        detail: `${ids[0] ?? ""}${event.pullover_id ? `　→ ${event.pullover_id}` : ""}${Number.isFinite(event.max_speed_mps) ? `　上限 ${(event.max_speed_mps * 3.6).toFixed(0)} km/h` : ""}`,
        important: true };
    case "vehicle_failure_stop":
      return { ...base, category: "control", label: "故障車停妥", detail: `${ids[0] ?? ""}${event.pullover_id ? `　${event.pullover_id}` : event.lane_id ? `　${event.lane_id}` : ""}`,
        important: false };
    case "vehicle_repair":
      return { ...base, category: "control", label: "故障排除", detail: ids[0] ?? "", important: false };
    case "vehicle_physics_return":
      return { ...base, category: "control", label: "物理接管交回交通", detail: `${ids[0] ?? ""}${event.lane_id ? `　${event.lane_id}` : ""}`, important: false };
    case "vehicle_reentry":
      return { ...base, category: "flow", label: "故障車重新上路", detail: `${ids[0] ?? ""}${event.end_lane_id ? ` → ${event.end_lane_id}` : ""}`, important: false };
    case "vehicle_fault":
      return { ...base, category: "control", label: "車輛故障",
        detail: `${ids[0] ?? ""}${event.fault_id ? `　${event.fault_id}` : ""}${event.kind ? `　${event.kind}` : ""}`, important: true };
    case "maneuver_start": {
      const type = event.maneuver?.type;
      const category = type === "pass_oncoming" || type === "yield_oncoming" || type === "pull_over" ? "meeting" : "swerve";
      return { ...base, category, label: MANEUVER_LABELS[type] ?? type ?? "側向操作",
        detail: `${ids[0] ?? ""}${event.maneuver?.reason_agent_id ? `　因 ${event.maneuver.reason_agent_id}` : ""}`, important: true };
    }
    case "maneuver_end":
      return { ...base, category: "swerve", label: `${MANEUVER_LABELS[event.maneuver?.type] ?? "操作"}結束`, detail: ids[0] ?? "", important: false };
    case "meeting_resolved":
      return { ...base, category: "meeting", label: "會車完成", detail: ids.join(" ↔ "), important: false };
    case "lane_change_intent":
    case "lane_change_start":
    case "lane_change_end": {
      const phase = event.type.slice("lane_change_".length);
      const queue = event.trigger === "stopped-queue";
      const prohibited = event.marking_crossing === "prohibited";
      const label = prohibited ? { intent: "準備跨越實線", start: "跨越實線換道", end: "跨越實線完成" }[phase]
        : queue ? { intent: "準備繞越車列", start: "繞越停等車列", end: "繞越完成" }[phase]
        : event.obstruction_id && phase !== "end" ? (phase === "start" ? "換道閃避" : "準備換道")
        : { intent: "準備換道", start: "開始換道", end: "換道完成" }[phase];
      return { ...base, category: prohibited && phase === "start" ? "control" : "swerve", label,
        detail: `${ids[0] ?? ""}${event.obstruction_id ? `　障礙 ${event.obstruction_id}` : ""}`
          + (event.source_lane_id && event.target_lane_id ? `　${event.source_lane_id}→${event.target_lane_id}` : "")
          + (event.lead_vehicle_id ? `　前車 ${event.lead_vehicle_id}` : ""),
        important: phase === "start" || (phase === "intent" && (queue || prohibited)) };
    }
    case "lane_change_blocked":
      return { ...base, category: "swerve", label: event.reason === "temporary_marking" ? "換道受阻（施工標線）" : "換道受阻",
        detail: `${ids[0] ?? ""}${event.obstruction_id ? `　障礙 ${event.obstruction_id}` : ""}${event.zone_id ? `　區段 ${event.zone_id}` : ""}`
          + (event.restriction_ids?.length ? `　規則 ${event.restriction_ids.join("、")}` : "")
          + (CLEARANCE_REASONS[event.reason] ? `　${CLEARANCE_REASONS[event.reason]}` : "")
          + (event.blocker_id ? `　受 ${event.blocker_id} 阻` : "")
          + (Number.isFinite(event.gap_m) && Number.isFinite(event.required_gap_m) ? `（間距 ${event.gap_m.toFixed(0)}/${event.required_gap_m.toFixed(0)} m）` : ""),
        important: true };
    case "lane_change_restriction_activated":
    case "lane_change_restriction_released":
      return { ...base, category: "control", label: event.type.endsWith("activated") ? "施工標線生效" : "施工標線解除",
        detail: `${event.restriction_id ?? ""}${event.zone_id ? `　區段 ${event.zone_id}` : ""}`, important: event.type.endsWith("activated") };
    case "vehicle_disabled":
      return { ...base, category: "collision", label: "車輛失去行駛能力", marker: "disabled",
        detail: `${ids[0] ?? ""}${event.blocked_lane_ids?.length ? `　阻塞 ${lanes(event.blocked_lane_ids)}` : event.lane_id ? `　阻塞 ${event.lane_id}` : ""}`, important: true };
    case "deadlock_resolved":
      return { ...base, category: "flow", label: "解除互卡", detail: `${event.agent_id ?? ""} 緩慢穿越 ${event.through_agent_id ?? ""}（${(event.agent_ids ?? []).length} 車循環等待）`, important: true };
    case "stop_sign_full_stop":
      return { ...base, category: "control", label: event.turn_on_red ? "紅燈停妥後右轉" : "STOP 停妥", detail: `${ids[0] ?? ""}　停 ${event.stopped_ticks ?? "?"} 步`, important: false };
    case "stop_sign_compliance_decision":
      return { ...base, category: "control", label: event.decision === "rolling_stop" ? "停讓線滑行意圖" : "停讓線完全停車意圖",
        detail: [...ids, ...movementIds].join("・"), important: false };
    case "stop_sign_roll_blocked":
      return { ...base, category: "control", label: "滑行越線受阻",
        detail: [...ids, ...movementIds, WAIT_LABELS[event.reason] ?? event.reason].filter(Boolean).join("・"), important: false };
    case "stop_sign_violation":
      return { ...base, category: "control", label: event.signal_group_id ? "閃紅未停越線" : "STOP 未停越線",
        detail: [...ids, ...movementIds, Number.isFinite(event.speed_mps) ? `${event.speed_mps.toFixed(1)} m/s` : null].filter(Boolean).join("・"), important: true };
    case "lane_marking_decision":
      return { ...base, category: "control", label: event.decision === "attempt_crossing" ? "嘗試跨越實線" : "遵守禁跨標線",
        detail: [...ids, event.zone_id].filter(Boolean).join("・"), important: false };
    case "lane_marking_crossed":
      return { ...base, category: "control", label: "車身中心跨越實線",
        detail: [...ids, event.source_lane_id, event.target_lane_id].filter(Boolean).join("・"), important: true };
    case "right_turn_on_red_full_stop":
      return { ...base, category: "control", label: "紅燈右轉前已停妥",
        detail: [...ids, ...movementIds, event.signal_group_id].filter(Boolean).join("・"), important: true };
    case "reroute":
      return { ...base, category: "flow", label: "改道", detail: `${ids[0] ?? ""}　${(event.lane_ids ?? []).join(" → ")}`, important: false };
    case "traffic_cleared":
      return { ...base, category: "flow", label: "清除車流", detail: `移除 ${event.count ?? 0} 個用路人`, important: true };
    case "stop_sign_pass":
      return { ...base, category: "control", label: event.all_way_stop_id ? "四向 STOP 通過" : "STOP 通過",
        detail: `${ids[0] ?? ""}${event.all_way_stop_id ? `　${event.all_way_stop_id}` : ""}`, important: false };
    case "signal_pass":
      if (event.entry_source === "right_turn_on_red") return { ...base, category: "control", label: "依規則紅燈右轉",
        detail: [...ids, ...movementIds, event.signal_group_id].filter(Boolean).join("・"), important: true };
      return { ...base, category: "control", label: event.signal_state?.startsWith("flashing") ? `閃光號誌通過（${event.signal_state === "flashing_red" ? "閃紅" : "閃黃"}）`
        : event.signal_state === "permissive_green" ? "號誌通過（需讓行綠燈）" : "號誌通過",
        detail: `${ids[0] ?? ""}${event.signal_state === "permissive_green" && event.signal_group_id ? `　${event.signal_group_id}` : ""}`, important: false };
    case "junction_stop":
      return { ...base, category: "control", label: "路口停讓", detail: `${ids[0] ?? ""}${event.junction_id ? `　${event.junction_id}` : ""}`, important: false };
    case "junction_pass":
      return { ...base, category: "control", label: event.control_mode === "congestion_alternation" ? "交互放行" : "路口通過",
        detail: `${ids[0] ?? ""}${event.junction_id ? `　${event.junction_id}` : ""}`, important: event.control_mode === "congestion_alternation" };
    case "roadside_stop_cleared": {
      const obstruction = event.roadside_stop_kind === "obstruction";
      return { ...base, category: "control", label: obstruction ? "障礙排除" : "路邊車駛離",
        detail: `${ids[0] ?? event.roadside_stop_id ?? ""}${event.lane_id ? `　${event.lane_id}` : ""}`, important: obstruction };
    }
    case "near_miss":
      return { ...base, category: "collision", label: `險撞・TTC ${Number(event.ttc_s ?? 0).toFixed(1)} s`, detail: ids.join(" → "), important: false };
    case "scripted_brake":
      return { ...base, category: "control", label: "前車急煞（腳本）", detail: ids[0] ?? "", important: true };
    case "wreck_cleared":
      return { ...base, category: "collision", label: "事故車清除", marker: "cleared", detail: ids.join("、"), important: true };
    case "red_light_violation":
      return { ...base, category: "control", label: "闖紅燈", detail: ids[0] ?? "", important: true };
    // Pedestrian red entries (research/corridor-crossings.mjs): stepping off the kerb on red, then the first step into
    // a conflict band with a vehicle movement.
    case "pedestrian_signal_violation":
      return { ...base, category: "control", label: "行人闖紅燈",
        detail: `${ids[0] ?? ""}　${event.crosswalk_id ?? ""}${event.signal_group_id ? `　${event.signal_group_id}` : ""}${event.signal_state ? ` ${event.signal_state}` : ""}`,
        important: true };
    case "pedestrian_conflict_entry":
      return { ...base, category: "control", label: "行人進入衝突區",
        detail: `${ids[0] ?? ""}　${event.crosswalk_id ?? ""}${event.movement_ids?.length ? `　動線 ${event.movement_ids.join("、")}` : ""}`, important: true };
    // G32 AV interaction (closed_loop.interaction, native/core/world/README.md): `agent_id` is the driver, `other_id` the hazard.
    case "interaction_intrusion":
      return { ...base, category: "swerve", label: "預測側向侵入",
        detail: `${event.agent_id ?? ""} ← ${event.other_id ?? ""}`
          + (Number.isFinite(event.predicted_intrusion_m) ? `　預測侵入 ${event.predicted_intrusion_m.toFixed(2)} m` : "")
          + (Number.isFinite(event.inward_speed_mps) ? `　向內 ${event.inward_speed_mps.toFixed(2)} m/s` : ""), important: true };
    case "interaction_perceived":
      return { ...base, category: "control", label: "駕駛察覺並開始反應",
        detail: `${event.agent_id ?? ""} ← ${event.other_id ?? ""}`, important: true };
    case "interaction_sidestep":
      return { ...base, category: "swerve", label: "側移閃避", detail: `${event.agent_id ?? ""} ← ${event.other_id ?? ""}`, important: true };
    case "spawn":
    case "despawn":
    case "arrival_requested":
    case "exit":
      return { ...base, category: "flow", label: { spawn: "進場", despawn: "離場", arrival_requested: "需求", exit: "離場" }[event.type],
        detail: `${ids[0] ?? ""}${event.end_lane_id ? `　經 ${event.end_lane_id}` : ""}`
          + (event.reason && event.reason !== "route_completed" && event.type === "despawn" ? `　${event.reason}` : ""), important: false };
    default:
      // G27 R28: in "off" runs a vehicle that cannot stop records a typed overrun (`<reason>_overrun`, research/corridor-overrun.mjs) in place of
      // safety_brake, which only "pre-g27" streams carry.
      if (/_overrun$/.test(event.type ?? "")) return { ...base, category: "control", label: `停不下（含越線）${WAIT_LABELS[event.reason] ? `（${WAIT_LABELS[event.reason]}）` : ""}`,
        detail: `${ids[0] ?? ""}${event.reason && !WAIT_LABELS[event.reason] ? `　${event.reason}` : ""}`, important: true };
      return { ...base, category: "other", label: event.type ?? "事件", detail: ids.join("、"), important: false };
  }
}

// Where an event happened, for focus and markers: its own position, then the agents or objects it names, then
// the map feature it refers to (crossing, surface patch, lane, single-lane section, sensor).
export function eventActor(observation, id) {
  if (!id) return null;
  const object = id.startsWith("object:");
  const rows = object ? observation?.objects ?? observation?.physics_objects : observation?.agents;
  return rows?.find(item => item.id === (object ? id.slice(7) : id) && item.valid !== false && Array.isArray(item.position_m)) ?? null;
}

export function eventMovementPath(scene, id) {
  if (!id) return null;
  const path = scene?.map?.movements?.find(item => item.id === id)?.path_m;
  return path?.length ? path : null;
}

const eventPoint = p => Array.isArray(p) ? [p[0], p[1], p[2] ?? 0] : null;
// Arc-length point of a polyline. Its middle vertex need not be near its middle by distance.
const eventPointAlong = (line, s) => !line?.length ? null : line.length === 1 ? eventPoint(line[0])
  : eventPoint(poseAlong(line, s ?? polylineLength(line) / 2).position);

export function matchesEventSearch(event, query) {
  if (!query) return true;
  const searchable = [event.label, event.detail, event.raw?.type, event.raw?.reason, ...(event.ids ?? []),
    ...(event.movementIds ?? [])].join(" ").toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every(term => searchable.includes(term));
}

export function resolveEventFocus(event, scene, observation, { actorId, movementId } = {}) {
  const selectedId = movementId ? null : actorId ?? event.ids?.find(id => eventActor(observation, id)) ?? event.ids?.[0] ?? null;
  const actor = eventActor(observation, selectedId);
  const movementPath = movementId ? eventMovementPath(scene, movementId) : null;
  const position = movementId ? eventPointAlong(movementPath)
    : (actorId ? eventPoint(actor?.position_m) : null) ??
      resolveEventPosition(event, scene, observation) ?? eventPoint(actor?.position_m);
  return { actorId: selectedId, actorPresent: !!actor, waitReason: actor?.wait_reason, movementPath, position };
}

export function resolveEventPosition(described, scene, observation) {
  if (described.position) return eventPoint(described.position);
  const event = described.raw ?? {};
  const map = scene?.map ?? {};
  for (const id of described.ids ?? []) {
    const body = eventActor(observation, id);
    if (body) return eventPoint(body.position_m);
  }
  const movementMid = id => eventPointAlong(eventMovementPath(scene, id));
  if (event.crossing_id) {
    const crossing = map.rail_crossings?.find(item => item.id === event.crossing_id);
    const path = eventMovementPath(scene, crossing?.movement_ids?.[0]);
    if (path?.length) return eventPoint(path[0]);
  }
  if (event.crosswalk_id) {
    const crossing = map.crosswalks?.find(item => item.id === event.crosswalk_id);
    const line = crossing?.path_m ?? crossing?.polygon_m;
    if (line?.length) return eventPointAlong(line);
  }
  if (event.patch_id) {
    const patch = observation?.surface_patches?.find(item => item.id === event.patch_id);
    if (patch) return patch.min_m.map((value, axis) => (value + patch.max_m[axis]) / 2);
  }
  const laneIds = [...(described.laneIds ?? []), event.lane_id, ...(event.blocked_lane_ids ?? [])].filter(Boolean);
  for (const id of laneIds) {
    const line = map.lanes?.find(item => item.id === id)?.centerline_m;
    if (line?.length) return eventPointAlong(line);
  }
  if (event.section_id) {
    const section = map.single_lane_sections?.find(item => item.id === event.section_id);
    const mid = movementMid(event.movement_id ?? section?.movement_ids?.[0]);
    if (mid) return mid;
  }
  const zoneId = event.zone_id ?? map.lane_change_restrictions?.find(item => item.id === event.restriction_id)?.zone_id;
  const zone = zoneId && map.lane_change_zones?.find(item => item.id === zoneId);
  const zoneLine = zone && map.lanes?.find(item => item.id === zone.source_lane_id)?.centerline_m;
  if (zoneLine?.length) {
    const range = zone.source_s_m;
    // source_s_m is either [start, end] or the full station list of the zone.
    return eventPointAlong(zoneLine, Array.isArray(range) && range.length ? (range[0] + range[range.length - 1]) / 2 : undefined);
  }
  for (const id of described.movementIds ?? []) {
    const position = movementMid(id);
    if (position) return position;
  }
  if (event.sensor_id) return eventPoint(scene?.range_sensors?.sensors?.find(item => item.id === event.sensor_id)?.position_m);
  return null;
}

// Radars and lidars report silently: a lost target is just an empty detection list. Turn changes in the
// per-sensor return count into events, so a rain dropout shows up in the event list.
export class SensorWatch {
  constructor() { this.counts = new Map(); this.statuses = new Map(); this.sight = new Map(); }
  update(observation, tick) {
    const out = [];
    for (const measurement of observation?.range_measurements ?? []) {
      // A mount that becomes damaged (or recovers) is reported once, for any sensor type.
      const { sensor_id, mount_agent_id } = measurement;
      const capture = measurement.tick ?? tick;
      const available = measurement.available_tick ?? tick;
      const timing = { sensor_id, capture_tick: capture, available_tick: available };
      const latency = capture === available ? "" : `・第 ${capture} 步取樣，第 ${available} 步送達`;
      const status = measurement.status ?? null;
      const was = this.statuses.get(sensor_id);
      this.statuses.set(sensor_id, status);
      if ((status === "mount_damaged" && was !== status) || (was === "mount_damaged" && !status)) {
        out.push({ tick, ids: mount_agent_id ? [mount_agent_id] : [],
          raw: { type: status === "mount_damaged" ? "sensor_mount_damaged" : "sensor_mount_restored", ...timing },
          position: null, category: status === "mount_damaged" ? "collision" : "control",
          label: status === "mount_damaged" ? `${measurement.type === "lidar" ? "光達" : "雷達"}支架受損` : "感測器恢復取樣",
          detail: `${sensor_id}${latency}`, important: status === "mount_damaged" });
      }
      if (status === "mount_damaged" || status === "mount_unavailable") {
        this.counts.delete(sensor_id);
        continue;
      }
      // Radar only: lidar returns come and go with every passing vehicle.
      if (measurement.type !== "radar") continue;
      const list = measurement.detections;
      if (!Array.isArray(list)) continue;
      const count = list.filter(hit => hit?.return_kind !== "rain_clutter").length;
      const before = this.counts.get(sensor_id);
      this.counts.set(sensor_id, count);
      if (before === undefined || (before > 0) === (count > 0)) continue;
      const ambient = capture === tick ? observation.weather?.ambient?.condition : null;
      out.push({ tick, ids: mount_agent_id ? [mount_agent_id] : [], raw: { type: count ? "sensor_target_regained" : "sensor_target_lost", ...timing },
        position: null, category: "control", label: count ? "雷達恢復偵測" : "雷達失去目標",
        detail: `${sensor_id}${latency}${ambient && ambient !== "clear" ? `　${ambient}` : ""}`, important: !count });
    }
    // Driver line of sight: report when a target becomes visible or stops being visible (fog, blockers, view cone).
    // Unavailable observers or targets (not yet spawned, cleared) are not changes of sight.
    for (const view of observation?.driver_visibility ?? []) {
      if (view.status !== "ok") continue;
      for (const target of view.targets ?? []) {
        if (target.status === "target_unavailable") continue;
        const key = `${view.observer_id}|${target.target_id}`;
        const visible = target.status === "visible";
        const before = this.sight.get(key);
        this.sight.set(key, visible);
        if (before === undefined || before === visible) continue;
        out.push({ tick, ids: [view.agent_id, target.target_id].filter(Boolean), raw: { type: visible ? "sight_regained" : "sight_lost", ...target },
          position: null, category: "control", label: visible ? "駕駛看見目標" : `視線${VISIBILITY_STATUS[target.status] ?? target.status}`,
          detail: `${view.agent_id ?? view.observer_id} → ${target.target_id}${target.blocker_ids?.length ? `　遮蔽 ${target.blocker_ids.join("、")}` : ""}`,
          important: !visible });
      }
    }
    return out;
  }
}

export const EVENT_COLORS ={ collision: "#ff4b3a", swerve: "#4fc3d9", meeting: "#b08ae0", control: "#e0b65a", flow: "#8c968f", other: "#c8c3b4" };

// Positions of lidar returns and radar detections in world coordinates (static sensors and posed measurements).
export function measurementPoints(scene, observation) {
  const sensors = new Map((scene?.range_sensors?.sensors ?? []).map(sensor => [sensor.id, sensor]));
  const points = [];
  for (const measurement of observation?.range_measurements ?? []) {
    if (measurement.status === "mount_unavailable") continue;
    let toWorld = null;
    if (measurement.pose?.position_m && measurement.pose?.basis_enu) {
      const { position_m: origin, basis_enu: [f, l, u] } = measurement.pose;
      toWorld = ([x, y, z]) => origin.map((value, i) => value + x * f[i] + y * l[i] + z * u[i]);
    } else {
      const sensor = sensors.get(measurement.sensor_id);
      if (sensor?.position_m && Number.isFinite(sensor.yaw_rad)) {
        const cos = Math.cos(sensor.yaw_rad);
        const sin = Math.sin(sensor.yaw_rad);
        const [e, n, u] = sensor.position_m;
        toWorld = ([x, y, z]) => [e + cos * x - sin * y, n + sin * x + cos * y, u + z];
      }
    }
    if (!toWorld) continue;
    const lidar = measurement.type === "lidar";
    for (const reading of (lidar ? measurement.points : measurement.detections) ?? []) {
      let local = reading.position_m;
      if (!lidar && Number.isFinite(reading.range_m)) {
        const horizontal = reading.range_m * Math.cos(reading.elevation_rad ?? 0);
        local = [horizontal * Math.cos(reading.azimuth_rad ?? 0), horizontal * Math.sin(reading.azimuth_rad ?? 0), reading.range_m * Math.sin(reading.elevation_rad ?? 0)];
      }
      if (Array.isArray(local)) points.push({ type: measurement.type, position: toWorld(local) });
    }
  }
  return points;
}
