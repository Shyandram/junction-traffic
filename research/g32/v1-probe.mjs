// G32 v0.3 Task 2: matrix probes. Each probe injects one kind of event with the mechanisms that exist today, runs the same
// action stream on the JS CorridorWorld (which also records the actions) and on the C++ CLI (JUNCTION_CORE_CLI, behaviour
// switch absent, 1b "off"), and summarises what the surrounding vehicles did. It answers "does the injection work" and "what
// does the status quo perceive"; it checks no rule and fits nothing. Heavy: run it under thermal-run on one core.
// CLI: node research/g32/v1-probe.mjs --out <dir> [--only id,id]
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { CorridorWorld } from "../corridor-world.mjs";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { targetBrakeScene } from "../corridor-lane-change-target-brake-scene.mjs";
import { firstBrakeOnset, minTtc, peakDecel, traceFromFrames } from "./measure.mjs";
import { excursionAccel, excursionProfile, excursionVelocity, movingRow, twoLaneScenario } from "./scripted-actor.mjs";

const DT_S = 0.1;
const LANE_W = 3.5;
const CAR_LEN = 4.63;

const arrival = (id, lane, front, speed, extra = {}) => ({ id, type: "car", start_lane_id: lane, end_lane_id: lane,
  entry_front_s_m: front, desired_mps: speed, entry_speed_mps: speed, ...extra });

function base(duration_ticks, extra = {}) {
  const scenario = twoLaneScenario({ length_m: 900, lane_width_m: LANE_W, step_ns: 100_000_000, duration_ticks, ...extra });
  scenario.manifest.closed_loop.behaviour_legacy = "off";
  return scenario;
}

const laneY = lane => (lane === "adjacent" ? LANE_W : 0);

// --- probes ---------------------------------------------------------------------------------------------------------
// Each: { id, cells, question, build() -> { scenario, driver(tick, lastFrame), watch: [agent ids], pairs: [[follower, leader]] } }
function brake(lane) {
  return { id: `brake-${lane}`, cells: lane === "main" ? ["E3", "L3"] : ["S3"],
    question: "does an acceleration command on a non-ego agent work, and does it exceed the 4.0 m/s2 car capability; how does the follower react",
    build() {
      return { scenario: base(300), watch: ["lead", "rear"], pairs: [["rear", "lead"]],
        driver: tick => ({
          ...(tick === 1 && { arrivals: [arrival("lead", lane, 150, 20)] }),
          ...(tick === 2 && { arrivals: [arrival("rear", lane, 110, 20)] }),
          ...(tick >= 80 && tick < 140 && { _cpp: { accelerations: [{ agent_id: "lead", acceleration_mps2: -6 }] } }),
        }) };
    } };
}

function failure(failing) {
  return { id: `fail-${failing}`, cells: { lead: ["E4", "L4"], rear: ["R4"], adjacent: ["S4"] }[failing],
    question: "does vehicle_failures stop the chosen agent; do followers wait, do others pass",
    build() {
      return { scenario: base(400), watch: ["lead", "rear", "adj"], pairs: [["rear", "lead"]],
        driver: tick => ({
          ...(tick === 1 && { arrivals: [arrival("lead", "main", 150, 15)] }),
          ...(tick === 2 && { arrivals: [arrival("rear", "main", 110, 15), arrival("adj", "adjacent", 110, 15)] }),
          ...(tick === 80 && { vehicle_failures: [{ agent_id: { lead: "lead", rear: "rear", adjacent: "adj" }[failing], max_speed_mps: 0 }] }),
        }) };
    } };
}

