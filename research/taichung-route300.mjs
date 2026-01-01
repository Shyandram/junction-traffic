import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { footprint, footprintsOverlap } from "./planar-footprints.mjs";
import { requireValid } from "./road-map.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";
import { clipSiteRoad } from "./site-geometry.mjs";
import { selectSite } from "./site-selection.mjs";

const SITE = "24.15635,120.6610";
const HALF_SIZE_M = 245;
const HERE = new URL("./fixtures/place-taichung-route300/", import.meta.url);
const ROUTE = "300";
const TIME_STEP_NS = 100_000_000;
const HZ = 10;
const START = 8 * 3600;
const END = 9 * 3600;
const SERVICE_EPOCH = START - 60;
const DURATION = (END - SERVICE_EPOCH + 180) * HZ;
const DWELL_TICKS = 14 * HZ;
const HALF_BUS_M = 6;
const SIGNAL_HALF_LENGTH_M = 7;
const VARIANTS = ["green", "timed", "timed-shifted"];
const MERGE_CASES = ["junction", "early", "temporary-marking"];
const MERGE_SOURCE = "eastbound-fast3-0";
const MERGE_TARGET = "eastbound-fast2-0";
const MERGE_ZONE = "eastbound-fast3-to-fast2";
const DIRECTIONS = [
  { id: "eastbound", city: "去", schedule: "去程", sign: 1, signals: [3504352687, 1019448873],
    ways: [866571273, 1050627229, 866571274, 896085360, 364269703] },
  { id: "westbound", city: "返", schedule: "回程", sign: -1, signals: [1019448878, 2222553856],
    ways: [918046847, 918046861, 1308482338, 866571272, 896085365, 866571271] },
];
const PLATFORM_NAMES = ["忠明國小(專用道)", "科博館(專用道)"];
const PLATFORM_NODES = [3053446403, 3053446404, 3053540954, 3053540955];

function scheduleSeconds(value) {
  if (value === undefined || value === null) return null;
  requireValid(typeof value === "string", "Expected timetable cells as text");
  if (/^[\s-]*$/.test(value)) return null;
  const fields = /^(\d\d):([0-5]\d):([0-5]\d)$/.exec(value.trim());
  requireValid(fields && Number(fields[1]) <= 47, `Invalid timetable time: ${value}`);
  return Number(fields[1]) * 3600 + Number(fields[2]) * 60 + Number(fields[3]);
}

function timetableCells(row) {
  const cells = new Map();
  const seen = new Set();
  for (const [key, value] of Object.entries(row)) {
    const fields = /^核定班表([1-9]\d*)(?:_時刻)?$/.exec(key);
    if (!fields) continue;
    const id = Number(fields[1]);
    requireValid(Number.isSafeInteger(id) && !seen.has(id), `Duplicate or invalid timetable run number: ${id}`);
    seen.add(id);
    const time = scheduleSeconds(value);
    if (time !== null) cells.set(id, time);
  }
  return cells;
}

