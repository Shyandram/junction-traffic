import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { after, test } from "node:test";

import { SessionError, createCoreSandboxRoutes, createSessionManager } from "../core-session.mjs";
import { createSandboxPackages, openSandboxSession } from "./sandbox-open.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const real = { skip: CLI ? false : "JUNCTION_CORE_CLI is not set" };
const parent = mkdtempSync(join(tmpdir(), "v06-sandbox-open-"));
after(() => rmSync(parent, { recursive: true, force: true }));

const packages = () => createSandboxPackages({ parentDir: parent });
const entries = root => (existsSync(root) ? readdirSync(root) : []);

test("v06 openSandboxSession writes the package under tmpRoot with a server-chosen directory name and removes it when the last session closes", async () => {
  const pool = packages();
  const source = await pool.packageFor("junction", { seed: 5 }, 60);
  assert.equal(dirname(source.packageDir), pool.tmpRoot());
  assert.equal(dirname(pool.tmpRoot()), parent);
  assert.match(basename(source.packageDir), /^[0-9a-f]{16}$/u, "a random name that holds no client string");
  assert.ok(existsSync(join(source.packageDir, "manifest.json")) && existsSync(join(source.packageDir, "arrivals.json")));
  assert.ok(Array.isArray(source.unmapped) && source.unmapped.some(row => row.key === "fidelity"));
  source.release();
  assert.equal(existsSync(source.packageDir), false);
  source.release(); // idempotent
  await pool.dispose();
  assert.equal(existsSync(pool.tmpRoot() ?? join(parent, "never")), false);
});

test("v06 two opens with the same scenario, settings and duration share one package directory and the directory survives until both close", async () => {
  const pool = packages();
  const a = await pool.packageFor("obstacle", { seed: 2, eastRate: 300 }, 60);
  const b = await pool.packageFor("obstacle", { eastRate: 300, seed: 2 }, 60);
  assert.equal(a.packageDir, b.packageDir);
  assert.deepEqual(entries(pool.tmpRoot()).length, 1);
  a.release();
  assert.equal(existsSync(b.packageDir), true, "still referenced");
  a.release();
  assert.equal(existsSync(b.packageDir), true, "a second release of the same handle does not count twice");
  b.release();
  assert.equal(existsSync(b.packageDir), false);
  const other = await pool.packageFor("obstacle", { seed: 2, eastRate: 300 }, 90);
  assert.notEqual(other.packageDir, a.packageDir, "another duration is another package");
  other.release();
  await pool.dispose();
});

test("v06 dispose removes every package and the temp root, and refuses later requests", async () => {
  const pool = packages();
  const a = await pool.packageFor("junction", {}, 30);
  const b = await pool.packageFor("crash", {}, 30);
  assert.equal(entries(pool.tmpRoot()).length, 2);
  const root = pool.tmpRoot();
  await pool.dispose();
  assert.equal(existsSync(root), false);
  a.release();
  b.release();
  await assert.rejects(() => pool.packageFor("junction", {}, 30), error => error instanceof SessionError && error.code === "disposed");
});

test("v06 a request the exporter refuses creates no directory and no process", async () => {
  const pool = packages();
  const bad = [["../../etc", {}], ["junction/../narrow", {}], ["nope", {}], ["scene", {}], ["", {}], [7, {}],
    ["junction", { packageDir: "/tmp/x" }], ["junction", { "../y": 1 }], ["junction", { notASetting: 1 }], ["junction", { heavyShare: 5 }], ["junction", []], ["junction", null]];
  for (const [scenarioId, settings] of bad) {
    await assert.rejects(() => pool.packageFor(scenarioId, settings, 60), error => error instanceof SessionError && error.code === "bad_request" && error.status === 400, JSON.stringify([scenarioId, settings]));
  }
  await assert.rejects(() => pool.packageFor("junction", {}, "60"), error => error.code === "bad_request");
  assert.deepEqual(entries(pool.tmpRoot() ?? join(parent, "never")), []);
  await pool.dispose();
});

