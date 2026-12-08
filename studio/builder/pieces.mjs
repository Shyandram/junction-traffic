// UI-7: interchange pieces. A scenario file's `pieces: [{ id, template, params, anchor, demand_scale? }]` block names a G12 interchange
// template (research/freeway-template-registry.mjs, the v0.4 data contract), the parameter overrides, and where it sits. This module
// turns one piece into what the compiler (compile.mjs) and the editor need:
//
//   pieceCatalog()                     -> [{ type, name_zh, summary_zh, status, status_note, runnable }]   (one row per template)
//   pieceForm(type)                    -> { type, name_zh, groups: [{ title_zh, fields: [{ key, label_zh, unit_zh, display_scale, default, ... }] }] }
//   previewPiece(piece)                -> { lanes, terminals, standards, form_values }   geometry in the piece's own frame (anchor not applied)
//   compilePiece(piece, { durationTicks, seed })  -> { map, arrivals, signalRows, closedLoop, standards, terminals, issues, assumptions }
//   standardsReport(check)             -> rows in Traditional Chinese, the failing rows first and flagged
//   terminalPlanPatch(piece, terminalId, plan) -> { "<param key>": number }   an edit of a signalised end as parameter overrides
//
// Nothing here changes a template, a rule or a number of the research code. The form is a walk of the template's own input format
// (paramSchema): there is no hand-written field list per type. A parameter set that breaks the design code still compiles; the
// standards rows say which items fail (G12 decision J3), and only a set the template cannot build at all is refused, with the reason.
import { assembleTemplate, compileTemplate, listTemplates, paramSchema, templateDemand } from "../../research/freeway-template-registry.mjs";
import { interchangeScenario } from "../../research/freeway-interchange.mjs";
import { terminalPlanPatch } from "./terminal-plan.mjs";

export { terminalPlanPatch };

export const STEP_NS = 100_000_000;
export const TICKS_PER_S = 10;

// ---- names -------------------------------------------------------------------------------------------------------------------------------

export const PIECE_NAMES = Object.freeze({
  diamond: { name_zh: "菱形交流道", summary_zh: "最常見：主線兩側各一個出口與入口，橫向道路上有兩個號誌路口。" },
  trumpet: { name_zh: "喇叭型交流道", summary_zh: "三岔路口用：一個環道加一條直接匝道，沒有號誌。" },
  parclo_a2: { name_zh: "部分苜蓿葉型（A2）", summary_zh: "出口走直接匝道、入口走環道，橫向道路上有兩個號誌路口。" },
  cloverleaf: { name_zh: "完整苜蓿葉型", summary_zh: "四個環道，全部左轉都不必停；環道旁有車流交織。" },
  cloverleaf_cd: { name_zh: "苜蓿葉型（附集散道）", summary_zh: "苜蓿葉加上與主線並行的集散道路，把交織從主線移開。" },
  directional_y: { name_zh: "定向式 Y 型", summary_zh: "三岔路口用：左側出口與入口，匝道直接分合流。" },
  basketweave: { name_zh: "籃編型", summary_zh: "出口與入口的匝道互相交叉上下疊過，只建一個方向。" },
  stack: { name_zh: "四層定向式（Stack）", summary_zh: "系統交流道：四個方向的左轉匝道用立體交叉直接連接。" },
  turbine: { name_zh: "渦輪式", summary_zh: "系統交流道：左轉匝道先轉彎再分層通過，形狀像渦輪。" },
  spui: { name_zh: "單點式都市交流道（SPUI）", summary_zh: "橫向道路上只有一個大型號誌路口，所有匝道都接到它。" },
  ddi: { name_zh: "分流菱形（DDI）", summary_zh: "橫向道路在兩個號誌路口處左右交換，讓左轉不必穿越對向車流。" },
  double_c: { name_zh: "雙 C 型", summary_zh: "兩個環道加兩個號誌路口，是部分苜蓿葉型的簡化版。" },
});

// ---- the recommended configuration -------------------------------------------------------------------------------------------------------
// The v0.4 final gate (docs/superpowers/research/2026-12-08-v04-final-gate.md section 5) and the v0.5 final gate (2026-12-09-v05-final-gate.md)
// fix the configuration under which a type passes the hard gates A1 to A6 on seeds 1 to 3. The same one is used here for every run.
export function runConfiguration(type) {
  return {
    rules: { missed_exit_scope: "exit-zones", exit_gap_policy: "relative-braking-v1", ...(type === "double_c" && { entrance_gap_policy: "relative-braking-v1" }) },
    freeway: { version: "g12-v1", required_room: "relative-braking-v1", missed_exit_scope: "exit-zones", ...(type === "cloverleaf" && { weave_priority: true }) },
  };
}
const CLOSED_LOOP = { following: "leader-braking-v1", leader_headway_s: 1, required_successor_transfer_routes: true };

