// AV port P2, Task 1, M1: per-step cost on the corridor load benchmark (plan Task 1; rulings R13, R16, R18).
//
//   node port/measure/m1-step-cost.mjs --corridors 1|4|12 --level L0|L1proxy|syncnoego|noego --out <file>
//     [--ego-tick 300|6000] [--repeats 5] [--span-from <L0 or L1proxy record>] [--compare <noego record>] [--ledger <file>]
//
// Two sets (controller ruling P2-T1a): the warm-up set, ego at tick 300 (plan Task 1 interface), which exits before the tunnel
// closure (ticks 3100-6700), and the congested set, ego at CONGESTED_EGO_TICK: about the last 700 ticks of the closure, then
// the discharge after the reopen, which holds the full-run peak (tick 7030).
//
// syncnoego is a baseline for one source record (ruling P2-T1e): --span-from is required and names an L0 or an L1proxy record;
// its step_ms_*, rtf and peak_agents cover that record's exact span, the full run goes under full_run_*, and the record stores
// ego_cost_quantile_diff_ms_p50/p95/p99 = source step_ms_pX - baseline step_ms_pX (a difference of quantiles).
//
// The parent process is the harness: it waits for a quiet host (waitForQuietHost), runs each repeat in a fresh Node process
// pinned with `taskset -c 2`, discards a repeat when CPU 2 was busy outside that process, and writes one junction-result-v1
// record. The parent never times anything. Mode is native when JUNCTION_NATIVE_CORE is set, JS otherwise.
//
// Levels (plan Task 1 interface):
// - noego: runCorridorLoadBenchmark({ corridors, mode: "closed" }), the counterpart of docs/shared-core.md's Windows row.
// - syncnoego: syncLoadScenario with the ego removed, stepped with stepWithTrafficPolicy and an empty policy.
// - L0: port/episode.mjs Episode driven by B-CAP (port/planners/cap.mjs).
// - L1proxy (R13): the core cost of the ego fed through physics.moving with the poses of the same build's B-RULE run, plus
//   PhysicsWorld.step(0.1) for one free VehicleBody at a 10 ms substep.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const LEVELS = Object.freeze(["L0", "L1proxy", "syncnoego", "noego"]);
export const CORRIDORS = Object.freeze([1, 4, 12]);
// Plan ruling R16 (amended by P2-T1f: the 1- and 5-minute loads must both be <= 4, port/measure/record.mjs hostQuiet): 5
// repeats; at most 3 discards per repeat; CPU 2 busy outside our process above 5% of the repeat's elapsed
// time (assumed in the plan) discards it; 6 h wait budget per measurement task, 12 h for P2.
export const REPEATS = 5;
export const MAX_DISCARDS = 3;
export const INTERFERENCE_SHARE = 0.05;
export const TASK_BUDGET_MS = 6 * 3600_000;
export const P2_BUDGET_MS = 12 * 3600_000;
// The CPU repeats are pinned to. 2 on the controller machine; JUNCTION_PIN_CPU overrides it where CPU 2 does not exist
// (GitHub-hosted runners have CPUs 0-1; docs/ci-github-actions.md).
export const PIN_CPU = (() => {
  const raw = process.env.JUNCTION_PIN_CPU;
  if (raw === undefined || raw === "") return 2;
  if (!/^\d+$/.test(raw)) throw new Error(`JUNCTION_PIN_CPU must be a non-negative integer, got ${JSON.stringify(raw)}`);
  return Number(raw);
})();
// Controller ruling P2-T1a: a congested set with the ego entering after the closure start (closure ticks 3100..6700), with about 1,000 or more
// timed samples and a span peak close to the full-run peak. Chosen by a scratch scan of B-CAP and B-RULE episodes (JS, 1, 4
// and 12 corridors): at tick 6000 the ego spawns at once, waits in the closure queue for about 700 ticks and reaches its goal
// at tick 9263 (B-CAP), 3263 timed samples with a span peak of 77 / 305 / 913 agents against the full-run peaks 76 / 304 / 912
// (tick 7030). Entries at 3200 and 4000 end ego_blocked (180 s without progress in the queue); 5000 reaches its goal but
// waits about 1700 ticks, close to that limit. Assumed: the scan's choice, not a sourced value.
export const CONGESTED_EGO_TICK = 6000;
export const WARMUP_EGO_TICK = 300;
// The set label every record states (P2-T1a): "congested" when the ego enters at or after the closure tick, else "warm-up".
export function phaseOf(egoTick, closeTick) {
  return egoTick >= closeTick ? "congested" : "warm-up";
}
// Linux USER_HZ (getconf CLK_TCK printed 100 on this host): one /proc/stat jiffy is 10 ms.
export const JIFFY_MS = 10;
const MIB = 1024 ** 2;
const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), "../..");
export const DEFAULT_LEDGER = join(ROOT, ".verification/av-p2/wait-ledger.json");
const TASK = "task-1-m1";

// Same percentile rule as research/corridor-load-benchmark.mjs: the ceil(p * n)-th smallest sample (nearest rank).
export function percentiles(samples) {
  const sorted = Float64Array.from(samples).sort();
  const at = p => sorted[Math.ceil(p * sorted.length) - 1];
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted.at(-1), n: sorted.length };
}
const sum = samples => samples.reduce((total, value) => total + value, 0);

// Per-tick samples indexed by world tick - 1 -> the samples of world ticks from_tick..to_tick inclusive.
export function spanSlice(samples, { from_tick: from, to_tick: to }) {
  if (!(Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 1 && to >= from && to <= samples.length)) {
    throw new Error(`span ${from}..${to} is outside ticks 1..${samples.length}`);
  }
  return samples.subarray(from - 1, to);
}

