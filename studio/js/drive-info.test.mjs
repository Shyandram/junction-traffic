import assert from "node:assert/strict";
import test from "node:test";

import { NONE, changeText, driveRows, driveStrip, endText, laneChoices, visibilityBands } from "./drive-info.js";
import { PEDAL, PlaceDriveSource, openPlaceDrive } from "./sources/place-drive.js";

const value = (rows, name) => rows.find(row => row[0] === name)?.[1];

test("the panel says only what was delivered", () => {
  const empty = driveRows({ ego: {}, route: null, objects: [] });
  for (const name of ["車速", "速限", "剩餘路線", "下一條停止線", "號誌", "下一個路口", "路權", "前車", "行人穿越道", "看得到的車與物件"]) {
    assert.equal(value(empty, name), NONE, name);
  }
  assert.equal(value(empty, "前向雷達（假設規格）"), undefined);
  assert.ok(driveRows(null).every(row => row[1] === NONE));
});

test("values are in plain words, and a code nobody listed is not shown", () => {
  const rows = driveRows({ ego: { speed_mps: 15, wait_reason: "zz_new" },
    objects: [{ visible: true }, { visible: false, hidden_by: "building" }, { visible: false, hidden_by: "v7" }],
    visibility: { buildings: 12 }, range_measurements: [{ detections: [{ range_m: 23.4 }, { range_m: 8 }] }],
    route: { speed_limit_mps: 11.11, speed_limit_basis: "assumed", remaining_route_m: 212.4, stop_line: { distance_m: 0 },
      signal: { state: "red", distance_m: 30 }, leader: { gap_m: 7.25, speed_mps: 0 }, crosswalks: [{ distance_m: 12, pedestrians: [{ visible: true }, { visible: false }] }],
      lanes_beside: [{ side: "left", leader: null, follower: { gap_m: 4 } }],
      junction: { turn: "left", control: "zz_control", priority: "zz_priority", distance_m: 30, inside: false,
        traffic: [{ give_way: true, distance_m: 14 }, { give_way: false, distance_m: 3 }] } } });
  assert.equal(value(rows, "車速"), "54 km/h");
  assert.equal(rows[0][2], true, "over the limit is marked");
  assert.equal(value(rows, "速限"), "40 km/h（推定值）");
  assert.equal(value(rows, "剩餘路線"), "212 公尺");
  assert.equal(value(rows, "下一條停止線"), "0.0 公尺");
  assert.equal(value(rows, "號誌"), "紅燈，距 30 公尺");
  assert.equal(value(rows, "下一個路口"), `距 30 公尺，左轉，${NONE}`);
  assert.equal(value(rows, "路權"), NONE);
  assert.match(value(rows, "路口附近的車"), /2 輛，其中要讓的 1 輛（最近 14 公尺）/);
  assert.equal(value(rows, "前車"), "間距 7.3 公尺，0 km/h");
  assert.equal(value(rows, "左側車道"), "前方無車，後方 4.0 公尺");
  assert.equal(value(rows, "行人穿越道"), "距 12 公尺，看得到 1 人，另有 1 人被擋住");
  assert.equal(value(rows, "停等原因"), NONE);
  assert.equal(value(rows, "看得到的車與物件"), "看得到 1，看不到 2（建築擋住 1、車輛或物件擋住 1）");
  assert.equal(value(rows, "前向雷達（假設規格）"), "2 個回波，最近 8.0 公尺");
  assert.doesNotMatch(JSON.stringify(rows), /zz_/);
  assert.doesNotMatch(endText("zz_reason"), /zz_/);
});

