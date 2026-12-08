// The builder's inspector: what the selected road, node or junction offers. The values and edits come from builder-inspect.js and
// builder-edit.js; this file only builds the rows. Rows refresh in place (sync) unless the shape of the selection changed.
import { DEFAULTS } from "../../builder/scenario.mjs";
import { VEHICLE_TYPES } from "../../builder/vehicles.mjs";
import { junctionCorners } from "./builder-corners.js";
import { addPhase, clearCornerRadius, DEFAULT_ENTRY_VPH, removeEntry, removePhase, setControlRole, setControlType, setCornerRadius, setEntry, setLaneTurns, setPhaseGreen,
  setPhaseMovement, setRightOnRed, setRoad, setRun, setSignalPhases, setSignalTiming } from "./builder-edit.js";
import { actionButton, checkField, hint, numberField, section, selectField } from "./builder-fields.js";
import { CONTROL_OPTIONS, issuesForNode, manualCycle, phaseGrid, phasesFromReport, ROAD_FIELDS, ROLE_LABELS, roadAssumptions, roadFormValues, roadPatch, SIGNAL_FIELDS,
  signalPatch, signalValues, toggleTurn, toggleType, TURN_LABELS, turnMatrix, TYPE_LABELS } from "./builder-inspect.js";
import { junctionAt, nodeArms, nodeById, nodeDegree, roadById, roadLength } from "./builder-model.js";
import { destinationCandidates } from "./builder-demand.js";
import { egoRows, entryDemandRows, eventRows, weatherRows } from "./builder-inspector-custom.js";
import { pieceRows, terminalRows } from "./builder-piece-inspector.js";
import { pieceById } from "./builder-pieces.js";
import { el } from "./forms.js";

const MODES = [["auto", "自動（編譯器求最少相數）"], ["manual", "手動"]];

