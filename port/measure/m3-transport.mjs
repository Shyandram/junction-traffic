// AV port P2, Task 2, M3: the cost of the interface itself (spec §7.4 M3: stdio JSON round trip and observation size, against
// the in-process call; rulings R16, R18).
//
//   node port/measure/m3-transport.mjs --scenario <id> --seed <n> --out <file> [--repeats 5] [--episodes 16] [--warmup 1]
//     [--ledger <file>] [--task <wait-ledger task>]
//
// Plan Task 2: narrow-road/meeting at dev seed 1, B-CAP (Task 8 reruns it on long-corridor/10km). Test-split seeds are refused:
// M3 needs none, so the test split stays reserved for scores (spec §6.2).
//
// The parent (untimed) runs B-CAP once in process and records its action list and episode hashes. Each transport then replays
// that list, so all three run the same episode:
// - inproc: port/episode.mjs Episode.step(action), timed alone.
// - stdio: `node port/server.mjs` as a child; the timer runs from writing the pre-serialised step line to the arrival of the
//   whole step_result line (client-side JSON.stringify of the request and JSON.parse of the reply are outside it). Bytes are
//   the UTF-8 length of each step_result line and of the reset `observation` line (with the map), without the newline.
// - python: port/measure/m3_python.py under $JUNCTION_PYTHON -I, through junction_gym's JunctionEnv in
//   continuous mode (the B-CAP actions here are a speed cap only); the timer wraps JunctionEnv.step(action).
//
// Each repeat is a fresh Node process pinned with `taskset -c 2`. The server and the Python process inherit the pin, so client
// and server share CPU 2: a round trip includes the server's work and the switches between the two processes on one core.
// Their CPU time is counted as the repeat's own (/proc/self/stat cutime + cstime once they are reaped), not as outside work.
// M3 is measured in JS: the harness refuses to run with JUNCTION_NATIVE_CORE set (activate.sh sets it).
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { DEFAULT_LEDGER, PIN_CPU, P2_BUDGET_MS, REPEATS, TASK_BUDGET_MS, median, percentiles, runPinnedCell, sampleCpu2 }
  from "./m1-step-cost.mjs";

export const TRANSPORTS = Object.freeze(["inproc", "stdio", "python"]);
// Assumed: one untimed warm-up episode, then 16 timed episodes per repeat, the same for every transport. 16 (Task 2 review M5;
// the 2026-11-27 record used 4) makes a narrow-road/meeting repeat last about 1-2 s, so that one 10 ms jiffy is a small share of
// it under the R16 discard rule.
export const EPISODES = 16;
export const WARMUP = 1;
// JUNCTION_PYTHON names the interpreter that has numpy and gymnasium (activate.sh's python3 may not); unset, python3 on PATH.
export const PYTHON = process.env.JUNCTION_PYTHON || "python3";
const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), "../..");
const SERVER = join(ROOT, "port/server.mjs");
const PYTHON_SCRIPT = join(ROOT, "port/measure/m3_python.py");
// The brief: junction_gym falls back to shutil.which("node"), and PATH node is v22; the harness names the Node 24 binary.
export const JUNCTION_NODE = join(ROOT, ".junction-env/node/bin/node");
const TASK = "task-2-m2m3";
const HELLO = { type: "hello", protocol_version: "1.0", client: "m3-transport/0" };
const REPLY_TIMEOUT_MS = 60_000;

const elapsedMs = start => Number(process.hrtime.bigint() - start) / 1e6;
const hashesOf = record => ({ scenario_sha256: record.scenario_sha256, actions_sha256: record.actions_sha256,
  frames_sha256: record.frames_sha256 });

// The episode class for a scenario: long-corridor/* runs on the hybrid backend (port/protocol.mjs does the same).
async function episodeFor(scenarioId, seed) {
  const { isLongScenario } = await import("../suite/long-corridor.mjs");
  if (isLongScenario(scenarioId)) {
    const { HybridEpisode } = await import("../hybrid-episode.mjs");
    return new HybridEpisode({ scenarioId, seed });
  }
  const { Episode } = await import("../episode.mjs");
  return new Episode({ scenarioId, seed });
}

