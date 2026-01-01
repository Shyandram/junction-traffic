import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";

test("matched approaches reverse priority between Japan and Singapore and distinguish all-way STOP", () => {
  const result = spawnSync(process.execPath, ["research/corridor-jurisdiction-demo.mjs"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  const { japan, singapore, taiwan, "four-way-stop": stop } = report.cases;
  assert.deepEqual(japan.pulses.two_simultaneous.entry_order, ["north", "west"]);
  assert.deepEqual(singapore.pulses.two_simultaneous.entry_order, ["west", "north"]);
  assert.deepEqual(taiwan.pulses.two_simultaneous.entry_order, ["west", "north"]);
  assert.deepEqual(stop.pulses.two_simultaneous.entry_order, ["west", "north"]);
  assert.deepEqual(singapore.pulses.two_staggered.entry_order, ["west", "north"]);
  assert.deepEqual(stop.pulses.two_staggered.entry_order, ["north", "west"]);
  assert.equal(stop.pulses.two_simultaneous.actors[0].stop_tick, stop.pulses.two_simultaneous.actors[1].stop_tick);
  for (const [row, reason] of [[japan, "left_hand"], [singapore, "right_hand"], [taiwan, "right_hand"]]) {
    assert.equal(row.pulses.four_simultaneous.cycle_releases.length, 1);
    assert.equal(row.pulses.two_simultaneous.cycle_releases.length, 0);
    assert.equal(row.pulses.two_simultaneous.actors.find(actor => actor.approach === row.pulses.two_simultaneous.entry_order[0]).stop_tick, null);
    const waits = row.pulses.four_simultaneous.actors.flatMap(actor => actor.yield_waits);
    assert(waits.length > 0 && waits.every(wait => wait.rule_id === row.rule && wait.priority_reason === reason && wait.priority_agent_id));
  }
  for (const row of Object.values(report.cases)) {
    assert.equal(row.demand_sha256, report.demand_sha256);
    assert.equal(row.completed, 8);
    assert.equal(row.footprint_audit.overlapping_frames, 0);
    assert.equal(row.footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(row.footprint_audit.swept_actors.inconclusive_intervals, 0);
    assert(row.footprint_audit.swept_actors.intervals_with_selected_actor > 0);
    for (const actor of Object.values(row.pulses).flatMap(pulse => pulse.actors)) {
      assert(actor.request_tick <= actor.spawn_tick && actor.spawn_tick < actor.entry_tick);
      assert(actor.entry_tick <= actor.movement_tick && actor.movement_tick < actor.exit_tick);
    }
  }
  assert.equal(stop.pulses.four_simultaneous.cycle_releases.length, 0);
  assert(stop.pulses.four_simultaneous.actors.every(actor => actor.stop_tick < actor.entry_tick));
});

test("left-hand scenarios share geometry and preserve outcomes when declarations are reordered", async () => {
  const { createJurisdictionJunctionScenario } = await import("./corridor-jurisdiction-demo.mjs");
  const japan = createJurisdictionJunctionScenario("japan");
  const singapore = createJurisdictionJunctionScenario("singapore");
  const taiwan = createJurisdictionJunctionScenario("taiwan");
  assert.deepEqual(japan.map.lanes, singapore.map.lanes);
  assert.deepEqual(japan.map.movements, singapore.map.movements);
  assert.deepEqual(japan.arrivals, singapore.arrivals);
  assert.deepEqual(japan.map.lanes.find(row => row.id === "north:in").centerline_m[0], [1.75, 50, 0]);
  assert.deepEqual(taiwan.map.lanes.find(row => row.id === "north:in").centerline_m[0], [-1.75, 50, 0]);
  assert.deepEqual(japan.map.stop_lines, []);
  const passes = scene => {
    const events = [], world = new CorridorWorld();
    world.reset(scene);
    let step;
    do {
      step = world.step();
      events.push(...step.events.filter(event => event.type === "junction_pass"));
    } while (!step.done);
    return events;
  };
  for (const scene of [japan, singapore]) {
    const expected = passes(scene);
    const [junction] = scene.map.unsignalized_junctions;
    for (const rows of [scene.map.lanes, scene.map.movements, scene.arrivals, junction.approaches, junction.movements]) rows.reverse();
    assert.deepEqual(passes(scene), expected);
  }
});

test("scoped equal-road profiles reject marked priorities, turns and explicit STOP controls", async () => {
  const { createJurisdictionJunctionScenario } = await import("./corridor-jurisdiction-demo.mjs");
  for (const name of ["japan", "singapore"]) {
    const scene = () => createJurisdictionJunctionScenario(name);
    const marked = scene();
    marked.map.unsignalized_junctions[0].approaches[0].road_priority = "major";
    assert.throws(() => new CorridorWorld().reset(marked), /unmarked equal-lane approaches/);
    const turning = scene();
    turning.map.unsignalized_junctions[0].movements[0].turn = "left";
    assert.throws(() => new CorridorWorld().reset(turning), /uncontrolled through movements/);
    const controlled = createJurisdictionJunctionScenario("four-way-stop");
    delete controlled.map.all_way_stops;
    controlled.map.unsignalized_junctions = scene().map.unsignalized_junctions;
    assert.throws(() => new CorridorWorld().reset(controlled), /uncontrolled through movements/);
  }
});
