import assert from "node:assert/strict";
import test from "node:test";

import { describeEvent } from "./common.js";

test("how long a driver stood at a stop is said in seconds, by the run's own step", () => {
  const event = { type: "stop_sign_full_stop", tick: 9, agent_ids: ["a"], stopped_ticks: 12 };
  assert.match(describeEvent(event, { manifest: { step_ns: 100_000_000 } }).detail, /停 1\.2 秒/);
  assert.match(describeEvent(event, { manifest: { step_ns: 50_000_000 } }).detail, /停 0\.6 秒/);
  assert.doesNotMatch(describeEvent({ ...event, stopped_ticks: undefined }).detail, /停/);
});
