import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";

const cases = ["mixed-offset", "dedicated-offset", "dedicated-aligned"];
const DURATION = 12_000;
const seconds = ticks => ticks / 10;
const segments = [[0, 148], [162, 310], [324, 535]];
const layout = [
  { id: "inside", y: 0, width: 3.5, types: ["car"] },
  { id: "outside", y: -3.5, width: 3.5, types: ["car", "motorcycle"] },
  { id: "mixed", y: -8, width: 3.5, types: ["car", "motorcycle", "bus"] },
  { id: "bus", y: 4.5, width: 3.5, types: ["bus"] },
];

export function createArterialTransitScene(variant) {
  requireValid(cases.includes(variant), "Expected mixed-offset, dedicated-offset or dedicated-aligned");
  const busRoute = variant === "mixed-offset" ? "mixed" : "bus";
  const lanes = [], movements = [], stop_lines = [], signal_groups = [], signalIntervals = [];
  for (const choice of layout) {
    const { id, y, width, types } = choice;
    for (const [index, [start, end]] of segments.entries()) {
      const laneId = `${id}-${index}`;
      const next = index + 1 < segments.length ? `${id}-${index + 1}` : null;
      lanes.push({ id: laneId, centerline_m: [[start, y, 0], [end, y, 0]], width_m: width, allowed_types: types,
        successors: next ? [next] : [] });
      if (!next) continue;
      const movementId = `through-${laneId}`;
      movements.push({ id: movementId, incoming_lane_id: laneId, outgoing_lane_id: next,
        path_m: [[end, y, 0], [segments[index + 1][0], y, 0]], allow_concurrent_followers: true });
      stop_lines.push({ id: `stop-${laneId}`, lane_id: laneId, line_m: [[end, y - width / 2, 0], [end, y + width / 2, 0]] });
      signal_groups.push({ id: `light-${laneId}`, movement_ids: [movementId], stop_line_ids: [`stop-${laneId}`] });
      const cycle = 700;
      const shift = index === 0 ? 0 : 180;
      for (let startTick = -shift; startTick < DURATION + 1; startTick += cycle) {
        for (const [from, to, state] of [[0, 300, "red"], [300, 580, "green"], [580, 610, "yellow"], [610, cycle, "red"]]) {
          const tick = Math.max(0, startTick + from);
          const until_tick = Math.min(DURATION + 1, startTick + to);
          if (tick < until_tick) signalIntervals.push({ signal_group_id: `light-${laneId}`, tick, until_tick, state, source: "synthetic" });
        }
      }
    }
  }
  const transit_stops = [0, 1].map(index => ({ id: `station-${index + 1}`, lane_id: `${busRoute}-${index}`,
    center_s_m: segments[index][1] - segments[index][0] - (variant === "dedicated-aligned" ? 6 : 20), dwell_ticks: 140 }));
  const arrivals = [];
  const demand = (lane, type, tick, index, desired_mps) => ({ id: `${type}-${lane}-${index}`, type, tick, desired_mps,
    start_lane_id: `${lane}-0`, end_lane_id: `${lane}-2` });
  for (let i = 0; i < 100; i++) arrivals.push(demand("inside", "car", 20 + i * 85, i, 12.5));
  for (let i = 0; i < 115; i++) arrivals.push(demand("outside", i % 3 === 0 ? "motorcycle" : "car", 24 + i * 73, i, 12));
  for (let i = 0; i < 145; i++) arrivals.push(demand("mixed", i % 3 === 0 ? "car" : "motorcycle", 26 + i * 58, i, 11));
  for (let i = 0; i < 16; i++) arrivals.push({ ...demand(busRoute, "bus", 12 + i * 530, i, 10),
    id: `service-bus-${i}`, transit_stop_ids: transit_stops.map(stop => stop.id) });
  return {
    manifest: { schema_version: "0.1", scenario_id: `arterial-transit-${variant}`, site_id: "synthetic-urban-arterial",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: DURATION,
      source: { dataset: "synthetic", recording_id: variant }, closed_loop: { model: "lane-following-v1" } },
    map: { topology_version: "connected-3d-v1", lanes, movements, stop_lines, signal_groups, transit_stops },
    arrivals, signalIntervals,
  };
}

