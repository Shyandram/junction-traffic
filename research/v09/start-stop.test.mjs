// v0.9 Task 11: the stop-line setback (D28; C-13, C-14) and the green-light start response (D29; C-15a, C-15b, C-16) on the C++ core.
// Synthetic packages only (research/v09/start-stop-support.mjs); no fixture, clip or field data is read. The table values are scenario data that
// T13 will fill; nothing here is a fitted value.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";

import { START_RULE_FUNCTIONS } from "../amit-signal-motion.mjs";
import { traitFraction } from "../corridor-trait-draw.mjs";
import { junctionRun } from "../../parity/amit-run.mjs";
import { cppClosedLoop, junctionCppRun } from "../../parity/amit-run-cpp.mjs";
import { SYNTHETIC_RUN } from "../../parity/test-support.mjs";
import { compareRuns, plan, queuePackage, runCpp, runJs } from "./start-stop-support.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = !cli;
const dirs = [];
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), "v09-t11-")); dirs.push(dir); return dir; };
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

const CELLS = {
  "car:1": { quantiles_s: [1.0, 1.5, 2.0, 2.5] },
  "car:2-4": { quantiles_s: [0.5, 0.8, 1.0, 1.3] },
  "car:5+": { quantiles_s: [0.4, 0.6, 0.7, 0.9] },
  "motorcycle:1": { quantiles_s: [0.8, 1.2, 1.6] },
  "motorcycle:2-4": { quantiles_s: [0.4, 0.7, 1.0] },
  "motorcycle:5+": { quantiles_s: [0.3, 0.5, 0.8] },
};
const TRIGGER = { rule: "confirmed-onset-v1", min_step_m: 0.02, min_intervals: 3, interval_s: 0.1, jitter_m: 0.05 };
const lognormal = (seed = 42) => ({ mode: "lognormal-position-v1", seed, distance_m: 60, trigger: TRIGGER, cells: structuredClone(CELLS) });
const S2 = (seed = 42, extra = {}) => ({ model: "empirical-quantile-v1", seed, by_type_m: { car: [0.2, 0.8, 1.5, 3.1], motorcycle: [0.5, 1.0, 2.0, 4.0], ...extra } });
const UNIFORM = mode => ({ mode, seed: 42, distance_m: 3, by_type_s: { car: [0.5, 2.0], motorcycle: [0.3, 1.0] } });

let queue; // eight cars at a red that turns green at tick 250
let mixed; // the same with cars and motorcycles alternating
let cycles; // one car per red phase: each is the head of its own queue
before(async () => {
  queue = await queuePackage(scratch(), {});
  mixed = await queuePackage(scratch(), { types: ["car", "motorcycle", "car", "car", "motorcycle", "motorcycle", "car", "car"] });
  const duration = 560;
  cycles = await queuePackage(scratch(), { cars: 4, types: ["car", "motorcycle", "car", "motorcycle"], arrivalTicks: [1, 160, 340, 480], duration,
    signals: plan([["red", 150], ["green", 40], ["red", 150], ["green", 40], ["red", 150], ["green", 30]], duration) });
});

const queueEvents = rows => rows.flatMap(row => row.events.filter(e => e.type.startsWith("queue_start")).map(e => [row.tick, e.type, e.agent_id, e.movement_id ?? null,
  e.stop_line_id ?? null, e.green_tick ?? null, e.position ?? null, e.position_group ?? null, e.leader_id === undefined ? "-" : e.leader_id, e.delay_s ?? null,
  e.delay_ticks ?? null, e.base ?? null, e.base_tick ?? null, e.ready_tick ?? null]));
const stopX = (rows, tick, id) => rows[tick].agents.get(id).position[0];

async function agree(manifest, overrides, { positions = 0, label }) {
  const js = await runJs(manifest, overrides);
  const cpp = await runCpp(manifest, overrides);
  const diff = compareRuns(js, cpp.rows);
  assert.equal(diff.missing, 0, `${label}: the same vehicles at every tick`);
  assert.equal(diff.position, 0, `${label}: positions bit-identical (max ${diff.position})`);
  assert.equal(diff.speed, 0, `${label}: speeds bit-identical`);
  return { js, cpp };
}

