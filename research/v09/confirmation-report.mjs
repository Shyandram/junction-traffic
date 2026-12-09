// v0.9 Task 16b: the Markdown tables of docs/superpowers/research/2026-12-09-v09-confirmation-round-1.md, printed from
// research/v09/results/confirmation-round-1.json (no number is typed by hand).   node research/v09/confirmation-report.mjs [FILE]
import { readFileSync } from "node:fs";

const file = process.argv[2] ?? new URL("./results/confirmation-round-1.json", import.meta.url).pathname;
const d = JSON.parse(readFileSync(file, "utf8"));
const a = d.amit;
const f = (v, n = 3) => (typeof v === "number" ? v.toFixed(n) : String(v));
const table = (head, rows) => [`| ${head.join(" | ")} |`, `| ${head.map((_, i) => (i === 0 ? "---" : "---:")).join(" | ")} |`, ...rows.map(r => `| ${r.join(" | ")} |`)].join("\n");
const ENGINES = ["junction", "sumo"];
const PRIMARY = a.confirmation.contrast.map(r => r.metric);
const UNIT = Object.fromEntries(a.confirmation.contrast.map(r => [r.metric, r.unit]));
const G4 = { exit_flow_wape_car: 0.15, exit_flow_wape_motorcycle: 0.15, lead_mae_s: 0.5, headway_median_abs_diff_s: 0.3, headway_w1_s: 0.3, travel_time_mae_s: 1.0 };

const out = [];
out.push("### 表 1　K-520 標籤（確認：A02-01..03，種子 42–51，Junction 對 SUMO）\n");
out.push(table(["量測", "Junction 誤差", "SUMO 誤差", "θ̂（J − S）", "U", "δ", "標籤", "備註", "可用區塊（每片段）"],
  a.confirmation.contrast.map(r => [r.metric, f(r.junction_error, 4), f(r.sumo_error, 4), f(r.theta, 4), f(r.upper, 4), f(r.delta, 4), r.label, r.sublabel ?? "", Object.entries(r.usable_by_clip).map(([c, n]) => `${c.slice(-2)}:${n}`).join(" ")])));
