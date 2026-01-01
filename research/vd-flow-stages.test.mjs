import assert from "node:assert/strict";
import test from "node:test";

import { summarizeVdFlowStages } from "./vd-flow-stages.mjs";

test("accounts for pending, active and completed vehicles without inventing missing detector passages", () => {
  const arrivals = ["pending", "up", "between", "past", "done", "missing"].map((id, index) => ({
    id, vd_origin: { detector_id: index < 3 ? "main" : "ramp", lane_id: "0" },
  }));
  const passages = [
    ...["between", "past", "done"].map(agent_id => ({ agent_id, detector_id: "merge-section" })),
    ...["past", "past", "done", "missing"].map(agent_id => ({ agent_id, detector_id: "downstream" })),
  ];
  const result = summarizeVdFlowStages(arrivals, passages, ["up", "between", "past", "missing"], ["done"]);
  assert.deepEqual(result.total, { requested: 6, pending: 1, active_without_merge_or_tunnel: 1, active_between_detectors: 1,
    active_past_tunnel: 2, completed: 1, observed_merge: 3, observed_tunnel: 3,
    tunnel_without_merge: 1, completed_without_tunnel: 0 });
  assert.equal(result.by_detector.main.pending, 1);
  assert.equal(result.by_detector.ramp.active_past_tunnel, 2);
});
