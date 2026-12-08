// The builder inspector's rows for an interchange piece (UI-7): the type, where it stands, the parameter form (generated from the
// template's own input format by the server, studio/builder/pieces.mjs pieceForm), the standards report and the signalised ends.
import { terminalPlanPatch } from "../../builder/terminal-plan.mjs";
import { actionButton, hint, numberField, section, selectField } from "./builder-fields.js";
import { pieceById, resetPieceParams, setPieceAnchor, setPieceDemandScale, setPieceParam, setPieceParams, setPieceTemplate } from "./builder-pieces.js";
import { el } from "./forms.js";

const RAD = Math.PI / 180;
const fmt = value => (typeof value === "number" ? String(Math.round(value * 1000) / 1000) : String(value ?? ""));

// One row of the standards table: "item：值 x，下限 不小於 y（表 …）", red when it fails.
export function standardsRowText(row) {
  const limit = row.limit === null || row.limit === undefined ? "" : `，限值 ${row.comparison_zh ?? row.comparison} ${fmt(row.limit)}`;
  const where = row.element_id ? `（${row.element_id}）` : "";
  const table = row.table ? `，規範表 ${row.table}${row.cell ? `（${row.cell}）` : ""}` : "";
  return `${row.item_zh}${where}：值 ${fmt(row.value)}${limit}${table}`;
}

export function standardsRows(host, standards) {
  host.replaceChildren();
  if (!standards) { host.append(hint("規範檢查還沒有結果。")); return; }
  const { summary, rows } = standards;
  host.append(el("p", { class: summary.fail ? "bld-warn bld-standards-summary" : "bld-standards-summary", role: "status", dataset: { fail: String(summary.fail) },
    text: `合規 ${summary.pass} 項・不合規 ${summary.fail} 項・規範沒有列出數值 ${summary.not_tabulated} 項` }));
  if (!standards.buildable) host.append(el("p", { class: "bld-standards-red", text: `規範檢查認為這組參數無法興建：${standards.unbuildable_reasons.join("；")}` }));
  const failing = rows.filter(row => row.red);
  if (failing.length) {
    host.append(el("ul", { class: "bld-standards bld-standards-fail", "aria-label": "不合規的項目" }, failing.map(row => el("li", { class: "bld-standards-red", dataset: { status: "fail" } },
      el("strong", { text: "不合規 " }), standardsRowText(row)))));
    host.append(hint("不合規的組合照樣產生，也可以模擬；紅色項目是設計規範不允許的地方，結果只能當試驗用。"));
  }
  const others = rows.filter(row => !row.red);
  if (others.length) {
    host.append(el("details", { class: "bld-standards-more" }, el("summary", { text: `其他 ${others.length} 項（合規或規範未列）` }),
      el("ul", { class: "bld-standards" }, others.map(row => el("li", { dataset: { status: row.status }, class: row.status === "not_tabulated" ? "muted" : "" }, el("strong", { text: `${row.status_zh} ` }), standardsRowText(row))))));
  }
}