test("v09 setback agrees with JS per vehicle: S1 number, S2 quantile table, S3 offset plus residual, legacy and engine draws", { skip }, async t => {
  const cases = [
    ["S1 1 m", { signal_stop_setback_m: 1 }],
    ["S2 legacy", { signal_stop_setback_m: S2(42) }],
    ["S2 engine draws", { behaviour_legacy: "off", signal_stop_setback_m: S2(7) }],
    ["S3 offset and signed residual", { signal_stop_setback_m: S2(42, { car: [-0.5, 0.8, 1.5, 3.1], motorcycle: [-0.5, 0.2, 1.0] }), signal_stop_offset_m: { car: 1.0, motorcycle: 0.6 } }],
  ];
  for (const [label, overrides] of cases) {
    const { js } = await agree(cycles, overrides, { label });
    // The four heads stop at their own drawn distances (one car per red phase), so the check is per vehicle, not one shared offset.
    const stops = [["q00", 149], ["q01", 339], ["q02", 529]].map(([id, tick]) => stopX(js, tick, id));
    t.diagnostic(`${label}: head stop stations ${stops.map(x => x.toFixed(2)).join(" ")}`);
    if (label.startsWith("S2") || label.startsWith("S3")) assert.ok(new Set(stops.map(x => x.toFixed(3))).size > 1, `${label}: the draws differ per vehicle`);
  }
});

test("v09 setback comfort gate (C-14) agrees with JS for a car that cannot stop comfortably before its drawn line", { skip }, async () => {
  // 13 m/s arrivals close to a red: seen - v^2 / (2 b) is below the drawn 3 m for the first cars, so the gate caps the setback.
  const manifest = await queuePackage(scratch(), { cars: 3, redTicks: 40, duration: 300, approach: 60, every: 25, speed: 13 });
  const { js } = await agree(manifest, { signal_stop_setback_m: 3 }, { label: "comfort gate" });
  const plain = await runJs(manifest, {});
  assert.notDeepEqual([...js[39].agents.values()].map(r => r.position[0]), [...plain[39].agents.values()].map(r => r.position[0]), "the setback changes the approach");
});

test("v09 setback never places a stop beyond the lane end", { skip }, async () => {
  // 40 m on a 60 m approach: the stop is 40 m short of the line, still inside the lane, and JS agrees per vehicle.
  const { js } = await agree(cycles, { signal_stop_setback_m: 40 }, { label: "40 m setback" });
  const front = (rows, tick, id) => rows[tick].agents.get(id).position[0] + 4.63 / 2;
  assert.ok(Math.abs(front(js, 149, "q00") + 40) < 1e-6, `q00 stops 40 m short of the line (front at ${front(js, 149, "q00").toFixed(3)})`);
  // A setback longer than the lane is clamped at the start of the vehicle's incoming lane (target = max(lane start, line - setback)); the JS world
  // refuses to admit such a vehicle at all (its admission query runs the setback gate), so only the core is checked: every vehicle stays in the lane.
  const cpp = await runCpp(cycles, { signal_stop_setback_m: 1000 });
  for (const [tick, id] of [[149, "q00"], [339, "q01"]]) {
    const at = front(cpp.rows, tick, id);
    assert.ok(at <= 1e-9, `${id} stays upstream of the stop line`);
    assert.ok(at >= -60 - 1e-9, `${id} stops no farther back than the start of its lane (front at ${at.toFixed(2)})`);
  }
});

