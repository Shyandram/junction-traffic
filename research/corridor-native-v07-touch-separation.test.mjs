// v0.7 T6 (register V7-03, K-182 to K-184 and K-250 to K-256): closed_loop.touch_separation = "moving-only". The end-of-tick
// separation of a tolerated touch pushed the follower of the pair whether or not it was moving (G26: east-0022, still, moved 0.168 m).
// With the switch an agent still at both ends of the tick (before any cap_speed) is never displaced; both still, the pair is not separated.
// Absent, every stream is byte-identical to the T0 baseline (docs/superpowers/research/2026-12-10-v07-baseline.md).
// Needs JUNCTION_CORE_CLI (skipped without it), the pins also JUNCTION_NATIVE_CORE.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { STUDIO_DEFAULTS } from "../studio/builder/sandbox-open.mjs";
import { sandboxPackage } from "../studio/builder/sandbox-package.mjs";
import { writePackage } from "../studio/builder/compile.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";
import { baselinePackages, runBaseline } from "./v07/baseline-packages.mjs";
import { lateralSlip } from "./v06/lateral-slip.mjs";
import { shelved } from "./shelved-pins.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SWITCH = "moving-only";
const OVERLAP_TOL_M = 1e-9; // K-254 (K-123)

// T0 baseline (docs/superpowers/research/2026-12-10-v07-baseline.md section 3): `stream_sha256` with the field absent. The 12 named
// packages and the 3 supplementary ones (K-250). Only the supplementary packages hold tolerated touches: multilane-heavy30-s2-bare
// (east-0022, lateral_brush, tick 5319), multilane-heavy30-s1 and -s1-bare (west-0007, two touches).
const BASELINE = Object.freeze({
  collision: "966b0a665d46c756bc9659c37c089863db7d2c9f22df4a61b74a937b951f8b3e",
  lanechange: "ac52d85ebb6b30de32346381309c0d5088473f9296f8a4a11fc443bdd4079390",
  signal: "dffba4f11b10675f9694510ab2e0918d8e68296420627aad51f8a69d04a6b32a",
  rail: "77a24a23eae7bd89c4f4fe886c75a0caa13bd498132d735288886f39f5b9182f",
  "crash-ped": "82044f13e812f92871116cc6ba881818b3a187df774eb9c2268d7920b1f988a6",
  "crash-moto": "36ebcd386964046a47d00bb232e554d132b6f2ad2dd64029b3cc4a2519c5ef3e",
  "xwalk-signalised": "2ceb733f6e3ded0f0fc2ce652dd6945de6b33a08ef8348d6631181ae37ed9c33",
  "xwalk-itinerary": "049fe839645df5a92d8f94bcb02c236ae12979fb124fb94b37f7cb7573227c8f",
  "junction-s1": "512f65bedc85a1cda4cb0b05f91027d7fb5a4ca21e9c7b4cc56f87051475bb2c",
  "junction-s2": "baa08a3a409515fc6ff080ba522138ace2135e5028e6f9de2006d6a26b61b909",
  "junction-s3": "c4b87bb5adec16256e20f043181c6cbe0a468233b5297f43201bfd2a322e8795",
  // The two s2 rows: re-taken 2026-12-24, a truck was paired with itself at the origin and wrecked (corridor-native-self-contact.test.mjs).
  "multilane-heavy30-s2": "b6767431ea60b3d3bec14b34fcba388b2370064438e1f8022bfcfd4f1749e665",
  "multilane-heavy30-s1": "e888afc555b1f15e5b4afc069840bd8e0a88352bcfdcc94c1207625debca4e25",
  "multilane-heavy30-s1-bare": "c7a7584719f8ed25fc0ec8add7656d3103cf0f0996617f34aada2982c8f3c86d",
  "multilane-heavy30-s2-bare": "6948930f29b98973450bae50cc245b9fc5725f595651a0887b522c8c73c13980",
});
// Tolerated touches in the supplementary packages (baseline section 4): the coverage of the code T6 changes.
const TOUCHES = Object.freeze({ "multilane-heavy30-s2-bare": 0, "multilane-heavy30-s1": 2, "multilane-heavy30-s1-bare": 2, "multilane-heavy30-s2": 0 });