// The share of a span's ticks inside [closeTick, reopenTick) (review M4: the congested span is only partly closed).
export function closedShare({ from_tick: from, to_tick: to }, closeTick, reopenTick) {
  const closed = Math.max(0, Math.min(to, reopenTick - 1) - Math.max(from, closeTick) + 1);
  return closed / (to - from + 1);
}

// CPU 2's SMT sibling, read from sysfs (review M3; "2,18" on this host). Recorded per repeat, not used to discard: R16 names CPU 2.
export function siblingCpu(cpu = PIN_CPU) {
  try {
    const list = readFileSync(`/sys/devices/system/cpu/cpu${cpu}/topology/thread_siblings_list`, "utf8").trim();
    return list.split(/[,-]/).map(Number).find(value => value !== cpu) ?? null;
  } catch {
    return null;
  }
}

// The CPU 2 line of /proc/stat: busy = user + nice + system + irq + softirq + steal (idle and iowait excluded), in jiffies.
export function cpuJiffies(cpu = PIN_CPU) {
  const line = readFileSync("/proc/stat", "utf8").split("\n").find(row => row.startsWith(`cpu${cpu} `));
  const [user, nice, system, idle, iowait, irq, softirq, steal] = line.trim().split(/\s+/).slice(1).map(Number);
  return { busy: user + nice + system + irq + softirq + steal, idle: idle + iowait };
}

// CPU time of this process's waited-for children and their waited-for descendants (/proc/self/stat cutime + cstime), in ms. A
// repeat that runs a server child on the same pinned CPU (M3) counts that child's time as its own, not as outside work.
export function childrenCpuMs() {
  const text = readFileSync("/proc/self/stat", "utf8");
  const fields = text.slice(text.lastIndexOf(")") + 2).trim().split(/\s+/); // fields[0] is field 3 (state)
  return (Number(fields[13]) + Number(fields[14])) * JIFFY_MS;
}

// sampleCpu2(fn, { children }) -> { out, cpu2, sibling_cpu }: CPU 2's /proc/stat line, its SMT sibling's, this process's
// process.cpuUsage() and wall time around `await fn()` (R16's discard rule reads cpu2; outsideShare). With `children`, the
// CPU time of reaped children is added to own_cpu_ms and reported as children_cpu_ms.
export async function sampleCpu2(fn, { children = false } = {}) {
  const sibling = siblingCpu();
  const siblingStart = sibling === null ? null : cpuJiffies(sibling);
  const childStart = children ? childrenCpuMs() : 0;
  const cpuStart = cpuJiffies(), usageStart = process.cpuUsage(), wallStart = performance.now();
  const out = await fn();
  const elapsedMs = performance.now() - wallStart;
  const usage = process.cpuUsage(usageStart), cpuEnd = cpuJiffies();
  const childMs = children ? childrenCpuMs() - childStart : 0;
  const cpu2 = { busy_jiffies: cpuEnd.busy - cpuStart.busy, idle_jiffies: cpuEnd.idle - cpuStart.idle,
    own_cpu_ms: (usage.user + usage.system) / 1000 + childMs, elapsed_ms: elapsedMs,
    ...(children && { children_cpu_ms: childMs }) };
  let siblingCpuRow = null;
  if (sibling !== null) {
    const busy = cpuJiffies(sibling).busy - siblingStart.busy;
    siblingCpuRow = { cpu: sibling, busy_jiffies: busy, busy_share: busy * JIFFY_MS / elapsedMs };
  }
  return { out, cpu2, sibling_cpu: siblingCpuRow };
}

// ---- child: one timed repeat ---------------------------------------------------------------------------------------------

async function childRun(options) {
  // CPU 2 is sampled around the whole repeat (module loading, scenario build, reset and the timed loop) with no child process
  // inside, so that the jiffy count covers an interval long enough to compare with process.cpuUsage().
  const { out, cpu2, sibling_cpu: sibling } = await sampleCpu2(() => childLevel(options));
  out.cpu2 = cpu2;
  if (sibling !== null) out.sibling_cpu = sibling;
  return out;
}

