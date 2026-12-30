// Junction Studio service: serves the studio UI, launches core entry points from the catalog,
// proxies the live core server under /core/, and stores JSONL runs in studio/runs/.
// Run with: node studio/server.mjs [--port 4400]
import { jobStep } from "./job-step.mjs";
import { driveTitle, placeRun } from "./run-place.mjs";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { createServer as createNetServer } from "node:net";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { createBuilderRoutes } from "./builder/routes.mjs";
import { laneName } from "./js/place-junctions.js";
import { planSiteScenario, previewSiteScenario, readSiteSnapshot } from "../research/site-scenario.mjs";
import { DETAIL_LIMIT_M, marginBounds, overpassQuery, removeContactTags, simulationSource } from "../research/site-overpass.mjs";
import { CORE_CATALOG, findEntry } from "./catalog.mjs";
import { OSM_DIR, ROOT, buildArgs, effectiveParameters, findFiles, freewayContext, inside, regionSelection, validateSitePath, withArgs } from "./core-args.mjs";
import { hasFreewayRoad, REGION_LIMIT_M, regionSize } from "./js/region-bounds.js";
import { geocode, OSM_USER_AGENT } from "./geocode.mjs";
import { PLACES, placeById } from "./js/places.js";
import { placeForSnapshot } from "./js/vehicle-mix.js";
import { createCoreSandboxRoutes, createSessionManager } from "./core-session.mjs";
import { createSandboxPackages } from "./builder/sandbox-open.mjs";
import { runSignals } from "./place-run.mjs";
import { createPlaceDrive } from "./place-drive.mjs";
import { createPlaceLive, placePackage } from "./place-live.mjs";
import { createMapRoutes } from "./map-routes.mjs";
import { cppBinary, executeCore, killTree, runNode, waitExit } from "./lab/execute.mjs";
import { replayMetrics } from "./lab/metrics.mjs";
import { gitInfo, nativeCoreHash, sha256File, sourceFingerprint } from "./lab/provenance.mjs";
import { buildResult, recordSummary } from "./lab/result.mjs";
import { EXPERIMENT_ID, ExperimentRunner, toCsv } from "./lab/runner.mjs";
import { EXAMPLE_DESIGNS, createScenarioSource } from "./lab/scenario-source.mjs";
import { DEFAULTS, MAX_RUNS, listPresets, listTargets, publicLimits } from "./lab/targets.mjs";
import { expandShortLink, isShortLink, parseSite, siteImportClock } from "./site-input.mjs";

const STUDIO = dirname(fileURLToPath(import.meta.url));
const RUNS = join(STUDIO, "runs");
// Experiment folders live in studio/experiments unless JUNCTION_EXPERIMENTS_DIR names another absolute path (tests use a
// temporary one so they never touch, or depend on, the experiments of a real Studio).
const DEFAULT_EXPERIMENTS = join(STUDIO, "experiments");
const EXPERIMENTS = process.env.JUNCTION_EXPERIMENTS_DIR ? resolve(process.env.JUNCTION_EXPERIMENTS_DIR) : DEFAULT_EXPERIMENTS;
if (process.env.JUNCTION_EXPERIMENTS_DIR && !isAbsolute(process.env.JUNCTION_EXPERIMENTS_DIR)) {
  throw new Error("JUNCTION_EXPERIMENTS_DIR must be an absolute path.");
}
const PHYSICS = join(ROOT, "physics");
const LIBRARY = join(ROOT, "library");
const MEDIA_PRIVATE = resolve(process.env.JUNCTION_MEDIA_PRIVATE_DIR ?? join(STUDIO, "media-private"));
// JUNCTION_OVERPASS_URL points the region download at another Overpass-compatible service (a mirror, or a local stand-in for demos).
const OVERPASS = process.env.JUNCTION_OVERPASS_URL || "https://overpass-api.de/api/interpreter";
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".jsonl": "application/x-ndjson; charset=utf-8",
  ".jpg": "image/jpeg", ".webm": "video/webm", ".mp4": "video/mp4",
};
const LOG_LIMIT = 400;
const SITE_PREVIEW_KEY = randomBytes(32);

let live = null; // { entry, options, port, child, status, logs, startedAt }
const jobs = new Map(); // id -> { id, entry, options, status, logs, outputs, startedAt, endedAt, child }
let jobCounter = 0;
// User scenarios (compile and run through the C++ core only); the folder is local and not under version control.
const SCENARIOS = process.env.JUNCTION_SCENARIOS_DIR ? resolve(process.env.JUNCTION_SCENARIOS_DIR) : join(STUDIO, "scenarios");
const scenarioSource = createScenarioSource({ scenariosDir: SCENARIOS });
const experiments = new ExperimentRunner({ root: ROOT, dir: EXPERIMENTS, scenarios: scenarioSource });
const builderRoutes = createBuilderRoutes({ scenariosDir: SCENARIOS, runsDir: RUNS });
const mapRoutes = createMapRoutes({ root: ROOT });
// Core sandbox sessions (v0.6 T2): one junction_core_cli child per session. The packages come from the sandbox exporter (T3), written
// under a server-made temp root. `shutdown` disposes the sessions and the packages; no signal handler is added here.
const sessions = createSessionManager({ coreCli: () => cppBinary() });
const sandboxPackages = createSandboxPackages();
const coreSandboxRoutes = createCoreSandboxRoutes({ manager: sessions, packageFor: sandboxPackages.packageFor, readBody });
let placeLive = null; // made on first use: RUNS is declared above
let placeDrive = null;

function unpublishedRuns() {
  return new Set([...jobs.values()].filter(job => job.endedAt === null).flatMap(job => job.outputs));
}

function send(response, status, body, type = "application/json; charset=utf-8") {
  const payload = type.startsWith("application/json") ? JSON.stringify(body) : body;
  response.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  response.end(payload);
}

async function readBody(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) throw Object.assign(new Error("Request body too large."), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("請求內容不是有效的 JSON。"), { status: 400 });
  }
}

// The service listens on loopback only, but a browser can still be steered at it: DNS rebinding sends a foreign
// Host header, and any web page can POST to 127.0.0.1 without a CORS preflight. Accept loopback host names only
// (any port, so SSH port forwarding keeps working) and writes only from this same origin.
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
function rejectRequest(request, path) {
  const host = request.headers.host ?? "";
  let hostname = null;
  try { hostname = new URL(`http://${host}`).hostname; } catch { /* malformed Host header */ }
  if (!LOOPBACK_HOSTS.has(hostname)) return { status: 421, error: "只接受以 127.0.0.1 或 localhost 開啟的 Studio。" };
  if (request.method === "GET" || request.method === "HEAD") return null;
  const origin = request.headers.origin;
  if (origin !== undefined && origin !== `http://${host}`) return { status: 403, error: "不接受來自其他網站的操作。" };
  const type = String(request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (path.startsWith("/studio-api/") && request.method === "POST" && type !== "application/json") {
    return { status: 415, error: "請以 application/json 傳送。" };
  }
  return null;
}

function pushLog(target, text) {
  for (const line of String(text).split(/\r?\n/)) {
    if (!line) continue;
    target.logs.push(line);
    if (target.logs.length > LOG_LIMIT) target.logs.shift();
  }
}

async function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolvePort(port));
    });
  });
}

async function stopLive() {
  if (!live) return;
  const { child } = live;
  live.status = "stopping";
  if (child.exitCode === null) {
    // runNode children lead their own process group; the group goes, so nothing the core started is left behind.
    killTree(child, "SIGTERM");
    await Promise.race([waitExit(child), new Promise(done => setTimeout(done, 3000))]);
    // A core that ignores SIGTERM would otherwise keep running unseen after Studio forgets it.
    if (child.exitCode === null && child.signalCode === null) {
      killTree(child, "SIGKILL");
      await Promise.race([waitExit(child), new Promise(done => setTimeout(done, 1000))]);
    }
  }
  live = null;
}

