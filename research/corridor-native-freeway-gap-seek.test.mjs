// v0.4 T17: closed_loop.freeway.gap_seeking "target-gap-v1" (register V-18), docs/superpowers/research/2026-12-08-v04-gap-seeking.md.
// Scenes are fixtures (inputs), not model values. Skipped when JUNCTION_CORE_CLI is unset (pattern: research/corridor-native-interaction.test.mjs:9).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { writeFreewayPackage } from "./freeway-package.mjs";
import { buildFreewayTemplate, freewayScenario } from "./freeway-template.mjs";
import { buildScenario as pinScenario } from "./v04/neutrality-pin.mjs";
import { EXIT_LC_VARIANTS, exitLcConfig } from "./v04/exit-lc.mjs";
import { buildF0, runF0 } from "./v04/exit-lc-f0.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const V = 100 / 3.6;
const DT = 0.1;
const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: "freeway", setting: "rural", speed_limit_mps: V };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const EXIT = { kind: "exit_parallel", id: "x1", side: "right", at_m: 1500, ...RAMP };
const BLOCK = { version: "g12-v1" };
const KEY = { gap_seeking: "target-gap-v1" };

function run(dir) {
  const result = spawnSync(cli, [dir], { encoding: "utf8", maxBuffer: 512 << 20 });
  const rows = (result.stdout ?? "").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const frames = rows.filter(row => row.type === "frame");
  return { status: result.status, error: `${result.stderr ?? ""}${result.error?.message ?? ""}`, stdout: result.stdout ?? "", frames, events: frames.flatMap(frame => frame.events.map(event => ({ tick: frame.observation.tick, ...event }))) };
}

