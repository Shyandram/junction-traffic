// Task 1 of the AV port P1: which spec §6.1 sources run as synchronous-v1 scenarios with an injected ego.
// Rulings P1/P2 (.superpowers/sdd/2026-11-24-av-port-p1/progress.md): a converter strips the source's vehicle demand and
// returns it as provenance; convertibility is judged with that demand stripped and one injected ego car arrival.
import { readFileSync } from "node:fs";

import { createAllWayStopDemoScenario } from "../../research/corridor-all-way-demo.mjs";
import { createEmergencyDemoReplay } from "../../research/corridor-emergency-demo.mjs";
import { createFilteringScenario } from "../../research/corridor-filtering-experiment.mjs";
import { createFlashingDemoScenario } from "../../research/corridor-flashing-demo.mjs";
import { createFreewayExitScene } from "../../research/corridor-freeway-exit-demo.mjs";
import { createIncidentRecoveryReplay } from "../../research/corridor-incident-recovery-demo.mjs";
import { createMixedJunctionScenario } from "../../research/corridor-mixed-junction.mjs";
import { createNarrowRoadDemo } from "../../research/corridor-narrow-road-demo.mjs";
import { createPassingBayScene } from "../../research/corridor-passing-bay-demo.mjs";
import { createPermissiveGreenDemo } from "../../research/corridor-permissive-green-demo.mjs";
import { createPileupResponseReplay } from "../../research/corridor-pileup-response.mjs";
import { createRailCrossingDemo } from "../../research/corridor-rail-crossing-demo.mjs";
import { createRedPedestrianScenario } from "../../research/corridor-red-pedestrian-demo.mjs";
import { createRightTurnOnRedScenario } from "../../research/corridor-right-turn-on-red-demo.mjs";
import { createRoadsideDemoScenario } from "../../research/corridor-roadside-demo.mjs";
import { createSignalFaultScenario } from "../../research/corridor-signal-fault-demo.mjs";
import { createTaiwanJunctionDemoScenario } from "../../research/corridor-taiwan-junction-demo.mjs";
import { createWaitingAreaScenario } from "../../research/corridor-waiting-area-demo.mjs";
import { createWaitingContentionScenario } from "../../research/corridor-waiting-contention-demo.mjs";
import { createWaitingTransferScenario } from "../../research/corridor-waiting-transfer-demo.mjs";
import { createCrosswalkWeatherScenario } from "../../research/corridor-weather-experiment.mjs";
import { CorridorWorld, corridorVehicleProfile } from "../../research/corridor-world.mjs";
import { requireValid } from "../../research/road-map.mjs";
import { createApproximateSiteScenario, planSiteScenario } from "../../research/site-scenario.mjs";
import { selectSite } from "../../research/site-selection.mjs";

// The plan's Task 1 interface: the ego must spawn within 600 ticks (Task 3 uses the same entryCapTicks 600).
export const PROBE_TICK_LIMIT = 600;
export const EGO_ID = "ego";
const SYNCHRONOUS = "synchronous-v1";
const SYNTHETIC = "synthetic, none";
// Arrival fields copied when the ego mirrors a source arrival; all are in arrivalFields (research/corridor-boundary.mjs:12).
const EGO_FIELDS = ["start_lane_id", "end_lane_id", "route_lane_ids", "desired_mps", "entry_front_s_m", "entry_speed_mps",
  "missed_exit_end_lane_id"];
// Action keys whose string values name agents (docs/disabled-vehicle-feed.md, docs/synchronous-boundary.md).
const AGENT_REFERENCE_KEYS = new Set(["agent_id", "agent_ids", "tow_vehicle_id", "cleared", "response_to"]);

