// v0.4 Task 9 (and the 2026-12-08 controller extension): the weave priority rule (V-07, F-19) and the cooperative yield (V-05, F-16) on the C++ core.
// The probe and the written decisions are in docs/superpowers/research/2026-12-08-v04-weave-probe.md; the numbers of its sections 1 to 3 are the OFF behaviour pinned here.
// Fixtures (the scenes below) are inputs, not model values. The yield deceleration 2.0 m/s2 is the document's section 4.1 value ([assumption], the repository's
// comfortable deceleration, native/core/world/world.cpp:293). Skipped when JUNCTION_CORE_CLI is unset (pattern: research/corridor-native-interaction.test.mjs:9).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { buildFreewayTemplate, freewayScenario } from "./freeway-template.mjs";
import { buildScenario as pinScenario } from "./v04/neutrality-pin.mjs";
import { analyse, runScenario } from "./v04/weave-probe.mjs";
import { weaveScenario } from "./v04/weave-probe-cases.mjs";
import { buildScenario as f3Build, standaloneScenario, devSeeds } from "../port/suite/freeway/index.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const YIELD = 2.0; // docs/superpowers/research/2026-12-08-v04-weave-probe.md section 4.1
const DT = 0.1;

const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const ENTRANCE = { kind: "entrance_parallel", id: "e1", side: "right", at_m: 300, ramp_lanes: 1, ...RAMP };
const EXIT = { kind: "exit_parallel", id: "x1", side: "right", at_m: 1500, ...RAMP };
const arrival = (id, start, end, tick, desired = 25, entry = 15) => ({ id, tick, type: "car", start_lane_id: start, end_lane_id: end, desired_mps: desired, entry_speed_mps: entry });

function run(dir) {
  const result = spawnSync(cli, [dir], { encoding: "utf8", maxBuffer: 256 << 20 });
  const rows = (result.stdout ?? "").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const frames = rows.filter(row => row.type === "frame");
  return { status: result.status, error: `${result.stderr ?? ""}${result.error?.message ?? ""}`, stdout: result.stdout ?? "", frames, events: frames.flatMap(frame => frame.events.map(event => ({ tick: frame.observation.tick, ...event }))) };
}

