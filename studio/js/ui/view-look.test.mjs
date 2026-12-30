import test from "node:test";
import assert from "node:assert/strict";
import { BASE_LOOK, REAL_LOOK, chosenLook, lookFor, paintMode, softwareRenderer, pictureNote, LOOK_REASONS } from "./view-look.js";

const gpu = "ANGLE (NVIDIA, Vulkan 1.3 (NVIDIA GeForce RTX 3090), NVIDIA)";
const soft = "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)";

test("a real place opens in the realistic view; everything else keeps the present default", () => {
  assert.deepEqual(lookFor({ chosen: {}, place: true, renderer: gpu }), { look: REAL_LOOK, reason: null });
  assert.deepEqual(lookFor({ chosen: {}, place: false, renderer: gpu }), { look: BASE_LOOK, reason: null });
});

test("without a usable GPU, or when realism fails to start, a real place stays simple and says why", () => {
  for (const name of [soft, "llvmpipe (LLVM 15.0.7, 256 bits)", "Microsoft Basic Render Driver"]) assert.ok(softwareRenderer(name), name);
  assert.ok(!softwareRenderer(gpu));
  assert.ok(!softwareRenderer(""), "a browser that names no renderer is not called software");
  assert.deepEqual(lookFor({ chosen: {}, place: true, renderer: soft }), { look: BASE_LOOK, reason: "software" });
  assert.deepEqual(lookFor({ chosen: {}, place: true, renderer: gpu, failed: true }), { look: BASE_LOOK, reason: "failed" });
  assert.deepEqual(lookFor({ chosen: { realism: true }, place: false, renderer: gpu, failed: true }), { look: BASE_LOOK, reason: "failed" });
  assert.equal(lookFor({ chosen: {}, place: false, renderer: soft }).reason, null);
});

test("what the user set by hand stays theirs, per setting", () => {
  assert.deepEqual(lookFor({ chosen: { colorMode: "state" }, place: true, renderer: gpu }).look, { ...REAL_LOOK, colorMode: "state" });
  // Realism switched off by hand: the untouched settings follow the simple view, not the realistic one.
  assert.deepEqual(lookFor({ chosen: { realism: false }, place: true, renderer: gpu }), { look: BASE_LOOK, reason: null });
  assert.deepEqual(lookFor({ chosen: { realism: true }, place: true, renderer: soft }), { look: REAL_LOOK, reason: null });
  assert.deepEqual(lookFor({ chosen: { realism: true }, place: false, renderer: gpu }).look, { ...BASE_LOOK, realism: true, colorMode: "natural" });
});

test("a picked 車種 colouring shows the type colours with realism on too", () => {
  assert.equal(lookFor({ chosen: { colorMode: "type" }, place: true, renderer: gpu }).look.colorMode, "type");
  assert.equal(paintMode({ realism: true, colorMode: "type" }), "kind", "not the word the realistic view repaints");
  for (const look of [{ realism: false, colorMode: "type" }, { realism: true, colorMode: "state" }, { realism: true, colorMode: "natural" }]) assert.equal(paintMode(look), look.colorMode);
});

test("settings saved before the chosen record: an old default such as realism false is not a choice", () => {
  assert.deepEqual(chosenLook({ realism: false, colorMode: "type", tier: "minimal", showScenery: true }), {});
  assert.deepEqual(chosenLook({ realism: true, colorMode: "type", tier: "detailed", showScenery: false }), { realism: true, tier: "detailed", showScenery: false });
  assert.deepEqual(chosenLook({}), {});
});

test("once the record exists it alone says what was chosen, an old default included", () => {
  assert.deepEqual(chosenLook({ realism: false, chosen: { realism: false } }), { realism: false });
  assert.deepEqual(chosenLook({ realism: true, chosen: {} }), {});
});

test("the drive panel's line says which picture is on and, when it is the simple one, why", () => {
  const note = input => pictureNote(lookFor(input));
  assert.equal(note({ chosen: {}, place: true, renderer: "NVIDIA" }), "Detailed view. Assist and Surround are schematic.");
  assert.equal(note({ chosen: {}, place: true, renderer: "Google SwiftShader" }), `Simple view · ${LOOK_REASONS.software}`);
  assert.equal(note({ chosen: {}, place: true, renderer: "NVIDIA", failed: true }), `Simple view · ${LOOK_REASONS.failed}`);
  assert.equal(note({ chosen: { realism: false }, place: true, renderer: "NVIDIA" }), "Simple view (your selection).");
});
