// Ankeng scoring line on the C++ core (v0.9 Task 6). The same Ankeng capacity scenario that the JS CorridorWorld runs
// (research/vd-conditional-trial.mjs, variant "capacity-fixed-14", the "同需求基準" Junction fixed-protection column of
// docs/engine-field-validation-results.md) is written as a package directory, run by `junction_core_cli`, and its protocol-1
// frames feed the same virtual-detector observer (research/sim-vd.mjs). The scoring is the existing definition: per station
// and minute, flow WAPE = sum|sim - field| / sum(field) over paired minutes, speed MAE = mean |sim - field| (km/h) over
// minutes where both speeds exist, after the 4-minute warm-up the scenarios already carry (EFV 主驗收).
//
// Data gate: a day is read only after the v2 ledger merged view (parity/ledger-v2.mjs assertVerifiedV2) admits the purpose
// `develop` with every file rehashed. Calibration and development rows pass; the three contaminated days, the replacement
// holdout days (hashes empty or role holdout) and the unpromoted alternates are refused before any file is parsed.
//
// Tunnel speed cap: a scenario parameter, default none (T6 spec; the 12.5 m/s of EFV is a sensitivity run only). It lowers
// `speed_limit_mps` of the lanes of the "downstream" detector binding, as research/ankeng-sumo-handoff.mjs does.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";

import { createAnkengModel, parseAnkengMileMarkers } from "../research/ankeng-corridor.mjs";
import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { CorridorWorld } from "../research/corridor-world.mjs";
import { loadFreewayVdStudy } from "../research/freeway-vd-input.mjs";
import { readJson } from "../research/scene-input.mjs";
import { createSimVdObserver } from "../research/sim-vd.mjs";
import { createAnkengCapacityTransferScenario, station } from "../research/vd-conditional-trial.mjs";
import { ROOT } from "./ledger.mjs";
import { assertVerifiedV2, loadLedgerV2 } from "./ledger-v2.mjs";

export const ANKENG_VARIANT = "capacity-fixed-14";
export const ANKENG_WARMUP_MINUTES = 4; // the warm-up the study scenarios carry (rampStudyCoverage(..., 4)) and measure() skips
export const ANKENG_STATIONS = ["merge-section", "downstream"];
export const GEOMETRY_DIR = "research/fixtures/ankeng-vd/field-map-source"; // corridor geometry, not VD readings
const finite = value => typeof value === "number" && Number.isFinite(value);
const mean = values => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null);

/** The directory of a ledger row's study.json (relative to the repo root), or an error when the row lists none. */
export function dayDirectory(row) {
  const study = row.files.find(file => file.path.endsWith("/study.json"));
  if (!study) throw new Error(`G15 Ankeng cpp: ${row.id} lists no study.json`);
  return dirname(study.path);
}

/**
 * Gate and load one Ankeng day: `assertVerifiedV2(ledger, id, purpose)` (rehash included) before any file is parsed.
 * `root` is where the row's relative paths resolve (the repo root, or the main checkout for `.junction-env/data` days).
 */
export async function loadAnkengDay(id, { ledger = loadLedgerV2(), root = ROOT, purpose = "develop", load = loadFreewayVdStudy } = {}) {
  await assertVerifiedV2(ledger, id, purpose, root);
  const row = ledger.datasets.find(d => d.id === id);
  const dir = join(root, dayDirectory(row));
  const { inventory, field } = await load(join(dir, "study.json"), join(dir, "VD.xml"), dir);
  return { id, role: row.role, dir, inventory, field };
}

/** The corridor model of a day (research/ankeng-corridor.mjs, ramps included) from the geometry fixture and the day's inventory. */
export async function ankengModel(inventory, { root = ROOT } = {}) {
  const geometry = join(root, GEOMETRY_DIR);
  const [source, markers, topology] = await Promise.all([readJson(join(geometry, "corridor.json")),
    readFileSync(join(geometry, "mileage-markers.csv"), "utf8"), readJson(join(geometry, "osm-topology.json"))]);
  return createAnkengModel(source, parseAnkengMileMarkers(markers), inventory, topology, { includeRamps: true });
}

