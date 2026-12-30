import assert from "node:assert/strict";
import { PLACES } from "./js/places.js";
import { inflateSync } from "node:zlib";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { DATA, LIBRARY } from "../library/index.js";
import { removeAtEnd, spawnGuarded, stopGuarded } from "../scripts/guarded-spawn.mjs";
import { classModels, variantRows } from "./js/ui/library-panel.js";
import { SCENARIOS as SANDBOX_SCENARIOS } from "./sandbox/scenarios.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const { values: args, positionals } = parseArgs({ allowPositionals: true, options: {
  case: { type: "string" }, replay: { type: "string" },
} });
assert.ok(positionals.length <= 1, "Provide at most one browser executable.");
assert.ok(!args.replay || args.case, "Select the matching --case when using --replay.");
const windowsChrome = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]
  .filter(Boolean).map(folder => join(folder, "Google", "Chrome", "Application", "chrome.exe"));
// Playwright's browser cache (newest revision first); the headless shell needs no display server.
async function playwrightChrome() {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache", "ms-playwright");
  const folders = (await readdir(cache).catch(() => [])).sort().reverse();
  return [
    ...folders.filter(name => name.startsWith("chromium_headless_shell-"))
      .map(name => join(cache, name, "chrome-headless-shell-linux64", "chrome-headless-shell")),
    ...folders.filter(name => /^chromium-\d+$/u.test(name)).map(name => join(cache, name, "chrome-linux64", "chrome")),
  ];
}
const candidates = positionals.length ? [resolve(positionals[0])] : [process.env.CHROME, ...windowsChrome,
  ...(process.platform === "linux" ? await playwrightChrome() : []),
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].filter(Boolean);
const chrome = candidates.find(path => existsSync(path));
assert.ok(chrome, "Chrome was not found. Run node studio/browser-smoke.mjs <chrome executable> or set CHROME.");
const runs = join(root, "studio", "runs");
const before = new Set(await readdir(runs).catch(() => []));
const scratch = join(root, ".verification", "studio-browser-smoke");
await mkdir(scratch, { recursive: true });
const output = await mkdtemp(join(scratch, "run-"));
const profile = join(output, "profile");
// The experiment case runs a real experiment; keep its files out of the developer's studio/experiments.
const experimentsDir = await mkdtemp(join(tmpdir(), "junction-smoke-experiments-"));
const scenariosDir = await mkdtemp(join(tmpdir(), "junction-smoke-scenarios-"));
// However the run ends (a time limit kills it, say), these three go; the run's pictures stay.
const removal = removeAtEnd([profile, experimentsDir, scenariosDir]);
// The builder and custom-scenario cases count the scenario files on disk and expect their own one. Earlier cases leave
// scenarios in the shared folder (builder-api saves one, the lab cases more), so those two start from an empty folder.
async function clearScenarios() {
  const names = await readdir(scenariosDir).catch(() => []);
  for (const name of names) await rm(join(scenariosDir, name), { force: true, recursive: true });
  return names;
}
// The editor canvas is "sized" before it has its final size: a late resize moves the world-to-page mapping, and the first stroke of
// the drawing then lands off the point that was aimed at. Wait until the canvas box and its published view stop changing.
async function canvasSettled() {
  const sample = () => evaluate(() => {
    const canvas = document.querySelector("#builderPanel .bld-canvas"), box = canvas.getBoundingClientRect();
    return `${canvas.dataset.view}|${box.left},${box.top},${box.width},${box.height}`;
  });
  await until(async () => { const before = await sample(); await delay(300); return before === await sample(); }, "the canvas stopped resizing");
}
const children = [];
function start(file, args, env = {}) {
  const child = spawnGuarded(file, args, { cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
  const logs = { stdout: "", stderr: "" };
  for (const stream of ["stdout", "stderr"]) child[stream].on("data", chunk => { logs[stream] += chunk; });
  child.on("error", error => { logs.stderr += error.message; });
  children.push(child);
  removal.alsoStop(child);
  return { child, logs };
}
async function until(check, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await delay(80);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${label}`);
}

let base, socket, browser, studio;
let latestJob, activeCase;
const results = [];
const published = new Set();
const exceptions = [];
const consoleErrors = [];
const externalRequests = new Set();
const jobRequests = new Set();
const completedJobRequests = [];
const failedRequests = [];
const pending = new Map();
let commandId = 0;
// The browser draws in software on a shared machine: under load one frame takes seconds. These limits end a hang, they do not judge
// speed, so they are generous.
const PATIENCE = 5;
async function send(method, params = {}, timeoutMs = 12_000) {
  const id = ++commandId;
  const timeout = AbortSignal.timeout(timeoutMs * PATIENCE);
  try {
    return await new Promise((resolve, reject) => {
      timeout.addEventListener("abort", () => reject(new Error(`Timed out: ${method}`)), { once: true });
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  } finally {
    pending.delete(id);
  }
}
async function evaluate(fn, ...args) {
  const expression = `(${fn.toString()})(...${JSON.stringify(args)})`;
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
// What was just changed is on the screen: the camera's move is over and three frames were drawn since.
async function settled() {
  await delay(700);
  await evaluate(async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => requestAnimationFrame(resolve)); });
}
async function click(selector) {
  await evaluate(selector => {
    const element = document.querySelector(selector);
    if (!element || element.disabled || !element.getClientRects().length) throw new Error(`Unavailable control: ${selector}`);
    element.focus();
    element.click();
  }, selector);
}
// The controls sit in the toolbar's trays: open the tool, then its tab; charts and tables are full pages behind 分析.
const TRAY_OF_TAB = { scenes: "place", core: "place", info: "place", roads: "roads", traffic: "traffic", settings: "traffic", events: "events", display: "layers",
  library: "analyze", experiment: "analyze", compare: "analyze" };
async function openTool(name) {
  // The start page has no toolbar: its library button brings the workbench up.
  if (await evaluate(() => document.body.classList.contains("is-start"))) await click("#openSceneLibrary");
  if (await evaluate(name => document.querySelector(`#toolNav [data-tool="${name}"]`).getAttribute("aria-expanded") !== "true", name)) await click(`#toolNav [data-tool="${name}"]`);
}
async function openTab(tab) {
  if (await evaluate(() => !document.querySelector("#pageHost").hidden)) await click("#pageBack");
  await openTool(TRAY_OF_TAB[tab]);
  const selector = ["library", "experiment", "compare"].includes(tab) ? `#tab-${tab}` : `[data-tab="${tab}"]`;
  if (await evaluate(selector => Boolean(document.querySelector(selector).getClientRects().length), selector)) await click(selector);
}
// The editor's button sits in the 畫路 tray; inside the editor the header leads back.
async function toggleBuilder() {
  const where = await evaluate(() => ({ editor: document.querySelector(".layout").classList.contains("is-builder"), scene: !document.querySelector("#backToScene").hidden }));
  if (where.editor) return click(where.scene ? "#backToScene" : "#homeButton");
  await openTab("roads");
  await click("#builderMode");
}
async function json(path) {
  const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(8000) })
    .catch(cause => { throw new Error(`Studio request failed: ${path}`, { cause }); });
  assert.ok(response.ok, `${response.status} ${path}`);
  return response.json();
}

async function jobDetails(id) {
  const job = await json(`/studio-api/jobs/${id}`);
  for (const name of job.outputs) published.add(basename(name));
  for (const log of job.logs) {
    const match = log.match(/^串流 studio\/runs\/([^/]+)\/manifest\.json$/u);
    if (match) published.add(match[1]);
  }
  return job;
}

const cases = [
  { entry: "package-waiting-area-corridor", title: "兩段式轉向待轉區", variant: "parallel-four",
    events: [{ label: "開始第二段轉向", type: "box_release" }] },
  { entry: "package-right-turn-on-red", title: "紅燈右轉規則對照", variant: "california-circular",
    events: [{ label: "依規則紅燈右轉", type: "signal_pass", match: { entry_source: "right_turn_on_red" } }] },
  { entry: "package-stop-compliance", title: "STOP 與閃紅遵守程度", variant: "signed-mixed",
    events: [{ label: "STOP 未停越線", type: "stop_sign_violation" }] },
  { entry: "package-stop-compliance", title: "STOP 與閃紅遵守程度", variant: "flashing-mixed",
    events: [{ label: "閃紅未停越線", type: "stop_sign_violation", match: { signal_group_id: "minor-signal" },
      chip: { selector: "#signalsBody .signal.flashing_red", text: "minor-signal" } }] },
  { entry: "package-waiting-transfer", title: "待轉區內跨列調位", variant: "transfer",
    events: [{ label: "開始待轉區內跨列", type: "box_transfer_start", slots: 2 },
      { label: "完成待轉區內跨列", type: "box_transfer_end", slots: 1 }] },
  { entry: "package-bridge-settlement", title: "橋面下陷與隧道改道", option: "variant", variant: "staged",
    cutaway: true,
    events: [{ label: "道路事故封閉", type: "road_incident_applied", match: { incident_id: "deck-panel", effect: "closed" },
      queryTerm: "deck-panel", chip: { selector: "#signalsBody .signal.red", text: "橋面損壞 deck-panel・封閉・span" } },
    // The C++ replay sends the detour over the span (a detour via "tunnel-entry" was an older replay's route).
    { label: "進入車道", type: "lane_enter", match: { agent_id: "detour", lane_id: "span" },
      queryTerm: "detour span", filter: "流量" }] },
];
// The experiment flow runs after all replay cases; --case experiment runs only it.
const experimentOnly = args.case === "experiment";
const sandboxOnly = args.case === "sandbox";
const libraryOnly = args.case === "library";
const interactionOnly = args.case === "interaction";
const builderApiOnly = args.case === "builder-api";
const labUserOnly = args.case === "lab-user";
const mechanicsOnly = args.case === "mechanics";
const builderOnly = args.case === "builder";
const customOnly = args.case === "custom-scenario";
const interchangeOnly = args.case === "interchange";
const mapSearchOnly = args.case === "map-search";
const mapHomeOnly = args.case === "map-home";
const mapAtlasOnly = args.case === "map-atlas";
const coreErrorOnly = args.case === "core-sandbox-error";
const coreSandboxOnly = args.case === "core-sandbox";
const shellOnly = args.case === "shell";
const driveOnly = args.case === "drive";
// The v1 interaction cells run on the C++ core only, so the unfiltered run includes them when JUNCTION_CORE_CLI is set.
const runInteraction = interactionOnly || (!args.case && Boolean(process.env.JUNCTION_CORE_CLI));
const runBuilderApi = builderApiOnly || (!args.case && Boolean(process.env.JUNCTION_CORE_CLI));
const runMechanics = mechanicsOnly || (!args.case && Boolean(process.env.JUNCTION_CORE_CLI));
const runLabUser = labUserOnly || (!args.case && Boolean(process.env.JUNCTION_CORE_CLI));
const runBuilder = builderOnly || (!args.case && Boolean(process.env.JUNCTION_CORE_CLI));
const runInterchange = interchangeOnly || (!args.case && Boolean(process.env.JUNCTION_CORE_CLI));
const runCustom = customOnly || (!args.case && Boolean(process.env.JUNCTION_CORE_CLI));
// The map-home case reloads the page itself, so it runs last in an unfiltered run.
const runMapHome = !args.case || mapHomeOnly;
// v0.6 T4, T13: the core-backed sandbox (the only engine). The error state needs no core (its reply is stubbed); the live path needs JUNCTION_CORE_CLI.
const runCoreError = !args.case || coreErrorOnly;
const runCoreSandbox = coreSandboxOnly || (!args.case && Boolean(process.env.JUNCTION_CORE_CLI));
const runShell = shellOnly || (!args.case && Boolean(process.env.JUNCTION_CORE_CLI));
const runMapAtlas = !args.case || mapAtlasOnly;
const runDrive = driveOnly || (!args.case && Boolean(process.env.JUNCTION_CORE_CLI));
const runExperiment = !args.case || experimentOnly;
const runSandbox = sandboxOnly || (!args.case && Boolean(process.env.JUNCTION_CORE_CLI)); // the four scenarios run on the core (T13)
const runLibrary = !args.case || libraryOnly;
const standalone = experimentOnly || sandboxOnly || libraryOnly || interactionOnly || builderApiOnly || labUserOnly || mechanicsOnly || builderOnly || customOnly || interchangeOnly || mapHomeOnly || mapSearchOnly || mapAtlasOnly || coreErrorOnly || coreSandboxOnly || shellOnly || driveOnly;
const selectedCases = standalone ? [] : args.case ? cases.filter(scenario => scenario.variant === args.case) : cases;
assert.ok(selectedCases.length || standalone, `Unknown smoke case: ${args.case}`);
assert.ok(!(standalone && args.replay), "--replay does not apply to the experiment, sandbox and library cases.");

async function openReplay(scenario) {
  if (args.replay) {
    await openTab("scenes");
    await send("DOM.enable");
    const { root: documentRoot } = await send("DOM.getDocument");
    const { nodeId } = await send("DOM.querySelector", { nodeId: documentRoot.nodeId, selector: "#fileInput" });
    const path = await realpath(args.replay);
    await send("DOM.setFileInputFiles", { files: [path], nodeId });
    return { path, name: basename(path) };
  }

  const option = scenario.option ?? "case";
  const found = await evaluate(({ title, variant }) => {
    const card = [...document.querySelectorAll("#coreHost .core-entry")].find(item => item.querySelector("summary span")?.textContent === title);
    if (!card) return false;
    if (!card.open) card.querySelector("summary").click();
    card.querySelector("select").value = variant;
    card.querySelector("button.primary").click();
    return true;
  }, scenario);
  assert.ok(found, scenario.title);
  const jobRequest = await until(() => completedJobRequests.shift(), `Studio submitted ${scenario.title}`);
  const creation = await send("Network.getResponseBody", { requestId: jobRequest });
  const started = JSON.parse(creation.body);
  assert.equal(started.entry, scenario.entry, creation.body);
  assert.equal(started.options[option], scenario.variant);
  latestJob = started;
  const job = await until(async () => {
    latestJob = await jobDetails(started.id);
    if (latestJob.status === "running") return false;
    assert.equal(latestJob.status, "done", JSON.stringify(latestJob.logs));
    return latestJob;
  }, `${scenario.entry}/${scenario.variant}`, 90_000);
  assert.equal(job.outputs.length, 1);
  const [name] = job.outputs;
  await until(() => evaluate(name => {
    const button = [...document.querySelectorAll(".job.done button")].find(item =>
      item.dataset.runName === name || item.textContent === `開啟 ${name}`);
    if (!button) return false;
    button.click();
    return true;
  }, name), "replay output button");
  return { path: join(runs, basename(name)), name,
    job: { id: job.id, output: name, elapsedMs: job.endedAt - job.startedAt } };
}

