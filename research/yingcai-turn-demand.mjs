import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { isAlignedFollowerPath } from "./corridor-controls.mjs";
import { createCorridorFootprintAudit } from "./corridor-footprint-audit.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createWgs84EnuProjector } from "./geo-enu.mjs";
import { requireValid } from "./road-map.mjs";
import { selectSite } from "./site-selection.mjs";

const FIXTURES = new URL("./fixtures/place-taichung-yingcai/", import.meta.url);
const SITE = "24.1531015,120.6668511";
const TICKS_PER_SECOND = 10;
const HOUR = 3600 * TICKS_PER_SECOND;
const END = HOUR + 600 * TICKS_PER_SECOND;
const LANE_WIDTH = 3.3;
export const YINGCAI_SIGNAL_PLANS = ["arterial-first", "volume-weighted", "parallel-through"];
const PHASE_ORDER = ["a", "c", "d", "b"];
const SIGNAL_GROUPS = [...PHASE_ORDER, "a-through", "c-through"];
// Each inlet or outlet references its OSM way and the intersection node on that way.
const GROUPS = {
  "a-slow": { inlet: [212405155, 2222553805], outlet: [292749329, 343353882], lanes: 2 },
  "a-fast": { inlet: [271086447, 297717106], outlet: [918046852, 263152657], lanes: 2 },
  "c-fast": { inlet: [988474312, 263152657], outlet: [1050553590, 297717106], lanes: 2 },
  "c-slow": { inlet: [918046854, 343353882], outlet: [292749328, 2222553805], lanes: 2 },
  d: { inlet: [292749347, 2222553805], outlet: [292749347, 2222553805], lanes: 1 },
  b: { inlet: [1126454847, 343353882], outlet: [1126454847, 343353882], lanes: 2 },
};

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const translated = (point, direction, length) => [point[0] + direction[0] * length, point[1] + direction[1] * length, 0];
const direction = (a, b) => [(b[0] - a[0]) / distance(a, b), (b[1] - a[1]) / distance(a, b)];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const left = ([x, y]) => [-y, x];
const sha256 = value => createHash("sha256").update(value).digest("hex");

export async function loadYingcaiInputs() {
  const source = JSON.parse(await readFile(new URL("sources.json", FIXTURES), "utf8"));
  const load = async file => {
    const contents = (await readFile(new URL(file, FIXTURES), "utf8")).replaceAll("\r\n", "\n");
    requireValid(sha256(contents) === source.subsets[file], `Fixture checksum mismatch: ${file}`);
    return JSON.parse(contents);
  };
  const [counts, osm] = await Promise.all([load("turn-counts.json"), load("osm-approaches.json")]);
  return { source, counts, osm };
}

export function readYingcaiPeriod(counts, period) {
  const column = ["am", "pm"].indexOf(period) + 2;
  requireValid(column >= 2 && counts.periods?.[period], "Expected Yingcai period am or pm");
  requireValid(counts.unit === "PCU" && counts.survey_junction === "C01" && counts.date === "2024-06-25" &&
    counts.time_zone === "Asia/Taipei" && JSON.stringify(counts.columns) === '["inlet","outlet","am_pcu","pm_pcu"]',
  "Expected the June 25 C01 PCU tables in survey column order");
  const { window, inlet_totals, outlet_totals, figure_sha256 } = counts.periods[period];
  const expectedWindow = period === "am" ? ["07:45", "08:45"] : ["17:30", "18:30"];
  requireValid(JSON.stringify(window) === JSON.stringify(expectedWindow) && /^[a-f0-9]{64}$/.test(figure_sha256), "Invalid C01 survey window or figure checksum");
  const inlets = Object.fromEntries(Object.keys(GROUPS).map(id => [id, 0]));
  const outlets = { ...inlets };
  const keys = new Set();
  const turns = counts.movements.map(row => {
    const [inlet, outlet, am, pm] = row;
    const id = `${inlet}>${outlet}`;
    requireValid(row.length === 4 && Object.hasOwn(GROUPS, inlet) && Object.hasOwn(GROUPS, outlet) && inlet[0] !== outlet[0] &&
      [am, pm].every(value => Number.isSafeInteger(value) && value > 0), `Invalid C01 movement: ${id}`);
    requireValid(!keys.has(id), `Duplicate C01 movement: ${id}`);
    keys.add(id);
    const pcu = row[column];
    inlets[inlet] += pcu;
    outlets[outlet] += pcu;
    return { id, inlet, outlet, pcu };
  });
  requireValid(turns.length === 22, "Expected the 22 observed C01 movements");
  for (const group of Object.keys(GROUPS)) {
    requireValid(inlets[group] === inlet_totals?.[group] && outlets[group] === outlet_totals?.[group], `C01 survey margin mismatch at ${group}`);
  }
  return { id: period, window, figure_sha256, inlets, outlets, turns, total: turns.reduce((sum, turn) => sum + turn.pcu, 0) };
}

