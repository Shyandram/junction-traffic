// Live traffic rules for the sandbox, edited from the Studio toolbar while the simulation runs (like a city
// builder's traffic tools). Everything defaults to the scene as built; a rule only changes behaviour once set.
//
//   rules = {
//     junctions: { [junctionId]: {
//       signals: "on" | "off",            // switch a signalized junction to signs (its groups report "off")
//       signs: { [incomingLaneId]: "priority" | "none" | "yield" | "stop" },  // used where no signal runs
//       blockBox: true,                    // false: drivers may enter even when they cannot clear the junction
//       turnOnRed: false,                  // right turn after a full stop at red, yielding to everyone
//       pedestrians: true,                 // false: no one starts crossing at this junction's crosswalks
//       timing: { steps: [{ groups: [groupId…], green: s }], yellow: s, allRed: s },  // fixed-time plan
//     } },
//     movements: { [movementId]: false }, // lane connection removed: routes avoid it, approaching drivers reroute
//     lanes: { [laneId]: { speed_mps?: number, types?: [type…] } },
//     directors: { [directorId]: {         // flaggers and police officers (directors.js; spec §4.1)
//       role: "flagger" | "police", kind: "segment" | "junction",
//       lane_id, s_m,                                  // segment: the obstruction picked (lane and arc length on it);
//                                                      //   directors.js derives the zone (lines, stands) from it
//       entry_shift_m, exit_shift_m,                   // segment: fine-tuning of the A entry and A exit lines, metres
//                                                      //   along A's direction of travel (negative: further upstream)
//       junction_id,                                   // junction: a detected J#
//       position_m, yaw_rad, params: { … }, placed_tick,
//     } | { suppressed: true } },          // an automatic flagger withdrawn; an entry is replaced whole, null deletes
//   }
//
// Junctions are found from the map: movements that share an incoming or outgoing lane or cross each other.

const SIGN_RANK = { priority: 2, none: 1, yield: 0, stop: 0 };
export const VEHICLE_TYPES = ["car", "motorcycle", "heavy_vehicle"];
const WALK_CLEARANCE = 4;

const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

export function turnOf(movement) {
  const path = movement.path_m;
  if (!(path?.length >= 2)) return "through";
  const start = Math.atan2(path[1][1] - path[0][1], path[1][0] - path[0][0]);
  const end = Math.atan2(path.at(-1)[1] - path.at(-2)[1], path.at(-1)[0] - path.at(-2)[0]);
  const turn = wrap(end - start);
  if (Math.abs(turn) < 0.5) return "through";
  if (Math.abs(turn) > 2.7) return "uturn";
  return turn < 0 ? "right" : "left";
}

function programTotal(program) {
  return program.cycle.reduce((sum, [, duration]) => sum + duration, 0);
}

function stateAt(program, t) {
  const total = programTotal(program);
  let u = ((t + (program.offset ?? 0)) % total + total) % total;
  for (const [state, duration] of program.cycle) {
    if (u < duration) return state;
    u -= duration;
  }
  return program.cycle.at(-1)[0];
}

// A fixed-time plan read back from the scene's programs: one step per distinct set of green vehicle groups
// (clearance intervals in between become the yellow and all-red times). Walk groups join the step they overlap.
export function stepsFromPrograms(vehicleGroups, walkGroups, programs) {
  const known = vehicleGroups.filter(id => programs[id]);
  if (!known.length) return null;
  const total = Math.max(...known.map(id => programTotal(programs[id])));
  const sample = 0.25;
  const steps = [];
  let current = null;
  let clearance = 0;
  let clearances = [];
  for (let t = 0; t < total - 1e-9; t += sample) {
    const greens = known.filter(id => stateAt(programs[id], t + sample / 2) === "green");
    const key = greens.join("|");
    if (!greens.length) {
      clearance += sample;
      current = null;
      continue;
    }
    if (clearance > 0) { clearances.push(clearance); clearance = 0; }
    if (current?.key === key) current.green += sample;
    else steps.push(current = { key, groups: greens, green: sample, from: t });
  }
  if (clearance > 0) clearances.push(clearance);
  // A step split by the cycle wrap is one step.
  if (steps.length > 1 && steps[0].key === steps.at(-1).key && steps[0].from === 0 && clearance === 0) {
    steps[0].green += steps.pop().green;
  }
  for (const id of walkGroups) {
    if (!programs[id]) continue;
    let best = null, bestOverlap = 0;
    for (const step of steps) {
      let overlap = 0;
      for (let t = step.from; t < step.from + step.green; t += sample) if (stateAt(programs[id], t + sample / 2) === "green") overlap++;
      if (overlap > bestOverlap) { bestOverlap = overlap; best = step; }
    }
    if (best) best.groups.push(id);
  }
  const meanClearance = clearances.length ? clearances.reduce((a, b) => a + b, 0) / clearances.length : 5;
  const yellow = Math.min(4, Math.max(2, Math.round(meanClearance * 0.6)));
  return {
    steps: steps.map(step => ({ groups: step.groups, green: Math.round(step.green) })),
    yellow, allRed: Math.max(0, Math.round(meanClearance - yellow)),
  };
}

