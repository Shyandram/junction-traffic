import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { createLaneNetwork, requireValid } from "./road-map.mjs";
import { buildAnkengRamps } from "./ankeng-ramp-model.mjs";

const MAINLINE = "VD-N3-S-31.470-N-LOOP";
const INLET = "VD-N3-S-32.190-M-LOOP";
const OUTLET = "VD-N3-S-32.990-M-LOOP";
const PORTAL_MILEAGE = 32585;
const WIDTH_M = 3.5;
const TAPER_M = 14;
const HOLD_M = 15;

const mix = (start, end, fraction) => start + (end - start) * fraction;

export function parseAnkengMileMarkers(csv) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  requireValid(header === "chainage_m,longitude,latitude,reference_elevation_m", "Expected the Ankeng mileage fixture header");
  return lines.map(line => {
    const fields = line.split(",");
    const [mile, lon, lat, elevation_m] = fields.map(Number);
    requireValid(fields.length === 4 && fields.every(field => field.trim() !== "") && [mile, lon, lat, elevation_m].every(Number.isFinite),
      "Invalid Ankeng mileage marker");
    return { mile, lon, lat, elevation_m };
  });
}

function roadAxis(points) {
  let end = 0;
  const segments = [];
  for (let at = 1; at < points.length; at++) {
    const [x, y] = points[at - 1];
    const dx = points[at][0] - x;
    const dy = points[at][1] - y;
    const length = Math.hypot(dx, dy);
    if (length < 1e-6) continue;
    segments.push({ start: end, x, y, dx, dy, length });
    end += length;
  }
  requireValid(segments.length > 0, "Expected Ankeng centerline segments");

  function point(s) {
    const segment = segments.find(row => s <= row.start + row.length) ?? segments.at(-1);
    const fraction = (s - segment.start) / segment.length;
    return [segment.x + segment.dx * fraction, segment.y + segment.dy * fraction];
  }

  function nearest([x, y]) {
    let selected = { offset_m: Infinity };
    for (const segment of segments) {
      const u = ((x - segment.x) * segment.dx + (y - segment.y) * segment.dy) / segment.length ** 2;
      const t = Math.max(0, Math.min(1, u));
      const offset_m = Math.hypot(x - segment.x - t * segment.dx, y - segment.y - t * segment.dy);
      if (offset_m < selected.offset_m) selected = { offset_m, along_m: segment.start + t * segment.length };
    }
    return selected;
  }

  return { end, points: segments.map(row => row.start), point, nearest };
}

function interpolate(rows, key, valueKey, coordinate) {
  const end = rows.findIndex(row => row[key] >= coordinate);
  requireValid(end >= 0 && coordinate >= rows[0][key], `Ankeng mileage does not cover ${coordinate}`);
  if (end === 0) return rows[0][valueKey];
  const left = rows[end - 1];
  const right = rows[end];
  return mix(left[valueKey], right[valueKey], (coordinate - left[key]) / (right[key] - left[key]));
}

function stationPosition(inventory, id, count, project, axis) {
  const rows = inventory.filter(item => item.id === id);
  requireValid(rows.length === 1 && rows[0].road_direction === "S" && rows[0].lane_count === count, `Invalid Ankeng detector ${id}`);
  const item = rows[0];
  const position = axis.nearest(project({ lat: item.position_lat, lon: item.position_lon }));
  requireValid(position.offset_m <= 45, `Ankeng detector ${id} is outside the horizontal registration radius`);
  return { ...position, id, link_id: item.link_id };
}

function samples(axis, start, end, extra) {
  const grid = Array.from({ length: Math.floor((end - start) / 5) }, (_, at) => start + 5 * (at + 1));
  const interior = [...axis.points, ...grid, ...extra].filter(s => s > start + 1e-5 && s < end - 1e-5).sort((a, b) => a - b);
  return [start, ...interior.filter((s, at) => !at || s - interior[at - 1] > 1e-5), end];
}