function laneGroups(osm, area) {
  const project = createWgs84EnuProjector(area.origin);
  const ways = new Map(osm.elements.filter(row => row.type === "way").map(row => [row.id, row]));
  const nodes = new Map(osm.elements.filter(row => row.type === "node").map(row => [row.id, row]));
  return Object.fromEntries(Object.entries(GROUPS).map(([id, group]) => {
    const layout = ["inlet", "outlet"].map(side => {
      const [wayId, nodeId] = group[side];
      const way = ways.get(wayId), anchor = nodes.get(nodeId);
      const incoming = side === "inlet", arterial = id.length > 1;
      requireValid(way?.nodes.every(node => nodes.has(node)) && anchor, `Missing approach way ${wayId} or its nodes`);
      requireValid(arterial ? way.tags.oneway === "yes" && way.nodes.at(incoming ? -1 : 0) === nodeId :
        Number(way.tags.lanes) === group.lanes * 2 && (way.nodes[0] === nodeId || way.nodes.at(-1) === nodeId), `Unexpected approach tags or topology for ${wayId}`);
      const junction = project(anchor);
      requireValid(Math.hypot(junction[0], junction[1]) <= 40, "Select a coordinate within 40 m of the Yingcai intersection");
      const sequence = way.nodes[0] === nodeId ? way.nodes : way.nodes.toReversed();
      const outer = sequence.map(node => project(nodes.get(node))).find(point => distance(junction, point) >= 25);
      requireValid(outer, `Approach ${wayId} has no centerline sample beyond 25 m`);
      const away = direction(junction, outer), heading = away.map(value => incoming ? -value : value);
      return Array.from({ length: group.lanes }, (_, index) => {
        const offset = arterial ? (group.lanes / 2 - 0.5 - index) * LANE_WIDTH : (-index - 0.5) * LANE_WIDTH;
        const axis = translated(junction, left(heading), offset);
        const near = translated(axis, away, 13), far = translated(axis, away, 83);
        const lane = { id: `${id}:${side}:${index + 1}`, centerline_m: incoming ? [far, near] : [near, far],
          width_m: LANE_WIDTH, road_class: "town", allowed_types: ["car"], successors: [], source_osm_way_id: wayId };
        return { lane, heading };
      });
    });
    return [id, { inlet: layout[0], outlet: layout[1] }];
  }));
}

function lanePairs(turn, groups) {
  const incoming = groups[turn.inlet].inlet, outgoing = groups[turn.outlet].outlet;
  const a = incoming[0].heading, b = outgoing[0].heading;
  const angle = cross(a, b);
  if (Math.abs(angle) < 0.35) {
    const [fromBand, toBand] = [turn.inlet.split("-")[1], turn.outlet.split("-")[1]];
    if (fromBand === toBand) return incoming.map((row, index) => [row, outgoing[Math.min(index, outgoing.length - 1)]]);
    return fromBand === "fast" ? [[incoming.at(-1), outgoing[0]]] : [[incoming[0], outgoing.at(-1)]];
  }
  const index = angle > 0 ? 0 : -1;
  return [[incoming.at(index), outgoing.at(index)]];
}

function movementPath(incoming, outgoing) {
  const start = incoming.lane.centerline_m.at(-1), end = outgoing.lane.centerline_m[0];
  const length = distance(start, end) / 3;
  const a = translated(start, incoming.heading, length), b = translated(end, outgoing.heading, -length);
  return Array.from({ length: 17 }, (_, i) => {
    if (i === 0) return start;
    if (i === 16) return end;
    const t = i / 16, s = 1 - t;
    return start.map((value, axis) => s ** 3 * value + 3 * s ** 2 * t * a[axis] + 3 * s * t ** 2 * b[axis] + t ** 3 * end[axis]);
  });
}

function pointSegmentDistance(p, a, b) {
  const d = distance(a, b), [x, y] = direction(a, b);
  const along = Math.min(d, Math.max(0, x * (p[0] - a[0]) + y * (p[1] - a[1])));
  return distance(p, translated(a, [x, y], along));
}

