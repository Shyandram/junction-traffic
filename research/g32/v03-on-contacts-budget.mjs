// G32 v0.3: for every ON run that ends in contact (tight cut-in scenes, synthetic), compare the bumper gap at the moment the follower
// perceives the cutter with the analytic minimum gap of the jerk ramp (the delay is already spent at that moment). If the gap was at least
// the minimum and the car still hit, the planner did not budget for its own ramp. Synthetic scenes only; no data.
// CLI: node research/g32/v03-on-contacts-budget.mjs <out.json> [mode]     (mode: on_full by default; env JUNCTION_CORE_CLI)
import { writeFileSync } from "node:fs";
import { analyticMinGap, lateralCalibrated, lateralScene, MODES, poseScene, runCli, summarise } from "./v03-on-contacts-sweep.mjs";

const mode = process.argv[3] ?? "on_full";
const rows = [];
const tally = (scene, key, s) => {
  if (!s.lost) return;
  const p = s.at_perception;
  const min = p ? analyticMinGap(Math.max(p.closing_mps, 0), { tau: 0 }) : null;
  rows.push({ scene, ...key, perceived_tick: s.perceived_tick, gap_at_perception_m: p && +p.gap_m.toFixed(2), closing_mps: p && +p.closing_mps.toFixed(2),
    min_gap_ramp_m: min && +min.ramp.toFixed(2), min_gap_instant_m: min && +min.instant.toFixed(2),
    verdict: !p ? "no perception" : p.gap_m >= min.ramp ? "gap above ramp minimum (planner under-budgets)" : "below ramp minimum (physics)" });
};
for (const [v, u, gapM] of [[10, 8, 0.5], [10, 8, 1], [10, 6, 2], [10, 6, 3], [10, 6, 5], [6, 2, 1], [6, 2, 3]]) for (let i = 0; i < 60; i++) {
  const folId = `fol-${i}`;
  const { scene } = poseScene({ v, u, gapM, vlat: 0.9, folId });
  tally("ids", { v, u, gap_m: gapM, id: folId }, summarise(await runCli(scene, MODES[mode]), { folId }));
}
for (const v of [3, 6, 10]) for (const du of [0, 2, 4]) for (const gapM of [0.5, 1, 2, 3, 5]) {
  const u = v - du;
  if (u <= 0) continue;   // a cutter at rest is not a valid arrival (desired speed 0); the earlier tight sweep counted these cells as errors, not contacts
  const { scene } = poseScene({ v, u, gapM, vlat: 0.9 });
  tally("pose-tight", { v, u, gap_m: gapM }, summarise(await runCli(scene, MODES[mode])));
}
for (const [v, u] of [[10, 6], [6, 2]]) for (const gapM of [0.5, 1, 2, 3, 5]) {
  const cal = await lateralCalibrated({ v, u, gapM });
  if (!cal) continue;
  const cl = MODES[mode];
  tally("lateral-tight", { v, u, gap_m: gapM }, summarise(await runCli(lateralScene({ v, u, cutFront: cal.cutFront }), { ...cl, interaction: { ...cl.interaction, lateral: true } })));
}
writeFileSync(process.argv[2], JSON.stringify(rows));
process.stdout.write(`${rows.length} contacts\n`);