// ctx: { history, controller, edit, commit, cache (preview cache), catalog (() => [{ type, name_zh, summary_zh, status_note }]), form (type => form | null) }
export function pieceRows(doc, id, ctx) {
  const { history, controller, edit, commit, cache } = ctx;
  const sync = [];
  const piece = () => pieceById(history.doc, id);
  const catalog = ctx.catalog();
  const form = ctx.form(piece().template);

  const typeSelect = selectField({ key: "bld-piece-type", label: "交流道型式", options: catalog.map(row => [row.type, row.name_zh]), onInput: type => { edit("改交流道型式", d => setPieceTemplate(d, id, type)); commit(); } });
  const summary = el("p", { class: "hint", dataset: { role: "piece-summary" } });
  const note = el("p", { class: "hint", dataset: { role: "piece-note" } });
  sync.push(d => {
    const p = pieceById(d, id); if (!p) return;
    typeSelect.set(p.template);
    const row = catalog.find(r => r.type === p.template);
    summary.textContent = row?.summary_zh ?? "";
    note.textContent = row ? (row.status === "pass" ? "已在 C++ 核心上用三個隨機種子跑過自動測試，六項硬性檢查（無碰撞、不死鎖、不超速等）都通過；細節見 v0.4／v0.5 最終閘門報告。" : "這個型式在 C++ 核心上的自動測試還沒有全部通過。") : "";
    note.title = row?.status_note ?? "";
  });

  const x = numberField({ key: "bld-piece-x", label: "位置 東西（x）", step: "any", unit: " m", onInput: v => edit("移動交流道", d => setPieceAnchor(d, id, { x: v }), `piece:${id}:x`), onCommit: commit });
  const y = numberField({ key: "bld-piece-y", label: "位置 南北（y）", step: "any", unit: " m", onInput: v => edit("移動交流道", d => setPieceAnchor(d, id, { y: v }), `piece:${id}:y`), onCommit: commit });
  const heading = numberField({ key: "bld-piece-heading", label: "轉向", min: -360, max: 360, step: 5, unit: " 度（逆時針）", onInput: v => edit("轉動交流道", d => setPieceAnchor(d, id, { heading_rad: v * RAD }), `piece:${id}:h`), onCommit: commit });
  const scale = numberField({ key: "bld-piece-demand", label: "車流倍率", min: 0, max: 10, step: 0.1, assumed: true, onInput: v => edit("改車流倍率", d => setPieceDemandScale(d, id, v), `piece:${id}:demand`), onCommit: commit });
  sync.push(d => {
    const p = pieceById(d, id); if (!p) return;
    x.set(p.anchor.x); y.set(p.anchor.y); heading.set(Math.round(p.anchor.heading_rad / RAD * 100) / 100); scale.set(p.demand_scale ?? 1, p.demand_scale === undefined);
  });

  // a refusal of the newest parameters (the canvas keeps the last shape that worked)
  const previewError = el("p", { class: "bld-standards-red", role: "alert", hidden: true, dataset: { role: "preview-error" } });
  sync.push(() => {
    const row = cache.get(id);
    previewError.hidden = !row?.error;
    previewError.textContent = row?.error ? `${row.error}　（畫面上仍是上一個可用的形狀）` : "";
  });

  // signalised ends as junctions
  const endsHost = el("div", { class: "bld-ends", dataset: { role: "terminals" } });
  let endsKey = null;
  sync.push(() => {
    const ends = cache.preview(id)?.terminals ?? [];
    const key = ends.map(row => row.id).join(",");
    if (key === endsKey) return;
    endsKey = key;
    endsHost.replaceChildren(...(ends.length ? [hint("這個型式有號誌路口，點下面的按鈕或畫布上的「號誌」記號可以改時制。"),
      ...ends.map(row => actionButton(`${row.name_zh}（週期 ${row.cycle_s} 秒）`, () => controller.select({ type: "terminal", piece: id, id: row.id }), { dataset: { terminal: row.id } }))]
      : [hint("這個型式沒有號誌路口，不需要設時制。")]));
  });

  // the parameter form, one folded group per part of the interchange
  const fieldRows = [];
  const groups = (form?.groups ?? []).map((group, index) => {
    const rows = group.fields.map(field => {
      const scaleBy = field.display_scale ?? 1;
      const handle = numberField({ key: `bld-p-${field.key}`, label: field.label_zh, min: field.min !== undefined ? field.min * scaleBy : undefined, step: field.integer ? 1 : "any", unit: field.unit_zh ? ` ${field.unit_zh}` : "",
        onInput: v => edit("改交流道參數", d => setPieceParam(d, id, field.key, v / scaleBy, field.default), `piece:${id}:${field.key}`), onCommit: commit });
      const reset = actionButton("還原", () => { edit("還原參數", d => setPieceParams(d, id, { [field.key]: null })); commit(); }, { "aria-label": `還原 ${group.title_zh} ${field.label_zh} 的預設值`, hidden: true, class: "bld-reset" });
      fieldRows.push({ field, handle, reset });
      return el("div", { class: "bld-corner" }, handle.row, reset);
    });
    return el("details", { class: "bld-param-group", ...(index === 0 && { open: true }) }, el("summary", { text: group.title_zh }), ...rows);
  });
  sync.push(d => {
    const p = pieceById(d, id); if (!p) return;
    for (const { field, handle, reset } of fieldRows) {
      const own = Object.hasOwn(p.params, field.key);
      const value = own ? p.params[field.key] : field.default;
      handle.set(Math.round(value * (field.display_scale ?? 1) * 1000) / 1000, false);
      handle.row.classList.toggle("bld-changed", own);
      reset.hidden = !own;
    }
  });
  const changed = el("p", { class: "mono", dataset: { role: "changed" } });
  sync.push(d => { const n = Object.keys(pieceById(d, id)?.params ?? {}).length; changed.textContent = n ? `改過 ${n} 個參數（其餘是模板預設值）` : "全部是模板預設值"; });

  const element = el("div", {},
    section("交流道", typeSelect.row, summary, note),
    section("位置與車流", x.row, y.row, heading.row, scale.row, hint("車流是模板附的測試用預設流量（假設，不是實測校準值）；倍率 1 是原值。位置也可以在畫布上拖移。")),
    section("這組參數能不能產生", previewError, hint("規範檢查在右側「規範檢查」面板，隨參數即時更新。")),
    section("號誌路口", endsHost),
    section("參數", form ? changed : hint("正在載入參數表…"), ...(form ? [actionButton("全部還原預設", () => { edit("還原全部參數", d => resetPieceParams(d, id)); commit(); }, { class: "bld-reset-all" }), hint("這裡的欄位直接取自模板的輸入格式。改成不合規的數值仍會產生，只是會在上面標紅；有些數值模板根本蓋不出來，會說明原因。"), ...groups] : [])),
    actionButton("刪除這個交流道", () => controller.deleteSelected(), { class: "danger" }));
  return { element, sync: () => sync.forEach(fn => fn(history.doc)) };
}