function pathsConflict(a, b) {
  if (a.incoming_lane_id === b.incoming_lane_id || a.outgoing_lane_id === b.outgoing_lane_id) return true;
  const spans = path => path.slice(1).map((p, index) => [path[index], p]);
  const right = spans(b.path_m);
  return spans(a.path_m).some(([a0, a1]) => right.some(([b0, b1]) => {
    const da = direction(a0, a1), db = direction(b0, b1);
    // Wider allowance for oblique paths to retain clearance for the test car's corners.
    const clearance = Math.abs(cross(da, db)) > 0.27 ? 4.9 : 2.2;
    const delta = [b0[0] - a0[0], b0[1] - a0[1]];
    const det = cross(da, db);
    if (Math.abs(det) > 1e-9) {
      const onA = cross(delta, db) / det, onB = cross(delta, da) / det;
      if (onA >= 0 && onA <= distance(a0, a1) && onB >= 0 && onB <= distance(b0, b1)) return true;
    }
    return Math.min(pointSegmentDistance(a0, b0, b1), pointSegmentDistance(a1, b0, b1),
      pointSegmentDistance(b0, a0, a1), pointSegmentDistance(b1, a0, a1)) < clearance;
  }));
}

function signalProgram(period, plan) {
  const greenTotal = 156;
  let lengths = [48, 48, 30, 30];
  if (plan === "volume-weighted") {
    const volumes = PHASE_ORDER.map(arm => Object.entries(period.inlets).filter(([id]) => id[0] === arm)
      .reduce((sum, [, pcu]) => sum + pcu, 0));
    const cumulative = volumes.map((_, i) => Math.round(greenTotal * volumes.slice(0, i + 1).reduce((sum, pcu) => sum + pcu, 0) / period.total));
    lengths = cumulative.map((seconds, i) => seconds - (cumulative[i - 1] ?? 0));
  }
  const allFrom = arm => SIGNAL_GROUPS.filter(group => group[0] === arm);
  const phases = plan === "parallel-through" ? [
    { id: "ac-through", groups: ["a-through", "c-through"], green: 54 },
    ...PHASE_ORDER.map((arm, i) => ({ id: arm, groups: allFrom(arm), green: i < 2 ? 18 : 30 })),
  ] : PHASE_ORDER.map((arm, i) => ({ id: arm, groups: allFrom(arm), green: lengths[i] }));
  const yellow = 3, allRed = 3;
  const cycle = phases.reduce((seconds, { green }) => seconds + green + yellow + allRed, 0) * TICKS_PER_SECOND;
  const intervals = [];
  for (let offset = 0; offset <= END; offset += cycle) {
    let start = offset;
    for (const { groups, green } of phases) {
      const greenEnd = start + green * TICKS_PER_SECOND;
      const yellowEnd = greenEnd + yellow * TICKS_PER_SECOND;
      const end = yellowEnd + allRed * TICKS_PER_SECOND;
      for (const group of SIGNAL_GROUPS) {
        const states = groups.includes(group) ? [[start, greenEnd, "green"], [greenEnd, yellowEnd, "yellow"], [yellowEnd, end, "red"]] : [[start, end, "red"]];
        for (const [tick, until, state] of states) {
          const until_tick = Math.min(END + 1, until);
          if (tick < until_tick) intervals.push({ signal_group_id: group, tick, until_tick, state, source: `assumed-${plan}` });
        }
      }
      start = end;
    }
  }
  return { intervals, greenSeconds: Object.fromEntries(phases.map(({ id, green }) => [id, green])), cycleSeconds: cycle / TICKS_PER_SECOND };
}

