import { createHash } from "node:crypto";
import { indexIds, isId, isRecord, requireValid } from "./road-map.mjs";

const MODES = new Set(["car", "motorcycle", "bus"]);
const DIRECTIONS = ["forward", "backward"];

export function parseSiteCrossSections(bytes, snapshotSha256) {
  const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  requireValid(isRecord(data) && data.schema_version === "site-cross-sections-v1" &&
    data.snapshot_sha256 === snapshotSha256, "Cross-section record does not match the OSM snapshot");
  const sources = indexIds(data.sources, "cross-section source");
  for (const item of data.sources) requireValid(/^https:\/\/[^\s]+$/.test(item.url ?? "") &&
    isId(item.reference) && ["design", "operations", "survey"].includes(item.basis),
  `Invalid cross-section evidence for ${item.id}`);
  requireValid(Array.isArray(data.ways) && data.ways.length > 0, "Expected cross-section ways");
  const ways = new Map();
  for (const row of data.ways) {
    const wayId = row?.way_id;
    const error = `Invalid cross-section for OSM way ${wayId}`;
    requireValid(Number.isSafeInteger(wayId) && wayId > 0 && !ways.has(wayId) &&
      Number.isFinite(row.median_width_m) && row.median_width_m >= 0 && row.median_width_m <= 20 &&
      Array.isArray(row.source_ids) && row.source_ids.length && new Set(row.source_ids).size === row.source_ids.length &&
      row.source_ids.every(id => sources.has(id)) && isRecord(row.directions), error);
    const directions = {};
    for (const direction of DIRECTIONS) {
      const lanes = row.directions[direction];
      requireValid(Array.isArray(lanes) && lanes.length > 0 && lanes.length <= 12, error);
      let edge = row.median_width_m / 2;
      directions[direction] = lanes.map(lane => {
        requireValid(isRecord(lane) && Number.isFinite(lane.width_m) && lane.width_m >= 1 && lane.width_m <= 10 &&
          Array.isArray(lane.allowed_types) && lane.allowed_types.length > 0 &&
          new Set(lane.allowed_types).size === lane.allowed_types.length && lane.allowed_types.every(type => MODES.has(type)), error);
        const offset = -(edge + lane.width_m / 2);
        edge += lane.width_m;
        return { width_m: lane.width_m, allowed_types: lane.allowed_types, offset_m: offset };
      });
    }
    ways.set(wayId, { directions, source_ids: row.source_ids });
  }
  return { ways, sources: data.sources, sha256: createHash("sha256").update(bytes).digest("hex") };
}
