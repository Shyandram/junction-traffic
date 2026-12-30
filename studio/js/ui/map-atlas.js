// The example atlas: the planar mode of the map engine (map-core.js). Examples have no real location, so they sit on a
// schematic blueprint sheet, one district per catalog group, each example drawn as its own road shape. The page badge
// says so (示意位置). Everything here is pure (layout, glyph painters taking any 2D context, search, sheet content),
// except createAtlas() at the bottom, which builds the map view.
//
// Coordinates are "cells" on the plane, origin at the centre. One example takes a 12 x 12 cell slot.
import { createMapView, PLANE_EXTENT } from "./map-core.js";

export const BLUEPRINT = {
  paper: "#12355b", line: "#cfe3ff", label: "#9cc4f2", grid: "rgba(207, 227, 255, 0.12)", accent: "#ffd166",
  panel: "#0e2a49", text: "#e6f0ff", muted: "#9cc4f2", onAccent: "#12355b",
};

export const INTERCHANGE_GROUP = "高速公路交流道";
// The twelve G12 interchange types (the ids research/freeway-template-registry.mjs uses) and their names.
export const INTERCHANGE_NAMES = { diamond: "菱形交流道", trumpet: "喇叭型交流道", parclo_a2: "部分苜蓿葉（A2）", cloverleaf: "苜蓿葉交流道",
  cloverleaf_cd: "苜蓿葉加集散道", directional_y: "Y 型定向交流道", basketweave: "籃編式交流道", stack: "堆疊式交流道", turbine: "渦輪式交流道",
  spui: "單點式都市交流道（SPUI）", ddi: "菱形交換（DDI）", double_c: "雙 C 型交流道" };
export const INTERCHANGE_TYPES = Object.keys(INTERCHANGE_NAMES);

// --- layout -----------------------------------------------------------------------------------------------------------
const SLOT = 12, PITCH = 13, PAD = 2, HEADER = 4, DISTRICT_GAP = 4;
// A district is never narrower than its two-line name needs at the overview zoom (3: two pixels per cell, 11 px type, up to
// six CJK characters), so no name spills over its neighbours or wraps to one character per line.
const MIN_DISTRICT_W = 36;

