// Map engine for the start page and the full-screen map: web-mercator maths, a tile layer, pan and zoom.
//
// New code on purpose: region-map.js (the box-select map) is not touched by this milestone and the two are merged
// later. Everything above createMapView is pure (no DOM), so node:test can run it; the tile layer takes its image
// factory as an argument for the same reason. No tile is ever cached, prefetched or kept for offline use (OSM tile
// policy); the browser's own HTTP cache is the only cache.
import { MAX_MAP_LATITUDE } from "../region-bounds.js";
import { el } from "./forms.js";

export const TILE_SIZE = 256;
export const MIN_ZOOM = 2;
export const MAX_ZOOM = 19;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const wrap = (value, size) => ((value % size) + size) % size;

export function mercator(lon, lat) {
  const angle = clamp(lat, -MAX_MAP_LATITUDE, MAX_MAP_LATITUDE) * Math.PI / 180;
  return [(lon + 180) / 360, clamp((1 - Math.asinh(Math.tan(angle)) / Math.PI) / 2, 0, 1)];
}

export function geographic(x, y) {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * clamp(y, 0, 1)))) * 180 / Math.PI;
  return [x * 360 - 180, clamp(lat, -MAX_MAP_LATITUDE, MAX_MAP_LATITUDE)];
}

// Planar mode (the example atlas): no tiles, no wrap. The plane is PLANE_EXTENT cells across and maps onto the same unit
// square the tiles use, so pan, zoom, pins and keys are the engine's own: at zoom z one cell is 2^z / 4 pixels.
export const PLANE_EXTENT = 1024;
export const planeToUnit = (gx, gy) => [0.5 + gx / PLANE_EXTENT, 0.5 + gy / PLANE_EXTENT];
export const unitToPlane = (x, y) => [(x - 0.5) * PLANE_EXTENT, (y - 0.5) * PLANE_EXTENT];

// Smooth zoom: after a zoom step the layers are drawn at the new zoom but start scaled back to the old look, about the
// zoom anchor, and ease to 1 in ZOOM_MS. Reduced motion (or no step) means no animation: ms is 0.
export const ZOOM_MS = 150;
export function zoomTransition(delta, [x, y], reducedMotion) {
  if (reducedMotion || !delta) return { from: "", origin: "", ms: 0 };
  return { from: `scale(${2 ** -delta})`, origin: `${x}px ${y}px`, ms: ZOOM_MS };
}

export function tileUrl(template, zoom, column, row) {
  const x = wrap(column, 2 ** zoom);
  return template.replace("{z}", zoom).replace("{x}", x).replace("{y}", row);
}

// The tiles covering a width x height window whose top-left corner sits at (left, top) world pixels, nearest to the
// centre first. Columns may be negative or past the date line (they wrap in tileUrl); rows never leave the world.
export function visibleTiles(zoom, left, top, width, height) {
  if (!width || !height) return [];
  const tiles = [];
  const firstRow = Math.max(0, Math.floor(top / TILE_SIZE));
  const lastRow = Math.min(2 ** zoom, Math.ceil((top + height) / TILE_SIZE));
  for (let row = firstRow; row < lastRow; row++) {
    for (let column = Math.floor(left / TILE_SIZE); column < Math.ceil((left + width) / TILE_SIZE); column++) {
      const x = column * TILE_SIZE - left, y = row * TILE_SIZE - top;
      tiles.push({ key: `${zoom}/${column}/${row}`, zoom, column, row, x, y,
        distance: Math.hypot(x + TILE_SIZE / 2 - width / 2, y + TILE_SIZE / 2 - height / 2) });
    }
  }
  return tiles.sort((a, b) => a.distance - b.distance);
}

