// What the 「自車資訊」 panel says, from the observation the port delivers (port/observation.mjs, place-observation.mjs). Only what is
// delivered: a field that is missing, or a code not listed here, reads 「沒有資料」. Pure, so that it is tested without a page.
import { WAIT_LABELS } from "./sources/common.js";
import { lengthText, speedNumber, speedText, speedUnit } from "./units.js";

export const NONE = "沒有資料";

export const LIGHT = { green: "綠燈", yellow: "黃燈", red: "紅燈", red_yellow: "紅黃燈（即將轉綠）", flashing_red: "閃紅燈", flashing_yellow: "閃黃燈", off: "號誌未亮" };
const TURN = { straight: "直行", left: "左轉", right: "右轉", u_turn: "迴轉" };
const CONTROL = { signal: "號誌管制", all_way_stop: "全向停車再開", stop: "停車再開", yield: "讓路", unsignalized: "無號誌路口", none: "沒有管制標示" };
// What the port's answer rests on (route.junction.basis).
const BASIS = { signal: "轉向讓行，不含燈色", sign: "依停車或讓路標誌", road_rank: "依道路等級，推定", core_rule: "模擬的路權規則，推定" };

// Why the core did not start a lane change (native/core/world/lane_change.cpp).
const REFUSED = {
  target_leader: "目標車道前方的車太近", target_follower: "目標車道後方的車太近", lane_change_cooldown: "剛換過道，稍等一下",
  outside_maneuver_window: "還沒到虛線", target_route_unavailable: "換過去就到不了出口",
  source_obstruction: "自己車道前方有障礙", source_progress: "自己車道前方距離不夠", source_clearance: "自己車道前方距離不夠",
  target_progress: "目標車道前方距離不夠", target_clearance: "目標車道前方距離不夠", target_closed: "目標車道封閉",
  no_room_left: "剩下的虛線不夠換完",
  lateral_target: "車在車道裡偏一邊，先按「置中」", lateral_offset: "車還沒回到車道中間", unavailable_zone: "這裡已經不能換道",
  temporary_marking: "這裡有臨時標線", target_control: "目標車道前方有管制", lateral_speed_entry: "這個車速下來不及橫移完",
};

// Why the car is held, and by whom: what the port tells (route.waiting_for) in the panel's words. A program gets the same sentence.
export function waitText(waiting) {
  if (!waiting) return null;
  const who = waiting.vehicle_id ? `waiting for ${waiting.vehicle_id}` : waiting.unseen_vehicle ? "waiting for an unseen vehicle" :
    waiting.light && LIGHT[waiting.light] ? waiting.light.replaceAll("_", " ") : null;
  return `${WAIT_LABELS[waiting.reason] ?? NONE}${who ? ` (${who})` : ""}`;
}

export function changeText(request) {
  if (!request) return null;
  return request.status === "started" ? "開始換道" : `沒有換道：${REFUSED[request.reason] ?? "現在換不過去"}`;
}

// Whether the car can ask to change to each side now: { zone, lane } where the car's zones allow it, else { zone: null, reason }.
export function laneChoices(observation, country = null) {
  const route = observation?.route, ego = observation?.ego;
  const choice = (side, name) => {
    const no = reason => ({ zone: null, lane: null, reason });
    if (!route) return no(NONE);
    if (route.junction?.inside || !ego?.lane_id) return no("在路口裡不能換道");
    const beside = route.lanes_beside;
    if (!beside?.length) return no("這段路同方向只有一條車道");
    const row = beside.find(one => one.side === side);
    if (!row) return no(`${name}邊沒有同方向的車道`);
    const s = ego.s_m;
    const zones = (route.lane_change_options ?? []).filter(one => one.target_lane_id === row.lane_id && !(s > one.source_s_m[1]))
      .sort((a, b) => a.source_s_m[0] - b.source_s_m[0]);
    if (zones.length) {
      const [zone] = zones;
      if (s < zone.source_s_m[0]) return no(`再往前 ${lengthText(Math.ceil(zone.source_s_m[0] - s), country, 0)}才能換`);
      // Whether it can be taken now is the core's answer, not the page's (lane_change_options[].accepted).
      return zone.accepted === false ? no(REFUSED[zone.refusal] ?? "現在換不過去") : { zone: zone.zone_id, lane: row.lane_id, reason: null };
    }
    return no(row.zone_id ? "可以換道的路段已經過了" : "這裡沒有可以換過去的虛線路段（實線，或路段太短）");
  };
  return { left: choice("left", "左"), right: choice("right", "右") };
}

