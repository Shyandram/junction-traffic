// G12 F0, Task 9: symmetric trajectory measures. New-file module: no existing module imports it and it changes no engine
// behaviour. The same functions read Junction frames and SUMO FCD output (R8): both are first turned into `Sample`s, the
// vehicle centre in map coordinates, and every measure works on samples only. No SUMO lanechange-output and no SUMO detectors
// are used; the Junction events `missed_exit` and `lane_change_blocked` are read only by `junctionEventCrossCheck`.
//
// Geometry. Positions are projected onto the lane centerline polylines (ruling F0-T3a: analytic `s_m` and the engine's chord
// stations differ, so no measure assumes `s_m`). A station is the engine's chord station of that polyline (engineStations),
// the convention of `source_s_m` in the zones. SUMO positions are never used: SUMO lane lengths differ from Junction intervals
// by up to 0.5 m (ruling F0-T8b), and FCD x,y are Junction map coordinates because the built net has no offset (F0-T8e). So a
// SUMO sample needs the lane table only for its Junction lane id.
//
// Lane line. Between two laterally adjacent lanes the line is the polyline midway between their centerlines, taken at the
// union of both lanes' vertex reference stations, so it is exact for the piecewise-linear lanes. A lane change is the instant
// the vehicle centre crosses it. Time and position are interpolated linearly between the two samples around the crossing.
// [選擇] The line is a chain of segments per adjacent pair, and a crossing needs both samples to project inside the chain. So a
// crossing within a few millimetres of a chain end (where the two lanes stop being adjacent, for example the end of an acceleration
// lane) can be missed: a sample's projection on a sloped end segment falls past the end by its lateral offset times the slope.
//
// Samples. [選擇] Invalid Junction agents are dropped, and a vehicle's consecutive valid samples are interpolated across any gap (M-9): the
// engine emits a valid agent every tick from spawn to despawn, and SUMO has no gaps, so no gap occurs in the runs F0 makes.
//
// Station lines. One line per lane and section, at the section's midpoint (a reference station), across the lane's width,
// directed along the lane. Flow and speed come from `compileDirectedLine` and `directedLineCrossing`
// (research/directed-line-observer.mjs, read-only use), first crossing per vehicle and line.
//
// Forced-change failures (spec F0 item 6). `missed_exit` and `unfinished_required` are symmetric. `stalled_at_lane_end` is
// report-only and asymmetric: see STALLED_AT_LANE_END_NOTE.
import { compileDirectedLine, directedLineCrossing } from './directed-line-observer.mjs';
import { corridorVehicleFootprint } from './corridor-world.mjs';
import { engineStations } from './freeway-geometry.mjs';
import { laneChangeWindowEndM } from './freeway-sumo-export.mjs';
import { localAt, pointAt } from './freeway-sumo-export.mjs';

const TOL = 1e-9;

export const STALLED_AT_LANE_END_NOTE = 'stalled_at_lane_end is report-only and asymmetric: before an exit, Junction waits at its zone\'s hold point on a '
  + 'through lane id that continues (R30), so Junction rarely counts there, while SUMO waits at the edge end before the diverge; on a dead-end '
  + 'acceleration lane Junction holds inside the zone, which ends 85 m before the lane end, while SUMO may change out anywhere in the freed taper (F0-T8f). '
  + 'The symmetric count is unfinished_required, which catches both sides. No Q quantity uses stalled_at_lane_end.';

const fail = (message) => { throw new Error(message); };
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------------------------------------------
// Samples.

/** Samples from CorridorWorld frames: the centre is `position_m`, the speed the norm of `velocity_mps`. */
export function junctionSamples(frames, step_s) {
  if (!Array.isArray(frames)) fail('frames must be an array');
  if (!(finite(step_s) && step_s > 0)) fail('step_s must be positive');
  const out = [];
  for (const frame of frames) {
    const { tick, agents } = frame.observation;
    for (const a of agents) {
      if (a.valid !== true) continue;
      if (!Array.isArray(a.position_m) || !Array.isArray(a.velocity_mps)) fail(`agent ${a.id} has no position_m or velocity_mps`);
      out.push({ t_s: tick * step_s, id: a.id, type: a.type, x: a.position_m[0], y: a.position_m[1], speed_mps: Math.hypot(...a.velocity_mps),
        lane_id: typeof a.lane_id === 'string' ? a.lane_id : null });
    }
  }
  return out;
}

