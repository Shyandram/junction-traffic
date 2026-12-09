// v0.9 Task 6b: audit of the Ankeng scene construction (diagnosis only; no engine or scene change).
// Registered before any run: docs/superpowers/research/2026-12-09-v09-rules-register.md, "T6b 登記".
//
// Data gate: the only Ankeng day read is the calibration day, through parity/ankeng-run-cpp.mjs loadAnkengDay (v2 ledger, rehash).
// An id other than ANKENG_DAY is refused here before the loader is called. Outputs are aggregates, geometry and accounting only.
//
// Usage (repository root, Node 24, JUNCTION_CORE_CLI set for the engine commands, under the heavy lock for those):
//   node research/v09/ankeng-scene-audit.mjs geometry --out FILE
//   node research/v09/ankeng-scene-audit.mjs demand --out FILE
//   node research/v09/ankeng-scene-audit.mjs baseline --out FILE [--variant neutral|no-path-conflicts|zipper|following]
//   node research/v09/ankeng-scene-audit.mjs synthetic --engine cpp|sumo --case CASE --out FILE
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { ANKENG_STATIONS, ankengModel, ankengScenarios, loadAnkengDay, runWindowJs } from "../../parity/ankeng-run-cpp.mjs";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { createSimVdObserver } from "../sim-vd.mjs";
import { station } from "../vd-conditional-trial.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
export const ANKENG_DAY = "ankeng-2025-04-14";
export const WARMUP_MINUTES = 4;
const STEP_S = 0.1;
const TICKS_PER_MINUTE = 600;

const round = (value, digits = 3) => (Number.isFinite(value) ? Number(value.toFixed(digits)) : value);
const sum = values => values.reduce((total, v) => total + v, 0);

/** The data gate: only the registered calibration day, only through loadAnkengDay. */
export async function loadDay(id = ANKENG_DAY, { root = ROOT, load } = {}) {
  if (id !== ANKENG_DAY) throw new Error(`T6b: only ${ANKENG_DAY} may be loaded, got ${id}`);
  return loadAnkengDay(id, { root, purpose: "fit", ...(load ? { load } : {}) });
}

// ---- geometry --------------------------------------------------------------------------------------------------------------------------
const xyLength = points => points.slice(1).reduce((total, p, i) => total + Math.hypot(p[0] - points[i][0], p[1] - points[i][1]), 0);

/** Along-lane station (m) where a detector line crosses a lane centerline (xy), or null. */
export function crossingStation(centerline, line) {
  const [[x0, y0], [x1, y1]] = line;
  const lx = x1 - x0, ly = y1 - y0;
  let walked = 0;
  for (let i = 1; i < centerline.length; i++) {
    const [ax, ay] = centerline[i - 1];
    const [bx, by] = centerline[i];
    const dx = bx - ax, dy = by - ay;
    const det = dx * ly - dy * lx;
    const span = Math.hypot(dx, dy);
    if (Math.abs(det) > 1e-10) {
      const rx = x0 - ax, ry = y0 - ay;
      const along = (rx * ly - ry * lx) / det;
      const across = (rx * dy - ry * dx) / det;
      if (along >= -1e-9 && along <= 1 + 1e-9 && across >= -1e-9 && across <= 1 + 1e-9) return walked + along * span;
    }
    walked += span;
  }
  return null;
}

export function describeGeometry(model, scenario) {
  const { map } = scenario;
  const lanes = map.lanes.map(lane => ({ id: lane.id, length_m: round(xyLength(lane.centerline_m), 1), road_class: lane.road_class,
    width_m: lane.width_m, speed_limit_mps: lane.speed_limit_mps ?? null, allowed_types: lane.allowed_types, successors: lane.successors,
    points: lane.centerline_m.length }));
  const byId = new Map(map.lanes.map(lane => [lane.id, lane]));
  const detectors = model.detectorBindings.map(binding => ({ id: binding.id, lanes: binding.lanes.map(l => ({
    id: l.id, lane_id: l.lane_id, station_m: round(crossingStation(byId.get(l.lane_id).centerline_m, l.line_m), 1) })) }));
  const g = model.geometry;
  return {
    lane_count: lanes.length, lanes, detectors,
    merge_zones: map.merge_zones, path_conflicts: map.path_conflicts ?? [], destination_groups: map.destination_groups ?? [],
    lane_change_zones: map.lane_change_zones ?? [],
    axis: { inlet_along_m: round(g.inlet.along_m, 1), outlet_along_m: round(g.outlet.along_m, 1), upstream_along_m: round(g.upstream.along_m, 1),
      ramp_join_along_m: round(g.ramp_join.along_m, 1), lane_drop_along_m: round(g.lane_drop.along_m, 1),
      axis_distance_inlet_to_outlet_m: round(g.axis_distance_m, 1), upstream_to_outlet_m: round(g.upstream.source_to_outlet_axis_distance_m, 1),
      tunnel_entrance_chainage_m: g.tunnel_entrance_chainage_m, modeled_taper_m: g.modeled_taper_m, modeled_lane_width_m: g.modeled_lane_width_m,
      detector_offsets_m: { inlet: round(g.inlet.offset_m, 2), outlet: round(g.outlet.offset_m, 2), upstream: round(g.upstream.offset_m, 2) } },
    ramps: g.ramps,
    manifest: { step_ns: scenario.manifest.step_ns, closed_loop: scenario.manifest.closed_loop,
      generation: { window: scenario.manifest.generation.window, min_cruise_mps: scenario.manifest.generation.min_cruise_mps,
        merge_mode: scenario.manifest.generation.merge_mode, vehicle_classes: scenario.manifest.generation.vehicle_classes,
        entry_front_s_m: scenario.manifest.generation.entry_front_s_m } },
  };
}

