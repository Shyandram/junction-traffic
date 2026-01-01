import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { createExplorationTrial, HybridCorridorWorld } from "./exploration-corridor.mjs";

const roundTrip = value => JSON.parse(JSON.stringify(value));
const growth = [{ tick: 2800, chunks: 2 }, { tick: 6900, chunks: 4 }];
const movement = [{ tick: 6000, micro_from: 3 }, { tick: 6920, micro_from: 6 }];
// The deferral case below: a body straddles window -1's entry seam at tick 1230; the move requested then is refused at 1231 and applied at 1233. A trip is in transfer at 2349; the
// move back to window -2 requested then is refused at 2350 (hand-off guard) and applied at 2351.
const PINNED_DEFERRAL = { straddle: 1230, first: [1231, 1233], handoff: [2349, 1], second: [2350, 2351] };

// T2 (G27 1b Task 7C): in "off" the window move requested at tick 6000 is not deferred (pre-g27 holds it until tick 6057: nothing blocks the repartition), so the deferral guard is covered by
// its own small case below. Rule C-EX1 caps the speed of each trip a window move brings into micro so that it can stop behind its same-path leader (without it the move at tick 6920 imported
// trip-1-4 at 12.5 m/s about 11 m behind trip-1-3, nearly at rest: an exogenous contact at 6935 that closed chunks 7 and 8 for good). So there is no vehicle contact and all 132 trips complete, as
// in pre-g27. Every frame after each save matches the continuous run, and the saved state round-trips. The pre-g27 original is kept (the test-only switch pins it).
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`portable saves resume identical frames through closure, handoff, a deferred move and extension${suffix}`, () => {
  const saved_env = process.env.JUNCTION_BEHAVIOUR_LEGACY; // the test-only switch (unset is "off")
  if (legacy === "off") delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
  else process.env.JUNCTION_BEHAVIOUR_LEGACY = legacy;
  try {
    const trial = createExplorationTrial({ mergeIndex: 0, extensions: growth, windowMoves: movement });
    const original = new HybridCorridorWorld();
    original.reset(trial);
    const savedConditions = new Set();
    const contacts = [];
    const shifts = [];
    let copy;
    let frame;
    do {
      frame = original.step();
      if (copy) assert.deepEqual(copy.step(), frame);
      contacts.push(...frame.events.filter(event => event.type === "vehicle_contact"));
      shifts.push(...frame.events.filter(event => event.type === "window_shift").map(event => [frame.observation.tick, event.to_indexes, event.to_micro]));
      const { tick, exploration, closed_lane_ids } = frame.observation;
      const condition = frame.events.some(event => event.type === "merge_zone_enter") && !savedConditions.has("merge") ? "merge" :
        tick === 2801 ? "closure" : exploration.in_transfer && !savedConditions.has("handoff") ? "handoff" :
        tick === 6001 ? "deferred" : tick === 6901 ? "extension" : null;
      if (!condition) continue;
      if (condition === "closure") assert(closed_lane_ids.length > 0);
      if (condition === "deferred") {
        assert.equal(exploration.requested_window_index, legacy === "off" ? undefined : 3);
        if (legacy === "off") assert.deepEqual(exploration.window_indexes, [3, 4, 5, 6]);
      }
      savedConditions.add(condition);
      copy = new HybridCorridorWorld();
      const saved = roundTrip(original.checkpoint());
      assert.deepEqual(copy.restore(saved), frame.observation);
      assert.deepEqual(copy.getScene(), original.getScene());
      assert.deepEqual(copy.checkpoint(), saved);
    } while (!frame.done);
    assert.deepEqual(savedConditions, new Set(["merge", "closure", "handoff", "deferred", "extension"]));
    if (legacy === "off") assert.deepEqual(shifts, [[6001, [3, 4, 5, 6], 55], [6921, [6, 7, 8, 9], 11]]);
    assert.deepEqual(contacts, []);
    assert.equal(frame.observation.exploration.completed, 132);
    assert(copy.done);
    const ended = new HybridCorridorWorld();
    assert.deepEqual(ended.restore(roundTrip(copy.checkpoint())), frame.observation);
    assert(ended.done);
  } finally {
    if (saved_env === undefined) delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
    else process.env.JUNCTION_BEHAVIOUR_LEGACY = saved_env;
  }
});