async function childLevel({ corridors, level, poses, span, egoTick }) {
  const { runCorridorLoadBenchmark } = await import("../../research/corridor-load-benchmark.mjs");
  const { CorridorWorld } = await import("../../research/corridor-world.mjs");
  const { syncLoadScenario, withoutEgo } = await import("./load-scenario.mjs");
  const { Episode } = await import("../episode.mjs");
  const cap = await import("../planners/cap.mjs");
  const { PhysicsWorld } = await import("../../physics/world.js");

  let out;
  if (level === "noego") {
    const result = runCorridorLoadBenchmark({ corridors, mode: "closed" });
    const { step_ms: step, core_simulated_to_wall_ratio: rtf, core_ms: coreMs, memory } = result.performance;
    out = { step_ms: { p50: step.p50, p95: step.p95, p99: step.p99, max: step.max, n: result.traffic.steps }, rtf,
      timed_ms: coreMs, peak_agents: result.traffic.peak_active,
      span: { from_tick: 1, to_tick: result.traffic.steps, samples: result.traffic.steps },
      traffic: { completed: sum(Object.values(result.traffic.completed_by_type)),
        requested: sum(Object.values(result.traffic.requested_by_type)), peak_active: result.traffic.peak_active,
        final_active: result.traffic.final_active, final_pending: result.traffic.final_pending },
      benchmark_rss_sampled_peak_mib: memory.rss_peak_mib,
      timer: "research/corridor-load-benchmark.mjs: CorridorWorld.step() per tick" };
  } else if (level === "syncnoego") {
    const { build } = syncLoadScenario({ corridors, egoTick });
    const nb = withoutEgo(build);
    const world = new CorridorWorld();
    world.reset(structuredClone(nb.scenario));
    const duration = nb.limits.durationTicks;
    if (!span) throw new Error("syncnoego needs the source record's span");
    const times = new Float64Array(duration), agents = new Float64Array(duration);
    const policy = () => [];
    let completed = 0, requested = 0, frame;
    for (let tick = 1; tick <= duration; tick++) {
      const input = nb.schedule.get(tick) ?? { target_tick: tick };
      const before = performance.now();
      ({ frame } = world.stepWithTrafficPolicy(input, policy));
      times[tick - 1] = performance.now() - before;
      agents[tick - 1] = frame.observation.agents.length;
      completed += frame.boundary.exited.length;
      requested += frame.boundary.requested.length;
    }
    if (!(frame.done && frame.observation.tick === duration)) throw new Error(`syncnoego ended at tick ${frame.observation.tick}`);
    const spanTimes = spanSlice(times, span), spanAgents = spanSlice(agents, span);
    const timed = sum(spanTimes), fullTimed = sum(times);
    const fullPeak = Math.max(...agents);
    // Every headline number covers the source record's span only (review I2); the whole run is under full_run.
    out = { step_ms: percentiles(spanTimes), rtf: spanTimes.length * 0.1 * 1000 / timed, timed_ms: timed,
      peak_agents: Math.max(...spanAgents), span: { from_tick: span.from_tick, to_tick: span.to_tick, samples: spanTimes.length },
      full_run: { step_ms: percentiles(times), rtf: duration * 0.1 * 1000 / fullTimed, timed_ms: fullTimed, peak_agents: fullPeak,
        span: { from_tick: 1, to_tick: duration, samples: duration },
        traffic: { completed, requested, peak_active: fullPeak, final_active: frame.observation.agents.length } },
      timer: "CorridorWorld.stepWithTrafficPolicy(scheduled input, empty policy) per tick; all 12,000 ticks are stepped and " +
        "timed, and the headline statistics take the source record's span" };
  } else if (level === "L0") {
    const { build } = syncLoadScenario({ corridors, egoTick });
    const episode = new Episode({ build });
    const planner = cap.createPlanner();
    const resetStart = performance.now();
    let result = episode.reset();
    const resetMs = performance.now() - resetStart;
    const fromTick = episode.worldTick + 1;
    const times = [];
    while (!episode.ended) {
      const before = performance.now();
      result = episode.step(planner.act(result.obs));
      times.push(performance.now() - before);
    }
    const frames = episode.frames();
    // Over the timed span only (the reset frames before it are rule-controlled and untimed).
    const peak = Math.max(...frames.slice(fromTick - 1).map(f => f.observation.agents.length));
    const timed = sum(times);
    out = { step_ms: percentiles(times), rtf: times.length * 0.1 * 1000 / timed, timed_ms: timed, peak_agents: peak,
      span: { from_tick: fromTick, to_tick: episode.worldTick, samples: times.length }, reset_ms: resetMs,
      reset_world_ticks: fromTick - 1, end_reason: episode.endReason, end_detail: result.end_detail,
      record: episode.record(),
      timer: "B-CAP act(obs) plus Episode.step(action) per tick: the policy peek, the step, observation build and frame hashing" };
    delete out.record.actions;
  } else if (level === "L1proxy") {
    const recorded = JSON.parse(readFileSync(poses, "utf8"));
    const { build } = syncLoadScenario({ corridors, egoTick });
    const world = new CorridorWorld();
    world.reset(structuredClone(build.scenario));
    const policy = () => [];
    const input = tick => structuredClone(build.schedule.get(tick) ?? { target_tick: tick });
    let frame;
    for (let tick = 1; tick <= recorded.spawn_tick; tick++) ({ frame } = world.stepWithTrafficPolicy(input(tick), policy));
    const spawned = frame.observation.agents.find(agent => agent.id === build.ego.id);
    if (!spawned) throw new Error(`L1proxy: the ego is not in the observation at its B-RULE spawn tick ${recorded.spawn_tick}`);
    // Inputs are built before the timed loop: the feed is the scheduled input plus one physics.moving pose per tick.
    const inputs = recorded.poses.map(([tick, pose]) => ({ ...input(tick), physics: { moving: [{ agent_id: build.ego.id, ...pose }] } }));
    const physics = new PhysicsWorld({ substep: 0.01 });
    const [x, y, z] = spawned.position_m;
    physics.add(build.ego.id, { type: "car", x, y, z, yaw: spawned.yaw_rad, speed: Math.hypot(...spawned.velocity_mps) });
    const core = new Float64Array(inputs.length), body = new Float64Array(inputs.length);
    let peak = 0;
    for (let index = 0; index < inputs.length; index++) {
      const tick = inputs[index].target_tick;
      let before = performance.now();
      try {
        ({ frame } = world.stepWithTrafficPolicy(inputs[index], policy));
      } catch (error) {
        throw new Error(`L1proxy: the core rejected world tick ${tick}: ${error.message}`, { cause: error });
      }
      core[index] = performance.now() - before;
      before = performance.now();
      physics.step(0.1);
      body[index] = performance.now() - before;
      peak = Math.max(peak, frame.observation.agents.length);
    }
    const timed = sum(core) + sum(body);
    out = { step_ms: percentiles(core), physics_ms: percentiles(body), rtf: inputs.length * 0.1 * 1000 / timed,
      rtf_core_only: inputs.length * 0.1 * 1000 / sum(core), timed_ms: timed, core_ms: sum(core), physics_total_ms: sum(body),
      peak_agents: peak, span: { from_tick: recorded.spawn_tick + 1, to_tick: recorded.last_tick, samples: inputs.length },
      timer: "step_ms: CorridorWorld.stepWithTrafficPolicy(scheduled input + physics.moving ego pose, empty policy); " +
        "physics_ms: PhysicsWorld.step(0.1) for one free car at a 10 ms substep; rtf over both" };
  } else throw new Error(`Unknown level ${level}`);
  out.rss_peak_mib = process.resourceUsage().maxRSS * 1024 / MIB;
  return out;
}

