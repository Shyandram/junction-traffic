// SVG for the mechanics and sensor charts (UI-8). Hand-written like experiment-plot.js; every text that came from data goes through esc().
// Each function returns a string. With no data to draw a function returns a box with the reason (never an empty frame).
import { speedFactor, speedUnit } from "../units.js";
import { esc, formatNumber, niceTicks, round } from "./experiment-plot.js";

// Green and cyan are close in the dark theme, so the first two series are green and orange.
const COLORS = ["green", "orange", "violet", "cyan", "red"];
const MARGIN = { left: 64, right: 20, bottom: 48 };
const LEGEND_ROW = 16;
const MAX_DOTS = 2500;

const color = index => `var(--${COLORS[index % COLORS.length]})`;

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

const open = (width, height, label) => `<svg xmlns="http://www.w3.org/2000/svg" class="exp-plot mech-plot" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(label)}">`;

// A text-only chart: the reason there is nothing to draw, wrapped to the width.
export function messageSvg(text, { width = 640, height = 120, label = "No data" } = {}) {
  const lines = [];
  let line = "";
  for (const ch of String(text)) {
    if (textWidth(line + ch) > width - 40) { lines.push(line); line = ""; }
    line += ch;
  }
  if (line) lines.push(line);
  const top = height / 2 - ((lines.length - 1) * 18) / 2;
  return `${open(width, height, label)}${lines.map((item, index) => `<text class="axis-title" x="${width / 2}" y="${round(top + index * 18)}" text-anchor="middle">${esc(item)}</text>`).join("")}</svg>`;
}

function span(values, { fromZero = false } = {}) {
  let lo = Math.min(...values), hi = Math.max(...values);
  if (fromZero) lo = Math.min(0, lo);
  if (lo === hi) {
    const pad = Math.abs(lo) * 0.1 || 1;
    return [lo - pad, hi + pad];
  }
  const pad = (hi - lo) * 0.08;
  return [fromZero && lo === 0 ? 0 : lo - pad, hi + pad];
}

