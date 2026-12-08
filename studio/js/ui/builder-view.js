// Plan view transform for the road builder canvas. World coordinates are metres on the local east/north plane (y up);
// screen coordinates are CSS pixels (y down). Pure functions: the canvas code only calls these.

export const MIN_SCALE = 0.05; // px per metre
export const MAX_SCALE = 80;
export const DEFAULT_VIEW = Object.freeze({ cx: 0, cy: 0, scale: 4, width: 800, height: 600 });
const clampScale = scale => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

// view: { cx, cy } is the world point shown at the centre of a width x height screen; scale is px per metre.
export function createView(overrides = {}) {
  return { ...DEFAULT_VIEW, ...overrides, scale: clampScale(overrides.scale ?? DEFAULT_VIEW.scale) };
}

export function worldToScreen(view, [x, y]) {
  return [view.width / 2 + (x - view.cx) * view.scale, view.height / 2 - (y - view.cy) * view.scale];
}

export function screenToWorld(view, [sx, sy]) {
  return [view.cx + (sx - view.width / 2) / view.scale, view.cy - (sy - view.height / 2) / view.scale];
}

// Pan by a screen-space drag of (dx, dy) pixels: the world follows the pointer.
export function panBy(view, dx, dy) {
  return { ...view, cx: view.cx - dx / view.scale, cy: view.cy + dy / view.scale };
}

// Zoom by `factor` keeping the world point under the screen position `at` fixed.
export function zoomAt(view, factor, at) {
  const scale = clampScale(view.scale * factor);
  if (scale === view.scale) return view;
  const anchor = screenToWorld(view, at);
  const next = { ...view, scale };
  const after = screenToWorld(next, at);
  return { ...next, cx: next.cx + anchor[0] - after[0], cy: next.cy + anchor[1] - after[1] };
}

export const resizeView = (view, width, height) => ({ ...view, width: Math.max(1, width), height: Math.max(1, height) });

// Smallest "nice" step (1, 2, 5 x 10^n metres) whose on-screen size is at least `minPx`.
export function niceStep(scale, minPx = 56) {
  const need = minPx / scale;
  const power = 10 ** Math.floor(Math.log10(need));
  for (const factor of [1, 2, 5, 10]) if (factor * power >= need) return factor * power;
  return 10 * power;
}

// Grid lines covering the visible area: { step, xs: [...], ys: [...] } in world metres (major every 5th line).
export function gridLines(view, minPx = 28) {
  const step = niceStep(view.scale, minPx);
  const [x0, y1] = screenToWorld(view, [0, 0]);
  const [x1, y0] = screenToWorld(view, [view.width, view.height]);
  const range = (from, to) => {
    const out = [];
    for (let i = Math.ceil(from / step - 1e-9); i * step <= to + 1e-9 && out.length < 400; i++) out.push({ value: Number((i * step).toFixed(6)), major: i % 5 === 0 });
    return out;
  };
  return { step, xs: range(x0, x1), ys: range(y0, y1) };
}

// Scale bar: the longest round length (1, 2 or 5 x 10^n metres) that fits in `maxPx`.
export function scaleBar(view, maxPx = 140) {
  const limit = maxPx / view.scale;
  const power = 10 ** Math.floor(Math.log10(limit));
  const metres = [5, 2, 1].map(factor => factor * power).find(value => value <= limit + 1e-12) ?? power;
  return { metres, px: metres * view.scale, text: metres >= 1000 ? `${metres / 1000} km` : `${metres} m` };
}

// View that shows `bounds` ({ minX, minY, maxX, maxY }) with a margin; an empty drawing keeps the current centre.
export function fitBounds(view, bounds, marginPx = 48) {
  if (!bounds) return view;
  const w = Math.max(bounds.maxX - bounds.minX, 20), h = Math.max(bounds.maxY - bounds.minY, 20);
  const scale = clampScale(Math.min((view.width - 2 * marginPx) / w, (view.height - 2 * marginPx) / h));
  return { ...view, scale, cx: (bounds.minX + bounds.maxX) / 2, cy: (bounds.minY + bounds.maxY) / 2 };
}

// Keyboard: arrow keys pan by 40 px, "+" and "-" zoom by 1.25 about the centre.
export function keyboardView(view, key) {
  const step = 40;
  if (key === "ArrowLeft") return panBy(view, step, 0);
  if (key === "ArrowRight") return panBy(view, -step, 0);
  if (key === "ArrowUp") return panBy(view, 0, step);
  if (key === "ArrowDown") return panBy(view, 0, -step);
  if (key === "+" || key === "=") return zoomAt(view, 1.25, [view.width / 2, view.height / 2]);
  if (key === "-" || key === "_") return zoomAt(view, 0.8, [view.width / 2, view.height / 2]);
  return null;
}
