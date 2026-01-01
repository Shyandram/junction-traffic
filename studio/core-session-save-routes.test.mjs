// v0.7 T11: the save and restore routes of /studio-api/core-sandbox (v0.6 T7 saves, now through HTTP).
// Servers here listen on an ephemeral port of their own and are closed by the test; the studio's own port is never used.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { createCoreSandboxRoutes, createSessionManager } from "./core-session.mjs";
import { canonicalJson } from "./lab/provenance.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const real = { skip: CLI ? false : "JUNCTION_CORE_CLI is not set" };
const root = new URL("../", import.meta.url).pathname;
const work = mkdtempSync(join(tmpdir(), "v07-core-save-routes-"));
after(() => rmSync(work, { recursive: true, force: true }));

const signalDir = join(work, "signal");
if (CLI) {
  const exported = spawnSync(process.execPath, [join(root, "native/core/world/smoke/export-signal-scene.mjs"), signalDir], { cwd: root });
  assert.equal(exported.status, 0, String(exported.stderr));
}

const streamHash = frames => { const hash = createHash("sha256"); for (const row of frames) hash.update(`${canonicalJson(row)}\n`); return hash.digest("hex"); };

async function withRoutes(options, work) {
  const manager = createSessionManager({ coreCli: CLI ?? "fake", ...options.manager });
  const send = (response, status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
  const readBody = async request => { const chunks = []; for await (const chunk of request) chunks.push(chunk); return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}; };
  const routes = createCoreSandboxRoutes({ manager, readBody, packageFor: options.packageFor });
  const server = createServer((request, response) => {
    const route = new URL(request.url, "http://x").pathname.slice("/studio-api".length);
    routes(request, response, route, send).then(done => { if (!done) send(response, 404, { error: "nope" }); }, error => send(response, 500, { error: error.message }));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  try {
    await work(async (path, method = "GET", body) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/studio-api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    }, manager);
  } finally {
    await manager.dispose();
    await new Promise(done => server.close(done));
  }
}

// A package source that always hands back the signal scene and counts exports and releases.
const source = () => {
  const counts = { exports: 0, released: 0 };
  // Like the real handle (sandbox-open.mjs), release is idempotent per handle.
  const packageFor = async () => { counts.exports += 1; let done = false; return { packageDir: signalDir, release: () => { if (!done) { done = true; counts.released += 1; } } }; };
  return { counts, packageFor };
};
const OPEN = { scenarioId: "junction", settings: {}, durationS: 60 };
async function stepFrames(call, id, count) {
  const frames = [];
  while (frames.length < count) frames.push(...(await call(`/core-sandbox/${id}/step`, "POST", { ticks: Math.min(10, count - frames.length) })).body.frames);
  return frames;
}

test("v07 save then restore through the routes gives the same frames_sha256 as an uninterrupted run", real, async () => {
  const { packageFor } = source();
  await withRoutes({ packageFor }, async call => {
    const first = await call("/core-sandbox/open", "POST", OPEN);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const head = await stepFrames(call, first.body.id, 40);
    const saved = await call("/core-sandbox/save", "POST", { sessionId: first.body.id });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.schema, "core-session-save-v1");
    assert.equal(saved.body.tick, 40);
    assert.equal(saved.body.frames_sha256, streamHash(head));
    assert.equal((await call(`/core-sandbox/${first.body.id}`, "DELETE")).status, 200);

    const restored = await call("/core-sandbox/restore", "POST", { save: saved.body });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.equal(restored.body.restored, true);
    assert.equal(restored.body.frame.observation.tick, 40);
    assert.deepEqual(restored.body.frame, head.at(-1));
    const tail = await stepFrames(call, restored.body.id, 40);
    const resumed = await call("/core-sandbox/save", "POST", { sessionId: restored.body.id });

    const straight = await call("/core-sandbox/open", "POST", OPEN);
    const whole = await stepFrames(call, straight.body.id, 80);
    const reference = await call("/core-sandbox/save", "POST", { sessionId: straight.body.id });
    assert.equal(resumed.body.tick, 80);
    assert.equal(resumed.body.frames_sha256, reference.body.frames_sha256);
    assert.equal(resumed.body.frames_sha256, streamHash(whole));
    assert.deepEqual(tail, whole.slice(40));
  });
});

