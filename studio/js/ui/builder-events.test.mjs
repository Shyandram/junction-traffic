import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { compileScenario, writePackage } from "../../builder/compile.mjs";
import { runCore } from "../../builder/run-core.mjs";
import { addScriptRow, placeEgo } from "./builder-ego.js";
import { addEvent, moveEvent, removeEvent, resizeTimelineItem, setEvent, setWeather, shiftTimelineItem, timelineItems, weatherOf } from "./builder-events.js";
import { locateLane } from "./builder-lanes.js";

const haveCore = Boolean(process.env.JUNCTION_CORE_CLI && existsSync(process.env.JUNCTION_CORE_CLI));
const base = () => {
  const doc = JSON.parse(readFileSync(new URL("../../builder/fixtures/crossing.scenario.json", import.meta.url), "utf8"));
  doc.run.duration_s = 60;
  return doc;
};
const lane = (doc, x, y) => locateLane(doc, [x, y], { scale: 4 });
const compiled = doc => { const result = compileScenario(doc); assert.ok(result.ok, JSON.stringify(result.report.issues.filter(i => i.level === "block"))); return result; };

async function runOnCore(doc) {
  const scratch = mkdtempSync(join(tmpdir(), "ui4-events-"));
  try {
    const result = compiled(doc);
    writePackage(join(scratch, "package"), result.files);
    const run = await runCore({ packageDir: join(scratch, "package"), replayPath: join(scratch, "replay.jsonl") });
    assert.equal(run.ok, true, run.error);
    const frames = readFileSync(join(scratch, "replay.jsonl"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
    return { frames, types: new Set(frames.flatMap(frame => frame.events.map(event => event.type))), run };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

test("the three placeable kinds go onto the file at the clicked spot with ids and default times", () => {
  let doc = base();
  const spot = lane(doc, 60, -1.6); // east road? fixture roads run from the centre c; this is the lane under (60, -1.6)
  assert.ok(spot, "the click is on a lane");
  const b = addEvent(doc, "breakdown", spot);
  assert.equal(b.ok, true);
  doc = b.doc;
  assert.equal(b.id, "breakdown-1");
  assert.deepEqual(doc.events[0], { id: "breakdown-1", kind: "breakdown", road: spot.road, direction: spot.direction, lane_index: spot.lane_index, s_m: doc.events[0].s_m, from_s: 0 });
  doc = addEvent(doc, "closure", lane(doc, 0, 60)).doc;
  assert.equal(doc.events[1].until_s, 60, "a closure lasts to the end of the run until edited");
  doc = addEvent(doc, "pedestrian", { road: spot.road, s_m: 40 }).doc;
  assert.deepEqual(doc.events[2], { id: "ped-1", kind: "pedestrian", road: spot.road, s_m: 40, from_s: 0 });
  assert.equal(addEvent(doc, "weather", spot).ok, false, "weather is a global setting, not a placed event");
  assert.equal(addEvent(doc, "breakdown", { road: "nope" }).ok, false);
  assert.equal(compileScenario(doc).ok, true);
  const moved = moveEvent(doc, "breakdown-1", lane(doc, -60, -1.6)).doc;
  assert.notEqual(moved.events[0].road, spot.road);
  assert.equal(removeEvent(moved, "ped-1").doc.events.length, 2);
});

test("event edits are validated; a closure keeps its end", () => {
  let doc = addEvent(base(), "closure", lane(base(), 0, 60)).doc;
  assert.equal(setEvent(doc, "closure-1", { until_s: null }).ok, false);
  assert.equal(setEvent(doc, "closure-1", { from_s: 70 }).ok, false, "start after the end");
  doc = setEvent(doc, "closure-1", { from_s: 20, until_s: 40 }).doc;
  assert.deepEqual([doc.events[0].from_s, doc.events[0].until_s], [20, 40]);
  assert.equal(setEvent(doc, "closure-1", { speed_mps: 1 }).ok, false, "only a pedestrian has a walking speed");
  const ped = addEvent(doc, "pedestrian", { road: doc.roads[0].id, s_m: 30 }).doc;
  assert.equal(setEvent(ped, "ped-1", { speed_mps: 0 }).ok, false);
  assert.equal(setEvent(ped, "ped-1", { speed_mps: 1.2 }).doc.events.find(e => e.id === "ped-1").speed_mps, 1.2);
  assert.equal(setEvent(ped, "nope", { from_s: 1 }).ok, false);
});

test("weather is one global event with no default numbers; clear weather with nothing set removes it", () => {
  let doc = base();
  assert.equal(weatherOf(doc), null);
  doc = setWeather(doc, { condition: "rain" }).doc;
  assert.deepEqual(weatherOf(doc), { id: "weather", kind: "weather", condition: "rain" });
  doc = setWeather(doc, { rain_mm_h: 10, grip_scale: 0.8 }).doc;
  assert.equal(weatherOf(doc).rain_mm_h, 10);
  assert.equal(setWeather(doc, { grip_scale: 0 }).ok, false);
  assert.equal(setWeather(doc, { grip_scale: 1.5 }).ok, false);
  assert.equal(setWeather(doc, { condition: "snow" }).ok, false);
  assert.equal(compileScenario(doc).ok, true);
  doc = setWeather(doc, { condition: "clear", rain_mm_h: null, grip_scale: null }).doc;
  assert.equal(weatherOf(doc), null);
  assert.equal(doc.events.length, 0);
});

test("time table: events and ego script rows in start order; shifting keeps the span, resizing keeps one tick", () => {
  let doc = addEvent(base(), "closure", lane(base(), 0, 60)).doc;
  doc = setEvent(doc, "closure-1", { from_s: 20, until_s: 40 }).doc;
  doc = addEvent(doc, "breakdown", lane(doc, 60, -1.6)).doc;
  doc = placeEgo(doc, lane(doc, -60, -1.6)).doc;
  doc = addScriptRow(doc, { from_s: 5, until_s: 9, action: "target_speed_mps", value: 3 }).doc;
  assert.deepEqual(timelineItems(doc).map(item => [item.key, item.from_s, item.until_s]), [["event:breakdown-1", 0, null], ["script:0", 5, 9], ["event:closure-1", 20, 40]]);
  const shifted = shiftTimelineItem(doc, "event:closure-1", 7.34).doc;
  assert.deepEqual([shifted.events[0].from_s, shifted.events[0].until_s], [27.3, 47.3]);
  assert.equal(shiftTimelineItem(doc, "event:closure-1", -100).doc.events[0].from_s, 0, "stops at 0");
  assert.deepEqual(shiftTimelineItem(doc, "script:0", 2).doc.ego.script[0], { from_s: 7, until_s: 11, target_speed_mps: 3 });
  const longer = resizeTimelineItem(doc, "event:closure-1", "until", 55).doc;
  assert.equal(longer.events[0].until_s, 55);
  assert.equal(resizeTimelineItem(doc, "event:closure-1", "until", 10).doc.events[0].until_s, 20.1, "an edge cannot pass the other one");
  assert.equal(resizeTimelineItem(doc, "event:closure-1", "from", 30).doc.events[0].from_s, 30);
  assert.equal(shiftTimelineItem(doc, "event:nope", 1).ok, false);
});

// One compile-and-run case per kind the interface offers, on the real C++ core (skipped without JUNCTION_CORE_CLI).
const cases = {
  breakdown: { build: doc => {
    const added = addEvent(doc, "breakdown", lane(doc, 60, -1.6));
    return setEvent(added.doc, added.id, { from_s: 10, until_s: 50 }).doc;
  }, expect: ["vehicle_disabled", "vehicle_cleared"], agent: "breakdown-1" },
  closure: { build: doc => setEvent(addEvent(doc, "closure", lane(doc, 0, 60)).doc, "closure-1", { from_s: 20, until_s: 40 }).doc, expect: ["lane_closed", "lane_reopened"] },
  pedestrian: { build: doc => setEvent(addEvent({ ...doc, demand: { ...doc.demand, entries: [doc.demand.entries[0]] } }, "pedestrian", { road: "rw", s_m: 60 }).doc, "ped-1", { from_s: 15.5 }).doc,
    expect: ["pedestrian_requested", "despawn"], agent: "ped-1" },
  weather: { build: doc => setWeather(doc, { condition: "rain", rain_mm_h: 10, grip_scale: 0.8, visibility_m: 300 }).doc, expect: ["signal_pass"], weather: true },
};
for (const [name, spec] of Object.entries(cases)) {
  test(`the interface's ${name} event compiles and the C++ core runs it`, { skip: !haveCore && "JUNCTION_CORE_CLI is not set" }, async () => {
    const doc = spec.build(base());
    assert.ok(doc.events.length > 0, "the event is in the file");
    const { frames, types } = await runOnCore(doc);
    assert.equal(frames.length, 601);
    for (const type of spec.expect) assert.ok(types.has(type), `${name}: no ${type} event; saw ${[...types].join(", ")}`);
    if (spec.agent) assert.ok(frames.some(frame => frame.observation.agents.some(agent => agent.id === spec.agent)), `${spec.agent} appears`);
    if (spec.weather) assert.ok(frames.some(frame => frame.observation.weather?.ambient?.condition === "rain"), "the frames carry the weather");
  });
}

import { MIN_BAR_PERCENT, timelineLayout } from "./builder-events.js";
test("timeline layout: percentages of the run; open items reach the end, points stay grabbable", () => {
  const rows = timelineLayout([
    { key: "a", kind: "closure", from_s: 20, until_s: 40 },
    { key: "b", kind: "breakdown", from_s: 30, until_s: null },
    { key: "c", kind: "pedestrian", from_s: 59.9, until_s: null },
  ], 60);
  assert.ok(Math.abs(rows[0].left - 100 / 3) < 1e-9 && Math.abs(rows[0].width - 100 / 3) < 1e-9 && rows[0].open === false);
  assert.deepEqual([rows[1].left, rows[1].width, rows[1].open], [50, 50, true]);
  assert.equal(rows[2].width, MIN_BAR_PERCENT);
  assert.ok(rows[2].left + rows[2].width <= 100 + 1e-9);
});