// pieces (UI-7): { cache, catalog(), form(type) } from the panel; absent in tests that do not touch interchanges.
export function createInspector(host, { history, controller, getReport, pieces = null }) {
  let current = null, lastSignature = null;

  const edit = (label, fn, merge = null) => {
    const result = history.execute(label, fn, merge ? { merge } : {});
    if (result?.ok === false) current?.sync?.();
    return result;
  };
  const commit = () => history.seal();

  function sceneRows(doc) {
    const sync = [];
    const name = el("input", { type: "text", maxlength: 200, "aria-label": "場景名稱", dataset: { field: "bld-name" } });
    name.addEventListener("input", () => edit("改場景名稱", d => setRun(d, { name: name.value }), "name"));
    name.addEventListener("change", commit);
    const duration = numberField({ key: "bld-duration", label: "模擬時長", min: 1, max: 3600, step: 10, unit: " s", onInput: v => edit("改時長", d => setRun(d, { duration_s: v }), "duration"), onCommit: commit });
    const seed = numberField({ key: "bld-seed", label: "隨機種子", min: 0, max: 4294967295, step: 1, onInput: v => edit("改種子", d => setRun(d, { seed: Math.round(v) }), "seed"), onCommit: commit });
    const arrival = selectField({ key: "bld-arrival", label: "到達過程", options: [["poisson", "泊松（假設）"], ["fixed", "固定間隔"]], onInput: v => edit("改到達過程", d => setRun(d, { arrival: v })) });
    sync.push(d => { if (document.activeElement !== name) name.value = d.name ?? ""; duration.set(d.run.duration_s); seed.set(d.demand.seed); arrival.set(d.demand.arrival); });
    const body = el("div", {},
      section("場景", el("label", { class: "bld-field" }, el("span", { class: "bld-label", text: "名稱" }), name), duration.row, seed.row, arrival.row,
        hint("泊松到達是假設，不是校準結果。種子相同則結果逐位元相同。")),
      section("統計", el("p", { class: "mono", dataset: { role: "stats" } })),
      hint("選「畫路」工具後在畫布上點擊加點，雙擊或按 Enter 結束。靠近路端或路邊會自動吸附並切開成路口。"));
    const weather = weatherRows({ history, controller, edit, commit });
    body.insertBefore(weather.element, body.querySelector("[data-role=stats]").closest(".bld-section"));
    sync.push(() => weather.sync());
    const stats = body.querySelector("[data-role=stats]");
    sync.push(d => { stats.textContent = d.pieces?.length ? `${d.pieces.length} 個交流道（${d.pieces.map(p => p.id).join("、")}）` : `${d.nodes.length} 個節點・${d.roads.length} 條道路・${d.demand.entries.length} 個入口・${d.nodes.filter(n => nodeDegree(d, n.id) >= 3).length} 個路口`; });
    return { element: body, sync: () => sync.forEach(fn => fn(history.doc)) };
  }

  function roadRows(doc, id) {
    const sync = [];
    const flow = selectField({ key: "bld-flow", label: ROAD_FIELDS[0].label, options: ROAD_FIELDS[0].options, onInput: v => edit("改通行方式", d => setRoad(d, id, roadPatch(roadById(d, id), "bld-flow", v))) });
    const mk = (index, onInputLabel) => numberField({ ...ROAD_FIELDS[index], onInput: v => edit(onInputLabel, d => setRoad(d, id, roadPatch(roadById(d, id), ROAD_FIELDS[index].key, v)), `road:${id}:${ROAD_FIELDS[index].key}`), onCommit: commit });
    const lanes = mk(1, "改車道數"), width = mk(2, "改車道寬"), speed = mk(3, "改速限");
    const types = VEHICLE_TYPES.map(type => {
      const field = checkField({ key: `bld-type-${type}`, label: TYPE_LABELS[type], onInput: on => edit("改可通行車種", d => setRoad(d, id, toggleType(roadById(d, id), type, on))) });
      return { type, field };
    });
    sync.push(d => {
      const road = roadById(d, id);
      if (!road) return;
      const values = roadFormValues(road), assumed = roadAssumptions(road).map(row => row.field);
      flow.set(values["bld-flow"]); lanes.set(values["bld-lanes"]); width.set(values["bld-width"], assumed.includes("bld-width")); speed.set(values["bld-speed"]);
      for (const { type, field } of types) field.set(road.allowed_types.includes(type));
    });
    const matrices = [];
    for (const direction of ["forward", "backward"]) {
      if (!doc.roads.find(r => r.id === id).lanes[direction]) continue;
      const rows = turnMatrix(roadById(doc, id), direction).map(row => {
        const boxes = ["left", "through", "right"].map(turn => checkField({ key: `bld-turn-${direction}-${row.lane}-${turn}`, label: `${direction === "forward" ? "順向" : "逆向"}第 ${row.lane + 1} 車道 ${TURN_LABELS[turn]}`,
          onInput: on => edit("改車道轉向", d => setLaneTurns(d, id, direction, row.lane, toggleTurn(roadById(d, id), direction, row.lane, turn, on))) }));
        return { lane: row.lane, boxes, element: el("tr", {}, el("th", { scope: "row", text: row.lane === 0 ? "1（靠中線）" : String(row.lane + 1) }), ...boxes.map(box => el("td", {}, box.row))) };
      });
      sync.push(d => { const road = roadById(d, id); if (!road) return; const matrix = turnMatrix(road, direction); rows.forEach((row, i) => ["left", "through", "right"].forEach((turn, t) => row.boxes[t].set(matrix[i]?.[turn]))); });
      matrices.push(el("table", { class: "bld-turns" }, el("caption", { text: direction === "forward" ? "順向車道（起點到終點）轉向" : "逆向車道（終點到起點）轉向" }),
        el("thead", {}, el("tr", {}, el("th", { text: "車道" }), ...["left", "through", "right"].map(turn => el("th", { text: TURN_LABELS[turn] })))), el("tbody", {}, rows.map(row => row.element))));
    }
    const road = roadById(doc, id);
    const element = el("div", {},
      section(`道路 ${id}`, el("p", { class: "mono", text: `${road.from} → ${road.to}・長 ${roadLength(doc, road).toFixed(1)} m` }), flow.row, lanes.row, width.row, speed.row),
      section("可通行車種", el("div", { class: "bld-checks" }, types.map(row => row.field.row))),
      section("各車道轉向", hint("車道 1 靠近中線。沒有勾選的轉向，那條車道的車就不會走。"), ...matrices),
      actionButton("刪除這條道路", () => controller.deleteSelected(), { class: "danger" }));
    return { element, sync: () => sync.forEach(fn => fn(history.doc)) };
  }

  function endNodeRows(doc, id) {
    const entry = () => history.doc.demand.entries.find(row => row.node === id);
    const vph = numberField({ key: "bld-vph", label: "每小時車輛數", min: 0, max: 20000, step: 10, assumed: true, onInput: v => edit("改入口流量", d => setEntry(d, id, { vehicles_per_hour: v }), `entry:${id}`), onCommit: commit });
    const toggle = actionButton("設為入口", () => {
      edit(entry() ? "移除入口" : "加入口", d => (entry() ? removeEntry(d, id) : setEntry(d, id, {})));
      commit();
    });
    const sync = () => {
      const row = entry();
      toggle.textContent = row ? "移除入口" : "設為入口";
      vph.row.hidden = !row;
      if (row) vph.set(row.vehicles_per_hour, row.vehicles_per_hour === DEFAULT_ENTRY_VPH.value);
    };
    const demand = entry() ? entryDemandRows(doc, id, { history, controller, edit, commit }) : null;
    return { element: el("div", {}, section(`端點 ${id}`, el("p", { class: "mono", text: `座標 (${nodeById(doc, id).x}, ${nodeById(doc, id).y}) m` }), toggle, vph.row,
      hint(`新入口的流量預設 ${DEFAULT_ENTRY_VPH.value} 輛/小時（假設：${DEFAULT_ENTRY_VPH.note}）。車種預設全為汽車。`)), ...(demand ? [demand.element] : []),
    actionButton("刪除這個端點與其道路", () => controller.deleteSelected(), { class: "danger" })), sync: () => { sync(); demand?.sync(); } };
  }

  function junctionRows(doc, id) {
    const syncs = [];
    const arms = [...new Set(nodeArms(doc, id).map(arm => arm.road))];
    const control = selectField({ key: "bld-control", label: "路口管制", options: CONTROL_OPTIONS, onInput: v => { edit("改路口管制", d => setControlType(d, id, v)); commit(); } });
    syncs.push(d => control.set(junctionAt(d, id)?.control.type ?? "none"));

    // roles per approach for priority / yield / stop
    const roleBox = el("div", { class: "bld-checks" });
    const roleKeyOf = type => ({ priority: "major_roads", yield: "yield_roads", stop: "stop_roads" })[type];
    const roles = arms.map(road => ({ road, field: checkField({ key: `bld-role-${road}`, label: road, onInput: on => { edit("改進口設定", d => setControlRole(d, id, road, on)); commit(); } }) }));
    roleBox.append(...roles.map(row => row.field.row));
    const roleTitle = el("p", { class: "bld-label" });
    syncs.push(d => {
      const junction = junctionAt(d, id), type = junction?.control.type;
      const key = roleKeyOf(type);
      roleBox.hidden = roleTitle.hidden = !key;
      if (!key) return;
      roleTitle.textContent = `${ROLE_LABELS[type]}的道路`;
      for (const row of roles) row.field.set(junction.control[key]?.includes(row.road));
    });
    const rtor = checkField({ key: "bld-rtor", label: "允許紅燈右轉", onInput: on => { edit("改紅燈右轉", d => setRightOnRed(d, id, on)); commit(); } });
    syncs.push(d => { rtor.row.hidden = junctionAt(d, id)?.control.type !== "signal"; rtor.set(junctionAt(d, id)?.right_on_red === true); });

    // corners
    const defaultRadius = numberField({ key: "bld-radius", label: "預設圓角半徑（車道中心線）", min: 0.5, max: 200, step: 0.5, unit: " m", assumed: true,
      onInput: v => edit("改圓角半徑", d => setCornerRadius(d, id, v), `radius:${id}`), onCommit: commit });
    syncs.push(d => { const junction = junctionAt(d, id); defaultRadius.set(junction?.corner_radius_m ?? DEFAULTS.corner_radius_m.value, junction?.corner_radius_m === undefined); });
    const cornerRows = junctionCorners(doc, id).map(corner => {
      const field = numberField({ key: `bld-corner-${corner.key}`, label: `${corner.roads[0]} → ${corner.roads[1]} 右轉角`, min: 0.5, max: 200, step: 0.5, unit: " m", assumed: !corner.explicit,
        onInput: v => edit("改圓角半徑", d => setCornerRadius(d, id, v, corner.roads), `corner:${id}:${corner.key}`), onCommit: commit });
      const reset = actionButton("還原", () => { edit("還原圓角", d => clearCornerRadius(d, id, corner.roads)); commit(); }, { "aria-label": `還原 ${corner.key} 圓角半徑` });
      syncs.push(d => { const fresh = junctionCorners(d, id).find(row => row.key === corner.key); if (fresh) field.set(fresh.radius, !fresh.explicit); reset.hidden = !fresh?.explicit; });
      return el("div", { class: "bld-corner" }, field.row, reset);
    });

    // signal
    const timing = SIGNAL_FIELDS.map(field => ({ field, input: numberField({ ...field, assumed: true, onInput: v => edit("改號誌秒數", d => setSignalTiming(d, id, signalPatch(field.key, v)), `signal:${id}:${field.key}`), onCommit: commit }) }));
    const mode = selectField({ key: "bld-phase-mode", label: "時相", options: MODES, onInput: v => {
      if (v === "manual") edit("改手動時相", d => setSignalPhases(d, id, phasesFromReport(getReport(), id) ?? arms.map(road => ({ movements: [{ road }], green_s: signalValues(junctionAt(d, id))["bld-green"].value }))));
      else edit("改自動時相", d => setSignalPhases(d, id, null));
      commit();
    } });
    const cycle = el("p", { class: "mono", dataset: { role: "cycle" } });
    const grid = el("div", { class: "bld-phases" });
    const signalBox = el("div", {}, ...timing.map(row => row.input.row), mode.row, cycle, grid);
    const renderGrid = d => {
      const junction = junctionAt(d, id);
      grid.replaceChildren();
      if (!junction?.signal?.phases) { grid.append(hint("自動：每相的放行動線由編譯器依衝突圖求出，改選「手動」可自己分相。")); return; }
      const model = phaseGrid(d, id);
      const header = el("tr", {}, el("th", { text: "相" }), ...model.columns.map(col => el("th", { title: `${col.road} ${TURN_LABELS[col.turn]}`, text: `${col.road.replace(/^r/, "")}${TURN_LABELS[col.turn]}` })), el("th", { text: "綠燈 s" }), el("th", {}));
      const rows = model.rows.map(row => {
        const green = numberField({ key: `bld-phase-${row.index}-green`, label: `第 ${row.index + 1} 相綠燈秒數`, min: 1, max: 300, step: 1, onInput: v => edit("改相秒數", dd => setPhaseGreen(dd, id, row.index, v), `phase:${id}:${row.index}`), onCommit: commit });
        green.input.value = row.green_s;
        return el("tr", {}, el("th", { scope: "row", text: String(row.index + 1) }),
          ...model.columns.map((col, c) => {
            const box = el("input", { type: "checkbox", "aria-label": `第 ${row.index + 1} 相放行 ${col.road} ${TURN_LABELS[col.turn]}`, dataset: { field: `bld-phase-${row.index}-${c}` } });
            box.checked = row.cells[c];
            box.addEventListener("change", () => { edit("改放行動線", dd => setPhaseMovement(dd, id, row.index, col.road, col.turn, box.checked)); commit(); });
            return el("td", {}, box);
          }),
          el("td", {}, green.input),
          el("td", {}, actionButton("✕", () => { edit("刪除一相", dd => removePhase(dd, id, row.index)); commit(); }, { "aria-label": `刪除第 ${row.index + 1} 相`, disabled: model.rows.length < 2 })));
      });
      grid.append(el("div", { class: "bld-scroll" }, el("table", { class: "bld-turns" }, el("thead", {}, header), el("tbody", {}, rows))),
        actionButton("加一相", () => { edit("加一相", dd => addPhase(dd, id)); commit(); }));
      if (model.uncovered.length) grid.append(el("p", { class: "bld-warn", role: "status", text: `有 ${model.uncovered.length} 個動線沒有在任何一相放行，編譯會被擋住。` }));
    };
    syncs.push(d => {
      const junction = junctionAt(d, id);
      const isSignal = junction?.control.type === "signal";
      signalBox.hidden = !isSignal;
      if (!isSignal) return;
      const values = signalValues(junction);
      for (const row of timing) row.input.set(values[row.field.key].value, values[row.field.key].assumed);
      mode.set(junction.signal?.phases ? "manual" : "auto");
      const reported = getReport()?.signals?.find(row => row.node === id);
      const manual = manualCycle(junction);
      cycle.textContent = manual !== null ? `週期 ${manual} s（每相綠燈＋黃燈＋全紅）` : reported ? `週期 ${reported.cycle_s} s（編譯結果，${reported.phases.length} 相）` : "週期：檢查完成後顯示";
      // The grid holds focusable cells: rebuild it only when its shape or values changed behind its back.
      const key = JSON.stringify(junction.signal?.phases ?? null);
      if (grid.dataset.key !== key) { grid.dataset.key = key; if (!grid.contains(document.activeElement)) renderGrid(d); }
    });

    const issues = el("ul", { class: "bld-issues", "aria-label": "這個路口的檢查結果" });
    syncs.push(() => {
      const rows = issuesForNode(getReport(), id);
      issues.replaceChildren(...rows.map(issue => el("li", { class: `bld-issue-${issue.level}`, text: issue.message })));
      issues.hidden = !rows.length;
    });
    const warning = hint("圓角預設半徑是假設值（沒有查到可引用的設計規範數字）。畫布上拖曳角上的菱形把手可改半徑；是否轉得過去，看下面的掃過包絡警告。");
    const element = el("div", {},
      section(`路口 ${id}`, el("p", { class: "mono", text: `${arms.length} 條道路相接` }), control.row, roleTitle, roleBox, rtor.row, signalBox),
      section("圓角", defaultRadius.row, ...cornerRows, warning), section("檢查結果", issues));
    return { element, sync: () => syncs.forEach(fn => fn(history.doc)) };
  }

  function viaRows(selection) {
    return { element: el("div", {}, section(`中間點 ${selection.index + 1}（道路 ${selection.road}）`, hint("拖移改位置；雙擊刪除。"),
      actionButton("刪除這個中間點", () => controller.deleteSelected(), { class: "danger" }))), sync() {} };
  }

  function build(doc, selection) {
    if (!selection) return sceneRows(doc);
    if (selection.type === "ego") return egoRows(doc, { history, controller, edit, commit });
    if (selection.type === "event") return eventRows(doc, selection.id, { history, controller, edit, commit });
    if (selection.type === "via") return viaRows(selection);
    if (selection.type === "piece") return pieceRows(doc, selection.id, { history, controller, edit, commit, ...pieces });
    if (selection.type === "terminal") return terminalRows(doc, selection.piece, selection.id, { history, controller, edit, commit, ...pieces });
    if (selection.type === "road") return roadRows(doc, selection.id);
    return nodeDegree(doc, selection.id) >= 2 ? junctionRows(doc, selection.id) : endNodeRows(doc, selection.id);
  }

  // The part of the document that decides which rows exist; when it is unchanged the rows only refresh their values.
  function signature(doc, selection) {
    if (!selection) return "scene";
    if (selection.type === "ego") return `ego:${doc.ego?.script?.length ?? 0}:${doc.nodes.filter(n => n.kind === "end").map(n => n.id).join(",")}`;
    if (selection.type === "event") return `event:${selection.id}:${doc.events.find(row => row.id === selection.id)?.kind}`;
    if (selection.type === "via") return `via:${selection.road}:${selection.index}`;
    if (selection.type === "piece") return `piece:${selection.id}:${pieceById(doc, selection.id)?.template}:${pieces?.form(pieceById(doc, selection.id)?.template) ? "form" : "wait"}:${pieces?.catalog().length}`;
    if (selection.type === "terminal") return `terminal:${selection.piece}:${selection.id}:${pieces?.cache.preview(selection.piece)?.terminals?.length ?? "wait"}:${pieces?.form(pieceById(doc, selection.piece)?.template) ? "form" : "wait"}`;
    if (selection.type === "road") { const road = roadById(doc, selection.id); return `road:${selection.id}:${road?.lanes.forward}:${road?.lanes.backward}`; }
    const arms = nodeArms(doc, selection.id).map(arm => `${arm.road}${arm.end}`).join(",");
    const entry = doc.demand.entries.find(row => row.node === selection.id);
    const demand = entry ? `${entry.profile?.length ?? 0}:${destinationCandidates(doc, selection.id).join(",")}` : "-";
    return `node:${selection.id}:${arms}:${junctionAt(doc, selection.id)?.control.type}:${demand}`;
  }

  return {
    // Call after every change of the document, the selection or the report.
    render() {
      const doc = history.doc, selection = controller.state.selection;
      const gone = selection && (selection.type === "piece" ? !pieceById(doc, selection.id) : selection.type === "terminal" ? !pieceById(doc, selection.piece) : selection.type === "ego" ? !doc.ego : selection.type === "event" ? !doc.events.some(row => row.id === selection.id)
        : selection.type === "node" ? !nodeById(doc, selection.id) : !roadById(doc, selection.type === "via" ? selection.road : selection.id));
      const sig = gone ? "scene" : signature(doc, selection);
      if (sig !== lastSignature || !current) {
        const focused = host.contains(document.activeElement) ? document.activeElement.dataset?.field : null;
        current = build(doc, gone ? null : selection);
        lastSignature = sig;
        host.replaceChildren(current.element);
        if (focused) host.querySelector(`[data-field="${focused}"]`)?.focus();
      }
      current.sync();
    },
  };
}