// ---- parent: B-RULE poses for L1proxy, untimed --------------------------------------------------------------------------

export async function recordRulePoses(corridors, file, egoTick = WARMUP_EGO_TICK) {
  const { syncLoadScenario } = await import("./load-scenario.mjs");
  const { Episode } = await import("../episode.mjs");
  const rule = await import("../planners/rule.mjs");
  const { build } = syncLoadScenario({ corridors, egoTick });
  const episode = new Episode({ build });
  const planner = rule.createPlanner();
  let result = episode.reset();
  while (!episode.ended) result = episode.step(planner.act(result.obs));
  const frames = episode.frames();
  let spawnTick = null;
  const poses = [];
  frames.forEach((frame, index) => {
    const tick = index + 1;
    const ego = frame.observation.agents.find(agent => agent.id === build.ego.id);
    if (!ego) return;
    if (spawnTick === null) {
      spawnTick = tick;
      return;
    }
    poses.push([tick, { position_m: [...ego.position_m], yaw_rad: ego.yaw_rad, velocity_mps: [...ego.velocity_mps] }]);
  });
  if (spawnTick === null || !poses.length) throw new Error(`B-RULE run: the ego never had a frame after spawning (${episode.endReason})`);
  // The measured span ends at the ego's last B-RULE frame, before it exits (plan Task 1 Step 4).
  for (let index = 1; index < poses.length; index++) {
    if (poses[index][0] !== poses[index - 1][0] + 1) throw new Error(`B-RULE run: the ego's frames have a gap at tick ${poses[index][0]}`);
  }
  writeFileSync(file, JSON.stringify({ spawn_tick: spawnTick, last_tick: poses.at(-1)[0], end_reason: episode.endReason, poses }));
  return { spawn_tick: spawnTick, last_tick: poses.at(-1)[0], end_reason: episode.endReason, frames: frames.length };
}

// ---- parent: wait ledger -------------------------------------------------------------------------------------------------

export function readLedger(path) {
  if (!existsSync(path)) return { entries: [] };
  return JSON.parse(readFileSync(path, "utf8"));
}
export function spent(ledger, task) {
  const rows = task ? ledger.entries.filter(row => row.task === task) : ledger.entries;
  return sum(rows.map(row => row.waited_ms + row.discarded_ms));
}
export function appendLedger(path, row) {
  const ledger = readLedger(path);
  ledger.entries.push(row);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`);
}

// ---- parent: the exclusive guard (controller ruling P2-T2g) ---------------------------------------------------------------
// No other `node --test` or perf process may run for the whole of a timed run, checked per repeat: before each attempt the
// harness waits until none runs, and during each repeat it polls the process table; a repeat that saw one is discarded and
// rerun (its wall time is charged like any discard). Guarded commands: a node process with the --test flag, the perf tool,
// and the other measurement harnesses (port/measure/*.mjs, port/bench.mjs, research/corridor-load-benchmark.mjs). Long-lived
// node services and the agents' CLIs are not guarded. The harness's own process tree and its ancestors are never foreign.
const MEASURE_SCRIPT = /(^|\/)(port\/measure\/[^/]+\.mjs|port\/bench\.mjs|research\/corridor-load-benchmark\.mjs)$/;
export const EXCLUSIVE_RETRY_MS = 60_000;
export const EXCLUSIVE_POLL_MS = 2_000;
export const EXCLUSIVE_RULE = "P2-T2g exclusive guard: no other node --test, perf or measurement-harness process (port/measure/*.mjs, " +
  "port/bench.mjs, research/corridor-load-benchmark.mjs) outside this harness's process tree, checked before each attempt " +
  `(waiting in ${EXCLUSIVE_RETRY_MS / 1000} s retries) and every ${EXCLUSIVE_POLL_MS / 1000} s during it; a repeat that saw one is ` +
  "discarded and rerun";

export function isGuardedCommand(argv) {
  if (!Array.isArray(argv) || argv.length === 0) return false;
  const exe = basename(String(argv[0]));
  if (exe === "perf") return true;
  if (!/^node(js)?$/.test(exe)) return false;
  const rest = argv.slice(1).map(String);
  return rest.includes("--test") || rest.some(arg => MEASURE_SCRIPT.test(arg));
}

// The process table as [{ pid, ppid, argv }]; processes that exit while it is read are skipped.
export function listProcesses(procRoot = "/proc") {
  const rows = [];
  for (const name of readdirSync(procRoot)) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const argv = readFileSync(`${procRoot}/${name}/cmdline`, "utf8").split("\0").filter(arg => arg.length > 0);
      const stat = readFileSync(`${procRoot}/${name}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      rows.push({ pid: Number(name), ppid, argv });
    } catch {
      // gone, or not readable
    }
  }
  return rows;
}

