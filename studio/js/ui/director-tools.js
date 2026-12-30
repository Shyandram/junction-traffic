// Traffic-direction tool (G19, spec §4.4): pure helpers behind the toolbar's 交通指揮 tool in traffic-tools.js.
// They read rules.describe() (`info`: directors, obstructions, junctions, lanes, rules) and observation.directors,
// and return markers, rules patches, overlay bands and text. Nothing here touches the DOM or the simulation.
//
// Patches follow rules.js: a director entry is replaced whole, null deletes it, { suppressed: true } withdraws an
// automatic flagger (spec §4.6). Adjusting an automatic flagger turns it into a user entry and suppresses the
// original, so the change survives a reset while trafficControl "none" still means no flagger at all.
import { DIRECTOR_DEFAULTS, PARAM_BASIS } from "../../sandbox/directors.js";

export const ROLE_LABELS = { flagger: "Flagger", police: "Officer" };
// Police at a junction is built but not released in this version (Task 12 ruling: under police the junction still
// locks in 18 of 48 regression runs, default and user settings included, against G20's 0). The engine rejects a
// junction director ("police_disabled"); the toolbar offers no 「＋員警」 and no 員警 role.
export const POLICE_RELEASED = false;
export const POLICE_DISABLED_TEXT = "Officer control is disabled because it can cause junction deadlocks.";
export const BASIS_LABELS = { assumed: "Assumption", US: "US data", derived: "Derived", choice: "Choice" };

// Overlay colours (spec §4.4): released side green, held side red; the stop position as a bar across the lane.
export const BAND_GO = [0.3, 0.85, 0.4, 0.7];
export const BAND_STOP = [1, 0.3, 0.25, 0.7];
export const STOP_BAR = [0.97, 0.97, 0.95, 0.9]; // [選擇] white, like a painted stop line
const CLEARING_DASH = [1.2, 0.8];                 // [選擇] a closing side's batch still leaving: red, dashed
const APPROACH_BAND_M = 20;                       // [選擇] length of an officer's approach band before the lane end
const STOP_BAR_WIDTH_M = 0.45;                    // [選擇]

const REJECTIONS = {
  junction: "Cannot deploy a flagger across a junction",
  crosswalk: "Cannot deploy a flagger across a crosswalk",
  overlap: "Control zones overlap",
  no_obstruction: "No obstruction requiring alternating traffic",
  role: "Only officers can direct a junction",
  no_junction: "Junction not found",
  unsupported: "Unsupported deployment",
  police_disabled: POLICE_DISABLED_TEXT,
  zone_inverted: "Entry is beyond the exit",
  entry_past_obstruction: "Entry out of bounds",
  exit_before_obstruction: "Exit out of bounds",
  opposite_obstruction_outside: "Opposite obstruction outside zone",
  no_opposite: "No opposing lane",
};

export function rejectionText(reason) {
  return REJECTIONS[reason] ?? `Cannot deploy (${reason ?? "Unknown reason"})`;
}

// Slider ranges [選擇] per control kind, with the keys each control actually reads (directors.js: SegmentControl
// reads the segment set; PoliceControl and policePhases the police set; police has no max_go_s of its own).
const PARAM_ROWS = {
  segment: [
    ["min_go_s", "Minimum release", "s", 2, 30, 1],
    ["max_go_s", "Maximum release", "s", 10, 180, 5],
    ["gap_s", "Gap timeout", "s", 1, 10, 0.5],
    ["clearance_s", "Clearance delay", "s", 0, 10, 0.5],
    ["max_platoon", "Batch limit (0 for unlimited)", " vehicles", 0, 30, 1],
    ["hold_setback_m", "Stop offset", "m", 0, 5, 0.5],
    ["detect_m", "Detection range", "m", 50, 300, 10],
  ],
  police: [
    ["min_go_s", "Minimum release", "s", 5, 60, 1],
    ["gap_s", "Gap timeout", "s", 1, 10, 0.5],
    ["max_go_factor", "Maximum green", "", 1, 3, 0.1],
    ["max_go_cap_s", "Green cap", "s", 30, DIRECTOR_DEFAULTS.police.max_go_slider_s, 5],
    ["unsignalized_max_go_s", "Maximum unsignalised release", "s", 10, 120, 5],
    ["unsignalized_yellow_s", "Changeover", "s", 2, 6, 0.5],
    ["unsignalized_all_red_s", "All stop", "s", 0, 6, 0.5],
    ["detect_m", "Detection range", "m", 50, 300, 10],
  ],
};