export function inventorySummary(inventory) {
  const wanted = ["VD-N3-S-31.470-N-LOOP", "VD-N3-S-32.190-M-LOOP", "VD-N3-S-32.990-M-LOOP", "VD-N3-S-31-I-WS-21-安坑", "VD-N3-S-31-I-ES-22-安坑"];
  return wanted.map(id => { const row = inventory.find(item => item.id === id);
    return row ? { id, link_id: row.link_id, lane_count: row.lane_count, road_direction: row.road_direction, lat: row.position_lat, lon: row.position_lon,
      other_keys: Object.keys(row).filter(k => !["id", "link_id", "lane_count", "road_direction", "position_lat", "position_lon"].includes(k)) } : { id, missing: true }; });
}

// ---- demand ----------------------------------------------------------------------------------------------------------------------------
const laneRows = (bin, detectorId) => bin.detectors.find(d => d.id === detectorId)?.lanes ?? [];

/** Aggregates of the field window and of the scenario arrivals. Never returns minute rows. */
export function describeDemand(field, scenario) {
  const { start_minute_index: start, minutes } = scenario.manifest.generation.window;
  const bins = field.bins.slice(start, start + minutes);
  const scored = bins.slice(WARMUP_MINUTES);
  const inletIds = ["mainline-inlet", "ramp-ws", "ramp-es"];
  const stationIds = ["mainline-inlet", "ramp-ws", "ramp-es", "merge-section", "downstream"];
  const perStation = Object.fromEntries(stationIds.map(id => {
    const laneIds = [...new Set(bins.flatMap(bin => laneRows(bin, id).map(l => l.id)))].sort();
    const lanes = Object.fromEntries(laneIds.map(laneId => {
      const volume = list => sum(list.map(bin => laneRows(bin, id).find(l => l.id === laneId)?.volume ?? 0));
      const nulls = list => list.filter(bin => (laneRows(bin, id).find(l => l.id === laneId)?.volume ?? null) === null).length;
      const speedWeighted = list => { let v = 0, s = 0; for (const bin of list) { const l = laneRows(bin, id).find(x => x.id === laneId); if (l && l.volume > 0 && Number.isFinite(l.speed_kph)) { v += l.volume; s += l.volume * l.speed_kph; } } return v ? s / v : null; };
      return [laneId, { all_minutes_volume: volume(bins), scored_minutes_volume: volume(scored), scored_null_minutes: nulls(scored), scored_mean_speed_kph: round(speedWeighted(scored), 1) }];
    }));
    const stationSum = list => sum(list.map(bin => station(laneRows(bin, id)).volume ?? 0));
    const pairedMinutes = scored.filter(bin => station(laneRows(bin, id)).volume !== null).length;
    return [id, { lanes, all_minutes_volume: stationSum(bins), scored_minutes_volume: stationSum(scored), scored_paired_minutes: pairedMinutes }];
  }));
  const arrivals = scenario.arrivals;
  const key = row => `${row.vd_origin.detector_id}/${row.start_lane_id}`;
  const byEntry = {};
  for (const row of arrivals) {
    const k = key(row);
    byEntry[k] ??= { requests: 0, by_class: {}, request_minutes: new Set(), desired_mps_sum: 0, entry_speed_mps_sum: 0, fallback_speed: 0 };
    const e = byEntry[k];
    e.requests++; e.by_class[row.vd_origin.vehicle_class] = (e.by_class[row.vd_origin.vehicle_class] ?? 0) + 1;
    e.desired_mps_sum += row.desired_mps; e.entry_speed_mps_sum += row.entry_speed_mps; e.fallback_speed += row.vd_origin.fallback_desired_speed ? 1 : 0;
    e.request_minutes.add(row.vd_origin.minute_index);
  }
  const entries = Object.fromEntries(Object.entries(byEntry).map(([k, e]) => [k, { requests: e.requests, by_class: e.by_class, minutes_with_requests: e.request_minutes.size,
    mean_desired_mps: round(e.desired_mps_sum / e.requests, 2), mean_entry_speed_mps: round(e.entry_speed_mps_sum / e.requests, 2), fallback_speed_requests: e.fallback_speed }]));
  const byClass = {};
  for (const row of arrivals) byClass[row.vd_origin.vehicle_class] = (byClass[row.vd_origin.vehicle_class] ?? 0) + 1;
  const byType = {};
  for (const row of arrivals) byType[row.type] = (byType[row.type] ?? 0) + 1;
  const arrivalsAfterWarmup = arrivals.filter(row => row.tick >= WARMUP_MINUTES * TICKS_PER_MINUTE).length;
  const inletScored = sum(inletIds.map(id => perStation[id].scored_minutes_volume));
  const inletAll = sum(inletIds.map(id => perStation[id].all_minutes_volume));
  return { window: { start_minute_index: start, minutes, scored_minutes: scored.length }, requests: arrivals.length, requests_after_warmup: arrivalsAfterWarmup,
    requests_by_class: byClass, requests_by_type: byType, entries, field_stations: perStation,
    conservation: { inlet_sum_all_minutes: inletAll, inlet_sum_scored_minutes: inletScored, merge_section_scored: perStation["merge-section"].scored_minutes_volume,
      downstream_scored: perStation.downstream.scored_minutes_volume, merge_section_all: perStation["merge-section"].all_minutes_volume,
      downstream_all: perStation.downstream.all_minutes_volume,
      inlet_over_downstream_scored: round(inletScored / perStation.downstream.scored_minutes_volume, 4),
      inlet_over_merge_scored: round(inletScored / perStation["merge-section"].scored_minutes_volume, 4),
      merge_over_downstream_scored: round(perStation["merge-section"].scored_minutes_volume / perStation.downstream.scored_minutes_volume, 4),
      field_downstream_rate_vph: round(perStation.downstream.scored_minutes_volume / scored.length * 60, 0),
      field_merge_rate_vph: round(perStation["merge-section"].scored_minutes_volume / scored.length * 60, 0),
      demand_rate_vph_all_minutes: round(arrivals.length / minutes * 60, 0) } };
}

