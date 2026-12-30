// Results view of one experiment, laid over the 3D view: warnings, a plot of one metric against one varied parameter,
// a table with one row per design point and, per row, the individual runs with their provenance.
// Everything that came from the server is inserted as text (el() uses textContent); only plotSvg builds markup, and it escapes.
import { failureLine } from "./site-snapshot.js";
import { el } from "./forms.js";
import { TRUST_NOTE } from "./icons.js";
import { metricLabel, paramLabel } from "./metric-labels.js";
import { SOURCE_LABELS, formatNumber, plotSvg } from "./experiment-plot.js";
import { diffBarsSvg, distributionSvg, heatmapSvg, svgDownloadHref } from "./experiment-charts.js";
import { SERIES_KEYS, timeSeriesSvg } from "./experiment-timeseries.js";
import { localResults, speedUnit } from "../units.js";

const POLL_MS = 2000;
const PAGE = 2000;
const STATUS_LABEL = { running: "執行中", done: "完成", cancelled: "已取消", interrupted: "中斷" };
const CHART_LABEL = { line: "折線圖（平均與區間）", diff: "差值條圖（對照組）", dist: "分布圖（各種子）", heat: "熱圖（兩個參數）", series: "單次執行時間序列（速度、流量、排隊）" };
const RUN_STATUS_LABEL = { done: "完成", failed: "失敗", timeout: "逾時", cancelled: "已取消", interrupted: "中斷" };

const experimentUrl = id => `/studio-api/experiments/${encodeURIComponent(id)}`;

async function getJson(url) {
  const response = await fetch(url);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `服務回應 ${response.status}`);
  return data;
}

// Fetches every page of records. The summary and experiment come from the last page, which is the most recent view.
// `baseline` (a design point) asks for paired differences against it; `metric` for the values of that metric per design point.
async function fetchExperiment(id, { withRuns, baseline = null, metric = null }) {
  const extra = `${Number.isInteger(baseline) ? `&baseline=${baseline}` : ""}${metric ? `&metric=${encodeURIComponent(metric)}` : ""}`;
  if (!withRuns) return { ...(await getJson(`${experimentUrl(id)}?offset=0&limit=1${extra}`)), runs: null };
  const runs = new Map();
  let page;
  for (let offset = 0; ; offset += PAGE) {
    page = await getJson(`${experimentUrl(id)}?offset=${offset}&limit=${PAGE}${extra}`);
    for (const run of page.runs) runs.set(run.run_id, run);
    if (!page.runs.length || offset + PAGE >= page.total) break;
  }
  return { ...page, runs: [...runs.values()] };
}

// Half-width of the interval, whichever way the server states it: a [lo, hi] pair.
const halfWidth = ci95 => (Array.isArray(ci95) && ci95.length === 2 ? (ci95[1] - ci95[0]) / 2 : null);

// "k = v, k2 = v2" for the swept parameters of a design point; the point number when nothing is swept.
const pointLabel = (point, varied, labelOf) => (varied.length ? varied.map(key => `${labelOf(key)} = ${valueText(point?.values?.[key])}`).join("，") : `設計點 ${point?.design_point ?? "—"}`);

const valueText = value => (typeof value === "string" ? value : JSON.stringify(value));

// The keys whose value differs between design points; these are what the experiment actually varied.
export function variedKeys(points) {
  const seen = new Map();
  for (const point of points) {
    for (const [key, value] of Object.entries(point.values ?? {})) {
      if (!seen.has(key)) seen.set(key, new Set());
      seen.get(key).add(JSON.stringify(value));
    }
  }
  return [...seen].filter(([, values]) => values.size > 1).map(([key]) => key);
}

const commandText = command => (Array.isArray(command) ? command.join(" ") : command ? String(command) : "");
const short = (hash, length) => (hash ? String(hash).slice(0, length) : "—");
// A code version is the source hash and the native core hash (ruling R16), plus the C++ CLI binary's hash when the run used one.
const versionText = version => `src ${short(version?.source_sha256, 8)} · native ${version?.native_core_sha256 ? short(version.native_core_sha256, 8) : "未使用"}`
  + (version?.core_cli_sha256 ? ` · cli ${short(version.core_cli_sha256, 8)}` : "");

// What a run is about, in the order shown: the first name the results have is the measure.
export const HEADLINES = [
  { label: "走完的車", unit: "輛", means: "開到路線終點、離開場景", names: ["flow.finished", "run.despawns_by_reason.route_completed.count", "traffic.completed_count", "completed"] },
  { label: "沒能進場", unit: "輛", means: "入口一直是滿的，到結束都沒開進來", names: ["flow.not_entered", "pending"] },
  { label: "停超過 3 分鐘", unit: "輛", means: "結束時還停著，而且已經停超過 3 分鐘", names: ["flow.stuck_at_end"] },
  { label: "事故", unit: "起", means: "互相接觸的一串車算 1 起", names: ["flow.incidents", "traffic.incident_count"] },
  { label: "嚴重碰撞", unit: "次", means: "依模型的嚴重度分級", names: ["contacts.severe"] },
  { label: "輕度碰撞", unit: "次", means: "依模型的嚴重度分級", names: ["contacts.minor"] },
  { label: "平均旅行時間", unit: "秒", means: "走完的車從進場到離場", names: ["run.despawns_by_reason.route_completed.travel_time_mean_s", "traffic.travel_time_mean_s", "meanTravel"] },
  { label: "平均延滯", unit: "秒", means: "比照自己想開的速度多花的時間", names: ["traffic.delay_mean_s"] },
];
// What a column's numbers are over; the runs that gave none are said with it.
const countedText = point => [point.n > 1 ? `${point.n} 次的平均` : point.n === 1 ? "1 次的結果" : "沒有完成的執行",
  point.failed ? `失敗 ${point.failed} 次` : "", point.timeout ? `逾時 ${point.timeout} 次` : ""].filter(Boolean).join("，");

