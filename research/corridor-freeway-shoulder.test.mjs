import assert from "node:assert/strict";
import test from "node:test";

import { compareFreewayShoulders } from "./corridor-freeway-shoulder-demo.mjs";

test("a freeway shoulder and emergency refuge protect the mainline only when the whole stopped body clears it", () => {
  const [open, mainline, shoulder, overhang, refuge] = compareFreewayShoulders().runs;
  assert.deepEqual(mainline.blocked_lane_ids, ["outside"]);
  assert.deepEqual(shoulder.blocked_lane_ids, ["shoulder"]);
  assert.deepEqual(overhang.blocked_lane_ids, ["outside", "shoulder"]);
  assert.deepEqual(refuge.blocked_lane_ids, ["refuge"]);
  assert([mainline, shoulder, overhang, refuge].every(row => row.exits.inside === open.exits.inside));
  assert([shoulder, refuge].every(row => row.exits.outside === open.exits.outside));
  assert([mainline, overhang].every(row => row.exits.outside > open.exits.outside));
  assert(shoulder.exits.tow > refuge.exits.tow);
});
