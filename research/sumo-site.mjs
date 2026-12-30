import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { createTrips, tripsXml, VEHICLE_TYPES } from "../cosim/demand.mjs";
import { allowsVehicleClass, buildSumoNetwork, edgeWayId } from "../cosim/sumo-net.mjs";
import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { isRecord, requireValid, validateMap } from "./road-map.mjs";
import { readJson } from "./scene-input.mjs";
import { offsetSiteRoad } from "./site-geometry.mjs";
import { coverageFor } from "./site-osm.mjs";
import { selectSite } from "./site-selection.mjs";
import { createSiteTunnelShelter } from "./site-tunnel-weather.mjs";
import { compileNativeReplayEnvironment, writeLibsumoTraceReplay } from "./sumo-native-replay.mjs";

const exec = promisify(execFile);
const STEP_NS = 100_000_000;
const sha256 = content => createHash("sha256").update(content).digest("hex");
const withoutComments = xml => xml.replace(/<!--[^]*?-->/g, "");
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const pointsOf = lane => {
  const line = [];
  for (const [x, y, z = 0] of lane.shape) {
    const point = [x, y, z];
    if (!line.length || distance(line.at(-1), point) > 1e-8) line.push(point);
  }
  return line;
};
const lengthOf = line => line.slice(1).reduce((sum, point, i) => sum + distance(line[i], point), 0);
const vehicleTypes = lane => Object.entries(VEHICLE_TYPES).filter(([, { vClass }]) => allowsVehicleClass(lane, vClass)).map(([type]) => type);
const stateOf = new Map([["G", "green"], ["g", "permissive_green"], ["r", "red"], ["u", "red_yellow"], ["y", "yellow"], ["o", "flashing_yellow"], ["O", "off"]]);

