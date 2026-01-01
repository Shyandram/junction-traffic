// G12 F0, Task 5: the lane-permission layer (spec §6.3 F-06, F-27; §6.6 F-26). One entry per lane, class and source; the
// priority is temporary > posted > legal_default (管制規則 §8 第 1 項本文). F0 resolves the static layer only. An entry with a
// time window is valid data but not static; the windows (F-24, F-26) land later.
//
// Interpretations, all [選擇] unless noted:
//   - The large-vehicle rule counts THROUGH lanes (F0-T5, review I1). For a through lane the rank is `through_index` when the
//     lane carries one (freeway-elements.mjs section lanes do), else `index`. A section `index` also counts the added lanes on
//     the right, so it is not a through-lane rank. 0 is the outermost (right) through lane. After a lane drop the surviving
//     through lanes keep their original `through_index`; this module does not re-rank them.
//   - Roles acceleration, deceleration, auxiliary, climbing and ramp are all "ramp-type" lanes: they take the through-lane-0
//     values (the brief names the one-lane ramp, acceleration and deceleration lanes; auxiliary and climbing lanes are the
//     same kind of added outer lane in freeway-elements.mjs, so they follow the same rule, and a posted entry overrides it).
//   - Windows are half-open [from_tick, until_tick); an entry without a window covers every tick (F0-T5c). Two entries with the
//     same lane, class and source conflict when their values or no_change sets differ and their windows overlap in time.
//   - `no_change` comes from the winning source only: a temporary entry without no_change hides a posted no_change for the same
//     lane and class (F-07/F-09 consumers read the resolved layer).
//   - `lowerAllowedTypes` returns class ids verbatim, so run classes must be the engine's vehicle-type ids (and valid ids for
//     `allowed_types`, research/road-map.mjs); Task 8+ owns that mapping. An empty result is valid (no type may use the lane).
//   - `lowerAllowedTypes` throws for a run class the lane has no entry for, rather than guessing allowed or prohibited.

export const PERMISSION_CLASSES = Object.freeze(['car', 'heavy_vehicle', 'articulated_vehicle', 'bus', 'motorcycle', 'heavy_motorcycle']); // R23
const LARGE = Object.freeze(['heavy_vehicle', 'articulated_vehicle', 'bus']); // [假設, spec §6.3 F-06]
const VALUES = Object.freeze(['allowed', 'overtake_only', 'prohibited']);
const SOURCES = Object.freeze(['temporary', 'posted', 'legal_default']); // highest priority first
const SIDES = Object.freeze(['left', 'right']);
const RAMP_TYPE_ROLES = Object.freeze(['ramp', 'acceleration', 'deceleration', 'auxiliary', 'climbing']);
const ROAD_KINDS = Object.freeze(['freeway', 'expressway']);

function fail(message) {
  throw new Error(message);
}

function noChangeKey(entry) {
  return [...(entry.no_change ?? [])].sort().join(',');
}

// Half-open [from_tick, until_tick); no window means every tick (F0-T5c).
function overlaps(a, b) {
  const aFrom = a.window?.from_tick ?? -Infinity;
  const aUntil = a.window?.until_tick ?? Infinity;
  const bFrom = b.window?.from_tick ?? -Infinity;
  const bUntil = b.window?.until_tick ?? Infinity;
  return aFrom < bUntil && bFrom < aUntil;
}

// Throws when two entries share lane, class and source, overlap in time, and differ in value or no_change.
function checkConflicts(entries) {
  const groups = new Map();
  for (const e of entries) {
    const key = `${e.lane_id}/${e.vehicle_class}/${e.source}`;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [e]);
      continue;
    }
    for (const prev of group) {
      if (overlaps(prev, e) && (prev.value !== e.value || noChangeKey(prev) !== noChangeKey(e))) fail(`Conflicting permission entries: ${key}`);
    }
    group.push(e);
  }
}

function checkEntryShape(e) {
  if (e === null || typeof e !== 'object') fail('Permission entry must be an object');
  if (typeof e.lane_id !== 'string' && typeof e.lane_id !== 'number') fail('Permission entry needs a lane_id');
  if (!PERMISSION_CLASSES.includes(e.vehicle_class)) fail(`Unknown vehicle class: ${e.vehicle_class}`);
  if (!VALUES.includes(e.value)) fail(`Invalid permission value: ${e.value}`);
  if (!SOURCES.includes(e.source)) fail(`Invalid permission source: ${e.source}`);
  if (e.no_change !== undefined) {
    if (!Array.isArray(e.no_change) || e.no_change.some((s) => !SIDES.includes(s)) || new Set(e.no_change).size !== e.no_change.length) {
      fail(`Invalid no_change on ${e.lane_id}/${e.vehicle_class}: expected a list of distinct values from left, right`);
    }
  }
  if (e.window !== undefined) {
    const w = e.window;
    if (w === null || typeof w !== 'object' || !Number.isInteger(w.from_tick) || !Number.isInteger(w.until_tick) || !(w.from_tick < w.until_tick)) {
      fail(`Invalid window on ${e.lane_id}/${e.vehicle_class}: from_tick and until_tick must be integers with from_tick < until_tick`);
    }
  }
}

