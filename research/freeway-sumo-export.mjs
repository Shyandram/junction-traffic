// G12 F0, Task 8: the SUMO plain-XML export of a freeway template. New-file module: no existing module imports it, and it
// changes no engine behaviour. It writes documented SUMO attributes only (SUMO v1_28_0 PlainXML.md, Simulation/Motorways.md,
// Vehicle_Type_Parameter_Defaults.md; the quoted lines are in docs/superpowers/research/2026-11-27-g12-f0-results/provenance.md).
// SUMO is read as documentation and run as a black box only (G28); no SUMO source is read or ported.
//
// Layout. The template's reference alignment is lane 0's centerline (freeway-geometry.mjs). Every lane vertex is a reference
// vertex, so a lane's own engine station (cumulative 3D chord, F0-T3a) and the reference station are related by the lane's own
// vertex list. The export recovers that relation from `through-0`, which sits on the reference (offset 0) and spans the whole
// map whenever the export is legal (an end-merge entrance, which would cut lane 0, is rejected below).
//
// Edges. The reference is cut at every station where the lane set changes (a lane start or end), at every section boundary, and
// at every lane-change zone boundary. Each cut interval is one SUMO edge whose lanes are the Junction lanes present over it, so
// every SUMO lane maps to exactly one Junction lane interval (`lane_table`). The lane_table's from_m/to_m are the Junction
// lane's own station (`source_s_m` convention: engine station along that lane's centerline).
// SUMO lane index 0 is the rightmost lane (PlainXML.md lane `index`); Junction lanes are ordered by signed lateral offset from
// the reference, right first. Lane geometry is the Junction centerline, as a per-lane `shape` (PlainXML.md:566-570).
//
// Choices, flagged:
//   - Ramp stubs are SUMO edges of their own (`R-<junction lane id>`), joined to the mainline at the nose node, so a route names the
//     ramp and a trip to an exit ends on it. A dead-end entrance is one Junction lane id for the ramp and the parallel lane: the
//     part before the nose is the ramp edge and the rest is a dead-end lane of the mainline edges (the ramp edge row, then one row per mainline edge it crosses).
//   - [選擇] Every cut is a SUMO `priority` node placed on the reference. Away from the ramps a node has one incoming and one
//     outgoing edge, so no right-of-way is decided there. The entrance nose has no foes (the ramp has its own lane). The exit
//     nose under `sumo-two-lane` has one: the lane next to the deceleration lane yields to it (Motorways.md:49-50). F0 lowers no
//     junction geometry. Internal lanes (`:N*_i_j`, 0.1 to 1.75 m with radius 0) have no `lane_table` row: a runner that reads
//     FCD maps a sample on one to the previous interval's end, or uses x,y only (Task 9).
//   - [選擇] Lane-change restrictions outside every zone. The brief's `"ignoring"` (PlainXML.md:578) is dropped by netconvert 1.28.0
//     (measured: the plain file carries it, the built net does not, and SUMO then changes lanes anywhere). So lanes with no zone
//     in a direction write `"emergency"`, a class netconvert keeps and no F0 demand uses (ruling F0-T8d); no exported vType has
//     vClass emergency. One measured exception: netconvert refuses a prohibition on a dead-end lane whose edge has other connected
//     lanes (it warns "Ignoring changeLeft prohibition for 'E2_0' to avoid dead-end"), so a vehicle may leave the dead-end
//     acceleration lane anywhere along its last pieces, where Junction has no zone. The plain file keeps the restriction; the runner
//     records the gap.
//   - [選擇] When the template has lanes with different limits (non-equivalence), the edge `speed` is the highest lane limit and
//     every lane writes its own `speed`; in equivalence both are the one uniform limit (R10).
//   - [選擇] `sumoTrips` and `sumoVehicleTypes` each return a complete `<routes>` document, so the runner passes the vTypes
//     file before the trips file (`-r types.rou.xml,trips.rou.xml`); SUMO reads them in that order.
//   - PlainXML.md lists a lane attribute `acceleration` ("whether this lane is a motorway acceleration lane"). The brief forbids
//     it (its semantics are not documented beyond that line), and Motorways.md models the acceleration lane as a dead end, so the
//     export writes no `acceleration` attribute. netconvert's own `ramps.guess-acceleration-lanes` (default true) would still mark one
//     on the net, so `buildSumoNet` sets it to false (ruling F0-T8a); `ramps.guess` is never passed (spec J9).
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { VEHICLE_TYPES } from '../cosim/demand.mjs';
import { corridorVehicleAcceleration, corridorVehicleBraking, corridorVehicleFootprint, corridorVehicleSpacing } from './corridor-world.mjs';
import { engineStations } from './freeway-geometry.mjs';