export function exportSumoReplayMap(net, tagsByWay, coordinate_frame) {
  const lanes = new Map(), locations = new Map();
  for (const lane of net.lanes.values()) {
    const allowed_types = vehicleTypes(lane);
    if (net.edges.get(lane.edge).function !== "normal" || !allowed_types.length) continue;
    const centerline_m = pointsOf(lane);
    const source_way_id = edgeWayId(lane.edge);
    const tags = tagsByWay.get(source_way_id) ?? {};
    const structure = tags.tunnel && tags.tunnel !== "no" ? "tunnel" : tags.bridge && tags.bridge !== "no" ? "bridge" : undefined;
    const road_class = structure ?? (/^(motorway|trunk)(_|$)/.test(tags.highway) ? "highway" : "road");
    const layer = Number(tags.layer ?? 0);
    lanes.set(lane.id, { id: lane.id, allowed_types, centerline_m, successors: [], width_m: lane.width,
      speed_limit_mps: lane.speed, source_way_id, road_class, ...(structure && { structure }), ...(Number.isFinite(layer) && { layer }),
      ...(tags.name && { name: tags.name }) });
    locations.set(lane.id, { lane_id: lane.id, start_m: 0, station_scale: lengthOf(centerline_m) / lane.length });
  }
  const movements = [], lines = new Map(), groups = new Map();
  const internalExits = new Map(net.connections.filter(row => row.from.startsWith(":"))
    .map(row => [`${row.from}_${row.fromLane}>${row.to}_${row.toLane}`, row]));
  for (const row of net.connections) {
    const from = lanes.get(`${row.from}_${row.fromLane}`), to = lanes.get(`${row.to}_${row.toLane}`);
    if (!from || !to || !from.allowed_types.some(type => to.allowed_types.includes(type))) continue;
    if (!from.successors.includes(to.id)) from.successors.push(to.id);
    const id = `sumo:${from.id}>${to.id}${row.via ? `:${row.via}` : ""}`;
    const path = [from.centerline_m.at(-1)];
    for (let via = row.via; via;) {
      requireValid(!locations.has(via) && net.lanes.get(via)?.internal, `Invalid or shared SUMO internal lane: ${via}`);
      const lane = net.lanes.get(via);
      const shape = pointsOf(lane);
      const start_m = lengthOf(path) + distance(path.at(-1), shape[0]);
      locations.set(via, { movement_id: id, start_m, station_scale: lengthOf(shape) / lane.length });
      for (const point of shape) if (distance(path.at(-1), point) > 1e-8) path.push(point);
      const exit = internalExits.get(`${via}>${to.id}`);
      requireValid(exit, `SUMO connector does not reach its declared outgoing lane: ${via} > ${to.id}`);
      via = exit.via;
    }
    if (distance(path.at(-1), to.centerline_m[0]) > 1e-8) path.push(to.centerline_m[0]);
    if (path.length > 1) movements.push({ id, incoming_lane_id: from.id, outgoing_lane_id: to.id, path_m: path,
      sumo_turn: row.dir ?? null, sumo_right_of_way: row.state ?? null });
    if (!row.tl) continue;
    const tl = net.tls.get(row.tl);
    requireValid(tl?.phases.length && Number.isSafeInteger(row.linkIndex) && row.linkIndex >= 0 &&
      tl.phases.every(phase => row.linkIndex < phase.state.length), `Invalid SUMO signal definition: ${row.tl}`);
    const groupId = `sumo-tls:${row.tl}:${row.linkIndex}`;
    if (!groups.has(groupId)) groups.set(groupId, { id: groupId, sumo_tls_id: row.tl, sumo_link_index: row.linkIndex,
      movement_ids: [], stop_line_ids: [] });
    const group = groups.get(groupId);
    if (path.length > 1) group.movement_ids.push(id);
    if (!lines.has(from.id)) {
      const a = from.centerline_m.at(-2), b = from.centerline_m.at(-1);
      const dx = b[0] - a[0], dy = b[1] - a[1], factor = from.width_m / (2 * Math.hypot(dx, dy));
      lines.set(from.id, { id: `sumo-stop:${from.id}`, lane_id: from.id,
        line_m: [[b[0] - dy * factor, b[1] + dx * factor, b[2]], [b[0] + dy * factor, b[1] - dx * factor, b[2]]] });
    }
    const stop = lines.get(from.id).id;
    if (!group.stop_line_ids.includes(stop)) group.stop_line_ids.push(stop);
  }
  const map = { topology_version: "connected-3d-v1", coordinate_frame, lanes: [...lanes.values()], movements,
    stop_lines: [...lines.values()], signal_groups: [...groups.values()] };
  validateMap(map);
  function signalSnapshot({ tls_by_id, tick }) {
    requireValid(tls_by_id && [...net.tls].every(([id, program]) =>
      typeof tls_by_id[id] === "string" && tls_by_id[id].length === program.phases[0]?.state.length),
    `Native SUMO signal states do not match the compiled network at tick ${tick}`);
    return Object.fromEntries(map.signal_groups.map(({ id, sumo_tls_id, sumo_link_index }) => {
      const mode = tls_by_id[sumo_tls_id][sumo_link_index];
      return [id, { state: stateOf.get(mode) ?? "unknown", source: "libsumo", sumo_state: mode }];
    }));
  }
  return { map, locations, signalSnapshot };
}

export function createSumoSiteWeather(map, weather, clearanceM, durationTicks) {
  if (clearanceM === undefined) return { weather };
  requireValid(weather === undefined || (isRecord(weather) && (weather.volumes === undefined || Array.isArray(weather.volumes))),
    "Expected a weather configuration with optional local volumes");
  const tunnels = new Map(map.lanes.filter(lane => lane.structure === "tunnel").map(lane => [lane.id, lane]));
  function section(id, source_way_id, points, width) {
    requireValid(points.length >= 2 && points.slice(1).every((point, i) =>
      Math.hypot(point[0] - points[i][0], point[1] - points[i][1]) > 1e-8), `Invalid horizontal SUMO tunnel geometry: ${id}`);
    const options = { preserveVertices: true };
    return { id, source_way_id, right_edge_m: offsetSiteRoad(points, -width / 2, options),
      left_edge_m: offsetSiteRoad(points, width / 2, options) };
  }
  const sections = [...tunnels.values()].map(lane => section(lane.id, lane.source_way_id, lane.centerline_m, lane.width_m));
  for (const movement of map.movements) {
    const incoming = tunnels.get(movement.incoming_lane_id), outgoing = tunnels.get(movement.outgoing_lane_id);
    if (incoming && outgoing) sections.push(section(movement.id, incoming.source_way_id,
      movement.path_m, Math.min(incoming.width_m, outgoing.width_m)));
  }
  const { volumes, metadata } = createSiteTunnelShelter(sections, clearanceM, durationTicks + 1);
  return { weather: { ...weather, volumes: [...(weather?.volumes ?? []), ...volumes] },
    shelter: { ...metadata, geometry_source: "compiled-sumo-tunnel-lanes-and-internal-connectors" } };
}

