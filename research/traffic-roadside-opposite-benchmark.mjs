import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { promisify } from "node:util";

import { nativeCore } from "../physics/native-core.js";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { corridorVehicleAcceleration, corridorVehicleBraking, corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { footprint } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";
import { runRoadsideProbe } from "./traffic-roadside-closed-loop.mjs";
import { loadYingcaiSumoTools } from "./yingcai-sumo.mjs";

const exec = promisify(execFile);
const width = 3.5, parkedStation = 45, west = -50, east = 350, removal = 25, measurement = 95;
const attr = line => Object.fromEntries([...line.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
const xml = (tag, rows) => `<${tag}>\n${rows.join("\n")}\n</${tag}>\n`;

export function createOppositeMonitor(parkedFront) {
  const audit = createCorridorFootprintAudit({ includeSameSection: true, captureWitnesses: true, sweptActor: agent => agent.id === "ego" });
  const initial = {}, completed = {};
  let crossed, returned, oppositeSince, crossingFrames = 0, parkedLast, onset;
  function step(agents, time) {
    if (completed.ego === undefined || completed.follower === undefined && "follower" in initial) audit.step(agents);
    for (const agent of agents) {
      const { id, position_m: [x, y], velocity_mps } = agent;
      initial[id] ??= { time, x, y, speed: Math.hypot(...velocity_mps) };
      if (id === "parked") parkedLast = time;
      if (id === "ego" || id === "follower") {
        if (x >= measurement) completed[id] ??= time;
      }
      if (id !== "ego" || completed.ego !== undefined) continue;
      const body = footprint(agent);
      const lateralRadius = Math.abs(body.uy) * body.halfLength + Math.abs(body.ux) * body.halfWidth;
      const longitudinalRadius = Math.abs(body.ux) * body.halfLength + Math.abs(body.uy) * body.halfWidth;
      if (y + lateralRadius > width / 2 + 1e-8) {
        if (crossed === undefined) {
          crossed = time;
          onset = { x, speed: Math.hypot(...velocity_mps) };
        }
        oppositeSince = time;
        crossingFrames++;
      } else if (oppositeSince !== undefined && x - longitudinalRadius >= parkedFront - 1e-8) {
        returned ??= time;
      }
    }
  }
  return { step, result: () => ({ initial, completed, crossed_s: crossed, crossed_state: onset, returned_s: returned,
    opposing_frames: crossingFrames, parked_last_seen_s: parkedLast, audit: audit.result() }) };
}

function demand(input) {
  return [
    { id: "parked", type: input.parkedType, x: parkedStation, y: -input.shift, speed: 0, cruise: 6, lane: "home" },
    { id: "ego", type: "car", x: 0, y: 0, speed: input.approachSpeed, cruise: input.approachSpeed, lane: "home" },
    ...(input.follower ? [{ id: "follower", type: "car", x: input.followerStart, y: 0, speed: 8, cruise: 10, lane: "home" }] : []),
    ...(input.traffic ? [{ id: "oncoming", type: "car", x: parkedStation + input.traffic.speed * input.traffic.atStation,
      y: width, speed: input.traffic.speed, cruise: input.traffic.speed, lane: "opposing" }] : []),
  ];
}

async function buildNetwork(directory, cases, binaries) {
  const nodes = [], edges = [];
  for (const { id, y } of cases) {
    nodes.push(`<node id="${id}-w" x="${west}" y="${y + width / 2}" type="dead_end"/>`,
      `<node id="${id}-e" x="${east}" y="${y + width / 2}" type="dead_end"/>`);
    edges.push(`<edge id="${id}-home" from="${id}-w" to="${id}-e" numLanes="1" width="${width}" speed="16" spreadType="right">` +
      `<neigh lane="${id}-opposing_0"/></edge>`,
    `<edge id="${id}-opposing" from="${id}-e" to="${id}-w" numLanes="1" width="${width}" speed="16" spreadType="right">` +
      `<neigh lane="${id}-home_0"/></edge>`);
  }
  await Promise.all([["nodes", nodes], ["edges", edges]].map(([tag, rows]) => writeFile(resolve(directory, `${tag}.xml`), xml(tag, rows))));
  await exec(binaries.netconvert, ["-n", "nodes.xml", "-e", "edges.xml", "-o", "net.xml", "--offset.disable-normalization"],
    { cwd: directory });
  const net = await readFile(resolve(directory, "net.xml"), "utf8");
  const lanes = new Map([...net.matchAll(/<lane\s([^>]+)>\s*<neigh\s([^>]+)>/g)].map(([, row, adjacent]) => {
    const lane = attr(row); return [lane.id, { ...lane, neighbour: attr(adjacent).lane }];
  }));
  for (const { id, y } of cases) for (const [lane, expected, adjacent] of [
    ["home", [[west, y], [east, y]], "opposing"],
    ["opposing", [[east, y + width], [west, y + width]], "home"],
  ]) {
    const actual = lanes.get(`${id}-${lane}_0`);
    requireValid(actual?.neighbour === `${id}-${adjacent}_0` && Number(actual.length) === east - west &&
      Number(actual.width) === width && JSON.stringify(actual.shape.split(" ").map(point => point.split(",").map(Number))) === JSON.stringify(expected),
    `Unmatched SUMO alignment: ${id}/${lane}`);
  }
}

function makeRoutes(cases, enabled) {
  const types = new Map(), vehicles = [];
  for (const { id, input } of cases) for (const row of demand(input)) {
    const { length_m, width_m } = corridorVehicleFootprint(row.type);
    const { gap_m } = corridorVehicleSpacing(row.type), brake = corridorVehicleBraking(row.type);
    const type = `${row.id}-${row.type}-${row.cruise}`, lane = `${id}-${row.lane}`;
    types.set(type, `<vType id="${type}" vClass="${row.type === "car" ? "passenger" : "truck"}" length="${length_m}" width="${width_m}"` +
      ` minGap="${gap_m}" maxSpeed="${row.cruise}" accel="${corridorVehicleAcceleration(row.type)}" decel="${brake}"` +
      ` apparentDecel="${brake}" emergencyDecel="${brake}" tau="1" sigma="0" speedFactor="1" speedDev="0"` +
      ` laneChangeModel="LC2013" lcOpposite="${enabled && row.id === "ego" ? 1 : 0}"/>`);
    const front = (row.lane === "home" ? row.x - west : east - row.x) + length_m / 2;
    const parked = row.id === "parked";
    vehicles.push(`<vehicle id="${id}/${row.id}" type="${type}" depart="0" departPos="${front}" departSpeed="${row.speed}"` +
      ` departPosLat="${row.lane === "home" ? row.y : 0}"${parked ? ` arrivalPos="${front}"` : ""}>` +
      `<route edges="${lane}"/>` + (parked ? `<stop lane="${lane}_0" endPos="${front}" until="${removal}"/>` : "") + "</vehicle>");
  }
  return xml("routes", [...types.values(), ...vehicles]);
}

async function sumo(directory, cases, step, binaries, enabled) {
  const dir = resolve(directory, enabled ? "sumo-opposite" : "sumo-wait");
  await mkdir(dir);
  await writeFile(resolve(dir, "routes.xml"), makeRoutes(cases, enabled));
  const log = await exec(binaries.sumo, ["-n", "../net.xml", "-r", "routes.xml", "--step-length", String(step), "--end", "47",
    "--lanechange.duration", "3", "--seed", "42", "--no-step-log", "--time-to-teleport", "-1", "--collision.action", "warn",
    "--collision.mingap-factor", "0", "--fcd-output", "fcd.xml", "--lanechange-output", "lanechanges.xml", "--tripinfo-output", "trips.xml",
    "--collision-output", "collisions.xml", "--precision", "8"], { cwd: dir });
  await writeFile(resolve(dir, "sumo.log"), log.stdout + log.stderr);
  requireValid(!/teleport/i.test(log.stderr), "SUMO teleported a comparison vehicle");
  const rows = new Map(cases.map(spec => [spec.id, { ...spec, monitor: createOppositeMonitor(parkedStation +
    corridorVehicleFootprint(spec.input.parkedType).length_m / 2), lane_changes: [], collisions: 0 }]));
  const fcd = await readFile(resolve(dir, "fcd.xml"), "utf8");
  for (const [, time, content] of fcd.matchAll(/<timestep time="([^"]+)">([\s\S]*?)<\/timestep>/g)) {
    const frames = new Map();
    for (const [line] of content.matchAll(/<vehicle\s[^>]+/g)) {
      const vehicle = attr(line), [caseId, id] = vehicle.id.split("/");
      const { y, input } = rows.get(caseId);
      const type = id === "parked" ? input.parkedType : "car";
      const shape = corridorVehicleFootprint(type);
      const yaw = (90 - Number(vehicle.angle)) * Math.PI / 180, dx = Math.cos(yaw), dy = Math.sin(yaw);
      const speed = Number(vehicle.speed);
      if (!frames.has(caseId)) frames.set(caseId, []);
      frames.get(caseId).push({ id, type, valid: true, lane_id: vehicle.lane, ...shape, yaw_rad: yaw,
        position_m: [Number(vehicle.x) - shape.length_m / 2 * dx, Number(vehicle.y) - y - shape.length_m / 2 * dy, 0],
        velocity_mps: [dx * speed, dy * speed, 0] });
    }
    for (const [id, agents] of frames) rows.get(id).monitor.step(agents, Number(time));
  }
  for (const [tag, filename] of [["change", "lanechanges.xml"], ["tripinfo", "trips.xml"], ["collision", "collisions.xml"]]) {
    const source = await readFile(resolve(dir, filename), "utf8");
    for (const [line] of source.matchAll(new RegExp(`<${tag}\\s[^>]+`, "g"))) {
      const a = attr(line), [id, role] = (a.id ?? a.collider).split("/");
      const row = rows.get(id);
      if (tag === "change") row.lane_changes.push({ role, time: Number(a.time), from: a.from, to: a.to, reason: a.reason });
      if (tag === "tripinfo" && role === "parked") row.parked_arrival = Number(a.arrival);
      if (tag === "collision") row.collisions++;
    }
  }
  return new Map([...rows].map(([id, row]) => {
    requireValid(row.parked_arrival === removal, `SUMO stopping duration changed in ${id}`);
    return [id, { ...row.monitor.result(), lane_changes: row.lane_changes, collisions: row.collisions }];
  }));
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { "step-ms": { type: "string", default: "100" } } });
  const step = Number(values["step-ms"]) / 1000;
  requireValid(nativeCore && [0.05, 0.1, 0.2].includes(step) && positionals.length === 1, "Activate Junction C++ and specify output directory");
  const directory = resolve(positionals[0]);
  await mkdir(directory);
  const { binaries, versions } = await loadYingcaiSumoTools({});
  const cases = [];
  for (const parkedType of ["car", "heavy_vehicle"]) for (const shift of [0, 0.25]) for (const follower of [false, true]) {
    for (const traffic of [null, { speed: 8, atStation: 9 }, { speed: 13, atStation: 12 }, { speed: 13, atStation: 15 }, { speed: 13, atStation: 21 }]) {
      cases.push({ id: `case-${cases.length}`, y: cases.length * 12,
        input: { step, parkedType, shift, follower, followerStart: -24, traffic, approachSpeed: 6, standoff: 11,
          visibilityRange: 220, obstacleRelease: removal, opposingRoadEnd: east } });
    }
  }
  await buildNetwork(directory, cases, binaries);
  const [waiting, opposite] = await Promise.all([false, true].map(enabled => sumo(directory, cases, step, binaries, enabled)));
  const rows = cases.map(({ id, input }) => {
    const simulate = (policy, retryAfterPassing = false) => {
      const monitor = createOppositeMonitor(parkedStation + corridorVehicleFootprint(input.parkedType).length_m / 2);
      const result = runRoadsideProbe({ ...input, retryAfterPassing }, policy, monitor.step);
      return { ...monitor.result(), decisions: result.events, safety_truncations: result.safety_truncations };
    };
    const comparison = { junction_wait: simulate("side"), junction_forecast: simulate("verified-bypass"),
      junction_known_traffic: simulate("known-traffic-bypass"),
      junction_retry_forecast: simulate("verified-bypass", true),
      junction_retry_known: simulate("known-traffic-bypass", true),
      sumo_wait: waiting.get(id), sumo_opposite: opposite.get(id) };
    for (const arm of Object.values(comparison)) {
      for (const expected of demand(input)) {
        const actual = arm.initial[expected.id];
        requireValid(actual && actual.time === 0 && Math.hypot(actual.x - expected.x, actual.y - expected.y) < 1e-6 &&
          Math.abs(actual.speed - expected.speed) < 1e-6, `Unmatched initial state for ${id}/${expected.id}: ${JSON.stringify(actual)}`);
        if (expected.id === "ego" || expected.id === "follower") requireValid(Number.isFinite(arm.completed[expected.id]),
          `Unfinished ${id}/${expected.id}`);
      }
      requireValid(Math.abs((removal - step) - arm.parked_last_seen_s) < 1e-7, `Unmatched parked removal in ${id}`);
    }
    return { id, input, ...comparison };
  });
  await writeFile(resolve(directory, "report.json"), JSON.stringify({ versions, step_s: step, rows }, null, 2) + "\n");
}

if (import.meta.main) await main();
