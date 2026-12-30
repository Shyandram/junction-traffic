// Accidents counted apart from the flow (user 2026-12-24): what one run's numbers are with its accidents and before the first of them,
// and where contacts recur. Fed core frame records; used by the measuring scripts (research/wreck-measure.mjs) and by the Studio's
// replay results, so it reads only what a replay carries.
import { countryData } from "./countries/index.js";
import { signalTimingFor } from "./country-coarse.js";

const STOPPED_MPS = 0.5;
const CAR_RADIUS_M = 4.2; // the tightest circle a car's body centre can follow (research/junction-pose-invariants.mjs)
const SHORT_PIECE_M = 10; // ASSUMED: shorter than two car lengths
const STUCK_S = 180; // ASSUMED: longer than a signal cycle
const APART_S = 1; // one encounter until the pair has been apart this long (the core's record_only value, assumed)
// --- incidents (user 2026-12-24): what the 「事故」 count is everywhere ---------------------------------------------------------------
// One per chain of contact: a contact belongs to the incident of either party while that party has touched something in the last
// INCIDENT_GAP_S, so vehicles joined by contact are one incident, and the same pair again after that time apart is another. The core
// records no contact while two bodies stay pressed together (seen 4 s apart in a replay), so the time is longer than APART_S. ASSUMED.
export const INCIDENT_GAP_S = 10;
const CONTACT_TYPES = new Set(["contact", "rail_crossing_train_conflict"]);

// The parties of a contact row that can join vehicles to each other, or null when the row is no contact. A pole or a guardrail that
// does not move joins nobody.
export function linkIds(event) {
  if (!CONTACT_TYPES.has(event?.type)) return null;
  const ids = [...(event.agent_ids ?? []), ...(event.agent_id ? [event.agent_id] : []), ...(event.train_id ? [event.train_id] : [])];
  const fixed = /pole|guardrail/u.test(event.source ?? "");
  return [...new Set(ids)].filter((id, index) => !/^(object:|guardrail|pole)/u.test(id) && !(fixed && id === event.object_id)
    && !(event.guardrail_post_contact && index === 0));
}

export function createIncidents({ gapS = INCIDENT_GAP_S } = {}) {
  const open = new Map(); // id -> { incident, time }
  const started = [], joined = [], touched = [];
  const root = incident => { while (incident.into) incident = incident.into; return incident; };
  return {
    // Takes one contact row, in time order. Returns its incident and the incidents it has just swallowed.
    add(time, ids) {
      const found = [...new Set(ids.map(id => open.get(id)).filter(row => row && time - row.time <= gapS).map(row => root(row.incident)))];
      found.sort((a, b) => a.start_s - b.start_s);
      let incident = found[0];
      if (!incident) { incident = { start_s: time, ids: new Set(), touches: 0, into: null }; started.push(time); }
      const gone = found.slice(1);
      for (const other of gone) {
        other.into = incident;
        for (const id of other.ids) incident.ids.add(id);
        incident.touches += other.touches;
        joined.push(time);
      }
      incident.end_s = time;
      incident.touches += 1;
      for (const id of ids) { incident.ids.add(id); open.set(id, { incident, time }); }
      touched.push(time);
      return { incident, gone };
    },
    // Both as they stood at `at`.
    count: (at = Infinity) => started.filter(time => time <= at + 1e-6).length - joined.filter(time => time <= at + 1e-6).length,
    touches: (at = Infinity) => touched.filter(time => time <= at + 1e-6).length,
  };
}

const tracked = new WeakMap();
// The incidents of a Studio event list (described events with `raw` and `time`), read once per new row. Each contact row gets its
// `incident`; all but the first of one get `incidentRepeat`, so lists and marks show one per incident. `merges` counts joinings.
export function incidentTracker(events) {
  let state = tracked.get(events);
  // A live source drops its oldest rows: go on after the last one read, and keep what was counted from the dropped ones.
  if (state?.scanned && events[state.scanned - 1] !== state.last) state.scanned = events.lastIndexOf(state.last) + 1;
  if (!state || state.last && !state.scanned) {
    const incidents = createIncidents();
    state = { scanned: 0, last: null, incidents, merges: 0, firstRows: new Map(), count: incidents.count, touches: incidents.touches };
    tracked.set(events, state);
  }
  for (; state.scanned < events.length; state.scanned++) {
    const event = state.last = events[state.scanned], ids = linkIds(event.raw);
    if (!ids || !Number.isFinite(event.time)) continue;
    const { incident, gone } = state.incidents.add(event.time, ids);
    event.incident = incident;
    event.incidentRepeat = state.firstRows.has(incident);
    if (!event.incidentRepeat) state.firstRows.set(incident, event);
    for (const other of gone) {
      const row = state.firstRows.get(other);
      if (row) { row.incidentRepeat = true; row.incident = incident; state.merges += 1; }
    }
  }
  return state;
}

