import { parseArgs } from "node:util";

import { loadAmitReplay } from "./amit-replay.mjs";
import { approachWindow } from "./amit-corridor-geometry.mjs";
import { requireValid } from "./road-map.mjs";
import { intervalAt } from "./signal-timeline.mjs";

const dropMps = 1.25;
const lookbackS = 0.5;
const responseS = 2;
const lateralM = 1.25;

export function createBrakingPairObserver({ origin, direction, step_ns: stepNs, includePair = () => true,
  includeActor = () => true, contains, onActor, onPairSample }) {
  const stepS = stepNs / 1e9;
  requireValid(Number.isFinite(stepS) && stepS > 0 && stepS <= lookbackS && direction.length === 2 &&
    direction.every(Number.isFinite) && Math.hypot(...direction) > 0, "Invalid braking observer axes or clock");
  const [dx, dy] = direction.map(value => value / Math.hypot(...direction));
  const lookback = Math.round(lookbackS / stepS);
  const response = Math.round(responseS / stepS);
  const pending = new Map(), events = [];
  let lastTick = null, previous = new Map(), previousLeaders = new Map();

  const censor = (event, reason, tick) => ({ ...event, outcome: "censored", censor_reason: reason, last_pair_tick: tick });

  function observe(tick, agents) {
    const active = new Map();
    const excluded = new Map();
    for (const actor of agents) {
      if (!["car", "motorcycle"].includes(actor.type) || !includeActor(actor)) {
        excluded.set(actor.id, "outside_cohort");
        continue;
      }
      if (!actor.valid) {
        excluded.set(actor.id, "invalid_pose");
        continue;
      }
      const [px, py] = actor.position_m;
      const x = px - origin[0], y = py - origin[1];
      const along = x * dx + y * dy;
      if (contains ? !contains(px, py) : along < -70 || along > -2) {
        excluded.set(actor.id, "outside_window");
        continue;
      }
      const speed = actor.velocity_mps[0] * dx + actor.velocity_mps[1] * dy;
      if (Math.cos(actor.yaw_rad) * dx + Math.sin(actor.yaw_rad) * dy < 0.94 || !Number.isFinite(speed) || speed < 0) {
        excluded.set(actor.id, "heading_or_speed");
        continue;
      }
      onActor?.(actor.id);
      const prior = previous.get(actor.id);
      const history = [...(prior?.history.slice(-lookback) ?? []), speed];
      const drop = history.length === lookback + 1 ? history[0] - speed : null;
      active.set(actor.id, { actor, along, lateral: -x * dy + y * dx, speed, history, drop,
        priorDrop: prior?.drop, onset: prior?.drop != null && prior.drop < dropMps && drop >= dropMps });
    }
    const ordered = [...active.values()].sort((a, b) => a.along - b.along);
    const leaders = new Map();
    for (const [index, follower] of ordered.entries()) {
      for (let i = index + 1; i < ordered.length; i++) {
        const leader = ordered[i];
        const gap = leader.along - follower.along - (leader.actor.length_m + follower.actor.length_m) / 2;
        if (gap > 30) break;
        if (Math.abs(leader.lateral - follower.lateral) > lateralM) continue;
        if (gap >= 1) leaders.set(follower.actor.id, { leader, follower, gap });
        break;
      }
    }
    for (const [id, event] of pending) {
      const pair = leaders.get(id);
      if (pair?.leader.actor.id !== event.leader_id) {
        const unavailable = [event.leader_id, id].find(actorId => !active.has(actorId));
        const reason = unavailable === undefined ? (pair ? "leader_changed" : "pair_geometry") :
          excluded.get(unavailable) ?? "track_missing";
        events.push(censor(event, reason, tick - 1));
      } else if (pair.follower.onset) {
        events.push({ ...event, outcome: "slowed", response_tick: tick, last_pair_tick: tick });
      } else if (tick - event.leader_tick >= response) {
        events.push({ ...event, outcome: "no_response", last_pair_tick: tick });
      } else continue;
      pending.delete(id);
    }
    for (const [id, { leader, follower, gap }] of leaders) {
      let status = "eligible";
      if (pending.has(id)) status = "awaiting_response";
      else if (previousLeaders.get(id)?.leader.actor.id !== leader.actor.id || leader.priorDrop == null || follower.drop === null) {
        status = "history_or_leader";
      } else if (leader.history[0] < 5 || follower.speed < 4) status = "speed_threshold";
      else if (follower.drop >= dropMps && !follower.onset) status = "follower_already_slowing";
      else if (!includePair(leader.actor, follower.actor)) status = "pair_outside_cohort";
      onPairSample?.(tick, status, leader, follower, gap);
      if (status !== "eligible") continue;
      if (!leader.onset) continue;
      const event = { leader_id: leader.actor.id, follower_id: id, leader_type: leader.actor.type, follower_type: follower.actor.type,
        leader_tick: tick, initial_gap_m: gap };
      if (follower.onset) events.push({ ...event, outcome: "slowed", response_tick: tick, last_pair_tick: tick });
      else pending.set(id, event);
    }
    previous = active;
    previousLeaders = leaders;
  }

  return {
    step({ tick, agents, frameObserved = true }) {
      requireValid(Number.isSafeInteger(tick) && tick >= 0 && (lastTick === null || tick > lastTick), "Invalid braking observation tick");
      if (!frameObserved || (lastTick !== null && tick !== lastTick + 1)) {
        for (const event of pending.values()) events.push(censor(event, "frame_gap", lastTick));
        pending.clear();
        previous.clear();
        previousLeaders.clear();
      }
      if (frameObserved) observe(tick, agents);
      lastTick = tick;
    },
    result: () => [...events, ...[...pending.values()].map(event => censor(event, "recording_end", lastTick))],
  };
}

