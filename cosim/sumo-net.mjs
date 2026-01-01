// Build a SUMO network from the same OSM snapshot as the core, in the core's
// ENU frame, and read the parts of the .net.xml the bridge needs.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { polylineLength } from "./geometry.mjs";
import { osmJsonToXml } from "./osm-xml.mjs";

const run = promisify(execFile);

/**
 * Transverse Mercator centred on the core's ENU origin with unit scale.
 * Within ±1 km it differs from the core's tangent-plane ENU by well under 1 mm
 * horizontally, so SUMO x/y can be used as core x/y directly (checked by `alignment`).
 */
export const enuProjection = ({ lat, lon }) =>
  `+proj=tmerc +lat_0=${lat} +lon_0=${lon} +k=1 +x_0=0 +y_0=0 +ellps=WGS84 +units=m +no_defs`;

const COMMON_OPTIONS = [
  "--offset.disable-normalization",
  "--geometry.remove", "false",
  "--no-turnarounds",
  "--osm.lane-access", "true",
  "--keep-edges.by-vclass", "passenger,motorcycle",
  // Same assumed lane width as the core importer (LANE_WIDTH_M in research/site-osm.mjs); the snapshot has no width tags.
  "--default.lanewidth", "3.25",
  "--remove-edges.isolated",
  "--output.original-names",
  "--precision", "6",
];

/**
 * `node`: one SUMO junction and traffic light per OSM node, as the core imports them
 *   (signal groups keyed by the tagged `traffic_signals` node).
 * `joined`: SUMO's usual OSM recipe, which merges nearby nodes and signals into clusters.
 */
export const NETCONVERT_PROFILES = {
  node: COMMON_OPTIONS,
  joined: [...COMMON_OPTIONS, "--tls.guess-signals", "--tls.join", "--junctions.join"],
};
export const NETCONVERT_OPTIONS = NETCONVERT_PROFILES.joined;

/**
 * Vehicle access aligned with the core importer, which lets cars and motorcycles
 * use every imported highway class. SUMO's built-in OSM type map keeps
 * `highway.service` to delivery, bicycle and pedestrian only.
 */
export const TYPE_OVERRIDES = {
  "highway.service": { add: ["passenger", "motorcycle"], reason: "core importer allows car and motorcycle on service roads" },
};

/**
 * Highway classes the core importer keeps (DRIVE_ROADS in research/site-osm.mjs, not exported there).
 * Every other edge type is removed from the SUMO network, so SUMO cannot route vehicles over roads
 * the core does not have (e.g. `highway.track` spurs joining a road inside the zone).
 */
export const CORE_HIGHWAYS = new Set(["motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link",
  "secondary", "secondary_link", "tertiary", "tertiary_link", "unclassified", "residential", "living_street", "service"]);

function typesOutsideCore(typesXml) {
  const ids = [...typesXml.matchAll(/<type\b[^>]*\bid="([^"]+)"/g)].map(match => match[1]);
  return ids.filter(id => !id.split("|").some(part => part.startsWith("highway.") && CORE_HIGHWAYS.has(part.slice(8))));
}

function overrideTypes(typesXml) {
  const applied = [];
  const text = typesXml.replace(/<type\b([^>]*)\/>/g, (whole, body) => {
    const id = body.match(/\bid="([^"]+)"/)?.[1];
    const override = TYPE_OVERRIDES[id];
    if (!override) return whole;
    const allow = body.match(/\ballow="([^"]*)"/);
    if (!allow) return whole;
    const classes = [...new Set([...allow[1].split(/\s+/).filter(Boolean), ...override.add])];
    applied.push({ type: id, allow: classes, reason: override.reason });
    return `<type${body.replace(allow[0], `allow="${classes.join(" ")}"`)}/>`;
  });
  return { text, applied };
}

/** OSM way id of a SUMO edge id such as `-740885375#1` (null for junction-internal edges). */
export const edgeWayId = edgeId => edgeId.startsWith(":") ? null : Number(edgeId.replace(/^-/, "").split("#")[0]);

/** `omitWays`: OSM way ids left out of the SUMO network (e.g. ways the core importer omitted, for a same-topology baseline). */
export async function buildSumoNetwork({ netconvert, snapshotPath, origin, directory, profile = "joined", omitWays = [], nativeSite }) {
  const options = NETCONVERT_PROFILES[profile];
  if (!options) throw new Error(`Unknown netconvert profile: ${profile}`);
  const snapshotBytes = await readFile(snapshotPath);
  const snapshot = JSON.parse(snapshotBytes.toString("utf8"));
  const omit = new Set(omitWays);
  if (omit.size) snapshot.elements = snapshot.elements.filter(element => !(element.type === "way" && omit.has(element.id)));
  const { xml, nodes, ways, relations } = osmJsonToXml(snapshot);
  const osmPath = join(directory, nativeSite ? "snapshot.osm.xml" : "a05.osm.xml");
  const netPath = join(directory, "network.net.xml");
  await writeFile(osmPath, xml);
  let type_overrides = [], removed_types = [], typeOptions = [];
  if (!nativeSite) {
    // Pass 1 writes the built-in types this snapshot uses; the A05 comparison then adjusts service-road access.
    const typesPrefix = join(directory, "types-pass");
    await run(netconvert, ["--osm-files", osmPath, "-o", join(directory, "types-pass.net.xml"), "--proj", enuProjection(origin),
      "--offset.disable-normalization", "--plain-output-prefix", typesPrefix], { cwd: directory, maxBuffer: 1 << 26 });
    const { text: types, applied } = overrideTypes(await readFile(`${typesPrefix}.typ.xml`, "utf8"));
    const typesPath = join(directory, "types.typ.xml");
    await writeFile(typesPath, types);
    type_overrides = applied;
    removed_types = typesOutsideCore(types);
    typeOptions = ["--type-files", typesPath];
  }
  const args = ["--osm-files", osmPath, ...typeOptions, "-o", netPath, "--proj", enuProjection(origin), ...options,
    ...(nativeSite ? ["--osm.elevation", "--osm.layer-elevation", String(nativeSite.layerHeightM),
      ...(nativeSite.leftHand ? ["--lefthand"] : [])] : []),
    ...(removed_types.length ? ["--remove-edges.by-type", removed_types.join(",")] : [])];
  const { stderr } = await run(netconvert, args, { cwd: directory, maxBuffer: 1 << 26 });
  const warnings = stderr.split(/\r?\n/).filter(line => line.startsWith("Warning:") && !line.includes("SUMO_HOME"));
  const version = (await run(netconvert, ["--version"])).stdout.split(/\r?\n/)[0];
  const netBytes = await readFile(netPath);
  return {
    osm: { path: osmPath, nodes, ways, relations, snapshot_sha256: createHash("sha256").update(snapshotBytes).digest("hex") },
    net: { path: netPath, sha256: createHash("sha256").update(netBytes).digest("hex") },
    netconvert: { version, profile, args: args.map(arg => arg.startsWith(directory) ? arg.slice(directory.length + 1) : arg), warnings,
      type_overrides, removed_types, omitted_ways: [...omit] },
    network: parseNet(netBytes.toString("utf8")),
  };
}