/** Pure. A copy of the scenario whose "downstream" lanes have speed_limit_mps capped at `capMps`; null/undefined leaves it unchanged. */
export function applyTunnelSpeedCap(scenario, bindings, capMps) {
  if (capMps === null || capMps === undefined) return scenario;
  if (!finite(capMps) || capMps <= 0) throw new Error(`G15 Ankeng cpp: tunnel speed cap ${capMps} must be a positive number`);
  const tunnel = bindings.find(binding => binding.id === "downstream");
  if (!tunnel) throw new Error("G15 Ankeng cpp: no downstream detector binding for the tunnel cap");
  const lanes = new Set(tunnel.lanes.map(lane => lane.lane_id));
  const capped = scenario.map.lanes.map(lane => (lanes.has(lane.id) ? { ...lane, speed_limit_mps: Math.min(lane.speed_limit_mps ?? Infinity, capMps) } : lane));
  return { ...scenario, map: { ...scenario.map, lanes: capped } };
}

/**
 * Pure. Station-minute scoring of one window: `bins` are the simulated detector bins after the warm-up (sim-vd result, each with
 * `minute_index` relative to the window), `fieldBins` the day's field bins, `startIndex` the window's first field index.
 * Returns per station { flow_wape, speed_mae_kph, paired_flow_minutes, paired_speed_minutes, field_flow_sum, abs_flow_error_sum, rows }.
 */
export function scoreWindow(bins, fieldBins, startIndex, stationIds = ANKENG_STATIONS) {
  return Object.fromEntries(stationIds.map(id => {
    const rows = bins.map(bin => {
      const field = fieldBins[startIndex + bin.minute_index];
      return { minute_index: startIndex + bin.minute_index, label_utc: field.label_utc,
        field: station(field.detectors.find(d => d.id === id)?.lanes), simulated: station(bin.detectors.find(d => d.id === id)?.lanes) };
    });
    return [id, scoreRows(rows)];
  }));
}

/** Pure. Score paired station-minute rows ({ field: {volume, speed_kph}, simulated: {...} }). */
export function scoreRows(rows) {
  const flow = rows.filter(row => finite(row.field.volume) && finite(row.simulated.volume));
  const speed = rows.filter(row => finite(row.field.speed_kph) && finite(row.simulated.speed_kph));
  const fieldSum = flow.reduce((sum, row) => sum + row.field.volume, 0);
  const errSum = flow.reduce((sum, row) => sum + Math.abs(row.simulated.volume - row.field.volume), 0);
  return { flow_wape: fieldSum > 0 ? errSum / fieldSum : null, speed_mae_kph: mean(speed.map(row => Math.abs(row.simulated.speed_kph - row.field.speed_kph))),
    paired_flow_minutes: flow.length, paired_speed_minutes: speed.length, field_flow_sum: fieldSum, abs_flow_error_sum: errSum,
    simulated_flow_sum: flow.reduce((sum, row) => sum + row.simulated.volume, 0), rows };
}

/** Pure. Pool several windows' scoreWindow results per station (sums of the same terms, so a pooled WAPE and the mean of all paired speed errors). */
export function poolWindows(results, stationIds = ANKENG_STATIONS) {
  return Object.fromEntries(stationIds.map(id => [id, scoreRows(results.flatMap(result => result[id].rows))]));
}