const midpoint = ([first, second]) => first.slice(0, 2).map((value, axis) => (value + second[axis]) / 2);
const median = values => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.length ? (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2 : null;
};

const thresholds = { speed_drop_mps: dropMps, lookback_s: lookbackS, response_s: responseS, lateral_m: lateralM };
const pairKey = (leader, follower) => `${leader}/${follower}`;
const counts = () => ({ slowed: 0, no_response: 0, censored: 0, events: [],
  excluded: new Map(), pairIds: new Set(), gaps: [], lateralSeparations: [], followerSpeeds: [], aligned: 0 });

function distribution(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = fraction => {
    if (!sorted.length) return null;
    const index = (sorted.length - 1) * fraction;
    const floor = Math.floor(index);
    return sorted[floor] + (sorted[Math.ceil(index)] - sorted[floor]) * (index - floor);
  };
  return { p10: at(0.1), p50: at(0.5), p90: at(0.9) };
}

export function createApproachBrakingAudit({ upstream, stop }, stepNs, signals, includeActor = () => true) {
  const phase = tick => intervalAt(signals, tick)?.state ?? "unknown";
  const totals = counts(), bySignal = new Map(), byPair = new Map();
  const horizons = [0.5, 1, responseS].map(seconds => [seconds, Math.round(seconds * 1e9 / stepNs)]);
  const observedActors = new Set();
  const bucket = (map, key) => {
    if (!map.has(key)) map.set(key, counts());
    return map.get(key);
  };
  const observer = createBrakingPairObserver({ origin: midpoint(stop.line_m), direction: stop.direction_xy, step_ns: stepNs,
    includeActor, contains: approachWindow(upstream, stop), onActor: id => observedActors.add(id),
    onPairSample: (tick, status, leader, follower, gap) => {
      const key = pairKey(leader.actor.type, follower.actor.type);
      const groups = [totals, bucket(bySignal, phase(tick)), bucket(byPair, key)];
      if (status !== "eligible") {
        for (const group of groups) group.excluded.set(status, (group.excluded.get(status) ?? 0) + 1);
        return;
      }
      const ids = JSON.stringify([leader.actor.id, follower.actor.id]);
      const lateral = Math.abs(leader.lateral - follower.lateral);
      for (const group of groups) {
        group.pairIds.add(ids);
        group.gaps.push(gap);
        group.lateralSeparations.push(lateral);
        group.followerSpeeds.push(follower.speed);
        if (lateral <= 0.1) group.aligned++;
      }
    } });
  const seconds = ticks => ticks * stepNs / 1e9;
  function pairExposure({ excluded, pairIds, gaps, lateralSeparations, followerSpeeds, aligned }) {
    return { paired_observation_seconds: seconds(gaps.length + [...excluded.values()].reduce((sum, count) => sum + count, 0)),
      excluded_pair_seconds: Object.fromEntries([...excluded].sort().map(([status, count]) => [status, seconds(count)])),
      eligible: { pair_seconds: seconds(gaps.length), unique_pairs: pairIds.size, net_gap_m: distribution(gaps),
        lateral_separation_m: distribution(lateralSeparations), follower_speed_mps: distribution(followerSpeeds),
        aligned_within_0_1_m_pair_seconds: seconds(aligned) } };
  }
  function summarize(group) {
    const { events, slowed, no_response, censored } = group;
    const result = { slowed, no_response, censored };
    const resolved = result.slowed + result.no_response;
    const pair_exposure = pairExposure(group);
    const at_risk_pair_seconds = pair_exposure.eligible.pair_seconds;
    const response_by_horizon = Object.fromEntries(horizons.map(([seconds, ticks]) => {
      let slowed = 0, observed_without_slowing = 0, unknown = 0;
      for (const event of events) {
        const target = event.leader_tick + ticks;
        if (event.response_tick <= target) slowed++;
        else if (event.last_pair_tick >= target) observed_without_slowing++;
        else unknown++;
      }
      return [seconds, { slowed, observed_without_slowing, unknown, lower_fraction: events.length ? slowed / events.length : null,
        upper_fraction: events.length ? (slowed + unknown) / events.length : null }];
    }));
    const failures = Map.groupBy(events.filter(event => event.outcome === "censored"), event => event.censor_reason);
    return { ...result, at_risk_pair_seconds, pair_exposure,
      leader_onsets_per_1000_pair_seconds: at_risk_pair_seconds > 0 ? (resolved + result.censored) * 1000 / at_risk_pair_seconds : null,
      slowed_fraction_among_resolved: resolved > 0 ? result.slowed / resolved : null,
      median_delay_s: median(events.filter(event => event.outcome === "slowed")
        .map(row => (row.response_tick - row.leader_tick) * stepNs / 1e9)),
      censored_by_reason: Object.fromEntries([...failures].sort().map(([reason, rows]) => [reason, rows.length])),
      response_by_horizon };
  }
  return {
    step: observer.step,
    result() {
      const events = observer.result();
      const withOutcomes = groups => new Map([...groups].map(([key, value]) => [key, { ...value, events: [] }]));
      const signalsAtOnset = withOutcomes(bySignal), pairs = withOutcomes(byPair);
      const overall = { ...totals, events: [] };
      for (const event of events) {
        for (const group of [overall, bucket(signalsAtOnset, phase(event.leader_tick)),
          bucket(pairs, pairKey(event.leader_type, event.follower_type))]) {
          group[event.outcome]++;
          group.events.push(event);
        }
      }
      const describe = groups => Object.fromEntries([...groups].sort().map(([key, row]) => [key, summarize(row)]));
      return { thresholds, effective_horizons_s: Object.fromEntries(horizons.map(([seconds, ticks]) => [seconds, ticks * stepNs / 1e9])),
        observed_actor_count: observedActors.size, totals: summarize(overall),
        by_signal_at_leader_sample: describe(signalsAtOnset), by_pair: describe(pairs) };
    },
  };
}

