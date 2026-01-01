import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { writeCorridorPackage } from "./corridor-package.mjs";
import { parseFreewayVdInventory } from "./freeway-vd.mjs";
import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { requireValid } from "./road-map.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "./site-scenario.mjs";

const fixture = new URL("./fixtures/wugu-vd/", import.meta.url);
const area = { origin: { lat: 25.069, lon: 121.439, elevation_m: 0 }, half_size_m: 1100 };
const dates = ["2026-05-06", "2026-05-13"];
const branchDetector = "VD-N1-N-33-O-SW-22-五股";
const stations = new Map([
  ["VD-N1-N-31.830-N-LOOP", 711843920], ["VD-N1-N-32.200-M-LOOP", 711843920], ["VD-N1-N-33.100-M-LOOP", 375973761],
  [branchDetector, 83824707], ["VD-N1-N-33-O-SN-1-五股", 331009228], ["VD-N1-N-33-O-SE-32-五股-平面", 375973766],
]);
const lead = 1429318053;
const outlet = 711843917;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function nearestWayPoint(point, line) {
  let nearest = { offset_m: Infinity }, station = 0;
  for (let i = 1; i < line.length; i++) {
    const [x, y] = line[i - 1];
    const dx = line[i][0] - x, dy = line[i][1] - y;
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    const fraction = Math.max(0, Math.min(1, ((point[0] - x) * dx + (point[1] - y) * dy) / length ** 2));
    const offset_m = Math.hypot(point[0] - x - fraction * dx, point[1] - y - fraction * dy);
    if (offset_m < nearest.offset_m) nearest = { offset_m, along_m: station + fraction * length,
      position: line[i - 1].map((value, axis) => value + fraction * (line[i][axis] - value)), direction: [dx / length, dy / length] };
    station += length;
  }
  requireValid(Number.isFinite(nearest.offset_m), "Degenerate detector way geometry");
  return nearest;
}

function previewDetector(map, point) {
  const lanes = map.lanes.filter(lane => lane.source_way_id === stations.get(branchDetector));
  return { id: "ramp-sw22-preview", lanes: lanes.map((lane, index) => {
    const { position: [x, y, z], direction: [dx, dy] } = nearestWayPoint(point, lane.centerline_m);
    const half = lane.width_m / 2;
    return { id: String(index), lane_id: lane.id, direction_xy: [dx, dy],
      line_m: [[x + half * dy, y - half * dx, z], [x - half * dy, y + half * dx, z]] };
  }) };
}

export async function loadWuguMapStudy(date, { lane = 0 } = {}) {
  requireValid(dates.includes(date) && Number.isSafeInteger(lane) && lane >= 0, "Expected a Wugu study date and nonnegative lane index");
  const at = `${date}T10:40:00Z`;
  const load = file => readFile(new URL(file, fixture));
  const [currentBytes, historyBytes, provenanceBytes, vdBytes] = await Promise.all([
    load("field-map-source/osm-current-2026-11-22.json"), load("field-map-source/osm-way-versions.json"),
    load("field-map-source/current-provenance.json"), load(`${date.replaceAll("-", "")}/VD.xml`),
  ]);
  const current = JSON.parse(currentBytes);
  const archive = JSON.parse(historyBytes);
  const provenance = JSON.parse(provenanceBytes);
  requireValid(sha256(currentBytes) === provenance.subset.sha256, "Wugu node source does not match provenance");
  const ways = archive.map(({ id, versions }) => {
    const selected = versions.find(row => row.date === at);
    requireValid(selected?.visible && selected.timestamp <= at, `Missing historical Wugu way ${id}`);
    return { type: "way", id, nodes: selected.nodes, tags: selected.tags, version: selected.version, timestamp: selected.timestamp };
  });
  const nodesById = new Map(current.elements.filter(row => row.type === "node").map(node => [node.id, node]));
  const nodes = [...new Set(ways.flatMap(way => way.nodes))].map(id => {
    const node = nodesById.get(id);
    requireValid(node?.timestamp && node.timestamp <= at, `No May geometry available for Wugu node ${id}`);
    const { lat, lon, version, timestamp } = node;
    return { type: "node", id, lat, lon, version, timestamp };
  });
  const wayById = new Map(ways.map(way => [way.id, way]));
  const from = wayById.get(lead), to = wayById.get(outlet);
  requireValid(lane < Number(from?.tags.lanes) && lane < Number(to?.tags.lanes), `No Wugu route for lane ${lane} on ${date}`);
  const laneId = way => `osm:${way}:0:0:forward:${lane}`;
  const snapshot = Buffer.from(JSON.stringify({ version: 0.6, elements: [...nodes, ...ways] }));
  const plan = planSiteScenario(snapshot, area, { endpoints: { start: laneId(lead), end: laneId(outlet) } });
  const attribution = { historical_reference_at: at, way_versions_sha256: sha256(historyBytes),
    node_source_sha256: sha256(currentBytes), coverage: "selected-ways" };
  Object.assign(plan.map.import_metadata.source, attribution);
  const scenario = createApproximateSiteScenario(plan, { seed: 42, trips: 6 });
  const project = createWgs84EnuProjector(area.origin);
  const vd = parseFreewayVdInventory(vdBytes.toString("utf8"));
  const positionOf = field => project({ lat: field.position_lat, lon: field.position_lon });
  const detectors = [...stations].map(([id, wayId]) => {
    const field = vd.find(row => row.id === id);
    const way = wayById.get(wayId);
    requireValid(field?.road_direction === "N" && Number.isFinite(field.position_lat) && Number.isFinite(field.position_lon),
      `Missing Wugu detector coordinate ${id}`);
    const { offset_m, along_m } = nearestWayPoint(positionOf(field), way.nodes.map(nodeId => project(nodesById.get(nodeId))));
    return { id, field_link_id: field.link_id, inventory_lanes: field.lane_count, way_id: wayId,
      osm_way_version: way.version, osm_lanes: Number(way.tags.lanes), offset_m, way_station_m: along_m, binding: "horizontal-candidate" };
  });
  const preview_detectors = [previewDetector(scenario.map, positionOf(vd.find(row => row.id === branchDetector)))];
  scenario.map.import_metadata.preview_detectors = preview_detectors;
  const report = { date, historical_reference_at: at, lane_index: lane, source_nodes: nodes.length, source_ways: ways.length,
    route_way_ids: plan.route.source_way_ids, route_length_m: plan.route.length_m, detectors, preview_detectors, diagnostics: plan.diagnostics };
  return { report, scenario };
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: {
      lane: { type: "string", default: "0" }, export: { type: "string" },
    } });
    requireValid(positionals.length === 1 && /^\d+$/.test(values.lane),
      "Usage: node research/wugu-map-study.mjs 2026-05-06|2026-05-13 [--lane INDEX] [--export DIRECTORY]");
    const { report, scenario } = await loadWuguMapStudy(positionals[0], { lane: Number(values.lane) });
    const manifest = values.export && await writeCorridorPackage(scenario, values.export);
    console.log(JSON.stringify({ ...report, ...(manifest && { manifest }) }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
