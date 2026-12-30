import assert from "node:assert/strict";
import { test } from "node:test";

import { LONG_RUN_SECONDS, buildDesign, countRuns, defaultForm, estimateSeconds, formatDuration, formFromDesign, latestAvgWall, needsLongConfirm,
  parseValueList, rangeValues, rowParameters }
  from "./experiment-design.js";

test("value lists follow the parameter type", () => {
  assert.deepEqual(parseValueList("0.5, 1、1.5", { type: "number", min: 0.2, max: 3 }), [0.5, 1, 1.5]);
  assert.throws(() => parseValueList("9", { type: "number", min: 0.2, max: 3 }), /0.2/);
  assert.throws(() => parseValueList("1.5", { type: "integer", min: 0, max: 9 }), /整數/);
  assert.deepEqual(parseValueList("minimal detailed", { type: "enum", values: ["minimal", "detailed"] }), ["minimal", "detailed"]);
});

test("value lists reject unusable input", () => {
  const number = { type: "number", min: 0, max: 10, label: "流量" };
  assert.throws(() => parseValueList("  ", number), /流量/);
  assert.throws(() => parseValueList("abc", number), /abc/);
  assert.throws(() => parseValueList("1, 1", number), /重複/);
  assert.throws(() => parseValueList("slow", { type: "enum", values: ["minimal"] }), /minimal/);
  assert.deepEqual(parseValueList("true 否", { type: "flag" }), [true, false]);
  assert.deepEqual(parseValueList("1，2；3", { type: "integer" }), [1, 2, 3]);
});

test("sandbox sliders with step 1 take whole numbers only", () => {
  const bays = { type: "number", min: 0, max: 5, step: 1, label: "避車彎數" };
  assert.deepEqual(parseValueList("1, 3", bays), [1, 3]);
  assert.throws(() => parseValueList("1.5", bays), /整數/);
  assert.deepEqual(parseValueList("0.15", { type: "number", min: 0, max: 1, step: 0.05 }), [0.15]);
});

test("ranges include both ends", () => {
  assert.deepEqual(rangeValues(0.5, 1.5, 3), [0.5, 1, 1.5]);
  assert.deepEqual(rangeValues(0.1, 0.3, 3), [0.1, 0.2, 0.3]);
  assert.deepEqual(rangeValues(0, 0.3, 4), [0, 0.1, 0.2, 0.3]);
  assert.throws(() => rangeValues(0, 1, 1), /2/);
  assert.throws(() => rangeValues(0, 1, 2.5), /整數/);
});

test("run counts and estimates", () => {
  assert.equal(countRuns({ points: 4, replicates: 3, reproCheck: true }), 16);
  assert.equal(countRuns({ points: 4, replicates: 1, reproCheck: false }), 4);
  assert.equal(estimateSeconds(16, 10, 4), 40);
  assert.equal(estimateSeconds(16, null, 4), null);
  assert.equal(estimateSeconds(5, 10, 4), 20);
  assert.equal(formatDuration(40), "40 秒");
  assert.equal(formatDuration(80), "1 分 20 秒");
  assert.equal(formatDuration(7260), "2 小時 1 分");
});

test("the estimate comes from the latest finished experiment of the same target", () => {
  const exp = (id, created, status, avgWallS, target = { kind: "core", id: "a" }) => ({ id, created, status, avgWallS, target });
  const list = [exp("old", "2026-01-01", "done", 5), exp("new", "2026-02-01", "done", 7), exp("other", "2026-03-01", "done", 1, { kind: "core", id: "b" }),
    exp("cancelled", "2026-04-01", "cancelled", 2), exp("none", "2026-05-01", "done", null)];
  assert.equal(latestAvgWall(list, { kind: "core", id: "a" }), 7);
  assert.equal(latestAvgWall(list, { kind: "sandbox", id: "a" }), null);
  assert.equal(latestAvgWall([], { kind: "core", id: "a" }), null);
});

const target = {
  kind: "sandbox", id: "narrow", seedKey: "seed", note: null,
  parameters: [
    { key: "seed", label: "亂數種子", type: "number", min: 0, max: 4294967295, step: 1, default: 7, sweepable: true },
    { key: "demandScale", label: "需求倍率", type: "number", min: 0.2, max: 3, step: 0.1, default: 1, sweepable: true },
    { key: "bays", label: "避車彎數", type: "number", min: 0, max: 5, step: 1, default: 3, sweepable: true },
    { key: "fidelity", label: "擬真度", type: "enum", values: ["minimal", "detailed"], default: "minimal", sweepable: true },
    { key: "flagger", label: "指揮", type: "flag", default: false, sweepable: true },
    { key: "durationS", label: "模擬時長", type: "number", min: 10, max: 3600, step: 1, default: 300, sweepable: false },
  ],
};
const defaults = { concurrency: 1, timeoutS: 600, durationS: 300, keepReplays: false, reproCheck: false };