// Signal programs ({ cycle: [[state, s]…], offset }) for every group of a fixed-time plan, starting at `start`.
export function programsFromTiming(timing, vehicleGroups, walkGroups, start = 0) {
  const steps = timing.steps.filter(step => step.green > 0);
  const yellow = Math.max(0, timing.yellow ?? 3);
  const allRed = Math.max(0, timing.allRed ?? 2);
  const groups = new Set([...vehicleGroups, ...walkGroups]);
  const walk = new Set(walkGroups);
  const programs = {};
  for (const id of groups) {
    const cycle = [];
    const push = (state, duration) => {
      if (duration <= 0) return;
      if (cycle.length && cycle.at(-1)[0] === state) cycle.at(-1)[1] += duration;
      else cycle.push([state, duration]);
    };
    steps.forEach((step, k) => {
      const here = step.groups.includes(id);
      const next = steps[(k + 1) % steps.length].groups.includes(id) && steps.length > 1;
      if (walk.has(id)) {
        if (!here) push("red", step.green + yellow + allRed);
        else if (next) push("green", step.green + yellow + allRed);
        else {
          const green = Math.max(4, step.green - 6);
          push("green", green);
          push("yellow", Math.min(WALK_CLEARANCE, step.green + yellow + allRed - green));
          push("red", step.green + yellow + allRed - green - Math.min(WALK_CLEARANCE, step.green + yellow + allRed - green));
        }
        return;
      }
      if (!here) push("red", step.green + yellow + allRed);
      else if (next) push("green", step.green + yellow + allRed);
      else { push("green", step.green); push("yellow", yellow); push("red", allRed); }
    });
    if (!cycle.length) cycle.push(["red", 1]);
    programs[id] = { cycle, offset: -start };
  }
  return programs;
}

export class TrafficRules {
  constructor(world) {
    this.world = world;
    this.rules = { junctions: {}, movements: {}, lanes: {}, directors: {} };
    this.version = 0;
    this.detect();
  }

  // --- junctions from the map ----------------------------------------------------------------------