const attrsOf = (text) => Object.fromEntries([...text.matchAll(/([A-Za-z_:][\w:.-]*)="([^"]*)"/g)].map((m) => [m[1], m[2]]));

/**
 * Samples from SUMO FCD output. FCDOutput.md:52-53 defines x,y as the centre of the front bumper and :55 defines angle as navigational
 * (0 at 12 o'clock, clockwise), so the heading is (sin a, cos a) and centre = front - (L/2) heading, with L from `lengthsByType`.
 * An approximation on curves and during a lane change: SUMO's angle is the vehicle's, and the body is taken as a straight segment.
 * `lane_table` (exportSumoPlain) maps a SUMO lane to its Junction lane. A sample on an internal lane (`:...`) keeps the vehicle's
 * previous lane id, and null before its first mapped one.
 */
export function sumoSamples(fcdXml, lengthsByType, { lane_table } = {}) {
  if (typeof fcdXml !== 'string') fail('fcdXml must be a string');
  if (lengthsByType === null || typeof lengthsByType !== 'object') fail('lengthsByType is required');
  const junctionLane = new Map((lane_table ?? []).map((r) => [r.sumo_lane_id, r.junction_lane_id]));
  const lastLane = new Map();
  const out = [];
  let time = null;
  for (const m of fcdXml.matchAll(/<timestep\s([^>]*)>|<vehicle\s([^>]*?)\/?>/g)) {
    if (m[1] !== undefined) { time = Number(attrsOf(m[1]).time); continue; }
    const v = attrsOf(m[2]);
    if (time === null || !Number.isFinite(time)) fail('FCD vehicle outside a timestep');
    if (!Object.hasOwn(lengthsByType, v.type)) fail(`no length for vehicle type ${v.type}`);
    const length = lengthsByType[v.type];
    const angle = (Number(v.angle) * Math.PI) / 180;
    let lane = lastLane.get(v.id) ?? null;
    if (v.lane !== undefined && !v.lane.startsWith(':') && junctionLane.has(v.lane)) lane = junctionLane.get(v.lane);
    lastLane.set(v.id, lane);
    out.push({ t_s: time, id: v.id, type: v.type, x: Number(v.x) - (length / 2) * Math.sin(angle), y: Number(v.y) - (length / 2) * Math.cos(angle),
      speed_mps: Number(v.speed), lane_id: lane });
  }
  return out;
}

const tracks = (samples) => {
  const byVehicle = Map.groupBy(samples, (s) => s.id);
  return new Map([...byVehicle].map(([id, list]) => [id, [...list].sort((a, b) => a.t_s - b.t_s)]));
};
// F1-R9: a two-lane exit lists both of its ramp lanes; every other exit has its one.
const rampIdsOf = (x) => x.ramp_lane_ids ?? [x.ramp_lane_id];
const pairs = function* (list) { for (let i = 1; i < list.length; i += 1) yield [list[i - 1], list[i]]; };

// ---------------------------------------------------------------------------------------------------------------
// Template geometry.

const cache = new WeakMap();

// The reference chain: through-0 and, after a seam (an end-merge cut, R30), the through lanes that follow it by successors. Their
// vertices are the reference vertices, so a lane's own vertices are a run of them (the template's fractional-index mapping, F0-T3a;
// the same relation Task 8 builds, extended over seams so end-merge templates, which Task 8 does not export, can still be measured).
function referenceFrame(map) {
  const byId = new Map(map.lanes.map((l) => [l.id, l]));
  const chain = [];
  for (let l = byId.get('through-0'); l; l = l.successors.map((s) => byId.get(s)).find((n) => n?.element_role === 'through' && n.id.startsWith('through-0'))) chain.push(l);
  if (chain.length === 0) fail('the template has no through-0 lane');
  const R = [];
  for (const l of chain) {
    const st = engineStations(l.centerline_m).map((x) => l.reference_s_m[0] + x);
    R.push(...(R.length > 0 && Math.abs(R.at(-1) - st[0]) <= 1e-4 ? st.slice(1) : st));
  }
  const lanes = new Map();
  for (const l of map.lanes) {
    const st = engineStations(l.centerline_m);
    const ia = R.findIndex((r) => Math.abs(r - l.reference_s_m[0]) <= 1e-4);
    const ib = ia + st.length - 1;
    if (ia < 0 || ib >= R.length || Math.abs(R[ib] - l.reference_s_m[1]) > 1e-4) fail(`internal: lane ${l.id} is not a run of reference vertices`);
    lanes.set(l.id, { lane: l, st, ia });
  }
  return { R, lanes, chain };
}

function polylineOf(lane) {
  const P = lane.centerline_m;
  return { P, st: engineStations(P) };
}

// Nearest point of an xy polyline: segment index, unclamped parameter, clamped parameter, distance and the signed side (left > 0).
function nearest(P, [x, y]) {
  let best = null;
  for (let j = 0; j + 1 < P.length; j += 1) {
    const [ax, ay] = P[j];
    const [dx, dy] = [P[j + 1][0] - ax, P[j + 1][1] - ay];
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) continue;
    const raw = ((x - ax) * dx + (y - ay) * dy) / len2;
    const f = Math.max(0, Math.min(1, raw));
    const [qx, qy] = [ax + f * dx, ay + f * dy];
    const dist = Math.hypot(x - qx, y - qy);
    if (best === null || dist < best.dist - 1e-12) {
      const side = dx * (y - ay) - dy * (x - ax); // cross(direction, p - a): left of the direction is positive
      best = { j, raw, f, dist, d: side === 0 ? 0 : Math.sign(side) * dist, len: Math.sqrt(len2), tx: dx / Math.sqrt(len2), ty: dy / Math.sqrt(len2) };
    }
  }
  return best;
}

