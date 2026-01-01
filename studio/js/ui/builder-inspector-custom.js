// Inspector rows for UI-4: an entry's demand (mix, destination ratios, time segments), the ego and its script, a placed event, and the
// weather. Each factory returns { element, sync } like the rows in builder-inspector.js; `ctx` is { history, controller, edit, commit }.
import { DEFAULT_ENTRY_VPH } from "./builder-edit.js";
import { DEMAND_LABELS, DEMAND_TYPES, destinationCandidates, entryForm, MAX_FLOW_FACTOR, setEntryDestinations, setEntryMix, setEntryProfile } from "./builder-demand.js";
import { addScriptRow, removeScriptRow, SCRIPT_ACTIONS, scriptRowView, setEgo, setScriptRow } from "./builder-ego.js";
import { EVENT_LABELS, setEvent, setWeather, WEATHER_CONDITIONS, WEATHER_FIELDS, weatherOf } from "./builder-events.js";
import { actionButton, hint, numberField, section, selectField } from "./builder-fields.js";
import { laneId } from "./builder-lanes.js";
import { nodeById } from "./builder-model.js";
import { el } from "./forms.js";

const pct = share => `${Math.round(share * 1000) / 10}%`;
const endNodes = doc => doc.nodes.filter(node => node.kind === "end");
const nodeText = node => `${node.id}（${Math.round(node.x)}, ${Math.round(node.y)}）`;

// ---- demand of one entry ----------------------------------------------------------------------------------------------

