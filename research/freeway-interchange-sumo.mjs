// G12 F1, Task 6: the SUMO plain-XML export of a whole interchange (F1-R11) and the per-carriageway measures (F1-R14, F1-R15). New-file
// module: no existing module imports it, and it changes no engine behaviour. SUMO is read as documentation (v1_28_0) and run as a
// black box only (G28); no SUMO source is read or ported.
//
// Export (F1-R11).
//   - F1-C6 (controller ruling, fix round 1): every lane writes its own speed_limit_mps from the Junction map, i.e. the committed fixture
//     (diamond: mainline 27.78 m/s; ramps, connectors and crossroad 16.67 m/s). There is no uniform-limit form.
//   - Carriageways go through the F0 exporter unchanged (exportSumoPlain on each unplaced carriageway template), so every carriageway
//     lane keeps the F0 per-lane rules: changeLeft/changeRight from the zones, `emergency` elsewhere (F0-T8d), dead-end acceleration
//     lanes, ramp stubs as their own edges. Its nodes, edges, connections and lane_table are then renamed `<carriageway>-<id>` and
//     moved by the carriageway placement (the same rigid transform as assembleInterchange), shapes with z.
//   - Every other lane (connector, surface road, terminal leg) is a one-lane edge whose lane shape is the Junction centerline with z
//     (PlainXML.md:566-570). Lane ends joined by successors share a node; a node with one incoming lane and two successors is a
//     diverge (PlainXML.md:903-913). A non-carriageway lane with two or more incoming lanes that are not terminal movements is an
//     end-merge (an F1-R8 ramp merge): its node has no `type` (netconvert decides) and the export records `F1:end-merge-no-sumo-form`
//     (F0 R26). Its structural lanes (controller ruling F1-C7) are the merged lane itself (the Task 7 brief: "the merged lane downstream
//     joins structural_lanes", e.g. the trumpet's surface lane SP-out) and every connector lane downstream of it (F1-R11). A surface lane
//     further downstream is not structural.
//   - A terminal is one `type="traffic_light"` node (PlainXML.md:104) with `tlType="static"` (:105, :155-156) at the centroid of its
//     leg ends, a `<tlLogic>` (PlainXML.md:1118; Traffic_Lights.md:163-206) and one controlled connection per movement carrying `tl`
//     and `linkIndex` (PlainXML.md:1145-1146), loaded with `--tllogic-files` (PlainXML.md:1114). The movement's index in the terminal
//     is its linkIndex, so state character i is movement i. Per plan phase: `G` for its movements over green_s, then `y` over
//     yellow_s, then all `r` over all_red_s (Traffic_Lights.md:229-232); other movements `r`. A zero-length interval writes no phase.
//   - [選擇] Each controlled connection also carries the Junction movement path as its `shape` (PlainXML.md connection `shape`:
//     "specifies a custom shape for the internal lane(s) for this connection"), so both sides drive the same terminal geometry.
//   - [選擇] Only plan offset 0 is exported: Traffic_Lights.md:188 defines `offset` as "the initial time offset of the program" but not
//     its sign against the cycle for a static program, and the Junction program starts the cycle at -offset (freeway-terminal.mjs).
//   - Edge and node ids replace "_" by "." (SUMO lane ids are `<edge>_<index>`, and the F0 measures split there).
//   - netconvert gets the F0 settings NETCONVERT_NONDEFAULTS and nothing new that changes the net (the log option --aggregate-warnings -1 only); `--tllogic-files` is the documented input of the tll file.
//
// Measures (F1-R14, F1-R15). Each carriageway is measured by the F0 measures (measureSamples) on its unplaced template, unchanged,
// with q4_position_basis "reference_station". Its samples are those on its lanes: on the Junction side by the engine's lane id, on
// the SUMO side by x,y projection onto one of its lanes with |Δz| <= 4.25 m (CROSSING_GAP_M), and they are moved into the
// carriageway's local frame by the inverse placement. Connector and surface lanes get one station line at their midpoint
// (compileDirectedLine, directedLineCrossing; research/directed-line-observer.mjs, read-only use). Station cells on structural
// lanes are set apart before any judgement (`structural_station_counts`, excluded from Q1 and Q2).
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { compileDirectedLine, directedLineCrossing } from './directed-line-observer.mjs';
import { measureSamples } from './freeway-equivalence.mjs';
import { engineStations } from './freeway-geometry.mjs';
import { CROSSING_GAP_M } from './freeway-interchange-geometry.mjs';
import { NETCONVERT_NONDEFAULTS, exportSumoPlain, sumoClass } from './freeway-sumo-export.mjs';

const execFileAsync = promisify(execFile);

const NO_CHANGE = 'emergency'; // F0-T8d: the class written where no class may change lane (freeway-sumo-export.mjs:54)
const JOIN_TOL_M = 1e-3; // lane ends that share a node must meet within this distance (the exporter writes 1e-6 m)
const TOL = 1e-9;
const PERIOD_S = 300; // spec §7.3 Q1/Q2: 5-minute intervals (freeway-equivalence.mjs PERIOD_S)
export const Q4_BASIS = 'reference_station'; // F1-R14: every f1 SeedResult and report uses it

