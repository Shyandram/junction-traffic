// The map step's C++ (native/map): its foundations against Node itself, where the addon is built (JUNCTION_MAP_ADDON=junction_map.node), and
// the switch of map-core.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const path = process.env.JUNCTION_MAP_ADDON, core = path && createRequire(import.meta.url)(resolve(path));
const options = { skip: !core && "JUNCTION_MAP_ADDON is not given" };
let state = 12345n;
const next = () => (state = BigInt.asUintN(64, state * 6364136223846793005n + 1442695040888963407n)) ^ (state >> 29n);
const unit = () => Number(BigInt.asUintN(53, next() >> 7n)) / 2 ** 53;
const view = new DataView(new ArrayBuffer(8));
const anyBits = () => { view.setBigUint64(0, BigInt.asUintN(64, next())); return view.getFloat64(0); };
const EDGES = [0, -0, 1, -1, 0.5, -0.5, 1.5, 2.5, -2.5, 2, 3, 1e-9, 1e-300, 5e-324, -5e-324, 2 ** -1022, Number.MAX_VALUE, -Number.MAX_VALUE, Infinity, -Infinity, NaN,
  Number.EPSILON, 1 - 2 ** -53, 1 + 2 ** -52, 0.49999999999999994, 2 ** 52 + 0.5, 2 ** 53, 2 ** 53 + 2, 2 ** 31, 2 ** 32, 1e21, 1e-7, 123456789012345680000,
  ...[1, 2, 3, 4, 6, 8, 3000, 1e15].flatMap(k => [Math.PI / k, -Math.PI / k, Math.PI * k])];
// Numbers of the sizes a map has, of every size, and at the edges.
const numbers = count => Float64Array.from({ length: count }, (_, i) => i < EDGES.length ? EDGES[i] : i % 4 === 0 ? anyBits() : i % 4 === 1 ? (unit() - 0.5) * 2 : i % 4 === 2 ? (unit() - 0.5) * 20 : (unit() - 0.5) * 4000);
const equal = (name, mine, theirs, args) => {
  assert.equal(mine.length, theirs.length);
  for (let i = 0; i < theirs.length; i++) if (!Object.is(mine[i], theirs[i])) assert.fail(`${name}(${args(i)}) is ${theirs[i]} in Node, ${mine[i]} in C++`);
};

const COUNT = 400_000;
for (const name of ["sin", "cos", "tan", "asin", "acos", "atan", "exp", "expm1", "log", "log1p", "round", "sign", "square", "cube"]) test(`Math: ${name}`, options, () => {
  const args = numbers(COUNT), own = Math[name] ?? { square: x => x ** 2, cube: x => x ** 3 }[name];
  equal(name, core.math(name, args), args.map(x => own(x)), i => args[i]);
});
for (const [name, own] of [["atan2", Math.atan2], ["pow", (x, y) => x ** y], ["pow", Math.pow], ["hypot", (a, b) => Math.hypot(a, b)], ["max", (a, b) => Math.max(a, b)],
  ["min", (a, b) => Math.min(a, b)], ["mod", (a, b) => a % b], ["imul", (a, b) => Math.imul(a, b)]]) test(`Math: ${name} of two`, options, () => {
  const near = numbers(COUNT), pairs = new Float64Array(2 * (COUNT + EDGES.length ** 2));
  let at = 0;
  for (const a of EDGES) for (const b of EDGES) { pairs[at++] = a; pairs[at++] = b; }
  for (let i = 0; i < COUNT; i++) { pairs[at++] = near[i]; pairs[at++] = near[(i * 7 + 3) % COUNT]; }
  equal(name, core.math(name, pairs), Float64Array.from({ length: pairs.length / 2 }, (_, i) => own(pairs[2 * i], pairs[2 * i + 1])), i => `${pairs[2 * i]}, ${pairs[2 * i + 1]}`);
});
test("Math: hypot of three and of many", options, () => {
  const args = numbers(3 * COUNT);
  equal("hypot", core.math("hypot3", args), Float64Array.from({ length: COUNT }, (_, i) => Math.hypot(args[3 * i], args[3 * i + 1], args[3 * i + 2])), i => args.slice(3 * i, 3 * i + 3));
  for (let i = 0; i < 20_000; i++) {
    const some = args.subarray(i, i + i % 9);
    equal("hypot", core.math("hypotAll", some), [Math.hypot(...some)], () => some);
  }
});

