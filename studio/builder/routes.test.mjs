import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createBuilderRoutes } from "./routes.mjs";

const demo = () => JSON.parse(readFileSync(new URL("./fixtures/crossing.scenario.json", import.meta.url), "utf8"));
const haveCore = Boolean(process.env.JUNCTION_CORE_CLI && existsSync(process.env.JUNCTION_CORE_CLI));

async function withServer(work, { core } = {}) {
  const scenariosDir = mkdtempSync(join(tmpdir(), "ui2-scen-")), runsDir = mkdtempSync(join(tmpdir(), "ui2-runs-"));
  const handler = createBuilderRoutes({ scenariosDir, runsDir });
  const send = (response, status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
  const server = createServer((request, response) => {
    const route = new URL(request.url, "http://x").pathname.slice("/studio-api".length);
    handler(request, response, route, send).then(done => { if (!done) send(response, 404, { error: "nope" }); }, error => send(response, error.status ?? 500, { error: error.message }));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const post = async (path, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/studio-api${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const saved = process.env.JUNCTION_CORE_CLI;
  if (core === false) delete process.env.JUNCTION_CORE_CLI;
  try { await work({ post, scenariosDir, runsDir }); } finally {
    if (saved !== undefined) process.env.JUNCTION_CORE_CLI = saved;
    await new Promise(done => server.close(done));
    rmSync(scenariosDir, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  }
}

test("compile saves the scenario, writes the package and answers with the hashes", async () => {
  await withServer(async ({ post, scenariosDir }) => {
    const first = await post("/scenarios/compile", { scenario: demo() });
    assert.equal(first.status, 200);
    assert.equal(first.body.ok, true);
    assert.equal(first.body.id, "crossing-demo");
    assert.equal(first.body.report.summary.block, 0);
    for (const file of ["manifest.json", "map.json", "arrivals.json", "signals.json"]) assert.ok(existsSync(join(scenariosDir, "crossing-demo", "package", file)), file);
    assert.ok(existsSync(join(scenariosDir, "crossing-demo", "scenario.json")));
    const second = await post("/scenarios/compile", { id: "crossing-demo" });
    assert.deepEqual(second.body.hashes, first.body.hashes);
    assert.equal(second.body.package_sha256, first.body.package_sha256);
  });
});

test("a blocked scenario answers ok:false with its reasons and writes no package", async () => {
  await withServer(async ({ post, scenariosDir }) => {
    const scenario = demo();
    scenario.ego = { road: "rw", direction: "backward", lane_index: 0, s_m: 5000, speed_mps: 8, destination: "e" };
    const answer = await post("/scenarios/compile", { scenario });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.ok, false);
    assert.ok(answer.body.report.issues.some(row => row.code === "position_not_on_lane"));
    assert.equal(existsSync(join(scenariosDir, "crossing-demo", "package")), false);
    const run = await post("/scenarios/run", { scenario });
    assert.equal(run.body.stage, "compile");
    assert.equal(run.body.ok, false);
  });
});

test("malformed requests are refused", async () => {
  await withServer(async ({ post }) => {
    assert.equal((await post("/scenarios/compile", {})).status, 400);
    assert.equal((await post("/scenarios/compile", { id: "../etc" })).status, 400);
    assert.equal((await post("/scenarios/compile", { id: "missing" })).status, 404);
    assert.equal((await post("/scenarios/compile", { scenario: [] })).status, 400);
    const badId = demo();
    badId.id = "../evil";
    const answer = await post("/scenarios/compile", { scenario: badId });
    assert.equal(answer.body.ok, false);
    assert.equal(answer.body.id, null, "a bad id is never used as a folder name");
  });
});

test("without the C++ core a run says so and does not fall back", async () => {
  await withServer(async ({ post, runsDir }) => {
    const answer = await post("/scenarios/run", { scenario: demo() });
    assert.equal(answer.body.ok, false);
    assert.equal(answer.body.stage, "core");
    assert.equal(answer.body.engine, "cpp");
    assert.match(answer.body.run.error, /JUNCTION_CORE_CLI/);
    assert.deepEqual(readdirSync(runsDir), []);
  }, { core: false });
});

test("with the C++ core a run writes a protocol-1 replay and a result record tagged cpp", { skip: !haveCore && "JUNCTION_CORE_CLI is not set" }, async () => {
  await withServer(async ({ post, runsDir }) => {
    const scenario = demo();
    scenario.run.duration_s = 30;
    const answer = await post("/scenarios/run", { scenario });
    assert.equal(answer.body.ok, true, JSON.stringify(answer.body.run));
    assert.equal(answer.body.stage, "done");
    const replay = join(runsDir, answer.body.run.replay);
    const lines = readFileSync(replay, "utf8").split("\n").filter(Boolean);
    const scene = JSON.parse(lines[0]);
    assert.equal(scene.type, "scene");
    assert.equal(scene.protocol_version, 1);
    assert.ok(lines.length > 100);
    assert.ok(lines.slice(1).some(line => JSON.parse(line).observation.agents.length > 0), "vehicles appear in the frames");
    const record = JSON.parse(readFileSync(replay.replace(/\.jsonl$/, ".result.json"), "utf8"));
    assert.equal(record.provenance.engine, "cpp");
    assert.equal(record.target.entry, "user-scenario");
    assert.equal(record.outputs[0].sha256, answer.body.run.replay_sha256);
    assert.deepEqual(readdirSync(runsDir).filter(name => name.endsWith(".partial")), []);
  });
});

test("a core refusal is passed through as the core said it, with no replay left behind", async () => {
  const fake = join(mkdtempSync(join(tmpdir(), "ui2-fake-")), "fake-core.sh");
  writeFileSync(fake, "#!/bin/sh\necho 'Unsupported corridor controls: conflict must join controlled movements a, b' >&2\nexit 1\n");
  chmodSync(fake, 0o755);
  const saved = process.env.JUNCTION_CORE_CLI;
  process.env.JUNCTION_CORE_CLI = fake;
  try {
    await withServer(async ({ post, runsDir }) => {
      const answer = await post("/scenarios/run", { scenario: demo() });
      assert.equal(answer.body.ok, false);
      assert.equal(answer.body.stage, "core");
      assert.equal(answer.body.run.exit_code, 1);
      assert.match(answer.body.run.error, /conflict must join controlled movements a, b/);
      assert.deepEqual(readdirSync(runsDir), []);
    });
  } finally {
    if (saved === undefined) delete process.env.JUNCTION_CORE_CLI; else process.env.JUNCTION_CORE_CLI = saved;
    rmSync(join(fake, ".."), { recursive: true, force: true });
  }
});

test("a run without a usable scenario id answers ok:false instead of failing the request", async () => {
  await withServer(async ({ post, runsDir }) => {
    const scenario = demo();
    delete scenario.id;
    const answer = await post("/scenarios/run", { scenario });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.ok, false);
    assert.equal(answer.body.stage, "compile");
    assert.deepEqual(readdirSync(runsDir), []);
  });
});