export function pairRoute300Timetable(city, timetable) {
  return DIRECTIONS.map(direction => {
    const rows = city.filter(row => row["路線名稱"] === ROUTE && row["去返程"] === direction.city &&
      PLATFORM_NAMES.includes(row["站點名稱"])).toSorted((a, b) => Number(a["站序"]) - Number(b["站序"]));
    requireValid(rows.length === 2 && new Set(rows.map(row => row["站點名稱"])).size === 2,
      `Expected two unique municipal platforms for ${direction.id}`);
    const paired = rows.map(row => {
      const name = row["站點名稱"];
      const match = timetable.filter(item => item["路線"] === ROUTE && item["方向"] === direction.schedule && item["站點"] === name);
      requireValid(match.length === 1, `Ambiguous timetable station for ${direction.id}: ${name}`);
      const citySequence = Number(row["站序"]), timetableSequence = Number(match[0]["站序"]);
      requireValid(Number.isSafeInteger(citySequence) && citySequence > 0 && Number.isSafeInteger(timetableSequence) && timetableSequence > 0,
        `Invalid station order for ${name}`);
      return { stop: { id: `${direction.id}-${row["站點編號"]}`, name, citySequence, timetableSequence,
        lat: Number(row["緯度"]), lon: Number(row["經度"]) }, times: timetableCells(match[0]) };
    });
    const [first, last] = paired;
    requireValid(first.stop.citySequence < last.stop.citySequence && first.stop.timetableSequence < last.stop.timetableSequence,
      `Inconsistent station order for ${direction.id}`);
    const journeys = [];
    for (const [run, starts] of first.times) {
      if (starts < START || starts >= END) continue;
      const ends = last.times.get(run);
      requireValid(ends > starts, `Missing or non-increasing matched time for ${direction.id} run ${run}`);
      journeys.push({ id: `bus-${direction.id}-${run}`, run, starts, ends, scheduledSegmentSeconds: ends - starts });
    }
    requireValid(journeys.length > 0, `No matched 08:00 service hours for ${direction.id}`);
    journeys.sort((a, b) => a.starts - b.starts || a.run - b.run);
    return { id: direction.id, stops: paired.map(row => row.stop), journeys };
  });
}

function carriagewayAxis(osm, area) {
  const project = createWgs84EnuProjector(area.origin);
  const nodes = new Map(osm.elements.filter(row => row.type === "node").map(row => [row.id, row]));
  const ways = new Map(osm.elements.filter(row => row.type === "way").map(row => [row.id, row]));
  const chains = DIRECTIONS.map(({ ways: ids }) => {
    const chain = [];
    for (const id of ids) {
      const way = ways.get(id);
      requireValid(way?.tags?.oneway === "yes" && (!chain.length || chain.at(-1) === way.nodes[0]),
        `Unavailable or disconnected OSM carriageway way ${id}`);
      chain.push(...way.nodes.slice(chain.length ? 1 : 0));
    }
    return chain.map(id => project(nodes.get(id)));
  });
  const [start, end] = [chains[0][0], chains[0].at(-1)];
  const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
  const dx = (end[0] - start[0]) / length, dy = (end[1] - start[1]) / length;
  const uv = ([x, y]) => [x * dx + y * dy, -x * dy + y * dx];
  const xy = (u, v) => [u * dx - v * dy, u * dy + v * dx, 0];
  const roads = [chains[0].map(uv), chains[1].toReversed().map(uv)];
  for (const road of roads) requireValid(road.slice(1).every((point, i) => point[0] > road[i][0]),
    "OSM roadway direction bends back through its longitudinal reference");
  const startU = Math.max(...roads.map(road => road[0][0]));
  const endU = Math.min(...roads.map(road => road.at(-1)[0]));
  function interpolate(road, u) {
    const right = road.findIndex((point, i) => i > 0 && point[0] >= u);
    requireValid(right > 0, "OSM roadway is outside the shared longitudinal coverage");
    const [a, b] = [road[right - 1], road[right]];
    return a[1] + (b[1] - a[1]) * (u - a[0]) / (b[0] - a[0]);
  }
  const stationU = [...new Set([startU, endU, ...roads.flatMap(road => road.map(point => point[0]))
    .filter(u => u > startU && u < endU)])].sort((a, b) => a - b);
  const centerV = u => (interpolate(roads[0], u) + interpolate(roads[1], u)) / 2;
  const clipped = clipSiteRoad(stationU.map(u => ({ point: xy(u, centerV(u)) })), area.half_size_m);
  requireValid(clipped.length === 1, "Selection must intersect one continuous Taiwan Boulevard section");
  const limits = [uv(clipped[0][0].point)[0], uv(clipped[0].at(-1).point)[0]];
  const line = (from, to, offset) => {
    const [low, high] = [Math.min(from, to), Math.max(from, to)];
    const stations = [low, ...stationU.filter(u => low < u && u < high), high];
    if (from > to) stations.reverse();
    return stations.map(u => xy(u, centerV(u) + offset));
  };
  return { project, nodes, uv, limits, line };
}