// ---- engine runs -----------------------------------------------------------------------------------------------------------------------
/** A detector binding across lane `laneId` at along-lane station `s` (a 2.8 m line perpendicular to the centerline). Throws if the lane is shorter. */
export function bindingAt(map, laneId, s, id) {
  const lane = map.lanes.find(row => row.id === laneId);
  let walked = 0;
  for (let i = 1; i < lane.centerline_m.length; i++) {
    const [ax, ay, az] = lane.centerline_m[i - 1];
    const [bx, by, bz] = lane.centerline_m[i];
    const span = Math.hypot(bx - ax, by - ay);
    if (s <= walked + span && span > 0) {
      const f = (s - walked) / span;
      const x = ax + (bx - ax) * f, y = ay + (by - ay) * f, z = az + (bz - az) * f;
      const dx = (bx - ax) / span, dy = (by - ay) / span;
      return { id, lane_id: laneId, line_m: [-1.4, 1.4].map(w => [x - dy * w, y + dx * w, z]), direction_xy: [dx, dy] };
    }
    walked += span;
  }
  throw new Error(`station ${s} is beyond lane ${laneId}`);
}

/** Extra single-lane detectors along the corridor: one per entry in `spec` = [id, laneId, station_m]. */
export function probeBindings(map, spec) {
  return spec.map(([id, laneId, s]) => ({ id, lanes: [bindingAt(map, laneId, s, "0")] }));
}

export const PROBES = [
  ["p-ws-exit", "ankeng-ramp-ws-0", 330], ["p-es0-exit", "ankeng-ramp-es-0", 520], ["p-es1-exit", "ankeng-ramp-es-1", 520],
  ["p-conn0-exit", "ankeng-ramp-connector-0", 300], ["p-conn1-exit", "ankeng-ramp-connector-1", 300],
  ["p-aux-mid", "ankeng-before-3", 200], ["p-aux-end", "ankeng-before-3", 405],
  ["p-main0-mid", "ankeng-before-0", 400], ["p-main1-mid", "ankeng-before-1", 400], ["p-main2-mid", "ankeng-before-2", 400],
  ["p-drop0-exit", "ankeng-after-drop-0", 60], ["p-drop1-exit", "ankeng-after-drop-1", 60], ["p-drop2-exit", "ankeng-after-drop-2", 60],
  ["p-tunnel0-in", "ankeng-tunnel-0", 30], ["p-tunnel1-in", "ankeng-tunnel-1", 30], ["p-tunnel2-in", "ankeng-tunnel-2", 30],
];

/** Pure. The scenario with a diagnostic change of the map (never a model change). */
export function diagnosticVariant(scenario, variant) {
  if (variant === "neutral") return scenario;
  if (variant.includes("+")) return variant.split("+").reduce((current, part) => diagnosticVariant(current, part), scenario);
  const map = scenario.map;
  if (variant === "no-path-conflicts") return { ...scenario, map: { ...map, path_conflicts: [] } };
  if (variant === "zipper" || variant === "following") {
    const mode = variant === "zipper" ? "predictive_zipper" : "approach_following";
    return { ...scenario, map: { ...map, merge_zones: map.merge_zones.map(z => (z.target_lane_id === "ankeng-after-drop-2" ? { ...z, mode } : z)) } };
  }
  if (variant === "no-merge-zones") return { ...scenario, map: { ...map, merge_zones: [] } };
  throw new Error(`unknown variant ${variant}`);
}

function streamCore(cli, folder, onRecord) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(cli, [folder], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "", failure = null;
    child.stderr.on("data", chunk => { stderr += chunk; });
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", line => {
      if (failure) return;
      try { onRecord(JSON.parse(line)); } catch (error) { failure = error; child.kill("SIGKILL"); }
    });
    child.on("error", rejectRun);
    child.on("close", code => { if (failure) rejectRun(failure); else if (code !== 0) rejectRun(new Error(`core exited ${code}: ${stderr.slice(-300)}`)); else resolveRun(); });
  });
}

