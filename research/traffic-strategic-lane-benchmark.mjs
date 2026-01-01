import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { promisify } from "node:util";

import { nativeCore } from "../physics/native-core.js";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { COMPACT_KEEP_CLEAR_COMMITMENT } from "./corridor-lane-change.mjs";
import { CorridorWorld, corridorVehicleAcceleration, corridorVehicleBraking,
  corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { loadYingcaiSumoTools } from "./yingcai-sumo.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const exec = promisify(execFile);
const WIDTH = 3.5, LOCKED = 55, OUTLET = 100, DURATION = 50;
const shape = corridorVehicleFootprint("car"), brake = corridorVehicleBraking("car");
const xml = (tag, rows) => `<${tag}>\n${rows.join("\n")}\n</${tag}>\n`;
const attrs = row => Object.fromEntries([...row.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
const roadY = lane => (lane - 0.5) * WIDTH;

function markingIntersectionFront(x, y, yaw) {
  const dx = Math.cos(yaw), dy = Math.sin(yaw);
  const halfLength = shape.length_m / 2, halfWidth = shape.width_m / 2;
  const corners = [[halfLength, halfWidth], [-halfLength, halfWidth],
    [-halfLength, -halfWidth], [halfLength, -halfWidth]].map(([long, lat]) =>
    [x + long * dx - lat * dy, y + long * dy + lat * dx]);
  let front = -Infinity;
  for (let i = 0; i < corners.length; i++) {
    const [x0, y0] = corners[i], [x1, y1] = corners[(i + 1) % corners.length];
    if (Math.abs(y0) < 1e-8) front = Math.max(front, x0);
    if (y0 * y1 < 0) front = Math.max(front, x0 + (x1 - x0) * y0 / (y0 - y1));
  }
  return front;
}

function demand(spec) {
  const rows = [{ id: "ego", lane: 0, front: spec.front, speed: spec.speed, cruise: spec.speed, destination: "ramp" }];
  const follower = { id: "target", lane: 1, destination: "ramp" };
  if (spec.traffic === "rolling") rows.unshift({ ...follower, front: spec.front + 7, speed: 6, cruise: 6 });
  if (spec.traffic === "closing") rows.unshift({ ...follower, front: spec.front - 7, speed: 15, cruise: 15 });
  if (spec.release) rows.unshift({ ...follower, front: Math.min(spec.window - 1, spec.front + 10),
    speed: 0, cruise: 10, release: spec.release });
  if (spec.sourceFollower) rows.push({ id: "source-rear", lane: 0, front: spec.front - 7.5,
    time: 1, speed: 6, cruise: spec.speed, destination: "next" });
  return rows;
}

function monitor(spec) {
  const initial = {}, last = {}, exitLane = {}, firstExit = {}, restart = {};
  const audit = createCorridorFootprintAudit({ includeSameSection: true, sweptActor: row => row.id === "ego", captureWitnesses: true });
  let egoStoppedSeconds = 0, maxTargetDeceleration = 0;
  let sourceRearStoppedSeconds = 0, maxSourceRearDeceleration = 0;
  let egoAlignedInWindow = null, egoSolidMarking = null;
  return {
    frame(agents, time, step) {
      audit.step(agents);
      for (const row of agents) {
        const { id, position_m: [x, y], velocity_mps, yaw_rad } = row;
        const speed = Math.hypot(...velocity_mps), front = x + Math.cos(yaw_rad) * shape.length_m / 2;
        initial[id] ??= { time, front, lateral: y, speed };
        if (id === "ego") {
          if (speed < 0.05) egoStoppedSeconds += step;
          if (Math.abs(y - roadY(1)) < 1e-5 && Math.abs(yaw_rad) < 1e-5 && front <= spec.window + 1e-6) {
            egoAlignedInWindow ??= { time, front };
          }
          const markingFront = markingIntersectionFront(x, y, yaw_rad);
          if (markingFront > spec.window + 1e-6) egoSolidMarking ??= { time, front: markingFront };
        }
        if (id === "target" && last[id]) maxTargetDeceleration = Math.max(maxTargetDeceleration, (last[id].speed - speed) / step);
        if (id === "source-rear") {
          if (speed < 0.05) sourceRearStoppedSeconds += step;
          if (last[id]) maxSourceRearDeceleration = Math.max(maxSourceRearDeceleration, (last[id].speed - speed) / step);
        }
        if (id === "target" && spec.release && speed > 0.02) restart[id] ??= time;
        const outlet = spec.window + LOCKED;
        if (x >= outlet && firstExit[id] === undefined) {
          exitLane[id] ??= y > 0 ? "ramp" : "next";
          const previous = last[id];
          firstExit[id] = previous?.x < outlet
            ? previous.time + (time - previous.time) * (outlet - previous.x) / (x - previous.x)
            : time;
        }
        last[id] = { time, x, y, speed };
      }
    },
    finish() { return { initial, last, exit_lane: exitLane, first_exit_s: firstExit, restart,
      ego_stopped_s: egoStoppedSeconds, ego_aligned_in_window: egoAlignedInWindow, ego_solid_marking: egoSolidMarking,
      max_target_deceleration_mps2: maxTargetDeceleration, source_rear_stopped_s: sourceRearStoppedSeconds,
      max_source_rear_deceleration_mps2: maxSourceRearDeceleration, footprint: audit.result() }; },
  };
}

export function runStrategicJunction(spec, step, { continuation = false, compact = false } = {}) {
  const world = new CorridorWorld(), observer = monitor(spec), events = [], completed = {};
  const at = spec.window + LOCKED;
  const lane = (id, y, from, to, successors = []) => ({
    id, centerline_m: [[from, y, 0], [to, y, 0]], allowed_types: ["car"], width_m: WIDTH, speed_limit_mps: 15, successors,
  });
  const duration = Math.round(DURATION / step);
  world.reset({
    manifest: { schema_version: "0.1", site_id: "synthetic", scenario_id: "strategic-lane-choice", coordinate_frame: { axes: "ENU" },
      step_ns: Math.round(step * 1e9), duration_ticks: duration, closed_loop: { model: "lane-following-v1", following: "leader-braking-v1",
        external_flow: true, boundary_exchange: "synchronous-v1" } },
    map: { topology_version: "connected-3d-v1", movements: [], stop_lines: [], signal_groups: [],
      lanes: [lane("source", roadY(0), 0, at, ["next"]), lane("target", roadY(1), 0, at, ["ramp"]),
        lane("next", roadY(0), at, at + OUTLET), lane("ramp", roadY(1), at, at + OUTLET)],
      lane_change_zones: [{ id: "exit-window", source_lane_id: "source", target_lane_id: "target",
        source_s_m: [0, spec.window], target_s_m: [0, spec.window], allowed_types: ["car"], source: "synthetic dashed marking",
        ...(compact && { commitment_policy: COMPACT_KEEP_CLEAR_COMMITMENT }) }] },
    arrivals: demand(spec).map(row => ({ id: row.id, type: "car", tick: 1 + Math.round((row.time ?? 0) / step),
      start_lane_id: row.lane ? "target" : "source",
      end_lane_id: row.destination, entry_front_s_m: row.front, entry_speed_mps: row.speed, desired_mps: row.cruise,
      ...(continuation && row.id === "ego" && { missed_exit_end_lane_id: "next" }) })),
  });
  for (let tick = 1; tick <= duration; tick++) {
    const time = (tick - 1) * step;
    const frame = world.step({ target_tick: tick, ...(spec.release && tick > 1 && time < spec.release - 1e-8 &&
      { speed_caps: [{ agent_id: "target", max_speed_mps: 0 }] }) });
    observer.frame(frame.observation.agents, time, step);
    for (const row of frame.events) {
      if (row.type === "despawn") completed[row.agent_id] = time;
      if (["lane_change_start", "lane_change_end", "lane_change_blocked", "missed_exit", "safety_brake"].includes(row.type) || isCannotStopEvent(row)) {
        events.push({ ...row, position_m: frame.observation.agents.find(agent => agent.id === row.agent_id)?.position_m });
      }
    }
  }
  return { ...observer.finish(), events, completed };
}

async function sumo(directory, cases, step, lateralDuration, binaries) {
  await mkdir(directory);
  const nodes = [], edges = [], links = [], requests = [], types = new Map();
  for (const [index, spec] of cases.entries()) {
    const id = name => `${spec.id}-${name}`, y = index * 30;
    const split = spec.window + LOCKED;
    for (const [part, x, dy] of [["a", 0, 0], ["b", spec.window, 0], ["c", split, 0],
      ["d", split + OUTLET, roadY(0)], ["e", split + OUTLET, roadY(1)]]) {
      nodes.push(`<node id="${id(part)}" x="${x}" y="${y + dy}"/>`);
    }
    edges.push(`<edge id="${id("window")}" from="${id("a")}" to="${id("b")}" numLanes="2" width="${WIDTH}" speed="15" spreadType="center">` +
      '<lane index="1" changeRight="authority"/></edge>',
    `<edge id="${id("after")}" from="${id("b")}" to="${id("c")}" numLanes="2" width="${WIDTH}" speed="15" spreadType="center">` +
      '<lane index="0" changeLeft="authority"/><lane index="1" changeRight="authority"/></edge>');
    for (const [number, name, terminal] of [[0, "next", "d"], [1, "ramp", "e"]]) {
      const lateral = y + roadY(number);
      edges.push(`<edge id="${id(name)}" from="${id("c")}" to="${id(terminal)}" numLanes="1" width="${WIDTH}" speed="15" ` +
        `length="${OUTLET}" shape="${split},${lateral} ${split + OUTLET},${lateral}" spreadType="center"/>`);
      links.push(`<connection from="${id("window")}" to="${id("after")}" fromLane="${number}" toLane="${number}"/>`,
        `<connection from="${id("after")}" to="${id(name)}" fromLane="${number}" toLane="0"/>`);
    }
    for (const row of demand(spec)) {
      const isEgo = row.id === "ego", type = `car-${row.cruise}-${isEgo ? "strategic" : "fixed"}`;
      types.set(type, `<vType id="${type}" length="${shape.length_m}" width="${shape.width_m}" minGap="${corridorVehicleSpacing("car").gap_m}"` +
        ` accel="${corridorVehicleAcceleration("car")}" decel="${brake}" emergencyDecel="${brake}" apparentDecel="${brake}"` +
        ` maxSpeed="${row.cruise}" sigma="0" tau="1" speedFactor="1" speedDev="0" laneChangeModel="LC2013"` +
        ` lcStrategic="${isEgo ? 1 : -1}" lcCooperative="-1" lcSpeedGain="0" lcKeepRight="0"/>`);
      // Prescribe the initial state across both engines. The synthetic edge split
      // at the marking boundary must not reject insertion before LC2013 runs.
      const insertionChecks = "collision leaderGap followerGap stop arrivalSpeed oncomingTrain speedLimit pedestrian";
      const time = row.time ?? 0;
      const vehicle = `<vehicle id="${spec.id}/${row.id}" type="${type}" insertionChecks="${insertionChecks}" ` +
        `depart="${time}" departLane="${row.lane}" departPos="${row.front}" departSpeed="${row.speed}">` +
        `<route edges="${id("window")} ${id("after")} ${id(row.destination)}"/>` +
        (row.release ? `<stop lane="${id("window")}_1" endPos="${row.front}" until="${row.release}"/>` : "") + "</vehicle>";
      requests.push({ time, vehicle });
    }
  }
  requests.sort((a, b) => a.time - b.time);
  const routes = [...types.values(), ...requests.map(row => row.vehicle)];
  for (const [file, rows] of [["nodes", nodes], ["edges", edges], ["connections", links], ["routes", routes]]) {
    await writeFile(resolve(directory, `${file}.xml`), xml(file, rows));
  }
  await exec(binaries.netconvert, ["-n", "nodes.xml", "-e", "edges.xml", "-x", "connections.xml", "-o", "net.xml",
    "--offset.disable-normalization", "--no-internal-links", "--plain.extend-edge-shape", "false", "--junctions.minimal-shape", "--precision", "8"], { cwd: directory });
  const network = await readFile(resolve(directory, "net.xml"), "utf8");
  const lanes = new Map([...network.matchAll(/<lane\s[^>]+/g)].map(([line]) => { const lane = attrs(line); return [lane.id, lane]; }));
  for (const [index, spec] of cases.entries()) for (const side of [0, 1]) {
    const y = index * 30 + roadY(side), end = spec.window + LOCKED;
    for (const [lane, from, to] of [[`window_${side}`, 0, spec.window], [`after_${side}`, spec.window, end],
      [side ? "ramp_0" : "next_0", end, end + OUTLET]]) {
      const id = `${spec.id}-${lane}`, row = lanes.get(id);
      requireValid(Number(row?.length) === to - from && Number(row.width) === WIDTH &&
        JSON.stringify(row.shape.split(" ").map(pair => pair.split(",").map(Number))) === JSON.stringify([[from, y], [to, y]]),
        `SUMO geometry differs for ${id}`);
      if (lane.startsWith("after") || lane === "window_1") {
        requireValid(row[side ? "changeRight" : "changeLeft"] === "authority", `Expected solid marking for ${id}`);
      }
    }
  }
  const log = await exec(binaries.sumo, ["-n", "net.xml", "-r", "routes.xml", "--step-length", String(step), "--end", String(DURATION),
    "--time-to-teleport", "-1", "--time-to-teleport.highways", "-1", "--collision.action", "warn", "--collision.mingap-factor", "0", "--seed", "42",
    "--lanechange.duration", String(lateralDuration), "--fcd-output", "fcd.xml", "--tripinfo-output", "trips.xml", "--collision-output", "collisions.xml",
    "--lanechange-output", "changes.xml", "--lanechange-output.started", "--lanechange-output.ended", "--no-step-log", "--precision", "8"], { cwd: directory });
  await writeFile(resolve(directory, "sumo.log"), log.stdout + log.stderr);
  requireValid(!/^Error:/m.test(log.stderr), `SUMO reported errors in ${directory}`);
  requireValid(!/teleport/i.test(log.stderr), "Unexpected SUMO teleport");
  const rows = new Map(cases.map((spec, index) => [spec.id, { y: index * 30, observer: monitor(spec), completed: {}, events: [], collisions: 0 }]));
  const fcd = await readFile(resolve(directory, "fcd.xml"), "utf8");
  for (const [, time, data] of fcd.matchAll(/<timestep time="([^"]+)">([\s\S]*?)<\/timestep>/g)) {
    const groups = new Map();
    for (const [line] of data.matchAll(/<vehicle\s[^>]+/g)) {
      const row = attrs(line), [caseId, id] = row.id.split("/");
      const yaw = (90 - Number(row.angle)) * Math.PI / 180, dx = Math.cos(yaw), dy = Math.sin(yaw), speed = Number(row.speed);
      if (!groups.has(caseId)) groups.set(caseId, []);
      groups.get(caseId).push({ id, type: "car", lane_id: row.lane, yaw_rad: yaw, valid: true, ...shape,
        position_m: [Number(row.x) - dx * shape.length_m / 2, Number(row.y) - rows.get(caseId).y - dy * shape.length_m / 2, 0],
        velocity_mps: [dx * speed, dy * speed, 0] });
    }
    for (const [caseId, agents] of groups) rows.get(caseId).observer.frame(agents, Number(time), step);
  }
  for (const [tag, file] of [["tripinfo", "trips.xml"], ["change|changeStarted|changeEnded", "changes.xml"], ["collision", "collisions.xml"]]) {
    const output = await readFile(resolve(directory, file), "utf8");
    for (const [line, kind] of output.matchAll(new RegExp(`<(${tag})\\s[^>]+`, "g"))) {
      const r = attrs(line), [caseId, id] = (r.id ?? r.collider).split("/"), result = rows.get(caseId);
      if (kind === "tripinfo") result.completed[id] = Number(r.arrival);
      else if (kind === "collision") result.collisions++;
      else result.events.push({ type: kind, agent_id: id, time_s: Number(r.time), reason: r.reason, from: r.from, to: r.to });
    }
  }
  return new Map([...rows].map(([id, { observer, ...row }]) => [id, { ...observer.finish(), ...row }]));
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    "step-ms": { type: "string", default: "100" }, case: { type: "string" },
    "source-follower": { type: "boolean" },
  } });
  const step = Number(values["step-ms"]) / 1000;
  requireValid(nativeCore && positionals.length === 1 && [0.05, 0.1, 0.2].includes(step), "Activate Junction C++ and supply a new output directory");
  const directory = resolve(positionals[0]);
  await mkdir(directory);
  const { binaries, versions } = await loadYingcaiSumoTools({});
  const all = [];
  for (const window of [42, 66, 96]) for (const speed of [8, 12]) for (const front of [12, 24]) {
    for (const [traffic, release] of [["open"], ["rolling"], ["closing"], ["short-queue", 3], ["long-queue", 12]]) {
      all.push({ id: `case-${all.length}`, window, speed, front, traffic, release, sourceFollower: values["source-follower"] });
    }
  }
  const cases = values.case ? all.filter(row => row.id === values.case) : all;
  requireValid(cases.length, "Unknown strategic lane change case");
  const [instant, lateral] = await Promise.all([0, 3].map(duration => sumo(resolve(directory, `sumo-${duration}s`), cases, step, duration, binaries)));
  const rows = cases.map(spec => {
    const fallback = runStrategicJunction(spec, step, { continuation: true });
    const compact = runStrategicJunction(spec, step, { continuation: true, compact: true });
    const sumo_instant = instant.get(spec.id), sumo_lateral = lateral.get(spec.id);
    // A no-fallback route is valid only when the same geometry compiler found
    // an entry window. Record infeasible cases explicitly in the report.
    const canWait = !compact.events.some(row => row.type === "missed_exit" && row.reason === "no_entry_window");
    const waiter = canWait ? runStrategicJunction(spec, step, { compact: true }) : null;
    const waitExclusion = waiter === null ? { reason: "no_entry_window" }
      : Math.abs(waiter.initial.ego.speed - spec.speed) >= 1e-6
        ? { reason: "entry_speed_limited", observed_speed_mps: waiter.initial.ego.speed } : null;
    const wait = waitExclusion ? null : waiter;
    const arms = { fallback, compact, wait, sumo_instant, sumo_lateral };
    for (const [arm, result] of Object.entries(arms)) for (const row of demand(spec)) {
      if (result === null) continue;
      const initial = result.initial[row.id];
      requireValid(initial && Math.abs(initial.time - (row.time ?? 0)) < 1e-6 && Math.abs(initial.front - row.front) < 1e-6 &&
        Math.abs(initial.lateral - roadY(row.lane)) < 1e-6 && Math.abs(initial.speed - row.speed) < 1e-6 &&
        (Object.hasOwn(result.completed, row.id) || result.last[row.id]?.time >= DURATION - step - 1e-7),
      `Unmatched ${arm} demand in ${spec.id}/${row.id}: ${JSON.stringify(initial)}`);
      if (row.release) requireValid(result.restart[row.id] !== undefined &&
        Math.abs(result.restart[row.id] - row.release) < 1e-6,
        `Unmatched ${arm} queue release in ${spec.id}/${row.id}`);
    }
    return { spec, ...arms, wait_exclusion: waitExclusion };
  });
  const addon = await readFile(process.env.JUNCTION_NATIVE_CORE);
  const native_sha256 = createHash("sha256").update(addon).digest("hex");
  await writeFile(resolve(directory, "report.json"), JSON.stringify({ versions, native_sha256, step_s: step, rows }, null, 2) + "\n");
}

if (import.meta.main) await main();