function geometry(template) {
  if (cache.has(template)) return cache.get(template);
  const { map, layout, lowering } = template;
  if (!map || !Array.isArray(map.lanes) || !layout || !lowering) fail('template must come from buildFreewayTemplate');
  const frame = referenceFrame(map);
  const lanes = new Map(map.lanes.map((l) => [l.id, { lane: l, ...polylineOf(l) }]));
  for (const g of lanes.values()) g.length = g.st.at(-1);
  const noseOf = new Map(layout.elements.map((e) => [e.id, e.stations?.nose_m]));
  const refAt = (id, S) => {
    const g = lanes.get(id);
    const x = localAt(frame, id, S);
    let j = 0;
    while (j + 2 < g.st.length && g.st[j + 1] < x) j += 1;
    const [dx, dy] = [g.P[j + 1][0] - g.P[j][0], g.P[j + 1][1] - g.P[j][1]];
    const n = Math.hypot(dx, dy);
    return { point: pointAt(frame, id, x), tangent: [dx / n, dy / n], local: x };
  };
  const coversRef = (l, S) => l.reference_s_m[0] - TOL <= S && S <= l.reference_s_m[1] + TOL;

  // Lane lines: per elementary segment between lane starts and ends, the adjacent pairs ordered by offset from the reference lane.
  const referenceLane = (S) => frame.chain.find((l) => coversRef(l, S)).id;
  const cuts = [...new Set(map.lanes.flatMap((l) => l.reference_s_m))].sort((a, b) => a - b);
  const vertexRefs = (l) => {
    const g = lanes.get(l.id);
    const ia = frame.lanes.get(l.id).ia;
    return g.st.map((_, k) => frame.R[ia + k]);
  };
  const chains = [];
  for (let i = 0; i + 1 < cuts.length; i += 1) {
    const [a, b] = [cuts[i], cuts[i + 1]];
    if (b - a <= TOL) continue;
    const mid = (a + b) / 2;
    const ref = refAt(referenceLane(mid), mid);
    const present = map.lanes.filter((l) => l.reference_s_m[0] <= a + TOL && l.reference_s_m[1] >= b - TOL).map((l) => {
      const p = refAt(l.id, mid).point;
      return { l, d: (p[0] - ref.point[0]) * -ref.tangent[1] + (p[1] - ref.point[1]) * ref.tangent[0] };
    }).sort((p, q) => p.d - q.d);
    for (let k = 0; k + 1 < present.length; k += 1) {
      const [right, left] = [present[k].l, present[k + 1].l];
      const stations = [a, ...[...vertexRefs(right), ...vertexRefs(left)].filter((s) => s > a + TOL && s < b - TOL), b].sort((p, q) => p - q)
        .filter((s, n, arr) => n === 0 || s - arr[n - 1] > TOL);
      const pts = stations.map((S) => {
        const [p, q] = [refAt(right.id, S).point, refAt(left.id, S).point];
        return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
      });
      const open = chains.findLast((c) => c.right === right.id && c.left === left.id && Math.abs(c.end_ref - a) <= TOL);
      if (open) { open.pts.push(...pts.slice(1)); open.end_ref = b; } else chains.push({ right: right.id, left: left.id, pts, end_ref: b, limit: right.width_m + left.width_m });
    }
  }

  // Acceleration lanes and their [start, end] stations (lane-local): a dead-end lane's ramp part before the nose is the ramp, not
  // the acceleration lane, so it starts at the nose. [選擇] The end is the lane end, so the span includes the taper (nose to ml_end 430 is the
  // zone ML, ml_end to 515 the taper): a Junction merge falls in fractions [0, ML/(ML + taper)], and a larger fraction is a SUMO-only taper
  // merge (F0-T8f). Ruling F0-T9d accepts this span (provenance.md, Task 9 fix round 1).
  const accel = new Map();
  const weaves = new Map((lowering.weaves ?? []).map((w) => [w.lane_id, w]));
  for (const l of map.lanes) {
    const g = lanes.get(l.id);
    const weave = weaves.get(l.id);
    // F1-R5 (Task 9): a weave lane is the acceleration span from the entrance nose to the exit nose (F0-T9d's span rule on the auxiliary lane).
    if (weave) accel.set(l.id, [localAt(frame, l.id, weave.entrance_nose_m), localAt(frame, l.id, weave.exit_nose_m)]);
    else if (l.element_role === 'acceleration') accel.set(l.id, [0, g.length]);
    else if (l.element_role === 'ramp_acceleration') {
      const nose = noseOf.get(l.element_id);
      if (!finite(nose)) fail(`lane ${l.id}: the nose station of ${l.element_id} is unknown`);
      accel.set(l.id, [localAt(frame, l.id, nose), g.length]);
    }
  }

  const required = map.lane_change_zones.filter((z) => z.trigger === undefined);
  const successors = new Map(map.lanes.map((l) => [l.id, l.successors]));
  const reach = (from, to, transfers) => {
    const seen = new Set([from]);
    const queue = [from];
    while (queue.length > 0) {
      const at = queue.shift();
      if (at === to) return true;
      const next = [...successors.get(at) ?? [], ...(transfers ? required.filter((z) => z.source_lane_id === at).map((z) => z.target_lane_id) : [])];
      for (const n of next) if (lanes.has(n) && !seen.has(n)) { seen.add(n); queue.push(n); }
    }
    return false;
  };

  const g = { map, frame, lanes, chains, accel, noseOf, refAt, coversRef, required, reach, exits: lowering.exits ?? [] };
  cache.set(template, g);
  return g;
}

