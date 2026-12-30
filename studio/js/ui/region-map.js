import { MAX_MAP_LATITUDE } from "../region-bounds.js";
import { el } from "./forms.js";
import { ROUTE_COLORS } from "./site-preview.js";

const TILE_SIZE = 256;
const MAX_ZOOM = 19;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const wrap = (value, size) => ((value % size) + size) % size;
const corners = [
  { name: "nw", label: "左上角", x: "left", y: "top", oppositeX: "right", oppositeY: "bottom" },
  { name: "ne", label: "右上角", x: "right", y: "top", oppositeX: "left", oppositeY: "bottom" },
  { name: "sw", label: "左下角", x: "left", y: "bottom", oppositeX: "right", oppositeY: "top" },
  { name: "se", label: "右下角", x: "right", y: "bottom", oppositeX: "left", oppositeY: "top" },
];

function mercator(lon, lat) {
  const angle = clamp(lat, -MAX_MAP_LATITUDE, MAX_MAP_LATITUDE) * Math.PI / 180;
  return [(lon + 180) / 360, clamp((1 - Math.asinh(Math.tan(angle)) / Math.PI) / 2, 0, 1)];
}

function geographic(x, y) {
  const lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * clamp(y, 0, 1)))) * 180 / Math.PI;
  return [x * 360 - 180, clamp(lat, -MAX_MAP_LATITUDE, MAX_MAP_LATITUDE)];
}

function between([x1, y1], [x2, y2]) {
  return { left: Math.min(x1, x2), top: clamp(Math.min(y1, y2), 0, 1),
    right: Math.max(x1, x2), bottom: clamp(Math.max(y1, y2), 0, 1) };
}

function projectedBox({ minlat, minlon, maxlat, maxlon }) {
  return between(mercator(minlon, maxlat), mercator(maxlon, minlat));
}

function geographicBox(box) {
  if (!box) return null;
  const world = Math.floor(box.left);
  const [minlon, maxlat] = geographic(box.left - world, box.top);
  const [maxlon, minlat] = geographic(box.right - world, box.bottom);
  return { minlat, minlon, maxlat, maxlon };
}

function translate(box, dx, dy) {
  const y = clamp(dy, -box.top, 1 - box.bottom);
  return { left: box.left + dx, right: box.right + dx, top: box.top + y, bottom: box.bottom + y };
}

// `onStatus(true)` when tiles in view failed and none of them arrived, so the map is blank; false as soon as one is there.
export function tileLayer(host, onStatus = () => {}) {
  const tiles = new Map();
  let inFlight = 0;
  let visible = new Map();
  function report() {
    const shown = [...visible.keys()].map(key => tiles.get(key)).filter(Boolean);
    onStatus(shown.some(tile => tile.failed) && !shown.some(tile => tile.loaded));
  }
  function loadNext() {
    for (const [key, tile] of visible) {
      if (inFlight >= 2) return;
      if (tiles.has(key)) continue;
      const image = el("img", { alt: "", draggable: "false" });
      tiles.set(key, { image, loading: true });
      inFlight++;
      function finish(outcome) {
        Object.assign(tiles.get(key), { loading: false, [outcome]: true });
        inFlight--;
        if (!visible.has(key)) tiles.delete(key);
        report();
        loadNext();
      }
      image.addEventListener("load", () => finish("loaded"), { once: true });
      image.addEventListener("error", () => { image.remove(); finish("failed"); }, { once: true });
      image.style.transform = `translate(${tile.x}px, ${tile.y}px)`;
      host.append(image);
      image.src = `https://tile.openstreetmap.org/${tile.zoom}/${tile.column}/${tile.row}.png`;
    }
  }
  return (zoom, left, top, width, height) => {
    const next = [];
    const count = 2 ** zoom;
    if (width && height) {
      const firstRow = Math.max(0, Math.floor(top / TILE_SIZE));
      const lastRow = Math.min(count, Math.ceil((top + height) / TILE_SIZE));
      for (let row = firstRow; row < lastRow; row++) {
        for (let col = Math.floor(left / TILE_SIZE); col < Math.ceil((left + width) / TILE_SIZE); col++) {
          const x = col * TILE_SIZE - left, y = row * TILE_SIZE - top;
          next.push([`${zoom}/${col}/${row}`, { zoom, column: wrap(col, count), row, x, y,
            distance: Math.hypot(x + TILE_SIZE / 2 - width / 2, y + TILE_SIZE / 2 - height / 2) }]);
        }
      }
    }
    visible = new Map(next.sort((a, b) => a[1].distance - b[1].distance));
    for (const [key, { image, loading }] of tiles) {
      const tile = visible.get(key);
      if (!tile) {
        image.remove();
        if (!loading) tiles.delete(key);
      } else {
        image.style.transform = `translate(${tile.x}px, ${tile.y}px)`;
        if (!image.parentNode && (loading || image.naturalWidth)) host.append(image);
      }
    }
    report();
    loadNext();
  };
}