// items: [{ id, group, ... }] in the order the library shows them. One district per group (first appearance order), the
// slots in item order on a grid, the districts shelf-packed left to right, the whole sheet centred on the origin.
export function layoutAtlas(items) {
  const groups = new Map();
  for (const item of items) { if (!groups.has(item.group)) groups.set(item.group, []); groups.get(item.group).push(item); }
  const districts = [...groups].map(([group, members]) => {
    const cols = Math.max(1, Math.min(8, Math.ceil(Math.sqrt(members.length * 1.5))));
    const rows = Math.ceil(members.length / cols);
    return { group, count: members.length, members, cols, w: Math.max(MIN_DISTRICT_W, cols * PITCH - (PITCH - SLOT) + 2 * PAD), h: HEADER + rows * PITCH - (PITCH - SLOT) + PAD };
  });
  const area = districts.reduce((sum, district) => sum + (district.w + DISTRICT_GAP) * (district.h + DISTRICT_GAP), 0);
  const rowWidth = Math.max(Math.sqrt(area) * 1.5, ...districts.map(district => district.w));
  let x = 0, y = 0, rowHeight = 0;
  for (const district of districts) {
    if (x > 0 && x + district.w > rowWidth) { x = 0; y += rowHeight + DISTRICT_GAP; rowHeight = 0; }
    district.x = x; district.y = y;
    x += district.w + DISTRICT_GAP;
    rowHeight = Math.max(rowHeight, district.h);
  }
  const bounds = districts.length ? { minX: Math.min(...districts.map(d => d.x)), minY: Math.min(...districts.map(d => d.y)),
    maxX: Math.max(...districts.map(d => d.x + d.w)), maxY: Math.max(...districts.map(d => d.y + d.h)) } : { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const shiftX = -(bounds.minX + bounds.maxX) / 2, shiftY = -(bounds.minY + bounds.maxY) / 2;
  for (const district of districts) {
    district.x += shiftX; district.y += shiftY;
    district.slots = district.members.map((item, index) => ({ id: item.id, x: district.x + PAD + (index % district.cols) * PITCH,
      y: district.y + HEADER + Math.floor(index / district.cols) * PITCH, w: SLOT, h: SLOT }));
    delete district.members; delete district.cols;
  }
  return { districts, bounds: { minX: bounds.minX + shiftX, minY: bounds.minY + shiftY, maxX: bounds.maxX + shiftX, maxY: bounds.maxY + shiftY } };
}

// The deepest integer zoom at which the whole sheet fits the window (10 % margin), kept to 3..6. The engine maps one
// cell to 2^zoom / 4 pixels.
export function atlasFitZoom(bounds, width, height) {
  const w = Math.max(1, bounds.maxX - bounds.minX), h = Math.max(1, bounds.maxY - bounds.minY);
  const pixelsPerCell = Math.min(width * 0.9 / w, height * 0.9 / h);
  return Math.max(3, Math.min(6, Math.floor(Math.log2(Math.max(pixelsPerCell, 0.25) * 4))));
}

// Where the sheet may sit on a stage: below the top bar and, on wide screens, to the right of the list panel (the list floats
// over the map's left edge). Rects are { left, top, right, bottom } in stage pixels. Narrow screens (the list is a strip
// there, a drawer-like row) use the whole stage, as asked.
export function visibleArea(stage, { bar = null, list = null, narrow = false, margin = 12 } = {}) {
  if (narrow) return { ...stage };
  return { left: Math.max(stage.left, list ? list.right + margin : stage.left + margin), top: Math.max(stage.top, bar ? bar.bottom + margin : stage.top + margin),
    right: stage.right - margin, bottom: stage.bottom - margin };
}

// The zoom and view centre (plane cells) that put the whole sheet inside `area`, centred in it. stage: { width, height } of the
// map surface, whose centre is the view centre.
export function atlasFit(bounds, area, stage) {
  const zoom = atlasFitZoom(bounds, area.right - area.left, area.bottom - area.top);
  const cell = 2 ** zoom / 4; // pixels per cell
  const dx = (area.left + area.right) / 2 - stage.width / 2, dy = (area.top + area.bottom) / 2 - stage.height / 2;
  return { zoom, gx: (bounds.minX + bounds.maxX) / 2 - dx / cell, gy: (bounds.minY + bounds.maxY) / 2 - dy / cell };
}

// Local search over the atlas entries: label first, then group, id and description.
export function atlasSearch(items, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const rank = item => (item.label ?? "").toLowerCase().includes(needle) ? 0
    : (item.group ?? "").toLowerCase().includes(needle) || item.id.toLowerCase().includes(needle) ? 1
      : (item.description ?? "").toLowerCase().includes(needle) ? 2 : -1;
  return items.map(item => [rank(item), item]).filter(([score]) => score >= 0).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
}

// --- the interchange district ------------------------------------------------------------------------------------------
// response: the body of GET /studio-api/map/interchanges ({ registry, types, runnable }) or null. Without a registry (a
// branch that does not have research/freeway-template-registry.mjs) the twelve known types are still shown, as
// "unregistered", so the sheet can say plainly that nothing can run them.
const STATUS_TEXT = { pass: "已通過核心閘門", "a4-fail": "核心閘門未過", "not-run": "尚未跑閘門", "structure-only": "僅結構檢查，未模擬", unregistered: "此分支沒有登記表" };
export const statusText = status => STATUS_TEXT[status] ?? status;

export function interchangeEntries(response) {
  const registry = response?.registry === true && Array.isArray(response.types) && response.types.length;
  const rows = registry ? response.types : INTERCHANGE_TYPES.map(type => ({ type, status: "unregistered", status_note: "" }));
  const runnable = new Map((response?.runnable ?? []).map(entry => [entry.type, entry.id]));
  return rows.map(row => ({ id: `interchange:${row.type}`, kind: "interchange", group: INTERCHANGE_GROUP, type: row.type,
    label: INTERCHANGE_NAMES[row.type] ?? row.type, status: row.status, entryId: runnable.get(row.type) ?? null, runnable: runnable.has(row.type),
    description: registry ? `${statusText(row.status)}。${row.status_note ?? ""}`.trim()
      : "這個分支沒有交流道登記表（research/freeway-template-registry.mjs），所以這裡只列型式名稱，沒有閘門狀態。" }));
}

// The side sheet for an atlas entry, as data: { title, lines: [[term, value]], paragraphs, actions: [{ id, label, primary, hint }], reason }.
// An interchange type nothing can run gets no 開啟 button, and says why.
export function exampleSheet(item, { staticSite = false } = {}) {
  const lines = [["分類", item.group]];
  const paragraphs = item.description ? [item.description] : [];
  const actions = [];
  let reason = "";
  if (item.kind === "interchange") {
    lines.push(["型式", item.type], ["閘門狀態", statusText(item.status)]);
    if (item.runnable) actions.push({ id: "open", label: "開始模擬", primary: true });
    else reason = "Studio 目前沒有可以執行這個交流道型式的入口，所以這裡沒有「開啟」。型式的幾何與規範檢查在研究端，尚未接進 Studio 的案例庫。";
  } else if (item.kind === "recording") {
    lines.push(["類型", "C++ 核心預錄重播（不能改參數重跑）"]);
    actions.push({ id: "open", label: "開啟重播", primary: true, hint: "在瀏覽器內播放這段預錄，可拖時間軸、換視角、點車看資料。" });
  } else {
    const engine = staticSite ? "JavaScript 沙盒（瀏覽器內的早期引擎）" : "沙盒（本機 C++ 核心）";
    lines.push(["類型", item.sandbox ? engine : { stream: "核心串流重播", package: "核心情境套件", live: "核心即時" }[item.kind] ?? "核心案例"]);
    if (item.options?.length) lines.push(["可調整", `${item.options.length} 項（按「先設定」）`]);
    actions.push({ id: "open", label: "開始模擬", primary: true, hint: item.sandbox ? "立即開始模擬。" : "以預設設定在核心執行，完成後自動開啟重播。" });
    actions.push({ id: "configure", label: "先設定", hint: "先調整車流、種子等參數，再開始。" });
  }
  return { title: item.label, lines, paragraphs, actions, reason };
}

// --- glyphs: one road shape per kind of example -----------------------------------------------------------------------
const arc = (cx, cy, r, from, to, steps = 14) => Array.from({ length: steps + 1 }, (_, i) => {
  const angle = (from + (to - from) * i / steps) * Math.PI / 180;
  return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
});
const M = [[0.04, 0.5], [0.96, 0.5]], C = [[0.5, 0.04], [0.5, 0.96]]; // a horizontal and a vertical road across the box

// A small drawing kit over any 2D context: roads are drawn as outlines (hollow), marks in the line colour.
function kit(ctx, s, p) {
  const px = Math.max(1, Math.min(2.4, s / 40));
  const trace = points => { ctx.beginPath(); points.forEach(([x, y], i) => (i ? ctx.lineTo(x * s, y * s) : ctx.moveTo(x * s, y * s))); };
  return {
    roads(list, width = 0.14) {
      ctx.lineJoin = "round"; ctx.lineCap = "butt"; ctx.setLineDash([]);
      for (const [color, w] of [[p.line, width * s], [p.paper, Math.max(0, width * s - 2 * px)]]) {
        ctx.strokeStyle = color; ctx.lineWidth = w;
        for (const points of list) { trace(points); ctx.stroke(); }
      }
    },
    line(points, { dash = [], width = 1, color = p.line } = {}) { ctx.setLineDash(dash.map(d => d * px)); ctx.strokeStyle = color; ctx.lineWidth = px * width; trace(points); ctx.stroke(); ctx.setLineDash([]); },
    dot(x, y, r = 0.035, color = p.accent) { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x * s, y * s, r * s, 0, Math.PI * 2); ctx.fill(); },
    car(x, y, angle = 0, color = p.line) { ctx.save(); ctx.translate(x * s, y * s); ctx.rotate(angle * Math.PI / 180); ctx.fillStyle = color; ctx.fillRect(-0.06 * s, -0.035 * s, 0.12 * s, 0.07 * s); ctx.restore(); },
    cross(x, y, r = 0.06, color = p.accent) { ctx.setLineDash([]); ctx.strokeStyle = color; ctx.lineWidth = px * 1.6; trace([[x - r, y - r], [x + r, y + r]]); ctx.stroke(); trace([[x - r, y + r], [x + r, y - r]]); ctx.stroke(); },
    box(x, y, w, h, color = p.line) { ctx.setLineDash([]); ctx.strokeStyle = color; ctx.lineWidth = px; ctx.strokeRect(x * s, y * s, w * s, h * s); },
    fillBox(x, y, w, h, color = p.line) { ctx.fillStyle = color; ctx.fillRect(x * s, y * s, w * s, h * s); },
  };
}

