import assert from "node:assert/strict";
import test from "node:test";

import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { compareWaitingContention, createWaitingContentionScenario } from "./corridor-waiting-contention-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

test("two stopped donor heads arbitrate one shared aisle without evicting the target resident", () => {
  const world = new CorridorWorld();
  const scenario = createWaitingContentionScenario();
  world.reset(scenario);
  const started = [], completed = [];
  let eastRelease;
  let executing = null;
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    const { events, observation } = world.step();
    const { slots } = observation.waiting_areas.box;
    for (const event of events) {
      if (event.type === "box_transfer_start") {
        assert.equal(executing, null);
        executing = event;
        started.push(event);
      }
      if (event.type === "box_transfer_end") {
        assert.equal(executing?.agent_id, event.agent_id);
        completed.push(event);
        assert.equal(slots[event.target_slot].agent_id, event.agent_id);
        assert.notEqual(slots[event.slot].agent_id, event.agent_id);
        executing = null;
      }
      if (event.type === "box_release" && event.agent_id === "east-head") eastRelease = event.tick;
    }
    if (executing) {
      const owner = slots.filter(row => row.agent_id === executing.agent_id);
      assert.deepEqual(owner.map(row => row.slot).sort(), [executing.slot, executing.target_slot].sort());
      const rider = observation.agents.find(row => row.id === executing.agent_id);
      assert(Math.hypot(...rider.velocity_mps) <= 1.2 + 1e-8);
    }
    if (started.length === 1 && executing) {
      assert.equal(slots[2].agent_id, "resident");
      assert.equal(slots[4].agent_id, "east-head");
    }
    if (started.length === 3 && executing) {
      assert.equal(slots[2].agent_id, "east-head");
      const ahead = observation.agents.find(row => row.id === "east-head");
      assert.deepEqual(ahead.position_m, slots[2].position_m);
      assert.equal(Math.hypot(...ahead.velocity_mps), 0);
    }
  }
  assert.deepEqual(started.map(row => row.agent_id), ["west-head", "east-head", "west-rear"]);
  assert.deepEqual(completed.map(row => row.agent_id), started.map(row => row.agent_id));
  assert.equal(started[0].target_slot, 3);
  assert.equal(started[1].target_slot, 2);
  assert(started[1].tick > completed[0].tick);
  assert(eastRelease > completed[2].tick);
});

test("same-demand scheduling carries all four trips without any cross-row body overlap", () => {
  const { fixed, scheduled, reopen_tick } = compareWaitingContention();
  assert.equal(fixed.demand_sha256, scheduled.demand_sha256);
  assert.equal(scheduled.peak_reserved_slots, 5);
  assert.equal(scheduled.peak_blocked_donor_rows, 2);
  assert.equal(scheduled.exits.resident, fixed.exits.resident);
  for (const id of ["west-head", "east-head", "west-rear"]) {
    assert(scheduled.exits[id] < fixed.exits[id]);
    assert(scheduled.lifecycle.some(event => event.type === "box_transfer_end" && event.agent_id === id && event.tick < reopen_tick));
  }
  assert.equal(Object.keys(scheduled.exits).length, 4);
  for (const run of [fixed, scheduled]) {
    assert.equal(run.audit.overlapping_frames, 0);
    assert.equal(run.audit.swept_actors.overlapping_intervals, 0);
    assert.equal(run.audit.swept_actors.inconclusive_intervals, 0);
  }
});

// T2 (G27 1b Task 7D, resolution 6, census table 3 row 3.2): under "pre-g27" the closure stops the transfer clock in one tick. Under "off" the clock rate
// falls by at most capability*dt / 1.2 m/s per tick, so the rider (motorcycle, 3.5 m/s2) rolls 3 more ticks and holds from tick 236; it finishes at 317.
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`a paused multi-row mover keeps the only aisle reservation until it finishes${suffix}`, () => {
  const scenario = createWaitingContentionScenario();
  scenario.manifest.closed_loop.behaviour_legacy = legacy;
  scenario.closures.push({ lane_id: "holding-shared", tick: 232, until_tick: 252 });
  const world = new CorridorWorld();
  world.reset(scenario);
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, sweptActor: () => true });
  const holdFrom = legacy === "pre-g27" ? 233 : 236;
  let paused, resumed, finished, speed;
  for (let tick = 1; tick <= 340; tick++) {
    const { observation, events } = world.step();
    audit.step(observation.agents);
    const owner = observation.agents.find(row => row.id === "west-head");
    const before = speed;
    speed = owner && Math.hypot(...owner.velocity_mps);
    if (tick <= 232) continue;
    if (tick <= 252) {
      assert.equal(owner.wait_reason, "waiting_area_transfer_blocked");
      if (legacy === "off") assert.ok(before - speed <= 3.5 * 0.1 + 1e-9, `tick ${tick}: within capability`);
      if (tick >= holdFrom) {
        paused ??= owner.position_m;
        assert.deepEqual(owner.position_m, paused);
        assert.equal(speed, 0);
      } else assert.ok(speed > 0, `tick ${tick}: still rolling`);
      assert.deepEqual(observation.waiting_areas.box.slots.filter(slot => slot.agent_id === "west-head").map(slot => slot.slot), [0, 3]);
    } else if (speed > 0) resumed ??= tick;
    assert(!events.some(event => event.type === "box_transfer_start"));
    if (events.some(event => event.type === "box_transfer_end" && event.agent_id === "west-head")) {
      finished = tick;
      break;
    }
  }
  assert.equal(resumed, 253);
  assert.equal(finished, legacy === "pre-g27" ? 318 : 317);
  const result = audit.result();
  if (legacy === "off") {
    assert.equal(result.overlapping_frames, 0);
    assert.equal(result.swept_actors.overlapping_intervals, 0);
  }
});

