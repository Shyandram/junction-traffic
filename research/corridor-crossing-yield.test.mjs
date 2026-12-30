// behaviour.yield_at_crossing (rule sheet question 12; signed off 2026-12-26, written for the real places): a turner at a light judges the ones he gives way to
// where the two paths cross. Synthetic junction only: driving on the right, the turner from the west turns north across two
// oncoming lanes whose stop lines are 24 m before the crossing.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";

const skip = process.env.JUNCTION_CORE_CLI ? false : "JUNCTION_CORE_CLI (the core of this worktree) is needed";
const dirs = [];
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

const LINE_X = -15, NEAR = 1.75, FAR = 5.25;  // the turner's line, the two oncoming lanes' middles
function scene() {
  const at = ([x, y]) => [x, y, 0];
  const lane = (id, points, successors = []) => ({ id, centerline_m: points.map(at), successors, allowed_types: ["car", "heavy_vehicle", "motorcycle"] });
  const lanes = [lane("wl", [[-80, -1.75], [LINE_X, -1.75]], ["nl"]), lane("nl", [[1.75, 12], [1.75, 80]]),
    lane("e1", [[100, NEAR], [25, NEAR]], ["w1"]), lane("w1", [[-15, NEAR], [-90, NEAR]]),
    lane("e2", [[100, FAR], [25, FAR]], ["w2"]), lane("w2", [[-15, FAR], [-90, FAR]])];
  const move = (id, from, to, conflicts, path) => ({ id, incoming_lane_id: from, outgoing_lane_id: to, path_m: path.map(at), conflict_movement_ids: conflicts });
  const movements = [
    move("left", "wl", "nl", ["near", "far"], [[LINE_X, -1.75], [-3, -1.75], [0.5, 1], [1.75, 5], [1.75, 12]]),
    move("near", "e1", "w1", ["left"], [[25, NEAR], [-15, NEAR]]),
    move("far", "e2", "w2", ["left"], [[25, FAR], [-15, FAR]]),
  ];
  const stop = id => { const [a, b] = lanes.find(row => row.id === id).centerline_m, y = b[1];
    return { id: `${id}-stop`, lane_id: id, line_m: [[b[0], y - 1.7, 0], [b[0], y + 1.7, 0]] }; };
  return { lanes, movements, stop_lines: ["wl", "e1", "e2"].map(stop),
    signal_groups: [{ id: "main", movement_ids: ["left", "near", "far"], stop_line_ids: ["wl-stop", "e1-stop", "e2-stop"] }],
    yield_rules: [{ id: "yield:left", movement_id: "left", priority_movement_ids: ["near", "far"], min_gap_s: 3, priority_lookahead_m: 40 }], crosswalks: [] };
}

