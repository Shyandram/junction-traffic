import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { promisify } from "node:util";

import { RESPONSE, TraciClient, VAR } from "../cosim/traci.mjs";
import { nativeCore } from "../physics/native-core.js";
import { LEADER_BRAKING, leaderBrakingSpeed, openingAccelerationFactor } from "./corridor-leader-braking.mjs";
import { corridorVehicleAcceleration, corridorVehicleBraking, corridorVehicleSpacing, CorridorWorld } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { loadYingcaiSumoTools } from "./yingcai-sumo.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const exec = promisify(execFile);
const DESIRED_SPEED = 10;
const LEAD_FRONT = 50;
const ROAD_LENGTH = 200;
const TIME_HEADWAY = 1;
const MAX_TIME = 8;
const MOTION_MPS = 0.05;
const ROLLING_MPS = 0.2;
const car = "car";
const junctionModels = [
  { name: "junction-stationary" },
  { name: "junction-leader-braking", headway: TIME_HEADWAY },
  { name: "junction-opening", headway: TIME_HEADWAY, opening: true },
  { name: "junction-leader-braking-0.6", headway: 0.6 },
  { name: "junction-opening-0.6", headway: 0.6, opening: true },
];
const cueModels = [
  { name: "junction-opening-cue", headway: 1, opening: true, cue: true },
  { name: "junction-opening-cue-0.6", headway: 0.6, opening: true, cue: true },
];
const openingConfig = { full_acceleration_speed_mps: 3, gap_scale_m: 0.6, opening_preview_s: 0.5, lookahead_m: 20 };
const coreOpeningModels = [1, 0.6].map(headway => ({ name: `junction-core-opening-${headway}`, headway, coreOpening: openingConfig }));
const adaptiveModels = [1.5, 3, 5, 8, 10].map(full_headway_speed_mps => ({
  name: `junction-speed-headway-${full_headway_speed_mps}`, headway: 1,
  lowSpeedHeadway: { headway_s: 0.6, full_headway_speed_mps },
}));
const closingModels = [
  { name: "junction-closing-headway", headway: 0.6, brakePreview: 0 },
  { name: "junction-brake-preview-headway", headway: 0.6, brakePreview: 0.5 },
  ...[0.6, 1.2, 1.8].map(extraDecel => ({
    name: `junction-brake-preview-limit-${extraDecel}`, headway: 0.6, brakePreview: 0.5, extraDecel,
  })),
];
const observationModel = { amplitude_mps: 0.05, frequency_hz: 2, brake_estimation_s: 0.4 };
const filteredPreview = { name: "junction-brake-preview-filtered-1.2", headway: 0.6, brakePreview: 0.5,
  extraDecel: 1.2, observationHorizon: observationModel.brake_estimation_s };
const startCue = { leader_mps: 0.15, delay_s: 0.2, reposition_m: 1.25 };
const sumoModels = [
  { name: "sumo-krauss", model: "Krauss", headway: TIME_HEADWAY },
  { name: "sumo-idm", model: "IDM", headway: TIME_HEADWAY },
  { name: "sumo-krauss-0.6", model: "Krauss", headway: 0.6 },
];
const pairCases = [
  ...[0, 0.15, 0.6, 1.5].flatMap(extra => [0.6, 2.4].map(accel =>
    ({ id: `gap-${extra}-accel-${accel}`, extra, accel, abort: false, types: [car, car] }))),
  ...[0, 0.6].map(extra => ({ id: `gap-${extra}-false-start`, extra, accel: 2.4, abort: true, types: [car, car] })),
  { id: "car-motorcycle-tight", extra: 0.15, accel: 0.6, abort: false, types: [car, "motorcycle"] },
  { id: "motorcycle-car-tight", extra: 0.15, accel: 2.4, abort: false, types: ["motorcycle", car] },
];
const cars = Array(10).fill(car);
const mixed = [...cars].map((type, index) => index % 2 === 0 ? type : "motorcycle");
const platoonCases = [
  { id: "tight-slow-start", extra: 0, accel: 0.6, types: cars },
  { id: "tight-fast-start", extra: 0, accel: 2.4, types: cars },
  { id: "loose-slow-start", extra: 0.6, accel: 0.6, types: cars },
  { id: "mixed-start", extra: 0.15, accel: 2.4, types: mixed },
  { id: "tight-false-start", extra: 0, accel: 2.4, abort: true, types: cars },
  { id: "loose-false-start", extra: 0.6, accel: 2.4, abort: true, types: cars },
  { id: "moving-brake-pulse", extra: 0.15, accel: 2.4, pulse: { minimum_mps: 1, resume_s: 26 }, types: cars },
  { id: "moving-stop-pulse", extra: 0.15, accel: 2.4, pulse: { minimum_mps: 0, resume_s: 30 }, types: cars },
];
const durationFor = spec => spec.types.length > 2 ? 46 : MAX_TIME;
const roadLengthFor = spec => spec.types.length > 2 ? 400 : ROAD_LENGTH;
const firstFrontFor = spec => spec.types.length > 2 ? 100 : LEAD_FRONT;
const defaultPulseStart = 24;
const pulseStart = spec => spec.pulse?.start_s ?? defaultPulseStart;

