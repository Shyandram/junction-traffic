import assert from "node:assert/strict";
import test from "node:test";

import { compareWaitingTransfers, createWaitingTransferScenario } from "./corridor-waiting-transfer-demo.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

function execute(scenario) {
  const world = new CorridorWorld();
  // review M-6: every run is audited for footprint overlap, vehicles and roadside stops, the transfer swept between frames
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, sweptActor: () => true });
  audit.step(world.reset(scenario).agents);
  const frames = Array.from({ length: scenario.manifest.duration_ticks }, () => {
    const frame = world.step();
    audit.step(frame.observation.agents);
    return frame;
  });
  return { frames, events: frames.flatMap(frame => frame.events), footprint: audit.result() };
}

function assertNoOverlap(footprint) {
  assert.equal(footprint.overlapping_frames, 0);
  assert.equal(footprint.swept_actors.overlapping_intervals, 0);
  assert.equal(footprint.swept_actors.inconclusive_intervals, 0);
}

test("a stopped rider steers between two reserved rows and keeps the original destination", () => {
  const { frames, events } = execute(createWaitingTransferScenario(true));
  const stop = events.find(event => event.type === "box_enter");
  const start = events.find(event => event.type === "box_transfer_start");
  const end = events.find(event => event.type === "box_transfer_end");
  const release = events.find(event => event.type === "box_release");
  const exit = events.find(event => event.type === "despawn" && event.agent_id === "rider");
  assert(stop.tick < start.tick && start.tick < end.tick && end.tick < release.tick && release.tick < exit.tick);
  assert.equal(stop.channel_id, "west");
  assert.equal(start.target_channel_id, "east");
  assert.equal(release.channel_id, "east");
  assert.equal(release.movement_id, "second-east");
  const moving = frames.filter(({ observation }) => observation.tick >= start.tick && observation.tick < end.tick);
  assert(moving.length > 5);
  let prior = frames[start.tick - 2].observation.agents.find(row => row.id === "rider").position_m;
  for (const { observation } of moving) {
    const slots = observation.waiting_areas.box.slots;
    assert.deepEqual(slots.map(row => row.agent_id), ["rider", "rider"]);
    const rider = observation.agents.find(row => row.id === "rider");
    const limit = 1.2 * 0.1 + 1e-8;
    assert(Math.hypot(...rider.position_m.map((value, axis) => value - prior[axis])) <= limit);
    assert(Math.hypot(...rider.velocity_mps) <= 1.2 + 1e-8);
    prior = rider.position_m;
  }
  const arrived = frames[end.tick - 1].observation;
  assert.deepEqual(arrived.waiting_areas.box.slots.map(row => row.agent_id), [null, "rider"]);
  assert.equal(Math.hypot(...arrived.agents.find(row => row.id === "rider").velocity_mps), 0);
  assert.equal(frames[exit.tick - 2].observation.agents.find(row => row.id === "rider").lane_id, "sink");
});

test("a later destination closure keeps the completed transfer waiting at the normal exit gate", () => {
  const scenario = createWaitingTransferScenario(true);
  scenario.closures.push({ lane_id: "out-east", tick: 140, until_tick: 351 });
  const { events } = execute(scenario);
  const end = events.find(event => event.type === "box_transfer_end");
  const release = events.find(event => event.type === "box_release");
  assert(end.tick < 351);
  assert.equal(end.target_channel_id, "east");
  assert(release.decision_tick >= 351);
});

test("an occupied target row leaves the source rider in their original slot", () => {
  const scenario = createWaitingTransferScenario(true);
  const [rider] = scenario.arrivals;
  scenario.arrivals[0] = { ...rider, tick: 12 };
  scenario.arrivals.push({ ...rider, id: "target-rider", route_lane_ids: ["feeder", "approach-east", "holding-east", "out-east", "sink"] });
  scenario.closures.push({ lane_id: "out-east", tick: 115, until_tick: 510 });
  const { events, frames } = execute(scenario);
  const stopped = events.find(event => event.type === "box_enter" && event.agent_id === "rider");
  const slots = frames[stopped.tick - 1].observation.waiting_areas.box.slots;
  assert.deepEqual(slots.map(row => row.agent_id), ["rider", "target-rider"]);
  assert.equal(events.some(event => event.type === "box_transfer_start"), false);
  assert.equal(events.find(event => event.type === "box_release" && event.agent_id === "rider").channel_id, "west");
});