// A two-lane entrance template packaged by writeCorridorPackage, then edited on disk (the frozen JS engine never sees a freeway key).
async function pack(t, { elements = [ENTRANCE], arrivals, duration_ticks = 900, edit = () => {} }) {
  const temp = await mkdtemp(join(tmpdir(), "junction-v04-weave-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const template = buildFreewayTemplate({ mainline: MAIN, elements, vehicle_types: ["car"] }, { acceleration_lane: "dead-end" });
  const scenario = freewayScenario(template, { arrivals: [arrival("seed", "ramp-e1", "through-0", 40)], duration_ticks, seed: 1, closed_loop: { following: "leader-braking-v1" } });
  const dir = join(temp, "pkg");
  await writeCorridorPackage(scenario, dir);
  const docs = { manifest: JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")), map: JSON.parse(await readFile(join(dir, "map.json"), "utf8")), arrivals };
  edit(docs);
  for (const [name, doc] of [["manifest", docs.manifest], ["map", docs.map], ["arrivals", docs.arrivals]]) await writeFile(join(dir, `${name}.json`), JSON.stringify(doc));
  return dir;
}
const freeway = (docs, block, yieldMps2) => {
  docs.manifest.closed_loop.freeway = block;
  if (yieldMps2 !== undefined) for (const zone of docs.map.lane_change_zones) if (zone.trigger === undefined) zone.yield_decel_mps2 = yieldMps2;
};

test("v04 cooperative_yield off keeps the stream byte-identical to the pin", { skip: !cli, timeout: 120000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), "junction-v04-weave-pin-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const pin = JSON.parse(await readFile(new URL("./v04/neutrality-pin.json", import.meta.url), "utf8"));
  const sha = text => createHash("sha256").update(text).digest("hex");
  // The scene row echoes the manifest, so with the freeway block present only that row differs; every frame row must equal the pinned run's.
  const frameRows = stdout => stdout.split("\n").filter(line => line && !line.startsWith('{"type":"scene"')).join("\n");
  for (const name of ["f0-entrance-dead-end", "f0-entrance-exit-dead-end"]) {
    const plain = join(temp, `${name}-plain`), block = join(temp, `${name}-block`);
    for (const dir of [plain, block]) await writeCorridorPackage(await pinScenario(name), dir);
    const manifest = JSON.parse(await readFile(join(block, "manifest.json"), "utf8"));
    manifest.closed_loop.freeway = { version: "g12-v1", cooperative_yield: false, weave_priority: false };
    await writeFile(join(block, "manifest.json"), JSON.stringify(manifest));
    const [a, b] = [run(plain), run(block)];
    assert.equal(a.status, 0, a.error);
    assert.equal(b.status, 0, b.error);
    assert.equal(sha(a.stdout), pin.packages[name].stream_sha256, `${name} without the block is the pinned stream`);
    assert.equal(sha(frameRows(b.stdout)), sha(frameRows(a.stdout)), `${name}: every frame with the block and the switches false equals the pinned run's`);
  }
});

test("v04 the yield and weave keys are validated at load", { skip: !cli }, async t => {
  const refused = async (edit, pattern) => {
    const result = run(await pack(t, { arrivals: [], edit }));
    assert.notEqual(result.status, 0);
    assert.equal(result.frames.length, 0, "refused before any frame");
    assert.match(result.error, pattern);
  };
  await refused(docs => freeway(docs, { version: "g12-v1", weave_priority: 1 }), /closed_loop\.freeway: expected boolean for weave_priority/);
  await refused(docs => freeway(docs, { version: "g12-v1", cooperative_yield: true }), /closed_loop\.freeway: cooperative_yield is not built without a lane_change_zones row carrying yield_decel_mps2/);
  await refused(docs => freeway(docs, { version: "g12-v1" }, 2), /yield_decel_mps2 without closed_loop\.freeway\.cooperative_yield/);
  await refused(docs => freeway(docs, { version: "g12-v1", cooperative_yield: true }, 0), /Invalid lane_change_zones yield_decel_mps2/);
  await refused(docs => freeway(docs, { version: "g12-v1", cooperative_yield: true }, "2"), /Invalid lane_change_zones yield_decel_mps2/);
  await refused(docs => freeway(docs, { version: "g12-v1", merge_urgency: true }), /closed_loop\.freeway: merge_urgency is not built/);
});

// A yield scene: the ramp car W (tick 90, zone from tick 182) is blocked as `target_follower` by the mainline car F (tick 1, 15 m/s, 26 m behind it at the
// first block). G (tick 38, 15 m/s) follows F by about 55 m, inside the zone's 130 m window and far enough back to stop short of W at the yield deceleration
// (15^2 / 4 = 56 m), so it is the car that yields. F, too near to stop short, is not capped.
// `gEnd` decides whether G is itself transferring (through-0 to the exit ramp x1 is a required transfer).
async function yieldScene(t, { on, gEnd }) {
  const elements = gEnd === "ramp-x1" ? [ENTRANCE, EXIT] : [ENTRANCE];
  const arrivals = [arrival("F", "through-0", "through-0", 1, 15, 15), arrival("G", "through-0", gEnd, 38, 15, 15), arrival("W", "ramp-e1", "through-0", 90)];
  const dir = await pack(t, { elements, arrivals, duration_ticks: 700, edit: docs => (on ? freeway(docs, { version: "g12-v1", cooperative_yield: true }, YIELD) : freeway(docs, { version: "g12-v1" })) });
  const result = run(dir);
  assert.equal(result.status, 0, result.error);
  const speed = id => result.frames.map(frame => frame.observation.agents.find(agent => agent.id === id)).map(agent => (agent ? Math.hypot(...agent.velocity_mps) : null));
  const start = result.events.find(event => event.type === "lane_change_start" && event.agent_id === "W");
  return { result, speedF: speed("F"), speedG: speed("G"), startTick: start?.tick ?? result.frames.length, blocked: result.events.filter(event => event.type === "lane_change_blocked" && event.agent_id === "W") };
}

test("v04 a yielding follower never brakes harder than yield_decel_mps2", { skip: !cli }, async t => {
  const off = await yieldScene(t, { on: false, gEnd: "through-0" });
  assert(off.blocked.some(event => event.reason === "target_follower" && event.blocker_id === "F"), "the scene blocks W by its follower F");
  const on = await yieldScene(t, { on: true, gEnd: "through-0" });
  const before = on.speedG.slice(0, on.startTick);
  const drops = before.slice(1).map((v, i) => (v === null || before[i] === null ? 0 : (before[i] - v) / DT));
  assert(Math.max(...drops) > 0.5, `the yield engaged: largest deceleration ${Math.max(...drops)}`);
  assert(Math.max(...drops) <= YIELD + 1e-6, `largest deceleration ${Math.max(...drops)} exceeds ${YIELD}`);
  const low = list => Math.min(...list.filter(v => v !== null));
  assert(low(before) < low(off.speedG.slice(0, off.startTick)) - 1, "G is slower than without the yield");
  assert.deepEqual(on.speedF.slice(0, 20), off.speedF.slice(0, 20), "F, the near follower that cannot stop short, is not capped by the yield");
  assert.equal(on.result.events.filter(event => event.type === "contact").length, 0);
});

test("v04 yield never applies to a follower that is itself changing lane", { skip: !cli }, async t => {
  const off = await yieldScene(t, { on: false, gEnd: "ramp-x1" });
  const on = await yieldScene(t, { on: true, gEnd: "ramp-x1" });
  assert(off.blocked.some(event => event.reason === "target_follower" && event.blocker_id === "F"), "W is blocked by F while G, with a required transfer of its own, follows");
  const upTo = Math.min(on.startTick, off.startTick);
  assert.deepEqual(on.speedG.slice(0, upTo), off.speedG.slice(0, upTo), "G is not slowed");
});

test("v04 weave with opposed demand: both flows complete; through-lane stalls over 60 s are reported (limit retired)", { skip: !cli, timeout: 120000 }, async t => {
  for (const nose_m of [360, 220]) {
    const { scenario } = weaveScenario({ nose_m, switches: { version: "g12-v1", weave_priority: true } });
    const stream = await runScenario(scenario);
    assert.equal(stream.exit_code, 0, stream.stderr);
    const report = analyse(stream);
    assert.equal(report.spawned, 56, `nose ${nose_m}`);
    assert.equal(report.completed, 56, `nose ${nose_m}: ${JSON.stringify(report.stall_by_reason)}`);
    assert.equal(report.contact, 0);
    assert.equal(report.tolerated_touch, 0);
    // The 60 s stall limit was retired 2026-12-22 (docs/evaluation-policy.md): report, do not fail.
    t.diagnostic(`nose ${nose_m}: through-lane stalls over 60 s ${JSON.stringify(report.stall_rows.filter(row => row.lane_id.startsWith("through")))}`);
    assert(report.max_step_m < 5);
    assert(report.missed_exit > 0, "the through-lane waiters that cannot weave take the counted missed exit");
  }
});

test("v04 weave_priority off reproduces the probe stall (documents the OFF behaviour)", { skip: !cli, timeout: 120000 }, async () => {
  for (const nose_m of [360, 220]) {
    for (const switches of [undefined, { version: "g12-v1" }]) {
      const { scenario } = weaveScenario({ nose_m, switches });
      const stream = await runScenario(scenario);
      assert.equal(stream.exit_code, 0, stream.stderr);
      const report = analyse(stream);
      assert.equal(report.spawned, 56);
      assert.equal(report.completed, 19, `nose ${nose_m}: the probe's 19 of 56`);
      assert(report.stall_rows.some(row => row.lane_id.startsWith("through") && row.wait_reason === "required_lane_change"), "a through-lane waiter holds stopped");
      assert(report.stall_rows.some(row => row.lane_id === "ramp-e1" && row.wait_reason === "required_lane_change"), "a weave-lane waiter holds stopped");
      assert.equal(report.missed_exit, 0);
    }
  }
});

test("v04 the through-lane waiter never holds stopped on the through lane while a priority vehicle waits", { skip: !cli, timeout: 120000 }, async () => {
  const { scenario } = weaveScenario({ nose_m: 360, switches: { version: "g12-v1", weave_priority: true } });
  const stream = await runScenario(scenario);
  assert.equal(stream.exit_code, 0, stream.stderr);
  const stopped = (frame, lane) => frame.agents.some(a => a.lane_id === lane && a.speed_mps < 0.1 && a.wait_reason === "required_lane_change");
  let both = 0, longest = 0, anyPriority = 0;
  for (const frame of stream.frames) {
    const priority = stopped(frame, "ramp-e1");
    if (priority) anyPriority += 1;
    both = priority && stopped(frame, "through-0") ? both + 1 : 0;
    longest = Math.max(longest, both);
  }
  assert(anyPriority > 0, "a priority vehicle waits at some time (the scene is not vacuous)");
  assert(longest <= 5, `a through-lane waiter stopped beside a waiting priority vehicle for ${longest} ticks`); // 5 ticks: the rule acts one planning step after the wait starts
});

test("v04 missed exit at the weave continues to the next exit", { skip: !cli, timeout: 120000 }, async () => {
  // A through-lane car that cannot weave takes the counted missed exit (own lane as the continuation), keeps driving past the exit nose, and ends at the end of the road.
  const { scenario } = weaveScenario({ nose_m: 360, switches: { version: "g12-v1", weave_priority: true } });
  const stream = await runScenario(scenario);
  const missed = stream.events.filter(event => event.type === "missed_exit");
  assert(missed.length > 0);
  for (const event of missed) {
    assert.equal(event.zone_id, "req-x1-0");
    assert.equal(event.continuation_lane_id, "through-0");
    const after = stream.frames.filter(frame => frame.tick > event.tick).map(frame => frame.agents.find(a => a.id === event.agent_id)).filter(Boolean);
    assert(after.some(a => a.lane_id === "through-0" && a.s_m > 1000), `${event.agent_id} runs on past the exit nose`);
    assert(stream.events.some(e => e.type === "despawn" && e.agent_id === event.agent_id && e.reason === "route_completed"), `${event.agent_id} completes`);
  }
});

test("v04 lane drop at heavy density completes on the dev seeds with cooperative_yield on", { skip: !cli, timeout: 300000 }, async () => {
  for (const seed of devSeeds(5)) {
    const build = f3Build("freeway/f3-lane-drop", seed, { density: "heavy" });
    const scenario = standaloneScenario(build);
    scenario.manifest.closed_loop.freeway = { version: "g12-v1", cooperative_yield: true };
    for (const zone of scenario.map.lane_change_zones) zone.yield_decel_mps2 = YIELD;
    const stream = await runScenario(scenario);
    assert.equal(stream.exit_code, 0, stream.stderr);
    const ego = stream.events.filter(event => event.agent_id === "ego");
    assert(ego.some(event => event.type === "lane_change_end"), `seed ${seed}: the ego changes lanes`);
    assert(ego.some(event => event.type === "despawn" && event.reason === "route_completed"), `seed ${seed}: the ego completes`);
    assert.equal(stream.events.filter(event => event.type === "contact").length, 0, `seed ${seed}: contacts`);
  }
});