// The planner once, in process, untimed -> { actions, episode_hashes, end_reason, planner }. B-CAP, except on long-corridor/*
// (plan Task 8 Step 4: M3 reruns on long-corridor/10km), where the planner is B-RULE, the empty action every tick: the hybrid
// served no speed cap until AV P2 Task 9, and Task 9 did not rerun M3.
export async function recordActions({ scenarioId, seed }) {
  const { isLongScenario } = await import("../suite/long-corridor.mjs");
  const module = isLongScenario(scenarioId) ? await import("../planners/rule.mjs") : await import("../planners/cap.mjs");
  const episode = await episodeFor(scenarioId, seed);
  const planner = module.createPlanner();
  let result = episode.reset();
  const actions = [];
  while (!episode.ended) {
    const action = planner.act(result.obs);
    actions.push(action);
    result = episode.step(action);
  }
  return { actions, episode_hashes: hashesOf(episode.record()), end_reason: episode.endReason, planner: module.NAME };
}

async function inprocEpisodes({ scenarioId, seed, actions, episodes, warmup }) {
  const stepMs = [], hashes = [];
  for (let index = 0; index < warmup + episodes; index++) {
    const episode = await episodeFor(scenarioId, seed);
    episode.reset();
    const timed = index >= warmup;
    for (const action of actions) {
      if (episode.ended) throw new Error("inproc: the episode ended before the recorded actions did");
      const start = process.hrtime.bigint();
      episode.step(action);
      if (timed) stepMs.push(elapsedMs(start));
    }
    if (!episode.ended) throw new Error("inproc: the episode outlived the recorded actions");
    if (timed) hashes.push(hashesOf(episode.record()));
  }
  return { step_ms: stepMs, episode_hashes: hashes,
    timer: "process.hrtime.bigint() around Episode.step(action) (port/episode.mjs; port/hybrid-episode.mjs on long-corridor/*), " +
      "in process; the planner is not in the " +
      "span (the actions are pre-recorded), unlike M1's L0 step_ms, which includes B-CAP act(obs)" };
}

// A line channel over a server child's stdout: next() resolves { line, bytes, at } with the arrival time taken in the data
// handler, before any promise hop.
function lineChannel(stream) {
  let buffer = Buffer.alloc(0);
  const ready = [], waiters = [];
  stream.on("data", chunk => {
    const at = process.hrtime.bigint();
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    for (let newline = buffer.indexOf(10); newline !== -1; newline = buffer.indexOf(10)) {
      const bytes = buffer.subarray(0, newline);
      buffer = buffer.subarray(newline + 1);
      const item = { line: bytes.toString("utf8"), bytes: bytes.length, at };
      const waiter = waiters.shift();
      if (waiter) waiter(item);
      else ready.push(item);
    }
  });
  return () => ready.length ? Promise.resolve(ready.shift()) : new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`no server reply within ${REPLY_TIMEOUT_MS} ms`)), REPLY_TIMEOUT_MS);
    waiters.push(item => { clearTimeout(timer); done(item); });
  });
}

async function stdioEpisodes({ scenarioId, seed, actions, episodes, warmup }) {
  // The server must not bind any port: it is the stdio server only (port/server.mjs reads stdin, writes stdout).
  const child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "pipe"], env: process.env });
  let stderr = "";
  child.stderr.on("data", chunk => { stderr += chunk; });
  const exited = new Promise(done => child.on("close", code => done(code)));
  const next = lineChannel(child.stdout);
  let id = 0;
  const request = async message => {
    child.stdin.write(`${JSON.stringify({ ...message, id: ++id })}\n`);
    const reply = await next();
    return { ...reply, message: JSON.parse(reply.line) };
  };
  const stepMs = [], obsBytes = [], hashes = [];
  let resetBytes = null;
  try {
    const hello = await request(HELLO);
    if (hello.message.type !== "hello_ok") throw new Error(`stdio: hello failed: ${hello.line}`);
    for (let index = 0; index < warmup + episodes; index++) {
      const timed = index >= warmup;
      const reset = await request({ type: "reset", scenario_id: scenarioId, seed, action_level: "L0" });
      if (reset.message.type !== "observation") throw new Error(`stdio: reset failed: ${reset.line.slice(0, 300)}`);
      if (timed) resetBytes = reset.bytes;
      let tick = reset.message.tick, last = null;
      for (const action of actions) {
        if (last?.terminated || last?.truncated) throw new Error("stdio: the episode ended before the recorded actions did");
        const line = `${JSON.stringify({ type: "step", id: ++id, tick: tick + 1, action })}\n`;
        const start = process.hrtime.bigint();
        child.stdin.write(line);
        const reply = await next();
        const rtt = Number(reply.at - start) / 1e6;
        last = JSON.parse(reply.line);
        if (last.type !== "step_result") throw new Error(`stdio: step failed: ${reply.line.slice(0, 300)}`);
        tick = last.tick;
        if (timed) {
          stepMs.push(rtt);
          obsBytes.push(reply.bytes);
        }
      }
      if (!last?.episode_hashes) throw new Error("stdio: the episode outlived the recorded actions");
      if (timed) hashes.push(last.episode_hashes);
    }
    const close = await request({ type: "close" });
    if (close.message.type !== "close_ok") throw new Error(`stdio: close failed: ${close.line}`);
  } catch (error) {
    child.kill("SIGKILL");
    throw new Error(`${error.message}${stderr ? ` (server stderr: ${stderr.trim().slice(-500)})` : ""}`, { cause: error });
  } finally {
    child.stdin.end();
  }
  const code = await exited;
  if (code !== 0) throw new Error(`stdio: the server exited ${code}: ${stderr.trim().slice(-500)}`);
  return { step_ms: stepMs, obs_bytes: obsBytes, reset_bytes: resetBytes, episode_hashes: hashes,
    timer: "process.hrtime.bigint() from writing the step line to the arrival of the whole step_result line, " +
      "over node port/server.mjs on stdio (request stringify and reply parse outside)" };
}

