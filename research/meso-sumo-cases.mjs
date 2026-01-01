// The two SUMO_MESO_CASES paper scenarios (spec §4.4, §8.6) as junction-meso-case-v1, and the three
// SUMO arms run on a copy of the pinned checkout. SUMO_MESO_CASES has no licence file (spec §3.5): its
// files are read from the git-ignored checkout and never copied into this repo.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseMapXml } from "./map-xml.mjs";
import { MESO_CASE_SCHEMA, validateMesoCase } from "./meso-case.mjs";
import { envPath } from "./meso-references.mjs";

// LIFT parameters of the paper (Ni et al. 2026, tables 1 and 2), as quoted in spec §4.4.
export const PAPER_FD = { scenario1: { tau_f_s: 1.67, tau_j_s: 1.00 }, scenario2: { tau_f_s: 1.22, tau_j_s: 1.00 } };

// Spec §8.2: case 2 has no micro cfg.
export const SUMO_ARMS = {
  "sumo-meso": { cfg: "*_meso.sumocfg", extra: [] },
  "sumo-meso-ltm": { cfg: "*_meso.sumocfg", extra: ["--meso-ltm"] },
  "sumo-micro": { cfg: "corridor.sumocfg", scenarios: ["scenario1"] },
};

const CASE_IDS = { scenario1: "e-m1-case1", scenario2: "e-m1-case2" };
const DT_S = 0.01; // plan ruling R5
const VEHICLE_LENGTH_M = 7.5; // plan ruling R6: LIFT config.py:5, assumed equal to SUMO's vType footprint (unverified)
const BIN_S = 60; // spec §8.6
const AGGREGATE_S = 300; // ruling F16: spec §8.4 V1 "5 分鐘"
const EDGEDATA_ADD = "junction-edgedata-60.add.xml";
const EDGEDATA_OUT = "junction-edgedata-60.xml";
const TRIPINFO_OUT = "junction-tripinfo.xml";
const EFFECTIVE_CFG = "junction-effective.sumocfg";

const NOTES = [
  // Observed on scenario1 micro, SaveTLSStates, 2026-11-25: tl 26 (offset 5) shows GGGGrrrr from t=5.00 and
  // yyyyrrrr at t=30.00; tl 13 (offset 30) shows GG from t=30.00. So SUMO's program position is (t − offset) mod C.
  "TLS offset: SUMO program position at time t is (t - offset) mod cycle (SaveTLSStates on scenario1 micro: tl 26 offset 5 is GGGGrrrr from 5.00 s, yyyyrrrr at 30.00 s)",
  "greens are half-open in SUMO; stored as green_s = d - dt_s (ruling R18), so signalHeld gives d/dt_s green ticks per cycle",
  "flow departures expanded as begin + i*(end-begin)/number; equals tripinfo depart - departDelay for all 2498 finished trips of a full 3600 s scenario2 meso run (1e-6)",
  "sections are passenger-lane edges (ruling R6); FD tau from the paper tables via spec §4.4, not the cfg meso-tau values",
];

function fail(message) {
  throw new Error(`SUMO meso case: ${message}`);
}

const children = (node, name) => node.children.filter((child) => child.name === name);
const readXml = (path) => parseMapXml(readFileSync(path, "utf8").replace(/^\s+/, ""));

function number(value, what) {
  const parsed = Number(value);
  if (value === undefined || value === "" || !Number.isFinite(parsed)) fail(`${what} is not a number: ${value}`);
  return parsed;
}

function scenarioDir(checkoutDir, scenario) {
  if (!Object.hasOwn(CASE_IDS, scenario)) fail(`unknown scenario ${scenario}`);
  return join(checkoutDir, scenario);
}

function findCfg(dir, pattern) {
  if (!pattern.startsWith("*")) return pattern;
  const matches = readdirSync(dir).filter((name) => name.endsWith(pattern.slice(1))).sort();
  if (matches.length !== 1) fail(`expected one ${pattern} in ${dir}, found ${matches.length}`);
  return matches[0];
}

function readCfg(dir, name) {
  const root = readXml(join(dir, name));
  const value = (section, key) => {
    for (const group of children(root, section)) {
      const option = children(group, key)[0];
      if (option) return option.attributes.value;
    }
    return undefined;
  };
  const list = (text) => (text ?? "").split(/[,\s]+/).filter(Boolean);
  return {
    net: value("input", "net-file"), routes: list(value("input", "route-files")), additional: list(value("input", "additional-files")),
    end_s: number(value("time", "end"), `${name} time/end`),
    seed: value("random_number", "seed") === undefined ? null : number(value("random_number", "seed"), `${name} seed`),
  };
}

