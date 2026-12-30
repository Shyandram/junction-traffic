// The single-run time-series chart (UI-5, spec 3.4): speed, flow or queue length against simulated time, one line per design point,
// drawn from the series the lab computes from each run's replay (traffic-measures.mjs). Hand-written SVG like experiment-plot.js;
// every text that came from data goes through esc().
import { speedFactor, speedUnit } from "../units.js";
import { esc, formatNumber, niceTicks, round } from "./experiment-plot.js";

export const SERIES_KEYS = Object.freeze({
  speed_kmh: { label: "平均速度", unit: "km/h", fromZero: false },
  flow_veh_h: { label: "流量", unit: "veh/h", fromZero: true },
  queue_m: { label: "最大排隊長度", unit: "m", fromZero: true },
});

const COLORS = ["green", "cyan", "orange", "violet", "red"];
const MARGIN = { left: 64, right: 20, bottom: 52 };
const LEGEND_ROW = 16;

function textWidth(text) {
  let total = 0;
  for (const ch of String(text)) total += ch.codePointAt(0) > 0x2e80 ? 12 : 6.5;
  return total;
}

function legendRows(names, maxWidth) {
  const rows = [[]];
  let x = MARGIN.left;
  names.forEach((name, index) => {
    const width = 14 + textWidth(name) + 16;
    if (x > MARGIN.left && x + width > MARGIN.left + maxWidth) {
      rows.push([]);
      x = MARGIN.left;
    }
    rows.at(-1).push({ name, index, x });
    x += width;
  });
  return rows;
}

// series: [{ label, points: [{ t_end_s, <key>: number | null }] }]; key: one of SERIES_KEYS.
export function timeSeriesSvg({ series, key, width = 640, height = 320, country }) {
  let spec = SERIES_KEYS[key] ?? { label: key, unit: null, fromZero: false };
  // The series is written in km/h; where miles are read the chart shows mph.
  const k = spec.unit === "km/h" ? speedFactor("km/h", country) : 1;
  if (spec.unit === "km/h") spec = { ...spec, unit: speedUnit(country) };
  const lines = (series ?? []).map(item => ({ label: item.label, points: (item.points ?? []).filter(p => Number.isFinite(p.t_end_s))
    .map(p => (k !== 1 && Number.isFinite(p[key]) ? { ...p, [key]: p[key] * k } : p)) }));
  const all = lines.flatMap(line => line.points);
  const values = all.map(p => p[key]).filter(Number.isFinite);
  const rows = legendRows(lines.map(line => line.label), width - MARGIN.left - MARGIN.right);
  const top = 14 + rows.length * LEGEND_ROW;
  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = height - top - MARGIN.bottom;
  const label = `${spec.label}（${spec.unit ?? "單位未知"}）`;
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" class="exp-plot" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(`${label} 對模擬時間`)}">`];
  if (!values.length) {
    out.push(`<text class="axis-title" x="${width / 2}" y="${height / 2}" text-anchor="middle">沒有資料</text></svg>`);
    return out.join("");
  }
  let tLo = Math.min(...all.map(p => p.t_end_s));
  let tHi = Math.max(...all.map(p => p.t_end_s));
  if (tLo === tHi) { tLo -= 1; tHi += 1; }
  let lo = spec.fromZero ? Math.min(0, ...values) : Math.min(...values);
  let hi = Math.max(...values);
  if (lo === hi) { const pad = Math.abs(lo) * 0.1 || 1; lo -= pad; hi += pad; } else if (!spec.fromZero) { const pad = (hi - lo) * 0.08; lo -= pad; hi += pad; } else hi += (hi - lo) * 0.08;
  const xAt = t => MARGIN.left + (t - tLo) / (tHi - tLo) * plotW;
  const yAt = v => top + plotH - (v - lo) / (hi - lo) * plotH;
  const yTicks = niceTicks(lo, hi);
  const xTicks = niceTicks(tLo, tHi);
  out.push(`<g class="grid">${yTicks.map(v => `<line x1="${MARGIN.left}" y1="${round(yAt(v))}" x2="${width - MARGIN.right}" y2="${round(yAt(v))}"/>`).join("")}</g>`);
  out.push(`<g class="axis"><line x1="${MARGIN.left}" y1="${top}" x2="${MARGIN.left}" y2="${top + plotH}"/><line x1="${MARGIN.left}" y1="${top + plotH}" x2="${width - MARGIN.right}" y2="${top + plotH}"/></g>`);
  out.push(`<g class="ticks">${yTicks.map(v => `<text x="${MARGIN.left - 6}" y="${round(yAt(v) + 4)}" text-anchor="end">${esc(formatNumber(v))}</text>`).join("")}`
    + `${xTicks.map(t => `<text x="${round(xAt(t))}" y="${top + plotH + 16}" text-anchor="middle">${esc(formatNumber(t))}</text>`).join("")}</g>`);
  out.push(`<text class="axis-title" x="${round(MARGIN.left + plotW / 2)}" y="${height - 10}" text-anchor="middle">模擬時間（s）</text>`);
  out.push(`<text class="axis-title" transform="translate(14 ${round(top + plotH / 2)}) rotate(-90)" text-anchor="middle">${esc(label)}</text>`);
  lines.forEach((line, index) => {
    const color = `var(--${COLORS[index % COLORS.length]})`;
    // Runs of consecutive points with a value: two or more are a line, one alone is a dot; a missing value ends the run.
    const runs = [];
    let current = [];
    for (const point of line.points) {
      if (Number.isFinite(point[key])) current.push(point);
      else if (current.length) { runs.push(current); current = []; }
    }
    if (current.length) runs.push(current);
    out.push(`<g class="series">`);
    for (const run of runs) {
      if (run.length > 1) out.push(`<polyline fill="none" style="stroke:${color}" stroke-width="2" points="${run.map(p => `${round(xAt(p.t_end_s))},${round(yAt(p[key]))}`).join(" ")}"/>`);
      else out.push(`<circle cx="${round(xAt(run[0].t_end_s))}" cy="${round(yAt(run[0][key]))}" r="3" style="fill:${color}"><title>${esc(`${line.label}\n${formatNumber(run[0].t_end_s)} s：${formatNumber(run[0][key])}`)}</title></circle>`);
    }
    out.push(`</g>`);
  });
  rows.forEach((row, rowIndex) => {
    for (const item of row) {
      const color = `var(--${COLORS[item.index % COLORS.length]})`;
      const y = 6 + rowIndex * LEGEND_ROW;
      out.push(`<g class="legend"><rect x="${item.x}" y="${y}" width="10" height="10" rx="2" style="fill:${color}"/><text x="${item.x + 14}" y="${y + 9}">${esc(item.name)}</text></g>`);
    }
  });
  out.push("</svg>");
  return out.join("");
}
