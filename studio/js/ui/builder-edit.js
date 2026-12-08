// Edit operations on the scenario file. Every function takes the current document and returns a new one (the argument is never
// changed); the caller wraps each one in a history entry (builder-history.js). Operations that can fail return
// { doc, ok: false, reason } with the document unchanged.
import { dist, polylineIntersections, polylineLength, projectOnPolyline, round3 } from "./builder-geom.js";
import { clone, DEFAULT_ROAD, defaultTurns, junctionAt, laneTurns, MIN_ROAD_M, nextId, nodeArms, nodeById, normalize, roadById, roadPoints } from "./builder-model.js";
import { VEHICLE_TYPES } from "../../builder/vehicles.mjs";

function done(doc, extra = {}) {
  const { doc: normalized, removed } = normalize(doc);
  return { ok: true, ...extra, doc: normalized, removed };
}
const fail = (doc, reason) => ({ ok: false, doc, reason });
const MAX_LANES = 6; // studio/builder/scenario.mjs LIMITS.lanes
const NEAR_NODE_M = 1;

// ---- splitting ----------------------------------------------------------------------------------------------------

function renameRoadAtNode(doc, node, from, to) {
  const junction = junctionAt(doc, node);
  if (!junction) return;
  for (const key of ["major_roads", "yield_roads", "stop_roads"]) if (junction.control[key]) junction.control[key] = junction.control[key].map(id => (id === from ? to : id));
  if (junction.corner_radii) {
    for (const [key, value] of Object.entries(junction.corner_radii)) {
      const renamed = key.split("|").map(id => (id === from ? to : id)).join("|");
      if (renamed !== key) { delete junction.corner_radii[key]; junction.corner_radii[renamed] = value; }
    }
  }
  for (const phase of junction.signal?.phases ?? []) for (const selector of phase.movements) if (selector.road === from) selector.road = to;
}

// Position on a road the ego or an event refers to (metres along the lane); the cut moves it onto the second half when it lies beyond.
// Lane stations of the forward direction run from the `from` node, those of the backward direction from the `to` node.
function moveRoadReferences(doc, road, secondId, cutS, total) {
  const fix = row => {
    if (row?.road !== road.id || row.s_m === undefined) return;
    if (row.kind === "pedestrian" || row.direction !== "backward") { if (row.s_m > cutS) { row.road = secondId; row.s_m = round3(row.s_m - cutS); } }
    else if (row.s_m > total - cutS) row.s_m = round3(row.s_m - (total - cutS));
    else row.road = secondId;
  };
  if (doc.ego) fix(doc.ego);
  for (const event of doc.events) fix(event);
}

// Cuts a road in two at the point of the road nearest to `point`, changing `work` in place (a copy the caller owns). A cut within
// MIN_ROAD_M of an end is that end's node instead. The first half keeps the road's id; the second half gets a new one.
function cutRoad(work, roadId, point) {
  const road = roadById(work, roadId);
  const points = roadPoints(work, road);
  const total = polylineLength(points);
  const found = projectOnPolyline(point, points);
  if (found.s < MIN_ROAD_M) return { nodeId: road.from, split: false, roads: [road.id] };
  if (total - found.s < MIN_ROAD_M) return { nodeId: road.to, split: false, roads: [road.id] };
  const nodeId = nextId(work, "n"), secondId = nextId(work, "r");
  const a = nodeById(work, road.from), b = nodeById(work, road.to);
  const z = round3((a.z ?? 0) + ((b.z ?? 0) - (a.z ?? 0)) * (found.s / total));
  work.nodes.push({ id: nodeId, x: round3(found.point[0]), y: round3(found.point[1]), z, kind: "junction" });
  const via = road.via ?? [];
  const second = { ...clone(road), id: secondId, from: nodeId, via: via.slice(found.index).map(p => [...p]) };
  const oldEnd = road.to;
  const original = clone(road);
  road.to = nodeId;
  road.via = via.slice(0, found.index).map(p => [...p]);
  work.roads.splice(work.roads.indexOf(road) + 1, 0, second);
  renameRoadAtNode(work, oldEnd, roadId, secondId);
  moveRoadReferences(work, original, secondId, found.s, total);
  return { nodeId, split: true, roads: [roadId, secondId] };
}