test("an untouched form is a valid single-point design", () => {
  const form = defaultForm(target, defaults);
  form.seedCount = "1";
  const built = buildDesign(target, form);
  assert.equal(built.ok, true);
  assert.deepEqual(built.design, { target: { kind: "sandbox", id: "narrow" }, fixed: {}, vary: [], seeds: { start: 7, count: 1 },
    reproCheck: false, concurrency: 1, timeoutS: 600, keepReplays: false, durationS: 300 });
  assert.equal(built.runs, 1);
});

test("fixed values, sweeps and seeds make the design the server expects", () => {
  const form = defaultForm(target, defaults);
  Object.assign(form, { seedStart: "100", seedCount: "3", reproCheck: true, durationS: "20" });
  form.params.demandScale = { sweep: true, list: "0.5, 1" };
  form.params.bays = { fixed: "2" };
  form.params.fidelity = { sweep: true, checked: ["detailed", "minimal"] };
  form.params.flagger = { sweep: true };
  const built = buildDesign(target, form);
  assert.equal(built.ok, true, JSON.stringify(built.errors));
  assert.deepEqual(built.design.fixed, { bays: 2 });
  // Sweeps follow the parameter order and enum values follow the target's own order.
  assert.deepEqual(built.design.vary, [
    { key: "demandScale", values: [0.5, 1] }, { key: "fidelity", values: ["minimal", "detailed"] }, { key: "flagger", values: [false, true] }]);
  assert.deepEqual(built.design.seeds, { start: 100, count: 3 });
  assert.equal(built.design.durationS, 20);
  assert.equal(built.points, 8);
  assert.equal(built.replicates, 3);
  assert.equal(built.runs, 32);
  assert.equal("durationS" in built.design.fixed, false);
});

test("the seed key never becomes a fixed value or a sweep", () => {
  const form = defaultForm(target, defaults);
  form.params.seed = { sweep: true, list: "1,2" };
  const built = buildDesign(target, form);
  assert.deepEqual(built.design.vary, []);
  assert.deepEqual(built.design.fixed, {});
});

test("errors are reported against the field that caused them", () => {
  const form = defaultForm(target, defaults);
  form.params.demandScale = { sweep: true, list: "9" };
  form.params.bays = { fixed: "1.5" };
  form.params.fidelity = { sweep: true, checked: [] };
  Object.assign(form, { seedCount: "0", concurrency: "40", durationS: "5" });
  const built = buildDesign(target, form);
  assert.equal(built.ok, false);
  assert.deepEqual(Object.keys(built.errors).sort(), ["bays", "concurrency", "demandScale", "durationS", "fidelity", "seedCount"]);
  assert.equal(built.design, null);
  assert.equal(built.runs, null);
});

test("a target without a seed runs once per point and ignores the seed fields", () => {
  const unseeded = { kind: "core", id: "report-closure", seedKey: null, parameters: [
    { key: "mode", label: "模式", type: "enum", values: ["", "fast"], default: "", sweepable: true },
    { key: "path", label: "路徑", type: "fixed", default: null, sweepable: false }] };
  const form = defaultForm(unseeded, defaults);
  form.params.mode = { sweep: true, checked: ["", "fast"] };
  form.params.path = { fixed: "a.json" };
  form.reproCheck = true;
  const built = buildDesign(unseeded, form);
  assert.equal(built.ok, true, JSON.stringify(built.errors));
  assert.equal("seeds" in built.design, false);
  assert.equal("durationS" in built.design, false);
  assert.deepEqual(built.design.vary, [{ key: "mode", values: ["", "fast"] }]);
  assert.deepEqual(built.design.fixed, { path: "a.json" });
  assert.equal(built.runs, 4);
});

test("a fixed empty enum value is sent as a one-value sweep so the server does not drop it", () => {
  const side = { kind: "core", id: "x", seedKey: null, parameters: [
    { key: "side", label: "靠", type: "enum", values: ["", "right", "left"], default: "right", sweepable: true }] };
  const form = defaultForm(side, defaults);
  form.params.side = { fixed: "" };
  assert.deepEqual(buildDesign(side, form).design.vary, [{ key: "side", values: [""] }]);
  form.params.side = { fixed: null };
  assert.deepEqual(buildDesign(side, form).design.vary, []);
});