// Design a small sandbox experiment in the 「實驗」 tab, open its results and check the table, plot and downloads.
async function runExperimentCase() {
  activeCase = "experiment";
  // The tab stays hidden until the experiment panel has loaded its targets.
  await until(() => evaluate(() => {
    const tab = document.querySelector("#tab-experiment");
    if (!tab || tab.hidden) return false;
    tab.click();
    return true;
  }), "experiment tab");
  await until(() => evaluate(() => Boolean(document.querySelector("#experimentTarget"))), "experiment form");
  await evaluate(() => {
    const select = document.querySelector("#experimentTarget");
    select.value = "sandbox:junction";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await until(() => evaluate(() => [...document.querySelectorAll(".exp-param-label")].some(node => node.textContent === "需求倍率")), "sandbox parameters");
  await evaluate(() => {
    const type = (input, value) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const fieldInput = label => [...document.querySelectorAll("#experimentHost .field")]
      .find(field => field.querySelector("span")?.textContent.startsWith(label))?.querySelector("input");
    type(fieldInput("模擬時長"), "30");
    type(document.querySelector('#experimentHost input[aria-label="種子次數"]'), "2");
    const param = [...document.querySelectorAll(".exp-param")].find(node => node.querySelector(".exp-param-label").textContent === "需求倍率");
    param.querySelector('.exp-sweep input[type="checkbox"]').click();
    type(param.querySelector('input[aria-label="需求倍率掃描值"]'), "0.5, 1");
  });
  await until(() => evaluate(() => /^共 \d+ 次執行$/u.test(document.querySelector(".exp-count").textContent)), "valid experiment design");
  const count = await evaluate(() => document.querySelector(".exp-count").textContent);
  const requestsBefore = externalRequests.size;
  // UI-1: the lab runs one run after another, so the form has no concurrency field and the estimate says so.
  const form = await evaluate(() => ({
    labels: [...document.querySelectorAll("#experimentHost .field span")].map(node => node.textContent),
    estimate: document.querySelector(".exp-summary").textContent,
    presets: [...document.querySelectorAll("#experimentPreset option")].map(node => node.textContent),
  }));
  assert.ok(!form.labels.some(label => label.includes("平行")), `a concurrency field is shown: ${form.labels.join("|")}`);
  assert.match(form.estimate, /依序執行/u);
  assert.ok(["力學", "天氣", "感測"].every(name => form.presets.some(text => text.includes(name))), form.presets.join("|"));
  await click("#experimentHost button.primary");
  const id = await until(() => evaluate(() => document.querySelector(".exp-item")?.dataset.id), "experiment created");
  await evaluate(() => [...document.querySelectorAll(".exp-item .exp-actions button")].find(node => node.textContent === "結果").click());
  await until(() => evaluate(() => !document.querySelector("#experimentResults").hidden), "results panel");
  // Wait for the run to finish: the status turns to 完成 and both design points have a mean to plot.
  await until(() => evaluate(() => document.querySelector("#experimentResults .exr-head .exp-status")?.textContent === "完成"
    && document.querySelectorAll("#experimentResults svg circle").length === 2), "experiment results", 120_000);
  const view = await evaluate(() => ({
    rows: document.querySelectorAll("#experimentResults tbody tr.pt-row").length,
    circles: document.querySelectorAll("#experimentResults svg circle").length,
    badge: document.querySelector("#experimentResults .exr-badge")?.textContent,
    csv: document.querySelector('#experimentResults a[href$="results.csv"]')?.getAttribute("href"),
  }));
  assert.equal(view.rows, 2);
  assert.equal(view.circles, 2);
  assert.equal(view.badge, "未驗證");
  // Opening a row shows its runs with the seed and the provenance.
  await click("#experimentResults tbody tr.pt-row");
  await until(() => evaluate(() => document.querySelectorAll("#experimentResults .exr-run").length >= 2), "run details");
  const detail = await evaluate(() => document.querySelector("#experimentResults .exr-run").textContent);
  assert.match(detail, /種子/u);
  assert.match(detail, /程式雜湊/u);
  const csv = await evaluate(async href => {
    const response = await fetch(href);
    return { status: response.status, text: (await response.text()).split(/\r?\n/)[0] };
  }, view.csv);
  assert.equal(csv.status, 200);
  assert.ok(csv.text.startsWith("run_id,"), csv.text);
  // UI-1: the reproduction record is a download that names the seeds and the code versions.
  const repro = await evaluate(async () => {
    const link = document.querySelector("#experimentResults a.exr-repro");
    const response = await fetch(link.getAttribute("href"));
    return { status: response.status, href: link.getAttribute("href"), body: await response.json() };
  });
  assert.equal(repro.status, 200);
  assert.match(repro.href, /\/repro\.json$/);
  assert.equal(repro.body.schema, "junction-repro-v1");
  assert.equal(repro.body.seeds.length, 2); // the sandbox default seed and the next one
  assert.equal(repro.body.seeds[1], repro.body.seeds[0] + 1);
  assert.match(repro.body.code.source_sha256, /^[0-9a-f]{64}$/);
  assert.equal(repro.body.runs.length, 4);
  // The seed distribution chart draws a dot per finished run (2 design points x 2 seeds).
  const pick = async (selector, value) => evaluate((selector, value) => {
    const select = document.querySelector(selector);
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }, selector, value);
  await pick("#experimentResults .exr-chart", "dist");
  await until(() => evaluate(() => document.querySelectorAll("#experimentResults .exr-svg circle").length === 4), "distribution chart");
  // Naming the control point adds the paired-difference column and the difference bars.
  await pick("#experimentResults .exr-baseline", "0");
  await until(() => evaluate(() => [...document.querySelectorAll("#experimentResults .exr-chart option")].some(node => node.value === "diff")), "difference chart offered");
  await pick("#experimentResults .exr-chart", "diff");
  await until(() => evaluate(() => document.querySelectorAll("#experimentResults .exr-svg rect.bar").length === 1), "difference bars");
  const paired = await evaluate(() => ({
    header: [...document.querySelectorAll("#experimentResults thead th")].map(node => node.textContent).at(-1),
    firstRow: document.querySelector("#experimentResults tbody tr.pt-row td:last-child").textContent,
    download: document.querySelector("#experimentResults a.exr-svg-download")?.getAttribute("href") ?? "",
    file: document.querySelector("#experimentResults a.exr-svg-download")?.getAttribute("download") ?? "",
  }));
  assert.equal(paired.header, "與對照組的配對差值 ± 半寬");
  assert.equal(paired.firstRow, "對照組");
  assert.ok(paired.download.startsWith("data:image/svg+xml;charset=utf-8,"), paired.download.slice(0, 40));
  assert.ok(decodeURIComponent(paired.download.slice("data:image/svg+xml;charset=utf-8,".length)).includes("<svg"));
  assert.match(paired.file, /\.svg$/);
  assert.equal(externalRequests.size, requestsBefore, "the experiment pages made no external network request");
  const image = await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000);
  await writeFile(join(output, "experiment.png"), Buffer.from(image.data, "base64"));
  await evaluate(() => document.querySelector("#experimentResults .exr-close").click());
  await until(() => evaluate(() => document.querySelector("#experimentResults").hidden), "results panel closed");
  const deleted = await evaluate(async id => (await fetch(`/studio-api/experiments/${encodeURIComponent(id)}/delete`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, id);
  assert.equal(deleted, 200);
  return { id, runs: count, rows: view.rows, circles: view.circles, csvHeader: csv.text.slice(0, 40), repro: repro.body.schema,
    pairedColumn: paired.header, screenshot: "experiment.png" };
}

// v0.6 T13 Step 4 (register K-60): each of the four sandbox scenarios runs for 30 s on the C++ core, through /studio-api/core-sandbox.
// Checked per scenario: vehicles are drawn and simulated time moves (the frames are the core's, rendered), no browser exception or console
// error (the rider and body rows included), the JS sandbox worker is never started, and only one core process lives at a time (switching
// scenario ends the previous session). Then `?engine=legacy` must still give the core, and closing the page must end the core process.
const SANDBOX_SECONDS = 30; // K-60
// The junction_core_cli processes below the Studio server, read from /proc (Linux only; null elsewhere).
async function coreProcesses() {
  if (process.platform !== "linux" || !studio?.child?.pid) return null;
  const parent = new Map();
  const names = new Map();
  for (const entry of await readdir("/proc").catch(() => [])) {
    if (!/^\d+$/u.test(entry)) continue;
    const text = await readFile(`/proc/${entry}/stat`, "utf8").catch(() => null);
    if (!text) continue;
    parent.set(Number(entry), Number(text.slice(text.lastIndexOf(")") + 2).split(" ")[1]));
    names.set(Number(entry), (await readFile(`/proc/${entry}/cmdline`, "utf8").catch(() => "")).replaceAll("\0", " "));
  }
  const below = pid => { for (let at = pid; at; at = parent.get(at)) if (at === studio.child.pid) return true; return false; };
  return [...names].filter(([pid, command]) => command.includes("junction_core_cli") && below(pid)).length;
}
const objectCount = () => evaluate(() => Number(/物件 (\d+)/u.exec(document.querySelector("#hud")?.textContent ?? "")?.[1] ?? -1));
async function runSandboxCase() {
  activeCase = "sandbox";
  const errorsBefore = consoleErrors.length;
  const perScenario = [];
  let mostCore = 0;
  await send("Page.navigate", { url: `${base}/` });
  await until(() => evaluate(() => document.querySelector("#hud")?.textContent.includes("fps") && document.querySelector("#serverStatus")?.classList.contains("ok")), "Studio reloaded");
  await evaluate(() => {
    window.__workers = 0;
    const Original = window.Worker;
    window.Worker = class extends Original { constructor(...parts) { super(...parts); window.__workers++; } };
  });
  for (const scenario of SANDBOX_SCENARIOS) {
    if (scenario === SANDBOX_SCENARIOS[0]) await click("#openSceneLibrary"); // the empty page offers the library; later the tab is already there
    await openTab("scenes");
    await until(() => evaluate(label => {
      const card = [...document.querySelectorAll("#scenarioList .card")].find(item => item.querySelector("strong")?.textContent === label);
      if (!card) return false;
      card.click();
      return true;
    }, scenario.label), `${scenario.id} card`);
    await until(() => evaluate(label => document.querySelector("#sourceName")?.textContent.startsWith(label), scenario.label), `${scenario.id} source opened`);
    await click('[data-camera="top"]');
    const director = await evaluate(() => { const tool = [...document.querySelectorAll(".tool-bar .tool")].find(button => button.textContent.includes("交通指揮")); return tool ? { disabled: tool.disabled, title: tool.title } : null; });
    assert.ok(director?.disabled && /延後/u.test(director.title), `${scenario.id}: the director tool is disabled and marked 延後 (${JSON.stringify(director)})`);
    const started = Date.now();
    // Counted from the page's current sample, which a new source clears: the HUD still shows the previous scene's figure for a
    // moment, and that once passed for this scene's vehicles.
    let objects = 0;
    let lastTime = 0;
    // The wall clock alone is not enough: on a busy machine the core starts late and runs slower than real time, and the narrow
    // road's first vehicle arrives only after about 20 s of simulated time. Without one yet, keep watching, up to four windows.
    while (Date.now() - started < SANDBOX_SECONDS * 1000 || (!objects && Date.now() - started < SANDBOX_SECONDS * 4000)) {
      assert.deepEqual(exceptions, [], `${scenario.id}: a browser exception`);
      assert.ok(await evaluate(() => document.querySelector(".core-notice")?.hidden !== false), `${scenario.id}: the core error panel is showing`);
      objects = Math.max(objects, await evaluate(() => globalThis.junctionStudioProbe.agents().length));
      lastTime = await evaluate(() => Number.parseFloat(document.querySelector("#timeLabel")?.textContent));
      mostCore = Math.max(mostCore, (await coreProcesses()) ?? 0);
      await delay(2000);
    }
    assert.ok(objects >= 1, `${scenario.id}: vehicles are drawn (most objects seen ${objects})`);
    assert.ok(lastTime >= 5, `${scenario.id}: simulated time moved (${lastTime} s after ${SANDBOX_SECONDS} s)`);
    const glError = await evaluate(() => document.querySelector("#view").getContext("webgl2").getError());
    assert.equal(glError, 0, `${scenario.id}: WebGL error`);
    perScenario.push({ scenario: scenario.id, objects, simulatedSeconds: lastTime, screenshot: await shotTo(`sandbox-${scenario.id}.png`) });
  }
  assert.ok(mostCore <= 2, `a core process per scenario at a time (saw ${mostCore})`);
  assert.equal(await evaluate(() => window.__workers), 0, "the JS sandbox worker was never started");
  // ?engine=legacy is not a switch any more: it opens the core like every other URL.
  await openCoreJunction(null, "?engine=legacy");
  await until(async () => (await objectCount()) >= 1, "legacy query opens the core junction", 60_000);
  const legacy = await evaluate(() => ({ workers: window.__workers, notice: document.querySelector(".core-notice")?.hidden !== false,
    steps: performance.getEntriesByType("resource").filter(entry => entry.name.includes("/core-sandbox/") && entry.name.endsWith("/step")).length }));
  assert.equal(legacy.workers, 0);
  assert.ok(legacy.notice && legacy.steps >= 1, JSON.stringify(legacy));
  // Closing the page ends the session: the core process goes away within a few seconds (pagehide sends the DELETE).
  const before = await coreProcesses();
  await send("Page.navigate", { url: "about:blank" });
  let after = before;
  if (before !== null) {
    assert.ok(before >= 1, `a core process was running before the page closed (${before})`);
    await until(async () => (after = await coreProcesses()) === 0, "the core process ends when the page closes", 15_000);
  }
  assert.deepEqual(consoleErrors.slice(errorsBefore).filter(message => !/about:blank/u.test(message)), [], "the sandbox scenarios logged console errors");
  // The later cases expect the Studio page: load it again.
  await send("Page.navigate", { url: base });
  await until(() => evaluate(() => document.querySelector("#hud")?.textContent.includes("fps") && document.querySelector("#serverStatus")?.classList.contains("ok")), "Studio reloaded after the sandbox case");
  await click("#openSceneLibrary"); // leave the map home, as the replay cases did
  return { seconds: SANDBOX_SECONDS, scenarios: perScenario, legacyQuery: legacy, coreProcessesBeforeClose: before, coreProcessesAfterClose: after };
}

// The 「參數庫」 tab: open it, select car.sedan, and check that the table, the source links and the model cards are there.
async function runLibraryCase() {
  activeCase = "library";
  const errorsBefore = consoleErrors.length;
  await openTab("library");
  await until(() => evaluate(() => Boolean(document.querySelector('#libraryHost [data-variant="car.sedan"]')?.getClientRects().length)), "library tree");
  const summary = await evaluate(() => document.querySelector("#libraryHost .lib-summary").textContent);
  assert.match(summary, /實測 \d+/u);
  assert.match(summary, /未取得 \d+/u);
  await evaluate(() => { document.querySelector('#libraryHost [data-class="car"]').open = true; });
  await click('#libraryHost [data-variant="car.sedan"]');
  await until(() => evaluate(() => document.querySelectorAll("#libraryHost .lib-table tbody tr").length > 0), "library table");
  const view = await evaluate(() => {
    const links = [...document.querySelectorAll("#libraryHost .lib-table a")];
    return {
      rows: document.querySelectorAll("#libraryHost .lib-table tbody tr").length,
      links: links.length,
      linksSafe: links.every(a => /^https?:\/\//u.test(a.href) && a.target === "_blank" && a.getAttribute("rel") === "noopener"),
      tags: [...new Set([...document.querySelectorAll("#libraryHost .lib-table .lib-tag")].map(node => node.textContent))],
      models: [...document.querySelectorAll("#libraryHost .lib-model")].map(node => node.querySelector(".lib-model-status").textContent),
      // Notes may legitimately say "NaN" (a compiled-value remark), so only the value cells are checked for raw JS values.
      values: [...document.querySelectorAll("#libraryHost .lib-value")].map(node => node.textContent),
      selected: document.querySelector('#libraryHost [data-variant="car.sedan"]').getAttribute("aria-pressed"),
    };
  });
  assert.equal(view.rows, variantRows(DATA, "car.sedan").length);
  assert.ok(view.links >= 1, "no source link in the table");
  assert.ok(view.linksSafe, "a source link is not http(s) with target=_blank and rel=noopener");
  assert.ok(view.tags.every(tag => ["實測", "推導", "校正", "假設", "沿用", "未取得"].includes(tag)), view.tags.join());
  assert.equal(view.models.length, classModels(DATA, "car").length);
  assert.ok(view.models.every(status => status === "已實作" || status === "規劃中"));
  assert.equal(view.selected, "true");
  assert.ok(view.values.length === view.rows && view.values.every(text => !/NaN|undefined|null/u.test(text)), "a value cell shows a raw NaN, undefined or null");
  // The filter hides the measured rows.
  await click("#libraryNonMeasured");
  const shown = await evaluate(() => [...document.querySelectorAll("#libraryHost .lib-table tbody tr")]
    .filter(row => row.getClientRects().length).map(row => row.dataset.status));
  assert.ok(shown.length > 0 && shown.every(status => status !== "measured"), shown.join());
  await click("#libraryNonMeasured");
  const image = await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000);
  await writeFile(join(output, "library.png"), Buffer.from(image.data, "base64"));
  assert.deepEqual(consoleErrors.slice(errorsBefore), [], "the library tab logged console errors");
  await click("#pageBack");
  return { rows: view.rows, links: view.links, tags: view.tags, models: view.models, summary, screenshot: "library.png" };
}

// G32 v0.3 Task 12: the four v1 interaction cells run through the studio on the C++ core (JUNCTION_CORE_CLI). For each, open the replay
// from its catalog entry, jump to the key interaction event (stops on that frame), then seek to the frames where the car must visibly
// have moved (lateral offset, heading, braking) and compare the inspector's readout with the recorded frame.
const interactionCases = [
  { entry: "package-v1-e2-nudge", title: "自車側偏（E2）", variant: "on", option: "interaction",
    probe: { label: "預測側向侵入", type: "interaction_intrusion", match: { agent_id: "adj" } },
    checks: [
      { id: "ego", what: "max-lateral", pick: frames => argBest(frames, "ego", agent => Math.abs(agent.lateral_offset_m ?? 0)),
        data: agent => assert.ok(Math.abs(agent.lateral_offset_m) >= 0.9, `ego offset ${agent.lateral_offset_m}`) },
      { id: "ego", what: "max-yaw", pick: frames => argBest(frames, "ego", agent => Math.abs(agent.yaw_rad)),
        data: agent => assert.ok(Math.abs(agent.yaw_rad) >= 0.02, `ego yaw ${agent.yaw_rad}`) }] },
  { entry: "package-v1-s1-cut-in", title: "臨界切入（S1）", variant: "on", option: "interaction",
    probe: { label: "預測側向侵入", type: "interaction_intrusion", match: { agent_id: "ego", other_id: "side" } },
    checks: [
      { id: "side", what: "cutter-in-lane", pick: frames => frames.at(-1).observation.tick,
        data: agent => assert.ok(Math.abs(agent.lateral_offset_m + 3.5) <= 0.05, `cutter offset ${agent.lateral_offset_m}`) },
      { id: "ego", what: "ego-braked", pick: frames => argBest(frames, "ego", agent => -speedOfAgent(agent), 20, 200),
        data: (agent, frames) => assert.ok(speedOfAgent(agentAt(frames, 20, "ego")) - speedOfAgent(agent) >= 1.5, "ego slowed by 1.5 m/s or more") }] },
  { entry: "package-v1-l3-hard-brake", title: "前車急煞（L3）", variant: "on", option: "interaction",
    probe: { label: "駕駛察覺並開始反應", type: "interaction_perceived", match: { agent_id: "ego", other_id: "lead" } },
    checks: [
      { id: "lead", what: "lead-brake-6", pick: frames => argBest(frames, "lead", agent => -speedOfAgent(agent), 80, 160),
        data: (agent, frames) => assert.ok(peakDecel(frames, "lead") >= 5.5, `lead peak deceleration ${peakDecel(frames, "lead")}`) },
      { id: "ego", what: "ego-near-stop", pick: frames => argBest(frames, "ego", agent => -speedOfAgent(agent)),
        data: agent => assert.ok(speedOfAgent(agent) < 3, `ego minimum speed ${speedOfAgent(agent)}`) }] },
  { entry: "package-v1-p7-pedestrian", title: "行人進入車道（P7）", variant: "on", option: "interaction",
    probe: { label: "駕駛察覺並開始反應", type: "interaction_perceived", match: { agent_id: "ego", other_id: "ped" } },
    checks: [
      { id: "ped", what: "ped-in-lane", camera: "follow", pick: frames => argBest(frames, "ped", agent => -Math.abs(agent.position_m[1]), 100, 250),
        data: agent => assert.ok(Math.abs(agent.position_m[1]) <= 0.1, `pedestrian y ${agent.position_m[1]}`) },
      { id: "ego", what: "ego-slowed", pick: frames => argBest(frames, "ego", agent => -speedOfAgent(agent), 130, 250),
        data: (agent, frames) => assert.ok(speedOfAgent(agentAt(frames, 100, "ego")) - speedOfAgent(agent) >= 8, "ego slowed by 8 m/s or more for the pedestrian") }] },
];
const frameAt = (frames, tick) => frames.find(frame => frame.observation.tick === tick);
const agentAt = (frames, tick, id) => frameAt(frames, tick)?.observation.agents.find(agent => agent.id === id);
const speedOfAgent = agent => Math.hypot(...agent.velocity_mps);
// The tick in [from, to] where `score` of the agent is largest.
function argBest(frames, id, score, from = 0, to = Infinity) {
  let best = null;
  for (const frame of frames) {
    const tick = frame.observation.tick;
    const agent = tick >= from && tick <= to ? frame.observation.agents.find(item => item.id === id) : null;
    if (agent && (best === null || score(agent) > best.score)) best = { tick, score: score(agent) };
  }
  assert.ok(best, `${id} between ticks ${from} and ${to}`);
  return best.tick;
}
// Largest deceleration (m/s2) of a car over one-step speed changes.
function peakDecel(frames, id) {
  let peak = 0;
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1].observation.agents.find(item => item.id === id), b = frames[i].observation.agents.find(item => item.id === id);
    if (a && b) peak = Math.max(peak, (speedOfAgent(a) - speedOfAgent(b)) / ((frames[i].observation.time_ns - frames[i - 1].observation.time_ns) / 1e9));
  }
  return peak;
}
const readout = () => evaluate(() => {
  if (!document.querySelector("#selectedBody dl.kv")) return null;
  const rows = {};
  // The ids and the like are under 詳細資料; what the card shows outright wins over what is under it.
  for (const list of document.querySelectorAll(".card-details dl, #selectedBody dl.kv"))
    for (let i = 0; i + 1 < list.children.length; i += 2) rows[list.children[i].textContent] = list.children[i + 1].textContent;
  return rows;
});
const near = (text, expected, tolerance) => Number.isFinite(parseFloat(text)) && Math.abs(parseFloat(text) - expected) <= tolerance;
async function runInteractionCase() {
  assert.ok(process.env.JUNCTION_CORE_CLI, "The interaction case needs JUNCTION_CORE_CLI (the C++ core).");
  const requestsBefore = externalRequests.size;
  const errorsBefore = consoleErrors.length;
  const out = [];
  for (const scenario of interactionCases) {
    activeCase = `interaction:${scenario.entry}`;
    latestJob = undefined;
    const { path, name, job } = await openReplay(scenario);
    assert.equal(latestJob.engine, "cpp", `${scenario.entry} ran on the ${latestJob.engine} engine`);
    const contents = (await readFile(path, "utf8")).trim().split(/\r?\n/).map(line => JSON.parse(line));
    const frames = contents.filter(line => line.type === "frame");
    await until(() => evaluate(name => {
      const header = document.querySelector("#sourceName");
      return (header.dataset.run === name || header.textContent === name) && !document.querySelector("#loadProgress").textContent.startsWith("讀取中");
    }, name), "replay loaded");
    // A small replay loads twice, once when the finished job opens it and once for the button click above; let the second load
    // finish before touching the timeline, or it restarts playback under the event jump.
    await delay(1500);
    await until(() => evaluate(count => document.querySelector("#loadProgress").textContent.startsWith(`${count} 幀`), frames.length),
      `${scenario.entry} shows all ${frames.length} frames`);
    const contacts = frames.flatMap(frame => frame.events.filter(event => event.type === "contact"));
    assert.deepEqual(contacts, [], `${scenario.entry}: the cell is contact-free`);
    // The key event: the page stops on the frame that carries it.
    const key = scenario.entry.replace("package-v1-", "");
    const event = await inspectEvent(frames, scenario.probe, `interaction-${key}-event.png`);
    const eventFrame = frames.flatMap(frame => frame.events.map(item => ({ item, frame }))).reverse().find(({ item }) =>
      item.type === scenario.probe.type && Object.entries(scenario.probe.match).every(([field, value]) => item[field] === value));
    assert.equal(eventFrame.item.tick, eventFrame.frame.observation.tick, "the event is stamped with the tick of its frame");
    const checks = [];
    for (const check of scenario.checks) {
      const tick = check.pick(frames);
      const frame = frameAt(frames, tick);
      const agent = frame.observation.agents.find(item => item.id === check.id);
      check.data(agent, frames);
      const seconds = frame.observation.time_ns / 1e9;
      // Select the car from the event's participant buttons, then seek to the frame.
      await click(`#eventDetail [data-actor=${JSON.stringify(check.id)}]`);
      await evaluate(seconds => {
        const scrubber = document.querySelector("#scrubber");
        scrubber.value = String(seconds);
        scrubber.dispatchEvent(new Event("input", { bubbles: true }));
        // A drag ends with "change"; without it the page keeps treating the scrubber as held and stops following playback.
        scrubber.dispatchEvent(new Event("change", { bubbles: true }));
      }, seconds);
      const expected = { speed: speedOfAgent(agent) * 3.6, offset: agent.lateral_offset_m, x: agent.position_m[0], y: agent.position_m[1] };
      const rows = await until(async () => {
        const shown = await readout();
        const scrubbed = await evaluate(seconds => Math.abs(Number(document.querySelector("#scrubber").value) - seconds) <= 0.005, seconds);
        return scrubbed && shown && (shown["代號"] ?? shown["編號"]) === check.id && parseFloat(shown["速度"]) === Math.round(expected.speed) && // the card shows whole units (units.js speedNumber)
          (expected.offset === undefined || near(shown["橫向偏移"], expected.offset, 0.01)) &&
          near(shown["位置"].split(",")[1], expected.y, 0.06) ? shown : false;
      }, `${scenario.entry} ${check.what} readout at tick ${tick}`);
      // The surround camera is a top view centred on the ego car (a check can ask for the follow camera on the selected body); give its move time to settle before the screenshot.
      await click(`[data-camera="${check.camera ?? "surround"}"]`);
      await delay(2000);
      const image = await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000);
      const screenshot = `interaction-${key}-${check.what}.png`;
      await writeFile(join(output, screenshot), Buffer.from(image.data, "base64"));
      checks.push({ id: check.id, what: check.what, tick, seconds, shown: { 速度: rows["速度"], 位置: rows["位置"], 橫向偏移: rows["橫向偏移"] ?? null },
        yaw_rad: agent.yaw_rad, lateral_offset_m: agent.lateral_offset_m ?? null, screenshot });
    }
    out.push({ entry: scenario.entry, engine: latestJob.engine, frames: frames.length, event, checks, job });
  }
  assert.equal(externalRequests.size, requestsBefore, "the interaction replays made no external network request");
  assert.deepEqual(consoleErrors.slice(errorsBefore), [], "the interaction replays logged console errors");
  return out;
}

// 8-bit RGB(A), non-interlaced PNG (what Page.captureScreenshot returns) to { width, height, channels, data }.
function decodePng(buffer) {
  assert.equal(buffer.subarray(1, 4).toString(), "PNG");
  const idat = [];
  let header;
  for (let at = 8; at < buffer.length;) {
    const length = buffer.readUInt32BE(at);
    const type = buffer.subarray(at + 4, at + 8).toString();
    const body = buffer.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], color: body[9], interlace: body[12] };
    if (type === "IDAT") idat.push(body);
    at += 12 + length;
  }
  assert.ok(header.depth === 8 && [2, 6].includes(header.color) && header.interlace === 0, `unsupported PNG ${JSON.stringify(header)}`);
  const channels = header.color === 6 ? 4 : 3;
  const stride = header.width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  const data = Buffer.alloc(stride * header.height);
  for (let y = 0; y < header.height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x];
      const left = x >= channels ? data[y * stride + x - channels] : 0;
      const up = y ? data[(y - 1) * stride + x] : 0;
      const upLeft = y && x >= channels ? data[(y - 1) * stride + x - channels] : 0;
      const paeth = () => {
        const p = left + up - upLeft;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
        return a <= b && a <= c ? left : b <= c ? up : upLeft;
      };
      data[y * stride + x] = (value + [0, left, up, (left + up) >> 1, paeth()][filter]) & 255;
    }
  }
  return { width: header.width, height: header.height, channels, data };
}
const pngCount = async () => decodePng(Buffer.from((await send("Page.captureScreenshot", { format: "png" }, 20_000)).data, "base64"));
// Pixels (of the 7 x 7 blocks around each point) whose colour differs by more than 6 in any channel.
function differingPixels(a, b, points) {
  let count = 0;
  for (const [px, py] of points) {
    for (let y = Math.round(py) - 3; y <= Math.round(py) + 3; y++) {
      for (let x = Math.round(px) - 3; x <= Math.round(px) + 3; x++) {
        const at = (y * a.width + x) * a.channels;
        const bt = (y * b.width + x) * b.channels;
        if ([0, 1, 2].some(k => Math.abs(a.data[at + k] - b.data[bt + k]) > 6)) count++;
      }
    }
  }
  return count;
}

