// The ego vehicle in the scenario file (design 4.5): where it is placed on a lane, its initial speed and destination, and the script
// rows that change its targets over time. The script rows are the file's own `ego.script` rows (scenario.mjs); the compiler turns
// them into the same actions.jsonl rows port/suite/v1/studio-package.mjs writes (builder/events.mjs egoControls).
import { VEHICLES } from "../../builder/vehicles.mjs";
import { laneLengthOf, trimOf } from "./builder-lanes.js";
import { clone, nodeById, normalize, roadById } from "./builder-model.js";

export const SCRIPT_ACTIONS = Object.freeze([
  ["target_speed_mps", "目標速度", "m/s"], ["brake", "煞車（減速度）", "m/s²"], ["lateral_target_m", "橫向偏移（左正）", "m"], ["max_speed_mps", "速度上限", "m/s"],
]);
export const DEFAULT_EGO_SPEED_MPS = 0; // starts from rest unless the user sets a speed (not a calibrated value)

const fail = (doc, reason) => ({ ok: false, doc, reason });
const done = doc => ({ ok: true, ...normalize(doc) });
const finite = value => typeof value === "number" && Number.isFinite(value);
const round3 = value => Math.round(value * 1000) / 1000;

// First end node reached by driving on from the lane's end (breadth first over the roads that carry traffic that way; ties by id).
export function defaultDestination(doc, roadId, direction) {
  const road = roadById(doc, roadId);
  if (!road) return null;
  const start = direction === "forward" ? road.to : road.from;
  const seen = new Set([roadId]);
  let frontier = [start];
  const visited = new Set([start]);
  while (frontier.length) {
    const ends = frontier.filter(id => nodeById(doc, id)?.kind === "end").sort();
    if (ends.length) return ends[0];
    const next = [];
    for (const node of frontier) for (const other of doc.roads) {
      if (seen.has(other.id)) continue;
      const leaves = (other.from === node && other.lanes.forward > 0) || (other.to === node && other.lanes.backward > 0);
      if (!leaves) continue;
      seen.add(other.id);
      const far = other.from === node ? other.to : other.from;
      if (!visited.has(far)) { visited.add(far); next.push(far); }
    }
    frontier = next.sort();
  }
  return null;
}

// The lane station a click on the road line means: metres from the start of the lane, kept on the lane with the whole body.
export function laneStation(spot, report, type = "car") {
  const trim = trimOf(report, spot.road, spot.direction, spot.lane_index);
  const length = laneLengthOf(report, spot.road, spot.direction, spot.lane_index);
  const body = VEHICLES[type].length_m;
  const raw = spot.s_travel - trim;
  const high = length ?? Math.max(raw, body);
  return round3(Math.min(Math.max(raw, body), high));
}

// Puts the ego on the lane `spot` (from locateLane). A second call moves the same ego and keeps its other settings.
export function placeEgo(doc, spot, { report = null } = {}) {
  if (!spot || !roadById(doc, spot.road)) return fail(doc, "no_lane");
  const next = clone(doc);
  const old = next.ego;
  const type = old?.type ?? "car";
  const position = { road: spot.road, direction: spot.direction, lane_index: spot.lane_index, s_m: laneStation(spot, report, type) };
  const destination = old?.destination && nodeById(next, old.destination) ? old.destination : defaultDestination(next, spot.road, spot.direction);
  if (!destination) return fail(doc, "no_destination");
  next.ego = { id: old?.id ?? "ego", type, ...position, speed_mps: old?.speed_mps ?? DEFAULT_EGO_SPEED_MPS, destination, script: old?.script ?? [],
    ...(old?.desired_mps !== undefined && { desired_mps: old.desired_mps }) };
  return done(next);
}

export function removeEgo(doc) {
  if (!doc.ego) return fail(doc, "no_ego");
  const next = clone(doc);
  delete next.ego;
  return done(next);
}

// patch: speed_mps, destination (an end node), desired_mps (null clears), type.
export function setEgo(doc, patch) {
  if (!doc.ego) return fail(doc, "no_ego");
  const next = clone(doc);
  const ego = next.ego;
  if (patch.speed_mps !== undefined) { if (!(finite(patch.speed_mps) && patch.speed_mps >= 0 && patch.speed_mps <= 60)) return fail(doc, "bad_number"); ego.speed_mps = patch.speed_mps; }
  if (patch.desired_mps !== undefined) {
    if (patch.desired_mps === null) delete ego.desired_mps;
    else if (finite(patch.desired_mps) && patch.desired_mps > 0 && patch.desired_mps <= 50) ego.desired_mps = patch.desired_mps;
    else return fail(doc, "bad_number");
  }
  if (patch.destination !== undefined) { if (nodeById(next, patch.destination)?.kind !== "end") return fail(doc, "bad_destination"); ego.destination = patch.destination; }
  if (patch.type !== undefined) { if (!VEHICLES[patch.type]) return fail(doc, "bad_type"); ego.type = patch.type; }
  return done(next);
}

// ---- script rows ----------------------------------------------------------------------------------------------------

// View of one stored row for the form: { from_s, until_s?, action, value } (brake shows the deceleration as a positive number).
export function scriptRowView(row) {
  const [action, value] = row.acceleration_mps2 !== undefined ? ["brake", -row.acceleration_mps2]
    : row.target_speed_mps !== undefined ? ["target_speed_mps", row.target_speed_mps]
      : row.lateral_target_m !== undefined ? ["lateral_target_m", row.lateral_target_m] : ["max_speed_mps", row.max_speed_mps];
  return { from_s: row.from_s, ...(row.until_s !== undefined && { until_s: row.until_s }), action, value };
}

function rowFromView(view) {
  if (!SCRIPT_ACTIONS.some(([action]) => action === view.action)) return null;
  if (!(finite(view.from_s) && view.from_s >= 0 && finite(view.value))) return null;
  if (view.until_s !== undefined && view.until_s !== null && !(finite(view.until_s) && view.until_s > view.from_s)) return null;
  if (view.action === "brake" && view.value < 0) return null;
  if (["target_speed_mps", "max_speed_mps"].includes(view.action) && view.value < 0) return null;
  const row = { from_s: view.from_s };
  if (view.until_s !== undefined && view.until_s !== null) row.until_s = view.until_s;
  if (view.action === "brake") row.acceleration_mps2 = -view.value; else row[view.action] = view.value;
  return row;
}
const byStart = rows => rows.toSorted((a, b) => a.from_s - b.from_s);

export function addScriptRow(doc, view) {
  if (!doc.ego) return fail(doc, "no_ego");
  const row = rowFromView(view);
  if (!row) return fail(doc, "bad_row");
  const next = clone(doc);
  next.ego.script = byStart([...(next.ego.script ?? []), row]);
  return done(next);
}

export function setScriptRow(doc, index, patch) {
  const row = doc.ego?.script?.[index];
  if (!row) return fail(doc, "no_row");
  const view = { ...scriptRowView(row), ...patch };
  if (patch.until_s === null) delete view.until_s;
  const changed = rowFromView(view);
  if (!changed) return fail(doc, "bad_row");
  const next = clone(doc);
  next.ego.script[index] = changed;
  next.ego.script = byStart(next.ego.script);
  return done(next);
}

export function removeScriptRow(doc, index) {
  if (!doc.ego?.script?.[index]) return fail(doc, "no_row");
  const next = clone(doc);
  next.ego.script.splice(index, 1);
  return done(next);
}