// F0-T9b: a sample's lane is the lane whose centerline is nearest to its x,y, among the lanes within one lane width (the same projection as
// F0-T3a), never the simulator's own label. Where two lanes tie, the one earlier in map.lanes wins. null when no lane is that close.
function laneAt(geo, x, y) {
  let best = null;
  for (const [id, g] of geo.lanes) {
    const n = nearest(g.P, [x, y]);
    if (n.dist < g.lane.width_m && (best === null || n.dist < best.dist - 1e-12)) best = { id, dist: n.dist };
  }
  return best?.id ?? null;
}

// Station along a lane's centerline polyline and the distance of a point from it.
function stationOn(geo, laneId, x, y) {
  const g = geo.lanes.get(laneId);
  if (!g) fail(`unknown lane ${laneId}`);
  const n = nearest(g.P, [x, y]);
  const f = Math.max(0, Math.min(1, n.raw));
  return { s: g.st[n.j] + f * (g.st[n.j + 1] - g.st[n.j]), dist: n.dist };
}

// ---------------------------------------------------------------------------------------------------------------
// Lane-line crossings.

/** A crossing is attributed to the zone whose source lane, target lane and source interval it falls in (required zones first). */
function zoneAt(geo, from, to, s, speed, length) {
  const hits = geo.map.lane_change_zones.filter((z) => z.source_lane_id === from && z.target_lane_id === to && z.source_s_m[0] - TOL <= s
    && s <= laneChangeWindowEndM(z.source_s_m[1], speed, length) + TOL);
  hits.sort((a, b) => (a.trigger === undefined ? 0 : 1) - (b.trigger === undefined ? 0 : 1) || byId(a.id, b.id));
  return hits[0]?.id ?? null;
}

