// G32 phase A Tasks 8 & 18: lock A (layer 1 tolerances), lock B (NGSIM detector, comparison, thresholds, import closure),
// and lock C (cells, baseline grid, acceptance rows, figure records, verdicts). No data is read.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildAcceptance, importClosure, loadLocked, lockPart, LOCKS, NORMAL_Z_05, PARAMS } from "./g32/acceptance.mjs";
import { loadCells, VERDICTS } from "./g32/cells.mjs";
import { DEFAULT_LOCKS, lockOrder } from "./g32/neutrality.mjs";
import { appendByte, prependLine, setJson, sha256File, tmp, withCopy, write } from "./g32/test-helpers.mjs";
import { DEFAULT_MIN_SAMPLES_BAND, HARD_BOUND_ABS_TOL } from "./g32/verdicts.mjs";

const REPO = join(import.meta.dirname, "..");
const LOCK_A = "research/g32/layer1.lock.json", LOCK_B = "research/g32/ngsim.lock.json", LOCK_C = "research/g32/acceptance.lock.json";
const lockB = () => JSON.parse(readFileSync(join(REPO, LOCK_B), "utf8"));
const lockC = () => JSON.parse(readFileSync(join(REPO, LOCK_C), "utf8"));
const LOCKED_FILES_B = [PARAMS, LOCK_B, ...Object.keys(lockB().code_files)];
const lockedFilesC = () => {
  const c = lockC();
  return [PARAMS, LOCK_C, "research/g32/acceptance.json", "research/g32/cells.json", ...Object.keys(c.figure_files), ...Object.keys(c.code_files)];
};
const at = (root, lock) => ({ root, paramsPath: join(root, PARAMS), lockPath: join(root, lock) });
const PINNED_ACCEPTANCE_SHA256 = "25a1fd0b41e8f69b6486b893d70171c47154b9d431d0297d7dbd7eeb9cc0edb0";

function withFigure(fileName, patch) {
  const dir = tmp({});
  const figDir = join(dir, "figures");
  mkdirSync(figDir, { recursive: true });
  for (const name of ["markkula2016-fig10.json", "olleja2025.json"]) {
    const rec = JSON.parse(readFileSync(join(REPO, "research/g32/figures", name), "utf8"));
    const next = name === fileName ? { ...rec, ...patch } : rec;
    writeFileSync(join(figDir, name), `${JSON.stringify(next, null, 2)}\n`);
  }
  return { figuresDir: figDir };
}