// Cuts a road in two. Returns { doc, nodeId, split, roads }; nothing changes when the cut is next to an end.
export function splitRoad(doc, roadId, point) {
  if (!roadById(doc, roadId)) return { ok: false, doc, reason: "no_road", nodeId: null, split: false, roads: [] };
  const next = clone(doc);
  const cut = cutRoad(next, roadId, point);
  return cut.split ? { ...done(next), ...cut } : { ok: true, doc, ...cut };
}

// ---- drawing ------------------------------------------------------------------------------------------------------

function roadNearPoint(doc, point, tolerance = 1e-3) {
  let best = null;
  for (const road of doc.roads) {
    const found = projectOnPolyline(point, roadPoints(doc, road));
    if (found.distance <= tolerance && (!best || found.distance < best.distance)) best = { road, distance: found.distance };
  }
  return best?.road ?? null;
}

function addNode(doc, point) {
  const id = nextId(doc, "n");
  doc.nodes.push({ id, x: round3(point[0]), y: round3(point[1]), z: 0, kind: "end" });
  return id;
}

// Adds one road drawn through `picks` (each { x, y, kind, nodeId?, roadId? } from snapPoint). A pick on a road cuts that road and
// joins there; a pick on a node joins the node; picks in the middle of free ground are bends. The road is also cut wherever it
// crosses an existing road, and the crossing becomes a junction node. So one drawn line can add several roads.
export function drawRoad(doc, picks, { road: props = {} } = {}) {
  if (picks.length < 2) return fail(doc, "too_few_points");
  const work = clone(doc);
  const stops = [];
  for (const [i, pick] of picks.entries()) {
    const ends = i === 0 || i === picks.length - 1;
    let nodeId = null;
    if (pick.kind === "node" && nodeById(work, pick.nodeId)) nodeId = pick.nodeId;
    else if (pick.kind === "road") {
      const target = roadNearPoint(work, [pick.x, pick.y]) ?? roadById(work, pick.roadId);
      if (target) nodeId = cutRoad(work, target.id, [pick.x, pick.y]).nodeId;
    }
    if (nodeId === null && ends) nodeId = addNode(work, [pick.x, pick.y]);
    if (nodeId !== null) stops.push({ i, nodeId });
  }
  const created = [];
  const skipped = [];
  for (let k = 1; k < stops.length; k++) {
    const [from, to] = [stops[k - 1], stops[k]];
    const a = nodeById(work, from.nodeId), b = nodeById(work, to.nodeId);
    const bends = picks.slice(from.i + 1, to.i).map(p => [p.x, p.y]);
    const piece = [[a.x, a.y], ...bends, [b.x, b.y]];
    const pieceLength = polylineLength(piece);
    if (from.nodeId === to.nodeId || pieceLength < MIN_ROAD_M) { skipped.push({ from: from.nodeId, to: to.nodeId, reason: "too_short" }); continue; }
    // crossings with the roads that exist now
    const crossings = [];
    for (const other of work.roads) {
      for (const hit of polylineIntersections(piece, roadPoints(work, other))) {
        if (hit.sA < 0.5 || pieceLength - hit.sA < 0.5) continue; // meets the piece at its own end
        crossings.push({ sA: hit.sA, point: hit.point });
      }
    }
    crossings.sort((x, y) => x.sA - y.sA);
    const cuts = [{ s: 0, nodeId: from.nodeId }];
    for (const crossing of crossings) {
      if (crossing.sA - cuts.at(-1).s < MIN_ROAD_M || pieceLength - crossing.sA < MIN_ROAD_M) continue;
      const target = roadNearPoint(work, crossing.point);
      if (!target) continue;
      const cut = cutRoad(work, target.id, crossing.point);
      if (cut.nodeId === cuts.at(-1).nodeId || cut.nodeId === to.nodeId) continue;
      cuts.push({ s: crossing.sA, nodeId: cut.nodeId });
    }
    cuts.push({ s: pieceLength, nodeId: to.nodeId });
    // interior vertices of the piece with their arc length
    const vertices = [];
    let run = 0;
    for (let v = 1; v < piece.length - 1; v++) { run += dist(piece[v - 1], piece[v]); vertices.push({ s: run, point: piece[v] }); }
    for (let c = 1; c < cuts.length; c++) {
      const [p, q] = [cuts[c - 1], cuts[c]];
      const start = nodeById(work, p.nodeId), end = nodeById(work, q.nodeId);
      const via = vertices.filter(v => v.s > p.s + 1e-6 && v.s < q.s - 1e-6).map(v => [round3(v.point[0]), round3(v.point[1])]);
      const length = polylineLength([[start.x, start.y], ...via, [end.x, end.y]]);
      if (p.nodeId === q.nodeId || length < MIN_ROAD_M) { skipped.push({ from: p.nodeId, to: q.nodeId, reason: "too_short" }); continue; }
      const id = nextId(work, "r");
      work.roads.push({ id, from: p.nodeId, to: q.nodeId, via, lanes: { ...DEFAULT_ROAD.lanes }, allowed_types: [...DEFAULT_ROAD.allowed_types], ...clone(props) });
      created.push(id);
    }
  }
  if (!created.length) return fail(doc, "too_short");
  return { ...done(work, { roads: created, skipped }) };
}

