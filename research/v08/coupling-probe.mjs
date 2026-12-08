// v0.8 T8 step 1 and 2: the mechanism table of the long-run boundary events, and the ghost-world counterfactual. Existing code only: `LongEpisode` with its `trace`
// option and a second, identical ghost field that is only read (never claimed), so the run is the run of any other long case (the probe adds no behaviour).
//
//   node --expose-gc research/v08/coupling-probe.mjs --scenario long-freeway/10km --demand heavy --seed 1 --planner B-RULE --out case.json
//   node research/v08/coupling-probe.mjs --table case1.json case2.json ...      (pure: prints the mechanism table of recorded cases)
//
// One case per process; run it under the heavy lock and thermal-run. Dev seeds only: a seed at or above the registered test minimum is refused (K-435), and the
// confirmation seeds (K-429) are refused here too (the probe is a tracing tool for the rule rounds, which use seeds 1 to 3 only).
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { LongEpisode } from "../../port/long/long-episode.mjs";
import { ghostField } from "../../port/long/ghost.mjs";
import { HEADWAY_S, LARGE_EXCLUDED_VARIANTS } from "../../port/suite/long-freeway/index.mjs";
import { EMERGENCY_VARIANTS } from "../../port/suite/template.mjs";
import * as cap from "../../port/planners/cap.mjs";
import * as rule from "../../port/planners/rule.mjs";
import { STANDSTILL_GAP_M, admit } from "../../port/long/window.mjs";
import { DEFER_MAX_S } from "../../port/long/long-episode.mjs";
import { counterfactualOfEvent, firstWidenedTick } from "./coupling-counterfactual.mjs";
import { checkSeed } from "./seed-guard.mjs";
import { ARMS } from "./longghostfix-run.mjs";

export { checkSeed };

const PLANNERS = new Map([[rule.NAME, rule], [cap.NAME, cap]]);
const HISTORY_TICKS = 1500; // steps kept for the widening counterfactual (a probe aid: the candidate reaches a 100 m wider edge about 360 ticks earlier at 2.78 m/s closing)
const GHOST_AHEAD_RANGE_M = 3000; // how far the probe looks for the nearest ghost ahead of an entry (a probe aid, not a model value)

// The ghost world of a build as a read-only twin: the same parameters as `ghostFieldFor` (port/suite/long-freeway/index.mjs) but with no ghost taken, so `peek` shows every ghost,
// the ones that became real cars too. Only `peek` is ever called on it.
export function unclaimedGhostField(build) {
  const { long } = build;
  return ghostField({ seed: long.ghost_seed, lanes: long.lanes, rate_veh_per_h: long.rate_veh_per_h, desired_mps: long.desired_mps, class_shares: long.class_shares,
    class_speeds_mps: long.class_speeds_mps ?? {}, ...(long.w11 && { min_headway: { ...long.min_headway } }), origin_s_m: 0, dt_s: long.dt_s, road_end_m: long.road_m,
    t_start_s: -long.road_m / long.desired_mps, exclude_variants: [...EMERGENCY_VARIANTS, ...(long.w10 ? LARGE_EXCLUDED_VARIANTS : [])] });
}

/**
 * Classifies one trace row of `LongEpisode` (the arrival it sent) into the mechanism classes of the plan: the edge it came from, whether the admission rule's
 * lead or follow side was the short one, and the speed differences. `row` has the fields `LongEpisode.trace` writes. Returns null for an entry that was admitted at once.
 */
export function classifyEntry(row, { headway_s = HEADWAY_S, gap_m = STANDSTILL_GAP_M } = {}) {
  const deferred = (row.deferred_ticks ?? 0) > 0;
  if (!row.forced && !deferred) return null;
  const v = row.ghost_speed_mps;
  const leadShort = Number.isFinite(row.gap_lead_m) && row.gap_lead_m - gap_m < v * headway_s;
  const followShort = Number.isFinite(row.gap_follow_m) && row.gap_follow_m - gap_m < (row.follower_speed_mps ?? 0) * headway_s;
  const closingFollower = Number.isFinite(row.follower_speed_mps) ? row.follower_speed_mps - v : null; // > 0: the real follower runs faster than the candidate
  const closingLeader = Number.isFinite(row.leader_speed_mps) ? v - row.leader_speed_mps : null; // > 0: the candidate runs faster than the real leader
  const side = leadShort && followShort ? "both" : leadShort ? "lead" : followShort ? "follow" : "none";
  return { kind: row.forced ? "forced" : "deferred", edge: row.entered_from, side, closing_follower_mps: closingFollower, closing_leader_mps: closingLeader,
    gap_lead_m: row.gap_lead_m ?? null, gap_follow_m: row.gap_follow_m ?? null, deferred_ticks: row.deferred_ticks ?? 0 };
}

