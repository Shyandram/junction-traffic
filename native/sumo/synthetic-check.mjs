import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { arch, cpus, platform } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createInterface } from "node:readline";
import { parseArgs, promisify } from "node:util";
import { VEHICLE_TYPES } from "../../cosim/demand.mjs";
import { parseNet } from "../../cosim/sumo-net.mjs";
import { corridorVehicleFootprint } from "../../research/corridor-world.mjs";
import { readJsonLines } from "../../research/replay.mjs";
import { writeLibsumoTraceReplay } from "../../research/sumo-native-replay.mjs";
import { exportSumoReplayMap } from "../../research/sumo-site.mjs";
import { loadYingcaiSumoTools } from "../../research/yingcai-sumo.mjs";

const run = promisify(execFile);
const stepNs = 100_000_000, ticks = 1801, stride = 5, seed = 42;
const hash = content => createHash("sha256").update(content).digest("hex");
async function fileHash(path) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest("hex");
}
const withoutComments = content => content.replace(/<!--[^]*?-->/g, "");
const attrs = text => Object.fromEntries([...text.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
const xml = (tag, rows) => `<${tag}>\n  ${rows.join("\n  ")}\n</${tag}>\n`;

function makeFixture(junctions) {
  const nodes = [], edges = [], connections = [], routeDefinitions = [], programs = [], departures = [];
  for (let i = 0; i < junctions; i++) {
    const x = 260 * (i + 1);
    const center = `j${i}`;
    for (const [name, dx, y] of [["w", -100, 100], ["e", 100, 100], ["s", 0, 0], ["n", 0, 200]]) {
      nodes.push(`<node id="${center}${name}" x="${x + dx}" y="${y}"/>`);
    }
    nodes.push(`<node id="${center}" type="traffic_light" x="${x}" y="100"/>`);
    for (const [approach, from, to] of [[0, "w", "e"], [1, "s", "n"]]) {
      const edge = 4 * i + 2 * approach + 1;
      edges.push(`<edge id="${edge}" from="${center}${from}" to="${center}" speed="13.9" width="3.2"/>`);
      edges.push(`<edge id="${edge + 1}" from="${center}" to="${center}${to}" speed="13.9" width="3.2"/>`);
      connections.push(`<connection from="${edge}" to="${edge + 1}" fromLane="0" toLane="0" tl="${center}" linkIndex="${approach}"/>`);
      routeDefinitions.push(`<route id="r${edge}" edges="${edge} ${edge + 1}"/>`);
      for (let car = 0; car < 150; car++) {
        const id = `v${edge}-${car}`, type = (car + i + approach) % 3 === 0 ? "motorcycle" : "car";
        const depart = (car * 9 + 2 * approach + i) / 10;
        departures.push({ id, depart, type, edge });
      }
    }
    programs.push(`<tlLogic id="${center}" type="static" programID="verify" offset="${i % 5}">\n` +
      '    <phase duration="16" state="Gr"/><phase duration="3" state="yr"/><phase duration="1" state="rr"/>\n' +
      '    <phase duration="16" state="rG"/><phase duration="3" state="ry"/><phase duration="1" state="rr"/>\n  </tlLogic>');
  }
  departures.sort((a, b) => a.depart - b.depart || a.edge - b.edge);
  const types = Object.entries(VEHICLE_TYPES).map(([type, { vClass }]) => {
    const { length_m, width_m } = corridorVehicleFootprint(type);
    return `<vType id="${type}" vClass="${vClass}" length="${length_m}" width="${width_m}" speedFactor="1" sigma="0"/>`;
  });
  const trips = departures.map(({ id, depart, type, edge }) =>
    `<vehicle id="${id}" depart="${depart.toFixed(1)}" type="${type}" route="r${edge}"/>`);
  return { files: { "nodes.xml": xml("nodes", nodes), "edges.xml": xml("edges", edges),
    "connections.xml": xml("connections", connections), "programs.xml": xml("tlLogics", programs),
    "trips.rou.xml": xml("routes", [...types, ...routeDefinitions, ...trips]) },
    vehicles: new Map(departures.map(({ id, type }) => [id, { request: { id, type } }])) };
}

async function* fcdFrames(path) {
  const file = createReadStream(path, { encoding: "utf8" });
  let frame;
  for await (const line of createInterface({ input: file, crlfDelay: Infinity })) {
    const row = line.trim();
    if (row.startsWith("<timestep ")) {
      // Standalone outputs during a step. libsumo snapshots immediately after it.
      frame = { tick: Math.round(Number(attrs(row).time) * 10) + 1, vehicles: new Map() };
    } else if (row.startsWith("<vehicle ")) {
      assert.ok(frame, "Standalone FCD vehicle outside a timestep");
      const { id, lane, pos, x, y, angle, speed, z = 0 } = attrs(row);
      assert.ok(id && lane && !frame.vehicles.has(id), `Invalid standalone FCD vehicle ${id}`);
      frame.vehicles.set(id, [lane, ...[pos, x, y, z, angle, speed].map(Number)]);
    }
    if (row === "</timestep>" || (row.startsWith("<timestep ") && row.endsWith("/>"))) {
      yield frame;
      frame = undefined;
    }
  }
  assert.equal(frame, undefined, "Incomplete FCD frame");
}

function routeLifecycle(routeXml, vehicles) {
  const seen = new Set(), departed = new Map(), arrived = new Map();
  const add = (index, time, id) => {
    if (time === undefined || Number(time) < 0) return;
    const tick = Math.round(Number(time) * 10) + 1;
    assert.ok(tick > 0 && tick <= ticks, `Unexpected lifecycle time for ${id}: ${time}`);
    if (!index.has(tick)) index.set(tick, []);
    index.get(tick).push(id);
  };
  for (const row of routeXml.matchAll(/<vehicle\b([^>]*)>/g)) {
    const { id, depart, arrival, type } = attrs(row[1]);
    assert.ok(vehicles.get(id)?.request.type === type && !seen.has(id), `Invalid standalone route row: ${id}`);
    seen.add(id);
    add(departed, depart, id);
    add(arrived, arrival, id);
  }
  return { departed, arrived };
}

function statistics(xmlContent, requested) {
  const row = name => attrs(xmlContent.match(new RegExp(`<${name}\\b([^>]*)/>`))?.[1] ?? "");
  const { loaded, inserted, running, waiting } = row("vehicles");
  const { collisions } = row("safety");
  assert.equal(Number(loaded), requested, "All synthetic demand must be loaded");
  assert.equal(Number(inserted) + Number(waiting), requested, "SUMO vehicle count does not reconcile");
  assert.equal(Number(collisions), 0, "Synthetic fixture collision");
  assert.equal(Number(row("teleports").total), 0, "Synthetic fixture teleport");
  assert.equal(Number(row("performance").end), ticks * stepNs / 1e9, "Standalone and native must finish at the intended time");
  return { departed: Number(inserted), active: Number(running), waiting: Number(waiting),
    arrived: Number(inserted) - Number(running), collisions: 0 };
}

function signalFrames(text, junctions) {
  const frames = Array.from({ length: ticks + 1 }, () => ({}));
  for (const row of text.matchAll(/<tlsState\b([^>]*)\/>/g)) {
    const { time, id, state } = attrs(row[1]);
    const tick = Math.round(Number(time) * 10) + 1;
    assert.ok(frames[tick] && !Object.hasOwn(frames[tick], id), `Invalid standalone signal at tick ${tick}: ${id}`);
    frames[tick][id] = state;
  }
  assert.ok(frames.slice(1).every(frame => Object.keys(frame).length === junctions), "Missing standalone signal observations");
  return frames;
}

async function checkParity(nativePath, standalonePath, routeXml, signals, vehicles) {
  const lifecycle = routeLifecycle(routeXml, vehicles);
  let comparisons = 0, samples = 0, maxError = 0, tick = 0;
  const fcd = fcdFrames(standalonePath);
  try {
    for await (const row of readJsonLines(nativePath)) {
      if (row.engine) continue;
      assert.equal(row.tick, tick++);
      assert.deepEqual(row.departed, (lifecycle.departed.get(row.tick) ?? []).sort(), `Departures at tick ${row.tick}`);
      assert.deepEqual(row.arrived, (lifecycle.arrived.get(row.tick) ?? []).sort(), `Arrivals at tick ${row.tick}`);
      if (row.tick === 0) {
        assert.deepEqual(row.vehicles, []);
        continue;
      }
      assert.deepEqual(row.tls_by_id, signals[row.tick], `Signals at tick ${row.tick}`);
      const { value: frame } = await fcd.next();
      assert.equal(frame?.tick, row.tick, `Standalone FCD time at tick ${row.tick}`);
      if (!row.vehicles) continue;
      assert.equal(frame.vehicles.size, row.vehicles.length, `Observed vehicle count at tick ${row.tick}`);
      for (const [id, lane, ...pose] of row.vehicles) {
        const expected = frame.vehicles.get(id);
        assert.equal(lane, expected?.[0], `Lane for ${id} at tick ${row.tick}`);
        for (let i = 0; i < 6; i++) {
          const error = Math.abs(pose[i] - expected[1 + i]);
          assert.ok(error <= 1e-7, `Pose field ${i} for ${id} at tick ${row.tick}: ${pose[i]} versus ${expected[1 + i]}`);
          maxError = Math.max(maxError, error);
        }
        comparisons++;
      }
      samples++;
    }
    assert.equal(tick, ticks + 1);
    assert.ok((await fcd.next()).done, "Standalone FCD contains an extra timestep");
  } finally {
    await fcd.return();
  }
  assert.ok(comparisons > 0 && samples === Math.floor(ticks / stride) + 1);
  return { standalone_samples: samples, matched_signal_observations: (signals.length - 1) * junctions,
    matched_vehicle_observations: comparisons, maximum_fcd_absolute_error: maxError };
}

const { values } = parseArgs({ options: { native: { type: "string" }, sumo: { type: "string" },
  netconvert: { type: "string" }, out: { type: "string" }, junctions: { type: "string", default: "4" } } });
assert.ok(values.native && values.out, "Pass --native EXECUTABLE --out NEW_DIRECTORY [--sumo EXECUTABLE] [--netconvert EXECUTABLE]");
const junctions = Number(values.junctions);
assert.ok(Number.isSafeInteger(junctions) && junctions >= 1 && junctions <= 16, "Expected 1–16 synthetic junctions");
const root = resolve(values.out);
await mkdir(root);
const { binaries, versions } = await loadYingcaiSumoTools(values);
const { files, vehicles } = makeFixture(junctions);
await Promise.all(Object.entries(files).map(([name, text]) => writeFile(join(root, name), text)));
async function invoke(executable, args, folder, name) {
  try {
    const { stdout, stderr } = await run(executable, args, { cwd: folder, windowsHide: true, maxBuffer: 8 << 20 });
    await writeFile(join(folder, `${name}.log`), stdout + stderr);
  } catch (error) {
    await writeFile(join(folder, `${name}.log`), (error.stdout ?? "") + (error.stderr ?? ""));
    throw new Error(`${name} failed: ${error.stderr || error.message}`, { cause: error });
  }
}
await invoke(binaries.netconvert, ["--node-files", "nodes.xml", "--edge-files", "edges.xml", "--connection-files", "connections.xml",
  "--tllogic-files", "programs.xml", "--offset.disable-normalization", "--precision", "8", "--xml-validation", "never", "-o", "network.net.xml"],
root, "netconvert");
const networkXml = withoutComments(await readFile(join(root, "network.net.xml"), "utf8"));
const coordinate_frame = { axes: "ENU", origin: { lat_deg: 0, lon_deg: 0, height_m: 0 } };
const { map, locations, signalSnapshot } = exportSumoReplayMap(parseNet(networkXml), new Map(), coordinate_frame);
assert.equal(map.signal_groups.length, 2 * junctions);
const manifest = { schema_version: "0.1", scenario_id: `synthetic-libsumo-${junctions}j`, site_id: "synthetic",
  coordinate_frame, step_ns: stepNs, duration_ticks: ticks, closed_loop: { model: "synthetic-libsumo" } };
const options = ["-n", "../network.net.xml", "-r", "../trips.rou.xml", "--end", (ticks / 10).toFixed(1), "--step-length", "0.1",
  "--seed", String(seed), "--xml-validation", "never", "--no-step-log", "--time-to-teleport", "-1", "--max-depart-delay", "-1",
  "--collision.action", "warn", "--collision.check-junctions", "--precision", "8", "--statistic-output", "statistics.xml",
  "--vehroute-output", "routes.xml", "--vehroute-output.exit-times", "--vehroute-output.write-unfinished", "--vehroute-output.sorted"];
const folders = Object.fromEntries(["profiled", "repeat", "standalone"].map(name => [name, join(root, name)]));
await Promise.all(Object.values(folders).map(folder => mkdir(folder)));
const native = resolve(values.native);
const nativeArgs = [String(ticks), String(stride), "native-steps.jsonl", "*"];
await writeFile(join(folders.standalone, "observe-signals.xml"), xml("additional",
  Array.from({ length: junctions }, (_, i) => `<timedEvent type="SaveTLSStates" source="j${i}" dest="signals.xml"/>`)));
await invoke(native, [...nativeArgs, "--profile", "profile.json", "--", ...options], folders.profiled, "libsumo");
await invoke(native, [...nativeArgs, "--", ...options], folders.repeat, "libsumo");
await invoke(binaries.sumo, [...options, "--additional-files", "observe-signals.xml",
  "--fcd-output", "fcd.xml", "--fcd-output.attributes", "x,y,z,angle,speed,pos,lane"],
  folders.standalone, "sumo");
const totalsByRun = [];
const routeRows = [];
for (const folder of Object.values(folders)) {
  const routeXml = withoutComments(await readFile(join(folder, "routes.xml"), "utf8"));
  routeRows.push(routeXml.trim());
  totalsByRun.push(statistics(withoutComments(await readFile(join(folder, "statistics.xml"), "utf8")), vehicles.size));
}
const [routeXml, ...routeCopies] = routeRows;
assert.ok(routeCopies.every(copy => copy === routeXml), "Native, repeat and standalone SUMO routes differ");
const [totals, ...totalsCopies] = totalsByRun;
for (const copy of totalsCopies) assert.deepEqual(copy, totals);
const playback = [];
const replayStart = performance.now();
for (const folder of [folders.profiled, folders.repeat]) {
  playback.push(await writeLibsumoTraceReplay({ scenario: { manifest, map }, folder, stride, vehicles, locations, signalSnapshot, totals }));
}
const pairedReplayMs = performance.now() - replayStart;
assert.deepEqual(playback[0], playback[1], "Profiling changed native trace or replay content");
const tracePath = join(folders.profiled, "native-steps.jsonl");
const rawTraceHash = await fileHash(tracePath);
assert.equal(rawTraceHash, await fileHash(join(folders.repeat, "native-steps.jsonl")), "Raw traces are not byte-identical");
const parity = await checkParity(tracePath, join(folders.standalone, "fcd.xml"), routeXml,
  signalFrames(await readFile(join(folders.standalone, "signals.xml"), "utf8"), junctions), vehicles);
const timing = JSON.parse(await readFile(join(folders.profiled, "profile.json"), "utf8"));
assert.equal(timing.ticks, ticks);
assert.equal(timing.sample_stride_ticks, stride);
assert.equal(timing.trace_bytes, (await stat(tracePath)).size);
assert.ok(timing.wall_ms > 0 && timing.startup_ms >= 0 && timing.trace_close_ms >= 0 && timing.shutdown_ms >= 0);
assert.ok(timing.peak_rss_bytes === null || Number.isSafeInteger(timing.peak_rss_bytes) && timing.peak_rss_bytes > 0);
assert.equal(timing.simulation_step_ms.samples, ticks);
assert.equal(timing.events_and_signals_ms.samples, ticks + 1);
assert.equal(timing.vehicle_sample_ms.samples, playback[0].sampled);
for (const key of ["simulation_step_ms", "events_and_signals_ms", "vehicle_sample_ms"]) {
  const { p50, p95, p99, total } = timing[key];
  assert.ok(0 <= p50 && p50 <= p95 && p95 <= p99 && p99 <= total, `Invalid profile distribution for ${key}`);
}
const report = { seed, junctions, versions, network_sha256: hash(networkXml.trim()), demand_sha256: hash(files["trips.rou.xml"]),
  route_sha256: hash(routeXml), requested: vehicles.size, ...totals, ...parity, replay: playback[0],
  raw_trace_sha256: rawTraceHash };
const benchmark = { host: { platform: platform(), arch: arch(), cpu: cpus()[0]?.model, node: process.version },
  simulated_seconds_per_wall_second: ticks * stepNs / 1e6 / timing.wall_ms,
  paired_replay_conversion_ms: pairedReplayMs, replay_bytes: (await stat(join(folders.profiled, "replay.jsonl"))).size };
await writeFile(join(root, "report.json"), JSON.stringify(report, null, 2) + "\n");
await writeFile(join(root, "benchmark.json"), JSON.stringify({ ...benchmark, timing }, null, 2) + "\n");
console.log(JSON.stringify({ ...report, benchmark, timing }, null, 2));