test("equal request ticks have a stable ID tie-break across donor rows", () => {
  const scenario = createWaitingContentionScenario();
  scenario.arrivals.find(row => row.id === "east-head").tick = 14;
  const world = new CorridorWorld();
  world.reset(scenario);
  const starts = [];
  for (let tick = 1; tick <= 191; tick++) {
    for (const event of world.step().events) if (event.type === "box_transfer_start") starts.push(event.agent_id);
  }
  assert.deepEqual(starts, ["east-head"]);
});

test("duplicated directed aisle links are rejected at configuration time", () => {
  const scenario = createWaitingContentionScenario();
  const links = scenario.map.waiting_areas[0].in_box_transfer;
  links.push({ ...links[0] });
  assert.throws(() => new CorridorWorld().reset(scenario), /duplicated in-box transfer link/i);
});

test("offset slots retain true swept endpoints through shared arbitration and recenter before the normal exit", () => {
  function run(transfer) {
    const scenario = createWaitingContentionScenario(transfer);
    const offsetX = [-0.14, 0.10, 0.15, -0.17, 0.13];
    const slots = scenario.map.waiting_areas[0].channels.flatMap(row => row.slot_centers_m);
    for (const [index, slot] of slots.entries()) slot[0] += offsetX[index];

    const world = new CorridorWorld();
    const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, sweptActor: () => true });
    const starts = [], finishes = [], recentered = new Set(), exits = {};
    const closePose = (actual, expected) => assert(Math.hypot(...actual.map((value, axis) => value - expected[axis])) < 1e-8);
    let previous = world.reset(scenario);
    audit.step(previous.agents);
    for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
      const { observation, events } = world.step();
      const owners = observation.waiting_areas.box.slots;
      for (const event of events) {
        const actor = observation.agents.find(row => row.id === event.agent_id);
        if (event.type === "box_transfer_start") {
          closePose(previous.agents.find(row => row.id === event.agent_id).position_m, slots[event.slot]);
          assert.equal(owners[event.slot].agent_id, event.agent_id);
          assert.equal(owners[event.target_slot].agent_id, event.agent_id);
          starts.push(event.agent_id);
        }
        if (event.type === "box_transfer_end") {
          closePose(actor.position_m, slots[event.target_slot]);
          assert.equal(Math.hypot(...actor.velocity_mps), 0);
          finishes.push(event.agent_id);
        }
        if (event.type === "box_release" && finishes.includes(event.agent_id)) {
          assert.equal(event.movement_id, "second-shared");
          assert(Math.abs(actor.position_m[0]) < 1e-8);
          recentered.add(event.agent_id);
        }
        if (event.type === "despawn") exits[event.agent_id] = event.tick;
      }
      audit.step(observation.agents);
      previous = observation;
    }
    return { arrivals: scenario.arrivals, starts, finishes, recentered: [...recentered], exits, audit: audit.result() };
  }

  const fixed = run(false), scheduled = run(true);
  assert.deepEqual(scheduled.arrivals, fixed.arrivals);
  assert.deepEqual(fixed.starts, []);
  assert.deepEqual(scheduled.starts, ["west-head", "east-head", "west-rear"]);
  assert.deepEqual(scheduled.finishes, scheduled.starts);
  assert.deepEqual(scheduled.recentered, scheduled.starts);
  assert.equal(scheduled.exits.resident, fixed.exits.resident);
  for (const id of scheduled.starts) assert(scheduled.exits[id] < fixed.exits[id]);
  for (const { exits, audit } of [fixed, scheduled]) {
    assert.equal(Object.keys(exits).length, 4);
    assert.equal(audit.overlapping_frames, 0);
    assert.equal(audit.swept_actors.overlapping_intervals, 0);
    assert.equal(audit.swept_actors.inconclusive_intervals, 0);
  }
});