export const headlines = names => HEADLINES.flatMap(item => {
  const name = item.names.find(one => names.includes(one));
  return name ? [{ ...item, name }] : [];
});

// The first metric whose mean differs between design points (only points with finished runs count): a metric that is
// the same everywhere draws a flat line. Falls back to the first name.
export function defaultMetric(points, names) {
  const varies = name => new Set(points.map(point => point.metrics?.[name])
    .filter(stat => stat && stat.n > 0 && Number.isFinite(stat.mean)).map(stat => stat.mean)).size > 1;
  return names.find(varies) ?? names[0] ?? null;
}

export class ExperimentResults {
  constructor(host, { onOpenReplay, getCountry = () => null, toast }) {
    this.host = host;
    this.getCountry = getCountry;
    this.onOpenReplay = onOpenReplay;
    this.toast = toast;
    this.id = null;
    this.data = null;
    this.timer = null;
    this.generation = 0;
    this.loading = null;
    this.metricName = null;
    this.metricChosen = false;
    this.xKey = null;
    this.chart = "line";
    this.baseline = null;
    this.baselineChosen = false;
    this.filter = "";
    this.expanded = new Set();
    this.metricSignature = "";
    this.xSignature = "";
    this.chartSignature = "";
    this.baselineSignature = "";
    this.seriesKey = "speed_kmh";
    this.seriesSeed = null;
    this.seriesCache = new Map(); // run id -> series | "loading" | "missing"
    this.build();
  }

  // The plain name of a swept setting, from the scene this experiment ran.
  // A field's label may explain what leaving it empty does; a table heading does not need that half.
  paramName = key => (this.data?.experiment.names?.[key] ?? paramLabel(key, this.data?.experiment.target)).split("；")[0];

  build() {
    this.title = el("h2", { class: "exr-title" });
    this.status = el("span", { class: "exp-status" });
    this.progress = el("span", { class: "mono exr-progress" });
    this.badge = el("span", { class: "exr-badge", tabindex: "0", title: "尚未對照實測資料", text: "未驗證" });
    this.csv = el("a", { class: "button-link", text: "下載 CSV", download: "" });
    this.jsonl = el("a", { class: "button-link", text: "下載 JSON", download: "" });
    this.repro = el("a", { class: "button-link exr-repro", text: "重現紀錄", download: "", title: "repro.json：程式版本、參數、種子、環境與各次重播雜湊" });
    this.exportAll = el("a", { class: "button-link exr-export", text: "匯出全部", download: "", title: "experiment-export.json：設計、重現紀錄、摘要統計與各次執行" });
    this.close = el("button", { type: "button", class: "exr-close", "aria-label": "關閉結果", text: "← 返回", onclick: () => this.hide() });
    this.warnings = el("div", { class: "exr-warnings" });
    this.note = el("p", { class: "hint exr-note", role: "status" });
    this.search = el("input", { type: "search", class: "exr-search", "aria-label": "搜尋量測值", placeholder: "搜尋量測值",
      oninput: event => {
        this.filter = event.target.value;
        this.renderMetricSelect();
      } });
    this.metricSelect = el("select", { class: "exr-metric", "aria-label": "量測值", onchange: event => {
      this.metricName = event.target.value;
      this.metricChosen = true;
      this.renderBody();
      // The distribution chart needs the values of the chosen metric from the server.
      if (this.chart === "dist") this.load();
    } });
    this.chartSelect = el("select", { class: "exr-chart", "aria-label": "圖表", onchange: event => {
      this.chart = event.target.value;
      this.renderBody();
      if (this.chart === "dist") this.load();
    } });
    this.baselineSelect = el("select", { class: "exr-baseline", "aria-label": "對照組", onchange: event => {
      this.baseline = event.target.value === "" ? null : Number(event.target.value);
      this.baselineChosen = true;
      this.load();
    } });
    this.xSelect = el("select", { class: "exr-x", "aria-label": "X 軸參數", onchange: event => {
      this.xKey = event.target.value;
      this.renderBody();
    } });
    this.seriesKeySelect = el("select", { class: "exr-series-key", "aria-label": "時間序列的量測", onchange: event => {
      this.seriesKey = event.target.value;
      this.renderBody();
    } }, Object.entries(SERIES_KEYS).map(([key, spec]) => el("option", { value: key, text: `${spec.label}（${spec.unit}）` })));
    this.seriesSeedSelect = el("select", { class: "exr-series-seed", "aria-label": "時間序列的種子", onchange: event => {
      this.seriesSeed = event.target.value === "" ? null : Number(event.target.value);
      this.renderBody();
    } });
    this.controls = el("div", { class: "exr-controls" },
      el("label", { class: "field" }, el("span", {}, "量測值"), this.search, this.metricSelect),
      this.xField = el("label", { class: "field" }, el("span", {}, "X 軸參數"), this.xSelect),
      el("label", { class: "field" }, el("span", {}, "圖表"), this.chartSelect),
      this.baselineField = el("label", { class: "field" }, el("span", {}, "對照組（配對差值）"), this.baselineSelect),
      this.seriesKeyField = el("label", { class: "field", hidden: true }, el("span", {}, "時間序列量測"), this.seriesKeySelect),
      this.seriesSeedField = el("label", { class: "field", hidden: true }, el("span", {}, "種子"), this.seriesSeedSelect));
    this.plotHost = el("div", { class: "exr-plot" });
    this.tableHost = el("div", { class: "exr-table-wrap" });
    this.headline = el("div", { class: "exr-headline" });
    this.more = el("details", { class: "exr-more" }, el("summary", { text: "其他量測值", onclick: () => { this.moreFor = this.id; } }), this.controls, this.plotHost, this.tableHost);
    this.body = el("div", { class: "exr-body" }, this.warnings, this.note, this.headline, this.more);
    this.host.append(
      el("header", { class: "exr-head" }, this.title, this.status, this.progress, this.badge,
        el("span", { class: "exr-spacer" }), this.csv, this.jsonl, this.repro, this.exportAll, this.close, el("p", { class: "trust-note", text: TRUST_NOTE }), this.exportUnits = el("p", { class: "hint exr-units" })),
      this.body);
    this.host.addEventListener("keydown", event => {
      if (event.key === "Escape") this.hide();
    });
  }

