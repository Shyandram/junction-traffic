// v0.8: the live-settings face of CoreSandboxSource against a fake fetch (no core needed).
import assert from "node:assert/strict";
import test from "node:test";

import { CoreSandboxSource, kindsLabel } from "./core-sandbox.js";
import { controlMarkGroups } from "../ui/timeline-markers.js";

const SCENE = { type: "scene", protocol_version: 1, manifest: { step_ns: 100000000 }, map: { topology_version: "connected-3d-v1", lanes: [] } };
const frameAt = tick => ({ type: "frame", done: false, events: [], observation: { tick, time_ns: tick * 1e8, signals: {}, closed_lane_ids: [], agents: [] } });
const LIVE = { live_keys: ["demandScale", "weather"], restart_keys: { seed: "只在開始時用一次" }, disabled_tools: { connect: "不能中途改變車道連接" },
  settings: { demandScale: 1, weather: "clear" }, rules_info: { version: 0, junctions: [], lanes: [], rules: {} } };

function fake({ live = LIVE, controlsReply = null } = {}) {
  const calls = [];
  let tick = 0;
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const fetchFn = async (url, init = {}) => {
    const path = String(url).replace("/studio-api/core-sandbox", "");
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method: init.method ?? "GET", path, body });
    if (path === "/open") return reply(200, { id: "0".repeat(16), scene: SCENE, frame: frameAt(0), unmapped: [], ...(live ? { live, controls: [{ tick: 4, kinds: ["weather"] }] } : {}) });
    if (path.endsWith("/controls")) return controlsReply ? reply(controlsReply.status, controlsReply.body) : reply(200, { queued: true, id: 1, label: "車流", kinds: ["demand"], rejected: [], settings: { demandScale: body.settings?.demandScale ?? 1 }, rules_info: { version: 1, junctions: [], lanes: [], rules: {} } });
    if (path.endsWith("/step")) {
      const frames = Array.from({ length: body.ticks }, () => frameAt(++tick));
      return reply(200, { frames, events: [], done: false, ...(calls.filter(call => call.path.endsWith("/controls")).length && tick <= 10 ? { applied: [{ id: 1, tick: 3, label: "車流", kinds: ["demand"] }] } : {}) });
    }
    return reply(200, {});
  };
  return { calls, fetchFn };
}
const open = async options => new CoreSandboxSource("junction", { seed: 7, demandScale: 1 }, { fetchFn: fake(options).fetchFn, ...options?.source }).open();

test("v08 live a session with live controls reports settings as live and keeps the server's lists", async () => {
  const source = await open();
  assert.equal(source.capabilities.settings, "live");
  assert.deepEqual(source.liveKeys, ["demandScale", "weather"]);
  assert.deepEqual(source.restartKeys, { seed: "只在開始時用一次" });
  assert.deepEqual(Object.keys(source.disabledTools), ["connect"]);
  assert.equal(source.rulesInfo.version, 0);
  assert.deepEqual(source.controlMarks, [{ time: 0.4, label: "天氣", restored: true }]);
  source.dispose();
});

test("v08 live setLive, applyRules and clearTraffic post to the controls route and report back", async () => {
  const server = fake();
  const source = await new CoreSandboxSource("junction", { seed: 7 }, { fetchFn: server.fetchFn }).open();
  let pushed = null;
  source.onRules = info => { pushed = info; };
  await source.setLive({ demandScale: 2 });
  await source.applyRules({ lanes: { a: { speed_mps: 5 } } });
  await source.replaceRules({});
  await source.clearTraffic();
  const posts = server.calls.filter(call => call.path.endsWith("/controls"));
  assert.deepEqual(posts.map(call => call.body), [{ settings: { demandScale: 2 } }, { rules: { lanes: { a: { speed_mps: 5 } } } }, { replaceRules: {} }, { clearTraffic: true }]);
  assert.equal(source.settings.demandScale, 1);
  assert.equal(source.rulesInfo.version, 1);
  assert.equal(pushed.version, 1);
  assert.match(source.notice, /已送出「車流」/u);
  assert.equal(source.message, "");
  source.dispose();
});

test("v08 live a paused run steps one tick so the change is taken, and the step reply puts a mark on the timeline", async () => {
  const server = fake();
  const source = await new CoreSandboxSource("junction", { seed: 7 }, { fetchFn: server.fetchFn }).open();
  assert.equal(source.status, "paused");
  await source.setLive({ demandScale: 2 });
  await source.inFlight;
  assert.ok(server.calls.some(call => call.path.endsWith("/step") && call.body.ticks === 1));
  assert.deepEqual(source.controlMarks.at(-1), { time: 0.3, label: "車流", id: 1 });
  source.dispose();
});

test("v08 live refused parts are said in words and a refused call leaves the page's settings alone", async () => {
  const refused = fake({ controlsReply: { status: 200, body: { queued: false, rejected: [{ key: "seed", reason: "需要重新開始：亂數種子只在開始時用一次" }], settings: { demandScale: 1 }, rules_info: null, label: "" } } });
  const source = await new CoreSandboxSource("junction", { seed: 7 }, { fetchFn: refused.fetchFn }).open();
  await source.setLive({ seed: 3 });
  assert.match(source.message, /需要重新開始/u);
  assert.equal(source.notice, "");
  source.dispose();
  const failing = fake({ controlsReply: { status: 410, body: { error: "工作階段已結束。", code: "session_closed" } } });
  const closed = await new CoreSandboxSource("junction", { seed: 7 }, { fetchFn: failing.fetchFn }).open();
  await closed.clearTraffic();
  assert.match(closed.message, /核心工作階段已結束/u);
  closed.dispose();
});

test("v08 live a package without live controls keeps restart-only settings and says so", async () => {
  const server = fake({ live: null });
  const source = await new CoreSandboxSource("junction", { seed: 7 }, { fetchFn: server.fetchFn }).open();
  assert.equal(source.capabilities.settings, "restart");
  assert.deepEqual(source.liveKeys, []);
  assert.equal(await source.setLive({ demandScale: 2 }), null);
  assert.match(source.message, /套用並重新開始/u);
  assert.equal(server.calls.filter(call => call.path.endsWith("/controls")).length, 0);
  source.dispose();
});

test("v08 live timeline marks sit at their time inside the window; kinds are named in plain words", () => {
  const groups = controlMarkGroups([{ time: 5, label: "天氣" }, { time: 50, label: "x" }, { time: NaN, label: "y" }], 0, 10);
  assert.deepEqual(groups.map(item => item.position), [0.5]);
  assert.deepEqual(controlMarkGroups([], 0, 0), []);
  assert.equal(kindsLabel(["demand", "weather", "clear_traffic"]), "車流、天氣、清除車流");
});