const laneOfEntry = row => `${row.vd_origin?.detector_id ?? "entry"}/${row.start_lane_id}`;

/** Runs a scenario on the C++ core and collects corridor aggregates: station and probe counts, entry queues, per-lane occupancy and speeds. */
export async function instrumentedCppRun(scenario, model, { cli = process.env.JUNCTION_CORE_CLI, sampleEvery = 10, probes = PROBES, keepDir } = {}) {
  if (!cli) throw new Error("set JUNCTION_CORE_CLI");
  const bindings = [...model.detectorBindings, ...probeBindings(scenario.map, probes)];
  const observer = createSimVdObserver(scenario, bindings);
  const dir = mkdtempSync(join(keepDir ?? tmpdir(), "t6b-"));
  const folder = join(dir, "pkg");
  const minutes = scenario.manifest.duration_ticks / TICKS_PER_MINUTE;
  const arrivalsByEntry = new Map();
  for (const row of scenario.arrivals) {
    const key = laneOfEntry(row);
    if (!arrivalsByEntry.has(key)) arrivalsByEntry.set(key, new Array(minutes).fill(0));
    arrivalsByEntry.get(key)[Math.min(minutes - 1, Math.floor(row.tick / TICKS_PER_MINUTE))]++;
  }
  const entryOf = new Map(scenario.arrivals.map(row => [row.id, laneOfEntry(row)]));
  const admitted = new Map([...arrivalsByEntry.keys()].map(key => [key, new Array(minutes).fill(0)]));
  const seen = new Set();
  const laneStats = new Map(); // lane -> per-minute { n, speed, stopped, minStoppedS, samples }
  const stat = (lane, minute) => {
    if (!laneStats.has(lane)) laneStats.set(lane, Array.from({ length: minutes }, () => ({ vehicles: 0, speed: 0, stopped: 0, minStoppedS: Infinity, samples: 0 })));
    return laneStats.get(lane)[minute];
  };
  let last = null;
  try {
    await writeCorridorPackage(scenario, folder);
    await streamCore(cli, folder, record => {
      if (record.type !== "frame") return;
      const { observation } = record;
      observer.step(observation);
      const minute = Math.min(minutes - 1, Math.floor(observation.tick / TICKS_PER_MINUTE));
      const sample = observation.tick % sampleEvery === 0;
      const touched = new Set();
      for (const agent of observation.agents) {
        if (!seen.has(agent.id)) { seen.add(agent.id); const key = entryOf.get(agent.id); if (key) admitted.get(key)[minute]++; }
        if (!sample || !agent.lane_id) continue;
        const speed = Math.hypot(...agent.velocity_mps.slice(0, 2));
        const st = stat(agent.lane_id, minute);
        st.vehicles++; st.speed += speed; if (speed < 2) { st.stopped++; st.minStoppedS = Math.min(st.minStoppedS, agent.s_m); }
        touched.add(agent.lane_id);
      }
      if (sample) for (const lane of new Set([...laneStats.keys(), ...touched])) stat(lane, minute).samples++;
      last = { done: record.done, tick: observation.tick, pending: observation.pending, agents: observation.agents.length };
    });
    if (!last?.done) throw new Error("core stream ended before a done frame");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return { observer, last, arrivalsByEntry, admitted, laneStats, minutes, totalAdmitted: seen.size };
}

/** Pure. Aggregates of an instrumented run: per-station and probe sums over the scored minutes, entry queues, lane summaries. */
export function summariseInstrumented(run, scenario) {
  const bins = run.observer.result();
  const scored = bins.slice(WARMUP_MINUTES);
  const detectorSum = id => sum(scored.map(bin => { const d = bin.detectors.find(x => x.id === id); return d ? sum(d.lanes.map(l => l.volume ?? 0)) : 0; }));
  const detectorSpeed = id => { let v = 0, s = 0; for (const bin of scored) { const d = bin.detectors.find(x => x.id === id); for (const l of d?.lanes ?? []) if (l.volume > 0 && l.speed_kph !== null) { v += l.volume; s += l.volume * l.speed_kph; } } return v ? round(s / v, 1) : null; };
  const stations = {};
  for (const binding of [...ANKENG_STATIONS, ...PROBES.map(p => p[0])]) {
    const lanes = bins[0].detectors.find(d => d.id === binding).lanes.map(l => l.id);
    stations[binding] = { scored_volume: detectorSum(binding), rate_vph: round(detectorSum(binding) / scored.length * 60, 0), mean_speed_kph: detectorSpeed(binding),
      lanes: lanes.length > 1 ? Object.fromEntries(lanes.map(laneId => [laneId, sum(scored.map(bin => bin.detectors.find(d => d.id === binding).lanes.find(l => l.id === laneId).volume ?? 0))])) : undefined };
  }
  const marks = [4, 10, 20, 30, 40, 50];
  const entries = {};
  for (const [key, perMinute] of run.arrivalsByEntry) {
    const adm = run.admitted.get(key);
    let cumReq = 0, cumAdm = 0;
    const queue = perMinute.map((n, m) => { cumReq += n; cumAdm += adm[m]; return cumReq - cumAdm; });
    entries[key] = { requests: cumReq, admitted: cumAdm, unadmitted_at_end: cumReq - cumAdm,
      admitted_scored_minutes: sum(adm.slice(WARMUP_MINUTES)), requests_scored_minutes: sum(perMinute.slice(WARMUP_MINUTES)),
      queue_at_minute_end: Object.fromEntries(marks.filter(m => m < queue.length).map(m => [m, queue[m]])), max_queue: Math.max(...queue) };
  }
  const lanes = {};
  for (const [lane, perMinute] of run.laneStats) {
    const block = (from, to) => { let v = 0, sp = 0, st = 0, samples = 0, minS = Infinity;
      for (const row of perMinute.slice(from, to)) { v += row.vehicles; sp += row.speed; st += row.stopped; samples += row.samples; minS = Math.min(minS, row.minStoppedS); }
      return { mean_vehicles: samples ? round(v / samples, 1) : 0, mean_speed_mps: v ? round(sp / v, 1) : null, mean_stopped: samples ? round(st / samples, 1) : 0, upstream_most_stopped_s_m: Number.isFinite(minS) ? round(minS, 0) : null }; };
    lanes[lane] = { warmup_to_end: block(WARMUP_MINUTES, run.minutes), by_ten_minutes: Object.fromEntries([[4, 14], [14, 24], [24, 34], [34, 44], [44, 51]].map(([a, b]) => [`${a}-${b}`, block(a, b)])) };
  }
  const pending = Object.values(run.last.pending ?? {}).reduce((total, n) => total + n, 0);
  return { requests: scenario.arrivals.length, admitted_total: run.totalAdmitted, pending_at_end: pending, on_road_at_end: run.last.agents,
    scored_minutes: scored.length, stations, entries, lanes };
}

// ---- synthetic capacity test (no field data) --------------------------------------------------------------------------------------------
export const SYNTHETIC = Object.freeze({ desired_mps: 25, entry_speed_mps: 22, step_minutes: 3, measured_minutes_per_step: 2, entry_front_s_m: 16.5 });
const MAINLINE = ["ankeng-before-0", "ankeng-before-1", "ankeng-before-2"];
const SOURCE = { "ankeng-ramp-ws-0": "ramp-ws", "ankeng-ramp-es-0": "ramp-es", "ankeng-ramp-es-1": "ramp-es" };
const sourceOf = lane => SOURCE[lane] ?? "mainline-inlet";
const endOf = lane => (lane.startsWith("ankeng-ramp") ? "ankeng-tunnel-2" : `ankeng-tunnel-${lane.at(-1)}`);

/** Pure. The synthetic cases: { entries: [lane...], levels: [veh/h per level for the whole case or per lane], shares } */
export function syntheticCase(name, baseArrivals = []) {
  const single = lane => ({ lanes: [lane], levels: [600, 900, 1200, 1500, 1800, 2100, 2400], share: { [lane]: 1 }, perLane: true });
  const cases = {
    "entry-before-0": single("ankeng-before-0"), "entry-before-1": single("ankeng-before-1"), "entry-before-2": single("ankeng-before-2"),
    "entry-ws": single("ankeng-ramp-ws-0"), "entry-es-0": single("ankeng-ramp-es-0"), "entry-es-1": single("ankeng-ramp-es-1"),
    tunnel: { lanes: ["ankeng-after-drop-0", "ankeng-after-drop-1", "ankeng-after-drop-2"], levels: [600, 900, 1200, 1500, 1800, 2100, 2400],
      share: Object.fromEntries(["ankeng-after-drop-0", "ankeng-after-drop-1", "ankeng-after-drop-2"].map(l => [l, 1])), perLane: true },
  };
  const six = [...MAINLINE, "ankeng-ramp-ws-0", "ankeng-ramp-es-0", "ankeng-ramp-es-1"];
  const totals = [2000, 2500, 3000, 3500, 4000, 4500, 5000, 5500, 6000, 6500];
  cases["full-uniform"] = { lanes: six, levels: totals, share: Object.fromEntries(six.map(l => [l, 1 / 6])), perLane: false };
  const counts = Object.fromEntries(six.map(l => [l, baseArrivals.filter(a => a.start_lane_id === l).length]));
  const all = sum(Object.values(counts));
  cases["full-field-share"] = { lanes: six, levels: totals, share: Object.fromEntries(six.map(l => [l, all ? counts[l] / all : 1 / 6])), perLane: false };
  const balanced = { "ankeng-before-0": 1 / 3, "ankeng-before-1": 1 / 3, "ankeng-before-2": 1 / 6, "ankeng-ramp-ws-0": 1 / 18, "ankeng-ramp-es-0": 1 / 18, "ankeng-ramp-es-1": 1 / 18 };
  cases["full-balanced"] = { lanes: six, levels: totals, share: balanced, perLane: false };
  if (!cases[name]) throw new Error(`unknown synthetic case ${name}`);
  return cases[name];
}

/** Pure. Steady-rate arrivals per lane and level: deterministic equal spacing, cars only. Returns { arrivals, minutes, levelStartsMin }. */
export function syntheticArrivals(spec, { stepMinutes = SYNTHETIC.step_minutes, desired = SYNTHETIC.desired_mps, entry = SYNTHETIC.entry_speed_mps } = {}) {
  const arrivals = [];
  const minutes = spec.levels.length * stepMinutes;
  for (const lane of spec.lanes) {
    let n = 0;
    spec.levels.forEach((level, index) => {
      const rate = spec.perLane ? level : level * spec.share[lane]; // veh/h on this lane
      if (rate <= 0) return;
      const headway = 3600 / rate; // s
      const from = index * stepMinutes * 60;
      const to = from + stepMinutes * 60;
      for (let t = from + headway / 2; t < to; t += headway) {
        const tick = Math.max(1, Math.round(t / STEP_S));
        if (tick >= minutes * TICKS_PER_MINUTE) break;
        arrivals.push({ id: `syn:${lane}:${n++}`, tick, type: "car", start_lane_id: lane, end_lane_id: endOf(lane), desired_mps: desired,
          entry_speed_mps: entry, entry_front_s_m: SYNTHETIC.entry_front_s_m, destination_group_id: "ankeng-southbound-exit",
          vd_origin: { detector_id: sourceOf(lane), lane_id: "0", minute_index: Math.floor(tick / TICKS_PER_MINUTE), label_utc: "synthetic", vehicle_class: "S",
            class_ordinal: n, speed_kph: null, car_proxy: false, fallback_desired_speed: false } });
      }
    });
  }
  arrivals.sort((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : Number(a.id > b.id)));
  return { arrivals, minutes };
}

/** Pure. A scenario that keeps the audited scene's map and manifest and replaces the demand with the synthetic one. */
export function syntheticScenario(base, name, speeds = {}) {
  const spec = syntheticCase(name, base.arrivals);
  const { arrivals, minutes } = syntheticArrivals(spec, speeds);
  const generation = { ...base.manifest.generation, window: { start_minute_index: 0, minutes, first_label_utc: base.manifest.generation.window.first_label_utc } };
  return { spec, scenario: { map: base.map, arrivals, manifest: { ...base.manifest, scenario_id: `t6b-synthetic-${name}`, duration_ticks: minutes * TICKS_PER_MINUTE, generation } } };
}

/** Pure. Per-level throughput from per-minute series (arrays indexed by minute): the mean over the last `measured` minutes of each step. */
export function levelRates(perMinute, levels, { stepMinutes = SYNTHETIC.step_minutes, measured = SYNTHETIC.measured_minutes_per_step } = {}) {
  return levels.map((level, index) => {
    const from = (index + 1) * stepMinutes - measured;
    const slice = perMinute.slice(from, (index + 1) * stepMinutes);
    return { level, rate_vph: round(sum(slice) / slice.length * 60, 0) };
  });
}

/** Pure. Sustained maximum: the maximum level rate, and the mean of the rates from the first level whose rate is within 5% of the maximum onward. */
export function sustainedMax(rows) {
  const max = Math.max(...rows.map(r => r.rate_vph));
  const plateau = rows.filter(r => r.rate_vph >= 0.95 * max);
  return { max_rate_vph: max, plateau_mean_vph: round(sum(plateau.map(r => r.rate_vph)) / plateau.length, 0), plateau_levels: plateau.length };
}

export async function syntheticCppRun(base, model, name, opts = {}) {
  const { spec, scenario } = syntheticScenario(base, name, opts.speeds);
  const run = await instrumentedCppRun(scenario, model, opts);
  const bins = run.observer.result();
  const series = id => bins.map(bin => sum(bin.detectors.find(d => d.id === id).lanes.map(l => l.volume ?? 0)));
  const laneSeries = (id, laneId) => bins.map(bin => bin.detectors.find(d => d.id === id).lanes.find(l => l.id === laneId).volume ?? 0);
  const levels = spec.levels;
  const demandLevel = level => spec.lanes.reduce((total, lane) => total + (spec.perLane ? level : level * spec.share[lane]), 0);
  const rows = (perMinute, key) => levelRates(perMinute, levels).map(r => ({ ...r, ...(key ? {} : {}) }));
  const downstream = rows(series("downstream"));
  const admittedAll = new Array(run.minutes).fill(0);
  for (const perMinute of run.admitted.values()) perMinute.forEach((n, m) => { admittedAll[m] += n; });
  const admittedByLane = Object.fromEntries([...run.admitted].map(([key, perMinute]) => [key, levelRates(perMinute, levels)]));
  return { case: name, engine: "cpp", spec: { lanes: spec.lanes, levels, per_lane: spec.perLane, share: spec.share, total_demand_per_level_vph: levels.map(demandLevel) },
    downstream_by_level: downstream, downstream_sustained: sustainedMax(downstream),
    merge_section_by_level: levelRates(series("merge-section"), levels),
    downstream_lane_by_level: Object.fromEntries([0, 1, 2].map(k => [`tunnel-${k}`, levelRates(laneSeries("downstream", String(k)), levels)])),
    merge_section_lane_by_level: Object.fromEntries([0, 1, 2, 3].map(k => [`before-${k}`, levelRates(laneSeries("merge-section", String(k)), levels)])),
    admitted_by_level: levelRates(admittedAll, levels), admitted_sustained: sustainedMax(levelRates(admittedAll, levels)), admitted_by_entry: admittedByLane,
    requests: scenario.arrivals.length, admitted_total: run.totalAdmitted, pending_at_end: Object.values(run.last.pending ?? {}).reduce((t, n) => t + n, 0),
    on_road_at_end: run.last.agents, downstream_per_minute: series("downstream"), merge_section_per_minute: series("merge-section") };
}

function runProcess(command, args, { cwd = ROOT } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-3000); });
    child.on("error", rejectRun);
    child.on("close", code => (code === 0 ? resolveRun() : rejectRun(new Error(`${command} exited ${code}: ${stderr.trim().split("\n").slice(-3).join(" | ")}`))));
  });
}