export async function measureAmitBraking(scenario) {
  const stop = scenario.map.stop_lines.find(row => row.id === "stopline:A");
  const exit = scenario.map.exit_lines.find(row => row.id === "exitline:C");
  requireValid(stop?.line_m.length === 2 && exit?.line_m.length === 2, "Expected the AMIT A stop line and C exit line");
  const origin = midpoint(stop.line_m), end = midpoint(exit.line_m);
  const stepNs = scenario.manifest.step_ns;
  const observer = createBrakingPairObserver({ origin, direction: end.map((value, index) => value - origin[index]), step_ns: stepNs,
    includePair: (leader, follower) => leader.source_exit_label === "CO" && follower.source_exit_label === "CO" });
  for await (const frame of scenario.frames()) observer.step({ tick: frame.tick,
    agents: frame.agents.filter(actor => actor.source_entry_label === "AI") });
  const events = observer.result();
  const signals = scenario.signalIntervals.filter(row => row.signal_group_id === "AT");
  const bySignal = new Map();
  for (const event of events) {
    const state = intervalAt(signals, event.leader_tick)?.state ?? "unknown";
    if (!bySignal.has(state)) bySignal.set(state, { slowed: 0, no_response: 0, censored: 0 });
    bySignal.get(state)[event.outcome]++;
  }
  return { source: scenario.manifest.source, thresholds, by_signal_at_leader_sample: Object.fromEntries([...bySignal].sort()),
  by_pair: Object.fromEntries([...Map.groupBy(events, row => `${row.leader_type}/${row.follower_type}`)].sort().map(([pair, rows]) => {
    const slowed = rows.filter(row => row.outcome === "slowed");
    const noResponse = rows.filter(row => row.outcome === "no_response");
    return [pair, { slowed: slowed.length, no_response: noResponse.length, censored: rows.length - slowed.length - noResponse.length,
      median_delay_s: median(slowed.map(row => (row.response_tick - row.leader_tick) * stepNs / 1e9)),
      median_initial_gap_m: median([...slowed, ...noResponse].map(row => row.initial_gap_m)) }];
  })) };
}

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { release: { type: "string", default: "4.3" } } });
    requireValid(positionals.length > 0, "Usage: node research/amit-braking.mjs PREFIX [PREFIX ...] [--release 4.3]");
    const reports = [];
    for (const prefix of positionals) reports.push(await measureAmitBraking(await loadAmitReplay(prefix, values)));
    console.log(JSON.stringify(reports, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
