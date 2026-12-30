// Taiwan's left-turn waiting box (左彎待轉區線, 設置規則 §184): left turners drive into it on the through green and go on the arrow.
// Synthetic junction only, driving on the right. docs/superpowers/specs/2026-12-24-tw-left-turn-box-design.md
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

const lane = (id, points, successors = []) => ({ id, centerline_m: points.map(p => [...p, 0]), successors, allowed_types: ["car", "heavy_vehicle"] });
// The left lane and the through lane from the west, the opposing through lane, and the crossing road from the south.
const WL = lane("wl", [[-80, -1.75], [-15, -1.75]], ["nl"]), WT = lane("wt", [[-80, -5.25], [-15, -5.25]], ["et"]),
  EW = lane("ew", [[80, 5.25], [15, 5.25]], ["we"]), SN = lane("sn", [[8, -80], [8, -12]], ["nn"]);
const NL = lane("nl", [[1.75, 12], [1.75, 80]]), ET = lane("et", [[15, -5.25], [80, -5.25]]), WE = lane("we", [[-15, 5.25], [-80, 5.25]]),
  NN = lane("nn", [[8, 12], [8, 80]]);
const LEFT_PATH = [[-15, -1.75], [-3, -1.75], [0.5, 1], [1.75, 5], [1.75, 12]];
const move = (id, from, to, conflicts, path) => ({ id, incoming_lane_id: from.id, outgoing_lane_id: to.id,
  path_m: path ? path.map(p => [...p, 0]) : [from.centerline_m.at(-1), to.centerline_m[0]], conflict_movement_ids: conflicts });
const stop = lane_ => {
  const [a, b] = lane_.centerline_m, n = Math.hypot(b[0] - a[0], b[1] - a[1]), side = k => [b[0] - k * (b[1] - a[1]) / n, b[1] + k * (b[0] - a[0]) / n, 0];
  return { id: `${lane_.id}-stop`, lane_id: lane_.id, line_m: [side(-1.7), side(1.7)] };
};
// A second left turn with its own box and lights, 68 m up the northern arm: one route takes both.
const NL2 = { ...NL, successors: ["wn"] }, WN = lane("wn", [[-12, 96.75], [-80, 96.75]]), NT = lane("nt", [[5.25, 12], [5.25, 80]], ["nx"]),
  NX = lane("nx", [[5.25, 110], [5.25, 180]]);
const LEFT2_PATH = [[1.75, 80], [1.75, 92], [-1, 95.5], [-5, 96.75], [-12, 96.75]];
const BOX2 = { movement_id: "left2", through_signal_group_id: "ns-through", from_s_m: 0, line_s_m: 12 };
export const BOX = { movement_id: "left", through_signal_group_id: "ew-through", from_s_m: 0, line_s_m: 12 };

// One 90 s cycle: the main road's through green 0-30 s, yellow 3 s, all red, then the left arrow 35-50 s; the crossing road from 55 s.
// `leading` swaps them: the arrow 0-15 s first, the through green 20-50 s.
function intervals(leading, more = {}) {
  const phases = { "ew-through": leading ? [200, 500] : [0, 300], left: leading ? [0, 150] : [350, 500], cross: [550, 870], ...more };
  return Object.entries(phases).flatMap(([signal_group_id, [from, until]]) => {
    const rows = [];
    for (let start = 0; start < 1800; start += 900) {
      for (const [state, a, b] of [["red", 0, from], ["green", from, until], ["yellow", until, until + 30], ["red", until + 30, 900]]) {
        if (b > a) rows.push({ signal_group_id, state, tick: start + a, until_tick: start + b, source: "synthetic" });
      }
    }
    rows.at(-1).until_tick = 1801;
    return rows;
  });
}

