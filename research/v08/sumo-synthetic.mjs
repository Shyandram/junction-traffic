// v0.8 T4 (register rows K-433, K-446 to K-449): turns a junction-meso-case-v1 of the v0.8 catalog (S1 to S6) into SUMO input files,
// runs `netconvert` and `sumo` as black boxes, reads back what netconvert wrote and parses the outputs. Interface layer only: no
// model logic lives here and no tolerance is stated here (the judge reads tolerances.json). Every SUMO option value comes from
// tolerances.json `sumo_map` or from register row K-446 / K-447; nothing is tuned from a SUMO output.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseMapXml } from "../map-xml.mjs";
import { signalHeld } from "../meso-case.mjs";

export const tolerances = JSON.parse(readFileSync(new URL("./tolerances.json", import.meta.url), "utf8"));
const MAP = tolerances.sumo_map;
const OT = tolerances.overtaking;

// Arms (plan T4 Interfaces; K-411, K-412, K-446). `ltm` and `micro` switch the engine; `junctionControl` follows the case (K-433).
export const SUMO_ARM_FLAGS = {
  "sumo-meso-ltm": { meso: true, ltm: true },
  "sumo-meso": { meso: true, ltm: false },
  "sumo-meso-ltm-overtaking": { meso: true, ltm: true, overtaking: true },
  "sumo-micro": { meso: false },
};

// K-433: junction control is true on the cases whose route passes a signal or a merge (S2, S3, S4), false on the others.
export const JUNCTION_CONTROL = { S1: false, S2: true, S3: true, S4: true, S5: false, S6: false };

const fail = (message) => { throw new Error(`sumo-synthetic: ${message}`); };
const fix = (x, digits = 2) => Number(x).toFixed(digits);

// ---- Input files ----------------------------------------------------------------------------------------------------------

// Union-find over the node a section ends in and the node its successors start in (K-446 a).
function nodeTable(meso) {
  const parent = new Map();
  const find = (a) => { while (parent.get(a) !== a) { parent.set(a, parent.get(parent.get(a))); a = parent.get(a); } return a; };
  const union = (a, b) => parent.set(find(a), find(b));
  for (const s of meso.sections) { parent.set(`from:${s.id}`, `from:${s.id}`); parent.set(`to:${s.id}`, `to:${s.id}`); }
  for (const s of meso.sections) for (const next of s.successors) union(`to:${s.id}`, `from:${next}`);
  // Merge siblings: sections that share a successor end in one node.
  for (const s of meso.sections) for (const next of s.successors) for (const o of meso.sections) if (o.successors.includes(next)) union(`to:${s.id}`, `to:${o.id}`);
  const ids = new Map();
  const nodeOf = (key) => { const root = find(key); if (!ids.has(root)) ids.set(root, `n${ids.size}`); return ids.get(root); };
  return Object.fromEntries(meso.sections.map((s) => [s.id, { from: nodeOf(`from:${s.id}`), to: nodeOf(`to:${s.id}`) }]));
}

// Coordinates only shape the junction geometry: edge `length` attributes carry the case lengths (K-446 a). Roots stack in y,
// a node is placed by the first section that reaches it, siblings of a diverge fan out in y.
function layout(meso, nodes) {
  const xy = new Map();
  const roots = meso.sections.filter((s) => !meso.sections.some((o) => o.successors.includes(s.id)));
  roots.forEach((s, k) => xy.set(nodes[s.id].from, { x: 0, y: (k - (roots.length - 1) / 2) * 200 }));
  const siblingsOf = (s) => meso.sections.filter((o) => nodes[o.id].from === nodes[s.id].from);
  for (const s of meso.sections) {
    if (xy.has(nodes[s.id].to)) continue;
    const from = xy.get(nodes[s.id].from);
    const sib = siblingsOf(s);
    const rank = sib.findIndex((o) => o.id === s.id);
    xy.set(nodes[s.id].to, { x: from.x + s.length_m, y: from.y + (rank - (sib.length - 1) / 2) * 200 });
  }
  return xy;
}

