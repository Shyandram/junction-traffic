// v0.9 Task 7: renders the Markdown tables of docs/superpowers/research/2026-12-09-v09-field-baseline.md from the JSON that
// research/v09/baseline-field.mjs (amit, ankeng) and research/v09/a01-feasibility.mjs wrote. Pure formatting: no run, no data.
// Usage: node research/v09/baseline-tables.mjs --amit FILE --ankeng FILE [--a01 FILE]
import { readFileSync } from "node:fs";

const flag = name => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
const read = path => JSON.parse(readFileSync(path, "utf8"));
const f = (v, d = 3) => (typeof v === "number" && Number.isFinite(v) ? v.toFixed(d) : "null");
const pct = v => (typeof v === "number" && Number.isFinite(v) ? `${(100 * v).toFixed(1)}%` : "null");
const line = cells => `| ${cells.join(" | ")} |`;
const header = (cells) => `${line(cells)}\n${line(cells.map(() => "---"))}`;
const eventCells = e => [e.tolerated_touch, e.queue_overrun, `${e.red_overrun}${e.red_overrun ? ` (${Object.entries(e.red_overrun_by_light).map(([k, n]) => `${k} ${n}`).join(", ")})` : ""}`, e.all_overrun_events, e.contact, e.safety_brake];

const amitPath = flag("--amit");
if (amitPath) {
  const d = read(amitPath);
  const names = Object.keys(d.rows[0].modes["pre-g27"].passes[0].metrics);
  for (const mode of ["pre-g27", "off"]) {
    console.log(`\n### AMIT 主要量測，C++，behaviour_legacy ${mode === "off" ? "off（核心預設）" : "pre-g27（G15 計分設定）"}，R0，種子 42\n`);
    console.log(header(["量測", ...d.rows.map(r => r.clip)]));
    for (const n of names) console.log(line([n, ...d.rows.map(r => f(r.modes[mode].passes[0].metrics[n]))]));
    console.log(`\n碰撞與事件（${mode}）：\n`);
    console.log(header(["片段", "出站／進場", "未入場", "模型碰撞", "tolerated_touch", "queue_overrun", "red_overrun（燈色）", "所有 *_overrun", "contact", "safety_brake", "確定性", "秒（兩次）"]));
    for (const r of d.rows) {
      const m = r.modes[mode]; const p = m.passes[0];
      console.log(line([r.clip, `${p.exits}／${p.trips}`, p.pending_at_end, p.model_collisions, ...eventCells(p.events), m.deterministic ? "相同" : "不同", m.passes.map(x => x.seconds.toFixed(2)).join("／")]));
    }
  }
  console.log("\n### SUMO `default`（CPR P3 的 10 個種子，中位數［最小，最大］）\n");
  console.log(header(["量測", ...d.rows.map(r => r.clip)]));
  for (const n of names) console.log(line([n, ...d.rows.map(r => { const s = r.sumo_default.metrics[n]; return `${f(s.median)} [${f(s.min)}, ${f(s.max)}]`; })]));
}

const ankengPath = flag("--ankeng");
if (ankengPath) {
  const d = read(ankengPath);
  for (const mode of ["pre-g27", "off"]) {
    console.log(`\n### 安坑，C++，behaviour_legacy ${mode === "off" ? "off（核心預設）" : "pre-g27（EFV 計分設定）"}，無隧道速度上限\n`);
    console.log(header(["日", "角色", "窗數", "隧道流量 WAPE", "隧道車速 MAE (km/h)", "匯流流量 WAPE", "匯流車速 MAE (km/h)", "配對分鐘", "未入場／在途（末窗）", "tolerated_touch", "queue_overrun", "red_overrun", "所有 *_overrun", "contact", "safety_brake", "確定性", "秒（兩次）"]));
    for (const r of d.rows) {
      const m = r.modes[mode]; if (!m) continue; const p = m.passes[0]; const t = p.pooled.downstream; const g = p.pooled["merge-section"]; const last = p.windows[p.windows.length - 1].accounting;
      console.log(line([r.day.replace("ankeng-", ""), r.role, m.windows, pct(t.flow_wape), f(t.speed_mae_kph, 2), pct(g.flow_wape), f(g.speed_mae_kph, 2), t.paired_flow_minutes,
        `${last.pending_at_end}／${last.on_road_at_end}`, p.events.tolerated_touch, p.events.queue_overrun, p.events.red_overrun, p.events.all_overrun_events, p.events.contact, p.events.safety_brake,
        m.deterministic ? "相同" : "不同", m.passes.map(x => x.seconds.toFixed(1)).join("／")]));
    }
  }
}

const a01Path = flag("--a01");
if (a01Path) {
  const d = read(a01Path);
  console.log("\n### A01 結構檢查（週期 ≥ 5，K-507）\n");
  console.log(header(["片段", "長度 (s)", "各欄完整週期（AT／BT／CT／DT）", "直行欄最少", "週期長 (s)（AT 欄）", "≥ 5"]));
  for (const c of d.clips) {
    const col = c.by_column;
    console.log(line([c.clip, f(c.duration_s, 0), ["AT", "BT", "CT", "DT"].map(k => col[k]?.complete_cycles ?? "-").join("／"), c.min_through_complete_cycles,
      `${f(col.AT?.cycle_s_min, 1)}–${f(col.AT?.cycle_s_max, 1)}`, c.meets_k507 ? "是" : "否"]));
  }
}