/**
 * Crossings of the line between adjacent lanes, from consecutive samples of each vehicle. `s_m` is the station of the crossing point on
 * the source lane's centerline (the `source_s_m` convention). `zone_interval_id` is the id of the zone of that lane pair whose source
 * interval holds `s_m`, up to the lane-change window past its end (laneChangeWindowEndM: 1.5 s of travel plus one length, the same rule on
 * both sides), or null. A null id means no zone could have started the change. SUMO may change lanes where Junction has no zone, and those
 * are valid samples.
 *
 * `q4_position_basis` (F1-R14): "lane_s" (the default) writes the crossings exactly as above. "reference_station" also writes
 * `reference_s_m`, the template's reference engine station of the crossing point, projected from its x,y onto the reference chain
 * (through-0 and its seam successors), so crossings on a ramp lane and on a mainline lane share one axis. The F0 runner never passes it.
 */
export const Q4_POSITION_BASES = Object.freeze(['lane_s', 'reference_station']);
export function laneLineCrossings(samples, template, { q4_position_basis = 'lane_s' } = {}) {
  if (!Q4_POSITION_BASES.includes(q4_position_basis)) fail(`q4_position_basis must be "lane_s" or "reference_station", not ${q4_position_basis}`);
  const geo = geometry(template);
  const referenceStation = q4_position_basis === 'reference_station' ? referenceProjector(geo) : null;
  const out = [];
  const signed = (chain, p) => {
    const n = nearest(chain.pts, p);
    const last = chain.pts.length - 2;
    if ((n.j === 0 && n.raw < -TOL) || (n.j === last && n.raw > 1 + TOL) || n.dist > chain.limit) return null; // a sign change further than both lanes' widths is not a crossing of this line
    return n.d;
  };
  for (const [id, list] of tracks(samples)) {
    for (const [p, q] of pairs(list)) {
      for (const chain of geo.chains) {
        const dp = signed(chain, [p.x, p.y]);
        const dq = signed(chain, [q.x, q.y]);
        if (dp === null || dq === null) continue;
        const rightToLeft = dp <= 0 && dq > 0;
        const leftToRight = dp > 0 && dq <= 0;
        if (!rightToLeft && !leftToRight) continue;
        const r = dp / (dp - dq);
        const [x, y] = [p.x + r * (q.x - p.x), p.y + r * (q.y - p.y)];
        const [from_lane, to_lane] = rightToLeft ? [chain.right, chain.left] : [chain.left, chain.right];
        const s_m = stationOn(geo, from_lane, x, y).s;
        out.push({ id, t_s: p.t_s + r * (q.t_s - p.t_s), s_m, from_lane, to_lane, zone_interval_id: zoneAt(geo, from_lane, to_lane, s_m, Math.max(0, p.speed_mps + r * (q.speed_mps - p.speed_mps)), corridorVehicleFootprint(p.type).length_m),
          ...(referenceStation && { reference_s_m: referenceStation(x, y) }) });
      }
    }
  }
  return out.sort((a, b) => a.t_s - b.t_s || byId(a.id, b.id));
}

// F1-R14: the reference engine station of an x,y point, by projection onto the reference chain's centerline (its vertices carry the
// reference stations R, so the station is R interpolated on the nearest segment, clamped to the chain).
function referenceProjector(geo) {
  const { R, chain } = geo.frame;
  // The same vertex run as referenceFrame's R: a seam vertex shared by two chain lanes is taken once.
  const P = [];
  let last = null;
  for (const l of chain) {
    const st = engineStations(l.centerline_m).map((x) => l.reference_s_m[0] + x);
    const skip = last !== null && Math.abs(last - st[0]) <= 1e-4 ? 1 : 0;
    P.push(...l.centerline_m.slice(skip));
    last = st.at(-1);
  }
  if (P.length !== R.length) fail('internal: the reference chain vertices and stations differ in number');
  return (x, y) => {
    const n = nearest(P, [x, y]);
    const f = Math.max(0, Math.min(1, n.raw));
    return R[n.j] + f * (R[n.j + 1] - R[n.j]);
  };
}

