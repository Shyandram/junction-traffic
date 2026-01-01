import assert from "node:assert/strict";
import test from "node:test";

import { CorridorWorld } from "./corridor-world.mjs";
import { runPedestrianZebra } from "./traffic-pedestrian-sumo-benchmark.mjs";

function scene({ preview = 0, hardAhead = 0, step = 0.1, start = 30, walkSpeed = 2, pause = false, outlet = false, legacy } = {}) {
  const ticks = seconds => Math.round(seconds / step);
  const lane = (id, from, to, successors) => ({ id, centerline_m: [[from, 0, 0], [to, 0, 0]], allowed_types: ["car"], successors });
  return {
    manifest: { schema_version: "0.1", scenario_id: "crossing-approach", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: Math.round(step * 1e9), duration_ticks: ticks(32), closed_loop: { model: "lane-following-v1", following: "leader-braking-v1",
        external_flow: true, boundary_exchange: "synchronous-v1", ...(legacy && { behaviour_legacy: legacy }) } },
    map: { topology_version: "connected-3d-v1", lanes: [lane("in", 0, 60, ["out"]), lane("out", 72, 140, [])],
      movements: [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: [[60, 0, 0], [72, 0, 0]] }],
      stop_lines: [], signal_groups: [], crosswalks: [{ id: "walk", path_m: [[65, -9, 0], [65, 9, 0]], conflict_movement_ids: ["through"],
        conflict_bands: [{ movement_id: "through", start_s_m: 8, end_s_m: 10, yield_approach_m: hardAhead,
          ...(preview && { yield_preview_s: preview }) }] }] },
    arrivals: [{ id: "car", type: "car", tick: 1, start_lane_id: "in", end_lane_id: "out", desired_mps: 10, entry_speed_mps: 10, entry_front_s_m: start },
      ...(outlet ? [{ id: "queue", type: "car", tick: 1, start_lane_id: "out", end_lane_id: "out", desired_mps: 10, entry_speed_mps: 0, entry_front_s_m: 7 }] : [])],
    pedestrians: [{ id: "person", crosswalk_id: "walk", tick: 1, speed_mps: walkSpeed }],
    pause: pause && { from: ticks(2), until: ticks(4) }, outletUntil: outlet ? ticks(6) : 0,
  };
}

function run(model) {
  const world = new CorridorWorld();
  world.reset(model);
  const events = [], speeds = [];
  let previousPair, sweptOverlap = 0;
  for (let tick = 1; tick <= model.manifest.duration_ticks; tick++) {
    const paused = model.pause && tick >= model.pause.from && tick < model.pause.until;
    const frame = world.step({ target_tick: tick,
      ...(paused && { pedestrian_speed_caps: [{ agent_id: "person", max_speed_mps: 0 }] }),
      ...(tick > 1 && tick < model.outletUntil && { speed_caps: [{ agent_id: "queue", max_speed_mps: 0 }] }) });
    events.push(...frame.events);
    speeds.push(frame.applied_actions.car?.speed_mps);
    const car = frame.observation.agents.find(agent => agent.id === "car");
    const walker = frame.observation.agents.find(agent => agent.id === "person");
    const pair = car && walker && car.position_m.slice(0, 2).map((value, axis) => value - walker.position_m[axis]);
    if (pair && overlapsDuringStep(previousPair ?? pair, pair, [car.length_m / 2 + 0.25, car.width_m / 2 + 0.25])) sweptOverlap++;
    previousPair = pair;
  }
  return { events, speeds, sweptOverlap };
}

function overlapsDuringStep(before, after, halfSizes) {
  let enter = 0, leave = 1;
  for (const [axis, size] of halfSizes.entries()) {
    const velocity = after[axis] - before[axis];
    if (velocity === 0) {
      if (Math.abs(before[axis]) >= size) return false;
      continue;
    }
    const low = (-size - before[axis]) / velocity, high = (size - before[axis]) / velocity;
    enter = Math.max(enter, Math.min(low, high));
    leave = Math.min(leave, Math.max(low, high));
  }
  return enter < leave - 1e-8;
}

// G27 1b (rulings 1b-AL, R22): the two cases below keep their pre-g27 form on "pre-g27" and have an "(g27-1b)" twin on "off". In "off" a walker that is not a red-light runner waits at the
// band edge while an approaching car cannot stop, so the unslowed "normal" car passes first and nothing brakes late: there is no slowdown and no safety_brake (mode 1 emits none).
test("a walking preview can slow a driver before the actual conflict band is occupied", () => {
  const normal = run(scene({ start: 17, legacy: "pre-g27" }));
  const preview = run(scene({ start: 17, preview: 3, legacy: "pre-g27" }));
  const first = result => result.speeds.findIndex(speed => speed !== undefined && speed < 9.99);
  assert(first(preview) >= 0 && first(preview) < first(normal), JSON.stringify([first(normal), first(preview)]));
  assert(preview.events.some(row => row.type === "movement_enter" && row.agent_id === "car"));
  assert(preview.events.some(row => row.type === "despawn" && row.agent_id === "person"));
});