/** One synthetic case on SUMO (research/ankeng-sumo.py as a black box, no warm-up skipped so every minute is reported). */
export async function syntheticSumoRun(base, name, { seed = 42, speeds } = {}) {
  const { spec, scenario } = syntheticScenario(base, name, speeds);
  const work = mkdtempSync(join(tmpdir(), "t6b-sumo-"));
  try {
    const pkg = join(work, "pkg");
    await writeCorridorPackage(scenario, pkg);
    await runProcess("python", [join(ROOT, "research/ankeng-sumo.py"), pkg, join(work, "out"), "--seed", String(seed), "--warmup-minutes", "0"]);
    const report = JSON.parse(readFileSync(join(work, "out", "report.json"), "utf8"));
    const perStation = id => { const byMinute = new Map(); for (const row of report.series) if (row.detector_id === id) byMinute.set(row.minute_index, row.simulated.volume); return Array.from({ length: scenario.manifest.duration_ticks / TICKS_PER_MINUTE }, (_, m) => byMinute.get(m) ?? 0); };
    const levels = spec.levels;
    const downstream = levelRates(perStation("downstream"), levels);
    const a = report.accounting;
    return { case: name, engine: "sumo", sumo_version: report.sumo_version, seed, spec: { lanes: spec.lanes, levels, per_lane: spec.perLane, share: spec.share },
      downstream_by_level: downstream, downstream_sustained: sustainedMax(downstream), merge_section_by_level: levelRates(perStation("merge-section"), levels),
      accounting: { requests: a.requests, inserted: a.inserted, completed: a.completed, queued_at_end: a.queued_at_end, on_road_at_end: a.on_road_at_end,
        teleports: a.teleports, collisions: a.collisions, emergency_stops: a.emergency_stops, by_entry_lane: a.by_entry_lane },
      downstream_per_minute: perStation("downstream"), merge_section_per_minute: perStation("merge-section") };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The audited scene itself on SUMO (research/ankeng-sumo.py, T14b reference: default Krauss, zipper seams). Station sums over the scored minutes and the accounting. */
export async function sumoBaselineRun(scenario, { seed = 42 } = {}) {
  const work = mkdtempSync(join(tmpdir(), "t6b-sumo-base-"));
  try {
    const pkg = join(work, "pkg");
    await writeCorridorPackage(scenario, pkg);
    await runProcess("python", [join(ROOT, "research/ankeng-sumo.py"), pkg, join(work, "out"), "--seed", String(seed), "--warmup-minutes", String(WARMUP_MINUTES)]);
    const report = JSON.parse(readFileSync(join(work, "out", "report.json"), "utf8"));
    const sums = Object.fromEntries(ANKENG_STATIONS.map(id => [id, sum(report.series.filter(r => r.detector_id === id).map(r => r.simulated.volume))]));
    const a = report.accounting;
    return { engine: "sumo", sumo_version: report.sumo_version, seed, scored_minutes: report.series.length / ANKENG_STATIONS.length, station_scored_volume: sums,
      accounting: { requests: a.requests, inserted: a.inserted, completed: a.completed, queued_at_end: a.queued_at_end, on_road_at_end: a.on_road_at_end, teleports: a.teleports,
        collisions: a.collisions, emergency_stops: a.emergency_stops, by_source: a.by_source, by_entry_lane: a.by_entry_lane } };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Pure. The structural upper bound of the fixed-lane scene: each tunnel lane carries at most its single-lane capacity `capVph` (veh/h) over the scored minutes,
 * and a lane cannot carry more than the scene demands on it. `laneDemand` = { tunnel-0, tunnel-1, tunnel-2 } scored-minute request counts
 * (the funnel lane 2 receives the mainline lane 2 and all ramp requests), `minutes` the scored minutes.
 */
export function fixedLaneBound(laneDemand, capVph, minutes) {
  const cap = capVph * minutes / 60;
  const lanes = Object.fromEntries(Object.entries(laneDemand).map(([lane, demand]) => [lane, round(Math.min(demand, cap), 0)]));
  return { cap_vph: capVph, lane_capacity_over_window: round(cap, 0), lanes, total: sum(Object.values(lanes)) };
}

// ---- cli -------------------------------------------------------------------------------------------------------------------------------
const flag = (argv, name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
const write = (path, value) => { if (!path) throw new Error("--out FILE is required"); mkdirSync(dirname(resolve(path)), { recursive: true }); writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`); };

async function sceneOfDay(argv) {
  const day = await loadDay(ANKENG_DAY, { root: resolve(flag(argv, "--root", ROOT)) });
  const model = await ankengModel(day.inventory, { root: resolve(flag(argv, "--root", ROOT)) });
  const scenarios = ankengScenarios(model, day.field, { behaviourLegacy: "pre-g27" });
  return { day, model, scenarios };
}

async function main(argv) {
  const [command] = argv;
  if (command === "geometry") {
    const { day, model, scenarios } = await sceneOfDay(argv);
    write(flag(argv, "--out"), { schema: "v09-ankeng-scene-audit-geometry-1", day: ANKENG_DAY, windows: scenarios.length, inventory: inventorySummary(day.inventory),
      scene: describeGeometry(model, scenarios[0]) });
    return 0;
  }
  if (command === "demand") {
    const { day, scenarios } = await sceneOfDay(argv);
    write(flag(argv, "--out"), { schema: "v09-ankeng-scene-audit-demand-1", day: ANKENG_DAY, windows: scenarios.length, demand: describeDemand(day.field, scenarios[0]) });
    return 0;
  }
  if (command === "baseline") {
    const { day, model, scenarios } = await sceneOfDay(argv);
    const variant = flag(argv, "--variant", "neutral");
    const scenario = diagnosticVariant(scenarios[0], variant);
    const run = await instrumentedCppRun(scenario, model);
    write(flag(argv, "--out"), { schema: "v09-ankeng-scene-audit-baseline-1", day: ANKENG_DAY, engine: "cpp", variant, behaviour_legacy: "pre-g27",
      ...summariseInstrumented(run, scenario) });
    return 0;
  }
  if (command === "synthetic") {
    const { model, scenarios } = await sceneOfDay(argv);
    const name = flag(argv, "--case");
    const engine = flag(argv, "--engine");
    const cases = name.split(",");
    const results = [];
    for (const one of cases) {
      const speeds = { desired: Number(flag(argv, "--desired", SYNTHETIC.desired_mps)), entry: Number(flag(argv, "--entry", SYNTHETIC.entry_speed_mps)) };
      results.push(engine === "cpp" ? await syntheticCppRun(scenarios[0], model, one, { speeds }) : await syntheticSumoRun(scenarios[0], one, { speeds }));
      console.error(`${engine} ${one} done`);
    }
    write(flag(argv, "--out"), { schema: "v09-ankeng-scene-audit-synthetic-1", engine, synthetic: { ...SYNTHETIC, desired_mps: Number(flag(argv, "--desired", SYNTHETIC.desired_mps)), entry_speed_mps: Number(flag(argv, "--entry", SYNTHETIC.entry_speed_mps)) }, results });
    return 0;
  }
  if (command === "sumo-baseline") {
    const { scenarios } = await sceneOfDay(argv);
    write(flag(argv, "--out"), { schema: "v09-ankeng-scene-audit-sumo-baseline-1", day: ANKENG_DAY, ...(await sumoBaselineRun(scenarios[0], { seed: Number(flag(argv, "--seed", "42")) })) });
    return 0;
  }
  if (command === "bounds") {
    const read = path => JSON.parse(readFileSync(resolve(ROOT, path), "utf8"));
    const demand = read("research/v09/results/ankeng-scene-audit-demand.json").demand;
    const scored = demand.window.scored_minutes;
    // scored-minute requests per tunnel lane (the three inlets' scored volumes by route lane; ramps all go to tunnel lane 2)
    const lanes = demand.field_stations;
    const laneDemand = { "tunnel-0": lanes["mainline-inlet"].lanes["0"].scored_minutes_volume, "tunnel-1": lanes["mainline-inlet"].lanes["1"].scored_minutes_volume,
      "tunnel-2": lanes["mainline-inlet"].lanes["2"].scored_minutes_volume + lanes["ramp-ws"].scored_minutes_volume + lanes["ramp-es"].scored_minutes_volume };
    const fieldLane = { "tunnel-0": lanes.downstream.lanes["0"].scored_minutes_volume, "tunnel-1": lanes.downstream.lanes["1"].scored_minutes_volume, "tunnel-2": lanes.downstream.lanes["2"].scored_minutes_volume };
    const field = sum(Object.values(fieldLane));
    const caps = [1500, 1800, 2200, 2400];
    for (const file of ["research/v09/results/ankeng-scene-audit-synthetic-cpp-14.json", "research/v09/results/ankeng-scene-audit-synthetic-sumo-14.json"]) {
      const row = read(file).results.find(r => r.case === "entry-before-0");
      caps.push(Math.round(row.downstream_sustained.max_rate_vph / 10) * 10);
    }
    write(flag(argv, "--out"), { schema: "v09-ankeng-scene-audit-bounds-1", scored_minutes: scored, field_tunnel_scored: field, field_tunnel_lane_scored: fieldLane,
      scene_lane_demand_scored: laneDemand, lane2_demand_over_field_lane2: round(laneDemand["tunnel-2"] / fieldLane["tunnel-2"], 3),
      bounds: [...new Set(caps)].sort((a, b) => a - b).map(cap => { const b = fixedLaneBound(laneDemand, cap, scored); return { ...b, fraction_of_field: round(b.total / field, 3) }; }),
      cap_sources: { note: "1500, 1800, 2200, 2400 are reference lane capacities (veh/h); the last two entries are the measured single-lane maxima at desired speed 14 m/s: C++ then SUMO" } });
    return 0;
  }
  console.error("usage: see the header of this file");
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