out.push("\n### 表 2　逐片段（A02，種子池化）：六個主要量測的誤差\n");
out.push(table(["片段", "量測", "Junction", "SUMO"], a.clips.confirmation.flatMap(clip => PRIMARY.map(m => [clip, m, f(a.confirmation.per_clip_primary_errors[clip].junction[m], 4), f(a.confirmation.per_clip_primary_errors[clip].sumo[m], 4)]))));
out.push("\n### 表 3　逐片段目標項（A02，除以門檻後，十個種子的平均）與片段分數\n");
const terms = Object.keys(a.confirmation.objective.junction.per_clip[a.clips.confirmation[0]].terms);
out.push(table(["片段", "引擎", ...terms, "片段分數（種子 42–44）", "碰撞"], a.clips.confirmation.flatMap(clip => ENGINES.map(e => {
  const p = a.confirmation.objective[e].per_clip[clip];
  return [clip, e, ...terms.map(t => f(p.terms[t].mean_over_seeds, 3)), [42, 43, 44].map(s => f(p.clip_score_by_seed[s], 2)).join(" / "), Object.values(p.collisions_by_seed).reduce((x, y) => x + (y ?? 0), 0)];
}))));
out.push("\n### 表 4　目標函數 f（MRMin，種子 42–44）與逐種子 J（三片段平均）\n");
out.push(table(["引擎", "集合", "f", "J 十種子平均", "J 十種子標準差", "J（種子 42 … 51）"], ENGINES.flatMap(e => ["in_sample", "confirmation"].map(s => {
  const o = a[s].objective[e];
  return [e, s === "in_sample" ? "A03 樣本內" : "A02 確認", f(o.f, 4), f(o.j_mean_10_seeds, 3), f(o.j_sd_10_seeds, 3), Object.values(o.per_seed_j).map(v => f(v, 2)).join(" ")];
}))));
out.push("\n### 表 5　樣本內（A03）對確認（A02）：六個主要量測的池化誤差與 2δ 觸發（K-516）\n");
out.push(table(["引擎", "量測", "樣本內 M_in", "確認 M_conf", "差", "δ", "2δ", "差 > 2δ？"], ENGINES.flatMap(e => a.gaps[e].two_delta.rows.map(r => [e, r.metric, f(r.in_sample, 4), f(r.confirmation, 4), f(r.gap, 4), f(r.delta, 4), f(r.two_delta, 4), r.exceeds_two_delta === null ? "無法判定" : r.exceeds_two_delta ? "**是**" : "否"]))));
out.push(`\n會觸發 2δ：Junction ${a.gaps.junction.two_delta.triggered ? "**是**" : "否"}；SUMO ${a.gaps.sumo.two_delta.triggered ? "**是**" : "否"}。\n`);
out.push(table(["引擎", "f 樣本內（重算）", "f 登記值", "重算差", "f 確認", "f 差（確認 − 樣本內）"], ENGINES.map(e => { const g = a.gaps[e].f; return [e, f(g.in_sample_recomputed, 6), f(g.in_sample_frozen_record, 6), g.recompute_abs_diff.toExponential(1), f(g.confirmation, 4), f(g.gap, 4)]; })));
out.push("\n### 表 6　六個目標項：樣本內對確認（兩個場址的片段平均，項已除以門檻）\n");
out.push(table(["引擎", "項", "A03 樣本內", "A02 確認", "差"], ENGINES.flatMap(e => Object.entries(a.gaps[e].term_gaps).map(([name, g]) => [e, name, f(g.in_sample, 3), f(g.confirmation, 3), f(g.gap, 3)]))));
out.push("\n### 表 7　絕對門檻（G4／K-517 的尺）：A02 確認的項值（片段平均）；項 > 1 表示該量測誤差超過門檻\n");
out.push(table(["引擎", "項", "項值", "約合誤差（單位）", "門檻", "超過？"], ENGINES.flatMap(e => Object.entries(a.gaps[e].term_gaps).map(([name, g]) => [e, name, f(g.confirmation, 3), f(g.confirmation * G4[name], 3), G4[name], g.confirmation > 1 ? "是" : "否"]))));
out.push("\n### 表 8　樣本內（A03）的 K-520 標籤（資訊用，不是確認）\n");
out.push(table(["量測", "Junction", "SUMO", "θ̂", "U", "δ", "標籤", "備註"], a.in_sample.contrast.map(r => [r.metric, f(r.junction_error, 4), f(r.sumo_error, 4), f(r.theta, 4), f(r.upper, 4), f(r.delta, 4), r.label, r.sublabel ?? ""])));
out.push("\n### 表 9　安坑（只報告）：每站每日的合併視窗分數\n");
const rows = d.ankeng.rows;
out.push(table(["引擎", "日", "種子", "合流段 車速 MAE (km/h)", "合流段 流量 WAPE", "隧道段 車速 MAE (km/h)", "隧道段 流量 WAPE", "組合分數", "視窗末未入場", "視窗末在路上"],
  rows.map(r => r.not_scorable ? [r.engine, r.day, "—", "不可評分", "", "", "", "", "", ""] : r.failed ? [r.engine, r.day, r.seed, "失敗", "", "", "", "+∞", "", ""] : [r.engine, r.day, r.seed,
    f(r.pooled["merge-section"].speed_mae_kph, 2), f(r.pooled["merge-section"].flow_wape, 4), f(r.pooled.downstream.speed_mae_kph, 2), f(r.pooled.downstream.flow_wape, 4), f(r.objective, 3),
    r.accounting.map(w => w.pending_at_end ?? w.queued_at_end).join("/"), r.accounting.map(w => w.on_road_at_end).join("/")])));
const sum = rows.filter(r => !r.not_scorable && !r.failed);
const days = [...new Set(rows.map(r => r.day))];
out.push("\n安坑組合分數（SUMO 為三個種子的平均與最小）：\n");
out.push(table(["日", "Junction（種子 42）", "SUMO 平均", "SUMO 最小"], days.map(day => {
  const j = sum.find(r => r.day === day && r.engine === "junction");
  const s = sum.filter(r => r.day === day && r.engine === "sumo").map(r => r.objective);
  return [day, j ? f(j.objective, 3) : "—", s.length ? f(s.reduce((x, y) => x + y, 0) / s.length, 3) : "—", s.length ? f(Math.min(...s), 3) : "—"];
})));
out.push("\n安坑：模擬流量對現地流量（配對分鐘的合計比，`simulated_flow_sum ÷ field_flow_sum`；T7、T6b：三個引擎在校準日也都只送出約一半的實測隧道流量）：\n");
out.push(table(["引擎", "日", "種子", "合流段 模擬／現地", "隧道段 模擬／現地"], sum.map(r => [r.engine, r.day, r.seed,
  f(r.pooled["merge-section"].simulated_flow_sum / r.pooled["merge-section"].field_flow_sum, 3), f(r.pooled.downstream.simulated_flow_sum / r.pooled.downstream.field_flow_sum, 3)])));
process.stdout.write(`${out.join("\n")}\n`);
