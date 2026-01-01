// v0.7 T7 (G6): provenance register for the rider fall-outcome weights and launch ranges.
// Provenance only: nothing here changes a weight. native/core/rider.cpp and studio/sandbox/rider.js are
// read only. The pinned hash covers whole line ranges, so the test never parses C++.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { outcomeWeights } from "../../studio/sandbox/rider.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = path => readFileSync(root + path, "utf8");
const register = JSON.parse(read("docs/superpowers/research/2026-12-10-v07-g6-rider-provenance.json"));
const STATUSES = new Set(["weight_source_found", "source_not_comparable", "unavailable"]);
const sha256 = text => createHash("sha256").update(text).digest("hex");

function lines(path, first, last) {
  return read(path).split("\n").slice(first - 1, last).map(line => `${line}\n`).join("");
}
function pinned(file) {
  return register.pinned_ranges.filter(range => range.file === file).map(range => lines(range.file, range.first, range.last)).join("");
}
const weightRows = register.rows.filter(row => row.kind === "weight");
const launchRows = register.rows.filter(row => row.kind === "launch");
const rangeRows = register.rows.filter(row => row.kind !== "weight");
const squash = text => text.replace(/\s+/g, " ");

test("v07 the sha256 of the rider.cpp weight table and launch ranges equals the pinned table_sha256 and every weight row and launch range has an entry", () => {
  assert.equal(sha256(pinned("native/core/rider.cpp")), register.table_sha256);
  assert.equal(sha256(pinned("studio/sandbox/rider.js")), register.js_table_sha256);
  // Every branch of the weight table is a row: walk a grid over speed, impact side and other party, and
  // require exactly one weight row whose region holds the point, with the weights the live JS table gives.
  const speeds = [0, 1.9, 2, 3.5, 3.99, 4, 4.9, 5, 9, 25];
  for (const speed of speeds) for (const impact of ["front", "rear", "side"]) {
    for (const other of ["object", "pedestrian", "two_wheeler", "heavy", "vehicle"]) {
      const hits = weightRows.filter(row => speed >= row.region.speed_min && speed < row.region.speed_max
        && row.region.impacts.includes(impact) && row.region.others.includes(other));
      assert.equal(hits.length, 1, `${speed} ${impact} ${other}: ${hits.map(row => row.id)}`);
      assert.deepEqual(outcomeWeights({ speed, impact, other }), hits[0].js_weights, hits[0].id);
    }
  }
  // Launch ranges: each named piece is present in the pinned text of both implementations.
  assert.ok(launchRows.length >= 13);
  assert.equal(register.rows.filter(row => row.kind === "threshold").length, 3);
  const cpp = squash(pinned("native/core/rider.cpp"));
  const js = squash(pinned("studio/sandbox/rider.js"));
  for (const row of rangeRows) {
    assert.ok(cpp.includes(squash(row.cpp_literal)), `${row.id} cpp_literal not in the pinned C++ lines`);
    assert.ok(js.includes(squash(row.js_literal)), `${row.id} js_literal not in the pinned JS lines`);
  }
  for (const row of weightRows) {
    for (const fragment of row.cpp_fragments) assert.ok(cpp.includes(squash(fragment)), `${row.id}: ${fragment}`);
    for (const fragment of row.js_fragments) assert.ok(js.includes(squash(fragment)), `${row.id}: ${fragment}`);
  }
  assert.equal(new Set(register.rows.map(row => row.id)).size, register.rows.length);
});

test("v07 the C++ and JS weight rows are literally equal", () => {
  assert.ok(weightRows.length >= 11);
  for (const row of weightRows) {
    assert.equal(row.cpp_weights.length, 4, row.id);
    assert.deepEqual(row.cpp_weights, row.js_weights, row.id);
    assert.deepEqual(outcomeWeights(row.sample), row.js_weights, row.id);
  }
  for (const row of rangeRows) assert.deepEqual(row.cpp_value, row.js_value, row.id);
});

test("v07 every entry has one of the three statuses; weight_source_found has citation, page_or_table, retrieved and difference; the other two have a reason", () => {
  const ids = new Set(register.sources.map(source => source.id));
  for (const row of register.rows) {
    assert.ok(STATUSES.has(row.status), `${row.id}: ${row.status}`);
    if (row.status === "weight_source_found") {
      for (const key of ["citation", "page_or_table", "retrieved"]) {
        assert.ok(row.source && typeof row.source[key] === "string" && row.source[key].length > 0, `${row.id}.${key}`);
      }
      assert.match(row.source.retrieved, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(typeof row.difference === "string" && row.difference.length > 0, `${row.id}.difference`);
      assert.ok(ids.has(row.source.id), row.id);
    } else {
      assert.ok(typeof row.reason === "string" && row.reason.length > 20, `${row.id}.reason`);
    }
    for (const id of row.source_ids ?? []) assert.ok(ids.has(id), `${row.id} cites unknown source ${id}`);
  }
  for (const source of register.sources) {
    assert.match(source.retrieved, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(source.url, /^https:\/\//);
    assert.ok(["opened", "blocked_403"].includes(source.access), source.id);
    if (source.access === "blocked_403") assert.ok(source.note.length > 0);
  }
  const counts = {};
  for (const row of register.rows) counts[row.status] = (counts[row.status] ?? 0) + 1;
  assert.deepEqual(register.summary, { weight_source_found: 0, source_not_comparable: 0, unavailable: 0, ...counts });
});

test("v07 no status says the weight is sourced while the entry has no citation", () => {
  for (const row of register.rows) {
    if (!row.source || !row.source.citation) {
      assert.notEqual(row.status, "weight_source_found", row.id);
      assert.ok(!("sourced" in row), row.id);
    }
  }
  // An unavailable entry names the sources it could not use and carries no source of its own.
  for (const row of register.rows.filter(entry => entry.status === "unavailable")) {
    assert.ok(!("source" in row), `${row.id} is unavailable but carries a source`);
    assert.ok(row.source_ids.length > 0 && /HTTP 403|No free source/.test(row.reason), row.id);
  }
  // Each marginal table is one the register quotes: its rows add up to the stated n, which also checks the OCR.
  for (const table of register.marginals) {
    assert.equal(table.rows.reduce((sum, [, count]) => sum + count, 0), table.n, table.table);
  }
  // The provenance doc lists every source URL and access date.
  const doc = read("docs/superpowers/research/2026-12-10-v07-g6-rider-provenance.md");
  for (const source of register.sources) {
    assert.ok(doc.includes(source.url), source.url);
    assert.ok(doc.includes(source.retrieved), source.url);
  }
});