// lines: [{ label, points: [{ x, y }] }] (y null breaks the line); vlines: [{ x, label }]; hlines: [{ y, label, color? }].
// Used for the curves against time, with units on both axes (xTitle and yTitle include them).
export function lineChartSvg({ lines, xTitle, yTitle, vlines = [], hlines = [], width = 640, height = 260, fromZero = false, emptyText = "No points available.", label = null }) {
  const drawn = (lines ?? []).map(item => ({ label: item.label, points: (item.points ?? []).filter(p => Number.isFinite(p.x)) }));
  const ys = drawn.flatMap(item => item.points.map(p => p.y)).filter(Number.isFinite);
  if (!ys.length) return messageSvg(emptyText, { width, label: label ?? yTitle });
  const names = drawn.map(item => item.label);
  const rows = legendRows(names, width - MARGIN.left - MARGIN.right);
  const top = 14 + rows.length * LEGEND_ROW;
  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = height - top - MARGIN.bottom;
  const xs = drawn.flatMap(item => item.points.map(p => p.x)).concat(vlines.map(item => item.x));
  let xLo = Math.min(...xs), xHi = Math.max(...xs);
  if (xLo === xHi) { xLo -= 0.5; xHi += 0.5; }
  const [yLo, yHi] = span(ys.concat(hlines.map(item => item.y).filter(Number.isFinite)), { fromZero });
  const xAt = x => MARGIN.left + (x - xLo) / (xHi - xLo) * plotW;
  const yAt = y => top + plotH - (y - yLo) / (yHi - yLo) * plotH;
  const yTicks = niceTicks(yLo, yHi), xTicks = niceTicks(xLo, xHi);
  const out = [open(width, height, label ?? `${yTitle}  vs  ${xTitle}`)];
  out.push(`<g class="grid">${yTicks.map(v => `<line x1="${MARGIN.left}" y1="${round(yAt(v))}" x2="${width - MARGIN.right}" y2="${round(yAt(v))}"/>`).join("")}</g>`);
  out.push(`<g class="axis"><line x1="${MARGIN.left}" y1="${top}" x2="${MARGIN.left}" y2="${top + plotH}"/><line x1="${MARGIN.left}" y1="${top + plotH}" x2="${width - MARGIN.right}" y2="${top + plotH}"/></g>`);
  out.push(`<g class="ticks">${yTicks.map(v => `<text x="${MARGIN.left - 6}" y="${round(yAt(v) + 4)}" text-anchor="end">${esc(formatNumber(v))}</text>`).join("")}`
    + `${xTicks.map(v => `<text x="${round(xAt(v))}" y="${top + plotH + 16}" text-anchor="middle">${esc(formatNumber(v))}</text>`).join("")}</g>`);
  out.push(`<text class="axis-title" x="${round(MARGIN.left + plotW / 2)}" y="${height - 8}" text-anchor="middle">${esc(xTitle)}</text>`);
  out.push(`<text class="axis-title" transform="translate(14 ${round(top + plotH / 2)}) rotate(-90)" text-anchor="middle">${esc(yTitle)}</text>`);
  for (const item of vlines) {
    out.push(`<g class="marker"><line style="stroke:var(--faint)" stroke-dasharray="4 3" x1="${round(xAt(item.x))}" y1="${top}" x2="${round(xAt(item.x))}" y2="${top + plotH}"/>`
      + `<text x="${round(xAt(item.x)) + 4}" y="${top + 11}">${esc(item.label)}</text></g>`);
  }
  for (const item of hlines) {
    if (!Number.isFinite(item.y)) continue;
    out.push(`<g class="marker"><line style="stroke:${item.color ?? "var(--faint)"}" stroke-dasharray="6 4" x1="${MARGIN.left}" y1="${round(yAt(item.y))}" x2="${width - MARGIN.right}" y2="${round(yAt(item.y))}"/>`
      + `<text x="${width - MARGIN.right - 4}" y="${round(yAt(item.y)) - 4}" text-anchor="end">${esc(item.label)}</text></g>`);
  }
  drawn.forEach((item, index) => {
    const runs = [];
    let current = [];
    for (const p of item.points) {
      if (Number.isFinite(p.y)) current.push(p);
      else if (current.length) { runs.push(current); current = []; }
    }
    if (current.length) runs.push(current);
    out.push("<g class=\"series\">");
    for (const run of runs) {
      if (run.length > 1) out.push(`<polyline fill="none" style="stroke:${color(index)}" stroke-width="2" points="${run.map(p => `${round(xAt(p.x))},${round(yAt(p.y))}`).join(" ")}"/>`);
      else out.push(`<circle cx="${round(xAt(run[0].x))}" cy="${round(yAt(run[0].y))}" r="3" style="fill:${color(index)}"><title>${esc(`${item.label}\n${formatNumber(run[0].x)} · ${formatNumber(run[0].y)}`)}</title></circle>`);
    }
    out.push("</g>");
  });
  rows.forEach((row, rowIndex) => {
    for (const item of row) {
      const y = 6 + rowIndex * LEGEND_ROW;
      out.push(`<g class="legend"><rect x="${item.x}" y="${y}" width="10" height="10" rx="2" style="fill:${color(item.index)}"/><text x="${item.x + 14}" y="${y + 9}">${esc(item.name)}</text></g>`);
    }
  });
  out.push("</svg>");
  return out.join("");
}

// --- chart 1: one collision ------------------------------------------------------------------------------------------

export const COLLISION_CHARTS = Object.freeze({
  speed: { title: "Speed", yTitle: "Speed (km/h)", scale: 3.6, key: "speed", note: "" },
  decel: { title: "Deceleration", yTitle: "Deceleration (m/s²)", scale: 1, key: "decel", note: "Positive values indicate slowing." },
  disp: { title: "Displacement", yTitle: "Displacement (m)", scale: 1, key: "disp", note: "Relative to the last frame before impact." },
});

const roleName = (participant, index, plain) => `${index === 0 ? "A" : "B"} · ${plain(participant.id)}`;

// curves: one entry of mechanicsData.curves; chart: speed | decel | disp.
export function collisionChartSvg({ curves, chart, width = 640, country, plain = id => id }) {
  let spec = COLLISION_CHARTS[chart];
  if (spec?.key === "speed") spec = { ...spec, yTitle: `Speed (${speedUnit(country)})`, scale: speedFactor("m/s", country) };
  if (!spec) throw new Error(`Unknown collision chart: ${chart}`);
  const lines = (curves?.participants ?? []).map((participant, index) => ({
    label: roleName(participant, index, plain), points: participant[spec.key].map(p => ({ x: p.t_s, y: p.v * spec.scale })),
  }));
  return lineChartSvg({ lines, xTitle: "Time from impact (s)", yTitle: spec.yTitle, vlines: [{ x: 0, label: "Impact" }], width, height: 250,
    fromZero: chart !== "speed", emptyText: "Too few frames around impact.", label: `${spec.title} over time` });
}

// --- chart 3: a person hit by a vehicle -------------------------------------------------------------------------------------

