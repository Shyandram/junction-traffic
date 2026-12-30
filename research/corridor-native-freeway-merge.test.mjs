// v0.4 Task 7: merge behaviour on the acceleration lane (C++). The Step 1 probe (docs/superpowers/research/2026-12-08-v04-merge-probe.md)
// found no stall and every merge inside the zone with the fixed 1.0 s gap rule, so T7 builds the switches' plumbing only: both
// switches parse, default off, and `true` is refused with a named error until a probe justifies the behaviour. These tests pin that
// and document the fixed-rule baseline (zero model contacts at the probe demand, a heavy_vehicle ramp merge completes).
// Packages are an F0 template written by writeCorridorPackage, then edited on disk (the frozen JS engine never sees a freeway key).
// Skipped when JUNCTION_CORE_CLI is unset (pattern: research/corridor-native-interaction.test.mjs:9).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { buildFreewayTemplate, freewayScenario } from "./freeway-template.mjs";
import { mergeProbe } from "./v04/merge-probe.mjs";

const cli = process.env.JUNCTION_CORE_CLI;
const ROOT = fileURLToPath(new URL("..", import.meta.url));

// Fixture values, not model values (same as research/corridor-native-freeway-switch.test.mjs and research/v04/neutrality-pin.mjs).
const MAIN = { design_speed_kph: 100, lanes: 2, length_m: 2000, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const ENTRANCE = { kind: "entrance_parallel", id: "e1", side: "right", at_m: 300, ramp_lanes: 1, ...RAMP };
const arrival = (id, type, start, end, tick, desired = 25, entry = 15) =>
  ({ id, tick, type, start_lane_id: start, end_lane_id: end, desired_mps: desired, entry_speed_mps: entry });

async function pack(t, { arrivals, duration_ticks = 900, edit = () => {} }) {
  const temp = await mkdtemp(join(tmpdir(), "junction-v04-merge-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const template = buildFreewayTemplate({ mainline: MAIN, elements: [ENTRANCE], vehicle_types: ["car"] }, { acceleration_lane: "dead-end" });
  const scenario = freewayScenario(template, { arrivals: [arrival("seed", "car", "ramp-e1", "through-0", 40)], duration_ticks, seed: 1, closed_loop: { following: "leader-braking-v1" } });
  const dir = join(temp, "pkg");
  await writeCorridorPackage(scenario, dir);
  const docs = {
    manifest: JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")),
    map: JSON.parse(await readFile(join(dir, "map.json"), "utf8")),
    arrivals,
  };
  edit(docs);
  await writeFile(join(dir, "manifest.json"), JSON.stringify(docs.manifest));
  await writeFile(join(dir, "map.json"), JSON.stringify(docs.map));
  await writeFile(join(dir, "arrivals.json"), JSON.stringify(docs.arrivals));
  return dir;
}

function run(dir) {
  const result = spawnSync(cli, [dir], { encoding: "utf8", maxBuffer: 64 << 20 });
  const rows = (result.stdout ?? "").trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const frames = rows.filter(row => row.type === "frame");
  return { status: result.status, error: `${result.stderr ?? ""}${result.error?.message ?? ""}`, frames, events: frames.flatMap(frame => frame.events) };
}

const freeway = (docs, block) => { docs.manifest.closed_loop.freeway = block; };
const frames = result => result.frames.map(frame => JSON.stringify(frame));

test("v04 merge_urgency and cooperative_yield off keep the fixed gap rule (stream equals the stream without the switches)", { skip: !cli }, async t => {
  const arrivals = [
    arrival("r1", "car", "ramp-e1", "through-0", 40),
    arrival("r2", "car", "ramp-e1", "through-0", 90),
    arrival("m1", "car", "through-0", "through-0", 30, 25, 25),
    arrival("m2", "car", "through-0", "through-0", 70, 25, 25),
  ];
  const base = run(await pack(t, { arrivals, duration_ticks: 1500, edit: docs => freeway(docs, { version: "g12-v1" }) }));
  const off = run(await pack(t, { arrivals, duration_ticks: 1500, edit: docs => freeway(docs, { version: "g12-v1", merge_urgency: false, cooperative_yield: false }) }));
  assert.equal(base.status, 0, base.error);
  assert.equal(off.status, 0, off.error);
  assert(base.events.some(event => event.type === "lane_change_end"), "the fixture merges at least one ramp car");
  assert.deepEqual(frames(off), frames(base));
});

for (const key of ["merge_urgency", "cooperative_yield"]) {
  test(`v04 ${key} true is refused with a named error until a probe justifies the behaviour`, { skip: !cli }, async t => {
    const result = run(await pack(t, { arrivals: [], edit: docs => freeway(docs, { version: "g12-v1", [key]: true }) }));
    assert.notEqual(result.status, 0);
    assert.equal(result.frames.length, 0, "refused at load, before any frame");
    assert.match(result.error, new RegExp(`closed_loop\\.freeway: ${key} is not built`));
  });

  test(`v04 ${key} must be a boolean`, { skip: !cli }, async t => {
    const result = run(await pack(t, { arrivals: [], edit: docs => freeway(docs, { version: "g12-v1", [key]: 1 }) }));
    assert.notEqual(result.status, 0);
    assert.match(result.error, new RegExp(`closed_loop\\.freeway: expected boolean for ${key}`));
  });
}

test("v04 ramp merge at the probe demand completes with zero model contacts on 3 seeds", { skip: !cli, timeout: 120000 }, async t => {
  // Probe fixture (docs/superpowers/research/2026-12-08-v04-merge-probe.md, section 2): 1,800 veh/h mainline plus 600 veh/h ramp,
  // dead-end acceleration lane, 300 s admission, 600 s run.
  for (const seed of [1, 2, 3]) {
    const row = await mergeProbe(seed);
    assert.equal(row.contacts, 0, `seed ${seed} contacts`);
    assert.equal(row.tolerated_touches, 0, `seed ${seed} touches`);
    assert.equal(row.completed, row.spawned, `seed ${seed}: every admitted car completes`);
    assert.equal(row.active_at_end, 0, `seed ${seed}`);
    assert.equal(row.ends, row.ramp_cars, `seed ${seed}: every ramp car merges in the zone`);
    t.diagnostic(`seed ${seed}: retired 60 s stall limit (report only), stalls ${JSON.stringify(row.stalls)}`);
    assert(row.max_step_m < 5, `seed ${seed} step ${row.max_step_m}`);
  }
});

test("v04 a heavy_vehicle ramp merge completes under the fixed gap rule", { skip: !cli }, async t => {
  const dir = await pack(t, {
    arrivals: [arrival("heavy", "heavy_vehicle", "ramp-e1", "through-0", 40)],
    duration_ticks: 1800,
    edit: docs => {
      for (const lane of docs.map.lanes) lane.allowed_types = ["car", "heavy_vehicle"];
      const [base] = docs.map.lane_change_zones;
      docs.map.lane_change_zones = ["car", "heavy_vehicle"].map(type => ({ ...base, id: `${base.id}-${type}`, allowed_types: [type] }));
      freeway(docs, { version: "g12-v1", class_lane_changes: true, merge_urgency: false, cooperative_yield: false });
    },
  });
  const result = run(dir);
  assert.equal(result.status, 0, result.error);
  const mine = result.events.filter(event => event.agent_id === "heavy");
  assert(mine.some(event => event.type === "lane_change_end"), "the heavy_vehicle merges");
  assert(!mine.some(event => event.type === "missed_exit"));
  assert.equal(result.events.filter(event => event.type === "contact").length, 0);
  assert(!result.frames.at(-1).observation.agents.some(agent => agent.id === "heavy"), "it leaves at the end of through-0");
});

test("v04 the neutrality pins stay identical with the switches off", { skip: !cli, timeout: 600000 }, () => {
  for (const [script, count] of [["research/v04/neutrality-pin.mjs", 14], ["research/g32/v1-neutrality-pin.mjs", 7]]) {
    const result = spawnSync(process.execPath, [script, "--check"], { cwd: ROOT, encoding: "utf8", env: process.env, maxBuffer: 64 << 20 });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.equal(result.stdout.match(/identical/g)?.length, count, result.stdout);
    assert.doesNotMatch(result.stdout, /CHANGED/);
  }
});