test("a number as text, and back", options, () => {
  const some = Float64Array.from([...numbers(COUNT), ...Array.from({ length: 2000 }, (_, i) => Number(`1e${i % 340 - 170}`) * (i + 1)), ...Array.from({ length: 40 }, (_, i) => 1.5 * 10 ** (i - 10))]);
  const texts = core.text("numbers", some).split("\n").slice(0, -1);
  assert.deepEqual(texts, Array.from(some, String));
  equal("Number", core.toNumbers(texts.join("|")), texts.map(Number), i => texts[i]);
  const words = ["", " ", "12", " 12 ", "\t1.5\n", "+3", "-0", "-", "+", ".", ".5", "5.", "5.e3", "1e", "1e+", "1e5", "1E-5", "0x1F", "0X", "0b101", "0o17", "0x", "-0x1F", "1_000", "1 2", "12px",
    "Infinity", "-Infinity", "+Infinity", "infinity", "NaN", "1e400", "-1e400", "1e-400", "0.1e1", "00012", "\u00a07\ufeff", "\u20283", "二", "50;60", "1,5", "2.2250738585072011e-308",
    "9007199254740993", "123456789012345678901234567890", "0.30000000000000004", "1".repeat(400), `0.${"0".repeat(400)}1`];
  equal("Number", core.toNumbers(words.join("|")), words.map(Number), i => JSON.stringify(words[i]));
});

test("strings quoted and ordered", options, () => {
  const letters = ["a", "Z", "0", "\"", "\\", "/", "\b", "\f", "\n", "\r", "\t", "\u0000", "\u001f", "\u007f", "é", "中", "\u2028", "\ufeff", "\uffff", "😀", "\u{10ffff}", "\ue000"];
  const words = Array.from({ length: 20_000 }, () => Array.from({ length: Math.floor(unit() * 6) }, () => letters[Math.floor(unit() * letters.length)]).join(""));
  for (const word of words.slice(0, 5000)) assert.equal(core.text("quoted", word), JSON.stringify(word));
  assert.equal(core.text("sorted", JSON.stringify(words)), JSON.stringify([...words].sort()));
  for (const half of ["\ud83d", "\ude00", "a\ud83db", "\ude00\ud83d"]) assert.equal(core.text("json", JSON.stringify(half)), JSON.stringify(half));
});

test("JSON in and out: the order of keys, a key named twice, numbers, and what is refused", options, () => {
  const same = text => {
    const value = JSON.parse(text);
    assert.equal(core.text("json", text), JSON.stringify(value));
    assert.equal(core.text("json2", text), JSON.stringify(value, null, 2));
  };
  for (const text of ["{}", "[]", "[{}]", "{\"a\":[]}", " { \"b\" : 1 , \"10\" : 2 , \"9\" : 3 , \"a\" : 4 , \"b\" : 5 , \"01\" : 6 , \"4294967294\" : 7 , \"4294967295\" : 8 , \"-1\" : 9 } ",
    "[-0, 0.0, 1e2, 1E-7, -1.50, 1e400, 123456789012345678901234567890]", "[true,false,null,\"\\u4e2d\\ud83d\\ude00\\/\\n\"]", "\"x\"", "12"]) same(text);
  same(`{${Array.from({ length: 300 }, (_, i) => `"${i % 3 ? `k${i % 97}` : 1000 - i}":${i}`).join(",")}}`);
  for (const text of ["", "{", "[1,]", "{\"a\":1,}", "01", "1.", ".5", "+1", "\"\t\"", "'a'", "[1 2]", "nul", "\"\\x\"", "\"\\u12\"", "1 1", "-"]) {
    assert.throws(() => JSON.parse(text), SyntaxError);
    assert.throws(() => core.text("json", text), new RegExp("Unexpected token"), text);
  }
});

test("SHA-256", options, () => {
  for (const length of [0, 1, 55, 56, 63, 64, 65, 1000, 100_000]) {
    const text = Array.from({ length }, (_, i) => String.fromCharCode(32 + i % 90)).join("");
    assert.equal(core.text("sha256", text), createHash("sha256").update(text).digest("hex"));
  }
});

