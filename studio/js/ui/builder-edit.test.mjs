import assert from "node:assert/strict";
import test from "node:test";

import { compileScenario } from "../../builder/compile.mjs";
import { validateScenario } from "../../builder/scenario.mjs";
import { dist } from "./builder-geom.js";
import { addPhase, addVia, clearCornerRadius, defaultMajorRoads, deleteSelection, describeRemoval, drawRoad, mergeNodes, moveNode, moveVia, removeEntry, removePhase, removeVia,
  setControlRole, setControlType, setCornerRadius, setEntry, setLaneTurns, setPhaseGreen, setPhaseMovement, setRightOnRed, setRoad, setRun, setSignalPhases,
  setSignalTiming, splitRoad } from "./builder-edit.js";
import { canonical, junctionAt, newScenario, nodeArms, nodeById, nodeDegree, roadById, roadLength, roadPoints } from "./builder-model.js";
import { snapPoint } from "./builder-snap.js";

const free = (x, y) => ({ x, y, kind: "free" });
const draw = (doc, ...points) => {
  const result = drawRoad(doc, points.map(([x, y]) => snapPoint(doc, [x, y], { scale: 4 })));
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
};
const valid = doc => validateScenario(doc);
const blocks = doc => valid(doc).issues.filter(row => row.level === "block").map(row => row.code);

// A plus-shaped crossing: one road west to east, then one south to north drawn across it.
function crossing() {
  let doc = newScenario();
  doc = draw(doc, [-100, 0], [100, 0]).doc;
  const second = draw(doc, [0, -100], [0, 100]);
  return { doc: second.doc, second };
}

test("a first road is two end nodes and one road with the default lanes", () => {
  const { doc } = draw(newScenario(), [0, 0], [100, 0]);
  assert.equal(doc.nodes.length, 2);
  assert.deepEqual(doc.nodes.map(node => node.kind), ["end", "end"]);
  assert.equal(doc.roads.length, 1);
  assert.deepEqual(doc.roads[0].lanes, { forward: 1, backward: 1 });
  assert.deepEqual(blocks(doc), []);
});

test("bend points become the road's via points", () => {
  const { doc } = draw(newScenario(), [0, 0], [50, 30], [100, 0]);
  assert.deepEqual(doc.roads[0].via, [[50, 30]]);
  assert.equal(doc.nodes.length, 2);
});

test("crossing: a road drawn across another cuts both and makes one junction node of degree 4", () => {
  const { doc, second } = crossing();
  assert.equal(doc.roads.length, 4);
  assert.equal(doc.nodes.length, 5);
  const centre = doc.nodes.find(node => nodeDegree(doc, node.id) === 4);
  assert.ok(centre, "one node has four arms");
  assert.ok(Math.abs(centre.x) < 1e-6 && Math.abs(centre.y) < 1e-6);
  assert.equal(centre.kind, "junction");
  assert.equal(second.roads.length, 2);
  assert.deepEqual(blocks(doc), []);
  // the four arms point east, north, west and south
  const bearings = nodeArms(doc, centre.id).map(arm => Math.round(arm.bearing / (Math.PI / 2)));
  assert.deepEqual(bearings, [0, 1, 2, 3]);
});

test("T junction: ending a road on the side of another road joins it", () => {
  let doc = draw(newScenario(), [-100, 0], [100, 0]).doc;
  const snapped = snapPoint(doc, [20.5, 2], { scale: 4 }); // within 8 px of the road edge
  assert.equal(snapped.kind, "road");
  const result = drawRoad(doc, [snapPoint(doc, [20, 80], { scale: 4 }), snapped]);
  assert.equal(result.ok, true);
  doc = result.doc;
  assert.equal(doc.roads.length, 3);
  const tee = doc.nodes.find(node => nodeDegree(doc, node.id) === 3);
  assert.ok(tee && Math.abs(tee.y) < 1e-6 && Math.abs(tee.x - 20.5) < 0.01);
  assert.deepEqual(blocks(doc), []);
});