// UI-6 (G11): the bridge scene has raised lanes (z = 8) right above the "ground" lane. In the top view the deck is
// translucent by itself; the cut-away slider below the deck's height removes it, and the pixels over the ground lane
// change. Also: an opaque deck (fade turned off) differs from the cut-away, and a repeated frame is identical.
async function inspectCutaway(screenshot) {
  const errorsBefore = consoleErrors.length;
  await openTab("display");
  await click("#frameButton");
  await click('[data-camera="top"]');
  const settle = settled;
  await settle(); // the camera moves to the top view over a few frames; project only once it has arrived
  const slider = await evaluate(() => { const range = document.querySelector("#cutawayHeight"); return { max: Number(range.max), disabled: range.disabled }; });
  assert.ok(slider.max >= 8 && !slider.disabled, `the cut-away slider spans the deck: ${JSON.stringify(slider)}`);
  // The "ground" lane runs along y = 0 at z = 0 under the span (45..125 m, piers every 28 m from 45) and the exit.
  const lanePoints = await evaluate(() => {
    const rect = document.querySelector("#view").getBoundingClientRect();
    return [[73, 0, 0], [87, 0, 0], [101, 0, 0], [150, 0, 0]].map(point => {
      const screen = globalThis.junctionStudioProbe.project(point);
      return screen && [rect.left + screen[0], rect.top + screen[1]];
    });
  });
  assert.ok(lanePoints.every(point => point && point[0] > 4 && point[1] > 4 && point[0] < 1430 && point[1] < 990), `lane points on screen: ${JSON.stringify(lanePoints)}`);
  const translucent = await pngCount();
  await settle();
  const repeated = await pngCount();
  const control = differingPixels(translucent, repeated, lanePoints);
  assert.equal(control, 0, "a paused top view renders the same frame twice");
  await evaluate(() => {
    const range = document.querySelector("#cutawayHeight");
    range.value = "4";
    range.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  const cut = await pngCount();
  const cutImage = await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000);
  await writeFile(join(output, screenshot), Buffer.from(cutImage.data, "base64"));
  const afterCut = differingPixels(translucent, cut, lanePoints);
  assert.ok(afterCut > 0, "the pixels over the lower lane change when the cut-away removes the deck");
  // Slider back to its top (off) and the fade off: an opaque deck differs from both.
  await evaluate(() => {
    const range = document.querySelector("#cutawayHeight");
    range.value = range.max;
    range.dispatchEvent(new Event("input", { bubbles: true }));
    const toggle = document.querySelector('[data-toggle="overlapFade"]');
    if (toggle.checked) toggle.click();
  });
  await settle();
  const opaque = await pngCount();
  const opaqueVsCut = differingPixels(opaque, cut, lanePoints);
  const opaqueVsFaded = differingPixels(opaque, translucent, lanePoints);
  assert.ok(opaqueVsFaded > 0, "the automatic top-down fade changes the pixels over the lower lane");
  await evaluate(() => { const toggle = document.querySelector('[data-toggle="overlapFade"]'); if (!toggle.checked) toggle.click(); });
  // Realism mode compiles its own shader variants (deck opacity, clip plane, selection fade): render one top view with it on
  // and the cut-away set, then turn both back. A shader the GPU rejects is logged as a console error and fails below.
  await evaluate(() => {
    const realism = document.querySelector('[data-toggle="realism"]');
    if (!realism.checked) realism.click();
    const range = document.querySelector("#cutawayHeight");
    range.value = "4";
    range.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
  const realismRendered = await pngCount();
  assert.ok(realismRendered.width > 0, "realism mode renders a frame with the cut-away set");
  await evaluate(() => {
    const range = document.querySelector("#cutawayHeight");
    range.value = range.max;
    range.dispatchEvent(new Event("input", { bubbles: true }));
    const realism = document.querySelector('[data-toggle="realism"]');
    if (realism.checked) realism.click();
  });
  await settle();
  assert.deepEqual(consoleErrors.slice(errorsBefore), [], "the cut-away check logged console errors");
  return { sliderMax: slider.max, repeatedFrame: control, translucentVsCutaway: afterCut, opaqueVsCutaway: opaqueVsCut, opaqueVsTranslucent: opaqueVsFaded, screenshot };
}

async function inspectEvent(frames, probe, screenshot) {
  const expected = frames.flatMap(frame => frame.events.map(event => ({ event, frame }))).reverse().find(({ event }) =>
    event.type === probe.type && Object.entries(probe.match ?? {}).every(([key, value]) => event[key] === value));
  assert.ok(expected, probe.type);
  const { agent_id: actor, movement_id: movement } = expected.event;
  if (probe.type !== "road_incident_applied") assert.ok(actor, `Missing actor for ${probe.type}`);
  const seconds = expected.frame.observation.time_ns / 1e9;
  const filterVisibility = await evaluate(({ label, queryTerm, filter }) => {
    const search = document.querySelector("#eventSearch");
    search.value = queryTerm ? `${label} ${queryTerm}` : label;
    search.dispatchEvent(new Event("input", { bubbles: true }));
    if (!filter) return;
    const toggle = [...document.querySelectorAll("#eventFilters button")].find(button => button.textContent === filter);
    const hasMatch = () => [...document.querySelectorAll("#eventList .event-row b")].some(row => row.textContent === label);
    if (toggle.getAttribute("aria-pressed") === "true") toggle.click();
    const hidden = toggle.getAttribute("aria-pressed") === "false" && !hasMatch();
    toggle.click();
    return { hidden, shown: toggle.getAttribute("aria-pressed") === "true" && hasMatch() };
  }, probe);
  if (probe.filter) assert.deepEqual(filterVisibility, { hidden: true, shown: true }, `${probe.filter} controls ${probe.label} search results`);
  await until(() => evaluate(label => document.querySelector("#eventList .event-row b")?.textContent === label, probe.label),
    `${probe.label} search result`);
  await click('[data-camera="top"]');
  await openTab("events");
  await click("#eventList .event-row");
  const selection = await evaluate(() => ({ heading: document.querySelector("#eventDetail strong").textContent,
    current: document.querySelector("#eventList .event-row").getAttribute("aria-current") }));
  assert.deepEqual(selection, { heading: `${seconds.toFixed(2)} s・${probe.label}`, current: "true" });
  await until(() => evaluate(seconds => {
    const scrubber = document.querySelector("#scrubber");
    return Math.abs(Number(scrubber.value) - seconds) <= 0.005 && document.querySelector("#playButton").dataset.state === "false" &&
      document.querySelector('[data-camera="orbit"]').getAttribute("aria-pressed") === "true";
  }, seconds), "event focus returns to orbit at the paused frame");
  if (probe.chip) {
    await until(() => evaluate(({ selector, text }) => [...document.querySelectorAll(selector)].some(node =>
      (node.title.split("\n")[0] || node.textContent) === text), probe.chip), `${probe.chip.text} scene indicator`); // the chip reads in words; its id is on hover
  }
  if (probe.slots !== undefined) {
    const { waiting_area_id: areaId, target_channel_id: targetChannel, target_slot: targetSlot } = expected.event;
    const { capacity, slots } = expected.frame.observation.waiting_areas[areaId];
    const occupied = slots.filter(slot => slot.agent_id !== null);
    assert.equal(occupied.length, probe.slots);
    assert.ok(occupied.every(({ agent_id }) => agent_id === actor));
    await until(() => evaluate(({ text, actor, claims, targetCaption }) => {
      const box = [...document.querySelectorAll("#signalsBody .signal")].find(node => node.textContent === text);
      return box?.title.split("\n").filter(line => line.endsWith(`・${actor}`)).length === claims &&
        document.querySelector("#eventDetail").textContent.includes(targetCaption);
    }, { text: `${areaId} ${occupied.length}/${capacity}`, actor, claims: probe.slots,
      targetCaption: `→ ${targetChannel} 第 ${targetSlot + 1} 格` }), "row transfer renders target details and held slots");
  }
  if (actor) {
    const actorButton = `#eventDetail [data-actor=${JSON.stringify(actor)}]`;
    await evaluate(selector => {
      document.querySelector(selector).click();
      document.querySelector('[data-camera="assist"]').click();
    }, actorButton);
    await until(() => evaluate((selector, actor) => document.querySelector(selector).getAttribute("aria-pressed") === "true"
      && [...document.querySelectorAll(".card-details dd")].some(node => node.textContent === actor), actorButton, actor), "participant selected in observation");
    await until(() => evaluate(actor => !document.querySelector("#drivingHud").hidden &&
      document.querySelector('[data-camera="assist"]').getAttribute("aria-pressed") === "true" &&
      document.querySelector("#drivingTarget").title === actor &&
      /[細簡] [1-9]\d*/u.test(document.querySelector("#hud").textContent), actor), "driver assist renders the selected participant");
  }
  const image = await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000);
  await writeFile(join(output, screenshot), Buffer.from(image.data, "base64"));
  if (movement) {
    const movementButton = `#eventDetail [data-movement=${JSON.stringify(movement)}]`;
    await click(movementButton);
    assert.equal(await evaluate(selector => document.querySelector(selector).getAttribute("aria-pressed"), movementButton), "true");
    await until(() => evaluate(() => document.querySelector('[data-camera="orbit"]').getAttribute("aria-pressed") === "true"), "movement focus returns to orbit");
  }
  return { label: probe.label, type: probe.type, eventTime: seconds, actor, movement, slots: probe.slots, filterVisibility, screenshot };
}

// UI-2: send a hand-written scenario file to the compile/run API (the studio service, not the page, does the work), then open the
// replay it produced through the run list and check that it is a C++ replay with vehicles in it. C++ core only.
async function runBuilderApiCase() {
  assert.ok(process.env.JUNCTION_CORE_CLI, "The builder-api case needs JUNCTION_CORE_CLI (the C++ core).");
  activeCase = "builder-api";
  const requestsBefore = externalRequests.size;
  const errorsBefore = consoleErrors.length;
  const scenario = JSON.parse(await readFile(join(root, "studio", "builder", "fixtures", "crossing.scenario.json"), "utf8"));
  scenario.run.duration_s = 60;
  const answer = await evaluate(body => fetch("/studio-api/scenarios/run", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body) }).then(async response => ({ status: response.status, body: await response.json() })), { scenario });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.body.ok, true, JSON.stringify(answer.body.run ?? answer.body.report?.issues));
  assert.equal(answer.body.engine, "cpp");
  assert.equal(answer.body.stage, "done");
  const name = answer.body.run.replay;
  published.add(name);
  const path = join(runs, name);
  const frames = (await readFile(path, "utf8")).trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(line => line.type === "frame");
  assert.equal(frames.length, 601, "the initial frame plus 600 ticks");
  assert.ok(frames.some(frame => frame.observation.agents.length > 0), "the replay has vehicles");
  await openTab("scenes");
  await until(() => evaluate(name => {
    const button = [...document.querySelectorAll("#runList button")].find(item => item.dataset.runName === name);
    if (!button) return false;
    button.click();
    return true;
  }, name), "the run list shows the new replay", 20_000);
  await until(() => evaluate(name => {
    const header = document.querySelector("#sourceName");
    return header.dataset.run === name && !document.querySelector("#loadProgress").textContent.startsWith("讀取中");
  }, name), "replay loaded");
  const shown = await evaluate(() => ({ title: document.querySelector("#sourceName").title, progress: document.querySelector("#loadProgress").textContent }));
  assert.match(shown.title, /C\+\+ 交通核心計算/u, `the replay title says on hover it came from the C++ core: ${shown.title}`);
  assert.match(shown.progress, new RegExp(`^${frames.length} 幀`));
  // The page shows vehicles at some moment: step to a frame with agents and read the vehicle count the HUD reports.
  const withAgents = frames.find(frame => frame.observation.agents.length >= 2);
  assert.ok(withAgents, "a frame with two or more vehicles");
  await evaluate(seconds => {
    const scrubber = document.querySelector("#scrubber");
    scrubber.value = String(seconds);
    scrubber.dispatchEvent(new Event("input", { bubbles: true }));
    scrubber.dispatchEvent(new Event("change", { bubbles: true }));
  }, withAgents.observation.time_ns / 1e9);
  await delay(800);
  const image = await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000);
  await writeFile(join(output, "builder-api.png"), Buffer.from(image.data, "base64"));
  assert.equal(externalRequests.size, requestsBefore, "the builder-api case made no external network request");
  assert.deepEqual(consoleErrors.slice(errorsBefore), [], "the builder-api case logged console errors");
  return { replay: name, title: shown.title, frames: frames.length, vehicles_max: Math.max(...frames.map(frame => frame.observation.agents.length)),
    package_sha256: answer.body.package_sha256, replay_sha256: answer.body.run.replay_sha256 };
}

// UI-3: draw a crossing on the 蓋路 canvas with real mouse input, make it a signalised junction with two entries, undo an edit, press
// 模擬 and check that the C++ replay opens, then come back to the editor and check the narrow (390 px) layout. C++ core only.
async function runBuilderCase() {
  assert.ok(process.env.JUNCTION_CORE_CLI, "The builder case needs JUNCTION_CORE_CLI (the C++ core).");
  activeCase = "builder";
  const clearedScenarios = await clearScenarios();
  const requestsBefore = externalRequests.size;
  const errorsBefore = consoleErrors.length;
  const mouse = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
  // World metres to page pixels, using the view the canvas publishes in data-view.
  const toPage = async (wx, wy) => evaluate((x, y) => {
    const canvas = document.querySelector("#builderPanel .bld-canvas");
    const rect = canvas.getBoundingClientRect(), view = JSON.parse(canvas.dataset.view);
    return [rect.left + view.width / 2 + (x - view.cx) * view.scale, rect.top + view.height / 2 - (y - view.cy) * view.scale];
  }, wx, wy);
  const clickWorld = async (wx, wy, count = 1) => {
    const [x, y] = await toPage(wx, wy);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
    for (let i = 1; i <= count; i++) { await mouse("mousePressed", x, y, { clickCount: i }); await mouse("mouseReleased", x, y, { clickCount: i }); }
  };
  const saved = async () => {
    await until(() => evaluate(() => document.querySelector("#builderPanel .bld-save")?.dataset.status === "saved"), "the canvas autosaved", 10_000);
    const { scenarios } = await json("/studio-api/scenarios");
    assert.equal(scenarios.length, 1, "one scenario file");
    return (await json(`/studio-api/scenarios/${encodeURIComponent(scenarios[0].id)}`)).scenario;
  };
  const tool = name => click(`#builderPanel [data-tool="${name}"]`);
  const key = async (name, modifiers = 0, extra = {}) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: name, modifiers, ...extra });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: name, modifiers });
  };

  // open the editor
  await until(() => evaluate(() => !document.querySelector("#builderMode")?.hidden), "the 蓋路 button appears once the service answers");
  await toggleBuilder();
  await until(() => evaluate(() => {
    const canvas = document.querySelector("#builderPanel .bld-canvas");
    return !document.querySelector("#builderPanel").hidden && canvas?.style.width && canvas.dataset.view;
  }), "the canvas is sized");
  await canvasSettled();
  assert.equal(await evaluate(() => document.querySelector("#builderMode").getAttribute("aria-pressed")), "true");
  assert.equal(await evaluate(() => document.querySelector("#viewport").hidden), true, "the 3D stage gives way to the editor");

  // draw west-east, then south-north across it: a double click (a second click on the same point) ends each road
  await tool("draw");
  await clickWorld(-100, 0); await clickWorld(100, 0, 2);
  const afterFirst = await saved();
  assert.equal(afterFirst.roads.length, 1);
  await clickWorld(0, -60); await clickWorld(0, 60, 2);
  const crossing = await saved();
  assert.equal(crossing.roads.length, 4, "the second road cut the first: four roads meet");
  assert.equal(crossing.nodes.length, 5);
  const centre = crossing.nodes.find(node => Math.abs(node.x) < 0.01 && Math.abs(node.y) < 0.01);
  assert.ok(centre, `a junction node at the crossing: ${JSON.stringify(crossing.nodes)}`);
  assert.equal(centre.kind, "junction");

  // the junction: signal, plus an entry on the west and the south end
  await tool("junction");
  await clickWorld(0, 0);
  await until(() => evaluate(() => document.querySelector('#builderPanel [data-field="bld-control"]')), "the junction inspector");
  await evaluate(() => {
    const select = document.querySelector('#builderPanel [data-field="bld-control"]');
    select.value = "signal";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await until(() => evaluate(() => document.querySelector('#builderPanel [data-field="bld-green"]')), "the signal timing rows");
  await evaluate(() => {
    const input = document.querySelector('#builderPanel [data-field="bld-green"]');
    input.value = "18";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await tool("entry");
  await clickWorld(-100, 0); await clickWorld(0, -60);
  const configured = await saved();
  assert.equal(configured.junctions[0].control.type, "signal");
  assert.equal(configured.junctions[0].signal.green_s, 18);
  assert.equal(configured.demand.entries.length, 2);
  assert.equal(JSON.stringify(configured.roads), JSON.stringify(crossing.roads), "setting controls does not touch the roads");

  // undo: one more road, then Ctrl+Z brings the canvas back to the previous file
  await tool("draw");
  await clickWorld(-60, 40); await clickWorld(-60, 80, 2);
  const extra = await saved();
  assert.equal(extra.roads.length, 5);
  await evaluate(() => document.querySelector("#builderPanel .bld-canvas").focus());
  await key("z", 2, { code: "KeyZ", windowsVirtualKeyCode: 90 });
  const undone = await until(async () => { const doc = await saved(); return doc.roads.length === 4 ? doc : null; }, "undo removes the road again");
  assert.equal(JSON.stringify(undone), JSON.stringify(configured), "after undo the file is the one before the extra road");
  await key("Z", 2 | 8, { code: "KeyZ", windowsVirtualKeyCode: 90 });
  await until(async () => (await saved()).roads.length === 5, "redo brings it back");
  await evaluate(() => document.querySelector("#builderPanel .bld-canvas").focus());
  await key("z", 2, { code: "KeyZ", windowsVirtualKeyCode: 90 });
  await until(async () => (await saved()).roads.length === 4, "undo again");

  // the check: no blocker, then 模擬 is on; the report is the compiler's own
  await until(() => evaluate(() => /0 擋住/.test(document.querySelector("#builderPanel .bld-summary")?.textContent ?? "")
    && !document.querySelector("#builderPanel .bld-simulate").disabled), "the check passes and 模擬 is enabled", 20_000);
  const summary = await evaluate(() => document.querySelector("#builderPanel .bld-summary").textContent);
  const assumptions = await evaluate(() => document.querySelector("#builderPanel .bld-assumptions summary")?.textContent ?? "");
  await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000).then(image => writeFile(join(output, "builder-editor.png"), Buffer.from(image.data, "base64")));

  // run it
  await click("#builderPanel .bld-simulate");
  await until(() => evaluate(() => {
    const header = document.querySelector("#sourceName");
    return document.querySelector("#builderPanel").hidden && header.dataset.run && !document.querySelector("#loadProgress").textContent.startsWith("讀取中");
  }), "the replay opened in the 3D view", 90_000);
  const shown = await evaluate(() => ({ name: document.querySelector("#sourceName").dataset.run, title: document.querySelector("#sourceName").title,
    progress: document.querySelector("#loadProgress").textContent, button: document.querySelector("#builderMode").textContent, viewportHidden: document.querySelector("#viewport").hidden }));
  published.add(shown.name);
  assert.match(shown.title, /C\+\+ 交通核心計算/u, `the replay is tagged C++: ${shown.title}`);
  assert.equal(shown.viewportHidden, false, "the 3D stage is back");
  assert.equal(shown.button, "回到編輯");
  const frames = (await readFile(join(runs, shown.name), "utf8")).trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(line => line.type === "frame");
  assert.ok(frames.length > 100, `${frames.length} frames`);
  assert.match(shown.progress, new RegExp(`^${frames.length} 幀`));
  assert.ok(frames.some(frame => frame.observation.agents.length > 0), "the replay has vehicles");
  const withAgents = frames.find(frame => frame.observation.agents.length >= 2) ?? frames.find(frame => frame.observation.agents.length >= 1);
  await evaluate(seconds => {
    const scrubber = document.querySelector("#scrubber");
    scrubber.value = String(seconds);
    scrubber.dispatchEvent(new Event("input", { bubbles: true }));
    scrubber.dispatchEvent(new Event("change", { bubbles: true }));
  }, withAgents.observation.time_ns / 1e9);
  await delay(800);
  await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000).then(image => writeFile(join(output, "builder-replay.png"), Buffer.from(image.data, "base64")));

  // back to the editor: the drawing is still there
  await toggleBuilder();
  await until(() => evaluate(() => !document.querySelector("#builderPanel").hidden), "the editor is back");
  const again = await saved();
  assert.equal(JSON.stringify(again), JSON.stringify(undone), "the file did not change while the replay was open");
  assert.equal(await evaluate(() => document.querySelector("#builderMode").getAttribute("aria-pressed")), "true");

  // reload the page: the editor restores the saved scenario
  await send("Page.navigate", { url: base });
  await until(() => evaluate(() => document.querySelector("#hud")?.textContent.includes("fps")), "the page reloaded");
  await until(() => evaluate(() => !document.querySelector("#builderMode")?.hidden), "the 蓋路 button is back");
  await toggleBuilder();
  await until(() => evaluate(() => /4 條道路・2 個入口・1 個路口/.test(document.querySelector('#builderPanel [data-role="stats"]')?.textContent ?? "")), "the saved crossing is restored after a reload");

  // narrow layout: nothing overflows sideways at 390 px
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await delay(600);
  const narrow = await evaluate(() => {
    const panel = document.querySelector("#builderPanel"), side = panel.querySelector(".bld-side"), canvas = panel.querySelector(".bld-canvas");
    const wide = [...panel.querySelectorAll("*")].filter(node => node.getClientRects().length && node.getBoundingClientRect().right > window.innerWidth + 1
      && !node.closest(".bld-scroll")).map(node => `${node.tagName}.${node.className}`).slice(0, 8);
    return { width: window.innerWidth, doc: document.documentElement.scrollWidth, body: document.body.scrollWidth, panel: panel.scrollWidth, panelClient: panel.clientWidth,
      side: side.scrollWidth, sideClient: side.clientWidth, canvasWidth: canvas.getBoundingClientRect().width, canvasHeight: canvas.getBoundingClientRect().height, wide };
  });
  await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000).then(image => writeFile(join(output, "builder-narrow.png"), Buffer.from(image.data, "base64")));
  assert.ok(narrow.doc <= narrow.width && narrow.body <= narrow.width, `the page does not scroll sideways: ${JSON.stringify(narrow)}`);
  assert.ok(narrow.panel <= narrow.panelClient && narrow.side <= narrow.sideClient, `the editor does not overflow: ${JSON.stringify(narrow)}`);
  assert.deepEqual(narrow.wide, [], "no control sticks out of the 390 px screen");
  assert.ok(narrow.canvasWidth > 300 && narrow.canvasHeight > 150, `the canvas is usable: ${JSON.stringify(narrow)}`);
  await send("Emulation.clearDeviceMetricsOverride");
  await delay(400);

  assert.equal(externalRequests.size, requestsBefore, "the builder case made no external network request");
  assert.deepEqual(consoleErrors.slice(errorsBefore), [], "the builder case logged console errors");
  return { summary, assumptions, frames: frames.length, vehicles_max: Math.max(...frames.map(frame => frame.observation.agents.length)), replay: shown.name, title: shown.title, narrow, clearedScenarios };
}