// lanes that permit passenger: no allow/disallow, allow containing it, or disallow not containing it.
function permitsPassenger(lane) {
  const words = (text) => text.split(/\s+/).filter(Boolean);
  if (lane.attributes.allow !== undefined) return words(lane.attributes.allow).includes("passenger");
  if (lane.attributes.disallow !== undefined) return !words(lane.attributes.disallow).includes("passenger");
  return true;
}

// Kahn order of the route union graph; ties go to the earliest first appearance over routes (ruling F24).
function topologicalOrder(routes) {
  const rank = new Map();
  const next = new Map();
  for (const route of routes) {
    route.sections.forEach((id, k) => {
      if (!rank.has(id)) { rank.set(id, rank.size); next.set(id, []); }
      if (k > 0 && !next.get(route.sections[k - 1]).includes(id)) next.get(route.sections[k - 1]).push(id);
    });
  }
  const indegree = new Map([...rank.keys()].map((id) => [id, 0]));
  for (const targets of next.values()) for (const id of targets) indegree.set(id, indegree.get(id) + 1);
  const ready = [...rank.keys()].filter((id) => indegree.get(id) === 0);
  const order = [];
  while (ready.length) {
    ready.sort((a, b) => rank.get(a) - rank.get(b));
    const id = ready.shift();
    order.push(id);
    for (const target of next.get(id)) {
      indegree.set(target, indegree.get(target) - 1);
      if (indegree.get(target) === 0) ready.push(target);
    }
  }
  if (order.length !== rank.size) fail("route union graph has a cycle");
  return { order, next };
}

function readDemand(dir, routeFiles) {
  const sequences = [];
  const routeIndex = new Map();
  const routeOf = (edges) => {
    const key = edges.join(" ");
    if (!routeIndex.has(key)) { routeIndex.set(key, String(sequences.length)); sequences.push(edges); }
    return routeIndex.get(key);
  };
  const named = new Map();
  const vTypes = new Map();
  const trips = [];
  for (const file of routeFiles) {
    for (const node of readXml(join(dir, file)).children) {
      if (node.name === "vType") vTypes.set(node.attributes.id, node);
      else if (node.name === "route") named.set(node.attributes.id, node.attributes.edges.split(/\s+/).filter(Boolean));
      else if (node.name === "vehicle" || node.name === "flow") {
        const inline = children(node, "route")[0];
        const edges = inline ? inline.attributes.edges.split(/\s+/).filter(Boolean) : named.get(node.attributes.route);
        if (!edges) fail(`${node.name} ${node.attributes.id} has no route`);
        const route_id = routeOf(edges);
        const type = node.attributes.type;
        if (node.name === "vehicle") {
          trips.push({ id: node.attributes.id, route_id, request_s: number(node.attributes.depart, `vehicle ${node.attributes.id} depart`), type });
        } else {
          if (node.attributes.number === undefined || node.attributes.period !== undefined || node.attributes.probability !== undefined) {
            fail(`flow ${node.attributes.id} must use begin/end/number only`);
          }
          const begin = number(node.attributes.begin, "flow begin");
          const end = number(node.attributes.end, "flow end");
          const count = number(node.attributes.number, "flow number");
          // Even expansion; matches SUMO's desired departures (see NOTES and the flow-expansion test).
          for (let i = 0; i < count; i++) trips.push({ id: `${node.attributes.id}.${i}`, route_id, request_s: begin + (i * (end - begin)) / count, type });
        }
      }
    }
  }
  return { sequences, trips, vTypes };
}

function readTlLogics(dir, additional) {
  const logics = new Map();
  for (const file of additional) {
    for (const node of readXml(join(dir, file)).children) {
      if (node.name !== "tlLogic") continue;
      if (node.attributes.type !== "static") fail(`tlLogic ${node.attributes.id} is ${node.attributes.type}, not static`);
      const phases = children(node, "phase").map((phase) => ({ duration: number(phase.attributes.duration, "phase duration"), state: phase.attributes.state }));
      logics.set(node.attributes.id, { offset: number(node.attributes.offset, `tlLogic ${node.attributes.id} offset`), phases });
    }
  }
  return logics;
}

// One green run of a link per cycle → LIFT form { cycle_s, green_s, start_in_cycle_s } (ruling R18).
function greenWindow(logic, linkIndex, where) {
  const { phases, offset } = logic;
  const green = phases.map(({ state }) => {
    if (linkIndex >= state.length) fail(`${where}: linkIndex ${linkIndex} outside state ${state}`);
    return state[linkIndex] === "G" || state[linkIndex] === "g"; // yellow counts as red
  });
  const cycle = phases.reduce((total, phase) => total + phase.duration, 0);
  if (green.every(Boolean)) return null;
  const starts = green.map((g, k) => g && !green[(k - 1 + green.length) % green.length]).flatMap((s, k) => (s ? [k] : []));
  if (starts.length !== 1) fail(`${where}: expected one green run per cycle, found ${starts.length}`);
  const first = starts[0];
  let duration = 0;
  for (let k = first; green[k % green.length] && duration < cycle; k++) duration += phases[k % green.length].duration;
  const greenStart = phases.slice(0, first).reduce((total, phase) => total + phase.duration, 0);
  // Program position q = (t − offset) mod C (NOTES); green on q ∈ [greenStart, greenStart + d).
  const start = (((-offset - greenStart) % cycle) + cycle) % cycle;
  return { cycle_s: cycle, green_s: duration - DT_S, start_in_cycle_s: start };
}

