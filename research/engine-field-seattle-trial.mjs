import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { CorridorWorld, corridorVehicleFootprint } from "./corridor-world.mjs";
import { nativeCore } from "../physics/native-core.js";
import { createSimVdObserver } from "./sim-vd.mjs";
import { requireValid } from "./road-map.mjs";

const STEP_S = 0.2;
const STEP_NS = STEP_S * 1e9;
const WIDTH = 3.6;
const SPEED = 27;
const MILE_M = 1609.344;
const WARMUP = 10;
const NAMES = ["upstream", "downstream"];
const INPUTS = ["upstream", "roanoke_onramp_candidate"];
const CASES = { open: [], one: [0], two: [0, 2] };
const LOOP_LENGTH_M = 2;
const y = index => (index - 2) * WIDTH;

function compile(field) {
  requireValid(field.incident_id === "175848" && field.prior_week?.stations, "Expected matched WITS 175848 data");
  const first = Date.parse(field.stations.upstream.minutes[0].start);
  const offset = key => (Date.parse(field[key]) - first) / 1000 + 60 * WARMUP;
  const measured = field.stations.upstream.minutes.length;
  const [up, down] = NAMES.map(key => field.stations[key].milepost);
  const x = mile => (mile - up) * MILE_M;
  const geometry = { loop_length: LOOP_LENGTH_M, entry: -1500, upstream: 0, obstruction: x(field.milepost), merge: x(168.18),
    downstream: x(down), exit: x(down) + 150, ramp_length: 180, width: WIDTH, speed: SPEED };

  const sources = INPUTS.flatMap((key, side) => Object.keys(field.stations[key].lane_loops).map((id, lane) => {
    const event = field.stations[key].minutes.map(row => row.lanes[id].volume);
    const control = field.prior_week.stations[key].minutes.map(row => row.lanes[id].volume);
    const pairs = event.slice(0, 20).map((count, i) => [count, control[i]])
      .filter(([a, b]) => Number.isInteger(a) && Number.isInteger(b));
    const [observed, reference] = [0, 1].map(index => pairs.reduce((sum, row) => sum + row[index], 0));
    requireValid(reference > 0 && observed > 0 && control.every(Number.isInteger), `Incomplete reference demand for ${key} lane ${id}`);
    return { source: side ? "ramp" : "main", lane, control, scale: observed / reference };
  }));
  const requests = sources.flatMap(({ source, lane, control, scale }) => {
    let cumulative = 0;
    return Array.from({ length: measured + WARMUP }, (_, minute) => {
      const countBefore = Math.round(cumulative);
      cumulative += control[Math.max(0, minute - WARMUP)] * scale;
      const count = Math.round(cumulative) - countBefore;
      return Array.from({ length: count }, (_, i) => {
        const time_s = Math.round((minute * 60 + 60 * (i + 0.5) / count) / STEP_S) * STEP_S;
        return { id: `${source}-${lane}-${minute}-${i}`, source, lane, time_s: Number(time_s.toFixed(1)) };
      });
    }).flat();
  }).sort((a, b) => a.time_s - b.time_s || a.id.localeCompare(b.id));
  return { time_step_s: STEP_S, duration_s: (measured + WARMUP) * 60, warmup_minutes: WARMUP,
    report_s: offset("reported"), reopen_s: offset("all_lanes_open"), geometry, cases: CASES, vehicle: seattleDemandVehicle(), requests,
    pre_report_scaling: sources.map(({ source, lane, scale }) => ({ source, lane, scale })),
    demand_sha256: createHash("sha256").update(JSON.stringify(requests)).digest("hex") };
}

// The one car both engines run: the corridor car, written into the demand file so the SUMO comparator reads the same
// length and width (engine-field-seattle-sumo.py has no default).
export function seattleDemandVehicle() {
  return { type: "car", ...corridorVehicleFootprint("car") };
}

