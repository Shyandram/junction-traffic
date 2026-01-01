import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { createPileupResponseReplay } from "./corridor-pileup-response.mjs";
import { corridorVehicleBraking } from "./corridor-world.mjs";

// G27 1b Task 5 (D58, T3 re-expression, Rulings 1b-N and 1b-Q). With 7 crash vehicles the second follower brakes early and gently under
// the moving leader (diag D-7: first brake tick 33 against 104, no hard brake, peak 2.82 m/s2). The "(g27-1b)" twin replaces the three
// braking assertions that encoded the wall artefact (follower brakes before the second follower; second peak >= 3) by ones that hold in
// off and mean the same physically: both cars brake; the follower still brakes hard (peak >= 3, as in the original); the rear car begins
// braking no later than the lead car's first hard brake (the chain reacts at or before the point where the lead car needs full braking);
// both stay within the braking capability. No assertion is conditional. The no-overlap assertions of the original stay. The original
// pins "pre-g27" through the test-only switch around the synchronous replay calls.
function withSwitch(value, run) {
  const saved = process.env.JUNCTION_BEHAVIOUR_LEGACY;
  // The switch knows "pre-g27" and unset; "off" is the unset state.
  if (value === undefined || value === "off") delete process.env.JUNCTION_BEHAVIOUR_LEGACY; else process.env.JUNCTION_BEHAVIOUR_LEGACY = value;
  try { return run(); } finally { if (saved === undefined) delete process.env.JUNCTION_BEHAVIOUR_LEGACY; else process.env.JUNCTION_BEHAVIOUR_LEGACY = saved; }
}
const CAR_CAPABILITY_MPS2 = corridorVehicleBraking("car"); // the car's maximum deceleration (D14)

const timelineCases = [[2, undefined, false], [5, undefined, false], [7, "pre-g27", false], [7, "off", true]];
for (const [vehicles, flag, twin] of timelineCases) {
  test(`${vehicles} crash vehicles, rear braking and responder access share one conserved timeline${twin ? " (g27-1b)" : ""}`, () => {
    const create = condition => flag === undefined ? createPileupResponseReplay(vehicles, condition) :
      withSwitch(flag, () => createPileupResponseReplay(vehicles, condition));
    const clearAccess = create("clear-access");
    const blockedAccess = create("blocked-access");
    const { result: open } = clearAccess, { result: blocked } = blockedAccess;
    assert.equal(open.demand_sha256, blocked.demand_sha256);
    assert.equal(open.settled_tick, blocked.settled_tick);
    const crashTrace = ({ actions, result }) => actions.slice(0, result.settled_tick).map(({ physics = {} }) =>
      [physics.contacts, physics.sustained_contacts, physics.moving, physics.disabled, physics.vehicle_faults]);
    assert.deepEqual(crashTrace(clearAccess), crashTrace(blockedAccess));
    assert.deepEqual(open.first_contacts, blocked.first_contacts);
    assert.equal(open.first_contacts.length, vehicles - 1);
    assert.deepEqual(open.first_contacts.map(row => row.agent_ids), Array.from({ length: vehicles - 1 }, (_, index) =>
      [`car-${index}`, `car-${index + 1}`]));
    for (const result of [open, blocked]) {
      assert(result.first_contact_tick < result.ambulance_scene_tick);
      assert(result.ambulance_scene_tick < result.tow_attach_tick);
      assert(result.tow_attach_tick < result.main_reopen_tick);
      assert(result.main_reopen_tick < result.exits.follower && result.exits.follower < result.exits["second-follower"]);
      assert(result.braking.follower.first_brake_tick >= result.first_contact_tick);
      if (twin) {
        const { follower, "second-follower": second } = result.braking;
        assert(follower.first_brake_tick !== null && second.first_brake_tick !== null, "both convoy cars brake");
        assert(follower.first_hard_brake_tick !== null, "the follower brakes hard");
        assert(follower.peak_deceleration_mps2 >= 3);
        assert(second.first_brake_tick <= follower.first_hard_brake_tick, "the rear car brakes no later than the lead car's first hard brake");
        for (const row of [follower, second]) assert(row.peak_deceleration_mps2 <= CAR_CAPABILITY_MPS2 + 1e-9, `braking within capability ${row.peak_deceleration_mps2}`);
      } else {
        assert(result.braking.follower.first_brake_tick < result.braking["second-follower"].first_brake_tick);
        assert(result.braking.follower.peak_deceleration_mps2 >= 3);
        assert(result.braking["second-follower"].peak_deceleration_mps2 >= 3);
      }
      assert.equal(result.non_pileup_overlapping_frames, 0);
      assert.equal(result.non_pileup_swept.overlapping_intervals, 0);
      assert.equal(result.non_pileup_swept.inconclusive_intervals, 0);
      assert.equal(result.removed.length, vehicles + 1);
      assert.equal(result.requested, result.removed.length + Object.keys(result.exits).length);
    }
    assert(blocked.ambulance_scene_tick > open.ambulance_scene_tick);
    assert(blocked.main_reopen_tick > open.main_reopen_tick);
    assert(blocked.exits.follower > open.exits.follower);
    assert.equal(blocked.exits.deck, open.exits.deck);
    assert.equal(blocked.exits.next, open.exits.next);
  });
}

test("the obstruction and tow timeline export and replay with original actor IDs", async t => {
  const root = await mkdtemp(join(process.cwd(), ".junction-pileup-response-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const generated = spawnSync(process.execPath, ["research/corridor-pileup-response.mjs", "--vehicles", "2", "--condition", "blocked-access",
    "--export", join(root, "case")], { encoding: "utf8" });
  assert.equal(generated.status, 0, generated.stderr);
  const { manifest, actions_log } = JSON.parse(generated.stdout);
  const replay = () => spawnSync(process.execPath, ["research/corridor-cli.mjs", manifest, "--actions", actions_log], { maxBuffer: 8 * 1024 * 1024 });
  const first = replay(), second = replay();
  assert.equal(first.status, 0, first.stderr?.toString());
  assert.equal(second.status, 0, second.stderr?.toString());
  assert.deepEqual(first.stdout, second.stdout);
  const frames = first.stdout.toString().trim().split("\n").map(line => JSON.parse(line));
  assert(frames.some(frame => frame.observation?.agents.some(actor => actor.id === "car-1" && actor.wheels?.length > 0)));
  assert(frames.some(frame => frame.events?.some(event => event.type === "vehicle_tow_attached" && event.agent_id === "car-1" && event.tow_vehicle_id === "tow")));
  const events = frames.flatMap(frame => frame.events ?? []);
  const reported = events.find(row => row.type === "road_incident_applied");
  const cleared = events.find(row => row.type === "road_incident_cleared");
  assert.equal(reported.effect, "reported");
  assert.equal(cleared.incident_id, reported.incident_id);
  const dispatch = events.filter(row => row.type === "spawn" && (row.agent_id === "ambulance" || row.agent_id === "tow"));
  assert.deepEqual(dispatch.map(row => row.response_to), [reported.incident_id, reported.incident_id]);
  assert(reported.tick <= dispatch[0].tick && cleared.tick > dispatch[1].tick);
  assert.equal(frames.at(-1).done, true);
});
