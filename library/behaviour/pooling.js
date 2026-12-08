// D7c phase-1 form: a lookup over pooling levels, with no estimation. Shrinkage between levels is S4 fitting and is not implemented.
// A lookup tries the vehicle class, then its group, then "all", then "prior", and reports the level that answered.

export const GROUPS = Object.freeze({
  two_wheel: Object.freeze(["motorcycle", "bicycle"]),
  light_four_wheel: Object.freeze(["car"]),
  heavy: Object.freeze(["bus", "heavy_vehicle", "articulated_vehicle"]),
});

export const LEVELS = Object.freeze(["class", "group", "all", "prior"]);

export function groupOf(classId) {
  for (const group of Object.keys(GROUPS)) if (GROUPS[group].includes(classId)) return group;
  throw new Error(`no pooling group for class "${classId}"`);
}

// The (level, key) pairs a lookup for classId visits, in order.
export function lookupChain(classId) {
  return [["class", classId], ["group", groupOf(classId)], ["all", "all"], ["prior", "prior"]];
}
