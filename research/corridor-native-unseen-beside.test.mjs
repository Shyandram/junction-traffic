// A rider out to one side of his path lies in the neighbouring one, where those coming along it must see him. Synthetic: a rider filters
// past a car held at a red light, keeps his offset into the junction and turns left slowly; a second lane beside converges onto the place
// he is at. Needs JUNCTION_CORE_CLI.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, width_m: 3.25, allowed_types: ["car", "motorcycle"], successors });
const turn = [0, 15, 30, 45, 60, 75, 90].map(a => [25 * Math.sin(a * Math.PI / 180), 25 - 25 * Math.cos(a * Math.PI / 180), 0]);
const scene = (beside, kerbEnd, via = []) => ({ topology_version: "connected-3d-v1",
  lanes: [lane("west", [[-60, 0, 0], [0, 0, 0]], ["east", "north"]), lane("east", [[20, 0, 0], [90, 0, 0]]), lane("north", [[25, 25, 0], [25, 90, 0]]),
    lane("beside", [[-60, beside, 0], [0, beside, 0]], ["onward"]), lane("onward", [[20, kerbEnd, 0], [90, kerbEnd, 0]])],
  movements: [{ id: "straight", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[0, 0, 0], [20, 0, 0]] },
    { id: "left", incoming_lane_id: "west", outgoing_lane_id: "north", path_m: turn, curve_min_radius_m: 25 },
    { id: "kerb", incoming_lane_id: "beside", outgoing_lane_id: "onward", path_m: [[0, beside, 0], ...via, [20, kerbEnd, 0]] }],
  stop_lines: [{ id: "stop", lane_id: "west", line_m: [[0, -1.6, 0], [0, 1.6, 0]] }],
  signal_groups: [{ id: "through", movement_ids: ["straight"], stop_line_ids: ["stop"] }, { id: "turning", movement_ids: ["left"], stop_line_ids: ["stop"] }] });
const car = { id: "car", type: "car", tick: 1, start_lane_id: "west", end_lane_id: "east", route_lane_ids: ["west", "east"],
  entry_front_s_m: 57, entry_speed_mps: 0, desired_mps: 10 };
const rider = (id, start, end, tick, front, speed) => ({ id, type: "motorcycle", tick, start_lane_id: start, end_lane_id: end, route_lane_ids: [start, end],
  entry_front_s_m: front, entry_speed_mps: speed, desired_mps: speed });

async function run(map, arrivals, actions, red = "through") {
  const temp = await mkdtemp(join(tmpdir(), "unseen-beside-"));
  try {
    const directory = join(temp, "package");
    const phase = (signal_group_id, state) => ({ signal_group_id, state, tick: 0, until_tick: 601, source: "synthetic" });
    await writeCorridorPackage({ manifest: { schema_version: "0.1", scenario_id: "unseen-beside", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 600, closed_loop: { model: "lane-following-v1" }, source: { dataset: "synthetic", recording_id: "unseen-beside" } },
    map, arrivals, ...(actions && { actions }), signalIntervals: [phase("through", red === "through" ? "red" : "green"), phase("turning", red === "through" ? "green" : "red")] }, directory);
    const done = spawnSync(cli, [directory, ...(actions ? ["--actions", join(directory, "actions.jsonl")] : [])], { encoding: "utf8", maxBuffer: 1 << 28 });
    assert.equal(done.status, 0, done.stderr);
    return done.stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
  } finally { await rm(temp, { recursive: true, force: true }); }
}

// the slow rider who has filtered past the car, on the near side of it, and turns left
const slow = () => ({ ...rider("x", "west", "north", 2, 20, 1), desired_mps: 1 });
const contactsOf = frames => frames.flatMap(frame => frame.events).filter(event => event.type === "contact");

// Each of these struck before: the rider from the lane beside came along a path on which the other was not.
for (const [end, via, tick] of [[-1.5, [[1.5, -1.5, 0]], 356], [-1.5, [[1.5, -1.5, 0]], 364], [-1.2, [[2, -1.2, 0]], 356], [-1.2, [[2, -1.2, 0]], 364],
  [-0.6, [[4, -0.6, 0]], 356]]) {
  test(`converging on a rider out to one side: kerb path to ${end} m, ${tick / 10} s`, { skip: !cli }, async () => {
    const frames = await run(scene(-3.25, end, via), [car, slow(), rider("y", "beside", "onward", tick, 30, 5)]);
    assert.deepEqual(contactsOf(frames), []);
    assert.ok(frames.some(frame => frame.observation.agents.some(agent => agent.id === "y" && agent.lane_id === "onward")), "the follower got through");
  });
}