async function run({ arrivals, box = BOX, leading = false, ticks = 900, two = null, phases = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "left-wait-"));
  dirs.push(dir);
  const lanes = [WL, WT, EW, SN, two ? NL2 : NL, ET, WE, NN, ...two ? [WN, NT, NX] : []];
  const groups = { "ew-through": ["through", "opposing"], left: ["left"], cross: ["cross"] };
  const lineOf = { through: "wt-stop", opposing: "ew-stop", left: "wl-stop", cross: "sn-stop", left2: "nl-stop", through2: "nt-stop" };
  if (two) Object.assign(groups, { "ns-through": ["through2"], left2: ["left2"] });
  const path = await writeCorridorPackage({
    manifest: { schema_version: "0.1", scenario_id: "left-wait", site_id: "synthetic", coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000,
      duration_ticks: 1800, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes,
      movements: [move("left", WL, NL, ["opposing", "cross"], LEFT_PATH), move("through", WT, ET, ["cross"]), move("opposing", EW, WE, ["left", "cross"]),
        move("cross", SN, NN, ["left", "through", "opposing"]),
        ...two ? [move("left2", NL2, WN, [], LEFT2_PATH), move("through2", NT, NX, [])] : []],
      stop_lines: [WL, WT, EW, SN, ...two ? [NL2, NT] : []].map(stop),
      signal_groups: Object.entries(groups).map(([id, movement_ids]) => ({ id, movement_ids, stop_line_ids: movement_ids.map(m => lineOf[m]) })),
      yield_rules: [] },
    arrivals: arrivals.map(([id, from, to, tick, extra]) => ({ id, type: "car", tick, start_lane_id: from, end_lane_id: to, desired_mps: 11, ...extra })),
    signalIntervals: intervals(leading, { ...two, ...phases }),
  }, join(dir, "p"));
  if (box) {
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.closed_loop.behaviour = { left_wait: { model: "tw-box-v1", basis: "test", boxes: two ? [box, BOX2] : [box] } };
    writeFileSync(path, JSON.stringify(manifest));
  }
  const result = spawnSync(process.env.JUNCTION_CORE_CLI, [join(dir, "p")], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(result.status, 0, result.stderr);
  const rows = result.stdout.split("\n").filter(Boolean).map(JSON.parse).filter(row => row.type === "frame").slice(0, ticks);
  const at = (tick, id) => rows.find(row => row.observation.tick === tick)?.observation.agents.find(agent => agent.id === id);
  return { rows, at, events: rows.flatMap(row => row.events),
    // how far past the approach stop line the front of a car from the left lane is (path metres, while the path is straight)
    past: (tick, id) => { const a = at(tick, id); return a.position_m[0] + a.length_m / 2 - -15; },
    passed: id => rows.find(row => row.observation.agents.some(a => a.id === id && (a.position_m[0] < -6 && a.velocity_mps[0] < 0)))?.observation.tick };
}
const left = (id, tick) => [id, "wl", "nl", tick];
const contacts = result => result.events.filter(event => event.type === "contact");

test("on the through green a left turner drives into the box and stops at its front line; the opposing through is not held", { skip }, async () => {
  const result = await run({ arrivals: [left("l1", 1), ["o1", "ew", "we", 120]] });
  assert.ok(Math.abs(result.past(280, "l1") - BOX.line_s_m) < 0.6, `waits at the box line (${result.past(280, "l1")})`);
  const free = await run({ arrivals: [["o1", "ew", "we", 120]] });
  assert.equal(result.passed("o1"), free.passed("o1"), "the opposing car is not slowed by the car in the box");
  assert.deepEqual(contacts(result), []);
});

test("as many as fit: the next one waits behind the approach stop line", { skip }, async () => {
  const result = await run({ arrivals: [left("l1", 1), left("l2", 30), left("l3", 60)] });
  assert.ok(result.past(290, "l1") > 11, "first at the front line");
  assert.ok(result.past(290, "l2") > 0.5 && result.past(290, "l2") - result.at(290, "l2").length_m > -0.3, `second wholly in the box (${result.past(290, "l2")})`);
  assert.ok(result.past(290, "l3") <= 0.1, `third behind the approach line (${result.past(290, "l3")})`);
  assert.ok(result.past(345, "l3") <= 0.1, "and does not go in once the through green has ended");
});

test("they go on the arrow and the box is empty when the crossing road gets green", { skip }, async () => {
  const result = await run({ arrivals: [left("l1", 1), left("l2", 30), ["c1", "sn", "nn", 400]] });
  assert.ok(result.past(345, "l1") > 11, "still waiting before the arrow");
  for (const id of ["l1", "l2"]) assert.ok(!result.at(550, id) || result.at(550, id).position_m[1] > 6, `${id} has left`);
  assert.deepEqual(contacts(result), []);
});