export function createYingcaiScenario({ counts, osm, source }, periodId, plan, selection = SITE, discharge = "serial") {
  requireValid(YINGCAI_SIGNAL_PLANS.includes(plan), `Unknown Yingcai signal plan: ${plan}`);
  requireValid(discharge === "serial" || discharge === "protected", `Unknown Yingcai discharge policy: ${discharge}`);
  const period = readYingcaiPeriod(counts, periodId);
  const { area } = selectSite(selection, 100);
  const groups = laneGroups(osm, area);
  const lanes = Object.values(groups).flatMap(({ inlet, outlet }) => [...inlet, ...outlet].map(row => row.lane));
  const movements = [], arrivals = [], stop_lines = [];
  const signal_groups = SIGNAL_GROUPS.map(id => ({ id, movement_ids: [], stop_line_ids: [] }));
  const signalById = new Map(signal_groups.map(row => [row.id, row]));
  for (const turn of period.turns) {
    const arm = turn.inlet[0];
    const through = turn.inlet.slice(1) === turn.outlet.slice(1);
    const group = signalById.get(through && ["a", "c"].includes(arm) ? `${arm}-through` : arm);
    const routes = lanePairs(turn, groups).map(([incoming, outgoing]) => {
      const from = incoming.lane, to = outgoing.lane;
      const id = `${from.id}>${to.id}`;
      const lineId = `line-${from.id}`;
      if (!from.successors.length) {
        const center = from.centerline_m.at(-1), normal = left(incoming.heading);
        stop_lines.push({ id: lineId, lane_id: from.id,
          line_m: [translated(center, normal, -LANE_WIDTH / 2), translated(center, normal, LANE_WIDTH / 2)] });
      }
      if (!group.stop_line_ids.includes(lineId)) group.stop_line_ids.push(lineId);
      from.successors.push(to.id);
      const angle = Math.abs(cross(incoming.heading, outgoing.heading));
      const path_m = movementPath(incoming, outgoing);
      const allowFollowers = discharge === "protected" && through && isAlignedFollowerPath(from.centerline_m, path_m, to.centerline_m);
      movements.push({ id, incoming_lane_id: from.id, outgoing_lane_id: to.id, path_m,
        speed_limit_mps: angle > 0.35 ? 7 : 11, conflict_movement_ids: [], ...(allowFollowers && { allow_concurrent_followers: true }) });
      group.movement_ids.push(id);
      return [from.id, to.id];
    });
    for (let i = 0; i < turn.pcu; i++) {
      const [start_lane_id, end_lane_id] = routes[i % routes.length];
      const tick = 1 + Math.floor((i + 0.5) * (HOUR - 1) / turn.pcu);
      arrivals.push({ id: `${turn.id}#${i + 1}`, tick, start_lane_id, end_lane_id,
        type: "car", desired_mps: 11.11, route_lane_ids: [start_lane_id, end_lane_id] });
    }
  }
  for (const [i, movement] of movements.entries()) {
    for (const other of movements.slice(i + 1)) {
      if (pathsConflict(movement, other)) {
        movement.conflict_movement_ids.push(other.id);
        other.conflict_movement_ids.push(movement.id);
      }
    }
  }
  const parallelThrough = new Set(["a-through", "c-through"].flatMap(id => signalById.get(id).movement_ids));
  requireValid(plan !== "parallel-through" || movements.filter(move => parallelThrough.has(move.id))
    .every(move => move.conflict_movement_ids.every(id => !parallelThrough.has(id))), "Parallel Yingcai through paths have a modeled conflict");
  arrivals.sort((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : Number(a.id > b.id)));
  const program = signalProgram(period, plan);
  const coordinate_frame = { axes: "ENU", origin: area.origin };
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: `taichung-yingcai-${periodId}-${plan}${discharge === "protected" ? "-protected" : ""}`, site_id: counts.site_id,
      step_ns: 1_000_000_000 / TICKS_PER_SECOND, duration_ticks: END, coordinate_frame, closed_loop: { model: "lane-following-v1" },
      source: { dataset: "Taichung C01 turning-count survey and OpenStreetMap", recording_id: `${counts.date}-${periodId}` },
      generation: { selection: area, survey_date: counts.date, survey_window: period.window, survey_time_zone: counts.time_zone,
        weather_at_survey: counts.weather, observed_unit: counts.unit, demand_proxy: "one representative car per observed PCU",
        observed_signal_phases: false, signal_plan: plan, cycle_seconds: program.cycleSeconds, green_seconds: program.greenSeconds,
        ...(discharge === "protected" && { protected_discharge_movements: movements.filter(row => row.allow_concurrent_followers).map(row => row.id) }),
        geometry: "OSM approach axes, assumed offsets, turn paths and stop lines",
        evidence: { osm: source.osm.url, survey: source.survey.document_url, survey_figure_sha256: period.figure_sha256, input_sha256: source.subsets } } },
    map: { topology_version: "connected-3d-v1", coordinate_frame, lanes, movements, stop_lines, signal_groups,
      attribution: "© OpenStreetMap contributors · ODbL 1.0 · Turning counts from Taichung City Government" },
    arrivals, signalIntervals: program.intervals,
  };
  return { scenario, period };
}

