// Hand-written SVG plot of one metric against one varied parameter: a line per combination of the other varied
// parameters, a dot per design point and an interval bar where the point has a 95% confidence interval.
// plotSvg returns a string, so every piece of text that came from data goes through esc() first.

export const SOURCE_LABELS = { "result-json": "核心結果檔", "stdout-json": "程式輸出", "export-json": "匯出檔", replay: "重播", sandbox: "沙盒", traffic: "交通指標" };

// Categorical colours already defined for the Studio UI; the SVG sits in the document, so var() resolves.
const COLORS = ["green", "cyan", "orange", "violet", "red"];
const MARGIN = { left: 64, right: 20, bottom: 52 };
const LEGEND_ROW = 16;

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = value => String(value).replace(/[&<>"']/g, ch => ESCAPES[ch]);
export const round = value => Math.round(value * 100) / 100;

export function formatNumber(value) {
  if (!Number.isFinite(value)) return "—";
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1e6 || abs < 1e-3) return value.toExponential(2);
  return String(Number(value.toPrecision(4)));
}

// Round-number ticks covering [lo, hi]: step is 1, 2 or 5 times a power of ten.
export function niceTicks(lo, hi, target = 5) {
  const span = hi - lo || Math.abs(lo) || 1;
  const raw = span / target;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map(m => m * power).find(s => s >= raw);
  const first = Math.ceil(lo / step - 1e-9) * step;
  const ticks = [];
  // first + i * step does not accumulate rounding error; ticks that are zero up to that error become an exact 0.
  for (let i = 0; first + i * step <= hi + step * 1e-9; i += 1) {
    const value = first + i * step;
    ticks.push(Math.abs(value) < step * 1e-9 ? 0 : Number(value.toPrecision(12)));
  }
  return ticks;
}

const seriesLabel = (values, groupKeys, labelOf) => groupKeys.map(key => `${labelOf(key)}=${values?.[key]}`).join(", ");

export function plotSvg({ points, xKey, metric, groupKeys = [], width = 640, height = 320, labelOf = key => key }) {
  const xName = labelOf(xKey), metricName = metric.label ?? metric.name;
  const dots = [];
  for (const point of points ?? []) {
    const stat = point.metrics?.[metric.name];
    // A point without the metric (or without any finished run) has nothing to show: skip it instead of plotting 0.
    if (!stat || !(stat.n > 0) || !Number.isFinite(stat.mean)) continue;
    const ci = Array.isArray(stat.ci95) && stat.ci95.every(Number.isFinite) ? stat.ci95 : null;
    dots.push({ x: point.values?.[xKey], mean: stat.mean, ci, series: seriesLabel(point.values, groupKeys, labelOf), n: stat.n });
  }

  const numeric = dots.length > 0 && dots.every(dot => typeof dot.x === "number" && Number.isFinite(dot.x));
  const categories = numeric ? [] : [...new Set(dots.map(dot => String(dot.x)))];
  if (numeric) dots.sort((a, b) => a.x - b.x);

  const seriesNames = [...new Set(dots.map(dot => dot.series))];
  const legendRows = groupKeys.length ? legendLayout(seriesNames, width - MARGIN.left - MARGIN.right) : [];
  const top = 14 + legendRows.length * LEGEND_ROW;
  const plotW = width - MARGIN.left - MARGIN.right;
  const plotH = height - top - MARGIN.bottom;

  // X scale. One distinct value still gets a position: the middle of the plot.
  let xAt;
  let xTicks;
  if (numeric) {
    const xs = dots.map(dot => dot.x);
    let lo = Math.min(...xs);
    let hi = Math.max(...xs);
    if (lo === hi) {
      const pad = Math.abs(lo) * 0.1 || 1;
      lo -= pad;
      hi += pad;
    } else {
      const pad = (hi - lo) * 0.06;
      lo -= pad;
      hi += pad;
    }
    xAt = x => MARGIN.left + (x - lo) / (hi - lo) * plotW;
    const distinct = [...new Set(xs)];
    xTicks = (distinct.length <= 8 ? distinct : niceTicks(lo, hi)).map(value => ({ at: xAt(value), label: formatNumber(value) }));
  } else {
    const slot = plotW / Math.max(1, categories.length);
    const position = new Map(categories.map((name, index) => [name, MARGIN.left + slot * (index + 0.5)]));
    xAt = x => position.get(String(x));
    xTicks = categories.map(name => ({ at: position.get(name), label: name }));
  }

  // Y scale covers the means and the interval ends.
  const ys = dots.flatMap(dot => (dot.ci ? [dot.mean, dot.ci[0], dot.ci[1]] : [dot.mean]));
  let yLo = ys.length ? Math.min(...ys) : 0;
  let yHi = ys.length ? Math.max(...ys) : 1;
  if (yLo === yHi) {
    const pad = Math.abs(yLo) * 0.1 || 1;
    yLo -= pad;
    yHi += pad;
  } else {
    const pad = (yHi - yLo) * 0.08;
    yLo -= pad;
    yHi += pad;
  }
  const yAt = y => top + plotH - (y - yLo) / (yHi - yLo) * plotH;
  const yTicks = niceTicks(yLo, yHi);

  const unit = metric.unit ? esc(metric.unit) : "單位未知";
  const yTitle = `${esc(metricName)}（${unit}）`;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" class="exp-plot" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(`${metricName} 對 ${xName}`)}">`);
  out.push(`<g class="grid">${yTicks.map(value => `<line x1="${MARGIN.left}" y1="${round(yAt(value))}" x2="${width - MARGIN.right}" y2="${round(yAt(value))}"/>`).join("")}</g>`);
  out.push(`<g class="axis"><line x1="${MARGIN.left}" y1="${top}" x2="${MARGIN.left}" y2="${top + plotH}"/><line x1="${MARGIN.left}" y1="${top + plotH}" x2="${width - MARGIN.right}" y2="${top + plotH}"/></g>`);
  out.push(`<g class="ticks">${yTicks.map(value => `<text x="${MARGIN.left - 6}" y="${round(yAt(value) + 4)}" text-anchor="end">${esc(formatNumber(value))}</text>`).join("")}`
    + `${xTicks.map(tick => `<text x="${round(tick.at)}" y="${top + plotH + 16}" text-anchor="middle">${esc(tick.label)}</text>`).join("")}</g>`);
  out.push(`<text class="axis-title" x="${round(MARGIN.left + plotW / 2)}" y="${height - 10}" text-anchor="middle">${esc(xName)}</text>`);
  out.push(`<text class="axis-title" transform="translate(14 ${round(top + plotH / 2)}) rotate(-90)" text-anchor="middle">${yTitle}</text>`);

  seriesNames.forEach((name, index) => {
    const color = `var(--${COLORS[index % COLORS.length]})`;
    const members = dots.filter(dot => dot.series === name);
    out.push(`<g class="series">`);
    out.push(`<polyline fill="none" style="stroke:${color}" stroke-width="2" points="${members.map(dot => `${round(xAt(dot.x))},${round(yAt(dot.mean))}`).join(" ")}"/>`);
    for (const dot of members) {
      const cx = round(xAt(dot.x));
      if (dot.ci) {
        const [lo, hi] = dot.ci;
        out.push(`<line class="ci" style="stroke:${color}" stroke-width="1.5" x1="${cx}" y1="${round(yAt(lo))}" x2="${cx}" y2="${round(yAt(hi))}"/>`);
        out.push(`<line class="cap" style="stroke:${color}" stroke-width="1.5" x1="${cx - 4}" y1="${round(yAt(lo))}" x2="${cx + 4}" y2="${round(yAt(lo))}"/>`
          + `<line class="cap" style="stroke:${color}" stroke-width="1.5" x1="${cx - 4}" y1="${round(yAt(hi))}" x2="${cx + 4}" y2="${round(yAt(hi))}"/>`);
      }
      const detail = `${xName} = ${dot.x}${name ? `（${name}）` : ""}\n平均 ${formatNumber(dot.mean)}${dot.ci ? `，95% 信賴區間 ${formatNumber(dot.ci[0])} ～ ${formatNumber(dot.ci[1])}` : ""}（n = ${dot.n}）`;
      out.push(`<circle cx="${cx}" cy="${round(yAt(dot.mean))}" r="4.5" style="fill:${color}" class="dot"><title>${esc(detail)}</title></circle>`);
    }
    out.push(`</g>`);
  });

  // Legend: one entry per combination of the other varied parameters, wrapped into rows above the plot.
  legendRows.forEach((row, rowIndex) => {
    for (const item of row) {
      const color = `var(--${COLORS[item.index % COLORS.length]})`;
      const y = 6 + rowIndex * LEGEND_ROW;
      out.push(`<g class="legend"><rect x="${item.x}" y="${y}" width="10" height="10" rx="2" style="fill:${color}"/><text x="${item.x + 14}" y="${y + 9}">${esc(item.name)}</text></g>`);
    }
  });
  out.push(`</svg>`);
  return out.join("");
}

// Estimated text width: full-width characters (Chinese labels) take about twice the room of Latin ones.
function textWidth(text) {
  let total = 0;
  for (const ch of String(text)) total += ch.codePointAt(0) > 0x2e80 ? 12 : 6.5;
  return total;
}

function legendLayout(names, maxWidth) {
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