function loadScenario(checkoutDir, scenario) {
  const dir = scenarioDir(checkoutDir, scenario);
  const cfg = readCfg(dir, findCfg(dir, SUMO_ARMS["sumo-meso"].cfg));
  const net = readXml(join(dir, cfg.net));
  const { sequences, trips, vTypes } = readDemand(dir, cfg.routes);
  const routes = sequences.map((edges, k) => ({ id: String(k), sections: edges }));
  for (const route of routes) for (const id of route.sections) if (id.startsWith(":")) fail(`route uses internal edge ${id}`);
  const { order, next } = topologicalOrder(routes);

  const types = new Set(trips.map((trip) => trip.type));
  if (types.size !== 1) fail(`expected one vType, found ${[...types].join(", ")}`);
  const vType = vTypes.get([...types][0]);
  const desired = number(vType?.attributes.desiredMaxSpeed, "vType desiredMaxSpeed");
  const paper = PAPER_FD[scenario];

  const edges = new Map(children(net, "edge").filter((edge) => edge.attributes.function !== "internal").map((edge) => [edge.attributes.id, edge]));
  const connections = children(net, "connection");
  const logics = readTlLogics(dir, cfg.additional);
  const sections = [];
  const signals = [];
  const signalLinks = {};
  for (const id of order) {
    const edge = edges.get(id);
    if (!edge) fail(`route edge ${id} is not in ${cfg.net}`);
    const passenger = children(edge, "lane").filter(permitsPassenger);
    if (passenger.length === 0) fail(`edge ${id} has no passenger lane`);
    const lengths = new Set(passenger.map((lane) => number(lane.attributes.length, `lane ${lane.attributes.id} length`)));
    if (lengths.size !== 1) fail(`edge ${id} passenger lanes differ in length`);
    const laneSpeed = Math.min(...passenger.map((lane) => number(lane.attributes.speed, `lane ${lane.attributes.id} speed`)));
    sections.push({
      id, length_m: [...lengths][0], lanes: passenger.length, external: false, successors: next.get(id),
      fd: {
        v_f_mps: Math.min(desired, laneSpeed), w_mps: VEHICLE_LENGTH_M / paper.tau_j_s, k_j_veh_per_m_lane: 1 / VEHICLE_LENGTH_M,
        capacity_veh_per_s_lane: 1 / paper.tau_f_s, source: `paper τ (spec §4.4) on SUMO_MESO_CASES ${scenario}`,
      },
    });
    const indices = new Set(passenger.map((lane) => lane.attributes.index));
    const links = connections.filter((c) => c.attributes.from === id && next.get(id).includes(c.attributes.to) && indices.has(c.attributes.fromLane));
    const controlled = links.filter((c) => c.attributes.tl !== undefined);
    if (controlled.length === 0) continue;
    if (controlled.length !== links.length) fail(`edge ${id} mixes signalised and unsignalised passenger connections`);
    const windows = new Map();
    signalLinks[id] = [];
    for (const c of controlled) {
      const logic = logics.get(c.attributes.tl);
      if (!logic) fail(`tlLogic ${c.attributes.tl} is not in ${cfg.additional.join(",")}`);
      const linkIndex = number(c.attributes.linkIndex, "linkIndex");
      signalLinks[id].push({ tl: c.attributes.tl, link_index: linkIndex });
      windows.set(JSON.stringify(greenWindow(logic, linkIndex, `edge ${id} tl ${c.attributes.tl}`)), true);
    }
    if (windows.size !== 1) fail(`edge ${id} passenger connections have different green windows`);
    const window = JSON.parse([...windows.keys()][0]);
    if (window) signals.push({ section_id: id, ...window });
  }

  const commit = spawnSync("git", ["-C", checkoutDir, "rev-parse", "HEAD"], { encoding: "utf8" });
  const meso = validateMesoCase({
    schema: MESO_CASE_SCHEMA, id: CASE_IDS[scenario],
    source: { kind: "sumo-meso-cases", ...(commit.status === 0 ? { commit: commit.stdout.trim() } : {}), green_origin: "half-open", notes: NOTES },
    dt_s: DT_S, duration_s: cfg.end_s, vehicle_length_m: VEHICLE_LENGTH_M, sections, routes, signals,
    demand: { kind: "trips", trips: trips.map(({ id, route_id, request_s }) => ({ id, route_id, request_s })) },
    measurement: { bin_s: BIN_S, aggregate_s: AGGREGATE_S },
  });
  return { meso, signalLinks };
}