// Status: "none" (no basemap configured), "idle" (nothing asked yet), "loading", "online" (a tile arrived),
// "offline" (the first few tiles all failed). Offline stops the requests: only one probe is allowed, and only after
// the visible tile set changes, so a blocked server is not hammered.
const OFFLINE_AFTER = 3;
export function createTileLayer(host, { urlTemplate, createImage, maxInFlight = 3, onStatus = () => {} }) {
  const tiles = new Map(); // key -> { image, state: "loading" | "loaded" | "failed" }
  let visible = new Map();
  let inFlight = 0, loaded = 0, errors = 0, lastSignature = "";
  let status = urlTemplate ? "idle" : "none";
  const setStatus = next => { if (next !== status) { status = next; onStatus(status); } };

  function loadNext(probeOnly) {
    const limit = probeOnly ? 1 : maxInFlight;
    for (const [key, tile] of visible) {
      if (inFlight >= limit) return;
      if (tiles.has(key)) continue;
      const image = createImage();
      const entry = { image, state: "loading" };
      tiles.set(key, entry);
      inFlight++;
      const finish = state => {
        entry.state = state;
        inFlight--;
        if (state === "loaded") { loaded++; errors = 0; setStatus("online"); }
        else {
          errors++;
          image.remove();
          if (!loaded && errors >= OFFLINE_AFTER) setStatus("offline");
        }
        if (!visible.has(key)) { image.remove(); tiles.delete(key); }
        if (status !== "offline") loadNext(false);
      };
      image.addEventListener("load", () => finish("loaded"), { once: true });
      image.addEventListener("error", () => finish("failed"), { once: true });
      image.style.transform = `translate(${tile.x}px, ${tile.y}px)`;
      host.append(image);
      if (status === "idle") setStatus("loading");
      image.src = tileUrl(urlTemplate, tile.zoom, tile.column, tile.row);
    }
  }

  return {
    status: () => status,
    update(zoom, left, top, width, height) {
      if (!urlTemplate) return;
      visible = new Map(visibleTiles(zoom, left, top, width, height).map(tile => [tile.key, tile]));
      for (const [key, entry] of tiles) {
        const tile = visible.get(key);
        if (!tile) {
          entry.image.remove();
          if (entry.state !== "loading") tiles.delete(key);
        } else {
          entry.image.style.transform = `translate(${tile.x}px, ${tile.y}px)`;
          if (!entry.image.parentNode && entry.state !== "failed") host.append(entry.image);
        }
      }
      const signature = [...visible.keys()].join(",");
      const changed = signature !== lastSignature;
      lastSignature = signature;
      if (status !== "offline") loadNext(false);
      else if (changed) loadNext(true);
    },
  };
}

