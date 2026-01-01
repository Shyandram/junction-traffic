import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { LEADER_BRAKING } from "./corridor-leader-braking.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { ADAPTIVE_QUEUED_ENTRY } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { buildSumoInputs, summarizeSumoPassages, verifySumoNetwork } from "./yingcai-sumo.mjs";
import { createYingcaiScenario, loadYingcaiInputs, runYingcai } from "./yingcai-turn-demand.mjs";

const PLAN = "volume-weighted";
const GEOMETRIC_PROFILE = "geometric-clearance";
const PROFILES = {
  baseline: {},
  following: { following: true },
  "exit-credit": { credit: true },
  combined: { following: true, credit: true },
  "rolling-request": { following: true, rolling: true },
  "adaptive-entry": { following: true, rolling: true, adaptive: true },
  [GEOMETRIC_PROFILE]: { following: true, geometricClearance: true },
};

const sha256 = value => createHash("sha256").update(value).digest("hex");
const read = path => readFile(path, "utf8");

export function prepareGreenDischarge(data, period, profile, selection, plan = PLAN) {
  requireValid(Object.hasOwn(PROFILES, profile), `Unknown Yingcai discharge profile: ${profile}`);
  const input = createYingcaiScenario(data, period, plan, selection, "protected");
  const { scenario } = input;
  const { following, credit, rolling, adaptive, geometricClearance } = PROFILES[profile];
  if (following) Object.assign(scenario.manifest.closed_loop, { following: LEADER_BRAKING, leader_headway_s: 1 });
  if (credit) {
    for (const row of scenario.map.movements) if (row.allow_concurrent_followers) row.credit_committed_exit_occupancy = true;
  }
  if (rolling) for (const row of scenario.arrivals) row.entry_speed_mps = row.desired_mps;
  if (adaptive) scenario.manifest.closed_loop.admission = ADAPTIVE_QUEUED_ENTRY;
  if (geometricClearance) scenario.map.geometric_movement_clearance = true;
  if (profile !== "baseline") {
    scenario.manifest.scenario_id += `-${profile}`;
    scenario.manifest.generation.discharge_study_profile = profile;
  }
  return input;
}

function distribution(ticks, step) {
  ticks.sort((a, b) => a - b);
  const percentile = p => ticks.length ? Number((step * ticks[Math.ceil(p * ticks.length) - 1]).toFixed(6)) : null;
  return { pairs: ticks.length, p10_s: percentile(0.1), median_s: percentile(0.5), p90_s: percentile(0.9) };
}

export function measureGreenHeadways(passages, intervals, step) {
  const green = new Map();
  for (const row of intervals) {
    if (row.state !== "green") continue;
    if (!green.has(row.signal_group_id)) green.set(row.signal_group_id, []);
    const windows = green.get(row.signal_group_id);
    const last = windows.at(-1);
    if (last && last.until_tick === row.tick) last.until_tick = row.until_tick;
    else windows.push({ tick: row.tick, until_tick: row.until_tick });
  }
  const previousByLane = new Map(), gapsByLane = new Map();
  for (const passage of [...passages].sort((a, b) => a.tick - b.tick)) {
    const { inlet, signal, tick } = passage;
    const window = green.get(signal)?.find(row => row.tick < tick && row.until_tick - 1 > tick);
    const previous = previousByLane.get(inlet);
    if (!gapsByLane.has(inlet)) gapsByLane.set(inlet, []);
    if (window && previous?.window?.tick === window.tick && previous.window.until_tick === window.until_tick) {
      gapsByLane.get(inlet).push(tick - previous.tick);
    }
    previousByLane.set(inlet, { tick, window });
  }
  const pooled = distribution([...gapsByLane.values()].flat(), step);
  return { pooled, by_lane: Object.fromEntries([...gapsByLane].map(([inlet, gaps]) => [inlet, distribution(gaps, step)])) };
}

function observePassages({ scenario }) {
  const step = scenario.manifest.step_ns / 1e9;
  const end = Math.round(3600 / step);
  const signals = new Map(scenario.map.signal_groups.flatMap(row => row.movement_ids.map(id => [id, row.id])));
  const movements = new Map(scenario.map.movements.map(row => [row.incoming_lane_id + ">" + row.outgoing_lane_id, row.id]));
  const passages = [];
  return {
    record(inlet, movement, tick) {
      if (tick <= end) passages.push({ inlet, signal: signals.get(movement), tick });
    },
    recordRequest(request, tick) {
      this.record(request.start_lane_id, movements.get(`${request.start_lane_id}>${request.end_lane_id}`), tick);
    },
    result() { return measureGreenHeadways(passages, scenario.signalIntervals, step); },
  };
}

async function sumoReference(data, period, directory, selection, plan) {
  const reference = createYingcaiScenario(data, period, plan, selection);
  const model = buildSumoInputs(reference);
  const file = name => join(directory, `${period}-${plan}`, name);
  const [net, demand, routes, reportText] = await Promise.all(["network.net.xml", "trips.rou.xml", "vehicle-routes.xml", "report.json"].map(name => read(file(name))));
  const report = JSON.parse(reportText);
  const geometry = verifySumoNetwork(net, model);
  requireValid(sha256(routes.replace(/<!--[^]*?-->/g, "")) === report.vehicle_routes_sha256 && model.demand_sha256 === report.demand_sha256 &&
    demand === model.files["trips.rou.xml"], "SUMO reference demand or route checksum mismatch");
  const passageObserver = observePassages(reference);
  const stats = summarizeSumoPassages(routes, model, (request, tick) => passageObserver.recordRequest(request, tick));
  requireValid(stats.crossed_during_window === report.crossed_during_window, "SUMO reference crossing count mismatch");
  return { geometry, ...stats, collisions: report.collisions, teleports: report.teleports, green_headways: passageObserver.result() };
}

function runProfile(input, profile) {
  const passageObserver = observePassages(input);
  const requests = new Map(input.scenario.arrivals.map(row => [row.id, row]));
  const report = runYingcai(input, { includeSameSection: true,
    onSignalPass: event => passageObserver.record(requests.get(event.agent_id).start_lane_id, event.movement_id, event.tick) });
  const demand_schedule_sha256 = sha256(JSON.stringify(input.scenario.arrivals.map(({ entry_speed_mps, ...row }) => row)));
  return { profile, demand_schedule_sha256, ...report, green_headways: passageObserver.result() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { period: { type: "string" }, profile: { type: "string" }, plan: { type: "string", default: PLAN }, export: { type: "string" },
    selection: { type: "string" }, "sumo-dir": { type: "string" } } });
  requireValid(!values.export || values.period && values.profile, "An export needs --period and --profile");
  const data = await loadYingcaiInputs();
  const cases = [];
  for (const period of values.period ? [values.period] : ["am", "pm"]) {
    const sumo = values["sumo-dir"] ? await sumoReference(data, period, values["sumo-dir"], values.selection, values.plan) : undefined;
    const variants = [];
    for (const profile of values.profile ? [values.profile] : Object.keys(PROFILES).filter(profile => profile !== GEOMETRIC_PROFILE)) {
      const input = prepareGreenDischarge(data, period, profile, values.selection, values.plan);
      if (values.export) await writeCorridorPackage(input.scenario, values.export);
      variants.push(runProfile(input, profile));
    }
    requireValid(new Set(variants.map(row => row.demand_schedule_sha256)).size === 1, "Yingcai demand schedule changed between study profiles");
    cases.push({ period, variants, ...(sumo && { sumo }) });
  }
  console.log(JSON.stringify({ signal_plan: values.plan, cases }, null, 2));
}