test("v09 setback zero and start delay zero equal absent", { skip }, async () => {
  const absent = await runCpp(queue, {});
  const zero = await runCpp(queue, { signal_stop_setback_m: 0, queue_start_response: { mode: "signal_head", seed: 42, distance_m: 3, by_type_s: { car: [0, 0] } } });
  const withOffsetZero = await runCpp(queue, { signal_stop_setback_m: S2(42, { car: [0, 0] }), signal_stop_offset_m: { car: 0 } });
  // The first record echoes the manifest (so differs by the behaviour block); every frame line after it is the same bytes.
  assert.deepEqual(zero.lines.slice(1), absent.lines.slice(1));
  assert.deepEqual(withOffsetZero.lines.slice(1), absent.lines.slice(1));
  assert.notEqual(zero.lines[0], absent.lines[0], "the scene record carries the block, so the check is not vacuous");
  const hash = lines => createHash("sha256").update(lines.slice(1).join("\n")).digest("hex");
  assert.equal(hash(zero.lines), hash(absent.lines));
});

test("v09 start_response signal_head and signal_queue (C-15a) agree with JS per vehicle", { skip }, async () => {
  for (const mode of ["signal_head", "signal_queue"]) {
    const { js, cpp } = await agree(queue, { queue_start_response: UNIFORM(mode) }, { label: mode });
    assert.deepEqual(queueEvents(cpp.rows), queueEvents(js), `${mode}: the same wait events`);
    assert.ok(queueEvents(cpp.rows).some(row => row[1] === "queue_start_wait"), `${mode}: a vehicle waited`);
  }
  const absent = await runJs(queue, {});
  const held = await runJs(queue, { queue_start_response: UNIFORM("signal_head") });
  assert.notDeepEqual([...held[270].agents.values()].map(r => r.position[0]), [...absent[270].agents.values()].map(r => r.position[0]), "the response delays the head");
});

test("v09 start_response lognormal-position-v1 (C-15b) agrees with JS per vehicle, events included", { skip }, async () => {
  for (const [label, overrides] of [["legacy", { queue_start_response: lognormal(42) }], ["engine draws", { behaviour_legacy: "off", queue_start_response: lognormal(5) }],
    ["with a setback", { queue_start_response: lognormal(9), signal_stop_setback_m: S2(9) }], ["mixed cars and motorcycles", { queue_start_response: lognormal(3), signal_stop_setback_m: S2(3), mixed: true }]]) {
    const { mixed: useMixed, ...rest } = overrides;
    const { js, cpp } = await agree(useMixed ? mixed : queue, rest, { label });
    assert.deepEqual(queueEvents(cpp.rows), queueEvents(js), `${label}: the same position and release events`);
    if (useMixed) assert.ok(queueEvents(cpp.rows).some(row => row[1] === "queue_start_position" && ["q01", "q04", "q05"].includes(row[2])), "motorcycles hold cells of their own");
    assert.equal(queueEvents(cpp.rows).filter(row => row[1] === "queue_start_position").length, 8, `${label}: eight candidates`);
  }
});

test("v09 start_response C++ equals the JS quantile table draw for the same (seed, vehicle)", { skip }, async () => {
  for (const [seed, legacy] of [[42, true], [7, true], [5, false], [11, false]]) {
    const overrides = { ...(legacy ? {} : { behaviour_legacy: "off" }), queue_start_response: lognormal(seed) };
    const cpp = await runCpp(queue, overrides);
    const rows = queueEvents(cpp.rows).filter(row => row[1] === "queue_start_position");
    assert.equal(rows.length, 8);
    for (const row of rows) {
      const [, , id, , , , , group, , delayS] = row;
      const table = CELLS[`car:${group}`].quantiles_s;
      const expected = table[Math.floor(traitFraction(seed, id, "queue_start", { legacy }) * table.length)];
      assert.equal(delayS, expected, `${id} seed ${seed} ${legacy ? "pre-g27" : "engine"} draw`);
    }
  }
});