const kindOf = director => (director.kind === "junction" ? "police" : "segment");

// Stored parameters of a director: on the row itself, or in the rules entry of that ID.
const storedParams = (director, info) => director.params ?? info?.rules?.directors?.[director.id]?.params ?? {};

// [{ key, label, unit, value, min, max, step, basis }]; the UI marks basis "assumed" as 假設值. max_platoon's null (no
// cap) is the value null; the slider shows it as 0 (0 itself would close every go at once, directors.js platoon).
export function paramRows(director, info = null) {
  const kind = kindOf(director);
  const defaults = DIRECTOR_DEFAULTS[kind];
  const stored = storedParams(director, info);
  return PARAM_ROWS[kind].map(([key, label, unit, min, max, step]) => ({
    key, label, unit, value: Object.hasOwn(stored, key) ? stored[key] : defaults[key], min, max, step, basis: PARAM_BASIS[key] ?? "assumed",
  }));
}

// --- IDs, markers, placement --------------------------------------------------------------------------------

export function nextUserId(info) {
  let max = 0;
  const ids = [...Object.keys(info?.rules?.directors ?? {}), ...(info?.directors ?? []).map(d => d.id)];
  for (const id of ids) {
    const match = /^user-(\d+)$/.exec(id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `user-${max + 1}`;
}

const activeOf = info => (info?.directors ?? []).filter(d => d.status === "active");

// Where a director's map marker goes: its first stand (segment) or its stand (junction), as describe() lists it.
function figurePoint(director) {
  return director.stands?.[0]?.position_m ?? director.position_m ?? null;
}

// One "+ Flagger" per borrow-needing obstruction cluster that no active director's zone covers, one "+ Officer" per
// junction without an officer (only with `police`, which defaults to POLICE_RELEASED: none in this version), one
// figure per active director (spec §4.4). Suppressed, retired and rejected entries get no figure and cover nothing.
export function directorMarkers(info, { police = POLICE_RELEASED } = {}) {
  if (!info) return [];
  const active = activeOf(info);
  const covered = new Set(active.filter(d => d.kind === "segment").flatMap(d => d.cluster_ids ?? []));
  const policed = new Set(active.filter(d => d.kind === "junction").map(d => d.junction_id));
  const next = nextUserId(info);
  const markers = [];
  for (const cluster of info.obstructions ?? []) {
    // One-way roads get no 「＋旗手」: a flagger needs a lane pair (spec §4.2; directors.js rejects "no_opposite").
    if (!cluster.needs_borrow || covered.has(cluster.id) || cluster.zone?.rejected === "no_opposite") continue;
    markers.push({ kind: "add-flagger", id: cluster.id, point: cluster.point, label: "+ Flagger", lane_id: cluster.lane_id,
      s_m: (cluster.s0 + cluster.s1) / 2, rejected: cluster.zone?.rejected ?? null, next_id: next });
  }
  for (const junction of police ? info.junctions ?? [] : []) {
    if (policed.has(junction.id)) continue;
    markers.push({ kind: "add-police", id: junction.id, point: junction.center, label: "+ Officer", junction_id: junction.id, next_id: next });
  }
  for (const director of active) {
    const point = figurePoint(director);
    if (!point) continue;
    markers.push({ kind: "director", id: director.id, point,
      label: `${ROLE_LABELS[director.role] ?? director.role}${director.origin === "auto" ? " (auto)" : ""}`, director });
  }
  return markers;
}

// A new user entry from an add marker. A segment may be directed by a flagger or a police officer; a junction only
// by police (directors.js rejects other roles with "role").
export function placementPatch(marker, role) {
  const id = marker.next_id ?? "user-1";
  if (marker.kind === "add-flagger") {
    return { directors: { [id]: { role: role === "police" ? "police" : "flagger", kind: "segment", lane_id: marker.lane_id, s_m: marker.s_m } } };
  }
  if (marker.kind === "add-police") return { directors: { [id]: { role: "police", kind: "junction", junction_id: marker.junction_id } } };
  return null;
}

// The seed position of an automatic flagger: the midpoint of the first cluster on its own lane (autoDirectorSpecs
// uses (s0 + s1) / 2 of the zone's first cluster). From info.obstructions when given, else from the cluster ID
// (`<lane>-<round(s0)>`), which lies within the cluster and so within the placement search (PLACE_SEARCH_M 60 m).
function seedS(director, info) {
  const prefix = `${director.lane_id}-`;
  const ids = (director.cluster_ids ?? []).filter(id => id.startsWith(prefix));
  for (const id of ids) {
    const cluster = info?.obstructions?.find(item => item.id === id);
    if (cluster) return (cluster.s0 + cluster.s1) / 2;
  }
  const s = Number(ids[0]?.slice(prefix.length));
  return Number.isFinite(s) ? s : director.a_entry_s;
}

// changes: { role?, entry_shift_m?, exit_shift_m?, params? }. A param set to null returns to its default; a shift of
// 0 or null is dropped. `info` supplies the stored entry (user directors), the next free ID and the obstructions; the
// brief's form adjustPatch(director, changes) works from the row alone.
export function adjustPatch(director, changes = {}, info = null) {
  const patch = { directors: {} };
  let id = director.id;
  let entry;
  if (director.origin === "auto") {
    entry = { role: "flagger", kind: "segment", lane_id: director.lane_id, s_m: seedS(director, info) };
    patch.directors[director.id] = { suppressed: true };
    id = info ? nextUserId(info) : "user-1";
  } else {
    const stored = info?.rules?.directors?.[director.id];
    entry = stored ? structuredClone(stored)
      : director.kind === "junction" ? { role: "police", kind: "junction", junction_id: director.junction_id }
        : { role: director.role, kind: "segment", lane_id: director.lane_id, s_m: seedS(director, info) };
  }
  if (changes.role && entry.kind === "segment") entry.role = changes.role === "police" ? "police" : "flagger";
  if (entry.kind === "segment") {
    for (const key of ["entry_shift_m", "exit_shift_m"]) {
      if (!(key in changes)) continue;
      if (changes[key] === null || changes[key] === 0) delete entry[key];
      else entry[key] = changes[key];
    }
  }
  if (changes.params) {
    const params = { ...(entry.params ?? {}) };
    for (const [key, value] of Object.entries(changes.params)) {
      if (value === null || value === undefined) delete params[key];
      else params[key] = value;
    }
    if (Object.keys(params).length) entry.params = params;
    else delete entry.params;
  }
  patch.directors[id] = entry;
  return patch;
}

export function removePatch(director) {
  return { directors: { [director.id]: director.origin === "auto" ? { suppressed: true } : null } };
}

// 全部撤離: every user entry deleted (whatever its status), every active automatic flagger suppressed.
export function removeAllPatch(info) {
  const directors = {};
  for (const [id, entry] of Object.entries(info?.rules?.directors ?? {})) if (entry && !entry.suppressed) directors[id] = null;
  for (const director of info?.directors ?? []) if (director.origin === "auto" && director.status === "active") directors[director.id] = { suppressed: true };
  return { directors };
}

// Entries a patch wrote that describe() now lists as rejected: [{ id, reason }].
export function rejectionsIn(info, patch) {
  const out = [];
  for (const [id, entry] of Object.entries(patch?.directors ?? {})) {
    if (!entry || entry.suppressed) continue;
    const row = info?.directors?.find(item => item.id === id);
    if (row?.status === "rejected") out.push({ id, reason: row.reason });
  }
  return out;
}

// The patch that puts every entry `patch` touched back as it was in `before` (entries are replaced whole).
// `before` must be a snapshot: rules.describe() returns the live rules object (rules.js describe(), `rules: this.rules`),
// so a description read in the same thread before the patch would already show it. The Studio's copy arrives by
// postMessage and is a snapshot; a caller holding a describe() result directly must structuredClone it first.
export function revertPatch(before, patch) {
  const directors = {};
  for (const id of Object.keys(patch?.directors ?? {})) {
    const previous = before?.rules?.directors?.[id];
    directors[id] = previous === undefined ? null : structuredClone(previous);
  }
  return { directors };
}

// --- overlay bands -----------------------------------------------------------------------------------------

function cumulative(line) {
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  return cum;
}

function poseAt(line, cum, s) {
  const total = cum.at(-1);
  const t = Math.max(0, Math.min(total, s));
  let i = 1;
  while (i < line.length - 1 && cum[i] < t) i++;
  const a = line[i - 1], b = line[i];
  const k = (t - cum[i - 1]) / Math.max(1e-9, cum[i] - cum[i - 1]);
  return { point: [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, (a[2] ?? 0) + ((b[2] ?? 0) - (a[2] ?? 0)) * k],
    yaw: Math.atan2(b[1] - a[1], b[0] - a[0]) };
}

// The part of a polyline between arc lengths s0 < s1 (as the engine's single-lane route measures them).
function slice(line, s0, s1) {
  const cum = cumulative(line);
  const lo = Math.max(0, Math.min(s0, s1)), hi = Math.min(cum.at(-1), Math.max(s0, s1));
  if (!(hi > lo)) return [];
  const points = [poseAt(line, cum, lo).point];
  for (let i = 0; i < line.length; i++) if (cum[i] > lo && cum[i] < hi) points.push([line[i][0], line[i][1], line[i][2] ?? 0]);
  points.push(poseAt(line, cum, hi).point);
  return points;
}

const lift = (points, z) => points.map(point => [point[0], point[1], (point[2] ?? 0) + z]);

function stopBar(lane, s) {
  const { point, yaw } = poseAt(lane.line, cumulative(lane.line), s);
  const half = (lane.width_m ?? 3.5) / 2;
  const nx = -Math.sin(yaw) * half, ny = Math.cos(yaw) * half;
  return { points: lift([[point[0] + nx, point[1] + ny, point[2]], [point[0] - nx, point[1] - ny, point[2]]], 0.17), width: STOP_BAR_WIDTH_M,
    rgba: STOP_BAR, dash: null };
}

function stateBand(lane, s0, s1, state) {
  return { points: lift(slice(lane.line, s0, s1), 0.15), width: Math.min(2.4, (lane.width_m ?? 3.5) * 0.55),
    rgba: state === "go" ? BAND_GO : BAND_STOP, dash: state === "clearing" ? CLEARING_DASH : null };
}

// Bands for the renderer's toolBands from the live observation.directors: a segment's two lanes over the zone, green
// where released, red where held (dashed while the closing side's batch leaves), and a bar at each side's stop
// position (hold_setback_m short of its entry line, directors.js stopS); an officer's incoming lanes over their last
// APPROACH_BAND_M with a bar at the lane end. Crosswalk states draw nothing here.
export function directorBands(info, directors) {
  if (!directors?.length || !info) return [];
  const lanes = new Map((info.lanes ?? []).map(lane => [lane.id, lane]));
  const bands = [];
  for (const observed of directors) {
    if (observed.kind === "segment") {
      const row = info.directors?.find(item => item.id === observed.id);
      if (!row || !Number.isFinite(row.a_entry_s)) continue;
      const setback = { ...DIRECTOR_DEFAULTS.segment, ...storedParams(row, info) }.hold_setback_m;
      for (const [laneId, entry, exit] of [[row.lane_id, row.a_entry_s, row.a_exit_s], [row.opposite_lane_id, row.b_entry_s, row.b_exit_s]]) {
        const lane = lanes.get(laneId);
        if (!lane || !Number.isFinite(entry)) continue;
        const band = stateBand(lane, entry, exit, observed.states?.[laneId] ?? "stop");
        if (band.points.length >= 2) bands.push(band);
        bands.push(stopBar(lane, entry - setback));
      }
    } else if (observed.kind === "junction") {
      for (const [id, state] of Object.entries(observed.states ?? {})) {
        const lane = lanes.get(id);
        if (!lane) continue;
        const total = cumulative(lane.line).at(-1);
        const band = stateBand(lane, Math.max(0, total - APPROACH_BAND_M), total, state);
        if (band.points.length >= 2) bands.push(band);
        bands.push(stopBar(lane, total));
      }
    }
  }
  return bands;
}

// --- status text ---------------------------------------------------------------------------------------------

const COMPASS = ["East", "Northeast", "North", "Northwest", "West", "Southwest", "South", "Southeast"];

// Direction word per lane from its heading (x east, y north): Eastbound for a lane travelling east.
export function laneHeadings(info) {
  const names = {};
  for (const lane of info?.lanes ?? []) {
    const sector = ((Math.round((lane.yaw ?? 0) / (Math.PI / 4)) % 8) + 8) % 8;
    names[lane.id] = `${COMPASS[sector]}bound`;
  }
  return names;
}

// Vehicles of the current batch so far: the largest single_lane_enter order of that director since its last
// single_lane_phase in the event list (source.events, newest last; raw engine events under .raw). null if none seen.
export function batchOrder(events, directorId) {
  let best = null;
  for (let i = (events?.length ?? 0) - 1; i >= 0; i--) {
    const event = events[i].raw ?? events[i];
    if (event.director_id !== directorId) continue;
    if (event.type === "single_lane_phase") return best ?? 0;
    if (event.type === "single_lane_enter" && Number.isFinite(event.order)) best = Math.max(best ?? 0, event.order);
  }
  return best;
}

// One line for the popover and the panel, e.g. 「Eastbound released, vehicle 3 / peak queue 2」. `served` is the batch order
// (batchOrder); the queue is metrics().directors[id].queue_max, the longest stop-cycle queue of the run so far (no
// live queue is observed). Police: the released approaches and the phase number, or the changeover.
export function statusText(observed, metrics = null, { names = {}, served = null } = {}) {
  if (!observed) return "";
  const name = id => names[id] ?? id ?? "";
  let text;
  if (observed.kind === "junction") {
    if (observed.gesture !== "go") text = "Changing phase, all stopped";
    else {
      const released = Object.entries(observed.states ?? {}).filter(([id, state]) => state === "go" && id in names).map(([id]) => name(id));
      text = `${released.length ? released.join(", ") : name(observed.facing)} released (phase ${(observed.phase ?? 0) + 1})`;
    }
  } else if (observed.gesture === "go") {
    text = `${name(observed.facing)} released`;
    const parts = [];
    if (Number.isFinite(served) && served > 0) parts.push(`vehicle ${served}`);
    if (Number.isFinite(metrics?.queue_max)) parts.push(`peak queue ${metrics.queue_max}`);
    if (parts.length) text += `, ${parts.join(" / ")}`;
  } else if (observed.gesture === "stop") {
    text = `${name(observed.facing)} clearing`;
  } else {
    text = "Both ways stopped";
  }
  if (metrics?.violations > 0) text += `, violations ${metrics.violations}`;
  return text;
}
