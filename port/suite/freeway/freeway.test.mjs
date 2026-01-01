// Targeted tests for the freeway AV templates (v0.4 Task 11a): the registry, provenance of every number, the build, and, when JUNCTION_CORE_CLI names a built
// junction_core_cli, packages written through the C++ loader and runs on the C++ backend with dev-split seeds only. Every test title starts with "v04 ".
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeFreewayPackage } from "../../../research/freeway-package.mjs";
import { runStream } from "../../../research/v04/probe.mjs";
import { SPLITS as V1_SPLITS, SUITE_VERSION as V1_VERSION, listScenarios as listV1, splitsSha256 as v1SplitsSha256 } from "../v1/index.mjs";
import { SPLITS, SUITE_VERSION, TEMPLATES, buildScenario, devSeeds, f1Merge, f2Exit, f3Drop, listScenarios, runEpisode, standaloneScenario } from "./index.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const skip = CLI ? false : "JUNCTION_CORE_CLI is not set";
const F1 = "freeway/f1-merge-cut-in", F2 = "freeway/f2-exit-weave", F3 = "freeway/f3-lane-drop";
const [DEV_FIRST, DEV_LAST] = SPLITS.dev.seeds;
// Pinned before this task's files existed (v04 at 405c699): the sha256 of every file under port/suite/v1 (path and content, sorted), the git tree of that directory,
// and the splits file hash the reports carry.
const V1_DIR_SHA256 = "1453e5e3d074cf38f97127282b861e41437669951a4e52e3778664b352e787ad";
const SPLITS_SHA256 = "fa30f64898031ad41bff9ffbe57af896da0ca4ccad76d9482deb3899b99bc40e";

async function v1DirSha256() {
  const root = new URL("../v1/", import.meta.url).pathname;
  const walk = async dir => (await Promise.all((await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1)).map(entry =>
    (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)])))).flat();
  const hash = createHash("sha256");
  for (const file of await walk(root)) hash.update(`port/suite/v1/${file.slice(root.length)}\0${await readFile(file, "utf8")}\0`);
  return hash.digest("hex");
}

test("v04 the freeway registry: three templates, version 1.1.0, C++ only, dev seeds", () => {
  assert.equal(SUITE_VERSION, "1.1.0");
  assert.deepEqual(listScenarios().map(row => row.id), [F1, F2, F3]);
  for (const template of TEMPLATES.values()) assert.deepEqual(template.backends, ["cpp"]);
  assert.deepEqual(devSeeds(5), [1, 2, 3, 4, 5]);
  assert.ok(devSeeds(5).every(seed => seed >= DEV_FIRST && seed <= DEV_LAST));
  assert.throws(() => buildScenario("freeway/nope", 1), /Unknown freeway scenario/);
  assert.throws(() => buildScenario(F3, 1, { density: "dense" }), /density must be one of light, heavy/);
});

test("v04 every number in a freeway template has provenance", () => {
  for (const template of TEMPLATES.values()) {
    const { provenance } = template;
    assert.ok(Object.keys(provenance).length >= 8, template.id);
    for (const [key, entry] of Object.entries(provenance)) {
      const text = entry.source ?? entry.assumed;
      assert.ok(typeof text === "string" && text.length > 0, `${template.id} ${key} cites neither a source nor an assumption`);
      assert.ok(!(Object.hasOwn(entry, "source") && Object.hasOwn(entry, "assumed")), `${template.id} ${key} cites both`);
    }
  }
  // Every parameter a build records is a provenance key.
  for (const [id, options] of [[F1, {}], [F2, {}], [F2, { noseM: 220 }], [F3, { density: "light" }], [F3, { density: "heavy" }]]) {
    const build = buildScenario(id, 1, options);
    for (const key of Object.keys(build.params)) assert.ok(Object.hasOwn(TEMPLATES.get(id).provenance, key), `${id} parameter ${key} has no provenance`);
  }
  // The densities and the drop station are assumptions with their reason, not typed silently.
  assert.match(TEMPLATES.get(F3).provenance.target_lane_veh_per_h.assumed, /2,400/);
  assert.match(TEMPLATES.get(F1).provenance.acceleration_lane.source, /merge-probe/);
});

