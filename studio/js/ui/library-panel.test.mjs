import assert from "node:assert/strict";
import { test } from "node:test";

import { compileLibrary } from "../../../library/compile.js";
import { DATA, LIBRARY } from "../../../library/index.js";
import { FIELDS, STATUSES } from "../../../library/schema.js";
import { fixture } from "../../../library/test-fixture.mjs";

// A just-enough DOM: el() and LibraryPanel only create nodes, set properties and append children.
class FakeNode {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.listeners = {};
    this.hidden = false;
    this.checked = false;
    this.open = false;
    this.className = "";
    this.textContent = "";
    this.innerHTML = "";
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getAttribute(name) { return this.attributes[name]; }
  addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
  fire(type) { for (const handler of this.listeners[type] ?? []) handler({ target: this, currentTarget: this, preventDefault() {} }); }
}
globalThis.Node = FakeNode;
globalThis.document = { createElement: tag => new FakeNode(tag), createTextNode: text => ({ text }) };

const { LibraryPanel, classModels, compositionShares, sourceLink, statusCounts, variantRows } = await import("./library-panel.js");

const all = node => [node, ...(node.children ?? []).flatMap(child => (child instanceof FakeNode ? all(child) : [child]))];
const nodes = (root, predicate) => all(root).filter(node => node instanceof FakeNode && predicate(node));
const textOf = node => all(node).map(item => (item instanceof FakeNode ? item.textContent : item.text ?? "")).join("");

// The fixture plus the cases the panel must handle: a planned model, a repo-document source, and hostile strings.
function build() {
  const data = fixture();
  data.sources.push(
    { id: "repo", kind: "repo-document", title: "physics/vehicle.js", publisher: "Junction", url: "physics/vehicle.js", retrieved: "2026-11-24", applies: "a", supports: [] },
    { id: "evil", kind: "report", title: "<img src=x onerror=alert(1)>", publisher: "P", url: "javascript:alert(1)", retrieved: "2026-11-24", applies: "a", supports: [] },
  );
  data.models.push({
    id: "m.plan", role: "crush", label: "Planned crush", summary: "later", equations: "F = k x", references: ["s1", "repo"],
    assumptions: ["a1"], validity: ["v1"], requires: ["length_m"], implementations: [], fidelity: "detailed", status: "planned",
  });
  data.classes[0].models.push({ role: "crush", model: "m.plan" });
  data.variants[0].physical.width_m = { value: 1.8, unit: "m", status: "derived", source: "repo", note: "<b>x</b>" };
  data.variants[0].physical.bumper_top_m = { value: 0.6, unit: "m", status: "measured", source: "evil" };
  const library = compileLibrary(data);
  // Added after compiling (validation rejects a dangling reference): the panel must still show it by id.
  data.models.at(-1).references.push("gone");
  return { data, library };
}

test("statusCounts counts physical entries only, over every variant, with all six statuses present", () => {
  const { data, library } = build();
  const counts = statusCounts(library, data);
  assert.deepEqual(Object.keys(counts), STATUSES);
  // sedan: 9 entries (width derived); suv: length, width measured, height unavailable. Behaviour and composition are not counted.
  assert.deepEqual(counts, { measured: 10, derived: 1, calibrated: 0, assumed: 0, legacy: 0, unavailable: 1 });
});

test("statusCounts on the real library adds up to every physical entry", () => {
  const counts = statusCounts(LIBRARY, DATA);
  const entries = DATA.variants.reduce((sum, variant) => sum + Object.keys(variant.physical ?? {}).length, 0);
  assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), entries);
  assert.ok(counts.unavailable > 0 && counts.measured > 0);
  // Only schema fields count: every counted key is a field of the schema.
  assert.ok(DATA.variants.every(variant => Object.keys(variant.physical ?? {}).every(key => Object.hasOwn(FIELDS, key))));
});

test("variantRows lists physical rows in schema order, with the unavailable value null and no physical fallback", () => {
  const { data } = build();
  const suv = variantRows(data, "car.suv");
  const physical = suv.filter(row => !row.key.includes("."));
  assert.deepEqual(physical.map(row => row.key), ["length_m", "width_m", "height_m"]);
  const height = physical.find(row => row.key === "height_m");
  assert.deepEqual(height, { key: "height_m", label: FIELDS.height_m.label, value: null, unit: "m", status: "unavailable", source: null, note: "searched, not found", fallbackFrom: null });
  assert.ok(physical.every(row => row.fallbackFrom === null), "R13: the physical layer never borrows");
  const length = physical.find(row => row.key === "length_m");
  assert.equal(length.value, 4.8);
  assert.equal(length.source, "s1");
  assert.equal(length.status, "measured");
});