export function signalGreenDuration(signal, dt_s) {
  return Number((signal.green_s + dt_s).toFixed(6));
}

// The `snk` edge after a signalised section that has no successor (K-433, K-446 b).
export const sinkId = (section) => `snk-${section}`;

// Returns { nodesXml, edgesXml, tllXml, edges: [{ id, from, to, lanes, length_m, role }], signals, routeEdges }.
export function networkFiles(meso) {
  const nodes = nodeTable(meso);
  const xy = layout(meso, nodes);
  const signalOf = new Map(meso.signals.map((g) => [g.section_id, g]));
  const edges = meso.sections.map((s) => ({ id: s.id, from: nodes[s.id].from, to: nodes[s.id].to, lanes: s.lanes, length_m: s.length_m, role: s.external ? "source" : "section" }));
  const extraNodes = [];
  const sinks = new Map();
  for (const g of meso.signals) {
    const s = meso.sections.find((x) => x.id === g.section_id);
    if (g.start_in_cycle_s !== 0) fail(`signal on ${g.section_id} starts at ${g.start_in_cycle_s} s: the offset direction is unavailable (K-433), only 0 is written`);
    if (s.successors.length > 0) fail(`signal on ${g.section_id} has successors: only the section-end sink case is written (K-446 b)`);
    const to = xy.get(nodes[s.id].to);
    const sinkNode = `x${extraNodes.length}`;
    extraNodes.push({ id: sinkNode, x: to.x + MAP.sink_length_m, y: to.y, type: "priority" });
    edges.push({ id: sinkId(s.id), from: nodes[s.id].to, to: sinkNode, lanes: s.lanes, length_m: MAP.sink_length_m, role: "sink" });
    sinks.set(s.id, sinkId(s.id));
  }
  const tlNodes = new Set(meso.signals.map((g) => nodes[g.section_id].to));
  const nodeIds = [...new Set(Object.values(nodes).flatMap((n) => [n.from, n.to]))].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const nodeLines = nodeIds.map((id) => `  <node id="${id}" x="${fix(xy.get(id).x)}" y="${fix(xy.get(id).y)}" type="${tlNodes.has(id) ? "traffic_light" : "priority"}"/>`);
  for (const n of extraNodes) nodeLines.push(`  <node id="${n.id}" x="${fix(n.x)}" y="${fix(n.y)}" type="${n.type}"/>`);
  const nodesXml = `<nodes>\n${nodeLines.join("\n")}\n</nodes>\n`;
  const edgesXml = `<edges>\n${edges.map((e) => `  <edge id="${e.id}" from="${e.from}" to="${e.to}" numLanes="${e.lanes}" speed="${MAP.edge_speed_mps}" priority="1" length="${fix(e.length_m)}"/>`).join("\n")}\n</edges>\n`;
  const logics = meso.signals.map((g) => {
    const s = meso.sections.find((x) => x.id === g.section_id);
    const green = signalGreenDuration(g, meso.dt_s);
    const red = Number((g.cycle_s - green).toFixed(6));
    const phases = [`    <phase duration="${fix(green)}" state="${"G".repeat(s.lanes)}"/>`];
    if (red > 0) phases.push(`    <phase duration="${fix(red)}" state="${"r".repeat(s.lanes)}"/>`);
    return `  <tlLogic id="${nodes[g.section_id].to}" type="static" programID="0" offset="0">\n${phases.join("\n")}\n  </tlLogic>`;
  });
  const tllXml = `<tlLogics>\n${logics.join("\n")}\n</tlLogics>\n`;
  // K-448: every lane of a section is connected to every lane of each successor (the case's queue is shared by all lanes); a sink
  // edge has the same lane count as its section and is connected lane to lane so the signal has one link per lane.
  const connLines = [];
  const pairLanes = (from, to, identity) => {
    const f = edges.find((e) => e.id === from), t = edges.find((e) => e.id === to);
    for (let a = 0; a < f.lanes; a++) for (let b = 0; b < t.lanes; b++) if (!identity || a === b) connLines.push(`  <connection from="${from}" to="${to}" fromLane="${a}" toLane="${b}"/>`);
  };
  for (const s of meso.sections) for (const next of s.successors) pairLanes(s.id, next, false);
  for (const [from, to] of sinks) pairLanes(from, to, true);
  const connXml = `<connections>\n${connLines.join("\n")}\n</connections>\n`;
  return { nodesXml, edgesXml, tllXml, connXml, edges, nodes, sinks, signalOf };
}

