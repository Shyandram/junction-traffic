// The start page and the full-screen map. Everything Studio-specific (open a run, open a site, hide the 3D view) is
// handed in by main.js, so the wiring there stays a few lines. The map itself is map-core.js.
import { PLACES } from "../places.js";
import { distanceText } from "../units.js";
import { el } from "./forms.js";
import { atlasSearch, BLUEPRINT, createAtlas, exampleSheet, interchangeEntries, statusText, visibleArea } from "./map-atlas.js";
import { createMapView, MAX_ZOOM, MIN_ZOOM, mercator } from "./map-core.js";
import { FOOTPRINT_MIN_ZOOM, footprintBox, footprintUnits, normalizePath, runBadges } from "./map-layers.js";
import { createVectorStore, drawVector, VECTOR_MIN_ZOOM } from "./map-vector.js";

// Ink: the light theme. One source for the colours: applyTheme() turns them into CSS variables, so map.css has no
// literal colours of its own, and the tests check the same constants the page uses.
export const THEMES = {
  ink: {
    paper: "#f4f1ea", panel: "#fbfaf6", veil: "#f4f1ea", text: "#1f2328", muted: "#585d64", pin: "#c2410c",
    accent: "#1f2328", onAccent: "#f4f1ea", grid: "rgba(31, 35, 40, 0.14)",
    tileFilter: "grayscale(1) sepia(0.18) contrast(1.05) brightness(1.04)",
  },
  // Night: the dark map theme (spec 4.3). Panel, muted and accent are [design choice]; the rest is the spec's table.
  night: {
    paper: "#0f141a", panel: "#161d25", veil: "#0f141a", text: "#cdd6df", muted: "#9aa6b2", pin: "#ffb454",
    accent: "#ffb454", onAccent: "#0f141a", grid: "rgba(143, 163, 184, 0.16)",
    tileFilter: "invert(1) hue-rotate(180deg) grayscale(0.55) brightness(0.82) contrast(0.95)",
  },
  // Blueprint: only the example atlas uses it, so schematic examples are never mistaken for a real map.
  blueprint: {
    paper: BLUEPRINT.paper, panel: BLUEPRINT.panel, veil: BLUEPRINT.paper, text: BLUEPRINT.text, muted: BLUEPRINT.muted, pin: BLUEPRINT.accent,
    accent: BLUEPRINT.line, onAccent: BLUEPRINT.paper, grid: BLUEPRINT.grid, tileFilter: "none",
  },
};

// The chosen map theme (ink or night) is remembered per browser. Storage can be missing or blocked, so every access is guarded.
export const THEME_KEY = "junction-studio.map-theme";
const SAVED_THEMES = ["ink", "night"];
export function readTheme(storage) {
  try {
    const value = storage?.getItem(THEME_KEY);
    return SAVED_THEMES.includes(value) ? value : "ink";
  } catch { return "ink"; }
}
export function saveTheme(name, storage) {
  if (!SAVED_THEMES.includes(name)) return false;
  try { storage.setItem(THEME_KEY, name); return true; } catch { return false; }
}
const browserStorage = () => { try { return window.localStorage; } catch { return null; } };
const THEME_VARS = { paper: "--map-paper", panel: "--map-panel", veil: "--map-veil", text: "--map-text", muted: "--map-muted",
  pin: "--map-pin", accent: "--map-accent", onAccent: "--map-on-accent", grid: "--map-grid", tileFilter: "--map-tile-filter" };

export function applyTheme(node, name = "ink") {
  node.dataset.theme = name;
  for (const [key, variable] of Object.entries(THEME_VARS)) node.style.setProperty(variable, THEMES[name][key]);
}

// Tab order of the pins (and of the place list): north to south; places within 0.01 degrees of latitude share a row
// and go west to east; equal positions fall back to id. Does not mutate its input.
export function pinOrder(items) {
  const rows = [];
  for (const item of [...items].sort((a, b) => b.lat - a.lat || a.id.localeCompare(b.id))) {
    const row = rows.at(-1);
    if (row && row[0].lat - item.lat < 0.01) row.push(item);
    else rows.push([item]);
  }
  return rows.flatMap(row => row.sort((a, b) => a.lon - b.lon || a.id.localeCompare(b.id)));
}

