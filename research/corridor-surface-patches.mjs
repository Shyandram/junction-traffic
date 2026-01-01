import { clippedSegmentInterval, contains } from "./corridor-weather.mjs";
import { indexIds, isId, isVector, requireValid } from "./road-map.mjs";

const kinds = new Set(["oil", "water", "other"]);
const fields = new Set(["id", "kind", "min_m", "max_m", "grip_scale", "source_agent_id"]);

export function prepareSurfacePatches(current, rows, cleared, events) {
  const ids = indexIds(rows, "surface patch");
  requireValid(Array.isArray(cleared) && new Set(cleared).size === cleared.length &&
    Array.from(cleared).every(id => current.has(id) && !ids.has(id)), "Invalid surface patch clearance");
  if (!rows.length && !cleared.length) return current;
  const next = new Map(current);
  for (const row of rows) {
    const { id, kind, min_m, max_m, grip_scale, source_agent_id } = row;
    requireValid(Object.keys(row).every(field => fields.has(field)) && kinds.has(kind) &&
      isVector(min_m) && isVector(max_m) && min_m.every((value, axis) => value < max_m[axis]) &&
      Number.isFinite(grip_scale) && grip_scale > 0 && grip_scale <= 1 &&
      (source_agent_id === undefined || isId(source_agent_id)), `Invalid surface patch ${id}`);
    const patch = { id, kind, min_m: [...min_m], max_m: [...max_m], grip_scale,
      ...(source_agent_id !== undefined && { source_agent_id }) };
    events.push({ type: "surface_patch_applied", patch_id: id, kind, updated: next.has(id) });
    next.set(id, patch);
  }
  for (const id of cleared) {
    events.push({ type: "surface_patch_cleared", patch_id: id, kind: next.get(id).kind });
    next.delete(id);
  }
  return next;
}

export function surfaceGripAt(patches, from, to) {
  const displacement = to?.map((value, axis) => value - from[axis]);
  let grip = 1;
  for (const patch of patches.values()) {
    if (patch.grip_scale < grip && (contains(patch, from) || displacement && clippedSegmentInterval(patch, from, displacement))) {
      grip = patch.grip_scale;
    }
  }
  return grip;
}
