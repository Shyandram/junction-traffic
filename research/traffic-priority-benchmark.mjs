import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { promisify } from "node:util";

import { nativeCore } from "../physics/native-core.js";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { CorridorWorld, corridorVehicleAcceleration, corridorVehicleBraking,
  corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { loadYingcaiSumoTools } from "./yingcai-sumo.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const exec = promisify(execFile);
const WIDTH = 3.5, EDGE = 120, INTERIOR = 6.75, APPROACH = EDGE - INTERIOR, END = 110, RELEASE = 6;
const vec = (x, y) => [x, y, 0];
const xml = (root, rows) => `<${root}>\n${rows.join("\n")}\n</${root}>\n`;
const attrs = row => Object.fromEntries([...row.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));

function demand(spec) {
  return [
    { id: "minor", type: spec.type, incoming: "west", outgoing: "east", front: APPROACH - (spec.minorDistance ?? 0.5),
      speed: spec.minorSpeed ?? 0, desired: spec.minor },
    { id: "major", type: "car", incoming: "south", outgoing: "north", front: APPROACH - spec.eta * spec.major,
      speed: spec.major, desired: spec.major },
    ...(spec.backed ? [{ id: "queue", type: "car", incoming: "north", outgoing: "north", front: 8, speed: 0, desired: 9 }] : []),
  ];
}

function monitor(spec) {
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true, sweptActor: agent => agent.id === "minor" });
  const row = { initial: {}, entry_s: {}, cleared_s: {}, completed: {}, priority_loss_mps: 0 };
  const previous = new Map();
  function frame(agents, at) {
    audit.step(agents);
    for (const agent of agents) {
      const { id } = agent;
      const axis = id === "minor" ? 0 : 1;
      const center = agent.position_m[axis];
      const front = center + agent.length_m / 2, rear = center - agent.length_m / 2;
      const speed = Math.hypot(...agent.velocity_mps);
      row.initial[id] ??= { front, speed, at };
      const before = previous.get(id);
      const crossing = (current, threshold) => current >= threshold && before &&
        before.center + (current - center) < threshold ? at - (at - before.at) * (current - threshold) / (center - before.center) : undefined;
      if (id !== "queue") {
        row.entry_s[id] ??= crossing(front, -INTERIOR);
        row.cleared_s[id] ??= crossing(rear, INTERIOR);
      }
      if (id === "major" && !row.cleared_s.major) row.priority_loss_mps = Math.max(row.priority_loss_mps, spec.major - speed);
      previous.set(id, { center, at });
    }
  }
  return { frame, row, finish: () => ({ ...row, footprints: audit.result() }) };
}