export function pieceCatalog() {
  return listTemplates().map(row => ({ type: row.type, ...(PIECE_NAMES[row.type] ?? { name_zh: row.type, summary_zh: "" }),
    status: row.status, status_note: row.status_note, runnable: row.status === "pass" }));
}

// ---- the parameter form ------------------------------------------------------------------------------------------------------------------

const KIND_UNIT = { speed_kph: "km/h", speed_mps: "km/h", length_m: "m", time_s: "秒", ratio: "", count: "條", angle_rad: "弧度", number: "" };
// A speed in m/s is shown in km/h (the unit people read on a sign) and stored in m/s as the template expects.
const SPEED_SCALE = 3.6;

function splitLabel(label) {
  const parts = label.split(" / ");
  return { group: parts.length > 1 ? parts.slice(0, -1).join(" / ") : "整體", leaf: parts.at(-1).replace(/\s*\((km\/h|m\/s|m|s|rad)\)\s*$/u, "") };
}

export function pieceForm(type) {
  const info = PIECE_NAMES[type];
  if (!info) throw new Error(`沒有這種交流道型式：${type}`);
  const groups = new Map();
  for (const field of paramSchema(type).fields) {
    const { group, leaf } = splitLabel(field.label_zh);
    if (!groups.has(group)) groups.set(group, []);
    const mps = field.kind === "speed_mps";
    groups.get(group).push({ key: field.key, label_zh: leaf, unit_zh: KIND_UNIT[field.kind] ?? "", kind: field.kind, default: field.default,
      display_scale: mps ? SPEED_SCALE : 1, integer: field.kind === "count", min: field.kind === "count" ? 1 : 0, source: field.source });
  }
  return { type, ...info, groups: [...groups].map(([title_zh, fields]) => ({ title_zh, fields })) };
}

// ---- standards report ----------------------------------------------------------------------------------------------------------------------

