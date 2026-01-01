import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadReplayScenario, ReplayWorld } from "./replay.mjs";

async function feature(path) {
  return import(path).catch(error => {
    if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
    assert.fail(`Research feature is not implemented: ${path}`);
  });
}

test("replays a 20-minute mixed junction with a scooter waiting for its second signal", async t => {
  const { createSyntheticJunction } = await feature("./synthetic-junction.mjs");
  const scenario = createSyntheticJunction();
  const world = new ReplayWorld();
  t.after(() => world.close());
  const initial = await world.reset(scenario);
  assert.equal(initial.tick, 0);
  const boundaryTicks = new Map();
  const agents = new Set();
  const types = new Set();
  let unknown = 0;
  let result;
  do {
    result = await world.step();
    const { observation } = result;
    for (const agent of observation.agents) {
      agents.add(agent.id);
      types.add(agent.type);
    }
    if (observation.signals.ns.state === "unknown") unknown++;
    if ([110, 145, 152, 180].includes(observation.tick)) boundaryTicks.set(observation.tick, observation);
  } while (!result.done);
  const scooter = tick => boundaryTicks.get(tick).agents.find(agent => agent.type === "motorcycle");
  assert.equal(result.observation.tick, 12_000);
  assert.equal(result.observation.time_ns, 1_200_000_000_000);
  assert.equal(result.end_reason, "duration_reached");
  assert.equal(agents.size, 200);
  assert.deepEqual(types, new Set(["car", "motorcycle", "pedestrian"]));
  assert.equal(unknown, 120);
  assert.equal(scooter(110).waiting_area_id, "scooter-hook-box");
  assert.deepEqual(scooter(110).position_m, scooter(145).position_m);
  assert.deepEqual(scooter(145).position_m, scooter(152).position_m);
  assert.equal(boundaryTicks.get(110).signals.ew.state, "red");
  assert.equal(boundaryTicks.get(152).signals.ew.state, "green");
  assert(scooter(180).position_m[0] < scooter(152).position_m[0]);
  assert.equal(boundaryTicks.get(180).agents.find(agent => agent.type === "pedestrian").valid, false);
});

test("exports a recording that reopens to the same measurements", async t => {
  const { createSyntheticJunction, writeSyntheticJunction } = await feature("./synthetic-junction.mjs");
  const { measureReplay } = await feature("./replay-metrics.mjs");
  const parent = await mkdtemp(join(tmpdir(), "junction-export-"));
  const directory = join(parent, "scene");
  t.after(async () => {
    for (const name of ["manifest.json", "map.json", "states.jsonl", "signals.jsonl"]) {
      await unlink(join(directory, name));
    }
    await rmdir(directory);
    await rmdir(parent);
  });
  const exported = spawnSync(process.execPath, ["research/replay-cli.mjs", "--generate", directory], { encoding: "utf8" });
  assert.equal(exported.status, 0, exported.stderr);
  const manifest = join(directory, "manifest.json");
  assert.equal(exported.stdout.trim(), manifest);
  await assert.rejects(writeSyntheticJunction(directory), /EEXIST/);
  const reloaded = await loadReplayScenario(manifest);
  const report = await measureReplay(reloaded);
  assert.deepEqual(report, await measureReplay(createSyntheticJunction()));
  assert.equal(report.observations, 12_001);
  assert.equal(report.duration_seconds, 1200);
  assert.equal(report.agents_seen, 200);
  assert.equal(report.completed_tracks, 200);
  assert.equal(report.signal_samples.unknown, 120);
});

test("measures lane headway and skips acceleration across missing observations", async () => {
  const { createSyntheticJunction } = await feature("./synthetic-junction.mjs");
  const { measureReplay } = await feature("./replay-metrics.mjs");
  const scenario = createSyntheticJunction();
  function car(id, valid, progress, speed) {
    return {
      id, source_track_id: id, type: "car", length_m: 4, width_m: 2, valid,
      ...(valid ? {
        position_m: [2, -76 + progress, 0],
        yaw_rad: Math.PI / 2,
        velocity_mps: [0, speed, 0],
        lane_id: "northbound-in",
        s_m: progress,
      } : {}),
    };
  }
  const report = await measureReplay({
    ...scenario,
    manifest: { ...scenario.manifest, duration_ticks: 2 },
    async *frames() {
      yield { tick: 0, agents: [car("back", true, 4, 2), car("front", true, 15, 4)] };
      yield { tick: 1, agents: [car("back", false), car("front", true, 15.4, 5)] };
      yield { tick: 2, agents: [car("back", true, 4.3, 6), car("front", true, 15.9, 5)] };
    },
  });
  const metrics = report.by_type.car;
  assert.equal(metrics.valid_observations, 5);
  assert.equal(metrics.invalid_observations, 1);
  assert.equal(metrics.speed_mps.mean, 4.4);
  assert.equal(metrics.acceleration_mps2.count, 2);
  assert.equal(metrics.acceleration_mps2.mean, 5);
  assert.equal(metrics.lane_gap_m.count, 2);
  assert.equal(metrics.lane_gap_m.min, 7);
  assert(Math.abs(metrics.lane_gap_m.mean - 7.3) < 1e-12);
});

test("consumes a replay stream in the standalone terminal viewer", () => {
  const replay = spawnSync(process.execPath, ["research/replay-cli.mjs", "--stream"], {
    encoding: "utf8", maxBuffer: 24_000_000,
  });
  assert.equal(replay.status, 0, replay.stderr);
  const header = JSON.parse(replay.stdout.slice(0, replay.stdout.indexOf("\n")));
  assert.equal(header.type, "scene");
  assert.equal(header.protocol_version, 1);
  const view = spawnSync(process.execPath, ["research/view-replay.mjs", "--tick", "160"], {
    input: replay.stdout, encoding: "utf8",
  });
  assert.equal(view.status, 0, view.stderr);
  assert.match(view.stdout, /Tick 160 .*16\.0 s/);
  assert.match(view.stdout, /ew=green/);
  assert.match(view.stdout, /C=car M=motorcycle P=pedestrian/);
});

test("a live viewer processes each second and the final frame of a short stream", () => {
  const map = { lanes: [], movements: [], stop_lines: [] };
  const frames = [0, 1, 2, 3].map(tick => ({
    type: "frame", done: tick === 3,
    observation: { tick, time_ns: tick * 500_000_000, agents: [], signals: {} },
  }));
  const lines = [{ type: "scene", protocol_version: 1, map }, ...frames];
  const view = spawnSync(process.execPath, ["research/view-replay.mjs", "--follow"], {
    input: lines.map(line => JSON.stringify(line)).join("\n"), encoding: "utf8",
  });
  assert.equal(view.status, 0, view.stderr);
  assert.deepEqual(view.stdout.match(/Tick \d+/g), ["Tick 0", "Tick 2", "Tick 3"]);
});