export function entryDemandRows(doc, id, ctx) {
  const { history, edit, commit } = ctx;
  const syncs = [];
  const entry = () => history.doc.demand.entries.find(row => row.node === id);

  const mixFields = DEMAND_TYPES.map(type => numberField({ key: `bld-mix-${type}`, label: `${DEMAND_LABELS[type]} 權重`, min: 0, max: 1000, step: 1,
    onInput: v => edit("改車種比例", d => setEntryMix(d, id, { ...Object.fromEntries(DEMAND_TYPES.map(t => [t, entryForm(d, id).mix.find(row => row.type === t).weight])), [type]: v }), `mix:${id}`), onCommit: commit }));
  const shares = el("p", { class: "mono", dataset: { role: "mix-shares" } });
  syncs.push(d => {
    const form = entryForm(d, id);
    if (!form) return;
    mixFields.forEach((field, i) => field.set(form.mix[i].weight));
    shares.textContent = `占比：${form.mix.map(row => `${DEMAND_LABELS[row.type]} ${pct(row.share)}`).join("、")}${form.otherTypes.length ? `（另有檔案內的 ${form.otherTypes.join("、")}）` : ""}`;
  });

  const candidates = destinationCandidates(doc, id);
  const destinationFields = candidates.map(node => numberField({ key: `bld-dest-${node}`, label: `去 ${nodeText(nodeById(doc, node))}`, min: 0, max: 1000, step: 1,
    onInput: v => edit("改去向比例", d => setEntryDestinations(d, id, { ...(entry()?.destinations ?? {}), [node]: v }), `dest:${id}`),
    onClear: () => { edit("改去向比例", d => { const rest = { ...(entry()?.destinations ?? {}) }; delete rest[node]; return setEntryDestinations(d, id, rest); }); },
    onCommit: commit }));
  const destinationNote = el("p", { class: "hint", dataset: { role: "dest-shares" } });
  syncs.push(d => {
    const form = entryForm(d, id);
    if (!form) return;
    form.destinations.forEach((row, i) => destinationFields[i]?.set(row.weight));
    const used = form.destinations.filter(row => row.share !== null);
    destinationNote.textContent = used.length ? `占比：${used.map(row => `${row.node} ${pct(row.share)}`).join("、")}` : "沒有填比例：交通量平均分給所有到得了的出口。";
  });

  const profileBox = el("div", { class: "bld-profile" });
  const form0 = entryForm(doc, id);
  const profile = () => (entry()?.profile ?? []).map(row => ({ ...row }));
  const rows = (form0?.profile ?? []).map((row, index) => {
    const patch = (key, v) => edit("改時間分段", d => { const next = profile(); next[index] = { ...next[index], [key]: v }; return setEntryProfile(d, id, next); }, `profile:${id}:${index}:${key}`);
    const from = numberField({ key: `bld-profile-${index}-from`, label: `分段 ${index + 1} 起`, min: 0, max: 3600, step: 5, unit: " s", onInput: v => patch("from_s", v), onCommit: commit });
    const until = numberField({ key: `bld-profile-${index}-until`, label: `分段 ${index + 1} 訖`, min: 1, max: 3600, step: 5, unit: " s", onInput: v => patch("until_s", v), onCommit: commit });
    const factor = numberField({ key: `bld-profile-${index}-factor`, label: `分段 ${index + 1} 流量倍率`, min: 0, max: MAX_FLOW_FACTOR, step: 0.1, onInput: v => patch("factor", v), onCommit: commit });
    const remove = actionButton("刪除這段", () => { edit("刪除時間分段", d => setEntryProfile(d, id, profile().filter((_, i) => i !== index))); commit(); }, { "aria-label": `刪除時間分段 ${index + 1}` });
    syncs.push(d => { const row2 = d.demand.entries.find(e => e.node === id)?.profile?.[index]; if (row2) { from.set(row2.from_s); until.set(row2.until_s); factor.set(row2.factor); } });
    return el("div", { class: "bld-segment" }, from.row, until.row, factor.row, remove);
  });
  profileBox.append(...rows);
  const addSegment = actionButton("加一段", () => {
    const last = profile().at(-1);
    const from_s = last ? last.until_s : 0;
    edit("加時間分段", d => setEntryProfile(d, id, [...profile(), { from_s, until_s: from_s + 60, factor: 1 }]));
    commit();
  }, { "aria-label": "加一個時間分段" });

  const element = el("div", {},
    section("車種比例", ...mixFields.map(field => field.row), shares, hint("權重是相對值，填 6、3、1 就是 60%、30%、10%。沒有出處的預設：全部汽車。")),
    section("去向比例", ...(candidates.length ? [...destinationFields.map(field => field.row), destinationNote] : [hint("沒有其他端點可以當去向。")]),
      hint("每個欄位是相對權重；空白代表不去那裡。全部空白就平均分配。")),
    section("時間分段", profileBox, addSegment, hint(`每段的流量 = 每小時車輛數 × 倍率；沒有涵蓋的時間倍率為 1；倍率 0 代表停止進車；上限 ${MAX_FLOW_FACTOR} 倍。`)));
  return { element, sync: () => syncs.forEach(fn => fn(history.doc)), assumed: entry()?.vehicles_per_hour === DEFAULT_ENTRY_VPH.value };
}

// ---- the ego -------------------------------------------------------------------------------------------------------------