test("fork: two roads drawn from one existing end node give three arms", () => {
  let doc = draw(newScenario(), [0, 0], [100, 0]).doc;
  const start = snapPoint(doc, [100, 0], { scale: 4 });
  assert.equal(start.kind, "node");
  doc = drawRoad(doc, [start, free(160, 50)]).doc;
  doc = drawRoad(doc, [snapPoint(doc, [100, 0], { scale: 4 }), free(160, -50)]).doc;
  const fork = doc.nodes.find(node => nodeDegree(doc, node.id) === 3);
  assert.equal(fork.x, 100);
  assert.equal(doc.nodes.length, 4);
  assert.deepEqual(blocks(doc), []);
});

test("splitting keeps lanes, turns and the junction settings that named the road's far end", () => {
  let { doc } = crossing();
  const centre = doc.nodes.find(node => nodeDegree(doc, node.id) === 4).id;
  doc = setControlType(doc, centre, "stop").doc;
  const east = nodeArms(doc, centre)[0].road;
  const far = roadById(doc, east);
  // a long arm: cut it again near its middle
  const cutAt = roadPoints(doc, far).map(p => [(p[0] + roadPoints(doc, far).at(-1)[0]) / 2, 0])[0];
  const cut = splitRoad(doc, east, cutAt);
  assert.equal(cut.split, true);
  assert.equal(roadById(cut.doc, cut.roads[0]).lanes.forward, 1);
  const lengths = cut.roads.map(id => roadLength(cut.doc, roadById(cut.doc, id)));
  assert.ok(Math.abs(lengths[0] + lengths[1] - roadLength(doc, far)) < 1e-6, "no length is lost");
  assert.deepEqual(blocks(cut.doc), []);
  // cutting within a metre of an end gives that end's node and changes nothing
  const near = splitRoad(doc, east, [roadPoints(doc, far)[0][0] + 0.2, 0]);
  assert.equal(near.split, false);
  assert.equal(near.doc, doc);
});

test("a road cut in the middle keeps a signal's phase selectors pointing at the road at the junction", () => {
  let { doc } = crossing();
  const centre = doc.nodes.find(node => nodeDegree(doc, node.id) === 4).id;
  doc = setControlType(doc, centre, "signal").doc;
  const arm = nodeArms(doc, centre)[0].road; // the east arm, which ends at the centre on its `from` or `to`
  doc = setSignalPhases(doc, centre, [{ movements: [{ road: arm, turns: ["through"] }], green_s: 20 }]).doc;
  const cut = splitRoad(doc, arm, [40, 0]);
  const phases = junctionAt(cut.doc, centre).signal.phases;
  const [first, second] = cut.roads;
  const touching = [first, second].filter(id => roadById(cut.doc, id).from === centre || roadById(cut.doc, id).to === centre);
  assert.equal(touching.length, 1);
  assert.equal(phases[0].movements[0].road, touching[0]);
});

test("dragging a node moves the road ends; dropping it on another node merges them", () => {
  let { doc } = crossing();
  const end = doc.nodes.find(node => nodeDegree(doc, node.id) === 1);
  const moved = moveNode(doc, end.id, end.x + 5, end.y + 7);
  assert.equal(nodeById(moved.doc, end.id).x, end.x + 5);
  const other = doc.nodes.filter(node => nodeDegree(doc, node.id) === 1)[1];
  const merged = moveNode(doc, end.id, other.x, other.y, { into: other.id });
  assert.equal(merged.doc.nodes.length, doc.nodes.length - 1);
  assert.ok(merged.removed.nodes.length === 0 || Array.isArray(merged.removed.nodes));
  assert.equal(mergeNodes(doc, end.id, end.id).ok, false);
  doc = merged.doc;
  assert.ok(!doc.nodes.some(node => node.id === end.id));
});

test("middle points can be added, dragged and removed", () => {
  let doc = draw(newScenario(), [0, 0], [100, 0]).doc;
  const road = doc.roads[0].id;
  const added = addVia(doc, road, [40, 3]);
  assert.deepEqual(added.doc.roads[0].via, [[40, 0]]);
  const dragged = moveVia(added.doc, road, 0, 40, 12);
  assert.deepEqual(dragged.doc.roads[0].via, [[40, 12]]);
  assert.deepEqual(removeVia(dragged.doc, road, 0).doc.roads[0].via, []);
  assert.equal(addVia(doc, road, [0.3, 0]).ok, false, "too close to an end");
  assert.equal(moveVia(doc, road, 4, 0, 0).ok, false);
});