function readA05Scenario() {
  // The same A05 site build as research/corridor-boundary-demo.mjs:46-48 (site, radius 150 m, seed 42, 12 trips).
  const fixture = new URL("../../research/fixtures/place-a05/", import.meta.url);
  const { area } = selectSite("25.006206,121.312167", 150);
  const plan = planSiteScenario(readFileSync(new URL("osm.json", fixture)), area,
    { sourceRecord: JSON.parse(readFileSync(new URL("sources.json", fixture), "utf8")) });
  return createApproximateSiteScenario(plan, { seed: 42, trips: 12 });
}

// One row per spec §6.1 source (F1–F8, F11). `keep` names scripted actors that the scenario's own physics, signals or
// responder roles refer to; they are scenario content, not demand. `ego.like` names the source arrival whose route and
// speeds the ego mirrors; `ego.fields` gives them directly when no source car drives the route.
const SOURCES = [
  { sourceId: "corridor-mixed-junction", family: "F1", file: "research/corridor-mixed-junction.mjs", variant: "queued-filtering",
    build: () => createMixedJunctionScenario("queued-filtering"), demandAt: 35, keep: ["receiving-seed"],
    ego: { like: "wave-0-5", why: "a 6 m/s through car of the first wave, into the receiving lane the seed car queues; " +
      "wave-0-0 is the 2.15 m/s slow leader and wave-0-2 turns right" } },
  { sourceId: "corridor-filtering-experiment", family: "F1", file: "research/corridor-filtering-experiment.mjs", variant: "enabled",
    build: () => createFilteringScenario({ enabled: true }), demandAt: 36,
    ego: { fields: { start_lane_id: "street", end_lane_id: "exit", desired_mps: 6 },
      why: "the street route at the motorcycles' 6 m/s (line 39); the 1.7 m/s slow car is stripped demand, since an ego " +
        "behind it on the one car lane could not act" } },
  { sourceId: "fixtures/place-a05", family: "F1", file: "research/fixtures/place-a05", variant: "approximate-site seed 42, 12 trips",
    build: readA05Scenario, demandFile: "research/site-scenario.mjs", demandAt: 359,
    citation: "geometry: OpenStreetMap snapshot, research/fixtures/place-a05/sources.json; demand: synthetic, none",
    ego: { like: "site-trip-1", why: "the first car trip of the site build" } },
  { sourceId: "corridor-waiting-area-demo", family: "F2", file: "research/corridor-waiting-area-demo.mjs", variant: "double",
    build: () => createWaitingAreaScenario(2), demandAt: 47,
    ego: { like: "crossing-car", why: "the waiting area and its approach are motorcycle-only; the ego is the cross-street car" } },
  { sourceId: "corridor-waiting-contention-demo", family: "F2", file: "research/corridor-waiting-contention-demo.mjs",
    variant: "transfer enabled", build: () => createWaitingContentionScenario(true), demandAt: 45,
    ego: { like: "resident", why: "every lane is motorcycle-only, so the ego car takes a rider's route" } },
  { sourceId: "corridor-waiting-transfer-demo", family: "F2", file: "research/corridor-waiting-transfer-demo.mjs", variant: "transfer",
    build: () => createWaitingTransferScenario(true), demandAt: 17,
    ego: { fields: { start_lane_id: "cross-in", end_lane_id: "cross-out", desired_mps: 6 },
      why: "no source car; cross-street route and speed of crossing-car (corridor-waiting-area-demo.mjs:49)" } },
  { sourceId: "corridor-taiwan-junction-demo", family: "F3", file: "research/corridor-taiwan-junction-demo.mjs", variant: "outage",
    build: () => createTaiwanJunctionDemoScenario("outage"), demandFile: "research/corridor-flashing-demo.mjs", demandAt: 84,
    ego: { like: "minor-competing", why: "the minor-road car that must yield under Article 102 during the outage" } },
  { sourceId: "corridor-signal-fault-demo", family: "F3", file: "research/corridor-signal-fault-demo.mjs", variant: "dark",
    build: () => createSignalFaultScenario("dark"), demandFile: "research/corridor-flashing-demo.mjs", demandAt: 84,
    ego: { like: "minor-competing", why: "the minor-road car facing the dark major signal" } },
  { sourceId: "corridor-flashing-demo", family: "F3", file: "research/corridor-flashing-demo.mjs", variant: "flashing",
    build: () => createFlashingDemoScenario("flashing"), demandAt: 84,
    ego: { like: "minor-competing", why: "the minor-road car facing flashing red" } },
  { sourceId: "corridor-all-way-demo", family: "F3", file: "research/corridor-all-way-demo.mjs", variant: "staggered",
    build: () => createAllWayStopDemoScenario("staggered"), demandAt: 49,
    ego: { like: "a-north-1", why: "the north approach car of the first pulse" } },
  { sourceId: "corridor-narrow-road-demo", family: "F4", file: "research/corridor-narrow-road-demo.mjs", variant: "meeting",
    build: () => createNarrowRoadDemo("meeting"), demandAt: 24,
    ego: { like: "far", why: "the car that meets the oncoming one at the single-lane section" } },
  { sourceId: "corridor-roadside-demo", family: "F4", file: "research/corridor-roadside-demo.mjs", variant: "legal-avoidance",
    build: () => createRoadsideDemoScenario("legal-avoidance"), demandAt: 56,
    ego: { like: "lead-car", why: "the lead car behind the stopped vehicle; boundary arrivals cannot carry its " +
      "destination_group_id, so the ego keeps the right outlet and the marked bypass does not serve it" } },
  { sourceId: "corridor-passing-bay-demo", family: "F4", file: "research/corridor-passing-bay-demo.mjs", variant: "clear",
    build: () => createPassingBayScene("clear"), demandAt: 33,
    ego: { like: "eastbound", why: "the eastbound car that meets the westbound one" } },
  { sourceId: "corridor-red-pedestrian-demo", family: "F5", file: "research/corridor-red-pedestrian-demo.mjs", variant: "early-red",
    build: () => createRedPedestrianScenario("early-red"), demandAt: 24,
    ego: { like: "ground-car", why: "the ground-level car that meets the early-red crossing (also the driver-visibility ego)" } },
  { sourceId: "corridor-permissive-green-demo", family: "F5", file: "research/corridor-permissive-green-demo.mjs", variant: "permissive",
    build: () => createPermissiveGreenDemo("permissive"), demandAt: 22,
    ego: { like: "minor", why: "the car on the permissive-green approach" } },
  { sourceId: "corridor-right-turn-on-red-demo", family: "F5", file: "research/corridor-right-turn-on-red-demo.mjs",
    variant: "california-circular", build: () => createRightTurnOnRedScenario("california-circular"), demandAt: 77,
    ego: { like: "turn-priority-car", why: "the right turner on red" } },
  { sourceId: "corridor-rail-crossing-demo", family: "F5", file: "research/corridor-rail-crossing-demo.mjs", variant: "baseline",
    build: () => createRailCrossingDemo("baseline"), demandAt: 41,
    ego: { like: "lead-car", why: "the first car at the level crossing" } },
  { sourceId: "corridor-emergency-demo", family: "F6", file: "research/corridor-emergency-demo.mjs", variant: "ordinary",
    build: () => createEmergencyDemoReplay("ordinary"), demandAt: 52, keep: ["medic"],
    ego: { like: "lead", why: "the car ahead of the ambulance" } },
  { sourceId: "corridor-weather-experiment", family: "F7", file: "research/corridor-weather-experiment.mjs", variant: "fog",
    build: () => createCrosswalkWeatherScenario({ fog: true }), demandAt: 48,
    ego: { like: "car-0", why: "the first-cycle car on the crosswalk approach" } },
  { sourceId: "corridor-pileup-response", family: "F8", file: "research/corridor-pileup-response.mjs", variant: "5 vehicles, clear-access",
    build: () => createPileupResponseReplay(5, "clear-access"), demandFile: "research/corridor-pileup-demo.mjs", demandAt: 26,
    keep: ["car-0", "car-1", "car-2", "car-3", "car-4", "ambulance", "tow"],
    ego: { like: "follower", why: "the convoy follower behind the pileup" } },
  { sourceId: "corridor-incident-recovery-demo", family: "F8", file: "research/corridor-incident-recovery-demo.mjs", variant: "staged",
    build: () => createIncidentRecoveryReplay("staged"), demandAt: 30,
    ego: { like: "upper-1", why: "an upper-deck car that meets the bridge closure and staged reopening" } },
  { sourceId: "corridor-freeway-exit-demo", family: "F11", file: "research/corridor-freeway-exit-demo.mjs", variant: "queued",
    build: () => createFreewayExitScene("queued"), demandAt: 31,
    ego: { like: "ego", why: "the source's own exiting ego, two lane changes from the ramp" } },
];