function initial(spec) {
  const spacing = spec.types.map(corridorVehicleSpacing);
  const front = [firstFrontFor(spec)];
  for (let index = 1; index < spacing.length; index++) {
    front.push(front[index - 1] - spacing[index - 1].length_m - spacing[index].gap_m - spec.extra - 1e-6);
  }
  return { spacing, front };
}

function leadSpeed(time, spec) {
  const { accel, abort, pulse } = spec;
  const brakingStart = pulseStart(spec);
  if (pulse && time > brakingStart) {
    if (time <= pulse.resume_s) return Math.max(pulse.minimum_mps, 5 - 3.4 * (time - brakingStart));
    return Math.min(5, pulse.minimum_mps + accel * (time - pulse.resume_s));
  }
  if (abort && time > 1.2 && time < 2.8) return Math.max(0, 0.8 * accel - 3.4 * (time - 1.2));
  return Math.min(5, Math.max(0, accel * (time - (abort && time >= 2.8 ? 2.8 : 0.4))));
}

function measure(front, speeds, time, spec) {
  return { time_s: time, lead_front_m: front[0], follow_front_m: front[1],
    lead_speed_mps: speeds[0], follow_speed_mps: speeds[1],
    gap_m: front[0] - corridorVehicleSpacing(spec.types[0]).length_m - front[1],
    ...(spec.types.length > 2 && { front_m: front, speed_mps: speeds }) };
}

// The candidate sets a voluntary low-speed acceleration, leaving CorridorWorld's
// usual movement, collision, and braking limits in control.
function openingAwareCap({ speed, lead, gap }, type, step) {
  const excess = gap - corridorVehicleSpacing(type).gap_m;
  const factor = openingAccelerationFactor(speed, lead, excess,
    { fullSpeed: openingConfig.full_acceleration_speed_mps, scale: openingConfig.gap_scale_m, preview: openingConfig.opening_preview_s });
  const acceleration = corridorVehicleAcceleration(type);
  return speed + acceleration * factor * step;
}

export function permitsVoluntaryStart(state, { speed, lead, gap }, type, time) {
  const excess = gap - corridorVehicleSpacing(type).gap_m;
  const cue = lead >= startCue.leader_mps;
  if (cue) state.cueSince ??= time;
  else {
    state.cueSince = null;
    if (speed < MOTION_MPS) state.released = false;
  }
  if (excess >= startCue.reposition_m ||
      state.cueSince !== null && time - state.cueSince + 1e-9 >= startCue.delay_s) state.released = true;
  return state.released || speed >= MOTION_MPS;
}