test("v07 a restore request carrying a packageDir field is rejected", async () => {
  const { counts, packageFor } = source();
  const spawned = [];
  await withRoutes({ packageFor, manager: { spawnFn: (...args) => { spawned.push(args); throw new Error("must not spawn"); } } }, async call => {
    const save = { schema: "core-session-save-v1", package_sha256: "a".repeat(64), tick: 0, actions: [], frames_sha256: "b".repeat(64) };
    const bodies = [
      { save, packageDir: "/tmp/x" },
      { packageDir: signalDir },
      { save: { ...save, packageDir: "../../x" } },
      { save: { ...save, path: "/etc/passwd" } },
      { ...save, packageDir: "/tmp/x" },
      { save, sessionId: "0123456789abcdef" },
    ];
    for (const body of bodies) {
      const { status, body: reply } = await call("/core-sandbox/restore", "POST", body);
      assert.equal(status, 400, JSON.stringify(reply));
      assert.equal(reply.code, "bad_request");
    }
    for (const body of [{}, { save: null }, { save: [] }, { save: "x" }]) assert.equal((await call("/core-sandbox/restore", "POST", body)).status, 400);
  });
  assert.equal(spawned.length, 0);
  assert.equal(counts.exports, 0, "a rejected restore exports no package");
});

test("v07 the save route takes only a sessionId and answers 404 for a session it does not hold", async () => {
  const { packageFor } = source();
  await withRoutes({ packageFor }, async call => {
    for (const body of [{}, { sessionId: 5 }, { sessionId: "not-an-id" }, { sessionId: "0123456789abcdef", packageDir: "/tmp/x" }]) {
      const { status, body: reply } = await call("/core-sandbox/save", "POST", body);
      assert.equal(status, 400, JSON.stringify(reply));
    }
    assert.equal((await call("/core-sandbox/save", "POST", { sessionId: "0123456789abcdef" })).status, 404);
  });
});

test("v07 a tampered save is refused with 409 restore_mismatch", real, async () => {
  const { counts, packageFor } = source();
  await withRoutes({ packageFor }, async call => {
    const opened = await call("/core-sandbox/open", "POST", OPEN);
    await stepFrames(call, opened.body.id, 20);
    const save = (await call("/core-sandbox/save", "POST", { sessionId: opened.body.id })).body;
    await call(`/core-sandbox/${opened.body.id}`, "DELETE");
    const flip = hex => (hex[0] === "0" ? "1" : "0") + hex.slice(1);
    const tampered = {
      frames: { ...save, frames_sha256: flip(save.frames_sha256) },
      package: { ...save, package_sha256: flip(save.package_sha256) },
      truncated: { ...save, tick: save.tick - 1, actions: save.actions.slice(0, -1) },
    };
    for (const [name, body] of Object.entries(tampered)) {
      const { status, body: reply } = await call("/core-sandbox/restore", "POST", { save: body });
      assert.equal(status, 409, `${name}: ${JSON.stringify(reply)}`);
      assert.equal(reply.code, "restore_mismatch", name);
    }
    // Every refused restore released what it took; nothing is left running, and the untouched save still restores.
    assert.equal(counts.released, counts.exports, "refused restores released their packages");
    const good = await call("/core-sandbox/restore", "POST", { save });
    assert.equal(good.status, 200, JSON.stringify(good.body));
    assert.equal((await call(`/core-sandbox/${good.body.id}`, "DELETE")).status, 200);
    assert.equal(counts.released, counts.exports, "every package taken was released");
  });
});

test("v07 a restored session counts toward the session limit", real, async () => {
  const { counts, packageFor } = source();
  await withRoutes({ packageFor, manager: { maxSessions: 2 } }, async call => {
    const first = await call("/core-sandbox/open", "POST", OPEN);
    await stepFrames(call, first.body.id, 10);
    const save = (await call("/core-sandbox/save", "POST", { sessionId: first.body.id })).body;
    const restored = await call("/core-sandbox/restore", "POST", { save });
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    const open3 = await call("/core-sandbox/open", "POST", OPEN);
    assert.equal(open3.status, 429);
    const restore3 = await call("/core-sandbox/restore", "POST", { save });
    assert.equal(restore3.status, 429);
    assert.equal(restore3.body.code, "session_limit");
    assert.equal(counts.released, counts.exports - 2, "the refused open and restore released their packages; two sessions still hold theirs");
    // Closing one frees a slot for a restore, and the restored session can itself be saved again.
    await call(`/core-sandbox/${first.body.id}`, "DELETE");
    const again = await call("/core-sandbox/restore", "POST", { save });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    const second = await call("/core-sandbox/save", "POST", { sessionId: again.body.id });
    assert.equal(second.status, 200);
    assert.equal(second.body.frames_sha256, save.frames_sha256);
  });
});

test("v07 a save from another server (package unknown here) is refused with restore_mismatch and exports nothing", async () => {
  const { counts, packageFor } = source();
  await withRoutes({ packageFor }, async call => {
    const save = { schema: "core-session-save-v1", package_sha256: "c".repeat(64), tick: 0, actions: [], frames_sha256: "d".repeat(64) };
    const { status, body } = await call("/core-sandbox/restore", "POST", { save });
    assert.equal(status, 409);
    assert.equal(body.code, "restore_mismatch");
    assert.equal(counts.exports, 0);
  });
});