test("v09 head-of-queue and follower groups follow the queue-position groups of D29", { skip }, async () => {
  const cpp = await runCpp(queue, { queue_start_response: lognormal(42) });
  const rows = queueEvents(cpp.rows).filter(row => row[1] === "queue_start_position");
  assert.deepEqual(rows.map(row => row[6]), [1, 2, 3, 4, 5, 6, 7, 8], "positions follow the leader chain from the head");
  assert.deepEqual(rows.map(row => row[7]), ["1", "2-4", "2-4", "2-4", "5+", "5+", "5+", "5+"], "{1}, {2-4}, {5+}");
  assert.deepEqual(rows.map(row => row[8]), ["-", ...rows.slice(0, -1).map(row => row[2])].map(v => (v === "-" ? null : v)), "each follower's leader is the vehicle ahead");
  assert.deepEqual(rows.map(row => row[2]), ["q00", "q01", "q02", "q03", "q04", "q05", "q06", "q07"]);
  // The cell is the <type>:<group> of the vehicle's position, with each vehicle drawing from its own cell.
  for (const row of rows) assert.ok(CELLS[`car:${row[7]}`].quantiles_s.includes(row[9]));
});

test("v09 start delay is anchored to the leader's confirmed onset for followers and to green onset for the head", { skip }, async () => {
  const jitter = TRIGGER.jitter_m;
  const cpp = await runCpp(queue, { queue_start_response: lognormal(42) });
  const events = queueEvents(cpp.rows);
  const positions = new Map(events.filter(row => row[1] === "queue_start_position").map(row => [row[2], row]));
  const releases = new Map(events.filter(row => row[1] === "queue_start_release").map(row => [row[2], row]));
  const head = positions.get("q00");
  const green = head[5];
  assert.equal(green, 250, "the window opens at the green tick of the plan");
  assert.deepEqual([releases.get("q00")[11], releases.get("q00")[12], releases.get("q00")[13]], ["green", green, green + head[10]], "the head counts from the green onset");
  // Recompute every leader's confirmed onset from the frames with the shared trigger, then check each follower counts from it.
  const front = (id, tick) => cpp.rows[tick].agents.get(id).position[0] + 4.63 / 2;
  const detection = id => {
    const state = { tick: green - 1, distance: front(id, green - 1), run: 0, runTick: null, runDistance: null, onset: null, detection: null, lost: false };
    for (let tick = green; tick < cpp.rows.length && state.detection === null && !state.lost; tick++) START_RULE_FUNCTIONS.trigger(state, front(id, tick), tick, jitter);
    return state.detection;
  };
  for (let i = 1; i < 8; i++) {
    const id = `q0${i}`;
    const leader = `q0${i - 1}`;
    const release = releases.get(id);
    assert.equal(release[11], "leader_detection", `${id} follows its leader's detection`);
    assert.equal(release[12], detection(leader), `${id}: base tick is ${leader}'s confirmed onset detection`);
    assert.equal(release[13], release[12] + positions.get(id)[10], `${id}: ready = detection + its delay ticks`);
  }
});

test("v09 start_response C-16: absent means the whole queue may accelerate at the green, and a delay table holds the head", { skip }, async () => {
  const absent = await runCpp(queue, {});
  const held = await runCpp(queue, { queue_start_response: lognormal(42) });
  assert.deepEqual(queueEvents(absent.rows), []);
  const moved = rows => ["q00", "q01", "q02"].map(id => rows[255].agents.get(id).speed);
  assert.ok(moved(absent.rows).every(speed => speed > 0), "absent: three vehicles are already moving 0.5 s after the green");
  assert.ok(moved(held.rows).every(speed => speed === 0), "start response: none of them moves yet");
});