const X = (k, list, width) => k.roads(list, width); // shorthand: every glyph starts with its roads
// Painters take the drawing kit. Names are the vocabulary of glyphFor() and of the 12 interchange ids.
export const GLYPHS = {
  generic: k => { k.roads([[[0.1, 0.5], [0.9, 0.5]]]); k.line([[0.5, 0.3], [0.5, 0.42]], { width: 1.4 }); k.dot(0.5, 0.58, 0.025); },
  crossroad: k => { X(k, [M, C]); k.line([[0.04, 0.5], [0.4, 0.5]], { dash: [4, 3] }); k.line([[0.6, 0.5], [0.96, 0.5]], { dash: [4, 3] }); k.car(0.2, 0.545); k.car(0.8, 0.455); },
  roundabout: k => { X(k, [[[0.04, 0.5], [0.3, 0.5]], [[0.7, 0.5], [0.96, 0.5]], [[0.5, 0.04], [0.5, 0.3]], [[0.5, 0.7], [0.5, 0.96]], arc(0.5, 0.5, 0.2, 0, 360, 36)]); k.car(0.5, 0.3, 0); },
  narrow: k => { X(k, [[[0.04, 0.5], [0.96, 0.5]]], 0.1); k.car(0.2, 0.5); k.car(0.8, 0.5); k.line([[0.42, 0.4], [0.42, 0.6]], { width: 2 }); k.line([[0.58, 0.4], [0.58, 0.6]], { width: 2 }); },
  roadside: k => { X(k, [[[0.04, 0.55], [0.96, 0.55]]], 0.2); k.car(0.5, 0.7); k.car(0.25, 0.5); k.line([[0.6, 0.45], [0.8, 0.45], [0.9, 0.55]], { dash: [3, 3] }); },
  crash: k => { X(k, [[[0.04, 0.5], [0.96, 0.5]]], 0.2); k.car(0.36, 0.5, 8); k.car(0.62, 0.52, -12); k.cross(0.5, 0.5, 0.07); },
  rail: k => { X(k, [[[0.04, 0.5], [0.96, 0.5]]], 0.16); k.line([[0.5, 0.05], [0.5, 0.95]], { width: 2 }); for (let i = 0; i < 7; i++) k.line([[0.44, 0.1 + i * 0.13], [0.56, 0.1 + i * 0.13]]); k.dot(0.34, 0.34, 0.03); k.dot(0.66, 0.66, 0.03); },
  crosswalk: k => { X(k, [[[0.04, 0.5], [0.96, 0.5]]], 0.3); for (let i = 0; i < 5; i++) k.fillBox(0.38 + i * 0.045, 0.37, 0.025, 0.26); },
  stop: k => { X(k, [M, C]); const pts = Array.from({ length: 9 }, (_, i) => [0.82 + 0.08 * Math.cos((i * 45 + 22.5) * Math.PI / 180), 0.2 + 0.08 * Math.sin((i * 45 + 22.5) * Math.PI / 180)]); k.line(pts, { width: 1.6 }); },
  signal: k => { X(k, [M, C]); k.box(0.62, 0.12, 0.1, 0.26); k.dot(0.67, 0.18, 0.025); k.dot(0.67, 0.25, 0.025, "#cfe3ff"); k.dot(0.67, 0.32, 0.025); },
  marking: k => { X(k, [[[0.04, 0.5], [0.96, 0.5]]], 0.34); k.line([[0.04, 0.5], [0.96, 0.5]], { dash: [5, 4] }); k.line([[0.04, 0.4], [0.5, 0.4]], { width: 2 }); k.line([[0.04, 0.6], [0.96, 0.6]], { width: 2 }); },
  hook: k => { X(k, [M, C]); k.line([[0.7, 0.5], [0.7, 0.35], [0.5, 0.35], [0.5, 0.2]], { dash: [3, 3], width: 1.6 }); k.car(0.66, 0.545); },
  exit: k => { X(k, [[[0.04, 0.5], [0.96, 0.5]], [[0.45, 0.5], [0.62, 0.75], [0.96, 0.8]]]); k.car(0.2, 0.545); },
  merge: k => { X(k, [[[0.04, 0.5], [0.96, 0.5]], [[0.04, 0.82], [0.4, 0.82], [0.62, 0.55], [0.7, 0.5]]]); k.car(0.2, 0.82); k.car(0.8, 0.5); },
  shoulder: k => { X(k, [[[0.04, 0.42], [0.96, 0.42]]], 0.2); k.line([[0.04, 0.6], [0.96, 0.6]], { dash: [4, 3] }); k.car(0.5, 0.7); },
  incident: k => { X(k, [[[0.04, 0.5], [0.96, 0.5]]], 0.24); k.cross(0.3, 0.5, 0.05); k.car(0.62, 0.5); k.line([[0.66, 0.5], [0.86, 0.5]], { dash: [3, 3] }); k.dot(0.86, 0.38, 0.03); },
  bicycle: k => { X(k, [[[0.04, 0.4], [0.96, 0.4]]], 0.2); k.line([[0.04, 0.62], [0.96, 0.62]], { width: 3 }); k.dot(0.3, 0.62, 0.05); k.dot(0.46, 0.62, 0.05); },
  parking: k => { X(k, [[[0.04, 0.3], [0.96, 0.3]]], 0.14); for (let i = 0; i < 4; i++) k.box(0.12 + i * 0.2, 0.52, 0.16, 0.3); k.car(0.2, 0.67, 90); k.car(0.6, 0.67, 90); },
  bridge: k => { X(k, [[[0.04, 0.4], [0.96, 0.4]]], 0.16); k.line([[0.04, 0.7], [0.3, 0.7], [0.4, 0.82], [0.6, 0.82], [0.7, 0.7], [0.96, 0.7]], { width: 1.4 }); k.line([[0.3, 0.52], [0.7, 0.52]], { dash: [3, 3] }); },
  debris: k => { X(k, [[[0.04, 0.5], [0.96, 0.5]]], 0.24); for (const [x, y] of [[0.4, 0.46], [0.5, 0.54], [0.58, 0.45], [0.47, 0.42]]) k.dot(x, y, 0.035); k.line([[0.04, 0.2], [0.3, 0.3], [0.5, 0.4]], { dash: [2, 3] }); },
  weather: k => { X(k, [[[0.04, 0.7], [0.96, 0.7]]], 0.16); for (let i = 0; i < 5; i++) { k.line([[0.15 + i * 0.17, 0.12], [0.1 + i * 0.17, 0.3]]); } k.line([[0.12, 0.45], [0.88, 0.45]], { dash: [2, 4] }); },
  site: k => { k.box(0.1, 0.1, 0.8, 0.8); X(k, [[[0.1, 0.62], [0.5, 0.45], [0.9, 0.5]], [[0.5, 0.45], [0.55, 0.9]]], 0.1); k.dot(0.5, 0.3, 0.05); k.line([[0.5, 0.35], [0.5, 0.42]], { width: 1.4 }); },
  live: k => { X(k, [[[0.04, 0.5], [0.96, 0.5]]], 0.16); k.dot(0.5, 0.5, 0.06); k.line(arc(0.5, 0.5, 0.16, -45, 45, 8)); k.line(arc(0.5, 0.5, 0.26, -45, 45, 8)); k.line(arc(0.5, 0.5, 0.16, 135, 225, 8)); k.line(arc(0.5, 0.5, 0.26, 135, 225, 8)); },
  brake: k => { X(k, [[[0.04, 0.5], [0.96, 0.5]]], 0.2); k.car(0.62, 0.5); k.line([[0.1, 0.5], [0.5, 0.5]], { dash: [1, 2.5], width: 2 }); k.car(0.2, 0.5); },
  av: k => { X(k, [[[0.04, 0.5], [0.96, 0.5]]], 0.24); k.car(0.4, 0.5); k.line(arc(0.46, 0.5, 0.18, -40, 40, 8)); k.line(arc(0.46, 0.5, 0.3, -30, 30, 8)); k.car(0.75, 0.45, -8); },
  // the twelve interchange types
  diamond: k => { X(k, [M, C, [[0.18, 0.5], [0.5, 0.3]], [[0.82, 0.5], [0.5, 0.3]], [[0.18, 0.5], [0.5, 0.7]], [[0.82, 0.5], [0.5, 0.7]]], 0.1); },
  trumpet: k => { X(k, [[[0.04, 0.4], [0.96, 0.4]], [[0.96, 0.82], [0.7, 0.82], ...arc(0.7, 0.62, 0.2, 90, -90, 16).slice(1)], [[0.04, 0.82], [0.7, 0.82]]], 0.1); k.dot(0.9, 0.4, 0.025); },
  parclo_a2: k => { X(k, [M, C, arc(0.7, 0.3, 0.2, 90, -180, 24), arc(0.3, 0.7, 0.2, 270, 0, 24), [[0.18, 0.5], [0.4, 0.34]], [[0.82, 0.5], [0.6, 0.66]]], 0.09); },
  cloverleaf: k => { X(k, [M, C, arc(0.66, 0.34, 0.16, 90, -180, 24), arc(0.34, 0.34, 0.16, 90, 360, 24), arc(0.66, 0.66, 0.16, 270, 540, 24), arc(0.34, 0.66, 0.16, 270, 0, 24)], 0.07); },
  cloverleaf_cd: k => { X(k, [M, C, arc(0.7, 0.3, 0.14, 90, -180, 20), arc(0.3, 0.3, 0.14, 90, 360, 20), arc(0.7, 0.7, 0.14, 270, 540, 20), arc(0.3, 0.7, 0.14, 270, 0, 20)], 0.06); k.line([[0.16, 0.41], [0.84, 0.41]]); k.line([[0.16, 0.59], [0.84, 0.59]]); },
  directional_y: k => { X(k, [[[0.04, 0.5], [0.5, 0.5]], [[0.5, 0.5], [0.96, 0.2]], [[0.5, 0.5], [0.96, 0.8]]], 0.12); },
  basketweave: k => { X(k, [M, C, [[0.08, 0.5], [0.36, 0.3], [0.64, 0.7], [0.92, 0.5]], [[0.08, 0.5], [0.36, 0.7], [0.64, 0.3], [0.92, 0.5]]], 0.07); },
  stack: k => { X(k, [M, C, [[0.18, 0.5], [0.5, 0.26]], [[0.82, 0.5], [0.5, 0.26]], [[0.18, 0.5], [0.5, 0.74]], [[0.82, 0.5], [0.5, 0.74]], [[0.3, 0.5], [0.3, 0.2], [0.5, 0.1]], [[0.7, 0.5], [0.7, 0.8], [0.5, 0.9]]], 0.07); },
  turbine: k => { X(k, [M, C, arc(0.5, 0.5, 0.2, 200, 290, 10), arc(0.5, 0.5, 0.2, 290, 380, 10), arc(0.5, 0.5, 0.2, 20, 110, 10), arc(0.5, 0.5, 0.2, 110, 200, 10)], 0.08); },
  spui: k => { X(k, [M, C, [[0.16, 0.5], [0.4, 0.4], [0.5, 0.5]], [[0.84, 0.5], [0.6, 0.6], [0.5, 0.5]]], 0.1); k.dot(0.5, 0.5, 0.05); },
  ddi: k => { X(k, [[[0.04, 0.44], [0.38, 0.44], [0.62, 0.56], [0.96, 0.56]], [[0.04, 0.56], [0.38, 0.56], [0.62, 0.44], [0.96, 0.44]], C, [[0.2, 0.5], [0.5, 0.25]], [[0.8, 0.5], [0.5, 0.75]]], 0.06); },
  double_c: k => { X(k, [M, C, arc(0.3, 0.5, 0.25, 90, 270, 18), arc(0.7, 0.5, 0.25, -90, 90, 18)], 0.08); },
};
export function paintGlyph(name, ctx, size, palette = BLUEPRINT) {
  const painter = GLYPHS[name] ?? GLYPHS.generic;
  const drawing = kit(ctx, size, palette);
  ctx.save();
  painter(drawing);
  ctx.restore();
}

