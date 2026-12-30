import assert from "node:assert/strict";
import test from "node:test";
import { readableCoordinates, runDisplayTitle, runTitle } from "./run-label.js";

test("a site picked by coordinates is named by 北緯／東經 instead of raw numbers", () => {
  assert.equal(readableCoordinates("30.04715, 31.21173"), "北緯 30.047°、東經 31.212°");
  assert.equal(readableCoordinates("-33.8688, 151.2093"), "南緯 33.869°、東經 151.209°");
  assert.equal(readableCoordinates("not coordinates"), "not coordinates");
  assert.equal(readableCoordinates("123.0, 31.0"), "123.0, 31.0", "an impossible latitude is left alone");
});

test("a run is titled without the engine's name; the start-page title adds the time", () => {
  const run = { name: "x.jsonl", title: "座標選址生成實景場景", detail: "30.04715, 31.21173", engine: "cpp", created: new Date(2026, 10, 23, 22, 14).getTime() };
  assert.equal(runTitle(run), "座標選址生成實景場景・北緯 30.047°、東經 31.212°");
  assert.equal(runDisplayTitle(run), "座標選址生成實景場景・北緯 30.047°、東經 31.212°（11/23 22:14）");
  assert.equal(runTitle({ name: "plain.jsonl" }), "plain");
  assert.equal(runDisplayTitle({ name: "plain.jsonl" }), "plain");
});

test("a saved drive is called by its place and what it is; an undescribed run by no file name", async () => {
  const { snapshotName, runDisplayTitle, runTitle } = await import("./run-label.js");
  const when = new Date(2026, 11, 25, 10, 14).getTime();
  assert.equal(runDisplayTitle({ name: "20261225-101440-manual-drive-b49b.jsonl", title: "芝加哥近郊 Oak Park", detail: "駕駛", created: when }), "芝加哥近郊 Oak Park・駕駛（12/25 10:14）");
  assert.equal(runTitle({ name: "20261225-101440-manual-drive-b49b.jsonl" }), "重播");
  assert.equal(runTitle({ name: "20261225-101440-job-3-thing.jsonl" }), "重播");
  assert.equal(runTitle({ name: "my-own-file.jsonl" }), "my-own-file");
  assert.equal(snapshotName("research/fixtures/place-london-bloomsbury/osm.json"), "倫敦 Bloomsbury");
  assert.equal(snapshotName("research/fixtures/place-a05-walk/osm.json"), "桃園春日路與民光東路（人行道版）");
  assert.match(snapshotName("studio/runs/osm/20261226-050012-51.52380_-0.12950-80m-4f0c.json"), /^下載的地圖・北緯 51\.524°、西經 0\.130°（12\/26 /u);
  assert.equal(snapshotName("studio/runs/osm/job-1a2b/osm.json"), "這次執行用的地圖");
  assert.equal(snapshotName("research/fixtures/corridor-x/osm.json"), "內建地圖（corridor-x）");
});