// T2 (G27 1b Task 7D, resolution 6, census table 3 row 3.2): "pre-g27" pauses the transfer in one tick. "off" brakes the transfer clock at capability
// (clock rate falls by at most capability*dt / 1.2 m/s per tick, motorcycle 3.5 m/s2): blocked from tick 141, rolling to tick 143, held from 144.
// The "(g27-1b)" twin is the plan's "waiting transfer blocked mid-move brakes at capability in off".
function blockedTransferScenario(legacy, extraStops = []) {
  const scenario = createWaitingTransferScenario(true);
  scenario.manifest.closed_loop.behaviour_legacy = legacy;
  scenario.closures = [{ lane_id: "holding-east", tick: 140, until_tick: 160 }];
  scenario.map.roadside_stops = [{ id: "blocked-outlet", lane_id: "out", type: "motorcycle", s_m: 5,
    lateral_offset_m: 0, kind: "obstruction", clear_tick: 453 }, ...extraStops];
  return scenario;
}

for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`physical outlet obstruction can trigger the handoff and an in-box lane closure pauses it${suffix}`, () => {
  const scenario = blockedTransferScenario(legacy);
  const { events, frames, footprint } = execute(scenario);
  if (legacy === "off") assertNoOverlap(footprint); // review M-6
  assert(events.some(event => event.type === "box_transfer_start" && event.tick < 140));
  const actor = tick => frames[tick - 1].observation.agents.find(row => row.id === "rider");
  const holdFrom = legacy === "pre-g27" ? 141 : 144;
  const paused = actor(holdFrom);
  for (let tick = 141; tick <= 160; tick++) {
    assert.equal(actor(tick).wait_reason, "waiting_area_transfer_blocked");
    const speed = Math.hypot(...actor(tick).velocity_mps), before = Math.hypot(...actor(tick - 1).velocity_mps);
    if (legacy === "off") assert.ok(before - speed <= 3.5 * 0.1 + 1e-9, `tick ${tick}: within capability`);
    if (tick < holdFrom) {
      assert.ok(speed > 0, `tick ${tick}: still rolling`);
      continue;
    }
    assert.deepEqual(actor(tick).position_m, paused.position_m);
    assert.equal(speed, 0);
  }
  assert(events.some(event => event.type === "box_transfer_end" && event.tick > 160));
  if (legacy === "off") assert.deepEqual(events.filter(event => event.type === "box_transfer_end").map(event => event.tick), [215]);
});


// Review M-6: a parked motorcycle in the target lane next to the transfer path, at the nearest station that still lets the transfer start (its
// envelope check refuses s = 1.5 m). The blocked transfer rolls in "off" exactly as without it (to tick 143, held from 144), and nothing overlaps.
test("a blocked transfer that still rolls in off keeps clear of an obstacle next to its path (g27-1b)", () => {
  const near = { id: "near", lane_id: "holding-east", type: "motorcycle", s_m: 1, lateral_offset_m: 0.4, kind: "obstruction", clear_tick: 453 };
  const plain = execute(blockedTransferScenario("off"));
  const { events, frames, footprint } = execute(blockedTransferScenario("off", [near]));
  assertNoOverlap(footprint);
  assert.equal(events.filter(event => event.type === "box_transfer_start").length, 1);
  const rider = (run, tick) => run.frames[tick - 1].observation.agents.find(row => row.id === "rider");
  for (let tick = 140; tick <= 160; tick++) assert.deepEqual(rider({ frames }, tick), rider(plain, tick), `tick ${tick}: the same pose and speed`);
  assert.ok(Math.hypot(...rider({ frames }, 142).velocity_mps) > 0 && Math.hypot(...rider({ frames }, 144).velocity_mps) === 0);
  assert.ok(!events.some(event => /_overrun$|^safety_brake$|contact/.test(event.type)));
});

test("a transfer option cannot cross an unrelated lane or point to a rearward slot", () => {
  const lane = createWaitingTransferScenario(true);
  lane.map.lanes.push({ id: "cross-aisle", centerline_m: [[8.5, 2, 0], [8.5, 7, 0]], width_m: 0.5,
    allowed_types: ["motorcycle"], successors: [] });
  assert.throws(() => new CorridorWorld().reset(lane), /transfer.*cross-aisle/i);
  const invalid = createWaitingTransferScenario(true);
  invalid.map.waiting_areas[0].channels[1].slot_centers_m = [[10, 2, 0]];
  assert.throws(() => new CorridorWorld().reset(invalid), /transfer.*forward/i);
});

test("the matched closed-outlet case completes the same demand without a swept overlap", () => {
  const { cases } = compareWaitingTransfers();
  const baseline = cases["fixed-row"];
  assert.equal(baseline.demand_sha256, cases.transfer.demand_sha256);
  assert.equal(baseline.last_lane_id, cases.transfer.last_lane_id);
  assert(baseline.events.at(-1).tick > cases.transfer.events.at(-1).tick);
  for (const { footprint_audit } of Object.values(cases)) {
    assert.equal(footprint_audit.overlapping_frames, 0);
    assert.equal(footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(footprint_audit.swept_actors.inconclusive_intervals, 0);
  }
});
