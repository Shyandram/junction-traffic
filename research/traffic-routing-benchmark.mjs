import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { promisify } from "node:util";

import { nativeCore } from "../physics/native-core.js";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { CorridorWorld, corridorVehicleAcceleration, corridorVehicleBraking, corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { loadYingcaiSumoTools } from "./yingcai-sumo.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const exec = promisify(execFile), duration = 115, speed = 12, width = 3.5;
const names = ["approach", "short", "detour", "out"];
const links = [["approach", "short"], ["approach", "detour"], ["short", "out"], ["detour", "out"]];
const attrs = row => Object.fromEntries([...row.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
const xml = (root, rows) => `<${root}>\n${rows.join("\n")}\n</${root}>\n`;
const observations = ["early", "middle", "late"];

function demand({ departure, red, truck, recoveryOffset, independent }) {
  const intensive = recoveryOffset !== undefined;
  const initialSpeed = independent ? 7.5 : 9;
  return [
    ...Array.from({ length: 5 }, (_, i) => ({ id: `queue-${i}`, start: "short", at: i * 0.2,
      front: independent ? 65 - i * 13 : intensive ? 64 - i * 12.5 : 50 - i * 8,
      speed: 0, type: truck && i === (independent ? 1 : 2) ? "heavy_vehicle" : "car" })),
    { id: "early", start: "approach", at: departure, front: 12, speed: initialSpeed },
    { id: "middle", start: "approach", at: Math.max(departure + 3, red + (recoveryOffset ?? 2)), front: 12, speed: initialSpeed },
    { id: "late", start: "approach", at: 75, front: 12, speed: initialSpeed },
  ].map(row => ({ type: "car", ...row })).sort((a, b) => a.at - b.at);
}

async function buildNetwork(directory, specs, binary, approachLength) {
  const nodes = [], edges = [], connections = [], signalPrograms = [];
  for (const [index, spec] of specs.entries()) {
    const id = part => `${spec.id}-${part}`, dy = index * 100;
    for (const [part, x] of [["a", 60 - approachLength], ["f", 60], ["m", 140], ["z", 230]]) {
      nodes.push(`<node id="${id(part)}" x="${x}" y="${dy}"${part === "m" ? ' type="traffic_light"' : ""}/>`);
    }
    for (const [part, from, to] of [["approach", "a", "f"], ["short", "f", "m"], ["detour", "f", "m"], ["out", "m", "z"]]) {
      edges.push(`<edge id="${id(part)}" from="${id(from)}" to="${id(to)}" speed="${speed}" width="${width}" numLanes="1"` +
        ` spreadType="center" priority="${part === "detour" ? 1 : 2}"` +
        (part === "detour" ? ` shape="60,${dy} 90,${dy + 35} 110,${dy + 35} 140,${dy}"` : "") + "/>");
    }
    for (const [from, to] of links) {
      const signal = to === "out" ? ` tl="${id("m")}" linkIndex="${from === "short" ? 0 : 1}" keepClear="true"` : "";
      connections.push(`<connection from="${id(from)}" to="${id(to)}" fromLane="0" toLane="0"${signal}/>`);
    }
    signalPrograms.push(`<tlLogic id="${id("m")}" type="static" programID="synthetic" offset="0">` +
      (spec.red ? `<phase duration="${spec.red}" state="rG"/>` : "") +
      `<phase duration="${duration}" state="Gg"/>` +
      (spec.red ? '<phase duration="3" state="yg"/>' : "") + "</tlLogic>");
  }
  const inputs = [["nodes", nodes], ["edges", edges], ["connections", connections], ["signals", signalPrograms]];
  await Promise.all(inputs.map(([root, rows]) => writeFile(resolve(directory, `${root}.xml`), xml(root === "signals" ? "additional" : root, rows))));
  await exec(binary, ["-n", "nodes.xml", "-e", "edges.xml", "-x", "connections.xml", "-o", "net.xml",
    "--offset.disable-normalization", "--precision", "8"], { cwd: directory });
  const data = await readFile(resolve(directory, "net.xml"), "utf8");
  const lanes = new Map([...data.matchAll(/<lane\s[^>]+/g)].map(([line]) => { const a = attrs(line); return [a.id, a]; }));
  const byConnection = new Map([...data.matchAll(/<connection\s[^>]+/g)].map(([line]) => { const a = attrs(line); return [`${a.from}>${a.to}`, a]; }));
  return new Map(specs.map((spec, index) => {
    const id = part => `${spec.id}-${part}`, y = index * 100;
    const shape = lane => lane.shape.split(" ").map(point => {
      const [x, py] = point.split(",").map(Number);
      return [x, py - y, 0];
    });
    const mapLanes = names.map(name => ({ id: name, centerline_m: shape(lanes.get(`${id(name)}_0`)),
      speed_limit_mps: speed, width_m: width, allowed_types: spec.truck ? ["car", "heavy_vehicle"] : ["car"],
      successors: links.filter(([from]) => from === name).map(([, to]) => to) }));
    const movements = links.map(([from, to]) => {
      const connection = byConnection.get(`${id(from)}>${id(to)}`);
      const via = lanes.get(connection.via);
      const points = shape(via);
      const start = mapLanes.find(lane => lane.id === from).centerline_m.at(-1);
      const end = mapLanes.find(lane => lane.id === to).centerline_m[0];
      requireValid(JSON.stringify(points[0]) === JSON.stringify(start) && JSON.stringify(points.at(-1)) === JSON.stringify(end),
        `Disconnected matched geometry ${spec.id}/${from}`);
      if (to === "out") requireValid(connection.tl === id("m") && Number(connection.linkIndex) === Number(from === "detour"),
        `Incorrect signal phase binding ${spec.id}/${from}`);
      return { id: `${from}-${to}`, incoming_lane_id: from, outgoing_lane_id: to, path_m: points, speed_limit_mps: Number(via.speed) };
    });
    return [spec.id, { y, lanes: mapLanes, movements }];
  }));
}

function monitor() {
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true,
    captureWitnesses: true, sweptActor: agent => observations.includes(agent.id) });
  const row = { initial: {}, exits: {}, outlet: {}, branches: {}, changes: [] };
  return { row, frame(agents, at) {
    audit.step(agents);
    for (const agent of agents) {
      const { id, length_m: length, position_m: [x, y], yaw_rad: yaw, velocity_mps: velocity, lane_id: lane } = agent;
      row.initial[id] ??= { at, front: [x + Math.cos(yaw) * length / 2, y + Math.sin(yaw) * length / 2], speed: Math.hypot(...velocity) };
      if (lane === "short" || lane === "detour") row.branches[id] ??= lane;
      if (lane === "out") row.outlet[id] ??= at;
    }
  }, result: () => ({ ...row, footprint: audit.result() }) };
}

function junction(geometry, spec, step, congestion, { concurrent = false, recentCredit = false,
  mergeMargin, priorityLookahead = 18, approachSpeed, delayModel } = {}) {
  const world = new CorridorWorld(), trace = monitor(), brakes = [];
  const ticks = seconds => Math.round(seconds / step);
  const { lanes } = geometry;
  const movements = concurrent ? geometry.movements.map(movement => movement.id === "short-out" ?
    { ...movement, allow_concurrent_followers: true, credit_committed_exit_occupancy: true,
      ...(recentCredit && { credit_recent_exit_occupancy: true }) } : movement) : geometry.movements;
  const stopLines = ["short", "detour"].map(id => {
    const [x, y] = lanes.find(lane => lane.id === id).centerline_m.at(-1);
    return { id: `${id}-stop`, lane_id: id, line_m: [[x, y - 2, 0], [x, y + 2, 0]] };
  });
  const phases = (group, before, after) => [
    ...(spec.red ? [{ signal_group_id: group, state: before, source: "synthetic", tick: 0, until_tick: ticks(spec.red) }] : []),
    { signal_group_id: group, state: after, source: "synthetic", tick: ticks(spec.red), until_tick: ticks(duration) + 1 },
  ];
  world.reset({ manifest: { schema_version: "0.1", scenario_id: "routing-fork", site_id: "synthetic",
    coordinate_frame: { axes: "ENU" }, step_ns: Math.round(step * 1e9), duration_ticks: ticks(duration),
    closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", routing: "free-flow-time",
      ...(congestion && { congestion_routing: { update_interval_s: 1, minimum_saving_s: 1, cooldown_s: 4, queue_headway_s: 2,
        ...(delayModel && { delay_model: delayModel }) } }) } },
  map: { topology_version: "connected-3d-v1", lanes, movements, stop_lines: stopLines,
    signal_groups: ["short", "detour"].map(id => ({ id, movement_ids: [`${id}-out`], stop_line_ids: [`${id}-stop`] })),
    yield_rules: [{ id: "detour-yields", movement_id: "detour-out", priority_movement_ids: ["short-out"],
      min_gap_s: 1, priority_lookahead_m: priorityLookahead, when_signal: "permissive_green",
      ...(approachSpeed !== undefined && { approach_speed_mps: approachSpeed }),
      ...(mergeMargin !== undefined && { clearance_margin_s: mergeMargin }) }] },
  signalIntervals: [...phases("short", "red", "green"), ...phases("detour", "green", "permissive_green")],
  arrivals: demand(spec).map(row => ({ id: row.id, type: row.type, tick: ticks(row.at) + 1, start_lane_id: row.start, end_lane_id: "out",
    desired_mps: speed, entry_front_s_m: row.front, entry_speed_mps: row.speed })) });
  for (let i = 0; i < ticks(duration) && Object.keys(trace.row.exits).length < demand(spec).length; i++) {
    const frame = world.step();
    trace.frame(frame.observation.agents, i * step);
    for (const event of frame.events) {
      if (event.type === "despawn" && event.reason === "route_completed") trace.row.exits[event.agent_id] = i * step;
      if (event.type === "route_changed") trace.row.changes.push({ at: i * step, ...event });
      if (isCannotStopEvent(event)) brakes.push(event);
    }
  }
  return { ...trace.result(), brakes };
}

