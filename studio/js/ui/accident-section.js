// The 「事故影響與熱點」 part of the replay charts (user 2026-12-24): the flow before the first accident beside the whole run, and where
// contacts recur. The counting is ../accident-accounting.js, the same the measuring scripts use.
import { createAccidentLog, hotspots, HOTSPOT_NOTE, INCIDENT_GAP_S } from "../accident-accounting.js";
import { el } from "./forms.js";

const num = (value, digits = 1) => (Number.isFinite(value) ? value.toFixed(digits) : "—");

export async function accidentData(source, { isCancelled = () => false, onProgress = null, chunk = 200 } = {}) {
  const log = createAccidentLog({ stepS: source.stepSeconds });
  const decoder = new TextDecoder();
  for (let i = 0; i < source.frames.length; i++) {
    const { line } = source.frames[i];
    log.observe(JSON.parse(typeof line === "string" ? line : decoder.decode(line)));
    if (i % chunk === chunk - 1) {
      onProgress?.(i + 1, source.frames.length);
      await new Promise(resolve => setTimeout(resolve, 0));
      if (isCancelled()) return null;
    }
  }
  const run = log.result(), map = source.scenes[0]?.map;
  // one run: a place met once is listed too, and its interval says how little that is
  return { run, hotspots: map ? hotspots([run], map, { least: 1, limit: 8 }) : [] };
}

export function accidentSection({ run, hotspots: spots }) {
  const section = el("section", { class: "mech-section", "aria-label": "事故影響與熱點" }, el("h3", {}, "事故影響與熱點"));
  const rows = [["統計時間（秒）", "seconds", 0], ["走完的車輛（輛）", "served", 0], ["每小時走完（輛）", "served_per_hour", 0], ["平均旅行時間（秒）", "travel_time_mean_s", 1],
    ["平均停等車輛（輛）", "queue_mean", 1], ["車道被事故占住的時間比例", "blocked_time_share", 2], ["事故（起）", "incidents", 0], ["接觸紀錄（筆）", "touches", 0], ["兩兩接觸（次）", "contacts", 0]];
  section.append(el("table", { class: "mech-accidents" },
    el("tr", {}, el("th", {}, ""), el("th", {}, "沒有事故影響（第一起事故前）"), el("th", {}, "含事故（整段）")),
    rows.map(([name, key, digits]) => el("tr", {}, el("th", {}, name),
      el("td", {}, num(run.before_first_accident[key], digits)), el("td", {}, num(run.with_accidents[key], digits))))));
  section.append(el("p", { class: "hint", text: run.first_accident_s === null ? "整段沒有事故，兩欄相同。" :
    `第一起事故在 ${num(run.first_accident_s)} 秒；左欄只算那之前，時間較短、車流可能還沒穩定。拖吊或救援移離 ${run.removed_by_recovery} 輛（救援車輛不模擬、不顯示），輕碰撞自行移離 ${run.minor_contact_cleared} 輛，結束時仍在路上的事故車與傷者共 ${run.wrecks_left_at_end}。` }));
  section.append(el("p", { class: "hint", text: `事故：接觸串起來的車算同一起，彼此 ${INCIDENT_GAP_S} 秒沒有再接觸才算下一起（假設值）。接觸紀錄是核心寫下的原始筆數；兩兩接觸是一對車分開 1 秒以上再碰算一次，熱點用它。` }));
  section.append(el("h4", {}, "接觸熱點"), el("p", { class: "hint", text: HOTSPOT_NOTE }));
  if (!spots.length) section.append(el("p", { class: "mech-empty", role: "status", text: run.with_accidents.contacts ? "接觸都發生在已失能的車輛上，不列為熱點。" : "這次執行沒有接觸。" }));
  for (const spot of spots) {
    const { geometry } = spot;
    section.append(el("h4", {}, `${spot.type_text}：${geometry.spots.map(row => row.road ? `${row.road}（${row.kind}）` : row.spot).join(" × ")}`),
      el("p", {}, `${spot.count} 次／經過 ${spot.vehicles_through} 輛，每千輛 ${num(spot.per_1000)}（95% 區間 ${num(spot.per_1000_95[0])} 至 ${num(spot.per_1000_95[1])}）`),
      el("ul", {}, geometry.findings.map(text => el("li", { text }))),
      el("p", { class: "hint", text: geometry.spots.map(row => `${row.spot}：車道寬 ${num(row.lane_width_m, 2)} m（${row.width_source ?? "—"}）、轉彎半徑 ${num(row.turn_radius_m)} m、到下一路口 ${row.length_to_next_junction_m ?? "—"} m${row.lane_drop ? "、下游車道減少" : ""}${row.all_red_s !== undefined ? `、全紅 ${row.all_red_s} 秒／清道需 ${row.clearance_needed_s} 秒` : ""}`).join("；")
        + (geometry.conflict_angle_deg === null ? "" : `；動線交角 ${geometry.conflict_angle_deg} 度`) + "；視距未計算。" }));
  }
  return section;
}