// Guarded processes outside selfPid's tree (selfPid, its descendants and its ancestors) -> [{ pid, args }].
export function foreignMeasureProcesses({ selfPid = process.pid, list = listProcesses } = {}) {
  const table = list();
  const parent = new Map(table.map(row => [row.pid, row.ppid]));
  const ancestors = new Set();
  for (let pid = selfPid; pid > 1 && !ancestors.has(pid); pid = parent.get(pid) ?? 0) ancestors.add(pid);
  const ours = pid => {
    const seen = new Set();
    for (let at = pid; at > 1 && !seen.has(at); at = parent.get(at) ?? 0) {
      if (at === selfPid) return true;
      seen.add(at);
    }
    return ancestors.has(pid);
  };
  return table.filter(row => isGuardedCommand(row.argv) && !ours(row.pid))
    .map(row => ({ pid: row.pid, args: row.argv.join(" ").slice(0, 200) }));
}

const pause = ms => new Promise(done => setTimeout(done, ms));

// waitForQuietHost (R16 load gate), then the exclusive guard: while a foreign process runs, wait retryMs and check again,
// within remainingMs. -> { quiet, foreignWaitMs }.
export async function waitQuietAndExclusive({ remainingMs, waitForQuietHost, onCheck = () => {}, foreign = () => foreignMeasureProcesses(),
  sleep = pause, retryMs = EXCLUSIVE_RETRY_MS, onForeign = () => {} }) {
  let foreignWaitMs = 0;
  for (;;) {
    const quiet = await waitForQuietHost({ maxWaitMs: Math.max(0, remainingMs - foreignWaitMs), onCheck });
    if (!quiet) return { quiet: false, foreignWaitMs };
    const seen = foreign();
    if (seen.length === 0) return { quiet: true, foreignWaitMs };
    onForeign(seen);
    if (foreignWaitMs + retryMs > remainingMs) return { quiet: false, foreignWaitMs };
    await sleep(retryMs);
    foreignWaitMs += retryMs;
  }
}

// One repeat process: `taskset -c PIN_CPU node [nodeArgs] <script> --child ...args`, all output captured.
export function runChild(args, { script = SELF, env = process.env, nodeArgs = [] } = {}) {
  return new Promise(done => {
    const child = spawn("taskset", ["-c", String(PIN_CPU), process.execPath, ...nodeArgs, script, "--child", ...args],
      { stdio: ["ignore", "pipe", "pipe"], env });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.on("close", code => done({ code, stdout, stderr, pid: child.pid }));
  });
}

export const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

// R16's busy-outside measure for one repeat: CPU 2 busy jiffies x 10 ms minus the repeat process's own CPU time, as a share
// of the repeat's elapsed time.
export function outsideShare(cpu2) {
  return (cpu2.busy_jiffies * JIFFY_MS - cpu2.own_cpu_ms) / cpu2.elapsed_ms;
}

// The R16 repeat loop, with every side effect injected (review M2):
// - remainingMs(): the wait budget left (task and P2), from the ledger;
// - wait(remainingMs, repeat) -> { quiet, waitedMs, loads }: waitForQuietHost within that budget, and the loads it accepted;
// - run(repeat, loads) -> { ok: true, run, wallMs } | { ok: false, error }: one repeat process started at those loads;
// - charge({ repeat, waited_ms, discarded_ms }): books time against the budget.
// A spent budget fails the cell as host_busy without waiting or running (review M1). A repeat whose CPU 2 outside share is above
// INTERFERENCE_SHARE is discarded and its wall time charged; the MAX_DISCARDS-th discard of one repeat fails the cell as
// host_busy (reading accepted under P2-T1c).
export async function runRepeats({ repeats, remainingMs, wait, run, charge = () => {} }) {
  const runs = [], discarded = [];
  const fail = (error, blocked) => ({ status: "failed", error, blocked, runs, discarded });
  for (let repeat = 1; repeat <= repeats; repeat++) {
    let discards = 0;
    for (;;) {
      const remaining = remainingMs();
      if (remaining <= 0) return fail("host_busy", `repeat ${repeat}: the wait budget is spent`);
      const { quiet, waitedMs, loads = null } = await wait(remaining, repeat);
      charge({ repeat, waited_ms: waitedMs, discarded_ms: 0 });
      if (!quiet) return fail("host_busy", `repeat ${repeat}: the wait budget ran out while the host was busy`);
      const result = await run(repeat, loads);
      if (!result.ok) return fail(result.error, null);
      // P2-T2g: a repeat during which a foreign measurement process ran is discarded and rerun after a fresh wait. It does not
      // count towards MAX_DISCARDS (the exclusive wait holds until the process is gone); the wall time is charged.
      if (result.run.foreign_processes?.length) {
        discarded.push({ repeat, reason: "foreign_process", foreign_processes: result.run.foreign_processes, wall_ms: result.wallMs });
        charge({ repeat, waited_ms: 0, discarded_ms: result.wallMs });
        continue;
      }
      const share = outsideShare(result.run.cpu2);
      result.run.cpu2.outside_ms = share * result.run.cpu2.elapsed_ms;
      result.run.cpu2.outside_share = share;
      if (share > INTERFERENCE_SHARE) {
        discards++;
        discarded.push({ repeat, reason: "cpu2_busy", discard: discards, cpu2: result.run.cpu2, sibling_cpu: result.run.sibling_cpu ?? null,
          wall_ms: result.wallMs });
        charge({ repeat, waited_ms: 0, discarded_ms: result.wallMs });
        if (discards >= MAX_DISCARDS) return fail("host_busy", `repeat ${repeat}: CPU 2 busy outside the run ${discards} times`);
        continue;
      }
      runs.push(result.run);
      break;
    }
  }
  return { status: "done", error: null, blocked: null, runs, discarded };
}

