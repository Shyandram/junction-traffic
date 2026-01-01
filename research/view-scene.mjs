import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { isVector, requireValid } from "./road-map.mjs";
import { readReplayFrames } from "./view-replay.mjs";

const SIZE = { width: 1040, height: 700 };
const PLOT = { x: 32, y: 96, width: 976, height: 496 };
const VIEWS = new Map([
  ["top", "Top · East–North"],
  ["oblique", "Oblique · East–North–Up"],
  ["profile", "Profile · East–Up (vertical ×4)"],
  ["follow", "Follow · agent heading"],
  ["ego", "First person · agent heading"],
]);
const LOCAL_VIEWS = new Map([
  ["top", "Top · Local X–Y"], ["oblique", "Oblique · Local X–Y–Z"], ["profile", "Profile · Local X–Z (vertical ×4)"],
]);
const ROAD_COLORS = new Map([
  ["bridge", "#006b8c"], ["tunnel", "#7d477f"], ["ramp", "#ac562a"],
  ["rural", "#637b54"], ["mountain", "#637b54"], ["town", "#536470"],
]);
const AGENT_COLORS = new Map([
  ["car", "#17334b"], ["motorcycle", "#b44420"], ["pedestrian", "#7d2f73"],
  ["heavy_vehicle", "#2b684b"], ["articulated_vehicle", "#6b5524"],
]);
const EYE_HEIGHT = new Map([["car", 1.2], ["motorcycle", 1.55], ["pedestrian", 1.65], ["heavy_vehicle", 2.35], ["articulated_vehicle", 2.45]]);
const xmlEntities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

function xml(value) {
  return String(value).replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "�")
    .replace(/[&<>"']/g, char => xmlEntities[char]);
}

const short = (label, length = 96) => String(label).length > length ? String(label).slice(0, length - 1) + "…" : label;
const number = value => +value.toFixed(2);
const xy = ([x, y]) => `${number(x)},${number(y)}`;
const centerY = PLOT.y + PLOT.height / 2;
const centerX = PLOT.x + PLOT.width / 2;
const dot = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);

function mapGeometry(map, closed) {
  const lines = [];
  for (const lane of map.lanes) {
    const roadClass = lane.road_class ?? "road";
    const color = ROAD_COLORS.get(roadClass) ?? "#536470";
    if (lane.left_boundary_m && lane.right_boundary_m) {
      const boundary = [...lane.left_boundary_m, ...lane.right_boundary_m.slice().reverse()];
      lines.push({ path: [...boundary, boundary[0]], color, opacity: 0.35 });
    }
    lines.push({
      path: lane.centerline_m, id: lane.id, roadClass, color: closed.has(lane.id) ? "#bb3833" : color,
      width: roadClass === "bridge" ? 4 : 3, dash: closed.has(lane.id) || roadClass === "tunnel" ? "8 5" : undefined,
    });
  }
  for (const movement of map.movements) {
    lines.push({ path: movement.path_m, id: movement.id, color: "#5d6f78", dash: "4 4" });
  }
  for (const stop of map.stop_lines) lines.push({ path: stop.line_m, id: stop.id, color: "#d14b38", width: 3 });
  for (const exit of map.exit_lines ?? []) lines.push({ path: exit.line_m, id: exit.id, color: "#536470", dash: "6 4" });
  for (const area of [...(map.crosswalks ?? []), ...(map.waiting_areas ?? [])]) {
    const polygon = area.polygon_m;
    lines.push({
      path: polygon?.length ? [...polygon, polygon[0]] : area.path_m, id: area.id, color: "#9a640c", dash: "3 4",
    });
  }
  return lines.filter(line => Array.isArray(line.path) && line.path.length > 1 && [...line.path].every(isVector));
}

function projectOrthographic(view, points) {
  let axes = [[1, 0, 0], [0, 1, 0]];
  if (view === "profile") axes = [[1, 0, 0], [0, 0, 4]];
  if (view === "oblique") {
    axes = [[Math.sqrt(3) / 2, -0.5, 0], [0.25, Math.sqrt(3) / 4, Math.sqrt(3) / 2]];
  }
  const raw = point => axes.map(axis => dot(point, axis));
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points.length ? points : [[0, 0, 0]]) {
    const [x, y] = raw(point);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const scale = Math.min((PLOT.width - 54) / Math.max(10, maxX - minX), (PLOT.height - 56) / Math.max(10, maxY - minY));
  const center = [minX / 2 + maxX / 2, minY / 2 + maxY / 2];
  const screen = ([x, y]) => [centerX + (x - center[0]) * scale, centerY - (y - center[1]) * scale];
  const point = position => screen(raw(position));
  return { point, segment: (a, b) => [point(a), point(b)], axes, scale };
}