const ITEM_ZH = Object.freeze({
  "mainline lane width, minimum": "主線車道寬（下限）",
  "mainline lane width, maximum": "主線車道寬（上限）",
  "shoulder width, minimum": "路肩寬（下限）",
  "shoulder width, recommended (宜)": "路肩寬（建議值）",
  "mainline grade, maximum": "主線縱坡（上限）",
  "mainline grade, recommended": "主線縱坡（建議值）",
  "diverge area grade (strict; the +1% relaxation is not modelled)": "分流區縱坡（取嚴格值，未計入放寬 1 %）",
  "merge area grade (strict; the +1% relaxation is not modelled)": "匯入區縱坡（取嚴格值，未計入放寬 1 %）",
  "DT length, minimum": "減速車道 DT 段長度（下限）",
  "DP length, minimum": "減速車道 DP 段長度（下限）",
  "DL length, minimum": "減速車道 DL 段長度（下限）",
  "AT length, minimum": "加速車道 AT 段長度（下限）",
  "ML length, minimum": "加速車道 ML 段長度（下限）",
  "AL length, minimum": "加速車道 AL 段長度（下限）",
  "BL length, minimum": "BL 段長度（下限）",
  "nose distance, minimum (Lr/2)": "鼻端間距（下限，Lr/2）",
  "nose distance, recommended (Lr/2)": "鼻端間距（建議值，Lr/2）",
  "nose distance, minimum (Lr)": "鼻端間距（下限，Lr）",
  "nose distance, recommended (Lr)": "鼻端間距（建議值，Lr）",
  "nose distance, minimum (2Lr)": "鼻端間距（下限，2Lr）",
  "nose distance, recommended (2Lr)": "鼻端間距（建議值，2Lr）",
  "lane balance at diverge (N_C >= N_F + N_E - 1)": "分流處車道平衡（N_C ≥ N_F + N_E − 1）",
  "lane balance at diverge (N_C <= N_F + N_E - 1)": "分流處車道平衡（N_C ≤ N_F + N_E − 1）",
  "lane balance at merge (N_C >= N_F + N_E - 1)": "匯入處車道平衡（N_C ≥ N_F + N_E − 1）",
  "connector spiral length, recommended": "連接道緩和（螺旋）段長度（建議值）",
  "connector spiral length, minimum": "連接道緩和（螺旋）段長度（下限）",
  "connector spiral length vs runoff, minimum": "連接道緩和段長度對超高漸變長度（下限）",
  "connector spiral length vs runoff, recommended": "連接道緩和段長度對超高漸變長度（建議值）",
  "connector arc minimum radius": "連接道圓弧最小半徑",
  "connector arc superelevation, e <= emax": "連接道圓弧超高率（不得超過最大超高率）",
  "connector ramp design speed, minimum": "連接道設計速率（下限）",
  "connector ramp design speed, maximum": "連接道設計速率（上限）",
  "connector ramp design speed, type floor (不宜)": "連接道設計速率（此型式不宜低於）",
  "connector ramp design speed, minimum (宜)": "連接道設計速率（下限，宜）",
  "connector ramp design speed, maximum (宜)": "連接道設計速率（上限，宜）",
  "connector ramp grade, maximum": "連接道縱坡（上限）",
  "connector ramp grade, recommended": "連接道縱坡（建議值）",
  "vertical clearance": "垂直淨空",
  "terminal plan: protected-only": "號誌時制：只用保護相位",
  "terminal plan: every movement served": "號誌時制：每條動線都有綠燈",
  "added parallel lane (Sd)": "加設平行車道（Sd）",
  "two-lane exit shift arc minimum radius": "雙車道出口偏移圓弧最小半徑",
  "two-lane exit shift spiral omission radius, minimum": "雙車道出口偏移：可省略緩和段的半徑（下限）",
  "two-lane exit shift spiral omission radius, recommended": "雙車道出口偏移：可省略緩和段的半徑（建議值）",
  "two-lane exit shift radius without superelevation": "雙車道出口偏移：不設超高的半徑",
});
const STATUS_ZH = Object.freeze({ pass: "合規", fail: "不合規", not_tabulated: "規範未列此格" });
const COMPARISON_ZH = Object.freeze({ ">=": "不小於", "<=": "不大於", ">": "大於", "<": "小於", "==": "等於" });

const round = value => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 1000) / 1000 : value);

// Rows of a template's check report in plain words. Failing rows come first and carry `red: true` so the panel can colour them.
export function standardsReport(check) {
  const rows = (check?.rows ?? []).map(row => ({
    item: row.item, item_zh: ITEM_ZH[row.item] ?? row.item, element_id: row.element_id ?? null, value: round(row.value), limit: round(row.limit),
    comparison: row.comparison, comparison_zh: COMPARISON_ZH[row.comparison] ?? row.comparison, table: row.table ?? null, cell: row.cell ?? null,
    status: row.status, status_zh: STATUS_ZH[row.status] ?? row.status, red: row.status === "fail",
  }));
  const order = { fail: 0, pass: 1, not_tabulated: 2 };
  const sorted = rows.map((row, index) => ({ row, index })).sort((a, b) => (order[a.row.status] ?? 3) - (order[b.row.status] ?? 3) || a.index - b.index).map(entry => entry.row);
  const count = status => rows.filter(row => row.status === status).length;
  return { summary: { pass: count("pass"), fail: count("fail"), not_tabulated: count("not_tabulated") }, rows: sorted,
    buildable: check?.buildable !== false, unbuildable_reasons: check?.unbuildable_reasons ?? [] };
}

// ---- building one piece ----------------------------------------------------------------------------------------------------------------------

const finite = value => typeof value === "number" && Number.isFinite(value);
const plain = error => String(error?.message ?? error).split("\n")[0];
export const ORIGIN = Object.freeze({ x: 0, y: 0, z: 0, heading_rad: 0 });
export const anchorOf = piece => ({ x: piece?.anchor?.x ?? 0, y: piece?.anchor?.y ?? 0, z: piece?.anchor?.z ?? 0, heading_rad: piece?.anchor?.heading_rad ?? 0 });

const TOKEN_ZH = { cross: "橫向道路", through: "直行", left: "左轉", right: "右轉", to: "接", on: "上匝道", off: "下匝道", nb: "北向", sb: "南向", eb: "東向", wb: "西向",
  e1: "入口 e1", e2: "入口 e2", x1: "出口 x1", x2: "出口 x2" };
