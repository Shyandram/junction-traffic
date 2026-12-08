import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createBuilderRoutes } from "./routes.mjs";

const haveCore = Boolean(process.env.JUNCTION_CORE_CLI && existsSync(process.env.JUNCTION_CORE_CLI));

async function withServer(work) {
  const scenariosDir = mkdtempSync(join(tmpdir(), "ui7-scen-")), runsDir = mkdtempSync(join(tmpdir(), "ui7-runs-"));
  const handler = createBuilderRoutes({ scenariosDir, runsDir });
  const send = (response, status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
  const server = createServer((request, response) => {
    const route = new URL(request.url, "http://x").pathname.slice("/studio-api".length);
    handler(request, response, route, send).then(done => { if (!done) send(response, 404, { error: "nope" }); }, error => send(response, error.status ?? 500, { error: error.message }));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}/studio-api`;
  const get = async path => { const response = await fetch(base + path); return { status: response.status, body: await response.json() }; };
  const post = async (path, body) => { const response = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: response.status, body: await response.json() }; };
  try { await work({ get, post, runsDir }); } finally {
    await new Promise(done => server.close(done));
    rmSync(scenariosDir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
}

const scenario = (extra = {}) => ({ format: "junction-user-scenario-v1", id: "ic-route", name: "交流道", nodes: [], roads: [], junctions: [], demand: { seed: 1, arrival: "poisson", entries: [] }, events: [],
  run: { duration_s: 30, engine: "cpp" }, pieces: [{ id: "p1", template: "diamond", params: {}, anchor: { x: 0, y: 0 } }], ...extra });

test("UI-7: the catalog lists the 12 types; the form of a type is generated; an unknown type is a plain 404", async () => {
  await withServer(async ({ get }) => {
    const catalog = await get("/scenarios/pieces");
    assert.equal(catalog.body.pieces.length, 12);
    assert.ok(catalog.body.pieces.every(row => row.name_zh && row.runnable));
    const form = await get("/scenarios/pieces/form/diamond");
    assert.equal(form.body.form.type, "diamond");
    assert.ok(form.body.form.groups.length >= 5);
    const missing = await get("/scenarios/pieces/form/roundabout");
    assert.equal(missing.status, 404);
    assert.match(missing.body.error, /roundabout/u);
  });
});

test("UI-7: the preview answers with lanes and the standards rows; bad keys and unbuildable sets answer ok: false in words", async () => {
  await withServer(async ({ post }) => {
    const ok = await post("/scenarios/pieces/preview", { template: "diamond", params: {} });
    assert.equal(ok.body.ok, true);
    assert.ok(ok.body.lanes.length > 20 && ok.body.standards.summary.pass > 100);
    const typo = await post("/scenarios/pieces/preview", { template: "diamond", params: { "mainline.nope": 1 } });
    assert.equal(typo.body.ok, false);
    assert.match(typo.body.error, /mainline\.nope/u);
    const bad = await post("/scenarios/pieces/preview", { template: "diamond", params: { level_separation_m: 3 } });
    assert.equal(bad.body.ok, false);
    assert.match(bad.body.error, /沒辦法產生/u);
  });
});

test("UI-7: compile answers with the standards rows of the piece", async () => {
  await withServer(async ({ post }) => {
    const answer = await post("/scenarios/compile", { scenario: scenario({ pieces: [{ id: "p1", template: "trumpet", params: {}, anchor: { x: 0, y: 0 } }] }) });
    assert.equal(answer.body.ok, true);
    assert.equal(answer.body.report.pieces[0].standards.summary.fail, 2);
    assert.equal(answer.body.report.summary.warn, 1);
  });
});

test("UI-7: run puts a diamond on the C++ core and writes a replay with vehicles", { skip: !haveCore }, async () => {
  await withServer(async ({ post, runsDir }) => {
    const answer = await post("/scenarios/run", { scenario: scenario() });
    assert.equal(answer.body.ok, true, JSON.stringify(answer.body.run ?? answer.body.report?.issues));
    assert.equal(answer.body.engine, "cpp");
    const frames = readFileSync(join(runsDir, answer.body.run.replay), "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(line => line.type === "frame");
    assert.ok(frames.length > 200 && frames.some(frame => frame.observation.agents.length > 10));
  });
});
