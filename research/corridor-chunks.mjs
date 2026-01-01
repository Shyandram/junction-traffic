import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { createLaneNetwork, isRecord, requireValid } from "./road-map.mjs";

export const CHUNK_VERSION = "corridor-chunks-v1";
export const CHUNK_INDEX_LIMIT = 1_000_000;
const SPAN_M = 400;
const TYPES = ["car", "motorcycle"];
const roadClasses = ["rural", "town", "ramp", "bridge", "bridge", "ramp", "rural", "ramp", "tunnel", "tunnel", "ramp"];
// Elevations belong to the west boundary of each phase of the repeating terrain profile.
const heights = [0, 0, 0, 12, 12, 12, 0, 0, -9, -9, -9];
const period = roadClasses.length;
const wrap = value => ((value % period) + period) % period;

function sample(seed, feature) {
  return createHash("sha256").update(JSON.stringify([CHUNK_VERSION, seed, feature])).digest().readUInt32BE(0);
}

export function generateCorridorChunk(options) {
  requireValid(isRecord(options), "Expected corridor chunk options");
  const { seed } = options;
  requireValid(Number.isSafeInteger(seed) && seed >= 0, "Chunk seed must be a nonnegative safe integer");
  requireValid(Number.isSafeInteger(options.index) && Math.abs(options.index) <= CHUNK_INDEX_LIMIT,
    `Chunk index must be an integer from -${CHUNK_INDEX_LIMIT} to ${CHUNK_INDEX_LIMIT}`);
  const index = options.index + 0;
  const phaseStart = sample(seed, "terrain-phase") % period;
  const phase = wrap(index + phaseStart);
  const road_class = roadClasses[phase];
  const y = sample(seed, "northing") % 17 - 8;
  const width_m = [3.25, 3.5, 3.75][sample(seed, "width") % 3];
  const westX = index * SPAN_M;
  const westZ = heights[phase];
  const eastZ = heights[wrap(phase + 1)];
  const middleY = y + (["town", "rural"].includes(road_class) ? sample(seed, `bend:${index}`) % 19 - 9 : 0);
  const laneId = `chunk:${seed}:${index}:main`;
  const centerline_m = [
    [westX, y, westZ], [westX + 50, y, westZ], [westX + 200, middleY, (westZ + eastZ) / 2],
    [westX + 350, y, eastZ], [westX + SPAN_M, y, eastZ],
  ];
  const structureOrigin = road_class === "bridge" ? index - (phase - 3) : index - (phase - 8);
  const structure_id = ["bridge", "tunnel"].includes(road_class) ? `${road_class}:${seed}:${structureOrigin}` : null;
  const map = { topology_version: "connected-3d-v1", movements: [], signal_groups: [], stop_lines: [], lanes: [{
    id: laneId, centerline_m, road_class, width_m, ...(structure_id ? { structure_id } : {}), successors: [], allowed_types: [...TYPES],
    left_boundary_m: centerline_m.map(([e, n, z]) => [e, n + width_m / 2, z]),
    right_boundary_m: centerline_m.map(([e, n, z]) => [e, n - width_m / 2, z]),
  }] };
  if (structure_id) {
    map.lanes.push({ id: `chunk:${seed}:${index}:surface-crossing`, road_class: "rural",
      centerline_m: [[westX + 200, middleY - 70, 0], [westX + 200, middleY + 70, 0]], successors: [], allowed_types: [...TYPES] });
  }
  const port = (boundary, position) => ({ id: `boundary:${seed}:${boundary}`, position_m: [...position], direction_xyz: [1, 0, 0],
    width_m, grade: 0, lane_id: laneId });
  const length_m = centerline_m.slice(1).reduce((length, point, at) =>
    length + Math.hypot(...point.map((component, axis) => component - centerline_m[at][axis])), 0);
  return { version: CHUNK_VERSION, seed, index, map,
    ports: { west: port(index, centerline_m[0]), east: port(index + 1, centerline_m.at(-1)) },
    main: { entry_lane_id: laneId, exit_lane_id: laneId, length_m, road_class, structure_id } };
}

export function stitchCorridorChunks(chunks) {
  requireValid(Array.isArray(chunks) && chunks.length > 0, "Expected at least one corridor chunk");
  requireValid([...chunks].every(isRecord), "Invalid corridor chunk");
  const seed = chunks[0].seed;
  const ordered = chunks.toSorted((a, b) => a.index - b.index).map((chunk, at, sorted) => {
    requireValid(chunk.seed === seed, "Corridor chunks must share a world seed");
    requireValid(chunk.version === CHUNK_VERSION, "Unsupported corridor chunk version");
    if (at) requireValid(chunk.index === sorted[at - 1].index + 1, "Corridor chunk indexes must be contiguous and unique");
    const canonical = generateCorridorChunk({ seed, index: chunk.index });
    requireValid(isDeepStrictEqual(chunk, canonical), `Changed generated boundary or geometry in chunk ${chunk.index}`);
    return canonical;
  });
  const map = { topology_version: "connected-3d-v1", movements: [], signal_groups: [], stop_lines: [], lanes: [] };
  for (const [at, chunk] of ordered.entries()) {
    const lanes = structuredClone(chunk.map.lanes);
    if (ordered[at + 1]) lanes.find(lane => lane.id === chunk.main.exit_lane_id).successors.push(ordered[at + 1].main.entry_lane_id);
    map.lanes.push(...lanes);
  }
  createLaneNetwork(map);
  return { map, ordered };
}