const attributes = text => Object.fromEntries([...text.matchAll(/([\w:.]+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
const shape = text => text.trim().split(/\s+/).map(pair => pair.split(",").map(Number));

export function parseNet(xml) {
  const body = xml.replace(/<!--[^]*?-->/g, "");
  const location = attributes(body.match(/<location\b([^>]*)\/>/)?.[1] ?? "");
  const edges = new Map();
  const lanes = new Map();
  const connections = [];
  const tls = new Map();
  let edge = null;
  let program = null;
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    let match;
    if ((match = trimmed.match(/^<edge\b(.*?)\/?>$/))) {
      const value = attributes(match[1]);
      edge = { id: value.id, from: value.from, to: value.to, function: value.function ?? "normal", type: value.type, lanes: [] };
      edges.set(edge.id, edge);
      if (trimmed.endsWith("/>")) edge = null;
    } else if (trimmed.startsWith("</edge>")) edge = null;
    else if (edge && (match = trimmed.match(/^<lane\b(.*?)\/?>$/))) {
      const value = attributes(match[1]);
      const points = shape(value.shape);
      const lane = { id: value.id, edge: edge.id, index: Number(value.index), speed: Number(value.speed),
        length: Number(value.length), width: value.width === undefined ? 3.2 : Number(value.width), shape: points,
        shapeLength: polylineLength(points), internal: edge.function === "internal",
        allow: value.allow?.split(" ") ?? null, disallow: value.disallow?.split(" ") ?? [] };
      lanes.set(lane.id, lane);
      edge.lanes.push(lane.id);
    } else if ((match = trimmed.match(/^<connection\b(.*?)\/>$/))) {
      const value = attributes(match[1]);
      connections.push({ from: value.from, to: value.to, fromLane: Number(value.fromLane), toLane: Number(value.toLane),
        via: value.via, tl: value.tl, linkIndex: value.linkIndex === undefined ? undefined : Number(value.linkIndex),
        dir: value.dir, state: value.state });
    } else if ((match = trimmed.match(/^<tlLogic\b(.*?)>$/))) {
      const value = attributes(match[1]);
      program = { id: value.id, type: value.type, programID: value.programID, offset: Number(value.offset ?? 0), phases: [] };
      tls.set(program.id, program);
    } else if (program && (match = trimmed.match(/^<phase\b(.*?)\/>$/))) {
      const value = attributes(match[1]);
      program.phases.push({ duration: Number(value.duration), state: value.state });
    } else if (trimmed.startsWith("</tlLogic>")) program = null;
  }
  // Internal (junction) lanes → the normal edge a vehicle reaches after them.
  const next = new Map();
  for (const connection of connections) {
    if (connection.from.startsWith(":")) next.set(`${connection.from}_${connection.fromLane}`, connection.to);
  }
  const internalExit = new Map();
  for (const lane of lanes.values()) {
    if (!lane.internal) continue;
    let edgeId = next.get(lane.id);
    for (let hops = 0; edgeId?.startsWith(":") && hops < 8; hops++) {
      edgeId = next.get(`${edgeId}_0`) ?? next.get(`${edgeId}_${lane.index}`);
    }
    if (edgeId && !edgeId.startsWith(":")) internalExit.set(lane.id, edgeId);
  }
  // Internal lanes → the normal edge a vehicle comes from before them (following multi-part junction lanes).
  const internalFrom = new Map();
  for (const connection of connections) {
    if (connection.via && !connection.from.startsWith(":")) internalFrom.set(connection.via, connection.from);
  }
  for (let changed = true, rounds = 0; changed && rounds < 8; rounds++) {
    changed = false;
    for (const connection of connections) {
      const fromLane = `${connection.from}_${connection.fromLane}`;
      if (connection.via && connection.from.startsWith(":") && internalFrom.has(fromLane) && !internalFrom.has(connection.via)) {
        internalFrom.set(connection.via, internalFrom.get(fromLane));
        changed = true;
      }
    }
  }
  return { location, edges, lanes, connections, tls, internalExit, internalFrom };
}

export const allowsVehicleClass = (lane, vClass) =>
  lane.allow ? lane.allow.includes(vClass) || lane.allow.includes("all") : !lane.disallow.includes(vClass);