test("the panel says whether the car gives way as the port has it, and what that rests on", () => {
  const who = (priority, basis) => value(driveRows({ objects: [], route: { junction: { priority, basis } } }), "路權");
  assert.equal(who("yields", "sign"), "你要讓（依停車或讓路標誌）");
  assert.equal(who("has", "signal"), "你不用讓（轉向讓行，不含燈色）");
  assert.equal(who("yields", "road_rank"), "你要讓（依道路等級，推定）");
  assert.equal(who("has", "core_rule"), "你不用讓（模擬的路權規則，推定）");
  assert.equal(who("unknown", "core_rule"), "沒有排先後，輪流通過");
  assert.equal(who(null, null), NONE);
  assert.equal(who("zz_new", "sign"), NONE);
});

test("a lane change is offered where there is a zone, and the panel says why not elsewhere", () => {
  const zone = { zone_id: "z1", target_lane_id: "b", source_s_m: [20, 60] };
  const obs = (route, ego = {}) => ({ ego: { lane_id: "a", s_m: 30, ...ego }, objects: [], route: { lane_change_options: [], lanes_beside: [], ...route } });
  const beside = { lane_id: "b", side: "left", zone_id: "z1", change_from_s_m: [20, 60] };
  const open = laneChoices(obs({ lane_change_options: [zone], lanes_beside: [beside] }));
  assert.equal(open.left.zone, "z1");
  assert.equal(open.right.zone, null);
  assert.equal(open.right.reason, "右邊沒有同方向的車道");
  assert.equal(laneChoices(obs({})).left.reason, "這段路同方向只有一條車道");
  assert.equal(laneChoices(obs({ junction: { inside: true }, lanes_beside: [] })).left.reason, "在路口裡不能換道");
  assert.equal(laneChoices(obs({ lanes_beside: [{ lane_id: "b", side: "left" }] })).left.reason, "這裡沒有可以換過去的虛線路段（實線，或路段太短）");
  const early = laneChoices(obs({ lane_change_options: [zone], lanes_beside: [beside] }, { s_m: 8 })).left;
  assert.deepEqual([early.zone, early.reason], [null, "再往前 12 公尺才能換"]);
  assert.equal(laneChoices(obs({ lanes_beside: [beside] }, { s_m: 70 })).left.reason, "可以換道的路段已經過了");
  assert.equal(laneChoices(null).left.zone, null);
});

test("what the core said to a lane change is told in plain words", () => {
  assert.equal(changeText({ status: "started" }), "開始換道");
  assert.equal(changeText({ status: "rejected", reason: "target_follower" }), "沒有換道：目標車道後方的車太近");
  assert.equal(changeText({ status: "rejected", reason: "target_leader" }), "沒有換道：目標車道前方的車太近");
  assert.equal(changeText({ status: "rejected", reason: "zz_new" }), "沒有換道：現在換不過去");
  assert.equal(changeText(null), null);
});

test("closing the page while the car is being made ready closes the drive", async () => {
  const sent = [], listeners = new Set();
  const added = globalThis.addEventListener, removed = globalThis.removeEventListener;
  globalThis.addEventListener = (type, fn) => type === "pagehide" && listeners.add(fn);
  globalThis.removeEventListener = (type, fn) => type === "pagehide" && listeners.delete(fn);
  try {
    let fail = false;
    const fetchFn = async (path, options = {}) => {
      sent.push([options.method, path, options.keepalive]);
      if (path.includes("/jobs/")) {
        for (const fn of listeners) fn();
        if (fail) return { ok: false, status: 500, json: async () => ({ error: "x" }) };
        return { ok: true, json: async () => ({ status: "failed", error: "y" }) };
      }
      return { ok: true, json: async () => ({ jobId: "j1" }) };
    };
    for (fail of [false, true]) {
      sent.length = 0;
      await assert.rejects(openPlaceDrive({ run: "a.jsonl" }, { fetchFn }));
      assert.ok(sent.some(([method, path, keepalive]) => method === "DELETE" && path.endsWith("/j1") && keepalive), "on pagehide");
      assert.equal(listeners.size, 0, "the listener is taken off again");
      if (fail) assert.ok(sent.filter(([method]) => method === "DELETE").length >= 2, "and when asking about the job fails");
    }
  } finally {
    globalThis.addEventListener = added;
    globalThis.removeEventListener = removed;
  }
});

