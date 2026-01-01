// A05 one-way co-simulation: SUMO drives demand around 春日路 × 民光東路,
// the core simulates the 300 m × 300 m detail zone from the same OSM snapshot.
//
//   node cosim/a05-oneway.mjs [--out DIR] [--seed 42] [--per-hour 300] [--demand-s 900]
//        [--motorcycle-share 0.35] [--signals core|sumo] [--permissive unknown|green] [--net joined|node] [--studio]
//        [--sumo PATH] [--netconvert PATH] [--no-frames] [--no-verify]

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "../research/corridor-package.mjs";
import { CorridorWorld, loadCorridorScenario } from "../research/corridor-world.mjs";
import { frameMessage, initialFrame, sceneMessage } from "../research/world-stream.mjs";
import { SumoBoundarySession } from "./boundary-transport.mjs";
import { OneWayBridge, outsideLanes, summarizeTrips } from "./bridge.mjs";
import { A05, createBoundaryScenario, setExternalSignals } from "./core-scenario.mjs";
import { createTrips, tripsXml } from "./demand.mjs";
import { indexCoreMap, laneTableJson, MATCH, matchLanes, summarizeMatch } from "./lane-map.mjs";
import { mapSignals, SignalFeed } from "./signals.mjs";
import { planSumoReturn, SumoReturnQueue } from "./return-traffic.mjs";
import { buildSumoNetwork } from "./sumo-net.mjs";
import { TraciClient, VAR } from "./traci.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_SUMO_BIN = "C:/Users/Z690/AppData/Local/Temp/junction-sumo-1.28.0/sumo-win64-1.28.0/bin";
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const round3 = value => Math.round(value * 1000) / 1000;
const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");

function sumoBinary(name, explicit) {
  if (explicit) return explicit;
  const home = process.env.SUMO_HOME;
  if (home && existsSync(join(home, "bin", `${name}.exe`))) return join(home, "bin", `${name}.exe`);
  if (home && existsSync(join(home, "bin", name))) return join(home, "bin", name);
  return `${DEFAULT_SUMO_BIN}/${name}.exe`;
}

class LineWriter {
  constructor(path) { this.stream = createWriteStream(path); this.hash = createHash("sha256"); this.lines = 0; }
  async write(record) {
    const line = JSON.stringify(record) + "\n";
    this.hash.update(line);
    this.lines++;
    if (!this.stream.write(line)) await once(this.stream, "drain");
  }
  async close() { this.stream.end(); await once(this.stream, "finish"); return this.hash.digest("hex"); }
}