// green from `green` ticks to the end
// `offsets`: id -> how far off the lane's middle it rides, to its left; the arrivals then come with the actions.
async function run({ arrivals, on, green = 0, offsets }) {
  const dir = mkdtempSync(join(tmpdir(), "crossing-"));
  dirs.push(dir);
  const map = scene();
  const signals = [...green ? [{ signal_group_id: "main", state: "red", tick: 0, until_tick: green, source: "synthetic" }] : [],
    { signal_group_id: "main", state: "green", tick: green, until_tick: 601, source: "synthetic" }];
  const path = await writeCorridorPackage({
    manifest: { schema_version: "0.1", scenario_id: "crossing-yield", site_id: "synthetic", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
      duration_ticks: 600, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", ...map },
    arrivals: arrivals.map(([id, from, to, tick, extra]) => ({ id, type: "car", tick, start_lane_id: from, end_lane_id: to, desired_mps: 11, ...extra })),
    signalIntervals: signals,
  }, join(dir, "p"));
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  if (on) manifest.closed_loop.behaviour = { yield_at_crossing: { model: "at-crossing-v1" } };
  const extra = [];
  if (offsets) {
    Object.assign(manifest.closed_loop, { following: "leader-braking-v1", external_flow: true, boundary_exchange: "synchronous-v1",
      motorcycle_lateral: "on", interaction: { version: "g32-v1", lateral: true } });
    const rows = arrivals.map(([id, from, to, tick, more]) => [tick, { id, type: "car", start_lane_id: from, end_lane_id: to,
      route_lane_ids: [from, to], desired_mps: 11, entry_front_s_m: 6, entry_speed_mps: 5, ...more }]);
    const actions = join(dir, "actions.jsonl");
    writeFileSync(actions, Array.from({ length: 600 }, (_, i) => {
      const tick = i + 1, due = rows.filter(row => row[0] === tick).map(row => row[1]);
      const targets = Object.entries(offsets).filter(([id]) => rows.some(row => row[1].id === id && row[0] < tick))
        .map(([agent_id, offset_m]) => ({ agent_id, offset_m }));
      return JSON.stringify({ target_tick: tick, ...due.length && { arrivals: due }, ...targets.length && { lateral_targets: targets } });
    }).join("\n"));
    writeFileSync(join(dir, "p", "arrivals.json"), "[]");
    extra.push("--actions", actions);
  }
  writeFileSync(path, JSON.stringify(manifest));
  const result = spawnSync(process.env.JUNCTION_CORE_CLI, [join(dir, "p"), ...extra], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(result.status, 0, result.stderr);
  const frames = result.stdout.split("\n").filter(Boolean).map(JSON.parse).filter(row => row.type === "frame");
  const contacts = frames.flatMap(row => row.events).filter(event => event.type === "contact");
  // the first frame in which the turner's front is past his line
  const release = frames.find(row => row.observation.agents.some(a => a.id === "t" && a.position_m[0] + a.length_m / 2 > LINE_X + 0.1))?.observation;
  const at = id => release.agents.find(a => a.id === id);
  return { frames, contacts, release, at };
}
const turner = ["t", "wl", "nl", 1];
// The turner's body is within a car's width of the lane at `y` from here (his path climbs through it): an oncoming one whose rear
// is west of it is past the crossing.
const CROSS_WEST = { [NEAR]: -0.6, [FAR]: 0.4 };
const rearEast = agent => agent.position_m[0] + agent.length_m / 2;
const past = (agent, lane) => !agent || rearEast(agent) < CROSS_WEST[lane];

test("one that has cleared the crossing no longer blocks, though still on its path", { skip }, async () => {
  const arrivals = [turner, ["a", "e1", "w1", 1, { entry_speed_mps: 11 }]];
  const off = await run({ arrivals }), on = await run({ arrivals, on: true });
  assert.ok(!off.at("a") || off.at("a").position_m[0] < LINE_X, "without the option he waits until it has left the junction");
  assert.ok(on.at("a") && on.at("a").position_m[0] > LINE_X, `with it he goes while it is still in it (${on.at("a")?.position_m[0]})`);
  assert.ok(past(on.at("a"), NEAR), `but past the crossing (rear ${rearEast(on.at("a"))})`);
  assert.ok(on.release.tick < off.release.tick);
  assert.deepEqual(on.contacts, []);
});

test("a long vehicle blocks until its rear is past the crossing", { skip }, async () => {
  const arrivals = [turner, ["a", "e1", "w1", 1, { type: "heavy_vehicle", entry_speed_mps: 11 }]];
  const on = await run({ arrivals, on: true });
  assert.ok(on.at("a")?.length_m > 6, "a long one, and still about");
  assert.ok(past(on.at("a"), NEAR), `its rear (${rearEast(on.at("a"))}) is past`);
  assert.deepEqual(on.contacts, []);
});

test("two oncoming lanes are two crossings: the one cleared does not open the other", { skip }, async () => {
  for (let later = 4; later <= 24; later += 4) {
    const arrivals = [turner, ["a", "e1", "w1", 1, { entry_speed_mps: 11 }], ["b", "e2", "w2", 1 + later, { entry_speed_mps: 11 }]];
    const on = await run({ arrivals, on: true });
    assert.ok(past(on.at("a"), NEAR) && past(on.at("b"), FAR), `b ${later} ticks behind: released with a at ${on.at("a")?.position_m[0]}, b at ${on.at("b")?.position_m[0]}`);
    assert.deepEqual(on.contacts, []);
  }
});

test("an oncoming car that starts from standing is waited for", { skip }, async () => {
  const arrivals = [turner, ["a", "e1", "w1", 1]];
  const on = await run({ arrivals, on: true, green: 250 });
  assert.ok(on.release.tick >= 250);
  assert.ok(past(on.at("a"), NEAR), `both stood at their lines; he goes when it is past (rear ${on.at("a") && rearEast(on.at("a"))})`);
  assert.deepEqual(on.contacts, []);
});

test("an oncoming motorcycle off its lane's middle is waited for, and not touched", { skip }, async () => {
  // riding 1.2 m to its left, which is the turner's side of the lane: it reaches the turner's path sooner and leaves it later
  for (let tick = 1; tick <= 41; tick += 8) {
    const on = await run({ arrivals: [turner, ["m", "e1", "w1", tick, { type: "motorcycle", desired_mps: 11, entry_speed_mps: 9 }]], on: true,
      offsets: { m: 1.2 } });
    const off_middle = Math.max(0, ...on.frames.flatMap(row => row.observation.agents.filter(a => a.id === "m" && Math.abs(a.position_m[0]) < 8)
      .map(a => NEAR - a.position_m[1])));
    assert.ok(off_middle > 0.8, `it crosses ${off_middle} m off the middle, on the turner's side`);
    const m = on.at("m");
    // released before it has come, or after it has gone: never while its body is at the crossing
    assert.ok(!m || m.position_m[0] + m.length_m / 2 < CROSS_WEST[NEAR] - 1 || m.position_m[0] - m.length_m / 2 > 15, `${tick}: released with m at ${m?.position_m[0]}`);
    assert.deepEqual(on.contacts, []);
  }
});