function crossSection(west) {
  const fastCount = west ? 3 : 2;
  const fastWidth = (west ? 9.4 : 6.65) / fastCount;
  const mixedWidth = west ? 4 : 3.75;
  let offset = west ? 2 : 1.5;
  const lane = (id, width, types) => {
    const row = { id, width, types, offset: offset + width / 2 };
    offset += width;
    return row;
  };
  return [
    ...Array.from({ length: fastCount }, (_, i) => lane(`fast${i + 1}`, fastWidth, ["car"])),
    lane("bus", 3.35, ["bus"]),
    lane("mixed1", mixedWidth, ["car", "motorcycle"]), lane("mixed2", mixedWidth, ["car", "motorcycle"]),
  ];
}

function pointOnLane(line, point) {
  let closest = { distance: Infinity }, s = 0;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const span = Math.hypot(dx, dy);
    if (!(span > 0)) continue;
    const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / span ** 2));
    const distance = Math.hypot(point[0] - a[0] - t * dx, point[1] - a[1] - t * dy);
    if (distance < closest.distance) closest = { distance, center: s + t * span };
    s += span;
  }
  return { ...closest, length: s };
}

function signalRows(id, variant, junction) {
  const row = (tick, until_tick, state) => ({ signal_group_id: id, tick, until_tick, state, source: "assumed for offline comparison" });
  if (variant === "green") return [row(0, DURATION + 1, "green")];
  const result = [];
  const offset = variant === "timed-shifted" ? 400 : 0;
  for (let cycle = -(junction * 170 + offset); cycle < DURATION + 1; cycle += 800) {
    for (const [from, to, state] of [[0, 370, "red"], [370, 760, "green"], [760, 790, "yellow"], [790, 800, "red"]]) {
      const tick = Math.max(0, cycle + from), end = Math.min(DURATION + 1, cycle + to);
      if (tick < end) result.push(row(tick, end, state));
    }
  }
  return result;
}

function addLaneDropStudy(scenario, mergeCase) {
  requireValid(MERGE_CASES.includes(mergeCase), "Expected junction, early or temporary-marking");
  const { map, manifest, arrivals } = scenario;
  const source = map.lanes.find(lane => lane.id === MERGE_SOURCE);
  const target = map.lanes.find(lane => lane.id === MERGE_TARGET);
  const distanceToLine = [107, 23];
  const sourceRoute = compileRoutes(map)([source.id]);
  const sourceStations = distanceToLine.map(distance => sourceRoute.length - distance);
  requireValid(sourceStations[0] >= 0,
    "Selection does not contain the lane-drop study window upstream of Zhongming South Road");
  const targetStations = sourceStations.map(station =>
    pointOnLane(target.centerline_m, poseAt(sourceRoute, station, 0).position_m).center);
  const probes = [1, 450, 850, 1250].map((tick, index) => ({
    id: `fast-drop-${index + 1}`, type: "car", tick, desired_mps: 10, entry_speed_mps: 10,
    start_lane_id: source.id, end_lane_id: "eastbound-fast2-2",
  }));
  arrivals.push(...probes);
  if (mergeCase !== "junction") {
    map.lane_change_zones = [{
      id: MERGE_ZONE, source_lane_id: source.id, target_lane_id: target.id,
      source_s_m: sourceStations, target_s_m: targetStations, allowed_types: ["car"],
      commitment_policy: "keep-clear-v1", source: "synthetic marking at the modeled eastbound lane drop",
    }];
  }
  if (mergeCase === "temporary-marking") {
    map.lane_change_restrictions = [{ id: "temporary-fast-drop-marking", zone_id: MERGE_ZONE,
      tick: 0, until_tick: 250, source: "synthetic temporary marking spanning the study window" }];
  }
  manifest.scenario_id += `-fast-lane-drop-${mergeCase}`;
  manifest.generation.lane_drop = { case: mergeCase, marking_source: "synthetic",
    source_lane_id: source.id, target_lane_id: target.id, window_upstream_of_stop_line_m: distanceToLine,
    probe_ids: probes.map(probe => probe.id) };
}