// Keep the physical 0.6 s model in the core. Impose a stricter voluntary
// speed bound only when the projected approach rate is positive.
export function closingHeadwayCap({ speed, lead, priorLead, gap, observedLead = lead, elapsed = 0 },
  followerType, leaderType, step, preview, extraDecel = Infinity) {
  const observedDecel = Math.max(0, (priorLead - observedLead) / (elapsed || step));
  const anticipatedLead = Math.max(0, observedLead - preview * observedDecel);
  const fraction = Math.min(1, Math.max(0, speed - anticipatedLead) / 1.0);
  if (!fraction) return Infinity;
  const headway = 0.6 + 0.4 * fraction ** 2 * (3 - 2 * fraction);
  const excess = Math.max(0, gap - corridorVehicleSpacing(followerType).gap_m);
  const cap = leaderBrakingSpeed(excess, lead, corridorVehicleBraking(leaderType), corridorVehicleBraking(followerType), step, headway);
  return Math.max(cap, speed - extraDecel * step);
}

function observedLeaderSpeed(speed, index, time, enabled) {
  if (!enabled) return speed;
  return Math.max(0, speed + observationModel.amplitude_mps *
    Math.sin(2 * Math.PI * observationModel.frequency_hz * time + 1.7 * index));
}

function junctionTrial(spec, step, mode, observationNoise) {
  const setting = mode.headway === undefined ? {} : { following: LEADER_BRAKING, leader_headway_s: mode.headway };
  if (mode.lowSpeedHeadway) setting.leader_low_speed_headway = mode.lowSpeedHeadway;
  if (mode.coreOpening) setting.leader_opening_acceleration = mode.coreOpening;
  const steps = Math.round(durationFor(spec) / step);
  const manifest = { schema_version: "0.1", scenario_id: "controlled-following", site_id: "simulation",
    step_ns: Math.round(step * 1e9), duration_ticks: steps + spec.types.length, coordinate_frame: { axes: "ENU" },
    closed_loop: { model: "lane-following-v1", external_flow: true, boundary_exchange: "synchronous-v1", ...setting } };
  const lane = { id: "road", centerline_m: [[0, 0, 0], [roadLengthFor(spec), 0, 0]], successors: [],
    width_m: 3.4, speed_limit_mps: DESIRED_SPEED, allowed_types: [...new Set(spec.types)] };
  const map = { topology_version: "connected-3d-v1", lanes: [lane], movements: [], signal_groups: [], stop_lines: [] };
  const world = new CorridorWorld();
  world.reset({ manifest, map, arrivals: [] });
  const ids = spec.types.map((_, index) => index ? `follow-${index}` : "lead");
  const arrivals = initial(spec).front.map((entry_front_s_m, index) => ({
    id: ids[index], type: spec.types[index], entry_front_s_m, desired_mps: DESIRED_SPEED, entry_speed_mps: 0,
    start_lane_id: lane.id, end_lane_id: lane.id,
  }));
  let result;
  for (const [index, arrival] of arrivals.entries()) {
    result = world.step({ target_tick: index + 1, arrivals: [arrival],
      speed_caps: ids.slice(0, index).map(agent_id => ({ agent_id, max_speed_mps: 0 })) });
  }
  let safetyBrakes = 0;
  const samples = [];
  const starts = ids.map(() => ({ released: false, cueSince: null }));
  for (let tick = 0; tick <= steps; tick++) {
    if (tick) {
      const speed_caps = [{ agent_id: "lead", max_speed_mps: leadSpeed(tick * step, spec) }];
      if (mode.opening || mode.brakePreview !== undefined) {
        const prior = samples.at(-1);
        const lookback = mode.observationHorizon === undefined ? 1 : Math.max(1, Math.round(mode.observationHorizon / step));
        const before = samples[Math.max(0, samples.length - 1 - lookback)];
        const previousSpeeds = before.speed_mps ?? [before.lead_speed_mps, before.follow_speed_mps];
        const speeds = prior.speed_mps ?? [prior.lead_speed_mps, prior.follow_speed_mps];
        const fronts = prior.front_m ?? [prior.lead_front_m, prior.follow_front_m];
        for (let index = 1; index < ids.length; index++) {
          const gap = fronts[index - 1] - fronts[index] - corridorVehicleSpacing(spec.types[index - 1]).length_m;
          const lead = speeds[index - 1];
          const hasError = observationNoise && mode.brakePreview !== undefined;
          const state = { speed: speeds[index], lead, gap,
            observedLead: observedLeaderSpeed(lead, index, prior.time_s, hasError),
            priorLead: observedLeaderSpeed(previousSpeeds[index - 1], index, before.time_s, hasError),
            elapsed: prior.time_s - before.time_s };
          const type = spec.types[index];
          const active = !mode.cue || permitsVoluntaryStart(starts[index], state, type, prior.time_s);
          const cap = mode.brakePreview === undefined ? (active ? openingAwareCap(state, type, step) : 0) :
            closingHeadwayCap(state, type, spec.types[index - 1], step, mode.brakePreview, mode.extraDecel);
          if (Number.isFinite(cap)) speed_caps.push({ agent_id: ids[index], max_speed_mps: cap });
        }
      }
      result = world.step({ target_tick: tick + ids.length, speed_caps });
      safetyBrakes += result.events.filter(row => isCannotStopEvent(row) && row.agent_id !== "lead").length;
    }
    const bodies = ids.map(id => result.observation.agents.find(row => row.id === id));
    requireValid(bodies.every(Boolean), `Junction experiment has missing vehicles for ${mode.name} ${spec.id}`);
    samples.push(measure(bodies.map(body => body.s_m + body.length_m / 2), bodies.map(body => body.velocity_mps[0]), tick * step, spec));
  }
  return { samples, safety_brakes: safetyBrakes };
}