export const movementLabel = id => id.split("_").map(token => TOKEN_ZH[token] ?? token).join("");

function stopLineCentre(map, ids) {
  const points = map.stop_lines.filter(line => ids.includes(line.id)).flatMap(line => line.line_m);
  if (!points.length) return null;
  return [points.reduce((sum, p) => sum + p[0], 0) / points.length, points.reduce((sum, p) => sum + p[1], 0) / points.length, points.reduce((sum, p) => sum + p[2], 0) / points.length];
}

// Which parameter keys hold a terminal's plan: a per-terminal plan (terminal_plans.<id>.…, the DDI) or the shared one (terminal_plan.…).
function terminalPrefix(type, terminalId) {
  const own = `terminal_plans.${terminalId}.`;
  return paramSchema(type).fields.some(field => field.key.startsWith(own)) ? `terminal_plans.${terminalId}` : "terminal_plan";
}

// The signalised ends of a piece as editable junctions: where they are, their phases and the parameter key behind every number.
export function describeTerminals(type, compiled, map) {
  return compiled.terminals.map(terminal => {
    const prefix = terminalPrefix(type, terminal.id);
    const shared = prefix === "terminal_plan" && compiled.terminals.length > 1;
    const at = stopLineCentre(map, terminal.stop_line_ids);
    return { id: terminal.id, name_zh: `號誌路口 ${terminal.id}`, x: at?.[0] ?? null, y: at?.[1] ?? null, z: at?.[2] ?? null, shared_with: shared ? compiled.terminals.filter(t => t.id !== terminal.id).map(t => t.id) : [],
      cycle_s: terminal.plan.cycle_s, offset_s: terminal.plan.offset_s, keys: { cycle_s: `${prefix}.cycle_s`, offset_s: `${prefix}.offset_s` },
      phases: terminal.plan.phases.map((phase, index) => ({ index, label_zh: phase.movement_ids.map(movementLabel).join("、"), movement_ids: phase.movement_ids,
        green_s: phase.green_s, yellow_s: phase.yellow_s, all_red_s: phase.all_red_s,
        keys: { green_s: `${prefix}.phases.${index}.green_s`, yellow_s: `${prefix}.phases.${index}.yellow_s`, all_red_s: `${prefix}.phases.${index}.all_red_s` } })) };
  });
}

function laneRow(lane) {
  const profile = lane.centerline_profile;
  return { id: lane.id, role: lane.element_role ?? null, width_m: lane.width_m, points: lane.centerline_m.map(p => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100]),
    z: lane.centerline_m.map(p => Math.round(p[2] * 100) / 100), ...(profile ? {} : {}) };
}

// A look at a piece in its own frame (the anchor is the editor's to apply): lane centre lines, the signalised ends and the standards rows.
export function previewPiece(piece) {
  const type = piece.template;
  if (!PIECE_NAMES[type]) return { ok: false, error: `沒有這種交流道型式：${type}` };
  try {
    const compiled = compileTemplate(type, piece.params ?? {}, ORIGIN);
    const map = compiled.map_fragment;
    const standards = standardsReport(compiled.check_report);
    const z = map.lanes.flatMap(lane => lane.centerline_m.map(p => p[2]));
    return { ok: true, type, lanes: map.lanes.map(laneRow), terminals: describeTerminals(type, compiled, map), standards,
      levels: { min_z_m: Math.min(...z), max_z_m: Math.max(...z) } };
  } catch (error) {
    return { ok: false, error: `這組參數沒辦法產生交流道：${plain(error)}` };
  }
}

const scaledDemand = (type, scale, durationS) => {
  const demand = templateDemand(type);
  return { ...demand, duration_s: Math.min(demand.duration_s, durationS), flows: demand.flows.map(flow => ({ ...flow, veh_per_h: flow.veh_per_h * scale })) };
};

