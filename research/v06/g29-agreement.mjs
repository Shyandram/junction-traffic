// v0.6 T13 Step 2: G29 agreement report, the frozen JS sandbox engine (Node) against the C++ core. REPORT ONLY, never a gate (decision C3).
//
//   node research/v06/g29-agreement.mjs --measure js|cpp|cpp-both|cpp-bare --scenarios junction,narrow --seeds 1,2 [--out dir]
//        run one side and cache one JSON per (side, scenario, seed) under --out (default .verification/v06/g29)
//   node research/v06/g29-agreement.mjs --report [--cpp cpp|cpp-both|cpp-bare] [--out dir] [--rows file]
//        read the caches, print the Markdown table, optionally write the rows as JSON
//
// Same scenario, same settings, same seed (1 to 6, K-50), 600 s (K-14). Both sides go through one measurer (K-130 to K-132), so a
// difference is the engines and not the definitions. The bands are the register's K-51 to K-55 and are fixed before any run; nothing
// here changes a constant to bring a row into its band.
//   js        the frozen engine (studio/sandbox/engine.js) with settingsFor(scenario, { seed }) (K-133)
//   cpp       the C++ core through a session with the shipped Studio defaults (K-134: world-v1 crash physics D-A; D-B off since the R1 decision)
//   cpp-both  D-A and D-B (library-v1 behaviour) together: the first Studio default, not shipped, kept for comparison
//   cpp-bare  both off (the exporter's bare package), only for comparison
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { OFFERED_SCENARIOS } from "../../studio/builder/sandbox-package.mjs";
import { STUDIO_DEFAULTS, createSandboxPackages, openSandboxSession } from "../../studio/builder/sandbox-open.mjs";
import { createSessionManager } from "../../studio/core-session.mjs";
import { SCENARIOS, settingsFor } from "../../studio/sandbox/scenarios.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const SEEDS = [1, 2, 3, 4, 5, 6]; // K-50
export const DURATION_S = 600; // K-14
export const BANDS = Object.freeze({ // K-51 to K-55
  completed: { kind: "relative", limit: 0.15 },
  meanTravelS: { kind: "relative", limit: 0.2 },
  headwayP5: { kind: "absolute", limit: 0.5 },
  headwayP50: { kind: "absolute", limit: 0.5 },
  headwayP95: { kind: "absolute", limit: 0.5 },
  startupDelayS: { kind: "absolute", limit: 1.0 },
});
export const METRICS = Object.freeze(Object.keys(BANDS));
const MIN_FOLLOWER_MPS = 1.0; // K-131
const STOPPED_MPS = 0.5; // K-132 (traffic-measures ASSUMED.queueSpeedMps)
const QUEUE_GAP_M = 5; // K-132 (traffic-measures ASSUMED.queueGapM)
const MOVING_MPS = 1.0; // K-132
const BATCH = 10;

const speedOf = agent => agent.speed_mps ?? Math.hypot(...(agent.velocity_mps ?? [0, 0, 0]));
const laneLength = lane => lane.centerline_m.reduce((sum, point, i) => i === 0 ? 0 : sum + Math.hypot(point[0] - lane.centerline_m[i - 1][0], point[1] - lane.centerline_m[i - 1][1], (point[2] ?? 0) - (lane.centerline_m[i - 1][2] ?? 0)), 0);

/** Nearest-rank percentile (K-131): the ceil(p x n)-th smallest value. */
export function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