export function seattleScene(input, name, policy) {
  const vehicle = seattleDemandVehicle();
  requireValid(input.vehicle?.type === vehicle.type && input.vehicle.length_m === vehicle.length_m &&
    input.vehicle.width_m === vehicle.width_m, "The Seattle demand file must carry the corridor car (rerun the demand step)");
  const g = input.geometry;
  const indices = [0, 1, 2];
  const lane = (id, start, end, i, successors = []) => ({ id, centerline_m: [[start, y(i), 0], [end, y(i), 0]],
    successors, width_m: WIDTH, allowed_types: ["car"], road_class: "highway" });
  const approach = i => `approach-${i}`, obstruction = i => `controlled-${i}`, tail = i => `tail-${i}`;
  const lanes = indices.flatMap(i => [lane(approach(i), g.entry, g.obstruction, i, [obstruction(i)]),
    lane(obstruction(i), g.obstruction, g.merge, i, [tail(i)]), lane(tail(i), g.merge, g.exit, i)]);
  lanes.push(lane("ramp", g.merge - g.ramp_length, g.merge, 3, [tail(3)]), lane(tail(3), g.merge, g.exit, 3));
  const lane_change_zones = indices.flatMap(i => indices.filter(j => Math.abs(i - j) === 1).map(j => ({
    id: `approach-${i}-to-${j}`, source_lane_id: approach(i), target_lane_id: approach(j),
    source_s_m: [15, g.obstruction - g.entry - 8], target_s_m: [15, g.obstruction - g.entry - 8], allowed_types: ["car"], source: "assumed parallel approach markings",
    ...(policy !== undefined && { gap_policy: "relative-braking-v1" }),
    ...(policy === "progress" && { commitment_policy: "progress-v1" }),
    ...(policy === "compact" && { commitment_policy: "compact-keep-clear-v1", maximum_lateral_speed_mps: 1.4,
      pace_lateral_entry: true }),
  })));
  const map = { topology_version: "connected-3d-v1", lanes, movements: [], stop_lines: [], signal_groups: [],
    lane_change_zones, destination_groups: [{ id: "north", lane_ids: indices.map(tail) }] };
  const tick = seconds => Math.round(seconds / STEP_S);
  const arrivals = input.requests.map(({ id, source, lane, time_s }) => ({ id, tick: tick(time_s), type: "car",
    start_lane_id: source === "ramp" ? "ramp" : approach(lane), end_lane_id: tail(source === "ramp" ? 3 : lane),
    ...(source === "main" && { destination_group_id: "north" }), entry_front_s_m: vehicle.length_m,
    desired_mps: SPEED, entry_speed_mps: source === "ramp" ? 16 : SPEED }));
  return { manifest: { schema_version: "0.1", scenario_id: `seattle-175848-${name}`, site_id: "seattle-i5-168",
    coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS, duration_ticks: tick(input.duration_s),
    source: { dataset: "WSDOT WITS and loop detectors", recording_id: "175848" },
    closed_loop: { model: "lane-following-v1" } }, map, arrivals,
    closures: input.cases[name].map(i => ({ lane_id: obstruction(i), tick: tick(input.report_s), until_tick: tick(input.reopen_s) })),
  };
}

/**
 * One Junction run of a case. v0.9 T23: `closedLoop` is merged into the scene's closed_loop and `makeWorld(scene)` (default: the JS CorridorWorld) may return another
 * world with reset() and step() (research/v09/core-world.mjs: the C++ core CLI); `backend` names it. Absent options: unchanged.
 */
