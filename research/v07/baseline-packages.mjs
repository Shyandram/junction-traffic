// v0.7 T0 (plan Task 0 Step 4, review item B3): the 12 named baseline packages whose `stream_sha256` must not change
// when a v0.7 C++ switch is absent.
//
//   node research/v07/baseline-packages.mjs [--root <dir>] [--only a,b] [--supplementary] [--cli <junction_core_cli>] [--json]
//
// Exports every package into `<root>/<name>` (the root is made when missing; each `<root>/<name>` must not exist yet; --root omitted: a temp directory), runs the core
// once per package and prints, for each: `stream_sha256` (the reference value; `streamHasher` of research/g32/v1-neutrality-pin.mjs: SHA-256
// of canonicalJson(line 0 without closed_loop.behaviour_legacy), a newline, then the remaining stdout bytes), the raw stdout sha256, the
// frame-row canonicalJson sha256 (NativeEpisode form), the line count and a few counters (pedestrian events, tolerated touches).
// Only the exporters and `sandboxPackage` write packages; nothing here changes the core. Uses `JUNCTION_CORE_CLI` when --cli is not given.
//
// The set (12 names, in this order):
//   collision lanechange signal rail     the four v0.6 T0 smoke packages (same exporters)
//   crash-ped crash-moto                 the two crash_physics scenes of research/corridor-native-sandbox-crash-bodies.test.mjs (copied: a
//                                        test file cannot be imported), crash_physics = crashPhysicsBlock() (world-v1)
//   xwalk-signalised                     research/corridor-red-pedestrian-demo.mjs `compliant`: a signalised crosswalk, two non-itinerary pedestrians
//   xwalk-itinerary                      the same, case `itinerary`: one sidewalk itinerary through a pedestrian_network (refuge nodes)
//   junction-s1 junction-s2 junction-s3  sandboxPackage "junction", defaults, seeds 1 to 3, 600 s, Studio defaults D-A (crashPhysics, no behaviourSource)
//   multilane-heavy30-s2                 sandboxPackage "junction", seed 2, heavyShare 0.3, lanesPerApproach 2, 600 s, Studio defaults D-A (G26)
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { sandboxPackage } from "../../studio/builder/sandbox-package.mjs";
import { STUDIO_DEFAULTS } from "../../studio/builder/sandbox-open.mjs";
import { writePackage } from "../../studio/builder/compile.mjs";
import { canonicalJson } from "../../studio/lab/provenance.mjs";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { createRedPedestrianScenario } from "../corridor-red-pedestrian-demo.mjs";
import { crashPhysicsBlock } from "../crash-physics-specs.mjs";
import { twoLaneScenario } from "../g32/scripted-actor.mjs";
import { withMotoOff } from "../v10/moto-off.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");

export const BASELINE_NAMES = Object.freeze(["collision", "lanechange", "signal", "rail", "crash-ped", "crash-moto",
  "xwalk-signalised", "xwalk-itinerary", "junction-s1", "junction-s2", "junction-s3", "multilane-heavy30-s2"]);

const sha256 = data => createHash("sha256").update(data).digest("hex");

// --- the two crash_physics scenes (copied from research/corridor-native-sandbox-crash-bodies.test.mjs) ---------------------------------

const arrival = (id, lane, front, speed, desired = speed, type = "car") =>
  ({ id, type, start_lane_id: lane, end_lane_id: lane, entry_front_s_m: front, desired_mps: desired, entry_speed_mps: speed });
const standing = (id, x, y) => ({ id, source_edge_id: "kerb", position_m: [x, y, 0], yaw_rad: -Math.PI / 2 });