// UI-7: the interchange builder on the 蓋路 canvas, with real mouse input. Place a diamond, change a parameter (one that breaks the
// design code first: the report turns red and 模擬 stays on; then back), edit the phase of a signalised end, run on the C++ core, open
// the replay and use the cut-away (UI-6) over the cross road. C++ core only.
async function runInterchangeCase() {
  assert.ok(process.env.JUNCTION_CORE_CLI, "The interchange case needs JUNCTION_CORE_CLI (the C++ core).");
  activeCase = "interchange";
  const clearedScenarios = await clearScenarios();
  const requestsBefore = externalRequests.size;
  const errorsBefore = consoleErrors.length;
  const mouse = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
  const toPage = async (wx, wy) => evaluate((x, y) => {
    const canvas = document.querySelector("#builderPanel .bld-canvas");
    const rect = canvas.getBoundingClientRect(), view = JSON.parse(canvas.dataset.view);
    return [rect.left + view.width / 2 + (x - view.cx) * view.scale, rect.top + view.height / 2 - (y - view.cy) * view.scale];
  }, wx, wy);
  const clickWorld = async (wx, wy) => {
    const [x, y] = await toPage(wx, wy);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
    await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y);
  };
  const shot = async name => send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000).then(image => writeFile(join(output, name), Buffer.from(image.data, "base64")));
  const saved = async predicate => {
    const read = async () => {
      await until(() => evaluate(() => document.querySelector("#builderPanel .bld-save")?.dataset.status === "saved"), "the canvas autosaved", 10_000);
      const { scenarios } = await json("/studio-api/scenarios");
      assert.equal(scenarios.length, 1, "one scenario file");
      return (await json(`/studio-api/scenarios/${encodeURIComponent(scenarios[0].id)}`)).scenario;
    };
    return predicate ? until(async () => { const doc = await read(); return predicate(doc) ? doc : null; }, "the saved file shows the edit", 12_000) : read();
  };
  const setField = (field, value) => evaluate((field, value) => {
    const input = document.querySelector(`#builderPanel [data-field="${field}"]`);
    if (!input) throw new Error(`no field ${field}`);
    input.value = String(value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, field, value);
  const standards = () => evaluate(() => {
    const summary = document.querySelector('#builderPanel [data-role="standards"] .bld-standards-summary');
    return summary ? { text: summary.textContent, fail: Number(summary.dataset.fail), red: document.querySelectorAll('#builderPanel [data-role="standards"] .bld-standards-fail li').length } : null;
  });

  // a fresh page: the builder case before this one leaves the editor open, and 蓋路 would then close it; its draft must not come back either
  await evaluate(() => localStorage.removeItem("junction-studio.builder-draft"));
  await send("Page.navigate", { url: base });
  await until(() => evaluate(() => document.querySelector("#hud")?.textContent.includes("fps")), "the page reloaded for a fresh editor");
  await until(() => evaluate(() => !document.querySelector("#builderMode")?.hidden), "the 蓋路 button appears once the service answers");
  await toggleBuilder();
  await until(() => evaluate(() => { const canvas = document.querySelector("#builderPanel .bld-canvas"); return !document.querySelector("#builderPanel").hidden && canvas?.style.width && canvas.dataset.view; }), "the canvas is sized");
  await canvasSettled();

  // the piece tool: pick the diamond in the toolbar, click the canvas
  await until(() => evaluate(() => document.querySelectorAll('#builderPanel .bld-toolbar select[aria-label="交流道型式"] option').length === 12), "the 12 types are in the list");
  const names = await evaluate(() => [...document.querySelectorAll('#builderPanel .bld-toolbar select[aria-label="交流道型式"] option')].map(option => option.textContent));
  await click('#builderPanel [data-tool="piece"]');
  await evaluate(() => { const select = document.querySelector('#builderPanel .bld-toolbar select[aria-label="交流道型式"]'); select.value = "diamond"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await clickWorld(0, 0);
  const placed = await saved(doc => doc.pieces?.length === 1);
  assert.equal(placed.pieces[0].template, "diamond");
  assert.deepEqual(placed.pieces[0].params, {});
  assert.deepEqual([placed.roads.length, placed.nodes.length], [0, 0]);
  const anchor = placed.pieces[0].anchor;
  assert.ok(Math.abs(anchor.x) < 1 && Math.abs(anchor.y) < 1, `placed where it was clicked: ${JSON.stringify(anchor)}`);

  // tools that do not fit are greyed out with the reason
  const greyed = await evaluate(() => { const button = document.querySelector('#builderPanel [data-tool="draw"]'); return { disabled: button.disabled, title: button.title, reasons: document.querySelector("#builderPanel .bld-tool-reasons")?.textContent }; });
  assert.equal(greyed.disabled, true);
  assert.match(greyed.title, /交流道/u);
  assert.match(greyed.reasons, /灰掉的工具/u);

  // the form is generated from the template, the standards report is live
  await until(() => evaluate(() => document.querySelector('#builderPanel [data-field="bld-p-mainline.lanes"]')), "the parameter form");
  const formFields = await evaluate(() => [...document.querySelectorAll('#builderPanel [data-field^="bld-p-"]')].map(input => input.dataset.field.slice(6)));
  const schemaKeys = (await (await fetch(`${base}/studio-api/scenarios/pieces/form/diamond`)).json()).form.groups.flatMap(group => group.fields.map(field => field.key));
  assert.deepEqual(formFields, schemaKeys, "the form lists the template's own parameters");
  await until(async () => (await standards())?.fail === 0 && (await standards()).text.includes("合規"), "the standards report of the default diamond");
  const conforming = await standards();
  await click('#builderPanel button[aria-label="取景"]');
  await canvasSettled();
  await shot("interchange-editor.png");

  // a parameter that breaks the design code: the report turns red, the piece still generates and 模擬 stays on
  await setField("bld-p-level_separation_m", 30);
  await until(async () => (await standards())?.fail > 0, "the failing rows appear", 12_000);
  const broken = await standards();
  assert.equal(broken.red, broken.fail, "every failing row is listed in the red list");
  const redStyle = await evaluate(() => { const li = document.querySelector('#builderPanel [data-role="standards"] .bld-standards-fail li'); return { color: getComputedStyle(li).color, text: li.textContent }; });
  assert.match(redStyle.text, /不合規/u);
  await until(() => evaluate(() => /[1-9]\d* 警告　0 擋住/.test(document.querySelector("#builderPanel .bld-summary")?.textContent ?? "") && !document.querySelector("#builderPanel .bld-simulate").disabled), "the non-conforming set is a warning, 模擬 is still on", 20_000);
  await shot("interchange-red.png");
  await evaluate(() => [...document.querySelectorAll("#builderPanel button.bld-reset")].find(button => button.getAttribute("aria-label").includes("立體分隔高差")).click());
  await until(async () => (await standards())?.fail === 0, "the report is clean again after 還原", 12_000);

  // real edits that stay: a longer cross road, half the demand, and the phase of a signalised end
  await setField("bld-p-crossroad.half_length_m", 320);
  await setField("bld-piece-demand", 0.6);
  const edited = await saved(doc => doc.pieces[0].params["crossroad.half_length_m"] === 320 && doc.pieces[0].demand_scale === 0.6);
  assert.equal(edited.pieces[0].params.level_separation_m, undefined, "the reset removed the override");
  const preview = await evaluate(async params => (await fetch("/studio-api/scenarios/pieces/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ template: "diamond", params }) })).json(), edited.pieces[0].params);
  assert.equal(preview.ok, true);
  const terminal = preview.terminals[0];
  await click('#builderPanel [data-tool="junction"]');
  await clickWorld(anchor.x + terminal.x, anchor.y + terminal.y);
  await until(() => evaluate(() => document.querySelector('#builderPanel [data-field="bld-terminal-0-green_s"]')), "the signalised end opens as a junction");
  const cycleBefore = await evaluate(() => document.querySelector('#builderPanel [data-role="cycle"]').textContent);
  assert.match(cycleBefore, /週期 75 秒/u);
  await setField("bld-terminal-0-green_s", 24);
  const phased = await saved(doc => doc.pieces[0].params["terminal_plan.phases.0.green_s"] === 24);
  assert.equal(phased.pieces[0].params["terminal_plan.cycle_s"], 69);
  assert.match(await evaluate(() => document.querySelector('#builderPanel [data-role="cycle"]').textContent), /週期 69 秒/u);
  await shot("interchange-terminal.png");

  // the translucent upper level (plan view)
  await click('#builderPanel [data-tool="select"]');
  const fade = await evaluate(() => { const button = document.querySelector("#builderPanel .bld-fade"); const before = button.getAttribute("aria-pressed"); button.click(); return [before, button.getAttribute("aria-pressed")]; });
  assert.deepEqual(fade, ["true", "false"]);
  await evaluate(() => document.querySelector("#builderPanel .bld-fade").click());

  // the check, then run it
  await until(() => evaluate(() => /0 擋住/.test(document.querySelector("#builderPanel .bld-summary")?.textContent ?? "") && !document.querySelector("#builderPanel .bld-simulate").disabled), "the check passes and 模擬 is enabled", 20_000);
  const summaryText = await evaluate(() => document.querySelector("#builderPanel .bld-summary").textContent);
  await click("#builderPanel .bld-simulate");
  await until(() => evaluate(() => { const header = document.querySelector("#sourceName"); return document.querySelector("#builderPanel").hidden && header.dataset.run && !document.querySelector("#loadProgress").textContent.startsWith("讀取中"); }), "the replay opened in the 3D view", 90_000);
  const shown = await evaluate(() => ({ name: document.querySelector("#sourceName").dataset.run, title: document.querySelector("#sourceName").title, progress: document.querySelector("#loadProgress").textContent,
    button: document.querySelector("#builderMode").textContent }));
  published.add(shown.name);
  assert.match(shown.title, /C\+\+ 交通核心計算/u, `the replay is tagged C++: ${shown.title}`);
  assert.equal(shown.button, "回到編輯");
  const frames = (await readFile(join(runs, shown.name), "utf8")).trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(line => line.type === "frame");
  assert.ok(frames.length > 500, `${frames.length} frames`);
  const busiest = frames.reduce((best, frame) => (frame.observation.agents.length > best.observation.agents.length ? frame : best), frames[0]);
  assert.ok(busiest.observation.agents.length >= 30, `vehicles on the interchange: ${busiest.observation.agents.length}`);
  assert.match(shown.progress, new RegExp(`^${frames.length} 幀`));
  await evaluate(seconds => { const scrubber = document.querySelector("#scrubber"); scrubber.value = String(seconds); scrubber.dispatchEvent(new Event("input", { bubbles: true })); scrubber.dispatchEvent(new Event("change", { bubbles: true })); }, busiest.observation.time_ns / 1e9);
  await delay(800);

  // UI-6 cut-away over the cross road: top view, zoomed on the crossing, deck on or cut at 4 m
  await openTab("display");
  await click("#frameButton");
  await click('[data-camera="top"]');
  await delay(800);
  const crossing = [anchor.x, anchor.y, 0];
  const centre = await evaluate(point => { const rect = document.querySelector("#view").getBoundingClientRect(); const at = globalThis.junctionStudioProbe.project(point); return at && [rect.left + at[0], rect.top + at[1]]; }, crossing);
  assert.ok(centre, "the crossing is on screen");
  for (let i = 0; i < 7; i++) { await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: centre[0], y: centre[1], deltaX: 0, deltaY: -240 }); await delay(60); }
  await settled();
  const slider = await evaluate(() => { const range = document.querySelector("#cutawayHeight"); return { max: Number(range.max), disabled: range.disabled }; });
  assert.ok(slider.max >= 7 && !slider.disabled, `the cut-away slider spans the cross road: ${JSON.stringify(slider)}`);
  const lanes = preview.lanes.filter(lane => /^EB-through-\d$/.test(lane.id));
  const under = await evaluate((lanes, anchor) => {
    const rect = document.querySelector("#view").getBoundingClientRect();
    return lanes.map(lane => { const i = lane.points.findIndex((p, k) => k > 0 && lane.points[k - 1][0] <= 0 && p[0] >= 0), a = lane.points[i - 1], b = lane.points[i]; const at = [0, a[1] + (b[1] - a[1]) * (b[0] === a[0] ? 0 : (0 - a[0]) / (b[0] - a[0]))]; const screen = globalThis.junctionStudioProbe.project([anchor.x + at[0], anchor.y + at[1], 0]); return screen && [rect.left + screen[0], rect.top + screen[1]]; });
  }, lanes, anchor);
  assert.ok(under.every(point => point && point[0] > 4 && point[1] > 4 && point[0] < 1430 && point[1] < 990), `lane points on screen: ${JSON.stringify(under)}`);
  const settle = settled;
  await evaluate(() => { const range = document.querySelector("#cutawayHeight"); range.value = range.max; range.dispatchEvent(new Event("input", { bubbles: true })); });
  await settle();
  const deckOn = await pngCount();
  await settle();
  assert.equal(differingPixels(deckOn, await pngCount(), under), 0, "a paused top view renders the same frame twice");
  await shot("interchange-deck.png");
  await evaluate(() => { const range = document.querySelector("#cutawayHeight"); range.value = "4"; range.dispatchEvent(new Event("input", { bubbles: true })); });
  await settle();
  const deckCut = await pngCount();
  await shot("interchange-cutaway.png");
  const cutDiff = differingPixels(deckOn, deckCut, under);
  assert.ok(cutDiff > 0, "the pixels over the freeway lanes change when the cut-away removes the cross road");
  await evaluate(() => { const range = document.querySelector("#cutawayHeight"); range.value = range.max; range.dispatchEvent(new Event("input", { bubbles: true })); });

  // back to the editor: the piece is still there; then a reload restores it
  await toggleBuilder();
  await until(() => evaluate(() => !document.querySelector("#builderPanel").hidden), "the editor is back");
  const again = await saved();
  assert.equal(JSON.stringify(again.pieces), JSON.stringify(phased.pieces), "the file did not change while the replay was open");
  await send("Page.navigate", { url: base });
  await until(() => evaluate(() => document.querySelector("#hud")?.textContent.includes("fps")), "the page reloaded");
  await until(() => evaluate(() => !document.querySelector("#builderMode")?.hidden), "the 蓋路 button is back");
  await toggleBuilder();
  await until(() => evaluate(() => /1 個交流道（ic1）/.test(document.querySelector('#builderPanel [data-role="stats"]')?.textContent ?? "")), "the saved interchange is restored after a reload");
  await until(async () => (await standards())?.text.includes("合規"), "the standards report is back after the reload", 12_000);

  // narrow layout: nothing overflows sideways at 390 px
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await delay(600);
  const narrow = await evaluate(() => {
    const panel = document.querySelector("#builderPanel"), side = panel.querySelector(".bld-side");
    const wide = [...panel.querySelectorAll("*")].filter(node => node.getClientRects().length && node.getBoundingClientRect().right > window.innerWidth + 1 && !node.closest(".bld-scroll")).map(node => `${node.tagName}.${node.className}`).slice(0, 8);
    return { width: window.innerWidth, doc: document.documentElement.scrollWidth, panel: panel.scrollWidth, panelClient: panel.clientWidth, side: side.scrollWidth, sideClient: side.clientWidth, wide };
  });
  await shot("interchange-narrow.png");
  assert.ok(narrow.doc <= narrow.width, `the page does not scroll sideways: ${JSON.stringify(narrow)}`);
  assert.ok(narrow.panel <= narrow.panelClient && narrow.side <= narrow.sideClient, `the editor does not overflow: ${JSON.stringify(narrow)}`);
  assert.deepEqual(narrow.wide, [], "no control sticks out of the 390 px screen");
  await send("Emulation.clearDeviceMetricsOverride");
  await delay(400);

  assert.equal(externalRequests.size, requestsBefore, "the interchange case made no external network request");
  assert.deepEqual(consoleErrors.slice(errorsBefore), [], "the interchange case logged console errors");
  return { types_listed: names.length, form_fields: formFields.length, conforming: conforming.text, broken: { fail: broken.fail, red_rows: broken.red, red_color: redStyle.color }, summary: summaryText, terminal_cycle: [cycleBefore, "週期 69 秒"],
    frames: frames.length, vehicles_max: busiest.observation.agents.length, replay: shown.name, title: shown.title, cutaway: { slider_max: slider.max, pixels_changed: cutDiff }, narrow, clearedScenarios };
}

// UI-4: custom-scenario mode on the 蓋路 canvas, all with real mouse input. Draw one road, put an entry on its west end (with a
// vehicle mix), the ego on a lane and a broken-down car further along, drag the car's bar on the time table, run on the C++ core, then
// find the breakdown in the event list and the ego in the inspector; back in the editor the lanes are coloured by the run's mean
// speeds, and the package exports as a zip. Self-contained: it does not depend on the `builder` case. C++ core only.
async function runCustomScenarioCase() {
  assert.ok(process.env.JUNCTION_CORE_CLI, "The custom-scenario case needs JUNCTION_CORE_CLI (the C++ core).");
  activeCase = "custom-scenario";
  const clearedScenarios = await clearScenarios();
  // A fresh page: the builder case leaves its editor open with its drawing, and a click on 蓋路 would close it instead of opening a new one.
  // The editor also restores its last draft from localStorage; the interchange case leaves a lone piece there, which greys out the road tools.
  await evaluate(() => localStorage.removeItem("junction-studio.builder-draft"));
  await send("Page.navigate", { url: base });
  await until(() => evaluate(() => document.querySelector("#hud")?.textContent.includes("fps")), "the page reloaded for a fresh editor");
  const requestsBefore = externalRequests.size;
  const errorsBefore = consoleErrors.length;
  const mouse = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
  const toPage = async (wx, wy) => evaluate((x, y) => {
    const canvas = document.querySelector("#builderPanel .bld-canvas");
    const rect = canvas.getBoundingClientRect(), view = JSON.parse(canvas.dataset.view);
    return [rect.left + view.width / 2 + (x - view.cx) * view.scale, rect.top + view.height / 2 - (y - view.cy) * view.scale];
  }, wx, wy);
  const clickWorld = async (wx, wy, count = 1) => {
    const [x, y] = await toPage(wx, wy);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", buttons: 0 });
    for (let i = 1; i <= count; i++) { await mouse("mousePressed", x, y, { clickCount: i }); await mouse("mouseReleased", x, y, { clickCount: i }); }
  };
  const saved = async () => {
    await until(() => evaluate(() => document.querySelector("#builderPanel .bld-save")?.dataset.status === "saved"), "the canvas autosaved", 10_000);
    const { scenarios } = await json("/studio-api/scenarios");
    assert.equal(scenarios.length, 1, "one scenario file");
    return (await json(`/studio-api/scenarios/${encodeURIComponent(scenarios[0].id)}`)).scenario;
  };
  const tool = name => click(`#builderPanel [data-tool="${name}"]`);
  const setField = (field, value) => evaluate((name, text) => {
    const input = document.querySelector(`#builderPanel [data-field="${name}"]`);
    input.value = String(text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, field, value);
  const field = name => until(() => evaluate(selector => document.querySelector(`#builderPanel [data-field="${selector}"]`), name), `the ${name} field`);

  await until(() => evaluate(() => !document.querySelector("#builderMode")?.hidden), "the 蓋路 button appears once the service answers");
  await toggleBuilder();
  await until(() => evaluate(() => {
    const canvas = document.querySelector("#builderPanel .bld-canvas");
    return !document.querySelector("#builderPanel").hidden && canvas?.style.width && canvas.dataset.view;
  }), "the canvas is sized");
  await canvasSettled();
  await field("bld-duration");
  await setField("bld-duration", 40);

  // one east-west road, an entry on its west end with a car/motorcycle mix
  await tool("draw");
  await clickWorld(-100, 0); await clickWorld(100, 0, 2);
  await tool("entry");
  await clickWorld(-100, 0);
  await field("bld-mix-motorcycle");
  await setField("bld-mix-motorcycle", 1);
  await until(() => evaluate(() => /機車 50%/.test(document.querySelector('#builderPanel [data-role="mix-shares"]')?.textContent ?? "")), "the mix shares update");

  // the ego on the eastbound lane (south side of the line), with a one-row script
  await tool("ego");
  await clickWorld(-60, -1.6);
  await field("bld-ego-speed");
  await setField("bld-ego-speed", 5);
  await click("#builderPanel .bld-script + button");
  // a broken-down car further along the same lane
  await tool("event");
  await evaluate(() => { const select = document.querySelector('#builderPanel [aria-label="事件種類"]'); select.value = "breakdown"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await clickWorld(40, -1.6);
  await field("bld-event-from");
  const placed = await saved();
  assert.equal(placed.roads.length, 1);
  assert.equal(placed.demand.entries.length, 1);
  assert.deepEqual(placed.demand.entries[0].mix, { car: 1, motorcycle: 1 });
  assert.equal(placed.ego.road, placed.roads[0].id);
  assert.equal(placed.ego.direction, "forward");
  assert.equal(placed.ego.speed_mps, 5);
  assert.equal(placed.ego.script.length, 1);
  assert.equal(placed.ego.destination, placed.roads[0].to, "the ego drives on to the east end");
  assert.deepEqual(placed.events.map(event => [event.kind, event.direction, event.lane_index, event.from_s]), [["breakdown", "forward", 0, 0]]);
  assert.ok(Math.abs(placed.events[0].s_m - 140) < 2, `the breakdown is 140 m along the road: ${placed.events[0].s_m}`);

  // the time table lists the script row and the breakdown; dragging the breakdown's bar moves its start time
  await until(() => evaluate(() => document.querySelectorAll("#builderPanel .bld-bar").length === 2), "the time table has two bars");
  const bar = await evaluate(() => { const rect = document.querySelector('#builderPanel .bld-bar[data-key="event:breakdown-1"]').getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: rect.width }; });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: bar.x, y: bar.y, button: "none", buttons: 0 });
  await mouse("mousePressed", bar.x, bar.y);
  for (let i = 1; i <= 5; i++) await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: bar.x + 12 * i, y: bar.y, button: "left", buttons: 1 });
  await mouse("mouseReleased", bar.x + 60, bar.y);
  const dragged = await until(async () => { const doc = await saved(); return doc.events[0].from_s > 0 ? doc : null; }, "the drag moved the breakdown's start");
  assert.ok(dragged.events[0].from_s > 0.5 && dragged.events[0].from_s < 20, `moved to ${dragged.events[0].from_s} s`);
  await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000).then(image => writeFile(join(output, "custom-editor.png"), Buffer.from(image.data, "base64")));

  // the check passes, then run it
  await until(() => evaluate(() => /0 擋住/.test(document.querySelector("#builderPanel .bld-summary")?.textContent ?? "")
    && !document.querySelector("#builderPanel .bld-simulate").disabled), "the check passes and 模擬 is enabled", 20_000);
  assert.equal(await evaluate(() => document.querySelector("#builderPanel .bld-export").disabled), false, "export is on once nothing blocks");
  await click("#builderPanel .bld-simulate");
  await until(() => evaluate(() => {
    const header = document.querySelector("#sourceName");
    return document.querySelector("#builderPanel").hidden && header.dataset.run && !document.querySelector("#loadProgress").textContent.startsWith("讀取中");
  }), "the replay opened in the 3D view", 90_000);
  const shown = await evaluate(() => ({ name: document.querySelector("#sourceName").dataset.run, title: document.querySelector("#sourceName").title }));
  published.add(shown.name);
  assert.match(shown.title, /C\+\+ 交通核心計算/u);
  const frames = (await readFile(join(runs, shown.name), "utf8")).trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(line => line.type === "frame");
  assert.equal(frames.length, 401, "40 s at 10 ticks per second plus the first frame");
  const disabled = frames.flatMap(frame => frame.events).find(event => event.type === "vehicle_disabled");
  assert.equal(disabled?.agent_id, "breakdown-1", "the core disabled the placed car");
  assert.ok(frames.some(frame => frame.observation.agents.some(agent => agent.id === "ego")), "the ego is in the replay");

  // the event list has the breakdown; picking it selects that car in the observation panel
  await openTab("events");
  await evaluate(() => { const search = document.querySelector("#eventSearch"); search.value = "車輛失去行駛能力"; search.dispatchEvent(new Event("input", { bubbles: true })); });
  await until(() => evaluate(() => document.querySelector("#eventList .event-row b")?.textContent === "車輛失去行駛能力"), "the breakdown is in the event list");
  await evaluate(() => [...document.querySelectorAll("#eventList .event-row")].find(row => row.outerHTML.includes("breakdown-1")).click());
  await click('#eventDetail [data-actor="breakdown-1"]');
  await until(() => evaluate(() => [...document.querySelectorAll(".card-details dd")].some(node => node.textContent === "breakdown-1")), "the breakdown car is selected");
  // the ego can be picked in the inspector from its own event
  await evaluate(() => { const search = document.querySelector("#eventSearch"); search.value = "ego"; search.dispatchEvent(new Event("input", { bubbles: true })); });
  await until(() => evaluate(() => document.querySelectorAll("#eventList .event-row").length > 0), "the ego has events");
  await openTab("events");
  await click("#eventList .event-row");
  await click('#eventDetail [data-actor="ego"]');
  await until(() => evaluate(() => [...document.querySelectorAll(".card-details dd")].some(node => node.textContent === "ego")), "the ego is selected in the inspector");
  await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000).then(image => writeFile(join(output, "custom-replay.png"), Buffer.from(image.data, "base64")));

  // back to the editor: the lanes are coloured by the run (the eastbound lane had traffic, the westbound one none)
  await toggleBuilder();
  await until(() => evaluate(() => !document.querySelector("#builderPanel").hidden && document.querySelector("#builderPanel .bld-canvas").dataset.grades), "the lanes are coloured");
  const grades = Object.fromEntries(JSON.parse(await evaluate(() => document.querySelector("#builderPanel .bld-canvas").dataset.grades)));
  const road = placed.roads[0].id;
  assert.ok(["free", "slow", "jam"].includes(grades[`${road}:f0`]), `the eastbound lane has a grade: ${JSON.stringify(grades)}`);
  assert.equal(grades[`${road}:b0`], "none", "the westbound lane saw no vehicle");
  assert.equal(await evaluate(() => document.querySelector("#builderPanel .bld-legend").hidden), false, "the legend is shown");
  await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000).then(image => writeFile(join(output, "custom-colours.png"), Buffer.from(image.data, "base64")));

  // the package exports as a zip whose hash is the compiler's
  const exported = await evaluate(async id => {
    const compile = await fetch("/studio-api/scenarios/compile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) }).then(response => response.json());
    const response = await fetch(`/studio-api/scenarios/${encodeURIComponent(id)}/package.zip`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { status: response.status, type: response.headers.get("content-type"), magic: [...bytes.slice(0, 2)], size: bytes.length, sha: response.headers.get("x-package-sha256"), compiled: compile.package_sha256 };
  }, placed.id);
  assert.deepEqual([exported.status, exported.type, exported.magic], [200, "application/zip", [0x50, 0x4b]]);
  assert.equal(exported.sha, exported.compiled);

  // the saved scenario is in the 情境 tab's 自訂場景 category; 直接開始 runs it again on the C++ core and opens the new replay
  await toggleBuilder();
  await until(() => evaluate(() => document.querySelector("#builderPanel").hidden), "the editor is closed");
  await openTab("scenes");
  await evaluate(() => { const topic = document.querySelector('#scenarioList').closest("section, div").querySelector('select[aria-label="案例類別"]') ?? document.querySelector('select[aria-label="案例類別"]');
    topic.value = "自訂場景"; topic.dispatchEvent(new Event("change", { bubbles: true })); });
  await until(() => evaluate(id => document.querySelector(`#scenarioList .card[data-id="user-scenario:${id}"]`) !== null, placed.id), "the saved scenario is listed in the library");
  await click(`#scenarioList .card[data-id="user-scenario:${placed.id}"]`);
  const again = await until(() => evaluate(first => {
    const name = document.querySelector("#sourceName").dataset.run;
    return name && name !== first && !document.querySelector("#loadProgress").textContent.startsWith("讀取中") ? name : null;
  }, shown.name), "the library run opened a new replay", 90_000);
  published.add(again);
  assert.notEqual(again, shown.name);

  assert.equal(externalRequests.size, requestsBefore, "the custom-scenario case made no external network request");
  assert.deepEqual(consoleErrors.slice(errorsBefore), [], "the custom-scenario case logged console errors");
  return { replay: shown.name, title: shown.title, frames: frames.length, grades, zip_bytes: exported.size, library_run: again, package_sha256: exported.sha, breakdown_from_s: dragged.events[0].from_s, clearedScenarios };
}

// UI-5: a custom-scenario experiment in the 「實驗」 tab. The crossing demo (bundled), corner radius swept over two values and two seeds,
// 30 s of simulated time, one run after another on the C++ core. Checks the form, the results table, the line chart and the
// single-run time-series chart, the run hashes, and the CSV, repro.json and series downloads. C++ core only.
async function runLabUserCase() {
  assert.ok(process.env.JUNCTION_CORE_CLI, "The lab-user case needs JUNCTION_CORE_CLI (the C++ core).");
  activeCase = "lab-user";
  const requestsBefore = externalRequests.size;
  const errorsBefore = consoleErrors.length;
  await until(() => evaluate(() => {
    const tab = document.querySelector("#tab-experiment");
    if (!tab || tab.hidden) return false;
    tab.click();
    return true;
  }), "experiment tab");
  await until(() => evaluate(() => Boolean(document.querySelector("#experimentTarget"))), "experiment form");
  const pick = (selector, value) => evaluate((selector, value) => {
    const select = document.querySelector(selector);
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }, selector, value);
  const CORNER = "路口 c 圓角半徑（m）";
  // The demonstration design fills the form (and starts nothing): 2 corner radii x 2 green times x 2 seeds.
  await pick("#experimentExample", "crossing-corner-green");
  await until(() => evaluate(() => document.querySelector(".exp-count")?.textContent === "共 8 次執行"), "demonstration design in the form");
  const demo = await evaluate(() => ({ target: document.querySelector("#experimentTarget").value, note: document.querySelector(".experiment-panel .hint")?.textContent }));
  assert.equal(demo.target, "user-scenario:crossing-demo");
  // The design of this case: the target again (a fresh form), corner radius 6 and 12, two seeds, 30 s.
  await pick("#experimentTarget", "user-scenario:crossing-demo");
  await until(() => evaluate(label => [...document.querySelectorAll(".exp-param-label")].some(node => node.textContent === label), CORNER), "scenario parameters");
  await evaluate(label => {
    const type = (input, value) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const fieldInput = text => [...document.querySelectorAll("#experimentHost .field")].find(field => field.querySelector("span")?.textContent.startsWith(text))?.querySelector("input");
    type(fieldInput("模擬時長"), "30");
    type(document.querySelector('#experimentHost input[aria-label="種子次數"]'), "2");
    const param = [...document.querySelectorAll(".exp-param")].find(node => node.querySelector(".exp-param-label").textContent === label);
    param.querySelector('.exp-sweep input[type="checkbox"]').click();
    type(param.querySelector(`input[aria-label="${label}掃描值"]`), "6, 12");
  }, CORNER);
  await until(() => evaluate(() => document.querySelector(".exp-count")?.textContent === "共 4 次執行"), "valid custom-scenario design");
  const form = await evaluate(() => ({
    estimate: document.querySelector(".exp-summary").textContent,
    labels: [...document.querySelectorAll("#experimentHost .field span")].map(node => node.textContent),
    group: [...document.querySelectorAll("#experimentTarget optgroup")].map(node => node.label),
  }));
  assert.match(form.estimate, /依序執行/u);
  assert.ok(!form.labels.some(label => label.includes("平行")), form.labels.join("|"));
  assert.ok(form.group.includes("自訂場景"), form.group.join("|"));
  await click("#experimentHost button.primary");
  const id = await until(() => evaluate(() => document.querySelector(".exp-item")?.dataset.id), "experiment created");
  await evaluate(() => [...document.querySelectorAll(".exp-item .exp-actions button")].find(node => node.textContent === "結果").click());
  await until(() => evaluate(() => !document.querySelector("#experimentResults").hidden), "results panel");
  await until(() => evaluate(() => document.querySelector("#experimentResults .exr-head .exp-status")?.textContent === "完成"
    && document.querySelectorAll("#experimentResults svg circle").length === 2), "custom-scenario experiment results", 120_000);
  const view = await evaluate(() => ({
    rows: document.querySelectorAll("#experimentResults tbody tr.pt-row").length,
    metrics: [...document.querySelectorAll("#experimentResults .exr-metric option")].map(node => `${node.value}・${node.textContent}`),
    charts: [...document.querySelectorAll("#experimentResults .exr-chart option")].map(node => node.value),
    csv: document.querySelector('#experimentResults a[href$="results.csv"]')?.getAttribute("href"),
  }));
  assert.equal(view.rows, 2);
  assert.ok(view.metrics.some(text => text === "traffic.throughput_veh_h・通過流量・交通指標"), view.metrics.slice(0, 5).join("|"));
  assert.ok(view.metrics.some(text => text.startsWith("traffic.queue_max_m")));
  assert.ok(view.charts.includes("series"), view.charts.join("|"));
  // The single-run time series: one line per design point (the chart waits for the series files of the two runs).
  await pick("#experimentResults .exr-chart", "series");
  await until(() => evaluate(() => document.querySelectorAll("#experimentResults .exr-svg polyline").length === 2), "time-series chart");
  await pick("#experimentResults .exr-series-key", "queue_m");
  await until(() => evaluate(() => /最大排隊長度（m）/u.test(document.querySelector("#experimentResults .exr-svg")?.textContent ?? "")), "queue time series");
  const series = await evaluate(() => ({
    legend: [...document.querySelectorAll("#experimentResults .exr-svg .legend text")].map(node => node.textContent),
    download: document.querySelector("#experimentResults a.exr-svg-download")?.getAttribute("href") ?? "",
  }));
  assert.deepEqual(series.legend, ["路口 c 圓角半徑（m） = 6", "路口 c 圓角半徑（m） = 12"]);
  assert.ok(series.download.startsWith("data:image/svg+xml;charset=utf-8,"));
  // The run details carry the scenario and package hashes.
  await pick("#experimentResults .exr-chart", "line");
  await click("#experimentResults tbody tr.pt-row");
  await until(() => evaluate(() => document.querySelectorAll("#experimentResults .exr-run").length >= 2), "run details");
  const detail = await evaluate(() => document.querySelector("#experimentResults .exr-run").textContent);
  assert.match(detail, /場景雜湊/u);
  assert.match(detail, /套件雜湊/u);
  // Downloads: the CSV, repro.json (scenario file hash, package hash per run) and the series of one run.
  const downloads = await evaluate(async (csvHref, id) => {
    const csv = await fetch(csvHref);
    const repro = await fetch(document.querySelector("#experimentResults a.exr-repro").getAttribute("href"));
    const series = await fetch(`/studio-api/experiments/${encodeURIComponent(id)}/series/r0000.json`);
    return { csvStatus: csv.status, csvHead: (await csv.text()).split(/\r?\n/)[0], reproStatus: repro.status, repro: await repro.json(), seriesStatus: series.status, series: await series.json() };
  }, view.csv, id);
  assert.equal(downloads.csvStatus, 200);
  assert.ok(downloads.csvHead.startsWith("run_id,") && downloads.csvHead.includes("corner.c") && downloads.csvHead.includes("traffic.throughput_veh_h"), downloads.csvHead.slice(0, 200));
  assert.equal(downloads.reproStatus, 200);
  assert.equal(downloads.repro.engine, "cpp");
  assert.equal(downloads.repro.seeds.length, 2);
  assert.match(downloads.repro.scenario.file_sha256, /^[0-9a-f]{64}$/);
  assert.equal(downloads.repro.runs.length, 4);
  assert.ok(downloads.repro.runs.every(run => /^[0-9a-f]{64}$/.test(run.package_sha256) && /^[0-9a-f]{64}$/.test(run.scenario_sha256)));
  assert.equal(new Set(downloads.repro.runs.map(run => run.package_sha256)).size, 4, "every design point and seed compiles to its own package");
  assert.equal(downloads.seriesStatus, 200);
  assert.equal(downloads.series.schema, "junction-traffic-series-v1");
  assert.equal(externalRequests.size, requestsBefore, "the lab-user case made no external network request");
  const image = await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000);
  await writeFile(join(output, "lab-user.png"), Buffer.from(image.data, "base64"));
  await evaluate(() => document.querySelector("#experimentResults .exr-close").click());
  await until(() => evaluate(() => document.querySelector("#experimentResults").hidden), "results panel closed");
  const deleted = await evaluate(async id => (await fetch(`/studio-api/experiments/${encodeURIComponent(id)}/delete`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, id);
  assert.equal(deleted, 200);
  assert.deepEqual(consoleErrors.slice(errorsBefore), [], "the lab-user case logged console errors");
  return { id, rows: view.rows, metrics: view.metrics.length, seriesLines: 2, csvHeader: downloads.csvHead.slice(0, 40), repro: downloads.repro.schema,
    scenario_file_sha256: downloads.repro.scenario.file_sha256, screenshot: "lab-user.png" };
}

// UI-8: the mechanics and sensor charts. A real C++ core replay of a car striking a pedestrian at 40 km/h (the v0.7 key case) is written to the scratch
// folder and opened as a file; the 「實驗」 tab's button opens the charts. Checks the collision list, the three collision charts (units on the axes),
// the table of what the core recorded, the struck person, the greyed 「輪胎滑移」 card with its reason, and the sensor section's message (this replay
// has no sensors). C++ core only (it writes the replay).
async function runMechanicsCase() {
  assert.ok(process.env.JUNCTION_CORE_CLI, "The mechanics case needs JUNCTION_CORE_CLI (the C++ core).");
  activeCase = "mechanics";
  const requestsBefore = externalRequests.size;
  const errorsBefore = consoleErrors.length;
  const { pedestrianThrowScene, throwBlock } = await import("../research/v07/key-case-pedestrian.mjs");
  const { writeCorridorPackage } = await import("../research/corridor-package.mjs");
  const packageDir = join(output, "mechanics-package");
  const manifestPath = await writeCorridorPackage(pedestrianThrowScene(40), packageDir);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.closed_loop.crash_physics = throwBlock("car");
  await writeFile(manifestPath, JSON.stringify(manifest));
  const { spawnSync } = await import("node:child_process");
  const run = spawnSync(process.env.JUNCTION_CORE_CLI, [packageDir, "--actions", join(packageDir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 512 << 20 });
  assert.equal(run.status, 0, run.stderr.slice(0, 300));
  const replayPath = join(output, "mechanics-ped40.jsonl");
  await writeFile(replayPath, run.stdout);
  const frames = run.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line)).filter(line => line.type === "frame");
  await openTab("scenes");
  await send("DOM.enable");
  const { root: documentRoot } = await send("DOM.getDocument");
  const { nodeId } = await send("DOM.querySelector", { nodeId: documentRoot.nodeId, selector: "#fileInput" });
  await send("DOM.setFileInputFiles", { files: [replayPath], nodeId });
  const countText = `${frames.length} 幀`;
  await until(() => evaluate(text => document.querySelector("#loadProgress").textContent.startsWith(text), countText), "the collision replay loaded");
  await until(() => evaluate(() => {
    const tab = document.querySelector("#tab-experiment");
    if (!tab || tab.hidden) return false;
    tab.click();
    return Boolean(document.querySelector("#mechanicsOpen"));
  }), "the experiment tab with the charts button");
  await click("#mechanicsOpen");
  await until(() => evaluate(() => !document.querySelector("#mechanicsCharts").hidden
    && document.querySelectorAll("#mechanicsCharts figure svg").length >= 4), "mechanics charts drawn", 30_000);
  const view = await evaluate(() => {
    const root = document.querySelector("#mechanicsCharts");
    const chart = label => root.querySelector(`svg[aria-label="${label}"]`);
    const card = root.querySelector('.mech-unavailable[data-chart="tyre_slip"]');
    return {
      contacts: [...root.querySelectorAll(".mech-contact option")].map(node => node.textContent),
      speed: chart("速度對時間")?.textContent ?? "", decel: chart("減速度對時間")?.textContent ?? "", disp: chart("位移對時間")?.textContent ?? "",
      decelLines: chart("減速度對時間")?.querySelectorAll("polyline, circle").length ?? 0,
      decelBox: chart("減速度對時間")?.getBoundingClientRect().width ?? 0,
      facts: [...root.querySelectorAll(".mech-facts")].map(node => node.textContent),
      person: root.querySelector('svg[aria-label="被撞者的速度對時間"]')?.textContent ?? "",
      tyre: card ? { disabled: card.getAttribute("aria-disabled"), text: card.textContent } : null,
      unavailable: [...root.querySelectorAll(".mech-unavailable")].map(node => node.dataset.chart),
      accidents: root.querySelector('section[aria-label="事故影響與熱點"]')?.textContent ?? "",
      sensors: root.querySelector('section[aria-label="感測器偵測距離對天氣"]')?.textContent ?? "",
      stray: /null|undefined|NaN/u.test(root.textContent),
      downloads: [...root.querySelectorAll("a.exr-svg-download")].map(node => node.getAttribute("href").slice(0, 30)),
    };
  });
  assert.equal(view.contacts.length, 1, view.contacts.join("|"));
  assert.match(view.contacts[0], /撞及行人/u);
  assert.match(view.speed, /速度（km\/h）/u);
  assert.match(view.decel, /減速度（m\/s²）/u);
  assert.match(view.decel, /離撞擊的時間（s，0＝撞擊）/u);
  assert.match(view.disp, /位移（m/u);
  assert.ok(view.decelLines >= 2, "the deceleration chart draws lines for the car and the pedestrian");
  assert.ok(view.decelBox > 300, "the chart has a size");
  assert.ok(view.facts.some(text => /接近速度/u.test(text) && /核心記錄的速度變化 Δv/u.test(text)), view.facts.join("|"));
  assert.ok(view.facts.some(text => /人體的最高速度/u.test(text) && /停穩所需時間/u.test(text)), view.facts.join("|"));
  assert.match(view.person, /被撞者的速度（km\/h）/u);
  assert.equal(view.tyre?.disabled, "true");
  assert.match(view.tyre.text, /目前沒有/u);
  assert.match(view.tyre.text, /核心/u);
  assert.deepEqual(view.unavailable.sort(), ["body_part_contact", "head_injury", "injury_level", "tyre_slip"]);
  assert.match(view.accidents, /沒有事故影響[\s\S]*含事故[\s\S]*接觸熱點/u);
  assert.match(view.sensors, /沒有感測器資料/u);
  assert.equal(view.stray, false, "no stray null, undefined or NaN text in the panel");
  assert.ok(view.downloads.every(href => href.startsWith("data:image/svg+xml")) && view.downloads.length >= 4);
  assert.equal(externalRequests.size, requestsBefore, "the mechanics case made no external network request");
  const image = await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000);
  await writeFile(join(output, "mechanics.png"), Buffer.from(image.data, "base64"));
  await evaluate(() => document.querySelector("#mechanicsCharts .exr-close").click());
  await until(() => evaluate(() => document.querySelector("#mechanicsCharts").hidden), "charts closed");
  assert.deepEqual(consoleErrors.slice(errorsBefore), [], "the mechanics case logged console errors");
  return { frames: frames.length, contacts: view.contacts, charts: ["speed", "decel", "disp", "person"], unavailable: view.unavailable.length, screenshot: "mechanics.png" };
}

// Start page and full-screen map. The suite blocks every non-local request, so the OSM tile requests fail here: that is the
// "offline" path under test. Blocked loads also write console errors and externalRequests entries; both are filtered by
// tile host (any other error or request still fails the case) and the tile requests are removed from externalRequests
// afterwards so the final "no third-party request" assertion keeps its meaning.
// Opt-in only: stub all writes in a fresh profile. No geocoder, core or saved replay is used.
function mockMapSearch() {
  const fetchLocal = window.fetch;
  const second = { label: "第二個地點", lat: 25, lon: 121, bounds: { minlat: 24.999, minlon: 120.999, maxlat: 25.001, maxlon: 121.001 } };
  const original = { minlat: 23, minlon: 120, maxlat: 23.001, maxlon: 120.001 };
  localStorage.setItem("junction-studio.region-bounds", JSON.stringify(original));
  window.queries = [];
  window.confirm = () => true;
  window.fetch = async (url, init) => {
    const path = new URL(url, location.href).pathname;
    if (path === "/studio-api/geocode") {
      const { q } = JSON.parse(init.body);
      window.queries.push(q);
      if (q === "延遲") await new Promise(resolve => { window.finishOld = resolve; });
      if (q === "限流") return Response.json({ error: "請稍候再搜尋" }, { status: 429 });
      return Response.json({ results: q === "無結果" ? [] : [{ label: q, lat: 26, lon: 119 }, second] });
    }
    if (path === "/studio-api/runs/delete") {
      if (window.deleteAttempted) throw new TypeError("offline");
      window.deleteAttempted = true;
      return Response.json({ error: "重播仍在產生。" }, { status: 409 });
    }
    if (init?.method === "POST") throw new Error(`Unexpected POST ${path}`);
    if (path === "/studio-api/status") {
      const status = await (await fetchLocal(url, init)).json();
      return Response.json({ ...status, runs: [{ name: "example.jsonl", bytes: 100 }] });
    }
    if (path === "/studio-api/map/config") return Response.json({ tiles: null });
    return fetchLocal(url, init);
  };
}

async function runMapSearchCase() {
  activeCase = "map-search";
  const search = (value, submit = true) => evaluate((value, submit) => {
    const input = document.querySelector("#mapSearch");
    input.value = value;
    input.dispatchEvent(new Event("input"));
    if (submit) input.form.requestSubmit();
  }, value, submit);
  const waitText = (selector, text) => until(() => evaluate((selector, text) =>
    document.querySelector(selector)?.textContent.includes(text), selector, text), text);
  const size = (width, height) => send("Emulation.setDeviceMetricsOverride", { width, height, mobile: false, deviceScaleFactor: 1 });
  await openTab("scenes");
  await waitText("#runList", "example");
  await click("#runList .danger");
  await waitText("#runList .run-error", "重播仍在產生");
  await click("#runList .danger");
  await waitText("#runList .run-error", "無法連線");
  assert.ok(await evaluate(() => document.querySelector("#runList .danger")?.disabled === false));
  await click("#homeButton");
  await evaluate(() => {
    const input = document.querySelector("#homeSearchInput");
    input.value = "延遲";
    input.form.requestSubmit();
  });
  await search("無結果");
  await waitText(".map-list", "線上查無");
  await evaluate(() => window.finishOld());
  await evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
  assert.match(await evaluate(() => document.querySelector(".map-list").textContent), /線上查無/);
  await search("限流");
  await waitText(".map-list", "請稍候再搜尋");
  assert.equal(await evaluate(() => document.querySelectorAll(".map-pin-result").length), 0);
  await search("甲");
  await waitText(".map-list", "第二個地點");
  await click('.map-list button[data-id="result-0"]');
  await search("桃園", false);
  assert.deepEqual(await evaluate(() => [document.querySelector(".map-sheet").hidden,
    document.querySelectorAll(".map-pin-result").length, document.querySelectorAll(".map-list [data-id^=result]").length]), [true, 0, 0]);
  await click('.map-list button[data-id="place-a05"]');
  await waitText("#mapSheetTitle", "桃園");
  await click("#mapSwitch");
  await waitText(".map-list", "菱形");
  const diamond = '.map-list button[data-id="interchange:diamond"]';
  assert.match(await evaluate(selector => document.querySelector(selector).title, diamond), /查看型式/);
  await click(diamond);
  assert.equal(await evaluate(() => document.querySelectorAll(".map-sheet-actions button").length), 0);
  await click("#mapSwitch");
  await search("乙");
  await waitText(".map-list", "第二個地點");
  await click('.map-list button[data-id="result-1"]');
  await size(1366, 768);
  await shotTo("search-desktop.png");
  await size(390, 844);
  assert.ok(await evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    document.querySelector(".map-sheet .primary").getBoundingClientRect().bottom <= innerHeight));
  await shotTo("search-phone.png");
  await click(".map-sheet .primary");
  assert.deepEqual(await evaluate(() => [document.querySelector(".region-search input").value,
    document.activeElement.dataset.mode, document.querySelector(".region-start").disabled, window.queries]),
    ["第二個地點", "select", true, ["延遲", "無結果", "限流", "甲", "乙"]]);
  await shotTo("region-phone.png");
  assert.equal(await evaluate(() => JSON.parse(localStorage.getItem("junction-studio.region-bounds")).minlat), 23);
  await click(".region-measurement button");
  assert.equal(await evaluate(() => document.querySelector(".region-start").disabled), false);
  await click("#homeButton");

  // A result without bounds also starts in selection mode. Drawing, not merely visiting, replaces the old box.
  await click("#openWorld");
  await search("丙");
  await waitText(".map-list", "第二個地點");
  await click('.map-list button[data-id="result-0"]');
  await click(".map-sheet .primary");
  const drawn = await evaluate(() => {
    const map = document.querySelector(".region-map-surface");
    for (const key of ["Enter", "ArrowRight", "ArrowDown", "Enter"]) map.dispatchEvent(new KeyboardEvent("keydown", { key }));
    return { bounds: JSON.parse(localStorage.getItem("junction-studio.region-bounds")),
      enabled: !document.querySelector(".region-start").disabled, restore: !document.querySelector(".region-measurement button").hidden };
  });
  assert.ok(drawn.enabled && !drawn.restore && Math.abs(drawn.bounds.minlat - 26) < 0.1 && Math.abs(drawn.bounds.minlon - 119) < 0.1);
  await click("#homeButton");
  await evaluate(() => {
    const scene = { type: "scene", protocol_version: 1, map: { lanes: [] }, manifest: { step_ns: 100000000 } };
    const lines = [scene, ...[0, 600].map(tick => ({ type: "frame", observation: { tick, time_ns: tick * 100000000, agents: [] } }))];
    const transfer = new DataTransfer();
    transfer.items.add(new File([lines.map(line => JSON.stringify(line)).join("\n")], "empty.jsonl"));
    const input = document.querySelector("#fileInput");
    input.files = transfer.files;
    input.dispatchEvent(new Event("change"));
  });
  await waitText("#sourceName", "empty.jsonl");
  for (const label of ["暫停", "播放"]) {
    await click("#playButton");
    await click("#homeButton");
    await click("#homeButton");
    await click("#resumeScene");
    await until(() => evaluate(label => document.querySelector("#playButton").getAttribute("aria-label") === label, label), label);
  }
  for (const href of externalRequests) if (new URL(href).host === "tile.openstreetmap.org") externalRequests.delete(href);
  assert.deepEqual(consoleErrors.filter(message => !message.includes("tile.openstreetmap.org")), []);
  return { searches: await evaluate(() => window.queries.length), screens: ["1366×768", "390×844"] };
}