// ---- editing geometry ---------------------------------------------------------------------------------------------

export function mergeNodes(doc, keep, drop) {
  if (keep === drop || !nodeById(doc, keep) || !nodeById(doc, drop)) return fail(doc, "bad_nodes");
  const next = clone(doc);
  for (const road of next.roads) {
    if (road.from === drop) road.from = keep;
    if (road.to === drop) road.to = keep;
  }
  next.nodes = next.nodes.filter(node => node.id !== drop);
  next.junctions = next.junctions.filter(junction => junction.node !== drop);
  next.demand.entries = next.demand.entries.filter(entry => entry.node !== drop);
  return done(next);
}

// Moves a node. `into` (a node id, from snapping) merges the dragged node into that node instead.
export function moveNode(doc, nodeId, x, y, { into = null } = {}) {
  if (!nodeById(doc, nodeId)) return fail(doc, "no_node");
  if (into && into !== nodeId) return mergeNodes(doc, into, nodeId);
  const next = clone(doc);
  const node = nodeById(next, nodeId);
  node.x = round3(x);
  node.y = round3(y);
  return done(next);
}

export function moveVia(doc, roadId, index, x, y) {
  const next = clone(doc);
  const road = roadById(next, roadId);
  if (!road?.via?.[index]) return fail(doc, "no_via");
  road.via[index] = [round3(x), round3(y)];
  return done(next);
}

export function addVia(doc, roadId, point) {
  const road = roadById(doc, roadId);
  if (!road) return fail(doc, "no_road");
  const found = projectOnPolyline(point, roadPoints(doc, road));
  if (found.s < MIN_ROAD_M || polylineLength(roadPoints(doc, road)) - found.s < MIN_ROAD_M) return fail(doc, "too_close_to_end");
  const next = clone(doc);
  const target = roadById(next, roadId);
  target.via = [...(target.via ?? [])];
  target.via.splice(found.index, 0, [round3(found.point[0]), round3(found.point[1])]);
  return done(next, { index: found.index });
}

export function removeVia(doc, roadId, index) {
  const next = clone(doc);
  const road = roadById(next, roadId);
  if (!road?.via?.[index]) return fail(doc, "no_via");
  road.via.splice(index, 1);
  return done(next);
}

// ---- deleting -----------------------------------------------------------------------------------------------------

// selection: { roads: [id], nodes: [id] }. Deleting a node deletes the roads that end there. `removed` lists everything that goes
// with the selection (roads, nodes, junction settings, demand entries, events), so the interface can ask before it applies it.
export function deleteSelection(doc, selection) {
  const next = clone(doc);
  const roads = new Set(selection.roads ?? []);
  const nodes = new Set(selection.nodes ?? []);
  next.roads = next.roads.filter(road => !roads.has(road.id) && !nodes.has(road.from) && !nodes.has(road.to));
  next.nodes = next.nodes.filter(node => !nodes.has(node.id));
  const result = done(next);
  const kept = rows => new Set(rows.map(row => row.id));
  result.removed.roads = doc.roads.map(road => road.id).filter(id => !kept(result.doc.roads).has(id));
  result.removed.nodes = doc.nodes.map(node => node.id).filter(id => !kept(result.doc.nodes).has(id));
  return result;
}

export function describeRemoval(doc, selection) {
  const { removed } = deleteSelection(doc, selection);
  return removed;
}

// ---- road properties ----------------------------------------------------------------------------------------------

