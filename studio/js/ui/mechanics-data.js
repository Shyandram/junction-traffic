// Data extraction for the mechanics and sensor charts (UI-8, spec docs/superpowers/specs/2026-12-08-ui8-mechanics-charts.md).
// Everything here reads fields the C++ core already writes into the replay; nothing is simulated or invented. The one derived quantity is
// the deceleration, which is the difference of the speeds of two consecutive replay frames (the core writes no acceleration).
// Pure functions: they run in the browser and in Node tests. A "frame" here is { time (s), observation } as ReplaySource holds it.

const EPS = 1e-9;
const norm3 = v => (Array.isArray(v) && v.length >= 2 && v.every(Number.isFinite) ? Math.hypot(v[0], v[1], v[2] ?? 0) : null);
const dist3 = (a, b) => (Array.isArray(a) && Array.isArray(b) && a.length >= 2 && b.length >= 2 ? Math.hypot(a[0] - b[0], a[1] - b[1], (a[2] ?? 0) - (b[2] ?? 0)) : null);
const dist2 = (a, b) => (Array.isArray(a) && Array.isArray(b) && a.length >= 2 && b.length >= 2 ? Math.hypot(a[0] - b[0], a[1] - b[1]) : null);
const finite = value => (Number.isFinite(value) ? value : null);

// Charts that need core output the replay does not carry today. `needs` is the core output that would make them possible.
export const UNAVAILABLE_CHARTS = Object.freeze([
  { id: "tyre_slip", title: "Wheel slip",
    reason: "Wheel slip is not recorded.",
    needs: "Per-wheel slip data is required" },
  { id: "head_injury", title: "Head injury criterion (HIC)",
    reason: "Head acceleration is unavailable.",
    needs: "Time-resolved head acceleration is required" },
  { id: "injury_level", title: "Injury severity",
    reason: "No injury rating is available.",
    needs: "A validated injury model is required" },
  { id: "body_part_contact", title: "Body segment impacts",
    reason: "Segment forces are unavailable.",
    needs: "Individual segment forces are required" },
]);

export function unavailableCharts(id) {
  return id === undefined ? UNAVAILABLE_CHARTS : UNAVAILABLE_CHARTS.find(item => item.id === id) ?? null;
}

// --- events ------------------------------------------------------------------------------------------------------------

const rawOf = event => event?.raw ?? event;

// All `contact` events, in replay order. Items may be described events ({ raw, time, tick }) or raw core events (give `time` yourself or a stepS).
export function contactEvents(events, { stepS = 0.1 } = {}) {
  const out = [];
  for (const item of events ?? []) {
    const raw = rawOf(item);
    if (raw?.type !== "contact" || !Array.isArray(raw.agent_ids) || raw.agent_ids.length < 2) continue;
    const tick = Number.isFinite(raw.tick) ? raw.tick : Number.isFinite(item.tick) ? item.tick : null;
    const tickTime = Number.isFinite(item.time) ? item.time : Number.isFinite(tick) ? tick * stepS : null;
    if (tickTime === null) continue;
    // contact_time_ns is the moment inside the step; keep it only when it lies in the step that ends at the event's tick.
    const inner = Number.isFinite(raw.contact_time_ns) ? raw.contact_time_ns / 1e9 : null;
    const time = inner !== null && tickTime - inner >= -EPS && tickTime - inner <= stepS * 1.5 ? inner : tickTime;
    out.push({
      index: out.length, tick, time_s: time, ids: [String(raw.agent_ids[0]), String(raw.agent_ids[1])], kind: raw.kind ?? null, severity: raw.severity ?? null,
      closing_speed_mps: finite(raw.closing_speed_mps), relative_speed_mps: finite(raw.relative_speed_mps),
      dissipated_energy_j: finite(raw.dissipated_energy_j), normal_impulse_ns: finite(raw.normal_impulse_ns),
      position_m: Array.isArray(raw.position_m) ? raw.position_m : null,
      damage: Array.isArray(raw.damage) ? raw.damage.map(row => (row ? { zone: row.zone ?? null, crush_m: finite(row.crush_m), energy_j: finite(row.energy_j),
        delta_v_mps: finite(row.delta_v_mps), disabled: row.disabled === true } : null)) : [null, null],
    });
  }
  return out;
}

