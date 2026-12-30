// More SVG charts for the results view, in the same hand-written style as experiment-plot.js (no chart library): bars of the
// paired differences against a control design point, the spread of one metric over the seeds of each design point, and a
// heat map of one metric over two swept parameters. Every function returns a string, so all text from data goes through esc().
// Colours are inline `var(--name)` styles of the Studio palette; standaloneSvg() turns a chart into a file that needs no
// stylesheet.
import { esc, formatNumber, niceTicks, round } from "./experiment-plot.js";

const LABEL_CHARS = 22;
const ROW = 28;

// Raw text: callers escape the whole label they build from it.
const unitOf = metric => (metric.unit ? String(metric.unit) : "單位未知");

// Full-width characters count double.
function truncate(text, limit = LABEL_CHARS) {
  let used = 0;
  let out = "";
  for (const ch of String(text)) {
    used += ch.codePointAt(0) > 0x2e80 ? 2 : 1;
    if (used > limit) return `${out}…`;
    out += ch;
  }
  return out;
}

// Pads a [lo, hi] span so marks do not sit on the frame; a zero-width span gets room around its value.
function padded(lo, hi, fraction) {
  if (lo === hi) {
    const pad = Math.abs(lo) * 0.1 || 1;
    return [lo - pad, hi + pad];
  }
  const pad = (hi - lo) * fraction;
  return [lo - pad, hi + pad];
}

const svgOpen = (width, height, label) => `<svg xmlns="http://www.w3.org/2000/svg" class="exp-plot" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(label)}">`;

// --- paired differences ----------------------------------------------------------------------------------------------

const DIFF = { left: 150, right: 24, top: 16, bottom: 48 };

// rows: [{ label, mean, ci95: [lo, hi] | null, n }], one per design point other than the control; mean is the mean of the
// paired differences (point minus control).
export function diffBarsSvg({ rows, metric, baselineLabel = "", width = 640 }) {
  const shown = (rows ?? []).filter(row => Number.isFinite(row.mean));
  const height = DIFF.top + Math.max(1, shown.length) * ROW + DIFF.bottom;
  const plotW = width - DIFF.left - DIFF.right;
  const ends = shown.flatMap(row => (Array.isArray(row.ci95) && row.ci95.every(Number.isFinite) ? [row.mean, ...row.ci95] : [row.mean]));
  const [lo, hi] = padded(Math.min(0, ...ends), Math.max(0, ...ends), 0.06);
  const xAt = value => DIFF.left + (value - lo) / (hi - lo) * plotW;
  const ticks = niceTicks(lo, hi);
  const bottom = DIFF.top + Math.max(1, shown.length) * ROW;
  const out = [svgOpen(width, height, `${metric.label ?? metric.name} 與 ${baselineLabel} 的配對差值`)];
  out.push(`<g class="grid">${ticks.map(v => `<line x1="${round(xAt(v))}" y1="${DIFF.top}" x2="${round(xAt(v))}" y2="${bottom}"/>`).join("")}</g>`);
  out.push(`<g class="axis"><line x1="${DIFF.left}" y1="${bottom}" x2="${width - DIFF.right}" y2="${bottom}"/></g>`);
  out.push(`<g class="ticks">${ticks.map(v => `<text x="${round(xAt(v))}" y="${bottom + 16}" text-anchor="middle">${esc(formatNumber(v))}</text>`).join("")}</g>`);
  out.push(`<line class="zero" style="stroke:var(--faint)" stroke-width="1.5" x1="${round(xAt(0))}" y1="${DIFF.top}" x2="${round(xAt(0))}" y2="${bottom}"/>`);
  out.push(`<text class="axis-title" x="${round(DIFF.left + plotW / 2)}" y="${height - 10}" text-anchor="middle">${esc(`差值（${metric.label ?? metric.name}，${unitOf(metric)}）：各點 − ${baselineLabel}`)}</text>`);
  shown.forEach((row, index) => {
    const mid = DIFF.top + index * ROW + ROW / 2;
    const x0 = xAt(0);
    const x1 = xAt(row.mean);
    const ci = Array.isArray(row.ci95) && row.ci95.every(Number.isFinite) ? row.ci95 : null;
    const detail = `${row.label}\n差值 ${formatNumber(row.mean)}${ci ? `，95% 信賴區間 ${formatNumber(ci[0])} ～ ${formatNumber(ci[1])}` : "（無信賴區間）"}（n = ${row.n} 對）`;
    out.push(`<text x="${DIFF.left - 8}" y="${round(mid + 4)}" text-anchor="end">${esc(truncate(row.label))}</text>`);
    out.push(`<rect class="bar" style="fill:var(--cyan)" fill-opacity="0.55" x="${round(Math.min(x0, x1))}" y="${round(mid - 7)}" width="${round(Math.abs(x1 - x0))}" height="14"><title>${esc(detail)}</title></rect>`);
    if (ci) {
      out.push(`<line class="ci" style="stroke:var(--cyan)" stroke-width="1.5" x1="${round(xAt(ci[0]))}" y1="${round(mid)}" x2="${round(xAt(ci[1]))}" y2="${round(mid)}"/>`);
      out.push(`<line class="cap" style="stroke:var(--cyan)" stroke-width="1.5" x1="${round(xAt(ci[0]))}" y1="${round(mid - 5)}" x2="${round(xAt(ci[0]))}" y2="${round(mid + 5)}"/>`
        + `<line class="cap" style="stroke:var(--cyan)" stroke-width="1.5" x1="${round(xAt(ci[1]))}" y1="${round(mid - 5)}" x2="${round(xAt(ci[1]))}" y2="${round(mid + 5)}"/>`);
    }
  });
  out.push("</svg>");
  return out.join("");
}

