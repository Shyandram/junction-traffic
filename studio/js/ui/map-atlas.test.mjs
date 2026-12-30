import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { test } from "node:test";

import { CORE_CATALOG } from "../../catalog.mjs";
import { atlasFit, atlasFitZoom, visibleArea, atlasSearch, BLUEPRINT, exampleSheet, GLYPHS, glyphFor, INTERCHANGE_GROUP, INTERCHANGE_TYPES, interchangeEntries, layoutAtlas, paintGlyph } from "./map-atlas.js";

// What the scene library hands the atlas: the four sandbox scenes plus the catalog without reports and the file-needing launchers.
const SANDBOX = [["junction", "道路與號誌"], ["narrow", "道路與號誌"], ["obstacle", "道路事件"], ["crash", "碰撞與損壞"]]
  .map(([id, group]) => ({ id, label: id, group, description: "", sandbox: true }));
const SKIPPED = new Set(["package-site", "live-manifest", "live-resume", "stream-corridor-manifest"]);
const catalogItems = () => [...SANDBOX, ...CORE_CATALOG.filter(entry => entry.kind !== "report" && !SKIPPED.has(entry.id))];
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test("atlas: layout is deterministic and every catalog entry gets exactly one slot", () => {
  const items = catalogItems();
  const first = layoutAtlas(items), second = layoutAtlas(items);
  assert.deepEqual(first, second, "same input, same layout");
  const ids = first.districts.flatMap(district => district.slots.map(slot => slot.id));
  assert.equal(ids.length, items.length);
  assert.deepEqual([...ids].sort(), items.map(item => item.id).sort(), "no entry is missing, none is placed twice");
  assert.ok(items.length > 100, `the real catalog is used (${items.length} entries)`);
});

test("atlas: one district per catalog group, in catalog order, and entries keep their catalog order inside", () => {
  const items = catalogItems();
  const { districts } = layoutAtlas(items);
  const groups = [...new Set(items.map(item => item.group))];
  assert.deepEqual(districts.map(district => district.group), groups);
  for (const district of districts) {
    assert.deepEqual(district.slots.map(slot => slot.id), items.filter(item => item.group === district.group).map(item => item.id), district.group);
    assert.equal(district.count, district.slots.length);
  }
});

test("atlas: districts do not overlap, slots stay inside their district and never overlap each other", () => {
  const { districts, bounds } = layoutAtlas(catalogItems());
  for (const [index, district] of districts.entries()) {
    for (const other of districts.slice(index + 1)) assert.ok(!overlap(district, other), `${district.group} overlaps ${other.group}`);
    for (const slot of district.slots) {
      assert.ok(slot.x >= district.x && slot.y >= district.y + 1 && slot.x + slot.w <= district.x + district.w && slot.y + slot.h <= district.y + district.h, slot.id);
      for (const other of district.slots) if (other !== slot) assert.ok(!overlap(slot, other), `${slot.id} overlaps ${other.id}`);
    }
    assert.ok(district.x >= bounds.minX && district.y >= bounds.minY && district.x + district.w <= bounds.maxX && district.y + district.h <= bounds.maxY);
  }
  assert.ok(Math.abs((bounds.minX + bounds.maxX) / 2) < 1 && Math.abs((bounds.minY + bounds.maxY) / 2) < 1, "centred on the origin");
  assert.ok(bounds.maxX - bounds.minX < 4 * (bounds.maxY - bounds.minY) && bounds.maxY - bounds.minY < 4 * (bounds.maxX - bounds.minX), "not a long strip");
});

test("atlas: every district is wide enough for its two-line name at the overview zoom (no overflow onto its neighbours)", () => {
  const { districts } = layoutAtlas(catalogItems());
  for (const district of districts) assert.ok(district.w >= 36, `${district.group}: ${district.w} cells wide`);
  assert.ok(districts.some(district => district.count === 1 && district.w === 36), "a one-example district is widened, not left at the width of one card");
});

test("atlas: an empty list lays out nothing and the fit zoom stays inside the engine's range", () => {
  assert.deepEqual(layoutAtlas([]).districts, []);
  const { bounds } = layoutAtlas(catalogItems());
  for (const [w, h] of [[1400, 800], [360, 600], [3000, 2000]]) {
    const zoom = atlasFitZoom(bounds, w, h);
    assert.ok(Number.isInteger(zoom) && zoom >= 2 && zoom <= 6, `${w}x${h}: ${zoom}`);
  }
  assert.ok(atlasFitZoom(bounds, 3000, 2000) >= atlasFitZoom(bounds, 360, 600), "a bigger window zooms in further");
});

