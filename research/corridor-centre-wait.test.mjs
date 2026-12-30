// A left turn without a phase of its own (道路交通安全規則 §102): on the green the turner drives on to short of the centre, waits
// there for the opposing traffic, and is gone when it has stopped. Synthetic junction only.
// docs/superpowers/specs/2026-12-24-left-centre-wait-design.md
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

const LINE = 12;
const BOX = { movement_id: "left", from_s_m: 0, line_s_m: LINE };
const OPPOSITE = { movement_id: "oleft", from_s_m: 0, line_s_m: LINE };

// Driving on the right: the main road runs east-west, the crossing road comes from the south. `side` -1 mirrors the whole map
// (driving on the left, where the turn across the opposing traffic is the right turn).
// `oncoming`: where the opposing lane runs; 1.75 is next to the turner's own, as on a street with one lane each way.
function scene({ side, shortExit, oncoming = 5.25, back = 15 }) {  // `back`: how far off the opposing stop line is
  const at = ([x, y]) => [x, side * y, 0];
  const lane = (id, points, successors = []) => ({ id, centerline_m: points.map(at), successors, allowed_types: ["car", "heavy_vehicle"] });
  const WL = lane("wl", [[-80, -1.75], [-15, -1.75]], ["nl", "et"]), EW = lane("ew", [[80, oncoming], [back, oncoming]], ["we", "nl"]),
    EL = lane("el", [[80, 1.75], [15, 1.75]], ["sl"]), WT = lane("wt", [[-80, -5.25], [-15, -5.25]], ["et2"]),
    SN = lane("sn", [[8, -80], [8, -12]], ["nn"]);
  const NL = shortExit ? lane("nl", [[1.75, 12], [1.75, 19]], ["nf"]) : lane("nl", [[1.75, 12], [1.75, 80]]);
  const lanes = [WL, EW, EL, WT, SN, NL, lane("et", [[15, -1.75], [80, -1.75]]), lane("we", [[-15, oncoming], [-80, oncoming]]),
    lane("sl", [[-1.75, -12], [-1.75, -80]]), lane("et2", [[15, -5.25], [80, -5.25]]), lane("nn", [[8, 12], [8, 80]]),
    ...shortExit ? [lane("nf", [[1.75, 30], [1.75, 80]])] : []];
  const move = (id, from, to, conflicts, path) => ({ id, incoming_lane_id: from.id, outgoing_lane_id: to,
    path_m: path ? path.map(at) : [from.centerline_m.at(-1), lanes.find(row => row.id === to).centerline_m[0]], conflict_movement_ids: conflicts });
  const movements = [
    move("left", WL, "nl", ["cross", "oleft", "oright"], [[-15, -1.75], [-3, -1.75], [0.5, 1], [1.75, 5], [1.75, 12]]),
    move("straight", WL, "et", ["cross"]),
    move("oright", EW, "nl", ["cross", "left"], [[back, oncoming], [1.75, 12]]),
    move("opposing", EW, "we", ["cross"]),
    move("oleft", EL, "sl", ["cross", "left"], [[15, 1.75], [3, 1.75], [-0.5, -1], [-1.75, -5], [-1.75, -12]]),
    move("through", WT, "et2", ["cross"]),
    move("cross", SN, "nn", ["left", "straight", "opposing", "oright", "oleft", "through"]),
    ...shortExit ? [move("exit", NL, "nf", [])] : [],
  ];
  const stop = row => {
    const [a, b] = row.centerline_m, n = Math.hypot(b[0] - a[0], b[1] - a[1]), k = s => [b[0] - s * (b[1] - a[1]) / n, b[1] + s * (b[0] - a[0]) / n, 0];
    return { id: `${row.id}-stop`, lane_id: row.id, line_m: [k(-1.7), k(1.7)] };
  };
  const main = ["left", "straight", "opposing", "oright", "oleft", "through"];
  const groups = { main, cross: ["cross"], ...shortExit && { held: ["exit"] } };
  return {
    lanes, movements, stop_lines: [WL, EW, EL, WT, SN, ...shortExit ? [NL] : []].map(stop),
    signal_groups: Object.entries(groups).map(([id, movement_ids]) => ({ id, movement_ids,
      stop_line_ids: [...new Set(movement_ids.map(m => `${movements.find(row => row.id === m).incoming_lane_id}-stop`))] })),
    yield_rules: [["left", ["opposing", "oright"]], ["oleft", ["through"]]].map(([movement_id, priority_movement_ids]) =>
      ({ id: `yield:${movement_id}`, movement_id, priority_movement_ids, min_gap_s: 3, priority_lookahead_m: 40 })),
    crosswalks: [], at,
  };
}

