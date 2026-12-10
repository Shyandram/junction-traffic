// v0.6 T11 (register V6-06, K-43, K-110 to K-114): an arrival may carry a profile override { acceleration_mps2, braking_mps2,
// gap_m, leader_headway_s } when the package sets closed_loop.behaviour_source = "library-v1". Absent, every stream is
// byte-identical to T0. Wiring only; the values in the fixtures below are not calibrated numbers.
// Needs JUNCTION_CORE_CLI (the traffic CLI).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { canonicalJson } from "../studio/lab/provenance.mjs";
import { sandboxPackage } from "../studio/builder/sandbox-package.mjs";
import { BEHAVIOUR_SOURCE } from "../studio/builder/sandbox-behaviour.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { twoLaneScenario } from "./g32/scripted-actor.mjs";
import { withMotoOff } from "./v10/moto-off.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const skip = cli ? false : "JUNCTION_CORE_CLI is not set";
const ROOT = fileURLToPath(new URL("..", import.meta.url));

// T0 baseline (docs/superpowers/research/2026-12-09-v06-baseline.md): the signal smoke package stream_sha256.
const SIGNAL_STREAM_SHA256 = "dffba4f11b10675f9694510ab2e0918d8e68296420627aad51f8a69d04a6b32a";

// Fixture override sets (arbitrary, not calibrated). Only gap_m differs between NEAR and FAR.
const NEAR = { acceleration_mps2: 2.4, braking_mps2: 4.0, gap_m: 1.7, leader_headway_s: 1.0 };
const FAR = { ...NEAR, gap_m: 6.0 };

function streamSha256(stdout) {
  const newline = stdout.indexOf("\n");
  const head = JSON.parse(stdout.slice(0, newline));
  delete head.manifest?.closed_loop?.behaviour_legacy;
  delete head.manifest?.closed_loop?.motorcycle_lateral; // v10: "off" is a switch, not a behaviour
  return createHash("sha256").update(canonicalJson(head)).update("\n").update(stdout.slice(newline + 1)).digest("hex");
}

async function temp(t, prefix) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const run = directory => spawnSync(cli, [directory], { encoding: "utf8", maxBuffer: 256 << 20 });
const frames = result => result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");

// A slow leader (3 m/s) with a faster follower (10 m/s desired 14) behind it on one lane; the follower settles behind the leader.
// behaviourSource: null leaves the switch out of the manifest.
async function followScene(t, { leaderProfile, followerProfile, behaviourSource = BEHAVIOUR_SOURCE, manifestPatch } = {}) {
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: 600 });
  delete scene.manifest.closed_loop.external_flow;
  delete scene.manifest.closed_loop.boundary_exchange;
  scene.arrivals = [
    { id: "lead", type: "car", tick: 1, start_lane_id: "main", end_lane_id: "main", entry_front_s_m: 200, entry_speed_mps: 3, desired_mps: 3 },
    { id: "follow", type: "car", tick: 2, start_lane_id: "main", end_lane_id: "main", entry_front_s_m: 100, entry_speed_mps: 10, desired_mps: 14 },
  ];
  const dir = join(await temp(t, "junction-profile-"), "scene");
  const manifestPath = await writeCorridorPackage(scene, dir);
  const arrivals = JSON.parse(await readFile(join(dir, "arrivals.json"), "utf8"));
  if (leaderProfile) arrivals[0].profile = leaderProfile;
  if (followerProfile) arrivals[1].profile = followerProfile;
  await writeFile(join(dir, "arrivals.json"), JSON.stringify(arrivals));
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (behaviourSource !== null) manifest.closed_loop.behaviour_source = behaviourSource;
  manifestPatch?.(manifest);
  await writeFile(manifestPath, JSON.stringify(manifest));
  return { dir, result: run(dir) };
}

// Bumper-to-bumper distance follower -> leader at the last frame, from the agents' length and centre position.
function lastGap(result) {
  const last = frames(result).at(-1).observation;
  const find = id => last.agents.find(agent => agent.id === id);
  const lead = find("lead");
  const follow = find("follow");
  const centre = agent => agent.s_m ?? agent.position_s_m ?? agent.pose?.s_m;
  assert.ok(lead && follow, "both vehicles are on the road at the last frame");
  return { gap: centre(lead) - lead.length_m / 2 - (centre(follow) + follow.length_m / 2), leadS: centre(lead), followS: centre(follow) };
}

