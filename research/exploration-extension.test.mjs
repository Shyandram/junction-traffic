import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import test from "node:test";

import { createExplorationTrial, EXTENSION_CHUNK_LIMIT, HybridCorridorWorld, runExplorationComparison } from "./exploration-corridor.mjs";

const extensions = [{ tick: 2800, chunks: 2 }, { tick: 6900, chunks: 4 }];
const windowMoves = [{ tick: 6000, micro_from: 3 }, { tick: 6920, micro_from: 6 }];

// T2 (G27 1b Task 7C): see the twin in exploration-checkpoint.test.mjs. In "off" the window move requested at tick 6000 is not deferred (it shifts at 6001, pre-g27 at 6057), and
// rule C-EX1 caps the speed of every trip a window move brings into micro so that it can stop behind its leader: no vehicle contact, and all 132 trips exit through both terminals,
// as in pre-g27. The extension, seam, scene-revision and accounting assertions are unchanged. The pre-g27 original is kept (the test-only switch pins it).
for (const [legacy, suffix] of [["pre-g27", ""], ["off", " (g27-1b)"]]) test(`extends during a closure and later after exits, preserving seams, remaining trips and movie revisions${suffix}`, () => {
  const saved_env = process.env.JUNCTION_BEHAVIOUR_LEGACY; // the test-only switch (unset is "off")
  if (legacy === "off") delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
  else process.env.JUNCTION_BEHAVIOUR_LEGACY = legacy;
  try {
  const trial = createExplorationTrial({ mergeIndex: 0, extensions, windowMoves });
  const world = new HybridCorridorWorld();
  assert.equal(world.reset(trial).scene_revision, 0);
  const sceneUpdates = [];
  const exits = new Map();
  const exitTerminals = new Set();
  const lastOfInitial = trial.sections.at(-1).id;
  const originalMap = structuredClone(trial.map);
  let movedIntoNewTiles = false;
  const contacts = [];
  const shifts = [];
  let result;
  do {
    result = world.step();
    const { observation, events, scene_update } = result;
    const state = observation.exploration;
    assert.equal(state.requested, state.completed + state.upstream.pending + state.upstream.in_sections + state.downstream.pending +
      state.downstream.in_sections + state.micro_active + state.micro_pending + state.in_transfer);
    if (scene_update) {
      sceneUpdates.push(scene_update);
      assert.equal(scene_update.scene_revision, observation.scene_revision);
      const change = events.find(event => event.type === "network_extend");
      assert.equal(change.scene_revision, scene_update.scene_revision);
      if (scene_update.scene_revision === 1) assert(observation.closed_lane_ids.includes(trial.restrictions.lane_id));
    }
    assert.equal(observation.scene_revision, sceneUpdates.length);
    if (state.window_indexes.some(index => index > 7)) movedIntoNewTiles = true;
    contacts.push(...events.filter(event => event.type === "vehicle_contact"));
    shifts.push(...events.filter(event => event.type === "window_shift").map(event => [observation.tick, event.to_indexes, event.to_micro]));
    for (const event of events.filter(event => event.type === "network_exit")) {
      assert(!exits.has(event.agent_id));
      exits.set(event.agent_id, event.tick);
      exitTerminals.add(event.terminal_index);
    }
  } while (!result.done);
  assert(movedIntoNewTiles);
  assert.deepEqual([...exitTerminals], [7, 11]);
  if (legacy === "off") {
    assert.deepEqual(contacts, []);
    assert.deepEqual(shifts, [[6001, [3, 4, 5, 6], 55], [6921, [6, 7, 8, 9], 11]]);
  }
  assert.equal(exits.size, 132);
  const last = sceneUpdates.at(-1);
  assert.deepEqual(last.manifest.generation.indexes, Array.from({ length: 17 }, (_, at) => at - 5));
  const unchanged = last.map.lanes.slice(0, originalMap.lanes.length).filter(lane => lane.id !== lastOfInitial);
  assert.deepEqual(unchanged, originalMap.lanes.filter(lane => lane.id !== lastOfInitial));
  const oldOutlet = last.map.lanes.find(lane => lane.id === lastOfInitial);
  const linked = last.map.lanes.find(lane => lane.id === oldOutlet.successors[0]);
  assert.deepEqual(oldOutlet.centerline_m.at(-1), linked.centerline_m[0]);
  assert.deepEqual(trial.map, originalMap);
  const report = runExplorationComparison(trial);
  assert.equal(report.hybrid.completed, 132);
  assert.equal(report.full_micro, undefined);
  assert.deepEqual(runExplorationComparison(trial), report);
  } finally {
    if (saved_env === undefined) delete process.env.JUNCTION_BEHAVIOUR_LEGACY;
    else process.env.JUNCTION_BEHAVIOUR_LEGACY = saved_env;
  }
});