async function replayHash(manifest, actions) {
  const child = spawn(process.execPath, [join(ROOT, "research", "corridor-cli.mjs"), manifest, "--actions", actions],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const hash = createHash("sha256");
  let lines = 0, stderr = "", tail = "";
  child.stdout.on("data", chunk => {
    hash.update(chunk);
    const text = tail + chunk.toString("utf8");
    lines += text.split("\n").length - 1;
    tail = text.slice(text.lastIndexOf("\n") + 1);
  });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const [code] = await once(child, "exit");
  return { exit_code: code, sha256: hash.digest("hex"), lines, ...(stderr && { stderr: stderr.slice(0, 2000) }) };
}

export async function runA05OneWay(options = {}) {
  const { seed = 42, perHour = 300, demandS = 900, motorcycleShare = 0.35, frames = true, verify = true,
    signals = "core", permissive = "unknown", netProfile = "joined", studio = false, sumoRoads = "full", routing = "core",
    entryMapping = "connector", bidirectional = false, control } = options;
  if (!["core", "sumo"].includes(signals) || !["unknown", "green"].includes(permissive)) throw new Error("Expected --signals core|sumo and --permissive unknown|green");
  if (!["full", "core"].includes(sumoRoads)) throw new Error("Expected --sumo-roads full|core");
  if (!["core", "legacy"].includes(routing)) throw new Error("Expected --routing core|legacy");
  if (!["connector", "direct"].includes(entryMapping)) throw new Error("Expected --entry-mapping connector|direct");
  if (control !== undefined && typeof control !== "function") throw new TypeError("Expected a synchronous co-simulation controller function");
  const out = resolve(options.out ?? join(ROOT, "cosim", "runs", `${stamp()}-a05-oneway-${signals}-s${seed}`));
  if (existsSync(out)) throw new Error(`Output directory already exists: ${out}`);
  await mkdir(join(out, "sumo"), { recursive: true });
  const sumo = sumoBinary("sumo", options.sumo);
  const netconvert = sumoBinary("netconvert", options.netconvert);
  const started = Date.now();

  const { scenario: built, area, origin } = await createBoundaryScenario();
  // Roads the core importer left out (e.g. two-way single-lane streets). `full` keeps them in SUMO and counts their
  // users (import gap); `core` removes them from SUMO too (same-topology baseline).
  const coreOmittedWays = (built.map.import_metadata?.diagnostics ?? []).filter(row => row.code === "shared_single_lane_omitted").map(row => row.way_id);
  const sumoNet = await buildSumoNetwork({ netconvert, snapshotPath: fileURLToPath(A05.snapshot), origin, directory: join(out, "sumo"),
    profile: netProfile, omitWays: sumoRoads === "core" ? coreOmittedWays : [] });
  const signalMap = signals === "sumo" ? mapSignals(built.map, sumoNet.network, matchLanes(indexCoreMap(built.map), sumoNet.network)) : null;
  const feed = signalMap ? new SignalFeed(signalMap, { permissive }) : null;
  if (feed) setExternalSignals(built, feed.ids);

  // Write the core package, then load it back so the live run and the offline replay use identical inputs.
  const manifestPath = await writeCorridorPackage(built, join(out, "core"));
  const scenario = await loadCorridorScenario(manifestPath);
  const dt = scenario.manifest.step_ns / 1e9;
  const core = indexCoreMap(scenario.map, { half: area.half_size_m ?? A05.half_m });
  const table = matchLanes(core, sumoNet.network, { half: entryMapping === "connector" ? area.half_size_m ?? A05.half_m : null });
  const match = summarizeMatch(core, table);
  await writeFile(join(out, "lane-map.json"), JSON.stringify({ match_parameters: MATCH, summary: match, ...laneTableJson(table) }, null, 1));
  if (signalMap) await writeFile(join(out, "signal-map.json"), JSON.stringify({ permissive, groups: signalMap }, null, 1));

  const demand = createTrips(sumoNet.network, { half: area.half_size_m ?? A05.half_m, seed, per_hour: perHour, duration_s: demandS,
    motorcycle_share: motorcycleShare });
  const tripsPath = join(out, "sumo", "trips.rou.xml");
  await writeFile(tripsPath, tripsXml(demand.trips));

  const sumoArgs = ["-n", "network.net.xml", "-r", "trips.rou.xml", "--step-length", String(dt), "--begin", "0",
    "--seed", String(seed), "--no-step-log", "--time-to-teleport", "-1", "--collision.action", "warn",
    "--tripinfo-output", "tripinfo.xml", "--statistic-output", "statistics.xml", "--duration-log.statistics", "true"];
  const actionsPath = join(out, "actions.jsonl");
  // Studio copy: the same core lines plus SUMO context lines (external_scene / external_frame) that the core ignores.
  const studioName = `${basename(out)}.jsonl`;
  const half = area.half_size_m ?? A05.half_m;
  const world = new CorridorWorld();
  const observation = world.reset(scenario);
  const custody = bidirectional ? new SumoReturnQueue(dt) : null;
  const bridge = new OneWayBridge({ core, table, network: sumoNet.network, step_s: dt, half,
    watchWays: sumoRoads === "full" ? coreOmittedWays : [],
    ...(custody && { planReturn: (vehicle, target) => planSumoReturn(sumoNet.network, vehicle.edges, target.edgeIndex,
      core.lanes.get(target.exit), vehicle.length, vehicle.vClass, vehicle.width) }),
    ...(routing === "core" && { planBoundaryArrival: row => world.planBoundaryArrival(row) }) });
  const violations = [];
  let sumoActive = true;
  let sumoEndTick = null;
  let peak = { active: 0, pending: 0 };
  let lastFrame, version, actions, replay, studioFile;
  const traci = await TraciClient.launch(sumo, sumoArgs, { cwd: join(out, "sumo") });
  // Everything after launch runs under the finally, so a setup error cannot leave SUMO running.
  try {
    version = await traci.version();
    await traci.subscribeSimulation([VAR.DEPARTED_IDS, VAR.ARRIVED_IDS, VAR.MIN_EXPECTED, VAR.TIME]);
    await feed?.subscribe(traci);
    const session = new SumoBoundarySession({ traci, bridge, world, custody, control, feed });
    actions = new LineWriter(actionsPath);
    replay = frames ? new LineWriter(join(out, "replay.jsonl")) : null;
    studioFile = studio ? new LineWriter(join(ROOT, "studio", "runs", studioName)) : null;
    for (const writer of [replay, studioFile]) await writer?.write(sceneMessage(scenario));
    await studioFile?.write({ type: "external_scene", source: "sumo", version: version.name,
      zone: { half_m: half, polygon_m: [[-half, -half, 0], [half, -half, 0], [half, half, 0], [-half, half, 0]] },
      lanes: outsideLanes(sumoNet.network, half) });
    for (const writer of [replay, studioFile]) await writer?.write(initialFrame(observation));

    for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
      if (sumoActive) {
        const simulation = await session.advanceSumo(tick);
        const expected = simulation[VAR.MIN_EXPECTED];
        // With SUMO-driven signals, keep SUMO's clock running until the core zone has drained too.
        const coreBusy = feed && (control !== undefined || lastFrame && (lastFrame.observation.agents.length > 0 ||
          Object.values(lastFrame.observation.pending).some(count => count > 0)));
        if (!custody && expected === 0 && bridge.vehicles.size === 0 && !coreBusy) { sumoActive = false; sumoEndTick = tick; }
      }
      const { frame, action, check } = await session.stepJunction(lastFrame?.observation ?? observation,
        { sumoStopped: sumoEndTick !== null && tick > sumoEndTick });
      if (check.problems.length && violations.length < 20) violations.push(check);
      peak = { active: Math.max(peak.active, check.active), pending: Math.max(peak.pending, check.pending) };
      await actions.write(action);
      await replay?.write(frameMessage(frame));
      if (studioFile) {
        await studioFile.write(frameMessage(frame));
        if (sumoActive) await studioFile.write({ type: "external_frame", tick, agents: bridge.externalAgents() });
      }
      lastFrame = frame;
      if (!sumoActive && check.active === 0 && check.pending === 0 && !replay && !verify && control === undefined) break;
    }
  } catch (error) {
    await Promise.allSettled([actions?.close(), replay?.close(), studioFile?.close()]);
    throw error;
  } finally {
    await traci.close().catch(() => {});
  }
  const actionsSha = await actions.close();
  const replaySha = await replay?.close();
  if (studioFile) {
    await studioFile.close();
    await writeFile(join(ROOT, "studio", "runs", studioName.replace(/\.jsonl$/, ".run.json")),
      JSON.stringify({ osm: "research/fixtures/place-a05/osm.json", cosim_report: relative(ROOT, join(out, "report.json")).replaceAll("\\", "/") }, null, 2));
  }

  const trips = summarizeTrips(bridge.trips, dt);
  const unfinished = [...bridge.trips.values()].filter(trip => trip.core_exit_tick === null && trip.core_removed === undefined)
    .map(trip => trip.core_id);
  const skipReasons = Object.fromEntries(Object.entries(Object.groupBy(bridge.skips, skip => skip.reason)).map(([key, list]) => [key, list.length]));
  const offline = verify && frames ? await replayHash(manifestPath, actionsPath) : null;
  const finalPending = Object.values(lastFrame.observation.pending).reduce((sum, count) => sum + count, 0);
  const report = {
    experiment: custody ? "a05-sumo-bidirectional-v1" : "a05-sumo-oneway-v1",
    created_at: new Date().toISOString(),
    elapsed_s: Math.round((Date.now() - started) / 100) / 10,
    site: { input: A05.site, half_size_m: A05.half_m, origin, snapshot: relative(ROOT, fileURLToPath(A05.snapshot)).replaceAll("\\", "/"),
      snapshot_sha256: sumoNet.osm.snapshot_sha256 },
    core: { manifest: relative(out, manifestPath).replaceAll("\\", "/"), scenario_id: scenario.manifest.scenario_id,
      duration_ticks: scenario.manifest.duration_ticks, step_s: dt,
      signals: feed ? { source: "sumo", permissive_g: permissive, external_groups: feed.ids.length,
        core_plan_groups: scenario.map.signal_groups.length - feed.ids.length, sumo_tls_read: feed.tls.length,
        unmapped: signalMap.filter(group => !group.mapped).map(group => group.id), groups: feed.summary(dt) }
        : { source: "core synthetic sequential plan (no external groups)" },
      lanes: scenario.map.lanes.length, entries: core.entries.length, exits: core.exits.length,
      interior_sources_ignored: core.interior.entries, interior_sinks_ignored: core.interior.exits, isolated_lanes_ignored: core.interior.isolated },
    sumo: { version: version.name, traci_api: version.api, args: sumoArgs, net_sha256: sumoNet.net.sha256,
      edges: sumoNet.network.edges.size, lanes: sumoNet.network.lanes.size, traffic_lights: sumoNet.network.tls.size,
      netconvert: sumoNet.netconvert, end_tick: sumoEndTick },
    lane_match: match,
    demand: { seed, per_hour: perHour, duration_s: demandS, motorcycle_share: motorcycleShare, trips: demand.trips.length,
      od_pairs: demand.pairs, fringe_sources: demand.sources, fringe_sinks: demand.sinks,
      by_type: Object.fromEntries(Object.entries(Object.groupBy(demand.trips, trip => trip.type)).map(([key, list]) => [key, list.length])) },
    totals: bridge.totals,
    handoff: { routing, entry_mapping: entryMapping, connector_entries: trips.connector_entries,
      skipped: bridge.skips.length, skipped_vehicles: new Set(bridge.skips.map(skip => skip.sumo_id)).size, skip_reasons: skipReasons,
      open_crossings: bridge.openCrossings(),
      // Bookkeeping identity (every crossing ends in a hand-off, a skip, or is still open). It does not check SUMO ground truth;
      // the two counts after it are the SUMO-side diagnostics.
      crossed_equals_handled: bridge.totals.crossed === bridge.totals.submitted + bridge.totals.rejected +
        bridge.skips.filter(skip => skip.reason !== "rejected_by_core").length + bridge.openCrossings(),
      handed_after_skip: [...bridge.trips.values()].filter(trip => bridge.skips.some(skip => skip.sumo_id === trip.sumo_id && skip.tick < trip.handoff_tick)).length,
      ...(!custody && { handed_without_sumo_exit_end: [...bridge.trips.values()].filter(trip => trip.sumo_exit !== "front_at_exit_end").length }),
      inside_zone_without_entry: bridge.unseen },
    import_gap: { sumo_roads: sumoRoads, core_omitted_ways: coreOmittedWays,
      ...(sumoRoads === "core" ? { removed_from_sumo: coreOmittedWays }
        : { sumo_vehicles_on_core_omitted_ways: bridge.onWatchedWays.size,
          share_of_departed: bridge.totals.departed ? round3(bridge.onWatchedWays.size / bridge.totals.departed) : null,
          vehicles: [...bridge.onWatchedWays].map(([sumo_id, tick]) => ({ sumo_id, tick })) }) },
    end_state: { tick: lastFrame.observation.tick, core_active: lastFrame.observation.agents.length, core_pending: finalPending,
      unfinished_trips: unfinished.length, peak_active: peak.active, peak_pending: peak.pending },
    conservation: { checked_ticks: lastFrame.observation.tick, violations },
    trips,
    outputs: { actions: { path: "actions.jsonl", lines: actions.lines, sha256: actionsSha },
      ...(replay && { replay: { path: "replay.jsonl", lines: replay.lines, sha256: replaySha } }),
      ...(studioFile && { studio: { path: `studio/runs/${studioName}`, lines: studioFile.lines } }) },
    offline_replay: offline && { ...offline, identical: offline.exit_code === 0 && offline.sha256 === replaySha },
    ...(custody && { return_to_sumo: { inserted: custody.completed.length, waiting: custody.waiting, receipts: custody.completed,
      core_owned: custody.coreCount, exterior_active: bridge.vehicles.size, receiving_policy: "per-sumo-lane-adaptive-speed" } }),
    passed: null,
    drained: null,
  };
  // Protocol checks only. Whether the zone drains in time is a model outcome, reported separately.
  report.passed = violations.length === 0 && report.handoff.crossed_equals_handled && bridge.totals.submitted > 0 &&
    bridge.totals.rejected === 0 && (!offline || report.offline_replay.identical);
  report.drained = unfinished.length === 0 && finalPending === 0 && report.end_state.core_active === 0 &&
    (!custody || custody.waitingCount === 0 && bridge.vehicles.size === 0);
  await writeFile(join(out, "trips.json"), JSON.stringify({ trips: [...bridge.trips.values()], skips: bridge.skips }, null, 1));
  await writeFile(join(out, "report.json"), JSON.stringify(report, null, 2));
  return { out, report };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: {
      out: { type: "string" }, seed: { type: "string" }, "per-hour": { type: "string" }, "demand-s": { type: "string" },
      "motorcycle-share": { type: "string" }, sumo: { type: "string" }, netconvert: { type: "string" },
      signals: { type: "string" }, permissive: { type: "string" }, net: { type: "string" }, studio: { type: "boolean" },
      "sumo-roads": { type: "string" }, routing: { type: "string" }, "entry-mapping": { type: "string" },
      bidirectional: { type: "boolean" }, "no-frames": { type: "boolean" }, "no-verify": { type: "boolean" } } });
    const number = (value, fallback) => value === undefined ? fallback : Number(value);
    const { out, report } = await runA05OneWay({ out: values.out, seed: number(values.seed, 42), perHour: number(values["per-hour"], 300),
      demandS: number(values["demand-s"], 900), motorcycleShare: number(values["motorcycle-share"], 0.35),
      sumo: values.sumo, netconvert: values.netconvert, frames: !values["no-frames"], verify: !values["no-verify"],
      signals: values.signals ?? "core", permissive: values.permissive ?? "unknown", netProfile: values.net ?? "joined", studio: Boolean(values.studio),
      sumoRoads: values["sumo-roads"] ?? "full", routing: values.routing ?? "core", entryMapping: values["entry-mapping"] ?? "connector",
      bidirectional: values.bidirectional === true });
    const { totals, handoff, end_state, conservation, trips, offline_replay, passed, drained, import_gap, return_to_sumo } = report;
    console.log(JSON.stringify({ out, passed, drained, totals, handoff, import_gap, end_state, violations: conservation.violations.length,
      zone_time: { core: trips.core_zone_time_s, sumo: trips.sumo_zone_time_s, ratio: trips.total_time_ratio_core_over_sumo },
      offline_replay, ...(return_to_sumo && { returned_to_sumo: return_to_sumo.inserted, pending_return: return_to_sumo.waiting }) }, null, 2));
    if (!passed) process.exitCode = 2;
  } catch (error) {
    console.error(error.stack ?? error.message);
    process.exitCode = 1;
  }
}
