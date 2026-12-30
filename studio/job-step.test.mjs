import assert from "node:assert/strict";
import test from "node:test";

import { jobStep } from "./job-step.mjs";
import { stepText, shareText } from "./js/ui/progress.js";

test("a running place job says which of its two steps it is at, with a share only where one is counted", () => {
  const job = { status: "running", entry: { id: "package-site" }, bytes: 0 };
  // All of the server's work is one step: a part of it can be too short for anybody to see, and a count must not claim one.
  assert.deepEqual(jobStep(job), { n: 1, of: 2, text: "讀地圖、算車流" });
  assert.deepEqual(jobStep({ ...job, bytes: 1 }), { n: 1, of: 2, text: "模擬" });
  assert.deepEqual(jobStep({ ...job, bytes: 1, frames: 250, expected: 1000 }), { n: 1, of: 2, text: "模擬", share: 0.25 });
  assert.equal(jobStep({ ...job, bytes: 1, frames: 2000, expected: 1000 }).share, 1);
  assert.equal(jobStep({ ...job, status: "done" }), null);
  assert.equal(jobStep({ ...job, entry: { id: "cli-x" } }), null);
});

test("the words for a step: the share is shown only when there is one, and never says done before it is", () => {
  assert.equal(stepText({ n: 3, of: 4, text: "模擬", share: 0.256 }), "步驟 3／4：模擬 25%");
  assert.equal(stepText({ n: 1, of: 4, text: "讀地圖" }), "步驟 1／4：讀地圖");
  assert.equal(shareText(0.999), "99%");
  assert.equal(shareText(undefined), "");
});