export function egoRows(doc, ctx) {
  const { history, controller, edit, commit } = ctx;
  const syncs = [];
  const speed = numberField({ key: "bld-ego-speed", label: "初速", min: 0, max: 60, step: 0.5, unit: " m/s", assumed: true, onInput: v => edit("改主車初速", d => setEgo(d, { speed_mps: v }), "ego:speed"), onCommit: commit });
  const desired = numberField({ key: "bld-ego-desired", label: "期望速度（空白＝預設）", min: 0.5, max: 50, step: 0.5, unit: " m/s",
    onInput: v => edit("改主車期望速度", d => setEgo(d, { desired_mps: v }), "ego:desired"), onClear: () => edit("清除主車期望速度", d => setEgo(d, { desired_mps: null })), onCommit: commit });
  const destination = selectField({ key: "bld-ego-destination", label: "目的地", options: endNodes(doc).map(node => [node.id, nodeText(node)]),
    onInput: v => { edit("改主車目的地", d => setEgo(d, { destination: v })); commit(); } });
  const where = el("p", { class: "mono", dataset: { role: "ego-where" } });
  syncs.push(d => {
    const ego = d.ego;
    if (!ego) return;
    speed.set(ego.speed_mps, true);
    desired.set(ego.desired_mps);
    destination.set(ego.destination);
    where.textContent = `${ego.road}・${ego.direction === "forward" ? "順向" : "逆向"}第 ${ego.lane_index + 1} 車道（${laneId(ego.road, ego.direction, ego.lane_index)}）・距車道起點 ${ego.s_m} m`;
  });

  const scriptBox = el("div", { class: "bld-script" });
  const rows = (doc.ego?.script ?? []).map((row, index) => {
    const view = scriptRowView(row);
    const action = selectField({ key: `bld-script-${index}-action`, label: `第 ${index + 1} 列動作`, options: SCRIPT_ACTIONS.map(([value, text]) => [value, text]),
      onInput: v => { edit("改腳本動作", d => setScriptRow(d, index, { action: v })); commit(); } });
    const unit = SCRIPT_ACTIONS.find(([value]) => value === view.action)?.[2] ?? "";
    const value = numberField({ key: `bld-script-${index}-value`, label: `第 ${index + 1} 列數值`, min: -50, max: 100, step: 0.5, unit: ` ${unit}`, onInput: v => edit("改腳本數值", d => setScriptRow(d, index, { value: v }), `script:${index}:value`), onCommit: commit });
    const from = numberField({ key: `bld-script-${index}-from`, label: `第 ${index + 1} 列起`, min: 0, max: 3600, step: 0.5, unit: " s", onInput: v => edit("改腳本時間", d => setScriptRow(d, index, { from_s: v }), `script:${index}:from`), onCommit: commit });
    const until = numberField({ key: `bld-script-${index}-until`, label: `第 ${index + 1} 列訖（空白＝到結束）`, min: 0, max: 3600, step: 0.5, unit: " s",
      onInput: v => edit("改腳本時間", d => setScriptRow(d, index, { until_s: v }), `script:${index}:until`), onClear: () => edit("改腳本時間", d => setScriptRow(d, index, { until_s: null })), onCommit: commit });
    const remove = actionButton("刪除這列", () => { edit("刪除腳本列", d => removeScriptRow(d, index)); commit(); }, { "aria-label": `刪除腳本第 ${index + 1} 列` });
    syncs.push(d => { const r = d.ego?.script?.[index]; if (!r) return; const v = scriptRowView(r); action.set(v.action); value.set(v.value); from.set(v.from_s); until.set(v.until_s); });
    return el("div", { class: "bld-segment" }, el("strong", { text: `第 ${index + 1} 列` }), from.row, until.row, action.row, value.row, remove);
  });
  scriptBox.append(...rows);
  const add = actionButton("加一列腳本", () => {
    const last = history.doc.ego?.script?.at(-1);
    edit("加腳本列", d => addScriptRow(d, { from_s: last ? (last.until_s ?? last.from_s + 5) : 5, action: "target_speed_mps", value: d.ego.speed_mps }));
    commit();
  });
  const element = el("div", {},
    section("主車", where, speed.row, desired.row, destination.row,
      hint("初速預設 0（從靜止出發）。期望速度空白時，核心用初速與 1 m/s 中較大者。拖移畫布上的主車可改位置。")),
    section("腳本", scriptBox, add, hint("腳本列依時間改變主車的目標：目標速度、煞車（減速度）、橫向偏移（左為正）、速度上限。重疊的時段只採用先出現的那一列。")),
    actionButton("刪除主車", () => controller.deleteSelected(), { class: "danger" }));
  return { element, sync: () => syncs.forEach(fn => fn(history.doc)) };
}

// ---- a placed event --------------------------------------------------------------------------------------------------------

