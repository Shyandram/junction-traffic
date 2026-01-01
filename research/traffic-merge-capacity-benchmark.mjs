import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { parseNet } from "../cosim/sumo-net.mjs";
import { nativeCore } from "../physics/native-core.js";
import { screenAnkengOutletClearances, screenMixedMerge } from "./ankeng-heavy-model.mjs";
import { ARTICULATED_TYPE, compileArticulatedPath, screenArticulatedHold } from "./articulated-merge-geometry.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { PROGRESS_COMMITMENT, RELATIVE_BRAKING_GAP } from "./corridor-lane-change.mjs";
import { corridorVehicleAcceleration, corridorVehicleBraking, corridorVehicleFootprint, corridorVehicleSpacing, CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";
import { createMergeStaging, screenStaging } from "./traffic-merge-staging.mjs";
import { loadYingcaiSumoTools } from "./yingcai-sumo.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const exec = promisify(execFile);
const STEP = process.argv[4] === "--step-ms" ? Number(process.argv[5]) / 1000 : 0.1;
const DURATION = 220;
const WINDOW = [60, 200];
const HOLD = 45;
const ORIGINAL_CLEARANCE = 9;
const CRUISE = 12;
const START = 4.5;
const approaches = ["main", "aux"];
const gates = { end_of_dashes: 205, seam: 260, receiving_section: 320, outlet: 380 };
const deployments = [{ id: "free", downstream_speed_mps: CRUISE }, { id: "restricted", downstream_speed_mps: 1.5 },
  { id: "strong-restriction", downstream_speed_mps: 0.8 }];
const loads = [
  { id: "low", flow: [650, 250] },
  { id: "medium", flow: [1050, 450] },
  { id: "high", flow: [1450, 700] },
  { id: "main-only", flow: [2150, 0] },
];
const allocationLoads = [
  ...loads,
  { id: "high-balanced", flow: [1075, 1075] },
  { id: "high-ramp", flow: [700, 1450] },
  ...[42, 43, 44, 45, 46].map(seed => ({ id: `high-jitter-${seed}`, flow: [1450, 700], seed })),
];
const shareShiftLoads = [
  { id: "main-to-ramp", flow: [1450, 700], switch_s: 110 },
  { id: "ramp-to-main", flow: [700, 1450], switch_s: 110 },
];
const mixedTypes = ["car", "heavy_vehicle", "articulated_vehicle"];
const drawbars = [7.5, 10];
const mixedLoads = [
  { id: "regular-mixed", flow: [1450, 700], types: mixedTypes, taper_m: 40 },
  { id: "balanced-mixed", flow: [1075, 1075], types: mixedTypes, taper_m: 40 },
  { id: "ramp-heavy-mixed", flow: [700, 1450], seed: 44, types: mixedTypes, taper_m: 40, freight_pattern: "dense" },
  { id: "long-taper-mixed", flow: [1450, 700], seed: 45, types: mixedTypes, taper_m: 40 },
  { id: "short-taper-mixed", flow: [1450, 700], seed: 45, types: mixedTypes, taper_m: 24 },
];

const freightLoads = [42, 43, 44, 45, 46].flatMap(seed =>
  ["none", "regular", "dense"].map(freightPattern => ({
    id: `freight-${seed}-${freightPattern}`, flow: [1450, 700], seed, types: mixedTypes,
    taper_m: 40, freight_pattern: freightPattern, entry_front_s_m: corridorVehicleFootprint("articulated_vehicle").length_m,
  })));

function makeMap(receivingSpeed, types = ["car"], taper = 40) {
  const lane = (id, centerline_m, successors, speed_limit_mps = CRUISE) =>
    ({ id, centerline_m, successors, width_m: 3.5, speed_limit_mps, allowed_types: types });
  return { topology_version: "connected-3d-v1", lanes: [
    lane("main", [[0, 3.5, 0], [260, 3.5, 0]], ["out"]),
    lane("aux", [[0, 0, 0], [260 - taper, 0, 0], [260, 3.5, 0]], ["out"]),
    lane("out", [[260, 3.5, 0], [320, 3.5, 0]], ["sink"]),
    lane("sink", [[320, 3.5, 0], [402, 3.5, 0]], [], receivingSpeed),
  ], movements: [], signal_groups: [], stop_lines: [],
  merge_zones: [{ target_lane_id: "out", approach_lane_ids: approaches, hold_distance_m: HOLD, outlet_clearance_m: ORIGINAL_CLEARANCE }] };
}

function makeDemand({ flow, seed, switch_s: switchTime, types, freight_pattern: freightPattern,
  entry_front_s_m: entryFront }, grid = STEP) {
  let state = seed;
  const nextOffset = () => {
    if (seed === undefined) return 0;
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return (state / 2 ** 32 - 0.5) * 0.84;
  };
  const phases = [{ start: 0, end: switchTime ?? DURATION, flow }];
  if (switchTime !== undefined) phases.push({ start: switchTime, end: DURATION, flow: flow.toReversed() });
  return approaches.flatMap((id, lane) => {
    let index = 0;
    return phases.flatMap(({ start, end, flow: phaseFlow }) => {
      const rate = phaseFlow[lane];
      const count = Math.floor((end - start - 1.2 * lane) * rate / 3600);
      return Array.from({ length: count }, (_, i) => {
        const offset = nextOffset();
        // Jitter each scheduled departure by up to 42% of its lane's base headway.
        const depart = Math.max(start, start + 3600 * (i + offset) / rate + 1.2 * lane);
        const position = (index + lane * 3) % 16;
        const classIndex = position === 11 || freightPattern === "dense" && position === 5 ? 2 :
          [3, 7].includes(position) || freightPattern === "dense" && [2, 9].includes(position) ? 1 : 0;
        const type = freightPattern === "none" ? "car" : types?.[classIndex] ?? "car";
        return { id: `${id}-${index++}`, type, tick: 1 + Math.round(Math.round(depart / grid) * grid / STEP),
          start_lane_id: id, end_lane_id: "sink", desired_mps: CRUISE, entry_speed_mps: 0,
          entry_front_s_m: entryFront ?? Math.max(START, corridorVehicleFootprint(type).length_m) };
      });
    });
  }).sort((a, b) => a.tick - b.tick || a.id.localeCompare(b.id));
}

function trialMap(map, options) {
  const next = structuredClone(map);
  Object.assign(next.merge_zones[0], { hold_distance_m: options.hold, outlet_clearance_m: options.clearance,
    ...options.policy });
  if (options.dashed) next.lane_change_zones = [{ id: "dashed", source_lane_id: "aux", target_lane_id: "main",
    source_s_m: [20, 205], target_s_m: [20, 205], allowed_types: ["car"], source: "synthetic dashed marking",
    commitment_policy: PROGRESS_COMMITMENT, gap_policy: RELATIVE_BRAKING_GAP }];
  return next;
}

function createCounters(demand, measurementGates = gates, typed = false) {
  const last = new Map(), seen = new Map();
  const ids = new Map(demand.map(row => [row.id, row]));
  return {
    observe(id, front, speed, time) {
      const prior = last.get(id);
      last.set(id, { front, time });
      if (!prior) return;
      for (const [gate, location] of Object.entries(measurementGates)) {
        const x = typeof location === "function" ? location(ids.get(id)) : location;
        if (prior.front >= x || front < x) continue;
        const crossings = seen.get(id) ?? {};
        if (!crossings[gate]) crossings[gate] = { time_s: prior.time + (time - prior.time) * (x - prior.front) / (front - prior.front), speed_mps: speed };
        seen.set(id, crossings);
      }
    },
    result() {
      const vehicles = Array.from(seen, ([id, stages]) => ({ id, origin: ids.get(id).start_lane_id, stages,
        ...(typed && { type: ids.get(id).type }) }));
      const counts = Object.fromEntries(Object.keys(measurementGates).map(gate => {
        const rows = vehicles.filter(row => row.stages[gate]?.time_s >= WINDOW[0] && row.stages[gate]?.time_s < WINDOW[1]);
        return [gate, { count: rows.length, flow_per_hour: rows.length * 3600 / (WINDOW[1] - WINDOW[0]),
          by_origin: Object.fromEntries(approaches.map(id => [id, rows.filter(row => row.origin === id).length])),
          ...(typed && { by_type: Object.fromEntries(mixedTypes.map(type => [type, rows.filter(row => row.type === type).length])) }),
          mean_speed_mps: rows.length ? rows.reduce((sum, row) => sum + row.stages[gate].speed_mps, 0) / rows.length : null }];
      }));
      return { counts, vehicles };
    },
  };
}

function median(values) {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

function seamHeadways(rows, approach) {
  const headways = { same_approach: [], cross_approach: [] };
  for (let index = 1; index < rows.length; index++) {
    const before = rows[index - 1], after = rows[index];
    const key = approach(before) === approach(after) ? "same_approach" : "cross_approach";
    headways[key].push(after.stages.seam.time_s - before.stages.seam.time_s);
  }
  return Object.fromEntries(Object.entries(headways).map(([key, values]) =>
    [key, { pairs: values.length, mean_s: values.length ? values.reduce((a, b) => a + b) / values.length : null, median_s: median(values) }]));
}

function scoredSeam({ vehicles }) {
  return vehicles.filter(row => row.stages.seam?.time_s >= WINDOW[0] && row.stages.seam?.time_s < WINDOW[1])
    .sort((a, b) => a.stages.seam.time_s - b.stages.seam.time_s);
}

function articulatedAudits(map, byEntry, sweptActor) {
  const routeFor = compileRoutes(map);
  return drawbars.map(drawbar => {
    const paths = Object.fromEntries(approaches.map(origin => {
      const route = routeFor([origin, "out", "sink"]);
      return [origin, { pose: compileArticulatedPath(route, drawbar),
        offsets: new Map(route.parts.map(({ offset, segment }) => [segment.location.lane_id, offset])) }];
    }));
    const audit = createCorridorFootprintAudit({ includeSameSection: true, captureWitnesses: true, sweptActor });
    return {
      step(agents) {
        audit.step(agents.flatMap(agent => {
          if (agent.type !== ARTICULATED_TYPE) return [agent];
          const { pose, offsets } = paths[byEntry.get(agent.id)];
          const position = offsets.get(agent.lane_id) + agent.s_m;
          return pose(position).map(body => ({ ...agent, ...body, id: `${agent.id}:${body.body}`, body_owner_id: agent.id }));
        }));
      },
      result: () => ({ drawbar_m: drawbar, ...audit.result() }),
    };
  });
}

function runJunction(sourceMap, demand, options, stagingScreen) {
  const map = trialMap(sourceMap, options);
  const staging = options.staging && createMergeStaging(stagingScreen, STEP, options.staging,
    { paceCrossApproach: options.pace, recordHandoffs: options.recordHandoffs, typedEnvelope: options.typedEnvelope,
      guardOutletGap: options.guardOutletGap, forecastStage: options.forecastStage });
  if (staging) delete map.merge_zones;
  const world = new CorridorWorld();
  const typed = sourceMap.lanes[0].allowed_types.length > 1;
  const counters = createCounters(demand, { ...gates,
    outlet_clear: ({ type }) => gates.seam + corridorVehicleFootprint(type).length_m + options.clearance }, typed);
  const longest = Math.max(...sourceMap.lanes[0].allowed_types.map(type => corridorVehicleFootprint(type).length_m));
  const sweptActor = ({ position_m: [x] }) => x >= gates.seam - HOLD - longest && x <= gates.seam + longest + ORIGINAL_CLEARANCE;
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true, includeSameSection: true, captureWitnesses: true, sweptActor });
  world.reset({ manifest: { schema_version: "0.1", scenario_id: options.id, site_id: "controlled-merge-capacity",
    coordinate_frame: { axes: "ENU" }, step_ns: STEP * 1e9, duration_ticks: Math.round(DURATION / STEP),
    closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", leader_headway_s: 1,
      ...(staging && { external_flow: true, boundary_exchange: "synchronous-v1" }) } }, map, arrivals: demand });
  let frame, admitted = 0, completed = 0, safety_brakes = 0, paced_steps = 0;
  const safetyEvents = typed ? [] : null;
  const byEntry = new Map(demand.map(row => [row.id, row.start_lane_id]));
  const extraAudits = options.articulatedAudit ? articulatedAudits(map, byEntry, sweptActor) : [];
  const changes = [], blocks = new Map(), enteredProtection = new Map();
  const stopped = {}, peakEntryQueue = { main: 0, aux: 0 }, peakActiveByLane = { main: 0, aux: 0, out: 0, sink: 0 };
  const timeCounts = [];
  do {
    const previous = frame?.observation;
    frame = staging ? world.step({ target_tick: (previous?.tick ?? 0) + 1,
      speed_caps: staging.actions(previous?.agents ?? [], previous?.tick ?? 0) }) : world.step();
    const { tick, agents } = frame.observation;
    const time = tick * STEP;
    const finishing = new Set();
    for (const event of frame.events) {
      if (event.type === "spawn") admitted++;
      if (event.type === "despawn") completed++;
      if (isCannotStopEvent(event)) {
        safety_brakes++;
        safetyEvents?.push(event);
      }
      if (event.type === "zipper_pace") paced_steps++;
      if (event.type === "merge_zone_enter") enteredProtection.set(event.agent_id, { time, approach: event.approach_lane_id });
      if (event.type === "lane_change_end") {
        changes.push({ time_s: time, ...event });
        finishing.add(event.agent_id);
      }
      if (event.type === "lane_change_blocked") {
        if (!blocks.has(event.reason)) blocks.set(event.reason, new Set());
        blocks.get(event.reason).add(event.agent_id);
      }
    }
    audit.step(agents, finishing);
    for (const extra of extraAudits) extra.step(agents);
    const active = { main: 0, aux: 0, out: 0, sink: 0 };
    const stoppedOnLane = { main: 0, aux: 0, out: 0, sink: 0 };
    for (const agent of agents) {
      const velocity = Math.hypot(...agent.velocity_mps);
      counters.observe(agent.id, agent.position_m[0] + Math.cos(agent.yaw_rad) * agent.length_m / 2, velocity, time);
      active[agent.lane_id]++;
      if (staging && approaches.includes(agent.lane_id) && !enteredProtection.has(agent.id) &&
          agent.s_m + agent.length_m / 2 >= stagingScreen.seams[approaches.indexOf(agent.lane_id)] - options.hold) {
        enteredProtection.set(agent.id, { time, approach: agent.lane_id });
      }
      if (velocity <= 0.2 && time >= WINDOW[0] && time < WINDOW[1]) {
        const reason = agent.wait_reason ?? "slow";
        stopped[`${agent.lane_id}:${reason}`] = (stopped[`${agent.lane_id}:${reason}`] ?? 0) + STEP;
        stoppedOnLane[agent.lane_id]++;
      }
    }
    for (const id of approaches) peakEntryQueue[id] = Math.max(peakEntryQueue[id], world.pendingAt(id));
    for (const id of Object.keys(active)) peakActiveByLane[id] = Math.max(peakActiveByLane[id], active[id]);
    if (tick % Math.round(10 / STEP) === 0) timeCounts.push({ time_s: time, active, stopped: stoppedOnLane });
  } while (!frame.done);
  const pending = Object.values(frame.observation.pending).reduce((sum, value) => sum + value, 0);
  const active = frame.observation.agents.length;
  requireValid(admitted === completed + active && completed + active + pending === demand.length, "C++ demand did not balance");
  requireValid(changes.every(row => byEntry.get(row.agent_id) === "aux"), "Unexpected non-ramp lane change");
  const measurements = counters.result();
  const seam = scoredSeam(measurements);
  requireValid(seam.every(row => enteredProtection.has(row.id)), "Committed seam crossing is missing its approach observation");
  const toSeam = seam.map(row => row.stages.seam.time_s - enteredProtection.get(row.id).time);
  const afterPrior = seam.slice(1).flatMap((row, index) => {
    const clear = seam[index].stages.outlet_clear;
    return clear ? [enteredProtection.get(row.id).time - clear.time_s] : [];
  });
  return { ...measurements, seam_headways: seamHeadways(seam, row => enteredProtection.get(row.id).approach), protection_stage: {
    entry_to_seam: { pairs: toSeam.length, median_s: median(toSeam) },
    previous_clearance_to_entry: { pairs: afterPrior.length, median_s: median(afterPrior) },
  }, options, admitted, completed, active, pending, peak_entry_queue: peakEntryQueue,
    peak_active_by_lane: peakActiveByLane, stopped_vehicle_seconds: stopped, time_counts: timeCounts, lane_changes: changes,
    blocked_by_reason: Object.fromEntries([...blocks].map(([reason, ids]) => [reason, ids.size])), safety_brakes, paced_steps,
    ...(typed && { safety_events: safetyEvents }),
    ...(extraAudits.length && { articulated_audits: extraAudits.map(extra => extra.result()) }),
    footprints: audit.result(), ...(staging && { staging: staging.result(frame.observation.tick) }) };
}

