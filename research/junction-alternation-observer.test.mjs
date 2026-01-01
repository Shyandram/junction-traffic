import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";

const STEP_NS = 100_000_000;
const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, width_m: 3, successors, allowed_types: ["car", "motorcycle"] });
const map = {
  topology_version: "connected-3d-v1",
  lanes: [lane("west", [[-30, 0, 0], [-2, 0, 0]], ["east"]), lane("east", [[2, 0, 0], [25, 0, 0]]),
    lane("south", [[0, -30, 0], [0, -2, 0]], ["north"]), lane("north", [[0, 2, 0], [0, 25, 0]])],
  movements: [
    { id: "we", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-2, 0, 0], [2, 0, 0]], conflict_movement_ids: ["sn"] },
    { id: "sn", incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [[0, -2, 0], [0, 2, 0]] },
  ],
  stop_lines: [{ id: "w", lane_id: "west", line_m: [[-2, -1.5, 0], [-2, 1.5, 0]] },
    { id: "s", lane_id: "south", line_m: [[-1.5, -2, 0], [1.5, -2, 0]] }],
  signal_groups: [],
};
const binding = { id: "town", conflict_zone: { center_m: [0, 0, 0], length_m: 4, width_m: 4 },
  approaches: [{ id: "major", movement_id: "we", stop_line_id: "w", receiving_distance_m: 4 },
    { id: "minor", movement_id: "sn", stop_line_id: "s", receiving_distance_m: 4 }] };

function car(id, inlet, front, { speed = 0, z = 0, side = 0, type = "car" } = {}) {
  const west = inlet === "west";
  const laneId = front >= 3 ? west ? "east" : "north" : inlet;
  return { id, source_track_id: `track-${id}`, type, length_m: 2, width_m: 1, valid: true, lane_id: laneId,
    s_m: Math.max(0, 25 + front), yaw_rad: west ? 0 : Math.PI / 2,
    position_m: west ? [front - 1, side, z] : [side, front - 1, z], velocity_mps: west ? [speed, 0, 0] : [0, speed, 0] };
}

function fixture() {
  return [
    [car("a", "west", -2.1), car("b", "west", -6), car("c", "south", -2.1), car("d", "south", -6)],
    [car("a", "west", -1.9), car("b", "west", -6), car("c", "south", -2.1), car("d", "south", -6)],
    [car("a", "west", 9), car("b", "west", -2.1), car("c", "south", -2.1), car("d", "south", -6)],
    [car("a", "west", 9), car("b", "west", -2.1), car("c", "south", -1.9), car("d", "south", -6)],
    [car("a", "west", 9), car("b", "west", -2.1), car("c", "south", 9), car("d", "south", -2.1)],
    [car("a", "west", 9), car("b", "west", -2.1), car("c", "south", 9), car("d", "south", -1.9)],
  ];
}

async function measure(frames, spec = binding, { siteMap = map, signalIntervals = [] } = {}) {
  const { measureJunctionAlternation } = await import("./junction-alternation-observer.mjs");
  const scenario = { manifest: { schema_version: "0.1", scenario_id: "observed-test", site_id: "test", step_ns: STEP_NS,
    duration_ticks: frames.length - 1, coordinate_frame: { axes: "ENU" } }, map: siteMap, signalIntervals,
    async *frames() { yield* frames.map((agents, tick) => ({ agents, tick })); } };
  return measureJunctionAlternation(scenario, spec);
}

test("observes a change and a repeated release only while both head vehicles can use a clear junction", async () => {
  const report = await measure(fixture());
  assert.equal(report.observed_passages, 3);
  assert.equal(report.contested_passages, 3);
  assert.equal(report.eligible_decisions, 2);
  assert.equal(report.alternated, 1);
  assert.equal(report.repeated_approach, 1);
  assert.equal(report.alternation_rate, 0.5);
  assert.deepEqual(report.passages.map(row => [row.agent_id, row.outcome, row.reason, row.estimated_time_ns]), [
    ["a", "excluded", "no_known_predecessor", 50_000_000],
    ["c", "alternated", null, 250_000_000],
    ["d", "repeated_approach", null, 450_000_000],
  ]);
});

