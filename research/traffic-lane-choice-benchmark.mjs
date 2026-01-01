import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { promisify } from "node:util";

import { nativeCore } from "../physics/native-core.js";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { PROGRESS_COMMITMENT, RELATIVE_BRAKING_GAP, relativeBrakingGap } from "./corridor-lane-change.mjs";
import { advanceLongitudinalVehicle } from "./corridor-longitudinal.mjs";
import { corridorVehicleAcceleration, corridorVehicleBraking, corridorVehicleFootprint, corridorVehicleSpacing, CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { loadYingcaiSumoTools } from "./yingcai-sumo.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const exec = promisify(execFile);
const LENGTH = 320, WIDTH = 3.5, DURATION = 80;
const DETECTOR = 280;
const { length_m: body, gap_m: gap } = corridorVehicleSpacing("car");
const models = ["projected-space", "mobil-0.3", "sumo-lc2013"];
const roles = ["source-lead", "target-lead", "source-rear", "target-rear", "ego"];
const xml = (root, rows) => `<${root}>\n${rows.join("\n")}\n</${root}>\n`;
const attributes = line => Object.fromEntries([...line.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));

function cases(cooperation, holdout = false) {
  const rows = [];
  if (cooperation) {
    const source = holdout ? [3.5, 5.5] : [3, 5], target = holdout ? [9, 11] : [8, 12], rear = holdout ? [7.5, 11, 12.5] : [7, 10, 13];
    const frontGaps = holdout ? [22, 34] : [18, 30], rearGaps = holdout ? [6, 12, 20] : [5, 10, 18];
    for (const sourceSpeed of source) for (const targetSpeed of target) for (const rearSpeed of rear) {
      for (const frontGap of frontGaps) for (const rearGap of rearGaps) {
        rows.push({ id: `case-${rows.length}`, sourceSpeed, targetSpeed, rearSpeed, frontGap, rearGap });
      }
    }
    rows.push(...rows.filter(spec => spec.rearGap === rearGaps[0]).map(spec =>
      ({ ...spec, id: `${spec.id}-tail`, tailGap: holdout ? 17 : 22 })));
    return rows;
  }
  for (const sourceSpeed of [4, 7]) for (const targetSpeed of [6, 10, 14]) for (const rearSpeed of [9, 12]) {
    for (const frontGap of [18, 30]) for (const rearGap of [18, 30]) {
      rows.push({ id: `case-${rows.length}`, sourceSpeed, targetSpeed, rearSpeed, frontGap, rearGap });
    }
  }
  return rows;
}

function demand(spec, step) {
  const front = 100;
  const rows = [
    { role: "source-lead", lane: 0, tick: 1, speed: spec.sourceSpeed, front: front + body + 20 - 2 * step * spec.sourceSpeed },
    { role: "target-lead", lane: 1, tick: 1, speed: spec.targetSpeed, front: front + body + spec.frontGap - 2 * step * spec.targetSpeed },
    { role: "source-rear", lane: 0, tick: 2, speed: 8, front: front - body - 25 - step * 8 },
    { role: "target-rear", lane: 1, tick: 2, speed: spec.rearSpeed, front: front - body - spec.rearGap - step * spec.rearSpeed },
    { role: "ego", lane: 0, tick: 3, speed: 12, entrySpeed: 8, front },
  ];
  if (spec.tailGap) rows.splice(4, 0, { role: "target-tail", lane: 1, tick: 3, speed: 9,
    front: front - body * 2 - spec.rearGap - spec.tailGap });
  return rows;
}

function recordProgress(result, last, role, front, speed, time, step) {
  const previous = last.get(role);
  if (previous && previous.front < DETECTOR && front >= DETECTOR) {
    result.detector_s[role] = time - step * (front - DETECTOR) / (front - previous.front);
  }
  if (previous && role === "target-rear" && previous.front < DETECTOR) {
    result.maximum_target_rear_deceleration_mps2 = Math.max(result.maximum_target_rear_deceleration_mps2, (previous.speed - speed) / step);
  }
  if (previous && role === "target-tail" && previous.front < DETECTOR) {
    result.maximum_target_tail_deceleration_mps2 = Math.max(result.maximum_target_tail_deceleration_mps2 ?? 0, (previous.speed - speed) / step);
  }
  last.set(role, { front, speed });
}

// Forecast an opening in either order while each vehicle follows its own lane.
// The actual lane change always uses the world's live clearance checks.
function openingTime(ego, rear, sourceLead, targetLead, step, deceleration, cruise) {
  const speed = agent => Math.hypot(...agent.velocity_mps);
  const brake = corridorVehicleBraking("car"), acceleration = corridorVehicleAcceleration("car");
  const radius = Math.hypot(ego.length_m, ego.width_m) / 2;
  let egoS = ego.s_m, rearS = rear.s_m;
  let egoSpeed = speed(ego), rearSpeed = speed(rear);
  const advance = (position, current, desired, lead, time) => {
    const leadSpeed = speed(lead);
    const room = Math.max(0, lead.s_m + time * leadSpeed - lead.length_m / 2 - position - body / 2 - gap);
    return advanceLongitudinalVehicle(current, Math.min(desired, current + acceleration * step), room, Infinity,
      brake, brake, step, 1e-8, Infinity, room, leadSpeed, brake, 1, position, Infinity);
  };
  for (let elapsed = 0; elapsed <= 4 + 1e-8; elapsed += step) {
    const front = targetLead.s_m + elapsed * speed(targetLead) - targetLead.length_m / 2 - egoS - radius;
    const rearDistance = Math.abs(egoS - rearS) - radius - rear.length_m / 2;
    const rearSafe = rearS < egoS ? relativeBrakingGap(rearSpeed, brake, egoSpeed, brake, gap) :
      relativeBrakingGap(egoSpeed, brake, rearSpeed, brake, gap);
    if (front >= relativeBrakingGap(egoSpeed, brake, speed(targetLead), brake, gap) && rearDistance >= rearSafe) return elapsed;
    const egoNext = advance(egoS, egoSpeed, cruise.get(ego.id), sourceLead, elapsed);
    const cap = deceleration > 0 && elapsed < 2 - 1e-8 ? Math.max(1, rearSpeed - deceleration * step) : Infinity;
    const rearNext = advance(rearS, rearSpeed, Math.min(cruise.get(rear.id), cap), targetLead, elapsed);
    egoS = egoNext.nextPosition;
    egoSpeed = egoNext.nextSpeed;
    rearS = rearNext.nextPosition;
    rearSpeed = rearNext.nextSpeed;
  }
  return Infinity;
}

function cooperativeRequest(frame, help, step, deceleration, forecast, cruise) {
  if (!frame || !help || help.exhausted || frame.observation.tick - help.from >= Math.round(2 / step)) return;
  const ego = frame.observation.agents.find(a => a.id === help.ego);
  const rear = frame.observation.agents.find(a => a.id === help.follower);
  if (!ego || !rear || ego.lane_id !== help.source || rear.lane_id !== help.target || rear.s_m >= ego.s_m) return;
  const egoSpeed = Math.hypot(...ego.velocity_mps), rearSpeed = Math.hypot(...rear.velocity_mps);
  const rearGap = ego.s_m - rear.s_m - (ego.length_m + rear.length_m) / 2;
  const brake = corridorVehicleBraking("car");
  if (rearGap < gap || rearGap >= relativeBrakingGap(rearSpeed, brake, egoSpeed, brake, gap) + 0.6 || rearSpeed < 1) return;
  if (forecast && !help.approved) {
    const lead = agent => frame.observation.agents.filter(other => other.lane_id === agent.lane_id && other.s_m > agent.s_m)
      .reduce((nearest, next) => !nearest || next.s_m < nearest.s_m ? next : nearest, undefined);
    const sourceLead = lead(ego), targetLead = lead(rear);
    const natural = sourceLead && targetLead ? openingTime(ego, rear, sourceLead, targetLead, step, 0, cruise) : Infinity;
    const helped = sourceLead && targetLead ? openingTime(ego, rear, sourceLead, targetLead, step, deceleration, cruise) : Infinity;
    if (!(helped <= 2 && helped + 0.3 < natural)) return;
    help.approved = true;
  }
  const cap = Math.max(1, rearSpeed - deceleration * step);
  if (cap < rearSpeed) return { agent_id: rear.id, max_speed_mps: cap, requested_deceleration_mps2: (rearSpeed - cap) / step };
}

export function runJunctionLaneChoice(spec, step, model, allowReturn = false,
  { cooperativeDeceleration = 0, forecast = false, cooperationExperiment = cooperativeDeceleration > 0 } = {}) {
  const world = new CorridorWorld();
  const lane = index => ({ id: `lane-${index}`, centerline_m: [[0, index * WIDTH, 0], [LENGTH, index * WIDTH, 0]],
    width_m: WIDTH, allowed_types: ["car"], successors: [] });
  const ticks = Math.round(DURATION / step);
  const requests = demand(spec, step);
  const cruise = new Map(requests.map(row => [row.role, row.speed]));
  const arrivals = requests.map(row => ({ id: row.role, type: "car", tick: row.tick, desired_mps: row.speed,
    start_lane_id: `lane-${row.lane}`, end_lane_id: `lane-${row.lane}`, entry_front_s_m: row.front, entry_speed_mps: row.entrySpeed ?? row.speed,
    ...(row.role === "ego" && { destination_group_id: "either" }) }));
  const changeZone = { id: "dashed", source: "synthetic", source_lane_id: "lane-0", target_lane_id: "lane-1",
    source_s_m: [10, 315], target_s_m: [10, 315], allowed_types: ["car"], trigger: "slower-leader",
    gap_policy: RELATIVE_BRAKING_GAP, commitment_policy: PROGRESS_COMMITMENT,
    ...(model === "mobil-0.3" && { mobil: { politeness: 0.3, threshold_mps2: 0.2, safe_deceleration_mps2: 3 } }) };
  const zones = [changeZone];
  if (allowReturn) zones.push({ ...changeZone, id: "return", source_lane_id: "lane-1", target_lane_id: "lane-0", allow_overtaking_return: true });
  world.reset({ manifest: { schema_version: "0.1", scenario_id: `lane-choice-${spec.id}`, site_id: "synthetic",
    coordinate_frame: { axes: "ENU" }, step_ns: Math.round(step * 1e9), duration_ticks: ticks,
    closed_loop: { model: "lane-following-v1", following: "leader-braking-v1",
      ...(cooperationExperiment && { external_flow: true, boundary_exchange: "synchronous-v1" }) } },
  map: { topology_version: "connected-3d-v1", lanes: [lane(0), lane(1)], movements: [], signal_groups: [], stop_lines: [],
    destination_groups: [{ id: "either", lane_ids: ["lane-0", "lane-1"] }], lane_change_zones: zones }, arrivals });
  const audit = createCorridorFootprintAudit({ trackLaneChanges: true, includeSameSection: true });
  const result = { initial: {}, exits: {}, detector_s: {}, changes: [], cooperation: [], safety_brakes: 0, safety_events: [],
    maximum_target_rear_deceleration_mps2: 0 };
  const last = new Map();
  let previousFrame, help;
  for (let tick = 1; tick <= ticks && Object.keys(result.exits).length < requests.length; tick++) {
    const request = cooperativeDeceleration && cooperativeRequest(previousFrame, help, step, cooperativeDeceleration, forecast, cruise);
    const actions = cooperationExperiment ? { target_tick: tick, ...(request && {
      speed_caps: [{ agent_id: request.agent_id, max_speed_mps: request.max_speed_mps }],
    }) } : {};
    const frame = world.step(actions);
    if (request) result.cooperation.push({ tick, follower: request.agent_id, max_speed_mps: request.max_speed_mps,
      requested_deceleration_mps2: request.requested_deceleration_mps2 });
    previousFrame = frame;
    for (const event of frame.events) {
      if (cooperativeDeceleration && event.agent_id === "ego" && event.type === "lane_change_blocked") {
        if (event.reason === "target_follower" && !help) help = { ego: event.agent_id, follower: event.blocker_id,
          source: event.source_lane_id, target: event.target_lane_id, from: tick };
        else if (help && (event.reason !== "target_follower" || event.blocker_id !== help.follower)) help.exhausted = true;
      }
      if (help && event.agent_id === help.ego && event.type === "lane_change_start") help.exhausted = true;
      if (event.type === "lane_change_end") result.changes.push({ role: event.agent_id, end_s: tick * step,
        from: Number(event.source_lane_id.at(-1)), to: Number(event.target_lane_id.at(-1)) });
      if (event.type === "despawn" && event.reason === (cooperationExperiment ? "boundary_transfer" : "route_completed")) {
        result.exits[event.agent_id] = tick * step;
      }
      if (isCannotStopEvent(event)) {
        result.safety_brakes++;
        result.safety_events.push(event);
      }
    }
    for (const agent of frame.observation.agents) {
      const speed = Math.hypot(...agent.velocity_mps);
      const front = agent.s_m + body / 2;
      if (tick === 3) result.initial[agent.id] = { front_m: front, speed_mps: speed, lane: Number(agent.lane_id.at(-1)) };
      recordProgress(result, last, agent.id, front, speed, tick * step, step);
    }
    audit.step(frame.observation.agents, new Set(frame.events.filter(event => event.type === "lane_change_end").map(event => event.agent_id)));
  }
  result.footprints = audit.result();
  return result;
}

async function sumo(directory, specs, step, binaries, lateralDuration, oneWay, cooperativeSpeed) {
  const withIds = specs.map((spec, index) => ({ spec, y: index * 20 }));
  const files = {
    "nodes.xml": xml("nodes", withIds.flatMap(({ spec, y }) => [`<node id="${spec.id}-start" x="0" y="${y}"/>`,
      `<node id="${spec.id}-end" x="${LENGTH}" y="${y}"/>`])),
    "edges.xml": xml("edges", specs.map(({ id }) => `<edge id="${id}" from="${id}-start" to="${id}-end" numLanes="2" width="${WIDTH}" speed="20">` +
      (oneWay ? '<lane index="1" changeRight="authority"/>' : "") + "</edge>")),
  };
  const requests = specs.flatMap(spec => demand(spec, step).map(row => ({ ...row, caseId: spec.id })));
  const types = new Map();
  for (const row of requests) {
    const ego = row.role === "ego";
    const id = `v-${ego ? "ego" : "fixed"}-${row.speed}`;
    row.type = id;
    const brake = corridorVehicleBraking("car");
    types.set(id, `<vType id="${id}" length="${body}" minGap="${gap}" maxSpeed="${row.speed}" accel="${corridorVehicleAcceleration("car")}"` +
      ` decel="${brake}" apparentDecel="${brake}" emergencyDecel="${brake}" sigma="0" tau="1" speedFactor="1" speedDev="0"` +
      ` laneChangeModel="LC2013" lcStrategic="-1" lcCooperative="${cooperativeSpeed ? 1 : -1}" lcKeepRight="0" lcSpeedGain="${ego ? 1 : 0}"` +
      (cooperativeSpeed === undefined ? "" : ` lcCooperativeSpeed="${cooperativeSpeed}" lcSpeedGainUrgency="0.2"`) + "/>");
  }
  files["routes.xml"] = xml("routes", [...types.values(), ...specs.map(({ id }) => `<route id="${id}" edges="${id}"/>`),
    ...requests.sort((a, b) => a.tick - b.tick).map(row => `<vehicle id="${row.caseId}/${row.role}" type="${row.type}" route="${row.caseId}"` +
      ` depart="${((row.tick - 1) * step).toFixed(3)}" departLane="${row.lane}" departPos="${row.front.toFixed(8)}" departSpeed="${row.entrySpeed ?? row.speed}"/>`)]);
  await Promise.all(Object.entries(files).map(([file, content]) => writeFile(resolve(directory, file), content)));
  await exec(binaries.netconvert, ["-n", "nodes.xml", "-e", "edges.xml", "-o", "network.xml", "--offset.disable-normalization"], { cwd: directory });
  const net = await readFile(resolve(directory, "network.xml"), "utf8");
  const networkLanes = [...net.matchAll(/<lane\s[^>]+/g)].map(([row]) => attributes(row));
  requireValid(networkLanes.length === specs.length * 2 && networkLanes.every(row => Number(row.length) === LENGTH && Number(row.width) === WIDTH),
    "SUMO lane geometry differs from Junction");
  if (oneWay) requireValid(networkLanes.filter(row => row.index === "1").every(row => row.changeRight === "authority"),
    "SUMO did not preserve the rightward restriction");
  const run = await exec(binaries.sumo, ["-n", "network.xml", "-r", "routes.xml", "--step-length", String(step), "--end", String(DURATION),
    "--seed", "42", "--time-to-teleport", "-1", "--collision.action", "warn", "--collision.mingap-factor", "0", "--no-step-log",
    "--lanechange.duration", String(lateralDuration),
    "--fcd-output", "fcd.xml", "--lanechange-output", "lanechanges.xml", "--tripinfo-output", "trips.xml", "--collision-output", "collisions.xml",
    "--precision", "8"], { cwd: directory });
  await writeFile(resolve(directory, "sumo.log"), run.stdout + run.stderr);
  requireValid(!/teleport/i.test(run.stderr), "SUMO reported teleportation");
  const reports = new Map(specs.map(({ id }) => [id, { initial: {}, exits: {}, detector_s: {}, changes: [], collisions: 0,
    maximum_target_rear_deceleration_mps2: 0 }]));
  const previous = new Map(specs.map(({ id }) => [id, new Map()]));
  const audits = cooperativeSpeed === undefined ? null : new Map(specs.map(({ id }) => [id,
    createCorridorFootprintAudit({ includeSameSection: true, sweptActor: agent => agent.id === "ego" })]));
  const { width_m, length_m } = corridorVehicleFootprint("car");
  const fcd = await readFile(resolve(directory, "fcd.xml"), "utf8");
  for (const [, time, rows] of fcd.matchAll(/<timestep time="([^"]+)">([\s\S]*?)<\/timestep>/g)) {
    const poses = audits && new Map();
    for (const [row] of rows.matchAll(/<vehicle\s[^>]+/g)) {
      const { id, lane, x, y, angle, speed } = attributes(row);
      const [caseId, role] = id.split("/");
      const report = reports.get(caseId);
      if (Math.abs(Number(time) - 2 * step) < 1e-8) report.initial[role] = { front_m: Number(x), speed_mps: Number(speed), lane: Number(lane.at(-1)) };
      recordProgress(report, previous.get(caseId), role, Number(x), Number(speed), Number(time) + step, step);
      if (poses) {
        const yaw = (90 - Number(angle)) * Math.PI / 180;
        const position_m = [Number(x) - Math.cos(yaw) * length_m / 2, Number(y) - Math.sin(yaw) * length_m / 2, 0];
        if (!poses.has(caseId)) poses.set(caseId, []);
        poses.get(caseId).push({ id: role, lane_id: lane, position_m, length_m, width_m, yaw_rad: yaw, valid: true });
      }
    }
    if (poses) for (const [id, agents] of poses) audits.get(id).step(agents);
  }
  if (audits) for (const [id, audit] of audits) reports.get(id).footprints = audit.result();
  for (const [tag, path] of [["change", "lanechanges.xml"], ["tripinfo", "trips.xml"], ["collision", "collisions.xml"]]) {
    const output = await readFile(resolve(directory, path), "utf8");
    for (const [row] of output.matchAll(new RegExp(`<${tag}\\s[^>]+`, "g"))) {
      const { id, collider, time, reason, arrival, from, to } = attributes(row);
      const [caseId, role] = (id ?? collider).split("/");
      const report = reports.get(caseId);
      if (tag === "tripinfo") report.exits[role] = Number(arrival) + step;
      else if (tag === "change") report.changes.push({ role, end_s: Number(time) + step, reason, from: Number(from.at(-1)), to: Number(to.at(-1)) });
      else report.collisions++;
    }
  }
  if (oneWay) requireValid([...reports.values()].every(row => row.changes.every(change => change.from === 0 && change.to === 1)),
    "SUMO changed in the prohibited return direction");
  return reports;
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { "step-ms": { type: "string", default: "100" },
    "sumo-lane-change-seconds": { type: "string", default: "0" }, "sumo-one-way": { type: "boolean" },
    "junction-return": { type: "boolean" }, cooperation: { type: "boolean" }, "cooperation-holdout": { type: "boolean" } } });
  const step = Number(values["step-ms"]) / 1000;
  const lateralDuration = Number(values["sumo-lane-change-seconds"]);
  requireValid(nativeCore && positionals.length === 1 && [0.05, 0.1, 0.2].includes(step), "Activate Junction C++ and supply a new output directory and valid step");
  requireValid(Number.isFinite(lateralDuration) && lateralDuration >= 0, "Expected a nonnegative SUMO lane-change duration");
  const directory = resolve(positionals[0]);
  await mkdir(directory);
  const { binaries, versions } = await loadYingcaiSumoTools({});
  requireValid(!values["cooperation-holdout"] || values.cooperation, "The alternate cooperation matrix requires --cooperation");
  const specs = cases(values.cooperation, values["cooperation-holdout"]);
  if (values.cooperation) {
    const options = { cooperationExperiment: true };
    const subdirectories = ["sumo-disabled", "sumo-enabled"].map(name => resolve(directory, name));
    await Promise.all(subdirectories.map(subdirectory => mkdir(subdirectory)));
    const [disabled, enabled] = await Promise.all(subdirectories.map((subdirectory, index) =>
      sumo(subdirectory, specs, step, binaries, lateralDuration, true, index)));
    const rows = specs.map(spec => {
      const junction = runJunctionLaneChoice(spec, step, models[0], false, options);
      const mild = runJunctionLaneChoice(spec, step, models[0], false, { ...options, cooperativeDeceleration: 0.5 });
      const strong = runJunctionLaneChoice(spec, step, models[0], false, { ...options, cooperativeDeceleration: 1 });
      const forecast = runJunctionLaneChoice(spec, step, models[0], false, { ...options, cooperativeDeceleration: 1, forecast: true });
      const sumo_disabled = disabled.get(spec.id), sumo_enabled = enabled.get(spec.id);
      for (const arm of [junction, mild, strong, forecast, sumo_disabled, sumo_enabled]) for (const { role } of demand(spec, step)) {
        const a = junction.initial[role], b = arm.initial[role];
        requireValid(a && b && a.lane === b.lane && Math.abs(a.front_m - b.front_m) < 1e-5 &&
          Math.abs(a.speed_mps - b.speed_mps) < 1e-5 && Number.isFinite(arm.exits[role]) && Number.isFinite(arm.detector_s[role]),
        `Unmatched demand or completion in ${spec.id}, ${role}`);
      }
      return { spec, junction, mild, strong, forecast, sumo_disabled, sumo_enabled };
    });
    await writeFile(resolve(directory, "report.json"), JSON.stringify({ versions, step_s: step, detector_m: DETECTOR,
      sumo_lane_change_duration_s: lateralDuration, sumo_speed_gain_urgency: 0.2, alternate_demand: Boolean(values["cooperation-holdout"]),
      rows }, null, 2) + "\n");
    return;
  }
  const reference = await sumo(directory, specs, step, binaries, lateralDuration, values["sumo-one-way"]);
  const rows = specs.map(spec => {
    const [baseline, candidate] = models.slice(0, 2).map(model => runJunctionLaneChoice(spec, step, model));
    const solo = reference.get(spec.id);
    const delta = key => Math.max(...roles.map(role => Math.abs((baseline.initial[role]?.[key] ?? Infinity) - (solo.initial[role]?.[key] ?? 0))));
    requireValid(roles.every(role => JSON.stringify(baseline.initial[role]) === JSON.stringify(candidate.initial[role])), "Junction changed the initial snapshot");
    const positionDelta = delta("front_m"), speedDelta = delta("speed_mps");
    requireValid(positionDelta < 1e-5 && speedDelta < 1e-5 && roles.every(role => baseline.initial[role]?.lane === solo.initial[role]?.lane),
      `Unmatched initial state in ${spec.id} (${positionDelta} m, ${speedDelta} m/s)`);
    requireValid([baseline, candidate, solo].every(result => roles.every(role =>
      Number.isFinite(result.exits[role]) && Number.isFinite(result.detector_s[role]))), `Missing completed trip or detector passage in ${spec.id}`);
    const optional = values["junction-return"] ? { junction_return: runJunctionLaneChoice(spec, step, models[0], true) } : {};
    if (optional.junction_return) requireValid(roles.every(role =>
      JSON.stringify(baseline.initial[role]) === JSON.stringify(optional.junction_return.initial[role]) &&
      Number.isFinite(optional.junction_return.exits[role]) && Number.isFinite(optional.junction_return.detector_s[role])),
    `Junction return changed demand or initial state in ${spec.id}`);
    return { spec, initial_delta_m: positionDelta, initial_delta_mps: speedDelta, baseline, candidate, sumo: solo, ...optional };
  });
  await writeFile(resolve(directory, "report.json"), JSON.stringify({ models, versions, step_s: step, detector_m: DETECTOR,
    sumo_lane_change_duration_s: lateralDuration, ...(values["sumo-one-way"] && { sumo_return_prohibited: true }), rows }, null, 2) + "\n");
}

if (import.meta.main) await main();