export function runYingcai({ scenario, period }, { onSignalPass, onVehicleEvent, includeSameSection = false, world = new CorridorWorld() } = {}) {
  // v0.9 T23: `world` may be another world with reset() and step() (research/v09/core-world.mjs, the C++ core CLI); absent: the JS world, as before.
  world.reset(scenario);
  const movements = period.turns.map(row => ({ ...row, admitted: 0, crossed_during_window: 0, crossed_after_window: 0, completed: 0 }));
  const byId = new Map(movements.map(row => [row.id, row]));
  const byAgent = new Map(scenario.arrivals.map(row => [row.id, byId.get(row.id.split("#")[0])]));
  const requestCounts = new Map(movements.map(row => [row.id, 0]));
  for (const row of byAgent.values()) {
    requireValid(row, "C01 arrival missing a survey movement");
    requestCounts.set(row.id, requestCounts.get(row.id) + 1);
  }
  const audit = createCorridorFootprintAudit({ includeMovements: true, captureWitnesses: true, includeSameSection,
    sweptActor: agent => agent.movement_id !== undefined });
  const trace = createHash("sha256");
  let frame, activeAtWindowEnd, admittedByWindowEnd = 0;
  do {
    frame = world.step();
    audit.step(frame.observation.agents);
    for (const event of frame.events) {
      trace.update(`${JSON.stringify(event)}\n`);
      const row = byAgent.get(event.agent_id);
      if (!row) continue;
      if (event.type === "spawn") {
        row.admitted++;
        if (event.tick <= HOUR) admittedByWindowEnd++;
        onVehicleEvent?.(event, row.id, "admitted");
      }
      if (event.type === "signal_pass") {
        const field = event.tick <= HOUR ? "crossed_during_window" : "crossed_after_window";
        row[field]++;
        onVehicleEvent?.(event, row.id, field);
        onSignalPass?.(event);
      }
      if (event.type === "despawn" && event.reason === "route_completed") {
        row.completed++;
        onVehicleEvent?.(event, row.id, "completed");
      }
    }
    if (frame.observation.tick === HOUR) activeAtWindowEnd = frame.observation.agents.length;
  } while (!frame.done);
  trace.update(JSON.stringify(frame.observation));
  const sum = (field, rows = movements) => rows.reduce((total, row) => total + row[field], 0);
  const margins = side => Object.fromEntries(Object.keys(GROUPS).map(group => {
    const rows = movements.filter(row => row[side] === group);
    return [group, { survey_pcu: sum("pcu", rows), crossed_during_window: sum("crossed_during_window", rows),
      crossed_after_window: sum("crossed_after_window", rows) }];
  }));
  const requested = scenario.arrivals.length;
  const crossedDuring = sum("crossed_during_window"), crossedAfter = sum("crossed_after_window");
  const completed = sum("completed"), admitted = sum("admitted"), active = frame.observation.agents.length;
  requireValid(admitted === active + completed && movements.every(row => requestCounts.get(row.id) >= row.admitted &&
    row.admitted >= row.crossed_during_window + row.crossed_after_window && row.completed <= row.crossed_during_window + row.crossed_after_window),
  "C01 request, movement or completion accounting mismatch");
  return { scenario: scenario.manifest.scenario_id, ...scenario.manifest.generation,
    demand_sha256: sha256(JSON.stringify(scenario.arrivals)), requested_pcu: period.total, crossed_during_window: crossedDuring,
    crossed_after_window: crossedAfter, not_crossed_at_end: requested - crossedDuring - crossedAfter,
    active_at_window_end: activeAtWindowEnd, waiting_to_enter_at_window_end: requested - admittedByWindowEnd,
    completed_trips: completed, active_at_end: active, waiting_to_enter_at_end: requested - admitted, end_tick: frame.observation.tick,
    inlets: margins("inlet"), outlets: margins("outlet"), movements, footprints: audit.result(), trace_sha256: trace.digest("hex") };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { period: { type: "string" }, plan: { type: "string" }, selection: { type: "string" },
    discharge: { type: "string" }, export: { type: "string" } } });
  requireValid(!values.export || values.period && values.plan, "An export needs --period and --plan");
  const data = await loadYingcaiInputs();
  const cases = [];
  for (const period of values.period ? [values.period] : ["am", "pm"]) {
    for (const plan of values.plan ? [values.plan] : YINGCAI_SIGNAL_PLANS) {
      const input = createYingcaiScenario(data, period, plan, values.selection, values.discharge);
      if (values.export) await writeCorridorPackage(input.scenario, values.export);
      cases.push(runYingcai(input));
    }
  }
  console.log(JSON.stringify({ cases }, null, 2));
}
