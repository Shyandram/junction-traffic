import assert from "node:assert/strict";
import test from "node:test";

import { EventTimeline } from "./event-timeline.js";

test("rows made before the scene's names were known are said again once they are", () => {
  const caption = { textContent: "休旅車 路口" };
  const event = { detail: "site-trip-1 priority:5", label: "路口通過" };
  let asked;
  EventTimeline.prototype.relabel.call({ entries: new Map([[event, { querySelector: () => caption }]]), plain: text => { asked = text; return "藍色休旅車 Lake Street 路口"; } });
  assert.match(asked, /site-trip-1/u);
  assert.equal(caption.textContent, "藍色休旅車 Lake Street 路口");
});

test("events are found by the words a row shows, and still by their ids", () => {
  const event = { label: "路口通過", detail: "site-trip-1 priority:5", ids: ["site-trip-1"] };
  const found = query => EventTimeline.prototype.matching.call({ plain: text => text.replace("site-trip-1", "藍色休旅車").replace("priority:5", "Lake Street 路口") }, event, query);
  assert.ok(found("lake street 休旅車"));
  assert.ok(found("路口通過 藍色"));
  assert.ok(found("site-trip-1"));
  assert.ok(!found("機車"));
});

test("the name of a kind on its button also finds its events", () => {
  const event = { label: "追撞", category: "collision", detail: "site-trip-1", ids: [] };
  assert.ok(EventTimeline.prototype.matching.call({ plain: text => text }, event, "碰撞"));
  assert.ok(!EventTimeline.prototype.matching.call({ plain: text => text }, event, "閃車"));
});

test("an event that takes a vehicle away says when, and that the picture stands just before", async () => {
  const { momentText } = await import("./event-timeline.js");
  assert.equal(momentText({ marker: "cleared", time: 37.1, raw: { type: "vehicle_cleared" } }, 37), "已於 37.10 s 移離；畫面停在移離前一刻（37.00 s）");
  assert.equal(momentText({ time: 8, raw: { type: "despawn" } }, 7.9), "已於 8.00 s 移離；畫面停在移離前一刻（7.90 s）");
  assert.equal(momentText({ time: 5, raw: { type: "signal_pass" } }, 4), "影格 4.00 s");
  assert.equal(momentText({ time: 5, raw: {} }, 5), "");
  assert.equal(momentText({ time: 66, raw: { type: "arrival_requested" } }, 71.5), "這時還進不來；畫面停在它進場時（71.50 s）");
});
