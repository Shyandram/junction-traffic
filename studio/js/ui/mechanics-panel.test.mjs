import assert from "node:assert/strict";
import test from "node:test";

import { CONTACT_KIND_LABELS, sourceProblem } from "./mechanics-panel.js";

test("sourceProblem explains why a source cannot be charted, and accepts a replay", () => {
  assert.match(sourceProblem(null), /還沒有開啟/u);
  assert.match(sourceProblem({ kind: "core-sandbox", frames: [] }), /不是重播檔/u);
  assert.match(sourceProblem({ kind: "replay", frames: [] }), /不是重播檔/u);
  assert.equal(sourceProblem({ kind: "replay", frames: [{}] }), null);
});

test("every contact kind the core writes has a plain label", () => {
  for (const kind of ["rear_end", "head_on", "side", "pedestrian", "object"]) assert.ok(CONTACT_KIND_LABELS[kind], kind);
});
