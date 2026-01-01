import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DYADIC, U, X, doubleOfHex, hexOfDouble } from "./golden-grid.mjs";
import { erfc, normalCdf, ppnd16 } from "./normal.js";

const golden = JSON.parse(readFileSync(new URL("./golden-vectors.json", import.meta.url), "utf8"));

test("AS241 coefficients match the published hash sums", () => {
  // Read the coefficients from the library source text, so the transcription itself is what is checked.
  const source = readFileSync(new URL("./normal.js", import.meta.url), "utf8");
  const section = source.slice(source.indexOf("const SPLIT1"), source.indexOf("export function ppnd16"));
  const values = {};
  for (const m of section.matchAll(/\b([A-F][0-7])\s*=\s*([0-9][0-9.]*e[+-]?\d+)/g)) values[m[1]] = Number(m[2]);
  const mantissa = c => c / 10 ** Math.floor(Math.log10(c));
  const sum = names => names.reduce((total, name) => total + mantissa(values[name]), 0);
  const names = (letter, from, to) => Array.from({ length: to - from + 1 }, (_, i) => `${letter}${from + i}`);
  assert.equal(Object.keys(values).length, 8 + 7 + 8 + 7 + 8 + 7);
  assert.ok(Math.abs(sum([...names("A", 0, 7), ...names("B", 1, 7)]) - 55.8831928806149014439) < 1e-12); // published hash sum AB
  assert.ok(Math.abs(sum([...names("C", 0, 7), ...names("D", 1, 7)]) - 49.33206503301610289036) < 1e-12); // published hash sum CD
  assert.ok(Math.abs(sum([...names("E", 0, 7), ...names("F", 1, 7)]) - 47.52583317549289671629) < 1e-12); // published hash sum EF
});

test("ppnd16(0.5) is +0 and ppnd16 is exactly antisymmetric on dyadic u", () => {
  assert.ok(Object.is(ppnd16(0.5), 0));
  for (const u of DYADIC) assert.equal(ppnd16(1 - u), -ppnd16(u));
});

test("normalCdf inverts ppnd16 across the grid", () => {
  for (const u of U) {
    const z = ppnd16(u);
    const tail = u <= 0.5 ? normalCdf(z) : normalCdf(-z);
    const want = u <= 0.5 ? u : 1 - u;
    assert.ok(Math.abs(tail - want) <= 1e-13 * want, `u=${u}`);
  }
});

test("erfc symmetry and fixed points", () => {
  assert.equal(erfc(0), 1);
  assert.equal(erfc(30), 0);
  assert.equal(erfc(-30), 2);
  // Note: for |x| > 0.46875 this identity holds by construction (the code returns 2 - result); it is not correctness evidence.
  // x >= 0 only: for x < 0, 2 - erfc(x) cancels to 0. Exact where x > 0.46875; the inner branch within 2 ** -52.
  for (const x of X.filter(v => v >= 0)) {
    assert.ok(Math.abs(x) > 0.46875 ? erfc(-x) === 2 - erfc(x) : Math.abs(erfc(-x) - (2 - erfc(x))) <= 2 ** -52, `x=${x}`);
  }
});

test("ppnd16 and erfc match independent high-precision references", () => {
  // References from mpmath 1.3.0 at 60 digits, evaluated at the exact double of each input; observed worst error 3.7e-16.
  const P = [["0.6", "0.2533471031357997413246887"], ["0.975", "1.959963984540053855604431"], ["0.075", "-1.439531470938455934949801"],
    ["0.01", "-2.326347874040841093075096"], ["1e-5", "-4.264890793922824610233749"], ["1e-10", "-6.361340902404056199100397"],
    ["1e-11", "-6.706023155495136296102194"], ["1e-20", "-9.262340089798407579572095"], ["1e-100", "-21.27345356096532429417952"],
    ["1e-300", "-37.04709629936119923654704"]];
  const E = [["0.1", "0.8875370839817151015952877"], ["0.46875", "0.5073865267820620084118239"], ["0.5", "0.4795001221869534623172533"],
    ["1", "0.1572992070502851306587794"], ["2", "0.004677734981047265837930744"], ["4", "1.541725790028001885215967e-8"],
    ["4.5", "1.96616044154288747627916e-10"], ["5", "1.537459794428034850188343e-12"], ["10", "2.088487583762544757000786e-45"],
    ["20", "5.395865611607900928934999e-176"], ["26", "5.663192408856142846475728e-296"], ["-1", "1.842700792949714869341221"],
    ["-5", "1.999999999998462540205572"]];
  for (const [x, want] of P) assert.ok(Math.abs(ppnd16(Number(x)) - Number(want)) <= 6e-16 * Math.abs(Number(want)), x);
  for (const [x, want] of E) assert.ok(Math.abs(erfc(Number(x)) - Number(want)) <= 6e-16 * Math.abs(Number(want)), x);
});

test("ppnd16 rejects 0, 1, NaN and out-of-range p", () => {
  for (const p of [0, 1, -0.1, 1.1, NaN]) assert.throws(() => ppnd16(p), /ppnd16 needs 0 < p < 1/);
  assert.throws(() => erfc(NaN));
});

test("the golden grid reaches every AS241 and Cody branch", () => {
  const count = predicate => U.filter(predicate).length;
  const r = u => Math.sqrt(-Math.log(u < 0.5 ? u : 1 - u));
  assert.ok(count(u => Math.abs(u - 0.5) <= 0.425) > 0);
  assert.ok(count(u => Math.abs(u - 0.5) > 0.425 && r(u) <= 5) > 0);
  assert.ok(count(u => Math.abs(u - 0.5) > 0.425 && r(u) > 5 && u < 0.5) > 0);
  assert.ok(count(u => Math.abs(u - 0.5) > 0.425 && r(u) > 5 && u > 0.5) > 0);
  const y = x => Math.abs(x) * Math.SQRT1_2;
  const xs = predicate => X.filter(x => predicate(y(x))).length;
  assert.ok(xs(v => v <= 0.46875) > 0);
  assert.ok(xs(v => v > 0.46875 && v <= 4) > 0);
  assert.ok(xs(v => v > 4 && v < 26.543) > 0);
  assert.ok(xs(v => v >= 26.543) > 0);
});

test("golden vectors reproduce bit-exactly under Node 24", () => {
  assert.equal(process.versions.node.split(".")[0], "24", "golden vectors are pinned under Node 24 (.node-version)");
  assert.equal(golden.u.length, U.length);
  assert.equal(golden.x.length, X.length);
  assert.ok(golden.ppnd16.length >= 200 && golden.normalCdf.length >= 200);
  U.forEach((u, i) => {
    assert.ok(Object.is(doubleOfHex(golden.u[i]), u), `u[${i}]`);
    assert.equal(hexOfDouble(ppnd16(u)), golden.ppnd16[i], `ppnd16(${u})`);
  });
  X.forEach((x, i) => {
    assert.ok(Object.is(doubleOfHex(golden.x[i]), x), `x[${i}]`);
    assert.equal(hexOfDouble(normalCdf(x)), golden.normalCdf[i], `normalCdf(${x})`);
  });
});

test("hex helpers round-trip including signed zero and extremes", () => {
  for (const v of [0, -0, 1, -1.5, 2 ** -1074, 1 - 2 ** -53, Number.MAX_VALUE, Infinity]) assert.ok(Object.is(doubleOfHex(hexOfDouble(v)), v));
  assert.equal(hexOfDouble(1), "3ff0000000000000");
  assert.throws(() => doubleOfHex("zz"));
});