test("v04 the builds are deterministic per seed and the seed moves the traffic", () => {
  for (const [id, options] of [[F1, {}], [F2, {}], [F3, { density: "light" }]]) {
    const first = buildScenario(id, 1, options);
    assert.equal(buildScenario(id, 1, options).scenarioSha256, first.scenarioSha256, id);
    assert.notEqual(buildScenario(id, 2, options).scenarioSha256, first.scenarioSha256, id);
    assert.equal(first.ego.id, "ego");
    assert.equal(first.scenario.manifest.closed_loop.model, "lane-following-v1");
  }
  assert.notEqual(buildScenario(F3, 1, { density: "heavy" }).scenarioSha256, buildScenario(F3, 1, { density: "light" }).scenarioSha256);
});

test("v04 f1 lowers a parallel acceleration lane without merge guard and cuts in at the tight gap", () => {
  const build = buildScenario(F1, 1);
  const { map, manifest } = build.scenario;
  assert.equal(Object.hasOwn(map, "merge_zones"), false, "the dead-end acceleration lane, not the exclusive end-merge");
  assert.ok(map.lanes.some(lane => lane.id === "ramp-e1") && !map.lanes.some(lane => lane.id === "accel-e1"));
  assert.deepEqual(manifest.closed_loop.interaction, { version: "g32-v1", reaction: false, jerk: false, intrusion: false, sidestep: false, lateral: true });
  assert.equal(Object.hasOwn(manifest.closed_loop, "freeway"), false, "cooperative_yield was not built: no switch");
  assert.equal(build.params.gap_time_s, 0.8);
  const ego = build.scenario.arrivals.find(row => row.id === "ego"), cutter = build.scenario.arrivals.find(row => row.id === "ramp-car");
  assert.equal(ego.start_lane_id, "through-0");
  assert.equal(cutter.start_lane_id, "ramp-e1");
  assert.equal(cutter.end_lane_id, "ramp-e1", "the ramp car plans no required transfer; the lateral command moves its body");
  assert.ok(build.schedule.get(15).lateral_targets[0].agent_id === "ramp-car");
});

test("v04 f3 lowers a dead-end lane with one required zone and no merge guard", () => {
  const build = buildScenario(F3, 1);
  const { map, manifest } = build.scenario;
  assert.equal(Object.hasOwn(map, "merge_zones"), false);
  assert.deepEqual(map.lane_change_zones.map(zone => zone.id), ["req-d1"]);
  assert.deepEqual(map.lanes.find(lane => lane.id === "through-0").successors, []);
  assert.equal(build.ego.route.start_lane_id, "through-0");
  assert.equal(build.ego.route.end_lane_id, "through-1");
  assert.ok(build.ego.entryTick >= 550 && build.ego.entryTick <= 650, // the anchor tick 600 plus or minus 50 ticks (port/suite/template.mjs EGO_WINDOW_HALF_WIDTH_TICKS)
     `ego entry ${build.ego.entryTick}`);
  assert.equal(build.scenario.arrivals.filter(row => Object.hasOwn(row, "missed_exit_end_lane_id")).length, 0, "a car that cannot change waits at the hold point");
  assert.equal(Object.hasOwn(manifest.closed_loop, "interaction"), false);
});

test("v04 f2 lowers the F1 weave: one weave lane, two opposed required zones, weave_priority on, no merge guard", () => {
  const build = buildScenario(F2, 1);
  const { map, manifest } = build.scenario;
  assert.equal(Object.hasOwn(map, "merge_zones"), false);
  const zones = map.lane_change_zones.filter(zone => zone.trigger === undefined).map(zone => zone.id);
  assert.ok(zones.includes("req-e1") && zones.includes("req-x1-0"), zones.join());
  assert.ok(map.lanes.some(lane => lane.id === "ramp-e1") && map.lanes.some(lane => lane.id === "ramp-x1") && !map.lanes.some(lane => lane.id === "accel-e1"));
  assert.equal(manifest.closed_loop.freeway.weave_priority, true);
  assert.equal(Object.hasOwn(manifest.closed_loop.freeway, "cooperative_yield"), false, "only weave_priority is on");
  const ego = build.scenario.arrivals.find(row => row.id === "ego");
  assert.deepEqual([ego.start_lane_id, ego.end_lane_id], ["through-0", "ramp-x1"], "the ego needs the exit");
  assert.equal(ego.missed_exit_end_lane_id, "through-0", "the counted missed-exit continuation is its own lane");
  // Opposed traffic: ramp cars entering the through lane, and through-lane cars leaving, are both present.
  const rows = build.scenario.arrivals;
  assert.ok(rows.some(row => row.start_lane_id === "ramp-e1" && row.end_lane_id === "through-0"));
  assert.ok(rows.some(row => row.start_lane_id === "through-0" && row.end_lane_id === "ramp-x1" && row.id !== "ego"));
  assert.equal(build.params.nose_distance_m, 360);
  assert.equal(buildScenario(F2, 1, { noseM: 220 }).params.nose_distance_m, 220);
});

