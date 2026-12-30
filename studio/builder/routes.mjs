// POST /studio-api/scenarios/compile and /studio-api/scenarios/run, mounted by studio/server.mjs.
//
//   body: { scenario: {...} }  the scenario file (saved to studio/scenarios/<id>/scenario.json first), or { id } to use a saved one
//   compile -> { ok, id, report, scenario_sha256, package_sha256, hashes, package_dir }
//   run     -> the same plus { stage: "compile" | "core" | "done", engine: "cpp", run: { ok, replay, replay_sha256, seconds, error? } }
//
//   GET  /studio-api/scenarios          -> { scenarios: [{ id, name, updated_at }] }  (saved scenario files, newest first)
//   GET  /studio-api/scenarios/<id>     -> { scenario, last_run }                      (last_run: the newest replay of this scenario, if any)
//   PUT  /studio-api/scenarios/<id>     body { scenario } -> { ok, id, saved_at }      (autosave of the canvas: stores the file as is, no compile)
//   GET  /studio-api/scenarios/<id>/speeds        -> { replay, lanes: { <lane id>: mean m/s } }   (newest run; empty without one; UI-4 colouring)
//   POST /studio-api/scenarios/export   body { scenario } or { id } -> the package zip (application/zip), 422 with the report when blocked
//   GET  /studio-api/scenarios/<id>/package.zip   the same for a saved scenario
//   GET  /studio-api/scenarios/pieces               -> { pieces: [{ type, name_zh, summary_zh, status, runnable }] }  (UI-7 interchange types)
//   GET  /studio-api/scenarios/pieces/form/<type>   -> { form }       the parameter form, generated from the template's input format
//   POST /studio-api/scenarios/pieces/preview       body { template, params } -> { ok, lanes, terminals, standards }  (the piece's own frame)
// A scenario that is blocked, or that the C++ core refuses, answers with ok: false and the reason (HTTP 200: the request was fine,
// the scenario was not). There is no fallback to the JS engine. Runs are serialized: one core process at a time.
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

import { replayMetrics } from "../lab/metrics.mjs";
import { buildResult } from "../lab/result.mjs";
import { compileScenario, writePackage } from "./compile.mjs";
import { buildExport } from "./export.mjs";
import { laneSpeedsFromReplay } from "./lane-speeds.mjs";
import { checkPieceParams, pieceCatalog, pieceForm, previewPiece } from "./pieces.mjs";
import { coreCli, runCore } from "./run-core.mjs";

const MAX_BODY = 2 * 1024 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("請求內容過大（上限 2 MB）。"), { status: 413 });
    chunks.push(chunk);
  }
  try { return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}; } catch { throw Object.assign(new Error("請求內容不是有效的 JSON。"), { status: 400 }); }
}

