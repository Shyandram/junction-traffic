// Plain names for the experiment results' metric and parameter codes. Display only: values, CSV columns and file names keep the
// codes, the codes stay available as tooltips, and anything not listed here is shown as it is.
import { COMMON_SETTINGS, SCENARIOS } from "../../sandbox/scenarios.js";
import { MANEUVER_LABELS, RIDER_OUTCOMES } from "../sources/common.js";

const METRICS = {
  // sandbox totals
  agents: "結束時場上車輛數", pedestrians: "結束時場上行人數", averageSpeed: "平均速率", stopped: "結束時停著的車輛數",
  completed: "完成行程的車輛數", meanTravel: "平均旅行時間", "contacts.touch": "擦撞次數", "contacts.minor": "輕度碰撞次數",
  "contacts.severe": "嚴重碰撞次數", nearMisses: "險象次數", meetings: "會車次數", activeMeetings: "結束時仍在會車的組數",
  violations: "違規次數", pending: "場外排隊等待進場的車輛數", duration_s: "模擬時長", "agents.seen": "出現過的物件數",
  "agents.final": "結束時場上物件數",
  "flow.finished": "走完的車", "flow.not_entered": "沒能進場", "flow.stuck_at_end": "停超過 3 分鐘", "flow.incidents": "事故（起）",
  // measures computed from a replay (lab/traffic-measures.mjs)
  "traffic.throughput_veh_h": "通過流量", "traffic.completed_count": "完成行程的車輛數", "traffic.travel_time_mean_s": "平均旅行時間",
  "traffic.delay_mean_s": "平均延滯", "traffic.mean_speed_kmh": "平均速率", "traffic.queue_max_m": "最長車隊",
  "traffic.stops_per_vehicle": "每車停車次數", "traffic.contact_count": "接觸紀錄（筆）", "traffic.incident_count": "事故（起）", "traffic.tolerated_touch_count": "容許輕觸次數",
  "traffic.red_light_violation_count": "闖紅燈次數", "traffic.stop_line_violation_count": "未停車就越過停止線次數",
  "traffic.ego.min_ttc_s": "自車最小碰撞時間", "traffic.ego.max_decel_mps2": "自車最大減速度",
  "traffic.ego.max_lat_accel_mps2": "自車最大橫向加速度",
};

const EVENTS = {
  contact: "接觸", spawn: "車輛進場", despawn: "車輛離場", near_miss: "險象", maneuver_start: "避讓動作開始",
  maneuver_end: "避讓動作結束", rider_separated: "騎士離車", rider_landed: "騎士落地", rider_at_rest: "騎士停住",
  rider_outcome: "騎士結果判定", wreck_cleared: "事故車排除",
};

// Names with an id or a type in them.
const FAMILIES = [
  [/^traffic\.lane\.(.+)\.mean_speed_kmh$/, id => `車道 ${id} 平均速率`],
  [/^traffic\.exit\.(.+)\.throughput_veh_h$/, id => `出口 ${id} 通過流量`],
  [/^traffic\.queue\.(.+)\.max_m$/, id => `車道 ${id} 最長車隊`],
  [/^events\.(.+)$/, type => `事件次數：${EVENTS[type] ?? type}`],
  [/^rider\.(.+)$/, id => `騎士結果：${RIDER_OUTCOMES[id] ?? (id === "other" ? "其他" : id)}`],
  [/^maneuvers\.(.+)$/, id => `避讓次數：${MANEUVER_LABELS[id] ?? id}`],
  [/^agents\.seen\.(.+)$/, type => `出現過的物件數：${type}`],
];

export function metricLabel(name) {
  if (name === null || name === undefined) return "";
  if (Object.hasOwn(METRICS, name)) return METRICS[name];
  for (const [pattern, text] of FAMILIES) {
    const match = pattern.exec(name);
    if (match) return text(match[1]);
  }
  return String(name);
}

// A sandbox experiment's setting, named as in that scene's own form. One key can mean different things in different scenes
// and in core cases, so nothing is borrowed from another one: any other target keeps the raw key.
export function paramLabel(key, target = null) {
  if (target?.kind !== "sandbox") return String(key);
  const own = SCENARIOS.find(scene => scene.id === target.id)?.settings ?? [];
  return [...own, ...COMMON_SETTINGS].find(item => item.key === key)?.label ?? String(key);
}
