// v0.4 Task 3: the probe set (plan Task 3, step 3). Builds the F0 and F1 scenarios, runs each one on junction_core_cli through
// probeScenario, one at a time, and writes the rows as JSON. Every number here is a probe fixture, not a model value: the
// constants register (T2) lists "Vd 100, 3 lanes, car only" as a probe choice [assumption]. Nothing here is tuned after a run.
//   node research/v04/probe-set.mjs --set f0|f1|all --out rows.json     (JUNCTION_CORE_CLI must be set)
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { probeScenario, locateLoaderMessage } from "./probe.mjs";

const RESEARCH = fileURLToPath(new URL("..", import.meta.url));
const FOLLOWING = { following: "leader-braking-v1", leader_headway_s: 1 }; // as the F1 tests (followingChoice)

// ---------- F0 ----------
const MAIN = { design_speed_kph: 100, lanes: 3, length_m: 2000, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const ENTRANCE = { kind: "entrance_parallel", id: "e1", side: "right", at_m: 300, ramp_lanes: 1, ...RAMP };
const EXIT = { kind: "exit_parallel", id: "x1", side: "right", at_m: 1500, ...RAMP };
const DEMAND_S = 300, RUN_TICKS = 6000; // probe fixtures: admit 300 s, run 600 s

function rng(seed) { // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// flows: [{ start, end, type, veh_per_h }] -> arrivals (Poisson, one stream per flow)
function poisson(flows, seed, laneLimit) {
  const out = [];
  flows.forEach((flow, i) => {
    const next = rng(seed * 1009 + i * 7919 + 1);
    let seconds = 0;
    for (let n = 0; ; n += 1) {
      seconds += -Math.log(1 - next()) / (flow.veh_per_h / 3600);
      if (seconds >= DEMAND_S) break;
      out.push({ id: `${flow.heavy_post ? "h" : flow.type[0]}:${flow.start}>${flow.end}#${n}`.replace(/[^A-Za-z0-9_.>#-]/g, "_"), tick: Math.max(1, Math.ceil(seconds * 10)), type: flow.type,
        start_lane_id: flow.start, end_lane_id: flow.end, desired_mps: Math.max(laneLimit(flow.start), laneLimit(flow.end)), entry_speed_mps: laneLimit(flow.start) });
    }
  });
  return out.sort((a, b) => a.tick - b.tick || a.id.localeCompare(b.id));
}

// mainline 1,800 veh/h (500 per lane through, 150 each from lanes 1 and 2 to the exit), ramp 600 veh/h. The template gives a ramp
// car a required transfer only onto lane 0 (and from lane 0 to the exit under dead-end); under end-merge a ramp car cannot reach
// the exit (the builder says so), so the ramp flows are the ones the template builds a route for (first run of this file used
// ramp-e1 to through-1 and, under end-merge, ramp-e1 to ramp-x1: the builder and the loader rejected them).
function f0Flows(lane0End, heavyOnRamp, deadEnd) {
  const flows = [
    { start: "through-0", end: lane0End, type: "car", veh_per_h: 500 },
    { start: "through-1", end: "through-1", type: "car", veh_per_h: 500 },
    { start: "through-2", end: "through-2", type: "car", veh_per_h: 500 },
    { start: "through-1", end: "ramp-x1", type: "car", veh_per_h: 150 },
    { start: "through-2", end: "ramp-x1", type: "car", veh_per_h: 150 },
    { start: "ramp-e1", end: lane0End, type: "car", veh_per_h: (deadEnd ? 450 : 600) - (heavyOnRamp ? 50 : 0) }
  ];
  if (deadEnd) flows.push({ start: "ramp-e1", end: "ramp-x1", type: "car", veh_per_h: 150 });
  if (heavyOnRamp) flows.push({ start: "ramp-e1", end: lane0End, type: "heavy_vehicle", veh_per_h: 50 });
  return flows;
}

// scale: demand multiplier (1 = the fixture above). patch_heavy: build the template car-only, then relabel the ramp's heavy flow
// and add heavy_vehicle to every lane's allowed_types, because the F0 builder refuses heavy_vehicle with a dead-end acceleration lane
// (R7, research/freeway-template.mjs:610), so the C++ core would never see the case.
export async function f0Poisson(acceleration_lane, heavy, seed, { scale = 1, patch_heavy = false } = {}) {
  const { buildFreewayTemplate, freewayScenario } = await import("../freeway-template.mjs");
  const template = buildFreewayTemplate({ mainline: MAIN, elements: [ENTRANCE, EXIT], vehicle_types: heavy && !patch_heavy ? ["car", "heavy_vehicle"] : ["car"] }, { acceleration_lane });
  const limit = id => template.map.lanes.find(l => l.id === id).speed_limit_mps;
  const lane0End = acceleration_lane === "end-merge" ? "through-0.1" : "through-0";
  const flows = f0Flows(lane0End, heavy, acceleration_lane === "dead-end").map(f => ({ ...f, veh_per_h: f.veh_per_h * scale,
    ...(patch_heavy && f.type === "heavy_vehicle" && { type: "car", heavy_post: true }) }));
  const scenario = freewayScenario(template, { arrivals: poisson(flows, seed, limit), duration_ticks: RUN_TICKS, seed, closed_loop: FOLLOWING });
  if (patch_heavy) {
    scenario.arrivals = scenario.arrivals.map(a => a.id.startsWith("h_") ? { ...a, type: "heavy_vehicle" } : a);
    scenario.map = { ...scenario.map, lanes: scenario.map.lanes.map(l => ({ ...l, allowed_types: [...new Set([...l.allowed_types, "heavy_vehicle"])] })) };
  }
  return scenario;
}

// The scenario of the F0 test "the template runs in CorridorWorld to completion without collision" (now a visible todo):
// two lanes, entrance and exit, default rules (end-merge), 20 scripted cars one every 15 ticks, 1,200 ticks.
export async function f0TodoTest(acceleration_lane, duration_ticks = 1200) {
  const { buildFreewayTemplate, freewayScenario } = await import("../freeway-template.mjs");
  const p = { mainline: { ...MAIN, lanes: 2 }, elements: [ENTRANCE, EXIT], vehicle_types: ["car"], markings: { dashed: [[0, 2000]] } };
  const t = buildFreewayTemplate(p, acceleration_lane ? { acceleration_lane } : undefined);
  const lane0End = acceleration_lane === "dead-end" ? "through-0" : "through-0.1";
  const car = (id, start, end, tick, over = {}) => ({ id, tick, type: "car", start_lane_id: start, end_lane_id: end, desired_mps: 25, entry_speed_mps: 15, ...over });
  const arrivals = [];
  for (let i = 0; i < 20; i += 1) {
    const tick = 1 + i * 15, kind = i % 4;
    if (kind === 0) arrivals.push(car(`m${i}`, "through-1", "through-1", tick, { entry_speed_mps: 25 }));
    else if (kind === 1) arrivals.push(car(`r${i}`, "ramp-e1", lane0End, tick));
    else if (kind === 2) arrivals.push(car(`x${i}`, "through-1", "ramp-x1", tick, { entry_speed_mps: 25 }));
    else arrivals.push(car(`l${i}`, "through-0", lane0End, tick, { entry_speed_mps: 25 }));
  }
  return freewayScenario(t, { arrivals, duration_ticks, seed: 1, closed_loop: { following: "leader-braking-v1" } });
}

async function jsCompleted(scenario) { // the frozen JS engine on the same scenario (report only)
  const { CorridorWorld } = await import("../corridor-world.mjs");
  const world = new CorridorWorld();
  try { world.reset(scenario); } catch (error) { return { error: error.message }; }
  let frame, completed = 0;
  do { frame = world.step(); completed += frame.events.filter(e => e.type === "despawn" && e.reason === "route_completed").length; } while (!frame.done);
  return { completed };
}

// ---------- F1 ----------
export async function f1Scenarios(type, seed = 1) {
  const { assembleInterchange, interchangeArrivals, interchangeScenario } = await import("../freeway-interchange.mjs");
  const { buildInterchangeSpec, loadInterchangeFixture } = await import("../freeway-interchange-templates.mjs");
  const { params, rules, demand } = loadInterchangeFixture(type);
  const ic = assembleInterchange(buildInterchangeSpec(type, { ...params, rules }));
  const duration_ticks = 6000; // F1 H = 600 s
  const keepFlows = option => {
    const kept = [], dropped = [];
    for (const flow of demand.flows) {
      try { interchangeArrivals(ic, { ...demand, flows: [flow] }, seed, { required_successor_transfer_routes: option }); kept.push(flow); }
      catch (error) { dropped.push({ entry: flow.entry_lane_id, exit: flow.exit_lane_id, type: flow.type, message: error.message }); }
    }
    return { kept, dropped };
  };
  const build = (option, flows, ticks = duration_ticks) => interchangeScenario(ic, { demand: { ...demand, flows }, duration_ticks: ticks, seed,
    closed_loop: { ...FOLLOWING, ...(option && { required_successor_transfer_routes: true }) } });
  const none = keepFlows(false), full = keepFlows(true);
  const withKey = build(true, full.kept);
  const stripped = structuredClone(withKey);
  delete stripped.manifest.closed_loop.required_successor_transfer_routes;
  // One flow alone, key stripped, over the 180 s admission window: what the C++ loader says about each flow that needs a transfer.
  const single = flow => {
    const scenario = build(true, [flow], Math.ceil(demand.duration_s * 10));
    delete scenario.manifest.closed_loop.required_successor_transfer_routes;
    return scenario;
  };
  return {
    single, flowByOd: new Map(demand.flows.map(f => [`${f.entry_lane_id}|${f.exit_lane_id}|${f.type}`, f])), flows: demand.flows.length,
    variants: [
      { variant: "without", scenario: build(false, none.kept), kept: none.kept.length, dropped: none.dropped },
      { variant: "with-key", scenario: withKey, kept: full.kept.length, dropped: full.dropped },
      { variant: "with-key-stripped", scenario: stripped, kept: full.kept.length, dropped: full.dropped }
    ]
  };
}

const demandFlow = (built, flow) => built.flowByOd.get(`${flow.entry}|${flow.exit}|${flow.type}`);

// ---------- driver ----------
const summary = r => r.accepted
  ? `${r.name}: accepted frames=${r.frames} spawned=${r.spawned} completed=${r.completed} active_end=${r.active_at_end} contacts=${r.contacts} touch=${r.tolerated_touches} missed_exit=${r.missed_exits} lc=${r.lane_changes} stalls=${r.stalls.length} max_step=${r.max_step_m}`
  : `${r.name}: REJECTED [${r.error.stage}] ${r.error.message} (${r.error.source ?? "no source line"})`;

async function row(name, make, extra = {}) {
  let result;
  try { result = await probeScenario(name, await make(), { track_agents: [] }); }
  catch (error) {
    const source = locateLoaderMessage(error.message, RESEARCH, { exts: [".mjs"], label: "research" });
    result = { name, accepted: false, error: { stage: "builder", message: error.message, exit_code: null, source } };
  }
  result.extra = extra;
  console.error(summary(result));
  return result;
}

async function main() {
  const { values } = parseArgs({ options: { set: { type: "string", default: "all" }, out: { type: "string" } } });
  if (!values.out) throw new Error("--out is required");
  const rows = [];
  if (values.set === "f0" || values.set === "all") {
    for (const ticks of [1200, 3000]) for (const mode of ["end-merge", "dead-end"]) {
      const todo = await row(`f0-todo-template-${mode}-${ticks / 10}s`, () => f0TodoTest(mode, ticks));
      todo.extra = { js_engine: await jsCompleted(await f0TodoTest(mode, ticks)), cars: 20, horizon_s: ticks / 10 };
      rows.push(todo);
    }
    for (const heavy of [false, true]) for (const mode of ["end-merge", "dead-end"]) for (const seed of [1, 2, 3]) {
      rows.push(await row(`f0-3lane-${heavy ? "heavy-ramp" : "car-only"}-${mode}-seed${seed}`, () => f0Poisson(mode, heavy, seed), { mode, heavy, seed }));
    }
    for (const mode of ["end-merge", "dead-end"]) {
      rows.push(await row(`f0-3lane-car-only-${mode}-half-demand-seed1`, () => f0Poisson(mode, false, 1, { scale: 0.5 }), { mode, scale: 0.5, seed: 1 }));
    }
    for (const seed of [1, 2, 3]) {
      rows.push(await row(`f0-3lane-heavy-ramp-dead-end-patched-seed${seed}`, () => f0Poisson("dead-end", true, seed, { patch_heavy: true }), { mode: "dead-end", heavy: true, patched: true, seed }));
    }
  }
  if (values.set === "f1" || values.set === "all") {
    for (const type of ["diamond", "trumpet", "parclo_a2", "cloverleaf"]) {
      let built;
      try { built = await f1Scenarios(type); }
      catch (error) {
        const result = { name: `f1-${type}`, accepted: false, error: { stage: "builder", message: error.message, exit_code: null, source: locateLoaderMessage(error.message, RESEARCH, { exts: [".mjs"], label: "research" }) } };
        console.error(summary(result)); rows.push(result); continue;
      }
      for (const { variant, scenario, kept, dropped } of built.variants) {
        rows.push(await row(`f1-${type}-${variant}`, () => scenario, { type, variant, flows_total: built.flows, flows_kept: kept, flows_dropped: dropped }));
      }
      // every flow the JS builder refuses without the key, run alone on C++ with the key stripped
      const single = [];
      for (const flow of built.variants[0].dropped) {
        const r = await row(`f1-${type}-single-${flow.entry}-${flow.exit}`, () => built.single(demandFlow(built, flow)), {});
        single.push({ entry: flow.entry, exit: flow.exit, type: flow.type, accepted: r.accepted, error: r.error, spawned: r.spawned ?? null, completed: r.completed ?? null,
          active_at_end: r.active_at_end ?? null, stalls: r.stalls?.length ?? null, missed_exits: r.missed_exits ?? null, lane_changes: r.lane_changes ?? null });
      }
      rows.push({ name: `f1-${type}-single-flows`, accepted: null, error: null, extra: { type, single } });
    }
  }
  writeFileSync(resolve(values.out), `${JSON.stringify(rows)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