async function startLive(entry, options) {
  await stopLive();
  const args = await buildArgs(entry, options);
  const port = await freePort();
  const state = { entry, options, port, status: "starting", logs: [], startedAt: Date.now() };
  const log = chunk => pushLog(state, chunk);
  state.child = runNode([entry.script, ...withArgs(args, ["--port", String(port)])], { onStdout: log, onStderr: log });
  state.child.on("close", code => {
    if (live === state) {
      state.status = "exited";
      pushLog(state, `核心服務已結束（代碼 ${code}）。`);
    }
  });
  live = state;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (state.status === "exited") throw Object.assign(new Error(state.logs.at(-2) || "核心服務啟動失敗。"), { status: 500 });
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/state`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) {
        state.status = "running";
        return liveSummary();
      }
    } catch { /* not ready yet */ }
    await new Promise(done => setTimeout(done, 200));
  }
  await stopLive();
  throw Object.assign(new Error("核心服務沒有在 20 秒內回應。"), { status: 504 });
}

function liveSummary() {
  if (!live) return null;
  return { id: live.entry.id, label: live.entry.label, options: live.options, status: live.status,
    port: live.port, startedAt: live.startedAt, logs: live.logs.slice(-40) };
}

function jobSummary(job, withLogs = false) {
  return {
    id: job.id, entry: job.entry.id, label: job.entry.label, kind: job.entry.kind, options: job.options,
    status: job.status, startedAt: job.startedAt, endedAt: job.endedAt, outputs: job.endedAt === null ? [] : job.outputs, bytes: job.bytes,
    ...(job.engine && { engine: job.engine }),
    ...(jobStep(job) && { step: jobStep(job) }),
    ...(job.error && { error: job.error }),
    ...(withLogs ? { logs: job.logs.slice(-200), report: job.report } : {}),
  };
}

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
}

const resultRecordName = file => file.replace(/\.jsonl$/, ".result.json");
const legacyRecordName = file => file.replace(/\.jsonl$/, ".studio.json");

// Git state is cached for a minute so a burst of jobs does not run git for each one.
const GIT_CACHE_MS = 60_000;
let gitCache = null;
function cachedGitInfo() {
  if (!gitCache || Date.now() - gitCache.at > GIT_CACHE_MS) gitCache = { at: Date.now(), promise: gitInfo(ROOT) };
  return gitCache.promise;
}

// Never rejects: a part that cannot be determined is recorded as null with a warning, so the run still gets a record.
async function collectProvenance() {
  const warnings = [];
  const attempt = (label, work, fallback) => work().catch(error => {
    warnings.push(`無法取得${label}：${error.message}`);
    return fallback;
  });
  const [git, source, native] = await Promise.all([
    attempt("git 狀態", cachedGitInfo, { commit: null, dirty: null }),
    attempt("原始碼指紋", () => sourceFingerprint(ROOT), { sha256: null }),
    attempt("原生核心雜湊", () => nativeCoreHash(), null),
  ]);
  return { provenance: { git_commit: git.commit, git_dirty: git.dirty, source_sha256: source.sha256, native_core_sha256: native }, warnings };
}

// junction-result-v1 record for one published replay: what produced it, with which settings and code, and what it
// measured. Lists read their titles from it. A failure here is logged and never fails the job.
async function writeRunResult(job, replay, provenance) {
  const file = basename(replay.path);
  try {
    const { provenance: collected, warnings: shared } = await provenance;
    // The job's provenance (and its warnings) is shared by all of its replays; each record gets its own list.
    const warnings = [...shared];
    const onSkipped = count => warnings.push(`replay-lines-skipped:${count}`);
    const metrics = await replayMetrics(replay.path, { onSkipped }).catch(error => {
      warnings.push(`無法讀取重播指標：${error.message}`);
      return [];
    });
    const [sha256, info] = await Promise.all([sha256File(replay.path), stat(replay.path)]);
    const requested = job.options !== null && typeof job.options === "object" && !Array.isArray(job.options) ? job.options : {};
    // The values the core ran with (catalog defaults included); the seed is null only for entries without one.
    const parameters = effectiveParameters(job.entry, requested);
    const seed = Number.isFinite(parameters.seed) ? parameters.seed : null;
    // A package replay is reproduced by its export command; the corridor-cli argv only streams that export.
    // A replay streamed by the C++ core starts with the binary itself (replay.engine === "cpp"), not "node".
    const launcher = replay.engine === "cpp" ? [] : ["node"];
    const commands = replay.exportArgs ? { command: ["node", ...replay.exportArgs], replay_command: [...launcher, ...replay.args] }
      : { command: [...launcher, ...replay.args], replay_command: null };
    const record = buildResult({
      runId: file.replace(/\.jsonl$/, ""), target: { kind: "core", entry: job.entry.id, part: replay.part },
      parameters, requestedParameters: requested, seed, status: "done", warnings,
      startedAt: job.startedAt, endedAt: Date.now(),
      provenance: { ...collected, ...commands, engine: replay.engine ?? "js" },
      metrics, outputs: [{ kind: "replay", path: `studio/runs/${file}`, sha256, bytes: info.size }],
    });
    await writeFile(join(RUNS, resultRecordName(file)), JSON.stringify(record, null, 2));
  } catch (error) {
    pushLog(job, `無法寫入結果紀錄 ${resultRecordName(file)}：${error.message}`);
  }
}

async function runJob(job, args) {
  const { entry } = job;
  // The job id keeps jobs started within the same second apart.
  const exportDir = entry.kind === "package" ? join(RUNS, `${stamp()}-${job.id}-${entry.id}-package`) : null;
  // Started with the job so hashing the sources overlaps the core run.
  const provenance = entry.kind === "report" ? null : collectProvenance();
  const replays = [];
  let failure = null;
  try {
    const result = await executeCore({
      entry, args, exportDir,
      // Optional per-run engine ("cpp" or "js"); JUNCTION_CORE_CLI alone also selects the C++ core (see lab/execute.mjs).
      engine: ["cpp", "js"].includes(job.options?.engine) ? job.options.engine : undefined,
      // A freeway region (v0.4 Task 8b) runs on the C++ core only.
      cppOnly: job.options?.freeway === true,
      nativeFlags: ["--vehicle-lights"],
      // A replay is listed as an output from the moment its file can exist, so unpublishedRuns() hides it
      // until the job has ended and its record is written.
      replayPath: part => {
        const file = `${stamp()}-${job.id}-${part}.jsonl`;
        job.outputs.push(file);
        return join(RUNS, file);
      },
      onChild: child => { job.child = child; },
      onLog: text => pushLog(job, String(text)),
      onBytes: (count, chunk) => {
        job.bytes += count;
        for (let i = chunk ? chunk.indexOf(10) : -1; i >= 0; i = chunk.indexOf(10, i + 1)) job.frames = (job.frames ?? 0) + 1;
      },
      onExpect: frames => { job.expected = frames; job.frames = 0; },
      onEngine: engine => { job.engine = engine; },
      onReplay: replay => replays.push(replay),
      isCancelled: () => job.status === "cancelled",
    });
    if (entry.kind === "report") job.report = result.stdout;
    if (entry.id === "package-site" && job.status !== "cancelled") await writeSiteRecord(job, exportDir, args);
  } catch (error) {
    if (entry.kind === "report" && typeof error.stdout === "string") job.report = error.stdout;
    failure = error;
  } finally {
    // Keep only replays that were published (a failed or cancelled stream removed its draft) and record each one.
    const published = [];
    for (const file of job.outputs) if (await stat(join(RUNS, file)).then(info => info.isFile(), () => false)) published.push(file);
    job.outputs = published;
    for (const file of published) {
      const replay = replays.find(item => basename(item.path) === file) ?? { path: join(RUNS, file), part: null, args: [] };
      await writeRunResult(job, replay, provenance);
    }
    // Status and end time change together, as clients read outputs once a job stops running.
    if (job.status !== "cancelled") {
      if (failure) {
        job.status = "failed";
        job.error = failure.message;
        pushLog(job, failure.message);
      } else job.status = "done";
    }
    job.endedAt = Date.now();
    job.child = null;
  }
}

async function startJob(entry, options, id = `job-${++jobCounter}`) {
  const args = await buildArgs(entry, options);
  const job = { id, entry, options, status: "running", logs: [], outputs: [], bytes: 0,
    startedAt: Date.now(), endedAt: null, child: null, report: null };
  jobs.set(job.id, job);
  // Keep the in-memory job list bounded; finished jobs' outputs stay listed under runs/.
  for (const [id, old] of jobs) {
    if (jobs.size <= 200) break;
    if (old.status !== "running") jobs.delete(id);
  }
  runJob(job, args);
  return jobSummary(job);
}

// Human-readable title for a replay: the catalog case, its chosen options, and when it was started. Runs made
// before records existed are recognised from the file name "<yyyymmdd>-<hhmmss>-<job id>-<entry id>[-part].jsonl".
function describeRun(name, record) {
  let entry = record?.entry ? findEntry(record.entry) : null;
  let rest = record?.part ?? null;
  let created = record?.created ?? null;
  const match = name.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-job-(?:\d+|[0-9a-f-]{36})-(.+)\.jsonl$/u);
  if (match) {
    created ??= `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`;
    rest ??= match[7];
    entry ??= CORE_CATALOG.filter(row => rest === row.id || rest.startsWith(`${row.id}-`))
      .sort((a, b) => b.id.length - a.id.length)[0] ?? null;
  }
  if (record?.entry === "user-scenario") return { title: "自訂場景", entry: "user-scenario", ...(record.part ? { detail: record.part } : {}), ...(created ? { created } : {}) };
  if (!entry) return created ? { created } : {};
  const details = [];
  for (const option of entry.options ?? []) {
    const value = record?.options?.[option.key];
    if (value === undefined || value === "" || option.type === "osm-file" || option.type === "coordinate") continue;
    details.push(option.labels?.[value] ?? String(value));
  }
  // Packages stream one replay per manifest; the part after "<entry>-" names which one (often the entry id again).
  const part = rest?.startsWith(`${entry.id}-`) ? rest.slice(entry.id.length + 1) : "";
  if (part && part !== entry.id && !details.includes(part)) details.push(part);
  return { title: entry.label, entry: entry.id, ...(details.length ? { detail: details.join("・") } : {}), ...(created ? { created } : {}) };
}

async function listRuns() {
  await mkdir(RUNS, { recursive: true });
  const directory = await readdir(RUNS);
  const hidden = unpublishedRuns();
  const names = directory.filter(name => name.endsWith(".jsonl") && !hidden.has(name));
  // Site packages record which OSM snapshot each replay was cut from (studio-run.json): Studio attaches it as scenery.
  const snapshots = new Map();
  const sites = new Map();
  // Replays of a listed place are called by its name (studio/run-place.mjs), the drives from them too.
  const places = new Map(), driven = new Map();
  for (const directory of (await readdir(RUNS, { withFileTypes: true })).filter(entry => entry.isDirectory() && entry.name.endsWith("-package"))) {
    const record = await readFile(join(RUNS, directory.name, "studio-run.json"), "utf8").then(JSON.parse).catch(() => null);
    for (const output of record?.outputs ?? []) {
      const name = output.path.replace(/^studio\/runs\//, "");
      if (record.snapshot?.path) snapshots.set(name, record.snapshot.path);
      const origin = record.input?.parsed?.origin;
      const profile = record.settings?.trafficProfile;
      const profiles = findEntry("package-site")?.options.find(option => option.key === "trafficProfile")?.labels ?? {};
      const detail = [origin && `${origin.lat.toFixed(5)}, ${origin.lon.toFixed(5)}`, profile && (profiles[profile] ?? profile)].filter(Boolean);
      const known = placeRun(record, PLACES);
      if (known) places.set(name, known);
      if (detail.length) sites.set(name, detail.join("・"));
    }
  }
  // Co-simulation replays (cosim/) name their snapshot in a sidecar "<name>.run.json".
  for (const name of names) {
    const sidecar = await readFile(join(RUNS, name.replace(/\.jsonl$/, ".run.json")), "utf8").then(JSON.parse).catch(() => null);
    if (typeof sidecar?.osm === "string" && !snapshots.has(name)) snapshots.set(name, sidecar.osm);
    if (sidecar?.driven_by_hand) {
      driven.set(name, sidecar); // saved from a drive (studio/place-drive.mjs)
    }
  }
  const runs = await Promise.all(names.map(async name => {
    const info = await stat(join(RUNS, name));
    // junction-result-v1 records first; replays from before them keep a "<name>.studio.json" record.
    const read = file => readFile(join(RUNS, file), "utf8").then(JSON.parse).catch(() => null);
    const record = recordSummary(await read(resultRecordName(name)) ?? await read(legacyRecordName(name)));
    return { name, bytes: info.size, modified: info.mtimeMs, ...describeRun(name, record),
      ...(record?.engine ? { engine: record.engine } : {}),
      ...(sites.has(name) ? { detail: sites.get(name) } : {}),
      ...(snapshots.has(name) ? { osm: snapshots.get(name) } : {}),
      ...places.get(name),
      // A drive is at the place of its map, else at that of the replay it was started from.
      ...(driven.has(name) && driveTitle(name, driven.get(name), PLACES, places.get(driven.get(name).source_run)?.title)) };
  }));
  return runs.sort((a, b) => b.modified - a.modified);
}

function proxyCore(request, response, path) {
  if (!live || live.status !== "running") return send(response, 503, { error: "核心服務尚未啟動。" });
  const upstream = httpRequest({
    host: "127.0.0.1", port: live.port, method: request.method, path,
    headers: { "content-type": request.headers["content-type"] ?? "application/json" },
  }, reply => {
    response.writeHead(reply.statusCode, { "Content-Type": reply.headers["content-type"] ?? "application/json", "Cache-Control": "no-store" });
    reply.pipe(response);
  });
  upstream.on("error", () => send(response, 502, { error: "無法連到核心服務。" }));
  request.pipe(upstream);
}

// OSM snapshots usable by the site generator: core fixtures and snapshots downloaded through the studio.
async function listOsm() {
  const fixtures = await findFiles(name => name === "osm.json", join(ROOT, "research", "fixtures"));
  await mkdir(OSM_DIR, { recursive: true });
  const downloaded = (await readdir(OSM_DIR)).filter(name => name.endsWith(".json")).map(name => `studio/runs/osm/${name}`);
  return [...downloaded.reverse(), ...fixtures];
}

// Provenance records (--source-record) and engineering cross-sections (--cross-sections) kept next to core fixtures.
async function listSiteData() {
  const fixtures = join(ROOT, "research", "fixtures");
  return {
    // Only records that sit beside an OSM snapshot (other fixtures keep traffic-data sources.json files).
    sources: (await findFiles(name => name === "sources.json" || name.endsWith(".sources.json"), fixtures))
      .filter(path => existsSync(resolve(ROOT, dirname(path), "osm.json"))),
    cross_sections: await findFiles(name => name === "cross-sections.json" || name.endsWith(".cross-sections.json"), fixtures),
    vertical_profiles: await findFiles(name => /^vertical-profiles.*\.json$/.test(name) || name.endsWith(".vertical-profiles.json"), fixtures),
  };
}

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

// Run record written into every site package: what was typed, how it was understood, which snapshot and
// records went in (with hashes), the exact core command, and the hashes of the replays it produced.
async function writeSiteRecord(job, directory, args) {
  const option = key => job.entry.options.find(item => item.key === key);
  const value = key => job.options[key] ?? option(key)?.default;
  const pathOf = key => (value(key) ? resolve(ROOT, String(value(key))) : null);
  const describe = async path => (path ? { path: relative(ROOT, path).split(sep).join("/"), sha256: await sha256File(path) } : null);
  const outputs = await Promise.all(job.outputs.map(async name => ({ path: `studio/runs/${name}`, sha256: await sha256File(join(RUNS, name)) })));
  const manifest = await readFile(join(directory, "manifest.json"), "utf8").then(JSON.parse).catch(() => null);
  const generation = manifest?.generation ?? {};
  const record = {
    schema_version: "studio-site-run-v1",
    created_at: new Date().toISOString(),
    input: job.options.bounds ? { text: JSON.stringify(job.options.bounds),
      parsed: { ...regionSelection(job.options.bounds, freewayContext(job.options)), input: "bounds" } } :
      { text: job.options.submittedSite ?? String(value("site")), parsed: parseSite(String(value("site")), Number(value("half")) || 150) },
    snapshot: { ...await describe(pathOf("osm")), ...(job.options.originalOsm && { original_path: job.options.originalOsm }) },
    source_record: await describe(pathOf("sourceRecord")),
    cross_sections: await describe(pathOf("crossSections")),
    vertical_profiles: await describe(pathOf("verticalProfiles")),
    settings: { ...(job.options.bounds ? { bounds: job.options.bounds } : { half_size_m: Number(value("half")) }),
      ...(job.options.freeway === true && { freeway_region: true }),
      seed: generation.seed, trips: generation.trips,
      traffic_profile: generation.traffic_profile ?? "single",
      ...(generation.demand && { demand: generation.demand }),
      ...(value("startTime") && { turn_calendar: { start_time: value("startTime"), time_zone: value("timeZone") } }),
      ...Object.fromEntries(["vehicles_per_hour", "motorcycle_percent", "motorcycle_mix", "clearance_seconds", "closure", "crash", "crash_lane_id", "crash_kmh"]
        .filter(key => generation[key] !== undefined).map(key => [key, generation[key]])),
      ...Object.fromEntries(["routeFrom", "routeTo", "walkFrom", "walkTo", "walkCrossing", "walkSignal", "refugeCapacity", "drivingSide", "pedestrians", "pedestrianRules"]
        .filter(key => value(key)).map(key => [key, String(value(key))])) },
    command: ["node", job.entry.script, ...withArgs(args, [job.entry.exportFlag ?? "--export", relative(ROOT, directory).split(sep).join("/")])],
    replay_command: "node research/corridor-cli.mjs <package>/manifest.json" +
      (generation.crash ? " --actions <package>/actions.jsonl" : ""),
    manifest_source: manifest?.source ?? manifest?.map?.import_metadata?.source ?? null,
    model_status: manifest?.generation?.model_status ?? null,
    assumptions: "docs/map-site-generation.md#現有模型假設",
    outputs,
  };
  await writeFile(join(directory, "studio-run.json"), JSON.stringify(record, null, 2));
  pushLog(job, `已寫入執行紀錄 ${relative(ROOT, join(directory, "studio-run.json"))}`);
}

function boxAround(lat, lon, metres) {
  const dLat = metres / 111320;
  const dLon = metres / (111320 * Math.cos(lat * Math.PI / 180));
  return { minlat: +(lat - dLat).toFixed(6), minlon: +(lon - dLon).toFixed(6), maxlat: +(lat + dLat).toFixed(6), maxlon: +(lon + dLon).toFixed(6) };
}

// Legacy square requests retain a margin around the selected area.
// Only the bounding box is sent to the Overpass service; triggered explicitly from the UI.
function squareSnapshotBounds(lat, lon, half) {
  if (!Number.isFinite(lat) || Math.abs(lat) > 85 || !Number.isFinite(lon) || Math.abs(lon) > 180 || !(half >= 50 && half <= 1500)) {
    throw Object.assign(new Error("座標或範圍無效（半寬 50～1500 公尺）。"), { status: 400 });
  }
  const bounds = boxAround(lat, lon, half * 1.25);
  if (bounds.minlon < -180 || bounds.maxlon > 180) {
    throw Object.assign(new Error("匯入範圍跨越日期變更線。請縮小半寬或移動選址。"), { status: 400 });
  }
  return bounds;
}

// v0.4 Task 8b: the region panel's "高速公路區域" choice. Only `true` asks for it; it needs the C++ core and never falls back to JS.
function freewayRequest(freeway) {
  if (freeway === undefined || freeway === false) return false;
  if (freeway !== true) throw Object.assign(new Error("「高速公路區域」需為是或否。"), { status: 400 });
  if (!cppBinary("cpp")) {
    throw Object.assign(new Error("高速公路區域只在 C++ 核心執行，目前未設定 C++ 核心，不會改用 JS 核心。"), { status: 400 });
  }
  return true;
}

// A region above 3 km is allowed up to 20 km only when the snapshot has a motorway or trunk.
function assertFreewayRoad(elements, bounds) {
  if (regionSize(bounds).longest > REGION_LIMIT_M && !hasFreewayRoad(elements)) {
    throw Object.assign(new Error(`框選範圍內沒有高速公路或快速道路，仍適用 ${REGION_LIMIT_M / 1000} 公里上限。請縮小範圍，或取消「高速公路區域」。`), { status: 422 });
  }
}

async function fetchOsm({ lat, lon, half_size_m: half = 300, bounds: selection, freeway }) {
  const asFreeway = freewayRequest(freeway) && selection !== undefined;
  const rectangle = selection === undefined ? null : regionSelection(selection, asFreeway ? freewayContext({ freeway: true }) : {});
  const bounds = rectangle?.bounds ?? squareSnapshotBounds(lat, lon, half);
  // The scenery reaches past the chosen area (site-overpass.mjs); a very large one is fetched as before, without scenery detail.
  const drawn = marginBounds(bounds, rectangle?.bounds ?? boxAround(lat, lon, half));
  const detail = regionSize(drawn).longest <= DETAIL_LIMIT_M;
  const query = overpassQuery(detail ? drawn : bounds, { detail });
  const response = await fetch(OVERPASS, { method: "POST", body: new URLSearchParams({ data: query }),
    headers: { "User-Agent": OSM_USER_AGENT }, signal: AbortSignal.timeout(120000) }).catch(cause => {
    throw Object.assign(new Error("無法下載 OpenStreetMap 快照，可稍後重試或選用本機快照。", { cause }), { status: 502 });
  });
  if (!response.ok) throw Object.assign(new Error(`地圖資料服務（Overpass）暫時無法使用（回應 ${response.status}），請稍後再試，或改選本機快照。`), { status: 502 });
  const raw = Buffer.from(await response.arrayBuffer());
  const data = JSON.parse(raw.toString("utf8"));
  if (data.remark) throw Object.assign(new Error(`Overpass 未完成：${data.remark}`), { status: 502 });
  const removed = removeContactTags(data.elements ?? []);
  // Provenance travels inside the snapshot (read by research/site-scenario.mjs as `source`): where and when it
  // came from, the exact query and the hash of the raw response.
  const snapshot = { version: 0.6, generator: data.generator ?? "overpass", bounds, ...(detail && { drawn_bounds: drawn }), ...(data.osm3s ? { osm3s: data.osm3s } : {}),
    source: { url: OVERPASS, method: "POST", query, downloaded_at: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      raw_sha256: createHash("sha256").update(raw).digest("hex"), attribution: "© OpenStreetMap contributors", license: "ODbL-1.0",
      license_url: "https://opendatacommons.org/licenses/odbl/1-0/", requested_by: "junction-studio", removed_contact_tags: removed,
      walker_demand: "area" },
    elements: data.elements ?? [] };
  if (asFreeway) assertFreewayRoad(simulationSource(snapshot).elements, bounds);
  await mkdir(OSM_DIR, { recursive: true });
  const center = rectangle?.origin ?? { lat, lon };
  const size = rectangle ? "region" : `${Math.round(half)}m`;
  const name = `${stamp()}-${center.lat.toFixed(5)}_${center.lon.toFixed(5)}-${size}-${randomUUID()}.json`;
  await writeFile(join(OSM_DIR, name), JSON.stringify(snapshot));
  return { path: `studio/runs/osm/${name}`, elements: snapshot.elements.length, bounds };
}

async function siteImportOptions({ site: value, half = 300, bounds, drivingSide, osm, trafficProfile = "single", seed = 42,
  trips, vehiclesPerHour, motorcyclePercent, clearanceSeconds, durationSeconds, crashKmh, crashLaneId, startTime, timeZone, freeway, pedestrians, pedestrianRules, demand },
  { allowSnapshotCenter = false } = {}) {
  // The client's own `engine` is never read: C++ is chosen by `freeway` or by pedestrians being on, nothing else.
  const asFreeway = freewayRequest(freeway) && bounds !== undefined;
  const rectangle = bounds === undefined ? null : regionSelection(bounds, asFreeway ? freewayContext({ freeway: true }) : {});
  const clock = siteImportClock(startTime, timeZone);
  const entry = findEntry("package-site");
  const halfOption = entry.options.find(option => option.key === "half");
  half = Number(half);
  if (!rectangle && (!Number.isFinite(half) || half < halfOption.min || half > halfOption.max)) {
    throw Object.assign(new Error(`半寬需為 ${halfOption.min}～${halfOption.max} 公尺。`), { status: 400 });
  }
  // Left out (or ""), the side is the place's (research/driving-side.mjs), and stays left out so the run resolves it the same way.
  if (drivingSide !== undefined && !["", "right", "left"].includes(drivingSide)) {
    throw Object.assign(new Error("請指定靠右或靠左通行。"), { status: 400 });
  }
  if (!entry.options.find(option => option.key === "trafficProfile").values.includes(trafficProfile)) {
    throw Object.assign(new Error("交通案例不在可選範圍。"), { status: 400 });
  }
  const walkLevels = entry.options.find(option => option.key === "pedestrians").values;
  if (pedestrians !== undefined && pedestrians !== "" && !walkLevels.includes(pedestrians)) {
    throw Object.assign(new Error("行人量不在可選範圍。"), { status: 400 });
  }
  if (demand !== undefined && demand !== "" && !entry.options.find(option => option.key === "demand").values.includes(demand)) {
    throw Object.assign(new Error("車流量不在可選範圍。"), { status: 400 });
  }
  if (pedestrianRules !== undefined && !entry.options.find(option => option.key === "pedestrianRules").values.includes(pedestrianRules)) {
    throw Object.assign(new Error("行人規則不在可選範圍。"), { status: 400 });
  }
  const walking = pedestrians && pedestrians !== "none";
  const controls = { seed, trips, vehiclesPerHour, motorcyclePercent, clearanceSeconds, durationSeconds, crashKmh };
  for (const [key, input] of Object.entries(controls)) {
    if (input === undefined) continue;
    const { min, max, label } = entry.options.find(option => option.key === key);
    if (!Number.isSafeInteger(input) || input < min || input > max) {
      throw Object.assign(new Error(`「${label}」需為 ${min}～${max} 的整數。`), { status: 400 });
    }
  }
  if (clearanceSeconds !== undefined && !["closure", "crash"].includes(trafficProfile)) {
    throw Object.assign(new Error("清場時間適用於定時封道與雙車追撞案例。"), { status: 400 });
  }
  if (crashKmh !== undefined || crashLaneId !== undefined) {
    const pattern = new RegExp(`^(?:${entry.options.find(option => option.key === "crashLaneId").pattern})$`);
    if (trafficProfile !== "crash" || crashLaneId !== undefined && (typeof crashLaneId !== "string" || !pattern.test(crashLaneId))) {
      throw Object.assign(new Error("請在雙車追撞案例指定有效事故車道和初速。"), { status: 400 });
    }
  }
  const submittedSite = rectangle ? "" : String(value ?? "").trim();
  if (submittedSite.length > 2048) throw Object.assign(new Error("輸入過長。"), { status: 400 });
  let site = rectangle ? `${rectangle.origin.lat.toFixed(10)},${rectangle.origin.lon.toFixed(10)}` :
    isShortLink(submittedSite) ? await expandShortLink(submittedSite) : submittedSite;
  let snapshotBytes;
  if (!site && osm && allowSnapshotCenter) {
    const path = await validateSitePath(osm, "圖資來源");
    snapshotBytes = await readSiteSnapshot(path);
    const { bounds } = JSON.parse(snapshotBytes);
    if (bounds && [bounds.minlat, bounds.maxlat, bounds.minlon, bounds.maxlon].every(Number.isFinite)) {
      site = `${((bounds.minlat + bounds.maxlat) / 2).toFixed(6)},${((bounds.minlon + bounds.maxlon) / 2).toFixed(6)}`;
    }
  }
  const area = rectangle ?? { origin: { ...parseSite(site, half).origin, elevation_m: 0 }, half_size_m: half };
  if (!osm) osm = (await fetchOsm(rectangle ? { bounds: area.bounds, ...(asFreeway && { freeway: true }) } : { ...area.origin, half_size_m: half })).path;
  const mapPath = await validateSitePath(osm, "圖資來源");
  if (allowSnapshotCenter) osm = relative(ROOT, mapPath).split(sep).join("/");
  const sourcePath = join(dirname(mapPath), "sources.json");
  // A snapshot of a known place carries that place's motorcycle-share record (its country default, or its own value).
  const knownPlace = placeForSnapshot(relative(ROOT, mapPath).split(sep).join("/")) ?? placeForSnapshot(osm);
  // The crossings around the roads are where cars stop, with pedestrians or without: a known place's, or the file beside the snapshot.
  const beside = join(dirname(mapPath), "surroundings.json");
  const walkSource = knownPlace?.surroundings ??
    (basename(mapPath) === "osm.json" && existsSync(beside) ? relative(ROOT, beside).split(sep).join("/") : undefined);
  const options = { site, osm, ...(knownPlace && { vehicleMixPlace: knownPlace.id }), ...(rectangle ? { bounds: area.bounds } : { half }), ...(drivingSide && { drivingSide }), trafficProfile,
    ...(demand && demand !== "none" && { demand }),
    ...(asFreeway && { freeway: true, engine: "cpp" }),
    // Only the C++ core has the crowd on a crossing.
    ...(walking && { pedestrians, pedestrianRules: pedestrianRules ?? "new", engine: "cpp" }),
    ...(walkSource && { walkSource }),
    ...controls, ...(crashLaneId !== undefined && { crashLaneId }),
    ...(clock && { startTime: clock.start_time, timeZone: clock.time_zone }),
    ...(submittedSite && submittedSite !== site ? { submittedSite } : {}) };
  if ((allowSnapshotCenter || inside(join(ROOT, "research", "fixtures"), mapPath)) && basename(mapPath) === "osm.json" && existsSync(sourcePath)) {
    options.sourceRecord = relative(ROOT, sourcePath).split(sep).join("/");
  }
  return { options, area, snapshotBytes };
}

async function readSiteImportInputs(options, selectedSnapshot) {
  const [snapshotBytes, sourceBytes, walkBytes] = await Promise.all([selectedSnapshot ?? readSiteSnapshot(resolve(ROOT, options.osm)),
    options.sourceRecord && readSiteSnapshot(resolve(ROOT, options.sourceRecord)),
    options.walkSource && readSiteSnapshot(resolve(ROOT, options.walkSource))]);
  return { snapshotBytes, sourceBytes, walkBytes, snapshotSha: sha256(snapshotBytes), sourceSha: sourceBytes ? sha256(sourceBytes) : null,
    walkSha: walkBytes ? sha256(walkBytes) : null };
}

function sitePreviewSignature(encoded) {
  return createHmac("sha256", SITE_PREVIEW_KEY).update(encoded).digest();
}

async function previewSite(body) {
  try {
    const { options, area, snapshotBytes: selectedSnapshot } = await siteImportOptions(body, { allowSnapshotCenter: true });
    const { snapshotBytes, sourceBytes, walkBytes, snapshotSha, sourceSha, walkSha } = await readSiteImportInputs(options, selectedSnapshot);
    if (options.freeway) assertFreewayRoad(simulationSource(JSON.parse(snapshotBytes)).elements, area.bounds);
    const plan = planSiteScenario(snapshotBytes, area, { drivingSide: options.drivingSide, pedestrians: options.pedestrians, pedestrianRules: options.pedestrianRules, demand: options.demand,
      ...(walkBytes && { walkSource: walkBytes }),
      trafficProfile: options.trafficProfile, includeOverview: true, sourceRecord: sourceBytes && JSON.parse(sourceBytes),
      ...(options.startTime && { turnCalendar: { start_time: options.startTime, time_zone: options.timeZone } }) });
    const preview = previewSiteScenario(plan, { ...options, mixPlace: options.vehicleMixPlace && placeById(options.vehicleMixPlace) });
    const encoded = Buffer.from(JSON.stringify({ options, snapshotSha, sourceSha, walkSha })).toString("base64url");
    return { ...preview, area, site: options.site,
      ...(preview.crash_lanes && { crash_lane_names: Object.fromEntries(preview.crash_lanes.map(id => [id, laneName(plan.map, id)]).filter(([, name]) => name)) }), drivingSide: plan.map.import_metadata.driving_side, trafficProfile: options.trafficProfile,
      ...(plan.turnCalendar && { turnCalendar: plan.turnCalendar }),
      snapshot: { path: options.osm, sha256: snapshotSha }, source: plan.map.import_metadata.source,
      sourceRecord: options.sourceRecord ? { path: options.sourceRecord, sha256: sourceSha } : null,
      overview: plan.overview, roads: plan.map.lanes.map(lane => lane.centerline_m),
      ...(preview.canRun && { previewToken: `${encoded}.${sitePreviewSignature(encoded).toString("base64url")}` }) };
  } catch (error) {
    throw Object.assign(error, { status: error.status ?? 422 });
  }
}

async function importPreview(body, id) {
  const stale = () => Object.assign(new Error("預覽已過期。請重新預覽目前設定和快照。"), { status: 409 });
  if (Object.keys(body).length !== 1 || typeof body.previewToken !== "string") throw stale();
  const [encoded, signature, extra] = body.previewToken.split(".");
  if (!encoded || !signature || extra !== undefined) throw stale();
  const supplied = Buffer.from(signature, "base64url");
  const expected = sitePreviewSignature(encoded);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw stale();
  const { options, snapshotSha, sourceSha, walkSha } = JSON.parse(Buffer.from(encoded, "base64url"));
  const inputs = await readSiteImportInputs(options).catch(() => { throw stale(); });
  if (inputs.snapshotSha !== snapshotSha || inputs.sourceSha !== sourceSha || inputs.walkSha !== walkSha) throw stale();

  // Pin the verified bytes for the CLI and for replay scenery even if the selected files later change.
  const directory = join(OSM_DIR, id);
  const osmPath = join(directory, "osm.json");
  const sourcePath = join(directory, "sources.json");
  await mkdir(directory, { recursive: true });
  try {
    await writeFile(osmPath, inputs.snapshotBytes);
    if (inputs.sourceBytes) await writeFile(sourcePath, inputs.sourceBytes);
    const walkPath = join(directory, "surroundings.json");
    if (inputs.walkBytes) await writeFile(walkPath, inputs.walkBytes);
    return await startJob(findEntry("package-site"), { ...options, originalOsm: options.osm,
      osm: relative(ROOT, osmPath).split(sep).join("/"),
      ...(inputs.sourceBytes && { sourceRecord: relative(ROOT, sourcePath).split(sep).join("/") }),
      ...(inputs.walkBytes && { walkSource: relative(ROOT, walkPath).split(sep).join("/") }) }, id);
  } catch (error) {
    await rm(directory, { force: true, recursive: true });
    throw error;
  }
}

// One scene at a time from one preview: while its job is being made or runs, asking again answers with that job. The
// run button stays pressable after a press, and each further press would have started another whole scene.
const importing = new Map(); // previewToken -> the job's summary, as a promise
async function importPreviewOnce(body, id) {
  const key = Object.keys(body).length === 1 && typeof body.previewToken === "string" ? body.previewToken : null;
  const pending = key && importing.get(key);
  if (pending) {
    const summary = await pending, job = jobs.get(summary.id);
    if (job?.status === "running") return jobSummary(job);
    if (importing.get(key) === pending) importing.delete(key);
    return importPreviewOnce(body, id);
  }
  const made = importPreview(body, id);
  if (key) {
    importing.set(key, made);
    made.catch(() => importing.delete(key));
  }
  return made;
}

async function importSite(body) {
  // Independently launched Studio processes can write to the same runs directory.
  const id = `job-${randomUUID()}`;
  if (Object.hasOwn(body, "previewToken")) return importPreviewOnce(body, id);
  const { options, area } = await siteImportOptions(body);
  if (options.freeway) assertFreewayRoad(simulationSource(JSON.parse(await readSiteSnapshot(resolve(ROOT, options.osm)))).elements, area.bounds);
  return startJob(findEntry("package-site"), options, id);
}

const places = () => (placeLive ??= createPlaceLive({ runs: RUNS, manager: sessions }));
const drives = () => (placeDrive ??= createPlaceDrive({ runs: RUNS, coreCli: () => cppBinary() }));

async function serveFile(response, target) {
  const info = await stat(target).catch(() => null);
  if (!info?.isFile()) return send(response, 404, { error: "Not found" });
  response.writeHead(200, { "Content-Type": TYPES[extname(target)] ?? "application/octet-stream", "Cache-Control": "no-cache" });
  createReadStream(target).pipe(response);
}

const REPLAY_FILE = /^[A-Za-z0-9._-]+\.jsonl$/;
const badRequest = message => Object.assign(new Error(message), { status: 400 });

// A query integer written as plain digits only ("1.5", "-1" and "1e3" are refused rather than rounded).
function queryInteger(url, key, fallback, min, max) {
  const text = url.searchParams.get(key);
  if (text === null) return fallback;
  const value = /^\d{1,9}$/.test(text) ? Number(text) : NaN;
  if (!(value >= min && value <= max)) throw badRequest(`「${key}」需為 ${min}～${max} 的整數。`);
  return value;
}

function sendDownload(response, info, target, type, name) {
  response.writeHead(200, { "Content-Type": type, "Content-Length": info.size, "Cache-Control": "no-store",
    "Content-Disposition": `attachment; filename="${name}"`, "X-Content-Type-Options": "nosniff" });
  createReadStream(target).pipe(response);
}

// GET /studio-api/experiments/<id>[/results.csv | /runs.jsonl | /repro.json | /experiment-export.json | /replays/<file> | /series/<run id>.json]
async function serveExperiment(response, url, rest) {
  const [rawId, kind, file, ...extra] = rest.split("/");
  let id;
  try { id = decodeURIComponent(rawId); } catch { throw badRequest("實驗編號無效。"); }
  if (!EXPERIMENT_ID.test(id)) throw badRequest("實驗編號無效。");
  if (!experiments.list().some(item => item.id === id)) return send(response, 404, { error: "找不到實驗。" });
  const folder = join(EXPERIMENTS, id);
  if (kind === undefined) {
    const offset = queryInteger(url, "offset", 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = queryInteger(url, "limit", 500, 1, MAX_RUNS);
    const baseline = url.searchParams.has("baseline") ? queryInteger(url, "baseline", 0, 0, MAX_RUNS) : undefined;
    const metric = url.searchParams.get("metric") || undefined;
    const { experiment, runs, total, summary, corruptLines, series } = await experiments.get(id, { offset, limit, baseline, metric });
    return send(response, 200, { experiment, runs, total, summary, corruptLines, ...(series && { series }) });
  }
  if (extra.length) return send(response, 404, { error: "Not found" });
  if (kind === "results.csv" && file === undefined) {
    const target = join(folder, "results.csv");
    const info = await stat(target).catch(() => null);
    const type = "text/csv; charset=utf-8";
    const name = `${id}.csv`;
    if (info?.isFile()) return sendDownload(response, info, target, type, name);
    // A running experiment has no results.csv yet: build it from the records so far.
    const records = [];
    let experiment = null;
    for (let offset = 0; ; offset += MAX_RUNS) {
      const page = await experiments.get(id, { offset, limit: MAX_RUNS });
      experiment = page.experiment;
      records.push(...page.runs);
      if (offset + MAX_RUNS >= page.total) break;
    }
    const csv = Buffer.from(toCsv(experiment, records));
    response.writeHead(200, { "Content-Type": type, "Content-Length": csv.length, "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="${name}"`, "X-Content-Type-Options": "nosniff" });
    return response.end(csv);
  }
  // The reproduction record and the one-file export are built from the records as they are, so they work while it runs too.
  if ((kind === "repro.json" || kind === "experiment-export.json") && file === undefined) {
    const data = Buffer.from(`${JSON.stringify(kind === "repro.json" ? await experiments.repro(id) : await experiments.exportData(id), null, 2)}\n`);
    response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Content-Length": data.length, "Cache-Control": "no-store",
      "Content-Disposition": `attachment; filename="${id}-${kind}"`, "X-Content-Type-Options": "nosniff" });
    return response.end(data);
  }
  if (kind === "runs.jsonl" && file === undefined) {
    const target = join(folder, "runs.jsonl");
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) return send(response, 404, { error: "找不到紀錄檔。" });
    return sendDownload(response, info, target, TYPES[".jsonl"], `${id}.jsonl`);
  }
  // The time series of one run of a custom-scenario experiment (computed from its replay when the run finished).
  if (kind === "series" && file !== undefined) {
    const match = /^(r\d{4,})\.json$/.exec(file);
    if (!match) throw badRequest("時間序列檔名無效。");
    const target = join(folder, "series", file);
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) return send(response, 404, { error: "找不到時間序列。" });
    return send(response, 200, JSON.parse(await readFile(target, "utf8")));
  }
  if (kind === "replays" && file !== undefined) {
    let name;
    try { name = decodeURIComponent(file); } catch { throw badRequest("重播檔名無效。"); }
    if (!REPLAY_FILE.test(name)) throw badRequest("重播檔名無效。");
    const directory = join(folder, "replays");
    const target = resolve(directory, name);
    if (!inside(directory, target)) throw badRequest("重播檔名無效。");
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) return send(response, 404, { error: "找不到重播。" });
    return sendDownload(response, info, target, TYPES[".jsonl"], name);
  }
  return send(response, 404, { error: "Not found" });
}