export function riderOutcomeEvents(events, { stepS = 0.1 } = {}) {
  const out = [];
  for (const item of events ?? []) {
    const raw = rawOf(item);
    if (raw?.type !== "rider_outcome" || typeof raw.agent_id !== "string") continue;
    const tickTime = Number.isFinite(item.time) ? item.time : Number.isFinite(raw.tick) ? raw.tick * stepS : null;
    if (tickTime === null) continue;
    out.push({ id: raw.agent_id, time_s: tickTime, outcome: raw.outcome ?? null, position_m: Array.isArray(raw.position_m) ? raw.position_m : null });
  }
  return out;
}

// The agent ids whose rows the charts need (so a long replay is not kept whole in memory).
export function involvedIds(events, opts) {
  const ids = new Set();
  for (const contact of contactEvents(events, opts)) for (const id of contact.ids) ids.add(id);
  for (const outcome of riderOutcomeEvents(events, opts)) { ids.add(outcome.id); ids.add(`${outcome.id}-rider`); }
  return ids;
}

// --- frames ------------------------------------------------------------------------------------------------------------

// The part of one frame the charts use. agents/ragdolls/riders are kept only for `involved` ids; scans and weather always.
export function compactFrame(frame, involved) {
  const obs = frame?.observation ?? {};
  const agents = {};
  for (const row of obs.agents ?? []) {
    if (!row || !involved.has(row.id)) continue;
    agents[row.id] = { type: row.type ?? null, pos: Array.isArray(row.position_m) ? row.position_m : null, vel: Array.isArray(row.velocity_mps) ? row.velocity_mps : null,
      state: row.physics_state ?? null };
  }
  const ragdolls = {};
  for (const row of obs.ragdolls ?? []) {
    if (row && involved.has(row.id)) ragdolls[row.id] = { peak_speed_mps: finite(row.peak_speed_mps), settled: row.physics_state === "settled" };
  }
  const riders = {};
  for (const row of obs.riders ?? []) {
    if (!row) continue;
    const bike = row.source_vehicle_id ?? String(row.id ?? "").replace(/-rider$/, "");
    if (involved.has(bike) || involved.has(row.id)) {
      riders[bike] = { id: row.id ?? null, pos: Array.isArray(row.position_m) ? row.position_m : null, vel: Array.isArray(row.velocity_mps) ? row.velocity_mps : null,
        phase: row.phase ?? null, outcome: row.outcome ?? null, airtime_s: finite(row.airtime_s) };
    }
  }
  const scans = [];
  for (const m of obs.range_measurements ?? []) {
    if (!m || typeof m.sensor_id !== "string") continue;
    const lidar = m.type === "lidar";
    const echoes = (lidar ? m.points : m.detections) ?? [];
    scans.push({ sensor_id: m.sensor_id, type: lidar ? "lidar" : "radar", tick: Number.isFinite(m.tick) ? m.tick : obs.tick ?? null, status: m.status ?? null,
      pos: Array.isArray(m.pose?.position_m) ? m.pose.position_m : null,
      echoes: echoes.filter(e => Number.isFinite(e?.range_m)).map(e => ({ range_m: e.range_m, kind: e.return_kind ?? "hard_target",
        margin_db: finite(e.detection_margin_db), rain_db: finite(e.rain_attenuation_db) })) });
  }
  const weather = obs.weather ? { volumes: Array.isArray(obs.weather.volumes) ? obs.weather.volumes : [], ambient: obs.weather.ambient ?? null } : null;
  return { t: frame.time, tick: obs.tick ?? null, agents, ragdolls, riders, scans, weather };
}