// --- distribution over seeds -----------------------------------------------------------------------------------------

// q-th quantile of an ascending list by linear interpolation between order statistics (Hyndman and Fan type 7, the default
// of R and NumPy); null for an empty list.
export function quantile(sorted, q) {
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * q;
  const below = Math.floor(position);
  const above = Math.ceil(position);
  return sorted[below] + (sorted[above] - sorted[below]) * (position - below);
}

const DIST = { left: 64, right: 20, top: 14, bottom: 56 };
const BOX_MIN_N = 4;

// groups: [{ label, values: [{ seed, value }] }], one per design point. Every value is a dot; with two or more values a
// whisker from minimum to maximum and the median, with four or more also a box from the first to the third quartile.
export function distributionSvg({ groups, metric, width = 640, height = 320 }) {
  const kept = (groups ?? []).map(group => ({ ...group, values: (group.values ?? []).filter(item => Number.isFinite(item.value)) }))
    .filter(group => group.values.length);
  const plotW = width - DIST.left - DIST.right;
  const plotH = height - DIST.top - DIST.bottom;
  const all = kept.flatMap(group => group.values.map(item => item.value));
  const [lo, hi] = padded(all.length ? Math.min(...all) : 0, all.length ? Math.max(...all) : 1, 0.08);
  const yAt = value => DIST.top + plotH - (value - lo) / (hi - lo) * plotH;
  const slot = plotW / Math.max(1, kept.length);
  const yTicks = niceTicks(lo, hi);
  const out = [svgOpen(width, height, `${metric.label ?? metric.name} 各設計點的分布`)];
  out.push(`<g class="grid">${yTicks.map(v => `<line x1="${DIST.left}" y1="${round(yAt(v))}" x2="${width - DIST.right}" y2="${round(yAt(v))}"/>`).join("")}</g>`);
  out.push(`<g class="axis"><line x1="${DIST.left}" y1="${DIST.top}" x2="${DIST.left}" y2="${DIST.top + plotH}"/><line x1="${DIST.left}" y1="${DIST.top + plotH}" x2="${width - DIST.right}" y2="${DIST.top + plotH}"/></g>`);
  out.push(`<g class="ticks">${yTicks.map(v => `<text x="${DIST.left - 6}" y="${round(yAt(v) + 4)}" text-anchor="end">${esc(formatNumber(v))}</text>`).join("")}</g>`);
  out.push(`<text class="axis-title" transform="translate(14 ${round(DIST.top + plotH / 2)}) rotate(-90)" text-anchor="middle">${esc(`${metric.label ?? metric.name}（${unitOf(metric)}）`)}</text>`);
  kept.forEach((group, index) => {
    const cx = DIST.left + slot * (index + 0.5);
    const sorted = group.values.map(item => item.value).sort((a, b) => a - b);
    out.push(`<text x="${round(cx)}" y="${DIST.top + plotH + 16}" text-anchor="middle">${esc(truncate(group.label, Math.max(8, Math.floor(slot / 6.5))))}</text>`);
    if (sorted.length >= 2) {
      out.push(`<line class="whisker" style="stroke:var(--faint)" stroke-width="1.5" x1="${round(cx)}" y1="${round(yAt(sorted[0]))}" x2="${round(cx)}" y2="${round(yAt(sorted.at(-1)))}"/>`);
    }
    if (sorted.length >= BOX_MIN_N) {
      const q1 = quantile(sorted, 0.25);
      const q3 = quantile(sorted, 0.75);
      out.push(`<rect class="box" style="fill:var(--violet)" fill-opacity="0.25" stroke="var(--violet)" x="${round(cx - 14)}" y="${round(yAt(q3))}" width="28" height="${round(yAt(q1) - yAt(q3))}"/>`);
    }
    if (sorted.length >= 2) {
      const median = quantile(sorted, 0.5);
      out.push(`<line class="median" style="stroke:var(--violet)" stroke-width="2" x1="${round(cx - 14)}" y1="${round(yAt(median))}" x2="${round(cx + 14)}" y2="${round(yAt(median))}"/>`);
    }
    // Dots in seed order, nudged sideways in a repeating pattern so equal values stay visible.
    group.values.forEach((item, i) => {
      const detail = `${group.label}\n${item.seed === null || item.seed === undefined ? "" : `seed ${item.seed}：`}${formatNumber(item.value)}`;
      out.push(`<circle class="dot" style="fill:var(--cyan)" cx="${round(cx + ((i % 5) - 2) * 4)}" cy="${round(yAt(item.value))}" r="3.5"><title>${esc(detail)}</title></circle>`);
    });
  });
  out.push("</svg>");
  return out.join("");
}