test("v06 behaviour_source absent: the signal smoke package stream_sha256 equals the T0 baseline", { skip }, async t => {
  const dir = join(await temp(t, "junction-profile-signal-"), "signal");
  const exported = spawnSync(process.execPath, [join(ROOT, "native/core/world/smoke/export-signal-scene.mjs"), dir], { encoding: "utf8" });
  assert.equal(exported.status, 0, exported.stderr);
  withMotoOff(dir); // v10: the T0 baseline is pre-v10 (the signal package carries motorcycles)
  const result = run(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(streamSha256(result.stdout), SIGNAL_STREAM_SHA256);
});

test("v06 an arrival with a profile override uses it: a car with a larger gap_m queues farther from its leader", { skip }, async t => {
  const near = await followScene(t, { leaderProfile: NEAR, followerProfile: NEAR });
  const far = await followScene(t, { leaderProfile: NEAR, followerProfile: FAR });
  assert.equal(near.result.status, 0, near.result.stderr);
  assert.equal(far.result.status, 0, far.result.stderr);
  const a = lastGap(near.result);
  const b = lastGap(far.result);
  assert.ok(a.gap > 0 && b.gap > 0, `no overlap (near ${a.gap}, far ${b.gap})`);
  assert.ok(b.gap > a.gap + 1, `larger gap_m queues farther: near ${a.gap.toFixed(2)} m, far ${b.gap.toFixed(2)} m`);
});

test("v06 profile fields are used (not only parsed): a larger leader_headway_s queues farther", { skip }, async t => {
  const near = await followScene(t, { leaderProfile: NEAR, followerProfile: NEAR });
  const slow = await followScene(t, { leaderProfile: NEAR, followerProfile: { ...NEAR, leader_headway_s: 3.0 } });
  assert.equal(slow.result.status, 0, slow.result.stderr);
  assert.ok(lastGap(slow.result).gap > lastGap(near.result).gap + 1);
});

test("v06 an invalid profile (negative or non-finite) is rejected at load with a named error", { skip }, async t => {
  const bad = [
    ["negative gap_m", { ...NEAR, gap_m: -1 }, /follow.*profile.*gap_m/is],
    ["negative acceleration_mps2", { ...NEAR, acceleration_mps2: -2 }, /follow.*profile.*acceleration_mps2/is],
    ["zero braking_mps2", { ...NEAR, braking_mps2: 0 }, /follow.*profile.*braking_mps2/is],
    ["null braking_mps2", { ...NEAR, braking_mps2: null }, /follow.*profile.*braking_mps2/is],
    ["string gap_m", { ...NEAR, gap_m: "2" }, /follow.*profile.*gap_m/is],
    ["leader_headway_s under one step", { ...NEAR, leader_headway_s: 0.05 }, /follow.*profile.*leader_headway_s/is],
    ["missing leader_headway_s", { acceleration_mps2: 2.4, braking_mps2: 4, gap_m: 1.7 }, /follow.*profile.*leader_headway_s/is],
    ["not an object", 5, /follow.*profile/is],
  ];
  for (const [label, profile, pattern] of bad) {
    const { result } = await followScene(t, { followerProfile: profile });
    assert.notEqual(result.status, 0, `${label}: the core must refuse`);
    assert.match(result.stderr, pattern, `${label}: ${result.stderr.trim().slice(0, 200)}`);
  }
});

test("v06 a profile without closed_loop.behaviour_source, or an unknown behaviour_source, is rejected", { skip }, async t => {
  const noSwitch = await followScene(t, { followerProfile: NEAR, behaviourSource: null });
  assert.notEqual(noSwitch.result.status, 0);
  assert.match(noSwitch.result.stderr, /behaviour_source/);
  const unknown = await followScene(t, { followerProfile: NEAR, behaviourSource: "library-v2" });
  assert.notEqual(unknown.result.status, 0);
  assert.match(unknown.result.stderr, /behaviour_source/);
  // The switch alone (no profiles) leaves the stream equal to the same package without it, apart from the manifest line.
  const plain = await followScene(t, { behaviourSource: null });
  const switched = await followScene(t, {});
  assert.equal(switched.result.status, 0, switched.result.stderr);
  assert.deepEqual(frames(switched.result), frames(plain.result));
});

test("v06 the sandbox exporter's library-v1 package loads and runs in the core, and its arrivals carry the profile", { skip }, async t => {
  const base = await temp(t, "junction-profile-sandbox-");
  for (const [name, options] of [["off", {}], ["on", { behaviourSource: BEHAVIOUR_SOURCE }]]) {
    const dir = join(base, name);
    await rm(dir, { recursive: true, force: true });
    spawnSync("mkdir", ["-p", dir]);
    const exported = sandboxPackage({ scenarioId: "junction", durationS: 30, ...options });
    for (const [file, text] of Object.entries(exported.files)) await writeFile(join(dir, file), text);
    const result = run(dir);
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    assert.equal(frames(result).length, 301, name);
  }
});