test("without the field a left turner waits behind the approach stop line", { skip }, async () => {
  const result = await run({ arrivals: [left("l1", 1)], box: null });
  assert.ok(result.past(290, "l1") <= 0.1, `${result.past(290, "l1")}`);
});

test("nobody goes in when the arrow does not follow the through green", { skip }, async () => {
  const leading = await run({ arrivals: [left("l1", 160)], leading: true });
  assert.ok(leading.past(490, "l1") <= 0.1, `a leading arrow: ${leading.past(490, "l1")}`);
});

test("one caught by the through yellow at speed goes on into the box and leaves on the arrow", { skip }, async () => {
  // fronts reach the approach line about tick 1 + 65/11 s; this one arrives with the yellow (tick 300)
  const result = await run({ arrivals: [["l1", "wl", "nl", 250, { entry_speed_mps: 11 }]] });
  assert.ok(!result.at(550, "l1") || result.at(550, "l1").position_m[1] > 6, "gone before the crossing green");
  assert.equal(result.events.filter(event => event.type === "vehicle_signal_violation").length, 0);
});

test("one that starts on the arrow and crosses the approach line on its amber is not stopped in the box", { skip }, async () => {
  // arrivals timed to reach the line about when the arrow ends (tick 500) at speed
  for (const tick of [440, 445, 450]) {
    const result = await run({ arrivals: [["l1", "wl", "nl", tick, { entry_speed_mps: 11 }]] });
    const a = result.at(545, "l1");
    assert.ok(!a || a.position_m[1] > 6 || result.past(545, "l1") <= 0.1, `tick ${tick}: not left standing in the box`);
  }
});

// front of a northbound car past the second approach line (path metres, while the path is straight); Infinity once it has turned or gone
const past2 = (result, tick, id) => { const a = result.at(tick, id); return !a || (a.position_m[1] > 80 && a.position_m[0] < -1) ? Infinity : a.position_m[1] + a.length_m / 2 - 80; };

test("two boxes on one route: having had the first arrow gives no right to pass the second box line on red", { skip }, async () => {
  // crosses the first approach line on its arrow, meets the second junction's through green, its arrow from tick 635
  const result = await run({ arrivals: [["l1", "wl", "wn", 360]], two: { "ns-through": [450, 600], left2: [635, 750] } });
  for (let tick = 380; tick < 635; tick += 5) assert.ok(past2(result, tick, "l1") <= BOX2.line_s_m + 0.1, `tick ${tick}: ${past2(result, tick, "l1")}`);
  assert.ok(past2(result, 620, "l1") > 11, "waits in the second box");
  assert.ok(past2(result, 760, "l1") === Infinity, "and leaves on its own arrow");
});

test("two boxes on one route: one sent into the first box who crosses the second line on amber is not held in it", { skip }, async () => {
  for (const end of [420, 430, ...Array.from({ length: 11 }, (_, i) => 435 + i), 450, 480, 520, 600]) {
    const result = await run({ arrivals: [["l1", "wl", "wn", 1]], two: { "ns-through": [0, 200], left2: [230, end] } });
    const past = past2(result, 700, "l1");
    assert.ok(past === Infinity || past <= 0.1, `second arrow ends at ${end}: left standing ${past} m into the box`);
    assert.equal(result.events.filter(event => event.type === "vehicle_signal_violation").length, 0, `${end}`);
  }
});

test("sent while still far up the road, then crossing the approach line on the arrow's amber: not held in the box", { skip }, async () => {
  // through green 0-10 s, arrow 12-14 s (amber to 17 s); a car seen during the through green reaches the line about 6 s after it enters
  for (let tick = 70; tick <= 100; tick++) {
    const result = await run({ arrivals: [["l1", "wl", "nl", tick, { entry_speed_mps: 11 }]], phases: { "ew-through": [0, 100], left: [120, 140] } });
    const a = result.at(400, "l1");
    assert.ok(!a || a.position_m[1] > 6 || result.past(400, "l1") <= 0.1, `tick ${tick}: left standing in the box, ${a && result.past(400, "l1")} m past the approach line`);
    assert.equal(result.events.filter(event => event.type === "vehicle_signal_violation").length, 0, `${tick}`);
  }
});
