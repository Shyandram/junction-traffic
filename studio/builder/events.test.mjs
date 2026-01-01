import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildStudioPackage } from "../../port/suite/v1/studio-package.mjs";
import { createLaneNetwork } from "../../research/road-map.mjs";
import { buildActionRows, compileEvents, egoControls, laneId } from "./events.mjs";
import { buildNetwork } from "./network.mjs";
import { validateScenario } from "./scenario.mjs";

function setup(change) {
  const raw = JSON.parse(readFileSync(new URL("./fixtures/crossing.scenario.json", import.meta.url), "utf8"));
  change?.(raw);
  const checked = validateScenario(raw);
  assert.ok(checked.ok, JSON.stringify(checked.issues));
  const network = buildNetwork(checked.scenario);
  const lanes = createLaneNetwork({ topology_version: "connected-3d-v1", lanes: network.lanes, movements: network.movements, stop_lines: [], signal_groups: [] });
  return { scenario: checked.scenario, network, durationTicks: 1200, route: (a, b, t) => lanes.findRoute(a, b, t) };
}
const codes = events => events.issues.map(row => row.code);

test("the studio E2 cell and the compiler produce the same actions.jsonl rows", () => {
  const e2 = buildStudioPackage("e2", "off");
  const rows = buildActionRows({ durationTicks: e2.manifest.duration_ticks, schedule: e2.build.schedule, egoId: e2.build.ego.id, script: e2.build.eventScript });
  assert.deepEqual(rows, e2.actions);
  assert.ok(rows.some(row => row.lateral_targets), "the E2 nudge is in there");
});

test("ego script seconds become ticks and the same boundary rows", () => {
  const { scenario, network, durationTicks, route } = setup(s => {
    s.ego = { road: "rw", direction: "backward", lane_index: 0, s_m: 30, speed_mps: 8, destination: "e", desired_mps: 10,
      script: [{ from_s: 0.5, until_s: 1.2, target_speed_mps: 3 }, { from_s: 2, lateral_target_m: 0.5 }] };
  });
  const events = compileEvents({ scenario, network, durationTicks, route });
  assert.deepEqual(events.issues, []);
  assert.equal(events.egoId, "ego");
  assert.equal(events.lateral, true);
  const rows = buildActionRows({ durationTicks, schedule: events.schedule, egoId: "ego", script: events.script });
  assert.equal(rows.length, 1200);
  assert.deepEqual(rows[0].arrivals, [{ id: "ego", type: "car", start_lane_id: "rw:b0", end_lane_id: "re:f0", entry_front_s_m: 30, desired_mps: 10, entry_speed_mps: 8 }]);
  assert.equal(rows[0].target_tick, 1);
  assert.deepEqual(rows[4].target_speeds, [{ agent_id: "ego", speed_mps: 3 }]);
  assert.equal(rows[11].target_speeds?.length, 1);
  assert.equal(rows[12].target_speeds, undefined);
  assert.deepEqual(rows[20].lateral_targets, [{ agent_id: "ego", offset_m: 0.5 }]);
  assert.deepEqual(egoControls({ max_speed_mps: 5, acceleration_mps2: -1 }, "x"), { speed_caps: [{ agent_id: "x", max_speed_mps: 5 }], accelerations: [{ agent_id: "x", acceleration_mps2: -1 }] });
});

test("an ego or event that is not on a lane blocks", () => {
  const ego = { road: "rw", direction: "backward", lane_index: 0, s_m: 5000, speed_mps: 8, destination: "e" };
  assert.ok(codes(compileEvents(setup(s => { s.ego = ego; }))).includes("position_not_on_lane"));
  assert.ok(codes(compileEvents(setup(s => { s.ego = { ...ego, s_m: 2 }; }))).includes("position_not_on_lane"), "rear of the car would hang off the lane start");
  assert.ok(codes(compileEvents(setup(s => { s.ego = { ...ego, s_m: 30, lane_index: 3 }; }))).includes("position_not_on_lane"));
  assert.ok(codes(compileEvents(setup(s => { s.ego = { ...ego, s_m: 30, destination: "w" }; }))).includes("ego_no_route"), "no U-turn: an eastbound car cannot reach the west end");
  assert.ok(codes(compileEvents(setup(s => { s.events = [{ id: "b", kind: "breakdown", road: "re", direction: "forward", lane_index: 0, s_m: 5000, from_s: 5 }]; }))).includes("position_not_on_lane"));
  assert.ok(codes(compileEvents(setup(s => { s.events = [{ id: "c", kind: "closure", road: "re", direction: "forward", lane_index: 4, from_s: 5, until_s: 9 }]; }))).includes("position_not_on_lane"));
});

test("events compile to the sidecars and rows the core reads", () => {
  const events = compileEvents(setup(s => {
    s.events = [
      { id: "b1", kind: "breakdown", road: "re", direction: "forward", lane_index: 0, s_m: 60, from_s: 10, until_s: 60 },
      { id: "c1", kind: "closure", road: "rn", direction: "forward", lane_index: 0, from_s: 20, until_s: 40 },
      { id: "p1", kind: "pedestrian", road: "rs", s_m: 50, from_s: 15, speed_mps: 1.4 },
      { id: "w1", kind: "weather", condition: "rain", rain_mm_h: 10, grip_scale: 0.8, visibility_m: 300 },
    ];
  }));
  assert.deepEqual(events.issues, []);
  assert.deepEqual(events.closures, [{ lane_id: "rn:f0", tick: 200, until_tick: 400 }]);
  assert.deepEqual(events.weather, { ambient: { condition: "rain", rain_mm_h: 10, grip_scale: 0.8, visibility_m: 300 } });
  assert.equal(events.pedestrians[0].tick, 150);
  assert.equal(events.crosswalks[0].id, events.pedestrians[0].crosswalk_id);
  const [a, b] = events.crosswalks[0].path_m;
  // road rs runs south from the centre, so the crosswalk at 50 m crosses it at y = -50, symmetric about x = 0, wider than the 6.5 m of pavement
  assert.ok(Math.abs(a[1] + 50) < 1e-9 && Math.abs(b[1] + 50) < 1e-9 && Math.abs(a[0] + b[0]) < 1e-9);
  assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) > 6.5, "spans the road");
  // breakdown: arrival at 100, moving 101..105, disabled 106, cleared 600
  const row = tick => events.schedule.get(tick);
  assert.equal(row(100).arrivals[0].id, "b1");
  assert.equal(row(100).arrivals[0].entry_speed_mps, 0);
  assert.ok(row(101).physics.moving && row(105).physics.moving && !row(106).physics.moving);
  assert.equal(row(106).physics.disabled[0].agent_id, "b1");
  assert.deepEqual(row(600).physics.cleared, ["b1"]);
  assert.equal(events.needsBoundary, true);
  assert.equal(laneId("r", "backward", 2), "r:b2");
});

test("a second weather event is ignored with a warning; an event after the end warns", () => {
  const events = compileEvents(setup(s => {
    s.events = [{ id: "w1", kind: "weather", condition: "rain", rain_mm_h: 5 }, { id: "w2", kind: "weather", condition: "fog", visibility_m: 80 },
      { id: "late", kind: "closure", road: "rn", direction: "forward", lane_index: 0, from_s: 500, until_s: 600 }];
  }));
  assert.ok(codes(events).includes("weather_multiple"));
  assert.ok(codes(events).includes("event_after_end"));
  assert.equal(events.weather.ambient.condition, "rain");
});