// Local search over the place list (no network): name matches first, then keywords, then summary or id.
export function searchPlaces(items, query) {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const rank = item => item.name.toLowerCase().includes(needle) ? 0
    : (item.keywords ?? "").toLowerCase().includes(needle) ? 1
      : `${item.summary} ${item.id}`.toLowerCase().includes(needle) ? 2 : -1;
  return items.map(item => [rank(item), item]).filter(([score]) => score >= 0).sort((a, b) => a[0] - b[0]).map(([, item]) => item);
}

// The deepest zoom at which a geographic bounding box still fits the viewport (a point or no box: street level 15).
export function zoomForBounds(bounds, width, height) {
  if (!bounds) return 15;
  const [west, north] = mercator(bounds.minlon, bounds.maxlat), [east, south] = mercator(bounds.maxlon, bounds.minlat);
  const [dx, dy] = [east - west, south - north];
  if (!(dx > 0 && dy > 0)) return 15;
  const fit = Math.min((width * 0.8) / (256 * dx), (height * 0.8) / (256 * dy));
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM - 2, Math.floor(Math.log2(fit))));
}

// The start page is a full-screen landing page (no sidebar, inspector, camera bar or timeline on wide windows) until a scene
// is loaded or the user asks for the workbench: the scene library, a drawer button, or opening a place into the site form.
export const showsStartLayout = ({ compact, sceneLoaded, workbench }) => !compact && !sceneLoaded && !workbench;

const COPYRIGHT = "https://www.openstreetmap.org/copyright";
const FIX_THE_MAP = "https://www.openstreetmap.org/fixthemap";
const coordinates = ({ lat, lon }) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
const getJson = path => fetch(path).then(response => response.ok ? response.json() : null).catch(() => null);