export function readSumoMesoCase(checkoutDir, scenario) {
  return loadScenario(checkoutDir, scenario).meso;
}

// { [section_id]: [{ tl, link_index }] } for the passenger connections each signal was read from.
export function sumoSignalLinks(checkoutDir, scenario) {
  return loadScenario(checkoutDir, scenario).signalLinks;
}

function readSeries(path, meso, end_s) {
  const bins = Math.ceil(end_s / BIN_S);
  const sections = Object.fromEntries(meso.sections.map((s) => [s.id, {
    density_veh_per_km_lane: new Array(bins).fill(0), exits: new Array(bins).fill(0), arrived: new Array(bins).fill(0),
  }]));
  const lanes = new Map(meso.sections.map((s) => [s.id, s.lanes]));
  for (const interval of readXml(path).children) {
    if (interval.name !== "interval") continue;
    const bin = Math.round(number(interval.attributes.begin, "interval begin") / BIN_S);
    if (bin >= bins) continue;
    for (const edge of children(interval, "edge")) {
      const row = sections[edge.attributes.id];
      if (!row) continue;
      // A row without density has zero samples (e.g. 2519 in corridor_meso_edge_output.xml): 0.
      // SUMO's `density` is per edge; laneDensity divides by every lane, including disallowed ones (plan Review Focus 2).
      row.density_veh_per_km_lane[bin] = edge.attributes.density === undefined ? 0 : number(edge.attributes.density, "density") / lanes.get(edge.attributes.id);
      row.exits[bin] = edge.attributes.left === undefined ? 0 : number(edge.attributes.left, "left");
      row.arrived[bin] = edge.attributes.arrived === undefined ? 0 : number(edge.attributes.arrived, "arrived");
    }
  }
  return { bin_s: BIN_S, sections };
}

function sumo(sumoBin, args, cwd) {
  const result = spawnSync(sumoBin, args, { cwd, encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] });
  if (result.status !== 0) fail(`sumo ${args.join(" ")} exited ${result.status}: ${result.stderr}`);
}

export function runSumoArm({ checkoutDir, scenario, arm, workRoot = envPath(".junction-env/results/meso-compare/sumo/"), sumoBin, end_s, extraAdditional = {} }) {
  const spec = SUMO_ARMS[arm];
  if (!spec) fail(`unknown arm ${arm}`);
  if (spec.scenarios && !spec.scenarios.includes(scenario)) fail(`${arm} has no cfg for ${scenario} (spec §8.2)`);
  const source = scenarioDir(checkoutDir, scenario);
  const meso = readSumoMesoCase(checkoutDir, scenario);
  mkdirSync(workRoot, { recursive: true });
  const workDir = mkdtempSync(join(workRoot, `${scenario}-${arm}-`));
  for (const name of readdirSync(source)) {
    if (statSync(join(source, name)).isFile()) copyFileSync(join(source, name), join(workDir, name));
  }
  writeFileSync(join(workDir, EDGEDATA_ADD), `<additional>\n  <edgeData id="junction_60" file="${EDGEDATA_OUT}" period="${BIN_S}"/>\n</additional>\n`);
  for (const [name, text] of Object.entries(extraAdditional)) writeFileSync(join(workDir, name), text);
  const cfgName = findCfg(workDir, spec.cfg);
  const cfg = readCfg(workDir, cfgName);
  const args = ["-c", cfgName, "--additional-files", [...cfg.additional, EDGEDATA_ADD, ...Object.keys(extraAdditional)].join(","),
    "--tripinfo-output", TRIPINFO_OUT, ...(spec.extra ?? []), ...(end_s === undefined ? [] : ["--end", String(end_s)])];
  sumo(sumoBin, [...args, "--save-configuration", EFFECTIVE_CFG], workDir);
  sumo(sumoBin, args, workDir);
  // The seed SUMO actually used, from the configuration it saved (spec §6.7); null if the cfg sets none.
  const { seed } = readCfg(workDir, EFFECTIVE_CFG);

  const routeOf = new Map(meso.demand.trips.map((trip) => [trip.id, trip.route_id]));
  const trips = children(readXml(join(workDir, TRIPINFO_OUT)), "tripinfo").map(({ attributes }) => ({
    id: attributes.id, route_id: routeOf.get(attributes.id),
    request_s: Number((number(attributes.depart, "depart") - number(attributes.departDelay, "departDelay")).toFixed(6)),
    exit_s: number(attributes.arrival, "arrival"),
  }));
  return { series: readSeries(join(workDir, EDGEDATA_OUT), meso, end_s ?? cfg.end_s), trips, command: [sumoBin, ...args], workDir, seed };
}