export function createRoute300Scene({ stops, timetable, osm, source }, area, variant, { mergeCase } = {}) {
  requireValid(VARIANTS.includes(variant), "Expected green, timed or timed-shifted");
  const axis = carriagewayAxis(osm, area);
  const sourceRoutes = pairRoute300Timetable(stops, timetable);
  const lanes = [], movements = [], stop_lines = [], signal_groups = [], transit_stops = [], signalIntervals = [], arrivals = [];
  const stations = [], journeys = [];
  for (const [i, direction] of DIRECTIONS.entries()) {
    const { id, sign } = direction;
    const [start, end] = sign === 1 ? axis.limits : axis.limits.toReversed();
    const junctions = direction.signals.map(node => {
      const feature = axis.nodes.get(node);
      requireValid(feature?.tags?.highway === "traffic_signals", `Missing source signal node ${node}`);
      return axis.uv(axis.project(feature))[0];
    });
    const intervals = [[start, junctions[0] - sign * SIGNAL_HALF_LENGTH_M],
      [junctions[0] + sign * SIGNAL_HALF_LENGTH_M, junctions[1] - sign * SIGNAL_HALF_LENGTH_M],
      [junctions[1] + sign * SIGNAL_HALF_LENGTH_M, end]];
    requireValid(intervals.every(([a, b]) => (b - a) * sign >= 24), `Selection does not include the two junction approaches for ${id}`);
    const local = intervals.map(([from, to], index) => {
      const west = sign === 1 ? index === 0 : index === 2;
      return new Map(crossSection(west).map(({ id: band, width, types, offset }) => {
        const lane = { id: `${id}-${band}-${index}`, road_class: "town", width_m: width, allowed_types: types, successors: [],
          centerline_m: axis.line(from, to, -sign * offset) };
        lanes.push(lane);
        return [band, lane];
      }));
    });
    for (const [index, sourceNode] of direction.signals.entries()) {
      const groupId = `phase-${id}-${index}`;
      const group = { id: groupId, source_node_id: sourceNode, movement_ids: [], stop_line_ids: [] };
      const joins = [];
      for (const [band, lane] of local[index]) {
        const next = local[index + 1].get(band) ?? local[index + 1].get("fast2");
        const a = lane.centerline_m.at(-1), b = next.centerline_m[0];
        const id = `join-${lane.id}`;
        lane.successors.push(next.id);
        joins.push({ id, incoming_lane_id: lane.id, outgoing_lane_id: next.id, path_m: [a, b], source_node_id: sourceNode });
        const dy = b[1] - a[1], dx = b[0] - a[0];
        const factor = lane.width_m / (2 * Math.hypot(dx, dy));
        const stopId = `line-${lane.id}`;
        stop_lines.push({ id: stopId, lane_id: lane.id,
          line_m: [[a[0] + dy * factor, a[1] - dx * factor, 0], [a[0] - dy * factor, a[1] + dx * factor, 0]] });
        group.movement_ids.push(id);
        group.stop_line_ids.push(stopId);
      }
      // Movements that converge on the same lane can receive green together but cannot overlap.
      for (const competitors of Map.groupBy(joins, move => move.outgoing_lane_id).values()) {
        if (competitors.length < 2) continue;
        for (const move of competitors) {
          move.conflict_movement_ids = competitors.filter(other => other !== move).map(other => other.id);
        }
      }
      movements.push(...joins);
      signal_groups.push(group);
      signalIntervals.push(...signalRows(groupId, variant, sign === 1 ? index : 1 - index));
    }
    const route = local.map(segment => segment.get("bus"));
    const reference = sourceRoutes[i];
    for (const stop of reference.stops) {
      const point = axis.project(stop);
      const nearest = route.map(lane => ({ lane, ...pointOnLane(lane.centerline_m, point) })).sort((a, b) => a.distance - b.distance)[0];
      requireValid(nearest.distance < 20 && nearest.center >= HALF_BUS_M && nearest.center <= nearest.length - HALF_BUS_M,
        `Municipal platform does not fit a modeled bus berth: ${stop.id}`);
      transit_stops.push({ id: stop.id, lane_id: nearest.lane.id, center_s_m: nearest.center, dwell_ticks: DWELL_TICKS });
      const osmDistance = PLATFORM_NODES.map(node => axis.nodes.get(node)).filter(row => row?.tags?.name === stop.name)
        .map(row => { const candidate = axis.project(row); return Math.hypot(candidate[0] - point[0], candidate[1] - point[1]); });
      stations.push({ ...stop, lane_id: nearest.lane.id, center_s_m: nearest.center, snap_distance_m: nearest.distance,
        closest_same_name_osm_platform_m: osmDistance.length ? Math.min(...osmDistance) : null });
    }
    for (const trip of reference.journeys) {
      arrivals.push({ id: trip.id, type: "bus", tick: (trip.starts - SERVICE_EPOCH - 20) * HZ, desired_mps: 11.11,
        start_lane_id: route[0].id, end_lane_id: route.at(-1).id,
        route_lane_ids: route.map(lane => lane.id), transit_stop_ids: reference.stops.map(stop => stop.id) });
      journeys.push({ ...trip, direction: id, first_station: reference.stops[0].id, last_station: reference.stops[1].id });
    }
    for (const [band, from] of local[0]) {
      if (band === "bus" || !local.at(-1).has(band)) continue;
      const to = local.at(-1).get(band);
      // Light probes share the same inlet clock in both control variants.
      const type = band.startsWith("mixed") ? "motorcycle" : "car";
      for (let probe = 0; probe < 12; probe++) arrivals.push({ id: `probe-${from.id}-${probe}`, type, desired_mps: 10,
        tick: 31 + probe * 2700 + from.id.length * 25 + (band.endsWith("2") ? 179 : 0), start_lane_id: from.id, end_lane_id: to.id });
    }
  }
  const coordinate_frame = { axes: "ENU", origin: area.origin };
  const siteKey = createHash("sha256").update(JSON.stringify([area, source?.subsets])).digest("hex").slice(0, 10);
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: `taichung-route300-${variant}-${siteKey}`, site_id: "taichung-zm-nmns",
      coordinate_frame, step_ns: TIME_STEP_NS, duration_ticks: DURATION, closed_loop: { model: "lane-following-v1" },
      source: { dataset: "Taichung city timetable example and municipal stop locations with OSM roadway axes", recording_id: "route-300-08:00" },
      generation: { selection: area, geometry: "approximate-roadway-axis-with-published-cross-section",
        service_epoch: "07:59:00", signal_case: variant, observed_signal_phases: false, assumed_platform_dwell_s: DWELL_TICKS / HZ,
        ...(source && { evidence: { osm: source.osm.url, stops: source.municipal_stops.dataset, timetable: source.municipal_schedule.dataset,
          design: source.cross_section.url, input_sha256: source.subsets } }) } },
    map: { topology_version: "connected-3d-v1", coordinate_frame, lanes, movements, stop_lines, signal_groups, transit_stops,
      attribution: "© OpenStreetMap contributors · ODbL 1.0 · Taichung City Government Open Data" },
    arrivals, signalIntervals,
  };
  if (mergeCase !== undefined) addLaneDropStudy(scenario, mergeCase);
  return { scenario, reference: { stations, journeys } };
}