test("g32 importClosure follows relative imports transitively and ignores node: and bare imports", () => {
  const root = tmp({ "a.mjs": 'import "./b.mjs"; import fs from "node:fs"; import x from "some-package";', "b.mjs": 'export * from "./c.mjs";', "c.mjs": "export const x = 1;", "d.mjs": "" });
  assert.deepEqual(importClosure(["a.mjs"], root), ["a.mjs", "b.mjs", "c.mjs"]);
  assert.throws(() => importClosure(["e.mjs"], tmp({ "e.mjs": 'import "./missing.mjs";' })), /missing/);
});
test("g32 importClosure sees dynamic and multi-line imports, and ignores comments", () => {
  const root = tmp({
    "sub/a.mjs": 'import {\n  one,\n  two,\n} from "../b.mjs";\nconst m = await import("./c.js");\n// import "./comment.mjs";\n/* export * from "./block.mjs"; */',
    "b.mjs": "export const one = 1, two = 2;", "sub/c.js": "export {};",
  });
  assert.deepEqual(importClosure(["sub/a.mjs"], root), ["b.mjs", "sub/a.mjs", "sub/c.js"]);
  assert.deepEqual(importClosure(["sub/a.mjs", "b.mjs"], root), ["b.mjs", "sub/a.mjs", "sub/c.js"]);   // a file reached twice counts once
  assert.throws(() => importClosure(["x.mjs"], tmp({ "x.mjs": 'export { y } from "./gone.mjs";' })), /gone\.mjs/);
});
test("g32 importClosure fails closed on every import form it cannot follow, naming the file", () => {
  const bad = {
    "dynamic with a variable": "const p = './b.mjs'; await import(p);",
    "dynamic with a concatenation": 'await import("./" + "b.mjs");',
    "dynamic with a template": "await import(`./b.mjs`);",
    "dynamic with a second argument": 'await import("./b.mjs", { with: { type: "json" } });',
    "import.meta.resolve": 'const u = import.meta.resolve("./b.mjs");',
    "JSON import with attributes": 'import d from "./d.json" with { type: "json" };',
    "JSON import with assert": 'import d from "./d.json" assert { type: "json" };',
    "JSON dynamic import": 'await import("./d.json");',
    "a relative query import": 'import "./b.mjs?x=1";',
    "require": 'const r = require("./b.mjs");',
    "createRequire": 'import { createRequire } from "node:module"; const r = createRequire(import.meta.url);',
    "new Worker": 'new Worker(new URL("./b.mjs", import.meta.url));',
    "a template expression with a dynamic import of a variable": "const s = `${await import(p)}`;",
    "an unterminated string": 'const s = "abc;',
  };
  for (const [name, src] of Object.entries(bad)) {
    const root = tmp({ "a.mjs": src, "b.mjs": "export {};", "d.json": "{}" });
    assert.throws(() => importClosure(["a.mjs"], root), /importClosure: .*a\.mjs/, name);
  }
});
test("g32 importClosure follows a string-named binding and an import after a regex, a string or a template that contains comment openers", () => {
  const root = tmp({
    "a.mjs": 'import { "a-b" as ab } from "./b.mjs";\nimport "./c.mjs";',
    "b.mjs": [
      'const r1 = /\\/*/;', 'const r2 = /a\\/\\//g;', 'const r3 = /"[/]"/;', 'const u = "http://x.y/*";', 'const t = `// ${1 / 2} /*`;', "const q = (3) / 2 / 1;",
      'const s = "import \\"./nope.mjs\\"";', 'const w = \'import "./nope2.mjs"\';', '// import "./nope3.mjs";', "export { r1, r2, r3, u, t, q, s, w };", 'import "./d.mjs";',
    ].join("\n"),
    "c.mjs": "export {};", "d.mjs": "export {};",
  });
  assert.deepEqual(importClosure(["a.mjs"], root), ["a.mjs", "b.mjs", "c.mjs", "d.mjs"]);
  assert.deepEqual(importClosure(["b.mjs"], root), ["b.mjs", "d.mjs"]);
  const plain = tmp({ "a.mjs": 'const x = import.meta.dirname; const y = obj.import("./nope.mjs"); await import("node:fs");' });
  assert.deepEqual(importClosure(["a.mjs"], plain), ["a.mjs"]);   // import.meta.dirname, a method called import and a node: dynamic import are not closure members
});
test("g32 importClosure handles a cycle", () => {
  const root = tmp({ "a.mjs": 'import "./b.mjs";', "b.mjs": 'import "./a.mjs";' });
  assert.deepEqual(importClosure(["a.mjs"], root), ["a.mjs", "b.mjs"]);
});
test("g32 importClosure stop option: a stopped file is neither followed nor included, even when it uses a form that cannot be followed", () => {
  const root = tmp({ "a.mjs": 'import "./sut.mjs"; import "./b.mjs";', "b.mjs": 'import "./deep/c.mjs";', "deep/c.mjs": "export const c = 1;",
    "sut.mjs": 'import { createRequire } from "node:module"; import "./sut-dep.mjs"; export const r = createRequire(import.meta.url);', "sut-dep.mjs": 'import "./missing.mjs";' });
  assert.throws(() => importClosure(["a.mjs"], root), /sut\.mjs/);                                                  // default: no boundary, fails closed
  assert.deepEqual(importClosure(["a.mjs"], root, { stop: (f) => f === "sut.mjs" }), ["a.mjs", "b.mjs", "deep/c.mjs"]);   // sut.mjs and its imports are not read
  assert.deepEqual(importClosure(["a.mjs"], root, { stop: (f) => f !== "a.mjs" && f !== "b.mjs" }), ["a.mjs", "b.mjs"]);   // everything else is a boundary: deep/c.mjs is cut too
  assert.throws(() => importClosure(["x.mjs"], tmp({ "x.mjs": 'import "./gone.mjs";' }), { stop: (f) => f !== "x.mjs" }), /gone\.mjs/);   // a missing import throws before stop is asked
});
test("g32 lock B covers the transitive import closure of the detector, quality and compare modules", () => {
  const lock = lockB();
  for (const f of ["research/g32/ngsim-detector.mjs", "research/g32/ngsim-quality.mjs", "research/g32/ngsim-compare.mjs", "research/g32/smooth.mjs"]) assert.ok(lock.code_files[f], f);
  assert.ok(!Object.keys(lock.code_files).some((f) => f.startsWith("parity/")));
  assert.deepEqual(Object.keys(lock.code_files).sort(), importClosure(LOCKS.B.code, REPO));
});
test("g32 lock A and lock B verify", () => {
  assert.equal(loadLocked("A").speeds_mps.car, 22.2222);
  assert.equal(loadLocked("B").compare.bootstrap.seed, 42);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(REPO, LOCK_A), "utf8"))).sort(), ["params_sha256", "part", "version"]);
  assert.deepEqual(Object.keys(lockB()).sort(), ["code_files", "params_sha256", "part", "version"]);
});
test("g32 a changed byte in a locked code file, in the params section, or a new import into the closure throws and names it", () => {
  for (const target of ["research/g32/ngsim-detector.mjs", "research/g32/smooth.mjs"]) {
    const root = withCopy(LOCKED_FILES_B, (r) => appendByte(r, target));
    assert.throws(() => loadLocked("B", at(root, LOCK_B)), new RegExp(`lock B is not locked: ${target.replace(/[./]/g, "\\$&")} differs from research/g32/ngsim\\.lock\\.json`));
  }
  const rootP = withCopy(LOCKED_FILES_B, (r) => setJson(r, PARAMS, (p) => { p.ngsim.cut_in.no_other_lane_change_window_s = 4; }));
  assert.throws(() => loadLocked("B", at(rootP, LOCK_B)), /lock B is not locked: params/);
  // a new import into the closure: the compare module's bytes change too, and the added file is named
  const rootI = withCopy(LOCKED_FILES_B, (r) => { prependLine(r, "research/g32/ngsim-compare.mjs", 'import "./extra.mjs";'); write(r, "research/g32/extra.mjs", ""); });
  assert.throws(() => loadLocked("B", at(rootI, LOCK_B)), /ngsim-compare\.mjs/);
  // the same new file imported by a file whose lock entry was rewritten to match: only the closure differs
  const rootC = withCopy(LOCKED_FILES_B, (r) => {
    prependLine(r, "research/g32/ngsim-compare.mjs", 'import "./extra.mjs";'); write(r, "research/g32/extra.mjs", "");
    const lock = JSON.parse(readFileSync(join(r, LOCK_B), "utf8"));
    lock.code_files["research/g32/ngsim-compare.mjs"] = lockPartHash(join(r, "research/g32/ngsim-compare.mjs"));
    writeFileSync(join(r, LOCK_B), JSON.stringify(lock));
  });
  assert.throws(() => loadLocked("B", at(rootC, LOCK_B)), /lock B is not locked: closure .*added: research\/g32\/extra\.mjs/);
  // a file removed from the closure (listed in the lock, no longer imported)
  const rootR = withCopy([...LOCKED_FILES_B, "research/g32/measure.mjs"], (r) => {
    const lock = JSON.parse(readFileSync(join(r, LOCK_B), "utf8"));
    lock.code_files["research/g32/measure.mjs"] = lockPartHash(join(r, "research/g32/measure.mjs"));
    writeFileSync(join(r, LOCK_B), JSON.stringify(lock));
  });
  assert.throws(() => loadLocked("B", at(rootR, LOCK_B)), /closure .*removed: research\/g32\/measure\.mjs/);
  // a locked file that is missing
  const rootM = withCopy(LOCKED_FILES_B, (r) => writeFileSync(join(r, "research/g32/smooth.mjs"), ""));
  assert.throws(() => loadLocked("B", at(rootM, LOCK_B)), /smooth\.mjs/);
});
const lockPartHash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

