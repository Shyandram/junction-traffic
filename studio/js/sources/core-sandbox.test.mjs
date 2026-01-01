// v0.6 T4: CoreSandboxSource against a fake fetch (no core needed). The real core path is covered by the browser smoke.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CoreSandboxSource, declaredSettings, openCoreSandbox } from "./core-sandbox.js";

const SCENE = { type: "scene", protocol_version: 1, manifest: { step_ns: 100000000 },
  map: { topology_version: "connected-3d-v1", lanes: [{ id: "a", centerline_m: [[0, 0, 0], [100, 0, 0]], width_m: 3.5 }] } };
const frameAt = (tick, extra = {}) => ({ type: "frame", done: false, events: [], observation: { tick, time_ns: tick * 1e8, signals: { g: { state: "green" } }, closed_lane_ids: [],
  agents: [{ id: "c1", type: "car", valid: true, position_m: [tick, 0, 0], yaw_rad: 0, length_m: 4.5, width_m: 1.8, velocity_mps: [10, 0, 0], wait_reason: null, ...extra }] } });

// A fake studio server: records every call and answers like the T2 routes.
function fakeServer({ openReply = null, failStep = null, doneAt = Infinity, unmapped = [] } = {}) {
  const calls = [];
  let sessions = 0;
  const ticks = new Map();
  const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const fetchFn = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, url: String(url), body });
    const path = String(url).replace("/studio-api/core-sandbox", "");
    if (path === "/open") {
      if (openReply) return reply(openReply.status, openReply.body);
      const id = `${(++sessions).toString(16).padStart(16, "0")}`;
      ticks.set(id, 0);
      return reply(200, { id, scene: SCENE, frame: frameAt(0), unmapped });
    }
    const [, id, action] = path.split("/");
    if (method === "DELETE") return reply(200, { id, clean: true });
    if (action === "step") {
      if (failStep) return reply(failStep.status, failStep.body);
      const frames = [];
      for (let i = 0; i < body.ticks; i++) {
        const tick = ticks.get(id) + 1;
        ticks.set(id, tick);
        frames.push({ ...frameAt(tick), done: tick >= doneAt });
        if (tick >= doneAt) break;
      }
      return reply(200, { frames, events: [], done: frames.at(-1)?.done === true });
    }
    return reply(404, { error: "no route", code: "unknown_session" });
  };
  return { fetchFn, calls };
}

const open = (server, settings = { seed: 7 }, options = {}) => openCoreSandbox("junction", settings, { fetchFn: server.fetchFn, ...options });
const steps = server => server.calls.filter(call => call.url.endsWith("/step"));
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

test("v06 CoreSandboxSource ignores optional frame fields it does not know", async () => {
  const server = fakeServer();
  const source = await open(server);
  const odd = { ...frameAt(1, { extra_unknown: { deep: [1, 2] } }), riders: [{ agent_id: "c1", state: "mystery" }], ragdolls: [{ nothing: 1 }], extra_unknown: 5 };
  assert.doesNotThrow(() => source.ingest(odd));
  assert.equal(source.frames.length, 2);
  assert.equal(source.frames[1].observation.agents[0].extra_unknown.deep.length, 2);
});

test("v06 a frame stream without riders or ragdolls plays as before", async () => {
  const server = fakeServer();
  const source = await open(server);
  assert.equal(source.status, "paused");
  assert.equal(source.kind, "sandbox");
  source.play();
  source.advance(0.5); // asks for a batch
  await source.inFlight;
  assert.equal(steps(server)[0].body.ticks, 10, "the batch size is K-03");
  source.advance(0.25);
  const sample = source.sample();
  assert.ok(sample.scene === SCENE && /^sandbox:\d+$/u.test(sample.sceneKey));
  const [agent] = sample.observation.agents;
  assert.ok(agent.position_m[0] > 0 && agent.position_m[0] < 10, "interpolated between core frames");
  assert.equal(agent.speed, 10);
  assert.deepEqual(sample.observation.signals, { g: { state: "green" } });
  assert.ok(source.time <= source.bufferEnd);
});

test("v06 a closed session sets status error with the server message and stops requesting", async () => {
  const server = fakeServer({ failStep: { status: 410, body: { error: "工作階段已結束。", code: "session_closed" } } });
  const source = await open(server);
  source.play();
  source.advance(0.1);
  await source.inFlight;
  assert.equal(source.status, "error");
  assert.equal(source.error.code, "session_closed");
  assert.match(source.message, /工作階段已結束/u);
  const before = steps(server).length;
  source.advance(0.1);
  source.advance(0.1);
  await settle();
  assert.equal(steps(server).length, before, "no further requests after the error");
  assert.equal(source.sample(), null);
  assert.equal(source.status, "error");
});