async function withRoutes(work, state = {}) {
  const spawned = [];
  state.parentDir = mkdtempSync(join(parent, "routes-"));
  const pool = createSandboxPackages({ parentDir: state.parentDir });
  const manager = createSessionManager({ coreCli: CLI ?? "fake", spawnFn: (...args) => { spawned.push(args); throw new Error("spawn is not expected here"); } });
  return runRoutes({ pool, manager, spawned }, work);
}

async function runRoutes({ pool, manager, spawned }, work) {
  const send = (response, status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
  const readBody = async request => { const chunks = []; for await (const chunk of request) chunks.push(chunk); return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}; };
  const routes = createCoreSandboxRoutes({ manager, readBody, packageFor: pool.packageFor });
  const server = createServer((request, response) => {
    const route = new URL(request.url, "http://x").pathname.slice("/studio-api".length);
    routes(request, response, route, send).then(done => { if (!done) send(response, 404, { error: "nope" }); }, error => send(response, 500, { error: error.message }));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  try {
    await work(async (path, method = "GET", body) => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/studio-api${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    }, spawned);
  } finally {
    await manager.dispose();
    await pool.dispose();
    await new Promise(done => server.close(done));
  }
}

test("v06 the open route refuses a packageDir, a path in scenarioId, unknown settings keys and an unknown scenario, and spawns nothing", async () => {
  const state = {};
  await withRoutes(async (call, spawned) => {
    const bodies = [
      { scenarioId: "junction", packageDir: "/tmp/x" },
      { scenarioId: "junction", settings: { packageDir: "/tmp/x" }, durationS: 60 },
      { scenarioId: "../x", settings: {}, durationS: 60 },
      { scenarioId: "../../etc/passwd", durationS: 60 },
      { scenarioId: "junction", settings: { "../y": 1 }, durationS: 60 },
      { scenarioId: "junction", settings: { notASetting: 1 }, durationS: 60 },
      { scenarioId: "no-such-scenario", settings: {}, durationS: 60 },
      { scenarioId: "scene", settings: {}, durationS: 60 },
      { settings: {}, durationS: 60 },
    ];
    for (const body of bodies) {
      const { status, body: reply } = await call("/core-sandbox/open", "POST", body);
      assert.equal(status, 400, JSON.stringify([body, reply]));
      assert.equal(reply.code, "bad_request");
    }
    assert.equal(spawned.length, 0, "no process was spawned");
  }, state);
  assert.deepEqual(readdirSync(state.parentDir), [], "no package directory was left behind");
});

test("v06 the open route opens a sandbox session, reports unmapped, and removes the package when the session ends", real, async () => {
  const pool = packages();
  const manager = createSessionManager({ coreCli: CLI, killGraceMs: 2000 });
  await runRoutes({ pool, manager, spawned: [] }, async call => {
    const opened = await call("/core-sandbox/open", "POST", { scenarioId: "junction", settings: { seed: 3, trafficControl: "flagger" }, durationS: 30 });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    assert.equal(opened.body.scene.type, "scene");
    assert.equal(opened.body.unmapped.find(row => row.key === "trafficControl").level, "blocked");
    assert.equal(entries(pool.tmpRoot()).length, 1);
    const step = await call(`/core-sandbox/${opened.body.id}/step`, "POST", { ticks: 5 });
    assert.equal(step.status, 200);
    assert.equal(step.body.frames.length, 5);
    const closed = await call(`/core-sandbox/${opened.body.id}`, "DELETE");
    assert.equal(closed.status, 200);
    assert.equal(closed.body.clean, true);
    assert.deepEqual(entries(pool.tmpRoot()), [], "closing the session released its package");
  });
});

test("v06 openSandboxSession opens through the manager and releases the package when the core refuses to start", async () => {
  const pool = packages();
  const manager = createSessionManager({ coreCli: "/nonexistent/junction_core_cli" });
  await assert.rejects(() => openSandboxSession({ scenarioId: "crash", settings: {}, durationS: 30 }, { manager, packages: pool }), error => error instanceof SessionError);
  assert.deepEqual(entries(pool.tmpRoot()), []);
  await manager.dispose();
  await pool.dispose();
});

test("v06 openSandboxSession returns the session id, scene and unmapped", real, async () => {
  const pool = packages();
  const manager = createSessionManager({ coreCli: CLI });
  const opened = await openSandboxSession({ scenarioId: "narrow", settings: { bays: 2 }, durationS: 20 }, { manager, packages: pool });
  assert.match(opened.id, /^[0-9a-f]{16}$/u);
  assert.equal(opened.scene.type, "scene");
  assert.equal(opened.unmapped.find(row => row.key === "bays").level, "ignored");
  await manager.close(opened.id);
  assert.deepEqual(entries(pool.tmpRoot()), []);
  await manager.dispose();
  await pool.dispose();
});

test("v06 packageFor writes the Studio defaults (world-v1 crash physics, no library behaviour); a bare pool writes neither; D-B stays an argument (T13 D-A, D-B)", async () => {
  const closedLoop = async pool => {
    const source = await pool.packageFor("junction", { seed: 3 }, 30);
    const manifest = JSON.parse(readFileSync(join(source.packageDir, "manifest.json"), "utf8"));
    source.release();
    return manifest.closed_loop;
  };
  const studio = packages();
  const withDefaults = await closedLoop(studio);
  assert.equal(withDefaults.crash_physics.version, "world-v1");
  assert.equal(withDefaults.behaviour_source, undefined, "D-B is off in the Studio until G27 is signed off");
  const bare = createSandboxPackages({ parentDir: parent, defaults: {} });
  const without = await closedLoop(bare);
  assert.equal(without.crash_physics, undefined);
  assert.equal(without.behaviour_source, undefined);
  const both = createSandboxPackages({ parentDir: parent, defaults: { crashPhysics: true, behaviourSource: "library-v1" } });
  assert.equal((await closedLoop(both)).behaviour_source, "library-v1", "still available as an exporter argument");
  await studio.dispose();
  await bare.dispose();
  await both.dispose();
});

test("v06 packageFor gives the crash scene a scripter of its own for every open and the other scenes none", async () => {
  const pool = packages();
  const a = await pool.packageFor("crash", { seed: 4 }, 60);
  const b = await pool.packageFor("crash", { seed: 4 }, 60);
  assert.equal(a.packageDir, b.packageDir, "the package is shared");
  assert.equal(typeof a.scripter.next, "function");
  assert.notEqual(a.scripter, b.scripter, "the script's state is not");
  for (const scenarioId of ["junction", "narrow", "obstacle"]) {
    const other = await pool.packageFor(scenarioId, {}, 30);
    assert.equal(other.scripter, null, scenarioId);
    other.release();
  }
  a.release();
  b.release();
  await pool.dispose();
});

// The proof the crash scene crashes: through a session, the scripted braking and distracted follower give a rear-end contact (the core
// reports kind "rear_end") in seeds 1, 2 and 3 within the first 90 s of the default scene (brakeTime 30 s). Tolerated touches do not count.
async function crashRun(seed) {
  const pool = packages();
  const manager = createSessionManager({ coreCli: CLI });
  const opened = await openSandboxSession({ scenarioId: "crash", settings: { seed }, durationS: 120 }, { manager, packages: pool });
  const events = [];
  for (let tick = 0; tick < 900; tick += 10) {
    const reply = await manager.step(opened.id, { ticks: 10 });
    for (const frame of reply.frames) for (const event of frame.events ?? []) if (event.type !== "spawn" && event.type !== "despawn") events.push({ tick: frame.observation.tick, ...event });
  }
  await manager.close(opened.id);
  await manager.dispose();
  await pool.dispose();
  return events;
}

for (const seed of [1, 2, 3]) {
  test(`v06 the crash scene produces a rear-end contact through a session (seed ${seed})`, real, async () => {
    const events = await crashRun(seed);
    const contacts = events.filter(event => event.type === "contact");
    assert.ok(contacts.some(event => event.kind === "rear_end"), `seed ${seed}: ${JSON.stringify(contacts.map(({ tick, kind, agent_ids: ids }) => [tick, kind, ids]))}`);
    assert.ok(contacts.every(event => event.tick > 300), "nothing touches before the script starts at 30 s");
  });
}

test("v06 the same crash seed gives the same events twice", real, async () => {
  assert.deepEqual(await crashRun(2), await crashRun(2));
});