/** Reconstruct a detector-to-detector, four-to-three-lane preliminary model on the surveyed reference axis. */
export function createAnkengModel(source, markers, inventory, topology, { includeRamps = false } = {}) {
  requireValid(source?.direction === "southbound" && Array.isArray(source.mainline) && source.mainline.length > 1, "Expected the southbound Ankeng axis");
  const originMarker = markers.find(row => row.mile === 32200);
  requireValid(originMarker, "Missing Ankeng 32K+200 reference marker");
  const { lat, lon, elevation_m } = originMarker;
  const origin = { lat, lon, elevation_m };
  const project = createWgs84EnuProjector(origin);
  const axis = roadAxis(source.mainline.map(([lon, lat]) => project({ lon, lat })));
  const anchors = markers.filter(row => row.mile >= (includeRamps ? 31000 : 32000) && row.mile <= 33100).map(row => {
    const enu = project(row);
    const nearest = axis.nearest(enu);
    requireValid(nearest.offset_m <= 35, "Ankeng mileage marker does not match the centerline");
    return { mile: row.mile, ...nearest, z: enu[2] };
  }).sort((a, b) => a.mile - b.mile);
  requireValid(anchors.length > 1 && anchors.every((row, at) => !at || (anchors[at - 1].mile < row.mile &&
    anchors[at - 1].along_m < row.along_m)), "Expected monotonic Ankeng chainage along the directed axis");
  const inlet = stationPosition(inventory, INLET, 4, project, axis);
  const outlet = stationPosition(inventory, OUTLET, 3, project, axis);
  const upstream = includeRamps ? stationPosition(inventory, MAINLINE, 3, project, axis) : null;
  let rampJoin;
  if (upstream) {
    const anchor = topology.mainline_ramp_connection;
    requireValid(anchor?.coordinates?.length === 2, "Expected the mapped Ankeng ramp connection");
    const [lon, lat] = anchor.coordinates;
    rampJoin = { ...axis.nearest(project({ lon, lat })), node_id: anchor.node_id };
    requireValid(rampJoin.offset_m < 5 && upstream.along_m < rampJoin.along_m && rampJoin.along_m < inlet.along_m - 20,
      "Ankeng ramp connection is outside the measured input corridor");
  }
  const portal = interpolate(anchors, "mile", "along_m", PORTAL_MILEAGE);
  const southPortal = interpolate(anchors, "mile", "along_m", 33040);
  requireValid(topology?.lane_drop?.coordinates?.length === 2, "Expected the observed Ankeng lane-count transition reference");
  const [dropLon, dropLat] = topology.lane_drop.coordinates;
  const drop = axis.nearest(project({ lon: dropLon, lat: dropLat }));
  requireValid(drop.offset_m < 5 && inlet.along_m < drop.along_m - HOLD_M && drop.along_m < portal,
    "Ankeng lane-count transition is not between the inlet and portal");
  const start = (upstream ?? inlet).along_m - 7;
  const end = Math.min(outlet.along_m + 25, southPortal);
  requireValid(inlet.along_m < portal - HOLD_M && portal < outlet.along_m && end > outlet.along_m + 5,
    "Ankeng detector positions do not bracket the tunnel entrance or clear the exit");

  function pose(s, offset) {
    const [x, y] = axis.point(s);
    const before = axis.point(s - 1);
    const after = axis.point(s + 1);
    const dx = after[0] - before[0];
    const dy = after[1] - before[1];
    const length = Math.hypot(dx, dy);
    const direction = [dx / length, dy / length];
    const normal = [-direction[1], direction[0]];
    return { xy: [x + normal[0] * offset, y + normal[1] * offset], z: interpolate(anchors, "along_m", "z", s), direction, normal };
  }

  function lane(id, from, to, offset, road_class, successors, extra) {
    const centerline_m = samples(axis, from, to, extra).map(s => {
      const { xy, z } = pose(s, offset(s));
      return [...xy, z];
    });
    return { id, centerline_m, width_m: WIDTH_M, road_class, successors, allowed_types: ["car"] };
  }

  const lanes = [];
  const detectorBindings = [{ id: "merge-section", lanes: [] }, { id: "downstream", lanes: [] }];
  const upstreamBinding = { id: "mainline-inlet", lanes: [] };
  const routes = [];
  function bind(station, id, offset, laneIndex) {
    const { xy, z, direction, normal } = pose(station.along_m, offset);
    const width = (WIDTH_M - 0.25) / 2;
    const line_m = [-width, width].map(distance => [xy[0] + normal[0] * distance, xy[1] + normal[1] * distance, z]);
    return { id: String(laneIndex), lane_id: id, line_m, direction_xy: direction };
  }
  for (let at = 0; at < 4; at++) {
    const before = `ankeng-before-${at}`;
    const intermediate = `ankeng-after-drop-${Math.min(at, 2)}`;
    const after = `ankeng-tunnel-${Math.min(at, 2)}`;
    const offset = (1 - at) * WIDTH_M;
    const taperStart = drop.along_m - TAPER_M;
    const taper = at === 3 ? s => offset + WIDTH_M * Math.max(0, Math.min(1, (s - taperStart) / TAPER_M)) : () => offset;
    const branchStart = at === 3 && rampJoin ? rampJoin.along_m : start;
    const samplesAt = [inlet.along_m, taperStart];
    if (upstream) samplesAt.push(upstream.along_m);
    lanes.push(lane(before, branchStart, drop.along_m, taper, "highway", [intermediate], samplesAt));
    if (at < 3) {
      lanes.push(lane(intermediate, drop.along_m, portal, () => offset, "highway", [after], []));
      lanes.push(lane(after, portal, end, () => offset, "tunnel", [], [outlet.along_m]));
      detectorBindings[1].lanes.push(bind(outlet, after, offset, at));
    }
    detectorBindings[0].lanes.push(bind(inlet, before, offset, at));
    if (!upstream) routes.push({ detector_id: "merge-section", lane_id: String(at), start_lane_id: before, end_lane_id: after });
    else if (at < 3) {
      upstreamBinding.lanes.push(bind(upstream, before, offset, at));
      routes.push({ detector_id: "mainline-inlet", lane_id: String(at), start_lane_id: before, end_lane_id: after });
    }
  }
  const mergeZones = [{ target_lane_id: "ankeng-after-drop-2", approach_lane_ids: ["ankeng-before-2", "ankeng-before-3"], hold_distance_m: HOLD_M }];
  let ramps;
  if (rampJoin) {
    const laneId = "ankeng-before-3";
    const position = lanes.find(row => row.id === laneId).centerline_m[0];
    const receiver = {
      lane_id: laneId,
      position_m: position,
      point_upstream(distance, extraRight) {
        const { xy, z } = pose(rampJoin.along_m - distance, -2 * WIDTH_M - extraRight);
        return [...xy, z];
      },
    };
    ramps = buildAnkengRamps({ topology, inventory, project, receiver });
    lanes.push(...ramps.lanes);
    detectorBindings.push(upstreamBinding, ...ramps.detectorBindings);
    routes.push(...ramps.routes.map(route => ({ ...route, end_lane_id: "ankeng-tunnel-2" })));
    mergeZones.push(...ramps.mergeZones);
  }
  const coordinate_frame = { axes: "ENU", origin, projection: "WGS84-ECEF-ENU" };
  const map = { topology_version: "connected-3d-v1", coordinate_frame, lanes, movements: [], stop_lines: [], signal_groups: [],
    attribution: "Freeway Bureau, Taiwan · © OpenStreetMap contributors (ODbL, openstreetmap.org/copyright)",
    data_license: "ODbL-1.0",
    merge_zones: mergeZones };
  createLaneNetwork(map);
  return { map, detectorBindings, routes, source: { official: source.source, topology: topology.source },
    ...(ramps ? { outcomeIds: ["merge-section", "downstream"] } : {}),
    geometry: { inlet, outlet, axis_distance_m: outlet.along_m - inlet.along_m,
      lane_drop: { ...drop, node_id: topology.lane_drop.node_id, downstream_of_inlet_m: drop.along_m - inlet.along_m },
      ...(ramps ? { upstream: { ...(upstream), source_to_outlet_axis_distance_m: outlet.along_m - upstream.along_m },
        ramp_join: rampJoin, ramps: ramps.diagnostics } : {}),
      tunnel_entrance_chainage_m: PORTAL_MILEAGE, modeled_taper_m: TAPER_M, modeled_lane_width_m: WIDTH_M } };
}