const arrival = (id, lane, front, speed, desired) =>
  ({ id, type: "car", start_lane_id: lane, end_lane_id: lane, entry_front_s_m: front, desired_mps: desired, entry_speed_mps: speed });

async function runScene(t, scene, touch) {
  const temp = await mkdtemp(join(tmpdir(), "v07-touch-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "scene");
  const path = await writeCorridorPackage(scene, dir);
  const manifest = JSON.parse(await readFile(path, "utf8"));
  if (touch !== undefined) manifest.closed_loop.touch_separation = touch;
  await writeFile(path, JSON.stringify(manifest));
  const run = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 1 << 28 });
  const rows = (run.stdout ?? "").split("\n").filter(Boolean).map(line => JSON.parse(line));
  return { run, rows, frames: rows.filter(row => row.type === "frame"), stdout: run.stdout ?? "" };
}

// K-251: two parallel 1.7 m lanes, two cars 1.78 m wide overlap 0.08 m laterally (lateral_brush). `still` (lane main) has speed 0,
// `mover` (lane adjacent) 0.4 m/s. `order` is the arrival order, which sets which of the pair is the follower.
function brushScene(order) {
  const duration = 60;
  const scene = twoLaneScenario({ length_m: 400, lane_width_m: 1.7, step_ns: 100_000_000, duration_ticks: duration });
  const still = arrival("still", "main", 100, 0, 1), mover = arrival("mover", "adjacent", 100, 0.4, 0.4);
  scene.actions = Array.from({ length: duration }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: order === "still-first" ? [still, mover] : [mover, still] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "mover", acceleration_mps2: 0 }, { agent_id: "still", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

// K-252: a car creeping at 0.9 m/s into a stopped one (creep_kiss, the follower's cap is the leader's speed 0).
function creepScene() {
  const duration = 200;
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  scene.actions = Array.from({ length: duration }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("lead", "main", 120, 0, 1)] }),
    ...(index === 1 && { arrivals: [arrival("rear", "main", 120 - 4.63 - 15, 0.9, 0.9)] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "lead", acceleration_mps2: 0 }, ...(index >= 2 ? [{ agent_id: "rear", acceleration_mps2: 0 }] : [])] }),
  }));
  return scene;
}

const agentTrack = (frames, id) => frames.map(frame => frame.observation.agents.find(agent => agent.id === id)).filter(Boolean);
const agentAt = (frames, id, tick) => frames.find(frame => frame.observation.tick === tick)?.observation.agents.find(agent => agent.id === id);
// A touch that repeats for kMaxToleratedTouchTicks ticks is escalated to a rigid-body `contact` (existing behaviour, G26 west-0007); the
// brush scene is judged on the ticks before that (K-251).
const beforeContact = frames => {
  const end = frames.findIndex(frame => frame.events.some(event => event.type === "contact"));
  return end < 0 ? frames : frames.slice(0, end);
};
const touchEvents = frames => frames.flatMap(frame => frame.events.filter(event => event.type === "tolerated_touch").map(event => ({ tick: frame.observation.tick, ...event })));
const framesOnly = stdout => stdout.split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");

