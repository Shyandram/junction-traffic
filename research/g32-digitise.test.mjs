import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { axisFromTicks, toleranceFor, validateExtraction, loadFigure } from "./g32/digitise.mjs";

const base = { schema: "g32-figure-v1", id: "t", source: { url: "u", accessed: "2026-12-01", sha256: "0".repeat(64), bytes: 1, figure: "F", page: 1 }, method: "vector", axes: null, reading_error_px: null, tolerance: {}, values: {}, text_values: [], fallback: null, reason: null };

test("g32 axisFromTicks maps linearly and logarithmically", () => {
  const ax = axisFromTicks({ px: 100, value: 0 }, { px: 500, value: 2 }, "linear");
  assert.equal(ax.toValue(300), 1); assert.equal(ax.unitsPerPx, 0.005);
  const lg = axisFromTicks({ px: 0, value: 1 }, { px: 100, value: 100 }, "log");
  assert.ok(Math.abs(lg.toValue(50) - 10) < 1e-9);
});
test("g32 toleranceFor is readingErrorPx times unitsPerPx on a linear axis", () => {
  const ax = axisFromTicks({ px: 100, value: 0 }, { px: 500, value: 2 }, "linear");
  assert.equal(toleranceFor(ax, 2), 0.01);
});
test("g32 toleranceFor on a log axis is the relative error exp(err*|ln(b/a)|/|dpx|)-1", () => {
  const lg = axisFromTicks({ px: 0, value: 1 }, { px: 100, value: 100 }, "log");
  const expected = Math.exp((2 * Math.log(100)) / 100) - 1;
  assert.ok(Math.abs(toleranceFor(lg, 2) - expected) < 1e-12);
  assert.equal(toleranceFor(lg, 0), 0);
});
test("g32 an inverted pixel axis still gives a positive tolerance", () => {
  const ax = axisFromTicks({ px: 500, value: 0 }, { px: 100, value: 2 }, "linear");
  assert.equal(ax.toValue(300), 1);
  assert.equal(toleranceFor(ax, 2), 0.01);
});
test("g32 axisFromTicks rejects degenerate or non-positive log ticks", () => {
  assert.throws(() => axisFromTicks({ px: 1, value: 0 }, { px: 1, value: 2 }, "linear"), /pixel/);
  assert.throws(() => axisFromTicks({ px: 0, value: 3 }, { px: 9, value: 3 }, "linear"), /values/);
  assert.throws(() => axisFromTicks({ px: 0, value: 0 }, { px: 9, value: 3 }, "log"), /positive/);
  assert.throws(() => axisFromTicks({ px: 0, value: 1 }, { px: 9, value: 3 }, "sqrt"), /scale/);
  assert.throws(() => axisFromTicks({ px: 0, value: NaN }, { px: 9, value: 3 }, "linear"), /finite/);
});
test("g32 toleranceFor rejects a negative or non-finite reading error", () => {
  const ax = axisFromTicks({ px: 100, value: 0 }, { px: 500, value: 2 }, "linear");
  assert.throws(() => toleranceFor(ax, -1), /readingErrorPx/);
  assert.throws(() => toleranceFor(ax, NaN), /readingErrorPx/);
});

test("g32 an unobtainable record carrying values is rejected", () =>
  assert.throws(() => validateExtraction({ ...base, status: "unobtainable", values: { a: 1 }, reason: "x", fallback: "median_only" }), /unobtainable/));
test("g32 an unobtainable record carrying tolerance is rejected", () =>
  assert.throws(() => validateExtraction({ ...base, status: "unobtainable", tolerance: { a: 1 }, reason: "x", fallback: "median_only" }), /unobtainable/));
test("g32 an unobtainable record needs reason and fallback", () => {
  assert.throws(() => validateExtraction({ ...base, status: "unobtainable", fallback: "record_only" }), /reason/);
  assert.throws(() => validateExtraction({ ...base, status: "unobtainable", reason: "x" }), /fallback/);
  assert.throws(() => validateExtraction({ ...base, status: "unobtainable", reason: "x", fallback: "guess" }), /fallback/);
  validateExtraction({ ...base, status: "unobtainable", reason: "x", fallback: "record_only" }); // must not throw
});
test("g32 an unobtainable record may omit values and may lack a downloaded file hash", () => {
  const { values, ...noValues } = base;
  validateExtraction({ ...noValues, status: "unobtainable", reason: "x", fallback: "median_only", source: { ...base.source, sha256: null, bytes: null } });
  assert.throws(() => validateExtraction({ ...base, status: "extracted", source: { ...base.source, sha256: null } }), /sha256/);
});
test("g32 an extracted value without a tolerance is rejected", () =>
  assert.throws(() => validateExtraction({ ...base, status: "extracted", values: { a: 1 } }), /tolerance/));
