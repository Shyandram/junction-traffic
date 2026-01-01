import assert from "node:assert/strict";
import test from "node:test";

import { advanceStopState, compileStopControls, stopControlHolds } from "./corridor-stop-controls.mjs";

const approach = { entry: 10, movementId: "across" };
const agentAtLine = {
  route: { transitions: [approach] },
  profile: { length: 4 },
  position: 7.98,
  speed: 0,
};

function compile(row = {}) {
  return compileStopControls({
    movements: [{ id: "across", incoming_lane_id: "approach" }, { id: "right", incoming_lane_id: "approach" }],
    stop_lines: [{ id: "line", lane_id: "approach" }, { id: "elsewhere", lane_id: "other" }],
    stop_controls: [{ id: "sign", movement_id: "across", stop_line_id: "line", ...row }],
  });
}

function fixture(row, dt = 0.1) {
  const control = compile(row).get("across");
  const permits = new Map([["across", { stopControl: control }]]);
  return {
    control,
    holds: state => stopControlHolds(control, state, dt),
    update: (agent, position = agent.position, speed = agent.speed) =>
      advanceStopState(agent, position, speed, permits, dt, 0.05),
  };
}

test("the default STOP requires a whole stationary tick at the line", () => {
  const { control, holds, update } = fixture();
  assert.equal(control.stopId, "line");
  assert.equal(holds(undefined), true);
  assert.equal(update({ ...agentAtLine, speed: 0.5 }, agentAtLine.position, 0), undefined);
  const stopped = update(agentAtLine);
  assert.equal(holds(stopped), false);
});

test("STOP dwells round up to the next complete simulation tick", () => {
  const { holds, update } = fixture({ min_stop_s: 0.21 });
  let stopped = update(agentAtLine);
  assert.equal(holds(stopped), true);
  stopped = update({ ...agentAtLine, stopState: stopped });
  assert.equal(holds(stopped), true);
  stopped = update({ ...agentAtLine, stopState: stopped });
  assert.equal(holds(stopped), false);
});

test("a vehicle queued away from the stop line receives no dwell credit", () => {
  const { update } = fixture();
  assert.equal(update({ ...agentAtLine, position: 7.8 }), undefined);
  assert.equal(update({ ...agentAtLine, position: 8.02 }), undefined);
});

test("completed dwell persists while blocked and is discarded on passage or route change", () => {
  const { holds, update } = fixture();
  const stopped = { ...agentAtLine, stopState: update(agentAtLine) };
  assert.equal(holds(update(stopped)), false);
  assert.equal(update(stopped, 8.02, 0.4), undefined);
  assert.equal(update({ ...stopped, route: { transitions: [{ ...approach, movementId: "right" }] } }), undefined);
});

test("partial dwell clears when the vehicle starts to move again", () => {
  const { holds, update } = fixture({ min_stop_s: 0.21 });
  const stopped = { ...agentAtLine, stopState: update(agentAtLine) };
  const moved = update(stopped, 7.99, 0);
  assert.equal(moved, undefined);
  const startedOver = update({ ...agentAtLine, position: 7.99, stopState: moved });
  assert.equal(holds(startedOver), true);
});

test("invalid dwell state and credit for a different sign cannot release the vehicle", () => {
  const { holds, update } = fixture({ min_stop_s: 0.2 });
  for (const stopState of [
    { controlId: "sign", stoppedTicks: -1 },
    { controlId: "sign", stoppedTicks: 2.5 },
    { controlId: "other", stoppedTicks: 100 },
  ]) {
    assert.equal(holds(stopState), true);
    assert.equal(holds(update({ ...agentAtLine, stopState })), true);
  }
  assert.equal(stopControlHolds(undefined, undefined, 0.1), false);
});

test("rejects STOP controls bound to an unknown or mismatched approach", () => {
  assert.throws(() => compile({ movement_id: "missing" }), /movement/i);
  assert.throws(() => compile({ stop_line_id: "missing" }), /stop line/i);
  assert.throws(() => compile({ stop_line_id: "elsewhere" }), /stop line/i);
});

test("rejects invalid STOP durations", () => {
  for (const min_stop_s of [-1, null, NaN, Infinity, "1"]) assert.throws(() => compile({ min_stop_s }), /duration/i);
});
