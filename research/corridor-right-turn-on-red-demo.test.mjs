import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";

const demoPath = "research/corridor-right-turn-on-red-demo.mjs";

async function demo() {
  return import("./corridor-right-turn-on-red-demo.mjs");
}

function eventsFor(scene) {
  const world = new CorridorWorld();
  world.reset(scene);
  const events = [];
  let frame;
  do {
    frame = world.step();
    events.push(...frame.events);
  } while (!frame.done);
  return events;
}

test("matched approaches reproduce the California and Québec right-turn restrictions", () => {
  const result = spawnSync(process.execPath, [demoPath], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  const { "california-circular": circular, "california-arrow": arrow, "quebec-unrestricted": unrestricted,
    "quebec-montreal": montreal, "quebec-timed": timed } = report.cases;

  for (const row of Object.values(report.cases)) {
    assert.equal(row.demand_sha256, report.demand_sha256);
    assert.equal(row.completed, row.requested);
    assert.equal(row.turns.length, 4);
    assert.deepEqual(row.violations, []);
    assert.equal(row.footprint_audit.overlapping_frames, 0);
    assert.equal(row.footprint_audit.swept_actors.overlapping_intervals, 0);
    assert.equal(row.footprint_audit.swept_actors.inconclusive_intervals, 0);
    assert(row.footprint_audit.swept_actors.intervals_with_selected_actor > 0);
  }

  for (const permitted of [circular, unrestricted]) {
    for (const { pass, stop_tick } of permitted.turns) {
      assert.equal(pass.signal_state, "red");
      assert.equal(pass.red_display, "circular");
      assert.equal(pass.entry_source, "right_turn_on_red");
      assert(stop_tick > 0 && stop_tick < pass.tick);
    }
    const [car, pedestrian, bicycle] = permitted.turns;
    assert(car.yield_waits.some(row => row.priority_agent_id === "priority-car"));
    assert(bicycle.yield_waits.some(row => row.priority_agent_id === "priority-bicycle"));
    assert(pedestrian.wait_ticks.pedestrian_crossing > 0);
    assert(permitted.pedestrian_crosswalk_exit_tick > 0 && pedestrian.pass.tick > permitted.pedestrian_crosswalk_exit_tick);
    assert(permitted.priority_passes.every(pass => pass.signal_state === "green"));
  }

  assert.equal(arrow.red_display, "arrow");
  assert.equal(montreal.red_display, "circular");
  for (const prohibited of [arrow, montreal]) {
    assert(prohibited.turns.every(({ pass, stop_tick }) => pass.signal_state === "green" && stop_tick === null));
    assert(prohibited.turns[0].wait_ticks.signal > 0);
  }
  const [{ tick: start, until_tick: end }] = timed.prohibited_intervals;
  assert(timed.turns[0].pass.decision_tick < start);
  for (const turn of timed.turns.slice(1)) {
    assert.equal(turn.pass.signal_state, "red");
    assert(turn.pass.decision_tick >= end);
    assert(turn.stop_tick > end && turn.stop_tick < turn.pass.tick);
  }
  assert(timed.turns[1].wait_ticks.signal > 0);
  assert(timed.turns[2].wait_ticks.queue > 0);
});

test("a newly active restriction holds a stopped turn and the expiry permits a new full stop", async () => {
  const { createRightTurnOnRedScenario } = await demo();
  const scene = createRightTurnOnRedScenario("quebec-timed");
  scene.pedestrians = [];
  const turn = { ...scene.arrivals.find(row => row.id === "turn-priority-car"), entry_front_s_m: 42, entry_speed_mps: 0 };
  scene.arrivals = [turn];
  const unrestricted = structuredClone(scene);
  unrestricted.map.right_turn_on_red[0].prohibited_intervals = [];
  const baseline = eventsFor(unrestricted).find(event => event.type === "signal_pass");
  const start = baseline.tick - 1;
  const end = start + 10;
  scene.map.right_turn_on_red[0].prohibited_intervals = [{ tick: start, until_tick: end }];
  const events = eventsFor(scene);
  const stops = events.filter(event => event.type === "right_turn_on_red_full_stop");
  assert(stops[0].tick <= start);
  assert.equal(stops[1].tick, end + 1);
  assert.equal(events.find(event => event.type === "signal_pass").tick, end + 2);
});

test("modeled violations stay separate from lawful right turns and signal-fault red stays closed", async () => {
  const { createRightTurnOnRedScenario } = await demo();
  const scene = createRightTurnOnRedScenario("california-arrow");
  scene.pedestrians = [];
  const turn = scene.arrivals.find(row => row.id === "turn-priority-car");
  scene.arrivals = [{ ...turn, red_entry: { movement_id: scene.map.right_turn_on_red[0].movement_id, tick: 1, until_tick: 90 } }];
  for (const redDisplay of ["arrow", "circular"]) {
    const signal = scene.map.signal_groups.find(group => group.red_display);
    signal.red_display = redDisplay;
    const events = eventsFor(scene);
    const pass = events.find(event => event.type === "signal_pass");
    assert.equal(pass.signal_state, "red");
    assert.equal(pass.red_display, redDisplay);
    assert.notEqual(pass.entry_source, "right_turn_on_red");
    assert.equal(events.filter(event => event.type === "vehicle_signal_violation").length, 1);
    assert.equal(events.filter(event => event.type === "right_turn_on_red_full_stop").length, 0);
  }

  scene.arrivals = [turn];
  scene.signalFaults = [{ id: "stuck-turn-red", signal_group_id: "turn-signal", kind: "stuck_red", tick: 0, until_tick: 90 }];
  const pass = eventsFor(scene).find(event => event.type === "signal_pass");
  assert(pass.tick > 90);
  assert.equal(pass.entry_source, "right_turn_on_red");
});

test("right-turn permission is bound to an explicitly configured signaling and movement geometry", async () => {
  const { createRightTurnOnRedScenario } = await demo();
  const scene = () => createRightTurnOnRedScenario("california-circular");
  const unconfigured = scene();
  delete unconfigured.map.right_turn_on_red;
  assert(!eventsFor(unconfigured).some(event => event.entry_source === "right_turn_on_red"));

  const badDisplay = scene();
  delete badDisplay.map.signal_groups.find(group => group.red_display).red_display;
  assert.throws(() => new CorridorWorld().reset(badDisplay), /explicit circular or arrow display/);

  const through = scene();
  const major = through.map.signal_groups.find(row => row.id === "major-signal");
  major.red_display = "circular";
  Object.assign(through.map.right_turn_on_red[0], { movement_id: major.movement_ids[0], priority_movement_ids: [] });
  assert.throws(() => new CorridorWorld().reset(through), /right-turn movement/);

  const overlapping = scene();
  overlapping.map.right_turn_on_red[0].prohibited_intervals = [{ tick: 20, until_tick: 80 }, { tick: 40, until_tick: 60 }];
  assert.throws(() => new CorridorWorld().reset(overlapping), /intervals overlap/);

  const noCoverage = scene();
  noCoverage.signalIntervals = noCoverage.signalIntervals.filter(row => row.signal_group_id !== "turn-signal");
  assert(!eventsFor(noCoverage).some(event => event.movement_id === noCoverage.map.right_turn_on_red[0].movement_id && event.type === "signal_pass"));
});

test("a through movement sharing the circular-red signal holds until green", async () => {
  const { createRightTurnOnRedScenario } = await demo();
  const scene = createRightTurnOnRedScenario("california-circular");
  const [turnGroup] = scene.map.signal_groups.filter(group => group.id === "turn-signal");
  const south = scene.map.lanes.find(lane => lane.id === "south");
  south.successors.push("north");
  scene.map.lanes.push({ id: "north", centerline_m: [[0, 8, 0], [0, 52, 0]], successors: [], allowed_types: ["car"], width_m: 3.5 });
  scene.map.movements.push({ id: "south-to-north", incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [[0, -8, 0], [0, 8, 0]] });
  turnGroup.movement_ids.push("south-to-north");
  scene.arrivals = [{ ...scene.arrivals.find(row => row.id === "turn-priority-car"), end_lane_id: "north" }];
  scene.pedestrians = [];
  const events = eventsFor(scene);
  const pass = events.find(row => row.type === "signal_pass");
  assert.equal(pass.movement_id, "south-to-north");
  assert.equal(pass.decision_tick, 460);
  assert.equal(pass.entry_source, undefined);
  assert(!events.some(event => event.type === "right_turn_on_red_full_stop"));
});
