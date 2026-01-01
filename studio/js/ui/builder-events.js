// Events and the time table (design 4.5): a broken-down car stopped in a lane, a closed lane, a pedestrian crossing, and the weather
// of the whole run. Edit functions take a document and return a new one, like builder-edit.js. The timeline model lists every event
// and every ego script row with its time span and moves them (the page draws it under the canvas).
import { laneStation } from "./builder-ego.js";
import { clone, nextId, normalize, roadById } from "./builder-model.js";
import { scriptRowView, setScriptRow } from "./builder-ego.js";

// Kinds the core accepts (capability probe 2026-12-07): all four. A kind the probe had refused would be left out of this list.
export const PLACEABLE_KINDS = Object.freeze(["breakdown", "closure", "pedestrian"]);
export const EVENT_LABELS = Object.freeze({ breakdown: "故障車", closure: "封閉車道", pedestrian: "行人穿越", weather: "天氣" });
export const WEATHER_CONDITIONS = Object.freeze([["clear", "晴"], ["rain", "雨"], ["fog", "霧"]]);
export const MAX_TIME_S = 3600; // studio/builder/scenario.mjs LIMITS.duration_s
export const TICK_S = 0.1;

const fail = (doc, reason) => ({ ok: false, doc, reason });
const done = doc => ({ ok: true, ...normalize(doc) });
const finite = value => typeof value === "number" && Number.isFinite(value);
const tenth = value => Math.round(value * 10) / 10;
const eventById = (doc, id) => doc.events.find(event => event.id === id);

function newEventId(doc, kind) {
  const used = new Set(doc.events.map(event => event.id));
  const prefix = { breakdown: "breakdown", closure: "closure", pedestrian: "ped" }[kind];
  for (let i = 1; ; i++) if (!used.has(`${prefix}-${i}`)) return `${prefix}-${i}`;
}

// Adds an event at a lane spot (breakdown, closure; from locateLane) or a road spot (pedestrian: { road, s_m } along the road line).
// Start times default to 0 and a closure lasts to the end of the run; the user edits them in the inspector or on the time table.
export function addEvent(doc, kind, spot, { report = null } = {}) {
  if (!PLACEABLE_KINDS.includes(kind)) return fail(doc, "bad_kind");
  if (!spot || !roadById(doc, spot.road)) return fail(doc, "no_road");
  const next = clone(doc);
  const id = newEventId(next, kind);
  let event;
  if (kind === "pedestrian") {
    const s_m = spot.s_m ?? spot.s_travel;
    if (!finite(s_m)) return fail(doc, "no_position");
    event = { id, kind, road: spot.road, s_m: Math.round(s_m * 1000) / 1000, from_s: 0 };
  } else if (kind === "breakdown") {
    event = { id, kind, road: spot.road, direction: spot.direction, lane_index: spot.lane_index, s_m: laneStation(spot, report), from_s: 0 };
  } else {
    event = { id, kind, road: spot.road, direction: spot.direction, lane_index: spot.lane_index, from_s: 0, until_s: next.run.duration_s };
  }
  next.events.push(event);
  return { ...done(next), id };
}

// Moves an event to another spot, keeping its times.
export function moveEvent(doc, id, spot, { report = null } = {}) {
  const event = eventById(doc, id);
  if (!event || event.kind === "weather") return fail(doc, "no_event");
  if (!spot || !roadById(doc, spot.road)) return fail(doc, "no_road");
  const next = clone(doc);
  const target = eventById(next, id);
  target.road = spot.road;
  if (target.kind === "pedestrian") target.s_m = Math.round((spot.s_m ?? spot.s_travel) * 1000) / 1000;
  else {
    target.direction = spot.direction;
    target.lane_index = spot.lane_index;
    if (target.kind === "breakdown") target.s_m = laneStation(spot, report);
  }
  return done(next);
}

// patch: from_s, until_s (null clears; a closure needs one), s_m, speed_mps (pedestrian; null clears).
export function setEvent(doc, id, patch) {
  const event = eventById(doc, id);
  if (!event || event.kind === "weather") return fail(doc, "no_event");
  const next = clone(doc);
  const target = eventById(next, id);
  if (patch.from_s !== undefined) { if (!(finite(patch.from_s) && patch.from_s >= 0 && patch.from_s <= MAX_TIME_S)) return fail(doc, "bad_number"); target.from_s = tenth(patch.from_s); }
  if (patch.until_s !== undefined) {
    if (patch.until_s === null) { if (target.kind === "closure") return fail(doc, "closure_needs_end"); delete target.until_s; }
    else if (finite(patch.until_s) && patch.until_s <= MAX_TIME_S) target.until_s = tenth(patch.until_s);
    else return fail(doc, "bad_number");
  }
  if (target.until_s !== undefined && !(target.until_s > target.from_s)) return fail(doc, "end_before_start");
  if (patch.s_m !== undefined) { if (!(finite(patch.s_m) && patch.s_m >= 0 && patch.s_m <= 100_000)) return fail(doc, "bad_number"); target.s_m = patch.s_m; }
  if (patch.speed_mps !== undefined) {
    if (target.kind !== "pedestrian") return fail(doc, "bad_field");
    if (patch.speed_mps === null) delete target.speed_mps;
    else if (finite(patch.speed_mps) && patch.speed_mps > 0 && patch.speed_mps <= 5) target.speed_mps = patch.speed_mps;
    else return fail(doc, "bad_number");
  }
  return done(next);
}

