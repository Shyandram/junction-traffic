import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { compareResponseExposure } from "./corridor-response-exposure.mjs";

for (const vehicles of [2, 5, 7]) {
  test(`${vehicles} crash vehicles: crew and tow cause separate hard-braking responses in the live lane`, () => {
    const { protected: baseline, "crew-exposed": crew, "tow-exposed": tow } = compareResponseExposure(vehicles);
    for (const result of [baseline, crew, tow]) {
      assert.equal(result.demand_sha256, baseline.demand_sha256);
      assert.deepEqual(result.primary_contacts, baseline.primary_contacts);
      assert.equal(result.primary_contacts.length, vehicles - 1);
      assert.deepEqual(result.tow_attachment, baseline.tow_attachment);
      for (const id of ["ambulance", "next", "deck", "follower", "second-follower"]) assert.equal(result.exits[id], baseline.exits[id]);
      assert.equal(result.requested, result.removed.length + Object.keys(result.exits).length);
      assert.equal(result.removed.length, vehicles + 1);
      assert.equal(result.crew.completed, 1);
      assert.deepEqual(result.secondary_contacts, []);
      assert.equal(result.response_sweeps.overlapping_intervals, 0);
      assert.equal(result.response_sweeps.inconclusive_intervals, 0);
    }
    assert.equal(baseline.crew.occupancy, null);
    assert.equal(baseline.tow.occupancy, null);
    assert.deepEqual(crew.tow, baseline.tow);
    assert.deepEqual(tow.crew, baseline.crew);
    assert.deepEqual(crew.braking["tow-probe"], baseline.braking["tow-probe"]);
    assert.deepEqual(tow.braking["crew-probe"], baseline.braking["crew-probe"]);
    for (const [experiment, actor, probe] of [[crew, "crew", "crew-probe"], [tow, "tow", "tow-probe"]]) {
      const { occupancy } = experiment[actor];
      const braking = experiment.braking[probe];
      assert(occupancy.actor_ids.includes(actor === "crew" ? "crew" : "tow"));
      assert(braking.first_hard_brake_tick !== null && braking.last_hard_brake_tick !== null);
      assert(occupancy.first_tick <= braking.first_hard_brake_tick && braking.last_hard_brake_tick <= occupancy.last_tick);
      assert(braking.peak_deceleration_mps2 >= 3);
      assert(braking.minimum_speed_mps < 12);
      assert.equal(braking.safety_brake_ticks, 0);
      assert(braking.peak_deceleration_mps2 <= 4 + 1e-8);
      assert(experiment.exits[probe] > baseline.exits[probe]);
      assert.equal(baseline.braking[probe].first_hard_brake_tick, null);
    }
  });
}

test("both exposed arms replay from exported inputs with the original crew and tow identities", async t => {
  const root = await mkdtemp(join(process.cwd(), ".junction-response-exposure-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const condition of ["crew-exposed", "tow-exposed"]) {
    const generated = spawnSync(process.execPath, ["research/corridor-response-exposure.mjs", "--vehicles", "2", "--condition", condition,
      "--export", join(root, condition)], { encoding: "utf8" });
    assert.equal(generated.status, 0, generated.stderr);
    const { manifest, actions_log } = JSON.parse(generated.stdout);
    const replay = () => spawnSync(process.execPath, ["research/corridor-cli.mjs", manifest, "--actions", actions_log], { maxBuffer: 8 * 1024 * 1024 });
    const first = replay(), second = replay();
    assert.equal(first.status, 0, first.stderr?.toString());
    assert.equal(second.status, 0, second.stderr?.toString());
    assert.deepEqual(first.stdout, second.stdout);
    const records = first.stdout.toString().trim().split("\n").map(line => JSON.parse(line));
    assert.equal(records[0].type, "scene");
    const frames = records.filter(record => record.type === "frame");
    assert.equal(frames.length, 501);
    const events = frames.flatMap(frame => frame.events ?? []);
    assert(events.some(row => row.type === "pedestrian_physics_motion" && row.agent_id === "crew" && row.takeover));
    assert(events.some(row => row.type === "pedestrian_physics_cleared" && row.agent_id === "crew"));
    assert(events.some(row => row.type === "vehicle_tow_attached" && row.agent_id === "car-1" && row.tow_vehicle_id === "tow"));
    assert(events.some(row => row.type === "vehicle_tow_released" && row.agent_id === "car-1" && row.tow_vehicle_id === "tow"));
    for (const [id, eventType] of [["crew", "pedestrian_physics_motion"], ["tow", "vehicle_physics_motion"]]) {
      assert.equal(events.some(row => row.type === eventType && row.agent_id === id &&
        row.swept_blocked_lane_ids?.includes("work-zone-lane")), condition === `${id}-exposed`);
    }
    const probe = condition === "crew-exposed" ? "crew-probe" : "tow-probe";
    assert(frames.some(frame => frame.applied_actions?.[probe]?.acceleration_mps2 <= -3));
    assert.equal(frames.at(-1).done, true);
  }
});