  detect() {
    const world = this.world;
    const movements = [...world.movements.values()].filter(movement => movement.path_m?.length >= 2);
    const parent = new Map(movements.map(movement => [movement.id, movement.id]));
    const find = id => {
      while (parent.get(id) !== id) { parent.set(id, parent.get(parent.get(id))); id = parent.get(id); }
      return id;
    };
    const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    const byIncoming = new Map(), byOutgoing = new Map();
    for (const movement of movements) {
      const a = byIncoming.get(movement.incoming_lane_id);
      if (a) union(a, movement.id); else byIncoming.set(movement.incoming_lane_id, movement.id);
      const b = byOutgoing.get(movement.outgoing_lane_id);
      if (b) union(b, movement.id); else byOutgoing.set(movement.outgoing_lane_id, movement.id);
      for (const conflict of world.conflicts.get(movement.id) ?? []) if (parent.has(conflict.other)) union(movement.id, conflict.other);
    }
    const clusters = new Map();
    for (const movement of movements) {
      const root = find(movement.id);
      if (!clusters.has(root)) clusters.set(root, []);
      clusters.get(root).push(movement);
    }
    this.junctions = [];
    this.junctionOfMovement = new Map();
    this.junctionOfLane = new Map(); // incoming lane → junction
    this.junctionOfGroup = new Map();
    this.junctionOfCrosswalk = new Map();
    const groups = world.map.signal_groups ?? [];
    const stopLane = new Map((world.map.stop_lines ?? []).map(stop => [stop.id, stop.lane_id]));
    let index = 1;
    for (const list of clusters.values()) {
      const points = list.flatMap(movement => movement.path_m);
      const center = [0, 1, 2].map(k => points.reduce((sum, point) => sum + (point[k] ?? 0), 0) / points.length);
      const incoming = [...new Set(list.map(movement => movement.incoming_lane_id))];
      const ids = new Set(list.map(movement => movement.id));
      const junction = { id: `J${index++}`, center, movementIds: [...ids], incoming, vehicleGroups: [], walkGroups: [], crosswalks: [] };
      for (const group of groups) {
        const hit = (group.movement_ids ?? []).some(id => ids.has(id)) ||
          (group.stop_line_ids ?? []).some(id => incoming.includes(stopLane.get(id)));
        if (hit) junction.vehicleGroups.push(group.id);
      }
      for (const movement of list) this.junctionOfMovement.set(movement.id, junction);
      for (const lane of incoming) this.junctionOfLane.set(lane, junction);
      for (const id of junction.vehicleGroups) this.junctionOfGroup.set(id, junction);
      this.junctions.push(junction);
    }
    // Crosswalks (and their walk groups) belong to the nearest junction within 45 m.
    for (const [id, walk] of world.crosswalks) {
      const mid = [(walk.line[0][0] + walk.line[1][0]) / 2, (walk.line[0][1] + walk.line[1][1]) / 2];
      let best = null, bestDistance = 45;
      for (const junction of this.junctions) {
        const distance = Math.hypot(junction.center[0] - mid[0], junction.center[1] - mid[1]);
        if (distance < bestDistance) { bestDistance = distance; best = junction; }
      }
      if (!best) continue;
      best.crosswalks.push(id);
      this.junctionOfCrosswalk.set(id, best);
      const group = walk.crossing.signal_group_id;
      if (group && !best.vehicleGroups.includes(group) && !best.walkGroups.includes(group)) {
        best.walkGroups.push(group);
        this.junctionOfGroup.set(group, best);
      }
    }
    for (const junction of this.junctions) {
      junction.signalized = junction.vehicleGroups.some(id => world.signals[id]);
      junction.baseTiming = junction.signalized ? stepsFromPrograms(junction.vehicleGroups, junction.walkGroups, world.signals) : null;
    }
  }

  // --- applying edits ------------------------------------------------------------------------------

  // Merge a patch ({ junctions: { J1: { signs: { lane: "stop" } } }, movements: {...}, lanes: {...}, directors: {...} });
  // null deletes.
  apply(patch = {}) {
    const merge = (target, source) => {
      for (const [key, value] of Object.entries(source ?? {})) {
        if (value === null) delete target[key];
        else if (typeof value === "object" && !Array.isArray(value)) merge(target[key] ??= {}, value);
        else target[key] = value;
      }
    };
    const timingBefore = JSON.stringify(Object.fromEntries(Object.entries(this.rules.junctions).map(([id, j]) => [id, j.timing ?? null])));
    merge(this.rules, patch);
    for (const [id, junction] of Object.entries(this.rules.junctions)) {
      if (patch.junctions?.[id]?.timing) junction.timing = structuredClone(patch.junctions[id].timing); // replace, not merge, step lists
    }
    // A director entry is replaced whole (spec §4.1), like timing; null has deleted it above.
    for (const [id, entry] of Object.entries(patch.directors ?? {})) if (entry !== null) this.rules.directors[id] = structuredClone(entry);
    const timingAfter = JSON.stringify(Object.fromEntries(Object.entries(this.rules.junctions).map(([id, j]) => [id, j.timing ?? null])));
    if (timingBefore !== timingAfter) this.rebuildPrograms(patch);
    this.version++;
    this.world.onRulesChanged?.();
  }

  replace(rules) {
    this.rules = { junctions: {}, movements: {}, lanes: {}, directors: {} };
    this.world.restorePrograms?.();
    this.apply(structuredClone(rules ?? {}));
  }

  rebuildPrograms(patch) {
    const world = this.world;
    for (const junction of this.junctions) {
      const timing = this.rules.junctions[junction.id]?.timing;
      const changed = patch.junctions?.[junction.id]?.timing !== undefined;
      if (!changed) continue;
      const programs = timing?.steps?.length
        ? programsFromTiming(timing, junction.vehicleGroups, junction.walkGroups, world.time)
        : Object.fromEntries([...junction.vehicleGroups, ...junction.walkGroups].map(id => [id, world.baseSignals[id]]).filter(([, p]) => p));
      for (const [id, program] of Object.entries(programs)) world.signals[id] = program;
    }
    world.signalPrograms = Object.entries(world.signals);
  }

  // --- queries used by the engine ------------------------------------------------------------------

  junctionRule(junction) {
    return junction ? this.rules.junctions[junction.id] ?? null : null;
  }

