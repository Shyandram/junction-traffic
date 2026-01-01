import assert from "node:assert/strict";
import test from "node:test";
import { CORE_CATALOG, findEntry } from "../catalog.mjs";
import { readFileSync } from "node:fs";
import { DEFAULTS, MAX_RUNS, UNSWEEPABLE, coreTarget, expandDesign, findTarget, labLimits, listPresets, listTargets, publicLimits, targetOfDesign } from "./targets.mjs";
import { compileRun, userScenarioTarget } from "./user-scenario.mjs";

const J = { kind: "sandbox", id: "junction" };

test("targets cover sandbox scenes and non-live core entries", () => {
  const targets = listTargets();
  assert.deepEqual(targets.filter(t => t.kind === "sandbox").map(t => t.id).sort(), ["crash", "junction", "narrow", "obstacle"]);
  assert.ok(!targets.some(t => ["report-tests", "stream-corridor-manifest"].includes(t.id) || findEntry(t.id)?.kind === "live"));
  assert.equal(findTarget("core", "report-capacity").seedKey, "seed");
  assert.equal(findTarget("core", "package-boundary").seedKey, null);
  assert.match(findTarget("core", "package-boundary").note, /種子/);
  assert.equal(findTarget("sandbox", "junction").parameters.find(p => p.key === "fidelity").type, "enum");
});

test("grid expands with the first varied key slowest, seeds as replicates, rerun last", async () => {
  const { points, runs } = await expandDesign({ target: J,
    vary: [{ key: "demandScale", values: [0.5, 1] }, { key: "fidelity", values: ["minimal", "detailed"] }],
    seeds: { start: 5, count: 3 }, reproCheck: true }, findTarget("sandbox", "junction"));
  assert.deepEqual(points.map(p => p.values), [{ demandScale: 0.5, fidelity: "minimal" }, { demandScale: 0.5, fidelity: "detailed" },
    { demandScale: 1, fidelity: "minimal" }, { demandScale: 1, fidelity: "detailed" }]);
  assert.equal(runs.length, 4 * 3 + 4);
  const p0 = runs.filter(r => r.design_point === 0);
  assert.deepEqual(p0.map(r => [r.replicate, r.rerun, r.seed]), [[0, 0, 5], [1, 0, 6], [2, 0, 7], [0, 1, 5]]);
  assert.equal(p0[0].parameters.seed, 5); assert.equal(p0[0].parameters.durationS, 300); // defaults filled
  assert.equal(runs[0].run_id, "r0000");
});

test("seed list and no-seed targets", async () => {
  const { runs } = await expandDesign({ target: { kind: "core", id: "report-capacity" }, seeds: { list: [3, 9] } }, findTarget("core", "report-capacity"));
  assert.deepEqual(runs.map(r => r.seed), [3, 9]);
  await assert.rejects(expandDesign({ target: { kind: "core", id: "package-boundary" }, seeds: { start: 1, count: 2 } },
    findTarget("core", "package-boundary")), e => e.status === 400 && /種子/.test(e.message));
});

test("rejects bad designs", async () => {
  const j = findTarget("sandbox", "junction"); const t = J;
  for (const bad of [
    { vary: [{ key: "nope", values: [1] }] },
    { vary: [{ key: "demandScale", values: [99] }] },                       // out of range
    { vary: [{ key: "fidelity", values: ["ultra"] }] },
    { fixed: { demandScale: 1 }, vary: [{ key: "demandScale", values: [1, 2] }] },
    { vary: [{ key: "seed", values: [1, 2] }], seeds: { start: 1, count: 2 } },
    { vary: [{ key: "demandScale", values: [] }] },
  ]) await assert.rejects(expandDesign({ target: t, ...bad }, j), e => e.status === 400, JSON.stringify(bad));
  // 50 × 21 points × 2 seeds = 2100 runs; each key stays within the 200-value limit
  const scales = Array.from({ length: 50 }, (_, i) => +(0.2 + i * 0.05).toFixed(2));
  const shares = Array.from({ length: 21 }, (_, i) => +(i * 0.03).toFixed(2));
  await assert.rejects(expandDesign({ target: t, vary: [{ key: "demandScale", values: scales }, { key: "motorcycleShare", values: shares }],
    seeds: { start: 1, count: 2 } }, j), e => e.status === 400 && /2100.*2000/.test(e.message));
});