export function createRegionMap({ onSelection, onZoom }) {
  const tileHost = el("div", { class: "region-tiles", "aria-hidden": "true" });
  const routes = el("canvas", { class: "region-routes", "aria-hidden": "true", hidden: true });
  const boxNode = el("div", { class: "region-box", hidden: true });
  const tileError = el("p", { class: "region-tile-error", role: "status", hidden: true,
    text: "地圖底圖載入失敗，請檢查網路連線。沒有底圖時仍可搜尋地點或框選範圍。" });
  const element = el("div", { class: "region-map-surface", tabindex: 0, role: "region", "aria-label": "OpenStreetMap 世界地圖",
    "aria-describedby": "region-map-keys" }, tileHost, routes, boxNode, tileError);
  const showTiles = tileLayer(tileHost, failed => { if (tileError.hidden === failed) tileError.hidden = !failed; });
  let [centerX, centerY] = mercator(0, 24);
  let zoom = 2, width = 0, height = 0, frame = 0;
  let mode = "pan", box = null, gesture = null, keyboardAnchor = null, preview = null, active = false;
  const worldSize = () => TILE_SIZE * 2 ** zoom;
  const topLeft = () => [centerX * worldSize() - width / 2, centerY * worldSize() - height / 2];
  const toScreen = (x, y, [left, top] = topLeft()) => [x * worldSize() - left, y * worldSize() - top];
  const fromScreen = ([x, y]) => [centerX + (x - width / 2) / worldSize(), centerY + (y - height / 2) / worldSize()];
  const point = ({ clientX, clientY }) => {
    const rect = element.getBoundingClientRect();
    return [clientX - rect.left, clientY - rect.top];
  };
  const visibleBox = () => box && translate(box, Math.round(centerX - (box.left + box.right) / 2), 0);
  const setCenter = (x, y) => { centerX = x; centerY = clamp(y, 0, 1); };

  function paintRoutes(shown) {
    routes.hidden = !preview || !shown || Boolean(keyboardAnchor || gesture && gesture.type !== "pan");
    if (routes.hidden) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * ratio), pixelHeight = Math.round(height * ratio);
    if (routes.width !== pixelWidth || routes.height !== pixelHeight) {
      routes.width = pixelWidth;
      routes.height = pixelHeight;
    }
    const ctx = routes.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const { lat, lon } = preview.area.origin;
    const [east, north] = preview.overview.meters_per_degree;
    const wrapOffset = Math.round((shown.left + shown.right) / 2 - mercator(lon, lat)[0]);
    const offset = topLeft();
    function path(points) {
      ctx.beginPath();
      points.forEach(([x, y], index) => {
        const [mx, my] = mercator(lon + x / east, lat + y / north);
        const screen = toScreen(mx + wrapOffset, my, offset);
        if (index === 0) ctx.moveTo(...screen);
        else ctx.lineTo(...screen);
      });
    }
    ctx.lineJoin = ctx.lineCap = "round";
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "#8097a8";
    for (const road of preview.roads) { path(road); ctx.stroke(); }
    preview.routes.forEach((route, index) => {
      path(route.path_m);
      ctx.lineWidth = 5;
      ctx.strokeStyle = "#18242c";
      ctx.stroke();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = ROUTE_COLORS[index % ROUTE_COLORS.length];
      ctx.stroke();
    });
  }

  function paintBox(shown) {
    boxNode.hidden = !shown;
    if (shown) {
      const [left, top] = toScreen(shown.left, shown.top);
      const [right, bottom] = toScreen(shown.right, shown.bottom);
      Object.assign(boxNode.style, { left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` });
    }
  }

  function paint() {
    frame = 0;
    if (!active || !width || !height) return;
    showTiles(zoom, ...topLeft(), width, height);
    const shown = gesture?.draft ?? (keyboardAnchor && between(keyboardAnchor, [centerX, centerY])) ?? visibleBox();
    paintBox(shown);
    paintRoutes(shown);
  }

  function redraw() {
    if (active && !frame) frame = requestAnimationFrame(paint);
  }

  function measure() {
    ({ width, height } = element.getBoundingClientRect());
    redraw();
  }
  const resize = new ResizeObserver(measure);
  resize.observe(element);

  function setZoom(delta, anchor = [width / 2, height / 2]) {
    const next = clamp(zoom + delta, 0, MAX_ZOOM);
    if (next === zoom || gesture) return;
    const before = fromScreen(anchor);
    zoom = next;
    const after = fromScreen(anchor);
    setCenter(centerX + before[0] - after[0], centerY + before[1] - after[1]);
    onZoom(zoom, MAX_ZOOM);
    redraw();
  }

  function focusPlace({ lat, lon, bounds }, padding) {
    const target = bounds && projectedBox(bounds);
    const [x, y] = target ? [(target.left + target.right) / 2, (target.top + target.bottom) / 2] : mercator(lon, lat);
    const { top, right, bottom, left } = padding;
    zoom = target ? clamp(Math.floor(Math.log2(Math.min(
      Math.max(64, width - left - right) / (TILE_SIZE * (target.right - target.left)),
      Math.max(64, height - top - bottom) / (TILE_SIZE * (target.bottom - target.top)),
    ))), 0, MAX_ZOOM) : 15;
    setCenter(x + (right - left) / 2 / worldSize(), y + (bottom - top) / 2 / worldSize());
    onZoom(zoom, MAX_ZOOM);
    redraw();
  }

  function commit(value) {
    box = value;
    keyboardAnchor = null;
    preview = null;
    onSelection(geographicBox(box));
    redraw();
  }

  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  for (const corner of corners) {
    const handle = el("button", { type: "button", class: `region-handle ${corner.name}`, "aria-label": `調整框選${corner.label}` });
    handle.addEventListener("keydown", event => {
      if (!Object.hasOwn(arrows, event.key) || !box || gesture) return;
      event.preventDefault();
      const [dx, dy] = arrows[event.key];
      const step = (event.shiftKey ? 20 : 4) / worldSize();
      const [fixedX, fixedY] = [box[corner.oppositeX], box[corner.oppositeY]];
      const newX = box[corner.x] + dx * step, newY = clamp(box[corner.y] + dy * step, 0, 1);
      if (Math.sign(newX - fixedX) === Math.sign(box[corner.x] - fixedX) &&
          Math.sign(newY - fixedY) === Math.sign(box[corner.y] - fixedY)) commit(between([newX, newY], [fixedX, fixedY]));
    });
    boxNode.append(handle);
  }

  element.addEventListener("pointerdown", event => {
    if (gesture || event.button !== 0 || !event.isPrimary) return;
    keyboardAnchor = null;
    const current = visibleBox();
    const corner = current && corners.find(item => event.target.classList.contains(item.name));
    const start = point(event);
    const anchor = fromScreen(start);
    event.preventDefault();
    (corner ? event.target : element).focus({ preventScroll: true });
    element.setPointerCapture(event.pointerId);
    const type = mode === "pan" ? "pan" : corner ? "resize" : current && boxNode.contains(event.target) ? "move" : "draw";
    gesture = { pointerId: event.pointerId, type, start, anchor, current, corner, centerX, centerY };
    element.classList.add("is-dragging");
    redraw();
  });

  function move(event) {
    if (event.pointerId !== gesture?.pointerId) return;
    const location = point(event);
    const [dx, dy] = location.map((value, axis) => value - gesture.start[axis]);
    if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
    gesture.moved = true;
    const { type, current, corner, anchor } = gesture;
    if (type === "pan") setCenter(gesture.centerX - dx / worldSize(), gesture.centerY - dy / worldSize());
    else if (type === "move") gesture.draft = translate(current, dx / worldSize(), dy / worldSize());
    else if (type === "resize") {
      const cursor = [current[corner.x] + dx / worldSize(), current[corner.y] + dy / worldSize()];
      gesture.draft = between([current[corner.oppositeX], current[corner.oppositeY]], cursor);
    } else gesture.draft = between(anchor, fromScreen(location));
    redraw();
  }

  function end(cancelled) {
    if (!gesture) return;
    const { draft, pointerId } = gesture;
    gesture = null;
    if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
    element.classList.remove("is-dragging");
    if (!cancelled && draft && draft.left < draft.right && draft.top < draft.bottom) commit(draft);
    else {
      paintBox(visibleBox());
      redraw();
    }
  }

  element.addEventListener("pointermove", move);
  element.addEventListener("pointerup", event => { if (event.pointerId === gesture?.pointerId) { move(event); end(false); } });
  for (const type of ["pointercancel", "lostpointercapture"]) {
    element.addEventListener(type, event => { if (event.pointerId === gesture?.pointerId) end(true); });
  }
  let lastWheel = -Infinity;
  element.addEventListener("wheel", event => {
    event.preventDefault();
    if (!event.deltaY || performance.now() - lastWheel < 100) return;
    lastWheel = performance.now();
    setZoom(-Math.sign(event.deltaY), point(event));
  }, { passive: false });
  element.addEventListener("keydown", event => {
    if (event.defaultPrevented) return;
    if (event.key === "Escape" && gesture) end(true);
    else if (event.key === "Escape" && keyboardAnchor) {
      keyboardAnchor = null;
      redraw();
    } else if (event.key === "Enter" && event.target === element && mode === "select" && !gesture && !event.repeat) {
      if (!keyboardAnchor) keyboardAnchor = [centerX, centerY];
      else if (keyboardAnchor[0] !== centerX && keyboardAnchor[1] !== centerY) commit(between(keyboardAnchor, [centerX, centerY]));
      redraw();
    }
    else if (event.key === "+" || event.key === "=") setZoom(1);
    else if (event.key === "-" || event.key === "−") setZoom(-1);
    else if (Object.hasOwn(arrows, event.key) && !gesture) {
      const pan = (event.shiftKey ? 160 : 64) / worldSize();
      const [dx, dy] = arrows[event.key];
      setCenter(centerX + dx * pan, centerY + dy * pan);
      redraw();
    } else return;
    event.preventDefault();
  });

  return {
    element, focusPlace, setZoom,
    setMode(value) {
      end(true);
      keyboardAnchor = null;
      mode = element.dataset.mode = value;
      for (const handle of boxNode.children) handle.tabIndex = mode === "select" ? 0 : -1;
      redraw();
    },
    setBounds: bounds => { box = bounds && projectedBox(bounds); redraw(); },
    clear: () => { end(true); commit(null); },
    showPreview: value => { preview = value; redraw(); },
    setActive(value) {
      active = value;
      if (active) {
        measure();
        onZoom(zoom, MAX_ZOOM);
      } else {
        end(true);
        showTiles(zoom, 0, 0, 0, 0);
      }
    },
  };
}
