import { createBrakingPairObserver } from "./amit-braking.mjs";
import { approachWindow } from "./amit-corridor-geometry.mjs";
import { requireValid } from "./road-map.mjs";

const types = ["car", "motorcycle"];
const phases = new Set(["red", "yellow", "green"]);
const horizonS = 0.5;
const ridge = 0.001;

export function createAmitSpeedSampler({ upstream, stop }, stepNs, { includeActor, collect = true } = {}) {
  const horizon = Math.round(horizonS * 1e9 / stepNs);
  requireValid(horizon > 0, "Expected a positive AMIT speed prediction horizon");
  const origin = stop.line_m[0].slice(0, 2).map((value, axis) => (value + stop.line_m[1][axis]) / 2);
  const samples = [];
  let history = new Map();
  let pairs;
  const observer = createBrakingPairObserver({ origin, direction: stop.direction_xy, step_ns: stepNs, includeActor,
    contains: approachWindow(upstream, stop),
    onPairSample(_tick, _status, leader, follower, gap) {
      pairs.set(follower.actor.id, { leader_id: leader.actor.id, type: follower.actor.type,
        speed_mps: follower.speed, leader_speed_mps: leader.speed, gap_m: gap,
        stop_distance_m: Math.max(0, -follower.along - follower.actor.length_m / 2) });
    },
  });
  return {
    horizon_s: horizon * stepNs / 1e9,
    step(tick, agents, phase) {
      pairs = new Map();
      observer.step({ tick, agents, frameObserved: agents.length > 0 });
      if (!phases.has(phase)) pairs.clear();
      for (const row of pairs.values()) row.phase = phase;
      if (!collect) return pairs;
      const next = new Map();
      for (const [id, row] of pairs) {
        const before = history.get(id);
        const chain = before?.tick === tick - 1 && before.leader === row.leader_id && before.phase === phase ? before.rows : [];
        chain.push(row);
        if (chain.length > horizon) {
          const initial = chain.shift();
          const delta_mps = row.speed_mps - initial.speed_mps;
          if (Math.abs(delta_mps) <= 6) samples.push({ ...initial, delta_mps });
        }
        next.set(id, { tick, leader: row.leader_id, phase, rows: chain });
      }
      history = next;
      return pairs;
    },
    result: () => samples.slice(),
  };
}

function features({ speed_mps, leader_speed_mps, gap_m, stop_distance_m, phase }) {
  return [1, speed_mps / 10, (leader_speed_mps - speed_mps) / 10, gap_m / 10, stop_distance_m / 10,
    Number(phase === "red"), Number(phase === "yellow")];
}

function regression(rows) {
  const size = features(rows[0]).length;
  const gram = Array.from({ length: size }, () => Array(size).fill(0));
  const rhs = Array(size).fill(0);
  const minimum = Array(size).fill(Infinity);
  const maximum = Array(size).fill(-Infinity);
  let minChange = 0;
  let maxChange = 0;
  for (const row of rows) {
    const x = features(row);
    const target = row.delta_mps;
    minChange = Math.min(minChange, target);
    maxChange = Math.max(maxChange, target);
    for (let i = 0; i < size; i++) {
      rhs[i] += x[i] * target;
      minimum[i] = Math.min(minimum[i], x[i]);
      maximum[i] = Math.max(maximum[i], x[i]);
      for (let j = 0; j <= i; j++) gram[i][j] += x[i] * x[j];
    }
  }
  for (let i = 1; i < size; i++) gram[i][i] += ridge * rows.length;
  // Factor the positive definite regularized Gram matrix, storing the lower triangle in place.
  for (let i = 0; i < size; i++) {
    for (let j = 0; j <= i; j++) {
      let value = gram[i][j];
      for (let k = 0; k < j; k++) value -= gram[i][k] * gram[j][k];
      gram[i][j] = i === j ? Math.sqrt(value) : value / gram[j][j];
    }
    for (let k = 0; k < i; k++) rhs[i] -= gram[i][k] * rhs[k];
    rhs[i] /= gram[i][i];
  }
  for (let i = size - 1; i >= 0; i--) {
    for (let k = i + 1; k < size; k++) rhs[i] -= gram[k][i] * rhs[k];
    rhs[i] /= gram[i][i];
  }
  return { coefficients: rhs, minimum, maximum, min_change_mps: minChange, max_change_mps: maxChange,
    phases: [...new Set(rows.map(row => row.phase))].sort(), samples: rows.length };
}

export function fitAmitSpeedPolicy(samples) {
  const models = {};
  for (const type of types) {
    const rows = samples.filter(row => row.type === type && phases.has(row.phase) &&
      Number.isFinite(row.delta_mps) && features(row).every(Number.isFinite));
    if (rows.length >= 10) models[type] = regression(rows);
  }
  requireValid(Object.keys(models).length > 0, "No AMIT vehicle type has ten usable speed samples");
  return { method: "amit-speed-change-ridge-v1", ridge, models };
}

export function predictAmitSpeedChange(model, row) {
  if (!types.includes(row.type)) return null;
  const fit = model.models[row.type];
  if (!fit?.phases.includes(row.phase)) return null;
  const x = features(row);
  if (!x.every((value, i) => Number.isFinite(value) && value >= fit.minimum[i] - 1e-9 &&
    value <= fit.maximum[i] + 1e-9)) return null;
  const delta = x.reduce((sum, value, i) => sum + value * fit.coefficients[i], 0);
  return Math.max(fit.min_change_mps, Math.min(fit.max_change_mps, delta));
}

export function scoreAmitSpeedPolicy(model, samples) {
  return Object.fromEntries(types.map(type => {
    let total = 0, covered = 0, modelError = 0, persistenceError = 0;
    for (const row of samples) {
      if (row.type !== type) continue;
      total++;
      const delta = predictAmitSpeedChange(model, row);
      if (delta === null) continue;
      covered++;
      modelError += Math.abs(delta - row.delta_mps);
      persistenceError += Math.abs(row.delta_mps);
    }
    return [type, { samples: total, covered, model_mae_mps: covered ? modelError / covered : null,
      persistence_mae_mps: covered ? persistenceError / covered : null }];
  }));
}