test("constants", () => {
  assert.equal(MAX_RUNS, 2000);
  assert.deepEqual(UNSWEEPABLE, ["text", "manifest", "json-file", "osm-file", "coordinate", "site-data"]);
  assert.equal(DEFAULTS.concurrency, 1); // single core, sequential (user decision 2026-12-07)
  assert.deepEqual({ ...DEFAULTS, concurrency: 0 }, { concurrency: 0, timeoutS: 600, durationS: 300, keepReplays: false, reproCheck: false });
});

test("core targets: metric sources, notes, fixed parameters", () => {
  assert.deepEqual(findTarget("core", "report-capacity").metricSources, ["result-json", "stdout-json"]);
  assert.deepEqual(findTarget("core", "stream-capacity").metricSources, ["result-json", "replay"]);
  assert.equal(findTarget("core", "report-capacity").note, null);
  assert.deepEqual(findTarget("core", "package-boundary").metricSources, ["result-json", "replay", "stdout-json", "export-json"]);
  assert.equal(findTarget("core", "package-boundary").note, "沒有種子選項，無法估計隨機變異；可勾選重現檢查確認結果可重現。");
  assert.equal(findTarget("core", "package-site").parameters.find(p => p.key === "site").type, "fixed");
  assert.equal(findTarget("core", "package-site").parameters.find(p => p.key === "site").sweepable, false);
  assert.equal(findTarget("core", "package-site").seedKey, "seed");
  assert.equal(findTarget("core", "live-capacity"), null);
  assert.equal(findTarget("sandbox", "nope"), null);
  assert.equal(findTarget("bogus", "junction"), null);
  assert.equal(coreTarget(findEntry("report-tests")), null);
  assert.equal(coreTarget(findEntry("stream-corridor-manifest")), null);
  assert.equal(coreTarget(findEntry("live-capacity")), null);
});

test("an entry with a resultSchema lists result-json first", () => {
  const stub = { ...findEntry("report-capacity"), resultSchema: "junction-result-v1" };
  assert.deepEqual(coreTarget(stub).metricSources, ["result-json", "stdout-json"]);
  const pkg = { ...findEntry("package-boundary"), resultSchema: "junction-result-v1" };
  assert.deepEqual(coreTarget(pkg).metricSources, ["result-json", "replay", "stdout-json", "export-json"]);
});

test("every non-live core entry is a target unless it needs an unsweepable value", () => {
  const ids = new Set(listTargets().filter(t => t.kind === "core").map(t => t.id));
  for (const e of CORE_CATALOG.filter(e => e.kind !== "live" && e.script)) {
    assert.equal(ids.has(e.id), e.id !== "stream-corridor-manifest", e.id);
  }
});

test("core runs fill catalog defaults and use the seed", async () => {
  const target = findTarget("core", "report-capacity");
  const id = { kind: "core", id: "report-capacity" };
  const noSeeds = await expandDesign({ target: id }, target);
  assert.equal(noSeeds.runs.length, 1);
  assert.deepEqual(noSeeds.runs[0].parameters, { seed: 42 });
  assert.equal(noSeeds.runs[0].seed, 42);
  const fixed = await expandDesign({ target: id, fixed: { seed: 8 } }, target);
  assert.equal(fixed.runs[0].seed, 8);
  const swept = await expandDesign({ target: id, seeds: { start: 1, count: 2 } }, target);
  assert.deepEqual(swept.runs.map(r => r.parameters.seed), [1, 2]);
  const plain = await expandDesign({ target: { kind: "core", id: "package-boundary" } }, findTarget("core", "package-boundary"));
  assert.equal(plain.runs[0].seed, null);
  assert.equal(plain.runs[0].replicate, 0);
});

test("catalog validation applies to core design points", async () => {
  const target = findTarget("core", "package-roadside");
  const id = { kind: "core", id: "package-roadside" };
  await assert.rejects(expandDesign({ target: id, vary: [{ key: "case", values: ["nope"] }] }, target), e => e.status === 400);
  const ok = await expandDesign({ target: id, vary: [{ key: "case", values: ["illegal-stop", "curb-parking"] }] }, target);
  assert.deepEqual(ok.runs.map(r => r.parameters.case), ["illegal-stop", "curb-parking"]);
  // buildArgs rejects an unparseable fixed coordinate, and an unsweepable key cannot be varied.
  const site = findTarget("core", "package-site");
  const siteId = { kind: "core", id: "package-site" };
  await assert.rejects(expandDesign({ target: siteId, fixed: { site: "not a place" } }, site), e => e.status === 400);
  await assert.rejects(expandDesign({ target: siteId, vary: [{ key: "site", values: ["25,121"] }] }, site), e => e.status === 400 && /固定/.test(e.message));
});