// patch keys: lanes { forward, backward }, lane_width_m, speed_limit_mps (null clears), allowed_types.
export function setRoad(doc, roadId, patch) {
  const next = clone(doc);
  const road = roadById(next, roadId);
  if (!road) return fail(doc, "no_road");
  if (patch.lanes) {
    const lanes = { ...road.lanes, ...patch.lanes };
    for (const key of ["forward", "backward"]) if (!Number.isInteger(lanes[key]) || lanes[key] < 0 || lanes[key] > MAX_LANES) return fail(doc, "bad_lane_count");
    if (!lanes.forward && !lanes.backward) return fail(doc, "no_lanes");
    for (const key of ["forward", "backward"]) if (road.turns && lanes[key] !== road.lanes[key]) delete road.turns[key];
    if (road.turns && !Object.keys(road.turns).length) delete road.turns;
    road.lanes = lanes;
  }
  if (patch.lane_width_m !== undefined) {
    if (!(patch.lane_width_m >= 2 && patch.lane_width_m <= 6)) return fail(doc, "bad_lane_width");
    road.lane_width_m = patch.lane_width_m;
  }
  if (patch.speed_limit_mps !== undefined) {
    if (patch.speed_limit_mps === null) delete road.speed_limit_mps;
    else if (patch.speed_limit_mps > 0 && patch.speed_limit_mps <= 50) road.speed_limit_mps = patch.speed_limit_mps;
    else return fail(doc, "bad_speed_limit");
  }
  if (patch.allowed_types) {
    const types = patch.allowed_types.filter(type => VEHICLE_TYPES.includes(type));
    if (!types.length) return fail(doc, "no_vehicle_type");
    road.allowed_types = types;
  }
  return done(next);
}

// Turn options for one lane. `turns` is a non-empty subset of left, through, right.
export function setLaneTurns(doc, roadId, direction, index, turns) {
  const road = roadById(doc, roadId);
  if (!road || road.lanes[direction] <= index) return fail(doc, "no_lane");
  const picked = ["left", "through", "right"].filter(turn => turns.includes(turn));
  if (!picked.length) return fail(doc, "no_turn");
  const next = clone(doc);
  const target = roadById(next, roadId);
  target.turns = { ...(target.turns ?? {}) };
  const lists = laneTurns(target, direction).map(list => [...list]);
  lists[index] = picked;
  target.turns[direction] = lists;
  // Back to the compiler's own default rule: drop the override so the file stays short.
  const count = target.lanes[direction];
  if (lists.every((list, i) => list.join() === defaultTurns(i, count).join())) delete target.turns[direction];
  if (!Object.keys(target.turns).length) delete target.turns;
  return done(next);
}

// ---- junction control ---------------------------------------------------------------------------------------------

const ROLE_KEY = { priority: "major_roads", yield: "yield_roads", stop: "stop_roads" };
export const CONTROL_ROLE_KEY = ROLE_KEY;