async function runMapHomeCase() {
  activeCase = "map-home";
  const tileHost = "tile.openstreetmap.org";
  const errorsBefore = consoleErrors.length;
  const press = async (key, vk, text) => {
    const common = { key, code: key.length === 1 ? undefined : key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...common, ...(text && { text }) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...common });
  };
  const shot = async name => {
    const image = await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000);
    await writeFile(join(output, name), Buffer.from(image.data, "base64"));
    return name;
  };
  const ready = async url => {
    await send("Page.navigate", { url });
    await until(() => evaluate(() => document.querySelector("#hud")?.textContent.includes("fps") && document.querySelector("#serverStatus")?.classList.contains("ok")), "Studio reloaded");
  };
  const mapOpen = () => evaluate(() => !document.querySelector("#mapHome").hidden && document.querySelector(".layout").classList.contains("is-map-home") && Boolean(document.querySelector(".map-surface")));
  const sheetState = () => evaluate(() => {
    const sheet = document.querySelector(".map-sheet");
    return { open: !sheet.hidden, role: sheet.getAttribute("role"), title: sheet.querySelector("h2")?.textContent, focused: document.activeElement?.id || document.activeElement?.dataset?.id || "" };
  });
  const tileRequests = () => [...externalRequests].filter(href => new URL(href).host === tileHost);

  // 1. start page: two main cards (examples, world map) plus runs and places, no outgoing request before the map opens, the scene-library button still works
  const requestsBefore = externalRequests.size;
  await ready(base);
  const home = await evaluate(() => ({
    cards: [...document.querySelectorAll("#homeStart [data-home]")].map(card => card.dataset.home),
    places: document.querySelectorAll("#homePlaces button").length,
    hasLibraryButton: Boolean(document.querySelector("#openSceneLibrary")), mapHidden: document.querySelector("#mapHome").hidden,
  }));
  assert.deepEqual(home.cards, ["examples", "world", "howto", "runs", "places"]);
  assert.equal(home.places, PLACES.length);
  assert.ok(home.hasLibraryButton && home.mapHidden);
  await delay(500);
  assert.equal(externalRequests.size, requestsBefore, "the start page made no outgoing request");
  const startLayout = () => evaluate(() => {
    const shown = selector => [...document.querySelectorAll(selector)].some(node => node.getClientRects().length > 0);
    const cardTops = [...document.querySelectorAll("#homeStart .home-card")].map(card => Math.round(card.getBoundingClientRect().top));
    const stage = document.querySelector(".stage").getBoundingClientRect(), header = document.querySelector("#workspaceHeader").getBoundingClientRect();
    return { start: document.body.classList.contains("is-start"), tray: shown("#workspacePanel"), playbar: shown(".timeline"),
      toolbar: shown("#toolNav"), fullWidth: Math.abs(stage.width - innerWidth) <= 2,
      underHeader: Math.abs(stage.top - header.bottom) <= 2, oneRow: new Set(cardTops).size === 1 };
  });
  assert.deepEqual(await startLayout(), { start: true, tray: false, playbar: false, toolbar: false, fullWidth: true, underHeader: true, oneRow: true },
    "the start page is a full-width landing page: no workbench chrome, the two main cards sit in one row");
  const homeShot = await shot("map-home-start.png");
  await click("#openSceneLibrary");
  assert.equal(await evaluate(() => document.querySelector('[data-tab="scenes"]').getAttribute("aria-selected")), "true", "the scene-library button opens the scenes tab");
  assert.deepEqual(await startLayout(), { start: false, tray: true, playbar: false, toolbar: true, fullWidth: true, underHeader: true, oneRow: true },
    "the scene library opens its tray over the workbench; with no scene there is no playbar");

  // 2. the world map card: full-screen map, 3D view hidden
  await click("#openWorld");
  await until(mapOpen, "map opened");
  const geometry = await evaluate(() => {
    const surface = document.querySelector(".map-surface").getBoundingClientRect(), header = document.querySelector("#workspaceHeader").getBoundingClientRect();
    return { width: surface.width, height: surface.height, top: surface.top, innerWidth, innerHeight, headerBottom: header.bottom,
      viewportHidden: document.querySelector("#viewport").hidden, transportHidden: document.querySelector("#workspaceTransport").hidden };
  });
  assert.ok(Math.abs(geometry.width - geometry.innerWidth) <= 2 && Math.abs(geometry.height - (geometry.innerHeight - geometry.headerBottom)) <= 2, JSON.stringify(geometry));
  assert.ok(geometry.viewportHidden && geometry.transportHidden, "the 3D view and the transport bar are hidden");

  // 3. blocked tiles: offline fallback, one pin per place, attribution
  await until(() => evaluate(() => document.querySelector(".map-surface").dataset.tiles === "offline"), "tiles reported offline");
  const offline = await evaluate(() => {
    const link = [...document.querySelectorAll(".map-attribution a")].find(node => node.href.endsWith("openstreetmap.org/copyright"));
    const rect = link?.getBoundingClientRect();
    return { pins: document.querySelectorAll(".map-pin").length, notice: document.querySelector(".map-notice").textContent, noticeShown: !document.querySelector(".map-notice").hidden,
      live: document.querySelector('[role="status"].map-sr').textContent, link: link?.textContent, inside: Boolean(rect && rect.width && rect.bottom <= innerHeight && rect.right <= innerWidth),
      gridShown: !document.querySelector(".map-grid").hidden };
  });
  assert.equal(offline.pins, PLACES.length);
  assert.ok(offline.noticeShown && /無底圖/u.test(offline.notice), offline.notice);
  assert.ok(offline.inside && offline.link === "© OpenStreetMap contributors", JSON.stringify(offline));
  assert.ok(offline.gridShown, "offline shows the lat/lon grid");
  assert.ok(tileRequests().length > 0 && tileRequests().length <= 12, `tile requests stay few and only target the tile host (${tileRequests().length})`);
  assert.deepEqual([...externalRequests].filter(href => new URL(href).host !== tileHost), [], "only tile requests left the page");

  // 4. keyboard on the map: arrows pan, + zooms, Tab reaches the pins in north-to-south order, Enter opens the sheet, Escape closes it
  await evaluate(() => document.querySelector(".map-surface").focus());
  const before = await evaluate(() => ({ center: document.querySelector(".map-surface").dataset.center, zoom: Number(document.querySelector(".map-surface").dataset.zoom) }));
  await press("ArrowRight", 39);
  await until(() => evaluate(center => document.querySelector(".map-surface").dataset.center !== center, before.center), "arrow key panned");
  await press("Tab", 9);
  const firstPin = await evaluate(() => document.activeElement?.dataset?.id);
  assert.equal(firstPin, "place-oxford-the-plain", "the first pin in Tab order is the westernmost of the northernmost row");
  await press("Tab", 9);
  assert.equal(await evaluate(() => document.activeElement?.dataset?.id), "place-st-albans", "then the next one east in the same row");
  await evaluate(() => document.querySelector('.map-pin[data-id="place-oxford-the-plain"]').focus());
  await press("Enter", 13, "\r");
  await until(async () => (await sheetState()).open, "sheet opened by Enter");
  const opened = await sheetState();
  assert.equal(opened.role, "complementary");
  assert.match(opened.title, /牛津/u);
  const mapShot = await shot("map-home-map.png");
  await press("Escape", 27);
  const closed = await sheetState();
  assert.equal(closed.open, false);
  assert.equal(closed.focused, "place-oxford-the-plain", "Escape returns focus to the pin");
  await evaluate(() => document.querySelector(".map-surface").focus());
  await press("+", 187, "+");
  await until(() => evaluate(zoom => Number(document.querySelector(".map-surface").dataset.zoom) === zoom + 1, before.zoom), "plus zoomed in");

  // 5. the sheet's 開啟 button goes through the site-import path
  await click('.map-list-items button[data-id="place-a05"]');
  await until(async () => (await sheetState()).open, "sheet for A05");
  await until(() => evaluate(() => [...document.querySelectorAll(".map-sheet-actions button")].some(button => !button.disabled)), "snapshot available");
  const labels = await evaluate(() => [...document.querySelectorAll(".map-sheet-actions button")].map(button => button.textContent));
  assert.deepEqual(labels, ["開啟（標準）", "開啟（人行道版）"]);
  await evaluate(() => document.querySelector(".map-sheet-actions button").click());
  await until(() => evaluate(() => !document.querySelector(".layout").classList.contains("is-map-home")), "map closed after 開啟");
  const site = await evaluate(() => {
    const form = document.querySelector("[data-site-import]");
    const field = text => [...form.querySelectorAll("label.field")].find(label => label.querySelector("span")?.textContent.startsWith(text))?.querySelector("input, select");
    return { open: form.open, coordinate: field("座標")?.value, snapshot: field("圖資來源")?.value };
  });
  assert.deepEqual(site, { open: true, coordinate: "25.006206,121.312167", snapshot: "research/fixtures/place-a05/osm.json" });
  // The form is filled in but not beside the preview until it is asked for.
  const formShown = () => evaluate(() => Boolean(document.querySelector("[data-site-import]")?.checkVisibility({ checkVisibilityCSS: true })));
  await until(() => evaluate(() => !document.querySelector("#sitePreviewDock").hidden), "the preview of the opened place");
  assert.equal(await formShown(), false, "no form beside the preview");
  await evaluate(() => [...document.querySelectorAll("#sitePreviewDock button")].find(button => button.textContent === "調整車流與設定").click());
  await until(formShown, "the form, when asked for");
  assert.equal(await evaluate(() => document.querySelector('[data-tab="core"]').getAttribute("aria-selected")), "true");

  // 6. the map is exclusive with the region and builder screens: each is entered from its tool, and leaves for the scene or start page
  const only = name => evaluate(name => ["is-map-home", "is-region-map", "is-builder"].filter(item => document.querySelector(".layout").classList.contains(item)).join() === name, name);
  await openTab("scenes");
  await click("#regionMode");
  await until(() => only("is-region-map"), "the region map opened");
  await evaluate(() => [...document.querySelectorAll("#regionPanel button")].find(button => button.textContent === "回到模擬").click());
  await until(() => only(""), "the region map closed");
  await openTab("roads");
  await click("#builderMode");
  await until(() => only("is-builder"), "the editor opened");
  await click("#homeButton");
  await until(() => only(""), "首頁 leaves the editor");
  assert.equal(await evaluate(() => document.querySelector("#emptyState").hidden), false, "the start page is shown again");

  // 7. keyboard isolation (review blocker): with a sandbox playing, keys on the map must not drive the 3D scene
  await click("#openSceneLibrary");
  await until(() => evaluate(() => {
    const card = [...document.querySelectorAll("#scenarioList .card")].find(item => item.querySelector("strong")?.textContent === "十字號誌路口");
    if (!card) return false;
    card.click();
    return true;
  }), "sandbox card");
  await until(() => evaluate(() => document.querySelector("#sourceName")?.textContent.startsWith("十字號誌路口") && document.querySelector("#playButton").dataset.state === "true"), "sandbox playing");
  const scene = () => evaluate(() => ({ play: document.querySelector("#playButton").dataset.state, camera: document.querySelector('[data-camera][aria-pressed="true"]')?.dataset.camera,
    time: document.querySelector("#timeLabel").textContent, seconds: parseFloat(document.querySelector("#timeLabel").textContent), source: document.querySelector("#sourceName").textContent }));
  await until(async () => (await scene()).seconds >= 3, "the sandbox ran for a few seconds");
  await openTab("scenes");
  await click("#mapMode");
  await until(mapOpen, "map opened over the sandbox");
  await delay(300);
  const frozen = await scene();
  await evaluate(() => document.querySelector(".map-surface").focus());
  // Each of these would pause, step, reset or re-aim the 3D scene if the global shortcut handler saw it. The UI only
  // refreshes in the render loop, which is paused too, so look at the scene after the map closes: still playing, same
  // camera, and the clock moved on from where it was (a reset would send it back to ~0, a pause would stop it).
  for (const [key, vk, text] of [[" ", 32, " "], ["ArrowRight", 39], ["ArrowLeft", 37], ["3", 51, "3"], ["f", 70, "f"], ["r", 82, "r"], ["+", 187, "+"], ["-", 189, "-"]]) await press(key, vk, text);
  await settled();
  assert.deepEqual(await scene(), frozen, "the render loop is paused while the map is open");
  await click("#mapBack");
  await delay(1500);
  const resumed = await scene();
  assert.equal(resumed.play, "true", "still playing: Space did not pause it");
  assert.equal(resumed.camera, frozen.camera, "the camera key did not change the 3D camera");
  assert.ok(resumed.seconds > frozen.seconds, `the clock moved on (${frozen.time} -> ${resumed.time}): not reset or paused`);

  // 8. a narrow window: the side sheet becomes a bottom drawer
  await send("Emulation.setDeviceMetricsOverride", { width: 800, height: 900, deviceScaleFactor: 1, mobile: false });
  await delay(300);
  await openTab("scenes");
  await click("#mapMode");
  await until(mapOpen, "map opened in a narrow window");
  await click('.map-list-items button[data-id="place-chicago-pilsen"]');
  await until(async () => (await sheetState()).open, "narrow sheet");
  const narrow = await evaluate(() => {
    const sheet = document.querySelector(".map-sheet").getBoundingClientRect();
    return { left: sheet.left, right: sheet.right, bottom: sheet.bottom, innerWidth, innerHeight, scrollsSideways: document.documentElement.scrollWidth > innerWidth };
  });
  assert.ok(narrow.left <= 1 && Math.abs(narrow.right - narrow.innerWidth) <= 1 && Math.abs(narrow.bottom - narrow.innerHeight) <= 1, JSON.stringify(narrow));
  assert.equal(narrow.scrollsSideways, false);
  await shot("map-home-narrow.png");
  await send("Emulation.clearDeviceMetricsOverride");
  await delay(300);

  // 8b. a loaded scene leaves the landing layout; 首頁 pauses it and 回到目前場景 brings it back.
  await ready(base);
  assert.equal((await startLayout()).start, true, "the start page is shown again after a reload");
  await evaluate(() => document.querySelector("#scenarioList .card").click());
  await until(() => evaluate(() => document.querySelector("#emptyState").hidden), "a scene loaded from the start page");
  assert.deepEqual([(await startLayout()).start, (await startLayout()).toolbar, (await startLayout()).tray], [false, true, false], "a loaded scene has the toolbar and no tray");
  await click("#homeButton");
  const atHome = await evaluate(() => ({ start: document.body.classList.contains("is-start"), page: !document.querySelector("#emptyState").hidden,
    resume: !document.querySelector("#homeResume").hidden, focused: document.activeElement?.id }));
  assert.deepEqual(atHome, { start: true, page: true, resume: true, focused: "resumeScene" }, "首頁 shows the start page with a way back to the scene");
  await click("#resumeScene");
  const backInScene = await evaluate(() => ({ start: document.body.classList.contains("is-start"), page: !document.querySelector("#emptyState").hidden }));
  assert.deepEqual(backInScene, { start: false, page: false }, "回到目前場景 hides the start page");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await ready(base);
  assert.equal((await startLayout()).playbar, false, "no playbar before a scene is loaded");
  await send("Emulation.clearDeviceMetricsOverride");
  await delay(300);

  // 9. ?home=0 keeps the old plain screen
  await ready(`${base}/?home=0`);
  const compact = await evaluate(() => ({ compact: document.querySelector("#emptyState").classList.contains("is-compact"),
    search: document.querySelector("#homeSearch").getClientRects().length, places: document.querySelector("#homePlaces").getClientRects().length,
    button: document.querySelector("#openSceneLibrary").getClientRects().length }));
  assert.deepEqual(compact, { compact: true, search: 0, places: 0, button: 1 });
  assert.deepEqual([(await startLayout()).start, (await startLayout()).toolbar], [false, true], "?home=0 keeps the workbench layout");

  // blocked tile loads are the expected noise: drop them, then nothing else may remain
  const tiles = tileRequests().length;
  for (const href of tileRequests()) externalRequests.delete(href);
  const unexpected = consoleErrors.slice(errorsBefore).filter(message => !message.includes(tileHost));
  assert.deepEqual(unexpected, [], "the map-home case logged console errors other than blocked tile loads");
  assert.deepEqual([...externalRequests], [], "only tile requests left the page");
  return { cards: home.cards, places: home.places, tileRequests: tiles, tilesStatus: "offline", pins: offline.pins, firstPin, site, narrow,
    screenshots: [homeShot, mapShot, "map-home-narrow.png"] };
}

