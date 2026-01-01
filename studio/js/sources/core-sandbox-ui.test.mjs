// v0.6 T13 Step 3 (decision U2, Review Focus 9): the Studio UI never offers a JS sandbox. Needs no core: every call goes to a fake fetch,
// and a fake `Worker` global throws when anything tries to start the JS engine's thread.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { openSandbox } from "./sandbox.js";
import { CoreSandboxSource } from "./core-sandbox.js";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const SCENE = { type: "scene", protocol_version: 1, manifest: { step_ns: 100000000 }, map: { topology_version: "connected-3d-v1", lanes: [] } };
const FRAME = { type: "frame", done: false, events: [], observation: { tick: 0, time_ns: 0, signals: {}, agents: [] } };
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
const okFetch = async url => (String(url).endsWith("/open") ? reply(200, { id: "0000000000000001", scene: SCENE, frame: FRAME, unmapped: [] }) : reply(200, {}));

// A Worker that must never be built.
function forbidWorker() {
  const built = [];
  const previous = globalThis.Worker;
  globalThis.Worker = class { constructor(...args) { built.push(args); throw new Error("a Worker was constructed"); } };
  return { built, restore() { if (previous === undefined) delete globalThis.Worker; else globalThis.Worker = previous; } };
}

test("v06 the UI path never creates a Worker-based JS sandbox", async () => {
  const guard = forbidWorker();
  try {
    for (const options of [{ engine: "legacy" }, { engine: "js" }, {}, { engine: undefined }, { engine: "core" }, { engine: "anything" }]) {
      const source = await openSandbox("junction", { seed: 1 }, { fetchFn: okFetch, ...options });
      assert.ok(source instanceof CoreSandboxSource, `engine ${JSON.stringify(options.engine)}`);
      assert.equal(source.engine, "core");
      assert.equal(source.status, "paused");
    }
    assert.deepEqual(guard.built, []);
  } finally {
    guard.restore();
  }
});

test("v06 the engine query parameter is gone", () => {
  const main = read("../main.js");
  assert.doesNotMatch(main, /URLSearchParams\([^)]*\)\.get\(\s*["']engine["']\s*\)/u);
  assert.doesNotMatch(main, /searchParams\.get\(\s*["']engine["']\s*\)/u);
  assert.doesNotMatch(main, /\bENGINE\b/u, "no engine constant is left to switch on");
  assert.doesNotMatch(main, /\?engine=/u);
  // The one use of an engine name that stays: the map-box replay runs the C++ core (openRun's existing `engine: "cpp"`).
  for (const match of main.matchAll(/engine:\s*([^,}\s]+)/gu)) assert.ok(["\"cpp\"", "engine"].includes(match[1]), `engine option ${match[1]}`);
  assert.doesNotMatch(read("./sandbox.js"), /["']legacy["']/u);
});

test("v06 the studio page offers no JS-sandbox label and no offline or static wording for the sandbox", () => {
  for (const text of [read("../../index.html"), read("../main.js")]) {
    assert.doesNotMatch(text, /離線舊版/u);
    assert.doesNotMatch(text, /JS，不再更新/u);
    assert.doesNotMatch(text, /僅沙盒/u, "the sandbox needs the service now");
  }
});

test("v06 a failed /core-sandbox/open shows an error and does not fall back", async () => {
  const guard = forbidWorker();
  try {
    const failing = async () => reply(500, { error: "core crashed", code: "core_exit" });
    const server = await openSandbox("junction", { seed: 1 }, { fetchFn: failing });
    assert.equal(server.status, "error");
    assert.equal(server.error.code, "core_exit");
    assert.match(server.message, /核心/u);
    const hang = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    const late = await openSandbox("junction", { seed: 1 }, { fetchFn: hang, timeoutMs: 20 });
    assert.equal(late.status, "error");
    assert.equal(late.error.code, "timeout");
    const refused = await openSandbox("junction", { seed: 1 }, { fetchFn: async () => { throw new TypeError("fetch failed"); } });
    assert.equal(refused.status, "error");
    assert.equal(refused.error.code, "network");
    assert.deepEqual(guard.built, []);
  } finally {
    guard.restore();
  }
});

test("v06 the loaded-map sandbox scenario is not offered under the core engine", () => {
  assert.doesNotMatch(read("../../index.html"), /sandboxOnScene/u);
  const main = read("../main.js");
  assert.doesNotMatch(main, /sandboxOnScene/u);
  assert.doesNotMatch(main, /sceneScenario/u);
});

test("v06 closing the page ends the core session at once (pagehide sends a keepalive DELETE) and dispose removes the listener", async () => {
  const handlers = new Map();
  const savedAdd = globalThis.addEventListener;
  const savedRemove = globalThis.removeEventListener;
  globalThis.addEventListener = (type, handler) => handlers.set(type, handler);
  globalThis.removeEventListener = (type, handler) => { if (handlers.get(type) === handler) handlers.delete(type); };
  const calls = [];
  const fetchFn = async (url, init = {}) => { calls.push({ url: String(url), method: init.method ?? "GET", keepalive: init.keepalive === true }); return okFetch(url); };
  try {
    const source = await openSandbox("junction", { seed: 1 }, { fetchFn });
    assert.ok(handlers.has("pagehide"));
    handlers.get("pagehide")();
    const deletion = calls.find(call => call.method === "DELETE");
    assert.ok(deletion?.url.endsWith("/0000000000000001") && deletion.keepalive, JSON.stringify(calls));
    source.dispose();
    assert.equal(handlers.has("pagehide"), false);
  } finally {
    globalThis.addEventListener = savedAdd;
    globalThis.removeEventListener = savedRemove;
  }
});
