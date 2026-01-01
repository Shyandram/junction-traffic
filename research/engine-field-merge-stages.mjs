import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";

import { screenMixedMerge } from "./ankeng-heavy-model.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, corridorVehicleFootprint, corridorVehicleSpacing } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { resultJsonOption, writeResultJson } from "./result-json.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

const exec = promisify(execFile);
const APPROACH = 90;
const OUTLET = 120;
const HOLD = 15;
const CLEARANCE = 9;
const STEP = 0.1;
// Seam and clearance crossing times are seconds((tick) * STEP) in the observer below.
const MERGE_UNITS = { seam: "s", rear_at_seam: "s", rear_past_clearance: "s" };
const TICKS = 1200;
const WARMUP = 20;
const CRUISE = 12;
const { length_m: LENGTH, width_m: WIDTH } = corridorVehicleFootprint("car");
const { gap_m: GAP } = corridorVehicleSpacing("car");
const approaches = ["main", "ramp"];
const start = { main: [-APPROACH, 0, 0], ramp: [-APPROACH * Math.cos(Math.PI / 6), -45, 0] };
const seam = [0, 0, 0];
const end = [OUTLET, 0, 0];
const requests = Array.from({ length: 210 }, (_, i) => ({
  id: `v${i}`, type: "car", tick: 1 + 5 * i, start_lane_id: approaches[i % 2], end_lane_id: "out",
  entry_speed_mps: 0, desired_mps: CRUISE,
}));
const xml = (tag, rows) => `<${tag}>\n${rows.join("\n")}\n</${tag}>\n`;
const attrs = line => Object.fromEntries([...line.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
const sumoBinary = name => process.env.SUMO_HOME ? join(process.env.SUMO_HOME, "bin", name) : name;
const speedOf = row => Math.hypot(...row.velocity_mps);
const seconds = value => Number(value.toFixed(6));

function crossings(clearance = CLEARANCE) {
  const times = new Map();
  const previous = new Map();
  return {
    times,
    observe(id, tick, front, speed) {
      const prior = previous.get(id);
      previous.set(id, { tick, front });
      const row = times.get(id) ?? {};
      for (const [key, line] of [["seam", 0], ["rear_at_seam", LENGTH], ["rear_past_clearance", LENGTH + clearance]]) {
        if (row[key] !== undefined || !prior || prior.front >= line || front < line) continue;
        row[key] = seconds((prior.tick + (tick - prior.tick) * (line - prior.front) / (front - prior.front)) * STEP);
        if (key === "seam") row.seam_speed_mps = speed;
      }
      times.set(id, row);
    },
  };
}

function junctionScene(id, mode, { screenHold = false, screenOutlet = false, rolling = false, followLeader = false } = {}) {
  const lane = (id, a, b, successors) => ({ id, centerline_m: [a, b], successors, allowed_types: ["car"] });
  const scene = {
    manifest: { schema_version: "0.1", scenario_id: `merge-stages-${id}`, site_id: "merge-stages",
      coordinate_frame: { axes: "ENU" }, step_ns: STEP * 1e9, duration_ticks: TICKS,
      closed_loop: { model: "lane-following-v1",
        ...(followLeader && { following: "leader-braking-v1", leader_headway_s: 1 }) } },
    map: { topology_version: "connected-3d-v1", lanes: [
      ...approaches.map(id => lane(id, start[id], seam, ["out"])), lane("out", seam, end, []),
    ], movements: [], stop_lines: [], signal_groups: [], merge_zones: [{
      target_lane_id: "out", approach_lane_ids: approaches, hold_distance_m: HOLD, outlet_clearance_m: CLEARANCE,
      mode, ...(mode === "predictive_zipper" && { zipper_turn_policy: "prefer_ready_rival",
        zipper_approach_policy: rolling ? "receiving_space" : "stop_safe" }),
      ...(rolling && { zipper_pacing: "steady_approach" }),
    }] },
    arrivals: requests,
  };
  const [zone] = scene.map.merge_zones;
  if (screenHold || screenOutlet) {
    const screening = screenMixedMerge(scene.map, zone, [corridorVehicleFootprint("car")]);
    requireValid(screening.testHold(HOLD), "Expected the baseline hold and clearance to pass the geometric screen");
    if (screenHold) zone.hold_distance_m = Array.from({ length: HOLD }, (_, index) => index + 1).find(screening.testHold);
    if (screenOutlet) zone.outlet_clearance_m = Array.from({ length: CLEARANCE }, (_, index) => index + 1).find(screening.testOutlet);
  }
  return scene;
}

const cases = {
  exclusive: ["exclusive", {}],
  predictive: ["predictive_zipper", {}],
  screened_hold: ["exclusive", { screenHold: true }],
  rolling_approach: ["predictive_zipper", { screenHold: true, rolling: true }],
  screened_outlet: ["exclusive", { screenHold: true, screenOutlet: true }],
  rolling_screened_outlet: ["predictive_zipper", { screenHold: true, screenOutlet: true, rolling: true }],
  rolling_with_leader: ["predictive_zipper", { screenHold: true, screenOutlet: true, rolling: true, followLeader: true }],
};

function runJunction(scene) {
  const [zone] = scene.map.merge_zones;
  const world = new CorridorWorld();
  const observer = crossings(zone.outlet_clearance_m);
  const permit = new Map(), stopped = new Map();
  let safetyBrakes = 0;
  let pacedSteps = 0;
  const audit = createCorridorFootprintAudit({ sweptActor: row => row.lane_id === "out" ||
    approaches.includes(row.lane_id) && row.s_m >= APPROACH - HOLD - LENGTH });
  world.reset(scene);
  let frame;
  do {
    frame = world.step();
    const { tick, agents } = frame.observation;
    audit.step(agents);
    for (const event of frame.events) {
      if (event.type === "merge_zone_enter") permit.set(event.agent_id, tick * STEP);
      if (event.type === "zipper_pace") pacedSteps++;
      if (isCannotStopEvent(event)) safetyBrakes++;
    }
    for (const agent of agents) {
      requireValid(Number.isFinite(agent.s_m) && [...approaches, "out"].includes(agent.lane_id), "Missing merge observation position");
      const front = agent.s_m + LENGTH / 2 - (agent.lane_id === "out" ? 0 : APPROACH);
      const speed = speedOf(agent);
      observer.observe(agent.id, tick, front, speed);
      if (agent.lane_id !== "out" && agent.wait_reason && speed < 1e-7 && front > -zone.hold_distance_m - 0.1) {
        if (!stopped.has(agent.id)) stopped.set(agent.id, new Map());
        const counts = stopped.get(agent.id);
        counts.set(agent.wait_reason, (counts.get(agent.wait_reason) ?? 0) + 1);
      }
    }
  } while (!frame.done);
  return { mode: zone.mode, hold_distance_m: zone.hold_distance_m, outlet_clearance_m: zone.outlet_clearance_m,
    ...measure(observer.times, permit, stopped), safety_brakes: safetyBrakes, paced_steps: pacedSteps, footprints: audit.result() };
}

async function runSumo(directory) {
  const files = {
    "nodes.xml": xml("nodes", [...Object.entries(start), ["merge", seam], ["end", end]].map(([id, [x, y]]) =>
      `<node id="${id}" x="${x}" y="${y}"${id === "merge" ? ' type="zipper"' : ""}/>`)),
    "edges.xml": xml("edges", [...approaches.map(id =>
      `<edge id="${id}" from="${id}" to="merge" numLanes="1" spreadType="center" width="${WIDTH}" speed="${CRUISE}"/>`),
    `<edge id="out" from="merge" to="end" numLanes="1" spreadType="center" width="${WIDTH}" speed="${CRUISE}"/>`]),
    "connections.xml": xml("connections", approaches.map(id =>
      `<connection from="${id}" to="out" fromLane="0" toLane="0"/>`)),
    "routes.xml": xml("routes", [
      `<vType id="car" length="${LENGTH}" width="${WIDTH}" minGap="${GAP}" maxSpeed="${CRUISE}" accel="2.4" decel="4" sigma="0" tau="1" speedFactor="1"/>`,
      ...approaches.map(id => `<route id="${id}" edges="${id} out"/>`),
      ...requests.map(row => `<vehicle id="${row.id}" type="car" route="${row.start_lane_id}" depart="${((row.tick - 1) * STEP).toFixed(1)}" departPos="${LENGTH}" departSpeed="0"/>`),
    ]),
  };
  for (const [name, file] of Object.entries(files)) await writeFile(join(directory, name), file);
  await exec(sumoBinary("netconvert"), ["-n", "nodes.xml", "-e", "edges.xml", "-x", "connections.xml", "-o", "network.xml",
    "--no-internal-links", "--offset.disable-normalization", "--junctions.minimal-shape", "--precision", "8"], { cwd: directory });
  const net = await readFile(join(directory, "network.xml"), "utf8");
  requireValid(/<junction id="merge" type="zipper"/.test(net), "SUMO did not compile a zipper merge");
  const lengths = new Map([...net.matchAll(/<lane\s[^>]+/g)].map(([line]) => {
    const { id, length } = attrs(line);
    return [id, Number(length)];
  }));
  requireValid([...approaches, "out"].every(id => Math.abs(lengths.get(`${id}_0`) - (id === "out" ? OUTLET : APPROACH)) < 0.001),
    "SUMO moved the observation seam");
  const run = await exec(sumoBinary("sumo"), ["-n", "network.xml", "-r", "routes.xml", "--step-length", String(STEP),
    "--end", String(TICKS * STEP), "--seed", "42", "--time-to-teleport", "-1", "--collision.action", "warn",
    "--collision-output", "collisions.xml", "--fcd-output", "fcd.xml", "--precision", "8", "--no-step-log"],
  { cwd: directory });
  await writeFile(join(directory, "sumo.log"), run.stdout + run.stderr);
  const fcd = await readFile(join(directory, "fcd.xml"), "utf8");
  const observer = crossings();
  for (const [, time, vehicles] of fcd.matchAll(/<timestep time="([^"]+)">([\s\S]*?)<\/timestep>/g)) {
    for (const [line] of vehicles.matchAll(/<vehicle\s[^>]+/g)) {
      const { id, lane, pos, speed } = attrs(line);
      observer.observe(id, Math.round(Number(time) / STEP) + 1,
        Number(pos) - (lane === "out_0" ? 0 : lengths.get(lane)), Number(speed));
    }
  }
  const collisions = await readFile(join(directory, "collisions.xml"), "utf8");
  return { ...measure(observer.times), collisions: [...collisions.matchAll(/<collision\s/g)].length,
    emergency_braking_warnings: [...run.stderr.matchAll(/performs emergency braking/g)].length };
}

function stats(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  if (!sorted.length) return { n: 0 };
  return { n: sorted.length, mean: seconds(sorted.reduce((sum, x) => sum + x, 0) / sorted.length),
    median: sorted[Math.ceil(sorted.length * 0.5) - 1], p90: sorted[Math.ceil(sorted.length * 0.9) - 1] };
}

function measure(times, permits, waits) {
  const byId = new Map(requests.map(row => [row.id, row.start_lane_id]));
  const rows = [...times].filter(([, row]) => row.seam !== undefined)
    .map(([id, row]) => ({ id, approach: byId.get(id), ...row, ...(permits && { entered_protection: permits.get(id),
      stopped_by_reason_s: Object.fromEntries([...(waits.get(id) ?? [])].map(([key, count]) => [key, seconds(count * STEP)])) }) }))
    .sort((a, b) => a.seam - b.seam);
  const scored = rows.filter(row => row.seam >= WARMUP);
  requireValid(scored.length > 2, "Too few scored merge crossings");
  const intervals = scored.slice(1).map((next, i) => {
    const prior = scored[i];
    const release = next.entered_protection;
    return { from: prior.id, to: next.id, changed_approach: prior.approach !== next.approach,
      seam_headway_s: seconds(next.seam - prior.seam),
      ...(prior.rear_past_clearance !== undefined && {
        prior_front_to_rear_clear_s: seconds(prior.rear_past_clearance - prior.seam),
        prior_clear_to_next_seam_s: seconds(next.seam - prior.rear_past_clearance),
        ...(release !== undefined && { prior_clear_to_protection_entry_s: seconds(release - prior.rear_past_clearance) }),
      }),
      ...(release !== undefined && { protection_entry_to_seam_s: seconds(next.seam - release) }) };
  });
  const metrics = ["seam_headway_s", "prior_front_to_rear_clear_s", "prior_clear_to_next_seam_s",
    "prior_clear_to_protection_entry_s", "protection_entry_to_seam_s"];
  return { crossings: rows.length, crossings_during_scoring: scored.length,
    scoring_crossings_by_approach: Object.fromEntries(approaches.map(id => [id, scored.filter(row => row.approach === id).length])),
    changed_approach_intervals: intervals.filter(row => row.changed_approach).length,
    stages: Object.fromEntries(metrics.map(key => [key, stats(intervals.flatMap(row => row[key] === undefined ? [] : [row[key]]))])),
    vehicles: rows, intervals };
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    export: { type: "string" }, case: { type: "string", default: "rolling_with_leader" }, ...resultJsonOption,
  } });
  const [out] = positionals;
  requireValid(out !== undefined ? positionals.length === 1 && values.export === undefined && !process.argv.includes("--case") :
    values.export && Object.hasOwn(cases, values.case),
    "Usage: node research/engine-field-merge-stages.mjs NEW_OUTPUT_DIRECTORY | --export DIRECTORY [--case CASE]");
  if (values.export) {
    console.log(await writeCorridorPackage(junctionScene(values.case, ...cases[values.case]), values.export));
    // An export is one release algorithm: its result is that case's run.
    await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values,
      report: () => runJunction(junctionScene(values.case, ...cases[values.case])), units: MERGE_UNITS });
    return;
  }
  const directory = resolve(out);
  await mkdir(directory);
  const report = { scope: "synthetic two-to-one fixed-lane merge", step_s: STEP, warmup_s: WARMUP,
    requested: requests.length, clearance_reference_m: CLEARANCE, junction_hold_distance_m: HOLD,
    demand_sha256: createHash("sha256").update(JSON.stringify(requests)).digest("hex"),
    ...Object.fromEntries(Object.entries(cases).map(([id, config]) => [id, runJunction(junctionScene(id, ...config))])),
    sumo: await runSumo(directory) };
  await writeFile(join(directory, "report.json"), JSON.stringify(report, null, 2) + "\n");
  await writeResultJson(values["result-json"], { script: import.meta.url, parameters: values, report: () => report, units: MERGE_UNITS });
}

if (import.meta.main) await main();