// Sources with no exported scenario builder, or that are not scenarios. They are not probed (and research/ is not
// edited for them): every v0 family already has a converted source.
const NOT_PROBED = [
  { sourceId: "corridor-emergency-junction", family: "F6", file: "research/corridor-emergency-junction.mjs",
    blocked: "not a scenario: the module exports only the planner planEmergencyJunctions (line 2)" },
  { sourceId: "corridor-driver-visibility-demo", family: "F7", file: "research/corridor-driver-visibility-demo.mjs",
    blocked: "not probed: the scenario is built inside the module-private run() (line 34); export a builder to convert" },
  { sourceId: "corridor-towing-demo", family: "F8", file: "research/corridor-towing-demo.mjs",
    blocked: "not probed: the scenario is built inside the module-private run() (line 11), and the towing variant's " +
      "physics are computed from live frames, so it has no static script" },
  { sourceId: "corridor-freeway-shoulder-demo", family: "F11", file: "research/corridor-freeway-shoulder-demo.mjs",
    blocked: "not probed: createReplay() is module-private (line 13); export it to convert" },
  { sourceId: "ankeng-merge", family: "F11", file: "research/ankeng-corridor.mjs",
    blocked: "not probed: the Ankeng merge is a field-data corridor; spec §6.1 defers the full F11 family to G12 (P8)" },
];

