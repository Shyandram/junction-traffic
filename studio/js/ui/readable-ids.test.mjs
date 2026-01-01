import assert from "node:assert/strict";
import test from "node:test";
import { readableCrossing, readablePedestrianLight, readableSignalGroup, withRawId } from "./readable-ids.js";

test("known sandbox signal groups and crosswalks get plain names", () => {
  assert.equal(readableSignalGroup("ns"), "南北向車流");
  assert.equal(readableSignalGroup("walk-ew"), "東西向行人");
  assert.equal(readableCrossing("cross-north"), "北側行穿線");
  assert.equal(readableCrossing("cross-west"), "西側行穿線");
  assert.equal(readablePedestrianLight("walk-ew"), "東西向行人綠燈");
});

test("an unknown id falls back to the raw id", () => {
  assert.equal(readableSignalGroup("minor-signal"), "minor-signal");
  assert.equal(readableCrossing("cross-NW-diag"), "cross-NW-diag");
  assert.equal(readableCrossing(undefined), undefined);
  assert.equal(readablePedestrianLight("ns"), "ns");
  assert.equal(withRawId("北側行穿線", "cross-north"), "北側行穿線（cross-north）");
  assert.equal(withRawId("x", "x"), "x");
});