/** One measurer for both engines (K-130 to K-132). Feed frames (with their observation) and events in time order. */
export function createMeasurer(map) {
  const lengths = new Map((map.lanes ?? []).map(lane => [lane.id, laneLength(lane)]));
  const stopLane = new Map((map.stop_lines ?? []).map(line => [line.id, line.lane_id]));
  const groups = (map.signal_groups ?? []).map(group => ({ id: group.id, lanes: (group.stop_line_ids ?? []).map(id => stopLane.get(id)).filter(Boolean) })).filter(group => group.lanes.length);
  const seen = new Map();
  const travels = [];
  const headways = [];
  const delays = [];
  let completed = 0;
  let previous = null;
  let pending = [];
  return {
    frame(timeS, observation) {
      const agents = (observation.agents ?? []).filter(agent => agent.valid !== false);
      for (const agent of agents) if (!seen.has(agent.id)) seen.set(agent.id, { first: timeS, pedestrian: agent.type === "pedestrian" });
      const vehicles = agents.filter(agent => agent.type !== "pedestrian");
      if (Math.abs(timeS - Math.round(timeS)) < 1e-6) {
        const byLane = new Map();
        for (const agent of vehicles) if (agent.lane_id != null && Number.isFinite(agent.s_m)) (byLane.get(agent.lane_id) ?? byLane.set(agent.lane_id, []).get(agent.lane_id)).push(agent);
        for (const list of byLane.values()) {
          list.sort((a, b) => a.s_m - b.s_m);
          for (let i = 0; i + 1 < list.length; i++) {
            const v = speedOf(list[i]);
            if (v >= MIN_FOLLOWER_MPS) headways.push((list[i + 1].s_m - list[i].s_m) / v);
          }
        }
      }
      // Signal start-up delay: the head of each stopped queue when a group turns green, until it moves again.
      const signals = observation.signals ?? {};
      const byId = new Map(vehicles.map(agent => [agent.id, agent]));
      pending = pending.filter(item => {
        const agent = byId.get(item.id);
        if (!agent || signals[item.group]?.state !== "green") return false;
        if (speedOf(agent) >= MOVING_MPS) { delays.push(timeS - item.t0); return false; }
        return true;
      });
      if (previous) {
        for (const group of groups) {
          if (signals[group.id]?.state !== "green" || previous[group.id]?.state === "green") continue;
          for (const laneId of group.lanes) {
            const head = vehicles.filter(agent => agent.lane_id === laneId && speedOf(agent) < STOPPED_MPS
              && agent.s_m + (agent.length_m ?? 0) / 2 >= (lengths.get(laneId) ?? Infinity) - QUEUE_GAP_M).sort((a, b) => b.s_m - a.s_m)[0];
            if (head) pending.push({ id: head.id, group: group.id, t0: timeS });
          }
        }
      }
      previous = Object.fromEntries(Object.entries(signals).map(([id, value]) => [id, { state: value?.state }]));
    },
    events(timeS, events) {
      for (const event of events ?? []) {
        if (event.type !== "despawn") continue;
        const info = seen.get(event.agent_id);
        if (!info || info.pedestrian) continue;
        completed += 1;
        travels.push(timeS - info.first);
      }
    },
    result() {
      const sorted = [...headways].sort((a, b) => a - b);
      const mean = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : null;
      return { completed, meanTravelS: mean(travels), headwayP5: percentile(sorted, 0.05), headwayP50: percentile(sorted, 0.5), headwayP95: percentile(sorted, 0.95),
        startupDelayS: mean(delays), samples: { headways: headways.length, startups: delays.length } };
    },
  };
}

// --- the two engines -----------------------------------------------------------------------------------

export async function measureJs({ scenarioId, seed, durationS = DURATION_S }) {
  const { DT, SandboxWorld } = await import("../../studio/sandbox/engine.js");
  const scenario = SCENARIOS.find(item => item.id === scenarioId);
  const world = new SandboxWorld(scenario, settingsFor(scenario, { seed, maxFrames: 0 }), { useEnvLegacy: false });
  const measurer = createMeasurer(world.scene.map);
  const steps = Math.ceil(durationS / DT - 1e-9);
  for (let i = 1; i <= steps; i++) {
    const observe = i % 2 === 0; // every 0.1 s, like the core (K-130)
    const out = world.step({ observe });
    const timeS = Math.round(i * DT * 1e6) / 1e6;
    if (observe) { measurer.frame(timeS, out.observation); measurer.events(timeS, out.events); } else measurer.events(timeS, out.events);
  }
  const metrics = world.metrics();
  return { ...measurer.result(), engineCompleted: metrics.completed, engineContacts: (metrics.contacts?.touch ?? 0) + (metrics.contacts?.minor ?? 0) + (metrics.contacts?.severe ?? 0) };
}

export async function measureCpp({ cli, scenarioId, seed, durationS = DURATION_S, defaults = STUDIO_DEFAULTS }) {
  const packages = createSandboxPackages({ parentDir: tmpdir(), defaults });
  const manager = createSessionManager({ coreCli: cli });
  const opened = await openSandboxSession({ scenarioId, settings: { seed }, durationS }, { manager, packages });
  const measurer = createMeasurer(opened.scene.map);
  let contacts = 0;
  try {
    for (let done = false; !done;) {
      const reply = await manager.step(opened.id, { ticks: BATCH });
      done = reply.done;
      for (const row of reply.frames) {
        const timeS = row.observation.time_ns / 1e9;
        measurer.frame(timeS, row.observation);
        measurer.events(timeS, row.events);
        for (const event of row.events ?? []) if (event.type === "contact") contacts += 1;
      }
    }
  } finally {
    await manager.close(opened.id).catch(() => {});
    await manager.dispose();
    await packages.dispose();
  }
  return { ...measurer.result(), engineContacts: contacts };
}

// --- agreement -------------------------------------------------------------------------------------------

/** `within` for one metric (K-55): relative to the JS value for completed and travel time, absolute (s) for the rest. */
export function within(metric, js, cpp, bands = BANDS) {
  if (js == null || cpp == null) return null;
  const band = bands[metric];
  if (band.kind === "relative") return js === 0 ? cpp === 0 : Math.abs(cpp - js) / Math.abs(js) <= band.limit + 1e-12;
  return Math.abs(cpp - js) <= band.limit + 1e-12;
}