  async show(id) {
    if (id !== this.id) {
      this.id = id;
      this.data = null;
      this.metricName = null;
      this.metricChosen = false;
      this.xKey = null;
      this.chart = "line";
      this.baseline = null;
      this.baselineChosen = false;
      this.seriesSeed = null;
      this.seriesCache.clear();
      this.filter = "";
      this.search.value = "";
      this.expanded.clear();
      this.moreFor = null;
      this.more.open = false;
      this.headline.replaceChildren();
      this.metricSignature = this.xSignature = this.chartSignature = this.baselineSignature = this.seedSignature = "";
      this.title.textContent = "載入中…";
      this.status.textContent = "";
      this.progress.textContent = "";
      this.warnings.replaceChildren();
      this.plotHost.replaceChildren();
      this.tableHost.replaceChildren();
      this.note.textContent = "";
    }
    this.host.hidden = false;
    this.csv.href = `${experimentUrl(id)}/results.csv`;
    this.jsonl.href = `${experimentUrl(id)}/runs.jsonl`;
    this.repro.href = `${experimentUrl(id)}/repro.json`;
    this.exportAll.href = `${experimentUrl(id)}/experiment-export.json`;
    this.close.focus();
    await this.load();
  }

  hide() {
    this.generation += 1;
    clearTimeout(this.timer);
    this.timer = null;
    this.id = null;
    this.data = null;
    this.host.hidden = true;
  }

  // One request per (id, generation): a request is shared only by callers that want the same experiment in the same
  // show/hide cycle. A request of another id or an earlier cycle is obsolete (its answer is dropped), so it must not be reused.
  load() {
    clearTimeout(this.timer);
    this.timer = null;
    const { id, generation } = this;
    if (id === null) return Promise.resolve();
    if (this.loading?.id === id && this.loading.generation === generation) return this.loading.promise;
    const request = { id, generation };
    request.promise = this.fetchOnce(id, generation).finally(() => {
      if (this.loading === request) this.loading = null;
    });
    this.loading = request;
    return request.promise;
  }

