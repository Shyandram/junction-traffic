import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { indexIds, isId, isRecord, requireValid } from "./road-map.mjs";

// Places whose roads have a height record of their own, by the sha256 of their snapshot. Whoever plans the place gets it unasked
// (package, preview, drawn land, measurements), so that all have the same heights.
const PLACE_PROFILES = {};
export const verticalProfilesPath = snapshotSha256 => PLACE_PROFILES[snapshotSha256] && // from the project's root
  `research/fixtures/${PLACE_PROFILES[snapshotSha256]}/vertical-profiles.json`;
export const placeVerticalProfiles = snapshotSha256 => PLACE_PROFILES[snapshotSha256] &&
  readFileSync(new URL(`../${verticalProfilesPath(snapshotSha256)}`, import.meta.url));

// origin: that of the selection a record was asked for with. A place's own holds for every selection: its heights go by node.
export function parseSiteVerticalProfiles(bytes, snapshotSha256, origin) {
  const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  requireValid(isRecord(data) && data.schema_version === "site-vertical-profiles-v1" &&
    data.snapshot_sha256 === snapshotSha256, "Vertical profile record does not match the OSM snapshot");
  requireValid(isRecord(data.origin) && ["lat", "lon", "elevation_m"].every(key => !origin || data.origin[key] === origin[key]),
    "Vertical profile record does not match the selection origin");
  const sources = indexIds(data.sources, "vertical profile source");
  for (const source of data.sources) {
    requireValid(isId(source.reference) && ["survey", "design", "terrain-model", "synthetic"].includes(source.basis) &&
      (source.basis === "synthetic" || /^https:\/\/[^\s]+$/.test(source.url ?? "")),
    `Invalid vertical profile evidence for ${source.id}`);
  }
  requireValid(Array.isArray(data.ways) && data.ways.length > 0, "Expected vertical profile ways");
  const ways = new Map();
  for (const row of data.ways) {
    const id = row?.way_id;
    requireValid(Number.isSafeInteger(id) && id > 0 && !ways.has(id) &&
      Array.isArray(row.source_ids) && row.source_ids.length > 0 &&
      new Set(row.source_ids).size === row.source_ids.length && row.source_ids.every(source => sources.has(source)) &&
      Array.isArray(row.anchors) && row.anchors.length >= 2 &&
      row.anchors.every(anchor => Number.isSafeInteger(anchor?.node_id) && anchor.node_id > 0 && Number.isFinite(anchor.up_m)),
    `Invalid vertical profile for OSM way ${id}`);
    ways.set(id, row);
  }
  return { ways, sources: data.sources, sha256: createHash("sha256").update(bytes).digest("hex") };
}

export function compileSiteVerticalProfiles(records, ways, projected) {
  const profiles = new Map();
  const shared = new Map();
  for (const [id, { anchors, source_ids }] of records ?? []) {
    const { nodes } = ways.get(id);
    const indexByNode = new Map(nodes.map((node, index) => [node, index]));
    const indices = anchors.map(anchor => indexByNode.get(anchor.node_id) ?? -1);
    requireValid(indexByNode.size === nodes.length && indices[0] === 0 && indices.at(-1) === nodes.length - 1 &&
      indices.every((index, i) => !i || index > indices[i - 1]),
    `Expected ordered anchors spanning OSM way ${id} without repeated nodes`);
    const station = [0];
    for (let i = 1; i < nodes.length; i++) {
      const [x, y] = projected.get(nodes[i - 1]);
      const [nextX, nextY] = projected.get(nodes[i]);
      station.push(station.at(-1) + Math.hypot(nextX - x, nextY - y));
    }
    const heights = new Map();
    for (let i = 1; i < anchors.length; i++) {
      const first = indices[i - 1], last = indices[i];
      const length = station[last] - station[first];
      const start = anchors[i - 1].up_m, end = anchors[i].up_m;
      requireValid(length > 0, `Coincident vertical profile anchors on OSM way ${id}`);
      for (let j = first; j <= last; j++) {
        const node = nodes[j];
        const z = j === last ? end : start + (end - start) * (station[j] - station[first]) / length;
        const established = shared.get(node) ?? z;
        requireValid(Number.isFinite(z) && Math.abs(established - z) <= 1e-6, `Conflicting elevations at OSM node ${node}`);
        shared.set(node, established);
        heights.set(node, established);
      }
    }
    profiles.set(id, { heights, source_ids });
  }
  return { profiles, shared };
}
