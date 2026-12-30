import assert from "node:assert/strict";
import { test } from "node:test";

// A just-enough DOM: el() from forms.js and ExperimentResults only create nodes, set properties and append children.
class FakeNode {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.listeners = {};
    this.hidden = false;
    this.className = "";
    this.textContent = "";
    this.innerHTML = "";
    this.value = "";
    this.scrollTop = 0;
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
  focus() {}
}
globalThis.Node = FakeNode;
globalThis.document = { createElement: tag => new FakeNode(tag), createTextNode: text => ({ text }) };

const { ExperimentResults, defaultMetric } = await import("./experiment-results.js");

const stat = (mean, n = 3) => ({ n, mean, sd: 0, ci95: null, min: mean, max: mean, unit: "count", source: "sandbox" });
const point = (design_point, metrics) => ({ design_point, values: { x: design_point }, n: 3, failed: 0, timeout: 0, cancelled: 0,
  interrupted: 0, metrics, seedInsensitive: false, metricsSeedInsensitive: false, mixedVersions: false, reproducible: null,
  outputsIdentical: null, rerunStatus: null, versions: [] });

test("default metric: the first one whose mean differs across points", () => {
  const points = [point(1, { a: stat(5), b: stat(1), c: stat(7) }), point(2, { a: stat(5), b: stat(2), c: stat(8) })];
  assert.equal(defaultMetric(points, ["a", "b", "c"]), "b");
});

test("default metric: only points with runs count, and a flat set falls back to the first name", () => {
  // Point 2 has no finished run for "a" (n 0, mean null), so "a" has a single value; "b" differs.
  const points = [point(1, { a: stat(5), b: stat(1) }), point(2, { a: stat(null, 0), b: stat(2) })];
  assert.equal(defaultMetric(points, ["a", "b"]), "b");
  assert.equal(defaultMetric([point(1, { a: stat(5), b: stat(1) }), point(2, { a: stat(5), b: stat(1) })], ["a", "b"]), "a");
  assert.equal(defaultMetric([], []), null);
});

