import assert from "node:assert/strict";
import test from "node:test";

import { leaderBrakingSpeed } from "./corridor-leader-braking.mjs";

test("inverts the stepwise braking distance with a separate headway", () => {
  assert.equal(leaderBrakingSpeed(0, 0, 4, 4, 0.1, 1), 0);
  assert(Math.abs(leaderBrakingSpeed(14, 14, 4, 4, 0.1, 1) - 14) < 1e-12);
  assert(Math.abs(leaderBrakingSpeed(8, 0, 4, 4, 0.5, 1) - 5.5) < 1e-12);
  assert(leaderBrakingSpeed(14, 14, 8, 4, 0.1, 1) < 14);
});