async function runSumo(directory, map, demand, binaries) {
  await mkdir(directory);
  const ids = new Map(map.lanes.map(lane => [lane.id, lane]));
  const nodes = [["main-a", [0, 3.5]], ["aux-a", [0, 0]], ["merge", [260, 3.5]], ["buffer", [320, 3.5]], ["end", [402, 3.5]]];
  const endpoints = [["main-a", "merge"], ["aux-a", "merge"], ["merge", "buffer"], ["buffer", "end"]];
  const xml = (type, rows) => `<${type}>\n${rows.join("\n")}\n</${type}>\n`;
  const coords = points => points.map(([x, y]) => `${x},${y}`).join(" ");
  const types = map.lanes[0].allowed_types;
  const matchLaneLengths = types.length > 1;
  const laneLength = points => points.slice(1).reduce((length, [x, y], index) =>
    length + Math.hypot(x - points[index][0], y - points[index][1]), 0);
  const mergeShape = matchLaneLengths ? ' shape="260,5.3 260,1.7 260.001,1.7 260.001,5.3"' : "";
  const files = {
    "nodes.xml": xml("nodes", nodes.map(([id, [x, y]]) =>
      `<node id="${id}" x="${x}" y="${y}"${id === "merge" ? ` type="zipper"${mergeShape}` : ""}/>`)),
    "edges.xml": xml("edges", map.lanes.map((lane, index) => {
      const [from, to] = endpoints[index];
      const explicitLength = matchLaneLengths ? ` length="${laneLength(lane.centerline_m).toFixed(8)}"` : "";
      return `<edge id="${lane.id}" from="${from}" to="${to}" numLanes="1" speed="${lane.speed_limit_mps}"${explicitLength}>` +
        `<lane index="0" shape="${coords(lane.centerline_m)}" width="3.5"/></edge>`;
    })),
    "connections.xml": xml("connections", [...approaches.map(id => [id, "out"]), ["out", "sink"]].map(([from, to]) =>
      `<connection from="${from}" to="${to}" fromLane="0" toLane="0"/>`)),
    "routes.xml": xml("routes", [
      ...types.map(type => {
        const { length_m, width_m } = corridorVehicleFootprint(type);
        const { gap_m } = corridorVehicleSpacing(type);
        const a = corridorVehicleAcceleration(type), b = corridorVehicleBraking(type);
        return `<vType id="${type}" length="${length_m}" width="${width_m}" minGap="${gap_m}" maxSpeed="${CRUISE}" accel="${a}" decel="${b}"` +
          ` emergencyDecel="${b}" apparentDecel="${b}" sigma="0" tau="1" speedFactor="1" speedDev="0"/>`;
      }),
      ...approaches.map(id => `<route id="${id}" edges="${id} out sink"/>`),
      ...demand.map(row => `<vehicle id="${row.id}" type="${row.type}" route="${row.start_lane_id}" depart="${((row.tick - 1) * STEP).toFixed(3)}"` +
        ` departPos="${row.entry_front_s_m}" departSpeed="0"/>`),
    ]),
  };
  await Promise.all(Object.entries(files).map(([name, content]) => writeFile(join(directory, name), content)));
  await exec(binaries.netconvert, ["-n", "nodes.xml", "-e", "edges.xml", "-x", "connections.xml", "-o", "network.xml",
    "--no-internal-links", "--offset.disable-normalization", "--plain.extend-edge-shape", "false", "--junctions.minimal-shape", "--precision", "8"],
  { cwd: directory });
  const netXml = await readFile(join(directory, "network.xml"), "utf8");
  const net = parseNet(netXml);
  requireValid(/<junction id="merge" type="zipper"/.test(netXml), "Expected SUMO native zipper control");
  for (const [lane, { centerline_m }] of ids) {
    const { shape, length } = net.lanes.get(`${lane}_0`);
    requireValid(shape.length === centerline_m.length && shape.every(([x, y], index) =>
      Math.hypot(x - centerline_m[index][0], y - centerline_m[index][1]) < 1e-5), `SUMO shifted the common lane ${lane}`);
    if (matchLaneLengths) requireValid(Math.abs(length - laneLength(centerline_m)) < 1e-5, `SUMO changed the length of ${lane}`);
  }
  const run = await exec(binaries.sumo, ["-n", "network.xml", "-r", "routes.xml", "--step-length", String(STEP), "--end", String(DURATION),
    "--seed", "42", "--time-to-teleport", "-1", "--max-depart-delay", "-1", "--collision.action", "warn", "--collision.mingap-factor", "0",
    "--fcd-output", "fcd.xml", "--collision-output", "collisions.xml", "--statistic-output", "statistic.xml", "--precision", "8", "--no-step-log"],
  { cwd: directory });
  await writeFile(join(directory, "sumo.log"), run.stdout + run.stderr);
  const [fcd, collisions, stats] = await Promise.all(["fcd.xml", "collisions.xml", "statistic.xml"].map(file => readFile(join(directory, file), "utf8")));
  const counters = createCounters(demand, gates, types.length > 1);
  const attrs = line => Object.fromEntries([...line.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
  for (const [, time, vehicles] of fcd.matchAll(/<timestep time="([^"]+)">([\s\S]*?)<\/timestep>/g)) {
    for (const [row] of vehicles.matchAll(/<vehicle\s[^>]+/g)) {
      const { id, x, speed } = attrs(row);
      counters.observe(id, Number(x), Number(speed), Number(time) + STEP);
    }
  }
  const { loaded, inserted, running, waiting } = attrs(stats.match(/<vehicles\s[^>]+/)?.[0] ?? "");
  const { total } = attrs(stats.match(/<teleports\s[^>]+/)?.[0] ?? "");
  requireValid(Number(loaded) === demand.length && Number(inserted) + Number(waiting) === demand.length &&
    Number(total) === 0, "SUMO demand or teleport statistics failed");
  const measurements = counters.result();
  return { ...measurements, seam_headways: seamHeadways(scoredSeam(measurements), row => row.origin),
    admitted: Number(inserted), completed: Number(inserted) - Number(running),
    active: Number(running), pending: Number(waiting), collisions: [...collisions.matchAll(/<collision\s/g)].length,
    lane_changes: [], topology: "fixed-inbound-lanes-native-zipper" };
}

async function main() {
  const allocationTrial = process.argv[3] === "--allocation";
  const handoffTrial = process.argv[3] === "--handoff";
  const committedTrial = process.argv[3] === "--committed-handoff";
  const freightReleaseTrial = process.argv[3] === "--freight-release";
  const freightForecastTrial = process.argv[3] === "--freight-forecast";
  const freightTrial = freightReleaseTrial || freightForecastTrial || process.argv[3] === "--freight-capacity";
  const articulatedTrial = freightTrial || process.argv[3] === "--articulated-audit";
  const mixedTrial = articulatedTrial || process.argv[3] === "--mixed-staging";
  const shareShiftTrial = process.argv[3] === "--merge-shares-shift";
  const shareTrial = shareShiftTrial || process.argv[3] === "--merge-shares";
  const readyComponents = process.argv[3] === "--readiness-components";
  const readyTrial = mixedTrial || shareTrial || readyComponents || process.argv[3] === "--readiness";
  const pairedTrial = allocationTrial || handoffTrial || readyTrial;
  const stagingTrial = pairedTrial || process.argv[3] === "--staging";
  const stepTrial = process.argv.length === 6 && (handoffTrial || readyTrial || committedTrial) &&
    process.argv[4] === "--step-ms" && [0.05, 0.1, 0.2].includes(STEP);
  requireValid((process.argv.length === 3 || process.argv.length === 4 && (stagingTrial || committedTrial) || stepTrial) && nativeCore,
    "Activate Junction C++, then provide a new output directory and a supported trial option, such as --mixed-staging, --articulated-audit or --freight-capacity");
  const directory = resolve(process.argv[2]);
  await mkdir(directory);
  const { binaries, versions } = await loadYingcaiSumoTools({});
  const geometry = makeMap(CRUISE);
  const screening = screenAnkengOutletClearances(geometry);
  const basic = screenMixedMerge(geometry, geometry.merge_zones[0], [corridorVehicleFootprint("car")]);
  const shortened = Array.from({ length: ORIGINAL_CLEARANCE / screening.bin_m }, (_, i) => (i + 1) * screening.bin_m)
    .find(distance => distance >= screening.zones[0].screened_m && basic.testOutlet(distance));
  const shortHold = Array.from({ length: HOLD }, (_, i) => i + 1).find(basic.testHold);
  requireValid(basic.testHold(HOLD) && shortened !== undefined && shortHold !== undefined, "Expected geometric clearance on the common map");
  const predictive = { mode: "predictive_zipper", zipper_turn_policy: "prefer_ready_rival" };
  const receivingSpace = { ...predictive, zipper_approach_policy: "receiving_space" };
  const rolling = { ...receivingSpace, zipper_pacing: "steady_approach" };
  const historical = [{ control: "exclusive-original", clearance: ORIGINAL_CLEARANCE, hold: HOLD },
    { control: "exclusive-screened", clearance: shortened, hold: HOLD },
    { control: "rolling-screened", clearance: shortened, hold: HOLD, policy: rolling },
    { control: "exclusive-short-hold", clearance: shortened, hold: shortHold },
    { control: "rolling-short-hold", clearance: shortened, hold: shortHold, policy: rolling },
    { control: "approach-following", clearance: shortened, hold: shortHold, policy: { mode: "approach_following" } },
    { control: "zipper-stop-safe", clearance: shortened, hold: shortHold,
      policy: { ...predictive, zipper_approach_policy: "stop_safe" } },
    { control: "zipper-receiving-space", clearance: shortened, hold: shortHold, policy: receivingSpace }]
    .flatMap(row => [false, true].map(dashed => ({ ...row, dashed, id: `${dashed ? "dashed" : "fixed"}-${row.control}` })));
  const stagingScreen = stagingTrial && screenStaging(geometry, geometry.merge_zones[0], shortened);
  const earlyClearance = screening.zones[0].screened_m;
  const earlyScreen = (handoffTrial || readyTrial) && screenStaging(geometry, geometry.merge_zones[0], earlyClearance);
  const stagedOptions = modes => modes.map(staging => ({ id: `staging-${staging}`, hold: shortHold, clearance: shortened, staging }));
  const handoffOptions = [false, true].flatMap(early => [false, true].map(pace => ({
    id: `handoff-${early ? "early" : "baseline"}${pace ? "-paced" : ""}`, hold: shortHold,
    clearance: early ? earlyClearance : shortened, staging: "moving-with-following", pace, recordHandoffs: true,
  })));
  const readinessModes = readyComponents ? ["moving-ready-grant", "moving-ready-stage"] :
    shareTrial ? ["moving-with-following", "moving-ready-bounded", "moving-ready-equal-share", "moving-ready-measured-share"] :
    ["moving-with-following", "moving-ready", "moving-ready-bounded"];
  const readinessOptions = readinessModes.map(staging =>
    ({ id: staging, hold: shortHold, clearance: earlyClearance, staging, recordHandoffs: true }));
  const committedOptions = [undefined, "stop_safe", "continue_if_committed", "alternate_when_waiting"].map(policy => ({
    id: policy ?? "approach-following", hold: HOLD, clearance: ORIGINAL_CLEARANCE,
    policy: { mode: "approach_following", ...(policy && { approach_following_brake_envelope: policy }) },
  })).concat([3, 6].map(batch => ({
    id: `alternate-batch-${batch}`, hold: HOLD, clearance: ORIGINAL_CLEARANCE,
    policy: { mode: "approach_following", approach_following_brake_envelope: "alternate_when_waiting", approach_following_batch_size: batch },
  })));
  const variants = committedTrial ? committedOptions : readyTrial ? readinessOptions : handoffTrial ? handoffOptions :
    allocationTrial ? stagedOptions(["moving-with-following", "moving-oldest", "moving-pressure"]) : stagingTrial ? [
    ...historical.filter(row => ["fixed-approach-following", "fixed-zipper-stop-safe"].includes(row.id)),
    ...stagedOptions(["static", "moving", "moving-with-following"]),
  ] : historical;
  const cases = [], mixedScreens = new Map(), articulatedScreens = new Map(), matchedSchedules = new Map();
  const trialLoads = freightTrial ? freightLoads : mixedTrial ? mixedLoads :
    shareShiftTrial ? shareShiftLoads : pairedTrial ? allocationLoads : loads;
  for (const load of trialLoads) {
    const demand = makeDemand(load, stepTrial ? 0.2 : STEP);
    let scheduleHash, requestedByType;
    if (freightTrial) {
      scheduleHash = createHash("sha256").update(JSON.stringify(demand.map(({ type, ...schedule }) => schedule))).digest("hex");
      requireValid(!matchedSchedules.has(load.seed) || matchedSchedules.get(load.seed) === scheduleHash,
        `Freight classes changed the request schedule for seed ${load.seed}`);
      matchedSchedules.set(load.seed, scheduleHash);
      requestedByType = Object.fromEntries(mixedTypes.map(type => [type, demand.filter(row => row.type === type).length]));
    }
    let scenarioVariants = variants;
    if (mixedTrial) {
      if (!mixedScreens.has(load.taper_m)) {
        const layout = makeMap(CRUISE, load.types, load.taper_m);
        const zone = layout.merge_zones[0];
        const relative = screenAnkengOutletClearances(layout).zones[0].screened_m;
        const independent = screenMixedMerge(layout, zone, load.types.map(corridorVehicleFootprint));
        const conservative = Array.from({ length: ORIGINAL_CLEARANCE / screening.bin_m }, (_, i) => (i + 1) * screening.bin_m)
          .find(distance => distance >= relative && independent.testOutlet(distance));
        requireValid(conservative !== undefined, "Mixed outlet has no independently clear handoff distance");
        mixedScreens.set(load.taper_m, {
          relative: screenStaging(layout, zone, relative, load.types),
          conservative: screenStaging(layout, zone, conservative, load.types),
          ...(articulatedTrial && { articulated: screenStaging(layout, zone, relative, load.types, drawbars) }),
        });
        if (articulatedTrial) {
          const routeFor = compileRoutes(layout);
          const paths = approaches.map(lane => routeFor([lane, "out"]));
          const combinations = load.types.flatMap(waiting => load.types.filter(opposing =>
            [waiting, opposing].includes(ARTICULATED_TYPE)).map(opposing => ({ waiting, opposing })));
          const screens = paths.flatMap((route, side) => combinations.map(({ waiting, opposing }) => ({
            side: approaches[side], waiting, opposing,
            holds: [null, ...drawbars].map(drawbar => ({ drawbar_m: drawbar,
              hold_m: screenArticulatedHold(route, paths[1 - side], waiting, opposing, drawbar) })),
          })));
          articulatedScreens.set(load.taper_m, screens);
        }
      }
      const screens = mixedScreens.get(load.taper_m);
      scenarioVariants = [
        { id: "common-envelope", typedEnvelope: false, screen: screens.relative },
        { id: "pair-envelope", typedEnvelope: true, screen: screens.relative },
        { id: "pair-envelope-outlet-gap", typedEnvelope: true, guardOutletGap: true, screen: screens.relative },
        { id: "pair-envelope-conservative", typedEnvelope: true, screen: screens.conservative },
        ...(articulatedTrial ? [{ id: "articulated-envelope", typedEnvelope: true, guardOutletGap: true, screen: screens.articulated }] : []),
      ].map(({ screen, ...option }) => ({
        ...option, hold: HOLD, clearance: screen.clearance, staging: "moving-ready-bounded", recordHandoffs: true,
        ...(articulatedTrial && { articulatedAudit: true }),
      }));
    }
    if (freightTrial) {
      const envelope = scenarioVariants.find(option => option.id === "articulated-envelope");
      const { approaches, types, pairs } = mixedScreens.get(load.taper_m).articulated;
      const holds = Object.fromEntries(approaches.map((approach, side) => [
        approach, Object.fromEntries(types.map((type, waiting) => [
          type, Math.max(...pairs[side][waiting].map(owner => owner[0])),
        ])),
      ]));
      const screened = { hold: Math.max(...Object.values(holds).flatMap(Object.values)), clearance: envelope.clearance };
      const paced = { ...predictive, zipper_pacing: "steady_approach" };
      scenarioVariants = [
        { id: "native-exclusive", policy: {} },
        { id: "native-stop-safe", policy: { ...paced, zipper_approach_policy: "stop_safe" } },
        { id: "native-receiving-space", policy: { ...paced, zipper_approach_policy: "receiving_space" } },
      ].map(option => ({ ...screened, ...option, policy: { ...option.policy, approach_hold_by_type_m: holds },
        articulatedAudit: true })).concat(envelope);
      if (freightReleaseTrial) {
        scenarioVariants = [
          envelope,
          { ...envelope, id: "articulated-paced", pace: true },
          { ...envelope, id: "articulated-measured-share", staging: "moving-ready-measured-share" },
        ];
      }
      if (freightForecastTrial) {
        scenarioVariants = [envelope, { ...envelope, id: "articulated-forecast", forecastStage: true }];
      }
    }
    const trialDeployments = freightReleaseTrial ? deployments.slice(0, 1) :
      freightForecastTrial ? deployments.slice(0, 2) :
      pairedTrial && !freightTrial ? deployments.slice(0, 2) : deployments;
    for (const deployment of trialDeployments) {
      const map = makeMap(deployment.downstream_speed_mps, load.types, load.taper_m);
      const key = `${load.id}-${deployment.id}`;
      const rows = scenarioVariants.map(option => {
        const screens = mixedScreens.get(load.taper_m);
        const candidate = screens ? (option.id.startsWith("articulated-") ? screens.articulated :
          option.id.endsWith("conservative") ? screens.conservative : screens.relative) :
          earlyScreen && option.clearance === earlyClearance ? earlyScreen : stagingScreen;
        return runJunction(map, demand, option, candidate);
      });
      const sumo = await runSumo(join(directory, key), map, demand, binaries);
      cases.push({ case: key, load, deployment,
        demand_sha256: createHash("sha256").update(JSON.stringify(demand)).digest("hex"), requested: demand.length,
        ...(freightTrial && { schedule_sha256: scheduleHash, requested_by_type: requestedByType }),
        junction: rows, sumo });
    }
  }
  await writeFile(join(directory, "report.json"), JSON.stringify({ backend: "cpp", versions, step_s: STEP, scoring_window_s: WINDOW,
    duration_s: DURATION, gates_m: gates, ...(stepTrial && { demand_grid_s: 0.2 }),
    geometry_screen: { ...screening, chosen_outlet_m: shortened, chosen_hold_m: shortHold },
    ...(stagingTrial && { staging_screen: stagingScreen }), ...(earlyScreen && { early_handoff_screen: earlyScreen }),
    ...(mixedTrial && { mixed_screens: Object.fromEntries(mixedScreens) }),
    ...(articulatedTrial && { articulated_geometry_screen: Object.fromEntries(articulatedScreens) }), cases }, null, 2) + "\n");
}

if (import.meta.main) await main();
