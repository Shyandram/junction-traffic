import assert from "node:assert/strict";
import test from "node:test";

import { areaText } from "./ui/site-preview.js";
import { distanceText } from "./units.js";

test("a half width is shown in the units it is typed in", () => {
  assert.equal(distanceText(150, "TW"), "150 公尺");
  assert.equal(distanceText(150, "GB"), "164 碼");
  assert.equal(distanceText(150, "US"), "492 英尺");
  assert.equal(areaText({ half_size_m: 80 }, "GB"), "半寬 87 碼");
});