const execFileAsync = promisify(execFile);

const EPS = 1e-6; // metres: stations closer than this are one station
const REFERENCE = '@reference'; // the frame's own entry for the whole reference chain
// F0-T8d: the class written where no class may change lane. netconvert 1.28.0 drops "ignoring" (PlainXML.md:578) from the built net.
const NO_CHANGE = 'emergency';
const NO_END_MERGE = 'end-merge entrances have no documented SUMO counterpart (Junction merge order C-117 vs SUMO junction right-of-way); equivalence needs acceleration_lane dead-end';

// Junction class -> SUMO vClass. car and motorcycle come from cosim/demand.mjs; the other three names are checked against the
// vClass list in Definition_of_Vehicles,_Vehicle_Types,_and_Routes.md (bus, truck, trailer; provenance.md).
export const SUMO_CLASS = Object.freeze({
  car: VEHICLE_TYPES.car.vClass,
  motorcycle: VEHICLE_TYPES.motorcycle.vClass,
  heavy_vehicle: 'truck',
  articulated_vehicle: 'trailer',
  bus: 'bus'
});

const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const num = (x) => String(Math.round(x * 1e6) / 1e6);
const fail = (message) => { throw new Error(message); };
const bad = (message) => fail(`Invalid SUMO export: ${message}`);

// R-2: SUMO changes lane over `--lanechange.duration 3` s (sumoArgs). That the vehicle crosses the lane line half-way, 1.5 s in, is
// observed (black-box, SUMO 1.28.0: a reviewer's FCD observation, the lane label changed 1.5 s after the lateral move began), not
// documented: the SUMO docs do not say "half-way" (provenance.md, Task 9 fix round 1). Not swept; it awaits the user's decision
// (final-gate.md 「需使用者決定：兩個由執行結果選出的值」). FCD x is the front bumper (FCDOutput.md:52-53), so the position of the
// change in the FCD lies up to 1.5 s of travel plus one vehicle length past the end of the zone it started in. Task 9 reuses this window.
export const LANE_CHANGE_DURATION_S = 3; // sumoArgs `--lanechange.duration`
export const LANE_CHANGE_CROSSING_S = LANE_CHANGE_DURATION_S / 2;
export function laneChangeWindowEndM(zone_end_m, speed_mps, length_m) {
  if (!(finite(zone_end_m))) bad('zone_end_m must be finite');
  if (!(finite(speed_mps) && speed_mps >= 0)) bad('speed must be a non-negative number');
  if (!(finite(length_m) && length_m > 0)) bad('length must be positive');
  return zone_end_m + LANE_CHANGE_CROSSING_S * speed_mps + length_m;
}

export function sumoClass(type) {
  if (type === 'heavy_motorcycle') fail('heavy_motorcycle has no SUMO vClass');
  if (!Object.hasOwn(SUMO_CLASS, type)) fail(`${type} has no SUMO vClass in SUMO_CLASS`);
  return SUMO_CLASS[type];
}

