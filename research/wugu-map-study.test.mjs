import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";
import { createLaneNetwork } from "./road-map.mjs";
import { createSimVdObserver } from "./sim-vd.mjs";
import { loadWuguMapStudy } from "./wugu-map-study.mjs";

test("rebuilds the two dated Wugu exit previews using the recorded node coordinates and road versions", async () => {
  const before = await loadWuguMapStudy("2026-05-06");
  const after = await loadWuguMapStudy("2026-05-13", { lane: 1 });
  for (const [date, result, lanes] of [["2026-05-06", before, 1], ["2026-05-13", after, 2]]) {
    const { report, scenario } = result;
    assert.equal(report.date, date);
    assert.deepEqual(report.route_way_ids, [1429318053, 331009228, 83824705, 83824707, 711843917]);
    const branch = report.detectors.find(row => row.id === "VD-N1-N-33-O-SW-22-五股");
    assert.equal(branch.way_id, 83824707);
    assert.equal(branch.inventory_lanes, lanes);
    assert.equal(branch.osm_lanes, lanes);
    assert(branch.offset_m < 2);
    const upstream = report.detectors.find(row => row.id === "VD-N1-N-32.200-M-LOOP");
    assert.deepEqual([upstream.inventory_lanes, upstream.osm_lanes], [3, 4]);
    assert.equal(scenario.map.import_metadata.field_controls_verified, false);
    const downstreamMainline = scenario.map.lanes.filter(lane => lane.source_way_id === 375973761);
    assert(downstreamMainline.length > 0);
    const network = createLaneNetwork(scenario.map);
    const exitLane = scenario.arrivals[0].end_lane_id;
    assert(downstreamMainline.every(lane => !network.findRoute(lane.id, exitLane, "car")));
    const world = new CorridorWorld();
    const bindings = scenario.map.import_metadata.preview_detectors;
    assert.equal(bindings[0].lanes.length, lanes);
    const detector = createSimVdObserver(scenario, bindings);
    detector.step(world.reset(scenario));
    let frame, completed = 0;
    do {
      frame = world.step();
      detector.step(frame.observation);
      completed += frame.events.filter(row => row.type === "despawn" && row.reason === "route_completed").length;
    } while (!frame.done);
    assert.equal(completed, scenario.arrivals.length);
    const counts = Array(lanes).fill(0);
    for (const bin of detector.result()) {
      for (const [index, reading] of bin.detectors[0].lanes.entries()) counts[index] += reading.observed_count;
    }
    assert.deepEqual(counts, lanes === 1 ? [6] : [0, 6]);
  }
  await assert.rejects(loadWuguMapStudy("2026-05-06", { lane: 1 }), /no Wugu route/i);
});
