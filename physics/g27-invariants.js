// G27 phase 1b (plan R27): the test-only runtime invariant, the census backstop. It runs only in worlds whose behaviour flag resolved to
// "off", and only under JUNCTION_G27_INVARIANTS=record or =throw. It never changes a value; entry points never set the variable (R1).
//
// Three checks per agent per tick:
//   (a) no tick deceleration exceeds the exact capability used for that tick's floor (+ tolerance);
//   (b) no position moves without matching speed. The comparison is route-invariant: it is made only when the route identity, the offset
//       frame and the lane are the same before and after the tick, and it requires position(after) - position(before) = speed(after) * dt
//       (the kernel advances at the speed it returns), within the tolerance;
//   (c) a step that is not an overrun never plans into contact: plannedSpeed * dt <= contactRoom + tolerance (N7). It runs only when the
//       engine supplies a finite contactRoom (Task 7 does; before that the check is skipped).
// Each check is skipped when a named INVARIANT_EXEMPT_STATES predicate matches (by agent state, not by this tick's events alone).

const GLOBAL_PROCESS = globalThis.process;

/** "off" (default), "record" or "throw". Anything else throws, so a misspelt value cannot silently turn the checks off. */
export function invariantMode() {
  const value = GLOBAL_PROCESS?.env?.JUNCTION_G27_INVARIANTS;
  if (value === undefined || value === "" || value === "off") return "off";
  if (value === "record" || value === "throw") return value;
  throw new Error(`JUNCTION_G27_INVARIANTS must be off, record or throw, got ${JSON.stringify(value)}`);
}

const hasEvent = (events, ...types) => (events ?? []).some(event => types.includes(event.type));

// before and after are { speed, position, routeId, laneId, offsetFrame, laneChange, waitingTransfer, limit, openEpisode, roadIncidentContact,
// physicsHandover }. `before` is null for an agent admitted, restored or imported this tick.
const exempt = (name, checks, applies) => Object.freeze({ name, checks: Object.freeze(checks), applies });

export const INVARIANT_EXEMPT_STATES = Object.freeze([
  // finishLaneChange rescales the position onto the target route and remaps the lane on the END tick only (corridor-lane-change.mjs
  // finishLaneChange: it clears `laneChange` and pushes `lane_change_end`). A tick in the middle of a manoeuvre is checked like any other.
  exempt("laneChangeEnd", ["a", "b"], (before, after, events) => Boolean(before?.laneChange && !after?.laneChange) || hasEvent(events, "lane_change_end")),
  // an in-box waiting transfer moves position on a clock, not on speed, and ends at rest (corridor-waiting-transfer.mjs)
  // (state-wide on purpose, plan R27; both box_transfer_start and box_transfer_end are emitted by corridor-waiting-transfer.mjs)
  exempt("waitingTransfer", ["a", "b", "c"], (before, after, events) => Boolean(before?.waitingTransfer || after?.waitingTransfer) ||
    hasEvent(events, "box_transfer_start", "box_transfer_end")),
  // reroute, vehicle re-entry and parking-leg changes: the route identity changed
  exempt("routeChanged", ["a", "b", "c"], (before, after, events) => (before !== null && after !== null && before.routeId !== after.routeId) ||
    hasEvent(events, "route_changed", "vehicle_reentry")),
  // the boundary limit freeze: the position is held at `limit` while the agent has an open overrun episode
  exempt("limitFrozen", ["b"], (before, after) => Boolean(after?.openEpisode) && after.position === after.limit),
  // physics takeover and return (the cosim physics path); the returned vehicle starts at speed 0. The engine emits `vehicle_physics_return`
  // and `pedestrian_physics_return`; `physics_return` (an applied-action reason only) and `physics_takeover` (an interruptTransit reason only)
  // are reserved, not emitted as events yet.
  exempt("physicsHandover", ["a", "b", "c"], (before, after, events) => Boolean(before?.physicsHandover || after?.physicsHandover) ||
    hasEvent(events, "vehicle_physics_return", "pedestrian_physics_return", "physics_return", "physics_takeover")),
  // admission, restore, flow import, removal and route-end exit. `despawn` and `spawn` are emitted (a spawn is an admission,
  // which is not checked: there is no `before`); `flow_restore` and `flow_import` are reserved, not emitted yet (restore and import enter
  // as an admission, `before === null`)
  exempt("admittedRestoredRemovedOrExited", ["a", "b", "c"], (before, after, events) => before === null || after === null ||
    hasEvent(events, "spawn", "despawn", "flow_restore", "flow_import")),
  // Ruling 1b-AA (census table 3 row 3.1): C-58 road_failure_hold is an exempt contact state: an overlap with a road incident is a body
  // that was already hit, so the vehicle's stop is a contact result, not a braking decision. The collision event itself is Task 7's.
  exempt("roadIncidentContact", ["a", "b", "c"], (before, after) => Boolean(before?.roadIncidentContact || after?.roadIncidentContact)),
]);

const recorded = [];
/** The hits recorded in this process by "record" mode, oldest first. */
export const recordedInvariantHits = () => recorded.slice();
export const clearRecordedInvariantHits = () => { recorded.length = 0; };

function note(mode, hit) {
  if (mode === "throw") throw new Error(`G27 invariant: ${hit.agentId} tick ${hit.tick}: ${hit.check}`);
  recorded.push(hit);
  const path = GLOBAL_PROCESS?.env?.JUNCTION_G27_INVARIANTS_LOG;
  if (path) GLOBAL_PROCESS.getBuiltinModule("node:fs").appendFileSync(path, `${JSON.stringify(hit)}\n`);
}

/**
 * Checks one agent's tick. Returns the list of hits ([] when clean, or when the mode is "off"). "throw" mode throws on the first hit;
 * "record" appends every hit and never throws. It reads its arguments and changes nothing.
 */
export function checkLongitudinalInvariant({ agentId, tick, before, after, dt, capability, plannedSpeed, contactRoom, overrun,
  eventsForAgent, tolerance = 1e-9, mode = invariantMode() }) {
  if (mode === "off") return [];
  const skipped = new Set();
  const exemptions = [];
  for (const state of INVARIANT_EXEMPT_STATES) {
    if (!state.applies(before, after, eventsForAgent)) continue;
    exemptions.push(state.name);
    for (const check of state.checks) skipped.add(check);
  }
  const found = [];
  if (before !== null && after !== null) {
    if (!skipped.has("a") && Number.isFinite(capability) && (before.speed - after.speed) / dt > capability + tolerance) found.push("a");
    if (!skipped.has("b") && before.routeId === after.routeId && before.offsetFrame === after.offsetFrame && before.laneId === after.laneId &&
        Math.abs(after.position - before.position - after.speed * dt) > tolerance) found.push("b");
    if (!skipped.has("c") && !overrun && Number.isFinite(contactRoom) && Number.isFinite(plannedSpeed) &&
        plannedSpeed * dt > contactRoom + tolerance) found.push("c");
  }
  const hits = found.map(check => ({ agentId, tick, check, before, after }));
  for (const hit of hits) note(mode, hit);
  return hits;
}