// The R16 cell loop shared by the P2 harnesses: runRepeats over pinned repeat processes of `script`, waiting before every
// attempt (waitForQuietHost, within the task and P2 budgets left in the ledger), booking waits and discards in the ledger
// under `task`, and recording the load series and the start loads of each repeat (P2-T1f) in `measurement`
// (load_series, waited_ms, discarded_ms). Each repeat's stdout is one JSON object with a cpu2 block (sampleCpu2).
// With `exclusive` (ruling P2-T2g) each attempt also waits out foreign measurement processes, and the repeat is polled for them
// (measurement.exclusive_series lists what was seen); `nodeArgs` go before the script (M4's rss mode: --expose-gc).
export async function runPinnedCell({ script, childArgs, task, cell, ledgerPath, repeats, measurement, waitForQuietHost,
  env = process.env, exclusive = false, nodeArgs = [] }) {
  if (exclusive) {
    measurement.exclusive_guard = EXCLUSIVE_RULE;
    measurement.exclusive_series ??= [];
  }
  return runRepeats({
    repeats,
    remainingMs: () => {
      const ledger = readLedger(ledgerPath);
      return Math.min(TASK_BUDGET_MS - spent(ledger, task), P2_BUDGET_MS - spent(ledger));
    },
    wait: async (remaining, repeat) => {
      const waitStart = Date.now();
      let loads = null;
      const onCheck = check => {
        loads = check.loads;
        measurement.load_series.push({ at: new Date().toISOString(), load: check.load, load5: check.load5, repeat,
          ...(cell && { cell }) });
      };
      const quiet = exclusive
        ? (await waitQuietAndExclusive({ remainingMs: remaining, waitForQuietHost, onCheck,
          onForeign: seen => measurement.exclusive_series.push({ at: new Date().toISOString(), repeat, ...(cell && { cell }),
            phase: "before", processes: seen }) })).quiet
        : await waitForQuietHost({ maxWaitMs: remaining, onCheck });
      return { quiet, waitedMs: Date.now() - waitStart, loads };
    },
    run: async (repeat, loads) => {
      // Both the 1- and the 5-minute load the repeat starts at are recorded (P2-T1f); record.mjs refuses a record whose kept
      // repeat broke the rule.
      const repeatLoad = loads ?? loadavg();
      const childStart = Date.now();
      const seen = new Map();
      let checks = 0;
      const poll = () => {
        checks++;
        for (const row of foreignMeasureProcesses()) seen.set(row.pid, row);
      };
      const timer = exclusive ? setInterval(poll, EXCLUSIVE_POLL_MS) : null;
      let child;
      try {
        child = await runChild(childArgs, { script, env, nodeArgs });
      } finally {
        if (timer) {
          clearInterval(timer);
          poll();
        }
      }
      const wallMs = Date.now() - childStart;
      if (child.code !== 0) return { ok: false, error: `child exited ${child.code}: ${child.stderr.trim().split("\n").slice(-5).join(" | ")}` };
      const run = JSON.parse(child.stdout);
      Object.assign(run, { loadavg: repeatLoad, loadavg_at_start: repeatLoad, load_1min_at_start: repeatLoad[0],
        load_5min_at_start: repeatLoad[1], repeat, child_wall_ms: wallMs,
        ...(exclusive && { exclusive_checks: checks, foreign_processes: [...seen.values()] }) });
      if (exclusive && seen.size) {
        measurement.exclusive_series.push({ at: new Date().toISOString(), repeat, ...(cell && { cell }), phase: "during",
          processes: [...seen.values()] });
      }
      return { ok: true, run, wallMs };
    },
    charge: row => {
      measurement.waited_ms += row.waited_ms;
      measurement.discarded_ms += row.discarded_ms;
      appendLedger(ledgerPath, { task, cell, ...row, at: new Date().toISOString() });
    },
  });
}

const QUANTILE_NOTE = "a difference of quantiles (the source record's median-of-repeats step_ms_pX minus this baseline's), " +
  "not a quantile of per-tick differences";

// The source record a syncnoego baseline is taken for (review I3, ruling P2-T1e): an L0 or L1proxy record of the same corridor
// count, mode and ego tick, finished, from the same code (review M10).
export function checkSpanSource(source, { corridors, mode, egoTick, sourceSha256, file }) {
  const m = source?.measurement;
  const problems = [];
  if (!m || !["L0", "L1proxy"].includes(m.level)) problems.push("it is not an L0 or L1proxy record");
  else {
    if (source.status !== "done") problems.push(`its status is ${source.status}`);
    if (m.mode !== mode) problems.push(`its mode is ${m.mode}, not ${mode}`);
    if (m.corridors !== corridors) problems.push(`it has ${m.corridors} corridors, not ${corridors}`);
    if (source.parameters?.ego_tick !== egoTick) problems.push(`its ego tick is ${source.parameters?.ego_tick}, not ${egoTick}`);
    if (source.provenance?.source_sha256 !== sourceSha256) problems.push("it was measured on other code (source_sha256 differs)");
    if (!m.span) problems.push("it has no span");
  }
  // Review N1: the source's step_ms quantiles are taken here, from the record as checked at harness start, so the ego-cost
  // difference written at the end never re-reads a file that may have changed during hours of waiting.
  const stepMs = {};
  for (const p of ["p50", "p95", "p99"]) {
    const value = source?.metrics?.find?.(metric => metric?.name === `step_ms_${p}`)?.value;
    if (typeof value === "number" && Number.isFinite(value)) stepMs[p] = value;
    else problems.push(`it has no finite step_ms_${p} metric`);
  }
  if (problems.length) throw new Error(`--span-from ${file}: ${problems.join("; ")}`);
  return { level: m.level, span: { ...m.span }, run_id: source.run_id, step_ms: stepMs };
}