// --- heat map ----------------------------------------------------------------------------------------------------------

const HEAT_LOW = [38, 65, 79];
const HEAT_HIGH = [137, 217, 231];
const HEAT = { left: 84, right: 96, top: 16, bottom: 56, maxCellW: 96, cellH: 36 };

// A colour from dark (t = 0) to light (t = 1) of the Studio cyan; t is clamped.
export function heatColor(t) {
  const clamped = Math.min(1, Math.max(0, t));
  return `#${HEAT_LOW.map((low, i) => Math.round(low + (HEAT_HIGH[i] - low) * clamped).toString(16).padStart(2, "0")).join("")}`;
}

function ordered(values) {
  const unique = [...new Set(values.map(value => JSON.stringify(value)))].map(text => JSON.parse(text));
  return unique.every(value => typeof value === "number") ? unique.sort((a, b) => a - b) : unique;
}

// cells: [{ x, y, mean, n }], the mean of the metric at each pair of the two swept parameters. x runs left to right, y from the
// bottom up, both in ascending order for numbers and in the given order otherwise. A pair that was never run is drawn empty.
export function heatmapSvg({ cells, xKey, yKey, metric, width = 640 }) {
  const usable = (cells ?? []).filter(cell => Number.isFinite(cell.mean));
  const xs = ordered((cells ?? []).map(cell => cell.x));
  const ys = ordered((cells ?? []).map(cell => cell.y));
  const cellW = Math.min(HEAT.maxCellW, (width - HEAT.left - HEAT.right) / Math.max(1, xs.length));
  const cellH = HEAT.cellH;
  const gridH = Math.max(1, ys.length) * cellH;
  const height = HEAT.top + gridH + HEAT.bottom;
  const means = usable.map(cell => cell.mean);
  const lo = means.length ? Math.min(...means) : 0;
  const hi = means.length ? Math.max(...means) : 1;
  const tOf = value => (hi === lo ? 0.5 : (value - lo) / (hi - lo));
  const key = value => JSON.stringify(value);
  const byPair = new Map((cells ?? []).map(cell => [`${key(cell.x)}|${key(cell.y)}`, cell]));
  const label = value => (typeof value === "string" ? value : formatNumber(value));
  const out = [svgOpen(width, height, `${metric.label ?? metric.name} 對 ${xKey} 與 ${yKey}`)];
  out.push(`<defs><linearGradient id="exp-heat-scale" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="${heatColor(0)}"/><stop offset="1" stop-color="${heatColor(1)}"/></linearGradient></defs>`);
  ys.forEach((yValue, row) => {
    const top = HEAT.top + (ys.length - 1 - row) * cellH;
    out.push(`<text x="${HEAT.left - 8}" y="${round(top + cellH / 2 + 4)}" text-anchor="end">${esc(truncate(label(yValue), 12))}</text>`);
    xs.forEach((xValue, column) => {
      const left = HEAT.left + column * cellW;
      const cell = byPair.get(`${key(xValue)}|${key(yValue)}`);
      const geometry = `x="${round(left)}" y="${round(top)}" width="${round(cellW)}" height="${cellH}"`;
      const data = `data-x="${esc(xValue)}" data-y="${esc(yValue)}"`;
      if (!cell || !Number.isFinite(cell.mean)) {
        out.push(`<rect class="cell empty" ${data} ${geometry} fill="none" stroke="var(--line)" stroke-dasharray="3 3"><title>${esc(`${xKey} = ${xValue}，${yKey} = ${yValue}：沒有資料`)}</title></rect>`);
        out.push(`<text x="${round(left + cellW / 2)}" y="${round(top + cellH / 2 + 4)}" text-anchor="middle">—</text>`);
        return;
      }
      const t = tOf(cell.mean);
      out.push(`<rect class="cell" ${data} ${geometry} fill="${heatColor(t)}" stroke="var(--panel)"><title>${esc(`${xKey} = ${xValue}，${yKey} = ${yValue}\n平均 ${formatNumber(cell.mean)}（n = ${cell.n}）`)}</title></rect>`);
      out.push(`<text x="${round(left + cellW / 2)}" y="${round(top + cellH / 2 + 4)}" text-anchor="middle" style="fill:${t < 0.6 ? "var(--ink)" : "#10161b"}">${esc(formatNumber(cell.mean))}</text>`);
    });
  });
  xs.forEach((xValue, column) => {
    out.push(`<text x="${round(HEAT.left + column * cellW + cellW / 2)}" y="${HEAT.top + gridH + 16}" text-anchor="middle">${esc(truncate(label(xValue), Math.max(6, Math.floor(cellW / 6.5))))}</text>`);
  });
  out.push(`<text class="axis-title" x="${round(HEAT.left + (xs.length * cellW) / 2)}" y="${height - 10}" text-anchor="middle">${esc(xKey)}</text>`);
  out.push(`<text class="axis-title" transform="translate(14 ${round(HEAT.top + gridH / 2)}) rotate(-90)" text-anchor="middle">${esc(yKey)}</text>`);
  // Colour bar with the extreme values; the metric and unit are its title.
  const barX = width - HEAT.right + 28;
  out.push(`<rect x="${barX}" y="${HEAT.top}" width="12" height="${gridH}" fill="url(#exp-heat-scale)" stroke="var(--line)"/>`);
  out.push(`<text x="${barX + 18}" y="${HEAT.top + 10}">${esc(formatNumber(hi))}</text><text x="${barX + 18}" y="${HEAT.top + gridH}">${esc(formatNumber(lo))}</text>`);
  out.push(`<text x="${barX + 6}" y="${HEAT.top + gridH + 16}" text-anchor="middle">${esc(unitOf(metric))}</text>`);
  out.push("</svg>");
  return out.join("");
}