test("atlas: every glyph painter draws something and every catalog entry resolves to a glyph", () => {
  const calls = [];
  const recorder = new Proxy({}, { get: (_, name) => name === "canvas" ? {} : (...args) => { calls.push(String(name)); return undefined; },
    set: () => true });
  const names = Object.keys(GLYPHS);
  assert.ok(names.length >= 20 && names.length <= 40, `${names.length} painters`);
  for (const name of names) {
    calls.length = 0;
    paintGlyph(name, recorder, 96, BLUEPRINT);
    assert.ok(calls.includes("stroke") || calls.includes("fill"), `${name} draws`);
  }
  calls.length = 0;
  paintGlyph("no-such-glyph", recorder, 96, BLUEPRINT);
  assert.ok(calls.length > 0, "an unknown name falls back to the generic glyph");
  const generic = [];
  for (const item of catalogItems()) {
    const name = glyphFor(item);
    assert.ok(Object.hasOwn(GLYPHS, name), `${item.id} -> ${name}`);
    if (name === "generic") generic.push(item.id);
  }
  console.log(`atlas glyphs: ${names.length} painters; ${generic.length} of ${catalogItems().length} entries use the generic glyph${generic.length ? `: ${generic.join(", ")}` : ""}`);
  assert.ok(generic.length <= catalogItems().length / 5, "most entries have a shape of their own");
});

test("atlas: the glyph table covers every interchange template id the registry exposes", async () => {
  assert.equal(INTERCHANGE_TYPES.length, 12);
  for (const type of INTERCHANGE_TYPES) assert.ok(Object.hasOwn(GLYPHS, type), `${type} has its own glyph`);
  const path = new URL("../../../research/freeway-template-registry.mjs", import.meta.url);
  if (!await access(path).then(() => true, () => false)) { console.log("atlas glyphs: this branch has no interchange registry; the 12 known ids were checked"); return; }
  const { listTemplates } = await import(path.href);
  const missing = listTemplates().map(entry => entry.type).filter(type => !Object.hasOwn(GLYPHS, type));
  console.log(`atlas glyphs: registry types without their own glyph: ${missing.length ? missing.join(", ") : "none"}`);
  assert.deepEqual(missing, [], "a type the registry adds later needs a glyph (or the test lists it as generic on purpose)");
});

test("atlas: interchange entries come from the registry with their gate status; without a registry they are listed as unregistered", () => {
  const registry = { registry: true, runnable: [], types: [
    { type: "diamond", gated: true, status: "pass", status_note: "A1 to A6 pass" }, { type: "spui", gated: false, status: "structure-only", status_note: "structure" }] };
  const items = interchangeEntries(registry);
  assert.deepEqual(items.map(item => [item.id, item.group, item.kind, item.status, item.runnable]), [
    ["interchange:diamond", INTERCHANGE_GROUP, "interchange", "pass", false], ["interchange:spui", INTERCHANGE_GROUP, "interchange", "structure-only", false]]);
  assert.match(items[0].description, /A1 to A6 pass/u);
  assert.equal(glyphFor(items[0]), "diamond");
  const none = interchangeEntries({ registry: false, types: [], runnable: [] });
  assert.equal(none.length, 12, "all twelve known types are listed");
  assert.ok(none.every(item => item.status === "unregistered" && item.runnable === false && /登記表/u.test(item.description)));
  assert.deepEqual(interchangeEntries(null).map(item => item.type), none.map(item => item.type), "no answer from the server reads as no registry");
  const runnable = interchangeEntries({ ...registry, runnable: [{ id: "package-x", type: "diamond" }] });
  assert.deepEqual(runnable.map(item => item.runnable), [true, false]);
  assert.equal(runnable[0].entryId, "package-x");
});

test("atlas: search matches label, group, id and description, label matches first", () => {
  const items = [{ id: "a", label: "平交道", group: "道路與號誌", description: "" }, { id: "b", label: "號誌故障", group: "道路與號誌", description: "平交道旁" },
    { id: "c", label: "行人", group: "行人與穿越", description: "" }];
  assert.deepEqual(atlasSearch(items, "平交道").map(item => item.id), ["a", "b"]);
  assert.deepEqual(atlasSearch(items, "行人與穿越").map(item => item.id), ["c"]);
  assert.deepEqual(atlasSearch(items, " "), []);
  assert.deepEqual(atlasSearch(items, "zzz"), []);
});

