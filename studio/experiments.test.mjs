// End-to-end: a real Studio server (--port 0) runs experiments through the HTTP API.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { summarize } from "./lab/stats.mjs";

const root = new URL("../", import.meta.url);

test("experiment API", { timeout: 1_800_000 }, async t => {
  // The shared native core may not match this checkout's sources; runs use whatever core the checkout resolves itself.
  const env = { ...process.env };
  delete env.JUNCTION_NATIVE_CORE;
  // A private experiments folder: the test neither sees nor touches the experiments of a real Studio.
  const dir = await mkdtemp(join(tmpdir(), "junction-experiments-"));
  env.JUNCTION_EXPERIMENTS_DIR = dir;
  // An experiment the server was stopped in the middle of: it must be listed (as interrupted) after start.
  const earlier = "exp-20200101-0000-abcd";
  await mkdir(join(dir, earlier));
  await writeFile(join(dir, earlier, "experiment.json"), JSON.stringify({
    schema: "junction-experiment-v1", id: earlier, created: "2020-01-01T00:00:00.000Z", ended: null, status: "running",
    target: { kind: "sandbox", id: "junction" }, label: "earlier", design: {}, settings: {}, points: [], total: 3,
    provenance: {}, warnings: [], sourceChanged: false, writeError: null, csvError: null,
  }));
  await writeFile(join(dir, earlier, "runs.jsonl"), "");
  const child = spawn(process.execPath, ["studio/server.mjs", "--port", "0"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const exited = once(child, "exit");
  const created = new Set();
  let base = "";
  const call = (route, init) => fetch(`${base}/studio-api${route}`, init);
  async function json(route, init) {
    const response = await call(route, init);
    const body = await response.json();
    assert.ok(response.ok, `${route} -> ${response.status} ${JSON.stringify(body)}`);
    return body;
  }
  const get = route => json(route);
  const post = async (route, body) => {
    const result = await json(route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (route === "/experiments") created.add(result.id);
    return result;
  };
  async function waitFor(check, timeoutMs = 300_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await check()) return;
      await delay(250);
    }
    throw new Error("timed out waiting for a condition");
  }
  async function waitDone(id) {
    await waitFor(async () => (await get(`/experiments/${id}?limit=1`)).experiment.status !== "running", 590_000);
    return get(`/experiments/${id}?limit=2000`);
  }

  t.after(async () => {
    for (const id of created) {
      await post(`/experiments/${id}/cancel`, {}).catch(() => {});
      await waitFor(async () => (await get(`/experiments/${id}?limit=1`)).experiment.status !== "running", 60_000).catch(() => {});
      await post(`/experiments/${id}/delete`, {}).catch(() => {});
    }
    child.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  });

  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const logger = createInterface({ input: child.stdout });
  const [line] = await Promise.race([once(logger, "line"), exited.then(() => { throw new Error(stderr); })]);
  base = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(base, line);

  const ids = async () => new Set((await get("/experiments")).experiments.map(item => item.id));

  await t.test("targets and a folder left by an earlier server", async () => {
    const { targets, defaults, maxRuns, limits } = await get("/experiment-targets");
    assert.equal(defaults.concurrency, 1);
    assert.ok(Number.isInteger(limits.maxConcurrency) && limits.maxConcurrency >= 1);
    assert.equal(typeof limits.wrapped, "boolean");
    assert.ok(targets.some(target => target.kind === "core" && target.id === "report-capacity"));
    assert.ok(targets.some(target => target.kind === "sandbox" && target.id === "junction"));
    assert.equal(typeof defaults.concurrency, "number");
    assert.equal(maxRuns, 2000);
    assert.deepEqual([...await ids()], [earlier]);
    const listed = (await get("/experiments")).experiments[0];
    assert.equal(listed.status, "interrupted");
    const opened = await get(`/experiments/${earlier}`);
    assert.equal(opened.experiment.status, "interrupted");
    // The results view warns about unreadable lines in runs.jsonl, so the count must reach the client.
    assert.equal(opened.corruptLines, 0);
    assert.equal((await call(`/experiments/${earlier}/results.csv`)).status, 200);
  });

  await t.test("report-capacity: two seeds with a repro check", { timeout: 600_000 }, async () => {
    const exp = await post("/experiments", { target: { kind: "core", id: "report-capacity" }, seeds: { list: [1, 2] }, reproCheck: true });
    assert.match(exp.id, /^exp-\d{8}-\d{4}-[0-9a-f]{4}$/);
    const { summary, runs } = await waitDone(exp.id);
    assert.equal(runs.length, 3);
    const point = summary.points[0];
    assert.equal(point.n, 2);
    assert.equal(point.reproducible, true);
    const name = summary.metricNames.find(n => n.endsWith("by_type.car.completed"));
    assert.ok(name);
    // G2: the core's own result file, with units, replaces the scraped stdout numbers.
    assert.equal(point.metrics[name].source, "result-json");
    assert.equal(point.metrics[name].unit, "count");
    assert.ok((await get("/experiments")).experiments.some(item => item.id === exp.id));
  });

  await t.test("sandbox junction: 2 demand scales x 3 seeds gives t intervals", { timeout: 600_000 }, async () => {
    const exp = await post("/experiments", { target: { kind: "sandbox", id: "junction" }, durationS: 20,
      vary: [{ key: "demandScale", values: [0.5, 1] }], seeds: { start: 1, count: 3 } });
    const { summary, runs } = await waitDone(exp.id);
    assert.equal(summary.points.length, 2);
    for (const point of summary.points) {
      const values = runs.filter(r => r.design_point === point.design_point).map(r => r.metrics.find(m => m.name === "completed").value);
      assert.equal(values.length, 3);
      const { unit, source } = point.metrics.completed;
      assert.deepEqual(point.metrics.completed, { ...summarize(values), unit, source });
    }
    // Paging: offset/limit pass through, and bad values are refused.
    const page = await get(`/experiments/${exp.id}?offset=2&limit=3`);
    assert.equal(page.runs.length, 3);
    assert.equal(page.total, 6);
    assert.equal(page.runs[0].run_id, runs[2].run_id);
    for (const query of ["offset=-1", "limit=0", "limit=2001", "limit=x", "offset=1.5"]) {
      const response = await call(`/experiments/${exp.id}?${query}`);
      assert.equal(response.status, 400, query);
    }
    const csvResponse = await call(`/experiments/${exp.id}/results.csv`);
    assert.equal(csvResponse.status, 200);
    assert.match(csvResponse.headers.get("content-type"), /^text\/csv; charset=utf-8/);
    assert.equal(csvResponse.headers.get("content-disposition"), `attachment; filename="${exp.id}.csv"`);
    assert.equal((await csvResponse.text()).trim().split(/\r?\n/).length, 7);
    const jsonl = await call(`/experiments/${exp.id}/runs.jsonl`);
    assert.equal(jsonl.status, 200);
    assert.match(jsonl.headers.get("content-disposition"), /^attachment/);
    assert.equal((await jsonl.text()).trim().split("\n").length, 6);
    // UI-1: the reproduction record and the one-file export, paired differences against a control, per-seed values.
    const reproResponse = await call(`/experiments/${exp.id}/repro.json`);
    assert.equal(reproResponse.status, 200);
    assert.match(reproResponse.headers.get("content-disposition"), /^attachment/);
    const repro = await reproResponse.json();
    assert.equal(repro.schema, "junction-repro-v1");
    assert.deepEqual(repro.seeds, [1, 2, 3]);
    assert.equal(repro.runs.length, 6);
    const exported = await (await call(`/experiments/${exp.id}/experiment-export.json`)).json();
    assert.equal(exported.schema, "junction-experiment-export-v1");
    assert.equal(exported.runs.length, 6);
    assert.deepEqual(exported.repro, repro);
    assert.equal((await get(`/experiments/${exp.id}?limit=1`)).summary.paired, null);
    const { paired } = (await get(`/experiments/${exp.id}?limit=1&baseline=0`)).summary;
    assert.equal(paired.baseline, 0);
    assert.deepEqual(paired.points.map(p => p.design_point), [1]);
    assert.equal(paired.points[0].metrics.completed.n, 3);
    const { series } = await get(`/experiments/${exp.id}?limit=1&metric=completed`);
    assert.deepEqual(series.map(entry => entry.values.length), [3, 3]);
    assert.equal((await call(`/experiments/${exp.id}?baseline=x`)).status, 400);
  });

  await t.test("package-boundary: no seed, repro check, replay and result-json metrics", { timeout: 600_000 }, async () => {
    const exp = await post("/experiments", { target: { kind: "core", id: "package-boundary" }, reproCheck: true });
    const { summary } = await waitDone(exp.id);
    const point = summary.points[0];
    assert.equal(point.n, 1);
    assert.equal(point.reproducible, true);
    assert.ok(Object.values(point.metrics).every(m => m.ci95 === null));
    const sources = new Set(Object.values(point.metrics).map(m => m.source));
    // G2: the core's result file replaces the scraped stdout and export numbers; the replay counters stay.
    assert.ok(sources.has("replay") && sources.has("result-json") && !sources.has("stdout-json"), [...sources].join());
    assert.ok(Object.values(point.metrics).filter(m => m.source === "result-json").every(m => typeof m.unit === "string" && m.unit));
  });

  await t.test("kept replays are served from the experiment folder only", { timeout: 600_000 }, async () => {
    const exp = await post("/experiments", { target: { kind: "core", id: "package-boundary" }, keepReplays: true });
    const { runs } = await waitDone(exp.id);
    const output = runs[0].outputs.find(item => item.kind === "replay");
    assert.ok(output, JSON.stringify(runs[0].outputs));
    const file = output.path.split("/").at(-1);
    const response = await call(`/experiments/${exp.id}/replays/${file}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /ndjson/);
    assert.ok((await response.text()).length > 0);
    assert.equal((await call(`/experiments/${exp.id}/replays/missing.jsonl`)).status, 404);
    for (const name of ["..%2Fexperiment.json", "x.json", "%2e%2e%2fruns.jsonl", ".jsonl"]) {
      assert.ok([400, 404].includes((await call(`/experiments/${exp.id}/replays/${name}`)).status), name);
    }
  });

  await t.test("cancel keeps finished runs; a running experiment cannot be deleted", { timeout: 300_000 }, async () => {
    const exp = await post("/experiments", { target: { kind: "sandbox", id: "junction" }, durationS: 60, concurrency: 1,
      seeds: { start: 1, count: 20 } });
    await waitFor(async () => (await get(`/experiments/${exp.id}?limit=1`)).experiment.finished >= 1);
    // Partial results are available while the experiment runs.
    const partial = await call(`/experiments/${exp.id}/results.csv`);
    assert.equal(partial.status, 200);
    assert.match((await partial.text()).split("\n")[0], /^run_id,design_point/);
    const refused = await call(`/experiments/${exp.id}/delete`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(refused.status, 409);
    await post(`/experiments/${exp.id}/cancel`, {});
    const { experiment } = await waitDone(exp.id);
    assert.equal(experiment.status, "cancelled");
    assert.ok(experiment.counts.done >= 1 && experiment.counts.cancelled >= 1);
    const csv = await (await call(`/experiments/${exp.id}/results.csv`)).text();
    assert.match(csv.split("\n")[0], /^run_id,design_point,replicate,rerun,seed,status/);
  });

  await t.test("delete removes an experiment", { timeout: 120_000 }, async () => {
    const exp = await post("/experiments", { target: { kind: "sandbox", id: "junction" }, durationS: 10, seeds: { list: [1] } });
    await waitDone(exp.id);
    const { experiments } = await post(`/experiments/${exp.id}/delete`, {});
    assert.ok(!experiments.some(item => item.id === exp.id));
    created.delete(exp.id);
    assert.equal((await call(`/experiments/${exp.id}`)).status, 404);
  });

  await t.test("rejects cross-site posts, bad ids and oversize designs", async () => {
    const design = { target: { kind: "sandbox", id: "junction" }, durationS: 10, seeds: { list: [1] } };
    const evil = await call("/experiments", { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://evil.example" },
      body: JSON.stringify(design) });
    assert.equal(evil.status, 403);
    assert.equal((await call("/experiments", { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(design) })).status, 415);
    assert.deepEqual(await ids(), new Set([earlier, ...created]));
    // An encoded slash is not a path separator to the router, and the id must still match the pattern.
    for (const id of ["..%2Fx", "nope", "exp-1", "%E0%A4%A"]) {
      assert.equal((await call(`/experiments/${id}`)).status, 400, id);
      assert.equal((await call(`/experiments/${id}/results.csv`)).status, 400, id);
    }
    assert.equal((await call("/experiments/exp-20200101-0000-ffff")).status, 404);
    assert.equal((await call("/experiments/exp-20200101-0000-ffff/results.csv")).status, 404);
    const tooMany = await call("/experiments", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: { kind: "sandbox", id: "junction" }, durationS: 10, seeds: { start: 1, count: 100 },
        vary: [{ key: "demandScale", values: Array.from({ length: 21 }, (_, index) => 0.5 + index / 20) }] }) });
    assert.equal(tooMany.status, 400);
    assert.match((await tooMany.json()).error, /上限/);
    assert.equal((await call("/experiments", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 400);
    // The experiment folders are not part of the static site.
    assert.equal((await fetch(`${base}/experiments/${earlier}/experiment.json`)).status, 404);
    assert.deepEqual(await ids(), new Set([earlier, ...created]));
  });
});

test("stopping the server mid-experiment records the unfinished runs as interrupted, not cancelled (R15)", { timeout: 120_000 }, async t => {
  const env = { ...process.env, JUNCTION_EXPERIMENTS_DIR: await mkdtemp(join(tmpdir(), "junction-experiments-")) };
  delete env.JUNCTION_NATIVE_CORE;
  t.after(() => rm(env.JUNCTION_EXPERIMENTS_DIR, { recursive: true, force: true }));
  const child = spawn(process.execPath, ["studio/server.mjs", "--port", "0"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const exited = once(child, "exit");
  t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
  const [line] = await once(createInterface({ input: child.stdout }), "line");
  const base = line.match(/http:\/\/127\.0\.0\.1:\d+/)[0];
  const response = await fetch(`${base}/studio-api/experiments`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target: { kind: "sandbox", id: "junction" }, durationS: 3600, concurrency: 1, seeds: { start: 1, count: 3 } }) });
  const { id } = await response.json();
  assert.ok(response.ok, id);
  await delay(1000); // the first run is in flight
  child.kill("SIGTERM");
  const [code] = await exited;
  assert.equal(code, 0);
  const dir = join(env.JUNCTION_EXPERIMENTS_DIR, id);
  const experiment = JSON.parse(await readFile(join(dir, "experiment.json"), "utf8"));
  assert.equal(experiment.status, "interrupted");
  const runs = (await readFile(join(dir, "runs.jsonl"), "utf8")).trim().split("\n").map(text => JSON.parse(text));
  assert.deepEqual(runs.map(run => run.status), ["interrupted", "interrupted", "interrupted"]);
});