// Design figures a hotspot's place is held against are in the country files (countries/, `guide`). All read in the documents
// named; where a country has none, "assumed".
export const HOTSPOT_NOTE = "Simulated hotspots can reveal issues with geometry, map import or driver behaviour. They cannot establish real crash risk. Field samples may miss incidents.";
const TYPE_TEXT = { rear_end: "Rear-end", side: "Side impact", turning_across: "Turning or crossing", motorcycle_beside_car: "Motorcycle sideswipe", person: "Pedestrian or fallen rider impact" };
export const contactTypeText = type => TYPE_TEXT[type] ?? type;

// Two-sided 95 % limits of a Poisson count (exact, by bisection on the distribution function).
function poissonInterval(count) {
  const cdf = (k, mean) => { let term = Math.exp(-mean), sum = term; for (let i = 1; i <= k; i++) sum += term *= mean / i; return sum; };
  const solve = (k, target) => { let low = 0, high = count * 3 + 20; for (let i = 0; i < 60; i++) { const mid = (low + high) / 2; if (cdf(k, mid) > target) low = mid; else high = mid; } return low; };
  return [count ? solve(count - 1, 0.975) : 0, solve(count, 0.025)];
}

const speedOf = agent => Math.hypot(...(agent.velocity_mps ?? [0, 0]).slice(0, 2));
const spotOf = agent => agent.movement_id ?? agent.lane_id ?? (agent.from_lane_id ? `join:${agent.from_lane_id}>${agent.to_lane_id}` : null);

function windowTotals() {
  return { seconds: 0, served: 0, travel_s: 0, queued_vehicle_s: 0, blocked_s: 0, blocked_lane_s: 0, contacts: 0, incidents: 0, touches: 0 };
}
function summarize(totals) {
  const { seconds, served, travel_s, queued_vehicle_s, blocked_s, blocked_lane_s, contacts, incidents, touches } = totals;
  return { seconds, served, served_per_hour: seconds ? served / seconds * 3600 : 0, travel_time_mean_s: served ? travel_s / served : null,
    queue_mean: seconds ? queued_vehicle_s / seconds : 0, blocked_time_share: seconds ? blocked_s / seconds : 0, blocked_lane_s, contacts, incidents, touches };
}

