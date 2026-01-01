import assert from "node:assert/strict";
import test from "node:test";

import { AUTOSAVE_DELAY_MS, createAutosave, DRAFT_KEY, pickRestore, readDraft } from "./builder-autosave.js";

// A manual clock for timers.
function clock() {
  let time = 0, next = 1;
  const timers = new Map();
  return {
    setTimer: (fn, ms) => { const id = next++; timers.set(id, { at: time + ms, fn }); return id; },
    clearTimer: id => timers.delete(id),
    async advance(ms) {
      time += ms;
      for (const [id, timer] of [...timers]) if (timer.at <= time) { timers.delete(id); timer.fn(); }
      await new Promise(done => setImmediate(done)); // let the save promises settle
    },
    get pending() { return timers.size; },
  };
}
const memory = () => { const map = new Map(); return { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k), map }; };

test("the file is sent one second after the last edit; the draft is stored at once and removed when the server confirms", async () => {
  const time = clock(), storage = memory(), sent = [], statuses = [];
  const autosave = createAutosave({ save: async doc => { sent.push(doc); }, storage, ...time, onStatus: s => statuses.push(s) });
  autosave.schedule({ id: "a", v: 1 });
  assert.deepEqual(JSON.parse(storage.map.get(DRAFT_KEY)).doc, { id: "a", v: 1 });
  assert.equal(JSON.parse(storage.map.get(DRAFT_KEY)).saved, false);
  await time.advance(600);
  autosave.schedule({ id: "a", v: 2 });
  await time.advance(600);
  assert.equal(sent.length, 0, "the second edit restarted the delay");
  await time.advance(AUTOSAVE_DELAY_MS - 600 + 1);
  assert.deepEqual(sent, [{ id: "a", v: 2 }]);
  assert.equal(storage.map.has(DRAFT_KEY), false);
  assert.equal(autosave.status, "saved");
  assert.deepEqual(statuses, ["dirty", "saving", "saved"]);
});

test("a failed save keeps the draft and reports an error; the next edit retries", async () => {
  const time = clock(), storage = memory();
  let fail = true;
  const sent = [];
  const autosave = createAutosave({ save: async doc => { if (fail) throw new Error("offline"); sent.push(doc); }, storage, ...time });
  autosave.schedule({ id: "a", v: 1 });
  await time.advance(AUTOSAVE_DELAY_MS + 1);
  assert.equal(autosave.status, "error");
  assert.ok(storage.map.has(DRAFT_KEY));
  fail = false;
  autosave.schedule({ id: "a", v: 2 });
  await time.advance(AUTOSAVE_DELAY_MS + 1);
  assert.equal(autosave.status, "saved");
  assert.deepEqual(sent, [{ id: "a", v: 2 }]);
});

test("flush sends now, and an edit made while a save is running is sent right after it, one save at a time", async () => {
  const time = clock(), storage = memory(), sent = [];
  const releases = [];
  let running = 0, overlap = false;
  const autosave = createAutosave({ save: doc => new Promise(done => { running++; overlap ||= running > 1; sent.push(doc); releases.push(() => { running--; done(); }); }), storage, ...time });
  autosave.schedule({ v: 1 });
  const flushing = autosave.flush();
  await Promise.resolve();
  assert.deepEqual(sent, [{ v: 1 }]);
  autosave.schedule({ v: 2 });
  await time.advance(AUTOSAVE_DELAY_MS + 1);
  assert.equal(sent.length, 1, "the second save waits for the first");
  releases[0]();
  await new Promise(done => setImmediate(done));
  assert.deepEqual(sent, [{ v: 1 }, { v: 2 }]);
  releases[1]();
  assert.equal(await flushing, true);
  assert.equal(overlap, false);
  assert.equal(storage.map.has(DRAFT_KEY), false);
});

test("storage that throws does not stop saving to the server", async () => {
  const time = clock(), sent = [];
  const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
  const autosave = createAutosave({ save: async doc => { sent.push(doc); }, storage: broken, ...time });
  autosave.schedule({ v: 1 });
  await time.advance(AUTOSAVE_DELAY_MS + 1);
  assert.deepEqual(sent, [{ v: 1 }]);
  assert.equal(readDraft(broken), null);
  assert.equal(readDraft(null), null);
});

test("after a refresh the unsent draft is restored, otherwise the server's copy", () => {
  const storage = memory();
  assert.equal(readDraft(storage), null);
  storage.setItem(DRAFT_KEY, JSON.stringify({ doc: { id: "a", v: 3 }, at: 1, saved: false }));
  const draft = readDraft(storage);
  assert.deepEqual(pickRestore({ draft, saved: { id: "a", v: 1 } }), { source: "draft", doc: { id: "a", v: 3 } });
  assert.deepEqual(pickRestore({ draft: null, saved: { id: "a", v: 1 } }), { source: "server", doc: { id: "a", v: 1 } });
  assert.deepEqual(pickRestore({ draft: null, saved: null }), { source: "none", doc: null });
  storage.setItem(DRAFT_KEY, "not json");
  assert.equal(readDraft(storage), null);
  storage.setItem(DRAFT_KEY, JSON.stringify({ doc: 5, saved: false }));
  assert.equal(readDraft(storage), null);
});
