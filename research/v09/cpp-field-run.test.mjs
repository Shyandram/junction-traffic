// v0.9 Task 5: the C++ scoring line (parity/amit-run-cpp.mjs). Synthetic packages only; no fixture or clip is read here.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";

import { buildAmitThroughGeometry } from "../amit-corridor-geometry.mjs";
import { junctionRun } from "../../parity/amit-run.mjs";
import { cppClosedLoop, junctionCppRun } from "../../parity/amit-run-cpp.mjs";
import { SYNTHETIC_RUN as synthetic, markings, syntheticPackage } from "../../parity/test-support.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const dirs = [];
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), "v09-cpp-field-")); dirs.push(dir); return dir; };
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

// Six cars arrive at a red light, queue at the stop line and discharge at the green onset (tick 20, 2 s).
async function queuePackage({ concurrent }) {
  const { observation } = buildAmitThroughGeometry(markings());
  const at = observation.entry_front_s_m;
  const arrivals = [1, 5, 9, 13, 17, 21].map((tick, i) => ({ id: `q${i}`, type: "car", tick, start_lane_id: "approach", end_lane_id: "departure",
    desired_mps: 13, entry_speed_mps: 6, entry_front_s_m: at }));
  const manifest = await syntheticPackage(scratch(), { arrivals });
  const folder = manifest.slice(0, manifest.lastIndexOf("/"));
  const map = JSON.parse(readFileSync(join(folder, "map.json"), "utf8"));
  for (const movement of map.movements) movement.allow_concurrent_followers = concurrent;
  writeFileSync(join(folder, "map.json"), JSON.stringify(map));
  return manifest;
}

const trimmed = run => ({ crossings: run.cycles.map(c => c.crossings.map(x => [x.agent_id, x.t_s, x.channel])), first: run.cycles.map(c => c.first_s),
  trips: run.trips, exit_windows: run.exit_windows, collisions: run.collisions, pending: run.pending_at_end,
  spawn: run.admissions.map(a => [a.agent_id, a.spawn_s]) });

test("v09 cpp-field-run reproduces a synthetic one-lane discharge", { skip: !cli }, async () => {
  const manifest = await queuePackage({ concurrent: false });
  const js = await junctionRun(manifest, synthetic);
  const cpp = await junctionCppRun(manifest, { ...synthetic, cli });
  const crossed = js.cycles.flatMap(c => c.crossings);
  assert.ok(crossed.length >= 2, `the queue discharges at green (${crossed.length} crossings)`);
  // Per-vehicle crossing times, trips, exit windows and admissions agree; frames hashes and the binding label do not exist in C++.
  assert.deepEqual(trimmed(cpp), trimmed(js));
  assert.equal(cpp.engine, "junction");
  assert.equal(cpp.safety_brakes, js.safety_brakes);
  assert.match(cpp.frames_sha256, /^[0-9a-f]{64}$/);
  assert.ok(cpp.admissions.every(a => a.binding === null));
  const again = await junctionCppRun(manifest, { ...synthetic, cli });
  assert.equal(again.frames_sha256, cpp.frames_sha256, "two runs give the same frame hash");
});

test("v09 cpp-field-run agrees with JS with allow_concurrent_followers on (C-106, ported in T5b)", { skip: !cli }, async t => {
  // T5 recorded the gap here (js 4 stop-line crossings, cpp 2: the core ignored the key). T5b ported the rule, so the two scoring lines
  // now give the same record with the key on, and the key still changes the result (on passes more cars than off).
  const manifest = await queuePackage({ concurrent: true });
  const js = await junctionRun(manifest, synthetic);
  const cpp = await junctionCppRun(manifest, { ...synthetic, cli });
  const count = run => run.cycles.reduce((n, c) => n + c.crossings.length, 0);
  t.diagnostic(`stop-line crossings: js ${count(js)}, cpp ${count(cpp)}`);
  assert.equal(count(cpp), count(js));
  assert.deepEqual(trimmed(cpp), trimmed(js));
  assert.equal(cpp.safety_brakes, js.safety_brakes);
  const off = await junctionCppRun(await queuePackage({ concurrent: false }), { ...synthetic, cli });
  assert.ok(count(cpp) > count(off), `the key lets more cars cross (${count(cpp)} against ${count(off)})`);
});

test("v09 cpp-field-run refuses a holdout clip", async () => {
  const dir = scratch();
  const holdout = await syntheticPackage(dir, { clip: "A04-01", datasetId: "amit-A04-01", synthetic: false });
  // The ledger gate runs before the core is started: a missing binary would give a different error.
  await assert.rejects(junctionCppRun(holdout, { variant: "R0", cli: "/nonexistent/junction_core_cli" }), /amit-A04-01 is holdout; develop not allowed/);
  const relabelled = await syntheticPackage(scratch(), { clip: "A02-01", datasetId: "amit-A02-01", synthetic: true });
  await assert.rejects(junctionCppRun(relabelled, { ...synthetic, cli: "/nonexistent/junction_core_cli" }), /synthetic package reuses ledger dataset amit-A02-01/);
});

test("v09 cpp-field-run translates closed_loop for the core (T11: the setback and start-response keys now move into closed_loop.behaviour)", () => {
  const base = { model: "lane-following-v1", study: { x: 1 }, demand: "arrivals.json", signals: "signals.json" };
  const out = cppClosedLoop(base, { following: "leader-braking-v1", signal_stop_setback_m: 0, queue_start_response: null });
  assert.deepEqual(out, { model: "lane-following-v1", demand: "arrivals.json", signals: "signals.json", following: "leader-braking-v1", behaviour_legacy: "pre-g27" });
  assert.equal(base.study.x, 1, "the package block is not mutated");
  assert.deepEqual(cppClosedLoop(base, { signal_stop_setback_m: 1 }).behaviour, { signal_stop: { setback_m: 1 } }, "a nonzero setback is passed on, no longer refused (T5 refused it, T11 ported it)");
  const response = { mode: "lognormal-position-v1", seed: 1 };
  assert.deepEqual(cppClosedLoop(base, { queue_start_response: response }).behaviour, { start_response: response });
  assert.equal(cppClosedLoop(base, { queue_start_response: response }).queue_start_response, undefined, "the JS-side key is gone");
  assert.equal(cppClosedLoop(base, { behaviour_legacy: "off" }).behaviour_legacy, "pre-g27", "R20: pinned");
});

test("v09 cpp-field-run surfaces a core refusal by name", { skip: !cli }, async () => {
  const manifest = await queuePackage({ concurrent: false });
  await assert.rejects(junctionCppRun(manifest, { ...synthetic, cli, closedLoop: { ...synthetic.closedLoop, signal_stop_setback_m: -1 } }),
    /Signal stop setback must be a finite nonnegative distance/);
  await assert.rejects(junctionCppRun(manifest, { ...synthetic, cli, closedLoop: { ...synthetic.closedLoop, queue_start_response: { mode: "nonsense" } } }),
    /Invalid corridor queue start response/);
});
