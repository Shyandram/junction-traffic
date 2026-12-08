// Scenario file -> C++ core package. compileScenario() is pure and deterministic: the same scenario gives byte-identical files and
// the same SHA-256 hashes. writePackage() puts the files on disk.
//
// Package: manifest.json, map.json, arrivals.json, and as needed signals.json, closures.json, pedestrians.json, weather.json,
// actions.jsonl (ego and breakdown rows). The map carries no OSM metadata; it says it came from a user scenario.
import { createHash } from "node:crypto";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { createLaneNetwork } from "../../research/road-map.mjs";
import { compileControls, signalIntervals, TICKS_PER_S } from "./controls.mjs";
import { generateArrivals } from "./demand.mjs";
import { buildActionRows, compileEvents } from "./events.mjs";
import { buildNetwork } from "./network.mjs";
import { checkPieceParams, compilePiece, PIECE_NAMES } from "./pieces.mjs";
import { buildReport, checkMap } from "./report.mjs";
import { SCENARIO_FORMAT, validateScenario } from "./scenario.mjs";

export const STEP_NS = 100_000_000;

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
export const sha256 = text => createHash("sha256").update(text).digest("hex");

const pretty = value => `${JSON.stringify(value, null, 2)}\n`;
const sortedBy = (rows, key) => [...rows].sort((a, b) => a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);

function failed(issues, assumptions = []) {
  const count = level => issues.filter(row => row.level === level).length;
  return { ok: false, files: null, hashes: null, package_sha256: null, scenario_sha256: null,
    report: { ok: false, summary: { block: count("block"), warn: count("warn"), info: count("info") }, issues, assumptions, signals: [], vehicle_types: [] } };
}

export function compileScenario(raw) {
  const checked = validateScenario(raw);
  if (!checked.ok) return failed(checked.issues, checked.assumptions);
  try {
    return compileChecked(checked);
  } catch (error) {
    // Odd geometry must come back as a report row, never as a server error.
    return failed([...checked.issues, { level: "block", code: "compile_failed", path: "", message: `編譯時發生錯誤：${error.message}` }], checked.assumptions);
  }
}

function compileChecked(checked) {
  const scenario = checked.scenario;
  const scenarioSha = sha256(canonicalJson(scenario));
  const durationTicks = Math.round(scenario.run.duration_s * TICKS_PER_S);
  if (scenario.pieces?.length) return compilePieceScenario(checked, scenarioSha, durationTicks);

  const network = buildNetwork(scenario);
  const controls = compileControls(scenario, network, durationTicks);
  const movements = network.movements.map(({ _meta, ...movement }) => ({ ...movement, ...(controls.conflicts.get(movement.id)?.length && { conflict_movement_ids: controls.conflicts.get(movement.id) }) }));
  const map = {
    topology_version: "connected-3d-v1", coordinate_frame: { axes: "ENU", origin: null },
    lanes: network.lanes, movements,
    stop_lines: sortedBy([...controls.stop_lines.values()], "id"), signal_groups: controls.signal_groups,
    ...(controls.stop_controls.length && { stop_controls: controls.stop_controls }),
    ...(controls.yield_rules.length && { yield_rules: controls.yield_rules }),
    ...(controls.all_way_stops.length && { all_way_stops: controls.all_way_stops }),
    ...(controls.unsignalized_junctions.length && { unsignalized_junctions: controls.unsignalized_junctions }),
    ...(controls.right_turn_on_red.length && { right_turn_on_red: controls.right_turn_on_red }),
    user_scenario: { format: SCENARIO_FORMAT, id: scenario.id },
  };
  const mapProblem = checkMap(map);
  if (mapProblem) return failed([...network.diagnostics, ...controls.issues, mapProblem], checked.assumptions);

  const lanes = createLaneNetwork(map);
  const route = (a, b, type) => lanes.findRoute(a, b, type);
  const events = compileEvents({ scenario, network, durationTicks, route });
  if (events.crosswalks.length) map.crosswalks = events.crosswalks;
  const demand = generateArrivals({ scenario, network, route, durationTicks });
  const report = buildReport({ scenario, network, controls, events: events, demand, map, route, durationTicks });
  report.assumptions = [...checked.assumptions, ...demand.assumptions];
  report.stats = { lanes: network.lanes.length, movements: movements.length, arrivals: demand.arrivals.length, per_entry: demand.stats,
    phases: Object.fromEntries([...controls.phases].map(([node, groups]) => [node, groups.length])) };
  report.scenario_issues = checked.issues;
  report.issues = [...checked.issues, ...report.issues];
  const counts = level => report.issues.filter(row => row.level === level).length;
  report.summary = { block: counts("block"), warn: counts("warn"), info: counts("info") };
  report.ok = report.summary.block === 0;
  if (!report.ok) return { ok: false, files: null, hashes: null, package_sha256: null, scenario_sha256: scenarioSha, report };

  const signalRows = controls.signal_plans.flatMap(plan => signalIntervals(plan, durationTicks));
  const closedLoop = { model: "lane-following-v1" };
  const documents = new Map();
  const lateral = events.lateral;
  if (events.needsBoundary) {
    closedLoop.external_flow = true;
    closedLoop.boundary_exchange = "synchronous-v1";
    if (lateral) closedLoop.interaction = { version: "g32-v1", reaction: false, jerk: false, intrusion: false, sidestep: false, lateral: true };
  }
  closedLoop.demand = "arrivals.json";
  documents.set("arrivals.json", demand.arrivals);
  if (signalRows.length) { closedLoop.signals = "signals.json"; documents.set("signals.json", signalRows); }
  if (events.closures.length) { closedLoop.closures = "closures.json"; documents.set("closures.json", events.closures); }
  if (events.pedestrians.length) { closedLoop.pedestrians = "pedestrians.json"; documents.set("pedestrians.json", events.pedestrians); }
  if (events.weather) { closedLoop.weather = "weather.json"; documents.set("weather.json", events.weather); }
  const manifest = { schema_version: "0.1", scenario_id: `user/${scenario.id}`, site_id: `user-${scenario.id}`, coordinate_frame: { axes: "ENU", origin: null },
    step_ns: STEP_NS, duration_ticks: durationTicks, closed_loop: closedLoop,
    source: { dataset: "user-scenario", recording_id: scenario.id },
    generation: { version: "ui2-compiler-v1", scenario_sha256: scenarioSha, seed: scenario.demand.seed, arrival: scenario.demand.arrival },
    map: "map.json" };
  const files = { "manifest.json": pretty(manifest), "map.json": pretty(map) };
  for (const [name, value] of documents) files[name] = pretty(value);
  if (events.needsBoundary) {
    const rows = buildActionRows({ durationTicks, schedule: events.schedule, egoId: events.egoId, script: events.script });
    files["actions.jsonl"] = `${rows.map(row => JSON.stringify(row)).join("\n")}\n`;
  }
  const hashes = Object.fromEntries(Object.keys(files).sort().map(name => [name, sha256(files[name])]));
  const packageSha = sha256(Object.keys(hashes).map(name => `${name}\0${hashes[name]}`).join("\n"));
  return { ok: true, files, hashes, package_sha256: packageSha, scenario_sha256: scenarioSha, report, manifest, map, demand: demand.arrivals };
}

