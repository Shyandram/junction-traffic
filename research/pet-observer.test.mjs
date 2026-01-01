import assert from "node:assert/strict";
import test from "node:test";

import { createPetObserver, measurePet } from "./pet-observer.mjs";

const second = 1_000_000_000;
const map = {
  lanes: [{ id: "north", successors: ["out"] }, { id: "out", successors: [] }],
  movements: [{ id: "right-turn", incoming_lane_id: "north", outgoing_lane_id: "out" }],
  stop_lines: [], signal_groups: [],
};
const binding = {
  id: "turn-moto", point_m: [0, 0, 0], threshold_s: 3, max_lateral_m: 0.4, vertical_tolerance_m: 0.5,
  leader: { type: "car", movement_id: "right-turn", direction_xy: [1, 0] },
  follower: { type: "motorcycle", lane_id: "north", direction_xy: [0, 1] },
};

function car(id, east, north = 0, up = 0) {
  return { id, type: "car", valid: true, movement_id: "right-turn", position_m: [east, north, up], yaw_rad: 0, length_m: 2 };
}

function moto(id, north, east = 0, up = 0) {
  return { id, type: "motorcycle", valid: true, lane_id: "north", position_m: [east, north, up], yaw_rad: Math.PI / 2, length_m: 1 };
}

function run(frames, spec = binding, ticks = frames.map((_, tick) => tick)) {
  const observer = createPetObserver(map, [spec], { step_ns: second });
  frames.forEach((agents, index) => observer.observe({ tick: ticks[index], time_ns: ticks[index] * second, agents }));
  const report = observer.finish();
  return { report, outcome: report.by_conflict[spec.id], leaders: report.events.filter(event => event.type === "pet_leader_outcome") };
}

test("measures car rear to motorcycle front and counts observed cars with no later motorcycle", () => {
  const { outcome, leaders } = run([
    [car("c1", -0.5)],
    [car("c1", 1.5), moto("m1", -1)],
    [moto("m1", 0.5)],
    [car("c2", 0.8)], [car("c2", 1.2)], [], [], [],
  ]);
  assert.equal(outcome.leader_passages, 2);
  assert.equal(outcome.follower_passages, 1);
  assert.equal(outcome.observable_leaders, 2);
  assert.equal(outcome.near_conflicts, 1);
  assert.equal(outcome.near_conflicts_per_observable_leader, 0.5);
  assert.equal(outcome.mean_near_pet_s, 0.583333333);
  assert.equal(leaders[0].leader_time_ns, 750_000_000);
  assert.equal(leaders[0].follower_time_ns, 1_333_333_333);
  assert.equal(leaders[0].follower_id, "m1");
  assert.equal(leaders[1].outcome, "no_near_conflict");
});

test("uses the latest preceding car and first follower, including distinct estimates in one sampling interval", () => {
  const { outcome, leaders } = run([
    [car("c1", 0.75), car("c2", 0.3), moto("m1", -1.4)],
    [car("c1", 1.75), car("c2", 1.3), moto("m1", -0.4), moto("m2", -1)],
    [moto("m2", 0)], [], [], [],
  ]);
  assert.equal(outcome.observable_leaders, 2);
  assert.equal(outcome.near_conflicts, 1);
  assert.equal(leaders[0].outcome, "no_near_conflict");
  assert.equal(leaders[1].leader_id, "c2");
  assert.equal(leaders[1].follower_id, "m1");
  assert.equal(leaders[1].pet_s, 0.2);
});

test("flags equal timestamps and right truncation without assigning either as a confirmed non-conflict", () => {
  const { outcome, leaders } = run([
    [car("c1", 0.5), moto("m1", -1)], [car("c1", 1.5), moto("m1", 0)], [],
    [car("c2", 0.5)], [car("c2", 1.5)],
  ]);
  assert.equal(outcome.leader_passages, 2);
  assert.equal(outcome.observable_leaders, 0);
  assert.equal(outcome.censored_leaders, 2);
  assert.equal(outcome.near_conflicts_per_observable_leader, null);
  assert.equal(leaders[0].reason, "ambiguous_equal_time");
  assert.equal(leaders[1].reason, "right_censored");
});

test("censors a potential motorcycle crossing whose bracketing observations are separated by missing samples", () => {
  const { outcome, leaders } = run([
    [car("c1", 0.5)], [car("c1", 1.5), moto("m1", -1)],
    [{ ...moto("m1", -1), valid: false }], [moto("m1", 0.5)], [], [],
  ]);
  assert.equal(outcome.follower_passages, 0);
  assert.equal(outcome.uncertain_follower_passages, 1);
  assert.equal(outcome.censored_leaders, 1);
  assert.equal(leaders[0].reason, "observation_gap");
});

test("censors a skipped frame even in the absence of a tracked motorcycle", () => {
  const { outcome, leaders } = run([[car("c1", 0.5)], [car("c1", 1.5)], [], [], []], binding, [0, 1, 3, 4, 5]);
  assert.equal(outcome.follower_passages, 0);
  assert.equal(outcome.censored_leaders, 1);
  assert.equal(leaders[0].reason, "observation_gap");
});

test("distinguishes a declared coarse PET cadence from a missing scheduled frame", () => {
  const sample = (ticks) => {
    const observer = createPetObserver(map, [binding], { step_ns: second, sample_every_ticks: 2 });
    const byTick = new Map([[1, [car("c", 0.5)]], [3, [car("c", 1.5), moto("m", -1)]],
      [5, [moto("m", 0.5)]], [7, [moto("m", 2)]]]);
    for (const tick of ticks) observer.observe({ tick, time_ns: tick * second, agents: byTick.get(tick) ?? [] });
    return observer.finish();
  };
  const complete = sample([1, 3, 5, 7, 9]);
  const gap = sample([1, 3, 7, 9]);
  assert.equal(complete.by_conflict[binding.id].near_conflicts, 1);
  assert.equal(complete.events.find(event => event.role === "leader").time_ns, 2 * second);
  assert.equal(gap.by_conflict[binding.id].uncertain_follower_passages, 1);
  assert.equal(gap.events.find(event => event.type === "pet_leader_outcome").reason, "observation_gap");
  assert.throws(() => sample([1, 2]), /sampling cadence/i);
});