function projectPerspective(view, actor) {
  const [east, north, up] = actor.position_m;
  const yaw = actor.yaw_rad;
  const forward = [Math.cos(yaw), Math.sin(yaw), 0];
  const right = [forward[1], -forward[0], 0];
  const [back, height, pitch] = view === "follow" ? [11, 6, -0.37] : [0, EYE_HEIGHT.get(actor.type) ?? 1.5, -0.05];
  const origin = [east - forward[0] * back, north - forward[1] * back, up + height];
  const upAxis = [-forward[0] * Math.sin(pitch), -forward[1] * Math.sin(pitch), Math.cos(pitch)];
  const depth = [forward[0] * Math.cos(pitch), forward[1] * Math.cos(pitch), Math.sin(pitch)];
  const near = 0.25;
  const focal = 0.46 * PLOT.width;
  const local = point => {
    const offset = point.map((value, index) => value - origin[index]);
    return [dot(offset, right), dot(offset, upAxis), dot(offset, depth)];
  };
  const screen = ([x, y, z]) => [centerX + focal * x / z, centerY - focal * y / z];
  function point(position) {
    const basis = local(position);
    return basis[2] < near ? null : screen(basis);
  }
  function segment(from, to) {
    let a = local(from);
    let b = local(to);
    if (a[2] < near && b[2] < near) return null;
    const clip = (first, second) => {
      const ratio = (near - first[2]) / (second[2] - first[2]);
      return [first[0] + ratio * (second[0] - first[0]), first[1] + ratio * (second[1] - first[1]), near];
    };
    if (a[2] < near) a = clip(a, b);
    if (b[2] < near) b = clip(b, a);
    return [screen(a), screen(b)];
  }
  return { point, segment };
}

function svgLine(projection, { path, color, width = 2, dash, opacity = 1, id, roadClass, weatherId }) {
  const parts = [];
  let last;
  for (let index = 1; index < path.length; index++) {
    const line = projection.segment(path[index - 1], path[index]);
    if (!line || !line.flat().every(Number.isFinite)) {
      last = undefined;
      continue;
    }
    const [first, end] = line.map(xy);
    if (first !== last) parts.push(`M${first}`);
    parts.push(`L${end}`);
    last = end;
  }
  if (!parts.length) return "";
  const road = roadClass ? ` data-road-class="${xml(roadClass)}"` : "";
  const weather = weatherId ? ` data-weather="${xml(weatherId)}"` : "";
  return `<path${road}${weather} d="${parts.join(" ")}" fill="none" stroke="${color}" stroke-width="${width}" opacity="${opacity}"${dash ? ` stroke-dasharray="${dash}"` : ""}>${id ? `<title>${xml(id)}</title>` : ""}</path>`;
}

function boxEdges(min, max) {
  const vertices = Array.from({ length: 8 }, (_, mask) => min.map((value, axis) => (mask & (1 << axis)) ? max[axis] : value));
  return vertices.flatMap((point, mask) => [1, 2, 4]
    .filter(bit => (mask & bit) === 0)
    .map(bit => [point, vertices[mask | bit]]));
}

function sensorTransform(measurement, sensor) {
  if (measurement.pose !== undefined) {
    const { position_m, basis_enu } = measurement.pose ?? {};
    if (!isVector(position_m) || !Array.isArray(basis_enu) || basis_enu.length !== 3 || ![...basis_enu].every(isVector)) return;
    const [forward, left, up] = basis_enu;
    return ([x, y, z]) => position_m.map((origin, index) =>
      origin + x * forward[index] + y * left[index] + z * up[index]);
  }
  if (!sensor || measurement.mount_agent_id !== undefined || sensor.mount !== undefined ||
      (sensor.pitch_rad ?? 0) !== 0 || (sensor.roll_rad ?? 0) !== 0 ||
      !isVector(sensor.position_m) || !Number.isFinite(sensor.yaw_rad)) return;
  const cos = Math.cos(sensor.yaw_rad);
  const sin = Math.sin(sensor.yaw_rad);
  const [east, north, up] = sensor.position_m;
  return ([forward, left, z]) => [east + cos * forward - sin * left, north + sin * forward + cos * left, up + z];
}