async function sumoTrials(directory, step, binaries, cases) {
  const types = new Map();
  const nodes = [], edges = [], routes = [];
  const pairs = cases.flatMap((spec, caseIndex) => sumoModels.map((engine, modelIndex) => {
    const lane = `lane-${caseIndex}-${modelIndex}`;
    const y = (sumoModels.length * caseIndex + modelIndex) * 10;
    nodes.push(`<node id="${lane}-a" x="0" y="${y}"/><node id="${lane}-b" x="${roadLengthFor(spec)}" y="${y}"/>`);
    edges.push(`<edge id="${lane}" from="${lane}-a" to="${lane}-b" speed="${DESIRED_SPEED}" width="3.4"/>`);
    routes.push(`<route id="${lane}" edges="${lane}"/>`);
    const ids = initial(spec).front.map((station, i) => {
      const kind = spec.types[i];
      const { model, headway } = i === 0 ? sumoModels[0] : engine;
      const type = `${kind}-${model}-${headway}`;
      const accel = corridorVehicleAcceleration(kind), decel = corridorVehicleBraking(kind);
      const { length_m: length, gap_m: gap } = corridorVehicleSpacing(kind);
      const vClass = kind === "car" ? "passenger" : "motorcycle";
      types.set(type, `<vType id="${type}" carFollowModel="${model}" vClass="${vClass}" length="${length}" minGap="${gap}" ` +
        `accel="${accel}" decel="${decel}" emergencyDecel="${decel}" apparentDecel="${decel}" tau="${headway}" ` +
        `maxSpeed="${DESIRED_SPEED}" sigma="0" speedFactor="1" speedDev="0"/>`);
      const id = `${lane}-${i}`;
      routes.push(`<vehicle id="${id}" type="${type}" route="${lane}" depart="0" departSpeed="0" departPos="${station}"/>`);
      return id;
    });
    return { spec, lane, engine, ids, samples: [] };
  }));
  const xml = (root, content) => `<${root}>\n${content.join("\n")}\n</${root}>\n`;
  await Promise.all([
    writeFile(join(directory, "line.nod.xml"), xml("nodes", nodes)),
    writeFile(join(directory, "line.edg.xml"), xml("edges", edges)),
    writeFile(join(directory, "line.rou.xml"), xml("routes", [...types.values(), ...routes])),
  ]);
  await exec(binaries.netconvert, ["-n", "line.nod.xml", "-e", "line.edg.xml", "-o", "line.net.xml", "--offset.disable-normalization"], { cwd: directory });
  const client = await TraciClient.launch(binaries.sumo, ["-n", "line.net.xml", "-r", "line.rou.xml", "--step-length", String(step),
    "--seed", "42", "--no-step-log", "--time-to-teleport", "-1", "--collision.action", "warn", "--collision.mingap-factor", "0"], { cwd: directory });
  try {
    await client.subscribeSimulation([VAR.DEPARTED_IDS, VAR.TIME, 0x76, 0x81]);
    for (let tick = 0; tick <= Math.round(durationFor(cases[0]) / step); tick++) {
      const time = tick * step;
      if (tick) {
        for (const pair of pairs) await client.setVehicleSpeed(pair.ids[0], leadSpeed(time, pair.spec));
      }
      const results = await client.step((tick + 1) * step);
      const simulation = results.find(row => row.response === RESPONSE.SIM)?.values;
      requireValid(simulation && Math.abs(simulation[VAR.TIME] - (tick + 1) * step) < 1e-8 &&
        !simulation[0x76].length && !simulation[0x81].length, `SUMO reported a clock, teleport, or collision issue on step ${tick}`);
      const states = new Map(results.filter(row => row.response === RESPONSE.VEHICLE).map(row => [row.id, row.values]));
      if (!tick) {
        requireValid(simulation[VAR.DEPARTED_IDS].length === pairs.reduce((total, pair) => total + pair.ids.length, 0), "SUMO did not initialize all leaders and followers at the same step");
        for (const { ids } of pairs) {
          for (const id of ids) states.set(id, await client.subscribeVehicle(id, [VAR.LANEPOSITION, VAR.SPEED]));
        }
      }
      for (const pair of pairs) {
        const statesForPair = pair.ids.map(id => states.get(id));
        requireValid(statesForPair.every(row => Number.isFinite(row?.[VAR.LANEPOSITION]) && Number.isFinite(row?.[VAR.SPEED])),
          `SUMO missing vehicle at tick ${tick}: ${pair.lane}`);
        const front = statesForPair.map(row => row[VAR.LANEPOSITION]);
        const speeds = statesForPair.map(row => row[VAR.SPEED]);
        pair.samples.push(measure(front, speeds, time, pair.spec));
      }
    }
  } finally {
    await client.close();
    await writeFile(join(directory, "sumo.log"), client.stderr);
  }
  return pairs;
}