// Vehicle classes: a trip of the S6 slow class (every OT.slow_every-th request of the source) gets the slow vType (K-446 c).
export function slowTrip(tripId) {
  return Number(tripId.split("-").at(-1)) % OT.slow_every === 0;
}

export function routeFiles(meso, net, { speedClasses = false, micro = false } = {}) {
  const routeEdges = new Map(meso.routes.map((r) => [r.id, [...r.sections, ...(net.sinks.has(r.sections.at(-1)) ? [net.sinks.get(r.sections.at(-1))] : [])]]));
  const vt = (id, maxSpeed) => `  <vType id="${id}" vClass="passenger" length="${MAP.vtype_length_m}" minGap="${MAP.vtype_min_gap_m}" maxSpeed="${maxSpeed}" speedFactor="${MAP.vtype_speed_factor}" speedDev="${MAP.vtype_speed_dev}" accel="${MAP.vtype_accel_mps2}" decel="${MAP.vtype_decel_mps2}" tau="${MAP.vtype_tau}" sigma="${MAP.vtype_sigma}"/>`;
  const lines = [vt("car", MAP.vtype_max_speed_fast_mps)];
  if (speedClasses) lines.push(vt("slow", MAP.vtype_max_speed_slow_mps));
  for (const [id, edges] of routeEdges) lines.push(`  <route id="${id}" edges="${edges.join(" ")}"/>`);
  const trips = [...meso.demand.trips].sort((a, b) => a.request_s - b.request_s || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // K-447: only the micro arm sets depart lane and speed; the meso arms leave them at the SUMO defaults (K-433).
  const departAttrs = micro ? ' departLane="best" departSpeed="max"' : "";
  for (const t of trips) lines.push(`  <vehicle id="${t.id}" type="${speedClasses && slowTrip(t.id) ? "slow" : "car"}" route="${t.route_id}" depart="${fix(t.request_s)}"${departAttrs}/>`);
  return { routesXml: `<routes>\n${lines.join("\n")}\n</routes>\n`, routeEdges };
}

export function edgeDataFile(file) {
  return `<additional>\n  <edgeData id="e${MAP.edgedata_period_s}" file="${file}" period="${MAP.edgedata_period_s}"/>\n</additional>\n`;
}

// ---- netconvert read-back (plumbing check I12; no simulation result involved) -------------------------------------------------

const kids = (node, name) => node.children.filter((c) => c.name === name);
const readXml = (path) => parseMapXml(readFileSync(path, "utf8").replace(/^\s+/, ""));

export function runNetconvert(netconvert, dir, net) {
  writeFileSync(join(dir, "nodes.nod.xml"), net.nodesXml);
  writeFileSync(join(dir, "edges.edg.xml"), net.edgesXml);
  writeFileSync(join(dir, "tll.tll.xml"), net.tllXml);
  writeFileSync(join(dir, "conn.con.xml"), net.connXml);
  const args = ["--node-files", "nodes.nod.xml", "--edge-files", "edges.edg.xml", "--connection-files", "conn.con.xml", "--tllogic-files", "tll.tll.xml", "--no-turnarounds", "true", "--output-file", "net.net.xml"];
  const done = spawnSync(netconvert, args, { cwd: dir, encoding: "utf8" });
  if (done.status !== 0) fail(`netconvert exited ${done.status}: ${done.stderr || done.stdout}`);
  return { args, log: `${done.stdout}${done.stderr}` };
}

export function readNet(path) {
  const root = readXml(path);
  const edges = kids(root, "edge").filter((e) => e.attributes.function !== "internal").map((e) => ({
    id: e.attributes.id, from: e.attributes.from, to: e.attributes.to,
    lanes: kids(e, "lane").map((l) => ({ index: Number(l.attributes.index), length: Number(l.attributes.length), speed: Number(l.attributes.speed) })),
  }));
  // Internal junction lanes (ids start with ':') are not section connections.
  const connections = kids(root, "connection").filter((c) => !c.attributes.from.startsWith(":")).map((c) => ({ from: c.attributes.from, to: c.attributes.to, fromLane: Number(c.attributes.fromLane), toLane: Number(c.attributes.toLane),
    tl: c.attributes.tl ?? null, linkIndex: c.attributes.linkIndex === undefined ? null : Number(c.attributes.linkIndex) }));
  const tls = kids(root, "tlLogic").map((t) => ({ id: t.attributes.id, type: t.attributes.type, offset: Number(t.attributes.offset),
    phases: kids(t, "phase").map((p) => ({ duration: Number(p.attributes.duration), state: p.attributes.state })) }));
  return { edges, connections, tls };
}

// Compares the net.xml netconvert wrote with the case: lane counts, edge lengths, every successor connected with every lane used
// on both sides, and the tlLogic of each signal equal to the case's green intervals tick by tick over two cycles.
// Returns { ok, problems, connections } where connections is the per-edge-pair lane map (reported for the mechanism analysis).
export function readbackCheck(meso, net, netXml) {
  const read = readNet(netXml);
  const problems = [];
  const byId = new Map(read.edges.map((e) => [e.id, e]));
  for (const e of net.edges) {
    const r = byId.get(e.id);
    if (!r) { problems.push(`edge ${e.id} is missing in net.xml`); continue; }
    if (r.lanes.length !== e.lanes) problems.push(`edge ${e.id}: ${r.lanes.length} lanes, expected ${e.lanes}`);
    for (const lane of r.lanes) if (Math.abs(lane.length - e.length_m) > 0.005) problems.push(`edge ${e.id} lane ${lane.index}: length ${lane.length}, expected ${e.length_m}`);
    for (const lane of r.lanes) if (lane.speed !== MAP.edge_speed_mps) problems.push(`edge ${e.id} lane ${lane.index}: speed ${lane.speed}`);
  }
  const pairs = [...meso.sections.flatMap((s) => s.successors.map((to) => [s.id, to])), ...[...net.sinks].map(([from, to]) => [from, to])];
  const connections = {};
  for (const [from, to] of pairs) {
    const used = read.connections.filter((c) => c.from === from && c.to === to);
    connections[`${from}>${to}`] = used.map((c) => `${c.fromLane}>${c.toLane}`);
    if (used.length === 0) { problems.push(`no connection ${from} -> ${to}`); continue; }
    const f = byId.get(from), t = byId.get(to);
    for (const lane of f.lanes) if (!used.some((c) => c.fromLane === lane.index)) problems.push(`${from} lane ${lane.index} has no connection to ${to}`);
    for (const lane of t.lanes) if (!used.some((c) => c.toLane === lane.index)) problems.push(`${to} lane ${lane.index} is reached from no lane of ${from}`);
  }
  const strayConnections = read.connections.filter((c) => !pairs.some(([from, to]) => from === c.from && to === c.to));
  if (strayConnections.length) problems.push(`${strayConnections.length} connections between edges that are not a section pair`);
  for (const g of meso.signals) {
    const id = net.nodes[g.section_id].to;
    const tl = read.tls.find((t) => t.id === id);
    if (!tl) { problems.push(`no tlLogic ${id} for the signal on ${g.section_id}`); continue; }
    if (tl.type !== "static" || tl.offset !== 0) problems.push(`tlLogic ${id}: type ${tl.type}, offset ${tl.offset}`);
    const cycleTicks = Math.round(g.cycle_s / meso.dt_s);
    const total = tl.phases.reduce((s, p) => s + Math.round(p.duration / meso.dt_s), 0);
    if (total !== cycleTicks) problems.push(`tlLogic ${id}: cycle ${total} ticks, case ${cycleTicks}`);
    const links = read.connections.filter((c) => c.tl === id);
    if (links.length === 0 || links.some((c) => c.linkIndex === null || c.linkIndex >= tl.phases[0].state.length)) problems.push(`tlLogic ${id}: signal links ${JSON.stringify(links)}`);
    let wrong = 0;
    for (let tick = 0; tick < 2 * cycleTicks; tick++) {
      // SUMO program position at time t is t mod cycle (offset 0); a phase covers [start, start + duration).
      let pos = tick % cycleTicks;
      let state = null;
      for (const p of tl.phases) { const len = Math.round(p.duration / meso.dt_s); if (pos < len) { state = p.state[0]; break; } pos -= len; }
      const greenSumo = state === "G" || state === "g";
      if (greenSumo === signalHeld(g, tick, meso.dt_s)) wrong++;
    }
    if (wrong) problems.push(`tlLogic ${id}: ${wrong} of ${2 * cycleTicks} ticks differ from signalHeld`);
  }
  return { ok: problems.length === 0, problems, connections, tls: read.tls };
}

// ---- Running SUMO ----------------------------------------------------------------------------------------------------------------

export function sumoArgs({ caseId, arm, files, end_s = MAP.end_s }) {
  const flags = SUMO_ARM_FLAGS[arm];
  if (!flags) fail(`unknown arm ${arm}`);
  const base = ["--net-file", "net.net.xml", "--route-files", "routes.rou.xml", "--additional-files", "edgedata.add.xml",
    "--step-length", String(MAP.step_length_s), "--begin", String(MAP.begin_s), "--end", String(end_s), "--time-to-teleport", String(MAP.time_to_teleport_s),
    "--seed", String(MAP.seed), "--tripinfo-output", files.tripinfo, "--summary-output", files.summary, "--no-step-log", "true", "--duration-log.statistics", "true"];
  if (!flags.meso) return base;
  return [...base, "--mesosim", "true", ...(flags.ltm ? ["--meso-ltm", "true"] : []), "--meso-edgelength", String(MAP.edgelength_m),
    "--meso-tauff", String(MAP.tauff_s), "--meso-taufj", String(MAP.taufj_s), "--meso-taujf", String(MAP.taujf_s), "--meso-taujj", String(MAP.taujj_s),
    "--meso-junction-control", String(JUNCTION_CONTROL[caseId]), "--meso-overtaking", String(flags.overtaking === true)];
}

// Writes the inputs for (case, arm) into `dir`, runs netconvert and sumo, returns the paths and the command lines.
export function runSumo({ sumo, netconvert, dir, caseId, arm, meso, speedClasses = false, end_s = MAP.end_s }) {
  mkdirSync(dir, { recursive: true });
  const net = networkFiles(meso);
  const conv = runNetconvert(netconvert, dir, net);
  const micro = !SUMO_ARM_FLAGS[arm].meso;
  const { routesXml, routeEdges } = routeFiles(meso, net, { speedClasses, micro });
  writeFileSync(join(dir, "routes.rou.xml"), routesXml);
  writeFileSync(join(dir, "edgedata.add.xml"), edgeDataFile("edgedata.xml"));
  const files = { tripinfo: "tripinfo.xml", summary: "summary.xml", edgedata: "edgedata.xml" };
  const args = sumoArgs({ caseId, arm, files, end_s });
  const done = spawnSync(sumo, args, { cwd: dir, encoding: "utf8", maxBuffer: 1 << 28 });
  writeFileSync(join(dir, "sumo.log"), `${done.stdout}\n${done.stderr}`);
  if (done.status !== 0) fail(`sumo exited ${done.status} on ${caseId}/${arm}: ${(done.stderr || done.stdout).slice(0, 600)}`);
  return { dir, net, files, args, conv, routeEdges, log: `${done.stdout}${done.stderr}` };
}

// ---- Output parsers (shape of runMesoCase: series and trips; plus the SUMO summary) ------------------------------------------------

const num = (value, what) => {
  const x = Number(value);
  if (value === undefined || value === "" || !Number.isFinite(x)) fail(`${what} is not a number: ${value}`);
  return x;
};

// edgeData -> { bin_s, sections: { id: { density_veh_per_km_lane, lane_density_veh_per_km, exits, arrived, entered } } } for `sectionLanes`
// ({ id: lanes }); `density` is per edge and divided by the lane count (K-433), `laneDensity` is kept for the cross-report.
export function parseEdgeData(text, sectionLanes, { bin_s = MAP.edgedata_period_s, end_s = MAP.end_s } = {}) {
  const bins = Math.ceil(end_s / bin_s);
  const zeros = () => new Array(bins).fill(0);
  const sections = Object.fromEntries(Object.keys(sectionLanes).map((id) => [id, { density_veh_per_km_lane: zeros(), lane_density_veh_per_km: zeros(), exits: zeros(), arrived: zeros(), entered: zeros() }]));
  for (const interval of parseMapXml(text.replace(/^\s+/, "")).children) {
    if (interval.name !== "interval") continue;
    const bin = Math.round(num(interval.attributes.begin, "interval begin") / bin_s);
    if (bin >= bins) continue;
    for (const edge of kids(interval, "edge")) {
      const row = sections[edge.attributes.id];
      if (!row) continue;
      const a = edge.attributes;
      row.density_veh_per_km_lane[bin] = a.density === undefined ? 0 : num(a.density, "density") / sectionLanes[a.id];
      row.lane_density_veh_per_km[bin] = a.laneDensity === undefined ? 0 : num(a.laneDensity, "laneDensity");
      row.exits[bin] = a.left === undefined ? 0 : num(a.left, "left");
      row.arrived[bin] = a.arrived === undefined ? 0 : num(a.arrived, "arrived");
      row.entered[bin] = a.entered === undefined ? 0 : num(a.entered, "entered");
    }
  }
  return { bin_s, sections };
}

// tripinfo -> [{ id, route_id, request_s, exit_s }]; request = depart - departDelay, exit = arrival minus the free traversal of the
// sink edge when the route ends in one (K-433, `sink_free_traversal_s`).
export function parseTripinfo(text, routeOf, sinkTrips = new Set()) {
  return kids(parseMapXml(text.replace(/^\s+/, "")), "tripinfo").map(({ attributes: a }) => ({
    id: a.id, route_id: routeOf.get(a.id),
    request_s: Number((num(a.depart, "depart") - num(a.departDelay, "departDelay")).toFixed(6)),
    exit_s: Number((num(a.arrival, "arrival") - (sinkTrips.has(a.id) ? MAP.sink_free_traversal_s : 0)).toFixed(6)),
  }));
}

// The last <step> row of the summary: { time, loaded, inserted, running, waiting, ended, arrived }. The file has one row per step
// (360000 rows at 0.01 s), larger than the map XML parser accepts, so only the last row is parsed.
export function parseSummaryLast(text) {
  const rows = text.match(/<step\b[^>]*>/g);
  if (!rows) fail("summary has no step rows");
  const a = parseMapXml(rows.at(-1)).attributes;
  return Object.fromEntries(["time", "loaded", "inserted", "running", "waiting", "ended", "arrived"].map((k) => [k, a[k] === undefined ? null : Number(a[k])]));
}