const accelIntoStopped = {
  id: "accel-into-stopped", cells: ["E5"],
  question: "an agent commanded to a high target speed toward a stopped car: does the core still stop it, or does contact happen",
  build() {
    return { scenario: base(300), watch: ["stopped", "driver"], pairs: [["driver", "stopped"]],
      driver: tick => ({
        ...(tick === 1 && { arrivals: [arrival("stopped", "main", 250, 0, { desired_mps: 5 })] }),
        ...(tick === 2 && { arrivals: [arrival("driver", "main", 20, 10)] }),
        ...(tick === 3 && { vehicle_failures: [{ agent_id: "stopped", max_speed_mps: 0 }] }),
        ...(tick >= 4 && { _cpp: { target_speeds: [{ agent_id: "driver", speed_mps: 25 }] } }),
      }) };
  },
};

function movingImpact(dir) {
  return { id: dir > 0 ? "moving-impact-rear" : "moving-impact-head-on", cells: dir > 0 ? ["E5", "L5", "S5", "R5"] : ["N5"],
    question: "a scripted physics.moving body driven into a slow traffic car: does the core accept the poses, report contact, take the struck car into physics",
    build() {
      let started = null, baseX = null, stopped = false;
      return { scenario: base(160), watch: ["ego", "body"], pairs: [],
        driver: (tick, last) => {
          const action = {};
          if (tick === 1) action.arrivals = [arrival("ego", "main", 140, 5)];
          if (tick === 2) action.arrivals = [dir > 0 ? arrival("body", "main", 60, 20) : arrival("body", "main", 400, 20)];
          if (last?.events?.some(e => e.type === "contact")) stopped = true;
          if (tick >= 3 && !stopped) {
            if (baseX === null) {
              const prev = last?.observation?.agents?.find(a => a.id === "body");
              if (prev) { baseX = prev.position_m[0]; started = tick - 1; }
            }
            if (baseX !== null) {
              action.physics = { moving: [movingRow({ id: "body", x_m: baseX + dir * (tick - started) * 20 * DT_S, y_m: 0, speed_mps: dir * 20 })] };
            }
          }
          return action;
        } };
    } };
}

function debris(lane) {
  return { id: `debris-${lane}`, cells: lane === "main" ? ["E6", "L6"] : ["S6"],
    question: "a settled physics.objects crate injected on a lane: do followers stop, which wait_reason, does anyone bypass",
    build() {
      const crate = { id: "crate", kind: "debris", physics_state: "settled", position_m: [300, laneY(lane), 0], velocity_mps: [0, 0, 0],
        yaw_rad: 0, length_m: 1, width_m: 1, height_m: 1, mass_kg: 20 };
      return { scenario: base(300), watch: ["follower", "other"], pairs: [],
        driver: tick => ({
          ...(tick === 1 && { arrivals: [arrival("follower", lane, 100, 15)] }),
          ...(tick === 2 && { arrivals: [arrival("other", lane === "main" ? "adjacent" : "main", 100, 15)] }),
          ...(tick === 40 && { physics: { objects: [crate] } }),
        }) };
    } };
}

const cutOut = {
  id: "cut-out-reveal", cells: ["L1"],
  question: "lead leaves the lane at the roadside-stop zone and reveals a stopped car (G32 E3 geometry)",
  build() {
    const stop = 300, zoneStart = stop - 60, zoneEnd = stop + 5;
    const scenario = base(450, {
      destination_groups: [{ id: "corridor-exit", lane_ids: ["main", "adjacent"] }],
      roadside_stops: [{ id: "obstruction", lane_id: "main", type: "car", s_m: stop, lateral_offset_m: 0, kind: "illegal-stop" }],
      arrivals: [{ ...arrival("lead", "main", 100, 15, { destination_group_id: "corridor-exit" }), tick: 1 }, { ...arrival("rear", "main", 70, 15), tick: 2 }],
      lane_change_zones: [{ id: "roadside-bypass", source_lane_id: "main", target_lane_id: "adjacent", source_s_m: [zoneStart, zoneEnd],
        target_s_m: [zoneStart, zoneEnd], allowed_types: ["car"], source: "synthetic dashed marking", trigger: "roadside-stop" }],
    });
    return { scenario, watch: ["lead", "rear"], pairs: [["rear", "lead"]],
      driver: () => ({}) };
  },
};