function summarize(samples, step, spec) {
  const firstAtSpeed = (key, threshold) => samples.find(row => row[key] >= threshold)?.time_s ?? null;
  const leadStart = firstAtSpeed("lead_speed_mps", MOTION_MPS);
  const first = firstAtSpeed("follow_speed_mps", MOTION_MPS);
  const rolling = firstAtSpeed("follow_speed_mps", ROLLING_MPS);
  const acceleration = samples.slice(1).map((row, i) => (row.follow_speed_mps - samples[i].follow_speed_mps) / step);
  const firstIndex = samples.findIndex(row => row.follow_speed_mps >= ROLLING_MPS);
  const min = Math.min(...samples.map(row => row.gap_m));
  return { lead_motion_s: leadStart, follower_motion_s: first, follower_rolling_s: rolling,
    follower_rolling_from_leader_s: rolling === null ? null : rolling - leadStart,
    follower_1mps_s: firstAtSpeed("follow_speed_mps", 1),
    stationary_leader_creep_m: samples.findLast(row => row.time_s < leadStart).follow_front_m - samples[0].follow_front_m,
    gap_at_rolling_m: firstIndex < 0 ? null : samples[firstIndex].gap_m,
    minimum_gap_m: min, below_standstill_gap_by_m: Math.max(0, corridorVehicleSpacing(spec.types[1]).gap_m - min),
    peak_acceleration_mps2: Math.max(...acceleration), peak_deceleration_mps2: Math.max(0, -Math.min(...acceleration)),
    follow_speed_before_leader_restart_mps: spec.abort ?
      samples.findLast(row => row.time_s <= 2.8).follow_speed_mps : null };
}