export function measureArterialTransit(scenario) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const hash = createHash("sha256");
  const demands = new Map(scenario.arrivals.map(row => [row.id, row]));
  const completed = { bus: new Map(), mixed: new Map(), inside: new Map(), outside: new Map() };
  const byStop = new Map();
  let overlaps = 0, peakStopped = 0, peakPending = 0, busRedWaitTicks = 0, actualStationArrivals = 0, actualStationDepartures = 0;
  let minDwell = Infinity;
  for (let tick = 1; tick <= DURATION; tick++) {
    const frame = world.step();
    hash.update(JSON.stringify(frame));
    const { agents } = frame.observation;
    busRedWaitTicks += agents.filter(row => row.type === "bus" && row.wait_reason === "signal").length;
    peakStopped = Math.max(peakStopped, agents.filter(row => row.lane_id?.startsWith("mixed-") &&
      row.velocity_mps[0] === 0 && ["queue", "signal", "transit_stop"].includes(row.wait_reason)).length);
    peakPending = Math.max(peakPending, world.pendingAt("mixed-0"));
    const bodies = agents.map(footprint);
    if (bodies.some((a, i) => bodies.slice(i + 1).some(b => footprintsOverlap(a, b)))) overlaps++;
    for (const event of frame.events) {
      const key = `${event.agent_id}:${event.stop_id}`;
      if (event.type === "transit_stop_arrive") {
        actualStationArrivals++;
        byStop.set(key, event.tick);
      } else if (event.type === "transit_stop_depart") {
        actualStationDepartures++;
        minDwell = Math.min(minDwell, seconds(event.tick - byStop.get(key) - 1));
      } else if (event.type === "despawn" && event.reason === "route_completed") {
        const { type, tick: requestTick, start_lane_id } = demands.get(event.agent_id);
        completed[type === "bus" ? "bus" : start_lane_id.split("-")[0]].set(event.agent_id, tick - requestTick);
      }
    }
  }
  return { times: completed, report: { scenario: scenario.manifest.scenario_id, steps: DURATION, requested: demands.size,
    trips: Object.fromEntries(Object.entries(completed).map(([key, rows]) => [key, distribution([...rows.values()])])),
    station_arrivals: actualStationArrivals, station_departures: actualStationDepartures, minimum_dwell_s: minDwell,
    bus_red_wait_s: seconds(busRedWaitTicks), peak_stopped_on_mixed_lanes: peakStopped, peak_pending_at_mixed_entry: peakPending,
    footprints_overlap_steps: overlaps, frame_sha256: hash.digest("hex") } };
}

function distribution(ticks) {
  const ordered = ticks.toSorted((a, b) => a - b);
  const quantile = fraction => ordered.length ? seconds(ordered[Math.ceil(ordered.length * fraction) - 1]) : null;
  return { completed: ordered.length, median_s: quantile(0.5), p95_s: quantile(0.95) };
}

function compareTravel(from, to) {
  const differences = type => [...to.times[type]].flatMap(([id, ticks]) => from.times[type].has(id) ? [ticks - from.times[type].get(id)] : []);
  const summarize = values => {
    const { completed, ...time } = distribution(values);
    return { paired_n: completed, faster: values.filter(value => value < 0).length,
      unchanged: values.filter(value => value === 0).length, slower: values.filter(value => value > 0).length, ...time };
  };
  return { from: from.report.scenario, to: to.report.scenario,
    bus_delta_s: summarize(differences("bus")), mixed_delta_s: summarize(differences("mixed")) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { case: { type: "string" }, export: { type: "string" } } });
  requireValid(!values.export || values.case, "An export needs an explicit --case");
  const scenes = (values.case ? [values.case] : cases).map(createArterialTransitScene);
  if (values.export) await writeCorridorPackage(scenes[0], values.export);
  const studies = scenes.map(measureArterialTransit);
  const paired = studies.length > 1 ? [compareTravel(studies[0], studies[1]), compareTravel(studies[1], studies[2])] : [];
  console.log(JSON.stringify({ cases: studies.map(study => study.report), paired }, null, 2));
}