function cutInPolicy(label, gapBehind, targetGap) {
  return { id: `cut-in-policy-${label}`, cells: ["E1", "S1"],
    question: "ordinary policy lane change into a gap: is it started or blocked at this gap; how does the target-lane rear car react",
    build() {
      const scenario = targetBrakeScene({ speedMps: 15, targetGapM: targetGap, sourceGapM: 60, sourceSpeedMps: 15, trigger: "policy", durationTicks: 300 });
      scenario.manifest.closed_loop.behaviour_legacy = "off";
      // A target-lane rear car, gapBehind m (bumper to bumper) behind the changer's entry front.
      scenario.arrivals.push({ id: "target-rear", type: "car", tick: 2, start_lane_id: "tgt", end_lane_id: "tgt",
        entry_front_s_m: 60 - CAR_LEN - gapBehind, entry_speed_mps: 15, desired_mps: 15 });
      let requested = false;
      return { scenario, watch: ["changer", "leader", "target-rear"], pairs: [["target-rear", "changer"]],
        driver: (tick, last) => {
          const changer = last?.observation?.agents?.find(a => a.id === "changer");
          const done = last?.events?.some(e => e.type === "lane_change_start" && e.agent_id === "changer");
          if (done) requested = true;
          return {
            ...(tick > 3 && changer && !requested && { lane_change_requests: [{ agent_id: "changer", zone_id: "dashed" }] }),
          };
        } };
    } };
}

const cutOutPolicy = {
  id: "cut-out-policy", cells: ["L1"],
  question: "lead leaves the lane by a policy lane-change request before a stopped obstruction (roadside-stop trigger did not fire in C++)",
  build() {
    const stop = 300;
    const scenario = base(450, {
      destination_groups: [{ id: "corridor-exit", lane_ids: ["main", "adjacent"] }],
      roadside_stops: [{ id: "obstruction", lane_id: "main", type: "car", s_m: stop, lateral_offset_m: 0, kind: "illegal-stop" }],
      arrivals: [{ ...arrival("lead", "main", 100, 15, { destination_group_id: "corridor-exit" }), tick: 1 }, { ...arrival("rear", "main", 70, 15), tick: 2 }],
      lane_change_zones: [{ id: "bypass", source_lane_id: "main", target_lane_id: "adjacent", source_s_m: [200, 305], target_s_m: [200, 305],
        allowed_types: ["car"], source: "synthetic dashed marking" }],
    });
    let started = false;
    return { scenario, watch: ["lead", "rear"], pairs: [["rear", "lead"]],
      driver: (tick, last) => {
        if (last?.events?.some(e => e.type === "lane_change_start" && e.agent_id === "lead")) started = true;
        const lead = last?.observation?.agents?.find(a => a.id === "lead");
        return { ...(lead && lead.s_m > 215 && !started && { lane_change_requests: [{ agent_id: "lead", zone_id: "bypass" }] }) };
      } };
  },
};

function pedestrianExternal(label, startTick, speed) {
  return { id: `pedestrian-ext-${label}`, cells: label === "avoid" ? ["P7"] : ["P5"],
    question: "the same walker driven by external physics.pedestrians poses across the lane: does a car react to an external moving pedestrian",
    build() {
      const scenario = base(400);
      scenario.map.crosswalks = [{ id: "side", path_m: [[300, 8, 0], [300, 10, 0]], conflict_movement_ids: [] }];
      scenario.pedestrians = [{ id: "ped", crosswalk_id: "side", tick: startTick - 1, speed_mps: 1 }];
      const last = startTick + Math.ceil(8 / speed * 10);
      return { scenario, watch: ["car"], pairs: [],
        driver: tick => ({
          ...(tick === 1 && { arrivals: [arrival("car", "main", 100, 12)] }),
          ...(tick >= startTick && tick <= last && { physics: { pedestrians: [{ agent_id: "ped", physics_state: "moving",
            position_m: [300, -4 + speed * (tick - startTick) * DT_S, 0], velocity_mps: [0, speed, 0], yaw_rad: Math.PI / 2 }] } }),
          ...(tick === last + 1 && { physics: { cleared_pedestrians: ["ped"] } }),
        }) };
    } };
}

