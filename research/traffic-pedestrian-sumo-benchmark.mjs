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
const DURATION = 36, RELEASE = 6, WALK_START = -10, WALK_END = 7;
const ROAD_EDGE = 2.5, CURB = 1.75, STRIPE = 1.5, CAR_SPEED = 10;
const carShape = corridorVehicleFootprint("car");
const personShape = { length_m: 0.5, width_m: 0.5 };
const attrs = row => Object.fromEntries([...row.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
const xml = (root, rows) => `<${root}>\n${rows.join("\n")}\n</${root}>\n`;

function demand(spec) {
  const vehicles = [{ id: "car", at: 0, lane: "in", front: spec.front, speed: CAR_SPEED }];
  if (spec.follower) vehicles.push({ id: "follower", at: 0.4, lane: "in", front: spec.front - 17, speed: CAR_SPEED });
  if (spec.outlet) vehicles.unshift({ id: "queue", at: 0, lane: "out", front: 5, speed: 0 });
  const walkers = [{ id: "person", at: 0, speed: spec.walk }];
  if (spec.second) walkers.push({ id: "second", at: 1, speed: spec.walk });
  return { vehicles, walkers };
}

function monitor() {
  const audit = createCorridorFootprintAudit({ includeSameSection: true, includeMovements: true,
    includeCrosswalks: true, captureWitnesses: true, sweptActor: agent => agent.type === "pedestrian" });
  const initial = {}, gates = {}, previous = new Map();
  return {
    observe(agents, at) {
      audit.step(agents);
      for (const agent of agents) {
        const { id, type, position_m: [x, y], length_m: length, yaw_rad: yaw, velocity_mps } = agent;
        const ped = type === "pedestrian";
        const front = x + Math.cos(yaw) * length / 2;
        const speed = Math.hypot(...velocity_mps);
        initial[id] ??= { at, position: [ped ? x : front, y], speed };
        const values = ped ? { curb_entry: y + CURB, clear: y - CURB - length / 2, finish: y - 6 } :
          { entry: front + ROAD_EDGE, clear: x - length / 2 - STRIPE, finish: front - 85 };
        const row = gates[id] ??= {};
        if (!ped && id !== "queue" && speed < CAR_SPEED - 0.02) row.first_slowdown ??= at;
        if (id === "queue" && speed >= 0.02) row.restart ??= at;
        for (const [gate, distance] of Object.entries(values)) {
          const before = previous.get(id);
          if (row[gate] !== undefined || distance < 0) continue;
          if (!before || before.values[gate] >= 0) row[gate] = at;
          else row[gate] = at - (at - before.at) * distance / (distance - before.values[gate]);
        }
        previous.set(id, { values, at });
      }
    },
    finish() { return { initial, gates, footprint: audit.result() }; },
  };
}

export function runPedestrianZebra(spec, step, preview, previewStop, behaviourLegacy) {
  const world = new CorridorWorld(), observe = monitor(), completed = {}, brakes = [];
  const { vehicles, walkers } = demand(spec);
  const tickAt = seconds => Math.round(seconds / step) + 1;
  const lane = (id, from, to, successors) => ({
    id, width_m: 3.5, centerline_m: [[from, 0, 0], [to, 0, 0]], allowed_types: ["car"], successors,
  });
  const sample = world.reset({
    manifest: { schema_version: "0.1", site_id: "synthetic", scenario_id: "pedestrian-zebra",
      coordinate_frame: { axes: "ENU" }, step_ns: Math.round(step * 1e9), duration_ticks: Math.round(DURATION / step),
      closed_loop: { model: "lane-following-v1", following: "leader-braking-v1",
        external_flow: true, boundary_exchange: "synchronous-v1", ...(behaviourLegacy !== undefined && { behaviour_legacy: behaviourLegacy }) } },
    map: { topology_version: "connected-3d-v1", lanes: [lane("in", -100, -ROAD_EDGE, ["out"]), lane("out", ROAD_EDGE, 100, [])],
      movements: [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: [[-ROAD_EDGE, 0, 0], [ROAD_EDGE, 0, 0]] }],
      stop_lines: [], signal_groups: [],
      crosswalks: [{ id: "walk", path_m: [[0, WALK_START, 0], [0, WALK_END, 0]], conflict_movement_ids: ["through"],
        pedestrian_flow: { width_m: STRIPE * 2, columns: 1, following_gap_m: 0.2 },
        conflict_bands: [{ movement_id: "through", start_s_m: -CURB - WALK_START, end_s_m: CURB - WALK_START,
          ...(preview && { yield_preview_s: preview }), ...(previewStop && { yield_preview_stop_s: previewStop }) }] }] },
    arrivals: vehicles.map(row => ({ id: row.id, type: "car", tick: tickAt(row.at), start_lane_id: row.lane, end_lane_id: "out",
      desired_mps: CAR_SPEED, entry_speed_mps: row.speed, entry_front_s_m: row.front })),
    pedestrians: walkers.map(row => ({ id: row.id, tick: tickAt(row.at), crosswalk_id: "walk", speed_mps: row.speed })),
  });
  requireValid(sample.agents.length === 0, "Expected scheduled arrivals");
  for (let tick = 1; tick <= Math.round(DURATION / step); tick++) {
    const held = spec.outlet && tick > 1 && tick < tickAt(RELEASE);
    const frame = world.step({ target_tick: tick, ...(held && { speed_caps: [{ agent_id: "queue", max_speed_mps: 0 }] }) });
    const at = (tick - 1) * step;
    observe.observe(frame.observation.agents, at);
    for (const event of frame.events) {
      if (event.type === "despawn") completed[event.agent_id] = at;
      if (isCannotStopEvent(event)) brakes.push(event);
    }
  }
  return { ...observe.finish(), completed, brakes };
}

async function reference(directory, specs, step, binaries) {
  const nodes = [], edges = [], links = [], requests = [];
  for (const [index, spec] of specs.entries()) {
    const id = key => `${spec.id}-${key}`, y = index * 100;
    for (const [key, x, dy] of [["a", -100, 0], ["c", 0, 0], ["b", 100, 0], ["s", 0, -30], ["n", 0, 30]]) {
      nodes.push(`<node id="${id(key)}" x="${x}" y="${y + dy}"${key === "c" ? ' type="priority"' : ""}/>`);
    }
    for (const [key, from, to, width, allow, speed] of [["in", "a", "c", 3.5, "passenger", CAR_SPEED],
      ["out", "c", "b", 3.5, "passenger", CAR_SPEED], ["walk-in", "s", "c", 2, "pedestrian", 3],
      ["walk-out", "c", "n", 2, "pedestrian", 3]]) {
      edges.push(`<edge id="${id(key)}" from="${id(from)}" to="${id(to)}" numLanes="1" width="${width}"` +
        ` allow="${allow}" speed="${speed}" spreadType="center"/>`);
    }
    links.push(`<connection from="${id("in")}" to="${id("out")}" fromLane="0" toLane="0" keepClear="true"/>`,
      `<crossing node="${id("c")}" edges="${id("out")}" priority="true" width="${STRIPE * 2}"/>`);
    const { vehicles, walkers } = demand(spec);
    for (const row of vehicles) requests.push([row.at,
      `<vehicle id="${spec.id}/${row.id}" type="car" depart="${row.at}" departPos="${row.front}" departSpeed="${row.speed}">` +
      `<route edges="${row.lane === "in" ? `${id("in")} ` : ""}${id("out")}"/>` +
      (row.id === "queue" ? `<stop lane="${id("out")}_0" endPos="${row.front}" until="${RELEASE}"/>` : "") + "</vehicle>"]);
    for (const row of walkers) requests.push([row.at,
      `<person id="${spec.id}/${row.id}" type="ped" depart="${row.at}" departPos="${30 + WALK_START}">` +
      `<walk edges="${id("walk-in")} ${id("walk-out")}" departPosLat="center" speed="${row.speed}" arrivalPos="${WALK_END - 3.25}"/></person>`]);
  }
  const brake = corridorVehicleBraking("car");
  const route = [`<vType id="car" length="${carShape.length_m}" width="${carShape.width_m}" minGap="${corridorVehicleSpacing("car").gap_m}"` +
    ` maxSpeed="${CAR_SPEED}" accel="${corridorVehicleAcceleration("car")}" decel="${brake}" emergencyDecel="${brake}"` +
    ` sigma="0" speedFactor="1" speedDev="0" impatience="off" jmAdvance="0"/>`,
  `<vType id="ped" vClass="pedestrian" length="${personShape.length_m}" width="${personShape.width_m}" maxSpeed="2" speedFactor="1" speedDev="0"/>`,
  ...requests.sort(([a], [b]) => a - b).map(([, row]) => row)];
  for (const [name, rows] of [["nodes", nodes], ["edges", edges], ["connections", links], ["routes", route]]) {
    await writeFile(resolve(directory, `${name}.xml`), xml(name, rows));
  }
  await exec(binaries.netconvert, ["-n", "nodes.xml", "-e", "edges.xml", "-x", "connections.xml", "-o", "net.xml",
    "--offset.disable-normalization", "--precision", "8"], { cwd: directory });
  const net = await readFile(resolve(directory, "net.xml"), "utf8");
  const lanes = new Map([...net.matchAll(/<lane\s[^>]+/g)].map(([row]) => { const a = attrs(row); return [a.id, a]; }));
  const connections = new Map([...net.matchAll(/<connection\s[^>]+/g)].map(([row]) => { const a = attrs(row); return [a.from, a]; }));
  for (const [index, spec] of specs.entries()) {
    const id = key => `${spec.id}-${key}`, y = index * 100;
    for (const [key, width, points] of [[`${id("in")}_0`, 3.5, [[-100, y], [-ROAD_EDGE, y]]],
      [`${id("out")}_0`, 3.5, [[ROAD_EDGE, y], [100, y]]], [`:${id("c")}_0_0`, 3.5, [[-ROAD_EDGE, y], [ROAD_EDGE, y]]],
      [`:${id("c")}_c0_0`, STRIPE * 2, [[0, y - CURB], [0, y + CURB]]]]) {
      const lane = lanes.get(key);
      const actual = lane?.shape.split(" ").map(point => point.split(",").map(Number));
      requireValid(Number(lane?.width) === width && JSON.stringify(actual) === JSON.stringify(points), `Unmatched SUMO geometry for ${key}`);
    }
    const road = connections.get(id("in")), zebra = connections.get(`:${id("c")}_w1`);
    requireValid(road?.state === "m" && road.via === `:${id("c")}_0_0` &&
      zebra?.state === "M" && zebra.to === `:${id("c")}_c0`, `Expected native zebra priority in ${spec.id}`);
  }
  const run = await exec(binaries.sumo, ["-n", "net.xml", "-r", "routes.xml", "--step-length", String(step), "--end", String(DURATION),
    "--seed", "42", "--time-to-teleport", "-1", "--pedestrian.striping.dawdling", "0", "--collision.action", "warn",
    "--collision.check-junctions", "--collision.mingap-factor", "0", "--fcd-output", "fcd.xml",
    "--collision-output", "collisions.xml", "--tripinfo-output", "trips.xml", "--precision", "8", "--no-step-log"], { cwd: directory });
  await writeFile(resolve(directory, "sumo.log"), run.stdout + run.stderr);
  requireValid(!/teleport|is jammed/i.test(run.stderr), "Reference used SUMO teleport or pedestrian jam recovery");
  const rows = new Map(specs.map((spec, index) => [spec.id, { y: index * 100, monitor: monitor(), collisions: 0, completed: {} }]));
  const fcd = await readFile(resolve(directory, "fcd.xml"), "utf8");
  for (const [, time, data] of fcd.matchAll(/<timestep time="([^"]+)">([\s\S]*?)<\/timestep>/g)) {
    const cases = new Map();
    for (const [line, tag] of data.matchAll(/<(vehicle|person)\s[^>]+/g)) {
      const r = attrs(line), [caseId, id] = r.id.split("/"), ped = tag === "person";
      const yaw = (90 - Number(r.angle)) * Math.PI / 180, dx = Math.cos(yaw), dy = Math.sin(yaw);
      const offset = ped ? 0 : carShape.length_m / 2;
      const velocity = Number(r.speed);
      if (!cases.has(caseId)) cases.set(caseId, []);
      cases.get(caseId).push({ id, valid: true, type: ped ? "pedestrian" : "car", ...(ped ? personShape : carShape), yaw_rad: yaw,
        ...(ped ? { crosswalk_id: "walk" } : { lane_id: r.lane }),
        position_m: [Number(r.x) - dx * offset, Number(r.y) - rows.get(caseId).y - dy * offset, 0],
        velocity_mps: [dx * velocity, dy * velocity, 0] });
    }
    for (const [id, agents] of cases) rows.get(id).monitor.observe(agents, Number(time));
  }
  const trips = await readFile(resolve(directory, "trips.xml"), "utf8");
  for (const [line] of trips.matchAll(/<tripinfo\s[^>]+/g)) {
    const row = attrs(line), [caseId, id] = row.id.split("/");
    rows.get(caseId).completed[id] = Number(row.arrival);
  }
  for (const [, line, walk] of trips.matchAll(/(<personinfo\s[^>]+)>\s+(<walk\s[^>]+)>/g)) {
    const [caseId, id] = attrs(line).id.split("/");
    rows.get(caseId).completed[id] = Number(attrs(walk).arrival);
  }
  const collisions = await readFile(resolve(directory, "collisions.xml"), "utf8");
  for (const [line] of collisions.matchAll(/<collision\s[^>]+/g)) rows.get(attrs(line).collider.split("/")[0]).collisions++;
  return new Map([...rows].map(([id, row]) => [id, { ...row.monitor.finish(), collisions: row.collisions, completed: row.completed }]));
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    "step-ms": { type: "string", default: "100" }, case: { type: "string" },
  } });
  const step = Number(values["step-ms"]) / 1000;
  requireValid(nativeCore && positionals.length === 1 && [0.05, 0.1, 0.2].includes(step), "Activate Junction C++ and provide an output directory");
  const directory = resolve(positionals[0]);
  await mkdir(directory);
  const { binaries, versions } = await loadYingcaiSumoTools({});
  const specs = [];
  for (const front of [55, 65, 73, 80]) for (const walk of [1.2, 2]) for (const follower of [false, true]) {
    for (const second of [false, true]) for (const outlet of [false, true]) {
      specs.push({ id: `case-${specs.length}`, front, walk, follower, second, outlet });
    }
  }
  const chosen = values.case ? specs.filter(spec => spec.id === values.case) : specs;
  requireValid(chosen.length, "Unknown pedestrian benchmark case");
  const sumo = await reference(directory, chosen, step, binaries);
  const rows = chosen.map(spec => {
    const band = runPedestrianZebra(spec, step, 0), preview = runPedestrianZebra(spec, step, 3),
      stopPreview = runPedestrianZebra(spec, step, 3, 0.65), solo = sumo.get(spec.id);
    const { vehicles, walkers } = demand(spec);
    for (const [arm, result] of Object.entries({ band, preview, stop_preview: stopPreview, sumo: solo })) {
      if (spec.outlet) requireValid(Math.abs(result.gates.queue?.restart - RELEASE) < 1e-6,
        `Unmatched outlet release in ${spec.id}/${arm}`);
      for (const row of [...vehicles, ...walkers]) {
        const actual = result.initial[row.id], expected = band.initial[row.id];
        requireValid(actual && expected && Math.abs(actual.at - expected.at) < 1e-6 &&
          Math.hypot(...actual.position.map((value, axis) => value - expected.position[axis])) < 1e-6 &&
          Math.abs(actual.speed - expected.speed) < 1e-6 && Number.isFinite(result.completed[row.id]) &&
          Number.isFinite(result.gates[row.id].finish) && Number.isFinite(result.gates[row.id].clear),
          `Unmatched admission or incomplete ${spec.id}/${row.id}/${arm}: ${JSON.stringify({ expected, actual, completed: result.completed })}`);
      }
    }
    return { spec, band, preview, stop_preview: stopPreview, sumo: solo };
  });
  await writeFile(resolve(directory, "report.json"), JSON.stringify({ versions, step_s: step, rows }, null, 2) + "\n");
}

if (import.meta.main) await main();