test("invalid combined and over-limit actions leave the world at the same step and preserve planned capacity", () => {
  const initial = createExplorationTrial({ from: 999988, extensions: [{ tick: 3, chunks: 1 }] });
  const subject = new HybridCorridorWorld();
  const control = new HybridCorridorWorld();
  subject.reset(initial);
  control.reset(initial);
  assert.throws(() => subject.step({ extend_chunks: 2 }), /extension/i);
  assert.throws(() => subject.step({ extend_chunks: 1, window_index: 999988 }), /microscopic window/i);
  for (let tick = 1; tick <= 3; tick++) assert.deepEqual(subject.step(), control.step());
  assert.throws(() => subject.step({ extend_chunks: 1 }), /scheduled extension/i);
  assert.deepEqual(subject.step(), control.step());
  assert.throws(() => createExplorationTrial({ extensions: [{ tick: 0, chunks: 17 }] }), /extension/i);
  assert.throws(() => createExplorationTrial({ extensions: [{ tick: 3, chunks: 2 }], windowMoves: [{ tick: 2, micro_from: 3 }] }), /window move/i);
});

test("a combined action can move into new tiles, including near the coordinate limit", () => {
  const trial = createExplorationTrial({ from: 999988, allowExtension: true });
  const world = new HybridCorridorWorld();
  world.reset(trial);
  const moved = world.step({ extend_chunks: 2, window_index: 999996 });
  assert.equal(moved.observation.tick, 1);
  assert.deepEqual(moved.events.slice(0, 2).map(event => event.type), ["network_extend", "window_shift"]);
  assert.equal(moved.scene_update.manifest.generation.indexes.at(-1), 1_000_000);
  assert.deepEqual(moved.observation.exploration.window_indexes, [999996, 999997, 999998, 999999]);
  assert.throws(() => world.step({ extend_chunks: 1 }), /extension.*index limit/i);
  assert.equal(world.step().observation.tick, 2);
});

test("manual extension stops at the loaded chunk limit without advancing on rejection", () => {
  const trial = createExplorationTrial({ allowExtension: true });
  const world = new HybridCorridorWorld();
  world.reset(trial);
  let extended;
  for (let at = trial.chunks.length; at < EXTENSION_CHUNK_LIMIT; at += 16) {
    extended = world.step({ extend_chunks: Math.min(16, EXTENSION_CHUNK_LIMIT - at) });
  }
  assert.equal(extended.scene_update.manifest.generation.indexes.length, EXTENSION_CHUNK_LIMIT);
  assert.throws(() => world.step({ extend_chunks: 1 }), /extension.*limit/i);
  const next = world.step();
  assert.equal(next.observation.scene_revision, extended.observation.scene_revision);
  assert.equal(next.observation.tick, extended.observation.tick + 1);
});

test("extension scenes precede their first revised replay frames", async t => {
  const child = spawn(process.execPath, ["research/exploration-cli.mjs", "--extend", "0:2", "--stream"], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = Buffer.alloc(0);
  child.stderr.on("data", data => { stderr = Buffer.concat([stderr, data]); });
  const completed = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const seen = [];
  for await (const line of createInterface({ input: child.stdout })) {
    if (seen.length < 4) seen.push(JSON.parse(line));
  }
  assert.equal(await completed, 0, stderr.toString());
  assert.deepEqual(seen.map(row => [row.type, row.scene_revision ?? row.observation?.scene_revision ?? 0]),
    [["scene", 0], ["frame", 0], ["scene", 1], ["frame", 1]]);
  assert.equal(seen[3].observation.tick, 1);
  assert.equal(seen[3].scene_update, undefined);
});
