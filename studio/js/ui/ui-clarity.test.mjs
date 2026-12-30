import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

// A just-enough DOM for el() from forms.js, the event list and the region map's tile layer.
class FakeNode {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.listeners = {};
    this.style = {};
    this.hidden = false;
    this.textContent = "";
    this.value = "";
    this.parentNode = null;
    this.naturalWidth = 0;
    this.classList = { toggle() {}, add() {}, remove() {} };
  }
  append(...nodes) { for (const node of nodes) { node.parentNode = this; this.children.push(node); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  insertBefore(node, before) {
    const at = this.children.indexOf(before);
    node.parentNode = this;
    this.children.splice(at < 0 ? this.children.length : at, 0, node);
  }
  remove() {
    const list = this.parentNode?.children;
    if (list) list.splice(list.indexOf(this), 1);
    this.parentNode = null;
  }
  get firstElementChild() { return this.children[0] ?? null; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
  fire(type) { for (const handler of this.listeners[type] ?? []) handler({}); }
  removeAttribute(name) { delete this.attributes[name]; }
  getBoundingClientRect() { return { width: 0, height: 0 }; }
}
globalThis.Node = FakeNode;
globalThis.document = { createElement: tag => new FakeNode(tag), createTextNode: text => ({ text }) };

const studio = new URL("../../", import.meta.url);
const read = path => readFile(new URL(path, studio), "utf8");

const { EventTimeline } = await import("./event-timeline.js");
const { tileLayer } = await import("./region-map.js");
const { enumOptionAttrs } = await import("./forms.js");
const { metricLabel, paramLabel } = await import("./metric-labels.js");
const { createSitePreview, siteFormProfile } = await import("./site-preview.js");
const { THEMES } = await import("./map-home.js");
const { PLACES } = await import("../places.js");

test("trust: the page header always says the results are not independently validated, beside the source badge", async () => {
  const html = await read("index.html");
  const info = html.slice(html.indexOf('class="source-info"'), html.indexOf('class="top-status"'));
  assert.match(info, /id="sourceKind"[\s\S]*id="trustBadge"[^>]*>Research preview</);
});

test("trust: no label promises credibility or validation", async () => {
  for (const path of ["index.html", "js/main.js", "js/ui/builder-panel.js", "sandbox/profiles.js", "sandbox/scenarios.js"]) {
    assert.doesNotMatch(await read(path), /最小可信|驗證與模擬/, path);
  }
});

test("errors: the toast is not inside the 3D view, which the map and region pages hide", async () => {
  const html = await read("index.html");
  const viewport = html.slice(html.indexOf('id="viewport"'), html.indexOf('id="regionPanel"'));
  assert.doesNotMatch(viewport, /id="toast"/);
  assert.match(html, /id="toast"/);
});

test("before a scene loads the page starts in the no-source state, which hides the playbar and leaves the card shut", async () => {
  const html = await read("index.html"), css = await read("shell.css");
  assert.match(html, /<main class="layout no-source">/);
  assert.match(css, /\.layout\.no-source \.timeline, \.layout\.no-source \.transport-actions \{ display: none; \}/);
  assert.match(html, /id="selectionCard"[^>]* hidden/);
});

function timeline(events) {
  const nodes = new Map();
  const host = { querySelector: selector => nodes.get(selector) ?? nodes.set(selector, new FakeNode("div")).get(selector) };
  const view = new EventTimeline(host, () => {});
  view.setSource({ events });
  return { view, count: () => nodes.get("#eventCount").textContent, empty: () => nodes.get("#eventEmpty"), search: nodes.get("#eventSearch") };
}
const flow = time => ({ time, category: "flow", label: "車輛進場", detail: "" });
const crash = time => ({ time, category: "collision", label: "碰撞", detail: "" });

test("events: a default filter that hides everything says how many it hid", () => {
  const list = timeline(Array.from({ length: 8 }, (_, i) => flow(i)));
  assert.equal(list.count(), "Showing 0・Filtered 8");
  assert.equal(list.empty().hidden, false);
  assert.match(list.empty().textContent, /8 events hidden by category/);
});

test("events: nothing hidden gives a plain count; search misses are counted apart from the category filter", () => {
  assert.equal(timeline([crash(1), crash(2)]).count(), "Showing 2");
  const list = timeline([crash(1), flow(2)]);
  list.search.value = "找不到的字";
  list.view.rebuild();
  assert.equal(list.count(), "Showing 0・Filtered 1・Unmatched 1");
});

function tiles() {
  const host = new FakeNode("div"), states = [];
  const show = tileLayer(host, state => states.push(state));
  show(3, 0, 0, 512, 256);
  return { host, states };
}

test("region map: tiles that all fail are reported; one that loads clears the report", () => {
  const failed = tiles();
  failed.host.children.slice().forEach(image => image.fire("error"));
  assert.equal(failed.states.at(-1), true);

  const mixed = tiles();
  const [first, second] = mixed.host.children.slice();
  first.fire("error");
  assert.equal(mixed.states.at(-1), true);
  second.fire("load");
  assert.equal(mixed.states.at(-1), false);
});

test("codes: a labelled choice shows its label and keeps the code in the tooltip", () => {
  const option = { labels: { single: "單一路線", "": "（依快照）" } };
  assert.deepEqual(enumOptionAttrs(option, "single"), { value: "single", text: "單一路線", title: "single" });
  assert.deepEqual(enumOptionAttrs(option, ""), { value: "", text: "（依快照）", title: "" });
  assert.deepEqual(enumOptionAttrs({}, "double"), { value: "double", text: "double", title: "" });
});

test("codes: experiment metrics and sandbox parameters have plain names; unknown ones stay as they are", () => {
  assert.equal(metricLabel("activeMeetings"), "Passing at end");
  assert.equal(metricLabel("traffic.throughput_veh_h"), "Throughput");
  assert.equal(metricLabel("traffic.lane.north-in.mean_speed_kmh"), "Lane north-in mean speed");
  assert.equal(metricLabel("traffic.exit.e.throughput_veh_h"), "Exit e throughput");
  assert.equal(metricLabel("traffic.queue.a.max_m"), "Lane a longest queue");
  assert.equal(metricLabel("events.near_miss"), "Events · Near miss");
  assert.equal(metricLabel("rider.thrown_over"), "Rider · Thrown over");
  assert.equal(metricLabel("made.up_metric"), "made.up_metric");
  const scene = id => ({ kind: "sandbox", id });
  assert.equal(paramLabel("motorcycleShare", scene("junction")), "Motorcycle share");
  assert.equal(paramLabel("approachRate", scene("junction")), "Flow per approach");
  assert.equal(paramLabel("made_up", scene("junction")), "made_up");
  // Another scene's key, or a core case's key of the same name, is never borrowed.
  assert.equal(paramLabel("grade", scene("junction")), "grade");
  assert.equal(paramLabel("seed", { kind: "core", id: "corridor" }), "seed");
});

test("codes: the A05 place keeps its data-set code out of the sentence shown to users", () => {
  const place = PLACES.find(item => item.id === "place-a05");
  assert.doesNotMatch(place.summary, /AMIT|A05/);
  assert.equal(place.code, "AMIT-SI A05");
});

test("site form: a place opened from the map starts with the same traffic case as the form itself", () => {
  assert.equal(siteFormProfile({}), "mixed");
  assert.equal(siteFormProfile({ trafficProfile: "single" }), "single");
});

const channel = value => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const rgb = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255);
const luminance = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const over = (top, share, bottom) => top.map((value, i) => value * share + bottom[i] * (1 - share));

test("contrast: control boundaries reach 3:1 against the surfaces they sit on", async () => {
  const css = await read("studio.css");
  const color = name => rgb(new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(css)[1]);
  for (const surface of ["base", "panel", "panel-2", "control"]) {
    assert.ok(contrast(color("control-line"), color(surface)) >= 3, `--control-line on --${surface}`);
  }
  const share = Number(/--map-control-line: color-mix\(in srgb, var\(--map-text\) (\d+)%/.exec(await read("map.css"))[1]) / 100;
  for (const [name, theme] of Object.entries(THEMES)) {
    for (const surface of [theme.panel, theme.paper]) {
      assert.ok(contrast(over(rgb(theme.text), share, rgb(surface)), rgb(surface)) >= 3, `map ${name} on ${surface}`);
    }
  }
});

test("map bar: an off toggle is not struck through, and a filled button keeps its fill under the pointer", async () => {
  const css = await read("map.css");
  assert.doesNotMatch(css, /line-through/);
  assert.match(css, /button\[aria-pressed="true"\]:hover:not\(:disabled\)[^{]*\{ background: var\(--map-accent\); \}/);
});

function previewDock(narrow) {
  globalThis.window = { matchMedia: () => ({ matches: narrow }) };
  globalThis.ResizeObserver = class { observe() {} };
  const dock = new FakeNode("div");
  const view = createSitePreview({ dock, onPick() {}, onRun() {} });
  const all = node => [node, ...(node.children ?? []).flatMap(all)];
  const find = name => all(dock).find(node => node.className === name);
  return { dock, view, next: () => find("site-preview-next").textContent, run: () => all(dock).find(node => node.textContent === "執行場景") };
}

test("phone: with the form shut, the preview dock shows waiting and failure by itself", () => {
  const phone = previewDock(true);
  phone.view.setPending();
  assert.equal(phone.dock.hidden, false);
  assert.match(phone.next(), /正在準備預覽/);
  phone.view.fail();
  assert.equal(phone.dock.hidden, false);
  assert.match(phone.next(), /預覽失敗/);
  assert.ok("disabled" in phone.run().attributes, "no run from a failed preview");
  phone.view.show(null);
  assert.equal(phone.dock.hidden, true, "no preview and nothing under way: the dock goes away");
});

test("wide window: the form stays in view, so the dock waits for a preview as before", () => {
  const wide = previewDock(false);
  wide.view.setPending();
  assert.equal(wide.dock.hidden, true);
  wide.view.fail();
  assert.equal(wide.dock.hidden, true);
});

test("wide window, a place just opened from the list: the form is shut, so the dock shows waiting and failure", () => {
  const wide = previewDock(false);
  wide.dock.dataset = { formAway: "1" };
  wide.view.setPending();
  assert.equal(wide.dock.hidden, false);
  wide.view.fail();
  assert.equal(wide.dock.hidden, false);
});
