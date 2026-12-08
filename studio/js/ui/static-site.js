// Screens that exist only in the static site (see ../static-mode.js): the notes about what the page can and cannot do, the list of
// C++ core recordings, and the start page without the map. Pure helpers come first (the node tests read them); the DOM functions
// below take the nodes they change, and main.js calls them only when isStaticSite() is true.
import { STATIC_REASON, installUrl } from "../static-mode.js";
import { el } from "./forms.js";

export const RECORDING_TAG = "C++ 核心預錄（不能改參數重跑）";
export const JS_ENGINE_NOTE = "早期 JavaScript 引擎（已凍結）：在瀏覽器內即時執行，結果和 C++ 核心不同。";
// The 怎麼用 steps of the static site: only what works there. The clips below them show the local Studio.
export const STATIC_HOWTO_STEPS = Object.freeze([
  ["選場景", "按「開啟範例場景」挑一個 JavaScript 沙盒場景或 C++ 核心預錄重播。"],
  ["看模擬", "按 ▶ 播放。拖曳移動畫面、滾輪縮放，點一台車可在右側「檢查器」看它的速度與位置。"],
  ["回頭看", "預錄重播可以拖時間軸回到任何一刻；時間軸上的小菱形是碰撞、閃車等事件，點一下跳過去。有碰撞的預錄可按「力學與感測圖」。"],
  ["改參數", "只有 JavaScript 沙盒能在網站上改參數（按「先設定」），它是早期引擎，結果和 C++ 核心不同。預錄不能改參數重跑。"],
  ["自己畫", `自己畫路、框選地圖、用真實地點建立場景和做實驗，${STATIC_REASON}。下面的短片示範本機版的操作。`],
]);
export const RECORDING_ID_PREFIX = "recording:";

// One recording of replays/index.json as an entry of the scene library (ScenarioLibrary reads id, label, group, description, kind).
export function recordingEntry(row) {
  return { id: `${RECORDING_ID_PREFIX}${row.id}`, kind: "recording", group: row.group, label: row.title,
    description: `${row.summary}（${RECORDING_TAG}）`, glyph: row.glyph ?? null, recording: row };
}
export const isRecordingId = id => typeof id === "string" && id.startsWith(RECORDING_ID_PREFIX);

export const sizeText = bytes => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

// The list index.json holds; anything else (a missing or broken file) is an empty list, never an error on screen.
export function recordingRows(body) {
  const rows = Array.isArray(body?.replays) ? body.replays : [];
  return rows.filter(row => typeof row?.id === "string" && typeof row.file === "string" && typeof row.title === "string"
    && /^[a-z0-9][a-z0-9-]*\.jsonl$/u.test(row.file));
}

// A link to the install section when this page knows where it is, plain text otherwise.
export function installLink(text = "怎麼在本機執行") {
  const href = installUrl();
  return href ? el("a", { href, text }) : el("span", { text });
}

export function reasonNote(...lead) {
  return el("p", { class: "static-reason", role: "note" }, ...lead, `${STATIC_REASON}。`, " ", installLink());
}

// Index of recordings from the page's own files. A page without the meta tag (a plain export with no recordings) asks for nothing.
export async function loadRecordings(fetchJson = path => fetch(path).then(response => (response.ok ? response.json() : null))) {
  const path = document.querySelector('meta[name="junction-replays"]')?.content;
  if (!path) return [];
  return recordingRows(await Promise.resolve().then(() => fetchJson(path)).catch(() => null));
}
// The recording files sit beside index.json.
export const recordingUrl = row => new URL(row.file, new URL(document.querySelector('meta[name="junction-replays"]')?.content ?? "", document.baseURI)).href;

// The start page of the static site: what each card can do here and where the rest is. `rows` are the recordings.
export function adjustStartPage(start, rows, { onOpenRecording }) {
  const examples = start.querySelector('[data-home="examples"] span');
  if (examples) examples.textContent = `瀏覽器內的 JavaScript 沙盒（早期引擎）和 ${rows.length} 段 C++ 核心預錄重播，點一個就開始。`;
  const world = start.querySelector('[data-home="world"]');
  if (world) world.replaceChildren(el("h3", { text: "2　從地圖選地點" }),
    el("p", { class: "static-reason", role: "note" }, "搜尋地名和用 OpenStreetMap 建立場景要連線，網站版不會對外連線。", STATIC_REASON, "。", " ", installLink()));
  for (const node of start.querySelectorAll('[data-home="places"], [data-home="runs"], #homePlaces')) node.hidden = true;
  const head = start.querySelector(".home-head");
  if (head && !head.querySelector(".static-banner")) {
    head.append(el("p", { class: "static-banner", role: "note" },
      "這是網站上的靜態版 Studio：JavaScript 沙盒在你的瀏覽器裡即時執行（早期引擎，已凍結，結果和 C++ 核心不同），"
      + "C++ 核心的結果以預錄重播提供。完整功能（可調參數重跑、蓋路、地圖框選、實驗）", STATIC_REASON, "。", " ", installLink()));
  }
  const more = start.querySelector(".home-more");
  if (more && rows.length && !start.querySelector("#homeRecordings")) {
    const list = el("ul", { id: "homeRecordings", class: "home-runs" }, ...rows.map(row => el("li", {},
      el("button", { type: "button", dataset: { recording: row.id }, title: `${row.summary}\n${RECORDING_TAG}`, onclick: () => onOpenRecording(row), text: row.title }))));
    more.prepend(el("section", { class: "home-runs-block", dataset: { home: "recordings" } },
      el("h3", { class: "home-sub", text: "C++ 核心預錄重播" }), el("p", { class: "hint", text: `${RECORDING_TAG}。` }), list));
  }
}

// The strip over the viewport that says which engine the picture comes from. kind: "sandbox" | "recording" | "file" | null.
export function mountEngineNote(viewport) {
  const note = el("div", { class: "static-note", role: "note", hidden: true });
  viewport.append(note);
  return {
    show(kind) {
      if (kind === "sandbox") note.replaceChildren(JS_ENGINE_NOTE);
      else if (kind === "recording") note.replaceChildren(`${RECORDING_TAG}。要改參數重跑，`, STATIC_REASON, "。 ", installLink());
      else { note.replaceChildren(); }
      note.hidden = !kind || kind === "file";
    },
  };
}

// Tabs and screens that need the server stay out of the static site (their buttons are hidden), and the lists that would stay empty say why.
export function hideServerScreens() {
  for (const id of ["tab-core", "tab-compare", "tab-experiment"]) {
    const tab = document.getElementById(id);
    if (tab) tab.hidden = true;
  }
  const runs = document.getElementById("runList");
  if (runs) runs.replaceChildren(reasonNote("靜態版沒有執行紀錄。"));
  const home = document.getElementById("homeRuns");
  if (home) home.replaceChildren();
}

// The mechanics and sensor charts open from a button here (the lab's own button is not part of the static site).
export function mountMechanicsButton(tools, { getSource, onOpen }) {
  const button = el("button", { type: "button", id: "mechanicsButton", hidden: true, title: "碰撞曲線、被撞者量測與感測器圖（讀整份重播）", text: "力學與感測圖", onclick: onOpen });
  tools.prepend(button);
  return { update() { const source = getSource(); button.hidden = !(source?.kind === "replay" && source.frames?.length); } };
}