/** Counts the events of one case by kind and edge and side. */
export function summarizeEvents(trace, options) {
  const out = { entries: trace.length, events: 0, forced: 0, deferred_admitted: 0, by_edge: { rear: 0, front: 0, inside: 0 }, forced_by_edge: { rear: 0, front: 0, inside: 0 }, by_side: { lead: 0, follow: 0, both: 0, none: 0 },
    edge_entries: { rear: 0, front: 0, inside: 0 } };
  for (const row of trace) {
    out.edge_entries[row.entered_from] = (out.edge_entries[row.entered_from] ?? 0) + 1;
    const event = classifyEntry(row, options);
    if (!event) continue;
    out.events += 1;
    if (event.kind === "forced") { out.forced += 1; out.forced_by_edge[event.edge] = (out.forced_by_edge[event.edge] ?? 0) + 1; } else out.deferred_admitted += 1;
    out.by_edge[event.edge] = (out.by_edge[event.edge] ?? 0) + 1;
    out.by_side[event.side] += 1;
  }
  return out;
}

/** The trace must reproduce the record's own counters (the sent arrivals, the forced entries and their edges, the entries per edge); returns the list of differences. */
export function reconcile(trace, long) {
  const summary = summarizeEvents(trace);
  const differences = [];
  const check = (name, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) differences.push({ name, trace: got, record: want }); };
  check("sent", trace.length, long.sent);
  check("forced", summary.forced, long.entry_unsafe_gap.forced);
  for (const edge of ["rear", "front", "inside"]) {
    check(`forced_by_edge.${edge}`, summary.forced_by_edge[edge], long.forced_by_edge?.[edge] ?? 0);
    check(`edge_entries.${edge}`, summary.edge_entries[edge], long.edge_entries?.[edge] ?? 0);
  }
  return differences;
}

// Would the candidate have passed the admission rule at the moment its ghost first reached `front + margin`? First order: the real cars are those of the recorded run then.
function widenedCounterfactual(row, history, ghost, long, build) {
  const marginM = long.margin_m;
  const ghostAt = tick1 => {
    const world = ghost.peek({ rear: -1, front: long.road_m }, tick1);
    return world.find(g => g.id === row.id)?.s_m ?? null;
  };
  const first = firstWidenedTick(history, ghostAt, { frontM: long.front_m, marginM, startTick1: build.long.entry_tick + 1 });
  if (!first) return { verdict: "unknown", basis: "the candidate never reached the widened edge in the kept history" };
  const { item } = first;
  const world = ghost.peek({ rear: -1, front: long.road_m }, item.tick1);
  const own = world.find(g => g.id === row.id);
  const candidate = { id: row.id, lane_id: row.lane_id, s_m: own.s_m, speed_mps: own.speed_mps, length_m: own.length_m, deferred_ticks: 0 };
  const decision = admit([candidate], { observation: { agents: item.agents } }, { headway_s: HEADWAY_S, defer_max_s: DEFER_MAX_S, dt_s: long.dt_s });
  const taken = decision.admit[0] ?? null;
  const lane = item.agents.filter(agent => agent.lane_id === row.lane_id).sort((a, b) => a.s_m - b.s_m);
  const behind = [...lane].reverse().find(agent => agent.s_m < own.s_m), ahead = lane.find(agent => agent.s_m >= own.s_m);
  const near = agent => agent ? { id: agent.id, s_m: agent.s_m, speed_mps: Math.hypot(...agent.velocity_mps), length_m: agent.length_m } : null;
  return { verdict: first.insufficient_history ? "unknown" : taken ? "avoidable" : "still_blocked", widened_tick: item.tick1, ticks_earlier: row.tick - item.tick1, at_opening: first.at_opening,
    candidate_s_m: own.s_m, candidate_speed_mps: own.speed_mps, ego_s_m: item.ego_s_m, follower: near(behind), leader: near(ahead),
    gap_lead_m: taken?.gap_lead_m ?? null, gap_follow_m: taken?.gap_follow_m ?? null };
}