async function harness(values) {
  const { buildMeasureRecord, snapshotProvenance, PROVENANCE_AT_START, waitForQuietHost } = await import("./record.mjs");
  const corridors = Number(values.corridors), level = values.level, out = resolve(values.out);
  if (!CORRIDORS.includes(corridors)) throw new Error(`--corridors must be one of ${CORRIDORS.join(", ")}`);
  if (!LEVELS.includes(level)) throw new Error(`--level must be one of ${LEVELS.join(", ")}`);
  const repeats = Number(values.repeats ?? REPEATS);
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new Error("--repeats must be a positive integer");
  const mode = process.env.JUNCTION_NATIVE_CORE ? "native" : "js";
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
  const egoTick = Number(values["ego-tick"] ?? WARMUP_EGO_TICK);
  if (![WARMUP_EGO_TICK, CONGESTED_EGO_TICK].includes(egoTick)) {
    throw new Error(`--ego-tick must be ${WARMUP_EGO_TICK} (warm-up set) or ${CONGESTED_EGO_TICK} (congested set)`);
  }
  if (level === "noego" && egoTick !== WARMUP_EGO_TICK) throw new Error("noego has no ego; it takes no --ego-tick");
  if (level === "syncnoego" && !values["span-from"]) {
    throw new Error("syncnoego needs --span-from <L0 or L1proxy record>: its metrics cover that record's span (review I2)");
  }
  if (level !== "syncnoego" && values["span-from"]) throw new Error("--span-from is for syncnoego only");
  const { createCorridorLoadScenario } = await import("../../research/corridor-load-benchmark.mjs");
  const { close_tick: closeTick, reopen_tick: reopenTick } =
    createCorridorLoadScenario({ corridors, mode: "closed" }).manifest.closed_loop.experiment;
  let spanSource = null;
  if (level === "syncnoego") {
    spanSource = checkSpanSource(JSON.parse(readFileSync(values["span-from"], "utf8")),
      { corridors, mode, egoTick, sourceSha256: PROVENANCE_AT_START.source_sha256, file: values["span-from"] });
  }
  const phase = level === "noego" ? "no ego (full run)" : phaseOf(egoTick, closeTick);
  const parameters = { corridors, level, mode, load_mode: "closed", ...(level !== "noego" && { ego_tick: egoTick }),
    ...(spanSource && { span_of: spanSource.level }), repeats, pin_cpu: PIN_CPU };
  const measurement = { level, mode, corridors, phase, governor,
    budget: { task: TASK, task_budget_ms: TASK_BUDGET_MS, p2_budget_ms: P2_BUDGET_MS },
    load_series: [], repeats: [], discarded: [], waited_ms: 0, discarded_ms: 0 };
  if (level !== "noego") {
    const { syncLoadScenario, withoutEgo } = await import("./load-scenario.mjs");
    const { build } = syncLoadScenario({ corridors, egoTick });
    const egoRow = build.schedule.get(build.ego.entryTick).arrivals.find(row => row.id === build.ego.id);
    measurement.scenario = { scenario_sha256: level === "syncnoego" ? withoutEgo(build).scenarioSha256 : build.scenarioSha256,
      ego: { ...build.ego, arrival: egoRow },
      ego_basis: `corridor 0's first arrival's lanes at tick ${egoTick} (plan Task 1 interface; P2-T1a for 6000); ` +
        "desired_mps mirrors that arrival (assumed, P1 `like` rule); entry front = car length",
      ...(level === "syncnoego" && { ego_removed: true }) };
  }
  if (spanSource) {
    measurement.span_source = { ...spanSource, file: values["span-from"] };
    measurement.phase_scope = "step_ms_*, rtf and peak_agents cover measurement.span (the source record's span) only; " +
      "full_run_* and measurement.full_run cover ticks 1..12000";
  }
  const childArgs = ["--corridors", String(corridors), "--level", level, "--ego-tick", String(egoTick)];
  let tmp = null;
  if (level === "L1proxy") {
    tmp = mkdtempSync(join(tmpdir(), "junction-av-p2-"));
    const file = join(tmp, "poses.json");
    measurement.rule_run = await recordRulePoses(corridors, file, egoTick);
    childArgs.push("--poses", file);
  }
  if (spanSource) childArgs.push("--span", `${spanSource.span.from_tick}:${spanSource.span.to_tick}`);
  const cell = `${corridors}/${level}/${mode}`;
  let result;
  try {
    result = await runPinnedCell({ script: SELF, childArgs, task: TASK, cell, ledgerPath, repeats, measurement,
      waitForQuietHost });
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
  const { status, error, runs } = result;
  measurement.repeats = runs;
  measurement.discarded = result.discarded;
  if (result.blocked) measurement.blocked = result.blocked;
  const metrics = [];
  if (status === "done") {
    const agg = "median of the repeats";
    const add = (name, unit, pick, source) => metrics.push({ name, value: median(runs.map(pick)), unit, source: `${agg}; ${source}` });
    const scope = spanSource ? `; world ticks ${spanSource.span.from_tick}..${spanSource.span.to_tick}, the span of the ` +
      `${spanSource.level} record` : "";
    add("step_ms_p50", "ms", r => r.step_ms.p50, runs[0].timer + scope);
    add("step_ms_p95", "ms", r => r.step_ms.p95, runs[0].timer + scope);
    add("step_ms_p99", "ms", r => r.step_ms.p99, runs[0].timer + scope);
    add("rtf", null, r => r.rtf, `simulated time of the timed span / timed wall time${scope}`);
    add("rss_peak_mib", "MiB", r => r.rss_peak_mib, "process.resourceUsage().maxRSS of the repeat process");
    add("peak_agents", "agents", r => r.peak_agents, `largest observation.agents length over the timed span${scope}`);
    if (level === "L1proxy") {
      add("physics_ms_p50", "ms", r => r.physics_ms.p50, "PhysicsWorld.step(0.1), one free VehicleBody, 10 ms substep");
      add("physics_ms_p95", "ms", r => r.physics_ms.p95, "PhysicsWorld.step(0.1), one free VehicleBody, 10 ms substep");
    }
    if (spanSource) {
      const full = "syncnoego over all 12,000 ticks";
      add("full_run_step_ms_p50", "ms", r => r.full_run.step_ms.p50, full);
      add("full_run_step_ms_p95", "ms", r => r.full_run.step_ms.p95, full);
      add("full_run_step_ms_p99", "ms", r => r.full_run.step_ms.p99, full);
      add("full_run_rtf", null, r => r.full_run.rtf, full);
      add("full_run_peak_agents", "agents", r => r.full_run.peak_agents, full);
      for (const p of ["p50", "p95", "p99"]) {
        const theirs = spanSource.step_ms[p];
        const ours = metrics.find(metric => metric.name === `step_ms_${p}`).value;
        metrics.push({ name: `ego_cost_quantile_diff_ms_${p}`, value: theirs - ours, unit: "ms",
          source: `${spanSource.level} (${spanSource.run_id}) step_ms_${p} minus this baseline's step_ms_${p} over the same ` +
            `ticks; ${QUANTILE_NOTE}` });
      }
      measurement.ego_cost_note = `ego_cost_quantile_diff_ms_* are ${QUANTILE_NOTE}. For an L0 source they include the ` +
        "Episode wrapper (policy peek, observation, frame hashing); for an L1proxy source they are the core step only.";
      measurement.full_run = { span: runs[0].full_run.span, traffic: runs[0].full_run.traffic };
    }
    measurement.span = runs[0].span;
    measurement.timer = runs[0].timer;
    if (runs[0].traffic) measurement.traffic = runs[0].traffic;
    if (level === "L0") Object.assign(measurement, { end_reason: runs[0].end_reason, end_detail: runs[0].end_detail,
      episode_hashes: runs.map(r => r.record) });
    if (level === "L1proxy") measurement.l1_proxy = { label: "l1_proxy", components: ["core: physics.moving feed", "PhysicsWorld.step(0.1)"] };
    if (values.compare) {
      const noego = JSON.parse(readFileSync(values.compare, "utf8"));
      measurement.noego_comparison = { source: values.compare, traffic: noego.measurement?.traffic ?? null,
        note: "full-run counts (measurement.full_run.traffic here); not asserted equal: boundary arrivals and scenario " +
          "arrivals may admit differently (plan Task 1 Step 2)" };
    }
  }
  if (level !== "noego") {
    const span = measurement.span ?? null;
    measurement.phase_basis = `ego entry tick ${egoTick}; tunnel closure ticks ${closeTick}..${reopenTick - 1}` +
      (span ? `; span ${span.from_tick}..${span.to_tick}, ${(100 * closedShare(span, closeTick, reopenTick)).toFixed(0)}% ` +
        `of it closed${phase === "congested" ? ", the rest the discharge after the reopen" : ""}` : "") +
      " (controller ruling P2-T1a)";
  } else measurement.phase_basis = "noego times all 12,000 ticks";
  if (runs.length > 1 && level === "L0") {
    const hashes = new Set(runs.map(r => r.record.frames_sha256));
    measurement.frames_identical_across_repeats = hashes.size === 1;
  }
  const provenanceAtRecord = await snapshotProvenance();
  const record = buildMeasureRecord({
    experimentId: "av-port-p2/m1-step-cost",
    runId: `m1/${corridors}/${level}/${mode}${level === "noego" ? "" : `/ego-${egoTick}`}${spanSource ? `/span-of-${spanSource.level}` : ""}`,
    entry: "port/measure/m1-step-cost.mjs", parameters, seed: null, status, error, startedAt, endedAt: new Date(), metrics,
    measurement: { ...measurement, loadavg_start: loadStart, loadavg_end: loadavg() }, provenanceAtRecord,
  });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { corridors: { type: "string" }, level: { type: "string" }, out: { type: "string" },
    repeats: { type: "string" }, "span-from": { type: "string" }, compare: { type: "string" }, ledger: { type: "string" },
    child: { type: "boolean" }, poses: { type: "string" }, span: { type: "string" }, "ego-tick": { type: "string" } } });
  try {
    if (values.child) {
      const span = values.span ? (([from, to]) => ({ from_tick: from, to_tick: to }))(values.span.split(":").map(Number)) : null;
      const result = await childRun({ corridors: Number(values.corridors), level: values.level, poses: values.poses, span,
        egoTick: Number(values["ego-tick"] ?? WARMUP_EGO_TICK) });
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else {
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
