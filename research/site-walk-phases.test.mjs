// Walking with the parallel stream (site-walk-phases.mjs and its use in the signal plan).
import assert from "node:assert/strict";
import test from "node:test";

import { expandSignalCycles } from "./signal-timeline.mjs";
import { createApproximateSiteScenario, planSiteScenario, previewSiteScenario } from "./site-scenario.mjs";
import { PARALLEL_WALK, addMovementWaits, greenTogether, isTurn, queueBackM, standsClear, stationOnPath, walkRun } from "./site-walk-phases.mjs";
import { selectSite } from "./site-selection.mjs";
import { synthetic } from "./site-walkers.synthetic.mjs";

const straight = { path_m: [[-7, 0], [7, 0]] }, left = { path_m: [[-7, 0], [-2, 0], [0, 2], [0, 9]] };

test("a turn, its station at a crosswalk, and where it waits", () => {
  assert.equal(isTurn(straight), false);
  assert.equal(isTurn(left), true);
  assert.equal(stationOnPath(straight.path_m, [[3, -4], [3, 4]]), 10);
  assert.equal(stationOnPath(straight.path_m, [[30, -4], [30, 4]]), undefined);
  const map = { movements: [{ id: "s", ...straight }, { id: "l", ...left }], crosswalks: [
    { id: "far", signal_group_id: "w", conflict_movement_ids: ["s", "l"], path_m: [[-4, 6], [4, 6]] }] };
  assert.deepEqual(addMovementWaits(map).crosswalks[0].movement_waits, [{ movement_id: "l", wait_s_m: 8.83 }]);
});

test("nobody waits inside the junction where a path that does not cross its own passes close", () => {
  const turner = { incoming_lane_id: "west", ...left };
  const beside = { incoming_lane_id: "north", path_m: [[-0.5, 9], [-0.5, 3], [-9, 3]] }, far = { incoming_lane_id: "north", path_m: [[-5, 20], [-5, 12]] };
  assert.equal(standsClear(turner, 8, [turner, beside]), false);
  assert.equal(standsClear(turner, 8, [turner, far]), true);
});

test("nobody waits inside the junction across a movement that has green with the turner", () => {
  const turner = { id: "l", incoming_lane_id: "west", ...left }, across = { id: "x", incoming_lane_id: "north", path_m: [[9, 3], [-9, 3]] };
  assert.equal(standsClear(turner, 8, [turner, across], () => true), false);
  assert.equal(standsClear(turner, 8, [turner, across], () => false), true);
  // Green in another stage: the core holds it while the body stands (corridor-standing-turner.test.mjs). A passing path it cannot hold.
  const beside = { id: "b", incoming_lane_id: "north", path_m: [[-0.5, 9], [-0.5, 3], [-9, 3]] };
  assert.equal(standsClear(turner, 8, [turner, beside], () => false), false);
  // Which movements have green together: overlapping greens of one controller; a movement with no light always.
  const map = { signal_groups: ["l", "x", "y"].map(id => ({ id, movement_ids: [id] })) };
  const together = greenTogether(map, [{ phases: [{ group: map.signal_groups[0], start: 0, end: 10 }, { group: map.signal_groups[1], start: 5, end: 20 },
    { group: map.signal_groups[2], start: 10, end: 20 }] }]);
  assert.deepEqual(["x", "y", "free"].map(id => together({ id: "l" }, { id })), [true, false, true]);
});

test("a crosswalk walks in greens whose conflicting movements all turn; in Britain in greens without any", () => {
  const movements = new Map([["s", straight], ["l", left], ["other", straight]]);
  const crossing = { conflict_movement_ids: ["s", "l"] };
  const slots = [["s", "l"], ["l"], ["other"], ["l"]];
  assert.deepEqual(walkRun(crossing, slots, movements, PARALLEL_WALK.TW), { first: 1, last: 3 });
  assert.deepEqual(walkRun(crossing, slots, movements, PARALLEL_WALK.GB), { first: 2, last: 2 });
  assert.equal(walkRun(crossing, [["s"]], movements, PARALLEL_WALK.US), undefined);
});

test("the signal plan walks with the parallel stream only when asked, and never beside a straight stream", () => {
  const area = selectSite("25,121", 150).area;
  const plan = rules => planSiteScenario(synthetic(), area, { drivingSide: "right", trafficProfile: "mixed", pedestrians: "some", pedestrianRules: rules });
  const scene = rules => createApproximateSiteScenario(plan(rules), { seed: 3, durationSeconds: 600 });
  const off = scene(), on = scene(["parallel_walk", "give_way"]);
  assert.equal(JSON.stringify(scene([])), JSON.stringify(off));
  assert.equal(off.manifest.closed_loop.pedestrian_turn_yield, undefined);
  assert.equal(on.manifest.closed_loop.pedestrian_turn_yield.version, "turn-yield-v1");
  assert.equal(on.manifest.closed_loop.pedestrian_give_way.version, "kerb-wait-v1");
  assert.ok(on.signalCycles.groups.some(group => group.source === "synthetic-parallel-walk-v1"));
  const movements = new Map(on.map.movements.map(row => [row.id, row]));
  const groups = new Map(on.map.signal_groups.map(group => [group.id, group]));
  const intervals = expandSignalCycles(on.signalCycles, on.manifest.duration_ticks);
  const greens = id => intervals.filter(row => row.signal_group_id === id && row.state === "green");
  for (const crossing of on.map.crosswalks.filter(row => row.signal_group_id)) {
    const conflicts = new Set(crossing.conflict_movement_ids);
    for (const walk of greens(crossing.signal_group_id)) {
      for (const [id, group] of groups) {
        if (group.crossing_role === "pedestrian" || !greens(id).some(row => row.tick < walk.until_tick && walk.tick < row.until_tick)) continue;
        for (const movement of group.movement_ids.filter(m => conflicts.has(m))) assert.ok(isTurn(movements.get(movement)), `${crossing.id} beside ${movement}`);
      }
      assert.ok(walk.until_tick - walk.tick >= 70 || walk.until_tick >= on.manifest.duration_ticks, "walk at least 7 s");
    }
  }
});

test("the clearance counts the walk from the furthest queue place", () => {
  assert.equal(queueBackM({}), 0);
  assert.equal(queueBackM({ kerb_room_m: [[1, 1, 1.4, 0.5], [0, 0, 0, 2]] }), 2);
  assert.equal(queueBackM({ kerb_room_m: [[1, 1, 2.4, 1], [0, 0, 0, 2]] }), 1 + 0.6 * 4);
  const area = selectSite("25,121", 150).area;
  const plan = rules => planSiteScenario(synthetic(), area, { drivingSide: "right", trafficProfile: "mixed", pedestrians: "some", pedestrianRules: rules });
  const queued = plan(["parallel_walk", "avoid"]);
  const clearances = preview => previewSiteScenario(preview, {}).signals.flatMap(row => row.phases).filter(row => row.walk_clearance_s)
    .map(row => [row.group_id, row.walk_clearance_s]);
  const backs = new Map(queued.map.crosswalks.map(row => [row.signal_group_id, queueBackM(row)]));
  assert.ok([...backs.values()].some(back => back >= 1), "the map has queues behind its kerbs");
  const before = new Map(clearances(plan(["parallel_walk"])));
  for (const [group, clearance] of clearances(queued)) {
    assert.ok(clearance >= before.get(group) + Math.floor(backs.get(group)) - 1e-9, `${group}: ${before.get(group)} -> ${clearance}, ${backs.get(group)} m`);
  }
});
