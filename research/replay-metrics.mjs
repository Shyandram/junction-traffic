import { ReplayWorld } from "./replay.mjs";

const speedBounds = [0.5, 2, 5, 10, 15, 25, 40];
const accelerationBounds = [-6, -3, -1, -0.2, 0.2, 1, 3, 6];
const gapBounds = [0, 1, 2, 5, 10, 20, 40];

function distribution(bounds) {
  return {
    upper_bounds: bounds, counts: Array(bounds.length + 1).fill(0),
    count: 0, min: null, max: null, total: 0,
  };
}

function record(target, value) {
  const bucket = target.upper_bounds.findIndex(bound => value < bound);
  target.counts[bucket === -1 ? target.upper_bounds.length : bucket]++;
  if (target.count === 0 || value < target.min) target.min = value;
  if (target.count === 0 || value > target.max) target.max = value;
  target.count++;
  target.total += value;
}

function summarize({ total, ...distribution }) {
  return { ...distribution, mean: distribution.count ? total / distribution.count : null };
}

function typeMetrics() {
  return {
    valid_observations: 0, invalid_observations: 0,
    speed_mps: distribution(speedBounds), acceleration_mps2: distribution(accelerationBounds),
    lane_gap_m: distribution(gapBounds),
  };
}

export async function measureReplay(scenario) {
  const world = new ReplayWorld();
  const seen = new Set();
  const metricsByType = new Map();
  const signalSamples = { total: 0, unknown: 0 };
  const stepSeconds = scenario.manifest.step_ns / 1e9;
  let previousSpeeds = new Map();

  function observe({ agents, signals }) {
    const speeds = new Map();
    const lanes = new Map();
    for (const agent of agents) {
      seen.add(agent.id);
      if (!metricsByType.has(agent.type)) metricsByType.set(agent.type, typeMetrics());
      const metrics = metricsByType.get(agent.type);
      if (!agent.valid) {
        metrics.invalid_observations++;
        continue;
      }
      metrics.valid_observations++;
      const speed = Math.hypot(...agent.velocity_mps);
      speeds.set(agent.id, speed);
      record(metrics.speed_mps, speed);
      const before = previousSpeeds.get(agent.id);
      if (before !== undefined) record(metrics.acceleration_mps2, (speed - before) / stepSeconds);
      if (agent.lane_id != null) {
        if (!lanes.has(agent.lane_id)) lanes.set(agent.lane_id, []);
        lanes.get(agent.lane_id).push(agent);
      }
    }
    previousSpeeds = speeds;
    for (const agentsInLane of lanes.values()) {
      agentsInLane.sort((a, b) => a.s_m - b.s_m);
      for (let i = 1; i < agentsInLane.length; i++) {
        const follower = agentsInLane[i - 1];
        const leader = agentsInLane[i];
        const gap = leader.s_m - follower.s_m - (leader.length_m + follower.length_m) / 2;
        record(metricsByType.get(follower.type).lane_gap_m, gap);
      }
    }
    for (const { state } of Object.values(signals)) {
      signalSamples.total++;
      if (state === "unknown") signalSamples.unknown++;
    }
  }

  try {
    observe(await world.reset(scenario));
    let completed = 0;
    let result;
    do {
      result = await world.step();
      observe(result.observation);
      completed += result.events.filter(event => event.type === "despawn").length;
    } while (!result.done);
    const byType = Object.fromEntries([...metricsByType].map(([type, metrics]) => [type, {
      ...metrics,
      speed_mps: summarize(metrics.speed_mps),
      acceleration_mps2: summarize(metrics.acceleration_mps2),
      lane_gap_m: summarize(metrics.lane_gap_m),
    }]));
    return {
      scenario_id: scenario.manifest.scenario_id,
      source: scenario.manifest.source,
      observations: result.observation.tick + 1,
      transitions: result.observation.tick,
      duration_seconds: result.observation.time_ns / 1e9,
      end_reason: result.end_reason,
      agents_seen: seen.size,
      completed_tracks: completed,
      signal_samples: signalSamples,
      by_type: byType,
    };
  } finally {
    await world.close();
  }
}