// options: root (#mapHome), start (#emptyState), layout (.layout), hide ([nodes hidden while the map is open]),
// beforeOpen(), onOpenRun(name, osm), onFramePlace(place) opens the region map or returns an error, onOpenSite(options) -> truthy when the site form took it, runLabel(run), toast(text, isError),
// examples() -> the scene library's items (the atlas's entries), onOpenExample(id, { configure }) opens one exactly as the library does.
export function createMapHome({ root, start, layout, hide = [], beforeOpen = () => {}, onOpenRun, onOpenSite, onFramePlace, examples = () => [], onOpenExample = () => {}, runLabel = run => run.name, toast = () => {}, staticSite = false }) {
  let themeName = readTheme(browserStorage());
  applyTheme(root, themeName);
  root.dataset.mode = "world";
  const places = PLACES, byId = id => places.find(place => place.id === id) ?? null;
  let isOpen = false, ready = null, view = null, opener = null, sheetPlace = null, sheetOpener = null, results = [], availability = null;
  let pendingSearch = null, searchMessage = "", waitingPlace = null;
  let mode = "world", atlas = null, atlasReady = null, interchanges = [], atlasFitted = false, runsList = [], badges = new Map();
  const vectors = createVectorStore(), requestedVectors = new Set();
  const compact = new URLSearchParams(location.search).get("home") === "0";
  start.classList.toggle("is-compact", compact);

  // The one place that decides the landing layout: the class goes on <body> so the header's drawer buttons can show too.
  let workbench = false;
  function syncStart() {
    document.body.classList.toggle("is-start", showsStartLayout({ compact, sceneLoaded: start.hidden, workbench }));
  }
  function leaveStart(value = true) {
    workbench = value;
    syncStart();
  }
  new MutationObserver(syncStart).observe(start, { attributes: true, attributeFilter: ["hidden"] });
  // Capture phase: the workbench is back before the layout code focuses the drawer it opens.
  // The header's drawer buttons also work from the full-screen map: the map closes first, so the workbench it opens is the one on screen.
  for (const node of document.querySelectorAll("[data-open-drawer], #openSceneLibrary")) node.addEventListener("click", () => { leaveStart(); if (isOpen) setOpen(false); }, true);
  syncStart();

  // --- the map page ---------------------------------------------------------------------------------------------
  const status = el("div", { class: "map-sr", role: "status", "aria-live": "polite" });
  const say = text => { status.textContent = ""; status.textContent = text; };
  const announcer = () => { let last = null; return state => { if (state.zoom !== last) { last = state.zoom; say(`縮放 ${state.zoom}`); } }; };
  const search = el("input", { type: "search", id: "mapSearch", placeholder: "City or place", "aria-label": "Search for a city or place", autocomplete: "off", maxlength: "200" });
  const searchButton = el("button", { type: "submit", text: "Search", title: "Search place names (Enter)" });
  const basemap = el("button", { type: "button", id: "mapBasemap", "aria-pressed": "true", title: "Toggle map tiles", text: "Base map" });
  const night = el("button", { type: "button", id: "mapTheme", "aria-pressed": String(themeName === "night"), title: "Dark theme", text: "Night" });
  const modeSwitch = el("button", { type: "button", id: "mapSwitch", text: "Scenario map" });
  const badge = el("span", { class: "map-badge", id: "mapBadge", role: "note", hidden: true, title: "Locations on this diagram are illustrative", text: "Illustrative layout" });
  const back = el("button", { type: "button", id: "mapBack", class: "map-back", text: "← Home" });
  const zoomIn = el("button", { type: "button", "aria-label": "Zoom in", text: "+" });
  const zoomOut = el("button", { type: "button", "aria-label": "Zoom out", text: "−" });
  const bar = el("header", { class: "map-bar" }, back, modeSwitch,
    el("form", { class: "map-search", role: "search" }, search, searchButton), badge, basemap, night, el("div", { class: "map-zoom" }, zoomIn, zoomOut));
  const listHost = el("ul", { class: "map-list-items" });
  const listHint = el("p", { class: "map-list-hint", hidden: true, text: "Select a scenario to start" });
  const listTitle = el("h2", { text: "Locations" });
  const list = el("nav", { class: "map-list", "aria-label": "Locations" }, listTitle, listHint, listHost);
  const stage = el("div", { class: "map-stage" });
  const notice = el("p", { class: "map-notice", role: "note", hidden: true });
  const attribution = el("p", { class: "map-attribution" },
    el("a", { href: COPYRIGHT, target: "_blank", rel: "noopener noreferrer", text: "© OpenStreetMap contributors" }), " · ",
    el("a", { href: FIX_THE_MAP, target: "_blank", rel: "noopener noreferrer", text: "Report a map issue" }));
  const sheetTitle = el("h2", { id: "mapSheetTitle", tabindex: "-1" });
  const sheetBody = el("div", { class: "map-sheet-body" });
  const sheet = el("aside", { class: "map-sheet", role: "complementary", "aria-labelledby": "mapSheetTitle", hidden: true },
    el("button", { type: "button", class: "map-sheet-close", "aria-label": "Close sidebar", text: "×" }), sheetTitle, sheetBody);
  const keys = el("p", { id: "mapKeys", class: "map-sr", text: "Arrow keys to pan, plus and minus to zoom" });
  root.append(bar, list, stage, notice, attribution, sheet, keys, status);

  function renderList() {
    const query = search.value.trim();
    listHint.hidden = mode !== "atlas";
    if (mode === "atlas") return renderExamples(query);
    const shown = query ? searchPlaces(places, query) : pinOrder(places);
    listHost.replaceChildren(...shown.map(place => item(place, place.snapshots.length ? "" : "Pins only")),
      ...(results.length ? [el("li", { class: "map-list-heading", text: "Results" }), ...pinOrder(results).map(result => item(result, ""))] : []));
    if (searchMessage || (query && !shown.length && !results.length)) {
      listHost.prepend(el("li", { class: "map-list-empty", text: searchMessage || "No matches in the local catalogue." }));
    }
  }
  function item(place, tag) {
    const button = el("button", { type: "button", dataset: { id: place.id } }, el("span", { text: place.name }), tag && el("small", { text: tag }));
    button.addEventListener("click", () => select(place, { zoom: place.kind === "result" ? place.zoom : 15, opener: button }));
    return el("li", {}, button);
  }

  // The atlas list is the canonical keyboard path: every example, grouped like the districts, or the search matches.
  function exampleItem(example) {
    const infoOnly = example.kind === "interchange" && !example.runnable;
    const button = el("button", { type: "button", dataset: { id: example.id } }, el("span", { text: example.label }),
      example.kind === "interchange" && el("small", { text: infoOnly ? "Preview" : statusText(example.status) }));
    // One click starts an example that can run; an interchange type nothing can run opens the sheet, which says why.
    const action = infoOnly ? "Preview only" : example.kind === "recording" ? "Play recording" : "Start simulation";
    button.title = example.description ? `${example.description}\n${action}` : action;
    button.addEventListener("click", () => {
      if (infoOnly) selectExample(example, button);
      else openExample(example, "open");
    });
    return el("li", {}, button);
  }
  function renderExamples(query) {
    // The static site adds recordings after the sandbox scenes, so a group can come back later in the list: keep each group together there.
    const items = atlas?.items() ?? [];
    const all = staticSite ? [...new Set(items.map(item => item.group))].flatMap(group => items.filter(item => item.group === group)) : items;
    if (query) {
      const found = atlasSearch(all, query);
      listHost.replaceChildren(...(found.length ? found.map(exampleItem) : [el("li", { class: "map-list-empty", text: "No matching scenarios." })]));
      return;
    }
    const rows = [];
    let group = null;
    for (const example of all) {
      if (example.group !== group) { group = example.group; rows.push(el("li", { class: "map-list-heading", text: group })); }
      rows.push(exampleItem(example));
    }
    listHost.replaceChildren(...rows);
  }

  // --- the side sheet ---------------------------------------------------------------------------------------------
  const row = (term, value) => [el("dt", { text: term }), el("dd", {}, value)];
  const placeRuns = place => runsList.filter(run => run.osm && place.snapshots.some(snapshot => normalizePath(snapshot.path) === normalizePath(run.osm)));
  function markSelected(id) { if (mode === "atlas") atlas?.select(id); else view?.select(id); }
  function revealSheet(id, title, nodes, from, message) {
    sheetPlace = { id };
    sheetOpener = from ?? null;
    markSelected(id);
    sheetTitle.textContent = title;
    sheetBody.replaceChildren(...nodes);
    sheet.hidden = false;
    sheet.scrollTop = 0;
    sheetTitle.focus({ preventScroll: true });
    say(message);
  }
  function showSheet(place, from) {
    const lines = [...row("Coordinates", coordinates(place))];
    if (place.kind === "result") {
      const frame = el("button", { type: "button", class: "primary", text: "Select region here" });
      const hint = el("p", { class: "map-hint", role: "status", text: "Choose an area to preview the road network." });
      frame.addEventListener("click", () => {
        const error = onFramePlace({ label: place.name, lat: place.lat, lon: place.lon, bounds: place.bounds });
        if (error) hint.textContent = error;
      });
      return revealSheet(place.id, place.name, [el("dl", {}, ...lines), frame, hint], from,
        `${place.name}，座標 ${coordinates(place)}`);
    }
    if (place.coordinate.approx) lines.push(...row("Coordinate details", "Snapshot bounds"));
    if (place.halfSizeM) lines.push(...row("Half-width", distanceText(place.halfSizeM, place.country)));
    if (footprintBox(place)) lines.push(...row("Simulation area", `${place.bounds ? "Fixed rectangle" : `以座標為中心、半寬 ${distanceText(place.halfSizeM, place.country)}的方框`}（縮放 ${FOOTPRINT_MIN_ZOOM} 起畫在地圖上）`));
    lines.push(...row("Licence", `${place.license}・${place.attribution}`));
    const opens = place.snapshots.map(snapshot => {
      const present = availability?.get(snapshot.path) === true;
      const button = el("button", { type: "button", class: "primary", disabled: !present,
        text: place.snapshots.length > 1 ? `開啟（${snapshot.label}）` : "Open" });
      button.addEventListener("click", () => openSite(place, snapshot));
      return button;
    });
    const reason = !place.snapshots.length ? "This location only has a road alignment or reference."
      : availability === null ? "Start the Studio server."
        : place.snapshots.some(snapshot => availability.get(snapshot.path) !== true) ? "Snapshot unavailable." : "";
    const runs = placeRuns(place);
    const runNodes = runs.length ? [el("h3", { text: `已存的執行（${runs.length}）` }), el("ul", { class: "map-runs" }, ...runs.map(run => {
      const button = el("button", { type: "button", dataset: { runName: run.name }, text: runLabel(run) });
      button.addEventListener("click", () => { setOpen(false); onOpenRun(run.name, run.osm ?? null); });
      return el("li", {}, button);
    }))] : [];
    revealSheet(place.id, place.name, [el("p", { text: place.summary, title: place.code }), el("dl", {}, ...lines),
      ...(place.notes ? [el("p", { class: "map-hint", text: place.notes })] : []),
      el("div", { class: "map-sheet-actions" }, ...(opens.length ? opens : [el("button", { type: "button", class: "primary", disabled: true, text: "Open" })])),
      ...(reason ? [el("p", { class: "map-hint", text: reason })] : []), ...runNodes], from, `${place.name}，座標 ${coordinates(place)}`);
  }
  function showExampleSheet(example, from) {
    const spec = exampleSheet(example, { staticSite });
    const actions = spec.actions.map(action => {
      const button = el("button", { type: "button", class: action.primary ? "primary" : "", dataset: { action: action.id }, text: action.label, title: action.hint });
      button.addEventListener("click", () => openExample(example, action.id));
      return button;
    });
    revealSheet(example.id, spec.title, [...spec.paragraphs.map(text => el("p", { text })), el("dl", {}, ...spec.lines.flatMap(([term, value]) => row(term, value))),
      ...(actions.length ? [el("div", { class: "map-sheet-actions" }, ...actions)] : []),
      ...(spec.reason ? [el("p", { class: "map-hint", role: "note", text: spec.reason })] : [])], from, `${spec.title}，${example.group}`);
  }
  function closeSheet({ restore = true } = {}) {
    if (sheet.hidden) return;
    sheet.hidden = true;
    const id = sheetPlace?.id;
    sheetPlace = null;
    markSelected(null);
    if (restore) {
      const active = mode === "atlas" ? atlas?.view : view;
      const target = (sheetOpener?.isConnected ? sheetOpener : null) ?? active?.pinNode(id) ?? active?.element;
      target?.focus({ preventScroll: true });
    }
  }
  sheet.querySelector(".map-sheet-close").addEventListener("click", () => closeSheet());
  root.addEventListener("keydown", event => {
    if (event.key !== "Escape" || sheet.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    closeSheet();
  });

  function openSite(place, snapshot) {
    const wasWorkbench = workbench;
    leaveStart(); // the site form lives in the workspace drawer
    const opened = onOpenSite({ site: `${place.lat},${place.lon}`, osm: snapshot.path, ...(place.bounds ? { bounds: place.bounds } : { half: place.halfSizeM }), drivingSide: place.drivingSide });
    if (!opened) {
      leaveStart(wasWorkbench);
      return toast("Location form unavailable.", true);
    }
    setOpen(false);
  }

  // The map closes first so the scene (or the progress of a core run) is visible, then the library's own launcher runs.
  function openExample(example, action) {
    leaveStart();
    setOpen(false);
    onOpenExample(example.entryId ?? example.id, { configure: action === "configure" });
  }
  function selectExample(example, from) {
    atlas.select(example.id);
    atlas.focus(example.id);
    showExampleSheet(example, from ?? atlas.node(example.id));
  }

  function select(place, { zoom = 17, opener: from = null, fly = true } = {}) {
    if (pendingSearch) {
      clearSearch();
      renderList();
      from = listHost.querySelector(`[data-id="${place.id}"]`);
    }
    // Local matches can be picked before the map config and snapshot list arrive.
    if (!view) {
      waitingPlace = { place, zoom };
      return;
    }
    if (fly) view.flyTo(place, zoom);
    showSheet(place, from ?? view.pinNode(place.id));
  }

  // --- layers drawn on the world map: street vectors, footprints ----------------------------------------------------------
  // Street vectors (zoom 16 and deeper) for the places whose snapshot the server confirmed; footprints (zoom 15 and deeper).
  // dataset.roads is how many road paths the last paint drew (the smoke test reads it).
  function drawWorld(ctx, { zoom, left, top, width, height, size }) {
    let roads = 0, footprints = 0;
    const near = places.filter(place => {
      const [x, y] = mercator(place.lon, place.lat);
      const px = x * size - left, py = y * size - top;
      return px > -800 && px < width + 800 && py > -800 && py < height + 800;
    });
    if (zoom >= VECTOR_MIN_ZOOM) {
      for (const place of near) {
        const path = place.snapshots[0]?.path;
        if (!path) continue;
        const patch = vectors.get(path);
        if (patch) roads += drawVector(ctx, patch, { zoom, left, top, size, width, height }, themeName);
        else if (availability?.get(path) === true && !requestedVectors.has(path)) { requestedVectors.add(path); vectors.load(path).then(() => view?.redraw()); }
      }
    }
    if (zoom >= FOOTPRINT_MIN_ZOOM) {
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = THEMES[themeName].pin;
      for (const place of near) {
        const box = footprintBox(place);
        if (!box) continue;
        const units = footprintUnits(box);
        ctx.strokeRect(units.west * size - left, units.north * size - top, (units.east - units.west) * size, (units.south - units.north) * size);
        footprints++;
      }
      ctx.setLineDash([]);
    }
    if (view) { view.element.dataset.roads = String(roads); view.element.dataset.footprints = String(footprints); }
  }
  function applyBadges() {
    view?.setBadges(new Map([...badges].map(([id, entry]) => [id, `${entry.count} 筆執行`])));
  }

  // --- theme and mode -------------------------------------------------------------------------------------------------
  function syncTheme() {
    const name = mode === "atlas" ? "blueprint" : themeName;
    applyTheme(root, name);
    view?.setGridColor(THEMES[name].grid);
    view?.redraw();
  }
  night.addEventListener("click", () => {
    themeName = themeName === "night" ? "ink" : "night";
    saveTheme(themeName, browserStorage());
    night.setAttribute("aria-pressed", String(themeName === "night"));
    syncTheme();
    say(themeName === "night" ? "Dark theme" : "Light theme");
  });

  function setMode(next) {
    if (next === mode) return;
    closeSheet({ restore: false });
    clearSearch();
    mode = next;
    const isAtlas = mode === "atlas";
    root.dataset.mode = mode;
    root.setAttribute("aria-label", isAtlas ? "Scenario map" : "World map");
    badge.hidden = !isAtlas;
    basemap.hidden = night.hidden = isAtlas;
    notice.hidden = isAtlas || !notice.textContent;
    modeSwitch.textContent = isAtlas ? "World map" : "Scenario map";
    listTitle.textContent = isAtlas ? "Scenario list" : "Locations";
    list.setAttribute("aria-label", isAtlas ? "Scenario list" : "Locations");
    search.placeholder = isAtlas ? "Search scenarios" : "City or place";
    search.setAttribute("aria-label", isAtlas ? "Search local scenarios" : "Search for a city or place");
    search.value = "";
    if (view) view.element.hidden = isAtlas;
    if (atlas) atlas.element.hidden = !isAtlas;
    syncTheme();
    if (isOpen) { renderList(); showMode(); }
  }
  async function showMode() {
    const wanted = mode;
    if (wanted === "atlas") {
      await ensureAtlas();
      if (!isOpen || mode !== wanted) return;
      view?.setActive(false);
      atlas.setItems([...examples(), ...interchanges]);
      atlas.element.hidden = false;
      atlas.view.setActive(true);
      if (!atlasFitted) { atlasFitted = true; const rect = node => node.getBoundingClientRect(), box = rect(stage), relative = node => { const r = rect(node); return { left: r.left - box.left, top: r.top - box.top, right: r.right - box.left, bottom: r.bottom - box.top }; };
        atlas.fit(visibleArea({ left: 0, top: 0, right: box.width, bottom: box.height }, { bar: relative(bar), list: relative(list), narrow: matchMedia("(max-width: 860px)").matches }), box); }
      say(`Scenario map · Illustrative layout · ${atlas.items().length} scenarios`);
    } else {
      await ensure();
      if (!isOpen || mode !== wanted) return;
      atlas?.view.setActive(false);
      view.setActive(true);
    }
    renderList();
    if (wanted === "world" && waitingPlace) {
      const { place, zoom } = waitingPlace;
      waitingPlace = null;
      select(place, { zoom, opener: listHost.querySelector(`[data-id="${place.id}"]`) });
    }
  }

  // --- building the maps (first open) -------------------------------------------------------------------------------------
  async function ensure() {
    ready ??= (async () => {
      const [config, listing] = await Promise.all([getJson("/studio-api/map/config"), getJson("/studio-api/map/places")]);
      availability = listing ? new Map(listing.places.flatMap(place => place.snapshots.map(snapshot => [snapshot.path, snapshot.available]))) : null;
      const tiles = config?.tiles?.url ? config.tiles : null;
      if (config?.tiles?.attribution && !config.tiles.attribution.includes("OpenStreetMap")) {
        attribution.append(` · ${config.tiles.attribution}`);
      }
      view = createMapView({ tiles, describedBy: "mapKeys", onTiles: updateNotice, onOverlay: drawWorld,
        onPin: id => select(byId(id) ?? results.find(result => result.id === id), { fly: false }), onMove: announcer() });
      view.setPins(pinOrder(places).map(pinOf));
      applyBadges();
      stage.prepend(view.element);
      view.element.hidden = mode !== "world";
      syncTheme();
      basemap.disabled = !tiles;
      updateNotice(view.state().tiles);
    })();
    return ready;
  }
  function ensureAtlas() {
    atlasReady ??= (async () => {
      // The static site has no server for the interchange registry; its atlas lists the library's examples only.
      interchanges = staticSite ? [] : interchangeEntries(await getJson("/studio-api/map/interchanges"));
      atlas = createAtlas({ onSelect: (example, node) => example && selectExample(example, node), onMove: announcer() });
      stage.append(atlas.element);
      atlas.element.hidden = mode !== "atlas";
    })();
    return atlasReady;
  }
  const pinOf = place => ({ id: place.id, lat: place.lat, lon: place.lon, label: place.name, kind: place.kind ?? "place" });
  function updateNotice(state) {
    const text = state === "offline" ? "Map tiles unavailable. Showing pins."
      : state === "none" ? "No tile source configured." : "";
    notice.hidden = mode === "atlas" || !text;
    notice.textContent = text;
    if (text) say(text);
  }

  // --- search ---------------------------------------------------------------------------------------------------------
  // Local places stay on the map. Late responses cannot move the camera or replace a newer query.
  function clearSearch() {
    waitingPlace = null;
    pendingSearch?.abort();
    pendingSearch = null;
    searchButton.disabled = false;
    searchMessage = "";
    if (!results.length) return;
    if (results.some(place => place.id === sheetPlace?.id)) closeSheet({ restore: false });
    results = [];
    view.setPins(pinOrder(places).map(pinOf));
    applyBadges();
  }
  search.addEventListener("input", () => {
    clearSearch();
    renderList();
    list.scrollTop = list.scrollLeft = 0;
  });
  root.querySelector(".map-search").addEventListener("submit", async event => {
    event.preventDefault();
    const query = search.value.trim();
    if (!query) return;
    if (mode === "atlas") { // the atlas has nothing to look up on a server: Enter opens the first local match
      const [first] = atlasSearch(atlas?.items() ?? [], query);
      if (first) selectExample(first, null);
      else say("No matches");
      return;
    }
    await geocode(query);
  });
  async function geocode(query) {
    clearSearch();
    const request = new AbortController();
    pendingSearch = request;
    searchButton.disabled = true;
    searchMessage = "Searching…";
    renderList();
    list.scrollTop = list.scrollLeft = 0;
    say(searchMessage);
    try {
      const response = await fetch("/studio-api/geocode", { method: "POST", signal: request.signal,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ q: query }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error ?? `查詢失敗（HTTP ${response.status}）`);
      await ensure();
      if (request.signal.aborted) return;
      const { width, height } = view.element.getBoundingClientRect();
      results = body.results.map((row, index) => ({ id: `result-${index}`, name: row.label, lat: row.lat, lon: row.lon,
        bounds: row.bounds, kind: "result", zoom: zoomForBounds(row.bounds, width, height) }));
      view.setPins([...pinOrder(places), ...pinOrder(results)].map(pinOf));
      applyBadges();
      searchMessage = results.length ? "" : "No online results";
      say(searchMessage || `找到 ${results.length} 個地點`);
      if (results.length) view.flyTo(results[0], results[0].zoom);
    } catch (error) {
      if (request.signal.aborted) return;
      searchMessage = error instanceof TypeError ? "Place search unavailable" : error.message;
      say(searchMessage);
    } finally {
      if (!request.signal.aborted) {
        pendingSearch = null;
        searchButton.disabled = false;
        renderList();
      }
    }
  }

  // --- opening and closing ---------------------------------------------------------------------------------------
  // mode: "world" or "atlas" picks which map opens (omitted: the one used last).
  function setOpen(value, { restoreFocus = false, mode: next } = {}) {
    if (value && next) setMode(next);
    if (value === isOpen) return;
    if (value) {
      beforeOpen();
      opener = document.activeElement;
    }
    isOpen = value;
    root.hidden = !value;
    layout.classList.toggle("is-map-home", value);
    for (const node of hide) node.hidden = value;
    document.getElementById("mapMode")?.setAttribute("aria-pressed", String(value));
    if (value) {
      renderList();
      showMode();
    } else {
      closeSheet({ restore: false });
      clearSearch();
      view?.setActive(false);
      atlas?.view.setActive(false);
      if (restoreFocus) (opener?.getClientRects?.().length ? opener : document.querySelector('[data-tool="place"]') ?? document.getElementById("mapMode"))?.focus();
    }
  }
  back.addEventListener("click", () => setOpen(false, { restoreFocus: true }));
  zoomIn.addEventListener("click", () => (mode === "atlas" ? atlas?.view : view)?.setZoom(1));
  zoomOut.addEventListener("click", () => (mode === "atlas" ? atlas?.view : view)?.setZoom(-1));
  basemap.addEventListener("click", () => {
    const on = basemap.getAttribute("aria-pressed") !== "true";
    basemap.setAttribute("aria-pressed", String(on));
    view?.setBasemap(on);
  });
  modeSwitch.addEventListener("click", () => setMode(mode === "atlas" ? "world" : "atlas"));
  document.getElementById("mapMode")?.addEventListener("click", () => setOpen(!isOpen, { restoreFocus: true }));

  // --- the start page ---------------------------------------------------------------------------------------------
  function openPlace(id) {
    const place = byId(id);
    setOpen(true, { mode: "world" });
    clearSearch();
    search.value = "";
    renderList();
    select(place, { zoom: 17, opener: listHost.querySelector(`[data-id="${id}"]`) });
  }
  const placeCards = start.querySelector("#homePlaces");
  placeCards?.replaceChildren(...pinOrder(places).map(place => {
    const card = el("button", { type: "button", class: "home-place", dataset: { id: place.id } },
      el("strong", { text: place.name }), el("span", { text: place.summary, title: place.code }),
      el("small", { text: place.snapshots.length ? `${place.license}` : `${place.license}・僅圖釘` }));
    card.addEventListener("click", () => openPlace(place.id));
    return el("li", {}, card);
  }));
  if (!staticSite) start.querySelector("#openWorld")?.addEventListener("click", () => setOpen(true, { mode: "world" }));
  start.querySelector("#homeBuilder")?.addEventListener("click", () => document.getElementById("builderMode")?.click());
  start.querySelector("#homeReplay")?.addEventListener("click", () => { leaveStart(); document.getElementById("fileInput")?.click(); });
  start.querySelector("#openAtlas")?.addEventListener("click", () => setOpen(true, { mode: "atlas" }));
  if (!staticSite) start.querySelector("#homeSearch")?.addEventListener("submit", event => {
    event.preventDefault();
    const query = start.querySelector("#homeSearchInput").value.trim();
    if (!query) return;
    setOpen(true, { mode: "world" });
    search.value = query;
    geocode(query);
  });

  // The static site has no world map (no tiles, no place search, no snapshots): the example atlas is the only map, and it is the map the
  // header's 找場景 button opens. Nothing here fetches.
  if (staticSite) {
    setMode("atlas");
    modeSwitch.hidden = true;
    attribution.hidden = true;
    search.removeAttribute("aria-describedby");
  }

  // The header's 首頁 button: back to the start page from anywhere (the caller closes the other screens and pauses the scene).
  // A loaded scene stays loaded under the start page; resume() hides the start page again.
  function goHome() {
    setOpen(false);
    workbench = false;
    start.hidden = false;
    syncStart();
    start.scrollTop = 0;
  }
  function resume() {
    start.hidden = true;
    syncStart();
  }

  return {
    isOpen: () => isOpen,
    goHome,
    resume,
    mode: () => mode,
    setOpen,
    openPlace,
    setRuns(runs) {
      runsList = runs ?? [];
      badges = runBadges(places, runsList);
      applyBadges();
      const host = start.querySelector("#homeRuns");
      if (!host) return;
      const recent = runsList.slice(0, 3);
      host.replaceChildren(...(recent.length ? recent.map(run => {
        const button = el("button", { type: "button", dataset: { runName: run.name }, text: runLabel(run) });
        button.addEventListener("click", () => onOpenRun(run.name, run.osm ?? null));
        return el("li", {}, button);
      }) : [el("li", { class: "hint", text: "No saved runs" })]));
    },
  };
}