// 90 s cycle: the main road's green 0-30 s, yellow 3 s, all red to 37 s, then the crossing road 37-80 s.
function intervals(groups) {
  const phases = { main: [0, 300], cross: [370, 800], held: null };
  return groups.flatMap(signal_group_id => {
    const window = phases[signal_group_id], rows = [];
    for (let start = 0; start < 1800; start += 900) {
      for (const [state, a, b] of window ? [["red", 0, window[0]], ["green", ...window], ["yellow", window[1], window[1] + 30], ["red", window[1] + 30, 900]] : [["red", 0, 900]]) {
        if (b > a) rows.push({ signal_group_id, state, tick: start + a, until_tick: start + b, source: "synthetic" });
      }
    }
    rows.at(-1).until_tick = 1801;
    return rows;
  });
}

async function run({ arrivals, boxes = [BOX, OPPOSITE], walkers = [], shortExit = false, side = 1, ticks = 900, oncoming, back }) {
  const dir = mkdtempSync(join(tmpdir(), "centre-wait-"));
  dirs.push(dir);
  const { at, ...map } = scene({ side, shortExit, oncoming, back });
  if (walkers.length) map.crosswalks = [{ id: "exit-walk", path_m: [at([-2, 9]), at([6, 9])], conflict_movement_ids: ["left"] }];
  const path = await writeCorridorPackage({
    manifest: { schema_version: "0.1", scenario_id: "centre-wait", site_id: "synthetic", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
      duration_ticks: 1800, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", ...map },
    arrivals: arrivals.map(([id, from, to, tick, extra]) => ({ id, type: "car", tick, start_lane_id: from, end_lane_id: to, desired_mps: 11, ...extra })),
    signalIntervals: intervals(map.signal_groups.map(group => group.id)),
    ...walkers.length && { pedestrians: walkers },
  }, join(dir, "p"));
  if (boxes) {
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.closed_loop.behaviour = { centre_wait: { model: "centre-wait-v1", basis: "test", boxes } };
    writeFileSync(path, JSON.stringify(manifest));
  }
  const result = spawnSync(process.env.JUNCTION_CORE_CLI, [join(dir, "p")], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(result.status, 0, result.stderr);
  const rows = result.stdout.split("\n").filter(Boolean).map(JSON.parse).filter(row => row.type === "frame").slice(0, ticks);
  const events = rows.flatMap(row => row.events);
  const agent = (tick, id) => rows.find(row => row.observation.tick === tick)?.observation.agents.find(row => row.id === id);
  // front past the approach stop line of a main-road turner, in path metres while the path is straight; null once gone
  const past = (tick, id) => {
    const a = agent(tick, id);
    return a ? (id.startsWith("o") ? 15 - a.position_m[0] : a.position_m[0] + 15) + a.length_m / 2 : null;
  };
  // left the junction: despawned, or out on the exit (beyond the crossing road's lanes)
  const gone = (tick, id) => { const a = agent(tick, id); return !a || Math.abs(a.position_m[1]) > 7; };
  const contacts = events.filter(event => event.type === "contact");
  const red = events.filter(event => event.type === "vehicle_signal_violation");
  return { rows, events, agent, past, gone, contacts, red };
}
const left = (id, tick, extra) => [id, "wl", "nl", tick, extra];
// an opposing queue that never gaps during the green
const stream = (prefix, from, to) => Array.from({ length: 22 }, (_, i) => [`${prefix}${i}`, from, to, 1 + i * 15]);
const clean = result => { assert.deepEqual(result.contacts, []); assert.deepEqual(result.red, []); };

test("an opposing stream that never gaps: two wait short of the centre on the green and leave at its end", { skip }, async () => {
  const arrivals = [left("l1", 1), left("l2", 30), ...stream("t", "ew", "we"), ["c1", "sn", "nn", 300]];
  const result = await run({ arrivals });
  assert.ok(result.past(280, "l1") > LINE - 0.6 && result.past(280, "l1") < LINE + 0.1, `first at the waiting line (${result.past(280, "l1")})`);
  assert.ok(result.past(280, "l2") - result.agent(280, "l2").length_m > -0.3, `second wholly past the approach line (${result.past(280, "l2")})`);
  // one or two leave at the end of the green: when the crossing road gets green nobody of them stands, and soon nobody is there
  const speed = (tick, id) => Math.hypot(...result.agent(tick, id)?.velocity_mps ?? [99]);
  for (const id of ["l1", "l2"]) {
    assert.ok(result.gone(370, id) || speed(370, id) > 0.5, `${id} stands when the crossing road gets green (${result.past(370, id)})`);
    // the second one, who has to move up to the line first, is a few seconds behind; the crossing road waits for him
    assert.ok(result.gone(460, id), `${id} is out`);
  }
  clean(result);
  const off = await run({ arrivals, boxes: null });
  assert.ok(off.past(280, "l1") <= 0.1, `without the field he waits at the stop line (${off.past(280, "l1")})`);
});

test("two opposing left turners wait at once and do not lock each other", { skip }, async () => {
  const result = await run({ arrivals: [left("l1", 1), ["o1", "el", "sl", 1], ...stream("t", "ew", "we"), ...stream("u", "wt", "et2")] });
  for (const id of ["l1", "o1"]) {
    assert.ok(result.past(280, id) > LINE - 0.6, `${id} waits near the centre (${result.past(280, id)})`);
    assert.ok(result.gone(480, id), `${id} has left`);
  }
  clean(result);
});

test("a walker on the exit crosswalk holds him at the centre until he is over", { skip }, async () => {
  const walkers = [{ id: "w", crosswalk_id: "exit-walk", tick: 40, speed_mps: 0.6 }];
  const result = await run({ arrivals: [left("l1", 1)], walkers });
  const walk = type => result.rows.find(row => row.events.some(event => event.type === type && event.agent_id === "w"))?.observation.tick;
  const [entered, over] = [walk("spawn"), walk("despawn")];
  assert.ok(entered < 100 && over > 150, `the walker is out there while he arrives (${entered}-${over})`);
  assert.ok(result.past(over - 5, "l1") > 0.5 && result.past(over - 5, "l1") < LINE + 0.1, `waits inside, short of the line (${result.past(over - 5, "l1")})`);
  assert.ok(result.gone(over + 120, "l1"));
  clean(result);
});

test("a full exit: nobody goes into the junction", { skip }, async () => {
  const result = await run({ arrivals: [["b", "nl", "nf", 1], left("l1", 30)], shortExit: true });
  for (const tick of [200, 280, 360, 500]) assert.ok(result.past(tick, "l1") <= 0.1, `tick ${tick}: ${result.past(tick, "l1")}`);
  clean(result);
});

test("a through vehicle behind him in the same lane is not driven into and gets through", { skip }, async () => {
  const result = await run({ arrivals: [left("l1", 1), ["s1", "wl", "et", 30], ...stream("t", "ew", "we")], ticks: 1800 });
  assert.ok(result.past(280, "l1") > LINE - 0.6);
  // one lane: he waits behind the turner and goes at the next green (tick 900)
  assert.ok(result.past(280, "s1") <= 0.1, `${result.past(280, "s1")}`);
  const done = result.rows.find(row => row.observation.tick > 30 && !row.observation.agents.some(a => a.id === "s1"))?.observation.tick;
  assert.ok(done < 1200, `the through vehicle left the area at ${done}`);
  clean(result);
});

test("driving on the left: the mirrored turn waits and leaves the same way", { skip }, async () => {
  const arrivals = [left("l1", 1), left("l2", 30), ...stream("t", "ew", "we"), ["c1", "sn", "nn", 300]];
  const [here, mirrored] = [await run({ arrivals }), await run({ arrivals, side: -1 })];
  for (const tick of [100, 280, 320]) assert.ok(Math.abs(here.past(tick, "l1") - mirrored.past(tick, "l1")) < 0.1, `tick ${tick}`);
  assert.ok(mirrored.past(280, "l1") > LINE - 0.6);
  clean(mirrored);
});

test("one who reaches the line as the green ends is not left standing", { skip }, async () => {
  for (let tick = 220; tick <= 260; tick += 2) {
    const result = await run({ arrivals: [left("l1", tick, { entry_speed_mps: 11 })] });
    assert.ok(result.gone(500, "l1") || result.past(500, "l1") <= 0.1, `tick ${tick}: left in the junction, ${result.past(500, "l1")}`);
    clean(result);
  }
});

test("the lane beside him stays open to the one he waits for", { skip }, async () => {
  // one lane each way: his body is clear of the oncoming car's side by a metre, but reaches into the width of that lane
  const boxes = [{ movement_id: "left", from_s_m: 0, line_s_m: 14 }];
  const result = await run({ arrivals: [left("l1", 1), ...stream("t", "ew", "we")], boxes, oncoming: 1.75 });
  assert.ok(result.gone(300, "t2"), "the opposing stream goes on past him");
  assert.ok(result.gone(500, "l1"), `and he is gone after it (${result.past(500, "l1")})`);
  assert.ok(result.gone(899, "t15") && result.gone(899, "t21"), "with all of the stream");
  clean(result);
});

test("oncoming right turners into the exit of one who waits for them go by, and he follows", { skip }, async () => {
  // their way to the exit is longer than what he has left, so merging by distance would lay him across it: he is not merging yet
  const arrivals = [left("l1", 40), ...Array.from({ length: 6 }, (_, k) => [`r${k}`, "ew", "nl", 1 + 25 * k])];
  const result = await run({ arrivals, back: 25 });
  assert.ok(result.past(200, "l1") > 0 && result.past(200, "l1") < 16, `he waits (${result.past(200, "l1")})`);
  for (let k = 0; k < 5; k++) assert.ok(result.gone(600, `r${k}`), `r${k} is still there (${result.past(600, `r${k}`)})`);  // the sixth comes on red
  assert.ok(result.gone(899, "l1"), "and the left turner follows");
  clean(result);
});
