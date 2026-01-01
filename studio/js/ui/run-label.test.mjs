import assert from "node:assert/strict";
import test from "node:test";
import { readableCoordinates, runDisplayTitle, runTitle } from "./run-label.js";

test("a site picked by coordinates is named by 北緯／東經 instead of raw numbers", () => {
  assert.equal(readableCoordinates("30.04715, 31.21173"), "北緯 30.047°、東經 31.212°");
  assert.equal(readableCoordinates("-33.8688, 151.2093"), "南緯 33.869°、東經 151.209°");
  assert.equal(readableCoordinates("not coordinates"), "not coordinates");
  assert.equal(readableCoordinates("123.0, 31.0"), "123.0, 31.0", "an impossible latitude is left alone");
});

test("the run title keeps the engine tag; the start-page title drops it and adds the time", () => {
  const run = { name: "x.jsonl", title: "座標選址生成實景場景", detail: "30.04715, 31.21173", engine: "cpp", created: new Date(2026, 10, 23, 22, 14).getTime() };
  assert.equal(runTitle(run), "座標選址生成實景場景・北緯 30.047°、東經 31.212° [C++]");
  assert.equal(runDisplayTitle(run), "座標選址生成實景場景・北緯 30.047°、東經 31.212°（11/23 22:14）");
  assert.equal(runTitle({ name: "plain.jsonl" }), "plain");
  assert.equal(runDisplayTitle({ name: "plain.jsonl" }), "plain");
});