/** One run. `observe` every frame record in order, then `result()`. */
export function createAccidentLog({ stepS = 0.1 } = {}) {
  const all = windowTotals(), before = windowTotals(), seen = new Map(), spots = new Map(), entered = new Map(), touched = new Map();
  const chains = createIncidents(), encounters = [], hit = new Set(), removed = { removed_by_recovery: 0, minor_contact_cleared: 0 };
  let tick = 0, clean = true, firstWreck = null, last = null;
  // the physics side also moves a scripted walker nobody has touched: a person counts once hit, or as a rider thrown off
  const isWreck = agent => agent.physics_state !== undefined && (agent.type !== "pedestrian" || agent.id.endsWith("-rider") || hit.has(agent.id));
  const visit = (id, spot) => { if (!spots.has(spot)) spots.set(spot, new Set()); spots.get(spot).add(id); };
  return {
    observe({ observation, events = [] }) {
      const dt = (observation.tick - tick) * stepS;
      tick = observation.tick;
      for (const event of events) if (event.type === "contact") for (const id of event.agent_ids ?? []) hit.add(id);
      if (clean && observation.agents.some(isWreck)) { clean = false; firstWreck = tick * stepS; }
      const windows = clean ? [all, before] : [all];
      // where each party was before this frame: once taken over by the physics side a vehicle no longer says which lane it ran on
      for (const event of events) {
        if (event.type === "spawn") entered.set(event.agent_id, tick);
        if (event.type === "despawn" && event.reason in removed) removed[event.reason]++;
        if (event.type === "despawn" && event.reason === "route_completed") {
          for (const row of windows) { row.served++; row.travel_s += (tick - (entered.get(event.agent_id) ?? tick)) * stepS; }
        }
        const linked = linkIds(event);
        if (linked) {
          chains.add(tick * stepS, linked);
          const fresh = chains.count() - windows[0].incidents; // a new chain counts, a joining takes one back
          for (const row of windows) { row.incidents += fresh; row.touches += 1; }
        }
        if (event.type !== "contact" || event.agent_ids?.length !== 2) continue;
        const key = [...event.agent_ids].sort().join("|"), at = tick * stepS, previous = touched.get(key);
        touched.set(key, at);
        if (previous !== undefined && at - previous <= APART_S) continue;
        const parties = event.agent_ids.map(id => ({ id, ...(seen.get(id) ?? { type: id.endsWith("-rider") ? "pedestrian" : "other" }) }));
        // a later hit on a wreck is the first accident's consequence, not a second sign of the place
        const secondary = parties.some(party => party.wreck);
        for (const row of windows) row.contacts++;
        encounters.push({ time_s: at, secondary, type: contactType(parties, event), parties });
      }
      let queued = 0;
      const blockedLanes = new Set();
      const present = new Set();
      for (const agent of observation.agents) {
        present.add(agent.id);
        const state = seen.get(agent.id) ?? {};
        const still = speedOf(agent) < STOPPED_MPS;
        state.type = agent.type;
        state.wreck = isWreck(agent);
        state.since = still && !state.wreck ? state.since ?? tick : null;
        if (state.wreck) {
          // the core names lanes only: a wreck on a junction path has neither, and holds the path it was on
          const held = agent.blocked_lane_ids?.length ? agent.blocked_lane_ids : agent.lane_id || !state.spot ? [] : [state.spot];
          for (const lane of held) blockedLanes.add(lane);
        } else {
          const spot = spotOf(agent);
          if (spot) {
            // a short connector can be crossed between two recorded frames
            if (state.lane && !spot.startsWith("join:") && !state.spot.startsWith("join:") && state.lane !== agent.lane_id && agent.lane_id) visit(agent.id, `join:${state.lane}>${agent.lane_id}`);
            state.spot = spot;
            visit(agent.id, spot);
          }
          state.lane = agent.lane_id ?? (agent.movement_id ? state.lane : undefined);
          state.heading = agent.yaw_rad;
          state.position = agent.position_m;
          if (still && agent.type !== "pedestrian") queued++;
        }
        seen.set(agent.id, state);
      }
      for (const row of windows) {
        row.seconds += dt;
        row.queued_vehicle_s += queued * dt;
        if (blockedLanes.size) row.blocked_s += dt;
        row.blocked_lane_s += blockedLanes.size * dt;
      }
      last = { present, wrecks: observation.agents.filter(isWreck).length };
    },
    result() {
      const stuck = [...seen].filter(([id, state]) => last?.present.has(id) && state.type !== "pedestrian" && state.since != null && (tick - state.since) * stepS >= STUCK_S);
      return { with_accidents: summarize(all), before_first_accident: summarize(before), first_accident_s: firstWreck,
        finished: all.served, wrecks_left_at_end: last?.wrecks ?? 0, ...removed,
        stuck_at_end: stuck.length, lock_from_s: stuck.length ? Math.min(...stuck.map(([, state]) => state.since)) * stepS : null,
        encounters, exposure: Object.fromEntries([...spots].map(([spot, ids]) => [spot, ids.size])) };
    },
  };
}

// From what the two were doing just before: the angle between their headings, and whether the contact was along or across.
function contactType(parties, event) {
  if (parties.some(party => party.type === "pedestrian")) return "person";
  const [a, b] = parties.map(party => party.heading);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return "side";
  if (Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) > Math.PI / 6) return "turning_across";
  const along = event.normal_xy ? Math.abs(event.normal_xy[0] * Math.cos(a) + event.normal_xy[1] * Math.sin(a)) : 1;
  if (along > 0.7) return "rear_end";
  return parties.filter(party => party.type === "motorcycle").length === 1 ? "motorcycle_beside_car" : "side";
}

const lengthOf = points => points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - points[i][0], p[1] - points[i][1]), 0);

// Where two paths cross or come nearest, the angle between their directions there, in degrees (0 to 90).
function crossingAngle(a, b) {
  let best = { gap: Infinity, angle: null };
  for (let i = 1; i < a.length; i++) for (let j = 1; j < b.length; j++) {
    const gap = Math.hypot((a[i][0] + a[i - 1][0] - b[j][0] - b[j - 1][0]) / 2, (a[i][1] + a[i - 1][1] - b[j][1] - b[j - 1][1]) / 2);
    if (gap >= best.gap) continue;
    const turn = Math.atan2(a[i][1] - a[i - 1][1], a[i][0] - a[i - 1][0]) - Math.atan2(b[j][1] - b[j - 1][1], b[j][0] - b[j - 1][0]);
    const angle = Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) * 180 / Math.PI;
    best = { gap, angle: Math.round(Math.min(angle, 180 - angle)) };
  }
  return best.angle;
}

