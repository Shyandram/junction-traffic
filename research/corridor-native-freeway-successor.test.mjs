// v0.4 Task 6: required transfers after successor lanes on the C++ core (rules register V-02).
// Plan docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md Task 6; spec docs/superpowers/research/2026-11-28-g12-f1-results/required-transfer-successors.md.
// The maps are synthetic straight lanes (geometry only: no model value, nothing tuned). Packages are written by the probe's writer,
// which falls back to a direct package write because the frozen JS engine rejects these routes. Skipped when JUNCTION_CORE_CLI is unset
// (pattern: research/corridor-native-interaction.test.mjs:9).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { writeProbePackage } from "./v04/probe.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const KEY = "required_successor_transfer_routes";
const WIDTH = 3.5; // lane spacing of the synthetic rows (the repo lane width, register constants row "3.5 m lane width")

const lane = (id, points, successors = []) =>
  ({ id, centerline_m: points.map(([x, y]) => [x, y, 0]), successors, allowed_types: ["car"], speed_limit_mps: 20 });
const straight = (id, x0, x1, row, successors = []) => lane(id, [[x0, row * WIDTH], [x1, row * WIDTH]], successors);
const zone = (id, from, to, window) =>
  ({ id, source: "synthetic", source_lane_id: from, target_lane_id: to, source_s_m: window, target_s_m: window, allowed_types: ["car"] });
const arrival = (id, start, end, tick = 1, extra = {}) =>
  ({ id, type: "car", tick, start_lane_id: start, end_lane_id: end, desired_mps: 20, entry_speed_mps: 10, ...extra });

function scenario({ lanes, zones, arrivals, closed_loop = {}, duration_ticks = 900 }) {
  return {
    manifest: {
      schema_version: "0.1", scenario_id: "v04-t6", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks,
      closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", leader_headway_s: 1, ...closed_loop },
      source: { dataset: "synthetic", recording_id: "v04-t6" },
    },
    map: { topology_version: "connected-3d-v1", lanes, movements: [], stop_lines: [], signal_groups: [], lane_change_zones: zones },
    arrivals,
  };
}

// A to B, one transfer B to C, then C to D.
const oneSuccessor = (arrivals, closed_loop) => scenario({
  lanes: [straight("A", 0, 100, 0, ["B"]), straight("B", 100, 400, 0), straight("C", 100, 400, 1, ["D"]), straight("D", 400, 500, 1)],
  zones: [zone("BC", "B", "C", [0, 280])], arrivals, closed_loop,
});

// Two transfers (B to C, E to F) with three plain lanes in between (C to D to E).
const twoTransfers = (arrivals, closed_loop) => scenario({
  lanes: [
    straight("A", 0, 100, 0, ["B"]), straight("B", 100, 400, 0),
    straight("C", 100, 400, 1, ["D"]), straight("D", 400, 600, 1, ["E"]), straight("E", 600, 900, 1),
    straight("F", 600, 900, 2, ["G"]), straight("G", 900, 1000, 2),
  ],
  zones: [zone("BC", "B", "C", [0, 280]), zone("EF", "E", "F", [0, 280])], arrivals, closed_loop, duration_ticks: 1200,
});

// S then rows R0..R<rows-1>, each row one lane; the transfer from R<k> to R<k+1> is at station [300 k, 300 k + 280].
const ladder = (rows, end, closed_loop) => scenario({
  lanes: [straight("S", 0, 100, 0, ["R0"]), ...Array.from({ length: rows }, (_, k) => straight(`R${k}`, 100, 2100, k))],
  zones: Array.from({ length: rows - 1 }, (_, k) => zone(`Z${k}`, `R${k}`, `R${k + 1}`, [300 * k, 300 * k + 280])),
  arrivals: [arrival("x-0", "S", end)], closed_loop, duration_ticks: 1500,
});

// n0, then `forks` pairs of parallel lanes x<i>/y<i> that rejoin at n<i+1>. Every path reaches n<forks>, so the plain search has 2^forks
// states before the one transfer n<forks> to E. Lane x and y differ only by a 1.5 m bend, so the paths are different lanes.
function forkMap(forks, arrivals, closed_loop, duration_ticks = 600) {
  const lanes = [];
  for (let i = 0; i <= forks; i += 1) {
    const last = i === forks;
    lanes.push(lane(`n${i}`, [[100 * i, 0], [100 * i + (last ? 400 : 40), 0]], last ? [] : [`x${i}`, `y${i}`]));
    if (last) break;
    for (const [name, bend] of [["x", 1.5], ["y", -1.5]]) {
      lanes.push(lane(`${name}${i}`, [[100 * i + 40, 0], [100 * i + 70, bend], [100 * i + 100, 0]], [`n${i + 1}`]));
    }
  }
  lanes.push(straight("E", 100 * forks, 100 * forks + 500, 1));
  return scenario({ lanes, zones: [zone("NE", `n${forks}`, "E", [0, 280])], arrivals, closed_loop, duration_ticks });
}