/** The F1 structural gaps the export can name, with the report note of each (F1-R11). */
export const F1_GAP_NOTES = Object.freeze({
  'F1:terminal-yellow-rules': 'Terminal yellow differs by engine: SUMO "y" lets a vehicle near the junction pass and slows a far one '
    + '(Traffic_Lights.md:230); the corridor yellow is its own rule. Every terminal leg lane is a structural lane: its station cells are '
    + 'reported apart and excluded from Q1 and Q2 (F1-R11).',
  'F1:terminal-internal-lanes': 'Inside a terminal SUMO drives netconvert internal lanes on the Junction movement path (the connection '
    + 'shape) at the connection speed netconvert sets (PlainXML.md connection "speed": by default the mean of the incoming and outgoing '
    + 'lane speeds, or a radius-based limit with --junctions.limit-turn-speed); Junction drives the movement path under its own rules. '
    + 'Covered by the structural terminal leg lanes; not judged.',
  'F1:lane-limit-semantics': 'Lanes carry different limits (F1-C6: each lane its own fixture limit). SUMO drives speedFactor x the lane speed '
    + 'on every lane ("factor on road speed limit", Definition_of_Vehicles,_Vehicle_Types,_and_Routes.md:82-97 per the F0 provenance). Junction has '
    + 'one desired speed per vehicle, factor x the highest limit on its route, capped by each lane\'s posted limit, so on a lower-limit lane every '
    + 'Junction vehicle whose desired speed is above the limit drives at the limit while SUMO spreads factor x the limit. Terminal movements carry '
    + 'no limit in the Junction map; SUMO internal lanes take the mean of their legs (PlainXML.md:918). Q1 and Q2 on connector and surface '
    + 'midpoints are judged with this difference in place.',
  'F1:end-merge-no-sumo-form': 'An end-merge has no documented SUMO form (F0 R26): its node has no type, so netconvert decides the '
    + 'right of way, and every connector lane downstream of it is a structural lane (F1-R11).'
});