test("g32 an extracted value with a tolerance passes, arrays included", () => {
  validateExtraction({ ...base, status: "extracted", values: { a: 1, b: [1, 2, 3] }, tolerance: { a: 0.1, b: 0.1 } });
});
test("g32 a tolerance without a value, or a non-positive tolerance, is rejected", () => {
  assert.throws(() => validateExtraction({ ...base, status: "extracted", values: { a: 1 }, tolerance: { a: 0.1, z: 0.1 } }), /z/);
  assert.throws(() => validateExtraction({ ...base, status: "extracted", values: { a: 1 }, tolerance: { a: 0 } }), /tolerance/);
  assert.throws(() => validateExtraction({ ...base, status: "extracted", values: { a: [] }, tolerance: { a: 0.1 } }), /value a/);
  assert.throws(() => validateExtraction({ ...base, status: "extracted", values: { a: NaN }, tolerance: { a: 0.1 } }), /value a/);
});
test("g32 a transcribed tolerance is at least half of the last digit", () => {
  const rec = { ...base, status: "extracted", method: "transcribed", values: { m: -0.23 } };
  validateExtraction({ ...rec, tolerance: { m: 0.005 } });
  assert.throws(() => validateExtraction({ ...rec, tolerance: { m: 0.001 } }), /last digit/);
  validateExtraction({ ...rec, values: { m: 12 }, tolerance: { m: 0.5 } });
  assert.throws(() => validateExtraction({ ...rec, values: { m: 12 }, tolerance: { m: 0.05 } }), /last digit/);
  assert.throws(() => validateExtraction({ ...rec, values: { m: [1.5, 2.25] }, tolerance: { m: 0.02 } }), /last digit/);
});
test("g32 a raster extraction needs axes and a reading error", () => {
  const axis = { a: { px: 0, value: 0 }, b: { px: 10, value: 1 }, scale: "linear" };
  const rec = { ...base, status: "extracted", method: "raster", values: { a: 1 }, tolerance: { a: 0.1 } };
  assert.throws(() => validateExtraction(rec), /raster/);
  validateExtraction({ ...rec, axes: { x: axis, y: axis }, reading_error_px: 2 });
  assert.throws(() => validateExtraction({ ...rec, axes: { x: axis, y: { ...axis, scale: "log" } }, reading_error_px: 2 }), /axes\.y/);
});
test("g32 a raster extraction may read only one axis, but not zero", () => {
  const axis = { a: { px: 0, value: 0 }, b: { px: 10, value: 1 }, scale: "linear" };
  const rec = { ...base, status: "extracted", method: "raster", values: { a: 1 }, tolerance: { a: 0.1 }, reading_error_px: 2 };
  validateExtraction({ ...rec, axes: { x: null, y: axis } });
  validateExtraction({ ...rec, axes: { x: axis, y: null } });
  validateExtraction({ ...rec, axes: { y: axis } });
  assert.throws(() => validateExtraction({ ...rec, axes: { x: null, y: null } }), /axis/);
  assert.throws(() => validateExtraction({ ...rec, axes: {} }), /axis/);
  assert.throws(() => validateExtraction({ ...rec, axes: { x: null, y: { ...axis, b: { px: 0, value: 1 } } } }), /axes\.y/);
});
test("g32 source.page may be null only on an unobtainable record", () => {
  const src = { ...base.source, page: null };
  validateExtraction({ ...base, status: "unobtainable", reason: "x", fallback: "record_only", source: src });
  assert.throws(() => validateExtraction({ ...base, status: "extracted", source: src }), /page/);
  assert.throws(() => validateExtraction({ ...base, status: "unobtainable", reason: "x", fallback: "record_only", source: { ...src, page: 0 } }), /page/);
});
test("g32 a tolerance may name a text_values label, but a true orphan is rejected", () => {
  const tv = [{ label: "median", value: 0.35, page: 4, quote: "median 0.35" }];
  validateExtraction({ ...base, status: "extracted", text_values: tv, tolerance: { median: 0.005 } });
  assert.throws(() => validateExtraction({ ...base, status: "extracted", text_values: tv, tolerance: { other: 0.005 } }), /other/);
  assert.throws(() => validateExtraction({ ...base, status: "extracted", text_values: tv, tolerance: { median: 0 } }), /median/);
});
test("g32 source.accessed must be a YYYY-MM-DD date", () => {
  for (const accessed of ["2026-12-1", "Dec 1 2026", "20261201", "", null])
    assert.throws(() => validateExtraction({ ...base, status: "extracted", source: { ...base.source, accessed } }), /accessed/, String(accessed));
});
test("g32 text_values need page and quote", () => {
  assert.throws(() => validateExtraction({ ...base, status: "extracted", text_values: [{ label: "m", value: -0.23 }] }), /page|quote/);
  assert.throws(() => validateExtraction({ ...base, status: "extracted", text_values: [{ label: "m", value: -0.23, page: 3 }] }), /quote/);
  assert.throws(() => validateExtraction({ ...base, status: "extracted", text_values: [{ label: "m", value: -0.23, quote: "q" }] }), /page/);
  validateExtraction({ ...base, status: "extracted", text_values: [{ label: "m", value: -0.23, page: 3, quote: "slope of -0.23" }] });
});
test("g32 the record header is checked", () => {
  assert.throws(() => validateExtraction({ ...base, status: "extracted", schema: "v0" }), /schema/);
  assert.throws(() => validateExtraction({ ...base, status: "maybe" }), /status/);
  assert.throws(() => validateExtraction({ ...base, status: "extracted", method: "ocr" }), /method/);
  assert.throws(() => validateExtraction({ ...base, status: "extracted", source: { ...base.source, sha256: "abc" } }), /sha256/);
  assert.throws(() => validateExtraction({ ...base, status: "extracted", source: { ...base.source, page: 0 } }), /page/);
  assert.throws(() => validateExtraction(null), /object/);
});