// Walks a ReplaySource (or any object with frames[i].time, frame(i), events, scenes) without blocking the page for long.
export async function collectFromSource(source, { onProgress = null, isCancelled = () => false, chunk = 40 } = {}) {
  const stepS = Number.isFinite(source.stepSeconds) ? source.stepSeconds : 0.1;
  const events = source.events ?? [];
  const involved = involvedIds(events, { stepS });
  const frames = [];
  const total = source.frames.length;
  for (let i = 0; i < total; i++) {
    frames.push(compactFrame({ time: source.frames[i].time, observation: source.frame(i) }, involved));
    if (i % chunk === chunk - 1) {
      onProgress?.(i + 1, total);
      await new Promise(resolve => setTimeout(resolve, 0));
      if (isCancelled()) return null;
    }
  }
  onProgress?.(total, total);
  const sensors = new Map();
  for (const scene of source.scenes ?? []) for (const row of scene.range_sensors?.sensors ?? []) if (row?.id) sensors.set(row.id, row);
  return buildMechanicsData({ frames, events, stepS, rangeSensors: [...sensors.values()] });
}

// --- assembling ---------------------------------------------------------------------------------------------------------

// frames: compact frames (compactFrame) in time order.
export function buildMechanicsData({ frames, events, stepS = 0.1, rangeSensors = [] }) {
  const contacts = contactEvents(events, { stepS });
  const outcomes = riderOutcomeEvents(events, { stepS });
  return {
    stepS, frameCount: frames.length, duration_s: frames.length ? frames.at(-1).t - frames[0].t : 0,
    contacts, curves: contacts.map(contact => collisionCurves(frames, contact)),
    people: bodyMeasures(frames, contacts, outcomes),
    sensors: sensorScans(frames, rangeSensors),
  };
}

// The median spacing of the frames in a window: the time resolution the finite differences really have.
function spacing(times) {
  const gaps = [];
  for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
  gaps.sort((a, b) => a - b);
  return gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;
}

// Speed, deceleration and displacement of both parties of one contact. Time is seconds from the contact (negative = before).
// decel (positive = slowing down) sits at the middle of the two frames it was taken from, and only between two consecutive frames that both have a speed.
export function collisionCurves(frames, contact, { beforeS = 1, afterS = 3 } = {}) {
  const t0 = contact.time_s;
  let ref = -1;
  frames.forEach((frame, index) => { if (frame.t <= t0 + EPS) ref = index; });
  if (ref < 0) ref = 0;
  const refTime = frames[ref]?.t ?? t0;
  const participants = contact.ids.map(id => {
    const speed = [], decel = [], disp = [];
    let previous = null;
    const refPos = frames[ref]?.agents[id]?.pos ?? null;
    const times = [];
    frames.forEach((frame, index) => {
      if (frame.t < t0 - beforeS - EPS || frame.t > t0 + afterS + EPS) { previous = null; return; }
      const row = frame.agents[id];
      const v = row ? norm3(row.vel) : null;
      if (v === null) { previous = null; return; }
      times.push(frame.t);
      speed.push({ t_s: frame.t - t0, v });
      if (previous && previous.index === index - 1 && frame.t > previous.t) {
        decel.push({ t_s: (frame.t + previous.t) / 2 - t0, v: (previous.v - v) / (frame.t - previous.t) });
      }
      previous = { index, t: frame.t, v };
      if (index >= ref) {
        const d = dist3(row.pos, refPos);
        if (d !== null) disp.push({ t_s: frame.t - t0, v: d });
      }
    });
    let peak = null;
    for (const point of decel) if (peak === null || point.v > peak.v) peak = point;
    return { id, type: frames.map(frame => frame.agents[id]?.type).find(Boolean) ?? null, speed, decel, disp, peak_decel_mps2: peak?.v ?? null,
      peak_decel_at_s: peak?.t_s ?? null, frame_spacing_s: spacing(times) };
  });
  return { contact_index: contact.index, time_s: t0, ref_time_s: refTime, participants };
}

// --- people hit by a vehicle ----------------------------------------------------------------------------------------------

export const OUTCOME_LABELS = Object.freeze({ stayed: "Stayed on bike", fell_with_bike: "Slid with bike", thrown_over: "Thrown over", thrown_aside: "Ejected", left_behind: "Trailing bike" });

