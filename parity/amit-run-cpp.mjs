// G15 AMIT scoring line on the C++ core (v0.9 Task 5): the same g15-package-v1 package that junctionRun (parity/amit-run.mjs)
// runs on the JS CorridorWorld is run by `junction_core_cli`, and the protocol-1 frames feed the same observers, so the
// record is the same g15-amit-run-v1 shape and parity/amit-metrics.mjs scores it unchanged.
//
// What is the same as junctionRun: the locked protocol, the package identity and the ledger gate (packageIdentity: a
// holdout or external-check clip is refused before anything runs), the channel bands, the start rule, the observers
// (directed line, queue audit, motion audit, footprint audit), `assembleRun`, and `behaviour_legacy: "pre-g27"` (R20).
// What differs, all in the interface layer (no core change):
//   - The core reads a package directory, so the run writes a derived copy: the package's files plus a manifest whose
//     `closed_loop` has the variant's overrides applied, `behaviour_legacy: "pre-g27"`, no `study` block (the core's key list
//     does not know it; the observers read it from the JS-side copy), and no numeric `signal_stop_setback_m: 0` (a zero
//     setback is the same as none, research/corridor-stop-setback.mjs compileBase, so dropping it changes no byte of the run).
//     The E2 setback keys and the E3 `queue_start_response` (v0.9 T11 ported both) move, value unchanged, into the core's
//     `closed_loop.behaviour.{signal_stop, start_response}`; a lognormal run also counts its `queue_start_release` events by base.
//     Any other key the core does not support is refused by the core itself and surfaces here as an error naming it.
//   - Frames carry `signals_delta` after the first snapshot; the run rebuilds the full signal map each tick, which the
//     directed-line observer needs for the signal state of a crossing.
//   - `admissions`: request_s / spawn_s come from the `spawn` event (request_tick, tick), admitted_mps is the speed of the
//     agent in the spawn tick's observation, `binding` is null (the core reports no binding rule), requested_mps is the
//     arrival's entry speed as in junctionRun's fallback.
//   - `frames_sha256` hashes the CLI's stdout bytes (scene record and every frame line), not the JS frame JSON.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";

import { summarizeAmitPassages } from "../research/amit-holdout.mjs";
import { createAmitQueueAudit } from "../research/amit-queue-audit.mjs";
import { measureAmitSignalDischarge } from "../research/amit-signal-acceptance.mjs";
import { createAmitSignalMotionAudit } from "../research/amit-signal-motion.mjs";
import { LOGNORMAL_POSITION_MODE, countStartReleases } from "../research/corridor-queue-start.mjs";
import { loadCorridorScenario } from "../research/corridor-world.mjs";
import { createDirectedLineObserver } from "../research/directed-line-observer.mjs";
import { applyClosedLoop, assembleRun, byRequest, cohortOf, channelsFor, fieldEntry, modelCollisionAudit, modelStartOptions,
  monitoringLines, packageIdentity } from "./amit-run.mjs";
import { loadLockedProtocol } from "./protocol.mjs";

const SECOND_NS = 1e9;
const finite = value => typeof value === "number" && Number.isFinite(value);

/**
 * The closed_loop of the core's copy of a package: the package's own block with `overrides` applied (`null` unsets, as
 * applyClosedLoop), `behaviour_legacy: "pre-g27"`, and the JS-side keys the core does not read removed (see the file header).
 * v0.9 T11 ported the two trait modules, so the E2 setback (`signal_stop_setback_m`, `signal_stop_offset_m`) and the E3 start
 * response (`queue_start_response`, signal_head / signal_queue and lognormal-position-v1) are not refused any more: they move,
 * value unchanged, into `closed_loop.behaviour.signal_stop` ({ setback_m, offset_m }) and `closed_loop.behaviour.start_response`,
 * which the core validates with the research core's rules. Only a zero setback with no offset is dropped (the same as none).
 */