// The example atlas (planar map), the night theme, street vectors, footprints, run badges and smooth zoom. Like map-home it
// reloads the page itself and blocks no request of its own: tiles fail under the smoke's network block, which is expected.
async function runMapAtlasCase() {
  activeCase = "map-atlas";
  const tileHost = "tile.openstreetmap.org";
  const errorsBefore = consoleErrors.length;
  const requestsBefore = externalRequests.size;
  const press = async (key, vk, text) => {
    const common = { key, code: key.length === 1 ? undefined : key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
    await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...common, ...(text && { text }) });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...common });
  };
  const shot = async name => {
    const image = await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000);
    await writeFile(join(output, name), Buffer.from(image.data, "base64"));
    return name;
  };
  const ready = async url => {
    await send("Page.navigate", { url });
    await until(() => evaluate(() => document.querySelector("#hud")?.textContent.includes("fps") && document.querySelector("#serverStatus")?.classList.contains("ok")), "Studio reloaded");
  };
  const mapOpen = mode => () => evaluate(expected => !document.querySelector("#mapHome").hidden && document.querySelector("#mapHome").dataset.mode === expected
    && document.querySelector(".layout").classList.contains("is-map-home"), mode);
  const sheet = () => evaluate(() => {
    const node = document.querySelector(".map-sheet");
    return { open: !node.hidden, title: node.querySelector("h2")?.textContent, actions: [...node.querySelectorAll("[data-action]")].map(button => button.dataset.action),
      text: node.textContent, focused: document.activeElement?.dataset?.id || document.activeElement?.id || "" };
  });
  const painted = selector => evaluate(query => {
    const canvas = document.querySelector(query);
    const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]) count++;
    return count;
  }, selector);
  const tileRequests = () => [...externalRequests].filter(href => new URL(href).host === tileHost);
  const world = ".map-surface:not(.is-planar)", planar = ".map-surface.is-planar";

  // 1. start page -> 範例 card -> the atlas, full screen, blueprint, no tiles, the scene library still there
  await ready(base);
  assert.deepEqual(await evaluate(() => ({ atlas: Boolean(document.querySelector("#openAtlas")), library: Boolean(document.querySelector("#openSceneLibrary")),
    inCard: document.querySelector('[data-home="examples"]').contains(document.querySelector("#openAtlas")) })), { atlas: true, library: true, inCard: true });
  await click("#openAtlas");
  await until(mapOpen("atlas"), "atlas opened from the start page");
  await until(() => evaluate(planar => document.querySelectorAll(`${planar} .map-pin-slot`).length > 100, planar), "atlas slots built");
  const opened = await evaluate(planar => {
    const surface = document.querySelector(planar).getBoundingClientRect(), header = document.querySelector("#workspaceHeader").getBoundingClientRect();
    const badge = document.querySelector("#mapBadge");
    return { width: surface.width, height: surface.height, innerWidth, innerHeight, headerBottom: header.bottom, theme: document.querySelector("#mapHome").dataset.theme,
      badge: !badge.hidden && badge.textContent, tiles: document.querySelector(planar).dataset.tiles, viewportHidden: document.querySelector("#viewport").hidden,
      nightShown: document.querySelector("#mapTheme").getClientRects().length, worldSurfaces: document.querySelectorAll(".map-surface:not(.is-planar)").length,
      slots: document.querySelectorAll(`${planar} .map-pin-slot`).length, listed: document.querySelectorAll(".map-list-items button").length,
      unlabeled: [...document.querySelectorAll(`${planar} .map-pin`)].filter(pin => !pin.getAttribute("aria-label")).length,
      districts: document.querySelectorAll(`${planar} .map-pin-district`).length, headings: [...document.querySelectorAll(".map-list-heading")].map(node => node.textContent) };
  }, planar);
  assert.ok(Math.abs(opened.width - opened.innerWidth) <= 2 && Math.abs(opened.height - (opened.innerHeight - opened.headerBottom)) <= 2, JSON.stringify(opened));
  assert.equal(opened.theme, "blueprint");
  assert.equal(opened.badge, "示意位置");
  assert.equal(opened.tiles, "none", "the atlas loads no tiles");
  assert.ok(opened.viewportHidden);
  assert.equal(opened.nightShown, 0, "the atlas has one fixed theme");
  assert.equal(opened.worldSurfaces, 0, "the world map is not even built");
  assert.equal(opened.slots, opened.listed, "every example has a card and a list entry");
  assert.equal(opened.unlabeled, 0, "every card and district is a labelled button");
  assert.ok(opened.districts >= 12 && opened.headings.includes("高速公路交流道"), JSON.stringify(opened.headings));
  assert.equal(externalRequests.size, requestsBefore, "the atlas made no outgoing request");
  assert.ok(await painted(`${planar} .map-overlay`) > 2000, "glyphs are drawn on the overlay canvas");
  // the first fit keeps every district clear of the example list and the top bar, and inside the stage
  await delay(300);
  const fit = await evaluate(planar => {
    const surface = document.querySelector(planar).getBoundingClientRect(), list = document.querySelector(".map-list").getBoundingClientRect(), bar = document.querySelector(".map-bar").getBoundingClientRect();
    return { list: list.right, bar: bar.bottom, surface: { left: surface.left, top: surface.top, right: surface.right, bottom: surface.bottom },
      districts: JSON.parse(document.querySelector(planar).dataset.districts).map(([group, x, y, w, h]) => ({ group, left: surface.left + x, top: surface.top + y, right: surface.left + x + w, bottom: surface.top + y + h })) };
  }, planar);
  assert.ok(fit.districts.length >= 12);
  for (const d of fit.districts) {
    assert.ok(d.left >= fit.list && d.top >= fit.bar && d.right <= fit.surface.right && d.bottom <= fit.surface.bottom, `${d.group} sits inside the visible area: ${JSON.stringify({ d, list: fit.list, bar: fit.bar })}`);
  }
  const atlasShot = await shot("m2b-atlas.png");

  // 2. the interchange district lists what this branch has and says plainly when nothing can run a type
  const interchanges = await evaluate(() => [...document.querySelectorAll('.map-list-items button[data-id^="interchange:"]')].map(button => [button.dataset.id, button.textContent]));
  assert.equal(interchanges.length, 12, JSON.stringify(interchanges));
  await click('.map-list-items button[data-id="interchange:diamond"]');
  await until(async () => (await sheet()).open, "interchange sheet");
  const interchange = await sheet();
  assert.deepEqual(interchange.actions, [], "no 開啟 for a type nothing can run");
  assert.match(interchange.text, /沒有可以執行/u);
  assert.match(interchange.title, /菱形/u);
  const registry = await json("/studio-api/map/interchanges");
  assert.deepEqual(registry.runnable, [], "no Studio entry runs an interchange type yet");
  await press("Escape", 27);
  assert.deepEqual([(await sheet()).open, (await sheet()).focused], [false, "interchange:diamond"], "Escape closes the sheet and returns focus to the list entry");

  // 3. a card pin: Enter opens the sheet, Escape returns focus to the card
  // bring the card into view first: the district button flies to its district (a card scrolled off screen is hidden and cannot take focus)
  await evaluate(() => { const district = [...document.querySelectorAll(".map-pin-district")].find(pin => pin.getAttribute("aria-label")?.startsWith("道路與號誌")); district?.click(); });
  await until(() => evaluate(() => document.querySelector('.map-pin-slot[data-id="narrow"]') && !document.querySelector('.map-pin-slot[data-id="narrow"]').hidden), "narrow card on screen");
  await evaluate(() => document.querySelector('.map-pin-slot[data-id="narrow"]').focus());
  await press("Enter", 13, "\r");
  await until(async () => (await sheet()).open && (await sheet()).title.includes("窄路"), "sheet from a card");
  assert.deepEqual((await sheet()).actions, ["open", "configure"]);
  assert.equal(await evaluate(() => document.querySelector('.map-sheet [data-action="open"]').textContent), "開始模擬", "the primary button says what it does");
  await press("Escape", 27);
  assert.deepEqual([(await sheet()).open, (await sheet()).focused], [false, "narrow"], "Escape returns focus to the card");

  // 4. the keyboard guard covers the atlas: with focus on the map, digit and space keys do not reach the 3D camera and transport
  await evaluate(planar => document.querySelector(planar).focus(), planar);
  await delay(400); // the flight to the card above finishes painting (data-zoom is written on the next frame)
  const cameraBefore = await evaluate(() => document.querySelector('[data-camera][aria-pressed="true"]')?.dataset.camera);
  const zoomBefore = await evaluate(planar => Number(document.querySelector(planar).dataset.zoom), planar);
  await press("2", 50, "2");
  await press(" ", 32, " ");
  assert.equal(await evaluate(() => document.querySelector('[data-camera][aria-pressed="true"]')?.dataset.camera), cameraBefore, "the camera did not change");
  await press("+", 187, "+");
  await until(() => evaluate(({ selector, before }) => Number(document.querySelector(selector).dataset.zoom) === before + 1, { selector: planar, before: zoomBefore }), "plus zooms the atlas");

  // 5. choose an example in the list -> one click starts it, as the scene library does (a sandbox scene needs no core)
  await click('.map-list-items button[data-id="junction"]');
  await until(() => evaluate(() => !document.querySelector(".layout").classList.contains("is-map-home") && document.querySelector("#sourceKind").textContent === "沙盒"), "the sandbox scene opened with one click");
  assert.equal(await evaluate(() => document.querySelector("#emptyState").hidden), true);

  // 6. the world map: night theme toggle, remembered across a reload
  await ready(base);
  await click("#openWorld");
  await until(mapOpen("world"), "world map");
  await until(() => evaluate(() => document.querySelector(".map-surface:not(.is-planar)")?.dataset.tiles === "offline"), "tiles offline");
  assert.equal(await evaluate(() => document.querySelector("#mapHome").dataset.theme), "ink");
  await click("#mapTheme");
  const night = await evaluate(() => ({ theme: document.querySelector("#mapHome").dataset.theme, pressed: document.querySelector("#mapTheme").getAttribute("aria-pressed"),
    filter: getComputedStyle(document.querySelector(".map-tiles")).filter, stored: localStorage.getItem("junction-studio.map-theme"),
    paper: getComputedStyle(document.querySelector(".map-surface")).backgroundColor,
    link: document.querySelector(".map-attribution a")?.getClientRects().length }));
  assert.deepEqual([night.theme, night.pressed, night.stored], ["night", "true", "night"]);
  assert.equal(night.filter.replace(/\s+/gu, " "), "invert(1) hue-rotate(180deg) grayscale(0.55) brightness(0.82) contrast(0.95)");
  assert.equal(night.paper, "rgb(15, 20, 26)");
  assert.ok(night.link > 0, "the attribution stays visible at night");
  await ready(base);
  await click("#openWorld");
  await until(mapOpen("world"), "world map after reload");
  assert.equal(await evaluate(() => document.querySelector("#mapHome").dataset.theme), "night", "the choice survives a reload");

  // 7. street level: the A05 snapshot draws road paths; footprints from zoom 15; vectors only from zoom 16
  await ready(base);
  await click('.home-place[data-id="place-a05"]');
  await until(mapOpen("world"), "world map for A05");
  await until(() => evaluate(world => Number(document.querySelector(world)?.dataset.roads) > 0, world), "road vectors drawn at street level");
  const street = await evaluate(world => ({ zoom: Number(document.querySelector(world).dataset.zoom), roads: Number(document.querySelector(world).dataset.roads),
    footprints: Number(document.querySelector(world).dataset.footprints), theme: document.querySelector("#mapHome").dataset.theme }), world);
  assert.equal(street.zoom, 17);
  assert.ok(street.footprints >= 1, "the simulable box is drawn at zoom 17");
  assert.ok(await painted(`${world} .map-overlay`) > 2000, "the overlay canvas holds road pixels");
  const nightShot = await shot("m2-night.png");
  // the route only serves manifest paths
  const refused = await evaluate(async () => (await fetch("/studio-api/map/snapshot?path=" + encodeURIComponent("studio/server.mjs"))).status);
  assert.equal(refused, 404);
  // ink at street level, then out to zoom 15 (footprint, no roads) and 14 (neither)
  await click("#mapTheme");
  await until(() => evaluate(() => document.querySelector("#mapHome").dataset.theme === "ink"), "ink again");
  await evaluate(world => document.querySelector(world).focus(), world);
  await delay(400);
  const streetShot = await shot("m2-street.png");
  await press("-", 189, "-");
  await until(() => evaluate(world => Number(document.querySelector(world).dataset.zoom) === 16, world), "zoom 16");
  assert.ok(await evaluate(world => Number(document.querySelector(world).dataset.roads) > 0, world), "still vectors at zoom 16");
  await press("-", 189, "-");
  await until(() => evaluate(world => Number(document.querySelector(world).dataset.zoom) === 15, world), "zoom 15");
  await until(() => evaluate(world => Number(document.querySelector(world).dataset.roads) === 0 && Number(document.querySelector(world).dataset.footprints) >= 1, world), "no vectors, footprint kept at zoom 15");
  await press("-", 189, "-");
  await until(() => evaluate(world => Number(document.querySelector(world).dataset.zoom) === 14 && Number(document.querySelector(world).dataset.footprints) === 0, world), "no footprint at zoom 14");

  // 8. run badges follow the saved runs whose snapshot belongs to a place
  const { runs } = await json("/studio-api/status");
  const expected = {};
  for (const run of runs ?? []) {
    const place = run.osm && [["place-a05", "place-a05/"], ["place-a05", "place-a05-walk/"]].find(([, part]) => run.osm.includes(`research/fixtures/${part}`))?.[0];
    if (place) expected[place] = (expected[place] ?? 0) + 1;
  }
  const badged = await evaluate(world => Object.fromEntries([...document.querySelectorAll(`${world} .map-pin-badge`)].map(node => [node.parentElement.dataset.id, node.textContent])), world);
  for (const [place, count] of Object.entries(expected)) assert.ok(badged[place]?.includes(`${count} 筆執行`), `${place}: ${JSON.stringify(badged)}`);
  assert.equal(Object.keys(badged).filter(place => place === "place-a05").length, expected["place-a05"] ? 1 : 0, "a badge only where a saved run matches");

  // 9. smooth zoom: 150 ms ease on the layers, none under prefers-reduced-motion
  const zoomEffect = async () => {
    await evaluate(world => {
      const surface = document.querySelector(world);
      window.__zoomSeen = { animated: false, transition: "" };
      new MutationObserver(() => {
        if (surface.classList.contains("is-zooming")) window.__zoomSeen.animated = true;
        const text = surface.querySelector(".map-overlay").style.transition;
        if (text) window.__zoomSeen.transition = text;
      }).observe(surface, { attributes: true, subtree: true, attributeFilter: ["class", "style"] });
      surface.focus();
    }, world);
    await press("+", 187, "+");
    await delay(350);
    return evaluate(() => window.__zoomSeen);
  };
  const smooth = await zoomEffect();
  assert.equal(smooth.animated, true, "a zoom step animates");
  assert.match(smooth.transition, /150ms/u);
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const still = await zoomEffect();
  assert.deepEqual(still, { animated: false, transition: "" }, "reduced motion: the zoom step does not animate");
  await send("Emulation.setEmulatedMedia", { features: [] });

  // the atlas via the map page's own switch, and back; tile noise is the only console noise allowed
  await click("#mapSwitch");
  await until(mapOpen("atlas"), "switched to the atlas");
  await click("#mapSwitch");
  await until(mapOpen("world"), "switched back to the world map");

  const tiles = tileRequests().length;
  for (const href of tileRequests()) externalRequests.delete(href);
  // the one refused snapshot request above is deliberate and logs a 404
  const unexpected = consoleErrors.slice(errorsBefore).filter(message => !message.includes(tileHost) && !message.includes("map/snapshot?path=studio%2Fserver.mjs"));
  assert.deepEqual(unexpected, [], "the map-atlas case logged console errors other than blocked tile loads");
  assert.deepEqual([...externalRequests], [], "only tile requests left the page");
  return { slots: opened.slots, districts: opened.districts, interchanges: interchanges.length, street, tileRequests: tiles, night: night.theme, badged,
    screenshots: [atlasShot, nightShot, streetShot] };
}