test("v07 touch_separation absent: the 7 and 14 pins, the T0 table, the 12 named packages and the supplementary tolerated-touch packages are unchanged",
  { skip: !cli, timeout: 900_000 }, async t => {
    const temp = await mkdtemp(join(tmpdir(), "v07-touch-neutral-"));
    t.after(() => rm(temp, { recursive: true, force: true }));
    const entries = await baselinePackages({ root: join(temp, "pkgs"), only: Object.keys(BASELINE), motoOff: true }); // v10: the T0 table is pre-v10
    const wrong = []; // every pin is compared before anything fails: a test that stops at its first mismatch hid later ones for days
    for (const entry of entries) {
      const row = runBaseline(cli, entry);
      if (row.error !== undefined) { wrong.push(`${entry.name}: ${row.error}`); continue; }
      if (row.stream_sha256 !== BASELINE[entry.name] && !await shelved(t, "v07", entry.name, row.stream_sha256, BASELINE[entry.name])) wrong.push(`${entry.name} stream_sha256 ${row.stream_sha256}`);
      if (entry.name in TOUCHES) {
        // The run must reach the code T6 changes; multilane-heavy30-s2 (D-A) is the T0 finding: no touch, so it proves nothing there.
        if ((row.event_counts.tolerated_touch ?? 0) !== TOUCHES[entry.name]) wrong.push(`${entry.name} tolerated_touch events ${row.event_counts.tolerated_touch ?? 0}`);
      }
    }
    for (const pin of ["research/g32/v1-neutrality-pin.mjs", "research/v04/neutrality-pin.mjs"]) {
      const run = spawnSync(process.execPath, [join(ROOT, pin), "--check"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26, env: process.env });
      if (run.status !== 0) wrong.push(`${pin}: ${run.stdout?.slice(-400)} ${run.stderr?.slice(-400)}`);
    }
    assert.deepEqual(wrong, []);
  });

test("v07 an unknown touch_separation value is rejected at load, null and absent are the old behaviour", { skip: !cli }, async t => {
  for (const bad of ["moving", "", true, 1, "Moving-Only"]) {
    const { run } = await runScene(t, brushScene("still-first"), bad);
    assert.notEqual(run.status, 0, JSON.stringify(bad));
    assert.match(run.stderr, /touch_separation/, JSON.stringify(bad));
  }
  const absent = await runScene(t, brushScene("still-first"));
  const nulled = await runScene(t, brushScene("still-first"), null);
  assert.equal(absent.run.status, 0, absent.run.stderr);
  assert.equal(nulled.run.status, 0, nulled.run.stderr);
  assert.deepEqual(nulled.frames, absent.frames);
});

test("v07 a stationary vehicle brushed by a moving one is not displaced under moving-only", { skip: !cli }, async t => {
  const off = await runScene(t, brushScene("still-first"));
  const on = await runScene(t, brushScene("still-first"), SWITCH);
  for (const { run } of [off, on]) assert.equal(run.status, 0, run.stderr);
  // Positive control: the scene does produce the lateral_brush on the stationary follower and, without the switch, the still car is pushed.
  const touches = touchEvents(off.frames);
  assert(touches.length > 0 && touches.every(event => event.condition === "lateral_brush"), `touch events ${JSON.stringify(touches)}`);
  assert.deepEqual(touches[0].agent_ids, ["still", "mover"], "still is the follower of the pair");
  const pushed = agentTrack(off.frames, "still").some((row, i, rows) => i > 0 && row.position_m.some((value, axis) => value !== rows[i - 1].position_m[axis]));
  assert(pushed, "without the switch the stationary car is displaced (the defect)");
  // moving-only: the same touch is reported, and the stationary car's position is bit-identical in every pair of consecutive frames.
  assert(touchEvents(on.frames).length > 0, "the touch is still reported");
  const still = agentTrack(beforeContact(on.frames), "still");
  assert(still.length >= 4, `${still.length} frames before the escalated contact`);
  for (let i = 1; i < still.length; i += 1) {
    assert.deepEqual(still[i].position_m, still[i - 1].position_m, `still position at frame ${i}`);
    assert.deepEqual(still[i].velocity_mps, [0, 0, 0]);
  }
});

test("v07 under moving-only the moving vehicle is the one separated, even when it is the leader of the pair", { skip: !cli }, async t => {
  for (const order of ["still-first", "mover-first"]) {
    const on = await runScene(t, brushScene(order), SWITCH);
    assert.equal(on.run.status, 0, on.run.stderr);
    const touches = touchEvents(on.frames);
    assert(touches.length > 0, order);
    const [follower, leader] = touches[0].agent_ids;
    assert.equal(leader, order === "still-first" ? "mover" : "still", `${order}: the pair's leader`);
    // The lanes are 1.7 m apart; at the touch tick the lateral gap is at least the cars' width 1.78 m, the still car has not left its lane.
    const mover = agentAt(on.frames, "mover", touches[0].tick), still = agentAt(on.frames, "still", touches[0].tick);
    assert(mover.position_m[1] - still.position_m[1] >= 1.78 - OVERLAP_TOL_M,
      `${order}: lateral gap ${mover.position_m[1] - still.position_m[1]} (follower ${follower})`);
    assert.equal(still.position_m[1], 0, `${order}: the stationary car stays on its lane`);
    assert.notEqual(mover.position_m[1], 1.7, `${order}: the moving car was displaced`);
  }
});