test("g32 loadFigure reads, validates and returns a record, and refuses bad names", () => {
  const dir = mkdtempSync(join(tmpdir(), "g32-fig-"));
  try {
    const good = { ...base, id: "good", status: "extracted", values: { a: 1 }, tolerance: { a: 0.1 } };
    writeFileSync(join(dir, "good.json"), JSON.stringify(good));
    writeFileSync(join(dir, "bad.json"), JSON.stringify({ ...good, id: "bad", tolerance: {} }));
    assert.deepEqual(loadFigure("good.json", dir), good);
    assert.deepEqual(loadFigure("good", dir), good);
    assert.throws(() => loadFigure("bad.json", dir), /tolerance/);
    assert.throws(() => loadFigure("../good.json", dir), /plain file name/);
    assert.throws(() => loadFigure("missing.json", dir), /ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("g32 the Markkula Fig. 10 record loads, and an unobtainable one carries no values", () => {
  const r = loadFigure("markkula2016-fig10.json");
  assert.equal(r.schema, "g32-figure-v1");
  if (r.status === "unobtainable") { assert.ok(!r.values || Object.keys(r.values).length === 0); assert.ok(r.reason && r.fallback); }
  else for (const k of Object.keys(r.values)) assert.ok(Number.isFinite(r.tolerance[k]) && r.tolerance[k] >= 0, k);
});

test("g32 the Olleja record loads, carries tolerances, and its fallback matches its text_values", () => {
  const r = loadFigure("olleja2025.json");
  if (r.status === "unobtainable") {
    assert.ok(["median_only", "record_only"].includes(r.fallback));
    if (r.fallback === "median_only") assert.ok(r.text_values.length > 0);
  } else for (const k of Object.keys(r.values)) assert.ok(Number.isFinite(r.tolerance[k]), k);
  assert.match(r.notes ?? "", /band_median/);
});

test("g32 a transcribed tolerance floor uses printed_decimals when a trailing zero was lost in JSON", () => {
  const rec = { ...base, status: "extracted", method: "transcribed", values: { s: 0.4 } };
  assert.throws(() => validateExtraction({ ...rec, tolerance: { s: 0.005 } }), /half of the last digit/);
  validateExtraction({ ...rec, tolerance: { s: 0.05 } });
  validateExtraction({ ...rec, tolerance: { s: 0.005 }, printed_decimals: { s: 2 } });
  assert.throws(() => validateExtraction({ ...rec, tolerance: { s: 0.0004 }, printed_decimals: { s: 2 } }), /half of the last digit/);
});
test("g32 bad printed_decimals are rejected", () => {
  const rec = { ...base, status: "extracted", method: "transcribed", values: { s: 0.4 }, tolerance: { s: 0.05 } };
  assert.throws(() => validateExtraction({ ...rec, printed_decimals: { nope: 2 } }), /no value/);
  assert.throws(() => validateExtraction({ ...rec, printed_decimals: { s: -1 } }), /non-negative integer/);
  assert.throws(() => validateExtraction({ ...rec, printed_decimals: { s: 1.5 } }), /non-negative integer/);
  assert.throws(() => validateExtraction({ ...rec, printed_decimals: { s: 0 } }), /below the decimals/);
  assert.throws(() => validateExtraction({ ...rec, printed_decimals: [] }), /printed_decimals must be an object/);
});