test("v09 core refuses a malformed behaviour block by name", { skip }, async () => {
  const bad = [
    [{ signal_stop_setback_m: -1 }, /Signal stop setback must be a finite nonnegative distance/],
    [{ signal_stop_setback_m: { model: "empirical-quantile-v1", seed: 1, by_type_m: { car: [1, 0] } } }, /must be sorted ascending/],
    [{ signal_stop_setback_m: { model: "empirical-quantile-v1", seed: 1, by_type_m: { car: [-1, 0] } } }, /needs signal_stop_offset_m/],
    [{ queue_start_response: { ...lognormal(1), trigger: { ...TRIGGER, min_intervals: 2 } } }, /min_intervals 3/],
    [{ queue_start_response: { ...lognormal(1), trigger: { ...TRIGGER, interval_s: 0.2 } } }, /interval_s must equal the step/],
    [{ queue_start_response: { ...lognormal(1), cells: { "car:1": { quantiles_s: [1] } } } }, /car has no car:2-4 cell/],
    [{ queue_start_response: { mode: "signal_head", seed: 1, distance_m: 3, by_type_s: { car: [2, 1] } } }, /Invalid queue start response range for car/],
  ];
  for (const [overrides, pattern] of bad) await assert.rejects(runCpp(queue, overrides), pattern);
});

test("v09 cppClosedLoop moves the E2 setback and E3 start keys into closed_loop.behaviour", () => {
  const base = { model: "lane-following-v1", study: { x: 1 } };
  const out = cppClosedLoop(base, { signal_stop_setback_m: S2(1), signal_stop_offset_m: { car: 1 }, queue_start_response: lognormal(1) });
  assert.deepEqual(Object.keys(out).sort(), ["behaviour", "behaviour_legacy", "model"]);
  assert.deepEqual(out.behaviour.signal_stop, { setback_m: S2(1), offset_m: { car: 1 } });
  assert.equal(out.behaviour.start_response.mode, "lognormal-position-v1");
  assert.equal(cppClosedLoop(base, { signal_stop_setback_m: 0, queue_start_response: null }).behaviour, undefined, "a zero setback and an unset response are the same as none");
  assert.deepEqual(cppClosedLoop(base, { signal_stop_setback_m: 1 }).behaviour, { signal_stop: { setback_m: 1 } });
});

test("v09 the C++ scoring line runs E3 R2 and E2 S1 to S3 settings and scores them as the JS line does (synthetic, one run)", { skip }, async () => {
  // T5 refused a non-null queue_start_response and a setback other than 0; both are runnable now. One synthetic package, no field data.
  const settings = [
    ["E3 R2 lognormal + E2 S2", { queue_start_response: lognormal(42), signal_stop_setback_m: S2(42) }],
    ["E3 R1 signal_head + E2 S1", { queue_start_response: UNIFORM("signal_head"), signal_stop_setback_m: 1 }],
    ["E2 S3 offset", { signal_stop_setback_m: S2(5, { car: [-0.4, 0.2, 0.9], motorcycle: [-0.4, 0.2, 0.9] }), signal_stop_offset_m: { car: 1.2, motorcycle: 0.8 } }],
  ];
  const trimmed = run => ({ crossings: run.cycles.map(c => c.crossings.map(x => [x.agent_id, x.t_s, x.channel])), first: run.cycles.map(c => c.first_s),
    motion: run.cycles.map(c => c.motion), trips: run.trips, collisions: run.collisions, spawn: run.admissions.map(a => [a.agent_id, a.spawn_s]),
    releases: run.start_releases ?? null });
  for (const [label, closedLoop] of settings) {
    const options = { ...SYNTHETIC_RUN, closedLoop: { ...SYNTHETIC_RUN.closedLoop, ...closedLoop } };
    const js = await junctionRun(queue, options);
    const cpp = await junctionCppRun(queue, { ...options, cli });
    assert.deepEqual(trimmed(cpp), trimmed(js), `${label}: the same record`);
    assert.ok(js.cycles.some(c => c.crossings.length > 0), `${label}: vehicles cross at the green`);
  }
  const r2 = await junctionCppRun(queue, { ...SYNTHETIC_RUN, cli, closedLoop: { ...SYNTHETIC_RUN.closedLoop, queue_start_response: lognormal(42) } });
  assert.deepEqual(Object.keys(r2.start_releases).sort(), ["green", "leader_detection", "leader_lost"]);
  assert.equal(r2.start_releases.green, 1, "one head");
});