/** The scenarios of a day: the capacity scenario of each evaluated window (window index until the model says it does not exist). */
export function ankengScenarios(model, field, { variant = ANKENG_VARIANT, tunnelSpeedCapMps = null, behaviourLegacy = "pre-g27", maxWindows = 64, dropPathConflicts = false } = {}) {
  const scenarios = [];
  for (let index = 0; index < maxWindows; index++) {
    let scenario;
    try {
      scenario = createAnkengCapacityTransferScenario(model, field, variant, index);
    } catch (error) {
      if (/evaluation window does not exist/.test(error.message)) break;
      throw error;
    }
    scenario = applyTunnelSpeedCap(scenario, model.detectorBindings, tunnelSpeedCapMps);
    // Diagnostic only (K-524 attribution): the map without its path_conflicts groups. Never a model change.
    if (dropPathConflicts) scenario = { ...scenario, map: { ...scenario.map, path_conflicts: [] } };
    scenario.manifest = { ...scenario.manifest, closed_loop: { ...scenario.manifest.closed_loop, ...(behaviourLegacy === null ? {} : { behaviour_legacy: behaviourLegacy }) } };
    scenarios.push(scenario);
  }
  return scenarios;
}

/** Runs the core on a package directory; calls `onRecord(record, line)` for each protocol-1 record; rejects on a nonzero exit. */
function streamCore(cli, folder, onRecord) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(cli, [folder], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    let failure = null;
    child.stderr.on("data", chunk => { stderr += chunk; });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", line => {
      if (failure) return;
      try { onRecord(JSON.parse(line), line); } catch (error) { failure = error; child.kill("SIGKILL"); }
    });
    child.on("error", rejectRun);
    child.on("close", code => {
      if (failure) rejectRun(failure);
      else if (code !== 0) rejectRun(new Error(`G15 Ankeng cpp: ${cli} exited ${code}: ${stderr.trim()}`));
      else resolveRun();
    });
  });
}

function accounting(scenario, last) {
  const pending = Object.values(last.pending ?? {}).reduce((sum, n) => sum + n, 0);
  return { requests: scenario.arrivals.length, pending_at_end: pending, on_road_at_end: last.agents };
}

/** One window on the C++ core: the observer of the JS run fed by the core's frames. Returns { bins, frames_sha256, accounting }. */
export async function runWindowCpp(scenario, model, { cli = process.env.JUNCTION_CORE_CLI, workDir, keep = false, onEvent = null } = {}) {
  if (!cli) throw new Error("G15 Ankeng cpp: set JUNCTION_CORE_CLI or pass cli");
  const folder = workDir ?? join(mkdtempSync(join(tmpdir(), "g15-ankeng-cpp-")), "pkg");
  const detector = createSimVdObserver(scenario, model.detectorBindings);
  const frames = createHash("sha256");
  let last = null;
  try {
    await writeCorridorPackage(scenario, folder);
    await streamCore(cli, folder, (record, line) => {
      frames.update(line).update("\n");
      if (record.type !== "frame") return;
      if (onEvent) for (const event of record.events ?? []) onEvent(event, record.observation.tick);
      detector.step(record.observation);
      last = { done: record.done, tick: record.observation.tick, pending: record.observation.pending, agents: record.observation.agents.length };
    });
    if (!last?.done) throw new Error("G15 Ankeng cpp: the core stream ended before a done frame");
    if (last.tick !== scenario.manifest.duration_ticks) throw new Error(`G15 Ankeng cpp: the core stopped at tick ${last.tick}, the scenario runs ${scenario.manifest.duration_ticks}`);
    return { bins: detector.result().slice(ANKENG_WARMUP_MINUTES), frames_sha256: frames.digest("hex"), accounting: accounting(scenario, last) };
  } finally {
    if (!keep && workDir === undefined) rmSync(dirname(folder), { recursive: true, force: true });
  }
}

/** One window on the JS CorridorWorld with the same observer. */
export function runWindowJs(scenario, model) {
  const world = new CorridorWorld();
  const detector = createSimVdObserver(scenario, model.detectorBindings);
  detector.step(world.reset(scenario));
  let result;
  do {
    result = world.step();
    detector.step(result.observation);
  } while (!result.done);
  const { observation } = result;
  return { bins: detector.result().slice(ANKENG_WARMUP_MINUTES), accounting: accounting(scenario, { pending: observation.pending, agents: observation.agents.length }) };
}