/** Runs one case in this process with the trace on and the follower, leader and ghost-world neighbours of every event annotated. */
export function runProbeCase({ scenario, demand = "heavy", seed = 1, planner = rule.NAME, cliPath, confirm = false, ghostFix } = {}) {
  checkSeed(seed, { confirm });
  const entry = PLANNERS.get(planner);
  if (!entry) throw new Error(`planner must be one of ${[...PLANNERS.keys()].join(", ")}: ${planner}`);
  const policy = entry.createPlanner();
  const episode = new LongEpisode({ scenarioId: scenario, seed, demand, trace: true, heapCheckpointM: null, ...(cliPath && { cliPath }), ...(ghostFix && { ghostFix }) });
  const ghost = unclaimedGhostField(episode.build);
  const { long } = episode.build;
  const entries = new Map(); // id -> { id, tick, entered_from, desired_mps, ghost_speed_mps, ghost_ahead }
  const ghostAheadOf = (rows, laneId, s, id) => {
    const next = rows.filter(g => g.lane_id === laneId && g.s_m > s && g.id !== id).sort((a, b) => a.s_m - b.s_m)[0];
    return next ? { id: next.id, gap_m: next.s_m - s, speed_mps: next.speed_mps } : null;
  };
  const annotated = [];
  const started = process.hrtime.bigint();
  try {
    let result = episode.reset();
    // The cars of the opening window (the prefill) are real cars from the start and have no trace row: their entry is read from the schedule of the build, their
    // place from the first frame and the ghost world at the entry tick, in the same shape as a boundary entry with entered_from "prefill".
    const world0 = ghost.peek({ rear: -1, front: long.road_m }, long.entry_tick);
    const first = new Map(episode.latest.observation.agents.map(agent => [agent.id, agent]));
    for (const input of episode.build.schedule.values()) {
      for (const arrival of input.arrivals ?? []) {
        if (arrival.id === episode.build.ego.id) continue;
        const own = world0.find(g => g.id === arrival.id), real = first.get(arrival.id);
        entries.set(arrival.id, { id: arrival.id, tick: long.entry_tick, entered_from: "prefill", desired_mps: arrival.desired_mps, ghost_speed_mps: own?.speed_mps ?? arrival.entry_speed_mps,
          ghost_ahead: own && real ? ghostAheadOf(world0, own.lane_id, own.s_m, own.id) : null });
      }
    }
    const history = [];
    while (!episode.ended) {
      const frame0 = episode.latest;
      const before = episode.trace.length;
      const egoNow = frame0.observation.agents.find(agent => agent.id === episode.build.ego.id);
      result = episode.step(policy.act(result.obs));
      history.push({ tick1: episode.latest.observation.tick, ego_s_m: egoNow?.s_m ?? null, agents: frame0.observation.agents });
      if (history.length > HISTORY_TICKS) history.shift();
      for (const row of episode.trace.slice(before)) {
        const lane = frame0.observation.agents.filter(agent => agent.lane_id === row.lane_id).sort((a, b) => a.s_m - b.s_m);
        let leader = null, follower = null;
        for (const agent of lane) { if (agent.s_m >= row.s_m) { leader ??= agent; } else follower = agent; }
        const world = ghost.peek({ rear: row.s_m - GHOST_AHEAD_RANGE_M, front: row.s_m + GHOST_AHEAD_RANGE_M }, row.tick);
        const out = { ...row, follower_id: follower?.id ?? null, leader_id: leader?.id ?? null, ghost_ahead: ghostAheadOf(world, row.lane_id, row.s_m, row.id) };
        // Where the ghost world has the real neighbours: a real leader whose ghost is BEHIND the candidate is a car that has driven through a ghost it could not see.
        const place = id => { const g = id ? world.find(w => w.id === id) : null; return g ? { ghost_s_m: g.s_m, ghost_speed_mps: g.speed_mps } : null; };
        out.leader_world = leader ? { real_s_m: leader.s_m, real_speed_mps: Math.hypot(...leader.velocity_mps), ...place(leader.id) } : null;
        out.follower_world = follower ? { real_s_m: follower.s_m, real_speed_mps: Math.hypot(...follower.velocity_mps), ...place(follower.id) } : null;
        entries.set(row.id, { id: row.id, tick: row.tick, entered_from: row.entered_from, desired_mps: row.desired_mps, ghost_speed_mps: row.ghost_speed_mps, ghost_ahead: out.ghost_ahead });
        if (classifyEntry(row) && row.entered_from === "front") out.widened = widenedCounterfactual(row, history.filter(item => item.ego_s_m !== null), ghost, long, episode.build);
        annotated.push(out);
      }
    }
    const wallS = Number(process.hrtime.bigint() - started) / 1e9;
    const record = episode.record({ planner: { name: policy.name, version: policy.version } });
    const events = annotated.filter(row => classifyEntry(row)).map(row => {
      const followerEntry = row.follower_id ? (entries.get(row.follower_id) ?? null) : null;
      const leaderEntry = row.leader_id ? (entries.get(row.leader_id) ?? null) : null;
      const passedThrough = Boolean(row.leader_world && Number.isFinite(row.leader_world.ghost_s_m) && row.leader_world.ghost_s_m < row.s_m);
      return { ...row, class: classifyEntry(row), follower_entry: followerEntry, leader_entry: leaderEntry, leader_passed_through_ghost: passedThrough,
        counterfactual: counterfactualOfEvent({ row: { ...row, side: classifyEntry(row).side }, follower_entry: followerEntry, leader_entry: leaderEntry }) };
    });
    return { args: { scenario, demand, seed, planner, planner_version: policy.version, ...(ghostFix && { ghostFix }) }, end_reason: record.benchmark.end_reason, progress_m: record.benchmark.progress_m,
      episode_ticks: record.benchmark.episode_ticks, wall_s: wallS, realtime_factor: record.long.realtime_factor, long: { ...record.long, checkpoints: [] },
      hashes: { frames_sha256: record.frames_sha256, actions_sha256: record.actions_sha256, scenario_sha256: record.scenario_sha256 },
      summary: summarizeEvents(annotated), reconcile: reconcile(annotated, record.long), entries: annotated.length, events };
  } finally { episode.close(); }
}

