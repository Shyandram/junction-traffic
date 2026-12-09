import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { allowsVehicleClass, parseNet } from "../cosim/sumo-net.mjs";
import { corridorVehicleAcceleration, corridorVehicleBraking, corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { createYingcaiPcuLedger } from "./yingcai-pcu-ledger.mjs";
import { createYingcaiScenario, loadYingcaiInputs, YINGCAI_SIGNAL_PLANS } from "./yingcai-turn-demand.mjs";

const run = promisify(execFile);
const sha256 = contents => createHash("sha256").update(contents).digest("hex");
const readJson = async path => JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
const HOUR_SECONDS = 3600;
const SUMO_VERSION = "1.28.0";
const TLS = "C01";
const VEHICLE_TYPES = { car: { id: "pcu", vClass: "passenger" }, motorcycle: { id: "pcu-motorcycle", vClass: "motorcycle" } };
const position = point => point.map(axis => axis.toFixed(9)).join(",");
const shape = points => points.map(position).join(" ");
const xml = (root, lines) => `<?xml version="1.0" encoding="UTF-8"?>\n<${root}>\n${lines.map(line => `  ${line}`).join("\n")}\n</${root}>\n`;
const attributes = text => Object.fromEntries([...text.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
const withoutComments = text => text.replace(/<!--[^]*?-->/g, "");
const pointDistance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lengthOf = points => points.slice(1).reduce((sum, point, i) => sum + pointDistance(point, points[i]), 0);

function phaseProgram(scenario, links) {
  const step = scenario.manifest.step_ns / 1e9;
  const cycle = scenario.manifest.generation.cycle_seconds / step;
  const groups = new Map(scenario.map.signal_groups.map(row => [row.id,
    scenario.signalIntervals.filter(interval => interval.signal_group_id === row.id && interval.tick < cycle)]));
  const switches = [...new Set([0, cycle, ...[...groups.values()].flatMap(rows => rows.map(row => row.tick))])].sort((a, b) => a - b);
  const phases = [];
  const codes = { green: "g", yellow: "y", red: "r" };
  for (let i = 1; i < switches.length; i++) {
    const tick = switches[i - 1];
    const state = links.map(link => {
      const value = groups.get(link.signalGroup)?.find(row => row.tick <= tick && row.until_tick > tick)?.state;
      requireValid(Object.hasOwn(codes, value), `Missing or unsupported signal state at tick ${tick} for ${link.id}`);
      return codes[value];
    }).join("");
    const duration = (switches[i] - tick) * step;
    if (phases.at(-1)?.state === state) phases.at(-1).duration += duration;
    else phases.push({ duration, state });
  }
  return phases;
}

export function buildSumoInputs({ scenario, period, study }, { typeOverrides } = {}) {
  const nodes = [`<node id="${TLS}" x="0" y="0" type="traffic_light" keepClear="true"/>`];
  const crossingGroups = new Map(scenario.map.signal_groups.flatMap(row => row.movement_ids.map(id => [id, row.id])));
  const cruise = scenario.arrivals[0].desired_mps;
  const step = scenario.manifest.step_ns / 1e9;
  const edges = new Map(scenario.map.lanes.map((lane, index) => [lane.id, { id: `L${index}`, lane }]));
  const edgeRows = [];
  for (const { id, lane } of edges.values()) {
    requireValid(lane.allowed_types.length > 0 && lane.allowed_types.every(type => Object.hasOwn(VEHICLE_TYPES, type)),
      `Unsupported SUMO lane permissions for ${lane.id}`);
    const allowed = lane.allowed_types.map(type => VEHICLE_TYPES[type].vClass).join(" ");
    const incoming = lane.successors.length > 0;
    const outer = lane.centerline_m.at(incoming ? 0 : -1);
    const end = `N${id}`;
    nodes.push(`<node id="${end}" x="${outer[0]}" y="${outer[1]}" z="${outer[2]}" type="dead_end"/>`);
    const center = shape(lane.centerline_m);
    edgeRows.push(`<edge id="${id}" from="${incoming ? end : TLS}" to="${incoming ? TLS : end}" numLanes="1" spreadType="center" speed="${cruise}" length="${lengthOf(lane.centerline_m)}" width="${lane.width_m}" allow="${allowed}" shape="${center}">` +
      `<lane index="0" shape="${center}"/></edge>`);
  }
  const links = scenario.map.movements.map((movement, index) => ({ ...movement, index, from: edges.get(movement.incoming_lane_id).id,
    to: edges.get(movement.outgoing_lane_id).id, signalGroup: crossingGroups.get(movement.id) }));
  const connections = links.map(link => ({ pair: `from="${link.from}" to="${link.to}" fromLane="0" toLane="0"`, link }));
  const phases = phaseProgram(scenario, links);
  const vehicles = new Map();
  const routeByPair = new Map(links.map(link => [`${link.from} ${link.to}`, `R${link.index}`]));
  const requestedTypes = new Set(scenario.arrivals.map(row => row.type));
  requireValid([...requestedTypes].every(type => Object.hasOwn(VEHICLE_TYPES, type)), "Unsupported SUMO vehicle class");
  const typeRows = [...requestedTypes].sort().map(type => {
    const { id, vClass } = VEHICLE_TYPES[type];
    const { length_m, gap_m } = corridorVehicleSpacing(type), { width_m } = corridorVehicleFootprint(type);
    const braking = corridorVehicleBraking(type), acceleration = corridorVehicleAcceleration(type);
    // v0.9 T23: `typeOverrides[type]` (SUMO vType attributes) replaces the corridor-matched values; apparentDecel follows an overridden decel. Absent: byte-identical.
    const own = typeOverrides?.[type] ?? {};
    const attrs = { id, vClass, carFollowModel: "Krauss", length: length_m, width: width_m, minGap: gap_m, maxSpeed: cruise, speedFactor: "1", speedDev: "0",
      accel: acceleration, decel: braking, apparentDecel: own.decel ?? braking, tau: "1", sigma: "0", ...own };
    return `<vType ${Object.entries(attrs).map(([key, value]) => `${key}="${value}"`).join(" ")}/>`;
  });
  const tripRows = [...typeRows, ...[...routeByPair].map(([pair, id]) => `<route id="${id}" edges="${pair}"/>`)];
  for (const [index, request] of scenario.arrivals.entries()) {
    const pair = request.route_lane_ids.map(id => edges.get(id)?.id).join(" ");
    const route = routeByPair.get(pair);
    requireValid(route && request.desired_mps === cruise && (request.entry_speed_mps ?? 0) === 0 && request.entry_front_s_m === undefined,
      `Unsupported SUMO request ${request.id}`);
    requireValid(request.route_lane_ids.every(id => edges.get(id)?.lane.allowed_types.includes(request.type)),
      `SUMO lane permissions exclude request ${request.id}`);
    const id = `v${index}`;
    const sumoType = VEHICLE_TYPES[request.type].id, { length_m } = corridorVehicleSpacing(request.type);
    vehicles.set(id, { request, edges: pair, sumoType });
    tripRows.push(`<vehicle id="${id}" type="${sumoType}" route="${route}" depart="${(request.tick * step).toFixed(3)}" departPos="${length_m}" departSpeed="0" departLane="0"/>`);
  }
  return { edges, links, phases, vehicles, period, study, cruise, step,
    endSeconds: scenario.manifest.duration_ticks * step,
    demand_sha256: sha256(JSON.stringify(scenario.arrivals)),
    files: {
      "network.nod.xml": xml("nodes", nodes), "network.edg.xml": xml("edges", edgeRows),
      "network.con.xml": xml("connections", connections.map(({ pair, link }) =>
        `<connection ${pair} keepClear="true" speed="${link.speed_limit_mps}" shape="${shape(link.path_m)}"/>`)),
      "network.tll.xml": xml("tlLogics", [`<tlLogic id="${TLS}" type="static" programID="0" offset="0">`,
        ...phases.map(row => `  <phase duration="${row.duration}" state="${row.state}"/>`), "</tlLogic>",
        ...connections.map(({ pair, link }) => `<connection ${pair} tl="${TLS}" linkIndex="${link.index}"/>`)]),
      "trips.rou.xml": xml("routes", tripRows),
    } };
}

function passageIndications(phases, step) {
  const program = phases.flatMap(({ duration, state }) => Array(Math.round(duration / step)).fill(state));
  const counters = { green: 0, yellow: 0, red: 0, phase_boundary: 0 };
  const stateAt = (tick, index) => program[(tick + program.length) % program.length][index];
  return { counters, count(seconds, linkIndex) {
    const tick = Math.round(seconds / step);
    const state = stateAt(tick, linkIndex);
    if (state !== stateAt(tick - 1, linkIndex) || state !== stateAt(tick + 1, linkIndex)) counters.phase_boundary++;
    else counters[{ g: "green", y: "yellow", r: "red" }[state]]++;
  } };
}

export function summarizeSumoPassages(text, { vehicles, period, phases, links, study, step = 0.1, endSeconds = 4200 }, onPassage) {
  const requests = [...vehicles.values()].map(row => row.request);
  const ledger = (study !== undefined || requests.some(row => row.type === "motorcycle")) && createYingcaiPcuLedger(period, requests);
  const movements = period.turns.map(turn => ({ ...turn, admitted: 0, crossed_during_window: 0, crossed_after_window: 0, completed: 0 }));
  const byTurn = new Map(movements.map(row => [row.id, row]));
  const byEdges = links && new Map(links.map(row => [`${row.from} ${row.to}`, row.index]));
  const indications = phases && passageIndications(phases, step);
  const seen = new Set();
  let admittedByHour = 0, activeAtHour = 0;
  const bodyXml = withoutComments(text);
  const records = [...bodyXml.matchAll(/<vehicle\s([^>]*)>([\s\S]*?)<\/vehicle>/g)];
  requireValid(/<\/routes>\s*$/.test(bodyXml) && records.length === (bodyXml.match(/<vehicle\s/g)?.length ?? 0), "Incomplete SUMO vehicle route output");
  for (const [, tag, body] of records) {
    const { id, type, depart, arrival } = attributes(tag);
    const input = vehicles.get(id);
    requireValid(input && !seen.has(id), `Unknown or duplicate SUMO vehicle ${id}`);
    requireValid(input.sumoType === undefined || input.sumoType === type, `SUMO vehicle type mismatch for ${id}`);
    seen.add(id);
    const route = attributes(body.match(/<route\b([^>]*)\/>/)?.[1] ?? "");
    requireValid(route.edges === input.edges && !body.includes("<routeDistribution"), `SUMO route mismatch for ${id}`);
    const departTime = Number(depart), arrivalTime = Number(arrival ?? -1);
    const leaveTimes = route.exitTimes?.trim().split(/\s+/).map(Number) ?? [];
    requireValid(leaveTimes.length === 2 && [departTime, arrivalTime, ...leaveTimes].every(value =>
      value === -1 || Number.isFinite(value) && value >= 0 && value <= endSeconds), `Invalid SUMO times for ${id}`);
    const [passTime, endTime] = leaveTimes;
    requireValid(departTime >= input.request.tick * step - 1e-6 && (passTime === -1 || passTime >= departTime) &&
      (arrivalTime < 0 ? endTime === -1 : passTime >= 0 && endTime >= passTime && Math.abs(endTime - arrivalTime) < 1e-6),
    `Inconsistent SUMO times for ${id}`);
    const row = byTurn.get(input.request.id.split("#")[0]);
    row.admitted++;
    if (ledger) ledger.record(input.request.id, "admitted");
    if (departTime <= HOUR_SECONDS) {
      admittedByHour++;
      if (arrivalTime < 0 || arrivalTime > HOUR_SECONDS) activeAtHour++;
    }
    if (passTime >= 0) {
      const field = passTime <= HOUR_SECONDS ? "crossed_during_window" : "crossed_after_window";
      row[field]++;
      if (ledger) ledger.record(input.request.id, field);
      onPassage?.(input.request, Math.round(passTime / step));
    }
    if (passTime >= 0 && passTime <= HOUR_SECONDS) indications?.count(passTime, byEdges.get(input.edges));
    if (arrivalTime >= 0) {
      row.completed++;
      if (ledger) ledger.record(input.request.id, "completed");
    }
  }
  const sum = (key, rows = movements) => rows.reduce((total, row) => total + row[key], 0);
  const margins = side => Object.fromEntries([...new Set(movements.map(row => row[side]))].sort().map(group => {
    const rows = movements.filter(row => row[side] === group);
    return [group, { survey_pcu: sum("pcu", rows), crossed_during_window: sum("crossed_during_window", rows),
      crossed_after_window: sum("crossed_after_window", rows) }];
  }));
  const during = sum("crossed_during_window"), after = sum("crossed_after_window"), completed = sum("completed");
  const requestedPcu = sum("pcu");
  requireValid(ledger || requestedPcu === vehicles.size && movements.every(row => row.admitted <= row.pcu), "SUMO demand accounting mismatch");
  const result = { requested_pcu: requestedPcu, crossed_during_window: during, crossed_after_window: after,
    not_crossed_at_end: vehicles.size - during - after, active_at_window_end: activeAtHour,
    waiting_to_enter_at_window_end: vehicles.size - admittedByHour, completed_trips: completed,
    active_at_end: seen.size - completed, waiting_to_enter_at_end: vehicles.size - seen.size,
    inlets: margins("inlet"), outlets: margins("outlet"), movements, ...(indications && { peak_passage_signal_states: indications.counters }) };
  return ledger ? ledger.summarize({ ...result, ...(study !== undefined && { study }) }) : result;
}

export function pairEngineResults(sumo, serial, protectedReport) {
  return sumo.cases.map(reference => {
    const match = (report, id) => {
      const rows = report.cases.filter(row => row.scenario === id);
      requireValid(rows.length === 1, `Expected one Junction report for ${id}`);
      const [row] = rows;
      requireValid(row.demand_sha256 === reference.demand_sha256 && row.requested_pcu === reference.requested_pcu &&
        JSON.stringify(row.survey_window) === JSON.stringify(reference.survey_window) &&
        JSON.stringify(row.movements.map(({ id, pcu }) => [id, pcu])) === JSON.stringify(reference.movements.map(({ id, pcu }) => [id, pcu])),
      `Junction demand differs from SUMO for ${id}`);
      requireValid(row.cycle_seconds === reference.cycle_seconds && JSON.stringify(row.green_seconds) === JSON.stringify(reference.green_seconds),
        `Junction phase plan differs from SUMO for ${id}`);
      return row;
    };
    const before = match(serial, reference.scenario);
    const after = match(protectedReport, `${reference.scenario}-protected`);
    const paired = measure => ({ junction_serial: measure(before), junction_protected: measure(after), sumo: measure(reference) });
    const byArm = (row, arms) => arms.reduce((total, arm) => total + row.inlets[arm].crossed_during_window, 0);
    return { scenario: reference.scenario, survey_window: reference.survey_window, survey_pcu: reference.requested_pcu,
      demand_sha256: reference.demand_sha256, peak_passages: paired(row => row.crossed_during_window),
      peak_side_road_passages: paired(row => byArm(row, ["b", "d"])), peak_waiting_to_enter: paired(row => row.waiting_to_enter_at_window_end),
      sumo_peak_signal_states: reference.peak_passage_signal_states, sumo_collisions: reference.collisions,
      movements: reference.movements.map(({ id, pcu }, index) => ({ id, survey_pcu: pcu,
        ...paired(row => row.movements[index].crossed_during_window) })) };
  });
}

function pointToPath(point, points) {
  return Math.min(...points.slice(1).map((b, i) => {
    const a = points[i], x = b[0] - a[0], y = b[1] - a[1], squared = x * x + y * y;
    const t = squared > 0 ? Math.max(0, Math.min(1, ((point[0] - a[0]) * x + (point[1] - a[1]) * y) / squared)) : 0;
    return pointDistance(point, [a[0] + t * x, a[1] + t * y]);
  }));
}

export function verifySumoNetwork(text, model) {
  const net = parseNet(withoutComments(text));
  const normal = net.connections.filter(row => !row.from.startsWith(":"));
  const movementByPair = new Map(normal.map(row => [`${row.from} ${row.to}`, row]));
  requireValid(net.tls.size === 1 && net.tls.get(TLS)?.offset === 0 && net.tls.get(TLS)?.type === "static" &&
    JSON.stringify(net.tls.get(TLS).phases) === JSON.stringify(model.phases), "Compiled SUMO phases differ from the original schedule");
  requireValid(normal.length === model.links.length && [...net.edges.values()].filter(row => row.function === "normal").length === model.edges.size,
    "Unexpected number of compiled SUMO lanes or connections");
  let laneError = 0, linkError = 0, laneLengthError = 0, linkLengthError = 0;
  for (const { id, lane } of model.edges.values()) {
    const actual = net.lanes.get(`${id}_0`);
    requireValid(actual && Math.abs(actual.speed - model.cruise) < 1e-5 && Math.abs(actual.width - lane.width_m) < 1e-5,
      `SUMO lane speed or width mismatch for ${lane.id}`);
    requireValid(Object.entries(VEHICLE_TYPES).every(([type, { vClass }]) => allowsVehicleClass(actual, vClass) === lane.allowed_types.includes(type)),
      `SUMO lane permissions changed for ${lane.id}`);
    const expected = lane.centerline_m;
    laneError = Math.max(laneError, pointDistance(expected[0], actual.shape[0]), pointDistance(expected.at(-1), actual.shape.at(-1)));
    laneLengthError = Math.max(laneLengthError, Math.abs(actual.length - lengthOf(expected)));
  }
  for (const link of model.links) {
    const actual = movementByPair.get(`${link.from} ${link.to}`);
    requireValid(actual?.linkIndex === link.index && actual.tl === TLS && actual.fromLane === 0 && actual.toLane === 0 && actual.via,
      `SUMO link or signal assignment mismatch for ${link.id}`);
    let internal = actual.via, length = 0;
    const inbound = model.edges.get(link.incoming_lane_id).lane.allowed_types;
    const outbound = model.edges.get(link.outgoing_lane_id).lane.allowed_types;
    const points = [], traversed = new Set();
    while (internal) {
      const lane = net.lanes.get(internal);
      requireValid(lane?.internal && !traversed.has(internal) && Math.abs(lane.speed - link.speed_limit_mps) < 1e-5,
        `Invalid SUMO internal lane for ${link.id}`);
      requireValid(Object.entries(VEHICLE_TYPES).every(([type, { vClass }]) =>
        allowsVehicleClass(lane, vClass) === (inbound.includes(type) && outbound.includes(type))), `SUMO connector permissions changed for ${link.id}`);
      traversed.add(internal);
      points.push(...lane.shape);
      length += lane.length;
      const continuation = net.connections.find(row => row.from === lane.edge && row.fromLane === lane.index && row.to === link.to);
      requireValid(continuation, `SUMO internal lane is disconnected from its exit for ${link.id}`);
      internal = continuation.via;
    }
    linkError = Math.max(linkError, ...points.map(point => pointToPath(point, link.path_m)), ...link.path_m.map(point => pointToPath(point, points)));
    linkLengthError = Math.max(linkLengthError, Math.abs(length - lengthOf(link.path_m)));
  }
  requireValid(Math.max(laneError, laneLengthError, linkError, linkLengthError) <= 0.05,
    `SUMO geometry drift in meters (lane endpoint ${laneError}, lane length ${laneLengthError}, link shape ${linkError}, link length ${linkLengthError})`);
  return { lanes: model.edges.size, movements: model.links.length, phases: model.phases.length,
    max_lane_endpoint_error_m: laneError, max_lane_length_error_m: laneLengthError,
    max_link_shape_error_m: linkError, max_link_length_error_m: linkLengthError };
}

async function version(executable, name) {
  const banner = (await run(executable, ["--version"], { windowsHide: true })).stdout.split(/\r?\n/)[0];
  requireValid(banner.startsWith(`Eclipse SUMO ${name} ${SUMO_VERSION}`), `Expected SUMO ${SUMO_VERSION}, found ${banner}`);
  return banner;
}

export async function runSumoCase(input, folder, { sumo, netconvert, native }, { typeOverrides } = {}) {
  await mkdir(folder);
  const model = buildSumoInputs(input, { typeOverrides });
  await Promise.all(Object.entries(model.files).map(([name, data]) => writeFile(join(folder, name), data)));
  const invoke = async (executable, args, stage) => {
    const result = await run(executable, args, { cwd: folder, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    await writeFile(join(folder, `${stage}.log`), result.stdout + result.stderr);
  };
  await invoke(netconvert, ["--node-files", "network.nod.xml", "--edge-files", "network.edg.xml", "--connection-files", "network.con.xml",
    "--tllogic-files", "network.tll.xml", "--offset.disable-normalization", "--plain.extend-edge-shape", "false", "--no-turnarounds",
    "--junctions.endpoint-shape", "--junctions.limit-turn-speed", "0", "--precision", "8", "--xml-validation", "never", "-o", "network.net.xml"], "netconvert");
  const geometry = verifySumoNetwork(await readFile(join(folder, "network.net.xml"), "utf8"), model);
  const options = ["-n", "network.net.xml", "-r", "trips.rou.xml", "--step-length", String(model.step), "--end", String(model.endSeconds),
    "--seed", "42", "--time-to-teleport", "-1", "--max-depart-delay", "-1", "--xml-validation", "never", "--collision.action", "warn", "--collision.check-junctions",
    "--collision.mingap-factor", "0", "--collision-output", "collisions.xml", "--statistic-output", "statistics.xml", "--no-step-log",
    "--vehroute-output", "vehicle-routes.xml", "--vehroute-output.exit-times", "--vehroute-output.write-unfinished", "--vehroute-output.sorted"];
  if (native) {
    await invoke(native.executable, [String(input.scenario.manifest.duration_ticks), String(native.stride),
      "native-steps.jsonl", TLS, "--", ...options], "libsumo");
  } else await invoke(sumo, options, "sumo");
  const [vehicles, stats, collisions] = await Promise.all(["vehicle-routes.xml", "statistics.xml", "collisions.xml"].map(name => readFile(join(folder, name), "utf8")));
  const report = summarizeSumoPassages(vehicles, model);
  const measurements = withoutComments(stats);
  const totals = attributes(measurements.match(/<vehicles\b([^>]*)\/>/)?.[1] ?? "");
  const safety = attributes(measurements.match(/<safety\b([^>]*)\/>/)?.[1] ?? "");
  const teleports = attributes(measurements.match(/<teleports\b([^>]*)\/>/)?.[1] ?? "");
  const performance = attributes(measurements.match(/<performance\b([^>]*)\/>/)?.[1] ?? "");
  const collisionCount = (withoutComments(collisions).match(/<collision\s/g) ?? []).length;
  const requestedVehicles = report.requested_vehicles ?? report.requested_pcu;
  requireValid(Number(totals.loaded) === requestedVehicles && Number(totals.inserted) === requestedVehicles - report.waiting_to_enter_at_end &&
    Number(totals.running) === report.active_at_end && Number(totals.waiting) === report.waiting_to_enter_at_end &&
    Number(teleports.total) === 0 && Number(safety.collisions) === collisionCount && Number(performance.end) === model.endSeconds,
  `SUMO statistics do not reconcile with route records (${JSON.stringify({ totals, safety, teleports, collisionCount, end: performance.end })})`);
  const { cycle_seconds, green_seconds } = input.scenario.manifest.generation;
  const result = { scenario: input.scenario.manifest.scenario_id, survey_window: input.period.window, cycle_seconds, green_seconds,
    demand_sha256: model.demand_sha256, geometry, ...report, collisions: collisionCount, teleports: 0,
    vehicle_routes_sha256: sha256(withoutComments(vehicles)), input_sha256: Object.fromEntries(Object.entries(model.files).map(([name, data]) => [name, sha256(data)])) };
  await writeFile(join(folder, "report.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

export async function loadYingcaiSumoTools(values) {
  const binary = name => values[name] ? resolve(values[name]) : process.env.SUMO_HOME ?
    resolve(process.env.SUMO_HOME, "bin", name + (process.platform === "win32" ? ".exe" : "")) : name;
  const binaries = { sumo: binary("sumo"), netconvert: binary("netconvert") };
  const versions = { sumo: await version(binaries.sumo, "sumo"), netconvert: await version(binaries.netconvert, "netconvert") };
  return { binaries, versions };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { out: { type: "string" }, period: { type: "string" }, plan: { type: "string" },
    sumo: { type: "string" }, netconvert: { type: "string" }, "junction-serial": { type: "string" }, "junction-protected": { type: "string" } } });
  requireValid(values.out, "Supply --out with a new output directory");
  requireValid(Boolean(values["junction-serial"]) === Boolean(values["junction-protected"]), "Pass both Junction comparison reports");
  const { binaries, versions } = await loadYingcaiSumoTools(values);
  const output = resolve(values.out);
  await mkdir(output);
  const data = await loadYingcaiInputs();
  const cases = [];
  for (const period of values.period ? [values.period] : ["am", "pm"]) {
    for (const plan of values.plan ? [values.plan] : YINGCAI_SIGNAL_PLANS) {
      cases.push(await runSumoCase(createYingcaiScenario(data, period, plan), join(output, `${period}-${plan}`), binaries));
    }
  }
  const result = { versions, seed: 42, cases };
  await writeFile(join(output, "report.json"), `${JSON.stringify(result, null, 2)}\n`);
  if (values["junction-serial"]) {
    const [serial, protectedReport] = await Promise.all([values["junction-serial"], values["junction-protected"]].map(readJson));
    const comparison = pairEngineResults(result, serial, protectedReport);
    await writeFile(join(output, "comparison.json"), `${JSON.stringify({ versions, cases: comparison }, null, 2)}\n`);
  }
  console.log(JSON.stringify(result, null, 2));
}