// A 12 m/s car (scripted acceleration 0) drives into a pedestrian standing in its lane 40 m ahead.
function pedestrianScene({ duration = 200, id = "person", at = [100, 0] } = {}) {
  const scene = twoLaneScenario({ length_m: 400, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  scene.actions = Array.from({ length: duration }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival("striker", "main", 60, 12)], pedestrian_incident_arrivals: [standing(id, at[0], at[1])] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "striker", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

// A 15 m/s car runs into the back of a 2 m/s motorcycle ahead of it on the same lane.
function motorcycleScene({ duration = 300, bike = "moto-a" } = {}) {
  const scene = twoLaneScenario({ length_m: 900, lane_width_m: 3.5, step_ns: 100_000_000, duration_ticks: duration });
  for (const lane of scene.map.lanes) lane.allowed_types = ["car", "motorcycle"];
  scene.actions = Array.from({ length: duration }, (_, index) => ({
    target_tick: index + 1,
    ...(index === 0 && { arrivals: [arrival(bike, "main", 120, 2, 2, "motorcycle")] }),
    ...(index === 1 && { arrivals: [arrival("rear", "main", 60, 15)] }),
    ...(index >= 1 && { accelerations: [{ agent_id: "rear", acceleration_mps2: 0 }] }),
  }));
  return scene;
}

async function writeCrashScene(scene, dir) {
  const path = await writeCorridorPackage(scene, dir);
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  manifest.closed_loop.crash_physics = crashPhysicsBlock();
  writeFileSync(path, JSON.stringify(manifest));
}

// --- builders ------------------------------------------------------------------------------------------------------------------------------

const SMOKE = {
  collision: ["native/core/world/smoke/export-collision-scene.mjs", dir => [dir]],
  lanechange: ["native/core/world/smoke/export-lanechange-scene.mjs", dir => [dir]],
  signal: ["native/core/world/smoke/export-signal-scene.mjs", dir => [dir]],
  rail: ["research/corridor-rail-crossing-demo.mjs", dir => ["--export", dir]],
};

function sandboxDir(dir, args, { crashPhysics = STUDIO_DEFAULTS.crashPhysics } = {}) {
  // T0 tables are the switches-absent (v0.6) packages: since T10's D6 default, a multi-lane package must opt out explicitly.
  const off = (args.settings?.lanesPerApproach ?? 1) >= 2 ? { touchSeparation: "off" } : {};
  const built = sandboxPackage({ ...args, durationS: 600, ...(crashPhysics ? { crashPhysics } : {}), ...off });
  // "off" leaves closed_loop untouched but records generation.touch_separation; drop that one provenance key to rebuild the v0.6 bytes.
  if (off.touchSeparation) {
    const manifest = String(built.files["manifest.json"]);
    if (manifest.split(',"touch_separation":"off"').length !== 2) throw new Error("baseline: expected exactly one generation.touch_separation");
    built.files["manifest.json"] = manifest.replace(',"touch_separation":"off"', "");
  }
  writePackage(dir, built.files);
}

const BUILDERS = {
  ...Object.fromEntries(Object.entries(SMOKE).map(([name, [script, argsOf]]) => [name, async dir => {
    const made = spawnSync(process.execPath, [join(ROOT, script), ...argsOf(dir)], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 });
    if (made.status !== 0) throw new Error(`${name}: export exit ${made.status}: ${made.stderr.slice(0, 300)}`);
  }])),
  "crash-ped": dir => writeCrashScene(pedestrianScene(), dir),
  "crash-moto": dir => writeCrashScene(motorcycleScene(), dir),
  "xwalk-signalised": dir => writeCorridorPackage(createRedPedestrianScenario("compliant"), dir),
  "xwalk-itinerary": dir => writeCorridorPackage(createRedPedestrianScenario("itinerary"), dir),
  "junction-s1": dir => sandboxDir(dir, { scenarioId: "junction", settings: { seed: 1 } }),
  "junction-s2": dir => sandboxDir(dir, { scenarioId: "junction", settings: { seed: 2 } }),
  "junction-s3": dir => sandboxDir(dir, { scenarioId: "junction", settings: { seed: 3 } }),
  "multilane-heavy30-s2": dir => sandboxDir(dir, { scenarioId: "junction", settings: { seed: 2, heavyShare: 0.3, lanesPerApproach: 2 } }),
  // Supplementary (not part of the 12). The D-A `multilane-heavy30-s2` above has NO tolerated_touch (the world-v1 crash physics changes the run before
  // tick 5319); the G26 report's east-0022 touch is in the bare package (no crash_physics). The D-A seed-1 package holds west-0007's two touches.
  "multilane-heavy30-s1": dir => sandboxDir(dir, { scenarioId: "junction", settings: { seed: 1, heavyShare: 0.3, lanesPerApproach: 2 } }),
  "multilane-heavy30-s1-bare": dir => sandboxDir(dir, { scenarioId: "junction", settings: { seed: 1, heavyShare: 0.3, lanesPerApproach: 2 } }, { crashPhysics: false }),
  "multilane-heavy30-s2-bare": dir => sandboxDir(dir, { scenarioId: "junction", settings: { seed: 2, heavyShare: 0.3, lanesPerApproach: 2 } }, { crashPhysics: false }),
};

export const SUPPLEMENTARY_NAMES = Object.freeze(["multilane-heavy30-s1", "multilane-heavy30-s1-bare", "multilane-heavy30-s2-bare"]);

/** Writes the packages into `<root>/<name>` and returns `[{ name, dir }]`. `root` is made when it does not exist. `motoOff` sets closed_loop.motorcycle_lateral "off" in each manifest (v10). */
export async function baselinePackages({ root, only, supplementary = false, motoOff = false } = {}) {
  const base = root ?? mkdtempSync(join(tmpdir(), "v07-baseline-"));
  mkdirSync(base, { recursive: true });
  const names = only ?? (supplementary ? [...BASELINE_NAMES, ...SUPPLEMENTARY_NAMES] : BASELINE_NAMES);
  const rows = [];
  for (const name of names) {
    if (!BUILDERS[name]) throw new Error(`unknown baseline package ${name}`);
    const dir = join(base, name);
    await BUILDERS[name](dir);
    if (motoOff) withMotoOff(dir); // v10: the T0 tables are pre-v10 behaviour (closed_loop.motorcycle_lateral "off")
    rows.push({ name, dir });
  }
  return rows;
}

// --- hashes ----------------------------------------------------------------------------------------------------------------------------------

/** The stream hash the neutrality pins use (research/g32/v1-neutrality-pin.mjs `streamHasher`). */
export function streamSha256(stdout) {
  const newline = stdout.indexOf("\n");
  const row = JSON.parse(stdout.slice(0, newline));
  // v0.9 T2: `stream_keys` ("pre-g27", research/v09/baseline-hashes.mjs --legacy-keys) is a draw-key switch, not a behaviour: it is dropped from the echo like behaviour_legacy; so is v10 `motorcycle_lateral` ("off" must reproduce v0.9).
  if (row?.manifest?.closed_loop) { delete row.manifest.closed_loop.behaviour_legacy; delete row.manifest.closed_loop.stream_keys; delete row.manifest.closed_loop.motorcycle_lateral; }
  return sha256(`${canonicalJson(row)}\n${stdout.slice(newline + 1)}`);
}

/** NativeEpisode form: SHA-256 of canonicalJson of every `type: "frame"` row, one per line. */
export function frameRowsSha256(stdout) {
  const hash = createHash("sha256");
  for (const line of stdout.split("\n")) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (row.type === "frame") hash.update(`${canonicalJson(row)}\n`);
  }
  return hash.digest("hex");
}

/** Hash of every file under `dir`, as studio/core-session.mjs `packageHash` (the goldens' `package_sha256`). */
export function packageSha256(dir) {
  const walk = (base, prefix) => readdirSync(base, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap(entry => (entry.isDirectory() ? walk(join(base, entry.name), `${prefix}${entry.name}/`) : [[`${prefix}${entry.name}`, join(base, entry.name)]]));
  const hash = createHash("sha256");
  for (const [name, path] of walk(dir, "")) hash.update(`${name}\n${sha256(readFileSync(path))}\n`);
  return hash.digest("hex");
}

/** Runs the core once on a package (the collision, crash-* and other packages with an actions.jsonl get `--actions`) and returns the digests and counters. */
export function runBaseline(cli, { name, dir }) {
  const actions = join(dir, "actions.jsonl");
  const run = spawnSync(cli, [dir, ...(existsSync(actions) ? ["--actions", actions] : [])], { encoding: "utf8", maxBuffer: 1 << 30 });
  if (run.status !== 0) return { name, error: `core exit ${run.status}: ${run.stderr.slice(0, 300)}` };
  const counts = {};
  let lines = 0;
  let frames = 0;
  let pendingMax = 0;
  let waitTicks = 0; // vehicle-ticks with wait_reason "pedestrian_crossing"
  const pending = []; // [tick, pending pedestrians] every 600 ticks (60 s)
  const crosswalkOf = new Map(); // pedestrian id -> crosswalk id (from the agent rows)
  const requested = new Set();
  const finished = new Set();
  const touches = [];
  const requestTick = new Map();
  const startTick = new Map(); // pedestrian spawn tick (the walker leaves the pending queue and starts crossing)
  const completions = []; // despawn ticks of vehicles
  let lastTick = 0;
  for (const line of run.stdout.split("\n")) {
    if (!line) continue;
    lines += 1;
    const row = JSON.parse(line);
    if (row.type !== "frame") continue;
    frames += 1;
    const tick = row.observation?.tick ?? 0;
    lastTick = tick;
    for (const event of row.events ?? []) {
      counts[event.type] = (counts[event.type] ?? 0) + 1;
      if (event.type === "pedestrian_requested") { requested.add(event.agent_id); requestTick.set(event.agent_id, event.tick ?? tick); }
      if (event.type === "spawn" && event.agent_type === "pedestrian") startTick.set(event.agent_id, event.tick ?? tick);
      if (event.type === "despawn" && event.agent_type !== "pedestrian") completions.push(event.tick ?? tick);
      if (event.type === "despawn" && event.agent_type === "pedestrian") finished.add(event.agent_id);
      if (event.type === "tolerated_touch") touches.push({ tick: event.tick ?? tick, agent_ids: event.agent_ids, condition: event.condition, penetration_m: event.penetration_m });
    }
    for (const agent of row.observation?.agents ?? []) {
      if (agent.type === "pedestrian" && agent.crosswalk_id) crosswalkOf.set(agent.id, agent.crosswalk_id);
      if (agent.wait_reason === "pedestrian_crossing") waitTicks += 1;
    }
    const waiting = row.observation?.pending?.pedestrian ?? 0;
    pendingMax = Math.max(pendingMax, waiting);
    if (tick % 600 === 0) pending.push([tick, waiting]);
  }
  const ages = [...requestTick].filter(([id]) => startTick.has(id)).map(([id, t]) => (startTick.get(id) - t) / 10).sort((a, b) => a - b);
  const quantile = q => (ages.length ? ages[Math.min(ages.length - 1, Math.floor(q * ages.length))] : null);
  const open = [...requestTick].filter(([id]) => !startTick.has(id)).map(([, t]) => (lastTick - t) / 10).sort((a, b) => b - a);
  const marks = [0, ...completions, lastTick];
  let longestGap = 0;
  for (let i = 1; i < marks.length; i++) longestGap = Math.max(longestGap, marks[i] - marks[i - 1]);
  const perCrosswalk = {};
  for (const [id, crosswalk] of crosswalkOf) {
    const entry = (perCrosswalk[crosswalk] ??= { seen: 0, finished: 0 });
    entry.seen += 1;
    if (finished.has(id)) entry.finished += 1;
  }
  return { name, lines, frames, stream_sha256: streamSha256(run.stdout), raw_sha256: sha256(run.stdout), frame_rows_sha256: frameRowsSha256(run.stdout),
    package_sha256: packageSha256(dir), event_counts: counts, pedestrians_requested: requested.size, crosswalk_pedestrians_seen: crosswalkOf.size,
    crosswalk_pedestrians_finished: [...crosswalkOf.keys()].filter(id => finished.has(id)).length, per_crosswalk: perCrosswalk, pending_max: pendingMax,
    pending_every_60s: pending, pedestrian_crossing_wait_s: waitTicks / 10,
    pending_age_s: { started: ages.length, mean: ages.length ? ages.reduce((a, b) => a + b, 0) / ages.length : null, p50: quantile(0.5), p90: quantile(0.9), max: ages.at(-1) ?? null },
    still_pending_at_end: { count: open.length, oldest_age_s: open[0] ?? null }, vehicles_completed: completions.length, longest_completion_gap_s: longestGap / 10, tolerated_touch_events: touches };
}

async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: { root: { type: "string" }, only: { type: "string" }, cli: { type: "string" }, json: { type: "boolean" }, supplementary: { type: "boolean" } } });
  const cli = values.cli ?? process.env.JUNCTION_CORE_CLI;
  if (!cli) { console.error("JUNCTION_CORE_CLI is not set (or pass --cli)"); return 2; }
  const only = values.only ? values.only.split(",").map(item => item.trim()).filter(Boolean) : undefined;
  const packages = await baselinePackages({ root: values.root, only, supplementary: values.supplementary });
  const rows = packages.map(entry => runBaseline(cli, entry));
  if (values.json) console.log(JSON.stringify(rows, null, 1));
  else for (const row of rows) console.log(row.error ? `${row.name}: ERROR ${row.error}` : `${row.name}\t${row.stream_sha256}\t${row.lines} lines`);
  return rows.some(row => row.error) ? 1 : 0;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) process.exitCode = await main();
