import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EXAMPLE_DESIGNS, createScenarioSource } from "./scenario-source.mjs";
import { expandDesign, targetOfDesign } from "./targets.mjs";

const demo = JSON.parse(await readFile(new URL("../builder/fixtures/crossing.scenario.json", import.meta.url), "utf8"));
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), "scenario-source-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const save = async (dir, id, scenario) => {
  await mkdir(join(dir, id), { recursive: true });
  await writeFile(join(dir, id, "scenario.json"), JSON.stringify(scenario));
};

test("the bundled crossing demo is always there, saved scenarios are listed with it", async t => {
  const dir = await folder(t);
  await save(dir, "mine", { ...demo, id: "mine", name: "mine" });
  const source = createScenarioSource({ scenariosDir: dir });
  const targets = await source.listTargets();
  assert.deepEqual(targets.map(target => [target.id, target.source]), [["mine", "saved"], ["crossing-demo", "example"]]);
  assert.ok(targets.every(target => target.kind === "user-scenario" && target.parameters.length > 10));
  assert.equal((await source.get("mine")).name, "mine");
  assert.equal((await source.get("crossing-demo")).id, "crossing-demo");
  assert.equal(await source.get("nope"), null);
  assert.equal(await source.get("../etc"), null);
});

test("a saved scenario hides the demo of the same id; one that does not validate is left out; a missing folder is fine", async t => {
  const dir = await folder(t);
  await save(dir, "crossing-demo", { ...demo, name: "my crossing" });
  await save(dir, "broken", { id: "broken", format: "junction-user-scenario-v1" });
  await save(dir, "wrong-id", { ...demo, id: "other" });
  const source = createScenarioSource({ scenariosDir: dir });
  const targets = await source.listTargets();
  assert.deepEqual(targets.map(target => [target.id, target.source]), [["crossing-demo", "saved"]]);
  assert.equal(targets[0].label, "my crossing");
  const bare = createScenarioSource({ scenariosDir: join(dir, "missing") });
  assert.deepEqual((await bare.listTargets()).map(target => target.source), ["example"]);
});

test("the demonstration design expands on the demo: two corner radii by two greens, two seeds", async () => {
  const [example] = EXAMPLE_DESIGNS;
  assert.equal(example.design.durationS, 60);
  const design = { ...example.design, scenario: demo };
  const { points, runs } = await expandDesign(design, targetOfDesign(design), { env: {} });
  assert.equal(points.length, 4);
  assert.equal(runs.length, 8);
});