// The two roads most nearly in line (bearings closest to opposite) are the default through roads of a junction.
export function defaultMajorRoads(doc, nodeId) {
  const arms = nodeArms(doc, nodeId);
  const ids = [...new Set(arms.map(arm => arm.road))];
  if (ids.length <= 2) return ids;
  let best = null;
  for (let i = 0; i < arms.length; i++) for (let j = i + 1; j < arms.length; j++) {
    if (arms[i].road === arms[j].road) continue;
    const turn = ((arms[j].bearing - arms[i].bearing) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const gap = Math.abs(turn - Math.PI);
    if (!best || gap < best.gap - 1e-9) best = { gap, roads: [arms[i].road, arms[j].road] };
  }
  return best.roads;
}

function ensureJunction(doc, nodeId) {
  let junction = junctionAt(doc, nodeId);
  if (!junction) { junction = { node: nodeId, control: { type: "none" } }; doc.junctions.push(junction); }
  return junction;
}

export function setControlType(doc, nodeId, type) {
  if (!nodeById(doc, nodeId) || nodeArms(doc, nodeId).length < 2) return fail(doc, "no_junction");
  if (!["none", "priority", "yield", "stop", "all_way_stop", "signal"].includes(type)) return fail(doc, "bad_control");
  const next = clone(doc);
  const junction = ensureJunction(next, nodeId);
  const roads = [...new Set(nodeArms(next, nodeId).map(arm => arm.road))];
  const major = defaultMajorRoads(next, nodeId);
  const minor = roads.filter(id => !major.includes(id));
  if (type === "priority") junction.control = { type, major_roads: major };
  else if (type === "yield" || type === "stop") junction.control = { type, [ROLE_KEY[type]]: minor.length ? minor : [roads.at(-1)] };
  else junction.control = { type };
  return done(next);
}

// Marks a road as one of the control's named roads (major for priority, give way for yield, stop for stop).
export function setControlRole(doc, nodeId, roadId, on) {
  const junction = junctionAt(doc, nodeId);
  const key = ROLE_KEY[junction?.control.type];
  if (!key) return fail(doc, "no_roles");
  const list = junction.control[key] ?? [];
  const wanted = on ? [...new Set([...list, roadId])] : list.filter(id => id !== roadId);
  if (!wanted.length) return fail(doc, "needs_one_road");
  const next = clone(doc);
  junctionAt(next, nodeId).control[key] = wanted.sort();
  return done(next);
}

export function setRightOnRed(doc, nodeId, on) {
  const junction = junctionAt(doc, nodeId);
  if (!junction) return fail(doc, "no_junction");
  const next = clone(doc);
  const target = junctionAt(next, nodeId);
  if (on) target.right_on_red = true; else delete target.right_on_red;
  return done(next);
}

// ---- corners ------------------------------------------------------------------------------------------------------

export const cornerKey = (roadA, roadB) => `${roadA}|${roadB}`;

// radius is the lane-centre radius in metres. With roads, it applies to that one corner; without, to the whole junction.
export function setCornerRadius(doc, nodeId, radius, roads = null) {
  if (!(radius > 0 && radius <= 200)) return fail(doc, "bad_radius");
  if (!nodeById(doc, nodeId) || nodeArms(doc, nodeId).length < 2) return fail(doc, "no_junction");
  const next = clone(doc);
  const junction = ensureJunction(next, nodeId);
  const value = round3(radius);
  if (!roads) junction.corner_radius_m = value;
  else {
    junction.corner_radii = { ...(junction.corner_radii ?? {}) };
    delete junction.corner_radii[cornerKey(roads[1], roads[0])];
    junction.corner_radii[cornerKey(roads[0], roads[1])] = value;
  }
  return done(next);
}

export function clearCornerRadius(doc, nodeId, roads) {
  const junction = junctionAt(doc, nodeId);
  if (!junction?.corner_radii) return fail(doc, "nothing_to_clear");
  const next = clone(doc);
  const target = junctionAt(next, nodeId);
  delete target.corner_radii[cornerKey(roads[0], roads[1])];
  delete target.corner_radii[cornerKey(roads[1], roads[0])];
  if (!Object.keys(target.corner_radii).length) delete target.corner_radii;
  return done(next);
}

// ---- signals ------------------------------------------------------------------------------------------------------

// patch keys: green_s, yellow_s, all_red_s, offset_s
export function setSignalTiming(doc, nodeId, patch) {
  const junction = junctionAt(doc, nodeId);
  if (!junction) return fail(doc, "no_junction");
  for (const [key, value] of Object.entries(patch)) {
    if (!["green_s", "yellow_s", "all_red_s", "offset_s"].includes(key)) return fail(doc, "bad_key");
    const min = key === "all_red_s" || key === "offset_s" ? 0 : 0.1;
    if (!(Number.isFinite(value) && value >= min && value <= (key === "offset_s" ? 3600 : 300))) return fail(doc, "bad_number");
  }
  const next = clone(doc);
  const target = junctionAt(next, nodeId);
  target.signal = { ...(target.signal ?? {}), ...patch };
  return done(next);
}

// Phases: [{ movements: [{ road, turns }], green_s }]. Absent means the compiler picks the fewest phases it can find.
export function setSignalPhases(doc, nodeId, phases) {
  const junction = junctionAt(doc, nodeId);
  if (!junction) return fail(doc, "no_junction");
  const next = clone(doc);
  const target = junctionAt(next, nodeId);
  target.signal = { ...(target.signal ?? {}) };
  if (phases === null) delete target.signal.phases; else target.signal.phases = clone(phases);
  return done(next);
}

function editPhases(doc, nodeId, change) {
  const junction = junctionAt(doc, nodeId);
  if (!junction?.signal?.phases) return fail(doc, "no_manual_phases");
  const next = clone(doc);
  const phases = junctionAt(next, nodeId).signal.phases;
  const outcome = change(phases, junctionAt(next, nodeId).signal);
  if (outcome === false) return fail(doc, "bad_phase");
  return done(next);
}

export const addPhase = (doc, nodeId, greenS) => editPhases(doc, nodeId, (phases, signal) => { phases.push({ movements: [], green_s: greenS ?? signal.green_s ?? 30 }); });
export const removePhase = (doc, nodeId, index) => editPhases(doc, nodeId, phases => {
  if (!phases[index] || phases.length < 2) return false;
  phases.splice(index, 1);
});
export const setPhaseGreen = (doc, nodeId, index, greenS) => editPhases(doc, nodeId, phases => {
  if (!phases[index] || !(greenS > 0 && greenS <= 300)) return false;
  phases[index].green_s = greenS;
});
// A movement (approach road + turn) belongs to one phase: putting it in a phase takes it out of the others.
const ALL_TURNS = ["left", "through", "right"];
export const setPhaseMovement = (doc, nodeId, index, road, turn, on) => editPhases(doc, nodeId, phases => {
  if (!phases[index]) return false;
  for (const phase of phases) {
    phase.movements = phase.movements
      .map(selector => (selector.road === road ? { road, turns: (selector.turns ?? ALL_TURNS).filter(t => t !== turn) } : selector))
      .filter(selector => !selector.turns || selector.turns.length);
  }
  if (!on) return;
  const phase = phases[index];
  const selector = phase.movements.find(row => row.road === road);
  if (selector) selector.turns = ALL_TURNS.filter(t => t === turn || selector.turns.includes(t));
  else phase.movements.push({ road, turns: [turn] });
});

// ---- demand and run -----------------------------------------------------------------------------------------------

export const DEFAULT_ENTRY_VPH = Object.freeze({ value: 300, note: "新入口的每小時車輛數預設值，沒有出處" });

export function setEntry(doc, nodeId, patch) {
  const node = nodeById(doc, nodeId);
  if (!node || node.kind !== "end") return fail(doc, "not_an_end");
  const next = clone(doc);
  let entry = next.demand.entries.find(row => row.node === nodeId);
  if (!entry) {
    entry = { id: `in-${nodeId}`, node: nodeId, vehicles_per_hour: DEFAULT_ENTRY_VPH.value, mix: { car: 1 } };
    next.demand.entries.push(entry);
  }
  if (patch.vehicles_per_hour !== undefined) {
    if (!(patch.vehicles_per_hour >= 0 && patch.vehicles_per_hour <= 20_000)) return fail(doc, "bad_number");
    entry.vehicles_per_hour = patch.vehicles_per_hour;
  }
  if (patch.mix !== undefined) {
    const total = Object.values(patch.mix).reduce((sum, weight) => sum + weight, 0);
    if (!(total > 0) || !Object.keys(patch.mix).every(type => VEHICLE_TYPES.includes(type))) return fail(doc, "bad_mix");
    entry.mix = patch.mix;
  }
  return done(next);
}

export function removeEntry(doc, nodeId) {
  if (!doc.demand.entries.some(entry => entry.node === nodeId)) return fail(doc, "no_entry");
  const next = clone(doc);
  next.demand.entries = next.demand.entries.filter(entry => entry.node !== nodeId);
  return done(next);
}

export function setRun(doc, patch) {
  const next = clone(doc);
  if (patch.name !== undefined) next.name = String(patch.name).slice(0, 200);
  if (patch.duration_s !== undefined) {
    if (!(patch.duration_s >= 1 && patch.duration_s <= 3600)) return fail(doc, "bad_number");
    next.run.duration_s = patch.duration_s;
  }
  if (patch.seed !== undefined) {
    if (!Number.isInteger(patch.seed) || patch.seed < 0 || patch.seed > 2 ** 32 - 1) return fail(doc, "bad_number");
    next.demand.seed = patch.seed;
  }
  if (patch.arrival !== undefined) {
    if (!["poisson", "fixed"].includes(patch.arrival)) return fail(doc, "bad_arrival");
    next.demand.arrival = patch.arrival;
  }
  return done(next);
}