test("v07 a follower capped to zero speed by cap_speed is still separated if it moved this tick", { skip: !cli }, async t => {
  const off = await runScene(t, creepScene());
  const on = await runScene(t, creepScene(), SWITCH);
  for (const { run } of [off, on]) assert.equal(run.status, 0, run.stderr);
  const touches = touchEvents(on.frames);
  assert.equal(touches.length, 1, JSON.stringify(touches));
  assert.equal(touches[0].condition, "creep_kiss");
  assert.deepEqual(touches[0].agent_ids, ["rear", "lead"]);
  // At the touch tick the follower was moving (0.9 m/s at the start), cap_speed makes its end speed 0, and it is pushed back to the leader's rear.
  const tick = touches[0].tick;
  const rear = agentAt(on.frames, "rear", tick), lead = agentAt(on.frames, "lead", tick);
  assert.deepEqual(rear.velocity_mps, [0, 0, 0], "capped to zero");
  assert(Math.abs(agentAt(on.frames, "rear", tick - 1).velocity_mps[0] - 0.9) < 1e-9, "moving at the start of the tick");
  const gap = lead.position_m[0] - rear.position_m[0] - 4.63;
  assert(Math.abs(gap) <= 1e-9, `separated: bumper gap ${gap} m`);
  // The follower is the mover in the old behaviour as well, so the whole stream equals the absent case.
  assert.deepEqual(on.frames, off.frames);
});

// --- the multilane-heavy30 packages, seeds 1 to 3, 600 s (K-253) -------------------------------------------------------------------

const sandboxRoot = mkdtemp(join(tmpdir(), "v07-touch-sandbox-"));
after(async () => rm(await sandboxRoot, { recursive: true, force: true }));
const runs = new Map();

// One run of the package: `bare` has no crash_physics (the G26 report's package), `D-A` is the Studio default.
function sandboxRun(seed, kind, touch) {
  const key = `${kind}-s${seed}-${touch ?? "absent"}`;
  if (!runs.has(key)) {
    runs.set(key, (async () => {
      const dir = join(await sandboxRoot, key);
      const crashPhysics = kind === "D-A" ? STUDIO_DEFAULTS.crashPhysics : false;
      // touchSeparation "off": the core field stays absent here (T10's D6 default would otherwise write moving-only); `touch` sets it below.
      const built = sandboxPackage({ scenarioId: "junction", settings: { seed, heavyShare: 0.3, lanesPerApproach: 2 }, durationS: 600, ...(crashPhysics ? { crashPhysics } : {}), touchSeparation: "off" });
      writePackage(dir, built.files);
      if (touch !== undefined) {
        const path = join(dir, "manifest.json");
        const manifest = JSON.parse(await readFile(path, "utf8"));
        manifest.closed_loop.touch_separation = touch;
        await writeFile(path, JSON.stringify(manifest));
      }
      const run = spawnSync(cli, [dir], { encoding: "utf8", maxBuffer: 1 << 30 });
      assert.equal(run.status, 0, run.stderr);
      return framesOnly(run.stdout);
    })());
  }
  return runs.get(key);
}