test("an occupied rival outlet and an overpass yield different evidence", async () => {
  const count = async z => {
    const frames = fixture().slice(0, 4);
    for (const agents of frames) agents.push(car("parked", "west", 5, { z }));
    return measure(frames);
  };
  const blocked = await count(0);
  assert.equal(blocked.passages[1].reason, "no_competing_queue");
  assert.deepEqual(blocked.passages[1].blocked_approach_ids, ["major"]);
  assert.equal(blocked.alternation_rate, null);
  const bridge = await count(7);
  assert.equal(bridge.passages[1].outcome, "alternated");
});

test("known occlusion, ambiguous order and a predecessor still in the junction never imply a release choice", async () => {
  const occluded = await measure(fixture(), { ...binding, unobserved_intervals: [{ tick: 3, until_tick: 4 }] });
  assert.equal(occluded.passages[1].reason, "coverage_gap");
  assert.equal(occluded.passages[2].reason, "no_known_predecessor");
  assert.equal(occluded.alternation_rate, null);

  const overlapping = fixture().slice(0, 4);
  overlapping[2][0] = car("a", "west", 2.4);
  assert.equal((await measure(overlapping)).passages[1].reason, "junction_occupied");

  const simultaneous = fixture().slice(0, 4);
  simultaneous[3][1] = car("b", "west", -1.9);
  const ambiguous = await measure(simultaneous);
  assert.deepEqual(ambiguous.passages.slice(1).map(p => p.reason), ["simultaneous_passages", "simultaneous_passages"]);
});

test("invalid track samples do not synthesize a crossing through the gap or seed the order", async () => {
  const frames = fixture();
  const { id, type, source_track_id, width_m, length_m } = frames[2][2];
  frames[2][2] = { id, type, source_track_id, width_m, length_m, valid: false };
  const report = await measure(frames);
  assert.deepEqual(report.passages.map(row => row.agent_id), ["a", "d"]);
  assert.equal(report.passages[1].reason, "no_known_predecessor");
  assert.equal(report.coverage.invalid_pose_frames, 1);
});

test("an active or missing signal cannot seed the predecessor of a later known-dark passage", async () => {
  const siteMap = { ...map, signal_groups: [
    { id: "west-phase", movement_ids: ["we"], stop_line_ids: ["w"] },
    { id: "south-phase", movement_ids: ["sn"], stop_line_ids: ["s"] },
  ] };
  const signalIntervals = siteMap.signal_groups.flatMap(({ id }) => [
    { signal_group_id: id, tick: 0, until_tick: 2, state: "green", source: "test" },
    { signal_group_id: id, tick: 2, until_tick: 4, state: "off", source: "test" },
  ]);
  const report = await measure(fixture(), binding, { siteMap, signalIntervals });
  assert.deepEqual(report.passages.map(p => p.reason),
    ["controlled_or_unknown_signal", "no_known_predecessor", "controlled_or_unknown_signal"]);
  assert.equal(report.eligible_decisions, 0);
});

test("the paired demo reports outcome denominators independently of simulator release events", () => {
  const run = spawnSync(process.execPath, ["research/junction-alternation-cli.mjs", "--demo", "--summary"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const { fixed, alternating } = JSON.parse(run.stdout).cases;
  assert.equal(fixed.observed_passages, 296);
  assert.equal(alternating.observed_passages, 296);
  assert(fixed.contested_passages > 0);
  assert.equal(fixed.alternation_rate, null);
  assert.equal(alternating.eligible_decisions, 70);
  assert.equal(alternating.alternated, 70);
  assert.equal(alternating.passages, undefined);
});