export function runJunctionPriority(spec, step, clearanceMargin, approachSpeed) {
  const world = new CorridorWorld();
  const lane = (id, a, b, successors = []) => ({ id, width_m: WIDTH, allowed_types: ["car", "heavy_vehicle"],
    centerline_m: [a, b], successors });
  const lanes = [lane("west", vec(-EDGE, 0), vec(-INTERIOR, 0), ["east"]), lane("east", vec(INTERIOR, 0), vec(EDGE, 0)),
    lane("south", vec(0, -EDGE), vec(0, -INTERIOR), ["north"]), lane("north", vec(0, INTERIOR), vec(0, EDGE))];
  const rows = demand(spec), ticks = Math.round(END / step);
  world.reset({ manifest: { schema_version: "0.1", scenario_id: "priority-benchmark", site_id: "synthetic",
    coordinate_frame: { axes: "ENU" }, step_ns: Math.round(step * 1e9), duration_ticks: ticks,
    closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", external_flow: true, boundary_exchange: "synchronous-v1" } },
  map: { topology_version: "connected-3d-v1", stop_lines: [], signal_groups: [], lanes,
    movements: [{ id: "minor", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [vec(-INTERIOR, 0), vec(INTERIOR, 0)] },
      { id: "major", incoming_lane_id: "south", outgoing_lane_id: "north", path_m: [vec(0, -INTERIOR), vec(0, INTERIOR)] }],
    yield_rules: [{ id: "give-way", movement_id: "minor", priority_movement_ids: ["major"], min_gap_s: 1,
      priority_lookahead_m: spec.visibility ?? APPROACH, ...(approachSpeed !== undefined && { approach_speed_mps: approachSpeed }),
      ...(clearanceMargin !== undefined && { clearance_margin_s: clearanceMargin }) }] },
  arrivals: rows.map(({ id, type, incoming, outgoing, front, speed, desired }) => ({ id, type, tick: 1,
    start_lane_id: incoming, end_lane_id: outgoing, entry_front_s_m: front, entry_speed_mps: speed, desired_mps: desired })) });
  const audit = monitor(spec), brakes = [], waits = [];
  for (let tick = 1; tick <= ticks && Object.keys(audit.row.completed).length < rows.length; tick++) {
    const stop = spec.backed && tick > 1 && (tick - 1) * step < RELEASE - 1e-8;
    const frame = world.step({ target_tick: tick, ...(stop && { speed_caps: [{ agent_id: "queue", max_speed_mps: 0 }] }) });
    audit.frame(frame.observation.agents, (tick - 1) * step);
    for (const event of frame.events) {
      if (event.type === "despawn" && event.reason === "boundary_transfer") audit.row.completed[event.agent_id] = (tick - 1) * step;
      if (isCannotStopEvent(event)) brakes.push(event);
      if (event.type === "yield_wait") waits.push(event);
    }
  }
  return { ...audit.finish(), brakes, waits };
}

async function sumo(directory, specs, step, binaries) {
  const nodes = [], edges = [], connections = [], routes = [], types = new Map();
  for (const [index, spec] of specs.entries()) {
    const id = suffix => `${spec.id}-${suffix}`, y = index * 250;
    nodes.push(`<node id="${id("c")}" x="0" y="${y}" type="priority" radius="5"/>`);
    for (const [side, x, offset] of [["west", -EDGE, 0], ["east", EDGE, 0], ["south", 0, -EDGE], ["north", 0, EDGE]]) {
      nodes.push(`<node id="${id(side)}" x="${x}" y="${y + offset}"/>`);
      const incoming = side === "west" || side === "south";
      edges.push(`<edge id="${id(side)}" from="${id(incoming ? side : "c")}" to="${id(incoming ? "c" : side)}" priority="${x === 0 ? 3 : 1}"` +
        ` speed="16" numLanes="1" width="${WIDTH}" spreadType="center"/>`);
    }
    for (const [from, to] of [["west", "east"], ["south", "north"]]) {
      connections.push(`<connection from="${id(from)}" to="${id(to)}" fromLane="0" toLane="0" keepClear="true"/>`);
    }
    for (const row of demand(spec)) {
      const typeId = `${row.type}-${row.desired}`, { length_m, width_m } = corridorVehicleFootprint(row.type);
      const { gap_m } = corridorVehicleSpacing(row.type), brake = corridorVehicleBraking(row.type);
      types.set(typeId, `<vType id="${typeId}" vClass="${row.type === "car" ? "passenger" : "truck"}"` +
        ` length="${length_m}" width="${width_m}" minGap="${gap_m}" maxSpeed="${row.desired}" accel="${corridorVehicleAcceleration(row.type)}"` +
        ` decel="${brake}" emergencyDecel="${brake}" apparentDecel="${brake}" tau="1" sigma="0" speedFactor="1" speedDev="0"` +
        ' impatience="off" jmTimegapMinor="1" jmAdvance="0"/>');
      const path = row.id === "queue" ? id("north") : `${id(row.incoming)} ${id(row.outgoing)}`;
      routes.push(`<vehicle id="${spec.id}/${row.id}" type="${typeId}" depart="0" departPos="${row.front}" departSpeed="${row.speed}">` +
        `<route edges="${path}"/>` +
        (row.id === "queue" ? `<stop lane="${id("north")}_0" endPos="${row.front}" until="${RELEASE}"/>` : "") + "</vehicle>");
    }
  }
  const inputs = [["nodes", nodes], ["edges", edges], ["connections", connections], ["routes", [...types.values(), ...routes]]];
  await Promise.all(inputs.map(([name, rows]) => writeFile(resolve(directory, `${name}.xml`), xml(name, rows))));
  await exec(binaries.netconvert, ["-n", "nodes.xml", "-e", "edges.xml", "-x", "connections.xml", "-o", "net.xml",
    "--offset.disable-normalization"], { cwd: directory });
  const net = await readFile(resolve(directory, "net.xml"), "utf8");
  const lanes = new Map([...net.matchAll(/<lane\s[^>]+/g)].map(([line]) => { const a = attrs(line); return [a.id, a]; }));
  const links = new Map([...net.matchAll(/<connection\s[^>]+/g)].map(([line]) => { const a = attrs(line); return [a.from, a]; }));
  for (const [index, spec] of specs.entries()) {
    const y = index * 250;
    for (const [side, coordinates] of [["west", [[-EDGE, y], [-INTERIOR, y]]], ["east", [[INTERIOR, y], [EDGE, y]]],
      ["south", [[0, y - EDGE], [0, y - INTERIOR]]], ["north", [[0, y + INTERIOR], [0, y + EDGE]]]]) {
      const lane = lanes.get(`${spec.id}-${side}_0`);
      requireValid(Number(lane?.length) === APPROACH && Number(lane.width) === WIDTH &&
        JSON.stringify(lane.shape.split(" ").map(point => point.split(",").map(Number))) === JSON.stringify(coordinates),
      `Unexpected SUMO geometry in ${spec.id}, ${side}`);
    }
    for (const [side, state, coordinates] of [["west", "m", [[-INTERIOR, y], [INTERIOR, y]]],
      ["south", "M", [[0, y - INTERIOR], [0, y + INTERIOR]]]]) {
      const link = links.get(`${spec.id}-${side}`), via = lanes.get(link?.via);
      requireValid(link?.state === state && Number(via?.length) === 2 * INTERIOR &&
        JSON.stringify(via.shape.split(" ").map(point => point.split(",").map(Number))) === JSON.stringify(coordinates),
      `Unexpected SUMO connector or priority in ${spec.id}, ${side}`);
    }
  }
  const run = await exec(binaries.sumo, ["-n", "net.xml", "-r", "routes.xml", "--step-length", String(step),
    "--end", String(END), "--seed", "42", "--no-step-log", "--time-to-teleport", "-1", "--collision.action", "warn",
    "--collision.check-junctions", "--collision.mingap-factor", "0", "--fcd-output", "fcd.xml", "--tripinfo-output", "trips.xml",
    "--collision-output", "collisions.xml", "--precision", "8"], { cwd: directory });
  await writeFile(resolve(directory, "sumo.log"), run.stdout + run.stderr);
  requireValid(!/teleport/i.test(run.stderr), "SUMO teleported a vehicle");
  const bySpec = new Map(specs.map((spec, i) => [spec.id, { monitor: monitor(spec), y: i * 250, spec, collisions: 0 }]));
  const fcd = await readFile(resolve(directory, "fcd.xml"), "utf8");
  for (const [, seconds, content] of fcd.matchAll(/<timestep time="([^"]+)">([\s\S]*?)<\/timestep>/g)) {
    const groups = new Map();
    for (const [line] of content.matchAll(/<vehicle\s[^>]+/g)) {
      const vehicle = attrs(line), [caseId, id] = vehicle.id.split("/");
      const { spec, y } = bySpec.get(caseId);
      const { length_m, width_m } = corridorVehicleFootprint(id === "minor" ? spec.type : "car");
      const yaw = (90 - Number(vehicle.angle)) * Math.PI / 180, dx = Math.cos(yaw), dy = Math.sin(yaw), speed = Number(vehicle.speed);
      if (!groups.has(caseId)) groups.set(caseId, []);
      groups.get(caseId).push({ id, lane_id: vehicle.lane, valid: true, width_m, length_m, yaw_rad: yaw,
        position_m: [Number(vehicle.x) - dx * length_m / 2, Number(vehicle.y) - y - dy * length_m / 2, 0],
        velocity_mps: [dx * speed, dy * speed, 0] });
    }
    for (const [id, agents] of groups) bySpec.get(id).monitor.frame(agents, Number(seconds));
  }
  for (const [tag, path] of [["tripinfo", "trips.xml"], ["collision", "collisions.xml"]]) {
    const data = await readFile(resolve(directory, path), "utf8");
    for (const [line] of data.matchAll(new RegExp(`<${tag}\\s[^>]+`, "g"))) {
      const row = attrs(line), [caseId, id] = (row.id ?? row.collider).split("/");
      const result = bySpec.get(caseId);
      if (tag === "collision") result.collisions++;
      else result.monitor.row.completed[id] = Number(row.arrival);
    }
  }
  return new Map([...bySpec].map(([id, report]) => [id, { ...report.monitor.finish(), collisions: report.collisions }]));
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { "step-ms": { type: "string", default: "100" },
    "rolling-approach-study": { type: "boolean" } } });
  const step = Number(values["step-ms"]) / 1000;
  requireValid(nativeCore && positionals.length === 1 && [0.05, 0.1, 0.2].includes(step), "Activate Junction C++ and specify a new output directory");
  const directory = resolve(positionals[0]);
  await mkdir(directory);
  const { binaries, versions } = await loadYingcaiSumoTools({});
  const specs = [];
  const rolling = Boolean(values["rolling-approach-study"]);
  if (rolling) for (const type of ["car", "heavy_vehicle"]) for (const minorDistance of [32, 45]) for (const minorSpeed of [8, 12]) {
    for (const eta of [2.6, 3.4, 4.2, 5.2]) for (const backed of [false, true]) specs.push({
      id: `case-${specs.length}`, type, minor: 12, minorDistance, minorSpeed, major: 12, eta, backed, visibility: 30,
    });
  }
  else for (const type of ["car", "heavy_vehicle"]) for (const minor of [2, 5]) for (const major of [9, 13]) {
    for (const eta of [2, 3.5, 5.5, 7]) for (const backed of [false, true]) specs.push({ id: `case-${specs.length}`, type, minor, major, eta, backed });
  }
  const reference = await sumo(directory, specs, step, binaries);
  const rows = specs.map(spec => {
    const baseline = runJunctionPriority(spec, step), clearance = runJunctionPriority(spec, step, 0.5);
    const widerMargin = runJunctionPriority(spec, step, 2), solo = reference.get(spec.id);
    const approachLimits = rolling ? Object.fromEntries([4, 6, 8].map(limit => [limit, runJunctionPriority(spec, step, 2, limit)])) : undefined;
    for (const arm of [baseline, clearance, widerMargin, solo, ...Object.values(approachLimits ?? {})]) {
      for (const { id } of demand(spec)) {
        const a = baseline.initial[id], b = arm.initial[id];
        requireValid(a && b && Math.abs(a.front - b.front) < 1e-5 && Math.abs(a.speed - b.speed) < 1e-5 &&
          a.at === b.at && Number.isFinite(arm.completed[id]) && (id === "queue" || Number.isFinite(arm.cleared_s[id])),
        `Unmatched admission or incomplete vehicle ${id} in ${spec.id}`);
      }
    }
    return { spec, baseline, clearance, wider_margin: widerMargin, sumo: solo, ...(approachLimits && { approach_limits: approachLimits }) };
  });
  await writeFile(resolve(directory, "report.json"), JSON.stringify({ versions, step_s: step, rows }, null, 2) + "\n");
}

if (import.meta.main) await main();