// One entry per struck pedestrian (a `contact` of kind `pedestrian`, or any contact whose party is a pedestrian) and per motorcycle with a
// `rider_outcome`. Only what the core wrote: closing speed (contact), body peak speed (ragdoll), the speed curve, and the distance between two
// positions the core wrote (before the hit and at rest). `rest_s` is null when the body had not settled when the replay ended.
export function bodyMeasures(frames, contacts, outcomes) {
  const people = [];
  const typeOf = id => frames.map(frame => frame.agents[id]?.type).find(Boolean) ?? null;
  const seen = new Set();
  for (const contact of contacts) {
    const personIndex = contact.ids.findIndex(id => typeOf(id) === "pedestrian");
    if (personIndex < 0 || outcomes.some(o => `${o.id}-rider` === contact.ids[personIndex])) continue;
    const id = contact.ids[personIndex];
    if (seen.has(id)) continue;
    seen.add(id);
    const other = contact.ids[1 - personIndex];
    const t0 = contact.time_s;
    let ref = -1;
    frames.forEach((frame, index) => { if (frame.t <= t0 + EPS) ref = index; });
    if (ref < 0) ref = 0;
    const curve = [];
    let restIndex = -1, peak = null;
    frames.forEach((frame, index) => {
      const row = frame.agents[id];
      const v = row ? norm3(row.vel) : null;
      if (v !== null && index >= ref) curve.push({ t_s: frame.t - t0, v });
      const body = frame.ragdolls[id];
      if (body && Number.isFinite(body.peak_speed_mps)) peak = Math.max(peak ?? 0, body.peak_speed_mps);
      if (index > ref && restIndex < 0 && (row?.state === "settled" || body?.settled)) restIndex = index;
    });
    const last = restIndex >= 0 ? restIndex : frames.length - 1;
    people.push({
      kind: "pedestrian", id, struck_by: other, contact_index: contact.index, closing_speed_mps: contact.closing_speed_mps,
      body_peak_speed_mps: peak, curve, moved_m: dist2(frames[ref]?.agents[id]?.pos, frames[last]?.agents[id]?.pos),
      rest_s: restIndex >= 0 ? frames[restIndex].t - t0 : null,
      vehicle_delta_v_mps: contact.damage[1 - personIndex]?.delta_v_mps ?? null, vehicle_severity: contact.severity,
    });
  }
  for (const outcome of outcomes) {
    const t0 = outcome.time_s;
    const bike = outcome.id;
    const contact = contacts.filter(item => item.ids.includes(bike) && item.time_s <= t0 + 1e-6).at(-1) ?? contacts.find(item => item.ids.includes(bike)) ?? null;
    const curve = [];
    let airtime = null, restIndex = -1, first = null;
    frames.forEach((frame, index) => {
      const row = frame.riders[bike];
      if (!row) return;
      first ??= row;
      const v = norm3(row.vel);
      if (v !== null) curve.push({ t_s: frame.t - t0, v });
      if (Number.isFinite(row.airtime_s)) airtime = Math.max(airtime ?? 0, row.airtime_s);
      if (restIndex < 0 && row.phase === "rest") restIndex = index;
    });
    const lastPos = [...frames].reverse().map(frame => frame.riders[bike]).find(row => row?.pos)?.pos ?? null;
    const restPos = restIndex >= 0 ? frames[restIndex].riders[bike].pos : lastPos;
    people.push({
      kind: "rider", id: first?.id ?? `${bike}-rider`, bike_id: bike, outcome: outcome.outcome, outcome_label: OUTCOME_LABELS[outcome.outcome] ?? outcome.outcome,
      struck_by: contact ? contact.ids.find(id => id !== bike) ?? null : null, contact_index: contact?.index ?? null,
      closing_speed_mps: contact?.closing_speed_mps ?? null, curve, airtime_s: airtime,
      moved_m: dist2(outcome.position_m, restPos), rest_s: restIndex >= 0 ? frames[restIndex].t - t0 : null,
      vehicle_delta_v_mps: contact ? contact.damage[contact.ids.indexOf(bike) === 0 ? 1 : 0]?.delta_v_mps ?? null : null,
      vehicle_severity: contact?.severity ?? null, separated: first !== null,
    });
  }
  return people;
}

// --- sensors and weather --------------------------------------------------------------------------------------------------