function sensorOverlay(scene, observation) {
  const sensors = new Map((scene.range_sensors?.sensors ?? []).map(sensor => [sensor.id, sensor]));
  const markers = [];
  const summary = [];
  for (const measurement of observation.range_measurements ?? []) {
    if (measurement.tick !== observation.tick) continue;
    const { sensor_id: id, type } = measurement;
    if (measurement.status === "mount_unavailable" || measurement.status === "mount_damaged") {
      summary.push(`${id} · mount ${measurement.status === "mount_damaged" ? "damaged" : "unavailable"}`);
      continue;
    }
    const lidar = type === "lidar";
    const readings = lidar ? measurement.points : measurement.detections;
    summary.push(`${id} · ${readings.length} ${lidar ? "returns" : "detections"}`);
    const toWorld = sensorTransform(measurement, sensors.get(id));
    if (!toWorld) continue;
    for (const reading of readings) {
      let local = reading.position_m;
      if (!lidar) {
        const { azimuth_rad: azimuth, elevation_rad: elevation, range_m: range } = reading;
        const horizontal = range * Math.cos(elevation);
        local = [horizontal * Math.cos(azimuth), horizontal * Math.sin(azimuth), range * Math.sin(elevation)];
      }
      if (!isVector(local)) continue;
      markers.push({ id, type, point: toWorld(local) });
    }
  }
  return { markers, summary };
}

function svgPoint(projection, position, style, label) {
  const point = projection.point(position);
  if (!point || !point.every(Number.isFinite)) return "";
  const [x, y] = point;
  if (x < PLOT.x - 12 || x > PLOT.x + PLOT.width + 12 || y < PLOT.y - 12 || y > PLOT.y + PLOT.height + 12) return "";
  return `<circle ${style.attribute}="${xml(style.id)}" cx="${number(x)}" cy="${number(y)}" r="${style.radius}" fill="${style.color}" stroke="${style.stroke}"><title>${xml(label)}</title></circle>`;
}

function orientation(projection, localFrame) {
  if (!projection.axes) return "";
  const origin = [PLOT.x + 80, PLOT.y + PLOT.height - 56];
  const basis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const axisLabels = localFrame ? ["X", "Y", "Z"] : ["E", "N", "U"];
  const arrows = basis.map((axis, index) => {
    const extent = [dot(axis, projection.axes[0]), -dot(axis, projection.axes[1])];
    const length = Math.hypot(...extent);
    if (length === 0) return "";
    const direction = extent.map(value => value / length);
    const tip = origin.map((value, index) => value + direction[index] * 23);
    const label = tip.map((value, index) => value + direction[index] * 12);
    return `<path d="M${xy(origin)} L${xy(tip)}" stroke="#546570" stroke-width="1.2" marker-end="url(#arrow)"/><text x="${number(label[0])}" y="${number(label[1] + 4)}" text-anchor="middle">${axisLabels[index]}</text>`;
  });
  const length = 95 / projection.scale;
  const magnitude = 10 ** Math.floor(Math.log10(length));
  const meters = Math.floor(length / magnitude) * magnitude;
  const left = PLOT.x + PLOT.width - 130;
  const top = PLOT.y + PLOT.height - 28;
  const right = left + meters * projection.scale;
  return `<g fill="#243843" font-size="11" aria-label="${localFrame ? "Local" : "ENU"} axes and horizontal scale">${arrows.join("")}<path d="M${number(left)},${top} H${number(right)}" stroke="#546570" stroke-width="2"/><text x="${left}" y="${top - 7}">${number(meters)} m</text></g>`;
}

function validateView(view, agent) {
  requireValid(VIEWS.has(view), `Unknown view: ${view}`);
  const perspective = view === "follow" || view === "ego";
  requireValid(perspective ? typeof agent === "string" && agent.length > 0 : agent === undefined,
    "Follow and ego views require --agent. Other views use the scene coordinate frame.");
  return perspective;
}