export function bodySpeedSvg({ people, width = 640, country, plain = id => id }) {
  const lines = (people ?? []).filter(person => person.curve.length).map(person => ({
    label: person.kind === "rider" ? `Rider ${plain(person.id)}` : `Pedestrian ${plain(person.id)}`,
    points: person.curve.map(p => ({ x: p.t_s, y: p.v * speedFactor("m/s", country) })),
  }));
  return lineChartSvg({ lines, xTitle: "Time from impact (s)", yTitle: `Body speed (${speedUnit(country)})`, vlines: [{ x: 0, label: "Impact" }], width, height: 240, fromZero: true,
    emptyText: "Body speed unavailable.", label: "Body speed over time" });
}

// --- chart 4: sensors against the weather -----------------------------------------------------------------------------------

export const SENSOR_X = Object.freeze({
  rain_mm_h: { title: "Rainfall", axis: "Rainfall (mm/h)" },
  fog_per_m: { title: "Fog", axis: "Local fog extinction (1/m)" },
});
export const SENSOR_Y = Object.freeze({
  farthest_m: { title: "Farthest real target", axis: "Farthest real target (m)" },
  margin_db: { title: "Detection margin", axis: "Margin (dB)" },
});

const sensorName = sensor => `${sensor.type === "lidar" ? "LiDAR" : "Radar"} ${sensor.id}`;

// Every scan one dot. The scans that saw no real target sit on a row under the axis ("No target").
export function sensorScatterSvg({ sensors, xKey = "rain_mm_h", yKey = "farthest_m", width = 640, height = 300 }) {
  const withScans = (sensors ?? []).filter(sensor => sensor.scans.length);
  const xSpec = SENSOR_X[xKey], ySpec = SENSOR_Y[yKey];
  if (!xSpec || !ySpec) throw new Error(`Unknown sensor chart axis: ${xKey} ${yKey}`);
  if (!withScans.length) return messageSvg("No sensor readings.", { width, label: "Detection range vs weather" });
  const dots = [];
  withScans.forEach((sensor, sensorIndex) => {
    for (const scan of sensor.scans) {
      if (!Number.isFinite(scan[xKey])) continue;
      const y = scan[yKey];
      if (!Number.isFinite(y) && yKey === "margin_db") continue; // no margin without a target; the row of misses is only for ranges
      dots.push({ sensorIndex, sensor, x: scan[xKey], y: Number.isFinite(y) ? y : null, t: scan.t_s });
    }
  });
  if (!dots.length) return messageSvg("Weather unavailable.", { width, label: "Detection range vs weather" });
  const stride = Math.ceil(dots.length / MAX_DOTS);
  const shown = stride > 1 ? dots.filter((_, index) => index % stride === 0) : dots;
  const missRow = yKey === "farthest_m" && dots.some(dot => dot.y === null);
  const names = withScans.map(sensorName);
  const rows = legendRows(names, width - MARGIN.left - MARGIN.right);
  const top = 14 + rows.length * LEGEND_ROW;
  const bottomExtra = missRow ? 26 : 0;
  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = height - top - MARGIN.bottom - bottomExtra;
  let xLo = Math.min(...dots.map(dot => dot.x)), xHi = Math.max(...dots.map(dot => dot.x));
  if (xLo === xHi) { xLo -= Math.abs(xLo) * 0.1 || 1; xHi += Math.abs(xHi) * 0.1 || 1; } else { const pad = (xHi - xLo) * 0.06; xLo = Math.max(0, xLo - pad); xHi += pad; }
  const ys = dots.map(dot => dot.y).filter(Number.isFinite).concat(yKey === "farthest_m" ? withScans.map(sensor => sensor.rated_range_m).filter(Number.isFinite) : []);
  const [yLo, yHi] = ys.length ? span(ys, { fromZero: yKey === "farthest_m" }) : [0, 1];
  const xAt = x => MARGIN.left + (x - xLo) / (xHi - xLo) * plotW;
  const yAt = y => top + plotH - (y - yLo) / (yHi - yLo) * plotH;
  const missY = top + plotH + 20;
  const xTicks = niceTicks(xLo, xHi), yTicks = niceTicks(yLo, yHi);
  const out = [open(width, height, `Sensor ${ySpec.title} vs ${xSpec.title}`)];
  out.push(`<g class="grid">${yTicks.map(v => `<line x1="${MARGIN.left}" y1="${round(yAt(v))}" x2="${width - MARGIN.right}" y2="${round(yAt(v))}"/>`).join("")}</g>`);
  out.push(`<g class="axis"><line x1="${MARGIN.left}" y1="${top}" x2="${MARGIN.left}" y2="${top + plotH}"/><line x1="${MARGIN.left}" y1="${top + plotH}" x2="${width - MARGIN.right}" y2="${top + plotH}"/></g>`);
  out.push(`<g class="ticks">${yTicks.map(v => `<text x="${MARGIN.left - 6}" y="${round(yAt(v) + 4)}" text-anchor="end">${esc(formatNumber(v))}</text>`).join("")}`
    + `${xTicks.map(v => `<text x="${round(xAt(v))}" y="${top + plotH + (missRow ? 36 : 16)}" text-anchor="middle">${esc(formatNumber(v))}</text>`).join("")}</g>`);
  out.push(`<text class="axis-title" x="${round(MARGIN.left + plotW / 2)}" y="${height - 8}" text-anchor="middle">${esc(xSpec.axis)}</text>`);
  out.push(`<text class="axis-title" transform="translate(14 ${round(top + plotH / 2)}) rotate(-90)" text-anchor="middle">${esc(ySpec.axis)}</text>`);
  if (yKey === "farthest_m") {
    withScans.forEach((sensor, index) => {
      if (!Number.isFinite(sensor.rated_range_m)) return;
      out.push(`<g class="marker"><line style="stroke:${color(index)}" stroke-dasharray="6 4" opacity="0.6" x1="${MARGIN.left}" y1="${round(yAt(sensor.rated_range_m))}" x2="${width - MARGIN.right}" y2="${round(yAt(sensor.rated_range_m))}"/>`
        + `<text x="${width - MARGIN.right - 4}" y="${round(yAt(sensor.rated_range_m)) - 4 - index * 12}" text-anchor="end">${esc(`${sensor.id} rated ${formatNumber(sensor.rated_range_m)} m`)}</text></g>`);
    });
  }
  if (missRow) out.push(`<g class="marker"><text x="${MARGIN.left - 6}" y="${missY + 4}" text-anchor="end">No target</text><line style="stroke:var(--line)" x1="${MARGIN.left}" y1="${missY + 10}" x2="${width - MARGIN.right}" y2="${missY + 10}"/></g>`);
  out.push("<g class=\"dots\">");
  for (const dot of shown) {
    const cx = round(xAt(dot.x));
    const cy = dot.y === null ? missY : round(yAt(dot.y));
    const detail = `${sensorName(dot.sensor)}　${formatNumber(dot.t)} s\n${xSpec.title} ${formatNumber(dot.x)}\n${dot.y === null ? "No real targets" : `${ySpec.title} ${formatNumber(dot.y)}`}`;
    out.push(`<circle cx="${cx}" cy="${cy}" r="3.5" fill-opacity="0.45" style="fill:${color(dot.sensorIndex)}"><title>${esc(detail)}</title></circle>`);
  }
  out.push("</g>");
  rows.forEach((row, rowIndex) => {
    for (const item of row) {
      const y = 6 + rowIndex * LEGEND_ROW;
      out.push(`<g class="legend"><rect x="${item.x}" y="${y}" width="10" height="10" rx="2" style="fill:${color(item.index)}"/><text x="${item.x + 14}" y="${y + 9}">${esc(item.name)}</text></g>`);
    }
  });
  out.push("</svg>");
  return out.join("");
}

