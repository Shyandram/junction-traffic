import assert from "node:assert/strict";
import test from "node:test";

import { CONTACT_KIND_LABELS, sourceProblem } from "./mechanics-panel.js";

test("sourceProblem explains why a source cannot be charted, and accepts a replay", () => {
  assert.match(sourceProblem(null), /Open a recording/u);
  assert.match(sourceProblem({ kind: "core-sandbox", frames: [] }), /complete replay/u);
  assert.match(sourceProblem({ kind: "replay", frames: [] }), /complete replay/u);
  assert.equal(sourceProblem({ kind: "replay", frames: [{}] }), null);
});

test("every contact kind the core writes has a plain label", () => {
  for (const kind of ["rear_end", "head_on", "side", "pedestrian", "object"]) assert.ok(CONTACT_KIND_LABELS[kind], kind);
});

test("the panel still knows how to name a source after it has built its heading", async () => {
  const { MechanicsPanel } = await import("./mechanics-panel.js");
  const node = () => ({ append() {}, setAttribute() {}, addEventListener() {}, replaceChildren() {}, dataset: {} });
  const before = [globalThis.document, globalThis.Node];
  globalThis.document = { createElement: node, createTextNode: node };
  globalThis.Node = class {};
  try {
    const panel = new MechanicsPanel(node(), { getSource: () => null, title: source => `地點 ${source.id}` });
    assert.equal(panel.sourceName({ id: 1 }), "地點 1");
  } finally { [globalThis.document, globalThis.Node] = before; }
});