export function eventRows(doc, id, ctx) {
  const { history, controller, edit, commit } = ctx;
  const event0 = doc.events.find(row => row.id === id);
  const syncs = [];
  const time = (key, label, extra = {}) => numberField({ key: `bld-event-${key}`, label, min: 0, max: 3600, step: 0.5, unit: " s", ...extra });
  const from = time("from", event0.kind === "pedestrian" ? "出現時間" : "開始", { onInput: v => edit("改事件時間", d => setEvent(d, id, { from_s: v }), `event:${id}:from`), onCommit: commit });
  const until = time("until", event0.kind === "closure" ? "結束" : "結束（空白＝不清除）", { onInput: v => edit("改事件時間", d => setEvent(d, id, { until_s: v }), `event:${id}:until`),
    onClear: () => edit("改事件時間", d => setEvent(d, id, { until_s: null })), onCommit: commit });
  const position = numberField({ key: "bld-event-s", label: event0.kind === "pedestrian" ? "沿道路位置" : "車頭位置", min: 0, max: 100000, step: 1, unit: " m", onInput: v => edit("改事件位置", d => setEvent(d, id, { s_m: v }), `event:${id}:s`), onCommit: commit });
  const walking = numberField({ key: "bld-event-speed", label: "步行速度", min: 0.1, max: 5, step: 0.1, unit: " m/s", assumed: true,
    onInput: v => edit("改步行速度", d => setEvent(d, id, { speed_mps: v }), `event:${id}:speed`), onClear: () => edit("清除步行速度", d => setEvent(d, id, { speed_mps: null })), onCommit: commit });
  const where = el("p", { class: "mono" });
  syncs.push(d => {
    const event = d.events.find(row => row.id === id);
    if (!event) return;
    from.set(event.from_s); until.set(event.until_s); position.set(event.s_m);
    walking.set(event.speed_mps ?? 1.4, event.speed_mps === undefined);
    where.textContent = event.kind === "pedestrian" ? `道路 ${event.road}` : `${event.road}・${event.direction === "forward" ? "順向" : "逆向"}第 ${event.lane_index + 1} 車道（${laneId(event.road, event.direction, event.lane_index)}）`;
  });
  position.row.hidden = event0.kind === "closure";
  walking.row.hidden = event0.kind !== "pedestrian";
  const notes = { breakdown: "車子在這個時間出現並停下，結束時間到了就被清走。", closure: "整條車道在這段時間封閉。", pedestrian: "行人在出現時間從道路一側走到另一側（斑馬線橫跨整條道路）。" };
  const element = el("div", {},
    section(`${EVENT_LABELS[event0.kind]} ${id}`, where, from.row, until.row, position.row, walking.row, hint(notes[event0.kind])),
    actionButton("刪除這個事件", () => controller.deleteSelected(), { class: "danger" }));
  return { element, sync: () => syncs.forEach(fn => fn(history.doc)) };
}

// ---- weather (scene level) ---------------------------------------------------------------------------------------------------

export function weatherRows(ctx) {
  const { history, edit, commit } = ctx;
  const condition = selectField({ key: "bld-weather-condition", label: "天氣", options: WEATHER_CONDITIONS, onInput: v => { edit("改天氣", d => setWeather(d, { condition: v })); commit(); } });
  const fields = WEATHER_FIELDS.map(field => numberField({ key: `bld-weather-${field.key}`, label: field.label, min: field.min, max: field.max, step: field.key === "grip_scale" ? 0.05 : 1, unit: field.unit ? ` ${field.unit}` : "",
    onInput: v => edit("改天氣數值", d => setWeather(d, { condition: weatherOf(d)?.condition ?? "rain", [field.key]: v }), `weather:${field.key}`), onClear: () => edit("清除天氣數值", d => setWeather(d, { [field.key]: null })), onCommit: commit }));
  const sync = d => {
    const weather = weatherOf(d);
    condition.set(weather?.condition ?? "clear");
    fields.forEach((field, i) => { field.set(weather?.[WEATHER_FIELDS[i].key]); field.row.hidden = !weather; });
  };
  return { element: section("天氣（整場）", condition.row, ...fields.map(field => field.row),
    hint("天氣數值沒有預設值，要自己填（探測用的數字只是為了看核心有沒有反應）。選「晴」且沒有數值就是沒有天氣事件。")), sync: () => sync(history.doc) };
}