test("sandbox run parameters mirror settingsFor plus seed and durationS", async () => {
  const { runs, settings } = await expandDesign({ target: { kind: "sandbox", id: "narrow" }, durationS: 60 }, findTarget("sandbox", "narrow"));
  const p = runs[0].parameters;
  assert.equal(p.motorcycleShare, 0.25);       // scenario default override
  assert.equal(p.roadWidth, 4.6);               // scenario setting
  assert.equal(p.seed, 7); assert.equal(p.durationS, 60);
  assert.equal(runs[0].seed, 7);
  assert.deepEqual(settings, { concurrency: 1, timeoutS: 600, keepReplays: false, reproCheck: false, durationS: 60 });
  assert.equal(findTarget("sandbox", "narrow").parameters.find(q => q.key === "motorcycleShare").default, 0.25);
});

test("run settings are validated and defaulted", async () => {
  const j = findTarget("sandbox", "junction");
  const many = Array.from({ length: 201 }, (_, i) => 0.2 + i * 0.01);
  for (const bad of [{ concurrency: 0 }, { concurrency: 2 }, { concurrency: 17 }, { concurrency: 1.5 }, { timeoutS: 5 }, { timeoutS: 8000 },
    { durationS: 5 }, { durationS: 4000 }, { keepReplays: "yes" }, { reproCheck: 1 }, { target: { kind: "sandbox", id: "narrow" } }, { target: undefined },
    { seeds: { start: 1, count: 0 } }, { seeds: { start: 1, count: 201 } }, { seeds: { list: [] } }, { seeds: { list: [1, 1] } }, { seeds: { list: [1.5] } },
    { seeds: { start: 4294967295, count: 2 } }, { fixed: { seed: 3 }, seeds: { start: 1, count: 2 } }, { fixed: { durationS: 60 } },
    { vary: [{ key: "demandScale", values: [1, 1] }] }, { vary: [{ key: "demandScale", values: [1] }, { key: "demandScale", values: [2] }] },
    { fixed: { physics: "none" } }, { fixed: { demandScale: "abc" } }, { fixed: { demandScale: true } }, { vary: [{ key: "demandScale", values: many }] }]) {
    await assert.rejects(expandDesign({ target: J, ...bad }, j), e => e.status === 400 && e.message.length > 0, JSON.stringify(bad));
  }
  // Only JUNCTION_LAB_MAX_CONCURRENCY raises the limit (other machines).
  const ok = await expandDesign({ target: J, concurrency: 3, timeoutS: 30, keepReplays: true, reproCheck: true }, j,
    { env: { JUNCTION_LAB_MAX_CONCURRENCY: "4" } });
  assert.deepEqual(ok.settings, { concurrency: 3, timeoutS: 30, keepReplays: true, reproCheck: true, durationS: 300 });
  assert.equal(ok.runs.length, 2);
  assert.deepEqual(ok.runs.map(r => [r.replicate, r.rerun]), [[0, 0], [0, 1]]);
  assert.deepEqual(ok.runs[1].parameters, ok.runs[0].parameters);
});

test("numeric strings are normalised to numbers in points and parameters", async () => {
  const { points, runs } = await expandDesign({ target: J, fixed: { clearTime: "30" }, vary: [{ key: "demandScale", values: ["0.5"] }] },
    findTarget("sandbox", "junction"));
  assert.deepEqual(points[0].values, { demandScale: 0.5 });
  assert.equal(runs[0].parameters.clearTime, 30);
});

test("the run limit is checked before the grid is expanded", async () => {
  const j = findTarget("sandbox", "junction");
  const a = Array.from({ length: 200 }, (_, i) => +(0.2 + i * 0.01).toFixed(2));
  const b = Array.from({ length: 200 }, (_, i) => +(i * 0.01).toFixed(2));
  await assert.rejects(expandDesign({ target: J, vary: [{ key: "demandScale", values: a }, { key: "pedestrianScale", values: b }] }, j),
    e => e.status === 400 && /共 40000 次執行，超過上限 2000/.test(e.message));
});

