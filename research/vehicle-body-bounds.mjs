import { isRecord, isVector, requireValid } from "./road-map.mjs";

export function validateBodyBounds(bounds, id) {
  requireValid(isRecord(bounds) && Object.keys(bounds).length === 2 && isVector(bounds.min) && isVector(bounds.max) &&
    bounds.min.every((value, axis) => Number.isFinite(bounds.max[axis] - value) && bounds.max[axis] > value),
  `Invalid vehicle body bounds: ${id}`);
  return bounds;
}

export function bodyBoundsFor(actor, height = actor.height_m ?? 1.5) {
  if (actor.body_bounds_m !== undefined) return validateBodyBounds(actor.body_bounds_m, actor.id);
  return { min: [-actor.length_m / 2, -actor.width_m / 2, 0], max: [actor.length_m / 2, actor.width_m / 2, height] };
}