test("the run count is flagged above the limit", () => {
  const form = defaultForm(target, defaults);
  form.params.demandScale = { sweep: true, list: "0.5, 1, 1.5, 2, 2.5" };
  form.params.bays = { sweep: true, list: "0, 1, 2, 3, 4, 5" };
  form.seedCount = "100";
  const built = buildDesign(target, form, { maxRuns: 2000 });
  assert.equal(built.runs, 3000);
  assert.equal(built.ok, false);
  assert.equal(built.tooMany, true);
  assert.deepEqual(built.errors, {});
});

test("concurrency above the lab limit is an error; a raised limit allows it", () => {
  const form = defaultForm(target, defaults);
  form.concurrency = "2";
  assert.deepEqual(Object.keys(buildDesign(target, form).errors), ["concurrency"]);
  assert.match(buildDesign(target, form).errors.concurrency, /1/);
  const raised = buildDesign(target, form, { maxConcurrency: 4 });
  assert.equal(raised.ok, true);
  assert.equal(raised.design.concurrency, 2);
  form.concurrency = "5";
  assert.deepEqual(Object.keys(buildDesign(target, form, { maxConcurrency: 4 }).errors), ["concurrency"]);
});

test("a run estimate over 30 minutes needs a second confirmation", () => {
  assert.equal(LONG_RUN_SECONDS, 1800);
  assert.equal(needsLongConfirm(1800), false);
  assert.equal(needsLongConfirm(1801), true);
  assert.equal(needsLongConfirm(null), false);
  assert.equal(needsLongConfirm(NaN), false);
});


// --- custom scenarios (UI-5) --------------------------------------------------------------------------------------------

const custom = {
  kind: "user-scenario", id: "crossing-demo", seedKey: "seed", defaultDurationS: 120, durationRange: [1, 3600],
  parameters: [
    { key: "corner.c", label: "路口 c 圓角半徑（m）", type: "number", max: 200, default: 10, sweepable: true },
    { key: "signal.c.green_s", label: "路口 c 綠燈（s）", type: "number", max: 300, default: 20, sweepable: true },
    { key: "seed", label: "需求種子", type: "integer", min: 0, max: 4294967295, default: 7, sweepable: true },
    { key: "durationS", label: "模擬時長（秒）", type: "number", min: 1, max: 3600, default: 120, sweepable: false },
  ],
};

test("a custom scenario has its own duration field, defaulting to the scenario's length, and no seed or duration row", () => {
  assert.deepEqual(rowParameters(custom).map(param => param.key), ["corner.c", "signal.c.green_s"]);
  const form = defaultForm(custom, { durationS: 300 });
  assert.equal(form.durationS, "120");
  assert.equal(form.seedStart, "7");
  const built = buildDesign(custom, { ...form, params: { "corner.c": { sweep: true, list: "6, 12" } }, seedStart: "1", seedCount: "2", durationS: "30" });
  assert.equal(built.ok, true, JSON.stringify(built.errors));
  assert.deepEqual(built.design.vary, [{ key: "corner.c", values: [6, 12] }]);
  assert.deepEqual(built.design.seeds, { start: 1, count: 2 });
  assert.equal(built.design.durationS, 30);
  assert.equal(built.runs, 4);
  const bad = buildDesign(custom, { ...form, durationS: "9000" });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.durationS, /1～3600/);
});

test("formFromDesign fills the form from a design, and buildDesign gives the design back", () => {
  const design = { target: { kind: "user-scenario", id: "crossing-demo" }, vary: [{ key: "corner.c", values: [6, 12] }, { key: "signal.c.green_s", values: [15, 25] }],
    seeds: { start: 1, count: 2 }, durationS: 60 };
  const form = formFromDesign(custom, design, { durationS: 300 });
  assert.equal(form.params["corner.c"].sweep, true);
  assert.equal(form.params["corner.c"].list, "6, 12");
  assert.equal(form.seedStart, "1");
  assert.equal(form.seedCount, "2");
  assert.equal(form.durationS, "60");
  const built = buildDesign(custom, form);
  assert.equal(built.ok, true, JSON.stringify(built.errors));
  assert.deepEqual(built.design.vary, design.vary);
  assert.equal(built.runs, 8);
  const fixed = formFromDesign(custom, { ...design, vary: [], fixed: { "corner.c": 8 } }, {});
  assert.equal(buildDesign(custom, fixed).design.fixed["corner.c"], 8);
});

test("the site experiment's map files are the ones kept under 進階", async () => {
  const { isFileParam } = await import("./experiment-design.js");
  const { listTargets } = await import("../../lab/targets.mjs");
  const site = listTargets().find(target => target.id === "package-site");
  assert.deepEqual(site.parameters.filter(isFileParam).map(param => param.key), ["osm", "sourceRecord", "crossSections", "verticalProfiles", "walkSource"]);
});