const movingLeader = {
  id: "moving-leader", cells: ["R1 question"],
  question: "is a physics.moving body at constant 10 m/s seen as a moving leader or as a speed-0 obstacle by the car behind",
  build() {
    let baseX = null, started = null;
    return { scenario: base(250), watch: ["mover", "follower"], pairs: [["follower", "mover"]],
      driver: (tick, last) => {
        const action = {};
        if (tick === 1) action.arrivals = [arrival("mover", "main", 200, 10)];
        if (tick === 2) action.arrivals = [arrival("follower", "main", 120, 20)];
        if (tick >= 3) {
          if (baseX === null) {
            const prev = last?.observation?.agents?.find(a => a.id === "mover");
            if (prev) { baseX = prev.position_m[0]; started = tick - 1; }
          }
          if (baseX !== null) action.physics = { moving: [movingRow({ id: "mover", x_m: baseX + (tick - started) * 10 * DT_S, y_m: 0, speed_mps: 10 })] };
        }
        return action;
      } };
  },
};

function intrusion(offset) {
  return { id: `intrusion-${offset}`, cells: ["E2", "L2", "S2", "R2", "N2"],
    question: "a scripted body drifts laterally by this centre offset (m) toward the adjacent lane: who reacts, how early",
    build() {
      const spec = { offset_m: offset, ramp_s: 2, hold_s: 3, back_s: 2 };
      const y = excursionProfile(spec), vy = excursionVelocity(spec), ay = excursionAccel(spec);
      const speed = 15, takeover = 3;
      let baseX = null, started = null, clear = takeover + Math.round((spec.ramp_s + spec.hold_s + spec.back_s) / DT_S) + 20;
      return { scenario: base(clear + 60), watch: ["nudger", "rear", "adj"], pairs: [["rear", "nudger"], ["adj", "nudger"]],
        t0Agent: "nudger", offset,
        driver: (tick, last) => {
          const action = {};
          if (tick === 1) action.arrivals = [arrival("nudger", "main", 130, speed)];
          if (tick === 2) action.arrivals = [arrival("rear", "main", 105, speed + 2), arrival("adj", "adjacent", 105, speed + 2)];
          if (tick >= takeover && tick < clear) {
            if (baseX === null) {
              const prev = last?.observation?.agents?.find(a => a.id === "nudger");
              if (prev) { baseX = prev.position_m[0]; started = tick - 1; }
            }
            if (baseX !== null) {
              const t = (tick - takeover) * DT_S;
              const v2 = speed * speed + vy(t) ** 2;
              action.physics = { moving: [movingRow({ id: "nudger", x_m: baseX + (tick - started) * speed * DT_S, y_m: y(t), speed_mps: speed,
                vy_mps: vy(t), yaw_rate_rad_s: v2 > 0 ? speed * ay(t) / v2 : 0 })] };
            }
          } else if (tick === clear) action.physics = { cleared: ["nudger"] };
          return action;
        } };
    } };
}

function pedestrian(label, startTick, speed) {
  return { id: `pedestrian-${label}`, cells: ["P7 (scenario walker, not an injection in C++)"],
    question: "an unsignalised mid-block crosswalk walker enters the lane: does the car yield, brake, or touch",
    build() {
      const scenario = base(400);
      scenario.map.crosswalks = [{ id: "mid", path_m: [[300, -4, 0], [300, 8, 0]], conflict_movement_ids: [] }];
      scenario.pedestrians = [{ id: "ped", crosswalk_id: "mid", tick: startTick, speed_mps: speed }];
      return { scenario, watch: ["car"], pairs: [],
        driver: tick => ({ ...(tick === 1 && { arrivals: [arrival("car", "main", 100, 12)] }) }) };
    } };
}