// v0.6 T4, T13 (decision U2): the sandbox runs on the C++ core, display only (the default since T13; there is no engine switch). Two cases, both opening the junction scene.
// - core-sandbox-error: the core answers 503 (stubbed in the page); the viewport shows the error panel, no JS sandbox worker is
//   started, and with a real core available the retry button recovers.
// - core-sandbox (needs JUNCTION_CORE_CLI): the junction runs on the real core through /studio-api/core-sandbox; vehicles are drawn,
//   the settings panel lists what the core does not honour (unmapped), the session ends with the page, no worker was started.
const openCoreJunction = async (prepare, query = "") => {
  await send("Page.navigate", { url: `${base}/${query}` });
  await until(() => evaluate(() => document.querySelector("#hud")?.textContent.includes("fps") && document.querySelector("#serverStatus")?.classList.contains("ok")), `Studio reloaded${query}`);
  await evaluate(() => {
    window.__workers = 0;
    const Original = window.Worker;
    window.Worker = class extends Original { constructor(...parts) { super(...parts); window.__workers++; } };
  });
  await prepare?.();
  await click("#openSceneLibrary");
  await openTab("scenes");
  await until(() => evaluate(() => {
    const card = [...document.querySelectorAll("#scenarioList .card")].find(item => item.querySelector("strong")?.textContent === "十字號誌路口");
    if (!card) return false;
    card.click();
    return true;
  }), "core junction card");
};
const shotTo = async name => {
  const image = await send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 20_000);
  await writeFile(join(output, name), Buffer.from(image.data, "base64"));
  return name;
};
async function runCoreSandboxErrorCase() {
  activeCase = "core-sandbox-error";
  const errorsBefore = consoleErrors.length;
  await openCoreJunction(() => evaluate(() => {
    window.__realFetch = window.fetch;
    window.fetch = (url, init) => String(url).includes("/core-sandbox/open")
      ? Promise.resolve(new Response(JSON.stringify({ error: "core is down (stub)", code: "core_unavailable" }), { status: 503, headers: { "Content-Type": "application/json" } }))
      : window.__realFetch(url, init);
  }));
  await until(() => evaluate(() => !document.querySelector(".core-notice")?.hidden), "the core error panel");
  const panel = await evaluate(() => ({ text: document.querySelector(".core-notice").textContent, workers: window.__workers,
    toast: document.querySelector("#toast")?.textContent ?? "", name: document.querySelector("#sourceName")?.textContent }));
  assert.match(panel.text, /C\+\+ 核心沒有回應/u);
  assert.match(panel.text, /core is down \(stub\)/u, "the server's own message is shown");
  assert.match(panel.text, /JUNCTION_CORE_CLI/u, "the 503 hint says how to fix it");
  assert.equal(panel.workers, 0, "no JS sandbox worker was started: the error does not fall back");
  assert.ok(!/離線|JS 沙盒/u.test(panel.text));
  const screenshot = await shotTo("core-sandbox-error.png");
  let recovered = null;
  if (process.env.JUNCTION_CORE_CLI) {
    await evaluate(() => { window.fetch = window.__realFetch; });
    await click(".core-notice button");
    await until(() => evaluate(() => document.querySelector(".core-notice")?.hidden), "the error panel closed after a retry on the live core", 60_000);
    recovered = await evaluate(() => ({ workers: window.__workers, playing: document.querySelector("#playButton")?.dataset.state }));
    assert.equal(recovered.workers, 0);
  }
  assert.deepEqual(exceptions, [], "the core error case threw a browser exception");
  const unexpected = consoleErrors.slice(errorsBefore).filter(message => !message.includes("503"));
  assert.deepEqual(unexpected, [], "the core error case logged console errors");
  return { panel: panel.text, workers: panel.workers, recovered, screenshot };
}
async function runCoreSandboxCase() {
  activeCase = "core-sandbox";
  const errorsBefore = consoleErrors.length;
  await openCoreJunction();
  await until(() => evaluate(() => document.querySelector("#sourceName")?.textContent.startsWith("十字號誌路口")), "core sandbox source opened");
  await click('[data-camera="top"]');
  await until(async () => {
    assert.deepEqual(exceptions, [], "the core sandbox threw a browser exception");
    assert.ok(await evaluate(() => document.querySelector(".core-notice")?.hidden !== false), "the core sandbox showed an error panel");
    return evaluate(() => Number(/物件 (\d+)/u.exec(document.querySelector("#hud")?.textContent ?? "")?.[1] ?? 0) >= 5);
  }, "core vehicles rendered", 120_000);
  const time = await evaluate(() => Number.parseFloat(document.querySelector("#timeLabel")?.textContent));
  assert.ok(time > 0, "simulation time moves on the core");
  await openTab("settings");
  const settings = await evaluate(() => ({ unmapped: [...document.querySelectorAll("#settingsHost .core-unmapped li")].map(item => item.textContent),
    apply: [...document.querySelectorAll("#settingsHost button")].map(button => button.textContent) }));
  assert.ok(settings.unmapped.some(text => /反應|擬真/u.test(text)), `unmapped settings are listed: ${settings.unmapped.join(" | ")}`);
  assert.ok(settings.apply.includes("套用並重新開始"));
  // v0.8: the settings and the tool palette change the running core session. The palette keeps the tools the core cannot take greyed with
  // the reason; a demand change goes to /controls, a mark appears on the timeline and the toast says it was sent.
  assert.ok(settings.apply.includes("即時套用到執行中的模擬"), `the settings tab offers a live apply: ${settings.apply.join(" | ")}`);
  assert.ok(await evaluate(() => [...document.querySelectorAll("#settingsHost .restart-note")].some(note => /需重新開始/u.test(note.textContent))), "restart-only settings are marked");
  await openTool("traffic");
  const palette = await evaluate(() => Object.fromEntries([...document.querySelectorAll(".tool-bar .tool")].map(button => [(button.querySelector("span") ?? button).textContent.trim(), { off: button.disabled, title: button.title }])));
  for (const name of ["車道連接", "優先標誌", "路口規則", "號誌開關", "交通指揮"]) {
    assert.equal(palette[name]?.off, true, `${name} stays greyed on the core`);
    assert.match(palette[name].title, /不能即時使用：/u, `${name} says why`);
  }
  for (const name of ["速限", "車種限制", "號誌時相", "車流與天氣"]) assert.equal(palette[name]?.off, false, `${name} works on the core`);
  await evaluate(() => [...document.querySelectorAll(".tool-bar .tool")].find(button => (button.querySelector("span") ?? button).textContent.trim() === "車流與天氣").click());
  await until(() => evaluate(() => Boolean(document.querySelector(".tool-panel #field-demandScale"))), "the live traffic form");
  await evaluate(() => {
    const input = document.querySelector(".tool-panel #field-demandScale");
    input.value = "2";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await until(() => evaluate(() => document.querySelectorAll("#timelineMarkers .timeline-marker.control").length >= 1), "a timeline mark for the demand change", 60_000);
  await evaluate(() => [...document.querySelectorAll(".tool-bar .tool")].find(button => (button.querySelector("span") ?? button).textContent.trim() === "清除車流").click());
  await until(() => evaluate(() => [...document.querySelectorAll(".tool-confirm")].some(box => !box.hidden)), "the clear traffic confirmation");
  await evaluate(() => [...document.querySelectorAll(".tool-confirm button")].find(button => button.textContent.trim() === "清除車流").click());
  await until(() => evaluate(() => document.querySelectorAll("#timelineMarkers .timeline-marker.control").length >= 2), "a timeline mark for clearing the traffic", 60_000);
  const controls = await evaluate(() => performance.getEntriesByType("resource").filter(entry => entry.name.includes("/core-sandbox/") && entry.name.endsWith("/controls")).length);
  assert.ok(controls >= 2, "the changes went to /controls");
  const evidence = await evaluate(() => ({ workers: window.__workers, opened: performance.getEntriesByType("resource").filter(entry => entry.name.includes("/core-sandbox/open")).length,
    steps: performance.getEntriesByType("resource").filter(entry => entry.name.includes("/core-sandbox/") && entry.name.endsWith("/step")).length,
    workerFile: performance.getEntriesByType("resource").some(entry => entry.name.includes("sandbox-worker.js")) }));
  assert.equal(evidence.workers, 0, "the JS sandbox worker is not started");
  assert.equal(evidence.workerFile, false);
  assert.equal(evidence.opened, 1);
  assert.ok(evidence.steps >= 1, "frames came from /core-sandbox step requests");
  const glError = await evaluate(() => document.querySelector("#view").getContext("webgl2").getError());
  assert.equal(glError, 0);
  const screenshot = await shotTo("core-sandbox.png");
  assert.deepEqual(consoleErrors.slice(errorsBefore), [], "the core sandbox logged console errors");
  return { time, unmapped: settings.unmapped.length, ...evidence, screenshot };
}

// The city-builder shell: a tool opens one tray and gives the focus back; a page pauses the run and returns to it; the card of a picked
// car does not cover it; on a phone nothing lies over the run, play and preview buttons.
// 「駕駛一輛車」 at two small real places: import, choose the ends, drive by key and button, the panel, a narrow window, the replay.
async function runDriveCase() {
  activeCase = "drive";
  const shot = async name => send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }, 30_000)
    .then(image => writeFile(join(output, name), Buffer.from(image.data, "base64")));
  const slow = async (check, label) => until(() => check().catch(() => false), label, 120_000);
  const key = async (type, name, vk) => send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }, 30_000);
  const panel = () => evaluate(() => Object.fromEntries([...document.querySelectorAll("#drivePanel dt")].map(dt => [dt.textContent, dt.nextElementSibling.textContent])));
  const who = () => evaluate(() => document.querySelector("#driveWho")?.textContent ?? "");
  const speed = async () => Number((await panel())["車速"]?.replace(/\D/gu, "") || 0);
  // Every control of the drive must be on screen and the topmost thing at its own centre.
  const covered = selectors => evaluate(selectors => selectors.flatMap(selector => {
    const node = document.querySelector(selector);
    if (!node?.getClientRects().length) return [`${selector} is not shown`];
    const box = node.getBoundingClientRect(), top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return box.right <= innerWidth + 1 && box.left >= -1 && node.contains(top) ? [] : [`${selector} under ${top?.id || top?.className}`];
  }), selectors);
  const controls = ["#drive-accelerate", "#drive-brake", "#drive-faster", "#drive-slower", "#driveHandBack", "#playButton", "#driveSave"];
  const report = {}, made = [];
  try {
    for (const [place, half] of [["place-london-bloomsbury", 80], ["place-chicago-pilsen", null]]) {
      const known = PLACES.find(row => row.id === place);
      const jobId = await evaluate(async body => (await (await fetch("/studio-api/site/import", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json()).id,
        { site: `${known.lat},${known.lon}`, half: half ?? known.halfSizeM, osm: known.snapshots[0].path, trafficProfile: "mixed", demand: "normal", seed: 42 });
      const job = await until(async () => {
        const found = await jobDetails(jobId);
        if (found.status === "running") return false;
        assert.equal(found.status, "done", JSON.stringify(found.logs));
        return found;
      }, `import ${place}`, 180_000);
      const [name] = job.outputs;
      made.push(name);
      published.add(basename(name));
      await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await send("Page.navigate", { url: base });
      await slow(() => evaluate(name => {
        const button = document.querySelector(`#homeRuns [data-run-name="${name}"], [data-run-name="${name}"]`);
        if (!button) return false;
        button.click();
        return true;
      }, basename(name)), `open the replay of ${place}`);
      await slow(() => evaluate(() => document.querySelector("#driveEntry")?.getClientRects().length > 0), "the drive button");
      // What the replay's picture is made of: the drive started from it must have the same.
      const pictured = () => evaluate(() => {
        const { realism, tier, colorMode, scenery } = globalThis.junctionStudioProbe.look();
        return scenery && { realism, tier, colorMode, scenery };
      });
      const replayLook = await until(pictured, "the replay's surroundings", 120_000);
      await evaluate(() => document.querySelector("#driveEntry").click());
      await slow(() => evaluate(() => Boolean(document.querySelector("#driveStart"))), "entries and exits");
      await delay(1500);
      const ends = await evaluate(() => ["#drive-entry", "#drive-exit"].map(id => [...document.querySelector(id).options].map(option => option.textContent)));
      assert.ok(ends[0].length && ends[1].length, "entries and exits are listed");
      assert.doesNotMatch(JSON.stringify(ends), /osm:/u, "no internal ids");
      await shot(`drive-choose-${place}.png`);
      // The buttons are in sight without scrolling, on a small laptop and on a phone.
      const outOfSight = selectors => evaluate(selectors => selectors.filter(selector => {
        const node = document.querySelector(selector), box = node?.getBoundingClientRect();
        return !box?.height || !node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }), selectors);
      const at1440 = { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false };
      for (const [width, height, mobile] of [[1280, 800, false], [390, 844, true]]) {
        await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
        await delay(800);
        assert.deepEqual(await outOfSight(["#driveStart", "#driveCancel"]), [], `the form's buttons at ${width} by ${height}`);
      }
      await send("Emulation.setDeviceMetricsOverride", at1440);
      await delay(800);
      // A traffic the place cannot be driven with leaves the dialog, with the traffic it had.
      const had = await evaluate(() => document.querySelector("#drive-traffic").value);
      await evaluate(() => {
        const real = window.fetch;
        window.fetch = async (url, options) => {
          if (!String(url).endsWith("/place-drive/ends")) return real(url, options);
          window.fetch = real;
          return new Response(JSON.stringify({ error: "這個地點目前無法準備駕駛。" }), { status: 422, headers: { "Content-Type": "application/json" } });
        };
        const select = document.querySelector("#drive-traffic");
        select.value = select.value === "peak" ? "normal" : "peak";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      await delay(1500);
      assert.equal(await evaluate(() => document.querySelector("#driveStart") && document.querySelector("#drive-traffic").value), had,
        "the dialog is still there, with the traffic it had");
      // A ring clicked on the map chooses that end.
      const found = await evaluate(async run => (await (await fetch("/studio-api/place-drive/ends", { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ run }) })).json()), basename(name));
      const chosen = await evaluate(() => document.querySelector("#drive-entry").value);
      const other = found.entries.find(row => row.id !== chosen);
      const ringAt = await evaluate(point => {
        const box = document.querySelector("#view").getBoundingClientRect(), spot = globalThis.junctionStudioProbe.project(point);
        return spot && [box.x + spot[0], box.y + spot[1]];
      }, other.point);
      const mouse = (type, [x, y], buttons) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons, clickCount: 1 }, 30_000);
      await mouse("mousePressed", ringAt, 1);
      await mouse("mouseReleased", ringAt, 0);
      await slow(() => evaluate(id => document.querySelector("#drive-entry").value === id, other.id), "a click on a ring chooses it");
      await evaluate(() => document.querySelector("#driveStart").click());
      await slow(() => evaluate(() => document.querySelector("#driveControls")?.getClientRects().length > 0), "the car is in");
      assert.match(await who(), /模擬代開/u);
      assert.deepEqual(await until(pictured, "the drive's surroundings", 120_000), replayLook);
      assert.equal(await evaluate(() => document.querySelector('[data-camera="ego"]').getAttribute("aria-pressed")), "true");
      assert.equal(await evaluate(() => document.querySelector("#sourceKind").textContent), "手動駕駛");
      assert.deepEqual(await covered(controls), []);
      await evaluate(() => { document.querySelector("#helpCard").hidden = true; });
      await click("#playButton");
      // Held keys: accelerate, then brake to a stop.
      await key("rawKeyDown", "ArrowUp", 38);
      await slow(async () => await speed() >= 10, "the car speeds up");
      await key("keyUp", "ArrowUp", 38);
      assert.match(await who(), /你在開：不會自動為紅燈/u);
      await delay(1500);
      await shot(`drive-first-person-${place}.png`);
      const fields = await panel();
      for (const field of ["車速", "速限", "剩餘路線", "下一條停止線", "號誌", "下一個路口", "路權", "前車", "看得到的車與物件"]) assert.ok(field in fields, field);
      assert.doesNotMatch(JSON.stringify(fields), /_|osm:|undefined|NaN/u);
      await key("rawKeyDown", "ArrowDown", 40);
      await slow(async () => await speed() === 0, "the brake stops the car");
      await key("keyUp", "ArrowDown", 40);
      await click("#driveHandBack");
      await slow(async () => /模擬代開/u.test(await who()), "handed back");
      // A button held by the mouse is a pedal held.
      const middle = selector => evaluate(selector => {
        const box = document.querySelector(selector).getBoundingClientRect();
        return [box.x + box.width / 2, box.y + box.height / 2];
      }, selector);
      const pedal = await middle("#drive-accelerate");
      await mouse("mousePressed", pedal, 1);
      await slow(async () => /加速中/u.test(await evaluate(() => document.querySelector("#driveTarget").textContent)), "held by the mouse");
      await mouse("mouseReleased", pedal, 0);
      // Both places read miles.
      await slow(async () => /\d mph/u.test(await evaluate(() => document.querySelector("#driveTarget").textContent)), "let go");
      await click("#driveHandBack");
      // The panel with a hidden vehicle marked, from above and close to the car.
      const hidden = await until(async () => /看不到 [1-9]/u.test((await panel())["看得到的車與物件"] ?? ""), "a hidden vehicle", 90_000)
        .then(() => true, () => false);
      await click("#playButton");
      await click('[data-camera="top"]');
      await evaluate(() => {
        const ego = globalThis.junctionStudioProbe.agents().find(agent => agent.id === "ego"), camera = globalThis.junctionStudioProbe.camera();
        // Between the car and the first one it cannot see.
        const other = globalThis.junctionStudioProbe.drive()?.objects.find(object => object.visible === false);
        const at = other?.position_m ?? ego.position_m;
        camera.target = [(ego.position_m[0] + at[0]) / 2, (ego.position_m[1] + at[1]) / 2, ego.position_m[2]];
        camera.distance = Math.max(90, Math.hypot(at[0] - ego.position_m[0], at[1] - ego.position_m[1]) * 2.2);
      });
      await delay(2000);
      assert.equal(await evaluate(() => document.querySelector("#driveMarks").checked), true);
      assert.ok(!(await evaluate(() => document.querySelector("#agentLabel").textContent)).startsWith("ego"), "no internal id on the car");
      await shot(`drive-panel-${place}.png`);
      assert.match(await evaluate(() => document.querySelector("#drivePictureNote")?.textContent ?? ""), /^畫面：(擬真|簡化)/u, "the panel says which picture");
      assert.equal(await evaluate(() => Boolean(document.querySelector("#drivePicture"))), true, "and switches it");
      await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await delay(800);
      assert.deepEqual(await outOfSight(["#driveSave", "#driveLeave"]), [], "save and leave at 1280 by 800");
      await send("Emulation.setDeviceMetricsOverride", at1440);
      report[place] = { hidden, fields: await panel(), slow: await evaluate(() => document.querySelector(".drive-slow")?.textContent ?? null), ends };
      // Pause holds the clock.
      await delay(400);
      const at = await evaluate(() => document.querySelector("#timeLabel").textContent);
      await delay(800);
      assert.equal(await evaluate(() => document.querySelector("#timeLabel").textContent), at);
      if (half) {
        await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await delay(1500);
        await shot("drive-narrow.png");
        // On a phone the road is the picture: the panel is shut, the bars are away, and a one-line strip stands for them.
        const shown = selector => evaluate(selector => Boolean(document.querySelector(selector)?.getClientRects().length), selector);
        assert.deepEqual([await shown("#drivePanel"), await shown("#playButton"), await shown("#driveStrip")], [false, false, true], "phone: shut panel, no bars");
        await click("#driveStripMenu");
        assert.equal(await shown("#playButton"), true, "phone: the way back to the menu and the timeline");
        await click("#driveStripMenu");
        await click("#driveStripInfo");
        assert.equal(await shown("#driveSave"), true, "phone: the panel opens from the strip");
        await click("#driveStripInfo");
        await send("Emulation.setTouchEmulationEnabled", { enabled: true });
        await click("#driveStripPlay");
        const touch = await middle("#drive-brake");
        await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: touch[0], y: touch[1] }] }, 30_000);
        await slow(async () => /煞車中/u.test(await evaluate(() => document.querySelector("#driveTarget").textContent)), "held by a finger");
        await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, 30_000);
        await slow(async () => /\d mph/u.test(await evaluate(() => document.querySelector("#driveTarget").textContent)), "finger lifted");
        await send("Emulation.setTouchEmulationEnabled", { enabled: false });
        assert.deepEqual(await covered(["#drive-accelerate", "#drive-brake", "#driveHandBack", "#driveStripPlay", "#driveStripInfo", "#driveStripMenu"]), [], "narrow window");
        await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      }
      // Ends as an ordinary replay, marked as driven by hand.
      await evaluate(() => document.querySelector("#driveWatch").click());
      await slow(() => evaluate(() => document.querySelector("#sourceKind").textContent === "重播"), "the saved replay opens");
      // Watching one's own drive starts with the camera on one's own car.
      await slow(() => evaluate(() => document.querySelector('[data-camera="follow"]').classList.contains("active")), "the replay follows my car");
      assert.equal(await evaluate(() => document.querySelector("#selectionCard").hidden), true, "no card over the picture");
      await slow(() => evaluate(() => { const b = document.querySelector("#driveEntry"); return !b.hidden && b.textContent === "再開一趟"; }), "another drive is one press away");
      const saved = await evaluate(async () => (await (await fetch("/studio-api/status")).json()));
      const row = saved.runs.find(item => item.name.includes("manual-drive") && !before.has(item.name));
      assert.equal(row?.detail, "駕駛", JSON.stringify(row)); // titled like other runs: the place, then what it is
      made.push(row.name);
      published.add(row.name);
      await rm(join(runs, row.name), { force: true });
      await rm(join(runs, row.name.replace(/\.jsonl$/u, ".run.json")), { force: true });
    }
    await until(async () => !(await coreProcesses()), "no core is left running");
  } finally {
    await send("Emulation.clearDeviceMetricsOverride").catch(() => {});
  }
  return report;
}