// WCAG contrast ratio of two #rrggbb colours.
export function contrastRatio(foreground, background) {
  const luminance = hex => {
    const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(value => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

function defaultImage() {
  const image = document.createElement("img");
  image.alt = "";
  image.draggable = false;
  image.decoding = "async";
  return image;
}

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

// The map surface. tiles: { url, maxZoom } or null (no basemap). Pins are real <button>s inside the surface, in the
// order the caller gives them (that order is the Tab order). onTiles(status) reports the tile layer's status.
//
// planar: { minZoom, maxZoom, zoom } puts the view in planar mode (see PLANE_EXTENT): pins take plane cells and may be
// rectangles (gw x gh cells, a slot that is a real <button>), with zoomMin / zoomMax between which they show.
// onOverlay(ctx, { zoom, left, top, width, height, size }) paints a canvas between the tiles and the pins (atlas glyphs,
// street vectors); `size` is the world size in pixels at this zoom, left/top the world pixel at the window's corner.
export function createMapView({ tiles, planar = null, onOverlay = null, onTiles = () => {}, onPin = () => {}, onMove = () => {}, createImage = defaultImage, label = "世界地圖", describedBy } = {}) {
  const maxZoom = planar ? planar.maxZoom : clamp(tiles?.maxZoom ?? MAX_ZOOM, MIN_ZOOM, MAX_ZOOM);
  const minZoom = planar ? planar.minZoom : MIN_ZOOM;
  const tileHost = el("div", { class: "map-tiles", "aria-hidden": "true" });
  const grid = el("canvas", { class: "map-grid", "aria-hidden": "true" });
  const overlay = el("canvas", { class: "map-overlay", "aria-hidden": "true", hidden: !onOverlay });
  const pinHost = el("div", { class: "map-pins" });
  const element = el("div", { class: `map-surface${planar ? " is-planar" : ""}`, tabindex: 0, role: "region", "aria-label": label, "aria-describedby": describedBy },
    grid, tileHost, overlay, pinHost);
  const reducedMotion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  const layer = createTileLayer(tileHost, { urlTemplate: tiles?.url ?? null, createImage, maxInFlight: 3,
    onStatus: status => { element.dataset.tiles = status; onTiles(status); redraw(); } });
  element.dataset.tiles = layer.status();

  let [centerX, centerY] = planar ? [0.5, 0.5] : mercator(0, 24);
  let zoom = planar ? planar.zoom ?? minZoom : 2, width = 0, height = 0, frame = 0, active = false, basemap = true, gesture = null;
  let gridColor = "rgba(31,35,40,0.14)", selected = null, overlayDraw = onOverlay, zoomAnimation = 0;
  const pinNodes = new Map(); // id -> { node, x, y, w, h, zoomMin, zoomMax }
  const worldSize = () => TILE_SIZE * 2 ** zoom;
  const topLeft = () => [centerX * worldSize() - width / 2, centerY * worldSize() - height / 2];

  function state() {
    if (planar) { const [x, y] = unitToPlane(centerX, centerY); return { zoom, x, y, tiles: "none" }; }
    const [lon, lat] = geographic(centerX, centerY);
    return { zoom, lat, lon, tiles: layer.status() };
  }

  function sizeCanvas(canvas) {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    return ctx;
  }

  function drawOverlay() {
    overlay.hidden = !overlayDraw;
    if (!overlayDraw) return;
    const [left, top] = topLeft();
    overlayDraw(sizeCanvas(overlay), { zoom, left, top, width, height, size: worldSize() });
  }

  // the blueprint's square grid: one cell every 64 world pixels, moving with the map
  function drawPlaneGrid() {
    const ctx = sizeCanvas(grid), [left, top] = topLeft();
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = -(((left % 64) + 64) % 64); x <= width; x += 64) { ctx.moveTo(Math.round(x) + 0.5, 0); ctx.lineTo(Math.round(x) + 0.5, height); }
    for (let y = -(((top % 64) + 64) % 64); y <= height; y += 64) { ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(width, Math.round(y) + 0.5); }
    ctx.stroke();
  }

  function drawGrid() {
    if (planar) return drawPlaneGrid();
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (grid.width !== Math.round(width * ratio) || grid.height !== Math.round(height * ratio)) {
      grid.width = Math.round(width * ratio);
      grid.height = Math.round(height * ratio);
    }
    const ctx = grid.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const [left, top] = topLeft(), size = worldSize();
    const pixelsPerDegree = size / 360;
    const step = [60, 30, 10, 5, 2, 1, 0.5, 0.1, 0.01].find(value => value * pixelsPerDegree >= 80) ?? 0.01;
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    const minLon = left / size * 360 - 180, maxLon = (left + width) / size * 360 - 180;
    for (let lon = Math.floor(minLon / step) * step; lon <= maxLon; lon += step) {
      const x = Math.round((lon + 180) / 360 * size - left) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    const [, maxLat] = geographic(0, top / size), [, minLat] = geographic(0, (top + height) / size);
    for (let lat = Math.ceil(minLat / step) * step; lat <= maxLat; lat += step) {
      const y = Math.round(mercator(0, lat)[1] * size - top) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
  }

  function paint() {
    frame = 0;
    if (!active || !width || !height) return;
    const [left, top] = topLeft(), size = worldSize();
    if (basemap && !planar) layer.update(zoom, left, top, width, height);
    else layer.update(zoom, 0, 0, 0, 0);
    const showGrid = planar || !basemap || layer.status() !== "online";
    grid.hidden = !showGrid;
    if (showGrid) drawGrid();
    drawOverlay();
    for (const { node, x, y, w, h, zoomMin, zoomMax } of pinNodes.values()) {
      const dx = planar ? x - centerX : wrap(x - centerX + 0.5, 1) - 0.5; // nearest copy of the world to the centre
      let px = width / 2 + dx * size, py = y * size - top;
      const rect = w !== undefined;
      if (rect) { px -= w * size / 2; py -= h * size / 2; }
      const [boxW, boxH] = rect ? [w * size, h * size] : [0, 0];
      node.hidden = zoom < zoomMin || zoom > zoomMax || px + boxW < -40 || px > width + 40 || py + boxH < -40 || py > height + 40;
      if (node.hidden) continue;
      node.style.transform = `translate(${px}px, ${py}px)`;
      if (rect) { node.style.width = `${boxW}px`; node.style.height = `${boxH}px`; }
    }
    const current = state();
    element.dataset.zoom = String(current.zoom);
    element.dataset.center = planar ? `${current.x.toFixed(1)},${current.y.toFixed(1)}` : `${current.lat.toFixed(5)},${current.lon.toFixed(5)}`;
    if (zoomAnimation) runZoomAnimation();
  }

  // A zoom step starts the layers scaled back to the old look (set in setZoom, before this paint drew the new zoom);
  // the next frame lets them ease to the new one.
  function runZoomAnimation() {
    const { ms } = zoomAnimation;
    zoomAnimation = 0;
    requestAnimationFrame(() => {
      for (const node of [tileHost, grid, overlay]) { node.style.transition = `transform ${ms}ms ease-out`; node.style.transform = ""; }
      setTimeout(() => { element.classList.remove("is-zooming"); for (const node of [tileHost, grid, overlay]) node.style.transition = ""; }, ms + 30);
    });
  }
  function redraw() { if (active && !frame) frame = requestAnimationFrame(paint); }

  function measure() {
    ({ width, height } = element.getBoundingClientRect());
    redraw();
  }
  const resize = new ResizeObserver(measure);
  resize.observe(element);

  const setCenter = (x, y) => { centerX = planar ? clamp(x, 0, 1) : wrap(x, 1); centerY = clamp(y, 0, 1); };
  function setZoom(delta, anchor = [width / 2, height / 2]) {
    const next = clamp(zoom + delta, minZoom, maxZoom);
    if (next === zoom) return;
    const motion = zoomTransition(next - zoom, anchor, Boolean(reducedMotion?.matches));
    const fromScreen = ([x, y]) => [centerX + (x - width / 2) / worldSize(), centerY + (y - height / 2) / worldSize()];
    const before = fromScreen(anchor);
    zoom = next;
    const after = fromScreen(anchor);
    setCenter(centerX + before[0] - after[0], centerY + before[1] - after[1]);
    if (motion.ms) {
      for (const node of [tileHost, grid, overlay]) { node.style.transition = "none"; node.style.transformOrigin = motion.origin; node.style.transform = motion.from; }
      element.classList.add("is-zooming");
      zoomAnimation = motion;
    }
    onMove(state());
    redraw();
  }

  element.addEventListener("pointerdown", event => {
    if (gesture || event.button !== 0 || !event.isPrimary || event.target.closest(".map-pin")) return;
    event.preventDefault();
    element.focus({ preventScroll: true });
    element.setPointerCapture(event.pointerId);
    gesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, centerX, centerY, moved: false };
    element.classList.add("is-dragging");
  });
  element.addEventListener("pointermove", event => {
    if (event.pointerId !== gesture?.pointerId) return;
    const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
    if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
    gesture.moved = true;
    setCenter(gesture.centerX - dx / worldSize(), gesture.centerY - dy / worldSize());
    redraw();
  });
  const end = event => {
    if (event.pointerId !== gesture?.pointerId) return;
    if (element.hasPointerCapture(event.pointerId)) element.releasePointerCapture(event.pointerId);
    gesture = null;
    element.classList.remove("is-dragging");
    onMove(state());
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) element.addEventListener(type, end);

  let lastWheel = -Infinity;
  element.addEventListener("wheel", event => {
    event.preventDefault();
    if (!event.deltaY || performance.now() - lastWheel < 100) return;
    lastWheel = performance.now();
    const rect = element.getBoundingClientRect();
    setZoom(-Math.sign(event.deltaY), [event.clientX - rect.left, event.clientY - rect.top]);
  }, { passive: false });

  element.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "+" || event.key === "=") setZoom(1);
    else if (event.key === "-" || event.key === "−") setZoom(-1);
    else if (event.target === element && Object.hasOwn(ARROWS, event.key)) {
      const pan = (event.shiftKey ? 160 : 64) / worldSize();
      const [dx, dy] = ARROWS[event.key];
      setCenter(centerX + dx * pan, centerY + dy * pan);
      onMove(state());
      redraw();
    } else return;
    event.preventDefault();
  });

  return {
    element, state, setZoom,
    flyTo({ lat, lon }, nextZoom) {
      const [x, y] = mercator(lon, lat);
      this.flyToUnit(x, y, nextZoom);
    },
    // Planar mode: fly to plane cells (gx, gy).
    flyToPlane(gx, gy, nextZoom) {
      const [x, y] = planeToUnit(gx, gy);
      this.flyToUnit(x, y, nextZoom);
    },
    flyToUnit(x, y, nextZoom) {
      // a flight is a jump, not a zoom step: drop any smooth-zoom easing still running
      element.classList.remove("is-zooming");
      zoomAnimation = 0;
      for (const node of [tileHost, grid, overlay]) { node.style.transition = ""; node.style.transform = ""; }
      zoom = clamp(nextZoom ?? zoom, minZoom, maxZoom);
      setCenter(x, y);
      onMove(state());
      redraw();
    },
    // pins: [{ id, lat, lon, label, kind }] in Tab order. Planar mode: { id, gx, gy, gw, gh, label, kind, zoomMin, zoomMax }
    // (a rectangle of plane cells with its top-left corner at gx, gy).
    setPins(pins) {
      pinNodes.clear();
      pinHost.replaceChildren();
      for (const pin of pins) {
        const rect = planar && pin.gw !== undefined;
        const node = el("button", { type: "button", class: `map-pin map-pin-${pin.kind ?? "place"}${rect ? " map-pin-rect" : ""}`, dataset: { id: pin.id },
          "aria-label": pin.label, title: pin.label, "aria-pressed": String(pin.id === selected) },
        el("span", { class: "map-pin-mark", "aria-hidden": "true" }), el("span", { class: "map-pin-label", ...(pin.lines ? {} : { text: pin.label }) }, pin.lines?.map(line => el("span", { class: "map-pin-line", text: line }))));
        node.addEventListener("click", () => onPin(pin.id, node));
        const entry = { node, label: pin.label, zoomMin: pin.zoomMin ?? -Infinity, zoomMax: pin.zoomMax ?? Infinity };
        if (rect) {
          [entry.x, entry.y] = planeToUnit(pin.gx + pin.gw / 2, pin.gy + pin.gh / 2);
          entry.w = pin.gw / PLANE_EXTENT;
          entry.h = pin.gh / PLANE_EXTENT;
        } else [entry.x, entry.y] = mercator(pin.lon, pin.lat);
        pinNodes.set(pin.id, entry);
        pinHost.append(node);
      }
      redraw();
    },
    // badges: Map(pin id -> short text such as "2 筆執行") shown on the pin and read out with its label.
    setBadges(badges) {
      for (const [id, entry] of pinNodes) {
        entry.node.querySelector(".map-pin-badge")?.remove();
        const text = badges.get(id);
        entry.node.setAttribute("aria-label", text ? `${entry.label}，${text}` : entry.label);
        if (text) entry.node.append(el("span", { class: "map-pin-badge", text, "aria-hidden": "true" }));
      }
    },
    setOverlay(draw) { overlayDraw = draw; redraw(); },
    redraw,
    pinNode: id => pinNodes.get(id)?.node ?? null,
    select(id) {
      selected = id;
      for (const [key, { node }] of pinNodes) node.setAttribute("aria-pressed", String(key === id));
    },
    setBasemap(value) { basemap = value; element.classList.toggle("is-plain", !value); redraw(); },
    setGridColor(color) { gridColor = color; redraw(); },
    setActive(value) {
      active = value;
      if (active) measure();
      else layer.update(zoom, 0, 0, 0, 0);
    },
  };
}
