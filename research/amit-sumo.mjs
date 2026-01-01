import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

import { parseNet } from "../cosim/sumo-net.mjs";
import { amitParallelPackageSha256 } from "./amit-calibration.mjs";
import { createAmitDischargeObserver } from "./amit-discharge-observer.mjs";
import { compareAmitPassages, summarizeAmitPassages, summarizeAmitRequestedPassages } from "./amit-holdout.mjs";
import { compareAmitQueues, createAmitQueueAudit } from "./amit-queue-audit.mjs";
import { compareAmitSignalAcceptance, measureAmitSignalDischarge } from "./amit-signal-acceptance.mjs";
import { createAmitSignalMotionAudit } from "./amit-signal-motion.mjs";
import { corridorVehicleFootprint, loadCorridorScenario } from "./corridor-world.mjs";
import { createDirectedLineObserver } from "./directed-line-observer.mjs";
import { requireValid } from "./road-map.mjs";
import { readJson } from "./scene-input.mjs";
import { loadYingcaiSumoTools } from "./yingcai-sumo.mjs";

const exec = promisify(execFile);
const sha256 = value => createHash("sha256").update(value).digest("hex");
const classes = { car: "passenger", motorcycle: "motorcycle" };
const zeroByType = () => ({ car: 0, motorcycle: 0 });
const clockValue = (index, milliseconds) => index * milliseconds / 1000;
const shape = points => points.map(point => point.map(axis => axis.toFixed(9)).join(",")).join(" ");
const xml = (root, rows) => `<${root}>\n${rows.map(row => `  ${row}`).join("\n")}\n</${root}>\n`;
const attributes = text => Object.fromEntries([...text.matchAll(/([\w:.]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
const distance = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const length = points => points.slice(1).reduce((sum, point, i) => sum + distance(points[i], point), 0);
const midpoint = (a, b) => a.map((value, axis) => (value + b[axis]) / 2);
const noComments = text => text.replace(/<!--[^]*?-->/g, "");

export function buildAmitSumoModel(scenario) {
  const { map, manifest, arrivals, signalIntervals } = scenario;
  const { step_ns, duration_ticks } = manifest;
  const { bands, monitoring, desired_mps } = manifest.closed_loop?.study ?? {};
  const channelCount = map.movements.length;
  const single = channelCount === 1 && manifest.source?.derived === "single-through-boundary-demand-v1";
  requireValid((single || channelCount === 2 && bands?.stopBreaks?.length === 3) &&
    monitoring && map.lanes.length === 2 * channelCount &&
    !map.lane_change_zones?.length && !manifest.closed_loop.queue_start_response && !map.crosswalks?.length &&
    !scenario.closures?.length && !scenario.signalFaults?.length && !scenario.parking,
  "Expected a single- or two-channel AMIT through package with no additional traffic policies");
  const stepMs = Math.round(step_ns / 1e6);
  const speedScale = step_ns / (stepMs * 1e6);
  requireValid(stepMs >= 1 && Object.keys(classes).every(type => Number.isFinite(desired_mps?.[type]) && desired_mps[type] > 0),
    "Invalid AMIT clock or desired speeds");
  const midpointFor = key => midpoint(...monitoring[key].line_m);
  const stop = midpointFor("stop");
  const [dx, dy] = monitoring.stop.direction_xy;
  const lateral = point => dx * (point[1] - stop[1]) - dy * (point[0] - stop[0]);
  const byId = new Map(map.lanes.map(lane => [lane.id, lane]));
  const movements = map.movements.toSorted((a, b) => lateral(a.path_m[0]) - lateral(b.path_m[0]));
  requireValid(single || lateral(movements[0].path_m.at(-1)) < lateral(movements[1].path_m.at(-1)), "AMIT through channels reverse order");
  const laneFor = id => {
    const lane = byId.get(id);
    return single && lane ? { width_m: 3.2, ...lane } : lane;
  };
  const lanes = { in: movements.map(row => laneFor(row.incoming_lane_id)), out: movements.map(row => laneFor(row.outgoing_lane_id)) };
  requireValid(new Set([...lanes.in, ...lanes.out]).size === 2 * channelCount && Object.values(lanes).flat().every(lane =>
    lane && lane.centerline_m.every(point => point[2] === 0) && lane.allowed_types.some(type => Object.hasOwn(classes, type))),
  "Expected distinct flat AMIT lanes with motor vehicle access");
  const maxSpeed = Math.max(...Object.values(desired_mps)) * speedScale;
  const center = (edge, end) => single ? lanes[edge][0].centerline_m.at(end) :
    midpoint(...lanes[edge].map(lane => lane.centerline_m.at(end)));
  const stopNode = midpoint(center("in", -1), center("out", 0));
  const stretch = ([a, b]) => [-2, 3].map(fraction => a.map((value, axis) => value + fraction * (b[axis] - value)));
  const crossSection = (edge, end) => {
    if (!single) return stretch(lanes[edge].map(lane => lane.centerline_m.at(end)));
    const [x, y] = center(edge, end);
    const half = lanes[edge][0].width_m / 2;
    return [[x - dy * half, y + dx * half, 0], [x + dy * half, y - dx * half, 0]];
  };
  const junctionShape = [...crossSection("in", -1), ...crossSection("out", 0).reverse()];
  const node = (id, [x, y], type, outline) => `<node id="${id}" x="${x}" y="${y}" type="${type}" shape="${shape(outline)}"/>`;
  const edge = (id, from, to) => `<edge id="${id}" from="${from}" to="${to}" numLanes="${channelCount}" speed="${maxSpeed}" spreadType="center">\n` +
    lanes[id].map((lane, index) => `    <lane index="${index}" shape="${shape(lane.centerline_m)}" width="${lane.width_m}" ` +
      `allow="${lane.allowed_types.filter(type => Object.hasOwn(classes, type)).map(type => classes[type]).join(" ")}"/>`).join("\n") + "\n  </edge>";
  const connection = index => `from="in" to="out" fromLane="${index}" toLane="${index}"`;
  const intervals = signalIntervals.filter(row => row.signal_group_id === monitoring.signal_group_id);
  requireValid(intervals.some(row => row.state === "green"), "Expected AMIT through signal intervals");
  const originalSignals = Array(duration_ticks + 1).fill(null);
  const phases = [];
  const codes = { green: "G", yellow: "y", red: "r" };
  for (const row of intervals) originalSignals.fill(row.state, row.tick, Math.min(row.until_tick, duration_ticks + 1));
  for (const indication of originalSignals) {
    const state = (codes[indication] ?? "r").repeat(channelCount);
    if (phases.at(-1)?.state === state) phases.at(-1).ticks++;
    else phases.push({ ticks: 1, state });
  }
  const requests = new Map(arrivals.map((row, index) => [`v${index}`, row]));
  requireValid([...requests.values()].every(request => {
    const index = lanes.in.findIndex(lane => lane.id === request.start_lane_id);
    return index >= 0 && lanes.out[index].id === request.end_lane_id && Object.hasOwn(classes, request.type) &&
      lanes.in[index].allowed_types.includes(request.type) && lanes.out[index].allowed_types.includes(request.type) &&
      request.desired_mps === desired_mps[request.type] && Number.isFinite(request.entry_speed_mps) && request.entry_speed_mps >= 0 &&
      Number.isSafeInteger(request.tick) && request.tick >= 1 && request.tick <= duration_ticks &&
      Number.isFinite(request.entry_front_s_m) && request.entry_front_s_m > 1e-5 && request.entry_front_s_m < length(lanes.in[index].centerline_m);
  }), "Expected unchanged AMIT through requests in their assigned lanes");
  return { stepNs: step_ns, duration: duration_ticks, stepMs, speedScale, requests, lanes, movements,
    monitoring, desired_mps, intervals, originalSignals, phases, stopBreaks: bands?.stopBreaks,
    files: {
      "node.nod.xml": xml("nodes", [node("start", center("in", 0), "dead_end", crossSection("in", 0)),
        node("stop", stopNode, "traffic_light", junctionShape), node("end", center("out", -1), "dead_end", crossSection("out", -1))]),
      "edge.edg.xml": xml("edges", [edge("in", "start", "stop"), edge("out", "stop", "end")]),
      "connect.con.xml": xml("connections", movements.map((row, i) =>
        `<connection ${connection(i)} speed="${maxSpeed}" shape="${shape(row.path_m)}"/>`)),
      "signal.tll.xml": xml("tlLogics", ['<tlLogic id="stop" type="static" programID="0" offset="0">',
        ...phases.map(({ ticks, state }) => `  <phase duration="${clockValue(ticks, stepMs)}" state="${state}"/>`),
        "</tlLogic>", ...movements.map((_, i) => `<connection ${connection(i)} tl="stop" linkIndex="${i}"/>`)]),
    },
  };
}

function verifyNetwork(model, net) {
  function checkShape(actual, expected, id) {
    requireValid(actual.length === expected.length && actual.every((point, i) => distance(point, expected[i]) < 1e-5),
      `SUMO changed the measured geometry of ${id}`);
  }
  const channelCount = model.movements.length;
  requireValid(net.edges.get("in")?.lanes.length === channelCount && net.edges.get("out")?.lanes.length === channelCount,
    "SUMO changed the number of AMIT lanes");
  for (const [edge, lanes] of Object.entries(model.lanes)) for (const [index, expected] of lanes.entries()) {
    const actual = net.lanes.get(`${edge}_${index}`);
    checkShape(actual.shape, expected.centerline_m, expected.id);
    requireValid(Math.abs(actual.width - expected.width_m) < 1e-5, `SUMO changed lane width of ${expected.id}`);
  }
  const connections = net.connections.filter(row => row.from === "in");
  requireValid(connections.length === channelCount && connections.every(row => row.to === "out" && row.fromLane === row.toLane &&
    row.tl === "stop" && row.linkIndex === row.fromLane), "SUMO changed AMIT through connections");
  for (const row of connections) checkShape(net.lanes.get(row.via).shape, model.movements[row.fromLane].path_m, row.via);
  const program = net.tls.get("stop");
  requireValid(program.offset === 0 && program.phases.length === model.phases.length && program.phases.every((row, i) =>
    row.state === model.phases[i].state && row.duration === clockValue(model.phases[i].ticks, model.stepMs)), "SUMO changed AMIT signal schedule");
}

function routeXml(model, net) {
  const types = Object.entries(classes).map(([type, vehicleClass]) => {
    const { length_m, width_m } = corridorVehicleFootprint(type);
    return `<vType id="${type}" vClass="${vehicleClass}" length="${length_m}" width="${width_m}" ` +
      `maxSpeed="${model.desired_mps[type] * model.speedScale}" speedFactor="1" speedDev="0"/>`;
  });
  const vehicles = [...model.requests].map(([id, request]) => {
    const index = model.lanes.in.findIndex(lane => lane.id === request.start_lane_id);
    const lane = net.lanes.get(`in_${index}`);
    // Arrange for the first observed crossing of the common entry gate to occur after insertion.
    const position = sumoDepartPos((request.entry_front_s_m - 1e-5) * lane.length / lane.shapeLength, [corridorVehicleFootprint(request.type).length_m]);
    const speed = Math.min(request.entry_speed_mps, request.desired_mps) * model.speedScale;
    return `<vehicle id="${id}" type="${request.type}" route="AC" depart="${clockValue(request.tick - 1, model.stepMs)}" ` +
      `departLane="${index}" departPos="${position}" departSpeed="${speed}"/>`;
  });
  return xml("routes", [...types, '<route id="AC" edges="in out"/>', ...vehicles]);
}

/**
 * The departPos to write for a vehicle whose vType length is one of `lengths` (every member of its distribution): the
 * largest double at or below `position` at which (p − length) + length >= p for each length. The identity wherever that
 * already holds; otherwise it moves down by ulps (Ruling T12-b).
 *
 * Why: SUMO 1.28.0 recomputes a vehicle's front as its back plus its length (MSVehicle.cpp:5246), and the back on its
 * own lane is pos − length (:5171). Inserting at pos, isInsertionSuccess takes as leaders only vehicles whose recomputed
 * front is >= pos (MSLane.cpp:966, filter :1500), and as followers only those whose front is below its own recomputed
 * front (:1229 → getFollowersOnConsecutive, egoPos :3851, filter :3894). When (pos − length) + length rounds one ulp
 * below pos, a vehicle inserted earlier in the same step at the same pos is in neither set, the overlap is never
 * checked, and the two collide on the next move. Source: src/microsim at tag v1_28_0, raw-file SHA-256 MSLane.cpp
 * cb0de9a3…, MSVehicle.cpp 7d02f211…, accessed 2026-11-25.
 */
export function sumoDepartPos(position, lengths) {
  requireValid(Number.isFinite(position) && position > 0 && Array.isArray(lengths) && lengths.length > 0 &&
    lengths.every(length => Number.isFinite(length) && length > 0), "Invalid SUMO departPos or vehicle lengths");
  const view = new DataView(new ArrayBuffer(8));
  let p = position;
  for (let step = 0; lengths.some(length => (p - length) + length < p); step++) {
    requireValid(step < 64, `No exact SUMO departPos below ${position}`);
    view.setFloat64(0, p);
    view.setBigUint64(0, view.getBigUint64(0) - 1n);
    p = view.getFloat64(0);
  }
  return p;
}

/**
 * `records: true` also returns the directed-line records (with line fractions) and, per request, the first FCD sample
 * (`first_samples`: request id, observation tick, speed in field m/s), for G15 run records (parity/amit-run.mjs sumoRun).
 */
export function measureAmitSumoFcd(model, fcd, { queueAudit = false, captureGreenWindows = false, signalAudit = false, records: keepRecords = false,
  start } = {}) {
  const { monitoring, intervals, stepNs, stopBreaks } = model;
  const signalGroup = monitoring.signal_group_id;
  const lines = [{ ...monitoring.upstream, id: "entry", signal_group_id: signalGroup },
    { ...monitoring.stop, id: "stop", signal_group_id: signalGroup }, { ...monitoring.exit_line, id: "exit" }];
  const detector = createDirectedLineObserver(lines, { front: agent => agent.front, captureLineFraction: true });
  const discharge = createAmitDischargeObserver({ stop: monitoring.stop, signalIntervals: intervals, stepNs, stopBreaks, captureGreenWindows });
  const queue = queueAudit && createAmitQueueAudit(monitoring, stepNs, intervals, { trackPending: true });
  // `start`: the motion audit's start rule (G15 Task 15, parity/amit-run.mjs startOptions).
  const motion = signalAudit && createAmitSignalMotionAudit(monitoring, intervals, stepNs, { front: agent => agent.front,
    ...(start && { start }) });
  const schedule = queue && [...model.requests.values()].sort((a, b) => a.tick - b.tick);
  const requestedByType = zeroByType();
  let nextRequest = 0;
  const admitted = new Set();
  const admitted_by_type = zeroByType();
  const delayed_admission_by_type = zeroByType();
  const firstSamples = [];
  const observe = (tick, agents) => {
    const frame = { tick, time_ns: tick * stepNs, agents, signals: { [signalGroup]: { state: model.originalSignals[tick] } } };
    detector.observe(frame);
    discharge.observe(frame);
    if (motion) motion.observe(frame);
    if (queue) {
      while (schedule[nextRequest]?.tick <= tick) requestedByType[schedule[nextRequest++].type]++;
      const pending = { car: requestedByType.car - admitted_by_type.car, motorcycle: requestedByType.motorcycle - admitted_by_type.motorcycle };
      queue.observe({ ...frame, pending });
    }
  };
  observe(0, []);
  let tick = 0;
  let active = 0;
  for (const [, time, body] of noComments(fcd).matchAll(/<timestep time="([^"]+)"(?:\s*\/>|>([^]*?)<\/timestep>)/g)) {
    requireValid(Number(time) * 1000 === tick * model.stepMs || Math.abs(Number(time) * 1000 - tick * model.stepMs) < 1e-6,
      `Unexpected SUMO FCD clock at sample ${tick}: ${time}`);
    tick++;
    const agents = [...(body ?? "").matchAll(/<vehicle\b([^>]*)\/>/g)].map(([, fields]) => {
      const { id: key, x, y, angle, speed } = attributes(fields);
      const request = model.requests.get(key);
      requireValid(request && [x, y, angle, speed].every(value => value !== undefined && Number.isFinite(Number(value))),
        `Invalid SUMO FCD agent ${key}`);
      if (!admitted.has(key)) {
        admitted.add(key);
        admitted_by_type[request.type]++;
        if (tick > request.tick) delayed_admission_by_type[request.type]++;
        requireValid(tick >= request.tick, `SUMO admitted ${key} before its request`);
        if (keepRecords) firstSamples.push({ id: request.id, tick, speed_mps: Number(speed) / model.speedScale });
      }
      const yaw_rad = (90 - Number(angle)) * Math.PI / 180;
      const [dx, dy] = [Math.cos(yaw_rad), Math.sin(yaw_rad)];
      const { length_m, width_m } = corridorVehicleFootprint(request.type);
      return { id: request.id, type: request.type, valid: true, length_m, width_m, yaw_rad, front: [Number(x), Number(y)],
        position_m: [Number(x) - dx * length_m / 2, Number(y) - dy * length_m / 2, 0],
        velocity_mps: [dx * Number(speed) / model.speedScale, dy * Number(speed) / model.speedScale, 0] };
    });
    active = agents.length;
    observe(tick, agents);
  }
  requireValid(tick === model.duration, `Incomplete SUMO FCD clock: ${tick}/${model.duration}`);
  const records = detector.result();
  return { admitted_by_type, delayed_admission_by_type, active, passages: summarizeAmitPassages(records, stepNs, tick),
    from_request: summarizeAmitRequestedPassages(records, [...model.requests.values()], stepNs, tick),
    discharge: discharge.result(records), ...(queue && { queue_audit: queue.result() }),
    ...(signalAudit && { signal_discharge: measureAmitSignalDischarge(records, intervals, stepNs,
      [{ start_ns: 0, end_ns: tick * stepNs }]), signal_motion: motion.result(records) }),
    ...(keepRecords && { records, first_samples: firstSamples }) };
}

async function runComparison(manifest, fieldReport, folder, binaries, versions, seed) {
  const scenario = await loadCorridorScenario(manifest);
  const model = buildAmitSumoModel(scenario);
  const { clips, holdouts } = await readJson(fieldReport);
  const single = model.movements.length === 1;
  const id = scenario.manifest.source.recording_id;
  const clip = single ? holdouts?.find(row => row.recording_id === id && row.signal_audit) : clips?.length === 1 && clips[0];
  requireValid(clip?.recording_id === id, "Expected the matching AMIT comparison report");
  const { signal_audit, field, field_motorcycle_discharge, parallel_from_request } = clip;
  const parallel_package_sha256 = single ? signal_audit.package_sha256 : clip.parallel_package_sha256;
  const field_queue_audit = single ? signal_audit.field.queue : clip.field_queue_audit;
  const parallel = single ? { simulation: clip.simulation, queue_audit: signal_audit.junction.queue,
    simulation_diagnostics: clip.simulation_diagnostics, comparison: clip.comparison } : clip.parallel;
  requireValid(amitParallelPackageSha256(scenario) === parallel_package_sha256, "AMIT comparison report does not match the corridor package");
  const junctionQueueComparison = field_queue_audit && compareAmitQueues(field_queue_audit, parallel.queue_audit);
  await mkdir(folder);
  await Promise.all(Object.entries(model.files).map(([file, contents]) => writeFile(join(folder, file), contents)));
  const invoke = async (program, args, log) => {
    try {
      const { stdout, stderr } = await exec(binaries[program], args, { cwd: folder, windowsHide: true });
      await writeFile(join(folder, log), stdout + stderr);
    } catch (error) {
      await writeFile(join(folder, log), (error.stdout ?? "") + (error.stderr ?? ""));
      throw error;
    }
  };
  await invoke("netconvert", ["-n", "node.nod.xml", "-e", "edge.edg.xml", "-x", "connect.con.xml", "-i", "signal.tll.xml",
    "--offset.disable-normalization", "--plain.extend-edge-shape", "false", "--no-turnarounds", "--junctions.endpoint-shape",
    "--junctions.limit-turn-speed", "0", "--precision", "8", "--xml-validation", "never", "-o", "network.net.xml"], "netconvert.log");
  const net = parseNet(await readFile(join(folder, "network.net.xml"), "utf8"));
  verifyNetwork(model, net);
  const routes = routeXml(model, net);
  await writeFile(join(folder, "trips.rou.xml"), routes);
  const variants = {};
  const runVariants = [["default", []]];
  if (!single) runVariants.push(["sublane", ["--lateral-resolution", "0.25"]]);
  for (const [name, options] of runVariants) {
    await invoke("sumo", ["-n", "network.net.xml", "-r", "trips.rou.xml", "--step-length", String(model.stepMs / 1000),
      "--end", String(clockValue(model.duration, model.stepMs)), "--seed", String(seed), "--time-to-teleport", "-1", "--max-depart-delay", "-1",
      "--eager-insert", "--xml-validation", "never", "--no-step-log", "--precision", "8", "--collision.action", "warn",
      "--collision.check-junctions", "--collision.mingap-factor", "0", "--fcd-output", `${name}.fcd.xml`,
      "--statistic-output", `${name}.stats.xml`, ...options], `${name}.log`);
    const [fcd, stats] = await Promise.all(["fcd", "stats"].map(suffix => readFile(join(folder, `${name}.${suffix}.xml`), "utf8")));
    const measured = measureAmitSumoFcd(model, fcd, { queueAudit: field_queue_audit !== undefined, signalAudit: single,
      captureGreenWindows: Array.isArray(field_motorcycle_discharge?.first_motorcycle_passage_by_green?.windows) });
    const statistic = id => attributes(noComments(stats).match(new RegExp(`<${id}\\b([^>]*)/>`))?.[1] ?? "");
    const { loaded, inserted, running, waiting } = statistic("vehicles");
    requireValid(Number(loaded) === model.requests.size && Number(inserted) === measured.admitted_by_type.car + measured.admitted_by_type.motorcycle &&
      Number(loaded) === Number(inserted) + Number(waiting) && Number(running) === measured.active &&
      Number(statistic("teleports").total) === 0 && Number.isFinite(Number(statistic("safety").collisions)), `Unreconciled SUMO ${name} counts`);
    variants[name] = { ...measured, comparison: compareAmitPassages(field, measured.passages),
      ...(field_queue_audit && { queue_comparison: compareAmitQueues(field_queue_audit, measured.queue_audit) }),
      ...(single && { signal_acceptance: compareAmitSignalAcceptance(signal_audit.field,
        { discharge: measured.signal_discharge, queue: measured.queue_audit }, model.stepNs) }),
      loaded: Number(loaded), inserted: Number(inserted), running: Number(running), waiting: Number(waiting),
      collisions: Number(statistic("safety").collisions), fcd_sha256: sha256(noComments(fcd)) };
  }
  const result = { recording_id: scenario.manifest.source.recording_id, versions, seed,
    clock: { field_step_ns: model.stepNs, sumo_step_ms: model.stepMs, duration_ticks: model.duration },
    parallel_package_sha256, routes_sha256: sha256(routes), signal_phases: model.phases.length,
    unknown_signal_ticks: model.originalSignals.filter(state => !["red", "yellow", "green"].includes(state)).length,
    field: { passages: field, discharge: field_motorcycle_discharge, ...(field_queue_audit && { queue_audit: field_queue_audit }) },
    junction: { passages: parallel.simulation, from_request: parallel_from_request, discharge: parallel.motorcycle_discharge,
      diagnostics: parallel.simulation_diagnostics, comparison: parallel.comparison,
      ...(field_queue_audit && { queue_audit: parallel.queue_audit, queue_comparison: junctionQueueComparison }) }, sumo: variants };
  if (single) {
    result.field.signal_discharge = signal_audit.field.discharge;
    result.field.signal_motion = signal_audit.field.motion;
    result.junction.signal_discharge = signal_audit.junction.discharge;
    result.junction.signal_motion = signal_audit.junction.motion;
    result.junction.signal_acceptance = signal_audit.junction_acceptance;
  }
  await writeFile(join(folder, "report.json"), JSON.stringify(result, null, 2) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { sumo: { type: "string" }, netconvert: { type: "string" }, seed: { type: "string", default: "42" } } });
  const seed = Number(values.seed);
  requireValid(positionals.length === 3 && Number.isSafeInteger(seed) && seed >= 0 && seed <= 2147483647,
    "Usage: node research/amit-sumo.mjs MANIFEST.json FIELD_REPORT.json NEW_OUTPUT [--sumo FILE --netconvert FILE --seed 42]");
  const [manifest, fieldReport, folder] = positionals.map(value => resolve(value));
  const { binaries, versions } = await loadYingcaiSumoTools(values);
  await runComparison(manifest, fieldReport, folder, binaries, versions, seed);
}