test("variantRows shows a behaviour value inherited from the class with fallbackFrom, and the variant's own without", () => {
  const { data } = build();
  const sedan = variantRows(data, "car.sedan").filter(row => row.key.includes("."));
  const own = sedan.find(row => row.key === "sandbox.v0");
  const inherited = sedan.find(row => row.key === "sandbox.T");
  assert.equal(own.value, 16);
  assert.equal(own.fallbackFrom, null);
  assert.equal(inherited.value, 1.2);
  assert.equal(inherited.fallbackFrom, "car");
  assert.equal(inherited.unit, "s");
  assert.equal(inherited.status, "calibrated");
  assert.equal(sedan.length, 2, "only keys that the variant or its class defines");
  // A variant with no own behaviour inherits both class values.
  assert.deepEqual(variantRows(data, "car.suv").filter(row => row.key.includes(".")).map(row => [row.key, row.fallbackFrom]),
    [["sandbox.v0", "car"], ["sandbox.T", "car"]]);
});

test("variantRows gives an empty list for an unknown variant", () => {
  assert.deepEqual(variantRows(build().data, "car.nothing"), []);
});

test("classModels returns the class's models in order with role, status, fidelity and references", () => {
  const { data } = build();
  const models = classModels(data, "car");
  assert.deepEqual(models.map(model => [model.role, model.model, model.status, model.fidelity]),
    [["dynamics", "m.dyn", "implemented", "light"], ["crush", "m.plan", "planned", "detailed"]]);
  assert.equal(models[1].summary, "later");
  assert.deepEqual(models[1].references, ["s1", "repo", "gone"]);
  assert.equal(models[1].label, "Planned crush");
  assert.deepEqual(models[1].assumptions, ["a1"]);
  assert.deepEqual(classModels(data, "nothing"), []);
});

test("sourceLink accepts http(s) only", () => {
  const { data } = build();
  assert.equal(sourceLink(data, "s1").href, "https://example.test/s1");
  assert.equal(sourceLink(data, "s1").title, "A spec");
  assert.equal(sourceLink(data, "repo").href, null);
  assert.equal(sourceLink(data, "evil").href, null);
  assert.equal(sourceLink(data, "gone").title, "gone");
  assert.equal(sourceLink(data, "gone").href, null);
  for (const url of ["javascript:alert(1)", "data:text/html,x", "//evil.example", "ftp://x.test/a", "", "physics/vehicle.js", null, undefined]) {
    data.sources[0].url = url;
    assert.equal(sourceLink(data, "s1").href, null, String(url));
  }
  data.sources[0].url = "HTTP://Example.test/a b";
  assert.equal(sourceLink(data, "s1").href, "http://example.test/a%20b");
});

test("compositionShares lists the mixes a variant appears in, host included", () => {
  const data = fixture();
  data.classes.push({ id: "rider", domain: "person", label: "R", defaultVariant: "rider.adult", models: [] },
    { id: "motorcycle", domain: "vehicle", label: "M", defaultVariant: "motorcycle.s", models: [] });
  data.variants.push({ id: "rider.adult", class: "rider", label: "A", physical: {} }, { id: "motorcycle.s", class: "motorcycle", label: "S", physical: {} });
  const share = { value: 1, unit: "1", status: "assumed", note: "n" };
  data.composition["rider@motorcycle"] = { "rider.adult": share };
  data.composition.rider = { "rider.adult": share };
  assert.deepEqual(compositionShares(data, "rider.adult").map(item => [item.key, item.host, item.value]), [["rider", null, 1], ["rider@motorcycle", "motorcycle", 1]]);
  assert.deepEqual(compositionShares(data, "car.sedan").map(item => [item.key, item.value]), [["car", 0.7]]);
  assert.deepEqual(compositionShares(data, "motorcycle.s"), []);
});

test("the real library: car.sedan has rows with unit, status and a source for every measured value", () => {
  const rows = variantRows(DATA, "car.sedan");
  assert.ok(rows.length > 20);
  assert.ok(rows.some(row => row.status === "measured" && sourceLink(DATA, row.source).href));
  for (const row of rows) {
    assert.ok(STATUSES.includes(row.status), row.key);
    assert.equal(row.value === null, row.status === "unavailable", row.key);
  }
  assert.ok(classModels(DATA, "car").length >= 5);
});

// --- the panel ---

const mount = () => {
  const built = build();
  const root = new FakeNode("section");
  const panel = new LibraryPanel(root, built);
  return { ...built, root, panel };
};
const tagTexts = root => nodes(root, node => node.className.includes("lib-tag")).map(node => node.textContent);

test("the tree is built once and lists domain, class and variant", () => {
  const { root } = mount();
  const buttons = nodes(root, node => node.dataset.variant);
  assert.deepEqual(buttons.map(node => node.dataset.variant), ["car.sedan", "car.suv"]);
  assert.equal(nodes(root, node => node.dataset.class).length, 1);
  assert.equal(nodes(root, node => node.dataset.domain).length, 1);
  assert.match(textOf(root), /實測 10/u);
  assert.match(textOf(root), /未取得 1/u);
});