// Mirrors WeatherVolume::contains (native/core/world/weather.cpp:8-29): a box, or a box with a triangular floor and a height.
export function volumeContains(volume, point) {
  const lo = volume.min_m, hi = volume.max_m;
  if (!Array.isArray(lo) || !Array.isArray(hi) || !Array.isArray(point)) return false;
  const floor = Array.isArray(volume.floor_triangle_m) ? volume.floor_triangle_m : null;
  for (let i = 0; i < 3; i++) {
    if (!(point[i] >= lo[i])) return false;
    if (floor ? point[i] > hi[i] : !(point[i] < hi[i])) return false;
  }
  if (!floor) return true;
  const [a, b, c] = floor;
  const bx = b[0] - a[0], by = b[1] - a[1], cx = c[0] - a[0], cy = c[1] - a[1];
  const dx = point[0] - a[0], dy = point[1] - a[1];
  const determinant = bx * cy - by * cx;
  const u = (cy * dx - cx * dy) / determinant, v = (bx * dy - by * dx) / determinant;
  const above = point[2] - a[2] - (b[2] - a[2]) * u - (c[2] - a[2]) * v;
  const tolerance = 1e-10;
  return u >= -tolerance && v >= -tolerance && u + v <= 1 + tolerance && above >= 0 && above < (volume.height_m ?? Infinity);
}

// Rain at a sensor, by the rule of native/core/world/perception.cpp:90-98: the largest rain of the active volumes that contain the point, or the
// ambient rain unless one of those volumes shelters the point. Fog is the sum of the extinctions of the active volumes that contain the point
// (the core writes no ambient extinction into the replay, so only local fog volumes count here).
export function weatherAtPoint(weather, point, tick) {
  if (!weather) return { rain_mm_h: null, fog_per_m: null };
  let local = 0, fog = 0, sheltered = false;
  for (const volume of weather.volumes ?? []) {
    if (Number.isFinite(tick) && (tick < volume.tick || tick >= volume.until_tick)) continue;
    if (!point || !volumeContains(volume, point)) continue;
    local = Math.max(local, Number(volume.rain_mm_h) || 0);
    fog += Number(volume.optical_extinction_per_m) || 0;
    sheltered ||= volume.shelter_from_ambient === true;
  }
  const ambientRain = Number(weather.ambient?.rain_mm_h);
  return { rain_mm_h: Math.max(local, sheltered || !Number.isFinite(ambientRain) ? 0 : ambientRain), fog_per_m: fog };
}

// One entry per sensor with the farthest real target of every scan. Rain clutter and fog backscatter are returns, not targets, and are only counted.
export function sensorScans(frames, rangeSensors = []) {
  const config = new Map((rangeSensors ?? []).map(row => [row.id, row]));
  const sensors = new Map();
  for (const frame of frames) {
    for (const scan of frame.scans) {
      let entry = sensors.get(scan.sensor_id);
      if (!entry) {
        const cfg = config.get(scan.sensor_id);
        entry = { id: scan.sensor_id, type: scan.type, rated_range_m: finite(cfg?.range_m), scans: [], unavailable: 0, no_position: false };
        sensors.set(scan.sensor_id, entry);
      }
      if (scan.status === "mount_damaged" || scan.status === "mount_unavailable") { entry.unavailable += 1; continue; }
      const point = scan.pos ?? config.get(scan.sensor_id)?.position_m ?? null;
      if (!point) entry.no_position = true;
      const targets = scan.echoes.filter(echo => echo.kind === "hard_target");
      const farthest = targets.reduce((best, echo) => (best === null || echo.range_m > best.range_m ? echo : best), null);
      const weather = weatherAtPoint(frame.weather, point, scan.tick ?? frame.tick);
      entry.scans.push({ t_s: frame.t, farthest_m: farthest?.range_m ?? null, targets: targets.length, clutter: scan.echoes.length - targets.length,
        margin_db: farthest?.margin_db ?? null, rain_db: farthest?.rain_db ?? null, ...weather });
    }
  }
  return [...sensors.values()];
}

// Whether the detection margin (dB) can be offered for these sensors: only radars with the rain model write it.
export const hasMargin = sensors => sensors.some(sensor => sensor.scans.some(scan => Number.isFinite(scan.margin_db)));
export const hasWeather = sensors => sensors.some(sensor => sensor.scans.some(scan => Number.isFinite(scan.rain_mm_h)));