const demandSha = scenario => createHash("sha256").update(JSON.stringify(scenario.arrivals)).digest("hex");

/**
 * Score one day on one engine. `engine` is "cpp" or "js". Returns { day, engine, tunnel_speed_cap_mps, behaviour_legacy, windows: [...],
 * pooled: { [station]: score } } with per-window scores and the pooled station-minute score.
 */
export async function ankengRun(dayId, { engine = "cpp", ledger, root = ROOT, tunnelSpeedCapMps = null, behaviourLegacy = "pre-g27", cli, variant = ANKENG_VARIANT, maxWindows, dropPathConflicts = false, onEvent = null } = {}) {
  const day = await loadAnkengDay(dayId, { ledger, root });
  const model = await ankengModel(day.inventory, { root });
  const scenarios = ankengScenarios(model, day.field, { variant, tunnelSpeedCapMps, behaviourLegacy, dropPathConflicts, ...(maxWindows ? { maxWindows } : {}) });
  const windows = [];
  for (const scenario of scenarios) {
    const { start_minute_index: start } = scenario.manifest.generation.window;
    const run = engine === "cpp" ? await runWindowCpp(scenario, model, { cli, onEvent }) : runWindowJs(scenario, model);
    windows.push({ window: scenario.manifest.generation.window, demand_sha256: demandSha(scenario), accounting: run.accounting,
      ...(run.frames_sha256 ? { frames_sha256: run.frames_sha256 } : {}), score: scoreWindow(run.bins, day.field.bins, start) });
  }
  return { day: dayId, role: day.role, engine, variant, tunnel_speed_cap_mps: tunnelSpeedCapMps, behaviour_legacy: behaviourLegacy, ...(dropPathConflicts ? { diagnostic_drop_path_conflicts: true } : {}), windows,
    pooled: windows.length ? poolWindows(windows.map(w => w.score)) : null };
}

/** The summary of a run without the per-minute rows. */
export function summarise(run) {
  const strip = ({ rows, ...rest }) => rest;
  return { ...run, windows: run.windows.map(w => ({ ...w, score: Object.fromEntries(Object.entries(w.score).map(([id, s]) => [id, strip(s)])) })),
    pooled: run.pooled && Object.fromEntries(Object.entries(run.pooled).map(([id, s]) => [id, strip(s)])) };
}

// CLI: node parity/ankeng-run-cpp.mjs --day ankeng-2025-04-14 [--engine cpp|js] [--tunnel-cap-mps N] [--legacy pre-g27|off] [--root DIR] [--max-windows N] [--drop-path-conflicts] [--out FILE]
async function main(argv) {
  const flag = name => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const day = flag("--day");
  if (!day) { console.error("usage: node parity/ankeng-run-cpp.mjs --day ID [--engine cpp|js] [--tunnel-cap-mps N] [--legacy pre-g27|off] [--root DIR] [--max-windows N] [--drop-path-conflicts] [--out FILE]"); return 2; }
  const cap = flag("--tunnel-cap-mps");
  const run = await ankengRun(day, { engine: flag("--engine") ?? "cpp", root: flag("--root") ? resolve(flag("--root")) : ROOT,
    tunnelSpeedCapMps: cap === undefined ? null : Number(cap), behaviourLegacy: flag("--legacy") === "off" ? null : (flag("--legacy") ?? "pre-g27"),
    dropPathConflicts: argv.includes("--drop-path-conflicts"),
    ...(flag("--max-windows") ? { maxWindows: Number(flag("--max-windows")) } : {}) });
  const text = `${JSON.stringify(summarise(run), null, 2)}\n`;
  if (flag("--out")) writeFileSync(flag("--out"), text); else process.stdout.write(text);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) process.exitCode = await main(process.argv.slice(2));