export function compareRoute300({ scenario, reference }) {
  const world = new CorridorWorld();
  world.reset(scenario);
  const hash = createHash("sha256"), observed = new Map(), completed = new Set();
  const laneDrop = scenario.manifest.generation.lane_drop;
  const probes = new Map(laneDrop?.probe_ids.map(id => [id, {
    id, transfer_start: null, transfer_end: null, blocked: [], first_movement: null, first_pass_tick: null,
    completed_tick: null,
  }]));
  const audit = laneDrop && createCorridorFootprintAudit({
    trackLaneChanges: true, includeMovements: true, includeSameSection: true, captureWitnesses: true,
    sweptActor: agent => probes.has(agent.id),
  });
  let overlaps = 0, last;
  do {
    last = world.step();
    hash.update(JSON.stringify(last));
    if (audit) {
      const finishing = new Set(last.events.filter(event => event.type === "lane_change_end").map(event => event.agent_id));
      audit.step(last.observation.agents, finishing);
    } else {
      const bodies = last.observation.agents.map(footprint);
      if (bodies.some((a, i) => bodies.slice(i + 1).some(b => footprintsOverlap(a, b)))) overlaps++;
    }
    for (const event of last.events) {
      if (event.type === "transit_stop_arrive") {
        observed.set(`${event.agent_id}:${event.stop_id}`, event.tick);
      }
      if (event.type === "despawn" && event.reason === "route_completed") completed.add(event.agent_id);
      const probe = probes.get(event.agent_id);
      if (!probe) continue;
      if (event.type === "lane_change_start") probe.transfer_start = event;
      if (event.type === "lane_change_end") probe.transfer_end = event;
      if (event.type === "lane_change_blocked") probe.blocked.push(event);
      if (event.type === "signal_pass" && probe.first_pass_tick === null) {
        probe.first_movement = event.movement_id;
        probe.first_pass_tick = event.tick;
      }
      if (event.type === "despawn" && event.reason === "route_completed") probe.completed_tick = event.tick;
    }
  } while (!last.done);
  const journeys = reference.journeys.map(row => {
    const first = observed.get(`${row.id}:${row.first_station}`), last = observed.get(`${row.id}:${row.last_station}`);
    const model_seconds = first !== undefined && last !== undefined ? (last - first) / HZ : null;
    return { ...row, model_seconds, model_minus_timetable_s: model_seconds === null ? null :
      Math.round((model_seconds - row.scheduledSegmentSeconds) * HZ) / HZ };
  });
  const by_direction = DIRECTIONS.map(({ id }) => {
    const rows = journeys.filter(row => row.direction === id);
    const paired = rows.filter(row => row.model_seconds !== null);
    return { direction: id, requested: rows.length, paired: paired.length,
      timetable_s: [...new Set(rows.map(row => row.scheduledSegmentSeconds))],
      model_min_s: paired.length ? Math.min(...paired.map(row => row.model_seconds)) : null,
      model_max_s: paired.length ? Math.max(...paired.map(row => row.model_seconds)) : null };
  });
  const footprints = audit?.result();
  return { scenario: scenario.manifest.scenario_id, signal_case: scenario.manifest.generation.signal_case,
    requested_trips: scenario.arrivals.length, completed_trips: completed.size,
    matched_bus_segments: journeys.filter(row => row.model_seconds !== null).length,
    footprint_overlap_steps: footprints?.overlapping_frames ?? overlaps,
    by_direction, journeys, frame_sha256: hash.digest("hex"),
    ...(laneDrop && { lane_drop: { ...laneDrop, probes: [...probes.values()], footprints } }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { case: { type: "string" }, selection: { type: "string", default: SITE },
    export: { type: "string" }, "merge-case": { type: "string" } } });
  requireValid(!values.export || values.case, "An export needs an explicit --case");
  const source = await readFile(new URL("sources.json", HERE), "utf8").then(JSON.parse);
  const inputs = await Promise.all([["stops", "stops.json"], ["timetable", "timetable.json"], ["osm", "osm-axis.json"]]
    .map(async ([field, file]) => {
      const bytes = await readFile(new URL(file, HERE));
      requireValid(createHash("sha256").update(bytes).digest("hex") === source.subsets[file], `Fixture checksum mismatch: ${file}`);
      return [field, JSON.parse(bytes)];
    }));
  const data = Object.fromEntries(inputs);
  data.source = source;
  const { area } = selectSite(values.selection, HALF_SIZE_M);
  const results = (values.case ? [values.case] : VARIANTS).map(name =>
    createRoute300Scene(data, area, name, { mergeCase: values["merge-case"] }));
  if (values.export) await writeCorridorPackage(results[0].scenario, values.export);
  console.log(JSON.stringify({ stations: results[0].reference.stations, cases: results.map(compareRoute300) }, null, 2));
}
