import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { createCrosswalkWeatherScenario } from "./corridor-weather-experiment.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";

async function testDirectory(t) {
  const root = await mkdtemp(join(process.cwd(), ".junction-generated-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 }));
  return root;
}

function trace(scenario) {
  const world = new CorridorWorld();
  const hash = createHash("sha256");
  hash.update(JSON.stringify(world.reset(scenario)));
  let result;
  do {
    result = world.step();
    hash.update(JSON.stringify(result));
  } while (!result.done);
  return hash.digest("hex");
}

async function snapshots(directory) {
  return Promise.all((await readdir(directory)).sort().map(async name => [name, await readFile(join(directory, name), "utf8")]));
}

test("writes identical portable packages and replays every step through the existing loader", async t => {
  const root = await testDirectory(t);
  const scenario = createCrosswalkWeatherScenario({ fog: true });
  const first = await writeCorridorPackage(scenario, join(root, "first"));
  const second = await writeCorridorPackage(scenario, join(root, "second"));
  assert.equal(first, join(root, "first", "manifest.json"));
  assert.equal(second, join(root, "second", "manifest.json"));
  assert.deepEqual(await snapshots(join(root, "first")), await snapshots(join(root, "second")));
  assert.equal(trace(await loadCorridorScenario(first)), trace(scenario));
  assert.equal(scenario.manifest.map, undefined);
});

test("a bad package leaves no output and multiple writers cannot claim the same directory", async t => {
  const root = await testDirectory(t);
  const scenario = createCrosswalkWeatherScenario();
  const output = join(root, "scene");
  await assert.rejects(writeCorridorPackage({ ...scenario, arrivals: [{ id: "bad" }] }, output), /arrival/i);
  assert.deepEqual(await readdir(root), []);

  const attempts = await Promise.allSettled([writeCorridorPackage(scenario, output), writeCorridorPackage(scenario, output)]);
  assert.equal(attempts.filter(attempt => attempt.status === "fulfilled").length, 1);
  assert.match(attempts.find(attempt => attempt.status === "rejected").reason.message, /already exists/i);
  const original = await snapshots(output);
  await assert.rejects(writeCorridorPackage(createCrosswalkWeatherScenario({ fog: true }), output), /already exists/i);
  assert.deepEqual(await snapshots(output), original);
});

test("the generator CLI freezes its parameters and rejects invalid requests before writing", async t => {
  const root = await testDirectory(t);
  const run = args => spawnSync(process.execPath, ["research/generate-scenario-cli.mjs", ...args], { encoding: "utf8" });
  const output = join(root, "weather");
  const invalid = run(["crosswalk-weather", output, "--seed", "9007199254740992"]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /seed/i);
  assert.deepEqual(await readdir(root), []);

  const generated = run(["crosswalk-weather", output, "--seed", "42", "--variant", "3"]);
  assert.equal(generated.status, 0, generated.stderr);
  const manifest = await loadCorridorScenario(generated.stdout.trim());
  assert.equal(manifest.manifest.generation.seed, 42);
  assert.equal(manifest.manifest.generation.variant, 3);
  assert.equal(manifest.manifest.generation.family, "crosswalk-weather");
  assert(manifest.pedestrians.length > 0);

  const repeated = run(["crosswalk-weather", join(root, "repeat"), "--seed", "42", "--variant", "3"]);
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.deepEqual(await snapshots(output), await snapshots(join(root, "repeat")));
});