// Writes the package files into `<directory>`, replacing an earlier package atomically (write beside it, then rename).
export function writePackage(directory, files) {
  const target = resolve(directory);
  const staging = `${target}.tmp-${process.pid}`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(staging, name), text);
  rmSync(target, { recursive: true, force: true });
  renameSync(staging, target);
  return target;
}

// UI-7: a scenario whose content is one interchange piece. The template's own map, arrivals and signal timetable become the package;
// the standards rows travel in report.pieces. A set of parameters that breaks the design code still compiles (a warning, not a block).
function compilePieceScenario(checked, scenarioSha, durationTicks) {
  const scenario = checked.scenario;
  const issues = [...checked.issues];
  const assumptions = [...checked.assumptions];
  const pieces = [];
  let built = null;
  for (const piece of scenario.pieces) {
    const problems = checkPieceParams(piece);
    if (problems.length) { for (const message of problems) issues.push({ level: "block", code: "bad_piece_params", path: `pieces.${piece.id}.params`, piece: piece.id, message }); continue; }
    built = compilePiece(piece, { durationTicks, seed: scenario.demand.seed });
    issues.push(...built.issues);
    assumptions.push(...built.assumptions);
    pieces.push({ id: piece.id, template: piece.template, name_zh: PIECE_NAMES[piece.template]?.name_zh ?? piece.template, standards: built.standards ?? null, terminals: built.terminals ?? [] });
  }
  if (built?.ok && !issues.some(row => row.level === "block")) {
    const map = { ...built.map, user_scenario: { format: SCENARIO_FORMAT, id: scenario.id } };
    const mapProblem = checkMap(map);
    if (mapProblem) issues.push(mapProblem);
    else {
      const closedLoop = { ...built.closedLoop, demand: "arrivals.json" };
      const documents = new Map([["arrivals.json", built.arrivals]]);
      if (built.signalRows.length) { closedLoop.signals = "signals.json"; documents.set("signals.json", built.signalRows); }
      const manifest = { schema_version: "0.1", scenario_id: `user/${scenario.id}`, site_id: `user-${scenario.id}`, coordinate_frame: { axes: "ENU", origin: null },
        step_ns: STEP_NS, duration_ticks: durationTicks, closed_loop: closedLoop, source: { dataset: "user-scenario", recording_id: scenario.id },
        generation: { version: "ui7-pieces-v1", scenario_sha256: scenarioSha, seed: scenario.demand.seed, arrival: "poisson" }, map: "map.json" };
      const files = { "manifest.json": pretty(manifest), "map.json": pretty(map) };
      for (const [name, value] of documents) files[name] = pretty(value);
      const hashes = Object.fromEntries(Object.keys(files).sort().map(name => [name, sha256(files[name])]));
      const packageSha = sha256(Object.keys(hashes).map(name => `${name}\0${hashes[name]}`).join("\n"));
      const report = pieceReport(issues, assumptions, pieces, { ...built.stats });
      return { ok: true, files, hashes, package_sha256: packageSha, scenario_sha256: scenarioSha, report, manifest, map, demand: built.arrivals };
    }
  }
  return { ok: false, files: null, hashes: null, package_sha256: null, scenario_sha256: scenarioSha, report: pieceReport(issues, assumptions, pieces, null) };
}

function pieceReport(issues, assumptions, pieces, stats) {
  const count = level => issues.filter(row => row.level === level).length;
  const summary = { block: count("block"), warn: count("warn"), info: count("info") };
  return { ok: summary.block === 0, summary, issues, assumptions, signals: [], vehicle_types: ["car", "heavy_vehicle"], stats, scenario_issues: [], pieces };
}