export function createBuilderRoutes({ scenariosDir, runsDir }) {
  const root = resolve(scenariosDir);
  let busy = false;

  async function load(body) {
    if (body.scenario !== undefined) {
      if (body.scenario === null || typeof body.scenario !== "object" || Array.isArray(body.scenario)) throw Object.assign(new Error("scenario 必須是物件。"), { status: 400 });
      return body.scenario;
    }
    if (typeof body.id !== "string" || !ID.test(body.id)) throw Object.assign(new Error("請提供 scenario 或合法的 id。"), { status: 400 });
    const text = await readFile(join(root, body.id, "scenario.json"), "utf8").catch(() => null);
    if (text === null) throw Object.assign(new Error(`找不到場景 ${body.id}。`), { status: 404 });
    return JSON.parse(text);
  }

  async function compile(raw) {
    const result = compileScenario(raw);
    const id = typeof raw?.id === "string" && ID.test(raw.id) ? raw.id : null;
    const summary = { ok: result.ok, id, report: result.report, scenario_sha256: result.scenario_sha256, package_sha256: result.package_sha256, hashes: result.hashes };
    if (!id) return { result, summary };
    const directory = join(root, id);
    if (!(directory + sep).startsWith(root + sep)) throw Object.assign(new Error("不合法的場景編號。"), { status: 400 });
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "scenario.json"), `${JSON.stringify(raw, null, 2)}\n`);
    await writeFile(join(directory, "report.json"), `${JSON.stringify(summary, null, 2)}\n`);
    if (result.ok) {
      writePackage(join(directory, "package"), result.files);
      summary.package_dir = `studio/scenarios/${id}/package`;
    }
    return { result, summary, directory };
  }

  async function run(raw) {
    const { result, summary, directory } = await compile(raw);
    if (!result.ok) return { ...summary, stage: "compile", engine: "cpp" };
    if (!directory) return { ...summary, ok: false, stage: "compile", engine: "cpp", run: { ok: false, error: "執行前要有合法的場景編號 id（英數字開頭，最多 64 字）。" } };
    if (busy) return { ...summary, ok: false, stage: "core", engine: "cpp", run: { ok: false, error: "已有場景正在執行，一次只跑一個（本機單核心規則）。" } };
    busy = true;
    try {
      await mkdir(runsDir, { recursive: true });
      const started = Date.now();
      const file = `${stamp()}-job-${randomUUID()}-user-scenario.jsonl`;
      const partial = join(runsDir, `${file}.partial`);
      const outcome = await runCore({ packageDir: join(directory, "package"), replayPath: partial, flags: ["--vehicle-lights"] });
      if (!outcome.ok) {
        await rm(partial, { force: true });
        return { ...summary, ok: false, stage: "core", engine: "cpp", run: { ok: false, error: outcome.error, exit_code: outcome.exit_code, interrupted: outcome.interrupted === true } };
      }
      const warnings = [];
      const metrics = await replayMetrics(partial, { onSkipped: count => warnings.push(`replay-lines-skipped:${count}`) }).catch(error => { warnings.push(`無法讀取重播指標：${error.message}`); return []; });
      const info = await stat(partial);
      const record = buildResult({
        runId: file.replace(/\.jsonl$/, ""), target: { kind: "core", entry: "user-scenario", part: raw.id },
        parameters: { scenario_sha256: summary.scenario_sha256, package_sha256: summary.package_sha256 }, requestedParameters: null, seed: raw.demand?.seed ?? null,
        status: "done", warnings, startedAt: started, endedAt: Date.now(),
        provenance: { engine: "cpp", command: [coreCli(), `studio/scenarios/${raw.id}/package`], core_cli: coreCli(), scenario_sha256: summary.scenario_sha256, package_sha256: summary.package_sha256 },
        metrics, outputs: [{ kind: "replay", path: `studio/runs/${file}`, sha256: outcome.replay_sha256, bytes: info.size }],
      });
      await writeFile(join(runsDir, file.replace(/\.jsonl$/, ".result.json")), JSON.stringify(record, null, 2));
      await rename(partial, join(runsDir, file));
      await writeFile(join(directory, "last-run.json"), `${JSON.stringify({ replay: file, replay_sha256: outcome.replay_sha256, package_sha256: summary.package_sha256 }, null, 2)}\n`);
      return { ...summary, stage: "done", engine: "cpp", run: { ok: true, replay: file, replay_sha256: outcome.replay_sha256, seconds: outcome.seconds } };
    } finally {
      busy = false;
    }
  }

  const scenarioDir = id => {
    if (!ID.test(id)) throw Object.assign(new Error("不合法的場景編號。"), { status: 400 });
    const directory = join(root, id);
    if (!(directory + sep).startsWith(root + sep)) throw Object.assign(new Error("不合法的場景編號。"), { status: 400 });
    return directory;
  };

  async function listSaved() {
    const names = await readdir(root).catch(() => []);
    const rows = [];
    for (const name of names) {
      if (!ID.test(name)) continue;
      const file = join(root, name, "scenario.json");
      const info = await stat(file).catch(() => null);
      if (!info?.isFile()) continue;
      const scenario = JSON.parse(await readFile(file, "utf8").catch(() => "null") ?? "null");
      rows.push({ id: name, name: typeof scenario?.name === "string" ? scenario.name : name, updated_at: info.mtime.toISOString() });
    }
    return rows.sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : a.id < b.id ? -1 : 1));
  }

  async function loadSaved(id) {
    const directory = scenarioDir(id);
    const text = await readFile(join(directory, "scenario.json"), "utf8").catch(() => null);
    if (text === null) throw Object.assign(new Error(`找不到場景 ${id}。`), { status: 404 });
    let scenario;
    try { scenario = JSON.parse(text); } catch { throw Object.assign(new Error(`場景 ${id} 的檔案已毀損。`), { status: 500 }); }
    const lastRun = JSON.parse(await readFile(join(directory, "last-run.json"), "utf8").catch(() => "null") ?? "null");
    return { scenario, last_run: lastRun };
  }

  async function saveDraft(id, body) {
    const directory = scenarioDir(id);
    const scenario = body.scenario;
    if (scenario === null || typeof scenario !== "object" || Array.isArray(scenario)) throw Object.assign(new Error("scenario 必須是物件。"), { status: 400 });
    if (scenario.id !== id) throw Object.assign(new Error("場景檔的 id 必須和網址相同。"), { status: 400 });
    await mkdir(directory, { recursive: true });
    const file = join(directory, "scenario.json");
    const staging = `${file}.tmp-${process.pid}-${randomUUID()}`;
    await writeFile(staging, `${JSON.stringify(scenario, null, 2)}\n`);
    await rename(staging, file);
    return { ok: true, id, saved_at: new Date().toISOString() };
  }

  async function speeds(id) {
    const { last_run: lastRun } = await loadSaved(id);
    const name = lastRun?.replay;
    if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]*\.jsonl$/.test(name)) return { replay: null, lanes: {} }; // no run yet: an empty answer, not an error
    const path = join(resolve(runsDir), name);
    if (!(await stat(path).catch(() => null))?.isFile()) return { replay: null, lanes: {} }; // the run was deleted
    return { replay: name, lanes: await laneSpeedsFromReplay(path) };
  }

  function sendZip(response, raw) {
    const out = buildExport(raw);
    if (!out.ok) { response.writeHead(422, { "Content-Type": "application/json" }); response.end(JSON.stringify({ ok: false, error: "場景有擋住的項目，無法匯出。", report: out.report })); return; }
    response.writeHead(200, { "Content-Type": "application/zip", "Content-Length": out.zip.length, "Content-Disposition": `attachment; filename="${out.filename}"`,
      "X-Package-Sha256": out.package_sha256, "Cache-Control": "no-store" });
    response.end(out.zip);
  }

  // Returns true when the route belongs to this module (and has answered).
  return async function handleBuilder(request, response, route, send) {
    if (route === "/scenarios/pieces" && request.method === "GET") { send(response, 200, { pieces: pieceCatalog() }); return true; }
    if (route.startsWith("/scenarios/pieces/form/") && request.method === "GET") {
      try { send(response, 200, { form: pieceForm(decodeURIComponent(route.slice("/scenarios/pieces/form/".length))) }); } catch (error) { send(response, 404, { error: error.message }); }
      return true;
    }
    if (route === "/scenarios/pieces/preview" && request.method === "POST") {
      const body = await readJson(request);
      const problems = checkPieceParams({ template: body.template, params: body.params });
      send(response, 200, problems.length ? { ok: false, error: problems.join("；") } : previewPiece({ template: body.template, params: body.params ?? {} }));
      return true;
    }
    if (route === "/scenarios" || route.startsWith("/scenarios/")) {
      if (route === "/scenarios" && request.method === "GET") { send(response, 200, { scenarios: await listSaved() }); return true; }
      if (request.method === "POST" && route === "/scenarios/export") { sendZip(response, await load(await readJson(request))); return true; }
      const compileOrRun = request.method === "POST" && (route === "/scenarios/compile" || route === "/scenarios/run");
      if (!compileOrRun) {
        const parts = route.split("/").slice(2);
        let id;
        try { id = decodeURIComponent(parts[0] ?? ""); } catch { throw Object.assign(new Error("不合法的場景編號。"), { status: 400 }); }
        if (parts.length === 2 && request.method === "GET" && parts[1] === "speeds") { send(response, 200, await speeds(id)); return true; }
        if (parts.length === 2 && request.method === "GET" && parts[1] === "package.zip") { sendZip(response, (await loadSaved(id)).scenario); return true; }
        if (parts.length !== 1) return false;
        if (request.method === "GET") { send(response, 200, await loadSaved(id)); return true; }
        if (request.method === "PUT") { send(response, 200, await saveDraft(id, await readJson(request))); return true; }
        return false;
      }
    }
    if (request.method !== "POST" || (route !== "/scenarios/compile" && route !== "/scenarios/run")) return false;
    const body = await readJson(request);
    const raw = await load(body);
    const answer = route === "/scenarios/compile" ? (await compile(raw)).summary : await run(raw);
    send(response, 200, answer);
    return true;
  };
}