// The same scans against time: the farthest real target per scan, dashed line at the rated range.
export function sensorTimelineSvg({ sensors, width = 640 }) {
  const withScans = (sensors ?? []).filter(sensor => sensor.scans.length);
  if (!withScans.length) return messageSvg("No sensor readings.", { width, label: "Detection range over time" });
  const lines = withScans.map(sensor => ({ label: sensorName(sensor), points: sensor.scans.map(scan => ({ x: scan.t_s, y: scan.farthest_m })) }));
  const hlines = withScans.slice(0, 1).map(sensor => ({ y: sensor.rated_range_m, label: `rated ${formatNumber(sensor.rated_range_m)} m(${sensor.id})` }));
  return lineChartSvg({ lines, hlines, xTitle: "Simulation time (s)", yTitle: "Farthest real target (m)", width, height: 250, fromZero: true,
    emptyText: "No sensor readings.", label: "Detection range over time" });
}

// Rain (or local fog) at the first sensor against time, to read under the timeline.
export function weatherTimelineSvg({ sensors, key = "rain_mm_h", width = 640 }) {
  const first = (sensors ?? []).find(sensor => sensor.scans.some(scan => Number.isFinite(scan[key])));
  if (!first) return messageSvg("Weather unavailable.", { width, label: "Weather over time" });
  const spec = SENSOR_X[key];
  return lineChartSvg({ lines: [{ label: `${sensorName(first)} location`, points: first.scans.map(scan => ({ x: scan.t_s, y: scan[key] })) }],
    xTitle: "Simulation time (s)", yTitle: spec.axis, width, height: 170, fromZero: true, emptyText: "No weather data.", label: `${spec.title} over time` });
}