export const sideText = (metres, country = null) => (!Number.isFinite(metres) ? NONE : Math.abs(metres) < 0.05 ? "置中" :
  `偏${metres > 0 ? "左" : "右"} ${lengthText(Math.abs(metres), country, 1)}`);

const distanceSaid = (value, country) => (Number.isFinite(value) ? lengthText(value, country) : NONE);
const known = (table, code) => table[code] ?? NONE;

// Whether the car gives way, as the port has it from the core's own lists.
function rightOfWay(junction) {
  if (junction?.priority === "unknown") return "沒有排先後，輪流通過";
  const answer = { has: "你不用讓", yields: "你要讓" }[junction?.priority];
  if (!answer) return NONE;
  return BASIS[junction.basis] ? `${answer}（${BASIS[junction.basis]}）` : answer;
}

function visibility(observation) {
  const objects = observation.objects;
  if (!observation.visibility || !Array.isArray(objects)) return NONE;
  const hidden = objects.filter(object => object.visible === false);
  const behind = hidden.filter(object => object.hidden_by === "building").length;
  const by = [behind ? `建築擋住 ${behind}` : "", hidden.length - behind ? `車輛或物件擋住 ${hidden.length - behind}` : ""].filter(Boolean).join("、");
  return `看得到 ${objects.length - hidden.length}，看不到 ${hidden.length}${by ? `（${by}）` : ""}` +
    (observation.visibility.buildings === "no_data" ? "；沒有建築資料，只算車輛遮擋" : "");
}

function ranging(measurements, metres) {
  const echoes = measurements.flatMap(row => row.detections ?? row.points ?? []);
  const nearest = Math.min(...echoes.map(echo => echo.range_m).filter(Number.isFinite));
  return echoes.length ? `${echoes.length} 個回波${Number.isFinite(nearest) ? `，最近 ${metres(nearest)}` : ""}` : "沒有回波";
}

// Those on a crossing, apart from those the driver cannot see.
function people(list) {
  if (!Array.isArray(list)) return NONE;
  const hidden = list.filter(one => one.visible === false).length;
  if (!list.length) return "上面沒有人";
  return `${list.length > hidden ? `看得到 ${list.length - hidden} 人` : "看不到人"}${hidden ? `，另有 ${hidden} 人被擋住` : ""}`;
}

// [name, value, alert?] rows of the panel. `limit` is the car's speed limit entry of the observation's route.
export function driveRows(observation, country) {
  const metres = value => distanceSaid(value, country);
  const speedSaid = value => (Number.isFinite(value) ? speedText(value, country) : NONE);
  const ego = observation?.ego, route = observation?.route;
  const junction = route?.junction, light = route?.signal, line = route?.stop_line, leader = route?.leader;
  const speed = ego?.speed_mps, limit = route?.speed_limit_mps;
  const limitBasis = { map: "地圖標示", assumed: "推定值" }[route?.speed_limit_basis];
  // The port writes null where there is none, and leaves out what it cannot say.
  const none = (value, words = "前面沒有") => (value === null ? words : NONE);
  const rows = [
    ["車速", speedSaid(speed), Number.isFinite(speed) && Number.isFinite(limit) && speed > limit + 0.3],
    ["速限", Number.isFinite(limit) ? `${speedSaid(limit)}${limitBasis ? `（${limitBasis}）` : ""}` : NONE],
    ["剩餘路線", metres(route?.remaining_route_m)],
    ["下一條停止線", line ? metres(line.distance_m) : none(line)],
    ["號誌", light ? `${known(LIGHT, light.state)}，距 ${metres(light.distance_m)}` +
      (Number.isFinite(light.remaining_s) ? `，剩 ${Math.ceil(light.remaining_s)} 秒` : "") : none(light), light?.state === "red" || light?.state === "flashing_red"],
    ["下一個路口", junction ? [junction.inside ? "路口內" : `距 ${metres(junction.distance_m)}`, known(TURN, junction.turn),
      known(CONTROL, junction.control)].join("，") : none(junction)],
    ...(junction === null ? [] : [["路權", rightOfWay(junction)]]),
  ];
  // null: the map's rules give way to some of where that vehicle may go and not to all, which its driver has not shown yet.
  const yielding = (junction?.traffic ?? []).filter(row => row.give_way === true);
  const unsure = junction?.priority_basis === "yield_rules" ? (junction.traffic ?? []).filter(row => row.give_way === null).length : 0;
  if (junction) {
    rows.push(["路口附近的車", junction.traffic?.length ? `${junction.traffic.length} 輛${yielding.length
      ? `，其中要讓的 ${yielding.length} 輛（最近 ${metres(Math.min(...yielding.map(row => row.distance_m)))}）` : ""}${unsure ? `，可能要讓的 ${unsure} 輛` : ""}` : "沒有", yielding.length + unsure > 0]);
  }
  // A car farther off than the port counts as around (route.around_m) is not one to drive by.
  const far = leader && leader.gap_m > route?.around_m;
  rows.push(["前車", far ? `前方沒有車（${lengthText(route.around_m, country, 0)}內）` : leader ? `間距 ${metres(leader.gap_m)}，${speedSaid(leader.speed_mps)}` : none(leader, "前方沒有車")]);
  // The port lists them nearest first: a second lane on a side is named as such.
  const seen = {};
  for (const lane of route?.lanes_beside ?? []) {
    const side = { left: "左側", right: "右側" }[lane.side];
    if (!side) continue;
    seen[side] = (seen[side] ?? 0) + 1;
    rows.push([`${side}${seen[side] > 1 ? `第 ${seen[side]} ` : ""}車道`, [["前方", lane.leader], ["後方", lane.follower]].map(([name, car]) => `${name}${car ? ` ${metres(Math.max(0, car.gap_m))}` : "無車"}`).join("，")]);
  }
  if (route) {
    const choices = laneChoices(observation, country);
    for (const [name, one] of [["換左車道", choices.left], ["換右車道", choices.right]]) rows.push([name, one.zone ? "可以" : one.reason]);
  }
  if (Number.isFinite(ego?.lateral_offset_m)) rows.push(["車道內位置", sideText(ego.lateral_offset_m, country)]);
  const walks = route?.crosswalks;
  rows.push(["行人穿越道", Array.isArray(walks) ? walks.length ? `距 ${metres(walks[0].distance_m)}，${people(walks[0].pedestrians)}` : `前方 ${lengthText(100, country, 0)}內沒有` : none(walks, "這趟沒有模擬行人")]);
  if (ego?.wait_reason) rows.push(["停等原因", route?.waiting_for ? waitText(route.waiting_for) : WAIT_LABELS[ego.wait_reason] ?? NONE]);
  rows.push(["看得到的車與物件", visibility(observation ?? {})]);
  if (observation?.range_measurements) rows.push(["前向雷達（假設規格）", ranging(observation.range_measurements, metres)]);
  return rows;
}