export const PROBES = [
  brake("main"), brake("adjacent"), failure("lead"), failure("rear"), failure("adjacent"), accelIntoStopped,
  movingImpact(+1), movingImpact(-1), debris("main"), debris("adjacent"), cutOut,
  cutInPolicy("ordinary", 30, 100), cutInPolicy("tight", 4, 100), cutInPolicy("g45", 45, 100), cutOutPolicy, movingLeader,
  ...[0, 0.3, 0.5, 1.0, 1.4].map(intrusion), pedestrian("far", 110, 0.8), pedestrian("near", 150, 1.5), pedestrianExternal("avoid", 102, 0.8), pedestrianExternal("hit", 135, 0.8),
];

// --- runner -----------------------------------------------------------------------------------------------------------
function runJs(spec) {
  const { scenario, driver } = spec;
  const world = new CorridorWorld();
  let error = null;
  try { world.reset(scenario); } catch (e) { return { error: `reset: ${e.message}`, actions: [], frames: [] }; }
  const actions = [], frames = [];
  let last = null;
  for (let tick = 1; tick <= scenario.manifest.duration_ticks; tick++) {
    // `_cpp` holds C++-only action fields (accelerations, target_speeds): the JS boundary rejects them, so the JS run omits them
    // and the recorded stream for the C++ run carries them. After a JS rejection the stream keeps being generated (the C++ run
    // decides for itself whether it accepts the same actions); the JS frames stop there.
    const { _cpp, ...rest } = driver(tick, last);
    const action = { target_tick: tick, ...rest };
    if (!error) {
      try { last = world.step(action); frames.push(last); } catch (e) { error = `tick ${tick}: ${e.message}`; }
    }
    actions.push({ ...action, ..._cpp });
  }
  return { error, actions, frames };
}

async function runCpp(spec, actions, dir) {
  const scenario = { ...spec.scenario, actions };
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, ".."), { recursive: true });
  try { await writeCorridorPackage(scenario, dir); } catch (e) { return { error: `package: ${e.message}`, frames: [] }; }
  const cli = process.env.JUNCTION_CORE_CLI;
  if (!cli) throw new Error("JUNCTION_CORE_CLI is not set");
  const run = spawnSync(cli, [dir, "--actions", join(dir, "actions.jsonl")], { encoding: "utf8", maxBuffer: 1 << 30 });
  const frames = [];
  for (const line of run.stdout.split("\n")) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (row.type === "frame") frames.push(row);
  }
  return { error: run.status === 0 ? null : `exit ${run.status}: ${(run.stderr || "").trim().slice(0, 300)}`, frames };
}

const eventCounts = frames => {
  const out = {};
  for (const f of frames) for (const e of f.events ?? []) out[e.type] = (out[e.type] ?? 0) + 1;
  return out;
};
const firstEvent = (frames, types) => {
  for (const f of frames) for (const e of f.events ?? []) if (types.includes(e.type)) return { tick: f.observation.tick, type: e.type, agent_id: e.agent_id ?? null };
  return null;
};
const r = x => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 1000) / 1000 : x);

