import assert from "node:assert/strict";
import test from "node:test";

import { PlaceDriveSource } from "./place-drive.js";

test("the answer that ends a drive, without the car in it, leaves what was last said of the car", () => {
  const drive = { observations: new Map(), violations: [], frames: [{ time: 3 }], ingest() {}, end: null };
  const take = reply => PlaceDriveSource.prototype.take.call(drive, reply);
  take({ frame: { observation: { tick: 1 } }, obs: { ego: { speed_mps: 4 } } });
  take({ frame: { observation: { tick: 2 } }, obs: { ego: null }, end: { reason: "goal_reached" } });
  assert.deepEqual([...drive.observations.values()], [{ ego: { speed_mps: 4 } }]);
  assert.equal(drive.end, "goal_reached");
});
