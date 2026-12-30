import assert from "node:assert/strict";
import test from "node:test";
import { readableCrossing, readablePedestrianLight, readableSignalGroup, withRawId } from "./readable-ids.js";

test("known sandbox signal groups and crosswalks get plain names", () => {
  assert.equal(readableSignalGroup("ns"), "North–south traffic");
  assert.equal(readableSignalGroup("walk-ew"), "East–west pedestrians");
  assert.equal(readableCrossing("cross-north"), "North crosswalk");
  assert.equal(readableCrossing("cross-west"), "West crosswalk");
  assert.equal(readablePedestrianLight("walk-ew"), "East–west pedestrians · Walk");
});

test("an unknown id falls back to the raw id", () => {
  assert.equal(readableSignalGroup("minor-signal"), "minor-signal");
  assert.equal(readableCrossing("cross-NW-diag"), "cross-NW-diag");
  assert.equal(readableCrossing(undefined), undefined);
  assert.equal(readablePedestrianLight("ns"), "ns");
  assert.equal(withRawId("North crosswalk", "cross-north"), "North crosswalk（cross-north）");
  assert.equal(withRawId("x", "x"), "x");
});