function summarise(frames, spec) {
  if (frames.length === 0) return null;
  const out = { ticks: frames.length, events: eventCounts(frames), agents: {}, pairs: {} };
  out.first_contact = firstEvent(frames, ["contact", "collision"]);
  out.first_lane_change = firstEvent(frames, ["lane_change_start", "lane_change_blocked"]);
  const traces = {};
  for (const id of spec.watch) {
    const trace = traceFromFrames(frames, id, DT_S);
    traces[id] = trace;
    if (trace.tick.length === 0) { out.agents[id] = null; continue; }
    const waits = new Set(), states = new Set();
    for (const f of frames) {
      const a = f.observation.agents.find(x => x.id === id);
      if (a?.wait_reason) waits.add(a.wait_reason);
      if (a?.physics_state) states.add(a.physics_state);
    }
    const brake = firstBrakeOnset(trace, { from_tick: 3, t0_s: 0 });
    out.agents[id] = { first_tick: trace.tick[0], last_tick: trace.tick.at(-1), x_end_m: r(trace.x.at(-1)), v_min_mps: r(Math.min(...trace.speed)),
      v_end_mps: r(trace.speed.at(-1)), y_max_m: r(Math.max(...trace.y)), peak_decel_mps2: r(peakDecel(trace, { from_tick: 3, to_tick: 1e9 })),
      first_brake_tick: brake?.tick ?? null, wait_reasons: [...waits], physics_states: [...states] };
  }
  for (const [f, l] of spec.pairs) {
    if (!traces[f] || !traces[l] || traces[f].tick.length === 0 || traces[l].tick.length === 0) continue;
    const ttc = minTtc(traces[f], traces[l]);
    let gap = Infinity;
    const at = new Map(traces[l].tick.map((t, i) => [t, i]));
    traces[f].tick.forEach((t, k) => {
      const j = at.get(t);
      if (j === undefined) return;
      gap = Math.min(gap, traces[l].x[j] - traces[f].x[k] - (traces[l].length_m + traces[f].length_m) / 2);
    });
    out.pairs[`${f}<-${l}`] = { min_gap_m: r(gap), min_ttc_s: ttc.tick === null ? null : r(ttc.min_ttc_s) };
  }
  const applied = [];
  for (const f of frames) for (const [id, row] of Object.entries(f.applied_actions ?? {})) {
    if (row && (row.requested_acceleration_mps2 !== undefined || row.requested_target_speed_mps !== undefined || row.acceleration_mps2 !== undefined) && applied.length < 3) {
      applied.push({ tick: f.observation.tick, id, ...Object.fromEntries(Object.entries(row).filter(([, v]) => typeof v === "number").map(([k, v]) => [k, r(v)])) });
    }
  }
  out.applied_sample = applied;
  const requests = {};
  for (const f of frames) for (const [id, row] of Object.entries(f.applied_actions ?? {})) {
    const q = row?.lane_change_request;
    if (q) { const key = `${id}:${q.status}${q.reason ? `/${q.reason}` : ""}`; requests[key] = (requests[key] ?? 0) + 1; }
  }
  out.lane_change_requests = requests;
  if (spec.t0Agent) {
    // First tick the watched agent's body edge is past the lane line (y > half lane width), for the intrusion reading.
    const tr = traces[spec.t0Agent];
    const half = tr.width_m / 2;
    const k = tr.y.findIndex(y => y + half > LANE_W / 2);
    out.edge_crossing_tick = k < 0 ? null : tr.tick[k];
    const started = tr.y.findIndex(y => y > 0.02);
    out.excursion_start_tick = started < 0 ? null : tr.tick[started];
  }
  return out;
}

export async function runProbes({ out, only = null } = {}) {
  const root = resolve(out);
  mkdirSync(root, { recursive: true });
  const results = {};
  for (const probe of PROBES) {
    if (only && !only.includes(probe.id)) continue;
    const spec = probe.build();
    const js = runJs(spec);
    const cpp = await runCpp(spec, js.actions, join(root, "packages", probe.id));
    results[probe.id] = { cells: probe.cells, question: probe.question, js_error: js.error, cpp_error: cpp.error, js: summarise(js.frames, spec), cpp: summarise(cpp.frames, spec) };
    console.error(`${probe.id}: js ${js.error ?? "ok"} / cpp ${cpp.error ?? "ok"}`);
  }
  writeFileSync(join(root, "probe-results.json"), `${JSON.stringify(results, null, 2)}\n`);
  return results;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { out: { type: "string" }, only: { type: "string" } } });
  if (!values.out) throw new Error("--out is required");
  await runProbes({ out: values.out, only: values.only ? values.only.split(",") : null });
}
