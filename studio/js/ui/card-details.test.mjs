import assert from "node:assert/strict";
import test from "node:test";

import { splitDetails } from "./card-details.js";

test("raw map ids go under 詳細資料; a lane is said by its name, the id of the own car never as ego", () => {
  const content = { title: "小客車 ego", rows: [["編號", "ego"], ["車道", "osm:1:0:0:forward:0"], ["動線", "osm:1:0:0:forward:0>osm:2:0:0:forward:0"], ["速度", "3 km/h"]],
    footnotes: ["第 1 車道最靠路緣。車道編號 osm:1:0:0:forward:0", "普通附註"] };
  const out = splitDetails(content, id => (id === "osm:1:0:0:forward:0" ? "Lake Street 往東" : null));
  assert.equal(out.title, "小客車 你的車");
  assert.deepEqual(out.rows, [["編號", "你的車"], ["車道", "Lake Street 往東"], ["速度", "3 km/h"]]);
  assert.deepEqual(out.details, [["代號", "ego"], ["車道", "osm:1:0:0:forward:0"], ["動線", "osm:1:0:0:forward:0>osm:2:0:0:forward:0"],
    ["附註", "第 1 車道最靠路緣。車道編號 osm:1:0:0:forward:0"]]);
  assert.deepEqual(out.footnotes, ["普通附註"]);
  assert.doesNotMatch(JSON.stringify([out.title, out.rows, out.footnotes]), /osm:|\bego\b/u);
});

test("on a narrow screen the card shows speed, state and why it waits; the rest is under 詳細資料", async () => {
  const { glance } = await import("./card-details.js");
  const content = { rows: [["種類", "轎車"], ["狀態", "停等"], ["速度", "0 mph"], ["車道", "Lake Street 東向 第 1 車道"], ["等待原因", "跟車"], ["尺寸", "4.6 m"]], details: [["位置", "1, 2"]] };
  const small = glance(content);
  assert.deepEqual(small.rows.map(row => row[0]), ["速度", "狀態", "等待原因"]);
  assert.deepEqual(small.details.map(row => row[0]), ["種類", "車道", "尺寸", "位置"]);
  const signal = { rows: [["燈號", "紅"], ["剩餘", "3 s"]], details: [] };
  assert.equal(glance(signal), signal, "a card without a speed is left as it is");
});

test("the own car's id stays under the details, for looking up", () => {
  const out = splitDetails({ title: "小客車 ego", rows: [["編號", "ego"]] });
  assert.deepEqual(out.rows, [["編號", "你的車"]]);
  assert.deepEqual(out.details, [["代號", "ego"]]);
});

test("詳細資料 says roads by name, the id on hover, and nothing twice", async () => {
  const { tidy } = await import("./card-details.js");
  const words = text => (text === "osm:9:forward:0>osm:8:forward:0" ? "Lake Street 左轉" : text);
  const lane = id => (id === "osm:1:forward:0" ? "Lake Street 往東" : null);
  const details = [["車道", "Lake Street 往東"], ["車道", "osm:1:forward:0"], ["動線", "osm:9:forward:0>osm:8:forward:0"],
    ["編號", "site-trip-1"], ["位置", "1.0, 2.0, 0.0"], ["編號", "site-trip-1"]];
  assert.deepEqual(tidy(details, words, lane), [["車道", "Lake Street 往東", "osm:1:forward:0"],
    ["動線", "Lake Street 左轉", "osm:9:forward:0>osm:8:forward:0"], ["編號", "site-trip-1"], ["位置", "1.0, 2.0, 0.0"]]);
});