// First match wins. Rules read the entry id; the group is the fallback; nothing matching draws the generic glyph.
const RULES = [
  [/^interchange:/u, null],
  [/impact|pileup|moving-crash|detached|median-intrusion|rider|pedestrian-kinematics|^crash$|collision/u, "crash"],
  [/rail-crossing/u, "rail"], [/roundabout/u, "roundabout"], [/narrow-road|narrow-rescue|passing-bay|^narrow$/u, "narrow"], [/^obstacle$/u, "debris"],
  [/stop|all-way/u, "stop"], [/flashing|outage|signal|red-vehicle|permissive|right-turn-on-red|congestion/u, "signal"],
  [/marking|work-zone/u, "marking"], [/waiting|melbourne|moped|capacity/u, "hook"], [/jurisdiction|mixed-junction|^junction$|stream-replay/u, "crossroad"],
  [/freeway-exit/u, "exit"], [/lane-change|merge|destination/u, "merge"], [/bicycle/u, "bicycle"], [/parking/u, "parking"],
  [/falling|landslide|surface-patch/u, "debris"], [/bridge|closure|detour|stream-corridor|stream-clear/u, "bridge"],
  [/pedestrian|crossing|driver-visibility|driver-response|recovery-worker/u, "crosswalk"],
  [/fog|rain|radar|sensor|mounted|visibility/u, "weather"], [/roadside|curb/u, "roadside"],
  [/shoulder|pullover|disabled|towing/u, "shoulder"], [/braking|brake|ego-/u, "brake"], [/v1-/u, "av"],
  [/^live-/u, "live"], [/site/u, "site"], [/filtering/u, "crash"],
  [/recovery|tow|winch|response|rescue|emergency|incident|boundary/u, "incident"],
];
const GROUP_GLYPH = { "碰撞與損壞": "crash", "碰撞物理基準": "crash", "道路事件": "incident", "感測與天氣": "weather", "行人與穿越": "crosswalk",
  "車輛控制": "brake", "道路與號誌": "crossroad", "核心互動示範": "crossroad", "走廊重播": "bridge", "路口重播": "crossroad", "即時核心": "live", "實地場景": "site" };
