// Rest lag of a car coming to a stop: ticks from its speed first being under 0.02 m/s to its speed being exactly 0 (<= 1e-8), grouped by what holds
// it (the wait reason while it stands). A buffered stationary limit that decays geometrically shows as a long lag (v0.3 ON, docs/superpowers/research/
// 2026-12-07-v03-on-v0-regressions.md); the buffered rest snap makes it a few ticks.
//   node research/g32/v03-rest-lag.mjs [--interaction on|off] [--seeds 1,2,3,4,5] > lag.json
import { Episode } from "../../port/episode.mjs";
import { TEMPLATES, buildScenario } from "../../port/suite/v1/index.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((rows, item, index, all) => (item.startsWith("--") ? [...rows, [item.slice(2), all[index + 1]]] : rows), []));
const interaction = args.interaction ?? "on";
const seeds = (args.seeds ?? "1,2,3").split(",").map(Number);
const ids = [...TEMPLATES.keys()].filter(id => !id.startsWith("v1/") || ["v1/e4-ego-stall", "v1/e6-ego-debris", "v1/l4-lead-stall"].includes(id));
const groups = {};
for (const id of ids) for (const seed of TEMPLATES.get(id).fixedSeed && interaction === "off" ? [seeds[0]] : seeds) {
  const build = buildScenario(id, seed, { interaction });
  const episode = new Episode({ build, backend: "cpp" });
  let result = episode.reset();
  while (!episode.ended) result = episode.step(null);
  const per = new Map();
  for (const frame of episode.frames()) for (const row of frame.observation.agents) {
    if (row.physics_state) continue;
    const speed = Math.hypot(...row.velocity_mps);
    const car = per.get(row.id) ?? { peak: 0, slow: null, rest: null, reason: null, started: false };
    per.set(row.id, car);
    car.peak = Math.max(car.peak, speed);
    if (car.peak > 0.5 && car.slow === null && speed < 0.02) car.slow = frame.observation.tick;
    if (car.slow !== null && car.rest === null && speed <= 1e-8) car.rest = frame.observation.tick;
    if (car.slow !== null && !car.reason && row.wait_reason) car.reason = row.wait_reason;
  }
  for (const [agent, car] of per) {
    if (car.slow === null) continue;
    // a car that crawls and accelerates again before the end does not "reach" rest: count it as never at rest within the run only if it stayed under 0.02
    const key = car.reason ?? "none";
    (groups[key] ??= []).push({ scenario: id, seed, agent, slow_tick: car.slow, rest_tick: car.rest, lag: car.rest === null ? null : car.rest - car.slow });
  }
}
const summary = Object.fromEntries(Object.entries(groups).map(([reason, rows]) => {
  const lags = rows.filter(row => row.lag !== null).map(row => row.lag).sort((a, b) => a - b);
  return [reason, { stops: rows.length, never_at_rest: rows.filter(row => row.lag === null).length, max_lag: lags.at(-1) ?? null, median_lag: lags[Math.floor(lags.length / 2)] ?? null,
    worst: rows.filter(row => row.lag !== null).sort((a, b) => b.lag - a.lag).slice(0, 3) }];
}));
console.log(JSON.stringify({ interaction, seeds, summary }, null, 1));