test("atlas: the blueprint palette is the one in section 4.3", () => {
  assert.equal(BLUEPRINT.paper, "#12355b");
  assert.equal(BLUEPRINT.line, "#cfe3ff");
  assert.equal(BLUEPRINT.label, "#9cc4f2");
  assert.equal(BLUEPRINT.grid, "rgba(207, 227, 255, 0.12)");
});

test("atlas: an interchange type nothing can run gets no 開始模擬 button and the sheet says why; a runnable example gets 開始模擬 and 先設定", () => {
  const [type] = interchangeEntries({ registry: true, runnable: [], types: [{ type: "diamond", status: "pass", status_note: "ok" }] });
  const sheet = exampleSheet(type);
  assert.deepEqual(sheet.actions, []);
  assert.match(sheet.reason, /沒有可以執行/u);
  assert.ok(sheet.lines.some(([term, value]) => term === "閘門狀態" && value === "已通過核心閘門"));
  const [runnable] = interchangeEntries({ registry: true, runnable: [{ id: "package-x", type: "diamond" }], types: [{ type: "diamond", status: "pass", status_note: "" }] });
  assert.deepEqual(exampleSheet(runnable).actions.map(action => action.id), ["open"]);
  const core = exampleSheet({ id: "package-stop", kind: "package", group: "核心互動示範", label: "STOP", description: "d", options: [{}, {}] });
  assert.deepEqual(core.actions.map(action => action.id), ["open", "configure"]);
  assert.ok(core.lines.some(([term, value]) => term === "可調整" && value.startsWith("2 項")));
  assert.equal(core.reason, "");
  assert.deepEqual(exampleSheet({ id: "junction", group: "道路與號誌", label: "路口", sandbox: true }).actions.map(action => action.id), ["open", "configure"]);
});

test("atlas: only the static sandbox runs in the browser, recordings stay read-only", () => {
  const sandbox = { id: "junction", label: "路口", sandbox: true };
  const type = staticSite => exampleSheet(sandbox, { staticSite }).lines.find(([name]) => name === "類型")[1];
  assert.match(type(false), /本機 C\+\+ 核心/);
  assert.match(type(true), /JavaScript.*瀏覽器/);
  assert.deepEqual(exampleSheet({ kind: "recording" }, { staticSite: true }).actions.map(a => a.label), ["開啟重播"]);
});

test("atlas: the first fit lands inside the area right of the list panel and below the bar, centred in it", () => {
  const { bounds } = layoutAtlas(catalogItems());
  const stage = { left: 0, top: 0, right: 1440, bottom: 940 };
  const area = visibleArea(stage, { bar: { bottom: 60 }, list: { right: 260 } });
  assert.deepEqual(area, { left: 272, top: 72, right: 1428, bottom: 928 });
  assert.deepEqual(visibleArea(stage, { bar: { bottom: 60 }, list: { right: 260 }, narrow: true }), stage, "narrow screens use the whole stage");
  for (const [width, height, narrow] of [[1440, 940, false], [1100, 700, false], [1920, 1080, false], [800, 900, true]]) {
    const box = { left: 0, top: 0, right: width, bottom: height };
    const where = visibleArea(box, { bar: { bottom: 60 }, list: { right: 260 }, narrow });
    const { zoom, gx, gy } = atlasFit(bounds, where, { width, height });
    const cell = 2 ** zoom / 4, at = (x, y) => [width / 2 + (x - gx) * cell, height / 2 + (y - gy) * cell];
    const [x0, y0] = at(bounds.minX, bounds.minY), [x1, y1] = at(bounds.maxX, bounds.maxY);
    if (zoom > 3) assert.ok(x0 >= where.left && y0 >= where.top && x1 <= where.right && y1 <= where.bottom, `${width}x${height}: [${x0}, ${y0}, ${x1}, ${y1}] in ${JSON.stringify(where)}`);
    assert.ok(Math.abs((x0 + x1) / 2 - (where.left + where.right) / 2) < 1 && Math.abs((y0 + y1) / 2 - (where.top + where.bottom) / 2) < 1, "centred in the area");
    assert.equal(zoom, atlasFitZoom(bounds, where.right - where.left, where.bottom - where.top));
  }
});