test("v06 applying settings opens a new session with the same seed and does not mutate the running one", async () => {
  const server = fakeServer();
  const source = await open(server, { seed: 11, weather: "clear" });
  const first = source.sessionId;
  await source.reset({ seed: undefined, weather: "rain" });
  const opens = server.calls.filter(call => call.url.endsWith("/open"));
  assert.equal(opens.length, 2);
  assert.equal(opens[1].body.settings.seed, 11, "the seed is carried over");
  assert.equal(opens[1].body.settings.weather, "rain");
  assert.notEqual(source.sessionId, first);
  const kinds = server.calls.map(call => `${call.method} ${call.url.replace("/studio-api/core-sandbox", "")}`);
  assert.ok(kinds.indexOf("POST /open") < kinds.lastIndexOf("POST /open") && kinds.includes(`DELETE /${first}`), "the old session is closed, not edited");
  assert.ok(kinds.every(line => !line.startsWith("PATCH") && !line.startsWith("PUT")), "no settings are sent to a running session");
  assert.equal(source.capabilities.settings, "restart");
  assert.equal(source.settings.weather, "rain");
});

test("v06 unmapped rows from the open reply are exposed with level and reason", async () => {
  const rows = [{ key: "reaction", value: 0.9, level: "ignored", reason: "核心沒有反應時間設定" },
    { key: "trafficControl", value: "flagger", level: "blocked", reason: "延後" }];
  const source = await open(fakeServer({ unmapped: rows }));
  assert.deepEqual(source.unmapped, rows);
  assert.ok(source.unmapped.every(row => row.level && row.reason));
});

test("v06 an unavailable core shows an error state and never falls back to the JS engine", async () => {
  for (const [status, code] of [[501, "not_available"], [503, "core_unavailable"]]) {
    const server = fakeServer({ openReply: { status, body: { error: "x", code } } });
    const source = await open(server);
    assert.equal(source.status, "error");
    assert.equal(source.error.code, code);
    assert.ok(source.message.length > 10);
    assert.equal(source.sample(), null);
    source.play();
    assert.equal(source.status, "error");
    assert.ok(server.calls.every(call => call.url.startsWith("/studio-api/core-sandbox")), "only the core is asked");
  }
});

test("v06 a network failure and a timeout are error states with their own code", async () => {
  const down = await openCoreSandbox("junction", {}, { fetchFn: async () => { throw new TypeError("fetch failed"); } });
  assert.equal(down.status, "error");
  assert.equal(down.error.code, "network");
  const silent = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  const slow = await openCoreSandbox("junction", {}, { fetchFn: silent, timeoutMs: 20 });
  assert.equal(slow.status, "error");
  assert.equal(slow.error.code, "timeout");
});

test("v06 only the keys the exporter declares are sent", async () => {
  const sent = declaredSettings("junction", { seed: 3, weather: "fog", windFrom: 1.2, "../x": 1, packageDir: "/tmp/x", fidelity: undefined, rules: { lanes: { a: { speed_mps: 5 } } } });
  assert.deepEqual(Object.keys(sent).sort(), ["rules", "seed", "weather"]);
  assert.deepEqual(declaredSettings("junction", { rules: {} }), {});
  const server = fakeServer();
  await open(server, { seed: 3, windFrom: 2 });
  assert.deepEqual(server.calls[0].body, { scenarioId: "junction", settings: { seed: 3 }, durationS: 3600 });
});

test("v06 step moves one tick forward, never back, and the end of the session ends playback", async () => {
  const server = fakeServer({ doneAt: 3 });
  const source = await open(server);
  await source.step(1);
  assert.ok(Math.abs(source.time - 0.1) < 1e-9);
  await source.step(-1);
  assert.ok(Math.abs(source.time - 0.1) < 1e-9, "no backwards step");
  await source.step(1);
  await source.step(1);
  assert.equal(source.status, "done");
  assert.equal(source.done, true);
});

test("v06 core-sandbox.js and its adapter import nothing from the JS engine and start no worker", () => {
  for (const file of ["core-sandbox.js", "core-frame-adapter.js"]) {
    const text = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    const imports = text.split("\n").filter(line => /^\s*import\b/u.test(line) || /\bimport\(/u.test(line));
    assert.ok(imports.length > 0);
    for (const line of imports) assert.ok(!/engine\.js|sandbox-worker|\.\/sandbox\.js/u.test(line), line);
    assert.ok(!/new Worker/u.test(text), `${file} starts no worker`);
  }
});

test("v06 dispose closes the session on the server", async () => {
  const server = fakeServer();
  const source = await open(server);
  const id = source.sessionId;
  source.dispose();
  await settle();
  assert.ok(server.calls.some(call => call.method === "DELETE" && call.url.endsWith(`/${id}`)));
  assert.ok(source instanceof CoreSandboxSource);
});
