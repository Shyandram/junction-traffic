import assert from "node:assert/strict";
import test from "node:test";

import { compareMovingCrash } from "./corridor-moving-crash-demo.mjs";

test("a computed three-car chain delays its ground follower and leaves the deck open", () => {
  const { baseline, crash, clear_tick: clear } = compareMovingCrash();
  assert.deepEqual(crash.contacts.map(row => [row.kind, ...row.agent_ids]), [
    ["rear_end", "chain-a", "chain-b"],
    ["rear_end", "chain-b", "chain-c"],
  ]);
  assert(crash.contacts.every(row => row.normal_impulse_ns > 0));
  assert(crash.contacts[1].tick > crash.contacts[0].tick);
  assert(crash.settled_tick > crash.contacts[1].tick && crash.settled_tick < clear);
  assert.deepEqual(crash.removed, ["chain-a", "chain-b", "chain-c"]);
  assert.deepEqual(crash.swept_lanes, ["ground"]);
  assert(crash.exits.follower > baseline.exits.follower);
  assert(crash.follower_wait_ticks > 0);
  assert.equal(crash.exits.deck, baseline.exits.deck);
  assert.equal(crash.exits.next, baseline.exits.next);
});
