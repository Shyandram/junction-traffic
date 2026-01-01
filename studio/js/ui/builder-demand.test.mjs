import assert from "node:assert/strict";
import test from "node:test";

import { compileScenario } from "../../builder/compile.mjs";
import { validateScenario } from "../../builder/scenario.mjs";
import { destinationCandidates, entryForm, mixShares, setEntryDestinations, setEntryMix, setEntryProfile } from "./builder-demand.js";
import { drawRoad, setControlType, setEntry, setRun } from "./builder-edit.js";
import { newScenario } from "./builder-model.js";
import { snapPoint } from "./builder-snap.js";

const draw = (doc, ...points) => drawRoad(doc, points.map(([x, y]) => snapPoint(doc, [x, y], { scale: 4 }))).doc;
function crossing() {
  let doc = draw(newScenario({ id: "dem" }), [-150, 0], [150, 0]);
  doc = draw(doc, [0, -150], [0, 150]);
  const centre = doc.nodes.find(node => Math.abs(node.x) < 0.01 && Math.abs(node.y) < 0.01).id;
  doc = setControlType(doc, centre, "signal").doc;
  const end = (x, y) => doc.nodes.find(node => Math.abs(node.x - x) < 0.01 && Math.abs(node.y - y) < 0.01).id;
  return { doc, west: end(-150, 0), east: end(150, 0), south: end(0, -150), north: end(0, 150) };
}
const compiled = doc => { const result = compileScenario(doc); assert.ok(result.ok, JSON.stringify(result.report.issues.filter(i => i.level === "block"))); return result; };

test("the form lists the other end nodes as destinations and shows shares of the mix", () => {
  const { doc, west, east, north, south } = crossing();
  const withEntry = setEntry(doc, west, {}).doc;
  assert.deepEqual(destinationCandidates(withEntry, west).sort(), [east, north, south].sort());
  const form = entryForm(withEntry, west);
  assert.equal(form.vehicles_per_hour, 300);
  assert.deepEqual(form.mix, [{ type: "car", weight: 1, share: 1 }, { type: "motorcycle", weight: 0, share: 0 }, { type: "heavy_vehicle", weight: 0, share: 0 }]);
  assert.equal(form.destinations.every(row => row.weight === null), true, "no ratio table until the user fills one");
  assert.deepEqual(mixShares({ mix: { car: 3, motorcycle: 1 } }).car, 0.75);
});

test("mix, destination ratios and time segments reach arrivals.json in the right numbers and proportions", () => {
  const { doc, west, east, north } = crossing();
  let d = setRun(doc, { duration_s: 600, arrival: "fixed", seed: 5 }).doc;
  d = setEntry(d, west, { vehicles_per_hour: 1200 }).doc;
  d = setEntryMix(d, west, { car: 6, motorcycle: 3, heavy_vehicle: 1 }).doc;
  d = setEntryDestinations(d, west, { [east]: 3, [north]: 1 }).doc;
  assert.equal(validateScenario(d).ok, true);
  const arrivals = compiled(d).demand;
  // fixed spacing: 1200 veh/h for 600 s = 200 vehicles (the last one that fits the 0.1 s end margin may drop)
  assert.ok(arrivals.length >= 199 && arrivals.length <= 200, `count ${arrivals.length}`);
  const share = predicate => arrivals.filter(predicate).length / arrivals.length;
  assert.ok(Math.abs(share(a => a.type === "car") - 0.6) < 0.08, "cars about 60 %");
  assert.ok(Math.abs(share(a => a.type === "motorcycle") - 0.3) < 0.08, "motorcycles about 30 %");
  assert.ok(Math.abs(share(a => a.type === "heavy_vehicle") - 0.1) < 0.06, "heavy vehicles about 10 %");
  const toNode = id => arrivals.filter(a => a.end_lane_id && d.roads.some(r => (r.to === id && a.end_lane_id.startsWith(`${r.id}:f`)) || (r.from === id && a.end_lane_id.startsWith(`${r.id}:b`)))).length / arrivals.length;
  assert.ok(Math.abs(toNode(east) - 0.75) < 0.1, `east share ${toNode(east)}`);
  assert.ok(Math.abs(toNode(north) - 0.25) < 0.1, `north share ${toNode(north)}`);

  // a time segment with factor 0 for the first half halves the count; factor 2 for the second half doubles that half
  const halved = setEntryProfile(d, west, [{ from_s: 0, until_s: 300, factor: 0 }]).doc;
  const half = compiled(halved).demand;
  assert.ok(half.length >= 99 && half.length <= 100, `half ${half.length}`);
  assert.ok(half.every(a => a.tick >= 3000), "nothing arrives before 300 s");
  const doubled = setEntryProfile(d, west, [{ from_s: 300, until_s: 600, factor: 2 }]).doc;
  assert.ok(Math.abs(compiled(doubled).demand.length - 300) <= 2);
});

test("bad input is refused and leaves the file alone; clearing removes the field", () => {
  const { doc, west, east } = crossing();
  const d = setEntry(doc, west, {}).doc;
  assert.equal(setEntryMix(d, west, { car: 0, motorcycle: 0 }).ok, false);
  assert.equal(setEntryMix(d, west, { car: -1, bus: 2 }).ok, false);
  assert.equal(setEntryMix(d, "nowhere", { car: 1 }).ok, false);
  assert.equal(setEntryProfile(d, west, [{ from_s: 10, until_s: 5, factor: 1 }]).ok, false);
  assert.equal(setEntryProfile(d, west, [{ from_s: 0, until_s: 5, factor: -1 }]).ok, false);
  const withDest = setEntryDestinations(d, west, { [east]: 2 }).doc;
  assert.deepEqual(withDest.demand.entries[0].destinations, { [east]: 2 });
  assert.equal(setEntryDestinations(withDest, west, { [east]: 0 }).doc.demand.entries[0].destinations, undefined, "all-zero ratios clear the table (even split)");
  assert.equal(setEntryDestinations(withDest, west, null).doc.demand.entries[0].destinations, undefined);
  assert.equal(setEntryProfile(setEntryProfile(d, west, [{ from_s: 0, until_s: 5, factor: 2 }]).doc, west, []).doc.demand.entries[0].profile, undefined);
  assert.equal(setEntryDestinations(d, west, { [west]: 1 }).ok, false, "an entry cannot send traffic to itself");
});