/** The mechanism table of recorded cases: counts by edge, side and closing speed, and the counterfactual shares. Pure. */
export function mechanismTable(cases) {
  const rows = cases.map(c => ({ case: `${c.args.scenario.split("/")[1]} ${c.args.demand} s${c.args.seed} ${c.args.planner}`, valid: c.long.valid, forced: c.long.entry_unsafe_gap.forced,
    front: c.summary.by_edge.front, rear: c.summary.by_edge.rear, inside: c.summary.by_edge.inside, forced_front: c.summary.forced_by_edge.front, forced_rear: c.summary.forced_by_edge.rear,
    rear_blocked_ticks: c.long.rear_blocked_ticks, front_congested_ticks: c.long.front_congested_ticks, realtime_factor: c.realtime_factor,
    reconcile_ok: c.reconcile.length === 0 }));
  const events = cases.flatMap(c => c.events.map(e => ({ ...e, case: c.args })));
  const group = key => { const map = new Map(); for (const e of events) { const k = key(e); map.set(k, (map.get(k) ?? 0) + 1); } return Object.fromEntries([...map].sort()); };
  return { rows, events: events.length, by_edge_kind: group(e => `${e.entered_from}/${e.forced ? "forced" : "deferred"}`), by_side: group(e => `${e.entered_from}/${e.class.side}`),
    by_counterfactual: group(e => `${e.entered_from}/${e.forced ? "forced" : "deferred"}/${e.counterfactual.verdict}`) };
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { scenario: { type: "string" }, demand: { type: "string" }, seed: { type: "string" }, planner: { type: "string" },
    out: { type: "string" }, table: { type: "boolean" }, arm: { type: "string" } } });
  if (values.table) { console.log(JSON.stringify(mechanismTable(positionals.map(file => JSON.parse(readFileSync(file, "utf8")))), null, 1)); return; }
  const result = runProbeCase({ scenario: values.scenario, demand: values.demand ?? "heavy", seed: Number(values.seed ?? 1), planner: values.planner ?? rule.NAME,
    ...(values.arm && values.arm !== "none" && { ghostFix: values.arm === "g3" ? { ...ARMS.g3 } : { version: values.arm === "g2" ? "g2" : "g1", opening_cap: values.arm !== "g1-lookahead", front_lookahead: values.arm !== "g1-opening" } }) });
  const text = JSON.stringify(result);
  if (values.out) writeFileSync(values.out, text); else console.log(text);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