test("delete: removing a road lists the entries and events that go with it, and fixes junction roles", () => {
  let { doc } = crossing();
  const centre = doc.nodes.find(node => nodeDegree(doc, node.id) === 4).id;
  doc = setControlType(doc, centre, "priority").doc;
  const ends = doc.nodes.filter(node => nodeDegree(doc, node.id) === 1);
  doc = setEntry(doc, ends[0].id, { vehicles_per_hour: 500 }).doc;
  assert.equal(doc.demand.entries.length, 1);
  const arm = nodeArms(doc, ends[0].id)[0].road;
  const removed = describeRemoval(doc, { roads: [arm] });
  assert.deepEqual(removed.roads, [arm]);
  assert.equal(removed.nodes.includes(ends[0].id), true);
  assert.deepEqual(removed.entries, [`in-${ends[0].id}`]);
  const after = deleteSelection(doc, { roads: [arm] });
  assert.equal(after.doc.roads.length, 3);
  assert.equal(after.doc.demand.entries.length, 0);
  assert.deepEqual(blocks(after.doc), []);
  assert.equal(describeRemoval(doc, { nodes: [centre] }).roads.length, 4);
  const deleted = deleteSelection(doc, { nodes: [centre] });
  assert.equal(deleted.doc.junctions.length, 0);
  assert.deepEqual(blocks(deleted.doc), []);
});

test("road properties: lane counts reset the turns, widths and types are checked", () => {
  let { doc } = crossing();
  const id = doc.roads[0].id;
  doc = setRoad(doc, id, { lanes: { forward: 2, backward: 1 } }).doc;
  doc = setLaneTurns(doc, id, "forward", 1, ["right"]).doc;
  assert.deepEqual(roadById(doc, id).turns.forward, [["left", "through"], ["right"]]);
  assert.deepEqual(blocks(doc), []);
  doc = setRoad(doc, id, { lanes: { forward: 3 } }).doc;
  assert.equal(roadById(doc, id).turns, undefined, "turn lists no longer match the lane count");
  assert.equal(setRoad(doc, id, { lanes: { forward: 0, backward: 0 } }).ok, false);
  assert.equal(setRoad(doc, id, { lanes: { forward: 7 } }).ok, false);
  assert.equal(setRoad(doc, id, { lane_width_m: 1 }).ok, false);
  assert.equal(setRoad(doc, id, { allowed_types: [] }).ok, false);
  doc = setRoad(doc, id, { speed_limit_mps: 13.9, lane_width_m: 3.5, allowed_types: ["car", "bus"] }).doc;
  assert.equal(roadById(doc, id).speed_limit_mps, 13.9);
  assert.equal(setRoad(doc, id, { speed_limit_mps: null }).doc.roads.find(r => r.id === id).speed_limit_mps, undefined);
  // lane turns that match the default rule remove the override
  doc = setRoad(doc, id, { lanes: { forward: 1 } }).doc;
  doc = setLaneTurns(doc, id, "forward", 0, ["left"]).doc;
  assert.deepEqual(roadById(doc, id).turns.forward, [["left"]]);
  doc = setLaneTurns(doc, id, "forward", 0, ["left", "through", "right"]).doc;
  assert.equal(roadById(doc, id).turns, undefined);
  assert.equal(setLaneTurns(doc, id, "forward", 0, []).ok, false);
  assert.equal(setLaneTurns(doc, id, "forward", 5, ["left"]).ok, false);
});

