// v0.9 Task 23: merges the per-suite aggregate files of the holdout run into research/v09/results/holdout-result.json and prints the Markdown tables of the
// result document from it (no hand-typed numbers). Reads only aggregate files; no data is read here.
//   node research/v09/holdout-report.mjs merge --amit FILE --ankeng FILE --seattle FILE --yingcai FILE [--errors FILE] --out FILE
//   node research/v09/holdout-report.mjs tables --in FILE
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const flag = (argv, name) => { const at = argv.indexOf(name); return at < 0 ? undefined : argv[at + 1]; };
const read = path => (path && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null);
const f = (v, d = 3) => (typeof v === "number" ? v.toFixed(d) : v === null || v === undefined ? "-" : String(v));

/** Pure. The Seattle score file as aggregate rows: per run (engine setting, case) and station window. */
export function seattleRows(score) {
  return score.runs.map(run => ({ engine_setting: run.engine_setting, backend: run.backend, case: run.variant, accounting: run.accounting, peak_stopped: run.peak_stopped, peak_pending: run.peak_pending,
    stations: Object.fromEntries(Object.entries(run.stations).map(([site, windows]) => [site, Object.fromEntries(Object.entries(windows).map(([name, w]) => [name, {
      paired_minutes: w.paired_minutes, expected_minutes: w.expected_minutes, field_veh_per_min: w.field_veh_per_min ?? null, sim_veh_per_min: w.sim_veh_per_min ?? null,
      signed_vehicle_error: w.signed_vehicle_error ?? null, count_error_pct: w.count_error_pct ?? null, minute_count_mae: w.minute_count_mae ?? null,
      field_occupancy_pct: w.field_occupancy_pct ?? null, sim_occupancy_pct: w.sim_occupancy_pct ?? null, occupancy_mae_pp: w.occupancy_mae_pp ?? null }]))])) }));
}

function merge(argv) {
  const seattleScore = read(flag(argv, "--seattle"));
  const doc = { schema: "v09-t23-holdout-result-v1", amit: read(flag(argv, "--amit")), ankeng: read(flag(argv, "--ankeng")),
    seattle: seattleScore ? { incident_id: seattleScore.incident_id, demand_sha256: seattleScore.demand_sha256, closure_timing: seattleScore.closure_timing, runs: seattleRows(seattleScore) } : null,
    yingcai: read(flag(argv, "--yingcai")), pipeline_errors: read(flag(argv, "--errors")) };
  writeFileSync(resolve(flag(argv, "--out")), `${JSON.stringify(doc, null, 1)}\n`);
  process.stdout.write(`${JSON.stringify({ written: flag(argv, "--out"), parts: Object.fromEntries(Object.entries(doc).map(([k, v]) => [k, v !== null && typeof v === "object" ? "present" : v])) })}\n`);
}

function tables(argv) {
  const doc = JSON.parse(readFileSync(resolve(flag(argv, "--in")), "utf8"));
  const out = [];
  for (const [suite, entry] of Object.entries(doc.amit?.suites ?? {})) {
    out.push(`### AMIT ${suite}（${entry.labelled ? "下標籤" : "只報告"}）`, "");
    if (!entry.contrast) { out.push(`狀態：${entry.status}`, ""); continue; }
    out.push("| 量測 | Junction 誤差 | SUMO 校準誤差 | SUMO 預設誤差 | θ̂（J − S） | 下界 | U | δ | 標籤 | 可用區塊（每片段） | 事件數 |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | ---: |");
    for (const r of entry.contrast) out.push(`| ${r.metric} | ${f(r.junction_error, 4)} | ${f(r.sumo_error, 4)} | ${f(r.sumo_default_error, 4)} | ${f(r.theta, 4)} | ${f(r.lower, 4)} | ${f(r.upper, 4)} | ${f(r.delta, 4)} | ${r.label ?? "（不標）"}${r.sublabel && r.label ? `（${r.sublabel}）` : ""} | ${Object.entries(r.usable_by_clip).map(([c, n]) => `${c.slice(-2)}:${n}`).join(" ")} | ${r.counts.events ?? "-"} |`);
    out.push("");
  }
  process.stdout.write(`${out.join("\n")}\n`);
}

const [command, ...rest] = process.argv.slice(2);
if (command === "merge") merge(rest); else if (command === "tables") tables(rest); else { console.error("usage: node research/v09/holdout-report.mjs merge|tables ..."); process.exitCode = 2; }