// The switch, with a stand-in for the addon that says no lane end moves: no built addon is needed.
const root = fileURLToPath(new URL("..", import.meta.url));
const scratch = t => {
  const directory = mkdtempSync(join(tmpdir(), "junction-map-core-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};
const run = (code, env) => spawnSync(process.execPath, ["--input-type=module", "-e", code],
  { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env, JUNCTION_MAP_STEP: "", JUNCTION_MAP_ADDON: "", JUNCTION_PLAN_CACHE: "", ...env } });
const standIn = directory => {
  const path = join(directory, "stand-in.cjs");
  writeFileSync(path, "exports.moveLaneEnds = input => new Float64Array(3 * input[0] + 2);\nexports.importSite = () => ({ left: \"a stand-in\" });\n");
  return path;
};
const OPEN = `import { buildPlace } from "./port/place.mjs"; console.log(buildPlace({ id: "place-london-bloomsbury" }).scenarioSha256);`;

test("JavaScript is the default, a wrong switch is refused, and a difference stops the check", t => {
  const addon = standIn(scratch(t)), plain = run(OPEN, {}), given = run(OPEN, { JUNCTION_MAP_ADDON: addon });
  assert.match(plain.stdout, /^[0-9a-f]{64}\n$/, plain.stderr);
  assert.equal(given.stdout, plain.stdout); // the addon alone changes nothing
  assert.match(run(OPEN, { JUNCTION_MAP_STEP: "c++" }).stderr, /must be js, cpp or check/);
  assert.match(run(OPEN, { JUNCTION_MAP_STEP: "cpp" }).stderr, /needs JUNCTION_MAP_ADDON/);
  assert.match(run(OPEN, { JUNCTION_MAP_STEP: "check", JUNCTION_MAP_ADDON: addon }).stderr, /the C\+\+ map step differs from JavaScript/);
  assert.notEqual(run(OPEN, { JUNCTION_MAP_STEP: "cpp", JUNCTION_MAP_ADDON: addon }).stdout, plain.stdout); // and there it is really used
});

test("a real place through the importer there: the same package, without and with walkers, and nothing left to JavaScript", options, () => {
  const code = `import { buildPlace } from "./port/place.mjs"; import { mapCounts } from "./research/map-core.mjs";
    const hashes = ["none", "some"].map(pedestrians => buildPlace({ id: "place-london-bloomsbury", pedestrians }).scenarioSha256);
    console.log(JSON.stringify({ hashes, roads: mapCounts.roads }));`;
  const [js, cpp, check] = ["js", "cpp", "check"].map(step => {
    const ran = run(code, { JUNCTION_MAP_STEP: step, JUNCTION_MAP_ADDON: path });
    assert.equal(ran.status, 0, ran.stderr);
    return JSON.parse(ran.stdout);
  });
  assert.notEqual(js.hashes[0], js.hashes[1]);
  assert.deepEqual(cpp.hashes, js.hashes);
  assert.deepEqual(check.hashes, js.hashes);
  assert.deepEqual([js, cpp, check].map(row => row.roads), [{ cpp: 0, compared: 0, left: 0, why: {} }, { cpp: 2, compared: 0, left: 0, why: {} }, { cpp: 0, compared: 2, left: 0, why: {} }]);
});

test("what the importer there does not know is left to JavaScript, which also has the word on a snapshot that is no good", options, () => {
  const area = JSON.stringify({ origin: { lat: 25, lon: 121.5, elevation_m: 0 }, half_size_m: 300 });
  const node = (id, lat, lon) => ({ type: "node", id, lat, lon }), way = (id, nodes, tags) => ({ type: "way", id, nodes, tags: { highway: "residential", ...tags } });
  const map = rows => JSON.stringify({ version: 0.6, elements: [node(1, 24.999, 121.5), node(2, 25, 121.5), node(3, 25.001, 121.5), node(4, 25, 121.502), way(10, [1, 2, 3]), way(11, [2, 4]), ...rows] });
  const importing = (source, options = "{}") => {
    const code = `import { importSiteOsm } from "./research/site-osm.mjs"; import { mapCounts } from "./research/map-core.mjs"; let said;
      try { said = importSiteOsm(${source}, ${area}, ${options}); } catch (error) { said = error.message; }
      console.log(JSON.stringify({ said, roads: mapCounts.roads }));`;
    const [js, cpp] = ["js", "cpp"].map(step => { const ran = run(code, { JUNCTION_MAP_STEP: step, JUNCTION_MAP_ADDON: path }); assert.equal(ran.status, 0, ran.stderr); return JSON.parse(ran.stdout); });
    assert.deepEqual(cpp.said, js.said);
    return cpp;
  };
  assert.equal(importing(map([])).roads.cpp, 1);
  assert.equal(importing(map([]), "{ walkCrossings: [], mendShortTurns: true }").roads.left, 1);
  assert.deepEqual([importing(map([way(12, [1, 99])])), importing(map([node(1, 25, 121)]))].map(({ said, roads }) => [typeof said, roads.left]), [["string", 1], ["string", 1]]);
});

test("a stored plan of JavaScript is none for the C++, nor that of another addon; the check stores nothing", t => {
  const directory = scratch(t), plans = join(directory, "plans"), addon = standIn(directory), other = join(directory, "other.cjs");
  writeFileSync(other, `${readFileSync(addon, "utf8")}// another\n`);
  const keep = env => run(`import { cachedPlan } from "./port/plan-cache.mjs";
    console.log(cachedPlan(Buffer.from("a map"), { origin: { lat: 25, lon: 121 } }, {}, { make: () => ({}) }).cached);`, { JUNCTION_PLAN_CACHE: plans, ...env }).stdout.trim();
  const cpp = { JUNCTION_MAP_STEP: "cpp", JUNCTION_MAP_ADDON: addon };
  assert.deepEqual([{}, {}, cpp, cpp, { ...cpp, JUNCTION_MAP_ADDON: other }].map(keep), ["false", "true", "false", "true", "false"]);
  assert.equal(readdirSync(plans).length, 3);
  assert.equal(keep({ ...cpp, JUNCTION_MAP_STEP: "check" }), "false");
  assert.equal(readdirSync(plans).length, 3);
});