test("concurrency is 1 by default and capped by JUNCTION_LAB_MAX_CONCURRENCY only", async () => {
  const j = findTarget("sandbox", "junction");
  const one = await expandDesign({ target: J }, j, { env: {} });
  assert.equal(one.settings.concurrency, 1);
  await assert.rejects(expandDesign({ target: J, concurrency: 2 }, j, { env: {} }),
    e => e.status === 400 && /1/.test(e.message) && /JUNCTION_LAB_MAX_CONCURRENCY/.test(e.message));
  await assert.rejects(expandDesign({ target: J, concurrency: 3 }, j, { env: { JUNCTION_LAB_MAX_CONCURRENCY: "2" } }), e => e.status === 400);
  assert.equal((await expandDesign({ target: J, concurrency: 2 }, j, { env: { JUNCTION_LAB_MAX_CONCURRENCY: "2" } })).settings.concurrency, 2);
  // A nonsense variable never lifts the limit above 1.
  for (const value of ["0", "-3", "abc", "", "1.5"]) assert.equal(labLimits({ JUNCTION_LAB_MAX_CONCURRENCY: value }).maxConcurrency, 1, value);
  assert.equal(labLimits({ JUNCTION_LAB_MAX_CONCURRENCY: "99" }).maxConcurrency, 16);
});

test("labLimits reads the wrapper and the cooldown", () => {
  assert.deepEqual(labLimits({}), { maxConcurrency: 1, wrapper: null, wrapperAbortCode: 4, cooldownS: 0 });
  assert.deepEqual(labLimits({ JUNCTION_LAB_WRAPPER: "  thermal-run 12 82 out --  ", JUNCTION_LAB_COOLDOWN_S: "2.5" }),
    { maxConcurrency: 1, wrapper: ["thermal-run", "12", "82", "out", "--"], wrapperAbortCode: 4, cooldownS: 2.5 });
  assert.equal(labLimits({ JUNCTION_LAB_WRAPPER_ABORT_CODE: "7" }).wrapperAbortCode, 7);
  for (const value of ["0", "256", "x", ""]) assert.equal(labLimits({ JUNCTION_LAB_WRAPPER_ABORT_CODE: value }).wrapperAbortCode, 4, value);
  assert.deepEqual(labLimits({ JUNCTION_LAB_WRAPPER: '["/opt/my wrap/run","--x"]' }).wrapper, ["/opt/my wrap/run", "--x"]);
  assert.equal(labLimits({ JUNCTION_LAB_WRAPPER: "   " }).wrapper, null);
  for (const value of ["-1", "abc", "", "Infinity", "4000"]) assert.equal(labLimits({ JUNCTION_LAB_COOLDOWN_S: value }).cooldownS, 0, value);
});

test("publicLimits tells the browser the limit and whether a wrapper is used, not the command", () => {
  assert.deepEqual(publicLimits({}), { maxConcurrency: 1, wrapped: false, cooldownS: 0 });
  assert.deepEqual(publicLimits({ JUNCTION_LAB_WRAPPER: "secret-path/run --", JUNCTION_LAB_MAX_CONCURRENCY: "3" }),
    { maxConcurrency: 3, wrapped: true, cooldownS: 0 });
  assert.equal(publicLimits({ JUNCTION_LAB_WRAPPER: "[bad" }).wrapped, false);
});

test("the control design point must be an index of the grid", async () => {
  const j = findTarget("sandbox", "junction");
  const vary = [{ key: "demandScale", values: [0.5, 1, 1.5] }];
  assert.equal((await expandDesign({ target: J, vary, baseline: 2 }, j)).points.length, 3);
  assert.equal((await expandDesign({ target: J, vary }, j)).points.length, 3); // optional
  for (const baseline of [3, -1, 0.5, "x"]) {
    await assert.rejects(expandDesign({ target: J, vary, baseline }, j), e => e.status === 400 && /基準/.test(e.message), String(baseline));
  }
  await assert.rejects(expandDesign({ target: J, baseline: 1 }, j), e => e.status === 400); // one point: only index 0
});

// --- preset experiment groups (UI-1 task 6) ----------------------------------------------------------------------------

test("presets group the mechanics, weather and sensing cases, and every member is a real target that expands", async () => {
  const presets = listPresets();
  assert.deepEqual(presets.map(p => p.id), ["mechanics", "weather", "sensing"]);
  for (const preset of presets) {
    assert.ok(preset.label && preset.description, preset.id);
    assert.ok(preset.targets.length >= 3, `${preset.id}: ${preset.targets.length}`);
    assert.equal(new Set(preset.targets.map(t => t.id)).size, preset.targets.length, `${preset.id} lists a target twice`);
    for (const { kind, id } of preset.targets) {
      const target = findTarget(kind, id);
      assert.ok(target, `${preset.id}: ${kind}:${id} is not an experiment target`);
      // The preset is only a grouping with the target's own defaults, so the empty design must expand.
      const { runs, points } = await expandDesign({ target: { kind, id } }, target, { env: {} });
      assert.equal(points.length, 1, `${kind}:${id}`);
      assert.ok(runs.length >= 1, `${kind}:${id}`);
    }
  }
});

