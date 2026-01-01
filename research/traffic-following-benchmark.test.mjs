import assert from "node:assert/strict";
import test from "node:test";

import { compileLowSpeedHeadway } from "./corridor-leader-braking.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { closingHeadwayCap, permitsVoluntaryStart } from "./traffic-following-benchmark.mjs";

test("a stopped follower needs an observed opening cue through the complete reaction interval", () => {
  for (const step of [0.05, 0.1, 0.2]) {
    const state = { released: false, cueSince: null };
    const closed = { speed: 0, lead: 0, gap: 1.85 };
    const leading = { ...closed, lead: 0.2 };
    assert.equal(permitsVoluntaryStart(state, closed, "car", 0), false);
    assert.equal(permitsVoluntaryStart(state, leading, "car", step), false);
    assert.equal(permitsVoluntaryStart(state, leading, "car", step + 0.19), false);
    assert.equal(permitsVoluntaryStart(state, leading, "car", step + 0.2), true);
    assert.equal(permitsVoluntaryStart(state, closed, "car", step + 0.3), false);
    assert.equal(permitsVoluntaryStart(state, leading, "car", step + 0.4), false);
    assert.equal(permitsVoluntaryStart(state, { ...closed, gap: 3 }, "car", step + 0.5), true);
  }
});

test("low-speed headway is bounded, smooth between its endpoints, and validates the time step", () => {
  const config = { headway_s: 0.6, full_headway_speed_mps: 3 };
  const headway = compileLowSpeedHeadway(config, 1, 0.1);
  assert.equal(headway(0), 0.6);
  assert.equal(headway(1.5), 0.8);
  assert.equal(headway(3), 1);
  assert.equal(headway(5), 1);
  assert(headway(0.01) > 0.6 && headway(0.01) < 0.6001);
  assert(headway(2.99) < 1 && headway(2.99) > 0.9999);
  assert.throws(() => compileLowSpeedHeadway(config, null, 0.1), /leader-braking-v1/);
  assert.throws(() => compileLowSpeedHeadway(config, 1, 0.7), /time step/);
  assert.throws(() => compileLowSpeedHeadway({ ...config, full_headway_speed_mps: 0 }, 1, 0.1), /positive transition speed/);
});

test("closing headway anticipates observed braking and rate limits the voluntary intervention", () => {
  const steady = { speed: 4, lead: 4, priorLead: 4, gap: 4.2 };
  const braking = { ...steady, priorLead: 4.3 };
  const step = 0.1;
  assert.equal(closingHeadwayCap(steady, "car", "car", step, 0.5), Infinity);
  assert.equal(closingHeadwayCap(braking, "car", "car", step, 0), Infinity);
  const uncapped = closingHeadwayCap(braking, "car", "car", step, 0.5);
  assert(uncapped < 3.9);
  assert.equal(closingHeadwayCap(braking, "car", "car", step, 0.5, 1), 3.9);
});

test("core low-speed acceleration responds to space and motion of the leader", () => {
  function run(extraGap, leaderSpeed, opening = true) {
    const world = new CorridorWorld();
    const behavior = opening ? { leader_opening_acceleration: { full_acceleration_speed_mps: 3,
      gap_scale_m: 0.6, opening_preview_s: 0.5, lookahead_m: 20 } } : {};
    const lane = { id: "road", centerline_m: [[0, 0, 0], [100, 0, 0]], successors: [], allowed_types: ["car"] };
    world.reset({ manifest: { schema_version: "0.1", scenario_id: "opening", site_id: "synthetic",
      step_ns: 1e8, duration_ticks: 100, coordinate_frame: { axes: "ENU" }, closed_loop: { model: "lane-following-v1",
        external_flow: true, boundary_exchange: "synchronous-v1", following: "leader-braking-v1", ...behavior } },
    map: { topology_version: "connected-3d-v1", lanes: [lane], movements: [], signal_groups: [], stop_lines: [] }, arrivals: [] });
    const arrival = (id, front, speed) => ({ id, type: "car", desired_mps: 10, start_lane_id: lane.id, end_lane_id: lane.id,
      entry_front_s_m: front, entry_speed_mps: speed });
    world.step({ target_tick: 1, arrivals: [arrival("lead", 40, leaderSpeed)] });
    world.step({ target_tick: 2, arrivals: [arrival("follow", 33.8 - extraGap, 0)],
      speed_caps: [{ agent_id: "lead", max_speed_mps: leaderSpeed }] });
    return world.step({ target_tick: 3, speed_caps: [{ agent_id: "lead", max_speed_mps: leaderSpeed }] }).applied_actions.follow.speed_mps;
  }
  const tight = run(0.35, 0);
  const wide = run(0.8, 0);
  const opening = run(0.35, 0.8);
  assert(0 < tight && tight < wide && wide < run(0.8, 0, false));
  assert(opening > tight);
});