// Two paths that cross: whoever waits, the other goes on, and both get through.
for (const tick of [312, 324, 332]) {
  test(`crossing a rider out to one side does not lock: ${tick / 10} s`, { skip: !cli }, async () => {
    const frames = await run(scene(-3.25, 4), [car, slow(), rider("y", "beside", "onward", tick, 30, 5)]);
    assert.deepEqual(contactsOf(frames), []);
    const left = frames.at(-1).observation.agents;
    assert.ok(!left.some(agent => agent.id === "y"), "the crossing rider got through");
    assert.ok(Math.hypot(...left.find(agent => agent.id === "x").velocity_mps) > 0.5, "the turning rider is moving");
  });
}

// He stops at the mouth, half across the path beside (the stop is commanded).
for (const [end, via] of [[-1.5, [[1.5, -1.5, 0]]], [-0.6, [[4, -0.6, 0]]]]) {
  test(`a rider stopped half in the path beside is not run into: kerb path to ${end} m`, { skip: !cli }, async () => {
    const actions = Array.from({ length: 600 }, (_, i) => ({ target_tick: i + 1, ...(i >= 414 && { accelerations: [{ agent_id: "x", acceleration_mps2: -3 }] }) }));
    const frames = await run(scene(-3.25, end, via), [car, slow(), rider("y", "beside", "onward", 420, 30, 5)], actions);
    assert.deepEqual(contactsOf(frames), []);
    const stopped = frames.at(-1).observation.agents.find(agent => agent.id === "x");
    assert.ok(Math.hypot(...stopped.velocity_mps) < 0.1 && stopped.lateral_offset_m < -1, "he stands out to the side");
  });
}

// A car stands just past the junction. The rider who has filtered past the car at the line would come back to the middle of his lane on
// the connector, where only the connector was asked whether there is room: he struck the standing car on the lane after it.
const past = exit => ({ topology_version: "connected-3d-v1",
  lanes: [lane("west", [[-60, 0, 0], [0, 0, 0]], ["east", "north"]), lane("east", [[exit, 0, 0], [90, 0, 0]]), lane("north", [[25, 25, 0], [25, 90, 0]]),
    lane("beside", [[-60, -3.25, 0], [0, -3.25, 0]], ["onward"]), lane("onward", [[20, -3.25, 0], [90, -3.25, 0]])],
  movements: [{ id: "straight", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[0, 0, 0], [exit, 0, 0]] },
    { id: "left", incoming_lane_id: "west", outgoing_lane_id: "north", path_m: turn, curve_min_radius_m: 25 },
    { id: "kerb", incoming_lane_id: "beside", outgoing_lane_id: "onward", path_m: [[0, -3.25, 0], [20, -3.25, 0]] }],
  stop_lines: [{ id: "stop", lane_id: "west", line_m: [[0, -1.6, 0], [0, 1.6, 0]] }],
  signal_groups: [{ id: "through", movement_ids: ["straight"], stop_line_ids: ["stop"] }, { id: "turning", movement_ids: ["left"], stop_line_ids: ["stop"] }] });
for (const [exit, front] of [[3, 4.7], [4, 4.7], [4, 5]]) {
  test(`coming back to the middle looks past the connector: ${exit} m long, a car ${front} m into the lane after it`, { skip: !cli }, async () => {
    const waiting = { ...car, id: "waiting", end_lane_id: "north", route_lane_ids: ["west", "north"] };
    // put there once the rider is let through: he was not held at the line for it
    const standing = { id: "standing", type: "car", tick: 106, start_lane_id: "east", end_lane_id: "east", route_lane_ids: ["east"], entry_front_s_m: front,
      entry_speed_mps: 0, desired_mps: 1 };
    const actions = Array.from({ length: 600 }, (_, i) => ({ target_tick: i + 1, ...(i + 1 >= 106 && { accelerations: [{ agent_id: "standing", acceleration_mps2: -3 }] }) }));
    const frames = await run(past(exit), [waiting, { ...rider("x", "west", "east", 2, 20, 4), desired_mps: 4 }, standing], actions, "turning");
    assert.deepEqual(contactsOf(frames), []);
    assert.ok(frames.some(frame => frame.observation.agents.some(agent => agent.id === "x" && agent.lateral_offset_m < -1)), "he filtered past the car at the line");
  });
}

