import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./exploration-cli.mjs", import.meta.url));

async function scratch(t) {
  const directory = await mkdtemp(join(tmpdir(), "junction-exploration-checkpoint-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function run(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  assert.ifError(result.error);
  return result;
}

function requireSuccess(result) {
  assert.equal(result.status, 0, result.stderr);
}

async function stream(args, onLine) {
  const child = spawn(process.execPath, [cli, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  const completion = new Promise((resolve, reject) => {
    child.once("close", resolve);
    child.once("error", reject);
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  try {
    for await (const line of createInterface({ input: child.stdout })) onLine(line);
    assert.equal(await completion, 0, stderr);
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

test("a checkpoint resumes at its scene revision and continues the original JSONL run", async t => {
  const path = join(await scratch(t), "midpoint.json");
  const settings = ["--extend", "0:2", "--extend", "20:1"];
  requireSuccess(run(...settings, "--checkpoint", path, "--at", "4"));

  const uninterrupted = createHash("sha256");
  let expectedScene;
  let expectedObservation;
  await stream([...settings, "--stream"], line => {
    const row = JSON.parse(line);
    if (row.type === "scene" && row.scene_revision === 1) expectedScene = row;
    if (row.observation?.tick === 4) expectedObservation = row.observation;
    else if (expectedObservation) uninterrupted.update(line).update("\n");
  });

  const resumed = createHash("sha256");
  let count = 0;
  await stream(["--resume", path], line => {
    count++;
    if (count === 1) {
      const scene = JSON.parse(line);
      assert.equal(scene.type, "scene");
      assert.equal(scene.scene_revision, 1);
      assert.deepEqual(scene.map, expectedScene.map);
      assert.deepEqual(scene.manifest, expectedScene.manifest);
    } else if (count === 2) {
      const frame = JSON.parse(line);
      assert.equal(frame.type, "frame");
      assert.deepEqual(frame.observation, expectedObservation);
    } else resumed.update(line).update("\n");
  });
  assert(count > 2);
  assert.equal(resumed.digest("hex"), uninterrupted.digest("hex"));
});

test("the actions file branches a restored world and can produce another checkpoint", async t => {
  const directory = await scratch(t);
  const path = join(directory, "start.json");
  const branch = join(directory, "branch.json");
  const actions = join(directory, "actions.json");
  await writeFile(actions, JSON.stringify([{ tick: 4, extend_chunks: 2, window_index: 2 }, { tick: 5, window_index: 1 }]));
  requireSuccess(run("--allow-extension", "--actions", actions, "--checkpoint", path, "--at", "4"));

  const firstRecords = [];
  await stream(["--resume", path, "--actions", actions], line => {
    if (firstRecords.length < 5) firstRecords.push(JSON.parse(line));
  });
  assert.deepEqual(firstRecords.map(row => row.type), ["scene", "frame", "scene", "frame", "frame"]);
  assert.equal(firstRecords[1].observation.tick, 4);
  assert.equal(firstRecords[2].manifest.generation.indexes.at(-1), 7);
  assert.equal(firstRecords[3].observation.tick, 5);
  assert.deepEqual(firstRecords[3].events.slice(0, 2).map(event => [event.type, event.decision_tick]),
    [["network_extend", 4], ["window_shift", 4]]);
  assert.deepEqual(firstRecords[3].observation.exploration.window_indexes, [2, 3, 4, 5]);
  assert.deepEqual(firstRecords[4].observation.exploration.window_indexes, [1, 2, 3, 4]);

  requireSuccess(run("--resume", path, "--actions", actions, "--checkpoint", branch, "--at", "5"));
  const branchedRecords = [];
  await stream(["--resume", branch], line => {
    if (branchedRecords.length < 3) branchedRecords.push(JSON.parse(line));
  });
  assert.equal(branchedRecords[0].scene_revision, 1);
  assert.deepEqual(branchedRecords[0].map, firstRecords[2].map);
  assert.deepEqual(branchedRecords[1].observation, firstRecords[3].observation);
  assert.equal(branchedRecords[2].observation.tick, 6);
  assert.deepEqual(branchedRecords[2].observation.exploration.window_indexes, [2, 3, 4, 5]);
});

test("terminal checkpoints resume on a single finished frame", async t => {
  const path = join(await scratch(t), "terminal.json");
  requireSuccess(run("--chunks", "3", "--micro-from=-4", "--micro-chunks", "1", "--checkpoint", path, "--at", "12000"));
  const result = run("--resume", path);
  requireSuccess(result);
  const rows = result.stdout.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(rows.map(row => row.type), ["scene", "frame"]);
  assert.equal(rows[1].observation.tick, 12_000);
  assert.equal(rows[1].done, true);
  assert.equal(rows[1].end_reason, "duration_reached");
});

test("checkpoint CLI rejects invalid combinations, action rows, read errors and overwrites", async t => {
  const directory = await scratch(t);
  const path = join(directory, "start.json");
  const actions = join(directory, "actions.json");
  const target = join(directory, "unwritten.json");
  requireSuccess(run("--checkpoint", path, "--at", "4"));
  const original = await readFile(path, "utf8");

  const conflicting = [
    ["--checkpoint", target],
    ["--at", "4"],
    ["--stream", "--checkpoint", target, "--at", "4"],
    ["--stream", "--actions", actions],
    ["--resume", path, "--seed", "47"],
    ["--resume", path, "--export-full", target],
    ["--resume", path, "--checkpoint", target, "--at", "3"],
    ["--checkpoint", target, "--at", "12001"],
  ];
  for (const args of conflicting) {
    const result = run(...args);
    assert.equal(result.status, 1, args.join(" "));
    assert.equal(result.stdout, "");
  }

  const badRows = [
    [[{ tick: 3, window_index: 0 }], /tick.*3.*before/i],
    [[{ tick: 4, window_index: 0 }, { tick: 4, window_index: 1 }], /increas/i],
    [[{ tick: 12_000, window_index: 0 }], /tick.*12000/i],
    [[{ tick: 4, window_index: 0, invented: true }], /action/i],
    [[{ tick: 4 }], /action/i],
    [[{ tick: 4, extend_chunks: "2" }], /extend_chunks/i],
    [[{ tick: 4, extend_chunks: 0 }], /extend_chunks/i],
  ];
  for (const [payload, expected] of badRows) {
    await writeFile(actions, JSON.stringify(payload));
    const result = run("--resume", path, "--actions", actions);
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
    assert.equal(result.stdout, "");
  }

  await writeFile(actions, JSON.stringify([{ tick: 4, window_index: -5 }]));
  const invalidStep = run("--resume", path, "--actions", actions, "--checkpoint", target, "--at", "5");
  assert.equal(invalidStep.status, 1);
  assert.match(invalidStep.stderr, /microscopic window/i);
  await assert.rejects(readFile(target), { code: "ENOENT" });

  await writeFile(actions, "[incomplete");
  const invalidJson = run("--resume", path, "--actions", actions);
  assert.equal(invalidJson.status, 1);
  assert.match(invalidJson.stderr, /actions.*JSON/i);
  const invalidCheckpoint = run("--resume", actions);
  assert.equal(invalidCheckpoint.status, 1);
  assert.match(invalidCheckpoint.stderr, /checkpoint.*JSON/i);

  const overwrite = run("--checkpoint", path, "--at", "0");
  assert.equal(overwrite.status, 1);
  assert.match(overwrite.stderr, /already exists/i);
  assert.equal(await readFile(path, "utf8"), original);
  assert.deepEqual((await readdir(directory)).sort(), ["actions.json", "start.json"]);
});