test("requires the appropriate ENU location, direction, binding and continuous track", () => {
  const { outcome, leaders } = run([
    [car("c1", 0.5), car("bridge", 0.5, 0, 6)],
    [car("c1", 1), car("bridge", 1.5, 0, 6)],
    [car("c1", 1 + 1e-10), moto("far", -1, 2), moto("reverse", 0), { ...moto("wrong", -1), lane_id: "out" }],
    [car("c1", 1.5), moto("far", 0, 2), moto("reverse", -1), moto("wrong", 0)], [], [], [],
  ]);
  assert.equal(outcome.leader_passages, 1);
  assert.equal(outcome.follower_passages, 0);
  assert.equal(leaders[0].leader_time_ns, 2 * second);
  assert.equal(leaders[0].outcome, "no_near_conflict");
});

test("validates point geometry and the observation clock and supports exact threshold membership", () => {
  assert.throws(() => createPetObserver(map, [{ ...binding, point_m: [0, 0] }], { step_ns: second }), /point/i);
  assert.throws(() => createPetObserver(map, [{ ...binding, leader: { ...binding.leader, movement_id: "absent" } }],
    { step_ns: second }), /movement/i);
  assert.throws(() => run([[], []], binding, [1, 1]), /tick/i);
  const { outcome, leaders } = run([
    [car("c1", 0.5)], [car("c1", 1.5)], [], [moto("m1", -1)], [moto("m1", 0)],
  ]);
  assert.equal(outcome.near_conflicts, 1);
  assert.equal(leaders[0].pet_s, 3);
});

test("the world adapter applies the same observer to synchronous simulation frames", async () => {
  const frames = [[car("a", 0.5)], [car("a", 1.5), moto("m", -1)], [moto("m", 0)], [], [], []];
  const manifest = { scenario_id: "shared", step_ns: second, source: { dataset: "synthetic" } };
  const scenario = { manifest, map };
  let tick = 0;
  let closed = false;
  const at = () => ({ tick, time_ns: tick * second, agents: frames[tick] });
  const world = {
    reset(input) { assert.equal(input, scenario); return at(); },
    step() { tick++; return { observation: at(), done: tick + 1 === frames.length }; },
    close() { closed = true; },
  };
  const result = await measurePet(scenario, [binding], { world });
  assert.deepEqual(result, { scenario_id: "shared", source: manifest.source, ...run(frames).report });
  assert.equal(closed, true);
});

test("default ReplayWorld closes a known occlusion at despawn so later exposures remain observable", async () => {
  const snapshots = [
    [car("gap-car", 0.5)], [car("gap-car", 1.5), moto("occluded", -1)],
    [{ id: "occluded", type: "motorcycle", valid: false, length_m: 1 }], [],
    [car("clear-car", 0.5)], [car("clear-car", 1.5)], [], [], [],
  ];
  const manifest = { schema_version: "0.1", scenario_id: "pet-replay", site_id: "test", coordinate_frame: { axes: "ENU" },
    step_ns: second, duration_ticks: snapshots.length - 1, source: { dataset: "synthetic" } };
  const scenario = {
    manifest, map, signalIntervals: [],
    async *frames() {
      let previous = [];
      for (const [tick, snapshot] of snapshots.entries()) {
        const agents = snapshot.map(agent => ({ ...agent, width_m: 0.8, source_track_id: `orig-${agent.id}`,
          ...(agent.valid ? { velocity_mps: [1, 0, 0], s_m: 1 } : {}) }));
        const present = agents.map(agent => agent.id);
        const events = [
          ...present.filter(id => !previous.includes(id)).map(agent_id => ({ type: "spawn", agent_id })),
          ...previous.filter(id => !present.includes(id)).map(agent_id => ({ type: "despawn", agent_id })),
        ];
        previous = present;
        yield { tick, agents, events };
      }
    },
  };
  const report = await measurePet(scenario, [binding]);
  const outcomes = report.events.filter(event => event.type === "pet_leader_outcome");
  assert.equal(report.by_conflict[binding.id].observable_leaders, 1);
  assert.equal(outcomes[0].reason, "observation_gap");
  assert.equal(outcomes[1].outcome, "no_near_conflict");
  assert.equal(report.events[0].source_track_id, "orig-gap-car");
});

test("an initially occluded explicitly assigned track censors only overlapping leader windows", () => {
  const observer = createPetObserver(map, [binding], { step_ns: second });
  const snapshots = [
    [car("gap-car", 0.5), { id: "hidden", type: "motorcycle", lane_id: "north", valid: false }],
    [car("gap-car", 1.5)], [], [car("clear-car", 0.5)], [car("clear-car", 1.5)], [], [], [],
  ];
  snapshots.forEach((agents, tick) => observer.observe({ tick, time_ns: tick * second, agents },
    tick === 1 ? [{ type: "despawn", agent_id: "hidden" }] : []));
  const { by_conflict, events } = observer.finish();
  const outcomes = events.filter(event => event.type === "pet_leader_outcome");
  assert.equal(by_conflict[binding.id].observable_leaders, 1);
  assert.equal(outcomes[0].reason, "observation_gap");
  assert.equal(outcomes[1].outcome, "no_near_conflict");
});
