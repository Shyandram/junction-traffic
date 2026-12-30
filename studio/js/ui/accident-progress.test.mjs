import assert from "node:assert/strict";
import test from "node:test";

import { accidentData } from "./accident-section.js";

test("working through a long replay for its accidents says how far it is", async () => {
  const source = { stepSeconds: 0.1, scenes: [], frames: Array.from({ length: 450 }, (_, i) => ({ line: JSON.stringify({ observation: { tick: i, agents: [] }, events: [] }) })) };
  const said = [];
  await accidentData(source, { onProgress: (done, total) => said.push(`${done}/${total}`) });
  assert.deepEqual(said, ["200/450", "400/450"]);
});