async function pack(t, spec) {
  const temp = await mkdtemp(join(tmpdir(), "junction-v04-successor-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "pkg");
  await writeProbePackage(spec, dir);
  return dir;
}

function run(dir) {
  const result = spawnSync(cli, [dir], { encoding: "utf8", maxBuffer: 256 << 20 });
  const rows = (result.stdout ?? "").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const frames = rows.filter(row => row.type === "frame");
  const events = frames.flatMap(frame => frame.events);
  const lanes = new Map();
  for (const frame of frames) for (const agent of frame.observation.agents) {
    const history = lanes.get(agent.id) ?? lanes.set(agent.id, []).get(agent.id);
    if (history.at(-1) !== agent.lane_id) history.push(agent.lane_id);
  }
  return {
    status: result.status, error: `${result.stderr ?? ""}${result.error?.message ?? ""}`, stdout: result.stdout ?? "", frames, events, lanes,
    completed: events.filter(e => e.type === "despawn" && e.reason === "route_completed").length,
    count: type => events.filter(e => e.type === type).length,
  };
}

const withKey = (spec, value) => { spec.manifest.closed_loop[KEY] = value; return spec; };
const subsequence = (history, want) => { let at = 0; for (const lane of history) if (lane === want[at]) at += 1; return at === want.length; };
const frameText = result => result.frames.map(frame => JSON.stringify(frame));

test("v04 without the key the same package fails exactly as before (No route or usable required transfer window)", { skip: !cli }, async t => {
  for (const value of [undefined, false]) {
    const spec = oneSuccessor([arrival("f0-0", "A", "D")]);
    if (value !== undefined) withKey(spec, value);
    const result = run(await pack(t, spec));
    assert.notEqual(result.status, 0);
    assert.match(result.error, /No route or usable required transfer window for f0-0: A -> D\s*$/);
  }
});

test("v04 transfer after one successor lane plans and completes (A to B, transfer B to C, C to D)", { skip: !cli }, async t => {
  const result = run(await pack(t, withKey(oneSuccessor([arrival("f0-0", "A", "D")]), true)));
  assert.equal(result.status, 0, result.error);
  assert.equal(result.completed, 1);
  assert.equal(result.count("lane_change_end"), 1);
  assert.equal(result.count("missed_exit"), 0);
  assert.equal(result.count("contact"), 0);
  assert(subsequence(result.lanes.get("f0-0"), ["A", "B", "C", "D"]), JSON.stringify(result.lanes.get("f0-0")));
  const start = result.events.find(e => e.type === "lane_change_start");
  assert.equal(start.zone_id, "BC");
});

test("v04 two transfers separated by several plain successors complete", { skip: !cli }, async t => {
  const result = run(await pack(t, withKey(twoTransfers([arrival("f0-0", "A", "G")]), { cuts: [] })));
  assert.equal(result.status, 0, result.error);
  assert.equal(result.completed, 1);
  assert.deepEqual(result.events.filter(e => e.type === "lane_change_end").map(e => e.zone_id), ["BC", "EF"]);
  assert(subsequence(result.lanes.get("f0-0"), ["A", "B", "C", "D", "E", "F", "G"]), JSON.stringify(result.lanes.get("f0-0")));
});

test("v04 more than four transfers are refused", { skip: !cli }, async t => {
  const four = run(await pack(t, withKey(ladder(5, "R4"), true)));
  assert.equal(four.status, 0, four.error);
  assert.equal(four.completed, 1);
  assert.equal(four.count("lane_change_end"), 4);
  const five = run(await pack(t, withKey(ladder(6, "R5"), true)));
  assert.notEqual(five.status, 0);
  assert.match(five.error, /No route or usable required transfer window for x-0: S -> R5/);
});

test("v04 planning budget 4096 per search is reported as REQUIRED_SUCCESSOR_ROUTE_PLANNING_LIMIT with counts", { skip: !cli }, async t => {
  const small = run(await pack(t, withKey(forkMap(3, [arrival("x-0", "n0", "E")]), true)));
  assert.equal(small.status, 0, small.error);
  assert.equal(small.completed, 1);
  const big = run(await pack(t, withKey(forkMap(12, [arrival("x-0", "n0", "E")]), true)));
  assert.notEqual(big.status, 0);
  assert.match(big.error, /REQUIRED_SUCCESSOR_ROUTE_PLANNING_LIMIT: n0 -> E exceeds the search budget \(search 4096 of 4096, scenario 4096 of 32768 state units\)/);
});

test("v04 a route that passes a cut before its last transfer is refused with the cut named", { skip: !cli }, async t => {
  const cut = (lane_id, station_m = 150) => ({ cuts: [{ lane_id, station_m, kind: "gore" }] });
  const refused = run(await pack(t, withKey(oneSuccessor([arrival("f0-0", "A", "D")]), cut("C"))));
  assert.notEqual(refused.status, 0);
  assert.match(refused.error, /No route or usable required transfer window for f0-0: A -> D; gore cut at 150 on C makes D unreachable from A by transfers/);
  // A cut on a lane of the last ordinary segment (D) does not stop the plan.
  const last = run(await pack(t, withKey(oneSuccessor([arrival("f0-0", "A", "D")]), cut("D"))));
  assert.equal(last.status, 0, last.error);
  assert.equal(last.completed, 1);
  // A cut on a lane the car never needs is ignored.
  const unrelated = run(await pack(t, withKey(oneSuccessor([arrival("f0-0", "A", "D")]), cut("A"))));
  assert.equal(unrelated.status, 0, unrelated.error);
  // A cut that names no lane of the map is a load error.
  const unknown = run(await pack(t, withKey(oneSuccessor([arrival("f0-0", "A", "D")]), cut("nowhere"))));
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.error, /required_successor_transfer_routes cuts need a known lane_id/);
});

test("v04 512 equal requests plan once and give identical output", { skip: !cli }, async t => {
  // One search of this map costs over 64 state units (the control below passes 32,768 with 200 searches), so 512 uncached would not load.
  const arrivals = Array.from({ length: 512 }, (_, i) => arrival(`x-${i}`, "n0", "E", 1 + i * 2));
  const result = run(await pack(t, withKey(forkMap(6, arrivals, undefined, 1500), true)));
  assert.equal(result.status, 0, result.error);
  const zones = new Set(result.events.filter(e => e.type === "lane_change_start").map(e => e.zone_id));
  assert.deepEqual([...zones], ["NE"]);
  assert(result.completed > 0, "some of the 512 complete");
  assert.equal(result.count("missed_exit"), 0);
  // Control: 200 requests that differ in entry station are 200 different keys. Each is searched, and together they pass the 32,768 budget.
  const distinct = Array.from({ length: 200 }, (_, i) => arrival(`y-${i}`, "n0", "E", 1 + i, { entry_front_s_m: 5 + i * 0.1 }));
  const over = run(await pack(t, withKey(forkMap(6, distinct, undefined, 1500), true)));
  assert.notEqual(over.status, 0);
  assert.match(over.error, /REQUIRED_SUCCESSOR_ROUTE_PLANNING_LIMIT: n0 -> E exceeds the scenario budget \(search \d+ of 4096, scenario 32768 of 32768/);
});

test("v04 same package and seed twice gives the same stream hash", { skip: !cli }, async t => {
  const dir = await pack(t, withKey(twoTransfers([arrival("f0-0", "A", "G"), arrival("f0-1", "A", "G", 40)]), true));
  const hashes = [0, 1].map(() => createHash("sha256").update(run(dir).stdout).digest("hex"));
  assert.equal(hashes[0], hashes[1]);
});

test("v04 a missed-exit continuation takes the existing path, with and without the key", { skip: !cli }, async t => {
  const spec = () => oneSuccessor([arrival("f0-0", "A", "D", 1, { missed_exit_end_lane_id: "B" })]);
  const plain = run(await pack(t, spec()));
  const keyed = run(await pack(t, withKey(spec(), true)));
  assert.equal(plain.status, 0, plain.error);
  assert.equal(keyed.status, 0, keyed.error);
  assert.deepEqual(frameText(keyed), frameText(plain));
  assert.equal(keyed.count("missed_exit"), 1);
  assert.equal(plain.count("missed_exit"), 1);
});

test("v04 the key does not change a package that needs no search", { skip: !cli }, async t => {
  const spec = () => scenario({
    lanes: [straight("A", 0, 100, 0, ["B"]), straight("B", 100, 400, 0)], zones: [], arrivals: [arrival("f0-0", "A", "B")],
  });
  const plain = run(await pack(t, spec()));
  const keyed = run(await pack(t, withKey(spec(), true)));
  assert.equal(keyed.status, 0, keyed.error);
  assert.deepEqual(frameText(keyed), frameText(plain));
});

test("v04 key neutrality: both pins stay identical", { skip: !cli }, () => {
  for (const [script, count] of [["research/v04/neutrality-pin.mjs", 14], ["research/g32/v1-neutrality-pin.mjs", 7]]) {
    const result = spawnSync(process.execPath, [script, "--check"], { cwd: ROOT, encoding: "utf8", env: process.env, maxBuffer: 64 << 20 });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.equal(result.stdout.match(/: identical/g)?.length, count, result.stdout);
    assert.doesNotMatch(result.stdout, /CHANGED/);
  }
});