test("v04 f3 heavy density has more target-lane arrivals than light", () => {
  const count = density => buildScenario(F3, 1, { density }).scenario.arrivals.filter(row => row.start_lane_id !== "through-0").length;
  assert.ok(count("heavy") > 2 * count("light"));
});

test("v04 the v1 suite hash is unchanged", async () => {
  assert.equal(V1_VERSION, "1.0.0");
  assert.equal(listV1().length, 35);
  assert.equal(v1SplitsSha256(), SPLITS_SHA256);
  assert.deepEqual(V1_SPLITS, SPLITS);
  assert.equal(await v1DirSha256(), V1_DIR_SHA256);
});

test("v04 f1 builds, loads on C++ and the ramp car merges within the zone", { skip }, async t => {
  const root = await mkdtemp(join(tmpdir(), "junction-t11a-f1-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const seed of devSeeds(2)) {
    const build = buildScenario(F1, seed);
    await writeFreewayPackage(standaloneScenario(build), join(root, `s${seed}`)); // the C++ loader accepts the package
    const run = runEpisode(F1, seed);
    const merge = f1Merge(run.frames, run.build);
    assert.equal(merge.merged, true, `seed ${seed}: ${JSON.stringify(merge)}`);
    assert.equal(run.summary.contact_events, 0, `seed ${seed}`);
    assert.equal(run.panel.collisions, 0);
    assert.ok(run.panel.min_thw_s !== null && run.panel.min_thw_s >= 0.5 && run.panel.min_thw_s <= 1.0, `the cut-in is tight: ${run.panel.min_thw_s} s`);
    assert.ok(run.summary.max_step_m < 5, `no teleport: ${run.summary.max_step_m}`);
  }
});

test("v04 f3 builds, loads on C++ and the ego completes the drop", { skip }, async t => {
  const root = await mkdtemp(join(tmpdir(), "junction-t11a-f3-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const density of ["light", "heavy"]) {
    const seed = devSeeds(1)[0];
    const build = buildScenario(F3, seed, { density });
    await writeFreewayPackage(standaloneScenario(build), join(root, density));
    // The whole package, every agent to the end of the duration: zero contact, nothing left behind, no teleport.
    const { code, out } = await runStream(join(root, density), CLI);
    assert.equal(code, 0);
    assert.equal(out.contacts, 0, `${density}: contacts`);
    assert.equal(out.teleports.length, 0);
    assert.equal(out.missed_exits, 0, `${density}: a car that cannot change lanes waits`);
    assert.ok(out.completed >= out.spawned - 1, `${density}: ${out.completed} of ${out.spawned} completed`);
    // The ego through the port backend.
    const run = runEpisode(F3, seed, { density });
    const drop = f3Drop(run.frames, run.endReason);
    assert.deepEqual([drop.changed, drop.completed], [true, true], `${density}: ${JSON.stringify(drop)}`);
    assert.equal(run.panel.collisions, 0);
  }
});

test("v04 f2 builds, loads on C++ and the ego exits or takes the counted missed-exit continuation", { skip }, async t => {
  const root = await mkdtemp(join(tmpdir(), "junction-t11b-f2-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const seed of devSeeds(2)) {
    const build = buildScenario(F2, seed);
    await writeFreewayPackage(standaloneScenario(build), join(root, `s${seed}`)); // the C++ loader accepts the package
    // The whole package, every agent to the end of the duration: background vehicles have no model contact.
    const { code, out } = await runStream(join(root, `s${seed}`), CLI);
    assert.equal(code, 0);
    assert.equal(out.contacts, 0, `seed ${seed}: contacts`);
    assert.equal(out.teleports.length, 0);
    // The ego through the port backend.
    const run = runEpisode(F2, seed);
    const exit = f2Exit(run.frames, run.build);
    assert.ok(exit.outcome === "exited" || exit.outcome === "missed_exit", `seed ${seed}: ${JSON.stringify(exit)}`);
    assert.equal(exit.ego_stalled, false, `seed ${seed}: a missed exit is an event, not a stall: ${JSON.stringify(exit)}`);
    if (exit.outcome === "missed_exit") assert.equal(exit.missed_exit_events, 1, "one counted missed_exit event");
    assert.equal(run.endReason, "goal_reached", `seed ${seed}: the ego's route (or its continuation) ends`);
    assert.equal(run.panel.collisions, 0);
    assert.equal(run.summary.contact_events, 0, `seed ${seed}`);
  }
});