test("the presets hold the cases the catalog names for them", () => {
  const ids = name => listPresets().find(p => p.id === name).targets.map(t => t.id);
  assert.ok(ids("mechanics").includes("package-moving-crash") && ids("mechanics").includes("package-pedestrian-kinematics"));
  assert.ok(ids("mechanics").includes("package-tyre-driven-shoulder-return") && ids("mechanics").includes("stream-impact"));
  assert.ok(ids("weather").includes("package-mounted-fog") && ids("weather").includes("report-weather"));
  assert.ok(ids("sensing").includes("package-mounted-shelter") && ids("sensing").includes("package-median-visibility"));
  // Not a catalogue dump: the junction sandbox and the freeway cases are in no preset.
  for (const preset of listPresets()) assert.ok(!preset.targets.some(t => t.kind === "sandbox"), preset.id);
});


// --- custom scenarios (UI-5 task 1) ------------------------------------------------------------------------------------

const crossing = JSON.parse(readFileSync(new URL("../builder/fixtures/crossing.scenario.json", import.meta.url), "utf8"));
const custom = (extra = {}) => ({ target: { kind: "user-scenario", id: "crossing-demo" }, scenario: crossing, ...extra });

test("a custom-scenario design expands like any other: grid, seeds as replicates, defaults written into every run", async () => {
  const design = custom({ vary: [{ key: "corner.c", values: [6, 12] }, { key: "signal.c.green_s", values: [15, 25] }], seeds: { start: 1, count: 2 }, durationS: 20 });
  const target = targetOfDesign(design);
  assert.equal(target.kind, "user-scenario");
  const { points, runs, settings } = await expandDesign(design, target, { env: {} });
  assert.equal(points.length, 4);
  assert.equal(runs.length, 8);
  assert.equal(settings.durationS, 20);
  assert.deepEqual(runs.slice(0, 2).map(run => [run.design_point, run.replicate, run.seed]), [[0, 0, 1], [0, 1, 2]]);
  assert.equal(runs[0].parameters["corner.c"], 6);
  assert.equal(runs[0].parameters["signal.c.yellow_s"], 3);   // a default, written out
  assert.equal(runs[0].parameters.seed, 1);
  assert.equal(runs[0].parameters.durationS, 20);
});

test("without durationS the run length is the scenario's; the design point hashes differ and repeat", async () => {
  const design = custom({ vary: [{ key: "corner.c", values: [6, 12] }] });
  const target = targetOfDesign(design);
  const { runs, settings } = await expandDesign(design, target, { env: {} });
  assert.equal(settings.durationS, 120);
  const hash = run => compileRun(target, run.parameters).package_sha256;
  const first = runs.filter(run => run.design_point === 0)[0];
  const second = runs.filter(run => run.design_point === 1)[0];
  assert.notEqual(hash(first), hash(second));
  assert.equal(hash(first), hash(first));
  // the seed (default 7 here) is part of the package: another seed, another arrivals file
  assert.notEqual(hash(first), compileRun(target, { ...first.parameters, seed: 8 }).package_sha256);
});

test("a design point the compiler blocks is refused when the design is expanded", async () => {
  const design = custom({ vary: [{ key: "lanes.rn.backward", values: [1, 0] }, { key: "lanes.rn.forward", values: [0] }] });
  await assert.rejects(expandDesign(design, targetOfDesign(design), { env: {} }), error => error.status === 400 && /編譯不過/.test(error.message));
  const bad = custom({ vary: [{ key: "flow.from-w", values: [1, 30] }] });
  await assert.rejects(expandDesign(bad, targetOfDesign(bad), { env: {} }), error => error.status === 400);
});

test("duration is a field of the design, not a swept value, and is range-checked", async () => {
  const target = userScenarioTarget(crossing);
  await assert.rejects(expandDesign(custom({ vary: [{ key: "durationS", values: [10, 20] }] }), target, { env: {} }), /durationS/);
  await assert.rejects(expandDesign(custom({ durationS: 5000 }), target, { env: {} }), error => error.status === 400);
  await assert.rejects(expandDesign(custom({ fixed: { seed: 3 }, seeds: { start: 1, count: 2 } }), target, { env: {} }), error => error.status === 400);
});

test("targetOfDesign: a custom design without its scenario has no target, catalog designs resolve by id", () => {
  assert.equal(targetOfDesign({ target: { kind: "user-scenario", id: "x" } }), null);
  assert.equal(targetOfDesign({ target: J }).id, "junction");
  assert.throws(() => targetOfDesign({ target: { kind: "user-scenario", id: "x" }, scenario: { format: "nope" } }), error => error.status === 400);
});