// R-3: ids compare by code point (UTF-16 order, as `<`), never by locale: the order must not depend on the machine.
const compareCodePoints = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attrs = (o) => Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}="${esc(v)}"`).join(' ');

// ---------------------------------------------------------------------------------------------------------------
// Station mapping between the reference and a lane's own engine stations.

// The reference is `through-0`, and, where an f1 option lane cuts it at a nose (F1-R9), the `through-0.x<id>` pieces that follow it by successors
// (the chain freeway-measures.mjs referenceFrame also reads). Their vertices are the reference vertices. For a template with one piece the chain is that piece.
function buildFrame(map) {
  const byId = new Map(map.lanes.map((l) => [l.id, l]));
  const base = byId.get('through-0');
  if (!base) bad('the template has no through-0 lane');
  const chain = [];
  for (let l = base; l; l = l.successors.map((id) => byId.get(id)).find((n) => n?.element_role === 'through' && n.id.startsWith('through-0'))) chain.push(l);
  const R = [];
  const points = [];
  for (const l of chain) {
    const st = engineStations(l.centerline_m).map((x) => l.reference_s_m[0] + x);
    const seam = R.length > 0 && Math.abs(R.at(-1) - st[0]) <= 1e-4;
    R.push(...(seam ? st.slice(1) : st));
    points.push(...(seam ? l.centerline_m.slice(1) : l.centerline_m));
  }
  const lanes = new Map();
  for (const l of map.lanes) {
    const st = engineStations(l.centerline_m);
    const ia = R.findIndex((r) => Math.abs(r - l.reference_s_m[0]) <= 1e-4);
    const ib = ia + st.length - 1;
    if (ia < 0 || ib >= R.length || Math.abs(R[ib] - l.reference_s_m[1]) > 1e-4) {
      fail(`internal: lane ${l.id} is not a run of reference vertices`);
    }
    lanes.set(l.id, { lane: l, st, ia });
  }
  lanes.set(REFERENCE, { lane: { centerline_m: points }, st: R.map((r) => r - R[0]), ia: 0 });
  return { R, lanes, base };
}

// Lane-local station at reference station S, and the inverse (the template's own fractional-index mapping, F0-T3a).
export function localAt(frame, id, S) {
  const { st, ia } = frame.lanes.get(id);
  const R = frame.R;
  if (S <= R[ia]) return 0;
  if (S >= R[ia + st.length - 1]) return st.at(-1);
  let j = 0;
  while (R[ia + j + 1] < S) j += 1;
  const f = (S - R[ia + j]) / (R[ia + j + 1] - R[ia + j]);
  return st[j] + f * (st[j + 1] - st[j]);
}
function refAt(frame, id, x) {
  const { st, ia } = frame.lanes.get(id);
  const R = frame.R;
  if (x <= 0) return R[ia];
  if (x >= st.at(-1)) return R[ia + st.length - 1];
  let j = 0;
  while (st[j + 1] < x) j += 1;
  const f = (x - st[j]) / (st[j + 1] - st[j]);
  return R[ia + j] + f * (R[ia + j + 1] - R[ia + j]);
}
const lerp3 = (a, b, f) => a.map((v, i) => v + (b[i] - v) * f);
export function pointAt(frame, id, x) {
  const { lane, st } = frame.lanes.get(id);
  const P = lane.centerline_m;
  if (x <= 0) return [...P[0]];
  if (x >= st.at(-1)) return [...P.at(-1)];
  let j = 0;
  while (st[j + 1] < x) j += 1;
  return lerp3(P[j], P[j + 1], (x - st[j]) / (st[j + 1] - st[j]));
}
function subShape(frame, id, x0, x1) {
  const { lane, st } = frame.lanes.get(id);
  const out = [pointAt(frame, id, x0)];
  for (let j = 0; j < st.length; j += 1) if (st[j] > x0 + EPS && st[j] < x1 - EPS) out.push([...lane.centerline_m[j]]);
  out.push(pointAt(frame, id, x1));
  return out;
}
// The reference point and unit tangent at reference station S, from through-0.
function referenceAt(frame, S) {
  const x = localAt(frame, REFERENCE, S);
  const { lane, st } = frame.lanes.get(REFERENCE);
  const P = lane.centerline_m;
  let j = 0;
  while (j + 2 < st.length && st[j + 1] < x) j += 1;
  const t = [P[j + 1][0] - P[j][0], P[j + 1][1] - P[j][1]];
  const n = Math.hypot(t[0], t[1]);
  return { point: pointAt(frame, REFERENCE, x), tangent: [t[0] / n, t[1] / n] };
}

// ---------------------------------------------------------------------------------------------------------------

function laneSpeed(l, equivalence, uniform) {
  if (equivalence) return uniform;
  if (!finite(l.speed_limit_mps)) bad(`lane ${l.id} has no speed_limit_mps; every edge writes a speed (PlainXML.md:425)`);
  return l.speed_limit_mps;
}

export function exportSumoPlain(template, { uniform_speed_limit_mps } = {}) {
  if (!isObj(template) || !isObj(template.map) || !isObj(template.lowering) || !isObj(template.rules) || !isObj(template.layout)) {
    bad('template must come from buildFreewayTemplate');
  }
  const { map, lowering, rules, layers } = template;
  const equivalence = lowering.equivalence === true;
  if (equivalence && !(finite(uniform_speed_limit_mps) && uniform_speed_limit_mps > 0)) {
    bad('uniform_speed_limit_mps is required for an equivalence template (R10)');
  }
  if (rules.acceleration_lane === 'end-merge' && lowering.entrances.length > 0) fail(NO_END_MERGE);
  const cls = (types) => [...new Set(types.map(sumoClass))];
  const frame = buildFrame(map);
  for (const l of map.lanes) cls(l.allowed_types); // a class without a SUMO form throws here

  // Ramp stubs are their own SUMO edges (Motorways.md:24: the ramp "enters the motorway"), so a route can name the ramp and a
  // trip to the exit ends on it. A one-lane dead-end entrance is one Junction lane id for the ramp and the parallel acceleration
  // lane: the part before the nose is the ramp edge, the rest is a dead-end lane of the mainline edges.
  const noseOf = new Map(template.layout.elements.map((e) => [e.id, e.stations?.nose_m]));
  const isRamp = (l) => l.element_role === 'ramp';
  const isSplit = (l) => l.element_role === 'ramp_acceleration';
  const nose = (l) => {
    const n = noseOf.get(l.element_id);
    if (!finite(n)) bad(`lane ${l.id}: the nose station of ${l.element_id} is unknown`);
    return n;
  };
  const mainRange = (l) => (isRamp(l) ? null : isSplit(l) ? [nose(l), l.reference_s_m[1]] : l.reference_s_m);
  const rampRange = (l) => (isRamp(l) ? l.reference_s_m : isSplit(l) ? [l.reference_s_m[0], nose(l)] : null);
  const mainLanes = map.lanes.filter((l) => mainRange(l) !== null);
  const rampLanes = map.lanes.filter((l) => rampRange(l) !== null);
  // A ramp lane meets the mainline at its end when it is a dead-end entrance's split lane, or (F1-R9) the inner lane of a two-lane entrance, a ramp
  // stub that no lane feeds and whose successor is a mainline lane (the added lane).
  const feeds = new Set(map.lanes.flatMap((l) => l.successors));
  const mainIds = new Set(mainLanes.map((l) => l.id));
  const endsOnMain = (l) => isSplit(l) || (isRamp(l) && !feeds.has(l.id) && l.successors.some((id) => mainIds.has(id)));

  // Cuts, as reference stations.
  const raw = [];
  for (const l of mainLanes) raw.push(...mainRange(l));
  for (const l of rampLanes) raw.push(endsOnMain(l) ? rampRange(l)[1] : rampRange(l)[0]);
  for (const s of map.sections) raw.push(s.start_m, s.end_m);
  for (const z of map.lane_change_zones) {
    for (const x of z.source_s_m) raw.push(refAt(frame, z.source_lane_id, x));
    for (const x of z.target_s_m) raw.push(refAt(frame, z.target_lane_id, x));
  }
  const cuts = [];
  for (const s of raw.sort((a, b) => a - b)) if (cuts.length === 0 || s - cuts.at(-1) > EPS) cuts.push(s);
  const segCount = cuts.length - 1;
  const cutIndex = (S) => cuts.findIndex((c) => Math.abs(c - S) <= EPS);

  // Per segment: lanes present, right to left.
  const segments = [];
  for (let i = 0; i < segCount; i += 1) {
    const [a, b] = [cuts[i], cuts[i + 1]];
    const mid = (a + b) / 2;
    const ref = referenceAt(frame, mid);
    const offset = (l) => {
      const p = pointAt(frame, l.id, localAt(frame, l.id, mid));
      return (p[0] - ref.point[0]) * -ref.tangent[1] + (p[1] - ref.point[1]) * ref.tangent[0];
    };
    const present = mainLanes.filter((l) => mainRange(l)[0] <= a + EPS && mainRange(l)[1] >= b - EPS)
      .map((l) => ({ lane: l, d: offset(l) })).sort((p, q) => p.d - q.d);
    if (present.length === 0) bad(`no lane covers [${num(a)}, ${num(b)}]`);
    segments.push({ id: `E${i}`, a, b, lanes: present.map((p) => p.lane), index: new Map(present.map((p, k) => [p.lane.id, k])) });
  }

  // Lane-change restrictions: classes with a zone in that direction on that segment (a zone covers a whole segment or none).
  const zoneClasses = (seg, lane, dir) => {
    const found = new Set();
    for (const z of map.lane_change_zones) {
      if (z.source_lane_id !== lane.id) continue;
      const [za, zb] = z.source_s_m.map((x) => refAt(frame, z.source_lane_id, x));
      if (!(za <= seg.a + EPS && zb >= seg.b - EPS)) continue;
      const to = seg.index.get(z.target_lane_id);
      if (to === undefined) continue;
      if ((to > seg.index.get(lane.id) ? 'left' : 'right') === dir) for (const t of z.allowed_types) found.add(sumoClass(t));
    }
    return found.size > 0 ? [...found].sort().join(' ') : NO_CHANGE;
  };

  const mapLimits = rules.class_speed_limits === 'map';
  const nodes = [];
  const edges = [];
  const lane_table = [];
  const pieces = new Map(map.lanes.map((l) => [l.id, []])); // Junction lane -> its SUMO lanes, in station order
  const point = ([x, y, z]) => `${num(x)},${num(y)},${num(z)}`;
  for (let i = 0; i <= segCount; i += 1) {
    const ref = referenceAt(frame, cuts[i]);
    nodes.push(`  <node ${attrs({ id: `N${i}`, x: num(ref.point[0]), y: num(ref.point[1]), z: num(ref.point[2]), type: 'priority' })}/>`);
  }
  const laneLine = (l, seg, k, speed, x0, x1, noChange) => `    <lane ${attrs({
    index: k, allow: cls(l.allowed_types).join(' '), changeLeft: noChange ? NO_CHANGE : zoneClasses(seg, l, 'left'),
    changeRight: noChange ? NO_CHANGE : zoneClasses(seg, l, 'right'), speed: num(speed), width: num(l.width_m),
    shape: subShape(frame, l.id, x0, x1).map(point).join(' ')
  })}/>`;
  const refVertices = frame.lanes.get(REFERENCE);
  for (const [i, seg] of segments.entries()) {
    const speeds = seg.lanes.map((l) => laneSpeed(l, equivalence, uniform_speed_limit_mps));
    const shape = [referenceAt(frame, seg.a).point];
    for (let j = 0; j < refVertices.st.length; j += 1) {
      const r = frame.R[refVertices.ia + j];
      if (r > seg.a + EPS && r < seg.b - EPS) shape.push(refVertices.lane.centerline_m[j]);
    }
    shape.push(referenceAt(frame, seg.b).point);
    const lines = [`  <edge ${attrs({ id: seg.id, from: `N${i}`, to: `N${i + 1}`, speed: num(Math.max(...speeds)), numLanes: seg.lanes.length,
      type: mapLimits ? 'class-limits' : undefined, shape: shape.map(point).join(' ') })}>`];
    seg.lanes.forEach((l, k) => {
      const x0 = localAt(frame, l.id, seg.a);
      const x1 = localAt(frame, l.id, seg.b);
      lines.push(laneLine(l, seg, k, speeds[k], x0, x1, false));
      lane_table.push({ junction_lane_id: l.id, sumo_lane_id: `${seg.id}_${k}`, from_m: x0, to_m: x1 });
      pieces.get(l.id).push({ edge: seg.id, index: k, a: seg.a, b: seg.b, left: zoneClasses(seg, l, 'left'), right: zoneClasses(seg, l, 'right') });
    });
    lines.push('  </edge>');
    edges.push(lines.join('\n'));
  }
  // The ramp edges. The end that meets the mainline is a mainline node; the free end is a node of its own.
  let freeNodes = 0;
  for (const l of rampLanes) {
    const [a, b] = rampRange(l);
    const x0 = localAt(frame, l.id, a);
    const x1 = localAt(frame, l.id, b);
    const line = subShape(frame, l.id, x0, x1);
    const startsOnMain = feeds.has(l.id); // a deceleration lane feeds it
    const meetsAtEnd = endsOnMain(l);
    if (startsOnMain === meetsAtEnd) bad(`ramp lane ${l.id} meets the mainline at neither or both ends`);
    const freeEnd = startsOnMain ? line.at(-1) : line[0];
    const freeId = `NR${freeNodes}`;
    freeNodes += 1;
    nodes.push(`  <node ${attrs({ id: freeId, x: num(freeEnd[0]), y: num(freeEnd[1]), z: num(freeEnd[2]), type: 'priority' })}/>`);
    const main = `N${cutIndex(startsOnMain ? a : b)}`;
    const id = `R-${l.id}`;
    const speed = laneSpeed(l, equivalence, uniform_speed_limit_mps);
    edges.push([`  <edge ${attrs({ id, from: startsOnMain ? main : freeId, to: startsOnMain ? freeId : main, speed: num(speed), numLanes: 1,
      type: mapLimits ? 'class-limits' : undefined, shape: line.map(point).join(' ') })}>`,
    laneLine(l, null, 0, speed, x0, x1, true), '  </edge>'].join('\n'));
    lane_table.push({ junction_lane_id: l.id, sumo_lane_id: `${id}_0`, from_m: x0, to_m: x1 });
    pieces.get(l.id).push({ edge: id, index: 0, a, b, left: NO_CHANGE, right: NO_CHANGE });
  }

  const order = new Map(map.lanes.map((l, i) => [l.id, i]));
  lane_table.sort((p, q) => order.get(p.junction_lane_id) - order.get(q.junction_lane_id) || p.from_m - q.from_m);

  // Connections. A lane that continues keeps its id; a lane that ends joins its successors; a lane with none is a dead end
  // (Motorways.md:24: the acceleration lane has no outgoing connection).
  const connections = [];
  // F0-T8d (amended): a connection carries changeLeft/changeRight too (PlainXML.md:923-924), the classes both lanes allow. netconvert
  // copies them onto the internal junction lane, which otherwise allows lane changes (SUMO_Road_Networks.md:253) that the next edge
  // forbids; SUMO then finishes the 3 s manoeuvre on the restricted lane. An empty intersection writes NO_CHANGE.
  const both = (u, v) => { const w = u.split(' ').filter((c) => v.split(' ').includes(c)); return w.length > 0 ? w.sort().join(' ') : NO_CHANGE; };
  const connect = (p, q) => connections.push(`  <connection ${attrs({ from: p.edge, to: q.edge, fromLane: p.index, toLane: q.index,
    changeLeft: both(p.left, q.left), changeRight: both(p.right, q.right) })}/>`);
  for (const l of map.lanes) {
    const own = pieces.get(l.id).sort((p, q) => p.a - q.a);
    for (let k = 0; k + 1 < own.length; k += 1) connect(own[k], own[k + 1]);
    for (const s of l.successors) {
      const next = pieces.get(s).sort((p, q) => p.a - q.a)[0];
      if (next === undefined || Math.abs(next.a - own.at(-1).b) > EPS) bad(`lane ${l.id}: successor ${s} does not start where it ends`);
      connect(own.at(-1), next);
    }
  }
  if (rules.weave_connection === 'sumo-two-lane') {
    // The off-ramp is also reached from the lane next to the deceleration lane, which keeps the lower index (Motorways.md:38-55).
    for (const x of lowering.exits) {
      if (x.ramp_lane_ids) continue; // F1-R9: a two-lane exit's lane 0 already connects to both branches, by successors
      const ramp = pieces.get(x.ramp_lane_id)[0];
      const host = pieces.get(x.lane0_lane_id).find((p) => Math.abs(p.b - ramp.a) <= EPS);
      if (host === undefined) bad(`exit ${x.id}: lane ${x.lane0_lane_id} is absent where the ramp leaves`);
      connect(host, ramp);
    }
  }

  // Class speed limits as a vClass restriction on the one edge type (PlainXML.md:816-821).
  const typeLines = ['<?xml version="1.0" encoding="UTF-8"?>', '<types>'];
  if (mapLimits) {
    typeLines.push('  <type id="class-limits">');
    for (const c of layers.class_speed_limits) typeLines.push(`    <restriction ${attrs({ vClass: sumoClass(c.vehicle_class), speed: num(c.speed_mps) })}/>`);
    typeLines.push('  </type>');
  }
  typeLines.push('</types>', '');
  const wrap = (root, body) => ['<?xml version="1.0" encoding="UTF-8"?>', `<${root}>`, ...body, `</${root}>`, ''].join('\n');
  return {
    nodes_xml: wrap('nodes', nodes),
    edges_xml: wrap('edges', edges),
    connections_xml: wrap('connections', connections),
    types_xml: typeLines.join('\n'),
    lane_table
  };
}

// ---------------------------------------------------------------------------------------------------------------

// One vType per Junction class. The car-following set follows the repo's existing mapping
// (research/traffic-strategic-lane-benchmark.mjs:154-156, research/traffic-routing-benchmark.mjs:149-152); only that set is
// copied. lcKeepRight, lcSpeedGain and the junction-model attributes stay at the SUMO defaults (R5, R10).
export function sumoVehicleTypes(classes, { tau_s, max_speed_mps } = {}) {
  if (!Array.isArray(classes) || classes.length === 0 || new Set(classes).size !== classes.length) bad('classes must be a non-empty list of distinct classes');
  if (!(finite(tau_s) && tau_s > 0)) bad('tau_s must be positive (the Junction leader_headway_s)');
  if (!(finite(max_speed_mps) && max_speed_mps > 0)) bad('max_speed_mps must be positive (2 x the uniform limit, R10)');
  const lines = classes.map((type) => {
    const vClass = sumoClass(type);
    const { length_m, width_m } = corridorVehicleFootprint(type);
    const brake = corridorVehicleBraking(type);
    return `  <vType ${attrs({
      id: type, vClass, carFollowModel: 'Krauss', sigma: '0', tau: String(tau_s), laneChangeModel: 'LC2013',
      length: String(length_m), width: String(width_m), minGap: String(corridorVehicleSpacing(type).gap_m),
      accel: String(corridorVehicleAcceleration(type)), decel: String(brake), emergencyDecel: String(brake), apparentDecel: String(brake),
      maxSpeed: String(max_speed_mps)
    })}/>`;
  });
  return ['<?xml version="1.0" encoding="UTF-8"?>', '<routes>', ...lines, '</routes>', ''].join('\n');
}

// A trip: { id, type, depart_s, from_edge, to_edge, speedFactor, depart_lane, depart_speed_mps, arrival_lane? }. `type` is a
// Junction class and names the vType from sumoVehicleTypes. speedFactor is the per-trip draw (R10). depart_lane (a lane index) and
// depart_speed_mps are required: SUMO's defaults (departLane "first", departSpeed 0) would silently differ from Junction's
// arrival lane and entry speed. arrival_lane is optional (SUMO's default is "current"; a ramp edge needs none).
export function sumoTrips(trips) {
  if (!Array.isArray(trips)) bad('trips must be an array');
  // The route file has to be sorted by departure (Definition_of_Vehicles...md:140); SUMO ignores an out-of-order trip. Ties by id.
  const sorted = [...trips].sort((p, q) => (finite(p?.depart_s) && finite(q?.depart_s) ? p.depart_s - q.depart_s : 0) || compareCodePoints(String(p?.id), String(q?.id)));
  const lines = sorted.map((t) => {
    if (!isObj(t) || typeof t.id !== 'string' || t.id === '') bad('every trip needs an id');
    if (typeof t.type !== 'string') bad(`trip ${t.id}: type is required`);
    sumoClass(t.type);
    if (!(finite(t.depart_s) && t.depart_s >= 0)) bad(`trip ${t.id}: depart_s must be a non-negative number`);
    if (typeof t.from_edge !== 'string' || typeof t.to_edge !== 'string') bad(`trip ${t.id}: from_edge and to_edge are required`);
    if (!(finite(t.speedFactor) && t.speedFactor > 0)) bad(`trip ${t.id}: speedFactor is required (R10)`);
    if (!(Number.isInteger(t.depart_lane) && t.depart_lane >= 0)) bad(`trip ${t.id}: depart_lane must be a lane index`);
    if (!(finite(t.depart_speed_mps) && t.depart_speed_mps >= 0)) bad(`trip ${t.id}: depart_speed_mps is required`);
    if (t.arrival_lane !== undefined && !(Number.isInteger(t.arrival_lane) && t.arrival_lane >= 0)) bad(`trip ${t.id}: arrival_lane must be a lane index`);
    return `  <trip ${attrs({
      id: t.id, type: t.type, depart: num(t.depart_s), from: t.from_edge, to: t.to_edge, departLane: t.depart_lane,
      departSpeed: num(t.depart_speed_mps), arrivalLane: t.arrival_lane, speedFactor: num(t.speedFactor)
    })}/>`;
  });
  return ['<?xml version="1.0" encoding="UTF-8"?>', '<routes>', ...lines, '</routes>', ''].join('\n');
}

export function sumoArgs({ net, routes, seed, end_s, fcd, collisions, statistics, sumo_overtake_right } = {}) {
  if (typeof sumo_overtake_right !== 'boolean') fail('sumo_overtake_right is required (G12F0-N1)');
  for (const [k, v] of Object.entries({ net, routes, fcd, collisions, statistics })) {
    if (typeof v !== 'string' || v === '') bad(`${k} is required`);
  }
  if (!(Number.isInteger(seed) && seed >= 0 && seed <= 2 ** 31 - 1)) bad('seed must be an integer in 0..2147483647');
  if (!(finite(end_s) && end_s > 0)) bad('end_s must be positive');
  return ['-n', net, '-r', routes, '--step-length', '0.1', '--lanechange.duration', String(LANE_CHANGE_DURATION_S), '--time-to-teleport', '-1',
    '--collision.action', 'warn', '--collision-output', collisions, '--statistic-output', statistics, '--seed', String(seed), '--end', String(end_s),
    '--fcd-output', fcd, '--no-step-log', '--precision', '6',
    '--lanechange.overtake-right', String(sumo_overtake_right)];
}

// netconvert settings beyond the brief's file flags, accepted by ruling F0-T8a (and F0-T8e for the offset). Each is quoted from
// netconvert.md in provenance.md.
// The runner lists them with the SUMO non-defaults.
//   - `--default.junctions.radius 0`: without it every node trims 4 m off each lane on both sides (8 m lost per cut).
//   - `--offset.disable-normalization true` (F0-T8e): by default netconvert shifts the network so its minimum is the origin, which
//     moved every lane one lane width in the FCD frame; with it the built net is in the Junction frame.
//   - `--ramps.guess-acceleration-lanes false`: its default (true) marks a lane `acceleration="1"` where an on-ramp edge joins a
//     mainline lane, an attribute whose semantics are undocumented (the brief forbids writing it). `--ramps.guess` is never passed.
export const NETCONVERT_NONDEFAULTS = Object.freeze(['--default.junctions.radius 0', '--ramps.guess-acceleration-lanes false', '--offset.disable-normalization true']);

// Writes the plain files into `dir` and runs netconvert on them. Never passes --ramps.guess (spec J9).
export async function buildSumoNet({ netconvert, dir, plain } = {}) {
  if (typeof netconvert !== 'string' || netconvert === '') bad('netconvert path is required');
  if (typeof dir !== 'string' || dir === '') bad('dir is required');
  if (!isObj(plain)) bad('plain must be exportSumoPlain output');
  await mkdir(dir, { recursive: true });
  const files = { nodes: 'plain.nod.xml', edges: 'plain.edg.xml', connections: 'plain.con.xml', types: 'plain.typ.xml' };
  await writeFile(join(dir, files.nodes), plain.nodes_xml);
  await writeFile(join(dir, files.edges), plain.edges_xml);
  await writeFile(join(dir, files.connections), plain.connections_xml);
  await writeFile(join(dir, files.types), plain.types_xml);
  const out = join(dir, 'net.net.xml');
  const log = join(dir, 'netconvert.log'); // R-1: netconvert's stderr, whose "Ignoring change... prohibition" warnings the tests parse
  let stderr;
  try {
    ({ stderr } = await execFileAsync(netconvert, ['--node-files', join(dir, files.nodes), '--edge-files', join(dir, files.edges),
      '--connection-files', join(dir, files.connections), '--type-files', join(dir, files.types), '--output-file', out,
      ...NETCONVERT_NONDEFAULTS.flatMap((o) => o.split(' '))], { maxBuffer: 64 * 1024 * 1024 }));
  } catch (e) {
    await writeFile(log, e.stderr ?? e.message);
    throw new Error(`netconvert failed: ${e.stderr || e.message}`);
  }
  await writeFile(log, stderr);
  return out;
}