export function renderSceneSvg(scene, observation, { view = "top", agent } = {}) {
  requireValid(scene?.type === "scene" && scene.protocol_version === 1 && Array.isArray(scene.map?.lanes) &&
    Array.isArray(scene.map.movements) && Array.isArray(scene.map.stop_lines), "Expected Junction protocol 1 scene and map");
  requireValid(Array.isArray(observation?.agents) && Number.isSafeInteger(observation.tick) &&
    observation.tick >= 0 && Number.isSafeInteger(observation.time_ns) && observation.time_ns >= 0, "Invalid frame observation");
  const perspective = validateView(view, agent);
  const frame = scene.manifest?.coordinate_frame ?? scene.map.coordinate_frame;
  const localFrame = frame?.registration === "unregistered_local";
  const coordinateLabel = localFrame ? "local m" : "m ENU";
  const agents = observation.agents.filter(item => item.valid === true && isVector(item.position_m));
  const objects = (observation.physics_objects ?? []).filter(item => item.valid === true && isVector(item.position_m));
  const target = perspective ? agents.find(item => item.id === agent && Number.isFinite(item.yaw_rad)) : undefined;
  requireValid(!perspective || target, `No valid pose for agent ${agent} at tick ${observation.tick}`);
  const roads = mapGeometry(scene.map, new Set(observation.closed_lane_ids ?? []));
  const volumes = (observation.weather?.volumes ?? []).filter(volume => isVector(volume.min_m) && isVector(volume.max_m));
  const weather = volumes.flatMap(({ id, min_m, max_m }) => boxEdges(min_m, max_m)
    .map(path => ({ path, weatherId: id, color: "#24828c", opacity: 0.45, dash: "3 5" })));
  const fittedPoints = roads.length ? roads.flatMap(line => line.path) : agents.map(item => item.position_m);
  const projection = perspective ? projectPerspective(view, target) : projectOrthographic(view, fittedPoints);
  const { markers, summary } = sensorOverlay(scene, observation);

  const mapSvg = [...roads, ...weather].map(line => svgLine(projection, line)).join("\n");
  const markerSvg = markers.map(({ id, type, point }) => svgPoint(projection, point,
    { attribute: "data-measurement", id, radius: 3, color: "none", stroke: type === "lidar" ? "#096a6a" : "#6249a0" },
    `${id} · ${type} · ${point.map(number).join(", ")} ${coordinateLabel}`)).join("\n");
  const agentSvg = agents.filter(item => view !== "ego" || item !== target).map(item => svgPoint(projection, item.position_m,
    { attribute: "data-agent", id: item.id, radius: item === target ? 6 : 4, color: AGENT_COLORS.get(item.type) ?? "#304858",
      stroke: "#faf9f5" }, `${item.id} · ${item.type} · ${item.position_m.map(number).join(", ")} ${coordinateLabel}`)).join("\n");
  const objectSvg = objects.map(item => svgPoint(projection, item.position_m,
    { attribute: "data-physics-object", id: item.id, radius: 4, color: "#985729", stroke: "#faf9f5" },
    `${item.id} · ${item.physics_object_kind} · ${item.position_m.map(number).join(", ")} ${coordinateLabel}`)).join("\n");
  const name = scene.manifest?.scenario_id ?? "Junction scene";
  const viewTitle = (localFrame ? LOCAL_VIEWS.get(view) : undefined) ?? VIEWS.get(view);
  const title = `${viewTitle}${target ? ` · ${target.id}` : ""}`;
  const context = `Tick ${observation.tick} · ${(observation.time_ns / 1e9).toFixed(3)} s · ${agents.length} observed agents`;
  const network = observation.exploration;
  const flow = network ? `Meso · ${network.upstream.in_sections} upstream / ${network.downstream.in_sections} downstream · ` +
    `${network.completed}/${network.requested} trips complete${network.downstream_closed ? " · Downstream entry closed" : ""}` : "";
  const windowIndexes = network?.window_indexes;
  const activeWindow = Array.isArray(windowIndexes) && windowIndexes.length ? (windowIndexes.length === 1
    ? `Micro window chunk ${windowIndexes[0]}` : `Micro window chunks ${windowIndexes[0]}–${windowIndexes.at(-1)}`) : "";
  const pendingWindow = Number.isSafeInteger(network?.requested_window_index)
    ? `Pending window target ${network.requested_window_index}` : "";
  const windowStatus = [activeWindow, pendingWindow].filter(Boolean).join(" · ");
  const ambient = observation.weather?.ambient;
  const weatherLabels = [ambient?.condition, Number.isFinite(ambient?.visibility_m) ? `${ambient.visibility_m} m visibility` : "",
    ...volumes.map(volume => volume.id)].filter(Boolean);
  const factors = [observation.weather ? `Weather · ${weatherLabels.join(", ") || "clear"}` : "",
    flow, ...summary].filter(Boolean).join("  |  ");
  const attribution = typeof scene.map.attribution === "string" ? scene.map.attribution.trim() : "";
  const creditLines = attribution.match(/\S.{0,77}(?=\s|$)|\S.{0,77}/gu) ?? [];
  const height = SIZE.height + creditLines.length * 18;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE.width} ${height}" width="${SIZE.width}" height="${height}" role="img" data-view="${view}" data-tick="${observation.tick}">
  <title>${xml(name)} · ${xml(title)}</title>
  <desc>Junction world geometry and sampled observations. Perspective views use geometric projection.</desc>
  <defs>
    <clipPath id="plot"><rect x="${PLOT.x}" y="${PLOT.y}" width="${PLOT.width}" height="${PLOT.height}" rx="6"/></clipPath>
    <marker id="arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6 Z" fill="#546570"/></marker>
  </defs>
  <rect width="100%" height="100%" fill="#f9f8f3"/>
  <g font-family="system-ui, sans-serif" stroke-linejoin="round" stroke-linecap="round">
    <text x="32" y="38" fill="#172f3d" font-size="24" font-weight="650">${xml(short(title, 75))}</text>
    <text x="32" y="67" fill="#4b5f69" font-size="13">${xml(short(name, 70))} · ${xml(context)}</text>
    <rect x="${PLOT.x}" y="${PLOT.y}" width="${PLOT.width}" height="${PLOT.height}" rx="6" fill="#edf0ec" stroke="#d4ded8"/>
    <g clip-path="url(#plot)">${mapSvg}${markerSvg}${agentSvg}${objectSvg}</g>
    ${orientation(projection, localFrame)}
    <g font-size="12" fill="#304858">
      <path d="M36 613 H55" stroke="#006b8c" stroke-width="4"/><text x="62" y="617">Bridge</text>
      <path d="M128 613 H147" stroke="#7d477f" stroke-width="3" stroke-dasharray="5 3"/><text x="154" y="617">Tunnel</text>
      <circle cx="232" cy="613" r="4" fill="#17334b"/><text x="243" y="617">Car</text>
      <circle cx="293" cy="613" r="4" fill="#b44420"/><text x="304" y="617">Motorcycle</text>
      <circle cx="401" cy="613" r="4" fill="#7d2f73"/><text x="412" y="617">Pedestrian</text>
      ${perspective ? '<text x="520" y="617">Geometric view</text>' : ""}
      ${factors ? `<text x="32" y="648"><title>${xml(factors)}</title>${xml(short(factors, 136))}</text>` : ""}${windowStatus ? `
      <text x="32" y="674">${xml(windowStatus)}</text>` : ""}${creditLines.map((line, index) => `
      <text x="32" y="${698 + index * 18}">${xml(line)}</text>`).join("")}
    </g>
  </g>
</svg>\n`;
}

async function main(args) {
  const usage = "Usage: node research/view-scene.mjs [--tick nonnegative-integer] [--view top|oblique|profile|follow|ego] [--agent ID] < replay.jsonl";
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return;
  }
  const options = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const [key, value] = args.slice(index, index + 2);
    requireValid(["--tick", "--view", "--agent"].includes(key) && value && !options.has(key), usage);
    options.set(key, value);
  }
  const view = options.get("--view") ?? "top";
  const agent = options.get("--agent");
  const requested = options.get("--tick");
  const tick = Number(requested);
  requireValid(requested === undefined || (/^\d+$/.test(requested) && Number.isSafeInteger(tick)), usage);
  validateView(view, agent);

  let chosen;
  for await (const { scene, frame } of readReplayFrames(process.stdin)) {
    const { observation } = frame;
    if (requested === undefined || observation?.tick === tick) {
      chosen = { scene, observation };
    }
  }
  requireValid(chosen?.observation, requested === undefined ? "No frames in replay stream" : `Tick ${tick} was not found`);
  process.stdout.write(renderSceneSvg(chosen.scene, chosen.observation, { view, agent }));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