async function sumo(directory, specs, geometry, step, binary, adaptive) {
  const dir = resolve(directory, adaptive ? "sumo-adaptive" : "sumo-fixed");
  await mkdir(dir);
  const requests = specs.flatMap(spec => demand(spec).map(row => ({ ...row, caseId: spec.id }))).sort((a, b) => a.at - b.at);
  const types = Array.from(new Set(requests.map(row => row.type)), type => {
    const brake = corridorVehicleBraking(type);
    const { length_m, width_m } = corridorVehicleFootprint(type), { gap_m } = corridorVehicleSpacing(type);
    return `<vType id="${type}" vClass="${type === "car" ? "passenger" : "truck"}" length="${length_m}" width="${width_m}" minGap="${gap_m}" maxSpeed="${speed}"` +
      ` accel="${corridorVehicleAcceleration(type)}" decel="${brake}" emergencyDecel="${brake}" apparentDecel="${brake}" tau="1"` +
      ' speedFactor="1" speedDev="0" sigma="0" impatience="off" jmTimegapMinor="1" jmAdvance="0"/>';
  });
  const vehicles = requests.map(row => {
    const id = name => `${row.caseId}-${name}`;
    return `<vehicle id="${row.caseId}/${row.id}" type="${row.type}" depart="${row.at.toFixed(3)}" departPos="${row.front}" departSpeed="${row.speed}">` +
      (adaptive && observations.includes(row.id) ? '<param key="has.rerouting.device" value="true"/>' : "") +
      `<route edges="${row.start === "approach" ? id("approach") + " " : ""}${id("short")} ${id("out")}"/></vehicle>`;
  });
  await writeFile(resolve(dir, "routes.xml"), xml("routes", [...types, ...vehicles]));
  const args = ["-n", "../net.xml", "-r", "routes.xml", "-a", "../signals.xml", "--step-length", String(step), "--end", String(duration),
    "--seed", "42", "--no-step-log", "--time-to-teleport", "-1", "--collision.action", "warn", "--collision.check-junctions",
    "--collision.mingap-factor", "0", "--fcd-output", "fcd.xml", "--tripinfo-output", "trips.xml",
    "--vehroute-output", "changes.xml", "--vehroute-output.cost", "--collision-output", "collisions.xml",
    "--precision", "8", ...(adaptive ? ["--device.rerouting.period", "1", "--device.rerouting.adaptation-interval", "1",
      "--device.rerouting.adaptation-steps", "4", "--device.rerouting.pre-period", "1"] : [])];
  const { stdout, stderr } = await exec(binary, args, { cwd: dir });
  await writeFile(resolve(dir, "sumo.log"), stdout + stderr);
  requireValid(!/teleport/i.test(stderr), "SUMO teleported a vehicle");
  const rows = new Map(specs.map(spec => [spec.id, { trace: monitor(), collisions: 0 }]));
  const fcd = await readFile(resolve(dir, "fcd.xml"), "utf8");
  for (const [, time, batch] of fcd.matchAll(/<timestep time="([^"]+)">([\s\S]*?)<\/timestep>/g)) {
    const frames = new Map();
    for (const [line] of batch.matchAll(/<vehicle\s[^>]+/g)) {
      const a = attrs(line), [caseId, id] = a.id.split("/");
      const yaw = (90 - Number(a.angle)) * Math.PI / 180, dx = Math.cos(yaw), dy = Math.sin(yaw);
      const footprint = corridorVehicleFootprint(a.type);
      if (!frames.has(caseId)) frames.set(caseId, []);
      frames.get(caseId).push({ id, ...footprint, valid: true, yaw_rad: yaw,
        lane_id: a.lane.startsWith(`${caseId}-`) ? a.lane.slice(caseId.length + 1, -2) : a.lane,
        position_m: [Number(a.x) - dx * footprint.length_m / 2, Number(a.y) - geometry.get(caseId).y - dy * footprint.length_m / 2, 0],
        velocity_mps: [dx * Number(a.speed), dy * Number(a.speed), 0] });
    }
    for (const [id, agents] of frames) rows.get(id).trace.frame(agents, Number(time));
  }
  for (const [tag, file] of [["tripinfo", "trips.xml"], ["collision", "collisions.xml"]]) {
    const data = await readFile(resolve(dir, file), "utf8");
    for (const [line] of data.matchAll(new RegExp(`<${tag}\\s[^>]+`, "g"))) {
      const row = attrs(line), [caseId, id] = (row.id ?? row.collider).split("/");
      const report = rows.get(caseId);
      if (tag === "collision") report.collisions++;
      else report.trace.row.exits[id] = Number(row.arrival);
    }
  }
  const changes = await readFile(resolve(dir, "changes.xml"), "utf8");
  for (const [, vehicle, body] of changes.matchAll(/<vehicle ([^>]+)>([\s\S]*?)<\/vehicle>/g)) {
    const { id: vehicleId } = attrs(vehicle), [caseId, id] = vehicleId.split("/");
    for (const [line] of body.matchAll(/<route\s[^>]*replacedAtTime=[^>]+/g)) rows.get(caseId).trace.row.changes.push({ id, ...attrs(line) });
  }
  return new Map([...rows].map(([id, { trace, collisions }]) => [id, { ...trace.result(), collisions }]));
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { "step-ms": { type: "string", default: "100" },
    "merge-stress": { type: "boolean" }, "merge-holdout": { type: "boolean" }, "approach-study": { type: "boolean" },
    "visibility-range-m": { type: "string", default: "30" }, "queue-routing-study": { type: "boolean" },
    "approach-length-m": { type: "string", default: "60" }, case: { type: "string" } } });
  const step = Number(values["step-ms"]) / 1000;
  const visibility = Number(values["visibility-range-m"]);
  const approachLength = Number(values["approach-length-m"]);
  requireValid(nativeCore && positionals.length === 1 && [0.05, 0.1, 0.2].includes(step), "Activate Junction C++ and specify a new output directory");
  requireValid(Number.isFinite(visibility) && visibility > 0, "Expected a positive priority visibility distance");
  requireValid(Number.isFinite(approachLength) && approachLength >= 25 && approachLength <= 200, "Expected an approach length of 25 to 200 m");
  const directory = resolve(positionals[0]);
  await mkdir(directory);
  const { binaries, versions } = await loadYingcaiSumoTools({});
  const independent = Boolean(values["merge-holdout"]);
  const redTimes = independent ? [4, 11, 21, 36] : [0, 6, 18, 32];
  const offsets = independent ? [1, 3, 7] : [2, 4, 6];
  const matrix = values["merge-stress"] || independent ? redTimes.flatMap(red => [Math.max(2, red - 8), red + 3].flatMap(departure =>
    offsets.flatMap(recoveryOffset => [false, true].map(truck => ({
      id: `r${red}-d${departure}-o${recoveryOffset}-t${Number(truck)}`, red, departure, recoveryOffset, truck, independent,
    }))))) : [0, 6, 12, 18, 26, 40].flatMap(red => [3, 8, 14, 23].map(departure => ({ id: `r${red}-d${departure}`, red, departure })));
  const specs = values.case ? matrix.filter(spec => spec.id === values.case) : matrix;
  requireValid(specs.length, "Unknown case in the selected routing matrix");
  const geometry = await buildNetwork(directory, specs, binaries.netconvert, approachLength);
  const [fixed, adaptive] = await Promise.all([false, true].map(value => sumo(directory, specs, geometry, step, binaries.sumo, value)));
  const rows = specs.map(spec => {
    const state = geometry.get(spec.id);
    const baseline = junction(state, spec, step, false), candidate = junction(state, spec, step, true);
    const parallel = { concurrent: true }, withHandoff = { ...parallel, recentCredit: true };
    const concurrent = junction(state, spec, step, false, parallel), concurrent_candidate = junction(state, spec, step, true, parallel);
    const handoff = junction(state, spec, step, false, withHandoff), handoff_candidate = junction(state, spec, step, true, withHandoff);
    const forecast = junction(state, spec, step, true, { ...withHandoff, mergeMargin: 0.5 });
    const wider = { ...withHandoff, mergeMargin: 2, priorityLookahead: visibility };
    const wider_forecast = junction(state, spec, step, true, wider);
    const approach_limits = values["approach-study"] ? Object.fromEntries([4, 6, 8].map(approachSpeed =>
      [approachSpeed, junction(state, spec, step, true, { ...wider, approachSpeed })])) : undefined;
    const routingSafety = { ...wider, approachSpeed: 4 };
    const queueModes = values["queue-routing-study"] ? {
      fixed: junction(state, spec, step, false, routingSafety),
      snapshot: junction(state, spec, step, true, routingSafety),
      scheduled: junction(state, spec, step, true, { ...routingSafety, delayModel: "scheduled-clearance" }),
    } : undefined;
    const sumo_fixed = fixed.get(spec.id), sumo_adaptive = adaptive.get(spec.id);
    for (const result of [baseline, candidate, concurrent, concurrent_candidate, handoff, handoff_candidate, forecast, wider_forecast,
      sumo_fixed, sumo_adaptive, ...Object.values(approach_limits ?? {}), ...Object.values(queueModes ?? {})]) {
      for (const { id } of demand(spec)) {
        const a = baseline.initial[id], b = result.initial[id];
        requireValid(a && b && Math.abs(a.at - b.at) < 1e-7 && Math.abs(a.speed - b.speed) < 1e-6 &&
          Math.hypot(a.front[0] - b.front[0], a.front[1] - b.front[1]) < 1e-6 &&
          Number.isFinite(result.exits[id]) && Number.isFinite(result.outlet[id]),
        `Unmatched departure or unfinished vehicle ${spec.id}/${id}: ${JSON.stringify([a, b])}`);
      }
    }
    let queueRouting;
    if (queueModes) {
      const route = compileRoutes(state);
      queueRouting = { ...queueModes, route_lengths_m: Object.fromEntries(["short", "detour"].map(lane =>
        [lane, route(["approach", lane, "out"]).length])) };
    }
    return { spec, baseline, candidate, concurrent, concurrent_candidate, handoff, handoff_candidate, forecast, wider_forecast,
      sumo_fixed, sumo_adaptive, ...(approach_limits && { approach_limits }), ...(queueRouting && { queue_routing: queueRouting }) };
  });
  await writeFile(resolve(directory, "report.json"), JSON.stringify({ versions, step_s: step,
    ...(values["approach-study"] && { visibility_range_m: visibility }),
    ...(values["queue-routing-study"] && { approach_length_m: approachLength }), rows }, null, 2) + "\n");
}

if (import.meta.main) await main();