// --- download ------------------------------------------------------------------------------------------------------------

// The Studio palette (studio.css :root), for files that are opened without the stylesheet.
const PALETTE = { panel: "#171d23", line: "#34414d", ink: "#eff4f7", muted: "#b6c2cc", faint: "#9aabb9", orange: "#ffbc81",
  green: "#86e3cd", red: "#ffad9d", cyan: "#89d9e7", violet: "#d2bcf5" };
const FILE_STYLE = `.exp-plot .grid line{stroke:${PALETTE.line};stroke-width:1;opacity:.55}.exp-plot .axis line{stroke:${PALETTE.faint};stroke-width:1}`
  + `.exp-plot text{fill:${PALETTE.muted};font:11px "Segoe UI","Microsoft JhengHei","Noto Sans TC",system-ui,sans-serif}`
  + `.exp-plot .axis-title{fill:${PALETTE.ink};font-size:12px}.exp-plot .legend text{fill:${PALETTE.ink}}.exp-plot circle{stroke:${PALETTE.panel};stroke-width:1.5}`;

// A chart as a file of its own: palette values in place of var(--name), the rules that studio.css gives .exp-plot, and a
// background.
export function standaloneSvg(svg) {
  const resolved = svg.replace(/var\(--([a-z]+)\)/g, (match, name) => PALETTE[name] ?? match);
  const opened = resolved.replace(/^(<svg\b[^>]*>)/, `$1<style>${FILE_STYLE}</style><rect width="100%" height="100%" fill="${PALETTE.panel}"/>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${opened}`;
}

// href for an <a download> link; a data URL, so the page makes no request for it.
export const svgDownloadHref = svg => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(standaloneSvg(svg))}`;