const FAMILY_ORDER = ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F11"];
export const SOURCE_ROWS = Object.freeze([...SOURCES, ...NOT_PROBED]
  .map(({ sourceId, family, file, variant = null, blocked = null }) => Object.freeze({ sourceId, family, file, variant, blocked }))
  .sort((a, b) => FAMILY_ORDER.indexOf(a.family) - FAMILY_ORDER.indexOf(b.family)));
const rowsById = new Map(SOURCE_ROWS.map(row => [row.sourceId, row]));

// Spec §6.1: F1 ×2, F3 ×2, and F2, F4, F5, F7, F8, F11 ×1 each. Ids follow `family/variant`.
export const V0_SELECTION = Object.freeze([
  { id: "arterial-filtering/mixed-queued", family: "F1", sourceId: "corridor-mixed-junction" },
  { id: "arterial-filtering/straight-street", family: "F1", sourceId: "corridor-filtering-experiment" },
  { id: "two-stage-left/cross-traffic", family: "F2", sourceId: "corridor-waiting-area-demo" },
  { id: "unsignalized/taiwan-outage", family: "F3", sourceId: "corridor-taiwan-junction-demo" },
  { id: "unsignalized/all-way-stop", family: "F3", sourceId: "corridor-all-way-demo" },
  { id: "narrow-road/meeting", family: "F4", sourceId: "corridor-narrow-road-demo" },
  { id: "pedestrian/early-red", family: "F5", sourceId: "corridor-red-pedestrian-demo" },
  { id: "weather/crosswalk-fog", family: "F7", sourceId: "corridor-weather-experiment" },
  { id: "incident/bridge-staged", family: "F8", sourceId: "corridor-incident-recovery-demo" },
  { id: "freeway/exit-queued", family: "F11", sourceId: "corridor-freeway-exit-demo" },
].map(row => Object.freeze(row)));

