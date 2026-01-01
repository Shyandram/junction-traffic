import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createBuilderRoutes } from "./routes.mjs";

const demo = () => JSON.parse(readFileSync(new URL("./fixtures/crossing.scenario.json", import.meta.url), "utf8"));

async function withServer(work) {
  const scenariosDir = mkdtempSync(join(tmpdir(), "ui3-scen-")), runsDir = mkdtempSync(join(tmpdir(), "ui3-runs-"));
  const handler = createBuilderRoutes({ scenariosDir, runsDir });
  const send = (response, status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
  const server = createServer((request, response) => {
    const route = new URL(request.url, "http://x").pathname.slice("/studio-api".length);
    handler(request, response, route, send).then(done => { if (!done) send(response, 404, { error: "nope" }); }, error => send(response, error.status ?? 500, { error: error.message }));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const call = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/studio-api${path}`, { method, headers: { "content-type": "application/json" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  try { await work({ call, scenariosDir }); } finally {
    await new Promise(done => server.close(done));
    rmSync(scenariosDir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
}

test("PUT saves the file as is (even an unfinished one) and GET gives it back", async () => {
  await withServer(async ({ call, scenariosDir }) => {
    assert.deepEqual((await call("GET", "/scenarios")).body, { scenarios: [] });
    const draft = { format: "junction-user-scenario-v1", id: "draft-1", name: "草稿", nodes: [], roads: [{ id: "broken" }] };
    const saved = await call("PUT", "/scenarios/draft-1", { scenario: draft });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.ok, true);
    assert.ok(existsSync(join(scenariosDir, "draft-1", "scenario.json")));
    assert.deepEqual(readdirSync(join(scenariosDir, "draft-1")), ["scenario.json"], "no temporary file is left");
    const loaded = await call("GET", "/scenarios/draft-1");
    assert.deepEqual(loaded.body.scenario, draft);
    assert.equal(loaded.body.last_run, null);
    const list = (await call("GET", "/scenarios")).body.scenarios;
    assert.equal(list.length, 1);
    assert.equal(list[0].id, "draft-1");
    assert.equal(list[0].name, "草稿");
    await call("PUT", "/scenarios/draft-1", { scenario: { ...draft, name: "改過" } });
    assert.equal((await call("GET", "/scenarios/draft-1")).body.scenario.name, "改過");
  });
});

test("saved scenarios are listed newest first, and a compile saves the file too", async () => {
  await withServer(async ({ call }) => {
    await call("PUT", "/scenarios/aaa", { scenario: { id: "aaa", name: "A" } });
    await new Promise(done => setTimeout(done, 20));
    await call("PUT", "/scenarios/bbb", { scenario: { id: "bbb", name: "B" } });
    assert.deepEqual((await call("GET", "/scenarios")).body.scenarios.map(row => row.id), ["bbb", "aaa"]);
    await call("POST", "/scenarios/compile", { scenario: demo() });
    const ids = (await call("GET", "/scenarios")).body.scenarios.map(row => row.id);
    assert.ok(ids.includes("crossing-demo"));
    assert.equal((await call("GET", "/scenarios/crossing-demo")).body.scenario.id, "crossing-demo");
  });
});

test("the last replay of a scenario comes back with it", async () => {
  await withServer(async ({ call, scenariosDir }) => {
    await call("PUT", "/scenarios/withrun", { scenario: { id: "withrun" } });
    writeFileSync(join(scenariosDir, "withrun", "last-run.json"), JSON.stringify({ replay: "x.jsonl", replay_sha256: "ab" }));
    assert.equal((await call("GET", "/scenarios/withrun")).body.last_run.replay, "x.jsonl");
  });
});

test("bad ids, a missing scenario, an id that does not match the file and non-objects are refused", async () => {
  await withServer(async ({ call }) => {
    assert.equal((await call("GET", "/scenarios/nothing-here")).status, 404);
    assert.equal((await call("GET", "/scenarios/..%2Fescape")).status, 400);
    assert.equal((await call("PUT", "/scenarios/..%2Fescape", { scenario: { id: "x" } })).status, 400);
    assert.equal((await call("PUT", "/scenarios/ok-id", { scenario: { id: "other" } })).status, 400);
    assert.equal((await call("PUT", "/scenarios/ok-id", { scenario: [] })).status, 400);
    assert.equal((await call("PUT", "/scenarios/ok-id", {})).status, 400);
    assert.equal((await call("GET", "/scenarios/a/b")).status, 404, "unknown shape falls through to the server's 404");
    assert.equal((await call("DELETE", "/scenarios/ok-id")).status, 404);
  });
});