// Depth of the overlap of two frame rows' rectangles (separating axis test); <= 0 when apart.
function overlapDepth(a, b) {
  const corners = row => {
    const c = Math.cos(row.yaw_rad), s = Math.sin(row.yaw_rad), hl = row.length_m / 2, hw = row.width_m / 2;
    return { c, s, axes: [[c, s], [-s, c]], centre: row.position_m, hl, hw };
  };
  const ra = corners(a), rb = corners(b);
  let depth = Infinity;
  for (const [x, y] of [...ra.axes, ...rb.axes]) {
    const radius = r => r.hl * Math.abs(r.c * x + r.s * y) + r.hw * Math.abs(-r.s * x + r.c * y);
    const distance = Math.abs((rb.centre[0] - ra.centre[0]) * x + (rb.centre[1] - ra.centre[1]) * y);
    depth = Math.min(depth, radius(ra) + radius(rb) - distance);
  }
  return depth;
}

function measure(frames) {
  const slip = lateralSlip(frames);
  const touches = touchEvents(frames);
  let overlapped = 0;
  const byTick = new Map(frames.map(frame => [frame.observation.tick, frame]));
  for (const event of touches) {
    const agents = byTick.get(event.tick)?.observation.agents ?? [];
    const [a, b] = event.agent_ids.map(id => agents.find(agent => agent.id === id));
    if (a && b && overlapDepth(a, b) > OVERLAP_TOL_M) overlapped += 1;
  }
  const crabTouch = slip.exceedances.filter(row => row.kind === "crab" && row.events.includes("tolerated_touch")).length;
  return { touches: touches.length, overlapped, stationary_pairs: slip.stationary_pairs, stationary_moved: slip.stationary_moved,
    max_stationary_move_m: slip.max_stationary_move_m, crab_steps: slip.crab_exceptions, crab_steps_with_touch: crabTouch,
    crab_ids: [...new Set(slip.exceedances.filter(row => row.kind === "crab").map(row => `${row.id}@${row.tick}`))].slice(0, 12) };
}

test("v07 multilane-heavy30 seeds 1 to 3, 600 s: stationary pairs that moved is 0 under moving-only, and the tolerated pairs still overlapped at the end of the tick are reported",
  { skip: !cli, timeout: 3_600_000 }, async () => {
    const report = [];
    for (const kind of ["bare", "D-A"]) {
      for (const seed of [1, 2, 3]) {
        const absent = measure(await sandboxRun(seed, kind, undefined));
        const moving = measure(await sandboxRun(seed, kind, SWITCH));
        report.push({ kind, seed, absent, moving });
        assert.equal(moving.stationary_moved, 0, `${kind} seed ${seed}: stationary pairs that moved under moving-only (max ${moving.max_stationary_move_m} m)`);
        assert(moving.stationary_pairs > 0, `${kind} seed ${seed}: stationary pairs were measured`);
      }
    }
    for (const row of report) {
      console.log(`v07 T6 ${row.kind} seed ${row.seed}: touches ${row.absent.touches} -> ${row.moving.touches}; ` +
        `tolerated pairs still overlapped at end of tick ${row.absent.overlapped} -> ${row.moving.overlapped}; ` +
        `stationary pairs ${row.moving.stationary_pairs}, moved ${row.absent.stationary_moved} -> ${row.moving.stationary_moved} (max ${row.absent.max_stationary_move_m.toFixed(3)} -> ${row.moving.max_stationary_move_m.toFixed(3)} m)`);
    }
  });

test("v07 under moving-only the number of crab steps from tolerated_touch is reported for seeds 1 to 3", { skip: !cli, timeout: 3_600_000 }, async () => {
  for (const kind of ["bare", "D-A"]) {
    for (const seed of [1, 2, 3]) {
      const absent = measure(await sandboxRun(seed, kind, undefined));
      const moving = measure(await sandboxRun(seed, kind, SWITCH));
      console.log(`v07 T6 ${kind} seed ${seed}: crab steps ${absent.crab_steps} -> ${moving.crab_steps}; ` +
        `crab steps on a tolerated_touch ${absent.crab_steps_with_touch} -> ${moving.crab_steps_with_touch}; ` +
        `crab agents absent ${absent.crab_ids.join(",") || "-"}; moving-only ${moving.crab_ids.join(",") || "-"}`);
      assert(Number.isInteger(moving.crab_steps));
    }
  }
});