function agentReferences(value, key, out = new Set()) {
  if (Array.isArray(value)) for (const item of value) agentReferences(item, key, out);
  else if (value && typeof value === "object") for (const [name, item] of Object.entries(value)) agentReferences(item, name, out);
  else if (typeof value === "string" && AGENT_REFERENCE_KEYS.has(key)) out.add(value);
  return out;
}

// A boundary arrival needs a finite entry_front_s_m (research/corridor-boundary.mjs:17); the core's own default for a
// scheduled arrival is the vehicle length (research/corridor-world.mjs:2127), so the converted entry is unchanged.
function boundaryArrival({ tick, ...row }) {
  return { ...row, entry_front_s_m: row.entry_front_s_m ?? corridorVehicleProfile(row.type).length };
}

function egoArrival(spec, original, sourceId) {
  let fields = spec.fields;
  if (spec.like !== undefined) {
    const row = original.find(arrival => arrival.id === spec.like);
    requireValid(row, `${sourceId}: the ego mirrors a missing arrival ${spec.like}`);
    fields = Object.fromEntries(EGO_FIELDS.filter(key => row[key] !== undefined).map(key => [key, structuredClone(row[key])]));
  }
  return { id: EGO_ID, type: "car", ...fields, entry_front_s_m: fields.entry_front_s_m ?? corridorVehicleProfile("car").length };
}

function summarizeDemand(source, scenario, stripped, keptIds) {
  const { step_ns: stepNs, duration_ticks: durationTicks } = scenario.manifest;
  const durationS = durationTicks * stepNs / 1e9;
  const entrances = {};
  for (const row of stripped) {
    const entry = entrances[row.start_lane_id] ??= { count: 0, first_tick: row.tick, last_tick: row.tick, types: {} };
    entry.count++;
    entry.first_tick = Math.min(entry.first_tick, row.tick);
    entry.last_tick = Math.max(entry.last_tick, row.tick);
    entry.types[row.type] = (entry.types[row.type] ?? 0) + 1;
  }
  for (const entry of Object.values(entrances)) {
    entry.rate_over_duration_veh_per_h = entry.count * 3600 / durationS;
    entry.shares = Object.fromEntries(Object.entries(entry.types).map(([type, count]) => [type, count / entry.count]));
  }
  return {
    origin: `${source.demandFile ?? source.file}:${source.demandAt}`,
    citation: source.citation ?? SYNTHETIC,
    basis: `derived from ${stripped.length} hand-placed source arrivals over ${durationS} s; leads, not measured rates`,
    duration_s: durationS, entrances, scheduled_pedestrians_kept: scenario.pedestrians?.length ?? 0,
    kept_actor_ids: [...keptIds], ego_basis: source.ego.why, ego_like: source.ego.like ?? null, rows: stripped,
  };
}

function convert(source) {
  const built = source.build();
  const scenario = structuredClone(built.scenario ?? built);
  const actions = structuredClone(built.actions ?? []);
  const original = [...(scenario.arrivals ?? []).map(row => ({ ...row })),
    ...actions.flatMap(action => (action.arrivals ?? []).map(row => ({ tick: action.target_tick, ...row })))];
  requireValid(new Set(original.map(row => row.id)).size === original.length, `${source.sourceId}: duplicate source arrival IDs`);
  const keptIds = new Set(source.keep ?? []);
  requireValid(!keptIds.has(EGO_ID), `${source.sourceId}: the injected ego id cannot be a kept actor`);
  for (const id of keptIds) requireValid(original.some(row => row.id === id), `${source.sourceId}: kept actor ${id} is missing`);
  const kept = original.filter(row => keptIds.has(row.id));
  const stripped = original.filter(row => !keptIds.has(row.id));

  scenario.arrivals = [];
  scenario.manifest.closed_loop = { ...scenario.manifest.closed_loop, external_flow: true, boundary_exchange: SYNCHRONOUS };
  const byTick = new Map();
  for (const { target_tick: tick, arrivals, ...rest } of actions) if (Object.keys(rest).length) byTick.set(tick, rest);
  for (const row of kept) {
    const action = byTick.get(row.tick) ?? {};
    (action.arrivals ??= []).push(boundaryArrival(row));
    byTick.set(row.tick, action);
  }
  const script = [...byTick].sort(([a], [b]) => a - b).map(([target_tick, action]) => ({ target_tick, ...action }));
  for (const id of agentReferences(script.map(({ arrivals, ...rest }) => rest))) {
    requireValid(keptIds.has(id), `${source.sourceId}: the script refers to stripped agent ${id}`);
  }
  const ego = egoArrival(source.ego, original, source.sourceId);
  return { scenario, script, ego, sourceDemand: summarizeDemand(source, scenario, stripped, keptIds) };
}