export function legalDefaultPermissions({ lanes, road_kind } = {}) {
  if (!ROAD_KINDS.includes(road_kind)) fail(`Invalid road_kind: ${road_kind}; expected one of ${ROAD_KINDS.join(', ')}`);
  if (!Array.isArray(lanes)) fail('lanes must be an array');
  const ids = new Set();
  const out = [];
  const add = (lane_id, vehicle_class, value) => out.push({ lane_id, vehicle_class, value, source: 'legal_default' });
  // Through-lane-0 values, which ramp-type lanes copy.
  const throughValue = (cls, index) => {
    if (cls === 'car') return 'allowed';
    if (LARGE.includes(cls)) return index === 0 ? 'allowed' : index === 1 ? 'overtake_only' : 'prohibited'; // 管制規則 §8 第 1 項第 1、2 款
    if (cls === 'motorcycle') return 'prohibited'; // §19 第 1 項第 4 款
    // heavy_motorcycle: closed on a freeway unless an announced section is entered as `posted` (§2-1 第 1 項); open on an expressway (§2-1 第 2 項)
    return road_kind === 'expressway' ? 'allowed' : 'prohibited';
  };
  for (const lane of lanes) {
    if (typeof lane?.id !== 'string' && typeof lane?.id !== 'number') fail('Every lane needs an id');
    if (ids.has(lane.id)) fail(`Duplicate lane id: ${lane.id}`);
    ids.add(lane.id);
    if (!Number.isInteger(lane.index) || lane.index < 0) fail(`Invalid lane index on ${lane.id}: ${lane.index}`);
    if (lane.role === 'shoulder') {
      for (const cls of PERMISSION_CLASSES) add(lane.id, cls, 'prohibited'); // §9 第 1 項第 2 款
    } else if (lane.role === 'through') {
      const rank = lane.through_index ?? lane.index;
      if (!Number.isInteger(rank) || rank < 0) fail(`Invalid through-lane rank on ${lane.id}: ${rank}`);
      for (const cls of PERMISSION_CLASSES) add(lane.id, cls, throughValue(cls, rank));
    } else if (RAMP_TYPE_ROLES.includes(lane.role)) {
      for (const cls of PERMISSION_CLASSES) add(lane.id, cls, throughValue(cls, 0));
    } else {
      fail(`Unknown lane role: ${lane.role}`);
    }
  }
  return out;
}

export function resolveStaticPermissions(entries) {
  if (!Array.isArray(entries)) fail('entries must be an array');
  for (const e of entries) {
    checkEntryShape(e);
    if (e.window !== undefined) fail('Time-windowed permissions are not static (F-24/F-26 windows land later)');
  }
  checkConflicts(entries);
  const best = new Map(); // lane -> class -> entry of the highest-priority source seen so far
  for (const e of entries) {
    let byClass = best.get(e.lane_id);
    if (byClass === undefined) best.set(e.lane_id, (byClass = new Map()));
    const prev = byClass.get(e.vehicle_class);
    if (prev === undefined || SOURCES.indexOf(e.source) < SOURCES.indexOf(prev.source)) byClass.set(e.vehicle_class, e);
  }
  const resolved = new Map();
  for (const [lane, byClass] of best) {
    const m = new Map();
    for (const [cls, e] of byClass) m.set(cls, { value: e.value, no_change: new Set(e.no_change ?? []), source: e.source });
    resolved.set(lane, m);
  }
  return resolved;
}

export function validatePermissionLayer(entries, laneIds) {
  if (!Array.isArray(entries)) fail('entries must be an array');
  const known = new Set(laneIds);
  for (const e of entries) {
    checkEntryShape(e);
    if (!known.has(e.lane_id)) fail(`Unknown lane in permission entry: ${e.lane_id}`);
  }
  checkConflicts(entries);
}

// R3: 「只可為超車暫時使用」 lowers to allowed, so only `prohibited` drops a class.
export function lowerAllowedTypes(resolved, laneId, runClasses) {
  const lane = resolved.get(laneId);
  if (lane === undefined) fail(`Unknown lane: ${laneId}`);
  return runClasses.filter((cls) => {
    const p = lane.get(cls);
    if (p === undefined) fail(`No permission for class ${cls} on lane ${laneId}`);
    return p.value !== 'prohibited';
  });
}