test("g32 a changed layer1 value throws for lock A; a changed ngsim value does not", () => {
  const root = withCopy([PARAMS, LOCK_A], (r) => setJson(r, PARAMS, (p) => { p.layer1.circle.yaw_gain_rel_tol = 0.5; }));
  assert.throws(() => loadLocked("A", at(root, LOCK_A)), /lock A is not locked: params/);
  const other = withCopy([PARAMS, LOCK_A], (r) => setJson(r, PARAMS, (p) => { p.ngsim.cut_in.no_other_lane_change_window_s = 4; p.baseline_grid.corridor_length_m = 1; }));
  assert.equal(loadLocked("A", at(other, LOCK_A)).circle.yaw_gain_rel_tol, 0.05);   // lock A governs only the layer1 section
});
test("g32 an unknown part throws", () => {
  assert.throws(() => loadLocked("D"), /does not exist/);
  assert.throws(() => lockPart("D"), /does not exist/);
});
test("g32 lockPart refuses to overwrite an existing lock", () => assert.throws(() => lockPart("A"), /already exists/));
test("g32 lockPart writes the keys on a copy, refuses a second write, and loadLocked accepts the result", () => {
  const root = withCopy([PARAMS, ...Object.keys(lockB().code_files)]);
  const a = lockPart("A", at(root, LOCK_A)), b = lockPart("B", at(root, LOCK_B));
  assert.deepEqual(Object.keys(a).sort(), ["params_sha256", "part", "version"]);
  assert.deepEqual(Object.keys(b.code_files), Object.keys(lockB().code_files).sort());
  assert.deepEqual(a, JSON.parse(readFileSync(join(REPO, LOCK_A), "utf8")));   // same bytes in, same lock out
  assert.deepEqual(b, lockB());
  assert.throws(() => lockPart("B", at(root, LOCK_B)), /already exists/);
  assert.equal(loadLocked("B", at(root, LOCK_B)).compare.bootstrap.seed, 42);
});
test("g32 the CLI verifies all three locks, prints the lock keys, and refuses a second lock", () => {
  const run = (...args) => spawnSync(process.execPath, [join(REPO, "research/g32/acceptance.mjs"), ...args], { cwd: REPO, encoding: "utf8" });
  for (const part of ["A", "B", "C"]) {
    const r = run("verify", part);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).part, part);
  }
  assert.ok(Object.keys(JSON.parse(run("verify", "B").stdout).code_files).includes("research/g32/smooth.mjs"));
  assert.ok(Object.keys(JSON.parse(run("verify", "C").stdout).code_files).includes("research/g32/verdicts.mjs"));
  const again = run("lock", "A");
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already exists/);
  assert.equal(run("verify").status, 2);
});
test("g32 the layer1 params carry a basis for every assumed value and no value comes from a model run", () => {
  const l = loadLocked("A");
  assert.ok(l.circle.yaw_gain_rel_tol === 0.05 && l.step_steer.overshoot_abs_tol === 0.05);
  assert.equal(l.step_steer.response_time_abs_tol.kind, "known_lags");
  assert.ok(l.basis && l.fmvss126.bos_rule);
  assert.deepEqual(l.na_types, ["motorcycle", "bicycle"]);
  assert.deepEqual(l.speeds_mps, { car: 22.2222, van: 22.2222, bus: 16.6667, truck: 16.6667 });
  for (const key of Object.keys(l).filter((k) => k !== "basis")) {
    assert.ok(Object.keys(l.basis).some((b) => b === key || b.startsWith(`${key}.`)), `basis for ${key}`);
  }
  for (const text of Object.values(l.basis)) assert.match(text, /^(cited|assumed)/);
  const params = JSON.parse(readFileSync(join(REPO, PARAMS), "utf8"));
  for (const section of ["baseline_grid", "extraction"]) {
    assert.ok(params[section].basis && Object.keys(params[section].basis).length > 0, section);
    for (const key of Object.keys(params[section]).filter((k) => k !== "basis")) assert.ok(Object.keys(params[section].basis).some((b) => b === key || b.startsWith(`${key}.`)), `${section} basis for ${key}`);
  }
  assert.equal(params.baseline_grid.step_ns, 100000000);
  assert.deepEqual(params.baseline_grid.e3.zone_start_before_obstruction_m, [20, 40, 80]);
  assert.equal(params.extraction.reading_error_px, 2);
});
test("g32 all three lock files are committed files of the repository", () => {
  assert.ok(existsSync(join(REPO, LOCK_A)) && existsSync(join(REPO, LOCK_B)) && existsSync(join(REPO, LOCK_C)));
});
test("g32 buildAcceptance: one row per measure of every active and pending cell, E4 rows carry the Markkula threshold, none pending_extraction", () => {
  const a = buildAcceptance(), cells = loadCells();
  assert.equal(a.schema, "g32-acceptance-v1");
  assert.equal(a.status, "locked");
  const baseExpected = cells.filter((c) => c.status === "active" || c.status === "pending_dependency").flatMap((c) => c.measures.map((m) => `${c.id}#${m.quantity}`));
  const e2Added = ["E2.ego.same_lane_rear", "E2.nb_side.same_lane_rear"].flatMap((id) => [`${id}#ldbo_m`, `${id}#ldbo_fraction_before_crossing`]);
  assert.deepEqual(a.rows.map((r) => r.id).sort(), [...baseExpected, ...e2Added].sort());

  // Markkula Fig. 10 per-stratum P5-P95 (G32A-31): normal for eyes-on, log-normal of ln x for eyes-off
  const e4 = a.rows.find((r) => r.id === "E4.nb_front.same_lane_rear#brake_onset_vs_urgency");
  assert.equal(e4.cell_status, "pending_dependency");
  assert.equal(e4.verdict, "range_band");
  assert.equal(e4.threshold.kind, "band");
  assert.equal(e4.threshold.figure, "markkula2016-fig10");
  assert.equal(e4.threshold.z_05, NORMAL_Z_05);
  assert.equal(e4.min_samples, DEFAULT_MIN_SAMPLES_BAND);
  assert.match(e4.rule, /z0\.05 = -1\.6448536269514722/);
  const { car_eyes_on_threat: onCar, car_eyes_off_threat: offCar, truck_bus_eyes_on_threat: onTB, truck_bus_eyes_off_threat: offTB } = e4.threshold.strata;
  assert.equal(onCar.distribution, "normal");
  assert.ok(Math.abs(onCar.p5 - (0.22 + NORMAL_Z_05 * 0.29)) < 1e-12);
  assert.ok(Math.abs(onCar.p95 - (0.22 - NORMAL_Z_05 * 0.29)) < 1e-12);
  assert.ok(Math.abs(onCar.tolerance - (0.005 + Math.abs(NORMAL_Z_05) * 0.005)) < 1e-12);
  assert.equal(offCar.distribution, "lognormal_of_ln_x");
  assert.ok(Math.abs(offCar.p5 - Math.exp(-1.4 + NORMAL_Z_05 * 0.71)) < 1e-12);
  assert.ok(Math.abs(offCar.p95 - Math.exp(-1.4 - NORMAL_Z_05 * 0.71)) < 1e-12);
  assert.ok(onTB.low < onTB.p5 && onTB.high > onTB.p95);
  assert.ok(offTB.low < offTB.p5 && offTB.high > offTB.p95);

  const e4Decel = a.rows.find((r) => r.id === "E4.nb_front.same_lane_rear#decel_vs_capability");
  assert.equal(e4Decel.threshold.kind, "upper");
  assert.equal(e4Decel.threshold.abs_tol, HARD_BOUND_ABS_TOL);
  const e4Jerk = a.rows.find((r) => r.id === "E4.nb_front.same_lane_rear#jerk_vs_own_trait");
  assert.deepEqual(e4Jerk.threshold, { kind: "per_vehicle_trait", depends_on: ["R4", "D54"], abs_tol: HARD_BOUND_ABS_TOL });
  assert.ok(!JSON.stringify(a).includes("pending_extraction"));
  assert.ok(a.rows.every((r) => r.depends_on.length > 0 && VERDICTS.includes(r.verdict)));
});
test("g32 counts_in_overall: hard_bound, range_band and band_median count, implementation_check and record_only do not", () => {
  const a = buildAcceptance();
  for (const r of a.rows) {
    assert.equal(r.counts_in_overall, ["hard_bound", "range_band", "band_median"].includes(r.verdict) && r.cell_status === "active", r.id);
    assert.equal(r.counts_in_external, r.verdict === "external_check" && r.cell_status === "active", r.id);
  }
  const counting = a.rows.filter((r) => r.counts_in_overall).map((r) => r.id).sort();
  assert.deepEqual(counting, [
    "E2.ego.same_lane_rear#decel_vs_capability",
    "E2.ego.same_lane_rear#ldbo_m",
    "E2.nb_side.same_lane_rear#decel_vs_capability",
    "E2.nb_side.same_lane_rear#ldbo_m",
    "E3.nb_front.same_lane_rear#decel_vs_capability",
    "E3.nb_front.same_lane_rear#jerk_vs_own_trait",
  ]);
  const external = a.rows.filter((r) => r.counts_in_external);
  assert.equal(external.length, 4);
  assert.equal(external[0].min_samples, loadLocked("B").compare.min_events_per_group);
});
test("g32 real Olleja record produces E2 ldbo_m band_median, fraction record_only, and keeps brake_onset_rel_t0_s record_only", () => {
  const a = buildAcceptance();
  const ldbo = a.rows.find((x) => x.id === "E2.ego.same_lane_rear#ldbo_m");
  assert.equal(ldbo.verdict, "band_median");
  assert.equal(ldbo.threshold.kind, "band_median");
  assert.equal(ldbo.threshold.median, -0.23);
  assert.equal(ldbo.threshold.tolerance_ref, 0.005);
  assert.equal(ldbo.threshold.tolerance_basis, "reporting_precision_half_last_digit");
  assert.equal(ldbo.threshold.unit, "m");
  assert.equal(ldbo.threshold.reference_metric, "LDBO_human_median_m");
  assert.equal(ldbo.threshold.ci, "bootstrap95_of_sim_median");
  assert.equal(ldbo.min_samples, DEFAULT_MIN_SAMPLES_BAND);
  assert.equal(ldbo.counts_in_overall, true);
  assert.ok(ldbo.population && ldbo.caveat);

  const frac = a.rows.find((x) => x.id === "E2.ego.same_lane_rear#ldbo_fraction_before_crossing");
  assert.equal(frac.verdict, "record_only");
  assert.equal(frac.reference_value, 0.63);
  assert.equal(frac.counts_in_overall, false);

  const timeRow = a.rows.find((x) => x.id === "E2.ego.same_lane_rear#brake_onset_rel_t0_s");
  assert.equal(timeRow.verdict, "record_only");
  assert.equal(timeRow.counts_in_overall, false);
  assert.ok(timeRow.downgraded_reason && timeRow.population && timeRow.caveat);

  // Synthetic time-only median record still maps brake_onset_rel_t0_s to band_median
  const syn = buildAcceptance(withFigure("olleja2025.json", { status: "unobtainable", fallback: "median_only", text_values: [{ label: "median", value: -0.23, page: 1, quote: "q" }], tolerance: {} }));
  const rSyn = syn.rows.find((x) => x.quantity === "brake_onset_rel_t0_s");
  assert.equal(rSyn.verdict, "band_median");
  assert.equal(rSyn.threshold.kind, "band_median");
});
test("g32 buildAcceptance upgrades a figure with per-event values to range_band and downgrades unobtainable record_only without median", () => {
  const extracted = buildAcceptance(withFigure("olleja2025.json", { status: "extracted", values: { events: [0.1, 1.1, 2.1, 3.1, 4.1] }, tolerance: { events: 0.1 }, fallback: null, reason: null }));
  const r1 = extracted.rows.find((x) => x.quantity === "brake_onset_rel_t0_s");
  assert.equal(r1.verdict, "range_band");
  assert.equal(r1.threshold.kind, "band");
  assert.ok(Math.abs(r1.threshold.low - (0.3 - 0.1)) < 1e-12);
  assert.ok(Math.abs(r1.threshold.high - (3.9 + 0.1)) < 1e-12);
  assert.equal(r1.threshold.tolerance, 0.1);
  assert.equal(r1.threshold.figure, "olleja2025");

  const unobt = buildAcceptance(withFigure("markkula2016-fig10.json", { status: "unobtainable", fallback: "record_only", reason: "unreadable", values: {}, tolerance: {}, printed_decimals: {}, text_values: [] }));
  const r2 = unobt.rows.find((x) => x.quantity === "brake_onset_vs_urgency");
  assert.equal(r2.verdict, "record_only");
  assert.equal(r2.threshold.kind, "none");
  assert.ok(r2.downgraded_reason);
});
test("g32 committed acceptance.json equals buildAcceptance()", () => assert.deepEqual(JSON.parse(readFileSync(join(REPO, "research/g32/acceptance.json"), "utf8")), buildAcceptance()));
test("g32 lockPart C writes the keys on a copy, refuses a second write, and loadLocked C catches tampering", () => {
  const code = importClosure(LOCKS.C.code, REPO);
  const files = [PARAMS, "research/g32/acceptance.json", "research/g32/cells.json", ...LOCKS.C.figures, ...code];
  const root = withCopy(files);
  const c = lockPart("C", at(root, LOCK_C));
  assert.deepEqual(Object.keys(c).sort(), ["acceptance_sha256", "cells_sha256", "code_files", "figure_files", "grid_sha256", "part", "version"]);
  assert.deepEqual(Object.keys(c.code_files), code);
  assert.ok(c.code_files["research/g32/verdicts.mjs"] && c.code_files["research/g32/acceptance.mjs"] && c.code_files["studio/lab/provenance.mjs"]);
  assert.deepEqual(Object.keys(c.figure_files), [...LOCKS.C.figures].sort());
  assert.throws(() => lockPart("C", at(root, LOCK_C)), /already exists/);
  const loaded = loadLocked("C", at(root, LOCK_C));
  assert.equal(loaded.acceptance.schema, "g32-acceptance-v1");
  assert.equal(loaded.baseline_grid.step_ns, 100000000);
  for (const [file, name] of [["research/g32/cells.json", "cells.json"], ["research/g32/figures/olleja2025.json", "olleja2025.json"], ["research/g32/verdicts.mjs", "verdicts.mjs"], ["research/g32/acceptance.mjs", "acceptance.mjs"], ["research/g32/acceptance.json", "acceptance.json"]]) {
    const tam = withCopy(files, (r) => {
      copyFileSync(join(root, LOCK_C), join(r, LOCK_C));
      appendByte(r, file);
    });
    assert.throws(() => loadLocked("C", at(tam, LOCK_C)), new RegExp(`lock C is not locked: .*${name.replace(".", "\\.")}`));
  }
  const tamGrid = withCopy(files, (r) => {
    copyFileSync(join(root, LOCK_C), join(r, LOCK_C));
    setJson(r, PARAMS, (p) => { p.baseline_grid.e2.speeds_mps = [15]; });
  });
  assert.throws(() => loadLocked("C", at(tamGrid, LOCK_C)), /lock C is not locked: .*grid/);
});
test("g32 lock C verifies and a changed byte in cells.json, a figure file, the grid or verdicts.mjs throws and names it", () => {
  assert.equal(loadLocked("C").acceptance.schema, "g32-acceptance-v1");
  for (const [file, name] of [["research/g32/cells.json", "cells.json"], ["research/g32/figures/olleja2025.json", "olleja2025.json"], ["research/g32/verdicts.mjs", "verdicts.mjs"], ["research/g32/acceptance.json", "acceptance.json"]]) {
    const root = withCopy(lockedFilesC(), (r) => appendByte(r, file));
    assert.throws(() => loadLocked("C", at(root, LOCK_C)), new RegExp(`lock C is not locked: .*${name.replace(".", "\\.")}`));
  }
  const root = withCopy(lockedFilesC(), (r) => setJson(r, PARAMS, (p) => { p.baseline_grid.e2.speeds_mps = [15]; }));
  assert.throws(() => loadLocked("C", at(root, LOCK_C)), /lock C is not locked: .*grid/);
});
test("g32 acceptance.json bytes are pinned", () => assert.equal(sha256File(join(REPO, "research/g32/acceptance.json")), PINNED_ACCEPTANCE_SHA256));
test("g32 lockorder passes for all three locks", () => assert.equal(lockOrder({ locks: DEFAULT_LOCKS, cwd: process.cwd() }).ok, true));