test("selecting a variant renders its table once; the status reads in Chinese and an unavailable value reads 「—」", () => {
  const { root, panel, data } = mount();
  assert.equal(nodes(root, node => node.tag === "tr" && node.className.includes("lib-row")).length, 0, "nothing rendered before selection");
  nodes(root, node => node.dataset.variant === "car.suv")[0].fire("click");
  assert.equal(panel.selected, "car.suv");
  const rows = nodes(root, node => node.tag === "tr" && node.className.includes("lib-row"));
  assert.equal(rows.length, variantRows(data, "car.suv").length);
  const text = textOf(root);
  assert.ok(!/NaN|null|undefined/u.test(text), text);
  const height = rows.find(row => row.dataset.key === "height_m");
  assert.ok(textOf(height).includes("—"));
  assert.ok(tagTexts(height).includes("未取得"));
  assert.ok(tagTexts(root).includes("實測"));
  const fallback = rows.find(row => row.dataset.key === "sandbox.T");
  assert.match(textOf(fallback), /沿用類別預設/u);
  assert.ok(tagTexts(root).every(label => ["實測", "推導", "校正", "假設", "沿用", "未取得"].includes(label)), tagTexts(root).join());
});

test("a source link opens in a new tab with rel=noopener; unsafe and repo sources are plain text", () => {
  const { root } = mount();
  nodes(root, node => node.dataset.variant === "car.sedan")[0].fire("click");
  const anchors = nodes(root, node => node.tag === "a");
  assert.ok(anchors.length > 0);
  for (const anchor of anchors) {
    assert.match(anchor.attributes.href, /^https?:\/\//u);
    assert.equal(anchor.attributes.target, "_blank");
    assert.equal(anchor.attributes.rel, "noopener");
  }
  const text = textOf(root);
  assert.ok(text.includes("<img src=x onerror=alert(1)>"), "hostile title shows as text");
  assert.ok(text.includes("physics/vehicle.js"), "repo path shows as text");
  assert.ok(!anchors.some(anchor => /javascript|physics/u.test(anchor.attributes.href)));
  assert.ok(all(root).every(node => !(node instanceof FakeNode) || node.innerHTML === ""), "no innerHTML");
});

test("the filter 「只看非實測」 hides measured rows and keeps the others", () => {
  const { root } = mount();
  nodes(root, node => node.dataset.variant === "car.sedan")[0].fire("click");
  const rows = () => nodes(root, node => node.tag === "tr" && node.className.includes("lib-row") && !node.hidden);
  const before = rows().length;
  assert.ok(rows().some(row => tagTexts(row).includes("實測")));
  const box = nodes(root, node => node.tag === "input" && node.attributes.type === "checkbox")[0];
  box.checked = true;
  box.fire("change");
  assert.ok(rows().length < before);
  assert.ok(rows().length > 0);
  assert.ok(rows().every(row => !tagTexts(row).includes("實測")));
  box.checked = false;
  box.fire("change");
  assert.equal(rows().length, before);
});

test("model cards: 已實作 for implemented, 規劃中 for planned, never mixed", () => {
  const { root } = mount();
  nodes(root, node => node.dataset.variant === "car.sedan")[0].fire("click");
  const cards = nodes(root, node => node.dataset.model);
  assert.equal(cards.length, 2);
  const [dyn, plan] = cards;
  assert.ok(textOf(dyn).includes("已實作") && !textOf(dyn).includes("規劃中"));
  assert.ok(textOf(plan).includes("規劃中") && !textOf(plan).includes("已實作"));
  for (const part of ["Planned crush", "later", "F = k x", "a1", "v1"]) assert.ok(textOf(plan).includes(part), part);
  // A reference that does not exist is shown by id, not dropped.
  assert.ok(textOf(plan).includes("gone"));
});

test("reselecting replaces the detail; the tree nodes stay the same objects", () => {
  const { root, panel } = mount();
  const buttonsBefore = nodes(root, node => node.dataset.variant);
  panel.select("car.sedan");
  panel.select("car.suv");
  assert.equal(panel.selected, "car.suv");
  assert.deepEqual(nodes(root, node => node.dataset.variant), buttonsBefore);
  assert.equal(nodes(root, node => node.className.includes("lib-row") && node.tag === "tr").length, variantRows(build().data, "car.suv").length);
  panel.select("car.nothing");
  assert.equal(panel.selected, "car.suv", "an unknown id leaves the selection");
});

test("the panel renders the whole real library tree and a real variant without throwing", () => {
  const root = new FakeNode("section");
  const panel = new LibraryPanel(root, { library: LIBRARY, data: DATA });
  assert.equal(nodes(root, node => node.dataset.variant).length, DATA.variants.length);
  panel.select("car.sedan");
  assert.ok(nodes(root, node => node.className.includes("lib-row") && node.tag === "tr").length > 20);
  assert.ok(nodes(root, node => node.className.includes("lib-value")).every(node => !/NaN|undefined|null/u.test(node.textContent)));
  for (const variant of DATA.variants) panel.select(variant.id);
});