  // True when the junction's lights are switched off (its groups then report "off").
  signalsOff(junction) {
    return !!junction?.signalized && this.junctionRule(junction)?.signals === "off";
  }

  groupOff(groupId) {
    return this.signalsOff(this.junctionOfGroup.get(groupId));
  }

  // Sign on an incoming lane; signs only count where no signal is running.
  sign(laneId) {
    const junction = this.junctionOfLane.get(laneId);
    if (!junction) return "none";
    if (this.world.directors?.policeAt(junction.id)) return "none"; // an officer directs: signs do not count (spec §6.2)
    if (junction.signalized && !this.signalsOff(junction)) return "none";
    return this.junctionRule(junction)?.signs?.[laneId] ?? "none";
  }

  rank(movementId) {
    const movement = this.world.movements.get(movementId);
    return SIGN_RANK[movement ? this.sign(movement.incoming_lane_id) : "none"] ?? 1;
  }

  blockBox(movementId) {
    return this.junctionRule(this.junctionOfMovement.get(movementId))?.blockBox !== false;
  }

  turnOnRed(laneId) {
    return this.junctionRule(this.junctionOfLane.get(laneId))?.turnOnRed === true;
  }

  crossingAllowed(crosswalkId) {
    return this.junctionRule(this.junctionOfCrosswalk.get(crosswalkId))?.pedestrians !== false;
  }

  movementAllowed(movementId) {
    return this.rules.movements[movementId] !== false;
  }

  speedLimit(lane) {
    const rule = this.rules.lanes[lane?.id];
    if (Number.isFinite(rule?.speed_mps)) return rule.speed_mps;
    return Number.isFinite(lane?.speed_limit_mps) ? lane.speed_limit_mps : null;
  }

  // Only restrictions set from the toolbar are enforced (the map's allowed_types stay informational, as before).
  laneAllows(laneId, type) {
    const rule = this.rules.lanes[laneId]?.types;
    return rule ? rule.includes(type) : true;
  }

  // Whether a lane sequence may be driven by `type` under the current rules.
  routeAllowed(laneIds, type) {
    for (let i = 0; i < laneIds.length; i++) {
      if (type && !this.laneAllows(laneIds[i], type)) return false;
      if (i + 1 < laneIds.length) {
        const movement = this.world.movementBetween(laneIds[i], laneIds[i + 1]);
        if (movement && !this.movementAllowed(movement.id)) return false;
      }
    }
    return true;
  }

  // --- description for the Studio tools ------------------------------------------------------------

  describe() {
    const world = this.world;
    const junctions = this.junctions.map(junction => ({
      id: junction.id, center: junction.center, signalized: junction.signalized,
      vehicleGroups: junction.vehicleGroups, walkGroups: junction.walkGroups, crosswalks: junction.crosswalks,
      baseTiming: junction.baseTiming,
      approaches: junction.incoming.map(laneId => {
        const lane = world.lanes.get(laneId);
        const line = lane?.centerline_m ?? [[0, 0, 0], [1, 0, 0]];
        const end = line.at(-1), before = line.at(-2) ?? line[0];
        return {
          lane_id: laneId, point: end, yaw: Math.atan2(end[1] - before[1], end[0] - before[0]), width_m: lane?.width_m ?? 3.5,
          movements: junction.movementIds.map(id => world.movements.get(id)).filter(movement => movement.incoming_lane_id === laneId)
            .map(movement => ({ id: movement.id, outgoing_lane_id: movement.outgoing_lane_id, turn: turnOf(movement), path: movement.path_m })),
        };
      }),
    }));
    const lanes = world.map.lanes.filter(lane => lane.centerline_m?.length >= 2).map(lane => {
      const line = lane.centerline_m;
      let total = 0;
      const cum = [0];
      for (let i = 1; i < line.length; i++) cum.push(total += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
      let i = cum.findIndex(value => value >= total / 2);
      if (i <= 0) i = 1;
      const t = (total / 2 - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
      const a = line[i - 1], b = line[i];
      return {
        id: lane.id, point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * t],
        yaw: Math.atan2(b[1] - a[1], b[0] - a[0]), length_m: total, width_m: lane.width_m ?? 3.5,
        speed_limit_mps: Number.isFinite(lane.speed_limit_mps) ? lane.speed_limit_mps : null,
        allowed_types: lane.allowed_types ?? VEHICLE_TYPES, line,
      };
    });
    const directing = this.world.directors?.describe();
    return { junctions, lanes, rules: this.rules, version: this.version,
      directors: directing?.directors ?? [], obstructions: directing?.obstructions ?? [] };
  }
}