async function runShellCase() {
  activeCase = "shell";
  const errorsBefore = consoleErrors.length;
  const key = async (name, vk) => {
    for (const type of ["rawKeyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: name, code: name, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  };
  const state = () => evaluate(() => {
    const tray = document.querySelector("#workspacePanel");
    return { tray: tray.hidden ? null : tray.dataset.open, expanded: [...document.querySelectorAll('#toolNav [aria-expanded="true"]')].map(node => node.dataset.tool),
      clear: tray.hidden || tray.getBoundingClientRect().bottom <= document.querySelector("#workspaceTransport").getBoundingClientRect().top + 1,
      focusInside: tray.contains(document.activeElement), focus: document.activeElement?.dataset?.tool ?? document.activeElement?.id,
      playing: document.querySelector("#playButton").dataset.state, seconds: parseFloat(document.querySelector("#timeLabel").textContent) };
  });
  // Each of these must be there, inside the window and the topmost thing at its own centre. A missing one is a failure.
  const covered = (selectors = ["#playButton", "#resetButton", '#toolNav [data-tool="place"]']) => evaluate(selectors => selectors.flatMap(selector => {
    const node = document.querySelector(selector);
    if (!node?.getClientRects().length) return [`${selector} is not shown`];
    const box = node.getBoundingClientRect(), top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    if (box.right <= innerWidth + 1 && node.contains(top)) return [];
    return [`${selector} at ${Math.round(box.x)},${Math.round(box.y)} under ${top?.id || top?.className}: ${top?.textContent.slice(0, 80)}`];
  }), selectors);
  await openCoreJunction();
  await until(async () => (await state()).seconds >= 6, "the junction ran", 60_000);
  const tools = ["place", "roads", "traffic", "events", "layers", "analyze"];
  for (const tool of tools) {
    await click(`#toolNav [data-tool="${tool}"]`);
    const open = await state();
    assert.deepEqual([Boolean(open.tray), open.expanded, open.clear, open.focusInside], [true, [tool], true, true], `${tool}: one tray above the toolbar, with the focus`);
    await key("Escape", 27);
    const shut = await state();
    assert.deepEqual([shut.tray, shut.expanded, shut.focus], [null, [], tool], `${tool}: Escape shuts it and returns the focus`);
    await click(`#toolNav [data-tool="${tool}"]`);
    await click(`#toolNav [data-tool="${tool}"]`);
    assert.equal((await state()).tray, null, `${tool}: its button shuts it again`);
  }

  // Opening a tray puts the first-run help away.
  if (await evaluate(() => document.querySelector("#helpCard").hidden)) await click("#helpButton");
  await click('#toolNav [data-tool="layers"]');
  assert.equal(await evaluate(() => document.querySelector("#helpCard").hidden), true, "a tray closes the help card");
  await click('#toolNav [data-tool="layers"]');
  // On a small laptop window a tall tray stops under the status strip and the view buttons.
  await send("Emulation.setDeviceMetricsOverride", { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false });
  await delay(600);
  for (const tool of tools) {
    await openTool(tool);
    await delay(300);
    assert.deepEqual(await covered(["#statusButton", "[data-camera=orbit]", "[data-camera=surround]", "#playButton"]), [], `1024x768, ${tool} open: the strip and view buttons stay clear`);
  }
  await click("#workspacePanel [data-close-drawer]");
  await send("Emulation.clearDeviceMetricsOverride");
  await delay(300);

  await openTab("library");
  await until(async () => (await state()).playing === "false", "the run paused under the library page");
  const onPage = await state();
  assert.deepEqual([onPage.playing, onPage.focus], ["false", "pageBack"], "a page pauses the run and takes the focus");
  await settled();
  await click("#pageBack");
  await delay(1200);
  const back = await state();
  assert.deepEqual([back.playing, back.focus], ["true", "tab-library"], "back to the run, still playing, focus where it was");
  assert.ok(back.seconds >= onPage.seconds, `the run was kept (${onPage.seconds} -> ${back.seconds})`);
  await key("Escape", 27);

  await click('[data-camera="top"]');
  await delay(800);
  // Cars enter from the far ends of the arms: wait until one is on screen, then stop it there.
  const onScreen = () => evaluate(() => {
    const canvas = document.querySelector("#view").getBoundingClientRect();
    // Vehicles only: a walker is too small a target to aim at.
    for (const agent of globalThis.junctionStudioProbe.agents().filter(item => (item.length_m ?? 0) > 3)) {
      const point = globalThis.junctionStudioProbe.project([agent.position_m[0], agent.position_m[1], agent.position_m[2] + 0.7]);
      const x = point && point[0] + canvas.x, y = point && point[1] + canvas.y;
      if (x && document.elementFromPoint(x, y)?.id === "view") return { x, y, id: String(agent.id) };
    }
    return null;
  });
  await until(onScreen, "a car on screen", 60_000);
  await click("#playButton");
  await delay(800);
  const car = await onScreen();
  assert.ok(car, "a car stays on screen");
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: car.x, y: car.y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
  await until(() => evaluate(() => !document.querySelector("#selectionCard").hidden), "the card of the picked car");
  await delay(600);
  const card = await evaluate(() => document.querySelector("#selectionCard").getBoundingClientRect().toJSON());
  assert.ok(car.x < card.left || car.x > card.right || car.y < card.top || car.y > card.bottom, `the card is beside the car (${JSON.stringify({ car, card })})`);
  // It can be dragged by its head and stays where it was put.
  const headAt = { x: card.left + 40, y: card.top + 18 };
  const to = { x: headAt.x > 600 ? headAt.x - 300 : headAt.x + 300, y: headAt.y + 40 };
  await send("Input.dispatchMouseEvent", { type: "mousePressed", ...headAt, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", ...to, button: "left", buttons: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...to, button: "left", clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 500, button: "none" });
  await delay(800);
  const moved = await evaluate(() => document.querySelector("#selectionCard").getBoundingClientRect().toJSON());
  assert.ok(Math.abs(moved.left - card.left) > 200, `the dragged card stays put (${card.left} -> ${moved.left})`);
  await evaluate(() => [...document.querySelectorAll("#selectionActions button")][0].focus());
  await key("Escape", 27);
  assert.deepEqual(await evaluate(() => [document.querySelector("#selectionCard").hidden, document.activeElement.id]), [true, "view"], "Escape shuts the card; focus goes to the scene");

  // A lane's controls keep the keyboard focus when a change comes back from the run.
  await click("#playButton");
  const lane = await evaluate(() => {
    const canvas = document.querySelector("#view").getBoundingClientRect(), probe = globalThis.junctionStudioProbe;
    for (const line of probe.lanes()) for (let i = 0; i + 1 < line.length; i++) for (const t of [0.5, 0.3, 0.7]) {
      const at = probe.project(line[i].map((v, k) => v + (line[i + 1][k] - v) * t));
      const x = at && at[0] + canvas.x, y = at && at[1] + canvas.y;
      if (x && y > 160 && document.elementFromPoint(x, y)?.id === "view") return { x, y };
    }
    return null;
  });
  assert.ok(lane, "a lane is on screen");
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...lane, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
  await until(() => evaluate(() => Boolean(document.querySelector("#selectionActions input"))), "the lane card");
  await evaluate(() => document.querySelector("#selectionActions input").focus());
  for (const type of ["keyDown", "keyUp"]) await send("Input.dispatchKeyEvent", { type, key: " ", code: "Space", windowsVirtualKeyCode: 32, ...(type === "keyDown" && { text: " " }) });
  await delay(2500);
  assert.deepEqual(await evaluate(() => [document.activeElement === document.querySelector("#selectionActions input"), document.activeElement.checked]), [true, false],
    "the changed box keeps the focus and its new value");
  await click("#selectionClose");

  // The junction's card: click its middle when no vehicle is on it; its button opens the tool for that junction.
  const centre = () => evaluate(() => {
    const canvas = document.querySelector("#view").getBoundingClientRect(), probe = globalThis.junctionStudioProbe;
    const at = probe.project(probe.junctions()[0]?.center ?? [0, 0, 0]);
    return at && { x: at[0] + canvas.x, y: at[1] + canvas.y };
  });
  await click("#playButton");
  await until(async () => {
    const point = await centre();
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...point, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 });
    await delay(300);
    return evaluate(() => document.querySelector("#selectionCard:not([hidden]) #selectionTitle")?.textContent.startsWith("路口"));
  }, "the junction card", 60_000);
  await shotTo("shell-junction.png");
  await evaluate(() => [...document.querySelectorAll("#selectionActions button")].find(button => button.textContent === "號誌時相").click());
  await delay(600);
  assert.deepEqual(await evaluate(() => [document.querySelector("#workspacePanel").dataset.open, [...document.querySelectorAll('#roadTools .tool[aria-pressed="true"], #roadTools .tool.active')].map(node => node.textContent.trim())]),
    ["roads", ["號誌時相"]], "the junction card opens the signal timing tool");
  await click("#workspacePanel [data-close-drawer]");
  await click("#selectionClose");

  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
  await delay(600);
  for (const tool of tools) {
    await openTool(tool);
    assert.deepEqual(await covered(), [], `phone, ${tool} open: nothing lies over the toolbar and playback`);
    assert.ok((await state()).clear, `phone, ${tool}: the sheet stops at the toolbar`);
  }
  await click("#workspacePanel [data-close-drawer]");
  await click("#statusButton");
  assert.deepEqual(await covered(), [], "phone, figures open");
  await click("#statusButton");
  // A message keeps off an open sheet.
  await openTool("layers");
  await click("#cameraMenu"); // on a phone the views are behind 視角
  await click('[data-camera="follow"]'); // nothing is picked, so this only says so
  const apart = await evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const toast = box("#toast"), tray = box("#workspacePanel");
    return { toast: toast.height > 0 && (toast.bottom <= tray.top + 1 || toast.top >= tray.bottom - 1) };
  });
  assert.deepEqual(apart, { toast: true }, "phone: the message is off the sheet");
  await click("#workspacePanel [data-close-drawer]");
  await until(() => evaluate(() => document.querySelector("#toast").hidden), "the last message is gone", 30_000);
  assert.deepEqual(await covered(["#cameraMenu", "#frameButton", "#helpButton"]), [], "phone: the row over the picture");
  await click("#cameraMenu");
  assert.deepEqual(await covered(["[data-camera=orbit]", "[data-camera=assist]", "[data-camera=surround]"]), [], "phone: every view is in the menu, inside the window");
  await click("#cameraMenu");
  // The two run buttons that sheets have covered before: the editor's 模擬 and the site preview's 執行場景, which also runs a real place.
  await openTab("roads");
  await click("#builderMode");
  await delay(500);
  assert.deepEqual(await covered([".bld-simulate"]), [], "phone: 模擬 is on screen in the editor");
  await click("#homeButton");
  await click("#openWorld");
  await until(() => evaluate(() => Boolean(document.querySelector('.map-list-items button[data-id="place-a05"]'))), "the place list");
  await delay(1500); // the map finishes opening (and clears its sheet) after the list is drawn
  await click('.map-list-items button[data-id="place-a05"]');
  await until(() => evaluate(() => [...document.querySelectorAll(".map-sheet-actions button")].some(button => !button.disabled)), "the place can be opened", 60_000)
    .catch(async error => { throw new Error(`${error.message}: ${await evaluate(() => `${document.querySelector(".layout").className} | ${document.querySelector(".map-sheet")?.hidden} | ${document.querySelector(".map-sheet")?.textContent.slice(0, 300)}`)}`); });
  await evaluate(() => document.querySelector(".map-sheet-actions button").click());
  await until(() => evaluate(() => Boolean(document.querySelector("[data-preview-run]:not(:disabled)")?.getClientRects().length)), "the preview is ready", 90_000);
  assert.deepEqual(await covered(["[data-preview-run]", '#toolNav [data-tool="place"]']), [], "phone: 執行場景 is uncovered");
  const before = await evaluate(() => document.querySelector("#sourceName").textContent);
  await click("[data-preview-run]");
  await until(() => evaluate(before => document.querySelector("#sourceName").textContent !== before && !document.querySelector("#emptyState:not([hidden])"), before), "the real place loaded", 120_000);
  await delay(1500);
  assert.deepEqual(await evaluate(() => [document.querySelector("#sitePreviewDock").hidden, document.querySelector("#workspacePanel").hidden]), [true, true],
    "the preview and its tray are gone from the running place");
  assert.deepEqual(await covered(), [], "phone: playback is usable on the real place");
  // A real place wants the realistic view; this browser renders in software, so it stays simple and 圖層 says why.
  const look = () => evaluate(() => ({ realism: document.querySelector('[data-toggle="realism"]').checked, color: document.querySelector('[data-setting="colorMode"] .active')?.dataset.value,
    look: document.querySelector("[data-look] .active")?.dataset.value, reason: document.querySelector("#lookReason").hidden ? "" : document.querySelector("#lookReason").textContent }));
  const simple = await look();
  assert.deepEqual([simple.realism, simple.color, simple.look, /軟體繪圖/u.test(simple.reason)], [false, "type", "simple", true], JSON.stringify(simple));
  await send("Emulation.clearDeviceMetricsOverride");
  await delay(300);
  // The map's tile requests are blocked here: that noise is expected, anything else is not.
  for (const href of externalRequests) if (new URL(href).host === "tile.openstreetmap.org") externalRequests.delete(href);
  assert.deepEqual(consoleErrors.slice(errorsBefore).filter(message => !message.includes("tile.openstreetmap.org")), [], "the shell case logged console errors");
  return { tools, card };
}

try {
  studio = start(process.execPath, ["studio/server.mjs", "--port", "0"], { JUNCTION_EXPERIMENTS_DIR: experimentsDir, JUNCTION_SCENARIOS_DIR: scenariosDir });
  base = await until(() => {
    if (studio.child.exitCode !== null) throw new Error(`Studio exited with ${studio.child.exitCode}.`);
    return studio.logs.stdout.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  }, "Studio HTTP");
  browser = start(chrome, ["--headless=new", "--no-first-run", "--disable-background-networking", "--disable-sync",
    "--disable-default-apps", "--disable-extensions", "--disable-component-update", "--no-proxy-server",
    // On Linux an on-disk profile asks the desktop keyring (D-Bus) for the cookie key; on a server without a
    // responsive keyring every HTTP request then stalls, so keep the throwaway profile's secrets local.
    "--password-store=basic", "--use-mock-keychain",
    // Unprivileged Linux hosts often lack the setuid/user-namespace sandbox; the profile is isolated and local-only.
    ...(process.platform === "linux" ? ["--no-sandbox"] : []),
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--window-size=1440,1000",
    `--user-data-dir=${profile}`, "about:blank"]);
  const port = await until(async () => {
    if (browser.child.exitCode !== null) throw new Error(`Chrome exited with ${browser.child.exitCode}.`);
    return readFile(join(profile, "DevToolsActivePort"), "utf8").then(info => info.split(/\r?\n/)[0]).catch(() => null);
  }, "Chrome DevTools");
  const debug = `http://127.0.0.1:${port}`;
  const [version, tabs] = await Promise.all(["/json/version", "/json/list"].map(path =>
    fetch(`${debug}${path}`, { signal: AbortSignal.timeout(3000) }).then(response => response.json())));
  socket = new WebSocket(tabs.find(tab => tab.type === "page").webSocketDebuggerUrl);
  await once(socket, "open", { signal: AbortSignal.timeout(3000) });
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Runtime.consoleAPICalled" && ["error", "assert"].includes(message.params.type)) {
      consoleErrors.push(message.params.args.map(arg => arg.value ?? arg.description).join(" "));
    }
    if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
      consoleErrors.push(`${message.params.entry.source}: ${message.params.entry.text} ${message.params.entry.url ?? ""}`.trim());
    }
    if (message.method === "Runtime.exceptionThrown") exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    if (message.method === "Network.requestWillBeSent") {
      const url = new URL(message.params.request.url);
      if (["http:", "https:"].includes(url.protocol) && url.origin !== base) externalRequests.add(url.href);
      if (url.href === `${base}/studio-api/jobs` && message.params.request.method === "POST") jobRequests.add(message.params.requestId);
    }
    if (message.method === "Network.loadingFinished" && jobRequests.delete(message.params.requestId)) {
      completedJobRequests.push(message.params.requestId);
    }
    if (message.method === "Network.loadingFailed") failedRequests.push({
      requestId: message.params.requestId, type: message.params.type, error: message.params.errorText,
      blocked: message.params.blockedReason,
    });
    const request = pending.get(message.id);
    if (!request) return;
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Log.enable");
  await send("Network.enable");
  // The Chrome profile is isolated and a page can only fetch from its own Studio service.
  await send("Network.setBlockedURLs", { urls: ["https://*", "http://*"], urlPatterns: [{ urlPattern: `${base}/*`, block: false }] });
  if (mapSearchOnly) {
    await send("Page.addScriptToEvaluateOnNewDocument", { source: `(${mockMapSearch.toString()})()` });
    await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, mobile: false, deviceScaleFactor: 1 });
  }
  await send("Page.navigate", { url: base });
  await until(() => evaluate(() => document.querySelector("#hud")?.textContent.includes("fps")), "Studio renderer");
  // The start page is a full-screen landing page with no sidebar; the scene-library button brings the workbench back.
  await click("#openSceneLibrary");
  if (!mapSearchOnly) {
    await openTab("display");
    await click('[data-setting="displayHz"] [data-value="10"]');
  }
  if (!args.replay) {
    await until(async () => {
      assert.deepEqual(exceptions, [], "Studio startup threw a browser exception");
      return evaluate(() => document.querySelector("#serverStatus")?.classList.contains("ok"));
    }, "Studio connected");
    if (!mapSearchOnly) await openTab("core");
  }
  const webgl = await evaluate(() => {
    const canvas = document.querySelector("#view");
    const gl = canvas.getContext("webgl2");
    return { version: gl?.getParameter(gl.VERSION), width: canvas.width, height: canvas.height };
  });
  assert.match(webgl.version, /^WebGL 2\.0/);
  assert.ok(webgl.width >= 100 && webgl.height >= 100, JSON.stringify(webgl));
  for (const scenario of selectedCases) {
    activeCase = scenario.variant;
    latestJob = undefined;
    const { path, name, job } = await openReplay(scenario);
    const contents = (await readFile(path, "utf8")).trim().split(/\r?\n/).map(line => JSON.parse(line));
    const frames = contents.filter(line => line.type === "frame");
    // Saved runs show a readable title and keep the file name in data-run; local files show the file name.
    // A finished job also opens its replay by itself, so the same file can load twice; wait until the finished count
    // ("N 幀") holds on two checks a second apart, rather than for the absence of "讀取中" (true just before a load starts).
    const loaded = () => evaluate((name, count) => {
      const header = document.querySelector("#sourceName");
      return (header.dataset.run === name || header.textContent === name) &&
        document.querySelector("#loadProgress").textContent.startsWith(`${count} 幀`);
    }, name, frames.length);
    await until(async () => (await loaded()) && (await delay(1000), await loaded()), "replay loaded");
    const progress = await evaluate(() => document.querySelector("#loadProgress").textContent);
    assert.match(progress, new RegExp(`^${frames.length} 幀`));
    const events = [];
    for (const probe of scenario.events) {
      const screenshot = scenario.events.length === 1 ? `${scenario.variant}.png` : `${scenario.variant}-${probe.type}.png`;
      events.push(await inspectEvent(frames, probe, screenshot));
    }
    const cutaway = scenario.cutaway ? await inspectCutaway(`${scenario.variant}-cutaway.png`) : undefined;
    results.push({ entry: scenario.entry, variant: scenario.variant, source: job ? "job" : "file", job, frames: frames.length, events, cutaway });
  }
  const sandbox = runSandbox ? await runSandboxCase() : undefined;
  const library = runLibrary ? await runLibraryCase() : undefined;
  const experiment = runExperiment ? await runExperimentCase() : undefined;
  const interaction = runInteraction ? await runInteractionCase() : undefined;
  const builderApi = runBuilderApi ? await runBuilderApiCase() : undefined;
  const labUser = runLabUser ? await runLabUserCase() : undefined;
  const mechanics = runMechanics ? await runMechanicsCase() : undefined;
  const builder = runBuilder ? await runBuilderCase() : undefined;
  const interchange = runInterchange ? await runInterchangeCase() : undefined;
  const customScenario = runCustom ? await runCustomScenarioCase() : undefined;
  const coreError = runCoreError ? await runCoreSandboxErrorCase() : undefined;
  const coreSandbox = runCoreSandbox ? await runCoreSandboxCase() : undefined;
  const mapSearch = mapSearchOnly ? await runMapSearchCase() : undefined;
  const mapHome = runMapHome ? await runMapHomeCase() : undefined;
  const shell = runShell ? await runShellCase() : undefined;
  const mapAtlas = runMapAtlas ? await runMapAtlasCase() : undefined;
  const drive = runDrive ? await runDriveCase() : undefined;
  assert.deepEqual(exceptions, [], "Unhandled browser exceptions");
  assert.deepEqual([...externalRequests], [], "Unexpected third-party browser requests");
  const report = { browser: version.Browser, webgl, externalRequests: externalRequests.size, results, sandbox, library, experiment, interaction, builderApi, labUser, mechanics, builder, interchange, customScenario, coreError, coreSandbox, shell, mapSearch, mapHome, mapAtlas, drive };
  await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, output }, null, 2));
} catch (error) {
  const page = socket?.readyState === WebSocket.OPEN
    ? await evaluate(() => ({ url: location.href, status: document.querySelector("#serverStatus")?.textContent,
      empty: document.querySelector("#emptyState")?.textContent, toast: document.querySelector("#toast")?.textContent,
      event: document.querySelector("#eventDetail")?.textContent, time: document.querySelector("#scrubber")?.value,
      selected: document.querySelector("#selectedBody")?.textContent, hud: document.querySelector("#hud")?.textContent,
      camera: document.querySelector('[data-camera][aria-pressed="true"]')?.dataset.camera,
      signals: document.querySelector("#signalsBody")?.textContent,
      search: document.querySelector("#eventSearch")?.value, eventList: document.querySelector("#eventList")?.textContent.slice(0, 200),
      driver: document.querySelector("#drivingTarget")?.textContent })).catch(() => null)
    : null;
  const diagnostic = JSON.stringify({ error: error.stack ?? String(error), activeCase, results, page, latestJob, exceptions, consoleErrors,
    externalRequests: [...externalRequests], failedRequests: failedRequests.slice(-10), output }, null, 2);
  await writeFile(join(output, "failure.json"), diagnostic).catch(writeError => console.error(writeError));
  console.error(diagnostic);
  console.error(studio?.logs.stderr, browser?.logs.stderr);
  throw error;
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    const exited = once(browser.child, "exit", { signal: AbortSignal.timeout(1500) }).catch(() => {});
    socket.send(JSON.stringify({ id: ++commandId, method: "Browser.close" }));
    await exited;
    socket.close();
  }
  for (const child of children) stopGuarded(child);
  await rm(experimentsDir, { force: true, recursive: true });
  await rm(scenariosDir, { force: true, recursive: true });
  for (const name of published) {
    if (before.has(name)) continue;
    const path = await realpath(join(runs, name)).catch(() => null);
    if (!path || dirname(path).toLowerCase() !== runs.toLowerCase()) continue;
    await rm(path, { force: true, recursive: true });
    if (path.endsWith(".jsonl")) {
      await rm(path.replace(/\.jsonl$/u, ".studio.json"), { force: true });
      await rm(path.replace(/\.jsonl$/u, ".result.json"), { force: true });
    }
  }
}