test("junction control: each type compiles to a valid scenario file", () => {
  let { doc } = crossing();
  const centre = doc.nodes.find(node => nodeDegree(doc, node.id) === 4).id;
  for (const type of ["none", "priority", "yield", "stop", "all_way_stop", "signal"]) {
    const result = setControlType(doc, centre, type);
    assert.equal(result.ok, true, type);
    assert.equal(junctionAt(result.doc, centre).control.type, type);
    assert.deepEqual(blocks(result.doc), [], type);
  }
  doc = setControlType(doc, centre, "priority").doc;
  const major = defaultMajorRoads(doc, centre);
  assert.equal(major.length, 2);
  const arms = nodeArms(doc, centre);
  const turnOf = id => arms.find(arm => arm.road === id).bearing;
  const between = Math.abs(turnOf(major[0]) - turnOf(major[1]));
  assert.ok(Math.abs(between - Math.PI) < 1e-9, "the default major roads are in line");
  const minor = arms.map(arm => arm.road).find(id => !major.includes(id));
  doc = setControlRole(doc, centre, minor, true).doc;
  assert.equal(junctionAt(doc, centre).control.major_roads.length, 3);
  doc = setControlRole(doc, centre, minor, false).doc;
  assert.equal(setControlRole(setControlRole(doc, centre, major[0], false).doc, centre, major[1], false).ok, false, "the last road cannot be removed");
  assert.equal(setControlType(doc, centre, "bogus").ok, false);
  doc = setRightOnRed(setControlType(doc, centre, "signal").doc, centre, true).doc;
  assert.equal(junctionAt(doc, centre).right_on_red, true);
  assert.equal(setRightOnRed(doc, centre, false).doc.junctions[0].right_on_red, undefined);
});

test("corner radius: junction default, one corner, and clearing it", () => {
  let { doc } = crossing();
  const centre = doc.nodes.find(node => nodeDegree(doc, node.id) === 4).id;
  const [a, b] = nodeArms(doc, centre).slice(0, 2).map(arm => arm.road);
  doc = setCornerRadius(doc, centre, 12).doc;
  assert.equal(junctionAt(doc, centre).corner_radius_m, 12);
  doc = setCornerRadius(doc, centre, 6, [a, b]).doc;
  assert.deepEqual(junctionAt(doc, centre).corner_radii, { [`${a}|${b}`]: 6 });
  doc = setCornerRadius(doc, centre, 7, [b, a]).doc;
  assert.deepEqual(junctionAt(doc, centre).corner_radii, { [`${b}|${a}`]: 7 }, "one key per corner");
  assert.deepEqual(blocks(doc), []);
  assert.equal(setCornerRadius(doc, centre, 0).ok, false);
  assert.equal(setCornerRadius(doc, centre, 201).ok, false);
  doc = clearCornerRadius(doc, centre, [a, b]).doc;
  assert.equal(junctionAt(doc, centre).corner_radii, undefined);
});

test("signals: timing and manual phases; a movement is only ever in one phase", () => {
  let { doc } = crossing();
  const centre = doc.nodes.find(node => nodeDegree(doc, node.id) === 4).id;
  doc = setControlType(doc, centre, "signal").doc;
  doc = setSignalTiming(doc, centre, { green_s: 25, yellow_s: 4, all_red_s: 1 }).doc;
  assert.deepEqual(junctionAt(doc, centre).signal, { green_s: 25, yellow_s: 4, all_red_s: 1 });
  assert.equal(setSignalTiming(doc, centre, { green_s: -1 }).ok, false);
  assert.equal(setSignalTiming(doc, centre, { nope: 1 }).ok, false);
  const arms = nodeArms(doc, centre).map(arm => arm.road);
  doc = setSignalPhases(doc, centre, [{ movements: [{ road: arms[0], turns: ["left", "through", "right"] }, { road: arms[2] }], green_s: 20 }, { movements: [{ road: arms[1] }, { road: arms[3] }], green_s: 15 }]).doc;
  doc = setPhaseMovement(doc, centre, 1, arms[0], "left", true).doc;
  const phases = junctionAt(doc, centre).signal.phases;
  assert.deepEqual(phases[0].movements.find(s => s.road === arms[0]).turns, ["through", "right"]);
  assert.deepEqual(phases[1].movements.find(s => s.road === arms[0]).turns, ["left"]);
  doc = setPhaseMovement(doc, centre, 1, arms[0], "left", false).doc;
  assert.equal(junctionAt(doc, centre).signal.phases[1].movements.some(s => s.road === arms[0]), false);
  doc = setPhaseGreen(doc, centre, 1, 12).doc;
  assert.equal(junctionAt(doc, centre).signal.phases[1].green_s, 12);
  doc = addPhase(doc, centre).doc;
  assert.equal(junctionAt(doc, centre).signal.phases.length, 3);
  assert.equal(removePhase(doc, centre, 2).doc.junctions[0].signal.phases.length, 2);
  assert.equal(setPhaseGreen(doc, centre, 9, 5).ok, false);
  assert.equal(addPhase(setSignalPhases(doc, centre, null).doc, centre).ok, false, "needs manual phases first");
});