// Each request is answered by hand, so the test controls which fetch finishes when.
function stubFetch() {
  const pending = [];
  globalThis.fetch = url => new Promise(resolve => {
    const id = decodeURIComponent(String(url).match(/experiments\/([^?/]+)/)[1]);
    pending.push({ id, answer: label => resolve({ ok: true, json: async () => ({
      experiment: { id, label, status: "done", finished: 1, total: 1 }, runs: [], total: 0,
      summary: { points: [], metricNames: [], sourceChanged: false, groups: [] } }) }) });
  });
  return pending;
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test("a second show() on another id fetches and renders it while the first request is in flight", async () => {
  const pending = stubFetch();
  const results = new ExperimentResults(new FakeNode("section"), { onOpenReplay() {}, toast() {} });
  const first = results.show("A");
  const second = results.show("B");
  await settle();
  assert.deepEqual(pending.map(item => item.id), ["A", "B"], "B was requested although A was still pending");
  pending[0].answer("title A");
  pending[1].answer("title B");
  await Promise.all([first, second]);
  assert.equal(results.title.textContent, "title B");
  results.hide();
});

test("a stale answer arriving after the newer one does not replace it", async () => {
  const pending = stubFetch();
  const results = new ExperimentResults(new FakeNode("section"), { onOpenReplay() {}, toast() {} });
  const first = results.show("A");
  const second = results.show("B");
  await settle();
  pending[1].answer("title B");
  await second;
  pending[0].answer("title A");
  await first;
  assert.equal(results.title.textContent, "title B");
  results.hide();
});

test("hide() then show() of the same id during a pending fetch starts a new fetch", async () => {
  const pending = stubFetch();
  const results = new ExperimentResults(new FakeNode("section"), { onOpenReplay() {}, toast() {} });
  const first = results.show("A");
  results.hide();
  const second = results.show("A");
  await settle();
  assert.equal(pending.length, 2, "the discarded request is not reused");
  pending[0].answer("old");
  pending[1].answer("new");
  await Promise.all([first, second]);
  assert.equal(results.title.textContent, "new");
  results.hide();
});

test("showing the same id twice at once shares one request", async () => {
  const pending = stubFetch();
  const results = new ExperimentResults(new FakeNode("section"), { onOpenReplay() {}, toast() {} });
  const first = results.show("A");
  const second = results.show("A");
  await settle();
  assert.equal(pending.length, 1);
  pending[0].answer("title A");
  await Promise.all([first, second]);
  assert.equal(results.title.textContent, "title A");
  results.hide();
});

test("the warning bars: source change text, corrupt lines and write errors", async () => {
  globalThis.fetch = async () => ({ ok: true, json: async () => ({
    experiment: { id: "A", label: "x", status: "done", finished: 1, total: 1, writeError: "disk full" }, runs: [], total: 0,
    corruptLines: 2,
    summary: { points: [], metricNames: [], sourceChanged: true, groups: [
      { source_sha256: "a".repeat(64), native_core_sha256: null }, { source_sha256: "a".repeat(64), native_core_sha256: "c".repeat(64) }] } }) });
  const results = new ExperimentResults(new FakeNode("section"), { onOpenReplay() {}, toast() {} });
  await results.show("A");
  const bars = results.warnings.children.map(node => node.textContent);
  // A version is the source and native core pair; both prefixes are shown.
  assert.ok(bars.some(text => text.startsWith("程式在實驗期間變動：結果混合不同程式版本，不可直接比較")
    && text.includes("src aaaaaaaa · native 未使用") && text.includes("src aaaaaaaa · native cccccccc")), bars.join("|"));
  assert.ok(!bars.some(text => text.includes("分組")), "the pooled summary is not described as grouped");
  assert.ok(bars.some(text => text.includes("2 行無法解析")));
  assert.ok(bars.some(text => text.includes("disk full")));
  results.hide();
});

test("cancelled and interrupted runs get their own column, so a smaller n is explained", async () => {
  const points = [{ ...point(1, { a: stat(1, 1) }), n: 1, cancelled: 1, interrupted: 1 }, { ...point(2, { a: stat(2) }) }];
  globalThis.fetch = async () => ({ ok: true, json: async () => ({
    experiment: { id: "A", label: "x", status: "done", finished: 2, total: 2 }, runs: [], total: 0,
    summary: { points, metricNames: ["a"], sourceChanged: false, groups: [] } }) });
  const results = new ExperimentResults(new FakeNode("section"), { onOpenReplay() {}, toast() {} });
  await results.show("A");
  const table = results.tableHost.children[0];
  const header = table.children[0].children[0].children.map(node => node.textContent);
  assert.equal(header.at(-1), "取消／中斷");
  const rows = table.children[1].children;
  const last = row => row.children.at(-1);
  assert.equal(last(rows[0]).textContent, "2");
  assert.match(last(rows[0]).attributes.title, /已取消 1、中斷 1/);
  assert.equal(last(rows[1]).textContent, "0");
  results.hide();
});

// Rows of the results table, as arrays of cell nodes.
async function renderTable(points, extra = {}) {
  globalThis.fetch = async () => ({ ok: true, json: async () => ({
    experiment: { id: "A", label: "x", status: "done", finished: 3, total: 3 }, runs: [], total: 0,
    summary: { points, metricNames: ["a"], sourceChanged: false, groups: [], ...extra } }) });
  const results = new ExperimentResults(new FakeNode("section"), { onOpenReplay() {}, toast() {} });
  await results.show("A");
  const table = results.tableHost.children[0];
  const header = table.children[0].children[0].children.map(node => node.textContent);
  return { results, header, rows: table.children[1].children.map(row => row.children) };
}

test("the n column is the metric's own n; a metric missing from some done runs reads n/total", async () => {
  // Point 1: 3 done runs, the metric in 2 of them. Point 2: the metric in none. Point 3: in all 3.
  const points = [point(1, { a: { ...stat(5, 2), sd: 1 } }), point(2, {}), point(3, { a: stat(7, 3) })];
  const { results, header, rows } = await renderTable(points);
  const nAt = header.indexOf("n");
  assert.equal(rows[0][nAt].textContent, "2/3");
  assert.match(rows[0][nAt].attributes.title ?? rows[0][nAt].title ?? "", /沒有這個量測值/);
  assert.equal(rows[1][nAt].textContent, "0");
  assert.equal(rows[2][nAt].textContent, "3");
  results.hide();
});

test("a point that mixes code versions explains its missing interval; the row lists both versions", async () => {
  const versions = [{ source_sha256: "1234abcd".repeat(8), native_core_sha256: null },
    { source_sha256: "1234abcd".repeat(8), native_core_sha256: "5678efgh".repeat(8) }];
  const points = [{ ...point(1, { a: { ...stat(5, 3), sd: 1 } }), mixedVersions: true, versions }];
  const { results, header, rows } = await renderTable(points, { sourceChanged: true, groups: versions });
  const mean = rows[0][header.indexOf("平均 ± 信賴區間半寬")];
  assert.equal(mean.attributes.title ?? mean.title, "此設計點混合不同程式版本，不提供信賴區間");
  const params = rows[0][0].children.map(node => node.textContent).join(" ");
  assert.ok(params.includes("src 1234abcd · native 未使用") && params.includes("src 1234abcd · native 5678efgh"), params);
  results.hide();
});

test("a version that ran on the C++ core CLI names that binary too", async () => {
  const versions = [{ source_sha256: "1234abcd".repeat(8), native_core_sha256: null, core_cli_sha256: "9abc0def".repeat(8) },
    { source_sha256: "1234abcd".repeat(8), native_core_sha256: null, core_cli_sha256: "0fed1cba".repeat(8) }];
  const points = [{ ...point(1, { a: { ...stat(5, 3), sd: 1 } }), mixedVersions: true, versions }];
  const { results, rows } = await renderTable(points, { sourceChanged: true, groups: versions });
  const params = rows[0][0].children.map(node => node.textContent).join(" ");
  assert.ok(params.includes("src 1234abcd · native 未使用 · cli 9abc0def") && params.includes("cli 0fed1cba"), params);
  results.hide();
});

test("equal metrics over different replay outputs get their own banner, not the seed-insensitive one", async () => {
  const points = [{ ...point(1, { a: stat(5, 3) }), metricsSeedInsensitive: true }];
  const { results } = await renderTable(points);
  const bars = results.warnings.children.map(node => node.textContent);
  assert.ok(bars.includes("量測值在各種子間相同，但輸出不同"), bars.join("|"));
  assert.ok(!bars.some(text => text.startsWith("結果不受種子影響")), bars.join("|"));
  results.hide();
});

// --- control point, paired differences and the extra charts (UI-1 tasks 4 and 5) ---------------------------------------

const ci = (mean, half, n = 4) => ({ n, mean, sd: 1, ci95: half === null ? null : [mean - half, mean + half], min: mean - 1, max: mean + 1, unit: "s", source: "sandbox" });
const twoParam = (id, x, y, mean) => ({ ...point(id, { a: stat(mean) }), values: { x, y } });
const pairedData = (extra = {}) => ({
  experiment: { id: "A", label: "x", status: "done", finished: 3, total: 3, design: { baseline: 0 } }, runs: [], total: 0,
  summary: { points: [point(0, { a: stat(10) }), point(1, { a: stat(12) }), point(2, { a: stat(9) })], metricNames: ["a"], sourceChanged: false, groups: [],
    paired: { baseline: 0, points: [{ design_point: 1, mixedVersions: false, metrics: { a: ci(2, 1.5) } },
      { design_point: 2, mixedVersions: false, metrics: { a: ci(-1, null) } }] }, ...extra },
  ...extra.top });

async function show(data, requested) {
  globalThis.fetch = async url => { requested?.push(String(url)); return { ok: true, json: async () => data }; };
  const results = new ExperimentResults(new FakeNode("section"), { onOpenReplay() {}, toast() {} });
  await results.show("A");
  return results;
}

test("a control point adds a difference column with its interval and a difference bar chart", async () => {
  const results = await show(pairedData());
  const table = results.tableHost.children[0];
  const header = table.children[0].children[0].children.map(node => node.textContent);
  assert.equal(header.at(-1), "與對照組的配對差值 ± 半寬");
  const rows = table.children[1].children;
  const last = row => row.children.at(-1);
  assert.equal(last(rows[0]).textContent, "對照組");
  assert.equal(last(rows[1]).textContent, "2 ± 1.5");
  assert.equal(last(rows[2]).textContent, "-1");
  assert.match(last(rows[2]).attributes.title, /信賴區間/);
  // The bar chart is offered and drawn once chosen.
  assert.ok(results.chartSelect.children.some(option => option.attributes.value === "diff"));
  results.chart = "diff";
  results.renderBody();
  const holder = results.plotHost.children[0];
  assert.equal((holder.innerHTML.match(/class="bar"/g) ?? []).length, 2);
  results.hide();
});

test("without a control point there is no difference column and no bar chart choice", async () => {
  const results = await show({ ...pairedData(), experiment: { id: "A", label: "x", status: "done", finished: 3, total: 3 },
    summary: { ...pairedData().summary, paired: null } });
  const header = results.tableHost.children[0].children[0].children[0].children.map(node => node.textContent);
  assert.equal(header.at(-1), "取消／中斷");
  assert.ok(!results.chartSelect.children.some(option => option.attributes.value === "diff"));
  results.hide();
});

test("picking a control point asks the server for it", async () => {
  const requested = [];
  const results = await show({ ...pairedData(), summary: { ...pairedData().summary, paired: null }, experiment: { id: "A", label: "x", status: "done", finished: 3, total: 3 } }, requested);
  assert.deepEqual(results.baselineSelect.children.map(option => option.attributes.value), ["", "0", "1", "2"]);
  requested.length = 0;
  results.baselineSelect.value = "1";
  for (const handler of results.baselineSelect.listeners.change) handler({ target: results.baselineSelect });
  await settle();
  assert.ok(requested.some(url => /[?&]baseline=1\b/.test(url)), requested.join("\n"));
  results.hide();
});

test("the distribution chart asks for the metric's values and draws a dot per run", async () => {
  const requested = [];
  const data = { ...pairedData(), series: [{ design_point: 0, values: [{ seed: 1, value: 3 }, { seed: 2, value: 4 }] },
    { design_point: 1, values: [{ seed: 1, value: 5 }] }, { design_point: 2, values: [] }] };
  const results = await show(data, requested);
  results.chart = "dist";
  results.chartSelect.value = "dist";
  for (const handler of results.chartSelect.listeners.change) handler({ target: results.chartSelect });
  await settle();
  assert.ok(requested.some(url => /[?&]metric=a\b/.test(url)), requested.join("\n"));
  assert.equal((results.plotHost.children[0].innerHTML.match(/<circle/g) ?? []).length, 3);
  results.hide();
});

test("the heat map needs exactly two swept parameters and draws one cell per design point", async () => {
  const points = [twoParam(0, 1, "a", 1), twoParam(1, 2, "a", 2), twoParam(2, 1, "b", 3), twoParam(3, 2, "b", 4)];
  const data = { experiment: { id: "A", label: "x", status: "done", finished: 4, total: 4 }, runs: [], total: 0,
    summary: { points, metricNames: ["a"], sourceChanged: false, groups: [], paired: null } };
  const results = await show(data);
  assert.ok(results.chartSelect.children.some(option => option.attributes.value === "heat"));
  results.chart = "heat";
  results.renderBody();
  assert.equal((results.plotHost.children[0].innerHTML.match(/class="cell"/g) ?? []).length, 4);
  // With one swept parameter there is no heat map.
  const one = await show(pairedData());
  assert.ok(!one.chartSelect.children.some(option => option.attributes.value === "heat"));
  results.hide(); one.hide();
});

test("every chart has an SVG download link that is a data URL, named after the experiment and the metric", async () => {
  const results = await show(pairedData());
  const link = results.plotHost.children.find(node => node.tag === "a");
  assert.ok(link, "download link");
  assert.match(link.attributes.href, /^data:image\/svg\+xml;charset=utf-8,/);
  assert.match(link.attributes.download, /^A-.*-a\.svg$/);
  results.hide();
});

test("the header links the reproduction record and the one-file export", async () => {
  const results = await show(pairedData());
  assert.equal(results.repro.href, "/studio-api/experiments/A/repro.json");
  assert.equal(results.exportAll.href, "/studio-api/experiments/A/experiment-export.json");
  results.hide();
});

test("in Great Britain the screen reads mph, the downloaded chart and the kept data stay as written", () => {
  let country = "GB";
  const results = new ExperimentResults(new FakeNode("section"), { onOpenReplay() {}, toast() {}, getCountry: () => country });
  results.id = "e";
  results.chart = "series";
  results.seriesSeed = 1;
  results.data = { experiment: { status: "done", target: { kind: "user-scenario" } }, summary: { points: [{ design_point: 1, values: {}, metrics: {} }] },
    runs: [{ run_id: "r", design_point: 1, status: "done", seed: 1, outputs: [{ part: "traffic-series" }] }] };
  results.seriesCache.set("r", { bin_s: 10, points: [{ t_end_s: 10, speed_kmh: 16.09344 }, { t_end_s: 20, speed_kmh: 32.18688 }] });
  results.renderTable = () => {};
  const raw = results.data;
  const drawn = () => {
    results.renderBody();
    const [holder, link] = results.plotHost.children;
    return { screen: holder.innerHTML, file: decodeURIComponent(link.attributes.href) };
  };
  let got = drawn();
  assert.match(got.screen, /平均速度（mph）/u);
  assert.match(got.file, /平均速度（km\/h）/u);
  assert.equal(results.data, raw);
  country = "TW";
  got = drawn();
  assert.match(got.screen, /平均速度（km\/h）/u);
  assert.match(got.file, /平均速度（km\/h）/u);
});

test("an experiment that names its country is read in that country's units, whatever scene is open", () => {
  const results = new ExperimentResults(new FakeNode("section"), { onOpenReplay() {}, toast() {}, getCountry: () => "TW" });
  results.id = "e";
  results.chart = "series";
  results.seriesSeed = 1;
  results.data = { experiment: { status: "done", country: "GB", target: { kind: "user-scenario" } }, summary: { points: [{ design_point: 1, values: {}, metrics: {} }] },
    runs: [{ run_id: "r", design_point: 1, status: "done", seed: 1, outputs: [{ part: "traffic-series" }] }] };
  results.seriesCache.set("r", { bin_s: 10, points: [{ t_end_s: 10, speed_kmh: 16.09344 }, { t_end_s: 20, speed_kmh: 32.18688 }] });
  results.renderTable = () => {};
  results.renderBody();
  assert.match(results.plotHost.children[0].innerHTML, /平均速度（mph）/u);
  assert.match(results.exportUnits.textContent, /依實驗地點/u);
  delete results.data.experiment.country;
  results.renderBody();
  assert.match(results.plotHost.children[0].innerHTML, /平均速度（km\/h）/u);
  assert.match(results.exportUnits.textContent, /依目前開啟的場景/u);
});

test("a swept number is called what the lab called it", () => {
  const results = new ExperimentResults(new FakeNode("section"), { onOpenReplay() {}, toast() {} });
  results.data = { experiment: { names: { clearanceSeconds: "封道或清場時間（秒）" }, target: { kind: "core", id: "package-site" } } };
  assert.equal(results.paramName("clearanceSeconds"), "封道或清場時間（秒）");
  assert.equal(results.paramName("other"), "other");
});

test("a place's results open on what became of the vehicles, several measures at once, the rest behind 其他量測值", async () => {
  const points = [point(1, { "agents.final": stat(0), "flow.finished": { ...stat(12), unit: "count" }, "flow.not_entered": stat(2),
    "flow.stuck_at_end": stat(0), "flow.incidents": stat(1) })];
  globalThis.fetch = async () => ({ ok: true, json: async () => ({
    experiment: { id: "A", label: "x", status: "done", finished: 1, total: 1 }, total: 1,
    runs: [{ run_id: "r0", design_point: 1, seed: 7, status: "done", outputs: [{ kind: "replay", path: "a/run.jsonl" }] }],
    summary: { points, metricNames: ["agents.final", "flow.finished", "flow.not_entered", "flow.stuck_at_end", "flow.incidents"], sourceChanged: false, groups: [] } }) });
  const opened = [];
  const results = new ExperimentResults(new FakeNode("section"), { onOpenReplay: url => opened.push(url), toast() {} });
  await results.show("A");
  const text = node => (node?.text ?? node?.textContent ?? "") + (node?.children ?? []).map(text).join("");
  const rows = results.headline.children[0].children[0].children[1].children.map(row => [text(row.children[0]), text(row.children[1])]);
  assert.deepEqual(rows.map(row => row[1]), ["12", "2", "0", "1"]);
  assert.match(rows[0][0], /^走完的車（輛）/);
  assert.match(rows[1][0], /^沒能進場（輛）.*入口/);
  assert.match(rows[2][0], /^停超過 3 分鐘（輛）/);
  assert.match(rows[3][0], /^事故（起）/);
  assert.equal(results.metricName, "flow.finished"); // not the count left on the road at the end
  assert.equal(results.more.open, false);
  results.headline.children.at(-1).children[0].listeners.click[0]();
  assert.deepEqual(opened, ["/studio-api/experiments/A/replays/run.jsonl"]);
  results.hide();
});

test("the fold is decided when there is something to show, and the header says what the numbers are over", async () => {
  let data = { experiment: { id: "A", label: "x", status: "running", finished: 0, total: 3 }, runs: [], total: 0,
    summary: { points: [], metricNames: [], sourceChanged: false, groups: [] } };
  globalThis.fetch = async () => ({ ok: true, json: async () => data });
  const results = new ExperimentResults(new FakeNode("section"), { onOpenReplay() {}, toast() {} });
  await results.show("A");
  assert.equal(results.more.open, false);
  data = { experiment: { ...data.experiment, status: "done", finished: 3 }, total: 3,
    runs: [{ run_id: "r2", design_point: 1, seed: 3, status: "failed", error: "boom" }],
    summary: { points: [{ ...point(1, { "flow.finished": stat(10, 2) }), n: 2, failed: 1 }], metricNames: ["flow.finished"], sourceChanged: false, groups: [] } };
  await results.load();
  const text = node => (node?.text ?? node?.textContent ?? "") + (node?.children ?? []).map(text).join("");
  assert.equal(results.more.open, false);
  assert.match(text(results.headline), /2 次的平均，失敗 1 次/u);
  assert.match(text(results.headline), /1 次執行失敗：boom/u);
  results.hide();
  // Everything failed: the reason is in the fold's plot, so it opens.
  data = { ...data, summary: { points: [{ ...point(1, {}), n: 0, failed: 3 }], metricNames: [], sourceChanged: false, groups: [] } };
  await results.show("B");
  assert.equal(results.more.open, true);
  results.hide();
});