const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const fail = (message) => { throw new Error(message); };
const bad = (message) => fail(`Invalid interchange SUMO export: ${message}`);
const num = (x) => String(Math.round(x * 1e6) / 1e6); // the F0 exporter's precision
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attrs = (o) => Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}="${esc(v)}"`).join(' ');
const point = ([x, y, z]) => `${num(x)},${num(y)},${num(z)}`;
const sid = (id) => String(id).replaceAll('_', '.');

// The carriageway placement (assembleInterchange's rigid transform) and its inverse.
export function placePoint([x, y, z], placement) {
  const c = Math.cos(placement.heading_rad), s = Math.sin(placement.heading_rad);
  return [placement.x + x * c - y * s, placement.y + x * s + y * c, placement.z + z];
}
export function unplacePoint([x, y, z], placement) {
  const c = Math.cos(placement.heading_rad), s = Math.sin(placement.heading_rad);
  const [dx, dy] = [x - placement.x, y - placement.y];
  return [dx * c + dy * s, -dx * s + dy * c, z - placement.z];
}

function readInterchange(ic) {
  if (!isObj(ic) || !isObj(ic.map) || !Array.isArray(ic.carriageways) || ic.carriageways.length === 0) {
    bad('ic must come from assembleInterchange');
  }
  const owner = new Map(); // placed lane id -> carriageway
  for (const c of ic.carriageways) {
    if (!isObj(c.template?.map) || !isObj(c.placement)) bad(`carriageway ${c.id} has no template or placement`);
    for (const l of c.template.map.lanes) owner.set(`${c.id}-${l.id}`, c);
  }
  return { owner, lanes: new Map(ic.map.lanes.map((l) => [l.id, l])) };
}

// ---------------------------------------------------------------------------------------------------------------
// Export.

const elementRe = /^(\s*)<(\w+)\s(.*?)(\/?)>$/;
function rewrite(line, change) {
  const m = line.match(elementRe);
  if (!m) return line;
  const a = Object.fromEntries([...m[3].matchAll(/([A-Za-z_:][\w:.-]*)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
  change(m[2], a);
  return `${m[1]}<${m[2]} ${attrs(a)}${m[4]}>`;
}
const moveShape = (shape, placement) => shape.split(' ').map((p) => point(placePoint(p.split(',').map(Number), placement))).join(' ');
const bodyLines = (xml, root) => xml.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('<?xml') && l.trim() !== `<${root}>` && l.trim() !== `</${root}>`);

// One carriageway through the F0 exporter, renamed and placed. Every lane writes its own limit (F1-C6), so the template is exported as built.
function carriagewayPlain(c) {
  const local = exportSumoPlain(c.template);
  const name = (id) => sid(`${c.id}-${id}`);
  const nodes = bodyLines(local.nodes_xml, 'nodes').map((l) => rewrite(l, (_tag, a) => {
    const [x, y, z] = placePoint([Number(a.x), Number(a.y), Number(a.z)], c.placement);
    Object.assign(a, { id: name(a.id), x: num(x), y: num(y), z: num(z) });
  }));
  // The free ends of the carriageway: [placed lane id, { free node, end: 'start' | 'end' }]. A ramp stub has one; a through lane has its start
  // node and its end node (Task 10: a CD road's two ends are joined to its mainline by connectors).
  const ramps = [];
  const edgeEnds = new Map();
  const edges = bodyLines(local.edges_xml, 'edges').map((l) => rewrite(l, (tag, a) => {
    if (tag === 'edge') {
      edgeEnds.set(a.id, { from: a.from, to: a.to });
      if (a.id.startsWith('R-')) {
        const free = a.from.startsWith('NR') ? 'start' : 'end';
        ramps.push([`${c.id}-${a.id.slice(2)}`, { node: name(free === 'start' ? a.from : a.to), end: free }]);
      }
      Object.assign(a, { id: name(a.id), from: name(a.from), to: name(a.to) });
    }
    if (a.shape !== undefined) a.shape = moveShape(a.shape, c.placement);
  }));
  const connections = bodyLines(local.connections_xml, 'connections').map((l) => rewrite(l, (_tag, a) => {
    Object.assign(a, { from: name(a.from), to: name(a.to) });
  }));
  const lane_table = local.lane_table.map((r) => {
    const [edge, index] = [r.sumo_lane_id.slice(0, r.sumo_lane_id.lastIndexOf('_')), r.sumo_lane_id.slice(r.sumo_lane_id.lastIndexOf('_') + 1)];
    return { ...r, junction_lane_id: `${c.id}-${r.junction_lane_id}`, sumo_lane_id: `${name(edge)}_${index}`, carriageway_id: c.id };
  });
  const edgeOf = (sumoLane) => sumoLane.slice(0, sumoLane.lastIndexOf('_'));
  for (const lane of c.template.map.lanes.filter((l) => l.element_role === 'through')) {
    const rows = local.lane_table.filter((r) => r.junction_lane_id === lane.id);
    ramps.push([`${c.id}-${lane.id}`, { node: name(edgeEnds.get(edgeOf(rows[0].sumo_lane_id)).from), end: 'start' }],
      [`${c.id}-${lane.id}`, { node: name(edgeEnds.get(edgeOf(rows.at(-1).sumo_lane_id)).to), end: 'end' }]);
  }
  return { local, nodes, edges, connections, lane_table, ramps, types_xml: local.types_xml };
}

// Union-find over lane ends.
function unionFind() {
  const parent = new Map();
  const find = (k) => { while (parent.get(k) !== k) k = parent.get(k); return k; };
  return {
    add: (k) => { if (!parent.has(k)) parent.set(k, k); },
    has: (k) => parent.has(k),
    union: (a, b) => { const [ra, rb] = [find(a), find(b)]; if (ra !== rb) parent.set(rb, ra); },
    find,
    keys: () => [...parent.keys()]
  };
}

function terminalPhases(terminal) {
  const { plan, movements } = terminal;
  const cycle = plan.cycle_s;
  if (!(finite(plan.offset_s) && finite(cycle) && Math.abs(((plan.offset_s % cycle) + cycle) % cycle) <= TOL)) {
    fail(`terminal ${terminal.id}: only offset 0 has a documented SUMO static-program form (Traffic_Lights.md:188)`);
  }
  const index = new Map(movements.map((m, i) => [m.id, i]));
  const phases = [];
  for (const phase of plan.phases) {
    const active = new Set(phase.movement_ids.map((id) => {
      const i = index.get(`${terminal.id}-${id}`);
      if (i === undefined) fail(`terminal ${terminal.id}: plan movement ${id} is not a terminal movement`);
      return i;
    }));
    for (const [duration, on] of [[phase.green_s, 'G'], [phase.yellow_s, 'y'], [phase.all_red_s, 'r']]) {
      if (duration > 0) phases.push({ duration, state: movements.map((_, i) => (active.has(i) ? on : 'r')).join('') });
    }
  }
  return phases;
}

/**
 * The whole interchange as SUMO plain XML (F1-R11). Every lane writes its own speed_limit_mps (F1-C6); a `uniform_speed_limit_mps` option is
 * refused. Returns { nodes_xml, edges_xml, connections_xml, types_xml, tll_xml, lane_table, structural_lanes,
 * gaps }. lane_table rows map each SUMO lane to a Junction lane interval (lane-local stations, as F0).
 */
export function exportInterchangeSumo(ic, options = {}) {
  const { owner, lanes } = readInterchange(ic);
  if (options.uniform_speed_limit_mps !== undefined) bad('F1-C6: every lane writes its own speed limit from the Junction map; there is no uniform limit');
  const speedOf = (l) => {
    const v = l.speed_limit_mps;
    if (!(finite(v) && v > 0)) bad(`lane ${l.id} has no speed_limit_mps; every edge writes a speed (PlainXML.md:425)`);
    return v;
  };
  const parts = ic.carriageways.map((c) => carriagewayPlain(c));
  const types = new Set(parts.map((p) => p.types_xml));
  if (types.size !== 1) bad('the carriageways need different edge types; one types file holds one');
  const nodes = parts.flatMap((p) => p.nodes);
  const edges = parts.flatMap((p) => p.edges);
  const connections = parts.flatMap((p) => p.connections);
  const lane_table = parts.flatMap((p) => p.lane_table);
  const ramps = parts.flatMap((p) => p.ramps);

  // Lane ends: every non-carriageway lane's two ends, and each ramp stub's free end.
  const own = ic.map.lanes.filter((l) => !owner.has(l.id));
  const movements = (ic.terminals ?? []).flatMap((t) => t.movements.map((m) => ({ ...m, terminal: t })));
  const movementPair = new Set(movements.map((m) => `${m.incoming_lane_id}|${m.outgoing_lane_id}`));
  const uf = unionFind();
  const position = new Map();
  for (const l of own) {
    uf.add(`s:${l.id}`); position.set(`s:${l.id}`, l.centerline_m[0]);
    uf.add(`e:${l.id}`); position.set(`e:${l.id}`, l.centerline_m.at(-1));
  }
  const rampNode = new Map(); // a ramp stub's free-end key -> its F0 free node
  for (const [laneId, ramp] of ramps) {
    const key = `${ramp.end === 'start' ? 's' : 'e'}:${laneId}`;
    uf.add(key);
    rampNode.set(key, ramp.node);
    position.set(key, ramp.end === 'start' ? lanes.get(laneId).centerline_m[0] : lanes.get(laneId).centerline_m.at(-1));
  }
  const predecessors = new Map(own.map((l) => [l.id, []]));
  for (const l of ic.map.lanes) {
    for (const s of l.successors) {
      if (movementPair.has(`${l.id}|${s}`)) continue;
      if (owner.has(l.id) && owner.has(s)) continue; // inside one carriageway: the F0 export joins it
      if (!uf.has(`e:${l.id}`) || !uf.has(`s:${s}`)) bad(`lane ${l.id} meets ${s} where neither is a ramp stub end or a non-carriageway lane`);
      uf.union(`e:${l.id}`, `s:${s}`);
      predecessors.get(s)?.push(l.id);
    }
  }
  for (const m of movements) uf.union(`e:${m.incoming_lane_id}`, `s:${m.outgoing_lane_id}`);
  // A non-carriageway lane with two or more incoming lanes that are not terminal movements is an end-merge (no SUMO form).
  const merges = own.filter((l) => predecessors.get(l.id).length >= 2).map((l) => l.id);
  const classes = new Map();
  for (const k of uf.keys()) {
    const root = uf.find(k);
    if (!classes.has(root)) classes.set(root, []);
    classes.get(root).push(k);
  }
  const nodeOf = new Map();
  const terminalNodes = new Map();
  let joins = 0;
  const terminalRoots = new Map();
  for (const m of movements) {
    const root = uf.find(`e:${m.incoming_lane_id}`);
    if (terminalRoots.has(root) && terminalRoots.get(root) !== m.terminal) bad(`terminals ${terminalRoots.get(root).id} and ${m.terminal.id} share a node`);
    terminalRoots.set(root, m.terminal);
  }
  for (const [root, keys] of classes) {
    const terminal = terminalRoots.get(root);
    const ramp = keys.map((k) => rampNode.get(k)).filter((n) => n !== undefined);
    if (ramp.length > 1 || (terminal && ramp.length > 0)) bad(`lane ends ${keys.join(', ')} join two fixed nodes`);
    let id;
    if (terminal) {
      if (terminalNodes.has(terminal.id)) fail(`internal: terminal ${terminal.id} has two node classes`);
      const pts = keys.map((k) => position.get(k));
      const at = [0, 1, 2].map((i) => pts.reduce((n, p) => n + p[i], 0) / pts.length);
      id = sid(terminal.id);
      terminalNodes.set(terminal.id, id);
      nodes.push(`  <node ${attrs({ id, x: num(at[0]), y: num(at[1]), z: num(at[2]), type: 'traffic_light', tlType: 'static' })}/>`);
    } else {
      const first = position.get(keys[0]);
      for (const k of keys) {
        const p = position.get(k);
        if (Math.hypot(p[0] - first[0], p[1] - first[1], p[2] - first[2]) > JOIN_TOL_M) bad(`lane ends ${keys[0]} and ${k} share a node but are ${Math.hypot(p[0] - first[0], p[1] - first[1], p[2] - first[2])} m apart`);
      }
      if (ramp.length === 1) [id] = ramp;
      else {
        id = `J${joins}`;
        joins += 1;
        const merge = keys.some((k) => k.startsWith('s:') && merges.includes(k.slice(2)));
        nodes.push(`  <node ${attrs({ id, x: num(first[0]), y: num(first[1]), z: num(first[2]), type: merge ? undefined : 'priority' })}/>`);
      }
    }
    for (const k of keys) nodeOf.set(k, id);
  }

  // Edges of the non-carriageway lanes.
  const edgeIds = new Set(edges.map((e) => e.match(/<edge\s[^>]*?\bid="([^"]*)"/)?.[1]).filter(Boolean));
  for (const l of own) {
    const id = sid(l.id);
    if (edgeIds.has(id) || id.startsWith(':')) bad(`edge id ${id} (lane ${l.id}) is not unique or starts with ":"`);
    edgeIds.add(id);
    const speed = speedOf(l);
    const shape = l.centerline_m.map(point).join(' ');
    edges.push([`  <edge ${attrs({ id, from: nodeOf.get(`s:${l.id}`), to: nodeOf.get(`e:${l.id}`), speed: num(speed), numLanes: 1, shape })}>`,
      `    <lane ${attrs({ index: 0, allow: [...new Set(l.allowed_types.map(sumoClass))].join(' '), changeLeft: NO_CHANGE, changeRight: NO_CHANGE,
        speed: num(speed), width: num(l.width_m), shape })}/>`, '  </edge>'].join('\n'));
    lane_table.push({ junction_lane_id: l.id, sumo_lane_id: `${id}_0`, from_m: 0, to_m: engineStations(l.centerline_m).at(-1) });
  }
  const order = new Map(ic.map.lanes.map((l, i) => [l.id, i]));
  lane_table.sort((p, q) => order.get(p.junction_lane_id) - order.get(q.junction_lane_id) || p.from_m - q.from_m);
  const rows = (id) => lane_table.filter((r) => r.junction_lane_id === id);
  const split = (sumoLane) => [sumoLane.slice(0, sumoLane.lastIndexOf('_')), Number(sumoLane.slice(sumoLane.lastIndexOf('_') + 1))];

  // Connections between lanes that are not both inside one carriageway, and the terminal movements.
  for (const l of ic.map.lanes) {
    for (const s of l.successors) {
      if (movementPair.has(`${l.id}|${s}`) || (owner.has(l.id) && owner.has(s))) continue;
      const [from, fromLane] = split(rows(l.id).at(-1).sumo_lane_id);
      const [to, toLane] = split(rows(s)[0].sumo_lane_id);
      connections.push(`  <connection ${attrs({ from, to, fromLane, toLane, changeLeft: NO_CHANGE, changeRight: NO_CHANGE })}/>`);
    }
  }
  const tll = [];
  for (const terminal of ic.terminals ?? []) {
    const id = terminalNodes.get(terminal.id);
    const phases = terminalPhases(terminal);
    tll.push(`  <tlLogic ${attrs({ id, type: 'static', programID: '0', offset: '0' })}>`);
    for (const p of phases) tll.push(`    <phase ${attrs({ duration: num(p.duration), state: p.state })}/>`);
    tll.push('  </tlLogic>');
    terminal.movements.forEach((m, linkIndex) => {
      const [from, fromLane] = split(rows(m.incoming_lane_id).at(-1).sumo_lane_id);
      const [to, toLane] = split(rows(m.outgoing_lane_id)[0].sumo_lane_id);
      connections.push(`  <connection ${attrs({ from, to, fromLane, toLane, changeLeft: NO_CHANGE, changeRight: NO_CHANGE, shape: m.path_m.map(point).join(' ') })}/>`);
      tll.push(`  <connection ${attrs({ from, to, fromLane, toLane, tl: id, linkIndex })}/>`);
    });
  }

  // Structural lanes, from the template only: every terminal leg lane; each end-merge's merged lane (the Task 7 brief); and every connector
  // lane downstream of it (F1-R11). The walk passes through downstream surface lanes without adding them (F1-C7).
  const structural = new Set(movements.flatMap((m) => [m.incoming_lane_id, m.outgoing_lane_id]));
  const visited = new Set();
  const downstream = [...merges];
  while (downstream.length > 0) {
    const id = downstream.pop();
    if (visited.has(id) || owner.has(id)) continue;
    visited.add(id);
    const l = lanes.get(id);
    if (merges.includes(id) || l.element_role === 'connector') structural.add(id);
    for (const s of l.successors) if (!movementPair.has(`${id}|${s}`)) downstream.push(s);
  }
  const gaps = [];
  if ((ic.terminals ?? []).length > 0) gaps.push('F1:terminal-yellow-rules', 'F1:terminal-internal-lanes');
  if (new Set(ic.map.lanes.map((l) => l.speed_limit_mps)).size > 1) gaps.push('F1:lane-limit-semantics');
  if (merges.length > 0) gaps.push('F1:end-merge-no-sumo-form');

  const wrap = (root, body) => ['<?xml version="1.0" encoding="UTF-8"?>', `<${root}>`, ...body, `</${root}>`, ''].join('\n');
  return {
    nodes_xml: wrap('nodes', nodes),
    edges_xml: wrap('edges', edges),
    connections_xml: wrap('connections', connections),
    types_xml: [...types][0],
    tll_xml: wrap('tlLogics', tll),
    lane_table,
    structural_lanes: [...structural].sort(),
    gaps
  };
}

/** Writes the plain files into `dir` and runs netconvert on them with NETCONVERT_NONDEFAULTS (and nothing new). Returns { net, log }. */
export async function buildInterchangeNet({ netconvert, dir, plain } = {}) {
  if (typeof netconvert !== 'string' || netconvert === '') bad('netconvert path is required');
  if (typeof dir !== 'string' || dir === '') bad('dir is required');
  if (!isObj(plain) || typeof plain.tll_xml !== 'string') bad('plain must be exportInterchangeSumo output');
  await mkdir(dir, { recursive: true });
  const files = { nodes: 'plain.nod.xml', edges: 'plain.edg.xml', connections: 'plain.con.xml', types: 'plain.typ.xml', tll: 'plain.tll.xml' };
  await writeFile(join(dir, files.nodes), plain.nodes_xml);
  await writeFile(join(dir, files.edges), plain.edges_xml);
  await writeFile(join(dir, files.connections), plain.connections_xml);
  await writeFile(join(dir, files.types), plain.types_xml);
  await writeFile(join(dir, files.tll), plain.tll_xml);
  const net = join(dir, 'net.net.xml');
  const logFile = join(dir, 'netconvert.log');
  let stderr;
  try {
    ({ stderr } = await execFileAsync(netconvert, ['--node-files', join(dir, files.nodes), '--edge-files', join(dir, files.edges),
      '--connection-files', join(dir, files.connections), '--type-files', join(dir, files.types), '--tllogic-files', join(dir, files.tll),
      '--output-file', net, ...NETCONVERT_NONDEFAULTS.flatMap((o) => o.split(' ')),
      // Log only (Task 10): keeps every dead-end warning line; netconvert's default folds a warning that occurs more than five times into one
      // line without lane ids. It does not change the net, and it is not part of the manifest's NETCONVERT_NONDEFAULTS.
      '--aggregate-warnings', '-1'], { maxBuffer: 64 * 1024 * 1024 }));
  } catch (e) {
    await writeFile(logFile, e.stderr ?? e.message);
    throw new Error(`netconvert failed: ${e.stderr || e.message}`);
  }
  await writeFile(logFile, stderr);
  return { net, log: stderr };
}

// ---------------------------------------------------------------------------------------------------------------
// Routes through the interchange: successors (terminal movements included) and required lane-change zones.

const routeCache = new WeakMap();
/** The lane ids of a shortest route (fewest lanes) from `start` to any of `ends`, by successors and required zones; null when none. */
export function interchangeRoute(ic, start, ends) {
  let cache = routeCache.get(ic);
  if (!cache) { cache = new Map(); routeCache.set(ic, cache); }
  const key = JSON.stringify([start, [...ends].sort()]);
  if (cache.has(key)) return cache.get(key);
  const lanes = new Map(ic.map.lanes.map((l) => [l.id, l]));
  const zones = new Map();
  for (const z of ic.map.lane_change_zones) {
    if (z.trigger !== undefined) continue;
    zones.set(z.source_lane_id, [...(zones.get(z.source_lane_id) ?? []), z.target_lane_id]);
  }
  const previous = new Map([[start, null]]);
  const queue = [start];
  let found = null;
  while (queue.length > 0 && found === null) {
    const at = queue.shift();
    if (ends.has(at)) { found = at; break; }
    for (const n of [...(lanes.get(at)?.successors ?? []), ...(zones.get(at) ?? [])]) {
      if (lanes.has(n) && !previous.has(n)) { previous.set(n, at); queue.push(n); }
    }
  }
  let route = null;
  if (found !== null) {
    route = [];
    for (let at = found; at !== null; at = previous.get(at)) route.unshift(at);
  }
  cache.set(key, route);
  return route;
}

// ---------------------------------------------------------------------------------------------------------------
// Per-carriageway samples and measures.

function nearestOn(P, x, y) {
  let best = null;
  for (let j = 0; j + 1 < P.length; j += 1) {
    const [dx, dy] = [P[j + 1][0] - P[j][0], P[j + 1][1] - P[j][1]];
    const len2 = dx * dx + dy * dy;
    if (len2 === 0) continue;
    const raw = ((x - P[j][0]) * dx + (y - P[j][1]) * dy) / len2;
    const f = Math.max(0, Math.min(1, raw));
    const dist = Math.hypot(x - (P[j][0] + f * dx), y - (P[j][1] + f * dy));
    if (best === null || dist < best.dist - 1e-12) best = { j, raw, f, dist, z: P[j][2] + f * (P[j + 1][2] - P[j][2]) };
  }
  return best;
}

/**
 * The samples of carriageway `carriageway_id`, moved into its local frame (lane ids unprefixed, null off its lanes). F1-R15: on the
 * Junction side a sample belongs to the carriageway when its engine lane is one of the carriageway's lanes; on the SUMO side when its x,y
 * projects inside one of the carriageway's lane centerlines, within one lane width, and its z is within 4.25 m of the lane there.
 */
export function carriagewaySamples(samples, ic, carriageway_id, { side } = {}) {
  if (side !== 'junction' && side !== 'sumo') fail(`side must be "junction" or "sumo", not ${side}`);
  const c = ic.carriageways.find((x) => x.id === carriageway_id);
  if (!c) fail(`unknown carriageway ${carriageway_id}`);
  const prefix = `${c.id}-`;
  const own = new Set(c.template.map.lanes.map((l) => `${prefix}${l.id}`));
  const placed = ic.map.lanes.filter((l) => own.has(l.id));
  const on = (s) => {
    if (side === 'junction') return own.has(s.lane_id);
    if (!finite(s.z)) fail(`sample ${s.id} at ${s.t_s} s has no z; SUMO samples are assigned by x,y,z (F1-R15)`);
    return placed.some((l) => {
      const n = nearestOn(l.centerline_m, s.x, s.y);
      const last = l.centerline_m.length - 2;
      if (n === null || (n.j === 0 && n.raw < -TOL) || (n.j === last && n.raw > 1 + TOL)) return false;
      return n.dist < l.width_m && Math.abs(s.z - n.z) <= CROSSING_GAP_M;
    });
  };
  return samples.filter(on).map((s) => {
    const [x, y, z] = unplacePoint([s.x, s.y, finite(s.z) ? s.z : c.placement.z], c.placement);
    return { ...s, x, y, z, lane_id: own.has(s.lane_id) ? s.lane_id.slice(prefix.length) : null };
  });
}

// A trip seen by one carriageway: its first and last lanes there on its interchange route, or null when the route misses the carriageway.
function carriagewayTrip(ic, c, trip) {
  const ends = new Set(trip.end_lane_ids);
  const route = interchangeRoute(ic, trip.start_lane_id, ends);
  if (route === null) fail(`trip ${trip.id}: no route from ${trip.start_lane_id} to ${trip.end_lane_ids.join(', ')}`);
  const prefix = `${c.id}-`;
  const own = new Set(c.template.map.lanes.map((l) => `${prefix}${l.id}`));
  const at = route.map((id, i) => (own.has(id) ? i : -1)).filter((i) => i >= 0);
  if (at.length === 0) return null;
  if (at.at(-1) - at[0] + 1 !== at.length) fail(`trip ${trip.id}: its route leaves and re-enters carriageway ${c.id}`);
  const local = (ids) => ids.filter((id) => own.has(id)).map((id) => id.slice(prefix.length));
  const endsHere = at.at(-1) === route.length - 1;
  return {
    id: trip.id, start_lane_id: route[at[0]].slice(prefix.length),
    end_lane_ids: endsHere ? local(trip.end_lane_ids) : [route[at.at(-1)].slice(prefix.length)],
    ...(endsHere && trip.keep_right_end_lane_ids && { keep_right_end_lane_ids: local(trip.keep_right_end_lane_ids) })
  };
}

// One station line across a lane at its midpoint (half its engine length), directed along the lane, at the lane's height there.
function midpointLine(lane) {
  const P = lane.centerline_m;
  const st = engineStations(P);
  const half = st.at(-1) / 2;
  let j = 0;
  while (j + 2 < P.length && st[j + 1] < half) j += 1;
  const f = (half - st[j]) / (st[j + 1] - st[j]);
  const p = P[j].map((v, i) => v + f * (P[j + 1][i] - v));
  const [dx, dy] = [P[j + 1][0] - P[j][0], P[j + 1][1] - P[j][1]];
  const n = Math.hypot(dx, dy);
  const [tx, ty] = [dx / n, dy / n];
  const w = lane.width_m / 2;
  return compileDirectedLine({ id: `${lane.id}@mid`, line_m: [[p[0] + ty * w, p[1] - tx * w, p[2]], [p[0] - ty * w, p[1] + tx * w, p[2]]],
    direction_xy: [tx, ty], vertical_tolerance_m: CROSSING_GAP_M });
}

function midpointCounts(samples, lanes, intervals) {
  const lines = lanes.map((l) => ({ lane: l, compiled: midpointLine(l) }));
  const cell = new Map();
  for (const { lane } of lines) for (let k = 0; k < intervals; k += 1) cell.set(`${lane.id}|${k}`, { lane_id: lane.id, section: null, interval: k, count: 0, sum: 0 });
  const byVehicle = Map.groupBy(samples, (s) => s.id);
  for (const list of byVehicle.values()) {
    const track = [...list].sort((a, b) => a.t_s - b.t_s);
    const done = new Set();
    for (let i = 1; i < track.length; i += 1) {
      const [p, q] = [track[i - 1], track[i]];
      for (const line of lines) {
        if (done.has(line.lane.id)) continue;
        const pass = directedLineCrossing([p.x, p.y, p.z], [q.x, q.y, q.z], line.compiled);
        if (pass === null) continue;
        done.add(line.lane.id);
        const c = cell.get(`${line.lane.id}|${Math.floor((p.t_s + pass.ratio * (q.t_s - p.t_s)) / PERIOD_S)}`);
        if (!c) fail('internal: a midpoint crossing has no interval');
        c.count += 1;
        c.sum += p.speed_mps + pass.ratio * (q.speed_mps - p.speed_mps);
      }
    }
  }
  return [...cell.values()].map(({ sum, ...c }) => ({ ...c, mean_speed_mps: c.count > 0 ? sum / c.count : null }));
}

/**
 * The SeedResult measures of one side on a whole interchange (F1-R11, F1-R14). `samples` are { t_s, id, type, x, y, z, speed_mps, lane_id }
 * in map coordinates (Junction: lane_id is the engine's lane). `trips` are { id, start_lane_id, end_lane_ids, keep_right_end_lane_ids? } in
 * interchange lane ids. `freed_pieces` are the carriageway-local freedPieces rows, each with its `carriageway_id`.
 * Carriageway rows carry `<carriageway>-` lane and zone ids; crossings carry `carriageway_id` and `reference_s_m` (that carriageway's
 * reference station). Connector and surface lanes add one midpoint row per interval; rows on `structural_lanes` go to
 * `structural_station_counts` (excluded from Q1 and Q2) instead of `station_counts`.
 */
export function measureInterchange(samples, ic, trips, { side, seed, freed_pieces = [], structural_lanes } = {}) {
  const { owner } = readInterchange(ic);
  const structural = new Set(structural_lanes ?? exportInterchangeSumo(ic).structural_lanes);
  const result = {
    seed, side, period_s: PERIOD_S, q4_position_basis: Q4_BASIS, trips: trips.length,
    station_counts: [], structural_station_counts: [], crossings: [], merge_fractions: [], missed_exits: 0,
    forced_change_failures: { missed_exit: 0, unfinished_required: 0, stalled_at_lane_end: 0, note: null },
    null_zone_crossings: 0, freed_crossings: 0, freed_merges: 0, accel_crossings: 0, keep_right: { unserved_zone_changes: 0 },
    freed_pieces: freed_pieces.map((p) => ({ ...p })), not_inserted: 0
  };
  const placeId = (c, id) => (id === null || id === undefined ? id : `${c.id}-${id}`);
  for (const c of ic.carriageways) {
    const local = carriagewaySamples(samples, ic, c.id, { side });
    const localTrips = trips.map((t) => carriagewayTrip(ic, c, t)).filter((t) => t !== null);
    const r = measureSamples(local, c.template, localTrips, { side, seed, freed_pieces: freed_pieces.filter((p) => p.carriageway_id === c.id),
      q4_position_basis: Q4_BASIS });
    for (const row of r.station_counts) result.station_counts.push({ ...row, lane_id: placeId(c, row.lane_id) });
    for (const x of r.crossings) {
      result.crossings.push({ ...x, carriageway_id: c.id, from_lane: placeId(c, x.from_lane), to_lane: placeId(c, x.to_lane), zone_interval_id: placeId(c, x.zone_interval_id) });
    }
    for (const m of r.merge_fractions) result.merge_fractions.push({ ...m, carriageway_id: c.id });
    result.missed_exits += r.missed_exits;
    for (const k of ['missed_exit', 'unfinished_required', 'stalled_at_lane_end']) result.forced_change_failures[k] += r.forced_change_failures[k];
    result.forced_change_failures.note = r.forced_change_failures.note;
    for (const k of ['null_zone_crossings', 'freed_crossings', 'freed_merges', 'accel_crossings']) result[k] += r[k];
    result.keep_right.unserved_zone_changes += r.keep_right.unserved_zone_changes;
  }
  result.crossings.sort((a, b) => a.t_s - b.t_s || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const last = samples.reduce((m, s) => Math.max(m, s.t_s), 0);
  if (samples.some((s) => !finite(s.z))) fail('every sample needs a finite z for the connector and surface station lines');
  const rows = midpointCounts(samples, ic.map.lanes.filter((l) => !owner.has(l.id)), Math.floor(last / PERIOD_S) + 1);
  for (const row of rows) {
    if (structural.has(row.lane_id)) result.structural_station_counts.push({ ...row, excluded: 'structural_lane' });
    else result.station_counts.push(row);
  }
  const seen = new Set(samples.map((s) => s.id));
  result.not_inserted = trips.filter((t) => !seen.has(t.id)).length;
  return result;
}

// ---------------------------------------------------------------------------------------------------------------
// CLI (never run in SUITE): node research/freeway-interchange-sumo.mjs --type <t> --demand <json> --out <dir>
//   --sumo-overtake-right true|false --max-runs <n> [--junction-only --seed <n>]

export async function main(argv) {
  const f1 = await import('./freeway-equivalence-f1.mjs'); // the runner imports this module, so the CLI loads it late
  return f1.interchangeCli(argv);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => { process.stderr.write(`${e.message}\n`); process.exitCode = 1; });
}