/** The geometry at a hotspot's spots and what of it lies outside the country's design figures. */
export function hotspotGeometry(map, spots) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const movements = new Map((map.movements ?? []).map(row => [row.id, row]));
  const origin = map.import_metadata?.area?.origin;
  const timing = signalTimingFor(origin);
  const guide = countryData(timing.country).guide ?? countryData("other").guide;
  const findings = [];
  // red clearance separates approaches: two from the same one did not meet because of it
  const crossing = new Set(spots.map(spot => movements.get(spot)?.incoming_lane_id ?? spot)).size > 1;
  const rows = spots.map(spot => {
    const movement = movements.get(spot);
    const lane = lanes.get(movement?.incoming_lane_id ?? spot) ?? lanes.get(spot.replace(/^join:/, "").split(">")[0]);
    const next = lanes.get(movement?.outgoing_lane_id ?? "");
    if (!lane) return { spot };
    const width = Math.min(lane.width_m ?? Infinity, next?.width_m ?? Infinity);
    const minimum = lane.source_highway === "service" ? guide.service_width_m : guide.lane_width_m;
    if (width < minimum) findings.push(`Lane width ${width.toFixed(2)} m 小於 ${minimum} m（${guide.width_cite}）`);
    const row = { spot, kind: movement ? "Junction movement" : "Lane", road: lane.source_name ?? lane.source_highway ?? null,
      lane_width_m: Number.isFinite(width) ? width : null, width_source: lane.design_offset_m === undefined ? "import estimate" : "Map data",
      turn_radius_m: movement?.curve_min_radius_m ?? null,
      lanes_here: lane.source_lane_count ?? null, lanes_after: next?.source_lane_count ?? null,
      length_to_next_junction_m: Math.round(lengthOf((next ?? lane).centerline_m)), sight: "未計算（交通Map data沒有遮蔽物）" };
    if (row.lanes_after !== null && row.lanes_after < row.lanes_here) row.lane_drop = true;
    if (row.turn_radius_m !== null && row.turn_radius_m < CAR_RADIUS_M) findings.push(`動線最小半徑 ${row.turn_radius_m.toFixed(1)} m，小於小客車走得出的 ${CAR_RADIUS_M} m：匯入的幾何可能有問題`);
    if (row.length_to_next_junction_m < SHORT_PIECE_M) findings.push(`下游路段只有 ${row.length_to_next_junction_m} m 就到下一個節點：可能是匯入把路口切得太碎`);
    const group = movement && map.signal_groups?.find(item => item.movement_ids?.includes(movement.id));
    if (group) {
      // ITE red clearance (W + L) / V (FHWA, Signal Timing on a Shoestring, section IV); V the posted or assumed speed, L 6 m assumed
      const need = (lengthOf(movement.path_m) + 6) / (lane.source_speed_mps ?? 50 / 3.6);
      row.all_red_s = timing.all_red_s;
      row.clearance_needed_s = Math.round(need * 10) / 10;
      if (crossing && need > timing.all_red_s + 0.5) findings.push(`全紅 ${timing.all_red_s} 秒短於清道所需約 ${row.clearance_needed_s} 秒（ITE 公式 (W+L)/V）。時制是import estimate的，屬匯入問題，不是現場設計`);
    } else if (movement) row.control = "Unsignalised";
    return row;
  });
  const paths = spots.map(spot => movements.get(spot)?.path_m);
  let angle = null;
  if (spots.length === 2 && paths[0] && paths[1]) {
    angle = crossingAngle(paths[0], paths[1]);
    const meet = movements.get(spots[0]).conflict_movement_ids?.includes(spots[1]);
    if (meet && angle !== null && angle > 10 && angle < guide.angle_deg) findings.push(`兩動線交角約 ${angle} 度，小於 ${guide.angle_deg} 度（${guide.angle_cite}）`);
  }
  return { country: timing.country ?? null, spots: rows, conflict_angle_deg: angle,
    findings: findings.length ? [...new Set(findings)] : ["No design threshold exceeded. Check driver behaviour and map import."] };
}

/** Contacts grouped by the pair of places the two came from, over several runs; rate per 1,000 vehicles through those places. */
export function hotspots(runs, map, { least = 2, limit = 10 } = {}) {
  const groups = new Map();
  for (const run of runs) for (const row of run.encounters) {
    if (row.secondary) continue;
    const spots = [...new Set(row.parties.map(party => party.spot).filter(Boolean))].sort();
    if (!spots.length) continue;
    const key = `${spots.join(" + ")} ${row.type}`;
    if (!groups.has(key)) groups.set(key, { spots, type: row.type, count: 0 });
    groups.get(key).count++;
  }
  return [...groups.values()].filter(row => row.count >= least).map(({ spots, type, count }) => {
    const exposure = runs.reduce((sum, run) => sum + spots.reduce((n, spot) => n + (run.exposure[spot] ?? 0), 0), 0);
    const [low, high] = poissonInterval(count);
    const per = value => exposure ? Math.round(value / exposure * 1e4) / 10 : null;
    return { spots, type, type_text: contactTypeText(type), count, vehicles_through: exposure, per_1000: per(count), per_1000_95: [per(low), per(high)],
      ...(map && { geometry: hotspotGeometry(map, spots) }) };
  }).sort((a, b) => b.count - a.count || b.per_1000 - a.per_1000).slice(0, limit);
}