export function cppClosedLoop(packageClosedLoop, overrides, behaviourLegacy = "pre-g27") {
  const closedLoop = structuredClone(packageClosedLoop);
  applyClosedLoop(closedLoop, overrides);
  const { signal_stop_setback_m: setback, signal_stop_offset_m: offset, queue_start_response: start } = closedLoop;
  delete closedLoop.signal_stop_setback_m;
  delete closedLoop.signal_stop_offset_m;
  delete closedLoop.queue_start_response;
  delete closedLoop.study;
  const signalStop = {};
  if (setback !== undefined && setback !== null && !(setback === 0 && (offset === undefined || offset === null))) signalStop.setback_m = setback;
  if (offset !== undefined && offset !== null) signalStop.offset_m = offset;
  const behaviour = { ...(closedLoop.behaviour ?? {}) }; // v0.9 T12: an override may carry core-only blocks (yellow_decision); the setback and start keys above still win
  if (Object.keys(signalStop).length) behaviour.signal_stop = signalStop;
  if (start !== undefined && start !== null) behaviour.start_response = start;
  if (Object.keys(behaviour).length) closedLoop.behaviour = behaviour;
  if (behaviourLegacy !== "pre-g27" && behaviourLegacy !== "off") throw new Error(`G15 cpp run: behaviourLegacy must be pre-g27 or off, got ${behaviourLegacy}`);
  closedLoop.behaviour_legacy = behaviourLegacy; // R20: G15 v1 is pinned to "pre-g27" in code; "off" (the core default) is the v0.9 baseline column (controller ruling after T7)
  return closedLoop;
}

/** Writes the core's copy of the package directory into `folder`; returns its path. */
export function writeCppPackage(packageManifestPath, folder, closedLoop) {
  const source = dirname(packageManifestPath);
  mkdirSync(folder, { recursive: true });
  for (const name of readdirSync(source)) {
    if (name.endsWith(".json") && name !== basename(packageManifestPath)) copyFileSync(join(source, name), join(folder, name));
  }
  const manifest = JSON.parse(readFileSync(packageManifestPath, "utf8"));
  manifest.closed_loop = closedLoop;
  writeFileSync(join(folder, "manifest.json"), `${JSON.stringify(manifest)}\n`);
  return folder;
}

/** Runs the core on a package directory and calls `onRecord(record, line)` for each protocol-1 record; rejects on a nonzero exit. */
export function streamCore(cli, folder, onRecord) {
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
      else if (code !== 0) rejectRun(new Error(`G15 cpp run: ${cli} exited ${code}: ${stderr.trim()}`));
      else resolveRun();
    });
  });
}

/**
 * One C++ run of a G15 package; the record has the shape and the fields of junctionRun's (parity/amit-run.mjs), with
 * `engine: "junction"`. `closedLoop` overrides the package's closed_loop as in junctionRun. `cli` defaults to
 * JUNCTION_CORE_CLI. The derived package is written under `workDir` (a temporary folder when absent) and removed unless
 * `keep` is true. `behaviourLegacy` is "pre-g27" (R20, the G15 scoring setting; default) or "off" (the core's current default, used
 * by the v0.9 baseline to report the red_overrun `light` field); `onEvent(event, tick)` sees every core event (read only);
 * `onFrame(frame, events)` (v0.9 T17) sees every frame record after the observers (the observation with the full signal map, and the
 * frame's events; read only, absent = nothing called, the output is byte-identical).
 */