  async fetchOnce(id, generation) {
    const needRuns = !this.data || this.data.experiment.status !== "running" || this.expanded.size > 0 || this.chart === "series";
    let data;
    try {
      const options = { baseline: this.baseline, metric: this.chart === "dist" ? this.metricName : null };
      data = await fetchExperiment(id, { withRuns: needRuns, ...options });
      // While running only the summary is polled; the records are fetched once the run has finished.
      if (!data.runs && data.experiment.status !== "running") data = await fetchExperiment(id, { withRuns: true, ...options });
      data.requestedMetric = options.metric;
    } catch (error) {
      if (generation !== this.generation || id !== this.id) return;
      this.note.textContent = `無法載入結果：${error.message}`;
      if (this.data?.experiment.status === "running") this.schedule();
      return;
    }
    if (generation !== this.generation || id !== this.id) return;
    this.note.textContent = "";
    // Keep the records of the last full fetch while a summary-only poll runs.
    this.data = { ...data, runs: data.runs ?? this.data?.runs ?? null };
    this.render();
    if (this.data.experiment.status === "running") this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.load(), POLL_MS);
  }

  // --- rendering -------------------------------------------------------------------------------------

  render() {
    const { experiment, summary } = this.data;
    this.title.textContent = experiment.label ?? experiment.target?.entry ?? experiment.target?.scenario ?? experiment.id;
    this.status.className = `exp-status ${experiment.status}`;
    this.status.textContent = STATUS_LABEL[experiment.status] ?? experiment.status;
    this.progress.textContent = `${experiment.finished}/${experiment.total}`;
    this.renderWarnings();
    const names = summary.metricNames ?? [];
    // Until the user picks a metric the default follows the data (it may only start to vary as runs finish);
    // after that polling keeps the choice.
    if (!this.metricChosen || !names.includes(this.metricName)) {
      // Among what a run is about: the one that differs between design points, else the first. Else any measure.
      const main = headlines(names).map(item => item.name);
      const first = defaultMetric(summary.points, main);
      const varies = name => new Set(summary.points.map(point => point.metrics?.[name]?.mean)).size > 1;
      this.metricName = first && (varies(first) || summary.points.length < 2) ? first : first ?? defaultMetric(summary.points, names);
    }
    const varied = variedKeys(summary.points);
    if (!varied.includes(this.xKey)) this.xKey = varied[0] ?? null;
    // The control point the design named, until the user picks one.
    if (!this.baselineChosen) this.baseline = Number.isInteger(experiment.design?.baseline) ? experiment.design.baseline : null;
    this.renderMetricSelect();
    // A sweep's charts are what it was run for; otherwise the measures above say it.
    // Decided once there is something to say (measures, or an experiment that ended without any), unless the reader has.
    if (this.moreFor !== this.id && (names.length || experiment.status !== "running")) {
      this.moreFor = this.id;
      this.more.open = varied.length > 0 || !headlines(names).length;
    }
    this.renderXSelect(varied);
    this.renderChartControls(summary.points, varied);
    this.renderBody();
  }

  // Which charts the data allows: the bars need a control point, the heat map exactly two swept parameters.
  availableCharts(varied) {
    return ["line", ...(this.data.summary.paired ? ["diff"] : []), "dist", ...(varied.length === 2 ? ["heat"] : []),
      ...(this.data.experiment.target?.kind === "user-scenario" ? ["series"] : [])];
  }

  renderChartControls(points, varied) {
    const charts = this.availableCharts(varied);
    if (!charts.includes(this.chart)) this.chart = "line";
    const seeds = this.seriesSeeds();
    if (!seeds.includes(this.seriesSeed)) this.seriesSeed = seeds[0] ?? null;
    const seedSignature = JSON.stringify([seeds, this.seriesSeed]);
    if (seedSignature !== this.seedSignature) {
      this.seedSignature = seedSignature;
      this.seriesSeedSelect.replaceChildren(...seeds.map(seed => el("option", { value: String(seed), text: String(seed) })));
      if (this.seriesSeed !== null) this.seriesSeedSelect.value = String(this.seriesSeed);
    }
    this.seriesKeyField.hidden = this.seriesSeedField.hidden = this.chart !== "series";
    const unit = speedUnit(this.countryShown());
    for (const option of this.seriesKeySelect.children) {
      const spec = SERIES_KEYS[option.value];
      if (spec?.unit === "km/h") option.textContent = `${spec.label}（${unit}）`;
    }
    const chartSignature = JSON.stringify([charts, this.chart]);
    if (chartSignature !== this.chartSignature) {
      this.chartSignature = chartSignature;
      this.chartSelect.replaceChildren(...charts.map(key => el("option", { value: key, text: CHART_LABEL[key] })));
      this.chartSelect.value = this.chart;
    }
    const baselineSignature = JSON.stringify([points.map(point => [point.design_point, point.values]), this.baseline]);
    if (baselineSignature !== this.baselineSignature) {
      this.baselineSignature = baselineSignature;
      this.baselineSelect.replaceChildren(el("option", { value: "", text: "（不指定）" }),
        ...points.map(point => el("option", { value: String(point.design_point), text: `設計點 ${point.design_point}：${pointLabel(point, varied, this.paramName)}` })));
      this.baselineSelect.value = this.baseline === null ? "" : String(this.baseline);
    }
    // One design point has nothing to compare against.
    this.baselineField.hidden = points.length < 2;
  }

  // Seeds of the finished runs (reruns left out), in ascending order: the time series shows one seed per design point.
  seriesSeeds() {
    const seeds = (this.data.runs ?? []).filter(run => run.status === "done" && run.rerun !== 1 && Number.isFinite(run.seed)).map(run => run.seed);
    return [...new Set(seeds)].sort((a, b) => a - b);
  }

  renderWarnings() {
    const { experiment, summary, corruptLines } = this.data;
    const points = summary.points;
    const bars = [];
    if (summary.sourceChanged) {
      const groups = (summary.groups ?? []).map(versionText);
      bars.push(`程式在實驗期間變動：結果混合不同程式版本，不可直接比較${groups.length ? `（版本 ${groups.join("、")}）` : ""}`);
    }
    if (points.some(point => point.seedInsensitive)) bars.push("結果不受種子影響，不顯示信賴區間");
    // Ruling R17: equal metrics over different trajectories are not seed insensitivity.
    if (points.some(point => point.metricsSeedInsensitive)) bars.push("量測值在各種子間相同，但輸出不同");
    if (points.some(point => point.reproducible === false)) bars.push("不可重現：相同設定重跑得到不同結果");
    if (points.some(point => point.reproducible === true && point.outputsIdentical === false)) {
      bars.push("量測值相同，但輸出檔不同（可能含路徑或時間）");
    }
    const writeError = summary.writeError ?? experiment.writeError;
    const csvError = summary.csvError ?? experiment.csvError;
    if (writeError) bars.push(`實驗資料沒有完整寫入磁碟：${writeError}`);
    if (csvError) bars.push(`results.csv 寫入失敗：${csvError}`);
    if (corruptLines > 0) bars.push(`紀錄檔有 ${corruptLines} 行無法解析，結果可能不完整`);
    this.warnings.replaceChildren(...bars.map(text => el("p", { class: "exr-warning", role: "status", text })));
  }

  sourceOf(name) {
    for (const point of this.data.summary.points) {
      const source = point.metrics?.[name]?.source;
      if (source) return SOURCE_LABELS[source] ?? source;
    }
    return null;
  }

  renderMetricSelect() {
    const names = this.data?.summary.metricNames ?? [];
    const needle = this.filter.trim().toLowerCase();
    const shown = names.filter(name => name === this.metricName
      || !needle || `${metricLabel(name)} ${name} ${this.sourceOf(name) ?? ""}`.toLowerCase().includes(needle));
    const signature = JSON.stringify([shown, this.metricName]);
    if (signature === this.metricSignature) return;
    this.metricSignature = signature;
    this.metricSelect.replaceChildren(...shown.map(name => {
      const source = this.sourceOf(name);
      return el("option", { value: name, title: name, text: source ? `${metricLabel(name)}・${source}` : metricLabel(name) });
    }));
    if (this.metricName !== null) this.metricSelect.value = this.metricName;
    this.controls.hidden = !names.length;
  }

  renderXSelect(varied) {
    const signature = JSON.stringify([varied, this.xKey]);
    if (signature !== this.xSignature) {
      this.xSignature = signature;
      this.xSelect.replaceChildren(...varied.map(key => el("option", { value: key, title: key, text: this.paramName(key) })));
      if (this.xKey !== null) this.xSelect.value = this.xKey;
    }
    this.xField.hidden = !varied.length;
  }

  metricInfo() {
    const name = this.metricName;
    for (const point of this.data.summary.points) {
      const stat = point.metrics?.[name];
      if (stat) return { name, label: metricLabel(name), unit: stat.unit ?? null };
    }
    return { name, label: metricLabel(name), unit: null };
  }

  // The experiment's own country, from its runs; a record without one (made before, or with no place) takes the open scene's.
  countryShown() {
    return this.data?.experiment.country ?? this.getCountry();
  }

  // this.data is kept as the lab wrote it, and so are the downloaded charts. Where the open scene's country reads miles, the
  // plot is drawn twice: first as written, for the download links, then in mph for the screen, with the table.
  renderBody() {
    if (!this.data) return;
    const raw = this.data, country = this.countryShown(), miles = speedUnit(country) === "mph";
    const varied = variedKeys(raw.summary.points);
    const scroll = this.body.scrollTop;
    this.renderHeadline(miles ? localResults(raw, country).summary.points : raw.summary.points, variedKeys(raw.summary.points));
    this.exportUnits.textContent = `單位${raw.experiment.country ? "依實驗地點" : "依目前開啟的場景（這份紀錄沒有地點）"}。${miles ? "畫面上的速度以 mph 顯示；下載的檔案（含 SVG）維持原單位" : "下載的檔案"}：名稱含 kmh 的速度為 km/h，其餘速度為 m/s。`;
    this.country = null;
    this.renderPlot(raw.summary.points, varied);
    if (miles) {
      const files = this.links.map(([, href]) => href);
      this.data = localResults(raw, country);
      this.country = country;
      try {
        this.renderPlot(this.data.summary.points, varied);
        this.links.forEach(([link], i) => link.setAttribute("href", files[i]));
        this.renderTable(this.data.summary.points, varied);
      } finally {
        this.data = raw;
      }
    } else this.renderTable(raw.summary.points, varied);
    this.body.scrollTop = scroll;
  }

  // The measures the run is about, several at once with their unit and what they mean; one column for each design point.
  renderHeadline(points, varied) {
    const main = headlines(this.data.summary.metricNames ?? []);
    if (!main.length || !points.length) return this.headline.replaceChildren();
    const rows = main.map(item => el("tr", {},
      el("th", { scope: "row" }, el("span", { text: `${item.label}（${item.unit}）` }), el("small", { class: "hint", text: item.means })),
      points.map(point => this.meanCell(point, point.metrics?.[item.name]))));
    const replays = points.flatMap(point => {
      const run = (this.data.runs ?? []).find(one => one.design_point === point.design_point && one.status === "done" && one.rerun !== 1);
      const output = run?.outputs?.find(one => one.kind === "replay" && one.path);
      if (!output) return [];
      const url = `${experimentUrl(this.id)}/replays/${encodeURIComponent(String(output.path).split(/[\\/]/).pop())}`;
      const which = points.length > 1 ? `（${pointLabel(point, varied, this.paramName)}）` : "";
      return [el("button", { type: "button", class: "exr-open", text: `看重播${which}`,
        onclick: () => this.onOpenReplay(url, `${this.title.textContent}・設計點 ${point.design_point}・種子 ${run.seed ?? "—"}`) })];
    });
    this.headline.replaceChildren(el("div", { class: "exr-table-wrap" }, el("table", { class: "exr-table exr-main" },
      el("thead", {}, el("tr", {}, el("th", { scope: "col", text: "這次跑出來的" }),
        points.map(point => el("th", { scope: "col", class: "num", text: `${points.length > 1 ? `${pointLabel(point, varied, this.paramName)}・` : ""}${countedText(point)}` })))),
      el("tbody", {}, rows))), ...[failureLine(this.data.runs)].filter(Boolean).map(text => el("p", { class: "exr-warning", text })),
      el("div", { class: "exr-main-replays" }, replays));
  }

  renderPlot(points, varied) {
    this.plotHost.replaceChildren();
    this.links = [];
    const metric = this.metricInfo();
    const chart = this.chart;
    if (chart === "series") return this.renderSeries(points, varied);
    const show = svg => {
      const holder = el("div", { class: "exr-svg" });
      // The chart builders escape every text they embed, so their strings can be parsed as markup.
      holder.innerHTML = svg;
      const file = `${this.id}-${chart}-${this.metricName}`.replace(/[^\w.-]+/g, "_");
      const link = el("a", { class: "button-link exr-svg-download", download: `${file}.svg`, href: svgDownloadHref(svg), text: "下載 SVG" });
      this.links.push([link, svgDownloadHref(svg)]);
      this.plotHost.append(holder, link);
    };
    if (this.metricName === null) {
      this.plotHost.append(el("p", { class: "hint", text: this.data.experiment.status === "running" ? "還沒有完成的執行，沒有量測值可畫。" : `沒有量測值可畫。${failureLine(this.data.runs)}` }));
      return;
    }
    if (!varied.length) {
      this.plotHost.append(el("p", { class: "hint", text: "沒有變動的參數（只有一個設計點），因此不畫圖。" }));
      return;
    }
    if (chart === "dist") return this.renderDistribution(points, varied, metric, show);
    if (chart === "diff") return this.renderDifferences(points, varied, metric, show);
    if (chart === "heat") return this.renderHeat(points, varied, metric, show);
    const groupKeys = varied.filter(key => key !== this.xKey);
    show(plotSvg({ points, xKey: this.xKey, metric, groupKeys, labelOf: this.paramName }));
  }

  // One line per design point for the chosen seed, from the series the lab computed from each run's replay.
  renderSeries(points, varied) {
    const runs = (this.data.runs ?? []).filter(run => run.status === "done" && run.rerun !== 1 && run.seed === this.seriesSeed
      && (run.outputs ?? []).some(output => output.part === "traffic-series"));
    if (!this.data.runs || !runs.length) {
      this.plotHost.append(el("p", { class: "hint", text: this.data.runs ? "沒有可畫時間序列的完成執行。" : "載入各次執行…" }));
      return;
    }
    const lines = points.map(point => {
      const run = runs.find(item => item.design_point === point.design_point);
      return { label: pointLabel(point, varied, this.paramName), run };
    }).filter(line => line.run);
    let waiting = false;
    for (const { run } of lines) {
      if (this.seriesCache.has(run.run_id)) continue;
      this.seriesCache.set(run.run_id, "loading");
      waiting = true;
      const id = this.id;
      getJson(`${experimentUrl(id)}/series/${encodeURIComponent(run.run_id)}.json`)
        .then(series => this.seriesCache.set(run.run_id, series), () => this.seriesCache.set(run.run_id, "missing"))
        .then(() => {
          if (this.id === id && this.chart === "series") this.renderBody();
        });
    }
    const ready = lines.map(line => ({ label: line.label, series: this.seriesCache.get(line.run.run_id) }));
    if (waiting || ready.some(item => item.series === "loading")) {
      this.plotHost.append(el("p", { class: "hint", text: "載入時間序列…" }));
      return;
    }
    const drawn = ready.filter(item => typeof item.series === "object").map(item => ({ label: item.label, points: item.series.points ?? [] }));
    if (!drawn.length) {
      this.plotHost.append(el("p", { class: "hint", text: "找不到這些執行的時間序列。" }));
      return;
    }
    const svg = timeSeriesSvg({ series: drawn, key: this.seriesKey, country: this.country });
    const holder = el("div", { class: "exr-svg" });
    holder.innerHTML = svg;
    const file = `${this.id}-series-${this.seriesKey}-seed${this.seriesSeed}`.replace(/[^\w.-]+/g, "_");
    const link = el("a", { class: "button-link exr-svg-download", download: `${file}.svg`, href: svgDownloadHref(svg), text: "下載 SVG" });
    this.links.push([link, svgDownloadHref(svg)]);
    this.plotHost.append(holder, link,
      el("p", { class: "hint", text: `每個設計點取種子 ${this.seriesSeed} 的那一次執行；時間格 ${ready.find(item => typeof item.series === "object")?.series.bin_s ?? "—"} 秒（格內取平均速度、完成的流量與最大排隊長度）。` }));
  }

  renderDifferences(points, varied, metric, show) {
    const { paired } = this.data.summary;
    const control = points.find(point => point.design_point === paired.baseline);
    const rows = paired.points.map(entry => {
      const point = points.find(item => item.design_point === entry.design_point);
      const stat = entry.metrics?.[metric.name];
      return { label: pointLabel(point, varied, this.paramName), mean: stat?.mean ?? null, ci95: stat?.ci95 ?? null, n: stat?.n ?? 0 };
    });
    show(diffBarsSvg({ rows, metric, baselineLabel: control ? pointLabel(control, varied, this.paramName) : `設計點 ${paired.baseline}` }));
  }

  renderDistribution(points, varied, metric, show) {
    // The values come from the server for the metric that was asked for; a metric chosen since then is fetched first.
    if (this.data.requestedMetric !== this.metricName || !this.data.series) {
      this.plotHost.append(el("p", { class: "hint", text: "載入各種子的量測值…" }));
      this.load();
      return;
    }
    const groups = this.data.series.map(entry => ({
      label: pointLabel(points.find(point => point.design_point === entry.design_point), varied, this.paramName), values: entry.values }));
    show(distributionSvg({ groups, metric }));
  }

  renderHeat(points, varied, metric, show) {
    const [xKey, yKey] = this.xKey === varied[1] ? [varied[1], varied[0]] : [varied[0], varied[1]];
    const cells = points.map(point => ({ x: point.values?.[xKey], y: point.values?.[yKey], mean: point.metrics?.[metric.name]?.mean ?? null,
      n: point.metrics?.[metric.name]?.n ?? 0 }));
    show(heatmapSvg({ cells, xKey: this.paramName(xKey), yKey: this.paramName(yKey), metric }));
  }

  renderTable(points, varied) {
    const name = this.metricName;
    const { paired } = this.data.summary;
    const head = ["參數值", "n", "平均 ± 信賴區間半寬", "標準差", "最小值", "最大值", "失敗", "逾時", "取消／中斷",
      ...(paired ? ["與對照組的配對差值 ± 半寬"] : [])];
    const body = el("tbody");
    for (const point of points) {
      const stat = name === null ? null : point.metrics?.[name];
      const open = this.expanded.has(point.design_point);
      const stopped = (point.cancelled ?? 0) + (point.interrupted ?? 0);
      const row = el("tr", { class: `pt-row${open ? " open" : ""}`, tabindex: "0", "aria-expanded": String(open),
        dataset: { point: String(point.design_point) },
        onclick: () => this.toggle(point.design_point),
        onkeydown: event => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            this.toggle(point.design_point);
          }
        } },
      this.paramCell(point, varied),
      this.nCell(point, stat),
      this.meanCell(point, stat),
      el("td", { class: "num", text: stat ? formatNumber(stat.sd) : "—" }),
      el("td", { class: "num", text: stat ? formatNumber(stat.min) : "—" }),
      el("td", { class: "num", text: stat ? formatNumber(stat.max) : "—" }),
      el("td", { class: `num${point.failed ? " bad" : ""}`, text: String(point.failed) }),
      el("td", { class: `num${point.timeout ? " bad" : ""}`, text: String(point.timeout) }),
      // Cancelled and interrupted runs are not counted in n; showing them explains a smaller n.
      el("td", { class: `num${stopped ? " bad" : ""}`, title: `已取消 ${point.cancelled ?? 0}、中斷 ${point.interrupted ?? 0}`, text: String(stopped) }),
      paired ? this.pairedCell(point, paired, name) : null);
      body.append(row);
      if (open) body.append(this.detailRow(point, head.length));
    }
    this.tableHost.replaceChildren(el("table", { class: "exr-table" },
      el("thead", {}, el("tr", {}, head.map((label, index) => el("th", { scope: "col", class: index ? "num" : null, text: label })))), body));
  }

  // Mean of the paired differences (this point minus the control) with the half-width of its interval, or the reason for none.
  pairedCell(point, paired, name) {
    if (point.design_point === paired.baseline) return el("td", { class: "num", title: "其他設計點與它比較", text: "對照組" });
    const entry = paired.points.find(item => item.design_point === point.design_point);
    const stat = name === null ? null : entry?.metrics?.[name];
    if (!stat || !(stat.n > 0)) return el("td", { class: "num", title: "沒有可配對的執行（同種子都完成且有這個量測值）", text: "—" });
    const half = halfWidth(stat.ci95);
    if (half !== null) return el("td", { class: "num", title: `${stat.n} 對`, text: `${formatNumber(stat.mean)} ± ${formatNumber(half)}` });
    const reason = entry.mixedVersions ? "兩個設計點的執行混合不同程式版本，不提供信賴區間"
      : stat.n < 2 ? `只有 ${stat.n} 對，無法估計信賴區間` : stat.sd === 0 ? "每一對的差值都相同，沒有信賴區間" : "沒有信賴區間";
    return el("td", { class: "num", title: reason, text: formatNumber(stat.mean) });
  }

  paramCell(point, varied) {
    const text = varied.length ? pointLabel(point, varied, this.paramName) : "（所有參數固定）";
    const cell = el("td", { class: "params" }, el("span", { text }));
    if (this.data.summary.sourceChanged && point.versions?.length) {
      cell.append(el("small", { class: "hint", text: `程式 ${point.versions.map(versionText).join("、")}` }));
    }
    return cell;
  }

  // The statistics beside it are over the runs that have this metric, so n is the metric's own; the point's count of
  // finished runs is shown next to it when some of them lack the metric.
  nCell(point, stat) {
    const n = stat?.n ?? 0;
    if (stat && n < point.n) {
      return el("td", { class: "num", title: `${point.n} 次完成的執行中，有 ${point.n - n} 次沒有這個量測值`, text: `${n}/${point.n}` });
    }
    return el("td", { class: "num", text: String(n) });
  }

  meanCell(point, stat) {
    if (!stat || !(stat.n > 0)) return el("td", { class: "num", text: "—" });
    const half = halfWidth(stat.ci95);
    if (half !== null) return el("td", { class: "num", text: `${formatNumber(stat.mean)} ± ${formatNumber(half)}` });
    const reason = point.mixedVersions ? "此設計點混合不同程式版本，不提供信賴區間"
      : point.seedInsensitive ? "結果不受種子影響，沒有信賴區間"
      : stat.n < 2 ? "只有 1 次有效執行，無法估計信賴區間"
        : stat.sd === 0 ? "每次執行的值都相同，沒有信賴區間" : "沒有信賴區間";
    return el("td", { class: "num", title: reason, text: formatNumber(stat.mean) });
  }

  toggle(designPoint) {
    if (this.expanded.has(designPoint)) this.expanded.delete(designPoint);
    else this.expanded.add(designPoint);
    this.renderBody();
    // The records are not fetched while the experiment runs and no row is open.
    if (!this.data.runs) this.load();
  }

  // --- per-run detail --------------------------------------------------------------------------------

  detailRow(point, columns) {
    const runs = (this.data.runs ?? []).filter(run => run.design_point === point.design_point)
      .sort((a, b) => (a.rerun ?? 0) - (b.rerun ?? 0) || (a.replicate ?? 0) - (b.replicate ?? 0) || (a.seed ?? 0) - (b.seed ?? 0));
    const content = !this.data.runs ? el("p", { class: "hint", text: "載入各次執行…" })
      : !runs.length ? el("p", { class: "hint", text: "這個設計點還沒有執行紀錄。" })
        : el("div", { class: "exr-runs" }, runs.map(run => this.runItem(run, point)));
    return el("tr", { class: "pt-detail" }, el("td", { colspan: String(columns) }, content));
  }

  runItem(run, point) {
    const provenance = run.provenance ?? {};
    const commit = provenance.git_commit ? `${String(provenance.git_commit).slice(0, 8)}${provenance.git_dirty ? "+dirty" : ""}` : "—";
    const messages = [run.error && { kind: "錯誤", text: run.error }, ...(run.warnings ?? []).map(text => ({ kind: "警告", text }))].filter(Boolean);
    const command = commandText(provenance.command);
    const replayCommand = commandText(provenance.replay_command);
    const replays = (run.outputs ?? []).filter(output => output.kind === "replay" && output.path);
    return el("div", { class: `exr-run ${run.status}` },
      el("div", { class: "exr-run-head" },
        el("strong", { text: `種子 ${run.seed ?? "—"}` }),
        run.rerun ? el("span", { class: "exr-tag", text: "重現檢查" }) : null,
        el("span", { class: `exr-run-status ${run.status}`, text: RUN_STATUS_LABEL[run.status] ?? run.status }),
        el("span", { class: "mono", text: Number.isFinite(run.wall_s) ? `${run.wall_s.toFixed(1)} s` : "—" })),
      messages.map(item => el("p", { class: `exr-message ${item.kind === "錯誤" ? "error" : "warn"}`, text: `${item.kind}：${item.text}` })),
      el("dl", { class: "exr-source" },
        el("dt", { text: "git" }), el("dd", { class: "mono", text: commit }),
        el("dt", { text: "程式雜湊" }), el("dd", { class: "mono", text: short(provenance.source_sha256, 12) }),
        el("dt", { text: "原生核心" }), el("dd", { class: "mono", text: provenance.native_core_sha256 ? short(provenance.native_core_sha256, 12) : "未使用" }),
        provenance.core_cli_sha256 ? el("dt", { text: "C++ 核心 CLI" }) : null,
        provenance.core_cli_sha256 ? el("dd", { class: "mono", title: provenance.core_cli_path ?? undefined, text: short(provenance.core_cli_sha256, 12) }) : null,
        provenance.scenario_sha256 ? el("dt", { text: "場景雜湊" }) : null,
        provenance.scenario_sha256 ? el("dd", { class: "mono", title: provenance.scenario_sha256, text: short(provenance.scenario_sha256, 12) }) : null,
        provenance.package_sha256 ? el("dt", { text: "套件雜湊" }) : null,
        provenance.package_sha256 ? el("dd", { class: "mono", title: provenance.package_sha256, text: short(provenance.package_sha256, 12) }) : null,
        el("dt", { text: "命令" }), el("dd", { class: "mono exr-command", text: command || "—" }),
        replayCommand ? el("dt", { text: "重播命令" }) : null, replayCommand ? el("dd", { class: "mono exr-command", text: replayCommand }) : null),
      replays.flatMap(output => {
        // The path is relative to the repository and may sit outside studio/experiments, so only the file name is used.
        const file = String(output.path).split(/[\\/]/).pop();
        const url = `${experimentUrl(this.id)}/replays/${encodeURIComponent(file)}`;
        const label = `${this.title.textContent}・設計點 ${point.design_point}・種子 ${run.seed ?? "—"}`;
        return [el("button", { type: "button", class: "exr-open", text: "開啟重播", onclick: () => this.onOpenReplay(url, label) }),
          el("button", { type: "button", class: "exr-open exr-open-mechanics", text: "開啟重播並看力學與感測圖", title: "開啟這次執行的重播，再打開力學與感測圖（碰撞減速度、受撞量測、感測器對天氣）。",
            onclick: () => this.onOpenReplay(url, label, { mechanics: true }) })];
      }));
  }
}