function summarizePlatoon(samples, step, spec) {
  const station = firstFrontFor(spec) + 2;
  const leadStart = samples.find(row => row.lead_speed_mps >= MOTION_MPS).time_s;
  const { spacing } = initial(spec);
  const brakingStart = pulseStart(spec);
  const pulseInitial = spec.pulse && samples.findLast(row => row.time_s <= brakingStart);
  const pulseTail = spec.pulse && samples.filter(row => row.time_s >= brakingStart && row.time_s <= spec.pulse.resume_s + 8);
  const ordered = spec.types.map((type, index) => {
    const crossing = samples.findIndex(row => row.front_m[index] >= station);
    const before = samples[crossing - 1];
    const after = samples[crossing];
    const crossing_s = crossing > 0 ? before.time_s + step * (station - before.front_m[index]) /
      (after.front_m[index] - before.front_m[index]) : null;
    const first = samples.find(row => row.speed_mps[index] >= ROLLING_MPS)?.time_s ?? null;
    const gaps = index ? samples.map(row => row.front_m[index - 1] - spacing[index - 1].length_m - row.front_m[index]) : [];
    const min = gaps.length ? Math.min(...gaps) : null;
    const decels = samples.slice(1).map((row, t) => (samples[t].speed_mps[index] - row.speed_mps[index]) / step);
    let rolling = false, starts = 0;
    for (const row of samples) {
      if (row.speed_mps[index] < MOTION_MPS) rolling = false;
      else if (!rolling && row.speed_mps[index] >= ROLLING_MPS) {
        rolling = true;
        starts++;
      }
    }
    const prePulse = spec.pulse ? pulseInitial.speed_mps[index] : null;
    const response = spec.pulse ? pulseTail.find(row => row.speed_mps[index] < prePulse - 0.3)?.time_s : undefined;
    const smallestDuringPulse = spec.pulse ? Math.min(...pulseTail.map(row => row.speed_mps[index])) : null;
    return { index, type, rolling_since_lead_s: first === null ? null : first - leadStart, crossing_s,
      crossing_speed_mps: crossing_s === null ? null : after.speed_mps[index], starts,
      min_gap_m: min, gap_shortfall_m: min === null ? null : Math.max(0, spacing[index].gap_m - min),
      peak_deceleration_mps2: Math.max(0, ...decels),
      ...(spec.pulse && { pre_pulse_speed_mps: prePulse, pulse_minimum_speed_mps: smallestDuringPulse,
        pulse_response_s: response === undefined ? null : response - brakingStart }) };
  });
  const headways = ordered.slice(1).flatMap(({ crossing_s: crossing }, index) =>
    crossing === null || ordered[index].crossing_s === null ? [] : [crossing - ordered[index].crossing_s]);
  const sorted = headways.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length ? (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2 : null;
  return { tail_rolling_since_lead_s: ordered.at(-1).rolling_since_lead_s,
    followers_rolling_before_lead: ordered.slice(1).filter(row => row.rolling_since_lead_s < 0).length,
    followers_restarting: ordered.slice(1).filter(row => row.starts > 1).length,
    passed_detector: ordered.filter(row => row.crossing_s !== null).length,
    last_crossing_s: ordered.at(-1).crossing_s, median_headway_s: median, headways_s: headways,
    max_gap_shortfall_m: Math.max(...ordered.slice(1).map(row => row.gap_shortfall_m)),
    ...(spec.pulse && { followers_below_0_2mps_in_pulse: ordered.slice(1).filter(row => row.pre_pulse_speed_mps >= 0.2 && row.pulse_minimum_speed_mps < 0.2).length }),
    vehicles: ordered };
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { "step-ms": { type: "string", default: "100" }, platoon: { type: "boolean" }, "adaptive-headway": { type: "boolean" },
    "closing-headway": { type: "boolean" }, "brake-observation-noise": { type: "boolean" }, "core-opening": { type: "boolean" } } });
  const step = Number(values["step-ms"]) / 1000;
  requireValid(positionals.length === 1 && [0.05, 0.1, 0.2].includes(step),
    "Usage: node research/traffic-following-benchmark.mjs NEW_OUTPUT [--step-ms 50|100|200] [--platoon] [--core-opening] [--adaptive-headway] [--closing-headway [--brake-observation-noise]]");
  requireValid(!values["closing-headway"] || values.platoon, "Closing-response trials require --platoon");
  requireValid(!values["brake-observation-noise"] || values["closing-headway"], "Noisy preview trials require --closing-headway");
  requireValid(nativeCore, "Activate the Junction C++ environment before running the benchmark");
  const directory = resolve(positionals[0]);
  await mkdir(directory);
  const { binaries, versions } = await loadYingcaiSumoTools({});
  const earlyPulse = { id: "release-stop-pulse", extra: 0.15, accel: 2.4,
    pulse: { start_s: 8, minimum_mps: 0, resume_s: 12 }, types: cars };
  const cases = values["closing-headway"] ? [...platoonCases, earlyPulse] : values.platoon ? platoonCases : pairCases;
  const studyModels = [...junctionModels, ...(values.platoon ? cueModels : []),
    ...(values["core-opening"] ? coreOpeningModels : []),
    ...(values["adaptive-headway"] ? adaptiveModels : []), ...(values["closing-headway"] ? [...closingModels, filteredPreview] : [])];
  const sumo = await sumoTrials(directory, step, binaries, cases);
  const metrics = [], traces = [];
  for (const spec of cases) {
    const junction = studyModels.map(engine => ({ engine: engine.name, ...junctionTrial(spec, step, engine, values["brake-observation-noise"]) }));
    const external = sumo.filter(row => row.spec === spec).map(({ engine, samples }) => ({ engine: engine.name, samples }));
    const reference = junction[0].samples;
    const models = [...junction, ...external];
    for (const model of models) {
      const speedError = Math.max(...model.samples.map((row, index) => Math.abs(row.lead_speed_mps - reference[index].lead_speed_mps)));
      const positionError = Math.max(...model.samples.map((row, index) => Math.abs(row.lead_front_m - reference[index].lead_front_m)));
      const first = model.samples[0];
      const initialMatch = values.platoon ?
        first.front_m.every((value, index) => Math.abs(value - reference[0].front_m[index]) < 1e-6) &&
          first.speed_mps.every(speed => speed === 0) :
        Math.abs(first.gap_m - reference[0].gap_m) < 1e-6 && first.follow_speed_mps === 0;
      requireValid(speedError < 1e-6 && positionError < 1e-6 && initialMatch,
      `Unmatched leader path or initial state: ${model.engine} ${spec.id} (${speedError} m/s, ${positionError} m)`);
      metrics.push({ case: spec.id, engine: model.engine, leader_max_speed_delta_mps: speedError,
        leader_max_position_delta_m: positionError, ...summarize(model.samples, step, spec),
        ...(values.platoon && { platoon: summarizePlatoon(model.samples, step, spec) }),
        ...(model.safety_brakes !== undefined && { junction_safety_brakes: model.safety_brakes }) });
      traces.push({ case: spec.id, engine: model.engine, samples: model.samples });
    }
  }
  await Promise.all([
    writeFile(join(directory, "report.json"), JSON.stringify({ step_s: step, junction_backend: "cpp", versions, cases, models: [...studyModels, ...sumoModels],
        ...(values.platoon && { start_cue: startCue, braking_pulse_start_s: defaultPulseStart }),
        ...(values["closing-headway"] && { closing_observation: {
          noise: values["brake-observation-noise"] ? observationModel : null,
          longer_observation_interval_s: Math.round(observationModel.brake_estimation_s / step) * step,
        } }), metrics }, null, 2) + "\n"),
    writeFile(join(directory, "traces.json"), JSON.stringify(traces) + "\n"),
  ]);
}

if (import.meta.main) await main();
