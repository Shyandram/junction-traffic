// The static site's pure helpers: the recordings list, the entries it adds to the scene library, and the fetch guard.
import assert from "node:assert/strict";
import test from "node:test";

import { blockServerRequests, STATIC_REASON } from "../static-mode.js";
import { RECORDING_ID_PREFIX, isRecordingId, recordingEntry, recordingRows, sizeText } from "./static-site.js";

const ROW = { id: "pileup", title: "五車連環追撞", summary: "五輛車的連環追撞與損壞。", group: "碰撞與損壞", glyph: "crash", file: "pileup.jsonl", bytes: 1204000 };

test("static site: only well-formed recording rows are listed", () => {
  assert.deepEqual(recordingRows({ replays: [ROW] }), [ROW]);
  assert.deepEqual(recordingRows(null), []);
  assert.deepEqual(recordingRows({ replays: "no" }), []);
  // A file name that climbs out of the folder or carries a path is dropped, so a bad index cannot point the page elsewhere.
  const bad = [{ ...ROW, file: "../x.jsonl" }, { ...ROW, file: "a/b.jsonl" }, { ...ROW, file: "x.json" }, { ...ROW, file: "https://example.com/a.jsonl" }, { id: 3 }];
  assert.deepEqual(recordingRows({ replays: bad }), []);
});

test("static site: a recording becomes a library entry that says what it is", () => {
  const entry = recordingEntry(ROW);
  assert.equal(entry.id, `${RECORDING_ID_PREFIX}pileup`);
  assert.equal(entry.kind, "recording");
  assert.equal(entry.group, "碰撞與損壞");
  assert.equal(entry.glyph, "crash");
  assert.match(entry.description, /C\+\+ recording \(read-only\)/u);
  assert.ok(isRecordingId(entry.id));
  assert.ok(!isRecordingId("package-pileup"));
  assert.ok(!isRecordingId(undefined));
});

test("static site: sizes read in KB below a megabyte", () => {
  assert.equal(sizeText(500), "1 KB");
  assert.equal(sizeText(2048), "2 KB");
  assert.equal(sizeText(3 * 1048576), "3.0 MB");
});

test("static site: a request for a server path fails at once and is listed; others go through", async () => {
  const sent = [];
  const target = { location: { href: "https://host.example/studio/index.html", origin: "https://host.example" }, fetch: async input => { sent.push(String(input)); return { ok: true }; } };
  const blocked = blockServerRequests(target);
  for (const path of ["/studio-api/status", "/studio-api/map/config", "/core/state", "/core", "https://host.example/studio-api/scenarios"]) {
    await assert.rejects(target.fetch(path), error => error instanceof TypeError && error.message === STATIC_REASON, path);
  }
  assert.deepEqual(sent, [], "nothing reached the network");
  assert.equal(blocked.length, 5);
  assert.equal(target.__junctionStaticBlocked, blocked);
  // The page's own files (relative or absolute) and the recordings are not touched.
  for (const path of ["replays/index.json", "/studio/replays/a.jsonl", "https://host.example/studio/js/main.js", "https://other.example/studio-api/x"]) await target.fetch(path);
  assert.equal(sent.length, 4);
  assert.equal(blocked.length, 5);
});
