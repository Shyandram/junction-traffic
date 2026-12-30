// Whether the foundations of the map step's C++ (native/map) give what Node gives, on what opening the real places really asks of them:
//   JUNCTION_MAP_STEP=check JUNCTION_MAP_ADDON=junction_map.node node map-core-check.mjs [PLACE ...]      every place when none is named
// Every call of the Math functions that differ from the C library's, or are easily written otherwise, is made in both, its arguments and
// results compared by their bits; the map and the package go through JSON of both; the stages that are ported run in both (research/map-core.mjs).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { mapCore, mapCounts, mapStep } from "../../research/map-core.mjs";

if (mapStep !== "check") throw new Error("run this with JUNCTION_MAP_STEP=check");
const WIDTH = { sin: 1, cos: 1, tan: 1, asin: 1, acos: 1, atan: 1, exp: 1, expm1: 1, log: 1, log1p: 1, round: 1, sign: 1, atan2: 2, hypot: 2, hypot3: 3, max: 2, min: 2, pow: 2 };
const ROWS = 1 << 16, counts = {}, unlike = {};
const books = Object.fromEntries(Object.entries(WIDTH).map(([name, width]) => [name, { width, rows: 0, args: new Float64Array(ROWS * width), results: new Float64Array(ROWS) }]));
const bits = array => new BigInt64Array(array.buffer, array.byteOffset, array.length);
function compare(name, args, results) {
  const mine = mapCore.math(name, args);
  counts[name] = (counts[name] ?? 0) + results.length;
  if (Buffer.compare(Buffer.from(mine.buffer), Buffer.from(results.buffer, results.byteOffset, results.byteLength)) === 0) return;
  const a = bits(mine), b = bits(results), width = args.length / results.length;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(Number.isNaN(mine[i]) && Number.isNaN(results[i]))) {
    unlike[name] = (unlike[name] ?? 0) + 1;
    if (unlike[name] <= 3) console.error(`${name}(${[...args.subarray(i * width, (i + 1) * width)]}) is ${results[i]} in Node, ${mine[i]} here`);
  }
}
const flush = (name, book) => {
  if (book.rows) compare(name, book.args.slice(0, book.rows * book.width), book.results.slice(0, book.rows));
  book.rows = 0;
};
function noted(name, result, ...args) {
  const book = books[name];
  for (let i = 0; i < book.width; i++) book.args[book.rows * book.width + i] = args[i];
  book.results[book.rows++] = result;
  if (book.rows === ROWS) flush(name, book);
  return result;
}
for (const [name, width] of Object.entries(WIDTH)) {
  const own = Math[name];
  if (!own || name === "hypot") continue;
  Math[name] = width === 1 ? x => noted(name, own(x), +x)
    : (...args) => args.length === 2 ? noted(name, own(args[0], args[1]), +args[0], +args[1]) : own(...args);
}
const hypot = Math.hypot;
Math.hypot = (...args) => {
  const result = hypot(...args);
  if (args.length === 2) return noted("hypot", result, ...args.map(Number));
  if (args.length === 3) return noted("hypot3", result, ...args.map(Number));
  compare("hypotAll", Float64Array.from(args), Float64Array.of(result));
  return result;
};

const { PLACES } = await import("../../studio/js/places.js"), { buildPlace } = await import("../place.mjs");
const names = process.argv.slice(2), sha = text => createHash("sha256").update(text).digest("hex");
let bad = 0;
const same = (what, a, b) => { if (a !== b) { bad++; console.error(`${what} differs`); } };
const known = PLACES.filter(row => row.snapshots.length);
for (const { id, snapshots } of names.length ? known.filter(row => names.includes(row.id)) : known) {
  for (const key of Object.keys(counts)) delete counts[key];
  const before = structuredClone(mapCounts), { files, scenarioSha256 } = buildPlace({ id }, { planCache: "" });
  for (const [name, book] of Object.entries(books)) flush(name, book);
  let numbers = 0, strings = 0;
  const count = value => {
    if (typeof value === "number") numbers++;
    else if (typeof value === "string") strings++;
    else if (value && typeof value === "object") for (const key of Object.keys(value)) { strings += !Array.isArray(value); count(value[key]); }
  };
  const texts = [["the map", readFileSync(new URL(`../../${snapshots[0].path}`, import.meta.url), "utf8")], ...files].filter(([name]) => !name.endsWith("l")); // .jsonl
  for (const [name, text] of texts) {
    const value = JSON.parse(text);
    count(value);
    same(`${id}: ${name} through JSON`, mapCore.text("json", text), JSON.stringify(value));
    same(`${id}: ${name} through JSON, indented`, mapCore.text("json2", text), JSON.stringify(value, null, 2));
  }
  for (const [name, text] of files) same(`${id}: SHA-256 of ${name}`, mapCore.text("sha256", text), sha(text));
  console.log(JSON.stringify({ place: id, sha256: scenarioSha256, lane_ends: mapCounts.compared - before.compared, left_to_javascript: mapCounts.left - before.left,
    roads: mapCounts.roads.compared - before.roads.compared, roads_left_to_javascript: mapCounts.roads.left - before.roads.left,
    json_files: texts.length, numbers, strings, math: { ...counts } }));
}
for (const [name, count] of Object.entries(unlike)) console.error(`${name}: ${count} calls differ`);
if (bad || Object.keys(unlike).length) process.exitCode = 1;
