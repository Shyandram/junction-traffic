import assert from "node:assert/strict";
import { test } from "node:test";
import { pickScene, sceneTargets } from "./scene-pick.js";

const project = point => [point[0] * 10, point[1] * 10];
const map = {
  lanes: [{ id: "north-in", centerline_m: [[10, 0, 0], [10, 30, 0]] }, { id: "east-in", centerline_m: [[20, 40, 0], [60, 40, 0]] }],
  stop_lines: [{ id: "s1", lane_id: "north-in", line_m: [[8, 30, 0], [12, 30, 0]] }],
  signal_groups: [{ id: "ns", stop_line_ids: ["s1"] }],
};
const junctions = [{ id: "J1", center: [15, 40, 0] }];
const targets = sceneTargets(map, junctions);

test("a stop line of a signal group is the signal, the junction centre is the junction, a lane line is the lane", () => {
  assert.equal(pickScene(100, 301, targets, project)?.kind, "signal");
  assert.equal(pickScene(100, 301, targets, project)?.id, "ns");
  assert.deepEqual(pickScene(152, 401, targets, project), { kind: "junction", id: "J1", point: [15, 40, 0] });
  const lane = pickScene(105, 150, targets, project);
  assert.deepEqual([lane.kind, lane.id], ["lane", "north-in"]);
  assert.deepEqual(lane.point, [10, 15, 0], "the card is anchored where the lane was clicked");
});

test("empty ground, a point that does not project and a map without these parts pick nothing", () => {
  assert.equal(pickScene(900, 900, targets, project), null);
  assert.equal(pickScene(100, 150, targets, () => null), null);
  assert.equal(pickScene(0, 0, sceneTargets({}, []), project), null);
});
