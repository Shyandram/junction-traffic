// v0.4 Task 8b: the freeway region is an explicit user choice in the region panel (a checkbox), carried to the server as
// `freeway: true`. The server then takes the measured 20 km limit, runs on the C++ core only, and refuses a region above 3 km
// whose snapshot has no motorway or trunk. Titles start with "v04 ". The OSM data is the synthetic studio/fixtures/osm-diamond.json.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";

import { buildArgs, freewayContext } from "./core-args.mjs";
import { findEntry } from "./catalog.mjs";
import { executeCore } from "./lab/execute.mjs";
import { REGION_LIMIT_FREEWAY_M, REGION_LIMIT_M } from "./js/region-bounds.js";
import { regionRules } from "./js/region-rules.js";

const root = new URL("../", import.meta.url);
const FIXTURE = new URL("./fixtures/osm-diamond.json", import.meta.url);
const box = side => ({ minlat: 0, minlon: 0, maxlat: side / 111_320, maxlon: side / 111_320 });

test("v04 panel rules: unchecked keeps the 3 km limit, the old texts and an empty request", () => {
  const rules = regionRules(false);
  assert.equal(rules.limit, REGION_LIMIT_M);
  assert.equal(rules.limit, 3000);
  assert.deepEqual(rules.request, {});
  assert.equal(rules.areaSuffix, "・超過 3 km 上限");
  assert.equal(rules.sizeText, "微觀模擬的寬和高均須在 3 公里以內。請縮小框選範圍。");
  assert.deepEqual(regionRules(undefined), rules);
});

test("v04 panel rules: checked allows up to 20 km, asks for freeway and the C++ engine, and says so in the label", () => {
  const rules = regionRules(true);
  assert.equal(rules.limit, REGION_LIMIT_FREEWAY_M);
  assert.deepEqual(rules.request, { freeway: true, engine: "cpp" });
  assert.equal(rules.areaSuffix, "・超過 20 km 上限");
  assert.equal(rules.sizeText, "微觀模擬的寬和高均須在 20 公里以內。請縮小框選範圍。");
  assert.equal(rules.label, "高速公路區域（C++，上限 20 公里）");
});

test("v04 freewayContext turns the request flag into the regionSelection context, only for freeway: true", () => {
  assert.deepEqual(freewayContext({ freeway: true }), { engine: "cpp", hasMotorway: true });
  for (const options of [undefined, {}, { freeway: false }, { freeway: "true" }, { freeway: 1 }, { engine: "cpp" }]) {
    assert.deepEqual(freewayContext(options), {});
  }
});

test("v04 buildArgs takes the 20 km limit only for a freeway request", async () => {
  const entry = findEntry("package-site");
  const osm = "research/fixtures/place-a05/osm.json";
  const big = box(10_000);
  await assert.rejects(() => buildArgs(entry, { bounds: big, osm }), /不得超過 3 公里/);
  await assert.rejects(() => buildArgs(entry, { bounds: big, osm, freeway: false }), /不得超過 3 公里/);
  assert.ok((await buildArgs(entry, { bounds: big, osm, freeway: true })).includes("--bounds"));
  await assert.rejects(() => buildArgs(entry, { bounds: box(REGION_LIMIT_FREEWAY_M + 500), osm, freeway: true }), /不得超過 20 公里/);
});

const stub = `
  import { readFileSync } from 'node:fs';
  const diamond = JSON.parse(readFileSync(process.env.DIAMOND, 'utf8'));
  globalThis.fetch = async (target, options) => {
    // A snapshot with no motorway or trunk for a "plain" request (the bbox starts at minlat 10), the diamond otherwise.
    const plain = /\\[bbox:10,/.test(options.body.get('data'));
    return Response.json({ elements: plain ? diamond.elements.filter(row => row.tags?.highway === 'secondary' || row.type === 'node') : diamond.elements });
  };
`;

