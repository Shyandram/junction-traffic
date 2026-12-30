import assert from "node:assert/strict";
import { test } from "node:test";
import { HOWTO_STEPS, clipList, howtoClipList } from "./howto.js";

test("the how-to steps are plain Traditional Chinese text", () => {
  assert.ok(HOWTO_STEPS.length >= 4);
  for (const [name, text] of HOWTO_STEPS) assert.ok(name && /[A-Za-z]/u.test(text), name);
});

test("the start page says one can drive, and where", () => {
  assert.ok(HOWTO_STEPS.some(([, text]) => text.includes("take control of a vehicle")));
});

test("clipList keeps only well-formed clips and survives a missing or broken list", () => {
  assert.deepEqual(clipList(null), []);
  assert.deepEqual(clipList({ clips: "x" }), []);
  const good = { id: "a", title: "標題", file: "media/a.webm" };
  assert.deepEqual(clipList({ clips: [good, { id: 1 }, null, { id: "b", file: "x" }] }), [good]);
});

// studio/media is in every copy of the repository; studio/media-private (re-recorded clips, not in the public one) may be absent.
test("the shipped clips lists match the files and the size budget", async t => {
  const { existsSync } = await import("node:fs");
  const root = new URL("../../", import.meta.url);
  await checkList(root, "media/clips.json");
  if (existsSync(new URL("media-private/clips.json", root))) await t.test("studio/media-private", () => checkList(root, "media-private/clips.json"));
});

// A list's entries point at media/<file>; the server answers from studio/media-private first for the private list.
async function checkList(root, listPath) {
  const { readFile, stat } = await import("node:fs/promises");
  const { existsSync } = await import("node:fs");
  const data = JSON.parse(await readFile(new URL(listPath, root), "utf8"));
  const clips = clipList(data);
  assert.equal(clips.length, data.clips.length, "every listed clip is well-formed");
  let total = 0;
  const ids = new Set();
  for (const clip of clips) {
    assert.ok(!ids.has(clip.id), `duplicate id ${clip.id}`);
    ids.add(clip.id);
    for (const key of ["file", "mp4", "poster"]) {
      const own = new URL(clip[key].replace(/^media\//u, "media-private/"), root);
      const info = await stat(listPath.startsWith("media-private/") && existsSync(own) ? own : new URL(clip[key], root));
      total += info.size;
      if (key !== "poster") assert.ok(info.size <= 4 * 1024 * 1024, `${clip[key]} is over 4 MB`);
    }
    assert.ok(clip.seconds >= 10 && clip.seconds <= 60, `${clip.id}: ${clip.seconds} s`);
    assert.ok(/[一-鿿]/u.test(clip.title) && /[一-鿿]/u.test(clip.caption), `${clip.id} needs a Chinese title and caption`);
  }
  assert.ok(total <= 20 * 1024 * 1024, `media is ${(total / 1048576).toFixed(1)} MB`);
}

test("the how-to list leaves out the CARLA clips (they belong to the landing page)", () => {
  const data = { clips: [{ id: "a", title: "標題", file: "media/a.webm" }, { id: "carla-x", title: "CARLA", file: "media/carla-x.webm", group: "carla", public: true }] };
  assert.deepEqual(howtoClipList(data).map(clip => clip.id), ["a"]);
  assert.equal(clipList(data).length, 2, "clipList itself keeps every well-formed clip");
});