// POST /studio-api/experiments/<id>/cancel and /delete
async function changeExperiment(response, rest) {
  const [rawId, action, ...extra] = rest.split("/");
  let id;
  try { id = decodeURIComponent(rawId); } catch { throw badRequest("實驗編號無效。"); }
  if (!EXPERIMENT_ID.test(id)) throw badRequest("實驗編號無效。");
  if (extra.length || (action !== "cancel" && action !== "delete")) return send(response, 404, { error: "Not found" });
  if (!experiments.list().some(item => item.id === id)) return send(response, 404, { error: "找不到實驗。" });
  if (action === "cancel") return send(response, 200, experiments.cancel(id));
  await experiments.remove(id);
  return send(response, 200, { experiments: experiments.list() });
}

// Static file with single-range support (video seeking needs 206 answers). A range the file cannot satisfy gets 416.
function sendStatic(request, response, target, info) {
  const type = TYPES[extname(target)] ?? "application/octet-stream";
  const range = /^bytes=(\d*)-(\d*)$/.exec(request?.headers?.range ?? "");
  if (!range || (!range[1] && !range[2])) {
    response.writeHead(200, { "Content-Type": type, "Content-Length": info.size, "Accept-Ranges": "bytes", "Cache-Control": "no-cache" });
    return createReadStream(target).pipe(response);
  }
  const start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
  if (start > end || start >= info.size) {
    response.writeHead(416, { "Content-Range": `bytes */${info.size}` });
    return response.end();
  }
  response.writeHead(206, { "Content-Type": type, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${info.size}`,
    "Accept-Ranges": "bytes", "Cache-Control": "no-cache" });
  return createReadStream(target, { start, end }).pipe(response);
}

async function serveStatic(response, path, request) {
  if (path.startsWith("/physics/")) {
    const target = resolve(PHYSICS, "." + decodeURIComponent(path.slice("/physics".length)));
    if (!inside(PHYSICS, target)) return send(response, 404, { error: "Not found" });
    return serveFile(response, target);
  }
  // The parameter library is imported by the browser the same way as physics/.
  if (path.startsWith("/library/")) {
    const target = resolve(LIBRARY, "." + decodeURIComponent(path.slice("/library".length)));
    if (!inside(LIBRARY, target)) return send(response, 404, { error: "Not found" });
    return serveFile(response, target);
  }
  // How-to clips that must stay out of the public copy (third-party meshes and textures in the picture) live in studio/media-private/
  // and answer for /media/ file by file; a copy of the repository without that folder serves studio/media/.
  if (path.startsWith("/media/")) {
    const own = resolve(MEDIA_PRIVATE, "." + decodeURIComponent(path.slice("/media".length)));
    const info = inside(MEDIA_PRIVATE, own) ? await stat(own).catch(() => null) : null;
    if (info?.isFile()) return sendStatic(request, response, own, info);
  }
  const target = resolve(STUDIO, "." + (path === "/" ? "/index.html" : decodeURIComponent(path)));
  if (!inside(STUDIO, target) || relative(STUDIO, target).split(sep)[0] === "runs" ||
    inside(DEFAULT_EXPERIMENTS, target) || inside(EXPERIMENTS, target)) return send(response, 404, { error: "Not found" });
  const info = await stat(target).catch(() => null);
  if (!info?.isFile()) return send(response, 404, { error: "Not found" });
  return sendStatic(request, response, target, info);
}

async function handle(request, response) {
  const url = new URL(request.url, "http://127.0.0.1");
  const path = url.pathname;
  const rejected = rejectRequest(request, path);
  if (rejected) return send(response, rejected.status, { error: rejected.error });
  if (path.startsWith("/core/")) return proxyCore(request, response, path.slice(5) + url.search);
  if (!path.startsWith("/studio-api/")) {
    if (request.method !== "GET") return send(response, 405, { error: "Method not allowed" });
    return serveStatic(response, path, request);
  }
  const route = path.slice("/studio-api".length);
  // User scenarios: compile and run (POST), list and load (GET), autosave (PUT). The module answers only its own routes.
  if ((route === "/scenarios" || route.startsWith("/scenarios/")) && await builderRoutes(request, response, route, send)) return;
  if (route.startsWith("/map/") && await mapRoutes(request, response, route, send)) return;
  if (route.startsWith("/core-sandbox/") && await coreSandboxRoutes(request, response, route, send)) return;
  if (request.method === "GET") {
    if (route === "/status") {
      return send(response, 200, {
        node: process.version, root: ROOT, live: liveSummary(),
        jobs: [...jobs.values()].map(job => jobSummary(job)).reverse(), runs: await listRuns(),
      });
    }
    if (route === "/catalog") return send(response, 200, { catalog: CORE_CATALOG });
    if (route === "/experiment-targets") return send(response, 200, { targets: [...listTargets(), ...await scenarioSource.listTargets()], defaults: DEFAULTS, maxRuns: MAX_RUNS, limits: publicLimits(), presets: listPresets(), examples: EXAMPLE_DESIGNS });
    if (route === "/experiments") return send(response, 200, { experiments: experiments.list() });
    if (route.startsWith("/experiments/")) return serveExperiment(response, url, route.slice("/experiments/".length));
    if (route === "/osm") return send(response, 200, { files: await listOsm(), siteData: await listSiteData() });
    if (route.startsWith("/osm-file/")) {
      // Read an OSM snapshot for the scenery layer (fixtures or downloaded snapshots only).
      const path = resolve(ROOT, decodeURIComponent(route.slice("/osm-file/".length)));
      if (!(inside(join(ROOT, "research", "fixtures"), path) || inside(OSM_DIR, path)) || extname(path) !== ".json") {
        return send(response, 400, { error: "Invalid snapshot." });
      }
      return serveFile(response, path);
    }
    if (route === "/manifests") {
      return send(response, 200, { manifests: await findFiles(name => name === "manifest.json") });
    }
    if (route === "/checkpoints") {
      return send(response, 200, { files: await findFiles((name, full) => name.endsWith(".json") && name !== "manifest.json" &&
        /checkpoint|baseline|resume/i.test(full)) });
    }
    if (route.startsWith("/jobs/")) {
      const job = jobs.get(route.slice(6));
      return job ? send(response, 200, jobSummary(job, true)) : send(response, 404, { error: "找不到工作。" });
    }
    // Whether a replay can be carried on (a lane closed while it goes), and the progress of getting to that moment.
    if (route.startsWith("/runs/") && route.endsWith("/place")) {
      const found = await placePackage(RUNS, decodeURIComponent(route.slice(6, -6)));
      return send(response, 200, found.reason ? { reason: found.reason } : { ok: true });
    }
    if (route.startsWith("/runs/") && route.endsWith("/drive")) return send(response, 200, await drives().available(decodeURIComponent(route.slice(6, -6))));
    if (route.startsWith("/place-drive/jobs/")) return send(response, 200, drives().job(route.slice("/place-drive/jobs/".length)));
    if (route.startsWith("/place-live/jobs/")) return send(response, 200, places().job(route.slice("/place-live/jobs/".length)));
    // The signal programme of the package that made a place replay (the floating junction card reads it).
    if (route.startsWith("/runs/") && route.endsWith("/signals")) {
      return send(response, 200, await runSignals(RUNS, decodeURIComponent(route.slice(6, -8))) ?? { document: null });
    }
    if (route.startsWith("/runs/")) {
      const name = decodeURIComponent(route.slice(6));
      const target = resolve(RUNS, name);
      if (!inside(RUNS, target) || !name.endsWith(".jsonl")) return send(response, 400, { error: "Invalid run." });
      if (unpublishedRuns().has(basename(target))) return send(response, 409, { error: "重播仍在產生。" });
      const info = await stat(target).catch(() => null);
      if (!info?.isFile()) return send(response, 404, { error: "找不到重播。" });
      response.writeHead(200, { "Content-Type": TYPES[".jsonl"], "Content-Length": info.size, "Cache-Control": "no-store" });
      return createReadStream(target).pipe(response);
    }
    return send(response, 404, { error: "Not found" });
  }
  if (request.method === "DELETE" && route.startsWith("/place-drive/")) return send(response, 200, drives().close(route.slice("/place-drive/".length)));
  if (request.method === "POST") {
    const body = await readBody(request);
    if (route === "/live/start") {
      const entry = findEntry(body.id);
      if (entry?.kind !== "live") return send(response, 400, { error: "未知的即時場景。" });
      return send(response, 200, await startLive(entry, body.options));
    }
    if (route === "/geocode") return send(response, 200, await geocode(body));
    if (route === "/osm/fetch") return send(response, 200, await fetchOsm(body));
    if (route === "/site/preview") return send(response, 200, await previewSite(body));
    if (route === "/site/import") return send(response, 200, await importSite(body));
    if (route === "/site/parse") {
      // { value, expand? } → parsed site; short links are expanded only when the user asks (expand: true).
      let value = String(body.value ?? "").trim();
      if (value.length > 2048) return send(response, 400, { error: "輸入過長。" });
      if (isShortLink(value)) {
        if (!body.expand) return send(response, 200, { short: true });
        value = await expandShortLink(value);
      }
      return send(response, 200, { ...parseSite(value), value });
    }
    if (route === "/live/stop") {
      await stopLive();
      return send(response, 200, { live: null });
    }
    if (route === "/jobs") {
      const entry = findEntry(body.id);
      if (!entry || entry.kind === "live") return send(response, 400, { error: "未知的工作。" });
      return send(response, 200, await startJob(entry, body.options));
    }
    if (route.startsWith("/jobs/") && route.endsWith("/cancel")) {
      const job = jobs.get(route.slice(6, -7));
      if (!job) return send(response, 404, { error: "找不到工作。" });
      if (job.status === "running") {
        job.status = "cancelled";
        if (job.child) killTree(job.child, "SIGTERM");
      }
      return send(response, 200, jobSummary(job));
    }
    if (route === "/experiments") return send(response, 200, await experiments.create(body));
    if (route.startsWith("/experiments/")) return changeExperiment(response, route.slice("/experiments/".length));
    if (route === "/place-drive/ends") return send(response, 200, await drives().ends(body));
    if (route === "/place-drive/start") return send(response, 200, await drives().start(body));
    if (route.startsWith("/place-drive/") && route.endsWith("/step")) return send(response, 200, await drives().step(route.slice(13, -5), body));
    if (route.startsWith("/place-drive/") && route.endsWith("/save")) return send(response, 200, await drives().save(route.slice(13, -5)));
    if (route === "/place-live/open") return send(response, 200, places().start(body));
    if (route.startsWith("/place-live/jobs/") && route.endsWith("/cancel")) return send(response, 200, places().cancel(route.slice(17, -7)));
    if (route.startsWith("/place-live/") && route.endsWith("/closures")) return send(response, 200, places().change(route.slice(12, -9), body));
    if (route === "/runs/delete") {
      const target = resolve(RUNS, String(body.name ?? ""));
      if (!inside(RUNS, target) || !String(body.name).endsWith(".jsonl")) return send(response, 400, { error: "Invalid run." });
      if (unpublishedRuns().has(basename(target))) return send(response, 409, { error: "重播仍在產生。" });
      await rm(target, { force: true });
      await rm(join(RUNS, resultRecordName(basename(target))), { force: true });
      await rm(join(RUNS, legacyRecordName(basename(target))), { force: true });
      return send(response, 200, { runs: await listRuns() });
    }
  }
  return send(response, 404, { error: "Not found" });
}

const { values } = parseArgs({ options: { port: { type: "string", default: "4400" }, help: { type: "boolean" } } });
if (values.help) {
  console.log("Usage: node studio/server.mjs [--port 4400]");
} else {
  const port = Number(values.port);
  let shuttingDown = false;
  const server = createServer((request, response) => {
    if (shuttingDown) return send(response, 503, { error: "Studio 正在關閉。" });
    handle(request, response).catch(error => {
      if (!response.headersSent) send(response, error.status ?? 500, { error: error.message });
      else response.end();
    });
  });
  await experiments.loadExisting().catch(error => console.error(`無法載入實驗：${error.message}`));
  server.listen(port, "127.0.0.1", () => console.log(`Junction Studio: http://127.0.0.1:${server.address().port}/`));
  const shutdown = async () => {
    if (shuttingDown) process.exit(1); // a second signal does not wait
    shuttingDown = true;
    server.close();
    server.closeIdleConnections();
    try {
      // Experiments first: stopping kills the runs' child processes and records the unfinished runs, and the
      // experiments, as interrupted (ruling R15; a user cancel is the only "cancelled"). The wait is bounded so a
      // stuck run cannot block the exit; what it leaves unrecorded is recorded from the plan on the next start.
      const running = experiments.list().filter(item => item.status === "running");
      for (const item of running) experiments.cancel(item.id, { reason: "interrupted" });
      let timer;
      await Promise.race([Promise.all(running.map(item => experiments.wait(item.id))), new Promise(done => { timer = setTimeout(done, 5000); })]);
      clearTimeout(timer);
      for (const job of jobs.values()) if (job.child) killTree(job.child);
      await stopLive();
      await placeDrive?.closeAll();
      await sessions.dispose();
      await sandboxPackages.dispose();
    } catch (error) {
      console.error(`關閉時發生錯誤：${error.message}`);
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  // Core children run in their own process groups, so a closed terminal's hangup no longer reaches them; without
  // a handler the server would die at once and leave them running.
  process.on("SIGHUP", shutdown);
}