test("a drive that is lost keeps its picture and says why", async () => {
  for (const status of [404, 500]) {
    const fetchFn = async () => ({ ok: false, status, json: async () => ({ error: `找不到這趟駕駛 ${status}` }) });
    const source = new PlaceDriveSource({ id: "abc", scene: { manifest: { step_ns: 1e8 }, map: {} },
      frame: { observation: { tick: 1, time_ns: 1e8, agents: [] } }, obs: { ego: {} } }, { run: "a.jsonl", osm: null }, { fetchFn });
    await source.request();
    assert.equal(source.status, "error");
    assert.match(source.lost, new RegExp(String(status)));
    assert.ok(source.sample(), "the last frame stays");
    source.dispose();
  }
});

test("hidden objects get the dashed ring", () => {
  const bands = visibilityBands({ objects: [{ visible: true, position_m: [0, 0, 0] }, { visible: false, position_m: [5, 0, 0] }, { position_m: [9, 0, 0] }] });
  assert.equal(bands.length, 2);
  assert.equal(bands[0].dash, undefined);
  assert.ok(bands[1].dash);
});

// A source over a fake server: one frame per step. `everyMs` is the time between two drawn frames; `answerEvery` how many of
// those frames a step takes.
function driven({ everyMs = 16, answerEvery = 0, end = null } = {}) {
  const sent = [], waiting = [];
  let tick = 100, clock = 0, frames = 0;
  const frame = () => ({ observation: { tick, time_ns: tick * 1e8, agents: [] } });
  const fetchFn = async (path, options = {}) => {
    sent.push({ path, method: options.method, body: options.body && JSON.parse(options.body) });
    if (path.endsWith("/step")) {
      tick++;
      if (answerEvery) await new Promise(resolve => waiting.push(resolve));
    }
    return { ok: true, json: async () => (path.endsWith("/step") ? { frame: frame(), obs: { ego: { speed_mps: 8 } }, end }
      : { name: "d.jsonl", closed: true }) };
  };
  const source = new PlaceDriveSource({ id: "abc", scene: { manifest: { step_ns: 1e8 }, map: {} }, frame: frame(), obs: { ego: { speed_mps: 8 } } },
    { run: "a.jsonl", osm: null }, { fetchFn, now: () => clock });
  // One drawn frame.
  const draw = async () => {
    clock += everyMs;
    if (answerEvery && ++frames % answerEvery === 0) waiting.shift()?.();
    source.advance(Math.min(0.1, everyMs / 1000));
    for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));
  };
  return { source, sent, draw };
}

test("the core drives until the person does; pedals and targets become controls; handing back returns it", async () => {
  const { source, sent, draw } = driven({ answerEvery: 1000 });
  assert.equal(source.control.mode, "auto");
  source.press("brake");
  assert.deepEqual(source.control, { mode: "pedal", accel_mps2: PEDAL.brake });
  source.release("accelerate");
  assert.equal(source.control.mode, "pedal", "another pedal's release changes nothing");
  source.release("brake");
  assert.deepEqual(source.control, { mode: "target", speed_mps: 8 });
  source.nudge(5);
  assert.equal(Math.round(source.control.speed_mps * 3.6), 35);
  source.setTarget(999);
  assert.ok(source.control.speed_mps <= 33.4);
  source.setTarget(-1);
  assert.equal(source.control.speed_mps, 0);
  source.handBack();
  source.play();
  await draw();
  await draw();
  assert.equal(sent.filter(row => row.path.endsWith("/step")).length, 1, "one request on the way at a time");
  assert.deepEqual(sent[0].body, { control: { mode: "auto" } });
  source.press("accelerate");
  source.pause();
  assert.equal(source.control.mode, "target", "a pause lets the pedal go");
  source.dispose();
  assert.equal(sent.at(-1).method, "DELETE");
});