async function pythonEpisodes({ scenarioId, seed, actions, episodes, warmup }) {
  const dir = mkdtempSync(join(tmpdir(), "junction-av-p2-"));
  try {
    const file = join(dir, "actions.json");
    writeFileSync(file, JSON.stringify(actions));
    const env = { ...process.env, JUNCTION_NODE };
    const child = spawn(PYTHON, ["-I", PYTHON_SCRIPT, "--scenario", scenarioId, "--seed", String(seed), "--actions", file,
      "--episodes", String(episodes), "--warmup", String(warmup)], { stdio: ["ignore", "pipe", "pipe"], env });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    const code = await new Promise(done => child.on("close", done));
    if (code !== 0) throw new Error(`python exited ${code}: ${stderr.trim().split("\n").slice(-5).join(" | ")}`);
    const out = JSON.parse(stdout);
    return { ...out, timer: `time.perf_counter_ns() around JunctionEnv.step(action) (junction_gym, ${out.action_mode} mode); ` +
      "request_ms: around Client.request inside it, so the step span also holds that timer (two perf_counter_ns calls and " +
      "an append, about 1 us)" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// runTransport(transport, { scenarioId, seed, actions, episodes, warmup }) -> { step_ms[], episode_hashes[], ... }.
export async function runTransport(transport, options) {
  const { episodes = EPISODES, warmup = WARMUP } = options;
  const run = { inproc: inprocEpisodes, stdio: stdioEpisodes, python: pythonEpisodes }[transport];
  if (!run) throw new Error(`Unknown transport ${transport}; one of ${TRANSPORTS.join(", ")}`);
  return run({ ...options, episodes, warmup });
}

// How the python transport replays the actions: "idle" when every action is null (B-RULE; junction_gym's discrete IDLE sends
// the empty L0 action), else "continuous" (speed caps only, checkPythonActions).
export function pythonActionMode(actions) {
  if (actions.length > 0 && actions.every(action => action === null)) return "idle";
  checkPythonActions(actions);
  return "continuous";
}

// The python transport replays the recorded actions through JunctionEnv's continuous action, which carries a speed cap only.
export function checkPythonActions(actions) {
  const problems = [];
  actions.forEach((action, index) => {
    if (action === null || typeof action !== "object") problems.push(`step ${index + 1}: ${JSON.stringify(action)}`);
    else if (Object.keys(action).join() !== "max_speed_mps") problems.push(`step ${index + 1}: keys ${Object.keys(action)}`);
    // junction_gym/env.py clips the continuous cap to [0, CONTINUOUS_CAP_MAX_MPS = 40].
    else if (!(action.max_speed_mps >= 0 && action.max_speed_mps <= 40)) problems.push(`step ${index + 1}: cap ${action.max_speed_mps}`);
  });
  if (problems.length) {
    throw new Error(`the python transport needs speed-cap-only B-CAP actions in [0, 40] m/s: ${problems.slice(0, 3).join("; ")}`);
  }
}

async function childRun(values) {
  const actions = JSON.parse(readFileSync(values.actions, "utf8"));
  const options = { scenarioId: values.scenario, seed: Number(values.seed), actions, episodes: Number(values.episodes),
    warmup: Number(values.warmup) };
  const { out, cpu2, sibling_cpu: sibling } = await sampleCpu2(() => runTransport(values.transport, options),
    { children: values.transport !== "inproc" });
  return { ...out, cpu2, ...(sibling && { sibling_cpu: sibling }), rss_peak_mib: process.resourceUsage().maxRSS / 1024 };
}

export function checkSeed(seed, splits) {
  const [testLow, testHigh] = splits.test.seeds, [devLow, devHigh] = splits.dev.seeds;
  if (!Number.isSafeInteger(seed)) throw new Error("--seed must be an integer");
  if (seed >= testLow && seed <= testHigh) throw new Error(`seed ${seed} is in the test split; M3 uses dev seeds only (spec §6.2)`);
  if (seed < devLow || seed > devHigh) throw new Error(`seed ${seed} is outside the dev split ${devLow}..${devHigh}`);
}

async function harness(values) {
  if (process.env.JUNCTION_NATIVE_CORE) {
    throw new Error("M3 is measured in JS mode: run under env -u JUNCTION_NATIVE_CORE (activate.sh sets it)");
  }
  const { buildMeasureRecord, snapshotProvenance, waitForQuietHost } = await import("./record.mjs");
  const { SPLITS } = await import("../suite/index.mjs");
  const out = resolve(values.out);
  const scenarioId = values.scenario, seed = Number(values.seed);
  if (!scenarioId) throw new Error("--scenario is required");
  checkSeed(seed, SPLITS);
  const repeats = Number(values.repeats ?? REPEATS), episodes = Number(values.episodes ?? EPISODES);
  const warmup = Number(values.warmup ?? WARMUP);
  for (const [name, value, min] of [["repeats", repeats, 1], ["episodes", episodes, 1], ["warmup", warmup, 0]]) {
    if (!Number.isSafeInteger(value) || value < min) throw new Error(`--${name} must be an integer >= ${min}`);
  }
  const ledgerPath = resolve(values.ledger ?? DEFAULT_LEDGER);
  const startedAt = new Date();
  const loadStart = loadavg();
  const governor = (() => {
    try {
      return readFileSync(`/sys/devices/system/cpu/cpu${PIN_CPU}/cpufreq/scaling_governor`, "utf8").trim();
    } catch {
      return null;
    }
  })();
  const reference = await recordActions({ scenarioId, seed });
  const pythonMode = pythonActionMode(reference.actions);
  // Waits and discards are booked under the task that runs the harness (--task; Task 8 reruns M3 on long-corridor/10km).
  const task = values.task ?? TASK;
  const parameters = { scenario_id: scenarioId, seed, planner: reference.planner, mode: "js", transports: [...TRANSPORTS],
    repeats, episodes, warmup, pin_cpu: PIN_CPU };
  const measurement = { mode: "js", governor, budget: { task, task_budget_ms: TASK_BUDGET_MS, p2_budget_ms: P2_BUDGET_MS },
    load_series: [], repeats: {}, discarded: {}, waited_ms: 0, discarded_ms: 0,
    reference: { episode_hashes: reference.episode_hashes, end_reason: reference.end_reason, steps: reference.actions.length,
      actions: reference.actions.length ? [...new Set(reference.actions.map(action => JSON.stringify(action)))] : [] },
    sample_basis: `per repeat: ${warmup} untimed warm-up episode(s), then ${episodes} timed episodes pooled (assumed)`,
    python_action_mode: pythonMode === "idle" ? "discrete IDLE (the empty L0 action; B-RULE actions are null)" : "continuous",
    pinning: `each repeat process runs under taskset -c ${PIN_CPU}; the stdio server and the Python process (and its server) ` +
      "inherit the pin, so client and server share one core; their CPU time counts as the repeat's own" };
  const dir = mkdtempSync(join(tmpdir(), "junction-av-p2-"));
  const actionsFile = join(dir, "actions.json");
  writeFileSync(actionsFile, JSON.stringify(reference.actions));
  const cells = {};
  let status = "done", error = null;
  try {
    for (const transport of TRANSPORTS) {
      const childArgs = ["--transport", transport, "--scenario", scenarioId, "--seed", String(seed), "--actions", actionsFile,
        "--episodes", String(episodes), "--warmup", String(warmup)];
      const result = await runPinnedCell({ script: SELF, childArgs, task, cell: `m3/${scenarioId}@${seed}/${transport}`,
        ledgerPath, repeats, measurement, waitForQuietHost, exclusive: true });
      // Per-repeat summaries: the samples become quantiles (nearest rank), the repeat keeps its transport.
      measurement.repeats[transport] = result.runs.map(({ step_ms: samples, obs_bytes: bytes, request_ms: requests, ...rest }) =>
        ({ transport, ...rest, step_ms: percentiles(samples), ...(bytes && { obs_bytes: percentiles(bytes) }),
          ...(requests && { request_ms: percentiles(requests) }) }));
      measurement.discarded[transport] = result.discarded;
      cells[transport] = result;
      if (result.status !== "done") {
        status = result.status;
        error = result.error;
        measurement.blocked = `${transport}: ${result.blocked ?? result.error}`;
        break;
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const metrics = [];
  if (status === "done") {
    const agg = "median of the repeats";
    const runsOf = transport => measurement.repeats[transport];
    const add = (name, unit, values, source) => metrics.push({ name, value: median(values), unit, source: `${agg}; ${source}` });
    const timerOf = transport => cells[transport].runs[0].timer;
    for (const [prefix, transport] of [["inproc_step_ms", "inproc"], ["stdio_rtt_ms", "stdio"], ["python_step_ms", "python"]]) {
      add(`${prefix}_p50`, "ms", runsOf(transport).map(run => run.step_ms.p50), timerOf(transport));
      add(`${prefix}_p95`, "ms", runsOf(transport).map(run => run.step_ms.p95), timerOf(transport));
    }
    add("python_request_ms_p50", "ms", runsOf("python").map(run => run.request_ms.p50),
      "time.perf_counter_ns() around junction_gym Client.request for each step, inside JunctionEnv.step");
    add("python_request_ms_p95", "ms", runsOf("python").map(run => run.request_ms.p95),
      "time.perf_counter_ns() around junction_gym Client.request for each step, inside JunctionEnv.step");
    // Bytes are deterministic (the same episode every repeat); the first repeat's are recorded, and the others are checked.
    const bytes = cells.stdio.runs.map(run => run.obs_bytes);
    if (!bytes.every(list => JSON.stringify(list) === JSON.stringify(bytes[0]))) throw new Error("stdio bytes differ across repeats");
    const stats = percentiles(bytes[0]);
    const mean = bytes[0].reduce((total, value) => total + value, 0) / bytes[0].length;
    const lineNote = "UTF-8 bytes of each step_result line (newline excluded), over the timed episodes of one repeat";
    metrics.push({ name: "obs_bytes_mean", value: mean, unit: "B", source: lineNote });
    metrics.push({ name: "obs_bytes_p95", value: stats.p95, unit: "B", source: `${lineNote}; nearest rank` });
    metrics.push({ name: "obs_bytes_max", value: stats.max, unit: "B", source: lineNote });
    metrics.push({ name: "reset_bytes", value: cells.stdio.runs[0].reset_bytes, unit: "B",
      source: "UTF-8 bytes of the reset observation line, map included (newline excluded)" });
    // All three transports ran the reference episode (same scenario, seed and actions).
    const want = JSON.stringify(reference.episode_hashes);
    measurement.episode_hashes_match = Object.fromEntries(TRANSPORTS.map(transport => [transport,
      cells[transport].runs.every(run => run.episode_hashes.every(hashes => JSON.stringify(hashes) === want))]));
    if (!Object.values(measurement.episode_hashes_match).every(Boolean)) {
      status = "failed";
      error = "episode_hash_mismatch";
      metrics.length = 0;
    }
    measurement.timers = Object.fromEntries(TRANSPORTS.map(transport => [transport, timerOf(transport)]));
    measurement.python = cells.python.runs[0].python ?? null;
    measurement.overhead_note = "stdio_rtt - inproc_step and python_step - inproc_step are differences of medians of " +
      "per-repeat quantiles, not quantiles of per-step differences";
  }
  const provenanceAtRecord = await snapshotProvenance();
  const record = buildMeasureRecord({
    experimentId: "av-port-p2/m3-transport", runId: `m3/${scenarioId}@${seed}/js`, entry: "port/measure/m3-transport.mjs",
    parameters, seed, status, error, startedAt, endedAt: new Date(), metrics,
    measurement: { ...measurement, repeats: TRANSPORTS.flatMap(transport => measurement.repeats[transport] ?? []),
      loadavg_start: loadStart, loadavg_end: loadavg() },
    provenanceAtRecord,
  });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { scenario: { type: "string" }, seed: { type: "string" }, out: { type: "string" },
    repeats: { type: "string" }, episodes: { type: "string" }, warmup: { type: "string" }, ledger: { type: "string" },
    child: { type: "boolean" }, transport: { type: "string" }, actions: { type: "string" }, task: { type: "string" } } });
  try {
    if (values.child) process.stdout.write(`${JSON.stringify(await childRun(values))}\n`);
    else {
      if (!values.out) throw new Error("--out is required");
      const record = await harness(values);
      process.stdout.write(`${record.status}${record.error ? ` ${record.error}` : ""} ${values.out}\n`);
      if (record.status !== "done") process.exitCode = 2;
    }
  } catch (error) {
    process.stderr.write(`${error.stack ?? error.message}\n`);
    process.exitCode = 1;
  }
}