export async function junctionCppRun(packageManifestPath, { variant = null, seed = null, dataRole, channels, closedLoop = {}, protocolPath,
  cli = process.env.JUNCTION_CORE_CLI, workDir, keep = false, behaviourLegacy = "pre-g27", onEvent = null, onFrame = null, purpose = "develop" } = {}) {
  if (!cli) throw new Error("G15 cpp run: set JUNCTION_CORE_CLI or pass cli");
  loadLockedProtocol(protocolPath === undefined ? {} : { protocolPath });
  const scenario = await loadCorridorScenario(packageManifestPath, { useEnvLegacy: false });
  const identity = packageIdentity(scenario, dataRole, protocolPath, purpose);
  const channelSpec = channelsFor(identity.site, channels);
  const manifest = JSON.parse(readFileSync(packageManifestPath, "utf8"));
  const coreClosedLoop = cppClosedLoop(manifest.closed_loop, closedLoop, behaviourLegacy);
  const { step_ns: stepNs, duration_ticks: duration } = scenario.manifest;
  const observation = scenario.manifest.closed_loop.study.monitoring;
  const intervals = scenario.signalIntervals;
  const detector = createDirectedLineObserver(monitoringLines(observation), { captureLineFraction: true });
  const queue = createAmitQueueAudit(observation, stepNs, intervals, { trackPending: true });
  const motion = createAmitSignalMotionAudit(observation, intervals, stepNs, { start: modelStartOptions(identity, channelSpec) });
  const footprints = modelCollisionAudit();
  const observe = obs => { detector.observe(obs); queue.observe(obs); motion.observe(obs); };

  const folder = workDir ?? mkdtempSync(join(tmpdir(), "g15-cpp-"));
  const frames = createHash("sha256");
  const spawns = new Map();
  let signals = {};
  let safetyBrakes = 0;
  const countsReleases = coreClosedLoop.behaviour?.start_response?.mode === LOGNORMAL_POSITION_MODE;
  const releaseEvents = [];
  let last = null;
  try {
    writeCppPackage(packageManifestPath, folder, coreClosedLoop);
    await streamCore(cli, folder, (record, line) => {
      frames.update(line).update("\n");
      if (record.type !== "frame") return;
      const obs = record.observation;
      // The first frame and every 600th tick carry a full snapshot; the others only the groups that changed.
      signals = obs.signals_delta === true ? { ...signals, ...(obs.signals ?? {}) } : { ...(obs.signals ?? signals) };
      const full = { ...obs, signals };
      observe(full);
      if (obs.tick > 0) footprints.step(obs.agents);
      if (onFrame) onFrame(full, record.events);
      for (const event of record.events) {
        if (onEvent) onEvent(event, obs.tick);
        if (event.type === "safety_brake") safetyBrakes++;
        if (countsReleases && event.type === "queue_start_release") releaseEvents.push(event);
        if (event.type === "spawn") {
          const row = obs.agents.find(agent => agent.id === event.agent_id);
          const speed = row && Array.isArray(row.velocity_mps) ? Math.hypot(...row.velocity_mps) : null;
          spawns.set(event.agent_id, { request_tick: event.request_tick, tick: event.tick, admitted_mps: speed });
        }
      }
      last = { done: record.done, tick: obs.tick, pending: obs.pending };
    });
    if (!last?.done) throw new Error("G15 cpp run: the core stream ended before a done frame");
    if (last.tick !== duration) throw new Error(`G15 cpp run: the core stopped at tick ${last.tick}, the package runs ${duration}`);
    const admissions = scenario.arrivals.map(arrival => {
      const row = spawns.get(arrival.id);
      if (row && row.request_tick !== arrival.tick) throw new Error(`G15 cpp run: ${arrival.id} requested at ${arrival.tick} but admitted for ${row.request_tick}`);
      return { agent_id: arrival.id, type: arrival.type, request_s: (arrival.tick - 1) * stepNs / SECOND_NS,
        spawn_s: row ? (row.tick - 1) * stepNs / SECOND_NS : null, requested_mps: arrival.entry_speed_mps ?? 0,
        admitted_mps: finite(row?.admitted_mps) ? row.admitted_mps : null, binding: null, field_entry_mps: fieldEntry(identity.g15, arrival.id) };
    }).sort(byRequest);
    const pendingAtEnd = admissions.filter(row => row.spawn_s === null).length;
    const pendingInWorld = Object.values(last.pending).reduce((sum, n) => sum + n, 0);
    if (pendingAtEnd !== pendingInWorld) throw new Error(`G15 cpp run: ${pendingAtEnd} arrivals never admitted but the core reports ${pendingInWorld} pending`);
    const { entries, cohort } = cohortOf(detector.result());
    return assembleRun({ engine: "junction", clip: identity.clip, site: identity.site, dataRole: identity.dataRole, variant, seed,
      stepNs, durationTicks: duration, channels: channelSpec, observation, cohort, entries,
      summary: summarizeAmitPassages(cohort, stepNs, duration),
      discharge: measureAmitSignalDischarge(cohort, intervals, stepNs, [{ start_ns: 0, end_ns: duration * stepNs }]),
      queue: queue.result(), motion: motion.result(cohort),
      admissions, pendingAtEnd, collisions: footprints.result().unique_vehicle_pairs, safetyBrakes, framesSha256: frames.digest("hex"),
      startReleases: countsReleases ? countStartReleases(releaseEvents) : null });
  } finally {
    if (!keep && workDir === undefined) rmSync(folder, { recursive: true, force: true });
  }
}
