// Side-effect-free grids and hex helpers shared by golden-generate.mjs and the tests.
// Everything here is a test fixture, not a model value.

const view = new DataView(new ArrayBuffer(8));

// 16 lowercase hex characters: the big-endian IEEE-754 bytes of a double.
export function hexOfDouble(value) {
  view.setFloat64(0, value, false);
  let out = "";
  for (let i = 0; i < 8; i++) out += view.getUint8(i).toString(16).padStart(2, "0");
  return out;
}

export function doubleOfHex(text) {
  if (!/^[0-9a-f]{16}$/.test(text)) throw new Error(`bad hex double "${text}"`);
  for (let i = 0; i < 8; i++) view.setUint8(i, parseInt(text.slice(i * 2, i * 2 + 2), 16));
  return view.getFloat64(0, false);
}

// 2^-k for k = 2..53 by repeated halving (no `**`), exact.
export const DYADIC = (() => { // test fixture, not a model value
  const out = [];
  let v = 0.25;
  for (let k = 2; k <= 53; k++) { out.push(v); v = v / 2; }
  return Object.freeze(out);
})();

// 267 probabilities: a uniform midpoint grid, both dyadic tails, and three fixed points.
export const U = (() => { // test fixture, not a model value
  const out = [];
  for (let k = 0; k < 160; k++) out.push((k + 0.5) / 160);
  for (const d of DYADIC) out.push(d);
  for (const d of DYADIC) out.push(1 - d);
  out.push(0.075, 0.925, 0.5);
  return Object.freeze(out);
})();

// 401 abscissae over [-40, 40], reaching every Cody branch.
export const X = Object.freeze(Array.from({ length: 401 }, (_, k) => (k - 200) / 5)); // test fixture, not a model value

// Fixture intervals for the truncated standard normal.
export const TRUNC_INTERVALS = Object.freeze({ // test fixture, not a model value
  "-1_2": Object.freeze([-1, 2]),
  "2_6": Object.freeze([2, 6]),
  "-6_-2": Object.freeze([-6, -2]),
  "-0.5_0.5": Object.freeze([-0.5, 0.5]),
  "-0.001_40": Object.freeze([-0.001, 40]),
  "6_7": Object.freeze([6, 7]),
  "30_31": Object.freeze([30, 31]),
  "40_41": Object.freeze([40, 41]),
});