export async function simulate(input, name, policy, { closedLoop, makeWorld = () => new CorridorWorld(), backend } = {}) {
  const scene = seattleScene(input, name, policy);
  if (closedLoop) scene.manifest.closed_loop = { ...scene.manifest.closed_loop, ...closedLoop };
  const g = input.geometry;
  const bindings = NAMES.map((id, index) => ({ id, lanes: Array.from({ length: 3 + index }, (_, i) => ({
    id: String(i), lane_id: `${index ? "tail" : "approach"}-${i}`,
    line_m: [[g[id], y(i) - WIDTH / 2, 0], [g[id], y(i) + WIDTH / 2, 0]], direction_xy: [1, 0],
  })) }));
  const vd = createSimVdObserver(scene, bindings);
  const world = await makeWorld(scene);
  const minutes = Array.from({ length: input.duration_s / 60 }, () => ({ peak_stopped: 0, peak_pending: 0,
    occupied: { upstream: Array(3).fill(0), downstream: Array(4).fill(0) } }));
  const flags = { upstream: [false, false, false], downstream: [false, false, false, false] };
  let requested = 0, completed = 0, changes = 0;
  let observation = world.reset(scene);
  vd.step(observation);
  for (let tick = 1; tick <= scene.manifest.duration_ticks; tick++) {
    const minute = minutes[Math.floor((tick - 1) * STEP_NS / 60e9)];
    for (const name of NAMES) flags[name].fill(false);
    for (const agent of observation.agents) {
      const [x, lateral] = agent.position_m;
      const lane = Math.round(lateral / WIDTH + 2);
      const half = agent.length_m / 2;
      for (const name of NAMES) {
        if (lane >= 0 && lane < flags[name].length && x + half > g[name] && x - half < g[name] + g.loop_length) flags[name][lane] = true;
      }
    }
    for (const name of NAMES) flags[name].forEach((active, lane) => { if (active) minute.occupied[name][lane]++; });
    const result = world.step();
    observation = result.observation;
    vd.step(observation);
    for (const event of result.events) {
      if (event.type === "arrival_requested") requested++;
      if (event.type === "despawn" && event.reason === "route_completed") completed++;
      if (event.type === "lane_change_end") changes++;
    }
    const pending = Object.values(observation.pending).reduce((sum, value) => sum + value, 0);
    requireValid(requested === completed + pending + observation.agents.length, `Junction demand mismatch at tick ${tick}`);
    minute.peak_pending = Math.max(minute.peak_pending, pending);
    minute.peak_stopped = Math.max(minute.peak_stopped,
      observation.agents.filter(agent => agent.lane_id?.startsWith("approach-") && Math.abs(agent.velocity_mps[0]) < 0.1).length);
  }
  world.close?.();
  return { backend: backend ?? (nativeCore ? "junction-cpp" : "junction-js"), variant: name, demand_sha256: input.demand_sha256,
    accounting: { requested, completed, active: observation.agents.length, pending: requested - completed - observation.agents.length,
      lane_changes: changes },
    gap_policy: policy === undefined ? "default" : "relative-braking-v1",
    ...(policy === "progress" && { commitment_policy: "progress-v1" }),
    ...(policy === "compact" && { commitment_policy: "compact-keep-clear-v1" }),
    minutes: vd.result().map(({ detectors }, index) => {
      const { occupied, ...queues } = minutes[index];
      return { ...queues, detectors: Object.fromEntries(detectors.map(({ id, lanes }) => [id, lanes.map(({ volume }) => volume)])),
        occupancy_pct: Object.fromEntries(NAMES.map(name => [name, occupied[name].map(ticks => ticks * 100 * STEP_S / 60)])) };
    }),
  };
}

if (import.meta.main) {
  const [mode, path, variant, policy] = process.argv.slice(2);
  requireValid(mode === "demand" || (mode === "simulate" && Object.hasOwn(CASES, variant) && (policy === undefined || ["relative", "compact", "progress"].includes(policy))),
    "Usage: node engine-field-seattle-trial.mjs demand MATCHED.json | simulate DEMAND.json open|one|two [relative|compact|progress]");
  const data = JSON.parse(await readFile(path, "utf8"));
  console.log(JSON.stringify(mode === "demand" ? compile(data) : await simulate(data, variant, policy), null, 2));
}