async function startServer(t, env = {}) {
  const child = spawn(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(stub)}`,
    "studio/server.mjs", "--port", "0"], { cwd: root, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, DIAMOND: FIXTURE.pathname, JUNCTION_CORE_CLI: "/nonexistent/junction_core_cli", ...env } });
  const exited = once(child, "exit");
  const created = [];
  t.after(async () => {
    child.kill();
    await exited;
    for (const path of created) await rm(new URL(path, root), { force: true, recursive: true });
  });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const [line] = await Promise.race([once(createInterface({ input: child.stdout }), "line"),
    exited.then(() => { throw new Error(stderr); })]);
  const base = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(base, line);
  async function api(path, body, status = 200) {
    const response = await fetch(`${base}/studio-api${path}`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  return { api, created };
}

// Bounds of the diamond fixture (about 1.8 km), a 10 km box at the same latitude, and a 10 km box far from the motorway.
const diamond = { minlat: 24.99593, minlon: 121.487511, maxlat: 25.00407, maxlon: 121.512489 };
const wide = { minlat: 24.95, minlon: 121.45, maxlat: 25.04, maxlon: 121.55 };
const plainWide = { minlat: 10, minlon: 20, maxlat: 10.09, maxlon: 20.1 };

test("v04 server: a freeway region up to 20 km downloads, an ordinary one stays at 3 km", { timeout: 60_000 }, async t => {
  const { api, created } = await startServer(t);
  const refused = await api("/osm/fetch", { bounds: wide }, 400);
  assert.match(refused.error, /不得超過 3 公里/);
  assert.match((await api("/osm/fetch", { bounds: wide, freeway: false }, 400)).error, /不得超過 3 公里/);
  const downloaded = await api("/osm/fetch", { bounds: wide, freeway: true });
  created.push(downloaded.path);
  assert.ok(downloaded.elements > 0);
  assert.match((await api("/osm/fetch", { bounds: { ...wide, maxlat: 25.3 }, freeway: true }, 400)).error, /不得超過 20 公里/);
  assert.match((await api("/osm/fetch", { bounds: wide, freeway: "yes" }, 400)).error, /高速公路/);
});

test("v04 server: a freeway region above 3 km whose snapshot has no motorway or trunk is refused", { timeout: 60_000 }, async t => {
  const { api, created } = await startServer(t);
  const refused = await api("/osm/fetch", { bounds: plainWide, freeway: true }, 422);
  assert.match(refused.error, /沒有高速公路或快速道路/);
  assert.match(refused.error, /3 公里/);
  // The same check on a snapshot that was downloaded earlier, at the preview step.
  const small = await api("/osm/fetch", { bounds: { minlat: 10, minlon: 20, maxlat: 10.01, maxlon: 20.01 } });
  created.push(small.path);
  const preview = await api("/site/preview", { bounds: plainWide, osm: small.path, freeway: true }, 422);
  assert.match(preview.error, /沒有高速公路或快速道路/);
  // Up to 3 km a freeway request needs no motorway.
  const near = await api("/site/preview", { bounds: { minlat: 10, minlon: 20, maxlat: 10.01, maxlon: 20.01 }, osm: small.path, freeway: true });
  assert.equal(near.canRun !== undefined, true);
});

test("v04 server: a freeway request is bound to the C++ core, whatever engine the client names", { timeout: 60_000 }, async t => {
  const { api, created } = await startServer(t);
  const downloaded = await api("/osm/fetch", { bounds: diamond, freeway: true });
  created.push(downloaded.path);
  const token = preview => JSON.parse(Buffer.from(preview.previewToken.split(".")[0], "base64url"));
  const freeway = await api("/site/preview", { bounds: diamond, osm: downloaded.path, freeway: true, engine: "js", trafficProfile: "mixed" });
  assert.equal(freeway.canRun, true, JSON.stringify(freeway.diagnostics));
  assert.equal(token(freeway).options.engine, "cpp");
  assert.equal(token(freeway).options.freeway, true);
  const ordinary = await api("/site/preview", { bounds: diamond, osm: downloaded.path, engine: "cpp", trafficProfile: "mixed" });
  assert.equal(token(ordinary).options.engine, undefined, "an ordinary run keeps the existing engine choice");
  assert.equal(token(ordinary).options.freeway, undefined);
});

test("v04 server: a freeway request without a C++ core is refused with no JS fallback", { timeout: 60_000 }, async t => {
  const { api } = await startServer(t, { JUNCTION_CORE_CLI: "" });
  const refused = await api("/osm/fetch", { bounds: wide, freeway: true }, 400);
  assert.match(refused.error, /C\+\+ 核心/);
  assert.match(refused.error, /不會改用 JS/);
});

test("v04 executeCore with cppOnly fails instead of falling back to the JS core", async t => {
  const dir = await mkdtemp(join(tmpdir(), "v04-t8b-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const entry = { id: "stream-corridor-manifest", kind: "stream", script: "research/corridor-cli.mjs" };
  const run = (binary, cppOnly) => {
    const saved = process.env.JUNCTION_CORE_CLI;
    if (binary) process.env.JUNCTION_CORE_CLI = binary; else delete process.env.JUNCTION_CORE_CLI;
    const logs = [];
    return executeCore({ entry, args: [join(dir, "missing-manifest.json")], cppOnly, replayPath: part => join(dir, `${part}.jsonl`),
      onLog: text => logs.push(text) }).finally(() => { process.env.JUNCTION_CORE_CLI = saved; if (saved === undefined) delete process.env.JUNCTION_CORE_CLI; });
  };
  await assert.rejects(() => run(null, true), /不會改用 JS 核心/);
  await assert.rejects(() => run("/nonexistent/junction_core_cli", true), /C\+\+ 核心無法執行.*不會改用 JS 核心/);
  // Without cppOnly the same missing core falls back to the JS CLI, which then fails on the missing manifest by itself.
  await assert.rejects(() => run("/nonexistent/junction_core_cli", false), error => !/不會改用 JS 核心/.test(error.message));
});
