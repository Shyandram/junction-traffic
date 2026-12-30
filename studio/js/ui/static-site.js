// Screens that exist only in the static site (see ../static-mode.js): the notes about what the page can and cannot do, the list of
// C++ core recordings, and the start page without the map. Pure helpers come first (the node tests read them); the DOM functions
// below take the nodes they change, and main.js calls them only when isStaticSite() is true.
import { STATIC_REASON, installUrl } from "../static-mode.js";
import { el } from "./forms.js";

export const RECORDING_TAG = "C++ recording (read-only)";
export const JS_ENGINE_NOTE = "Live sandbox · Legacy JavaScript engine. Results can differ from C++.";
// The 怎麼用 steps of the static site: only what works there. The clips below them show the local Studio.
export const STATIC_HOWTO_STEPS = Object.freeze([
  ["Choose a scene", "Browse scenarios for a live JavaScript run or open a recorded C++ run below."],
  ["Inspect traffic", "Drag to pan, scroll to zoom and select a vehicle to inspect its speed and position."],
  ["Review events", "Scrub the timeline or choose an event to jump to it. Open Mechanics and sensors for impact charts."],
  ["Change inputs", "Choose Configure in the live sandbox to change settings. C++ recordings have fixed inputs."],
  ["Build a scene", `Use local Studio to draw roads, import a map or run experiments. The archived videos show earlier versions.`],
]);
export const RECORDING_ID_PREFIX = "recording:";

// One recording of replays/index.json as an entry of the scene library (ScenarioLibrary reads id, label, group, description, kind).
export function recordingEntry(row) {
  return { id: `${RECORDING_ID_PREFIX}${row.id}`, kind: "recording", group: row.group, label: row.title,
    description: `${row.summary} · ${RECORDING_TAG}`, glyph: row.glyph ?? null, recording: row };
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
export function installLink(text = "Installation guide") {
  const href = installUrl();
  return href ? el("a", { href, text }) : el("span", { text });
}

export function reasonNote(...lead) {
  return el("p", { class: "static-reason", role: "note" }, ...lead, `${STATIC_REASON}.`, " ", installLink());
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
  if (examples) {
    examples.textContent = "Start a live intersection, passing, obstruction or crash scenario. Choose Configure to change traffic and weather.";
    start.querySelector('[data-home="examples"] h3').textContent = "Live sandbox";
    start.querySelector("#openAtlas").textContent = "Scenario map";
    start.querySelector("#openSceneLibrary").textContent = "Browse all";
  }
  const world = start.querySelector('[data-home="world"]');
  if (world) world.replaceChildren(el("h3", { text: "Local C++ simulation" }),
    el("p", { class: "static-reason", role: "note" }, "Import roads, build a junction and compare new runs. ", installLink(STATIC_REASON), "."));
  for (const node of start.querySelectorAll('[data-home="places"], [data-home="runs"], #homePlaces')) node.hidden = true;
  const head = start.querySelector(".home-head");
  if (head && !head.querySelector(".static-banner")) {
    const pages = installUrl() === "../#start";
    const guide = start.querySelector("#homeHowtoBox small");
    if (pages && guide) guide.textContent = "Controls";
    head.append(el("p", { class: "static-banner", role: "note" },
      ...(pages ? [el("a", { href: "../#demo", text: "Run the v0.12 C++ intersection" }), " in your browser. "] : []),
      "The separate sandbox uses JavaScript. "
      + "C++ recordings have fixed inputs. To change them, ", installLink("run Studio locally"), "."));
  }
  const featured = rows.find(row => row.id === "signal-junction-mixed");
  if (featured && head && !head.querySelector(".featured-run")) {
    const play = el("button", { type: "button", class: "featured-run", onclick: () => onOpenRecording(featured) },
      el("span", { text: "▶  Play " + featured.title.toLowerCase() }));
    if (installUrl() === "../#start") {
      play.prepend(el("img", { src: "../img/r7-TW-day.webp", alt: "Studio fleet preview", width: 1280, height: 720 }));
    }
    head.classList.add("has-featured");
    head.append(play);
  }
  const more = start.querySelector(".home-more");
  if (more && rows.length && !start.querySelector("#homeRecordings")) {
    const list = el("ul", { id: "homeRecordings", class: "recording-grid" }, ...rows.map(row => {
      const duration = Number.isFinite(row.duration_s) ? Math.round(row.duration_s * 10) / 10 + " s" : "";
      return el("li", {}, el("button", { type: "button", dataset: { recording: row.id },
        onclick: () => onOpenRecording(row), title: row.summary },
        el("small", { text: [row.group, duration].filter(Boolean).join(" · ") }),
        el("strong", { text: row.title }), el("span", { text: row.summary })));
    }));
    more.prepend(el("section", { class: "home-runs-block", dataset: { home: "recordings" } },
      el("h3", { class: "home-sub", text: "v0.12 C++ recordings · " + rows.length + " scenarios" }),
      el("p", { class: "hint", text: "Select a recording to explore the timeline, cameras and impact charts." }), list));
  }
}

// The strip over the viewport that says which engine the picture comes from. kind: "sandbox" | "recording" | "file" | null.
export function mountEngineNote(viewport) {
  const note = el("div", { class: "static-note", role: "note", hidden: true });
  viewport.append(note);
  return {
    show(kind) {
      if (kind === "sandbox") note.replaceChildren(JS_ENGINE_NOTE);
      else if (kind === "recording") note.replaceChildren(`${RECORDING_TAG}. To change settings, `, installLink("run Studio locally"), ".");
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
  if (runs) runs.replaceChildren(reasonNote("No saved server runs on this site. "));
  const home = document.getElementById("homeRuns");
  if (home) home.replaceChildren();
}

// The mechanics and sensor charts open from a button here (the lab's own button is not part of the static site).
export function mountMechanicsButton(tools, { getSource, onOpen }) {
  const button = el("button", { type: "button", id: "mechanicsButton", hidden: true, title: "Inspect collisions, body motion and sensors", text: "Mechanics and sensors", onclick: onOpen });
  tools.prepend(button);
  return { update() { const source = getSource(); button.hidden = !(source?.kind === "replay" && source.frames?.length); } };
}