function sumoStats(xml) {
  const element = (name) => Object.fromEntries([...(xml.match(new RegExp(`<${name}\\b([^>]*)/>`))?.[1] ?? "")
    .matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, Number(value)]));
  const vehicles = element("vehicles"), safety = element("safety"), teleports = element("teleports");
  return { requested: vehicles.loaded, departed: vehicles.inserted, active: vehicles.running, waiting: vehicles.waiting,
    arrived: vehicles.inserted - vehicles.running, collisions: safety.collisions, teleports: teleports.total };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    native: { type: "string" }, osm: { type: "string" }, out: { type: "string" }, netconvert: { type: "string" },
    "half-m": { type: "string", default: "150" }, "per-hour": { type: "string", default: "300" },
    "demand-seconds": { type: "string", default: "120" }, "duration-seconds": { type: "string", default: "600" },
    "motorcycle-share": { type: "string", default: "0.35" }, "left-hand": { type: "boolean" },
    "sample-stride": { type: "string" }, weather: { type: "string" }, "tunnel-clearance": { type: "string" },
    "range-sensors": { type: "string" }, "driver-visibility": { type: "string" },
  } });
  requireValid(positionals.length === 1 && values.native && values.osm && values.out,
    "Expected a coordinate or pin and --osm SNAPSHOT --native EXECUTABLE --out NEW_DIRECTORY");
  const { area } = selectSite(positionals[0], Number(values["half-m"]));
  const per_hour = Number(values["per-hour"]), duration_s = Number(values["demand-seconds"]);
  const duration_ticks = Number(values["duration-seconds"]) * 10;
  const stride = Number(values["sample-stride"] ?? (values["range-sensors"] || values["driver-visibility"] ? 1 : 10));
  const motorcycle_share = Number(values["motorcycle-share"]), leftHand = !!values["left-hand"];
  requireValid(Number.isFinite(per_hour) && per_hour > 0 && Number.isFinite(duration_s) && duration_s > 0 &&
    Number.isSafeInteger(duration_ticks) && Number.isSafeInteger(duration_ticks * STEP_NS) && duration_ticks > duration_s * 10 &&
    Number.isSafeInteger(stride) && Number.isSafeInteger(stride * STEP_NS) && stride > 0 && motorcycle_share >= 0 && motorcycle_share <= 1,
  "Expected positive demand and stride, a valid motorcycle share, a safe nanosecond clock, and time to drain after demand ends");
  const snapshotPath = resolve(values.osm), folder = resolve(values.out);
  const snapshot = JSON.parse(await readFile(snapshotPath, "utf8"));
  const coverage = coverageFor(snapshot.bounds, area, createWgs84EnuProjector(area.origin));
  requireValid(coverage !== "partial", "The declared OSM snapshot bounds do not cover the selected area");
  const tagsByWay = new Map(snapshot.elements.filter(row => row.type === "way").map(row => [row.id, row.tags ?? {}]));
  const command = process.platform === "win32" ? "netconvert.exe" : "netconvert";
  const netconvert = values.netconvert ? resolve(values.netconvert) :
    process.env.SUMO_HOME ? join(process.env.SUMO_HOME, "bin", command) : command;
  await mkdir(folder);
  const layer_height_m = 6, seed = 42;
  const result = await buildSumoNetwork({ netconvert, snapshotPath, origin: area.origin, directory: folder,
    profile: "node", nativeSite: { layerHeightM: layer_height_m, leftHand } });
  requireValid(result.netconvert.version.startsWith("Eclipse SUMO netconvert 1.28.0"), "Expected netconvert 1.28.0");
  const coordinate_frame = { axes: "ENU", origin: area.origin };
  const { map, locations, signalSnapshot } = exportSumoReplayMap(result.network, tagsByWay, coordinate_frame);
  const optionalJson = path => path === undefined ? undefined : readJson(path);
  const [weatherInput, range_sensors, driver_visibility] = await Promise.all([
    optionalJson(values.weather), optionalJson(values["range-sensors"]), optionalJson(values["driver-visibility"]),
  ]);
  const clearanceM = values["tunnel-clearance"] === undefined ? undefined : Number(values["tunnel-clearance"]);
  const { weather, shelter } = createSumoSiteWeather(map, weatherInput, clearanceM, duration_ticks);
  const observationConfigs = { weather, range_sensors, driver_visibility };
  const observeEnvironment = compileNativeReplayEnvironment(observationConfigs, stride, duration_ticks);
  const configRows = Object.entries(observationConfigs).filter(([, data]) => data !== undefined);
  const environment = configRows.length ? { mode: "observation", sample_interval_ns: stride * STEP_NS,
    configuration_sha256: sha256(JSON.stringify(observationConfigs)),
    sidecars: Object.fromEntries(configRows.map(([key]) => [key, `${key}.json`])), ...(shelter && { tunnel_weather: shelter }) } : undefined;
  await Promise.all(configRows.map(([key, data]) => writeFile(join(folder, environment.sidecars[key]), JSON.stringify(data, null, 2) + "\n")));
  const demand = createTrips(result.network, { half: area.half_size_m, seed, per_hour, duration_s, motorcycle_share, explicitPaths: true });
  requireValid(demand.trips.length > 0, "Requested settings generated an empty demand");
  const routes = tripsXml(demand.trips);
  await writeFile(join(folder, "trips.rou.xml"), routes);
  const source = { provider: "OpenStreetMap", license: "ODbL-1.0", attribution: "© OpenStreetMap contributors",
    attribution_url: "https://www.openstreetmap.org/copyright", snapshot_sha256: result.osm.snapshot_sha256,
    bounds: snapshot.bounds ?? null };
  const networkSha = sha256(withoutComments(await readFile(result.net.path, "utf8")).trim());
  const demandSha = sha256(routes);
  const identity = [area, networkSha, demandSha, duration_ticks];
  if (environment) identity.push(environment.configuration_sha256, stride);
  const manifest = { schema_version: "0.1", scenario_id: `sumo-site-${sha256(JSON.stringify(identity)).slice(0, 16)}`,
    site_id: "sumo-osm-site", coordinate_frame, step_ns: STEP_NS, duration_ticks, closed_loop: { model: "sumo-osm-site-v1" },
    source, generation: { selection: area, layer_height_m, elevation: "osm-ele-and-inferred-layer", demand: "synthetic-through-area",
      signals: "netconvert-inferred", left_hand: leftHand, seed, network_sha256: networkSha, demand_sha256: demandSha,
      ...(environment && { environment }) } };
  const options = ["-n", "network.net.xml", "-r", "trips.rou.xml", "--begin", "0", "--end", String(duration_ticks / 10),
    "--step-length", "0.1", "--seed", String(seed), "--xml-validation", "never", "--time-to-teleport", "-1",
    "--max-depart-delay", "-1", "--no-step-log", "--collision.action", "warn", "--collision.check-junctions", "--collision.mingap-factor", "0",
    "--statistic-output", "statistics.xml", "--vehroute-output", "vehicle-routes.xml", "--vehroute-output.exit-times",
    "--vehroute-output.write-unfinished", "--vehroute-output.sorted"];
  const log = await exec(resolve(values.native), [String(duration_ticks), String(stride), "native-steps.jsonl", "*", "--", ...options],
    { cwd: folder, windowsHide: true, maxBuffer: 8 << 20 });
  await writeFile(join(folder, "libsumo.log"), log.stdout + log.stderr);
  const totals = sumoStats(withoutComments(await readFile(join(folder, "statistics.xml"), "utf8")));
  requireValid(totals.requested === demand.trips.length && totals.teleports === 0 && totals.departed + totals.waiting === totals.requested,
    "SUMO trip counts or teleports do not reconcile");
  const vehicles = new Map(demand.trips.map(request => [request.id, { request }]));
  const playback = await writeLibsumoTraceReplay({ scenario: { map, manifest, ...observationConfigs }, folder, stride,
    vehicles, locations, signalSnapshot, totals, observeEnvironment });
  const report = { scenario_id: manifest.scenario_id, source, network_sha256: networkSha, demand_sha256: demandSha,
    lanes: map.lanes.length, movements: map.movements.length, controlled_links: map.signal_groups.length, traffic_lights: result.network.tls.size,
    structures: Object.fromEntries([...Map.groupBy(map.lanes.filter(lane => lane.structure), lane => lane.structure)]
      .map(([kind, group]) => [kind, group.length])),
    demand: { per_hour, duration_s, motorcycle_share, od_pairs: demand.pairs },
    ...totals, ...(environment && { environment }), playback, netconvert_warnings: result.netconvert.warnings };
  await writeFile(join(folder, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}