/** (s - AL start) / (AL end - AL start) for each crossing out of an acceleration lane, in crossing order. Not clamped. */
export function mergeFractions(crossings, template) {
  const geo = geometry(template);
  return crossings.filter((c) => geo.accel.has(c.from_lane)).map((c) => {
    const [a, b] = geo.accel.get(c.from_lane);
    return (c.s_m - a) / (b - a);
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Station lines.

// A directed line across a lane at reference station S, from the lane's own point and tangent there.
function stationLine(geo, laneId, S, id) {
  const g = geo.lanes.get(laneId);
  const { point, tangent } = geo.refAt(laneId, S);
  const half = g.lane.width_m / 2;
  const [nx, ny] = [-tangent[1], tangent[0]];
  return compileDirectedLine({ id, line_m: [[point[0] - nx * half, point[1] - ny * half, 0], [point[0] + nx * half, point[1] + ny * half, 0]],
    direction_xy: tangent, vertical_tolerance_m: 1 });
}

function lineCrossings(samples, lines) {
  const hits = [];
  for (const [id, list] of tracks(samples)) {
    const done = new Set();
    for (const [p, q] of pairs(list)) {
      for (const line of lines) {
        if (done.has(line.id)) continue;
        const pass = directedLineCrossing([p.x, p.y, 0], [q.x, q.y, 0], line.compiled);
        if (pass === null) continue;
        done.add(line.id);
        hits.push({ id, line, t_s: p.t_s + pass.ratio * (q.t_s - p.t_s), speed_mps: p.speed_mps + pass.ratio * (q.speed_mps - p.speed_mps) });
      }
    }
  }
  return hits;
}

/**
 * Counts and mean speeds at the station line of every lane in every section, per `period_s` interval of the crossing time. A row is
 * { lane_id, section (index into map.sections), interval (index, 0 from t = 0), count, mean_speed_mps (null when count is 0) }.
 * Every (lane, section, interval) from interval 0 to the interval of the last sample has a row; the last interval may be partial.
 */
export function stationCounts(samples, template, { period_s = 300 } = {}) {
  if (!(finite(period_s) && period_s > 0)) fail('period_s must be positive');
  const geo = geometry(template);
  const lines = [];
  geo.map.sections.forEach((sec, section) => {
    const S = (sec.start_m + sec.end_m) / 2;
    for (const laneId of sec.lane_ids) {
      const l = geo.lanes.get(laneId)?.lane;
      if (l && geo.coversRef(l, S)) lines.push({ id: `${laneId}@${section}`, lane_id: laneId, section, compiled: stationLine(geo, laneId, S, `${laneId}@${section}`) });
    }
  });
  const last = samples.reduce((m, s) => Math.max(m, s.t_s), 0);
  const intervals = Math.floor(last / period_s) + 1;
  const cell = new Map();
  for (const line of lines) for (let k = 0; k < intervals; k += 1) cell.set(`${line.id}|${k}`, { lane_id: line.lane_id, section: line.section, interval: k, count: 0, sum: 0 });
  for (const h of lineCrossings(samples, lines)) {
    const c = cell.get(`${h.line.id}|${Math.floor(h.t_s / period_s)}`);
    if (!c) fail(`internal: a crossing at t = ${h.t_s} s has no interval`);
    c.count += 1;
    c.sum += h.speed_mps;
  }
  return [...cell.values()].map(({ sum, ...c }) => ({ ...c, mean_speed_mps: c.count > 0 ? sum / c.count : null }));
}

// ---------------------------------------------------------------------------------------------------------------
// Forced-change failures.

const lastSamples = (samples) => new Map([...tracks(samples)].map(([id, list]) => [id, list.at(-1)]));
// trips: [{ id, start_lane_id, end_lane_ids }]. A SUMO trip ends on an edge, so a vehicle may arrive on any lane of it: `end_lane_ids` is the
// set of acceptable end lanes (`endLaneIds(lane_table, to_edge)`), and [end_lane_id] for a Junction trip.
const tripMap = (trips) => {
  if (!Array.isArray(trips)) fail('trips must be an array of { id, start_lane_id, end_lane_ids }');
  return new Map(trips.map((t) => {
    if (!Array.isArray(t.end_lane_ids) || t.end_lane_ids.length === 0) fail(`trip ${t.id}: end_lane_ids must be a non-empty array of lane ids`);
    return [t.id, { ...t, ends: new Set(t.end_lane_ids) }];
  }));
};

/** The Junction lanes that `lane_table` maps to a SUMO edge: the end set of a SUMO trip that ends on that edge. */
export function endLaneIds(lane_table, to_edge) {
  const lanes = [...new Set(lane_table.filter((r) => r.sumo_lane_id.split('_')[0] === to_edge).map((r) => r.junction_lane_id))].sort();
  if (lanes.length === 0) fail(`no lane_table row for edge ${to_edge}`);
  return lanes;
}

/**
 * The vehicles that pass the nose station of their demanded exit on a through lane. A trip demands an exit when its `end_lane_ids` hold the
 * exit's ramp lane. Each vehicle counts once.
 */
export function missedExits(samples, template, trips) {
  const geo = geometry(template);
  const wanted = tripMap(trips);
  const missed = new Set();
  for (const x of geo.exits) {
    const nose = geo.noseOf.get(x.id);
    if (!finite(nose)) fail(`exit ${x.id}: the nose station is unknown`);
    const through = [...geo.lanes.values()].filter((g) => g.lane.element_role === 'through' && geo.coversRef(g.lane, nose));
    const lineOf = (g) => ({ id: `${g.lane.id}@nose-${x.id}`, compiled: stationLine(geo, g.lane.id, nose, `${g.lane.id}@nose-${x.id}`) });
    const lines = through.map(lineOf);
    const bound = samples.filter((s) => rampIdsOf(x).some((id) => wanted.get(s.id)?.ends.has(id)));
    // F1-R9: lane 0 of a two-lane exit is its option lane. A trip bound only for the inner branch may cross the nose on lane 0 (it reaches that branch by
    // successors), so its lane-0 lines are left out: it is missed on any other through lane. Any other bound trip is missed on every through lane.
    const optionOnly = x.option_ramp_lane_id === undefined ? [] : bound.filter((s) => !rampIdsOf(x).some((id) => id !== x.option_ramp_lane_id && wanted.get(s.id).ends.has(id)));
    const others = optionOnly.length === 0 ? bound : bound.filter((s) => !optionOnly.includes(s));
    for (const h of lineCrossings(others, lines)) missed.add(h.id);
    if (optionOnly.length > 0) for (const h of lineCrossings(optionOnly, through.filter((g) => g.lane.through_index !== 0).map(lineOf))) missed.add(h.id);
  }
  return missed.size;
}

// Is any end lane reachable from `lane` by successors alone?
const reachBySuccessors = (geo, lane, ends) => {
  const seen = new Set([lane]);
  const queue = [lane];
  while (queue.length > 0) {
    const at = queue.shift();
    if (ends.has(at)) return true;
    for (const n of geo.lanes.get(at).lane.successors) if (geo.lanes.has(n) && !seen.has(n)) { seen.add(n); queue.push(n); }
  }
  return false;
};

// Can the vehicle, at station `s` of `lane`, still make the required transfers that lead to an end lane? [選擇] A transfer from a lane stays
// possible until the end of its zone's source interval, with two extensions where the lane itself ends the vehicle's chances: a dead-end
// lane that is not a through lane (an acceleration lane) until its end (SUMO may change out anywhere in its freed taper, F0-T8f), and, for a
// vehicle bound for an exit, a through lane until the exit's nose (Junction holds at the zone end, SUMO at the edge end before the diverge).
function canStillTransfer(geo, lane, s, ends) {
  const seen = new Set();
  const visit = (at, from) => {
    if (seen.has(at)) return false;
    seen.add(at);
    const g = geo.lanes.get(at);
    for (const z of geo.required.filter((r) => r.source_lane_id === at)) {
      let deadline = z.source_s_m[1];
      if (g.lane.successors.length === 0 && g.lane.element_role !== 'through') deadline = Infinity;
      const exitOf = geo.exits.find((x) => rampIdsOf(x).some((id) => ends.has(id)));
      const nose = exitOf && geo.noseOf.get(exitOf.id);
      if (exitOf && finite(nose) && g.lane.element_role === 'through' && geo.coversRef(g.lane, nose)) {
        deadline = Math.max(deadline, stationOn(geo, at, ...geo.refAt(at, nose).point.slice(0, 2)).s);
      }
      if (from > deadline + TOL) continue;
      if (reachBySuccessors(geo, z.target_lane_id, ends) || visit(z.target_lane_id, z.target_s_m[0])) return true;
    }
    return false;
  };
  return visit(lane, s);
}

/**
 * Spec F0 item 6, 「強制換道失敗」. `trips` are { id, start_lane_id, end_lane_ids }. Each vehicle's lane and station come from its last
 * sample's x,y (laneAt, F0-T9b), never from the simulator's label.
 *  - missed_exit: `missedExits`.
 *  - unfinished_required: vehicles whose last sample lies on a lane from which no end lane is reachable by successors, but one is reachable
 *    with required transfers that are still possible at the vehicle's station (canStillTransfer). Both sides count the vehicles still in
 *    flight when the samples end, so a runner that wants a horizon-free count drains the run. A vehicle that passed its exit's nose is a
 *    missed exit and is not also unfinished (it can no longer transfer).
 *  - stalled_at_lane_end: vehicles that are not done and whose last sample lies within one vehicle length before the end of a lane with no
 *    successor, or, bound for an exit, before the exit's nose on a through lane (R31). The vehicle length is the profile's.
 * `note` carries STALLED_AT_LANE_END_NOTE.
 */
export function forcedChangeFailures(samples, template, trips) {
  const geo = geometry(template);
  const wanted = tripMap(trips);
  let unfinished = 0;
  let stalled = 0;
  for (const [id, s] of lastSamples(samples)) {
    const trip = wanted.get(id);
    if (!trip) continue;
    const lane = laneAt(geo, s.x, s.y);
    if (lane === null || reachBySuccessors(geo, lane, trip.ends)) continue; // off every lane, or on its way, or arrived
    const g = geo.lanes.get(lane);
    const at = stationOn(geo, lane, s.x, s.y).s;
    if (canStillTransfer(geo, lane, at, trip.ends)) unfinished += 1;
    const length = corridorVehicleFootprint(s.type).length_m;
    // The ends this vehicle can be stuck at: the end of a lane with no successor, and, bound for an exit, the exit's nose on a through lane.
    const ends = [];
    if (g.lane.successors.length === 0) ends.push(g.length);
    const exitOf = geo.exits.find((x) => rampIdsOf(x).some((id) => trip.ends.has(id)));
    const nose = exitOf && geo.noseOf.get(exitOf.id);
    if (exitOf && finite(nose) && g.lane.element_role === 'through' && geo.coversRef(g.lane, nose)) {
      ends.push(stationOn(geo, lane, ...geo.refAt(lane, nose).point.slice(0, 2)).s);
    }
    if (ends.some((end) => at >= end - length && at <= end + TOL)) stalled += 1;
  }
  return { missed_exit: missedExits(samples, template, trips), unfinished_required: unfinished, stalled_at_lane_end: stalled, note: STALLED_AT_LANE_END_NOTE };
}

/**
 * A cross-check only (F0-T9b): how many samples carry a simulator lane label that differs from their x,y lane. The two simulators relabel at
 * different moments (Junction about 1.5 s after the crossing, SUMO at it), so a small share is expected. Samples with no label are skipped.
 */
export function laneLabelCrossCheck(samples, template) {
  const geo = geometry(template);
  let compared = 0;
  let mismatched = 0;
  for (const s of samples) {
    if (s.lane_id === null) continue;
    compared += 1;
    if (laneAt(geo, s.x, s.y) !== s.lane_id) mismatched += 1;
  }
  return { compared, mismatched };
}

// ---------------------------------------------------------------------------------------------------------------
// Failures and cross-checks.

/**
 * Junction: collisions are the unique vehicle pairs of the footprint audit (which compares bodies on different lanes unless the audit
 * was built with includeSameSection), and teleports the `teleport` events, which the engine does not emit, so 0.
 * SUMO: collisions are the `<collision>` elements of --collision-output, teleports the count given, or `total` of a `<teleports>`
 * element of --statistic-output (StatisticOutput.md:59-66).
 */
export function failures(input) {
  if (input && 'sumoCollisionXml' in input) {
    const { sumoCollisionXml, sumoTeleports } = input;
    if (typeof sumoCollisionXml !== 'string') fail('sumoCollisionXml must be a string');
    let teleports = sumoTeleports;
    if (typeof sumoTeleports === 'string') {
      const m = sumoTeleports.match(/<teleports\s[^>]*\btotal="(\d+)"/);
      if (!m) fail('sumoTeleports: no <teleports total="..."> element');
      teleports = Number(m[1]);
    }
    if (!(Number.isInteger(teleports) && teleports >= 0)) fail('sumoTeleports must be a count or the statistics XML');
    return { collisions: [...sumoCollisionXml.matchAll(/<collision\s/g)].length, teleports };
  }
  if (!input || !Array.isArray(input.junctionEvents)) fail('failures needs { junctionEvents, footprintAudit } or { sumoCollisionXml, sumoTeleports }: junctionEvents is missing');
  if (!input.footprintAudit || !Number.isInteger(input.footprintAudit.unique_vehicle_pairs)) fail('footprintAudit must be a createCorridorFootprintAudit result');
  return { collisions: input.footprintAudit.unique_vehicle_pairs, teleports: input.junctionEvents.filter((e) => e.type === 'teleport').length };
}

/** Counts of the Junction events `missed_exit` and `lane_change_blocked`, for a report's cross-check. No measure depends on them. */
export function junctionEventCrossCheck(events) {
  return { missed_exit: events.filter((e) => e.type === 'missed_exit').length, lane_change_blocked: events.filter((e) => e.type === 'lane_change_blocked').length };
}
