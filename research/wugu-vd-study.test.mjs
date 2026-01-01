import assert from "node:assert/strict";
import test from "node:test";

import { runWuguVdStudy } from "./wugu-vd-study.mjs";

test("replays the Wugu before and after windows without treating the added detector lane as matched", async () => {
  const report = await runWuguVdStudy();
  assert.equal(report.windows.length, 2);
  for (const window of report.windows) {
    assert.match(window.before_start_at, /^2026-05-06/);
    assert.match(window.after_start_at, /^2026-05-13/);
    const branch = window.stations.find(row => row.id === "ramp-sw22");
    assert.deepEqual([branch.before_inventory_lanes, branch.after_inventory_lanes], [1, 2]);
    assert.deepEqual(branch.common_lanes.map(lane => lane.id), ["0"]);
    assert.deepEqual(branch.after_only_lanes, [{ id: "1", observed_minutes: 60, positive_volume_minutes: 0, volume: 0 }]);
    assert.equal(branch.station.paired_volume_minutes, 60);
    const morning = window.period === "am";
    assert.deepEqual([branch.station.before.volume, branch.station.after.volume], morning ? [1342, 941] : [1656, 1088]);
    assert.deepEqual([branch.station.before.below_threshold_minutes, branch.station.after.below_threshold_minutes],
      morning ? [0, 0] : [12, 0]);
    assert.equal(window.stations.find(row => row.id === "upstream-32200").station.paired_volume_minutes, morning ? 57 : 60);
  }
});
