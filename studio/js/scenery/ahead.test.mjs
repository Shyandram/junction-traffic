import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MESH_WAIT_MS, READ_WAIT_MS, readAhead, readStep } from "./ahead.js";

const settled = () => new Promise(done => setImmediate(done));
function loader() {
  const calls = [];
  const load = (path, scene) => new Promise((done, fail) => calls.push({ path, scene, done, fail }));
  return { calls, take: readAhead(load) };
}

test("the surroundings are read once and kept until they are used", async () => {
  const { calls, take } = loader();
  assert.equal(take("a.json", "scene", "1,2").ready, false);
  assert.equal(take("a.json", "scene", "1,2").ready, false);
  await settled();
  assert.equal(calls.length, 1);
  calls[0].done("data");
  await settled();
  assert.deepEqual([take("a.json", "scene", "1,2")].map(got => [got.ready, got.data]), [[true, "data"]]);
  // Once used they are dropped: nothing is kept that could show an old scene.
  take.drop();
  assert.equal(take("a.json", "scene", "1,2").ready, false);
});

test("a failed read is handed over as an error", async () => {
  const { calls, take } = loader(), error = new Error("404");
  take("a.json", "scene", "1,2");
  await settled();
  calls[0].fail(error);
  await settled();
  const got = take("a.json", "scene", "1,2");
  assert.equal(got.ready, true);
  assert.equal(got.error, error);
});

test("another place asked for meanwhile never gets the first one's answer", async () => {
  const { calls, take } = loader();
  take("a.json", "a", "1,2");
  take("b.json", "b", "3,4");
  await settled();
  calls[0].done("A's");
  await settled();
  assert.equal(take("b.json", "b", "3,4").ready, false);
  calls[1].done("B's");
  await settled();
  assert.equal(take("b.json", "b", "3,4").data, "B's");
});

test("what was read for a scene that has been left is dropped", async () => {
  const { calls, take } = loader();
  take("a.json", "scene", "1,2");
  await settled();
  calls[0].done("old");
  await settled();
  take.drop();
  assert.equal(take("a.json", "scene", "1,2").ready, false);
});

test("frames that wait for the vehicles' meshes read the surroundings once", async () => {
  const { calls, take } = loader();
  let steps = [];
  for (let at = 0; at < 6; at++) {
    steps.push(readStep(take("a.json", "scene", "1,2"), false, at * 100));
    await settled();
    calls.at(-1).done("data");
    await settled();
  }
  assert.equal(calls.length, 1);
  assert.deepEqual(steps, Array(6).fill("wait"));
  const got = take("a.json", "scene", "1,2");
  assert.equal(readStep(got, false, 100 + MESH_WAIT_MS), "build");
  assert.equal(readStep(got, true, 700), "build");
});

test("a read that does not end leaves the roads to be shown bare, and can still be waited on", async () => {
  const { calls, take } = loader();
  const got = take("a.json", "scene", "1,2");
  assert.equal(readStep(got, true, 1000), "wait");
  assert.equal(readStep(take("a.json", "scene", "1,2"), true, 999 + READ_WAIT_MS), "wait");
  assert.equal(readStep(take("a.json", "scene", "1,2"), false, 1000 + READ_WAIT_MS), "bare");
  await settled();
  calls[0].done("late");
  assert.equal(await got.read, "late");
});

test("the page reads them before it builds the roads, and says so", () => {
  const page = readFileSync(new URL("../main.js", import.meta.url), "utf8");
  // setSource, the frame that used the read, and a scenery applied by hand.
  assert.equal(page.match(/ahead\.drop\(\)/g).length, 3);
  assert.match(page, /applyScenery\(path, coming\.read\)/);
  assert.match(page, /ahead\(app\.scenery\.pending[^\n]*\n(?:.*\n)*?.*renderer\.sceneSteps\(sample\.scene/);
  assert.match(page, /準備畫面：讀取周圍街景/);
  // The houses of the first picture are those by the car watched or driven, taken from the frame's vehicles.
  assert.match(page, /bodiesOf\(sample\.observation\)\.find\(agent => agent\.id === watched\)/);
});
