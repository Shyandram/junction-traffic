import assert from "node:assert/strict";
import test from "node:test";
import { SHOP_FLOATS, ShopSignLayer, shopMesh, shopSpec , SHOP_STYLES, paintShop } from "./shop-sign-layer.js";

const tiles = signs => new Map(signs.map(s => [JSON.stringify(shopSpec(s).spec), { x: 0, y: 0, w: 100, h: 50 }]));
const vertices = data => Array.from({ length: data.length / SHOP_FLOATS }, (_, i) => {
  const [x, y, z, nx, ny, nz, u, v, kind] = data.slice(i * SHOP_FLOATS, i * SHOP_FLOATS + SHOP_FLOATS);
  return { at: [x, y, z], n: [nx, ny, nz], u, v, kind };
});
const fascia = { kind: "fascia", center: [0, 8, 3], u: [1, 0], out: [0, -1], w: 4, h: 1, depth: 0.12, vertical: false, text: "早餐店", bg: "#ffffff", fg: "#000000", lit: true };
const blade = { kind: "blade", center: [3, 7.6, 5], u: [0, -1], out: [0, -1], w: 0.7, h: 3, depth: 0.18, vertical: true, text: "牙醫診所", bg: "#1c4f9c", fg: "#ffffff", lit: false };

test("a flat sign is a box on the wall whose lettering reads left to right from the street", () => {
  const list = vertices(shopMesh([fascia], tiles([fascia])));
  assert(list.every(v => Math.abs(v.at[0]) <= 2.001 && v.at[1] >= 7.939 && v.at[1] <= 8.061 && v.at[2] >= 2.499 && v.at[2] <= 3.501));
  const front = list.filter(v => v.kind !== 2);
  assert.equal(front.length, 6, "one lettered face, to the street");
  assert(front.every(v => v.n[1] === -1 && v.kind === 1), "lit");
  // Seen from the south the viewer's right is east, the top of the tile is the top of the sign.
  for (const v of front) { assert.equal(v.u > 0.001, v.at[0] > 0); assert.equal(v.v > 0.001, v.at[2] < 3); }
});

test("a sign standing out from the wall is lettered on both sides, unlit ones are not marked as lit", () => {
  const list = vertices(shopMesh([blade], tiles([blade])));
  const faces = list.filter(v => v.kind !== 2);
  assert.equal(faces.length, 12);
  assert.deepEqual([...new Set(faces.map(v => v.kind))], [0]);
  assert.deepEqual([...new Set(faces.map(v => Math.round(v.n[0])))].sort(), [-1, 1]);
  for (const side of [-1, 1]) for (const v of faces.filter(v => Math.round(v.n[0]) === side))
    // Looking against the normal, the viewer's right is (-n.y, n.x).
    assert.equal(v.u > 0.001, side * (v.at[1] - 7.6) > 0);
});

test("signs with the same words and size share one picture", () => {
  assert.deepEqual(shopSpec(fascia).spec, shopSpec({ ...fascia, center: [9, 9, 9], w: 4.05 }).spec);
  assert.notDeepEqual(shopSpec(fascia).spec, shopSpec({ ...fascia, text: "藥局" }).spec);
});

test("with the layer switched off nothing is drawn", () => {
  const layer = Object.assign(Object.create(ShopSignLayer.prototype), { count: 6, control: 0 });
  const never = () => assert.fail("drawn");
  layer.drawLit(never, false, false);
  layer.drawDepth(null, false);
});

test("each style has its own picture, and every one writes the whole name", () => {
  const sign = { text: "摩斯漢堡", vertical: false, bg: "#ffffff", fg: "#c00000", w: 4, h: 1 };
  assert.notEqual(JSON.stringify(shopSpec({ ...sign, style: "tab" }).spec), JSON.stringify(shopSpec({ ...sign, style: "band" }).spec));
  for (const vertical of [false, true]) for (const style of SHOP_STYLES) {
    const written = [], ctx = new Proxy({}, { get: (_, name) => name === "fillText" ? text => written.push(text) : () => {}, set: () => true });
    paintShop(ctx, { x: 0, y: 0, w: vertical ? 80 : 400, h: vertical ? 400 : 100 }, { ...sign, vertical, style });
    assert.equal(written.join(""), sign.text, `${style} ${vertical}`);
  }
});

test("painting many signs is done a picture at a time, and they appear only when all are painted", () => {
  const nothing = new Proxy({}, { get: () => () => ({}), set: () => true });
  const gl = new Proxy({ getParameter: () => 4096, getExtension: () => null }, { get: (own, name) => own[name] ?? (() => ({})) });
  globalThis.document = { createElement: () => ({ getContext: () => nothing }) };
  try {
    const layer = Object.assign(Object.create(ShopSignLayer.prototype), { gl, count: 0, signs: [] });
    const steps = layer.setSignsSteps([fascia, blade]);
    let pieces = 0;
    while (!steps.next().done) { pieces++; assert.equal(layer.count, 0); }
    assert(pieces >= 2 && layer.count > 0);
  } finally { delete globalThis.document; }
});
