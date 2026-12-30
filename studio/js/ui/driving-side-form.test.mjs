// What the import form shows of the driving side (research/driving-side.mjs decides it).
import assert from "node:assert/strict";
import test from "node:test";

import { drivingSideNote, savedSide, sideSelect } from "./site-preview.js";

test("the side is offered as automatic first, and a saved import without one comes back as automatic", () => {
  const before = [globalThis.document, globalThis.Node];
  globalThis.Node = class { children = []; attributes = {}; setAttribute(key, value) { this.attributes[key] = value; } append(...nodes) { this.children.push(...nodes); } };
  globalThis.document = { createElement: () => new globalThis.Node() };
  try {
    assert.deepEqual(sideSelect().children.map(option => option.attributes.value), ["", "right", "left"]);
  } finally { [globalThis.document, globalThis.Node] = before; }
  assert.equal(savedSide({}), "");
  assert.equal(savedSide({ drivingSide: "left" }), "left");
  assert.equal(savedSide({ drivingSide: "right" }), "right");
});

test("a side that was not chosen is said beside the status, known or not", () => {
  assert.match(drivingSideNote([{ code: "driving_side_unknown" }]), /無法由地點確定通行側/);
  assert.match(drivingSideNote([{ code: "inferred_lane_counts" }, { code: "driving_side_from_location" }]), /靠左通行/);
  assert.equal(drivingSideNote([{ code: "inferred_lane_counts" }]), "");
});