export function glyphFor(item) {
  if (item.glyph && Object.hasOwn(GLYPHS, item.glyph)) return item.glyph; // the static site's recordings name their own shape
  if (item.kind === "interchange") return Object.hasOwn(GLYPHS, item.type) ? item.type : "generic";
  for (const [pattern, name] of RULES) if (name && pattern.test(item.id)) return name;
  return GROUP_GLYPH[item.group] ?? "generic";
}

// --- the atlas page's map view --------------------------------------------------------------------------------------------
// Zoom levels (planar: one cell is 2^zoom / 4 pixels): up to 3 the districts are named blocks; from 4 each example is a
// card with its road shape; from 5 the card also carries its name. Every card is a real <button> in layout order (the
// scene list on the page's left is the canonical keyboard path); at the far zoom each district is one button instead.
const CARD_ZOOM = 4, LABEL_ZOOM = 5;
const DETAIL_ZOOM = 6; // the zoom the sheet flies to

export function createAtlas({ onSelect, onMove = () => {} }) {
  let layout = { districts: [], bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 } };
  let items = new Map(), selected = null;
  const glyphs = new Map(); // id -> glyph name

  function draw(ctx, { zoom, left, top, width, height, size }) {
    const cell = size / PLANE_EXTENT, ox = size / 2 - left, oy = size / 2 - top;
    const screen = value => value * cell;
    ctx.lineWidth = 1;
    const rects = [];
    for (const district of layout.districts) {
      const x = ox + screen(district.x), y = oy + screen(district.y), w = screen(district.w), h = screen(district.h);
      rects.push([district.group, Math.round(x), Math.round(y), Math.round(w), Math.round(h)]);
      if (x > width || y > height || x + w < 0 || y + h < 0) continue;
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = "rgba(207, 227, 255, 0.45)";
      ctx.fillStyle = "rgba(207, 227, 255, 0.05)";
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x + 0.5, y + 0.5, w, h);
      ctx.setLineDash([]);
      if (zoom < CARD_ZOOM) continue;
      ctx.fillStyle = BLUEPRINT.label;
      ctx.font = `600 ${Math.max(11, Math.min(18, cell * 1.6))}px system-ui, "Noto Sans CJK TC", sans-serif`;
      ctx.textBaseline = "middle";
      ctx.fillText(`${district.group}（${district.count}）`, x + screen(PAD), y + screen(HEADER / 2));
      for (const slot of district.slots) {
        const sx = ox + screen(slot.x), sy = oy + screen(slot.y), sw = screen(slot.w);
        if (sx > width || sy > height || sx + sw < 0 || sy + sw < 0) continue;
        const chosen = slot.id === selected;
        ctx.strokeStyle = chosen ? BLUEPRINT.accent : "rgba(207, 227, 255, 0.4)";
        ctx.lineWidth = chosen ? 2.5 : 1;
        ctx.strokeRect(sx + 0.5, sy + 0.5, sw, sw);
        const box = sw * (zoom >= LABEL_ZOOM ? 0.7 : 0.8);
        ctx.save();
        ctx.translate(sx + (sw - box) / 2, sy + (zoom >= LABEL_ZOOM ? sw * 0.06 : (sw - box) / 2));
        paintGlyph(glyphs.get(slot.id) ?? "generic", ctx, box, BLUEPRINT);
        ctx.restore();
        ctx.lineWidth = 1;
      }
    }
    view.element.dataset.districts = JSON.stringify(rects); // surface-relative pixels; the smoke test checks the first fit with it
  }

  const view = createMapView({ tiles: null, planar: { minZoom: 3, maxZoom: 8, zoom: CARD_ZOOM }, onOverlay: draw, onMove,
    label: "範例地圖（示意位置，不是真實地點）", describedBy: "mapKeys",
    onPin: (id, node) => {
      if (id.startsWith("district:")) {
        const district = layout.districts.find(entry => `district:${entry.group}` === id);
        if (district) view.flyToPlane(district.x + district.w / 2, district.y + district.h / 2, LABEL_ZOOM);
      } else onSelect(items.get(id), node);
    } });
  view.setGridColor(BLUEPRINT.grid);

  return {
    view,
    element: view.element,
    items: () => [...items.values()],
    // list: the library items plus the interchange entries, in the order they should be laid out.
    setItems(list) {
      items = new Map(list.map(item => [item.id, item]));
      glyphs.clear();
      for (const item of list) glyphs.set(item.id, glyphFor(item));
      layout = layoutAtlas(list);
      view.setPins([
        ...layout.districts.map(district => ({ id: `district:${district.group}`, kind: "district", label: `${district.group}（${district.count}）`, lines: [district.group, `（${district.count}）`],
          gx: district.x, gy: district.y, gw: district.w, gh: district.h, zoomMax: CARD_ZOOM - 1 })),
        ...layout.districts.flatMap(district => district.slots.map(slot => ({ id: slot.id, kind: "slot", label: items.get(slot.id).label,
          gx: slot.x, gy: slot.y, gw: slot.w, gh: slot.h, zoomMin: CARD_ZOOM }))),
      ]);
    },
    select(id) { selected = id; view.select(id); view.redraw(); },
    // Fly to an entry (never zooming out of what the user has chosen).
    focus(id) {
      const slot = layout.districts.flatMap(district => district.slots).find(entry => entry.id === id);
      if (slot) view.flyToPlane(slot.x + slot.w / 2, slot.y + slot.h / 2, Math.max(view.state().zoom, DETAIL_ZOOM));
    },
    // area: { left, top, right, bottom } of the visible part of the stage (see visibleArea); stage: { width, height }.
    fit(area, stage) { const { zoom, gx, gy } = atlasFit(layout.bounds, area, stage); view.flyToPlane(gx, gy, zoom); },
    node: id => view.pinNode(id),
  };
}