test("a screen that draws five times a second still runs at real time", async () => {
  const { source, draw } = driven({ everyMs: 200 });
  source.play();
  const from = source.simTime;
  for (let i = 0; i < 25; i++) await draw();
  assert.ok(source.simTime - from > 4.5, `${source.simTime - from} s in 5 s`);
  assert.equal(source.behind, false);
  source.dispose();
});

test("a slow run slows the clock, skips nothing and says so", async () => {
  const { source, sent, draw } = driven({ everyMs: 100, answerEvery: 3 });
  source.play();
  const from = source.simTime;
  for (let i = 0; i < 60; i++) await draw();
  assert.ok(source.behind, String(source.ratio));
  const asked = sent.filter(row => row.path.endsWith("/step")).length;
  assert.ok(source.simTime - from <= asked * 0.1 + 1e-9 && asked < 30, `${source.simTime - from} s of ${asked} ticks`);
  source.dispose();
});

test("the end of a drive stops the clock and takes no more steps", async () => {
  const { source, sent, draw } = driven({ everyMs: 100, end: { reason: "ego_collision" } });
  source.play();
  for (let i = 0; i < 6; i++) await draw();
  assert.equal(source.status, "done");
  assert.equal(source.end, "ego_collision");
  assert.equal(sent.filter(row => row.path.endsWith("/step")).length, 1);
  assert.equal(await source.save(), "d.jsonl");
  source.dispose();
});