export const CONVERTERS = Object.freeze(Object.fromEntries(SOURCES.map(source => [source.sourceId, () => convert(source)])));

function scriptByTick(script) {
  return new Map(script.map(action => [action.target_tick, action]));
}

export function probeConversion(sourceId) {
  const row = rowsById.get(sourceId);
  if (!row) return { sourceId, ok: false, reason: `Unknown conversion source: ${sourceId}` };
  if (!CONVERTERS[sourceId]) return { sourceId, ok: false, reason: row.blocked };
  let converted;
  try {
    converted = CONVERTERS[sourceId]();
  } catch (error) {
    return { sourceId, ok: false, reason: `conversion failed: ${error.message}` };
  }
  const { scenario, script, ego } = converted;
  const scripted = scriptByTick(script);
  const limit = Math.min(PROBE_TICK_LIMIT, scenario.manifest.duration_ticks);
  try {
    const world = new CorridorWorld();
    world.reset(structuredClone(scenario));
    for (let tick = 1; tick <= limit; tick++) {
      const action = { ...scripted.get(tick), target_tick: tick };
      if (tick === 1) action.arrivals = [...(action.arrivals ?? []), ego];
      const { frame } = world.stepWithTrafficPolicy(action, () => []);
      if (frame.events.some(event => event.type === "spawn" && event.agent_id === EGO_ID)) {
        return { sourceId, ok: true, reason: null, scenario, spawn_tick: tick };
      }
    }
  } catch (error) {
    return { sourceId, ok: false, reason: error.message, scenario };
  }
  return { sourceId, ok: false, scenario, reason: limit < PROBE_TICK_LIMIT ?
    `the scenario ends at tick ${limit} before the ego spawns` : `the ego did not spawn within ${PROBE_TICK_LIMIT} ticks` };
}

// Diagnostic, not part of `ok` (ruling P2): replays the source's own arrivals through boundary `arrivals` to find the
// options the core rejects under external demand (spec §6.1), up to the last source arrival tick.
export function probeSourceReplay(sourceId) {
  requireValid(CONVERTERS[sourceId], `No converter for ${sourceId}`);
  const { scenario, script, sourceDemand } = CONVERTERS[sourceId]();
  const scripted = scriptByTick(script);
  const demand = Map.groupBy(sourceDemand.rows, row => row.tick);
  const last = Math.max(0, ...script.map(action => action.target_tick), ...sourceDemand.rows.map(row => row.tick));
  const world = new CorridorWorld();
  world.reset(structuredClone(scenario));
  for (let tick = 1; tick <= Math.min(last, scenario.manifest.duration_ticks); tick++) {
    const action = { ...scripted.get(tick), target_tick: tick };
    const rows = demand.get(tick)?.map(boundaryArrival) ?? [];
    if (rows.length) action.arrivals = [...(action.arrivals ?? []), ...rows];
    try {
      world.stepWithTrafficPolicy(action, () => []);
    } catch (error) {
      return { sourceId, ok: false, reason: error.message, tick };
    }
  }
  return { sourceId, ok: true, reason: null, tick: null };
}