// Everything the core package needs from one piece. The map is the template's map at the piece's anchor; arrivals and signals come from
// the same assembly (research/freeway-interchange.mjs interchangeScenario), under the recommended configuration (runConfiguration).
export function compilePiece(piece, { durationTicks, seed }) {
  const type = piece.template;
  const issues = [];
  const assumptions = [];
  const at = path => `pieces.${piece.id}${path}`;
  let assembled;
  try {
    assembled = assembleTemplate(type, piece.params ?? {}, anchorOf(piece), runConfiguration(type).rules);
  } catch (error) {
    return { ok: false, issues: [{ level: "block", code: "piece_unbuildable", path: at(""), piece: piece.id, message: `${PIECE_NAMES[type]?.name_zh ?? type}：這組參數沒辦法產生交流道（${plain(error)}）` }], assumptions };
  }
  const { ic, map } = assembled;
  let compiledForReport;
  try { compiledForReport = compileTemplate(type, piece.params ?? {}, anchorOf(piece)); } catch (error) { compiledForReport = null; issues.push({ level: "block", code: "piece_unbuildable", path: at(""), piece: piece.id, message: `規範檢查沒辦法執行：${plain(error)}` }); }
  const standards = standardsReport(compiledForReport?.check_report);
  const terminals = compiledForReport ? describeTerminals(type, compiledForReport, map) : [];
  if (standards.summary.fail) {
    issues.push({ level: "warn", code: "standards_fail", path: at(""), piece: piece.id,
      message: `${PIECE_NAMES[type].name_zh}：有 ${standards.summary.fail} 項不合規範（在「規範檢查」裡以紅色標出）。仍然可以模擬，但這組參數不符合設計規範。` });
  }
  if (standards.buildable === false) issues.push({ level: "warn", code: "standards_unbuildable", path: at(""), piece: piece.id, message: `規範檢查認為這組參數無法興建：${standards.unbuildable_reasons.join("；")}` });

  const scale = piece.demand_scale ?? 1;
  const demand = scaledDemand(type, scale, durationTicks / TICKS_PER_S);
  const lanes = new Set(map.lanes.map(lane => lane.id));
  const flows = demand.flows.filter(flow => lanes.has(flow.entry_lane_id) && lanes.has(flow.exit_lane_id));
  if (flows.length < demand.flows.length) {
    issues.push({ level: "info", code: "flows_skipped", path: at(".params"), piece: piece.id, message: `這組參數下有 ${demand.flows.length - flows.length} 條預設車流找不到進出車道（例如車道數改少了），已略過。` });
  }
  assumptions.push({ field: `pieces.${piece.id}.demand`, status: "假設", value: { duration_s: demand.duration_s, scale }, note: "車流取自交流道模板附的測試用預設流量（每個進出車道組合每小時 300 輛左右），不是實測校準值" });
  assumptions.push({ field: `pieces.${piece.id}.configuration`, status: "假設", value: runConfiguration(type).freeway, note: "駕駛行為採 v0.4／v0.5 閘門測試通過的推薦設定（出口範圍錯過出口續行、相對煞車的間距與空間規則）" });
  if (!flows.length) {
    issues.push({ level: "block", code: "piece_no_demand", path: at(".params"), piece: piece.id, message: "沒有任何預設車流能用，無法模擬。" });
    return { ok: false, map, issues, assumptions, standards, terminals };
  }
  const freeway = runConfiguration(type).freeway;
  let scenario;
  try {
    scenario = interchangeScenario(ic, { demand: { ...demand, flows }, duration_ticks: durationTicks, seed, closed_loop: { ...CLOSED_LOOP, freeway }, missed_exit_continuation: "all" });
  } catch (error) {
    issues.push({ level: "block", code: "piece_unroutable", path: at(".params"), piece: piece.id, message: `${PIECE_NAMES[type].name_zh}：這組參數下有車流到不了出口，無法模擬（${plain(error)}）` });
    return { ok: false, map, issues, assumptions, standards, terminals };
  }
  return { ok: true, map, issues, assumptions, standards, terminals, arrivals: scenario.arrivals, signalRows: scenario.signalIntervals ?? [],
    closedLoop: scenario.manifest.closed_loop, stats: { lanes: map.lanes.length, movements: map.movements.length, arrivals: scenario.arrivals.length } };
}

// Shape and key checks the editor needs before it asks for a build (scenario.mjs only knows the shape of `pieces`).
export function checkPieceParams(piece) {
  const type = piece?.template;
  if (!PIECE_NAMES[type]) return [`沒有這種交流道型式：${type}`];
  const known = new Set(paramSchema(type).fields.map(field => field.key));
  const out = [];
  for (const [key, value] of Object.entries(piece.params ?? {})) {
    if (!known.has(key)) out.push(`這種交流道沒有參數 ${key}`);
    else if (!finite(value)) out.push(`參數 ${key} 必須是數字`);
  }
  return out;
}