export function removeEvent(doc, id) {
  if (!eventById(doc, id)) return fail(doc, "no_event");
  const next = clone(doc);
  next.events = next.events.filter(event => event.id !== id);
  return done(next);
}

// ---- weather ----------------------------------------------------------------------------------------------------------

export const WEATHER_FIELDS = Object.freeze([
  { key: "rain_mm_h", label: "降雨強度", unit: "mm/h", min: 0, max: 100_000, exclusiveMin: false },
  { key: "grip_scale", label: "抓地係數倍率", unit: "", min: 0, max: 1, exclusiveMin: true },
  { key: "visibility_m", label: "能見度", unit: "m", min: 0, max: 100_000, exclusiveMin: true },
]);

export const weatherOf = doc => doc.events.find(event => event.kind === "weather") ?? null;

// patch: condition ("clear" | "rain" | "fog") and the three numbers (null clears one). The numbers have no default: the user fills them
// in (the capability probe used example values only to see the core react). Clear weather with no numbers removes the event.
export function setWeather(doc, patch) {
  const next = clone(doc);
  let event = weatherOf(next);
  if (!event) { event = { id: "weather", kind: "weather" }; next.events.push(event); }
  if (patch.condition !== undefined) {
    if (!WEATHER_CONDITIONS.some(([value]) => value === patch.condition)) return fail(doc, "bad_condition");
    event.condition = patch.condition;
  }
  for (const field of WEATHER_FIELDS) {
    const value = patch[field.key];
    if (value === undefined) continue;
    if (value === null) { delete event[field.key]; continue; }
    const ok = finite(value) && (field.exclusiveMin ? value > field.min : value >= field.min) && value <= field.max;
    if (!ok) return fail(doc, "bad_number");
    event[field.key] = value;
  }
  if ((event.condition ?? "clear") === "clear" && !WEATHER_FIELDS.some(field => event[field.key] !== undefined)) next.events = next.events.filter(row => row !== event);
  return done(next);
}

// ---- time table -------------------------------------------------------------------------------------------------------

// Every timed thing, in start order: { key, source: "event" | "script", kind, label, from_s, until_s (null: open), id | index }.
export function timelineItems(doc) {
  const items = [];
  for (const event of doc.events) {
    if (event.kind === "weather") continue;
    items.push({ key: `event:${event.id}`, source: "event", id: event.id, kind: event.kind, label: `${EVENT_LABELS[event.kind]} ${event.id}`, from_s: event.from_s ?? 0, until_s: event.until_s ?? null });
  }
  for (const [index, row] of (doc.ego?.script ?? []).entries()) {
    const view = scriptRowView(row);
    items.push({ key: `script:${index}`, source: "script", index, kind: "script", label: `主車腳本 ${index + 1}`, from_s: view.from_s, until_s: view.until_s ?? null });
  }
  return items.sort((a, b) => a.from_s - b.from_s || (a.key < b.key ? -1 : 1));
}

const itemOf = (doc, key) => timelineItems(doc).find(item => item.key === key) ?? null;

function applyTimes(doc, item, from_s, until_s) {
  if (item.source === "event") return setEvent(doc, item.id, { from_s, ...(until_s !== null && { until_s }) });
  return setScriptRow(doc, item.index, { from_s, ...(until_s !== null && { until_s }) });
}

// Moves the whole item by `deltaS` (to the nearest tenth of a second, the tick); it stops at 0 and at the end of the time range.
export function shiftTimelineItem(doc, key, deltaS) {
  const item = itemOf(doc, key);
  if (!item) return fail(doc, "no_item");
  const span = item.until_s === null ? 0 : item.until_s - item.from_s;
  const from = tenth(Math.min(Math.max(0, item.from_s + deltaS), MAX_TIME_S - span));
  return applyTimes(doc, item, from, item.until_s === null ? null : tenth(from + span));
}

// Drags one edge to `valueS`; `edge` is "from" or "until". An edge stays at least one tick from the other.
export function resizeTimelineItem(doc, key, edge, valueS) {
  const item = itemOf(doc, key);
  if (!item) return fail(doc, "no_item");
  if (edge === "from") return applyTimes(doc, item, tenth(Math.min(Math.max(0, valueS), (item.until_s ?? MAX_TIME_S) - TICK_S)), item.until_s);
  return applyTimes(doc, item, item.from_s, tenth(Math.min(MAX_TIME_S, Math.max(valueS, item.from_s + TICK_S))));
}

// Where each item's bar goes on a track that spans 0..durationS: percentages of the track width. An item with no end runs to the end
// of the run (`open`); a point-like item (a pedestrian, which has no end) gets a minimum width so it can be grabbed.
export const MIN_BAR_PERCENT = 1.2;
export function timelineLayout(items, durationS) {
  const total = Math.max(durationS, 1);
  return items.map(item => {
    const left = Math.min(100, Math.max(0, item.from_s / total * 100));
    const end = item.until_s ?? (item.kind === "pedestrian" ? item.from_s : total);
    const width = Math.max(MIN_BAR_PERCENT, Math.min(100 - left, (end - item.from_s) / total * 100));
    return { ...item, left: Math.min(left, 100 - MIN_BAR_PERCENT), width, open: item.until_s === null && item.kind !== "pedestrian" };
  });
}