// A car in a side street's junction waits square to the main road, its nose short of the rider's path. It was laid from its two ends'
// middle points with half its width added across, which for a body lying across the path is half a width nearer than it is, and next to
// nothing along the path: the lane stood for as long as the car did. One lying exactly square had no length there and was not laid at all.
const square = skew => ({ topology_version: "connected-3d-v1",
  lanes: [lane("west", [[-60, 0, 0], [0, 0, 0]], ["east", "north"]), lane("east", [[20, 0, 0], [90, 0, 0]]), lane("north", [[25, 25, 0], [25, 90, 0]]),
    lane("beside", [[-60, -3.25, 0], [0, -3.25, 0]], ["onward"]), lane("onward", [[20, -3.25, 0], [90, -3.25, 0]]),
    lane("south", [[3 - 30 * skew, -30, 0], [3 - 8 * skew, -8, 0]], ["top"]), lane("top", [[3 + 8 * skew, 8, 0], [3 + 40 * skew, 40, 0]])],
  movements: [{ id: "straight", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[0, 0, 0], [20, 0, 0]] },
    { id: "left", incoming_lane_id: "west", outgoing_lane_id: "north", path_m: turn, curve_min_radius_m: 25 },
    { id: "kerb", incoming_lane_id: "beside", outgoing_lane_id: "onward", path_m: [[0, -3.25, 0], [20, -3.25, 0]] },
    { id: "across", incoming_lane_id: "south", outgoing_lane_id: "top", path_m: [[3 - 8 * skew, -8, 0], [3 + 8 * skew, 8, 0]] }],
  stop_lines: [{ id: "stop", lane_id: "west", line_m: [[0, -1.6, 0], [0, 1.6, 0]] }],
  signal_groups: [{ id: "through", movement_ids: ["straight"], stop_line_ids: ["stop"] }, { id: "turning", movement_ids: ["left"], stop_line_ids: ["stop"] }] });
// the car creeps out for `n` ticks up and `n` down, then stands: 0.01 n^2 m
async function across(n, skew = 0) {
  const waiting = { ...car, id: "waiting", end_lane_id: "north", route_lane_ids: ["west", "north"] };
  const crossing = { id: "crossing", type: "car", tick: 1, start_lane_id: "south", end_lane_id: "top", route_lane_ids: ["south", "top"],
    entry_front_s_m: 22, entry_speed_mps: 0, desired_mps: 10 };
  const actions = Array.from({ length: 600 }, (_, i) => ({ target_tick: i + 1,
    accelerations: [{ agent_id: "crossing", acceleration_mps2: i < n ? 1 : i < 2 * n ? -1 : -3 }] }));
  return run(square(skew), [waiting, crossing, { ...rider("x", "west", "east", 2, 20, 4), desired_mps: 4 }], actions, "turning");
}
const final = (frames, id) => frames.at(-1).observation.agents.find(agent => agent.id === id);

test("a car standing nearly square short of the rider's path does not hold him", { skip: !cli }, async () => {
  const frames = await across(24, 0.02);  // its nose stops some 2.7 m short of the path's middle line
  assert.deepEqual(contactsOf(frames), []);
  assert.ok(Math.abs(final(frames, "crossing").position_m[1] + 5) < 0.3, `the car stands where it was put: ${final(frames, "crossing").position_m}`);
  assert.equal(final(frames, "x"), undefined, "the rider got through");
});

test("a car standing square with its nose in the rider's way does hold him", { skip: !cli }, async () => {
  const frames = await across(28);  // nose 0.7 m short of the middle line, and he rides 1.6 m to that side
  assert.deepEqual(contactsOf(frames), []);
  assert.ok(final(frames, "x"), "he has not driven through it");
});
