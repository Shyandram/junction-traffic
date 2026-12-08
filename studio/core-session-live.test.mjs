// v0.8: live changes through the /studio-api/core-sandbox routes with the real core: queued, applied at a tick, recorded in the action
// log, kept by an exact save, and replayed by a restore. Servers listen on an ephemeral port of their own; the studio's port is never used.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { after, test } from "node:test";

import { createSandboxPackages } from "./builder/sandbox-open.mjs";
import { createCoreSandboxRoutes, createSessionManager } from "./core-session.mjs";
import { canonicalJson } from "./lab/provenance.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const real = { skip: CLI ? false : "JUNCTION_CORE_CLI is not set" };
const packages = createSandboxPackages();
after(() => packages.dispose());
const streamHash = frames => { const hash = createHash("sha256"); for (const row of frames) hash.update(`${canonicalJson(row)}\n`); return hash.digest("hex"); };

async function withRoutes(work) {
  const manager = createSessionManager({ coreCli: CLI ?? "fake" });
  const send = (response, status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
  const readBody = async request => { const chunks = []; for await (const chunk of request) chunks.push(chunk); return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}; };
  const routes = createCoreSandboxRoutes({ manager, readBody, packageFor: packages.packageFor });
  const server = createServer((request, response) => {
    const route = new URL(request.url, "http://x").pathname.slice("/studio-api".length);
    routes(request, response, route, send).then(done => { if (!done) send(response, 404, { error: "nope" }); }, error => send(response, 500, { error: error.message }));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  try {
    await work(async (path, method = "GET", body) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/studio-api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    });
  } finally {
    await manager.dispose();
    await new Promise(done => server.close(done));
  }
}
const OPEN = { scenarioId: "junction", settings: {}, durationS: 60 };
const step = (call, id, ticks) => call(`/core-sandbox/${id}/step`, "POST", { ticks });

test("v08 live the open reply describes what can change while the run goes on", real, async () => {
  await withRoutes(async call => {
    const opened = await call("/core-sandbox/open", "POST", OPEN);
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.ok(opened.body.live.live_keys.includes("demandScale"));
    assert.ok(opened.body.live.rules_info.junctions.length >= 1);
    assert.deepEqual(Object.keys(opened.body.live.disabled_tools).sort(), ["connect", "direct", "restrict", "signals", "signs"]);
    assert.equal((await call(`/core-sandbox/${opened.body.id}`, "DELETE")).status, 200);
  });
});

test("v08 live a change is queued, taken at the next tick, reported with its tick, and shown in the state", real, async () => {
  await withRoutes(async call => {
    const { body: opened } = await call("/core-sandbox/open", "POST", OPEN);
    await step(call, opened.id, 10);
    const sent = await call(`/core-sandbox/${opened.id}/controls`, "POST", { settings: { demandScale: 2.5 } });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.queued, true);
    assert.equal(sent.body.after_tick, 10);
    assert.equal(sent.body.settings.demandScale, 2.5);
    const reply = await step(call, opened.id, 3);
    assert.deepEqual(reply.body.applied, [{ id: sent.body.id, tick: 11, label: "車流", kinds: ["demand"] }]);
    assert.equal(reply.body.applied.length, 1);
    const later = await step(call, opened.id, 3);
    assert.equal(later.body.applied, undefined);
    const state = await call(`/core-sandbox/${opened.id}/state`);
    assert.deepEqual(state.body.controls, [{ id: sent.body.id, tick: 11, label: "車流", kinds: ["demand"] }]);
    // Nothing to send: no control is queued.
    const none = await call(`/core-sandbox/${opened.id}/controls`, "POST", { settings: { demandScale: 2.5 } });
    assert.equal(none.body.queued, false);
  });
});

test("v08 live refused parts come back with their reasons and a body with other keys is a bad request", real, async () => {
  await withRoutes(async call => {
    const { body: opened } = await call("/core-sandbox/open", "POST", OPEN);
    const sent = await call(`/core-sandbox/${opened.id}/controls`, "POST", { settings: { seed: 9 }, rules: { movements: { x: false } } });
    assert.equal(sent.body.queued, false);
    assert.deepEqual(sent.body.rejected.map(item => item.key).sort(), ["movements", "seed"]);
    assert.equal((await call(`/core-sandbox/${opened.id}/controls`, "POST", { packageDir: "/etc" })).status, 400);
    assert.equal((await call(`/core-sandbox/${"0".repeat(16)}/controls`, "POST", { clearTraffic: true })).status, 404);
  });
});

test("v08 live the action log carries the controls, so an exact save restores the same frames and the same changes", real, async () => {
  await withRoutes(async call => {
    const { body: opened } = await call("/core-sandbox/open", "POST", OPEN);
    const frames = [...(await step(call, opened.id, 10)).body.frames];
    await call(`/core-sandbox/${opened.id}/controls`, "POST", { settings: { demandScale: 3, weather: "rain" } });
    await call(`/core-sandbox/${opened.id}/controls`, "POST", { rules: { lanes: { [opened.live.rules_info.lanes[0].id]: { speed_mps: 6 } } } });
    for (let i = 0; i < 6; i++) frames.push(...(await step(call, opened.id, 10)).body.frames);
    const saved = await call("/core-sandbox/save", "POST", { sessionId: opened.id });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.tick, 70);
    const lines = saved.body.actions.filter(line => line.controls);
    assert.equal(lines.length, 1, "queued changes go out together on one tick");
    assert.deepEqual(lines[0].controls.map(item => item.kind), ["demand", "weather", "speed_limits"]);
    assert.deepEqual(saved.body.actions[10].controls.map(item => item.kind), ["demand", "weather", "speed_limits"]);
    assert.equal(saved.body.frames_sha256, streamHash(frames));
    const restored = await call("/core-sandbox/restore", "POST", { save: saved.body });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.equal(restored.body.restored, true);
    assert.deepEqual(restored.body.controls, [{ id: null, tick: 11, label: "", kinds: ["demand", "weather", "speed_limits"] }]);
    assert.equal(restored.body.live.settings.demandScale, 3, "the page's view of the settings is rebuilt from the saved changes");
    assert.equal(restored.body.live.rules_info.rules.lanes[opened.live.rules_info.lanes[0].id].speed_mps, 6);
    // A run restored from the save and one continued from the original take the same next frames.
    const original = (await step(call, opened.id, 5)).body.frames;
    const again = (await step(call, restored.body.id, 5)).body.frames;
    assert.equal(streamHash(again), streamHash(original));
    // A save with a tampered control line is refused.
    const bad = structuredClone(saved.body);
    bad.actions[10].controls[0].rates = { north: 1 };
    assert.equal((await call("/core-sandbox/restore", "POST", { save: bad })).status, 409);
  });
});

test("v08 live a change that the core cannot take ends the session with the core's message, not silently", real, async () => {
  await withRoutes(async call => {
    const { body: opened } = await call("/core-sandbox/open", "POST", OPEN);
    // The page-level request cannot name an unknown lane (the rules world refuses it), so the failure is forced with a raw action.
    const reply = await call(`/core-sandbox/${opened.id}/step`, "POST", { ticks: 1, action: { controls: [{ kind: "speed_limits", limits: { nowhere: 5 } }] } });
    assert.equal(reply.status, 502);
    assert.match(JSON.stringify(reply.body), /unknown lane nowhere/u);
  });
});