test("a saved state can branch independently, while invalid restores leave the live instance intact", () => {
  const original = new HybridCorridorWorld();
  original.reset(createExplorationTrial({ allowExtension: true }));
  for (let tick = 1; tick <= 900; tick++) original.step();
  const saved = roundTrip(original.checkpoint());
  const branch = new HybridCorridorWorld();
  branch.restore(saved);
  const grown = branch.step({ extend_chunks: 2 });
  assert.equal(grown.observation.scene_revision, 1);
  assert.equal(original.step().observation.scene_revision, 0);
  assert.equal(branch.getScene().manifest.generation.indexes.length, 13);
  assert.equal(original.getScene().manifest.generation.indexes.length, 11);

  const altered = roundTrip(saved);
  altered.payload.tick++;
  const before = branch.checkpoint();
  assert.throws(() => branch.restore(altered), /checksum/i);
  assert.deepEqual(branch.checkpoint(), before);

  const malformed = roundTrip(saved);
  malformed.payload.downstream.sections[0].storage++;
  malformed.sha256 = createHash("sha256").update(JSON.stringify(malformed.payload)).digest("hex");
  assert.throws(() => branch.restore(malformed), /checkpoint.*topology/i);
  assert.deepEqual(branch.checkpoint(), before);
});

// Rule C-EX1 (G27 1b Task 7C): the window-move deferral guard is unchanged and has no "off"-specific branch. The scheduled move at tick 6000 above is no longer deferred in "off", so this
// small case hits the guard on purpose, twice: repartitionWindow refuses a move while a body straddles the new entry seam, and the move step refuses one while a trip is in transfer (the
// hand-off). Each request stays pending, a save taken while it is pending resumes identical frames, and the move is retried and applied after the release, with no vehicle contact.
test("a deferred window move survives a save and is retried after the release (straddling body, then hand-off) (g27-1b)", () => {
  const saved_env = process.env.JUNCTION_BEHAVIOUR_LEGACY; // the test-only switch (unset is "off")
  delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
  try {
    const world = new HybridCorridorWorld();
    world.reset(createExplorationTrial({ closure: false }));
    const seam = -400;
    let frame;
    do frame = world.step();
    while (frame.observation.tick < 2500 && !frame.observation.agents.some(agent => Math.abs(agent.position_m[0] - seam) < agent.length_m / 2 - 0.1));
    const deferAndResume = (window_index, from, to) => {
      frame = world.step({ window_index });
      const decided = frame.observation.tick;
      assert.equal(frame.observation.exploration.requested_window_index, window_index);
      assert.deepEqual(frame.observation.exploration.window_indexes, from);
      assert(!frame.events.some(event => event.type === "window_shift"));
      const copy = new HybridCorridorWorld();
      const saved = roundTrip(world.checkpoint());
      assert.deepEqual(copy.restore(saved), frame.observation);
      assert.deepEqual(copy.checkpoint(), saved);
      do {
        frame = world.step();
        assert.deepEqual(copy.step(), frame);
        assert(!frame.events.some(event => event.type === "vehicle_contact"));
      } while (frame.observation.exploration.requested_window_index !== undefined && frame.observation.tick < decided + 500);
      assert.deepEqual(frame.observation.exploration.window_indexes, to);
      assert.equal(frame.events.filter(event => event.type === "window_shift").length, 1);
      return [decided, frame.observation.tick];
    };
    const straddle = frame.observation.tick;
    const first = deferAndResume(-1, [-2, -1, 0, 1], [-1, 0, 1, 2]);
    do frame = world.step();
    while (frame.observation.exploration.in_transfer === 0 && frame.observation.tick < 2500);
    const handoff = [frame.observation.tick, frame.observation.exploration.in_transfer];
    const second = deferAndResume(-2, [-1, 0, 1, 2], [-2, -1, 0, 1]);
    assert.deepEqual({ straddle, first, handoff, second }, PINNED_DEFERRAL);
  } finally {
    if (saved_env === undefined) delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
    else process.env.JUNCTION_BEHAVIOUR_LEGACY = saved_env;
  }
});