test("the static export has no way to start a drive: it needs the server", async () => {
  const { readFile } = await import("node:fs/promises");
  const main = await readFile(new URL("./main.js", import.meta.url), "utf8");
  assert.match(main, /driveUi = staticSite \? null : createDriveUi\(/u);
  assert.equal(main.match(/createDriveUi\(/gu).length, 1);
  const ui = await readFile(new URL("./ui/drive-ui.js", import.meta.url), "utf8");
  assert.match(ui, /driveEntry/u);
  assert.doesNotMatch(await readFile(new URL("../index.html", import.meta.url), "utf8"), /driveEntry|drivePanel/u);
});

test("a lane change is asked once, and the offset is held until it is put back", async () => {
  const { source, sent, draw } = driven({ everyMs: 100 });
  source.play();
  source.changeLane("z1");
  source.nudgeOffset(0.25);
  source.nudgeOffset(0.25);
  await draw();
  await draw();
  await draw();
  const steps = sent.filter(row => row.path.endsWith("/step")).map(row => row.body.control);
  assert.deepEqual(steps[0], { mode: "auto", offset_m: 0.5, lane_change: "z1" });
  assert.deepEqual(steps[1], { mode: "auto", offset_m: 0.5 });
  for (let i = 0; i < 20; i++) source.nudgeOffset(0.25);
  assert.equal(source.offset, 1.5);
  source.handBack();
  assert.equal(source.offset, 0);
  source.dispose();
});

test("two lanes on one side are two different rows, the nearer one first", () => {
  const rows = driveRows({ ego: {}, route: { lanes_beside: [{ side: "left", leader: { gap_m: 55 } }, { side: "right" }, { side: "left", leader: { gap_m: 1.2 } }] } });
  assert.deepEqual(rows.filter(row => /側.*車道$/.test(row[0]) && !row[0].startsWith("換")).map(row => row[0]), ["左側車道", "右側車道", "左側第 2 車道"]);
});

test("the one-line strip says speed, limit, the light with its distance, and the one most pressing warning", () => {
  const route = { speed_limit_mps: 11.11, signal: { state: "red", distance_m: 103.2 } };
  assert.deepEqual(driveStrip({ ego: { speed_mps: 7.5 }, route }), { speed: "27", limit: "40", unit: "km/h", light: "紅燈 103 公尺", state: "red", warning: null });
  assert.deepEqual(driveStrip(null), { speed: "—", limit: "—", unit: "km/h", light: null, state: null, warning: null });
  const warn = (ego, more) => driveStrip({ ego: { speed_mps: 20, ...ego }, route }, more).warning;
  assert.equal(warn({ off_road: { beyond_edge_m: 1 }, on_route: false }, { violation: "闖紅燈" }), "開出路面");
  assert.equal(warn({ off_road: { beyond_edge_m: 0 }, on_route: false }, { violation: "闖紅燈" }), "偏離路線");
  assert.equal(warn({}, { violation: "闖紅燈", behind: true }), "闖紅燈");
  assert.equal(warn({}, { behind: true }), "超速");
  assert.equal(warn({ speed_mps: 5 }, { behind: true }), "模擬偏慢");
});

test("what the port says is not there reads as none, not as missing data", () => {
  const rows = driveRows({ ego: { speed_mps: 0 }, route: { leader: null, stop_line: null, signal: null, junction: null, crosswalks: null } });
  const value = name => rows.find(row => row[0] === name)?.[1];
  assert.equal(value("前車"), "前方沒有車");
  assert.equal(value("下一條停止線"), "前面沒有");
  assert.equal(value("號誌"), "前面沒有");
  assert.equal(value("下一個路口"), "前面沒有");
  assert.equal(value("路權"), undefined, "no junction ahead, no right of way to speak of");
  assert.equal(value("行人穿越道"), "這趟沒有模擬行人");
});

test("a drive that has not started says what starts it", () => {
  assert.equal(driveStrip({ ego: { speed_mps: 0 }, route: {} }, { waiting: true }).warning, "按 ▶ 開始");
});

test("a change is offered only when the core says it would take it, else in the core's words", () => {
  const zone = { zone_id: "z", target_lane_id: "b", source_s_m: [10, 60] };
  const obs = option => ({ ego: { lane_id: "a", s_m: 30 }, route: { lanes_beside: [{ lane_id: "b", side: "left", zone_id: "z" }], lane_change_options: [{ ...zone, ...option }] } });
  assert.equal(laneChoices(obs({ accepted: true })).left.zone, "z");
  const early = laneChoices(obs({ accepted: false, refusal: "outside_maneuver_window" })).left;
  assert.equal(early.zone, null);
  assert.equal(early.reason, "還沒到虛線");
  assert.equal(laneChoices(obs({ accepted: false, refusal: "target_follower" })).left.reason, "目標車道後方的車太近");
  assert.equal(laneChoices(obs({ accepted: false, refusal: "no_room_left" })).left.reason, "剩下的虛線不夠換完");
  assert.equal(laneChoices(obs({ accepted: false, refusal: "lateral_target" })).left.reason, "車在車道裡偏一邊，先按「置中」");
});

test("a car farther ahead than the port calls around is no car ahead, with that distance", () => {
  const value = route => driveRows({ ego: {}, route }).find(([name]) => name === "前車")[1];
  assert.equal(value({ around_m: 100, leader: { gap_m: 240, speed_mps: 5 } }), "前方沒有車（100 公尺內）");
  assert.match(value({ around_m: 100, leader: { gap_m: 80, speed_mps: 5 } }), /^間距 80 公尺/u);
});

test("a wait is said with whom it is for", () => {
  const said = waiting => driveRows({ ego: { wait_reason: waiting.reason }, route: { waiting_for: waiting }, objects: [] })
    .find(([name]) => name === "停等原因")[1];
  assert.equal(said({ reason: "queue", vehicle_id: "site-trip-3" }), "Following (waiting for site-trip-3)");
  assert.equal(said({ reason: "yield", unseen_vehicle: true }), "Yield (waiting for an unseen vehicle)");
  assert.equal(said({ reason: "signal", light: "red", movement_id: "m" }), "Signal (red)");
});
