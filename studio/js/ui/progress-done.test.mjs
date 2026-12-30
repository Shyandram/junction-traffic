import assert from "node:assert/strict";
import test from "node:test";

import { openedText } from "./progress.js";

test("a finished job says one thing at a time, and is not called open before its replay is", () => {
  assert.equal(openedText(undefined), "步驟 2／2：準備畫面…");
  assert.equal(openedText(true), "完成，重播已開啟。");
  assert.equal(openedText(false), "模擬完成，重播沒有打開。");
});
