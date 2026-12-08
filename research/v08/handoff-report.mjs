// Prints the measured numbers of the T7 handoff cases as JSON (for docs/superpowers/research/2026-12-11-v08-handoff.md).
// Usage: JUNCTION_MACRO_CLI=<build>/junction_macro_cli node research/v08/handoff-report.mjs
import { C_eff, C_nominal, buildCase, criticalDensityEff, effective, inputs, noQueue, runHybrid, tailWindows, tolerances } from "./handoff-measure.mjs";

const tolerances_kj = () => 1 / 7.5;
const out = { C_eff, C_nominal, ratio: effective.ratio, k_c: criticalDensityEff(), cases: {} };
for (const name of Object.keys(inputs.cases)) {
  const outcome = runHybrid(buildCase(name));
  if (outcome.status !== 0) { out.cases[name] = { status: outcome.status, stderr: outcome.stderr }; continue; }
  const { result } = outcome;
  const row = { demand_veh_per_s: result.report.source_total_veh / tolerances.handoff.duration_s, noQueue: noQueue(result), report: { ...result.report, segments: result.report.segments.map((s) => ({ id: s.id, kind: s.kind, max_cell_density: s.max_cell_density, first_tick_above_report: s.first_tick_above_report, arrived: s.arrived, departures: s.departure_ticks?.length, max_section_occupancy: s.max_section_occupancy })) } };
  if (name === "bottleneck-0.8C") row.tail = tailWindows(result);
  const mesoDepartures = result.report.segments.filter((s) => s.kind === "meso").map((s) => s.departure_ticks);
  row.minDepartureGapTicks = mesoDepartures.map((d) => Math.min(...d.slice(1).map((t, i) => t - d[i])));
  if (name === "bottleneck-0.8C") {
    const last = result.samples[result.samples.length - 1];
    const mid = result.samples.find((s) => s.tick === 30000);
    row.dischargeAfterQueue = (last.sink_total - mid.sink_total) / ((last.tick - mid.tick) * result.dt_s);
  }
  if (name === "rounding-mismatch") {
    // Queue growth in the CTM above the meso entrance: first time each station there holds more than half way to the queue state.
    const demand = 0.99 * C_nominal;
    const q_b = C_eff;
    row.upstreamQueueCrossings = result.stations.map((st, i) => ({ st, i })).filter(({ st }) => st.segment === "up").map(({ st, i }) => {
      const L = st.to_m - st.from_m;
      const free = (demand / 25) * L;
      const queue = (tolerances_kj() - q_b / 7.5) * L;
      const hit = result.samples.find((sm) => sm.occupancy[i] >= free + 0.5 * (queue - free));
      return { from_m: st.from_m, t_s: hit ? hit.tick * result.dt_s : null };
    });
  }
  out.cases[name] = row;
}
console.log(JSON.stringify(out, null, 1));