/**
 * agree({ scenarios, seeds, bands, measures }) -> { rows: { scenario, seed, metric, js, cpp, within }[] }
 * `measures[side][scenario][seed]` holds the numbers of `measureJs` and `measureCpp`; a missing pair leaves its rows out.
 * The start-up delay is a junction metric only (K-54).
 */
export function agree({ scenarios, seeds, bands = BANDS, measures, cppSide = "cpp" }) {
  const rows = [];
  for (const scenario of scenarios) {
    for (const seed of seeds) {
      const js = measures.js?.[scenario]?.[seed];
      const cpp = measures[cppSide]?.[scenario]?.[seed];
      if (!js || !cpp) continue;
      for (const metric of Object.keys(bands)) {
        if (metric === "startupDelayS" && scenario !== "junction") continue;
        rows.push({ scenario, seed, metric, js: js[metric], cpp: cpp[metric], within: within(metric, js[metric], cpp[metric], bands) });
      }
    }
  }
  return { rows };
}

const cachePath = (dir, side, scenario, seed) => join(dir, `${side}-${scenario}-${seed}.json`);

export function loadMeasures(dir, sides, scenarios, seeds) {
  const measures = {};
  for (const side of sides) for (const scenario of scenarios) for (const seed of seeds) {
    const path = cachePath(dir, side, scenario, seed);
    if (!existsSync(path)) continue;
    ((measures[side] ??= {})[scenario] ??= {})[seed] = JSON.parse(readFileSync(path, "utf8"));
  }
  return measures;
}

const fmt = value => value == null ? "-" : Number.isInteger(value) ? String(value) : value.toFixed(2);

export function markdown(rows) {
  const lines = ["| scenario | seed | metric | JS | C++ | within band |", "| --- | --- | --- | --- | --- | --- |"];
  for (const row of rows) lines.push(`| ${row.scenario} | ${row.seed} | ${row.metric} | ${fmt(row.js)} | ${fmt(row.cpp)} | ${row.within == null ? "n/a" : row.within ? "yes" : "NO"} |`);
  return lines.join("\n");
}

export function summary(rows) {
  const out = {};
  for (const row of rows) {
    const cell = (out[`${row.scenario}/${row.metric}`] ??= { inBand: 0, out: 0, na: 0 });
    if (row.within == null) cell.na += 1; else if (row.within) cell.inBand += 1; else cell.out += 1;
  }
  return out;
}

async function main(argv) {
  const { values } = parseArgs({ args: argv, options: { measure: { type: "string" }, report: { type: "boolean" }, scenarios: { type: "string" }, seeds: { type: "string" },
    out: { type: "string" }, rows: { type: "string" }, cpp: { type: "string" } } });
  const dir = values.out ?? join(ROOT, ".verification", "v06", "g29");
  const scenarios = values.scenarios ? values.scenarios.split(",") : [...OFFERED_SCENARIOS];
  const seeds = values.seeds ? values.seeds.split(",").map(Number) : SEEDS;
  if (values.measure) {
    const side = values.measure;
    if (!["js", "cpp", "cpp-both", "cpp-bare"].includes(side)) { console.error(`unknown --measure ${side}`); return 2; }
    const cli = process.env.JUNCTION_CORE_CLI;
    if (side !== "js" && !cli) { console.error("JUNCTION_CORE_CLI is not set"); return 2; }
    mkdirSync(dir, { recursive: true });
    for (const scenarioId of scenarios) for (const seed of seeds) {
      const started = Date.now();
      const result = side === "js" ? await measureJs({ scenarioId, seed })
        : await measureCpp({ cli, scenarioId, seed, defaults: side === "cpp" ? STUDIO_DEFAULTS : side === "cpp-both" ? { ...STUDIO_DEFAULTS, behaviourSource: "library-v1" } : {} });
      writeFileSync(cachePath(dir, side, scenarioId, seed), `${JSON.stringify(result)}\n`);
      console.log(`${side} ${scenarioId} seed ${seed}: completed ${result.completed}, travel ${fmt(result.meanTravelS)} s, headway ${fmt(result.headwayP5)}/${fmt(result.headwayP50)}/${fmt(result.headwayP95)}, startup ${fmt(result.startupDelayS)} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
    }
    return 0;
  }
  if (values.report) {
    const cppSide = values.cpp ?? "cpp";
    const measures = loadMeasures(dir, ["js", cppSide], scenarios, seeds);
    const { rows } = agree({ scenarios, seeds, measures, cppSide });
    console.log(markdown(rows));
    console.log("");
    for (const [key, cell] of Object.entries(summary(rows))) console.log(`${key}: in band ${cell.inBand}, out ${cell.out}${cell.na ? `, n/a ${cell.na}` : ""}`);
    if (values.rows) writeFileSync(values.rows, `${JSON.stringify({ schema: "v06-g29-rows-v1", cpp: cppSide, rows }, null, 1)}\n`);
    return 0;
  }
  console.error("one of --measure or --report is required");
  return 2;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) process.exitCode = await main(process.argv.slice(2));