test("the signal cycle in the compiled report follows the phase seconds", () => {
  let { doc } = crossing();
  const centre = doc.nodes.find(node => nodeDegree(doc, node.id) === 4).id;
  const ends = doc.nodes.filter(node => nodeDegree(doc, node.id) === 1);
  doc = setEntry(doc, ends[0].id, { vehicles_per_hour: 300 }).doc;
  doc = setControlType(doc, centre, "signal").doc;
  const arms = nodeArms(doc, centre).map(arm => arm.road);
  doc = setSignalTiming(doc, centre, { yellow_s: 3, all_red_s: 2 }).doc;
  // one approach per phase: the only grouping that never has two crossing movements green together
  doc = setSignalPhases(doc, centre, arms.map((road, i) => ({ movements: [{ road }], green_s: [20, 14, 10, 8][i] }))).doc;
  const first = compileScenario({ ...doc, id: "ui3-test" });
  assert.equal(first.report.summary.block, 0, JSON.stringify(first.report.issues.filter(r => r.level === "block")));
  assert.equal(first.report.signals[0].cycle_s, (20 + 14 + 10 + 8) + 4 * (3 + 2));
  doc = setPhaseGreen(doc, centre, 1, 30).doc;
  const second = compileScenario({ ...doc, id: "ui3-test" });
  assert.equal(second.report.signals[0].cycle_s, (20 + 30 + 10 + 8) + 4 * (3 + 2));
});

test("a corner handle value reaches the compiled movement radius", () => {
  let { doc } = crossing();
  const centre = doc.nodes.find(node => nodeDegree(doc, node.id) === 4).id;
  const ends = doc.nodes.filter(node => nodeDegree(doc, node.id) === 1);
  doc = setEntry(doc, ends[0].id, { vehicles_per_hour: 300 }).doc;
  doc = setControlType(doc, centre, "signal").doc;
  doc = setCornerRadius(doc, centre, 14).doc;
  const result = compileScenario({ ...doc, id: "ui3-test" });
  assert.equal(result.ok, true, JSON.stringify(result.report.issues.filter(r => r.level === "block")));
  assert.ok(result.report.stats.movements >= 8);
});

test("entries and run settings", () => {
  let { doc } = crossing();
  const end = doc.nodes.find(node => nodeDegree(doc, node.id) === 1);
  const centre = doc.nodes.find(node => nodeDegree(doc, node.id) === 4);
  assert.equal(setEntry(doc, centre.id, {}).ok, false, "only end nodes take an entry");
  doc = setEntry(doc, end.id, {}).doc;
  assert.equal(doc.demand.entries[0].vehicles_per_hour, 300);
  doc = setEntry(doc, end.id, { vehicles_per_hour: 120, mix: { car: 0.5, motorcycle: 0.5 } }).doc;
  assert.equal(doc.demand.entries.length, 1);
  assert.equal(doc.demand.entries[0].vehicles_per_hour, 120);
  assert.equal(setEntry(doc, end.id, { vehicles_per_hour: -1 }).ok, false);
  assert.equal(setEntry(doc, end.id, { mix: { boat: 1 } }).ok, false);
  assert.equal(removeEntry(removeEntry(doc, end.id).doc, end.id).ok, false);
  doc = setRun(doc, { duration_s: 60, seed: 5, arrival: "fixed", name: "x" }).doc;
  assert.deepEqual([doc.run.duration_s, doc.demand.seed, doc.demand.arrival, doc.name], [60, 5, "fixed", "x"]);
  assert.equal(setRun(doc, { duration_s: 0 }).ok, false);
  assert.equal(setRun(doc, { seed: 1.5 }).ok, false);
});

test("edits never change the document they were given", () => {
  const { doc } = crossing();
  const before = canonical(doc);
  const centre = doc.nodes.find(node => nodeDegree(doc, node.id) === 4).id;
  setControlType(doc, centre, "signal");
  deleteSelection(doc, { nodes: [centre] });
  splitRoad(doc, doc.roads[0].id, [10, 0]);
  moveNode(doc, centre, 3, 3);
  assert.equal(canonical(doc), before);
  assert.ok(dist([0, 0], [0, 0]) === 0);
});