const circle = (centre, radius) => Array.from({ length: 25 }, (_, i) => [centre[0] + radius * Math.cos(i * Math.PI / 12),
  centre[1] + radius * Math.sin(i * Math.PI / 12), (centre[2] ?? 0) + 0.15]);

// Rings on the ground under the others: what the driver's eye can see, and what it cannot (dashed).
export function visibilityBands(observation) {
  return (observation?.objects ?? []).filter(object => typeof object.visible === "boolean" && Array.isArray(object.position_m))
    .map(object => ({ points: circle(object.position_m, Math.max(1.2, (object.length_m ?? 4) / 2 + 0.4)), width: object.visible ? 0.25 : 0.55,
      rgba: object.visible ? [0.45, 0.85, 0.9, 0.55] : [1, 0.55, 0.15, 0.95], lift: 0.1, ...(!object.visible && { dash: [1.2, 0.8] }) }));
}

export function endText(reason) {
  return { goal_reached: "抵達出口。", ego_collision: "發生碰撞，這趟駕駛結束。", ego_blocked: "停住太久（或被擋住），這趟駕駛結束。",
    time_limit: "模擬時間到。", scenario_ended: "車輛被移出場景，這趟駕駛結束。", engine_error: "模擬核心發生錯誤，這趟駕駛結束。" }[reason] ?? "這趟駕駛結束。";
}

// The phone's one line while driving. `violation`: text of one just committed; `behind`: the computer cannot keep up.
export function driveStrip(observation, { violation = null, behind = false, waiting = false, country = null } = {}) {
  const ego = observation?.ego, route = observation?.route, light = route?.signal;
  const speed = ego?.speed_mps, limit = route?.speed_limit_mps;
  const number = value => String(speedNumber(value, country) ?? "—");
  const warning = waiting ? "按 ▶ 開始" : ego?.off_road?.beyond_edge_m > 0 ? "開出路面" : ego?.on_route === false ? "偏離路線" : violation ??
    (Number.isFinite(speed) && Number.isFinite(limit) && speed > limit + 0.3 ? "超速" : behind ? "模擬偏慢" : null);
  return { speed: number(speed), limit: number(limit), unit: speedUnit(country), light: light ? `${known(LIGHT, light.state)} ${distanceSaid(light.distance_m, country)}` : null,
    state: light?.state ?? null, warning };
}
