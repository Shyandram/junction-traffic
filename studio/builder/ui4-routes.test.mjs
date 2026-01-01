// UI-4 routes: lane speeds of the newest run, and the package zip export.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { compileScenario } from "./compile.mjs";
import { readZip } from "./package-zip.mjs";
import { createBuilderRoutes } from "./routes.mjs";

const demo = () => JSON.parse(readFileSync(new URL("./fixtures/crossing.scenario.json", import.meta.url), "utf8"));

async function withServer(work) {
  const scenariosDir = mkdtempSync(join(tmpdir(), "ui4-scen-")), runsDir = mkdtempSync(join(tmpdir(), "ui4-runs-"));
  const handler = createBuilderRoutes({ scenariosDir, runsDir });
  const send = (response, status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
  const server = createServer((request, response) => {
    const route = new URL(request.url, "http://x").pathname.slice("/studio-api".length);
    handler(request, response, route, send).then(done => { if (!done) send(response, 404, { error: "nope" }); }, error => send(response, error.status ?? 500, { error: error.message }));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const call = (method, path, body) => fetch(`http://127.0.0.1:${server.address().port}/studio-api${path}`, { method, headers: { "content-type": "application/json" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  try { await work({ call, scenariosDir, runsDir }); } finally {
    await new Promise(done => server.close(done));
    rmSync(scenariosDir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
}

test("speeds: the newest run's mean speed per lane, empty before any run", async () => {
  await withServer(async ({ call, scenariosDir, runsDir }) => {
    await call("PUT", "/scenarios/crossing-demo", { scenario: demo() });
    assert.deepEqual(await (await call("GET", "/scenarios/crossing-demo/speeds")).json(), { replay: null, lanes: {} });
    assert.equal((await call("GET", "/scenarios/nothing-here/speeds")).status, 404);
    const scene = { type: "scene", manifest: { step_ns: 1e9 }, map: { lanes: [{ id: "re:f0", centerline_m: [[0, 0, 0], [50, 0, 0]] }], stop_lines: [] } };
    const frame = t => ({ type: "frame", observation: { time_ns: t * 1e9, agents: [{ id: "v", lane_id: "re:f0", velocity_mps: [6, 0, 0], position_m: [0, 0, 0], s_m: 1, length_m: 4, yaw_rad: 0 }] }, events: [] });
    writeFileSync(join(runsDir, "run-1.jsonl"), [scene, frame(1), frame(2)].map(row => JSON.stringify(row)).join("\n"));
    writeFileSync(join(scenariosDir, "crossing-demo", "last-run.json"), JSON.stringify({ replay: "run-1.jsonl" }));
    const answer = await call("GET", "/scenarios/crossing-demo/speeds");
    assert.equal(answer.status, 200);
    const body = await answer.json();
    assert.equal(body.replay, "run-1.jsonl");
    assert.ok(Math.abs(body.lanes["re:f0"] - 6) < 1e-9);
    writeFileSync(join(scenariosDir, "crossing-demo", "last-run.json"), JSON.stringify({ replay: "../escape.jsonl" }));
    assert.deepEqual(await (await call("GET", "/scenarios/crossing-demo/speeds")).json(), { replay: null, lanes: {} }, "a replay name with a path is refused");
  });
});

test("export: POST a scenario or GET a saved one and get a zip of the compiled package; a blocked scenario answers 422 with the report", async () => {
  await withServer(async ({ call }) => {
    const posted = await call("POST", "/scenarios/export", { scenario: demo() });
    assert.equal(posted.status, 200);
    assert.equal(posted.headers.get("content-type"), "application/zip");
    assert.match(posted.headers.get("content-disposition"), /crossing-demo-package\.zip/);
    const files = readZip(Buffer.from(await posted.arrayBuffer()));
    const compiled = compileScenario(demo());
    assert.equal(files.get("crossing-demo/package/map.json").toString("utf8"), compiled.files["map.json"]);
    assert.equal(posted.headers.get("x-package-sha256"), compiled.package_sha256);

    await call("PUT", "/scenarios/crossing-demo", { scenario: demo() });
    const got = await call("GET", "/scenarios/crossing-demo/package.zip");
    assert.equal(got.status, 200);
    assert.deepEqual(readZip(Buffer.from(await got.arrayBuffer())).get("crossing-demo/package/manifest.json"), files.get("crossing-demo/package/manifest.json"));

    const blocked = demo();
    blocked.roads = [];
    const refused = await call("POST", "/scenarios/export", { scenario: blocked });
    assert.equal(refused.status, 422);
    const body = await refused.json();
    assert.equal(body.ok, false);
    assert.ok(body.report.issues.some(row => row.level === "block"));
    assert.equal((await call("GET", "/scenarios/nothing/package.zip")).status, 404);
  });
});