// A signalised end opened as a junction: its phases (which movements are served, green, yellow, all red), the cycle that follows and the offset.
export function terminalRows(doc, pieceId, terminalId, ctx) {
  const { history, controller, edit, commit, cache } = ctx;
  const form = ctx.form(pieceById(doc, pieceId).template);
  const defaults = new Map((form?.groups ?? []).flatMap(group => group.fields.map(field => [field.key, field.default])));
  const structure = () => cache.preview(pieceId)?.terminals?.find(row => row.id === terminalId) ?? null;
  // The terminal as the document has it now (overrides over defaults), so two quick edits never work from a stale preview.
  const live = () => {
    const base = structure();
    if (!base) return null;
    const params = pieceById(history.doc, pieceId)?.params ?? {};
    const value = key => params[key] ?? defaults.get(key);
    return { ...base, cycle_s: value(base.keys.cycle_s), offset_s: value(base.keys.offset_s),
      phases: base.phases.map(phase => ({ ...phase, green_s: value(phase.keys.green_s), yellow_s: value(phase.keys.yellow_s), all_red_s: value(phase.keys.all_red_s) })) };
  };
  const apply = (editPatch, tag) => edit("改號誌時制", d => { const terminal = live(); return terminal ? setPieceParams(d, pieceId, terminalPlanPatch(terminal, editPatch)) : { ok: false, doc: d }; }, `terminal:${pieceId}:${terminalId}:${tag}`);
  const first = structure();
  const heading = el("p", { class: "mono" }, `${first?.name_zh ?? `號誌路口 ${terminalId}`}・屬於交流道 ${pieceId}`);
  const shared = el("p", { class: "hint", hidden: !first?.shared_with?.length, text: first?.shared_with?.length ? `這個交流道的 ${[terminalId, ...first.shared_with].join("、")} 共用同一組時制，改一個兩邊一起變。` : "" });
  const cycle = el("p", { class: "mono", dataset: { role: "cycle" } });
  const offset = numberField({ key: "bld-terminal-offset", label: "時差（和另一個號誌的相位差）", min: 0, max: 600, step: 1, unit: " 秒", onInput: v => apply({ offset_s: v }, "offset"), onCommit: commit });
  const phaseRows = (first?.phases ?? []).map(phase => {
    const fields = ["green_s", "yellow_s", "all_red_s"].map(field => numberField({ key: `bld-terminal-${phase.index}-${field}`, label: `第 ${phase.index + 1} 相${{ green_s: "綠燈", yellow_s: "黃燈", all_red_s: "全紅" }[field]}`,
      min: 0, max: 300, step: 1, unit: " 秒", onInput: v => apply({ phases: Object.assign([], { [phase.index]: { [field]: v } }) }, `${phase.index}:${field}`), onCommit: commit }));
    return { phase, fields, element: el("div", { class: "bld-phase" }, el("p", { class: "bld-label", text: `第 ${phase.index + 1} 相：${phase.label_zh}` }), ...fields.map(handle => handle.row)) };
  });
  const sync = () => {
    const terminal = live();
    if (!terminal) { cycle.textContent = "正在載入…"; return; }
    cycle.textContent = `週期 ${terminal.cycle_s} 秒（每相綠燈＋黃燈＋全紅加起來）`;
    offset.set(terminal.offset_s);
    for (const row of phaseRows) ["green_s", "yellow_s", "all_red_s"].forEach((field, i) => row.fields[i].set(terminal.phases[row.phase.index][field]));
  };
  const element = el("div", {}, section("號誌路口", heading, shared, cycle, offset.row, hint("這個路口是交流道的平面端點，只有保護相位（各向輪流放行）。")), section("相位", ...phaseRows.map(row => row.element)),
    actionButton("回到交流道", () => controller.select({ type: "piece", id: pieceId })));
  return { element, sync };
}