async function pack(t, { duration_ticks = 20, edit = () => {} }) {
  const temp = await mkdtemp(join(tmpdir(), "junction-v04-seek-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const template = buildFreewayTemplate({ mainline: MAIN, elements: [EXIT], vehicle_types: ["car"] }, { acceleration_lane: "dead-end" });
  const scenario = freewayScenario(template, { arrivals: [], duration_ticks, seed: 1, closed_loop: { following: "leader-braking-v1" } });
  const dir = join(temp, "pkg");
  await writeCorridorPackage(scenario, dir);
  const docs = { manifest: JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")), map: JSON.parse(await readFile(join(dir, "map.json"), "utf8")), arrivals: [] };
  docs.manifest.closed_loop.freeway = { ...BLOCK };
  edit(docs);
  for (const [name, doc] of [["manifest", docs.manifest], ["map", docs.map], ["arrivals", docs.arrivals]]) await writeFile(join(dir, `${name}.json`), JSON.stringify(doc));
  return dir;
}
const withBlock = extra => docs => { docs.manifest.closed_loop.freeway = { ...BLOCK, ...extra }; };

test("v04 gap seek: the variant table adds `seek` by name only; `all` stays the three T15 rules", () => {
  assert.deepEqual(EXIT_LC_VARIANTS, ["off", "room", "gap", "window", "all"]);
  assert.deepEqual(exitLcConfig("seek"), { rules: {}, freeway: { ...BLOCK, ...KEY } });
  assert.deepEqual(exitLcConfig("room+gap+seek"), { rules: { exit_gap_policy: "relative-braking-v1" }, freeway: { ...BLOCK, required_room: "relative-braking-v1", ...KEY } });
  assert.deepEqual(exitLcConfig("all").freeway, { ...BLOCK, required_room: "relative-braking-v1", required_distance: "hold-run-v1" });
  for (const bad of ["seek+seek", "seek+", "seeking"]) assert.throws(() => exitLcConfig(bad), /unknown exit-lc variant/);
});

test("v04 gap seek: gap_seeking accepts exactly \"target-gap-v1\" and is refused outside the freeway block", { skip: !cli }, async t => {
  const refused = async (edit, pattern) => {
    const result = run(await pack(t, { edit }));
    assert.notEqual(result.status, 0);
    assert.equal(result.frames.length, 0, "refused before any frame");
    assert.match(result.error, pattern);
  };
  for (const value of [true, false, 1, null, "on", "target-gap", "relative-braking-v1", ""]) await refused(withBlock({ gap_seeking: value }), /closed_loop\.freeway: gap_seeking must be "target-gap-v1"/);
  await refused(docs => { docs.manifest.closed_loop.gap_seeking = "target-gap-v1"; }, /Unsupported closed_loop setting.*gap_seeking/);
  const ok = run(await pack(t, { edit: withBlock(KEY) }));
  assert.equal(ok.status, 0, ok.error);
});

test("v04 gap seek: with the key absent, or the block present without it, the stream is the pinned one", { skip: !cli, timeout: 120000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), "junction-v04-seek-pin-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const pin = JSON.parse(await readFile(new URL("./v04/neutrality-pin.json", import.meta.url), "utf8"));
  const sha = text => createHash("sha256").update(text).digest("hex");
  const frameRows = stdout => stdout.split("\n").filter(line => line && !line.startsWith('{"type":"scene"')).join("\n");
  for (const name of ["f0-entrance-exit-dead-end", "f0-entrance-exit-end-merge"]) {
    const plain = join(temp, `${name}-plain`), block = join(temp, `${name}-block`);
    for (const dir of [plain, block]) await writeCorridorPackage(await pinScenario(name), dir);
    const manifest = JSON.parse(await readFile(join(block, "manifest.json"), "utf8"));
    manifest.closed_loop.freeway = { ...BLOCK };
    await writeFile(join(block, "manifest.json"), JSON.stringify(manifest));
    const [a, b] = [run(plain), run(block)];
    assert.equal(a.status, 0, a.error);
    assert.equal(b.status, 0, b.error);
    assert.equal(sha(a.stdout), pin.packages[name].stream_sha256, `${name} without the block is the pinned stream`);
    assert.equal(sha(frameRows(b.stdout)), sha(frameRows(a.stdout)), `${name}: every frame with the block and no gap_seeking key equals the pinned run's`);
  }
});

// The F0 reproducer at 1,200 veh/h with background traffic in the target lane only (through-0) and the exit cars of lane 1 only: an exit car on through-1 has no
// vehicle ahead of it in its own lane (the next exit car of its lane is 120 s ahead: gap_s 40, three lanes in turn), so every loss of speed on through-1 is the cap, not car following.
async function seekScene(t, variant, { flow = 1200, seed = 1, per_lane = 4, gap_s = 40 } = {}) {
  const scenario = buildF0({ flow, seed, variant, per_lane, gap_s });
  scenario.arrivals = scenario.arrivals.filter(a => a.id.startsWith("x1-") || a.id.startsWith("b0-"));
  const temp = await mkdtemp(join(tmpdir(), "junction-v04-seek-f0-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, "pkg");
  await writeFreewayPackage(scenario, dir, { cli });
  const result = run(dir);
  assert.equal(result.status, 0, result.error);
  return result;
}

// Per tick speed loss of every exit car of lane 1 while its latest lane_change_blocked reason is target_leader or target_follower (the state in which the key
// acts; a later lateral_speed_entry block paces the car with the engine's own entry-speed brake, which is not the cap and is not counted), and the
// fastest speed of any agent outside a lane change. A frame t counts if the state, set by the events up to and including t, is a gap block.
function speedLosses(result) {
  const state = new Map(), last = new Map(), changing = new Set();
  let worst = 0, fastest = 0, dropped = 0;
  for (const frame of result.frames) {
    for (const e of frame.events) {
      if (e.type === "lane_change_start") changing.add(e.agent_id);
      else if (e.type === "lane_change_end") changing.delete(e.agent_id);
      if (!e.agent_id?.startsWith("x1-")) continue;
      if (e.type === "lane_change_blocked") state.set(e.agent_id, e.reason === "target_leader" || e.reason === "target_follower");
      else if (e.type === "lane_change_start" || e.type === "missed_exit") state.set(e.agent_id, false);
    }
    for (const a of frame.observation.agents) {
      const speed = Math.hypot(...a.velocity_mps);
      if (!changing.has(a.id)) fastest = Math.max(fastest, speed); // the velocity vector of a car in a lane change carries its lateral part
      if (!a.id.startsWith("x1-")) continue;
      if (state.get(a.id) && last.has(a.id)) {
        const loss = last.get(a.id) - speed;
        worst = Math.max(worst, loss);
        if (loss > 1e-6) dropped += 1;
      }
      last.set(a.id, speed);
    }
  }
  return { worst, fastest, dropped };
}

test("v04 gap seek: a seeking agent never decelerates harder than min(2, braking) and never exceeds the lane limit", { skip: !cli, timeout: 300000 }, async t => {
  const off = speedLosses(await seekScene(t, "room+gap"));
  assert.equal(off.dropped, 0, "without the key a free exit car on through-1 never loses speed");
  const on = speedLosses(await seekScene(t, "room+gap+seek"));
  assert(on.dropped > 0, "with the key the cars on through-1 do seek (the test is not vacuous)");
  const bound = 2 * DT; // min(2, 4 m/s2) x dt for a car (braking 4)
  assert(on.worst <= bound + 1e-6, `worst per-tick loss ${on.worst} <= ${bound}`);
  assert(on.fastest <= V + 0.01, `fastest ${on.fastest} <= lane limit ${V} + 0.01`);
});

// The F0 reproducer of the investigation (24 exit cars per lane, seeds 1 to 3, 72 per lane), `room+gap` against `room+gap+seek`. Measured in section 6.1 of
// docs/superpowers/research/2026-12-08-v04-gap-seeking.md (completed exits: 1,200 veh/h lane 2 1 -> 8, lane 1 15 -> 28; 600 veh/h lane 2 16 -> 42, lane 1 30 -> 43).
// Lane 0 is not asserted: it fell (64 -> 61 and 63 -> 54), reported in the document.
test("v04 gap seek: on the F0 reproducer the key completes more lane-1 and lane-2 exits than room+gap alone, at 0 contacts", { skip: !cli, timeout: 900000 }, async () => {
  const sum = async (flow, variant) => {
    const total = { "through-2": 0, "through-1": 0, "through-0": 0 };
    let bad = 0;
    for (const seed of [1, 2, 3]) {
      const row = await runF0({ flow, seed, variant });
      assert.equal(row.exit_code, 0, row.stderr);
      assert.equal(row.unfinished, 0);
      bad += row.contacts + row.touches;
      for (const lane of Object.keys(total)) total[lane] += row.completed[lane];
    }
    return { total, bad };
  };
  for (const flow of [1200, 600]) {
    const base = await sum(flow, "room+gap"), seek = await sum(flow, "room+gap+seek");
    assert.equal(base.bad + seek.bad, 0, `flow ${flow}: no contact or tolerated touch`);
    assert(seek.total["through-2"] > base.total["through-2"], `flow ${flow} lane 2: ${seek.total["through-2"]} > ${base.total["through-2"]}`);
    assert(seek.total["through-1"] > base.total["through-1"], `flow ${flow} lane 1: ${seek.total["through-1"]} > ${base.total["through-1"]}`);
  }
});