test("a walking preview can slow a driver before the actual conflict band is occupied (g27-1b)", () => {
  const normal = run(scene({ start: 17, legacy: "off" }));
  const preview = run(scene({ start: 17, preview: 3, legacy: "off" }));
  const first = result => result.speeds.findIndex(speed => speed !== undefined && speed < 9.99);
  assert.deepEqual([first(normal), first(preview)], [-1, 13]); // the unslowed car passes before the waiting walker enters; the preview still slows it, at tick 13
  assert(preview.events.some(row => row.type === "movement_enter" && row.agent_id === "car"));
  assert(preview.events.some(row => row.type === "despawn" && row.agent_id === "person"));
  assert(normal.events.some(row => row.type === "movement_enter" && row.agent_id === "car"));
  assert(normal.events.some(row => row.type === "despawn" && row.agent_id === "person"));
  assert.equal(normal.sweptOverlap + preview.sweptOverlap, 0);
});

test("a late pedestrian preview lets the follower stop before the crossing becomes occupied", () => {
  const spec = { front: 65, walk: 1.2, follower: true };
  const normal = runPedestrianZebra(spec, 0.05, 3, undefined, "pre-g27");
  const stopped = runPedestrianZebra(spec, 0.05, 3, 0.65, "pre-g27");
  assert(normal.brakes.some(event => event.agent_id === "follower" && event.reason === "pedestrian_crossing"));
  assert.equal(stopped.brakes.length, 0);
  assert.equal(stopped.footprint.swept_actors.overlapping_intervals, 0);
  assert.equal(Object.keys(stopped.completed).length, 3);
});

test("a late pedestrian preview lets the follower stop before the crossing becomes occupied (g27-1b)", () => {
  const spec = { front: 65, walk: 1.2, follower: true };
  const normal = runPedestrianZebra(spec, 0.05, 3, undefined, "off");
  const stopped = runPedestrianZebra(spec, 0.05, 3, 0.65, "off");
  // M-8: the late preview still has an effect. Without it the follower reaches the crossing (6.652 s) before the walker steps in (6.875 s) and finishes at 21.5 s; with it
  // the follower stops before the crossing, enters only after the walker has cleared it (10.0 s) and finishes at 22.35 s
  assert.deepEqual([normal.completed.follower, stopped.completed.follower], [21.5, 22.35]);
  assert.ok(normal.gates.follower.entry < normal.gates.person.curb_entry);
  assert.ok(stopped.gates.follower.entry >= stopped.gates.person.clear);
  // mode 1 emits no safety_brake. Since R28 (9bf02a6) `brakes` also reads the overrun events, and the engine has emitted this one since e58037c. The gate closes on the
  // follower 0.0013 m before the line at 0.80 m/s, so the follower cannot stop. Its front crosses the line in tick 135 (observer entry 6.652 s), before the walker
  // steps in (6.875 s). It is one line-only 1.8 event (C-D3 inventory): model onset, not physical, not counted, no overlap (asserted below)
  assert.deepEqual(normal.brakes, [{ type: "pedestrian_crossing_overrun", agent_id: "follower", agent_type: "car", source: "closedGate", reason: "pedestrian_crossing",
    onset: "model", physical: false, counts_as_collision: false, constraint_id: "through", lane_id: "in", s_m: 95.1836667935278, speed_before_mps: 0.8026619840948117,
    capability_mps2: 4, contact_room_m: 0.0013332064721964798, decision_tick: 134, tick: 135 }]);
  assert.equal(normal.footprint.swept_actors.overlapping_intervals, 0);
  assert.equal(Object.keys(normal.completed).length, 3);
  assert.equal(stopped.brakes.length, 0);
  assert.equal(stopped.footprint.swept_actors.overlapping_intervals, 0);
  assert.equal(Object.keys(stopped.completed).length, 3);
});

test("crossing approach matrix compares advance distance, movement preview and outlet pressure", t => {
  const modes = [{ id: "band" }, { id: "fixed", hardAhead: 3 }, { id: "preview", preview: 3 }];
  for (const step of [0.05, 0.1, 0.2]) for (const start of [17, 24, 30, 36, 43]) for (const walkSpeed of [1.2, 2]) {
    for (const pause of [false, true]) for (const outlet of [false, true]) {
      const input = { step, start, walkSpeed, pause, outlet };
      const outcomes = modes.map(mode => {
        const { events, speeds, sweptOverlap } = run(scene({ ...input, ...mode }));
        const passed = events.find(row => row.type === "movement_enter" && row.agent_id === "car");
        const walker = events.find(row => row.type === "despawn" && row.agent_id === "person");
        assert(passed && walker, JSON.stringify({ input, mode }));
        assert.equal(events.filter(row => row.type === "despawn").length, outlet ? 3 : 2);
        assert.equal(sweptOverlap, 0, JSON.stringify({ input, mode }));
        const slowdown = speeds.findIndex(speed => speed !== undefined && speed < 9.99);
        return { id: mode.id, vehicle_entry_s: passed.tick * step, walking_exit_s: walker.tick * step,
          first_slowdown_s: slowdown < 0 ? null : (slowdown + 1) * step,
          brakes: events.filter(row => row.type === "safety_brake").map(({ agent_id, reason }) => [agent_id, reason]) };
      });
      t.diagnostic(JSON.stringify({ ...input, outcomes }));
    }
  }
});
